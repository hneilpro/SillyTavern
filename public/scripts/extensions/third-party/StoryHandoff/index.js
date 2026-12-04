// Story Handoff v1.1.0 — hands the current roleplay to a hosted
// chat AI so it can draft HIS next reply, as his persona, in first
// person.
//
// v1.1.0: the two wand-menu quick entries are replaced by ONE
// 'Show/Hide Story Handoff' entry that toggles a left-side panel
// holding the FULL controls (the same shared settings as the
// extensions-drawer block — one state, two surfaces).
//
// Two artifacts, two buttons (drawer block and panel alike):
//   - "Copy prompt": the instruction prompt on the clipboard,
//     ready to paste into the hosted chat.
//   - "Download context file": one Markdown file to attach there,
//     under a stable per-character filename (no timestamps, no
//     counters) so repeat downloads replace the same file.
//
// All assembly logic lives in handoff-core.js (pure, node-tested);
// this file only gathers live data from SillyTavern and wires the
// drawer block. It never creates, edits, or deletes character cards,
// chats, or any story data — it only reads.
import { getContext } from '../../../extensions.js';
import { user_avatar } from '../../../../script.js';
import {
    DEFAULT_PROMPT_TEMPLATE,
    DEFAULT_POLISH_TEMPLATE,
    MODE_LABELS,
    promptTemplateForMode,
    buildPrompt,
    withFraming,
    withExtraRequest,
    selectTranscript,
    latestSummary,
    selectWorldEntries,
    contextFileName,
    buildContextFile,
    panelToggleLabel,
    wandEntryVisible,
    panelVisible,
    helpIconHtml,
} from './handoff-core.js';

const MODULE = 'story_handoff';
const LOG = '[StoryHandoff]';

const defaultSettings = {
    enabled: true,
    mode: 'reply',
    promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    polishTemplate: DEFAULT_POLISH_TEMPLATE,
    includeFraming: true,
    extraRequest: '',
    transcriptCount: 50,
    includeCard: true,
    includePersona: true,
    includeLorebook: true,
    includeLedger: true,
    includeSummary: true,
    includeTranscript: true,
    promptInFile: false,
    panelOpen: false,
    lastExport: null,
};

function settings() {
    const ctx = getContext();
    const stored = ctx.extensionSettings[MODULE];
    if (!stored) {
        ctx.extensionSettings[MODULE] = { ...defaultSettings };
        return ctx.extensionSettings[MODULE];
    }
    for (const [key, value] of Object.entries(defaultSettings)) {
        if (stored[key] === undefined) stored[key] = value;
    }
    // Normalize types: a hand-edited or partially migrated settings
    // object must never reach the DOM interpolation in renderSettings
    // or the prompt builder in a surprising shape.
    if (stored.mode !== 'reply' && stored.mode !== 'polish') stored.mode = 'reply';
    const n = Number(stored.transcriptCount);
    stored.transcriptCount = Number.isFinite(n) && n >= 1 ? Math.floor(n) : defaultSettings.transcriptCount;
    for (const key of ['promptTemplate', 'polishTemplate', 'extraRequest']) {
        if (typeof stored[key] !== 'string') stored[key] = defaultSettings[key];
    }
    for (const key of ['enabled', 'includeCard', 'includePersona', 'includeLorebook', 'includeLedger', 'includeSummary', 'includeTranscript', 'promptInFile', 'includeFraming', 'panelOpen']) {
        stored[key] = !!stored[key];
    }
    return stored;
}

function hasChat() {
    const ctx = getContext();
    return (ctx.characterId !== undefined && ctx.characterId !== null) || !!ctx.groupId;
}

// Character card fields via SillyTavern's own resolver (macros
// substituted, per-chat scenario override honoured) — the same text
// the app itself puts into generations. Falls back to the raw card.
function gatherCard() {
    const ctx = getContext();
    try {
        if (typeof ctx.getCharacterCardFields === 'function') {
            const fields = ctx.getCharacterCardFields() || {};
            return {
                description: String(fields.description || '').trim(),
                personality: String(fields.personality || '').trim(),
                scenario: String(fields.scenario || '').trim(),
            };
        }
    } catch { /* fall through to the raw card */ }
    const ch = ctx.characters?.[ctx.characterId] ?? {};
    return {
        description: String(ch.description || '').trim(),
        personality: String(ch.personality || '').trim(),
        scenario: String(ch.scenario || '').trim(),
    };
}

// The current persona: name + description, with macros in the
// description resolved ({{user}} becomes the persona name, exactly
// as generations see it).
function gatherPersona() {
    const ctx = getContext();
    const powerUser = ctx.powerUserSettings ?? {};
    const name = String(powerUser.personas?.[user_avatar] ?? ctx.name1 ?? '').trim();
    let description = String(powerUser.persona_descriptions?.[user_avatar]?.description ?? '').trim();
    if (description) {
        try { description = String(ctx.substituteParams(description) ?? description).trim(); }
        catch { /* keep the raw description */ }
    }
    return { name, description };
}

function charName() {
    const ctx = getContext();
    return String(ctx.name2 || ctx.characters?.[ctx.characterId]?.name || 'Character').trim() || 'Character';
}

// Consistent Story's ledger for this chat, rendered hot + cold the
// same way that extension injects it. Read from its chat-metadata
// store via its own pure core (base snapshot selection +
// reconstruction + render), so delta-stored snapshots resolve
// correctly. Any failure — extension absent, no data, shape drift —
// reads as "no ledger", silently.
async function gatherLedger() {
    try {
        const ctx = getContext();
        const store = ctx.chatMetadata?.['consistent_story'];
        if (!store?.snapshots || !Object.keys(store.snapshots).length) return null;
        const core = await import('../ConsistentStory/story-core.js');
        const key = core.baseSnapshotKey(store.snapshots, ctx.chat);
        if (!key) return null;
        const state = core.reconstructState(store.snapshots, key);
        const { hot, cold } = core.renderState(state);
        if (!String(hot ?? '').trim() && !String(cold ?? '').trim()) return null;
        return { hot: String(hot ?? ''), cold: String(cold ?? '') };
    } catch { return null; }
}

// World info via SillyTavern's own sorted-entry API (global +
// character + chat + persona lorebooks, in the app's order), then
// the pure filter: constant entries always, keyword entries matched
// against the exported transcript.
async function gatherWorldEntries(scanText) {
    try {
        const wi = await import('../../../world-info.js');
        const entries = await wi.getSortedEntries();
        let options = {};
        try {
            const s = wi.getWorldInfoSettings();
            options = {
                caseSensitive: !!s.world_info_case_sensitive,
                matchWholeWords: !!s.world_info_match_whole_words,
            };
        } catch { /* defaults: substring, case-insensitive */ }
        return selectWorldEntries(entries, scanText, options);
    } catch { return []; }
}

async function gatherExport() {
    const ctx = getContext();
    const s = settings();
    const transcript = selectTranscript(ctx.chat, s.transcriptCount);
    const scanText = transcript.map(m => m.text).join('\n');
    const [ledger, worldEntries] = await Promise.all([
        s.includeLedger ? gatherLedger() : Promise.resolve(null),
        s.includeLorebook ? gatherWorldEntries(scanText) : Promise.resolve([]),
    ]);
    return { transcript, ledger, worldEntries };
}

function currentPrompt() {
    const s = settings();
    const persona = gatherPersona();
    const template = promptTemplateForMode(s.mode, {
        replyTemplate: s.promptTemplate,
        polishTemplate: s.polishTemplate,
    });
    const built = buildPrompt(template, {
        char: charName(),
        user: persona.name,
        persona: persona.description,
    });
    return withExtraRequest(withFraming(built, s.includeFraming), s.extraRequest);
}

// Clipboard with an honest fallback chain: the async Clipboard API
// first; if it is missing OR rejects (permission denied — common in
// non-secure contexts and some browsers), fall back to the legacy
// textarea + execCommand path and check its return value. Throws
// only when both paths genuinely failed, so the caller's error
// toast is truthful.
async function copyText(text) {
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(text);
            return;
        } catch { /* fall through to the legacy path */ }
    }
    const area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    let ok = false;
    try { ok = document.execCommand('copy'); }
    catch { ok = false; }
    finally { area.remove(); }
    if (!ok) throw new Error('clipboard copy failed on both paths');
}

function downloadFile(fileName, markdown) {
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function updateStatusLine() {
    const last = settings().lastExport;
    let text = 'No export yet.';
    if (last) {
        const sections = last.sections?.length ? last.sections.join(', ') : 'no sections';
        const mode = last.modeLabel ? ` (${last.modeLabel})` : '';
        text = `Last export${mode}: ${last.messages} messages, ~${last.approxTokens} tokens — ${sections}.`;
    }
    for (const el of document.querySelectorAll('.sh_status')) el.textContent = text;
}

// Textarea values reach settings on 'change' (blur). A button
// click blurs first in practice, but syncing explicitly here means
// a copy/download can never silently use a stale template or miss
// a just-typed extra request.
function syncDomInputs() {
    const s = settings();
    // Two surfaces (drawer block + panel) render the same controls
    // and are kept in sync, so reading every copy is safe — they all
    // hold the same value, and the last one read wins identically.
    for (const el of document.querySelectorAll('.sh_template')) {
        s[s.mode === 'polish' ? 'polishTemplate' : 'promptTemplate'] = el.value;
    }
    for (const el of document.querySelectorAll('.sh_extra')) {
        s.extraRequest = el.value;
    }
}

async function onCopyPrompt() {
    if (!settings().enabled) { toastr.error('Story Handoff is disabled — enable it first.'); return; }
    if (!hasChat()) { toastr.error('Open a chat first.'); return; }
    syncDomInputs();
    try {
        await copyText(currentPrompt());
        toastr.success(settings().mode === 'polish'
            ? 'Polish prompt copied — paste it into the hosted chat, then paste your guidance note right after it.'
            : 'Prompt copied — paste it into the hosted chat, then attach the context file.');
    } catch {
        toastr.error('Clipboard copy failed — check the browser\'s clipboard permission.');
    }
}

async function onDownload() {
    if (!settings().enabled) { toastr.error('Story Handoff is disabled — enable it first.'); return; }
    if (!hasChat()) { toastr.error('Open a chat first.'); return; }
    syncDomInputs();
    const s = settings();
    try {
        const { transcript, ledger, worldEntries } = await gatherExport();
        const built = buildContextFile({
            charName: charName(),
            dateStr: new Date().toLocaleString(),
            card: gatherCard(),
            persona: gatherPersona(),
            worldEntries,
            ledger,
            summary: latestSummary(getContext().chat),
            transcript,
            include: {
                card: s.includeCard,
                persona: s.includePersona,
                lorebook: s.includeLorebook,
                ledger: s.includeLedger,
                summary: s.includeSummary,
                transcript: s.includeTranscript,
            },
            promptInFile: s.promptInFile,
            promptText: currentPrompt(),
        });
        const fileName = contextFileName(charName());
        downloadFile(fileName, built.markdown);
        settings().lastExport = {
            at: new Date().toISOString(),
            fileName,
            mode: s.mode,
            modeLabel: MODE_LABELS[s.mode] ?? MODE_LABELS.reply,
            messages: built.messageCount,
            approxTokens: built.approxTokens,
            sections: built.sections,
        };
        getContext().saveSettingsDebounced();
        updateStatusLine();
        toastr.success(`Context file downloaded: ${fileName} (${built.messageCount} messages, ~${built.approxTokens} tokens).`);
    } catch (e) {
        console.error(LOG, 'export failed', e);
        toastr.error('Export failed — see the browser console for details.');
    }
}

// ---------- shared controls (drawer block + left panel) ----------
// ONE settings object, TWO surfaces: the extensions-drawer block
// and the left-side panel both render controlsHtml() and both are
// wired by wireControls(). Every change writes the settings and
// then mirrors them into the other surface via
// syncControlsFromSettings(), so the two can never diverge.

const templateKeyFor = (mode) => (mode === 'polish' ? 'polishTemplate' : 'promptTemplate');

function controlsHtml(s) {
    return `
        <label class="checkbox_label"><input type="checkbox" class="sh_enabled" ${s.enabled ? 'checked' : ''}><span>Enabled</span>${helpIconHtml('enabled')}</label>
        <div class="sh_section"><span>Include in the context file</span></div>
        <label class="checkbox_label"><input type="checkbox" class="sh_inc_card" ${s.includeCard ? 'checked' : ''}><span>Character card</span>${helpIconHtml('includeCard')}</label>
        <label class="checkbox_label"><input type="checkbox" class="sh_inc_persona" ${s.includePersona ? 'checked' : ''}><span>Persona</span>${helpIconHtml('includePersona')}</label>
        <label class="checkbox_label"><input type="checkbox" class="sh_inc_lorebook" ${s.includeLorebook ? 'checked' : ''}><span>Lorebook (world info)</span>${helpIconHtml('includeLorebook')}</label>
        <label class="checkbox_label"><input type="checkbox" class="sh_inc_ledger" ${s.includeLedger ? 'checked' : ''}><span>Consistent Story ledger</span>${helpIconHtml('includeLedger')}</label>
        <label class="checkbox_label"><input type="checkbox" class="sh_inc_summary" ${s.includeSummary ? 'checked' : ''}><span>Story summary (Summarize)</span>${helpIconHtml('includeSummary')}</label>
        <label class="checkbox_label"><input type="checkbox" class="sh_inc_transcript" ${s.includeTranscript ? 'checked' : ''}><span>Transcript</span>${helpIconHtml('includeTranscript')}</label>
        <label class="checkbox_label"><input type="checkbox" class="sh_prompt_in_file" ${s.promptInFile ? 'checked' : ''}><span>Prompt at top of the downloaded file</span>${helpIconHtml('promptInFile')}</label>
        <div class="sh_numrow">
            <label><span>Transcript messages</span>${helpIconHtml('transcriptCount')}<input class="sh_count text_pole widthUnset" type="number" min="1" max="10000" value="${s.transcriptCount}"></label>
        </div>
        <div class="sh_section"><span>Prompt</span><span class="sh_template_help_slot">${helpIconHtml(s.mode === 'polish' ? 'polishTemplate' : 'promptTemplate')}</span></div>
        <div class="sh_numrow">
            <label><span>Mode</span>${helpIconHtml('mode')}<select class="sh_mode text_pole widthUnset">
                <option value="reply" ${s.mode !== 'polish' ? 'selected' : ''}>Write my reply</option>
                <option value="polish" ${s.mode === 'polish' ? 'selected' : ''}>Polish my draft</option>
            </select></label>
        </div>
        <textarea class="sh_template text_pole" rows="8" spellcheck="false"></textarea>
        <label class="checkbox_label"><input type="checkbox" class="sh_framing" ${s.includeFraming ? 'checked' : ''}><span>Include mature-theme framing</span>${helpIconHtml('framing')}</label>
        <div class="sh_btnrow">
            <button class="menu_button sh_reset_template">Reset this mode's prompt to default</button>
        </div>
        <div class="sh_section"><span>Extra request (optional)</span>${helpIconHtml('extraRequest')}</div>
        <textarea class="sh_extra text_pole" rows="3" spellcheck="false" placeholder="One-off instruction added to the copied prompt, e.g. a tone or length ask."></textarea>
        <div class="sh_statusrow">${helpIconHtml('status')}<div class="sh_status"></div></div>
        <div class="sh_btnrow">
            <button class="menu_button sh_copy_prompt">Copy prompt</button>
            <button class="menu_button sh_download">Download context file</button>
        </div>`;
}

// Push the settings into every rendered surface. The field the
// user is actively typing in is never overwritten (its own change
// handler writes the setting on blur, then this mirrors it).
function syncControlsFromSettings() {
    const s = settings();
    for (const root of document.querySelectorAll('.sh_controls_root')) {
        const setChecked = (sel, val) => {
            const el = root.querySelector(sel);
            if (el) el.checked = !!val;
        };
        setChecked('.sh_enabled', s.enabled);
        setChecked('.sh_inc_card', s.includeCard);
        setChecked('.sh_inc_persona', s.includePersona);
        setChecked('.sh_inc_lorebook', s.includeLorebook);
        setChecked('.sh_inc_ledger', s.includeLedger);
        setChecked('.sh_inc_summary', s.includeSummary);
        setChecked('.sh_inc_transcript', s.includeTranscript);
        setChecked('.sh_prompt_in_file', s.promptInFile);
        setChecked('.sh_framing', s.includeFraming);
        const countEl = root.querySelector('.sh_count');
        if (countEl && document.activeElement !== countEl) countEl.value = s.transcriptCount;
        const modeEl = root.querySelector('.sh_mode');
        if (modeEl) modeEl.value = s.mode;
        const templateEl = root.querySelector('.sh_template');
        if (templateEl && document.activeElement !== templateEl) {
            templateEl.value = promptTemplateForMode(s.mode, {
                replyTemplate: s.promptTemplate,
                polishTemplate: s.polishTemplate,
            });
        }
        const slot = root.querySelector('.sh_template_help_slot');
        if (slot) slot.innerHTML = helpIconHtml(s.mode === 'polish' ? 'polishTemplate' : 'promptTemplate');
        const extraEl = root.querySelector('.sh_extra');
        if (extraEl && document.activeElement !== extraEl) extraEl.value = s.extraRequest ?? '';
    }
    updateStatusLine();
}

function wireControls(root) {
    const save = () => getContext().saveSettingsDebounced();
    const wireCheck = (sel, key) => {
        root.querySelector(sel).addEventListener('change', (e) => {
            settings()[key] = e.target.checked;
            save();
            syncControlsFromSettings();
        });
    };
    wireCheck('.sh_enabled', 'enabled');
    root.querySelector('.sh_enabled').addEventListener('change', syncWandMenu);
    wireCheck('.sh_inc_card', 'includeCard');
    wireCheck('.sh_inc_persona', 'includePersona');
    wireCheck('.sh_inc_lorebook', 'includeLorebook');
    wireCheck('.sh_inc_ledger', 'includeLedger');
    wireCheck('.sh_inc_summary', 'includeSummary');
    wireCheck('.sh_inc_transcript', 'includeTranscript');
    wireCheck('.sh_prompt_in_file', 'promptInFile');
    wireCheck('.sh_framing', 'includeFraming');
    const countEl = root.querySelector('.sh_count');
    countEl.addEventListener('change', () => {
        const n = Number(countEl.value);
        settings().transcriptCount = Number.isFinite(n) && n >= 1 ? Math.floor(n) : defaultSettings.transcriptCount;
        countEl.value = settings().transcriptCount;
        save();
        syncControlsFromSettings();
    });
    // One textarea serves both modes: it shows the current mode's
    // template, and switching the mode first saves whatever was
    // typed for the outgoing mode, then loads the incoming one.
    const templateEl = root.querySelector('.sh_template');
    templateEl.addEventListener('change', () => {
        settings()[templateKeyFor(settings().mode)] = templateEl.value;
        save();
        syncControlsFromSettings();
    });
    root.querySelector('.sh_mode').addEventListener('change', (e) => {
        settings()[templateKeyFor(settings().mode)] = templateEl.value;
        settings().mode = e.target.value === 'polish' ? 'polish' : 'reply';
        save();
        syncControlsFromSettings();
    });
    root.querySelector('.sh_reset_template').addEventListener('click', () => {
        const mode = settings().mode;
        settings()[templateKeyFor(mode)] = mode === 'polish' ? DEFAULT_POLISH_TEMPLATE : DEFAULT_PROMPT_TEMPLATE;
        save();
        syncControlsFromSettings();
        toastr.success('This mode\'s prompt reset to its built-in default.');
    });
    const extraEl = root.querySelector('.sh_extra');
    extraEl.addEventListener('change', () => {
        settings().extraRequest = extraEl.value;
        save();
        syncControlsFromSettings();
    });
    root.querySelector('.sh_copy_prompt').addEventListener('click', onCopyPrompt);
    root.querySelector('.sh_download').addEventListener('click', onDownload);
}

function renderSettings() {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container || document.getElementById('sh_settings_block')) return;
    const s = settings();
    const block = document.createElement('div');
    block.id = 'sh_settings_block';
    block.classList.add('sh_settings', 'sh_controls_root');
    block.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Story Handoff</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="sh_body">${controlsHtml(s)}</div>
            </div>
        </div>`;
    container.appendChild(block);
    wireControls(block);
    syncControlsFromSettings();
}

// ---------- left panel ----------
// A custom left overlay mirroring Consistent Story's scene panel
// (right side): the built-in left drawer (#left-nav-panel) is a
// core-managed surface whose open/pin state and content belong to
// the app's own AI-response configuration — it cannot host a
// dedicated panel with its own persisted toggle state, and opening
// it would bury these controls among core sections. The gallery
// popup is a bottom sheet, which the owner explicitly did not
// want. So: fixed left overlay, standard chrome vars, top-anchored
// under the top bar, stopping above the send form, header with the
// extension title and its own X close button.
function buildPanel() {
    if (document.getElementById('sh_panel')) return;
    const s = settings();
    const panel = document.createElement('div');
    panel.id = 'sh_panel';
    panel.classList.add('sh_panel', 'sh_settings', 'sh_controls_root');
    panel.innerHTML = `
        <div class="sh_panel_head">
            <b>Story Handoff</b>
            <button class="menu_button sh_panel_close" title="Close Story Handoff panel"><i class="fa-solid fa-xmark"></i></button>
        </div>
        <div class="sh_body">${controlsHtml(s)}</div>`;
    document.body.appendChild(panel);
    wireControls(panel);
    panel.querySelector('.sh_panel_close').addEventListener('click', () => setPanelOpen(false));
    // The panel NEVER opens itself (owner requirement, same rule
    // as the scene panel): it appears only when he toggles it, and
    // its open/closed state persists in the settings across
    // messages and reloads — left open, it is restored open here;
    // left closed, it stays closed. It is never restored while the
    // extension is disabled (syncWandMenu closes it in that case).
    if (panelVisible(s)) panel.classList.add('open');
    syncControlsFromSettings();
}

function setPanelOpen(open) {
    const s = settings();
    const target = !!open && s.enabled;
    s.panelOpen = target;
    getContext().saveSettingsDebounced();
    const panel = document.getElementById('sh_panel');
    if (panel) panel.classList.toggle('open', target);
    if (target) syncControlsFromSettings();
    syncWandMenu();
}

// ---------- wand menu (single toggle entry) ----------
// The standard extensions-menu mechanism: built-ins each own a
// <name>_wand_container inside #extensionsMenu (see the wandMenu
// template); third-party extensions create their own container the
// same way (AI Chat Helper's pattern, including its bounded retry —
// a single append attempt can silently miss if the menu is not in
// the DOM yet). ONE entry only: it toggles the left panel, and its
// label flips between 'Show Story Handoff' and 'Hide Story
// Handoff'. The entry exists (visible) only while the extension is
// enabled; disabling hides it and closes an open panel.
function renderWandMenu(attempt = 0) {
    if (document.getElementById('sh_wand_container')) return;
    const menu = document.getElementById('extensionsMenu');
    if (!menu) {
        if (attempt < 10) setTimeout(() => renderWandMenu(attempt + 1), 500);
        return;
    }
    const container = document.createElement('div');
    container.id = 'sh_wand_container';
    container.classList.add('extension_container');
    container.innerHTML = `
        <div id="sh_wand_toggle" class="list-group-item flex-container flexGap5 alignItemsCenter" style="cursor:pointer">
            <div class="fa-solid fa-file-export extensionsMenuExtensionButton"></div>
            <span class="sh_wand_label">Show Story Handoff</span>
        </div>`;
    menu.appendChild(container);
    container.querySelector('#sh_wand_toggle').addEventListener('click', () => setPanelOpen(!settings().panelOpen));
    syncWandMenu();
}

function syncWandMenu() {
    const s = settings();
    const container = document.getElementById('sh_wand_container');
    if (container) container.style.display = wandEntryVisible(s) ? '' : 'none';
    // Disabling the extension closes an open panel and clears the
    // persisted state, so re-enabling never resurrects it.
    if (!wandEntryVisible(s) && s.panelOpen) {
        s.panelOpen = false;
        getContext().saveSettingsDebounced();
        document.getElementById('sh_panel')?.classList.remove('open');
    }
    const label = document.querySelector('#sh_wand_toggle .sh_wand_label');
    if (label) label.textContent = panelToggleLabel(s.panelOpen);
}

export function init() {
    renderSettings();
    buildPanel();
    renderWandMenu();
    console.log(LOG, 'active: left panel + copy-prompt + stable-name context download for hosted-AI handoff');
}
