# ដ្យាក្រាមដំណើរការ Pipeline និងលទ្ធផលជួសជុល (Donghua Studio)

## 1. ដ្យាក្រាមលំហូរការងារ End-to-End (ជាមួយពេលវេលាជាក់ស្ដែង)

```mermaid
flowchart TD
    S1["1. FFmpeg Split & Probe (~4s)\nកាត់សំឡេងជា 150s chunks"] --> S2["2. Hardsub OCR 8fps (~2 នាទី)\nApple Vision Async (លែង freeze server)"]
    S2 --> S3["3. Whisper ASR + Silero VAD (~1.5 នាទី)\nចាប់សំឡេងនិយាយពិត + ច្រោះ YouTube hallucination"]
    S3 --> S4["4. Master Anchor Builder (~1s)\nគ្មាន split-dup · គ្មាន Kana noise · គ្មាន overshoot"]
    S4 --> S5["5. Episode Glossary + Gemini Translate (~6 នាទី)\n2 Accounts Parallel · លុប SKIP/រំលង 100%"]
    S5 --> S6["6. Missing Speech Rescan (~2-3 នាទី)\nកែថ្មី: minGap 350ms + 3 Workers Parallel"]
    S6 --> S7["7. Auto-Timestamp Sync & Duplicate Check (~10s)\nforceReload: true ការពារ SPA error"]
    S7 --> S8["8. Gemini Pro QA Review (~10-15 នាទី)\nforceReload: true + 45s stall guard (លែងគាំង 180s)"]
    S8 --> S9["9. ChatGPT Final QA (ជម្រើសបន្ថែម)\nអាចបិទបានដើម្បីលឿនជាងមុន 2 ដង"]
    S9 --> S10["10. QC Gate & Export\nSRT / VTT / Softsub MKV / Burned MP4"]
```

---

## 2. ដ្យាក្រាមបញ្ហា → ការជួសជុល → លទ្ធផល

```mermaid
flowchart LR
    P1["បញ្ហា 1: បកប្រែជាន់គ្នា 2-3 ដង\n(Split-half echoes)"] --> F1["កែ buildMasterChunkAnchors\nពិនិត្យ midpoint + nonDupWhisper"]
    F1 --> R1["Ep 1: 8 -> 0\n171.mp4: 1"]

    P2["បញ្ហា 2: ពាក្យ SKIP/រំលង\nនិងអក្សរជប៉ុន noise"] --> F2["បន្ថែម Kana filter +\nKHMER_SKIP_RE"]
    F2 --> R2["Ep 1: 3 -> 0\n171.mp4: 0"]

    P3["បញ្ហា 3: លើសនាទីសំឡេងនិយាយ\n(+1s ដល់ +6.3s)"] --> F3["កែ Math.min(vadEnd, maxDur)\n+ កាត់ endMs លើស >550ms"]
    F3 --> R3["Ep 1: 32 -> 1 (-97%)\n171.mp4: 0"]

    P4["បញ្ហា 4: Gemini Pro គាំង\nThinking... 180-300s"] --> F4["បើក forceReload: true +\n45s zombie Thinking timeout"]
    F4 --> R4["Batch 22/27 ជាប់ក្នុង 26.6s\n0 batch stall"]

    P5["បញ្ហា 5: Server Freeze &\nRescan យឺត (13 នាទី)"] --> F5["Async Vision OCR +\nminGap 350ms + 3x parallel"]
    F5 --> R5["Server លែង freeze\nRescan លឿនជាងមុន ~5x"]
```

---

## 3. តារាងលទ្ធផលតេស្តជាក់ស្ដែង

| ម៉ែត្រវាស់គុណភាព | Fierce Sabre Ep 1 (មុនកែ) | Fierce Sabre Ep 1 (ក្រោយកែ) | 171.mp4 (រឿងថ្មី) |
|---|---:|---:|---:|
| បន្ទាត់បកប្រែសរុប | 350 | 357 | **380 (100%)** |
| បន្ទាត់កាត់ជាន់គ្នា (Split Duplicates) | 4 (+8 echo) | **0** | **1** |
| ពាក្យ `SKIP` / `រំលង` & Kana Noise | 3 | **0** | **0** |
| ជាន់ម៉ោងគ្នា (Timestamp Overlaps) | 1 | **0** | **0** |
| លើសនាទីសំឡេងនិយាយ (`>550ms`) | 32 (max 6.3s) | **1 (max 0.89s)** | **0** |
| Gemini Pro Review Stall | គាំង 180s+ | **26.6s / batch** | **0 failed batch** |
| Backend Build & Unit Tests | — | ជាប់ទាំងអស់ (`72/72` + `19/19` + `7/7`) | ជាប់ទាំងអស់ |
