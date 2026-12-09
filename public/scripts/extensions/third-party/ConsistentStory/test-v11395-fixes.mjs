// v1.13.95 tests — numbered Story Notes (owner report, Dec 9 2026:
// two notes rendered as plain stacked paragraphs were impossible
// to tell apart). Each note renders with its 1-based number and a
// subtle divider between notes; the collapsed-by-default behaviour
// from v1.13.94 is unchanged. Synthetic fixtures only; no real-chat text.
import { readFileSync } from 'node:fs';
import { isNotesSectionCollapsed } from './story-core.js';

let passed = 0;
let failed = 0;
function t(name, cond, detail = '') {
    if (cond) { passed++; }
    else { failed++; console.log(`FAIL ${name} ${detail}`); }
}

const indexSrc = readFileSync(new URL('./index.js', import.meta.url), 'utf-8');
const cssSrc = readFileSync(new URL('./style.css', import.meta.url), 'utf-8');

// The notes loop numbers each note (1-based) in its own span.
t('N1 notes loop uses an index', indexSrc.includes('for (let i = 0; i < view.notes.length; i++)'));
t('N2 number span class present', indexSrc.includes("num.classList.add('cs_note_num')"));
t('N3 number is 1-based', indexSrc.includes('num.textContent = String(i + 1)'));
t('N4 note row carries the note class', indexSrc.includes("el.classList.add('cs_panel_items', 'cs_panel_note')"));
t('N5 note text stays a text node (no HTML injection)', indexSrc.includes('txt.textContent = view.notes[i]'));
// The divider lives in CSS, between note rows only.
t('N6 divider rule between notes', cssSrc.includes('.cs_panel_note + .cs_panel_note'));
t('N7 divider uses the theme border', cssSrc.includes('border-top: 1px solid var(--SmartThemeBorderColor)'));
t('N8 number styled in the notes accent', cssSrc.includes('.cs_note_num') && cssSrc.includes('color: #9575cd'));
// v1.13.94 collapse default is untouched by this change.
t('N9 collapse default still true', indexSrc.includes('notesCollapsed: true'));
t('N10 missing setting still collapses', isNotesSectionCollapsed({}) === true);
t('N11 explicit false still expands', isNotesSectionCollapsed({ notesCollapsed: false }) === false);
t('N12 collapse CSS still hides the body', cssSrc.includes('.cs_sec_notes.cs_collapsed .cs_panel_notes_body { display: none; }'));

console.log(`v11395: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
