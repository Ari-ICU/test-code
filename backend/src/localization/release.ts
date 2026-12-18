import {ConflictException} from '@nestjs/common';
import {Series} from './library';
const {isSoundEffectCue,detectTranslationIssues} = require('../engine/khmerUtils');
const {parseTimeToMs,resolveStableSubtitleId,formatCuesToVtt,validateVttContent,validateSrtContent} = require('../engine/subtitleParser');
const {buildKhmerAssDocument} = require('../engine/subBurner');

export function verifyText(content:string, format:'srt'|'vtt', count:number, cues?:any[], bilingual=false) {
  const checked = format==='srt' ? validateSrtContent(content) : validateVttContent(content);
  if (!checked.valid || checked.cueCount !== count)
    throw new ConflictException('Subtitle integrity check failed. '+checked.errors.slice(0,3).join(' '));
  if (Buffer.from(content,'utf8').toString('utf8')!==content || content.includes('\uFFFD'))
    throw new ConflictException('Invalid subtitle encoding');
  if (cues) {
    const blocks = content.trim().replace(/^WEBVTT\s+/, '').split(/\r?\n\s*\r?\n/);
    const ordered = [...cues].sort((a,b)=>a.startMs-b.startMs);
    if (blocks.length!==ordered.length) throw new ConflictException('Subtitle mapping changed');
    for (const [i,cue] of ordered.entries()) {
      const [id,window,...body] = blocks[i].split(/\r?\n/);
      const [start,end] = window.split(' --> ').map(value=>parseTimeToMs(value));
      const text = cue.translatedText || cue.text;
      const expected = bilingual && cue.text && text!==cue.text ? text+'\n'+cue.text : text;
      if (Number(id)!==resolveStableSubtitleId(cue,i+1) || start!==cue.startMs || end!==cue.endMs ||
          ((cue.humanApproved || cue.locked) && body.join('\n')!==expected.trim().replace(/\r\n/g,'\n')))
        throw new ConflictException('Subtitle identity, timing or protected text changed at line '+(i+1));
    }
  }
  return content;
}

export function createRelease(cues:any[], format:string, series?:Series) {
  if (format==='vtt') return verifyText(formatCuesToVtt(cues,{stableIds:true}),format,cues.length,cues);
  if (format==='ass') {
    const doc = buildKhmerAssDocument(cues.map(c=>({...c,text:c.translatedText || c.text})),{});
    if (doc.split('\n').filter(line=>line.startsWith('Dialogue:')).length !== cues.length)
      throw new ConflictException('ASS dialogue count mismatch');
    return doc;
  }
  const dialogue = cues.flatMap((cue,i)=>{
    if (isSoundEffectCue(cue.text)) return [];
    const character = series?.characters.find(c=>c.id===cue.characterId);
    const text = cue.dubbingText || cue.translatedText;
    if (!text || !detectTranslationIssues(cue.text,text,'km').ok)
      throw new ConflictException('Invalid dubbing text at cue '+resolveStableSubtitleId(cue,i+1));
    return [{
      subtitleId:resolveStableSubtitleId(cue,i+1),characterId:cue.characterId || null,
      speakerId:cue.speakerId || null,speakerName:character?.khmer || cue.speakerName || null,
      originalChinese:cue.originalChinese || (/\p{Script=Han}/u.test(cue.text || '') ? cue.text : null),
      approvedKhmer:cue.humanApproved ? cue.translatedText : null,
      subtitleText:cue.translatedText, dubbingText:cue.dubbingText || null,
      dialogue:text,startMs:cue.startMs,endMs:cue.endMs,durationMs:cue.endMs-cue.startMs,
      emotion:cue.emotion || null,speakingStyle:character?.speakingStyle || null
    }];
  });
  return JSON.stringify(dialogue,null,2);
}
