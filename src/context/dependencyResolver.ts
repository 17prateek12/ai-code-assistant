import * as path from "path";
import * as vscode from "vscode";
import * as fs from "fs";

export class DependacyResolver {
    private tsconfig: any = null;
    private tsconfigLoaded = false;

    private loadTsConfig() {
        if (this.tsconfigLoaded) return;
        this.tsconfigLoaded = true;

        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (!workspaceFolder) return;

        try {
            const configPath = path.resolve(workspaceFolder.uri.fsPath, "tsconfig.json");
            if (fs.existsSync(configPath)) {
                const content = fs.readFileSync(configPath, "utf-8");
                // Strip comments since tsconfig can contain comments
                const cleanJson = content.replace(/\/\*[\s\S]*?\*\/|([^\\:]|^)\/\/.*$/gm, '$1');
                this.tsconfig = JSON.parse(cleanJson);
            } else {
                const jsConfigPath = path.resolve(workspaceFolder.uri.fsPath, "jsconfig.json");
                if (fs.existsSync(jsConfigPath)) {
                    const content = fs.readFileSync(jsConfigPath, "utf-8");
                    const cleanJson = content.replace(/\/\*[\s\S]*?\*\/|([^\\:]|^)\/\/.*$/gm, '$1');
                    this.tsconfig = JSON.parse(cleanJson);
                }
            }
        } catch (err) {
            console.error("[DependencyResolver] Failed to parse tsconfig.json / jsconfig.json:", err);
        }
    }

    async resolveImport(
        currentFile: string,
        importPath: string
    ): Promise<vscode.Uri | null> {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (!workspaceFolder) return null;

        this.loadTsConfig();

        let targetPaths: string[] = [];

        // 1. Check if relative import (starts with "." or "..")
        if (importPath.startsWith(".")) {
            const currentDir = path.dirname(currentFile);
            const resolvedBase = path.resolve(currentDir, importPath);
            targetPaths.push(resolvedBase);
        } 
        // 2. Check path aliases from tsconfig/jsconfig
        else {
            let matchedAlias = false;
            if (this.tsconfig?.compilerOptions?.paths) {
                const paths = this.tsconfig.compilerOptions.paths;
                const baseUrl = this.tsconfig.compilerOptions.baseUrl || ".";
                const baseDir = path.resolve(workspaceFolder.uri.fsPath, baseUrl);

                for (const alias of Object.keys(paths)) {
                    const aliasPrefix = alias.replace("*", "");
                    if (importPath.startsWith(aliasPrefix)) {
                        const targets = paths[alias];
                        for (const target of targets) {
                            const targetPrefix = target.replace("*", "");
                            const relativeResolved = importPath.replace(aliasPrefix, targetPrefix);
                            const fullResolved = path.resolve(baseDir, relativeResolved);
                            targetPaths.push(fullResolved);
                        }
                        matchedAlias = true;
                        break;
                    }
                }
            }

            // Fallback for standard conventions: @/ -> src/ or ~/ -> src/
            if (!matchedAlias) {
                if (importPath.startsWith("@/") || importPath.startsWith("~/")) {
                    const relativePart = importPath.substring(2);
                    const srcDir = path.resolve(workspaceFolder.uri.fsPath, "src");
                    targetPaths.push(path.resolve(srcDir, relativePart));
                } else {
                    return null;
                }
            }
        }

        // Expand target paths with extensions and index-file fallbacks
        const possibleExtensions = [".ts", ".tsx", ".js", ".jsx"];
        const possibleFiles: string[] = [];

        for (const targetPath of targetPaths) {
            // A. Direct file check with extensions
            for (const ext of possibleExtensions) {
                possibleFiles.push(targetPath + ext);
            }
            // B. Index folder fallback
            for (const ext of possibleExtensions) {
                possibleFiles.push(path.join(targetPath, "index" + ext));
            }
        }

        // Verify exists on disk
        for (const filePath of possibleFiles) {
            try {
                await vscode.workspace.fs.stat(vscode.Uri.file(filePath));
                return vscode.Uri.file(filePath);
            } catch {}
        }

        return null;
    }
}