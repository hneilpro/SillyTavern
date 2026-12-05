// Story Handoff v1.5.1 — hands the current roleplay to a hosted
// chat AI so it can draft HIS next reply, as his persona, in first
// person.
//
// v1.5.1: native browser spellcheck ON for the extra-request and
// prompt-template textareas (both previously disabled it in markup,
// so the extra request field never spell-checked). The single
// controls template feeds every surface, so the fix applies
// everywhere the controls render.
// v1.5.0: NO top-bar drawer — the panel is the extensions-drawer
// block; the wand entry opens the extensions drawer and expands it.
// (was v1.4.0: the left panel MIGRATED into SillyTavern's native drawer
// system (a .drawer in #top-settings-holder whose .drawer-content
// .fillLeft is toggled by core's own doNavbarIconClick) — it now
// inherits core geometry, theme, exclusivity and resize behaviour
// instead of approximating them with a custom fixed overlay. The
// pop-out is core's .maximized class via its delegated
// .inline-drawer-maximize handler; the pin is the native
// .pinnedOpen pattern. Plus dependency-aware includes: the ledger
// checkbox greys out with a reason when Consistent Story is off,
// and any checked include with no data is named explicitly in the
// exported file instead of silently vanishing.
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
import { getContext, findExtension } from '../../../extensions.js';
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
    // Panel display mode (v1.3.0): 'side' dock or 'center' pop-out.
    // Since v1.4.0 the pop-out is core's .maximized class on the
    // native drawer; this setting only records which form to
    // restore. Persisted, so the panel reopens the way it was left.
    panelMode: 'side',
    // Native pin (v1.4.0): the drawer-pin pattern — while pinned,
    // core's exclusivity leaves this drawer open when other
    // drawers open. Persisted like the native pins are.
    panelPinned: false,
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
    for (const key of ['enabled', ...INCLUDE_KEYS, 'includeFraming', 'panelOpen', 'panelPinned', 'includesOpen']) {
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

// ---------- dependency state for includes (v1.4.0) ----------
// Two includes read data owned by other extensions: the ledger
// (Consistent Story) and the summary (Summarize). Before v1.4.0
// neither checkbox knew whether its owner was even running: with
// Consistent Story disabled, gatherLedger still read its leftover
// chat-metadata snapshots and exported a STALE ledger as if it
// were current, and with no data at all the checked include just
// vanished from the file without a word. Now the dependency is
// checked explicitly, the checkbox greys out with the reason, and
// the export names what was requested but missing (see
// buildContextFile's `missing` list).
function extensionEnabled(name, altName) {
    try {
        const found = findExtension(name) ?? (altName ? findExtension(altName) : null);
        if (!found) return null; // not installed / not a manifest extension
        return !!found.enabled;
    } catch { return null; }
}

function ledgerDependency() {
    const atAppLevel = extensionEnabled('ConsistentStory');
    if (atAppLevel === false) return { available: false, reason: 'Consistent Story is disabled — turn it on in Manage Extensions to export its ledger.' };
    if (atAppLevel === null) return { available: false, reason: 'Consistent Story is not installed, so there is no ledger to export.' };
    try {
        const cs = getContext().extensionSettings?.['consistent_story'];
        if (cs && cs.enabled === false) return { available: false, reason: 'Consistent Story is turned off in its own settings — its ledger is not being updated.' };
    } catch { /* settings unreadable: fall through to the data check */ }
    return { available: true, reason: '' };
}

function summaryDependency() {
    const atAppLevel = extensionEnabled('summarize', 'SillyTavern-Summarize');
    if (atAppLevel === false) return { available: false, reason: 'Summarize is disabled — no summary is being recorded.' };
    return { available: true, reason: '' };
}

function dependencyFor(key) {
    if (key === 'includeLedger') return ledgerDependency();
    if (key === 'includeSummary') return summaryDependency();
    return { available: true, reason: '' };
}

// Push the dependency state into every rendered surface: an
// unavailable include's checkbox is disabled (its saved on/off
// state is left untouched — the owner's intent survives the
// dependency coming back) and a short reason note appears under
// the row. Refreshed on init, chat change, panel open and every
// estimate rebuild, which is often enough to track the owner
// toggling the other extension in its own settings.
function refreshDependencyState() {
    for (const root of document.querySelectorAll('.sh_controls_root')) {
        for (const key of ['includeLedger', 'includeSummary']) {
            const dep = dependencyFor(key);
            const spec = INCLUDE_SPEC.find(([k]) => k === key);
            if (!spec) continue;
            const box = root.querySelector(`.${spec[1]}`);
            if (box) box.disabled = !dep.available;
            const note = root.querySelector(`.sh_dep_note[data-dep="${key}"]`);
            if (note) {
                note.hidden = dep.available;
                note.textContent = dep.available ? '' : dep.reason;
            }
            const label = box?.closest('label');
            if (label) label.classList.toggle('sh_dep_off', !dep.available);
        }
    }
}

// Consistent Story's ledger for this chat, rendered hot + cold the
// same way that extension injects it. Read from its chat-metadata
// store via its own pure core (base snapshot selection +
// reconstruction + render), so delta-stored snapshots resolve
// correctly. Returns null when there is nothing to export — the
// caller distinguishes WHY (dependency off vs no data) through
// ledgerDependency() for the export's missing list. While the
// dependency is off, leftover snapshots are NOT read: a stale
// ledger must never ride along dressed as current state.
async function gatherLedger() {
    if (!ledgerDependency().available) return null;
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
    // Reasons for the export's requested-but-missing note: the
    // dependency cases get a specific explanation; everything else
    // falls back to the core's plain "no data in this chat".
    const missingReasons = {};
    if (s.includeLedger && !ledger) {
        const dep = ledgerDependency();
        missingReasons.ledger = dep.available
            ? 'No ledger has been recorded for this chat yet.'
            : dep.reason;
    }
    if (s.includeSummary && !latestSummary(ctx.chat)) {
        const dep = summaryDependency();
        missingReasons.summary = dep.available
            ? 'No summary has been recorded for this chat yet.'
            : dep.reason;
    }
    return buildContextFile({
        missingReasons,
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
            let text = `Context file estimate: ~${built.approxTokens} tokens (${built.markdown.length} characters), ${built.messageCount} messages — ${built.sections.length ? built.sections.join(', ') : 'no sections'}.`;
            if (built.missing?.length) {
                text += ` Requested but no data: ${built.missing.map(m => m.label).join(', ')}.`;
            }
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
        if (last.missing?.length) {
            text += ` Not included (requested, no data): ${last.missing.map(m => m.label).join(', ')}.`;
        }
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
            missing: built.missing ?? [],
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
        `        <label class="checkbox_label"><input type="checkbox" class="${cls}" ${s[key] ? 'checked' : ''}><span>${label}</span>${helpIconHtml(help)}</label>${key === 'includeLedger' || key === 'includeSummary' ? `\n        <div class="sh_dep_note" data-dep="${key}" hidden></div>` : ''}`,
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
        <textarea class="sh_template text_pole" rows="8" spellcheck="true" lang="en"></textarea>
        <label class="checkbox_label"><input type="checkbox" class="sh_framing" ${s.includeFraming ? 'checked' : ''}><span>Include mature-theme framing</span>${helpIconHtml('framing')}</label>
        <div class="sh_btnrow">
            <button class="menu_button sh_reset_template">Reset this mode's prompt to default</button>
        </div>
        <div class="sh_section"><span>Extra request (optional)</span>${helpIconHtml('extraRequest')}</div>
        <textarea class="sh_extra text_pole" rows="3" spellcheck="true" lang="en" autocapitalize="sentences" placeholder="One-off instruction added to the copied prompt, e.g. a tone or length ask."></textarea>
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
    refreshDependencyState();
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

// ---------- panel = the extensions-drawer block (v1.5.0) ----------
// The owner's correction (2026-12-04): the v1.4.0 native drawer in
// #top-settings-holder put a book icon in the TOP BAR, which reads
// as a separate top-menu item — not what was asked. Extensions
// belong inside the extensions drawer (#rm_extensions_block, the
// panel the top bar's extensions icon opens), presented like the
// other extension blocks there (an .inline-drawer section, the
// Author's Note style of integrated panel). So there is NO
// top-bar drawer any more: the ONE surface is the settings block
// renderSettings() puts in #extensions_settings2, and the wand
// entry opens that drawer and expands this block inside it.
// panelOpen now records "the block is expanded in the drawer".

function openExtensionsDrawerFor(blockId) {
    const block = document.getElementById(blockId);
    if (!block) return;
    const drawerContent = document.getElementById('rm_extensions_block');
    const toggle = document.querySelector('#extensions-settings-button .drawer-toggle');
    if (drawerContent && toggle && !drawerContent.classList.contains('openDrawer')) {
        toggle.click();
    }
    const content = block.querySelector('.inline-drawer-content');
    const head = block.querySelector('.inline-drawer-toggle');
    if (content && head && getComputedStyle(content).display === 'none') {
        head.click();
    }
    requestAnimationFrame(() => block.scrollIntoView({ block: 'nearest' }));
}

function setPanelOpen(open) {
    const s = settings();
    const target = !!open && s.enabled;
    s.panelOpen = target;
    getContext().saveSettingsDebounced();
    if (target) {
        openExtensionsDrawerFor('sh_settings_block');
        syncControlsFromSettings();
        refreshEstimate();
    } else {
        const block = document.getElementById('sh_settings_block');
        const content = block?.querySelector('.inline-drawer-content');
        const head = block?.querySelector('.inline-drawer-toggle');
        if (content && head && getComputedStyle(content).display !== 'none') head.click();
    }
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
    // Disabling hides the wand entry and collapses the block, so
    // re-enabling never resurrects an open panel.
    if (!wandEntryVisible(s) && s.panelOpen) {
        setPanelOpen(false);
        s.panelOpen = false;
        getContext().saveSettingsDebounced();
    }
    const label = document.querySelector('#sh_wand_toggle .sh_wand_label');
    if (label) label.textContent = panelToggleLabel(s.panelOpen);
}

export function init() {
    renderSettings();
    document.getElementById('sh_drawer')?.remove();
    renderWandMenu();
    refreshEstimate();
    refreshDependencyState();
    // Keep the estimate honest across chat switches (it is built
    // from the open chat; without this it would go stale on the
    // "open a chat" placeholder or the previous chat's numbers).
    try {
        const ctx = getContext();
        if (ctx.eventSource && ctx.eventTypes?.CHAT_CHANGED) {
            ctx.eventSource.on(ctx.eventTypes.CHAT_CHANGED, () => { refreshEstimate(); refreshDependencyState(); });
        }
    } catch { /* the estimate still refreshes on every control change */ }
    console.log(LOG, 'active: extensions-drawer block panel (no top-bar item) + copy-prompt + stable-name context download for hosted-AI handoff');
}
