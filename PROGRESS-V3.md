# Donghua Localization Studio V3

## Checkpoint on 18 December 2026

V3 is partially implemented. Merge `382521d` includes the first recovery changes, test isolation, context helpers and 110 draft evaluation cases. The subsequent changes described here are local. The studio retains NestJS, Next.js, the three existing Chrome rooms, local CDP and filesystem persistence. No model API, key, profile migration or external service was added.

## Data protection and recovery

The V2 report records an older test run against shared storage. It had no inventory of the files present beforehand. At the latest inspection there were three job snapshots, two exported SRT files and no files in the upload directory. Source media referenced by the three jobs existed separately. There is no basis to infer which older records are missing. No historical data was restored.

1. Keep an independent backup of original media, `backend/data/jobs`, `backend/data/series`, `data/uploads` and `data/outputs`. Stop writes before copying. Keep browser profiles and authentication data private.
2. **Archive all jobs** stops work after preparing and verifying each backup. It requires a confirmation dialog and an explicit API confirmation. Each job directory retains the archived checkpoint, a SHA-256 checked `archive.backup.json` and its existing media. Backups hold job metadata and cues. Media and workforce state remain separate files. Writes are atomic per file, with no transaction across multiple jobs.
3. Open **Library → Archives** and inspect the backup time, approved count and media availability. Restore from the verified copy or a valid legacy archive. A damaged checkpoint is preserved under a unique name. If the backup fails verification, leave both files untouched and compare with an independent copy in a separate directory. Restore does not submit provider prompts. An active job cannot be replaced.
4. **Delete archive record** requires the exact typed job ID with the DELETE prefix. It removes only the archived checkpoint and retains the verified backup for recovery. No full media purge is offered.
5. Use the editor history to restore an unprotected revision. The service takes a rolling `draft.backup.json` before replacing existing subtitles, restoring a revision, applying timing fixes or starting polishing. For manual recovery, inspect a copy of its JSON payload, compare its SHA-256 to the stored digest, and recover individual lines into a separate draft. Never replace approved lines or edit a running job file. This rolling copy has no dedicated restore UI.
6. Interrupted translation reopens paused. Check media and terminology before **Resume**. Interrupted polishing retains the completed draft. **Workforce → Retry Failed** resumes incomplete review after provider availability is restored.

The isolated runner copies application code and fixtures to a temporary workspace with its own data roots. The test entry guard checks a random token, real paths, working directory and marker. It rejects direct test execution. This protects against accidental fixture access, not arbitrary untrusted code. Dependencies are shared. Use the npm test scripts.

## Implementation and evidence by phase

Paths beginning with `engine/`, `localization/`, `jobs/`, `translation/` and `workforce/` are relative to `backend/src`. Studio components live under `frontend/src/components/studio`.

| Phase | Status and files | Evidence and next check |
| --- | --- | --- |
| 1. Data safety | Implemented and verified for tested operations. `jobs/checkpoints.ts`, `translation/translation.{controller,service}.ts`, `backend/package.json`, `backend/test/{isolated-suite.js,assert-isolated.js,test_recovery_v3.ts}` and guard imports in legacy tests | Direct entry refusal, corruption, deletion confirmation, missing checkpoint restoration, approved revisions, paused restart and interrupted polishing passed. Exercise a disk-full failure across multiple jobs next. |
| 2. Workforce | Partial. `workforce/workforce.service.ts`, `engine/videoPipeline.js` | Context and per-batch stale checks, protected translation targets, full ID validation before applying a batch, refreshed Room 103 inputs and skipped redundant saves. Mocked reviewer and cancellation tests passed. Check real concurrent browser responses and long-running series edits. |
| 3. Knowledge | Partial. `localization/{library.ts,sceneContext.js}`, `SeriesLibrary.tsx` | Series priority, relevant terms, memory, cast, two prior summaries, relationship uncertainty and genre guidance. Scene tests use silence, supplied metadata and dialogue hints. Visual shot analysis and verified speaker attribution remain open. |
| 4. Khmer rules | Implemented but linguistically unverified. `engine/videoPipeline.js`, `workforce/workforce.service.ts` | Register, relationships, pronoun choice and context-only dialogue are included. Test boundaries and stable IDs passed. A bilingual reviewer must judge each style. |
| 5. Benchmark | Framework verified, real comparisons blocked. `backend/benchmark/{cases.json,evaluate.js}`, `backend/test/test_studio_v3.ts` | 110 AI drafts across 11 categories. No deterministic issues on these fixtures and zero signed references. Tests cover paired scoring, missing evidence and invalid inputs. Collect blinded independent judgments. |
| 6. Browser reliability | Partial. `engine/{geminiBrowser,geminiModel}.js`, `workforce/model-classifier.ts`, `scripts/dev.js` | Exact model labels, in-flight idempotency keys, refusal of incomplete responses at timeout, challenge and usage-limit pauses, manual recheck and startup warning fix tested with mocks. Gemini pauses are in-memory. Verify live DOM changes, crashes and account recovery. |
| 7. Release integrity | Partial. `engine/{qualityControl,khmerUtils}.js`, `workforce/timestamp-validator.ts`, `localization/release.ts`, `translation/translation.service.ts` | Grapheme-based reading units, stable ID consistency, approval checks, UTF-8 round trips and final SRT/VTT mapping checks passed. ASS retains the V2 event count check. Visually inspect Khmer glyphs and calibrate reading thresholds with native viewers. |
| 8. Studio | Implemented but interactive checks pending. `frontend/src/app/page.tsx`, `frontend/src/services/jobsService.ts`, `JobArchives.tsx`, `SeriesLibrary.tsx`, `StudioSubtitleEditor.tsx`, `StudioWorkforcePanel.tsx` | Builds and existing UI tests passed. Archives, review filter, automated issue navigation, worker status and warnings need click-through with a disposable job. |
| 9. Performance | Partial. `backend/scripts/measure-exports.js`, `engine/qualityControl.js` | Replaced repeated full cue scans for speech coverage with a sorted scan. Synthetic timing and decoding checks passed. No measured real-film OCR, Whisper, browser throughput or CPU improvement claim. |
| 10. Dubbing | Partial. `localization/release.ts` | Existing JSON fields retained alongside source, subtitle, approved Khmer and separate adaptation. Local VoxCPM2 produced a decodable sample. Native listening and full timeline validation remain open. |
| 11. End to end | Automated paths verified. Live end-to-end blocked | No separately authorized Chinese clip for submission and no human evaluator were supplied. The bundled subtitle sample is English. No account prompts or user media were sent. Follow the procedure below. |

## Verification results

- `npm test` passed with localhost permission. The existing synthetic export-gate fixtures print checkpoint warnings when their mock paths fall outside approved directories. No production checkpoint was used.
- `npm --prefix backend run test:v2` and `npm --prefix backend run test:v3` passed, eight tests each. A separate before/after inventory of 40 local job, series, upload and output files matched across the V3 run. The comparison included names, sizes, modification times and SHA-256 for files up to 2 MB.
- Backend production build and both TypeScript checks passed. The Next.js production build passed in a temporary copy to avoid writing into a running development build. Seven static pages generated.
- `node backend/scripts/measure-exports.js --media` passed. The fixture uses 160×90 video at one frame per second and silent 8 kHz audio. The first decoded video timestamp and first subtitle were both 128 ms. A rounded stream start field had produced a false offset. Timing is measured against the first decoded frame. The script checks stream presence, cue text, duration, all cue times and full audio/video decoding.

| Minutes | Cues | Median QA + SRT/VTT ms | MKV mux ms | Process RSS MiB | Max cue error ms |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 100 | 5.34 | 38 | 25 | 0 |
| 20 | 400 | 18.93 | 63 | 32 | 0 |
| 45 | 900 | 41.23 | 99 | 38 | 0 |
| 120 | 2,400 | 98.04 | 168 | 76 | 0 |

Median of three measured QA runs after warmup. Mux is one measurement. RSS is the Node process sampled after each size. These measurements exclude translation, recognition and rendering of real film frames.

The existing `engine/voxcpmTts.js` and `backend/scripts/voxcpm_worker.py` were tested with local model files, a generic synthetic voice, no reference recording, and Hugging Face and Transformers offline flags. Sandbox Metal access failed. The permitted local GPU run generated a 32,959-byte MP3 in 9.55 seconds. FFmpeg decoded 1.646 seconds of non-silent audio at 16 kHz. Speech accuracy and speaker suitability remain unverified.

## Benchmark procedure

Run `node backend/benchmark/evaluate.js --drafts` for deterministic checks. Run `node backend/benchmark/evaluate.js --template` to print the editable scoring template. Save it privately, add actual candidate texts and remove unobserved rows. Run `node backend/benchmark/evaluate.js ratings.json` to print the report. Each case and stage can occur once. The four stage names are `room101`, `room102`, `room103` and `humanFinal`. The last requires `approvedBy`. Reviewer names are attestations supplied by the operator.

Each optional `ai` or `human` rating needs a reviewer identifier and integer scores from 1 to 5 for meaning, naturalness, terminology, grammar, characterEmotion and readability. Optional `errors` is a list of category names. Configure weights in the input. Defaults are 35/25/15/10/10/5. The report converts the weighted scale to 0–100, lists frequent error categories and compares only paired ratings on matching cases. Missing ratings remain unknown. Validate references independently with native reviewers before drawing conclusions. Do not infer a linguistic improvement from format checks.

## Next verification checkpoint

1. Start the updated studio and use a short, authorized Chinese clip with known dialogue and a separate test series. Confirm both existing provider sessions manually. Keep Chrome debugging bound to loopback. Resolve any provider prompt in Chrome before reopening the affected account.
2. Import the clip and inspect the Chinese track. Add a known character, an approved term and a prior episode summary. Run Room 101. Interrupt the test job, restart and resume. Check stable IDs, draft preservation and that completed work is skipped.
3. Save one candidate per stage. Check Room 102 findings against Chinese, then Room 103 grammar and register. Test a locked subtitle, a glossary conflict, rejected review and retry. Verify no repeated submissions.
4. Have a bilingual editor review each spoken line, resolve timing proposals and approve. Export SRT, VTT, ASS, dubbing JSON, softsub MKV and burned MP4. Compare IDs and times to the approved source. Inspect Khmer shaping and playback at the beginning, middle, end and scene cuts. Listen for drift and clipping.
5. Enter independently rated cases into the benchmark, examine paired regressions and document the release decision. Repeat on longer authorized material before production sign-off.
