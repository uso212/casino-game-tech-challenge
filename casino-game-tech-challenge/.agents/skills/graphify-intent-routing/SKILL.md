---
name: graphify-intent-routing
description: >-
  Routes code and architecture lookups through the Graphify knowledge graph before grep or
  file scans. Use when locating, modifying, or understanding code where target files are not yet established.
---

# Graphify Intent Routing

Graphify is **already installed** in consuming projects. Do not install Graphify. Do not rebuild the graph unless explicitly requested or `graphify-out/graph.json` is missing.

## Purpose & Intent Gating

The goal of intent routing is to replace blind workspace text scans (`grep`, `find`) with targeted knowledge-graph queries, dramatically reducing token usage and hallucination.

### When to Query the Graph
- **Initial Task Discovery**: When starting a task or investigating a bug where the exact implementation file/class is unknown.
- **Architectural Questions**: When exploring system relationships or tracing dependencies.
- **Context Switch**: When moving to an unrelated subsystem not currently loaded in context.

### When NOT to Query (Avoid Redundant Queries)
- **Subsequent Lookups in Multi-Turn Tasks**: If the relevant files/methods are already located and being actively edited in the current turn.
- **Explicit File Tasks**: When the user provides the exact file path (e.g., `src/...`).
- **Non-Code Operations**: Git commands (`status`, `commit`, `log`), test runs, build checks, or conversational meta-prompts.

---

## Operational Workflow

### 1. Extract Intent
Extract the core subsystem, domain, or workflow from the prompt:
- *"The checkout button gives 500"* -> Intent: `checkout payment flow` or `checkout handler`.
- *"Add cooldown to dash ability"* -> Intent: `dash ability cooldown`.

### 2. Query the Graph
Use the Graphify CLI or Graphify MCP:

```powershell
graphify query "<intent>"
```

Optional query parameters:
- `--budget <tokens>`: Constrain or expand the response budget (package helper default: 500; raw CLI default: 2000).
- `--dfs`: Depth-first search to trace a specific call/inheritance chain.

For relationships:
```powershell
graphify path "ClassA" "ClassB"
```

For a specific node or class explanation:
```powershell
graphify explain "ClassName"
```

If `graphify-out/wiki/index.md` exists, consult community articles first.

### 2a. Shape the Query (cheap and precise)
- Use **2-5 nouns**: domain + symbol/verb. Drop filler ("please", "the bug where"). Never paste the whole prompt.
- Prefer helper `Tools~/query-intent.ps1 -Question "<intent>"` (budget 500). `-Escalate` retries once at 1500 only when the answer is thin.
- A bare symbol name never needs `-Escalate`. A `TRUNCATED` banner means too broad: **narrow the query**, don't just raise the budget.

| Situation | Command |
|---|---|
| Unknown location | `query-intent.ps1 -Question "dash cooldown ability"` |
| Symbol known | `query-intent.ps1 -Question "WalletService"` (single identifier is auto-routed to `graphify explain`: exact, ~1.5k chars vs ~5k for a BFS query) |
| How A reaches B | `graphify path "A" "B"` |
| Call/inheritance chain | `graphify query "<intent>" --dfs` |
| Ambiguous name (exit 3) | Retry with a more specific name or `path::symbol` from the listed candidates |

`NO_RESULTS` from the helper is the signal that grep fallbacks are allowed. A `WARNING: graph is older than the latest commit` means results may be stale - verify before editing.
### 3. Context Ingestion over Grep
- Inspect only the files identified by the graph query, using bounded line ranges (<= 200 lines per read).
- Briefly acknowledge the located context in your reply:
  > "*Auto-located implementation in `Packages/.../WalletService.cs` via graph.*"

### 4. Permitted Grep Fallbacks
`grep` is allowed ONLY when:
1. `graphify query` returns zero results.
2. Searching for exact literal strings not indexed in the AST (error strings, localization keys like `LOC_TITLE`, JSON/YAML config keys, shader properties like `_EmissionColor`).
3. Running a scoped search inside a folder or file already identified by the graph.
4. The graph file `graphify-out/graph.json` is absent.

### 5. Keep Graph in Sync
After modifying code files in the session, or pulling incoming code changes from another computer, run `graphify update .` **only from the main project checkout/branch, never from a worktree**:
```powershell
if ((git rev-parse --git-dir) -match '[\\/]worktrees[\\/]') {
    Write-Host "In a worktree; skipping graphify update."
} else {
    graphify update .
}
```
This updates the AST incrementally without API cost. Never run from a worktree, as it corrupts the shared graph.

#### After pulling changes from another computer

When `graphify-out/` is ignored by Git, each computer keeps its own local graph. `git pull` updates tracked project files, not that graph. Before querying the graph after a pull that changes code:

1. From the project root, synchronize submodules to the revisions recorded by the pulled commit:
   ```powershell
   git submodule update --init --recursive
   ```
2. Once submodule synchronization succeeds, run the guarded `graphify update .` block above from the main checkout. Do not run it from a linked worktree.
3. Check for pending semantic work:
   ```powershell
   graphify check-update .
   ```

The terminal command `graphify update .` refreshes code without an LLM. Changes to documents, PDFs, images, or audio/video evidence require the Graphify skill's incremental semantic workflow (`/graphify . --update` in the assistant), reusing cached extraction where available. A code update alone does not establish that these sources are current. Project-specific oversized JSON recovery must also be applied when those evidence files change; preserve the stock parser's size guard.

If a complete graph was copied from the other computer and already matches the project revision and submodules, no update is needed merely because an older backup graph folder also exists. Queries use `graphify-out/graph.json`.
