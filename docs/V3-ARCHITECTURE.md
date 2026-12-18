# Architecture

## Existing services

The media pipeline retains the NestJS TranslationModule, browser worker pool, WorkforceModule, WebSocket progress, series library, checkpoints and final media gates. Next.js forwards authenticated API calls to the same server. The new project controller and service live in WorkforceModule to reuse its verified browser selection and serial review queue. They have no remote API client.

## Text and subtitle path

Under `backend/src/projects`, `books.ts` reads manuscripts and calls the existing subtitle parser for timed inputs. `workflow.ts` constructs immutable ordered segments and validates every response before applying changes. `intelligence.js` and `rules.js` are shared with the JavaScript media engine. `knowledge.ts` and `prompts.ts` build contextual batches. `quality.ts` applies language and timed checks. Final downloads are assembled on the server. The browser never supplies replacement segment arrays.

The original media jobs keep their own series library and release process. The two paths share principles, classification, browser services, Khmer helpers and subtitle serialization. Project-specific settings and memory stay in the new store. Importing an SRT creates a separate project with independent approvals. The two editors do not synchronize automatically.

## Storage and recovery

`backend/data/projects/project_<uuid>.json` contains schema 1, a SHA-256 digest and one complete working snapshot. One previous version is kept as `.bak.json`. Synchronous revision checks serialize writes in a single Node process. The store copies the previously validated snapshot, flushes a private temporary file and renames it. The two writes are individually atomic. There is no cross-file or multi-process transaction. Checksums detect accidental damage. Anyone with local file write access can rewrite them.

Use **Archive** to hide a project from editing and **Restore** to resume it. **Recover a copy** clones the last valid rolling backup with a new project ID. Existing files remain untouched. A copy can be one revision behind. On damage to both versions, stop the backend, retain both files, and recover from an independent private backup. Keep original media, manuscripts, job and series folders separately backed up.

No database migration runs. The [plan](V3-IMPLEMENTATION-PLAN.md) records the SQLite WAL decision and rollback. Only run one backend against a data folder. Projects are local plaintext. Keep the data directory private and out of Git.
