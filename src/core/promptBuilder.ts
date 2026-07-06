import * as vscode from "vscode";
import { ChatMessage, RetrievedContext } from "../share/types/types";
import { WorkspaceService } from "../context/workspaceService";
import { RetrievalOrchestrator } from "../context/retrievalOrchestrator";
import { ContextBlock } from "../share/types/types";
import { ContextRanker } from "../context/contextRanker";
import { AdaptiveBudgetManager } from "../context/adaptiveBudgetManager";
import { DiagnosticService } from "../context/diagnosticService";
import { DiagnosticFileExtractor } from "../context/diagnosticFileExtractor";
import { ContextBudgetManager } from "../context/contextBudgetManager";
import { FileService } from "../context/fileService";
import { ConversationIntentParser } from "../context/conversationIntentParser";
import { ChatHistoryManager } from "../context/chatHistoryManager";
import { FileIntentParser } from "./fileIntentParser";
import { PathIntentParser } from "../context/pathIntentParser";
import { SymbolIntentParser } from "../context/symbolIntentParser";
import { GitAgentLoader } from "../workflows/gitagentLoader";
import { GitAgentMemoryManager } from "../workflows/gitagentMemory";
import * as path from "path";

export class PromptBuilder {
    private workspaceService = new WorkspaceService();
    private retrievalOrchestrator = new RetrievalOrchestrator();
    private contextRanker = new ContextRanker();
    private adaptiveBudgetManager = new AdaptiveBudgetManager();
    private diagnosticService = new DiagnosticService();
    private diagnosticFileExtractor = new DiagnosticFileExtractor();
    private contextBudgetManager = new ContextBudgetManager();
    private fileService = new FileService();
    private chatHistoryManager = new ChatHistoryManager();
    private conversationIntentParser = new ConversationIntentParser();
    private memoryManager = new GitAgentMemoryManager(undefined as any);

    async buildMessages(
        messages: ChatMessage[],
        context: any,
        provider?: any
    ) {
        GitAgentLoader.getInstance().loadWorkspaceConfig();
        const latestUserMessage = messages.filter((m) => m.role === "user").at(-1);
        const isCasual = this.conversationIntentParser.isCausal(latestUserMessage?.content || "");
        console.log(`[ConversationIntent] Query: "${latestUserMessage?.content}" - isCasual: ${isCasual}`);
        if (isCasual) {
            const systemMessages:ChatMessage =  {
                    role: "system",
                    content:
                        "You are a helpful AI assistant."
                }; 
            return [
                systemMessages,
                ...messages.slice(-6)
            ];
        }
        console.log("Casual conversation ", isCasual);
        const diagnostics = this.diagnosticService.getDiagnostics();
        const diagnosticFiles = this.diagnosticFileExtractor.extractFiles(diagnostics);
        const retrievalResult = await this.retrievalOrchestrator.retrieve(latestUserMessage?.content || "");
        console.log("Diagnostic Files ", diagnosticFiles);

        const fileIntentParser = new FileIntentParser();
        const pathIntentParser = new PathIntentParser();
        const symbolIntentParser = new SymbolIntentParser();
        const queryText = latestUserMessage?.content || "";
        const requestedFiles = fileIntentParser.extractFileName(queryText);
        const requestedPath = pathIntentParser.extractPath(queryText);
        const requestedSymbol = symbolIntentParser.extractSymbol(queryText);

        const requestedMissingFiles: string[] = [];
        if (requestedPath) {
            const basename = path.basename(requestedPath);
            const hasPath = retrievalResult.contexts.some(ctx => 
                ctx.source.toLowerCase().includes(basename.toLowerCase())
            );
            if (!hasPath) {
                requestedMissingFiles.push(requestedPath);
            }
        }
        for (const fileName of requestedFiles) {
            const hasFile = retrievalResult.contexts.some(ctx => 
                ctx.source.toLowerCase().includes(fileName.toLowerCase())
            );
            if (!hasFile) {
                requestedMissingFiles.push(fileName);
            }
        }

        // Intercept if explicitly requested file/symbol not resolved at all
        const isExplicitRequest = requestedFiles.length > 0 || requestedPath || requestedSymbol;
        if (isExplicitRequest && retrievalResult.contexts.length === 0) {
            console.log("[PromptBuilder] Explicit file/symbol request but 0 contexts retrieved. Intercepting with refusal.");
            const missingTarget = requestedPath || requestedFiles.join(", ") || requestedSymbol || "";
            const systemMessages: ChatMessage = {
                role: "system",
                content: `You are a code assistant. The user requested explanation for '${missingTarget}', but this file or symbol could not be found in the current workspace.
                
                You MUST respond exactly with:
                "I could not locate '${missingTarget}' in the workspace. Please check the spelling or ensure the file is open."`
            };
            return [
                systemMessages,
                latestUserMessage || { role: "user", content: queryText }
            ];
        }

        let missingFilesWarning = "";
        if (requestedMissingFiles.length > 0) {
            missingFilesWarning = `
⚠️ CRITICAL WARNING: The user explicitly asked about the following files/paths:
${requestedMissingFiles.map(f => `- ${f}`).join("\n")}

These files COULD NOT be found or resolved in the workspace.
You MUST:
- Explicitly tell the user: "I could not find the file/path [name] in the codebase."
- Explain that you do not have access to it or it does not exist in the active workspace.
- **NEVER** guess, assume, or hallucinate the content or structure of these missing files. Do not make up any code or UI layout for them.
`;
        }
        

        const workspaceSummary = await this.workspaceService.getWorkSpaceSummary();

        let diagnosticContext = "";

        for (const filePath of diagnosticFiles.slice(0, 3)) {

            try {

                const uri = vscode.Uri.file(filePath);
                const content = await this.fileService.readFiles(uri);
                diagnosticContext += `
        
        FILE:
        ${filePath}
        
        ${this.contextBudgetManager.trim(content)}
        
        =====================
        `;
            }
            catch (error) {

                console.log(
                    "Diagnostic retrieval failed:",
                    filePath
                );
            }
        }


        const formattedRetrievedContext = retrievalResult.contexts.
            map(
                (ctx) => `
                    SOURCE: ${ctx.source}
                    TYPE: ${ctx.type}
                    ${ctx.content}
                    `
            )
            .join(
                "\n\n====================\n\n"
            );

        const contextBlocks: ContextBlock[] = [

            {
                priority: 100,
                label: "Selected Code",
                content: context?.selection || "None",
                maxChars: 12000,
            },

            {
                priority: 99,
                label: "Diagnostic Related Code",
                content: diagnosticContext || "None",
                maxChars: 10000,
            },

            {
                priority: 98,
                label: "Diagnostics",
                content: diagnostics.join("\n") || "None",
                maxChars: 6000,
            },

            {
                priority: 95,
                label: "Current File",
                content: context?.fileName || "None",
                maxChars: 6000,
            },

            {
                priority: 90,
                label: "Retrieved Files",
                content: formattedRetrievedContext || "None",
                maxChars: 16000,
            },

            {
                priority: 85,
                label: "AI Memories",
                content: this.memoryManager.readMemoryContent() || "None",
                maxChars: 4000,
            },

            {
                priority: 70,
                label: "Workspace Summary",
                content: workspaceSummary.join("\n"),
                maxChars: 3000,
            },
        ];

        const rankedBlocks = this.contextRanker.rank(contextBlocks);
        const optimizedBlocks = this.adaptiveBudgetManager.apply(rankedBlocks);
        const formattedContext = optimizedBlocks.map((block) => `
        ### ${block.label}

        ${block.content}
        `).join("\n");



        let behaviorInstructions = "";

        if (
            retrievalResult.confidence < 40
        ) {

            behaviorInstructions = `
        You have LOW confidence in repository context.
        
        Avoid speculative explanations.
        
        Prefer:
        - asking clarifying questions
        - admitting uncertainty
        - explaining limitations clearly
        
        Do NOT invent architecture details.
        `;
        }
        else if (
            retrievalResult.confidence < 80
        ) {

            behaviorInstructions = `
        You have MEDIUM confidence.
        
        Clearly separate:
        - verified observations
        - inferred assumptions
        `;
        }
        else {

            behaviorInstructions = `
        You have HIGH confidence.
        
        You may confidently explain the implementation details found in the repository.
        `;
        }

        const loader = GitAgentLoader.getInstance();
        const soul = loader.getSoul();
        const rules = loader.getRules();

        const soulContext = soul ? `\nAI Persona / Soul:\n${soul}\n` : "";
        const rulesContext = rules ? `\n            ${rules.split("\n").map(line => "- " + line).join("\n            ")}\n` : "";

        const systemMessage: ChatMessage = {
            role: "system",
            content: `
            You are a repository-aware AI coding assistant.

            ${soulContext}

            ${missingFilesWarning}

You MUST prioritize retrieved repository context over general knowledge.

If repository context exists:
- ONLY explain retrieved code
- NEVER generate hypothetical implementations
- NEVER explain generic examples
- NEVER assume missing code
- If context incomplete, explicitly say so

Always ground responses in retrieved repository files.
            
            ${behaviorInstructions}
            
            Use only retrieved context and conversation history.

            Rules:
            ${rulesContext}
            - Never assume files, functions, APIs, or architecture exist unless retrieved
            - Clearly separate verified facts from assumptions
            - Prefer phrases like:
              - "Based on retrieved files..."
              - "I could not find ..."
            - If a file, symbol, or feature is not retrieved, say:
              "It does not exist in the retrieved codebase."
            - Do not invent implementations
            - Do not speculate about project architecture
            - Keep answers concise and implementation-focused
            - Avoid long explanations unless explicitly requested
            - Ask clarifying questions only when required to continue
            - Prefer actionable fixes over theoretical discussion
            
            ${formattedContext}
            `,
        };
        const optimizedMessage = await this.chatHistoryManager.optimize(messages, provider);

        console.log(
            "Original messages:",
            messages.length
        );

        console.log(
            "Optimized messages:",
            optimizedMessage.length
        );
        return [
            systemMessage,
            ...optimizedMessage
        ];
    }
}