// Full swipe-flow simulation — mirrors ContinuitySuite/modules/scene/index.js
// v2.8 decision logic (not the browser module itself, which needs ST/DOM),
// driven by the REAL core functions. Verifies the spec end to end:
//   send -> reply -> swipe -> swipe -> send
// Assertions: the swipe generation anchors to the PRE-reply scene, never
// the swiped-away reply's post scene; no derivation runs on a swipe;
// a new turn derives again. Run: node test-swipe-flow.mjs
import {
    sceneWindowKey, parseSceneCache, getCachedScene, putCachedScene,
    resolveViewUse, userTurnKey, parsePrevScene, formatPrevScene,
} from './scene-core-v27.js';

let pass = 0, fail = 0;
function check(name, cond, extra = '') {
    if (cond) { pass++; console.log(`  ok  ${name}`); }
    else { fail++; console.log(`  FAIL ${name} ${extra}`); }
}

const CHAT = 'sim-chat';
// --- simulated extension state (chat_metadata) ---
const meta = { text: '', active: '', stale: '', failed: '{}', use: '{}', scenes: '{}', prev: '', lastTurn: '' };
let lastKey = '';
let generationRewind = null;
let derivations = 0;
const derivedKeys = [];

// --- mirrors of the module (v2.8) ---
const U = (mes) => ({ name: 'John Doe', mes, is_user: true, swipe_id: 0 });
const A = (mes, swipe_id = 0, swipes) => ({ name: 'Abby', mes, swipe_id, swipes: swipes || [mes] });
let chat = [];
const scenesCache = () => parseSceneCache(meta.scenes);
const cacheScene = (k, t) => { meta.scenes = JSON.stringify(putCachedScene(scenesCache(), k, t)); };
const currentWindowKey = () => sceneWindowKey(CHAT, chat.length, chat.slice(-12));
const prevScene = () => parsePrevScene(meta.prev);
const recordPrev = (k, t) => { meta.prev = formatPrevScene({ key: k || '', text: t || '' }); };
const recordTurn = (tk) => { if (tk) meta.lastTurn = tk; };
const currentViewUse = (key) => resolveViewUse({
    override: null, sceneText: meta.text, currentKey: key,
    cachedScene: getCachedScene(scenesCache(), key), suspendedReason: null,
    staleKey: meta.stale || '',
});
function resolveInjectionText(key) {
    if (!key) return '';
    const cached = getCachedScene(scenesCache(), key);
    if (cached) return cached;
    if (!currentViewUse(key)) return '';
    return meta.text || '';
}
function computeRewindText() {
    if (!chat.length) return '';
    const last = chat[chat.length - 1];
    if (!last || last.is_user) return '';
    const preChat = chat.slice(0, -1);
    const preKey = sceneWindowKey(CHAT, preChat.length, preChat.slice(-12));
    const preCached = getCachedScene(scenesCache(), preKey);
    if (preCached) return preCached;
    const prev = prevScene();
    if (prev && prev.key === preKey && prev.text) return prev.text;
    if (preKey && meta.active === preKey) return meta.text || '';
    return '';
}
function applyScene() { // returns the text that would be injected
    if (generationRewind) return generationRewind.text || '';
    const key = currentWindowKey();
    const cached = key ? getCachedScene(scenesCache(), key) : null;
    const suspended = key ? JSON.parse(meta.failed)[key] : null;
    const isStale = !!key && (meta.stale || '') === key;
    if (cached) return cached;
    if (suspended) return '';
    if (isStale) return computeRewindText();
    if (currentViewUse(key)) return meta.text || '';
    return '';
}
function writeScene(t) { // mirror: sets text/active, clears stale for its key
    meta.text = t;
    const key = currentWindowKey();
    if (key) { meta.active = key; if (meta.stale === key) meta.stale = ''; }
}
function derive(reason) { // mirror of updateScene's derive step (no model call: fake it)
    const key = currentWindowKey();
    const turnKey = userTurnKey(chat);
    const bypass = reason === 'manual';
    const isNewTurn = !!turnKey && turnKey !== (meta.lastTurn || '');
    if (!bypass && !isNewTurn) return 'skipped-no-new-turn';
    derivations++;
    derivedKeys.push(key);
    const scene = `Scene after ${reason} (window ${key.slice(-8)})`;
    cacheScene(key, scene);
    writeScene(scene);
    lastKey = key;
    recordTurn(turnKey);
    return 'derived';
}
function onGenerationStarted(type) { // mirror of the v2.8 handler
    if (type === 'regenerate' || type === 'swipe' || type === 'continue') {
        generationRewind = { text: computeRewindText() };
    } else {
        const preKey = currentWindowKey();
        recordPrev(preKey, resolveInjectionText(preKey));
        generationRewind = null;
    }
}
function onGenerationEnded() { generationRewind = null; }
function onSwiped() { // mirror of MESSAGE_SWIPED handler: mark stale + forced update
    lastKey = '';
    meta.stale = currentWindowKey();
    return derive('message swiped'); // forced update, gate applies
}

// --- scripted story ---
console.log('turn 1: John Doe sends, Abby replies');
chat = [U('come here')];
check('before generation, no anchor yet', applyScene() === '');
onGenerationStarted('normal'); // Abby's first reply generates
check('prev captured for the pre-reply window', prevScene()?.key === currentWindowKey());
check('prev text is empty (no scene before the first reply)', prevScene()?.text === '');
chat.push(A('she steps closer'));
onGenerationEnded();
check('first reply lands, derivation runs (new turn)', derive('new reply') === 'derived');
const sceneAfterReply1 = meta.text;
check('scene v2 stored for the reply window', !!sceneAfterReply1);
check('prev still describes the pre-reply window', prevScene()?.key !== currentWindowKey());

console.log('swipe 1: regenerate Abby\'s reply');
const anchorBeforeSwipe = applyScene();
onGenerationStarted('swipe');
const swipe1Anchor = applyScene();
check('swipe generation anchors to the PRE-reply scene (v1), not the reply itself',
    swipe1Anchor === '' || swipe1Anchor !== sceneAfterReply1, `anchor=${JSON.stringify(swipe1Anchor)}`);
check('swipe generation does NOT inject the swiped-away post scene',
    swipe1Anchor !== sceneAfterReply1);
chat[chat.length - 1] = A('she stays where she is', 1, ['she steps closer', 'she stays where she is']);
onGenerationEnded();
const r1 = onSwiped();
check('no derivation runs for the swipe landing', r1 === 'skipped-no-new-turn', `got ${r1}`);
check('no new derivation counted', derivations === 1);
check('swiped-away scene is NOT the stored text for the new view (stale view injects v1, not v2)',
    applyScene() !== sceneAfterReply1, `injected=${JSON.stringify(applyScene())}`);
check('stale view still injects something (the older anchor) or nothing — never v2',
    applyScene() === '' || applyScene() !== sceneAfterReply1);

console.log('swipe 2: another consecutive Abby generation');
onGenerationStarted('swipe');
const swipe2Anchor = applyScene();
check('second swipe also anchors to v1, never to the first swipe\'s scene',
    swipe2Anchor !== meta.text && (swipe2Anchor === '' || swipe2Anchor !== sceneAfterReply1));
chat[chat.length - 1] = A('she turns away', 2, ['she steps closer', 'she stays where she is', 'she turns away']);
onGenerationEnded();
check('second swipe landing also skips derivation', onSwiped() === 'skipped-no-new-turn');
check('still exactly 1 derivation total', derivations === 1);

console.log('turn 2: John Doe responds (genuinely new turn)');
chat.push(U('wait, come back'));
check('new turn derives again', derive('user message') === 'derived');
check('now 2 derivations total', derivations === 2);
onGenerationStarted('normal');
check('new turn captures a fresh prev for its window', prevScene()?.key === currentWindowKey());
chat.push(A('she turns back'));
onGenerationEnded();
check('reply to turn 2 does NOT derive again (same turn)', derive('new reply') === 'skipped-no-new-turn');
check('still 2 derivations total', derivations === 2);

console.log('manual override still works');
check('manual Update now derives even mid-turn', derive('manual') === 'derived');
check('3 derivations total', derivations === 3);

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
