# Hybrid AI Assistant: Codebase & Architecture File Details

This document explains the codebase files, their implementation details, and their architectural roles in the **Hybrid AI Assistant** extension.

---

## 🗺️ Architectural Approach: The Two Retrieval Pipelines

To allow comparative testing and evolutionary tracking, the codebase supports two retrieval pipelines:
1. **The Classic Pipeline (Old):** Uses Regex-based parsing, top-down character slicing, file-level discovery, and basic keyword matching.
2. **The Graph RAG Pipeline (New - Phase 3):** Uses TS compiler AST parsing, query-centered context windowing, incremental caching, and priority-queue graph traversal.

The pipelines can be switched dynamically (using configurations or environment toggles) to compare latency, accuracy, and token utilization.

---

## 📂 Core Folder & File Directory (Classic Pipeline)

Below is the detailed catalog of files making up the extension's baseline architecture:

### 1. Sidebar & UI Layer

#### 📄 `src/sidebar/AISidebarProvider.ts`
* **Responsibility:** Manages the integration of the React-based sidebar Webview within VS Code.
* **Implementation:** Implements `vscode.WebviewViewProvider`. Resolves the webview view, loads the compiled HTML from `webview-ui/dist/index.html`, rewrites source paths to conform to VS Code's iframe sandbox (`asWebviewUri`), and listens to IPC events (`webview-ready`, `save-chat`, `chat`).
* **Impact of Presence:** Binds the React UI directly to the VS Code sidebar interface.
* **Consequence of Absence:** The sidebar will remain blank, and the chat interface will not render.

---

### 2. Core Orchestration Layer

#### 📄 `src/core/orchestrator.ts`
* **Responsibility:** Routes incoming user queries through workflow commands (`/onboard`, `/review`, `/debug`, `/explain`) or standard chat context retrieval.
* **Implementation:** Instantiates core controllers and pipelines (`ContextService`, `PromptBuilder`, `GitAgentCliService`, `RetrievalOrchestrator`). Manages the async callbacks (`onToken`, `onComplete`, `onError`) for LLM stream integration.
* **Impact of Presence:** Coordinates the control flow, ensuring that slash commands trigger specialized operations while generic code queries run through the context retrieval pipeline.
* **Consequence of Absence:** The assistant will not be able to process user input or communicate with LLM clients.

#### 📄 `src/core/promptBuilder.ts`
* **Responsibility:** Aggregates user prompt, conversation history, compiler diagnostics, and retrieved files into a single system message prompt.
* **Implementation:** Ranks individual context blocks, optimizes their size using the budget manager, appends grounding instructions based on retrieval confidence, and compresses chat history.
* **Impact of Presence:** Keeps the assistant grounded. Instructs the LLM to only explain files present in the context, preventing speculative code hallucinations.
* **Consequence of Absence:** The LLM would rely on general knowledge, leading to severe code hallucinations and out-of-context answers.

#### 📄 `src/core/fileIntentParser.ts`
* **Responsibility:** Parses user queries to identify explicitly mentioned files (e.g. `App.js`, `index.ts`).
* **Implementation:** Executes a regex match looking for words ending with typical extensions (`.ts`, `.tsx`, `.js`, `.jsx`, `.java`, `.py`).
* **Impact of Presence:** Allows the retrieval pipeline to immediately target explicitly mentioned files.
* **Consequence of Absence:** Explicit file requests (like *"tell me about App.js"*) will not trigger direct file lookups, relying entirely on fuzzy semantic search.

---

### 3. Context & Retrieval Pipeline

#### 📄 `src/context/retrievalOrchestrator.ts`
* **Responsibility:** Centralizes the gathering of context from files, paths, and symbols matching the user query.
* **Implementation:** Resolves paths via `RepositoryPathResolver`, parses symbols, performs search via `SemanticSearchService`, and scores overall relevance via `ContextRelevanceScore`. Allocates context budgets and returns the final deduplicated context blocks.
* **Impact of Presence:** Serves as the primary entry point for context extraction.
* **Consequence of Absence:** The assistant would have no awareness of codebase files, running as a general-purpose chat wrapper.

#### 📄 `src/context/repositoryPathResolver.ts`
* **Responsibility:** Maps partial file strings or basenames in user queries to absolute URIs inside the workspace.
* **Implementation:** Scans up to 5,000 files in the workspace (excluding build folders). Scores matches from 55 to 100 based on exact matches, relative endings, or partial name includes. Triggers disambiguation if multiple matches are close in score.
* **Impact of Presence:** Resolves files like `App` or `JobPortal/components` to their true workspace location.
* **Consequence of Absence:** The assistant will fail to open or read files unless the user provides the absolute, exact local file path.

#### 📄 `src/context/contextRelevanceScorer.ts`
* **Responsibility:** Assigns relevance scores to retrieved context files to decide what to send to the LLM.
* **Implementation:** Adds base scores for explicit matches, checks for word inclusions, boosts matching uppercase symbol strings, and flags short focused content. Filters out blocks scoring below 25.
* **Impact of Presence:** Promotes highly relevant files and filters out noise.
* **Consequence of Absence:** Large volumes of irrelevant files will bloat the context, raising LLM cost and confusing the model.

#### 📄 `src/context/adaptiveBudgetAllocator.ts`
* **Responsibility:** Allocates a character budget to each retrieved context block based on its relevance score.
* **Implementation:** Maps high-scoring blocks ($\ge 80$) to a `5,000` character limit, medium blocks ($\ge 60$) to `3,500` characters, and low-scoring blocks to `1,000` characters.
* **Impact of Presence:** Ensures high-relevance code is preserved, while lower-relevance code is aggressively truncated.
* **Consequence of Absence:** Single large files will consume the entire token budget, leaving no room for other files.

#### 📄 `src/context/adaptiveBudgetManager.ts`
* **Responsibility:** Applies the actual string slicing to context blocks to fit their maximum character limits.
* **Implementation:** Loops over context blocks and slices the string content at index `0` to `maxChars`. Appends `[TRUNCATED]` to truncated files.
* **Impact of Presence:** Enforces token limits at the character level.
* **Consequence of Absence:** Out-of-bounds files will pass through to the LLM, causing API token-limit rejection errors.

#### 📄 `src/context/contextDeduplicator.ts`
* **Responsibility:** Removes duplicate files or code sections from the retrieval output.
* **Implementation:** Computes a unique hash key for each block combining its source file path and the first 200 characters of its content, skipping duplicates.
* **Impact of Presence:** Prevents sending the same file twice when matched via both path resolution and keyword search.
* **Consequence of Absence:** Bloated prompts and wasted tokens from duplicated files.

#### 📄 `src/context/smartChunkExtractor.ts`
* **Responsibility:** Extracts a relevant line window around search keywords inside a file.
* **Implementation:** Matches query words to lines in the target file content. If a match is found, slices a window of 40 lines before and 80 lines after the match. If no match, defaults to the first 3,000 characters.
* **Impact of Presence:** Extracts relevant segments from large files instead of sending unrelated boilerplate at the top of files.
* **Consequence of Absence:** Slices default to the top of the file (imports/headers), losing the actual code body.

#### 📄 `src/context/symbolParser.ts`
* **Responsibility:** Extracts symbols (classes, functions, interfaces) from code file text.
* **Implementation:** Runs RegExp `matchAll` patterns against class, interface, function, and variable declarations.
* **Impact of Presence:** Feeds the symbol indexer with class and function names.
* **Consequence of Absence:** The indexer will not map symbols, making symbol-based queries (e.g. *"explain MyClass"*) fail.

#### 📄 `src/context/symbolExtractor.ts`
* **Responsibility:** Extracts the exact block of code defining a specific class or function.
* **Implementation:** Scans the code to find the symbol start, and walks curly braces (`{` and `}`) keeping a balance counter until it reaches `0` (the ending brace).
* **Impact of Presence:** Extracts targeted symbol implementations for the LLM.
* **Consequence of Absence:** The assistant has to send the entire file containing the symbol, causing context bloat.

---

### 4. GitAgent & Workflows Layer

#### 📄 `src/gitagent/gitAgentService.ts`
* **Responsibility:** Connects the assistant to Git workflows and onboarding summaries.
* **Implementation:** Executes `git diff` via child processes to collect modified files, and formats onboarding text summaries.
* **Impact of Presence:** Enables `/review` and `/onboard` workflows.
* **Consequence of Absence:** Git-native review commands will be disabled.

#### 📄 `src/workflows/workflowEngine.ts`
* **Responsibility:** Parses slash commands from query strings.
* **Implementation:** Scans start of query for `/onboard`, `/review`, `/debug`, `/explain` prefixes.
* **Impact of Presence:** Triggers specialized code routines.
* **Consequence of Absence:** Slash commands will be treated as normal chat queries.

---

### 5. Utility & Shared Layer

#### 📄 `src/utils/fuzzyMatcher.ts`
* **Responsibility:** Computes Levenshtein distance between queries and target names.
* **Implementation:** Standard Levenshtein matrix distance solver. Returns true if edit distance is $\le 2$.
* **Impact of Presence:** Enables matching misspelled keywords or partial names.
* **Consequence of Absence:** Any typo in the query will cause searches to return zero results.

#### 📄 `src/storage/secrets.ts` (Dead Code)
* **Responsibility:** Helper store wrapper for VS Code secret store.
* **Implementation:** Not imported or utilized. VS Code secrets are accessed directly.
* **Impact:** None (Dead Code). Can be safely removed.

#### 📄 `src/utils/priorityQueue.ts`
* **Responsibility:** Manages ordered elements where higher priority (relevance score) items are dequeued first.
* **Implementation:** Classic JavaScript list-splice priority queue keeping elements ordered by score descending.
* **Impact of Presence:** Essential for Graph RAG traversal, enabling traversal order to prioritize the most relevant import pathways.
* **Consequence of Absence:** Graph traversal would process imports in arbitrary/flat order, wasting the token budget on distant dependencies.

---

## 📂 Codebase Folder & File Directory (Graph RAG Pipeline - Phase 3)

Below are the new files added in Phase 3 to implement the Graph RAG pipeline:

### 📄 `src/context/retrievalOrchestrator.ts` (Updated)
* **Responsibility:** Acts as a toggle router between the Classic and Graph RAG pipelines.
* **Implementation:** Houses the `USE_GRAPH_RETRIEVAL` boolean flag. Routes `retrieve()` queries to the active orchestrator.
* **Impact of Presence:** Enables developers to toggle pipelines instantly and compare retrieval outputs.

### 📄 `src/context/classic/retrievalOrchestrator.ts`
* **Responsibility:** Preserves the complete Classic retrieval pipeline logic.
* **Implementation:** Extracted from the original baseline orchestrator. Uses regex parsers, path resolution, and top-down character slicing.
* **Impact of Presence:** Preserves the legacy pipeline for regression testing and comparison.

### 📄 `src/context/graph/graphRetrievalOrchestrator.ts`
* **Responsibility:** Implements the Graph RAG traversal logic.
* **Implementation:** 
  1. Gathers initial files, symbols, and semantic search hits as entry points.
  2. Places entry points into a `PriorityQueue` with high scores (95-100).
  3. Dequeues nodes, reads code, and slices relevant sections based on symbol ranges or smart chunks.
  4. Fetches child import paths from `RepositoryIndexService`, applying a `0.7` score decay to child nodes.
  5. Continues traversal until the queue is empty or the `35,000` character budget is reached.
* **Impact of Presence:** Delivers grounded, import-path-traversing context to the LLM, eliminating file cutoff bugs.
* **Consequence of Absence:** The assistant remains restricted to basic, disconnected file-level search context.
