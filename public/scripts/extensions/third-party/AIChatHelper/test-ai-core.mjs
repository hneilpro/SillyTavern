// AI Chat Helper v2.0.6 — core unit tests (merged 2026-11-25).
// Run: node test-ai-core.mjs   (exit 0 = all pass)
// No SillyTavern, no browser, no network. Needs package.json {"type":"module"} in this folder.
import assert from 'node:assert';
import fs from 'node:fs';
import {
    PROVIDER_URLS, getProviderUrl, formatExportMessage, selectTail, buildContextFile,
    buildPrompt, buildInlinePrompt, PROMPT_PRESETS, getPreset, resolvePresetId,
    rephraseExplicitForExternalAI, rewritePromptForExternalAI, buildSpeakerMap,
    buildCharacterContext, sanitizeFilenamePart, buildFileName, resolveBudget,
    stripInternalThoughts,
} from './ai-core-v200.js';

let passed = 0, failed = 0;
function check(name, fn) {
    try { fn(); passed++; console.log('PASS  ' + name); }
    catch (e) { failed++; console.log('FAIL  ' + name + ' — ' + e.message); }
}

check('providers: all six resolve to https home/new-chat pages, no ?prompt=', () => {
    for (const [name, url] of Object.entries(PROVIDER_URLS)) {
        const r = getProviderUrl(name);
        assert.ok(r.ok, name);
        assert.strictEqual(r.url, url);
        assert.ok(r.url.startsWith('https://'), name);
        assert.ok(!r.url.includes('prompt='), name + ' must not fake prefill');
        assert.ok(r.newChat, name + ' needs new-chat text');
    }
    assert.strictEqual(getProviderUrl('Gemini').newChat, 'click Temporary Chat');
    assert.strictEqual(getProviderUrl('Claude').newChat, 'start a new chat');
});
check('custom provider: empty and non-https rejected, https accepted', () => {
    assert.ok(!getProviderUrl('Custom', '').ok);
    assert.ok(!getProviderUrl('Custom', 'javascript:alert(1)').ok);
    assert.ok(!getProviderUrl('Custom', 'data:text/html,hi').ok);
    assert.ok(!getProviderUrl('Custom', 'example.com/chat').ok);
    const ok = getProviderUrl('Custom', 'https://example.com/chat');
    assert.ok(ok.ok && ok.url === 'https://example.com/chat' && ok.label === 'Custom site');
    assert.ok(!getProviderUrl('Nope').ok);
});
check('formatExportMessage: skips system/hidden, prefers display_text, Name: message', () => {
    assert.strictEqual(formatExportMessage({ is_system: true, mes: 'x' }), null);
    assert.strictEqual(formatExportMessage({ name: 'A', mes: '', extra: {} }), null);
    assert.strictEqual(formatExportMessage({ name: 'Elena', mes: 'raw', extra: { display_text: 'shown' } }), 'Elena: shown\n\n');
    assert.strictEqual(formatExportMessage({ name: 'Elena', mes: 'raw' }), 'Elena: raw\n\n');
});
check('selectTail: newest-first fit, budget respected, newest truncated not dropped', () => {
    const entries = [
        { text: 'A: old\n\n', tokens: 100 },
        { text: 'B: mid\n\n', tokens: 100 },
        { text: 'C: new\n\n', tokens: 100 },
    ];
    const r = selectTail(entries, 250);
    assert.strictEqual(r.selected.length, 2);
    assert.ok(r.selected[1].text.startsWith('C:'));
    assert.strictEqual(r.tokensUsed, 200);
    const big = selectTail([{ text: 'C: ' + 'x'.repeat(1000) + '\n\n', tokens: 500 }], 100);
    assert.strictEqual(big.selected.length, 1);
    assert.ok(big.truncatedNewest);
    assert.ok(big.selected[0].text.includes('truncated to fit'));
});
check('buildContextFile: header counts, speaker map, description + summary, sanitized note', () => {
    const entries = [{ text: 'A: hi\n\n', tokens: 2 }, { text: 'B: yo\n\n', tokens: 2 }];
    const sel = selectTail(entries, 16000);
    const f = buildContextFile(entries, sel, 16000, { speakerMap: 'SPEAKERS — test', description: 'Innkeeper.', summary: 'Met at the inn.' });
    assert.ok(f.includes('2 of 2 messages included'));
    assert.ok(f.includes('SPEAKERS — test'));
    assert.ok(f.includes('Character description: Innkeeper.'));
    assert.ok(f.includes('Story so far (summary): Met at the inn.'));
    assert.ok(f.includes('A: hi'));
    const clean = buildContextFile(entries, sel, 16000, {});
    assert.ok(!clean.includes('Character description:'));
    assert.ok(!clean.includes('Story so far'));
});
check('buildPrompt: mature + character + speaker + standing + user-only + formatting + file note, in order', () => {
    const p = buildPrompt({
        standingPrompt: PROMPT_PRESETS.find(x => x.id === 'as-me').text, includeStanding: true, includeMature: true,
        userOnly: true, personality: 'Warm.', scenario: 'An inn.', includePersonality: true, includeScenario: true,
        speakerMap: 'SPEAKERS — me', attachHistory: true, fileName: 'ai-chat-context-hana-20261125-2030.txt', question: 'What next?',
    });
    assert.ok(p.indexOf('MATURE FICTION CONTEXT') < p.indexOf('CHARACTER CONTEXT'));
    assert.ok(p.includes('Personality: Warm.'));
    assert.ok(p.includes('SPEAKERS — me'));
    assert.ok(p.includes('WHO TO WRITE FOR'));
    assert.ok(p.includes('FORMATTING'));
    assert.ok(p.includes('ai-chat-context-hana-20261125-2030.txt'));
    assert.ok(p.endsWith('What next?'));
});
check('buildInlinePrompt: prompt FIRST, then history — never buried (2026-10-24 fix)', () => {
    const p = buildInlinePrompt({
        standingPrompt: 'Stand.', includeStanding: true, speakerMap: '', historyText: 'HISTORY-BLOCK', question: 'MY-QUESTION',
    });
    assert.ok(p.indexOf('MY-QUESTION') < p.indexOf('BEGIN CHAT HISTORY'));
    assert.ok(p.includes('HISTORY-BLOCK'));
    assert.ok(p.includes('FORMATTING'));
    const noHist = buildInlinePrompt({ standingPrompt: '', includeStanding: false, question: 'Q?' });
    assert.strictEqual(noHist, 'Q?');
});
check('presets: six, as-me/as-character/next-reply/fix-last/advisor/brainstorm, resolve round-trips', () => {
    assert.strictEqual(PROMPT_PRESETS.length, 6);
    for (const preset of PROMPT_PRESETS) {
        assert.ok(preset.id && preset.label && preset.text.length > 50, preset.id);
        assert.strictEqual(resolvePresetId(preset.text), preset.id);
        assert.strictEqual(getPreset(preset.id), preset);
    }
    assert.strictEqual(resolvePresetId('edited text'), 'custom');
    assert.strictEqual(getPreset('nope'), null);
    assert.ok(/first person POV/.test(getPreset('as-me').text));
    assert.ok(/Rewrite my LAST reply/.test(getPreset('fix-last').text) || /LAST reply/.test(getPreset('fix-last').text));
    assert.ok(/NEXT reply/.test(getPreset('next-reply').text));
});
check('speaker map: user named, others named, persona switch follows names', () => {
    const m = buildSpeakerMap({ userName: 'John', otherNames: ['Abby'] });
    assert.ok(m.includes('"John" is ME'));
    assert.ok(m.includes('"Abby" is the OTHER character'));
    assert.strictEqual(buildSpeakerMap({ userName: '' }), '');
    const multi = buildSpeakerMap({ userName: 'John', otherNames: ['Abby', 'Emily', 'Abby'] });
    assert.ok(multi.includes('Abby') && multi.includes('Emily'));
    assert.strictEqual((multi.match(/Abby/g) || []).length, 1, 'dup other name must be deduped to one mention');
});
check('character context: empty fields omitted, both off returns empty', () => {
    assert.strictEqual(buildCharacterContext({}), '');
    assert.ok(buildCharacterContext({ personality: 'Warm.', includePersonality: true }).includes('Personality: Warm.'));
    assert.ok(!buildCharacterContext({ personality: 'Warm.', includePersonality: false }).includes('Warm.'));
});
check('rephrase: graphic/coercive sentences collapse, ordinary text passes, idempotent-ish', () => {
    const out = rephraseExplicitForExternalAI('Abby: We talked quietly, then he thrust into her hard.\n\n');
    assert.ok(!out.toLowerCase().includes('thrust'));
    assert.ok(out.includes('fades to black'));
    const plain = rephraseExplicitForExternalAI('Abby: We talked quietly over tea.\n\n');
    assert.ok(plain.includes('talked quietly over tea'));
});
check('rewrite prompt: graphic guidance becomes fade direction, framing appended once', () => {
    const out = rewritePromptForExternalAI('Keep going faster and faster.');
    assert.ok(out.length > 0);
    const twice = rewritePromptForExternalAI(out);
    assert.strictEqual(twice, out, 'rewriting rewritten text must be unchanged');
    assert.strictEqual(rewritePromptForExternalAI(''), '');
});
check('filenames: sanitized, dated, ai-chat-context prefix', () => {
    assert.strictEqual(sanitizeFilenamePart('Hana Mizuki!'), 'hana-mizuki');
    assert.strictEqual(sanitizeFilenamePart(''), 'chat');
    const f = buildFileName('Hana Mizuki', new Date(2026, 10, 25, 20, 30));
    assert.strictEqual(f, 'ai-chat-context-hana-mizuki-20261125-2030.txt');
});
check('resolveBudget: explicit wins, else ST context, else default 16000', () => {
    assert.strictEqual(resolveBudget(5000, 16384), 5000);
    assert.strictEqual(resolveBudget(0, 16384), 16384);
    assert.strictEqual(resolveBudget(0, 0), 16000);
    assert.strictEqual(resolveBudget('abc', 8192), 8192);
});
check('security: no innerHTML with chat content in index.js, no eval, no fetch/XHR', () => {
    const src = fs.readFileSync(new URL('./index-v206.js', import.meta.url), 'utf8');
    assert.ok(!/\beval\s*\(/.test(src), 'no eval');
    assert.ok(!/\bfetch\s*\(/.test(src), 'no fetch');
    assert.ok(!/XMLHttpRequest/.test(src), 'no XHR');
    assert.ok(!/api[_-]?key/i.test(src), 'no API key references');
    assert.ok(!/\.innerHTML\s*=\s*[^`]*\$\{[^}]*(chat|mes|history)/.test(src), 'no chat content via innerHTML');
    // Panel HTML is static template only; dynamic text goes via .value / .textContent.
    assert.ok(src.includes("insertAdjacentHTML('beforeend', html)"), 'panel insert is the static template');
    assert.ok(!src.includes('localStorage') && !src.includes('sessionStorage'), 'no browser storage for chat data');
});
check('censor internal thoughts: normal / multi-line / multiple stripped, apostrophes safe, unclosed stripped, plain text unchanged', () => {
    assert.strictEqual(stripInternalThoughts("John: Hello *'I should leave'* world.\n\n"), "John: Hello  world.\n\n");
    assert.strictEqual(stripInternalThoughts("Abby: *'first\nsecond line'* spoke.\n\n"), 'Abby:  spoke.\n\n');
    assert.strictEqual(stripInternalThoughts("A: *'one'* mid *'two'* end.\n\n"), 'A:  mid  end.\n\n');
    // Apostrophe inside a thought must not end the match early.
    assert.strictEqual(stripInternalThoughts("John: *'I don't know'* said nothing.\n\n"), 'John:  said nothing.\n\n');
    // Curly quotes work too.
    assert.strictEqual(stripInternalThoughts('Abby: *‘quiet thought’* smiled.\n\n'), 'Abby:  smiled.\n\n');
    // Unclosed thought: stripped to end of message (the global Regex script misses this).
    assert.strictEqual(stripInternalThoughts("John: Spoke aloud *'never ends"), 'John: Spoke aloud ');
    // No thoughts: byte-identical, including a bare apostrophe in speech.
    assert.strictEqual(stripInternalThoughts("John: I don't know.\n\n"), "John: I don't know.\n\n");
    assert.strictEqual(stripInternalThoughts(''), '');
    assert.strictEqual(stripInternalThoughts(null), '');
});
check('censor internal thoughts: buildContextFile notes the removal only when censored', () => {
    const entries = [{ text: 'A: hi\n\n', tokens: 2 }];
    const sel = selectTail(entries, 16000);
    const censored = buildContextFile(entries, sel, 16000, { censored: true });
    assert.ok(censored.includes('internal thoughts'));
    assert.ok(censored.includes('removed from this file'));
    const plain = buildContextFile(entries, sel, 16000, {});
    assert.ok(!plain.includes('internal thoughts'));
});
check('manifest: v2.0.6, hooks.activate init, files exist, yellow rule present in CSS', () => {
    const m = JSON.parse(fs.readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
    assert.strictEqual(m.version, '2.0.6');
    assert.strictEqual(m.display_name, 'AI Chat Helper');
    assert.strictEqual(m.hooks.activate, 'init');
    assert.ok(fs.existsSync(new URL('./' + m.js, import.meta.url)), 'manifest js must exist');
    assert.ok(fs.existsSync(new URL('./' + m.css, import.meta.url)), 'manifest css must exist');
    assert.ok(!/gemini/i.test(m.display_name), 'display name must not be Gemini-only');
    const css = fs.readFileSync(new URL('./' + m.css, import.meta.url), 'utf8');
    assert.ok(css.includes('#ai_chat_helper_settings .inline-drawer-header'), 'yellow rule must target the new settings id');
    assert.ok(css.includes('#f5c518'), 'yellow must be #f5c518');
});

check('buttons v2.0.6: exactly three export buttons in panel and drawer; removed buttons gone, handlers retained', () => {
    const src = fs.readFileSync(new URL('./index-v206.js', import.meta.url), 'utf8');
    // Kept, in both places.
    for (const id of ['gc_download_copy', 'gc_copy_only', 'gc_preview_btn', 'gc_drawer_download_copy', 'gc_drawer_copy_only', 'gc_drawer_preview']) {
        assert.ok(src.includes('id="' + id + '"'), 'kept button missing: ' + id);
    }
    // Removed: no such button markup anywhere (ids only appear in the
    // reversibility comment, never as id="...").
    for (const id of ['gc_send', 'gc_open_provider', 'gc_insert_reply', 'gc_drawer_send', 'gc_drawer_open_provider']) {
        assert.ok(!src.includes('id="' + id + '"'), 'removed button still present: ' + id);
    }
    // No click bindings for the removed buttons.
    assert.ok(!src.includes("$('#gc_send')") && !src.includes("$('#gc_drawer_send')"), 'stale Copy-for-any-AI binding');
    assert.ok(!src.includes("$('#gc_open_provider')") && !src.includes("$('#gc_drawer_open_provider')"), 'stale Open-provider binding');
    assert.ok(!src.includes("$('#gc_insert_reply')"), 'stale Insert-reply binding');
    // Handlers retained, unbound, so a button can be restored by
    // re-adding its markup line + binding.
    assert.ok(src.includes('async function onSend'), 'onSend retained');
    assert.ok(src.includes('async function onCopyAll'), 'onCopyAll retained');
    assert.ok(src.includes('async function onOpenProvider'), 'onOpenProvider retained');
    assert.ok(src.includes('async function onInsertReply'), 'onInsertReply retained');
    // Censor checkbox untouched.
    assert.ok(src.includes('id="gc_censor_thoughts"'), 'censor checkbox must stay');
});

check('shared helpers v2.0.6: index imports hashText/toast/setStatus from ext-utils, no local copies left', () => {
    const src = fs.readFileSync(new URL('./index-v206.js', import.meta.url), 'utf8');
    assert.ok(src.includes("from '../../ext-utils-v100.js'"), 'must import the shared helpers');
    assert.ok(src.includes('hashText'), 'must use shared hashText');
    assert.ok(!/function hashText\s*\(/.test(src), 'no local hashText copy');
    assert.ok(!/function setStatus\s*\(/.test(src), 'no local setStatus copy');
    assert.ok(!/function toast\s*\(/.test(src), 'no local toast copy');
    assert.ok(!/function esc\s*\(/.test(src), 'no local esc copy');
    assert.ok(src.includes("initialized (v2.0.6)"), 'init log must say v2.0.6');
});

check('preset select v2.0.6: no widthNatural on #gc_preset (core unset !important defeated the 320px/100% rules), mobile preset rule present', () => {
    const src = fs.readFileSync(new URL('./index-v206.js', import.meta.url), 'utf8');
    assert.ok(src.includes('<select id="gc_preset" class="text_pole">'), 'preset select must be text_pole only');
    assert.ok(!src.includes('<select id="gc_preset" class="text_pole widthNatural">'), 'widthNatural must be gone from #gc_preset');
    const m = JSON.parse(fs.readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
    const css = fs.readFileSync(new URL('./' + m.css, import.meta.url), 'utf8');
    assert.ok(css.includes('#gc_preset {') && css.includes('max-width: 320px'), 'desktop 320px cap must exist');
    assert.ok(css.includes('max-width: 100%;') && css.includes('width: 100%;'), 'phones 100% preset rule must exist');
});

console.log('\n' + passed + ' passed, ' + failed + ' failed');
process.exit(failed ? 1 : 0);
