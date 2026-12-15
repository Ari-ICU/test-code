# Donghua Localization Studio (Gemini Browser + ChatGPT Chrome Browser)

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
│   │   │   ├── qualityControl.js     # Pre-export QC gate & auto-repair
│   │   │   └── subBurner.js          # SRT/VTT/MKV/MP4/9:16 export & voiceover mixing
│   │   ├── workforce/
│   │   │   ├── workforce.service.ts  # 3-Stage AI Workforce orchestration & live WebSocket events
│   │   │   ├── review-validator.ts   # Strict JSON review validator & cue data protection
│   │   │   ├── timestamp-validator.ts# Deterministic timestamp proposal validation
│   │   │   └── model-classifier.ts   # Live Gemini model & tier classification
│   │   ├── translation/              # Job management, inline cue editing & export endpoints
│   │   ├── router/                   # Local OpenAI (/v1) & Gemini (/v1beta) proxy endpoints
│   │   └── events/                   # Native WebSocket Hub (RFC 6455)
│   └── test/                         # Unit & integration tests (node:test)
├── frontend/                         # Next.js App Router + Tailwind + Framer Motion (:3000)
│   └── src/
│       ├── app/
│       │   ├── page.tsx              # Studio Workspace (player, timeline, subtitle editor, exports)
│       │   ├── workforce/page.tsx    # 3-Room AI Workforce dashboard & human QA approval UI
│       │   └── accounts/page.tsx     # Gemini & ChatGPT Chrome account pool manager
│       ├── components/studio/        # WorkforceOfficeScene (3 rooms), SubtitleEditor, Timeline
│       └── services/                 # Centralized API client (auth, accounts, browser, workforce, jobs)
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
  - Supports human **Approve** (`POST /api/workforce/jobs/:jobId/findings/:findingId/approve`) and **Revert** (`.../revert`) in `/workforce`.
  - Human-approved lines (`humanApproved: true`) are protected and will not be overwritten by later automated AI passes.

---

## Export Pipeline

From the Studio Workspace (`/`), you can run pre-export QC and export:
- **SRT / VTT** subtitle files (`Download SRT`)
- **Softsub MKV** (`Export Softsub MKV`)
- **Burned-in MP4** (`Export Burned MP4`) with optional Khmer voiceover mixing
- **9:16 Reels & Split Parts** (`Reels & Split Parts`)

---

## Quick Start

### 1. Install Dependencies
```bash
cd backend && npm install
cd ../frontend && npm install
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
3. Add a **ChatGPT (QA)** account — it opens in its own isolated Chrome profile (port `9226+`). Sign in manually (including any human verification / Cloudflare prompt).
4. Open `http://localhost:3000/workforce` to monitor Room 101 → Room 102 → Room 103 in real time and review/approve QA findings.

---

## Running Build & Tests

```bash
# Build NestJS backend
npm --prefix backend run build

# Run backend unit & integration tests
node --test backend/test/workforce-chatgpt.test.js

# Type-check Next.js frontend
./frontend/node_modules/.bin/tsc -p frontend/tsconfig.json --noEmit
```

---

## Troubleshooting

- **ChatGPT shows `login_required` or `challenge_required`**: Open `/accounts`, click **Open** on the ChatGPT account, and complete sign-in or Cloudflare verification manually in Chrome.
- **ChatGPT model shows `WEB_SESSION_DEFAULT` or `UNKNOWN`**: This is expected when ChatGPT Web only renders a generic `"ChatGPT"` label without a specific model name in the DOM.
- **Chrome port already in use**: Close stray Chrome windows launched with `--remote-debugging-port=9223` or `9226+`, or click **Open** in `/accounts` to reattach to the running session.
- **Local CLI Usage**:
  ```bash
  npm run translate -- ./examples/sample_movie.srt --lang km
  ```
