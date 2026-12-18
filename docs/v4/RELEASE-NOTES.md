# V4 implementation report

**Release decision — blocked pending independent evaluation and live verification.** Use the isolated checks for engineering review.

| Scope | Status | Evidence |
| --- | --- | --- |
| NestJS, Next.js, three browser rooms | VERIFIED | Builds and mocked routing. No new provider API. |
| Project identity, source, approvals, recovery | VERIFIED | Isolated stale writes, locks, mutated source, failed rename, restart and backup copy |
| Prompt 4.0 and validation | VERIFIED | Batch correlation, whole-response checks and bounded previews in Projects |
| Genre, character context, glossary and memory | PARTIAL | Heuristic hints, scoped human overrides, directed matches and approval snapshots |
| Retry and pause handling | VERIFIED | Simulated usage limit, timeout, invalid responses and restart |
| Live provider behavior | BLOCKED | Explicit enablement required |
| Novel and subtitle workflow | VERIFIED | Mocked service workflows and real serializer checks |
| Project comparison, diagnostics and benchmark UI | IMPLEMENTED | Production build and selected rendering tests |
| Benchmark ingestion and scoring | VERIFIED | Synthetic isolation, split leakage checks and scoring tests |
| Human quality evaluation | BLOCKED | No authorized verified reference set |
| Audio, visual context and dubbing | PARTIAL | Evidence counts and inherited speaker and emotion metadata |
| Scaling and operations | PARTIAL | Small synthetic benchmarks and per-process limits |
| Streaming project storage and calibrated scene understanding | NOT_IMPLEMENTED | See limitations |

## Change inventory

Added backend/benchmark/import-v4.ts, backend/src/projects/{attempts,benchmark}.ts, backend/test/test_v4.ts, frontend/src/app/projects/{Benchmark,Context}.tsx, frontend/test/test_projects.tsx and the 15 documents in docs/v4.

Updated README.md, backend/package.json, backend/tsconfig.json, backend/scripts/project_epub.py, backend/test/isolated-suite.js, backend/src/main.ts, backend/src/localization/library.ts, backend/src/translation/translation.service.ts, backend/src/workforce/workforce.service.ts, backend/src/projects/{books,knowledge,projects.controller,projects.service,prompts,quality,store,workflow}.ts, backend/src/projects/{evidence,intelligence,rules}.js, frontend/src/app/projects/{Forms,page}.tsx and frontend/test/run_tests.js.

No relational database change. Existing schema 1 project files upgrade additively on write. Browser submissions require versioned replies. Legacy manual and media paths remain available. The backend now emits JavaScript helpers during compilation and binds to 127.0.0.1 by default. Review STUDIO_BIND_HOST if a deployment depends on another interface.

## Next priorities

1. Secure the authorized story-disjoint evaluation set, collect blind baseline and stage ratings and adjudicate critical errors.
2. Verify model selection, cancellation and recovery in explicitly enabled disposable browser sessions. Check Khmer editing on target devices.
3. Profile large approved projects, then prioritize storage and retrieval changes based on measured bottlenecks. Validate media alignment and dubbing with authorized material.
