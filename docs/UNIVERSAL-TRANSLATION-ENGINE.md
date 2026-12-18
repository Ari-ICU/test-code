# Using the engine

1. Choose **Projects → New project** and select novel or subtitle. Enter a title and profile. Use UTF-8 TXT or Markdown, JSON, text-based EPUB, SRT, VTT or ASS. Use the media workspace to prepare timed inputs from video and audio.
2. Confirm chapter boundaries before starting. TXT and Markdown use nonempty lines as working paragraphs. Chinese numbered headings, English Chapter headings and Markdown headings start sections. Blank lines and simple scene markers stay attached to the following paragraph. Headings are translatable. JSON expects the following shape.

```json
{"metadata":{"creator":"Author"},"chapters":[{"title":"第一章","paragraphs":["天亮了。","***","他回来了。"]}]}
```

3. Select a segment and open Settings. Project, chapter and segment overrides merge in that order. Use chapter settings for an episode. Choose natural, cinematic, classical, literary, literal, subtitle, dubbing or custom. Set editorial notes for custom preferences. Depth controls up to four neighbors on each side and summary lookback. A value of zero suppresses both. Use the source confidence value `missing` when Chinese evidence cannot be trusted.
4. Preview the generated prompt. One batch has up to 12 contiguous segments with the same stage and settings within one chapter. The 24,000 UTF-16 unit ceiling includes rules and serialized data. Context is added as whole records. A single oversized source requires manual translation and human review. Select a segment further down to start a different batch.
5. Run the rooms as described in [AI workforce](AI-WORKFORCE.md). Review QA warnings, compare revisions and approve individual segments. Manual edits return to verification. Reopen deliberately to revise a locked line.
6. Export the approved text. TXT, Markdown, EPUB and SRT support bilingual output. Structured project JSON includes the source, revisions, settings, terminology and review notes. Keep it private. It uses a different schema from JSON manuscript import. Timed projects also support VTT, ASS and dubbing JSON. Use the media workspace for MP4 and MKV.

## Fidelity boundaries

EPUB needs Python 3. The helper reads the container and package, follows spine order, reads headings, paragraphs and simple breaks, then creates fresh Khmer XHTML, navigation and package files. It never extracts paths to disk. It limits the archive to 3,000 members, 4 MiB per XML document and 16 MiB of XML reads. Encrypted books, scanned images, arbitrary CSS, illustrations, footnotes, complex inline markup and precise original typography need separate review. Markdown processing preserves basic heading and break structure. Keep the original for layout comparison.

The API accepts at most 12 million input characters including base64 overhead and 50,000 segments, each at most 60,000 units. Split large works into volumes before import. Use summaries to transfer continuity deliberately. SRT and VTT preserve stable numeric IDs. Generated identifiers replace absent numeric IDs. ASS uses ordered events and centisecond time precision. Rich subtitle styling is regenerated.
