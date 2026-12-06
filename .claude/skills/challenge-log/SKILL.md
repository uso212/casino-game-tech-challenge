---
name: challenge-log
description: Append decision (D-##), AI-interaction (AI-##) and orchestration (O-##) entries to DECISIONS.md, AI_LOG.md and plan/ORCHESTRATION.md for the casino-game technical challenge. Use at every milestone commit, whenever an AI suggestion is kept/changed/rejected, or when a design choice is made.
---

# challenge-log

Keep the three logs append-only, written at the moment of the event (not retrospectively). IDs are stable and increment; never renumber.

## Files
- `DECISIONS.md`: `## D-## Title` with fields: Decision, Alternatives, Why, Evidence (test/trace/commit), Revisit.
- `AI_LOG.md`: `## AI-## Title` with fields: Tool, Prompt/context, Proposed, Disposition (kept | changed | rejected), Why, Verification (what proved it), Related D-##. Redact session IDs and secrets.
- `plan/ORCHESTRATION.md`: table row `O-## | time | event | evidence` for worker exchanges that changed a decision.

## Procedure
1. Find the highest existing ID in the target file and use the next one.
2. Fill every field; if evidence is pending write `TODO(evidence)` and resolve it before the milestone commit.
3. Cross-link D-## and AI-## entries both ways.
4. At each milestone commit, check: any unlogged decision? any AI rejection/correction (need >=2 total in AI_LOG)? Are guided questions covered (stack, 20-games, boundary, reconnect, errors, real money, DevTools, feel, Turbo, reuse, loading, AI rejections, testing, biggest uncertainty)?
5. Only log AI rejections that really happened.
