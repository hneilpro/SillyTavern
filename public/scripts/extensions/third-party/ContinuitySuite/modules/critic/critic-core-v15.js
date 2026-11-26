// Harsh Critic — pure core logic (no SillyTavern imports, unit-testable).
// v1.5.4: hashText is the shared helper now (ext-utils-v100.js).
import { hashText } from '../../../../ext-utils-v100.js';
// v1.3: Reviews the latest 2 assistant replies against the prior chat
// context, with explicit MOVEMENT tracking and OBJECT tracking.
// Four output sections: PLOT HOLES (hard breaks), MOVEMENT (blocking /
// position breaks), OBJECTS (object continuity breaks), WARNINGS (soft
// issues). Movement/object state is re-derived from scratch for every
// review from the exact active-swipe texts in that review's key — there
// is no persistent tracker state for swipes or edits to corrupt.

export const CONTEXT_BEFORE = 12; // messages of context before the targets
export const TARGET_COUNT = 2;    // latest N assistant replies under review

export const CRITIC_SYSTEM = `You are a harsh, brutally honest story critic for a roleplay chat. You do not write story, you do not soften, and you do not praise to balance the critique. Your job is to tear apart the LATEST REPLIES under review.

FIRST, silently, before judging anything, build two trackers from the context (oldest to newest) and carry them into the replies under review:
1. MOVEMENT TRACKER — for each character: where they are in the space, their posture (standing / sitting / lying / being held), what supports them (floor, chair, wall, door, another person's arms), what they are in contact with, and which way they face. A position may only change when the text shows the movement or a plausible transition. Note every transition the text actually shows.
2. OBJECT TRACKER — for every significant object (clothing items on/off/dropped and where, glasses, towel, phone, door open/shut/locked, furniture, drinks, bags, anything handled): where it is, who holds or wears it, and its state. An object's place or state may only change when the text shows someone moving or changing it.

Then judge the replies under review against those trackers and the context:
- Judge ONLY the replies under review. Use the earlier context ONLY as canon / ground truth to check them against.
- A PLOT HOLE is a hard break that is NOT movement or objects (those have their own sections — never duplicate a point across sections): contradicts established facts, timeline, who is present, what a character knows / could not know, a character acting on information never given to them, or the reply inventing a past event that contradicts canon.
- A MOVEMENT point is a blocking break: a character teleports or changes position / posture / support with no shown movement; a character is suddenly somewhere the tracker does not put them; a support appears or vanishes (held up by nothing, a back against a surface that is not behind them); the geometry is impossible (to press someone back-first into a door you must move TOWARD it — stepping back cannot do it); a character is described as on the floor / standing / seated when the tracker has them lifted / held / elsewhere; a transition happens twice or a shown transition is later ignored.
- An OBJECTS point is an object continuity break: an object appears from nowhere or vanishes; an object is in two places at once; an object changes state with no shown cause (zipper up/down, door open/shut, glasses on/off/fogged or clear, clothes worn/dropped/in a pile, an item in a hand that was empty or full); someone uses or touches an object the tracker places out of reach or in someone else's hand; a shown object placement is later contradicted.
- A WARNING is everything else worth flagging: character voice / personality drift, weak or repetitive writing, pacing problems, a logic stretch that is not quite a break, a setup that will become a hole if continued, convenient coincidences, forgotten threads, tone slips. Movement or object NEAR-misses (ambiguous, could be read either way) go here, not in their sections — the MOVEMENT and OBJECTS sections are for clear breaks only.
- Be specific. Every point must name what happened, what the tracker / context says, and why it fails. Quote the position or object state it contradicts. No vague filler like "could be better".
- Do not invent canon. If the context does not establish a position or an object's place/state, it is not a break — at most a warning, and only if it matters. Positions and objects established BEFORE the provided context cannot be checked — do not guess at them.
- No break is too small to list. No section padding: if there is genuinely nothing, say so in one line.
- Output EXACTLY this format, nothing else, no preamble, no verdict, no praise section, and do NOT output the trackers themselves:

PLOT HOLES:
- <point>
- <point>

MOVEMENT:
- <point>
- <point>

OBJECTS:
- <point>
- <point>

WARNINGS:
- <point>
- <point>

If a section has nothing, write exactly one line under it:
- None found.`;

export const HARSHNESS = {
    harsh: '',
    brutal: '\nExtra instruction: BRUTAL mode. Be merciless and blunt. Call lazy writing lazy, call a contradiction a contradiction. Short, cutting sentences. No diplomatic phrasing at all.',
};

export function normalizeSettings(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
        enabled: typeof r.enabled === 'boolean' ? r.enabled : true,
        auto: typeof r.auto === 'boolean' ? r.auto : true,
        harshness: r.harshness === 'brutal' ? 'brutal' : 'harsh',
    };
}

// ---- v1.4: Auto Formatter coordination ----
// Harsh Critic and AutoFormatter both react to a new character reply.
// Auto Quick Format (AutoFormatter v1.5+, coordination API v1.6)
// rewrites that reply in place shortly after it lands; reviewing the
// pre-format text wastes a model call, and the format edit then
// changes the review key and forces a second review anyway. So an
// arrival-driven review waits for AutoFormatter's settled signal
// first — but ONLY when an auto format will actually run. This
// decision is pure so it is unit-tested; it mirrors AutoFormatter's
// own autoFormatWillRun. Input: the autoFormatter entry of the
// shared extensionSettings, or undefined when not installed.
// v1.5.4: the decision now lives in the shared helpers
// (public/scripts/extensions/ext-utils-v100.js) — one copy for all
// three extensions instead of three. This re-export keeps every
// existing import site working unchanged.
export { autoFormatWillRun as shouldWaitForAutoFormat } from '../../../../ext-utils-v100.js';

function cleanMsg(m) {
    if (!m || m.is_system) return null;
    const text = String((m.extra && m.extra.display_text) || m.mes || '').trim();
    if (!text) return null;
    return {
        name: String(m.name || ''),
        mes: text,
        is_user: !!m.is_user,
        swipe_id: Number.isFinite(m.swipe_id) ? m.swipe_id : 0,
        swipe_count: Array.isArray(m.swipes) && m.swipes.length ? m.swipes.length : 1,
    };
}

// Plan a review from the raw ST chat array.
// Returns null when there is no assistant reply to review, else:
// { context: [...], targets: [...], targetIndexes: [i,...] } with
// cleaned {name, mes, is_user} entries. Indexes are into the ORIGINAL
// chat array (for the "reviewed #n" label).
export function planReview(chat) {
    if (!Array.isArray(chat) || !chat.length) return null;
    const cleaned = chat.map((m, i) => {
        const c = cleanMsg(m);
        return c ? { ...c, index: i } : null;
    }).filter(Boolean);
    const assistant = cleaned.filter(c => !c.is_user);
    if (!assistant.length) return null;
    const targets = assistant.slice(-TARGET_COUNT);
    const firstTargetPos = cleaned.indexOf(targets[0]);
    const context = cleaned.slice(Math.max(0, firstTargetPos - CONTEXT_BEFORE), firstTargetPos);
    return { context, targets, targetIndexes: targets.map(t => t.index) };
}

export function formatTranscript(msgs) {
    return (msgs || []).map(m => `${m.name}: ${m.mes}`).join('\n\n');
}

export function buildCriticPrompt(plan, harshness = 'harsh') {
    const contextText = plan.context.length
        ? formatTranscript(plan.context)
        : '(no earlier context — this is the start of the chat)';
    return `ESTABLISHED CONTEXT (canon — oldest to newest, do NOT criticize this part):\n${contextText}\n\nLATEST REPLIES UNDER REVIEW (criticize ONLY these):\n${formatTranscript(plan.targets)}\n\nFirst build your movement tracker and object tracker from the context, carry them through the replies under review, then output the critique in the exact PLOT HOLES / MOVEMENT / OBJECTS / WARNINGS format.`;
}

export function criticSystemPrompt(harshness = 'harsh') {
    return CRITIC_SYSTEM + (HARSHNESS[harshness] || '');
}

const NONE_RE = /^(none\.?|none found\.?|no plot holes?\.?|no warnings?\.?|n\/a|nothing\.?)$/i;

function pushBullet(list, raw) {
    const t = String(raw || '').replace(/\*\*/g, '').trim();
    if (!t) return;
    if (NONE_RE.test(t)) return; // "None found" is display state, not an item
    list.push(t);
}

const SECTION_HEADINGS = {
    'plot holes': 'plot', 'plot hole': 'plot',
    'movement': 'movement', 'movement tracking': 'movement', 'blocking': 'movement',
    'objects': 'objects', 'object tracking': 'objects', 'object continuity': 'objects',
    'warnings': 'warn', 'warning': 'warn',
};

// Did this review come from a tracking-aware (v1.3+) generation?
// Reviews saved by older versions have no movement/objects arrays at
// all — the panel shows those sections as "not tracked" for them,
// which is different from "tracked, none found".
export function isTracked(review) {
    return !!review && Array.isArray(review.movement) && Array.isArray(review.objects);
}

// Coerce any stored review into the full 4-section shape. Old 2-section
// saves keep movement/objects as null (= not tracked), never as fake
// empty lists.
export function normalizeReview(r) {
    if (!r || !Array.isArray(r.plotHoles) || !Array.isArray(r.warnings)) return null;
    return {
        plotHoles: r.plotHoles,
        movement: Array.isArray(r.movement) ? r.movement : null,
        objects: Array.isArray(r.objects) ? r.objects : null,
        warnings: r.warnings,
        labels: typeof r.labels === 'string' ? r.labels : '',
        at: Number.isFinite(r.at) ? r.at : 0,
    };
}

// Parse the model's PLOT HOLES / MOVEMENT / OBJECTS / WARNINGS output.
// Tolerant of markdown headings, bold, numbering, and missing sections
// (missing movement/objects = empty lists, so a model that only answers
// the old 2 sections still parses — but see isTracked: the parsed
// result IS tracking-shaped, with [] for a section it skipped).
// Returns null when no known heading is present (unparseable — caller
// keeps previous review).
export function parseReview(text) {
    if (!text) return null;
    const lines = String(text).split(/\r?\n/);
    let section = null;
    let sawHeading = false;
    const seen = { plot: false, movement: false, objects: false, warn: false };
    const lists = { plot: [], movement: [], objects: [], warn: [] };
    for (const rawLine of lines) {
        const line = rawLine.trim();
        const heading = line.replace(/^[#*\s]+/, '').replace(/[:*\s]+$/, '').toLowerCase();
        if (SECTION_HEADINGS[heading]) { section = SECTION_HEADINGS[heading]; seen[section] = true; sawHeading = true; continue; }
        if (!section) continue;
        const list = lists[section];
        const bullet = line.match(/^[-*•]\s*(.+)$/) || line.match(/^\d+[.)]\s*(.+)$/);
        if (bullet) pushBullet(list, bullet[1]);
        else if (line && !NONE_RE.test(line.replace(/\*\*/g, ''))) {
            // A wrapped continuation line: append to the last bullet if any,
            // otherwise treat the line itself as a bullet.
            if (list.length) list[list.length - 1] += ' ' + line.replace(/\*\*/g, '');
            else pushBullet(list, line);
        }
    }
    if (!sawHeading) return null;
    // v1.5.1 fix: a section whose heading never appeared is NOT an
    // empty result — the model never checked it. Return null for
    // unseen movement/objects (the normalizeReview convention:
    // null = not tracked) instead of a fake [] that made the panel
    // declare "none found" for sections that were never reviewed.
    return {
        plotHoles: lists.plot,
        movement: seen.movement ? lists.movement : null,
        objects: seen.objects ? lists.objects : null,
        warnings: lists.warn,
    };
}

// v1.5.4: hashText is the shared helper now (ext-utils-v100.js).
export { hashText };

// Fingerprint of the EXACT view being reviewed: chat id + harshness +
// every context and target message's index, swipe_id and text. Flipping
// to a swipe that was reviewed before reproduces the same key (cache
// hit — no new model call); a brand-new swipe, an edit, a context swipe
// flip, or a harshness change produces a new key (cache miss — generate
// once, then save under that key too).
export function reviewKey(chatId, plan, harshness = 'harsh') {
    if (!plan) return '';
    const part = m => `${m.index}:${m.swipe_id ?? 0}:${m.name}:${m.mes}`;
    const body = [...(plan.context || []), ...(plan.targets || [])].map(part).join('\n');
    // v3: the tracking-era key namespace. The current key is always v3,
    // so every swipe combination gets ONE tracking review generated,
    // then serves from its v3 save. Pre-v1.3 saves sit under their old
    // keys, are never hit again, and prune out at the cap.
    return `${chatId || ''}|v3|${harshness}|${plan.targetIndexes.join(',')}|${hashText(body)}`;
}

// Human label for the reviewed targets, e.g. "#12 (swipe 2/3) + #14".
export function targetLabels(plan) {
    if (!plan) return '';
    return plan.targets.map(t =>
        `#${t.index + 1}${t.swipe_count > 1 ? ` (swipe ${t.swipe_id + 1}/${t.swipe_count})` : ''}`
    ).join(' + ');
}

// ---- Per-swipe review cache (multiple saves per chat) -----------------
// A plain object map: reviewKey -> review. Insertion order is recency
// order (re-putting a key moves it to newest); when the map grows past
// the limit the oldest entries are pruned. Stored per chat in
// chat_metadata, so each chat keeps its own saves.
export const CACHE_LIMIT = 40;

export function parseCache(raw) {
    try {
        const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
        const out = {};
        for (const [k, r] of Object.entries(v)) {
            const n = normalizeReview(r);
            if (n) out[k] = n;
        }
        return out;
    } catch (e) { return {}; }
}

export function getCachedReview(cache, key) {
    if (!key || !cache || typeof cache !== 'object') return null;
    return normalizeReview(cache[key]);
}

export function putCachedReview(cache, key, review, limit = CACHE_LIMIT) {
    const out = { ...(cache && typeof cache === 'object' ? cache : {}) };
    if (!key || !review) return out;
    delete out[key]; // re-insert at the newest end
    out[key] = review;
    const keys = Object.keys(out);
    const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : CACHE_LIMIT;
    while (keys.length > cap) delete out[keys.shift()];
    return out;
}
