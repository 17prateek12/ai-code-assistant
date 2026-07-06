import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';

interface ChannelWeights {
    vector: number;
    symbol: number;
    path: number;
}

export class ConfidenceService {
    private weights: ChannelWeights = { vector: 1.0, symbol: 1.0, path: 1.0 };
    private initialized = false;

    private getWorkspaceRoot(): string | null {
        return vscode.workspace.workspaceFolders?.[0]?.uri.fsPath || null;
    }

    private getWeightsFilePath(): string | null {
        const root = this.getWorkspaceRoot();
        if (!root) return null;
        const dir = path.join(root, ".ai", "graph");
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        return path.join(dir, "confidence-weights.json");
    }

    private loadWeights() {
        if (this.initialized) return;
        this.initialized = true;

        const filePath = this.getWeightsFilePath();
        if (filePath && fs.existsSync(filePath)) {
            try {
                const raw = fs.readFileSync(filePath, "utf-8");
                this.weights = { ...this.weights, ...JSON.parse(raw) };
            } catch (err) {
                console.error("[ConfidenceService] Failed to load weights:", err);
            }
        }
    }

    private saveWeights() {
        const filePath = this.getWeightsFilePath();
        if (!filePath) return;
        try {
            fs.writeFileSync(filePath, JSON.stringify(this.weights, null, 2), "utf-8");
        } catch (err) {
            console.error("[ConfidenceService] Failed to save weights:", err);
        }
    }

    public reinforceSuccess(channel: 'vector' | 'symbol' | 'path') {
        this.loadWeights();
        const current = this.weights[channel];
        this.weights[channel] = Math.min(1.0, current + 0.1 * (1.0 - current));
        this.saveWeights();
        console.log(`[ConfidenceService] Reinforced success for ${channel}. New weight: ${this.weights[channel].toFixed(3)}`);
    }

    public reinforceFailure(channel: 'vector' | 'symbol' | 'path') {
        this.loadWeights();
        const current = this.weights[channel];
        this.weights[channel] = Math.max(0.1, current - 0.2);
        this.saveWeights();
        console.log(`[ConfidenceService] Penalized failure for ${channel}. New weight: ${this.weights[channel].toFixed(3)}`);
    }

    public calculate(
        explicitMatches: number,
        semanticMatches: number,
        channels: { vector: boolean; symbol: boolean; path: boolean } = { vector: false, symbol: false, path: false }
    ) {
        this.loadWeights();
        
        let confidence = 0;
        const reasons: string[] = [];

        if (explicitMatches > 0) {
            const symWeight = channels.symbol ? this.weights.symbol : 1.0;
            const pathWeight = channels.path ? this.weights.path : 1.0;
            const contribution = 70 * Math.max(symWeight, pathWeight);
            confidence += contribution;
            reasons.push(`Explicit file/symbol matches found (Weighted confidence contribution: ${contribution.toFixed(1)})`);
        }

        if (semanticMatches > 0) {
            const vecWeight = channels.vector ? this.weights.vector : 1.0;
            const contribution = 20 * vecWeight;
            confidence += contribution;
            reasons.push(`Semantic vector matches found (Weighted confidence contribution: ${contribution.toFixed(1)})`);
        }

        if (explicitMatches === 0 && semanticMatches === 0) {
            reasons.push("No relevant files resolved.");
        }

        return {
            confidence: Math.min(100, Math.round(confidence)),
            reasons,
        };
    }
}