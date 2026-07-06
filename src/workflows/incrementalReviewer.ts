import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { exec } from 'child_process';
import * as util from 'util';
import { ProviderManager } from '../providers/providerManager';
import { DiagnosticService } from '../context/diagnosticService';

const execPromise = util.promisify(exec);

export class IncrementalReviewer {
    private diagnosticService = new DiagnosticService();

    constructor(private readonly context: vscode.ExtensionContext) {}

    private getWorkspaceRoot(): string {
        const folder = vscode.workspace.workspaceFolders?.[0];
        if (!folder) {
            throw new Error("No active workspace folder found.");
        }
        return folder.uri.fsPath;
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

    public async runReview(onStreamToken?: (token: string) => void): Promise<string> {
        // 1. Get API Key
        const apiKey = await this.context.secrets.get("anthropic-api-key");
        if (!apiKey) {
            throw new Error("Missing Anthropic API Key. Please set it in the AI Chat sidebar first.");
        }

        const providerManager = new ProviderManager(apiKey);
        const provider = providerManager.getProvider();

        const workspaceRoot = this.getWorkspaceRoot();

        // 2. Fetch Git Diff
        let diff = "";
        try {
            // First check if inside a git work tree
            await execPromise("git rev-parse --is-inside-work-tree", { cwd: workspaceRoot });
            
            // Try git diff HEAD
            try {
                const { stdout } = await execPromise("git diff HEAD", { cwd: workspaceRoot });
                diff = stdout.trim();
            } catch (headErr) {
                // Fallback: no commits in repository yet, try basic git diff
                const { stdout } = await execPromise("git diff", { cwd: workspaceRoot });
                diff = stdout.trim();
            }
        } catch (err) {
            console.error("[IncrementalReviewer] Git check failed:", err);
            throw new Error("The active workspace is not initialized as a Git repository, or git is not installed. To run incremental reviews, please initialize a git repository ('git init') and commit your base files.");
        }

        if (!diff) {
            vscode.window.showInformationMessage("No uncommitted changes detected in git diff.");
            return "No uncommitted changes detected in the workspace git diff.";
        }

        // 3. Fetch Diagnostics
        const diagnostics = this.diagnosticService.getDiagnostics();
        const formattedDiagnostics = diagnostics.join("\n---\n");

        let reviewResult = "";

        // 4. Run LLM review
        await vscode.window.withProgress({
            location: vscode.ProgressLocation.Notification,
            title: "Reviewing code modifications...",
            cancellable: false
        }, async () => {
            const systemPrompt = `You are an expert Senior Code Reviewer and Quality Assurance Engineer.
Review the user's uncommitted git modifications. Cross-reference them with the active compiler diagnostics/warnings.

Your output must include:
1. # Incremental Code Review Report
2. ## Modifications Overview (briefly explain what files were edited and why)
3. ## Diagnostics Analysis (check if any compiler diagnostics relate to these changes or need fixing)
4. ## Code Quality & Best Practices (highlight code style, potential bugs, edge-cases, or optimizations)
5. ## Actionable Recommendations (direct suggestions to apply)`;

            const userPrompt = `Git Diff:\n${diff}\n\nActive Compiler Diagnostics:\n${formattedDiagnostics || "No diagnostics detected."}`;
            reviewResult = await this.getLLMResponse(provider, systemPrompt, userPrompt, onStreamToken);
        });

        // 5. Output report to workspace root: review_report.md
        const reviewReportPath = path.join(workspaceRoot, "review_report.md");
        fs.writeFileSync(reviewReportPath, reviewResult, "utf-8");
        vscode.window.showInformationMessage(`Review report generated: review_report.md`);

        return reviewResult;
    }
}
