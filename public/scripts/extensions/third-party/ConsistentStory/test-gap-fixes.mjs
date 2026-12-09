// Gap-fix tests for Consistent Story — written 2026-12-05 for the
// five lower-severity items the v1.10.0 audit left open:
//   G1 note-ID collisions after the 20-note cap,
//   G2 char-vs-token accounting in the extraction-prompt ledger cap,
//   G3 stale snapshot mirrors on write paths that never mirrored,
//   G4 the shared sampler-strip flag touching the owner's own
//      generations when an extraction overlaps one,
//   G5 the assumption that GENERATION_STARTED fires before prompt
//      assembly (verified against core; robustness re-assert added).
// G1/G2 are pure tests against story-core.js. G3/G4/G5 concern
// index.js, which cannot be imported in node (SillyTavern host
// modules + DOM) — same documented seam as the audit regression
// file: source-level checks on the exact handler/commit bodies.
// Run: node test-gap-fixes.mjs   (exit 0 = all pass)

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import {
    emptyState, applyDelta, normalizeState, NOTE_MAX_COUNT,
    verifyLedgerAgainstText,
} from './story-core.js';

let passed = 0;
const failures = [];
const test = async (name, fn) => {
    try { await fn(); passed++; console.log('ok   -', name); }
    catch (err) { failures.push({ name, err }); console.log('FAIL -', name, '\n       ', String(err.message).split('\n').join('\n        ')); }
};

// One grounded add_note op: the note text appears verbatim in the
// message, and the evidence quote is that same sentence.
function noteOp(text) {
    return { op: 'add_note', text, evidence: text };
}
function noteMessage(text) {
    return `The evening wore on. ${text} Nobody commented on it.`;
}

// Fill a state to the note cap, one note per message.
function stateAtNoteCap() {
    let state = emptyState();
    for (let i = 1; i <= NOTE_MAX_COUNT; i++) {
        const text = `Detail number ${i} worth remembering`;
        const r = applyDelta(state, [noteOp(text)], noteMessage(text), i);
        assert.equal(r.rejected.length, 0, `setup note ${i} rejected: ${JSON.stringify(r.rejected)}`);
        state = r.state;
    }
    assert.equal(state.notes.length, NOTE_MAX_COUNT);
    return state;
}

// ------------------------------------------------------------------
// G1 — note IDs are minted as n<mesId>-(notes.length + 1). At the
// cap, eviction pins length at NOTE_MAX_COUNT, so a second note in
// the SAME message mints the SAME id as the first.
// ------------------------------------------------------------------
await test('G1: two notes in one message at the 20-note cap get unique ids', () => {
    const state = stateAtNoteCap();
    const t1 = 'A promise made under the ash tree';
    const t2 = 'The lantern motif appears again';
    const msg = `${t1}. Later, ${t2}.`;
    const r = applyDelta(state, [noteOp(t1), noteOp(t2)], msg, 99);
    assert.equal(r.rejected.length, 0, `notes rejected: ${JSON.stringify(r.rejected)}`);
    const ids = r.state.notes.map(n => n.id);
    assert.equal(new Set(ids).size, ids.length, `duplicate note ids after cap eviction: ${ids.join(', ')}`);
});

await test('G1: note ids stay unique across sustained eviction (30 notes, cap 20)', () => {
    let state = emptyState();
    const seen = new Set();
    for (let i = 1; i <= 30; i++) {
        const text = `Eviction detail ${i} for the ledger`;
        const r = applyDelta(state, [noteOp(text)], noteMessage(text), i);
        state = r.state;
        for (const n of state.notes) {
            assert.ok(!seen.has(n.id) || state.notes.filter(x => x.id === n.id).length === 1, `id ${n.id} duplicated in live state`);
        }
        const ids = state.notes.map(n => n.id);
        assert.equal(new Set(ids).size, ids.length, `duplicate ids at message ${i}: ${ids.join(', ')}`);
        ids.forEach(id => seen.add(id));
    }
});

await test('G1: normalizeState repairs duplicate note ids in legacy stored states', () => {
    const state = emptyState();
    state.notes = [
        { id: 'n5-21', text: 'first', evidenceMsg: 5 },
        { id: 'n5-21', text: 'second', evidenceMsg: 5 },
        { id: 'n6-3', text: 'third', evidenceMsg: 6 },
    ];
    const out = normalizeState(state);
    const ids = out.notes.map(n => n.id);
    assert.equal(new Set(ids).size, ids.length, `normalizeState left duplicate ids: ${ids.join(', ')}`);
    assert.deepEqual(out.notes.map(n => n.text), ['first', 'second', 'third'], 'repair must not drop or reorder notes');
});

// ------------------------------------------------------------------
// G2 — the extraction prompt's ledger cap was 12000 CHARACTERS of
// JSON, but the resource it protects is the model's TOKEN context.
// JSON is punctuation-dense (~3 chars/token), so a ledger can sit
// under the char cap while blowing the intended token budget; and
// the old compaction never re-checked its own result. The cap now
// lives in story-core, denominated in estimated tokens, with staged
// compaction until the prompt copy fits.
// ------------------------------------------------------------------
const core = await import('./story-core.js');

function bigState(factCount, { resolvedFacts = 0 } = {}) {
    const state = emptyState();
    for (let i = 1; i <= factCount; i++) {
        state.facts.push({ id: `f1-${i}`, text: `Fact ${i}: the archive vault door code rotated again`, evidenceMsg: 1, status: 'active' });
    }
    for (let i = 1; i <= resolvedFacts; i++) {
        state.facts.push({ id: `f2-${i}`, text: `Old fact ${i}: settled long ago`, evidenceMsg: 2, status: 'resolved' });
    }
    return state;
}

await test('G2: compactLedgerForPrompt is exported from story-core with a token budget', () => {
    assert.equal(typeof core.compactLedgerForPrompt, 'function', 'compactLedgerForPrompt missing from story-core.js');
    assert.equal(typeof core.estimateLedgerTokens, 'function', 'estimateLedgerTokens missing from story-core.js');
    assert.ok(Number.isInteger(core.EXTRACT_LEDGER_TOKEN_BUDGET) && core.EXTRACT_LEDGER_TOKEN_BUDGET > 0, 'EXTRACT_LEDGER_TOKEN_BUDGET missing');
});

await test('G2: a ledger under the old 12000-char cap but over the token budget gets compacted to budget', () => {
    const state = bigState(105);
    const chars = JSON.stringify(state).length;
    assert.ok(chars < 12000, `fixture must sit under the old char cap (got ${chars})`);
    assert.ok(core.estimateLedgerTokens(JSON.stringify(state)) > core.EXTRACT_LEDGER_TOKEN_BUDGET,
        'fixture must exceed the token budget');
    const r = core.compactLedgerForPrompt(state);
    assert.ok(r.stage >= 1, `expected staged compaction, got stage ${r.stage}`);
    assert.ok(r.tokensAfter <= core.EXTRACT_LEDGER_TOKEN_BUDGET,
        `compacted ledger still over budget: ${r.tokensAfter} > ${core.EXTRACT_LEDGER_TOKEN_BUDGET}`);
});

await test('G2: a small ledger passes through uncompacted and the input state is never mutated', () => {
    const state = bigState(3, { resolvedFacts: 2 });
    const before = JSON.stringify(state);
    const r = core.compactLedgerForPrompt(state);
    assert.equal(r.stage, 0);
    assert.deepEqual(r.state, state);
    assert.equal(JSON.stringify(state), before, 'compaction mutated the stored ledger');
    const big = bigState(300);
    const bigBefore = JSON.stringify(big);
    core.compactLedgerForPrompt(big);
    assert.equal(JSON.stringify(big), bigBefore, 'compaction of a big ledger mutated the stored ledger');
});

await test('G2: a monster ledger (active facts alone over budget) still ends within budget', () => {
    const state = bigState(400);
    const r = core.compactLedgerForPrompt(state);
    assert.ok(r.tokensAfter <= core.EXTRACT_LEDGER_TOKEN_BUDGET,
        `monster ledger ended at ${r.tokensAfter} tokens (stage ${r.stage})`);
    assert.ok(r.state.facts.length < state.facts.length, 'monster ledger was not trimmed at all');
    assert.ok(r.state.facts.every(f => f.status === 'active'), 'prompt copy kept non-active facts at the final stage');
});

// ------------------------------------------------------------------
// G3/G4/G5 — index.js wiring (source seam, as documented above).
// ------------------------------------------------------------------
const indexSrc = readFileSync(new URL('./index.js', import.meta.url), 'utf8');
function bodyBetween(startMarker, endMarker) {
    const a = indexSrc.indexOf(startMarker);
    assert.notEqual(a, -1, `marker not found: ${startMarker}`);
    const b = indexSrc.indexOf(endMarker, a);
    assert.notEqual(b, -1, `end marker not found: ${endMarker}`);
    return indexSrc.slice(a, b);
}

await test('G3: every extractForMessage commit path mirrors its snapshot (passthrough, failed, all-rejected, success)', () => {
    const body = bodyBetween('async function extractForMessage', 'async function extractBatch');
    const mirrors = (body.match(/mirrorSnapshot\(/g) || []).length;
    assert.ok(mirrors >= 4, `extractForMessage has ${mirrors} mirrorSnapshot call(s); the passthrough, failed and all-rejected commits leave stale mirrors`);
});

await test('G3: chain repair purges mirrors of snapshots that no longer exist', () => {
    const body = bodyBetween('function validateChainAndRepair', '// ---------- UI');
    assert.match(body, /purgeStaleMirrors\(/, 'validateChainAndRepair truncates/prunes snapshots without purging their message mirrors');
});

await test('G3: the snapshot editor save path re-mirrors the edited snapshot', () => {
    const body = bodyBetween("saveBtn.addEventListener('click'", 'const rebuildBtn');
    assert.match(body, /mirrorSnapshot\(/, 'editor save mutates the stored snapshot but never refreshes its message mirror');
});

await test('G4: the sampler strip never fires while a real generation is in progress', () => {
    const body = bodyBetween('TEXT_COMPLETION_SETTINGS_READY', 'MESSAGE_RECEIVED');
    assert.match(body, /generationInProgress/, 'sampler-strip handler checks only extractionInFlight — an extraction overlapping the owner\'s generation strips the owner\'s sampler params too');
});

await test('G5: injection is re-asserted on GENERATION_AFTER_COMMANDS as well as GENERATION_STARTED', () => {
    assert.match(indexSrc, /GENERATION_AFTER_COMMANDS/, 'no GENERATION_AFTER_COMMANDS hook: injection freshness rests solely on the GENERATION_STARTED ordering assumption');
    const body = bodyBetween('GENERATION_AFTER_COMMANDS', 'GENERATION_ENDED');
    assert.match(body, /validateChainAndRepair\(/, 'GENERATION_AFTER_COMMANDS hook does not re-validate/re-assert the injection');
});

// ------------------------------------------------------------------
// Fresh-hunt finds from the same pass (2026-12-05):
//   G6 a failed-extraction retry timer fires 20s later with no
//      epoch check — switch chats inside the window and it enqueues
//      that message INDEX in the new chat, a different message.
//   G7 Story Handoff's ledger export rendered with renderState's
//      DEFAULT caps, while Consistent Story injects with the
//      owner's configured caps + scene line — the handoff file
//      could silently differ from what the model actually sees.
// ------------------------------------------------------------------
await test('G6: a scheduled failed-extraction retry does not fire into a different chat', () => {
    const body = bodyBetween('function scheduleFailedRetry', 'function enqueue');
    assert.match(body, /chatEpoch/, 'scheduleFailedRetry never captures/compares the chat epoch');
    assert.match(body, /epoch === chatEpoch|chatEpoch === epoch/, 'the retry timer does not verify the chat is unchanged before enqueueing');
});

await test('G7: Story Handoff renders the exported ledger with Consistent Story\'s configured caps', () => {
    const shSrc = readFileSync(new URL('../StoryHandoff/index.js', import.meta.url), 'utf8');
    const a = shSrc.indexOf('async function gatherLedger');
    assert.notEqual(a, -1, 'gatherLedger not found in StoryHandoff/index.js');
    const body = shSrc.slice(a, shSrc.indexOf('async function gatherWorldEntries', a));
    assert.match(body, /hotMaxChars/, 'gatherLedger does not read Consistent Story\'s hotMaxChars — export uses default caps');
    assert.match(body, /coldMaxChars/, 'gatherLedger does not read Consistent Story\'s coldMaxChars — export uses default caps');
});

// ------------------------------------------------------------------
// G8/G9/G10 — v1.13.83 (cycle 178): the locked-topic whole-message
// veto, the missing item-removal rule, and stale owner edits that
// were never revalidated. Same source seam as G3/G4/G5: index.js
// cannot be imported in node.
// ------------------------------------------------------------------
await test('G8: a locked-topic block commits the clean ops instead of discarding the whole message', () => {
    const body = bodyBetween('async function extractForMessage', 'async function extractBatch');
    assert.match(body, /blocking\.every\(\s*v => v\.kind === 'locked'\s*\)/, 'locked-only blocks do not take a partial-commit path — the whole message is still discarded on any mention');
    assert.match(body, /filterLockedOps\(filterSceneOps\(result\.ops\)/, 'partial commit does not run the normal op filters before applying');
    assert.match(body, /the last reply mentioned a locked-out topic/, 'partial commit does not report what it kept vs dropped');
});

await test('G9: the extraction prompt tells the model to record item removal as an item op, not a condition', () => {
    assert.match(indexSrc, /When an item stops being held, worn or carried/, 'EXTRACTION_RULES has no item-removal rule — removals keep landing as set_condition prose');
    assert.match(indexSrc, /never only as a condition or a fact/, 'item-removal rule does not forbid condition-only recording');
});

await test('G10: stale owner-edited snapshots are requeued for revalidation instead of staying stale forever', () => {
    const backfill = bodyBetween('function backfillMissingSnapshots', 'function bindEvents');
    assert.match(backfill, /editedByUser && .*stale/, 'backfill only queues messages with no snapshot — a stale edited snapshot is never requeued');
    const repair = bodyBetween('function validateChainAndRepair', '// ---------- events ----------');
    assert.match(repair, /editedByUser && .*stale/, 'chain repair never requeues stale edited snapshots');
    const extract = bodyBetween('async function extractForMessage', 'async function extractBatch');
    const hashBranch = extract.slice(0, extract.indexOf('sticky: never overwrite'));
    assert.match(hashBranch, /existing\.stale = false/, 'a hash-matching edited snapshot keeps its stale flag — nothing clears it');
});


// ------------------------------------------------------------------
// G11 — v1.13.85 (cycle 180): the self-healing verifier. The model
// omitted state changes the rules already named (a strip with no
// set_outfit, a set-aside item with no drop, a departure with no
// present removal, a whole message with no ops), so the extension
// now re-reads the message text against the ledger itself and
// repairs the provable misses. All fixtures are synthetic
// (Mara/Tom, garden room) — never real chat text.
// ------------------------------------------------------------------
function verifierState() {
    const state = emptyState();
    state.scene.location = 'inside the garden room';
    state.scene.present = ['Mara', 'Tom', 'you'];
    state.characters['Mara'] = { location: 'inside the garden room', outfit: [{ name: 'crimson dress', states: ['worn'] }, { name: 'woollen shawl', states: ['worn'] }], condition: '', holding: [], relationships: {} };
    state.characters['Tom'] = { location: 'inside the garden room', outfit: [{ name: 'linen shirt', states: ['worn'] }], condition: '', holding: ['wooden-flute'], relationships: {} };
    state.characters['you'] = { location: 'inside the garden room', outfit: '', condition: '', holding: [], relationships: {} };
    state.items['wooden-flute'] = { name: 'wooden flute', holder: 'Tom', location: null, status: 'held' };
    state.items['emerald-silk-scarf'] = { name: 'emerald silk scarf', holder: 'Mara', location: null, status: 'held' };
    return state;
}

// Apply the verifier's repairs the way the commit path does, and
// return the resulting state. Repair ops that fail validation are
// dropped here exactly as in production.
function repairedState(state, text, speaker) {
    const v = verifyLedgerAgainstText(state, [{ text, speaker }]);
    const r = applyDelta(state, v.ops, text, 1);
    assert.equal(r.rejected.length, 0, `repair ops rejected: ${JSON.stringify(r.rejected)}`);
    return { state: r.state, ops: v.ops };
}

await test('G11: a strip with no outfit op is repaired to an empty outfit', () => {
    const { state, ops } = repairedState(verifierState(),
        'Mara slides the crimson dress down and stands there, completely naked.', 'Mara');
    // v1.13.86: stripping also drops what she was holding (R6) — the
    // emerald silk scarf is set aside with the outfit.
    assert.equal(ops.length, 2, `expected two repair ops, got ${JSON.stringify(ops)}`);
    assert.equal(ops[0].op, 'set_outfit');
    assert.deepEqual(ops[0].items, []);
    assert.equal(ops[1].op, 'drop_item');
    assert.equal(ops[1].item, 'emerald silk scarf');
    assert.deepEqual(state.characters['Mara'].outfit, []);
    assert.equal(state.items['emerald-silk-scarf'].status, 'dropped');
    assert.equal(state.characters['Tom'].outfit[0].name, 'linen shirt', 'repair must not touch another character');
});

await test('G11: removing one garment keeps the rest of the outfit', () => {
    const { state, ops } = repairedState(verifierState(),
        'Mara slips off her woollen shawl and drapes it over the chair.', 'Mara');
    assert.equal(ops.length, 1, `expected one repair op, got ${JSON.stringify(ops)}`);
    assert.deepEqual(state.characters['Mara'].outfit, [{ name: 'crimson dress', states: ['worn'] }]);
});

await test('G11: an item set aside by its holder is dropped', () => {
    const { state, ops } = repairedState(verifierState(),
        'Tom eases the wooden flute free and sets it aside.', 'Tom');
    assert.equal(ops.length, 1, `expected one repair op, got ${JSON.stringify(ops)}`);
    assert.equal(ops[0].op, 'drop_item');
    assert.equal(state.items['wooden-flute'].status, 'dropped');
    assert.equal(state.items['wooden-flute'].holder, null);
    assert.deepEqual(state.characters['Tom'].holding, []);
});

await test('G11: a single generic noun never drops the wrong item (the fresh-shirt trap)', () => {
    const state = verifierState();
    state.items['woollen-shawl'] = { name: 'woollen shawl', holder: 'Mara', location: null, status: 'held' };
    const v = verifyLedgerAgainstText(state, [{ text: 'Tom tosses the shawl aside.', speaker: 'Tom' }]);
    assert.equal(v.ops.length, 0, `a bare noun must not drop Mara's shawl: ${JSON.stringify(v.ops)}`);
    assert.equal(state.items['woollen-shawl'].holder, 'Mara', 'the item must stay held');
});

await test('G11: a departure removes the character from present and clears their location', () => {
    const { state, ops } = repairedState(verifierState(),
        'Tom is gone, having left without a word.', 'Mara');
    assert.ok(ops.some(o => o.op === 'set_scene'), `no set_scene repair: ${JSON.stringify(ops)}`);
    assert.ok(ops.some(o => o.op === 'move' && o.entity === 'Tom' && o.to === ''), `no location-clearing move: ${JSON.stringify(ops)}`);
    assert.deepEqual(state.scene.present, ['Mara', 'you']);
    assert.equal(state.characters['Tom'].location, '');
});

await test('G11: partial exposure is NOT total nudity — no repair', () => {
    const v = verifyLedgerAgainstText(verifierState(), [{ text: 'Mara feels bare below the hem of her crimson dress.', speaker: 'Mara' }]);
    assert.equal(v.ops.length, 0, `partial exposure must not empty the outfit: ${JSON.stringify(v.ops)}`);
});

await test('G11: a worn garment the ledger lacks is reinstated, with its state words', () => {
    const state = verifierState();
    state.characters['Mara'].outfit = [];
    const { state: out, ops } = repairedState(state,
        "The emerald silk scarf she's wearing is soft and warm. Her glasses have somehow stayed on her face, though they're askew and fogged.", 'Mara');
    assert.equal(ops.length, 2, `expected two repair ops, got ${JSON.stringify(ops)}`);
    assert.deepEqual(out.characters['Mara'].outfit, [
        { name: 'emerald silk scarf', states: ['worn'] },
        { name: 'glasses', states: ['worn', 'askew', 'fogged'] },
    ]);
});

await test('G11: a strip in one message and a re-dressing in the next repair in narrative order', () => {
    const v = verifyLedgerAgainstText(verifierState(), [
        { text: 'Mara slides the crimson dress down and stands there, completely naked.', speaker: 'Mara' },
        { text: "The emerald silk scarf she's wearing is soft and warm.", speaker: 'Mara' },
    ]);
    const combined = v.ops.length ? 'Mara slides the crimson dress down and stands there, completely naked. The emerald silk scarf she\'s wearing is soft and warm.' : '';
    const r = applyDelta(verifierState(), v.ops, combined, 1);
    assert.equal(r.rejected.length, 0, `batch-order repairs rejected: ${JSON.stringify(r.rejected)}`);
    assert.deepEqual(r.state.characters['Mara'].outfit, [{ name: 'emerald silk scarf', states: ['worn'] }]);
});

await test('G11: a move with an empty destination clears the location (departure clear)', () => {
    const state = verifierState();
    const r = applyDelta(state, [{ op: 'move', entity: 'Tom', to: '', evidence: 'Tom is gone.' }], 'Tom is gone.', 1);
    assert.equal(r.rejected.length, 0, `empty-to move rejected: ${JSON.stringify(r.rejected)}`);
    assert.equal(r.state.characters['Tom'].location, '');
});

await test('G11: the verifier never mutates its input state', () => {
    const state = verifierState();
    const before = JSON.stringify(state);
    verifyLedgerAgainstText(state, [{ text: 'Mara stands there, completely naked.', speaker: 'Mara' }]);
    assert.equal(JSON.stringify(state), before, 'verifyLedgerAgainstText mutated the input state');
});

await test('G11: a state-only critic block no longer vetoes — only a locked violation does', () => {
    const body = bodyBetween('async function extractForMessage', 'async function extractBatch');
    assert.match(body, /lockedBlocking = blocking\.filter\(v => v\.kind === 'locked'\)/, 'no locked-only split of the blocking violations');
    assert.match(body, /if \(lockedBlocking\.length\)/, 'the veto branch is still gated on any blocking violation, not locked-only');
    assert.match(body, /A 'state'-only block no longer does/, 'no comment documenting the state-only fall-through');
});

await test('G11: both commit paths run the verifier, and the prompt has the never-empty check', () => {
    const single = bodyBetween('async function extractForMessage', 'async function extractBatch');
    assert.match(single, /applyDeltaVerified\(/, 'extractForMessage does not commit through applyDeltaVerified');
    assert.match(indexSrc, /applyDeltaVerified\(base, filterLockedOps\(filterSceneOps\(result\.ops\), storeRef\.lockedDetails\), combinedText, last/, 'extractBatch does not commit through applyDeltaVerified');
    assert.match(indexSrc, /Before returning \{"ops": \[\]\}, check the message once more/, 'EXTRACTION_RULES has no never-empty checklist line');
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
