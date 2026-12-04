// Panel Tweaks — pure balancing logic (no DOM), unit-tested by
// test-paneltweaks.mjs. The DOM layer in index.js measures blocks and
// hands plain descriptors in; this module decides the split.
//
// v1.2.0 — why these helpers exist (diagnosed live, 2026-12-03):
// upstream styles every built-in settings container with
// `display: contents` (public/css/extensions-panel.css), so a
// container generates no box and its offsetHeight is ALWAYS 0, in
// every browser. v1.1.0 weighted blocks by offsetHeight, so every
// built-in block weighed 1 while the one plain-div third-party block
// (a real box, 34px) weighed 34 — the greedy pass parked that block
// in one column and dumped all 29 remaining weight-1 blocks into the
// other (4/29 by count, 2/11 by visible rows). Two fixes live here:
//   blockWeight() — a boxless (display:contents) block weighs the
//     sum of its rendered children's heights, never a flat 1 while
//     its neighbours weigh real pixels.
//   selectLive() — only blocks that actually render content take
//     part. The columns also hold ~22 empty built-in containers
//     (no content, no height, invisible); counting them balances
//     ghosts and leaves the visible rows lopsided.
//   distribute() — greedy by weight with a hard count cap: neither
//     column may exceed ceil(n/2) blocks, so one heavy block can
//     never again strand the rest in the opposite column.

export function blockWeight({ offsetHeight = 0, childHeights = [] } = {}) {
    if (offsetHeight > 0) return offsetHeight;
    const sum = childHeights.reduce((s, h) => s + (h > 0 ? h : 0), 0);
    return Math.max(1, sum);
}

export function selectLive(blocks) {
    return blocks.filter(b => b.hasContent);
}

// distribute(blocks): blocks: [{ name, weight }] — returns
// { a, b } sorted by name, split greedy by weight under the count
// cap. With equal weights (hidden drawer) this is a strict
// alternation; with one heavy block the cap still keeps the counts
// within one of each other.
export function distribute(blocks) {
    const sorted = [...blocks].sort((x, y) => x.name.localeCompare(y.name));
    const cap = Math.ceil(sorted.length / 2);
    const a = [];
    const b = [];
    let wa = 0;
    let wb = 0;
    for (const block of sorted) {
        const aFull = a.length >= cap;
        const bFull = b.length >= cap;
        if ((wa <= wb && !aFull) || bFull) {
            a.push(block);
            wa += block.weight;
        } else {
            b.push(block);
            wb += block.weight;
        }
    }
    return { a, b };
}
