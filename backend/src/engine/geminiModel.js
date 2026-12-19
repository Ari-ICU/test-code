// Material icon ligatures can appear as text in Gemini's picker.
// Keep every other word so that similar model names remain distinct.
function cleanPickerLabel(raw) {
  return String(raw || '').trim()
    .replace(/(?:^|\s+)check_small(?=\s|$)/gi, '').trim()
    .replace(/(?:^|\s+)(?:keyboard_arrow_(?:down|up)|arrow_drop_(?:down|up)|expand_(?:more|less))$/i, '');
}

function normalizeModelSlug(raw) {
  return cleanPickerLabel(raw)
    .toLowerCase()
    .replace(/[^a-z0-9.]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function modelsExactlyMatch(requested, observed, observedLabel = '') {
  const reqSlug = normalizeModelSlug(requested);
  if (!reqSlug) return false;

  const stripThinkingLevel = (slug) => slug.replace(/-(?:low|medium|high|minimal)$/, '');
  const stripLeadingVersion = (slug) => slug.replace(/^\d+(?:\.\d+)?-/, '');
  const hasLeadingVersion = (slug) => /^\d+(?:\.\d+)?-/.test(slug);

  const reqBase = stripThinkingLevel(reqSlug);

  const checkOne = (candidate) => {
    const obsSlug = normalizeModelSlug(candidate);
    if (!obsSlug) return false;
    const obsBase = stripThinkingLevel(obsSlug);
    if (obsSlug === reqSlug || obsBase === reqBase) return true;
    if (hasLeadingVersion(reqBase) !== hasLeadingVersion(obsBase)) {
      const reqShort = stripLeadingVersion(reqBase);
      const obsShort = stripLeadingVersion(obsBase);
      if (reqShort.length >= 3 && reqShort === obsShort) return true;
    }
    return false;
  };

  return checkOne(observed) || checkOne(observedLabel);
}

module.exports = { cleanPickerLabel, normalizeModelSlug, modelsExactlyMatch };
