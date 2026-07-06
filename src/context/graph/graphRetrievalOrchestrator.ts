import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import { FileService } from "../fileService";
import { FileIntentParser } from "../../core/fileIntentParser";
import { SemanticSearchService } from "../semanticSearchService";
import { DependacyResolver } from "../dependencyResolver";
import { RetrievalResult, RetrievedContext } from "../../share/types/types";
import { ConfidenceService } from "../confidenceService";
import { SymbolExtractor } from "../symbolExtractor";
import { SymbolIntentParser } from "../symbolIntentParser";
import { RepositoryIndexService } from "../repositoryIndexService";
import { SmartChunkExtractor } from "../smartChunkExtractor";
import { ContextDeduplicator } from "../contextDeduplicator";
import { PathIntentParser } from "../pathIntentParser";
import { RepositoryPathResolver } from "../repositoryPathResolver";
import { PriorityQueue } from "../../utils/priorityQueue";

export class GraphRetrievalOrchestrator {
    private fileService = new FileService();
    private fileIntentParser = new FileIntentParser();
    private semanticSearchService = new SemanticSearchService();
    private confidenceService = new ConfidenceService();
    private symbolIntentParser = new SymbolIntentParser();
    private symbolExtractor = new SymbolExtractor();
    private indexService = RepositoryIndexService.getInstance();
    private smartChunkExtractor = new SmartChunkExtractor();
    private contextDeduplicator = new ContextDeduplicator();
    private pathIntentParser = new PathIntentParser();
    private repositoryPathResolver = new RepositoryPathResolver();

    private MAX_TOTAL_CHARS = 35000; // Limit for overall query prompt
    private SCORE_DECAY = 0.7;       // How much score degrades per import level
    private MIN_SCORE_THRESHOLD = 30; // Stop traversing if score drops below this

    async retrieve(query: string): Promise<RetrievalResult> {
        const retrievedContexts: RetrievedContext[] = [];
        const visited = new Set<string>();
        const queue = new PriorityQueue<string>();

        await this.indexService.initialize();

        // 1. Gather Entry Points
        const requestedFiles = this.fileIntentParser.extractFileName(query);
        const requestedSymbol = this.symbolIntentParser.extractSymbol(query);
        const requestedPath = this.pathIntentParser.extractPath(query);

        console.log("[Graph RAG] Initializing retrieval entries for query:", query);

        // A. Resolve explicitly requested path
        if (requestedPath) {
            const resolution = await this.repositoryPathResolver.resolve(requestedPath);
            if (resolution.bestMatch) {
                queue.enqueue(resolution.bestMatch.uri.fsPath, 100);
                console.log("[Graph RAG] Enqueued explicit path entry:", resolution.bestMatch.uri.fsPath);
            }
        }

        // B. Resolve requested files
        for (const fileName of requestedFiles) {
            const resolution = await this.repositoryPathResolver.resolve(fileName);
            if (resolution.bestMatch) {
                queue.enqueue(resolution.bestMatch.uri.fsPath, 95);
                console.log("[Graph RAG] Enqueued explicit file entry:", resolution.bestMatch.uri.fsPath);
            }
        }

        // C. Resolve requested symbol defining file
        if (requestedSymbol) {
            const definingFile = this.indexService.getFilePathForSymbol(requestedSymbol);
            if (definingFile) {
                queue.enqueue(definingFile, 100);
                console.log(`[Graph RAG] Enqueued symbol defining file for '${requestedSymbol}' (Local Cache):`, definingFile);
            } else {
                try {
                    console.log(`[Graph RAG] Symbol '${requestedSymbol}' not in local index. Querying VS Code Language Server...`);
                    const nativeSymbols = await vscode.commands.executeCommand<vscode.SymbolInformation[]>(
                        "vscode.executeWorkspaceSymbolProvider",
                        requestedSymbol
                    );

                    if (nativeSymbols && nativeSymbols.length > 0) {
                        const exactMatch = nativeSymbols.find(sym => 
                            sym.name.toLowerCase() === requestedSymbol.toLowerCase()
                        );
                        const matchedSymbol = exactMatch || nativeSymbols[0];
                        const filePath = matchedSymbol.location.uri.fsPath;
                        
                        queue.enqueue(filePath, 100);
                        console.log(`[Graph RAG] Enqueued symbol defining file for '${requestedSymbol}' (Language Server):`, filePath);
                    }
                } catch (err) {
                    console.error("[Graph RAG] VS Code Workspace Symbol Provider lookup failed:", err);
                }
            }
        }

        // D. Resolve semantic matches (keyword-based file search)
        const semanticMatches = await this.semanticSearchService.searchRelevantFiles(query);
        for (const file of semanticMatches.slice(0, 3)) {
            // Assign lower initial score for keyword files
            queue.enqueue(file.fsPath, 75);
            console.log("[Graph RAG] Enqueued keyword match entry:", file.fsPath);
        }

        let totalRetrievedChars = 0;

        // 2. Queue Traversal & Graph RAG
        while (!queue.isEmpty() && totalRetrievedChars < this.MAX_TOTAL_CHARS) {
            const dequeued = queue.dequeue();
            if (!dequeued) continue;
            const { element: currentPath, priority: currentPriority } = dequeued;

            if (visited.has(currentPath)) {
                continue;
            }

            visited.add(currentPath);
            console.log(`[Graph RAG] Traversing node: ${currentPath} (Score: ${currentPriority})`);

            try {
                const uri = vscode.Uri.file(currentPath);
                const rawContent = await this.fileService.readFiles(uri);

                // Extract relevant section based on symbols or smart chunk windowing
                let extractedContent = rawContent;
                let symbolExtracted = false;

                if (requestedSymbol) {
                    const block = this.symbolExtractor.extractSymbolBlock(rawContent, requestedSymbol);
                    if (block) {
                        extractedContent = block;
                        symbolExtracted = true;
                    }
                }

                if (!symbolExtracted) {
                    extractedContent = this.smartChunkExtractor.extractRelevantContent(rawContent, query);
                }

                // Truncate based on priority score budget
                let budget = 2000;
                if (currentPriority >= 85) {
                    budget = 8000;
                } else if (currentPriority >= 60) {
                    budget = 4000;
                }
                
                const finalSnippet = extractedContent.slice(0, budget);
                const relativePath = vscode.workspace.workspaceFolders?.[0]
                    ? path.relative(vscode.workspace.workspaceFolders[0].uri.fsPath, currentPath)
                    : currentPath;

                retrievedContexts.push({
                    source: relativePath,
                    type: currentPriority >= 85 ? "explicit" : "semantic",
                    content: finalSnippet
                });

                totalRetrievedChars += finalSnippet.length;
                if (totalRetrievedChars >= this.MAX_TOTAL_CHARS) {
                    console.log("[Graph RAG] Reached context budget limit:", totalRetrievedChars);
                    break;
                }

                // Add child dependencies
                const indexNode = this.indexService.getIndex().get(currentPath);
                if (indexNode && indexNode.dependencies) {
                    const nextPriority = currentPriority * this.SCORE_DECAY;
                    
                    if (nextPriority >= this.MIN_SCORE_THRESHOLD) {
                        for (const depPath of indexNode.dependencies) {
                            if (!visited.has(depPath)) {
                                console.log(`[Graph RAG] Queueing dependency: ${depPath} (Next Score: ${nextPriority.toFixed(1)})`);
                                queue.enqueue(depPath, nextPriority);
                            }
                        }
                    }
                }
            } catch (err) {
                console.error(`[Graph RAG] Error processing file ${currentPath}:`, err);
            }
        }

        // 3. Deduplication & Confidence Calculations
        const deduplicatedContexts = this.contextDeduplicator.deduplicate(retrievedContexts);
        const confidenceResult = this.confidenceService.calculate(
            requestedFiles.length + (requestedSymbol ? 1 : 0),
            semanticMatches.length
        );

        return {
            contexts: deduplicatedContexts,
            confidence: confidenceResult.confidence,
            reasons: confidenceResult.reasons
        };
    }
}
