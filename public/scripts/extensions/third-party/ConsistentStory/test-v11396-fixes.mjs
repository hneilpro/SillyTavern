// v1.13.96 tests — Story Notes disabled indicator (owner report,
// Dec 9 2026: the notes section gave no sign that notes are not
// used back in replies). An info icon + short label in the purpose
// line says so plainly, and the note list is slightly muted while
// it is display-only. Numbering (v1.13.95) and collapsed-by-default
// (v1.13.94) are unchanged. Synthetic fixtures only; no real-chat text.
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

// The badge is built in the notes render block and hung on the purpose line.
t('D1 badge class created', indexSrc.includes("badge.classList.add('cs_notes_disabled_badge')"));
t('D2 info icon on the badge', indexSrc.includes("info.classList.add('fa-solid', 'fa-circle-info')"));
t('D3 short label text', indexSrc.includes("bt.textContent = 'Not used in replies yet'"));
t('D4 badge has a tooltip', indexSrc.includes("badge.title = 'Story notes are tracked but not sent with replies yet"));
t('D5 badge hangs on the purpose line', indexSrc.includes("sec.querySelector('.cs_panel_purpose')"));
t('D6 label stays a text node (no HTML injection)', indexSrc.includes("bt.textContent = 'Not used in replies yet'"));
// The muted treatment lives in CSS.
t('D7 badge rule exists', cssSrc.includes('.cs_notes_disabled_badge'));
t('D8 badge uses the notes accent', cssSrc.includes('.cs_notes_disabled_badge') && cssSrc.includes('color: #9575cd'));
t('D9 note list muted while display-only', cssSrc.includes('.cs_sec_notes .cs_panel_notes_body { opacity: 0.85; }'));
// v1.13.95 numbering and v1.13.94 collapse default are untouched.
t('D10 numbering still present', indexSrc.includes("num.classList.add('cs_note_num')"));
t('D11 divider rule still present', cssSrc.includes('.cs_panel_note + .cs_panel_note'));
t('D12 collapse default still true', indexSrc.includes('notesCollapsed: true'));
t('D13 missing setting still collapses', isNotesSectionCollapsed({}) === true);
t('D14 collapse CSS still hides the body', cssSrc.includes('.cs_sec_notes.cs_collapsed .cs_panel_notes_body { display: none; }'));

console.log(`v11396: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
