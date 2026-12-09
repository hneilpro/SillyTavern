// v1.13.92 regression tests — the v1.13.91 rebuild regressions.
// Synthetic fixtures only; no real-chat text.
import {
    verifyLedgerAgainstText, emptyState, applyDelta, validateViolations,
    normalizeState, capturePanelFacts, diffPanelFacts,
} from './story-core.js';

let passed = 0;
let failed = 0;
function t(name, cond, detail = '') {
    if (cond) { passed++; }
    else { failed++; console.log(`FAIL ${name} ${detail}`); }
}

// --- Item 7: a dropped garment leaves the outfit ---
// A sleep shirt dropped to the tile is on the floor, not worn.
{
    const state = emptyState();
    state.scene.location = 'a bathroom';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { location: 'inside the shower', condition: '', holding: [], outfit: [{ name: 'sleep shirt', states: ['worn'] }] };
    const text = 'He lifts the soaked shirt over her head and lets it fall to the tile with a soft slap.';
    const { state: out, applied, rejected } = applyDelta(state, [
        { op: 'drop_item', item: 'sleep shirt', location: 'on the tile floor', evidence: 'lets it fall to the tile with a soft slap' },
    ], text, 7);
    t('D1 drop removes the shirt from the outfit', out.characters['Mara'].outfit.length === 0, JSON.stringify(out.characters['Mara'].outfit));
    t('D2 drop still records the item on the floor', out.items['sleep-shirt']?.status === 'dropped' && out.items['sleep-shirt']?.location === 'on the tile floor', JSON.stringify(out.items));
    t('D3 drop op applies cleanly', applied.length === 1 && rejected.length === 0, JSON.stringify(rejected));
}

// --- Item 1: stripped-garment guard on set_outfit ---
// The model re-adds arrival clothes after a strip because the
// message lists the discarded garments. Only the garments the
// text shows worn survive.
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { location: 'on the couch', condition: '', holding: [], outfit: [] };
    state.items['dark-skirt'] = { name: 'dark skirt', holder: null, location: 'inside the green room', status: 'dropped', lastMentioned: 13 };
    state.items['white-shirt'] = { name: 'white shirt', holder: null, location: 'inside the green room', status: 'dropped', lastMentioned: 13 };
    const text = 'Her glasses have somehow stayed on her face, though they are askew. She gathers her discarded clothes from the floor — the damp jacket, the dark skirt. Wearing them now would be uncomfortable. Instead, she pulls the white shirt tighter around herself.';
    const { state: out, applied } = applyDelta(state, [
        { op: 'set_outfit', entity: 'Mara', items: [
            { name: 'jacket', states: ['damp'] },
            { name: 'dark skirt', states: ['short'] },
            { name: 'glasses', states: ['askew'] },
            { name: 'white shirt', states: ['worn'] },
        ], evidence: 'she pulls the white shirt tighter around herself' },
    ], text, 24);
    const names = (out.characters['Mara'].outfit ?? []).map(i => i.name).sort();
    t('G1 pruned outfit is glasses + shirt only', JSON.stringify(names) === JSON.stringify(['glasses', 'white shirt']), JSON.stringify(names));
    t('G2 pruned op still applies', applied.length === 1, JSON.stringify(applied));
}
// A set_outfit whose every item prunes is rejected, not applied
// as an empty clear.
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { location: 'on the couch', condition: '', holding: [], outfit: [{ name: 'glasses', states: ['askew'] }] };
    state.items['dark-skirt'] = { name: 'dark skirt', holder: null, location: 'inside the green room', status: 'dropped', lastMentioned: 13 };
    const text = 'She gathers her discarded clothes from the floor — the damp jacket, the dark skirt. Wearing them now would be uncomfortable.';
    const { state: out, applied, rejected } = applyDelta(state, [
        { op: 'set_outfit', entity: 'Mara', items: [
            { name: 'jacket', states: ['damp'] },
            { name: 'dark skirt', states: ['short'] },
        ], evidence: 'She gathers her discarded clothes from the floor' },
    ], text, 24);
    t('G3 fully-pruned set_outfit is rejected', rejected.length === 1 && applied.length === 0, JSON.stringify(rejected));
    t('G4 rejected op leaves the prior outfit standing', (out.characters['Mara'].outfit ?? []).length === 1, JSON.stringify(out.characters['Mara'].outfit));
}
// A string-form set_outfit prunes the same way.
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { location: 'on the couch', condition: '', holding: [], outfit: [] };
    state.items['dark-skirt'] = { name: 'dark skirt', holder: null, location: 'inside the green room', status: 'dropped', lastMentioned: 13 };
    const text = 'Her glasses have somehow stayed on her face. She gathers her discarded clothes from the floor — the damp jacket, the dark skirt.';
    const { state: out } = applyDelta(state, [
        { op: 'set_outfit', entity: 'Mara', outfit: 'damp jacket, dark skirt, glasses', evidence: 'Her glasses have somehow stayed on her face' },
    ], text, 24);
    t('G5 string-form outfit prunes to glasses', String(out.characters['Mara'].outfit) === 'glasses', JSON.stringify(out.characters['Mara'].outfit));
}

// --- Item 2: departure repair fires for a location-holding leaver ---
// The model's set_scene already dropped the leaver from present,
// but he still holds a location; the pronoun fallback must find him.
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { location: 'on the couch', condition: '', holding: [], outfit: [] };
    state.characters['you (Ren)'] = { location: 'near the table', condition: '', holding: [], outfit: [] };
    const text = 'Ren cleans himself up with practiced efficiency. When he turns toward the door, leaving her there on the couch, a wave of panic washes over her.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'Mara' }], 24);
    const move = ops.find(o => o.op === 'move' && o.entity === 'you (Ren)' && o.to === '');
    t('R5a turns-toward-door clears the leaver location', !!move, JSON.stringify(ops));
}
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { location: 'on the couch', condition: '', holding: [], outfit: [] };
    state.characters['you (Ren)'] = { location: 'near the table', condition: '', holding: [], outfit: [] };
    const text = 'Ren gathers his things. He gathers his things, leaving her there on the couch.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'Mara' }], 24);
    const move = ops.find(o => o.op === 'move' && o.entity === 'you (Ren)' && o.to === '');
    t('R5b bare leaving-her-there clears the leaver location', !!move, JSON.stringify(ops));
}

// --- Item 3: body-part items are rejected and tombstoned ---
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara', 'Leo'];
    state.characters['Mara'] = { location: 'inside the green room', condition: '', holding: [], outfit: [] };
    state.characters['Leo'] = { location: 'inside the green room', condition: '', holding: [], outfit: [] };
    const text = 'Leo reaches them first. Without a word, his hand rises to cradle the nape of her neck.';
    const { applied, rejected } = applyDelta(state, [
        { op: 'give_item', item: 'hands', holder: 'Leo', evidence: 'his hand rises to cradle the nape of her neck' },
    ], text, 13);
    t('B1 give_item hands is rejected', rejected.length === 1 && applied.length === 0, JSON.stringify(rejected));
    const r2 = applyDelta(state, [
        { op: 'drop_item', item: 'hands', holder: 'Leo', location: 'cleared from presence', evidence: 'his hand rises to cradle the nape of her neck' },
    ], text, 24);
    t('B2 drop_item hands is rejected', r2.rejected.length === 1 && r2.applied.length === 0, JSON.stringify(r2.rejected));
}
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara', 'Leo'];
    state.characters['Mara'] = { location: 'inside the green room', condition: '', holding: [], outfit: [] };
    state.characters['Leo'] = { location: 'inside the green room', condition: '', holding: [], outfit: [] };
    state.items['hands'] = { name: 'hands', holder: 'Leo', location: null, status: 'held', lastMentioned: 13 };
    const { ops } = verifyLedgerAgainstText(state, [{ text: 'Mara lies motionless on the old couch, her breathing slow and shallow.', speaker: 'Mara' }], 15);
    const tomb = ops.find(o => o.op === 'set_item_status' && o.item === 'hands' && o.status === 'gone');
    t('B3 verifier tombstones the stored hands item', !!tomb, JSON.stringify(ops));
}

// --- Item 4: R10 repairs an unevidenced drop location to the floor ---
{
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara', 'Kai'];
    state.characters['Mara'] = { location: 'inside the green room', condition: '', holding: [], outfit: [] };
    state.characters['Kai'] = { location: 'inside the green room', condition: '', holding: [], outfit: [] };
    state.items['hickory-drumstick'] = { name: 'hickory drumstick', holder: null, location: 'beside the green room', status: 'dropped', lastMentioned: 15 };
    const { ops } = verifyLedgerAgainstText(state, [
        { text: 'He eases the hickory drumstick free and sets it aside.', speaker: 'Kai' },
    ], 15);
    const fix = ops.find(o => o.op === 'drop_item' && o.item === 'hickory drumstick');
    t('R10a unevidenced drop location repairs to the floor', !!fix && fix.location === 'on the floor in the green room', JSON.stringify(ops));
}
{
    // A drop location the sentence DOES state is left alone.
    const state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { location: 'inside the green room', condition: '', holding: [], outfit: [] };
    state.items['black-umbrella'] = { name: 'black umbrella', holder: null, location: 'on a nearby table', status: 'dropped', lastMentioned: 8 };
    const { ops } = verifyLedgerAgainstText(state, [
        { text: 'She places down her umbrella on a nearby table, flexing her stiff fingers.', speaker: 'Mara' },
    ], 8);
    const fix = ops.find(o => o.op === 'drop_item' && o.item === 'black umbrella');
    t('R10b evidenced drop location is left alone', !fix, JSON.stringify(ops));
}

// --- Item 5: motif clusters collapse 3 notes to 2 ---
{
    const state = emptyState();
    state.notes = [
        { id: 'n6-1', text: 'Mara deliberately asks the venue guard to prioritize her professional appearance over his curiosity.', evidenceMsg: 6 },
        { id: 'n12-1', text: 'She feels like a moth drawn to a flame, vulnerable and accepting the risk of self-destruction.', evidenceMsg: 12 },
        { id: 'n20-1', text: 'Her body moves involuntarily, her conscious resistance completely broken.', evidenceMsg: 20 },
    ];
    const out = normalizeState(state);
    t('N1 three notes collapse to two motifs', out.notes.length === 2, JSON.stringify(out.notes.map(n => n.text)));
    t('N2 guard + moth survive, the second loss-of-control note drops', out.notes[0].evidenceMsg === 6 && out.notes[1].evidenceMsg === 12, JSON.stringify(out.notes.map(n => n.evidenceMsg)));
}

// --- Item 6: posture filter for kind 'locked' violations ---
{
    const lock = 'The show is done it is time to pack up and leave.';
    const detail = 'Mara lies sprawled on the worn couch cushions, her small body trembling with the aftershocks of what just happened.';
    const text = `${detail} Her chest heaves with each ragged breath, her pale skin flushed a deep pink all over. She feels completely spent, exhausted in a way she has never experienced before.`;
    const out = validateViolations(
        [{ kind: 'locked', detail, conflictsWith: lock }],
        { messageText: text, lockedDetails: [{ id: 'ld1', text: lock }] },
    );
    t('V1 posture detail vs a pack-up lock is dropped', out.length === 0, JSON.stringify(out));
}
{
    // A true contradiction still counts: naked vs a blazer lock.
    const lock = 'Mara must keep her blazer on.';
    const detail = 'Mara stands completely naked in the green room.';
    const text = `${detail} She makes no move to dress.`;
    const out = validateViolations(
        [{ kind: 'locked', detail, conflictsWith: lock }],
        { messageText: text, lockedDetails: [{ id: 'ld1', text: lock }] },
    );
    t('V2 naked vs a blazer lock still counts', out.length === 1, JSON.stringify(out));
}
{
    // A true contradiction still counts: an encore vs a pack-up lock.
    const lock = 'The show is done it is time to pack up and leave.';
    const detail = 'Mara launches into an encore, the show clearly not over.';
    const text = `${detail} The crowd roars for more.`;
    const out = validateViolations(
        [{ kind: 'locked', detail, conflictsWith: lock }],
        { messageText: text, lockedDetails: [{ id: 'ld1', text: lock }] },
    );
    t('V3 encore vs a pack-up lock still counts', out.length === 1, JSON.stringify(out));
}
{
    // A posture detail that asserts refusal still counts.
    const lock = 'The show is done it is time to pack up and leave.';
    const detail = 'Mara lies on the couch, refusing to leave.';
    const text = `${detail} She will not get up.`;
    const out = validateViolations(
        [{ kind: 'locked', detail, conflictsWith: lock }],
        { messageText: text, lockedDetails: [{ id: 'ld1', text: lock }] },
    );
    t('V4 refusing-to-leave posture still counts', out.length === 1, JSON.stringify(out));
}

// --- Item 8: R11 enriches a bare room with the stated atmosphere ---
{
    const state = emptyState();
    state.scene.location = 'bathroom';
    state.scene.present = ['Mara', 'John'];
    state.characters['Mara'] = { location: 'inside the shower', condition: '', holding: [], outfit: [] };
    state.characters['John'] = { location: 'inside the shower', condition: '', holding: [], outfit: [] };
    const { ops } = verifyLedgerAgainstText(state, [
        { text: 'I reach out through the steam and pull her the rest of the way in, close enough that the water starts hitting her shoulders.', speaker: 'John' },
    ], 3);
    const fix = ops.find(o => o.op === 'set_scene' && o.location === 'steam-filled bathroom');
    t('L1 steam enriches bathroom to steam-filled bathroom', !!fix, JSON.stringify(ops));
}
{
    const state = emptyState();
    state.scene.location = 'bathroom';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { location: 'inside the shower', condition: '', holding: [], outfit: [] };
    const { ops } = verifyLedgerAgainstText(state, [
        { text: 'Her eyes are wide and impossibly blue in the steamy air, locked onto mine.', speaker: 'Mara' },
    ], 4);
    const fix = ops.find(o => o.op === 'set_scene' && o.location === 'steam-filled bathroom');
    t('L2 steamy air enriches the bathroom too', !!fix, JSON.stringify(ops));
}
{
    // An already-qualified location is never rewritten.
    const state = emptyState();
    state.scene.location = 'steam-filled bathroom';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { location: 'inside the shower', condition: '', holding: [], outfit: [] };
    const { ops } = verifyLedgerAgainstText(state, [
        { text: 'I reach out through the steam and pull her closer.', speaker: 'John' },
    ], 5);
    const fix = ops.find(o => o.op === 'set_scene' && typeof o.location === 'string');
    t('L3 qualified location is left alone', !fix, JSON.stringify(ops));
}

// --- Regression guard: diffPanelFacts ---
{
    const before = { location: 'steam-filled bathroom', time: 'early morning', characters: [], objects: ['running shower water'], looseItems: [], notes: ['Mara deliberately asks the venue guard to prioritize her professional appearance over his curiosity.'] };
    const after = { location: 'bathroom', time: 'early morning', characters: [], objects: ['running shower water'], looseItems: [], notes: ['Mara deliberately asks the venue guard to prioritize her professional appearance over his curiosity.'] };
    const { regressions } = diffPanelFacts(before, after);
    t('RG1 location simplification is a regression', regressions.some(r => r.includes('location simplified')), JSON.stringify(regressions));
}
{
    const before = { location: 'inside the green room', time: '', characters: [{ name: 'Mara', outfit: '', outfitItems: [], location: 'on the couch', holding: [] }], objects: [], looseItems: [], notes: [] };
    const after = { location: 'inside the green room', time: '', characters: [{ name: 'Mara', outfit: 'jacket, dark skirt', outfitItems: [{ name: 'jacket', states: [] }, { name: 'dark skirt', states: [] }], location: 'on the couch', holding: [] }], objects: [], looseItems: [], notes: [] };
    const { regressions } = diffPanelFacts(before, after);
    t('RG2 outfit regained after being bare is a regression', regressions.some(r => r.includes('regained an outfit after being bare')), JSON.stringify(regressions));
}
{
    const before = { location: '', time: 'early morning', characters: [], objects: [], looseItems: [], notes: [] };
    const after = { location: '', time: '', characters: [], objects: [], looseItems: [], notes: [] };
    const { regressions } = diffPanelFacts(before, after);
    t('RG3 lost time is a regression', regressions.some(r => r.includes('time lost')), JSON.stringify(regressions));
}
{
    const moth = 'She feels like a moth drawn to a flame, vulnerable and accepting the risk of self-destruction.';
    const before = { location: '', time: '', characters: [], objects: [], looseItems: [], notes: [moth] };
    const after = { location: '', time: '', characters: [], objects: [], looseItems: [], notes: [] };
    const { regressions } = diffPanelFacts(before, after);
    t('RG4 a lost note with no cluster match is a regression', regressions.some(r => r.includes('story note lost')), JSON.stringify(regressions));
}
{
    // The same note lost but covered by a same-cluster note is a
    // dedupe collapse, not a regression.
    const moth = 'She feels like a moth drawn to a flame, vulnerable and accepting the risk of self-destruction.';
    const kai = 'Her body moves involuntarily, her conscious resistance completely broken.';
    const before = { location: '', time: '', characters: [], objects: [], looseItems: [], notes: [moth] };
    const after = { location: '', time: '', characters: [], objects: [], looseItems: [], notes: [kai] };
    const { regressions, changes } = diffPanelFacts(before, after);
    t('RG5 a cluster-covered note loss is a dedupe, not a regression', regressions.length === 0 && changes.some(c => c.includes('deduped')), JSON.stringify({ regressions, changes }));
}
{
    // Losing a body-part loose item is garbage leaving, not a regression.
    const before = { location: '', time: '', characters: [], objects: [], looseItems: [{ name: 'hands', location: 'cleared from presence' }], notes: [] };
    const after = { location: '', time: '', characters: [], objects: [], looseItems: [], notes: [] };
    const { regressions } = diffPanelFacts(before, after);
    t('RG6 losing a body-part item is not a regression', regressions.length === 0, JSON.stringify(regressions));
}
{
    const before = { location: '', time: '', characters: [], objects: ['running shower water'], looseItems: [], notes: [] };
    const after = { location: '', time: '', characters: [], objects: [], looseItems: [], notes: [] };
    const { regressions } = diffPanelFacts(before, after);
    t('RG7 losing a real scene object is a regression', regressions.some(r => r.includes('scene object lost')), JSON.stringify(regressions));
}
{
    // capturePanelFacts is the panel view: a bare character renders
    // with an empty outfit, a dropped item renders as a loose item.
    const state = emptyState();
    state.scene.location = 'a bathroom';
    state.scene.present = ['Mara'];
    state.characters['Mara'] = { location: 'inside the shower', condition: '', holding: [], outfit: [] };
    state.items['sleep-shirt'] = { name: 'sleep shirt', holder: null, location: 'on the tile floor', status: 'dropped', lastMentioned: 7 };
    const facts = capturePanelFacts(state);
    t('RG8 capturePanelFacts reads the bare outfit + floor item', facts.location === 'a bathroom' && facts.characters[0].outfitItems.length === 0 && facts.looseItems.some(i => i.name === 'sleep shirt' && i.location === 'on the tile floor'), JSON.stringify(facts));
}

console.log(`v11392: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
