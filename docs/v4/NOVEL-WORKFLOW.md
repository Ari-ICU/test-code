# Novel workflow

Open Projects → New project. Select novel and import UTF-8 TXT, Markdown, chapter JSON, EPUB or simple DOCX. JSON uses a chapters array with title and paragraphs (strings). TXT and Markdown use one non-empty line per segment. Inspect detected headings, scene breaks and paragraph counts before submission.

EPUB follows spine order. DOCX reads main-body text and recognizes Title and Heading1. It rejects tables and common complex or tracked content. Headers, annotations, footnotes, images and rich layout are outside the text workflow. Compare the extracted book with the source. Python 3 is required for book containers.

Set project register, chapter summary, speaker and listener overrides. Add approved terms and directed relationships. Use one-based chapter ranges to avoid early disclosure. Review previews for spoilers. Compare each room with the original before approval. Editing sends a paragraph back for semantic review.

Export all approved content or select Only chapter for TXT, Markdown or EPUB. Approve headings too. Selected chapter export checks the current revision and uses a temporary chapter index without modifying stored IDs. JSON is a complete project export. Bilingual export is available for editorial comparison.
