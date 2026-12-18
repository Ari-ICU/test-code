// Evidence hints only. Never infer a person's identity or pronouns from a genre.
const genres = {
  'science-fiction': /星舰|太空|星际|飞船|机器人|人工智能|量子|宇宙飞船/g,
  historical: /陛下|皇上|皇后|启奏|圣旨|朝廷|微臣/g,
  wuxia: /江湖|武林|侠客|剑客|大侠|掌门/g,
  xianxia: /修仙|飞升|灵根|元婴|金丹|渡劫/g,
  xuanhuan: /斗气|武魂|魂环|异火/g,
  fantasy: /魔法|精灵|巨龙|巫师/g,
  modern: /手机|地铁|公司|微信|出租车/g,
  romance: /约会|爱你|恋人|分手|求婚/g,
  military: /司令|军令|士兵|部队|战壕/g,
  mystery: /侦探|嫌疑人|凶手|线索/g,
  comedy: /哈哈哈|笑死|搞笑|笑话/g,
  horror: /闹鬼|僵尸|厉鬼|恐怖/g,
  adventure: /探险|寻宝|宝藏|冒险/g,
  school: /同学|学校|教室|考试/g,
  family: /家庭|婆婆|亲生父母|一家人/g,
  reincarnation: /重生|转世|前世/g,
  transmigration: /穿越|异世界|穿书/g,
  system: /系统任务|系统奖励|宿主|签到奖励/g,
  gaming: /玩家|副本|游戏|新手村/g,
  mythology: /神话|女娲|天庭|玉皇大帝/g,
  cultivation: /修炼|修真|修为/g,
  'urban-cultivation': /都市修仙|都市修真/g,
  'slice-of-life': /买菜|晚饭|做饭|洗衣/g
};
function detect(text, options = {}) {
  const hits = Object.entries(genres)
    .map(([genre, pattern]) => ({ genre, evidence: text.match(pattern) || [] }))
    .filter((x) => x.evidence.length)
    .sort(
      (a, b) =>
        b.evidence.length - a.evidence.length || text.indexOf(a.evidence[0]) - text.indexOf(b.evidence[0])
    );
  // A categorical evidence model with one unit of mass reserved for unknown.
  const mass = 1 + hits.reduce((n, h) => n + h.evidence.length, 0);
  const probabilities = Object.fromEntries([
    ['unknown', 1 / mass],
    ...hits.map((h) => [h.genre, h.evidence.length / mass])
  ]);
  const primary = options.genre && options.genre !== 'auto' ? options.genre : hits[0]?.genre || 'unknown';
  const secondary = hits.map((h) => h.genre).filter((g) => g !== primary);
  const find = (re) => text.match(re)?.[1];
  const court = find(/(陛下|皇上|微臣|殿下)/);
  return {
    primary,
    probabilities,
    confidence: probabilities[primary] ?? 0,
    origin: options.genre && options.genre !== 'auto' ? 'human' : 'inference',
    contentType: options.contentType || 'unknown',
    secondary,
    clues: [...new Set(hits.flatMap((h) => h.evidence.slice(0, 4)))].slice(0, 10),
    era: options.era || (court ? 'imperial?' : /手机|微信/.test(text) ? 'contemporary?' : undefined),
    world: options.world || find(/(太空|未来|仙界|江湖|地球|校园)/),
    mode:
      options.mode ||
      (/旁白|心想|心中/.test(text) ? 'narration' : /[“「『：]|[你您]/.test(text) ? 'dialogue' : 'unknown'),
    speaker: options.speaker || find(/^(?:【)?([\p{Script=Han}]{1,8})(?:】|[:：])/u),
    listener: options.listener || find(/^(?:[^：\n]+：)?([\p{Script=Han}]{1,5})[，,]你/u),
    relationship:
      options.relationship || find(/(师父|师尊|徒儿|父亲|妈妈|兄弟|同学|战友|爱人|老师|仇人|师兄)/),
    rank: options.rank || court || find(/(将军|司令|老板|主任)/),
    register: options.register || (court || /您|阁下/.test(text) ? 'respectful?' : undefined),
    emotion: options.emotion || find(/(愤怒|笑着|哭着|悲伤|害怕|激动|叹息)/),
    scene: options.scene || find(/(回忆|闪回|战场|皇宫|学校|客厅|医院)/),
    terms: text
      .match(/能量护盾|备用系统|引擎|芯片|人工智能|圣旨|科举|师父|师尊|[一-龥]{2}将军/g)
      ?.slice(0, 8),
    inference: 'Tentative clues only. Unspecified facts are unknown.'
  };
}
module.exports = { detect };
