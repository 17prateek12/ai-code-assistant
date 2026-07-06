import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import { RepositoryIndexService } from "./repositoryIndexService";

export class SemanticSearchService {
    async searchRelevantFiles(
        query: string
    ): Promise<vscode.Uri[]> {
        // Stopwords to strip from query keywords
        const stopwords = new Set([
            "explain", "how", "does", "work", "the", "a", "an", "of", "to", "in", "is",
            "that", "for", "on", "with", "as", "at", "by", "this", "we", "can", "you",
            "me", "show", "tell", "what", "where", "file", "code", "folder", "directory",
            "function", "class", "variable", "import", "export", "about", "why", "need",
            "there", "here", "are", "do", "it", "its", "our", "your", "my", "he", "she",
            "they", "them", "us"
        ]);

        // Extract clean keywords of length > 1
        const keywords = query
            .toLowerCase()
            .split(/[^a-z0-9]+/i)
            .filter(k => k.length > 1 && !stopwords.has(k));

        if (keywords.length === 0) {
            console.log("[SemanticSearch] No search keywords remaining after stopword removal.");
            return [];
        }

        console.log(`[SemanticSearch] Extracted search keywords: ${JSON.stringify(keywords)}`);

        const indexService = RepositoryIndexService.getInstance();
        const indexMap = indexService.getIndex();
        const filePaths = Array.from(indexMap.keys());

        const hitMap = new Map<string, { uri: vscode.Uri; count: number }>();

        // Read and search contents of indexed files in parallel
        const searchPromises = filePaths.map(async (filePath) => {
            try {
                const content = await fs.promises.readFile(filePath, "utf8");
                const lowerContent = content.toLowerCase();
                let count = 0;

                for (const keyword of keywords) {
                    let pos = lowerContent.indexOf(keyword);
                    while (pos !== -1) {
                        count++;
                        pos = lowerContent.indexOf(keyword, pos + keyword.length);
                    }
                }

                if (count > 0) {
                    hitMap.set(filePath, {
                        uri: vscode.Uri.file(filePath),
                        count
                    });
                }
            } catch (err) {
                // Silently ignore reading errors for binary files/unreadable files
            }
        });

        await Promise.all(searchPromises);

        // Sort files by keyword occurrences in descending order
        const sortedResults = Array.from(hitMap.values())
            .sort((a, b) => b.count - a.count)
            .map(item => item.uri);

        if (sortedResults.length > 0) {
            const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
            console.log(
                `[SemanticSearch] Content matches ranked by hit count:`,
                sortedResults.slice(0, 10).map(r => {
                    const rel = workspaceFolder ? path.relative(workspaceFolder.uri.fsPath, r.fsPath) : r.fsPath;
                    return `${rel} (${hitMap.get(r.fsPath)?.count} hits)`;
                })
            );
        }

        // If no content matches found, fallback to filename-includes search to keep it robust
        if (sortedResults.length === 0) {
            console.log("[SemanticSearch] No content hits found. Falling back to filename substring matching.");
            try {
                const files = await vscode.workspace.findFiles(
                    "**/*.{ts,tsx,js,jsx}",
                    "**/node_modules/**",
                    200
                );

                const fallbackMatches = files.filter((file) => {
                    const pathName = file.fsPath.toLowerCase();
                    return keywords.some((keyword) => pathName.includes(keyword));
                });

                return fallbackMatches;
            } catch (err) {
                console.error("[SemanticSearch] Fallback findFiles failed:", err);
            }
        }

        return sortedResults;
    }
}