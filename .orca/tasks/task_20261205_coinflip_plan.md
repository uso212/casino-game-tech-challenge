# Plan: coin-flip client M0-M5 (awaiting approval)

Flow: `references/software-factory.md` (feature = branch = PR, human `uso212` as reviewer). Mode 2, two machines: ASUS (local, mock `C:\Users\jonat\Documents\challenge-coinflip`) and MSI Jona (mock `E:/DrafteaChallenge`). Tests: Playwright on Edge (`channel: 'msedge'`). Claude models only via `agy`.
Budget (agy, 2026-12-05): weekly 2%, 5h 4%, Claude/GPT pool weekly 17%. Codex and Claude readings: not configured (ask).

## Features (each = one branch = one PR)

| Feature | Branch | Depends on | Workers (machine, agent / model / effort) | Tester | Reviewer (fresh) |
|---|---|---|---|---|---|
| F0 baseline + contracts (M0) | `feat/m0-baseline` | none | W0 ASUS, agy / claude-sonnet-5-5 / medium: mock probe script, dep pruning, `src/contracts/`, bundle baseline | T0 MSI, codex / gpt-6.2-sol / low | R0 MSI, agy / gemini-4-neon / medium |
| F1 vertical slice (M1) | `feat/m1-vertical-slice` | F0 | W1a ASUS, agy / claude-sonnet-5-5 / medium: `domain/` validators, reducer, store. W1b MSI, codex / gpt-6.2-sol / low: `engine/net`, composition root, HTML controls. One PR | T1 MSI, codex / low | R1 ASUS, codex / gpt-6.2-sol / low |
| F2 recovery (M2) | `feat/m2-recovery` | F1 | W2 ASUS, agy / claude-sonnet-5-5 / medium (single worker, opens own PR) | T2 MSI, codex / low | R2 MSI, agy / gemini-4-neon / medium |
| F3 presentation (M3) | `feat/m3-presentation` | F1 (parallel with F2) | W3a MSI, agy / gemini-4-neon / medium: Pixi coin, Turbo/skip. W3b ASUS, agy / gemini-4-hydrogen / medium: audio, loading bar, responsive CSS. One PR | T3 ASUS, codex / low | R3 MSI, codex / gpt-6.2-sol / low |
| F4 e2e + perf (M4) | `feat/m4-e2e-perf` | F2 + F3 (via throwaway `integration/pre-m4`) | W4 MSI, codex / gpt-6.2-sol / medium: Playwright on Edge, throttled traces, largest measured fix | T4 ASUS, agy / hydrogen / medium | R4 ASUS, agy / claude-sonnet-5-5 / medium |
| F5 deliverables (M5) | `docs/m5-deliverables` | F4 | W5 ASUS, agy / gemini-4-hydrogen / low: README, DECISIONS, ARCHITECTURE, AI_LOG, PERFORMANCE, KNOWN_GAPS | final independent Tester rerun (Vitest + Playwright, Edge) | R5 fresh, codex / low, plus a visual reviewer for 390x844 and desktop |

Justification above Sonnet/Sol low: none. Medium effort for F0-F2 (protocol and recovery correctness) and F4 (perf), and Jev may lower it. Final models come from Jev/`orca_typesafe_router.py` at start. If Jev disagrees I will report it.

## Waves

1. Wave 0: F0 (W0, T0, R0).
2. Wave 1: F1 (W1a and W1b in parallel, then T1, R1).
3. Wave 2: F2 (ASUS) and F3 (MSI + ASUS) in parallel after F1 PASS.
4. Wave 3: F4 after F2 + F3 PASS.
5. Wave 4: F5, then final verification and Final Report.

Workers start only when their feature's predecessors have Tester PASS and Reviewer APPROVED. PRs open only after Tester PASS, with `--reviewer uso212`. Stacked PRs: base = predecessor branch.

## Review loop

Reviewer has no implementation context, uses a different model family than the implementers, and is read-only. It sends `APPROVED` or `CHANGES_REQUESTED` to the brain. On rejection, the brain sends the findings to the original worker if still open, else a fresh Fixer, then a new Tester and a **new** fresh Reviewer. Rejections are logged as AI-##.

## Logging

Brain appends `O-##` to `plan/ORCHESTRATION.md`. D-##/AI-## are appended by a low-tier docs worker on each feature branch before its PR opens, using the workers' report `decisions[]` / `ai_rejections[]`. Approvals, rejections, fallbacks and re-slices are logged.

## Verification

Tier 0 by workers; Tier 1/2 by Testers on the other machine; Playwright on Edge, 390x844 and desktop, zero pageerror/console.error, mock started with `--seed` on a distinct port per concurrent run. Final combined run and screenshot review before the Final Report (`Docs/Reports/Coinflip_Final_Report.md`).
