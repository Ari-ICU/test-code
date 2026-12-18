# V4 engineering checks

Environment reported Apple M2 and Node v26.12.1. Backend tests run only through the isolated copy runner. Localhost permissions were used for Nest test listeners. No signed-in profile or production media was used.

| Check | Result |
| --- | --- |
| Root npm test before and after V4 core changes | Passed |
| npm --prefix backend run test:v4 | Passed universal and V4 suites |
| Unit | Passed source, ordered response, Khmer blockers, genre fixtures, scoped knowledge, directional memory, synthetic benchmark and agreement checks |
| Integration | Passed rolling backup, revision, failure injection, cancellation, restart, timeouts, usage limits and retry cap |
| Service-level end to end | Passed mocked three stages, human SRT edit, approval, timestamp-preserving export, novel chapter approval and export while the second remained open |
| Book formats | EPUB round trip, simple DOCX extraction and Markdown chapter checks passed |
| npm --prefix frontend test | Passed again after context panel additions, including escaped source and Khmer static markup |
| Both package typecheck and build scripts | Passed. Next production build in a temporary copy. Backend compiled modules loaded after enabling JS output |
| Lint | No standalone lint script. Next build checks passed. Git whitespace check passed |
| Live provider and interactive browser tests | Not run. Explicit opt-in required for live smoke tests |
| Human quality, licensed media and dubbing | Blocked by missing evaluation inputs |

One focused run took 16 ms for the existing 2,001-segment import, empty-draft QA and first prompt test. A separate 1,000-chapter, 2,000-segment synthetic TXT case took 25 ms for creation, initial snapshots, QA and a last-segment prompt. Single-run wall times exclude provider processing, populated histories, client rendering and sustained load. These are functional samples only.
