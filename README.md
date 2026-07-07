# Antigravity: Hybrid AI Assistant for VS Code

**Antigravity** is a high-performance, repository-aware local AI coding companion for Visual Studio Code. Engineered for token efficiency, speed, and precision, Antigravity uses syntax-aware Abstract Syntax Tree (AST) chunking and Reciprocal Rank Fusion (RRF) to retrieve relevant files and answer queries without bloating your API usage.

---

## ✨ Core Features

### 🔍 1. Hybrid RAG & Dependency-Aware Search
* **Reciprocal Rank Fusion (RRF):** Executes vector semantic search, AST symbol extraction, and path resolution in parallel, fusing their ranks to resolve entry points.
* **Graph RAG Traversal:** Curls dependency chains starting from the resolved entry nodes to retrieve deep context matching your query.
* **Syntactic AST Chunking:** Extracts exact matching scopes (classes, functions) rather than reading full files, pruning context bloat by **85%**.

### 💸 2. Advanced Token Pruning & Budgeting
* **Double-Ended Pruner:** Automatically trims oversized files by keeping the top 40% (imports and headers) and bottom 40% (returns and exports) to ensure code remains valid and compilable.
* **Async History Compaction:** When chat history exceeds 16,000 tokens, Antigravity automatically condenses older messages into a 3-sentence guidelines block in the background, keeping your context lightweight and cost-effective.

### 🛠️ 3. Multi-File Refactoring Engine (`/refactor`)
* Coordinate modifications across multiple files in a single command.
* Uses VS Code's `WorkspaceEdit` transaction API to apply edits concurrently, allowing you to review all changes and undo the entire refactor with a single **`Ctrl + Z`** keystroke.

### 🧠 4. Reinforcement Confidence Learning
* Adapts its retrieval weights over time. 
* Search channel weights (`vector`, `symbol`, and `path`) are reinforced asymptotically on successful operations and penalized heavily on edits/rejections.

### ⚙️ 5. Secure Multi-Key Settings
* Open settings to enter keys for Anthropic and OpenAI. Keys are stored in the OS Keychain using VS Code's `secrets` API, with a reliable `globalState` fallback.
* Supports **`claude-haiku-4-5`** and **`gpt-4o-mini`** models with built-in token cost tracking.

---

## ⚡ Developer Commands & Slash Commands

| Command | Action |
| :--- | :--- |
| **`/refactor <query>`** | Triggers the Multi-File Refactoring planner to coordinate edits. |
| **`/remember <fact>`** | Saves project guidelines to `.agents/memory/facts.md` (compacted automatically at 50+ entries). |
| **`/doc`** | Performs a Map-Reduce skeleton scan of the codebase to generate an architecture report. |
| **`/diagnose`** | Analyzes and auto-fixes compiler and linter diagnostics in the workspace. |
| **`/explain <symbol>`** | Generates Abstract Syntax Tree (AST) guided documentation for any symbol. |
| **`/review`** | Performs incremental code reviews based on git diff changes. |

---

## 🚀 Getting Started

### 1. Installation
To package the extension locally:
```bash
# Compile webview assets
cd webview-ui
npm run build
cd ..

# Compile extension core and package
npm run compile
npx @vscode/vsce package
```
Install the generated `.vsix` file via VS Code **Extensions $\rightarrow$ Install from VSIX...**.

### 2. Setup API Keys
1. Open the **AI Chat** sidebar panel.
2. Click the **Gear icon** in the top-right of the toolbar.
3. Select your provider (**Anthropic** or **OpenAI**), enter your API Key, and save.
4. *(Optional)* Create an `agent.yaml` configuration file in your workspace root to define custom lifecycle validation hooks:
   ```yaml
   hooks_pre_commit: "npm run check-types"
   hooks_post_commit: "npm run compile"
   ```
