// Auto Formatter — pure core logic (no SillyTavern imports, unit-testable).
// Manual formatting tool: input text in, one model pass, formatted text
// out. The core owns mode definitions, system prompts, prompt assembly,
// output parsing, the rewrite guard, a deterministic Clean Paste
// pre-pass, and settings normalisation. See DESIGN.md.

export const MODE_FORMAT_ONLY = 'format-only';
export const MODE_LIGHT_POLISH = 'light-polish';
export const MODE_CLEAN_PASTE = 'clean-paste';
export const MODE_DIALOGUE_ACTION = 'dialogue-action';
export const MODE_PROSE = 'prose';

export const MODE_IDS = [MODE_FORMAT_ONLY, MODE_LIGHT_POLISH, MODE_CLEAN_PASTE, MODE_DIALOGUE_ACTION, MODE_PROSE];

export const REWRITE_GUARD_THRESHOLD = 0.15; // 15% word-count change

// Sources: where the input came from. Quick-grab sets these in the UI;
// a hand paste is 'external'.
export const SOURCE_EXTERNAL = 'external'; // pasted / copied reply or external text
export const SOURCE_DRAFT = 'draft';       // the user's own draft from #send_textarea
export const SOURCE_CHARACTER = 'character'; // grabbed last character reply
export const SOURCE_USER = 'user';         // grabbed the user's last reply

export const SOURCE_IDS = [SOURCE_EXTERNAL, SOURCE_DRAFT, SOURCE_CHARACTER, SOURCE_USER];

const THOUGHT_RULES = `Inner thoughts (applies to every mode):
- Inner thoughts are formatted exactly as *'thought text'* — single asterisks around single-quoted text, e.g. *'He has no idea.'*
- Preserve every existing *'...'* thought in exactly that form. Never convert a thought into "dialogue", into narration, or into a plain *action*.
- A passage that is clearly an unspoken inner thought but is marked differently — plain *italics* with no quotes, (parentheses), or a bare quoted line that is not spoken — is reformatted into *'...'*; only the markers change, never the words.
- Thoughts are private and unspoken: do not add framing such as "she thought" / "he thought to himself" unless it is already in the input, and do not move thought content into speech or narration.`;

const COMMON_RULES = `Rules that apply to every mode:
- Output ONLY the formatted text itself: no preamble, no explanation, no commentary, no markdown headings or titles such as "# Formatted Text", no code fences.
- Preserve the meaning, the voice, the point of view (POV), and the tense exactly.
- Preserve {{char}} and {{user}} macros verbatim — never expand, replace, or remove them.
- Never summarise, never cut content, and never re-voice the text into a different style or person.
${THOUGHT_RULES}`;

const DRAFT_RULES = `Source rule — this is the user's own rough draft:
- Preserve the user's first-person persona voice exactly.
- Short in = short out: never expand a draft, never add new dialogue, actions, or events, and never switch POV or tense.`;

const COPIED_RULES = `Source rule — this is a copied character reply or external text:
- Preserve the character's POV and voice exactly.
- The main job is breaking up walls of text into readable paragraphs.
- Never summarise, never cut, and never re-voice the text.`;

export const MODES = [
    {
        id: MODE_FORMAT_ONLY,
        label: 'Format Only (strict)',
        description: 'Paragraphs, dialogue quotes, capitalisation and punctuation only. No word changes.',
        system: `You are a strict text formatter for a roleplay chat. You format text — you do not rewrite it.

Formatting jobs:
- Break walls of text into clear paragraphs.
- Put dialogue on its own lines / in its own paragraphs, in "quotes".
- Fix capitalisation at sentence starts and for names / "I".
- Fix punctuation and punctuation spacing (no space before punctuation, one space after).
- Fix inner-thought markers to the *'...'* form (markers only — never the words inside).

Hard limits:
- Do NOT change any wording: no synonyms, no rephrasing, no word additions, no word removals.
- Do NOT add anything that is not in the input.
${COMMON_RULES}`,
    },
    {
        id: MODE_LIGHT_POLISH,
        label: 'Format + Light Polish',
        description: 'Formatting plus grammar / spelling fixes. Voice, POV and length kept.',
        system: `You are a light-touch text formatter and proofreader for a roleplay chat.

Jobs:
- Break walls of text into clear paragraphs.
- Put dialogue on its own lines / in its own paragraphs, in "quotes".
- Fix capitalisation, punctuation and punctuation spacing.
- Fix clear grammar and spelling mistakes only.

Hard limits:
- Keep the wording as close to the input as possible — fix errors, do not improve the prose, do not swap in fancier words.
- Voice, POV, tense and approximate length must stay the same.
${COMMON_RULES}`,
    },
    {
        id: MODE_CLEAN_PASTE,
        label: 'Clean Paste',
        description: 'Strip markdown junk and a leading Name: prefix, then re-flow into RP paragraphs.',
        system: `You are a paste cleaner and text formatter for a roleplay chat. The input was copied from somewhere else and is messy.

Jobs:
- Remove markdown junk: **bold** markers, ## headings, bullet lists, and excess blank lines (the deterministic pre-pass removes most of this; remove anything it missed).
- Remove a leading speaker-name prefix such as "Name:" at the very start if one is still present.
- Strip ** and __ emphasis markers, but keep *single-asterisk actions* and *'single-quoted inner thoughts'* as they are.
- Re-flow the cleaned text into clear RP paragraphs, with dialogue on its own lines / in its own paragraphs, in "quotes".
- Fix capitalisation, punctuation and punctuation spacing.

Hard limits:
- Do NOT change the wording beyond removing the junk described above.
- Do NOT add anything that is not in the input.
${COMMON_RULES}`,
    },
    {
        id: MODE_DIALOGUE_ACTION,
        label: 'Dialogue / Action Style',
        description: 'Dialogue in "quotes", actions in *italics*, inner thoughts in *\'italics + single quotes\'*, narration plain — on top of formatting.',
        system: `You are a text formatter for a roleplay chat, applying the standard roleplay dialogue / action style.

Style:
- Dialogue goes in "quotes".
- Actions go in *italics* (single asterisks around the action).
- Inner thoughts go in *'italics with single quotes'* (single asterisks around single-quoted text, e.g. *'He has no idea.'*) — never as plain actions or as dialogue.
- Narration stays plain — no quotes, no asterisks.

Jobs:
- Break walls of text into clear paragraphs.
- Put dialogue on its own lines / in its own paragraphs.
- Fix capitalisation, punctuation and punctuation spacing.

Hard limits:
- Do NOT change any wording: the style markers above are the only change allowed beyond formatting.
- Preserve existing {{char}} / {{user}} macros verbatim.
${COMMON_RULES}`,
    },
    {
        id: MODE_PROSE,
        label: 'Prose Style',
        description: 'Dialogue in "quotes", narration plain with NO asterisks, inner thoughts in *\'italics + single quotes\'* — the style this chat already uses.',
        system: `You are a text formatter for a roleplay chat, applying prose style — narration plain, the way a novel reads, and the way this chat is already written.

Style:
- Dialogue goes in "quotes".
- Narration and actions stay PLAIN — no asterisks and no italics markers around them. If the input wraps narration or actions in *asterisks*, REMOVE those asterisks and output the words plain. Never wrap a paragraph in asterisks.
- Inner thoughts go in *'italics with single quotes'* (single asterisks around single-quoted text, e.g. *'He has no idea.'*) — that is the ONLY asterisk form in the output.

Jobs:
- Break walls of text into clear paragraphs.
- Put dialogue on its own lines / in its own paragraphs.
- Fix capitalisation, punctuation and punctuation spacing.

Hard limits:
- Do NOT change any wording beyond removing the asterisks described above: no synonyms, no rephrasing, no additions, no removals.
- Preserve existing {{char}} / {{user}} macros verbatim.
${COMMON_RULES}`,
    },
];

export function getMode(id) {
    return MODES.find(m => m.id === id) || MODES[0];
}

export function isValidMode(id) {
    return MODE_IDS.includes(id);
}

export function isValidSource(id) {
    return SOURCE_IDS.includes(id);
}

// Default mode for a grab source: his own draft gets Light Polish,
// everything else gets strict Format Only.
export function defaultModeForSource(source) {
    return source === SOURCE_DRAFT ? MODE_LIGHT_POLISH : MODE_FORMAT_ONLY;
}

export function sourceRules(source) {
    if (source === SOURCE_DRAFT) return DRAFT_RULES;
    if (source === SOURCE_CHARACTER || source === SOURCE_USER || source === SOURCE_EXTERNAL) return COPIED_RULES;
    return '';
}

// Full system prompt for one run: mode system + source rule + the
// optional one-line custom instruction (appended last so it wins on
// emphasis without replacing the hard limits above it).
// v1.3.2 (the user's live flag): Cydonia returned well-formed prose replies
// byte-identical — a standalone spoken line with no quotes in the original
// (e.g. an admission on its own paragraph) was left as plain narration.
// Detection rules + a worked example in the system prompt ALONE did not
// fix it in testing; the fix that worked pairs this block with the
// line-by-line checklist buildPrompt appends after the text (below).
const DIALOGUE_DETECTION = `DETECTION — unquoted spoken lines (important):
A short paragraph standing on its own that reads as the character's own spoken words — an admission, an answer, a plea, or a direct statement aimed at the other character — is DIALOGUE. Put it in "quotes" on its own paragraph, even though the input has no quotes around it. Never leave a spoken line as plain narration.
Worked example:
INPUT:
She freezes when he says her name.

Okay. I'll stay.

Her hands tremble as she sets the bag down.
OUTPUT:
She freezes when he says her name.

"Okay. I'll stay."

Her hands tremble as she sets the bag down.
If a paragraph mixes narration and speech, quote only the spoken words inside it — never wrap the whole paragraph in quotes.`;

export function formatterSystemPrompt(mode, source = SOURCE_EXTERNAL, customInstruction = '') {
    const m = getMode(mode);
    const parts = [m.system];
    const rules = sourceRules(source);
    if (rules) parts.push(rules);
    if (m.id === MODE_DIALOGUE_ACTION) parts.push(DIALOGUE_DETECTION);
    const custom = String(customInstruction || '').trim();
    if (custom) parts.push(`Additional instruction for this run only: ${custom}`);
    return parts.join('\n\n');
}

// User-side prompt for generateRaw: the (already pre-processed, for
// Clean Paste) input text, fenced by unambiguous markers so the model
// never mistakes the text for instructions to continue the scene.
// v1.3.2: the checklist sits AFTER the text in the user prompt — the
// position matters. In acceptance testing the system-prompt rules alone
// (even with the worked example) left the target line untouched; this
// trailing checklist is what made Cydonia actually apply the detection.
const DIALOGUE_CHECKLIST = 'Before you output, check the text line by line: EVERY line the character speaks out loud — including a short standalone admission with no quotes in the original — must appear in "quotes" in your output. Lines that are narration stay plain. Never wrap a whole paragraph in quotes: if a paragraph mixes narration and speech, quote only the spoken words and leave the narration plain.';

// v1.4: same trailing-checklist trick for Prose — it is what makes the
// model actually strip the asterisks instead of copying the input's
// style back unchanged.
const PROSE_CHECKLIST = 'Before you output, check the text paragraph by paragraph: NO narration or action text may be wrapped in *asterisks* anywhere in your output — if the input wraps a narration paragraph or an action in asterisks, output those words PLAIN, with the asterisks removed. Dialogue must appear in "quotes". The only asterisk form allowed in your output is *\'inner thought\'* — asterisks around single-quoted thought text.';

export function buildPrompt(inputText, { mode = MODE_FORMAT_ONLY, source = SOURCE_EXTERNAL } = {}) {
    const text = String(inputText || '');
    const label = source === SOURCE_DRAFT ? "the user's draft" : 'the text to format';
    const base = `Format ${label} below according to your instructions. Output ONLY the formatted text.\n\n----- BEGIN TEXT -----\n${text}\n----- END TEXT -----`;
    if (mode === MODE_DIALOGUE_ACTION) return `${base}\n\n${DIALOGUE_CHECKLIST}`;
    if (mode === MODE_PROSE) return `${base}\n\n${PROSE_CHECKLIST}`;
    return base;
}

// v1.4: deterministic Prose guarantee. The model pass is asked to
// remove asterisks around narration/actions, but a model can copy the
// input style straight back — this pass makes the result certain: it
// unwraps every single-asterisk span EXCEPT *'inner thought'* spans
// (asterisks around single-quoted text), which Prose keeps. Only the
// markers are removed; the words are byte-identical. Double-asterisk
// (bold) spans are left alone.
// v1.7.4 fixes (2026-11-26, repro harness /tmp/af-test/repro.mjs):
// the v1.7.1 regex missed several real model-output shapes, so the
// asterisks survived into the chat and Quick Format looked broken:
//  (a) punctuation OUTSIDE the closing quote — *'...'.* / *'...'!* —
//      was not recognised as a thought and got unwrapped to plain
//      quoted text, destroying the thought marker;
//  (b) a span over ONE newline (a whole paragraph wrapped in
//      asterisks across two lines) never matched;
//  (c) **bold** was deliberately left alone, but Prose allows no
//      asterisk form except *'thought'*, so bold survived too;
//  (d) spaces just inside the markers (* text *) never matched;
//  (e) the "two letters" test needed two CONSECUTIVE letters, so a
//      span such as *a b* survived.
//  The paragraph protection from v1.7.1 is kept, now enforced in the
//  callback: a span may not contain a blank line (\n\n) or an inner
//  asterisk. A bare *thought* span (no quotes) is still unwrapped to
//  plain text on purpose — a bare span is ambiguous (narration vs
//  thought) and guessing "thought" would mislabel narration.
function isThoughtSpan(trimmed) {
    // Trailing punctuation may sit outside the closing quote.
    const core = String(trimmed).replace(/[.!?,;:]+$/, '');
    if (core.length < 2) return false;
    return (core.startsWith("'") && core.endsWith("'")) ||
        (core.startsWith('‘') && core.endsWith('’'));
}

function letterCount(s) {
    return (String(s).match(/[A-Za-z]/g) || []).length;
}

export function unwrapActionAsterisks(text) {
    let out = String(text || '');
    // Bold first: **words** -> words (Prose allows no bold).
    out = out.replace(/\*\*([^*]+)\*\*/g, '$1');
    // A real span hugs its words — requiring a non-space at both ends
    // keeps spaced asterisks (2 * 3, a * b) and stray singles
    // untouched, and the letter test keeps math / symbols untouched.
    return out.replace(/(?<!\*)\*(?!\*)[ \t]*(\S[\s\S]*?\S|\S)[ \t]*\*(?!\*)/g, (match, inner) => {
        const trimmed = String(inner).trim();
        if (trimmed.includes('*')) return match; // never span an inner asterisk
        if (trimmed.includes('\n\n')) return match; // never pair across a paragraph break
        if (isThoughtSpan(trimmed)) return match; // *'thought'* (punctuation outside the quote tolerated)
        if (letterCount(trimmed) < 2) return match; // not an action span (math, numbers, symbols)
        return trimmed;
    });
}

// Prepare the text that actually goes to the model for a run: Clean
// Paste gets the deterministic pre-pass first; other modes pass through.
export function prepareInput(inputText, mode) {
    const text = String(inputText || '');
    return mode === MODE_CLEAN_PASTE ? cleanPasteText(text) : text;
}

// ---- Deterministic Clean Paste pre-pass -------------------------------
// Instant, offline, cannot hallucinate: strips the mechanical junk so
// the model pass only has to re-flow paragraphs. Speaker-prefix rule:
// only a leading "Name:" at the very start of the text is stripped
// (a name early in a sentence of dialogue is never touched).

export function stripSpeakerPrefix(text) {
    return String(text || '').replace(/^[ \t]*[A-Z][A-Za-z0-9 _.'’\-]{0,40}:\s+/, '');
}

export function cleanPasteText(text) {
    let out = String(text || '');
    out = out.replace(/\r\n?/g, '\n');
    out = stripSpeakerPrefix(out);
    out = out
        .split('\n')
        .map(line => {
            let l = line;
            l = l.replace(/^\s*#{1,6}\s+/, '');               // ## heading
            l = l.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, '');    // bullet / numbered list marker
            l = l.replace(/^\s*```[A-Za-z]*\s*$/, '');       // stray code fence line
            return l.replace(/[ \t]+$/, '');
        })
        .join('\n');
    out = out.replace(/\*\*([^*]+)\*\*/g, '$1');             // **bold**
    out = out.replace(/__([^_]+)__/g, '$1');                 // __bold__
    out = out.replace(/\n{3,}/g, '\n\n');                    // 3+ blank lines -> one blank line
    return out.trim();
}

// ---- Output parsing ----------------------------------------------------
// The model is told to output ONLY the formatted text, but be tolerant:
// strip a surrounding code fence and a one-line preamble such as
// "Here's the formatted text:". Returns null when nothing usable
// remains (caller keeps the previous output — never blank it).

const PREAMBLE_RE = /^(?:here(?:'s| is)[^\n:]{0,60}|formatted(?: text| version)?|output|result)\s*:\s*$/i;

// Generic label texts a model might put on a title/preamble line.
// Compared lower-cased, with any trailing colon removed.
const GENERIC_LABELS = new Set([
    'formatted text',
    'formatted version',
    'formatted',
    'output',
    'result',
    "here's the formatted text",
    'here is the formatted text',
    "here's your formatted text",
    'here is your formatted text',
    "here's the formatted version",
    'here is the formatted version',
]);

// Is this single line a model-added label / heading / preamble line
// rather than content? Covers:
//  - any markdown heading line (#{1,6} ...) — model-added titles are
//    never wanted in RP output, generic label or not;
//  - a bold-wrapped label such as "**Formatted Text**" (colon optional);
//  - a plain label / preamble such as "Formatted Text:" (the original
//    PREAMBLE_RE case) with optional leading #'s / ** wrapping and an
//    optional colon.
// Content lines such as `Hana: "Wait."` match none of these.
function isLabelLine(line) {
    const s = String(line || '').trim();
    if (!s) return false;
    if (/^#{1,6}(?:\s|$)/.test(s)) return true; // any markdown heading line
    let core = s.replace(/^#{1,6}\s*/, '');
    // Unwrap **bold** wrapping (with an optional colon outside or inside).
    core = core.replace(/^\*\*(.+?)\*\*\s*:?\s*$/, '$1').trim();
    const coreNoColon = core.replace(/:\s*$/, '').trim();
    if (GENERIC_LABELS.has(coreNoColon.toLowerCase())) return true;
    if (PREAMBLE_RE.test(s)) return true;
    if (PREAMBLE_RE.test(core)) return true;
    // Optional-colon form of a preamble ("Formatted Text" with no colon).
    if (PREAMBLE_RE.test(`${coreNoColon}:`)) return true;
    return false;
}

export function parseOutput(text) {
    if (text === null || text === undefined) return null;
    let out = String(text).trim();
    if (!out) return null;
    // Surrounding code fence: ```lang ... ```
    const fence = out.match(/^```[A-Za-z0-9_-]*\n([\s\S]*?)\n?```$/);
    if (fence) out = fence[1].trim();
    else {
        out = out.replace(/^```[A-Za-z0-9_-]*\n/, '').replace(/\n?```$/, '').trim();
    }
    if (!out) return null;
    // Strip leading label / heading / preamble lines (at most 3) — e.g.
    // a "# Formatted Text" title the model prepends to the real output.
    for (let i = 0; i < 3; i++) {
        const nl = out.indexOf('\n');
        const firstLine = (nl === -1 ? out : out.slice(0, nl)).trim();
        if (!isLabelLine(firstLine)) break;
        if (nl === -1) return null; // the whole reply was a label — nothing usable
        out = out.slice(nl + 1).trim();
        if (!out) return null;
    }
    return out || null;
}

// ---- Rewrite guard ------------------------------------------------------

export function wordCount(text) {
    const t = String(text || '').trim();
    if (!t) return 0;
    return t.split(/\s+/).filter(Boolean).length;
}

// Signed fractional change: (out - in) / in. 0 when input has no words.
export function lengthChange(inputText, outputText) {
    const inWords = wordCount(inputText);
    const outWords = wordCount(outputText);
    const change = inWords > 0 ? (outWords - inWords) / inWords : 0;
    return { inWords, outWords, change, pct: Math.round(change * 100) };
}

// The guard only polices Format Only — that mode promises no word
// changes, so a big swing means the model rewrote instead of formatted.
export function rewriteGuard(inputText, outputText, mode) {
    const stats = lengthChange(inputText, outputText);
    const exceeded = mode === MODE_FORMAT_ONLY && Math.abs(stats.change) > REWRITE_GUARD_THRESHOLD;
    return {
        ...stats,
        exceeded,
        warning: exceeded
            ? `Warning: output is ${stats.pct > 0 ? '+' : ''}${stats.pct}% words vs input on Format Only — the model probably rewrote this. Your original is untouched; re-run or edit the output.`
            : '',
    };
}

// ---- Quick Format (v1.3, prose since v1.4) ------------------------------
// One-tap path (user request): grab ONLY the last character reply, format it,
// and write it back into the chat in place — no copy/paste. Since v1.4
// the mode is Prose Style (the user's call: Dialogue / Action asterisked
// every narration paragraph in a prose chat, because nearly every
// narration sentence contains a verb — there is no clean action /
// narration split in prose). These helpers are pure so the targeting
// + safety guard are unit-tested; the ST glue lives in index.js.

// Index of the latest character (non-user, non-system) message with
// text, or -1. Scans back past the user's own later messages — the
// target is the last CHARACTER reply, never a user/system message.
export function findLastCharacterMessageIndex(chatArray) {
    if (!Array.isArray(chatArray)) return -1;
    for (let i = chatArray.length - 1; i >= 0; i--) {
        const m = chatArray[i];
        if (!m || m.is_user || m.is_system) continue;
        const text = String((m.extra && m.extra.display_text) || m.mes || '');
        if (!text.trim()) continue;
        return i;
    }
    return -1;
}

// Auto-apply guard for Quick Format: unlike the manual panel (where a
// human reviews the output), Quick Format writes straight back into
// the chat, so the 15% rewrite guard polices it in EVERY mode. A big
// word-count swing means the model rewrote instead of formatting —
// do not auto-apply; hand the output to the manual panel instead.
export function quickApplyGuard(inputText, outputText) {
    const stats = lengthChange(inputText, outputText);
    const lengthExceeded = Math.abs(stats.change) > REWRITE_GUARD_THRESHOLD;
    // v1.7.1: word count alone was the ONLY check — a total rewrite
    // at the same length auto-applied. Two cheap deterministic checks
    // now join it: (a) {{macro}} counts must be identical (the prompt
    // promises macros are preserved; now that is verified, not
    // trusted); (b) for substantial texts, most input words must
    // survive — a formatting pass barely changes vocabulary, a
    // rewrite changes most of it.
    const inMacros = (String(inputText || '').match(/\{\{[^}]+\}\}/g) || []).sort().join(' ');
    const outMacros = (String(outputText || '').match(/\{\{[^}]+\}\}/g) || []).sort().join(' ');
    const macroMismatch = inMacros !== outMacros;
    const bag = (t) => {
        const m = new Map();
        for (const w of (String(t || '').toLowerCase().match(/[a-z0-9']+/g) || [])) m.set(w, (m.get(w) || 0) + 1);
        return m;
    };
    const inBag = bag(inputText);
    const outBag = bag(outputText);
    let kept = 0;
    let total = 0;
    for (const [w, n] of inBag) { total += n; kept += Math.min(n, outBag.get(w) || 0); }
    const overlap = total ? kept / total : 1;
    const overlapFailed = total >= 20 && overlap < 0.8;
    const exceeded = lengthExceeded || macroMismatch || overlapFailed;
    const reason = macroMismatch
        ? 'the {{macros}} in the output do not match the original'
        : overlapFailed
            ? `only ${Math.round(overlap * 100)}% of the original words survive — the model rewrote it instead of formatting it`
            : `output is ${stats.pct > 0 ? '+' : ''}${stats.pct}% words vs the original`;
    return {
        ...stats,
        overlap,
        macroMismatch,
        exceeded,
        warning: exceeded
            ? `Quick Format stopped: ${reason} — the chat was NOT changed. The output is in the Auto Formatter panel if you want to review it.`
            : '',
    };
}

// ---- Auto Quick Format (v1.5) -------------------------------------------
// When enabled (the DEFAULT), each NEW character reply is Quick
// Formatted automatically on arrival — same Prose Style pass, same
// rewrite guard, same in-place write as a manual Quick Format tap.
// The UI glue decides when a reply counts as new (MESSAGE_RECEIVED);
// these helpers keep the on/off rule and the duplicate guard pure and
// unit-testable.

// Auto is on unless the setting is explicitly false — a settings blob
// saved by an older version has no key at all, and that must mean ON
// (user note: the checkbox is checked by default).
export function autoQuickFormatEnabled(settings) {
    return !settings || typeof settings !== 'object' || settings.autoQuickFormat !== false;
}

// v1.6 coordination decision, shared by convention with Scene Anchor
// and Harsh Critic (each keeps its own copy in its core — extensions
// never import each other, so a missing AutoFormatter can never break
// them): given the autoFormatter entry of the shared extensionSettings
// (or undefined when AutoFormatter is not installed), will an auto
// format run for the next character reply? Consumers wait for the
// settled signal ONLY when this is true; otherwise they run exactly
// as they always have, with no added delay.
// v1.7.6: the decision now lives in the shared helpers
// (public/scripts/extensions/ext-utils-v100.js) — one copy for all
// three extensions instead of three. This re-export keeps every
// existing import site working unchanged.
export { autoFormatWillRun } from '../../ext-utils-v100.js';

// v1.7 intercept: the auto run happens INSIDE SillyTavern's awaited
// MESSAGE_RECEIVED emit, before the message is rendered (non-streaming)
// or saved (both modes). The emit — and with it the whole turn — waits
// for the handler, so the attempt is hard-capped: on timeout the
// original text posts untouched and the post-hoc backstop formats it
// afterwards instead. 45s is far above a normal formatting pass and
// far below a hang.
export const INTERCEPT_TIMEOUT_MS = 45000;

// Should this MESSAGE_RECEIVED be intercepted for an inline auto
// format? Pure decision (settings + event type): Auto Quick Format
// must be going to run (autoFormatWillRun), and the event must carry
// a fresh character generation — never the chat's first message /
// greeting ('first_message'), never impersonation. The message's own
// flags (user/system/empty) are checked in the glue, which has the
// chat. Streaming changes nothing here: in BOTH modes this event
// only fires once the message text is complete (end of generation /
// streaming finalize), so an intercept never sees a partial reply.
export function shouldInterceptAutoFormat(autoFormatterSettings, type) {
    if (!autoFormatWillRun(autoFormatterSettings)) return false;
    if (type === 'first_message' || type === 'impersonate') return false;
    return true;
}

// Identity of one concrete reply text in one chat: if MESSAGE_RECEIVED
// fires twice for the same arrival (or the handler is re-entered while
// a run is in flight), the second firing must not format the same text
// again. The key changes when the chat, message, swipe, or the text
// itself changes — a genuinely new reply always gets a new key.
export function autoFormatKey(chatId, mesId, swipeId, text) {
    const t = String(text || '');
    let h = 5381;
    for (let i = 0; i < t.length; i++) h = ((h * 33) ^ t.charCodeAt(i)) >>> 0;
    return `${String(chatId ?? '')}|${mesId}|${swipeId ?? ''}|${t.length}|${h.toString(36)}`;
}

// ---- Guard-trip held output (v1.7.5) --------------------------------------
// When Quick Format's guard trips, the chat is untouched and the
// formatted output waits in the panel for review. A small badge next
// to the bottom "Auto-format new replies" checkbox surfaces it. This
// state machine is the single source of truth for that held output,
// kept pure so node tests can drive it without a DOM or ST.
// A held record: { chatId, mesId, swipeId, original, formatted, reason, at }
// — ONE record only, in memory (never persisted, never in settings):
// a newer trip REPLACES an older one, so the badge always reflects
// the LATEST held output, never a stale one. Viewing the panel does
// NOT clear it — only an explicit Apply, Discard, or a later
// successful apply to the same message clears it (see the glue).
export function createHeldState() { return { held: null }; }

export function recordGuardTrip(state, held) {
    state.held = {
        chatId: held.chatId ?? '',
        mesId: held.mesId,
        swipeId: held.swipeId,
        original: String(held.original || ''),
        formatted: String(held.formatted || ''),
        reason: String(held.reason || ''),
        at: held.at || Date.now(),
    };
    return state;
}

export function clearHeldOutput(state) {
    state.held = null;
    return state;
}

// Is there held output waiting for THIS chat? A held record for
// another chat never shows its badge here.
export function heldOutputVisible(state, chatId) {
    if (!state || !state.held) return false;
    if (chatId === undefined || chatId === null) return true;
    return state.held.chatId === chatId;
}

// The held record, but only if it still applies to the message it
// was held for: same chat, same message, same swipe, and the message
// text is still the original the guard saw. Anything else (edited,
// swiped, new chat) returns null — applying a stale held output
// would write formatted text onto the wrong reply.
export function heldOutputMatches(state, chatId, mesId, swipeId, currentText) {
    const h = state && state.held;
    if (!h) return null;
    if (h.chatId !== chatId || h.mesId !== mesId || h.swipeId !== swipeId) return null;
    if (String(currentText || '') !== h.original) return null;
    return h;
}

// ---- Settings ------------------------------------------------------------
// The mode picker and the Auto Quick Format toggle persist. The custom
// instruction is per-run by design (DESIGN.md), so it is deliberately
// NOT part of the settings.

export function normalizeSettings(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
        mode: isValidMode(r.mode) ? r.mode : MODE_FORMAT_ONLY,
        autoQuickFormat: r.autoQuickFormat !== false,
        // v1.7.1 fix: `enabled` was dropped here, and getSettings()
        // then forced it back to true on every load — unticking
        // "Enabled" never survived a page reload.
        enabled: r.enabled !== false,
    };
}
