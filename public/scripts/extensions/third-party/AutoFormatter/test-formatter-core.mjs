// Auto Formatter core tests — run with: node test-formatter-core.mjs
// Exit 0 when every case passes, 1 otherwise. Covers the deterministic
// Prose post-pass (unwrapActionAsterisks), the Quick Format rewrite
// guard, output parsing, Clean Paste, message targeting, and settings
// normalisation. The model pass itself (generateRaw) is NOT tested
// here — these are the parts that must hold whatever the model does.
// Added 2026-11-26 (v1.7.4): the extension previously had no test file.
import fs from 'node:fs';
import {
  unwrapActionAsterisks, quickApplyGuard, parseOutput, cleanPasteText,
  findLastCharacterMessageIndex, normalizeSettings, autoQuickFormatEnabled,
  autoFormatWillRun,
  createHeldState, recordGuardTrip, clearHeldOutput, heldOutputVisible, heldOutputMatches,
} from './formatter-core-v174.js';

let pass = 0, fail = 0;
function check(name, actual, expected) {
  const ok = actual === expected;
  ok ? pass++ : fail++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`);
  if (!ok) { console.log(`   got: ${JSON.stringify(actual)}`); console.log(`   exp: ${JSON.stringify(expected)}`); }
}
function checkBool(name, ok) { check(name, ok, true); }

// ---- unwrapActionAsterisks: the deterministic asterisk pass ----
check('narration asterisks stripped',
  unwrapActionAsterisks(`*She walks in.* "Hello."`), `She walks in. "Hello."`);
check('proper thought kept',
  unwrapActionAsterisks(`*'He has no idea.'*`), `*'He has no idea.'*`);
check('bare span *thought* unwraps to plain (ambiguous: narration vs thought, safe default)',
  unwrapActionAsterisks(`*He has no idea.*`), `He has no idea.`);
check("punctuation outside closing quote *'...'.*",
  unwrapActionAsterisks(`*'He's lying'.*`), `*'He's lying'.*`);
check("punctuation outside quote, exclamation *'...'!*",
  unwrapActionAsterisks(`*'Run'!*`), `*'Run'!*`);
check('apostrophe inside thought',
  unwrapActionAsterisks(`*'I can't believe it.'*`), `*'I can't believe it.'*`);
check('mixed thought + action',
  unwrapActionAsterisks(`*'I know.'* *She smiles.*`), `*'I know.'* She smiles.`);
check('multi-line asterisk span (single newline)',
  unwrapActionAsterisks(`*She walks\nin the room.*`), `She walks\nin the room.`);
check('span does NOT pair across a blank line',
  unwrapActionAsterisks(`*She walks.\n\nHe turns.*`), `*She walks.\n\nHe turns.*`);
check('unmatched single asterisk stays (ambiguous with math — documented limitation)',
  unwrapActionAsterisks(`*She walks in. "Hello."`), `*She walks in. "Hello."`);
check('bold stripped to plain words',
  unwrapActionAsterisks(`**bold words** here`), `bold words here`);
check('math left alone',
  unwrapActionAsterisks(`2 * 3 = 6`), `2 * 3 = 6`);
check('single-letter span *a* stays (1 letter — math guard)',
  unwrapActionAsterisks(`*a* sigh`), `*a* sigh`);
check('spaced asterisks * text *',
  unwrapActionAsterisks(`* She walks in. *`), `She walks in.`);
check('thought with double quotes inside',
  unwrapActionAsterisks(`*'He said "hi".'*`), `*'He said "hi".'*`);
check('two actions same line',
  unwrapActionAsterisks(`*She nods.* *He turns.*`), `She nods. He turns.`);
check('emphasis inside dialogue stripped',
  unwrapActionAsterisks(`"I *really* mean it."`), `"I really mean it."`);
check('thought at end after narration',
  unwrapActionAsterisks(`She nods. *'Of course he did.'*`), `She nods. *'Of course he did.'*`);
check('action with apostrophe',
  unwrapActionAsterisks(`*She's walking.*`), `She's walking.`);
check('typographic thought quotes',
  unwrapActionAsterisks(`*‘He has no idea.’*`), `*‘He has no idea.’*`);
check('empty thought',
  unwrapActionAsterisks(`*''*`), `*''*`);
check('short span *a b* unwraps (2 letters total)',
  unwrapActionAsterisks(`*a b*`), `a b`);

// ---- quickApplyGuard ----
checkBool('guard: identical passes', !quickApplyGuard('She walks in. "Hello."', 'She walks in. "Hello."').exceeded);
{
  const g = quickApplyGuard('word '.repeat(30), 'completely different rewrite text here '.repeat(6));
  checkBool('guard: same-length total rewrite blocked', g.exceeded);
}
{
  const g = quickApplyGuard('Hello {{char}} world', 'Hello world');
  checkBool('guard: dropped macro blocked', g.exceeded && g.macroMismatch);
}
checkBool('guard: asterisk-only change passes',
  !quickApplyGuard('She walks in. "Hello."', '*She walks in.* "Hello."').exceeded);

// ---- parseOutput ----
check('parse strips heading label',
  parseOutput(`# Formatted Text\n\nShe walks in.`), `She walks in.`);
check('parse strips code fence',
  parseOutput('```\nShe walks in.\n```'), `She walks in.`);
checkBool('parse empty -> null', parseOutput('') === null);

// ---- cleanPasteText ----
check('clean paste strips bold + heading',
  cleanPasteText(`## Title\n\n**bold** words`), `Title\n\nbold words`);
check('clean paste strips speaker prefix',
  cleanPasteText(`Hana: "Wait."`), `"Wait."`);

// ---- findLastCharacterMessageIndex ----
{
  const chat = [
    { is_user: false, mes: 'Hi.' },
    { is_user: true, mes: 'Hey.' },
    { is_user: false, mes: '' },
    { is_user: false, mes: 'Last reply.' },
    { is_user: true, mes: 'After.' },
  ];
  checkBool('last char msg skips user + empty', findLastCharacterMessageIndex(chat) === 3);
}

// ---- settings ----
checkBool('auto on by default (no key)', autoQuickFormatEnabled({}) === true);
checkBool('enabled:false survives normalize', normalizeSettings({ enabled: false }).enabled === false);

// ---- coordination decision (v1.7.6: re-exported from shared helpers) ----
checkBool('willRun: undefined (not installed) -> false', autoFormatWillRun(undefined) === false);
checkBool('willRun: {} -> true (defaults on)', autoFormatWillRun({}) === true);
checkBool('willRun: enabled + auto -> true', autoFormatWillRun({ enabled: true, autoQuickFormat: true }) === true);
checkBool('willRun: enabled false -> false', autoFormatWillRun({ enabled: false, autoQuickFormat: true }) === false);
checkBool('willRun: auto false -> false', autoFormatWillRun({ enabled: true, autoQuickFormat: false }) === false);

// ---- guard-trip held output (v1.7.5 badge state machine) ----
{
  const s = createHeldState();
  checkBool('held: nothing held at first', !heldOutputVisible(s, 'chat1'));
  recordGuardTrip(s, { chatId: 'chat1', mesId: 4, swipeId: 0, original: 'She walks in.', formatted: 'She walks in, rewritten a lot.', reason: 'guard trip' });
  checkBool('held: visible for its own chat', heldOutputVisible(s, 'chat1'));
  checkBool('held: hidden for another chat', !heldOutputVisible(s, 'chat2'));
  checkBool('held: matches its target', heldOutputMatches(s, 'chat1', 4, 0, 'She walks in.') !== null);
  checkBool('held: no match when text changed', heldOutputMatches(s, 'chat1', 4, 0, 'She walks in, edited.') === null);
  checkBool('held: no match on another swipe', heldOutputMatches(s, 'chat1', 4, 1, 'She walks in.') === null);
  checkBool('held: no match in another chat', heldOutputMatches(s, 'chat2', 4, 0, 'She walks in.') === null);
  // A newer trip replaces the older one — badge shows the LATEST held output.
  recordGuardTrip(s, { chatId: 'chat1', mesId: 5, swipeId: 0, original: 'He turns.', formatted: 'He turns, rewritten.', reason: 'guard trip 2' });
  checkBool('held: second trip replaces first', heldOutputMatches(s, 'chat1', 5, 0, 'He turns.') !== null && heldOutputMatches(s, 'chat1', 4, 0, 'She walks in.') === null);
  // Clear on Apply/Discard/supersede.
  clearHeldOutput(s);
  checkBool('held: cleared', !heldOutputVisible(s, 'chat1') && heldOutputMatches(s, 'chat1', 5, 0, 'He turns.') === null);
  // Clear is safe on an empty state.
  clearHeldOutput(s);
  checkBool('held: double clear is safe', !heldOutputVisible(s, 'chat1'));
}

// ---- bottom bar display (v1.7.7 regression) ----
// applyEnabledState used `bar.style.display = on ? '' : 'none'`.
// '' deletes the display declaration from the bar's inline style, and
// the markup's display:flex was the only thing making #af_quick_bar a
// flex row — the bar fell back to block and the guard badge wrapped to
// its own line instead of sitting next to the checkbox.
{
  const src = fs.readFileSync(new URL('./index-v177.js', import.meta.url), 'utf8');
  checkBool('bar: applyEnabledState restores flex, not empty string',
    src.includes(`bar.style.display = on ? 'flex' : 'none'`) && !src.includes(`bar.style.display = on ? '' : 'none'`));
  checkBool('bar: bottom-bar markup still declares display:flex',
    src.includes('id="af_quick_bar" style="display:flex;'));
  const m = JSON.parse(fs.readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
  checkBool('manifest: v1.7.7, js index-v177.js, css v15, js file exists',
    m.version === '1.7.7' && m.js === 'index-v177.js' && m.css === 'auto-formatter-v15.css' &&
    fs.existsSync(new URL('./index-v177.js', import.meta.url)));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exitCode = fail ? 1 : 0;
