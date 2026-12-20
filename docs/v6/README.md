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

## Automatic duplicate correction

New Khmer video and subtitle translations run a duplicate check before saving the draft. Polish Khmer also checks its output. AI Workforce checks freshly translated lines before the reviewer stage. No duplicate review click is required. Opening a saved file alone leaves its text unchanged.

The scan runs locally across the full timeline. Only suspected cases of different Chinese lines sharing Khmer wording trigger extra Gemini requests. Each request includes up to ten lines with neighboring context and glossary information. A correction requires matching IDs and source text, an explicit fix decision, a model confidence estimate of at least 0.95 and passing local Khmer, quantity, glossary and readability checks. The model's estimate does not guarantee accuracy.

If the result is uncertain or unavailable, the draft is retained and processing continues. The subtitle panel shows how many lines were checked and fixed. Corrections are recorded in revision history and preserve timing, source text and subtitle IDs. Existing approval rules for final release remain in place.

### Optional duplicate report

Open **Subtitles → Duplicates** on a completed Khmer video or subtitle draft. The report runs locally across the assembled timeline, including non-adjacent lines from different batches or clips. Select a pair and click either time to listen. Each card shows the source, Pinyin and Khmer draft.

- **Different Chinese, same Khmer** identifies matching translations after Unicode, spacing and punctuation normalization. The scan compares each line with the most recent occurrence. It checks short replies under four normalized characters only within eight seconds. Matching wording can be correct.
- **Possible repeated dialogue** flags nearby identical dialogue within two seconds. Different known speakers or distinct detected speech windows can explain the repetition. Sound effects are excluded.
- **Retranslate** requests a suggestion for the selected ID from Gemini. The comparison includes the other line, nearby dialogue, timing, speaker and available glossary context. For this optional manual action, **Apply** saves the suggestion. Locked or approved lines are protected. A changed draft requires a fresh report.
- **Keep both** moves on without changing the draft. The pair can appear in future scans. Warnings alone do not block release.

Use **Sync Subtitles** to see the number of matching Khmer translations on different Chinese lines. Duplicate review does not require speech recognition. Listen to the source when timing or meaning is ambiguous.
