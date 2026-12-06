# Cross-Computer & Native Orca Orchestration (Mode 2)

Use Orca's native coordination layer (`orca orchestration ...` and `orca worktree ...`) for multi-machine Runs, Task DAGs, worktree isolation, `worker_done` event wakes, and automated cross-computer handoffs.

## 1. Host & Pairing Discovery

Discover local and paired machines before dispatching remote work:

```powershell
orca host list --json
orca environment list --json
```

- Pair a remote Orca server once via `orca environment add --name <name> --pairing-code <code>` (from `orca pair` / Orca Settings).
- Discover remote repositories or projects before creating remote worktrees:

```powershell
orca repo list --environment <env> --json
orca project list --json
orca project setups --json
```

## 2. Remote Targeting Rules (`--on` vs `--environment` vs `--host`)

Never mix up Orca's three remote flags:

| Flag | Commands | Effect |
| :--- | :--- | :--- |
| `--on <saved-env>` | `orca orchestration worker-start`, `send`, `worker-list` | Runs/messages a worker on the paired remote server while keeping the coordinator **Run** and `worker_done`/`ask`/`reply` mailbox on the coordinator's local Orca. |
| `--environment <selector>` | General `orca` commands (`repo list`, `worktree create`, `agent launch`, `terminal ...`, read-only `worker-list`) | Targets the paired server directly (no federated mail back to the local Run). `ORCA_ENVIRONMENT` sets the default. |
| `--host <host>` | `orca worktree create --project <id-or-name> --host <host>`, `project setups`, `automations create` | Selects a host setup (`local`, `ssh:<id>`, `runtime:<env-id>`, or bare host name from `orca host list`). |

- **CLI & MCP:** `orca` exposes all orchestration and remote targeting natively through the CLI flags above. If an external MCP server is configured to wrap `orca`, point it at the paired host/environment name; otherwise run `orca` CLI commands directly.

## 3. Coordinator-Worker Run & Task DAG Loop

The agent/session that received the user's initial instruction is always the Coordinator (brain)—never assign or transfer coordination to another agent. Create one Run, define the Task DAG with `--deps`, and dispatch ready nodes:

```powershell
# 1. Create and bind a Run on the coordinator machine
orca orchestration run-create --objective "<goal>" --json

# 2. Define DAG tasks (use --spec-file to avoid shell quoting issues)
orca orchestration task-create --spec-file <brief.md> --task-title "<title>" --run <run_id> --json
orca orchestration task-create --spec-file <step2.md> --task-title "<step2>" --deps '["<task1_id>"]' --run <run_id> --json

# 3. Inspect ready tasks and launch workers (local or remote via --on)
orca orchestration task-list --ready --brief --run <run_id> --json
```

### Dispatching Workers

- **Remote paired server (`--on <env>`):** By default, run on the **same branch** in the remote machine's existing checkout without creating a new worktree: detect `<current_branch>` (`git rev-parse --abbrev-ref HEAD`), find the remote worktree on that branch via `orca worktree list --environment <env> --json`, and pass its exact selector (`--worktree id:<repo_id>::<path>` or `--worktree branch:<current_branch>`). (`current` is invalid with `--on`; use `new-top-level --base-branch <current_branch>` only when isolated parallel worktrees are explicitly needed.)
  ```powershell
  orca orchestration worker-start --task <task_id> --on <env> --worktree "id:<remote_repo_id>::<remote_repo_path>" --agent <agent> --model <model> --effort <effort> --json
  ```
- **Remote Git Sync Contract:**
  1. **Coordinator dispatch:** Push any unpushed local `<current_branch>` commits if needed, target the remote checkout on `<current_branch>` (no new worktree), and state `<current_branch>` in the remote task spec/message.
  2. **Remote worker:** First ensure it is on `<current_branch>` (`git fetch origin && git checkout <current_branch> && git pull origin <current_branch>` if not already on it). When finished, commit and push changes to `<current_branch>` (`git push origin <current_branch>`), then send `worker_done` with the branch and commit hash.
  3. **Coordinator on `worker_done`:** Fetch and pull/merge the remote changes into `<current_branch>` (`git pull --no-rebase` or `git fetch origin && git merge origin/<current_branch>`), resolve any merge conflicts, and then continue dispatching dependent tasks.
  4. **Local workers:** Do **not** wait for a push or pull — local changes are already present in the local repository.
- **Local worktree:** Omit `--on` and `--repo` for same-project worktrees (`--worktree new-child --name <wt_name>`), or `--worktree current` for the current workspace.
- **Single-step supervised worker (no pre-created DAG):** Pass `--spec` / `--spec-file` directly to `worker-start`; Orca auto-creates and binds a Run.
- **Valid `--agent` ids:** Orca agent ids enabled on the target server (e.g., `claude`, `codex`, `antigravity`, `cursor`, `muse`, `zcode`, `opencode`, `opencode2`). Always pass the `--agent`, `--model` and `--effort` of the task's route (section 7).

### Start & Submission Guard (Never Leave Enter to the User)

A dispatch or reply can be typed into an agent's composer but never submitted, or a remote worker can miss a reply wake. The user must never have to press Enter.

1. `orca_worker_start.py --confirm` checks `worker-show`, reads `worker-read --source terminal` (`result.terminal.draft`) and, when a draft is waiting, presses a lone Enter once and confirms the turn (zero coordinator LLM tokens). `verifyStatus`: `working` / `submitted_draft` = started; `ready_unverified` / `draft_unsubmitted` / `unverified_no_terminal` = inspect manually. Evidence that counts: `activity=working`, a settled state, or the terminal shows the agent working on the task. Not evidence: `state=ready`, `stage=server_record`, `stage=input_accepted` alone, or a receipt with `outcome_unknown` / `turn_start_unobserved`.
2. **Unsent start draft (all Codex native starts):** Orca prepends a ~4.5 KB preamble to every brief, so even a one-line pointer spec arrives as a large bracketed paste. Codex shows it as `[Pasted Content N chars]` and treats Orca's Enter (sent ~8 s later, during the paste) as part of the paste: the start ends `outcome_unknown` / `turn_start_unobserved` with the brief in `draft`. A short `--spec`, `--retry-request` (replays the receipt only) and `--wait-submit` (observes only; needs `--text`) do not submit it. Remedy: check that the draft carries the right task ID, then send a lone Enter once — no `--text`, never retype or resend the brief:
   ```powershell
   orca terminal send --terminal <handle> [--environment <env>] --enter --json
   ```
   Success: `worker-show` turns `working` (or settles) or `draft` empties within ~30 s. Never press Enter on an empty composer.
3. **Unsent reply or idle worker:** when `send` warns `typed text that is not sent yet`, or a remote worker misses a wake, submit a self-sufficient line once: `orca terminal send --terminal <handle> [--environment <env>] --text "<short instruction or answer>" --enter --wait-submit 30 --json` (success: `stages` includes `turn_started`). If the brief is absent from both draft and transcript, send it once with `orca orchestration send --to dispatch:<id> --subject "Task brief" --body-file <brief>`. If delivery is ambiguous, verify that attempt instead of re-sending.
4. Still idle after one submit: read the terminal again, then report the worker as not started with the evidence; never leave it idle and unreported.
5. `send --to @all` reaches only local live Dispatches; message remote Dispatches one by one (`--to dispatch:<id>`).

### Worktree Branch Integration (Non-Blocking Merge Train)

Use this instead of the same-branch contract whenever workers run in their own worktrees (`new-child`/`new-top-level`) or the user wants batched verification before merging:

1. **Wave 0 & Spec:** Merge shared contracts/interfaces to `origin/<current_branch>` first when slices span computers. Each worker gets its own `<feature-branch>`, an explicit owned-file list, and an `editor: none | headless | live` affinity tag (never place two `editor: live` slices on the same host in the same wave).
2. **Hand-in (non-blocking):** Worker commits only its owned files, runs Tier 0 checks (compile/lint/pure-C#), runs `git push -u origin <feature-branch>`, writes `.orca/tasks/<task_id>_report.json`, and sends `worker_done` (or moves to its next queued slice) without waiting for `APPROVED`. Start implementation workers with `--keep-open` so they stay addressable after `worker_done` until batch `PASS`; if a remote/unflagged worker auto-closes after 2 minutes, dispatch a scoped fix-up `worker-start` on `<feature-branch>` instead.
3. **Per-machine Reviewer & Batch Test:** Each host's Reviewer+Tester pair fetches and batch-merges ready branches into `candidate/<machine>` (`--no-ff`), runs Tier 1 (headless EditMode) then Tier 2 (live Editor PlayMode), and sends a `<150`-token pointer-only verdict to the brain (isolating failures by assembly/test name or bisect).
4. **Brain Merge on `PASS`:** Coordinator merges `candidate/machine-a` and `candidate/machine-b` into `<current_branch>` (`--no-ff`), runs final combined verification + Visual QA on whichever Editor is free, releases `--keep-open` workers (`orca orchestration worker-release --dispatch <id>`), and cleans worktrees.

### Worktree Disk Space

A worktree checks out every tracked file of the repo and its submodules (several GB for a Unity repo). Never create worktrees by default; there is no fixed cap, only free space decides.

1. Plan each host before any `worker-start`: `python .orca/scripts/orca_placement.py plan --workers <n>` locally, or `... plan --workers <n> --environment <env> --free-gb <free>` for a paired host. The size of one worktree is measured from the repo (`--size-gb` overrides). Free space is that of the **drive holding the worktrees folder** (next to existing Orca worktrees, or `--worktree-dir`), not of the main checkout; on a paired host read that drive's free space there. `placement.reserve_gb` in `orchestrator_config.json` (default 2) stays free.
2. Worker 1 on a host uses the existing checkout on the current branch (`--worktree id:<repo_id>::<path>` remote, `current` local). Each extra worker gets `new-child`/`new-top-level` only if the plan says it fits; the rest wait (exit 3).
3. A local main checkout that serves Unity test overlays stays limited to one writer, per the overlay rule below.
4. When a Task completes and its branch is merged, release its worktree right away: `python .orca/scripts/orca_placement.py cleanup --run <run_id>` (dry run), then `--apply`. It maps each Task to its workspace through `worker-list`, removes only worktrees that `git status` reports fully clean (untracked files and submodules included; `--force` is then passed because git won't otherwise remove a worktree with submodules), skips main checkouts and unmerged branches, keeps branches, and lists remote worktrees for removal on that host by hand.
5. A `worker-start` that fails with a reply over 4 MB or `worktree_create` usually means the host's disk is full: stop, report free space to the user, and fence the attempt.

### Remote Placement Fallbacks

- On slow drives, create worktrees one at a time yourself: `git worktree add -b <branch> <path> origin/<integration>` (minutes each), then start each worker in it with `--worktree path:<path>` (`--retry-of` for a failed start). A start stopped mid-checkout leaves a locked, half-filled worktree: delete its stale `.git/worktrees/<name>/index.lock`, then `git -C <path> reset --hard HEAD`.
- Worktree creation of a large Unity repo can exceed Orca's 180 s Git limit (`failedStage=worktree_create`). Abandon the failed attempt, then either ask the user to set `ORCA_WORKTREE_ADD_TIMEOUT_MS` on that host and restart Orca, or have the worker create its own worktree with `git worktree add` (run in the background; it can take several minutes) from a neutral workspace.
- **Never place a writing worker in a main checkout that other workers' test overlays use.** The Orca test hook overlays worktree changes into the main checkout and takes "Editor session changes" back afterwards. Writes or branch switches there during a lease are taken back into the leasing worktree and can delete its uncommitted files. A main checkout is only safe for read-only workers (such as a test agent writing under `Temp/`), or when no other worktree on that host runs tests.
- Workers commit their work in progress locally on their own branch after each step, so a take-back can't lose it.
- New worktrees have no `graphify-out/graph.json`: point workers at the main checkout's graph on that host, and never run `graphify update` from a worktree.

### Waiting for `worker_done` (Zero Polling & Compact Messaging)

1. **Pre-flight question batch (multi-worker / ambiguous Runs):** Workers analyze their slice first; if any have questions, they send `ask` (or `ready_no_questions` when peers are still analyzing). The coordinator batches all questions to the user once, replies to each worker, and execution proceeds. Unambiguous single-worker tasks proceed immediately without a pre-flight pause.
2. **Start ready independent workers, then end your turn.** Do **not** run watch loops or `orca orchestration check` polling scripts.
3. **Compact pointer-only messages (<150 tokens):** Write full test logs and diffs to `.orca/tasks/<task_id>_report.json`. Keep `worker_done` and `ask` bodies to compact JSON (`task`, `status`, `sha`, `tests`, `files`, `report`, concise `question`)—never paste full logs or diffs inline.
4. **Per-machine batched verification & retry escalation:** Route completed branches to that host's Reviewer+Tester pair (`unity_test` / `code_audit`; or offload to an idle paired Editor). The reviewer batch-tests ready branches on `candidate/<machine>` (Tier 1 headless, then Tier 2 live) and sends a `<150`-token JSON report to the brain. On `PASS`, the brain merges and releases `--keep-open` workers (`worker-release`). On `FAIL` (`Retry #1`), forward the exact failure to the kept-open worker (or start a fresh scoped fix-up `worker-start` on `<feature-branch>` if the remote/2-minute auto-release closed it); on `Retry >= #2`, delegate root-cause diagnosis to a `pro`/`high` planner subagent before re-dispatching.
5. **DAG Termination Gate & 220K Input Handoff:** Orca wakes the coordinator on `worker_done`, `question`, and `escalation`. Never enter Phase 5 or write a final summary until `task-list --run <run_id> --json` confirms **zero** `pending`/`ready`/`running`/`unsettled` tasks. Keep the thread append-only for prompt caching, and rotate to a fresh coordinator session with only unsettled task state if **input** tokens reach **200K–220K** (avoiding the 272K input pricing cliff). When every Task settles, write the Final Report file and give the user its path plus a short summary with open blockers (see SKILL.md).

## 4. Automated Cross-Computer Handoffs

### Pattern A: Supervised Remote Handoff (Expecting `worker_done` Back)
When a local agent (e.g., Claude Code on ASUS) completes an upstream artifact (such as an API schema) and hands off implementation/verification to a remote agent (e.g., Gemini/Antigravity or Codex on MSI):

1. Write the exact schema/context and acceptance criteria into a spec file (or `--spec` text).
2. Ensure upstream commits/schema changes are pushed or reachable by the remote repo if the remote host needs them from git, or embed the full schema context in `--spec-file`.
3. Launch the remote worker under the Run:
   ```powershell
   orca orchestration worker-start --spec-file <schema_handoff.md> --task-title "Implement from schema" --on <remote_env> --worktree new-top-level --repo id:<remote_repo_id> --name <wt_name> --agent antigravity --model <model> --effort <effort> --setup run --json
   ```
4. End your turn; Orca wakes the coordinator when the remote worker sends `worker_done`. Inspect output with `orca orchestration worker-read --dispatch <dispatch_id> --source auto --json`.

### Pattern B: Fire-and-Forget Remote Handoff (No Return Expected)
When transferring ownership to another computer with nothing expected back in a Run:

```powershell
orca worktree create --environment <remote_env> --repo id:<remote_repo_id> --name <wt_name> --no-parent --agent <agent> --prompt "<context>" --json
```
Or target by project + host setup:
```powershell
orca worktree create --project <project_id_or_name> --host <host> --name <wt_name> --no-parent --agent <agent> --prompt "<context>" --json
```

### Unity & Submodule Constraint
On Unity checkouts with package submodules and a running Unity Editor, linked worktrees lack `Library/` and initialized submodules unless configured by repo setup hooks (`--setup run`). Use Mode 1 (`orca_dispatch`) for local Unity Editor work, and Mode 2 for cross-computer hosts or repos whose setup supports worktrees.

## 5. Inspection, Follow-Ups, Recovery & Cleanup

- **Inspect fleet & output:**
  - `orca orchestration worker-list --run <run_id> --include-remote --json`
  - `orca orchestration worker-show --dispatch <dispatch_id> --json`
  - `orca orchestration worker-read --dispatch <dispatch_id> --source auto --json`
  - `orca orchestration inbox --terminal run:<run_id> --limit 50 --json`
- **Specs are fixed at `task-create`:** send spec changes as a message right after the start. `reply` to a question from a remote or already-finished worker can fail (`terminal_not_found`, `dispatch_inactive`); use `send --to dispatch:<id>` instead.
- **Follow-ups:** Local workers accept `orca orchestration send --to dispatch:<dispatch_id> --subject "<topic>" --body "<msg>"`. A finished worker on a paired server refuses `send`, so start follow-up work there with a new `worker-start --on <env>` (or `send --on <env> --to <term_...|orca_session_id:...>` for an active non-finished agent).
- **Retries & fencing:** Retry a failed start on the same Task with `worker-start --task <task_id> --retry-of <dispatch_id> --on <env> --worktree <placement> --repo <repo> --agent <agent> --model <model> --effort <effort>` (placement is not inherited; max 3 retries before circuit-breaker). A Task whose first start failed can stay `failed` after a successful retry, so its dependents never become ready: once the predecessor is merged, re-create each dependent Task without `--deps`. Cancel/fence with `worker-stop --dispatch <id>` or `worker-abandon --dispatch <id>`.
- **Terminal and worktree release:** Settled workers auto-release after ~2 minutes unless started with `--keep-open` (`new-child` and `new-top-level` worktrees also stay open). Use `--keep-open` for non-blocking implementation workers so they remain addressable during async batch review, then release explicitly with `orca orchestration worker-release --dispatch <dispatch_id>` after batch `PASS` (or, on paired remotes where finished workers refuse `send`, omit `--keep-open` and spawn a fresh scoped fix-up `worker-start` on `<feature-branch>` only on `FAIL`). Remove the worktree of each completed, merged Task right away (Worktree Disk Space, step 4).

## 6. Worker hand-off (successor session)

Orca binds a dispatch to one terminal. Silent worker auto-handoff spawning unbound successor terminals is forbidden: coordinator `reply`/`send` still go to the old terminal, and `orca_rebind.py` fails from coordinators without a bound sender terminal (`stable_pane_required` / `no_active_sender_terminal`). Recovery when an unbound successor spawns: close the unbound successor (`orca terminal close`), `worker-stop` the old dispatch, and start a fresh supervised worker. Exactly one session acts on a task.

**Worker (context full, quota, crash recovery):**
1. Write the hand-off note. Do **not** start the successor yet or keep working.
2. Send the coordinator `orca orchestration send --type escalation --subject "Handoff: <task_id>" --body "note=<path>; successor=<term_handle>" --task-id <task_id> --dispatch-id <dispatch_id>`, then stop acting (no edits, no `ask`, no `worker_done`). If the successor handle is not known yet, start it only after the coordinator confirms.
3. Successor: first action is to announce itself to the coordinator (task id, dispatch id, own handle), then wait for the rebind reply. Do no work until then.

**Coordinator (hand-off escalation or announcement):**
1. `python .orca/scripts/orca_rebind.py --task <task_id> --to <successor_handle> [--from <coordinator_handle>] [--fence abandon|stop] [--inject] [--dry-run-only]` (`.ps1`/`.sh` wrappers; `--environment <env>` for a paired server). Pass `--from <coordinator_handle>` after an Orca restart (else `consumer_fenced`); the helper forwards it to `dispatch` and `dispatch-show` only, because `worker-abandon`/`worker-stop` reject `--from`.
2. It validates the task id and handles (successor must be a live terminal), refuses a settled task or one already bound to the successor, runs `orca orchestration dispatch --task <id> --to <successor> --dry-run`, dispatches, fences the predecessor with `worker-abandon --dispatch <old>` (default; `worker-stop` closes an agent terminal it supervises, `worker-abandon` fences without claiming the process stopped), and prints `NEW_DISPATCH_ID=`. Exit 2 = rebound but not fenced: fence the old dispatch at once. Verified: `dispatch --dry-run` returns `result.dispatch = null` plus a preamble rebuilt with the successor's handle in every command (the new id appears only after the real dispatch); `dispatch-show --task <id>` (no `--run`) returns `id`, `assignee_handle`, `status`, `completed_at`.
3. Resend, with `send --to dispatch:<new_id>`, any reply the predecessor received that the successor never saw.
4. Undeclared hand-offs: look for "Worker stopped without reporting" whose last output mentions a hand-off/continuation, or `ask`s arriving while the dispatch terminal is idle. `worker-read`/`orca terminal read` the terminal, find the successor handle, rebind.
5. Never let two sessions act on one task. `orca terminal send` into a successor is a last resort, only when rebind is refused, and the reason must be reported.

## 7. Worker agent and model: Jev first

Re-read `.orca/config/orchestrator_config.json` each run. Jev chooses the domain and classifies each slice; `model_policy` orders candidates by relative expected total cost and capability, including retry risk. The selector resolves a latest stable model and supported effort.

1. Route with `python .orca/scripts/orca_typesafe_router.py --prompt "<task>" --task-size short|medium|large [--unavailable claude] --json`, adding `--slice <id>=<prompt>` for each independent domain. Repeat `--unavailable` for providers unavailable during this run. Omitted task size defaults to `large`.
2. If Jev is unavailable or a slice needs frontier fallback, select its domain using `SKILL.md` section 2. Obtain a coordinator-confirmed capability and run `python .orca/scripts/orca_typesafe_router.py --confirmed-capability <capability> --task-size <size> [--unavailable <provider>] --json`. Use this selected route; never launch the domain's old static route in place of it. A missing or untrusted capability in automatic selection uses `critical`; no viable candidate fails closed.
3. Pass the selected `agent`, `model` and `effort` explicitly through the validated worker-start helper (`--cheapest` / `--max-tier sonnet` when enforcing tier caps). Put the domain key, resolved model and effort in the task title; confirm the agent is installed on the target host (`orca agent installed [--environment <env>]`). The helper requires a model and checks the target catalog.
4. Legacy `orca_dispatch.py` accepts the same `--task-size` and repeatable `--unavailable` options. On `--resume`, omitted overrides retain the prior selection; supplied constraints reselect and preserve earlier exclusions. An unsettled previous delivery still blocks resume. Section 8 governs same-row usage-limit takeovers.

**Unmapped task types (not in `worker_routes`):**
1. Do **not** auto-escalate unmapped tasks to `opus` `high`.
2. Analyze the work and ask Jev (or the coordinator if Jev is unavailable) to recommend the **cheapest model and lowest effort that can complete the task correctly**, defaulting to mid-level (`gemini-4-hydrogen-medium` / `sonnet` `medium` / `gpt-6.2-sol` `low`).
3. Confirm with the user that the task type is missing from `worker_routes`, present the recommended `(model, effort)`, and ask whether to add it as a new `worker_routes` key, map it to an existing route, or run once as-is.
4. Raise capability only after a failure at the lower tier. Follow [Provider balance](../SKILL.md#model-selection-rule-cheapest-that-does-the-job-well) when selecting a worker provider. Usage-limit takeovers always keep the original row in section 8.

## 8. Provider Fallback on Usage Limits (Workers Only)

Providers are **Codex**, **Claude**, and **Antigravity**; each has separate usage limits.

- **Workers only — brain never switches provider:** Only **workers** switch provider. The coordinator (brain) always stays the same agent, model, and session. When the brain nears its own limit, never replace it with another provider: save its state in writing before cutoff, let running workers carry on with their briefs and wait, and continue the same session after reset.
- **Explicit provider choice:** An explicit user choice of provider for one worker stays in force unless the user permits a switch or a usage limit blocks it under this general rule; say so explicitly when switching.
- **Detect (two levels):**
  - **`warning` (prepare, do not stop or fence):** `9x%` used (e.g. `You've used 97% of your 5-hour limit`), `N% left` (e.g. `weekly limit: only 3% left`), `"weekly limit: ..."` without a hard word, or `"limit resets"` alone. Ask the worker to commit and push often and pre-select the next provider in the original model family's row; let the worker finish.
  - **`reached` (switch):** hard limit/refusal (`reached`, `exceeded`, `hit`, `exhausted`, `out of quota`, `RESOURCE_EXHAUSTED`, refused tool call, `100%` used / `0%` left) at the end of output or in the status area with no active working indicator (`esc to interrupt`, `Working`, spinner). Ignore quoted phrases in docs, code, or test logs; if unsure, escalate instead of fencing.
- **Equivalent families:** Pick the next untried provider in `provider_fallbacks.order`. Find the original worker's row by its model family, independent of provider and domain. Use the latest stable version of each family available on the target host.

| Claude | Codex | Antigravity |
| :--- | :--- | :--- |
| Opus | Sol | Neon |
| Sonnet | Sol (Low) | Hydrogen |
| Haiku | Luna | Hydrogen (Low) |

- **Effort:** Keep the original worker's effort whenever the target family supports it within that row. Neon High can switch to Sol High or Opus High. Hydrogen (Low) is the low-effort variant of Hydrogen and belongs to the Haiku/Luna row. For an unsupported effort, use an available default in the same row and retain the original effort for later attempts. Astra is forbidden. Other unmapped families have no automatic equivalent; escalate to the coordinator.
- **Resolve on the target host:** Run `python .orca/scripts/check_model_updates.py --resolve <provider>:<family> --effort <original-effort>` before launching. For example, use `codex:sol` for a Neon worker moving to Codex or `agy:hydrogen-low` for a Haiku worker moving to Antigravity. The helper uses Claude's `opus`, `sonnet` and `haiku` aliases, `codex debug models`, and `agy models`. If discovery is unavailable, use the resolver's last-known catalog result. If it cannot resolve the family, escalate. Compare version components numerically and exclude preview, mini, nano, and other-family IDs.

- **Switch procedure (act without asking the user):**
  1. Tell the limited worker to commit/push what it has and go idle; if it cannot act, take its state from git and its terminal.
  2. Wait for any running Unity Editor overlay, test run, or take-back on that worktree to finish.
  3. Fence the old worker (`worker-stop --dispatch <old>` or `worker-abandon --dispatch <old>`) before another writer enters the same worktree. Never run two writers in one worktree.
  4. Before `worker-start`, write down old family -> new family -> resolved ID and verify both families against the same table row. Start the corresponding agent in the **same worktree and branch** with a brief naming the old dispatch, last SHA, open steps, and task rules.
  5. Verify the start per section 3 ("Start & Submission Guard"): check drafts, handle `outcome_unknown` with the one-submit or single-brief procedure, and confirm `working`.
  6. Record the switch and reset time. Switch back later only if it helps.
- **All providers limited:** Write current state, report each provider's reset time, and stop (never treat a limit as task failure or success).
