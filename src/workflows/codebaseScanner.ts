import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import * as ts from 'typescript';
import { ProviderManager } from '../providers/providerManager';
import { RepositoryIndexService } from '../context/repositoryIndexService';

interface FileCacheEntry {
    hash: string;
    summary: string;
}

interface CacheData {
    files: Record<string, FileCacheEntry>;
    folders: Record<string, string>;
}

export class CodebaseScanner {
    private cache: CacheData = { files: {}, folders: {} };
    private cacheLoaded = false;

    constructor(private readonly context: vscode.ExtensionContext) {}

    private getWorkspaceRoot(): string {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) {
            throw new Error("No active workspace folder found.");
        }
        return folder.uri.fsPath;
    }

    private getCacheFilePath(): string {
        const root = this.getWorkspaceRoot();
        const dir = path.join(root, ".ai", "docs");
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        return path.join(dir, "cache.json");
    }

    private loadCache() {
        if (this.cacheLoaded) return;
        this.cacheLoaded = true;
        
        const cachePath = this.getCacheFilePath();
        if (fs.existsSync(cachePath)) {
            try {
                const raw = fs.readFileSync(cachePath, "utf-8");
                this.cache = JSON.parse(raw);
            } catch (err) {
                console.error("[CodebaseScanner] Failed to parse docs cache:", err);
            }
        }
    }

    private saveCache() {
        const cachePath = this.getCacheFilePath();
        try {
            fs.writeFileSync(cachePath, JSON.stringify(this.cache, null, 2), "utf-8");
        } catch (err) {
            console.error("[CodebaseScanner] Failed to write docs cache:", err);
        }
    }

    private getMd5Hash(input: string): string {
        return crypto.createHash('md5').update(input).digest('hex');
    }

    private extractFileSkeleton(content: string, filePath: string): string {
        try {
            const sourceFile = ts.createSourceFile(
                filePath,
                content,
                ts.ScriptTarget.Latest,
                true
            );

            let skeleton = `// File: ${path.basename(filePath)}\n`;

            const visit = (node: ts.Node) => {
                if (ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) {
                    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
                    const isExported = modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword) || 
                                       (node.parent && ts.isSourceFile(node.parent) && ts.isExportAssignment(node.parent));
                    
                    if (isExported) {
                        const name = node.name ? node.name.text : "default";
                        if (ts.isClassDeclaration(node)) {
                            skeleton += `export class ${name} {\n`;
                            for (const member of node.members) {
                                if (ts.isMethodDeclaration(member) && member.name) {
                                    const mModifiers = ts.canHaveModifiers(member) ? ts.getModifiers(member) : undefined;
                                    const isPublic = !mModifiers?.some(m => m.kind === ts.SyntaxKind.PrivateKeyword);
                                    if (isPublic) {
                                        skeleton += `  ${member.name.getText()}(...): any;\n`;
                                    }
                                }
                            }
                            skeleton += `}\n`;
                        } else if (ts.isFunctionDeclaration(node)) {
                            const params = node.parameters.map(p => p.getText().split(":")[0].trim()).join(", ");
                            const returnType = node.type ? node.type.getText() : "any";
                            skeleton += `export function ${name}(${params}): ${returnType};\n`;
                        } else if (ts.isInterfaceDeclaration(node)) {
                            skeleton += `export interface ${name} {\n`;
                            for (const member of node.members) {
                                skeleton += `  ${member.getText()};\n`;
                            }
                            skeleton += `}\n`;
                        } else if (ts.isTypeAliasDeclaration(node)) {
                            skeleton += `export type ${name} = ${node.type.getText()};\n`;
                        }
                    }
                } else if (ts.isVariableStatement(node)) {
                    const modifiers = ts.canHaveModifiers(node) ? ts.getModifiers(node) : undefined;
                    const isExported = modifiers?.some(m => m.kind === ts.SyntaxKind.ExportKeyword);
                    if (isExported) {
                        for (const decl of node.declarationList.declarations) {
                            skeleton += `export const ${decl.name.getText()}: any;\n`;
                        }
                    }
                }
                ts.forEachChild(node, visit);
            };

            visit(sourceFile);
            return skeleton;
        } catch {
            return `// File: ${path.basename(filePath)} (Pre-parse failed)`;
        }
    }

    private async getLLMResponse(
        provider: any, 
        systemPrompt: string, 
        userPrompt: string,
        onTokenCallback?: (token: string) => void
    ): Promise<string> {
        return new Promise<string>(async (resolve, reject) => {
            let result = "";
            try {
                await provider.streamChat(
                    [
                        { role: "system", content: systemPrompt },
                        { role: "user", content: userPrompt }
                    ],
                    {
                        onToken: (token: string) => { 
                            result += token; 
                            if (onTokenCallback) {
                                onTokenCallback(token);
                            }
                        },
                        onComplete: () => { resolve(result.trim()); },
                        onError: (err: any) => { reject(err); }
                    }
                );
            } catch (err) {
                reject(err);
            }
        });
    }

    public async generateDocumentation(onStreamToken?: (token: string) => void): Promise<string> {
        // 1. Load API Key
        const apiKey = await this.context.secrets.get("anthropic-api-key");
        if (!apiKey) {
            throw new Error("Missing Anthropic API Key. Please set it in the AI Chat sidebar first.");
        }

        const providerManager = new ProviderManager(apiKey);
        const provider = providerManager.getProvider();

        this.loadCache();

        const indexService = RepositoryIndexService.getInstance();
        const indexMap = indexService.getIndex();
        const filePaths = Array.from(indexMap.keys());

        if (filePaths.length === 0) {
            throw new Error("No files found in index. Rebuild the repository index first.");
        }

        const workspaceRoot = this.getWorkspaceRoot();
        const fileSummaries: Record<string, string> = {};
        const folderGroups: Record<string, string[]> = {};

        // Step 2: Incremental File Summarization (Map Phase)
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: "Analyzing file skeletons...",
            cancellable: false
        }, async (progress) => {
            let count = 0;
            for (const filePath of filePaths) {
                count++;
                progress.report({
                    message: `Mapping file ${count}/${filePaths.length}: ${path.basename(filePath)}`,
                    increment: (1 / filePaths.length) * 100
                });

                try {
                    const content = fs.readFileSync(filePath, "utf-8");
                    const skeleton = this.extractFileSkeleton(content, filePath);
                    const hash = this.getMd5Hash(skeleton);

                    let summary = "";
                    const cached = this.cache.files[filePath];
                    if (cached && cached.hash === hash) {
                        summary = cached.summary;
                    } else {
                        const systemPrompt = `You are a codebase documentation scanner. Summarize the role and main exports of the following file in 2 sentences based on its skeleton structure. Be concise.`;
                        summary = await this.getLLMResponse(provider, systemPrompt, skeleton);
                        
                        // Cache it
                        this.cache.files[filePath] = { hash, summary };
                    }

                    const relPath = path.relative(workspaceRoot, filePath);
                    fileSummaries[filePath] = `- **${path.basename(filePath)}** (${relPath}): ${summary}`;

                    // Group by parent folder
                    const folderPath = path.dirname(filePath);
                    if (!folderGroups[folderPath]) {
                        folderGroups[folderPath] = [];
                    }
                    folderGroups[folderPath].push(fileSummaries[filePath]);

                } catch (err) {
                    console.error(`Failed to summarize file ${filePath}:`, err);
                }
            }
        });

        this.saveCache();

        // Step 3: Hierarchical Rollup (Reduce Phase)
        const folderSummaries: Record<string, string> = {};
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: "Summarizing folder boundaries...",
            cancellable: false
        }, async (progress) => {
            const folders = Object.keys(folderGroups);
            let count = 0;

            for (const folderPath of folders) {
                count++;
                const relFolder = path.relative(workspaceRoot, folderPath) || "Root";
                progress.report({
                    message: `Reducing folder ${count}/${folders.length}: ${relFolder}`,
                    increment: (1 / folders.length) * 100
                });

                const filesInFolder = folderGroups[folderPath].join("\n");
                const hashInput = filesInFolder;
                const folderHash = this.getMd5Hash(hashInput);

                let summary = "";
                const cachedFolderSummary = this.cache.folders[folderPath];
                // We use cache if exists
                if (cachedFolderSummary && this.cache.folders[folderPath + "_hash"] === folderHash) {
                    summary = cachedFolderSummary;
                } else {
                    const systemPrompt = `You are a codebase architecture reviewer. Roll up the following file summaries into a folder-level summary for '${relFolder}'. Describe the overall role of this directory in 3 sentences maximum.`;
                    summary = await this.getLLMResponse(provider, systemPrompt, filesInFolder);
                    
                    this.cache.folders[folderPath] = summary;
                    this.cache.folders[folderPath + "_hash"] = folderHash;
                }

                folderSummaries[folderPath] = `### 📂 Folder: \`${relFolder}\`\n${summary}\n\n**Contents:**\n${filesInFolder}\n`;
            }
        });

        this.saveCache();

        // Step 4: System Synthesis
        let docReport = "";
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: "Generating system architecture report...",
            cancellable: false
        }, async () => {
            const mergedFolderSummaries = Object.values(folderSummaries).join("\n---\n");
            
            // Build simple dependency structure from index
            let relationMap = "";
            for (const [filePath, node] of indexMap.entries()) {
                if (node.dependencies && node.dependencies.length > 0) {
                    const folderSrc = path.relative(workspaceRoot, path.dirname(filePath)) || "Root";
                    for (const dep of node.dependencies) {
                        const folderDst = path.relative(workspaceRoot, path.dirname(dep)) || "Root";
                        if (folderSrc !== folderDst) {
                            relationMap += `${folderSrc} -> ${folderDst}\n`;
                        }
                    }
                }
            }

            // Deduplicate relations
            const relLines = [...new Set(relationMap.trim().split("\n"))].join("\n");

            const systemPrompt = `You are a Principal Software Architect.
Synthesize the provided folder-level summaries and folder-level dependencies into a single, cohesive High-Level Design (HLD) architecture report for the project.

Your output must include:
1. # Architecture & High-Level Design Report
2. ## System Architecture Summary (concise summary of the app structure)
3. ## Module Dependencies (draw a clean, valid Mermaid diagram showing relations: graph TD; A[FolderA] --> B[FolderB])
4. ## Folder Layouts (summarize each directory)
5. ## Architectural Issues (highlight coupling, circular references, or design flaws, if any)`;

            const userPrompt = `Folder Summaries:\n${mergedFolderSummaries}\n\nFolder Relations:\n${relLines}`;
            docReport = await this.getLLMResponse(provider, systemPrompt, userPrompt, onStreamToken);
        });

        // Write HLD report to workspace root: architecture_report.md
        const docReportPath = path.join(workspaceRoot, "architecture_report.md");
        fs.writeFileSync(docReportPath, docReport, "utf-8");
        vscode.window.showInformationMessage(`Architecture report generated: architecture_report.md`);

        return docReport;
    }
}
