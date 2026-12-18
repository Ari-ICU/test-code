# Knowledge and memory

In **Knowledge**, add a term, rule, character, relationship or memory. Supply evidence, a confidence value between zero and one and a separate approval decision. Drafts have no authority in prompts. Editing creates a new revision and retains the previous entry. Confidence is supplied by the editor.

| Scope from broadest to narrowest | Key |
| --- | --- |
| Global language | Blank. Shared language rules come from code. Editable global defaults stay inside this project. |
| Genre | Detected or overridden label such as science-fiction |
| Project | Blank |
| Volume or season | Exact volume label set in Settings |
| Chapter or episode | One-based chapter number |
| Segment or scene | Exact segment ID |

A more specific approved entry wins for the same type, Chinese source, listener and condition. Distinct senses can coexist. The prompt receives up to eight matching records per segment subject to space. Conditions are editorial guidance. Only the scope, names, aliases and listener are matched deterministically. Terms are never substituted automatically.

A character record has a UUID, source and Khmer spellings, aliases, titles, personality, gender, rank, speech, preferred pronouns and historical notes. Use comma-separated aliases. For a relationship use the speaker as source, add the listener and describe the relationship and appropriate address. Add a narrower record when the relationship changes. This supports relatives, rivals, lovers, superiors, students and custom roles.

The memory browser shows approved segments with their evidence status. Automatic examples use exact source matches with prior semantic review and human approval in this project. Consider speaker differences before accepting a repeated phrase. Project copies preserve their own history. Other projects and legacy series records are never searched automatically. There is no shared mutable global dictionary.
