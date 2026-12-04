// Story Handoff v1.3.0 — hands the current roleplay to a hosted
// chat AI so it can draft HIS next reply, as his persona, in first
// person.
//
// v1.3.0: five new include toggles (Author's Note, Scenario split
// out of the card, Example dialogues, System prompt, Post-history
// instructions), the include group collapses behind a heading
// with an on-count, a live size estimate sits in the group, and
// the left panel pops out to a large center view and back (the
// Author's Note move-to-center pattern) with all state preserved.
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
    normalizePanelMode,
    panelMode,
    countIncludesOn,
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
    includeAuthorsNote: true,
    includeScenario: true,
    includeExamples: true,
    includeSystemPrompt: true,
    includePostHistory: true,
    promptInFile: false,
    // The include checkbox group is collapsible (v1.3.0): with
    // twelve toggles it dominated the panel, so it starts collapsed
    // and the heading carries the on-count. Persisted per owner.
    includesOpen: false,
    panelOpen: false,
    // Panel display mode (v1.3.0): 'side' dock or 'center' pop-out
    // (the Author's Note move-to-center pattern). Persisted, so the
    // panel reopens the way it was left.
    panelMode: 'side',
    lastExport: null,
};

// The include toggles, in display order: [settings key, checkbox
// class, label, help key]. One list drives the controls HTML, the
// settings normalisation, the sync, the wiring, the on-count in
// the collapsible heading, and the include map for the export —
// add a toggle here and nowhere else.
const INCLUDE_SPEC = [
    ['includeCard', 'sh_inc_card', 'Character card', 'includeCard'],
    ['includeScenario', 'sh_inc_scenario', 'Scenario', 'includeScenario'],
    ['includePersona', 'sh_inc_persona', 'Persona', 'includePersona'],
    ['includeAuthorsNote', 'sh_inc_authors_note', "Author's Note", 'includeAuthorsNote'],
    ['includeLorebook', 'sh_inc_lorebook', 'Lorebook (world info)', 'includeLorebook'],
    ['includeLedger', 'sh_inc_ledger', 'Consistent Story ledger', 'includeLedger'],
    ['includeSummary', 'sh_inc_summary', 'Story summary (Summarize)', 'includeSummary'],
    ['includeExamples', 'sh_inc_examples', 'Example dialogues', 'includeExamples'],
    ['includeSystemPrompt', 'sh_inc_system', 'System prompt', 'includeSystemPrompt'],
    ['includePostHistory', 'sh_inc_posthistory', 'Post-history instructions', 'includePostHistory'],
    ['includeTranscript', 'sh_inc_transcript', 'Transcript', 'includeTranscript'],
    ['promptInFile', 'sh_prompt_in_file', 'Prompt at top of the downloaded file', 'promptInFile'],
];
const INCLUDE_KEYS = INCLUDE_SPEC.map(([key]) => key);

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
    for (const key of ['enabled', ...INCLUDE_KEYS, 'includeFraming', 'panelOpen', 'includesOpen']) {
        stored[key] = !!stored[key];
    }
    stored.panelMode = normalizePanelMode(stored.panelMode);
    return stored;
}

function hasChat() {
    const ctx = getContext();
    return (ctx.characterId !== undefined && ctx.characterId !== null) || !!ctx.groupId;
}

// Character card fields via SillyTavern's own resolver (macros
// substituted, per-chat overrides honoured) — the same text the
// app itself puts into generations. Falls back to the raw card.
// v1.3.0: also resolves the example dialogues, the system prompt
// in effect, and the post-history instructions, from the same
// resolver (its `system` is the chat system-prompt override or the
// card's, its `jailbreak` is the card's post-history instructions,
// its `mesExamples` honours the per-chat example override). The
// resolver returns '' for system/jailbreak when the owner has the
// "prefer character" toggles off, so those two fall back to the
// raw override/card values — the export should carry what the
// card/chat actually says, not the preset preference.
// The connection preset's global MAIN prompt is deliberately not
// gathered: this build exposes no clean getter for it to
// extensions (see DESIGN.md v1.3.0).
function gatherCard() {
    const ctx = getContext();
    const ch = ctx.characters?.[ctx.characterId] ?? {};
    const meta = ctx.chatMetadata ?? {};
    const raw = {
        description: String(ch.description || '').trim(),
        personality: String(ch.personality || '').trim(),
        scenario: String(ch.scenario || '').trim(),
        examples: String(meta.mes_example || ch.mes_example || ch.data?.mes_example || '').trim(),
        systemPrompt: String(meta.system_prompt || ch.data?.system_prompt || ch.system_prompt || '').trim(),
        postHistory: String(ch.data?.post_history_instructions || ch.post_history_instructions || '').trim(),
    };
    try {
        if (typeof ctx.getCharacterCardFields === 'function') {
            const fields = ctx.getCharacterCardFields() || {};
            return {
                description: String(fields.description || '').trim() || raw.description,
                personality: String(fields.personality || '').trim() || raw.personality,
                scenario: String(fields.scenario || '').trim() || raw.scenario,
                examples: String(fields.mesExamples || '').trim() || raw.examples,
                systemPrompt: String(fields.system || '').trim() || raw.systemPrompt,
                postHistory: String(fields.jailbreak || '').trim() || raw.postHistory,
                scenarioFromOverride: !!String(meta.scenario ?? '').trim(),
            };
        }
    } catch { /* fall through to the raw card */ }
    return { ...raw, scenarioFromOverride: !!String(meta.scenario ?? '').trim() };
}

// This chat's Author's Note, exactly as SillyTavern stores and
// applies it: the per-chat note_prompt in chat metadata (the
// authors-note module's own key). No global/default note exists
// in this build — the note is per-chat by design upstream.
function gatherAuthorsNote() {
    const ctx = getContext();
    return String(ctx.chatMetadata?.note_prompt ?? '').trim();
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

// Assemble the context file from the CURRENT settings and chat —
// the single path both Download and the live size estimate use,
// so the estimate can never drift from what a download would
// produce. Lorebook selection is the triggered-only filter in
// gatherWorldEntries (constant + keyword-matched against the
// exported transcript), never the whole book.
async function buildCurrentFile() {
    const ctx = getContext();
    const s = settings();
    const { transcript, ledger, worldEntries } = await gatherExport();
    const card = gatherCard();
    return buildContextFile({
        charName: charName(),
        dateStr: new Date().toLocaleString(),
        card,
        persona: gatherPersona(),
        authorsNote: gatherAuthorsNote(),
        examples: card.examples,
        systemPrompt: card.systemPrompt,
        postHistory: card.postHistory,
        scenarioFromOverride: card.scenarioFromOverride,
        worldEntries,
        ledger,
        summary: latestSummary(ctx.chat),
        transcript,
        include: {
            card: s.includeCard,
            persona: s.includePersona,
            lorebook: s.includeLorebook,
            ledger: s.includeLedger,
            summary: s.includeSummary,
            transcript: s.includeTranscript,
            authorsNote: s.includeAuthorsNote,
            scenario: s.includeScenario,
            examples: s.includeExamples,
            systemPrompt: s.includeSystemPrompt,
            postHistory: s.includePostHistory,
        },
        promptInFile: s.promptInFile,
        promptText: currentPrompt(),
    });
}

// Live size estimate in the panel/drawer: rebuilt (debounced) on
// every include/count/mode change, so the owner sees the file's
// approximate size BEFORE copying or downloading. Gathering is
// read-only and local (no model call), so this stays cheap.
let estimateTimer = null;
function refreshEstimate() {
    clearTimeout(estimateTimer);
    estimateTimer = setTimeout(async () => {
        const els = document.querySelectorAll('.sh_estimate');
        if (!els.length) return;
        if (!settings().enabled || !hasChat()) {
            for (const el of els) el.textContent = 'Open a chat to see the context file estimate.';
            return;
        }
        try {
            const built = await buildCurrentFile();
            const text = `Context file estimate: ~${built.approxTokens} tokens (${built.markdown.length} characters), ${built.messageCount} messages — ${built.sections.length ? built.sections.join(', ') : 'no sections'}.`;
            for (const el of document.querySelectorAll('.sh_estimate')) el.textContent = text;
        } catch { /* the estimate is advisory; a failure stays silent */ }
    }, 250);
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
        const built = await buildCurrentFile();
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
    const includeRows = INCLUDE_SPEC.map(([key, cls, label, help]) =>
        `        <label class="checkbox_label"><input type="checkbox" class="${cls}" ${s[key] ? 'checked' : ''}><span>${label}</span>${helpIconHtml(help)}</label>`,
    ).join('\n');
    return `
        <label class="checkbox_label"><input type="checkbox" class="sh_enabled" ${s.enabled ? 'checked' : ''}><span>Enabled</span>${helpIconHtml('enabled')}</label>
        <div class="sh_inc ${s.includesOpen ? 'open' : ''}">
            <div class="sh_inc_head" role="button" tabindex="0" title="Show or hide the include list">
                <i class="fa-solid ${s.includesOpen ? 'fa-chevron-down' : 'fa-chevron-right'} sh_inc_chev"></i>
                <span class="sh_inc_title">Include in the context file</span>
                <span class="sh_inc_count">${countIncludesOn(s, INCLUDE_KEYS)} of ${INCLUDE_KEYS.length} on</span>
                ${helpIconHtml('includesToggle')}
            </div>
            <div class="sh_inc_body">
${includeRows}
                <div class="sh_numrow">
                    <label><span>Transcript messages</span>${helpIconHtml('transcriptCount')}<input class="sh_count text_pole widthUnset" type="number" min="1" max="10000" value="${s.transcriptCount}"></label>
                </div>
                <div class="sh_statusrow">${helpIconHtml('estimate')}<div class="sh_estimate">Estimating…</div></div>
            </div>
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
        for (const [key, cls] of INCLUDE_SPEC) setChecked(`.${cls}`, s[key]);
        setChecked('.sh_framing', s.includeFraming);
        const inc = root.querySelector('.sh_inc');
        if (inc) {
            inc.classList.toggle('open', !!s.includesOpen);
            const chev = inc.querySelector('.sh_inc_chev');
            if (chev) chev.className = `fa-solid ${s.includesOpen ? 'fa-chevron-down' : 'fa-chevron-right'} sh_inc_chev`;
            const count = inc.querySelector('.sh_inc_count');
            if (count) count.textContent = `${countIncludesOn(s, INCLUDE_KEYS)} of ${INCLUDE_KEYS.length} on`;
        }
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
    for (const [key, cls] of INCLUDE_SPEC) {
        const el = root.querySelector(`.${cls}`);
        if (el) el.addEventListener('change', (e) => {
            settings()[key] = e.target.checked;
            save();
            syncControlsFromSettings();
            refreshEstimate();
        });
    }
    wireCheck('.sh_framing', 'includeFraming');
    // Collapsible include group: the heading toggles the body in
    // BOTH surfaces via the shared includesOpen setting (sync
    // mirrors it). The help icon inside the heading must not toggle.
    const incHead = root.querySelector('.sh_inc_head');
    if (incHead) {
        const toggle = () => {
            settings().includesOpen = !settings().includesOpen;
            save();
            syncControlsFromSettings();
            refreshEstimate();
        };
        incHead.addEventListener('click', (e) => {
            if (e.target.closest('.sh_help')) return;
            toggle();
        });
        incHead.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); }
        });
    }
    const countEl = root.querySelector('.sh_count');
    countEl.addEventListener('change', () => {
        const n = Number(countEl.value);
        settings().transcriptCount = Number.isFinite(n) && n >= 1 ? Math.floor(n) : defaultSettings.transcriptCount;
        countEl.value = settings().transcriptCount;
        save();
        syncControlsFromSettings();
        refreshEstimate();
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
            <div class="sh_panel_controls">
                <div class="sh_panel_popout" title="Pop out to a large center view (click again there to collapse back)"><i class="floating_panel_maximize fa-fw fa-solid fa-window-maximize"></i></div>
                <div class="fa-fw fa-solid fa-circle-xmark floating_panel_close sh_panel_close" title="Close Story Handoff panel"></div>
            </div>
        </div>
        <div class="sh_body">${controlsHtml(s)}</div>`;
    document.body.appendChild(panel);
    wireControls(panel);
    panel.querySelector('.sh_panel_close').addEventListener('click', () => setPanelOpen(false));
    panel.querySelector('.sh_panel_popout').addEventListener('click', () => {
        setPanelMode(panelMode(settings()) === 'center' ? 'side' : 'center');
    });
    applyPanelMode();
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
    // Left-drawer exclusivity (v1.3.0): opening this panel closes
    // the native left drawers first, the same way a native drawer
    // icon click does — this panel is a left-side surface and must
    // never overlap the Author's Note or the other left drawers.
    if (target) closeNativeDrawers();
    s.panelOpen = target;
    getContext().saveSettingsDebounced();
    const panel = document.getElementById('sh_panel');
    if (panel) panel.classList.toggle('open', target);
    if (target) { syncControlsFromSettings(); refreshEstimate(); }
    syncWandMenu();
}

// ---------- left-drawer exclusivity (v1.3.0) ----------
// SillyTavern's native top-bar drawers are exclusive BY CLASS:
// every navbar-icon click (script.js doNavbarIconClick) first
// closes every '.openDrawer:not(.pinnedOpen)' element and resets
// every '.openIcon' toggle, then opens its own drawer. The
// Author's Note is the exception in this build: a movable panel
// (#floatingPrompt) shown/hidden by its own module (display
// flex / #ANClose), outside the class system entirely — which is
// exactly how it and this panel used to overlap. This panel
// hooks both mechanisms, from both sides:
//  - opening the panel performs the native close-all first
//    (the same class flips) AND closes the Author's Note through
//    its own #ANClose button when it is visible;
//  - a MutationObserver on class changes closes the panel the
//    moment any native drawer gains .openDrawer, and a second
//    observer on #floatingPrompt's style closes it the moment
//    the Author's Note shows itself — the wand label re-syncs
//    through setPanelOpen either way.
// Pinned drawers (.pinnedOpen) are exempt, exactly as upstream.
// The center pop-out is the same element, so it is covered too —
// no side copy is ever left behind it.
function closeNativeDrawers() {
    for (const el of document.querySelectorAll('.openDrawer:not(.pinnedOpen)')) {
        el.classList.remove('openDrawer');
        el.classList.add('closedDrawer');
    }
    for (const el of document.querySelectorAll('.openIcon:not(.drawerPinnedOpen)')) {
        el.classList.remove('openIcon');
        el.classList.add('closedIcon');
    }
    // The Author's Note is the one left surface NOT in the drawer
    // class system in this build: it is a movable panel shown and
    // hidden by its own code (display:flex / hide via #ANClose).
    // Close it through its own close button — the native path,
    // transition and all — never by hand-setting its styles.
    const an = document.getElementById('floatingPrompt');
    if (an && getComputedStyle(an).display !== 'none') {
        document.getElementById('ANClose')?.click();
    }
}

function watchNativeDrawers() {
    const observer = new MutationObserver(() => {
        if (!settings().panelOpen) return;
        if (document.querySelector('.drawer-content.openDrawer:not(.pinnedOpen)')) {
            setPanelOpen(false);
        }
    });
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'], subtree: true });
    // The Author's Note shows itself by flipping its inline
    // display to flex (authors-note.js onANMenuItemClick), which
    // the class observer cannot see — watch that one element's
    // style/class directly and yield the left side to it. EDGE-
    // triggered, deliberately: the note's own close runs a fade
    // transition that keeps mutating its style while it is still
    // visible, and this panel closing the note (via #ANClose in
    // closeNativeDrawers) must not read that fade as "the note
    // opened" and close the panel in return — only a genuine
    // hidden-to-visible transition yields.
    const an = document.getElementById('floatingPrompt');
    if (an) {
        let anWasVisible = getComputedStyle(an).display !== 'none';
        const anObserver = new MutationObserver(() => {
            const visible = getComputedStyle(an).display !== 'none';
            const opened = visible && !anWasVisible;
            anWasVisible = visible;
            if (opened && settings().panelOpen) setPanelOpen(false);
        });
        anObserver.observe(an, { attributes: true, attributeFilter: ['style', 'class'] });
    }
    // Deterministic companion hook: the note is opened by ONE
    // user action — the #option_toggle_AN menu item (its handler
    // only ever SHOWS the note). Capture-phase, so the check runs
    // before that handler: if the note is currently hidden, this
    // click is about to open it, and the panel yields immediately
    // instead of depending on the note's fade completing.
    document.addEventListener('click', (event) => {
        if (!settings().panelOpen) return;
        if (!event.target.closest?.('#option_toggle_AN')) return;
        const note = document.getElementById('floatingPrompt');
        if (note && getComputedStyle(note).display === 'none') setPanelOpen(false);
    }, true);
}

// Pop-out (v1.3.0): the SAME panel element switches between the
// left dock and a large center view — the Author's Note pattern
// (its floatingPromptMaximize button swaps fa-window-maximize /
// fa-window-restore and toggles a maximized class that widens the
// panel to the chat column, centered, under the top bar). Because
// the element itself moves, every control state — checkboxes,
// the collapsible include group, mode, templates, extra request —
// is preserved by construction, and the drawer block keeps
// mirroring through the shared settings as usual. The native
// delegated handler is NOT reused: it acts on core .drawer-content
// elements inside #movingDivs, which this custom overlay is not,
// so the panel wires its own button with the same icon convention.
// The mode persists: closing from center and reopening returns to
// center, exactly as left.
function applyPanelMode() {
    const panel = document.getElementById('sh_panel');
    if (!panel) return;
    const center = panelMode(settings()) === 'center';
    panel.classList.toggle('maximized', center);
    const icon = panel.querySelector('.sh_panel_popout i');
    if (icon) icon.className = `floating_panel_maximize fa-fw fa-solid ${center ? 'fa-window-restore' : 'fa-window-maximize'}`;
    const btn = panel.querySelector('.sh_panel_popout');
    if (btn) btn.title = center
        ? 'Collapse back to the left side panel'
        : 'Pop out to a large center view (click again there to collapse back)';
}

function setPanelMode(mode) {
    settings().panelMode = normalizePanelMode(mode);
    getContext().saveSettingsDebounced();
    applyPanelMode();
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
    watchNativeDrawers();
    refreshEstimate();
    // Keep the estimate honest across chat switches (it is built
    // from the open chat; without this it would go stale on the
    // "open a chat" placeholder or the previous chat's numbers).
    try {
        const ctx = getContext();
        if (ctx.eventSource && ctx.eventTypes?.CHAT_CHANGED) {
            ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED, () => refreshEstimate());
        }
    } catch { /* the estimate still refreshes on every control change */ }
    console.log(LOG, 'active: left panel (side/center pop-out) + copy-prompt + stable-name context download for hosted-AI handoff');
}
