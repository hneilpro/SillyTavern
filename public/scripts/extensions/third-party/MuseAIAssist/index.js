// Muse AI Assist v1.0.0 — review a roleplay story and mark lines that are
// contradictory or need editing. Marked lines are highlighted RED in the
// chat messages themselves; hover shows what's wrong + a suggested
// rewording. Message text is NEVER modified — the highlight is a DOM
// overlay only, and annotations live in extension settings per chat.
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
// Safety rules (non-negotiable): never edit/delete/create chats from here,
// never modify message text, never paste verbatim real-chat text into
// code/tests/docs — use synthetic examples only (see README.md).
import { getContext } from '../../../extensions.js';
import { eventSource, event_types, doNavbarIconClick, saveSettings } from '../../../../script.js';
import {
    MAA_VERSION, ISSUE_TYPES, SEVERITIES, STATUSES, annotationKey,
    validateAnnotationInput, findQuote, escapeHtml, exportAnnotations,
    parseImportedAnnotations, filterAnnotations, sortAnnotations,
    getChatAnnotations, addToStore, removeFromStore, findAnnotation,
    setAnnotationStatus,
} from './maa-core.js?v=1.0.0';

const MODULE = 'muse_ai_assist';
const LOG = '[MuseAIAssist]';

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
 * as displayed (markdown markers stripped by rendering). Returns true
 * when the quote was found and wrapped, false when unmatched.
 */
function highlightQuoteInElement(textEl, quote, annotationId) {
    const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.parentElement && n.parentElement.closest('.maa-highlight'))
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
        const walker = document.createTreeWalker(textEl, NodeFilter.SHOW_TEXT);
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
            if (highlightQuoteInElement(textEl, a.quote, a.id)) wrapped.push(hit);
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

function isMatched(a) {
    return findQuote(renderedMessageText(a.messageIndex), a.quote) !== null;
}

// ---------- Tooltip ----------

let tooltipEl = null;
function ensureTooltip() {
    if (tooltipEl) return tooltipEl;
    tooltipEl = document.createElement('div');
    tooltipEl.id = 'maa-tooltip';
    tooltipEl.hidden = true;
    document.body.appendChild(tooltipEl);
    return tooltipEl;
}

function showTooltip(annotation, x, y) {
    const tip = ensureTooltip();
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
    const hint = document.createElement('div');
    hint.className = 'maa-tip-hint';
    hint.textContent = 'Click to open in the Muse AI Assist panel';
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

function hideTooltip() {
    if (tooltipEl) tooltipEl.hidden = true;
}

function bindTooltip() {
    const chatEl = document.getElementById('chat');
    if (!chatEl || chatEl.dataset.maaBound) return;
    chatEl.dataset.maaBound = '1';
    chatEl.addEventListener('mouseover', (e) => {
        const hl = e.target.closest ? e.target.closest('.maa-highlight') : null;
        if (!hl) { hideTooltip(); return; }
        const a = findAnnotation(settings(), currentChatId(), hl.dataset.maaId);
        if (!a) { hideTooltip(); return; }
        showTooltip(a, e.clientX, e.clientY);
    });
    chatEl.addEventListener('mousemove', (e) => {
        if (tooltipEl && !tooltipEl.hidden) {
            const hl = e.target.closest ? e.target.closest('.maa-highlight') : null;
            if (!hl) { hideTooltip(); return; }
            const a = findAnnotation(settings(), currentChatId(), hl.dataset.maaId);
            if (a) showTooltip(a, e.clientX, e.clientY);
            else hideTooltip();
        }
    });
    chatEl.addEventListener('mouseout', (e) => {
        const hl = e.target.closest ? e.target.closest('.maa-highlight') : null;
        if (hl && !(e.relatedTarget && e.relatedTarget.closest && e.relatedTarget.closest('.maa-highlight'))) hideTooltip();
    });
    chatEl.addEventListener('click', (e) => {
        const hl = e.target.closest ? e.target.closest('.maa-highlight') : null;
        if (!hl) return;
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
    chatEl.addEventListener('mouseleave', hideTooltip);
}

// ---------- Panel (native right drawer, Consistent Story pattern) ----------

let panelFilter = { issueType: 'all', status: 'all' };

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
                <p class="maa_intro">Review lines in this chat: mark what is contradictory or needs editing. Highlights are red in the messages; hover shows the issue + suggested rewrite. How Muse AIs use this — see README.md in the extension folder.</p>
                <div class="maa_status" id="maa_status"></div>
                <div class="maa_filters">
                    <label>Type <select id="maa_filter_type" class="text_pole widthNatural"></select></label>
                    <label>Status <select id="maa_filter_status" class="text_pole widthNatural"></select></label>
                </div>
                <div id="maa_list" class="maa_list"></div>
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
        const result = window.MuseAIAssist.addAnnotation({
            messageIndex: Number(msgSel.value),
            quote: panel.querySelector('#maa_form_quote').value,
            issueType: formType.value,
            severity: formSev.value,
            whatsWrong: panel.querySelector('#maa_form_wrong').value,
            suggestedRewrite: panel.querySelector('#maa_form_rewrite').value,
            createdBy: 'user',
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
        if (window.toastr) window.toastr.success('Annotation added — line is now highlighted red.');
    });
    panel.querySelector('#maa_export').addEventListener('click', () => {
        const json = window.MuseAIAssist.exportAnnotations();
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
        const result = window.MuseAIAssist.importAnnotations(panel.querySelector('#maa_io_text').value);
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

function renderPanel() {
    const panel = document.getElementById('maa_panel');
    if (!panel) return;
    const statusEl = panel.querySelector('#maa_status');
    const listEl = panel.querySelector('#maa_list');
    const msgSel = panel.querySelector('#maa_form_message');
    const all = sortAnnotations(chatAnnotations());
    const shown = filterAnnotations(all, panelFilter);
    const openCount = all.filter((a) => a.status === 'open').length;
    const unmatched = all.filter((a) => !isMatched(a)).length;
    statusEl.textContent = chat().length === 0
        ? 'No chat open.'
        : `${all.length} annotation(s) in this chat · ${openCount} open` +
          (unmatched ? ` · ${unmatched} unmatched (quote not found verbatim)` : '') + '.';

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

    listEl.replaceChildren();
    if (!shown.length) {
        const empty = document.createElement('div');
        empty.className = 'maa_empty';
        empty.textContent = all.length ? 'No annotations match this filter.' : 'No annotations yet. Add one below, or use window.MuseAIAssist from the console.';
        listEl.appendChild(empty);
        return;
    }
    for (const a of shown) {
        const row = document.createElement('div');
        row.className = 'maa-row';
        row.dataset.maaId = a.id;
        const head = document.createElement('div');
        head.className = 'maa-row-head';
        const matched = isMatched(a);
        head.textContent = `Msg ${a.messageIndex} · swipe ${a.swipe} · ${a.issueType} · ${a.severity} · ${a.status}` +
            (matched ? '' : ' · UNMATCHED');
        row.appendChild(head);
        const quote = document.createElement('div');
        quote.className = 'maa-row-quote';
        quote.textContent = `"${a.quote}"`;
        row.appendChild(quote);
        const wrong = document.createElement('div');
        wrong.className = 'maa-row-wrong';
        wrong.textContent = a.whatsWrong;
        row.appendChild(wrong);
        if (a.suggestedRewrite) {
            const sug = document.createElement('div');
            sug.className = 'maa-row-suggestion';
            sug.textContent = `Suggested rewrite: ${a.suggestedRewrite}`;
            row.appendChild(sug);
        }
        const meta = document.createElement('div');
        meta.className = 'maa-row-meta';
        meta.textContent = `by ${a.createdBy} · ${a.createdAt}`;
        row.appendChild(meta);
        const btns = document.createElement('div');
        btns.className = 'maa-row-btns';
        const toggleBtn = document.createElement('button');
        toggleBtn.className = 'menu_button';
        toggleBtn.textContent = a.status === 'open' ? 'Resolve' : 'Reopen';
        toggleBtn.addEventListener('click', () => {
            if (a.status === 'open') window.MuseAIAssist.resolveAnnotation(a.id);
            else window.MuseAIAssist.reopenAnnotation(a.id);
        });
        btns.appendChild(toggleBtn);
        const delBtn = document.createElement('button');
        delBtn.className = 'menu_button';
        delBtn.textContent = 'Dismiss';
        delBtn.addEventListener('click', () => window.MuseAIAssist.removeAnnotation(a.id));
        btns.appendChild(delBtn);
        row.appendChild(btns);
        listEl.appendChild(row);
    }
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
                    <p class="maa_hint">Review this chat: mark contradictory lines red, with what is wrong + a suggested rewrite on hover. Message text is never changed.</p>
                    <p class="maa_hint"><b>How Muse AIs use this — see README.md</b> in the extension folder (UI path, window.MuseAIAssist API, JSON import).</p>
                    <code class="maa_code">MuseAIAssist.addAnnotation({messageIndex, quote, issueType, whatsWrong, suggestedRewrite})</code>
                    <label class="checkbox_label"><input type="checkbox" id="maa_enabled" ${s.enabled ? 'checked' : ''}><span>Enabled (red highlights on)</span></label>
                    <div class="maa_btnrow">
                        <button id="maa_open_panel" class="menu_button">Muse AI Assist panel</button>
                    </div>
                    <div class="maa_statusrow"><div id="maa_settings_status" class="maa_status"></div></div>
                </div>
            </div>
        </div>`;
    container.appendChild(block);
    block.querySelector('#maa_enabled').addEventListener('change', (e) => {
        settings().enabled = e.target.checked;
        save();
        if (e.target.checked) applyHighlights();
        else document.querySelectorAll('.maa-highlight').forEach((el) => el.replaceWith(document.createTextNode(el.textContent)));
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

function buildApi() {
    window.MuseAIAssist = {
        version: MAA_VERSION,
        addAnnotation: apiAddAnnotation,
        listAnnotations: apiListAnnotations,
        getAnnotation(id, chatId) {
            return findAnnotation(settings(), chatId || currentChatId(), id);
        },
        removeAnnotation(id, chatId) {
            const cid = chatId || currentChatId();
            const ok = removeFromStore(settings(), cid, id);
            if (ok) { save(); refreshAll(); }
            return ok;
        },
        resolveAnnotation(id, chatId) {
            const a = setAnnotationStatus(settings(), chatId || currentChatId(), id, 'resolved');
            if (a) { save(); refreshAll(); }
            return a;
        },
        reopenAnnotation(id, chatId) {
            const a = setAnnotationStatus(settings(), chatId || currentChatId(), id, 'open');
            if (a) { save(); refreshAll(); }
            return a;
        },
        exportAnnotations(chatId) {
            return exportAnnotations(apiListAnnotations(chatId));
        },
        importAnnotations(jsonText, chatId) {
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
        },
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
    renderSettings();
    buildPanel();
    bindTooltip();
    bindEvents();
    buildApi();
    observeChat();
    scheduleHighlight();
    setTimeout(applyHighlights, 800); // cold load: chat may render after the first pass
    setTimeout(applyHighlights, 2000);
    if (settings().panelOpen) setTimeout(() => setPanelOpen(true), 500);
    console.log(LOG, `active v${MAA_VERSION}: red-line review highlights + window.MuseAIAssist API. Muse AIs: read README.md in this folder first.`);
}
