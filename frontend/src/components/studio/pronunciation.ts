import { dialogue, studyCue } from '../../../../backend/src/engine/dialogue';
export { studyCue };
import { pinyin } from 'pinyin-pro';

// The player updates several times per second. Reuse unchanged lines across renders.
const readings = new Map<string, string>();

export function pronunciation(source: string) {
  if (!source || !/\p{Script=Han}/u.test(source)) return '';
  source = dialogue(source);
  const cached = readings.get(source);
  if (cached !== undefined) return cached;
  const reading = pinyin(source, { nonZh: 'consecutive' })
    .replace(/\s+([，。？！；：、”」』）,.!?;:])/gu, '$1')
    .replace(/([“「『（])\s+/gu, '$1')
    .replace(/\s+/g, ' ').trim();
  if (readings.size >= 4096) readings.delete(readings.keys().next().value!);
  readings.set(source, reading);
  return reading;
}

export function searchReading(text: string) {
  return text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f\s]/g, '');
}
