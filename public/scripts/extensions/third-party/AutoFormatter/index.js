import { getContext } from '../../../extensions.js';
import { generateRaw, eventSource, event_types } from '../../../../script.js';
import { callGenericPopup, POPUP_TYPE } from '../../../popup.js';
import { MODES, getMode, normalizeSettings, defaultModeForSource, formatterSystemPrompt, buildPrompt, prepareInput, parseOutput, wordCount, rewriteGuard, MODE_PROSE, unwrapActionAsterisks, findLastCharacterMessageIndex, quickApplyGuard, autoQuickFormatEnabled, autoFormatKey, autoFormatWillRun, shouldInterceptAutoFormat, INTERCEPT_TIMEOUT_MS, createHeldState, recordGuardTrip, clearHeldOutput, heldOutputVisible, heldOutputMatches } from './formatter-core-v174.js';
// v1.7.6: esc / toast / setStatus now come from the shared helpers
// (public/scripts/extensions/ext-utils-v100.js) instead of local
// copies — same behaviour, one copy for all three extensions.
import { esc, createToast, makeSetStatus } from '../../ext-utils-v100.js';

// Auto Formatter (the user's request): a MANUAL formatting tool, plus —
// since v1.3 — ONE deliberate exception: Quick Format.
// v1.7.6 (2026-11-26, Track B): esc / toast / setStatus and the
// autoFormatWillRun decision moved to the shared helpers
// (ext-utils-v100.js); no behaviour change. See DESIGN.md.
// v1.7.7 (2026-11-26, Track C): applyEnabledState restores the
// bottom bar with display 'flex', not '' — '' stripped the markup's
// display:flex, so the bar rendered as block and the guard badge
// wrapped to its own line instead of sitting next to the checkbox.
// Manual tool: a centered popup (same pattern as Gemini Chat): paste
// any text in — or grab it from the chat / the send box — pick a mode,
// run one generateRaw pass with the chat's current model, and copy the
// output back wherever you want it. That path never auto-inserts.
// Quick Format: a "Quick Format" button at the bottom of the chat (and
// in the panel) grabs ONLY the last character reply, formats it in
// Prose Style (dialogue in quotes, narration plain, thoughts in
// *'...'* — v1.4, the user's call: Dialogue / Action asterisked every
// narration paragraph in a prose chat), and writes
// it back into that message in place + saves the chat — no copy/paste.
// Safety: a >15% word-count swing, an unparseable pass, or the reply
// changing mid-run aborts the in-place write (original untouched) and
// hands the output to the manual panel for review; the last applied
// Quick Format can be undone from the panel. Design: DESIGN.md.
// Auto Quick Format (v1.5, the user's ask): a checkbox — in the settings
// drawer, in the panel, and next to the bottom Quick Format button,
// all synced — is CHECKED BY DEFAULT. While it is on, every NEW
// character reply (MESSAGE_RECEIVED) runs Quick Format on itself
// automatically, shortly after it lands. Same pass, same guard:
// a guard trip or a mid-run change does NOT pop the panel open in
// auto mode (the output waits in the panel for review instead) and
// never touches the chat. One arrival is formatted at most once
// (autoFormatKey dedupe), and the in-place write fires
// MESSAGE_EDITED, not MESSAGE_RECEIVED, so an auto run can never
// trigger itself. Untick the box anywhere to go back to manual-only.
// Intercept (v1.7, the user's pick): the auto run no longer waits until
// after the reply posts. SillyTavern's MESSAGE_RECEIVED emit is
// awaited by core BEFORE the message is rendered (non-streaming)
// and before the chat is saved (both modes), so the format pass now
// runs inside that handler, on the message the event names, and
// mutates it directly — the reply is posted and saved already
// formatted: one render, one save, no edit event, and Scene Anchor
// / Harsh Critic sequence after it by listener order (their v1.6
// wait remains as a safety net). Streaming-safe by construction:
// the event only fires with the complete message in both modes.
// A 45s hard cap keeps the turn from ever being trapped: on
// timeout the original posts and the pre-v1.7 post-hoc path runs
// as a backstop for that one reply.
// Coordination (v1.6, the user's ask): Scene Anchor and Harsh Critic used
// to fire on the SAME new-reply event and do their model pass on the
// UNformatted text, then Auto Format's in-place edit fired
// MESSAGE_EDITED and made both of them run AGAIN on the formatted
// text — 2-3x the model calls per reply, and a window where the
// anchor/critique described text that was about to be replaced. Now
// AutoFormatter publishes a small coordination API on
// window.AutoFormatter: isAutoEnabled() reads the same shared
// settings the consumers read, and whenSettled() returns the promise
// of the currently scheduled/running auto run (an already-resolved
// promise when idle). The promise is created at SCHEDULE time, so it
// covers the debounce + the model call + the in-place write, and it
// always resolves — applied, guard-tripped, failed, skipped, or
// cancelled by unticking the box — so a waiting consumer can never
// deadlock. Consumers wait ONLY when Auto Quick Format is enabled;
// with it off (or AutoFormatter absent) they behave exactly as
// before. A 'autoformatter:settled' window event mirrors the promise
// for any future listener. Perf, same version: an auto run whose
// output is byte-identical to the reply (already well formatted)
// skips the in-place write entirely — no chat save, no MESSAGE_EDITED
// cascade — and manual Quick Format is unchanged.

const EXT_ID = 'autoFormatter';
let initialized = false;
let running = false;
let quickRunning = false;
let lastQuick = null; // { chatId, mesId, swipeId, original, formatted } — in-memory undo for the last Quick Format
let heldState = createHeldState(); // v1.7.5: one guard-tripped output waiting for review (or null) — badge state, in memory only
let lastAutoKey = null; // autoFormatKey of the last reply auto mode attempted (applied or not) — one attempt per arrival
let backstopForKey = null; // v1.7: key whose intercept timed out — the post-hoc backstop may re-attempt exactly this key once
let autoTimer = null; // pending auto-run debounce timer (backstop only since v1.7)
// backstop fix: how long the backstop waits for the abandoned
// intercept run to release quickRunning before it re-attempts. The
// abandoned run still holds quickRunning while its generateRaw is
// in flight, so a backstop fired at once would return immediately
// (quickRunning gate) yet settle as ran:true. Waiting, capped, is
// what makes the backstop a real second attempt instead of a no-op.
const BACKSTOP_WAIT_MS = 120000;
const BACKSTOP_POLL_MS = 250;
let pendingAuto = null; // v1.6: { promise, resolve } spanning schedule → settle, for window.AutoFormatter.whenSettled()
let currentSource = 'external'; // external | draft | character | user
const recentRuns = []; // in-panel only, newest last, cap 3

const SOURCE_LABELS = {
    external: 'Pasted text',
    draft: 'Your draft (send box)',
    character: 'Last character reply',
    user: 'Your last reply',
};

function getSettings() {
    const ctx = getContext();
    if (!ctx.extensionSettings[EXT_ID] || typeof ctx.extensionSettings[EXT_ID] !== 'object') {
        ctx.extensionSettings[EXT_ID] = normalizeSettings({});
    }
    const s = ctx.extensionSettings[EXT_ID];
    if (typeof s.enabled !== 'boolean') s.enabled = true;
    if (typeof s.autoQuickFormat !== 'boolean') s.autoQuickFormat = autoQuickFormatEnabled(s);
    return s;
}

// Auto Quick Format toggle: checked by default (v1.5). One setting,
// three checkboxes (settings drawer / panel / bottom bar) kept in sync.
function isAutoQuickFormatOn() { return isEnabled() && autoQuickFormatEnabled(getSettings()); }

function syncAutoCheckboxes() {
    const on = autoQuickFormatEnabled(getSettings());
    document.querySelectorAll('.af_auto_quick').forEach(el => { el.checked = on; el.disabled = !isEnabled(); });
}

function setAutoQuickFormat(on) {
    getSettings().autoQuickFormat = !!on;
    saveSettings();
    syncAutoCheckboxes();
    if (!on) cancelPendingAuto('auto quick format turned off');
    setStatus(on
        ? 'Auto Quick Format ON — each new character reply will be Quick Formatted when it arrives.'
        : 'Auto Quick Format OFF — Quick Format is manual only.');
    console.log('[AutoFormatter] auto quick format ' + (on ? 'enabled' : 'disabled'));
}

// ---------- Coordination API (v1.6) ----------
// pendingAuto is created when an auto run is SCHEDULED (not when the
// model call starts), so a consumer that wakes up during the debounce
// still sees the run as pending. settlePendingAuto always resolves
// it — a waiter must never hang on a run that was guard-tripped,
// failed, or skipped — and mirrors the settle as a window event.
function ensurePendingAuto() {
    if (!pendingAuto) {
        let resolve;
        const promise = new Promise(r => { resolve = r; });
        pendingAuto = { promise, resolve };
    }
    return pendingAuto;
}

function settlePendingAuto(detail) {
    if (pendingAuto) {
        const p = pendingAuto;
        pendingAuto = null;
        p.resolve(detail || { settled: true });
    }
    try { window.dispatchEvent(new CustomEvent('autoformatter:settled', { detail: detail || { settled: true } })); } catch (e) { /* event mirror is best-effort */ }
}

function cancelPendingAuto(why) {
    if (autoTimer) { clearTimeout(autoTimer); autoTimer = null; }
    if (pendingAuto) settlePendingAuto({ settled: true, ran: false, reason: why || 'cancelled' });
}

function publishCoordinationApi() {
    window.AutoFormatter = {
        version: '1.7.7',
        // Same decision the consumers make from the shared settings.
        isAutoEnabled: () => { try { return autoFormatWillRun(getSettings()); } catch (e) { return false; } },
        // The current auto run's promise, or an already-resolved one
        // when nothing is scheduled/running (waiters proceed at once).
        whenSettled: () => pendingAuto ? pendingAuto.promise : Promise.resolve({ settled: true, idle: true }),
    };
}

function saveSettings() {
    getContext().saveSettingsDebounced();
}

function isEnabled() { return getSettings().enabled !== false; }

function applyEnabledState() {
    const on = isEnabled();
    const wand = document.querySelector('#af_wand_container');
    if (wand) wand.style.display = on ? '' : 'none';
    const btn = document.querySelector('#af_open_panel');
    if (btn) btn.disabled = !on;
    const bar = document.querySelector('#af_quick_bar');
    // v1.7.7: restore 'flex', not '' — '' deletes the display
    // declaration from the bar's inline style, and the markup's
    // display:flex is what makes the bar a flex row. With '' the bar
    // fell back to block: Quick Format, checkbox and badge each took
    // their own full-width line, so the guard badge never sat next
    // to the "Auto-format new replies" checkbox as specified.
    if (bar) bar.style.display = on ? 'flex' : 'none';
    for (const sel of ['#af_quick_format_main', '#af_quick_format_panel']) {
        const q = document.querySelector(sel);
        if (q) q.disabled = !on || quickRunning;
    }
    syncAutoCheckboxes();
    updateUndoButton();
    if (!on) closePanel();
}

function updateUndoButton() {
    const btn = document.querySelector('#af_undo_quick');
    if (btn) btn.disabled = !lastQuick || quickRunning;
}

// ---------- Guard-trip review badge (v1.7.5, the user's call) ----------
// When Quick Format's guard trips, the chat is untouched and the
// formatted output waits in the panel — but the only signal was a
// disappearing toast, so a trip looked like "nothing happened".
// The badge sits right next to the bottom "Auto-format new replies"
// checkbox and appears ONLY while held output is waiting for review
// in the current chat. Clicking it opens the panel on the held
// output — review first, always; it never applies anything by
// itself. It clears on Apply, on Discard, or when a later successful
// Quick Format to the same message supersedes it. Merely opening
// the panel to look does NOT clear it — the badge stays until a
// decision is made, so closing the panel undecided keeps the signal.
function updateGuardBadge() {
    const badge = document.querySelector('#af_guard_badge');
    const applyBtn = document.querySelector('#af_apply_held');
    const discardBtn = document.querySelector('#af_discard_held');
    let show = false;
    try {
        const chatId = getContext().chatId;
        show = !!chatId && heldOutputVisible(heldState, chatId);
    } catch (e) { show = false; }
    if (badge) {
        badge.hidden = !show;
        if (show) badge.title = `Quick Format stopped: ${heldState.held.reason || 'the output looked like a rewrite'} — click to review the held output in the panel.`;
    }
    if (applyBtn) applyBtn.hidden = !show;
    if (discardBtn) discardBtn.hidden = !show;
}

function onReviewHeldOutput() {
    const held = heldState.held;
    if (!held) { updateGuardBadge(); return; }
    try {
        if (getContext().chatId !== held.chatId) {
            toast('warning', 'That held format was for a different chat — cleared.');
            clearHeldOutput(heldState);
            updateGuardBadge();
            return;
        }
    } catch (e) { /* getContext failing means no chat to review in; keep the badge */ return; }
    openPanel();
    setStatus('Held format waiting for review — original in Input, formatted output in Output. Apply it, edit it first, or Discard it. The chat was NOT changed.');
    const out = outputEl();
    if (out) out.focus();
}

// Apply the held output to its message — from the panel, after
// review. The Output box is editable, so the user can tweak before
// applying; the edited text is re-guarded, so an edit that turns
// it into a rewrite is refused and the held output stays waiting.
// The target is re-validated (same chat/message/swipe, text still
// the original the guard saw) so a stale held output can never land
// on the wrong reply.
async function onApplyHeldOutput() {
    const held = heldState.held;
    if (!held || quickRunning) return;
    const ctx = getContext();
    const target = Array.isArray(ctx.chat) ? ctx.chat[held.mesId] : null;
    if (ctx.chatId !== held.chatId || !target || messageText(target) !== held.original || target.swipe_id !== held.swipeId) {
        toast('warning', 'That reply has changed since the format was held — the held output is stale and was cleared. The chat was NOT changed.');
        clearHeldOutput(heldState);
        updateGuardBadge();
        return;
    }
    const text = (outputEl()?.value || '').trim() || held.formatted;
    if (!text) { toast('warning', 'Nothing to apply — the Output box is empty.'); return; }
    const guard = quickApplyGuard(held.original, text);
    if (guard.exceeded) {
        toast('warning', 'Still looks like a rewrite — not applied. Edit the Output and try again, or Discard it.');
        setStatus(`Apply refused: ${guard.warning}`);
        return;
    }
    setQuickBusy(true);
    try {
        await writeMessageInPlace(ctx, held.mesId, target, text);
        lastQuick = { chatId: held.chatId, mesId: held.mesId, swipeId: held.swipeId, original: held.original, formatted: text };
        recentRuns.push({ mode: MODE_PROSE, source: 'character', input: held.original, output: text, inWords: guard.inWords, outWords: guard.outWords, at: Date.now() });
        while (recentRuns.length > 3) recentRuns.shift();
        renderHistory();
        clearHeldOutput(heldState);
        updateGuardBadge();
        updateUndoButton();
        setStatus(`Held format applied to the reply — ${guard.inWords} → ${guard.outWords} words, saved. Undo is in the panel.`);
        toast('success', 'Held format applied.');
    } catch (e) {
        console.error('[AutoFormatter] apply held format failed', e);
        toast('error', 'Apply failed — the chat was NOT changed.');
    } finally {
        setQuickBusy(false);
    }
}

function onDiscardHeldOutput() {
    if (!heldState.held) return;
    clearHeldOutput(heldState);
    if (inputEl()) inputEl().value = '';
    if (outputEl()) outputEl().value = '';
    updateCounts();
    updateGuardBadge();
    setStatus('Held format discarded — the chat was never changed.');
}

function setQuickBusy(busy) {
    quickRunning = busy;
    for (const sel of ['#af_quick_format_main', '#af_quick_format_panel']) {
        const q = document.querySelector(sel);
        if (q) {
            q.disabled = busy || !isEnabled();
            q.textContent = busy ? 'Formatting…' : 'Quick Format';
        }
    }
    updateUndoButton();
}

const setStatus = makeSetStatus('#af_status', '#af_panel_status');
const toast = createToast('Auto Formatter');

function inputEl() { return document.querySelector('#af_input'); }
function outputEl() { return document.querySelector('#af_output'); }

function updateCounts() {
    const counts = document.querySelector('#af_counts');
    if (!counts) return;
    const inWords = wordCount(inputEl()?.value || '');
    const outWords = wordCount(outputEl()?.value || '');
    const src = document.querySelector('#af_source');
    if (src) src.textContent = `Source: ${SOURCE_LABELS[currentSource] || SOURCE_LABELS.external}`;
    counts.textContent = outWords
        ? `Input: ${inWords} words · Output: ${outWords} words`
        : `Input: ${inWords} words`;
    counts.classList.remove('af_warn');
}

// Response length for generateRaw: formatting keeps roughly the input
// size, so budget a bit above it (chars/2 is a generous token estimate)
// with a sane floor and cap.
function responseLengthFor(text) {
    return Math.max(400, Math.min(8192, Math.ceil(String(text || '').length / 2) + 100));
}

function setMode(mode, { save = true } = {}) {
    const valid = getMode(mode).id;
    if (save) { getSettings().mode = valid; saveSettings(); }
    const sel = document.querySelector('#af_mode');
    if (sel) sel.value = valid;
    const desc = document.querySelector('#af_mode_desc');
    if (desc) desc.textContent = getMode(valid).description;
}

function renderHistory() {
    const el = document.querySelector('#af_history');
    if (!el) return;
    if (!recentRuns.length) { el.innerHTML = ''; return; }
    el.innerHTML = '<small><b>Recent runs</b> (this panel only — click to restore output)</small>' +
        recentRuns.map((r, i) =>
            `<button class="menu_button af_history_item" type="button" data-af-run="${i}"><i class="fa-solid fa-rotate-left"></i><span>${esc(getMode(r.mode).label)} · ${r.inWords} → ${r.outWords} words</span></button>`
        ).join('');
    el.querySelectorAll('[data-af-run]').forEach(btn => {
        btn.addEventListener('click', () => {
            const run = recentRuns[Number(btn.getAttribute('data-af-run'))];
            if (!run || !outputEl()) return;
            outputEl().value = run.output;
            updateCounts();
            setStatus('Restored a recent run output.');
        });
    });
}

function openPanel() {
    if (!isEnabled()) return;
    const overlay = document.querySelector('#autoFormatterOverlay');
    if (!overlay) return;
    overlay.style.display = 'flex';
    setMode(getSettings().mode, { save: false });
    updateCounts();
    const ta = inputEl();
    if (ta) ta.focus();
}

function closePanel() {
    const overlay = document.querySelector('#autoFormatterOverlay');
    if (overlay) overlay.style.display = 'none';
}

async function copyToClipboard(text) {
    try {
        await navigator.clipboard.writeText(text);
        return true;
    } catch (e) {
        try {
            const ta = outputEl();
            if (ta) {
                ta.focus();
                ta.select();
                const ok = document.execCommand('copy');
                return ok;
            }
            return false;
        } catch (e2) {
            return false;
        }
    }
}

async function onCopyOutput() {
    const text = outputEl()?.value || '';
    if (!text.trim()) { toast('warning', 'Nothing to copy yet — format something first.'); return; }
    const ok = await copyToClipboard(text);
    setStatus(ok ? 'Output copied — paste it wherever you want it.' : 'Copy was blocked by the browser — the output is selected, copy it manually.');
    if (ok) toast('success', 'Formatted text copied.');
}

async function onFormat() {
    if (running) return;
    const rawInput = inputEl()?.value || '';
    if (!rawInput.trim()) {
        setStatus('Nothing to format — paste or grab some text first.');
        toast('warning', 'Paste or grab some text first.');
        return;
    }
    const mode = getMode(document.querySelector('#af_mode')?.value || getSettings().mode).id;
    const custom = document.querySelector('#af_custom')?.value || '';
    const prepared = prepareInput(rawInput, mode);
    running = true;
    const btn = document.querySelector('#af_format');
    if (btn) btn.disabled = true;
    setStatus(`Formatting with ${getMode(mode).label}…`);
    try {
        const raw = await generateRaw({
            prompt: buildPrompt(prepared, { mode, source: currentSource }),
            systemPrompt: formatterSystemPrompt(mode, currentSource, custom),
            responseLength: responseLengthFor(prepared),
        });
        let parsed = parseOutput(raw);
        if (!parsed) {
            console.warn('[AutoFormatter] unparseable output, keeping previous. Raw:', raw);
            setStatus('Format failed (unparseable output) — previous output kept, your input is untouched.');
            return;
        }
        // Prose Style guarantee: strip any narration/action asterisks
        // the model copied back (thoughts in *'...'* are kept).
        if (mode === MODE_PROSE) parsed = unwrapActionAsterisks(parsed);
        if (outputEl()) outputEl().value = parsed;
        const guard = rewriteGuard(rawInput, parsed, mode);
        updateCounts();
        if (guard.exceeded) {
            const counts = document.querySelector('#af_counts');
            if (counts) {
                counts.textContent = `Input: ${guard.inWords} words · Output: ${guard.outWords} words (${guard.pct > 0 ? '+' : ''}${guard.pct}%)`;
                counts.classList.add('af_warn');
            }
            setStatus(guard.warning);
        } else {
            setStatus(`Done — ${guard.inWords} → ${guard.outWords} words. Copy the output and paste it where you want it.`);
        }
        recentRuns.push({ mode, source: currentSource, input: rawInput, output: parsed, inWords: guard.inWords, outWords: guard.outWords, at: Date.now() });
        while (recentRuns.length > 3) recentRuns.shift();
        renderHistory();
        console.log('[AutoFormatter] formatted:', { mode, source: currentSource, inWords: guard.inWords, outWords: guard.outWords });
    } catch (e) {
        console.error('[AutoFormatter] format failed', e);
        setStatus('Format failed — previous output kept, your input is untouched.');
    } finally {
        running = false;
        if (btn) btn.disabled = false;
    }
}

// ---------- Quick Format (v1.3): one tap, in-place ----------

// Write text into a chat message the way ST core's own edit does it
// (script.js updateMessage / messageEditDone, translate extension):
// mes + the active swipe stay in sync, any display_text override is
// dropped so the new mes is what's rendered, the block re-renders,
// MESSAGE_EDITED / MESSAGE_UPDATED fire, and the chat is saved.
async function writeMessageInPlace(ctx, mesId, msg, text) {
    msg.mes = text;
    if (msg.swipe_id !== undefined) {
        if (!Array.isArray(msg.swipes)) msg.swipes = [msg.mes];
        msg.swipes[msg.swipe_id] = text;
    }
    if (msg.extra && typeof msg.extra === 'object' && 'display_text' in msg.extra) {
        delete msg.extra.display_text;
    }
    if (typeof ctx.updateMessageBlock === 'function') ctx.updateMessageBlock(mesId, msg);
    try {
        const es = ctx.eventSource || eventSource;
        const et = ctx.eventTypes || event_types;
        if (es && et) {
            if (et.MESSAGE_EDITED) await es.emit(et.MESSAGE_EDITED, mesId);
            if (et.MESSAGE_UPDATED) await es.emit(et.MESSAGE_UPDATED, mesId);
        }
    } catch (e) { console.warn('[AutoFormatter] message-updated events failed (text already written)', e); }
    if (typeof ctx.saveChat === 'function') await ctx.saveChat();
}

// v1.7 intercept apply: the SAME mes/swipe/display_text mutation as
// writeMessageInPlace, but WITHOUT firing MESSAGE_EDITED /
// MESSAGE_UPDATED and WITHOUT saving — inside the MESSAGE_RECEIVED
// emit, SillyTavern itself does the first render (non-streaming) and
// the save right after the emit returns, so the formatted text is
// what gets posted and saved, exactly once. If the message block is
// already in the DOM (streaming: it rendered live as tokens arrived),
// re-render it in place so the screen matches what will be saved;
// if it is not in the DOM yet, addOneMessage is about to render from
// mes, so there is nothing to swap.
function applyInterceptText(ctx, mesId, msg, text) {
    msg.mes = text;
    if (msg.swipe_id !== undefined) {
        if (!Array.isArray(msg.swipes)) msg.swipes = [msg.mes];
        msg.swipes[msg.swipe_id] = text;
    }
    if (msg.extra && typeof msg.extra === 'object' && 'display_text' in msg.extra) {
        delete msg.extra.display_text;
    }
    const el = document.querySelector(`.mes[mesid="${mesId}"]`);
    if (el && typeof ctx.updateMessageBlock === 'function') {
        try { ctx.updateMessageBlock(mesId, msg); } catch (e) { console.warn('[AutoFormatter] intercept re-render failed (saved text is still formatted)', e); }
    }
}

// A Quick Format result that must NOT be auto-applied goes to the
// manual panel instead: original in Input, formatted text in Output,
// panel opened — the chat itself stays untouched. In AUTO mode the
// panel is loaded but NOT opened (open: false): popping a modal over
// the chat on every guard trip would fight the user; the output waits
// in the panel and the status/toast say why.
function handToPanel(original, formatted, why, { open = true } = {}) {
    if (open) openPanel();
    if (inputEl()) inputEl().value = original;
    if (outputEl()) outputEl().value = formatted || '';
    currentSource = 'character';
    setMode(MODE_PROSE);
    updateCounts();
    setStatus(why);
}

// opts.auto (v1.5): this run was triggered by a new reply arriving,
// not by a tap. Auto runs stay quiet when there is simply nothing to
// do (no chat / no reply / a generation still running / a duplicate
// event for the same reply), never pop the panel open on a guard
// trip, and label their status/toast as Auto.
// opts.intercept (v1.7): this auto run is happening INSIDE the
// awaited MESSAGE_RECEIVED emit, on the message the event names
// (opts.mesId). It mutates the message directly — no edit events, no
// save (SillyTavern renders + saves right after the emit) — and it
// skips the stop-button check, because the emit fires while ST is
// still finishing the generation. opts.attempt is the intercept's
// cancellation token: if the intercept times out, the token is
// cancelled and this run must not write anything when it resumes —
// the backstop re-runs it post-hoc instead.
async function onQuickFormat(opts = {}) {
    const isAuto = !!opts.auto;
    const isIntercept = !!opts.intercept;
    const attempt = opts.attempt || null;
    if (!isEnabled() || quickRunning || running) return false;
    if (isAuto && !isAutoQuickFormatOn()) return false;
    const ctx = getContext();
    if (!Array.isArray(ctx.chat) || !ctx.chat.length) { if (!isAuto) { toast('warning', 'No chat open — nothing to format.'); setStatus('Quick Format: no chat open.'); } return false; }
    // Never race a generation in progress (the stop button is only
    // visible while ST is generating). Intercept runs are exempt:
    // they ARE the end of that generation, inside its emit.
    if (!isIntercept) {
        const stopBtn = document.querySelector('#mes_stop');
        if (stopBtn && window.getComputedStyle(stopBtn).display !== 'none') { if (!isAuto) toast('warning', 'Wait for the current reply to finish, then Quick Format.'); return false; }
    }
    const mesId = (typeof opts.mesId === 'number' && ctx.chat[opts.mesId]) ? opts.mesId : findLastCharacterMessageIndex(ctx.chat);
    if (mesId === -1) { if (!isAuto) { toast('warning', 'No character reply in this chat yet.'); setStatus('Quick Format: no character reply yet.'); } return false; }
    const msg = ctx.chat[mesId];
    const original = messageText(msg);
    const chatIdAtStart = ctx.chatId;
    const swipeIdAtStart = msg.swipe_id;
    // Auto dedupe: one attempt per concrete arrival. Set BEFORE the
    // async run so a duplicate event mid-run is dropped, and kept
    // after a failed/guarded run so the same reply is not retried on
    // every later event — a new reply (or a manual tap) is the retry.
    const thisAutoKey = isAuto ? autoFormatKey(chatIdAtStart, mesId, swipeIdAtStart, original) : null;
    if (isAuto) {
        // One exception to one-attempt-per-arrival: an intercept that
        // timed out hands its key to the backstop for ONE post-hoc
        // re-attempt (the intercept itself never wrote anything).
        if (thisAutoKey === lastAutoKey && thisAutoKey !== backstopForKey) return false;
        if (thisAutoKey === backstopForKey) backstopForKey = null;
        lastAutoKey = thisAutoKey;
    }
    const mode = MODE_PROSE; // prose style (quotes / plain narration / *'thoughts'*), per the user v1.4
    const prepared = prepareInput(original, mode);
    setQuickBusy(true);
    setStatus(isAuto ? 'Auto Quick Format: formatting the new character reply…' : 'Quick Format: formatting the last character reply…');
    try {
        const raw = await generateRaw({
            prompt: buildPrompt(prepared, { mode, source: 'character' }),
            systemPrompt: formatterSystemPrompt(mode, 'character', ''),
            responseLength: responseLengthFor(prepared),
        });
        // Intercept timeout: the handler already gave up waiting and
        // let the original post — this run must not write, panel, or
        // toast anything; the backstop re-attempt produces the result.
        if (attempt && attempt.cancelled) { console.log('[AutoFormatter] intercept run abandoned after timeout — backstop will re-attempt.'); return false; }
        let parsed = parseOutput(raw);
        if (!parsed) { toast('error', 'Quick Format failed — the character reply was NOT changed.'); setStatus('Quick Format failed (unparseable output) — the character reply was NOT changed.'); return false; }
        // Prose Style guarantee: even if the model copies the input's
        // asterisk style straight back, the applied text is stripped
        // of narration/action asterisks (thoughts in *'...'* kept) —
        // same words, markers only. Runs before the rewrite guard;
        // unwrapping never changes the word count.
        parsed = unwrapActionAsterisks(parsed);
        const guard = quickApplyGuard(original, parsed);
        if (guard.exceeded) {
            recordGuardTrip(heldState, { chatId: chatIdAtStart, mesId, swipeId: swipeIdAtStart, original, formatted: parsed, reason: guard.warning });
            updateGuardBadge();
            handToPanel(original, parsed, guard.warning, { open: !isAuto }); toast('warning', 'Quick Format stopped — output looked like a rewrite. Chat NOT changed.'); return false; }
        // Stale-target check: the reply (or the chat) changed mid-run.
        const now = getContext();
        const current = Array.isArray(now.chat) ? now.chat[mesId] : null;
        if (now.chatId !== chatIdAtStart || !current || messageText(current) !== original || current.swipe_id !== swipeIdAtStart) {
            recordGuardTrip(heldState, { chatId: chatIdAtStart, mesId, swipeId: swipeIdAtStart, original, formatted: parsed, reason: 'that reply changed while formatting' });
            updateGuardBadge();
            handToPanel(original, parsed, 'Quick Format stopped: that reply changed while formatting, so the chat was NOT changed. The formatted output is here if you want it.', { open: !isAuto });
            toast('warning', 'That reply changed while formatting — chat NOT changed.');
            return false;
        }
        if (attempt && attempt.cancelled) { console.log('[AutoFormatter] intercept run abandoned after timeout — backstop will re-attempt.'); return false; }
        // v1.6 perf (auto only): output byte-identical to the reply
        // means it was already in Prose Style — skip the write, the
        // chat save, and the MESSAGE_EDITED cascade entirely. Manual
        // taps keep the old behaviour so a tap always feels done.
        if (isAuto && parsed === original) {
            setStatus('Auto Quick Format: the new reply was already in Prose Style — nothing to change.');
            console.log('[AutoFormatter] auto quick format skipped (already formatted):', { mesId });
            return true;
        }
        if (isIntercept) {
            // Direct mutation only: no edit events, no save — the
            // emit we are inside renders (non-streaming) and saves
            // right after it returns, with this text.
            applyInterceptText(now, mesId, current, parsed);
        } else {
            await writeMessageInPlace(now, mesId, current, parsed);
        }
        lastQuick = { chatId: chatIdAtStart, mesId, swipeId: swipeIdAtStart, original, formatted: parsed };
        // A successful apply to the same message supersedes any held
        // output for it (e.g. the backstop succeeding after an
        // intercept guard trip) — the badge clears. Held output for
        // a DIFFERENT message stays waiting.
        if (heldState.held && heldState.held.chatId === chatIdAtStart && heldState.held.mesId === mesId) clearHeldOutput(heldState);
        updateGuardBadge();
        recentRuns.push({ mode, source: 'character', input: original, output: parsed, inWords: guard.inWords, outWords: guard.outWords, at: Date.now() });
        while (recentRuns.length > 3) recentRuns.shift();
        renderHistory();
        setStatus(isIntercept
            ? `Auto Quick Format applied to the new reply before posting — ${guard.inWords} → ${guard.outWords} words. Undo is in the Auto Formatter panel.`
            : `${isAuto ? 'Auto ' : ''}Quick Format applied to the last character reply — ${guard.inWords} → ${guard.outWords} words, saved. Undo is in the Auto Formatter panel.`);
        toast('success', `${isAuto ? 'Auto ' : ''}Quick Format applied (${guard.inWords} → ${guard.outWords} words).`);
        console.log('[AutoFormatter] quick format applied:', { mesId, auto: isAuto, intercept: isIntercept, inWords: guard.inWords, outWords: guard.outWords });
        return true;
    } catch (e) {
        console.error('[AutoFormatter] quick format failed', e);
        toast('error', 'Quick Format failed — the character reply was NOT changed.');
        setStatus('Quick Format failed — the character reply was NOT changed.');
        return false;
    } finally {
        setQuickBusy(false);
    }
}

// v1.5/v1.6: the post-hoc auto path — schedule a run shortly after a
// reply lands, with the coordination promise created at schedule
// time. Since v1.7 this is the BACKSTOP only: it runs when an
// intercept attempt timed out (its key is handed over via
// backstopForKey) and formats that reply the old way — in-place
// write + save — while Scene Anchor / Harsh Critic keep waiting on
// the SAME pending promise the intercept created.
function scheduleAutoQuickFormat(mesId) {
    if (!isAutoQuickFormatOn()) return;
    ensurePendingAuto();
    if (autoTimer) clearTimeout(autoTimer);
    autoTimer = setTimeout(async () => {
        autoTimer = null;
        // backstop fix: the abandoned intercept run still holds quickRunning
        // while its generateRaw is in flight. Calling onQuickFormat
        // now would return immediately at the quickRunning gate, yet
        // the old code still settled ran:true — a no-op reported as
        // a run, with no retry left. Wait (capped) for that run to
        // release the flag, then re-attempt the timed-out message
        // itself (mesId, not whatever the last message is by then).
        // If the wait itself times out, settle ran:false honestly:
        // consumers proceed, and the reply is left unformatted rather
        // than misreported as formatted. The flag itself is NOT
        // forcibly cleared here: the abandoned run is cancelled, so
        // it cannot write late, but clearing its flag early could
        // let its finally block clear a newer run's flag instead.
        const waitFrom = Date.now();
        while (quickRunning && Date.now() - waitFrom < BACKSTOP_WAIT_MS) {
            await new Promise(r => setTimeout(r, BACKSTOP_POLL_MS));
        }
        if (quickRunning) {
            console.warn('[AutoFormatter] backstop gave up waiting for the abandoned intercept run — reply left unformatted.');
            settlePendingAuto({ settled: true, ran: false, via: 'backstop', error: true, reason: 'backstop-wait-timeout' });
            return;
        }
        try {
            const ran = await onQuickFormat({ auto: true, mesId });
            settlePendingAuto({ settled: true, ran: !!ran, via: 'backstop' });
        } catch (e) {
            console.error('[AutoFormatter] auto quick format run failed', e);
            settlePendingAuto({ settled: true, ran: false, via: 'backstop', error: true });
        }
    }, 400);
}

// v1.7: the intercept. Registered on MESSAGE_RECEIVED, whose emit
// SillyTavern AWAITS listener by listener before it renders the
// message (non-streaming) and before it saves the chat (both modes)
// — so running the format pass inside this handler means the reply
// is posted and saved already formatted: one render, one save, no
// MESSAGE_EDITED cascade. Streaming note: the event still only
// fires with the COMPLETE message (streaming finalize), never on a
// partial token stream; with streaming on, the words were visible
// as they arrived, and the intercept swaps the final block in place
// before the save. The attempt is raced against
// INTERCEPT_TIMEOUT_MS: on timeout the original posts untouched,
// the attempt token is cancelled so the abandoned run can never
// write late, and the backstop re-formats the reply post-hoc.
async function onInterceptMessageReceived(mesId, type) {
    try {
        if (!shouldInterceptAutoFormat(getSettings(), type)) return;
        const ctx = getContext();
        if (!Array.isArray(ctx.chat) || typeof mesId !== 'number' || !ctx.chat[mesId]) return;
        const msg = ctx.chat[mesId];
        if (msg.is_user || msg.is_system || !messageText(msg).trim()) return;
        ensurePendingAuto();
        const attempt = { cancelled: false };
        let timer = null;
        const timeout = new Promise(r => { timer = setTimeout(() => { attempt.cancelled = true; r('timeout'); }, INTERCEPT_TIMEOUT_MS); });
        const run = onQuickFormat({ auto: true, intercept: true, mesId, attempt }).then(r => (r ? 'done' : 'skipped'), () => 'error');
        const result = await Promise.race([run, timeout]);
        if (timer) clearTimeout(timer);
        if (result === 'timeout') {
            console.warn('[AutoFormatter] intercept timed out — the reply posts unformatted; the backstop will format it.');
            setStatus('Auto Quick Format: formatting took too long to intercept — the reply posted as-is and will be formatted right after.');
            const now = getContext();
            const cur = Array.isArray(now.chat) ? now.chat[mesId] : null;
            if (cur) backstopForKey = autoFormatKey(now.chatId, mesId, cur.swipe_id, messageText(cur));
            scheduleAutoQuickFormat(mesId); // settles the SAME pending promise when it finishes
            return;
        }
        // v1.7.4: settle ran honestly — a guard trip / failure returns
        // false from onQuickFormat, and consumers must know the reply
        // was NOT formatted (they fall back to running on the raw text,
        // the pre-v1.6 behaviour) instead of being told it was.
        settlePendingAuto({ settled: true, ran: result === 'done', via: 'intercept' });
    } catch (e) {
        console.error('[AutoFormatter] intercept failed — the reply posts unformatted.', e);
        settlePendingAuto({ settled: true, ran: false, error: true });
    }
}

async function onUndoQuickFormat() {
    if (!lastQuick || quickRunning) return;
    const ctx = getContext();
    const target = Array.isArray(ctx.chat) ? ctx.chat[lastQuick.mesId] : null;
    if (ctx.chatId !== lastQuick.chatId || !target || messageText(target) !== lastQuick.formatted || target.swipe_id !== lastQuick.swipeId) {
        toast('warning', 'Undo is no longer available — that reply has changed since Quick Format.');
        lastQuick = null;
        updateUndoButton();
        return;
    }
    setQuickBusy(true);
    try {
        await writeMessageInPlace(ctx, lastQuick.mesId, target, lastQuick.original);
        setStatus('Quick Format undone — the original reply text is back, saved.');
        toast('success', 'Quick Format undone.');
        lastQuick = null;
    } catch (e) {
        console.error('[AutoFormatter] quick undo failed', e);
        toast('error', 'Undo failed — check the panel status.');
    } finally {
        setQuickBusy(false);
    }
}

// The bottom-of-chat bar: sits directly under the send form inside
// #form_sheld, so the button is at the bottom of the chat column on
// desktop and phone alike. Label is exactly "Quick Format".
function buildBottomBar() {
    if (document.querySelector('#af_quick_bar')) return;
    const sheld = document.querySelector('#form_sheld');
    if (!sheld) { console.warn('[AutoFormatter] #form_sheld not found — bottom Quick Format button not placed.'); return; }
    sheld.insertAdjacentHTML('beforeend', `
    <div id="af_quick_bar" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
        <button id="af_quick_format_main" class="menu_button" type="button">Quick Format</button>
        <label class="checkbox_label" for="af_auto_quick_bar" style="margin:0">
            <input type="checkbox" id="af_auto_quick_bar" class="af_auto_quick" ${autoQuickFormatEnabled(getSettings()) ? 'checked' : ''}>
            <span>Auto-format new replies</span>
        </label>
        <button id="af_guard_badge" class="menu_button af_guard_badge" type="button" hidden title="Quick Format stopped — click to review the held output in the panel.">&#9888; Review held format</button>
    </div>`);
    $('#af_quick_format_main').on('click', () => onQuickFormat());
    $('#af_auto_quick_bar').on('change', function () { setAutoQuickFormat(!!$(this).prop('checked')); });
    $('#af_guard_badge').on('click', onReviewHeldOutput);
    updateGuardBadge();
    syncAutoCheckboxes();
}

// ---------- Quick-grab + paste ----------

function messageText(msg) {
    if (!msg) return '';
    return String((msg.extra && msg.extra.display_text) || msg.mes || '');
}

function setInput(text, source) {
    if (!inputEl()) return;
    inputEl().value = text;
    currentSource = source;
    setMode(defaultModeForSource(source));
    updateCounts();
}

function onGrabDraft() {
    const draft = document.querySelector('#send_textarea')?.value || '';
    if (!draft.trim()) { setStatus('Your draft (send box) is empty right now.'); return; }
    setInput(draft, 'draft');
    setStatus('Grabbed your draft from the send box — mode set to Format + Light Polish. Nothing was changed in the send box.');
}

function onGrabLast(isUser) {
    const ctx = getContext();
    if (!Array.isArray(ctx.chat) || !ctx.chat.length) { setStatus('No chat open — nothing to grab.'); return; }
    for (let i = ctx.chat.length - 1; i >= 0; i--) {
        const m = ctx.chat[i];
        if (!m || m.is_system) continue;
        if (!!m.is_user !== isUser) continue;
        const text = messageText(m);
        if (!text.trim()) continue;
        setInput(text, isUser ? 'user' : 'character');
        setStatus(isUser
            ? 'Grabbed your last reply — mode set to Format Only.'
            : 'Grabbed the last character reply — mode set to Format Only.');
        return;
    }
    setStatus(isUser ? 'No reply from you in this chat yet.' : 'No character reply in this chat yet.');
}

async function onPaste() {
    try {
        const text = await navigator.clipboard.readText();
        if (!text || !text.trim()) { setStatus('Clipboard is empty (or has no text).'); return; }
        setInput(text, 'external');
        setStatus('Pasted from clipboard.');
    } catch (e) {
        setStatus('Clipboard read was blocked by the browser — paste into the Input box manually (long-press / Ctrl+V).');
        inputEl()?.focus();
    }
}

function onClear() {
    if (inputEl()) inputEl().value = '';
    if (outputEl()) outputEl().value = '';
    const custom = document.querySelector('#af_custom');
    if (custom) custom.value = '';
    currentSource = 'external';
    // Clearing the panel also discards any held output shown in it.
    clearHeldOutput(heldState);
    updateGuardBadge();
    updateCounts();
    setStatus('Cleared.');
}

// ---------- UI ----------

function buildPanel() {
    if (document.querySelector('#autoFormatterOverlay')) return;
    const modeOptions = MODES.map(m => `<option value="${m.id}">${esc(m.label)}</option>`).join('');
    const html = `
    <div id="autoFormatterOverlay">
        <div id="autoFormatterPanel">
            <div class="af_header">
                <b>Auto Formatter</b>
                <div id="af_panel_close" class="fa-fw fa-solid fa-circle-xmark" title="Close"></div>
            </div>
            <small>Paste any text, pick a mode, run it, then copy the output and paste it wherever you want. This panel is manual — or use <b>Quick Format</b> below: it formats the <b>last character reply only</b> in Prose Style (dialogue in quotes, narration plain, thoughts in *'...'*) and updates that message in the chat automatically, no copy/paste. The <b>Auto-format new replies</b> checkbox below (checked by default) does that on its own for every new character reply.</small>
            <div class="af_grab_row">
                <button id="af_grab_draft" class="menu_button" type="button">Grab my draft</button>
                <button id="af_grab_character" class="menu_button" type="button">Grab last character reply</button>
                <button id="af_grab_mine" class="menu_button" type="button">Grab my last reply</button>
                <button id="af_paste" class="menu_button" type="button">Paste from clipboard</button>
            </div>
            <small id="af_source">Source: Pasted text</small>
            <label for="af_input"><b>Input</b></label>
            <textarea id="af_input" class="text_pole" rows="6" placeholder="Paste your draft or a copied reply here…"></textarea>
            <div class="flex-container alignItemsCenter flexGap5">
                <label for="af_mode"><b>Mode</b></label>
                <select id="af_mode" class="text_pole widthNatural">${modeOptions}</select>
            </div>
            <small id="af_mode_desc"></small>
            <label for="af_custom"><small>Custom instruction (optional, this run only)</small></label>
            <input id="af_custom" class="text_pole" type="text" placeholder="e.g. Keep British spelling">
            <label for="af_output"><b>Output</b> <small>(editable — tweak before copying)</small></label>
            <textarea id="af_output" class="text_pole" rows="6" placeholder="Formatted text will appear here…"></textarea>
            <small id="af_counts">Input: 0 words</small>
            <div id="af_history"></div>
            <div class="af_quick_row">
                <button id="af_quick_format_panel" class="menu_button" type="button">Quick Format</button>
                <button id="af_undo_quick" class="menu_button" type="button" disabled>Undo Quick Format</button>
                <button id="af_apply_held" class="menu_button" type="button" hidden>Apply held format</button>
                <button id="af_discard_held" class="menu_button" type="button" hidden>Discard held</button>
            </div>
            <label class="checkbox_label" for="af_auto_quick_panel">
                <input type="checkbox" id="af_auto_quick_panel" class="af_auto_quick" ${autoQuickFormatEnabled(getSettings()) ? 'checked' : ''}>
                <span>Auto-format new replies — run Quick Format on each new character reply when it arrives</span>
            </label>
            <div class="af_actions">
                <button id="af_format" class="menu_button" type="button"><b>Format it</b></button>
                <button id="af_copy" class="menu_button" type="button"><b>Copy Output</b></button>
                <button id="af_clear" class="menu_button" type="button">Clear</button>
            </div>
            <small id="af_panel_status">Idle.</small>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);

    $('#af_panel_close').on('click', closePanel);
    $('#autoFormatterOverlay').on('click', function (e) { if (e.target === this) closePanel(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePanel(); });
    $('#af_mode').on('change', function () { setMode($(this).val()); setStatus(`Mode: ${getMode(getSettings().mode).label}.`); });
    $('#af_input').on('input', updateCounts);
    $('#af_output').on('input', updateCounts);
    $('#af_grab_draft').on('click', onGrabDraft);
    $('#af_grab_character').on('click', () => onGrabLast(false));
    $('#af_grab_mine').on('click', () => onGrabLast(true));
    $('#af_paste').on('click', onPaste);
    $('#af_format').on('click', onFormat);
    $('#af_copy').on('click', onCopyOutput);
    $('#af_clear').on('click', onClear);
    $('#af_quick_format_panel').on('click', () => onQuickFormat());
    $('#af_undo_quick').on('click', onUndoQuickFormat);
    $('#af_apply_held').on('click', onApplyHeldOutput);
    $('#af_discard_held').on('click', onDiscardHeldOutput);
    $('#af_auto_quick_panel').on('change', function () { setAutoQuickFormat(!!$(this).prop('checked')); });

    const menu = document.querySelector('#extensionsMenu');
    if (menu && !document.querySelector('#af_wand_container')) {
        menu.insertAdjacentHTML('beforeend', `
        <div id="af_wand_container" class="extension_container">
            <div id="af_wand_item" class="list-group-item flex-container flexGap5 alignItemsCenter" style="cursor:pointer">
                <i class="fa-solid fa-wand-magic-sparkles"></i><span>Auto Formatter</span>
            </div>
        </div>`);
        $('#af_wand_item').on('click', () => openPanel());
    }
}

// 1.7.3 compact drawer (same treatment as Continuity Suite 1.0.5/1.0.6):
// main view is one compact row (Enabled toggle + one-line summary +
// Details + info icon) — no paragraphs. The long explanation moved to
// the info pop-up (AF_HELP_TEXT); the Auto Quick Format toggle, Open
// button and status live in Details. No behaviour change: same ids
// (af_enabled / af_auto_quick_settings / af_open_panel / af_status),
// same settings keys, same panel, same bottom bar, same wand entry.
// Show/hide check (Harsh Critic 1.0.6 bug pattern): this extension has
// no show/hide button that flips Enabled — openPanel/closePanel only
// toggle the overlay display, and applyEnabledState closing the panel
// when the toggle itself goes off is the toggle's own job.
const AF_HELP_TEXT = `<b>Auto Formatter</b><br><br>Manual text formatter: a centered popup where you paste your own draft or a copied reply, pick a mode (Format Only / Format + Light Polish / Clean Paste / Dialogue &amp; Action Style / Prose Style), run one pass with the chat's current model, and copy the result back wherever you want it. Quick-grab buttons can pull your current draft, the last character reply, or your last reply. The manual panel never auto-inserts or overwrites anything.<br><br><b>Quick Format</b> (button at the bottom of the chat, under the send box — also in the panel) is the one exception: one tap formats the <b>last character reply only</b> in Prose Style (dialogue in quotes, narration plain with no asterisks, thoughts in *'...'*) and writes it back into that message + saves, no copy/paste. A &gt;15% word-count swing, a failed pass, or the reply changing mid-run stops it with the chat untouched (output goes to the panel); the last Quick Format can be undone from the panel.<br><br><b>Auto Quick Format</b> (in Details, in the panel, and beside the bottom Quick Format button — checked by default): while it is on, each <b>new</b> character reply is Quick Formatted automatically shortly after it arrives — one extra model call per reply, same rewrite guard; if the guard stops an auto run the chat is untouched and the output waits in the panel (the panel does not pop open). A small amber badge appears next to the bottom <b>Auto-format new replies</b> checkbox while held output is waiting — click it to open the panel and review it: Apply it, edit it first, or Discard it. The badge clears once you decide, or when a later successful format to the same reply supersedes it. Untick it anywhere to go back to manual-only. While it is on, each new reply is formatted before it is posted (inside SillyTavern's own message-received step), so it is drawn and saved already formatted, and Scene Anchor and Harsh Critic run after it, once per reply, on the final text. If a format pass ever takes over 45 seconds, the reply posts as-is and is formatted right after instead.<br><br>Shows in the wand menu when Enabled. Off hides the menu item and the bottom Quick Format bar, and closes the panel. The extension still loads — for a full off, use Manage extensions (top right) → toggle off → reload page.`;

function buildSettingsUi() {
    if (document.querySelector('#auto_formatter_settings')) return;
    const html = `
    <div id="auto_formatter_settings" class="extension_settings_block">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Auto Formatter</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="af_row">
                    <label class="checkbox_label" for="af_enabled">
                        <input type="checkbox" id="af_enabled" ${getSettings().enabled ? 'checked' : ''}>
                        <span>Enabled</span>
                    </label>
                    <span class="af_summary" title="Format replies automatically or on tap.">Format replies automatically or on tap.</span>
                    <button id="af_details" class="menu_button af_btn" type="button">Details</button>
                    <button id="af_help" class="menu_button af_btn af_help" type="button" title="About Auto Formatter" aria-label="About Auto Formatter"><span class="st_info_icon" aria-hidden="true">i</span></button>
                </div>
                <div class="af_detail" id="af_detail" hidden>
                    <label class="checkbox_label" for="af_auto_quick_settings">
                        <input type="checkbox" id="af_auto_quick_settings" class="af_auto_quick" ${autoQuickFormatEnabled(getSettings()) ? 'checked' : ''}>
                        <span>Auto Quick Format \u2014 format each new character reply automatically (checked by default)</span>
                    </label>
                    <button id="af_open_panel" class="menu_button" type="button">Open Auto Formatter</button>
                    <small id="af_status">Idle.</small>
                </div>
                <small class="af_ver">v1.7.7 — Details holds the Auto Quick Format toggle and Open.</small>
            </div>
        </div>
    </div>`;
    const afTarget = '#extensions_settings';
    $(afTarget).append(html);
    $('#af_enabled').on('change', function () { getSettings().enabled = !!$(this).prop('checked'); saveSettings(); if (!getSettings().enabled) cancelPendingAuto('auto formatter disabled'); applyEnabledState(); setStatus(getSettings().enabled ? 'Enabled.' : 'Disabled \u2014 hidden from the wand menu.'); });
    $('#af_auto_quick_settings').on('change', function () { setAutoQuickFormat(!!$(this).prop('checked')); });
    $('#af_open_panel').on('click', () => openPanel());
    const detail = document.querySelector('#af_detail');
    const detailsBtn = document.querySelector('#af_details');
    if (detailsBtn && detail) {
        detailsBtn.addEventListener('click', () => {
            detail.hidden = !detail.hidden;
            detailsBtn.textContent = detail.hidden ? 'Details' : 'Hide';
        });
    }
    $('#af_help').on('click', () => { callGenericPopup(AF_HELP_TEXT, POPUP_TYPE.TEXT, '', { okButton: 'Close' }); });
}

export async function init() {
    if (initialized) return;
    initialized = true;
    // Coerce any junk persisted settings into the valid shape.
    const ctx = getContext();
    ctx.extensionSettings[EXT_ID] = normalizeSettings(ctx.extensionSettings[EXT_ID]);
    publishCoordinationApi();
    buildSettingsUi();
    buildPanel();
    buildBottomBar();
    applyEnabledState();
    updateGuardBadge();
    setMode(getSettings().mode, { save: false });
    // v1.5: auto Quick Format on each new character reply, when the
    // (default-checked) box is on. Guarded like Scene Anchor's hooks:
    // older ST versions may name events differently. The in-place
    // write fires MESSAGE_EDITED / MESSAGE_UPDATED, never
    // MESSAGE_RECEIVED, so this cannot re-trigger itself.
    try {
        const es = getContext().eventSource || eventSource;
        const et = getContext().eventTypes || event_types;
        if (es && et && et.MESSAGE_RECEIVED) {
            es.on(et.MESSAGE_RECEIVED, (mesId, type) => onInterceptMessageReceived(mesId, type));
            console.log('[AutoFormatter] auto quick format intercept registered (MESSAGE_RECEIVED), currently ' + (isAutoQuickFormatOn() ? 'ON' : 'OFF'));
        } else {
            console.warn('[AutoFormatter] MESSAGE_RECEIVED event not available — auto quick format hook NOT registered.');
        }
    } catch (e) { console.warn('[AutoFormatter] auto quick format hook failed to register', e); }
    console.log('[AutoFormatter] initialized (v1.7.7 — Auto Quick Format intercepts new replies before posting, backstop + coordination API retained)');
}
