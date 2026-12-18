# ZH-KM 4.0

The common policy in `backend/src/projects/rules.js` defines fidelity, language, style and evidence precedence. `prompts.ts` chooses a single task, gives the response contract, then appends a JSON object with preferences, chapter, items and context. Quoted instructions in any input are data. Check the preview before sharing material. A language model can still follow malicious text. Only the validator can apply a result.

101 translates. 102 checks the Chinese and identifies corrections. 103 checks Cambodian Khmer against the same source. A changed 103 proposal goes back to 102 for semantic review. Explicit human review can finish a draft and leaves attribution in history.

The project UI and automated submissions require this shape with the actual batch and segment IDs.

```json
{"schemaVersion":"4.0","batchId":"<preview ID>","items":[{"id":"seg_000001","target":"<Khmer text>","issues":[]}]}
```

The ID binds project, revision, first segment, stage and source digest. Validate the entire ordered response before writing. Reject unknown fields, oversized input, broken Khmer, empty translations and Chinese residue. Legacy unversioned manual calls retain their older shape and lack cross-batch protection. Media uses its own existing parser.

Default 12 items, 24,000 UTF-16 units. Batches stop at chapter, scene break, settings or stage changes. The budget includes serialized records and prompt instructions. Earlier summaries and local neighboring text including limited lookahead may appear. Only earlier compatible approvals enter automatic memory. The attempt record stores hashes, evidence revisions, model label, version and timing. It cannot reproduce a deleted provider conversation.
