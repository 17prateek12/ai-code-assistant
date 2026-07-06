import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';

export class AuditLogger {
    private static getWorkspaceRoot(): string | null {
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || null;
    }

    private static getLogFilePath(): string | null {
        const root = this.getWorkspaceRoot();
        if (!root) return null;
        const dir = path.join(root, ".ai");
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        return path.join(dir, "audit.jsonl");
    }

    public static logEvent(event: string, details: Record<string, any>): void {
        const filePath = this.getLogFilePath();
        if (!filePath) return;

        const logEntry = {
            timestamp: new Date().toISOString(),
            event,
            ...details
        };

        try {
            fs.appendFileSync(filePath, JSON.stringify(logEntry) + "\n", "utf-8");
        } catch (err) {
            console.error("[AuditLogger] Failed to write audit log:", err);
        }
    }
}
