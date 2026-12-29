'use strict';
const EXCLUSION = 'adjacent wordmark glyphs overlap sampled rect; preserved visual evidence';
function assess(rows) {
  if (!Array.isArray(rows) || rows.length === 0) return {passed: 0, failed: 0, unknown: 1, excluded: 0, ok: false};
  const counts = {passed: 0, failed: 0, unknown: 0, excluded: 0};
  for (const row of rows) {
    if (row?.state === 'pass' && Number.isFinite(row.worstRatio) && Number.isFinite(row.minimum) && row.worstRatio >= row.minimum) counts.passed++;
    else if (row?.state === 'fail') counts.failed++;
    else if (row?.state === 'false-positive' && row.index === 1 && row.element === 'strong.brand-wordmark > span.brand-copy > a.brand > aside.sidebar' && row.reason === EXCLUSION) counts.excluded++;
    else counts.unknown++;
  }
  return {...counts, ok: counts.failed === 0 && counts.unknown === 0 && counts.passed > 0};
}
module.exports = {assess};
