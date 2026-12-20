# V6 subtitle synchronization

In the video workspace, choose **Sync Subtitles** after translation. Select a possible gap and use **Go to gap** to listen. **Rescan** runs local speech recognition and Chinese subtitle OCR on up to 12 seconds from the start of the gap, with up to a second of context on either side. Compare the suggestions and Pinyin with the audio. Correct the source and choose **Add subtitle**. A blank translation stays pending. Shorten the duration to enter multiple lines in one long gap. Use **No dialogue in entire gap** only after checking the full interval.

**Apply changes** accepts the listed timing adjustments. Previewing them leaves timestamps untouched. Gap decisions save immediately and refresh the report. Editing the draft invalidates old proposals.

- Speech coverage measures the fraction of detected speech time under at least one dialogue caption. Overlapping captions count once. It cannot establish that every speaker was translated. Gaps of at least 300 ms require review. Shorter omissions, music and overlapping speakers still need listening checks.
- Timing metrics use unique, confident word matches supported by voice activity. The ±100 ms count requires both boundaries to match. Early and late measure starts. Mean absolute drift averages errors across both boundaries. A dash means insufficient evidence.
- During playback the workspace uses decoded video frame timestamps where available, with the player clock as fallback. Multiple active subtitles appear together. Recognition and translation run before playback.
- Numbered translation batches preserve valid lines from partial answers. Missing IDs get smaller follow-up requests of up to 10 and then 5 lines. Ambiguous or malformed responses and uncertain submissions can still require manual recovery.
- Final release checks the saved timeline, missing translations and outstanding speech gaps alongside existing approval checks. Draft files can still be incomplete. Older projects can reuse cached speech evidence. Run Sync Subtitles to check them.

Local speech analysis depends on FFmpeg, Whisper and Silero. Visual suggestions depend on Apple Vision. If speech evidence is unavailable, verify sync by ear. The original video remains unchanged.

Run `npm --prefix backend run test:v6` for focused checks or `npm test` for both suites.
