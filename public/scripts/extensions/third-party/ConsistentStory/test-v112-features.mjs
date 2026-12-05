// Regression tests for Consistent Story v1.12.0 — structured
// outfits, Locked Details, the in-extraction critic, and the
// user-message question flow. Run: node test-v112-features.mjs
//
// Every fixture uses PLACEHOLDER characters and details (Ada,
// Ben, a grey coat, a harbour café) — no real chat content, real
// names or real outfit details anywhere in this file.
//
// FAIL-ON-OLD: the new core functions are loaded with a dynamic
// import and every test asserts its function exists first, so on
// the pre-v1.12.0 core each test fails individually instead of
// the file dying on a missing named export.
import assert from 'node:assert';

const core = await import('./story-core.js');
const { emptyState, applyDelta, renderState, renderSceneLine, panelSceneView, normalizeState, parseDeltaResponse, reconstructState, hashText } = core;

let passed = 0;
const failures = [];
const ok = (name, fn) => {
    try { fn(); passed++; console.log('ok -', name); }
    catch (e) { failures.push({ name, error: String(e?.message ?? e) }); console.log('FAIL -', name, '::', String(e?.message ?? e)); }
};
const need = (fnName) => {
    assert.equal(typeof core[fnName], 'function', `${fnName} must exist (v1.12.0)`);
    return core[fnName];
};

// ---------- Layer 1: structured outfits ----------

ok('L1: parseOutfitItems splits a legacy outfit string into items, parenthetical becomes states', () => {
    const parseOutfitItems = need('parseOutfitItems');
    const items = parseOutfitItems('grey coat (damp, open), white shirt, round glasses');
    assert.deepEqual(items, [
        { name: 'grey coat', states: ['damp', 'open'] },
        { name: 'white shirt', states: [] },
        { name: 'round glasses', states: [] },
    ]);
});

ok('L1: outfitText renders structured items back to the legacy prose shape', () => {
    const outfitText = need('outfitText');
    assert.equal(outfitText([{ name: 'grey coat', states: ['damp', 'open'] }, { name: 'boots', states: [] }]), 'grey coat (damp, open), boots');
    assert.equal(outfitText('grey coat, boots'), 'grey coat, boots'); // legacy string renders as itself
    assert.equal(outfitText(''), '');
    assert.equal(outfitText(undefined), '');
});

ok('L1: set_outfit with structured items applies and renders in the scene line', () => {
    const msg = 'Ada stood in the harbour café doorway in her damp open coat.';
    const { state, rejected } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'harbour café', present: ['Ada'], evidence: 'harbour café doorway' },
        { op: 'set_outfit', entity: 'Ada', items: [{ name: 'grey coat', states: ['damp', 'open'] }, { name: 'boots', states: ['worn'] }], evidence: 'damp open coat' },
    ], msg, 0);
    assert.equal(rejected.length, 0);
    assert.ok(Array.isArray(state.characters.Ada.outfit));
    assert.match(renderSceneLine(state), /Ada is wearing grey coat \(damp, open\), boots \(worn\)/);
});

ok('L1: set_outfit with a legacy string still applies (backward compatible)', () => {
    const msg = 'Ben wore a plain black jacket over his shirt.';
    const { state, rejected } = applyDelta(emptyState(), [
        { op: 'set_outfit', entity: 'Ben', outfit: 'black jacket, shirt', evidence: 'plain black jacket' },
    ], msg, 0);
    assert.equal(rejected.length, 0);
    assert.equal(state.characters.Ben.outfit, 'black jacket, shirt');
});

ok('L1: set_outfit with malformed items is rejected, state untouched', () => {
    const msg = 'Ada stood in the harbour café doorway.';
    const { applied, rejected } = applyDelta(emptyState(), [
        { op: 'set_outfit', entity: 'Ada', items: [{ states: ['damp'] }, { name: '' }], evidence: 'harbour café' },
    ], msg, 0);
    assert.equal(applied.length, 0);
    assert.equal(rejected.length, 1);
});

ok('L1: migrateOutfit upgrades legacy strings in place and is idempotent; normalizeState validates item arrays', () => {
    const migrateOutfit = need('migrateOutfit');
    const state = emptyState();
    state.characters.Ada = { location: '', outfit: 'grey coat (damp, open), boots', condition: '', holding: [], relationships: {} };
    migrateOutfit(state);
    assert.deepEqual(state.characters.Ada.outfit, [
        { name: 'grey coat', states: ['damp', 'open'] },
        { name: 'boots', states: [] },
    ]);
    const again = JSON.parse(JSON.stringify(state));
    migrateOutfit(again);
    assert.deepEqual(again, state);
    // normalizeState drops malformed items, keeps good ones.
    const messy = emptyState();
    messy.characters.Ben = { location: '', outfit: [{ name: 'cap', states: ['red', 'red', ''] }, { name: 42 }, 'junk'], condition: '', holding: [], relationships: {} };
    normalizeState(messy);
    assert.deepEqual(messy.characters.Ben.outfit, [{ name: 'cap', states: ['red'] }]);
});

ok('L1: panel view exposes structured items alongside rendered prose', () => {
    const state = emptyState();
    state.scene = { location: 'harbour café', time: '', present: ['Ada'], objects: [] };
    state.characters.Ada = { location: '', outfit: [{ name: 'grey coat', states: ['open'] }], condition: '', holding: [], relationships: {} };
    const view = panelSceneView(state);
    assert.equal(view.characters[0].outfit, 'grey coat (open)');
    assert.deepEqual(view.characters[0].outfitItems, [{ name: 'grey coat', states: ['open'] }]);
});

ok('L1: outfitItemStates reads one item\'s states; legacy prose yields null (no structured claim)', () => {
    const outfitItemStates = need('outfitItemStates');
    const outfit = [{ name: 'grey coat', states: ['damp', 'open'] }];
    assert.deepEqual(outfitItemStates(outfit, 'Grey Coat'), ['damp', 'open']);
    assert.equal(outfitItemStates(outfit, 'hat'), null);
    assert.equal(outfitItemStates('grey coat, boots', 'grey coat'), null);
});

// ---------- Layer 2: locked details ----------

const LOCKED = [
    { id: 'ld1', text: 'Ada\'s grey coat is already open and stays open — she does not fasten it.' },
    { id: 'ld2', text: 'The harbour café closes at nine in the evening.' },
];

ok('L2: normalizeLockedDetails trims, dedupes, drops empties and over-long entries, caps the count', () => {
    const normalizeLockedDetails = need('normalizeLockedDetails');
    const out = normalizeLockedDetails([
        { id: 'a', text: '  The café closes at nine.  ' },
        { id: 'b', text: 'the café closes at nine.' }, // normalized duplicate of a
        { id: 'c', text: '' },
        { id: 'd', text: 'x'.repeat(201) },
        'not an object',
        { text: 'Ben always wears the red cap.' },
    ]);
    assert.equal(out.length, 2);
    assert.equal(out[0].text, 'The café closes at nine.');
    assert.equal(out[1].text, 'Ben always wears the red cap.');
    const many = Array.from({ length: 20 }, (_, i) => ({ id: `m${i}`, text: `Placeholder fact number ${i} stands.` }));
    assert.equal(normalizeLockedDetails(many).length, 12);
});

ok('L2: renderLockedBlock serves details in priority order within budget and reports drops', () => {
    const renderLockedBlock = need('renderLockedBlock');
    const full = renderLockedBlock(LOCKED, 600);
    assert.equal(full.included, 2);
    assert.equal(full.dropped, 0);
    assert.ok(full.text.indexOf('grey coat') < full.text.indexOf('harbour café closes'));
    const tight = renderLockedBlock(LOCKED, 40);
    assert.equal(tight.included, 0); // first line alone exceeds 40 — whole lines only
    assert.equal(tight.dropped, 2);
    const one = renderLockedBlock(LOCKED, 90);
    assert.equal(one.included, 1);
    assert.equal(one.dropped, 1);
    assert.match(one.text, /grey coat/);
});

ok('L2: escapeHtml neutralises owner/model text for HTML surfaces', () => {
    const escapeHtml = need('escapeHtml');
    assert.equal(escapeHtml('<img src=x onerror="pwn"> & \'q\''), '&lt;img src=x onerror=&quot;pwn&quot;&gt; &amp; &#39;q&#39;');
    assert.equal(escapeHtml('plain text'), 'plain text');
});

// ---------- Layer 3: critic inside the extraction response ----------

const CRITIC_STATE = (() => {
    const s = emptyState();
    s.scene = { location: 'harbour café', time: 'evening', present: ['Ada', 'Ben'], objects: [] };
    s.characters.Ada = { location: 'harbour café', outfit: [{ name: 'grey coat', states: ['damp', 'open'] }], condition: '', holding: [], relationships: {} };
    return s;
})();
const CRITIC_MSG = 'Ada fastened her grey coat against the wind and nodded.';

ok('L3: parseDeltaResponse surfaces the violations array alongside ops', () => {
    const parsed = parseDeltaResponse(JSON.stringify({
        ops: [],
        violations: [{ kind: 'locked', detail: 'fastened her grey coat', conflictsWith: LOCKED[0].text, category: 'contradiction' }],
    }));
    assert.ok(parsed);
    assert.equal(parsed.violations.length, 1);
    const noViol = parseDeltaResponse('{"ops": []}');
    assert.deepEqual(noViol.violations, []);
});

ok('L3: validateViolations keeps a grounded locked/state contradiction', () => {
    const validateViolations = need('validateViolations');
    const out = validateViolations([
        { kind: 'locked', detail: 'fastened her grey coat', conflictsWith: LOCKED[0].text, category: 'contradiction' },
        { kind: 'state', detail: 'fastened her grey coat', conflictsWith: 'Ada — grey coat (damp, open)', category: 'contradiction', rewrite: 'Ada left her grey coat hanging open against the wind and nodded.' },
    ], { messageText: CRITIC_MSG, lockedDetails: LOCKED, state: CRITIC_STATE });
    assert.equal(out.length, 2);
    assert.equal(out[1].rewrite, 'Ada left her grey coat hanging open against the wind and nodded.');
});

ok('L3: validateViolations drops invented quotes, unknown kinds and ungrounded claims', () => {
    const validateViolations = need('validateViolations');
    const out = validateViolations([
        { kind: 'locked', detail: 'a sentence that was never written', conflictsWith: LOCKED[0].text },
        { kind: 'mystery', detail: 'fastened her grey coat', conflictsWith: LOCKED[0].text },
        { kind: 'state', detail: 'fastened her grey coat', conflictsWith: 'Ada is secretly a lighthouse keeper' },
        { kind: 'state', detail: 'fa', conflictsWith: LOCKED[0].text },
        null, 'junk',
    ], { messageText: CRITIC_MSG, lockedDetails: LOCKED, state: CRITIC_STATE });
    assert.deepEqual(out, []);
});

ok('L3: blockingViolations blocks locked/state kinds, not advisory unevidenced-change', () => {
    const blockingViolations = need('blockingViolations');
    const out = blockingViolations([
        { kind: 'locked', detail: 'a', conflictsWith: 'b' },
        { kind: 'state', detail: 'a', conflictsWith: 'b' },
        { kind: 'unevidenced-change', detail: 'a', conflictsWith: 'b' },
    ]);
    assert.equal(out.length, 2);
});

// ---------- Layer 4: the critic on the user's own messages ----------

ok('L4: a user contradiction becomes a pending question flag', () => {
    const userFlagFromViolation = need('userFlagFromViolation');
    const flag = userFlagFromViolation(
        { kind: 'state', detail: 'fastened her grey coat', conflictsWith: 'Ada — grey coat (damp, open)', category: 'contradiction' },
        { mesId: 4, swipeId: 0, textHash: hashText('user text') },
    );
    assert.ok(flag);
    assert.equal(flag.status, 'pending');
    assert.equal(flag.mesId, 4);
    assert.equal(flag.said, 'fastened her grey coat');
});

ok('L4: a user ACTION is never flagged (legitimate in-story change)', () => {
    const userFlagFromViolation = need('userFlagFromViolation');
    const flag = userFlagFromViolation(
        { kind: 'state', detail: 'picked up the umbrella', conflictsWith: 'Ada — grey coat (damp, open)', category: 'action' },
        { mesId: 4, swipeId: 0, textHash: hashText('user text') },
    );
    assert.equal(flag, null);
    // Advisory kinds never flag either.
    assert.equal(userFlagFromViolation(
        { kind: 'unevidenced-change', detail: 'fastened her grey coat', conflictsWith: 'x', category: 'contradiction' },
        { mesId: 4, swipeId: 0, textHash: 'abcd' },
    ), null);
});

ok('L4: while a flag is pending, pendingFlagFor holds that message (hash-matched)', () => {
    const pendingFlagFor = need('pendingFlagFor');
    const userFlagFromViolation = need('userFlagFromViolation');
    const h = hashText('the user message as written');
    const flag = userFlagFromViolation(
        { kind: 'locked', detail: 'fastened her grey coat', conflictsWith: LOCKED[0].text, category: 'contradiction' },
        { mesId: 2, swipeId: 0, textHash: h },
    );
    assert.equal(pendingFlagFor([flag], 2, h)?.id, flag.id);
    assert.equal(pendingFlagFor([flag], 2, hashText('edited text')), null); // an edit is a new question
    assert.equal(pendingFlagFor([{ ...flag, status: 'marked-slip' }], 2, h), null); // answered = released
    assert.equal(pendingFlagFor([flag], 3, h), null);
});

ok('L4: "it\'s a change" retires the contradicted locked detail and re-extracts; "slip" keeps state governing', () => {
    const resolveUserFlag = need('resolveUserFlag');
    const flag = { id: 'uf-2-x', mesId: 2, swipeId: 0, said: 'fastened her grey coat', governing: LOCKED[0].text, kind: 'locked', status: 'pending' };
    const change = resolveUserFlag(flag, 'change');
    assert.equal(change.status, 'accepted-change');
    assert.equal(change.retireLockedText, LOCKED[0].text);
    assert.equal(change.reextract, true);
    const slip = resolveUserFlag(flag, 'slip');
    assert.equal(slip.status, 'marked-slip');
    assert.equal(slip.retireLockedText, null);
    assert.equal(slip.reextract, false);
    assert.equal(resolveUserFlag(flag, 'maybe'), null);
});

ok('L4: a held (pass-through) snapshot reconstructs to the parent state — pending commits nothing', () => {
    const base = emptyState();
    base.scene.location = 'harbour café';
    const snapshots = {
        '0:0': { v: 2, mesId: 0, swipeId: 0, hash: hashText('start'), parent: null, delta: null, state: base, depth: 0 },
        '1:0': { v: 2, mesId: 1, swipeId: 0, hash: hashText('held'), parent: '0:0', delta: null, passthrough: true, userHeld: true, depth: 1 },
    };
    // depth 1 is not a checkpoint, but a pass-through with no delta
    // and no state reconstructs as its parent's state.
    assert.equal(reconstructState(snapshots, '1:0').scene.location, 'harbour café');
});

// ---------- v1.12.2: scene-object dedupe ----------

ok('D1: dedupeSceneObjects collapses a bare and a location-qualified mention into ONE item (qualified wins)', () => {
    const dedupeSceneObjects = need('dedupeSceneObjects');
    assert.deepEqual(
        dedupeSceneObjects(['wooden box', 'umbrella', 'wooden box (on the table)', 'umbrella (by the door)', 'lantern']),
        ['wooden box (on the table)', 'umbrella (by the door)', 'lantern'],
    );
    assert.deepEqual(dedupeSceneObjects(['wooden box (on the table)', 'wooden box']), ['wooden box (on the table)']);
    assert.deepEqual(dedupeSceneObjects([]), []);
    assert.deepEqual(dedupeSceneObjects(['  ', 'crate']), ['crate']);
});

ok('D2: set_scene dedupes on write and normalizeState dedupes a stored ledger on read', () => {
    const msg = 'Ada set the wooden box and the umbrella by the door.';
    const { state } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'harbour café', objects: ['wooden box', 'umbrella', 'wooden box (on the table)'], evidence: 'wooden box and the umbrella' },
    ], msg, 0);
    assert.deepEqual(state.scene.objects, ['wooden box (on the table)', 'umbrella']);
    const stored = emptyState();
    stored.scene.objects = ['crate', 'crate (by the door)', 'crate'];
    normalizeState(stored);
    assert.deepEqual(stored.scene.objects, ['crate (by the door)']);
});

ok('D3: panel view never lists a dropped item twice (object + loose item collapse)', () => {
    const state = emptyState();
    state.scene = { location: 'harbour café', time: '', present: ['Ada'], objects: ['wooden box (on the table)'] };
    state.items['wooden-box'] = { name: 'wooden box', holder: null, location: 'harbour café', status: 'dropped' };
    const view = panelSceneView(state);
    assert.deepEqual(view.objects, ['wooden box (on the table)']);
    assert.deepEqual(view.looseItems, []);
    assert.ok(!renderSceneLine(state).includes('wooden box, wooden box'));
});

// ---------- v1.12.2: pinpointing ----------

ok('P1: validateViolations pinpoints the governing source (locked text vs ledger claim)', () => {
    const validateViolations = need('validateViolations');
    const out = validateViolations([
        { kind: 'locked', detail: 'fastened her grey coat', conflictsWith: LOCKED[0].text, category: 'contradiction' },
        { kind: 'state', detail: 'fastened her grey coat', conflictsWith: 'grey coat (damp, open)', category: 'contradiction' },
    ], { messageText: CRITIC_MSG, lockedDetails: LOCKED, state: CRITIC_STATE });
    assert.equal(out.length, 2);
    assert.deepEqual(out[0].against, { type: 'locked', text: LOCKED[0].text });
    assert.equal(out[1].against.type, 'ledger');
    assert.match(out[1].against.text, /grey coat \(damp, open\)/);
});

ok('P2: a kind that disagrees with its source is reclassified; establishedBy passes shape-checked', () => {
    const validateViolations = need('validateViolations');
    const out = validateViolations([
        {
            kind: 'locked', detail: 'fastened her grey coat', conflictsWith: 'Ada — grey coat (damp, open)',
            category: 'contradiction', establishedBy: { mesId: 1, quote: 'her coat hanging open' },
        },
        {
            kind: 'state', detail: 'fastened her grey coat', conflictsWith: LOCKED[0].text,
            category: 'contradiction', establishedBy: { mesId: -2, quote: 'bad shape' },
        },
    ], { messageText: CRITIC_MSG, lockedDetails: LOCKED, state: CRITIC_STATE });
    assert.equal(out[0].kind, 'state'); // claimed locked, actually a ledger claim
    assert.deepEqual(out[0].establishedBy, { mesId: 1, quote: 'her coat hanging open' });
    assert.equal(out[1].establishedBy, undefined); // malformed establishing ref dropped
});

ok('P3: user flags carry the actual speaker name and the pinpointed source', () => {
    const userFlagFromViolation = need('userFlagFromViolation');
    const flag = userFlagFromViolation(
        { kind: 'state', detail: 'tied the scarf tightly', conflictsWith: 'Mina — red scarf (loosely draped)', against: { type: 'ledger', text: 'Mina — red scarf (loosely draped)' }, category: 'contradiction' },
        { mesId: 6, swipeId: 0, textHash: hashText('x'), speaker: 'Ravi' },
    );
    assert.equal(flag.speaker, 'Ravi');
    assert.deepEqual(flag.against, { type: 'ledger', text: 'Mina — red scarf (loosely draped)' });
});

ok('P4: "the recorded state is wrong" resolution — third fault side, fixes state, retires a wrong locked detail', () => {
    const resolveUserFlag = need('resolveUserFlag');
    const lockedFlag = { id: 'uf-3-x', mesId: 3, swipeId: 0, said: 'the café was shut', governing: LOCKED[1].text, kind: 'locked', status: 'pending' };
    const r = resolveUserFlag(lockedFlag, 'state-wrong');
    assert.equal(r.status, 'state-was-wrong');
    assert.equal(r.fixState, true);
    assert.equal(r.retireLockedText, LOCKED[1].text);
    assert.equal(r.reextract, false);
    const ledgerFlag = { ...lockedFlag, kind: 'state', governing: 'Ada — grey coat (damp, open)' };
    const r2 = resolveUserFlag(ledgerFlag, 'state-wrong');
    assert.equal(r2.fixState, true);
    assert.equal(r2.retireLockedText, null); // ledger claims are edited, not retired
});

// ---------- v1.12.2: SECOND placeholder chat, end-to-end ----------
// A completely different cast/setting from the Ada/Ben flow above
// (character Mina, persona Ravi, a mountain lodge) proving the
// whole flag -> pinpoint -> hold -> resolve cycle is generic:
// nothing in the flow knows any name, item or place in advance.

ok('E2E-2: second chat — character violation blocks, user slip flags with pinpoint, change resolves', () => {
    const validateViolations = need('validateViolations');
    const blockingViolations = need('blockingViolations');
    const userFlagFromViolation = need('userFlagFromViolation');
    const pendingFlagFor = need('pendingFlagFor');
    const resolveUserFlag = need('resolveUserFlag');
    const normalizeLockedDetails = need('normalizeLockedDetails');

    // Ledger for chat 2, built only through the public op path.
    const setupMsg = 'Mina waited in the lodge porch, her red scarf loosely draped over her shoulders.';
    const built = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'lodge porch', present: ['Mina'], evidence: 'lodge porch' },
        { op: 'set_outfit', entity: 'Mina', items: [{ name: 'red scarf', states: ['loosely draped'] }, { name: 'wool boots', states: ['worn'] }], evidence: 'red scarf loosely draped' },
    ], setupMsg, 0);
    assert.equal(built.rejected.length, 0);
    const state2 = built.state;
    const locked2 = normalizeLockedDetails([{ id: 'x1', text: 'The lodge porch door stays unlocked until midnight.' }]);

    // (a) The CHARACTER contradicts the structured state: the
    // critic flags it, pinpointed, and it blocks.
    const charMsg = 'Mina pulled her red scarf off and left it on the train.';
    const vChar = validateViolations([
        { kind: 'state', detail: 'pulled her red scarf off', conflictsWith: 'Mina — red scarf (loosely draped)', category: 'contradiction' },
    ], { messageText: charMsg, lockedDetails: locked2, state: state2 });
    assert.equal(vChar.length, 1);
    assert.equal(blockingViolations(vChar).length, 1);
    assert.equal(vChar[0].against.type, 'ledger');
    // No commit happens for a blocked message: the state the next
    // generation sees is still the pre-message state.
    assert.deepEqual(state2.characters.Mina.outfit[0], { name: 'red scarf', states: ['loosely draped'] });

    // (b) The USER (persona Ravi) slips: flag, pinpointed with
    // his actual name; while pending, the hold check bites.
    const userMsg = 'I watch Mina tie her red scarf tightly around her neck like a knot.';
    const vUser = validateViolations([
        { kind: 'state', detail: 'tie her red scarf tightly', conflictsWith: 'Mina — red scarf (loosely draped)', category: 'contradiction' },
    ], { messageText: userMsg, lockedDetails: locked2, state: state2 });
    const h = hashText(userMsg);
    const flag = userFlagFromViolation(vUser[0], { mesId: 5, swipeId: 0, textHash: h, speaker: 'Ravi' });
    assert.ok(flag);
    assert.equal(flag.speaker, 'Ravi');
    assert.equal(flag.said, 'tie her red scarf tightly');
    assert.equal(pendingFlagFor([flag], 5, h)?.id, flag.id);

    // (c) Ravi confirms a change against a LOCKED detail in a
    // second flag: resolution retires exactly that detail.
    const userMsg2 = 'The porch door is locked now — I bolted it myself an hour early.';
    const vLock = validateViolations([
        { kind: 'locked', detail: 'The porch door is locked now', conflictsWith: locked2[0].text, category: 'contradiction' },
    ], { messageText: userMsg2, lockedDetails: locked2, state: state2 });
    const flag2 = userFlagFromViolation(vLock[0], { mesId: 7, swipeId: 0, textHash: hashText(userMsg2), speaker: 'Ravi' });
    const res = resolveUserFlag(flag2, 'change');
    assert.equal(res.retireLockedText, locked2[0].text);
    const after = normalizeLockedDetails(locked2).filter(d => d.text !== res.retireLockedText);
    assert.equal(after.length, 0);

    // (d) And an ACTION by Ravi never flags, in this chat either.
    assert.equal(userFlagFromViolation(
        { kind: 'state', detail: 'I bolted it', conflictsWith: 'x', category: 'action' },
        { mesId: 7, swipeId: 0, textHash: 'zz', speaker: 'Ravi' },
    ), null);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
