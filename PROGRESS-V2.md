# Donghua Studio V2 implementation

## Baseline
- Both production builds passed. The sandbox blocked the NestJS loopback listener. The rerun reached the phase 1 security checks. The old suite used shared runtime directories and called destructive clearJobs. Jobs and uploads were empty when inspected afterwards. Prior contents are unknown.
- New test runner in backend/test/isolated-suite.js copies code and tests into a fresh temporary workspace for npm test.
- No account authorization, model API, migration or live browser prompt is needed for the regression suite.

## Checklist
1. In progress — durable job lifecycle, isolation and restart tests.
2. Browser queues and workforce checkpoints.
3. Series library, terminology and memory.
4. Translation and reviewer contracts.
5. Studio and review controls.
6. Export and voice dialogue.
7. Regression, documentation and outstanding verification.

## Implementation checkpoints
1. Implemented backend/src/jobs/checkpoints.ts, translation service/controller and protected validation errors. An interrupted translation reopens paused. Resume checks source metadata and skips verified subtitle batches. Job-specific media directories and filenames prevent same-name collisions. Clear archives records without deleting raw files. Test coverage includes disjoint cancellation, restart, ID preservation and retry.
2. Updated geminiBrowser.js, chatgptBrowser.js, videoPipeline.js and workforce service/types. Queued abort handling, submission-aware retry, serialized access to shared reviewers, per-job signals and atomic workforce files. The phase 4 disconnect tests now pass after deferring router cleanup through the current event turn.
3. Added backend/src/localization/library.ts and jobs/series routes. Series records hold character and episode context, scoped term history and approved translation memory. JSON imports and AI extraction enter pending review. Similar entries are advisory.
4. Expanded translation styles, review prompts, review-validator.ts and finding metadata. Confidence is an estimate. Legacy responses can omit confidence.
5. Updated frontend/src/app/page.tsx, SeriesLibrary, StudioSubtitleEditor, StudioWorkforcePanel, types and subtitleAutosave. Added job switching, pause and resume, review edits, locks, history, cast and separate dubbing text. Frontend tests and build passed.
6. Updated qualityControl.js, subtitleParser.js, subBurner.js and localization/release.ts. Timing changes require review. Final subtitles and dubbing JSON use deterministic gates. FFprobe checks video, duration, audio and soft subtitle presence. Regression fixture upload, mux and download passed.
7. In progress — final regression, documentation and security checks.
