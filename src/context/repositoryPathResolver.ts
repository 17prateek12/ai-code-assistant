import * as vscode from "vscode";
import * as path from "path";
import { ResolvedFileMatch, PathResolutionResult } from "../share/types/types";
import { RepositoryIndexService } from "./repositoryIndexService";

export class RepositoryPathResolver {
    private normalized(input: string): string {
        return input
            .replace(/\\/g, "/")
            .toLowerCase()
            .trim();
    }

    async resolve(
        queryPath: string
    ): Promise<PathResolutionResult> {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (!workspaceFolder) {
            return {
                allMatches: [],
                requiresDisambiguation: false
            };
        }

        // Clean queryPath from potential leading slashes or prefixes
        let cleanQuery = queryPath.replace(/\\/g, "/");
        if (cleanQuery.startsWith("./")) {
            cleanQuery = cleanQuery.substring(2);
        }

        // If absolute path contains workspace root, convert it to relative for scoring
        const wsFolderPath = workspaceFolder.uri.fsPath.replace(/\\/g, "/");
        if (cleanQuery.toLowerCase().includes(wsFolderPath.toLowerCase())) {
            const index = cleanQuery.toLowerCase().indexOf(wsFolderPath.toLowerCase());
            if (index !== -1) {
                cleanQuery = cleanQuery.substring(index + wsFolderPath.length);
                if (cleanQuery.startsWith("/")) {
                    cleanQuery = cleanQuery.substring(1);
                }
            }
        }

        const basename = path.basename(cleanQuery);
        console.log(`[PathResolver] Resolving cleanQuery: "${cleanQuery}" (basename: "${basename}")`);
        const matches: ResolvedFileMatch[] = [];

        const indexService = RepositoryIndexService.getInstance();
        const indexMap = indexService.getIndex();

        if (indexMap && indexMap.size > 0) {
            console.log(`[PathResolver] Searching locally within Repository Index Map (${indexMap.size} files)...`);
            for (const filePath of indexMap.keys()) {
                const relativePath = path.relative(
                    workspaceFolder.uri.fsPath,
                    filePath
                );

                const normalizedRelative = this.normalized(relativePath);
                const normalizedQuery = this.normalized(cleanQuery);
                const normalizedFileName = this.normalized(path.basename(filePath));
                const queryBasename = this.normalized(basename);

                let score = 0;

                // Exact relative path
                if (normalizedRelative === normalizedQuery) {
                    score = 100;
                }
                // Ends with relative query path (bidirectional)
                else if (normalizedRelative.endsWith(normalizedQuery) || normalizedQuery.endsWith(normalizedRelative)) {
                    score = 90;
                }
                // Exact file name match
                else if (normalizedFileName === queryBasename) {
                    score = 85;
                }
                // Partial match on path (bidirectional)
                else if (normalizedRelative.includes(normalizedQuery) || normalizedQuery.includes(normalizedRelative)) {
                    score = 70;
                }
                // Substring match on file name (bidirectional)
                else if (normalizedFileName.includes(queryBasename) || queryBasename.includes(normalizedFileName)) {
                    score = 60;
                }

                if (score > 0) {
                    matches.push({
                        uri: vscode.Uri.file(filePath),
                        relativePath,
                        score
                    });
                }
            }
        } else {
            console.log("[PathResolver] Repository Index Map empty. Querying VS Code Workspace findFiles...");
            // Scale lookup: query VS Code index for matching filenames specifically
            const files = await vscode.workspace.findFiles(
                `**/${basename}`,
                "**/{node_modules,.git,dist,out,build}/**",
                100
            );

            for (const file of files) {
                const relativePath = path.relative(
                    workspaceFolder.uri.fsPath,
                    file.fsPath
                );

                const normalizedRelative = this.normalized(relativePath);
                const normalizedQuery = this.normalized(cleanQuery);
                const normalizedFileName = this.normalized(path.basename(file.fsPath));
                const queryBasename = this.normalized(basename);

                let score = 0;

                // Exact relative path
                if (normalizedRelative === normalizedQuery) {
                    score = 100;
                }
                // Ends with relative query path (bidirectional)
                else if (normalizedRelative.endsWith(normalizedQuery) || normalizedQuery.endsWith(normalizedRelative)) {
                    score = 90;
                }
                // Exact file name match
                else if (normalizedFileName === queryBasename) {
                    score = 85;
                }
                // Partial match on path (bidirectional)
                else if (normalizedRelative.includes(normalizedQuery) || normalizedQuery.includes(normalizedRelative)) {
                    score = 70;
                }
                // Substring match on file name (bidirectional)
                else if (normalizedFileName.includes(queryBasename) || queryBasename.includes(normalizedFileName)) {
                    score = 60;
                }

                if (score > 0) {
                    matches.push({
                        uri: file,
                        relativePath,
                        score
                    });
                }
            }
        }

        matches.sort((a, b) => b.score - a.score);
        console.log(`[PathResolver] Matches sorted. Best match:`, matches[0] ? `${matches[0].relativePath} (Score: ${matches[0].score})` : "None");

        const topMatches = matches.filter(m => matches.length > 0 && m.score >= matches[0].score - 5);

        return {
            bestMatch: matches[0],
            allMatches: matches,
            requiresDisambiguation: topMatches.length > 1
        };
    }
}
