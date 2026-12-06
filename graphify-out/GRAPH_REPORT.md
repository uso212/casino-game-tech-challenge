# Graph Report - casino-game-tech-challenge  (2026-12-05)

## Corpus Check
- 78 files · ~57,027 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 2 file(s) not represented in the graph (top: (none) 2)

## Summary
- 865 nodes · 1925 edges · 55 communities (39 shown, 16 thin omitted)
- Extraction: 98% EXTRACTED · 2% INFERRED · 0% AMBIGUOUS · INFERRED: 34 edges (avg confidence: 0.87)
- Token cost: 0 input · 0 output

## Graph Freshness
- Built from commit: `9c13cee3`
- Run `git rev-parse HEAD` and compare to check if the graph is stale.
- Run `graphify update .` after code changes (no API cost).

## Community Hubs (Navigation)
- Path
- orca_store.py
- package.json
- main.ts
- orca_dispatch.py
- orca_worker_runner.py
- json
- Orca Multi-Agent Orchestration Protocol
- orca_common.py
- Orca Multi-Agent Orchestrator Hook
- documentation-authoring/SKILL.md
- orca_liveness.py
- properties
- orca_budget.py
- deliver_prompt
- orca_scheduler.py
- orca_json
- compilerOptions
- wait_agent_turn
- <Task Name> — Final Report
- Operational Workflow
- Casino Coin-Flip Client: Final Solution Plan
- Run Governance (Lessons from the Custom Levels Run)
- .oxlintrc.json
- dependencies
- Web Playable Tests (Vitest + Playwright)
- scene.ts
- _terminal_tail
- scripts
- Repository Guidelines
- Skill Authoring
- Unity verification flow (Mode 2)
- challenge-log
- PixiJS & TypeScript Architecture
- PixiJS & Vite Web Optimization
- PixiJS Audio (`@pixi/sound`)
- PixiJS v8 UI & Responsive Layout
- TypeScript Conventions
- .oxfmtrc.json
- @playwright/test
- Delivery and records (runtime internals)
- PixiJS + GSAP Animation & Skip Control
- revision_coven_loop_run_findings.md
- orca_cleanup.sh script
- orca_dispatch.sh script
- orca_frontier_intake.sh script
- orca_rebind.sh script
- orca_reviewer_gate.sh script
- README.md

## God Nodes (most connected - your core abstractions)
1. `load_json()` - 33 edges
2. `write_json()` - 32 edges
3. `main()` - 27 edges
4. `validate_id()` - 23 edges
5. `invoke_model_cli()` - 23 edges
6. `main()` - 22 edges
7. `_invoke_worker_with_fallback()` - 22 edges
8. `_run_batch()` - 20 edges
9. `wait_agent_turn()` - 19 edges
10. `save_status()` - 18 edges

## Surprising Connections (you probably didn't know these)
- `Usage budget` --references--> `select_cost_route()`  [INFERRED]
  .orca/docs/ORCHESTRATION_GUIDE.md → .orca/scripts/orca_typesafe_router.py
- `6. Script & command reference` --references--> `gates()`  [INFERRED]
  .orca/docs/ORCHESTRATION_GUIDE.md → .orca/scripts/orca_store.py
- `6. Script & command reference` --references--> `ask()`  [INFERRED]
  .orca/docs/ORCHESTRATION_GUIDE.md → .orca/scripts/orca_store.py
- `6. Script & command reference` --references--> `terminals()`  [INFERRED]
  .orca/docs/ORCHESTRATION_GUIDE.md → .orca/scripts/orca_store.py
- `main()` --uses--> `OrcaTabError`  [INFERRED]
  .orca/scripts/orca_frontier_intake.py → .orca/scripts/orca_common.py

## Import Cycles
- None detected.

## Communities (55 total, 16 thin omitted)

### Community 0 - "Path"
Cohesion: 0.07
Nodes (55): _child_ids(), _close_tabs(), _delete_prompts(), _kill_all(), main(), _prompt_paths(), _remove_legacy_worktree(), close_recorded_terminals() (+47 more)

### Community 1 - "orca_store.py"
Cohesion: 0.08
Nodes (46): 6. Script & command reference, resolution(), liveness_config(), _atomic_write(), cmd_ask(), cmd_done(), cmd_heartbeat(), main() (+38 more)

### Community 2 - "package.json"
Cohesion: 0.13
Nodes (15): devDependencies, oxfmt@^0.75.0, oxlint@^1.90.0, typescript@~7.0.2, vite@^8.3.5, vitest@^5.1.2, name, private (+7 more)

### Community 3 - "main.ts"
Cohesion: 0.36
Nodes (6): pixi.js, assets, app, gameReady(), initPlatform(), setLoadingProgress()

### Community 4 - "orca_dispatch.py"
Cohesion: 0.06
Nodes (38): check_typesafe_sdk(), domain_for_role(), get_api_key(), implementation_worker_keys(), is_blender_role(), prompt_digest(), reason_label(), review_choice_criteria() (+30 more)

### Community 5 - "orca_worker_runner.py"
Cohesion: 0.07
Nodes (36): model_family(), changes_since(), checkout_snapshot(), command_argv(), _extract_model_and_effort(), _model_encodes_effort(), next_provider_fallback(), _normalize_provider() (+28 more)

### Community 6 - "json"
Cohesion: 0.07
Nodes (34): _codex_catalog(), collect_snapshot(), configured_models(), evaluate_updates(), fetch_agy_models(), fetch_claude_version(), fetch_codex_catalog(), fetch_codex_models() (+26 more)

### Community 7 - "Orca Multi-Agent Orchestration Protocol"
Cohesion: 0.05
Nodes (39): 1. Host & Pairing Discovery, 2. Remote Targeting Rules (`--on` vs `--environment` vs `--host`), 3. Coordinator-Worker Run & Task DAG Loop, 4. Automated Cross-Computer Handoffs, 5. Inspection, Follow-Ups, Recovery & Cleanup, 6. Worker hand-off (successor session), 7. Worker agent and model: Jev first, 8. Provider Fallback on Usage Limits (Workers Only) (+31 more)

### Community 8 - "orca_common.py"
Cohesion: 0.09
Nodes (18): agent_shell_command(), _argv_length(), build_cli_argv(), visit(), collect_implementation_changes(), completion_footer(), _content_state(), _extract_reset_time() (+10 more)

### Community 9 - "Orca Multi-Agent Orchestrator Hook"
Cohesion: 0.07
Nodes (27): 10. Mailbox, questions and decisions, 11. Liveness, 12. Tab reuse and accounting, 13. Parity with Orca native orchestration, 1. System topology, 2. Prerequisites, 3. Installation & quickstart, 4. How to run a task (+19 more)

### Community 10 - "documentation-authoring/SKILL.md"
Cohesion: 0.08
Nodes (21): Audit Checklist During an Edit, Current-State Fidelity & Stale Information Purging, Current-State Rule, The Stale Information Purge, What Qualifies as Stale Information?, Modular Sub-Files (Max Depth = 1), Sub-File Design Principles, The Depth-1 Architecture Rule (+13 more)

### Community 11 - "orca_liveness.py"
Cohesion: 0.12
Nodes (11): _agent_actively_working(), detect_usage_limit(), _is_non_runtime_line(), _is_quoted_span(), _tail_excerpt(), terminal_closed(), sample(), task_verdict() (+3 more)

### Community 12 - "properties"
Cohesion: 0.09
Nodes (22): minLength, type, items, type, type, type, properties, attempt_id (+14 more)

### Community 13 - "orca_budget.py"
Cohesion: 0.27
Nodes (11): _clean_percent(), cmd_auto_reset(), cmd_refresh(), cmd_set(), cmd_show(), cmd_use_reset(), _load_config(), main() (+3 more)

### Community 14 - "deliver_prompt"
Cohesion: 0.13
Nodes (10): can_observe(), deliver_prompt(), DeliveryRecord, _find_key(), observe_turn_start(), open_native_agent(), _receipt(), _send_text() (+2 more)

### Community 15 - "orca_scheduler.py"
Cohesion: 0.14
Nodes (7): Batch, _glob_regex(), _norm(), owns_overlap(), _static_prefix(), validate_dag(), visit()

### Community 16 - "orca_json"
Cohesion: 0.19
Nodes (10): create_agent_tab(), main_project_worktree_id(), orca_json(), OrcaTabError, current_dispatch(), _find_dispatch_id(), main(), rebind() (+2 more)

### Community 17 - "compilerOptions"
Cohesion: 0.11
Nodes (18): compilerOptions, allowImportingTsExtensions, isolatedModules, lib, module, moduleDetection, moduleResolution, noEmit (+10 more)

### Community 18 - "wait_agent_turn"
Cohesion: 0.16
Nodes (13): close_terminal(), completion_receipt_path(), _invoke_native(), _mailbox_call(), _outcome(), read_completion_receipt(), wait_agent_turn(), escalate_suspected() (+5 more)

### Community 19 - "<Task Name> — Final Report"
Cohesion: 0.12
Nodes (15): 1. Summary, 2. Requirements Checklist, 3. Gaps Found & Fixed, 4. Autonomous Decisions, 5. What Went Wrong, 6. Self-Improvement: Skill, Script, Token & Performance Updates, 7. Verification & Evidence, <Task Name> — Final Report (+7 more)

### Community 20 - "Operational Workflow"
Cohesion: 0.15
Nodes (12): 1. Extract Intent, 2. Query the Graph, 2a. Shape the Query (cheap and precise), 3. Context Ingestion over Grep, 4. Permitted Grep Fallbacks, 5. Keep Graph in Sync, After pulling changes from another computer, Graphify Intent Routing (+4 more)

### Community 21 - "Casino Coin-Flip Client: Final Solution Plan"
Cohesion: 0.15
Nodes (11): Coordinator positions changed by challenge, Orchestration log, Worker challenges accepted / rejected, 1. Settled decisions (all three agree after Round 2), 2. Milestones (12 h cap, 30 min buffer), 3. Deliverable plan, 4. Tests, 5. Real-money / DevTools answers (for DECISIONS) (+3 more)

### Community 22 - "Run Governance (Lessons from the Custom Levels Run)"
Cohesion: 0.17
Nodes (11): Acceptance safety, Follow-ups to a finished worker, Guarded headless recovery, Liveness after installer updates, Ownership & ledger, Placement & planning, Quota-aware routing, Role separation (+3 more)

### Community 23 - ".oxlintrc.json"
Cohesion: 0.17
Nodes (11): categories, correctness, env, browser, es2024, ignorePatterns, plugins, rules (+3 more)

### Community 24 - "dependencies"
Cohesion: 0.17
Nodes (12): dependencies, @esotericsoftware/spine-pixi-v8@~4.3.13, gsap@^3.15.0, @pixi/3d@^0.1.0, @pixi/devtools@^2.0.1, pixi.js@^8.23.0, @pixi/sound@^6.0.2, @esotericsoftware/spine-pixi-v8 (+4 more)

### Community 25 - "Web Playable Tests (Vitest + Playwright)"
Cohesion: 0.18
Nodes (9): Applies When, Reporting, Tiers, Verification Gate (Web Playable), Commands, Core Rules, Playwright Playable Checklist, Verification Gate (+1 more)

### Community 26 - "scene.ts"
Cohesion: 0.24
Nodes (7): pixi-filters@^6.1.5, @pixi/ui@^2.4.1, pixi-filters, @pixi/ui, createSpinningCube(), createScene(), jump()

### Community 27 - "_terminal_tail"
Cohesion: 0.25
Nodes (6): _agent_exit_code(), _consent_dialog_visible(), read_terminal_transcript(), _tab_reusable(), _terminal_tail(), wait_agent_tab()

### Community 28 - "scripts"
Cohesion: 0.22
Nodes (9): scripts, build, dev, format, lint, preview, start, test (+1 more)

### Community 29 - "Repository Guidelines"
Cohesion: 0.25
Nodes (7): Build, Test, and Development Commands, Coding Style & Naming Conventions, Commit & Pull Request Guidelines, Project Structure & Module Organization, Repository Guidelines, Security & Generated Files, Testing Guidelines

### Community 30 - "Skill Authoring"
Cohesion: 0.25
Nodes (7): 1. Trigger & Context Hygiene, 2. Game-Agnostic Portability, 3. Cross-Tool & Multi-Machine Portability, 4. Package `Skills~/` Sync, 5. Verification Checklist, Scope Boundary (No Conflict with `documentation-authoring`), Skill Authoring

### Community 31 - "Unity verification flow (Mode 2)"
Cohesion: 0.33
Nodes (5): Batched Integration ("Merge Train"), Contract and start, Roles, Tiered Verification & Editor Affinity, Unity verification flow (Mode 2)

### Community 32 - "challenge-log"
Cohesion: 0.50
Nodes (3): challenge-log, Files, Procedure

### Community 33 - "PixiJS & TypeScript Architecture"
Cohesion: 0.50
Nodes (3): 1. Layered Module Graph (Acyclic DAG), 2. Authoritative Boundary & Patterns, PixiJS & TypeScript Architecture

### Community 34 - "PixiJS & Vite Web Optimization"
Cohesion: 0.50
Nodes (3): 1. Bundle & First-Load Strategy, 2. Textures, Shaders & Memory, PixiJS & Vite Web Optimization

### Community 35 - "PixiJS Audio (`@pixi/sound`)"
Cohesion: 0.50
Nodes (3): Mobile Browser Constraints, PixiJS Audio (`@pixi/sound`), Playback & Assets

### Community 36 - "PixiJS v8 UI & Responsive Layout"
Cohesion: 0.50
Nodes (3): Layout & Responsiveness, Performance & Hit-Testing, PixiJS v8 UI & Responsive Layout

### Community 37 - "TypeScript Conventions"
Cohesion: 0.50
Nodes (3): Coding Standards, Documentation, TypeScript Conventions

### Community 38 - ".oxfmtrc.json"
Cohesion: 0.50
Nodes (3): printWidth, $schema, sortImports

## Knowledge Gaps
- **16 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `Orca Multi-Agent Orchestrator Hook` connect `Orca Multi-Agent Orchestrator Hook` to `orca_store.py`?**
  _High betweenness centrality (0.031) - this node is a cross-community bridge._
- **Should `Path` be split into smaller, more focused modules?**
  _Cohesion score 0.06504702194357367 - nodes in this community are weakly interconnected._
- **Why does `6. Script & command reference` connect `orca_store.py` to `Orca Multi-Agent Orchestrator Hook`?**
  _High betweenness centrality (0.029) - this node is a cross-community bridge._
- **Should `orca_store.py` be split into smaller, more focused modules?**
  _Cohesion score 0.07878787878787878 - nodes in this community are weakly interconnected._
- **Why does `terminals()` connect `orca_store.py` to `Path`, `orca_liveness.py`, `orca_dispatch.py`?**
  _High betweenness centrality (0.013) - this node is a cross-community bridge._
- **Should `package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.13450292397660818 - nodes in this community are weakly interconnected._
- **Should `orca_dispatch.py` be split into smaller, more focused modules?**
  _Cohesion score 0.0625 - nodes in this community are weakly interconnected._