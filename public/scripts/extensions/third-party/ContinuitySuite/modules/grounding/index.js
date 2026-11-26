import { getContext } from '../../../../../extensions.js';
import { eventSource, event_types, swipe_right } from '../../../../../../script.js';
// ?v=1.0.11: cache-bust — ST loads extension JS with no cache-buster,
// so a stale cached copy of this core file could survive a deploy.
import { checkReply } from './grounding-core-v110.js?v=1.0.11';
// v1.1.2: hashText now comes from the shared helpers
// (public/scripts/extensions/ext-utils-v100.js) instead of a local copy.
import { hashText } from '../../../../ext-utils-v100.js';

// Grounding Checker v1.1: deterministic continuity check for character replies.
// v1.0 port of the offline-validated Python checker (9/10 on known samples).
// v1.1 adds Abby-test gap classes (wardrobe swap, thanks-for-undelivered,
// invented relationship, body-adjective clash, invented object) — see
// grounding-core-v110.js. Pure checks live in the core file (unit-tested);
// this file is only UI + SillyTavern wiring.
// v1.1.2 (2026-11-26, Track B): hashText moved to the shared helpers;
// flagInUi's delayed note now verifies the chat + flagged text still
// match before appending (mesid is per-chat, so a chat switch inside
// the 10s window used to land the note on the wrong reply); the
// auto-regen timer now requires the flagged message to still be the
// LAST message (it used to swipe any newer non-user reply); the
// dedupe set and regen-attempt map are capped; settings backfill for
// `mode` (an old save without it silently degraded to flag-only).
// v1.1.1 (2026-11-26, swipe isolation): the correction note and the
// poisoned-source mark are per-SWIPE, not per-message. The old code keyed
// the correction by message id (so flipping to a clean swipe left the
// discarded swipe's correction in the prompt), never cleared it on a
// swipe, and its 1s auto-regen timer never re-checked that the flagged
// swipe was still active — it could pile an unwanted swipe onto the
// user's manual one. All three are fixed here; the one-regen-per-message
// cap is unchanged.
// Flags: (1) proper-noun phrases absent from sources, (2) quoted spans
// presented as recalled text that appear nowhere in sources, (3) sentences
// with recall markers whose content is mostly unsupported by sources.
// Sources = character card (description/personality/scenario) + persona +
// every chat message before the checked reply. Example dialogues are NOT
// sources. Blind spot (by design): user-narration is not detected.

const EXT_ID = 'groundingChecker';
const PROMPT_KEY = 'grounding-checker-feedback';
const DEFAULTS = { enabled: true, mode: 'auto' };

// 1.0.3 fix: this state block was missing entirely (lost in an earlier
// edit — the standalone v1.1.0 has the same hole, so this module never
// ran anywhere). Without it init() threw ReferenceError on its first
// line and the suite reported "Failed to load".
let initialized = false;
const checkedKeys = new Set();
// v1.1.2: these two grow by one entry per checked message / flagged
// regen and are never pruned by ST — cap them so a long session (or a
// long chat) cannot grow them without bound. Insertion order is
// recency order (a re-added key moves to the newest end), so evicting
// the oldest entry is the right prune.
const DEDUPE_CAP = 500;
function capSetOrMap(store) {
    while (store.size > DEDUPE_CAP) store.delete(store.keys().next().value);
}
// The correction currently injected (one prompt slot): { chatId, mesId, swipeId }.
// It belongs to ONE swipe. A swipe away from that swipe must clear it,
// or the discarded swipe's correction would ride into the next generation.
let activeFeedback = null;
const regenAttempts = new Map();

function getSettings() {
    const ctx = getContext();
    if (!ctx.extensionSettings[EXT_ID] || typeof ctx.extensionSettings[EXT_ID] !== 'object') {
        ctx.extensionSettings[EXT_ID] = { ...DEFAULTS };
    }
    // v1.1.2: backfill for saves that predate a key — without this an
    // old save without `mode` read as neither 'auto' nor 'flag' and
    // silently degraded to flag-only (the auto branch tests
    // `settings.mode === 'auto'`).
    const s = ctx.extensionSettings[EXT_ID];
    if (typeof s.enabled !== 'boolean') s.enabled = true;
    if (s.mode !== 'auto' && s.mode !== 'flag') s.mode = DEFAULTS.mode;
    return s;
}

function buildCardText(ctx) {
    // Character + user names are sources too: a reply naming them is
    // not an invention. (An earlier build hardcoded other cards'
    // names in IGNORE_NAMES instead — removed in 1.0.3.)
    const parts = [];
    if (ctx.name2) parts.push(ctx.name2);
    if (ctx.name1) parts.push(ctx.name1);
    try {
        const fields = ctx.getCharacterCardFields();
        if (fields) return parts.concat([fields.description || '', fields.personality || '', fields.scenario || ''].filter(Boolean)).join('\n');
    } catch (e) {
        const data = ctx.characters?.[ctx.characterId]?.data;
        if (data) return parts.concat([data.description || '', data.personality || '', data.scenario || ''].filter(Boolean)).join('\n');
    }
    return parts.filter(Boolean).join('\n');
}

function buildAllowedText(ctx, mesId) {
    const parts = [buildCardText(ctx)];
    try {
        const fields = ctx.getCharacterCardFields();
        if (fields && fields.persona) parts.push(fields.persona);
    } catch (e) { /* persona is best-effort */ }
    for (let i = 0; i < mesId && i < ctx.chat.length; i++) {
        const m = ctx.chat[i];
        // Messages flagged are poisoned sources — but only the flagged
        // SWIPE is poisoned. A clean swipe of the same message is a
        // valid source; only the flagged swipe's inventions must not
        // become "established" just by sitting in the history. (Old
        // saves store `true` for the whole message; those keep the old
        // all-swipes behaviour.)
        const gf = m.extra && m.extra.groundingFlagged;
        if (gf === true) continue;
        if (gf && typeof gf === 'object' && gf[m.swipe_id ?? 0] !== undefined) continue;
        parts.push(m.mes || '');
    }
    return parts.filter(Boolean).join('\n');
}

function setFeedback(ctx, mesId, swipeId, flags) {
    const text = 'CONTINUITY CORRECTION: Your previous attempt at this reply invented details that are not in the character card or this chat:\n' +
        flags.map(f => `- ${f}`).join('\n') +
        '\nWrite the reply again without those inventions. Only use facts from the card and the chat. Do not mention this correction.';
    // position 1 = IN_CHAT, depth 0 = right after the last chat message
    ctx.setExtensionPrompt(PROMPT_KEY, text, 1, 0);
    activeFeedback = { chatId: ctx.chatId, mesId, swipeId };
}

function clearFeedback(ctx) {
    if (!activeFeedback) return;
    ctx.setExtensionPrompt(PROMPT_KEY, '', 1, 0);
    activeFeedback = null;
}

function flagInUi(mesId, flags, flaggedMes = '', chatIdAtFlag = '') {
    console.log('[GroundingChecker] flags:', flags);
    const shown = flags.slice(0, 6);
    const list = shown.map(f => `- ${f}`).join('\n') + (flags.length > 6 ? `\n- ...and ${flags.length - 6} more (full list in console)` : '');
    if (window.toastr) {
        // escapeHtml: true — the flag list quotes reply text, which is
        // model output; it must never be rendered as HTML.
        window.toastr.warning(list, 'Grounding Checker: possible invented details', { timeOut: 15000, extendedTimeOut: 8000, escapeHtml: true });
    }
    // SillyTavern re-renders the message after generation settles, wiping
    // appended nodes. Re-append on a schedule until the note sticks.
    // v1.1.2: the timers fire up to 10s later, and mesid is a per-chat
    // index — after a chat switch (or a delete) the same mesid can be a
    // different message in a different chat. Verify the chat and the
    // flagged text still match before appending, or the note lands on
    // the wrong reply.
    const appendNote = () => {
        try {
            const ctx = getContext();
            if (chatIdAtFlag && ctx.chatId !== chatIdAtFlag) return;
            const cur = Array.isArray(ctx.chat) ? ctx.chat[mesId] : null;
            if (flaggedMes && (!cur || cur.mes !== flaggedMes)) return;
        } catch (e) { return; }
        const el = document.querySelector(`#chat .mes[mesid="${mesId}"] .mes_text`);
        if (el && !el.querySelector('.grounding-note')) {
            const note = document.createElement('div');
            note.className = 'grounding-note';
            note.textContent = `Grounding Checker flagged this reply:\n${list}`;
            el.appendChild(note);
        }
    };
    appendNote();
    for (const delay of [1000, 3000, 6000, 10000]) setTimeout(appendNote, delay);
}

// (hashText now lives in the shared helpers — see the import above.)

async function onMessageReceived(mesId, type) {
    const settings = getSettings();
    if (!settings.enabled) return;
    if (type === 'impersonate' || type === 'quiet') return;

    const ctx = getContext();
    if (ctx.groupId) return; // solo chats only
    const msg = ctx.chat[mesId];
    if (!msg || msg.is_user || msg.is_system || !msg.mes || !msg.mes.trim()) return;

    const swipeId = msg.swipe_id ?? 0;
    const dedupeKey = `${ctx.chatId}|${mesId}|${swipeId}|${hashText(msg.mes)}`;
    if (checkedKeys.has(dedupeKey)) return;
    checkedKeys.add(dedupeKey);
    capSetOrMap(checkedKeys);

    const attemptKey = `${ctx.chatId}|${mesId}`;
    let flags = [];
    try {
        flags = checkReply(buildAllowedText(ctx, mesId), msg.mes, buildCardText(ctx));
    } catch (e) {
        console.error('[GroundingChecker] check failed', e);
        return;
    }

    if (!flags.length) {
        clearFeedback(ctx);
        return;
    }

    // Mark THIS SWIPE as a poisoned source for all future checks — not
    // the whole message. A clean swipe of the same message is a valid
    // source; only the flagged swipe's inventions must not become fact.
    try {
        const prevFlag = (msg.extra && msg.extra.groundingFlagged && typeof msg.extra.groundingFlagged === 'object')
            ? msg.extra.groundingFlagged : {};
        msg.extra = { ...(msg.extra || {}), groundingFlagged: { ...prevFlag, [swipeId]: hashText(msg.mes) } };
        if (typeof ctx.saveChat === 'function') ctx.saveChat();
    } catch (e) { /* non-fatal */ }

    const attempts = regenAttempts.get(attemptKey) ?? 0;
    if (settings.mode === 'auto' && attempts < 1) {
        regenAttempts.set(attemptKey, attempts + 1);
        capSetOrMap(regenAttempts);
        setFeedback(ctx, mesId, swipeId, flags);
        if (window.toastr) {
            window.toastr.info('Flagged reply (invented details). Regenerating once with a correction note.', 'Grounding Checker', { timeOut: 6000 });
        }
        console.log('[GroundingChecker] flagged, auto-regenerating once:', flags);
        // Defer so the current generation fully unwinds before swiping.
        // v1.1.1: re-check at fire time that the flagged swipe is still
        // the active one with the same text. The user may have swiped
        // (or edited) in this 1s window — the old code regenerated
        // anyway, piling an unwanted swipe onto the user's chosen one
        // with a correction note written for the discarded swipe.
        const flaggedSwipe = swipeId;
        const flaggedHash = hashText(msg.mes);
        setTimeout(() => {
            const c2 = getContext();
            const cur = Array.isArray(c2.chat) ? c2.chat[mesId] : null;
            if (!cur || (cur.swipe_id ?? 0) !== flaggedSwipe || hashText(cur.mes) !== flaggedHash) {
                clearFeedback(c2);
                return;
            }
            // v1.1.2: swipe_right regenerates the LAST message, so it
            // must be the flagged one. The old second clause
            // (`last` is any non-user message) let a newer character
            // reply — one that arrived inside this 1s window — get
            // swiped instead, with a correction written for the old
            // reply still injected. A newer reply within 1s is not
            // reachable in practice, but the guard must say what it
            // means: only the flagged message, still last, regenerates.
            const last = c2.chat[c2.chat.length - 1];
            if (last === cur) {
                swipe_right(null, { source: 'grounding-checker' }).catch(e => console.error('[GroundingChecker] swipe failed', e));
            }
        }, 1000);
    } else {
        flagInUi(mesId, flags, msg.mes, ctx.chatId);
        clearFeedback(ctx);
        console.log('[GroundingChecker] flagged (no further auto-regen):', flags);
    }
}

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
        <div class="flex-container alignItemsCenter">
            <label for="gc_mode" style="margin-right: 6px;">When a reply is flagged</label>
            <select id="gc_mode" class="text_pole widthNatural">
                <option value="auto" ${settings.mode === 'auto' ? 'selected' : ''}>Regenerate once with correction</option>
                <option value="flag" ${settings.mode === 'flag' ? 'selected' : ''}>Flag only</option>
            </select>
        </div>`;
        $(host).append(html);
        $('#gc_mode').on('change', function () {
            getSettings().mode = String($(this).val());
            getContext().saveSettingsDebounced();
        });
        return;
    }
    const html = `
    <div id="grounding_checker_settings" class="extension_settings_block">
        <div class="inline-drawer">
        <div class="inline-drawer-toggle inline-drawer-header">
            <b>Grounding Checker</b>
            <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
        </div>
        <div class="inline-drawer-content">
        <label class="checkbox_label" for="gc_enabled">
            <input type="checkbox" id="gc_enabled" ${settings.enabled ? 'checked' : ''}>
            <span>Enabled</span>
        </label>
        <div class="flex-container alignItemsCenter">
            <label for="gc_mode" style="margin-right: 6px;">When a reply is flagged</label>
            <select id="gc_mode" class="text_pole widthNatural">
                <option value="auto" ${settings.mode === 'auto' ? 'selected' : ''}>Regenerate once with correction</option>
                <option value="flag" ${settings.mode === 'flag' ? 'selected' : ''}>Flag only</option>
            </select>
        </div>
        <small>v1.1 — checks each character reply for invented names, quoted "memories", and unsupported recall, plus wardrobe swaps, thanks for things only offered, invented relationships, body descriptions that clash with the card, and invented objects. Checked against the character card and chat history. Flagged replies are excluded from future sources so their inventions can't be recycled as fact. Runs locally, no extra model calls. Does not detect user-narration.</small>
        </div>
        </div>
    </div>`;
    $('#extensions_settings').append(html);
    $('#gc_enabled').on('change', function () {
        setEnabled(!!$(this).prop('checked'));
    });
    $('#gc_mode').on('change', function () {
        getSettings().mode = String($(this).val());
        getContext().saveSettingsDebounced();
    });
}

export function isEnabled() { return !!getSettings().enabled; }

export function setEnabled(v) {
    getSettings().enabled = !!v;
    getContext().saveSettingsDebounced();
}

export async function init(host) {
    if (initialized) return;
    initialized = true;
    getSettings();
    buildSettingsUi(host);
    eventSource.on(event_types.MESSAGE_RECEIVED, onMessageReceived);
    // v1.1.1: a swipe changes which text is canon. A correction injected
    // for the discarded swipe must not ride into the next generation:
    // if the flagged swipe is no longer active, drop the correction.
    // The newly active swipe was already checked when it was generated.
    // Same for a swipe deletion.
    for (const key of ['MESSAGE_SWIPED', 'MESSAGE_SWIPE_DELETED']) {
        if (event_types[key]) {
            eventSource.on(event_types[key], () => {
                if (!activeFeedback) return;
                const ctx = getContext();
                const msg = Array.isArray(ctx.chat) ? ctx.chat[activeFeedback.mesId] : null;
                if (!msg || (msg.swipe_id ?? 0) !== activeFeedback.swipeId) clearFeedback(ctx);
            });
        }
    }
    console.log('[GroundingChecker] initialized (v1.1.2)');
}
