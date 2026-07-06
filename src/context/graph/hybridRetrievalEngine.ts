import * as vscode from 'vscode';
import { RepositoryIndexService } from '../repositoryIndexService';
import { RepositoryPathResolver } from '../repositoryPathResolver';

export interface RetrievedEntry {
    filePath: string;
    score: number;
    source: 'vector' | 'symbol' | 'path' | 'hybrid';
}

export class HybridRetrievalEngine {
    private pathResolver = new RepositoryPathResolver();

    public async retrieveRelevantFiles(query: string, topK: number = 8, queryEmbedding?: number[]): Promise<RetrievedEntry[]> {
        const indexService = RepositoryIndexService.getInstance();
        const embeddingService = indexService.getEmbeddingService();
        const symbolToPath = indexService.getSymbolToPath();

        const queryWords = query.toLowerCase().split(/[^a-z0-9]+/i).filter(w => w.length > 2);

        // 1. Vector Search
        let vectorFiles: string[] = [];
        if (embeddingService) {
            try {
                const queryEmbed = queryEmbedding || await embeddingService.getQueryEmbedding(query);
                const relevantChunks = embeddingService.getRelevantChunks(queryEmbed, 25);
                
                // Get unique files sorted by highest chunk score
                const seen = new Set<string>();
                for (const item of relevantChunks) {
                    if (!seen.has(item.filePath)) {
                        seen.add(item.filePath);
                        vectorFiles.push(item.filePath);
                    }
                }
            } catch (err) {
                console.error("[HybridRetrievalEngine] Vector search failed:", err);
            }
        }

        // 2. AST Symbol Matching
        const symbolMatchCounts = new Map<string, number>();
        for (const word of queryWords) {
            // Check exact symbol match in symbol map
            for (const [sym, path] of symbolToPath.entries()) {
                if (sym.toLowerCase() === word) {
                    const count = symbolMatchCounts.get(path) || 0;
                    symbolMatchCounts.set(path, count + 1);
                }
            }
        }

        const symbolFiles = Array.from(symbolMatchCounts.entries())
            .sort((a, b) => b[1] - a[1])
            .map(item => item[0]);

        // 3. Path Resolver Matches
        let pathFiles: string[] = [];
        try {
            const resolved = await this.pathResolver.resolve(query);
            if (resolved.bestMatch) {
                pathFiles.push(resolved.bestMatch.uri.fsPath);
            }
        } catch (err) {
            console.error("[HybridRetrievalEngine] Path resolver failed:", err);
        }

        // 4. Reciprocal Rank Fusion (RRF)
        const rrfScores = new Map<string, number>();

        const applyRRF = (filesList: string[]) => {
            filesList.forEach((filePath, index) => {
                const rank = index + 1;
                const currentScore = rrfScores.get(filePath) || 0;
                rrfScores.set(filePath, currentScore + 1 / (60 + rank));
            });
        };

        applyRRF(vectorFiles);
        applyRRF(symbolFiles);
        applyRRF(pathFiles);

        // Sort fused results
        const sortedFused = Array.from(rrfScores.entries())
            .sort((a, b) => b[1] - a[1])
            .slice(0, topK);

        // Map back to RetrievedEntry
        return sortedFused.map(([filePath, rrfScore]) => {
            // Determine primary source
            let source: 'vector' | 'symbol' | 'path' | 'hybrid' = 'hybrid';
            const isVec = vectorFiles.includes(filePath);
            const isSym = symbolFiles.includes(filePath);
            const isPath = pathFiles.includes(filePath);

            if (isVec && !isSym && !isPath) source = 'vector';
            else if (!isVec && isSym && !isPath) source = 'symbol';
            else if (!isVec && !isSym && isPath) source = 'path';

            return {
                filePath,
                score: rrfScore,
                source
            };
        });
    }
}
