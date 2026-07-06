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
import { HybridRetrievalEngine } from "./hybridRetrievalEngine";
import { AuditLogger } from "../../telemetry/auditLogger";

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

        // Precompute query embedding to reuse for RRF and chunk filtering
        let queryEmbedding: number[] | undefined;
        const embeddingService = this.indexService.getEmbeddingService();
        if (embeddingService) {
            try {
                queryEmbedding = await embeddingService.getQueryEmbedding(query);
            } catch (err) {
                console.error("[GraphRetrievalOrchestrator] Query embedding generation failed:", err);
            }
        }

        // 1. Gather Entry Points via HybridRetrievalEngine
        const requestedSymbol = this.symbolIntentParser.extractSymbol(query);
        console.log("[Graph RAG] Resolving hybrid entry points for query:", query);

        const hybridEngine = new HybridRetrievalEngine();
        const entryNodes = await hybridEngine.retrieveRelevantFiles(query, 10, queryEmbedding);

        AuditLogger.logEvent("retrieval_started", { 
            query, 
            entryNodes: entryNodes.map(e => ({ path: e.filePath, score: e.score, source: e.source })) 
        });

        for (const entry of entryNodes) {
            // RRF score scaled up to establish stable priority queues
            queue.enqueue(entry.filePath, Math.round(entry.score * 1000));
            console.log(`[Graph RAG] Enqueued hybrid entry node: ${entry.filePath} (RRF Score: ${entry.score.toFixed(4)}, Source: ${entry.source})`);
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
                    extractedContent = this.smartChunkExtractor.extractRelevantContent(rawContent, query, currentPath, queryEmbedding);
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
        
        const explicitCount = entryNodes.filter(e => e.source === 'symbol' || e.source === 'path').length;
        const semanticCount = entryNodes.filter(e => e.source === 'vector' || e.source === 'hybrid').length;
        
        const hasSymbol = entryNodes.some(e => e.source === 'symbol');
        const hasPath = entryNodes.some(e => e.source === 'path');
        const hasVector = entryNodes.some(e => e.source === 'vector' || e.source === 'hybrid');

        const confidenceResult = this.confidenceService.calculate(
            explicitCount,
            semanticCount,
            { symbol: hasSymbol, path: hasPath, vector: hasVector }
        );

        if (entryNodes.length > 0) {
            const topNode = entryNodes[0];
            if (topNode.source === 'symbol' || topNode.source === 'path' || topNode.source === 'vector') {
                this.confidenceService.reinforceSuccess(topNode.source);
            }
        }

        AuditLogger.logEvent("retrieval_completed", {
            query,
            visitedCount: visited.size,
            retrievedChars: totalRetrievedChars,
            contextsCount: deduplicatedContexts.length,
            confidence: confidenceResult.confidence
        });

        return {
            contexts: deduplicatedContexts,
            confidence: confidenceResult.confidence,
            reasons: confidenceResult.reasons
        };
    }
}
