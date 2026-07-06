import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import * as ts from 'typescript';
import { OpenAI } from 'openai';

export interface ChunkEntry {
    startLine: number;
    endLine: number;
    text: string;
    hash: string;
    embedding: number[];
}

interface FileEmbeddings {
    chunks: ChunkEntry[];
}

interface EmbeddingsCache {
    files: Record<string, FileEmbeddings>;
}

export class EmbeddingService {
    private cache: EmbeddingsCache = { files: {} };
    private cacheLoaded = false;
    private openaiClient: OpenAI | null = null;
    private initializedOpenAI = false;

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
        const dir = path.join(root, ".ai", "graph");
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, { recursive: true });
        }
        return path.join(dir, "embeddings.json");
    }

    private async initOpenAI() {
        if (this.initializedOpenAI) return;
        this.initializedOpenAI = true;

        // Try to get OpenAI API key
        if (this.context && this.context.secrets) {
            const apiKey = await this.context.secrets.get("openai-api-key");
            if (apiKey) {
                this.openaiClient = new OpenAI({ apiKey });
                console.log("[EmbeddingService] OpenAI Embeddings client initialized.");
            }
        }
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
                console.error("[EmbeddingService] Failed to load embeddings cache:", err);
            }
        }
    }

    private saveCache() {
        const cachePath = this.getCacheFilePath();
        try {
            fs.writeFileSync(cachePath, JSON.stringify(this.cache, null, 2), "utf-8");
        } catch (err) {
            console.error("[EmbeddingService] Failed to save embeddings cache:", err);
        }
    }

    private getMd5Hash(input: string): string {
        return crypto.createHash('md5').update(input).digest('hex');
    }

    public calculateCosineSimilarity(vecA: number[], vecB: number[]): number {
        if (vecA.length !== vecB.length) return 0;
        let dotProduct = 0;
        let normA = 0;
        let normB = 0;
        for (let i = 0; i < vecA.length; i++) {
            dotProduct += vecA[i] * vecB[i];
            normA += vecA[i] * vecA[i];
            normB += vecB[i] * vecB[i];
        }
        if (normA === 0 || normB === 0) return 0;
        return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
    }

    private generateLocalVector(text: string): number[] {
        const dimensions = 256;
        const vector = new Array(dimensions).fill(0);
        const words = text.toLowerCase().split(/[^a-z0-9]+/i).filter(w => w.length > 1);

        for (const word of words) {
            let hash = 5381;
            for (let i = 0; i < word.length; i++) {
                hash = (hash * 33) ^ word.charCodeAt(i);
            }
            const index = Math.abs(hash) % dimensions;
            vector[index] += 1;
        }

        const magnitude = Math.sqrt(vector.reduce((sum, val) => sum + val * val, 0));
        if (magnitude > 0) {
            for (let i = 0; i < dimensions; i++) {
                vector[i] /= magnitude;
            }
        }
        return vector;
    }

    private async generateEmbedding(text: string): Promise<number[]> {
        await this.initOpenAI();
        if (this.openaiClient) {
            try {
                const response = await this.openaiClient.embeddings.create({
                    model: "text-embedding-3-small",
                    input: text
                });
                return response.data[0].embedding;
            } catch (err) {
                console.error("[EmbeddingService] OpenAI Embeddings API call failed, falling back to local term vector:", err);
            }
        }
        return this.generateLocalVector(text);
    }

    public async getQueryEmbedding(query: string): Promise<number[]> {
        return this.generateEmbedding(query);
    }

    private chunkFileAST(content: string, filePath: string): { startLine: number; endLine: number; text: string }[] {
        const sourceFile = ts.createSourceFile(
            filePath,
            content,
            ts.ScriptTarget.Latest,
            true
        );

        const chunks: { startLine: number; endLine: number; text: string }[] = [];
        const lines = content.split("\n");

        const getLineNum = (pos: number) => {
            return sourceFile.getLineAndCharacterOfPosition(pos).line + 1;
        };

        const visit = (node: ts.Node) => {
            // Chunk at Class, Function, Interface, Method, or major variable statement declarations
            if (ts.isClassDeclaration(node) || ts.isFunctionDeclaration(node) || ts.isInterfaceDeclaration(node)) {
                const startLine = getLineNum(node.getStart(sourceFile));
                const endLine = getLineNum(node.getEnd());
                const text = node.getText(sourceFile).trim();
                if (text.length > 50) {
                    chunks.push({ startLine, endLine, text });
                }
            }
            ts.forEachChild(node, visit);
        };

        visit(sourceFile);

        // Fallback: chunk by lines if no AST structure was extracted
        if (chunks.length === 0) {
            const chunkSize = 50;
            for (let i = 0; i < lines.length; i += chunkSize) {
                const slice = lines.slice(i, i + chunkSize).join("\n");
                if (slice.trim().length > 10) {
                    chunks.push({
                        startLine: i + 1,
                        endLine: Math.min(lines.length, i + chunkSize),
                        text: slice.trim()
                    });
                }
            }
        }

        return chunks;
    }

    public async indexFile(filePath: string): Promise<void> {
        this.loadCache();

        try {
            const content = fs.readFileSync(filePath, "utf-8");
            const rawChunks = this.chunkFileAST(content, filePath);

            const fileEntry: FileEmbeddings = { chunks: [] };
            const cachedFile = this.cache.files[filePath];

            for (const chunk of rawChunks) {
                const hash = this.getMd5Hash(chunk.text);
                const cachedChunk = cachedFile?.chunks.find(c => 
                    c.startLine === chunk.startLine && 
                    c.endLine === chunk.endLine && 
                    c.hash === hash
                );

                if (cachedChunk) {
                    fileEntry.chunks.push(cachedChunk);
                } else {
                    const embedding = await this.generateEmbedding(chunk.text);
                    fileEntry.chunks.push({
                        startLine: chunk.startLine,
                        endLine: chunk.endLine,
                        text: chunk.text,
                        hash,
                        embedding
                    });
                }
            }

            this.cache.files[filePath] = fileEntry;
            this.saveCache();
        } catch (err) {
            console.error(`[EmbeddingService] Failed to index file ${filePath}:`, err);
        }
    }

    public getRelevantChunks(queryEmbedding: number[], topK: number = 5): { filePath: string; chunk: ChunkEntry; score: number }[] {
        this.loadCache();

        const results: { filePath: string; chunk: ChunkEntry; score: number }[] = [];

        for (const [filePath, fileData] of Object.entries(this.cache.files)) {
            for (const chunk of fileData.chunks) {
                const score = this.calculateCosineSimilarity(queryEmbedding, chunk.embedding);
                results.push({ filePath, chunk, score });
            }
        }

        return results
            .sort((a, b) => b.score - a.score)
            .slice(0, topK);
    }
}
