import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { exec } from 'child_process';
import * as util from 'util';
import { ProviderManager } from '../providers/providerManager';

const execPromise = util.promisify(exec);

export class GitAgentMemoryManager {
    constructor(private readonly context: vscode.ExtensionContext) {}

    private getWorkspaceRoot(): string | null {
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || null;
    }

    private getMemoryDirPath(): string | null {
        const root = this.getWorkspaceRoot();
        if (!root) return null;
        return path.join(root, ".agents", "memory");
    }

    public getMemoryFilePath(): string | null {
        const dir = this.getMemoryDirPath();
        if (!dir) return null;
        return path.join(dir, "facts.md");
    }

    public readMemoryContent(): string {
        const filePath = this.getMemoryFilePath();
        if (filePath && fs.existsSync(filePath)) {
            try {
                return fs.readFileSync(filePath, "utf-8").trim();
            } catch (err) {
                console.error("[GitAgentMemory] Failed to read memory file:", err);
            }
        }
        return "";
    }

    private async runArchive(filePath: string, bulletPoints: string[], root: string): Promise<void> {
        const apiKey = await this.context.secrets.get("anthropic-api-key");
        if (!apiKey) {
            console.warn("[GitAgentMemory] Missing API Key. Skipping memory compaction.");
            return;
        }

        console.log("[GitAgentMemory] Compacting memories file (bullet points count exceeded 50)...");

        const providerManager = new ProviderManager(apiKey);
        const provider = providerManager.getProvider();

        const systemPrompt = `You are a precise context compression assistant.
Your task is to merge and summarize a large list of long-term memories/facts into a compact list of high-level guidelines and directives.
Limit the output to a maximum of 10 clean, unified bullet points.`;

        const userPrompt = `Below is a list of long-term memories saved in the workspace. Merge and compress them into a maximum of 10 high-level guidelines. Do not include date stamps or conversational explanations. Only return the raw bullet points (starting with "- "):

${bulletPoints.join("\n")}`;

        try {
            const summary = await new Promise<string>(async (resolve, reject) => {
                let result = "";
                await provider.streamChat(
                    [
                        { role: "system", content: systemPrompt },
                        { role: "user", content: userPrompt }
                    ],
                    {
                        onToken: (token: string) => { result += token; },
                        onComplete: () => { resolve(result.trim()); },
                        onError: (err: any) => { reject(err); }
                    }
                );
            });

            if (summary) {
                const dateString = new Date().toLocaleDateString();
                const compactedContent = `# AI Long-Term Memories\n\nThis file contains key decisions, settings, and facts remembered by the AI Assistant (Compacted and archived on ${dateString}).\n\n${summary}\n`;
                
                fs.writeFileSync(filePath, compactedContent, "utf-8");

                // Git commit checkpoint
                try {
                    await execPromise("git rev-parse --is-inside-work-tree", { cwd: root });
                    const relativeMemoryPath = path.relative(root, filePath);
                    await execPromise(`git add "${relativeMemoryPath}"`, { cwd: root });
                    await execPromise('git commit -m "AI Memory: compacted and archived facts file"', { cwd: root });
                    console.log("[GitAgentMemory] Memory compaction committed to Git.");
                } catch (gitErr) {
                    console.warn("[GitAgentMemory] Git commit for compaction failed:", gitErr);
                }
            }
        } catch (err) {
            console.error("[GitAgentMemory] Failed to run memory compaction LLM request:", err);
        }
    }

    public async remember(fact: string): Promise<string> {
        const root = this.getWorkspaceRoot();
        if (!root) {
            throw new Error("No active workspace folder found.");
        }

        const dir = this.getMemoryDirPath();
        if (dir && !fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }

        const filePath = this.getMemoryFilePath();
        if (!filePath) {
            throw new Error("Failed to resolve memory file path.");
        }

        const dateString = new Date().toLocaleDateString();
        const memoryLine = `- ${fact} (Remembered on ${dateString})\n`;

        let existing = "";
        if (fs.existsSync(filePath)) {
            existing = fs.readFileSync(filePath, "utf-8");
        } else {
            existing = "# AI Long-Term Memories\n\nThis file contains key decisions, settings, and facts remembered by the AI Assistant.\n\n";
        }

        const updated = existing.endsWith("\n") ? existing + memoryLine : existing + "\n" + memoryLine;
        fs.writeFileSync(filePath, updated, "utf-8");

        // Try git auto-commit
        let gitMessage = "";
        try {
            await execPromise("git rev-parse --is-inside-work-tree", { cwd: root });
            const relativeMemoryPath = path.relative(root, filePath);
            await execPromise(`git add "${relativeMemoryPath}"`, { cwd: root });
            const safeCommitMsg = `AI Memory: remembered ${fact.replace(/"/g, '\\"')}`;
            await execPromise(`git commit -m "${safeCommitMsg}"`, { cwd: root });
            gitMessage = "Memory committed to Git successfully.";
        } catch (gitErr) {
            console.warn("[GitAgentMemory] Git auto-commit failed:", gitErr);
            gitMessage = "Saved locally. Git auto-commit skipped (non-git repo or missing author credentials).";
        }

        // Trigger memory archival if count of bullet points exceeds 50
        const lines = updated.split("\n");
        const bulletPoints = lines.filter(l => l.trim().startsWith("- "));
        if (bulletPoints.length > 50) {
            await this.runArchive(filePath, bulletPoints, root);
            gitMessage += " (Facts file compacted and archived due to overflow).";
        }

        return gitMessage;
    }
}
