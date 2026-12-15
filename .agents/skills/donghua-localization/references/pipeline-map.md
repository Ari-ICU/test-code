# Verified Backend Pipeline Map

Every function listed below is an **actual exported symbol** verified in this repository. Do not document internal unexported helpers as public APIs.

| Stage | Module | Verified Exports |
| :--- | :--- | :--- |
| 1. Source Probe & Chunking | `backend/src/engine/videoPipeline.js` | `probeVideoFile`, `extractEmbeddedSubtitle`, `splitVideoMediaIntoChunks` |
| 2. Subtitle Parsing & Validation | `backend/src/engine/subtitleParser.js` | `parseTimeToMs`, `formatMsToSrtTime`, `formatMsToVttTime`, `normalizeCueWindow`, `parseSubtitles`, `formatCuesToSrt`, `formatCuesToVtt`, `parseBatchTranslationResponse`, `shiftCuesWithOffset`, `validateSubtitleContent`, `validateSrtContent`, `validateVttContent` |
| 3. ASR & Hardsub Extraction | `backend/src/engine/whisperAligner.js`, `hardsubAligner.js` | `getWhisperPaths`, `parseWhisperJsonWithWords`, `extractVoiceTimeline`, `refineWhisperCuesWithVad`, `getChunkVoiceAnchors`, `snapChunkCuesToVoiceAnchors`, `ensureHardsubOcrBinary`, `extractHardsubTimeline`, `alignChunkWithHardsubs` |
| 4. Glossary & Translation | `backend/src/engine/videoPipeline.js`, `khmerUtils.js` | `extractEpisodeGlossaryViaBrowser`, `parseEpisodeGlossaryResponse`, `mergeMovieContextWithGlossary`, `buildMasterChunkAnchors`, `parseAnchorLockedChunkResponse`, `translateSubtitleCuesViaBrowser`, `ensureAllCuesTranslated`, `polishSubtitlesViaBrowser`, `normalizeKhmerUnicode`, `cleanTranslatedSubtitleText`, `detectTranslationIssues`, `isSoundEffectCue` |
| 5. AI Workforce & Deterministic Timing | `backend/src/workforce/workforce.service.ts`, `timestamp-validator.ts`, `gemini-account-detection.service.ts` | `WorkforceService`, `GeminiAccountDetectionService`, `auditCuesTimestampQa`, `validateTimestampProposal` |
| 6. Speaker Diarization & Emotion | `backend/src/engine/speakerDiarizer.js`, `voiceCloner.js` | `VALID_EMOTIONS`, `EMOTION_PROSODY`, `normalizeEmotionTag`, `extractSpectralEmbedding`, `speakerFeatureDistance`, `clusterSpeakers`, `detectCueEmotion`, `getEmotionProsody`, `buildVoxcpmInstruct`, `extractCueVoiceProfiles` |
| 7. Khmer Voice Dubbing | `backend/src/engine/voiceCloner.js`, `voxcpmTts.js` | `detectLocalVoiceCloner`, `synthesizeNaturalHumanVoice`, `cloneVoiceToCharacterProfile`, `isVoxcpmAvailable`, `synthesizeVoxcpm`, `shutdownVoxcpm` |
| 8. Vocal Removal & SFX/BGM | `backend/src/engine/vocalRemover.js` | `detectAiSeparator`, `probeAudioStream`, `detectSileroVadIntervals`, `extractCleanSfxTrack` |
| 9. Dub Sync, Mixing & Burn-in | `backend/src/engine/subBurner.js`, `videoPipeline.js` | `cleanSpeechForTts`, `trimPcmSilence`, `buildAtempoChain`, `decodeMp3ToFittedPcm`, `alignCuesToDubbedPlacements`, `buildVoiceoverWavTrack`, `mixVoiceoverWithSfx`, `burnSubtitlesIntoVideo`, `muxSubtitlesIntoVideo` |
| 10. Pre-Export Quality Control | `backend/src/engine/qualityControl.js` | `parseGlossaryEntries`, `autoRepairCuesForExport`, `analyzeWavClipping`, `validateAudioSegments`, `runFullQualityControl` |
| 11. NestJS API & Job Lifecycle | `backend/src/translation/translation.service.ts`, `translation.controller.ts` | Job management, `POST /api/jobs/:jobId/quality-check`, `POST /api/jobs/:jobId/align-voice`, `POST /api/jobs/:jobId/polish-translation`, `POST /api/jobs/:jobId/mux-video` |
