const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const SKILLS_DIR = path.join(REPO_ROOT, '.agents', 'skills');

const cache = new Map();

function extractSection(markdown, heading) {
  const escaped = heading.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const startRe = new RegExp(`^##\\s+${escaped}\\s*\\r?\\n`, 'm');
  const match = startRe.exec(String(markdown || ''));
  if (!match) return '';
  const rest = String(markdown).slice(match.index + match[0].length);
  const nextHeading = rest.search(/^##\s+/m);
  return (nextHeading === -1 ? rest : rest.slice(0, nextHeading)).trim();
}

function compactMarkdown(text, maxChars = 900) {
  const cleaned = String(text || '')
    .replace(/^>\s.*$/gm, '')
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/\n{2,}/g, '\n')
    .trim();
  if (cleaned.length <= maxChars) return cleaned;
  return `${cleaned.slice(0, maxChars - 3).trimEnd()}...`;
}

function readCachedFile(filePath) {
  try {
    const stat = fs.statSync(filePath);
    const hit = cache.get(filePath);
    if (hit && hit.mtimeMs === stat.mtimeMs) return hit.content;
    const content = fs.readFileSync(filePath, 'utf8');
    cache.set(filePath, { mtimeMs: stat.mtimeMs, content });
    return content;
  } catch {
    cache.delete(filePath);
    return '';
  }
}

/**
 * Loads actionable Khmer translation guidelines from `.agents/skills/chinese-khmer-translation/SKILL.md`
 * at runtime (cached by mtime so edits take effect automatically without restart).
 * Returns an empty string if the skill file is not present.
 */
function loadRuntimeTranslationSkillRules(options = {}) {
  const skillsDir = options.skillsDir || SKILLS_DIR;
  const maxChars = Number(options.maxChars) || 900;
  const skillPath = path.join(skillsDir, 'chinese-khmer-translation', 'SKILL.md');
  const raw = readCachedFile(skillPath);
  if (!raw) return '';
  const rulesSection = extractSection(raw, 'Configurable Localization Rules');
  if (!rulesSection) return '';
  const compact = compactMarkdown(rulesSection, maxChars);
  return compact ? `PROJECT SKILL RULES (chinese-khmer-translation):\n${compact}` : '';
}

module.exports = {
  loadRuntimeTranslationSkillRules,
  SKILLS_DIR
};
