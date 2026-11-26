// Scene Anchor core tests (v2.8.1) — node, no SillyTavern needed.
// Run: node test-scene-core-v27.mjs
// Covers: window keys, per-swipe cache, resolveViewUse, and the v2.8
// two-version anchor + new-turn trigger (userTurnKey, prev store).
import {
    sceneWindowKey, parseSceneCache, getCachedScene, putCachedScene, SCENE_CACHE_LIMIT,
    resolveViewUse, USE_ON, USE_OFF, userTurnKey, parsePrevScene, formatPrevScene,
    hashTextV24, shouldWaitForAutoFormat,
} from './scene-core-v27.js';
import { hashText, shouldWaitForAutoFormat as sharedWait } from '../../../../ext-utils-v100.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
    if (cond) { pass++; console.log(`  ok  ${name}`); }
    else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}
function eq(a, b) { return JSON.stringify(a) === JSON.stringify(b); }

const CHAT = 'test-chat';
const U = (mes) => ({ name: 'John Doe', mes, is_user: true, swipe_id: 0 });
const A = (mes, swipe_id = 0, swipes) => ({ name: 'Abby', mes, swipe_id, swipes: swipes || [mes] });

// --- window keys ---
console.log('window keys');
{
    const w1 = [U('hi'), A('hello')];
    const k1 = sceneWindowKey(CHAT, 2, w1);
    check('same window -> same key', sceneWindowKey(CHAT, 2, w1) === k1);
    check('swipe_id flip -> different key', sceneWindowKey(CHAT, 2, [U('hi'), A('hello', 1, ['hello', 'hello!'])]) !== k1);
    check('different active text -> different key', sceneWindowKey(CHAT, 2, [U('hi'), A('HELLO')]) !== k1);
    check('dropping the last message -> different key (pre-window)', sceneWindowKey(CHAT, 1, [U('hi')]) !== k1);
    check('same texts, different chat length -> different key', sceneWindowKey(CHAT, 3, w1) !== k1);
    check('same window, different chat -> different key', sceneWindowKey('other-chat', 2, w1) !== k1);
}

// --- per-swipe cache ---
console.log('per-swipe cache');
{
    let c = {};
    c = putCachedScene(c, 'k1', 'scene one');
    c = putCachedScene(c, 'k2', 'scene two');
    check('get hit', getCachedScene(c, 'k1') === 'scene one');
    check('get miss -> null', getCachedScene(c, 'nope') === null);
    check('parse garbage -> {}', eq(parseSceneCache('not json'), {}));
    check('parse drops blank values', eq(parseSceneCache('{"a":"  ","b":"x"}'), { b: 'x' }));
    let big = {};
    for (let i = 0; i < SCENE_CACHE_LIMIT + 5; i++) big = putCachedScene(big, `k${i}`, `s${i}`);
    check(`cap is ${SCENE_CACHE_LIMIT}`, Object.keys(big).length === SCENE_CACHE_LIMIT);
    check('cap evicts oldest first', !('k0' in big) && ('k44' in big));
}

// --- resolveViewUse (stored-scene semantics, unchanged by v2.8) ---
console.log('resolveViewUse');
{
    check('override OFF -> false', resolveViewUse({ override: USE_OFF, sceneText: 'x', currentKey: 'k' }) === false);
    check('override ON + text -> true', resolveViewUse({ override: USE_ON, sceneText: 'x', currentKey: 'k' }) === true);
    check('override ON + nothing -> false', resolveViewUse({ override: USE_ON, sceneText: '', currentKey: 'k' }) === false);
    check('suspended -> false', resolveViewUse({ sceneText: 'x', currentKey: 'k', suspendedReason: 'bad' }) === false);
    check('stale view -> false (stored scene NOT injected)', resolveViewUse({ sceneText: 'x', currentKey: 'k', staleKey: 'k' }) === false);
    check('stale mark for ANOTHER view -> true', resolveViewUse({ sceneText: 'x', currentKey: 'k', staleKey: 'other' }) === true);
    check('cached scene -> true', resolveViewUse({ sceneText: '', currentKey: 'k', cachedScene: 'y' }) === true);
    check('no text, no cache -> false', resolveViewUse({ sceneText: '', currentKey: 'k' }) === false);
}

// --- v2.8 userTurnKey ---
console.log('userTurnKey (new-turn trigger)');
{
    check('empty chat -> empty', userTurnKey([]) === '');
    check('no user message -> empty', userTurnKey([A('hi')]) === '');
    const t1 = userTurnKey([U('hello')]);
    check('user message -> non-empty key', !!t1);
    check('appending a character reply does NOT change the key (swipe candidate)',
        userTurnKey([U('hello'), A('hi there')]) === t1);
    check('appending a SECOND character reply does NOT change the key (consecutive generation)',
        userTurnKey([U('hello'), A('hi there'), A('hi again')]) === t1);
    check('new user message changes the key (new turn)',
        userTurnKey([U('hello'), A('hi'), U('and then?')]) !== t1);
    check('editing the user message changes the key',
        userTurnKey([U('hello!')]) !== userTurnKey([U('hello')]));
    check('deleting the latest user message changes the key',
        userTurnKey([U('a'), A('x'), U('b')]) !== userTurnKey([U('a'), A('x')]));
    check('same content, same index -> same key', userTurnKey([U('hello')]) === t1);
}

// --- v2.8 prev store ---
console.log('prev store (version 1)');
{
    const p = { key: 'chat|2|123', text: 'Location: hall\nPresent: Abby' };
    check('round-trip', eq(parsePrevScene(formatPrevScene(p)), p));
    check('garbage -> null', parsePrevScene('nope') === null);
    check('empty string -> null', parsePrevScene('') === null);
    check('missing key -> null', parsePrevScene('{"text":"x"}') === null);
    check('missing text -> null', parsePrevScene('{"key":"k"}') === null);
    check('format rejects bad shape', formatPrevScene({ key: '', text: 'x' }) === '');
    check('format rejects non-string text', formatPrevScene({ key: 'k', text: 5 }) === '');
}

// --- v2.8 rewind decision (mirrors computeRewindText) ---
console.log('rewind decision');
{
    // Fake chat: user msg, then Abby reply with 2 swipes. preKey = window without the reply.
    const chat = [U('come here'), A('she steps closer', 0, ['she steps closer', 'she stays put'])];
    const preKey = sceneWindowKey(CHAT, 1, chat.slice(0, -1));
    const postKey = sceneWindowKey(CHAT, 2, chat);
    check('preKey != postKey', preKey !== postKey);
    // Case 1: nothing stored -> rewind is empty (the pre-fix behaviour on the real Abby chat).
    let cache = {};
    let prev = null;
    const rewind = (c, pv, active, text) =>
        getCachedScene(c, preKey) || (pv && pv.key === preKey && pv.text ? pv.text : null)
        || (preKey && active === preKey ? text : null) || '';
    check('no cache, no prev -> empty rewind (no anchor)', rewind(cache, prev, postKey, 'post-scene') === '');
    // Case 2: prev stored for preKey -> rewind returns the PRE scene, never the post scene.
    prev = { key: preKey, text: 'Location: hall (before reply)' };
    check('prev stored -> rewind is the PRE scene', rewind(cache, prev, postKey, 'post-scene') === 'Location: hall (before reply)');
    check('rewind never returns the post scene', rewind(cache, prev, postKey, 'post-scene') !== 'post-scene');
    // Case 3: pre-window was derived (cache hit) -> cached pre-scene wins over prev.
    cache = putCachedScene(cache, preKey, 'Location: hall (derived pre-reply)');
    check('cached pre-scene wins over prev', rewind(cache, prev, postKey, 'post-scene') === 'Location: hall (derived pre-reply)');
    // Case 4: prev stored for a DIFFERENT key (e.g. an edit moved the window) -> not used.
    prev = { key: 'some-other-key', text: 'Location: elsewhere' };
    cache = {};
    check('prev for another key -> empty, not the wrong scene', rewind(cache, prev, postKey, 'post-scene') === '');
}

// --- v2.8 trigger-gate decision over a scripted sequence ---
console.log('trigger gate over send -> reply -> swipe -> swipe -> send');
{
    const derive = [];
    let lastTurn = '';
    const step = (chat, reason) => {
        const tk = userTurnKey(chat);
        const bypass = reason === 'manual' || reason === 'auto re-enabled' || reason === 'enabled';
        const allow = bypass || (!!tk && tk !== lastTurn);
        if (allow) lastTurn = tk;
        derive.push(allow);
        return allow;
    };
    // Turn 1: user sends, Abby replies.
    check('send (new turn) -> derive', step([U('hi')], 'user message') === true);
    check('first reply (same turn) -> no derive', step([U('hi'), A('hello')], 'new reply') === false);
    // Swipe: two consecutive Abby generations, no new input.
    check('swipe 1 (same turn) -> no derive', step([U('hi'), A('hello!')], 'new reply') === false);
    check('swipe 2 (same turn) -> no derive', step([U('hi'), A('hello?')], 'new reply') === false);
    // Turn 2: user responds.
    check('user responds (new turn) -> derive', step([U('hi'), A('hello?'), U('come here')], 'user message') === true);
    check('reply to turn 2 (same turn) -> no derive', step([U('hi'), A('hello?'), U('come here'), A('ok')], 'new reply') === false);
    // Manual always derives.
    check('manual Update now -> derive even mid-turn', step([U('hi'), A('hello?'), U('come here'), A('ok')], 'manual') === true);
}

// --- v2.8.1 shared helpers: one copy, same behaviour ---
console.log('shared helpers (v2.8.1)');
{
    check('hashTextV24 is the shared hashText', hashTextV24('abc') === hashText('abc'));
    check('shouldWaitForAutoFormat is the shared decision', shouldWaitForAutoFormat({ enabled: true, autoQuickFormat: true }) === sharedWait({ enabled: true, autoQuickFormat: true }));
    check('shouldWaitForAutoFormat: undefined -> false', shouldWaitForAutoFormat(undefined) === false);
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
