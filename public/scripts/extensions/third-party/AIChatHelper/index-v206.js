import { getContext } from '../../../extensions.js';
import { eventSource, event_types } from '../../../../script.js';
import { callGenericPopup, POPUP_TYPE } from '../../../popup.js';
import { getProviderUrl, formatExportMessage, selectTail, buildContextFile, buildPrompt, buildInlinePrompt, buildFileName, sanitizeFilenamePart, resolveBudget, PROMPT_PRESETS, getPreset, resolvePresetId, rephraseExplicitForExternalAI, rewritePromptForExternalAI, buildSpeakerMap, stripInternalThoughts } from './ai-core-v200.js';
// v2.0.5: hashText / toast / setStatus now come from the shared helpers
// (public/scripts/extensions/ext-utils-v100.js) instead of local
// copies — same behaviour, one copy for all three extensions.
import { hashText, createToast, makeSetStatus } from '../../ext-utils-v100.js';

// AI Chat Helper v2.0.6: a consultation sidecar for the current roleplay.
// Merged 2026-11-25: AI Chat Helper 1.14.0 (ex-Gemini Chat) + External AI
// Assistant 2.1.3. One extension, kept under the AI Chat Helper name.
// 2.0.6: preset select lost its `widthNatural` class — core's
// .widthNatural sets max-width:unset !important, which defeated the
// extension's own #gc_preset rules (320px cap on desktop, 100% on
// phones), so the select rendered 399px wide at 360px and clipped
// under the panel's overflow-x:hidden, chevron off-screen.
// 2.0.5: hashText / toast / setStatus moved to the shared helpers
// (ext-utils-v100.js); EAA provider migration fixed (case-insensitive
// match — a stored 'Gemini' used to fall through to 'Custom').
// 2.0.3: "Censor internal thoughts" checkbox (default off) — when on,
// *'...' * internal thoughts are stripped from the exported history
// (.txt and inlined prompt); the live chat is never touched. Default
// off keeps the export verbatim, as before.
// 2.0.2: "Overwrite existing file" checkbox (default off) — when on,
// downloads use a deterministic filename (no timestamp) and prefer the
// File System Access picker, so the browser offers to replace the
// existing file instead of saving a (1), (2) copy. When off, the
// timestamped filename + anchor download are unchanged.
// 2.0.1: compact drawer, same treatment as Continuity Suite 1.0.5/1.0.6
// (one compact row + full-width Open, no paragraphs in the main view;
// long text moved to the info pop-up; quick actions in Details).
// Kept from 1.14.0: ST token counting, clipboard read-back verification,
// speaker map, user-only clarification, tiered rephrase, prompt-first
// Copy all. Ported from EAA 2.1.3: provider picker (Gemini/ChatGPT/Claude/
// Copilot/Perplexity/Custom site), Preview, Open-provider-&-copy, Fix-last
// and Next-reply presets, character description + story summary in the
// history file. NOT carried over: EAA's v1 char-count builders, its crude
// word-swap softener, and its prompt-last combined copy (see DESIGN.md).
// Prepares a size-limited chat-history .txt (ST export format) plus a
// prompt (optional standing prompt + guidance, which may be empty), then
// copies one block to the clipboard and/or downloads the history file.
// The user pastes it into any AI chat (Gemini, ChatGPT, Claude, ...).
// No provider is opened automatically and no framing/automation is used.

// Settings key kept as 'geminiChat' from the rename, so the saved
// standing prompt and options survive the upgrade.
const EXT_ID = 'geminiChat';
const DEFAULTS = { enabled: true, standingPrompt: '', includeStanding: true, includeMature: false, includePersonality: true, includeScenario: true, includeDescription: true, includeSummary: true, sanitizeHistory: false, censorThoughts: false, rewritePrompt: false, attachHistory: true, budgetTokens: 0, provider: 'Gemini', customUrl: '', lastGuidance: '', migratedFromEAA: false, overwriteDownload: false };
let initialized = false;
let prepared = null;      // { key, fileText, fileName, stats }
let preparedKey = '';
let preparing = false;

// Clipboard fix 2026-10-25: the old copyToClipboard returned only
// "the write call did not throw", and every caller then reported
// "Copied everything". A large write can resolve while the clipboard
// actually holds less than the full text (browser / OS / paste-target
// caps vary and are not documented as one hard limit), so a big Copy
// all could paste a truncated history into the other AI with no warning at
// all. This fix does not guess a cap: for large copies it reads the
// clipboard back and compares it to what was written.
// CLIPBOARD_VERIFY_THRESHOLD is NOT a claimed browser limit — it is
// just the size above which verification is worth a possible one-time
// clipboard-read permission prompt from the browser. Below it the old
// success reporting is kept, so small prompt copies never prompt.
// If the browser refuses the read-back (permission denied, no read
// API, insecure context), verification is reported as unverified,
// never as success — and a denial is remembered for this page session
// so the prompt is not re-asked on every copy.
const CLIPBOARD_VERIFY_THRESHOLD = 100000;
let clipboardReadDenied = false;

function getSettings() {
    const ctx = getContext();
    if (!ctx.extensionSettings[EXT_ID] || typeof ctx.extensionSettings[EXT_ID] !== 'object') {
        ctx.extensionSettings[EXT_ID] = { ...DEFAULTS };
    }
    // Fill keys added in later versions (v1.12: includePersonality /
    // includeScenario ship ON) into settings saved by older versions,
    // so an upgrade does not silently read them as off.
    for (const [key, value] of Object.entries(DEFAULTS)) {
        if (!(key in ctx.extensionSettings[EXT_ID])) ctx.extensionSettings[EXT_ID][key] = value;
    }
    return ctx.extensionSettings[EXT_ID];
}

function saveSettings() {
    getContext().saveSettingsDebounced();
}

// One-time migration from External AI Assistant (merged away 2026-11-25):
// only the safe, unambiguous values move over — provider, custom URL,
// token budget, and the standing text when AI Chat Helper has none yet.
// Toggles are NOT migrated: EAA's adult context was a one-line primer
// (default on) while this extension's mature primer is a long honest
// block (default off), so copying the flag would silently change what
// gets sent. The old key is left in place; the flag stops re-running.
function migrateExternalSettings() {
    try {
        const ctx = getContext();
        const s = getSettings();
        if (s.migratedFromEAA) return;
        s.migratedFromEAA = true;
        const old = ctx.extensionSettings && ctx.extensionSettings['external-ai-assistant'];
        if (old && typeof old === 'object') {
            if (!String(s.standingPrompt || '').trim() && typeof old.standingText === 'string' && old.standingText.trim()) s.standingPrompt = old.standingText;
            // Fix 2026-11-26 (Track B): the old check compared the stored
            // value against PROVIDER_URLS (capitalised keys) but then
            // mapped lowercase spellings, so a stored 'Gemini' passed
            // the guard and fell through to 'Custom'. Match
            // case-insensitively; an unknown value migrates nothing.
            if (typeof old.provider === 'string') {
                const mapped = { gemini: 'Gemini', chatgpt: 'ChatGPT', claude: 'Claude', copilot: 'Copilot', perplexity: 'Perplexity', custom: 'Custom' }[old.provider.trim().toLowerCase()];
                if (mapped) s.provider = mapped;
            }
            if (typeof old.customUrl === 'string' && old.customUrl.trim()) s.customUrl = old.customUrl.trim();
            if (Number.isFinite(Number(old.historyTokenBudget)) && Number(old.historyTokenBudget) > 0) s.budgetTokens = Math.floor(Number(old.historyTokenBudget));
        }
        saveSettings();
    } catch (e) { /* migration must never block loading */ }
}

const setStatus = makeSetStatus('#gc_status', '#gc_panel_status');
const toast = createToast('AI Chat Helper');

function hasChat() {
    const ctx = getContext();
    return ctx.characterId !== undefined || !!ctx.groupId;
}

// Character card fields via ST's own resolver (v1.12): macros are
// substituted, a per-chat scenario override wins over the card, and
// group chats resolve their group-card values — the same personality
// and scenario ST itself puts in its generations. Returns plain
// strings; any failure (no character, older ST) reads as empty, which
// the composers and the panel's disabled state both handle.
function getCardFields() {
    try {
        const ctx = getContext();
        if (!hasChat() || typeof ctx.getCharacterCardFields !== 'function') return { personality: '', scenario: '', description: '' };
        const fields = ctx.getCharacterCardFields() || {};
        return {
            personality: String(fields.personality || '').trim(),
            scenario: String(fields.scenario || '').trim(),
            description: String(fields.description || '').trim(),
        };
    } catch (e) {
        return { personality: '', scenario: '', description: '' };
    }
}

// Story summary: ST's own per-message memory (extra.memory), newest first.
// EAA 2.1.3 put it in the history file header; 1.14.0 never sent it.
function getStorySummary() {
    try {
        const ctx = getContext();
        if (!Array.isArray(ctx.chat)) return '';
        for (let i = ctx.chat.length - 1; i >= 0; i--) {
            const mem = ctx.chat[i] && ctx.chat[i].extra && ctx.chat[i].extra.memory;
            if (typeof mem === 'string' && mem.trim()) return mem.trim();
        }
        return '';
    } catch (e) { return ''; }
}

// Speaker names for the v1.13 speaker map: the current persona name
// (ST context name1) is the user; the current character (name2) plus
// every distinct non-user speaker name actually present in the chat
// are the others (covers group chats and send-as messages). Resolved
// live on every compose/prepare, so switching persona (Lock -> John)
// or character changes the map with no settings edit.
function getSpeakerNames() {
    try {
        const ctx = getContext();
        const userName = String(ctx.name1 || '').trim();
        const others = [];
        const push = (name) => {
            const n = String(name || '').trim();
            if (n && n !== userName && !others.includes(n)) others.push(n);
        };
        push(ctx.name2);
        if (Array.isArray(ctx.chat)) {
            for (const msg of ctx.chat) {
                if (!msg || msg.is_system || msg.is_user) continue;
                push(msg.name);
            }
        }
        return { userName, otherNames: others };
    } catch (e) {
        return { userName: '', otherNames: [] };
    }
}

function getSpeakerMapText() {
    return buildSpeakerMap(getSpeakerNames());
}

// (hashText now lives in the shared helpers — see the import above.)

async function countTokens(ctx, text) {
    try { return await ctx.getTokenCountAsync(text); } catch (e) { /* fall through */ }
    try { return ctx.getTokenCount(text); } catch (e) { /* fall through */ }
    return Math.ceil(text.length / 4);
}

// Build (or rebuild) the truncated history file for the current chat.
// Cheap when nothing changed: the key covers chat, length, content hash
// and budget, and a match returns the cached preparation.
async function prepareContext(force = false) {
    const ctx = getContext();
    if (!hasChat() || !Array.isArray(ctx.chat)) { prepared = null; preparedKey = ''; return null; }
    const budget = resolveBudget(getSettings().budgetTokens, ctx.maxContext);
    const sanitize = !!getSettings().sanitizeHistory;
    const censor = !!getSettings().censorThoughts;
    const speakerMap = getSpeakerMapText();
    const rawKey = `${ctx.chatId}|${ctx.chat.length}|${budget}|san=${sanitize ? 1 : 0}|cen=${censor ? 1 : 0}|spk=${hashText(speakerMap)}|ovw=${getSettings().overwriteDownload ? 1 : 0}`;
    // v1.13.1 fix: there used to be an early return here keyed on
    // chatId+length ONLY — a swipe flip or an in-place edit (same
    // length) returned the PREVIOUS version's history and sent it to
    // the other AI as canon. The cache may only hit on the full key, which
    // includes the content hash computed below.
    if (preparing) return prepared;
    preparing = true;
    try {
        const entries = [];
        let contentHash = '';
        for (const msg of ctx.chat) {
            let text = formatExportMessage(msg);
            if (text === null) continue;
            // History-only rephrasing: the exported .txt is softened,
            // the live chat is never modified. Token counts are taken
            // AFTER rephrasing, so the budget reflects the actual file.
            if (sanitize) text = rephraseExplicitForExternalAI(text);
            // Censor internal thoughts (2026-11-26): when the checkbox
            // is on, *'...' * thoughts are stripped from the exported
            // history only — after rephrasing, so token counts reflect
            // the actual file. Off (default) the text is untouched.
            if (censor) text = stripInternalThoughts(text);
            contentHash += hashText(text) + '|';
            entries.push({ text, tokens: await countTokens(ctx, text) });
        }
        const key = `${rawKey}|${hashText(contentHash)}`;
        if (!force && prepared && preparedKey === key) return prepared;
        const selection = selectTail(entries, budget);
        // 2.0.2: with "Overwrite existing file" on, the history file
        // uses a deterministic name (no timestamp) so repeated downloads
        // target the same file. The cache key above covers the setting,
        // so toggling it rebuilds instead of reusing the other name.
        const fileName = getSettings().overwriteDownload
            ? `ai-chat-context-${sanitizeFilenamePart(ctx.name2 || ctx.chatId || 'chat')}.txt`
            : buildFileName(ctx.name2 || ctx.chatId || 'chat');
        const cardFields = getCardFields();
        prepared = {
            fileText: buildContextFile(entries, selection, budget, { sanitized: sanitize, censored: censor, speakerMap, description: getSettings().includeDescription ? cardFields.description : '', summary: getSettings().includeSummary ? getStorySummary() : '' }),
            fileName,
            stats: {
                total: entries.length,
                included: selection.selected.length,
                tokens: selection.tokensUsed,
                budget,
                truncatedNewest: selection.truncatedNewest,
                sanitized: sanitize,
                censored: censor,
            },
        };
        preparedKey = key;
        return prepared;
    } finally {
        preparing = false;
    }
}

function statsLine() {
    const s = getSettings();
    if (!hasChat()) return 'No chat open — prompt-only mode (history attach unavailable).';
    if (!prepared) return 'History not prepared yet — it is built when the panel opens.';
    const st = prepared.stats;
    const budgetNote = s.budgetTokens > 0 ? `budget ${st.budget} (your setting)` : `budget ${st.budget} (your ST context size)`;
    const fileChars = prepared.fileText ? prepared.fileText.length : 0;
    return `History ready: last ${st.included} of ${st.total} messages, ~${st.tokens} tokens, ${fileChars} characters, ${budgetNote}${st.sanitized ? ' — explicit scenes rephrased for the other AI (history file only)' : ''}${st.censored ? ' — internal thoughts removed from the history file' : ''}. File: ${prepared.fileName}`;
}

function refreshPanel() {
    const s = getSettings();
    const standing = document.querySelector('#gc_standing');
    if (standing && document.activeElement !== standing) standing.value = s.standingPrompt || '';
    const preset = document.querySelector('#gc_preset');
    if (preset && document.activeElement !== preset) preset.value = resolvePresetId(s.standingPrompt);
    const incStanding = document.querySelector('#gc_include_standing');
    if (incStanding) incStanding.checked = !!s.includeStanding;
    const incMature = document.querySelector('#gc_include_mature');
    if (incMature) incMature.checked = !!s.includeMature;
    const cardFields = getCardFields();
    const incPersonality = document.querySelector('#gc_include_personality');
    if (incPersonality) { incPersonality.checked = !!s.includePersonality; incPersonality.disabled = !cardFields.personality; }
    const incScenario = document.querySelector('#gc_include_scenario');
    if (incScenario) { incScenario.checked = !!s.includeScenario; incScenario.disabled = !cardFields.scenario; }
    const sanitize = document.querySelector('#gc_sanitize_history');
    if (sanitize) sanitize.checked = !!s.sanitizeHistory;
    const censor = document.querySelector('#gc_censor_thoughts');
    if (censor) censor.checked = !!s.censorThoughts;
    const rewriteP = document.querySelector('#gc_rewrite_prompt');
    if (rewriteP) rewriteP.checked = !!s.rewritePrompt;
    const attach = document.querySelector('#gc_attach');
    if (attach) { attach.checked = !!s.attachHistory; attach.disabled = !hasChat(); }
    const budget = document.querySelector('#gc_budget');
    if (budget && document.activeElement !== budget) {
        budget.value = s.budgetTokens > 0 ? s.budgetTokens : '';
        budget.placeholder = String(resolveBudget(0, getContext().maxContext));
    }
    const provider = document.querySelector('#gc_provider');
    if (provider && document.activeElement !== provider) provider.value = s.provider || 'Gemini';
    const providerHint = document.querySelector('#gc_provider_hint');
    if (providerHint) {
        const resolved = getProviderUrl(s.provider, s.customUrl);
        providerHint.textContent = resolved.ok ? `Opens ${resolved.label} — ${resolved.newChat}.` : resolved.error;
    }
    const customRow = document.querySelector('#gc_custom_url_row');
    if (customRow) customRow.hidden = (s.provider || 'Gemini') !== 'Custom';
    const customUrl = document.querySelector('#gc_custom_url');
    if (customUrl && document.activeElement !== customUrl) customUrl.value = s.customUrl || '';
    const incDesc = document.querySelector('#gc_include_description');
    if (incDesc) incDesc.checked = !!s.includeDescription;
    const incSumm = document.querySelector('#gc_include_summary');
    if (incSumm) incSumm.checked = !!s.includeSummary;
    const overwrite = document.querySelector('#gc_overwrite_download');
    if (overwrite) overwrite.checked = !!s.overwriteDownload;
    const overwriteDrawer = document.querySelector('#gc_overwrite_download_drawer');
    if (overwriteDrawer) overwriteDrawer.checked = !!s.overwriteDownload;
    const stats = document.querySelector('#gc_stats');
    if (stats) stats.textContent = statsLine();
    const counts = document.querySelector('#gc_counts');
    if (counts) {
        const q = document.querySelector('#gc_question');
        const guidanceChars = q ? q.value.length : 0;
        const fileChars = prepared && prepared.fileText ? prepared.fileText.length : 0;
        counts.textContent = `Guidance: ${guidanceChars} characters. History file: ${fileChars} characters. Last guidance saved: ${s.lastGuidance ? 'yes' : 'no'}.`;
    }
}

function isEnabled() { return getSettings().enabled !== false; }

function applyEnabledState() {
    const on = isEnabled();
    const wand = document.querySelector('#gc_wand_container');
    if (wand) wand.style.display = on ? '' : 'none';
    const btn = document.querySelector('#gc_open_panel');
    if (btn) btn.disabled = !on;
    // 2.0.1: the drawer quick actions live in Details — they must not
    // run while the extension is off, same as the Open button.
    // 2.0.2: the Details overwrite checkbox is disabled too.
    document.querySelectorAll('#gc_detail .menu_button, #gc_detail input, #gc_provider_drawer').forEach(el => { el.disabled = !on; });
    if (!on) closePanel();
}

// 2.0.2: one setting, two checkboxes (panel + drawer Details), kept in
// sync by refreshPanel and by this handler. Toggling clears the prepared
// file — its filename depends on the setting — and rebuilds it so the
// stats line shows the name the next download will actually use.
function syncOverwriteCheckboxes() {
    const on = !!getSettings().overwriteDownload;
    const panel = document.querySelector('#gc_overwrite_download');
    if (panel) panel.checked = on;
    const drawer = document.querySelector('#gc_overwrite_download_drawer');
    if (drawer) drawer.checked = on;
}

async function onOverwriteToggle(checked) {
    getSettings().overwriteDownload = !!checked;
    saveSettings();
    prepared = null; preparedKey = '';
    syncOverwriteCheckboxes();
    setStatus(getSettings().overwriteDownload
        ? 'Overwrite ON — downloads use the same filename each time; the browser will ask to replace the existing file.'
        : 'Overwrite OFF — downloads use a timestamped filename, so they never collide.');
    if (hasChat()) { await prepareContext(); refreshPanel(); }
}

async function openPanel() {
    if (!isEnabled()) return;
    const overlay = document.querySelector('#aiChatOverlay');
    if (!overlay) return;
    overlay.style.display = 'flex';
    refreshPanel();
    if (hasChat() && getSettings().attachHistory) {
        setStatus('Preparing chat history…');
        await prepareContext();
        setStatus('Ready.');
        refreshPanel();
    }
    const q = document.querySelector('#gc_question');
    if (q) q.focus();
}

function closePanel() {
    const overlay = document.querySelector('#aiChatOverlay');
    if (overlay) overlay.style.display = 'none';
}

// Downloads a text file. 2.0.2: when "Overwrite existing file" is on,
// the File System Access picker is preferred — the browser then offers
// to replace an existing file of the same (deterministic) name instead
// of saving a (1), (2) copy. The picker needs a user gesture and a
// Chromium browser; a cancel stays cancelled (AbortError) and anything
// else (e.g. SecurityError when the gesture expired after an await)
// falls back to the anchor download below, which the browser may still
// save as (1) when its download setting forces it — the help text says
// so instead of claiming overwrite works there. Returns
// { method: 'picker' | 'anchor', cancelled } so callers never claim a
// file was saved when the user cancelled.
async function downloadTextFile(fileName, text) {
    if (getSettings().overwriteDownload && typeof window.showSaveFilePicker === 'function') {
        try {
            const handle = await window.showSaveFilePicker({
                suggestedName: fileName,
                types: [{ description: 'Text file', accept: { 'text/plain': ['.txt'] } }],
            });
            const writable = await handle.createWritable();
            await writable.write(text);
            await writable.close();
            return { method: 'picker', cancelled: false };
        } catch (e) {
            if (e && e.name === 'AbortError') return { method: 'picker', cancelled: true };
            // Anything else: fall through to the anchor download.
        }
    }
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    return { method: 'anchor', cancelled: false };
}


function normalizeClipboardText(s) {
    // Some clipboard paths normalise line endings (\n -> \r\n). Compare
    // normalised forms so that alone never reads as a truncation.
    return String(s || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function tailPreview(s, n = 80) {
    return String(s || '').replace(/\s+/g, ' ').trim().slice(-n);
}

async function verifyClipboardText(expected) {
    try {
        if (clipboardReadDenied) return { verified: false, reason: 'read-denied' };
        if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
            return { verified: false, reason: 'no-read-api' };
        }
        const actual = await navigator.clipboard.readText();
        const e = normalizeClipboardText(expected);
        const a = normalizeClipboardText(actual);
        if (a === e) return { verified: true, clipboardLength: actual.length };
        if (a.length < e.length) return { verified: false, truncated: true, clipboardLength: actual.length };
        return { verified: false, reason: 'mismatch', clipboardLength: actual.length };
    } catch (e) {
        // A denial here means "cannot verify", not "copy failed" — and
        // re-prompting on every copy would be worse than one warning.
        if (e && (e.name === 'NotAllowedError' || e.name === 'SecurityError')) clipboardReadDenied = true;
        return { verified: false, reason: 'read-error' };
    }
}

// Returns { ok, verified, truncated, clipboardLength, reason }.
// ok = a write call succeeded. verified = a read-back matched
// exactly. truncated = a read-back proved the clipboard holds fewer
// characters than were written. Read-back runs for large copies, and
// always for Copy all (forceVerify): that button is the one that puts
// a whole history on the clipboard, so even a smaller history deserves
// a warning rather than a silent partial paste.
async function copyToClipboard(text, { forceVerify = false } = {}) {
    text = String(text || '');
    let ok = false;
    try {
        await navigator.clipboard.writeText(text);
        ok = true;
    } catch (e) {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.opacity = '0';
            document.body.appendChild(ta);
            ta.select();
            ok = document.execCommand('copy');
            ta.remove();
        } catch (e2) {
            ok = false;
        }
    }
    if (!ok) return { ok: false, verified: false };
    if (!forceVerify && text.length < CLIPBOARD_VERIFY_THRESHOLD) return { ok: true, verified: false, reason: 'below-threshold' };
    const check = await verifyClipboardText(text);
    return { ok: true, ...check };
}

function copyAllFileName() {
    const ctx = getContext();
    const stem = `ai-copy-all-${sanitizeFilenamePart(ctx.name2 || ctx.chatId || 'chat')}`;
    // 2.0.2: with "Overwrite existing file" on, no timestamp — repeated
    // downloads target the same file. Off (default) keeps the timestamp,
    // so downloads never collide.
    if (getSettings().overwriteDownload) return `${stem}.txt`;
    const pad = n => String(n).padStart(2, '0');
    const d = new Date();
    const stamp = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
    return `${stem}-${stamp}.txt`;
}

function popupFeatures() {
    const w = Math.min(1100, Math.floor(window.screen.availWidth * 0.8));
    const h = Math.min(850, Math.floor(window.screen.availHeight * 0.85));
    const left = Math.max(0, Math.floor((window.screen.availWidth - w) / 2));
    const top = Math.max(0, Math.floor((window.screen.availHeight - h) / 2));
    return `popup=yes,width=${w},height=${h},left=${left},top=${top}`;
}

// Shared prompt assembly for all four action buttons. With
// downloadFile, the prepared history .txt is downloaded as a side
// effect; forceAttach builds/downloads it even if the attach checkbox
// is off (that is the middle button's whole job). With inlineHistory
// (the Copy all button), nothing is downloaded: the same prepared
// history text is inlined into the prompt itself via core
// buildInlinePrompt — and only when the attach checkbox is on,
// otherwise it is exactly the copy-prompt-only output. The prompt
// field is required by default (requirePrompt); Copy all passes
// requirePrompt:false — an empty prompt field is then fine as long
// as the composed text is non-empty (standing prompt and/or inlined
// history and/or mature primer), and only a fully empty composition
// is blocked. Returns { prompt, fileName, inlinedHistory } or null
// when there is nothing to send/copy.
async function composePrompt({ downloadFile = false, forceAttach = false, inlineHistory = false, requirePrompt = true } = {}) {
    const s = getSettings();
    const rawQuestion = (document.querySelector('#gc_question')?.value || '').trim();
    if (!rawQuestion && requirePrompt) {
        toast('warning', 'Type your guidance for the other AI first.');
        document.querySelector('#gc_question')?.focus();
        return null;
    }
    // Prompt rewriting (v1.10): only the copied text is rewritten —
    // the panel textarea keeps exactly what the user typed.
    const question = s.rewritePrompt ? rewritePromptForExternalAI(rawQuestion) : rawQuestion;
    const promptRewritten = !!s.rewritePrompt && question !== rawQuestion;
    // Write-only-for-the-user modes (v1.11): when the standing prompt
    // is included and it is Custom / my own text or the Respond-as-me
    // preset (an edited as-me text resolves to 'custom', so it stays
    // covered), the core composers add the fixed clarification that
    // the other AI writes only for the user and never for the other
    // character. Other presets (as-character / advisor / brainstorm)
    // never get it — see USER_ONLY_CLARIFICATION in ai-core-v200.js.
    const presetId = resolvePresetId(s.standingPrompt);
    const userOnly = !!s.includeStanding && (presetId === 'custom' || presetId === 'as-me');
    let fileName = '';
    let historyText = '';
    let downloadCancelled = false;
    let downloadMethod = null;
    if ((forceAttach || s.attachHistory) && hasChat()) {
        // v1.13.1 fix: a prepare already in flight used to make
        // prepareContext return null/stale, and the send then went
        // ahead WITHOUT the history it claimed to attach.
        if (preparing) {
            toast('warning', 'Chat history is still preparing — wait a moment and try again.');
            return null;
        }
        setStatus('Preparing chat history…');
        const prep = await prepareContext();
        if (prep) {
            if (inlineHistory) {
                historyText = prep.fileText;
            } else {
                fileName = prep.fileName;
                if (downloadFile) {
                    const dl = await downloadTextFile(prep.fileName, prep.fileText);
                    downloadCancelled = dl.cancelled;
                    downloadMethod = dl.method;
                    if (dl.cancelled) fileName = '';
                }
            }
        }
    }
    const cardFields = getCardFields();
    if (inlineHistory) {
        const prompt = buildInlinePrompt({
            standingPrompt: s.standingPrompt,
            includeStanding: s.includeStanding,
            includeMature: s.includeMature,
            userOnly,
            personality: cardFields.personality,
            scenario: cardFields.scenario,
            includePersonality: s.includePersonality,
            includeScenario: s.includeScenario,
            speakerMap: historyText ? getSpeakerMapText() : '',
            historyText,
            question,
        });
        if (!requirePrompt && !prompt.trim()) {
            toast('warning', 'Nothing to copy yet — type your guidance for the other AI, or include the standing prompt / attach the chat history.');
            return null;
        }
        return { prompt, fileName: '', inlinedHistory: !!historyText, promptRewritten, promptPreview: String(question || '').trim().slice(0, 120) };
    }
    const prompt = buildPrompt({
        standingPrompt: s.standingPrompt,
        includeStanding: s.includeStanding,
        includeMature: s.includeMature,
        userOnly,
        personality: cardFields.personality,
        scenario: cardFields.scenario,
        includePersonality: s.includePersonality,
        includeScenario: s.includeScenario,
        speakerMap: fileName ? getSpeakerMapText() : '',
        attachHistory: !!fileName,
        fileName,
        question,
    });
    if (!requirePrompt && !prompt.trim()) {
        toast('warning', 'Nothing to copy yet — type your guidance for the other AI, or include the standing prompt / attach the chat history.');
        return null;
    }
    return { prompt, fileName, inlinedHistory: false, promptRewritten, downloadCancelled, downloadMethod };
}

// Save the guidance that was just copied, so "Reuse last guidance"
// can put it back later. Saved on success only, never on a failed copy.
function rememberGuidance() {
    try {
        const q = document.querySelector('#gc_question');
        const text = q ? q.value.trim() : '';
        if (text) { getSettings().lastGuidance = text; saveSettings(); }
    } catch (e) { /* never block a copy on this */ }
}

// v2.0.4: the three handlers below (onOpenProvider, onInsertReply,
// onSend/onCopyAll) are RETAINED but no longer bound to any button —
// the buttons were removed from the panel and drawer per the user's
// 2026-11-26 simplify request. They still work if re-bound; see
// DESIGN.md v2.0.4 for how to restore each button.
// Open the selected provider in a new tab AND copy the prompt (EAA's
// open-copy handoff). Provider URL is validated in core; a bad custom
// URL fails here with a clear message instead of opening anything.
async function onOpenProvider() {
    const s = getSettings();
    const resolved = getProviderUrl(s.provider, s.customUrl);
    if (!resolved.ok) { toast('warning', resolved.error); setStatus(resolved.error); return; }
    const composed = await composePrompt({ requirePrompt: false });
    if (!composed) return;
    const result = await copyToClipboard(composed.prompt);
    if (!result.ok) { setStatus('Copy failed — select the prompt text manually.'); return; }
    rememberGuidance();
    window.open(resolved.url, '_blank', 'noopener');
    setStatus(`Opened ${resolved.label} in a new tab — paste your copied prompt there (${resolved.newChat}), and attach the history file if you downloaded one.`);
    refreshPanel();
}

async function onPreview() {
    const composed = await composePrompt({ requirePrompt: false });
    if (!composed) return;
    const preview = document.querySelector('#gc_preview');
    if (preview) preview.value = composed.prompt;
    setStatus(`Preview is the prompt copy${composed.fileName ? ` (attach ${composed.fileName})` : ' (no history file)'}. Use Download TXT & copy prompt to save the history file.`);
}

async function onInsertReply() {
    // Read the clipboard (the reply copied from the external AI) and
    // put it into SillyTavern's own send box, ready to send — the
    // user still presses Send, nothing is sent automatically.
    try {
        if (typeof navigator === 'undefined' || !navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
            toast('warning', 'This browser will not let the page read the clipboard — paste into the send box manually.');
            return;
        }
        const text = await navigator.clipboard.readText();
        if (!text || !text.trim()) { toast('warning', 'Clipboard is empty — copy the reply in the other AI chat first.'); return; }
        const box = document.querySelector('#send_textarea');
        if (!box) { toast('warning', 'Could not find the send box — paste manually.'); return; }
        box.value = text;
        box.dispatchEvent(new Event('input', { bubbles: true }));
        box.focus();
        setStatus('Reply put into the send box — check it, then press Send.');
        toast('success', 'Reply inserted into the send box.');
    } catch (e) {
        toast('warning', 'Clipboard read was blocked — paste into the send box manually.');
    }
}

function onReuseGuidance() {
    const last = String(getSettings().lastGuidance || '').trim();
    if (!last) { toast('warning', 'No guidance saved yet — it saves when you copy a prompt with guidance in the box.'); return; }
    const q = document.querySelector('#gc_question');
    if (!q) return;
    q.value = last;
    q.focus();
    setStatus('Last guidance restored — edit it if needed, then copy.');
    refreshPanel();
}

async function onSend() {
    // Primary send: same as Copy all — one block, history + prompt,
    // guidance may be empty (the other AI then invents freely).
    await onCopyAll();
}

async function onCopyOnly() {
    const composed = await composePrompt();
    if (!composed) return;
    const result = await copyToClipboard(composed.prompt);
    const rw = composed.promptRewritten ? ' Prompt rewritten for the other AI (your typed prompt is unchanged).' : '';
    if (result.truncated) {
        setStatus(`WARNING: clipboard only held ${result.clipboardLength} of ${composed.prompt.length} characters — do NOT paste, it is truncated.`);
        toast('warning', 'Clipboard truncated the prompt — paste would be incomplete.');
    } else {
        if (result.ok) rememberGuidance();
        setStatus(result.ok ? `Prompt copied to clipboard.${rw}` : 'Copy failed — select the prompt text manually.');
    }
    refreshPanel();
}

async function onDownloadAndCopy() {
    const composed = await composePrompt({ downloadFile: true, forceAttach: true });
    if (!composed) return;
    const result = await copyToClipboard(composed.prompt);
    const rw = composed.promptRewritten ? ' Prompt rewritten for the other AI (your typed prompt is unchanged).' : '';
    if (composed.downloadCancelled) {
        // 2.0.2: the user cancelled the save picker — no file exists,
        // so never claim "Downloaded X". The prompt copy still stands.
        if (result.truncated) {
            setStatus(`Download cancelled — no history file saved — and WARNING: clipboard only held ${result.clipboardLength} of ${composed.prompt.length} characters — do NOT paste the prompt, it is truncated.`);
            toast('warning', 'Download cancelled; clipboard truncated the prompt — paste would be incomplete.');
        } else {
            setStatus(result.ok ? `Download cancelled — no history file saved, prompt copied on its own. Use Download .txt only to save the history file.${rw}` : 'Download cancelled and the clipboard copy was blocked — copy your prompt from the panel manually.');
        }
        refreshPanel();
        return;
    }
    if (result.truncated) {
        setStatus(`Downloaded ${composed.fileName}, but WARNING: clipboard only held ${result.clipboardLength} of ${composed.prompt.length} characters — do NOT paste the prompt, it is truncated.`);
        toast('warning', 'Clipboard truncated the prompt — paste would be incomplete.');
    } else if (composed.fileName) {
        if (result.ok) rememberGuidance();
        setStatus(result.ok ? `Downloaded ${composed.fileName} and copied the prompt — attach the file in the other AI chat, then paste.${rw}` : `Downloaded ${composed.fileName}, but the clipboard copy was blocked — copy your prompt from the panel manually.`);
        if (result.ok) toast('success', 'History downloaded, prompt copied.');
    } else {
        setStatus(result.ok ? 'No chat open, so no history file — prompt copied on its own.' : 'Copy failed — select the prompt text manually.');
    }
    refreshPanel();
}

async function onCopyAll() {
    const composed = await composePrompt({ inlineHistory: true, requirePrompt: false });
    if (!composed) return;
    if (composed.inlinedHistory) {
        // Tell him BEFORE the copy that Copy all gets verified, so
        // the browser's one-time clipboard-read permission prompt (if
        // it appears) is expected, not a surprise.
        toast('info', `Copy all (${composed.prompt.length} characters) — verifying the clipboard after copying, so a truncation gets warned about instead of pasting silently incomplete.`);
    }
    const result = await copyToClipboard(composed.prompt, { forceVerify: !!composed.inlinedHistory });
    const rw = composed.promptRewritten ? ' Prompt rewritten for the other AI (your typed prompt is unchanged).' : '';
    if (composed.inlinedHistory) {
        // Copy-all fix 2026-10-24: name the copied payload in-panel so a
        // missing prompt is visible without pasting anywhere first.
        const preview = composed.promptPreview ? ` Your prompt is at the START of the pasted text: "${composed.promptPreview}".` : '';
        const tail = ` It should end with: "...${tailPreview(composed.prompt)}".`;
        if (result.truncated) {
            // Fallback that is actually complete: the full text as a
            // file he can attach in the other AI chat, instead of a truncated paste.
            const fallbackName = copyAllFileName();
            const dl = await downloadTextFile(fallbackName, composed.prompt);
            setStatus(dl.cancelled
                ? `WARNING: clipboard only held ${result.clipboardLength} of ${composed.prompt.length} characters — do NOT paste, the history would be cut off. The file download was cancelled — use Download TXT & copy prompt to save the full text instead.${tail}`
                : `WARNING: clipboard only held ${result.clipboardLength} of ${composed.prompt.length} characters — do NOT paste, the history would be cut off. Full text downloaded as ${fallbackName} — attach that in the other AI chat instead.${tail}`);
            toast('warning', dl.cancelled ? 'Copy all truncated and the file download was cancelled — use Download TXT & copy prompt to save the full text.' : `Clipboard truncated Copy all: ${result.clipboardLength} of ${composed.prompt.length} characters. Full text downloaded — attach it in the other AI chat instead of pasting.`);
        } else if (!result.ok) {
            const fallbackName = copyAllFileName();
            const dl = await downloadTextFile(fallbackName, composed.prompt);
            setStatus(dl.cancelled
                ? 'Copy failed — the browser blocked the clipboard — and the file download was cancelled. Use Download TXT & copy prompt to save the full text as a file.'
                : `Copy failed — the browser blocked the clipboard. Full text downloaded as ${fallbackName} — attach that in the other AI chat instead of pasting.`);
            toast('warning', dl.cancelled ? 'Copy all failed and the file download was cancelled.' : 'Copy all failed — full text downloaded, attach it in the other AI chat instead.');
        } else if (result.verified) {
            rememberGuidance();
            setStatus(`Copied everything, verified — ${composed.prompt.length} characters on the clipboard, prompt first, then the full chat history. Paste into your AI chat; no file to attach.${preview}${rw}`);
            toast('success', 'History + prompt copied as one text (clipboard verified).');
        } else {
            // Copy call succeeded, but the page could not read the
            // clipboard back to prove it (permission denied / no read
            // API). Say so plainly instead of claiming "everything".
            setStatus(`Copied ${composed.prompt.length} characters, but the clipboard could NOT be verified — the browser would not let this page read it back. Before trusting the paste, check its end in the other AI chat, or use Download TXT & copy prompt and attach the history file instead.${tail}${preview}${rw}`);
            toast('warning', 'Copy all could not be verified — check the end of the paste, or attach the downloaded history instead.');
        }
    } else {
        if (result.truncated) {
            setStatus(`WARNING: clipboard only held ${result.clipboardLength} of ${composed.prompt.length} characters — do NOT paste, it is truncated.`);
            toast('warning', 'Clipboard truncated the prompt — paste would be incomplete.');
        } else {
            setStatus(result.ok ? 'Prompt copied on its own — no history included (attach history is off, or no chat is open).' : 'Copy failed — select the prompt text manually.');
        }
    }
    refreshPanel();
}

async function onDownloadOnly() {
    if (!hasChat()) { toast('warning', 'Open a chat first.'); return; }
    // Fix 2026-10-25: prepareContext's in-flight branch returns the
    // previous chat's prepared file, so downloading during an in-flight
    // prepare silently downloaded stale history. Guard here, mirroring
    // composePrompt's preparing check, instead of returning stale data.
    // Queuing/awaiting the in-flight prepare was rejected as the riskier
    // change: it would have to re-check the cache key after the await.
    if (preparing) { toast('warning', 'history still preparing — try again'); return; }
    const prep = await prepareContext(true);
    if (prep) {
        const dl = await downloadTextFile(prep.fileName, prep.fileText);
        setStatus(dl.cancelled ? 'Download cancelled — no file saved.' : `Downloaded ${prep.fileName}.`);
        refreshPanel();
    }
}

// ---------- UI ----------

// Click-to-expand explanations (v1.9): each short checkbox label has an
// adjacent "ⓘ Details" toggle; tapping/clicking it shows or hides the
// explanation under the option. Plain JS, so it works the same on
// phones where hover doesn't exist.
function wireInfoToggles() {
    document.querySelectorAll('.gc_info_toggle').forEach(btn => {
        if (btn.dataset.gcWired) return;
        btn.dataset.gcWired = '1';
        btn.addEventListener('click', () => {
            const target = document.getElementById(btn.getAttribute('data-gc-info-target'));
            if (!target) return;
            const show = target.hidden;
            target.hidden = !show;
            btn.setAttribute('aria-expanded', show ? 'true' : 'false');
        });
    });
}

function buildPanel() {
    if (document.querySelector('#aiChatOverlay')) return;
    const html = `
    <div id="aiChatOverlay">
        <div id="aiChatPanel">
            <div class="gc_header">
                <b>AI Chat Helper</b>
                <div id="gc_panel_close" class="fa-fw fa-solid fa-circle-xmark" title="Close"></div>
            </div>
            <small>Ask another AI about the current roleplay. <b>Download TXT &amp; copy prompt</b> saves the history as a .txt file and copies the prompt — attach the file in any AI chat. Or copy the prompt on its own. Your guidance below is optional: leave it empty and the other AI invents the next reply freely from the story.</small>
            <div class="flex-container alignItemsCenter flexGap5">
                <label for="gc_provider"><b>External AI</b></label>
                <select id="gc_provider" class="text_pole widthNatural">
                    <option value="Gemini">Gemini</option>
                    <option value="ChatGPT">ChatGPT</option>
                    <option value="Claude">Claude</option>
                    <option value="Copilot">Copilot</option>
                    <option value="Perplexity">Perplexity</option>
                    <option value="Custom">Custom site</option>
                </select>
                <small id="gc_provider_hint"></small>
            </div>
            <div class="flex-container alignItemsCenter flexGap5" id="gc_custom_url_row" hidden>
                <label for="gc_custom_url"><small>Custom URL</small></label>
                <input id="gc_custom_url" class="text_pole" type="text" placeholder="https://…">
            </div>
            <div class="flex-container alignItemsCenter flexGap5">
                <label for="gc_preset"><b>Standing prompt</b></label>
                <select id="gc_preset" class="text_pole"></select>
                <small>(picking a preset fills the box below; the text stays editable)</small>
            </div>
            <textarea id="gc_standing" class="text_pole" rows="5" placeholder="e.g. You are helping me with a roleplay story. Use the attached chat history as canon. Answer concisely and do not write the next scene unless I ask."></textarea>
            <small>Saved automatically; sent with every request when "Standing prompt" is checked below.</small>
            <div class="gc_opts_box">
                <div class="gc_opts_heading">What to send</div>
                <div class="gc_opts_group_label">Context</div>
                <div class="gc_opts_grid">
            <div class="gc_opt">
                <label class="checkbox_label" for="gc_include_standing" title="The preset instruction in the box above, sent with every request.">
                    <input type="checkbox" id="gc_include_standing">
                    <span>Standing prompt</span>
                </label>
                <button class="gc_info_toggle" type="button" data-gc-info-target="gc_info_standing" aria-expanded="false" aria-label="Details" title="Details: the preset instruction (e.g. respond as me), prepended to whatever you send the other AI.">&#9432;</button>
                <small class="gc_info_text" id="gc_info_standing" hidden>The preset instruction in the box above (e.g. "respond as me"). When checked, it is prepended to whatever you send the other AI. With Custom / my own text or Respond as me, a fixed note is also added telling the other AI to write only for you \u2014 never for the other character.</small>
            </div>
            <div class="gc_opt">
                <label class="checkbox_label" for="gc_include_mature" title="Prepends an adult, fictional, consensual context primer for the other AI.">
                    <input type="checkbox" id="gc_include_mature">
                    <span>Adult RP context</span>
                </label>
                <button class="gc_info_toggle" type="button" data-gc-info-target="gc_info_mature" aria-expanded="false" aria-label="Details" title="Details: prepends a primer (adult, fictional, consensual) so the other AI engages with adult romantic themes.">&#9432;</button>
                <small class="gc_info_text" id="gc_info_mature" hidden>Prepends a primer (adult, fictional, consensual) so the other AI engages with adult romantic themes instead of sanitizing or blanket-refusing. Note: the other AI still won't write graphically explicit content \u2014 no primer changes that. The primer asks it to keep mature scenes going with tension, implication and fade-to-black rather than stopping.</small>
            </div>
            <div class="gc_opt">
                <label class="checkbox_label" for="gc_include_personality" title="Sends the character card's personality summary to the other AI.">
                    <input type="checkbox" id="gc_include_personality">
                    <span>Include personality</span>
                </label>
                <button class="gc_info_toggle" type="button" data-gc-info-target="gc_info_personality" aria-expanded="false" aria-label="Details" title="Details: the Personality summary field from the current character's card.">&#9432;</button>
                <small class="gc_info_text" id="gc_info_personality" hidden>The Personality summary field from the current character's card, sent as part of a "Character context" block in the prompt. Before v1.12 the other AI never saw this \u2014 it had to infer the character from the chat alone. The box disables itself when the card has no personality text. Your card and chat are not changed.</small>
            </div>
            <div class="gc_opt">
                <label class="checkbox_label" for="gc_include_scenario" title="Sends the character card's scenario to the other AI.">
                    <input type="checkbox" id="gc_include_scenario">
                    <span>Include scenario</span>
                </label>
                <button class="gc_info_toggle" type="button" data-gc-info-target="gc_info_scenario" aria-expanded="false" aria-label="Details" title="Details: the Scenario field from the current character's card (or this chat's scenario override).">&#9432;</button>
                <small class="gc_info_text" id="gc_info_scenario" hidden>The Scenario field from the current character's card \u2014 or this chat's own scenario override, if you set one \u2014 sent as part of a "Character context" block in the prompt. Before v1.12 the other AI never saw this. The box disables itself when there is no scenario text. Your card and chat are not changed.</small>
            </div>
            <div class="gc_opt">
                <label class="checkbox_label" for="gc_include_description" title="Sends the character card description in the history file header.">
                    <input type="checkbox" id="gc_include_description">
                    <span>Include description</span>
                </label>
                <button class="gc_info_toggle" type="button" data-gc-info-target="gc_info_description" aria-expanded="false" aria-label="Details" title="Details: the Description field from the current character's card, in the history file header.">&#9432;</button>
                <small class="gc_info_text" id="gc_info_description" hidden>The Description field from the current character's card, included in the history file header when checked. If the card has no description, nothing is added. Your card and chat are not changed.</small>
            </div>
            <div class="gc_opt">
                <label class="checkbox_label" for="gc_include_summary" title="Sends the story summary (ST memory) in the history file header.">
                    <input type="checkbox" id="gc_include_summary">
                    <span>Include story summary</span>
                </label>
                <button class="gc_info_toggle" type="button" data-gc-info-target="gc_info_summary" aria-expanded="false" aria-label="Details" title="Details: the story summary ST keeps in the chat's memory, in the history file header.">&#9432;</button>
                <small class="gc_info_text" id="gc_info_summary" hidden>The story summary SillyTavern keeps in the chat's memory, included in the history file header when checked. If there is no summary yet, nothing is added.</small>
            </div>
            <div class="gc_opt">
                <label class="checkbox_label" for="gc_attach" title="Attaches the chat history .txt with your prompt.">
                    <input type="checkbox" id="gc_attach">
                    <span>Attach history</span>
                </label>
                <button class="gc_info_toggle" type="button" data-gc-info-target="gc_info_attach" aria-expanded="false" aria-label="Details" title="Details: most recent messages that fit the token budget.">&#9432;</button>
                <small class="gc_info_text" id="gc_info_attach" hidden>Attaches the chat history as a .txt: the most recent messages that fit the history token budget below.</small>
            </div>
            <div class="gc_opt">
                <label class="checkbox_label" for="gc_censor_thoughts" title="Removes internal thoughts (*'...'*) from the exported history.">
                    <input type="checkbox" id="gc_censor_thoughts">
                    <span>Censor internal thoughts</span>
                </label>
                <button class="gc_info_toggle" type="button" data-gc-info-target="gc_info_censor" aria-expanded="false" aria-label="Details" title="Details: history .txt only — *'...'* thoughts are removed before the file is built or inlined into a prompt; your chat is not changed.">&#9432;</button>
                <small class="gc_info_text" id="gc_info_censor" hidden>History .txt only: *'...'* internal thoughts are removed before the file is built, or inlined into a copied prompt. Off (default) the history is exported verbatim — the other AI can censor them itself. Your SillyTavern chat itself is not changed.</small>
            </div>
                </div>
                <div class="gc_opts_group_label">Rewriting for the other AI</div>
                <div class="gc_opts_grid">
            <div class="gc_opt">
                <label class="checkbox_label" for="gc_sanitize_history" title="Softens explicit scenes in the exported history file only.">
                    <input type="checkbox" id="gc_sanitize_history">
                    <span>Soften explicit scenes</span>
                </label>
                <button class="gc_info_toggle" type="button" data-gc-info-target="gc_info_sanitize" aria-expanded="false" aria-label="Details" title="Details: history .txt only \u2014 graphic scenes become fade-to-black summaries; your chat is not changed.">&#9432;</button>
                <small class="gc_info_text" id="gc_info_sanitize" hidden>History .txt only: graphic scenes become fade-to-black / aftermath summaries and crude wording is softened. Your SillyTavern chat itself is not changed.</small>
            </div>
            <div class="gc_opt">
                <label class="checkbox_label" for="gc_rewrite_prompt" title="Rewrites your typed prompt into a safe fade version before copying.">
                    <input type="checkbox" id="gc_rewrite_prompt">
                    <span>Rewrite my prompt for the other AI</span>
                </label>
                <button class="gc_info_toggle" type="button" data-gc-info-target="gc_info_rewrite_prompt" aria-expanded="false" aria-label="Details" title="Details: copied text only \u2014 graphic guidance becomes a fade-to-black direction and a non-graphic framing line is added.">&#9432;</button>
                <small class="gc_info_text" id="gc_info_rewrite_prompt" hidden>Copied text only \u2014 what you typed in the panel is never changed. Graphic guidance becomes a fade-to-black direction, crude wording is softened, and a framing line is added telling the other AI to write the beat through emotion, tension and implication. This lowers refusals when the softened history alone is not enough; it does not guarantee the other AI accepts.</small>
            </div>
                </div>
            </div>
            <div class="flex-container alignItemsCenter flexGap5">
                <label for="gc_budget"><small>History token budget</small></label>
                <input id="gc_budget" class="text_pole textarea_compact widthNatural" type="number" min="500" step="500">
                <small>(blank = your ST context size)</small>
                <button id="gc_refresh" class="menu_button" type="button">Refresh history</button>
                <button id="gc_download_only" class="menu_button" type="button">Download .txt only</button>
            </div>
            <small id="gc_stats">—</small>
            <div class="flex-container alignItemsCenter flexGap5">
                <label for="gc_question"><b>Your guidance for the other AI (optional)</b></label>
                <button id="gc_reuse_guidance" class="menu_button" type="button" title="Put your last copied guidance back into the box.">Reuse last guidance</button>
            </div>
            <textarea id="gc_question" class="text_pole" rows="4" placeholder="Leave empty and the other AI invents the next reply freely from the story — or type a beat, direction, or question to steer it. e.g. Has anything contradicted what was established earlier?"></textarea>
            <small id="gc_counts">—</small>
            <div class="gc_actions">
                <!-- v2.0.4: three export buttons only (2026-11-26).
                     Removed from this panel: "Copy for any AI" (gc_send),
                     "Open provider & copy prompt" (gc_open_provider),
                     "Insert reply from clipboard" (gc_insert_reply).
                     Their handlers (onSend/onCopyAll, onOpenProvider,
                     onInsertReply) are still in this file, unbound — to
                     restore a button, re-add its line here and its
                     click binding below. See DESIGN.md v2.0.4. -->
                <button id="gc_download_copy" class="menu_button" type="button"><b>Download TXT &amp; copy prompt</b></button>
                <button id="gc_copy_only" class="menu_button" type="button">Copy prompt only</button>
                <button id="gc_preview_btn" class="menu_button" type="button">Preview prompt</button>
            </div>
            <div class="flex-container alignItemsCenter flexGap5">
                <label class="checkbox_label" for="gc_overwrite_download" title="Downloads use the same filename each time, so the browser asks whether to replace the existing file instead of saving a (1), (2) copy. Needs a Chromium browser; off (default) keeps the timestamped filename, so downloads never collide."><input type="checkbox" id="gc_overwrite_download"> <span>Overwrite existing file</span></label>
                <small>Same filename each time — the browser asks to replace it.</small>
            </div>
            <textarea id="gc_preview" class="text_pole" rows="6" spellcheck="false" readonly placeholder="Preview appears here (read-only — edit the standing prompt or your guidance above, then preview again)."></textarea>
            <small id="gc_panel_status">Idle.</small>
        </div>
    </div>`;
    document.body.insertAdjacentHTML('beforeend', html);

    // Preset picker: Custom + one option per core preset. Built with
    // DOM nodes, not innerHTML, so no preset label can ever inject markup.
    const presetSel = document.querySelector('#gc_preset');
    if (presetSel) {
        presetSel.replaceChildren();
        const customOpt = document.createElement('option');
        customOpt.value = 'custom';
        customOpt.textContent = 'Custom / my own text';
        presetSel.appendChild(customOpt);
        for (const preset of PROMPT_PRESETS) {
            const opt = document.createElement('option');
            opt.value = preset.id;
            opt.textContent = preset.label;
            presetSel.appendChild(opt);
        }
        presetSel.value = resolvePresetId(getSettings().standingPrompt);
    }
    $('#gc_preset').on('change', function () {
        const preset = getPreset($(this).val());
        if (!preset) return; // "custom" leaves the current text untouched
        getSettings().standingPrompt = preset.text;
        saveSettings();
        const ta = document.querySelector('#gc_standing');
        if (ta) ta.value = preset.text;
        setStatus(`Standing prompt set to "${preset.label}" — you can still edit the text.`);
    });

    let saveTimer = null;
    $('#gc_standing').on('input', function () {
        clearTimeout(saveTimer);
        const value = $(this).val();
        const sel = document.querySelector('#gc_preset');
        if (sel) sel.value = resolvePresetId(value);
        saveTimer = setTimeout(() => { getSettings().standingPrompt = value; saveSettings(); }, 400);
    });
    $('#gc_include_standing').on('change', function () {
        getSettings().includeStanding = !!$(this).prop('checked');
        saveSettings();
    });
    $('#gc_include_mature').on('change', function () {
        getSettings().includeMature = !!$(this).prop('checked');
        saveSettings();
        setStatus(getSettings().includeMature
            ? 'Mature primer ON — it will be prepended before the standing prompt.'
            : 'Mature primer OFF.');
    });
    $('#gc_include_personality').on('change', function () {
        getSettings().includePersonality = !!$(this).prop('checked');
        saveSettings();
        setStatus(getSettings().includePersonality
            ? 'Personality ON — the character card personality summary will be sent in the Character context block.'
            : 'Personality OFF.');
    });
    $('#gc_include_scenario').on('change', function () {
        getSettings().includeScenario = !!$(this).prop('checked');
        saveSettings();
        setStatus(getSettings().includeScenario
            ? 'Scenario ON — the character card scenario will be sent in the Character context block.'
            : 'Scenario OFF.');
    });
    $('#gc_sanitize_history').on('change', async function () {
        getSettings().sanitizeHistory = !!$(this).prop('checked');
        saveSettings();
        prepared = null; preparedKey = '';
        setStatus(getSettings().sanitizeHistory
            ? 'History rephrasing ON — the downloaded .txt will be softened for the other AI; your chat is unchanged.'
            : 'History rephrasing OFF — the downloaded .txt will be verbatim.');
        if (hasChat()) { await prepareContext(); refreshPanel(); }
    });
    $('#gc_censor_thoughts').on('change', async function () {
        getSettings().censorThoughts = !!$(this).prop('checked');
        saveSettings();
        prepared = null; preparedKey = '';
        setStatus(getSettings().censorThoughts
            ? 'Censor internal thoughts ON — *\'...\'* thoughts will be removed from the exported history; your chat is unchanged.'
            : 'Censor internal thoughts OFF — the exported history will include thoughts verbatim.');
        if (hasChat()) { await prepareContext(); refreshPanel(); }
    });
    $('#gc_rewrite_prompt').on('change', function () {
        getSettings().rewritePrompt = !!$(this).prop('checked');
        saveSettings();
        setStatus(getSettings().rewritePrompt
            ? 'Prompt rewriting ON — the copied prompt will be made safe for the other AI; your typed prompt stays as-is.'
            : 'Prompt rewriting OFF — your prompt is copied exactly as typed.');
    });
    $('#gc_attach').on('change', async function () {
        getSettings().attachHistory = !!$(this).prop('checked');
        saveSettings();
        if (getSettings().attachHistory) { await prepareContext(); refreshPanel(); }
    });
    let budgetTimer = null;
    $('#gc_budget').on('input', function () {
        clearTimeout(budgetTimer);
        const value = Number($(this).val());
        budgetTimer = setTimeout(async () => {
            getSettings().budgetTokens = Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
            saveSettings();
            prepared = null; preparedKey = '';
            await prepareContext();
            refreshPanel();
        }, 600);
    });
    $('#gc_refresh').on('click', async () => { await prepareContext(true); refreshPanel(); setStatus('History refreshed.'); });
    $('#gc_download_only').on('click', onDownloadOnly);
    $('#gc_overwrite_download').on('change', function () { onOverwriteToggle($(this).prop('checked')); });
    $('#gc_download_copy').on('click', onDownloadAndCopy);
    $('#gc_copy_only').on('click', onCopyOnly);
    $('#gc_preview_btn').on('click', onPreview);
    $('#gc_reuse_guidance').on('click', onReuseGuidance);
    $('#gc_provider').on('change', function () {
        getSettings().provider = $(this).val();
        saveSettings();
        refreshPanel();
        setStatus(`Provider set to ${getSettings().provider}.`);
    });
    $('#gc_custom_url').on('input', function () {
        getSettings().customUrl = $(this).val().trim();
        saveSettings();
    });
    $('#gc_include_description').on('change', async function () {
        getSettings().includeDescription = !!$(this).prop('checked');
        saveSettings();
        prepared = null; preparedKey = '';
        if (hasChat()) { await prepareContext(); refreshPanel(); }
    });
    $('#gc_include_summary').on('change', async function () {
        getSettings().includeSummary = !!$(this).prop('checked');
        saveSettings();
        prepared = null; preparedKey = '';
        if (hasChat()) { await prepareContext(); refreshPanel(); }
    });
    $('#gc_question').on('input', function () {
        const counts = document.querySelector('#gc_counts');
        if (counts) {
            const fileChars = prepared && prepared.fileText ? prepared.fileText.length : 0;
            counts.textContent = `Guidance: ${$(this).val().length} characters. History file: ${fileChars} characters. Last guidance saved: ${getSettings().lastGuidance ? 'yes' : 'no'}.`;
        }
    });
    wireInfoToggles();
    $('#gc_panel_close').on('click', closePanel);
    $('#aiChatOverlay').on('click', function (e) { if (e.target === this) closePanel(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closePanel(); });

    initWandMenu();
}

// Wand menu, with bounded retry (from EAA 2.1.3): 1.14.0 appended once
// and gave up silently if #extensionsMenu did not exist yet, which is
// how a wand entry can go missing with no error. Retries 10x at 500ms.
function initWandMenu(attempt) {
    if (document.querySelector('#gc_wand_container')) return;
    const menu = document.querySelector('#extensionsMenu');
    if (!menu) {
        if ((attempt || 0) < 10) setTimeout(() => initWandMenu((attempt || 0) + 1), 500);
        return;
    }
    menu.insertAdjacentHTML('beforeend', `
        <div id="gc_wand_container" class="extension_container">
            <div id="gc_wand_item" class="list-group-item flex-container flexGap5 alignItemsCenter" style="cursor:pointer">
                <i class="fa-solid fa-comments"></i><span>AI Chat Helper</span>
            </div>
        </div>`);
    $('#gc_wand_item').on('click', () => openPanel());
}

// 2.0.1 compact drawer (same treatment as Continuity Suite 1.0.5/1.0.6):
// main view is one compact row (Enabled toggle + one-line summary +
// Details + info icon) plus a full-width Open button — no paragraphs.
// The long explanation moved to the info pop-up (GC_HELP_TEXT); the
// quick actions (provider, copy, download, preview, open provider)
// live in Details and call the same handlers as the panel buttons.
// No behaviour change: same ids for Enabled/Open/status, same
// settings keys, same panel, same wand entry.
const GC_HELP_TEXT = `<b>AI Chat Helper</b><br><br>Ask another AI about the current roleplay without leaving SillyTavern. The panel prepares a size-limited chat-history .txt (in ST's export format, capped at your context size) and one copy-paste block from your standing prompt + your guidance (which may be empty). Copy it, paste it into any AI chat, and attach the history file if you downloaded one.<br><br>Downloads: the history .txt filename includes a timestamp by default, so repeated downloads never collide. Turn on "Overwrite existing file" (in the panel, and in Details in the drawer) to use the same filename every time — the browser then asks whether to replace the existing file. That prompt needs a Chromium browser and a download started from a button click; in other browsers, or when the browser saves downloads automatically, it still saves a new (1), (2) copy instead.<br><br>Shows in the wand menu when Enabled. Off hides the menu item, closes and blocks the panel, and disables the Open button below. The extension still loads — for a full off, use Manage extensions (top right) → toggle off → reload page.`;

function buildSettingsUi() {
    if (document.querySelector('#ai_chat_helper_settings')) return;
    const html = `
    <div id="ai_chat_helper_settings" class="extension_settings_block">
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>AI Chat Helper</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="gc_row">
                    <label class="checkbox_label" for="gc_enabled" title="Shows AI Chat Helper in the wand menu.">
                        <input type="checkbox" id="gc_enabled" ${getSettings().enabled ? 'checked' : ''}>
                        <span>Enabled</span>
                    </label>
                    <span class="gc_summary" title="Ask another AI about the current roleplay.">Ask another AI about this roleplay.</span>
                    <button id="gc_details" class="menu_button gc_btn" type="button">Details</button>
                    <button id="gc_help" class="menu_button gc_btn gc_help" type="button" title="About AI Chat Helper" aria-label="About AI Chat Helper"><span class="st_info_icon" aria-hidden="true">i</span></button>
                </div>
                <div class="gc_open_row">
                    <button id="gc_open_panel" class="menu_button" type="button">Open AI Chat Helper</button>
                </div>
                <div class="gc_detail" id="gc_detail" hidden>
                    <div class="flex-container alignItemsCenter flexGap5">
                        <label for="gc_provider_drawer"><b>External AI</b></label>
                        <select id="gc_provider_drawer" class="text_pole widthNatural">
                            <option value="Gemini">Gemini</option>
                            <option value="ChatGPT">ChatGPT</option>
                            <option value="Claude">Claude</option>
                            <option value="Copilot">Copilot</option>
                            <option value="Perplexity">Perplexity</option>
                            <option value="Custom">Custom site</option>
                        </select>
                    </div>
                    <button id="gc_drawer_download_copy" class="menu_button" type="button">Download TXT &amp; copy prompt</button>
                    <div class="flex-container alignItemsCenter flexGap5">
                        <label class="checkbox_label" for="gc_overwrite_download_drawer" title="Downloads use the same filename each time, so the browser asks whether to replace the existing file instead of saving a (1), (2) copy. Needs a Chromium browser; off (default) keeps the timestamped filename, so downloads never collide."><input type="checkbox" id="gc_overwrite_download_drawer"> <span>Overwrite existing file</span></label>
                    </div>
                    <button id="gc_drawer_copy_only" class="menu_button" type="button">Copy prompt only</button>
                    <button id="gc_drawer_preview" class="menu_button" type="button">Preview prompt</button>
                    <small id="gc_status">Idle.</small>
                </div>
                <small class="gc_ver">v2.0.6 — Details holds the quick actions.</small>
            </div>
        </div>
    </div>`;
    // Sit directly above Scene Anchor when its block already exists;
    // otherwise append — Scene Anchor loads after us (loading_order 99)
    // and appends below, so the order holds either way.
    const anchorBlock = document.querySelector('#scene_anchor_settings');
    if (anchorBlock && anchorBlock.parentNode) {
        anchorBlock.insertAdjacentHTML('beforebegin', html);
    } else {
        $('#extensions_settings').append(html);
    }
    $('#gc_enabled').on('change', function () { getSettings().enabled = !!$(this).prop('checked'); saveSettings(); applyEnabledState(); setStatus(getSettings().enabled ? 'Enabled.' : 'Disabled \u2014 hidden from the wand menu.'); });
    $('#gc_open_panel').on('click', () => openPanel());
    const detail = document.querySelector('#gc_detail');
    const detailsBtn = document.querySelector('#gc_details');
    if (detailsBtn && detail) {
        detailsBtn.addEventListener('click', () => {
            detail.hidden = !detail.hidden;
            detailsBtn.textContent = detail.hidden ? 'Details' : 'Hide';
            if (!detail.hidden) {
                const sel = document.querySelector('#gc_provider_drawer');
                if (sel) sel.value = getSettings().provider || 'Gemini';
                syncOverwriteCheckboxes();
            }
        });
    }
    $('#gc_help').on('click', () => { callGenericPopup(GC_HELP_TEXT, POPUP_TYPE.TEXT, '', { okButton: 'Close' }); });
    $('#gc_provider_drawer').on('change', function () {
        getSettings().provider = $(this).val();
        saveSettings();
        refreshPanel();
        setStatus(`Provider set to ${getSettings().provider}.`);
    });
    $('#gc_drawer_download_copy').on('click', onDownloadAndCopy);
    $('#gc_drawer_copy_only').on('click', onCopyOnly);
    $('#gc_drawer_preview').on('click', onPreview);
    $('#gc_overwrite_download_drawer').on('change', function () { onOverwriteToggle($(this).prop('checked')); });
    wireInfoToggles();
}

export async function init() {
    if (initialized) return;
    initialized = true;
    getSettings();
    migrateExternalSettings();
    buildSettingsUi();
    buildPanel();
    applyEnabledState();
    if (event_types.CHAT_CHANGED) {
        // v2.0.0 fix: 1.14.0 re-opened the whole panel here, which
        // re-focused the guidance box and re-ran prepare on every chat
        // change while the panel was open. Now it only clears the cache
        // and refreshes the stats in place.
        eventSource.on(event_types.CHAT_CHANGED, async () => {
            prepared = null; preparedKey = '';
            if (document.querySelector('#aiChatOverlay')?.style.display === 'flex' && hasChat()) {
                await prepareContext();
                refreshPanel();
            }
        });
    }
    console.log('[AIChatHelper] initialized (v2.0.6)');
}
