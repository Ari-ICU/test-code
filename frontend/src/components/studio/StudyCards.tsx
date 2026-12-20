import { normalizeLabel } from './NameReader';

type Term = { chinese: string; khmer: string };
type Card = Term & { at: number; side?: string; note?: string };
export interface StudyData {
  cast?: (Term & { id: string })[];
  glossary?: string;
  cues?: { startMs?: number; text: string; characterId?: string }[];
}

const roles = [
  ['义父', 'ឪពុកចិញ្ចឹម'], ['義父', 'ឪពុកចិញ្ចឹម'], ['师父', 'លោកគ្រូ'],
  ['师兄', 'សិស្សច្បងប្រុស'], ['师姐', 'សិស្សច្បងស្រី'], ['将军', 'មេទ័ព'],
  ['长老', 'ព្រឹទ្ធាចារ្យ'], ['殿下', 'ព្រះអង្គម្ចាស់'], ['宗主', 'ប្រមុខបក្ស']
];

type Title = { at: number; candidates?: string[]; chinese?: string; khmer?: string; side?: string; note?: string };

export function introductions({ cast = [], glossary = '', cues = [] }: StudyData, titles: Title[] = [], namesOnly = false): Card[] {
  const terms = new Map<string, Term>();
  for (const term of cast) if (term.chinese && term.khmer) terms.set(term.chinese, term);
  for (const pair of [...glossary.split('\n').map(line => line.split(/\s*(?:->|→)\s*/)), ...roles]) {
    const chinese = pair[0]?.match(/\p{Script=Han}+/gu)?.at(-1) || '', khmer = pair[1]?.trim();
    if (/^\p{Script=Han}{2,16}$/u.test(chinese) && /\p{Script=Khmer}/u.test(khmer) && !terms.has(chinese))
      terms.set(chinese, { chinese, khmer });
  }
  const cards: Card[] = [];
  const seen = new Set<string>();
  for (const title of titles) {
    const chinese = title.chinese || title.candidates?.map(name =>
      terms.has(name) ? name : normalizeLabel(name)).find(name => terms.has(name));
    if (!chinese || seen.has(chinese)) continue;
    if (namesOnly && (roles.some(([role])=>role===chinese) ||
        /^(总监制|总策划|导演|监制|策划|编剧|出品人|制片人)/.test(normalizeLabel(chinese)))) continue;
    // Prefer the cast and curated title over the provisional episode glossary.
    const khmer = cast.find(c => c.chinese === chinese)?.khmer || title.khmer || terms.get(chinese)?.khmer;
    if (!khmer) continue;
    cards.push({ at:title.at, chinese, khmer, note:title.note, side:title.side });
    seen.add(chinese);
  }
  const ordered = (namesOnly ? [...cast] : Array.from(terms.values())).filter(t=>t.chinese && t.khmer).sort((a,b) => b.chinese.length - a.chinese.length);
  for (const cue of cues) {
    if (!Number.isFinite(cue.startMs)) continue;
    const speaker = cast.find(c => c.id === cue.characterId);
    const term = speaker && !seen.has(speaker.chinese) ? speaker :
      ordered.find(t => !seen.has(t.chinese) && cue.text.includes(t.chinese));
    if (term && !cards.some(c => Math.abs(c.at - cue.startMs!) < 2500)) {
      cards.push({ ...term, at: cue.startMs! });
      seen.add(term.chinese);
    }
  }
  return cards.sort((a,b) => a.at - b.at);
}
