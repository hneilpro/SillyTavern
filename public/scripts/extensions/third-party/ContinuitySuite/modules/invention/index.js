// Invention Detector v1.0 — SillyTavern wiring. Pure checks live in
// invention-core-v10.js (unit-tested); this file is only UI + events.
//
// What it does: after each character reply, checks it against the
// character card + the chat for invented objects, people, deadlines
// and locations (the ghost-towel class: Abby's scene notes invented a
// "dropped towel on the floor" that appears in no message, and msg 1
// invented Emily's "back by noon" deadline). Flags are shown as a
// toast + a note on the message. It does NOT auto-regenerate: the
// Grounding Checker already owns the one-regen path, and two modules
// regenerating would double-swipe. Detection + scene-blocking is this
// module's job; regeneration stays Grounding's.
//
// Scene blocking: the Scene Anchor module sanitises every derived
// scene through this module's core (sanitizeSceneText) before saving
// it, when the "Block invented items from the scene" box below is on
// (default on). The scene module reads that setting directly from
// extensionSettings.inventionDetector — no cross-module import, so
// either module can fail without taking the other down.
//
// Trigger discipline (banked Scene Anchor rule, 2026-11-26): the
// detector checks a reply when it lands (MESSAGE_RECEIVED, keyed by
// chat + message + swipe + text hash), and a swiped-away reply's
// inventions never become sources — flagged swipes are excluded from
// the allowed text, exactly like Grounding's poisoned-source mark.
// The SCENE blocking rides on Scene Anchor's derivation, which runs
// only on a genuinely new turn, so a swiped-away reply's inventions
// cannot enter the scene through a swipe either.
//
// Sources = character card (description / personality / scenario) +
// persona + every chat message before the checked reply (active swipe
// only). Example dialogues are NOT sources. Blind spot (by design):
// user-narration is not detected — same as Grounding Checker.

import { getContext } from '../../../../../extensions.js';
import { eventSource, event_types } from '../../../../../../script.js';
// ?v=1.0.11: cache-bust — ST loads extension JS with no cache-buster,
// so a stale cached copy of this core file could survive a deploy.
import { checkInventions } from './invention-core-v10.js?v=1.0.11';
// Track B (2026-11-26): hashText is the one shared copy — the local
// djb2 duplicate is gone. Same function, same output.
import { hashText } from '../../../../ext-utils-v100.js';

const EXT_ID = 'inventionDetector';
const DEFAULTS = { enabled: true, blockFromScene: true };

let initialized = false;
const checkedKeys = new Set();
// Track B (2026-11-26): same unbounded-growth fix as Grounding
// Checker — one entry per checked reply would grow for the whole page
// session. Cap at 500, oldest first (insertion order = recency order).
const DEDUPE_CAP = 500;
function rememberKey(key) {
    if (checkedKeys.has(key)) return true;
    checkedKeys.add(key);
    while (checkedKeys.size > DEDUPE_CAP) checkedKeys.delete(checkedKeys.values().next().value);
    return false;
}
let lastCheck = 'No reply checked yet in this tab.';

function getSettings() {
    const ctx = getContext();
    if (!ctx.extensionSettings[EXT_ID] || typeof ctx.extensionSettings[EXT_ID] !== 'object') {
        ctx.extensionSettings[EXT_ID] = { ...DEFAULTS };
    }
    return ctx.extensionSettings[EXT_ID];
}

function buildCardText(ctx) {
    // Character + user names are sources too: a reply naming them is
    // not an invention.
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

function markFlagged(ctx, msg, swipeId) {
    // Mark THIS SWIPE as a poisoned source for all future checks — not
    // the whole message. A clean swipe of the same message is a valid
    // source; only the flagged swipe's inventions must not become fact.
    try {
        const prevFlag = (msg.extra && msg.extra.inventionFlagged && typeof msg.extra.inventionFlagged === 'object')
            ? msg.extra.inventionFlagged : {};
        msg.extra = { ...(msg.extra || {}), inventionFlagged: { ...prevFlag, [swipeId]: hashText(msg.mes) } };
        if (typeof ctx.saveChat === 'function') ctx.saveChat();
    } catch (e) { /* non-fatal */ }
}

function buildAllowedText(ctx, mesId) {
    const parts = [buildCardText(ctx)];
    try {
        const fields = ctx.getCharacterCardFields();
        if (fields && fields.persona) parts.push(fields.persona);
    } catch (e) { /* persona is best-effort */ }
    for (let i = 0; i < mesId && i < ctx.chat.length; i++) {
        const m = ctx.chat[i];
        // A flagged swipe is a poisoned source — but only THAT swipe.
        // A clean swipe of the same message is a valid source; only
        // the flagged swipe's inventions must not become fact. (Old
        // boolean saves keep the old all-swipes behaviour.)
        const poisoned = (mark) => {
            if (mark === true) return true;
            if (mark && typeof mark === 'object' && mark[m.swipe_id ?? 0] !== undefined) return true;
            return false;
        };
        if (m.extra && (poisoned(m.extra.groundingFlagged) || poisoned(m.extra.inventionFlagged))) continue;
        parts.push(m.mes || '');
    }
    return parts.filter(Boolean).join('\n');
}

function flagInUi(mesId, swipeId, textHash, flags) {
    console.log('[InventionDetector] flags:', flags);
    lastCheck = `Flagged ${new Date().toLocaleTimeString()}: ${flags.length} invented detail(s) — ${flags[0]}`;
    const shown = flags.slice(0, 6);
    const list = shown.map(f => `- ${f}`).join('\n') + (flags.length > 6 ? `\n- ...and ${flags.length - 6} more (full list in console)` : '');
    if (window.toastr) {
        // escapeHtml: true — the flag list quotes reply text, which is
        // model output; it must never be rendered as HTML.
        window.toastr.warning(list, 'Invention Detector: possible invented details', { timeOut: 15000, extendedTimeOut: 8000, escapeHtml: true });
    }
    // SillyTavern re-renders the message after generation settles,
    // wiping appended nodes. Re-append on a schedule until the note
    // sticks — but ONLY while this exact swipe is still the active
    // one with the same text: a swipe away from the flagged swipe
    // must not carry its note onto the clean one.
    const appendNote = () => {
        const ctx = getContext();
        const msg = Array.isArray(ctx.chat) ? ctx.chat[mesId] : null;
        if (!msg || (msg.swipe_id ?? 0) !== swipeId || hashText(msg.mes) !== textHash) return;
        const el = document.querySelector(`#chat .mes[mesid="${mesId}"] .mes_text`);
        if (el && !el.querySelector('.invention-note')) {
            const note = document.createElement('div');
            note.className = 'invention-note';
            note.textContent = `Invention Detector flagged this reply:\n${list}`;
            el.appendChild(note);
        }
    };
    appendNote();
    for (const delay of [1000, 3000, 6000, 10000]) setTimeout(appendNote, delay);
}

function clearStaleNotes() {
    // A swipe changed which text is canon: drop notes whose message no
    // longer shows the flagged swipe (the appendNote re-check above
    // already stops re-adding them; this removes ones already in the DOM).
    for (const el of document.querySelectorAll('#chat .mes .invention-note')) {
        const mes = el.closest('.mes');
        if (!mes) continue;
        const mesId = Number(mes.getAttribute('mesid'));
        const ctx = getContext();
        const msg = Array.isArray(ctx.chat) ? ctx.chat[mesId] : null;
        if (!msg) { el.remove(); continue; }
        const flagged = msg.extra && msg.extra.inventionFlagged;
        if (!flagged) { el.remove(); continue; }
        if (flagged === true) continue;
        if (typeof flagged === 'object' && flagged[msg.swipe_id ?? 0] === undefined) el.remove();
    }
}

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
    if (rememberKey(dedupeKey)) return;

    let flags = [];
    try {
        flags = checkInventions(buildAllowedText(ctx, mesId), msg.mes);
    } catch (e) {
        console.error('[InventionDetector] check failed', e);
        return;
    }

    if (!flags.length) {
        lastCheck = `Clean ${new Date().toLocaleTimeString()}: no inventions in the latest reply.`;
        refreshStatus();
        return;
    }

    markFlagged(ctx, msg, swipeId);

    flagInUi(mesId, swipeId, hashText(msg.mes), flags);
    refreshStatus();
    console.log('[InventionDetector] flagged (no auto-regen — Grounding Checker owns that):', flags);
}

function checkLatestNow() {
    // Track B (2026-11-26): this used to run with the module off, and
    // a manual flag never marked the reply — so a later check could
    // treat the flagged reply as a valid source and launder its
    // inventions. Now it matches the automatic path: honour enabled,
    // mark the flagged swipe, and share the dedupe set.
    if (!getSettings().enabled) {
        lastCheck = 'Invention Detector is off.';
        refreshStatus();
        return;
    }
    const ctx = getContext();
    if (!Array.isArray(ctx.chat) || !ctx.chat.length) {
        lastCheck = 'No chat open to check.';
        refreshStatus();
        return;
    }
    // The latest character message (active swipe).
    for (let i = ctx.chat.length - 1; i >= 0; i--) {
        const m = ctx.chat[i];
        if (m && !m.is_user && !m.is_system && m.mes) {
            let flags = [];
            try {
                flags = checkInventions(buildAllowedText(ctx, i), m.mes);
            } catch (e) {
                lastCheck = `Check failed: ${e.message}`;
                refreshStatus();
                return;
            }
            rememberKey(`${ctx.chatId}|${i}|${m.swipe_id ?? 0}|${hashText(m.mes)}`);
            if (!flags.length) {
                lastCheck = `Clean ${new Date().toLocaleTimeString()}: no inventions in the latest reply.`;
            } else {
                markFlagged(ctx, m, m.swipe_id ?? 0);
                flagInUi(i, m.swipe_id ?? 0, hashText(m.mes), flags);
            }
            refreshStatus();
            return;
        }
    }
    lastCheck = 'No character reply in this chat to check.';
    refreshStatus();
}

function refreshStatus() {
    const el = document.querySelector('#iv_status');
    if (el) el.textContent = lastCheck;
}

// 1.0.5 pattern (suite-owned drawer row): when `host` is given, render
// only the controls into it — no separate drawer block, no enabled
// checkbox (the suite row toggle drives setEnabled), no explanation
// paragraphs (those live in the suite's help pop-up). Without `host`,
// keep the old standalone rendering as a fallback.
function buildSettingsUi(host) {
    const settings = getSettings();
    if (host) {
        const html = `
        <label class="checkbox_label" for="iv_block">
            <input type="checkbox" id="iv_block" ${settings.blockFromScene ? 'checked' : ''}>
            <span>Block invented items from the scene</span>
        </label>
        <div class="flex-container alignItemsCenter flexGap5">
            <button id="iv_check_now" class="menu_button" type="button">Check the latest reply now</button>
        </div>
        <small id="iv_status">${lastCheck}</small>`;
        $(host).append(html);
        $('#iv_block').on('change', function () {
            getSettings().blockFromScene = !!$(this).prop('checked');
            getContext().saveSettingsDebounced();
        });
        $('#iv_check_now').on('click', () => checkLatestNow());
        return;
    }
    const html = `
    <div id="invention_detector_settings" class="extension_settings_block">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Invention Detector</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <label class="checkbox_label" for="iv_enabled">
                    <input type="checkbox" id="iv_enabled" ${settings.enabled ? 'checked' : ''}>
                    <span>Enabled</span>
                </label>
                <label class="checkbox_label" for="iv_block">
                    <input type="checkbox" id="iv_block" ${settings.blockFromScene ? 'checked' : ''}>
                    <span>Block invented items from the scene</span>
                </label>
                <div class="flex-container alignItemsCenter flexGap5">
                    <button id="iv_check_now" class="menu_button" type="button">Check the latest reply now</button>
                </div>
                <small id="iv_status">${lastCheck}</small>
                <small>v1.0 — checks each character reply against the card and the chat for invented objects, people, deadlines and locations, and blocks invented items from entering the Scene Anchor. Runs locally, no extra model calls. Does not detect user-narration.</small>
            </div>
        </div>
    </div>`;
    $('#extensions_settings').append(html);
    $('#iv_enabled').on('change', function () {
        setEnabled(!!$(this).prop('checked'));
    });
    $('#iv_block').on('change', function () {
        getSettings().blockFromScene = !!$(this).prop('checked');
        getContext().saveSettingsDebounced();
    });
    $('#iv_check_now').on('click', () => checkLatestNow());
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
    // A swipe changes which text is canon: a note left on the discarded
    // swipe must not survive onto the clean one. The newly active swipe
    // was already checked when it was generated.
    for (const key of ['MESSAGE_SWIPED', 'MESSAGE_SWIPE_DELETED']) {
        if (event_types[key]) {
            eventSource.on(event_types[key], () => clearStaleNotes());
        }
    }
    console.log('[InventionDetector] initialized (v1.0)');
}
