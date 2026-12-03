// Panel Tweaks — pure balancing logic (no DOM), unit-tested by
// test-paneltweaks.mjs. The DOM layer in index.js measures blocks and
// hands their weights in; this module decides the split.
//
// distribute(blocks, weightsKnown):
//   blocks: [{ name, weight }] — weight is the block's measured height
//     when the drawer is visible, or 1 for every block when it is not.
//   Returns { a: [...blocks], b: [...blocks] } sorted by name, split so
//   neither column hoards everything: greedy by weight, ties go to the
//   currently lighter column, and with equal weights (hidden drawer)
//   that degenerates to a strict alternation — never all-in-one-column.
export function distribute(blocks) {
    const sorted = [...blocks].sort((x, y) => x.name.localeCompare(y.name));
    const a = [];
    const b = [];
    let wa = 0;
    let wb = 0;
    for (const block of sorted) {
        if (wa <= wb) {
            a.push(block);
            wa += block.weight;
        } else {
            b.push(block);
            wb += block.weight;
        }
    }
    return { a, b };
}
