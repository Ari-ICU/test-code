# Universal Studio progress

The universal project workflow is implemented locally. The [earlier studio report](../PROGRESS-V3.md) covers existing media jobs, archives, benchmark and dubbing work. This update adds a reviewable manuscript workflow and extends the media prompts. No live provider messages were sent, no database migration ran and no original media or jobs were edited for verification.

## Changes and checks

Backend code paths below are relative to `backend/src`. Each phase passed focused checks, the backend TypeScript production build and the Next.js production build. Frontend builds used temporary source copies to leave the development cache intact.

| Phase | Main files | Observed result |
| --- | --- | --- |
| 1 | `translation/cue-validator.ts`, `projects/store.ts`, backend package scripts and isolated runner | All eight existing cue integrity tests passed. Stale and reordered writes rejected. A corrupt working snapshot was preserved and a backup recovered to a new ID. |
| 2 | `projects/intelligence.js`, `projects/knowledge.ts` | Unknown and mixed genres, approved scope precedence, revision history and isolation passed. A separate in-memory check verified a relationship change in chapter two and preceding summary retrieval. |
| 3 | `projects/rules.js`, `projects/prompts.ts`, `engine/videoPipeline.js` | Versioned rules, bounded prompts, excluded neighboring scenes and preserved review contracts. Removed series-specific examples from active translation, polish and glossary prompts. |
| 4 | `projects/workflow.ts`, `projects/evidence.js`, `workforce/workforce.service.ts`, `engine/subtitleParser.js` | Tests covered OCR disagreement, missing evidence, order, timing mutation rejection, invalid replies, Room 103 recheck and approval locks. Media streaming now waits for a validated reply before updating translations. |
| 5 | `projects/quality.ts` | Broken Khmer, Chinese residue and quantity changes flagged. Reading speed applied to timed dialogue alone. |
| 6 | `projects/books.ts`, `backend/scripts/project_epub.py` | TXT, Markdown, JSON and EPUB exercised. Two chapters, an explicit scene marker and escaped characters survived the EPUB round trip. Malformed archive rejected. |
| 7 | `projects/projects.controller.ts`, `projects/projects.service.ts`, `workforce/workforce.module.ts`, `frontend/src/app/page.tsx`, `frontend/src/app/projects/{page.tsx,Forms.tsx,studio.css}` | Controller tests exercised cancellation, late replies, restart pause, timed release generation and archive restoration. Browser check below. |
| 8 | `backend/benchmark/universal.json`, `backend/test/test_universal.ts` | 18 genre and uncertainty fixtures passed. Earlier text evidence breaks equal genre counts. Long chapter QA avoids unnecessary classification when the dictionary is empty. |

## Verification evidence

- Root `npm test` passed with loopback access for isolated integration servers. `npm --prefix backend run test:universal` passed separately. Next generated eight static pages including `/projects`.
- A disposable headless Chrome profile opened the production Next page connected to the real project controller in a temporary Nest module. A single TXT line went through import, three manual JSON responses, approval, the EPUB button check, archive and restore. The first automation attempt clicked before hydration. Waiting for the form resolved the test. The provider service was disabled. The test never touched a signed-in profile.
- Read-only checks parsed and reserialized both available Khmer SRT samples, with 313 and 309 cues. The parsed text, numeric IDs, order and time windows matched on reimport. Each began at 23,565 ms and ended at 1,233,500 ms. No dialogue from the private files was committed as a fixture.
- A synthetic 2,001-segment import, blank-draft QA and first prompt took 11–14 ms in observed runs. Three in-memory QA passes over 2,000 identical translated paragraphs without knowledge records took 2, 1 and 1 ms rounded. These exclude disk writes, UI rendering, extraction and AI inference. Large dictionaries and full-snapshot saves need separate profiling.
- The existing offline benchmark checked 110 draft examples with zero deterministic findings. No independent human references were supplied. No quality percentage or model comparison is established.

## Known limits and next verification

- Classification is a keyword-based hint. The dashboard samples the beginning and the prompt analyzes each segment. Confirm speaker, listener, emotion, relationships and source confidence manually. Real OCR and ASR conflicts, production-scale visual scenes and recognition accuracy need an authorized clip. Evidence snapshots contain the returned local timeline and conflict notes.
- Media and Projects exchange subtitle files manually. Media jobs and the original recap generator keep their existing stores. Imported tracks have independent approvals. Editable global defaults stay project-local to prevent leakage.
- Only one backend writer is supported. Whole-project transfers and rolling backups can be expensive. Archive restoration and a one-version recovery copy are available. Keep independent backups. Prior approvals remain locked when terminology changes. Review affected wording explicitly.
- The browser queue and offline GGUF adapter need live checks. No GGUF file was available in the project data folders. Verify real model output, account availability, provider challenges, long-running cancellation and memory use. Do not resubmit an uncertain request blindly.
- Check the [book import limits](UNIVERSAL-TRANSLATION-ENGINE.md), external EPUB readers, mobile rendering, full video playback and native speaker assessments. Follow the [release rehearsal](TESTING-STRATEGY.md) before production sign-off.
