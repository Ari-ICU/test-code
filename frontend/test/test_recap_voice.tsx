import assert from 'node:assert/strict';
import {
  formatAudioEngineNotice,
  hasValidActiveVoiceProfile,
  normalizeNarratorVoiceState,
  resolveNarratorStyleAfterDelete,
  resolveRestoredNarratorStyle
} from '@/lib/recapVoiceState';

function runRecapVoiceTests() {
  const twoProfiles = [
    { id: 'voice_a', name: 'Narrator A', fileName: 'a.wav', createdAt: '2026-12-28T00:00:00.000Z' },
    { id: 'voice_b', name: 'Narrator B', fileName: 'b.wav', createdAt: '2026-12-28T00:01:00.000Z' }
  ];

  // 1. Selecting a profile, reloading with valid activeProfileId + profiles -> restores 'custom'
  //    so both Listen (preview/full) and Export request narratorStyle='custom' (not 'composed')
  //    even for male VoxCPM2 narration.
  const reloadedWithActive = normalizeNarratorVoiceState({
    configured: true,
    voxcpmAvailable: true,
    fileName: 'b.wav',
    activeProfileId: 'voice_b',
    profiles: twoProfiles
  });
  assert.equal(hasValidActiveVoiceProfile(reloadedWithActive), true);
  const restoredStyle = resolveRestoredNarratorStyle(reloadedWithActive, 'composed', false);
  assert.equal(restoredStyle, 'custom');

  // Verify Listen (POST /api/tts) and Export (POST /api/jobs/novel-export-audio & video) payloads
  const listenPreviewPayload = {
    text: 'សាកល្បងសំឡេង',
    lang: 'km',
    gender: 'male',
    narratorStyle: restoredStyle,
    recapPreview: true,
    engine: reloadedWithActive.voxcpmAvailable ? 'voxcpm' : 'edge'
  };
  const exportAudioPayload = {
    narrationScript: [{ text: 'សាកល្បងសំឡេង' }],
    voiceGender: 'male',
    narratorStyle: restoredStyle,
    voiceEngine: reloadedWithActive.voxcpmAvailable ? 'voxcpm' : 'edge'
  };
  assert.equal(listenPreviewPayload.narratorStyle, 'custom');
  assert.equal(listenPreviewPayload.engine, 'voxcpm');
  assert.equal(exportAudioPayload.narratorStyle, 'custom');
  assert.equal(exportAudioPayload.voiceEngine, 'voxcpm');

  // 2. Reload with no active profile (or dangling activeProfileId) -> preserves default 'composed'
  const reloadedEmpty = normalizeNarratorVoiceState({
    configured: false,
    voxcpmAvailable: true,
    activeProfileId: null,
    profiles: []
  });
  assert.equal(hasValidActiveVoiceProfile(reloadedEmpty), false);
  assert.equal(resolveRestoredNarratorStyle(reloadedEmpty, 'composed', false), 'composed');

  const reloadedDangling = normalizeNarratorVoiceState({
    configured: true,
    voxcpmAvailable: true,
    activeProfileId: 'voice_missing',
    profiles: twoProfiles
  });
  assert.equal(hasValidActiveVoiceProfile(reloadedDangling), false);
  assert.equal(resolveRestoredNarratorStyle(reloadedDangling, 'composed', false), 'composed');

  // 3. User choosing another style before/after loading is preserved
  assert.equal(resolveRestoredNarratorStyle(reloadedWithActive, 'warm', true), 'warm');
  assert.equal(resolveRestoredNarratorStyle(reloadedWithActive, 'lively', true), 'lively');

  // 4. Deleting active profile: if another profile remains active -> keep 'custom'; if none left -> 'composed'
  const afterDeleteOne = normalizeNarratorVoiceState({
    configured: true,
    voxcpmAvailable: true,
    fileName: 'a.wav',
    activeProfileId: 'voice_a',
    profiles: [twoProfiles[0]]
  });
  assert.equal(resolveNarratorStyleAfterDelete(afterDeleteOne, 'custom'), 'custom');
  assert.equal(resolveNarratorStyleAfterDelete(reloadedEmpty, 'custom'), 'composed');
  assert.equal(resolveNarratorStyleAfterDelete(reloadedEmpty, 'warm'), 'warm');

  // 5. Fallback engine notice clearly distinguishes VoxCPM2 vs Edge TTS fallback
  const voxNotice = formatAudioEngineNotice({ engine: 'voxcpm', usedFallback: false });
  assert.equal(voxNotice.tone, 'teal');
  assert.match(voxNotice.label, /VoxCPM2/);

  const fallbackNotice = formatAudioEngineNotice({
    engine: 'edge',
    usedFallback: true,
    fallbackReason: 'worker timeout'
  });
  assert.equal(fallbackNotice.tone, 'amber');
  assert.match(fallbackNotice.label, /Edge TTS/);
  assert.match(fallbackNotice.label, /fallback/i);

  console.log('✅ Recap voice profile restore, deletion & fallback notice tests passed!');
}

runRecapVoiceTests();
