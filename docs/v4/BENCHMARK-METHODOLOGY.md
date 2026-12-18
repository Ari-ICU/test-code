# Offline evaluation

Keep authorized material and reviewer identities outside Git. Obtain permission, retain evidence of licensing and ask independent bilingual editors to verify Cambodian Khmer against the Chinese. Assign whole stories to development or held-out sets before tuning. Freeze the baseline and collect the same case IDs at every stage. Randomize and blind candidates when rating. Accept faithful alternative phrasing. Reconcile disputed critical errors with a second editor.

Run `npm --prefix backend run benchmark:v4 -- /absolute/path/evaluation.json` with one UTF-8 JSON document up to 32 MB. Use the isolated fixtures in `backend/test/test_v4.ts` for schema examples only. Never submit synthetic attestations as evaluations.

| Array | Required fields |
| --- | --- |
| cases | unique id, story (stable series ID), split (dev or heldout), authorized true, provenance, verificationStatus human_verified, verifiedBy, sourceChinese, referenceKhmer (nonempty string array), context (object), genre, difficulty, contentType (subtitle or novel), evaluationTags (array) |
| ratings | id matching a case, room (string baseline, 101, 102, 103 or human), candidate, reviewer, human true, comparedWithChinese true, critical (array), scores (object), approvedBy for human |

Scores are integers from 0 (unusable) to 5 (fully correct). Weight semantic 35%, naturalness 25%, context 15%, terminology 10%, completeness 10% and format 5%. Average raters per case and scale by 20. Average held-out cases equally. Agreement is 100 minus 20 times the mean absolute pairwise dimension gap. No pairs means unknown. Improvement and regression use strictly positive and negative paired differences against the preceding stage. Ties stay in the denominator.

Critical labels are reversal, negation, agency, omission, invention, identity, number, relationship and corruption. Report the union by case independently of scores. Optional latencyMs, retries and validationFailures describe the candidate once on its first rating. Missing measurements remain unknown.

IDs use ASCII letters, numbers, dots, underscores and hyphens up to 100 characters. The importer rejects split overlap by story and normalized source within one document. Keep the same split across runs. Inspect near duplicates manually. Each import saves a content-addressed aggregate under backend/data/evaluation. Keep the original privately for auditing. Open Projects → Quality benchmark to compare dated runs. Compare only matching datasets and rating protocols. Human attestations rely on operator honesty. Coverage and final numeric targets alone cannot authorize release.
