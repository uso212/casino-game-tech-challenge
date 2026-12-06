# Revision: Solution Plan Update (PixiJS, 1–10k CCU Scalability, Deterministic CLI Tests)

- **Target:** `plan/SOLUTION.md`
- **Summary:**
  - Removed the CSS coin fallback so PixiJS v8 remains the sole rendering engine (per job description).
  - Added 1–10k concurrent user scalability architecture (steady/burst/degraded load profiles, jittered exponential reconnect backoff, single-flight/debounced quotes, `welcome`-authoritative gateway scaling, PixiJS object pooling & `destroy()` cleanup).
  - Updated Section 4 (Tests) to mandate deterministic tests (fake timers, scripted sockets, zero wall-clock sleeps) and single-command concise CLI runners (`--reporter=dot` / `--reporter=line`).
- **Related Logs:** `DECISIONS.md` (`D-01`, `D-02`, `D-03`), `AI_LOG.md` (`AI-01`, `AI-02`).
