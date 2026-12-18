// No user paths, sessions or model calls. --media adds low-frame-rate FFmpeg fixtures.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { runFullQualityControl } = require('../src/engine/qualityControl');
const { formatCuesToSrt, formatCuesToVtt, validateSrtContent, validateVttContent, parseSubtitles } = require('../src/engine/subtitleParser');
const { probeVideoFile, muxSubtitlesIntoVideo, extractEmbeddedSubtitle } = require('../src/engine/videoPipeline');

const episodeGlossary = Array.from({ length: 90 }, (_, i) => '术语'+i+' -> ពាក្យ'+i).join('\n');
function measure(minutes) {
  const cues = Array.from({ length: minutes * 20 }, (_, i) => ({
    index: 11 + i, startMs: i * 3000, endMs: i * 3000 + 2250,
    text: i % 2 ? '你去哪儿？' : '快走！',
    translatedText: i % 2 ? 'អ្នកទៅណា?' : 'ឆាប់ទៅ!', humanApproved: true
  }));
  const voiceTimeline = {vadSegments: cues.map(c => ({startMs:c.startMs, endMs:c.endMs}))};
  const times = [];
  let srt, vtt;
  for (let trial = 0; trial < 4; trial++) {
    const start = performance.now();
    const qc = runFullQualityControl(cues, {episodeGlossary, voiceTimeline});
    assert.ok(qc.passed && !qc.checks.dialogueIntegrity.uncoveredVadCount);
    srt = formatCuesToSrt(cues,{stableIds:true});
    vtt = formatCuesToVtt(cues,{stableIds:true});
    for (const check of [validateSrtContent(srt),validateVttContent(vtt)]) {
      assert.equal(check.cueCount,cues.length);
      assert.ok(check.valid);
    }
    if (trial > 0) times.push(performance.now()-start);
  }
  const metrics = {minutes, cues: cues.length, medianMs: Number(times.sort((a,b)=>a-b)[1].toFixed(2)),
    combinedBytes: Buffer.byteLength(srt)+Buffer.byteLength(vtt), processRssMiB: Math.round(process.memoryUsage().rss/1048576)};
  return {metrics,srt,cues};
}

async function checkMedia(minutes, srt, cues) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'studio-measure-'));
  const video = path.join(dir,'original.mp4'), track = path.join(dir,'subtitle.srt');
  const out = path.join(dir,'embedded.mkv'), extracted = path.join(dir,'extracted.srt');
  try {
    fs.writeFileSync(track,srt,{encoding:'utf8',flag:'wx'});
    const duration = minutes*60;
    execFileSync('ffmpeg',['-v','error','-f','lavfi','-i','color=c=navy:s=160x90:r=1',
      '-f','lavfi','-i','anullsrc=r=8000:cl=mono','-t',String(duration),'-c:v','libx264','-preset','ultrafast',
      '-threads','1','-g','15','-c:a','aac','-b:a','16k',video],{timeout:120000});
    const start = performance.now();
    await muxSubtitlesIntoVideo(video,track,out,'km');
    const muxMs = Math.round(performance.now()-start);
    const probe = await probeVideoFile(out);
    assert.ok(probe.hasVideo && probe.audioStreams.length===1 && probe.subtitleStreams.length===1);
    assert.equal(probe.subtitleStreams[0].language,'khm');
    assert.ok(Math.abs(probe.durationSec-duration)<0.25);
    await extractEmbeddedSubtitle(out,extracted);
    const body = fs.readFileSync(extracted,'utf8');
    assert.ok(validateSrtContent(body).valid);
    const recovered = parseSubtitles(body);
    assert.equal(recovered.length,cues.length);
    // Containers may shift all tracks for AAC encoder priming. Check against the video clock.
    // Matroska stream.start_time may be rounded to whole frames at 1 fps.
    // Compare against the presentation time of the first decoded video frame.
    const frames = JSON.parse(execFileSync('ffprobe',['-v','error','-select_streams','v:0',
      '-read_intervals','%+#8','-show_entries','frame=best_effort_timestamp_time','-of','json',out],{encoding:'utf8'}));
    const videoStart = Number(frames.frames[0].best_effort_timestamp_time);
    let maxErrorMs = 0;
    recovered.forEach((cue,i)=>{
      assert.equal(cue.text,cues[i].translatedText);
      for(const field of ['startMs','endMs']) maxErrorMs = Math.max(maxErrorMs, Math.abs(cue[field]-cues[i][field]-videoStart*1000));
    });
    assert.ok(maxErrorMs<=1, 'Subtitle timing mismatch of '+maxErrorMs+' ms');
    execFileSync('ffmpeg',['-v','error','-xerror','-i',out,'-map','0:v','-map','0:a','-f','null','-'],{timeout:120000});
    return {muxMs,maxErrorMs,videoStartMs:videoStart*1000,mkvBytes:fs.statSync(out).size};
  } finally {
    fs.rmSync(dir,{recursive:true,force:true});
  }
}

(async () => {
  for (const minutes of [5,20,45,120]) {
    const { metrics, srt, cues } = measure(minutes);
    if (process.argv.includes('--media')) Object.assign(metrics,await checkMedia(minutes,srt,cues));
    console.log(JSON.stringify(metrics));
  }
})().catch(err=>{console.error(err);process.exitCode=1;});
