# Modular Sub-Files (Max Depth = 1)

## Token Efficiency via Modular Documents

> [!IMPORTANT]
> To avoid loading oversized files into LLM context windows, partition complex documentation into focused sub-files **up to 1 level in depth**. Only the specific sub-file needed for a task should be loaded.

Large, monolithic markdown files force agents to consume thousands of unnecessary tokens for small, targeted lookups. Dividing documentation by specific functionality keeps context lean and responsive.

---

## The Depth-1 Architecture Rule

- **Root Document (Depth 0):**
  - Serves as the high-level map, architectural overview, and index.
  - Contains core rules, public contracts, and navigation links.
  - Keeps prose minimal and delegates detailed domain instructions to sub-files.
- **Sub-Files (Depth 1):**
  - Located in a single flat subdirectory directly under the root document (e.g., `references/`, `subsystems/`, `topics/`, `guides/`).
  - Example:
    ```text
    MySystem/
    ├── README.md                          <- Depth 0 (Root index & core contracts)
    └── references/                        <- Depth 1 folder
        ├── combat-calculations.md         <- Specific functionality A
        ├── animation-event-binding.md     <- Specific functionality B
        └── navmesh-sync.md                <- Specific functionality C
    ```
- **Strictly No Depth > 1:**
  - Never nest sub-files inside sub-folders (e.g., `references/combat/advanced/combos.md` is forbidden).
  - All sub-files must live directly inside the depth-1 folder. If a topic requires further sub-division, reorganize into sibling depth-1 files.

---

## Sub-File Design Principles

1. **Single Specific Functionality:** Each sub-file should address one self-contained topic, subsystem, or workflow.
2. **Action-Oriented & Concise:** Target ~50–200 lines per sub-file. Avoid narrative padding.
3. **Explicit Linking in Root Document:** The root document must link to every depth-1 sub-file with a clear 1-line description of when to read it.
4. **Targeted Reading:** When an agent works on a task, it must read only the sub-file relevant to that task rather than loading the root and all references.
