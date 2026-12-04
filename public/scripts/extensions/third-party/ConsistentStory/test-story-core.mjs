// Node tests for Consistent Story's state core. Run: node test-story-core.mjs
import assert from 'node:assert';
import {
    emptyState, applyDelta, renderState, hashText, snapshotKey,
    firstMismatchIndex, truncateFrom, itemIdFromName,
    sortedSnapshotKeys, baseSnapshotKey, stepSnapshotKey,
    canStepSnapshot, snapshotLabel, stripUnsupportedSamplers,
    parseDeltaResponse, truncateLines, pruneBeyondLength, validateOp,
    HELP_TEXTS, helpIconHtml,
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

ok('picker keys sort numerically by message then swipe', () => {
    const snapshots = { '10:0': {}, '9:0': {}, '2:1': {}, '2:0': {}, '0:0': {} };
    assert.deepEqual(sortedSnapshotKeys(snapshots), ['0:0', '2:0', '2:1', '9:0', '10:0']);
    assert.deepEqual(sortedSnapshotKeys({}), []);
});

ok('base snapshot is the last committed snapshot on the selected path', () => {
    const messages = [{ mes: msg1, swipe_id: 0 }, { mes: msg2, swipe_id: 0 }];
    const snapshots = {
        '0:0': { failed: false },
        '1:0': { failed: false },
    };
    assert.equal(baseSnapshotKey(snapshots, messages), '1:0');
    // A failed tail snapshot is skipped — the base falls back to the
    // previous committed one (this is the one-behind rule).
    snapshots['1:0'].failed = true;
    assert.equal(baseSnapshotKey(snapshots, messages), '0:0');
    // All failed / none committed: no base.
    snapshots['0:0'].failed = true;
    assert.equal(baseSnapshotKey(snapshots, messages), null);
    assert.equal(baseSnapshotKey({}, messages), null);
    assert.equal(baseSnapshotKey(snapshots, []), null);
});

ok('base snapshot follows the selected swipe, not other swipes', () => {
    const alt = 'Mara stayed in the garden instead.';
    const messages = [{ mes: alt, swipe_id: 1 }, { mes: msg2, swipe_id: 0 }];
    const snapshots = {
        '0:0': { failed: false }, // not on the selected path
        '0:1': { failed: false },
        '1:0': { failed: true },
    };
    assert.equal(baseSnapshotKey(snapshots, messages), '0:1');
});

ok('prev/next stepping walks the sorted list and clamps at the ends', () => {
    const keys = ['0:0', '2:0', '2:1', '9:0'];
    assert.equal(stepSnapshotKey(keys, '2:0', -1), '0:0');
    assert.equal(stepSnapshotKey(keys, '2:0', 1), '2:1');
    assert.equal(stepSnapshotKey(keys, '0:0', -1), '0:0');
    assert.equal(stepSnapshotKey(keys, '9:0', 1), '9:0');
    assert.equal(stepSnapshotKey(keys, '5:0', 1), null);
    assert.equal(stepSnapshotKey([], '0:0', 1), null);
    assert.equal(canStepSnapshot(keys, '0:0', -1), false);
    assert.equal(canStepSnapshot(keys, '0:0', 1), true);
    assert.equal(canStepSnapshot(keys, '9:0', 1), false);
    assert.equal(canStepSnapshot(keys, '9:0', -1), true);
});

ok('picker label marks the base snapshot and keeps flags + preview', () => {
    const base = snapshotLabel({ mesId: 3, swipeId: 0 }, 'hello   world', { isBase: true });
    assert.equal(base, 'Msg 3 · swipe 0 — used for next reply — hello world…');
    const flagged = snapshotLabel({ mesId: 1, swipeId: 2, editedByUser: true, failed: true, stale: true }, 'x');
    assert.equal(flagged, 'Msg 1 · swipe 2 · edited by owner · FAILED · stale — x…');
    assert.ok(!snapshotLabel({ mesId: 1, swipeId: 0 }, 'x').includes('used for next reply'));
});

ok('sampler strip removes only the backend-rejected keys', () => {
    const params = { prompt: 'x', typical_p: 1, typical: 1, temperature: 1, top_p: 1 };
    assert.deepEqual(stripUnsupportedSamplers(params), ['typical_p', 'typical']);
    assert.deepEqual(params, { prompt: 'x', temperature: 1, top_p: 1 });
    assert.deepEqual(stripUnsupportedSamplers({ temperature: 1 }), []);
    assert.deepEqual(stripUnsupportedSamplers(null), []);
});

ok('extraction response parsing tolerates the live model shapes', () => {
    const clean = parseDeltaResponse('{"ops": [{"op": "move", "entity": "Mara", "to": "library", "evidence": "x"}]}');
    assert.equal(clean.ops[0].op, 'move');
    // The exact shape the live model returned 2026-12-03: code fence
    // plus the op name under "type" instead of "op".
    const live = parseDeltaResponse('```json\n{\n  "ops": [\n    {\n      "type": "give_item",\n      "item": "brass-key",\n      "holder": "Tom",\n      "evidence": "She handed the brass key to Tom"\n    }\n  ]\n}\n```');
    assert.equal(live.ops.length, 1);
    assert.equal(live.ops[0].op, 'give_item');
    assert.equal(live.ops[0].holder, 'Tom');
    // Prose around the JSON, and a bare ops array, both parse.
    assert.equal(parseDeltaResponse('Here you go: {"ops": []} done').ops.length, 0);
    assert.equal(parseDeltaResponse('[{"op": "add_fact", "text": "t", "evidence": "e"}]').ops[0].op, 'add_fact');
    // Garbage and wrong shapes stay null (extraction then marks failed).
    assert.equal(parseDeltaResponse('no json here'), null);
    assert.equal(parseDeltaResponse('{"ops": "nope"}'), null);
    assert.equal(parseDeltaResponse(''), null);
    assert.equal(parseDeltaResponse(null), null);
});

ok('base snapshot skips STALE snapshots (B3: stale edited state is not authoritative)', () => {
    const messages = [{ mes: msg1, swipe_id: 0 }, { mes: msg2, swipe_id: 0 }];
    const snapshots = {
        '0:0': { failed: false },
        '1:0': { failed: false, editedByUser: true, stale: true },
    };
    // Old code returned '1:0' — the stale snapshot derived from the
    // old version of the story would be injected as current state.
    assert.equal(baseSnapshotKey(snapshots, messages), '0:0');
    snapshots['0:0'].stale = true;
    assert.equal(baseSnapshotKey(snapshots, messages), null);
    // An editor save revalidates: stale cleared, eligible again.
    snapshots['1:0'].stale = false;
    assert.equal(baseSnapshotKey(snapshots, messages), '1:0');
});

ok('base snapshot can exclude the tail (B5: Continue must not inject the tail into itself)', () => {
    const messages = [{ mes: msg1, swipe_id: 0 }, { mes: msg2, swipe_id: 0 }];
    const snapshots = { '0:0': { failed: false }, '1:0': { failed: false } };
    assert.equal(baseSnapshotKey(snapshots, messages, { excludeTail: true }), '0:0');
    assert.equal(baseSnapshotKey(snapshots, messages.slice(0, 1), { excludeTail: true }), null);
    assert.equal(baseSnapshotKey(snapshots, messages), '1:0'); // normal send unchanged
});

ok('render truncation is line-wise with an explicit elision tail (B10)', () => {
    const lines = ['Scene: library', 'Mara: at library; holding: brass key', 'Open thread: the flooded cellar'];
    const out = truncateLines(lines, 40, 'more lines');
    const parts = out.split('\n');
    // No line is a cut fragment of a source line.
    for (const p of parts.slice(0, -1)) assert.ok(lines.includes(p), `fragment line: ${p}`);
    assert.match(parts[parts.length - 1], /^… \(\d+ more lines\)$/);
    assert.ok(out.length <= 40);
    assert.equal(parts[0], 'Scene: library'); // highest priority survives
    // Under the cap: untouched, no tail.
    assert.equal(truncateLines(lines, 500, 'more lines'), lines.join('\n'));
    // renderState: a long fact list elides whole facts and counts them.
    const state = emptyState();
    for (let i = 0; i < 8; i++) state.facts.push({ id: `f0-${i}`, text: `fact number ${i} with some length`, status: 'active' });
    const { cold } = renderState(state, { hotCap: 2000, coldCap: 80 });
    assert.ok(cold.length <= 80);
    assert.match(cold, /… \(\d+ more facts\)/);
    for (const line of cold.split('\n')) {
        assert.ok(line.startsWith('Fact: fact number') && line.endsWith('length') || line.startsWith('…'), `cut line: ${line}`);
    }
});

ok('evidence matching tolerates whitespace differences (B7)', () => {
    const text = 'Mara slipped\ninto   the library and\npicked up the brass key.';
    const { applied, rejected } = applyDelta(emptyState(), [
        { op: 'move', entity: 'Mara', to: 'library', evidence: 'Mara slipped into the library' },
    ], text, 0);
    assert.equal(rejected.length, 0);
    assert.equal(applied.length, 1);
    // Still rejects genuinely fabricated evidence.
    assert.ok(validateOp({ op: 'move', entity: 'Mara', to: 'moon', evidence: 'Mara flew away' }, emptyState(), text));
});

ok('per-op required fields are validated (B8: no "undefined" characters)', () => {
    const state = emptyState();
    assert.match(validateOp({ op: 'move', to: 'x', evidence: msg1.slice(0, 10) }, state, msg1), /entity/);
    assert.match(validateOp({ op: 'give_item', item: 'brass key', evidence: 'picked up the brass key' }, state, msg1), /holder/);
    assert.match(validateOp({ op: 'set_relationship', entity: 'Mara', evidence: msg1.slice(0, 10) }, state, msg1), /with/);
    assert.match(validateOp({ op: 'add_fact', evidence: msg1.slice(0, 10) }, state, msg1), /text/);
    const { state: after, rejected } = applyDelta(state, [
        { op: 'move', to: 'library', evidence: 'Mara slipped into the library' },
    ], msg1, 0);
    assert.equal(rejected.length, 1);
    assert.deepEqual(Object.keys(after.characters), []); // no "undefined" character minted
});

ok('fact and thread IDs carry their message index (B14)', () => {
    const { state } = applyDelta(emptyState(), [
        { op: 'add_fact', text: 'a fact', evidence: 'picked up the brass key' },
        { op: 'add_thread', text: 'a thread', evidence: 'picked up the brass key' },
    ], msg1, 7);
    assert.equal(state.facts[0].id, 'f7-1');
    assert.equal(state.threads[0].id, 't7-1');
});

ok('orphan snapshots beyond the chat length are pruned, edited kept stale (B11)', () => {
    const snapshots = {
        '0:0': { hash: 'a' },
        '1:0': { hash: 'b' },
        '2:0': { hash: 'c' },
        '3:0': { hash: 'd', editedByUser: true },
    };
    const out = pruneBeyondLength(snapshots, 2);
    assert.deepEqual(Object.keys(out).sort(), ['0:0', '1:0', '3:0']);
    assert.equal(out['3:0'].stale, true);
    assert.deepEqual(pruneBeyondLength(snapshots, 4), snapshots);
});

ok('item id normalisation is stable', () => {
    assert.equal(itemIdFromName('The Brass Key!'), 'the-brass-key');
});

ok('help texts cover every drawer control, short and plain (v1.3.0)', () => {
    const required = ['enabled', 'autoUpdate', 'hotTier', 'coldTier', 'positionDepthRole',
        'scan', 'sizeSection', 'hotMaxChars', 'coldMaxChars', 'extractLength', 'extractAttempts', 'status'];
    for (const key of required) {
        assert.equal(typeof HELP_TEXTS[key], 'string', `missing help text: ${key}`);
        assert.ok(HELP_TEXTS[key].length >= 40, `help text too thin: ${key}`);
        assert.ok(HELP_TEXTS[key].length <= 420, `help text too long for a tooltip: ${key}`);
    }
    // The two facts the owner asked about must be spelled out:
    // depth only applies in-chat, and attempts retry with a repair prompt.
    assert.match(HELP_TEXTS.positionDepthRole, /Depth only applies to In-chat/);
    assert.match(HELP_TEXTS.extractAttempts, /stricter format reminder/);
    assert.match(HELP_TEXTS.status, /Injecting Msg N/);
});

ok('help icon markup is the upstream circle-info + title pattern, escaped', () => {
    const html = helpIconHtml('enabled');
    assert.match(html, /^<div class="fa-solid fa-circle-info opacity50p cs_help" title="[^"]*"><\/div>$/);
    assert.equal(helpIconHtml('no-such-key'), '');
});

console.log(`\n${passed} tests passed`);
