import { getContext, saveMetadataDebounced } from '../../../../../extensions.js';
import { eventSource, event_types, generateRaw, chat_metadata, setExtensionPrompt, extension_prompt_types } from '../../../../../../script.js';
import { metadata_keys as an_keys, setFloatingPrompt } from '../../../../../authors-note.js';
// ?v=1.0.11: cache-bust — ST loads extension JS with no cache-buster,
// so a stale cached copy of this core file could survive a deploy.
import { EXTRACTOR_SYSTEM, buildExtractorPrompt, buildRetryPrompt, parseScene, formatScene, validateScene, missingLocationWords, missingStateWords, normalizeAnchorSettings, buildInjectedText, planMigration, sceneWindowKey, parseSceneCache, getCachedScene, putCachedScene, parseUseMap, getUseOverride, putUseOverride, parseFailedMap, getFailedReason, putFailedReason, removeFailedReason, resolveViewUse, failureAdoptsPrevious, USE_ON, USE_OFF, userTurnKey, parsePrevScene, formatPrevScene } from './scene-core-v27.js?v=1.0.11';
// v2.8.1: the generation-idle + AutoFormatter waits and the status
// writer now come from the shared helpers (ext-utils-v100.js) — one
// copy for all modules. The shared waitForAutoFormat carries the
// never-reject guard Scene Anchor's local copy lacked (a sync throw
// from whenSettled() used to escape updateScene as an unhandled
// rejection and lose the update).
import { makeSetStatus, waitForGenerationIdle as sharedWaitForGenerationIdle, waitForAutoFormat as sharedWaitForAutoFormat } from '../../../../ext-utils-v100.js';

// Scene Anchor v2: replaces the Grounding Checker, and no longer hijacks
// the Author's Note. After each exchange it runs ONE quiet extraction pass
// over the recent chat, validates the location against the chat text, and
// stores the scene in THIS chat's own metadata (scene_anchor_*). It is
// injected via setExtensionPrompt — the same mechanism Author's Note uses —
// with per-chat position / depth / role controls in its own panel, so the
// model is re-anchored to where the scene actually is instead of drifting
// (e.g. venue green room -> "cramped bus"). Design: DESIGN_V2.md.
// v2.4 (the user's request — "swipes mapped properly"): scenes are saved
// PER WINDOW VIEW in chat_metadata.scene_anchor_scenes, keyed by a
// fingerprint of the extraction window (last 12 messages' active-swipe
// texts + swipe_ids + chat length). Any trigger first tries to restore
// the saved scene for the exact current view — flipping a swipe back
// restores its scene instantly with NO model call; a derivation only
// runs for a view never derived before (or a manual Update now, which
// overwrites that view's save). Hand edits are stored under the
// current view's key, so an edit belongs to its view and returns with
// it; auto-update staying paused only blocks NEW derivations.
// v2.5 (the user's plan, per-view version): a "Use scene anchor" checkbox
// in the panel controls INJECTION ONLY, with automatic state per
// window view. A view with a validated/cached scene is used; a view
// whose forced derivation fails is suspended — the previous view's
// scene is not injected into it; flipping back to a known view
// restores its scene and use state with no model call. A manual
// tick/untick is an override for that view only and auto success or
// failure never flips it back. A validation rejection first gets ONE
// quiet retry instructed to reuse exact transcript wording for
// Location; only if the retry also fails is the view suspended
// (append-only failures instead carry the last good scene forward).
// chat_metadata gains: scene_anchor_use (map viewKey -> on|off manual
// overrides), scene_anchor_failed (map viewKey -> rejection reason),
// scene_anchor_active (the viewKey the stored scene text belongs to).
// v2.6 (the user's ask — wait for Auto Format): arrival-driven updates
// (new reply, and the view-change events an auto format write itself
// produces) now wait for AutoFormatter's settled signal before the
// window key is computed, when — and only when — Auto Quick Format
// will actually run (shared extensionSettings say AutoFormatter is
// enabled and its auto box is on; the decision is autoFormatWillRun
// in the shared helpers). The wait is capped at 120s and always falls through
// to a normal update, so it can never deadlock; with Auto Quick
// Format off or AutoFormatter absent, updates run exactly as in
// v2.5, with no added delay. Net effect per reply: the scene derives
// ONCE, from the final formatted text, instead of once from the raw
// reply and again after the format edit. scheduleUpdate also
// coalesces a burst of events into one pending update (force and
// wait flags merge), instead of one 600ms timer per event.
// v2.7 (the user's ask — streaming safety): every update first waits
// for any in-progress generation to finish (waitForGenerationIdle,
// below), so the scene is only ever derived from a complete
// message — with streaming on, triggers that land mid-generation
// (above all the user-message trigger) no longer derive from the
// partial reply and then again at the end. Idle = zero delay, so
// non-streaming behaviour is unchanged.
// v2.8 (the user's spec, 2026-11-26 — two-version anchor + new-turn trigger):
// Scene Anchor anchors ONLY the scene BEFORE the latest reply. Two
// versions are stored: (1) the pre-reply scene (scene_anchor_prev:
// {key, text}, captured when a generation starts, for the window as it
// stood then) and (2) the scene created after generation
// (scene_anchor_text + the per-view cache). On a swipe/regenerate/
// continue the new generation anchors to version (1) — shared from
// before — never to the post-generation scene of the swiped-away
// reply; a stale view (swiped/edited/deleted, not yet re-derived)
// also injects version (1) instead of nothing, and a manual Use-ON
// can no longer file the stored text into a stale view. The FULL
// anchor run happens ONLY on a genuinely new turn: a new message from
// the user (or another person) since the last derivation
// (scene_anchor_last_turn = userTurnKey). Consecutive character
// generations with no new input in between are a swipe — they reuse
// the older anchor and never re-derive. Manual runs, re-enables, and
// opening a chat with no scene at all always derive.

const EXT_ID = 'sceneAnchor';
const PROMPT_KEY = 'scene_anchor';
const META = {
    text: 'scene_anchor_text',
    position: 'scene_anchor_position',
    depth: 'scene_anchor_depth',
    role: 'scene_anchor_role',
    auto: 'scene_anchor_auto',
    scenes: 'scene_anchor_scenes', // v2.4: map windowKey -> sceneText (per-swipe saves)
    use: 'scene_anchor_use',       // v2.5: map windowKey -> 'on'|'off' (manual Use overrides)
    failed: 'scene_anchor_failed', // v2.5: map windowKey -> rejection reason (suspended views)
    active: 'scene_anchor_active', // v2.5: windowKey the stored scene text belongs to
    stale: 'scene_anchor_stale',   // v2.5: windowKey changed by swipe/edit/delete and not yet resolved — stored text is not trusted for it
    prev: 'scene_anchor_prev',     // v2.8: version (1), the pre-reply scene: JSON {key, text}
    lastTurn: 'scene_anchor_last_turn', // v2.8: userTurnKey the last derivation covered
};
const DEFAULTS = { enabled: true };
let initialized = false;
let running = false;
let dirty = false;
let lastKey = '';

function getSettings() {
    const ctx = getContext();
    if (!ctx.extensionSettings[EXT_ID] || typeof ctx.extensionSettings[EXT_ID] !== 'object') {
        ctx.extensionSettings[EXT_ID] = { ...DEFAULTS };
    }
    // v2.8.1: backfill for saves that predate the enabled key — without
    // this an old save without `enabled` read as disabled (isEnabled
    // is `!!getSettings().enabled`), silently switching the module off.
    const s = ctx.extensionSettings[EXT_ID];
    if (typeof s.enabled !== 'boolean') s.enabled = true;
    return s;
}

function getAnchor() {
    return normalizeAnchorSettings({
        position: chat_metadata[META.position],
        depth: chat_metadata[META.depth],
        role: chat_metadata[META.role],
        auto: chat_metadata[META.auto],
    });
}

// 1.0.9: card text for the Invention Detector's scene sanitiser —
// character + user names and the card's description / personality /
// scenario. Same shape as the Grounding Checker's buildCardText.
// 1.0.10 (Track G): the user persona is included too. Without it the
// sanitiser removed items established ONLY by the persona ("sweatpants
// on the floor" — sweatpants is in the John Doe persona, nowhere else).
// Best-effort like the Invention Detector's own buildAllowedText.
function buildCardText() {
    const ctx = getContext();
    const parts = [];
    if (ctx.name2) parts.push(ctx.name2);
    if (ctx.name1) parts.push(ctx.name1);
    try {
        const fields = ctx.getCharacterCardFields();
        if (fields) return parts.concat([fields.description || '', fields.personality || '', fields.scenario || '', fields.persona || ''].filter(Boolean)).join('\n');
    } catch (e) {
        const data = ctx.characters?.[ctx.characterId]?.data;
        if (data) return parts.concat([data.description || '', data.personality || '', data.scenario || ''].filter(Boolean)).join('\n');
    }
    return parts.filter(Boolean).join('\n');
}

// ---- v2.4 per-swipe scene saves ----

function currentWindowKey() {
    const ctx = getContext();
    if (!Array.isArray(ctx.chat)) return '';
    return sceneWindowKey(ctx.chatId, ctx.chat.length, ctx.chat.slice(-12));
}

function scenesCache() {
    return parseSceneCache(chat_metadata[META.scenes]);
}

function cacheScene(key, sceneText) {
    if (!key || !sceneText) return 0;
    const cache = putCachedScene(scenesCache(), key, sceneText);
    chat_metadata[META.scenes] = JSON.stringify(cache);
    return Object.keys(cache).length;
}

// ---- v2.8 two-version anchor ----

// Version (1): the scene as it was before the latest reply was
// generated, with the window key it was captured for.
function prevScene() {
    return parsePrevScene(chat_metadata[META.prev]);
}

function recordPrev(key, text) {
    const formatted = formatPrevScene({ key: key || '', text: text || '' });
    if (formatted && chat_metadata[META.prev] !== formatted) {
        chat_metadata[META.prev] = formatted;
        saveMetadataDebounced();
    }
}

// The new-turn marker: the userTurnKey the last derivation covered.
// A derivation records it; a restore or a skipped (swipe) update does not.
function recordTurn(turnKey) {
    if (turnKey && chat_metadata[META.lastTurn] !== turnKey) {
        chat_metadata[META.lastTurn] = turnKey;
        saveMetadataDebounced();
    }
}

// ---- v2.5 per-view Use state ----

function useMap() {
    return parseUseMap(chat_metadata[META.use]);
}

function useOverrideFor(key) {
    return getUseOverride(useMap(), key);
}

function setUseOverride(key, value) {
    if (!key) return;
    chat_metadata[META.use] = JSON.stringify(putUseOverride(useMap(), key, value));
    saveMetadataDebounced();
}

function failedMap() {
    return parseFailedMap(chat_metadata[META.failed]);
}

function failedReasonFor(key) {
    return getFailedReason(failedMap(), key);
}

function recordFailed(key, reason) {
    if (!key || !reason) return;
    chat_metadata[META.failed] = JSON.stringify(putFailedReason(failedMap(), key, reason));
    saveMetadataDebounced();
}

function clearFailed(key) {
    if (!key || !failedReasonFor(key)) return;
    chat_metadata[META.failed] = JSON.stringify(removeFailedReason(failedMap(), key));
    saveMetadataDebounced();
}

// A view changed (swipe / edit / delete) and has not resolved yet:
// the stored text must not be trusted for the new view until it
// derives, restores, or is hand-fixed. An appended message does NOT
// do this — the stored scene anchors the generation it triggers.
function markViewStale(key) {
    if (!key) return;
    if (chat_metadata[META.stale] !== key) {
        chat_metadata[META.stale] = key;
        saveMetadataDebounced();
    }
    applyScene();
}

function clearViewStale(key) {
    if (key && chat_metadata[META.stale] === key) {
        chat_metadata[META.stale] = '';
        saveMetadataDebounced();
    }
}

// Is the stored scene being injected for the current view right now?
function currentViewUse(key = currentWindowKey()) {
    return resolveViewUse({
        override: useOverrideFor(key),
        sceneText: chat_metadata[META.text] || '',
        currentKey: key,
        cachedScene: getCachedScene(scenesCache(), key),
        suspendedReason: failedReasonFor(key),
        staleKey: chat_metadata[META.stale] || '',
    });
}

// If this exact window view was derived (or hand-edited) before, put
// its saved scene back — no model call. Returns true on a hit.
function tryRestoreScene(key, reason) {
    if (!key) return false;
    const hit = getCachedScene(scenesCache(), key);
    if (!hit) return false;
    clearFailed(key);
    if (hit !== (chat_metadata[META.text] || '')) writeScene(hit);
    else { chat_metadata[META.active] = key; clearViewStale(key); applyScene(); refreshPanel(); }
    setStatus(`Saved scene for this swipe view — restored without regenerating (${reason}).`);
    return true;
}

const setStatus = makeSetStatus('#sa_status', '#sa_panel_status');

function hasSoloChat() {
    const ctx = getContext();
    return !ctx.groupId && ctx.characterId !== undefined;
}

// v2.7.1: while a regenerate / swipe generation is in flight, the
// anchor for it is the scene of the window WITHOUT the message being
// replaced — never the scene derived from that message itself.
// Set by the GENERATION_STARTED handler, cleared when generation
// ends/stops or the chat changes. Shape: { text } ('' = inject
// nothing for this generation; the pre-reply scene is unknown).
let generationRewind = null;

function computeRewindText() {
    try {
        const ctx = getContext();
        if (!Array.isArray(ctx.chat) || !ctx.chat.length) return '';
        const last = ctx.chat[ctx.chat.length - 1];
        if (!last || last.is_user) return '';
        const preChat = ctx.chat.slice(0, -1);
        const preKey = sceneWindowKey(ctx.chatId, preChat.length, preChat.slice(-12));
        const preCached = getCachedScene(scenesCache(), preKey);
        if (preCached) return preCached;
        // v2.8: the explicitly stored version (1) — the scene in effect
        // when this reply's generation started. It is keyed by the
        // pre-reply window, so it only applies when the window has not
        // moved since (an edit in between leaves it unused, safely).
        const prev = prevScene();
        if (prev && prev.key === preKey && prev.text) return prev.text;
        // The stored text belongs to the pre-reply view exactly when
        // its recorded owner key is the pre-reply key.
        if (preKey && chat_metadata[META.active] === preKey) return chat_metadata[META.text] || '';
        return '';
    } catch (e) { return ''; }
}

// The scene applyScene would inject for a window key, without the
// in-flight rewind: the view's own cached scene, else the stored text
// when the view is allowed to use it. One resolution path, shared by
// applyScene and the pre-reply capture at generation start.
function resolveInjectionText(key) {
    if (!key) return '';
    const cached = getCachedScene(scenesCache(), key);
    if (cached) return cached;
    if (!currentViewUse(key)) return '';
    return chat_metadata[META.text] || '';
}

// Is the anchor effectively in use for this view right now — what the
// panel's "Use scene anchor" box shows. Unlike currentViewUse (which
// answers for the STORED scene only), a stale view counts as in use
// when its pre-reply anchor exists: v2.8 injects version (1) for it.
function effectiveUse(key) {
    if (!key) return false;
    const override = useOverrideFor(key);
    if (override === USE_OFF) return false;
    if (override === USE_ON) return true;
    if (getCachedScene(scenesCache(), key)) return true;
    if (failedReasonFor(key)) return false;
    if ((chat_metadata[META.stale] || '') === key) return !!computeRewindText();
    return currentViewUse(key);
}

// Single funnel for injection. Extension prompts are wiped by ST on every
// chat switch (clearChat), so this is re-called at every lifecycle point.
function applyScene() {
    try {
        // v2.8: injection is VIEW-SYNCED, not text-blind. The old
        // code injected chat_metadata[META.text] whenever ANY view
        // was usable — but META.text is the LAST derived scene, which
        // may belong to a different swipe view (or to the very reply
        // being regenerated). The text is now chosen per view:
        // rewind text during a regenerate/swipe/continue generation,
        // else this view's OWN cached scene, else — for a stale view
        // (swiped/edited/deleted, derivation skipped by the new-turn
        // rule) — the pre-reply anchor (version 1), never the stored
        // text of the view it replaced; else the stored text (which
        // anchors an ordinary appended generation by design). A manual
        // Use-ON for a stale view also resolves to the pre-reply
        // anchor now: the old code filed the stored text into it,
        // permanently poisoning that view's cache entry.
        let text = '';
        if (getSettings().enabled && hasSoloChat()) {
            if (generationRewind) {
                text = generationRewind.text || '';
            } else {
                const key = currentWindowKey();
                const cached = key ? getCachedScene(scenesCache(), key) : null;
                const override = key ? useOverrideFor(key) : null;
                const suspended = key ? failedReasonFor(key) : null;
                const isStale = !!key && (chat_metadata[META.stale] || '') === key;
                if (override === USE_OFF) text = '';
                else if (suspended && override !== USE_ON) text = '';
                else if (cached) text = cached;
                else if (isStale) text = computeRewindText();
                else if (currentViewUse(key)) text = chat_metadata[META.text] || '';
            }
        }
        const injected = text ? buildInjectedText(text) : '';
        if (!injected) {
            setExtensionPrompt(PROMPT_KEY, '', extension_prompt_types.NONE, 0);
            return;
        }
        const a = getAnchor();
        setExtensionPrompt(PROMPT_KEY, injected, a.position, a.depth, false, a.role);
    } catch (e) {
        console.warn('[SceneAnchor] applyScene failed', e);
    }
}

// Move a v1 scene out of the Author's Note into our own storage, once per
// chat, leaving any hand-written remainder in the note untouched.
function migrateIfNeeded() {
    try {
        const plan = planMigration(chat_metadata[an_keys.prompt] || '', chat_metadata[META.text] || '');
        if (!plan) return;
        chat_metadata[META.text] = plan.sceneText;
        chat_metadata[META.active] = currentWindowKey();
        cacheScene(currentWindowKey(), plan.sceneText);
        chat_metadata[an_keys.prompt] = plan.noteText;
        const ta = document.querySelector('#extension_floating_prompt');
        if (ta) ta.value = plan.noteText;
        try { setFloatingPrompt(); } catch (e) { /* AN refresh is best-effort */ }
        saveMetadataDebounced();
        setStatus('Moved the scene out of the Author\'s Note into Scene Anchor.');
        console.log('[SceneAnchor] migrated scene out of Author\'s Note');
    } catch (e) {
        console.warn('[SceneAnchor] migration failed', e);
    }
}

function writeScene(sceneText) {
    chat_metadata[META.text] = sceneText;
    // The stored text now belongs to the current view; if that view
    // was suspended, a scene reaching writeScene means it is back.
    const key = currentWindowKey();
    if (key) { chat_metadata[META.active] = key; clearFailed(key); clearViewStale(key); }
    saveMetadataDebounced();
    applyScene();
    refreshPanel();
}

// Manual reset for THIS chat: drop the tracked scene AND every per-swipe
// save, and remove the injection at once, so a wrong anchored detail
// (e.g. an invented outfit) cannot restore itself from a cached view.
// Auto-update is left as-is: when it is on, the next reply re-derives a
// fresh scene from the chat; when a hand edit paused it, it stays paused
// until "Update scene now" is used.
function clearSceneAnchor() {
    if (!hasSoloChat()) {
        setStatus('Open a character chat to clear its Scene Anchor.');
        return;
    }
    const hadText = !!(chat_metadata[META.text] || '').trim();
    const cachedCount = Object.keys(scenesCache()).length;
    const hadViewState = Object.keys(useMap()).length + Object.keys(failedMap()).length;
    if (!hadText && !cachedCount && !hadViewState) {
        setStatus('Scene Anchor is already empty for this chat.');
        return;
    }
    if (!window.confirm('Clear the Scene Anchor for this chat? The tracked scene and all its per-swipe saves will be removed. It re-derives from the chat on the next update.')) return;
    chat_metadata[META.text] = '';
    chat_metadata[META.scenes] = '{}';
    chat_metadata[META.use] = '{}';
    chat_metadata[META.failed] = '{}';
    chat_metadata[META.active] = '';
    chat_metadata[META.stale] = '';
    chat_metadata[META.prev] = '';
    chat_metadata[META.lastTurn] = '';
    lastKey = '';
    saveMetadataDebounced();
    applyScene();
    refreshPanel();
    setStatus(getAnchor().auto
        ? 'Scene Anchor cleared for this chat — it will re-derive from the chat on the next reply.'
        : 'Scene Anchor cleared for this chat — auto-update is paused, so use “Update scene now” when you want it back.');
}

// v2.6/v2.7 waits (AutoFormatter settle + generation idle) now live in
// the shared helpers (ext-utils-v100.js) — sharedWaitForAutoFormat /
// sharedWaitForGenerationIdle, called from updateScene below.

async function updateScene(reason, { force = false, waitForAuto = false } = {}) {
    if (!getSettings().enabled) return;
    // v2.7: wait for any in-progress generation to complete first,
    // so the window key and transcript always cover the FULL reply.
    // (Shared helper — see the pointer comment above updateScene.)
    await sharedWaitForGenerationIdle({ eventSource, eventTypes: event_types, setStatus, label: 'Scene Anchor' });
    if (!getSettings().enabled) return;
    let ctx = getContext();
    if (ctx.groupId || ctx.characterId === undefined || !Array.isArray(ctx.chat) || ctx.chat.length < 2) return;
    // v2.6: an arrival-driven update derives from the FINAL text —
    // wait for Auto Quick Format (when it will run) BEFORE the window
    // key is fingerprinted, so one derivation covers the reply. The
    // wait can take seconds, so the context is re-read afterwards
    // (the user may have switched chats while waiting).
    if (waitForAuto) {
        let afSettings;
        try { afSettings = getContext().extensionSettings?.autoFormatter; } catch (e) { afSettings = undefined; }
        await sharedWaitForAutoFormat({ autoFormatterSettings: afSettings, autoFormatApi: (typeof window !== 'undefined' ? window.AutoFormatter : undefined), setStatus, label: 'Scene Anchor' });
        ctx = getContext();
        if (ctx.groupId || ctx.characterId === undefined || !Array.isArray(ctx.chat) || ctx.chat.length < 2) return;
    }

    // v2.4 mapping first: the key fingerprints the WHOLE extraction
    // window (active-swipe texts + swipe_ids + chat length), so a
    // swipe flip, an edit, or a deletion inside the window is a
    // different view, and flipping back reproduces the earlier view.
    const key = currentWindowKey();
    // v2.8 trigger rule: the latest user/other-person message, as a
    // fingerprint. A new turn changes it; a swipe/regenerate does not.
    const turnKey = userTurnKey(ctx.chat);
    // Nothing about the view changed since the last restore/derive —
    // plain send/receive triggers can stop here. View changes arrive
    // with force=true and always get their restore attempt.
    if (!force && reason !== 'manual' && key && key === lastKey) return;
    // A forced run is a view change by definition: mark it stale now
    // (the event handler already did, this covers any other caller).
    // A restore hit below clears the mark again synchronously.
    if (force && key) markViewStale(key);
    // Restore before deriving: a view derived (or hand-edited) before
    // gets its own saved scene back with NO model call. Manual
    // "Update now" is the sole bypass — it re-derives and overwrites
    // this view's save. Restores run even while auto-update is paused:
    // restoring is not a new derivation, and a hand edit lives under
    // its own view's key, so nothing of the user's gets overwritten.
    if (reason !== 'manual' && tryRestoreScene(key, reason)) { lastKey = key; return; }

    // v2.5: a view whose derivation was already rejected (after the
    // retry) stays suspended quietly — no repeat model calls, no repeat
    // toasts — until the view changes, it is hand-fixed, or the user
    // retries it with "Update scene now" (manual bypasses this check).
    if (reason !== 'manual') {
        const suspended = failedReasonFor(key);
        if (suspended) {
            lastKey = key;
            applyScene();
            refreshPanel();
            setStatus(`Scene Anchor is not used for this swipe view — its update did not succeed (${suspended}). “Update scene now” retries it.`);
            return;
        }
    }

    // A hand-edited scene pauses auto DERIVATION for this chat; only
    // the explicit "Update now" button overrides that.
    if (!getAnchor().auto && reason !== 'manual') {
        setStatus('No saved scene for this view, and auto-update is paused (hand edit) — “Update scene now” derives it.');
        return;
    }

    // v2.8 trigger rule (user decision, 2026-11-26): a FULL anchor run happens
    // only on a genuinely new turn — a new message from the user (or
    // another person) since the last derivation. A consecutive
    // character generation with no new input in between is a swipe:
    // do NOT re-derive; the older pre-reply anchor stays in use for
    // that view (the stale mark stays set, and applyScene injects
    // version (1) for it). Manual runs, re-enables, and opening a
    // chat with no scene at all always derive. Skipping here never
    // sets `dirty`: there is nothing to follow up on.
    const bypass = reason === 'manual' || reason === 'auto re-enabled' || reason === 'enabled';
    const hasAnyScene = !!(chat_metadata[META.text] || '').trim() || !!getCachedScene(scenesCache(), key);
    const isNewTurn = !!turnKey && turnKey !== (chat_metadata[META.lastTurn] || '');
    if (!bypass && !isNewTurn && !(reason === 'chat opened' && !hasAnyScene)) {
        lastKey = key;
        setStatus('No new turn since the last anchor — keeping the older pre-reply anchor (likely a swipe).');
        return;
    }

    if (running) { dirty = true; return; }
    running = true;

    // What happens when this derivation cannot produce a valid scene.
    // Append-only triggers (a new reply landed, the previous scene was
    // fed to the extractor and has probably not moved): the last good
    // scene is adopted for this view and stays in use. Everything else
    // (swipe / edit / delete, chat opened, manual): this view is
    // suspended — its stored text stays visible in the panel, but the
    // previous view's scene is NOT injected into it. Suspensions are
    // recorded per view so they stay quiet across reloads; only a
    // validation rejection raises the yellow toast, once per view.
    // A view with its own already-validated saved scene keeps it.
    const handleFailure = (kind, reasonText, previousScene) => {
        lastKey = key;
        // Adoption (carrying the last good scene into this view) is
        // never right for a view marked stale — a swipe/edit/delete
        // changed it, possibly via the follow-up pass, and the old
        // scene may be exactly what the change removed.
        if (previousScene && String(previousScene).trim() && chat_metadata[META.stale] !== key && failureAdoptsPrevious({ force, reason })) {
            // v2.7.1: adoption sets the stored text for this view but
            // must NOT file the previous view's scene in the per-view
            // cache under this view's key — it was never derived or
            // validated for this view, and a cached entry later
            // outranks safety checks as if it had been.
            writeScene(previousScene);
            recordTurn(turnKey);
            setStatus(`Scene update failed or was rejected (${reasonText}) — the last good scene was carried forward for this view and is still in use.`);
            return;
        }
        // A view that already has its OWN saved scene (only reachable
        // via a manual re-derive, which bypasses the restore) keeps
        // that scene in use — a failed refresh must not suspend a
        // scene this exact view already validated.
        const ownScene = getCachedScene(scenesCache(), key);
        if (ownScene) {
            writeScene(ownScene);
            recordTurn(turnKey);
            setStatus(`Scene update failed or was rejected (${reasonText}) — this view's saved scene is kept and still in use.`);
            return;
        }
        const wasAlreadySuspended = !!failedReasonFor(key);
        recordFailed(key, kind === 'validation' ? reasonText : `${kind} failure: ${reasonText}`);
        if (kind === 'validation' && (reason === 'manual' || !wasAlreadySuspended)) {
            if (window.toastr) window.toastr.warning(`Scene Anchor rejected: ${reasonText}. This swipe view's anchor is off until it derives cleanly.`, 'Scene Anchor', { timeOut: 8000 });
        }
        applyScene();
        refreshPanel();
        setStatus(`Scene Anchor is not used for this swipe view — ${kind === 'validation' ? `its update was rejected (${reasonText})` : 'its update failed'}, so nothing is injected for it. The stored scene above is kept, just not used for this view. “Update scene now” retries it.`);
    };

    try {
        // On a forced re-derive (edit/delete/swipe) do NOT feed the
        // previous scene to the extractor or trust it for validation: if
        // the deleted/edited text was the source of a wrong scene, the old
        // scene would otherwise validate itself and never clear.
        const previousScene = force ? '' : (chat_metadata[META.text] || '');
        const recent = ctx.chat.slice(-12);
        const transcript = recent.map(m => `${m.name}: ${m.mes}`).join('\n\n');
        const sourceText = force ? transcript : `${transcript}\n${previousScene}`;
        setStatus('Updating scene…');
        const raw = await generateRaw({ prompt: buildExtractorPrompt(previousScene, transcript), systemPrompt: EXTRACTOR_SYSTEM, responseLength: 220 });
        // The view changed mid-derivation (a swipe/edit landed while
        // the model was answering): this extraction belongs to a view
        // that is no longer current — drop it, the follow-up pass
        // handles the new view.
        if (currentWindowKey() !== key) { dirty = true; setStatus('Scene changed while updating — re-deriving for the new view…'); return; }
        let scene = parseScene(raw);
        if (!scene) {
            console.warn('[SceneAnchor] extraction unparseable for this view. Raw:', raw);
            handleFailure('parse', 'unparseable', previousScene);
            return;
        }
        let check = validateScene(scene, sourceText);
        let retried = false;
        if (!check.ok) {
            // v2.5: ONE quiet retry before giving up, told the exact
            // rejected words and that Location must reuse transcript
            // wording — a paraphrase like "entrance" for "backstage
            // door" should correct itself here instead of killing the
            // update for this view.
            retried = true;
            const missing = [...missingLocationWords(scene, sourceText), ...missingStateWords(scene, sourceText)];
            console.warn('[SceneAnchor] rejected extraction, retrying once with exact-wording instruction:', check.reason);
            const retryRaw = await generateRaw({ prompt: buildRetryPrompt(previousScene, transcript, missing), systemPrompt: EXTRACTOR_SYSTEM, responseLength: 220 });
            if (currentWindowKey() !== key) { dirty = true; setStatus('Scene changed while updating — re-deriving for the new view…'); return; }
            const retryScene = parseScene(retryRaw);
            if (!retryScene) {
                console.warn('[SceneAnchor] retry extraction unparseable. Raw:', retryRaw);
                handleFailure('parse', 'unparseable on retry', previousScene);
                return;
            }
            const retryCheck = validateScene(retryScene, sourceText);
            scene = retryScene;
            check = retryCheck;
        }
        if (!check.ok) {
            console.warn('[SceneAnchor] rejected extraction (after retry):', check.reason, scene);
            handleFailure('validation', check.reason, previousScene);
            return;
        }
        const formatted = formatScene(scene);
        // 1.0.9: Invention Detector — block invented objects/facts from
        // entering the scene. The extractor can invent (Abby's notes
        // invented a "dropped towel on the floor" that appears in no
        // message); the transcript + card + persona are the only
        // sources, never the previous scene — an invention already in
        // the scene would otherwise launder itself as established. Guarded: if the
        // invention core cannot load, or the block toggle is off, the
        // scene is saved exactly as before. A scene that sanitises to
        // nothing is a failed derivation (previous scene kept, same as
        // a rejected extraction).
        let finalScene = formatted;
        let blocked = [];
        try {
            const invSettings = getContext().extensionSettings?.['inventionDetector'];
            const blockOn = !invSettings || invSettings.blockFromScene !== false;
            if (blockOn) {
                const { sanitizeSceneText } = await import('../invention/invention-core-v10.js?v=1.0.11');
                const clean = sanitizeSceneText(formatted, `${transcript}\n${buildCardText()}`);
                if (clean.changed) {
                    blocked = clean.blocked;
                    if (!clean.text) {
                        console.warn('[SceneAnchor] scene contained only invented details, rejected:', clean.blocked);
                        handleFailure('validation', 'scene contained only invented details', previousScene);
                        return;
                    }
                    finalScene = clean.text;
                    console.log('[SceneAnchor] Invention Detector removed from scene:', clean.blocked);
                }
            }
        } catch (e) {
            console.warn('[SceneAnchor] invention sanitiser unavailable, saving scene as-is', e);
        }
        const savedCount = cacheScene(key, finalScene);
        writeScene(finalScene);
        lastKey = key;
        recordTurn(turnKey);
        setStatus(`Scene updated (${reason})${retried ? ' — corrected on a retry with exact transcript wording' : ''}${blocked.length ? ` — Invention Detector removed: ${blocked.join('; ')}` : ''}: ${scene['Location']}${savedCount ? ` — saved for this view (${savedCount} in this chat)` : ''}${useOverrideFor(key) === USE_OFF ? ' — saved for this view, but “Use scene anchor” is off by your choice for this view, so it is not injected.' : ''}`);
        console.log('[SceneAnchor] scene updated:', scene);
    } catch (e) {
        console.error('[SceneAnchor] update failed', e);
        try { handleFailure('error', 'model call failed', force ? '' : (chat_metadata[META.text] || '')); } catch (e2) { setStatus('Last update failed — see the panel for this view’s Use state.'); }
    } finally {
        running = false;
        if (dirty) { dirty = false; setTimeout(() => updateScene('follow-up'), 500); }
    }
}

// v2.6: coalesced scheduling — a burst of events (a reply lands, the
// auto format edits it, a swipe fires) used to arm one 600ms timer
// EACH, waking updateScene repeatedly for the guards to absorb.
// Now a burst shares one timer; force/wait flags merge, and a forced
// (view-change) reason wins over a plain one.
let updateTimer = null;
let queuedUpdate = null;
function scheduleUpdate(reason, opts = {}) {
    if (queuedUpdate) {
        queuedUpdate.opts = {
            force: !!(queuedUpdate.opts.force || opts.force),
            waitForAuto: !!(queuedUpdate.opts.waitForAuto || opts.waitForAuto),
        };
        if (opts.force) queuedUpdate.reason = reason;
    } else {
        queuedUpdate = { reason, opts: { force: !!opts.force, waitForAuto: !!opts.waitForAuto } };
    }
    if (updateTimer) return;
    updateTimer = setTimeout(() => {
        updateTimer = null;
        const q = queuedUpdate;
        queuedUpdate = null;
        updateScene(q.reason, q.opts);
    }, 600);
}

// ---------- Panel (own floating panel; the only per-chat editor) ----------

function refreshPanel() {
    const panel = document.querySelector('#sceneAnchorPanel');
    if (!panel) return;
    const solo = hasSoloChat();
    const a = getAnchor();
    const ta = document.querySelector('#sa_panel_text');
    // v2.8: the textarea shows this view's EFFECTIVE scene, not blindly
    // the stored text: the view's own cached scene, else — for a stale
    // view — its pre-reply anchor (what is actually injected for it),
    // else the stored text (suspended views keep showing it: it is kept,
    // just not used). Never touch it while the user is typing in it.
    if (ta && document.activeElement !== ta) {
        const key = solo ? currentWindowKey() : '';
        const cached = key ? getCachedScene(scenesCache(), key) : null;
        const isStale = !!key && (chat_metadata[META.stale] || '') === key;
        const suspended = key ? failedReasonFor(key) : null;
        ta.value = cached || (isStale && !suspended ? computeRewindText() : (chat_metadata[META.text] || ''));
    }
    for (const input of panel.querySelectorAll('input[name="sa_position"]')) {
        input.checked = Number(input.value) === a.position;
    }
    const depth = document.querySelector('#sa_depth');
    if (depth) { depth.value = a.depth; depth.disabled = !solo || a.position !== 1; }
    const role = document.querySelector('#sa_role');
    if (role) { role.value = String(a.role); role.disabled = !solo || a.position !== 1; }
    const auto = document.querySelector('#sa_auto');
    if (auto) auto.checked = a.auto;
    // v2.5: the Use checkbox mirrors the CURRENT view's resolved
    // state, and its caption says whether that state is automatic
    // (per-view) or the user's manual choice for this view.
    const useBox = document.querySelector('#sa_use');
    const useMode = document.querySelector('#sa_use_mode');
    if (useBox || useMode) {
        const key = solo ? currentWindowKey() : '';
        const override = solo ? useOverrideFor(key) : null;
        // v2.8: the box shows whether the anchor is EFFECTIVELY in use
        // for this view — a stale view counts as in use when its
        // pre-reply anchor exists, since that is what is injected.
        if (useBox) useBox.checked = solo ? effectiveUse(key) : false;
        if (useMode) useMode.textContent = !solo ? '' : override ? '(your choice for this view)' : '(automatic for this view)';
    }
    for (const el of panel.querySelectorAll('textarea, input, select, button')) {
        if (el.id !== 'sa_panel_close') el.disabled = !solo;
    }
    const note = document.querySelector('#sa_panel_nochat');
    if (note) note.style.display = solo ? 'none' : 'block';
}

function togglePanel(show) {
    const panel = document.querySelector('#sceneAnchorPanel');
    if (!panel) return;
    const willShow = typeof show === 'boolean' ? show : panel.style.display !== 'flex';
    if (willShow) refreshPanel();
    panel.style.display = willShow ? 'flex' : 'none';
}

function saveAnchorControl(patch) {
    for (const [k, v] of Object.entries(patch)) chat_metadata[META[k]] = v;
    saveMetadataDebounced();
    applyScene();
    refreshPanel();
}

function buildPanel() {
    if (document.querySelector('#sceneAnchorPanel')) return;
    const html = `
    <div id="sceneAnchorPanel" class="drawer-content flexGap5">
        <div class="panelControlBar flex-container alignItemsBaseline">
            <div class="fa-fw fa-solid fa-grip drag-grabber"></div>
            <div class="inline-drawer-maximize">
                <i class="floating_panel_maximize fa-fw fa-solid fa-window-maximize"></i>
            </div>
            <div id="sa_panel_close" class="fa-fw fa-solid fa-circle-xmark floating_panel_close"></div>
        </div>
        <b>Scene Anchor</b>
        <small><b>Unique to this chat</b>. Auto-tracked scene state, injected into the prompt for this chat only — the Author's Note is no longer used. <b>Scenes are saved per swipe view</b>: flipping back to an earlier swipe restores that view's scene instantly, with no model call; only a view never derived before costs a call.</small>
        <small id="sa_panel_nochat" style="display:none">Open a character chat to use Scene Anchor.</small>
        <textarea id="sa_panel_text" class="text_pole textarea_compact" rows="7" placeholder="No scene tracked yet for this chat."></textarea>
        <label class="checkbox_label" for="sa_use">
            <input type="checkbox" id="sa_use">
            <span>Use scene anchor for this swipe view</span>
            <small id="sa_use_mode"></small>
        </label>
        <small>Checked = this view's scene is injected. It follows each swipe view on its own: a view with a good scene is used, a view whose update failed is not — the previous view's scene is never injected into it — and flipping back restores a known view's state with no model call. Ticking or unticking it by hand sticks for this view only; automatic success or failure will not flip your choice back. This box controls injection only — scene tracking keeps running while it is off.</small>
        <div class="floating_prompt_radio_group">
            <label class="checkbox_label">
                <input type="radio" name="sa_position" value="2">
                <span>Before Main Prompt / Story String</span>
            </label>
            <label class="checkbox_label">
                <input type="radio" name="sa_position" value="0">
                <span>After Main Prompt / Story String</span>
            </label>
            <label class="checkbox_label alignItemsCenter">
                <input type="radio" name="sa_position" value="1">
                <span>In-chat @ Depth</span>
                <input id="sa_depth" class="text_pole textarea_compact widthNatural" type="number" min="0" max="999">
                <span>as</span>
                <select id="sa_role" class="text_pole widthNatural">
                    <option value="0">System</option>
                    <option value="1">User</option>
                    <option value="2">Assistant</option>
                </select>
            </label>
        </div>
        <label class="checkbox_label" for="sa_auto">
            <input type="checkbox" id="sa_auto">
            <span>Auto-update after each reply</span>
        </label>
        <small>Editing the scene text by hand pauses auto-update for this chat, so your edit is never overwritten.</small>
        <div class="flex-container alignItemsCenter flexGap5">
            <button id="sa_panel_update" class="menu_button" type="button">Update scene now</button>
            <button id="sa_panel_clear" class="menu_button" type="button">Clear scene anchor</button>
        </div>
        <small id="sa_panel_status">Idle.</small>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);

    let editTimer = null;
    $('#sa_panel_text').on('input', function () {
        clearTimeout(editTimer);
        const value = $(this).val();
        editTimer = setTimeout(() => {
            const wasAuto = getAnchor().auto;
            chat_metadata[META.text] = value;
            // v2.4: the edit belongs to THIS window view — store it
            // under the view's key so flipping away and back restores
            // the edited scene for this view, not the derived one.
            const editKey = currentWindowKey();
            chat_metadata[META.active] = editKey;
            clearViewStale(editKey);
            cacheScene(editKey, value);
            // v2.5: a hand edit is a hand fix — this view is no longer
            // suspended. A manual Use override (if any) is untouched:
            // if the user switched this view off by hand, the edited
            // scene is saved for it but still not injected.
            clearFailed(editKey);
            if (wasAuto) {
                chat_metadata[META.auto] = false;
                setStatus('Hand edit saved for this view — auto-update paused for this chat.');
            }
            saveMetadataDebounced();
            applyScene();
            refreshPanel();
        }, 400);
    });
    $('input[name="sa_position"]').on('change', function () {
        saveAnchorControl({ position: Number($(this).val()) });
    });
    $('#sa_depth').on('change', function () {
        saveAnchorControl({ depth: Number($(this).val()) });
    });
    $('#sa_role').on('change', function () {
        saveAnchorControl({ role: Number($(this).val()) });
    });
    $('#sa_auto').on('change', function () {
        saveAnchorControl({ auto: !!$(this).prop('checked') });
        if ($(this).prop('checked')) scheduleUpdate('auto re-enabled');
    });
    $('#sa_use').on('change', function () {
        // v2.5: a manual Use choice is an override for THIS view only.
        // Switching on adopts the stored scene text for this view (it
        // becomes this view's scene, any suspension is lifted) — or, if
        // there is no scene text yet, just arms injection so the next
        // successful derivation for this view is used. Switching off
        // stops injection for this view; tracking keeps running.
        const on = !!$(this).prop('checked');
        const key = currentWindowKey();
        if (!key) return;
        setUseOverride(key, on ? USE_ON : USE_OFF);
        if (on) {
            clearFailed(key);
            clearViewStale(key);
            // v2.7.1: only adopt the stored text for this view when it
            // actually belongs to this view (its owner key matches) or
            // this view has its own cached scene. The old code filed
            // whatever text was stored — possibly another view's, or a
            // just-regenerated reply's scene — under this view's key,
            // permanently poisoning its cache entry.
            const ownCached = getCachedScene(scenesCache(), key);
            const stored = chat_metadata[META.text] || '';
            const text = ownCached || (chat_metadata[META.active] === key ? stored : '');
            if (text.trim()) {
                chat_metadata[META.text] = text;
                chat_metadata[META.active] = key;
                cacheScene(key, text);
            }
            saveMetadataDebounced();
        }
        applyScene();
        refreshPanel();
        setStatus(on
            ? '“Use scene anchor” is on by your choice for this swipe view — the stored scene is injected for this view until you change it.'
            : '“Use scene anchor” is off by your choice for this swipe view — nothing is injected for this view. Scene tracking still runs.');
    });
    $('#sa_panel_update').on('click', () => updateScene('manual'));
    $('#sa_panel_clear').on('click', () => clearSceneAnchor());
    $('#sa_panel_close').on('click', () => togglePanel(false));

    // Wand-menu entry (same menu the other chat tools live in).
    const menu = document.querySelector('#extensionsMenu');
    if (menu && !document.querySelector('#sa_wand_container')) {
        menu.insertAdjacentHTML('beforeend', `
        <div id="sa_wand_container" class="extension_container">
            <div id="sa_wand_item" class="list-group-item flex-container flexGap5 alignItemsCenter" style="cursor:pointer">
                <i class="fa-solid fa-anchor"></i><span>Scene Anchor</span>
            </div>
        </div>`);
        $('#sa_wand_item').on('click', () => togglePanel());
    }
}

// ---------- Settings drawer (global controls only) ----------

// 1.0.5: the suite owns the only drawer row for this tool (one line:
// toggle + status). When `host` is given, render only the controls
// into it — no separate drawer block, no enabled checkbox (the suite
// row toggle drives setEnabled), no explanation paragraphs (those live
// in the suite's help pop-up). Without `host`, keep the old standalone
// rendering as a fallback.
function buildSettingsUi(host) {
    const settings = getSettings();
    if (host) {
        const html = `
                <div class="flex-container alignItemsCenter flexGap5">
                    <button id="sa_open_panel" class="menu_button" type="button">Open Scene Anchor panel</button>
                    <button id="sa_update_now" class="menu_button" type="button">Update scene now</button>
                    <button id="sa_clear_now" class="menu_button" type="button">Clear scene anchor</button>
                </div>
                <small id="sa_status">Idle.</small>`;
        $(host).append(html);
        $('#sa_update_now').on('click', () => updateScene('manual'));
        $('#sa_clear_now').on('click', () => clearSceneAnchor());
        $('#sa_open_panel').on('click', () => togglePanel(true));
        return;
    }
    const html = `
    <div id="scene_anchor_settings" class="extension_settings_block">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Scene Anchor</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label" for="sa_enabled">
                    <input type="checkbox" id="sa_enabled" ${settings.enabled ? 'checked' : ''}>
                    <span>Enabled — auto-track the scene for each chat</span>
                </label>
                <div class="flex-container alignItemsCenter flexGap5">
                    <button id="sa_open_panel" class="menu_button" type="button">Open Scene Anchor panel</button>
                    <button id="sa_update_now" class="menu_button" type="button">Update scene now</button>
                    <button id="sa_clear_now" class="menu_button" type="button">Clear scene anchor</button>
                </div>
                <small id="sa_status">Idle.</small>
                <br>
                <small>After each reply, one quiet pass extracts the current location, who is present, character state, key objects, and activity, and stores it in this chat's own Scene Anchor (injected at your chosen position/depth — see the panel, via the wand menu). The location is checked against the chat text — a rejected extraction gets one quiet retry that must reuse exact transcript wording, and if that also fails the view is suspended instead of keeping a stale scene in use. <b>Per-view Use (panel):</b> the panel's “Use scene anchor” box controls injection for the current swipe view only — automatic per view, and a manual tick/untick sticks for that view. <b>Per-swipe saves:</b> each scene is stored against the exact swipe view it was derived from (up to 40 per chat) — flipping through swipes restores each view's own scene instantly with no model call, a call only runs for a view never derived before (or when you force one with Update scene now), and a hand edit is saved under its view and comes back with it. <b>Two-version anchor (v2.8):</b> the anchor is always the scene from BEFORE the latest reply — a swipe reuses that older anchor with no model call and never lets the swiped-away reply's scene contaminate the new one; a full anchor run happens only on a genuinely new turn (a new message from you after the reply). Costs one short extra model call per new turn. When Auto Formatter's Auto Quick Format is on, the update waits for the format to finish first, so the scene is derived once from the final text; with it off, updates run immediately as before.</small><br><small>Full off (don't load at all): Extensions → Manage extensions (top right) → toggle off → reload page.</small>
            </div>
        </div>
    </div>`;
    $('#extensions_settings').append(html);
    $('#sa_enabled').on('change', function () {
        setEnabled(!!$(this).prop('checked'));
    });
    $('#sa_update_now').on('click', () => updateScene('manual'));
    $('#sa_clear_now').on('click', () => clearSceneAnchor());
    $('#sa_open_panel').on('click', () => togglePanel(true));
}

export function isEnabled() { return !!getSettings().enabled; }

export function setEnabled(v) {
    getSettings().enabled = !!v;
    getContext().saveSettingsDebounced();
    applyScene();
    if (getSettings().enabled) scheduleUpdate('enabled');
}

export async function init(host) {
    if (initialized) return;
    initialized = true;
    getSettings();
    buildSettingsUi(host);
    buildPanel();
    migrateIfNeeded();
    applyScene();
    refreshPanel();
    eventSource.on(event_types.MESSAGE_RECEIVED, () => scheduleUpdate('new reply', { waitForAuto: true }));
    eventSource.on(event_types.MESSAGE_SENT, () => scheduleUpdate('user message'));
    eventSource.on(event_types.CHAT_CHANGED, () => {
        lastKey = '';
        generationRewind = null;
        migrateIfNeeded();
        applyScene();
        refreshPanel();
        scheduleUpdate('chat opened');
    });
    // Re-apply before each generation as a safety net: ST wipes extension
    // prompts on chat switch, and nothing may have re-set ours since.
    // v2.8: two-version anchor. For a regenerate / swipe / continue, the
    // message being replaced or continued is still in the chat at this
    // point (ST emits GENERATION_STARTED before it deletes / overwrites
    // it), and the stored scene was derived FROM that message — injecting
    // it would anchor the replacement to its own outcome. Use the stored
    // pre-reply scene (version 1) for the whole generation, and do NOT
    // re-capture here: capturing now would file the swiped-away reply's
    // post-generation scene as "pre". For any other generation, capture
    // the scene in effect for the pre-generation window as version (1):
    // the reply about to be generated has no scene yet, and a later
    // swipe of it must anchor to this one. A dry run (prompt token
    // counting) never ends with GENERATION_ENDED — don't let one arm or
    // clear the rewind state a real generation depends on.
    if (event_types.GENERATION_STARTED) {
        eventSource.on(event_types.GENERATION_STARTED, (type, _params, dryRun) => {
            // Dry runs (prompt token counting) never end with
            // GENERATION_ENDED — don't let one arm or clear the
            // rewind state a real generation depends on.
            if (dryRun) { applyScene(); return; }
            // 1.0.10 (Track D): 'quiet' and 'impersonate' generations
            // never produce a character reply, so they must neither arm
            // a rewind nor capture a "pre-reply" scene. generateQuietPrompt
            // (Summarize / expressions / memory extensions) fires a real
            // 'quiet' GENERATION_STARTED between a reply landing and a
            // swipe, and used to overwrite the good pre-reply prev with
            // the post-reply window key — leaving the swipe with no
            // pre-swipe anchor (computeRewindText key-mismatch falls back
            // to the usually-empty pre-window cache, so the swipe anchors
            // to nothing). Real reply generations ('normal', 'swipe',
            // 'regenerate', 'continue') are unaffected.
            if (type === 'quiet' || type === 'impersonate') { applyScene(); return; }
            if (type === 'regenerate' || type === 'swipe' || type === 'continue') {
                generationRewind = { text: computeRewindText() };
            } else {
                const preKey = currentWindowKey();
                recordPrev(preKey, getSettings().enabled && hasSoloChat() ? resolveInjectionText(preKey) : '');
                generationRewind = null;
            }
            applyScene();
        });
    }
    for (const endKey of ['GENERATION_ENDED', 'GENERATION_STOPPED']) {
        if (event_types[endKey]) {
            eventSource.on(event_types[endKey], () => { generationRewind = null; });
        }
    }
    // History can change without a send/receive: an edit, a delete, or a
    // swipe to another regeneration. Force a clean re-derive for them
    // (guarded: older ST versions may lack some types).
    for (const [key, reason] of [
        ['MESSAGE_EDITED', 'message edited'],
        ['MESSAGE_DELETED', 'message deleted'],
        ['MESSAGE_SWIPED', 'message swiped'],
        ['MESSAGE_SWIPE_DELETED', 'swipe deleted'],
    ]) {
        if (event_types[key]) {
            eventSource.on(event_types[key], () => {
                lastKey = '';
                // v2.5: from this moment the stored scene is not
                // trusted for the changed view — injection for it
                // stops now, not whenever the re-derive happens to
                // finish, and the mark survives a reload mid-flight.
                markViewStale(currentWindowKey());
                // v2.6: a view change can BE the auto format write
                // (MESSAGE_EDITED) or land while one is pending —
                // wait for it to settle before deriving, when it
                // will run; the stale mark above already stopped
                // injection for this view in the meantime.
                scheduleUpdate(reason, { force: true, waitForAuto: true });
            });
        }
    }
    console.log('[SceneAnchor] initialized (v2.8.1, two-version anchor + new-turn trigger + shared waits for Auto Format and for generation to finish)');
}
