// v1.13.94 tests — Story Notes collapsed by default (owner decision,
// voice Dec 9 2026: notes hidden away until their quality is proven,
// expandable on demand). Synthetic fixtures only; no real-chat text.
import { isNotesSectionCollapsed } from './story-core.js';

let passed = 0;
let failed = 0;
function t(name, cond, detail = '') {
    if (cond) { passed++; }
    else { failed++; console.log(`FAIL ${name} ${detail}`); }
}

// The default is collapsed: a missing key, null, or undefined
// settings all collapse, so existing installs get the collapsed
// default through the settings migration.
t('N1 missing notesCollapsed collapses', isNotesSectionCollapsed({}) === true);
t('N2 null settings collapses', isNotesSectionCollapsed(null) === true);
t('N3 undefined settings collapses', isNotesSectionCollapsed(undefined) === true);
t('N4 explicit true collapses', isNotesSectionCollapsed({ notesCollapsed: true }) === true);
t('N5 explicit false expands', isNotesSectionCollapsed({ notesCollapsed: false }) === false);
// Only an explicit false expands — any other value that is not
// false still collapses, so a corrupted setting fails closed to
// the hidden default rather than flashing unreliable notes.
t('N6 non-boolean value still collapses', isNotesSectionCollapsed({ notesCollapsed: 0 }) === true);
t('N7 unrelated settings collapse', isNotesSectionCollapsed({ scenePanelOpen: true }) === true);

console.log(`v11394: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
