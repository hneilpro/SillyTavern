// Story Handoff v1.0.0 — hands the current roleplay to a hosted
// chat AI so it can draft HIS next reply, as his persona, in first
// person.
//
// Two artifacts, two buttons in the extensions drawer:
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
    for (const key of ['enabled', 'includeCard', 'includePersona', 'includeLorebook', 'includeLedger', 'includeSummary', 'includeTranscript', 'promptInFile', 'includeFraming']) {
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
    const el = document.getElementById('sh_status');
    if (!el) return;
    const last = settings().lastExport;
    if (!last) {
        el.textContent = 'No export yet.';
        return;
    }
    const sections = last.sections?.length ? last.sections.join(', ') : 'no sections';
    const mode = last.modeLabel ? ` (${last.modeLabel})` : '';
    el.textContent = `Last export${mode}: ${last.messages} messages, ~${last.approxTokens} tokens — ${sections}.`;
}

// Textarea values reach settings on 'change' (blur). A button
// click blurs first in practice, but syncing explicitly here means
// a copy/download can never silently use a stale template or miss
// a just-typed extra request.
function syncDomInputs() {
    const s = settings();
    const templateEl = document.getElementById('sh_template');
    if (templateEl) {
        s[s.mode === 'polish' ? 'polishTemplate' : 'promptTemplate'] = templateEl.value;
    }
    const extraEl = document.getElementById('sh_extra');
    if (extraEl) s.extraRequest = extraEl.value;
}

async function onCopyPrompt() {
    if (!settings().enabled) { toastr.error('Story Handoff is disabled — enable it first.'); return; }
    if (!hasChat()) { toastr.error('Open a chat first.'); return; }
    syncDomInputs();
    try {
        await copyText(currentPrompt());
        toastr.success(settings().mode === 'polish'
            ? 'Polish prompt copied — paste it into the hosted chat, then paste your draft right after it.'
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

function renderSettings() {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container || document.getElementById('sh_settings_block')) return;
    const s = settings();
    const block = document.createElement('div');
    block.id = 'sh_settings_block';
    block.classList.add('sh_settings');
    block.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Story Handoff</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="sh_body">
                    <label class="checkbox_label"><input type="checkbox" id="sh_enabled" ${s.enabled ? 'checked' : ''}><span>Enabled</span>${helpIconHtml('enabled')}</label>
                    <div class="sh_section"><span>Include in the context file</span></div>
                    <label class="checkbox_label"><input type="checkbox" id="sh_inc_card" ${s.includeCard ? 'checked' : ''}><span>Character card</span>${helpIconHtml('includeCard')}</label>
                    <label class="checkbox_label"><input type="checkbox" id="sh_inc_persona" ${s.includePersona ? 'checked' : ''}><span>Persona</span>${helpIconHtml('includePersona')}</label>
                    <label class="checkbox_label"><input type="checkbox" id="sh_inc_lorebook" ${s.includeLorebook ? 'checked' : ''}><span>Lorebook (world info)</span>${helpIconHtml('includeLorebook')}</label>
                    <label class="checkbox_label"><input type="checkbox" id="sh_inc_ledger" ${s.includeLedger ? 'checked' : ''}><span>Consistent Story ledger</span>${helpIconHtml('includeLedger')}</label>
                    <label class="checkbox_label"><input type="checkbox" id="sh_inc_summary" ${s.includeSummary ? 'checked' : ''}><span>Story summary (Summarize)</span>${helpIconHtml('includeSummary')}</label>
                    <label class="checkbox_label"><input type="checkbox" id="sh_inc_transcript" ${s.includeTranscript ? 'checked' : ''}><span>Transcript</span>${helpIconHtml('includeTranscript')}</label>
                    <label class="checkbox_label"><input type="checkbox" id="sh_prompt_in_file" ${s.promptInFile ? 'checked' : ''}><span>Prompt at top of the downloaded file</span>${helpIconHtml('promptInFile')}</label>
                    <div class="sh_numrow">
                        <label><span>Transcript messages</span>${helpIconHtml('transcriptCount')}<input id="sh_count" class="text_pole widthUnset" type="number" min="1" max="10000" value="${s.transcriptCount}"></label>
                    </div>
                    <div class="sh_section"><span>Prompt</span><span id="sh_template_help_slot">${helpIconHtml('promptTemplate')}</span></div>
                    <div class="sh_numrow">
                        <label><span>Mode</span>${helpIconHtml('mode')}<select id="sh_mode" class="text_pole widthUnset">
                            <option value="reply" ${s.mode !== 'polish' ? 'selected' : ''}>Write my reply</option>
                            <option value="polish" ${s.mode === 'polish' ? 'selected' : ''}>Polish my draft</option>
                        </select></label>
                    </div>
                    <textarea id="sh_template" class="text_pole sh_template" rows="8" spellcheck="false"></textarea>
                    <label class="checkbox_label"><input type="checkbox" id="sh_framing" ${s.includeFraming ? 'checked' : ''}><span>Include mature-theme framing</span>${helpIconHtml('framing')}</label>
                    <div class="sh_btnrow">
                        <button id="sh_reset_template" class="menu_button">Reset this mode's prompt to default</button>
                    </div>
                    <div class="sh_section"><span>Extra request (optional)</span>${helpIconHtml('extraRequest')}</div>
                    <textarea id="sh_extra" class="text_pole sh_template" rows="3" spellcheck="false" placeholder="One-off instruction added to the copied prompt, e.g. a tone or length ask."></textarea>
                    <div class="sh_statusrow">${helpIconHtml('status')}<div id="sh_status" class="sh_status"></div></div>
                    <div class="sh_btnrow">
                        <button id="sh_copy_prompt" class="menu_button">Copy prompt</button>
                        <button id="sh_download" class="menu_button">Download context file</button>
                    </div>
                </div>
            </div>
        </div>`;
    container.appendChild(block);
    const save = () => getContext().saveSettingsDebounced();
    const wireCheck = (id, key) => {
        block.querySelector(id).addEventListener('change', (e) => { settings()[key] = e.target.checked; save(); });
    };
    wireCheck('#sh_enabled', 'enabled');
    block.querySelector('#sh_enabled').addEventListener('change', updateWandVisibility);
    wireCheck('#sh_inc_card', 'includeCard');
    wireCheck('#sh_inc_persona', 'includePersona');
    wireCheck('#sh_inc_lorebook', 'includeLorebook');
    wireCheck('#sh_inc_ledger', 'includeLedger');
    wireCheck('#sh_inc_summary', 'includeSummary');
    wireCheck('#sh_inc_transcript', 'includeTranscript');
    wireCheck('#sh_prompt_in_file', 'promptInFile');
    wireCheck('#sh_framing', 'includeFraming');
    const countEl = block.querySelector('#sh_count');
    countEl.addEventListener('change', () => {
        const n = Number(countEl.value);
        settings().transcriptCount = Number.isFinite(n) && n >= 1 ? Math.floor(n) : defaultSettings.transcriptCount;
        countEl.value = settings().transcriptCount;
        save();
    });
    // One textarea serves both modes: it shows the current mode's
    // template, and switching the mode first saves whatever was
    // typed for the outgoing mode, then loads the incoming one.
    const templateEl = block.querySelector('#sh_template');
    const templateKeyFor = (mode) => (mode === 'polish' ? 'polishTemplate' : 'promptTemplate');
    const loadTemplate = () => {
        const st = settings();
        templateEl.value = promptTemplateForMode(st.mode, {
            replyTemplate: st.promptTemplate,
            polishTemplate: st.polishTemplate,
        });
        const slot = block.querySelector('#sh_template_help_slot');
        if (slot) slot.innerHTML = helpIconHtml(st.mode === 'polish' ? 'polishTemplate' : 'promptTemplate');
    };
    loadTemplate();
    templateEl.addEventListener('change', () => {
        settings()[templateKeyFor(settings().mode)] = templateEl.value;
        save();
    });
    block.querySelector('#sh_mode').addEventListener('change', (e) => {
        settings()[templateKeyFor(settings().mode)] = templateEl.value;
        settings().mode = e.target.value === 'polish' ? 'polish' : 'reply';
        save();
        loadTemplate();
    });
    block.querySelector('#sh_reset_template').addEventListener('click', () => {
        const mode = settings().mode;
        settings()[templateKeyFor(mode)] = mode === 'polish' ? DEFAULT_POLISH_TEMPLATE : DEFAULT_PROMPT_TEMPLATE;
        loadTemplate();
        save();
        toastr.success('This mode\'s prompt reset to its built-in default.');
    });
    const extraEl = block.querySelector('#sh_extra');
    extraEl.value = s.extraRequest ?? '';
    extraEl.addEventListener('change', () => { settings().extraRequest = extraEl.value; save(); });
    block.querySelector('#sh_copy_prompt').addEventListener('click', onCopyPrompt);
    block.querySelector('#sh_download').addEventListener('click', onDownload);
    updateStatusLine();
}

// ---------- wand menu (quick access) ----------
// The standard extensions-menu mechanism: built-ins each own a
// <name>_wand_container inside #extensionsMenu (see the wandMenu
// template); third-party extensions create their own container the
// same way (AI Chat Helper's pattern, including its bounded retry —
// a single append attempt can silently miss if the menu is not in
// the DOM yet). Both entries call the same handlers as the drawer
// buttons, so the current settings (mode, framing, extra request,
// include toggles) are honoured identically from either place.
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
        <div id="sh_wand_copy" class="list-group-item flex-container flexGap5 alignItemsCenter" style="cursor:pointer">
            <div class="fa-solid fa-copy extensionsMenuExtensionButton"></div>
            <span>Copy prompt</span>
        </div>
        <div id="sh_wand_download" class="list-group-item flex-container flexGap5 alignItemsCenter" style="cursor:pointer">
            <div class="fa-solid fa-download extensionsMenuExtensionButton"></div>
            <span>Download context file</span>
        </div>`;
    menu.appendChild(container);
    container.querySelector('#sh_wand_copy').addEventListener('click', onCopyPrompt);
    container.querySelector('#sh_wand_download').addEventListener('click', onDownload);
    updateWandVisibility();
}

function updateWandVisibility() {
    const container = document.getElementById('sh_wand_container');
    if (container) container.style.display = settings().enabled ? '' : 'none';
}

export function init() {
    renderSettings();
    renderWandMenu();
    console.log(LOG, 'active: copy-prompt + stable-name context download for hosted-AI handoff');
}
