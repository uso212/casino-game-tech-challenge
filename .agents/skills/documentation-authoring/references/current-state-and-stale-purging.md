# Current-State Fidelity & Stale Information Purging

## Current-State Rule

> [!IMPORTANT]
> The documentation must strictly reflect the **current, live state** of the system, gameplay, game, codebase, and assets.

- **No Future Speculation:** Do not document speculative features, prospective designs, or unbuilt requirements in authoritative docs unless explicitly marked as a separate roadmap item.
- **No Historical Residue in Main Docs:** Do not explain past implementations in the main documentation (e.g., avoid "Previously, the system used X, but now it uses Y"). Document only that the system uses Y.
- **Source of Truth Alignment:** Code, prefabs, and verified behavior always win over documentation. If code and docs disagree, update the documentation to match the code.

---

## The Stale Information Purge

When updating a document, you must actively audit and prune surrounding text:

### What Qualifies as Stale Information?
1. **Renamed or Deleted Symbols:** Obsolete class names, deprecated methods, moved namespaces, deleted interfaces, or changed parameter lists.
2. **Obsolete Assets / Paths:** References to deleted prefabs, retired scenes, re-structured folder trees, or migrated packages.
3. **Outdated Instructions:** Setup steps, command lines, or prerequisites that are no longer valid.
4. **Contradictory Statements:** Passages in adjacent sections that conflict with newly updated mechanisms.
5. **Dangling Architecture Descriptions:** Descriptions of components, singletons, or event buses that have been factored out.

### Audit Checklist During an Edit
1. **Upstream/Downstream Search:** Search the document for the symbol, concept, or system being modified.
2. **Purge, Don't Patch:** If an entire subsection described an obsolete mechanic, delete the subsection entirely rather than adding disclaimers.
3. **Verify Every Code Snippet:** Ensure all Markdown code examples compile against current signatures and reflect current conventions.
