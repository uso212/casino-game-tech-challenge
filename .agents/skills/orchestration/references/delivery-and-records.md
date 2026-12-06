# Delivery and records (runtime internals)

Moved verbatim from `SKILL.md` to keep it small. Read when: debugging dispatch, receipts, stalls, tab handling or cleanup

### Delivery and records

Dispatch is hybrid. The rendered prompt is always written to `.orca/tasks/<id>_<role>_prompt.md`,
and for Claude and Codex routes it is also typed directly into an interactive agent tab through
`orca terminal send` (the supported native mechanism; there is no `/handoff` command). The runtime
waits for the agent to be ready, sends once, and stores Orca's request receipt in
`.orca/tasks/<id>_<role>_delivery.json`. It never resends after an ambiguous or unconfirmed send.
The prompt ends with a completion receipt instruction (a JSON file carrying a per-delivery nonce).
A native step succeeds only when the agent writes that receipt with the matching nonce and
`"outcome": "completed"`. Prompt acceptance, a ready TUI, idle, or the agent exiting never count, and a
`blocked` receipt fails. Validation, the reviewer gate and retries are unchanged.
- A turn that ran and went idle with no receipt (a question, partial work) is `incomplete`, and an agent
  that exited without a receipt fails; both are settled failures and the prompt is not resent. Every prompt
  therefore ends with `python .orca/scripts/orca_mail.py done ...` (preferred over the receipt file: it posts a
  `worker_done` mailbox message with the delivery's nonce and also writes the file) and
  `orca_mail.py ask ...` for questions only the user can answer, which blocks until answered. A worker should
  ask instead of ending its turn with a question.
- Workers share one checkout. Slices with disjoint `owns` run at the same time and are reviewed only on the
  files inside their `owns`; Unity validation and tests are serialized by a lock. Stalls (a tab alive but silent
  for 15 minutes by default) are reported, never killed. See README sections 9-12.
- If it cannot even be shown that a turn started (ambiguous send, or accepted input with no turn start and
  no receipt), the delivery is recorded `unsettled`, the tab is left open, nothing is resent, and `--resume`
  of that child is refused until the tab is closed or `orca_cleanup.py <parent> --abort` is run. The
  confirmation session lists these agents.
- A tab counts as closed only when Orca confirms it (a stale or `orphaned` handle), never because the close
  call returned. A timeout, or an agent that never became ready, whose tab cannot be confirmed closed stays
  `unsettled` and no second agent is started next to it.
- Claude workers launch with `--dangerously-skip-permissions` and rely on the user's existing one-time
  consent; the runner never edits Claude settings and will not type into the first-run consent dialog
  (it launches that step one-shot instead).
- Prompts over about 7000 characters are sent as a pointer to their Markdown file.
- Antigravity (Gemini) is native too: the real `agy` TUI gets a one-line pointer to the prompt Markdown and finishes with
  `orca_mail.py done` (Orca cannot observe its turn start, so the done message is the only proof). It can ask, heartbeat
  and have its tab reused like Claude and Codex.
- OpenCode, image-attached steps, or a route with `"delivery": "legacy"` keep the one-shot launch
  that reads the Markdown. An agent that never reports ready is closed (confirmed) and launched that way
  instead. The confirmation session follows the same rules: rerunning intake after an ambiguous or
  unproven confirmation delivery keeps failing (it may only observe the same request, never retype or open
  a second tab).
- The Markdown files and JSON manifests stay through execution, review, repair, failure and retry, and
  after abort. Only a user-confirmed finish runs `orca_cleanup.py`, which deletes that parent's and its
  children's generated Markdown (worker, repair, reviewer, frontier, original request, routing report)
  and keeps all JSON records and unrelated files. If any Markdown cannot be deleted the task is left
  `CLEANUP_PENDING` (exit 1) rather than COMPLETE; rerun the same command.

---
