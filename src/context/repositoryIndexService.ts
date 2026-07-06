import * as vscode from "vscode";
import * as path from "path";
import * as fs from "fs";
import * as ts from "typescript";
import { DependacyResolver } from "./dependencyResolver";
import { EmbeddingService } from "./embeddingService";

export interface IndexNode {
    filePath: string;
    imports: string[];
    dependencies: string[]; // Resolved absolute/relative paths
    symbols: string[];
}

export class RepositoryIndexService {
    private static instance: RepositoryIndexService;
    private dependencyResolver = new DependacyResolver();

    private index: Map<string, IndexNode> = new Map();
    private symbolToPath: Map<string, string> = new Map();
    private embeddingService: EmbeddingService | null = null;
    
    private watcher: vscode.FileSystemWatcher | null = null;
    private isInitialized = false;

    private constructor() {}

    public static getInstance(): RepositoryIndexService {
        if (!this.instance) {
            this.instance = new RepositoryIndexService();
        }
        return this.instance;
    }

    private getWorkspaceRoot(): string {
        const workspaceFolder = vscode.workspace.workspaceFolders?.[0];
        if (!workspaceFolder) {
            throw new Error("No active workspace folder found");
        }
        return workspaceFolder.uri.fsPath;
    }

    private getCacheFilePath(): string {
        return path.join(this.getWorkspaceRoot(), ".ai", "graph", "repository-graph.json");
    }

    /**
     * Initializes the index by loading the JSON cache, or performs a full scan if cache is missing.
     * Starts the file watchers to keep it updated incrementally.
     */
    public async initialize(context?: vscode.ExtensionContext): Promise<void> {
        if (this.isInitialized) return;
        if (context) {
            this.embeddingService = new EmbeddingService(context);
        }

        const cachePath = this.getCacheFilePath();
        let isStale = false;

        if (fs.existsSync(cachePath)) {
            try {
                const cacheStats = fs.statSync(cachePath);
                
                // 1. Check if .git/HEAD has been modified since the cache was built
                const gitHeadPath = path.join(this.getWorkspaceRoot(), ".git", "HEAD");
                if (fs.existsSync(gitHeadPath)) {
                    const gitStats = fs.statSync(gitHeadPath);
                    if (gitStats.mtimeMs > cacheStats.mtimeMs) {
                        console.log("[RepositoryIndex] Cache is stale (.git/HEAD is newer than cache). Auto-rebuilding...");
                        isStale = true;
                    }
                }

                // 2. Validate current workspace file count against cached file count
                if (!isStale) {
                    const activeFiles = await vscode.workspace.findFiles(
                        "**/*.{ts,tsx,js,jsx}",
                        "**/{node_modules,dist,build,out,.git,.vscode}/**",
                        2000
                    );
                    
                    const raw = fs.readFileSync(cachePath, "utf-8");
                    const parsed = JSON.parse(raw);
                    const cachedCount = Object.keys(parsed.index || {}).length;
                    
                    if (activeFiles.length !== cachedCount) {
                        console.log(`[RepositoryIndex] Cache is stale (active files: ${activeFiles.length}, cached: ${cachedCount}). Auto-rebuilding...`);
                        isStale = true;
                    }
                }
            } catch (err) {
                console.error("[RepositoryIndex] Cache staleness check failed, forcing rebuild:", err);
                isStale = true;
            }
        }

        if (fs.existsSync(cachePath) && !isStale) {
            try {
                console.log("Loading Repository Index from cache...");
                const raw = fs.readFileSync(cachePath, "utf-8");
                const parsed = JSON.parse(raw);
                
                this.index.clear();
                this.symbolToPath.clear();

                for (const [key, value] of Object.entries(parsed.index || {})) {
                    this.index.set(key, value as IndexNode);
                }
                for (const [key, value] of Object.entries(parsed.symbolToPath || {})) {
                    this.symbolToPath.set(key, value as string);
                }
                
                console.log(`Repository Index loaded. Indexed files: ${this.index.size}, symbols: ${this.symbolToPath.size}`);
            } catch (error) {
                console.error("Failed to load cached repository index:", error);
                await this.rebuildIndex();
            }
        } else {
            await this.rebuildIndex();
        }

        this.startWatcher();
        this.isInitialized = true;
    }

    /**
     * Scans the workspace and builds a complete index of all TS, TSX, JS, JSX files.
     */
    public async rebuildIndex(): Promise<void> {
        console.log("Building fresh repository index...");
        this.index.clear();
        this.symbolToPath.clear();

        const files = await vscode.workspace.findFiles(
            "**/*.{ts,tsx,js,jsx}",
            "**/{node_modules,dist,build,out,.git,.vscode}/**"
        );

        for (const file of files) {
            await this.indexFile(file.fsPath);
        }

        await this.resolveAllDependencies();
        this.saveCache();
    }

    /**
     * Index a single file and parse its AST.
     */
    private async indexFile(filePath: string): Promise<void> {
        try {
            const content = fs.readFileSync(filePath, "utf-8");
            const parsed = this.parseAST(content, filePath);

            // Clean previous symbols for this file
            const oldNode = this.index.get(filePath);
            if (oldNode) {
                for (const sym of oldNode.symbols) {
                    if (this.symbolToPath.get(sym) === filePath) {
                        this.symbolToPath.delete(sym);
                    }
                }
            }

            // Map symbols to file path
            for (const sym of parsed.symbols) {
                this.symbolToPath.set(sym, filePath);
            }

            this.index.set(filePath, {
                filePath,
                imports: parsed.imports,
                dependencies: [],
                symbols: parsed.symbols
            });

            if (this.embeddingService) {
                await this.embeddingService.indexFile(filePath);
            }
        } catch (error) {
            console.error(`Failed to index file ${filePath}:`, error);
        }
    }

    /**
     * Parses a JS/TS file's abstract syntax tree.
     */
    private parseAST(content: string, filePath: string) {
        const sourceFile = ts.createSourceFile(
            filePath,
            content,
            ts.ScriptTarget.Latest,
            true
        );

        const imports: string[] = [];
        const symbols: string[] = [];

        const visit = (node: ts.Node) => {
            // Import declarations
            if (ts.isImportDeclaration(node) && node.moduleSpecifier) {
                if (ts.isStringLiteral(node.moduleSpecifier)) {
                    imports.push(node.moduleSpecifier.text);
                }
            } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
                if (ts.isStringLiteral(node.moduleSpecifier)) {
                    imports.push(node.moduleSpecifier.text);
                }
            }

            // Symbol declarations (Classes, Functions, Interfaces)
            if (ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node)) {
                if (node.name) {
                    symbols.push(node.name.text);
                }
            } else if (ts.isVariableStatement(node)) {
                // Exported or declared constants/variables (e.g. arrow functions, components)
                for (const decl of node.declarationList.declarations) {
                    if (ts.isIdentifier(decl.name)) {
                        symbols.push(decl.name.text);
                    }
                }
            }

            ts.forEachChild(node, visit);
        };

        visit(sourceFile);
        return {
            imports,
            symbols: [...new Set(symbols)]
        };
    }

    /**
     * Resolves dependencies (import statements -> filepaths) for all indexed nodes.
     */
    private async resolveAllDependencies(): Promise<void> {
        for (const [filePath, node] of this.index.entries()) {
            node.dependencies = await this.resolveDependenciesForNode(filePath, node.imports);
        }
    }

    private async resolveDependenciesForNode(filePath: string, imports: string[]): Promise<string[]> {
        const resolved: string[] = [];
        for (const imp of imports) {
            const uri = await this.dependencyResolver.resolveImport(filePath, imp);
            if (uri) {
                resolved.push(uri.fsPath);
            }
        }
        return resolved;
    }

    /**
     * Persists the index map to JSON cache file.
     */
    private saveCache(): void {
        const cachePath = this.getCacheFilePath();
        const dir = path.dirname(cachePath);
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const serialized = {
            index: Object.fromEntries(this.index),
            symbolToPath: Object.fromEntries(this.symbolToPath),
            lastUpdated: Date.now()
        };

        fs.writeFileSync(cachePath, JSON.stringify(serialized, null, 2), "utf-8");
        console.log("Repository Index saved to cache successfully.");
    }

    /**
     * Starts the FileSystemWatcher to incrementally update index nodes.
     */
    private startWatcher(): void {
        if (this.watcher) {
            this.watcher.dispose();
        }

        const workspaceRoot = this.getWorkspaceRoot();
        
        // Watch TS, TSX, JS, JSX files
        this.watcher = vscode.workspace.createFileSystemWatcher(
            new vscode.RelativePattern(workspaceRoot, "**/*.{ts,tsx,js,jsx}")
        );

        this.watcher.onDidChange(async (uri) => {
            console.log(`Incremental index update: File changed ${uri.fsPath}`);
            await this.indexFile(uri.fsPath);
            
            // Re-resolve dependencies for the changed file
            const node = this.index.get(uri.fsPath);
            if (node) {
                node.dependencies = await this.resolveDependenciesForNode(uri.fsPath, node.imports);
            }
            this.saveCache();
        });

        this.watcher.onDidCreate(async (uri) => {
            console.log(`Incremental index update: File created ${uri.fsPath}`);
            await this.indexFile(uri.fsPath);
            const node = this.index.get(uri.fsPath);
            if (node) {
                node.dependencies = await this.resolveDependenciesForNode(uri.fsPath, node.imports);
            }
            this.saveCache();
        });

        this.watcher.onDidDelete((uri) => {
            console.log(`Incremental index update: File deleted ${uri.fsPath}`);
            const oldNode = this.index.get(uri.fsPath);
            if (oldNode) {
                for (const sym of oldNode.symbols) {
                    if (this.symbolToPath.get(sym) === uri.fsPath) {
                        this.symbolToPath.delete(sym);
                    }
                }
            }
            this.index.delete(uri.fsPath);
            this.saveCache();
        });

        console.log("Repository Index FileSystemWatcher started.");
    }

    public getIndex(): Map<string, IndexNode> {
        return this.index;
    }

    public getSymbolToPath(): Map<string, string> {
        return this.symbolToPath;
    }

    public getEmbeddingService(): EmbeddingService | null {
        return this.embeddingService;
    }

    public getFilePathForSymbol(symbolName: string): string | undefined {
        return this.symbolToPath.get(symbolName);
    }

    public dispose(): void {
        if (this.watcher) {
            this.watcher.dispose();
        }
    }
}
