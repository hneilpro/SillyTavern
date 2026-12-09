// v1.13.91 regression tests — stored-state revalidation (umbrella
// location) and the batch-config R9 repair (Abby scene time).
// Synthetic fixtures only; no real-chat text.
import { verifyLedgerAgainstText, emptyState } from './story-core.js';

let passed = 0;
let failed = 0;
function t(name, cond, detail = '') {
    if (cond) { passed++; }
    else { failed++; console.log(`FAIL ${name} ${detail}`); }
}

// U1 — R4 repairs a held item's location from the message where it
// first appears: the stored state holds the umbrella with no
// location, the message sets it on the desk.
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.time = 'before soundcheck';
    state.scene.present = ['Mara', 'you (Lock)'];
    state.characters['Mara'] = { location: 'inside the green room', condition: '', holding: ['black-umbrella'], outfit: [] };
    state.items['black-umbrella'] = { name: 'black umbrella', holder: 'Mara', location: null, status: 'held' };
    const { ops } = verifyLedgerAgainstText(state, [{ text: 'She places down her umbrella and notebook on the desk, flexing her stiff fingers.', speaker: 'Mara' }], 8);
    const drop = ops.find(o => o.op === 'drop_item' && o.item === 'black umbrella');
    t('U1 umbrella set on the desk', !!drop && drop.location === 'on the desk', 'ops ' + JSON.stringify(ops));
}

// U2 — a tabled item survives a later motionless message: the
// motionless rule only drops what the holder is still holding.
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { location: 'inside the green room', condition: '', holding: [], outfit: [] };
    state.items['black-umbrella'] = { name: 'black umbrella', holder: null, location: 'on a nearby table', status: 'dropped' };
    const { ops } = verifyLedgerAgainstText(state, [{ text: 'Mara lies motionless on the old sofa, her breathing slow and shallow.', speaker: 'Mara' }], 23);
    t('U2 tabled umbrella not dropped', !ops.some(o => o.op === 'drop_item' && o.item === 'black umbrella'), 'ops ' + JSON.stringify(ops));
}

// U3 — R4 does not fire when the message never names the item.
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { location: 'inside the green room', condition: '', holding: ['black-umbrella'], outfit: [] };
    state.items['black-umbrella'] = { name: 'black umbrella', holder: 'Mara', location: null, status: 'held' };
    const { ops } = verifyLedgerAgainstText(state, [{ text: 'Mara steps into the warm room and looks around, taking in the open space.', speaker: 'Mara' }], 8);
    t('U3 unnamed item untouched', !ops.some(o => o.op === 'drop_item' && o.item === 'black umbrella'), 'ops ' + JSON.stringify(ops));
}

// A1 — R9 in the batch configuration: the time word is in the first
// segment, the verifier is called with mesId of the batch tail.
{
    const state = emptyState();
    state.scene.location = 'a bedroom';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { outfit: [], location: '', holding: [] };
    const { ops } = verifyLedgerAgainstText(state, [
        { text: 'Morning light spills through the blinds as Mara wakes, painting thin stripes across the floor.', speaker: 'Mara' },
        { text: 'She pulls the blanket tighter and pretends to sleep.', speaker: 'Mara' },
        { text: 'A soft knock echoes from the front door.', speaker: 'Mara' },
    ], 8);
    const setTime = ops.find(o => o.op === 'set_scene' && o.time === 'morning');
    t('A1 batch time from first segment', !!setTime, 'ops ' + JSON.stringify(ops));
}

// A2 — R9 in the batch configuration: the time word is only in the
// last segment.
{
    const state = emptyState();
    state.scene.location = 'a bedroom';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { outfit: [], location: '', holding: [] };
    const { ops } = verifyLedgerAgainstText(state, [
        { text: 'She pulls the blanket tighter and pretends to sleep.', speaker: 'Mara' },
        { text: 'A soft knock echoes from the front door.', speaker: 'Mara' },
        { text: 'By evening the house is quiet again and the light is gone.', speaker: 'Mara' },
    ], 8);
    const setTime = ops.find(o => o.op === 'set_scene' && o.time === 'evening');
    t('A2 batch time from last segment', !!setTime, 'ops ' + JSON.stringify(ops));
}

console.log(`v11391: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
