# Graph Report - casino-game-tech-challenge  (2026-12-04)

## Corpus Check
- 45 files · ~11,204 words
- Verdict: corpus is large enough that graph structure adds value.
- Unclassified: 1 file(s) not represented in the graph (top: (none) 1)

## Summary
- 266 nodes · 271 edges · 28 communities (25 shown, 3 thin omitted)
- Extraction: 100% EXTRACTED · 0% INFERRED · 0% AMBIGUOUS · INFERRED: 1 edges (avg confidence: 0.85)
- Token cost: 0 input · 0 output

## Community Hubs (Navigation)
- .agents/skills/documentation-authoring/SKILL.md
- .claude/skills/documentation-authoring/SKILL.md
- casino-game-tech-challenge/package.json
- main.ts
- compilerOptions
- <Task Name> — Final Report
- <Task Name> — Final Report
- Operational Workflow
- Operational Workflow
- .oxlintrc.json
- Skill Authoring
- Skill Authoring
- scripts
- PixiJS & TypeScript Architecture
- PixiJS & Vite Web Optimization
- PixiJS Audio (`@pixi/sound`)
- PixiJS v8 UI & Responsive Layout
- TypeScript Conventions
- PixiJS & TypeScript Architecture
- PixiJS & Vite Web Optimization
- PixiJS Audio (`@pixi/sound`)
- PixiJS v8 UI & Responsive Layout
- TypeScript Conventions
- .oxfmtrc.json
- @pixi/devtools
- PixiJS + GSAP Animation & Skip Control
- PixiJS + GSAP Animation & Skip Control

## God Nodes (most connected - your core abstractions)
1. `compilerOptions` - 17 edges
2. `<Task Name> — Final Report` - 8 edges
3. `<Task Name> — Final Report` - 8 edges
4. `scripts` - 7 edges
5. `Operational Workflow` - 7 edges
6. `Skill Authoring` - 7 edges
7. `Operational Workflow` - 7 edges
8. `Skill Authoring` - 7 edges
9. `pixi.js` - 6 edges
10. `createScene()` - 5 edges

## Surprising Connections (you probably didn't know these)
- `createScene()` --calls--> `createSpinningCube()`  [EXTRACTED]
  casino-game-tech-challenge/src/scene.ts → casino-game-tech-challenge/src/cube.ts

## Import Cycles
- None detected.

## Communities (28 total, 3 thin omitted)

### Community 0 - ".agents/skills/documentation-authoring/SKILL.md"
Cohesion: 0.08
Nodes (21): Audit Checklist During an Edit, Current-State Fidelity & Stale Information Purging, Current-State Rule, The Stale Information Purge, What Qualifies as Stale Information?, Modular Sub-Files (Max Depth = 1), Sub-File Design Principles, The Depth-1 Architecture Rule (+13 more)

### Community 1 - ".claude/skills/documentation-authoring/SKILL.md"
Cohesion: 0.08
Nodes (21): Audit Checklist During an Edit, Current-State Fidelity & Stale Information Purging, Current-State Rule, The Stale Information Purge, What Qualifies as Stale Information?, Modular Sub-Files (Max Depth = 1), Sub-File Design Principles, The Depth-1 Architecture Rule (+13 more)

### Community 2 - "casino-game-tech-challenge/package.json"
Cohesion: 0.11
Nodes (23): dependencies, @esotericsoftware/spine-pixi-v8@~4.3.13, gsap@^3.15.0, pixi-filters@^6.1.5, pixi.js@^8.23.0, @pixi/ui@^2.4.1, devDependencies, oxfmt@^0.75.0 (+15 more)

### Community 3 - "main.ts"
Cohesion: 0.17
Nodes (13): @pixi/3d@^0.1.0, @pixi/sound@^6.0.2, assets, createSpinningCube(), app, gameReady(), initPlatform(), setLoadingProgress() (+5 more)

### Community 4 - "compilerOptions"
Cohesion: 0.11
Nodes (18): compilerOptions, allowImportingTsExtensions, isolatedModules, lib, module, moduleDetection, moduleResolution, noEmit (+10 more)

### Community 5 - "<Task Name> — Final Report"
Cohesion: 0.12
Nodes (15): 1. Summary, 2. Requirements Checklist, 3. Gaps Found & Fixed, 4. Autonomous Decisions, 5. What Went Wrong, 6. Self-Improvement: Skill, Script, Token & Performance Updates, 7. Verification & Evidence, <Task Name> — Final Report (+7 more)

### Community 6 - "<Task Name> — Final Report"
Cohesion: 0.12
Nodes (15): 1. Summary, 2. Requirements Checklist, 3. Gaps Found & Fixed, 4. Autonomous Decisions, 5. What Went Wrong, 6. Self-Improvement: Skill, Script, Token & Performance Updates, 7. Verification & Evidence, <Task Name> — Final Report (+7 more)

### Community 7 - "Operational Workflow"
Cohesion: 0.15
Nodes (12): 1. Extract Intent, 2. Query the Graph, 2a. Shape the Query (cheap and precise), 3. Context Ingestion over Grep, 4. Permitted Grep Fallbacks, 5. Keep Graph in Sync, After pulling changes from another computer, Graphify Intent Routing (+4 more)

### Community 8 - "Operational Workflow"
Cohesion: 0.15
Nodes (12): 1. Extract Intent, 2. Query the Graph, 2a. Shape the Query (cheap and precise), 3. Context Ingestion over Grep, 4. Permitted Grep Fallbacks, 5. Keep Graph in Sync, After pulling changes from another computer, Graphify Intent Routing (+4 more)

### Community 9 - ".oxlintrc.json"
Cohesion: 0.17
Nodes (11): categories, correctness, env, browser, es2024, ignorePatterns, plugins, rules (+3 more)

### Community 10 - "Skill Authoring"
Cohesion: 0.25
Nodes (7): 1. Trigger & Context Hygiene, 2. Game-Agnostic Portability, 3. Cross-Tool & Multi-Machine Portability, 4. Package `Skills~/` Sync, 5. Verification Checklist, Scope Boundary (No Conflict with `documentation-authoring`), Skill Authoring

### Community 11 - "Skill Authoring"
Cohesion: 0.25
Nodes (7): 1. Trigger & Context Hygiene, 2. Game-Agnostic Portability, 3. Cross-Tool & Multi-Machine Portability, 4. Package `Skills~/` Sync, 5. Verification Checklist, Scope Boundary (No Conflict with `documentation-authoring`), Skill Authoring

### Community 12 - "scripts"
Cohesion: 0.29
Nodes (7): scripts, build, dev, format, lint, preview, start

### Community 13 - "PixiJS & TypeScript Architecture"
Cohesion: 0.50
Nodes (3): 1. Layered Module Graph (Acyclic DAG), 2. Authoritative Boundary & Patterns, PixiJS & TypeScript Architecture

### Community 14 - "PixiJS & Vite Web Optimization"
Cohesion: 0.50
Nodes (3): 1. Bundle & First-Load Strategy, 2. Textures, Shaders & Memory, PixiJS & Vite Web Optimization

### Community 15 - "PixiJS Audio (`@pixi/sound`)"
Cohesion: 0.50
Nodes (3): Mobile Browser Constraints, PixiJS Audio (`@pixi/sound`), Playback & Assets

### Community 16 - "PixiJS v8 UI & Responsive Layout"
Cohesion: 0.50
Nodes (3): Layout & Responsiveness, Performance & Hit-Testing, PixiJS v8 UI & Responsive Layout

### Community 17 - "TypeScript Conventions"
Cohesion: 0.50
Nodes (3): Coding Standards, Documentation, TypeScript Conventions

### Community 18 - "PixiJS & TypeScript Architecture"
Cohesion: 0.50
Nodes (3): 1. Layered Module Graph (Acyclic DAG), 2. Authoritative Boundary & Patterns, PixiJS & TypeScript Architecture

### Community 19 - "PixiJS & Vite Web Optimization"
Cohesion: 0.50
Nodes (3): 1. Bundle & First-Load Strategy, 2. Textures, Shaders & Memory, PixiJS & Vite Web Optimization

### Community 20 - "PixiJS Audio (`@pixi/sound`)"
Cohesion: 0.50
Nodes (3): Mobile Browser Constraints, PixiJS Audio (`@pixi/sound`), Playback & Assets

### Community 21 - "PixiJS v8 UI & Responsive Layout"
Cohesion: 0.50
Nodes (3): Layout & Responsiveness, Performance & Hit-Testing, PixiJS v8 UI & Responsive Layout

### Community 22 - "TypeScript Conventions"
Cohesion: 0.50
Nodes (3): Coding Standards, Documentation, TypeScript Conventions

### Community 23 - ".oxfmtrc.json"
Cohesion: 0.50
Nodes (3): printWidth, $schema, sortImports

### Community 24 - "@pixi/devtools"
Cohesion: 0.67
Nodes (3): dependencies, @pixi/devtools@^2.0.1, @pixi/devtools

## Knowledge Gaps
- **3 thin communities (<3 nodes) omitted from report** — run `graphify query` to explore isolated nodes.

## Suggested Questions
_Questions this graph is uniquely positioned to answer:_

- **Why does `scripts` connect `scripts` to `casino-game-tech-challenge/package.json`?**
  _High betweenness centrality (0.009) - this node is a cross-community bridge._
- **Should `.agents/skills/documentation-authoring/SKILL.md` be split into smaller, more focused modules?**
  _Cohesion score 0.07692307692307693 - nodes in this community are weakly interconnected._
- **Why does `pixi.js` connect `main.ts` to `casino-game-tech-challenge/package.json`?**
  _High betweenness centrality (0.006) - this node is a cross-community bridge._
- **Should `.claude/skills/documentation-authoring/SKILL.md` be split into smaller, more focused modules?**
  _Cohesion score 0.07692307692307693 - nodes in this community are weakly interconnected._
- **Why does `@pixi/devtools` connect `@pixi/devtools` to `main.ts`?**
  _High betweenness centrality (0.004) - this node is a cross-community bridge._
- **Should `casino-game-tech-challenge/package.json` be split into smaller, more focused modules?**
  _Cohesion score 0.10666666666666667 - nodes in this community are weakly interconnected._
- **Should `compilerOptions` be split into smaller, more focused modules?**
  _Cohesion score 0.10526315789473684 - nodes in this community are weakly interconnected._