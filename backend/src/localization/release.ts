import {ConflictException} from '@nestjs/common';
import {Series} from './library';
const {isSoundEffectCue,detectTranslationIssues} = require('../engine/khmerUtils');
const {resolveStableSubtitleId,formatCuesToVtt,validateVttContent,validateSrtContent} = require('../engine/subtitleParser');
const {buildKhmerAssDocument} = require('../engine/subBurner');

export function verifyText(content:string, format:'srt'|'vtt', count:number) {
  const checked = format==='srt' ? validateSrtContent(content) : validateVttContent(content);
  if (!checked.valid || checked.cueCount !== count)
    throw new ConflictException('Subtitle integrity check failed. '+checked.errors.slice(0,3).join(' '));
  return content;
}

export function createRelease(cues:any[], format:string, series?:Series) {
  if (format==='vtt') return verifyText(formatCuesToVtt(cues,{stableIds:true}),format,cues.length);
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
      dialogue:text,startMs:cue.startMs,endMs:cue.endMs,durationMs:cue.endMs-cue.startMs,
      emotion:cue.emotion || null,speakingStyle:character?.speakingStyle || null
    }];
  });
  return JSON.stringify(dialogue,null,2);
}
