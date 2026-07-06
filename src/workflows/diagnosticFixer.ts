import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { DiagnosticService } from '../context/diagnosticService';
import { ProviderManager } from '../providers/providerManager';

export class DiagnosticFixer {
    private diagnosticService = new DiagnosticService();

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

    public async runFix(onStreamToken?: (token: string) => void): Promise<string> {
        // 1. Get API Key
        const apiKey = await this.context.secrets.get("anthropic-api-key");
        if (!apiKey) {
            throw new Error("Missing Anthropic API Key. Please set it in the AI Chat sidebar first.");
        }

        const providerManager = new ProviderManager(apiKey);
        const provider = providerManager.getProvider();

        // 2. Fetch diagnostics
        const diagnostics = vscode.languages.getDiagnostics();
        const filesWithErrors: { uri: vscode.Uri; issues: vscode.Diagnostic[] }[] = [];

        for (const [uri, issues] of diagnostics) {
            const errors = issues.filter(issue => 
                issue.severity === vscode.DiagnosticSeverity.Error || 
                issue.severity === vscode.DiagnosticSeverity.Warning
            );
            if (errors.length > 0) {
                filesWithErrors.push({ uri, issues: errors });
            }
        }

        if (filesWithErrors.length === 0) {
            const msg = "✅ No active compilation errors or warnings detected in the workspace!";
            if (onStreamToken) onStreamToken(msg);
            return msg;
        }

        let summaryReport = "# 🔧 Diagnostic Auto-Fix Report\n\n";

        // 3. Process first 3 files to prevent overload
        for (const fileItem of filesWithErrors.slice(0, 3)) {
            const filePath = fileItem.uri.fsPath;
            const relativePath = vscode.workspace.asRelativePath(filePath);
            
            const fileIssues = fileItem.issues.map(issue => 
                `- Line ${issue.range.start.line + 1}: [Severity ${issue.severity}] ${issue.message}`
            ).join("\n");

            const updateMsg = `\n\n### 🛠️ Repairing: \`${relativePath}\`\n**Identified Problems:**\n${fileIssues}\n\n*Streaming proposed fix...*\n\n`;
            if (onStreamToken) onStreamToken(updateMsg);
            summaryReport += `### 📂 File: \`${relativePath}\`\n${fileIssues}\n\n`;

            try {
                const content = fs.readFileSync(filePath, "utf-8");

                const systemPrompt = `You are a precise automated compiler-error fixer.
You will be given a file's content and its compiler diagnostics.
Your task is to fix the issues listed in the diagnostics and output ONLY the complete, corrected code content for the file.

CRITICAL RULES:
1. Return ONLY the complete dropping-in replacement file content.
2. DO NOT wrap the output in markdown code blocks (\`\`\`js or similar).
3. DO NOT include any comments, conversational explanations, or warnings.
4. Keep modifications minimal to resolve the bugs.`;

                const userPrompt = `File Path: ${relativePath}\n\nDiagnostics:\n${fileIssues}\n\nOriginal Code:\n====================\n${content}\n====================`;

                let fixedCode = await this.getLLMResponse(provider, systemPrompt, userPrompt, onStreamToken);

                // Clean LLM output of stray fences
                if (fixedCode.startsWith("```")) {
                    const lines = fixedCode.split("\n");
                    if (lines[0].startsWith("```")) lines.shift();
                    if (lines[lines.length - 1].startsWith("```")) lines.pop();
                    fixedCode = lines.join("\n");
                }

                // Write the corrected code back to disk
                fs.writeFileSync(filePath, fixedCode, "utf-8");
                
                const completeMsg = `\n\n✅ **Successfully resolved diagnostics for \`${relativePath}\`**\n`;
                if (onStreamToken) onStreamToken(completeMsg);
                summaryReport += `*Status: Fixed on disk.*\n\n`;

            } catch (fileErr) {
                const errMsg = `\n❌ Failed to repair file: ${(fileErr as Error).message}\n`;
                if (onStreamToken) onStreamToken(errMsg);
                summaryReport += `*Status: Repair failed (${(fileErr as Error).message}).*\n\n`;
            }
        }

        // Output summary report to workspace root: fix_report.md
        const workspaceRoot = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
        if (workspaceRoot) {
            const reportPath = path.join(workspaceRoot, "fix_report.md");
            fs.writeFileSync(reportPath, summaryReport, "utf-8");
            if (onStreamToken) onStreamToken(`\n\n📄 **Auto-Fix summary report saved to \`fix_report.md\`**`);
        }

        return summaryReport;
    }
}
