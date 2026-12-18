# Universal Studio implementation plan

## Audit and design

The NestJS translation module owns extraction, job checkpoints, series records and media export. Workforce owns browser selection, verification and review. The Next.js Studio already edits timed cues, manages a series and restores archives. Keep these paths and the existing recap generator. A recap loses paragraphs and cannot serve as the source for a book translation. The legacy style guides include story-specific assumptions. ID set validation alone permits reordering. Existing QA treats line length as significant even when prose has no timing.

Use an additive project format for ordered text, reusing the parser, atomic writes, Khmer utilities, providers and media workspace. Preserve the original evidence. A failed provider call must leave a recoverable draft and require an explicit retry. Use approval as a separate operation. Keep project terms private by default. Evaluate each phase with isolated tests and both production builds. Track results and outstanding verification in PROGRESS-V3.md.

| Phase | Change | Check |
| --- | --- | --- |
| 1 | Guard cue order and versioned checkpoints | Reject stale edits, corrupt state and unsafe paths. Recover a copy. |
| 2 | Detect evidence and rank scoped knowledge | Check unrelated stories, changing roles and uncertain signals. |
| 3 | Compose versioned profiles and prompts | Check relevance, boundaries and source fidelity. |
| 4 | Import timed evidence and run review stages | Reject changed IDs, locks, stale results and unreviewed edits. |
| 5 | Separate Khmer language checks from timed checks | Test Unicode, quantities and unchecked meaning. |
| 6 | Add structured manuscript import and export | Round-trip chapters, escaped text and scene breaks. |
| 7 | Connect NestJS and a responsive Next.js editor | Exercise API lifecycle, recovery and release gates. |
| 8 | Measure diverse fixtures and regressions | Run the complete suite and report gaps. |

SQLite WAL would help multiple writers and indexed lookup. Existing jobs use file checkpoints and this deployment runs one local backend. Keep atomic snapshots with optimistic revisions for now. Revisit at multi-process deployment or when measured whole-book costs require indexed storage. No schema conversion or database migration. Rollback consists of stopping the server, keeping private data and running the previous code with the original job store.
