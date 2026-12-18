# Donghua Studio V2 implementation checkpoint

The existing NestJS, Next.js, Chrome CDP and media pipeline remain in place. Room 101 uses Gemini Web, Room 102 uses the Gemini Pro review workflow and Room 103 uses ChatGPT Web. This checkpoint adds no model API, API key, profile migration or provider challenge workaround. See [the operator walkthrough](README.md#localizing-an-episode-in-studio-v2).

## Data safety and baseline

I ran the original project tests before isolating them. The original security suite called `TranslationService.clearJobs()` against the shared runtime paths. That implementation cleared `data/uploads`, `data/tts_cache`, `backend/data/jobs`, `data/jobs` and temporary output files. I had no before-run inventory. The upload and backend job directories were empty when inspected afterwards. Existing SRT exports were visible. I cannot verify whether earlier uploads, job state or cache files were lost. No local Time Machine snapshot was listed. If files are missing, compare with a pre-run backup and recover into a separate location before merging any data.

The new clear action archives jobs without deleting runtime directories. Archived jobs have no in-app restore yet. The backend npm test entry points copy code and fixtures into a unique temporary workspace and clean up that copy. Use the npm scripts. Invoking legacy integration test files directly bypasses this isolation.

## Implemented by phase and changed files

1. **Jobs and recovery** — `backend/src/jobs/checkpoints.ts`, `translation/translation.service.ts` and `translation/translation.controller.ts` persist jobs, cues, versions, phases and artifact references. Each job gets its own ID, media folder, outputs and cancellation signal. Interrupted translations reopen paused. Resume checks file metadata and skips verified batches. Interrupted optional polishing retains the prior draft.
2. **Browser and workforce** — `backend/src/engine/{geminiBrowser,chatgptBrowser,videoPipeline}.js` and `backend/src/workforce/workforce.{service,controller,types}.ts` handle queued cancellation, submission-aware retry decisions, review serialization, partial review recovery and atomic workforce files. Sign-in, verification and usage limits require attention in the existing browser session.
3. **Series knowledge** — `backend/src/localization/library.ts` and the series routes persist episode summaries, world notes, cast, uncertainty flags, scoped terms, decisions and translation memory. Approved term versions control memory eligibility. Adding an episode alone retains earlier matches. Character, emotion, source bigrams and context guide advisory matches. Genre defaults are scoped to a series. JSON interchange supports reuse.
4. **Linguistic review** — `videoPipeline.js`, `workforce.service.ts` and `workforce/review-validator.ts` add six styles, nearby dialogue and series context, targeted corrections, estimated confidence and per-dimension scores. Live corrections require a reason, category, severity and bounded confidence. The service associates responses with the original source and draft by stable ID. Missing optional scores remain unknown. Timing validation is separate.
5. **Studio** — `frontend/src/app/page.tsx`, `components/studio/{SeriesLibrary,StudioSubtitleEditor,StudioWorkforcePanel}.tsx`, `components/studio/types.ts` and `lib/subtitleAutosave.ts` add saved job switching, review decisions, revision history, locks, speaker and dubbing fields, room progress and filters. The archive dialog explains its scope. The approval requirement applies to translated Khmer and series jobs. Standalone pretranslated SRT imports retain their existing release rules.
6. **Media and releases** — `backend/src/engine/{qualityControl,subtitleParser,subBurner}.js` and `backend/src/localization/release.ts` add structural checks, protected cue handling, reviewable timing proposals, stable IDs, SRT/VTT validation, ASS dialogue counts, separate dubbing JSON and FFprobe output checks. Final export does not silently apply the repair helper.
7. **Reliability and tests** — `backend/src/main.ts`, `router/router.controller.ts`, `events/ws-hub.service.ts` and `security/{path-safety,safe-exception.filter}.ts` update shutdown, disconnect cleanup, client data filtering, log redaction and validation errors. Other changes include `backend/package.json`, `backend/test/{isolated-suite.js,test_studio_v2.ts,meaning-evaluation.js,fixtures/meaning_contrasts.json}`, `frontend/test/{test_workforce_panel.tsx,test_subtitle_autosave.ts}`, README and this document.

## Verification

- **Baseline** — Both builds passed. The first test attempt could not open the sandboxed localhost listener. The permitted rerun reached the original security suite. Subsequent checks exposed missing cue error details and a disconnect timing failure. The exception filter and router cleanup were corrected.
- **Passed** — `npm test` in an isolated workspace with loopback permission, `npm --prefix backend run test:v2` (8 tests), both production builds and frontend type checking. Coverage includes concurrent jobs, restart, retry, timestamps, IDs, parser rejection, protected cues, glossary conflicts, cross-episode memory, Unicode, review evidence, release integrity, media fixtures, account detection, WebSocket behavior and autosave. Some synthetic fixtures point outside approved media roots and log checkpoint rejection warnings.
- **Unverified** — No live signed-in provider prompt, account authorization, real Chrome end-to-end UI session, feature-length media benchmark, Khmer voice engine run or bilingual sign-off was performed. Automated tests use controlled responses and fixtures. No production translation accuracy figure is available.

## Meaning evaluation

`backend/test/fixtures/meaning_contrasts.json` contains provisional Chinese–Khmer pairs about agency, protection and teasing. A bilingual reviewer must verify or correct the reference and contrast and fill in `reviewedBy` on a copy. Freeze that copy before evaluation. Present both candidates in randomized order without the labels or explanation. Record independent decisions as a JSON array. Each entry includes matching `source` and `context` plus `judgments`, an array of objects with `text` and boolean `preservesMeaning`.

```sh
node backend/test/meaning-evaluation.js reviewed-references.json judgments.json
```

A pair earns credit only when the valid wording is accepted and the meaning reversal rejected. The command skips unsigned entries, reports null accuracy when none qualify and exits unsuccessfully on an empty or incomplete evaluation. This measures contrast recognition. Measuring generated subtitle quality separately requires bilingual assessment of actual outputs.

## Continuation and limitations

1. Verify authenticated browser runs on a short consented clip, including provider model selection, account expiry, pauses and independent cancellation. Check the browser conversation before retrying an ambiguous submission. A crash between provider submission and local persistence can still repeat work. A partial review batch may repeat Room 102 before Room 103 resumes. Worker status names still vary between adapters.
2. Test restart at each media and review boundary on a copy of a long film. Check cache reuse, OCR and ASR alignment against annotated dialogue, track rendering, audio sync, vertical exports and disk growth. Compare timings and duration before claiming a recognition or performance improvement. Current source checks use file size, modification time and inode. Checkpoints are per file, with no cross-file transaction.
3. Have bilingual reviewers expand and sign the reference set across genres, relationships and cultivation ranks. Review actual Khmer fluency separately. Verify the local voice engine with Khmer speakers before enabling any support claim. Dubbing JSON is usable independently.
4. Extend lifecycle coverage for archive restoration, library changes during paused work, recovery of incomplete stages and large-library performance. Context changes conservatively block translation resume. Start a new job if that occurs. Keep approved older cues intact when terminology changes.
