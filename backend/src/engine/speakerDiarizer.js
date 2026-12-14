/**
 * Acoustic Speaker Diarization, Voice Identity Clustering & Emotional Delivery Engine
 *
 * Groups dialogue cues across an entire Donghua episode into consistent speaker identities
 * (SPEAKER_01, SPEAKER_02, ...) using multi-band spectral envelopes + F0 statistics so every
 * character maintains a locked gender, pitch register, and vocal timbre from start to finish.
 * Also classifies per-cue emotional delivery (angry, sad, excited, surprised, whisper, serious,
 * neutral) from acoustic deviation relative to the speaker's own baseline plus dialogue cues.
 */

const VALID_EMOTIONS = new Set([
  'angry',
  'sad',
  'excited',
  'surprised',
  'whisper',
  'serious',
  'neutral'
]);

const EMOTION_PROSODY = {
  angry: {
    edgeRatePct: 8,
    edgePitchHz: 3,
    edgeVolumePct: 8,
    energyGain: 1.12,
    presenceBoostDb: 1.4,
    warmthBoostDb: 0.6,
    voxcpmStyle: 'fierce, angry, intense, sharp dramatic delivery'
  },
  sad: {
    edgeRatePct: -7,
    edgePitchHz: -4,
    edgeVolumePct: -6,
    energyGain: 0.90,
    presenceBoostDb: -0.6,
    warmthBoostDb: 1.2,
    voxcpmStyle: 'melancholic, sorrowful, gentle, slow emotional delivery'
  },
  excited: {
    edgeRatePct: 10,
    edgePitchHz: 5,
    edgeVolumePct: 6,
    energyGain: 1.09,
    presenceBoostDb: 1.2,
    warmthBoostDb: 0.2,
    voxcpmStyle: 'energetic, excited, bright, lively enthusiastic delivery'
  },
  surprised: {
    edgeRatePct: 6,
    edgePitchHz: 6,
    edgeVolumePct: 4,
    energyGain: 1.06,
    presenceBoostDb: 1.0,
    warmthBoostDb: 0.0,
    voxcpmStyle: 'shocked, surprised, urgent, raised tone'
  },
  whisper: {
    edgeRatePct: -9,
    edgePitchHz: -2,
    edgeVolumePct: -16,
    energyGain: 0.78,
    presenceBoostDb: 0.5,
    warmthBoostDb: -0.8,
    voxcpmStyle: 'soft, hushed, secretive, quiet whispering tone'
  },
  serious: {
    edgeRatePct: -2,
    edgePitchHz: -3,
    edgeVolumePct: 0,
    energyGain: 1.0,
    presenceBoostDb: 0.4,
    warmthBoostDb: 1.0,
    voxcpmStyle: 'calm, grave, composed, authoritative serious tone'
  },
  neutral: {
    edgeRatePct: 2,
    edgePitchHz: 0,
    edgeVolumePct: 0,
    energyGain: 1.0,
    presenceBoostDb: 0.0,
    warmthBoostDb: 0.0,
    voxcpmStyle: 'natural, clear, expressive conversational delivery'
  }
};

function normalizeEmotionTag(raw) {
  if (!raw) return null;
  const s = String(raw).trim().toLowerCase();
  if (VALID_EMOTIONS.has(s)) return s;
  if (/ang|fury|rage|shout|yell|fierce|ខឹង|កំហឹង/.test(s)) return 'angry';
  if (/sad|cry|grief|sorrow|mourn|weep|សោក|យំ/.test(s)) return 'sad';
  if (/excit|joy|happy|cheer|triumph|រំភើប|សប្បាយ/.test(s)) return 'excited';
  if (/surpris|shock|gasp|astonish|ភ្ញាក់ផ្អើល/.test(s)) return 'surprised';
  if (/whisper|hush|murmur|quiet|secret|ខ្សឹប/.test(s)) return 'whisper';
  if (/serious|calm|cold|solemn|grave|stern|ម៉ឺងម៉ាត់/.test(s)) return 'serious';
  if (/neutral|normal|ធម្មតា/.test(s)) return 'neutral';
  return null;
}

/**
 * Extract 5-band log-energy spectral envelope + zero-crossing rate from a 16kHz mono Int16 PCM slice.
 */
function extractSpectralEmbedding(pcmBuf, startSample, endSample, sampleRate = 16000) {
  const totalSamples = Math.floor(pcmBuf.length / 2);
  const s0 = Math.max(0, Math.min(totalSamples - 1, startSample));
  const s1 = Math.max(s0, Math.min(totalSamples, endSample));
  const len = s1 - s0;
  if (len < 400) return null;

  // 4 cascaded 1-pole IIR lowpass filters splitting into 5 perceptual vocal bands:
  // B0: <240Hz (chest/fundamental), B1: 240-620Hz (lower formants),
  // B2: 620-1350Hz (vowel body), B3: 1350-2900Hz (presence/timbre), B4: >2900Hz (air/sibilance)
  const a0 = Math.exp((-2 * Math.PI * 240) / sampleRate);
  const a1 = Math.exp((-2 * Math.PI * 620) / sampleRate);
  const a2 = Math.exp((-2 * Math.PI * 1350) / sampleRate);
  const a3 = Math.exp((-2 * Math.PI * 2900) / sampleRate);

  let lp0 = 0;
  let lp1 = 0;
  let lp2 = 0;
  let lp3 = 0;
  const e = [0, 0, 0, 0, 0];
  let zc = 0;
  let prev = pcmBuf.readInt16LE(s0 * 2);

  for (let i = s0; i < s1; i++) {
    const x = pcmBuf.readInt16LE(i * 2);
    if ((x >= 0 && prev < 0) || (x < 0 && prev >= 0)) zc++;
    prev = x;

    lp0 = (1 - a0) * x + a0 * lp0;
    lp1 = (1 - a1) * x + a1 * lp1;
    lp2 = (1 - a2) * x + a2 * lp2;
    lp3 = (1 - a3) * x + a3 * lp3;

    const b0 = lp0;
    const b1 = lp1 - lp0;
    const b2 = lp2 - lp1;
    const b3 = lp3 - lp2;
    const b4 = x - lp3;

    e[0] += b0 * b0;
    e[1] += b1 * b1;
    e[2] += b2 * b2;
    e[3] += b3 * b3;
    e[4] += b4 * b4;
  }

  const totalE = Math.max(1, e[0] + e[1] + e[2] + e[3] + e[4]);
  const bandFracs = e.map((v) => v / totalE);
  const zcr = zc / len;
  return { bandFracs, zcr };
}

/**
 * Compute weighted acoustic distance between two speaker feature vectors.
 * Strongly separates male vs female vocal registers while clustering the same character
 * even when their emotion shifts pitch slightly.
 */
function speakerFeatureDistance(a, b) {
  if (!a || !b) return Infinity;
  // Log-pitch distance (semitone-like scale): 12 semitones = ln(2) ~= 0.693
  const logF0Diff = Math.abs(Math.log(a.f0Hz / b.f0Hz));
  // Cross-gender penalty unless both are right on the ambiguous 158..178Hz boundary
  const genderMismatch =
    a.gender !== b.gender && !(Math.min(a.f0Hz, b.f0Hz) >= 156 && Math.max(a.f0Hz, b.f0Hz) <= 180)
      ? 1.25
      : 0;

  let specSq = 0;
  const fa = a.bandFracs || [0.3, 0.25, 0.2, 0.15, 0.1];
  const fb = b.bandFracs || [0.3, 0.25, 0.2, 0.15, 0.1];
  for (let i = 0; i < 5; i++) {
    const d = (fa[i] || 0) - (fb[i] || 0);
    specSq += d * d;
  }
  const specDist = Math.sqrt(specSq);
  const zcrDist = Math.abs((a.zcr || 0.1) - (b.zcr || 0.1));

  return logF0Diff * 2.4 + specDist * 1.9 + zcrDist * 1.1 + genderMismatch;
}

/**
 * Agglomerative hierarchical speaker clustering (average linkage).
 * Assigns stable speaker IDs (SPEAKER_01 .. SPEAKER_K) and computes a canonical
 * locked voice profile per speaker so character voices stay consistent across the episode.
 */
function clusterSpeakers(cueFeatures, options = {}) {
  const maxSpeakers = Math.max(2, Math.min(12, Number(options.maxSpeakers) || 8));
  const mergeThreshold = Number(options.mergeThreshold) || 0.52;

  const validIndices = [];
  for (let i = 0; i < cueFeatures.length; i++) {
    if (cueFeatures[i] && Number.isFinite(cueFeatures[i].f0Hz)) {
      validIndices.push(i);
    }
  }

  if (validIndices.length === 0) {
    return {
      speakerIds: cueFeatures.map(() => 'SPEAKER_01'),
      speakers: {
        SPEAKER_01: {
          speakerId: 'SPEAKER_01',
          gender: 'male',
          f0Hz: 124,
          warmthDb: 1.2,
          bodyDb: 0.5,
          presenceDb: 1.5,
          medianRms: 1800,
          label: 'Male Hero',
          cueCount: cueFeatures.length
        }
      }
    };
  }

  // Respect explicit speaker name hints if provided by LLM/user on cues
  const namedGroups = new Map();
  const unnamedIndices = [];
  for (const idx of validIndices) {
    const hint = cueFeatures[idx].speakerHint
      ? String(cueFeatures[idx].speakerHint).trim().toLowerCase()
      : '';
    if (hint && hint !== 'unknown' && hint !== 'narrator') {
      if (!namedGroups.has(hint)) namedGroups.set(hint, []);
      namedGroups.get(hint).push(idx);
    } else {
      unnamedIndices.push(idx);
    }
  }

  // Initialize clusters: one per unnamed cue, plus one per named speaker group
  const clusters = [];
  for (const [nameHint, members] of namedGroups.entries()) {
    clusters.push({ members: [...members], nameHint, locked: true });
  }
  for (const idx of unnamedIndices) {
    clusters.push({ members: [idx], nameHint: null, locked: false });
  }

  const clusterCentroid = (cl) => {
    const f0s = cl.members.map((i) => cueFeatures[i].f0Hz).sort((a, b) => a - b);
    const medianF0 = f0s[Math.floor(f0s.length / 2)];
    const bands = [0, 0, 0, 0, 0];
    let zcrSum = 0;
    for (const i of cl.members) {
      const bf = cueFeatures[i].bandFracs || [0.3, 0.25, 0.2, 0.15, 0.1];
      for (let b = 0; b < 5; b++) bands[b] += bf[b] || 0;
      zcrSum += cueFeatures[i].zcr || 0.1;
    }
    const n = cl.members.length;
    return {
      f0Hz: medianF0,
      gender: medianF0 < 168 ? 'male' : 'female',
      bandFracs: bands.map((v) => v / n),
      zcr: zcrSum / n
    };
  };

  // Iteratively merge closest pair of clusters until threshold or maxSpeakers reached
  while (clusters.length > 1) {
    let bestI = -1;
    let bestJ = -1;
    let bestDist = Infinity;
    const centroids = clusters.map(clusterCentroid);

    for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        // Never merge two differently named explicit speakers
        if (clusters[i].locked && clusters[j].locked) continue;
        const d = speakerFeatureDistance(centroids[i], centroids[j]);
        if (d < bestDist) {
          bestDist = d;
          bestI = i;
          bestJ = j;
        }
      }
    }

    const mustMergeForCap = clusters.length > maxSpeakers && bestDist < 1.15;
    if (bestI === -1 || (bestDist > mergeThreshold && !mustMergeForCap)) {
      break;
    }

    clusters[bestI].members.push(...clusters[bestJ].members);
    if (!clusters[bestI].nameHint && clusters[bestJ].nameHint) {
      clusters[bestI].nameHint = clusters[bestJ].nameHint;
      clusters[bestI].locked = clusters[bestJ].locked;
    }
    clusters.splice(bestJ, 1);
  }

  // Sort clusters by descending frequency so SPEAKER_01 is the protagonist / most frequent speaker
  clusters.sort((a, b) => b.members.length - a.members.length);

  const speakerIds = new Array(cueFeatures.length).fill(null);
  const speakers = {};

  clusters.forEach((cl, cIdx) => {
    const spkId = `SPEAKER_${String(cIdx + 1).padStart(2, '0')}`;
    const members = cl.members;
    const f0s = members.map((i) => cueFeatures[i].f0Hz).sort((a, b) => a - b);
    const rmsVals = members.map((i) => cueFeatures[i].rms || 1200).sort((a, b) => a - b);
    const medianF0 = Math.max(84, Math.min(295, Math.round(f0s[Math.floor(f0s.length / 2)])));
    const medianRms = Math.max(350, rmsVals[Math.floor(rmsVals.length / 2)]);
    const gender = medianF0 < 168 ? 'male' : 'female';

    const avg = (fn) =>
      Number((members.reduce((s, i) => s + (Number(fn(cueFeatures[i])) || 0), 0) / members.length).toFixed(1));

    let label = gender === 'male' ? 'Male' : 'Female';
    if (medianF0 <= 106) label = 'Deep Elder';
    else if (medianF0 <= 142) label = 'Male Hero';
    else if (medianF0 < 168) label = 'Young Male';
    else if (medianF0 <= 215) label = 'Female';
    else label = 'Young Female';

    speakers[spkId] = {
      speakerId: spkId,
      nameHint: cl.nameHint || undefined,
      gender,
      f0Hz: medianF0,
      warmthDb: avg((f) => f.warmthDb),
      bodyDb: avg((f) => f.bodyDb),
      presenceDb: avg((f) => f.presenceDb),
      medianRms,
      label,
      cueCount: members.length
    };

    for (const mIdx of members) {
      speakerIds[mIdx] = spkId;
    }
  });

  // Assign any unvoiced cues to the nearest neighboring speaker
  for (let i = 0; i < speakerIds.length; i++) {
    if (speakerIds[i]) continue;
    for (let d = 1; d <= 6; d++) {
      if (i - d >= 0 && speakerIds[i - d]) {
        speakerIds[i] = speakerIds[i - d];
        break;
      }
      if (i + d < speakerIds.length && speakerIds[i + d]) {
        speakerIds[i] = speakerIds[i + d];
        break;
      }
    }
    if (!speakerIds[i]) speakerIds[i] = 'SPEAKER_01';
  }

  return { speakerIds, speakers };
}

/**
 * Classify per-cue emotional delivery from:
 *  1) explicit emotion tag (e.g. from Gemini `EMO:` annotation)
 *  2) acoustic intensity & pitch deviation relative to the speaker's own cluster baseline
 *  3) Chinese source & Khmer translation punctuation/lexicon cues
 */
function detectCueEmotion(cue, rawFeat, speakerProfile) {
  const explicit = normalizeEmotionTag(cue?.emotion);
  if (explicit) return explicit;

  const src = String(cue?.text || '');
  const km = String(cue?.translatedText || '');
  const combined = `${src} ${km}`;

  const relEnergy =
    rawFeat && speakerProfile?.medianRms
      ? rawFeat.rms / Math.max(300, speakerProfile.medianRms)
      : 1.0;
  const f0Ratio =
    rawFeat && speakerProfile?.f0Hz
      ? rawFeat.f0Hz / Math.max(80, speakerProfile.f0Hz)
      : 1.0;

  const hasExclaim = /[!！]/.test(combined);
  const hasQuestion = /[?？]/.test(combined);
  const hasEllipsis = /\.{3}|…|——/.test(combined);

  // Whisper / hushed delivery
  if (
    relEnergy < 0.62 ||
    /(?:小声|低声|轻声|悄悄|嘘|ខ្សឹប|តិចៗ)/.test(combined)
  ) {
    return 'whisper';
  }

  // Angry / battle shout
  if (
    /(?:放肆|找死|受死|混账|该死|可恶|滚|杀|破|碎|孽畜|ថ្លើមធំ|រកស្លាប់|សម្លាប់|កំទេច|អាមនុស្ស|ឆ្កួត)/.test(combined) ||
    (hasExclaim && relEnergy >= 1.24)
  ) {
    return 'angry';
  }

  // Surprised / shocked
  if (
    /(?:什么[！!？?]|不可能|怎么可能|难道|居然|竟然|竟敢|មិនអាចទៅរួច|ម៉េចនឹងអាច|អីគេ|ស្មានមិនដល់)/.test(combined) ||
    (hasQuestion && hasExclaim) ||
    (hasQuestion && f0Ratio >= 1.14)
  ) {
    return 'surprised';
  }

  // Sad / grieving
  if (
    /(?:对不起|抱歉|别死|不要死|原谅|救命|可怜|泪|哭|សុំទោស|កុំស្លាប់|ទឹកភ្នែក|សោកស្តាយ|អាណិត)/.test(combined) ||
    (hasEllipsis && relEnergy < 0.85)
  ) {
    return 'sad';
  }

  // Excited / triumphant
  if (
    /(?:太好了|赢了|成功了|终于|哈哈|厉害|ឈ្នះហើយ|ជោគជ័យ|អស្ចារ្យ|ល្អណាស់|ហាហា)/.test(combined) ||
    (hasExclaim && f0Ratio >= 1.10 && relEnergy >= 1.08)
  ) {
    return 'excited';
  }

  // Serious / authoritative cultivation discourse
  if (
    /(?:本座|老夫|天道|因果|法则|宗门|长老|前辈|ព្រឹទ្ធាចារ្យ|មាគ៌ា|កម្មផល|និកាយ)/.test(combined) ||
    (f0Ratio <= 0.94 && !hasExclaim)
  ) {
    return 'serious';
  }

  return 'neutral';
}

function getEmotionProsody(emotion) {
  const key = normalizeEmotionTag(emotion) || 'neutral';
  return { emotion: key, ...(EMOTION_PROSODY[key] || EMOTION_PROSODY.neutral) };
}

/**
 * Build a natural VoxCPM2 voice-design instruction combining speaker archetype + emotion.
 */
function buildVoxcpmInstruct(profile = {}, emotion = 'neutral') {
  const genderWord = profile?.gender === 'female' ? 'female' : 'male';
  const label = String(profile?.label || '').toLowerCase();
  let persona = `Cambodian ${genderWord} Donghua voice actor`;
  if (label.includes('elder')) persona = 'deep, seasoned elder Cambodian male Donghua voice actor';
  else if (label.includes('young male')) persona = 'youthful, clear Cambodian male Donghua voice actor';
  else if (label.includes('male hero')) persona = 'strong, resonant Cambodian male Donghua hero voice actor';
  else if (label.includes('young female')) persona = 'bright, youthful Cambodian female Donghua voice actress';
  else if (genderWord === 'female') persona = 'warm, expressive Cambodian female Donghua voice actress';

  const prosody = getEmotionProsody(emotion);
  return `A ${persona} with ${prosody.voxcpmStyle}`;
}

module.exports = {
  VALID_EMOTIONS,
  EMOTION_PROSODY,
  normalizeEmotionTag,
  extractSpectralEmbedding,
  speakerFeatureDistance,
  clusterSpeakers,
  detectCueEmotion,
  getEmotionProsody,
  buildVoxcpmInstruct
};
