// Muse AI Assist — unit tests for maa-core.js (pure logic, no browser).
// Run: node --test test-muse-ai-assist.mjs
// All fixtures are SYNTHETIC (fictional characters Juno and Theo in a
// fictional cafe scene). No real-chat text anywhere in this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    MAA_VERSION, ISSUE_TYPES, SEVERITIES, STATUSES, annotationKey,
    validateAnnotationInput, findQuote, splitByQuote, escapeHtml,
    exportAnnotations, parseImportedAnnotations, filterAnnotations,
    sortAnnotations, createStore, getChatAnnotations, addToStore,
    removeFromStore, findAnnotation, setAnnotationStatus,
} from './maa-core.js';

const SYNTH_CHAT = 'synthetic-chat-1';
const SYNTH_MSG = 'Juno set her blue coat on the chair and ordered tea at the Blue Lantern cafe.';

function validInput(overrides = {}) {
    return {
        chatId: SYNTH_CHAT,
        messageIndex: 3,
        swipe: 0,
        quote: 'her blue coat',
        issueType: 'clothing',
        severity: 'high',
        whatsWrong: 'Juno left the coat at home in the previous scene.',
        suggestedRewrite: 'Juno set her umbrella on the chair and ordered tea.',
        createdBy: 'test-muse',
        ...overrides,
    };
}

test('version is 1.1.0', () => {
    assert.equal(MAA_VERSION, '1.1.0');
});

test('schema validation: valid annotation passes with defaults filled', () => {
    const { ok, errors, annotation } = validateAnnotationInput(validInput({ swipe: undefined, severity: undefined }));
    assert.equal(ok, true);
    assert.deepEqual(errors, []);
    assert.equal(annotation.swipe, 0);
    assert.equal(annotation.severity, 'medium');
    assert.equal(annotation.status, 'open');
    assert.match(annotation.id, /^maa-/);
    assert.equal(annotation.chatId, SYNTH_CHAT);
});

test('schema validation: empty quote rejected', () => {
    const r = validateAnnotationInput(validInput({ quote: '   ' }));
    assert.equal(r.ok, false);
    assert.match(r.errors.join(' '), /quote/);
    assert.equal(r.annotation, null);
});

test('schema validation: empty whatsWrong rejected', () => {
    const r = validateAnnotationInput(validInput({ whatsWrong: '' }));
    assert.equal(r.ok, false);
    assert.match(r.errors.join(' '), /whatsWrong/);
});

test('schema validation: bad issueType / severity / status rejected', () => {
    assert.equal(validateAnnotationInput(validInput({ issueType: 'mood' })).ok, false);
    assert.equal(validateAnnotationInput(validInput({ severity: 'fatal' })).ok, false);
    assert.equal(validateAnnotationInput(validInput({ status: 'done' })).ok, false);
    assert.equal(validateAnnotationInput(validInput({ messageIndex: -1 })).ok, false);
    assert.equal(validateAnnotationInput(validInput({ messageIndex: 1.5 })).ok, false);
    assert.equal(validateAnnotationInput(null).ok, false);
    assert.equal(validateAnnotationInput('nope').ok, false);
});

test('schema validation: known issue types and severities accepted', () => {
    for (const t of ISSUE_TYPES) assert.equal(validateAnnotationInput(validInput({ issueType: t })).ok, true, t);
    for (const s of SEVERITIES) assert.equal(validateAnnotationInput(validInput({ severity: s })).ok, true, s);
    for (const s of STATUSES) assert.equal(validateAnnotationInput(validInput({ status: s })).ok, true, s);
});

test('attribution: createdBy defaults to "Muse AI Assist", never a personal name', () => {
    const { annotation } = validateAnnotationInput(validInput({ createdBy: undefined }));
    assert.equal(annotation.createdBy, 'Muse AI Assist');
    const blank = validateAnnotationInput(validInput({ createdBy: '   ' }));
    assert.equal(blank.annotation.createdBy, 'Muse AI Assist');
    assert.equal(validateAnnotationInput(validInput({ createdBy: 42 })).ok, false);
});

test('exact-quote matching: found with correct offsets', () => {
    const hit = findQuote(SYNTH_MSG, 'her blue coat');
    assert.deepEqual(hit, { start: 9, end: 22 });
    assert.equal(SYNTH_MSG.slice(hit.start, hit.end), 'her blue coat');
});

test('exact-quote matching: not found returns null (no fuzzy match)', () => {
    assert.equal(findQuote(SYNTH_MSG, 'her red coat'), null);
    assert.equal(findQuote(SYNTH_MSG, 'Her blue coat'), null); // case-sensitive
    assert.equal(findQuote(SYNTH_MSG, 'blue  coat'), null); // double space
    assert.equal(findQuote(SYNTH_MSG, ''), null);
    assert.equal(findQuote(SYNTH_MSG, 'blue coat on the chair and ordered tea at the Blue Lantern cafe. Extra'), null);
});

test('highlight wrapping: splitByQuote segments', () => {
    const parts = splitByQuote(SYNTH_MSG, 'her blue coat');
    assert.equal(parts.length, 3);
    assert.deepEqual(parts[0], { text: 'Juno set ', highlight: false });
    assert.deepEqual(parts[1], { text: 'her blue coat', highlight: true });
    assert.deepEqual(parts[2], { text: ' on the chair and ordered tea at the Blue Lantern cafe.', highlight: false });
    assert.equal(parts.map((p) => p.text).join(''), SYNTH_MSG);
});

test('highlight wrapping: quote at start / end of message', () => {
    assert.deepEqual(splitByQuote(SYNTH_MSG, 'Juno set '), [
        { text: 'Juno set ', highlight: true },
        { text: 'her blue coat on the chair and ordered tea at the Blue Lantern cafe.', highlight: false },
    ]);
    const tail = splitByQuote(SYNTH_MSG, 'Blue Lantern cafe.');
    assert.equal(tail.at(-1).highlight, true);
    assert.equal(tail.map((p) => p.text).join(''), SYNTH_MSG);
});

test('highlight wrapping: unmatched quote returns null (panel shows unmatched)', () => {
    assert.equal(splitByQuote(SYNTH_MSG, 'her red coat'), null);
});

test('escaping: markup in quote/issue/suggestion is inert', () => {
    const nasty = '<script>alert("x")</script> & "quotes"';
    const escaped = escapeHtml(nasty);
    assert.ok(!escaped.includes('<script>'));
    assert.ok(escaped.includes('&lt;script&gt;'));
    assert.ok(escaped.includes('&amp;'));
    assert.ok(escaped.includes('&quot;'));
    // A quote containing markup still matches and splits as plain text.
    const text = `Theo said ${nasty} and left.`;
    const parts = splitByQuote(text, nasty);
    assert.equal(parts.length, 3);
    assert.equal(parts[1].highlight, true);
    assert.equal(parts[1].text, nasty);
    // Validation keeps the raw text; the renderer must use textContent.
    const v = validateAnnotationInput(validInput({ quote: nasty, whatsWrong: nasty }));
    assert.equal(v.ok, true);
    assert.equal(v.annotation.quote, nasty);
});

test('import/export round-trip preserves every field', () => {
    const a = validateAnnotationInput(validInput()).annotation;
    const b = validateAnnotationInput(validInput({ messageIndex: 4, quote: 'ordered tea', issueType: 'time' })).annotation;
    const json = exportAnnotations([a, b]);
    const parsed = JSON.parse(json);
    assert.equal(parsed.format, 'muse-ai-assist-annotations');
    assert.equal(parsed.version, 2); // v1.1.0 export format (threads, conflicts, resolution)
    assert.equal(parsed.annotations.length, 2);
    const back = parseImportedAnnotations(json);
    assert.equal(back.ok, true);
    assert.deepEqual(back.errors, []);
    assert.equal(back.annotations.length, 2);
    assert.deepEqual(back.annotations[0], a);
    assert.deepEqual(back.annotations[1], b);
});

test('import: bare array accepted; one bad entry skipped, rest kept', () => {
    const good = validInput();
    const bad = validInput({ quote: '' });
    const result = parseImportedAnnotations(JSON.stringify([good, bad, { nope: true }]));
    assert.equal(result.ok, true);
    assert.equal(result.annotations.length, 1);
    assert.equal(result.errors.length, 2);
    assert.match(result.errors[0], /item 1/);
});

test('import: invalid JSON and wrong shapes rejected', () => {
    assert.equal(parseImportedAnnotations('not json{').ok, false);
    assert.equal(parseImportedAnnotations('{"annotations": "nope"}').ok, false);
    assert.equal(parseImportedAnnotations('42').ok, false);
});

test('persistence keying: annotations isolated per chat and per message+swipe', () => {
    const store = createStore();
    const a1 = validateAnnotationInput(validInput({ messageIndex: 3, swipe: 0 })).annotation;
    const a2 = validateAnnotationInput(validInput({ messageIndex: 3, swipe: 1 })).annotation;
    const a3 = validateAnnotationInput(validInput({ messageIndex: 4, swipe: 0 })).annotation;
    const other = validateAnnotationInput(validInput({ chatId: 'synthetic-chat-2' })).annotation;
    assert.equal(annotationKey(3, 0), '3:0');
    assert.equal(annotationKey(3, 1), '3:1');
    assert.notEqual(annotationKey(3, 0), annotationKey(3, 1));
    assert.equal(addToStore(store, a1), true);
    assert.equal(addToStore(store, a2), true);
    assert.equal(addToStore(store, a3), true);
    assert.equal(addToStore(store, other), true);
    assert.equal(addToStore(store, a1), false); // duplicate id refused
    assert.equal(getChatAnnotations(store, SYNTH_CHAT).length, 3);
    assert.equal(getChatAnnotations(store, 'synthetic-chat-2').length, 1);
    assert.equal(getChatAnnotations(store, 'no-such-chat').length, 0);
    assert.equal(findAnnotation(store, SYNTH_CHAT, a2.id).swipe, 1);
    assert.equal(removeFromStore(store, SYNTH_CHAT, a2.id), true);
    assert.equal(removeFromStore(store, SYNTH_CHAT, a2.id), false); // already gone
    assert.equal(getChatAnnotations(store, SYNTH_CHAT).length, 2);
});

test('status transitions and filtering', () => {
    const store = createStore();
    const a = validateAnnotationInput(validInput()).annotation;
    const b = validateAnnotationInput(validInput({ messageIndex: 5, issueType: 'time', severity: 'low' })).annotation;
    addToStore(store, a);
    addToStore(store, b);
    assert.equal(setAnnotationStatus(store, SYNTH_CHAT, a.id, 'resolved').status, 'resolved');
    assert.equal(setAnnotationStatus(store, SYNTH_CHAT, a.id, 'bogus'), null);
    assert.equal(setAnnotationStatus(store, SYNTH_CHAT, 'missing-id', 'resolved'), null);
    const list = getChatAnnotations(store, SYNTH_CHAT);
    assert.equal(filterAnnotations(list, { status: 'resolved' }).length, 1);
    assert.equal(filterAnnotations(list, { status: 'open' }).length, 1);
    assert.equal(filterAnnotations(list, { issueType: 'time' }).length, 1);
    assert.equal(filterAnnotations(list, { issueType: 'clothing', status: 'open' }).length, 0);
    assert.equal(filterAnnotations(list, {}).length, 2);
    const sorted = sortAnnotations([b, a]);
    assert.equal(sorted[0].messageIndex, 3);
    assert.equal(sorted[1].messageIndex, 5);
});
