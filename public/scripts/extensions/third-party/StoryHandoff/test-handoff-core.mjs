// Story Handoff tests — run: node test-handoff-core.mjs
import assert from 'node:assert';
import {
    DEFAULT_PROMPT_TEMPLATE,
    DEFAULT_POLISH_TEMPLATE,
    RESPONSE_MODES,
    MODE_LABELS,
    promptTemplateForMode,
    buildPrompt,
    withExtraRequest,
    FRAMING_TEXT,
    withFraming,
    messageText,
    selectTranscript,
    latestSummary,
    keyMatches,
    selectWorldEntries,
    sanitizeFileStem,
    contextFileName,
    estimateTokens,
    buildContextFile,
    panelToggleLabel, panelOpenIndicatorClass,
    wandEntryVisible,
    panelVisible,
    normalizePanelMode,
    panelMode,
    countIncludesOn,
    HELP_TEXTS,
    helpIconHtml,
    TRANSCRIPT_PRESETS,
    TRANSCRIPT_ALL_COUNT,
    DEFAULT_TRANSCRIPT_COUNT,
    normalizeTranscriptCount,
    transcriptSelection,
    transcriptQuickPickHtml,
} from './handoff-core.js';

// ---------- template substitution ----------
{
    const out = buildPrompt('I play {{user}} opposite {{char}}. Persona: {{persona}}', {
        char: 'Mara Venn', user: 'Tobin', persona: 'A ferryman with a brass key.',
    });
    assert.strictEqual(out, 'I play Tobin opposite Mara Venn. Persona: A ferryman with a brass key.');
    // Whitespace inside braces is tolerated; unknown placeholders stay.
    assert.strictEqual(buildPrompt('{{ user }} / {{unknown}}', { user: 'Tobin' }), 'Tobin / {{unknown}}');
    // Missing values substitute as empty, never "undefined".
    assert.strictEqual(buildPrompt('[{{char}}]', {}), '[]');
}

// ---------- mode template selection ----------
{
    assert.deepEqual(RESPONSE_MODES, ['reply', 'polish']);
    assert.strictEqual(MODE_LABELS.reply, 'Write my reply');
    assert.strictEqual(MODE_LABELS.polish, 'Polish my draft');
    // Defaults when nothing stored.
    assert.strictEqual(promptTemplateForMode('reply', {}), DEFAULT_PROMPT_TEMPLATE);
    assert.strictEqual(promptTemplateForMode('polish', {}), DEFAULT_POLISH_TEMPLATE);
    // Stored values win, per mode, independently.
    const pair = { replyTemplate: 'REPLY {{user}}', polishTemplate: 'POLISH {{user}}' };
    assert.strictEqual(promptTemplateForMode('reply', pair), 'REPLY {{user}}');
    assert.strictEqual(promptTemplateForMode('polish', pair), 'POLISH {{user}}');
    // Blank stored value falls back to that mode's default.
    assert.strictEqual(promptTemplateForMode('polish', { polishTemplate: '   ' }), DEFAULT_POLISH_TEMPLATE);
    // Unknown mode reads as reply.
    assert.strictEqual(promptTemplateForMode('nope', pair), 'REPLY {{user}}');
    // Substitution works in BOTH modes' templates.
    assert.strictEqual(
        buildPrompt(promptTemplateForMode('reply', pair), { user: 'Tobin' }),
        'REPLY Tobin');
    assert.strictEqual(
        buildPrompt(promptTemplateForMode('polish', pair), { user: 'Tobin' }),
        'POLISH Tobin');
    // The built-in defaults substitute cleanly too.
    for (const t of [DEFAULT_PROMPT_TEMPLATE, DEFAULT_POLISH_TEMPLATE]) {
        const out = buildPrompt(t, { char: 'Mara Venn', user: 'Tobin', persona: 'A ferryman.' });
        assert.ok(!out.includes('{{'), `unsubstituted placeholder left in: ${out.slice(0, 80)}`);
        assert.ok(out.includes('Tobin'));
    }
    // The reply default asks for first person and only the reply.
    assert.ok(DEFAULT_PROMPT_TEMPLATE.includes('first person'));
    assert.ok(DEFAULT_PROMPT_TEMPLATE.includes('Output only the reply text'));
    // The polish default treats the pasted text as GUIDANCE, not a
    // draft: no echoing it back, a full descriptive reply instead.
    assert.ok(DEFAULT_POLISH_TEMPLATE.includes('GUIDANCE, not a draft'));
    assert.ok(DEFAULT_POLISH_TEMPLATE.includes('Do NOT copy it back'));
    assert.ok(DEFAULT_POLISH_TEMPLATE.includes('show, don\'t tell'));
    assert.ok(DEFAULT_POLISH_TEMPLATE.includes('Output only the reply text'));
    // The reply default also demands descriptive richness.
    assert.ok(DEFAULT_PROMPT_TEMPLATE.includes('show, don\'t tell'));
    // Both defaults carry the {{user}}-only voice rule, prominently.
    for (const t of [DEFAULT_PROMPT_TEMPLATE, DEFAULT_POLISH_TEMPLATE]) {
        assert.ok(t.includes('ALL speech and narration'));
        assert.ok(t.includes('do not play their turn'));
    }
}

// ---------- generic, not product-specific ----------
{
    // No hosted product is named anywhere in the defaults or help.
    const corpus = [DEFAULT_PROMPT_TEMPLATE, DEFAULT_POLISH_TEMPLATE, ...Object.values(HELP_TEXTS)].join('\n');
    assert.ok(!/gemini|chatgpt|claude|copilot|perplexity/i.test(corpus), 'a product name leaked into defaults/help');
}

// ---------- extra request ----------
{
    const base = buildPrompt(DEFAULT_PROMPT_TEMPLATE, { char: 'Mara Venn', user: 'Tobin', persona: 'x' });
    // Empty / whitespace / missing: the prompt is byte-identical.
    assert.strictEqual(withExtraRequest(base, ''), base);
    assert.strictEqual(withExtraRequest(base, '   \n '), base);
    assert.strictEqual(withExtraRequest(base, undefined), base);
    assert.strictEqual(withExtraRequest(base, null), base);
    // Non-empty: appended verbatim, clearly delimited, after the template.
    const out = withExtraRequest(base, 'Keep it under 80 words and make it tense.');
    assert.ok(out.startsWith(base));
    assert.ok(out.includes('\n---\n'));
    assert.ok(out.includes('Extra request for this reply'));
    assert.ok(out.endsWith('Keep it under 80 words and make it tense.'));
    // His text is verbatim even with odd spacing inside.
    const odd = withExtraRequest('P', '  two  spaces\nand a newline  ');
    assert.ok(odd.includes('two  spaces\nand a newline'));
}

// ---------- mature-theme framing snippet ----------
{
    // The framing is NOT baked into either editable template.
    assert.ok(!DEFAULT_PROMPT_TEMPLATE.includes('work of fiction between adults'));
    assert.ok(!DEFAULT_POLISH_TEMPLATE.includes('work of fiction between adults'));
    assert.ok(FRAMING_TEXT.includes('work of fiction between adults'));
    assert.ok(FRAMING_TEXT.includes('write like a novelist'));
    assert.ok(FRAMING_TEXT.includes('don\'t shy away from, sanitize, or moralize'));
    // On: appended as its own delimited section, in BOTH modes.
    for (const t of [DEFAULT_PROMPT_TEMPLATE, DEFAULT_POLISH_TEMPLATE]) {
        const built = buildPrompt(t, { char: 'Mara Venn', user: 'Tobin', persona: 'x' });
        const framed = withFraming(built, true);
        assert.ok(framed.startsWith(built));
        assert.ok(framed.includes('\n---\nFraming for this story:\n'));
        assert.ok(framed.endsWith(FRAMING_TEXT));
        // Off: byte-identical, framing absent entirely.
        const unframed = withFraming(built, false);
        assert.strictEqual(unframed, built);
        assert.ok(!unframed.includes('Framing for this story'));
        assert.ok(!unframed.includes('novelist'));
    }
    // Pipeline order: template, then framing, then the extra request.
    const full = withExtraRequest(withFraming('BASE', true), 'EXTRA ASK');
    assert.ok(full.indexOf('Framing for this story') < full.indexOf('Extra request for this reply'));
    assert.ok(full.endsWith('EXTRA ASK'));
}

// ---------- message text / swipes ----------
{
    assert.strictEqual(messageText({ mes: 'plain' }), 'plain');
    assert.strictEqual(messageText({ mes: 'old', swipes: ['a', 'b'], swipe_id: 1 }), 'b');
    assert.strictEqual(messageText({ mes: 'old', swipes: ['a', 'b'], swipe_id: 0 }), 'a');
    // Out-of-range swipe index clamps instead of throwing.
    assert.strictEqual(messageText({ mes: 'old', swipes: ['a'], swipe_id: 9 }), 'a');
    assert.strictEqual(messageText(null), '');
    assert.strictEqual(messageText({}), '');
}

// ---------- transcript selection ----------
const chatFixture = [
    { name: 'Mara Venn', is_user: false, is_system: false, mes: 'The ferry bell rings twice.' }, // greeting
    { name: 'Tobin', is_user: true, is_system: false, mes: 'I grab my coat.' },
    { name: 'System', is_user: false, is_system: true, mes: 'hidden note' },
    { name: 'Mara Venn', is_user: false, is_system: false, mes: 'first draft', swipes: ['first draft', 'second draft'], swipe_id: 1 },
    { name: 'Tobin', is_user: true, is_system: false, mes: '   ' }, // empty: excluded
    { name: 'Mara Venn', is_user: false, is_system: false, mes: 'Mind the lantern, Tobin.' },
];
{
    const all = selectTranscript(chatFixture, 50);
    assert.strictEqual(all.length, 4); // system + empty excluded
    assert.deepEqual(all.map(m => m.text), [
        'The ferry bell rings twice.',
        'I grab my coat.',
        'second draft', // selected swipe, not the first
        'Mind the lantern, Tobin.',
    ]);
    assert.strictEqual(all[1].isUser, true);
    // Trimming keeps the LAST N; the greeting falls out of range.
    const last2 = selectTranscript(chatFixture, 2);
    assert.deepEqual(last2.map(m => m.text), ['second draft', 'Mind the lantern, Tobin.']);
    // …and is included when it is in range.
    const last4 = selectTranscript(chatFixture, 4);
    assert.strictEqual(last4[0].text, 'The ferry bell rings twice.');
    // Degenerate inputs.
    assert.deepEqual(selectTranscript(null, 5), []);
    assert.deepEqual(selectTranscript([], 5), []);
}

// ---------- summary ----------
{
    const msgs = [
        { mes: 'a', extra: { memory: 'older summary' } },
        { mes: 'b' },
        { mes: 'c', extra: { memory: '  newest summary  ' } },
        { mes: 'd', extra: {} },
    ];
    assert.strictEqual(latestSummary(msgs), 'newest summary');
    assert.strictEqual(latestSummary([{ mes: 'x' }]), '');
    assert.strictEqual(latestSummary(null), '');
}

// ---------- world info selection ----------
{
    assert.ok(keyMatches('lantern', 'Mind the Lantern, Tobin.'));
    assert.ok(keyMatches('lantern', 'Mind the lantern.', { caseSensitive: true }));
    assert.ok(!keyMatches('Lantern', 'Mind the lantern.', { caseSensitive: true }));
    assert.ok(keyMatches('Lantern', 'Mind the Lantern.', { caseSensitive: true }));
    assert.ok(keyMatches('bell', 'the bell rings', { matchWholeWords: true }));
    assert.ok(!keyMatches('bell', 'the doorbell rings', { matchWholeWords: true }));
    assert.ok(keyMatches('/ferry.*bell/', 'the ferry bell'));
    assert.ok(!keyMatches('/[/', 'anything')); // broken regex never throws

    const entries = [
        { key: [], content: 'The ferry runs until October.', constant: true, comment: 'Ferry' },
        { key: ['lantern'], content: 'The lantern is brass.', constant: false },
        { key: ['dragon'], content: 'Dragons exist.', constant: false },
        { key: [], content: 'Disabled constant.', constant: true, disable: true },
        { key: ['lantern'], content: '   ', constant: false }, // empty content: dropped
    ];
    const kept = selectWorldEntries(entries, 'Mind the lantern, Tobin.');
    assert.deepEqual(kept.map(e => e.content), ['The ferry runs until October.', 'The lantern is brass.']);
    assert.deepEqual(selectWorldEntries(null, 'x'), []);
    assert.deepEqual(selectWorldEntries(entries, ''), [entries[0]]); // constants survive an empty scan
}

// ---------- filename ----------
{
    assert.strictEqual(contextFileName('Mara Venn'), 'story-context-mara-venn.md');
    assert.strictEqual(contextFileName('Mara Venn'), contextFileName('Mara Venn')); // stable
    assert.ok(!/\(1\)|\d{4}-\d{2}|copy/i.test(contextFileName('Mara Venn'))); // no counters/timestamps
    assert.strictEqual(contextFileName('  Élodie!! '), 'story-context-lodie.md');
    assert.strictEqual(contextFileName(''), 'story-context-character.md');
    assert.strictEqual(sanitizeFileStem('A  B__C'), 'a-b-c');
    // Path characters and separators can never survive into a filename.
    assert.strictEqual(contextFileName('A/B\\C:D*E?F"G<H>I|J'), 'story-context-a-b-c-d-e-f-g-h-i-j.md');
    // Very long names are capped (60-char stem) with no dangling dash.
    const long = contextFileName('x'.repeat(200));
    assert.strictEqual(long, `story-context-${'x'.repeat(60)}.md`);
    assert.ok(contextFileName('word '.repeat(30)).length <= 'story-context-.md'.length + 60);
}

// ---------- token estimate ----------
{
    assert.strictEqual(estimateTokens(''), 0);
    assert.strictEqual(estimateTokens('abcd'), 1);
    assert.strictEqual(estimateTokens('abcde'), 2);
}

// ---------- full assembly ----------
const fullInput = {
    charName: 'Mara Venn',
    dateStr: '12/3/2026, 9:00 PM',
    card: {
        description: 'Mara Venn keeps the Gull Rock lighthouse.',
        personality: 'Dry, patient, stubborn.',
        scenario: 'A night ferry crossing.',
    },
    persona: { name: 'Tobin', description: 'Tobin is the new ferryman. He carries a brass key.' },
    worldEntries: [
        { comment: 'Ferry', content: 'The ferry runs until October.' },
        { content: 'The lantern is brass.' },
    ],
    ledger: { hot: 'Tobin holds: brass key.', cold: 'The ferry ends in October.' },
    summary: 'Tobin arrived at Gull Rock and met Mara.',
    transcript: selectTranscript(chatFixture, 50),
    include: { card: true, persona: true, lorebook: true, ledger: true, summary: true, transcript: true },
    promptInFile: false,
    promptText: '',
};
{
    const built = buildContextFile(fullInput);
    const md = built.markdown;
    assert.deepEqual(built.sections, ['Character card', 'Scenario', 'Persona', 'Lorebook', 'Ledger', 'Summary', 'Transcript']);
    assert.strictEqual(built.messageCount, 4);
    assert.strictEqual(built.approxTokens, estimateTokens(md));
    // Section order per spec: title, card, scenario, persona, WI, ledger, summary, transcript.
    const order = ['# Story context — Mara Venn', '# Character — Mara Venn', '# Scenario', '# My persona — Tobin',
        '# World info', '# Story ledger', '# Story summary so far', '# Conversation so far'];
    let last = -1;
    for (const h of order) {
        const idx = md.indexOf(h);
        assert.ok(idx > last, `section out of order or missing: ${h}`);
        last = idx;
    }
    assert.ok(md.includes('Mara Venn keeps the Gull Rock lighthouse.'));
    assert.ok(md.includes('Tobin is the new ferryman.'));
    assert.ok(md.includes('### Ferry'));
    assert.ok(md.includes('Tobin holds: brass key.'));
    assert.ok(md.includes('Tobin arrived at Gull Rock and met Mara.'));
    assert.ok(md.includes('**Mara Venn:** Mind the lantern, Tobin.'));
    assert.ok(!md.includes('hidden note'));
}

// ---------- toggles + graceful absence ----------
{
    // Everything optional absent/off: file still has title + transcript.
    const bare = buildContextFile({
        charName: 'Mara Venn',
        dateStr: '',
        card: {},
        persona: {},
        worldEntries: [],
        ledger: null,
        summary: '',
        transcript: selectTranscript(chatFixture, 50),
        include: { card: true, persona: true, lorebook: true, ledger: true, summary: true, transcript: true },
    });
    assert.deepEqual(bare.sections, ['Transcript']);
    assert.ok(!bare.markdown.includes('# Character'));
    assert.ok(!bare.markdown.includes('# Story ledger'));

    // Individual toggles remove exactly their section (follow-up
    // exports in a hosted chat that already has the card/persona/WI).
    const noCardEtc = buildContextFile({
        ...fullInput,
        include: { card: false, persona: false, lorebook: false, scenario: false, ledger: true, summary: true, transcript: true },
    });
    assert.deepEqual(noCardEtc.sections, ['Ledger', 'Summary', 'Transcript']);
    assert.ok(!noCardEtc.markdown.includes('Gull Rock lighthouse'));

    // Transcript off: no conversation section, count reads 0.
    const noTranscript = buildContextFile({
        ...fullInput,
        include: { card: true, persona: true, lorebook: true, ledger: true, summary: true, transcript: false },
    });
    assert.deepEqual(noTranscript.sections, ['Character card', 'Scenario', 'Persona', 'Lorebook', 'Ledger', 'Summary']);
    assert.strictEqual(noTranscript.messageCount, 0);

    // Ledger with only a hot tier still renders.
    const hotOnly = buildContextFile({ ...fullInput, ledger: { hot: 'Only hot.', cold: '' } });
    assert.ok(hotOnly.sections.includes('Ledger'));
    assert.ok(hotOnly.markdown.includes('Only hot.'));
    assert.ok(!hotOnly.markdown.includes('## Established facts'));
}

// ---------- combined mode: prompt at top ----------
{
    const prompt = buildPrompt(DEFAULT_PROMPT_TEMPLATE, { char: 'Mara Venn', user: 'Tobin', persona: 'x' });
    const combined = buildContextFile({ ...fullInput, promptInFile: true, promptText: prompt });
    assert.strictEqual(combined.sections[0], 'Prompt');
    assert.ok(combined.markdown.startsWith('You are helping continue a roleplay story.'));
    assert.ok(combined.markdown.indexOf('# Story context') > combined.markdown.indexOf('---'));
    // Off: no prompt text anywhere in the file.
    const separate = buildContextFile({ ...fullInput, promptInFile: false, promptText: prompt });
    assert.ok(!separate.markdown.includes('You are helping continue a roleplay story.'));
}

// ---------- new includes (v1.3.0): author's note, scenario split,
// examples, system prompt, post-history ----------
{
    const rich = {
        ...fullInput,
        authorsNote: 'Keep the ferry bell motif in every scene.',
        examples: '<START>\n{{user}}: Mind the lantern.\n{{char}}: Always do, ferryman.',
        systemPrompt: 'You are Mara Venn, keeper of Gull Rock.',
        postHistory: 'Answer in Mara\'s voice only.',
        include: { card: true, persona: true, lorebook: true, ledger: true, summary: true, transcript: true, authorsNote: true, scenario: true, examples: true, systemPrompt: true, postHistory: true },
    };
    const built = buildContextFile(rich);
    assert.deepEqual(built.sections, ['Character card', 'Scenario', 'Example dialogues', 'Persona', "Author's Note", 'System prompt', 'Post-history instructions', 'Lorebook', 'Ledger', 'Summary', 'Transcript']);
    assert.ok(built.markdown.includes('# Author\'s Note\n\nKeep the ferry bell motif in every scene.'));
    assert.ok(built.markdown.includes('# Example dialogues — Mara Venn'));
    assert.ok(built.markdown.includes('# System prompt in effect\n\nYou are Mara Venn, keeper of Gull Rock.'));
    assert.ok(built.markdown.includes('# Post-history instructions\n\nAnswer in Mara\'s voice only.'));
    // Scenario is no longer inside the card section.
    const cardBlock = built.markdown.slice(built.markdown.indexOf('# Character —'), built.markdown.indexOf('# Scenario'));
    assert.ok(!cardBlock.includes('A night ferry crossing.'));
    assert.ok(built.markdown.includes('# Scenario\n\nA night ferry crossing.'));

    // Each new toggle removes exactly its own section.
    for (const [key, marker] of [['authorsNote', 'ferry bell motif'], ['examples', 'Always do, ferryman'], ['systemPrompt', 'keeper of Gull Rock'], ['postHistory', 'Answer in Mara']]) {
        const off = buildContextFile({ ...rich, include: { ...rich.include, [key]: false } });
        assert.ok(!off.markdown.includes(marker), `toggle off failed: ${key}`);
    }
    // Scenario off: scenario text gone even though the card is on.
    const noScenario = buildContextFile({ ...rich, include: { ...rich.include, scenario: false } });
    assert.ok(!noScenario.markdown.includes('A night ferry crossing.'));
    assert.ok(noScenario.markdown.includes('Mara Venn keeps the Gull Rock lighthouse.'));
    // Card off but scenario on: scenario still exports on its own.
    const scenarioOnly = buildContextFile({ ...rich, include: { ...rich.include, card: false } });
    assert.ok(scenarioOnly.sections.includes('Scenario'));
    assert.ok(!scenarioOnly.sections.includes('Character card'));
    // Override labelling.
    const overridden = buildContextFile({ ...rich, scenarioFromOverride: true });
    assert.ok(overridden.markdown.includes('# Scenario (chat override)'));
    // Empty new inputs emit nothing even with toggles on.
    const empty = buildContextFile({ ...fullInput, authorsNote: '  ', examples: '', systemPrompt: '', postHistory: '' });
    assert.ok(!empty.sections.includes("Author's Note"));
    assert.ok(!empty.sections.includes('Example dialogues'));
    assert.ok(!empty.sections.includes('System prompt'));
    assert.ok(!empty.sections.includes('Post-history instructions'));
}

// ---------- requested-but-missing note (v1.4.0) ----------
{
    // Checked includes with no data are NAMED in the file, with
    // the caller's reason when one is supplied — never silently
    // omitted. Toggles that are OFF are not "missing".
    const built = buildContextFile({
        charName: 'Mara Venn',
        card: {},
        persona: {},
        worldEntries: [],
        ledger: null,
        summary: '',
        transcript: selectTranscript(chatFixture, 50),
        include: { card: true, persona: true, lorebook: true, ledger: true, summary: true, transcript: true, scenario: false },
        missingReasons: { ledger: 'Consistent Story is disabled — turn it on in Manage Extensions to export its ledger.' },
    });
    assert.deepEqual(built.sections, ['Transcript']);
    assert.deepEqual(built.missing.map(m => m.key), ['card', 'examples', 'persona', 'authorsNote', 'systemPrompt', 'postHistory', 'lorebook', 'ledger', 'summary']);
    assert.ok(built.markdown.includes('# Requested but not included'));
    assert.ok(built.markdown.includes('Consistent Story ledger — Consistent Story is disabled'));
    assert.ok(built.markdown.includes('Story summary — no data in this chat.'));
    assert.ok(!built.markdown.includes('Scenario —'));
    // Full data (the rich fixture carries every include): no
    // missing note at all.
    const full = buildContextFile({
        ...fullInput,
        authorsNote: 'Keep the ferry bell motif in every scene.',
        examples: '<START>\n{{user}}: Mind the lantern.\n{{char}}: Always do, ferryman.',
        systemPrompt: 'You are Mara Venn, keeper of Gull Rock.',
        postHistory: 'Answer in Mara\'s voice only.',
        include: { card: true, persona: true, lorebook: true, ledger: true, summary: true, transcript: true, authorsNote: true, scenario: true, examples: true, systemPrompt: true, postHistory: true },
    });
    assert.deepEqual(full.missing, []);
    assert.ok(!full.markdown.includes('# Requested but not included'));
}

// ---------- panel mode + include counting (v1.3.0) ----------
{
    assert.strictEqual(normalizePanelMode('center'), 'center');
    assert.strictEqual(normalizePanelMode('side'), 'side');
    assert.strictEqual(normalizePanelMode('bogus'), 'side');
    assert.strictEqual(normalizePanelMode(undefined), 'side');
    assert.strictEqual(panelMode({ panelMode: 'center' }), 'center');
    assert.strictEqual(panelMode({}), 'side');
    assert.strictEqual(panelMode(null), 'side');
    assert.strictEqual(countIncludesOn({ a: true, b: false, c: true }, ['a', 'b', 'c']), 2);
    assert.strictEqual(countIncludesOn({}, ['a']), 0);
    assert.strictEqual(countIncludesOn(null, ['a']), 0);
    assert.strictEqual(countIncludesOn({ a: true }, null), 0);
}

// ---------- help texts ----------
{
    const required = ['enabled', 'mode', 'promptTemplate', 'polishTemplate', 'extraRequest', 'framing',
        'transcriptCount', 'includeCard', 'includePersona', 'includeLorebook',
        'includeLedger', 'includeSummary', 'includeTranscript', 'promptInFile', 'status',
        'includeScenario', 'includeExamples', 'includeAuthorsNote', 'includeSystemPrompt',
        'includePostHistory', 'includesToggle', 'estimate', 'popout'];
    for (const key of required) {
        assert.ok(typeof HELP_TEXTS[key] === 'string' && HELP_TEXTS[key].length > 20, `help text missing/short: ${key}`);
        const html = helpIconHtml(key);
        assert.ok(html.includes('fa-circle-info'), `icon missing for ${key}`);
        assert.ok(html.includes('opacity50p'), `opacity class missing for ${key}`);
    }
    // Quotes in a tooltip cannot break out of the title attribute.
    assert.ok(!helpIconHtml('mode').includes('"Write my reply": it drafts'));
}

// ---------- panel / wand-menu state ----------
// One wand entry toggles the panel. Breakage classification (a)
// INTENTIONAL (the owner's explicit direction, 2026-12-05): the
// Show/Hide label wording is superseded by a STATIC label —
// 'AI Story Helper' in both states — with the open state carried
// by an eye / eye-slash indicator class instead. These assertions
// protect the NEW behaviour: label identical in both states, and
// the indicator differing by state.
// The entry exists only while the extension is enabled; the panel
// shows only while enabled AND left open (persisted panelOpen).
{
    assert.strictEqual(panelToggleLabel(false), 'AI Story Helper');
    assert.strictEqual(panelToggleLabel(true), 'AI Story Helper');
    assert.strictEqual(panelToggleLabel(false), panelToggleLabel(true));
    assert.strictEqual(panelOpenIndicatorClass(true), 'fa-eye');
    assert.strictEqual(panelOpenIndicatorClass(false), 'fa-eye-slash');
    assert.notStrictEqual(panelOpenIndicatorClass(true), panelOpenIndicatorClass(false));
    assert.strictEqual(wandEntryVisible({ enabled: true }), true);
    assert.strictEqual(wandEntryVisible({ enabled: false }), false);
    assert.strictEqual(wandEntryVisible({}), false);
    assert.strictEqual(wandEntryVisible(), false);
    assert.strictEqual(wandEntryVisible(null), false);
    assert.strictEqual(panelVisible({ enabled: true, panelOpen: true }), true);
    assert.strictEqual(panelVisible({ enabled: true, panelOpen: false }), false);
    assert.strictEqual(panelVisible({ enabled: false, panelOpen: true }), false);
    assert.strictEqual(panelVisible({ enabled: false, panelOpen: false }), false);
    assert.strictEqual(panelVisible(), false);
    assert.strictEqual(panelVisible(null), false);
}

// ---------- per-section preview texts (v1.7.0) ----------
// Protects: "per-item Preview shows exactly what export includes
// — owner's explicit request 2026-12-05". The panel's Preview
// button must show, for each include, the EXACT text that section
// contributes to the context file — so buildContextFile exposes
// the per-section parts it assembled (sectionTexts), keyed by the
// include key, instead of the preview re-rendering anything.
// A section text is present only when the section is actually
// emitted (toggle on AND content present); a requested-but-empty
// section has NO section text and appears in `missing` instead,
// which is how the preview knows to say "no content" plainly.
{
    const rich = {
        ...fullInput,
        authorsNote: 'Keep the ferry bell motif in every scene.',
        examples: '<START>\n{{user}}: Mind the lantern.\n{{char}}: Always do, ferryman.',
        systemPrompt: 'You are Mara Venn, keeper of Gull Rock.',
        postHistory: 'Answer in Mara\'s voice only.',
        include: { card: true, persona: true, lorebook: true, ledger: true, summary: true, transcript: true, authorsNote: true, scenario: true, examples: true, systemPrompt: true, postHistory: true },
    };
    const built = buildContextFile(rich);
    const st = built.sectionTexts;
    assert.ok(st && typeof st === 'object', 'sectionTexts missing from build result');
    assert.deepEqual(Object.keys(st).sort(), ['authorsNote', 'card', 'examples', 'ledger', 'lorebook', 'persona', 'postHistory', 'scenario', 'summary', 'systemPrompt', 'transcript']);
    // Exact literals — the preview shows these strings verbatim.
    assert.strictEqual(st.card, '# Character — Mara Venn\n\n## Description\n\nMara Venn keeps the Gull Rock lighthouse.\n\n## Personality\n\nDry, patient, stubborn.');
    assert.strictEqual(st.scenario, '# Scenario\n\nA night ferry crossing.');
    assert.strictEqual(st.persona, '# My persona — Tobin\n\nTobin is the new ferryman. He carries a brass key.');
    assert.strictEqual(st.authorsNote, '# Author\'s Note\n\nKeep the ferry bell motif in every scene.');
    assert.strictEqual(st.systemPrompt, '# System prompt in effect\n\nYou are Mara Venn, keeper of Gull Rock.');
    assert.strictEqual(st.postHistory, '# Post-history instructions\n\nAnswer in Mara\'s voice only.');
    assert.strictEqual(st.lorebook, '# World info\n\n### Ferry\n\nThe ferry runs until October.\n\nThe lantern is brass.');
    assert.strictEqual(st.ledger, '# Story ledger\n\n## Current state\n\nTobin holds: brass key.\n\n## Established facts\n\nThe ferry ends in October.');
    assert.strictEqual(st.summary, '# Story summary so far\n\nTobin arrived at Gull Rock and met Mara.');
    assert.ok(st.transcript.startsWith('# Conversation so far\n\n'));
    assert.ok(st.transcript.includes('**Mara Venn:** Mind the lantern, Tobin.'));
    // Every section text appears verbatim in the exported file.
    for (const [key, text] of Object.entries(st)) {
        assert.ok(built.markdown.includes(text), `section text not verbatim in markdown: ${key}`);
    }
    // The prompt-at-top section is previewable too.
    const prompt = buildPrompt(DEFAULT_PROMPT_TEMPLATE, { char: 'Mara Venn', user: 'Tobin', persona: 'x' });
    const combined = buildContextFile({ ...rich, promptInFile: true, promptText: prompt });
    assert.strictEqual(combined.sectionTexts.prompt, prompt.trim());
    assert.ok(combined.markdown.includes(combined.sectionTexts.prompt));
    const separate = buildContextFile({ ...rich, promptInFile: false, promptText: prompt });
    assert.ok(!('prompt' in separate.sectionTexts));
    // Toggle OFF: no section text for that include.
    const off = buildContextFile({ ...rich, include: { ...rich.include, card: false, transcript: false } });
    assert.ok(!('card' in off.sectionTexts));
    assert.ok(!('transcript' in off.sectionTexts));
    // Requested but EMPTY: no section text, named in missing —
    // the preview's "no content" state keys off exactly this.
    const empty = buildContextFile({ ...rich, summary: '  ', authorsNote: '' });
    assert.ok(!('summary' in empty.sectionTexts));
    assert.ok(!('authorsNote' in empty.sectionTexts));
    assert.ok(empty.missing.some(m => m.key === 'summary'));
    assert.ok(empty.missing.some(m => m.key === 'authorsNote'));
    // Hot-only ledger: the section text carries only the hot tier.
    const hotOnly = buildContextFile({ ...fullInput, ledger: { hot: 'Only hot.', cold: '' } });
    assert.strictEqual(hotOnly.sectionTexts.ledger, '# Story ledger\n\n## Current state\n\nOnly hot.');
}

// ---------- transcript quick-pick (v1.8.0) ----------
// The owner's ask (2026-12-08): pills 1 / 2 / 4 / 8 / All under the
// Transcript checkbox, default 2, plus a small Custom number box.
// ONE stored setting (transcriptCount) — the pills and the Custom
// box both write it, and the selection state is DERIVED from it:
// 0 = All (selectTranscript treats 0 as no trim), a preset value
// selects its pill, anything else is a Custom value. These
// assertions protect the NEW behaviour; none of the exported
// helpers exist in v1.7.2, so this block fails on the old code.
{
    assert.deepEqual(TRANSCRIPT_PRESETS, [1, 2, 4, 8]);
    assert.strictEqual(TRANSCRIPT_ALL_COUNT, 0);
    assert.strictEqual(DEFAULT_TRANSCRIPT_COUNT, 2);

    // Normalisation: fresh default is 2; All (0) survives; junk
    // falls back to the default; fractions floor; negatives reset.
    assert.strictEqual(normalizeTranscriptCount(undefined), 2);
    assert.strictEqual(normalizeTranscriptCount('bogus'), 2);
    assert.strictEqual(normalizeTranscriptCount(0), 0);
    assert.strictEqual(normalizeTranscriptCount(1), 1);
    assert.strictEqual(normalizeTranscriptCount(50), 50);
    assert.strictEqual(normalizeTranscriptCount(4.9), 4);
    assert.strictEqual(normalizeTranscriptCount(-3), 2);
    assert.strictEqual(normalizeTranscriptCount('8'), 8);

    // Derived selection: preset / all / custom.
    assert.deepEqual(transcriptSelection(1), { type: 'preset', count: 1 });
    assert.deepEqual(transcriptSelection(2), { type: 'preset', count: 2 });
    assert.deepEqual(transcriptSelection(4), { type: 'preset', count: 4 });
    assert.deepEqual(transcriptSelection(8), { type: 'preset', count: 8 });
    assert.deepEqual(transcriptSelection(0), { type: 'all', count: 0 });
    assert.deepEqual(transcriptSelection(50), { type: 'custom', count: 50 });
    assert.deepEqual(transcriptSelection(3), { type: 'custom', count: 3 });
    assert.deepEqual(transcriptSelection(undefined), { type: 'preset', count: 2 });

    // The stored values drive selectTranscript exactly as the UI
    // promises: last N for a preset/custom, everything for All.
    const chat = Array.from({ length: 12 }, (_, i) => ({ name: 'Mara', mes: `m${i}` }));
    assert.strictEqual(selectTranscript(chat, normalizeTranscriptCount(2)).length, 2);
    assert.strictEqual(selectTranscript(chat, normalizeTranscriptCount(8)).length, 8);
    assert.strictEqual(selectTranscript(chat, normalizeTranscriptCount(50)).length, 12);
    assert.strictEqual(selectTranscript(chat, TRANSCRIPT_ALL_COUNT).length, 12);
    assert.strictEqual(selectTranscript(chat, normalizeTranscriptCount(2)).at(-1).text, 'm11');

    // Quick-pick HTML: exactly the five pills, in order, with only
    // the derived selection highlighted; the Custom box carries a
    // value ONLY for a custom selection (a pill clears it).
    const pillsOf = html => [...html.matchAll(/data-tcount="([^"]+)"[^>]*>([^<]*)</g)].map(m => [m[1], m[2]]);
    const html2 = transcriptQuickPickHtml(2);
    assert.deepEqual(pillsOf(html2), [['1', '1'], ['2', '2'], ['4', '4'], ['8', '8'], ['all', 'All']]);
    assert.strictEqual((html2.match(/sh_selected/g) || []).length, 1);
    assert.ok(/data-tcount="2"[^>]*class="[^"]*sh_selected/.test(html2) || /class="[^"]*sh_selected[^"]*"[^>]*data-tcount="2"/.test(html2), 'pill 2 highlighted at default');
    assert.ok(html2.includes('class="sh_count'), 'custom box present');
    assert.ok(!/sh_count[^>]*value="[1-9]/.test(html2), 'custom box empty when a pill is selected');
    const htmlAll = transcriptQuickPickHtml(0);
    assert.ok(/data-tcount="all"[^>]*aria-pressed="true"/.test(htmlAll) || /aria-pressed="true"[^>]*data-tcount="all"/.test(htmlAll), 'All pill pressed');
    assert.ok(!/sh_count[^>]*value="[1-9]/.test(htmlAll), 'custom box empty when All is selected');
    const htmlCustom = transcriptQuickPickHtml(50);
    assert.ok(/sh_count[^>]*value="50"/.test(htmlCustom), 'custom box shows 50');
    assert.ok(!htmlCustom.includes('sh_selected'), 'no pill highlighted for a custom value');
    // Sub-panel starts hidden when the Transcript include is off.
    assert.ok(transcriptQuickPickHtml(2, false).includes('class="sh_tcount" hidden'), 'sub-panel hidden while transcript off');
    assert.ok(!transcriptQuickPickHtml(2, true).includes('class="sh_tcount" hidden'), 'sub-panel visible while transcript on');

    // Help text documents the new control and the new default.
    assert.ok(HELP_TEXTS.transcriptCount.includes('Default: 2'));
    assert.ok(HELP_TEXTS.transcriptCount.includes('All'));
}

console.log('test-handoff-core: all assertions passed');
