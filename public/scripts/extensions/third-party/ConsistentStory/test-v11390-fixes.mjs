// v1.13.90 regression tests — scene line departed-character fix and
// the missing-time repair. Synthetic fixtures only; no real-chat text.
import { renderSceneLine, verifyLedgerAgainstText, emptyState } from './story-core.js';

let passed = 0;
let failed = 0;
function t(name, cond, detail = '') {
    if (cond) { passed++; }
    else { failed++; console.log(`FAIL ${name} ${detail}`); }
}

// S1 — the scene line must not name a departed character whose only
// remaining trace is a stale outfit (same root cause as the v1.13.89
// panel filter: the line merged every character with an outfit).
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.time = 'after the performance';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { outfit: [{ name: 'grey festival t-shirt', states: ['worn'] }], location: 'on the couch', holding: [] };
    state.characters['Ren'] = { outfit: [{ name: 'linen shirt', states: ['worn'] }], location: '', holding: [] };
    const line = renderSceneLine(state);
    t('S1 scene line hides departed', !line.includes('Ren'), 'got ' + line);
    t('S1 scene line keeps present', line.includes('Mara'), 'got ' + line);
}

// S2 — a non-present character with a real elsewhere location still
// appears in the scene line (the elsewhere row is not lost).
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { outfit: [], location: 'on the couch', holding: [] };
    state.characters['Juno'] = { outfit: [], location: 'in the hallway', holding: [] };
    const line = renderSceneLine(state);
    t('S2 scene line keeps elsewhere', line.includes('Juno'), 'got ' + line);
}

// T1 — R9: an empty stored time is filled from a clear time word in
// the message ("morning" in the opening line sets the scene time).
{
    const state = emptyState();
    state.scene.location = 'steam-filled bathroom';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { outfit: [], location: '', holding: [] };
    const { ops } = verifyLedgerAgainstText(state, [{ text: 'The first rays of the morning sun filter through the blinds. Mara lies curled in a tight ball.', speaker: 'Mara' }], 0);
    const setTime = ops.find(o => o.op === 'set_scene' && o.time === 'morning');
    t('T1 missing time filled', !!setTime, 'ops ' + JSON.stringify(ops));
}

// T2 — R9 never overwrites a stored time.
{
    const state = emptyState();
    state.scene.location = 'steam-filled bathroom';
    state.scene.time = 'late at night';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { outfit: [], location: '', holding: [] };
    const { ops } = verifyLedgerAgainstText(state, [{ text: 'The first rays of the morning sun filter through the blinds.', speaker: 'Mara' }], 0);
    t('T2 stored time kept', !ops.some(o => o.op === 'set_scene' && o.time), 'ops ' + JSON.stringify(ops));
}

// T3 — R9 does not fire on a bare "night" (too often past or
// prospective) and does not fire when no time word is present.
{
    const state = emptyState();
    state.scene.location = 'steam-filled bathroom';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { outfit: [], location: '', holding: [] };
    const r1 = verifyLedgerAgainstText(state, [{ text: 'She had a bad night and could not sleep.', speaker: 'Mara' }], 0);
    t('T3 bare night ignored', !r1.ops.some(o => o.op === 'set_scene' && o.time), 'ops ' + JSON.stringify(r1.ops));
    const r2 = verifyLedgerAgainstText(state, [{ text: 'She lies curled in a tight ball, pretending to sleep.', speaker: 'Mara' }], 0);
    t('T3 no time word, no op', !r2.ops.some(o => o.op === 'set_scene' && o.time), 'ops ' + JSON.stringify(r2.ops));
}

console.log(`v11390: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
