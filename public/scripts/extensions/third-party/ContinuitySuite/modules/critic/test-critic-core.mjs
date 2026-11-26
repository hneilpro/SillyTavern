// Harsh Critic core tests — node, no SillyTavern needed.
// Run: node test-critic-core.mjs
// Covers parseReview (4 sections, missing sections, unparseable),
// planReview (targets/context), reviewKey (swipe sensitivity),
// the per-swipe cache + cap, and normalizeReview legacy saves.
// The model call itself is never involved. Added 2026-11-26
// (Track B): this core previously had no test file at all.
import {
    normalizeSettings, planReview, buildCriticPrompt, criticSystemPrompt,
    parseReview, normalizeReview, isTracked, reviewKey,
    parseCache, getCachedReview, putCachedReview, targetLabels,
    shouldWaitForAutoFormat, CACHE_LIMIT,
} from './critic-core-v15.js';
import { shouldWaitForAutoFormat as sharedWait } from '../../../../ext-utils-v100.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
    if (cond) { pass++; console.log(`  ok  ${name}`); }
    else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

const U = (mes) => ({ name: 'John Doe', mes, is_user: true, swipe_id: 0 });
const A = (mes, swipe_id = 0, swipes) => ({ name: 'Abby', mes, swipe_id, swipes: swipes || [mes] });

// --- parseReview ---
console.log('parseReview');
{
    const full = `PLOT HOLES:
- She knew the letter existed before John showed it.
- None found.

MOVEMENT:
- She teleports from the door to the bed with no shown movement.

OBJECTS:
- The towel vanishes between replies.

WARNINGS:
- Voice drift: she sounds formal here.`;
    const r = parseReview(full);
    check('full text parses', !!r);
    check('plot hole kept', r.plotHoles.length === 1 && r.plotHoles[0].includes('letter'));
    check('"None found" line is not an item', r.plotHoles.length === 1);
    check('movement kept', r.movement.length === 1);
    check('objects kept', r.objects.length === 1);
    check('warnings kept', r.warnings.length === 1);
    check('parsed review is tracked', isTracked(r));

    const twoSection = `PLOT HOLES:\n- One hole.\n\nWARNINGS:\n- One warning.`;
    const r2 = parseReview(twoSection);
    check('old 2-section text parses', !!r2);
    check('unseen movement -> null, not fake []', r2.movement === null);
    check('unseen objects -> null', r2.objects === null);
    check('2-section review is NOT tracked', !isTracked(r2));

    check('no headings -> null', parseReview('Just some prose, no sections.') === null);
    check('empty -> null', parseReview('') === null);
    check('markdown headings parse', (() => {
        const m = parseReview('## PLOT HOLES\n- x\n\n## WARNINGS\n- y');
        return m && m.plotHoles.length === 1 && m.warnings.length === 1;
    })());
    check('numbered bullets parse', (() => {
        const m = parseReview('PLOT HOLES:\n1. first hole\n2. second hole\n\nWARNINGS:\n- None found.');
        return m && m.plotHoles.length === 2 && m.warnings.length === 0;
    })());
}

// --- planReview ---
console.log('planReview');
{
    check('empty chat -> null', planReview([]) === null);
    check('user only -> null', planReview([U('hi')]) === null);
    const chat = [U('hi'), A('hello'), U('come here'), A('she steps closer'), A('second assistant? no — same message')];
    const plan = planReview(chat);
    check('targets are the last 2 assistant replies', plan.targets.length === 2);
    check('targetIndexes point at the originals', eq(plan.targetIndexes, [3, 4]));
    check('context is everything before the first target', plan.context.length === 3);
    const one = planReview([U('hi'), A('only reply')]);
    check('single reply -> one target, context is the user message before it', one.targets.length === 1 && one.context.length === 1);
    check('system messages are dropped', planReview([{ name: '', mes: 'sys', is_system: true }, U('hi'), A('yo')]).targets.length === 1);
}

// --- reviewKey ---
console.log('reviewKey');
{
    const chat = [U('hi'), A('hello'), U('come'), A('ok')];
    const plan = planReview(chat);
    const k1 = reviewKey('chat1', plan, 'harsh');
    check('same plan -> same key', reviewKey('chat1', plan, 'harsh') === k1);
    check('harshness change -> different key', reviewKey('chat1', plan, 'brutal') !== k1);
    check('different chat -> different key', reviewKey('chat2', plan, 'harsh') !== k1);
    const swiped = [U('hi'), A('hello'), U('come'), A('ok!', 1, ['ok', 'ok!'])];
    check('swipe flip -> different key', reviewKey('chat1', planReview(swiped), 'harsh') !== k1);
    check('null plan -> empty key', reviewKey('chat1', null) === '');
    check('labels name the targets', targetLabels(plan) === '#2 + #4');
}

// --- cache ---
console.log('cache');
{
    const review = { plotHoles: ['x'], movement: [], objects: [], warnings: [], labels: '#4', at: 1 };
    let c = {};
    c = putCachedReview(c, 'k1', review);
    check('get hit', getCachedReview(c, 'k1') !== null);
    check('get miss -> null', getCachedReview(c, 'nope') === null);
    check('parse garbage -> {}', eq(parseCache('not json'), {}));
    check('parse drops invalid reviews', eq(parseCache('{"a":{"plotHoles":"no"}}'), {}));
    let big = {};
    for (let i = 0; i < CACHE_LIMIT + 5; i++) big = putCachedReview(big, `k${i}`, review);
    check(`cap is ${CACHE_LIMIT}`, Object.keys(big).length === CACHE_LIMIT);
    check('cap evicts oldest first', !('k0' in big) && (`k${CACHE_LIMIT + 4}` in big));
    check('re-put moves key to newest end', (() => {
        let m = putCachedReview({}, 'a', review);
        m = putCachedReview(m, 'b', review);
        m = putCachedReview(m, 'a', review);
        return Object.keys(m).join(',') === 'b,a';
    })());
}

// --- normalizeReview / legacy ---
console.log('normalizeReview');
{
    check('legacy 2-section save -> movement/objects null',
        eq(normalizeReview({ plotHoles: [], warnings: [] }), { plotHoles: [], movement: null, objects: null, warnings: [], labels: '', at: 0 }));
    check('missing plotHoles -> null', normalizeReview({ warnings: [] }) === null);
    check('null -> null', normalizeReview(null) === null);
}

// --- settings + shared decision ---
console.log('settings');
{
    check('defaults: enabled + auto + harsh', eq(normalizeSettings({}), { enabled: true, auto: true, harshness: 'harsh' }));
    check('brutal survives', normalizeSettings({ harshness: 'brutal' }).harshness === 'brutal');
    check('junk harshness -> harsh', normalizeSettings({ harshness: 'mega' }).harshness === 'harsh');
    check('shouldWaitForAutoFormat is the shared decision',
        shouldWaitForAutoFormat({ enabled: true, autoQuickFormat: true }) === sharedWait({ enabled: true, autoQuickFormat: true }));
    check('shouldWaitForAutoFormat: undefined -> false', shouldWaitForAutoFormat(undefined) === false);
    check('system prompt mentions trackers', criticSystemPrompt('harsh').includes('MOVEMENT TRACKER'));
    check('brutal adds the extra instruction', criticSystemPrompt('brutal').includes('BRUTAL mode'));
    const plan = planReview([U('hi'), A('hello')]);
    check('prompt builder names the targets', buildCriticPrompt(plan, 'harsh').includes('hello'));
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
