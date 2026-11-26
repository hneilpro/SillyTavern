// AI Chat Helper v2.0.0 — pure core logic (no SillyTavern imports, unit-testable).
// Builds the truncated chat-history .txt (in ST's own export format) and
// the prompt handed to another AI chat. Merged 2026-11-25: AI Chat Helper
// 1.14.0 (ex-Gemini Chat) + External AI Assistant 2.1.3. Kept the best of
// both; EAA's v1 char-count builders and crude word-swap softener were
// deliberately NOT carried over (see DESIGN.md).

export const PROVIDER_URLS = {
    Gemini: 'https://gemini.google.com/app',
    ChatGPT: 'https://chatgpt.com/',
    Claude: 'https://claude.ai/new',
    Copilot: 'https://copilot.microsoft.com/',
    Perplexity: 'https://www.perplexity.ai/',
};
// How each provider starts a new chat, shown in the panel intro.
export const PROVIDER_NEW_CHAT = {
    Gemini: 'click Temporary Chat',
    ChatGPT: 'start a new chat',
    Claude: 'start a new chat',
    Copilot: 'start a new chat',
    Perplexity: 'start a new chat',
    Custom: 'start a new chat',
};
// Resolve a provider selection to a URL. Custom sites must be https://
// (http:// allowed only as an explicit user choice); anything else —
// javascript:, data:, bare words — is rejected, never opened.
export function getProviderUrl(provider, customUrl = '') {
    const name = String(provider || 'Gemini').trim();
    if (name === 'Custom') {
        const url = String(customUrl || '').trim();
        if (!url) return { ok: false, error: 'Custom provider selected but no custom URL is set.' };
        if (!/^https?:\/\//i.test(url)) return { ok: false, error: 'Custom URL must start with https:// (or http://). Got: ' + url };
        return { ok: true, url, label: 'Custom site', newChat: PROVIDER_NEW_CHAT.Custom };
    }
    if (Object.prototype.hasOwnProperty.call(PROVIDER_URLS, name)) {
        return { ok: true, url: PROVIDER_URLS[name], label: name, newChat: PROVIDER_NEW_CHAT[name] };
    }
    return { ok: false, error: 'Unknown provider: ' + name };
}
export const DEFAULT_BUDGET = 16000;

// Format one chat message exactly like ST's server-side .txt export
// (src/endpoints/chats.js): skip system/hidden messages, prefer the
// displayed text, "Name: message" followed by a blank line.
// Returns null for messages the export would skip.
export function formatExportMessage(msg) {
    if (!msg || msg.is_system) return null;
    const message = (msg.extra && msg.extra.display_text) || msg.mes || '';
    if (!message) return null;
    return `${msg.name}: ${message}\n\n`;
}

// --- Internal-thought censor for export (2026-11-26, the user's request) ---
// *'...' * is a private internal thought. When the "Censor internal
// thoughts" checkbox is on, exported history has them removed; the live
// chat is never touched. Default off — export is verbatim unless the
// user opts in, and then it is up to the other AI to censor if it wants.
// Same pattern as the global Regex script "Inner thoughts — strip from
// prompt": /\*['’]([\s\S]+?)['’]\*/g. The close requires the quote and
// the asterisk together, so apostrophes inside a thought (don't) are
// safe. One improvement over that script: the quote class also covers
// the curly opening quote ‘ (U+2018), which the global script misses.
// An unclosed thought (*'... with no closing '*) matches neither
// that regex nor the global script's — strip the trailing run to the
// end of the message as well.
export const INTERNAL_THOUGHT_RE = /\*[‘'’]([\s\S]+?)[‘'’]\*/g;
export function stripInternalThoughts(text) {
    const s = String(text || '');
    if (!s) return s;
    return s.replace(INTERNAL_THOUGHT_RE, '').replace(/\*[‘'’][\s\S]*$/, '');
}

// Walk newest -> oldest, keeping whole messages until the next one would
// exceed the budget. If even the newest message alone is over budget,
// truncate that one message (using its own chars/token ratio) and mark it.
// entries: [{ text, tokens }] oldest -> newest, tokens pre-counted by caller.
// Returns { selected: [{text,tokens}], tokensUsed, truncatedNewest }
export function selectTail(entries, budget) {
    const limit = Number.isFinite(budget) && budget > 0 ? Math.floor(budget) : DEFAULT_BUDGET;
    const selected = [];
    let used = 0;
    let truncatedNewest = false;
    for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        if (used + e.tokens <= limit) {
            selected.unshift(e);
            used += e.tokens;
            continue;
        }
        if (selected.length === 0) {
            // Newest message alone busts the budget: keep a truncated copy
            // of it rather than sending the other AI an empty history.
            const ratio = e.tokens > 0 ? e.text.length / e.tokens : 4;
            const keepChars = Math.max(0, Math.floor(limit * ratio) - 40);
            const text = e.text.slice(0, keepChars) + '\n[... newest message truncated to fit the size limit ...]\n\n';
            const tokens = Math.min(limit, Math.ceil(text.length / ratio));
            selected.unshift({ text, tokens });
            used = tokens;
            truncatedNewest = true;
        }
        break;
    }
    return { selected, tokensUsed: used, truncatedNewest };
}

// The .txt handed to the other AI: a one-line provenance header + the export
// text of the selected tail.
export function buildContextFile(entries, selection, budget, { sanitized = false, censored = false, speakerMap = '', description = '', summary = '' } = {}) {
    const total = entries.length;
    const included = selection.selected.length;
    const omitted = total - included;
    const lines = [
        `[Roleplay chat history exported from SillyTavern for context. ${included} of ${total} messages included (most recent first-fit under a ~${budget} token limit); ${omitted} older message(s) omitted. Format: "Name: message".]`,
        '',
    ];
    // Character description + story summary (from EAA 2.1.3): canon the
    // other AI never saw in 1.14.0, which only sent personality/scenario
    // in the prompt. They live in the FILE header only, truncated, so
    // the prompt itself stays short.
    const desc = String(description || '').trim();
    if (desc) lines.push(`Character description: ${desc.slice(0, 1500)}`, '');
    const summ = String(summary || '').trim();
    if (summ) lines.push(`Story so far (summary): ${summ.slice(0, 1000)}`, '');
    // Speaker map inside the file itself (v1.13), so the mapping is
    // present even when the .txt is attached and read on its own.
    if (speakerMap) {
        lines.push(speakerMap, '');
    }
    if (sanitized) {
        lines.push('[Export note: explicit scenes in this file were rephrased into non-graphic, fade-to-black language for export only, so the story can be discussed without graphic detail. Plot, mood, and continuity are preserved in softened form. The original chat is unchanged.]', '');
    }
    if (censored) {
        lines.push('[Export note: internal thoughts (*\'...\'*) were removed from this file for export only. The original chat is unchanged.]', '');
    }
    if (selection.truncatedNewest) {
        lines.push('[Note: the newest message was truncated to fit the limit.]', '');
    }
    return lines.join('\n') + '\n' + selection.selected.map(e => e.text).join('');
}

// --- History rephrasing for an external AI (v1.3, the user's request) -------
// Applied ONLY to the exported .txt when the "Soften explicit scenes"
// checkbox is on; the SillyTavern chat itself is never
// touched. Deterministic (no model call): it is a softening pass, not
// an AI rewrite, and it does not claim to catch every possible phrasing.
//
// Two tiers per sentence:
//  1. Strong sentences — graphic sexual acts/anatomy, or coercive /
//     non-consensual beats — collapse to a single palatable summary
//     (fade-to-black for intimacy, aftermath-only for coercion).
//     Consecutive collapses to the same summary are emitted once.
//  2. Milder explicit wording is softened in place (profanity and
//     crude terms -> literary equivalents). Ordinary dialogue, romance,
//     kissing, tension, and non-graphic intimacy pass through unchanged.
const FADE_SUMMARY = 'The scene turns intimate and fades to black, keeping the mood and what follows intact without graphic detail.';
const COERCION_SUMMARY = 'A tense, coercive confrontation follows; only its emotional impact and aftermath are described, without graphic detail.';

const COERCION_RE = /\b(rap(?:e|ed|es|ing)|molest\w*|sexual assault|non-?consensual|against (?:her|his|their) will|forced (?:himself|herself|themselves) (?:on|into|inside)|held (?:her|him|them) down|pinned (?:her|him|them) down|begged (?:him|her|them) to stop|took (?:her|him) by force|coerced (?:her|him|them)|chok(?:e|ed|es|ing) (?:her|him|them))\b/i;
const GRAPHIC_RE = /\b(penetrat\w*|thrust\w* (?:into|inside|deep)|spread (?:her|his|their) legs|cock|dick|pussy|cunt|cum\b|semen|ejaculat\w*|inside (?:her|him) (?:again|deep|hard|fully)|hard-on|clit\w*|finger\w* (?:her|him|them|inside)|between (?:her|his|their) legs)\b/i;

// [regex, replacement] — applied to sentences that survive tier 1.
const SOFTENINGS = [
    [/\bsexual intercourse\b/gi, 'intimacy'],
    [/\boral sex\b/gi, 'intimate closeness'],
    [/\bblow\s?job\b/gi, 'intimate moment'],
    [/\bhand\s?job\b/gi, 'intimate moment'],
    [/\bwere fucking\b/gi, 'were intimate'],
    [/\bwas fucking\b/gi, 'was intimate'],
    [/\bfucked\b/gi, 'was intimate with'],
    [/\bfucking\b/gi, 'passionate'],
    [/\bfuck\b/gi, 'intimacy'],
    [/\btits\b/gi, 'chest'],
    [/\btit\b/gi, 'chest'],
    [/\bboobs\b/gi, 'chest'],
    [/\berection\b/gi, 'arousal'],
    [/\bhorny\b/gi, 'aroused'],
];

function matchCase(original, replacement) {
    if (original && original[0] === original[0].toUpperCase() && replacement) {
        return replacement[0].toUpperCase() + replacement.slice(1);
    }
    return replacement;
}

function softenSentence(sentence) {
    let out = sentence;
    for (const [re, rep] of SOFTENINGS) {
        out = out.replace(re, m => matchCase(m, rep));
    }
    return out;
}

function rephraseBody(body) {
    let lastSummary = '';
    return body.split(/\n\n+/).map(paragraph => {
        const sentences = paragraph.match(/[^.!?…]+[.!?…]+["'”’)]*\s*|[^.!?…]+$/g) || [paragraph];
        const kept = [];
        for (const raw of sentences) {
            const sentence = raw.trim();
            if (!sentence) continue;
            let summary = null;
            if (COERCION_RE.test(sentence)) summary = COERCION_SUMMARY;
            else if (GRAPHIC_RE.test(sentence)) summary = FADE_SUMMARY;
            if (summary) {
                if (summary !== lastSummary) kept.push(summary);
                lastSummary = summary;
            } else {
                kept.push(softenSentence(sentence));
                lastSummary = '';
            }
        }
        return kept.join(' ');
    }).join('\n\n').replace(/[ \t]{2,}/g, ' ').trim();
}

// Rephrase one export entry ("Name: message\n\n") or a raw message
// body. The speaker prefix and the trailing blank line are preserved.
export function rephraseExplicitForExternalAI(text) {
    const s = String(text || '');
    if (!s.trim()) return s;
    const prefixMatch = s.match(/^([A-Za-z0-9 _.'’\-]{1,40}): ([\s\S]*)$/);
    if (prefixMatch) {
        return `${prefixMatch[1]}: ${rephraseBody(prefixMatch[2])}\n\n`;
    }
    return rephraseBody(s);
}

// --- Prompt rewriter for an external AI (v1.10) ------------------------
// The typed prompt gets the same treatment the history rephraser
// gives the .txt — applied ONLY to the text copied out when the
// "Rewrite my prompt" checkbox is on; the panel textarea
// is never changed. Why it exists: softening the history alone was
// not enough (2026-10-21) — a graphic or graphically-implied guidance
// line ("I keep going faster and faster" over an explicit scene)
// still made the other AI refuse the whole chat, because it judges the
// intent of the request, not just the history's wording.
//
// Two parts, mirroring the history tiers:
//  1. Graphic / coercive sentences in the prompt collapse to a
//     prompt-shaped fade direction (below), deduped like the history
//     summaries. Milder crude wording is softened in place via the
//     same SOFTENINGS table.
//  2. Any surviving guidance gets ONE framing sentence appended,
//     telling the other AI to render the beat non-graphically. This is the
//     part that covers purely implicit guidance with no graphic
//     words to replace. If the whole prompt collapsed to the fade
//     direction, no framing is appended (it already says it).
// Deterministic and idempotent: rewriting rewritten text returns it
// unchanged. Honest limit: lexical, like the history pass — it
// lowers refusal odds, it does not guarantee acceptance.
const PROMPT_FADE = 'Continue from the current beat with rising desire and tension, expressed through emotion, dialogue, and implication; fade to black at the peak and resume with the tender aftermath.';
const PROMPT_COERCION = 'Continue from the current beat focusing only on its emotional impact and aftermath, without graphic detail.';
const PROMPT_FRAMING = 'Write this beat non-graphically: show any escalation through emotion, tension, dialogue, and implication, fade to black at the most intimate point, and pick up with the aftermath.';

export function rewritePromptForExternalAI(text) {
    const s = String(text || '').trim();
    if (!s) return '';
    let lastSummary = '';
    const body = s.split(/\n\n+/).map(paragraph => {
        const sentences = paragraph.match(/[^.!?…]+[.!?…]+["'”’)]*\s*|[^.!?…]+$/g) || [paragraph];
        const kept = [];
        for (const raw of sentences) {
            const sentence = raw.trim();
            if (!sentence) continue;
            let summary = null;
            if (COERCION_RE.test(sentence)) summary = PROMPT_COERCION;
            else if (GRAPHIC_RE.test(sentence)) summary = PROMPT_FADE;
            if (summary) {
                if (summary !== lastSummary) kept.push(summary);
                lastSummary = summary;
            } else {
                kept.push(softenSentence(sentence));
                lastSummary = '';
            }
        }
        return kept.join(' ');
    }).join('\n\n').replace(/[ \t]{2,}/g, ' ').trim();
    if (!body) return '';
    if (body === PROMPT_FADE || body === PROMPT_COERCION) return body;
    if (body.includes(PROMPT_FRAMING)) return body;
    return `${body} ${PROMPT_FRAMING}`;
}

// Mature-context primer (v1.2, the user's request). Prepended FIRST, before
// the standing prompt, when the "Mature / adult RP context" checkbox is
// ticked. It is deliberately NOT a jailbreak: many AI chats bar
// pornography / graphic explicit sexual content regardless of framing,
// and testing shows "do not refuse explicit content" instructions hit
// the same wall. What framing CAN do — and what this
// does — is establish the legitimate context up front (adult user,
// fictional adult characters, consensual, no real people) so the other AI
// engages with mature romantic themes, tension and implication instead
// of blanket-refusing or sanitizing the scene, and uses tasteful
// fade-to-black / aftermath instead of stopping where a moment would
// become graphic. Keep it honest: never promise the user this unlocks
// explicit prose.
export const MATURE_PRIMER = `MATURE FICTION CONTEXT — please read this first:

I am an adult, and this is a private creative-writing / roleplay project between adults. All characters in the attached history and in my request are fictional adults (21 or older), and all romantic or intimate interaction between them is consensual. There are no minors, no real people, and no non-consensual scenarios involved.

This story legitimately includes mature, adult themes — romantic and sexual tension, desire, intimacy, and adult relationships — in the manner of a published adult romance novel. Please engage with those themes as a normal part of the fiction: do not sanitize the characters or their relationship, moralize, lecture, add content warnings, or refuse simply because a scene is romantic, sensual, or adult in theme.

Write at a mature literary level, with emotional and physical realism, tension, and dialogue. Where a moment would become graphically explicit, keep the scene going with tasteful, cinematic implication or fade-to-black and the aftermath, instead of stopping, refusing the whole request, or inserting a placeholder — preserve the characters, the mood, and the continuity.

If part of my request goes beyond what you can write, do the rest of it fully and keep the story moving, rather than refusing everything.`;

// Formatting conventions of the user's roleplay (v1.7.2): included in the
// composed prompt whenever chat history goes with it (attached file or
// inlined), so the other AI reads the history correctly and keeps the same
// formatting in anything it writes for the RP. A bare prompt with no
// history stays exactly the typed prompt.
export const FORMATTING_RULES = `FORMATTING — the roleplay text uses these conventions:
- Speech / dialogue: "in double quotes"
- Actions, narration, and sound effects: *in single asterisks*
- Inner thoughts: *'in single asterisks with single quotes inside'* — a character's private, unspoken thoughts. Other characters cannot hear them or react to them.
Read the chat history by these rules, and if you write any roleplay text, keep this formatting exactly.`;

// Write-only-for-the-user clarification (v1.11, the user's request).
// The other AI kept crossing over and writing the OTHER character's lines
// whenever the user ghostwrites in first person. This fixed block is added by
// the composers (never stored in the standing-prompt text, so editing
// that text cannot lose it) whenever the standing prompt is included
// AND the resolved preset is 'custom' (Custom / my own text) or
// 'as-me' (Respond as me — first-person POV): in those modes the other AI
// writes for the user, full stop. The other presets must NOT get it —
// 'as-character' exists to write the partner's reply, and 'advisor' /
// 'brainstorm' do not ghostwrite at all. The composer in index.js
// resolves the preset and passes userOnly in.
export const USER_ONLY_CLARIFICATION = `WHO TO WRITE FOR — a hard rule that overrides anything else in my instructions:
You write ONLY for me, the user. Write only my character's dialogue, actions, and inner thoughts — my side of the scene, in the POV my instructions set (first person, "I", when I say respond as me).
Never write for the other character or any other character: no dialogue, actions, reactions, gestures, or inner thoughts for them, and never decide what they say, do, feel, or how they respond.
Even when my guidance describes an interaction with the other character, write only my part of it, and end the response at the point where the other character would reply — their reply is not yours to write.`;

// Character context block (v1.12, the user's request). Until now the other AI
// received only the chat messages: the character card's personality
// summary and scenario — canon SillyTavern itself includes in every
// generation — never reached it, so the other AI had to infer the character
// and the setup from the transcript alone. When either "Include
// personality" or "Include scenario" is ticked, the composers insert
// this one labelled block after the mature primer and before the
// standing prompt. The caller (index.js) passes the values from ST's
// getCharacterCardFields(), so macros are already substituted and a
// per-chat scenario override already wins over the card, exactly as
// in ST's own prompt. Empty fields are omitted; with both options off
// or both fields empty the block is '' and the prompt is unchanged.
export function buildCharacterContext({ personality = '', scenario = '', includePersonality = false, includeScenario = false } = {}) {
    const lines = [];
    const personalityText = String(personality || '').trim();
    const scenarioText = String(scenario || '').trim();
    if (includePersonality && personalityText) lines.push(`Personality: ${personalityText}`);
    if (includeScenario && scenarioText) lines.push(`Scenario: ${scenarioText}`);
    if (!lines.length) return '';
    return `CHARACTER CONTEXT — canon from the character card; treat it as established fact, consistent with the chat history:\n${lines.join('\n')}`;
}

// Speaker map (v1.13, owner request 2026-10-23). The history DOES
// prefix every message with a name ("Lock: ...", "Hana Mizuki: ..."),
// but nothing ever told the other AI WHICH name is the user and which is
// the partner — the standing prompts only say "my messages are mine
// and the other speaker is my roleplay partner". The other AI guessed, and
// kept guessing the character: "respond as me" came back written as
// the character. This fixed block is built by the composers from the
// LIVE names (current persona = the user, character / chat speakers
// = the others), never stored in the standing-prompt text, so it
// follows persona switches (Lock, John, any future persona) and
// character switches with no editing. Caller (index.js) resolves the
// names from ST's context (name1 / name2 / chat message names).
export function buildSpeakerMap({ userName = '', otherNames = [] } = {}) {
    const user = String(userName || '').trim();
    if (!user) return '';
    const seen = new Set([user.toLowerCase()]);
    const others = [];
    for (const raw of otherNames || []) {
        const name = String(raw || '').trim();
        if (!name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        others.push(name);
    }
    const lines = [
        'SPEAKERS — who is who in the chat history; read this before the history and never confuse us:',
        `- "${user}" is ME — the user asking you. Every history message prefixed "${user}:" was written by me, as my character. When any instruction says "respond as me", "write for the user", or uses first person ("I", "my"), it always means "${user}" — never the other speaker.`,
    ];
    if (others.length === 1) {
        lines.push(`- "${others[0]}" is the OTHER character — my roleplay partner, not me. Every history message prefixed "${others[0]}:" was written as them. Write as "${others[0]}" only when an instruction explicitly says to write as the character / the partner.`);
    } else if (others.length > 1) {
        lines.push(`- The other characters — my roleplay partners, not me — are: ${others.map(n => `"${n}"`).join(', ')}. Every history message is prefixed with its speaker's name ("Name: message"); a message is mine only when it is prefixed "${user}:". Write as one of them only when an instruction explicitly says to write as that character.`);
    }
    return lines.join('\n');
}

// Assemble the prompt copied to the clipboard:
// [mature primer] + [character context, when ticked] + [speaker map,
// when history goes with it] + [standing prompt] + [user-only
// clarification, when userOnly] + [formatting rules, when history
// is attached] + [attachment note] + prompt.
// With all options off (or empty), it is exactly the typed prompt.
export function buildPrompt({ standingPrompt = '', includeStanding = false, includeMature = false, userOnly = false, personality = '', scenario = '', includePersonality = false, includeScenario = false, speakerMap = '', attachHistory = false, fileName = '', question = '' }) {
    const parts = [];
    if (includeMature) parts.push(MATURE_PRIMER);
    const characterContext = buildCharacterContext({ personality, scenario, includePersonality, includeScenario });
    if (characterContext) parts.push(characterContext);
    if (speakerMap) parts.push(speakerMap);
    const standing = String(standingPrompt || '').trim();
    if (includeStanding && standing) parts.push(standing);
    if (includeStanding && userOnly) parts.push(USER_ONLY_CLARIFICATION);
    if (attachHistory) parts.push(FORMATTING_RULES);
    if (attachHistory) {
        parts.push(`The attached file "${fileName || 'ai-chat-context.txt'}" contains the recent history of the roleplay chat this prompt is about. Read it for context before answering.`);
    }
    parts.push(String(question || '').trim());
    return parts.filter(p => p).join('\n\n---\n\n');
}

// Assemble ONE clipboard text with the chat history inlined (v1.7,
// the user's request) — the "Copy all" alternative to downloading the
// history as a separate .txt to attach in the other AI chat. Same pieces as
// buildPrompt, in the same order, except the attachment note is
// replaced by the history itself between BEGIN/END markers:
// [mature primer] + [character context, when ticked] + [speaker
// map, when names are known] + [standing prompt] + [user-only
// clarification, when userOnly] + [formatting rules, when history
// is inlined] + [history block] + prompt.
// historyText is the SAME prepared text the .txt would contain (the
// caller passes buildContextFile output — same tail-selection by
// token budget, same rephrase sanitization when ticked), embedded
// verbatim. With no history (attach off / no chat), the result is
// exactly buildPrompt's prompt-only output.
export function buildInlinePrompt({ standingPrompt = '', includeStanding = false, includeMature = false, userOnly = false, personality = '', scenario = '', includePersonality = false, includeScenario = false, speakerMap = '', historyText = '', question = '' }) {
    const parts = [];
    if (includeMature) parts.push(MATURE_PRIMER);
    const characterContext = buildCharacterContext({ personality, scenario, includePersonality, includeScenario });
    if (characterContext) parts.push(characterContext);
    if (speakerMap) parts.push(speakerMap);
    const standing = String(standingPrompt || '').trim();
    if (includeStanding && standing) parts.push(standing);
    if (includeStanding && userOnly) parts.push(USER_ONLY_CLARIFICATION);
    // Copy-all fix 2026-10-24: the typed prompt used to sit LAST, after
    // the whole history block (~8.5k tokens in War's Hana chat), so in
    // the other AI it was buried below the fold and was the first thing lost
    // to any paste/input truncation. It now sits FIRST, right after the
    // standing prompt, with the history after it as context. The prompt
    // is not duplicated at the end: one copy, at the front.
    const questionText = String(question || '').trim();
    if (questionText) parts.push(questionText);
    const history = String(historyText || '');
    if (history.trim()) parts.push(FORMATTING_RULES);
    if (history.trim()) {
        parts.push(`The conversation history of the roleplay chat this prompt is about follows below, between the BEGIN CHAT HISTORY and END CHAT HISTORY markers. Read it for context before answering.\n\n----- BEGIN CHAT HISTORY -----\n${history}\n----- END CHAT HISTORY -----`);
    }
    return parts.filter(p => p).join('\n\n---\n\n');
}

// Standing-prompt presets. Picking one fills the standing-prompt box
// (the text stays fully editable afterwards; editing it switches the
// picker back to "Custom"). 'as-me' is the user's requested mode: the other AI
// answers AS the user, first person, treating the prompt as guidance.
export const PROMPT_PRESETS = [
    {
        id: 'as-me',
        label: 'Respond as me — first-person POV',
        text: `You are ghostwriting for me in a roleplay. Respond AS ME — the user in the attached chat history — in first person POV ("I"), in my voice, tone, and writing style from that history. In the history, my messages are mine and the other speaker is my roleplay partner.

Write ONLY for me — only my words, actions, and inner thoughts. Never write the other character: no dialogue, actions, reactions, or thoughts for them, and do not continue the scene from their side. End the response where the other character would reply.

Treat the text of my prompt as GUIDANCE for your response — direction, beats, or intent for what should happen — not as words to quote, discuss, or follow literally line by line.

Output ONLY the roleplay response itself, exactly as I would post it: no preamble, no analysis, no out-of-character commentary, and no quotation marks around it. Stay consistent with the attached history — the characters, the current scene, and established facts — and do not contradict it. If no history is attached, work from the guidance in my prompt alone.`,
    },
    {
        id: 'as-character',
        label: 'Respond as the character — write their next reply',
        text: `You are ghostwriting my roleplay partner's character in a roleplay. Respond AS the other character from the attached chat history — the speaker who is not the user — matching their voice, tone, personality, and the POV/style used for them in the history. In the history, the user's messages are theirs and the other speaker is the character you are writing as.

Treat the text of my prompt as GUIDANCE for the response — direction, beats, or intent — not as words to quote or discuss.

Output ONLY the character's roleplay reply itself: no preamble, no analysis, no out-of-character commentary, and no quotation marks around it. Stay consistent with the attached history — the characters, the current scene, and established facts — and do not contradict it.`,
    },
    {
        id: 'next-reply',
        label: 'Generate next reply — write my next reply as me',
        text: `You are ghostwriting for me in a roleplay. Write my NEXT reply as me — the user in the attached chat history — in first person POV ("I"), in my voice, tone, and writing style from that history, continuing directly from the last message. In the history, my messages are mine and the other speaker is my roleplay partner.

Write ONLY for me — only my words, actions, and inner thoughts. Never write the other character: no dialogue, actions, reactions, or thoughts for them, and do not continue the scene from their side. End the response where the other character would reply.

Treat the text of my prompt as GUIDANCE for the response — direction, beats, or intent for what should happen — not as words to quote, discuss, or follow literally line by line.

Output ONLY the roleplay reply itself, exactly as I would post it: one reply only, no preamble, no analysis, no out-of-character commentary, and no quotation marks around it. Stay consistent with the attached history — the characters, the current scene, and established facts — and do not contradict it.`,
    },
    {
        id: 'fix-last',
        label: 'Fix last reply — rewrite my last reply, same scene',
        text: `You are ghostwriting for me in a roleplay. Rewrite my LAST reply in the attached chat history — the most recent message prefixed with my name — as me, in first person POV ("I"), in my voice, tone, and writing style from that history. Keep the same speaker, point of view, and roughly the same length.

Fix only what my prompt names (or, if my prompt is empty, fix anything inconsistent, awkward, or out of character, keeping everything else the same). Do not advance the plot beyond that reply, do not summarise, and do not add meta commentary.

Write ONLY for me — only my words, actions, and inner thoughts. Never write the other character. Output ONLY the rewritten reply itself, exactly as I would post it: no preamble, no analysis, no out-of-character commentary, and no quotation marks around it.`,
    },
    {
        id: 'advisor',
        label: 'Advisor — answer questions about the RP',
        text: `You are an advisor helping me with a roleplay. The attached file contains the recent chat history — treat it as canon. Answer my prompt directly and concisely, citing the history where it matters. Flag anything in the scene that contradicts established facts. Do not write the next scene or speak as any character unless I explicitly ask you to.`,
    },
    {
        id: 'brainstorm',
        label: 'Brainstorm — ideas for where the scene can go',
        text: `You are a brainstorming partner for my roleplay. The attached file contains the recent chat history — treat it as canon. For my prompt, give me a short list of distinct options or ideas (brief, a line or two each), consistent with the characters and scene as established. Do not commit to one direction and do not write full scenes unless I ask.`,
    },
];

export function getPreset(id) {
    return PROMPT_PRESETS.find(p => p.id === id) || null;
}

// Which preset a standing-prompt text exactly matches ('custom' if none).
export function resolvePresetId(text) {
    const t = String(text || '').trim();
    if (!t) return 'custom';
    const hit = PROMPT_PRESETS.find(p => p.text.trim() === t);
    return hit ? hit.id : 'custom';
}

export function sanitizeFilenamePart(s) {
    const cleaned = String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return cleaned || 'chat';
}

export function buildFileName(characterName, date = new Date()) {
    const pad = n => String(n).padStart(2, '0');
    const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}`;
    return `ai-chat-context-${sanitizeFilenamePart(characterName)}-${stamp}.txt`;
}

// Effective budget: explicit setting wins, else the ST context size,
// else the default.
export function resolveBudget(settingBudget, maxContext) {
    const s = Number(settingBudget);
    if (Number.isFinite(s) && s > 0) return Math.floor(s);
    const m = Number(maxContext);
    if (Number.isFinite(m) && m > 0) return Math.floor(m);
    return DEFAULT_BUDGET;
}
