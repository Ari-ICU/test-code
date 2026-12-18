# Testing strategy

Run commands from the repository root with dependencies installed and Python 3 available.

```sh
npm --prefix backend run test:universal
npm --prefix backend run test:v3
npm test
npm --prefix backend run build
npm --prefix frontend run build
node backend/benchmark/evaluate.js --drafts
```

The isolated runner copies source and fixtures to a private temporary directory with separate job, project and output roots. It refuses raw test entry points. Integration tests bind loopback. Keep the development frontend stopped when building in place, or build in a temporary copy.

The 18 source-only cases in `backend/benchmark/universal.json` test evidence hints. The existing 110 draft cases cover Khmer checks. Use `node backend/benchmark/evaluate.js --template` and the [rating procedure](../PROGRESS-V3.md) to collect independently reviewed text and paired observations from each stage. Track errors by genre. Never promote model examples to reference translations without bilingual review.

## Release rehearsal

1. Create unrelated test stories using the same Chinese name. Approve different spellings. Change a relationship in chapter two. Check prompts and memory for contamination and inappropriate future context.
2. Import a rights-cleared short Chinese clip. Check OCR, speech evidence, disagreements, timing and noise against playback. Compare the Chinese SRT against the source. Keep the original intact.
3. Run each room on consented text. Confirm account and model selection. Test a pause, cancellation, restart and manual response. Inspect queued tasks before retry. Test a changed Room 103 proposal, an approved lock and a stale browser tab.
4. Compare every exported line against the approved version. Inspect Khmer rendering in a second subtitle player and EPUB reader. Listen to the dubbing script against real scene duration. Check mobile and desktop keyboard operation.
5. Archive and restore the disposable project. Recover the previous snapshot to a copy. Confirm the original still opens. Test corrupt backups only inside the temporary runner.

Release decisions require reviewer evidence and a working restore procedure on the intended deployment.
