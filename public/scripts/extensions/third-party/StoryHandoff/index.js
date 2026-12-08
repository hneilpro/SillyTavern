// Story Handoff v1.8.0 — hands the current roleplay to a hosted
// chat AI so it can draft HIS next reply, as his persona, in first
// person.
//
// v1.8.0: transcript quick-pick (owner's request, 2026-12-08): the
// plain "Transcript messages" number box is replaced by an indented
// sub-panel directly under the Transcript checkbox — pills 1 / 2 /
// 4 / 8 / All plus a small Custom number box — visible only while
// Transcript is on. Everything still writes the ONE transcriptCount
// setting (All is stored as 0, which selectTranscript already
// treats as no trim); the selection is derived from the stored
// value, so a pill clears Custom and a Custom value unlights the
// pills. Fresh default drops from 50 to 2. Estimate, Preview and
// Download already flow through transcriptCount, so all three
// follow the pick with no other change.
//
// v1.7.0: per-item Preview buttons in the include list (owner's
// request, 2026-12-05): each checkbox gets a Preview button that
// opens core's centered pop-up titled with the section name,
// showing that section's current content from the SAME build
// that produces the download (buildContextFile now returns the
// per-section parts as sectionTexts; the preview renders those
// strings, never a re-render). Sections with no content say so
// plainly; a section whose checkbox is off is labelled off.
// Also: the panel header gains the missing close X (owner's
// live report the same day) in the native position — title
// left, controls top-right — present in docked, maximized and
// mobile states alike.
//
// v1.6.0: the native LEFT drawer is restored (v1.4.0 construction)
// after the v1.5.0 move into the extensions drawer put the panel in
// the wrong place; the drawer toggle is hidden (no top-bar icon),
// and the wand entry drives it. Spellcheck fix from v1.5.1 kept.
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
// 'Show/Hide AI Story Helper' wand entry (label renamed 2026-12-05;
// internal extension name unchanged) toggling a left-side panel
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
import { user_avatar, doNavbarIconClick } from '../../../../script.js';
import { callGenericPopup, POPUP_TYPE } from '../../../popup.js';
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
    panelToggleLabel, panelOpenIndicatorClass,
    wandEntryVisible,
    panelVisible,
    normalizePanelMode,
    panelMode,
    countIncludesOn,
    helpIconHtml,
    TRANSCRIPT_ALL_COUNT,
    normalizeTranscriptCount,
    transcriptSelection,
    transcriptQuickPickHtml,
} from './handoff-core.js?v=1.8.0';

const MODULE = 'story_handoff';
const LOG = '[StoryHandoff]';

const defaultSettings = {
    enabled: true,
    mode: 'reply',
    promptTemplate: DEFAULT_PROMPT_TEMPLATE,
    polishTemplate: DEFAULT_POLISH_TEMPLATE,
    includeFraming: true,
    extraRequest: '',
    transcriptCount: 2,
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
    // Default ON since 2026-12-05, the owner's explicit
    // preference: core autocloses any unpinned drawer on an
    // outside click, and the owner wants the panel to stay
    // active until HE closes it. Unpinning in the panel restores
    // core's autoclose by his own explicit act.
    panelPinned: true,
    lastExport: null,
};

// The include toggles, in display order: [settings key, checkbox
// class, label, help key, core section key]. One list drives the
// controls HTML, the settings normalisation, the sync, the
// wiring, the on-count in the collapsible heading, and the
// include map for the export — add a toggle here and nowhere
// else. The core section key names the section's part in
// buildContextFile's sectionTexts, which the per-item Preview
// button (v1.7.0) renders.
const INCLUDE_SPEC = [
    ['includeCard', 'sh_inc_card', 'Character card', 'includeCard', 'card'],
    ['includeScenario', 'sh_inc_scenario', 'Scenario', 'includeScenario', 'scenario'],
    ['includePersona', 'sh_inc_persona', 'Persona', 'includePersona', 'persona'],
    ['includeAuthorsNote', 'sh_inc_authors_note', "Author's Note", 'includeAuthorsNote', 'authorsNote'],
    ['includeLorebook', 'sh_inc_lorebook', 'Lorebook (world info)', 'includeLorebook', 'lorebook'],
    ['includeLedger', 'sh_inc_ledger', 'Consistent Story ledger', 'includeLedger', 'ledger'],
    ['includeSummary', 'sh_inc_summary', 'Story summary (Summarize)', 'includeSummary', 'summary'],
    ['includeExamples', 'sh_inc_examples', 'Example dialogues', 'includeExamples', 'examples'],
    ['includeSystemPrompt', 'sh_inc_system', 'System prompt', 'includeSystemPrompt', 'systemPrompt'],
    ['includePostHistory', 'sh_inc_posthistory', 'Post-history instructions', 'includePostHistory', 'postHistory'],
    ['includeTranscript', 'sh_inc_transcript', 'Transcript', 'includeTranscript', 'transcript'],
    ['promptInFile', 'sh_prompt_in_file', 'Prompt at top of the downloaded file', 'promptInFile', 'prompt'],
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
    // v1.8.0: 0 is a real stored value (All), so normalisation goes
    // through the core helper instead of the old >= 1 clamp.
    stored.transcriptCount = normalizeTranscriptCount(stored.transcriptCount);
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
        // Gap fix G7 (2026-12-05): render with Consistent Story's
        // OWN configured caps and scene-line choice, exactly as its
        // refreshInjection renders for the prompt — the bare call
        // used renderState's defaults, so once the owner changed
        // the caps in Consistent Story's settings the exported
        // ledger silently stopped matching what the model sees.
        const csSettings = ctx.extensionSettings?.['consistent_story'] ?? {};
        const { hot, cold } = core.renderState(state, {
            hotCap: csSettings.hotMaxChars ?? 2000,
            coldCap: csSettings.coldMaxChars ?? 1200,
            sceneLine: (csSettings.sceneEnabled ?? true) && (csSettings.sceneInject ?? true),
        });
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

async function gatherExport(inc = settings()) {
    const ctx = getContext();
    const s = settings();
    const transcript = selectTranscript(ctx.chat, s.transcriptCount);
    const scanText = transcript.map(m => m.text).join('\n');
    const [ledger, worldEntries] = await Promise.all([
        inc.includeLedger ? gatherLedger() : Promise.resolve(null),
        inc.includeLorebook ? gatherWorldEntries(scanText) : Promise.resolve([]),
    ]);
    return { transcript, ledger, worldEntries };
}

// Assemble the context file from the CURRENT settings and chat —
// the single path both Download and the live size estimate use,
// so the estimate can never drift from what a download would
// produce. Lorebook selection is the triggered-only filter in
// gatherWorldEntries (constant + keyword-matched against the
// exported transcript), never the whole book.
// With { allIncludes: true } every include is treated as on —
// the per-item Preview build (v1.7.0): a preview must show what a
// section WOULD contribute even while its checkbox is off (the
// popup says so), and the gathering must run for it too. The
// default path is byte-identical to before.
async function buildCurrentFile({ allIncludes = false } = {}) {
    const ctx = getContext();
    const s = settings();
    const inc = allIncludes
        ? Object.fromEntries(INCLUDE_KEYS.map(key => [key, true]))
        : s;
    const { transcript, ledger, worldEntries } = await gatherExport(inc);
    const card = gatherCard();
    // Reasons for the export's requested-but-missing note: the
    // dependency cases get a specific explanation; everything else
    // falls back to the core's plain "no data in this chat".
    const missingReasons = {};
    if (inc.includeLedger && !ledger) {
        const dep = ledgerDependency();
        missingReasons.ledger = dep.available
            ? 'No ledger has been recorded for this chat yet.'
            : dep.reason;
    }
    if (inc.includeSummary && !latestSummary(ctx.chat)) {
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
            card: inc.includeCard,
            persona: inc.includePersona,
            lorebook: inc.includeLorebook,
            ledger: inc.includeLedger,
            summary: inc.includeSummary,
            transcript: inc.includeTranscript,
            authorsNote: inc.includeAuthorsNote,
            scenario: inc.includeScenario,
            examples: inc.includeExamples,
            systemPrompt: inc.includeSystemPrompt,
            postHistory: inc.includePostHistory,
        },
        promptInFile: inc.promptInFile,
        promptText: currentPrompt(),
    });
}

// ---------- per-item include Preview (v1.7.0) ----------
// The owner's ask (2026-12-05): the include labels alone don't
// say what each section actually holds, so every checkbox gets a
// Preview button opening a small centered pop-up (core's own
// popup, wide — not full-screen on desktop; core renders it
// near-full-width on mobile) titled with the section's name and
// showing the section's CURRENT content. The content is not a
// re-render: it is the sectionTexts part of a fresh
// buildCurrentFile({ allIncludes: true }) — the very strings the
// next Download would join into the file, caps and all (the
// ledger part comes through Consistent Story's configured caps
// via gatherLedger, as the export does). Read-only: building the
// file never writes settings, chat, or story data. A section
// with no content gets a plain "nothing" message, never a blank
// window; a section whose checkbox is OFF is labelled as such,
// so what he sees is never mistaken for what will be included.
async function showIncludePreview(settingsKey, coreKey, label) {
    const wrap = document.createElement('div');
    wrap.className = 'sh_preview';
    const title = document.createElement('h3');
    title.className = 'sh_preview_title';
    title.textContent = label;
    wrap.appendChild(title);
    const note = document.createElement('div');
    note.className = 'sh_preview_note';
    wrap.appendChild(note);
    const body = document.createElement('pre');
    body.className = 'sh_preview_text';
    wrap.appendChild(body);
    if (!hasChat()) {
        note.textContent = 'Open a chat first — there is no story to preview yet.';
        body.hidden = true;
    } else {
        try {
            const built = await buildCurrentFile({ allIncludes: true });
            const text = built.sectionTexts?.[coreKey];
            if (text) {
                body.textContent = text;
                note.textContent = settings()[settingsKey]
                    ? 'Exactly what the context file will include for this section, right now.'
                    : 'This include is currently OFF, so it will not be in the file — this is what it would add if you turn it on.';
            } else {
                body.hidden = true;
                const miss = built.missing?.find(m => m.key === coreKey);
                note.textContent = miss?.reason
                    ? `Nothing to preview — ${miss.reason}`
                    : `Nothing to preview — the ${label} section has no content in this chat right now, so nothing would be included for it.`;
            }
        } catch {
            body.hidden = true;
            note.textContent = 'The preview could not be built — try Download to see the export error state.';
        }
    }
    // DISPLAY type: core hides the bottom button row and shows
    // its own close X at the top-right — the same header pattern
    // as the native panels (title left, X top-right, content
    // below), per the owner's header standard (2026-12-05).
    await callGenericPopup(wrap, POPUP_TYPE.DISPLAY, '', { wide: true });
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
    const includeRows = INCLUDE_SPEC.map(([key, cls, label, help, coreKey]) =>
        `        <div class="sh_inc_row"><label class="checkbox_label"><input type="checkbox" class="${cls}" ${s[key] ? 'checked' : ''}><span>${label}</span>${helpIconHtml(help)}</label><button type="button" class="menu_button sh_preview_btn" data-preview-key="${key}" data-preview-core="${coreKey}" data-preview-label="${label}" title="Preview what this include contributes to the context file">Preview</button></div>${key === 'includeLedger' || key === 'includeSummary' ? `\n        <div class="sh_dep_note" data-dep="${key}" hidden></div>` : ''}${key === 'includeTranscript' ? `\n        ${transcriptQuickPickHtml(s.transcriptCount, s.includeTranscript)}` : ''}`,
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
        // Transcript quick-pick (v1.8.0): the sub-panel shows only
        // while Transcript is on; the pill highlight and the Custom
        // box are both derived from the one stored transcriptCount
        // (a pill selection leaves the Custom box empty, a Custom
        // value highlights no pill, All highlights the All pill).
        const tcountEl = root.querySelector('.sh_tcount');
        if (tcountEl) tcountEl.hidden = !s.includeTranscript;
        const tSel = transcriptSelection(s.transcriptCount);
        for (const pill of root.querySelectorAll('.sh_tcount_pill')) {
            const v = pill.dataset.tcount;
            const active = v === 'all' ? tSel.type === 'all' : tSel.type === 'preset' && tSel.count === Number(v);
            pill.classList.toggle('sh_selected', active);
            pill.setAttribute('aria-pressed', String(active));
        }
        const countEl = root.querySelector('.sh_count');
        if (countEl && document.activeElement !== countEl) countEl.value = tSel.type === 'custom' ? tSel.count : '';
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
    // Per-item Preview buttons (v1.7.0): one per include row, in
    // both surfaces. The button sits OUTSIDE the checkbox's
    // <label> (a button inside a label would toggle the box), in
    // a .sh_inc_row wrapper. Clicking it never changes a setting.
    for (const btn of root.querySelectorAll('.sh_preview_btn')) {
        btn.addEventListener('click', () => {
            void showIncludePreview(btn.dataset.previewKey, btn.dataset.previewCore, btn.dataset.previewLabel);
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
    // Transcript quick-pick (v1.8.0): a pill writes its value (All
    // writes TRANSCRIPT_ALL_COUNT) into the one transcriptCount
    // setting; the Custom box writes any positive integer. Sync
    // re-derives the highlight and the box from the stored value,
    // so a pill click clears Custom and a Custom value unlights
    // every pill. An emptied/invalid Custom box changes nothing —
    // it just re-syncs to the current selection.
    const countEl = root.querySelector('.sh_count');
    for (const pill of root.querySelectorAll('.sh_tcount_pill')) {
        pill.addEventListener('click', () => {
            // A pill pick must visibly clear the Custom box: blur it
            // first, or the sync's never-overwrite-the-focused-field
            // guard would leave the old Custom value sitting there.
            if (countEl && document.activeElement === countEl) countEl.blur();
            settings().transcriptCount = pill.dataset.tcount === 'all'
                ? TRANSCRIPT_ALL_COUNT
                : normalizeTranscriptCount(pill.dataset.tcount);
            save();
            syncControlsFromSettings();
            refreshEstimate();
        });
    }
    if (countEl) countEl.addEventListener('change', () => {
        const n = Number(countEl.value);
        if (Number.isFinite(n) && n >= 1) settings().transcriptCount = Math.floor(n);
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
                <b>AI Story Helper</b>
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

// ---------- native left drawer (v1.4.0, restored v1.6.0) ----------
// WHY this panel used to be a custom overlay, and why it isn't
// any more. The old reasoning (v1.1.0): SillyTavern's built-in
// LEFT drawer (#left-nav-panel) is one specific core panel — AI
// Response Configuration — whose content and open/pin state
// belong to core, so the panel could not live INSIDE it, and the
// gallery popup is a bottom sheet the owner did not want. That
// part was always true. What the old design missed: extensions
// are not limited to that one drawer. Core's drawer system is a
// PATTERN, not a single panel — any .drawer placed in
// #top-settings-holder with a .drawer-toggle and a
// .drawer-content gets core's geometry, theme and open/close
// behaviour, and core even exports the toggle handler
// (doNavbarIconClick, script.js) for exactly this reuse
// (RossAscends-mods calls it the same way). So this panel is now
// a native drawer: .drawer-content.fillLeft, the same class core
// gives #left-nav-panel, which means —
//   - geometry is core's: width calc((100dvw - var(--sheldWidth)
//     - 2px) / 2) (the exact gutter formula the custom overlay
//     had copied by hand), full height, flush at the left edge,
//     resizing with the window exactly like the built-ins,
//     because it IS the built-ins' CSS;
//   - theme is core's: .drawer-content background, border, blur
//     and font variables, today and after any theme change;
//   - exclusivity is core's: doNavbarIconClick closes every
//     other .openDrawer:not(.pinnedOpen) before opening one, so
//     this drawer and the AI-config / world-info / character
//     drawers can never overlap — no hand-rolled close-all, no
//     MutationObserver watching for native drawers any more.
// What native drawers CANNOT do is stack: .fillLeft/.fillRight
// are full-height and identically positioned per side, and the
// toggle logic is one-at-a-time by design, so two left surfaces
// sharing the side by stacking below each other does not exist
// upstream. The pin is the native answer to "keep it open":
// .pinnedOpen drawers are exempt from the close-all, exactly
// like the AI-config panel's own lock checkbox.
// The ONE deliberate deviation left: the Author's Note. It is
// not a drawer at all in this build — #floatingPrompt is a
// movable floating panel shown/hidden by its own module — so
// core's exclusivity never sees it. The owner's confirmed
// behaviour (note open → open Handoff → note closes, and vice
// versa) is kept with two small hooks on the note only
// (closeAuthorsNoteIfOpen + watchAuthorsNote below).
function buildDrawer(attempt = 0) {
    if (document.getElementById('sh_drawer')) return;
    const holder = document.getElementById('top-settings-holder');
    if (!holder) {
        if (attempt < 10) setTimeout(() => buildDrawer(attempt + 1), 500);
        return;
    }
    const s = settings();
    const drawer = document.createElement('div');
    drawer.classList.add('drawer');
    drawer.id = 'sh_drawer';
    drawer.innerHTML = `
        <div class="drawer-toggle drawer-header sh_drawer_toggle_hidden">
            <div id="shDrawerIcon" class="drawer-icon fa-solid fa-book-open-reader fa-fw closedIcon" title="AI Story Helper"></div>
        </div>
        <div id="sh_panel" class="drawer-content fillLeft closedDrawer sh_panel sh_settings sh_controls_root">
            <div class="sh_drawer_head">
                <b>AI Story Helper</b>
                <div class="sh_panel_controls">
                    <div class="sh_pin_div" title="Locked = AI Story Helper panel will stay open">
                        <input type="checkbox" class="sh_panel_pin" ${s.panelPinned ? 'checked' : ''}>
                        <label class="sh_pin_label">
                            <div class="unchecked fa-solid fa-unlock right_menu_button"></div>
                            <div class="checked fa-solid fa-lock right_menu_button"></div>
                        </label>
                    </div>
                    <div class="sh_panel_popout inline-drawer-maximize" title="Pop out to a large center view (click again there to collapse back)"><i class="floating_panel_maximize fa-fw fa-solid fa-window-maximize"></i></div>
                    <span class="fa-fw fa-solid fa-circle-xmark floating_panel_close sh_panel_close" title="Close AI Story Helper"></span>
                </div>
            </div>
            <div class="sh_scroll">
                <div class="sh_body">${controlsHtml(s)}</div>
            </div>
        </div>`;
    holder.appendChild(drawer);
    const panel = drawer.querySelector('#sh_panel');
    const toggle = drawer.querySelector('.drawer-toggle');
    // Core binds .drawer-toggle clicks once at startup, before
    // this element exists, so the drawer wires its own toggle to
    // the SAME core handler (this = the toggle element, exactly
    // how core's own binding invokes it). Opening through the
    // icon gets the Author's Note hook first (see header note).
    toggle.addEventListener('click', () => {
        if (!panel.classList.contains('openDrawer')) closeAuthorsNoteIfOpen();
        doNavbarIconClick.call(toggle);
    });
    wireControls(panel);
    // Close X (v1.7.0): the header follows the native panels'
    // pattern — title left, controls top-right, X always present
    // (Author's Note / CFG pattern: .floating_panel_close). It
    // was ABSENT before (owner's live report, 2026-12-05: "the
    // story handoff is missing the close button") — the only
    // close paths were the wand entry and the hidden drawer
    // toggle, and on mobile, where pin and popout hide, the head
    // row showed no control at all. The X closes through
    // setPanelOpen(false), the same path the wand entry uses, so
    // state sync and the persisted setting follow automatically.
    // It works in every state: docked, maximized (the X stays in
    // the head row there too), and mobile (the X is never hidden
    // there, unlike the pin and popout).
    panel.querySelector('.sh_panel_close').addEventListener('click', () => setPanelOpen(false));
    // Pin: the native pattern (RossAscends-mods' LPanelPin):
    // .pinnedOpen on the drawer exempts it from core's close-all,
    // .drawerPinnedOpen on the icon exempts the icon reset.
    const pinBox = panel.querySelector('.sh_panel_pin');
    pinBox.addEventListener('click', () => {
        const pinned = pinBox.checked;
        settings().panelPinned = pinned;
        getContext().saveSettingsDebounced();
        panel.classList.toggle('pinnedOpen', pinned);
        drawer.querySelector('#shDrawerIcon').classList.toggle('drawerPinnedOpen', pinned);
        // Unpinning while another drawer is also open: core's own
        // pin handler closes the panel in that case; mirror it.
        if (!pinned && panel.classList.contains('openDrawer')
            && document.querySelectorAll('.drawer-content.openDrawer').length > 1) {
            doNavbarIconClick.call(toggle);
        }
    });
    if (s.panelPinned) {
        panel.classList.add('pinnedOpen');
        drawer.querySelector('#shDrawerIcon').classList.add('drawerPinnedOpen');
    }
    // State sync: however the drawer got opened or closed — its
    // icon, the wand entry, another drawer's exclusivity, the
    // pin — the persisted setting and the wand label follow the
    // drawer's real class state, never the other way round.
    new MutationObserver(() => syncPanelStateFromDrawer()).observe(panel, { attributes: true, attributeFilter: ['class'] });
    syncControlsFromSettings();
    refreshDependencyState();
    // Restore as left (the panel never opens ITSELF beyond what
    // the persisted state says): left open, it reopens — in its
    // saved side/center form; left closed or disabled, it stays.
    if (panelVisible(s)) {
        doNavbarIconClick.call(toggle);
        if (panelMode(s) === 'center') applyPanelMode();
    }
}

function syncPanelStateFromDrawer() {
    const panel = document.getElementById('sh_panel');
    if (!panel) return;
    const s = settings();
    const open = panel.classList.contains('openDrawer');
    const center = panel.classList.contains('maximized');
    let changed = false;
    if (open !== !!s.panelOpen) { s.panelOpen = open; changed = true; }
    const mode = center ? 'center' : 'side';
    if (mode !== panelMode(s)) { s.panelMode = mode; changed = true; }
    if (changed) getContext().saveSettingsDebounced();
    if (open) { syncControlsFromSettings(); refreshEstimate(); }
    syncWandMenu();
}

function setPanelOpen(open) {
    const s = settings();
    const target = !!open && s.enabled;
    const panel = document.getElementById('sh_panel');
    const toggle = document.querySelector('#sh_drawer .drawer-toggle');
    if (!panel || !toggle) return;
    if (target === panel.classList.contains('openDrawer')) {
        syncPanelStateFromDrawer();
        return;
    }
    if (target) closeAuthorsNoteIfOpen();
    doNavbarIconClick.call(toggle);
}

// The Author's Note hooks (the one deviation, see header): the
// note is a movable floating panel (#floatingPrompt) outside the
// drawer class system, shown/hidden by its own module, so core's
// exclusivity cannot see it. Opening this drawer closes the note
// through its own #ANClose button — the native path, transition
// and all — never by hand-setting styles; and the note showing
// itself closes this drawer through the native toggle.
function closeAuthorsNoteIfOpen() {
    const an = document.getElementById('floatingPrompt');
    if (an && getComputedStyle(an).display !== 'none') {
        document.getElementById('ANClose')?.click();
    }
}

function watchAuthorsNote() {
    const an = document.getElementById('floatingPrompt');
    if (an) {
        // EDGE-triggered, deliberately: the note's own close runs
        // a fade transition that keeps mutating its style while it
        // is still visible, and this drawer closing the note (via
        // #ANClose) must not read that fade as "the note opened"
        // and close the drawer in return — only a genuine
        // hidden-to-visible transition yields.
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
    // click is about to open it, and the drawer yields immediately
    // instead of depending on the note's fade completing.
    document.addEventListener('click', (event) => {
        if (!settings().panelOpen) return;
        if (!event.target.closest?.('#option_toggle_AN')) return;
        const note = document.getElementById('floatingPrompt');
        if (note && getComputedStyle(note).display === 'none') setPanelOpen(false);
    }, true);
}

// Pop-out: core's own move-to-center. The delegated
// .inline-drawer-maximize click handler (script.js) toggles
// .maximized on the closest .drawer-content — this drawer — and
// swaps the icon; .maximized geometry (chat-column width,
// centered, under the top bar) is core CSS. This function only
// re-applies the SAVED form when the drawer is restored at load;
// the class observer above records any change back to settings.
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

// ---------- wand menu (single toggle entry) ----------
// The standard extensions-menu mechanism: built-ins each own a
// <name>_wand_container inside #extensionsMenu (see the wandMenu
// template); third-party extensions create their own container the
// same way (AI Chat Helper's pattern, including its bounded retry —
// a single append attempt can silently miss if the menu is not in
// the DOM yet). ONE entry only: it toggles the left panel. Its
// label is STATIC — 'AI Story Helper' in both states (v1.7.2,
// the owner's direction, superseding the Show/Hide wording) —
// and an eye / eye-slash indicator beside it carries the open
// state. The entry exists (visible) only while the extension is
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
            <span class="sh_wand_label">AI Story Helper</span>
            <span class="fa-solid fa-eye-slash sh_wand_indicator" style="margin-left:auto;opacity:0.75;font-size:0.9em"></span>
        </div>`;
    menu.appendChild(container);
    container.querySelector('#sh_wand_toggle').addEventListener('click', () => setPanelOpen(!settings().panelOpen));
    syncWandMenu();
}

function syncWandMenu() {
    const s = settings();
    const container = document.getElementById('sh_wand_container');
    if (container) container.style.display = wandEntryVisible(s) ? '' : 'none';
    // The top-bar drawer hides with the wand entry while the
    // extension is disabled (a native drawer has no disabled
    // state of its own; hiding the whole .drawer is the honest
    // equivalent), and disabling closes an open drawer and clears
    // the persisted state, so re-enabling never resurrects it.
    const drawer = document.getElementById('sh_drawer');
    if (drawer) drawer.style.display = wandEntryVisible(s) ? '' : 'none';
    if (!wandEntryVisible(s) && s.panelOpen) {
        setPanelOpen(false);
        s.panelOpen = false;
        getContext().saveSettingsDebounced();
    }
    const label = document.querySelector('#sh_wand_toggle .sh_wand_label');
    if (label) label.textContent = panelToggleLabel(s.panelOpen);
    const toggle = document.getElementById('sh_wand_toggle');
    if (toggle) toggle.classList.toggle('sh_wand_open', !!s.panelOpen);
    const ind = document.querySelector('#sh_wand_toggle .sh_wand_indicator');
    if (ind) {
        ind.classList.toggle('fa-eye', !!s.panelOpen);
        ind.classList.toggle('fa-eye-slash', !s.panelOpen);
        ind.title = s.panelOpen ? 'Panel is open' : 'Panel is closed';
    }
}

export function init() {
    renderSettings();
    buildDrawer();
    watchAuthorsNote();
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
    console.log(LOG, 'active: native left drawer (fillLeft, hidden toggle, side/center pop-out) + copy-prompt + stable-name context download for hosted-AI handoff');
}
