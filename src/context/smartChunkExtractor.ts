import { RepositoryIndexService } from "./repositoryIndexService";

export class SmartChunkExtractor {

    extractRelevantContent(
        content: string,
        query: string,
        filePath?: string,
        queryEmbedding?: number[]
    ): string {
        // Try semantic AST chunk extraction first if index and query embedding are available
        if (filePath && queryEmbedding) {
            const indexService = RepositoryIndexService.getInstance();
            const embeddingService = indexService.getEmbeddingService();
            if (embeddingService) {
                // Get cached chunks for the file
                const relevantChunks = embeddingService.getRelevantChunks(queryEmbedding, 100);
                const fileChunks = relevantChunks.filter(c => c.filePath === filePath && c.score >= 0.35);

                if (fileChunks.length > 0) {
                    console.log(`[SmartChunkExtractor] Semantic chunks matched for ${filePath}: ${fileChunks.length} chunks.`);
                    // Sort chunks by line numbers to keep code sequential
                    const sortedChunks = fileChunks.sort((a, b) => a.chunk.startLine - b.chunk.startLine);
                    
                    return sortedChunks.map(c => 
                        `// [Lines ${c.chunk.startLine}-${c.chunk.endLine}] Code Block (Semantic Match Similarity: ${c.score.toFixed(3)})\n${c.chunk.text}`
                    ).join("\n\n");
                }
            }
        }

        // Fallback to keyword-based sliding window if no semantic chunks matched or indexed
        const lines = content.split("\n");

        const queryWords = query
                .toLowerCase()
                .split(/\s+/)
                .filter(
                    word =>
                        word.length > 2
                );

        let matchIndex = -1;

        for (let i = 0; i < lines.length; i++) {
            const lowerLine = lines[i].toLowerCase();
            const matched =
                queryWords.some(
                    word =>
                        lowerLine.includes(word)
                );

            if (matched) {
                matchIndex = i;
                break;
            }
        }

        // No relevant match
        if (matchIndex === -1) {
            return content.slice(0, 3000);
        }

        // Wider context window
        const start = Math.max(0, matchIndex - 40);

        const end = Math.min(lines.length,matchIndex + 80);

        return lines
            .slice(start, end)
            .join("\n");
    }
}

// export class SmartChunkExtractor {
//     extractRelevantContent(
//         content: string,
//         query: string
//     ) {
//         const lines = content.split("\n");
//         const lowerQuery = query.toLowerCase();

//         const matchIndex = lines.findIndex((line) =>
//             lowerQuery.split(/\s+/).some((word) =>
//                 line.toLowerCase().includes(word)));

//         // No match
//         if (matchIndex === -1) {
//             return content.slice(0, 3000);
//         }

//         const start = Math.max(0, matchIndex - 20);
//         const end = Math.min(lines.length + matchIndex + 40);
//         return lines.slice(start, end).join("\n");
//     }
// }