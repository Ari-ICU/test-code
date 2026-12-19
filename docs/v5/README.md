# V5 engineering preview

Start one backend and frontend with `npm run dev` from the repository root. Open [Studio](http://localhost:3000/) for media, [Workforce](http://localhost:3000/workforce) for review progress or [Projects](http://localhost:3000/projects) for text projects.

## What changed

1. **Review recovery.** Use **Resume unfinished** after a failed or interrupted run. Studio keeps completed reviews and the saved provider settings. If the last provider result was saved, it can finish local checks without another prompt. A translator that becomes unavailable before submission can be replaced by a compatible ready worker. Check the last browser response before manually retrying a request that may already have been sent.
2. **Timing and export.** Use the audio waveform to inspect subtitle placement. Timing decisions recheck video duration and refresh QA after approval. Reels and split episodes render current subtitles from the source video, including after a soft-subtitle MKV export. Studio checks clip duration, video and expected audio before listing each download. The MP4 style preview is approximate.
3. **Khmer QA.** Numeric differences produce review warnings. Khmer, full-width and Western digits are compared consistently. Check meaning, negation, honorifics and units with a Khmer reader before release.
4. **Series memory.** Context selection filters by episode before ranking matches. It excludes later episodes and the current job's own corrections. Set the episode number to make earlier context available.
5. **Jobs and storage.** Review runs queue behind the shared browser, with progress and memory use visible in Workforce. Batch checkpoints survive restart. The in-memory queue and short-lived status receipts expire on restart. JSON remains the default for Projects.
6. **Editing.** Inspect highlighted differences and filter unresolved findings. **Undo** and **Redo** track up to 100 finished text edits in the current editor session. Leave the text field to finish an edit. Locked, approved or subsequently changed lines are protected.
7. **Dubbing.** Under **Exports** open **MP4 captions & voice** and select **Add Khmer dubbing**. This starts off unchecked. An online speech engine may receive the dialogue. Checks cover missing or silent speech, timing, spacing, speed and PCM clipping. Listen to the exported mix before release.

## V5.1 subtitle synchronization

After translation and review finish, open **Timeline → Sync Subtitles**. Select a finding or proposed change to seek to that part of the video. Listen before choosing **Apply changes**, which applies all listed timing proposals. Cancel to keep the existing draft. The other findings are for inspection only. A pause, music or a sign can trigger a warning.

Timing suggestions require a unique nearby match of the original text to confident Whisper words supported by detected speech. Boundaries within 100 ms are left alone. This is a review threshold, not a measured accuracy guarantee. Locked or approved lines stay unchanged. The report also flags adjacent repeats, very short captions and uncovered speech of at least 800 ms. New translations filter overlapping English OCR fragments and can recover independently spoken repetitions.

The preview uses decoded frame timestamps on browsers with video frame callbacks and the playback clock elsewhere. Refresh the page after restarting the backend to use the new report.

## Reading a name on screen

**Pinyin · តួអង្គ** shows introductions for known cast members and matched title cards. Choose **ទាំងអស់** to show full dialogue readings or **បិទ** to turn them off. The selection is saved in this browser.

Press **字 · អានឈ្មោះ** to pause, then drag around one name or role. For vertical credits, select the small role column separately from the larger name. This also works before importing subtitles. Only the selected pixels go to the Studio backend for macOS Vision OCR. The preview leaves subtitles and exports unchanged. Select a candidate or type the Chinese text to correct calligraphy. Khmer explanations are available for known roles, cast and glossary entries. Close the card to return to the paused video.

## Optional recovery

Set `STUDIO_AUTO_RESUME_REVIEWS=true` before starting Studio to allow eligible interrupted jobs to resume automatically. The periodic monitor checks about every 45 seconds while the primary browser is connected and idle. A changed draft, failed batch or possibly active provider request requires manual review. Keep this option off to retain manual control over new provider requests.

## Optional SQLite migration for Projects

1. Stop Studio and back up the entire `backend/data/projects` directory. Keep the backup separate. Use Node with built-in `node:sqlite` enabled, such as Node 24.
2. From the repository root run `npm --prefix backend run migrate:projects`. The migration validates current and previous revisions, checks the database and refuses to overwrite an existing database.
3. Restart Studio and check the projects and their previous revisions. When `projects.sqlite` exists, Studio reads and writes Projects there. Original JSON snapshots remain on disk and receive no further updates. Media jobs and series memory keep their existing storage.

Back up the whole directory with Studio stopped. Restoring a pre-migration backup restores only edits made before that backup. Preserve the newer database separately before restoring older data.

## Verification

Run `npm --prefix backend run test:v5` for focused checks or `npm test` for the full suite. Use FFmpeg and FFprobe with subtitle rendering and a Khmer font installed. The tests use isolated data, simulated browser responses and generated media. They do not establish live account availability, speech naturalness or translation accuracy.
