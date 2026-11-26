// Grounding Checker core tests — node, no SillyTavern needed.
// Run: node test-grounding-core.mjs
// Covers the deterministic checks in grounding-core-v110.js: proper
// nouns, recalled quotes, recall sentences, and the v1.1 classes
// (wardrobe swap, thanks-for-undelivered, invented relationship,
// body-adjective clash, invented object / bare feet). The model call
// itself is never involved — these are the parts that must hold
// whatever the model writes. Added 2026-11-26 (Track B): this core
// previously had no test file at all.
import {
    checkReply, checkWardrobe, checkThanks, checkRelationships,
    checkBodyClash, checkInventedObjects,
} from './grounding-core-v110.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
    if (cond) { pass++; console.log(`  ok  ${name}`); }
    else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}
const has = (flags, sub) => flags.some(f => f.includes(sub));

// --- wardrobe swap ---
console.log('wardrobe');
{
    const allowed = 'Abby wears grey shorts and a top. She sits by the door.';
    check('shorts established, skirt in reply -> flagged',
        has(checkWardrobe(allowed, 'She tugs at her skirt.'), 'wardrobe swap'));
    check('same garment -> clean', checkWardrobe(allowed, 'Her shorts are grey.').length === 0);
    check('narrated change is exempt',
        checkWardrobe(allowed, 'She changes into a skirt for the evening.').length === 0);
    check('no garment established -> clean',
        checkWardrobe('They talk by the door.', 'She wears a skirt.').length === 0);
}

// --- thanks for undelivered ---
console.log('thanks');
{
    const allowed = 'John says: "Would you like some tea?" Abby nods.';
    check('thanks for offered-only tea -> flagged',
        has(checkThanks(allowed, '"Thanks for the tea," she says.'), "only offered"));
    check('thanks for brought tea -> clean',
        checkThanks('John brought her a cup of tea. "Here you go," he says.', '"Thanks for the tea," she says.').length === 0);
    check('no thanks -> clean', checkThanks(allowed, 'She smiles.').length === 0);
}

// --- invented relationship ---
console.log('relationships');
{
    const allowed = 'Abby and John talk in the hallway. Her brother is not here.';
    check('dad with no dad anywhere -> flagged',
        has(checkRelationships(allowed, 'My dad used to say that.'), 'dad'));
    check('brother established -> clean',
        checkRelationships(allowed, 'My brother would laugh.').length === 0);
    check('no relationship word -> clean',
        checkRelationships(allowed, 'She laughs.').length === 0);
}

// --- body-adjective clash ---
console.log('body clash');
{
    const card = 'Abby is petite and slender, delicate frame, small and light.';
    check('petite card + thick thighs -> flagged',
        has(checkBodyClash(card, 'Her thick thighs press together.'), 'clashes with card'));
    check('no slender card -> clean',
        checkBodyClash('Abby is tall and strong.', 'Her thick thighs press together.').length === 0);
    check('slender card, no heavy adjective -> clean',
        checkBodyClash(card, 'Her slender legs cross.').length === 0);
}

// --- invented objects / bare feet ---
console.log('invented objects');
{
    const allowed = 'They sit in the hallway. A towel hangs on the door.';
    check('purse never mentioned -> flagged',
        has(checkInventedObjects(allowed, 'She clutches her purse.'), 'purse'));
    check('towel established -> clean',
        checkInventedObjects(allowed, 'She grabs the towel.').length === 0);
    check('bare feet with no feet/shoes anywhere -> flagged',
        has(checkInventedObjects('They sit in the hallway.', 'She pads over on bare feet.'), 'bare feet'));
    check('bare feet when shoes established -> clean',
        checkInventedObjects('She kicks off her shoes.', 'She pads over on bare feet.').length === 0);
}

// --- full checkReply ---
console.log('checkReply');
{
    const card = 'Abby is petite, slender, delicate. She wears grey shorts.';
    const allowed = `${card}\nJohn: "We should head back."\nAbby: "I left my bag by the door."`;
    check('clean reply -> no flags',
        checkReply(allowed, 'Abby nods. "Yes, let us head back," she says.', card).length === 0);
    check('invented proper noun -> flagged',
        has(checkReply(allowed, 'Abby waves at Emily across the room.', card), 'Emily'));
    check('wardrobe swap via full check -> flagged',
        has(checkReply(allowed, 'Her skirt sways as she walks.', card), 'wardrobe swap'));
    check('invented object via full check -> flagged',
        has(checkReply(allowed, 'She picks up her purse and leaves.', card), 'purse'));
    check('recall sentence mostly unsupported -> flagged',
        has(checkReply(allowed, 'Abby says, "I remember when we played chess last winter by the lake."', card), 'recall sentence'));
    check('recall sentence mostly supported -> clean',
        checkReply(allowed, 'Abby nods. "You said we should head back," she adds.', card).length === 0);
    check('deduped flags (no repeats)', (() => {
        const f = checkReply(allowed, 'Her skirt sways. Her skirt sways again.', card);
        return new Set(f).size === f.length;
    })());
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
