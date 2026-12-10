// Muse AI Assist — v1.1.0 feature tests for maa-core.js (pure logic).
// Run: node --test test-v110-features.mjs
// All fixtures are SYNTHETIC (fictional characters Juno and Theo in a
// fictional cafe scene). No real-chat text anywhere in this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    MAA_VERSION, ISSUE_TYPES, RESOLUTION_TYPES, CREATED_BY_DEFAULT,
    validateAnnotationInput, findQuote, countOccurrences,
    exportAnnotations, parseImportedAnnotations, filterAnnotations,
    sortAnnotations, createStore, getChatAnnotations, addToStore,
    normalizeConflictsWith, groupThreads, threadDigest, decisionLog,
    checkApplyFix, applyFixReasonText, applyFixToText,
    recordAppliedFix, clearAppliedFix, matchState,
    resolveInStore, reopenInStore,
} from './maa-core.js';

const SYNTH_CHAT = 'synthetic-chat-1';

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

function makeAnnotation(overrides = {}) {
    const { annotation } = validateAnnotationInput(validInput(overrides));
    assert.ok(annotation, JSON.stringify(overrides));
    return annotation;
}

test('version is 1.1.0 and sequence is a known issue type', () => {
    assert.equal(MAA_VERSION, '1.1.0');
    assert.ok(ISSUE_TYPES.includes('sequence'));
    assert.equal(CREATED_BY_DEFAULT, 'Muse AI Assist');
});

test('conflictsWith: single object normalizes to a list', () => {
    const a = makeAnnotation({ conflictsWith: { messageIndex: 1, quote: 'the coat at home' } });
    assert.deepEqual(a.conflictsWith, [{ messageIndex: 1, quote: 'the coat at home' }]);
});

test('conflictsWith: list kept in order, exact duplicates collapse', () => {
    const a = makeAnnotation({
        conflictsWith: [
            { messageIndex: 1, quote: 'cold tea' },
            { messageIndex: 2, quote: 'warm tea' },
            { messageIndex: 1, quote: 'cold tea' },
        ],
    });
    assert.equal(a.conflictsWith.length, 2);
    assert.equal(a.conflictsWith[0].messageIndex, 1);
    assert.equal(a.conflictsWith[1].messageIndex, 2);
});

test('conflictsWith: bad entries rejected with per-entry errors', () => {
    assert.equal(validateAnnotationInput(validInput({ conflictsWith: { messageIndex: -1, quote: 'x' } })).ok, false);
    assert.equal(validateAnnotationInput(validInput({ conflictsWith: [{ messageIndex: 1, quote: '' }] })).ok, false);
    assert.equal(validateAnnotationInput(validInput({ conflictsWith: [{ messageIndex: 1.5, quote: 'x' }] })).ok, false);
    assert.equal(validateAnnotationInput(validInput({ conflictsWith: 'nope' })).ok, false);
    const n = normalizeConflictsWith(null);
    assert.deepEqual(n, { ok: true, list: [], errors: [] });
    assert.equal(normalizeConflictsWith([{ messageIndex: 0, quote: 'a' }, { nope: 1 }]).errors.length, 1);
});

test('threads: defaults empty, v1.0 annotations without thread fields still validate', () => {
    const { ok, annotation } = validateAnnotationInput({
        chatId: SYNTH_CHAT, messageIndex: 0, quote: 'tea', whatsWrong: 'stale tea',
    });
    assert.equal(ok, true);
    assert.equal(annotation.threadId, '');
    assert.equal(annotation.threadTitle, '');
    assert.deepEqual(annotation.conflictsWith, []);
    assert.equal(annotation.resolutionType, '');
    assert.equal(annotation.resolutionReason, '');
    assert.equal(annotation.resolvedAt, '');
});

test('threads: groupThreads groups, counts open by type, builds timeline steps', () => {
    const a = makeAnnotation({ messageIndex: 5, quote: 'warm tea', issueType: 'continuity',
        conflictsWith: [{ messageIndex: 1, quote: 'cold tea' }, { messageIndex: 3, quote: 'lukewarm tea' }],
        threadId: 'tea-temp', threadTitle: 'Tea temperature' });
    const b = makeAnnotation({ messageIndex: 8, quote: 'hot tea', issueType: 'contradiction',
        conflictsWith: [{ messageIndex: 5, quote: 'warm tea' }],
        threadId: 'tea-temp', threadTitle: 'Tea temperature' });
    const c = makeAnnotation({ messageIndex: 2, quote: 'blue coat', threadId: 'coat', threadTitle: 'The coat' });
    const groups = groupThreads([c, b, a]);
    assert.equal(groups.length, 2);
    const tea = groups.find((g) => g.threadId === 'tea-temp');
    assert.equal(tea.title, 'Tea temperature');
    assert.equal(tea.total, 2);
    assert.equal(tea.open, 2);
    assert.deepEqual(tea.byType, { continuity: 1, contradiction: 1 });
    // Timeline: cold(1) -> lukewarm(3) -> warm(5, self) -> hot(8, self).
    // b's conflict target (5, 'warm tea') is the same step as a's own
    // quote, so it collapses to one step.
    assert.deepEqual(tea.steps.map((s) => s.messageIndex), [1, 3, 5, 8]);
    assert.equal(tea.steps[2].self, true); // warm tea is a's own quote
    assert.equal(tea.steps[3].self, true);
    const coat = groups.find((g) => g.threadId === 'coat');
    assert.equal(coat.steps.length, 1);
    // Unthreaded annotations are not grouped.
    assert.equal(groupThreads([makeAnnotation({})]).length, 0);
});

test('threads: digest counts open only and keeps fully resolved threads', () => {
    const a = makeAnnotation({ messageIndex: 5, issueType: 'contradiction', threadId: 't1', threadTitle: 'T1' });
    const b = makeAnnotation({ messageIndex: 6, issueType: 'sequence', threadId: 't1', threadTitle: 'T1' });
    const store = createStore();
    addToStore(store, a);
    addToStore(store, b);
    const d0 = threadDigest(getChatAnnotations(store, SYNTH_CHAT));
    assert.equal(d0.length, 1);
    assert.equal(d0[0].open, 2);
    assert.deepEqual(d0[0].byType, { contradiction: 1, sequence: 1 });
    assert.equal(d0[0].resolved, false);
    resolveInStore(store, SYNTH_CHAT, a.id, { resolutionType: 'fixed', reason: 'rewrote it' });
    resolveInStore(store, SYNTH_CHAT, b.id, { resolutionType: 'not-an-issue', reason: 'fine as is' });
    const d1 = threadDigest(getChatAnnotations(store, SYNTH_CHAT));
    assert.equal(d1[0].open, 0);
    assert.equal(d1[0].resolved, true);
    assert.deepEqual(d1[0].byType, {});
});

test('filter: threadId filter', () => {
    const list = [
        makeAnnotation({ threadId: 't1' }),
        makeAnnotation({ messageIndex: 4, threadId: 't2' }),
        makeAnnotation({ messageIndex: 5 }),
    ];
    assert.equal(filterAnnotations(list, { threadId: 't1' }).length, 1);
    assert.equal(filterAnnotations(list, { threadId: 'all' }).length, 3);
    assert.equal(filterAnnotations(list, { threadId: 'nope' }).length, 0);
    assert.equal(filterAnnotations(list, { threadId: 't1', status: 'resolved' }).length, 0);
});

test('apply fix: applyFixToText replaces exactly one occurrence', () => {
    const text = 'Juno set her blue coat on the chair.';
    const r = applyFixToText(text, 'her blue coat', 'her umbrella');
    assert.equal(r.ok, true);
    assert.equal(r.newText, 'Juno set her umbrella on the chair.');
});

test('apply fix: refused when quote is missing, ambiguous, or rewrite empty', () => {
    const text = 'Juno set her blue coat on the chair.';
    assert.equal(applyFixToText(text, 'her red coat', 'x').reason, 'quote-no-longer-matches');
    const dup = 'Tea tea tea.';
    assert.equal(applyFixToText(dup, 'tea', 'coffee').reason, 'quote-appears-multiple-times');
    assert.equal(applyFixToText(text, 'her blue coat', '').reason, 'no-suggested-rewrite');
    assert.equal(applyFixToText(text, 'her blue coat', '   ').reason, 'no-suggested-rewrite');
});

test('apply fix: countOccurrences counts non-overlapping exact hits', () => {
    assert.equal(countOccurrences('aaa', 'aa'), 1);
    assert.equal(countOccurrences('tea and tea and tea', 'tea'), 3);
    assert.equal(countOccurrences('Tea', 'tea'), 0); // case-sensitive
    assert.equal(countOccurrences('x', ''), 0);
});

test('apply fix: checkApplyFix reasons incl. display-only mismatch', () => {
    const base = { rawText: 'Juno set her blue coat on the chair.', quote: 'her blue coat',
        suggestedRewrite: 'her umbrella', messageExists: true, renderedText: 'Juno set her blue coat on the chair.' };
    assert.deepEqual(checkApplyFix(base), { canApply: true, reason: '' });
    assert.equal(checkApplyFix({ ...base, messageExists: false }).reason, 'message-no-longer-exists');
    assert.equal(checkApplyFix({ ...base, suggestedRewrite: '' }).reason, 'no-suggested-rewrite');
    assert.equal(checkApplyFix({ ...base, quote: 'her red coat' }).reason, 'quote-no-longer-matches');
    assert.equal(checkApplyFix({ ...base, rawText: 'Tea tea tea.', quote: 'tea' }).reason, 'quote-appears-multiple-times');
    // Quote matches what is displayed but not the stored text.
    assert.equal(checkApplyFix({ ...base, rawText: 'Juno set her coat on the chair.' }).reason, 'quote-matches-display-only');
    for (const r of ['message-no-longer-exists', 'no-suggested-rewrite', 'quote-no-longer-matches',
        'quote-appears-multiple-times', 'quote-matches-display-only', 'message-changed-since-fix']) {
        assert.ok(applyFixReasonText(r).length > 10, r);
    }
});

test('apply fix: record/clear applied fix round-trips status', () => {
    const a = makeAnnotation({});
    recordAppliedFix(a, { previousText: 'old text', fixedText: 'new text', replacement: 'new' });
    assert.equal(a.status, 'resolved');
    assert.equal(a.appliedFix.previousText, 'old text');
    assert.equal(a.appliedFix.fixedText, 'new text');
    assert.ok(a.appliedFix.fixedAt);
    clearAppliedFix(a);
    assert.equal(a.status, 'open');
    assert.equal(a.appliedFix, undefined);
});

test('matchState: deleted / other-swipe / matched / unmatched', () => {
    const text = 'Juno set her blue coat on the chair.';
    assert.equal(matchState({ messageExists: false, swipeMatches: true, renderedText: text, quote: 'blue coat' }), 'deleted');
    assert.equal(matchState({ messageExists: true, swipeMatches: false, renderedText: text, quote: 'blue coat' }), 'other-swipe');
    assert.equal(matchState({ messageExists: true, swipeMatches: true, renderedText: text, quote: 'blue coat' }), 'matched');
    assert.equal(matchState({ messageExists: true, swipeMatches: true, renderedText: text, quote: 'red coat' }), 'unmatched');
});

test('resolution: resolve requires a type and a non-empty reason', () => {
    const store = createStore();
    const a = makeAnnotation({});
    addToStore(store, a);
    assert.equal(resolveInStore(store, SYNTH_CHAT, a.id, {}).ok, false);
    assert.equal(resolveInStore(store, SYNTH_CHAT, a.id, { resolutionType: 'fixed', reason: '' }).ok, false);
    assert.equal(resolveInStore(store, SYNTH_CHAT, a.id, { resolutionType: 'bogus', reason: 'x' }).ok, false);
    assert.equal(resolveInStore(store, SYNTH_CHAT, 'missing', { resolutionType: 'fixed', reason: 'x' }).ok, false);
    const r = resolveInStore(store, SYNTH_CHAT, a.id, { resolutionType: 'not-an-issue', reason: 'established by the character card' });
    assert.equal(r.ok, true);
    assert.equal(r.annotation.status, 'resolved');
    assert.equal(r.annotation.resolutionType, 'not-an-issue');
    assert.equal(r.annotation.resolutionReason, 'established by the character card');
    assert.ok(r.annotation.resolvedAt);
    // Reopen clears the resolution but keeps the annotation.
    const re = reopenInStore(store, SYNTH_CHAT, a.id);
    assert.equal(re.status, 'open');
    assert.equal(re.resolutionType, '');
    assert.equal(re.resolutionReason, '');
    assert.equal(re.resolvedAt, '');
    assert.equal(reopenInStore(store, SYNTH_CHAT, 'missing'), null);
});

test('resolution: every resolution type is accepted', () => {
    for (const t of RESOLUTION_TYPES) {
        const store = createStore();
        const a = makeAnnotation({});
        addToStore(store, a);
        const r = resolveInStore(store, SYNTH_CHAT, a.id, { resolutionType: t, reason: 'test reason' });
        assert.equal(r.ok, true, t);
        assert.equal(r.annotation.resolutionType, t);
    }
});

test('decision log: chronological, resolved only, all types included', () => {
    const store = createStore();
    const a = makeAnnotation({ messageIndex: 3 });
    const b = makeAnnotation({ messageIndex: 4 });
    const c = makeAnnotation({ messageIndex: 5 }); // stays open
    addToStore(store, a);
    addToStore(store, b);
    addToStore(store, c);
    assert.equal(decisionLog(getChatAnnotations(store, SYNTH_CHAT)).length, 0);
    const rb = resolveInStore(store, SYNTH_CHAT, b.id, { resolutionType: 'dismissed', reason: 'not worth it' });
    const ra = resolveInStore(store, SYNTH_CHAT, a.id, { resolutionType: 'fixed', reason: 'rewrote it' });
    // Pin timestamps: two resolves in the same millisecond would tie,
    // and the test must prove chronological order, not clock luck.
    rb.annotation.resolvedAt = '2026-12-10T00:00:01.000Z';
    ra.annotation.resolvedAt = '2026-12-10T00:00:02.000Z';
    const log = decisionLog(getChatAnnotations(store, SYNTH_CHAT));
    assert.equal(log.length, 2);
    assert.equal(log[0].id, b.id); // resolved first
    assert.equal(log[1].id, a.id);
    assert.equal(log[0].resolutionType, 'dismissed');
    reopenInStore(store, SYNTH_CHAT, b.id);
    assert.equal(decisionLog(getChatAnnotations(store, SYNTH_CHAT)).length, 1);
});

test('resolution: import validation enforces reason with type', () => {
    const good = validInput({ status: 'resolved', resolutionType: 'custom', resolutionReason: 'my call', resolvedAt: '2026-12-10T00:00:00.000Z' });
    const back = parseImportedAnnotations(JSON.stringify([good]));
    assert.equal(back.ok, true);
    assert.equal(back.annotations.length, 1);
    assert.equal(back.annotations[0].resolutionType, 'custom');
    const bad = validInput({ status: 'resolved', resolutionType: 'custom', resolutionReason: '' });
    const badBack = parseImportedAnnotations(JSON.stringify([bad]));
    assert.equal(badBack.annotations.length, 0);
    assert.equal(badBack.errors.length, 1);
    // Legacy resolved without a resolution still imports (backwards compat).
    const legacy = validInput({ status: 'resolved' });
    delete legacy.resolutionType;
    const legacyBack = parseImportedAnnotations(JSON.stringify([legacy]));
    assert.equal(legacyBack.annotations.length, 1);
});

test('export/import round-trip preserves threads, conflicts, resolution', () => {
    const a = makeAnnotation({
        threadId: 'tea-temp', threadTitle: 'Tea temperature',
        conflictsWith: [{ messageIndex: 1, quote: 'cold tea' }],
        status: 'resolved', resolutionType: 'fixed',
        resolutionReason: 'Applied suggested rewrite', resolvedAt: '2026-12-10T00:00:00.000Z',
    });
    const json = exportAnnotations([a]);
    const parsed = JSON.parse(json);
    assert.equal(parsed.version, 2);
    const back = parseImportedAnnotations(json);
    assert.deepEqual(back.errors, []);
    assert.deepEqual(back.annotations[0], a);
});

test('quotes: long quotes, paragraph spans, special characters match exactly', () => {
    const multi = 'First paragraph here.\n\nSecond paragraph with <b>markup</b> & "quotes".';
    assert.deepEqual(findQuote(multi, 'here.\n\nSecond paragraph'), { start: 16, end: 39 });
    const nasty = '<script>alert("x")</script> & "quotes"';
    assert.ok(findQuote(`Theo said ${nasty} and left.`, nasty));
    const long = 'word '.repeat(60).trim();
    assert.ok(findQuote(`Say ${long} now.`, long));
    assert.equal(findQuote(multi, 'here.\nSecond paragraph'), null); // missing blank line
});
