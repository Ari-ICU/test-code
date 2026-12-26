# Universal Chinese-to-Khmer Localization Studio

## V6 subtitle synchronization

Use [Sync Subtitles](docs/v6/README.md) to check speech coverage, review missing lines and compare timing with detected speech.

## V5 engineering preview

See the [V5 guide](docs/v5/README.md) for review recovery, subtitle exports, Khmer QA, series memory, optional SQLite storage, editing, dubbing and the V5.2 multi-account reliability features (independent workers, duplicate prompt protection, smart retry, account failover, checkpoint recovery and auto batch splitting). Existing JSON projects work without migration.

Run `npm run dev` and open [Projects](http://localhost:3000/projects) to import a novel or Chinese subtitles. Review source and context, preview the 4.0 batch, compare the three room outputs and approve each segment. The [media workspace](http://localhost:3000/) handles video and audio. Keep browser debugging local.

**Human quality remains unverified.** For the V4 baseline see the [implementation report](docs/v4/RELEASE-NOTES.md), [checks](docs/v4/TEST-REPORT.md) and [limitations](docs/v4/KNOWN-LIMITATIONS.md). Read [migration and backup](docs/v4/DATA-SAFETY.md) before upgrading. The backend defaults to loopback. Use one backend process.

- [Architecture](docs/v4/ARCHITECTURE.md), [pipeline architecture diagram](architecture-diagrams/pipeline_architecture_diagram.md), [prompt contract](docs/v4/PROMPT-SPECIFICATION.md) and [Khmer editorial standard](docs/v4/KHMER-LINGUISTIC-STANDARD.md)
- [Novel workflow](docs/v4/NOVEL-WORKFLOW.md) and [provider recovery](docs/v4/BROWSER-RELIABILITY.md)
- [Human benchmark import](docs/v4/BENCHMARK-METHODOLOGY.md) and [results](docs/v4/BENCHMARK-RESULTS.md)

Run `npm --prefix backend run test:v4` for isolated project checks or `npm test` for all suites. Avoid running individual backend fixtures against local data.

## Browser providers

Chinese-to-Khmer Donghua subtitle localization studio powered by real Google Chrome sessions via Chrome DevTools Protocol (CDP):

- **Gemini Web (`gemini.google.com`)** in Chrome for multi-account draft translation (Stage 1) and Gemini Pro QA review (Stage 2).
- **ChatGPT Web (`chatgpt.com`)** in an **isolated Chrome profile & debug port** for Final Khmer QA review (Stage 3).
- **No OpenAI API or Gemini API keys required** — both providers run strictly through your signed-in Chrome browser sessions.

---

## Architecture

```text
gemini-router/
├── backend/                          # NestJS + TypeScript Backend (:3456)
│   ├── src/
│   │   ├── accounts/                 # Multi-account pool, provider profile & port isolation
│   │   ├── browser/                  # Chrome CDP lifecycle & worker routing
│   │   ├── engine/
│   │   │   ├── geminiBrowser.js      # Gemini Web CDP controller (upload + chat + model picker)
│   │   │   ├── chatgptBrowser.js     # ChatGPT Web CDP controller (text-only QA, DOM classifier)
│   │   │   ├── videoPipeline.js      # FFmpeg/hardsub/Whisper alignment & chunked translation
│   │   │   ├── hardsubAligner.js     # Continuous hardsub frame scan + OCR alignment
│   │   │   ├── khmerUtils.js         # Khmer Unicode normalization & deterministic script QA
│   │   │   ├── qualityControl.js     # QC gate and proposed repairs
│   │   │   └── subBurner.js          # SRT/VTT/MKV/MP4/9:16 export & voiceover mixing
│   │   ├── workforce/
│   │   │   ├── workforce.service.ts  # 3-Stage AI Workforce orchestration & live WebSocket events
│   │   │   ├── review-validator.ts   # Strict JSON review validator & cue data protection
│   │   │   ├── timestamp-validator.ts# Deterministic timestamp proposal validation
│   │   │   └── model-classifier.ts   # Live Gemini model & tier classification
│   │   ├── jobs/                     # Atomic job checkpoints and source checks
│   │   ├── localization/             # Series, glossary, memory and subtitle releases
│   │   ├── translation/              # Job management, inline cue editing & export endpoints
│   │   ├── router/                   # Local OpenAI (/v1) & Gemini (/v1beta) proxy endpoints
│   │   └── events/                   # Native WebSocket Hub (RFC 6455)
│   └── test/                         # Unit & integration tests (node:test)
├── frontend/                         # Next.js App Router + Tailwind + Framer Motion (:3000)
│   └── src/
│       ├── app/
│       │   ├── page.tsx              # Studio Workspace (redesigned import workspace, translation options, player, timeline, subtitle editor, exports)
│       │   ├── workforce/page.tsx    # 3-Room AI Workforce dashboard & human QA approval UI (single & batch approve)
│       │   └── accounts/page.tsx     # Gemini & ChatGPT Chrome account pool manager
│       ├── components/studio/        # WorkforceOfficeScene (3 rooms), SubtitleEditor, Timeline, SyncDashboard, DuplicateReview
│       └── services/                 # Centralized API client (auth, accounts, browser, workforce, jobs)
├── architecture-diagrams/            # End-to-end pipeline & benchmark diagrams (pipeline_architecture_diagram.md)
├── data/
│   ├── chrome-profile/               # Persistent Gemini Chrome profile (default port 9223)
│   └── chrome-profiles/<accountId>/  # Isolated persistent Chrome profiles for ChatGPT accounts (port 9226+)
└── .agents/skills/                   # Donghua localization, QA, alignment & export specialist skills
```

---

## Browser Integrations & Profile Isolation

### 1. Gemini Browser Integration (`backend/src/engine/geminiBrowser.js`)
- Connects to Google Chrome over CDP (`http://127.0.0.1:9223` by default).
- Supports multiple Google accounts (`/u/0`, `/u/1`, `/u/2`, ...) with `withChromePortLock` serialization so concurrent tabs do not fight over Chrome focus.
- Handles audio/video chunk uploads, model switching/verification, and streaming response extraction.

### 2. ChatGPT Chrome Browser Integration (`backend/src/engine/chatgptBrowser.js`)
- Runs **strictly through Google Chrome Web (`https://chatgpt.com/`)** — never calls the OpenAI API.
- **Strict Isolation**: Each ChatGPT account is assigned its own persistent Chrome profile (`data/chrome-profiles/<accountId>`) and its own dedicated CDP debug port (`>= 9226`, never colliding with Gemini's port `9223`). Deleting an account from the pool **never deletes** its Chrome profile directory on disk.
- **Honest DOM Detection (`classifyChatGptDomSignals`)**:
  - Separates `signedIn`, `sessionHealth` (`healthy`, `rate_limited`, `challenge_required`, `login_required`, `disconnected`), `plan` / `planVerified`, `selectedModelLabel`, `selectedModel`, `modelVerified`, and `modelDetectionStatus` (`VERIFIED`, `WEB_SESSION_DEFAULT`, `UNKNOWN`).
  - A generic `"ChatGPT"` button label is **not** treated as proof of a specific model (`modelVerified: false`, `selectedModel: null`, `modelDetectionStatus: "WEB_SESSION_DEFAULT"`).
  - Never fabricates Free/Plus/Pro or `verified: true` without explicit visible DOM evidence.
  - Never bypasses Cloudflare, CAPTCHA, or login verification — pauses and reports `challenge_required` / `login_required` for manual sign-in.
- **Duplicate Prevention**: Tracks SHA-1 prompt hashes in flight so the same prompt is never submitted twice concurrently.

---

## 3-Room AI Workforce (`/workforce`)

1. **Room 101 — Translation Room (`gemini_translator`)**:
   - Uses Gemini Free accounts to translate Chinese dialogue/hardsubs into natural Khmer drafts while preserving subtitle IDs and timestamps.
   - Reserves `acc_primary` (Gemini Pro) for Stage 2 QA when free translator workers are available.
2. **Room 102 — Pro QA Studio (`gemini_pro_reviewer`)**:
   - Reviews draft Khmer batches for meaning accuracy, cultivation terminology consistency, and timing anomalies.
3. **Room 103 — Final QA Room (`chatgpt_reviewer`)**:
   - Independent employee state and progress tracking (separate from `gemini_pro_reviewer`).
   - Pipelines Pass 2 Khmer grammar/tone polish on ChatGPT Chrome concurrently with Stage 2's next batch.
   - Enforces strict JSON validation (`validateStructuredReviewOutput`): rejects malformed JSON, duplicate IDs, or unknown/invented IDs without modifying cues.

---

## Khmer QA & Translation Data Protection

- **Deterministic Khmer QA (`backend/src/engine/khmerUtils.js`)**:
  - Checks for empty lines, untranslated CJK, Thai/Lao/Myanmar script leaks, orphan Khmer coeng (`\u17D2`), corrupt Unicode, and accidental Khmer+Latin touch typos.
  - Preserves intentional English technical terms (`DEFAULT_ALLOWED_ENGLISH_TERMS` + configurable `options.allowedEnglishTerms`) and configured `allowedChineseTerms`.
- **Cue Data Protection (`backend/src/workforce/review-validator.ts`)**:
  - Keeps `originalChinese`, `originalTranslation`, `geminiSuggestion`, `chatgptSuggestion`, `approvedCorrection`, `finalTranslation`, and `revisionHistory` separate on every cue.
  - Supports human **Approve** (`POST /api/workforce/jobs/:jobId/findings/:findingId/approve`), **Batch Approve All** (`POST /api/workforce/jobs/:jobId/findings/approve-all`), and **Revert** (`.../revert`) in `/workforce`.
  - Human-approved lines (`humanApproved: true`) are protected and will not be overwritten by later automated AI passes.

---

## Export Pipeline

From the Studio Workspace (`/`), you can run pre-export QC and export:
- **SRT, VTT, ASS and dubbing JSON** through the Studio header’s **Export** menu
- **Softsub MKV** (`Export Softsub MKV`)
- **Burned-in MP4** (`Export Burned MP4`) with optional Khmer voiceover mixing
- **9:16 Reels & Split Parts** (`Reels & Split Parts`)

---

## Quick Start

### 1. Install Dependencies
```bash
npm --prefix backend install
npm --prefix frontend install
```

### 2. Run Backend & Frontend
```bash
npm run dev
```
- **Backend (NestJS)**: `http://localhost:3456`
- **Frontend (Next.js)**: `http://localhost:3000`

### 3. Connect Your Browser Accounts
1. Open `http://localhost:3000/accounts`.
2. Launch your **Gemini** Chrome window (port `9223`) and sign into your Google account(s).
3. Choose **New QA profile** for your first ChatGPT reviewer or an additional concurrent reviewer. Sign in manually in that Chrome profile and click **Verify**.
4. Open `http://localhost:3000/workforce` to monitor Room 101 → Room 102 → Room 103 in real time and review/approve QA findings.

---

## Localizing an episode in Studio V2

1. Open **Library** in the Studio header. Create a series or movie, enter a summary and save the episode ID and summary. Save episodes in story order. Translation uses up to two earlier episode summaries.
2. Add known characters. Leave **Needs review** selected when identity, pronouns or relationships are uncertain. Confirmed characters with a Khmer name can be included in prompts.
3. Propose or import terms in **Glossary**. JSON accepts an array of up to 500 entries or an object containing a `terms` array. Each entry needs `source` and `khmer`. Optional fields include `category`, `scope` and `episode`. Approved series terms take priority over conflicting episode spellings. Resolve character conflicts before approving episode terms. Replacing a spelling in the same scope requires confirmation. Imported terms start pending.
4. Click **Use for next job** before starting translation. Choose a style and load Chinese subtitles or media. Room 101 gets adjacent dialogue and relevant series context. Room 102 checks meaning. Room 103 checks Khmer with the Chinese source available. Resolve review findings in **Workforce**. Scores are model estimates.
5. Review timing, spelling and speaker assignments before approving spoken lines. The editor shows revision history and supports restoring unprotected drafts. A lock prevents changes. Unlocking keeps any existing human approval in force. Series memory stores approved Chinese–Khmer pairs. Matches provide examples for later jobs.
6. Use **Export** for a final subtitle file or a dubbing script. Newly translated Khmer jobs and series jobs require human approval of spoken cues. A draft SRT may still be available for editing. Dubbing text is kept separately from subtitle text. Unassigned speaker fields can be empty. The JSON export does not synthesize audio.

### Recovery and storage

Open **Library → Saved jobs** to switch jobs. After a restart, inspect a paused job before choosing **Resume**. Resolve any browser sign-in, usage limit or verification notice in Chrome first. An interrupted review can be retried from Workforce. If source metadata or translation context changed, start a separate translation to preserve the earlier job.

Keep `backend/data/jobs`, `backend/data/series`, `data/uploads`, `data/outputs` and original media together in local backups. **Archive all jobs** stops active jobs and hides all jobs from the Library. Files remain on disk. Open **Library → Archives** to verify backup information and restore a job. See [V3 recovery and verification](PROGRESS-V3.md) for backup limits and manual checks.

## Running builds and tests

From the repository root, use the npm commands so backend fixtures run in a temporary workspace. Integration checks need permission to bind loopback ports.

```bash
npm test
npm --prefix backend run test:v2
npm --prefix backend run test:v3
npm --prefix backend run build
npm --prefix frontend run typecheck
npm --prefix frontend run build
```

See [V2 progress and verification](PROGRESS-V2.md) for tested scenarios, the bilingual evaluation protocol and remaining manual checks.

---

## Troubleshooting

- **ChatGPT shows `login_required` or `challenge_required`**: Open `/accounts`, click **Open** on the ChatGPT account, and complete sign-in or Cloudflare verification manually in Chrome.
- **ChatGPT model shows `WEB_SESSION_DEFAULT` or `UNKNOWN`**: This is expected when ChatGPT Web only renders a generic `"ChatGPT"` label without a specific model name in the DOM.
- **Chrome port already in use**: Close stray Chrome windows launched with `--remote-debugging-port=9223` or `9226+`, or click **Open** in `/accounts` to reattach to the running session.
- **Local CLI Usage**:
  ```bash
  npm run translate -- ./examples/sample_movie.srt --lang km
  ```
