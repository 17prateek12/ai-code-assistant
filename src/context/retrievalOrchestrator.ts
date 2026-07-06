import { ClassicRetrievalOrchestrator } from "./classic/retrievalOrchestrator";
import { GraphRetrievalOrchestrator } from "./graph/graphRetrievalOrchestrator";
import { RetrievalResult } from "../share/types/types";

/**
 * Toggle between the Classic Pipeline and the new Graph RAG Pipeline.
 * - Set to false to use the Regex-based keyword/fuzzy classic pipeline.
 * - Set to true to use the new TS Compiler AST priority-queue Graph RAG pipeline.
 */
const USE_GRAPH_RETRIEVAL = true;

export class RetrievalOrchestrator {
    private classicOrchestrator = new ClassicRetrievalOrchestrator();
    private graphOrchestrator = new GraphRetrievalOrchestrator();

    async retrieve(query: string): Promise<RetrievalResult> {
        if (USE_GRAPH_RETRIEVAL) {
            console.log("[RetrievalOrchestrator] Routing query to Graph RAG Pipeline...");
            return this.graphOrchestrator.retrieve(query);
        } else {
            console.log("[RetrievalOrchestrator] Routing query to Classic Pipeline...");
            return this.classicOrchestrator.retrieve(query);
        }
    }
}