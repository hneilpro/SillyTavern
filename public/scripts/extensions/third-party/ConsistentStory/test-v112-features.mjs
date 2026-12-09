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


// ---------- Layer 5: locked supremacy (v1.12.3) ----------
// Regression for 2026-12-08: locks said the event was over and
// "No more <topic> or <topic> or anything", but the stale ledger
// (scene time + open thread naming the topic) rendered after the
// locks and won; the critic then reported no violation.

const SUP_LOCKS = [
    { id: 'ld1', text: 'The café is closed it is time to pack up and leave.' },
    { id: 'ld2', text: 'No more harbour bell or foghorn or anything' },
];
const SUP_STATE = () => normalizeState({
    scene: { location: 'inside the harbour café', time: 'before the harbour bell', present: ['Ada'], objects: ['couches'] },
    characters: { Ada: { location: 'inside the harbour café', outfit: 'grey coat', condition: '', holding: [], relationships: {} } },
    items: {},
    facts: [{ id: 'f1', text: 'Ada is trying to enter before the harbour bell to check the foghorn', status: 'active' }],
    threads: [{ id: 't1', text: "Ada needs to verify the sound engineer's signal lamp before the harbour bell begins", status: 'open' }],
    notes: [],
});

ok('L5: lockedForbiddenTerms parses negation locks, ignores present-fact locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    assert.deepEqual(lockedForbiddenTerms(SUP_LOCKS).map(t => t.term), ['harbour bell', 'foghorn']);
    assert.deepEqual(lockedForbiddenTerms([{ id: 'x', text: 'The café closes at nine.' }]), []);
});

ok('L5: renderState with locks drops stale scene time, thread and fact naming the forbidden topic', () => {
    const state = SUP_STATE();
    const { hot, cold } = renderState(state, { sceneLine: true, lockedDetails: SUP_LOCKS });
    assert.doesNotMatch(hot, /harbour bell/i);
    assert.doesNotMatch(hot, /signal lamp/i);
    assert.doesNotMatch(cold, /harbour bell|foghorn/i);
    assert.match(hot, /inside the harbour café/);
    // Stored state is untouched — filtering is injection-only.
    assert.equal(state.scene.time, 'before the harbour bell');
    assert.equal(state.threads.length, 1);
    // Without locks the same state renders whole (old behaviour).
    assert.match(renderState(SUP_STATE(), { sceneLine: true }).hot, /before the harbour bell/);
});

ok('L5: validateViolations flags a forbidden-topic reply even when the critic returns nothing', () => {
    const validateViolations = need('validateViolations');
    const msg = 'Ada whispered, "Harbour bell..." She should go check the foghorn and the signal lamp.';
    const out = validateViolations([], { messageText: msg, lockedDetails: SUP_LOCKS, state: SUP_STATE() });
    assert.equal(out.length, 1);
    assert.equal(out[0].kind, 'locked');
    assert.equal(out[0].conflictsWith, SUP_LOCKS[1].text);
    assert.equal(need('blockingViolations')(out).length, 1);
    // "harbourbell" spelling is caught too; a negated mention is not.
    assert.equal(validateViolations([], {
        messageText: 'Time for the harbourbell, Ada said.', lockedDetails: SUP_LOCKS, state: null,
    }).length, 1);
    assert.equal(validateViolations([], {
        messageText: 'No more harbour bell, Ada said. Time to pack up.', lockedDetails: SUP_LOCKS, state: null,
    }).length, 0);
});

ok('L5: filterLockedOps strips a regressed scene time and drops forbidden-topic ops, keeps resolves', () => {
    const filterLockedOps = need('filterLockedOps');
    const ops = filterLockedOps([
        { op: 'set_scene', location: 'inside the harbour café', time: 'before the harbour bell', present: ['Ada'], evidence: 'x' },
        { op: 'add_thread', text: 'Ada must check the foghorn', evidence: 'x' },
        { op: 'resolve_thread', text: 'verify the signal lamp before the harbour bell', evidence: 'x' },
        { op: 'add_fact', text: 'Ada is packing up to leave', evidence: 'x' },
    ], SUP_LOCKS);
    assert.equal(ops.length, 3);
    assert.equal(ops[0].time, undefined);
    assert.equal(ops[0].location, 'inside the harbour café');
    assert.equal(ops[1].op, 'resolve_thread');
    assert.equal(ops[2].op, 'add_fact');
});


ok('L6: planExtractionBatches bounds a long pending run by message count and chars (v1.12.4)', () => {
    const planExtractionBatches = need('planExtractionBatches');
    const messages = Array.from({ length: 20 }, () => ({ mes: 'x'.repeat(2800), swipe_id: 0 }));
    const plan = planExtractionBatches(messages.map((_, i) => i), messages, {});
    assert.ok(plan.length > 1, JSON.stringify(plan));
    for (const g of plan) {
        const ids = g.type === 'batch' ? g.mesIds : [g.mesId];
        assert.ok(ids.length <= 8, `group too large: ${ids.length}`);
        const chars = ids.reduce((n, id) => n + messages[id].mes.length, 0);
        assert.ok(ids.length === 1 || chars <= 12000, `group too long: ${chars}`);
    }
    assert.deepEqual(plan.flatMap(g => g.type === 'batch' ? g.mesIds : [g.mesId]),
        messages.map((_, i) => i));
});

// ---------- Layer 7: critic majors + truncation salvage (v1.12.5) ----------

ok('L7: multi-sentence and trailing-clause locks parse to the real topic only', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    assert.deepEqual(lockedForbiddenTerms([{ id: 'a', text: 'The café is closed. Never mention harbour bell again. Pack up.' }]).map(t => t.term), ['harbour bell']);
    assert.deepEqual(lockedForbiddenTerms([{ id: 'b', text: 'No more harbour bell, we are done for the night and leaving now' }]).map(t => t.term), ['harbour bell']);
    assert.deepEqual(lockedForbiddenTerms([{ id: 'c', text: 'The crew has no more rope.' }]), []);
});

ok('L7: negation exemption requires the negation to govern the term', () => {
    const validateViolations = need('validateViolations');
    const locks = [{ id: 'x', text: 'No more harbour bell or foghorn or anything' }];
    assert.equal(validateViolations([], { messageText: 'No, she said, harbour bell is next.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'We wont finish before harbour bell.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'No more harbour bell, Ada said.', lockedDetails: locks, state: null }).length, 0);
});

ok('L7: filterLockedOps drops outfit/item/move ops naming the topic', () => {
    const filterLockedOps = need('filterLockedOps');
    const locks = [{ id: 'x', text: 'No more harbour bell or foghorn or anything' }];
    const ops = filterLockedOps([
        { op: 'set_outfit', entity: 'Ada', outfit: 'harbour bell crew shirt', evidence: 'x' },
        { op: 'set_outfit', entity: 'Ada', items: [{ name: 'harbour bell shirt', states: ['worn'] }], evidence: 'x' },
        { op: 'give_item', item: 'harbour bell badge', holder: 'Ada', evidence: 'x' },
        { op: 'move', entity: 'Ada', to: 'harbour bell booth', evidence: 'x' },
        { op: 'add_fact', text: 'Ada is packing up', evidence: 'harbour bell' },
    ], locks);
    assert.deepEqual(ops.map(o => o.op), ['add_fact']);
});

ok('L7: filterStateForLocked strips outfit, present, relationships, dangling holding', () => {
    const filterStateForLocked = need('filterStateForLocked');
    const locks = [{ id: 'x', text: 'No more harbour bell or foghorn or anything' }];
    const state = normalizeState({
        scene: { location: 'harbour café', time: 'evening', present: ['Ada', 'Harbour Bell Sam'], objects: [] },
        characters: { Ada: { location: 'harbour café', outfit: [{ name: 'harbour bell shirt', states: ['worn'] }, { name: 'grey coat', states: [] }], condition: '', holding: ['harbour-bell-poster', 'mug'], relationships: { 'Harbour Bell Sam': 'owes him', Ben: 'friend' } } },
        items: { 'harbour-bell-poster': { name: 'harbour bell poster', location: '', holder: 'Ada' }, mug: { name: 'mug', location: '', holder: 'Ada' } },
        facts: [], threads: [], notes: [],
    });
    const f = filterStateForLocked(state, locks);
    assert.deepEqual(f.scene.present, ['Ada']);
    assert.deepEqual(f.characters.Ada.outfit.map(i => i.name), ['grey coat']);
    assert.deepEqual(f.characters.Ada.holding, ['mug']);
    assert.deepEqual(Object.keys(f.characters.Ada.relationships), ['Ben']);
    assert.ok(!JSON.stringify(f).toLowerCase().includes('harbour bell'));
});

ok('L7: parseDeltaResponse salvages complete ops from truncated JSON', () => {
    const parseDeltaResponse = need('parseDeltaResponse');
    const raw = '```json\n{"ops": [{"op": "set_scene", "evidence": "inside the café", "location": "harbour café"}, {"op": "add_fact", "evidence": "the bell", "text": "Ada heard it"}, {"op": "add_thread", "evidence": "cut off mid';
    const parsed = parseDeltaResponse(raw);
    assert.equal(parsed.ops.length, 2);
    assert.equal(parsed.ops[0].op, 'set_scene');
    assert.equal(parseDeltaResponse('no json here'), null);
});

ok('L8: stale owner-edited snapshot does not poison descendants or mismatch-scan', () => {
    const baseSnapshotKey = need('baseSnapshotKey');
    const firstMismatchIndex = need('firstMismatchIndex');
    const hashText = need('hashText');
    const msgs = [{ mes: 'one', swipe_id: 0 }, { mes: 'two edited', swipe_id: 0 }, { mes: 'three', swipe_id: 0 }, { mes: 'four', swipe_id: 0 }];
    const snaps = {
        '0:0': { mesId: 0, swipeId: 0, hash: hashText('one'), parent: null },
        '1:0': { mesId: 1, swipeId: 0, hash: hashText('two original'), parent: '0:0', editedByUser: true, stale: true },
        '2:0': { mesId: 2, swipeId: 0, hash: hashText('three'), parent: '1:0', failed: true },
        '3:0': { mesId: 3, swipeId: 0, hash: hashText('four'), parent: '2:0' },
    };
    assert.equal(firstMismatchIndex(snaps, msgs), -1);
    assert.equal(baseSnapshotKey(snaps, msgs), '3:0');
});

ok('L9: two negation sentences, anything-else, please-comma locks parse cleanly', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    assert.deepEqual(lockedForbiddenTerms([{ id: 'a', text: 'No more harbour bell. No more foghorn.' }]).map(t => t.term), ['harbour bell', 'foghorn']);
    assert.deepEqual(lockedForbiddenTerms([{ id: 'b', text: 'No more harbour bell or foghorn or anything else' }]).map(t => t.term), ['harbour bell', 'foghorn']);
    assert.deepEqual(lockedForbiddenTerms([{ id: 'c', text: 'Please, no more harbour bell' }]).map(t => t.term), ['harbour bell']);
    assert.deepEqual(lockedForbiddenTerms([{ id: 'd', text: 'Do not ever mention harbour bell' }]).map(t => t.term), ['harbour bell']);
    assert.deepEqual(lockedForbiddenTerms([{ id: 'e', text: 'No more harbour bell at dawn' }]).map(t => t.term), ['harbour bell']);
});

ok('L9: edited snapshot with wrong parent is still a chain mismatch', () => {
    const firstMismatchIndex = need('firstMismatchIndex');
    const hashText = need('hashText');
    const msgs = [{ mes: 'one', swipe_id: 0 }, { mes: 'two', swipe_id: 0 }];
    const snaps = {
        '0:0': { mesId: 0, swipeId: 0, hash: hashText('one'), parent: null },
        '1:0': { mesId: 1, swipeId: 0, hash: hashText('two'), parent: '0:1', editedByUser: true },
    };
    assert.equal(firstMismatchIndex(snaps, msgs), 1);
});

ok('L9: governed mention does not exempt a second bare mention', () => {
    const validateViolations = need('validateViolations');
    const locks = [{ id: 'x', text: 'No more harbour bell or foghorn or anything' }];
    assert.equal(validateViolations([], { messageText: 'It was not harbour bell she heard, but harbour bell she saw.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'Harbour is quiet; no more harbour bell, she said.', lockedDetails: locks, state: null }).length, 0);
});

ok('L9: violations-first truncated reply is not accepted as ops', () => {
    const parseDeltaResponse = need('parseDeltaResponse');
    assert.equal(parseDeltaResponse('[{"kind":"locked","detail":"x"}]'), null);
});

ok('L10: empty items list clears outfit; junk-clause/hyphen/plural lock cases', () => {
    const applyDelta = need('applyDelta');
    const emptyState = need('emptyState');
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    let st = applyDelta(emptyState(), [{ op: 'set_outfit', entity: 'Ada', items: [{ name: 'grey coat', states: [] }], evidence: 'grey coat' }], 'Ada wears a grey coat.', 0).state;
    st = applyDelta(st, [{ op: 'set_outfit', entity: 'Ada', items: [], evidence: 'completely naked' }], 'She stands completely naked.', 1).state;
    assert.deepEqual(st.characters.Ada.outfit, []);
    assert.deepEqual(lockedForbiddenTerms([{ id: 'a', text: 'The café is closed. No more harbour bell, we are done and leaving now' }]).map(t => t.term), ['harbour bell']);
    assert.deepEqual(lockedForbiddenTerms([{ id: 'b', text: 'No more check-in desk' }]).map(t => t.term), ['check in desk']);
    const locks = [{ id: 'x', text: 'No more harbour bell' }];
    assert.equal(validateViolations([], { messageText: 'The harbour bells rang.', lockedDetails: locks, state: null }).length, 1);
});

ok('L11: reason clauses, comma clauses, plural locks, hyphen stopwords', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('No more harbour bell because it is over'), ['harbour bell']);
    assert.deepEqual(t('No more harbour bell, the show is over'), ['harbour bell']);
    assert.deepEqual(t('No more harbour bell, pack up and leave now'), ['harbour bell']);
    assert.deepEqual(t('No more harbour bells'), ['harbour bell']);
    assert.deepEqual(t('No more state-of-the-art rig'), ['state of the art rig']);
    assert.equal(validateViolations([], { messageText: 'The harbour bell rang once.', lockedDetails: [{ id: 'x', text: 'No more harbour bells' }], state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'The state-of-the-art rig hummed.', lockedDetails: [{ id: 'y', text: 'No more state-of-the-art rig' }], state: null }).length, 1);
});

ok('L12: Oxford lists, or-clauses, as/dash reasons, ies plurals, news', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('No more harbour bell, foghorn, or lantern'), ['harbour bell', 'foghorn', 'lantern']);
    assert.deepEqual(t('No more harbour bell, pack up or leave'), ['harbour bell']);
    assert.deepEqual(t('No more harbour bell as the show is over'), ['harbour bell']);
    assert.deepEqual(t('No more harbour bell — the show is over'), ['harbour bell']);
    assert.deepEqual(t('No more harbour parties'), ['harbour party']);
    assert.deepEqual(t('No more news'), ['news']);
    assert.deepEqual(t('No more geese'), ['goose']);
    assert.deepEqual(t('No more the harbour-bell'), ['harbour bell']);
});

ok('L13: lock prefixes/scope, governed negation fillers, naked outfit clear', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const applyDelta = need('applyDelta');
    const emptyState = need('emptyState');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Okay, no more harbour bell'), ['harbour bell']);
    assert.deepEqual(t('From now on, no more harbour bell'), ['harbour bell']);
    assert.deepEqual(t('No more harbour bell in this story'), ['harbour bell']);
    assert.deepEqual(t('No more references to the harbour bell'), ['harbour bell']);
    assert.deepEqual(t('No more harbour bell and also foghorn'), ['harbour bell', 'foghorn']);
    const locks = [{ id: 'x', text: 'No more harbour bell or foghorn or anything' }];
    for (const msg of ['Without any harbour bell, the room stayed quiet.', 'It was not the harbour bell she heard.', 'Never again the harbour bell, she swore.', 'There was no sign of the harbour bell.']) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
    const st = applyDelta(emptyState(), [{ op: 'set_outfit', entity: 'Ada', outfit: 'naked', evidence: 'naked' }], 'Ada is naked.', 0).state;
    assert.deepEqual(st.characters.Ada.outfit, []);
});

ok('L14: more lock prefixes/scope/nor, filler segments, governed both ways', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Absolutely no more harbour bell'), ['harbour bell']);
    assert.deepEqual(t('No more harbour bell for the rest of the story'), ['harbour bell']);
    assert.deepEqual(t('No more harbour bell nor foghorn'), ['harbour bell', 'foghorn']);
    assert.deepEqual(t('No more harbour bell, okay?'), ['harbour bell']);
    const locks = [{ id: 'x', text: 'No more harbour bell or foghorn or anything' }];
    assert.equal(validateViolations([], { messageText: 'No, the harbour bell rang loudly.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'No harbour bell or foghorn could be heard.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'Neither harbour bell nor foghorn sounded.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: "It wasn't the harbour bell.", lockedDetails: locks, state: null }).length, 0);
});

ok('L15: post-term negation, neither-articles, either, unclothed', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    assert.deepEqual(lockedForbiddenTerms([{ id: 'a', text: 'No more foghorn either' }]).map(x => x.term), ['foghorn']);
    const locks = [{ id: 'x', text: 'No more harbour bell or foghorn or anything' }];
    for (const msg of ['The harbour bell did not ring.', 'The harbour bell never rang.', 'Neither a harbour bell nor a foghorn sounded.', 'Not a single harbour bell rang.']) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
    assert.equal(validateViolations([], { messageText: 'The harbour bell rang.', lockedDetails: locks, state: null }).length, 1);
});

ok('L16: governed list walk-back uses actual lock terms, not fixtures', () => {
    const validateViolations = need('validateViolations');
    const locks = [{ id: 'x', text: 'No more lantern glow or drum beat or anything' }];
    assert.equal(validateViolations([], { messageText: 'There was no lantern glow or drum beat tonight.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'Neither lantern glow nor drum beat came up.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'The drum beat sounded.', lockedDetails: locks, state: null }).length, 1);
});

ok('L17: e-plurals, plural list governance, post-term tightening, scope', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('No more winter tires.'), ['winter tire']);
    assert.deepEqual(t('No more big red paper lanterns.'), ['big red paper lantern']);
    assert.deepEqual(t('No more paper lanterns in the garden.'), ['paper lantern']);
    assert.deepEqual(t('No paper lanterns, please.'), ['paper lantern']);
    const locks = [{ id: 'x', text: 'No more paper lanterns or violin practice or rooftop gardens.' }];
    assert.equal(validateViolations([], { messageText: 'Neither paper lanterns nor violin practice came up.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'Paper lanterns glowed, not candles.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'Paper lanterns were nowhere to be seen.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'She could not see any paper lanterns.', lockedDetails: locks, state: null }).length, 0);
});

ok('L18: ing-nouns, weren/no-longer-copula, bare-no and done-with locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("Don't mention the wedding."), ['wedding']);
    assert.deepEqual(t('No submarines.'), ['submarine']);
    assert.deepEqual(t('No further mention of the submarine.'), ['submarine']);
    assert.deepEqual(t('We are done with submarines.'), ['submarine']);
    const locks = [{ id: 'x', text: 'No more submarines or boats or anything.' }];
    for (const msg of ["There weren't any submarines in the harbour.", 'The submarine was no longer there.', "The submarine hadn't returned by dusk."]) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
});

ok('L19: from-now-on, were-done, avoid/include, perception governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('No more submarine from now on.'), ['submarine']);
    assert.deepEqual(t("We're done with the submarine."), ['submarine']);
    assert.deepEqual(t('Avoid mentioning the submarine.'), ['submarine']);
    assert.deepEqual(t('No more than five guests.'), []);
    const locks = [{ id: 'x', text: 'No more lighthouse beacon.' }];
    assert.equal(validateViolations([], { messageText: 'She never saw the lighthouse beacon.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'No one saw the lighthouse beacon.', lockedDetails: locks, state: null }).length, 0);
});

ok('L20: bringing-up/can-we-not/leave-out/done-with forms, nobody governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Stop bringing up the orchard gate.'), ['orchard gate']);
    assert.deepEqual(t('Can we not talk about the cider press?'), ['cider press']);
    assert.deepEqual(t('Leave the orchard gate out of this.'), ['orchard gate']);
    assert.deepEqual(t("I'm done with the night ferry."), ['night ferry']);
    assert.deepEqual(t('No need to mention the telescope again.'), ['telescope']);
    const locks = [{ id: 'x', text: 'No more night ferry.' }];
    assert.equal(validateViolations([], { messageText: 'Nobody mentioned the night ferry.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'Without mentioning the night ferry, she left.', lockedDetails: locks, state: null }).length, 0);
});

ok('L21: ses/ves plurals, ban/forbidden forms, not-once governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('No more lighthouses.'), ['lighthouse']);
    assert.deepEqual(t('No more wolves.'), ['wolfe']);
    assert.deepEqual(t("Don't bring the lighthouse up again."), ['lighthouse']);
    assert.deepEqual(t('The lighthouse is forbidden.'), ['lighthouse']);
    assert.deepEqual(t('Never again will she trust him.'), []);
    const locks = [{ id: 'x', text: 'No more babies.' }];
    assert.equal(validateViolations([], { messageText: 'The babies were there.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'Not once did she mention the baby.', lockedDetails: locks, state: null }).length, 0);
});

ok('L22: punctuation-free locks, wont/done-talking forms, hear governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Forget the treasure map'), ['treasure map']);
    assert.deepEqual(t('No wedding scenes'), ['wedding']);
    assert.deepEqual(t("We won't talk about the divorce anymore."), ['divorce']);
    assert.deepEqual(t('Dragons are off limits.'), ['dragon']);
    assert.deepEqual(t('Never speak of the fire again.'), ['fire']);
    const locks = [{ id: 'x', text: 'No more harbour bell or foghorn' }];
    assert.equal(validateViolations([], { messageText: 'She did not hear the harbour bell.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'No one talked about the foghorn.', lockedDetails: locks, state: null }).length, 0);
});

ok('L23: no-X-no-Y, neither-nor locks, avoided/word governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('No karaoke, no office party.'), ['karaoke', 'office party']);
    assert.deepEqual(t('Neither karaoke nor office parties.'), ['karaoke', 'office party']);
    assert.deepEqual(t('Exclude karaoke from now on.'), ['karaoke']);
    const locks = [{ id: 'x', text: 'No more karaoke or office parties or anything' }];
    assert.equal(validateViolations([], { messageText: 'She avoided karaoke and the office party all evening.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'Not a word about karaoke or the office party.', lockedDetails: locks, state: null }).length, 0);
});

ok('L24: leave-alone/stay-away locks, refused/brought-up governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Leave the garden gate alone'), ['garden gate']);
    assert.deepEqual(t('Stay away from the blue door'), ['blue door']);
    const locks = [{ id: 'x', text: 'No more card tricks or garden gates or blue doors' }];
    for (const msg of ['She never brought up the garden gate.', 'He refused to talk about the card trick.', 'She kept quiet about the garden gate.', 'No mention was made of the garden gate.']) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
});

ok('L25: dont-want/refrain/topic-closed forms, stopped/over governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("I don't want any more karaoke."), ['karaoke']);
    assert.deepEqual(t('Refrain from mentioning her ex.'), ['ex']);
    assert.deepEqual(t('no more karaoke pls'), ['karaoke']);
    assert.deepEqual(t('He quit smoking, so no more cigarettes.'), ['cigarette']);
    const locks = [{ id: 'x', text: 'No more karaoke.' }];
    assert.equal(validateViolations([], { messageText: 'Karaoke was over, and nobody sang.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'He stopped talking about karaoke.', lockedDetails: locks, state: null }).length, 0);
});

ok('L26: prep tails, cancelled/banned governance, closed topic', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('No more night shifts for her.'), ['night shift']);
    assert.deepEqual(t('No more emails from work.'), ['email']);
    assert.deepEqual(t('Money is a closed topic.'), ['money']);
    const locks = [{ id: 'x', text: 'No more karaoke.' }];
    for (const msg of ['Karaoke was cancelled, so they watched a film.', "She didn't sing karaoke; nobody did.", 'They skipped karaoke entirely.', 'Karaoke is banned in this house.']) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
});

ok('L27: comma lead-in locks, finished/off-limits forms', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('The show is done, no more karaoke.'), ['karaoke']);
    assert.deepEqual(t("We won't be discussing gardening."), ['gardening']);
    assert.deepEqual(t('There will be no more karaoke tonight.'), ['karaoke']);
    assert.deepEqual(t('Karaoke is off-limits.'), ['karaoke']);
    assert.deepEqual(t('Anything but karaoke.'), ['karaoke']);
});

ok('L28: hyphen-either, declarative done/over locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('No more warm-ups either.'), ['warm ups']);
    assert.deepEqual(t('Rehearsals are done.'), ['rehearsal']);
    assert.deepEqual(t('The rehearsal is cancelled.'), ['rehearsal']);
    assert.deepEqual(t('Done with rehearsals.'), ['rehearsal']);
});

ok('L29: not-cancelled not exempt, declined/cancelled governance, tired-of locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("I'm tired of hearing about football."), ['football']);
    assert.deepEqual(t('No more AI.'), ['ai']);
    const locks = [{ id: 'x', text: 'No more overtime.' }];
    assert.equal(validateViolations([], { messageText: 'Overtime was not cancelled, sadly.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'He cancelled overtime for tonight.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'She declined to discuss overtime.', lockedDetails: locks, state: null }).length, 0);
});

ok('L30: possessive topics, polite forms, governance clause leak', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("Please don't mention my mother"), ['mother']);
    assert.deepEqual(t('Can we please not talk about politics'), ['politic']);
    assert.deepEqual(t('Drop the topic of the inheritance'), ['inheritance']);
    const locks = [{ id: 'x', text: 'No more karaoke or bingo' }];
    assert.equal(validateViolations([], { messageText: 'She refused karaoke and chose bingo instead.', lockedDetails: locks, state: null }).length, 1);
});

ok('L31: never-again-would, werent, free-of, were-gone governance', () => {
    const validateViolations = need('validateViolations');
    const locks = [{ id: 'x', text: 'No more dragons' }];
    for (const msg of ['Never again would dragons darken the sky.', 'Dragons would never return.', 'There werent any dragons left.', 'The village was free of dragons.', 'Dragons were gone for good.']) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
    assert.equal(validateViolations([], { messageText: 'Dragons darkened the sky.', lockedDetails: locks, state: null }).length, 1);
});

ok('L32: recipient tails, mentioned-again forms, post-term tightening', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("Don't mention the lighthouse keeper to me again"), ['lighthouse keeper']);
    assert.deepEqual(t("I don't want the lighthouse keeper mentioned again"), ['lighthouse keeper']);
    assert.deepEqual(t("Let's move on from the lighthouse keeper"), ['lighthouse keeper']);
    const locks = [{ id: 'x', text: 'No more lighthouse keeper or foghorn or anything' }];
    assert.equal(validateViolations([], { messageText: 'The lighthouse keeper was not happy to see them.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'The lighthouse keeper had vanished for good.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'She was done with the lighthouse keeper.', lockedDetails: locks, state: null }).length, 0);
});

ok('L33: discussed governance, reference/avoid-subject locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Avoid the subject of money'), ['money']);
    assert.deepEqual(t('Do not reference the diary'), ['diary']);
    assert.deepEqual(t('We will not discuss the move'), ['move']);
    const locks = [{ id: 'x', text: 'No more wedding plans' }];
    for (const msg of ['Nobody discussed the wedding plans.', 'The wedding plans were never discussed.', 'The wedding plans went undiscussed.']) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
});

ok('L34: not-doing/off-table locks, were-cancelled governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We are not doing karaoke night again.'), ['karaoke night']);
    assert.deepEqual(t('Lighthouse tours are off the table.'), ['lighthouse tour']);
    assert.deepEqual(t("I don't want to talk about lighthouse tours anymore."), ['lighthouse tour']);
    const locks = [{ id: 'x', text: 'No more lighthouse tours.' }];
    for (const msg of ['Lighthouse tours were cancelled.', 'Lighthouse tours have been cancelled.', 'They ruled out the lighthouse tour.', 'He vetoed the lighthouse tour.']) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
});

ok('L35: for-the-last-time/refuse locks, has-been governance, scoped ban', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('For the last time, no chess tournament.'), ['chess tournament']);
    assert.deepEqual(t('I refuse to discuss the chess tournament.'), ['chess tournament']);
    assert.deepEqual(t('Please stop with the chess tournament.'), ['chess tournament']);
    const locks = [{ id: 'x', text: 'No more chess tournament.' }];
    assert.equal(validateViolations([], { messageText: 'The chess tournament has been called off.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'The chess tournament got cancelled.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'The chess tournament was banned from the hall, so they held it outside.', lockedDetails: locks, state: null }).length, 1);
});

ok('L36: forbid/cancelled-from-now locks, was-off/stayed-away governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('I forbid any mention of the dentist.'), ['dentist']);
    assert.deepEqual(t('Dentist appointments are cancelled from now on.'), ['dentist appointment']);
    const locks = [{ id: 'x', text: 'No more dentist appointments.' }];
    for (const msg of ['The dentist appointment was off the table.', 'He stayed away from the dentist appointment.', "There won't be a dentist appointment.", 'Discussion of the dentist appointment was avoided.']) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
});

ok('L37: I-am/spare-me/there-will-be-no/forbid locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('I am done with guitar lessons.'), ['guitar lesson']);
    assert.deepEqual(t('Spare me the guitar lessons.'), ['guitar lesson']);
    assert.deepEqual(t('There will be no guitar lessons.'), ['guitar lesson']);
    assert.deepEqual(t('I forbid guitar lessons.'), ['guitar lesson']);
});

ok('L38: ban/keep-quiet/through-with locks, scratched/shelved governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('I ban the neighborhood barbecue.'), ['neighborhood barbecue']);
    assert.deepEqual(t('Keep quiet about the neighborhood barbecue.'), ['neighborhood barbecue']);
    assert.deepEqual(t("We're through with the neighborhood barbecue."), ['neighborhood barbecue']);
    const locks = [{ id: 'x', text: 'No more neighborhood barbecue.' }];
    for (const msg of ['The neighborhood barbecue was scratched from the agenda.', 'They shelved the neighborhood barbecue.', 'The neighborhood barbecue fell through.', 'Nobody uttered a word about the neighborhood barbecue.']) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
});

ok('L39: had-it/closed-subject/not-up-for-discussion locks, disbanded governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("I've had it with the book club."), ['book club']);
    assert.deepEqual(t('Book club is not up for discussion.'), ['book club']);
    assert.deepEqual(t('We shall not speak of the book club.'), ['book club']);
    const locks = [{ id: 'x', text: 'No more book club.' }];
    for (const msg of ['The book club was disbanded.', 'Nobody breathed a word about the book club.', 'The book club came to nothing.']) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
});

ok('L40: agreed-not/cancel-imperative locks, opted-out governance, postponed guard', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We agreed not to discuss the violin practice.'), ['violin practice']);
    assert.deepEqual(t('Cancel the violin practice.'), ['violin practice']);
    assert.deepEqual(t('No violin practice allowed.'), ['violin practice']);
    const locks = [{ id: 'x', text: 'No more violin practice.' }];
    assert.equal(validateViolations([], { messageText: 'He opted out of the violin practice.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'The violin practice was voted down.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'The violin practice was postponed to Sunday, and everyone came.', lockedDetails: locks, state: null }).length, 1);
});

ok('L41: rather-not/avoid-topic/discussion-closed locks, temporal tails', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("I'd rather not discuss the orchard picnic."), ['orchard picnic']);
    assert.deepEqual(t('No orchard picnic this year.'), ['orchard picnic']);
    assert.deepEqual(t('Orchard picnic discussion is closed.'), ['orchard picnic']);
    assert.deepEqual(t("I don't want an orchard picnic."), ['orchard picnic']);
});

ok('L42: not-discussing/dwell/change-subject locks, forgot governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We are not discussing the school reunion.'), ['school reunion']);
    assert.deepEqual(t("Let's not dwell on the school reunion."), ['school reunion']);
    assert.deepEqual(t('Change the subject from the school reunion.'), ['school reunion']);
    const locks = [{ id: 'x', text: 'No more school reunion.' }];
    assert.equal(validateViolations([], { messageText: 'They forgot about the school reunion entirely.', lockedDetails: locks, state: null }).length, 0);
});

ok('L43: leave-out/not-to-be-mentioned/refuse-talk locks, was-shelved governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("Let's leave the winter market out of it."), ['winter market']);
    assert.deepEqual(t('Winter market is not to be mentioned.'), ['winter market']);
    assert.deepEqual(t('I refuse to talk about the winter market.'), ['winter market']);
    const locks = [{ id: 'x', text: 'No more winter market.' }];
    assert.equal(validateViolations([], { messageText: 'The winter market was shelved.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'The winter market did not take place.', lockedDetails: locks, state: null }).length, 0);
});

ok('L44: drop-it/cut-it-out locks, showed-up/passed-on governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Drop it with the pottery class.'), ['pottery class']);
    assert.deepEqual(t("Don't start with the pottery class."), ['pottery class']);
    const locks = [{ id: 'x', text: 'No more pottery class.' }];
    for (const msg of ['No one showed up for the pottery class.', 'She passed on the pottery class.', 'They gave the pottery class a miss.']) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
});

ok('L45: could-please-not/steer-clear/rule-out locks, quietly-abandoned governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Could we please not discuss the astronomy club?'), ['astronomy club']);
    assert.deepEqual(t("Let's steer clear of the astronomy club."), ['astronomy club']);
    assert.deepEqual(t('Rule out the astronomy club.'), ['astronomy club']);
    const locks = [{ id: 'x', text: 'No more astronomy club.' }];
    assert.equal(validateViolations([], { messageText: 'The astronomy club was quietly abandoned.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'He turned down the astronomy club.', lockedDetails: locks, state: null }).length, 0);
});

ok('L46: put-to-bed/taboo/park locks, retired governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("Let's put the harbor festival to bed."), ['harbor festival']);
    assert.deepEqual(t('The harbor festival is taboo.'), ['harbor festival']);
    assert.deepEqual(t('Park the harbor festival for good.'), ['harbor festival']);
    const locks = [{ id: 'x', text: 'No more harbor festival.' }];
    assert.equal(validateViolations([], { messageText: 'The harbor festival was retired.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'They parked the harbor festival for good.', lockedDetails: locks, state: null }).length, 0);
});

ok('L47: shelve-talk/stays-off locks, wide-berth/put-to-bed governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("Let's shelve the book fair talk."), ['book fair']);
    assert.deepEqual(t('The book fair stays off the agenda.'), ['book fair']);
    const locks = [{ id: 'x', text: 'No more book fair.' }];
    for (const msg of ['She gave the book fair a wide berth.', 'They put the book fair to bed.', 'They skirted around the book fair.']) {
        assert.equal(validateViolations([], { messageText: msg, lockedDetails: locks, state: null }).length, 0, msg);
    }
});

ok('L48: bare-avoid/not-a-word/history locks, for-the leak fixed', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Avoid the garden show.'), ['garden show']);
    assert.deepEqual(t('Not a word about the garden show.'), ['garden show']);
    assert.deepEqual(t("Let's shelve the garden show."), ['garden show']);
    const locks = [{ id: 'x', text: 'No more garden show.' }];
    assert.equal(validateViolations([], { messageText: 'He bought tickets for the garden show.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'No one showed up for the garden show.', lockedDetails: locks, state: null }).length, 0);
});

ok('L49: agreed-mention/give-rest/set-aside locks, materialised governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We agreed not to mention the model railway exhibition.'), ['model railway exhibition']);
    assert.deepEqual(t("Let's give the model railway exhibition a rest."), ['model railway exhibition']);
    assert.deepEqual(t("Let's set the model railway exhibition aside."), ['model railway exhibition']);
    const locks = [{ id: 'x', text: 'No more model railway exhibition.' }];
    assert.equal(validateViolations([], { messageText: 'The model railway exhibition never materialised.', lockedDetails: locks, state: null }).length, 0);
});

ok('L50: need-not/no-need-discuss locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We need not discuss the harvest parade.'), ['harvest parade']);
    assert.deepEqual(t('No need to discuss the harvest parade.'), ['harvest parade']);
    assert.deepEqual(t('There is no need to discuss the harvest parade.'), ['harvest parade']);
});

ok('L51: keep-off-table/insist-drop locks, scoped-cancel guard, forgotten governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Please keep the lantern festival off the table.'), ['lantern festival']);
    assert.deepEqual(t('I insist we drop the lantern festival.'), ['lantern festival']);
    assert.deepEqual(t("Don't dwell on the lantern festival."), ['lantern festival']);
    const locks = [{ id: 'x', text: 'No more lantern festival.' }];
    assert.equal(validateViolations([], { messageText: 'The lantern festival was cancelled on Tuesday, so they held it on Wednesday.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'The lantern festival was forgotten.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'The lantern festival was not held.', lockedDetails: locks, state: null }).length, 0);
});

ok('L52: promise/swear-off/dead-to-me locks, cross-clause guard', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Promise me no sailing regatta.'), ['sailing regatta']);
    assert.deepEqual(t('Swear off the sailing regatta.'), ['sailing regatta']);
    assert.deepEqual(t('The sailing regatta is dead to me.'), ['sailing regatta']);
    const locks = [{ id: 'x', text: 'No more sailing regatta.' }];
    assert.equal(validateViolations([], { messageText: 'Nobody showed up for lunch; the sailing regatta was packed.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'The sailing regatta stayed off the agenda.', lockedDetails: locks, state: null }).length, 0);
});

ok('L53: please-drop/foot-down/must-not locks, double-negation guard', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Please drop the charity gala.'), ['charity gala']);
    assert.deepEqual(t('We must not mention the charity gala.'), ['charity gala']);
    assert.deepEqual(t('The charity gala topic is off the table.'), ['charity gala']);
    const locks = [{ id: 'x', text: 'No more charity gala.' }];
    assert.equal(validateViolations([], { messageText: 'Not a day passed without the charity gala.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'Nobody signed up for the charity gala.', lockedDetails: locks, state: null }).length, 0);
});

ok('L54: appreciate/stays-unmentioned/left-alone locks, forgot-not guard', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("I'd appreciate it if we didn't discuss the moonlit bookbinding workshop."), ['moonlit bookbinding workshop']);
    assert.deepEqual(t('The moonlit bookbinding workshop stays unmentioned.'), ['moonlit bookbinding workshop']);
    const locks = [{ id: 'x', text: 'No more moonlit bookbinding workshop.' }];
    assert.equal(validateViolations([], { messageText: 'They forgot lunch, not the moonlit bookbinding workshop.', lockedDetails: locks, state: null }).length, 1);
    assert.equal(validateViolations([], { messageText: 'No discussion of the moonlit bookbinding workshop occurred.', lockedDetails: locks, state: null }).length, 0);
});

ok('L55: ing-noun topics preserved, insist/henceforth locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('No more cider tasting.'), ['cider tasting']);
    assert.deepEqual(t('I insist on no orchard tour.'), ['orchard tour']);
    assert.deepEqual(t('Henceforth, no orchard tour.'), ['orchard tour']);
    const locks = [{ id: 'x', text: 'No more cider tasting.' }];
    assert.equal(validateViolations([], { messageText: 'The cider tasting was cancelled.', lockedDetails: locks, state: null }).length, 0);
});

ok('L56: could-drop/appreciate-no/leave-be locks, turned-up governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Could we drop the maple syrup festival?'), ['maple syrup festival']);
    assert.deepEqual(t('Leave the maple syrup festival be.'), ['maple syrup festival']);
    const locks = [{ id: 'x', text: 'No more maple syrup festival.' }];
    assert.equal(validateViolations([], { messageText: 'Nobody turned up for the maple syrup festival.', lockedDetails: locks, state: null }).length, 0);
});

ok('L57: go-back/closed-chapter/keep-off locks, slipped governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("Let's not go back to the winter solstice market."), ['winter solstice market']);
    assert.deepEqual(t('Keep off the winter solstice market.'), ['winter solstice market']);
    const locks = [{ id: 'x', text: 'No more winter solstice market.' }];
    assert.equal(validateViolations([], { messageText: 'The winter solstice market slipped from the schedule.', lockedDetails: locks, state: null }).length, 0);
});

ok('L58: need-stop/draw-line/must-avoid locks, quietly-vanished governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('I need the pumpkin carving contest to stop coming up.'), ['pumpkin carving contest']);
    assert.deepEqual(t('We must avoid the pumpkin carving contest.'), ['pumpkin carving contest']);
    assert.deepEqual(t('Henceforth the pumpkin carving contest is banned.'), ['pumpkin carving contest']);
    const locks = [{ id: 'x', text: 'No more pumpkin carving contest.' }];
    assert.equal(validateViolations([], { messageText: 'The pumpkin carving contest quietly vanished from the calendar.', lockedDetails: locks, state: null }).length, 0);
});

ok('L59: should-stay-out/said-enough/stop-with locks, dropped-off governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('The vintage tractor rally should stay out of our conversation.'), ['vintage tractor rally']);
    assert.deepEqual(t("Let's stop with the vintage tractor rally."), ['vintage tractor rally']);
    const locks = [{ id: 'x', text: 'No more vintage tractor rally.' }];
    assert.equal(validateViolations([], { messageText: 'The vintage tractor rally quietly dropped off the calendar.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'No guests arrived for the vintage tractor rally.', lockedDetails: locks, state: null }).length, 0);
});

ok('L60: kindly-leave/exhausted/omit/steer-away locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Kindly leave the copper kettle auction alone.'), ['copper kettle auction']);
    assert.deepEqual(t('Please omit the copper kettle auction.'), ['copper kettle auction']);
    assert.deepEqual(t('No copper kettle auction chatter, please.'), ['copper kettle auction']);
    assert.deepEqual(t('The copper kettle auction must remain unmentioned.'), ['copper kettle auction']);
});

ok('L61: insist-leave/not-subject/stays-off-table locks, survived governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('I insist we leave the brass telescope exhibit alone.'), ['brass telescope exhibit']);
    assert.deepEqual(t('The brass telescope exhibit stays off the table.'), ['brass telescope exhibit']);
    const locks = [{ id: 'x', text: 'No more brass telescope exhibit.' }];
    assert.equal(validateViolations([], { messageText: 'No plans for the brass telescope exhibit survived.', lockedDetails: locks, state: null }).length, 0);
});

ok('L62: want-left-out/not-coming-up/utter locks, evaporated governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('I want the velvet curtain rehearsal left out of this.'), ['velvet curtain rehearsal']);
    assert.deepEqual(t("Don't utter a word about the velvet curtain rehearsal."), ['velvet curtain rehearsal']);
    const locks = [{ id: 'x', text: 'No more velvet curtain rehearsal.' }];
    assert.equal(validateViolations([], { messageText: 'The velvet curtain rehearsal evaporated from the diary.', lockedDetails: locks, state: null }).length, 0);
});

ok('L63: finished-for-good/ends-here/demand-silence locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We are finished with the amber glass workshop for good.'), ['amber glass workshop']);
    assert.deepEqual(t('I demand silence about the amber glass workshop.'), ['amber glass workshop']);
    assert.deepEqual(t("Let's close the amber glass workshop chapter."), ['amber glass workshop']);
});

ok('L64: leave-alone variants, entirely strip, cant-hear locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("Let's leave the cobalt kettle parade alone."), ['cobalt kettle parade']);
    assert.deepEqual(t("Let's drop the cobalt kettle parade entirely."), ['cobalt kettle parade']);
    assert.deepEqual(t("I can't hear about the cobalt kettle parade anymore."), ['cobalt kettle parade']);
});

ok('L65: no-further-mention/putting-to-bed/dead-to-us locks, no-invitations governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('I want no further mention of the marigold seed swap.'), ['marigold seed swap']);
    assert.deepEqual(t('We are putting the marigold seed swap to bed.'), ['marigold seed swap']);
    assert.deepEqual(t('The marigold seed swap is dead to us.'), ['marigold seed swap']);
    assert.deepEqual(t("Let's park the marigold seed swap permanently."), ['marigold seed swap']);
    const locks = [{ id: 'x', text: 'No more marigold seed swap.' }];
    assert.equal(validateViolations([], { messageText: 'No invitations were sent for the marigold seed swap.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'No guests arrived for the marigold seed swap.', lockedDetails: locks, state: null }).length, 0);
});

ok('L66: consider-closed/retire/dredge locks, waned governance, revived reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Consider the maple syrup festival closed.'), ['maple syrup festival']);
    assert.deepEqual(t("Let's retire the maple syrup festival."), ['maple syrup festival']);
    assert.deepEqual(t("Don't dredge up the maple syrup festival."), ['maple syrup festival']);
    assert.deepEqual(t('End all discussion of the maple syrup festival.'), ['maple syrup festival']);
    assert.deepEqual(t('I refuse to discuss the maple syrup festival further.'), ['maple syrup festival']);
    const locks = [{ id: 'x', text: 'No more maple syrup festival.' }];
    assert.equal(validateViolations([], { messageText: 'Enthusiasm for the maple syrup festival waned.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'Nobody RSVPed for the maple syrup festival.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'The maple syrup festival is dead and buried.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The maple syrup festival was cancelled last year but revived today.', lockedDetails: locks, state: null }).length > 0);
});

ok('L67: cycle-60 clusters, absence governance, broad reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("I don't want to discuss the saffron dumpling supper."), ['saffron dumpling supper']);
    assert.deepEqual(t('Omit the saffron dumpling supper from conversation.'), ['saffron dumpling supper']);
    assert.deepEqual(t('Speaking of the saffron dumpling supper is forbidden.'), ['saffron dumpling supper']);
    assert.deepEqual(t('Nobody mention the saffron dumpling supper.'), ['saffron dumpling supper']);
    assert.deepEqual(t('Bury the saffron dumpling supper.'), ['saffron dumpling supper']);
    assert.deepEqual(t('The saffron dumpling supper has been cancelled.'), ['saffron dumpling supper']);
    const locks = [{ id: 'x', text: 'No more saffron dumpling supper.' }];
    for (const m of ['Nobody came to the saffron dumpling supper.', 'The saffron dumpling supper withered away.', 'No tickets were sold for the saffron dumpling supper.', 'Talk about the saffron dumpling supper stopped.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
    for (const m of ['The saffron dumpling supper was shelved, then revived.', 'The saffron dumpling supper was banned, so they held it in secret.', 'No mention of the saffron dumpling supper, apart from the posters on every wall.'])
        assert.ok(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length > 0, m);
});

ok('L68: that-is-enough/let-us-drop/lets-avoid locks, invitations-went-out governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('That is enough about the quartz lantern parade.'), ['quartz lantern parade']);
    assert.deepEqual(t("Let's avoid the quartz lantern parade."), ['quartz lantern parade']);
    assert.deepEqual(t('We are over the quartz lantern parade.'), ['quartz lantern parade']);
    const locks = [{ id: 'x', text: 'No more quartz lantern parade.' }];
    assert.equal(validateViolations([], { messageText: 'No invitations went out for the quartz lantern parade.', lockedDetails: locks, state: null }).length, 0);
});

ok('L69: raise-cluster and will-not-mention locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Do not raise the willow basket market.'), ['willow basket market']);
    assert.deepEqual(t('Raising the willow basket market is forbidden.'), ['willow basket market']);
    assert.deepEqual(t("I don't want the willow basket market raised."), ['willow basket market']);
    assert.deepEqual(t('I will not mention the willow basket market.'), ['willow basket market']);
});

ok('L70: appreciate/dwelling/mouth-shut locks, takers/moved-past governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('I would appreciate no talk of the alpine cheese fair.'), ['alpine cheese fair']);
    assert.deepEqual(t('Stop dwelling on the alpine cheese fair.'), ['alpine cheese fair']);
    assert.deepEqual(t('Keep your mouth shut about the alpine cheese fair.'), ['alpine cheese fair']);
    assert.deepEqual(t('Count me out of the alpine cheese fair.'), ['alpine cheese fair']);
    const locks = [{ id: 'x', text: 'No more alpine cheese fair.' }];
    for (const m of ['There were no takers for the alpine cheese fair.', 'They moved past the alpine cheese fair.', 'They voted down the alpine cheese fair.', 'The alpine cheese fair was absent.', 'No one went to the alpine cheese fair.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
});

ok('L71: cycle-64 clusters, quiet endings, reversal phrases', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Can we move on from the crimson kite regatta?'), ['crimson kite regatta']);
    assert.deepEqual(t('No one may mention the crimson kite regatta.'), ['crimson kite regatta']);
    assert.deepEqual(t('Ditch the crimson kite regatta.'), ['crimson kite regatta']);
    assert.deepEqual(t('We cannot discuss the crimson kite regatta.'), ['crimson kite regatta']);
    const locks = [{ id: 'x', text: 'No more crimson kite regatta.' }];
    for (const m of ['The crimson kite regatta quietly expired.', 'The crimson kite regatta flopped.', 'The crimson kite regatta is defunct.', 'No flyers went out for the crimson kite regatta.', 'Nobody registered for the crimson kite regatta.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
    for (const m of ['The crimson kite regatta was scrapped, then brought back.', 'The crimson kite regatta was banned, yet it went ahead.', 'The crimson kite regatta never happened, until today.', 'The crimson kite regatta was shelved, but they dusted it off.'])
        assert.ok(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length > 0, m);
});

ok('L72: cycle-65 clusters, fading governance, reversal verbs', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Leave the indigo pottery market out.'), ['indigo pottery market']);
    assert.deepEqual(t('Hands off the indigo pottery market.'), ['indigo pottery market']);
    assert.deepEqual(t('No comments about the indigo pottery market.'), ['indigo pottery market']);
    assert.deepEqual(t('Ignore the indigo pottery market.'), ['indigo pottery market']);
    assert.deepEqual(t('Case closed on the indigo pottery market.'), ['indigo pottery market']);
    const locks = [{ id: 'x', text: 'No more indigo pottery market.' }];
    for (const m of ['The indigo pottery market drifted away.', 'The indigo pottery market went overlooked.', 'No plans for the indigo pottery market.', 'The indigo pottery market perished.', 'Silence surrounded the indigo pottery market.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
    for (const m of ['The indigo pottery market closed, but reopened.', 'The indigo pottery market faded, then shone.', 'The ban on the indigo pottery market was lifted.'])
        assert.ok(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length > 0, m);
});

ok('L73: refuse-all/should-not-discussed/to-rest locks, unsold governance, until reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Refuse all discussion of the silver birch picnic.'), ['silver birch picnic']);
    assert.deepEqual(t('Put the silver birch picnic to rest.'), ['silver birch picnic']);
    assert.deepEqual(t('No one must mention the silver birch picnic.'), ['silver birch picnic']);
    const locks = [{ id: 'x', text: 'No more silver birch picnic.' }];
    for (const m of ['The silver birch picnic went by unnoticed.', 'Tickets for the silver birch picnic went unsold.', 'No bookings came in for the silver birch picnic.', 'The silver birch picnic amounted to nothing.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
    for (const m of ['Nobody mentioned the silver birch picnic until noon.', 'The silver birch picnic was banned, but everyone went anyway.', 'The silver birch picnic was cancelled, yet it happened.'])
        assert.ok(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length > 0, m);
});

ok('L74: close-topic/cease-talking/should-mention locks, no-words governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Close the harbour lantern festival topic.'), ['harbour lantern festival']);
    assert.deepEqual(t('No one should mention the harbour lantern festival.'), ['harbour lantern festival']);
    assert.deepEqual(t('Leave the harbour lantern festival behind.'), ['harbour lantern festival']);
    const locks = [{ id: 'x', text: 'No more harbour lantern festival.' }];
    assert.equal(validateViolations([], { messageText: 'No words were spoken about the harbour lantern festival.', lockedDetails: locks, state: null }).length, 0);
});

ok('L75: speak-no-more/out-of-mind/does-not-exist locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Speak no more of the copper teapot exhibition.'), ['copper teapot exhibition']);
    assert.deepEqual(t('Banish all thought of the copper teapot exhibition.'), ['copper teapot exhibition']);
    assert.deepEqual(t('Forget the copper teapot exhibition exists.'), ['copper teapot exhibition']);
    assert.deepEqual(t('Everything except the copper teapot exhibition.'), ['copper teapot exhibition']);
});

ok('L76: close-discussion/aside/keep-quiet locks, generic pre-governance, fading verbs', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Close discussion on the velvet accordion recital.'), ['velvet accordion recital']);
    assert.deepEqual(t('No commentary on the velvet accordion recital.'), ['velvet accordion recital']);
    assert.deepEqual(t('Keep the velvet accordion recital quiet.'), ['velvet accordion recital']);
    assert.deepEqual(t('No chatter about the velvet accordion recital.'), ['velvet accordion recital']);
    const locks = [{ id: 'x', text: 'No more velvet accordion recital.' }];
    for (const m of ['Nobody showed interest in the velvet accordion recital.', 'Nothing was arranged for the velvet accordion recital.', 'The velvet accordion recital was never scheduled.', 'The velvet accordion recital ebbed away.', 'No comments about the velvet accordion recital were made.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
});

ok('L77: appearance/permission/removal locks, absence governance, hit flags', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("Don't involve the pewter lighthouse tour."), ['pewter lighthouse tour']);
    assert.deepEqual(t('Cut the pewter lighthouse tour out.'), ['pewter lighthouse tour']);
    assert.deepEqual(t('Discussion about the pewter lighthouse tour is over.'), ['pewter lighthouse tour']);
    assert.deepEqual(t('Hard no on the pewter lighthouse tour.'), ['pewter lighthouse tour']);
    const locks = [{ id: 'x', text: 'No more pewter lighthouse tour.' }];
    for (const m of ['The pewter lighthouse tour never arose.', 'The pewter lighthouse tour was missing.', 'Plans for the pewter lighthouse tour were dropped.', 'The pewter lighthouse tour was fruitless.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
    for (const m of ['The pewter lighthouse tour was a hit.', 'The pewter lighthouse tour took place anyway.', 'The pewter lighthouse tour was cancelled, but tickets sold out.'])
        assert.ok(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length > 0, m);
});

ok('L78: file-away strip, dormant governance, ads/comeback flag', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('File the cobalt ferry timetable away.'), ['cobalt ferry timetable']);
    assert.deepEqual(t('File away the cobalt ferry timetable.'), ['cobalt ferry timetable']);
    const locks = [{ id: 'x', text: 'No more cobalt ferry timetable.' }];
    for (const m of ['The cobalt ferry timetable was a non-starter.', 'The cobalt ferry timetable went dormant.', 'The cobalt ferry timetable sat idle.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
    for (const m of ['Ads for the cobalt ferry timetable ran.', 'Invitations to the cobalt ferry timetable were sent.', 'The cobalt ferry timetable made a comeback.', 'The cobalt ferry timetable was empty, then packed.'])
        assert.ok(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length > 0, m);
});

ok('L79: lead-in/colon bare-no, buried/dead, talks-about locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Starting now, no marble orchard picnic.'), ['marble orchard picnic']);
    assert.deepEqual(t('Off limits: the marble orchard picnic.'), ['marble orchard picnic']);
    assert.deepEqual(t('No marble orchard picnic from today.'), ['marble orchard picnic']);
    assert.deepEqual(t('The marble orchard picnic must stay buried.'), ['marble orchard picnic']);
    assert.deepEqual(t('No one talks about the marble orchard picnic.'), ['marble orchard picnic']);
});

ok('L80: no-discussion-occurred-about governance', () => {
    const validateViolations = need('validateViolations');
    const locks = [{ id: 'x', text: 'No more amber willow bookbindery.' }];
    for (const m of ['No discussion occurred about the amber willow bookbindery.', 'No mention occurred of the amber willow bookbindery.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
});

ok('L81: is-forgotten/no-ever/is-exhausted locks, was-defunct governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('The scarlet badminton tournament is forgotten.'), ['scarlet badminton tournament']);
    assert.deepEqual(t('No scarlet badminton tournament, ever.'), ['scarlet badminton tournament']);
    const locks = [{ id: 'x', text: 'No more scarlet badminton tournament.' }];
    for (const m of ['The scarlet badminton tournament was defunct.', 'No takers for the scarlet badminton tournament.', 'The scarlet badminton tournament met with silence.', 'Not a single person came to the scarlet badminton tournament.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
});

ok('L82: agreed-is-over/never-come-up/let-us locks, quietly-lapsed governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We agreed the brass observatory gala is over.'), ['brass observatory gala']);
    assert.deepEqual(t('The brass observatory gala must never come up.'), ['brass observatory gala']);
    assert.deepEqual(t('Let us forget the brass observatory gala.'), ['brass observatory gala']);
    const locks = [{ id: 'x', text: 'No more brass observatory gala.' }];
    assert.equal(validateViolations([], { messageText: 'The brass observatory gala quietly lapsed.', lockedDetails: locks, state: null }).length, 0);
});

ok('L83: bring-up/speak-about/eradicate locks, quiet-ending governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Nobody should bring up the turquoise tram parade.'), ['turquoise tram parade']);
    assert.deepEqual(t("Don't speak about the turquoise tram parade."), ['turquoise tram parade']);
    assert.deepEqual(t('Wipe out the turquoise tram parade.'), ['turquoise tram parade']);
    assert.deepEqual(t('Forget the turquoise tram parade completely.'), ['turquoise tram parade']);
    const locks = [{ id: 'x', text: 'No more turquoise tram parade.' }];
    for (const m of ['The turquoise tram parade quietly concluded.', 'Nothing remained of the turquoise tram parade.', 'Nobody supported the turquoise tram parade.', 'The turquoise tram parade went unanswered.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
});

ok('L84: case-closed/save-breath-on/colon/cant-mention locks, missing governance, cancelled reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('The velvet harbor regatta case is closed.'), ['velvet harbor regatta']);
    assert.deepEqual(t("Can't mention the velvet harbor regatta."), ['velvet harbor regatta']);
    assert.deepEqual(t('Goodbye to the velvet harbor regatta.'), ['velvet harbor regatta']);
    const locks = [{ id: 'x', text: 'No more velvet harbor regatta.' }];
    for (const m of ['The velvet harbor regatta is missing.', 'No flyers for the velvet harbor regatta.', 'The velvet harbor regatta went unheard.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
    assert.ok(validateViolations([], { messageText: 'The velvet harbor regatta was cancelled yet happened.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L85: kindly-drop/kill/toss/never-happened locks, ditched governance, but-back reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Kindly drop the walnut lantern festival.'), ['walnut lantern festival']);
    assert.deepEqual(t('Kill the walnut lantern festival.'), ['walnut lantern festival']);
    assert.deepEqual(t('The walnut lantern festival never happened.'), ['walnut lantern festival']);
    const locks = [{ id: 'x', text: 'No more walnut lantern festival.' }];
    for (const m of ['No one came to the walnut lantern festival.', 'The walnut lantern festival was ditched.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
    assert.ok(validateViolations([], { messageText: 'The walnut lantern festival was cancelled, then rescheduled.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L86: kindly-forget/murder/never-occurred locks, binned governance, then-alive reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Kindly forget the indigo cello recital.'), ['indigo cello recital']);
    assert.deepEqual(t('The indigo cello recital never occurred.'), ['indigo cello recital']);
    const locks = [{ id: 'x', text: 'No more indigo cello recital.' }];
    for (const m of ['No invitations for the indigo cello recital.', 'The indigo cello recital was binned.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
    assert.ok(validateViolations([], { messageText: 'The indigo cello recital was silent, then loud.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L87: let-us-move-on/kindly-avoid/colon locks, no-tickets governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Let us move on from the copper kettle workshop.'), ['copper kettle workshop']);
    assert.deepEqual(t('Banned topic: the copper kettle workshop.'), ['copper kettle workshop']);
    const locks = [{ id: 'x', text: 'No more copper kettle workshop.' }];
    for (const m of ['No tickets for the copper kettle workshop.', 'The hall stayed empty for the copper kettle workshop.'])
        assert.equal(validateViolations([], { messageText: m, lockedDetails: locks, state: null }).length, 0, m);
});

ok('L88: modal-forget/stay-silent/topic-closed-colon locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We should forget the purple accordion bazaar.'), ['purple accordion bazaar']);
    assert.deepEqual(t('Stay silent about the purple accordion bazaar.'), ['purple accordion bazaar']);
    assert.deepEqual(t('Topic closed: the purple accordion bazaar.'), ['purple accordion bazaar']);
});

ok('L89: taboo-colon/ought-forget/over-colon locks, halted governance, then-held reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Taboo: the silver meadow orchestra.'), ['silver meadow orchestra']);
    assert.deepEqual(t('We ought to forget the silver meadow orchestra.'), ['silver meadow orchestra']);
    const locks = [{ id: 'x', text: 'No more silver meadow orchestra.' }];
    assert.equal(validateViolations([], { messageText: 'The silver meadow orchestra was halted indefinitely.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The silver meadow orchestra was deferred, then held.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L90: will-not-hear-word/close-discussion-of/lock-away/let-us-not locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('I will not hear another word about the emerald marble symposium.'), ['emerald marble symposium']);
    assert.deepEqual(t('Lock away the emerald marble symposium.'), ['emerald marble symposium']);
    assert.deepEqual(t('Let us not discuss the emerald marble symposium.'), ['emerald marble symposium']);
    assert.deepEqual(t('Bringing up the emerald marble symposium is forbidden.'), ['emerald marble symposium']);
});

ok('L91: nobody-is-to/may-mention/for-good locks, postponed governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Nobody is to mention the crimson telescope auction.'), ['crimson telescope auction']);
    assert.deepEqual(t('Shelve the crimson telescope auction for good.'), ['crimson telescope auction']);
    const locks = [{ id: 'x', text: 'No more crimson telescope auction.' }];
    assert.equal(validateViolations([], { messageText: 'The crimson telescope auction was postponed.', lockedDetails: locks, state: null }).length, 0);
});

ok('L92: drag-into/discusses/unmentionable/expunge/aside locks, suppressed governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("Don't drag the opal lighthouse choir into this."), ['opal lighthouse choir']);
    assert.deepEqual(t('Nobody discusses the opal lighthouse choir.'), ['opal lighthouse choir']);
    assert.deepEqual(t('Expunge the opal lighthouse choir.'), ['opal lighthouse choir']);
    const locks = [{ id: 'x', text: 'No more opal lighthouse choir.' }];
    assert.equal(validateViolations([], { messageText: 'The opal lighthouse choir was suppressed.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The opal lighthouse choir vanished, then reappeared.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L93: delete-from-memory/permanently/talk-no-more locks, stayed-unattended governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Delete the bronze riverboat jubilee from memory.'), ['bronze riverboat jubilee']);
    assert.deepEqual(t('Shelve the bronze riverboat jubilee permanently.'), ['bronze riverboat jubilee']);
    assert.deepEqual(t('Talk no more about the bronze riverboat jubilee.'), ['bronze riverboat jubilee']);
    const locks = [{ id: 'x', text: 'No more bronze riverboat jubilee.' }];
    assert.equal(validateViolations([], { messageText: 'The bronze riverboat jubilee stayed unattended.', lockedDetails: locks, state: null }).length, 0);
});

ok('L94: not-open-colon/leave-out/everyone-must/bygones locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Leave out the saffron kite carnival.'), ['saffron kite carnival']);
    assert.deepEqual(t('Let bygones be bygones with the saffron kite carnival.'), ['saffron kite carnival']);
    assert.deepEqual(t('Speak no more about the saffron kite carnival.'), ['saffron kite carnival']);
});

ok('L95: verb-particle up/away locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Seal up the marigold puppet matinee.'), ['marigold puppet matinee']);
    assert.deepEqual(t('Tuck the marigold puppet matinee away.'), ['marigold puppet matinee']);
    assert.deepEqual(t('Box the marigold puppet matinee up.'), ['marigold puppet matinee']);
});

ok('L96: record/eschew/ties/mum/whisper/unnamed/outside/dismiss locks, washout governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Eschew the pearl violin showcase.'), ['pearl violin showcase']);
    assert.deepEqual(t('Cut ties with the pearl violin showcase.'), ['pearl violin showcase']);
    assert.deepEqual(t('Dismiss the pearl violin showcase.'), ['pearl violin showcase']);
    const locks = [{ id: 'x', text: 'No more pearl violin showcase.' }];
    assert.equal(validateViolations([], { messageText: 'The pearl violin showcase was a washout.', lockedDetails: locks, state: null }).length, 0);
});

ok('L97: colon-infinitive/hint/outlaw/mum-on locks, drew-blanks governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Not to be discussed: the amber clocktower bazaar.'), ['amber clocktower bazaar']);
    assert.deepEqual(t('Outlaw the amber clocktower bazaar.'), ['amber clocktower bazaar']);
    const locks = [{ id: 'x', text: 'No more amber clocktower bazaar.' }];
    assert.equal(validateViolations([], { messageText: 'The amber clocktower bazaar drew blanks.', lockedDetails: locks, state: null }).length, 0);
});

ok('L98: consider-history locks, then-was-mentioned reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Consider the ivory banjo pageant history.'), ['ivory banjo pageant']);
    const locks = [{ id: 'x', text: 'No more ivory banjo pageant.' }];
    assert.ok(validateViolations([], { messageText: 'The ivory banjo pageant went unmentioned, then was mentioned.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L99: regard-as-over/deem/history-colon/shall-mention locks, crashed governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Regard the jade marimba festival as over.'), ['jade marimba festival']);
    assert.deepEqual(t('Nobody shall mention the jade marimba festival.'), ['jade marimba festival']);
    const locks = [{ id: 'x', text: 'No more jade marimba festival.' }];
    assert.equal(validateViolations([], { messageText: 'The jade marimba festival crashed and burned.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The jade marimba festival was banned, then allowed.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L100: is-buried/skirt/history locks, disaster governance, flop-hit reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('The magenta ukulele jamboree is buried.'), ['magenta ukulele jamboree']);
    assert.deepEqual(t('Skirt the magenta ukulele jamboree.'), ['magenta ukulele jamboree']);
    const locks = [{ id: 'x', text: 'No more magenta ukulele jamboree.' }];
    assert.equal(validateViolations([], { messageText: 'The magenta ukulele jamboree was a disaster.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The magenta ukulele jamboree was a flop, then a hit.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L101: entombed/zero-mention/oblivion locks, catastrophe governance, dormant-lively reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('The turquoise harmonica brunch is entombed.'), ['turquoise harmonica brunch']);
    assert.deepEqual(t('Zero mention of the turquoise harmonica brunch.'), ['turquoise harmonica brunch']);
    const locks = [{ id: 'x', text: 'No more turquoise harmonica brunch.' }];
    assert.equal(validateViolations([], { messageText: 'The turquoise harmonica brunch was a catastrophe.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The turquoise harmonica brunch went dormant, then lively.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L102: laid-to-rest/zero-talk/nix locks, shrugs governance, ignored-applauded reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('The crimson accordion regatta is laid to rest.'), ['crimson accordion regatta']);
    assert.deepEqual(t('Nix the crimson accordion regatta.'), ['crimson accordion regatta']);
    const locks = [{ id: 'x', text: 'No more crimson accordion regatta.' }];
    assert.equal(validateViolations([], { messageText: 'Shrugs greeted the crimson accordion regatta.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The crimson accordion regatta was ignored, then applauded.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L103: six-feet-under/verboten/destroy locks, shrugs-met governance, praised reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('The violet trombone picnic is six feet under.'), ['violet trombone picnic']);
    assert.deepEqual(t('Destroy the violet trombone picnic.'), ['violet trombone picnic']);
    const locks = [{ id: 'x', text: 'No more violet trombone picnic.' }];
    assert.equal(validateViolations([], { messageText: 'Shrugs met the violet trombone picnic.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The violet trombone picnic was ignored, then praised.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L104: tomb/curtains/save locks, groans governance, acclaimed reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Curtains for the scarlet bassoon derby.'), ['scarlet bassoon derby']);
    const locks = [{ id: 'x', text: 'No more scarlet bassoon derby.' }];
    assert.equal(validateViolations([], { messageText: 'Groans greeted the scarlet bassoon derby.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'The scarlet bassoon derby created no buzz.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The scarlet bassoon derby was ignored, then acclaimed.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L105: earth/barred locks, boos governance, extolled/week-without reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Barred: the copper zither carnival.'), ['copper zither carnival']);
    const locks = [{ id: 'x', text: 'No more copper zither carnival.' }];
    assert.equal(validateViolations([], { messageText: 'Boos greeted the copper zither carnival.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Not a week passed without the copper zither carnival.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L106: crypt/gossip/besides locks, sneers governance, honored reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Anything besides the amber walrus regatta.'), ['amber walrus regatta']);
    const locks = [{ id: 'x', text: 'No more amber walrus regatta.' }];
    assert.equal(validateViolations([], { messageText: 'Sneers greeted the amber walrus regatta.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The amber walrus regatta was ignored, then honored.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L107: vault/apart-from locks, titters governance, garlanded reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Everything apart from the opal clarinet bazaar.'), ['opal clarinet bazaar']);
    const locks = [{ id: 'x', text: 'No more opal clarinet bazaar.' }];
    assert.equal(validateViolations([], { messageText: 'Titters greeted the opal clarinet bazaar.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The opal clarinet bazaar was ignored, then garlanded.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L108: mausoleum/aside-from locks, chuckles governance, crowned reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Everything aside from the pewter oboe market.'), ['pewter oboe market']);
    const locks = [{ id: 'x', text: 'No more pewter oboe market.' }];
    assert.equal(validateViolations([], { messageText: 'Chuckles greeted the pewter oboe market.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The pewter oboe market was ignored, then crowned.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L109: sepulchre/other-than locks, cackles governance, idolised reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Everything other than the velvet saxophone fair.'), ['velvet saxophone fair']);
    const locks = [{ id: 'x', text: 'No more velvet saxophone fair.' }];
    assert.equal(validateViolations([], { messageText: 'Cackles greeted the velvet saxophone fair.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The velvet saxophone fair was ignored, then idolised.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L110: agreed-not-talk/end-of/thing locks, hardly-anyone governance, put-it-on reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We agreed not to talk about the marble garden parade.'), ['marble garden parade']);
    assert.deepEqual(t("We're not doing the marble garden parade thing anymore."), ['marble garden parade']);
    const locks = [{ id: 'x', text: 'No more marble garden parade.' }];
    assert.equal(validateViolations([], { messageText: 'Hardly anyone came to the marble garden parade.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The marble garden parade flopped, then became a hit.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L111: something-else/cancelling/no-thanks locks, few-people governance, roaring-back reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("Let's talk about something else, not the cobalt lighthouse picnic."), ['cobalt lighthouse picnic']);
    assert.deepEqual(t('We are cancelling the cobalt lighthouse picnic.'), ['cobalt lighthouse picnic']);
    const locks = [{ id: 'x', text: 'No more cobalt lighthouse picnic.' }];
    assert.equal(validateViolations([], { messageText: 'Few people came to the cobalt lighthouse picnic.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The cobalt lighthouse picnic faded, then came roaring back.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L112: nobody-talk/not-having/end locks, little-interest governance, flopped-hit reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Nobody talk about the copper lantern parade.'), ['copper lantern parade']);
    assert.deepEqual(t('End the copper lantern parade.'), ['copper lantern parade']);
    const locks = [{ id: 'x', text: 'No more copper lantern parade.' }];
    assert.equal(validateViolations([], { messageText: 'The copper lantern parade attracted little interest.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The copper lantern parade flopped last year but was a hit this year.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L113: do-not-want-hear/decided-cancel/just-forget locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('I do not want to hear about the harbour kite festival.'), ['harbour kite festival']);
    assert.deepEqual(t('Just forget about the harbour kite festival.'), ['harbour kite festival']);
});

ok('L114: past-cancelled/decision/lead-in locks, not-many governance, wasnt-cancelled reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We cancelled the willow market concert.'), ['willow market concert']);
    assert.deepEqual(t('Honestly, no willow market concert.'), ['willow market concert']);
    const locks = [{ id: 'x', text: 'No more willow market concert.' }];
    assert.equal(validateViolations([], { messageText: 'Not many people came to the willow market concert.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: "The willow market concert wasn't cancelled after all.", lockedDetails: locks, state: null }).length >= 1);
});

ok('L115: have-cancelled/decision/frankly locks, handful governance, put-on reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We have cancelled the maple street bake sale.'), ['maple street bake sale']);
    assert.deepEqual(t('Frankly, no maple street bake sale.'), ['maple street bake sale']);
    const locks = [{ id: 'x', text: 'No more maple street bake sale.' }];
    assert.equal(validateViolations([], { messageText: 'Only a handful of people came to the maple street bake sale.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The maple street bake sale was cancelled, then put on anyway.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L116: have-called-off/going-forward locks, barely-anyone governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We have called off the cedar porch book fair.'), ['cedar porch book fair']);
    assert.deepEqual(t('Going forward, no cedar porch book fair.'), ['cedar porch book fair']);
    const locks = [{ id: 'x', text: 'No more cedar porch book fair.' }];
    assert.equal(validateViolations([], { messageText: 'Barely anyone came to the cedar porch book fair.', lockedDetails: locks, state: null }).length, 0);
});

ok('L117: dropped/forget/was-cancelled locks, scarcely governance, huge-success reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We dropped the silver birch bakeoff.'), ['silver birch bakeoff']);
    assert.deepEqual(t('The silver birch bakeoff was cancelled.'), ['silver birch bakeoff']);
    const locks = [{ id: 'x', text: 'No more silver birch bakeoff.' }];
    assert.equal(validateViolations([], { messageText: 'Scarcely anyone came to the silver birch bakeoff.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The silver birch bakeoff was a huge success.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L118: they-scrapped/going-to-cancel/something-else locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('They scrapped the juniper hill farmers market.'), ['juniper hill farmers market']);
    assert.deepEqual(t("We're going to cancel the juniper hill farmers market."), ['juniper hill farmers market']);
});

ok('L119: are-calling-off/intend-cancel locks, barely-soul governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We are calling the amber orchard picnic off.'), ['amber orchard picnic']);
    assert.deepEqual(t('We intend to cancel the amber orchard picnic.'), ['amber orchard picnic']);
    const locks = [{ id: 'x', text: 'No more amber orchard picnic.' }];
    assert.equal(validateViolations([], { messageText: 'Barely a soul came to the amber orchard picnic.', lockedDetails: locks, state: null }).length, 0);
});

ok('L120: subject-variant cancelled/scrapping/decision locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('I called off the copper willow street fair.'), ['copper willow street fair']);
    assert.deepEqual(t("They're scrapping the copper willow street fair."), ['copper willow street fair']);
    assert.deepEqual(t('Everyone should forget the copper willow street fair.'), ['copper willow street fair']);
});

ok('L121: you-have/progressive/decision locks, couple-people governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('You have cancelled the marigold dockside puppet show.'), ['marigold dockside puppet show']);
    assert.deepEqual(t("You're scrapping the marigold dockside puppet show."), ['marigold dockside puppet show']);
    const locks = [{ id: 'x', text: 'No more marigold dockside puppet show.' }];
    assert.equal(validateViolations([], { messageText: 'A couple of people came to the marigold dockside puppet show.', lockedDetails: locks, state: null }).length, 0);
});

ok('L122: axed-forgotten/decision locks, sales-terrible governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('You have axed the tulip lane night market.'), ['tulip lane night market']);
    assert.deepEqual(t("It's settled: no tulip lane night market."), ['tulip lane night market']);
    const locks = [{ id: 'x', text: 'No more tulip lane night market.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were terrible for the tulip lane night market.', lockedDetails: locks, state: null }).length, 0);
});

ok('L123: forgot/done-with locks, sales-poor governance, attendance-huge reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('You forgot the bramblewood harvest parade.'), ['bramblewood harvest parade']);
    assert.deepEqual(t("You're done with the bramblewood harvest parade."), ['bramblewood harvest parade']);
    const locks = [{ id: 'x', text: 'No more bramblewood harvest parade.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were poor for the bramblewood harvest parade.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Attendance at the bramblewood harvest parade was huge.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L124: contraction locks, sales-low governance, attendance-excellent reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("We've forgotten the willow creek pottery workshop."), ['willow creek pottery workshop']);
    assert.deepEqual(t("We'll cancel the willow creek pottery workshop."), ['willow creek pottery workshop']);
    const locks = [{ id: 'x', text: 'No more willow creek pottery workshop.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were low for the willow creek pottery workshop.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Attendance at the willow creek pottery workshop was excellent.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L125: she-ll-drop locks, sales-dreadful governance, big-success reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("She'll drop the pinecrest robotics showcase."), ['pinecrest robotics showcase']);
    assert.deepEqual(t("They've cancelled the pinecrest robotics showcase."), ['pinecrest robotics showcase']);
    const locks = [{ id: 'x', text: 'No more pinecrest robotics showcase.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were dreadful for the pinecrest robotics showcase.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The pinecrest robotics showcase was a big success.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L126: perfect-contraction locks, sales-weak governance, attendance-enormous reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("We've dropped the harborview kite festival."), ['harborview kite festival']);
    assert.deepEqual(t("He'll drop the harborview kite festival."), ['harborview kite festival']);
    const locks = [{ id: 'x', text: 'No more harborview kite festival.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were weak for the harborview kite festival.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Attendance at the harborview kite festival was enormous.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L127: decided-contraction locks, sales-abysmal governance, attendance-phenomenal reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("We've decided to drop the cedar lane book swap."), ['cedar lane book swap']);
    assert.deepEqual(t("It's best to cancel the cedar lane book swap."), ['cedar lane book swap']);
    const locks = [{ id: 'x', text: 'No more cedar lane book swap.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were abysmal for the cedar lane book swap.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Attendance at the cedar lane book swap was phenomenal.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L128: just-cancel/want locks, storytelling term, sales-pitiful governance, attendance-stellar reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Just cancel the amberfield lantern walk.'), ['amberfield lantern walk']);
    assert.deepEqual(t('No more juniper falls storytelling night.'), ['juniper falls storytelling night']);
    const locks = [{ id: 'x', text: 'No more amberfield lantern walk.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were pitiful for the amberfield lantern walk.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Attendance at the amberfield lantern walk was stellar.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L129: want-drop/please-cancel locks, did-awfully governance, record-breaking reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('I want to drop the marigold lane orchard tour.'), ['marigold lane orchard tour']);
    assert.deepEqual(t('Please cancel the marigold lane orchard tour.'), ['marigold lane orchard tour']);
    const locks = [{ id: 'x', text: 'No more marigold lane orchard tour.' }];
    assert.equal(validateViolations([], { messageText: 'The marigold lane orchard tour did awfully.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Attendance at the marigold lane orchard tour was record-breaking.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L130: look-drop/want-cancel locks, record-low governance, record-high reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Look, drop the cobalt meadow puppet parade.'), ['cobalt meadow puppet parade']);
    assert.deepEqual(t('I want to cancel the cobalt meadow puppet parade.'), ['cobalt meadow puppet parade']);
    const locks = [{ id: 'x', text: 'No more cobalt meadow puppet parade.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were a record low for the cobalt meadow puppet parade.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Attendance at the cobalt meadow puppet parade was a record high.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L131: look-forget/shall-call-off locks, sales-shocking governance, record-attendance reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Look, forget the saffron meadow lantern parade.'), ['saffron meadow lantern parade']);
    assert.deepEqual(t('We shall call off the saffron meadow lantern parade.'), ['saffron meadow lantern parade']);
    const locks = [{ id: 'x', text: 'No more saffron meadow lantern parade.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were shocking for the saffron meadow lantern parade.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The saffron meadow lantern parade had record attendance.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L132: everyone-cancel locks, sales-horrible governance, broke-records reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Everyone should cancel the willowbrook farmers market.'), ['willowbrook farmers market']);
    assert.deepEqual(t('That topic is done: the willowbrook farmers market.'), ['willowbrook farmers market']);
    const locks = [{ id: 'x', text: 'No more willowbrook farmers market.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were horrible for the willowbrook farmers market.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Attendance at the willowbrook farmers market broke records.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L133: everybody-cancel locks, sales-grim governance, shattered-records reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Everybody should cancel the harborview jazz picnic.'), ['harborview jazz picnic']);
    assert.deepEqual(t('The harborview jazz picnic is done for good.'), ['harborview jazz picnic']);
    const locks = [{ id: 'x', text: 'No more harborview jazz picnic.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were grim for the harborview jazz picnic.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'The harborview jazz picnic performed horribly.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Attendance at the harborview jazz picnic shattered records.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L134: everybody-call-off locks, sales-bleak governance, broke-every-record reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Everybody should call off the quartz meadow puppet gala.'), ['quartz meadow puppet gala']);
    assert.deepEqual(t('Could we cancel the quartz meadow puppet gala?'), ['quartz meadow puppet gala']);
    const locks = [{ id: 'x', text: 'No more quartz meadow puppet gala.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were bleak for the quartz meadow puppet gala.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Attendance at the quartz meadow puppet gala broke every record.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L135: everybody-must locks, turnout-weak governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Everybody must call off the birchwood lantern festival.'), ['birchwood lantern festival']);
    assert.deepEqual(t("Let's not have the birchwood lantern festival."), ['birchwood lantern festival']);
    const locks = [{ id: 'x', text: 'No more birchwood lantern festival.' }];
    assert.equal(validateViolations([], { messageText: 'Turnout was weak for the birchwood lantern festival.', lockedDetails: locks, state: null }).length, 0);
});

ok('L136: everybody-has-to/pronoun-for-good locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Everybody has to call off the copper willow kite fair.'), ['copper willow kite fair']);
    assert.deepEqual(t('Shut it down for good, the copper willow kite fair.'), ['copper willow kite fair']);
});

ok('L137: everybody-has-to-drop/decided-forget locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Everybody has to drop the maplewood harvest gala.'), ['maplewood harvest gala']);
    assert.deepEqual(t('We decided to forget the maplewood harvest gala.'), ['maplewood harvest gala']);
});

ok('L138: has-to-forget/close locks, attendance-weak governance, largest-crowd reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Everybody has to forget the saffron willow puppet brunch.'), ['saffron willow puppet brunch']);
    assert.deepEqual(t('Close the saffron willow puppet brunch.'), ['saffron willow puppet brunch']);
    const locks = [{ id: 'x', text: 'No more saffron willow puppet brunch.' }];
    assert.equal(validateViolations([], { messageText: 'Attendance was weak at the saffron willow puppet brunch.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The saffron willow puppet brunch had the largest crowd ever.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L139: have-to-drop locks, sales-feeble/went-grimly governance, shattered-every-record reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('All of us have to drop the violet harbor book brunch.'), ['violet harbor book brunch']);
    const locks = [{ id: 'x', text: 'No more violet harbor book brunch.' }];
    assert.equal(validateViolations([], { messageText: 'Sales were feeble for the violet harbor book brunch.', lockedDetails: locks, state: null }).length, 0);
    assert.equal(validateViolations([], { messageText: 'The violet harbor book brunch went grimly.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Attendance at the violet harbor book brunch shattered every record.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L140: has-to-call-off/topic-finished locks', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Everyone has to call off the amber creek book fair.'), ['amber creek book fair']);
    assert.deepEqual(t('That topic is over, the amber creek book fair.'), ['amber creek book fair']);
});

ok('L141: done-ok/planning-on locks, turnout-thin governance, highest-attendance reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("They're planning on dropping the willowbrook cider press tour."), ['willowbrook cider press tour']);
    const locks = [{ id: 'x', text: 'No more willowbrook cider press tour.' }];
    assert.equal(validateViolations([], { messageText: 'Turnout was thin for the willowbrook cider press tour.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The willowbrook cider press tour had the highest attendance ever.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L142: done-no-arguments/planning-canceling locks, turnout-paltry governance, greatest-crowd reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("She is planning on canceling the tulip grove chess picnic."), ['tulip grove chess picnic']);
    const locks = [{ id: 'x', text: 'No more tulip grove chess picnic.' }];
    assert.equal(validateViolations([], { messageText: 'Turnout was paltry for the tulip grove chess picnic.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'The tulip grove chess picnic had the greatest crowd ever.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L143: should-we-cancel locks, attendance-lousy governance, record-attendance reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Should we cancel the cedar lane pottery sale?'), ['cedar lane pottery sale']);
    const locks = [{ id: 'x', text: 'No more cedar lane pottery sale.' }];
    assert.equal(validateViolations([], { messageText: 'Attendance was lousy at the cedar lane pottery sale.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Record attendance at the cedar lane pottery sale.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L144: should-we-drop locks, interest-low governance, huge-attendance reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Should we drop the harbor lantern bake sale?'), ['harbor lantern bake sale']);
    const locks = [{ id: 'x', text: 'No more harbor lantern bake sale.' }];
    assert.equal(validateViolations([], { messageText: 'Interest was low in the harbor lantern bake sale.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Huge attendance at the harbor lantern bake sale.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L145: should-we-forget locks, interest-weak governance, enormous-attendance reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Should we forget the juniper street craft market?'), ['juniper street craft market']);
    const locks = [{ id: 'x', text: 'No more juniper street craft market.' }];
    assert.equal(validateViolations([], { messageText: 'Interest was weak in the juniper street craft market.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Enormous attendance at the juniper street craft market.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L146: should-we-scrap locks, interest-slight governance, strong-attendance reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Should we scrap the sycamore hill kite festival?'), ['sycamore hill kite festival']);
    const locks = [{ id: 'x', text: 'No more sycamore hill kite festival.' }];
    assert.equal(validateViolations([], { messageText: 'Interest was slight in the sycamore hill kite festival.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Strong attendance at the sycamore hill kite festival.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L147: can-we-scrap locks, interest-faint governance, solid-attendance reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Can we scrap the marigold pier night market?'), ['marigold pier night market']);
    const locks = [{ id: 'x', text: 'No more marigold pier night market.' }];
    assert.equal(validateViolations([], { messageText: 'Interest was faint in the marigold pier night market.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Solid attendance at the marigold pier night market.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L148: youre-canceling locks, interest-zero governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("You're canceling the cobalt meadow lantern parade."), ['cobalt meadow lantern parade']);
    const locks = [{ id: 'x', text: 'No more cobalt meadow lantern parade.' }];
    assert.equal(validateViolations([], { messageText: 'Interest was zero in the cobalt meadow lantern parade.', lockedDetails: locks, state: null }).length, 0);
});

ok('L149: buried-for-good locks, tickets-didnt-move governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('We buried the maplewood lantern craft fair for good.'), ['maplewood lantern craft fair']);
    const locks = [{ id: 'x', text: 'No more maplewood lantern craft fair.' }];
    assert.equal(validateViolations([], { messageText: "Tickets didn't move for the maplewood lantern craft fair.", lockedDetails: locks, state: null }).length, 0);
});

ok('L150: buried-for-good locks, bake-off term, tickets-shift governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('No more willow creek bake off.'), ['willow creek bake off']);
    const locks = [{ id: 'x', text: 'No more willow creek bake off.' }];
    assert.equal(validateViolations([], { messageText: 'The willow creek bake off was cancelled.', lockedDetails: locks, state: null }).length, 0);
});

ok('L151: another-topic locks, tickets-budge governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Another topic, no tangerine harbor book swap.'), ['tangerine harbor book swap']);
    const locks = [{ id: 'x', text: 'No more tangerine harbor book swap.' }];
    assert.equal(validateViolations([], { messageText: "Tickets didn't budge for the tangerine harbor book swap.", lockedDetails: locks, state: null }).length, 0);
});

ok('L152: other-topic locks, tickets-stir governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Other topic, no copper finch garden concert.'), ['copper finch garden concert']);
    const locks = [{ id: 'x', text: 'No more copper finch garden concert.' }];
    assert.equal(validateViolations([], { messageText: "Tickets didn't stir for the copper finch garden concert.", lockedDetails: locks, state: null }).length, 0);
});

ok('L153: fresh-topic locks, tickets-twitch governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Fresh topic, no velvet orchard puppet show.'), ['velvet orchard puppet show']);
    const locks = [{ id: 'x', text: 'No more velvet orchard puppet show.' }];
    assert.equal(validateViolations([], { messageText: "Tickets didn't twitch for the velvet orchard puppet show.", lockedDetails: locks, state: null }).length, 0);
});

ok('L154: fresh-topic-colon locks, tickets-flutter governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Fresh topic: no amber willow kite parade.'), ['amber willow kite parade']);
    const locks = [{ id: 'x', text: 'No more amber willow kite parade.' }];
    assert.equal(validateViolations([], { messageText: "Tickets didn't flutter for the amber willow kite parade.", lockedDetails: locks, state: null }).length, 0);
});

ok('L155: fresh-conversation locks, tickets-fluttered governance, nobody-packed reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Fresh conversation: no sapphire meadow puppet picnic.'), ['sapphire meadow puppet picnic']);
    const locks = [{ id: 'x', text: 'No more sapphire meadow puppet picnic.' }];
    assert.equal(validateViolations([], { messageText: 'Tickets scarcely fluttered for the sapphire meadow puppet picnic.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Nobody came to the sapphire meadow puppet picnic, but it was packed.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L156: new-conversation locks, fifty-people governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('New conversation: no crimson harbor puppet festival.'), ['crimson harbor puppet festival']);
    const locks = [{ id: 'x', text: 'No more crimson harbor puppet festival.' }];
    assert.equal(validateViolations([], { messageText: 'Fifty people attended the crimson harbor puppet festival.', lockedDetails: locks, state: null }).length, 0);
});

ok('L157: new-thread locks, seventy-people governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('New thread: no lavender pier puppet gala.'), ['lavender pier puppet gala']);
    const locks = [{ id: 'x', text: 'No more lavender pier puppet gala.' }];
    assert.equal(validateViolations([], { messageText: 'Seventy people attended the lavender pier puppet gala.', lockedDetails: locks, state: null }).length, 0);
});

ok('L158: fresh-direction locks, ninety-people governance, junk suppression', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Fresh direction: no maple creek lantern market.'), ['maple creek lantern market']);
    assert.deepEqual(t('Drop the subject, no maple creek lantern market.'), ['maple creek lantern market']);
    const locks = [{ id: 'x', text: 'No more maple creek lantern market.' }];
    assert.equal(validateViolations([], { messageText: 'Ninety people attended the maple creek lantern market.', lockedDetails: locks, state: null }).length, 0);
});

ok('L159: switching-topic locks, attendance-weak governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Switching topic, no cobalt orchard puppet recital.'), ['cobalt orchard puppet recital']);
    const locks = [{ id: 'x', text: 'No more cobalt orchard puppet recital.' }];
    assert.equal(validateViolations([], { messageText: 'Attendance was weak for the cobalt orchard puppet recital.', lockedDetails: locks, state: null }).length, 0);
});

ok('L160: that-subject-done locks, weak-attendance governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('That subject is done, no amber willow puppet brunch.'), ['amber willow puppet brunch']);
    const locks = [{ id: 'x', text: 'No more amber willow puppet brunch.' }];
    assert.equal(validateViolations([], { messageText: 'Weak attendance for the amber willow puppet brunch.', lockedDetails: locks, state: null }).length, 0);
});

ok('L161: topic-finished locks, poor-attendance governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('That topic is finished, no willowbrook harbor kite supper.'), ['willowbrook harbor kite supper']);
    const locks = [{ id: 'x', text: 'No more willowbrook harbor kite supper.' }];
    assert.equal(validateViolations([], { messageText: 'Poor attendance for the willowbrook harbor kite supper.', lockedDetails: locks, state: null }).length, 0);
});

ok('L162: matter-done locks, attendance-sparse governance, hundreds reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('That matter is done, no copper meadow lantern recital.'), ['copper meadow lantern recital']);
    const locks = [{ id: 'x', text: 'No more copper meadow lantern recital.' }];
    assert.equal(validateViolations([], { messageText: 'Attendance was sparse for the copper meadow lantern recital.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Hundreds of people attended the copper meadow lantern recital.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L163: issue-done locks, attendance-scant governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('That issue is done, no juniper harbor puppet picnic.'), ['juniper harbor puppet picnic']);
    const locks = [{ id: 'x', text: 'No more juniper harbor puppet picnic.' }];
    assert.equal(validateViolations([], { messageText: 'Attendance was scant for the juniper harbor puppet picnic.', lockedDetails: locks, state: null }).length, 0);
});

ok('L164: move-on-colon locks, attendance-dismal governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t("Let's move on: no saffron harbor puppet tea."), ['saffron harbor puppet tea']);
    const locks = [{ id: 'x', text: 'No more saffron harbor puppet tea.' }];
    assert.equal(validateViolations([], { messageText: 'Attendance was dismal for the saffron harbor puppet tea.', lockedDetails: locks, state: null }).length, 0);
});

ok('L165: change-subject-colon locks, attendance-slim governance, thousands-watched reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Change the subject: no tangerine meadow lantern recital.'), ['tangerine meadow lantern recital']);
    const locks = [{ id: 'x', text: 'No more tangerine meadow lantern recital.' }];
    assert.equal(validateViolations([], { messageText: 'Attendance was slim for the tangerine meadow lantern recital.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Only twenty people came to the tangerine meadow lantern recital, but thousands watched online.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L166: change-topic-colon locks, attendance-tiny governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Change the topic: no emerald harbor kite brunch.'), ['emerald harbor kite brunch']);
    const locks = [{ id: 'x', text: 'No more emerald harbor kite brunch.' }];
    assert.equal(validateViolations([], { messageText: 'Attendance was tiny for the emerald harbor kite brunch.', lockedDetails: locks, state: null }).length, 0);
});

ok('L167: change-topic-comma locks, millions-streamed reversal', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Change the topic, no violet meadow puppet supper.'), ['violet meadow puppet supper']);
    const locks = [{ id: 'x', text: 'No more violet meadow puppet supper.' }];
    assert.ok(validateViolations([], { messageText: 'Only twenty people came to the violet meadow puppet supper, but millions streamed it.', lockedDetails: locks, state: null }).length >= 1);
});

ok('L168: switching-the-topic locks, attendance-feeble governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Switching the topic, no cobalt willow puppet market.'), ['cobalt willow puppet market']);
    const locks = [{ id: 'x', text: 'No more cobalt willow puppet market.' }];
    assert.equal(validateViolations([], { messageText: 'Attendance was feeble for the cobalt willow puppet market.', lockedDetails: locks, state: null }).length, 0);
});

ok('L169: shut-it-for-good locks, interest-low governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('Shut it for good: no marigold harbor puppet picnic.'), ['marigold harbor puppet picnic']);
    const locks = [{ id: 'x', text: 'No more marigold harbor puppet picnic.' }];
    assert.equal(validateViolations([], { messageText: 'Interest was low for the marigold harbor puppet picnic.', lockedDetails: locks, state: null }).length, 0);
});

ok('L170: so-then lead-in locks, excitement-fizzled governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('So then, no juniper lane puppet show.'), ['juniper lane puppet show']);
    const locks = [{ id: 'x', text: 'No more juniper lane puppet show.' }];
    assert.equal(validateViolations([], { messageText: 'Excitement fizzled for the juniper lane puppet show.', lockedDetails: locks, state: null }).length, 0);
});

ok('L171: in-short lead-in locks, applause-fizzled governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('In short, no amberfield kite workshop.'), ['amberfield kite workshop']);
    const locks = [{ id: 'x', text: 'No more amberfield kite workshop.' }];
    assert.equal(validateViolations([], { messageText: 'Applause fizzled for the amberfield kite workshop.', lockedDetails: locks, state: null }).length, 0);
});

ok('L172: in-brief lead-in locks, applause-cooled governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.deepEqual(t('In brief, no harborlight puppet jamboree.'), ['harborlight puppet jamboree']);
    const locks = [{ id: 'x', text: 'No more harborlight puppet jamboree.' }];
    assert.equal(validateViolations([], { messageText: 'Applause cooled for the harborlight puppet jamboree.', lockedDetails: locks, state: null }).length, 0);
});

ok('L173: generic lead-in locks, excitement-ebbed governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('In a nutshell, no willowmere puppet parade.').includes('willowmere puppet parade'));
    const locks = [{ id: 'x', text: 'No more willowmere puppet parade.' }];
    assert.equal(validateViolations([], { messageText: 'Excitement ebbed for the willowmere puppet parade.', lockedDetails: locks, state: null }).length, 0);
});

ok('L174: modal-skip locks, excitement-waned governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('You should skip the bramblewood kite puppet social.').includes('bramblewood kite puppet social'));
    const locks = [{ id: 'x', text: 'No more bramblewood kite puppet social.' }];
    assert.equal(validateViolations([], { messageText: 'Excitement waned for the bramblewood kite puppet social.', lockedDetails: locks, state: null }).length, 0);
});

ok('L175: modal-exclude locks, conversation-cooled governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('We should exclude the saffron meadow puppet jamboree.').includes('saffron meadow puppet jamboree'));
    const locks = [{ id: 'x', text: 'No more saffron meadow puppet jamboree.' }];
    assert.equal(validateViolations([], { messageText: 'Conversation cooled about the saffron meadow puppet jamboree.', lockedDetails: locks, state: null }).length, 0);
});

ok('L176: withdraw locks, turnout-dropped governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('We should withdraw the cobalt orchard lantern fair.').includes('cobalt orchard lantern fair'));
    const locks = [{ id: 'x', text: 'No more cobalt orchard lantern fair.' }];
    assert.equal(validateViolations([], { messageText: 'Turnout dropped for the cobalt orchard lantern fair.', lockedDetails: locks, state: null }).length, 0);
    assert.ok(validateViolations([], { messageText: 'Strong turnout for the cobalt orchard lantern fair.', lockedDetails: locks, state: null }).length > 0);
});

ok('L177: scuttle locks, interest-slumped governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('We should scuttle the velvet comet baking contest.').includes('velvet comet baking contest'));
    const locks = [{ id: 'x', text: 'No more velvet comet baking contest.' }];
    assert.equal(validateViolations([], { messageText: 'Interest slumped for the velvet comet baking contest.', lockedDetails: locks, state: null }).length, 0);
});

ok('L178: leave-behind locks, interest-softened governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('We should leave behind the copper willow dance recital.').includes('copper willow dance recital'));
    const locks = [{ id: 'x', text: 'No more copper willow dance recital.' }];
    assert.equal(validateViolations([], { messageText: 'Interest softened for the copper willow dance recital.', lockedDetails: locks, state: null }).length, 0);
});

ok('L179: put-to-bed locks, anticipation-fizzled governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('We should put to bed the marigold harbor puppet picnic.').includes('marigold harbor puppet picnic'));
    const locks = [{ id: 'x', text: 'No more marigold harbor puppet picnic.' }];
    assert.equal(validateViolations([], { messageText: 'Anticipation fizzled for the marigold harbor puppet picnic.', lockedDetails: locks, state: null }).length, 0);
});

ok('L180: turn-backs locks, fervour-fizzled governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('We should turn our backs on the tangerine lighthouse puppet regatta.').includes('tangerine lighthouse puppet regatta'));
    const locks = [{ id: 'x', text: 'No more tangerine lighthouse puppet regatta.' }];
    assert.equal(validateViolations([], { messageText: 'Fervour fizzled for the tangerine lighthouse puppet regatta.', lockedDetails: locks, state: null }).length, 0);
});

ok('L181: kibosh locks, interest-petered-away governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('We should put the kibosh on the quilted otter parade.').includes('quilted otter parade'));
    const locks = [{ id: 'x', text: 'No more quilted otter parade.' }];
    assert.equal(validateViolations([], { messageText: 'Interest petered away for the quilted otter parade.', lockedDetails: locks, state: null }).length, 0);
});

ok('L182: brakes locks, interest-melted-into-nothing governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('We should put the brakes on the silver birch puppet fete.').includes('silver birch puppet fete'));
    const locks = [{ id: 'x', text: 'No more silver birch puppet fete.' }];
    assert.equal(validateViolations([], { messageText: 'Interest melted into nothing for the silver birch puppet fete.', lockedDetails: locks, state: null }).length, 0);
});

ok('L183: gate locks, interest-wilted governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('We should shut the gate on the cobalt meadow puppet bazaar.').includes('cobalt meadow puppet bazaar'));
    const locks = [{ id: 'x', text: 'No more cobalt meadow puppet bazaar.' }];
    assert.equal(validateViolations([], { messageText: 'Interest wilted for the cobalt meadow puppet bazaar.', lockedDetails: locks, state: null }).length, 0);
});

ok('L184: close-ranks locks, thrill-fizzled governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('We should close ranks against the amber willow puppet market.').includes('amber willow puppet market'));
    const locks = [{ id: 'x', text: 'No more amber willow puppet market.' }];
    assert.equal(validateViolations([], { messageText: 'Thrill fizzled for the amber willow puppet market.', lockedDetails: locks, state: null }).length, 0);
});

ok('L185: lock-door locks, wonder-fizzled governance', () => {
    const lockedForbiddenTerms = need('lockedForbiddenTerms');
    const validateViolations = need('validateViolations');
    const t = text => lockedForbiddenTerms([{ id: 'a', text }]).map(x => x.term);
    assert.ok(t('We should lock the door on the scarlet maple puppet carnival.').includes('scarlet maple puppet carnival'));
    const locks = [{ id: 'x', text: 'No more scarlet maple puppet carnival.' }];
    assert.equal(validateViolations([], { messageText: 'Wonder fizzled for the scarlet maple puppet carnival.', lockedDetails: locks, state: null }).length, 0);
});

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
