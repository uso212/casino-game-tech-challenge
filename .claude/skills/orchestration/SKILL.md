---
name: orchestration
description: Orchestrates multi-agent work in Orca either via local Jev-routed task manifests on the primary checkout or via Orca native cross-computer Runs, Task DAGs, remote worktrees (--on/--environment/--host), worker_done wakes, and automated handoffs. Use when the user invokes @orchestration or /orchestration, asks for multi-agent or cross-computer orchestration, DAG coordination, remote worker dispatch, review verification, or when acting as a dispatched worker with Task and Dispatch IDs.
---

# Orca Multi-Agent Orchestration Protocol

## Plan Approval Gate (hard rule, read before anything else)

**Never run `worker-start`, `orca_dispatch`, `worker-send`/`send` with new work, or any command that launches an agent until the user has approved the plan in the current conversation.** This applies in every mode, and an invocation such as `/orchestration <task>` is a request to *plan*, not approval to start. The only permitted pre-approval actions are read-only: Jev routing (`orca_typesafe_router.py`), disk/RAM checks, `graphify query`, `worker-list`/`worker-show`, and writing spec files.

1. Report the plan: slices, worker count with reasoning, each worker's agent/model/effort from Jev (or the section 2 fallback and why), waves, and the test/verification worker.
2. **End the turn** and wait for an explicit go-ahead ("approved", "start", or equivalent). Text such as "report the plan before the workers start" or "decide how many workers" means report, then wait; never report and start in the same turn.
3. Approval of the initial plan covers **every wave and phase in it** (tester, docs, fix rounds); do not ask again before starting a planned wave. Ask again only when the scope materially changes (extra workers or slices beyond the plan, or a different deliverable). Provider-limit fallbacks at the same tier follow the Mode 2 rules without asking.
4. If workers were started without approval, stop them at once (`worker-stop --dispatch <id>` each), confirm `stopped`, tell the user, and do not restart without approval.
5. **Open risks block completion.** A worker's or reviewer's open risks, gaps and regressions are never merely reported: send each to a worker as a fix, re-verify, and only then mark the task or phase complete and start the next wave. A phase is complete only with no unresolved open risk (or a risk the user explicitly accepts).

---

## Model Selection Rule (cheapest that does the job well)

Jev's route is the starting point, not the final pick. Before proposing a plan, challenge each worker's model and effort:

1. **Cheapest capable tier.** Use the lowest tier/effort that can do the job well: docs, Markdown, scripts and routine edits get Haiku/Luna/Hydrogen at low-medium; Sonnet/Sol (low) for ordinary gameplay, VFX and tests; Opus/Sol or `high` effort only for critical, multi-system or networked work (for example snapshot/online sync). Never give documentation a top-tier model. Claude Haiku accepts no `--effort` and `orca_worker_start.py` requires one, so start low-tier docs workers on Hydrogen (Low) or Luna (low).
2. **Balance providers.** Refresh Antigravity usage directly (`python .orca/scripts/orca_budget.py show --refresh`, which runs `agy -p "/usage"` for `agy`) and update `codex`/`claude` via `set`/`use-reset`/`auto-reset` when needed, passing `--unavailable` for exhausted providers.
   - **Provider balance:** For a new worker, honor the user-named preferred provider while it is eligible, has not hit a usage limit, and has at least about 25% remaining in both its 5-hour and weekly windows. Otherwise, spread workers across eligible Codex, Claude, and Antigravity providers at the cheapest capable tier in the routing table. Include Antigravity in that mix only if it is not marked `short_tasks_only`. Prefer round-robin or the provider with the most remaining 5-hour and weekly headroom from `orca_budget.py` (refresh `agy` via `agy -p "/usage"` / `orca_budget.py refresh`; ask the user only for `codex`/`claude` when stale). Keep each worker on its current provider across follow-ups until it hits a usage limit, then apply the provider-switch rule. Record the choice and reason in the coordinator's incident log for the final report.
3. **State the justification** for every tier above Sonnet/Sol (low) or effort above medium in the plan; if there is none, lower it.
4. Use `--model`/`--effort` explicitly, from the equivalence table in Mode 2 for cross-provider swaps.
5. A worker that fails on a lighter tier may be tiered up, with the reason stated in the plan record.
6. **Reassignment timing:** when new work belongs to a worker's domain and that worker is still working, wait up to 1 hour for it to finish before assigning another worker to the same domain. If the worker has already finished (`worker_done`) or has been idle for more than 1 hour, run the normal orchestration instead: route by `worker_routes`, pick the cheapest capable model and effort, and start or reuse a worker per this rule. A finished worker may be given the new task by follow-up only when its context is still relevant.
7. **No Terra starts:** never launch a worker on Terra; Codex workers use `gpt-6.2-sol` at low effort. Claude launches use Opus 5.5 at low effort, or Sonnet 5.5 at medium or high, per the routing table.

---

## Platform Priority

Steam on PC/Mac and Steam Deck (Linux) is the release target; WebGL is test-only, so web-only issues are low priority, never gate desktop work, and web fixes must not change desktop behavior.

## Finish Clean (before the final report)

A run is not finished while anything it created is still hanging around. Before the final report the brain verifies, on every machine used:
1. **Work:** no uncommitted or unpushed changes. Needed files (config/usage budget, handoffs, plans, docs) are committed and pushed; pure noise (EOL-only diffs, Editor-regenerated settings, generated graphify files) is discarded. List each in the report. Never discard user-authored edits without asking.
2. **Branches:** every branch this run created (worker, merge/integration, verification, throwaway) is resolved: needed → merged into the target branch (fast-forward when possible), then deleted locally and on the remote; testing/verification-only or no longer needed → deleted. A verification branch with unmerged commits is deleted only after confirming nothing needed is in it, saving evidence under `Temp/` or `TestResults/` first. Only branches this run created.
3. **Worktrees:** every worktree this run created is removed after its evidence is copied to the main checkout's `Temp/`.
4. **Stashes and overlay:** stashes this run created are applied or dropped; the run's overlay leftovers are cleared.
5. **Submodules:** on `main`, parent pointer matching.
6. **Main checkout:** on the target branch (usually `develop`), clean, matching origin, Editor ready with 0 console errors.
7. **Older items:** branches, worktrees and stashes that predate the run (other sessions') are reported to the user, never deleted without asking.
8. **No open branches or worktrees:** no run-created worktree or branch remains, open, local or remote, on any machine. Run on each machine and show the output in the report's Finish Clean section:
   - `git worktree list` (only the main checkout and pre-run worktrees)
   - `git branch --no-merged <target>` (nothing run-created)
   - `git branch -r` after `git fetch --prune` (no run-created remote branch)
   - `git stash list` (no run-created stash)
   - `orca worktree list` (no run-created Orca worktree)
   Any run-created leftover is resolved (merge then delete, or delete) before the report; one that cannot be resolved is listed with the reason.

## Final Report (end of every orchestrated run)

The final report is a **file** as well as a chat summary; the chat summary alone does not satisfy this rule. After the Finish Clean check passes, the brain:
1. Writes the full report to `Docs/Reports/<Task_Name>_Final_Report.md` (see `Docs/Reports/Stage_Reveal_Final_Report.md` for the shape), commits it by explicit path and pushes it to the target branch.
2. Gives the user the file's full path plus a short chat summary (outcome, open risks, path).

The file is written like a PR report so the user can check that everything was implemented as requested. It is factual and never hides failures. Required sections, in this order:
1. **Summary:** what the run delivered, plus the `<base>..<head>` commits.
2. **Requirements checklist:** every requirement from the user's request or plan, each with status Done / Partial / Not done and the evidence or file that proves it, so the user can tick them off.
3. **Tasks:** one entry per task, in plain sentences, never a vague summary: (a) **Task in hand:** what was asked, concretely (e.g. "make the outgoing and incoming stage elements fall into place on stage change"); (b) **What was done:** behavior and concrete result; (c) **How:** approach, key files/classes, worker and model (with effort), verification used.
4. **Changes by area:** files grouped by area, with the diff stat command to inspect: `git diff <base>...<head> --stat`.
5. **Flags and switches:** feature flags or switches the run introduced, with where each is set (file, asset, menu, key) and its default.
6. **How to review and test:** exact steps, menu items and commands, with the expected result.
7. **Gaps found and fixes:** what was found and how each worker fixed it.
8. **What went wrong:** issues, bugs, orchestration errors (draft/unsent briefs, start failures, stale dispatches, Editor sharing, wrapper or hook failures) and agent errors (limit hits, truncated turns, hand-written YAML, test-path violations, wrong model choices), each with how it was fixed.
9. **Risks and open items:** what was not verified and why, untested platforms, gated or default-off behavior, deviations from the request or plan with the reason.
10. **Finish Clean:** what was cleaned (items from the Finish Clean list), which items remain unmet with the reason, and the item 8 command output per machine.
11. **Left from older sessions (not touched):** branches, worktrees, stashes and other items that predate the run.
12. **Evidence:** paths to screenshots, logs, test results and plans.
## Plan Record and Verification Gate

- Before any worker starts, write `.orca/tasks/<task_id>_plan.md`: slices; Jev route per slice (agent, model, effort, confidence, source); final worker table with the cheapest-capable justification for any tier above Sonnet/Sol (low) or effort above medium; worker count and why; waves; verification plan. Then wait for approval (Plan Approval Gate).
- Worker count: group slices that share files/APIs into one worker; separate workers for distinct domains; first wave at most `parallel.max_workers` (3) on the 16 GB machine; one dedicated tester/Editor user at a time; docs last; one checkout, extra worktrees only when needed. Check disk with `python .orca/scripts/orca_placement.py --repo-path <repo> plan --workers <N>` first.
- Verification: every open worker/reviewer risk goes back as a fix and is re-verified; a final independent tester rerun of all first-party assemblies compares totals; an independent visual review reads the screenshots (seam/stage reviews must check lighting continuity across joins on both PC and Floor, not just gaps/geometry). Keep durable probes and baselines outside `Temp/` (Unity deletes `Temp/` on close): reusable probe scripts under `Tools/`, summaries/screenshots under `Docs/Reports/`, large raw captures under `TestResults/`, and `Temp/` only for throwaway output. Pass criteria, report format and open-risk loop: shared contract `orca-unity-tests` -> `references/verification-gate.md`; this flow is its orchestration executor and the single-agent gate is not run.
- Worker specs: non-docs workers do not edit `.md` docs; documentation goes to the docs worker after verification.
- Worker start: a Codex brief can stay unsent in the composer. Submit with `orca terminal send --terminal <handle> --enter`; never resend the spec.

## Mode Selection (Read First)

0. **Coordinator Identity (Brain = Initial Sender):** The agent/session that receives the user's initial instruction is **always** the brain/coordinator for the entire Run. Never delegate, transfer, or hand off the coordinator role to a worker or another agent (only a same-provider context-limit snapshot at 200K–220K input tokens is permitted).
1. **Dispatched Worker:** If your prompt carries a preamble with **Task ID** and **Dispatch ID**, you are a worker—follow the preamble (`orca orchestration ask` / `worker_done`) and do not coordinate. Silent worker auto-handoff spawning unbound successor terminals is forbidden. If a plugin spawns an unbound successor, `orca_rebind.py` fails from coordinators without a bound sender terminal (`stable_pane_required` / `no_active_sender_terminal`); recover by closing the unbound successor (`orca terminal close`), `worker-stop`ping the old dispatch, and starting a fresh supervised worker.
   - As coordinator, before every `worker-start` route the task with **Jev** (`python .orca/scripts/orca_typesafe_router.py`) and take the worker's agent, `--model` and `--effort` from its selected route (falling back to the section 2 table only if Jev is unavailable/low-confidence or `routing.backend` is `"frontier"`), and rebind on hand-offs: see `references/cross-computer-orchestration.md` sections 6-7.
2. **Mode 2 — Cross-Computer / Native Orca Orchestration (`orca orchestration`):** Use when the task involves a paired remote computer or environment (e.g., MSI/ASUS via `--on`, `--environment`, `--host`), separate git worktrees per worker, Orca native Runs/Task DAGs with `worker_done` wakes, or automated cross-machine handoffs (e.g., local Claude -> remote Gemini/`antigravity`/`codex`/`claude`).
   - Load `references/cross-computer-orchestration.md` and execute Mode 2 via the `orca` CLI. Skip Mode 1's `orca_dispatch` manifest pipeline.
   - Mandatory in Mode 2:
     - **Route with Jev first:** run `python .orca/scripts/orca_typesafe_router.py` before planning workers (split multi-domain tasks into slices); fall back to `worker_routes` via section 2 only when Jev is unavailable, low-confidence, or `routing.backend` is `"frontier"` (reference section 7).
     - **Disk space:** before placing workers, run `python .orca/scripts/orca_placement.py plan` per host. The first worker on a host uses the existing checkout on the current branch; each extra worker gets a worktree only if the drive holding the worktrees has room for one (size measured from the repo), otherwise it waits (reference "Worktree Disk Space").
     - **Release on completion:** as soon as a Task completes and its branch is merged, remove its worktree with `orca_placement.py cleanup --run <run_id> --apply`.
     - **Start check:** run `git status` on the main checkout first; with uncommitted changes, ALWAYS ask the user (commit as base / stash / discard) before planning branches or starting workers. Never auto-decide; never move a checkout holding the user's uncommitted work. Results from a prior single-agent gate are stale.
     - **Unity work:** one Editor user per host, one Reviewer+Tester pair per machine, Wave 0 contracts first, `editor: none | headless | live` affinity, Tier 0/1/2 verification, batched `candidate/<machine>` merge train, and non-blocking `--keep-open` + `worker-release` (or stateless fix-up `worker-start` on `<feature-branch>`): `references/unity-verification-flow.md`. Pass criteria, report format and open-risk loop come from the shared contract `orca-unity-tests` -> `references/verification-gate.md`; orchestration uses the dedicated test worker flow and does NOT run the single-agent gate (workers and coordinator skip it).
     - **Verify every worker start:** after each `worker-start`, hand-off, retry or reply, see the agent working on the right task before you report it started or end the turn; submit an unsent draft yourself with a lone Enter, never by retyping the brief (Start & Submission Guard; every Codex native start needs it). Workers in their own worktrees push a feature branch and wait for approval; the coordinator merges (Worktree Branch Integration).
     - **Provider fallback (workers only):** Codex, Claude, and Antigravity have separate usage limits. On a `warning` (9x% used, N% left), prepare (have the worker commit/push often, pick the next provider in the original model's equivalence row) without stopping it; on `reached` (hard refusal/exhaustion), fence the old worker and switch automatically via `provider_fallbacks`. The coordinator (brain) never switches provider—save state before cutoff and resume the same session after reset (`references/cross-computer-orchestration.md` section 8).
       - **Provider switch on limits:** when a worker hits a 5-hour or weekly usage limit, stop it first, then the coordinator starts a replacement at the same tier and effort on another provider (Codex, Claude, Antigravity; never Terra, never Astra) in the same worktree and branch. Give it a handoff brief: what is finished, where state lives (git status/log, produced files, `worker-read` of the old dispatch), decisions already made. Verify the start (agent working, no unsent draft). Apply Provider balance when selecting among eligible replacement providers.

       Use the latest available stable model in the same row for every direction of takeover. Keep the original effort where the target supports it within that row. Astra is forbidden; unlisted families require coordinator escalation. Before starting a successor, record old family -> new family -> resolved ID and check the row.

       | Claude | Codex | Antigravity |
       | :--- | :--- | :--- |
       | Opus | Sol | Neon |
       | Sonnet | Sol (Low) | Hydrogen |
       | Haiku | Luna | Hydrogen (Low) |

3. **Mode 1 — Local Primary-Checkout Manifest (`orca_dispatch`):** Use for local single-checkout tasks in this repository (especially Unity C#, UI, Scenes, Assets, or Blender where workers edit the current branch directly alongside a running Unity Editor and submodules). Follow Sections 1–4 below.

---

## Pre-Dispatch Triage & Phase Escalation

Keep the coordinator session on a mid/low baseline (`Hydrogen Medium` / `Sol Low` / `Sonnet Medium`) across the Run to preserve prompt caching and avoid burning `high` tokens on routine routing. Do **not** spawn an extra analysis sub-agent on `PASS` or `Retry #1`:

1. **Phase 1 — Triage & Route (Coordinator):** For **every** request (not only multi-phase or >3-subtask ones; see Plan Approval Gate), output a lightweight Dispatch Plan (waves, `Single agent` vs `Orchestrate`, proposed route/model/effort) without deep file scans and wait for user go-ahead. Route known slices via Jev + `model_policy`; ask user if unmapped.
2. **Phase 2 — Complex Decomposition (Delegate `pro` / `high` only when multi-domain/ambiguous):** If decomposition requires deep architectural planning, spawn a `pro`/`high` planner subagent (`invoke_subagent(Model="pro")` in Antigravity, or the CLI's subagent/planner worker in Codex/Claude) to return the atomic DAG and acceptance criteria while the coordinator stays on its baseline.
3. **Phase 3 — Dispatch & Pre-Flight Questions (Coordinator):** Start workers (`orca_worker_start --confirm` verifies turn-start in Python); batch any worker questions to the user once.
4. **Phase 4 — Verification, Approval & Recovery:**
   - **Non-blocking batch verification:** Workers run Tier 0 checks, push `<feature-branch>`, and send `worker_done` (launched with `--keep-open` so they stay addressable until batch `PASS`, then released via `worker-release`; if a remote/unflagged worker auto-closes after 2 min, spawn a scoped fix-up `worker-start` on `<feature-branch>`). Each machine's Reviewer+Tester pair batch-merges ready branches into `candidate/<machine>`, runs Tier 1/2 tests, and sends a **<150-token pointer-only JSON report** (`{"task","status","sha","tests","files","report"}` — never paste diffs or full logs inline) to the brain. On `PASS`, the brain merges and releases workers; on `FAIL`, isolate the failing slice and dispatch a fix.
   - Run the Unity test wrapper (`Packages/com.jonasangames.orcatesthook/Tools~/run-unity-tests.ps1` / `.sh`) first, capture exit code and reason, and use documented live Editor fallback only for the exact open-project lock (`is already open in a running Editor`, exit `6`); preserve scope, checks, fresh result binding, and review.
   - An implementation runner rejects zero-diff verification: route independent evidence-only verification through its verification mechanism and test-authoring through an implementation slice; never manufacture a diff.
   - Repeated tests can expose state leakage; report exact failing test names and evidence instead of bypassing them.
   - On `FAIL` (`Retry #1`), the coordinator forwards the exact error to the worker.
   - On `FAIL` (`Retry >= #2`), delegate root-cause diagnosis to a `pro`/`high` planner subagent (using the CLI's subagent/planner mechanism) before re-dispatching. Handle quota/stalls via `provider_fallbacks`.
5. **Phase 5 — Final Synthesis & Cleanup (DAG Termination Gate):** Before synthesizing or reporting completion, verify **every** DAG node (`task-list` / `_status.json`) is settled (`completed`, `failed`, or `skipped`)—never stop early while any node is `pending`, `ready`, `running`, or `unsettled`. Pass the Finish Clean check, then write and push the Final Report file and give the user its path plus a short summary (Final Report section); run `orca_cleanup.py` / worktree cleanup only after user confirmation.

Keep the prompt prefix append-only for prompt caching; emit a compact 1-line phase tag (`[PHASE_X | retry=N]`) on normal turns. If coordinator **input** context reaches **200K–220K tokens** (safe buffer below the 272K input pricing cliff), snapshot unsettled tasks and hand off to a fresh coordinator session.

---

## Mode 1: MANDATORY DIRECTIVE FOR THE FRONTIER MODEL (Local Checkout)

### 1. Strict Non-Implementation Law (Zero User Overhead)
When the user invokes `@orchestration <user prompt>` or provides a local checkout task request under Mode 1:
- **DO NOT** output instructions telling the user how to create JSON files or run commands.
- **DO NOT** implement the work yourself.
- **THE USER'S ONLY ROLE IS TO STATE THE GOAL** (and later confirm finished vs iterate).
- Express implementations exclusively as a parent task manifest dispatched to workers on the current branch of this checkout.

### 2. Decoupled Cold Handoff
If the request triggers **Pre-Dispatch Triage** (multi-phase or `>3` subtasks), output the lightweight Dispatch Plan and wait for user go-ahead first. Otherwise, YOU (THE FRONTIER MODEL — OpenAI Codex, Claude Code, or Antigravity) MUST AUTONOMOUSLY EXECUTE THE DISPATCH PIPELINE IN THIS TURN:
0. **Confirm you are in the project's primary checkout** on the branch that should receive the edits. If `.git` is a file, this is a linked worktree — **stop** and tell the user to run `@orchestration` from the main project. Workers edit that checkout directly. Do not create a git worktree.
1. **Query Graphify** (`graphify query "<intent>"`) and open only the returned files for `input_files`.
2. **Author & Write** one parent manifest, including focused worker handoffs, to `.orca/tasks/<task_id>.json`.
3. **Do not pick `target_model_role`** when `routing.backend` is `jev` (the default). Jev Choice answers select `worker_routes` / `review_routes` keys. Optional `subtasks[]` are slices, not route picks.
4. **Execute Dispatch**:
   ```powershell
   powershell -NoProfile -ExecutionPolicy Bypass -File .orca/scripts/orca_dispatch.ps1 .orca/tasks/<task_id>.json
   ```
5. **Supervise Execution (Default) vs. Dispatch-Only:** Report the dispatch routing banner (Jev vs. frontier and reason if not Jev), `.orca/tasks/<task_id>_routing.md`, and any `decisions <task_id>` gate tab. Only stop after dispatch when the user explicitly requests **dispatch-only**. Otherwise, continue supervising through validation: monitor the live parent and each child, diagnose and safely recover failed/unsettled states, verify artifacts and accepted verdicts, then launch verified downstream tasks.
   - **Completion & Dependency Gate:** `READY_FOR_FRONTIER` is an intake/status indication, not completion. Before releasing downstream dependencies or reporting completion, require (a) a current-attempt matching receipt (nonce), (b) an actual `PASSED` review verdict, and (c) validation evidence, and check acceptance against source or actual screenshots even when review says `PASSED`. Report terminal blockers accurately.
   - **Waves, Settled-Subset Resume & Turn Safety:** Where a local batch cannot hold after a reviewer verdict, dispatch monitored waves/checkpoints and use supported settled-subset `--resume` after verifying omitted prerequisites. Distinguish confirmed turn start from a stale tab, failed receipt, and silence; never resend ambiguous input or run concurrent duplicate workers.
   - **Route Replacement & Handoff:** When replacing a worker for its route, fence or settle it first, preserve only scoped work, push its scoped checkpoint to an authorized branch only as user-instructed, get a handoff with changes/evidence/open risks, and start the correct successor only after checking checkout and route (preserving approval, hook, and model-family rules).

If `.orca/config/orchestrator_config.json` has `"routing": { "backend": "frontier" }`, infer `domain` and `target_model_role` from the table below and put them on the parent (or each subtask).

### 3. Confirmation session only
By default (`launch_confirmation_tab: false`), `orca_dispatch.py` writes `.orca/tasks/<task_id>_frontier_prompt.md` and prints the intake summary without opening a second Frontier tab. Re-engage in the current coordinator session (or in the confirmation tab when `launch_confirmation_tab: true`) after workers finish. Ask the user whether the task is finished. Do not auto-accept. Report any **Coordination** items: decisions asked and answered, stalled workers, edits that no worker owns (`<parent>_unattributed.json`; ask whether to keep or revert them), and open agent tabs (`python .orca/scripts/orca_ops.py terminals --parent <task_id>`). On iterate, `--resume` selected children on this same branch and leave the Orca tabs open. On finished, run `orca_cleanup.py` (it closes those tabs, deletes this task's Markdown records, and does not merge).

---

## 1. Parent task contract

Write `.orca/tasks/<task_id>.json`:

- `task_id`: `task_YYYYMMDD_<short_slug>`
- `worktree_branch`: `worker/<short_slug>` (schema label only; dispatch does not create this branch)
- `base_ref`: `"HEAD"` unless chaining
- `input_files`: paths from Graphify
- `prompt`: self-contained implementation instructions. Reference skills by name. Never duplicate skill rules.
- `frontier_model` (optional): `"gpt"` or `"claude"` (selects the frontier model for confirmation/routing fallback; defaults to `default_frontier`)
- `subtasks` (optional): `[{ "id": "asset", "prompt": "..." }, ...]`. Each slice becomes a Choice question for Jev.
- `owns` (optional, per subtask; on the parent for an unsliced task): repo-relative paths or globs the slice may edit, e.g. `["Assets/Scripts/UI/**"]`. Slices run in parallel only when every one declares `owns` and the paths are disjoint; a slice without `owns` runs alone. Give each slice the narrowest paths it needs, and never let two slices own the same file.
- `depends_on` (optional, per subtask): slice ids that must finish first (for example the slice that defines a contract before the slices that use it). No cycles; a failed dependency fails its dependents.
- `gate` (optional, per subtask): `{ "question": "...", "options": ["a", "b"] }`, only for a decision that genuinely belongs to the user. The slice does not start until it is answered, and the answer is given to the worker.
- `skills` (optional, on parent or per subtask): `["skill-a", ...]` to inject only the 1–2 skills needed for this slice instead of all `domain_skills[domain]`.
- `domain` / `target_model_role` / `review_route` / `requires_visual_qa`: omit under Jev. Required under `routing.backend: "frontier"`.

---

## Writing worker handoffs

When authoring a new manifest, preserve the complete user request in the parent prompt.
Write a handoff directly for each subtask; for an unsliced task, put handoff on the parent.
Do this during delegation, without another summarization call.

The handoff object contains:
- objective: the concrete result for this worker (string).
- scope: owned work/files and explicit boundaries (nonempty string array).
- constraints: mandatory contracts and decisions for this slice (string array).
- acceptance_criteria: observable success conditions and required verification (nonempty string array).
- references: supporting file/skill paths with a short reason to read them (string array).
- context: essential background/decisions, only when needed (optional string array).

Use shared_constraints on the parent for mandatory rules that apply to every worker.
Keep requirements explicit in the handoff or shared_constraints; do not replace them with
a reference. Preserve exact identifiers, contracts, numerical limits, and user restrictions.
Include all requirements relevant to the slice; omit unrelated slices and conversational history.
Before dispatch, check that every user requirement is assigned to a worker or a shared constraint.
Split into parallel slices only when the file sets are truly independent; otherwise use `depends_on` or one slice.
Do not invent acceptance criteria that expand the requested work.

The runtime renders these fields into the worker prompt, with input files, repository rules,
skill references, validation commands, and retry feedback. It preserves the complete request in
.orca/tasks/<parent_id>_original_prompt.md for ambiguity/conflict checks. It does not paste the
complete request into each handoff or make a summarization call. Legacy manifests without a
handoff retain full context. Repair prompts embed the same worker handoff and its Markdown path.

## Reference files

Runtime behavior is enforced by the dispatch scripts. Invariants: completion counts only with a matching receipt, ambiguous sends are never resent, stalls are reported and never killed, and only the user confirms a finish.

| File | Holds | Read when |
|---|---|---|
| `references/cross-computer-orchestration.md` | Cross-computer Runs, DAGs, `--on`/`--environment`/`--host`, automated handoffs, provider fallback, `worker_done` loop | using Mode 2 for remote hosts, paired environments, worktrees, or Orca native DAGs |
| `references/unity-verification-flow.md` | Review gate, dedicated test worker, Editor GO tokens, headless verification, candidate merges | Mode 2 runs that change Unity code, scenes or assets |
| `references/run-governance.md` | Coordinator ledger, placement question, phase planning, time limits, `NEW TASK` follow-ups, quota fallback, role separation, acceptance safety, headless and liveness recovery, unsent prompts | planning or supervising any multi-worker Run |
| `references/delivery-and-records.md` | Mode 1 delivery and records | debugging `orca_dispatch` delivery, receipts, stalls, tab handling, or cleanup |

## Usage budget

At run start, refresh Antigravity usage directly via `agy -p "/usage"` (`python .orca/scripts/orca_budget.py show --refresh`) instead of asking the user for it, and ask for or read `codex`/`claude` weekly usage percentage and reset date when stale. Before waking or starting a worker, size the remaining work against those limits and choose the **cheapest model and lowest effort expected to do the task well** (including retry risk; defaulting to mid-level `gemini-4-hydrogen-medium` / `sonnet` `medium` / `gpt-6.2-sol` `low` when no route specifies higher). Use Provider balance to select providers and reserve the provider with the least headroom, including Antigravity when tight, for short tasks. Never start a long run on a `short_tasks_only` provider or use a provider reset without the user's approval.

Documentation edits must be delegated to a `docs` worker; the coordinator (brain) only writes the Final Report. Use one task per worker and scripted tests; reuse the worker that knows the procedure when its window allows. Batch the brain's own turns and list the models and efforts used in the final report. A worker reopened by a follow-up message may return on its default model: check its screen for model and effort before relying on it.

Optionally record provider readings in `usage_budget` in `.orca/config/orchestrator_config.json`: `weekly_used_percent`, `weekly_resets_on`, `reset_available`, `short_tasks_only`, and `updated_on` (`orca_budget.py refresh` / `show --refresh` updates `agy` automatically from `agy -p "/usage"`, converting remaining % to used %). The sample omits private readings. Dates are ISO dates; readings older than seven days, future dated, or past reset are unknown. `reset_available` is informational and never consumed automatically.

With `model_policy`, Jev classifies capability per slice and the ordered candidates encode relative expected total cost, including retry risk. Native routing accepts `--task-size short|medium|large` and repeatable `--unavailable codex|claude|agy`; pass the same options to legacy `orca_dispatch.py`. Omitted size means large. Supply run-specific unavailable providers on each invocation; do not remove their permanent families. A missing or untrusted capability uses `critical`; a missing viable candidate fails closed. For native frontier fallback, select a coordinator-confirmed capability with `--confirmed-capability` and the same run constraints. On legacy resume, supplied constraints reselect while preserving earlier exclusions. Use the selected agent, model and effort from the routing output with the worker-start preview, which revalidates the latest stable model and supported effort. The routing record contains the selection; usage readings stay in the local budget, not the selection record.

**Preflight & Right-Sizing Gates (Every Launched Role):**
- Before every start, resume, retry, reviewer, and fallback, check current provider usage and user exclusions, configured effort/family, and live resolved provider/model/effort on actual live launch (`--dry-run` checks manifest schema and local prerequisites; it never executes Jev routing or launches agents). Resolve and inspect actual worker AND reviewer routes separately before dispatch, then verify live provider/model/effort. Treat eligibility as a preflight for each launched role using current registered routes.
- **Reviewer Exclusion Check:** Worker `--unavailable` (and `provider_fallbacks`, which gate `worker` / `worker_repair` only) does **not** guarantee reviewer exclusion. Inspect the reviewer dispatch command, `review_routes`, and fallback separately so user-excluded providers are excluded there too while keeping the intended review gate.
- **Tier Right-Sizing:** Route routine docs at `Low`, clear feedback/verification at `Medium`, and `High` only with documented complexity, consequence, or repeated genuine failure. When Jev overclassifies a clearly scoped slice, explicitly confirm the least-cost eligible capability with reason (`--confirmed-capability` or documented override).

Preview native starts with `python .orca/scripts/orca_worker_start.py --route <route> --spec-file <file> --task-size short`; add `--on <environment>` for a remote host, `--cheapest` / `--max-tier sonnet` to enforce tier caps, and `--confirm` to execute (automatically verifies turn-start and submits an unsent draft in Python). The helper requires explicit model and effort, rejects Astra and models that do not match the resolver's latest available family, and restricts a current `short_tasks_only` provider to `--task-size short`. Resolve remote models against the target host's catalog. Dispatch and runner validate worker model and effort and warn about budget readings.

## 2. Routing table (frontier fallback; Mode 1 & Mode 2)

Both Mode 1 and Mode 2 route through **Jev** by default. Use this table only when `routing.backend` is `"frontier"` or when Jev is unavailable or returns low confidence. Per slice, a Jev confidence below `routing.min_confidence` (0.5) or an untrusted choice falls back to this table for that slice only.

| Request Characteristics | `domain` | `target_model_role` | `requires_visual_qa` |
| :--- | :--- | :--- | :--- |
| General C# mechanics, MonoBehaviours, ScriptableObjects | `"unity_csharp"` | `"unity_csharp"` | `false` |
| UI systems, HUD, uGUI, UI Toolkit | `"ui"` | `"unity_ui"` | `false` |
| Shader Graph, HLSL, URP | `"shaders"` | `"unity_shaders"` | `false` |
| Audio, mixer DSP | `"audio"` | `"unity_audio"` | `false` |
| Enemy behavior, NavMesh | `"ai_behavior"` | `"unity_ai"` | `false` |
| Abilities, combat, status effects | `"gameplay"` | `"unity_gameplay"` | `false` |
| Save, economy, wallets | `"save_economy"` | `"unity_save_economy"` | `false` |
| Addressables, stage sockets | `"scene_loading"` | `"unity_scene"` | `false` |
| Localization, string tables | `"localization"` | `"unity_localization"` | `false` |
| Camera, input, accessibility | `"input_camera"` | `"unity_csharp"` | `false` |
| Animation cues, Animator, timelines | `"animation"` | `"unity_animation"` | `false` |
| Art direction, lighting, fog, palette | `"art_direction"` | `"unity_art_direction"` | `true` |
| Blender / bpy / meshes | `"blender"` | `"blender_codegen"` | `true` |
| EditMode/PlayMode tests | `"testing"` | `"unity_test"` | `false` |
| Documentation, Markdown, guides | `"docs"` | `"docs"` | `false` |
| Orchestration scripts, CLI tooling | `"coordination_tooling"` | `"coordination_tooling"` | `false` |

---

## 3. Autonomous turn execution

When you receive `@orchestration`, run steps 1-5 of "Decoupled Cold Handoff" in order: Graphify query (grep only if the graph returns nothing), manifest per `.orca/schemas/task_contract.schema.json`, dispatch, then the routing banner pointing at `.orca/tasks/<task_id>_routing.md`. Unix dispatch: `bash .orca/scripts/orca_dispatch.sh .orca/tasks/<task_id>.json`. The original prompt is stored verbatim in the routing report and referenced by each focused worker handoff.

Continue supervising execution through validation, source/screenshot acceptance checks, and final user confirmation before `orca_cleanup.py`; end the turn immediately after dispatch **only** when the user explicitly requests dispatch-only.

---

## 4. Confirmation session (Orca tab)

When launched in the main project Orca tab with `.orca/tasks/<task_id>_frontier_prompt.md`:

1. Tell the user whether routing went through **Jev** or the **frontier model**, and **why** it did not go through Jev if it didn't (from `.orca/tasks/<task_id>_routing.md`).
2. Summarize reviewer verdicts and diffs.
3. **Ask the user** whether the task is finished.
3. Not finished: write `.orca/tasks/<task_id>_frontier_verdict.json` with `"action": "retry"` and `--resume` selected children. Keep the Markdown records and leave the Orca tabs open. Do not run cleanup.
4. Finished: write `"action": "accept"` and run:
   ```powershell
   python .orca/scripts/orca_cleanup.py <task_id>
   ```
   This deletes the task's Markdown records (JSON stays). Run it only after the user says finished. If it exits
   non-zero with `CLEANUP_PENDING`, rerun it; the task is not complete until it succeeds.
5. Abort: `python .orca/scripts/orca_cleanup.py <task_id> --abort` (keeps the Markdown records; leaves the current branch as it is).

---

## 5. Unity Editor memory

- **Tests:** an open Editor already holds its memory. Run EditMode/PlayMode tests through it without any free-RAM check.
- **Builds:** a player build needs at least 1.5 GB free RAM. Below that, close the Editor (no unsaved scene or prefab), then build.
- No dispatch, placement or cleanup script reads free RAM; the agent applies this rule before a build.
