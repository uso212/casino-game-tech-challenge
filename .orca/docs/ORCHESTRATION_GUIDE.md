# Orca Multi-Agent Orchestrator Hook

The **Orca Multi-Agent Decoupled Orchestrator** delegates implementation to the worker CLI selected from `worker_routes`, on the current branch of this checkout. **Jev** (TypeSafe System One) picks that route by default. A later frontier session (Codex or Claude Code) asks you whether the task is finished after the batch completes, including failed workers.

---

## 1. System topology

```mermaid
flowchart TD
    User["User (@orchestration)"]
    Coord["Coordinator (Mid/Low baseline)"]
    Triage{"Phase 1: Multi-phase / >3 slices / complex?"}
    Plan["Phase 2: Pro/High Planner Subagent -> Atomic DAG + User Go"]
    Jev["Jev Router + model_policy (task-size, unavailable, capability)"]
    Gate{"Route exists?"}
    Unmapped["Ask user: new route / map / one-off (mid-level default)"]
    Start["Phase 3: orca_worker_start (--cheapest / --max-tier) + Python turn-start check"]
    Preflight{"Multi-worker / ambiguous?"}
    AskBatch["Batch worker questions -> User answers once"]
    Workers["Workers (disjoint owns / worktrees, explicit slice skills, shared Graphify)"]
    Tester["Phase 4: Tester / Reviewer (code_audit / unity_test)"]
    Approve{"PASS, Retry #1, or Retry >= #2?"}
    Diagnose["Pro/High Planner Subagent -> Root-cause fix plan"]
    Confirm["Phase 5: Intake summary (_frontier_prompt.md; no extra tab by default)"]
    Cleanup["orca_cleanup after user confirms"]

    User --> Coord --> Triage
    Triage -->|"complex"| Plan --> Jev
    Triage -->|"simple / clear"| Jev
    Jev --> Gate
    Gate -->|"yes"| Start
    Gate -->|"unmapped"| Unmapped --> Start
    Start --> Preflight
    Preflight -->|"yes"| AskBatch --> Workers
    Preflight -->|"no"| Workers
    Workers --> Tester --> Approve
    Approve -->|"Retry #1 (forward error)"| Workers
    Approve -->|"Retry >= #2"| Diagnose --> Workers
    Approve -->|"PASS + Coord check"| Confirm
    Confirm -->|"finished"| Cleanup
    Confirm -->|"iterate"| Workers
```

### Coordinator Phases & Escalation
The coordinator stays on a mid/low baseline (`Hydrogen Medium` / `Sol Low` / `Sonnet Medium`) to preserve prompt caching and avoid burning `high` quota on routine steps:

| Phase | Who Runs | Purpose |
| :--- | :--- | :--- |
| **Phase 1 — Triage & Route** | Coordinator | For multi-phase or `>3`-slice requests, outputs a lightweight Dispatch Plan (`Single agent` vs `Orchestrate`, waves, model/effort) and waits for go-ahead. Routes via Jev + `model_policy`; asks if unmapped. |
| **Phase 2 — Complex Decomposition** | `pro`/`high` Planner Subagent | Invoked *only* when multi-domain/ambiguous decomposition needs deep planning; returns an atomic DAG + acceptance criteria. |
| **Phase 3 — Dispatch & Pre-Flight** | Coordinator + `orca_worker_start` | Python verifies turn-start & submits unsent drafts (`0` LLM tokens); batches worker pre-flight questions to the user once. |
| **Phase 4 — Verify, Approve & Recover** | Tester + Coordinator (`pro` on `Retry >= #2`) | Tester runs first and sends a `<150`-token pointer-only JSON report (`report` path on disk). On `PASS`, coordinator checks report + targeted diff directly; on `Retry #1`, forwards exact error; on `Retry >= #2`, delegates diagnosis to `pro`/`high` subagent. |
| **Phase 5 — Synthesis & Cleanup (DAG Gate)** | Coordinator | Verifies **all** DAG nodes are settled (`task-list` / `_status.json`) before summarizing—preventing premature stops. After the Finish Clean check (SKILL.md), writes and pushes the Final Report file `Docs/Reports/<Task_Name>_Final_Report.md` and gives the user its path plus a short summary. The file is a PR-style report (Summary, Requirements checklist, Tasks, Changes by area, Flags, How to review and test, Gaps, What went wrong, Risks, Finish Clean, Left from older sessions, Evidence); then runs `orca_cleanup.py` / worktree cleanup after user confirmation. |

*(Context & cache guard: keep the coordinator thread append-only for prompt caching, and hand off to a fresh coordinator session at **200K–220K input tokens** so a turn never crosses the 272K input pricing cliff.)*

**Which `high` model is spawned when needed:**
- **Workers (`model_policy.capabilities.critical`):** Resolves the latest stable model in the `opus` equivalence row for the first available provider (`codex` → `claude` → `agy`, skipping `100%` used, `short_tasks_only` on non-short tasks, or `--unavailable`): **`gpt-6.2-sol` (`high`)**, **`opus` (`high`)**, or **`gemini-4-neon-high` (`high`)**. Astra is forbidden.
- **Planner subagent (`Phase 2` / `Retry >= #2`):** Uses the CLI's `pro`/`high` tier (e.g., `invoke_subagent(Model="pro")` → **Neon High** in Antigravity, or `opus`/`sol` `high` in Claude/Codex).

### Key principles
- **Lightweight pre-dispatch triage.** For multi-phase or >3-subtask requests, the coordinator first outputs a brief Dispatch Plan (waves, `Single agent` vs `Orchestrate`, proposed model/effort) without deep file scans and waits for your go-ahead.
- **Jev + `model_policy` route by default.** Jev classifies domain and capability; `model_policy` picks the lowest-cost viable candidate (`--task-size`, `--unavailable`). Unmapped tasks default to mid-level (`gemini-4-hydrogen-medium` / `sonnet` `medium` / `gpt-6.2-sol` `low`) and confirm with the user.
- **Zero idle token burn & Python-side start checks.** `orca_worker_start.py --confirm` verifies turn-start and submits unsent drafts in Python (`--no-verify-submit` to opt out). Mode 1 writes `_frontier_prompt.md` without opening a second Frontier tab (`launch_confirmation_tab: false`).
- **Lean worker & reviewer prompts.** Slices can declare `skills: [...]` instead of loading all `domain_skills`; Graphify is skipped when `input_files` are already located; reviewers audit diffs without reading `domain_skills`.
- **Sticky provider & tester-first gate.** Runs prefer one primary provider with headroom; workers route through tests/review before coordinator approval; docs are delegated to a `docs` worker.
- **You confirm finished.** Prompt files and PIDs stay until you say the task is done.

---

## 2. Prerequisites

- Python 3.10+
- Git (required to install the TypeSafe SDK from GitHub)
- Frontier CLIs: `codex` (OpenAI Plus) and `claude` (Claude Pro) for authoring & confirmation sessions
- Worker CLIs: `codex` (OpenAI Plus), `claude` (Claude Pro), and `agy` (Antigravity / Gemini Pro subscription)
- For the default Jev path: `TYPESAFE_API_KEY` in the environment. Create a key at [TypeSafe](https://typesafe.ai).
- **Run from the branch that should receive the edits**, in the project's primary checkout. Package submodules are not usable from a linked git worktree. Being on a feature branch in the main project folder is the expected setup.

Without an API key or SDK, dispatch **falls back to frontier routing**. It never guesses `unity_csharp`.

---

## 3. Installation & quickstart

### Step 1: Add as Git submodule / UPM package
```bash
git submodule add https://github.com/uso212/com.jonasangames.orchestratorhook.git Packages/com.jonasangames.orchestratorhook
```

### Step 2: Bootstrap scaffold, skills, and the TypeSafe SDK
```powershell
# Windows
powershell -NoProfile -ExecutionPolicy Bypass -File Packages/com.jonasangames.orchestratorhook/Tools~/install.ps1
```

```bash
# Unix / macOS / Git Bash
bash Packages/com.jonasangames.orchestratorhook/Tools~/install.sh
```

*Or inside the Unity Editor:* **JonaSanGames → Orchestrator Hook → Install Scaffold**, then install the SDK:

```powershell
python -m pip install -r Packages/com.jonasangames.orchestratorhook/Tools~/requirements.txt
```

The installer copies scripts to `.orca/scripts/` and runs the same `pip install`. Source of the SDK: [typesafe-ai/typesafe-sdk-python](https://github.com/typesafe-ai/typesafe-sdk-python) (`v0.7.1`). It is not vendored into this package.

The runtime requires jsonschema and psutil from requirements.txt. Install these dependencies before dispatch. A missing TypeSafe SDK or API key can use the configured frontier fallback.

### Step 3: Configure `.orca/config/orchestrator_config.json`

Required project fields: `required_skills`, `domain_skills`, `repo_constraints`, test commands, `worker_routes`, `review_routes`.

Routing defaults:

```json
"routing": {
  "backend": "jev",
  "fallback": "frontier",
  "jev_model": "jev-latest",
  "min_confidence": 0.5
},
"frontier_routes": {
  "gpt": {
    "command": "codex",
    "new_session": true,
    "description": "OpenAI GPT frontier model (Codex)"
  },
  "claude": {
    "command": "claude",
    "new_session": true,
    "description": "Anthropic Claude frontier model (Claude Code)"
  }
},
"frontier_route": {
  "command": "codex",
  "new_session": true
},
"default_frontier": "gpt"
```

Each route should include `routing_description` (Jev Choice criteria). `nested_worker_depth_limit` is `1` (one reviewer per worker).

Optional worker-only usage-limit fallback (`provider_fallbacks` — omitted keeps single-provider behaviour; never applied to the coordinator/confirmation session):

```json
"provider_fallbacks": {
  "order": ["codex", "claude", "agy"],
  "families": {
    "opus": { "claude": "opus", "codex": "sol", "agy": "neon" },
    "sonnet": { "claude": "sonnet", "codex": "sol", "agy": "hydrogen" },
    "haiku": { "claude": "haiku", "codex": "luna", "agy": "hydrogen-low" }
  }
}
```

Each row is equivalent in every direction. The switch uses the latest available stable model of the target family and retains the original worker's effort where the target supports it within that row. Astra is forbidden for workers; other unmapped models require coordinator intervention. Only workers switch.

Existing `provider_fallbacks.tiers` blocks fail config validation. Replace the whole block with the family configuration above. The resolver uses Claude aliases, `codex debug models`, and `agy models`. If listing is unavailable it uses the last-known catalog for that provider, when present.

### Usage budget

At run start, refresh Antigravity usage directly via `agy -p "/usage"` (`python .orca/scripts/orca_budget.py show --refresh`) instead of asking the user for it, and ask for or read `codex`/`claude` weekly usage percentage and reset date when stale. Before waking or starting a worker, size the remaining work against those limits and choose the cheapest model and effort that fit; reserve the tightest provider, including Antigravity when tight, for short tasks. Never start a long run on a `short_tasks_only` provider or use a provider reset without the user's approval.

Use one task per worker and scripted tests; reuse the worker that knows the procedure when its window allows. Batch the brain's own turns and list the models and efforts used in the final report. A worker reopened by a follow-up message may return on its default model: check its screen for model and effort before relying on it. After a Codex start, check the terminal and press Enter if the brief is unsubmitted.

Optionally record provider readings in `usage_budget` in `.orca/config/orchestrator_config.json`: `weekly_used_percent`, `weekly_resets_on`, `reset_available`, `short_tasks_only`, `updated_on`, and optional `five_hour_used_percent` (`0–100`). Update `usage_budget` daily (or at the start of a heavy Run, and after resets). The sample omits private readings. Dates are ISO dates; readings older than seven days, future dated, or past reset are unknown. `reset_available` is informational and never consumed automatically.

When `model_policy` selects a worker (`select_cost_route`), it ranks viable candidates dynamically from `usage_budget`:
- **5-hour protection:** Providers at `>= 85%` `five_hour_used_percent` are deprioritized behind cooler providers regardless of weekly usage.
- **All `< 70%` weekly (with 5-hour readings):** Picks the lowest `five_hour_used_percent` (5% bands), breaking ties by daily headroom (`(100 - weekly_used_percent) / days_until_reset`).
- **Any `>= 70%` weekly:** Picks the highest daily headroom (2%/day bands), breaking near-ties by `five_hour_used_percent` and then `weekly_used_percent`.
- Providers at `100%` (weekly or 5-hour) or marked `short_tasks_only: true` on non-short tasks are skipped.

Manage `usage_budget` from the CLI with `orca_budget.py` (expired `weekly_resets_on` dates auto-reset on routing, and `five_hour_used_percent` auto-resets to `0%` once `five_hour_resets_at` passes; runtime limit warnings/exhaustions also auto-update `orchestrator_config.json`):
```powershell
python .orca/scripts/orca_budget.py refresh
python .orca/scripts/orca_budget.py show --refresh
python .orca/scripts/orca_budget.py set --provider agy --weekly 35 --five-hour 10 --short-only false
python .orca/scripts/orca_budget.py use-reset --provider codex   # shifts weekly_resets_on +7d; claude keeps reset day
python .orca/scripts/orca_budget.py auto-reset
```

Preview native starts with `python .orca/scripts/orca_worker_start.py --route <route> --spec-file <file> --task-size short`; add `--on <environment>` for a remote host and `--confirm` to execute. The helper requires explicit model and effort, rejects Astra and models that do not match the resolver's latest available family, and restricts a current `short_tasks_only` provider to `--task-size short`. Resolve remote models against the target host's catalog. Dispatch and runner validate worker model and effort and warn about budget readings.

## Step 4: Dry run
```powershell
powershell -NoProfile -File .orca/scripts/orca_dispatch.ps1 --dry-run .orca/tasks/example_task.json
```

```bash
python .orca/scripts/orca_dispatch.py --dry-run .orca/tasks/example_task.json
```

---

## 4. How to run a task

1. In Codex or Claude Code, invoke `@orchestration <goal>`.
2. The frontier model queries Graphify, writes **one** parent JSON under `.orca/tasks/`, and runs `orca_dispatch`.
3. Dispatch asks Jev (one JSON request, Choice questions, criteria = `worker_routes` / `review_routes`). It prints a **routing report** and writes `.orca/tasks/<id>_routing.md` so you can see Jev vs frontier and why.
4. Each Choice that is not `none` spawns a worker routed to OpenAI (Plus), Claude (Pro), or Antigravity (Gemini Pro). The **verbatim original prompt** is copied into `.orca/tasks/<id>_worker_prompt.md` (a temporary record, kept until you confirm finished). Dispatch refuses empty prompts. The worker verifies the original text is on disk before invoking the CLI.
   - **Delivery:** Claude, Codex and Antigravity (Gemini) workers/reviewers run as interactive agents and the prompt is typed in once with `orca terminal send` (receipt in `<id>_<role>_delivery.json`; prompts over ~7000 characters are sent as a pointer to the Markdown). The prompt carries a nonce completion receipt; success needs that receipt with `outcome: completed`. Prompt acceptance, idle or agent exit never count: an idle turn with no receipt is `incomplete`, an exit without one fails, and `blocked` fails. A delivery whose turn start cannot be proven, or a tab that cannot be confirmed closed after a timeout or unready start, is recorded `unsettled`, left open, never resent, and blocks `--resume` of that child until the tab is closed or `orca_cleanup.py --abort` runs. Rerunning `orca_frontier_intake.py --launch` after an unproven confirmation delivery stays a failure and never retypes or opens a second tab. Claude workers rely on the user's existing Bypass Permissions consent and are never typed into at the first-run consent dialog. OpenCode, image-attached steps and routes with `"delivery": "legacy"` use the one-shot launch below. Nothing is resent after an ambiguous send.
   - Claude: `claude -p --model sonnet` (uses `--dangerously-skip-permissions` for unattended worker execution)
   - OpenAI / Codex: `codex exec` (uses `-s workspace-write` sandbox)
   - Antigravity (Gemini): the real `agy` TUI, launched with `--dangerously-skip-permissions` (headless agy auto-denies writes it cannot prompt for). Orca can neither paste multi-line text into it reliably nor observe its turn start, so it is typed a one-line pointer to the prompt Markdown (`via: pointer`, `state: accepted`) and must prove completion itself with `orca_mail.py done`; an agy that never does is `unsettled` after it goes idle, and nothing is ever retyped. It can `ask`, send heartbeats, and have its tab reused exactly like Claude and Codex. `--effort` is not added when the model id already ends in its effort (`gemini-3.8-flash-high`), because agy rejects the pair. Set `"delivery": "legacy"` on a route to get the old one-shot launch instead (`agy ... -p <prompt>`; a prompt containing a double quote, or over ~7000 characters, is passed as a file pointer because Windows PowerShell 5.1 splits quoted arguments).
5. A supervisor holds a checkout lock for the batch and schedules the workers by `depends_on`, several at once when their `owns` are disjoint (`parallel.max_workers`, default 3); a slice without `owns` runs alone. Each worker runs its validation, then one reviewer. Unity validation and tests are serialized across workers by `.orca/tasks/validation.lock`. Failed workers also produce a terminal status and skip their dependents; they do not suppress completion notification.
6. One **frontier tab (Codex or Claude Code in the main project Orca workspace)** opens after all selected workers finish, including failures. Worker and reviewer agents run in their own tabs in that same workspace. Tabs stay open until you decide the task is finished.
   - Iterate: `--resume` selected children on this same branch; prompt files and tabs stay.
   - Finished: `python .orca/scripts/orca_cleanup.py <parent_task_id>` closes those Orca tabs and deletes the parent's and children's generated Markdown (prompts, original request, routing report); JSON records stay. If any Markdown cannot be deleted, cleanup exits 1 and leaves the task `CLEANUP_PENDING`; rerun it. Edits stay on the current branch. Cleanup does not run when a worker exits.

### Opt out of Jev

Set `"routing": { "backend": "frontier", "fallback": "frontier" }`. The frontier model then fills `domain` and `target_model_role` from the skill table. No TypeSafe API key is required on that path.

### Fallback (still default backend `jev`)

Missing SDK, missing `TYPESAFE_API_KEY`, API error, or Choice confidence below `min_confidence` → frontier for those slices. Never a hardcoded `unity_csharp`. The reason is always written to `.orca/tasks/<id>_routing.md` and printed in the dispatch banner.

Verify the SDK:

```powershell
python .orca/scripts/orca_dispatch.py --check-sdk
```

---

## 5. Reasoning level configuration

```json
{
  "command": "claude -p --model sonnet",
  "reasoning_effort": "high",
  "routing_description": "General C# mechanics, MonoBehaviours, ScriptableObjects"
}
```

| Reasoning Effort | Typical Use Case | Supported Backends |
| :--- | :--- | :--- |
| `none` / `low` | Unit tests, formatting | Codex (`o3-mini` low), Gemini Flash low |
| `medium` | Bug fixes, repair, audio | Gemini Flash medium, Claude Sonnet medium |
| `high` | Complex C#, math codegen, review | Claude Sonnet high, Gemini Pro high, Codex high |

---

## 6. Script & command reference

| Script | Purpose | Native Windows | Native Unix |
| :--- | :--- | :--- | :--- |
| `orca_dispatch` | Validate, Jev-or-frontier route, spawn workers | `orca_dispatch.ps1` / `.py` | `orca_dispatch.sh` / `.py` |
| `orca_typesafe_router.py` | TypeSafe SDK Choice routing | used by dispatch | used by dispatch |
| `orca_worker_runner.py` | Prompt file + selected model CLI + validate | `python orca_worker_runner.py` | same |
| `orca_reviewer_gate` | One audit; no worker re-spawn | `orca_reviewer_gate.ps1` / `.py` | `.sh` / `.py` |
| `orca_frontier_intake` | Intake text; `--launch` opens a frontier tab in Orca | `.ps1` / `.py` | `.sh` / `.py` |
| `orca_cleanup` | After you say finished: close Orca tabs, delete task Markdown | `orca_cleanup.ps1` / `.py` | `.sh` / `.py` |
| `orca_rebind` | Native Orca Runs: rebind a task to a successor worker terminal, fence the predecessor | `orca_rebind.ps1` / `.py` | `.sh` / `.py` |
| `orca_visual_qa.py` | Blender render checks | `python orca_visual_qa.py` | same |
| `orca_mail.py` | What an agent runs: `done`, `ask`, `heartbeat` | `python .orca/scripts/orca_mail.py` | same |
| `orca_ops.py` | What you run: `status`, `gates`, `resolve`, `answer`, `inbox`, `terminals`, `release` | `python .orca/scripts/orca_ops.py` | same |
| `orca_store.py`, `orca_scheduler.py`, `orca_liveness.py` | State store, scheduler, liveness (libraries, not run directly) | | |

Dispatch flags: `--dry-run`, `--resume` (re-run selected workers on the current branch).

Cleanup: `python .orca/scripts/orca_cleanup.py <task_id>` after you say the task is finished. `--abort` closes the tabs and keeps the Markdown.

Worker hand-off (native Orca Runs, Mode 2): a dispatch stays bound to the worker's terminal, so a successor session needs a rebind. Run `python .orca/scripts/orca_rebind.py --task <task_id> --to <successor_handle>` (validates, dry-runs `orca orchestration dispatch`, dispatches, fences the predecessor, prints `NEW_DISPATCH_ID=`). Refuses a settled task, a task already bound to the successor, or an unknown successor terminal. Protocol: skill `orchestration`, `references/cross-computer-orchestration.md` section 6.

---

## 7. Checkout & troubleshooting

- **Do not run from a linked Git worktree:** workers edit the current branch in the main project folder, including package submodules.
- **Jev did not run:** check `TYPESAFE_API_KEY`, `python -c "import typesafe_sdk"`, and `.orca/tasks/<id>_route.json`.
- **Empty prompt / "You must provide a message":** dispatch treats that as failure. Confirm `_worker_prompt.md` is non-empty.
- **A frontier tab asks whether the task is finished before any code exists:** that tab is confirmation only. A worker CLI failure or an empty diff must not launch it.
- **Agent tab did not appear:** Orca must be running with the main project folder open. Dispatch does not create a worktree and does not fall back to a new console window.
- **Legacy worktrees from older runs:** `git worktree remove .orca/worktrees/<task_id> --force`
- **Hung agent:** tab handles are in `.orca/tasks/<task_id>.pids.json` under `terminals`. They close only when you run cleanup after finishing or aborting the task.

---

## 8. Package structure

```
Packages/com.jonasangames.orchestratorhook/
├── package.json
├── README.md                  # Authoritative documentation (this file)
├── Runtime/
├── Editor/                    # Unity menu installer
├── Tools~/                    # Engine scripts, installers, requirements.txt
├── Skills~/orchestration/
├── Schemas~/
├── Documentation~/            # Byte-identical copy of README.md (keep in sync)
└── Samples~/BasicSetup/
```

## 9. Parallel workers, dependencies and decisions

A subtask in the parent manifest can declare three optional fields (see `Schemas~/task_contract.schema.json`):

```json
{
  "id": "hud",
  "owns": ["Assets/_Game/_Scripts/UI/**"],
  "depends_on": ["contracts"],
  "gate": { "question": "Rounded or square buttons?", "options": ["rounded", "square"] }
}
```

- **`owns`**: repo-relative paths or globs the slice may edit (`**` crosses directories; a plain path owns everything
  beneath it and its Unity `.meta` files). Two slices run at the same time only if both have `owns` and the paths cannot
  overlap (the check is conservative: when in doubt they are serialized). A slice with no `owns` is exclusive, so
  existing manifests behave exactly as before. An unsliced parent can carry `owns` for its single worker.
- **`depends_on`**: slice ids that must reach `READY_FOR_FRONTIER` first. Cycles and unknown ids are rejected at
  dispatch (and by `--dry-run`). If a dependency fails, its dependents are marked `FAILED` ("Dependency ... did not
  succeed") and never start; independent slices continue. A dependency that Jev skipped (`none`) is dropped.
- **`gate`**: a decision the user must make before the slice starts. The answer is added to that worker's prompt;
  answering `skip` skips the slice.

**Attribution.** With `owns`, a worker's diff and review contain only changed files inside its `owns`, so sibling edits
cannot leak into its review. Files changed during the batch that no worker owns or reported are written to
`<parent>_unattributed.json` and shown to the confirmation session. Ownership is declared, not enforced: a worker that
edits a path another worker owns will have that edit attributed to the owner.

**Unity.** Workers edit in parallel, but the validation command and the Unity test command take
`.orca/tasks/validation.lock`, so only one runs at a time (one editor, one project).

```json
"parallel": { "max_workers": 3, "validation_lock_timeout_s": 7200 }
```

## 10. Mailbox, questions and decisions

All coordination state lives in a local SQLite database, `.orca/state/orca_state.db` (gitignored; standard library
only; safe for the supervisor, runners, agents and you to use at once).

- **Completion.** Each prompt ends with the exact `python .orca/scripts/orca_mail.py done ...` command for that
  delivery (the receipt file stays as a fallback). `done` sends a `worker_done` message carrying the delivery's nonce
  and also writes the receipt file; either one settles the delivery, and a message with another nonce never counts. The
  wait loop checks the mailbox about once a second and ends as soon as the message exists, instead of waiting for the
  tab to go idle and then a grace period. This is a short indexed poll, not an operating-system push.
- **Questions.** A worker that needs a decision only the user can make runs `orca_mail.py ask --task ID --question "..."`.
  It blocks (up to 30 minutes by default) until someone answers, then prints the answer. On timeout it exits 3 and the
  worker continues on its safest assumption and says so in its done note.
- **Decisions.** Questions and manifest `gate`s are the same thing: a pending *gate*. The first pending gate in a batch
  opens an Orca tab named `decisions <parent>` running `orca_ops.py answer`, which asks each one in turn (set
  `"gates": { "open_tab": false }` to turn this off). You can also use
  `python .orca/scripts/orca_ops.py gates` and `python .orca/scripts/orca_ops.py resolve <id> <answer>` from any shell.
  The parent status shows `pending_gates`, and the confirmation session lists every decision.

## 11. Liveness

A live terminal is not necessarily a live agent, so three layers are recorded separately for each running worker:
**terminal** (Orca still has the tab), **output** (the tab's output changed since the last sample) and **agent**
(the agent sent a heartbeat, question or done message). The batch supervisor samples the tabs every
`liveness.interval_s` (default 30). Verdicts: `live`, `stalled` (tab alive but silent for `stall_after_s`, default
900), `exited`, `unverifiable`.

```json
"liveness": { "enabled": true, "interval_s": 30, "stall_after_s": 900 }
```

A stall sends one `escalation` message and appears in `orca_ops.py status` and the confirmation prompt. It never kills
anything: stopping a worker is an explicit act (`orca_ops.py release`, `orca_cleanup.py --abort`). Agent heartbeats
are voluntary (the prompt offers the command), so silence from an agent that is busy reasoning is normal; the output
layer is what usually keeps it `live`.

## 12. Tab reuse and accounting

Every agent tab is recorded with a state: `active`, `reusable` (its agent finished and is idle), `retained`
(failed, blocked or finished without proof; kept for inspection), `release_pending` (a close was not confirmed) or
`released`. A repair prompt, the first prompt of a `--resume` retry, and a re-review go into the task's existing
`reusable` worker or reviewer tab instead of opening a new one, so the agent keeps its context; if the tab is gone or
its agent exited, a new tab opens. Each new attempt opens a fresh confirmation tab and renames the previous attempt's to
`[superseded] confirm ...` (state `retained`); it is never closed under you, because you may be mid-conversation
in it, and cleanup closes it with everything else. See what is open with `python .orca/scripts/orca_ops.py terminals [--parent ID]`; close settled tabs with
`orca_ops.py release --parent ID` (or `--handle`). Cleanup and abort still close everything.

## 13. Parity with Orca native orchestration

The `/orchestration` skill operates in two modes: **Mode 1** (`orca_dispatch` in Python, sections 1–12 above) edits the local primary checkout with Jev routing, Unity validation locking, and a confirmation tab; **Mode 2** (`Skills~/orchestration/references/cross-computer-orchestration.md`) invokes Orca's native `orca orchestration ...` CLI directly for cross-computer Runs, Task DAGs, worktrees, and `worker_done` handoffs. Status of the Mode 1 Python engine:

| Capability | Status in Mode 1 (`orca_dispatch`) | Mode 2 (Orca native CLI via `/orchestration`) |
| :--- | :--- | :--- |
| Parallel workers | Done, on the shared checkout: disjoint `owns` only (section 9). | Worker 1 per host on the existing checkout; extra workers in worktrees (`--worktree new-child` / `new-top-level`) only while `orca_placement.py plan` finds room on the worktrees drive (size measured from the repo); `orca_placement.py cleanup --apply` removes worktrees of completed, merged Tasks. |
| Worker agent and model | Jev picks a `worker_routes` key per slice. | The coordinator takes agent, model and effort from the task's `worker_routes` entry. |
| Event-driven completion | Done: `worker_done` mailbox message ends the wait; short indexed poll, not an OS push. | Native `worker_done` wakes the coordinator without polling. |
| Worker-to-coordinator questions | Done: `orca_mail.py ask` and decision gates. | Native `orca orchestration ask` / `reply`. |
| Heartbeats and layered liveness | Done: terminal / output / agent layers; supervisor-sampled; stalls escalate, never kill. | Native Orca worker liveness and escalations. |
| Task dependencies | Done: `depends_on` DAG with cycle checks and failure propagation. | Native `task-create --deps` / `task-list --ready`. |
| Decision gates | Done: manifest `gate` and worker questions, answered in a tab, by command, or by `resolve`. | Native `gate-create` / `gate-resolve`. |
| Terminal reuse and accounting | Done: states, reuse for repair and retry, `orca_ops.py terminals` / `release`. | Native `worker-show` / `worker-read` / `worker-release`; use `--keep-open` for non-blocking workers so they stay open past the 2-min auto-release until batch `PASS`. |
| Durable state | Done: SQLite store in `.orca/state/` (local to the checkout, not Orca's own store); the JSON task files are still written. | Native Orca Run and Dispatch state. |
| Provider usage-limit fallback | Done (workers only): two levels (`warning` records a store note only; `reached` at output end / quiet status area fences and retries next available equivalent family within `max_worker_retries`, or stops `USAGE_LIMITED`). | Coordinator prepares on `warning` (commit/push often, pick next provider) and switches on `reached` across Codex, Claude, and Antigravity within the original model's family-equivalence row. The coordinator stays in the same session. |
| Remote and worktree placement | **Local primary checkout only** (linked worktrees stay refused in Mode 1 because package submodules and Unity `Library/` caches live in the primary checkout). | **Supported** via `--on <env>`, `--environment <env>`, and `--host <host>`. |

Known limits: the orchestrator sends no notifications of its own. A question reaches you as the `decisions` tab and a
finished batch as the confirmation tab; Orca's own tab notifications (a tab completing or waiting for your input) are what
alert you. A stalled agent
is reported, not restarted; and ownership is declared by the manifest author, not enforced on the worker.

Behaviours worth knowing (all found by running real Claude, Codex and Gemini agents):

- **A valid reviewer verdict counts even if the reviewer exits non-zero.** The verdict file is deleted before each review, so a complete, schema-valid, attempt-matched one was written by this reviewer; the gate keeps it and adds a note about the exit code. A missing or invalid file is still `CHANGES_REQUESTED` ("Review unavailable"), with the error text trimmed.
- **No console windows.** On Windows the headless supervisor gets a hidden console (`CREATE_NO_WINDOW`) and every engine subprocess is started without a window; a `DETACHED_PROCESS` supervisor makes each python/git child open its own.
- **The confirmation launcher may take as long as the agent needs** (`INTAKE_TIMEOUT_S`, 900 s, longer than the ready and turn-start waits), so a slow agent start no longer fails a finished batch.
- **Worker usage-limit fallback (`provider_fallbacks`).** Detection separates `warning` (e.g. `9x%` used, `N% left`, `limit resets` alone) from `reached` (hard refusal, `reached`/`exceeded`/`hit`/`exhausted`, `out of quota`, `RESOURCE_EXHAUSTED`, `100%`) and ignores quoted doc/code/test lines. Warnings only leave a note in `.orca/state/orca_state.db` and never stop, fence, or switch a worker. Only `reached` at the end of output (or in the status area after `liveness.stall_after_s` with no active working indicator; suspected hits while active escalate instead of fencing) fences the tab and retries the next available equivalent family in the same checkout within `max_worker_retries`. When the original model has no equivalent, every equivalent provider is limited or unavailable, or retries are exhausted, the task ends `USAGE_LIMITED` (neither `FAILED` nor `READY_FOR_FRONTIER`) with observed reset times. Omitting `provider_fallbacks` keeps single-provider behaviour. Fallback applies to workers only; the coordinator/confirmation session never switches provider.

## Reliable execution and retries

- Workers share the checkout, so a batch holds an OS-backed lock through implementation and review. Concurrent batches queue; external edits to task-owned files should wait until completion.
- Resume preserves child IDs, parent links, routes, and slice prompts. Save feedback and retry_task_ids in the parent's _frontier_verdict.json, then run orca_dispatch.py --resume .orca/tasks/<parent_id>.json once for the whole selection.
- Every attempt has an ID. Reviews and vision results are accepted only from complete, schema-valid JSON artifacts for that attempt. Terminal logs are never treated as verdicts.
- Any nonzero validation/test exit blocks review. Required previews must be refreshed by the Blender worker; missing images, unavailable vision agents, and malformed verdicts fail QA.
- Jev low-confidence decisions, including none, use the configured fallback. When roles are absent, a noninteractive frontier routing agent selects configured routes without implementing the task. Set routing.fallback to none to fail instead.
- Commands accept argument arrays (preferred), e.g. ["python", "script with spaces.py"]. Legacy quoted strings remain supported. Shell operators are not interpreted.
- Review diffs describe task-owned changes against saved content snapshots; they are not truncated. Skill paths are referenced rather than repeatedly pasted. Intake uses saved per-task results without rescanning the repository.
- Cleanup cancels queued work, verifies process creation times before termination, and closes the confirmation tab last. Legacy numeric PIDs are never killed.
- --dry-run validates locally without routing, writing task state, or starting agents.
- **Python regression tests** (mocked agents, no model/API charges):
  `python -B -m unittest discover -s Packages/com.jonasangames.orchestratorhook/Tests~ -v`

### Mode 2 Multi-Computer Non-Blocking Verification

- **Wave 0 & Editor affinity:** Merge shared interfaces/contracts to `origin/<integration>` first so paired hosts work independently; tag slices `editor: none | headless | live` and never schedule two `editor: live` slices on the same host in one wave.
- **Tiered checks & Merge Train:** Workers run Tier 0 (zero-Editor compile/lint/pure-C#) before pushing `<feature-branch>`. One Reviewer+Tester pair per machine batch-merges ready branches into `candidate/<machine>`, runs Tier 1 (headless EditMode) and Tier 2 (live Editor PlayMode), and reports `<150`-token verdicts to the single brain (which merges both candidates and runs final Visual QA on whichever Editor is free).
- **Preventing 2-minute auto-close without pausing workers:** Workers send `worker_done` (or start their next queued slice) immediately after Tier 0 + push—never pausing for `APPROVED`. Launch implementation workers with `orca_worker_start.py --keep-open` so settled terminals stay addressable until batch `PASS`, then release with `orca orchestration worker-release --dispatch <id>`. On paired remotes where finished workers refuse `send` (or if auto-closed), spawn a fresh scoped fix-up `worker-start` on `<feature-branch>` on `FAIL`.

## Focused worker handoffs

New manifests should contain a handoff object on each subtask (or on the parent for an
unsliced task). The delegating agent writes objective, scope, constraints,
acceptance_criteria, and references; optional context holds essential decisions.
Scope and acceptance_criteria must be nonempty arrays. Use parent shared_constraints
for mandatory rules that every worker must follow. See Samples~/BasicSetup/example_task.json.

Workers and reviewers receive this handoff with required project rules and verification.
The full parent request remains verbatim in .orca/tasks/<parent_id>_original_prompt.md
for ambiguity checks. No summarization model is called, and no requirement is automatically
truncated. Existing manifests without handoff retain their original full-context prompts.
Retries retain the same handoff and add feedback; repair prompts embed that handoff and its Markdown path.

Tests: `python -m unittest discover -s .orca/tests -v` (temporary directories and a fake Orca CLI).

### API keys from the local environment

The Jev key (`TYPESAFE_API_KEY`)
is read from the process environment first. On Windows, a missing or blank
process key falls back to the saved user environment, then the machine environment.
This supports keys saved after the parent app started without restarting it.
No key file is needed; `PATH` remains the executable search path. Keys are passed
directly to the provider without changing the process environment.

## License
MIT © JonaSanGames
