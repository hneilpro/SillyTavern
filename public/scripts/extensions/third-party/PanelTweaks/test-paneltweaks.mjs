// Panel Tweaks balance-core tests — run: node test-paneltweaks.mjs
import assert from 'node:assert';
import { distribute } from './balance-core.js';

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

// One huge block does not drag everything after it into the other column.
{
    const blocks = [
        { name: 'a', weight: 500 }, { name: 'b', weight: 10 },
        { name: 'c', weight: 10 }, { name: 'd', weight: 10 },
    ];
    const { a, b } = distribute(blocks);
    assert.deepStrictEqual(a.map(x => x.name), ['a']);
    assert.deepStrictEqual(b.map(x => x.name), ['b', 'c', 'd']);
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

console.log('test-paneltweaks: 5/5 passed');
