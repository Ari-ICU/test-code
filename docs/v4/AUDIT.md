# V4 baseline at 2e1fb29

Inventory covered 194 tracked files including 34,347 backend source lines. Reviewed the README, V2 incident report, both V3 reports and operator guides, CI and package entry points, modules, browser, parser, workforce and project flows, frontend routes and regression fixtures. V2 describes a historical destructive test incident. Use only the temporary isolated runner. No source of independently signed bilingual references was identified. Existing private user outputs are outside the evaluation corpus.

| Boundary | Baseline classification | Findings |
| --- | --- | --- |
| Nest, Next, CDP and three rooms | IMPLEMENTED | WorkforceModule registers ProjectsService. TranslationModule owns media. Existing compatibility router is separate from localization. |
| Persistence, locks, archive and restore | IMPLEMENTED | SHA-256 file snapshots, revision checks and rolling recovery. Single-process only. No database schema or migrations. |
| Immutable evidence | PARTIALLY_IMPLEMENTED | Project source has no edit action. Legacy editable cue text and time lack an independent first version on some paths. |
| Model response identity | BROKEN | Identical segment IDs across projects or stages can accept a stale response. Project workflow checks order and shape without a request identity. |
| Prompt and language policy | PARTIALLY_IMPLEMENTED | Shared V3.1 rules and local context. No attempt ledger. Fixed budget and weak directional evidence. |
| Profile, glossary and memory | PARTIALLY_IMPLEMENTED | Keyword hints, approved scopes and series bigrams. Project exact-source memory can cross speaker roles. |
| Local ASR, OCR, alignment and dubbing | UNVERIFIED | Existing Whisper, Vision and voice tools. Requires licensed media and playback review. |
| Manual, subtitle and novel editors | IMPLEMENTED | Workspace, Projects, Accounts and Workforce. Text, Markdown, JSON, EPUB and timed formats. |
| Chapter-only export and real review dashboard | MISSING | Existing releases require whole-project approval. |
| Quality evidence | UNVERIFIED | 110 draft cases with zero deterministic findings and 18 genre fixtures. No verified reference cases. |
| Browser recovery | PARTIALLY_IMPLEMENTED | Worker availability, challenge pauses and restart handling. No project-specific category history. |
| Deployment controls | PARTIALLY_IMPLEMENTED | Local CDP profiles, CORS, session guards, approved path roots, bounded upload and subprocess helpers. Nest listener omits host. Dependency and deployment review outstanding. |
| Scale | UNVERIFIED | Whole project snapshots and client transfers. Existing V3 measurements exclude provider calls. |
