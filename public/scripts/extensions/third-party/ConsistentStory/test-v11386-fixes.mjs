// v1.13.86 regression tests for Consistent Story — the deep-dive
// audit round (2026-12-09): held-item abandonment, scene-object
// dedupe, outfit/time hygiene, note motif + summary enforcement,
// the transient-action critic filter, departure attribution,
// location/outfit cleanup, and the R3 state merge.
// All fixtures are synthetic (invented names, places, sentences) —
// no verbatim text from any real chat.
// Run: node test-v11386-fixes.mjs   (exit 0 = all pass)

import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import {
    emptyState, applyDelta, normalizeState, verifyLedgerAgainstText,
    sceneObjectBase, dedupeSceneObjects, looksLikeMovementPhrase,
    cleanSceneTime, outfitTextIsGarbage, noteMotifWords, noteIsSummaryLike,
    validateViolations, renderSceneLine, markItemsMentioned,
} from './story-core.js';

let passed = 0;
const failures = [];
const test = async (name, fn) => {
    try { await fn(); passed++; console.log('ok   -', name); }
    catch (err) { failures.push({ name, err }); console.log('FAIL -', name, '\n       ', String(err.message).split('\n').join('\n        ')); }
};

function charOutfit(state, name, outfit) {
    if (!state.characters[name]) state.characters[name] = { location: '', outfit: '', condition: '', holding: [], relationships: {} };
    state.characters[name].outfit = outfit;
}
function charLocation(state, name, location) {
    if (!state.characters[name]) state.characters[name] = { location: '', outfit: '', condition: '', holding: [], relationships: {} };
    state.characters[name].location = location;
}
function give(state, itemName, holder, lastMentioned) {
    const id = itemName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    state.items[id] = { name: itemName, holder, location: null, status: 'held', ...(typeof lastMentioned === 'number' ? { lastMentioned } : {}) };
    if (!state.characters[holder]) state.characters[holder] = { location: '', outfit: '', condition: '', holding: [], relationships: {} };
    state.characters[holder].holding.push(id);
}

// ------------------------------------------------------------------
// D — scene-object dedupe by normalized name, including a bare
// location suffix ("shirt on the floor").
// ------------------------------------------------------------------
await test('D1: bare location suffix and parenthetical form of one object dedupe to one', () => {
    const list = [
        'oversized grey festival t-shirt on the floor',
        'oversized grey festival t-shirt (on the floor in the back room)',
        'couches',
        'table with stacked boxes and hangers',
    ];
    const out = dedupeSceneObjects(list);
    assert.equal(out.length, 3, JSON.stringify(out));
    assert.ok(out.includes('oversized grey festival t-shirt (on the floor in the back room)'), 'qualified form wins');
    assert.ok(out.includes('couches'));
    assert.ok(out.includes('table with stacked boxes and hangers'));
});

await test('D2: colour qualifiers do not collapse distinct objects', () => {
    assert.notEqual(sceneObjectBase('shirt in red'), sceneObjectBase('shirt in blue'));
    assert.equal(sceneObjectBase('wooden drumstick on the floor'), sceneObjectBase('wooden drumstick'));
    assert.equal(sceneObjectBase('night shirt (damp, on bathroom tile)'), sceneObjectBase('night shirt'));
});

// ------------------------------------------------------------------
// M — movement-phrase check catches posture phrases.
// ------------------------------------------------------------------
await test('M1: posture phrases are movement, real places are not', () => {
    assert.equal(looksLikeMovementPhrase('kneeling position in front of Abby, still in the steam-filled bathroom'), true);
    assert.equal(looksLikeMovementPhrase('standing by the table'), true);
    assert.equal(looksLikeMovementPhrase('inside the green room'), false);
    assert.equal(looksLikeMovementPhrase('behind Mara'), false);
    assert.equal(looksLikeMovementPhrase('moved from shadows toward Hana'), true);
});

// ------------------------------------------------------------------
// T — scene-time hygiene.
// ------------------------------------------------------------------
await test('T1: cleanSceneTime drops action clauses, keeps phases', () => {
    assert.equal(cleanSceneTime("after Joren has finished, during Ren's use of Mara"), null);
    assert.equal(cleanSceneTime("after the performance, during Pike's use of Mara"), 'after the performance');
    assert.equal(cleanSceneTime('immediately after climax, recovering'), 'immediately after climax');
    assert.equal(cleanSceneTime("after the show (implied by 'tonight' and reference to stage)"), 'after the show');
    assert.equal(cleanSceneTime('late at night'), 'late at night');
    assert.equal(cleanSceneTime('morning'), 'morning');
    assert.equal(cleanSceneTime(''), null);
    assert.equal(cleanSceneTime('before soundcheck'), 'before soundcheck');
});

await test('T2: a bad or empty time never clobbers a good stored time', () => {
    let state = emptyState();
    state.scene.time = 'after the performance';
    const msg = "The room settles. After Joren has finished, during Ren's use of Mara, the quiet stretches out.";
    const r = applyDelta(state, [{ op: 'set_scene', time: "after Joren has finished, during Ren's use of Mara", evidence: "After Joren has finished, during Ren's use of Mara" }], msg, 23);
    assert.equal(r.state.scene.time, 'after the performance');
    const r2 = applyDelta(r.state, [{ op: 'set_scene', location: 'inside the green room', time: '', evidence: 'The room settles.' }], msg, 23);
    assert.equal(r2.state.scene.time, 'after the performance');
    assert.equal(r2.state.scene.location, 'inside the green room');
});

// ------------------------------------------------------------------
// O — outfit hygiene: verb phrases are not outfits; a nude string
// with a parenthetical is wearing nothing.
// ------------------------------------------------------------------
await test('O1: verb-phrase outfits are garbage, garment outfits are not', () => {
    assert.equal(outfitTextIsGarbage('stretching and fixing his collar'), true);
    assert.equal(outfitTextIsGarbage('adjusting her blazer'), true);
    assert.equal(outfitTextIsGarbage('oversized grey festival t-shirt (worn, bunched)'), false);
    assert.equal(outfitTextIsGarbage('round spectacles (worn, askew, fogged)'), false);
    assert.equal(outfitTextIsGarbage('dripping wet shirt'), false);
    assert.equal(outfitTextIsGarbage('naked'), false);
    assert.equal(outfitTextIsGarbage(''), false);
});

await test('O2: a garbage set_outfit is rejected, the outfit stays unknown', () => {
    let state = emptyState();
    charLocation(state, 'you (Lock)', 'inside the green room');
    const msg = 'I stretch and fix my collar and take one last measured look around the room.';
    const r = applyDelta(state, [{ op: 'set_outfit', entity: 'you (Lock)', outfit: 'stretching and fixing his collar', evidence: 'I stretch and fix my collar and take one last measured look around the room' }], msg, 17);
    assert.equal(r.rejected.length, 1, JSON.stringify(r.rejected));
    assert.equal(r.state.characters['you (Lock)'].outfit, '');
});

await test('O3: a nude string with a parenthetical normalises to wearing nothing', () => {
    let state = emptyState();
    charLocation(state, 'Abby', 'steam-filled bathroom');
    const msg = 'Bare. Dark hair plastered to her cheeks and neck, shoulders wet in the cold air.';
    const r = applyDelta(state, [{ op: 'set_outfit', entity: 'Abby', outfit: 'naked (bare, dark hair plastered to skin, goosebumps visible, shoulders wet)', evidence: 'Bare.' }], msg, 7);
    assert.deepEqual(r.state.characters['Abby'].outfit, []);
    const r2 = applyDelta(state, [{ op: 'set_outfit', entity: 'Abby', outfit: 'bare shoulders', evidence: 'Bare.' }], msg, 7);
    assert.equal(r2.state.characters['Abby'].outfit, 'bare shoulders');
});

// ------------------------------------------------------------------
// N — story notes: one per motif, never a summary.
// ------------------------------------------------------------------
await test('N1: a second note on the same motif is rejected', () => {
    let state = emptyState();
    const m1 = 'Juno keeps her questions to herself, guarding her professional reputation rather than asking the guard what happened.';
    const msg1 = `The evening wore on. ${m1} Nobody commented on it.`;
    const r1 = applyDelta(state, [{ op: 'add_note', text: m1, evidence: m1 }], msg1, 6);
    assert.equal(r1.rejected.length, 0, JSON.stringify(r1.rejected));
    const m2 = 'Juno tries to preserve her professionalism while clearly uneasy about changing in front of the crew.';
    const msg2 = `Later. ${m2} The room was quiet.`;
    const r2 = applyDelta(r1.state, [{ op: 'add_note', text: m2, evidence: m2 }], msg2, 8);
    assert.equal(r2.rejected.length, 1, JSON.stringify(r2.rejected));
    assert.match(r2.rejected[0].error, /motif/);
});

await test('N2: a summary-like note is rejected', () => {
    let state = emptyState();
    const m = "The crew's trust in Mara is established with this frank admission.";
    const msg = `The evening wore on. ${m} Nobody commented on it.`;
    const r = applyDelta(state, [{ op: 'add_note', text: m, evidence: m }], msg, 4);
    assert.equal(r.rejected.length, 1, JSON.stringify(r.rejected));
    assert.match(r.rejected[0].error, /summary/);
});

await test('N3: normalizeState hides a stored motif duplicate and a summary note', () => {
    let state = emptyState();
    state.notes = [
        { id: 'n6-1', text: 'Juno keeps her questions to herself, guarding her professional reputation rather than asking the guard what happened.', evidenceMsg: 6 },
        { id: 'n8-1', text: 'Juno tries to preserve her professionalism while clearly uneasy about changing in front of the crew.', evidenceMsg: 8 },
        { id: 'n4-1', text: "The crew's trust in Mara is established with this frank admission.", evidenceMsg: 4 },
        { id: 'n9-1', text: 'Mara promised the ferryman she would return the brass key before dawn.', evidenceMsg: 9 },
    ];
    const out = normalizeState(state);
    assert.equal(out.notes.length, 2, JSON.stringify(out.notes.map(n => n.text)));
    assert.equal(out.notes[0].evidenceMsg, 6);
    assert.equal(out.notes[1].evidenceMsg, 9);
});

await test('N4: motif words stem professional/professionalism to one stem', () => {
    const a = noteMotifWords('Juno attempts to maintain professionalism while clearly uncomfortable.');
    const b = noteMotifWords('Juno prioritizes professional appearance over curiosity.');
    assert.ok([...a].some(w => b.has(w)), `${[...a]} vs ${[...b]}`);
    assert.equal(noteIsSummaryLike("The crew's trust in Mara is established with this frank admission."), true);
    assert.equal(noteIsSummaryLike('Mara promised the ferryman she would return the brass key before dawn.'), false);
});

// ------------------------------------------------------------------
// C — critic: a transient action against a general condition is
// not a contradiction.
// ------------------------------------------------------------------
await test('C1: a transient action against a general condition is not a contradiction', () => {
    let state = emptyState();
    state.characters['Mara'] = { location: '', outfit: '', condition: 'thoroughly spent, exhausted, breathing raggedly, flushed, trembling', holding: [], relationships: {} };
    const detail = 'Her fingers dig into the wooden railing, knuckles white with tension as she braces herself against the sway of the boat.';
    const msg = `The storm hit hard. ${detail} She could barely stand.`;
    const out = validateViolations(
        [{ kind: 'state', detail, conflictsWith: 'thoroughly spent, exhausted, breathing raggedly, flushed, trembling' }],
        { messageText: msg, lockedDetails: [], state });
    assert.equal(out.length, 0, JSON.stringify(out));
});

await test('C2: a transient action plus a recovered-state claim still counts', () => {
    let state = emptyState();
    state.characters['Mara'] = { location: '', outfit: '', condition: 'thoroughly spent, exhausted, breathing raggedly, flushed, trembling', holding: [], relationships: {} };
    const detail = 'She grips the railing, her legs steady beneath her, her energy fully restored.';
    const msg = `The storm passed. ${detail} She smiled.`;
    const out = validateViolations(
        [{ kind: 'state', detail, conflictsWith: 'thoroughly spent, exhausted, breathing raggedly, flushed, trembling' }],
        { messageText: msg, lockedDetails: [], state });
    assert.equal(out.length, 1, JSON.stringify(out));
});

// ------------------------------------------------------------------
// V — verifier repairs.
// ------------------------------------------------------------------
await test('V1: a held item set aside by its bare head noun drops to the named place', () => {
    let state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    give(state, 'black parasol', 'Mara');
    const text = 'Mara sets down her parasol on a nearby table, her fingers numb from the cold.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'Mara' }], 8);
    const drop = ops.find(o => o.op === 'drop_item' && o.item === 'black parasol');
    assert.ok(drop, JSON.stringify(ops));
    assert.equal(drop.location, 'on a nearby table');
});

await test('V2: a bare "shirt" shared by two items drops the named one, not the other', () => {
    let state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara', 'Kai'];
    give(state, 'oversized white merch t-shirt', 'Mara');
    give(state, 'fresh band shirt', 'Kai');
    const text = 'Mara watches as Kai grabs a fresh band shirt and tosses the bunched fabric aside.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'Mara' }], 21);
    const drops = ops.filter(o => o.op === 'drop_item');
    assert.ok(drops.some(o => o.item === 'fresh band shirt'), JSON.stringify(ops));
    assert.ok(!drops.some(o => o.item === 'oversized white merch t-shirt'), JSON.stringify(ops));
});

await test('V3: stripping drops held items the message does not name', () => {
    let state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    charOutfit(state, 'Mara', [{ name: 'charcoal blazer', states: ['damp'] }, { name: 'fitted top', states: [] }, { name: 'short skirt', states: [] }]);
    give(state, 'laminated tour manager badge', 'Mara');
    give(state, 'black umbrella', 'Mara');
    const text = 'Mara stands there, completely naked, her small frame trembling in the cold air.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'Mara' }], 13);
    const outfit = ops.find(o => o.op === 'set_outfit' && o.entity === 'Mara');
    assert.ok(outfit && Array.isArray(outfit.items) && outfit.items.length === 0, JSON.stringify(ops));
    const drops = ops.filter(o => o.op === 'drop_item').map(o => o.item);
    assert.ok(drops.includes('laminated tour manager badge'), JSON.stringify(ops));
    assert.ok(drops.includes('black umbrella'), JSON.stringify(ops));
    const badgeDrop = ops.find(o => o.op === 'drop_item' && o.item === 'laminated tour manager badge');
    assert.equal(badgeDrop.location, 'on the floor in the green room');
});

await test('V4: a held item the stripping message names stays held', () => {
    let state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    charOutfit(state, 'Mara', [{ name: 'charcoal blazer', states: ['damp'] }]);
    give(state, 'laminated tour manager badge', 'Mara');
    give(state, 'black umbrella', 'Mara');
    const text = 'Mara stands there, completely naked, still clutching the badge in one hand.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'Mara' }], 13);
    const drops = ops.filter(o => o.op === 'drop_item').map(o => o.item);
    assert.ok(!drops.includes('laminated tour manager badge'), JSON.stringify(ops));
    assert.ok(drops.includes('black umbrella'), JSON.stringify(ops));
});

await test('V5: a motionless holder drops stale items, keeps recently mentioned ones', () => {
    let state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara'];
    give(state, 'brass key', 'Mara', 10);
    give(state, 'silver locket', 'Mara', 23);
    const text = 'Mara lies completely limp against the old cushions, her chest rising and falling in shallow breaths.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'Mara' }], 24);
    const drops = ops.filter(o => o.op === 'drop_item').map(o => o.item);
    assert.ok(drops.includes('brass key'), JSON.stringify(ops));
    assert.ok(!drops.includes('silver locket'), JSON.stringify(ops));
});

await test('V6: a named character stepping away leaves present', () => {
    let state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara', 'Joren', 'Pike', 'you (Ren)'];
    charLocation(state, 'Joren', 'inside the green room');
    const text = 'Without a word, Joren steps away from the couch and crosses to the table.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'Ren' }], 21);
    const scene = ops.find(o => o.op === 'set_scene');
    assert.ok(scene && !scene.present.includes('Joren') && scene.present.includes('Mara'), JSON.stringify(ops));
    const move = ops.find(o => o.op === 'move' && o.entity === 'Joren');
    assert.ok(move && move.to === '', JSON.stringify(ops));
});

await test('V7: a first-person departure is the speaker', () => {
    let state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara', 'you (Ren)'];
    charLocation(state, 'you (Ren)', 'inside the green room');
    const text = 'I turn toward the door, leaving the warmth of the room behind as the evening winds down.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'Ren' }], 23);
    const scene = ops.find(o => o.op === 'set_scene');
    assert.ok(scene && !scene.present.includes('you (Ren)'), JSON.stringify(ops));
});

await test('V8: a pronoun departure resolves to the antecedent named earlier in the message', () => {
    let state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.present = ['Mara', 'you (Ren)'];
    charLocation(state, 'you (Ren)', 'inside the green room');
    const text = 'Mara watches through tired eyes as Ren tidies himself up. When he turns toward the door, leaving her there on the couch, a wave of dread washes over her.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'Mara' }], 24);
    const scene = ops.find(o => o.op === 'set_scene');
    assert.ok(scene && !scene.present.includes('you (Ren)') && scene.present.includes('Mara'), JSON.stringify(ops));
});

await test('V9: a standalone "Bare." sentence strips the single non-user character', () => {
    let state = emptyState();
    state.scene.location = 'steam-filled bathroom';
    state.scene.present = ['Abby', 'you (John)'];
    charOutfit(state, 'Abby', [{ name: 'sleep shirt', states: ['thin fabric', 'damp from steam'] }]);
    const text = 'I step back just enough to look at her. Bare. Dark hair plastered to her cheeks, shoulders wet.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'John' }], 7);
    const outfit = ops.find(o => o.op === 'set_outfit' && o.entity === 'Abby');
    assert.ok(outfit && Array.isArray(outfit.items) && outfit.items.length === 0, JSON.stringify(ops));
});

await test('V10: a worn-garment reinstatement merges states, never erases them', () => {
    let state = emptyState();
    state.scene.location = 'steam-filled bathroom';
    state.scene.present = ['Abby', 'you (John)'];
    charOutfit(state, 'Abby', [{ name: 'sleep shirt', states: ['thin fabric', 'damp from steam', 'clinging to her skin', 'outlining curves'] }]);
    const text = 'She knows you can feel it, that she is not wearing anything under that thin sleep shirt.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'Abby' }], 6);
    const outfit = ops.find(o => o.op === 'set_outfit' && o.entity === 'Abby');
    assert.ok(outfit, JSON.stringify(ops));
    const shirt = outfit.items.find(i => i.name === 'sleep shirt');
    assert.ok(shirt, JSON.stringify(outfit));
    assert.ok(shirt.states.includes('thin fabric') && shirt.states.includes('damp from steam') && shirt.states.includes('worn'), JSON.stringify(shirt));
});

await test('V11: a stored position-phrase location and a verb-phrase outfit clear on the next verification', () => {
    let state = emptyState();
    state.scene.location = 'steam-filled bathroom';
    state.scene.present = ['Abby', 'you (John)'];
    charLocation(state, 'you (John)', 'kneeling position in front of Abby, still in the steam-filled bathroom');
    charLocation(state, 'you (Lock)', 'inside the green room');
    state.characters['you (Lock)'].outfit = 'stretching and fixing his collar';
    const text = 'The water keeps running. Mara watches the steam curl around the tiles.';
    const { ops } = verifyLedgerAgainstText(state, [{ text, speaker: 'Mara' }], 9);
    const move = ops.find(o => o.op === 'move' && o.entity === 'you (John)');
    assert.ok(move && move.to === '', JSON.stringify(ops));
    const outfit = ops.find(o => o.op === 'set_outfit' && o.entity === 'you (Lock)');
    assert.ok(outfit && outfit.outfit === '', JSON.stringify(ops));
});

await test('V12: markItemsMentioned records the last message naming an item', () => {
    let state = emptyState();
    give(state, 'black parasol', 'Mara');
    give(state, 'brass key', 'Mara');
    markItemsMentioned(state, 'Mara sets down her parasol on a nearby table.', 8);
    assert.equal(state.items['black-parasol'].lastMentioned, 8);
    assert.equal(state.items['brass-key'].lastMentioned, undefined);
});

// ------------------------------------------------------------------
// S — scene line rendering.
// ------------------------------------------------------------------
await test('S1: the scene line does not double its preposition', () => {
    let state = emptyState();
    state.scene.location = 'inside the green room';
    state.scene.time = 'after the performance';
    state.scene.present = ['Mara'];
    charOutfit(state, 'Mara', [{ name: 'round spectacles', states: ['worn', 'askew', 'fogged'] }, { name: 'oversized grey festival t-shirt', states: ['worn', 'bunched'] }]);
    const line = renderSceneLine(state);
    assert.ok(line.startsWith('Right now inside the green room, after the performance'), line);
    assert.ok(!line.includes('in inside'), line);
    let state2 = emptyState();
    state2.scene.location = 'the green room';
    state2.scene.present = ['Mara'];
    charOutfit(state2, 'Mara', [{ name: 'round spectacles', states: ['worn'] }]);
    assert.ok(renderSceneLine(state2).startsWith('Right now in the green room'), renderSceneLine(state2));
});

// ------------------------------------------------------------------
// X — index.js source-level checks (cannot be imported in node).
// ------------------------------------------------------------------
await test('X1: recordViolations supersedes a re-extracted message\'s own advisories', () => {
    const src = readFileSync(new URL('./index.js', import.meta.url), 'utf-8');
    assert.ok(src.includes('Supersede on re-extraction'), 'supersede comment present');
    assert.ok(src.includes('storeRef.violations = storeRef.violations.filter(v => !(v.mesId === mesId && v.swipeId === swipeId))'), 'supersede filter present');
});

if (failures.length) {
    console.log(`\n${passed} passed, ${failures.length} failed`);
    for (const f of failures) console.log('  FAILED:', f.name, '-', String(f.err.message).split('\n')[0]);
    process.exit(1);
}
console.log(`\n${passed} passed, 0 failed`);
