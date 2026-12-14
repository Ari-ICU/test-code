# 🎬 Gemini Browser Router & Movie/Video Auto-Translator

Translate full movies (`.mp4`, `.mkv`, `.mov`, `.webm`) and subtitle files (`.srt`, `.vtt`, `.ass`) automatically using your **Google Gemini Web Account (`gemini.google.com`)** in a real Chrome browser — **no API key required, and no manual copy-pasting**.

---

## 🏗️ Architecture (Backend & Frontend Only)

```
gemini-router/
├── backend/                  # NestJS + TypeScript Enterprise Backend
│   ├── src/
│   │   ├── browser/          # Chrome CDP Automation & Persistent Profile
│   │   ├── translation/      # Video Pipeline (FFmpeg), Subtitle Parser & Jobs
│   │   ├── router/           # OpenAI (/v1) & Gemini (/v1beta) API Router
│   │   ├── events/           # Native WebSocket Hub (RFC 6455)
│   │   ├── engine/           # Browser controller, Subtitle parser & Video pipeline
│   │   ├── cli.js            # CLI Translation tool
│   │   └── main.ts           # NestJS Server bootstrap
│   └── test/                 # Subtitle parser unit tests
│
├── frontend/                 # Next.js 15 (App Router) + Tailwind + Motion + shadcn
│   └── src/
│       ├── app/              # Page, Layout, and Tailwind globals
│       ├── components/ui/    # shadcn-style modular components (Button, Card, Badge, Input, etc.)
│       └── lib/              # Utility functions
│
├── data/                     # Chrome profile session & translated outputs (.srt, .mkv)
├── examples/                 # Sample movie and subtitle files
├── package.json              # Monorepo root scripts
└── README.md
```

---

## 🚀 Quick Start

### 1. Install Dependencies (First time only)

```bash
# In backend
cd backend && npm install

# In frontend
cd ../frontend && npm install
```

### 2. Run Both in One Command

```bash
npm run dev
# or: npm start
```

This single command launches both concurrently:
- 📡 **NestJS Backend**: `http://localhost:3456`
- 🌐 **Next.js Frontend**: `http://localhost:3000`

Pressing `Ctrl + C` gracefully stops both services together.

---

### Alternative: Run Separately (Optional)

```bash
# Terminal 1 - Backend (NestJS on :3456)
npm run backend

# Terminal 2 - Frontend (Next.js on :3000)
npm run frontend
```

---

## ✨ Features & Capabilities

1. **Clean Minimalist Flat Design**:
   - Modern dark interface powered by Tailwind CSS, Framer Motion, and shadcn-style UI components.
   - Live Chrome browser status bar, real-time streaming progress, and live screenshot preview modal.

2. **Large 4.4GB+ Movie Optimization**:
   - **Instant Local Disk Detection**: Automatically finds the file in `Downloads`, `Desktop`, `Movies`, or `Documents` by name and size to read directly from disk in 0 seconds.
   - **Direct Disk Streaming (`upload-stream`)**: Streams multi-gigabyte video uploads chunk-by-chunk to disk, completely bypassing memory buffer limits.

3. **Auto-Chat Translation via Gemini Web Account**:
   - Connects to your native Google Chrome browser via Chrome DevTools Protocol (CDP).
   - Log into your Google account **once** — the session is permanently preserved in `./data/chrome-profile`.
   - Automatically types prompts, uploads audio/video segments, monitors streaming responses, and extracts subtitles.

4. **Multiple Translation Modes**:
   - **Auto Mode**: Extracts embedded subtitle tracks (`.mp4`, `.mkv`) via `ffmpeg` and translates them in contextual batches.
   - **Audio Mode**: Splits movie audio into `.mp3` clips, uploads each clip to Gemini Web Chat, and translates spoken dialogue directly into timecoded subtitles.
   - **Video 360p Scene Mode**: Generates lightweight video scenes for visual dialogue translation.

5. **Local OpenAI & Gemini API Router**:
   - Provides `http://localhost:3456/v1/chat/completions` (OpenAI format) and `http://localhost:3456/v1beta/models/...` (Gemini API format).
   - Use any external subtitle or translation app (Subtitle Edit, PotPlayer, VideoLingo) with your Gemini Web account.

---

## 💻 CLI Usage

You can also run batch translations directly from the CLI:

```bash
# Translate subtitle to Khmer
npm run translate -- ./examples/sample_movie.srt --lang km

# Translate a full movie file
npm run translate -- /path/to/movie.mp4 --lang km
```
