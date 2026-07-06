import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { exec } from 'child_process';
import * as util from 'util';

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
            // First check if it is a git work tree
            await execPromise("git rev-parse --is-inside-work-tree", { cwd: root });
            
            // Add and commit
            const relativeMemoryPath = path.relative(root, filePath);
            await execPromise(`git add "${relativeMemoryPath}"`, { cwd: root });
            
            // Execute commit (escaped safely for cmd/powershell/bash)
            const safeCommitMsg = `AI Memory: remembered ${fact.replace(/"/g, '\\"')}`;
            await execPromise(`git commit -m "${safeCommitMsg}"`, { cwd: root });
            
            gitMessage = "Memory committed to Git successfully.";
        } catch (gitErr) {
            console.warn("[GitAgentMemory] Git auto-commit failed:", gitErr);
            gitMessage = "Saved locally. Git auto-commit skipped (non-git repo or missing author credentials).";
        }

        return gitMessage;
    }
}
