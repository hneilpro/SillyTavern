// Muse AI Assist v1.1.1 — review a roleplay story and mark lines that are
// contradictory or need editing. Marked lines are highlighted RED in the
// chat messages themselves; hover shows what's wrong + a suggested
// rewording. Message text is NEVER modified by annotation — the highlight
// is a DOM overlay only, and annotations live in extension settings per
// chat. The one exception is the user-initiated "Apply fix": only when
// the user clicks Apply on a suggested rewrite is that exact substring
// replaced in that one message, via SillyTavern's own message-edit
// mechanism, with Undo.
//
// *** Muse AIs: READ FIRST ***
//   README.md            — what this is, UI + API + JSON import, step by step
//   AI_INSTRUCTIONS.md   — copy-pasteable review workflow (read chat, find
//                          contradictions, one annotation per line, verify)
//   DESIGN.md            — architecture, storage, rendering, edge cases
// Quick start from the browser console:
//   MuseAIAssist.listAnnotations()
//   MuseAIAssist.addAnnotation({ messageIndex: 3, quote: "<exact text>",
//       issueType: "contradiction", whatsWrong: "...", suggestedRewrite: "..." })
// Attribution rule (owner's call, v1.1.0): annotations never carry a
// personal name. The reviewer is always "Muse AI Assist" — that is the
// only createdBy value the extension writes, and no author name is ever
// displayed in the panel, tooltip, or export. Safety rules
// (non-negotiable): never edit/delete/create chats from here, never
// modify message text except through the user-clicked Apply fix / Undo,
// never paste verbatim real-chat text into code/tests/docs — use
// synthetic examples only (see README.md).
import { getContext } from '../../../extensions.js';
import {
    eventSource, event_types, doNavbarIconClick, saveSettings,
    updateMessageBlock, syncSwipeToMes, refreshSwipeButtons, addOneMessage,
} from '../../../../script.js';
import {
    MAA_VERSION, ISSUE_TYPES, SEVERITIES, STATUSES, RESOLUTION_TYPES,
    RESOLUTION_REASONS, CUSTOM_REASON_CODE, resolutionReasonsFor,
    presetReasonLabel,
    CREATED_BY_DEFAULT, annotationKey,
    validateAnnotationInput, findQuote, escapeHtml, exportAnnotations,
    parseImportedAnnotations, filterAnnotations, sortAnnotations,
    getChatAnnotations, addToStore, removeFromStore, findAnnotation,
    groupThreads, threadDigest,
    checkApplyFix, applyFixReasonText, applyFixToText, recordAppliedFix,
    clearAppliedFix, matchState, decisionLog,
    resolveInStore, reopenInStore,
} from './maa-core.js?v=1.1.1';

const MODULE = 'muse_ai_assist';
const LOG = '[MuseAIAssist]';

/** Truncate display text; the full text lives next to it in the UI.
 * Whitespace runs collapse to single spaces: stored quotes can contain
 * newlines + indentation from the message HTML, and the host page sets
 * white-space: pre-wrap, so an un-collapsed quote rendered as five
 * broken lines with a dead gap under it in the tooltip (Dec 2026). */
function trunc(s, n = 80) {
    const t = String(s ?? '').replace(/\s+/g, ' ').trim();
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
}

const defaultSettings = {
    enabled: true,
    panelOpen: false,
    annotationsByChat: {},
};

function settings() {
    const ctx = getContext();
    const stored = ctx.extensionSettings[MODULE];
    if (!stored) {
        ctx.extensionSettings[MODULE] = { ...defaultSettings, annotationsByChat: {} };
        return ctx.extensionSettings[MODULE];
    }
    for (const [key, value] of Object.entries(defaultSettings)) {
        if (stored[key] === undefined) stored[key] = value;
    }
    if (!stored.annotationsByChat || typeof stored.annotationsByChat !== 'object') stored.annotationsByChat = {};
    return stored;
}

function save() {
    // Annotations are user data: persist them IMMEDIATELY, not through
    // the 1 s debounced settings save. The debounced path lost an
    // annotation in CDP run 6 (added ~2.5 s before a reload, never
    // reached disk) — a real user who adds a note and reloads quickly
    // would lose it the same way. saveSettings() POSTs the live
    // settings object at once; the debounced path stays only as the
    // fallback if the direct call throws. Mutations are infrequent
    // (one add/resolve/import at a time), so the full-payload POST
    // per mutation is acceptable.
    try {
        const p = saveSettings();
        if (p && typeof p.catch === 'function') {
            p.catch((e) => console.warn(LOG, 'immediate settings save failed', e));
        }
    } catch (e) {
        console.warn(LOG, 'immediate save threw, falling back to debounced save', e);
        getContext().saveSettingsDebounced();
    }
}

function currentChatId() {
    const ctx = getContext();
    if (ctx.chatId) return ctx.chatId;
    if (typeof ctx.getCurrentChatId === 'function') {
        try { return ctx.getCurrentChatId() || 'default'; } catch { /* fall through */ }
    }
    return 'default';
}

function chat() {
    return getContext().chat || [];
}

function chatAnnotations() {
    return getChatAnnotations(settings(), currentChatId());
}

function currentSwipe(mesId) {
    const m = chat()[mesId];
    return m ? (m.swipe_id ?? 0) : 0;
}

function toast(msg, kind = 'info') {
    if (window.toastr) {
        if (kind === 'error') window.toastr.error(msg);
        else if (kind === 'success') window.toastr.success(msg);
        else window.toastr.info(msg);
        return;
    }
    console.warn(LOG, msg);
}

// ---------- Highlighting (DOM overlay only; message text untouched) ----------

let highlightTimer = null;
function scheduleHighlight() {
    if (highlightTimer) clearTimeout(highlightTimer);
    highlightTimer = setTimeout(applyHighlights, 150);
}

function clearHighlights(textEl) {
    textEl.querySelectorAll('.maa-highlight').forEach((el) => {
        el.replaceWith(document.createTextNode(el.textContent));
    });
    // Conflict badges are siblings of the highlight spans, not message
    // text — remove them outright (they are rebuilt on every pass).
    textEl.querySelectorAll('.maa-conflict-badge').forEach((el) => el.remove());
    textEl.normalize();
}

function wrapTextNode(node, annotationId) {
    const span = document.createElement('span');
    span.className = 'maa-highlight';
    span.dataset.maaId = annotationId;
    node.parentNode.insertBefore(span, node);
    span.appendChild(node);
    return span;
}

/**
 * Highlight one quote inside a message's rendered text. Works on the
 * concatenated text nodes of .mes_text, so the quote must match the text
 * as displayed (markdown markers stripped by rendering). Badge nodes
 * are skipped by the walker so their text can never shift offsets.
 * Returns true when the quote was found and wrapped, false when unmatched.
 */
function highlightQuoteInElement(textEl, quote, annotationId) {
    const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.parentElement && (n.parentElement.closest('.maa-highlight') || n.parentElement.closest('.maa-conflict-badge')))
            ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
    });
    const nodes = [];
    let node;
    while ((node = walker.nextNode())) nodes.push(node);
    const full = nodes.map((n) => n.textContent).join('');
    const hit = findQuote(full, quote);
    if (!hit) return false;

    let pos = 0;
    let startNode, startOff, endNode, endOff;
    for (const n of nodes) {
        const ns = pos, ne = pos + n.textContent.length;
        if (startNode === undefined && hit.start >= ns && hit.start < ne) { startNode = n; startOff = hit.start - ns; }
        if (endNode === undefined && hit.end > ns && hit.end <= ne) { endNode = n; endOff = hit.end - ns; }
        pos = ne;
    }
    if (!startNode || !endNode) return false;

    const startIdx = nodes.indexOf(startNode);
    const endIdx = nodes.indexOf(endNode);
    if (startNode === endNode) {
        // Split at end first (offsets after the split stay valid), then at start.
        startNode.splitText(endOff);
        const mid = startNode.splitText(startOff);
        wrapTextNode(mid, annotationId);
        return true;
    }
    endNode.splitText(endOff); // endNode is now exactly the in-range tail
    const startRange = startNode.splitText(startOff); // in-range head
    const inRange = [startRange, ...nodes.slice(startIdx + 1, endIdx), endNode];
    inRange.forEach((n) => wrapTextNode(n, annotationId));
    return true;
}

/**
 * A red line with a conflictsWith gets a small badge after its last
 * highlight span: "conflicts with Msg N" (or "+M more" for a chain).
 * The badge is a DOM overlay like the highlight — never message text.
 * Clicking it jumps to the first conflicting message.
 */
function addConflictBadge(textEl, annotation) {
    const targets = annotation.conflictsWith || [];
    if (!targets.length) return;
    const spans = textEl.querySelectorAll(`.maa-highlight[data-maa-id="${annotation.id}"]`);
    if (!spans.length) return;
    const target = targets[0];
    const alive = target.messageIndex < chat().length;
    const badge = document.createElement('span');
    badge.className = 'maa-conflict-badge' + (alive ? '' : ' maa-conflict-badge-gone');
    badge.dataset.maaId = annotation.id;
    badge.dataset.maaTarget = String(target.messageIndex);
    badge.textContent = targets.length === 1
        ? `conflicts with Msg ${target.messageIndex}`
        : `conflicts with Msg ${target.messageIndex} +${targets.length - 1} more`;
    if (!alive) badge.textContent += ' (gone)';
    badge.title = alive ? 'Click to jump to the conflicting message' : 'The conflicting message no longer exists in this chat';
    spans[spans.length - 1].after(badge);
}

function applyHighlights() {
    if (!settings().enabled) return;
    const chatEl = document.getElementById('chat');
    if (!chatEl) return;
    const annotations = chatAnnotations().filter((a) => a.status === 'open');
    const byMessage = new Map();
    for (const a of annotations) {
        const key = annotationKey(a.messageIndex, a.swipe);
        if (!byMessage.has(key)) byMessage.set(key, []);
        byMessage.get(key).push(a);
    }
    chatEl.querySelectorAll('.mes[mesid]').forEach((mesEl) => {
        const mesId = Number(mesEl.getAttribute('mesid'));
        const textEl = mesEl.querySelector('.mes_text');
        if (!textEl) return;
        clearHighlights(textEl);
        const list = byMessage.get(annotationKey(mesId, currentSwipe(mesId))) || [];
        // One snapshot of the message text, then wrap in reverse document
        // order: ranges already wrapped sit AFTER the range being wrapped,
        // so its offsets stay valid. Overlapping ranges are skipped, so
        // two annotations never nest spans.
        const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT, {
            acceptNode: (n) => (n.parentElement && n.parentElement.closest('.maa-conflict-badge'))
                ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT,
        });
        const snapNodes = [];
        let sn;
        while ((sn = walker.nextNode())) snapNodes.push(sn);
        const full = snapNodes.map((n) => n.textContent).join('');
        const withHits = list
            .map((a) => ({ a, hit: findQuote(full, a.quote) }))
            .filter((x) => x.hit)
            .sort((x, y) => y.hit.start - x.hit.start);
        const wrapped = [];
        for (const { a, hit } of withHits) {
            if (wrapped.some((r) => hit.start < r.end && hit.end > r.start)) continue;
            if (highlightQuoteInElement(textEl, a.quote, a.id)) {
                wrapped.push(hit);
                addConflictBadge(textEl, a);
            }
        }
    });
}

/** Rendered text of a message as displayed, for unmatched detection. */
function renderedMessageText(mesId) {
    const el = document.querySelector(`#chat .mes[mesid="${mesId}"] .mes_text`);
    if (el) return el.textContent;
    const m = chat()[mesId];
    return m ? String(m.mes || '') : '';
}

function annotationMatchState(a) {
    return matchState({
        messageExists: a.messageIndex < chat().length,
        swipeMatches: a.swipe === currentSwipe(a.messageIndex),
        renderedText: renderedMessageText(a.messageIndex),
        quote: a.quote,
    });
}

function isMatched(a) {
    return annotationMatchState(a) === 'matched';
}

// ---------- Jump to message (click-to-jump) ----------

/**
 * Scroll the chat to a message and flash it amber so the target is
 * unmistakable. If the annotation is on a different swipe, switch to
 * that swipe first via SillyTavern's own syncSwipeToMes. Returns true
 * on success; on a missing message it toasts and returns false instead
 * of doing nothing silently.
 */
function jumpToMessage(messageIndex, annotationId) {
    const m = chat()[messageIndex];
    if (!m) {
        toast(`Message ${messageIndex} is no longer in this chat.`, 'error');
        return false;
    }
    if (annotationId) {
        const a = findAnnotation(settings(), currentChatId(), annotationId);
        if (a && m.swipe_id !== undefined && a.swipe !== m.swipe_id) {
            if (!Array.isArray(m.swipes) || typeof m.swipes[a.swipe] !== 'string') {
                toast(`Swipe ${a.swipe} of message ${messageIndex} is no longer available.`, 'error');
                return false;
            }
            if (!syncSwipeToMes(messageIndex, a.swipe)) {
                toast(`Could not switch message ${messageIndex} to swipe ${a.swipe}.`, 'error');
                return false;
            }
            updateMessageBlock(messageIndex, m);
            refreshSwipeButtons();
            const ctx = getContext();
            if (ctx.chatMetadata) ctx.chatMetadata.tainted = true;
            ctx.saveChat();
            scheduleHighlight();
            renderPanel();
        }
    }
    const el = document.querySelector(`#chat .mes[mesid="${messageIndex}"]`);
    if (!el) {
        toast(`Message ${messageIndex} is not rendered in this chat.`, 'error');
        return false;
    }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.add('maa-jump-flash');
    const spans = annotationId
        ? el.querySelectorAll(`.maa-highlight[data-maa-id="${annotationId}"]`)
        : [];
    spans.forEach((s) => s.classList.add('maa-jump-flash'));
    setTimeout(() => {
        el.classList.remove('maa-jump-flash');
        spans.forEach((s) => s.classList.remove('maa-jump-flash'));
    }, 2600);
    return true;
}

// ---------- Tooltip ----------

let tooltipEl = null;
let tooltipHideTimer = null;
let tooltipAnnotationId = null;

function ensureTooltip() {
    if (tooltipEl) return tooltipEl;
    tooltipEl = document.createElement('div');
    tooltipEl.id = 'maa-tooltip';
    tooltipEl.hidden = true;
    tooltipEl.addEventListener('mouseenter', () => {
        if (tooltipHideTimer) { clearTimeout(tooltipHideTimer); tooltipHideTimer = null; }
    });
    tooltipEl.addEventListener('mouseleave', hideTooltip);
    document.body.appendChild(tooltipEl);
    return tooltipEl;
}

function scheduleHideTooltip() {
    if (tooltipHideTimer) clearTimeout(tooltipHideTimer);
    tooltipHideTimer = setTimeout(hideTooltip, 350);
}

function showTooltip(annotation, x, y) {
    const tip = ensureTooltip();
    if (tooltipHideTimer) { clearTimeout(tooltipHideTimer); tooltipHideTimer = null; }
    tooltipAnnotationId = annotation.id;
    tip.replaceChildren();
    const head = document.createElement('div');
    head.className = 'maa-tip-head';
    head.textContent = `${annotation.issueType} · ${annotation.severity} · ${annotation.status}`;
    tip.appendChild(head);
    const wrong = document.createElement('div');
    wrong.className = 'maa-tip-wrong';
    wrong.textContent = annotation.whatsWrong;
    tip.appendChild(wrong);
    if (annotation.suggestedRewrite) {
        const label = document.createElement('div');
        label.className = 'maa-tip-label';
        label.textContent = 'Suggested rewrite:';
        tip.appendChild(label);
        const sug = document.createElement('div');
        sug.className = 'maa-tip-suggestion';
        sug.textContent = annotation.suggestedRewrite;
        tip.appendChild(sug);
    }
    // Conflicts: timeline for chains, single line otherwise.
    const targets = annotation.conflictsWith || [];
    if (targets.length) {
        const cLabel = document.createElement('div');
        cLabel.className = 'maa-tip-label';
        cLabel.textContent = targets.length === 1 ? 'Conflicts with:' : 'Conflict chain:';
        tip.appendChild(cLabel);
        const steps = [...targets].sort((a, b) => a.messageIndex - b.messageIndex);
        steps.push({ messageIndex: annotation.messageIndex, quote: annotation.quote, self: true });
        steps.sort((a, b) => a.messageIndex - b.messageIndex);
        for (const s of steps) {
            const line = document.createElement('div');
            line.className = 'maa-tip-conflict';
            const btn = document.createElement('button');
            btn.className = 'maa-tip-jump';
            btn.type = 'button';
            btn.textContent = `Msg ${s.messageIndex}`;
            btn.addEventListener('click', (e) => {
                e.stopPropagation();
                jumpToMessage(s.messageIndex, s.self ? annotation.id : undefined);
            });
            line.appendChild(btn);
            const q = document.createElement('span');
            q.textContent = ` “${trunc(s.quote, 40)}”${s.self ? ' (this line)' : ''}`;
            line.appendChild(q);
            tip.appendChild(line);
        }
    }
    if (annotation.suggestedRewrite) {
        const fixBtn = document.createElement('button');
        fixBtn.className = 'menu_button maa-tip-apply';
        fixBtn.type = 'button';
        fixBtn.textContent = 'Apply fix';
        fixBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            showTooltipFixConfirm(annotation);
        });
        tip.appendChild(fixBtn);
    }
    const hint = document.createElement('div');
    hint.className = 'maa-tip-hint';
    hint.textContent = 'Click the red line to open it in the panel';
    tip.appendChild(hint);
    tip.hidden = false;
    const pad = 12;
    const rect = tip.getBoundingClientRect();
    let left = x + 14;
    let top = y + 14;
    if (left + rect.width > window.innerWidth - pad) left = x - rect.width - 14;
    if (top + rect.height > window.innerHeight - pad) top = y - rect.height - 14;
    tip.style.left = `${Math.max(pad, left)}px`;
    tip.style.top = `${Math.max(pad, top)}px`;
}

function showTooltipFixConfirm(annotation) {
    const tip = ensureTooltip();
    const check = apiCheckApplyFix(annotation.id);
    tip.replaceChildren();
    const head = document.createElement('div');
    head.className = 'maa-tip-head';
    head.textContent = 'Apply fix?';
    tip.appendChild(head);
    if (!check.canApply) {
        const why = document.createElement('div');
        why.className = 'maa-tip-wrong';
        why.textContent = check.reasonText;
        tip.appendChild(why);
    } else {
        const q = document.createElement('div');
        q.className = 'maa-tip-confirm';
        q.textContent = `Replace “${trunc(annotation.quote, 60)}” with “${trunc(annotation.suggestedRewrite, 60)}” in Msg ${annotation.messageIndex}? Only that exact text changes.`;
        tip.appendChild(q);
        const row = document.createElement('div');
        row.className = 'maa-tip-btnrow';
        const apply = document.createElement('button');
        apply.className = 'menu_button';
        apply.type = 'button';
        apply.textContent = 'Apply';
        apply.addEventListener('click', (e) => {
            e.stopPropagation();
            const r = apiApplyFix(annotation.id);
            showTooltipFixResult(annotation, r);
        });
        const cancel = document.createElement('button');
        cancel.className = 'menu_button';
        cancel.type = 'button';
        cancel.textContent = 'Cancel';
        cancel.addEventListener('click', (e) => {
            e.stopPropagation();
            const a = findAnnotation(settings(), currentChatId(), annotation.id);
            if (a) showTooltip(a, window.innerWidth / 2, 120);
            else hideTooltip();
        });
        row.appendChild(apply);
        row.appendChild(cancel);
        tip.appendChild(row);
    }
    const close = document.createElement('button');
    close.className = 'menu_button maa-tip-close';
    close.type = 'button';
    close.textContent = 'Close';
    close.addEventListener('click', hideTooltip);
    tip.appendChild(close);
    tip.hidden = false;
}

function showTooltipFixResult(annotation, result) {
    const tip = ensureTooltip();
    tip.replaceChildren();
    const head = document.createElement('div');
    head.className = 'maa-tip-head';
    head.textContent = result.ok ? 'Fix applied' : 'Fix not applied';
    tip.appendChild(head);
    const body = document.createElement('div');
    body.className = 'maa-tip-wrong';
    body.textContent = result.ok
        ? 'The line was replaced and the annotation is resolved. Undo is available in the panel.'
        : (result.reasonText || 'The fix could not be applied.');
    tip.appendChild(body);
    if (result.ok) {
        const undo = document.createElement('button');
        undo.className = 'menu_button maa-tip-apply';
        undo.type = 'button';
        undo.textContent = 'Undo fix';
        undo.addEventListener('click', (e) => {
            e.stopPropagation();
            apiUndoFix(annotation.id);
            hideTooltip();
        });
        tip.appendChild(undo);
    }
    const close = document.createElement('button');
    close.className = 'menu_button maa-tip-close';
    close.type = 'button';
    close.textContent = 'Close';
    close.addEventListener('click', hideTooltip);
    tip.appendChild(close);
    tip.hidden = false;
}

function hideTooltip() {
    if (tooltipHideTimer) { clearTimeout(tooltipHideTimer); tooltipHideTimer = null; }
    tooltipAnnotationId = null;
    if (tooltipEl) tooltipEl.hidden = true;
}

function bindTooltip() {
    const chatEl = document.getElementById('chat');
    if (!chatEl || chatEl.dataset.maaBound) return;
    chatEl.dataset.maaBound = '1';
    chatEl.addEventListener('mouseover', (e) => {
        const hl = e.target.closest ? e.target.closest('.maa-highlight') : null;
        if (!hl) { scheduleHideTooltip(); return; }
        const a = findAnnotation(settings(), currentChatId(), hl.dataset.maaId);
        if (!a) { scheduleHideTooltip(); return; }
        showTooltip(a, e.clientX, e.clientY);
    });
    chatEl.addEventListener('mousemove', (e) => {
        if (tooltipEl && !tooltipEl.hidden && tooltipAnnotationId) {
            const hl = e.target.closest ? e.target.closest('.maa-highlight') : null;
            if (!hl || hl.dataset.maaId !== tooltipAnnotationId) return;
            const a = findAnnotation(settings(), currentChatId(), hl.dataset.maaId);
            if (a) showTooltip(a, e.clientX, e.clientY);
        }
    });
    chatEl.addEventListener('mouseout', (e) => {
        const hl = e.target.closest ? e.target.closest('.maa-highlight') : null;
        if (hl && !(e.relatedTarget && e.relatedTarget.closest && (e.relatedTarget.closest('.maa-highlight') || e.relatedTarget.closest('#maa-tooltip')))) {
            scheduleHideTooltip();
        }
    });
    chatEl.addEventListener('click', (e) => {
        const badge = e.target.closest ? e.target.closest('.maa-conflict-badge') : null;
        if (badge) {
            const target = Number(badge.dataset.maaTarget);
            if (Number.isInteger(target)) {
                const alive = target < chat().length;
                if (alive) jumpToMessage(target);
                else toast(`Message ${target} is no longer in this chat.`, 'error');
            }
            return;
        }
        const hl = e.target.closest ? e.target.closest('.maa-highlight') : null;
        if (!hl) return;
        hideTooltip();
        openPanel();
        setTimeout(() => {
            const row = document.querySelector(`.maa-row[data-maa-id="${hl.dataset.maaId}"]`);
            if (row) {
                row.scrollIntoView({ block: 'center' });
                row.classList.add('maa-row-flash');
                setTimeout(() => row.classList.remove('maa-row-flash'), 1500);
            }
        }, 100);
    });
    chatEl.addEventListener('mouseleave', () => scheduleHideTooltip());
}

// ---------- Panel (native right drawer, Consistent Story pattern) ----------

let panelFilter = { issueType: 'all', status: 'all', threadId: 'all' };
let panelView = 'annotations'; // 'annotations' | 'threads' | 'log'
let logFilter = { resolutionType: 'all' };

function buildPanel(attempt = 0) {
    if (document.getElementById('maa_drawer')) return;
    const holder = document.getElementById('top-settings-holder');
    if (!holder) {
        if (attempt < 10) setTimeout(() => buildPanel(attempt + 1), 500);
        return;
    }
    const drawer = document.createElement('div');
    drawer.classList.add('drawer');
    drawer.id = 'maa_drawer';
    // Static chrome only — no annotation text ever enters via innerHTML.
    drawer.innerHTML = `
        <div class="drawer-toggle drawer-header maa_drawer_toggle_hidden">
            <div id="maaDrawerIcon" class="drawer-icon fa-solid fa-highlighter fa-fw closedIcon" title="Muse AI Assist"></div>
        </div>
        <div id="maa_panel" class="drawer-content fillRight closedDrawer maa_panel">
            <div class="maa_panel_head">
                <b>Muse AI Assist</b>
                <span class="maa_panel_btns">
                    <span class="fa-fw fa-solid fa-circle-xmark floating_panel_close maa_panel_close" title="Close Muse AI Assist panel"></span>
                </span>
            </div>
            <div class="maa_scroll">
                <p class="maa_intro">Review lines in this chat: mark what is contradictory or needs editing. Highlights are red in the messages; hover shows the issue + suggested rewrite. Click a row to jump to its message. How Muse AIs use this — see README.md in the extension folder.</p>
                <div class="maa_status" id="maa_status"></div>
                <div class="maa_views">
                    <button id="maa_view_annotations" class="menu_button maa_view_btn" type="button">Annotations</button>
                    <button id="maa_view_threads" class="menu_button maa_view_btn" type="button">Threads</button>
                    <button id="maa_view_log" class="menu_button maa_view_btn" type="button">Decision Log</button>
                </div>
                <div class="maa_digest" id="maa_digest"></div>
                <div class="maa_filters">
                    <label>Type <select id="maa_filter_type" class="text_pole widthNatural"></select></label>
                    <label>Status <select id="maa_filter_status" class="text_pole widthNatural"></select></label>
                    <label>Thread <select id="maa_filter_thread" class="text_pole widthNatural"></select></label>
                </div>
                <div class="maa_filters maa_log_filter" id="maa_log_filter_wrap" hidden>
                    <label>Resolution <select id="maa_filter_resolution" class="text_pole widthNatural"></select></label>
                </div>
                <div id="maa_list" class="maa_list"></div>
                <div id="maa_threads" class="maa_threads" hidden></div>
                <div id="maa_log" class="maa_log" hidden></div>
                <div class="maa_section"><span>Add annotation</span></div>
                <div class="maa_form">
                    <label>Message
                        <select id="maa_form_message" class="text_pole"></select>
                    </label>
                    <label>Exact quote (copy it verbatim from the message as displayed)
                        <textarea id="maa_form_quote" class="text_pole" rows="2"></textarea>
                    </label>
                    <label>Issue type
                        <select id="maa_form_type" class="text_pole widthNatural"></select>
                    </label>
                    <label>Severity
                        <select id="maa_form_severity" class="text_pole widthNatural"></select>
                    </label>
                    <label>What is wrong (one sentence)
                        <input id="maa_form_wrong" class="text_pole" type="text">
                    </label>
                    <label>Suggested rewrite
                        <textarea id="maa_form_rewrite" class="text_pole" rows="2"></textarea>
                    </label>
                    <label>Thread (optional — groups linked contradictions)
                        <input id="maa_form_thread" class="text_pole" type="text" placeholder="e.g. water-temperature">
                    </label>
                    <label>Thread title (optional)
                        <input id="maa_form_thread_title" class="text_pole" type="text" placeholder="e.g. Water temperature">
                    </label>
                    <div class="maa_error" id="maa_form_error" hidden></div>
                    <button id="maa_form_add" class="menu_button">Add annotation</button>
                </div>
                <div class="maa_section"><span>Import / export (JSON)</span></div>
                <div class="maa_io">
                    <textarea id="maa_io_text" class="text_pole" rows="4" placeholder="Paste exported JSON here to import"></textarea>
                    <div class="maa_btnrow">
                        <button id="maa_export" class="menu_button">Export JSON</button>
                        <button id="maa_import" class="menu_button">Import pasted JSON</button>
                        <label class="menu_button maa_filelabel">Import file
                            <input id="maa_import_file" type="file" accept=".json,application/json" hidden>
                        </label>
                    </div>
                    <div class="maa_error" id="maa_io_error" hidden></div>
                </div>
            </div>
        </div>`;
    holder.appendChild(drawer);
    const panel = drawer.querySelector('#maa_panel');
    const toggle = drawer.querySelector('.drawer-toggle');
    toggle.addEventListener('click', () => doNavbarIconClick.call(toggle));
    panel.querySelector('.maa_panel_close').addEventListener('click', () => setPanelOpen(false));

    panel.querySelector('#maa_view_annotations').addEventListener('click', () => { panelView = 'annotations'; renderPanel(); });
    panel.querySelector('#maa_view_threads').addEventListener('click', () => { panelView = 'threads'; renderPanel(); });
    panel.querySelector('#maa_view_log').addEventListener('click', () => { panelView = 'log'; renderPanel(); });

    const typeSel = panel.querySelector('#maa_filter_type');
    const optAll = document.createElement('option');
    optAll.value = 'all'; optAll.textContent = 'All types';
    typeSel.appendChild(optAll);
    ISSUE_TYPES.forEach((t) => {
        const o = document.createElement('option');
        o.value = t; o.textContent = t;
        typeSel.appendChild(o);
    });
    const statusSel = panel.querySelector('#maa_filter_status');
    ['all', ...STATUSES].forEach((s) => {
        const o = document.createElement('option');
        o.value = s; o.textContent = s === 'all' ? 'All statuses' : s;
        statusSel.appendChild(o);
    });
    typeSel.addEventListener('change', () => { panelFilter.issueType = typeSel.value; renderPanel(); });
    statusSel.addEventListener('change', () => { panelFilter.status = statusSel.value; renderPanel(); });
    panel.querySelector('#maa_filter_thread').addEventListener('change', (e) => { panelFilter.threadId = e.target.value; renderPanel(); });

    const resSel = panel.querySelector('#maa_filter_resolution');
    ['all', ...RESOLUTION_TYPES].forEach((s) => {
        const o = document.createElement('option');
        o.value = s; o.textContent = s === 'all' ? 'All resolutions' : resolutionLabel(s);
        resSel.appendChild(o);
    });
    resSel.addEventListener('change', () => { logFilter.resolutionType = resSel.value; renderPanel(); });

    const formType = panel.querySelector('#maa_form_type');
    ISSUE_TYPES.forEach((t) => {
        const o = document.createElement('option');
        o.value = t; o.textContent = t;
        formType.appendChild(o);
    });
    const formSev = panel.querySelector('#maa_form_severity');
    SEVERITIES.forEach((s) => {
        const o = document.createElement('option');
        o.value = s; o.textContent = s;
        if (s === 'medium') o.selected = true;
        formSev.appendChild(o);
    });
    panel.querySelector('#maa_form_add').addEventListener('click', () => {
        const errEl = panel.querySelector('#maa_form_error');
        const msgSel = panel.querySelector('#maa_form_message');
        const result = apiAddAnnotation({
            messageIndex: Number(msgSel.value),
            quote: panel.querySelector('#maa_form_quote').value,
            issueType: formType.value,
            severity: formSev.value,
            whatsWrong: panel.querySelector('#maa_form_wrong').value,
            suggestedRewrite: panel.querySelector('#maa_form_rewrite').value,
            threadId: panel.querySelector('#maa_form_thread').value,
            threadTitle: panel.querySelector('#maa_form_thread_title').value,
        });
        if (!result.ok) {
            errEl.hidden = false;
            errEl.textContent = result.errors.join(' ');
            return;
        }
        errEl.hidden = true;
        panel.querySelector('#maa_form_quote').value = '';
        panel.querySelector('#maa_form_wrong').value = '';
        panel.querySelector('#maa_form_rewrite').value = '';
        panel.querySelector('#maa_form_thread').value = '';
        panel.querySelector('#maa_form_thread_title').value = '';
        if (window.toastr) window.toastr.success('Annotation added — line is now highlighted red.');
    });
    panel.querySelector('#maa_export').addEventListener('click', () => {
        const json = apiExportAnnotations();
        panel.querySelector('#maa_io_text').value = json;
        const blob = new Blob([json], { type: 'application/json' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `muse-ai-assist-${currentChatId()}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
    panel.querySelector('#maa_import').addEventListener('click', () => {
        const errEl = panel.querySelector('#maa_io_error');
        const result = apiImportAnnotations(panel.querySelector('#maa_io_text').value);
        if (!result.ok) {
            errEl.hidden = false;
            errEl.textContent = result.errors.join(' ');
            return;
        }
        errEl.hidden = false;
        errEl.textContent = `Imported ${result.imported} annotation(s).` +
            (result.errors.length ? ` Skipped ${result.errors.length}: ${result.errors.join(' ')}` : '');
        if (window.toastr) window.toastr.success(`Imported ${result.imported} annotation(s).`);
    });
    panel.querySelector('#maa_import_file').addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (!file) return;
        const text = await file.text();
        panel.querySelector('#maa_io_text').value = text;
        panel.querySelector('#maa_import').click();
        e.target.value = '';
    });
    renderPanel();
}

function setPanelOpen(open) {
    const drawer = document.getElementById('maa_drawer');
    if (!drawer) return;
    const toggle = drawer.querySelector('.drawer-toggle');
    const panel = drawer.querySelector('#maa_panel');
    const isOpen = panel && !panel.classList.contains('closedDrawer');
    if (open === isOpen) return;
    settings().panelOpen = open;
    save();
    doNavbarIconClick.call(toggle);
    if (open) renderPanel();
}

function openPanel() {
    setPanelOpen(true);
}

function messageLabel(mesId) {
    const m = chat()[mesId];
    if (!m) return `Msg ${mesId}`;
    const preview = String(m.mes || '').replace(/\s+/g, ' ').slice(0, 48);
    return `Msg ${mesId} — ${m.name || ''}: ${preview}`;
}

function resolutionLabel(type) {
    switch (type) {
        case 'fixed': return 'Fixed';
        case 'not-an-issue': return 'Not an issue';
        case 'custom': return 'Custom resolution';
        case 'dismissed': return 'Dismissed';
        default: return 'Resolved';
    }
}

function formatWhen(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString();
}

/** Jump-to-message button for a message number (used in rows/cards/log). */
function msgJumpButton(messageIndex, annotationId, label) {
    const b = document.createElement('button');
    b.className = 'maa-msg-jump';
    b.type = 'button';
    b.textContent = label || `Msg ${messageIndex}`;
    b.title = 'Click to jump to this message';
    b.addEventListener('click', (e) => {
        e.stopPropagation();
        jumpToMessage(messageIndex, annotationId);
    });
    return b;
}

/** Apply-fix button + inline confirm + Undo for one annotation. */
function buildFixControls(a, container) {
    const wrap = document.createElement('div');
    wrap.className = 'maa-fix';
    const check = apiCheckApplyFix(a.id);
    if (a.appliedFix) {
        const done = document.createElement('div');
        done.className = 'maa-fix-done';
        done.textContent = 'Fix applied — message updated. ';
        const undo = document.createElement('button');
        undo.className = 'menu_button';
        undo.type = 'button';
        undo.textContent = 'Undo fix';
        undo.addEventListener('click', (e) => {
            e.stopPropagation();
            const r = apiUndoFix(a.id);
            if (!r.ok) toast(r.reasonText || 'Undo failed.', 'error');
            else toast('Fix undone — message restored.', 'success');
        });
        done.appendChild(undo);
        wrap.appendChild(done);
        container.appendChild(wrap);
        return;
    }
    if (!a.suggestedRewrite) return;
    const applyBtn = document.createElement('button');
    applyBtn.className = 'menu_button';
    applyBtn.type = 'button';
    applyBtn.textContent = 'Apply fix';
    if (!check.canApply) {
        applyBtn.disabled = true;
        applyBtn.title = check.reasonText;
    }
    applyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        wrap.replaceChildren();
        const q = document.createElement('div');
        q.className = 'maa-confirm';
        q.textContent = `Replace “${trunc(a.quote, 60)}” with “${trunc(a.suggestedRewrite, 60)}” in Msg ${a.messageIndex}? Only that exact text changes.`;
        wrap.appendChild(q);
        const row = document.createElement('div');
        row.className = 'maa-row-btns';
        const yes = document.createElement('button');
        yes.className = 'menu_button';
        yes.type = 'button';
        yes.textContent = 'Apply';
        yes.addEventListener('click', (ev) => {
            ev.stopPropagation();
            const r = apiApplyFix(a.id);
            if (!r.ok) toast(r.reasonText || 'Fix could not be applied.', 'error');
            else toast('Fix applied — annotation resolved.', 'success');
        });
        const no = document.createElement('button');
        no.className = 'menu_button';
        no.type = 'button';
        no.textContent = 'Cancel';
        no.addEventListener('click', (ev) => {
            ev.stopPropagation();
            renderPanel();
        });
        row.appendChild(yes);
        row.appendChild(no);
        wrap.appendChild(row);
    });
    wrap.appendChild(applyBtn);
    if (!check.canApply) {
        const why = document.createElement('div');
        why.className = 'maa-fix-why';
        why.textContent = check.reasonText;
        wrap.appendChild(why);
    }
    container.appendChild(wrap);
}

/**
 * Inline resolve form (v1.1.1): ONE combined flow, not four radio
 * options each repeating the same reason prompt (the Dec 9 complaint:
 * "Not an issue" + "e.g. established by the character card" in the
 * label, the placeholder, and the required hint — three repeats of one
 * phrase). Two dropdowns: "Resolve as" (Fixed / Not an issue / Custom
 * resolution / Dismissed) and "Reason" (common preset reasons, relevant
 * ones first for the chosen type, plus "Write my own reason…" which
 * reveals the free-text field). A preset choice counts as the reason;
 * the custom choice requires typed text. No phrase is repeated across
 * label, placeholder, and hint.
 */
function buildResolveForm(a, container) {
    const form = document.createElement('div');
    form.className = 'maa-resolve-form';

    // "Resolve as" — one dropdown, short labels only, no hints.
    const typeLabel = document.createElement('label');
    typeLabel.className = 'maa-resolve-reason-label';
    typeLabel.textContent = 'Resolve as:';
    form.appendChild(typeLabel);
    const typeSel = document.createElement('select');
    typeSel.className = 'text_pole';
    for (const [value, label] of [
        ['fixed', 'Fixed'],
        ['not-an-issue', 'Not an issue'],
        ['custom', 'Custom resolution'],
        ['dismissed', 'Dismissed'],
    ]) {
        const opt = document.createElement('option');
        opt.value = value;
        opt.textContent = label;
        typeSel.appendChild(opt);
    }
    typeSel.value = 'fixed';
    form.appendChild(typeSel);

    // "Reason" — one dropdown of common preset reasons, relevant first.
    const reasonLabel = document.createElement('label');
    reasonLabel.className = 'maa-resolve-reason-label';
    reasonLabel.textContent = 'Reason:';
    form.appendChild(reasonLabel);
    const reasonSel = document.createElement('select');
    reasonSel.className = 'text_pole';
    const customReason = document.createElement('textarea');
    customReason.className = 'text_pole';
    customReason.rows = 2;
    customReason.placeholder = 'Say what was decided and why';
    customReason.hidden = true;

    function rebuildReasonOptions(keepCode) {
        const prev = keepCode || reasonSel.value;
        reasonSel.replaceChildren();
        for (const r of resolutionReasonsFor(typeSel.value)) {
            const opt = document.createElement('option');
            opt.value = r.code;
            opt.textContent = r.label;
            reasonSel.appendChild(opt);
        }
        const other = document.createElement('option');
        other.value = CUSTOM_REASON_CODE;
        other.textContent = 'Write my own reason…';
        reasonSel.appendChild(other);
        // Keep the previous pick when it is still listed; otherwise the
        // first relevant preset for the new type.
        reasonSel.value = [...reasonSel.options].some((o) => o.value === prev) ? prev : reasonSel.options[0].value;
        customReason.hidden = reasonSel.value !== CUSTOM_REASON_CODE;
    }
    rebuildReasonOptions();
    typeSel.addEventListener('change', () => rebuildReasonOptions());
    reasonSel.addEventListener('change', () => {
        customReason.hidden = reasonSel.value !== CUSTOM_REASON_CODE;
        if (!customReason.hidden) customReason.focus();
    });
    form.appendChild(reasonSel);
    form.appendChild(customReason);
    const err = document.createElement('div');
    err.className = 'maa_error';
    err.hidden = true;
    form.appendChild(err);
    const row = document.createElement('div');
    row.className = 'maa-row-btns';
    const confirm = document.createElement('button');
    confirm.className = 'menu_button';
    confirm.type = 'button';
    confirm.textContent = 'Confirm resolution';
    confirm.addEventListener('click', (e) => {
        e.stopPropagation();
        const code = reasonSel.value;
        let opts;
        if (code === CUSTOM_REASON_CODE) {
            const text = customReason.value.trim();
            if (!text) {
                err.hidden = false;
                err.textContent = 'Choose a reason, or write your own.';
                return;
            }
            opts = { resolutionType: typeSel.value, reason: text, reasonCode: CUSTOM_REASON_CODE };
        } else {
            // Preset: the code is the single source of truth; the stored
            // reason is the preset label, so it can never drift.
            opts = { resolutionType: typeSel.value, reason: presetReasonLabel(code), reasonCode: code };
        }
        const r = apiResolveAnnotation(a.id, opts);
        if (!r.ok) {
            err.hidden = false;
            err.textContent = r.errors.join(' ');
            return;
        }
        toast(`Resolved — ${resolutionLabel(typeSel.value)}.`, 'success');
    });
    const cancel = document.createElement('button');
    cancel.className = 'menu_button';
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', (e) => {
        e.stopPropagation();
        renderPanel();
    });
    row.appendChild(confirm);
    row.appendChild(cancel);
    form.appendChild(row);
    container.appendChild(form);
}

/**
 * One annotation row (flat list + thread cards). The whole row is
 * click-to-jump; buttons, links and form controls stop propagation.
 * No author name is ever shown — the reviewer is always Muse AI Assist.
 */
function buildAnnotationRow(a, { showThread = true } = {}) {
    const row = document.createElement('div');
    row.className = 'maa-row';
    row.dataset.maaId = a.id;
    row.tabIndex = 0;
    row.title = 'Click to jump to this message';
    row.addEventListener('click', (e) => {
        if (e.target.closest('button, a, input, textarea, select, label')) return;
        jumpToMessage(a.messageIndex, a.id);
    });
    row.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && e.target === row) jumpToMessage(a.messageIndex, a.id);
    });
    const state = annotationMatchState(a);
    const head = document.createElement('div');
    head.className = 'maa-row-head';
    head.textContent = `Msg ${a.messageIndex} · swipe ${a.swipe} · ${a.issueType} · ${a.severity} · ${a.status}` +
        (state === 'unmatched' ? ' · UNMATCHED' : state === 'other-swipe' ? ` · ON SWIPE ${a.swipe} (current ${currentSwipe(a.messageIndex)})` : state === 'deleted' ? ' · MESSAGE DELETED' : '');
    row.appendChild(head);
    const quote = document.createElement('div');
    quote.className = 'maa-row-quote';
    quote.textContent = `"${a.quote}"`;
    row.appendChild(quote);
    if (a.status === 'resolved') {
        const res = document.createElement('div');
        res.className = 'maa-row-resolution';
        res.textContent = `Resolved — ${resolutionLabel(a.resolutionType || '')}` +
            (a.resolutionReason ? `: ${a.resolutionReason}` : '') +
            (a.resolvedAt ? ` · ${formatWhen(a.resolvedAt)}` : '');
        row.appendChild(res);
        const orig = document.createElement('div');
        orig.className = 'maa-row-original';
        orig.textContent = `Original note (superseded by this resolution): ${a.whatsWrong}`;
        row.appendChild(orig);
    } else {
        const wrong = document.createElement('div');
        wrong.className = 'maa-row-wrong';
        wrong.textContent = a.whatsWrong;
        row.appendChild(wrong);
    }
    if (a.suggestedRewrite) {
        const sug = document.createElement('div');
        sug.className = 'maa-row-suggestion';
        sug.textContent = `Suggested rewrite: ${a.suggestedRewrite}`;
        row.appendChild(sug);
    }
    const targets = a.conflictsWith || [];
    if (targets.length) {
        const conf = document.createElement('div');
        conf.className = 'maa-row-conflicts';
        conf.textContent = targets.length === 1 ? 'Conflicts with ' : 'Conflict chain: ';
        const steps = [...targets].sort((x, y) => x.messageIndex - y.messageIndex);
        steps.forEach((t, i) => {
            if (i) conf.appendChild(document.createTextNode(' → '));
            conf.appendChild(msgJumpButton(t.messageIndex));
            const q = document.createElement('span');
            q.textContent = ` “${trunc(t.quote, 40)}”`;
            conf.appendChild(q);
        });
        row.appendChild(conf);
    }
    if (showThread && a.threadId) {
        const th = document.createElement('div');
        th.className = 'maa-row-thread';
        th.textContent = 'Thread: ';
        const b = document.createElement('button');
        b.className = 'maa-thread-link';
        b.type = 'button';
        b.textContent = a.threadTitle || a.threadId;
        b.addEventListener('click', (e) => {
            e.stopPropagation();
            panelView = 'threads';
            renderPanel();
            setTimeout(() => {
                const card = document.querySelector(`.maa-thread-card[data-thread-id="${CSS.escape(a.threadId)}"]`);
                if (card) {
                    card.scrollIntoView({ block: 'center' });
                    card.classList.add('maa-row-flash');
                    setTimeout(() => card.classList.remove('maa-row-flash'), 1500);
                }
            }, 100);
        });
        th.appendChild(b);
        row.appendChild(th);
    }
    if (a.status === 'open') buildFixControls(a, row);
    const btns = document.createElement('div');
    btns.className = 'maa-row-btns';
    if (a.status === 'open') {
        const resolveBtn = document.createElement('button');
        resolveBtn.className = 'menu_button';
        resolveBtn.textContent = 'Resolve…';
        resolveBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            const existing = row.querySelector('.maa-resolve-form');
            if (existing) { existing.remove(); return; }
            buildResolveForm(a, row);
        });
        btns.appendChild(resolveBtn);
    } else {
        const reopenBtn = document.createElement('button');
        reopenBtn.className = 'menu_button';
        reopenBtn.textContent = 'Reopen';
        reopenBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            apiReopenAnnotation(a.id);
        });
        btns.appendChild(reopenBtn);
    }
    const delBtn = document.createElement('button');
    delBtn.className = 'menu_button';
    delBtn.textContent = 'Delete';
    delBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        const existing = row.querySelector('.maa-delete-confirm');
        if (existing) { existing.remove(); return; }
        const conf = document.createElement('div');
        conf.className = 'maa-delete-confirm maa-confirm';
        conf.textContent = 'Delete this annotation permanently? ';
        const yes = document.createElement('button');
        yes.className = 'menu_button';
        yes.type = 'button';
        yes.textContent = 'Delete';
        yes.addEventListener('click', (ev) => {
            ev.stopPropagation();
            apiRemoveAnnotation(a.id);
        });
        const no = document.createElement('button');
        no.className = 'menu_button';
        no.type = 'button';
        no.textContent = 'Cancel';
        no.addEventListener('click', (ev) => {
            ev.stopPropagation();
            conf.remove();
        });
        conf.appendChild(yes);
        conf.appendChild(no);
        row.appendChild(conf);
    });
    btns.appendChild(delBtn);
    row.appendChild(btns);
    return row;
}

function renderDigest(panel, all) {
    const digestEl = panel.querySelector('#maa_digest');
    digestEl.replaceChildren();
    const threads = groupThreads(all);
    if (!threads.length) return;
    const title = document.createElement('div');
    title.className = 'maa_digest_title';
    title.textContent = 'Contradiction threads';
    digestEl.appendChild(title);
    for (const t of threads) {
        const line = document.createElement('button');
        line.className = 'maa_digest_line';
        line.type = 'button';
        const parts = Object.entries(t.byType)
            .map(([type, n]) => `${n} ${type}${n === 1 ? '' : 's'}`)
            .join(', ');
        line.textContent = t.resolved
            ? `${t.title} — all resolved (${t.total})`
            : `${t.title} — ${t.open} open${parts ? ` · ${parts}` : ''}`;
        line.title = 'Click to open this thread';
        line.addEventListener('click', () => {
            panelView = 'threads';
            renderPanel();
            setTimeout(() => {
                const card = document.querySelector(`.maa-thread-card[data-thread-id="${CSS.escape(t.threadId)}"]`);
                if (card) {
                    card.scrollIntoView({ block: 'center' });
                    card.classList.add('maa-row-flash');
                    setTimeout(() => card.classList.remove('maa-row-flash'), 1500);
                }
            }, 100);
        });
        digestEl.appendChild(line);
    }
}

function renderThreads(panel, all) {
    const el = panel.querySelector('#maa_threads');
    el.replaceChildren();
    const threads = groupThreads(all);
    if (!threads.length) {
        const empty = document.createElement('div');
        empty.className = 'maa_empty';
        empty.textContent = 'No threads yet. Set a thread on an annotation (panel form or API) to group linked contradictions.';
        el.appendChild(empty);
        return;
    }
    for (const t of threads) {
        const card = document.createElement('div');
        card.className = 'maa-thread-card';
        card.dataset.threadId = t.threadId;
        const head = document.createElement('div');
        head.className = 'maa-thread-head';
        head.textContent = `${t.title} — ${t.open} open / ${t.total} total`;
        card.appendChild(head);
        // Then vs Now timeline.
        const timeline = document.createElement('div');
        timeline.className = 'maa-thread-timeline';
        t.steps.forEach((s, i) => {
            if (i) {
                const arrow = document.createElement('span');
                arrow.className = 'maa-thread-arrow';
                arrow.textContent = ' → ';
                timeline.appendChild(arrow);
            }
            const step = document.createElement('span');
            step.className = 'maa-thread-step' + (s.self ? ' maa-thread-step-self' : '');
            step.appendChild(msgJumpButton(s.messageIndex, s.self ? s.annotationId : undefined));
            const q = document.createElement('span');
            // Thread cards show only the message number + quote: "(this
            // line)" is meaningless here because a card holds several
            // annotations (Dec 2026: it appeared on two steps at once).
            q.textContent = ` “${trunc(s.quote, 48)}”`;
            step.appendChild(q);
            timeline.appendChild(step);
        });
        card.appendChild(timeline);
        for (const a of t.annotations) {
            card.appendChild(buildAnnotationRow(a, { showThread: false }));
        }
        el.appendChild(card);
    }
}

function renderLog(panel, all) {
    const el = panel.querySelector('#maa_log');
    el.replaceChildren();
    let entries = decisionLog(all);
    if (logFilter.resolutionType !== 'all') {
        entries = entries.filter((a) => (a.resolutionType || '') === logFilter.resolutionType);
    }
    if (!entries.length) {
        const empty = document.createElement('div');
        empty.className = 'maa_empty';
        empty.textContent = all.some((a) => a.status === 'resolved')
            ? 'No decisions match this filter.'
            : 'No decisions yet. Resolve an annotation and the decision — what was decided, why, when — is logged here.';
        el.appendChild(empty);
        return;
    }
    for (const a of entries) {
        const row = document.createElement('div');
        row.className = 'maa-row maa-log-row';
        row.dataset.maaId = a.id;
        row.tabIndex = 0;
        row.title = 'Click to jump to this message';
        row.addEventListener('click', (e) => {
            if (e.target.closest('button, a, input, textarea, select, label')) return;
            jumpToMessage(a.messageIndex, a.id);
        });
        const head = document.createElement('div');
        head.className = 'maa-row-head';
        head.textContent = `Msg ${a.messageIndex} · ${resolutionLabel(a.resolutionType || '')} · ${formatWhen(a.resolvedAt)}`;
        row.appendChild(head);
        const quote = document.createElement('div');
        quote.className = 'maa-row-quote';
        quote.textContent = `"${a.quote}"`;
        row.appendChild(quote);
        const reason = document.createElement('div');
        reason.className = 'maa-row-resolution';
        reason.textContent = a.resolutionReason || '(no reason recorded)';
        row.appendChild(reason);
        const btns = document.createElement('div');
        btns.className = 'maa-row-btns';
        const reopenBtn = document.createElement('button');
        reopenBtn.className = 'menu_button';
        reopenBtn.textContent = 'Reopen';
        reopenBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            apiReopenAnnotation(a.id);
        });
        btns.appendChild(reopenBtn);
        row.appendChild(btns);
        el.appendChild(row);
    }
}

function renderPanel() {
    const panel = document.getElementById('maa_panel');
    if (!panel) return;
    const statusEl = panel.querySelector('#maa_status');
    const listEl = panel.querySelector('#maa_list');
    const threadsEl = panel.querySelector('#maa_threads');
    const logEl = panel.querySelector('#maa_log');
    const msgSel = panel.querySelector('#maa_form_message');
    const threadSel = panel.querySelector('#maa_filter_thread');
    const all = sortAnnotations(chatAnnotations());
    const shown = filterAnnotations(all, panelFilter);
    const openCount = all.filter((a) => a.status === 'open').length;
    const decidedCount = all.filter((a) => a.status === 'resolved').length;
    const unmatched = all.filter((a) => annotationMatchState(a) === 'unmatched').length;
    const deleted = all.filter((a) => annotationMatchState(a) === 'deleted').length;
    const threadCount = groupThreads(all).length;
    statusEl.textContent = chat().length === 0
        ? 'No chat open.'
        : `${all.length} annotation(s) in this chat · ${openCount} open · ${decidedCount} decided` +
          (threadCount ? ` · ${threadCount} thread(s)` : '') +
          (unmatched ? ` · ${unmatched} unmatched (quote not found verbatim)` : '') +
          (deleted ? ` · ${deleted} on deleted messages` : '') + '.';

    // View toggle state.
    panel.querySelector('#maa_view_annotations').classList.toggle('maa_view_active', panelView === 'annotations');
    panel.querySelector('#maa_view_threads').classList.toggle('maa_view_active', panelView === 'threads');
    panel.querySelector('#maa_view_log').classList.toggle('maa_view_active', panelView === 'log');
    listEl.hidden = panelView !== 'annotations';
    threadsEl.hidden = panelView !== 'threads';
    logEl.hidden = panelView !== 'log';
    panel.querySelector('#maa_log_filter_wrap').hidden = panelView !== 'log';
    panel.querySelector('.maa_filters').hidden = panelView === 'log';

    renderDigest(panel, all);

    // Message picker (rebuilt each render; preserves selection).
    const prevSel = msgSel.value;
    msgSel.replaceChildren();
    chat().forEach((m, i) => {
        const o = document.createElement('option');
        o.value = String(i);
        o.textContent = messageLabel(i);
        msgSel.appendChild(o);
    });
    if (prevSel !== '' && [...msgSel.options].some((o) => o.value === prevSel)) msgSel.value = prevSel;

    // Thread filter options (rebuilt each render; preserves selection).
    const prevThread = threadSel.value;
    threadSel.replaceChildren();
    const tAll = document.createElement('option');
    tAll.value = 'all'; tAll.textContent = 'All threads';
    threadSel.appendChild(tAll);
    for (const t of groupThreads(all)) {
        const o = document.createElement('option');
        o.value = t.threadId; o.textContent = t.title;
        threadSel.appendChild(o);
    }
    if (prevThread && [...threadSel.options].some((o) => o.value === prevThread)) threadSel.value = prevThread;
    else panelFilter.threadId = 'all';

    listEl.replaceChildren();
    // Empty the inactive containers too: with the [hidden] rule above
    // this is belt-and-suspenders, so a view switch can never show
    // stale cards from the previous view.
    threadsEl.replaceChildren();
    logEl.replaceChildren();
    if (panelView === 'annotations') {
        if (!shown.length) {
            const empty = document.createElement('div');
            empty.className = 'maa_empty';
            empty.textContent = all.length ? 'No annotations match this filter.' : 'No annotations yet. Add one below, or use window.MuseAIAssist from the console.';
            listEl.appendChild(empty);
        } else {
            for (const a of shown) listEl.appendChild(buildAnnotationRow(a));
        }
    }
    if (panelView === 'threads') renderThreads(panel, all);
    if (panelView === 'log') renderLog(panel, all);
}

// ---------- Settings drawer block ----------

function renderSettings() {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container || document.getElementById('maa_settings_block')) return;
    const s = settings();
    const block = document.createElement('div');
    block.id = 'maa_settings_block';
    block.classList.add('maa_settings');
    block.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Muse AI Assist</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="maa_body">
                    <p class="maa_hint">Review this chat: mark contradictory lines red, with what is wrong + a suggested rewrite on hover. Nothing changes except by your own click on Apply fix.</p>
                    <label class="checkbox_label"><input type="checkbox" id="maa_enabled" ${s.enabled ? 'checked' : ''}><span>Enabled (red highlights on)</span></label>
                    <div class="maa_btnrow">
                        <button id="maa_open_panel" class="menu_button">Muse AI Assist panel</button>
                        <button id="maa_copy_api" class="menu_button" type="button">Copy API example</button>
                    </div>
                    <div class="maa_statusrow"><div id="maa_settings_status" class="maa_status"></div></div>
                    <p class="maa_hint maa_muted">Full guide: README.md in the extension folder.</p>
                </div>
            </div>
        </div>`;
    container.appendChild(block);
    block.querySelector('#maa_copy_api').addEventListener('click', async (e) => {
        // No code block lives in the drawer (Dec 2026: a horizontal-scroll
        // code line was unreadable at drawer width). The API example is a
        // copy button instead; the full guide is in README.md.
        const btn = e.currentTarget;
        const example = `MuseAIAssist.addAnnotation({messageIndex: 0, quote: '...', issueType: 'contradiction', whatsWrong: '...', suggestedRewrite: '...'})`;
        try {
            await navigator.clipboard.writeText(example);
        } catch {
            const ta = document.createElement('textarea');
            ta.value = example;
            document.body.appendChild(ta);
            ta.select();
            document.execCommand('copy');
            ta.remove();
        }
        const old = btn.textContent;
        btn.textContent = 'Copied ✓';
        btn.disabled = true;
        setTimeout(() => { btn.textContent = old; btn.disabled = false; }, 2000);
    });
    block.querySelector('#maa_enabled').addEventListener('change', (e) => {
        settings().enabled = e.target.checked;
        save();
        if (e.target.checked) applyHighlights();
        else document.querySelectorAll('.maa-highlight, .maa-conflict-badge').forEach((el) => {
            if (el.classList.contains('maa-highlight')) el.replaceWith(document.createTextNode(el.textContent));
            else el.remove();
        });
    });
    block.querySelector('#maa_open_panel').addEventListener('click', openPanel);
    updateSettingsStatus();
}

function updateSettingsStatus() {
    const el = document.getElementById('maa_settings_status');
    if (!el) return;
    const all = chatAnnotations();
    el.textContent = `v${MAA_VERSION} · ${all.length} annotation(s) in this chat (${all.filter((a) => a.status === 'open').length} open).`;
}

// ---------- Public API (window.MuseAIAssist) ----------

function refreshAll() {
    applyHighlights();
    renderPanel();
    updateSettingsStatus();
}

function apiAddAnnotation(input) {
    const withChat = { ...(input || {}), chatId: (input && input.chatId) || currentChatId() };
    const v = validateAnnotationInput(withChat);
    if (!v.ok) return { ok: false, errors: v.errors, annotation: null };
    const store = settings();
    if (!addToStore(store, v.annotation)) {
        return { ok: false, errors: [`annotation id ${v.annotation.id} already exists in this chat`], annotation: null };
    }
    save();
    refreshAll();
    return { ok: true, errors: [], annotation: v.annotation };
}

function apiListAnnotations(chatId) {
    return sortAnnotations(getChatAnnotations(settings(), chatId || currentChatId()));
}

/** Shared Apply-fix core: edit the stored message text via ST's own edit path. */
function editMessageText(mesId, newText) {
    const m = chat()[mesId];
    if (!m) return false;
    m.mes = newText;
    if (m.swipe_id !== undefined) {
        if (!Array.isArray(m.swipes)) m.swipes = [];
        m.swipes[m.swipe_id] = newText;
    }
    const ctx = getContext();
    if (ctx.chatMetadata) ctx.chatMetadata.tainted = true;
    updateMessageBlock(mesId, m);
    eventSource.emit(event_types.MESSAGE_EDITED, mesId);
    if (event_types.MESSAGE_UPDATED) eventSource.emit(event_types.MESSAGE_UPDATED, mesId);
    ctx.saveChat();
    return true;
}

function apiCheckApplyFix(id, chatId) {
    const a = findAnnotation(settings(), chatId || currentChatId(), id);
    if (!a) return { canApply: false, reason: 'annotation-not-found', reasonText: applyFixReasonText('annotation-not-found') };
    const m = chat()[a.messageIndex];
    const check = checkApplyFix({
        rawText: m ? String(m.mes ?? '') : '',
        renderedText: renderedMessageText(a.messageIndex),
        quote: a.quote,
        suggestedRewrite: a.suggestedRewrite,
        messageExists: !!m,
    });
    return { ...check, reasonText: check.canApply ? '' : applyFixReasonText(check.reason) };
}

function apiApplyFix(id, chatId) {
    const cid = chatId || currentChatId();
    const a = findAnnotation(settings(), cid, id);
    if (!a) return { ok: false, reason: 'annotation-not-found', reasonText: applyFixReasonText('annotation-not-found'), annotation: null };
    const check = apiCheckApplyFix(id, cid);
    if (!check.canApply) return { ok: false, reason: check.reason, reasonText: check.reasonText, annotation: null };
    const m = chat()[a.messageIndex];
    const raw = String(m.mes ?? '');
    const res = applyFixToText(raw, a.quote, a.suggestedRewrite);
    if (!res.ok) return { ok: false, reason: res.reason, reasonText: applyFixReasonText(res.reason), annotation: null };
    // Record the undo snapshot BEFORE mutating, so a failure after the
    // edit can never leave a fix without its undo.
    const previousText = raw;
    if (!editMessageText(a.messageIndex, res.newText)) {
        return { ok: false, reason: 'message-no-longer-exists', reasonText: applyFixReasonText('message-no-longer-exists'), annotation: null };
    }
    recordAppliedFix(a, { previousText, fixedText: res.newText, replacement: a.suggestedRewrite });
    a.resolutionType = 'fixed';
    a.resolutionReason = `Applied suggested rewrite: replaced “${trunc(a.quote, 60)}” with “${trunc(a.suggestedRewrite, 60)}”.`;
    a.resolvedAt = new Date().toISOString();
    save();
    refreshAll();
    return { ok: true, reason: '', reasonText: '', annotation: a };
}

function apiUndoFix(id, chatId) {
    const cid = chatId || currentChatId();
    const a = findAnnotation(settings(), cid, id);
    if (!a) return { ok: false, reason: 'annotation-not-found', reasonText: applyFixReasonText('annotation-not-found'), annotation: null };
    if (!a.appliedFix) return { ok: false, reason: 'no-fix-to-undo', reasonText: applyFixReasonText('no-fix-to-undo'), annotation: null };
    const m = chat()[a.messageIndex];
    if (!m) return { ok: false, reason: 'message-no-longer-exists', reasonText: applyFixReasonText('message-no-longer-exists'), annotation: null };
    const raw = String(m.mes ?? '');
    if (raw !== a.appliedFix.fixedText) {
        return { ok: false, reason: 'message-changed-since-fix', reasonText: applyFixReasonText('message-changed-since-fix'), annotation: null };
    }
    if (!editMessageText(a.messageIndex, a.appliedFix.previousText)) {
        return { ok: false, reason: 'message-no-longer-exists', reasonText: applyFixReasonText('message-no-longer-exists'), annotation: null };
    }
    clearAppliedFix(a);
    save();
    refreshAll();
    return { ok: true, reason: '', reasonText: '', annotation: a };
}

function apiUpdateAnnotation(id, patch, chatId) {
    const cid = chatId || currentChatId();
    const store = settings();
    const existing = findAnnotation(store, cid, id);
    if (!existing) return { ok: false, errors: [`annotation ${id} not found in this chat`], annotation: null };
    const allowed = ['issueType', 'severity', 'whatsWrong', 'suggestedRewrite', 'threadId', 'threadTitle', 'conflictsWith', 'createdBy'];
    const merged = { ...existing };
    for (const key of allowed) {
        if (patch && patch[key] !== undefined) merged[key] = patch[key];
    }
    const v = validateAnnotationInput(merged);
    if (!v.ok) return { ok: false, errors: v.errors, annotation: null };
    const list = getChatAnnotations(store, cid);
    const i = list.findIndex((x) => x.id === id);
    list[i] = v.annotation;
    save();
    refreshAll();
    return { ok: true, errors: [], annotation: v.annotation };
}

function apiResolveAnnotation(id, options, chatId) {
    const cid = chatId || currentChatId();
    const r = resolveInStore(settings(), cid, id, options || {});
    if (!r.ok) return { ok: false, errors: r.errors, annotation: null };
    save();
    refreshAll();
    return { ok: true, errors: [], annotation: r.annotation };
}

function apiReopenAnnotation(id, chatId) {
    const a = reopenInStore(settings(), chatId || currentChatId(), id);
    if (a) { save(); refreshAll(); }
    return a;
}

function apiRemoveAnnotation(id, chatId) {
    const cid = chatId || currentChatId();
    const ok = removeFromStore(settings(), cid, id);
    if (ok) { save(); refreshAll(); }
    return ok;
}

function apiExportAnnotations(chatId) {
    return exportAnnotations(apiListAnnotations(chatId));
}

function apiImportAnnotations(jsonText, chatId) {
    const cid = chatId || currentChatId();
    const parsed = parseImportedAnnotations(jsonText);
    if (!parsed.ok) return { ok: false, imported: 0, errors: parsed.errors };
    const store = settings();
    let imported = 0;
    const errors = [...parsed.errors];
    for (const a of parsed.annotations) {
        const ann = { ...a, chatId: cid };
        if (addToStore(store, ann)) imported++;
        else errors.push(`item ${ann.id}: already exists in this chat`);
    }
    if (imported) save();
    refreshAll();
    return { ok: true, imported, errors };
}

function buildApi() {
    window.MuseAIAssist = {
        version: MAA_VERSION,
        addAnnotation: apiAddAnnotation,
        listAnnotations: apiListAnnotations,
        getAnnotation(id, chatId) {
            return findAnnotation(settings(), chatId || currentChatId(), id);
        },
        updateAnnotation: apiUpdateAnnotation,
        removeAnnotation: apiRemoveAnnotation,
        resolveAnnotation: apiResolveAnnotation,
        reopenAnnotation: apiReopenAnnotation,
        applyFix: apiApplyFix,
        undoFix: apiUndoFix,
        checkApplyFix: apiCheckApplyFix,
        listThreads(chatId) {
            return groupThreads(apiListAnnotations(chatId));
        },
        threadDigest(chatId) {
            return threadDigest(apiListAnnotations(chatId));
        },
        decisionLog(chatId) {
            return decisionLog(apiListAnnotations(chatId));
        },
        jumpToMessage,
        currentChatId,
        getMessageText(messageIndex) {
            const m = chat()[messageIndex];
            return m ? String(m.mes ?? '') : null;
        },
        /**
         * Test-only: append a synthetic system message to the current
         * chat (for Apply-fix testing — never used on real content).
         * Returns { ok, messageIndex } or { ok: false, errors }.
         */
        async addTestMessage(text) {
            if (typeof text !== 'string' || !text.trim()) {
                return { ok: false, errors: ['text must be a non-empty string'], messageIndex: -1 };
            }
            const mes = {
                name: '',
                mes: text,
                send_date: Date.now(),
                is_user: false,
                is_system: true,
                extra: { maa_test_message: true },
            };
            const c = chat();
            c.push(mes);
            const messageIndex = c.length - 1;
            try {
                addOneMessage(mes);
            } catch (e) {
                c.pop();
                return { ok: false, errors: [`could not render test message: ${e.message}`], messageIndex: -1 };
            }
            const ctx = getContext();
            if (ctx.chatMetadata) ctx.chatMetadata.tainted = true;
            // Await the save: callers (and a later reload) must see the
            // message on disk, not just in memory.
            await ctx.saveChat();
            scheduleHighlight();
            renderPanel();
            return { ok: true, errors: [], messageIndex };
        },
        /**
         * Test-only: remove a message previously created by
         * addTestMessage. Refuses any message that is not a test
         * message, so real content can never be deleted through it.
         */
        async removeTestMessage(messageIndex) {
            const m = chat()[messageIndex];
            if (!m || !m.extra || m.extra.maa_test_message !== true) return false;
            const before = chat().length;
            await getContext().deleteMessage(messageIndex, undefined, false);
            // deleteMessage only schedules a DEBOUNCED save, and a later
            // saveChat cancels it — so a delete could vanish from the
            // file if the driver reloaded quickly (Dec 2026: two test
            // messages survived in the Assistant chat file across runs).
            // Force an immediate, awaited save so the deletion is
            // durable before this returns.
            await getContext().saveChat();
            scheduleHighlight();
            renderPanel();
            updateSettingsStatus();
            // deleteMessage returns nothing — success is the chat shrinking by one.
            return chat().length === before - 1;
        },
        exportAnnotations: apiExportAnnotations,
        importAnnotations: apiImportAnnotations,
        openPanel,
        refreshHighlights: applyHighlights,
        annotationKey,
        escapeHtml,
    };
}

// ---------- Events / init ----------

function bindEvents() {
    eventSource.on(event_types.CHAT_CHANGED, () => {
        renderPanel();
        updateSettingsStatus();
        scheduleHighlight();
        setTimeout(applyHighlights, 800); // render may lag the event
        observeChat();
    });
    const rerender = () => { scheduleHighlight(); renderPanel(); updateSettingsStatus(); };
    eventSource.on(event_types.MESSAGE_RECEIVED, rerender);
    eventSource.on(event_types.MESSAGE_SENT, rerender);
    eventSource.on(event_types.MESSAGE_EDITED, rerender);
    eventSource.on(event_types.MESSAGE_DELETED, rerender);
    eventSource.on(event_types.MESSAGE_SWIPED, rerender);
}

// Safety net for cold load (bug found Dec 9, CDP run 5): the chat can
// finish loading BEFORE this extension's init binds events, so
// CHAT_CHANGED never fires for it and the single init-time pass can
// race the message render — leaving zero highlights until the next
// chat event. A childList-only observer on #chat re-applies highlights
// whenever message nodes are added/removed; subtree is off on purpose,
// so the span-wrapping inside .mes_text never re-triggers it.
let chatObserver = null;
function observeChat() {
    const chatEl = document.getElementById('chat');
    if (!chatEl || chatObserver) return;
    chatObserver = new MutationObserver(() => scheduleHighlight());
    chatObserver.observe(chatEl, { childList: true });
}

export function init() {
    // API first: buildPanel() renders synchronously during init, and
    // the render path must never run before window.MuseAIAssist exists
    // (Dec 2026 bug: a render-time window.MuseAIAssist call threw
    // during init, buildApi never ran, and the extension stayed dead
    // after every reload that had annotations). The render code now
    // also calls the internal api* functions directly, so both layers
    // guard the same failure.
    buildApi();
    renderSettings();
    buildPanel();
    bindTooltip();
    bindEvents();
    observeChat();
    scheduleHighlight();
    setTimeout(applyHighlights, 800); // cold load: chat may render after the first pass
    setTimeout(applyHighlights, 2000);
    if (settings().panelOpen) setTimeout(() => setPanelOpen(true), 500);
    console.log(LOG, `active v${MAA_VERSION}: red-line review highlights + threads + Apply fix + decision log. Muse AIs: read README.md in this folder first.`);
}
