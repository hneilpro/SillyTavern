// Regression tests for Consistent Story v1.13.87 (deep-dive follow-up).
// All fixtures are synthetic (invented names Mara/Juno/Ren/Lock, invented
// sentences). No verbatim real-chat text, no real names or places.
// Run: node test-v11387-fixes.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
    applyDelta,
    emptyState,
    normalizeEntityName,
    normalizeState,
    outfitTextIsGarbage,
    verifyLedgerAgainstText,
} from './story-core.js';

let passed = 0;
let failed = 0;
const failures = [];
async function test(name, fn) {
    try { await fn(); passed++; console.log('ok   - ' + name); }
    catch (e) { failed++; failures.push(name + ' - ' + (e.message || e)); console.log('FAIL - ' + name + '\n        ' + (e.message || e)); }
}

function baseState() {
    const s = emptyState();
    s.scene.location = 'inside the garden room';
    s.scene.present = ['Mara', 'you (Lock)'];
    s.characters['Mara'] = { outfit: [{ name: 'crimson dress', states: ['worn'] }], conditions: [], location: '', holding: [] };
    s.characters['you (Lock)'] = { outfit: [], conditions: [], location: '', holding: [] };
    return s;
}
function repairedState(state, text, speaker) {
    // verifyLedgerAgainstText returns { ops: [...] }; applyDelta takes the array.
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker }], 8);
    const res = applyDelta(state, ops, text, 8);
    return { state: res.state, ops: res.applied, rejected: res.rejected };
}

// --- A. R4: the speaker may be the holder ---
await test('A1: a third-person self-narration drops the item the speaker holds', () => {
    const s = baseState();
    s.items['black-parasol'] = { id: 'black-parasol', name: 'black parasol', holder: 'Mara', status: 'held', lastMentioned: 0 };
    const { state, ops } = repairedState(s, 'She sets down her parasol on a nearby table, her fingers numb from the cold.', 'Mara');
    assert.equal(ops.length, 1, `expected one repair op, got ${JSON.stringify(ops)}`);
    assert.equal(ops[0].op, 'drop_item');
    assert.equal(ops[0].item, 'black parasol');
    assert.equal(state.items['black-parasol'].status, 'dropped');
});

await test('A2: a pronoun subject by a different speaker does NOT drop the item', () => {
    const s = baseState();
    s.items['black-parasol'] = { id: 'black-parasol', name: 'black parasol', holder: 'Mara', status: 'held', lastMentioned: 0 };
    const { state, ops } = repairedState(s, 'He sets the parasol aside without a word.', 'Tom');
    assert.equal(ops.length, 0, `expected no repair ops, got ${JSON.stringify(ops)}`);
    assert.equal(state.items['black-parasol'].status, 'held');
});

// --- B. Outfit garbage: posture/attitude is not an outfit ---
await test('B1: a posture phrase is garbage; generic clothing words are outfits', () => {
    assert.equal(outfitTextIsGarbage('casual, unbothered posture on couch'), true);
    assert.equal(outfitTextIsGarbage('relaxed stance by the door'), true);
    assert.equal(outfitTextIsGarbage('outfit number 0'), false);
    assert.equal(outfitTextIsGarbage('a red outfit'), false);
    assert.equal(outfitTextIsGarbage('her travelling clothes'), false);
    assert.equal(outfitTextIsGarbage('a dark ensemble'), false);
    assert.equal(outfitTextIsGarbage('towel'), false);
    assert.equal(outfitTextIsGarbage('dripping wet shirt'), false);
});

await test('B2: a posture outfit is rejected by validateOp, not stored', () => {
    const s = baseState();
    const msg = 'He lounges on the couch, casual and unbothered.';
    const r = applyDelta(s, [{ op: 'set_outfit', entity: 'you (Lock)', outfit: 'casual, unbothered posture on couch', evidence: 'casual and unbothered' }], msg, 23);
    assert.equal(r.rejected.length, 1, `expected one rejection, got ${JSON.stringify(r.rejected)}`);
    assert.deepEqual(r.state.characters['you (Lock)'].outfit, []);
});

// --- C. Entity normalisation ---
await test('C1: a bare name uniquely matching a present character rewrites to it', () => {
    const s = baseState();
    assert.equal(normalizeEntityName(s, 'Lock'), 'you (Lock)');
    assert.equal(normalizeEntityName(s, 'Mara'), 'Mara');
    assert.equal(normalizeEntityName(s, 'Ren'), 'Ren');
});

await test('C2: a set_outfit for the bare name lands on the ledger character, no duplicate', () => {
    const s = baseState();
    const msg = 'He adjusts his collar and takes one last look around the room.';
    const r = applyDelta(s, [{ op: 'set_outfit', entity: 'Lock', outfit: 'linen shirt', evidence: 'adjusts his collar' }], msg, 23);
    assert.equal(r.rejected.length, 0, `expected no rejection, got ${JSON.stringify(r.rejected)}`);
    // A string-form outfit is stored as a string, not parsed to items.
    assert.equal(r.state.characters['you (Lock)'].outfit, 'linen shirt');
    assert.equal(r.state.characters['Lock'], undefined, 'no duplicate Lock character');
});

// --- D. Clean re-extraction supersedes (source-level; index.js is not importable in node) ---
await test('D1: index.js supersedes on a clean re-extraction (empty violations still recorded)', () => {
    const src = fs.readFileSync(new URL('./index.js', import.meta.url), 'utf8');
    assert.ok(src.includes("} else if (!message.is_user) {"), 'clean re-extraction else-if branch present');
    assert.ok(src.includes('recordViolations(storeRef, mesId, swipeId, [], { speaker: message.name'), 'empty-list supersede call present');
});

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) { for (const f of failures) console.log('  FAILED: ' + f); process.exit(1); }
