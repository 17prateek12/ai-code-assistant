import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { RepositoryIndexService } from '../context/repositoryIndexService';
import { HybridRetrievalEngine } from '../context/graph/hybridRetrievalEngine';
import { ProviderManager } from '../providers/providerManager';
import { GitAgentHookRunner } from './gitagentHookRunner';

interface FileEdit {
    startLine: number;
    endLine: number;
    replacement: string;
}

interface RefactorPlanEntry {
    filePath: string;
    edits: FileEdit[];
}

export class RefactoringManager {
    private retrievalEngine = new HybridRetrievalEngine();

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

    public async runRefactor(instruction: string, onStreamToken?: (token: string) => void): Promise<string> {
        // 1. Get API Key & initialize provider
        const apiKey = await this.context.secrets.get("anthropic-api-key");
        if (!apiKey) {
            throw new Error("Missing Anthropic API Key. Please set it in the AI Chat sidebar first.");
        }

        const providerManager = new ProviderManager(apiKey);
        const provider = providerManager.getProvider();

        const indexService = RepositoryIndexService.getInstance();
        const symbolToPath = indexService.getSymbolToPath();
        const indexMap = indexService.getIndex();
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || "";

        if (onStreamToken) onStreamToken("🔍 Analyzing codebase dependencies and matching files...\n");

        // 2. Resolve target files
        const targetFiles = new Set<string>();

        // Check if query contains any symbol names
        const queryWords = instruction.split(/[^a-z0-9]+/i).filter(w => w.length > 2);
        for (const word of queryWords) {
            for (const [sym, filePath] of symbolToPath.entries()) {
                if (sym.toLowerCase() === word.toLowerCase()) {
                    targetFiles.add(filePath);
                    // Find files that depend on this file
                    for (const [depFilePath, node] of indexMap.entries()) {
                        if (node.dependencies && node.dependencies.includes(filePath)) {
                            targetFiles.add(depFilePath);
                        }
                    }
                }
            }
        }

        // Fallback: If no symbol matches, use hybrid retrieval to seed target files
        if (targetFiles.size === 0) {
            const resolved = await this.retrievalEngine.retrieveRelevantFiles(instruction, 5);
            for (const item of resolved) {
                targetFiles.add(item.filePath);
            }
        }

        if (targetFiles.size === 0) {
            const msg = "❌ Could not identify any target files for the refactoring request.";
            if (onStreamToken) onStreamToken(msg);
            return msg;
        }

        const targetsList = Array.from(targetFiles).map(f => `- \`${path.relative(workspaceRoot, f)}\``).join("\n");
        if (onStreamToken) onStreamToken(`📂 **Target files identified for refactoring:**\n${targetsList}\n\n🤖 Generating multi-file edit plan...\n\n`);

        // 3. Prepare code context for targeted files
        let filesContext = "";
        for (const filePath of targetFiles) {
            try {
                const relativePath = path.relative(workspaceRoot, filePath);
                const content = fs.readFileSync(filePath, "utf-8");
                filesContext += `### File: ${relativePath}\n====================\n${content}\n====================\n\n`;
            } catch (err) {
                console.warn(`[RefactoringManager] Failed to read file ${filePath}:`, err);
            }
        }

        const systemPrompt = `You are a precise multi-file codebase refactoring planner.
You will receive a refactoring instruction and the contents of all relevant files.
Your task is to generate the edits required to fulfill the refactoring request.

CRITICAL RULES:
1. Return ONLY a valid JSON array of refactor plan entries.
2. DO NOT wrap the output in markdown code blocks (\`\`\`json or similar).
3. DO NOT include any conversational comments, warnings, or explanations.
4. Keep changes minimal and clean.

The JSON format MUST be exactly:
[
  {
    "filePath": "relative/file/path",
    "edits": [
      {
        "startLine": 12,
        "endLine": 15,
        "replacement": "new replacement code lines..."
      }
    ]
  }
]`;

        const userPrompt = `Refactoring Request: ${instruction}\n\nCode Context:\n\n${filesContext}`;

        let rawResponse = await this.getLLMResponse(provider, systemPrompt, userPrompt, onStreamToken);

        // Strip stray code blocks if LLM output wrapped it
        if (rawResponse.startsWith("```")) {
            const lines = rawResponse.split("\n");
            if (lines[0].startsWith("```")) lines.shift();
            if (lines[lines.length - 1].startsWith("```")) lines.pop();
            rawResponse = lines.join("\n").trim();
        }

        // 4. Apply the JSON plan via WorkspaceEdit
        try {
            const plan: RefactorPlanEntry[] = JSON.parse(rawResponse);
            const workspaceEdit = new vscode.WorkspaceEdit();

            let totalEditsApplied = 0;
            const appliedFiles: string[] = [];

            for (const filePlan of plan) {
                const absolutePath = path.isAbsolute(filePlan.filePath) 
                    ? filePlan.filePath 
                    : path.join(workspaceRoot, filePlan.filePath);

                if (!fs.existsSync(absolutePath)) {
                    console.warn(`[RefactoringManager] File does not exist: ${absolutePath}`);
                    continue;
                }

                const uri = vscode.Uri.file(absolutePath);
                
                for (const edit of filePlan.edits) {
                    // Map 1-indexed lines to 0-indexed vscode Positions
                    const startPos = new vscode.Position(edit.startLine - 1, 0);
                    
                    // To replace the entire endLine, we set the end position to line: endLine, character: 0
                    // (which refers to the start of the next line, deleting the endLine content completely).
                    const endPos = new vscode.Position(edit.endLine, 0);
                    const range = new vscode.Range(startPos, endPos);
                    
                    workspaceEdit.replace(uri, range, edit.replacement.endsWith("\n") ? edit.replacement : edit.replacement + "\n");
                    totalEditsApplied++;
                }
                appliedFiles.push(filePlan.filePath);
            }

            if (totalEditsApplied > 0) {
                const success = await vscode.workspace.applyEdit(workspaceEdit);
                if (success) {
                    await vscode.workspace.saveAll(true);

                    // Run pre-commit hooks
                    if (onStreamToken) onStreamToken("\n\n⚙️ Running pre-commit validation hooks...");
                    const hookResult = await GitAgentHookRunner.runPreCommitHook();
                    if (!hookResult.success) {
                        const warnMsg = `\n\n⚠️ **Warning: pre-commit hook checks failed:**\n\`\`\`\n${hookResult.output.substring(0, 300)}\n\`\`\`\n`;
                        if (onStreamToken) onStreamToken(warnMsg);
                    } else {
                        if (onStreamToken) onStreamToken("\n\n✅ Pre-commit hook checks passed successfully.");
                    }

                    // Run post-commit hooks
                    await GitAgentHookRunner.runPostCommitHook();

                    const summary = `\n\n✅ **Successfully applied refactoring plan!**\n🛠️ Applied ${totalEditsApplied} edits across ${appliedFiles.length} files:\n${appliedFiles.map(f => `- \`${f}\``).join("\n")}`;
                    if (onStreamToken) onStreamToken(summary);
                    return summary;
                } else {
                    throw new Error("VS Code failed to apply workspace edit transaction.");
                }
            } else {
                const summary = "\n\n⚠️ No edits were resolved in the refactoring plan.";
                if (onStreamToken) onStreamToken(summary);
                return summary;
            }

        } catch (parseErr) {
            const errMsg = `\n\n❌ Failed to parse refactoring plan JSON: ${(parseErr as Error).message}\nEnsure the LLM responded with valid JSON matching the schema.`;
            if (onStreamToken) onStreamToken(errMsg);
            return errMsg;
        }
    }
}
