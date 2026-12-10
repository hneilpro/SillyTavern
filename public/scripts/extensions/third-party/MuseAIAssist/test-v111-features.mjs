// Muse AI Assist — v1.1.1 feature tests for maa-core.js (pure logic).
// Run: node --test test-v111-features.mjs
// All fixtures are SYNTHETIC (fictional characters Juno and Theo in a
// fictional cafe scene). No real-chat text anywhere in this file.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
    MAA_VERSION, RESOLUTION_TYPES, RESOLUTION_REASONS,
    CUSTOM_REASON_CODE, resolutionReasonsFor, presetReasonLabel,
    isPresetReasonCode, validateAnnotationInput,
    createStore, addToStore, resolveInStore, reopenInStore,
} from './maa-core.js';

const SYNTH_CHAT = 'synthetic-chat-1';

function makeStoreWithAnnotation(overrides = {}) {
    const store = createStore();
    const { annotation } = validateAnnotationInput({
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
    });
    assert.ok(annotation, 'fixture annotation must validate');
    addToStore(store, annotation);
    return { store, annotation };
}

test('version is 1.1.1', () => {
    assert.equal(MAA_VERSION, '1.1.1');
});

test('resolutionReasonsFor: relevant reasons first, then the rest, no duplicates', () => {
    const nai = resolutionReasonsFor('not-an-issue').map((r) => r.code);
    assert.deepEqual(nai.slice(0, 3), ['character-card', 'earlier-story', 'character-trait']);
    assert.equal(new Set(nai).size, nai.length);
    assert.equal(nai.length, RESOLUTION_REASONS.length);
    const fixed = resolutionReasonsFor('fixed').map((r) => r.code);
    assert.equal(fixed[0], 'fixed-story');
    const dismissed = resolutionReasonsFor('dismissed').map((r) => r.code);
    assert.deepEqual(dismissed.slice(0, 2), ['minor', 'duplicate']);
    // 'custom' type has no relevant reasons: full list in defined order.
    assert.deepEqual(resolutionReasonsFor('custom').map((r) => r.code), RESOLUTION_REASONS.map((r) => r.code));
});

test('presetReasonLabel / isPresetReasonCode', () => {
    assert.equal(presetReasonLabel('character-card'), 'Established by character card');
    assert.equal(presetReasonLabel('bogus'), '');
    assert.equal(isPresetReasonCode('duplicate'), true);
    assert.equal(isPresetReasonCode('bogus'), false);
    assert.equal(isPresetReasonCode(CUSTOM_REASON_CODE), false);
});

test('resolve with a preset code stores the preset label as the reason', () => {
    const { store, annotation } = makeStoreWithAnnotation();
    const r = resolveInStore(store, SYNTH_CHAT, annotation.id, {
        resolutionType: 'not-an-issue', reasonCode: 'character-card',
    });
    assert.equal(r.ok, true, JSON.stringify(r.errors));
    assert.equal(r.annotation.status, 'resolved');
    assert.equal(r.annotation.resolutionReason, 'Established by character card');
    assert.equal(r.annotation.reasonCode, 'character-card');
    assert.ok(r.annotation.resolvedAt);
});

test('resolve with a preset code ignores a mismatched passed reason (code is truth)', () => {
    const { store, annotation } = makeStoreWithAnnotation();
    const r = resolveInStore(store, SYNTH_CHAT, annotation.id, {
        resolutionType: 'not-an-issue', reason: 'some other words', reasonCode: 'earlier-story',
    });
    assert.equal(r.ok, true);
    assert.equal(r.annotation.resolutionReason, 'Established earlier in the story');
});

test('resolve with custom code requires typed text; empty custom is refused', () => {
    const { store, annotation } = makeStoreWithAnnotation();
    assert.equal(resolveInStore(store, SYNTH_CHAT, annotation.id, {
        resolutionType: 'custom', reasonCode: CUSTOM_REASON_CODE, reason: '   ',
    }).ok, false);
    const r = resolveInStore(store, SYNTH_CHAT, annotation.id, {
        resolutionType: 'custom', reasonCode: CUSTOM_REASON_CODE, reason: 'my own call, in my words',
    });
    assert.equal(r.ok, true);
    assert.equal(r.annotation.resolutionReason, 'my own call, in my words');
    assert.equal(r.annotation.reasonCode, CUSTOM_REASON_CODE);
});

test('resolve with an unknown reasonCode is refused', () => {
    const { store, annotation } = makeStoreWithAnnotation();
    assert.equal(resolveInStore(store, SYNTH_CHAT, annotation.id, {
        resolutionType: 'fixed', reasonCode: 'bogus', reason: 'x',
    }).ok, false);
});

test('legacy resolve without reasonCode still works (backwards compat)', () => {
    const { store, annotation } = makeStoreWithAnnotation();
    const r = resolveInStore(store, SYNTH_CHAT, annotation.id, {
        resolutionType: 'dismissed', reason: 'not worth it',
    });
    assert.equal(r.ok, true);
    assert.equal(r.annotation.resolutionReason, 'not worth it');
    assert.equal(r.annotation.reasonCode, '');
});

test('validateAnnotationInput: reasonCode validated, legacy annotations import clean', () => {
    const good = validateAnnotationInput({
        chatId: SYNTH_CHAT, messageIndex: 1, quote: 'the coat',
        whatsWrong: 'wrong coat', resolutionType: 'not-an-issue',
        resolutionReason: 'Established by character card', reasonCode: 'character-card',
    });
    assert.equal(good.ok, true);
    assert.equal(good.annotation.reasonCode, 'character-card');
    const bad = validateAnnotationInput({
        chatId: SYNTH_CHAT, messageIndex: 1, quote: 'the coat',
        whatsWrong: 'wrong coat', resolutionType: 'not-an-issue',
        resolutionReason: 'x', reasonCode: 'bogus',
    });
    assert.equal(bad.ok, false);
    // No reasonCode at all (v1.1.0 stored data) still validates.
    const legacy = validateAnnotationInput({
        chatId: SYNTH_CHAT, messageIndex: 1, quote: 'the coat',
        whatsWrong: 'wrong coat', status: 'resolved', resolutionType: 'fixed',
        resolutionReason: 'rewrote it', resolvedAt: '2026-12-10T00:00:00.000Z',
    });
    assert.equal(legacy.ok, true);
    assert.equal(legacy.annotation.reasonCode, '');
});

test('reopen clears the reason code with the rest of the resolution', () => {
    const { store, annotation } = makeStoreWithAnnotation();
    resolveInStore(store, SYNTH_CHAT, annotation.id, {
        resolutionType: 'not-an-issue', reasonCode: 'character-card',
    });
    const a = reopenInStore(store, SYNTH_CHAT, annotation.id);
    assert.equal(a.status, 'open');
    assert.equal(a.reasonCode, '');
    assert.equal(a.resolutionReason, '');
});
