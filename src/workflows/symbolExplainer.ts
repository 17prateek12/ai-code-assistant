import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { RepositoryIndexService } from '../context/repositoryIndexService';
import { ProviderManager } from '../providers/providerManager';

export class SymbolExplainer {
    constructor(private readonly context: vscode.ExtensionContext) {}

    private async getLLMResponse(provider: any, systemPrompt: string, userPrompt: string, onTokenCallback?: (token: string) => void): Promise<string> {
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

    public async explainSymbol(symbolName: string, onStreamToken?: (token: string) => void): Promise<string> {
        // 1. Get API Key
        const apiKey = await this.context.secrets.get("anthropic-api-key");
        if (!apiKey) {
            throw new Error("Missing Anthropic API Key. Please set it in the AI Chat sidebar first.");
        }

        const providerManager = new ProviderManager(apiKey);
        const provider = providerManager.getProvider();

        const indexService = RepositoryIndexService.getInstance();
        const symbolToPath = indexService.getSymbolToPath();
        const indexMap = indexService.getIndex();

        // 2. Lookup symbol in the index
        let resolvedPath = symbolToPath.get(symbolName);
        
        // Case-insensitive fallback check
        if (!resolvedPath) {
            for (const [sym, fPath] of symbolToPath.entries()) {
                if (sym.toLowerCase() === symbolName.toLowerCase()) {
                    symbolName = sym; // Align casing
                    resolvedPath = fPath;
                    break;
                }
            }
        }

        if (!resolvedPath) {
            const errorMsg = `❌ Could not locate the symbol \`${symbolName}\` in the repository index. Try checking the spelling or verify that the file containing it is indexed.`;
            if (onStreamToken) onStreamToken(errorMsg);
            return errorMsg;
        }

        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || "";
        const relativeDefPath = path.relative(workspaceRoot, resolvedPath);

        // 3. Find references (files that import this definition path)
        const references: string[] = [];
        for (const [filePath, node] of indexMap.entries()) {
            if (node.dependencies && node.dependencies.includes(resolvedPath)) {
                references.push(path.relative(workspaceRoot, filePath));
            }
        }

        const refList = references.length > 0
            ? references.map(r => `- \`${r}\``).join("\n")
            : "No active workspace imports/dependencies detected in other files.";

        const updateMsg = `🔍 **Located Symbol \`${symbolName}\`**\n📍 **Definition File:** \`${relativeDefPath}\`\n🔗 **Imported By:**\n${refList}\n\n*Generating explanation...*\n\n`;
        if (onStreamToken) onStreamToken(updateMsg);

        // 4. Read definition file to extract contextual lines
        let codeSnippet = "";
        try {
            const fileLines = fs.readFileSync(resolvedPath, "utf-8").split("\n");
            // Find lines containing the symbol declaration to show surrounding code
            let declLine = -1;
            for (let i = 0; i < fileLines.length; i++) {
                if (fileLines[i].includes(symbolName) && (fileLines[i].includes("class") || fileLines[i].includes("function") || fileLines[i].includes("interface") || fileLines[i].includes("const") || fileLines[i].includes("let") || fileLines[i].includes("type"))) {
                    declLine = i;
                    break;
                }
            }
            if (declLine !== -1) {
                const start = Math.max(0, declLine - 5);
                const end = Math.min(fileLines.length - 1, declLine + 25);
                codeSnippet = fileLines.slice(start, end + 1).join("\n");
            } else {
                codeSnippet = fileLines.slice(0, 50).join("\n"); // fallback to first 50 lines
            }
        } catch (readErr) {
            console.error(readErr);
            codeSnippet = "Could not read source code files.";
        }

        const systemPrompt = `You are an expert codebase intelligence assistant.
Explain the role, signature, and usage of the selected symbol based on its AST index definition and codebase references.
Provide a clean explanation with examples.`;

        const userPrompt = `Symbol Name: ${symbolName}
Definition File: ${relativeDefPath}
Workspace References:
${refList}

Source Code Context (Definition File):
====================
${codeSnippet}
====================`;

        const explanation = await this.getLLMResponse(provider, systemPrompt, userPrompt, onStreamToken);
        return explanation;
    }
}
