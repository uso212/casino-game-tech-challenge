# Revision: Remove Unity & Legacy Project References

- **Target:** `.agents/skills/orchestration/SKILL.md`, `.agents/skills/orchestration/references/web-verification-flow.md` (replaced `unity-verification-flow.md`), `.agents/skills/orchestration/references/cross-computer-orchestration.md`, `.agents/skills/orchestration/references/run-governance.md`, `.agents/skills/orchestration/references/delivery-and-records.md`
- **Summary:**
  - Replaced `unity-verification-flow.md` with `web-verification-flow.md` for Vite + TypeScript + PixiJS Tier 0/1/2 verification (`npm run build`, Vitest, Playwright against `vite preview`).
  - Replaced Unity/Steam/Blender/C# routing and verification rules with `orchestrator_config.json` routes (`ts_core`, `pixi_ui`, `pixi_audio`, `pixi_animation`, `pixi_optimization`, `ts_test`, `docs`, `coordination_tooling`) and mobile/desktop web targets.
  - Removed the Unity Editor memory section and Unity open-project lock / Editor overlay rules.
