// Story Handoff — pure logic (no DOM, no imports).
//
// The extension assembles two artifacts for continuing a local
// roleplay in a hosted chat AI:
//   1. a prompt for the clipboard, telling the hosted AI to draft
//      the owner's next reply as his persona, in first person;
//   2. a Markdown context file to attach, under a STABLE filename
//      per character so repeat downloads replace the same file.
//
// Everything in this module is deterministic string work over plain
// data the wiring layer (index.js) collects from SillyTavern, so the
// whole assembly is node-testable without the app.

// The default prompt template. Placeholders: {{char}} = character
// name, {{user}} = the persona's name, {{persona}} = the persona's
// description text. All three are substituted by buildPrompt().
export const DEFAULT_PROMPT_TEMPLATE = `You are helping continue a roleplay story. A story context file is attached to this chat — read the whole file first: it contains the character, my persona, the story so far, and the recent conversation.

From now on, write my next reply for me. I play {{user}}. Write ONLY as {{user}}, in the first person ("I"), in my voice — match the tone and style of {{user}}'s previous replies in the transcript. Continue the scene naturally from the last message.

Write a full, vivid reply, not a minimal one:
- Be descriptive: bring in sensory detail (sight, sound, touch, smell where they fit), the environment and atmosphere, my body language and facial expressions, my tone of voice, and my internal feelings — show, don't tell.
- Expand and enrich: the reply should be noticeably more fleshed-out than a bare statement of what I do or say, and at least as substantial as the other character's replies in the transcript. Do not write a short, flat, or summary-like reply.

One hard rule about whose voice this is: ALL speech and narration in your reply is for {{user}} only — the one character I play. Do not speak for, narrate for, or invent actions, reactions, or thoughts for any other character in the scene (including {{char}}): no dialogue lines for them, no describing what they do, say, or feel next. Stay entirely inside {{user}}'s perspective, words, and actions, and end the reply at a point where the other character can respond — do not play their turn.

Rules:
- Output only the reply text for {{user}} — no explanations, no commentary, no quotation marks around the whole reply, nothing else.
- Never write dialogue, actions, or thoughts for any other character (including {{char}}).
- Never break character, and never mention that you are an AI or that this is a roleplay.
- Stay consistent with the facts, relationships, and events in the attached context.`;

// The default "polish" prompt template (response mode: polish).
// Same placeholders. In this mode the owner pastes GUIDANCE right
// after the prompt in the hosted chat — a short note, usually
// written as summary or instruction, saying what his next reply
// should contain and accomplish. It is NOT a finished draft: the
// AI's job is to turn that guidance into a full, living reply in
// the persona's voice, never to echo the guidance back.
export const DEFAULT_POLISH_TEMPLATE = `You are helping continue a roleplay story. A story context file is attached to this chat — read the whole file first: it contains the character, my persona, the story so far, and the recent conversation.

I play {{user}}. Right after this prompt I will paste a short note about what my next reply should do. That note is GUIDANCE, not a draft: it tells you what the reply should contain and accomplish, but it is not finished text. Do NOT copy it back, lightly edit it, or stay glued to its wording — it is usually written as summary or instruction (for example: "I glance around, see no signs, and tell her to head to the green room and change"). Turn it into a living reply:

One hard rule about whose voice this is: ALL speech and narration in your reply is for {{user}} only — the one character I play. Do not speak for, narrate for, or invent actions, reactions, or thoughts for any other character in the scene (including {{char}}): no dialogue lines for them, no describing what they do, say, or feel next. Stay entirely inside {{user}}'s perspective, words, and actions, and end the reply at a point where the other character can respond — do not play their turn.

- Write a full, fleshed-out reply as {{user}}, in the first person ("I"), in my voice — match the tone and style of {{user}}'s previous replies in the transcript, and match the story's established tone and register.
- Build the reply out of my guidance: turn anything I say I tell, ask, suggest, or decide into actual natural spoken dialogue and in-scene action, with pacing and transitions, so it reads as real first-person prose — never as my summary repeated back.
- Expand and enrich it, do not just correct or rephrase it: the reply should be noticeably more vivid than my note, and typically longer. Add sensory detail (sight, sound, touch, smell where they fit), the environment and atmosphere, my body language and facial expressions, my tone of voice, and my internal feelings — show, don't tell.
- You may rephrase, expand, reorder, and dramatize my guidance freely. Do not echo its summary phrasing back word-for-word.
- Keep every beat, intention, and fact in my guidance, and stay consistent with the attached context file (character, persona, ledger, summary, transcript). Keep any specific line I clearly want said, turned into natural dialogue. Invent no contradictions, and no new plot events beyond fleshing out what my guidance already sets in motion.
- Write ONLY as {{user}}: never write dialogue, actions, or thoughts for any other character (including {{char}}) beyond what my guidance already implies.
- Never break character, and never mention that you are an AI or that this is a roleplay.

Output only the reply text for {{user}} — no preamble, no explanations, no meta commentary, no quotation marks around the whole reply, nothing else.`;

// Response modes: 'reply' drafts the persona's next reply from the
// context; 'polish' polishes the owner's own pasted draft. Each
// mode has its own editable template.
export const RESPONSE_MODES = ['reply', 'polish'];

export const MODE_LABELS = {
    reply: 'Write my reply',
    polish: 'Polish my draft',
};

// Pick the template for a mode from the stored pair, falling back
// to that mode's built-in default when the stored value is missing
// or blank. Unknown modes read as 'reply'.
export function promptTemplateForMode(mode, { replyTemplate, polishTemplate } = {}) {
    const picked = mode === 'polish'
        ? (polishTemplate ?? DEFAULT_POLISH_TEMPLATE)
        : (replyTemplate ?? DEFAULT_PROMPT_TEMPLATE);
    return String(picked).trim() ? String(picked) : (mode === 'polish' ? DEFAULT_POLISH_TEMPLATE : DEFAULT_PROMPT_TEMPLATE);
}

// Substitute the template placeholders. Unknown placeholders are
// left untouched; missing values substitute as empty strings.
export function buildPrompt(template, { char = '', user = '', persona = '' } = {}) {
    const values = { char, user, persona };
    return String(template ?? '').replace(/\{\{\s*(char|user|persona)\s*\}\}/gi, (match, key) => {
        const value = values[key.toLowerCase()];
        return value == null ? '' : String(value);
    });
}

// The mature-theme framing snippet. NOT part of either editable
// template: it is stored as its own text and appended to the copied
// prompt as its own delimited section when the "Include
// mature-theme framing" setting is on (default), in both modes.
// Rationale (owner): hosted chat AIs default to playing it safe and
// flattening the writing unless the prompt gives them this context
// up front.
export const FRAMING_TEXT = 'This is a work of fiction between adults. The story may include mature themes; handle them tastefully and in keeping with the tone already established in the story — you don\'t need to be explicit, but don\'t shy away from, sanitize, or moralize about mature content either. Be creative and write like a novelist.';

// Append the framing snippet to a built prompt as its own clearly
// delimited section. When the setting is off, the prompt is
// returned byte-identical.
export function withFraming(prompt, includeFraming) {
    if (!includeFraming) return String(prompt ?? '');
    return `${String(prompt ?? '').trimEnd()}\n\n---\nFraming for this story:\n${FRAMING_TEXT}`;
}

// Append the owner's one-off extra request to a built prompt.
// Purely additive and purely conditional: an empty (or whitespace)
// field returns the prompt byte-identical to the mode template;
// a non-empty field appends a clearly delimited section carrying
// his text verbatim.
export function withExtraRequest(prompt, extraRequest) {
    const extra = String(extraRequest ?? '').trim();
    if (!extra) return String(prompt ?? '');
    return `${String(prompt ?? '').trimEnd()}\n\n---\nExtra request for this reply (added by me, on top of the instructions above):\n${extra}`;
}

// The text of a chat message as the reader currently sees it: the
// selected swipe's text when the message carries swipes, else its
// stored text. (SillyTavern keeps `mes` in sync with the selected
// swipe, but reading the swipe directly is the honest source.)
export function messageText(message) {
    if (!message || typeof message !== 'object') return '';
    const swipes = Array.isArray(message.swipes) ? message.swipes : null;
    if (swipes && swipes.length) {
        const idx = Number.isInteger(message.swipe_id) ? message.swipe_id : 0;
        const picked = swipes[Math.min(Math.max(idx, 0), swipes.length - 1)];
        if (typeof picked === 'string') return picked;
    }
    return typeof message.mes === 'string' ? message.mes : '';
}

// Transcript quick-pick (v1.8.0, owner's ask 2026-12-08): pills
// 1 / 2 / 4 / 8 / All plus a small Custom number box, in an indented
// sub-panel under the Transcript checkbox. There is exactly ONE
// stored setting — transcriptCount — and both controls write it;
// the selection shown is DERIVED from the stored value, never kept
// separately: TRANSCRIPT_ALL_COUNT (0) means All (selectTranscript
// treats a count of 0 as "no trim"), a preset value selects its
// pill, and any other value is a Custom value shown in the box.
// Selecting a pill therefore clears the Custom box, and typing a
// non-preset Custom value overrides the pills. Default: 2.
export const TRANSCRIPT_PRESETS = [1, 2, 4, 8];
export const TRANSCRIPT_ALL_COUNT = 0;
export const DEFAULT_TRANSCRIPT_COUNT = 2;

// Normalise a stored transcriptCount: 0 (All) and any positive
// integer survive; anything else (missing, non-numeric, negative)
// falls back to the default of 2.
export function normalizeTranscriptCount(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n < 0) return DEFAULT_TRANSCRIPT_COUNT;
    return Math.floor(n);
}

// The derived quick-pick selection for a stored count.
export function transcriptSelection(count) {
    const n = normalizeTranscriptCount(count);
    if (n === TRANSCRIPT_ALL_COUNT) return { type: 'all', count: TRANSCRIPT_ALL_COUNT };
    if (TRANSCRIPT_PRESETS.includes(n)) return { type: 'preset', count: n };
    return { type: 'custom', count: n };
}

// The quick-pick sub-panel HTML (pure, so the tests can pin the
// pill set, order, highlighting and Custom-box behaviour). The
// Custom box keeps the .sh_count class: index.js wires and syncs
// it exactly like the v1.7.x number box it replaces. The panel is
// hidden while the Transcript include is off; index.js re-syncs
// the hidden state and the pill highlighting from the settings.
export function transcriptQuickPickHtml(count, transcriptOn = true) {
    const sel = transcriptSelection(count);
    const pill = (value, label) => {
        const active = value === 'all'
            ? sel.type === 'all'
            : sel.type === 'preset' && sel.count === value;
        return `<button type="button" class="menu_button sh_tcount_pill${active ? ' sh_selected' : ''}" data-tcount="${value}" aria-pressed="${active}">${label}</button>`;
    };
    return `<div class="sh_tcount"${transcriptOn ? '' : ' hidden'}>
            <div class="sh_tcount_head"><span>Last messages</span>${helpIconHtml('transcriptCount')}</div>
            <div class="sh_tcount_pills">${TRANSCRIPT_PRESETS.map(v => pill(v, String(v))).join('')}${pill('all', 'All')}</div>
            <label class="sh_tcount_custom"><span>Custom</span><input class="sh_count text_pole widthUnset" type="number" min="1" max="10000" placeholder="e.g. 50" value="${sel.type === 'custom' ? sel.count : ''}"></label>
        </div>`;
}

// Select the transcript for export: visible messages only (system /
// hidden messages excluded), empty texts excluded, each with its
// currently selected swipe text, trimmed to the last `count`.
// The character's greeting is simply the first visible message, so
// it is included exactly when it falls inside the kept range.
export function selectTranscript(messages, count) {
    if (!Array.isArray(messages)) return [];
    const n = Number.isFinite(count) ? Math.max(0, Math.floor(count)) : 0;
    const visible = [];
    for (const message of messages) {
        if (!message || typeof message !== 'object') continue;
        if (message.is_system) continue;
        const text = messageText(message).trim();
        if (!text) continue;
        visible.push({
            name: typeof message.name === 'string' && message.name ? message.name : (message.is_user ? 'User' : 'Character'),
            isUser: !!message.is_user,
            text,
        });
    }
    return n > 0 ? visible.slice(-n) : visible;
}

// The Summarize extension's latest summary: it stores the running
// summary on a message's extra.memory; the newest one wins.
export function latestSummary(messages) {
    if (!Array.isArray(messages)) return '';
    for (let i = messages.length - 1; i >= 0; i--) {
        const mem = messages[i] && messages[i].extra && messages[i].extra.memory;
        if (typeof mem === 'string' && mem.trim()) return mem.trim();
    }
    return '';
}

// Does one world-info key match the scan text? Mirrors SillyTavern's
// own keyword matching closely enough for an export filter: plain
// substring by default, whole-word and/or case-sensitive when the
// entry or the global settings ask for it. Regex keys (/…/flags)
// are honoured the way ST honours them.
export function keyMatches(key, scanText, { caseSensitive = false, matchWholeWords = false } = {}) {
    const raw = String(key ?? '').trim();
    if (!raw || !scanText) return false;
    const regexLike = /^\/(.*)\/([gimsuy]*)$/.exec(raw);
    if (regexLike) {
        try {
            return new RegExp(regexLike[1], regexLike[2]).test(scanText);
        } catch { return false; }
    }
    const haystack = caseSensitive ? scanText : scanText.toLowerCase();
    const needle = caseSensitive ? raw : raw.toLowerCase();
    if (!matchWholeWords) return haystack.includes(needle);
    const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    try {
        return new RegExp(`(^|\\W)${escaped}($|\\W)`).test(haystack);
    } catch { return false; }
}

// Filter world-info entries for export: constant entries always,
// keyword entries when any primary key matches the scan text.
// Disabled entries never export. Returns the kept entries in their
// incoming (SillyTavern-sorted) order.
export function selectWorldEntries(entries, scanText, options = {}) {
    if (!Array.isArray(entries)) return [];
    const kept = [];
    for (const entry of entries) {
        if (!entry || typeof entry !== 'object') continue;
        if (entry.disable) continue;
        const content = typeof entry.content === 'string' ? entry.content.trim() : '';
        if (!content) continue;
        if (entry.constant) { kept.push(entry); continue; }
        const keys = Array.isArray(entry.key) ? entry.key : [];
        const caseSensitive = entry.caseSensitive ?? options.caseSensitive ?? false;
        const matchWholeWords = entry.matchWholeWords ?? options.matchWholeWords ?? false;
        if (keys.some(k => keyMatches(k, scanText, { caseSensitive, matchWholeWords }))) {
            kept.push(entry);
        }
    }
    return kept;
}

// Filesystem-safe stem for the stable per-character filename.
// Path characters, separators, and punctuation all collapse to
// single dashes; non-ASCII letters drop out. Capped at 60 chars so
// even a very long character name stays far inside filesystem
// filename limits (the full name is "story-context-" + stem + ".md").
export function sanitizeFileStem(name) {
    const stem = String(name ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 60)
        .replace(/-+$/g, '');
    return stem || 'character';
}

// The download filename. Deliberately carries no timestamp and no
// counter: the owner re-exports into the same hosted conversation
// and wants each download to replace the previous file, so the name
// must be identical every time for a given character.
export function contextFileName(charName) {
    return `story-context-${sanitizeFileStem(charName)}.md`;
}

// Rough token estimate for the status line (the usual ~4 chars per
// token heuristic for English prose). An estimate, labelled as one.
export function estimateTokens(text) {
    return Math.ceil(String(text ?? '').length / 4);
}

// Assemble the context Markdown file. `input` is plain data gathered
// by the wiring layer:
//   charName, dateStr,
//   card:     { description, personality, scenario }   (may be empty)
//   persona:  { name, description }                    (may be empty)
//   authorsNote: string ('' when none) — the chat's Author's Note
//   examples: string ('' when none) — the card's example dialogues,
//             already resolved the way SillyTavern resolves them
//             (per-chat mes_example override honoured)
//   systemPrompt: string ('' when none) — the character system
//             prompt in effect (chat override or card, resolved)
//   postHistory: string ('' when none) — post-history instructions
//             in effect (the card's, resolved)
//   scenarioFromOverride: boolean — the scenario text came from a
//             per-chat override rather than the card
//   worldEntries: pre-selected entries [{ comment, content }]
//   ledger:   { hot, cold } | null   (Consistent Story render)
//   summary:  string ('' when none)
//   transcript: selectTranscript() output
//   include:  { card, persona, lorebook, ledger, summary, transcript,
//               authorsNote, scenario, examples, systemPrompt,
//               postHistory }
//   promptInFile: boolean, promptText: string (already substituted)
// A section is emitted only when its toggle is on AND it has content
// (the transcript emits whenever its toggle is on, even when empty,
// so the file never silently lacks the conversation section).
// Returns { markdown, sections, sectionTexts, missing,
// messageCount, approxTokens } where sections lists the human
// names of the sections actually included and sectionTexts maps
// each emitted section's include key to its exact part text (the
// per-item Preview source, v1.7.0).
export function buildContextFile(input) {
    const {
        charName = 'Character',
        dateStr = '',
        card = {},
        persona = {},
        authorsNote = '',
        examples = '',
        systemPrompt = '',
        postHistory = '',
        scenarioFromOverride = false,
        worldEntries = [],
        ledger = null,
        summary = '',
        transcript = [],
        include = {},
        promptInFile = false,
        promptText = '',
        missingReasons = {},
    } = input ?? {};
    const on = (key) => include[key] !== false;
    const sections = [];
    const parts = [];
    // Per-section preview texts (v1.7.0): the exact part each
    // emitted section contributed, keyed by include key. The
    // panel's Preview button renders THESE strings — the same
    // parts, from the same build, that join into the exported
    // markdown — so a preview can never drift from what the file
    // will contain. A section that is off or has no content emits
    // nothing and gets no entry here (it lands in `missing` when
    // requested), which is the preview's "no content" signal.
    const sectionTexts = {};
    const emit = (key, text) => {
        parts.push(text);
        if (key) sectionTexts[key] = text;
    };
    // Requested-but-missing (v1.4.0): an include that is ON but has
    // no data used to vanish from the file without a trace, so the
    // hosted AI (and the owner) could not tell "not requested" from
    // "requested but empty". Every such include is now collected
    // here and named in a closing note in the file itself, with the
    // caller's reason when one is known (e.g. the owning extension
    // is disabled) or a plain "no data in this chat" otherwise.
    const missing = [];
    const noteMissing = (key, label) => {
        missing.push({ key, label, reason: String(missingReasons?.[key] ?? '').trim() });
    };

    if (promptInFile && promptText && String(promptText).trim()) {
        emit('prompt', String(promptText).trim());
        parts.push('---');
        sections.push('Prompt');
    }

    parts.push(`# Story context — ${charName}${dateStr ? `\n\nExported ${dateStr}` : ''}`);

    if (on('card')) {
        const lines = [];
        if (card.description && String(card.description).trim()) lines.push(`## Description\n\n${String(card.description).trim()}`);
        if (card.personality && String(card.personality).trim()) lines.push(`## Personality\n\n${String(card.personality).trim()}`);
        if (lines.length) {
            emit('card', `# Character — ${charName}\n\n${lines.join('\n\n')}`);
            sections.push('Character card');
        } else {
            noteMissing('card', 'Character card');
        }
    }

    // Scenario is its OWN toggle (v1.3.0): it used to ride inside
    // the card section, so an owner who wanted the card without the
    // scenario (or the scenario refreshed without re-sending the
    // whole card) could not split them. The text is the EFFECTIVE
    // scenario — SillyTavern's resolver already substitutes a
    // per-chat override for the card text; the heading says which.
    if (on('scenario') && card.scenario && String(card.scenario).trim()) {
        emit('scenario', `# Scenario${scenarioFromOverride ? ' (chat override)' : ''}\n\n${String(card.scenario).trim()}`);
        sections.push('Scenario');
    } else if (on('scenario')) {
        noteMissing('scenario', 'Scenario');
    }

    if (on('examples') && examples && String(examples).trim()) {
        emit('examples', `# Example dialogues — ${charName}\n\n${String(examples).trim()}`);
        sections.push('Example dialogues');
    } else if (on('examples')) {
        noteMissing('examples', 'Example dialogues');
    }

    if (on('persona') && persona && (String(persona.name ?? '').trim() || String(persona.description ?? '').trim())) {
        const name = String(persona.name ?? '').trim() || 'User';
        const desc = String(persona.description ?? '').trim();
        emit('persona', `# My persona — ${name}${desc ? `\n\n${desc}` : ''}`);
        sections.push('Persona');
    } else if (on('persona')) {
        noteMissing('persona', 'Persona');
    }

    if (on('authorsNote') && authorsNote && String(authorsNote).trim()) {
        emit('authorsNote', `# Author's Note\n\n${String(authorsNote).trim()}`);
        sections.push("Author's Note");
    } else if (on('authorsNote')) {
        noteMissing('authorsNote', "Author's Note");
    }

    if (on('systemPrompt') && systemPrompt && String(systemPrompt).trim()) {
        emit('systemPrompt', `# System prompt in effect\n\n${String(systemPrompt).trim()}`);
        sections.push('System prompt');
    } else if (on('systemPrompt')) {
        noteMissing('systemPrompt', 'System prompt');
    }

    if (on('postHistory') && postHistory && String(postHistory).trim()) {
        emit('postHistory', `# Post-history instructions\n\n${String(postHistory).trim()}`);
        sections.push('Post-history instructions');
    } else if (on('postHistory')) {
        noteMissing('postHistory', 'Post-history instructions');
    }

    if (on('lorebook') && !(Array.isArray(worldEntries) && worldEntries.length)) {
        noteMissing('lorebook', 'Lorebook (world info)');
    }
    if (on('lorebook') && Array.isArray(worldEntries) && worldEntries.length) {
        const lines = worldEntries.map((entry) => {
            const title = typeof entry.comment === 'string' && entry.comment.trim() ? entry.comment.trim() : null;
            return title ? `### ${title}\n\n${String(entry.content).trim()}` : String(entry.content).trim();
        });
        emit('lorebook', `# World info\n\n${lines.join('\n\n')}`);
        sections.push('Lorebook');
    }

    if (on('ledger') && !(ledger && (String(ledger.hot ?? '').trim() || String(ledger.cold ?? '').trim()))) {
        noteMissing('ledger', 'Consistent Story ledger');
    }
    if (on('ledger') && ledger && (String(ledger.hot ?? '').trim() || String(ledger.cold ?? '').trim())) {
        const lines = [];
        if (String(ledger.hot ?? '').trim()) lines.push(`## Current state\n\n${String(ledger.hot).trim()}`);
        if (String(ledger.cold ?? '').trim()) lines.push(`## Established facts\n\n${String(ledger.cold).trim()}`);
        emit('ledger', `# Story ledger\n\n${lines.join('\n\n')}`);
        sections.push('Ledger');
    }

    if (on('summary') && summary && String(summary).trim()) {
        emit('summary', `# Story summary so far\n\n${String(summary).trim()}`);
        sections.push('Summary');
    } else if (on('summary')) {
        noteMissing('summary', 'Story summary');
    }

    let messageCount = 0;
    if (on('transcript')) {
        const list = Array.isArray(transcript) ? transcript : [];
        messageCount = list.length;
        const lines = list.map(m => `**${m.name}:** ${m.text}`);
        emit('transcript', `# Conversation so far\n\n${lines.length ? lines.join('\n\n') : '(No messages yet.)'}`);
        sections.push('Transcript');
    }

    if (missing.length) {
        const lines = missing.map(m => `- ${m.label}${m.reason ? ` — ${m.reason}` : ' — no data in this chat.'}`);
        parts.push(`# Requested but not included\n\nThe following were requested for this export but are not in this file:\n\n${lines.join('\n')}`);
    }

    const markdown = parts.join('\n\n') + '\n';
    return { markdown, sections, sectionTexts, missing, messageCount, approxTokens: estimateTokens(markdown) };
}

// ---------- panel / wand-menu state (pure) ----------
// One wand entry toggles the left panel. Its label is STATIC
// (v1.7.2, the owner's direction, superseding the Show/Hide
// wording): always 'AI Story Helper', identical in both states.
// The open state rides a separate indicator icon class — eye
// when open, eye-slash when closed — so state still reads at a
// glance without the label ever changing. The entry exists only
// while the extension is enabled, and the panel is visible only
// while enabled AND left open. Disabling closes the panel. These
// rules are pure so the node tests can pin them; the DOM wiring
// in index.js must go through them.
export function panelToggleLabel(panelOpen) {
    return 'AI Story Helper';
}

export function panelOpenIndicatorClass(panelOpen) {
    return panelOpen ? 'fa-eye' : 'fa-eye-slash';
}

export function wandEntryVisible(settings) {
    return !!settings?.enabled;
}

export function panelVisible(settings) {
    return !!settings?.enabled && !!settings?.panelOpen;
}

// The panel's display mode (v1.3.0): docked at the left side, or
// popped out to the large center view (the Author's Note pattern).
// Anything unrecognised reads as 'side' — the side dock is the
// safe default a corrupt setting must fall back to.
export function normalizePanelMode(value) {
    return value === 'center' ? 'center' : 'side';
}

export function panelMode(settings) {
    return normalizePanelMode(settings?.panelMode);
}

// How many include toggles are on, for the collapsible section
// heading ("Include in the context file — 9 of 11 on"). Counts
// only keys the caller passes values for, so the wiring layer's
// key list is the single source of truth for what exists.
export function countIncludesOn(settings, keys) {
    if (!settings || !Array.isArray(keys)) return 0;
    return keys.reduce((n, key) => n + (settings[key] ? 1 : 0), 0);
}

// Help tooltips, one per control, in upstream's standard pattern
// (a fa-circle-info glyph at 50% opacity whose title attribute is
// the tooltip). Pure data + one tiny renderer, pinned by tests —
// the same shape Consistent Story uses.
export const HELP_TEXTS = {
    enabled: 'Turns Story Handoff on or off. When off, both buttons refuse to run. Default: on.',
    promptTemplate: 'The prompt copied to the clipboard for pasting into a hosted chat AI when the mode is "Write my reply". Placeholders: {{char}} is the character name, {{user}} is your persona name, {{persona}} is your persona description. Default: the built-in first-person reply prompt.',
    mode: 'What the copied prompt asks the hosted AI to do. "Write my reply": it drafts your next reply from the context file, as your persona, in first person. "Polish my draft": you paste a short guidance note after the prompt in the hosted chat — what the reply should contain and accomplish — and it builds a full, vivid reply from that guidance in your persona\'s voice, keeping your beats and meaning but not echoing your wording. Each mode has its own editable prompt below; switching modes switches the text shown. Default: Write my reply.',
    polishTemplate: 'The prompt copied to the clipboard when the mode is "Polish my draft". Same placeholders: {{char}}, {{user}}, {{persona}}. Your guidance note goes right after this prompt in the hosted chat; the prompt tells the AI to treat it as direction, not as a draft to copy back. Default: the built-in polish prompt.',
    extraRequest: 'A one-off extra instruction for this export only — a tone or length ask, for example. When this box is non-empty at copy time, its text is added to the copied prompt verbatim, in its own clearly marked section at the end. When it is empty, the copied prompt is exactly the mode template above. The text stays saved here until you clear it, so clear it when the one-off ask no longer applies.',
    framing: 'Appends a short framing note to the copied prompt (both modes): the story is a work of fiction between adults, mature themes are handled tastefully in the story\'s established tone — not sanitized or moralized about — and the writing should be creative, like a novelist\'s. It is its own section at copy time, never part of the editable templates above. Default: on. Turn off if the hosted AI does not need the framing.',
    transcriptCount: 'How many of the most recent messages go into the downloaded context file: tap 1, 2, 4 or 8, All for the whole conversation, or type any Custom number (e.g. 50). System and hidden messages are never included. Default: 2. The estimate line updates as you change it, and Preview, Copy and Download all use the same count.',
    includeCard: 'Include the character card (description and personality) in the downloaded file. The scenario has its own checkbox below. Default: on — a fresh hosted chat needs it. Turn off for follow-up exports in a hosted chat that already has it.',
    includeScenario: 'Include the scenario in the downloaded file: the effective scenario for this chat — a per-chat scenario override when one is set, otherwise the character card\'s scenario. Default: on.',
    includeExamples: 'Include the character\'s example dialogues in the downloaded file — the sample exchanges from the card (or this chat\'s example override) that carry the character\'s voice and style. Default: on. Turn off if the hosted chat already has them; they can be long.',
    includeAuthorsNote: 'Include this chat\'s Author\'s Note text in the downloaded file, exactly as SillyTavern applies it to generations. Default: on — the hosted AI otherwise never sees the standing instructions you keep there.',
    includeSystemPrompt: 'Include the system prompt in effect for this character (this chat\'s system-prompt override when set, otherwise the card\'s) in the downloaded file. Default: on. The connection preset\'s global main prompt is not included — SillyTavern exposes no clean way for an extension to read it; see the design notes.',
    includePostHistory: 'Include the post-history instructions in effect (the character card\'s, as SillyTavern resolves them) in the downloaded file. Default: on.',
    includesToggle: 'Show or hide the list of what goes into the downloaded context file. The heading always shows how many of the includes are on. The open/closed choice is remembered.',
    estimate: 'A live estimate of the context file with the current checkboxes, transcript count and chat: approximate tokens (about 4 characters per token) and message count. It updates as you change the includes, so you can see the size before you copy or download.',
    popout: 'Pop the panel out to a large center view — the same control, with the same fa-window-maximize icon, as the Author\'s Note panel\'s move-to-center button. Everything you have set (checkboxes, mode, extra request) stays exactly as it is; the button in the center view (fa-window-restore) collapses the panel back to the left side. The side/center choice is remembered across reloads.',
    includePersona: 'Include your persona (name and description) in the downloaded file. Default: on — a fresh hosted chat needs it. Turn off for follow-up exports in a hosted chat that already has it.',
    includeLorebook: 'Include world info in the downloaded file: every constant lorebook entry, plus keyword entries that match the recent conversation. Default: on. Turn off for follow-up exports in a hosted chat that already has it.',
    includeLedger: 'Include the Consistent Story ledger (current state and established facts) in the downloaded file, when that extension has data for this chat. Default: on.',
    includeSummary: 'Include the Summarize extension\'s latest story summary in the downloaded file, when one exists. Default: on.',
    includeTranscript: 'Include the recent conversation itself in the downloaded file. Default: on — this is the part the hosted AI continues from.',
    promptInFile: 'Also put the copied prompt at the very top of the downloaded file, so one attachment carries everything. Default: off — the normal flow is paste the prompt, attach the file.',
    status: 'What the last export produced: the mode it was made in, how many messages went in, the approximate size of the file in tokens, and which sections were included.',
};

export function helpIconHtml(key) {
    const text = HELP_TEXTS[key] ?? '';
    const escaped = text.replace(/&/g, '&amp;').replace(/"/g, '&quot;');
    return `<i class="fa-solid fa-circle-info opacity50p sh_help" title="${escaped}"></i>`;
}
