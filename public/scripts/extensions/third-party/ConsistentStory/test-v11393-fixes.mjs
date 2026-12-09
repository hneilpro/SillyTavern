// v1.13.93 tests — LLM accuracy best practices (deep-research report).
// Synthetic fixtures only; no real-chat text.
import {
    verifyLedgerAgainstText, emptyState, applyDelta, validateViolations,
    validateOp, verifyInvariants, verifierErrorsText, majorityVoteOps,
    panelSceneView,
} from './story-core.js';

let passed = 0;
let failed = 0;
function t(name, cond, detail = '') {
    if (cond) { passed++; }
    else { failed++; console.log(`FAIL ${name} ${detail}`); }
}

// --- Grounding (report §3a): a NEW value must appear in the message
// or be inferred from prior state. Un-grounded additions are dropped.
{
    // give_item for an item in neither the ledger nor the text is rejected.
    const state = emptyState();
    const err = validateOp(
        { op: 'give_item', item: 'silver compass', holder: 'Mara', evidence: 'walked into the room' },
        state, 'Mara walked into the room and looked around.');
    t('G1 give_item for an ungrounded new item is rejected', typeof err === 'string' && /not grounded/.test(err), String(err));
}
{
    // give_item for an item the message names is accepted.
    const state = emptyState();
    const err = validateOp(
        { op: 'give_item', item: 'silver compass', holder: 'Mara', evidence: 'picked up the silver compass' },
        state, 'Mara picked up the silver compass from the table.');
    t('G2 give_item for a named item is accepted', err === null, String(err));
}
{
    // give_item for an item already in the ledger is accepted even
    // when this message does not name it (prior state).
    const state = emptyState();
    state.items['silver-compass'] = { name: 'silver compass', holder: null, location: 'on the table', status: 'dropped', lastMentioned: 2 };
    const err = validateOp(
        { op: 'give_item', item: 'silver compass', holder: 'Mara', evidence: 'took it' },
        state, 'Mara took it and slipped it into her pocket.');
    t('G3 give_item for a ledger item is accepted (prior state)', err === null, String(err));
}
{
    // drop_item for an item in neither the ledger, an outfit, nor
    // the text is rejected — a removed item must have been present.
    const state = emptyState();
    const err = validateOp(
        { op: 'drop_item', item: 'iron key', location: 'on the floor', evidence: 'walked away' },
        state, 'Mara walked away down the corridor.');
    t('G4 drop_item for an absent item is rejected', typeof err === 'string' && /not in the ledger/.test(err), String(err));
}
{
    // drop_item for an item in the ledger is accepted even when the
    // message refers to it by pronoun ("it").
    const state = emptyState();
    state.items['iron-key'] = { name: 'iron key', holder: 'Mara', location: null, status: 'held', lastMentioned: 2 };
    state.characters['Mara'] = { location: 'in the hall', condition: '', holding: ['iron-key'], outfit: [] };
    const err = validateOp(
        { op: 'drop_item', item: 'iron key', location: 'on the floor', evidence: 'set it down' },
        state, 'Mara set it down on the floor and kept walking.');
    t('G5 drop_item for a ledger item is accepted', err === null, String(err));
}
{
    // drop_item for a worn garment is accepted (it is present as worn).
    const state = emptyState();
    state.characters['Mara'] = { location: 'in the hall', condition: '', holding: [], outfit: [{ name: 'wool scarf', states: ['worn'] }] };
    const err = validateOp(
        { op: 'drop_item', item: 'wool scarf', location: 'on the floor', evidence: 'let the scarf fall' },
        state, 'Mara let the scarf fall to the floor.');
    t('G6 drop_item for a worn garment is accepted', err === null, String(err));
}

// --- Invariants (report §3a.4): one holder per item ---
{
    // A state where two characters hold the same item is repaired:
    // the ledger's recorded holder wins, the other loses it.
    const state = emptyState();
    state.items['brass-key'] = { name: 'brass key', holder: 'Mara', location: null, status: 'held', lastMentioned: 3 };
    state.characters['Mara'] = { location: 'in the hall', condition: '', holding: ['brass-key'], outfit: [] };
    state.characters['Tom'] = { location: 'in the hall', condition: '', holding: ['brass-key'], outfit: [] };
    const ops = verifyInvariants(state, 4, 'Mara took the brass key from the hook.');
    t('I1 duplicate holding yields one repair op', ops.length === 1 && ops[0].op === 'give_item' && ops[0].holder === 'Mara', JSON.stringify(ops));
    const { state: out } = applyDelta(state, ops, 'Mara took the brass key from the hook.', 4);
    t('I2 repair leaves the key with Mara only', JSON.stringify(out.characters['Mara'].holding) === JSON.stringify(['brass-key']) && out.characters['Tom'].holding.length === 0, JSON.stringify(out.characters));
    t('I3 no duplicate means no repair', verifyInvariants(emptyState(), 0, '').length === 0);
}

// --- Critic ternary verdict (report §4b) ---
{
    // A violation the critic itself marked NO-MENTION is dropped.
    const out = validateViolations([
        { kind: 'locked', detail: 'She rests on the couch.', conflictsWith: 'The show is done it is time to pack up and leave.', verdict: 'NO-MENTION' },
    ], { messageText: 'She rests on the couch, catching her breath.', lockedDetails: [{ text: 'The show is done it is time to pack up and leave.' }], state: emptyState() });
    t('C1 NO-MENTION verdict is dropped', out.length === 0, JSON.stringify(out));
}
{
    // A violation the critic marked SUPPORT is dropped.
    const out = validateViolations([
        { kind: 'state', detail: 'She rests on the couch.', conflictsWith: 'Mara is on the couch', verdict: 'SUPPORT' },
    ], { messageText: 'She rests on the couch, catching her breath.', lockedDetails: [], state: emptyState() });
    t('C2 SUPPORT verdict is dropped', out.length === 0, JSON.stringify(out));
}
{
    // A CONTRADICT verdict still passes validation when the quote
    // and the contradicted text check out.
    const state = emptyState();
    state.characters['Mara'] = { location: 'on the couch', condition: '', holding: [], outfit: [] };
    const out = validateViolations([
        { kind: 'state', detail: 'She is standing by the door', conflictsWith: 'Mara is on the couch', verdict: 'CONTRADICT' },
    ], { messageText: 'She is standing by the door, ready to leave.', lockedDetails: [], state });
    t('C3 CONTRADICT verdict passes validation', out.length === 1 && out[0].kind === 'state', JSON.stringify(out));
}

// --- Verifier-driven re-prompt text (report §2c) ---
{
    const text = verifierErrorsText([
        { op: 'give_item', error: 'give_item names an item not grounded in the message: "silver compass"' },
        { op: 'drop_item', error: 'drop_item names an item not in the ledger, not worn, and not grounded in the message: "iron key"' },
    ]);
    t('R1 verifier errors format into a re-prompt line', text.includes('silver compass') && text.includes('iron key') && text.includes('verifier rejected'), text);
    t('R2 no rejections means no re-prompt text', verifierErrorsText([]) === '' && verifierErrorsText(null) === '');
}

// ---- P: departed character with stale holding does not render ----
{
    // A character who left the scene (out of present, location '')
    // must not render in the panel just because a stale holding
    // entry names an item. Live: Lock left at msg 24, location ''
    // and out of present, yet still showed holding the merch shirt.
    const state = emptyState();
    state.scene = { location: 'inside the green room', time: 'after the performance', present: ['Mara'], objects: ['couches'] };
    state.characters['Mara'] = { location: 'on the couch', outfit: [], holding: [], relationships: {} };
    state.characters['Lock'] = { location: '', outfit: ['jeans'], holding: ['merch-shirt'], relationships: {} };
    state.items['merch-shirt'] = { name: 'merch shirt', status: 'held', holder: 'Lock', location: '' };
    const view = panelSceneView(state);
    const names = (view.characters || []).map((c) => c.name);
    t('P1 departed character with stale holding does not render', !names.includes('Lock') && names.includes('Mara'), JSON.stringify(names));
    // A character elsewhere (has a location) still renders, and a
    // character in present holding an item still renders with it.
    const state2 = emptyState();
    state2.scene = { location: 'inside the green room', time: 'after the performance', present: ['Mara'], objects: ['couches'] };
    state2.characters['Mara'] = { location: 'on the couch', outfit: [], holding: ['brass key'], relationships: {} };
    state2.characters['Lock'] = { location: 'near the door', outfit: ['jeans'], holding: [], relationships: {} };
    state2.items['brass-key'] = { name: 'brass key', status: 'held', holder: 'Mara', location: '' };
    const view2 = panelSceneView(state2);
    const names2 = (view2.characters || []).map((c) => c.name);
    const mara = (view2.characters || []).find((c) => c.name === 'Mara');
    t('P2 elsewhere character renders, present holder shows holding', names2.includes('Lock') && names2.includes('Mara') && (mara?.holding || []).includes('brass key'), JSON.stringify(names2));
}

// --- Self-consistency majority vote (report §2a) ---
{
    // An op in 2 of 3 samples wins; an op in only 1 sample loses.
    const a = { op: 'move', entity: 'Mara', to: 'the kitchen', evidence: 'she went to the kitchen' };
    const b = { op: 'give_item', item: 'lantern', holder: 'Mara', evidence: 'she took the lantern' };
    const c = { op: 'set_condition', entity: 'Mara', condition: 'tired', evidence: 'she felt tired' };
    const out = majorityVoteOps([[a, b], [a, c], [a]]);
    t('S1 majority op wins', out.length === 1 && out[0].op === 'move', JSON.stringify(out));
    const out2 = majorityVoteOps([[a, b], [a, b], [c]]);
    t('S2 two agreeing samples both win', out2.length === 2, JSON.stringify(out2));
    const out3 = majorityVoteOps([[{ op: 'move', entity: 'Mara', to: 'the kitchen', evidence: 'quote one' }], [{ op: 'move', entity: 'Mara', to: 'the kitchen', evidence: 'quote two' }]]);
    t('S3 same op with a different quote still counts as one op', out3.length === 1, JSON.stringify(out3));
    t('S4 empty samples give no ops', majorityVoteOps([]).length === 0 && majorityVoteOps(null).length === 0);
}

console.log(`v11393: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
