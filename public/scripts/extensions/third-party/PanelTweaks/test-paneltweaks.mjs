// Panel Tweaks balance-core tests — run: node test-paneltweaks.mjs
import assert from 'node:assert';
import { distribute, blockWeight, selectLive } from './balance-core.js';

// Hidden drawer: every weight is 1 -> strict alternation, never all in A.
{
    const blocks = Array.from({ length: 7 }, (_, i) => ({ name: `ext ${i}`, weight: 1 }));
    const { a, b } = distribute(blocks);
    assert.strictEqual(a.length, 4);
    assert.strictEqual(b.length, 3);
    assert.deepStrictEqual(a.map(x => x.name), ['ext 0', 'ext 2', 'ext 4', 'ext 6']);
    assert.deepStrictEqual(b.map(x => x.name), ['ext 1', 'ext 3', 'ext 5']);
}

// Visible drawer: greedy by height keeps totals close.
{
    const blocks = [
        { name: 'a', weight: 100 }, { name: 'b', weight: 90 },
        { name: 'c', weight: 80 }, { name: 'd', weight: 10 },
    ];
    const { a, b } = distribute(blocks);
    const sum = xs => xs.reduce((s, x) => s + x.weight, 0);
    assert.ok(Math.abs(sum(a) - sum(b)) <= 100, `sums ${sum(a)} vs ${sum(b)}`);
    assert.strictEqual(a.length + b.length, 4);
}

// One huge block: the count cap stops it stranding everything else
// in the other column (v1.2.0 spec: counts balanced AND heights
// considered; with a single 500px block both cannot be perfect, and
// the cap wins on count). Old greedy gave 1/3 here.
{
    const blocks = [
        { name: 'a', weight: 500 }, { name: 'b', weight: 10 },
        { name: 'c', weight: 10 }, { name: 'd', weight: 10 },
    ];
    const { a, b } = distribute(blocks);
    assert.strictEqual(a.length, 2);
    assert.strictEqual(b.length, 2);
    assert.strictEqual(a[0].name, 'a');
}

// Sorting is by name regardless of input order.
{
    const blocks = [{ name: 'zeta', weight: 1 }, { name: 'alpha', weight: 1 }];
    const { a, b } = distribute(blocks);
    assert.strictEqual(a[0].name, 'alpha');
    assert.strictEqual(b[0].name, 'zeta');
}

// A single block goes to column A; empty input splits empty.
{
    const one = distribute([{ name: 'only', weight: 5 }]);
    assert.strictEqual(one.a.length, 1);
    assert.strictEqual(one.b.length, 0);
    const none = distribute([]);
    assert.strictEqual(none.a.length + none.b.length, 0);
}

// REGRESSION (v1.1.0 live failure, 2026-12-03): upstream styles
// .extension_container as display:contents, so a built-in block's
// own offsetHeight is 0 while its rendered child is 34px tall; the
// one plain-div block measures 34 directly. blockWeight must put
// them on equal footing — v1.1.0's flat max(1, offsetHeight) made
// every built-in weigh 1 against the plain block's 34.
{
    assert.strictEqual(blockWeight({ offsetHeight: 0, childHeights: [34] }), 34);
    assert.strictEqual(blockWeight({ offsetHeight: 34, childHeights: [] }), 34);
    assert.strictEqual(blockWeight({ offsetHeight: 0, childHeights: [] }), 1);
    assert.strictEqual(blockWeight({ offsetHeight: 0, childHeights: [20, 14] }), 34);
}

// REGRESSION (same failure, end to end): the live drawer held 33
// blocks — 22 empty built-in containers and 11 content blocks (10
// display:contents built-ins + 1 plain-div custom block). Feeding
// the old weights (custom 34, everything else 1, empties included)
// into the old greedy split reproduced the owner's screenshot
// exactly: 4/29. The v1.2.0 pipeline — drop empties, weigh boxless
// blocks by their children — must split the visible blocks 6/5
// with heights within one header of each other.
{
    const empties = Array.from({ length: 22 }, (_, i) => ({
        name: `empty ${String(i).padStart(2, '0')}`, hasContent: false, offsetHeight: 0, childHeights: [],
    }));
    const builtins = ['assets', 'caption', 'expressions', 'qr', 'regex', 'sd', 'summarize', 'translation', 'tts', 'vectors']
        .map(n => ({ name: n, hasContent: true, offsetHeight: 0, childHeights: [34] }));
    const custom = { name: 'consistent story', hasContent: true, offsetHeight: 34, childHeights: [34] };
    const all = [...empties, ...builtins, custom];
    const live = selectLive(all);
    assert.strictEqual(live.length, 11);
    const items = live.map(b => ({ name: b.name, weight: blockWeight(b) }));
    const { a, b } = distribute(items);
    assert.strictEqual(a.length, 6);
    assert.strictEqual(b.length, 5);
    const sum = xs => xs.reduce((s, x) => s + x.weight, 0);
    assert.ok(Math.abs(sum(a) - sum(b)) <= 34, `sums ${sum(a)} vs ${sum(b)}`);
    // The old weights through the capped distribute must also stay
    // count-balanced (no 4/29 ever again, even if measuring fails).
    const oldWeighted = all.map(b => ({ name: b.name, weight: b === custom ? 34 : 1 }));
    const capped = distribute(oldWeighted);
    assert.ok(Math.abs(capped.a.length - capped.b.length) <= 1, `counts ${capped.a.length}/${capped.b.length}`);
}

// selectLive drops content-free blocks and keeps the rest in order.
{
    const blocks = [
        { name: 'a', hasContent: true }, { name: 'b', hasContent: false }, { name: 'c', hasContent: true },
    ];
    assert.deepStrictEqual(selectLive(blocks).map(x => x.name), ['a', 'c']);
}

console.log('test-paneltweaks: 8/8 passed');
