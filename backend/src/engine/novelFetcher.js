/**
 * Automatic Novel & Donghua Episode Web/Wiki Fetcher
 * Searches Fandom Wikis and public web pages automatically so the user never has to
 * manually hunt for novel chapter links or copy-paste text.
 */

const FANDOM_WIKI_MAP = [
  { match: /renegade\s*immortal|xian\s*ni|仙逆/i, base: 'https://renegade-immortal.fandom.com' },
  { match: /battle\s*through\s*the\s*heavens|btth|斗破苍穹/i, base: 'https://battle-through-the-heavens.fandom.com' },
  { match: /perfect\s*world|完美世界/i, base: 'https://perfect-world-novel.fandom.com' },
  { match: /swallowed\s*star|吞噬星空/i, base: 'https://swallowed-star.fandom.com' },
  { match: /soul\s*land|douluo|斗罗大陆/i, base: 'https://soulland.fandom.com' },
  { match: /mortal.*journey|凡人修仙传/i, base: 'https://a-record-of-a-mortals-journey-to-immortality.fandom.com' }
];

const UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function stripHtmlToText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<nav[\s\S]*?<\/nav>/gi, ' ')
    .replace(/<header[\s\S]*?<\/header>/gi, ' ')
    .replace(/<footer[\s\S]*?<\/footer>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchTextWithTimeout(url, timeoutMs = 7000) {
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Accept: 'text/html,application/json;q=0.9,*/*;q=0.8' },
    redirect: 'follow',
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (!res.ok) return null;
  return await res.text();
}

/**
 * Verified Donghua Episode -> Web Novel Chapter calibration hints to prevent EP #N vs Ch. #N confusion
 * or jumping to wrong later arcs (e.g. EP 171 vs Novel Ch. 171 or Ch. 1050).
 */
function getDonghuaAnchorHint(novelTitle, chapterQuery, contentType) {
  if (contentType === 'novel_chapter') return '';
  const numMatch = String(chapterQuery || '').match(/\d{1,4}/);
  const ep = numMatch ? Number(numMatch[0]) : 0;
  if (!ep) return '';

  const isRenegade = /renegade\s*immortal|xian\s*ni|仙逆/i.test(novelTitle);
  if (isRenegade) {
    if (ep >= 168 && ep <= 172) {
      return (
        `VERIFIED EPISODE-TO-NOVEL ANCHOR (Renegade Immortal / 仙逆 EP ${ep}):\n` +
        `- Donghua EP 170–172 adapts Volume 7 《名震罗天》 (Luo Tian Conferring the Immortals tournament / 封仙大比 at 地炎星 & 雷仙殿).\n` +
        `- Approximate matching Web Novel chapters: ~Ch. 798–815 (Qidian merged numbering) / ~Ch. 852–880 (split/English numbering).\n` +
        `- CRITICAL GUARDRAIL: EP ${ep} is NOT Novel Chapter ${ep}. Match ONLY the exact scenes of EP ${ep} from the attached video/subtitles/web evidence.`
      );
    }
    const estMergedLo = Math.max(1, Math.round(ep * 4.65));
    const estMergedHi = Math.round(ep * 4.95);
    const estSplitLo = Math.max(1, Math.round(ep * 4.95));
    const estSplitHi = Math.round(ep * 5.3);
    return (
      `CALIBRATED PACING ANCHOR (Renegade Immortal / 仙逆 EP ${ep}):\n` +
      `- Average adaptation ratio is ~4.7–5.0 novel chapters per Donghua episode.\n` +
      `- Approximate Web Novel neighborhood for EP ${ep}: ~Ch. ${estMergedLo}–${estMergedHi} (Qidian merged) / ~Ch. ${estSplitLo}–${estSplitHi} (split/EN numbering).\n` +
      `- NEVER treat EP ${ep} as Novel Chapter ${ep}, and NEVER recycle earlier episodes' plot (e.g. EP 170–172). Ground strictly in the attached video, Studio subtitles, or web results for EP ${ep}.`
    );
  }

  return (
    `PACING RULE (${novelTitle} EP ${ep}):\n` +
    `- Typically 1 Donghua episode adapts ~3–6 Web Novel chapters depending on the series; NEVER confuse Donghua EP ${ep} with Novel Chapter ${ep}.\n` +
    `- Use the web/wiki results and any uploaded Preview clip to lock the exact matching Web Novel chapter range.`
  );
}

/**
 * Query Fandom MediaWiki API for matching episode/chapter pages & extract clean plain text.
 */
async function fetchFandomWikiContext(novelTitle, chapterQuery, contentType = 'preview') {
  const wiki = FANDOM_WIKI_MAP.find((w) => w.match.test(novelTitle));
  if (!wiki) return [];

  const results = [];
  const numMatch = String(chapterQuery || '').match(/\d{1,4}/);
  const searchTerms =
    contentType === 'novel_chapter'
      ? [
          chapterQuery,
          numMatch ? `Chapter ${numMatch[0]}` : ''
        ].filter(Boolean)
      : [
          numMatch ? `Episode ${numMatch[0]}` : '',
          chapterQuery,
          numMatch ? `Donghua Episode ${numMatch[0]}` : ''
        ].filter(Boolean);

  const seenPages = new Set();
  for (const term of searchTerms.slice(0, 2)) {
    try {
      const apiUrl = `${wiki.base}/api.php?action=query&list=search&srsearch=${encodeURIComponent(term)}&srlimit=3&format=json`;
      const raw = await fetchTextWithTimeout(apiUrl, 6000);
      if (!raw) continue;
      const json = JSON.parse(raw);
      const hits = json?.query?.search || [];
      for (const hit of hits.slice(0, 3)) {
        if (!hit?.title || seenPages.has(hit.title)) continue;
        // Guardrail: reject pages for a different chapter/episode number (e.g. Chapter 173 when asking for Episode 173)
        if (numMatch) {
          const wantedNum = numMatch[0];
          const titleLower = hit.title.toLowerCase();
          if (contentType !== 'novel_chapter' && /\bchapter\b/i.test(titleLower) && titleLower.includes(wantedNum)) {
            continue;
          }
          const titleNums = hit.title.match(/\d{1,4}/g) || [];
          if (titleNums.length > 0 && !titleNums.includes(wantedNum)) {
            continue;
          }
        }
        seenPages.add(hit.title);
        const pageApi = `${wiki.base}/api.php?action=parse&page=${encodeURIComponent(hit.title)}&prop=text&format=json`;
        const pageRaw = await fetchTextWithTimeout(pageApi, 6500);
        if (!pageRaw) continue;
        const pageJson = JSON.parse(pageRaw);
        const html = pageJson?.parse?.text?.['*'] || '';
        const text = stripHtmlToText(html);
        if (text.length > 120) {
          results.push({
            title: `${hit.title} (Fandom Wiki)`,
            url: `${wiki.base}/wiki/${encodeURIComponent(hit.title.replace(/ /g, '_'))}`,
            excerpt: text.slice(0, 2400)
          });
        }
      }
    } catch (_) {}
  }
  return results;
}

/**
 * Search DuckDuckGo HTML endpoint for Donghua episode -> novel chapter mapping and real chapter summaries.
 */
async function searchDuckDuckGoSnippets(query) {
  try {
    const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(query)}`;
    const html = await fetchTextWithTimeout(url, 7000);
    if (!html) return [];

    const items = [];
    const blockRe = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?<a[^>]+class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
    let m;
    while ((m = blockRe.exec(html)) !== null && items.length < 5) {
      let href = m[1] || '';
      const uddg = href.match(/uddg=([^&]+)/);
      if (uddg) {
        try { href = decodeURIComponent(uddg[1]); } catch (_) {}
      }
      const title = stripHtmlToText(m[2]);
      const snippet = stripHtmlToText(m[3]);
      if (title && snippet && snippet.length > 25) {
        items.push({ title, url: href, excerpt: snippet });
      }
    }
    return items;
  } catch (_) {
    return [];
  }
}

/**
 * Automatically search & read real novel/donghua episode details from the web before Gemini writes សម្រាយរឿង.
 * Returns `{ contextText, sources: [{ title, url }] }`.
 */
async function autoFetchNovelEpisodeContext(novelTitle, chapter, contentType = 'preview') {
  const cleanTitle = String(novelTitle || '').trim();
  const cleanChapter = String(chapter || '').trim();
  const numMatch = cleanChapter.match(/\d{1,4}/);
  const num = numMatch ? numMatch[0] : '';
  const zhMatch = cleanTitle.match(/[\u4e00-\u9fff]{2,}/);
  const zhTitle = zhMatch ? zhMatch[0] : '';
  const enTitle = cleanTitle.replace(/\([^)]*\)/g, '').trim() || cleanTitle;

  const anchorHint = getDonghuaAnchorHint(cleanTitle, cleanChapter, contentType);
  const queries = [];
  if (contentType === 'novel_chapter') {
    queries.push(`${enTitle} ${cleanChapter} novel summary`);
    if (zhTitle && num) queries.push(`${zhTitle} 第${num}章 剧情`);
  } else {
    queries.push(`${enTitle} "Episode ${num || cleanChapter}" novel chapter`);
    if (zhTitle && num) queries.push(`${zhTitle} 动漫 第${num}集 对应小说第几章 剧情`);
  }

  const [wikiHits, ddg1, ddg2] = await Promise.all([
    fetchFandomWikiContext(cleanTitle, cleanChapter, contentType).catch(() => []),
    queries[0] ? searchDuckDuckGoSnippets(queries[0]).catch(() => []) : Promise.resolve([]),
    queries[1] ? searchDuckDuckGoSnippets(queries[1]).catch(() => []) : Promise.resolve([])
  ]);

  const combined = [...wikiHits, ...ddg1.slice(0, 3), ...ddg2.slice(0, 3)];
  const unique = [];
  const seenUrl = new Set();
  for (const item of combined) {
    const key = item.url || item.title;
    if (seenUrl.has(key)) continue;
    seenUrl.add(key);
    unique.push(item);
    if (unique.length >= 6) break;
  }

  if (unique.length === 0 && !anchorHint) {
    return { contextText: '', sources: [] };
  }

  let totalChars = 0;
  const blocks = [];
  if (anchorHint) {
    blocks.push(anchorHint);
    totalChars += anchorHint.length;
  }
  for (const src of unique) {
    const chunk = `[SOURCE: ${src.title}]\n${src.excerpt}`;
    if (totalChars + chunk.length > 6500) break;
    blocks.push(chunk);
    totalChars += chunk.length;
  }

  return {
    contextText: blocks.join('\n\n'),
    sources: unique.map((s) => ({ title: s.title, url: s.url }))
  };
}

module.exports = {
  autoFetchNovelContext: autoFetchNovelEpisodeContext,
  autoFetchNovelEpisodeContext,
  getDonghuaAnchorHint,
  fetchFandomWikiContext,
  searchDuckDuckGoSnippets
};
