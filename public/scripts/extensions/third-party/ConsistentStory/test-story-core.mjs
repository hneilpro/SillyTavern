// Node tests for Consistent Story's state core. Run: node test-story-core.mjs
import assert from 'node:assert';
import {
    emptyState, applyDelta, renderState, renderSceneLine, panelSceneView, hashText, snapshotKey,
    firstMismatchIndex, truncateFrom, itemIdFromName,
    sortedSnapshotKeys, baseSnapshotKey, stepSnapshotKey,
    canStepSnapshot, snapshotLabel, stripUnsupportedSamplers,
    parseDeltaResponse, truncateLines, pruneBeyondLength, pruneDeadSwipes, validateOp,
    HELP_TEXTS, helpIconHtml,
    replayDelta, reconstructState, descendantKeys, migrateSnapshotIndex,
    planExtractionBatches, renderColdTier, clipText, isCheckpointDepth,
    normalizeState, NOTE_MAX_COUNT, NOTE_MAX_CHARS,
    SNAPSHOT_VERSION, looksLikeMovementPhrase, deterministicLockedViolations,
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
        { op: 'add_fact', text: 'Mara picked up the brass key in the library', evidence: 'picked up the brass key' },
    ], msg1, 0);
    const { hot, cold } = renderState(state);
    assert.match(hot, /Scene: library/);
    assert.match(hot, /Mara: .*brass key/);
    assert.match(cold, /Fact: Mara picked up the brass key/);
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
    // renderState: a long fact list compacts within the cold cap —
    // whole verbatim facts, prefix clips in the fold, and an explicit
    // omission marker. (v1.4.0 supersedes the B10 slice-tail for the
    // cold tier with deterministic compaction; truncateLines above
    // still governs the hot tier.)
    const state = emptyState();
    for (let i = 0; i < 8; i++) state.facts.push({ id: `f0-${i}`, text: `fact number ${i} with some length`, status: 'active' });
    const { cold } = renderState(state, { hotCap: 2000, coldCap: 80 });
    assert.ok(cold.length <= 80);
    for (const line of cold.split('\n')) {
        if (line.startsWith('Fact: ')) {
            assert.ok(line.endsWith('length'), `cut verbatim line: ${line}`);
        } else {
            assert.match(line, /^Earlier facts \(folded\): /);
            assert.ok(line.includes('fact number 0'), 'fold lost the earliest fact');
        }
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
        { op: 'add_fact', text: 'the brass key', evidence: 'picked up the brass key' },
        { op: 'add_thread', text: 'the brass key', evidence: 'picked up the brass key' },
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
        'scan', 'sizeSection', 'hotMaxChars', 'coldMaxChars', 'extractLength', 'extractAttempts', 'status',
        'sceneSection', 'sceneTracking', 'sceneInject', 'scenePanelBtn'];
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

// ---------- v1.4.0: delta storage (B9) ----------

// Build a full-copy chain (the v1.3.0 storage shape) from scripted
// extractions, including a swipe branch, a failed snapshot and a
// system pass-through — the shapes reconstruction must reproduce.
function buildFullChain() {
    const texts = [
        'Mara slipped into the library and picked up the brass key.',
        'She handed the brass key to Tom, who limped to the door.',
        'Tom set the brass key down at the harbour as the light changed.',
        'Mara swore to find who moved the harbour chain.',
    ];
    const opsList = [
        [
            { op: 'set_scene', location: 'library', evidence: 'slipped into the library' },
            { op: 'give_item', item: 'brass key', holder: 'Mara', evidence: 'picked up the brass key' },
        ],
        [
            { op: 'give_item', item: 'brass key', holder: 'Tom', evidence: 'handed the brass key to Tom' },
            { op: 'set_condition', entity: 'Tom', condition: 'limping', evidence: 'who limped to the door' },
        ],
        [
            { op: 'drop_item', item: 'brass key', location: 'the harbour', evidence: 'set the brass key down at the harbour' },
        ],
        [
            { op: 'add_thread', text: 'find who moved the harbour chain', evidence: 'swore to find who moved the harbour chain' },
        ],
    ];
    const snaps = {};
    let state = emptyState();
    for (let i = 0; i < texts.length; i++) {
        const res = applyDelta(state, opsList[i], texts[i], i);
        state = res.state;
        snaps[snapshotKey(i, 0)] = {
            v: 1, mesId: i, swipeId: 0, hash: hashText(texts[i]),
            parent: i === 0 ? null : snapshotKey(i - 1, 0),
            delta: { ops: res.applied }, state, failed: false, editedByUser: false,
        };
    }
    // Swipe branch: message 1, swipe 1 — a different continuation of 0:0.
    const altText = 'She kept the brass key and slipped out to the garden.';
    const alt = applyDelta(snaps['0:0'].state, [
        { op: 'move', entity: 'Mara', to: 'garden', evidence: 'slipped out to the garden' },
    ], altText, 1);
    snaps['1:1'] = {
        v: 1, mesId: 1, swipeId: 1, hash: hashText(altText), parent: '0:0',
        delta: { ops: alt.applied }, state: alt.state, failed: false, editedByUser: false,
    };
    // Failed snapshot on message 4: state stays at the parent state.
    snaps['4:0'] = {
        v: 1, mesId: 4, swipeId: 0, hash: hashText('anything'), parent: '3:0',
        delta: null, state: snaps['3:0'].state, failed: true, editedByUser: false,
    };
    // Pass-through on message 5 (system message): same state again.
    snaps['5:0'] = {
        v: 1, mesId: 5, swipeId: 0, hash: hashText('system'), parent: '4:0',
        delta: null, state: snaps['3:0'].state, failed: false, editedByUser: false, passthrough: true,
    };
    return { snaps, texts };
}

// Convert a full-copy index to the v2 storage form the way the writer
// does: keep state only on checkpoints (depth % interval) and edits.
function toDeltaForm(snaps) {
    const out = {};
    const depthOf = (key) => {
        let d = 0; let cur = snaps[key];
        while (cur && cur.parent != null) { d++; cur = snaps[cur.parent]; }
        return d;
    };
    for (const [key, snap] of Object.entries(snaps)) {
        const depth = depthOf(key);
        const next = { ...snap, v: SNAPSHOT_VERSION, depth };
        if (!snap.editedByUser && !isCheckpointDepth(depth)) delete next.state;
        out[key] = next;
    }
    return out;
}

ok('replayDelta reproduces applyDelta exactly (no re-validation)', () => {
    const base = applyDelta(emptyState(), [
        { op: 'give_item', item: 'brass key', holder: 'Mara', evidence: 'picked up the brass key' },
    ], msg1, 0).state;
    const ops = [
        { op: 'give_item', item: 'brass key', holder: 'Tom', evidence: 'handed the brass key to Tom' },
        { op: 'set_condition', entity: 'Tom', condition: 'limping', evidence: 'who limped to the door' },
        { op: 'add_fact', text: 'the brass key', evidence: 'handed the brass key to Tom' },
    ];
    const viaApply = applyDelta(base, ops, msg2, 1).state;
    const viaReplay = replayDelta(base, ops, 1);
    assert.deepEqual(viaReplay, viaApply);
    // Unknown ops are skipped, never half-applied.
    const withJunk = replayDelta(base, [{ op: 'nonsense' }, null, ops[0]], 1);
    assert.equal(withJunk.items['brass-key'].holder, 'Tom');
});

ok('reconstruction from delta form deep-equals the full-copy states (branches, failed, pass-through)', () => {
    const { snaps } = buildFullChain();
    const delta = toDeltaForm(snaps);
    // Sanity: the conversion really did strip states somewhere.
    assert.ok(Object.values(delta).some(s => !('state' in s)), 'expected some delta-only snapshots');
    for (const [key, snap] of Object.entries(snaps)) {
        assert.deepEqual(reconstructState(delta, key), snap.state, `state mismatch at ${key}`);
    }
    // The branch reconstructed from the shared parent, not the main line.
    assert.equal(reconstructState(delta, '1:1').characters.Mara.location, 'garden');
    assert.equal(reconstructState(delta, '1:0').characters.Mara.location, '');
});

ok('reconstruction is bounded by the checkpoint interval and exact at the edges', () => {
    // A 60-message linear chain of tiny deltas.
    const snaps = {};
    let state = emptyState();
    for (let i = 0; i < 60; i++) {
        const text = `Mara moved to room ${i} and noted it.`;
        const res = applyDelta(state, [{ op: 'move', entity: 'Mara', to: `room ${i}`, evidence: 'Mara moved to room' }], text, i);
        state = res.state;
        snaps[snapshotKey(i, 0)] = {
            v: 2, mesId: i, swipeId: 0, hash: hashText(text), parent: i === 0 ? null : snapshotKey(i - 1, 0),
            delta: { ops: res.applied }, state, failed: false, editedByUser: false, depth: i,
        };
    }
    const delta = toDeltaForm(snaps);
    // Checkpoints at depths 0, 25, 50 keep state; 24/26/49 do not.
    assert.ok('state' in delta['0:0'] && 'state' in delta['25:0'] && 'state' in delta['50:0']);
    assert.ok(!('state' in delta['24:0']) && !('state' in delta['26:0']) && !('state' in delta['49:0']));
    for (const key of Object.keys(snaps)) {
        assert.deepEqual(reconstructState(delta, key), snaps[key].state, `edge mismatch at ${key}`);
    }
    // Broken chains return null, never a partial state — but only for
    // the segment that actually routes through the missing link: keys
    // anchored at the depth-50 checkpoint never touch 30:0.
    const broken = { ...delta };
    delete broken['30:0'];
    assert.equal(reconstructState(broken, '49:0'), null);
    assert.deepEqual(reconstructState(broken, '59:0'), snaps['59:0'].state);
    assert.equal(reconstructState(delta, '99:0'), null);
    assert.equal(reconstructState(null, '0:0'), null);
    const cyclic = { '0:0': { mesId: 0, parent: '1:0', delta: { ops: [] } }, '1:0': { mesId: 1, parent: '0:0', delta: { ops: [] } } };
    assert.equal(reconstructState(cyclic, '0:0'), null);
});

ok('owner edit semantics: materialised descendants keep their pre-edit states (v1.3.0 parity)', () => {
    const { snaps } = buildFullChain();
    const delta = toDeltaForm(snaps);
    // The editor flow: materialise descendants of 1:0 BEFORE the edit.
    const descendants = descendantKeys(delta, '1:0');
    assert.deepEqual(descendants.sort(), ['2:0', '3:0', '4:0', '5:0']);
    for (const k of descendants) {
        if (!delta[k].state) delta[k] = { ...delta[k], state: reconstructState(delta, k) };
    }
    const preEdit2 = reconstructState(delta, '2:0');
    const editedState = { ...emptyState(), scene: { location: 'owner rewrite', time: '', present: [] } };
    delta['1:0'] = { ...delta['1:0'], state: editedState, editedByUser: true, stale: false };
    // The edited snapshot reads back as the edit…
    assert.deepEqual(reconstructState(delta, '1:0'), editedState);
    // …and its descendants still read as their pre-edit states, exactly
    // as the full-copy format behaved.
    assert.deepEqual(reconstructState(delta, '2:0'), preEdit2);
    assert.deepEqual(reconstructState(delta, '2:0'), snaps['2:0'].state);
});

ok('migration v1 -> v2 is lossless and idempotent', () => {
    const { snaps } = buildFullChain();
    const migrated = migrateSnapshotIndex(snaps);
    assert.deepEqual(Object.keys(migrated).sort(), Object.keys(snaps).sort());
    for (const [key, snap] of Object.entries(snaps)) {
        assert.deepEqual(reconstructState(migrated, key), snap.state, `migration lost state at ${key}`);
    }
    assert.equal(migrated['0:0'].depth, 0);
    assert.equal(migrated['3:0'].depth, 3);
    assert.equal(migrated['1:1'].depth, 1);
    // Message-0 snapshots (parent null) are genesis checkpoints: state kept.
    assert.ok('state' in migrated['0:0']);
    // Idempotent: migrating the migrated index changes nothing.
    assert.deepEqual(migrateSnapshotIndex(migrated), migrated);
    // An owner-edited v1 snapshot keeps its state through migration.
    const withEdit = buildFullChain().snaps;
    withEdit['2:0'] = { ...withEdit['2:0'], editedByUser: true };
    const migratedEdit = migrateSnapshotIndex(withEdit);
    assert.ok('state' in migratedEdit['2:0']);
    assert.deepEqual(reconstructState(migratedEdit, '2:0'), withEdit['2:0'].state);
});

// ---------- v1.4.0: extraction coalescing plan (B16) ----------

ok('batch plan coalesces a contiguous burst into one call', () => {
    const messages = Array.from({ length: 8 }, (_, i) => ({ mes: `message ${i}`, swipe_id: 0, is_user: i % 2 === 0 }));
    assert.deepEqual(planExtractionBatches([1, 2, 3, 4, 5], messages, {}), [{ type: 'batch', mesIds: [1, 2, 3, 4, 5] }]);
    assert.deepEqual(planExtractionBatches([3], messages, {}), [{ type: 'single', mesId: 3 }]);
    // Unsorted + duplicated input is normalised.
    assert.deepEqual(planExtractionBatches([5, 3, 4, 3], messages, {}), [{ type: 'batch', mesIds: [3, 4, 5] }]);
    // A gap splits the plan.
    assert.deepEqual(planExtractionBatches([1, 2, 5], messages, {}), [
        { type: 'batch', mesIds: [1, 2] }, { type: 'single', mesId: 5 },
    ]);
});

ok('batch plan splits at system messages, empty texts and owner-edited snapshots', () => {
    const messages = Array.from({ length: 8 }, (_, i) => ({ mes: `message ${i}`, swipe_id: 0 }));
    messages[3] = { mes: 'system note', swipe_id: 0, is_system: true };
    messages[6] = { mes: '   ', swipe_id: 0 };
    const snaps = { '5:0': { editedByUser: true } };
    const plan = planExtractionBatches([1, 2, 3, 4, 5, 6, 7], messages, snaps);
    assert.deepEqual(plan, [
        { type: 'batch', mesIds: [1, 2] },
        { type: 'single', mesId: 3 },
        { type: 'single', mesId: 4 },
        { type: 'single', mesId: 5 },
        { type: 'single', mesId: 6 },
        { type: 'single', mesId: 7 },
    ]);
});

// ---------- v1.4.0: cold-tier compaction (long-story survival) ----------

function factState(facts, extra = {}) {
    const s = emptyState();
    s.facts = facts.map((text, i) => ({ id: `f0-${i + 1}`, text, evidenceMsg: 0, status: 'active' }));
    return { ...s, ...extra };
}

ok('clipText clips at a word boundary and never invents text', () => {
    const src = 'the harbour chain was forged in one night by the guild smiths';
    const clipped = clipText(src, 30);
    assert.ok(clipped.endsWith('…'));
    assert.ok(src.startsWith(clipped.slice(0, -1)));
    assert.ok(clipped.length <= 31);
    assert.equal(clipText('short fact', 30), 'short fact');
});

ok('cold tier under budget renders every fact verbatim (fast path unchanged)', () => {
    const s = factState(['the bell rings at mist', 'the vault floods each spring']);
    s.facts.push({ id: 'f0-9', text: 'an old settled matter', evidenceMsg: 0, status: 'resolved' });
    const cold = renderColdTier(s, 1200);
    assert.match(cold, /Fact: the bell rings at mist/);
    assert.match(cold, /Fact: the vault floods each spring/);
    assert.ok(cold.length <= 1200);
});

ok('cold tier compaction: budget holds, span survives, nothing invented', () => {
    const facts = [];
    for (let i = 0; i < 60; i++) facts.push(`ledger fact number ${i} about the harbour works and the guild stores`);
    const s = factState(facts);
    const cold = renderColdTier(s, 400);
    assert.ok(cold.length <= 400, `over budget: ${cold.length}`);
    // The earliest fact is never silently dropped: its clip opens the fold.
    const foldAt = cold.indexOf('Earlier facts (folded): ');
    assert.ok(foldAt !== -1, 'expected a fold line');
    assert.ok(cold.slice(foldAt).includes('ledger fact number 0'), 'earliest fact missing from the fold');
    // Every fragment shown is a verbatim fact or a prefix clip of one.
    for (const line of cold.split('\n')) {
        if (line.startsWith('Fact: ')) {
            assert.ok(facts.includes(line.slice(6)), `invented verbatim line: ${line}`);
        } else if (line.startsWith('Earlier facts (folded): ')) {
            for (const part of line.slice(24).split('; ')) {
                if (part.startsWith('… (')) continue; // the omission marker
                const bare = part.replace(/…$/, '');
                assert.ok(facts.some(f => f.startsWith(bare)), `fold fragment not a fact prefix: ${part}`);
            }
        }
    }
});

ok('cold tier prefers scene-relevant facts for the verbatim slots', () => {
    const facts = [];
    for (let i = 0; i < 30; i++) facts.push(`unrelated old fact ${i} about distant places and other people`);
    facts.push('Mara holds the tide chart now'); // newest + relevant
    const s = factState(facts, { scene: { location: 'the harbour', time: '', present: ['Mara'] } });
    s.characters = { Mara: { location: 'the harbour', condition: '', holding: [], relationships: {} } };
    const cold = renderColdTier(s, 300);
    assert.ok(cold.length <= 300);
    assert.match(cold, /Fact: Mara holds the tide chart now/);
    // An unrelated old fact only appears folded (clipped), not verbatim.
    assert.ok(!cold.includes('Fact: unrelated old fact 0'));
    assert.ok(cold.includes('Earlier facts (folded):'));
});

ok('resolved facts fold when there is room, count when there is not', () => {
    const s = factState(['one active fact']);
    for (let i = 0; i < 5; i++) s.facts.push({ id: `f1-${i}`, text: `resolved matter ${i} closed`, evidenceMsg: 1, status: 'resolved' });
    const roomy = renderColdTier(s, 1200);
    assert.match(roomy, /Resolved \(folded\): resolved matter 0 closed/);
    const tight = renderColdTier(s, 60);
    assert.ok(tight.length <= 60);
    assert.ok(!tight.includes('Resolved (folded)'));
});

ok('snapshot label flags a batched (coalesced) snapshot', () => {
    const label = snapshotLabel({ mesId: 2, swipeId: 0, coalesced: true }, 'x');
    assert.equal(label, 'Msg 2 · swipe 0 · batched — x…');
});

// ---------- v1.5.0: scene state (outfits + scene objects) ----------

const outfitMsg = 'Mara arrived at the harbour wearing a crimson velvet dress, the lighthouse lamp room behind her.';
const outfitMsgB = 'Mara arrived at the harbour wearing oilskin trousers and a sou\'wester, the lighthouse lamp room behind her.';

ok('set_outfit applies with evidence; set_scene objects replaces the list', () => {
    const { state, rejected } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'the harbour', present: ['Mara'], objects: ['brass lantern', 'oak chart table'], evidence: 'arrived at the harbour' },
        { op: 'set_outfit', entity: 'Mara', outfit: 'a crimson velvet dress', evidence: 'wearing a crimson velvet dress' },
    ], outfitMsg, 0);
    assert.equal(rejected.length, 0);
    assert.equal(state.characters.Mara.outfit, 'a crimson velvet dress');
    assert.deepEqual(state.scene.objects, ['brass lantern', 'oak chart table']);
    // A later set_scene replaces the objects wholesale (full current list).
    const next = applyDelta(state, [
        { op: 'set_scene', objects: ['brass lantern'], evidence: 'the lighthouse lamp room behind her' },
    ], outfitMsg, 1);
    assert.deepEqual(next.state.scene.objects, ['brass lantern']);
    // Non-string / blank entries are filtered, never stored.
    const junk = applyDelta(state, [
        { op: 'set_scene', objects: ['rope coil', 42, '  ', null], evidence: 'arrived at the harbour' },
    ], outfitMsg, 1);
    assert.deepEqual(junk.state.scene.objects, ['rope coil']);
});

ok('set_outfit validation: entity + outfit required, evidence gated (B8 pattern)', () => {
    const state = emptyState();
    assert.match(validateOp({ op: 'set_outfit', outfit: 'x', evidence: 'wearing a crimson velvet dress' }, state, outfitMsg), /entity/);
    assert.match(validateOp({ op: 'set_outfit', entity: 'Mara', evidence: 'wearing a crimson velvet dress' }, state, outfitMsg), /outfit/);
    const { applied, rejected } = applyDelta(state, [
        { op: 'set_outfit', entity: 'Mara', outfit: 'a silver spacesuit', evidence: 'wearing a silver spacesuit' },
    ], outfitMsg, 0);
    assert.equal(applied.length, 0);
    assert.equal(rejected.length, 1);
    assert.equal(state.characters.Mara, undefined); // fabricated outfit minted nobody
});

ok('SWIPE ISOLATION: two swipes of one message hold two different scene states; switching restores each exactly', () => {
    // Base: message 0 puts Mara at the harbour (no outfit yet).
    const base = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'the harbour', present: ['Mara'], evidence: 'arrived at the harbour' },
    ], outfitMsg, 0).state;
    // Message 1, swipe 0: the crimson dress variant.
    const swipeA = applyDelta(base, [
        { op: 'set_outfit', entity: 'Mara', outfit: 'a crimson velvet dress', evidence: 'wearing a crimson velvet dress' },
    ], outfitMsg, 1);
    // Message 1, swipe 1: the oilskins variant, extracted from the SAME base.
    const swipeB = applyDelta(base, [
        { op: 'set_outfit', entity: 'Mara', outfit: 'oilskin trousers and a sou\'wester', evidence: 'wearing oilskin trousers' },
    ], outfitMsgB, 1);
    const snaps = {
        '0:0': { v: 2, mesId: 0, swipeId: 0, hash: hashText(outfitMsg), parent: null, delta: { ops: [] }, state: base, failed: false, editedByUser: false, depth: 0 },
        '1:0': { v: 2, mesId: 1, swipeId: 0, hash: hashText(outfitMsg), parent: '0:0', delta: { ops: swipeA.applied }, failed: false, editedByUser: false, depth: 1 },
        '1:1': { v: 2, mesId: 1, swipeId: 1, hash: hashText(outfitMsgB), parent: '0:0', delta: { ops: swipeB.applied }, failed: false, editedByUser: false, depth: 1 },
    };
    const stateA = reconstructState(snaps, '1:0');
    const stateB = reconstructState(snaps, '1:1');
    assert.equal(stateA.characters.Mara.outfit, 'a crimson velvet dress');
    assert.equal(stateB.characters.Mara.outfit, 'oilskin trousers and a sou\'wester');
    assert.notDeepEqual(stateA, stateB);
    // Switching back and forth restores each exactly — reconstruction
    // is per-swipe and neither variant contaminates the other.
    assert.deepEqual(reconstructState(snaps, '1:0'), stateA);
    assert.deepEqual(reconstructState(snaps, '1:1'), stateB);
    assert.deepEqual(reconstructState(snaps, '1:0'), stateA);
    // The base for (re)generating message 1 — tail excluded — is the
    // snapshot from BEFORE the message, identical whichever swipe is
    // selected: no variant's facts can leak into a replacement.
    for (const swipeId of [0, 1]) {
        const messages = [{ mes: outfitMsg, swipe_id: 0 }, { mes: swipeId === 0 ? outfitMsg : outfitMsgB, swipe_id: swipeId }];
        assert.equal(baseSnapshotKey(snaps, messages, { excludeTail: true }), '0:0');
    }
    // And without the exclusion the base follows the SELECTED swipe —
    // the panel/injection view of the variant the owner is reading.
    assert.equal(baseSnapshotKey(snaps, [{ mes: outfitMsg, swipe_id: 0 }, { mes: outfitMsg, swipe_id: 0 }]), '1:0');
    assert.equal(baseSnapshotKey(snaps, [{ mes: outfitMsg, swipe_id: 0 }, { mes: outfitMsgB, swipe_id: 1 }]), '1:1');
});

ok('scene state survives delta+checkpoint reconstruction identical to full state (30-message chain)', () => {
    const snaps = {};
    let state = emptyState();
    for (let i = 0; i < 30; i++) {
        const text = `Mara, wearing outfit number ${i}, crossed the harbour square past the rope coil.`;
        const res = applyDelta(state, [
            { op: 'set_outfit', entity: 'Mara', outfit: `outfit number ${i}`, evidence: `wearing outfit number ${i}` },
            { op: 'set_scene', objects: [`rope coil`, `cart ${i}`], evidence: 'past the rope coil' },
        ], text, i);
        assert.equal(res.rejected.length, 0);
        state = res.state;
        snaps[snapshotKey(i, 0)] = {
            v: 2, mesId: i, swipeId: 0, hash: hashText(text), parent: i === 0 ? null : snapshotKey(i - 1, 0),
            delta: { ops: res.applied }, state, failed: false, editedByUser: false, depth: i,
        };
    }
    const delta = toDeltaForm(snaps);
    assert.ok(!('state' in delta['17:0']), 'mid-chain snapshot should be delta-only');
    for (const key of Object.keys(snaps)) {
        assert.deepEqual(reconstructState(delta, key), snaps[key].state, `scene state mismatch at ${key}`);
    }
    const final = reconstructState(delta, '29:0');
    assert.equal(final.characters.Mara.outfit, 'outfit number 29');
    assert.deepEqual(final.scene.objects, ['rope coil', 'cart 29']);
});

ok('renderSceneLine: outfits, location, objects — and empty when nothing is known', () => {
    assert.equal(renderSceneLine(null), '');
    assert.equal(renderSceneLine(emptyState()), '');
    const { state } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'the harbour', time: 'dusk', present: ['Mara', 'Tom'], objects: ['brass lantern'], evidence: 'arrived at the harbour' },
        { op: 'set_outfit', entity: 'Mara', outfit: 'a crimson velvet dress', evidence: 'wearing a crimson velvet dress' },
        { op: 'move', entity: 'Tom', to: 'the lighthouse', evidence: 'the lighthouse lamp room behind her' },
    ], outfitMsg, 0);
    const withTom = applyDelta(state, [
        { op: 'set_outfit', entity: 'Tom', outfit: 'a keeper\'s uniform', evidence: 'Tom wore a keeper\'s uniform by the lamp.' },
    ], 'Tom wore a keeper\'s uniform by the lamp.', 1).state;
    const line = renderSceneLine(withTom);
    assert.match(line, /^Right now in the harbour, dusk — /);
    assert.ok(line.includes('Mara is wearing a crimson velvet dress'));
    assert.ok(line.includes('Tom is wearing a keeper\'s uniform (at the lighthouse)')); // elsewhere annotated
    assert.ok(line.includes('in the scene: brass lantern'));
    // A dropped tracked item joins the scene objects. The drop is
    // grounded in the message (v1.13.93): the message names the
    // key it sets down — an ungrounded drop of an item in neither
    // the ledger, an outfit, nor the text is rejected.
    const dropped = applyDelta(withTom, [
        { op: 'drop_item', item: 'brass key', location: 'the harbour', evidence: 'Tom set the brass key down by the lamp.' },
    ], 'Tom set the brass key down by the lamp.', 1).state;
    assert.ok(renderSceneLine(dropped).includes('brass key'));
});

ok('renderState scene line: first hot line, off by default, counts against the hot budget', () => {
    const { state } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'the harbour', present: ['Mara'], evidence: 'arrived at the harbour' },
        { op: 'set_outfit', entity: 'Mara', outfit: 'a crimson velvet dress', evidence: 'wearing a crimson velvet dress' },
    ], outfitMsg, 0);
    const off = renderState(state);
    assert.ok(!off.hot.includes('Right now'), 'scene line must be opt-in at the core level');
    const on = renderState(state, { sceneLine: true });
    assert.ok(on.hot.split('\n')[0].startsWith('Right now in the harbour'));
    // Tiny budget: the whole hot tier still fits, scene line clipped whole-word.
    const tight = renderState(state, { sceneLine: true, hotCap: 60 });
    assert.ok(tight.hot.length <= 60, `hot over budget: ${tight.hot.length}`);
});

ok('panelSceneView shapes the panel: present first, elsewhere flagged, loose items listed', () => {
    assert.equal(panelSceneView(null), null);
    const { state } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'the harbour', time: 'dusk', present: ['Mara'], objects: ['brass lantern'], evidence: 'arrived at the harbour' },
        { op: 'set_outfit', entity: 'Mara', outfit: 'a crimson velvet dress', evidence: 'wearing a crimson velvet dress' },
    ], outfitMsg, 0);
    // Give Mara the brass key with a message that names it
    // (grounding, v1.13.93): a give_item for an item in neither
    // the ledger nor the message is an ungrounded addition.
    const withKey = applyDelta(state, [
        { op: 'give_item', item: 'brass key', holder: 'Mara', evidence: 'Mara took the brass key from the hook.' },
    ], 'Mara took the brass key from the hook.', 0).state;
    const view = panelSceneView(withKey);
    assert.equal(view.location, 'the harbour');
    assert.equal(view.time, 'dusk');
    assert.deepEqual(view.objects, ['brass lantern']);
    assert.equal(view.characters.length, 1);
    assert.equal(view.characters[0].name, 'Mara');
    assert.equal(view.characters[0].outfit, 'a crimson velvet dress');
    assert.equal(view.characters[0].elsewhere, false);
    assert.deepEqual(view.characters[0].holding, ['brass key']);
    // A character away from the scene is flagged elsewhere.
    const away = applyDelta(withKey, [
        { op: 'move', entity: 'Mara', to: 'the lighthouse', evidence: 'the lighthouse lamp room behind her' },
    ], outfitMsg, 1).state;
    assert.equal(panelSceneView(away).characters[0].elsewhere, true);
});

ok('pruneDeadSwipes removes recycled-slot snapshots, keeps live slots, edited kept stale', () => {
    const messages = [
        { mes: 'a', swipe_id: 0, swipes: ['a'] },
        { mes: 'b', swipe_id: 0, swipes: ['b', 'b-alt'] }, // slots 0 and 1 exist
    ];
    const snapshots = {
        '0:0': { hash: 'a' },
        '1:0': { hash: 'b' },
        '1:1': { hash: 'b-alt' },
        '1:2': { hash: 'deleted variant' },            // slot 2 was deleted — recycled-id hazard
        '1:3': { hash: 'edited', editedByUser: true }, // also dead, but the owner's edit is sticky
        '9:0': { hash: 'future' },                     // missing message: pruneBeyondLength's job
    };
    const out = pruneDeadSwipes(snapshots, messages);
    assert.deepEqual(Object.keys(out).sort(), ['0:0', '1:0', '1:1', '1:3', '9:0']);
    assert.equal(out['1:3'].stale, true);
    // A message with no swipes array counts as one slot.
    const noSwipes = pruneDeadSwipes({ '0:1': { hash: 'x' } }, [{ mes: 'a', swipe_id: 0 }]);
    assert.deepEqual(Object.keys(noSwipes), []);
});

ok('locationPhrase: positional locations render bare, place names get "at"', () => {
    const { state } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'the old observatory', time: 'dusk', present: ['Mara'], objects: [], evidence: 'arrived at the harbour' },
        { op: 'set_outfit', entity: 'Mara', outfit: 'a crimson velvet dress', evidence: 'wearing a crimson velvet dress' },
        { op: 'move', entity: 'Mara', to: 'by the oak chart table', evidence: 'stands by the oak chart table' },
    ], 'She stands by the oak chart table, wearing a crimson velvet dress, having arrived at the harbour.', 0);
    const line = renderSceneLine(state);
    assert.ok(line.includes('(by the oak chart table)'), line);
    assert.ok(!line.includes('at by'), line);
    const { hot } = renderState(state, { sceneLine: true });
    assert.ok(!hot.includes('at by'), hot);
    // A real place name still gets its "at".
    const moved = applyDelta(state, [
        { op: 'move', entity: 'Mara', to: 'the lighthouse', evidence: 'the lighthouse lamp room behind her' },
    ], 'the lighthouse lamp room behind her', 1).state;
    assert.ok(renderSceneLine(moved).includes('(at the lighthouse)'));
});

ok('set_outfit: a hedge instead of an outfit is dropped, a real outfit applies', () => {
    const msg = 'She stood in the doorway, saying nothing about clothes.';
    const hedged = applyDelta(emptyState(), [
        { op: 'set_outfit', entity: 'Mara', outfit: 'not specified, but visible and wearing enough to be present', evidence: 'stood in the doorway' },
    ], msg, 0);
    assert.equal(hedged.state.characters.Mara?.outfit ?? '', '');
    const real = applyDelta(hedged.state, [
        { op: 'set_outfit', entity: 'Mara', outfit: 'a green travelling cloak', evidence: 'stood in the doorway' },
    ], msg, 0);
    assert.equal(real.state.characters.Mara.outfit, 'a green travelling cloak');
    // A leading verb in the model's value is normalized away.
    const verbed = applyDelta(real.state, [
        { op: 'set_outfit', entity: 'Mara', outfit: 'wearing a silver ring', evidence: 'stood in the doorway' },
    ], msg, 0);
    assert.equal(verbed.state.characters.Mara.outfit, 'a silver ring');
});

ok('regression v1.6.1: outside → guard lets them through → inside; completed entry renders as do-not-replay', () => {
    // The live Hana failure, replayed at ledger level: the characters
    // start outside arguing with a guard, the guard lets them through,
    // and the next state must say INSIDE, with the guard left behind
    // and the blocked-entry thread closed — not still open.
    const outside = 'Hana is standing outside the venue in the rain, arguing with a security guard near the backstage door.';
    const through = 'The guard steps aside and unclips the velvet rope, gesturing Hana through. She hurries past the guard and through the backstage door into the hallway inside.';
    let state = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'outside the venue, near the backstage door', present: ['Hana', 'security guard', 'Lock'], evidence: 'standing outside the venue in the rain, arguing with a security guard near the backstage door' },
        { op: 'add_thread', text: 'Hana is being denied access despite having proper credentials', evidence: 'arguing with a security guard near the backstage door' },
    ], outside, 0).state;
    const before = renderState(state, { sceneLine: true }).hot;
    assert.match(before, /Scene: outside the venue/);
    assert.match(before, /Open thread: Hana is being denied access/);
    state = applyDelta(state, [
        { op: 'set_scene', location: 'inside the venue, hallway', present: ['Hana', 'Lock'], evidence: 'through the backstage door into the hallway inside' },
        { op: 'move', entity: 'Hana', to: 'inside the venue, hallway', evidence: 'She hurries past the guard and through the backstage door' },
        { op: 'resolve_thread', text: 'Hana is being denied access despite having proper credentials', evidence: 'The guard steps aside and unclips the velvet rope, gesturing Hana through' },
        { op: 'add_fact', text: 'Hana and Lock are inside the venue; Hana was let past the security guard — entry is finished', evidence: 'gesturing Hana through' },
    ], through, 1).state;
    assert.equal(state.scene.location, 'inside the venue, hallway');
    assert.ok(!state.scene.present.includes('security guard'), 'guard must be left behind in present');
    const { hot, cold } = renderState(state, { sceneLine: true });
    assert.match(hot, /Scene: inside the venue, hallway/);
    assert.ok(!/present:.*security guard/.test(hot), `guard still present in hot tier:\n${hot}`);
    assert.ok(!hot.includes('Open thread: Hana is being denied access'), 'resolved thread must not render as open');
    assert.match(hot, /Completed: Hana is being denied access.*do not replay/);
    assert.match(cold, /entry is finished/);
});

ok('regression v1.6.1: delete a scene-changing reply + edit the user message before it + regenerate', () => {
    // The owner's exact sequence: Hana's reply (which moved the scene
    // inside) is deleted, Lock's preceding message is edited, then a
    // new reply is generated. The deleted reply's ledger changes must
    // vanish, the edited message's OLD facts must vanish, the base
    // chosen for the new generation must be the last unaffected
    // snapshot, and the new reply builds on the rebuilt base.
    const m0 = 'Hana stands outside the venue in the rain, arguing with a security guard.';
    const m1old = 'Lock says the green room is stocked with blue towels.';
    const m1new = 'Lock says forget the towels, just get inside before soundcheck.';
    const m2 = 'Hana hurries through the backstage door into the hallway inside the venue.';
    const snap = (mesId, text, parent, delta, base) => {
        const { state } = applyDelta(base, delta, text, mesId);
        return { v: SNAPSHOT_VERSION, mesId, swipeId: 0, hash: hashText(text), parent, delta, state, failed: false, editedByUser: false, depth: mesId };
    };
    let snaps = {};
    const s0 = snap(0, m0, null, [
        { op: 'set_scene', location: 'outside the venue', present: ['Hana', 'security guard', 'Lock'], evidence: 'outside the venue in the rain, arguing with a security guard' },
    ], emptyState());
    snaps['0:0'] = s0;
    const s1 = snap(1, m1old, '0:0', [
        { op: 'add_fact', text: 'The green room is stocked with blue towels', evidence: 'the green room is stocked with blue towels' },
    ], s0.state);
    snaps['1:0'] = s1;
    const s2 = snap(2, m2, '1:0', [
        { op: 'set_scene', location: 'inside the venue, hallway', present: ['Hana', 'Lock'], evidence: 'through the backstage door into the hallway inside the venue' },
    ], s1.state);
    snaps['2:0'] = s2;
    assert.equal(reconstructState(snaps, '2:0').scene.location, 'inside the venue, hallway');

    // 1) Delete Hana's reply: its snapshot and its scene change go.
    let messages = [{ mes: m0, swipe_id: 0 }, { mes: m1old, swipe_id: 0 }];
    snaps = pruneBeyondLength(snaps, messages.length);
    assert.equal(snaps['2:0'], undefined);
    assert.equal(baseSnapshotKey(snaps, messages), '1:0');

    // 2) Edit Lock's message: hash scan spots it, everything from
    // there on is truncated, the base falls back to the unaffected
    // snapshot BEFORE the edited message — old Lock facts are gone.
    messages = [{ mes: m0, swipe_id: 0 }, { mes: m1new, swipe_id: 0 }];
    assert.equal(firstMismatchIndex(snaps, messages), 1);
    snaps = truncateFrom(snaps, 1);
    assert.equal(snaps['1:0'], undefined);
    assert.equal(baseSnapshotKey(snaps, messages), '0:0');
    const baseState = reconstructState(snaps, '0:0');
    assert.equal(baseState.scene.location, 'outside the venue');
    assert.ok(!baseState.facts.some(f => f.text.includes('blue towels')), 'fact from the OLD edit must be gone');

    // 2b) A stale owner-edited snapshot kept by truncateFrom is never
    // chosen as the injection base.
    const staleSnaps = { '0:0': snaps['0:0'], '1:0': { ...s1, editedByUser: true, stale: true } };
    assert.equal(baseSnapshotKey(staleSnaps, messages), '0:0');

    // 3) Rebuild from the edited text, then the new reply commits on
    // top: new facts come from the NEW text only.
    const s1b = snap(1, m1new, '0:0', [
        { op: 'add_fact', text: 'Lock wants Hana inside before soundcheck', evidence: 'just get inside before soundcheck' },
    ], baseState);
    snaps['1:0'] = s1b;
    const s2b = snap(2, m2, '1:0', [
        { op: 'set_scene', location: 'inside the venue, hallway', present: ['Hana', 'Lock'], evidence: 'through the backstage door into the hallway inside the venue' },
    ], s1b.state);
    snaps['2:0'] = s2b;
    const finalState = reconstructState(snaps, '2:0');
    assert.equal(finalState.scene.location, 'inside the venue, hallway');
    assert.ok(finalState.facts.some(f => f.text.includes('inside before soundcheck')));
    assert.ok(!finalState.facts.some(f => f.text.includes('blue towels')));
    assert.equal(firstMismatchIndex(snaps, [...messages, { mes: m2, swipe_id: 0 }]), -1);
});

// ---------- story notes (v1.7.0) ----------
const noteMsg = 'Mara said, "I promise I will ring the ferry bell twice when I return," and smiled.';

ok('add_note applies with verbatim evidence', () => {
    const { state, applied, rejected } = applyDelta(emptyState(), [
        { op: 'add_note', text: 'Mara promised to ring the ferry bell twice when she returns', evidence: 'ring the ferry bell twice when I return' },
    ], noteMsg, 3);
    assert.equal(rejected.length, 0);
    assert.equal(applied.length, 1);
    assert.equal(state.notes.length, 1);
    assert.equal(state.notes[0].evidenceMsg, 3);
    assert.ok(state.notes[0].id.startsWith('n3-'));
});

ok('add_note is evidence-gated, length-capped and de-duplicated', () => {
    const base = applyDelta(emptyState(), [
        { op: 'add_note', text: 'The bell promise matters', evidence: 'ring the ferry bell twice' },
    ], noteMsg, 0).state;
    const fabricated = applyDelta(base, [
        { op: 'add_note', text: 'A made-up motif', evidence: 'this text is not in the message' },
    ], noteMsg, 1);
    assert.equal(fabricated.applied.length, 0);
    assert.equal(fabricated.state.notes.length, 1);
    const tooLong = applyDelta(base, [
        { op: 'add_note', text: 'x'.repeat(NOTE_MAX_CHARS + 1), evidence: 'ring the ferry bell twice' },
    ], noteMsg, 1);
    assert.equal(tooLong.applied.length, 0);
    assert.match(tooLong.rejected[0].error, /exceeds/);
    const dupe = applyDelta(base, [
        { op: 'add_note', text: 'The bell promise matters', evidence: 'ring the ferry bell twice' },
    ], noteMsg, 1);
    assert.equal(dupe.applied.length, 0);
    assert.match(dupe.rejected[0].error, /duplicate/);
});

ok('notes cap drops the oldest, never the newest', () => {
    let state = emptyState();
    for (let i = 0; i < NOTE_MAX_COUNT + 5; i++) {
        state = applyDelta(state, [
            { op: 'add_note', text: `ferry bell note ${i}`, evidence: 'ring the ferry bell twice' },
        ], noteMsg, i).state;
    }
    assert.equal(state.notes.length, NOTE_MAX_COUNT);
    assert.equal(state.notes[0].text, 'ferry bell note 5');
    assert.equal(state.notes[state.notes.length - 1].text, `ferry bell note ${NOTE_MAX_COUNT + 4}`);
});

ok('notes render inside the existing hot tier and panel view', () => {
    const { state } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'dock', evidence: 'slipped into the library' },
        { op: 'add_note', text: 'The bell promise matters', evidence: 'ring the ferry bell twice' },
    ], noteMsg + ' Mara slipped into the library.', 0);
    const { hot } = renderState(state, { hotCap: 2000, coldCap: 1200 });
    assert.ok(hot.includes('Note: The bell promise matters'));
    const view = panelSceneView(state);
    assert.deepEqual(view.notes, ['The bell promise matters']);
});

ok('pre-notes snapshots load as empty notes (backwards compatibility)', () => {
    const legacy = emptyState();
    delete legacy.notes; // a state written before v1.7.0
    const { state } = applyDelta(legacy, [
        { op: 'add_fact', text: 'The ferry runs until October', evidence: 'ring the ferry bell twice' },
    ], noteMsg, 0);
    assert.deepEqual(state.notes, []);
    // Reconstruction from a stored legacy checkpoint state.
    const snaps = { '0:0': { mesId: 0, swipeId: 0, parent: null, state: legacy, delta: null } };
    const rebuilt = reconstructState(snaps, '0:0');
    assert.deepEqual(rebuilt.notes, []);
    assert.deepEqual(panelSceneView(rebuilt).notes, []);
    assert.deepEqual(normalizeState({}).notes, []);
    assert.deepEqual(normalizeState(null).notes, []);
});

ok('notes survive delta replay exactly like facts (swipe/rebuild path)', () => {
    const ops = [{ op: 'add_note', text: 'The bell promise matters', evidence: 'ring the ferry bell twice' }];
    const viaApply = applyDelta(emptyState(), ops, noteMsg, 2).state;
    const viaReplay = replayDelta(emptyState(), ops, 2);
    assert.deepEqual(viaReplay.notes, viaApply.notes);
});


ok('v1.10.0: a paraphrased resolve_thread still resolves (normalized + containment match)', () => {
    let state = applyDelta(emptyState(), [
        { op: 'add_thread', text: 'Ada Lovelace is being denied access despite having proper credentials', evidence: 'denied access' },
    ], 'Ada is being denied access despite having proper credentials at the door.', 0).state;
    assert.equal(state.threads[0].status, 'open');
    // The model resolves with different casing/punctuation and a dropped word.
    const r = applyDelta(state, [
        { op: 'resolve_thread', text: 'ada lovelace is being denied access despite having proper credentials', evidence: 'the guard let her through' },
    ], 'Finally the guard let her through the door.', 1);
    assert.equal(r.rejected.length, 0);
    assert.equal(r.state.threads[0].status, 'resolved');
});

ok('v1.10.0: a resolve that matches nothing is rejected, not silently applied', () => {
    const state = applyDelta(emptyState(), [
        { op: 'add_thread', text: 'Find the missing tour bus keys', evidence: 'missing tour bus keys' },
    ], 'The missing tour bus keys are a problem.', 0).state;
    const r = applyDelta(state, [
        { op: 'resolve_thread', text: 'Resolve the catering order for tomorrow', evidence: 'catering order' },
    ], 'Resolve the catering order for tomorrow, she said.', 1);
    assert.equal(r.applied.length, 0);
    assert.equal(r.rejected.length, 1);
    assert.equal(r.state.threads[0].status, 'open');
});

ok('v1.10.0: set_item_status on an unknown item is rejected', () => {
    const r = applyDelta(emptyState(), [
        { op: 'set_item_status', item: 'phantom badge', status: 'gone', evidence: 'the badge was gone' },
    ], 'She noticed the badge was gone.', 0);
    assert.equal(r.applied.length, 0);
    assert.equal(r.rejected.length, 1);
});

ok('v1.10.0: base selection never crosses onto an abandoned swipe branch', () => {
    const mA = 'Mara picked up the brass key in the library.';
    const mB = 'Mara stayed in the garden and watched the rain.';
    const m1 = 'Tom limped to the door.';
    const snaps = {
        '0:0': { v: 2, mesId: 0, swipeId: 0, hash: hashText(mA), parent: null, delta: { ops: [] }, failed: false, editedByUser: false, depth: 0 },
        '0:1': { v: 2, mesId: 0, swipeId: 1, hash: hashText(mB), parent: null, delta: { ops: [] }, failed: false, editedByUser: false, depth: 0 },
        '1:0': { v: 2, mesId: 1, swipeId: 0, hash: hashText(m1), parent: '0:0', delta: { ops: [] }, failed: false, editedByUser: false, depth: 1 },
    };
    const messages = [{ mes: mB, swipe_id: 1 }, { mes: m1, swipe_id: 0 }];
    assert.equal(baseSnapshotKey(snaps, messages), '0:1');
    // And a hash-diverged (edited) tail snapshot is skipped the same way.
    const edited = [{ mes: mA, swipe_id: 0 }, { mes: 'Tom limped to the door, edited beyond recognition.', swipe_id: 0 }];
    assert.equal(baseSnapshotKey(snaps, edited), '0:0');
});


ok('v1.10.0: invented fact behind a trivial evidence quote is rejected (payload grounding)', () => {
    const r = applyDelta(emptyState(), [
        { op: 'add_fact', text: 'Mara is secretly a dragon queen', evidence: 'the' },
    ], 'the cat sat on the mat', 0);
    assert.equal(r.applied.length, 0);
    assert.equal(r.rejected.length, 1);
    assert.match(r.rejected[0].error, /not grounded/);
});

ok('v1.10.0: tombstoned items stay gone — drop_item / set_item_status cannot resurrect', () => {
    let state = applyDelta(emptyState(), [
        { op: 'give_item', item: 'brass key', holder: 'Mara', evidence: 'picked up the brass key' },
        { op: 'set_item_status', item: 'brass key', status: 'gone', evidence: 'picked up the brass key' },
    ], msg1, 0).state;
    assert.equal(state.items['brass-key'].status, 'gone');
    const drop = applyDelta(state, [
        { op: 'drop_item', item: 'brass key', evidence: 'picked up the brass key' },
    ], msg1, 1);
    assert.equal(drop.rejected.length, 1);
    assert.equal(drop.state.items['brass-key'].status, 'gone');
    const revive = applyDelta(state, [
        { op: 'give_item', item: 'brass key', holder: 'Tom', evidence: 'handed the brass key to Tom' },
    ], msg2, 1);
    assert.equal(revive.rejected.length, 0); // give_item is the one legal re-activation
    assert.equal(revive.state.items['brass-key'].status, 'held');
});

ok('v1.10.0: mismatch scan sees missing parents, null parents and orphaned batch intermediates', () => {
    const messages = [{ mes: msg1, swipe_id: 0 }, { mes: msg2, swipe_id: 0 }];
    const missingParent = {
        '1:0': { hash: hashText(msg2), parent: '0:0' },
    };
    assert.equal(firstMismatchIndex(missingParent, messages), 1);
    const nullParent = {
        '0:0': { hash: hashText(msg1), parent: null },
        '1:0': { hash: hashText(msg2), parent: null },
    };
    assert.equal(firstMismatchIndex(nullParent, messages), 1);
    const orphanBatch = {
        '0:0': { hash: hashText(msg1), parent: null },
        '1:0': { hash: hashText(msg2), parent: '0:0', coalesced: true, batchTail: '2:0' },
    };
    assert.equal(firstMismatchIndex(orphanBatch, messages), 1);
    const healthyBatch = {
        '0:0': { hash: hashText(msg1), parent: null },
        '1:0': { hash: hashText(msg2), parent: '0:0', coalesced: true, batchTail: '1:0' },
    };
    assert.equal(firstMismatchIndex(healthyBatch, messages), -1);
});

ok('v1.10.0: resolved threads render capped — open threads survive the hot budget', () => {
    const state = emptyState();
    for (let i = 0; i < 12; i++) state.threads.push({ id: `t0-${i}`, text: `finished business number ${i} with a fairly long description`, status: 'resolved' });
    state.threads.push({ id: 't9-1', text: 'the one still-open question', status: 'open' });
    const { hot } = renderState(state, { hotCap: 2000, coldCap: 1200 });
    assert.equal((hot.match(/Completed:/g) || []).length, 3);
    assert.ok(hot.includes('Open thread: the one still-open question'));
});

ok('v1.13.84: move targets that are movement phrases are rejected, real places still apply', () => {
    const msg = 'Tom moved from shadows toward Mara, and Leo moved from shadows toward Mara. Mara slipped into the library, inside the garden room.';
    const { state, rejected } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'moved from shadows toward Mara', evidence: 'Tom moved from shadows toward Mara' },
        { op: 'set_scene', location: 'inside the garden room', evidence: 'inside the garden room' },
        { op: 'move', entity: 'Tom', to: 'moved from shadows toward Mara', evidence: 'Tom moved from shadows toward Mara' },
        { op: 'move', entity: 'Leo', to: 'moved from shadows toward Mara', evidence: 'Leo moved from shadows toward Mara' },
        { op: 'move', entity: 'Mara', to: 'the library', evidence: 'Mara slipped into the library' },
    ], msg, 13);
    assert.equal(rejected.length, 3, `expected 3 rejections, got ${JSON.stringify(rejected)}`);
    assert.ok(rejected.every(r => /movement description/.test(r.error)), 'rejection reason must name the movement-phrase rule');
    assert.equal(state.scene.location, 'inside the garden room');
    assert.equal(state.characters.Mara.location, 'the library');
    assert.equal(state.characters.Tom, undefined, 'a rejected move must not create the character');
    assert.equal(looksLikeMovementPhrase('moved from shadows toward Mara'), true);
    assert.equal(looksLikeMovementPhrase('from the shadows'), true);
    assert.equal(looksLikeMovementPhrase('walked toward the door'), true);
    assert.equal(looksLikeMovementPhrase('inside the garden room'), false);
    assert.equal(looksLikeMovementPhrase('behind Mara'), false);
    assert.equal(looksLikeMovementPhrase('the library'), false);
    assert.equal(looksLikeMovementPhrase('stage'), false);
});

ok('v1.13.84: renderSceneLine says wearing nothing for an explicitly bare outfit', () => {
    const { state } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'the harbour', present: ['Mara'], evidence: 'arriving at the harbour' },
        { op: 'set_outfit', entity: 'Mara', outfit: 'completely bare', evidence: 'stood there completely bare' },
    ], 'Mara stood there completely bare after arriving at the harbour.', 0);
    assert.deepEqual(state.characters.Mara.outfit, [], 'bare outfit must store as an empty list');
    assert.ok(renderSceneLine(state).includes('Mara is wearing nothing'), `scene line hid the bare state: ${renderSceneLine(state)}`);
    // An unknown outfit (no evidence either way) stays silent — only an explicit empty list speaks.
    const clothed = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'the harbour', present: ['Mara'], evidence: 'arrived at the harbour' },
    ], 'Mara arrived at the harbour.', 0).state;
    assert.ok(!renderSceneLine(clothed).includes('wearing nothing'));
});

ok('v1.13.84: hot tier carries outfits when the scene line is off, no duplication when on', () => {
    const { state } = applyDelta(emptyState(), [
        { op: 'set_scene', location: 'the harbour', present: ['Mara'], evidence: 'arrived at the harbour' },
        { op: 'set_outfit', entity: 'Mara', outfit: 'a crimson velvet dress', evidence: 'wearing a crimson velvet dress' },
    ], outfitMsg, 0);
    const off = renderState(state);
    assert.ok(off.hot.includes('wearing a crimson velvet dress'), 'hot tier without a scene line must still tell the model what Mara wears');
    assert.ok(!off.hot.includes('Right now'), 'scene line must stay opt-in at the core level');
    const on = renderState(state, { sceneLine: true });
    assert.ok(on.hot.includes('Mara is wearing a crimson velvet dress'));
    assert.ok(!on.hot.includes('; wearing a crimson velvet dress'), 'outfit duplicated between scene line and character line');
});

ok('v1.13.84: help texts explain sticky edits and rebuilds, same icon pattern', () => {
    for (const key of ['stickyEdit', 'rebuildFrom']) {
        assert.equal(typeof HELP_TEXTS[key], 'string', `missing help text: ${key}`);
        assert.ok(HELP_TEXTS[key].length >= 40, `help text too thin: ${key}`);
        assert.ok(HELP_TEXTS[key].length <= 420, `help text too long for a tooltip: ${key}`);
    }
    assert.match(HELP_TEXTS.stickyEdit, /never overwrite/);
    assert.match(HELP_TEXTS.rebuildFrom, /re-reads those messages/);
    assert.match(helpIconHtml('stickyEdit'), /^<div class="fa-solid fa-circle-info opacity50p cs_help" title="[^"]*"><\/div>$/);
});

ok('v1.13.84: deterministic locked check still flags a bare forbidden-topic mention', () => {
    const violations = deterministicLockedViolations(
        'They should be doing soundcheck, she thought, and checking the acoustics of the hall before the doors open.',
        [{ text: 'No more soundcheck or acoustics' }],
    );
    assert.ok(violations.length >= 1, 'expected the soundcheck mention to flag');
    assert.equal(violations[0].kind, 'locked');
});

console.log(`\n${passed} tests passed`);
