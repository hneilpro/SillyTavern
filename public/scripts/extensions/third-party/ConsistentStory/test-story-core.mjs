// Node tests for Consistent Story's state core. Run: node test-story-core.mjs
import assert from 'node:assert';
import {
    emptyState, applyDelta, renderState, hashText, snapshotKey,
    firstMismatchIndex, truncateFrom, itemIdFromName,
} from './story-core.js';

let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log('ok -', name); };

const msg1 = 'Mara slipped into the library and picked up the brass key.';
const msg2 = 'She handed the brass key to Tom, who limped to the door.';

ok('give_item + move apply with verbatim evidence', () => {
    const { state, rejected } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'library', evidence: 'slipped into the library' },
        { op: 'move', entity: 'Mara', to: 'library', evidence: 'Mara slipped into the library' },
        { op: 'give_item', item: 'brass key', holder: 'Mara', evidence: 'picked up the brass key' },
    ], msg1, 0);
    assert.equal(rejected.length, 0);
    assert.equal(state.scene.location, 'library');
    assert.deepEqual(state.characters.Mara.holding, ['brass-key']);
    assert.equal(state.items['brass-key'].holder, 'Mara');
});

ok('op with fabricated evidence is rejected, state untouched', () => {
    const base = emptyState();
    const { state, applied, rejected } = applyDelta(base, [
        { op: 'move', entity: 'Mara', to: 'moon', evidence: 'Mara flew to the moon' },
    ], msg1, 0);
    assert.equal(applied.length, 0);
    assert.equal(rejected.length, 1);
    assert.equal(state.characters.Mara, undefined);
});

ok('single-holder invariant: handing over strips the previous holder', () => {
    const first = applyDelta(emptyState(), [
        { op: 'give_item', item: 'brass key', holder: 'Mara', evidence: 'picked up the brass key' },
    ], msg1, 0).state;
    const second = applyDelta(first, [
        { op: 'give_item', item: 'brass key', holder: 'Tom', evidence: 'handed the brass key to Tom' },
        { op: 'set_condition', entity: 'Tom', condition: 'limping', evidence: 'who limped to the door' },
    ], msg2, 1).state;
    assert.deepEqual(second.characters.Mara.holding, []);
    assert.deepEqual(second.characters.Tom.holding, ['brass-key']);
    assert.equal(second.characters.Tom.condition, 'limping');
});

ok('render produces hot tier with scene + holding, facts in cold tier', () => {
    const { state } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'library', evidence: 'slipped into the library' },
        { op: 'give_item', item: 'brass key', holder: 'Mara', evidence: 'picked up the brass key' },
        { op: 'add_fact', text: 'The library floods at high tide', evidence: 'slipped into the library' },
    ], msg1, 0);
    const { hot, cold } = renderState(state);
    assert.match(hot, /Scene: library/);
    assert.match(hot, /Mara: .*brass key/);
    assert.match(cold, /Fact: The library floods/);
    assert.ok(!hot.includes('Fact:'));
});

ok('hash + mismatch scan detects an edited earlier message', () => {
    const snapshots = {
        [snapshotKey(0, 0)]: { hash: hashText(msg1), parent: null },
        [snapshotKey(1, 0)]: { hash: hashText(msg2), parent: snapshotKey(0, 0) },
    };
    const messages = [{ mes: msg1, swipe_id: 0 }, { mes: msg2, swipe_id: 0 }];
    assert.equal(firstMismatchIndex(snapshots, messages), -1);
    const edited = [{ mes: msg1 + ' Suddenly, a bell rang.', swipe_id: 0 }, { mes: msg2, swipe_id: 0 }];
    assert.equal(firstMismatchIndex(snapshots, edited), 0);
});

ok('swipe switch re-parents: snapshot for swipe 1 of msg 0 mismatches parent chain at msg 1', () => {
    const alt = 'Mara stayed in the garden instead.';
    const snapshots = {
        [snapshotKey(0, 1)]: { hash: hashText(alt), parent: null },
        [snapshotKey(1, 0)]: { hash: hashText(msg2), parent: snapshotKey(0, 0) },
    };
    const messages = [{ mes: alt, swipe_id: 1 }, { mes: msg2, swipe_id: 0 }];
    assert.equal(firstMismatchIndex(snapshots, messages), 1);
});

ok('truncate drops later snapshots but keeps owner-edited ones flagged stale', () => {
    const snapshots = {
        '0:0': { hash: 'a', parent: null },
        '1:0': { hash: 'b', parent: '0:0' },
        '2:0': { hash: 'c', parent: '1:0', editedByUser: true },
        '3:0': { hash: 'd', parent: '2:0' },
    };
    const out = truncateFrom(snapshots, 1);
    assert.deepEqual(Object.keys(out).sort(), ['0:0', '2:0']);
    assert.equal(out['2:0'].stale, true);
});

ok('item id normalisation is stable', () => {
    assert.equal(itemIdFromName('The Brass Key!'), 'the-brass-key');
});

console.log(`\n${passed} tests passed`);
