# Run Governance (Lessons from the Custom Levels Run)

Mandatory for every multi-worker Run (Mode 1 or Mode 2). Start-submission detail: `cross-computer-orchestration.md` "Start & Submission Guard".

## Ownership & ledger
- The session that received the user's initial instruction is always the brain/coordinator and owns the Run to closeout; never transfer coordination to another agent, and workers never own planning, merging or user sign-off.
- Keep a ledger at `.orca/tasks/<run>_coordinator_log.json`; append when each decision or incident happens, not at the end:

| Key | Holds |
|---|---|
| `placement` | local vs multi-computer, and who chose it |
| `decisions[]` | decision + reason (route, model/effort, slicing, ownership, sequencing) |
| `incidents[]` | `observation`, `recovery`, `follow_up` |
| `closeout` | final state, open items |

## Placement & planning
- Placement (this machine vs paired computers) unspecified → ask the user before any dispatch; record the answer in `placement`.
- In the Dispatch Plan, mark each phase `Orchestrate` (independent file sets, parallel gain, or independent review) or `Single worker` (one domain, sequential).
- Before dispatch, compare each handoff with the original request: no extra state, actions or acceptance criteria introduced by the coordinator.
- Give tests that pin versions, modes or schema constants explicit file ownership.

## Time limits & receipts
- Every brief states a time budget and evidence boundary. Put long visual/acceptance checks in a separate worker after implementation.
- Completion counts only with `worker_done` or a matching nonce receipt. Read active workers with `worker-show` / `worker-read`; do not mail status questions (a worker may answer and idle without its receipt).
- On timeout or exit: preserve outputs, confirm the old delivery is settled or fenced, then start a scoped retry for the remaining work only.

## Follow-ups to a finished worker
- Begin the message with `NEW TASK — act now:`, then objective, scope, acceptance and "finish with worker_done". Without it a finished worker reads the message as a report and idles.
- Verify the turn starts (Start & Submission Guard) and check model/effort on its screen.

## Quota-aware routing
- Any of agy, codex and claude can be exhausted, including 5-hour windows. Before every start, retry, reviewer or fallback run `python .orca/scripts/orca_budget.py show --refresh` (refreshes `agy` via `agy -p "/usage"`) and check the provider's live limit.
- Name a fallback agent per phase in the plan (equivalence row, SKILL.md).
- Never leave a stalled dispatch: on a usage-limit refusal or a dead start, fence it (`worker-stop` / `worker-abandon`) and restart on the fallback, or report it.
- Close a stuck tab only after confirming its Dispatch is settled or fenced and no other live Dispatch owns the same task (no duplicate risk).

## Role separation
| Role | Rule |
|---|---|
| Implementation | owns files, produces the diff |
| Evidence-only verification | runs tests and captures, no diff (never manufacture one) |
| Independent reviewer | read-only; different model family from the implementer when available |

## Acceptance safety
- Acceptance and persona workers use a disposable profile or save location; never read, write or delete the user's real save.
- Never close the user's Editor without restoring it: note open scenes, reopen the Editor, confirm `status: ready` and zero console errors.

## Guarded headless recovery
- Wrapper exit 6 on the open-project lock: save intentional scene changes, close the Editor, rerun the same-scope wrapper, reopen and confirm ready (`orca-unity-tests` troubleshooting).
- Keep original failures and XML; before classifying a headless-only failure, rerun the exact tests in the graphics-enabled Editor and bind the fresh result to the review.

## Liveness after installer updates
- An Orca update can briefly remove the CLI: workers show `terminal_unreadable` or unsettled deliveries; this is not an agent exit.
- Wait until `orca` answers on the same runtime, check the original terminal and delivery record, then message the existing worker; retry only when no state was created. Record runtime version and worker identity at start.

## Unsent prompts
- Codex native starts leave the brief as an unsent `draft`: `orca_worker_start.py --confirm` presses a lone Enter once; manually use `orca terminal send --terminal <handle> --enter --json`. Never retype the brief; the user must never have to press Enter.
