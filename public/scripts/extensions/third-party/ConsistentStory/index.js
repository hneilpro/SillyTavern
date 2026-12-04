// Consistent Story v1.1.0 — auto-generated continuity ledger for the
// current chat: who is where, who holds what, conditions, relationships,
// facts and open threads. See DESIGN.md for the full design and the
// research behind it. Short version:
//  - The ledger is a fixed-schema JSON object. The model only proposes
//    DELTA ops with verbatim evidence quotes; story-core.js validates
//    and applies them. No recursive prose summaries (they drift).
//  - One snapshot per (message, swipe): { parent, hash, delta, state }.
//    Generation always injects the last COMMITTED snapshot — the state
//    through the previous settled message — never state derived from
//    the message currently being generated. Swiping selects that
//    swipe's snapshot; continuing from a swipe builds on its snapshot.
//  - Snapshots live in chat_metadata (index of record) and are mirrored
//    into message.extra / swipe_info[swipeId].extra when present.
//  - Edits/deletes/swipes are caught by a content-hash scan: the first
//    divergent message truncates the chain and re-extraction runs
//    forward from there. Owner-edited snapshots are sticky.
import { getContext } from '../../../extensions.js';
import {
    eventSource, event_types, chat_metadata, setExtensionPrompt,
    extension_prompt_types, generateRaw, saveChatConditional,
} from '../../../../script.js';
import { callGenericPopup, POPUP_TYPE } from '../../../popup.js';
import {
    emptyState, applyDelta, renderState, hashText, snapshotKey,
    firstMismatchIndex, truncateFrom, SNAPSHOT_VERSION,
    sortedSnapshotKeys, baseSnapshotKey, stepSnapshotKey,
    canStepSnapshot, snapshotLabel, stripUnsupportedSamplers,
    parseDeltaResponse,
} from './story-core.js';

const MODULE = 'consistent_story';
const LOG = '[ConsistentStory]';
const INJECT_HOT = 'consistent_story_state';
const INJECT_COLD = 'consistent_story_archive';

const defaultSettings = {
    enabled: true,
    autoUpdate: true,      // extract after each settled message
    debounceMs: 1200,      // batching window for rapid-fire messages
    rebuildEvery: 25,      // messages between drift-check full re-reads (0 = off)
    hotDepth: 1,
    coldDepth: 4,
};

function settings() {
    const ctx = getContext();
    if (!ctx.extensionSettings[MODULE]) ctx.extensionSettings[MODULE] = { ...defaultSettings };
    return ctx.extensionSettings[MODULE];
}

function store() {
    if (!chat_metadata[MODULE]) {
        chat_metadata[MODULE] = { version: SNAPSHOT_VERSION, snapshots: {}, messagesSinceRebuild: 0 };
    }
    return chat_metadata[MODULE];
}

function persist() {
    saveChatConditional();
}

function chat() {
    return getContext().chat;
}

// The snapshot generation should inject right now: state through the
// last settled message on the selected path. For the tail message this
// is its own snapshot once committed (it is settled — the NEXT message
// is the one being generated); while the tail is a swipe being
// regenerated, MESSAGE_SWIPED switches injection to the parent.
function committedSnapshot() {
    const snaps = store().snapshots;
    const key = baseSnapshotKey(snaps, chat());
    return key ? snaps[key] : null;
}

function refreshInjection() {
    const snap = committedSnapshot();
    if (!snap || !settings().enabled) {
        setExtensionPrompt(INJECT_HOT, '', extension_prompt_types.IN_CHAT, settings().hotDepth, false);
        setExtensionPrompt(INJECT_COLD, '', extension_prompt_types.IN_CHAT, settings().coldDepth, false);
        updateStatusLine();
        return;
    }
    const { hot, cold } = renderState(snap.state);
    const header = '[Story state — authoritative continuity ledger. If the reply would contradict it, follow the ledger.]';
    setExtensionPrompt(INJECT_HOT, hot ? `${header}\n${hot}` : '', extension_prompt_types.IN_CHAT, settings().hotDepth, false);
    setExtensionPrompt(INJECT_COLD, cold ? `[Established facts]\n${cold}` : '', extension_prompt_types.IN_CHAT, settings().coldDepth, false);
    updateStatusLine();
}

// ---------- extraction ----------
// (No DELTA_SCHEMA constant: see the generateRaw call site for why the
// extension deliberately does not use generateRaw's jsonSchema path.)

function buildExtractionPrompt(baseState, speaker, text) {
    return [
        'You maintain a story continuity ledger. Given the CURRENT LEDGER and ONE new message, output ONLY the changes the message makes, as delta ops.',
        'Rules: every op needs "evidence": a verbatim quote copied exactly from the message. Only record durable facts: scene location/time, who is present, character locations, conditions/injuries, who holds which item, item state changes, relationship changes, hard facts, and plot threads opened or resolved. No style, no dialogue summaries, no guesses. If nothing durable changed, return {"ops": []}.',
        'Op shapes: set_scene {location?, time?, present?[]}; move {entity, to}; set_condition {entity, condition}; set_relationship {entity, with, text}; give_item {item, holder}; drop_item {item, location?}; set_item_status {item, status: intact|damaged|lost|gone}; add_fact {text}; resolve_fact {id or text}; add_thread {text}; resolve_thread {id or text}.',
        'Output format: ONLY a JSON object {"ops": [ ... ]}. Every op is a JSON object with "op" set to the op name and "evidence" set to its verbatim quote, plus the fields shown for that op.',
        `CURRENT LEDGER:\n${JSON.stringify(baseState)}`,
        `NEW MESSAGE (${speaker}):\n${text}`,
    ].join('\n\n');
}

const queue = [];
let processing = false;
let debounceTimer = null;
// True only while this extension's own generateRaw extraction call is
// in flight; gates the sampler strip in bindEvents so the owner's
// own generations are never touched.
let extractionInFlight = false;

function enqueue(mesId) {
    if (!settings().enabled || !settings().autoUpdate) return;
    if (!queue.includes(mesId)) queue.push(mesId);
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(processQueue, settings().debounceMs);
}

async function processQueue() {
    if (processing) return;
    processing = true;
    try {
        while (queue.length) {
            const mesId = queue.shift();
            await extractForMessage(mesId).catch(err => console.warn(LOG, 'extraction failed', mesId, err));
        }
    } finally {
        processing = false;
    }
}

function parentSnapshotFor(mesId) {
    const messages = chat();
    if (mesId <= 0) return null;
    const prev = messages[mesId - 1];
    if (!prev) return null;
    return store().snapshots[snapshotKey(mesId - 1, prev.swipe_id ?? 0)] ?? null;
}

async function extractForMessage(mesId, { force = false } = {}) {
    const messages = chat();
    const message = messages[mesId];
    if (!message || message.is_system) return;
    const swipeId = message.swipe_id ?? 0;
    const text = message.mes ?? '';
    if (!text.trim()) return;
    const key = snapshotKey(mesId, swipeId);
    const existing = store().snapshots[key];
    if (existing && existing.hash === hashText(text)) {
        if (existing.editedByUser) return; // sticky: never overwrite the owner's corrections
        if (!force && !existing.failed) return; // a FAILED snapshot retries instead of sticking forever
    }
    if (existing?.editedByUser) return;

    const parent = mesId === 0 ? null : parentSnapshotFor(mesId);
    if (mesId > 0 && !parent) {
        // Chain gap: extract the parent first (rebuild path).
        await extractForMessage(mesId - 1, { force });
    }
    const base = (mesId === 0 ? null : parentSnapshotFor(mesId))?.state ?? emptyState();
    const parentKey = mesId === 0 ? null : snapshotKey(mesId - 1, messages[mesId - 1].swipe_id ?? 0);

    let ops = null;
    extractionInFlight = true;
    try {
        for (let attempt = 0; attempt < 2 && ops === null; attempt++) {
            try {
                // No jsonSchema argument on purpose: generateRaw's
                // schema path (extractJsonFromData) only implements
                // chat-completion APIs — on the text-completion
                // backend it discards the model's output and returns
                // '{}' every time, which failed every extraction here
                // until 2026-12-03. The prompt carries the format,
                // parseDeltaResponse tolerates the shapes the model
                // actually returns, and applyDelta validates every op.
                const raw = await generateRaw({
                    prompt: buildExtractionPrompt(base, message.name || (message.is_user ? 'User' : 'Character'), text),
                    systemPrompt: 'You are a precise continuity tracker. Output only the requested JSON.',
                    responseLength: 600,
                });
                const parsed = parseDeltaResponse(raw);
                if (parsed) ops = parsed.ops;
                else console.warn(LOG, 'extraction response was not a JSON ops object:', String(raw).slice(0, 200));
            } catch (err) {
                console.warn(LOG, `extraction attempt ${attempt + 1} failed for message ${mesId}`, err);
            }
        }
    } finally {
        extractionInFlight = false;
    }
    if (ops === null) {
        store().snapshots[key] = { v: SNAPSHOT_VERSION, mesId, swipeId, hash: hashText(text), parent: parentKey, delta: null, state: base, failed: true, editedByUser: false };
        persist();
        updateStatusLine('extraction failed — keeping previous state');
        return;
    }
    const { state, applied, rejected } = applyDelta(base, ops, text, mesId);
    if (rejected.length) console.warn(LOG, `message ${mesId}: ${rejected.length} op(s) rejected`, rejected);
    const snapshot = {
        v: SNAPSHOT_VERSION, mesId, swipeId, hash: hashText(text), parent: parentKey,
        delta: { ops: applied }, state, failed: false, editedByUser: false,
    };
    store().snapshots[key] = snapshot;
    mirrorSnapshot(message, swipeId, snapshot);
    store().messagesSinceRebuild = (store().messagesSinceRebuild ?? 0) + 1;
    persist();
    refreshInjection();
}

function mirrorSnapshot(message, swipeId, snapshot) {
    try {
        message.extra = message.extra ?? {};
        if ((message.swipe_id ?? 0) === swipeId) message.extra[MODULE] = snapshot;
        const info = message.swipe_info?.[swipeId];
        if (info) {
            info.extra = info.extra ?? {};
            info.extra[MODULE] = snapshot;
        }
    } catch { /* mirror is best-effort; chat_metadata is the index of record */ }
}

// Overswipe trap: a brand-new swipe slot has no swipe_info and
// message.extra still holds the PREVIOUS swipe's snapshot. When the
// selected swipe has no snapshot of its own, drop the stale mirror so
// nothing reads the old swipe's state as the new swipe's.
function clearStaleMirror(message) {
    try {
        if (message.extra?.[MODULE]) delete message.extra[MODULE];
    } catch { /* ignore */ }
}

// ---------- invalidation ----------

function validateChainAndRepair() {
    const messages = chat();
    if (!messages?.length) { refreshInjection(); return; }
    const st = store();
    const mismatch = firstMismatchIndex(st.snapshots, messages);
    if (mismatch === -1) { refreshInjection(); return; }
    console.log(LOG, `chain diverges at message ${mismatch}; truncating and rebuilding forward`);
    st.snapshots = truncateFrom(st.snapshots, mismatch);
    persist();
    refreshInjection();
    for (let i = mismatch; i < messages.length; i++) enqueue(i);
}

// ---------- events ----------

function onMessageSettled(mesId) {
    validateChainAndRepair();
    enqueue(mesId);
}

function bindEvents() {
    // The local Ollama backend rejects the preset's typical_p sampler
    // ("typical_p is no longer supported"), which failed EVERY
    // extraction while the owner's own generations (a different API
    // path) kept working. generateRaw has no per-call override, so
    // strip the rejected keys from the outgoing params of this
    // extension's extraction calls only, via the settings-ready hook.
    if (event_types?.TEXT_COMPLETION_SETTINGS_READY) {
        eventSource.on(event_types.TEXT_COMPLETION_SETTINGS_READY, (params) => {
            if (extractionInFlight) stripUnsupportedSamplers(params);
        });
    }
    eventSource.on(event_types.MESSAGE_RECEIVED, (mesId) => onMessageSettled(mesId));
    eventSource.on(event_types.MESSAGE_SENT, (mesId) => onMessageSettled(mesId));
    eventSource.on(event_types.MESSAGE_EDITED, () => validateChainAndRepair());
    eventSource.on(event_types.MESSAGE_DELETED, () => validateChainAndRepair());
    eventSource.on(event_types.MESSAGE_SWIPE_DELETED, () => validateChainAndRepair());
    eventSource.on(event_types.CHAT_CHANGED, () => validateChainAndRepair());
    eventSource.on(event_types.MESSAGE_SWIPED, (mesId) => {
        const message = chat()[mesId];
        if (!message) return;
        const swipeId = message.swipe_id ?? 0;
        const snap = store().snapshots[snapshotKey(mesId, swipeId)];
        if (snap) {
            // Both directions: this swipe already has notes — they
            // become current again, no model call needed.
            mirrorSnapshot(message, swipeId, snap);
            refreshInjection();
        } else {
            clearStaleMirror(message);
            // New/never-extracted swipe: injection falls back to the
            // parent (one-behind) until this swipe's notes are built.
            refreshInjection();
            enqueue(mesId);
        }
    });
}

// ---------- UI (standard SillyTavern chrome only) ----------
// Settings: the standard extension settings block in the extensions
// drawer (left panel — AI Response Configuration), like every other
// extension. Notes viewer/editor: a large center Popup, the same
// chrome as Manage Extensions. No new panels are invented.

function updateStatusLine(note) {
    const el = document.getElementById('cs_status');
    if (!el) return;
    const snaps = store().snapshots;
    const count = Object.values(snaps).filter(s => !s.failed).length;
    const failed = Object.values(snaps).filter(s => s.failed).length;
    el.textContent = note ?? `${count} snapshot(s) tracked${failed ? `, ${failed} failed` : ''} in this chat.`;
}

async function openNotesEditor() {
    const messages = chat();
    const st = store();
    const wrap = document.createElement('div');
    wrap.classList.add('cs_editor');
    const intro = document.createElement('p');
    intro.classList.add('cs_intro');
    intro.textContent = 'One snapshot per message per swipe. Edits are sticky.';
    wrap.appendChild(intro);
    const keys = sortedSnapshotKeys(st.snapshots);
    const baseKey = baseSnapshotKey(st.snapshots, messages);
    // Picker row: Prev / dropdown / Next, so older snapshots are one
    // click away without opening the dropdown.
    const pickerRow = document.createElement('div');
    pickerRow.classList.add('cs_pickerrow');
    const prevBtn = document.createElement('button');
    prevBtn.classList.add('menu_button');
    prevBtn.textContent = '‹ Prev';
    const select = document.createElement('select');
    select.classList.add('text_pole');
    for (const key of keys) {
        const snap = st.snapshots[key];
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = snapshotLabel(snap, messages[snap.mesId]?.mes ?? '', { isBase: key === baseKey });
        select.appendChild(opt);
    }
    if (!keys.length) {
        const opt = document.createElement('option');
        opt.textContent = 'No snapshots yet in this chat';
        select.appendChild(opt);
    }
    const nextBtn = document.createElement('button');
    nextBtn.classList.add('menu_button');
    nextBtn.textContent = 'Next ›';
    pickerRow.append(prevBtn, select, nextBtn);
    wrap.appendChild(pickerRow);
    // Status line for the picked snapshot: names the base snapshot in
    // plain words, and explains a FAILED one instead of letting its
    // empty fallback ledger read as broken.
    const status = document.createElement('div');
    status.classList.add('cs_snap_status');
    wrap.appendChild(status);
    const area = document.createElement('textarea');
    area.classList.add('text_pole', 'wide100p');
    area.rows = 18;
    const loadSelected = () => {
        const snap = st.snapshots[select.value];
        area.value = snap ? JSON.stringify(snap.state, null, 2) : '';
        if (!keys.length) {
            status.textContent = 'No snapshots yet in this chat. A snapshot is created automatically after the first tracked message (with Enabled and Auto-update on above), or press "Update notes now" in the Consistent Story settings to build one for the latest message.';
        } else if (snap?.failed) {
            status.textContent = 'Extraction failed for this message, so the ledger below is the empty fallback — not a saved state. "Rebuild from this message" retries it.';
        } else if (select.value === baseKey) {
            status.textContent = 'This snapshot is used for the next reply.';
        } else {
            status.textContent = '';
        }
        status.style.display = status.textContent ? '' : 'none';
        prevBtn.disabled = !canStepSnapshot(keys, select.value, -1);
        nextBtn.disabled = !canStepSnapshot(keys, select.value, 1);
    };
    const step = (dir) => {
        const next = stepSnapshotKey(keys, select.value, dir);
        if (next && next !== select.value) { select.value = next; loadSelected(); }
    };
    prevBtn.addEventListener('click', () => step(-1));
    nextBtn.addEventListener('click', () => step(1));
    select.addEventListener('change', loadSelected);
    // Open on the current base snapshot — the one that will be
    // injected into the next generation — not the oldest.
    if (keys.length) select.value = baseKey ?? keys[keys.length - 1];
    loadSelected();
    wrap.appendChild(area);
    const row = document.createElement('div');
    row.classList.add('flex-container', 'gap10px', 'cs_actionrow');
    const saveBtn = document.createElement('button');
    saveBtn.classList.add('menu_button');
    saveBtn.textContent = 'Save edit (sticky)';
    saveBtn.addEventListener('click', () => {
        const snap = st.snapshots[select.value];
        if (!snap) return;
        try {
            snap.state = JSON.parse(area.value);
            snap.editedByUser = true;
            snap.stale = false;
            persist();
            refreshInjection();
            toastr.success('Snapshot saved. The tracker will build on your version.');
        } catch {
            toastr.error('That is not valid JSON — nothing was saved.');
        }
    });
    const rebuildBtn = document.createElement('button');
    rebuildBtn.classList.add('menu_button');
    rebuildBtn.textContent = 'Rebuild from this message';
    rebuildBtn.addEventListener('click', () => {
        const snap = st.snapshots[select.value];
        if (!snap) return;
        store().snapshots = truncateFrom(store().snapshots, snap.mesId);
        persist();
        for (let i = snap.mesId; i < chat().length; i++) enqueue(i);
        toastr.success(`Rebuilding from message ${snap.mesId}.`);
    });
    row.append(saveBtn, rebuildBtn);
    wrap.appendChild(row);
    // No `large`: that forces a 90%-of-screen popup and strands the
    // content at the top of a mostly empty shell. Wide only — the
    // popup sizes to the editor, and the textarea flexes to fill any
    // extra height (see style.css).
    await callGenericPopup(wrap, POPUP_TYPE.TEXT, '', { okButton: 'Close', wide: true });
}

function renderSettings() {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container || document.getElementById('cs_settings_block')) return;
    const s = settings();
    const block = document.createElement('div');
    block.id = 'cs_settings_block';
    block.classList.add('cs_settings');
    block.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Consistent Story</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="cs_body">
                    <label class="checkbox_label"><input type="checkbox" id="cs_enabled" ${s.enabled ? 'checked' : ''}><span>Enabled</span></label>
                    <label class="checkbox_label"><input type="checkbox" id="cs_auto" ${s.autoUpdate ? 'checked' : ''}><span>Auto-update notes after each message (uncheck to pause)</span></label>
                    <div id="cs_status" class="cs_status"></div>
                    <div class="cs_btnrow">
                        <button id="cs_open_editor" class="menu_button">View / edit notes</button>
                        <button id="cs_extract_last" class="menu_button">Update notes now</button>
                    </div>
                </div>
            </div>
        </div>`;
    container.appendChild(block);
    block.querySelector('#cs_enabled').addEventListener('change', (e) => { settings().enabled = e.target.checked; getContext().saveSettingsDebounced(); refreshInjection(); });
    block.querySelector('#cs_auto').addEventListener('change', (e) => { settings().autoUpdate = e.target.checked; getContext().saveSettingsDebounced(); });
    block.querySelector('#cs_open_editor').addEventListener('click', openNotesEditor);
    block.querySelector('#cs_extract_last').addEventListener('click', () => {
        const n = chat().length;
        if (n) { enqueue(n - 1); toastr.info('Updating notes for the latest message…'); }
    });
    updateStatusLine();
}

export function init() {
    renderSettings();
    bindEvents();
    validateChainAndRepair();
    console.log(LOG, 'active: per-swipe continuity ledger, one-behind injection');
}
