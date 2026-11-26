// Scene Anchor — pure core logic (no SillyTavern imports, unit-testable in node).
// Extracts a compact scene state from chat text and validates it against the
// source text so an invented location can never become the anchor.
// v2.8.1: hashTextV24 is the shared hashText now (ext-utils-v100.js).
import { hashText } from '../../../../ext-utils-v100.js';

export const SCENE_KEYS = ['Location', 'Present', 'Character state', 'Key objects', 'Activity', 'Time & weather'];

export const EXTRACTOR_SYSTEM = `You are a scene-state extractor for a roleplay chat. You do not write story. You only report the scene as explicitly established in the transcript.

Rules:
- Use ONLY facts stated in the transcript or the previous scene state. Never invent a place, vehicle, person, object, or condition.
- Location = where the characters physically are right now, per the most recent explicit staging. A single stray inconsistent mention does not move the scene; the location established by repeated explicit staging wins.
- Location wording: copy the place words from the transcript itself. Never use a synonym or paraphrase for a place (for example, do not write "entrance" if the transcript says "door", and do not write "vehicle" if it names a specific one).
- If the scene has not moved, carry the previous location forward unchanged.
- If a field is not established, write: not established
- Output EXACTLY these 6 lines, nothing else, no preamble:
Location: <specific place and sub-place>
Present: <who is physically present>
Character state: <clothing / wet / dry / injuries / held items, per character, brief>
Key objects: <important objects in the scene>
Activity: <what is happening right now>
Time & weather: <time of day / weather if stated>`;

const STOP = new Set(('the a an and or but if then else when while of at by for with about into through after over between out against during without before under around among am is are was were be been being have has had having do does did doing would should could ought you he she it we they them his her its our their this that these those as so than too very can will just now inside outside near room area place still currently right'.split(' ')));

export function buildExtractorPrompt(previousScene, transcript) {
    return `PREVIOUS SCENE STATE:\n${previousScene || '(none yet)'}\n\nTRANSCRIPT (oldest to newest):\n${transcript}\n\nOutput the current scene state now, following the 6-line format exactly.`;
}

export function parseScene(text) {
    if (!text) return null;
    const out = {};
    for (const line of String(text).split(/\r?\n/)) {
        const m = line.match(/^\s*-?\s*([A-Za-z &]+):\s*(.+)$/);
        if (!m) continue;
        const key = SCENE_KEYS.find(k => k.toLowerCase() === m[1].trim().toLowerCase());
        if (key) out[key] = m[2].trim();
    }
    if (!out['Location']) return null;
    for (const k of SCENE_KEYS) if (!out[k]) out[k] = 'not established';
    return out;
}

export function formatScene(scene) {
    return SCENE_KEYS.map(k => `${k}: ${scene[k]}`).join('\n');
}

function words(text) {
    return String(text).toLowerCase().match(/[a-z']+/g) || [];
}

function contentWords(text) {
    return words(text).filter(w => w.length > 3 && !STOP.has(w));
}

// The location line is the anchor. Every content word in it must appear in
// the sources (transcript + previous scene). This is what stops a "bus"
// that was never in the chat from ever being written into the Author's Note.
export function missingLocationWords(scene, sourceText) {
    // Fix 2026-10-25: "not established" is the extractor's own sentinel for an
    // unestablished field (see EXTRACTOR_SYSTEM above), not an invented place.
    // Exempt exactly that phrase (case/punctuation-insensitive) before the
    // word check, so a location-less scene does not fail validation, fail
    // the retry the same way, and suspend the view with a yellow toast.
    // Anything else containing those words (e.g. "not established kitchen")
    // still goes through the full check below.
    const locNormalised = String(scene?.['Location'] || '').trim().toLowerCase().replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ');
    if (locNormalised === 'not established') return [];
    const vocab = new Set(words(sourceText));
    // >=3 letters here (not the usual >3): short place words like "bus"/"car"
    // are exactly the inventions this check exists to catch.
    const locWords = words(scene?.['Location'] || '').filter(w => w.length >= 3 && !STOP.has(w));
    return locWords.filter(w => !vocab.has(w.replace(/'s$/, '')));
}

// v2.7.2: same check for Character state + Key objects, but ONLY for
// garment / held-object words — the Abby-test failure was a clothing swap
// (shorts -> skirt) that passed validation and was injected as canon.
// Other state words (wet, blushing, sitting) are summaries, not facts,
// so they stay unchecked. "not established" sentinel exempt, as above.
export const STATE_WORDS = ['shorts', 'skirt', 'pants', 'trousers', 'jeans', 'leggings', 'dress', 'skort', 'culottes', 'capris', 'shirt', 'blouse', 'top', 'bra', 'panties', 'underwear', 'jacket', 'hoodie', 'sweater', 'socks', 'shoes', 'boots', 'heels', 'sandals', 'bikini', 'swimsuit', 'purse', 'handbag', 'wallet', 'phone', 'towel', 'keys', 'glasses', 'book', 'cup', 'mug', 'bottle', 'backpack', 'umbrella', 'magazine', 'remote'];
export function missingStateWords(scene, sourceText) {
    const vocab = new Set(words(sourceText));
    const stateText = [scene?.['Character state'] || '', scene?.['Key objects'] || ''].join(' ');
    if (stateText.trim().toLowerCase().replace(/[^a-z\s]/g, '').replace(/\s+/g, ' ') === 'not established') return [];
    const found = words(stateText).filter(w => STATE_WORDS.includes(w.replace(/'s$/, '')));
    return [...new Set(found)].filter(w => !vocab.has(w.replace(/'s$/, '')));
}

export function validateScene(scene, sourceText) {
    const missing = missingLocationWords(scene, sourceText);
    if (missing.length) {
        return { ok: false, reason: `location words not in chat: ${missing.join(', ')}` };
    }
    const missingState = missingStateWords(scene, sourceText);
    if (missingState.length) {
        return { ok: false, reason: `clothing/object words not in chat: ${missingState.join(', ')}` };
    }
    return { ok: true };
}

// v2.5: one quiet retry after a validation rejection. The retry prompt is
// the normal extractor prompt plus the exact rejected words and a hard
// instruction to reuse transcript wording for Location — a paraphrase
// like "entrance" (transcript: "backstage door") should come back in
// transcript words instead of failing the whole update.
export function buildRetryPrompt(previousScene, transcript, missingWords) {
    const missing = (missingWords || []).join(', ');
    return `${buildExtractorPrompt(previousScene, transcript)}\n\nRETRY: your previous scene used words that do not appear in the transcript: ${missing}. For Location, Character state and Key objects, reuse ONLY exact words from the transcript — copy the wording from the transcript itself, no synonyms, no paraphrases. Output the 6-line scene state again.`;
}

export const SCENE_HEADER = '[Scene — auto-tracked for THIS chat. This is where the scene is right now. Do not contradict it, and do not move the scene, change location, or add a vehicle/place unless the story itself does.]';

export function composeNote(sceneText, previousNote) {
    const HEADER = SCENE_HEADER;
    const SEP = '\n---\n';
    let remainder = '';
    const prev = previousNote || '';
    const sepIdx = prev.indexOf(SEP);
    if (sepIdx >= 0) {
        remainder = prev.slice(sepIdx);
    } else if (prev.trim() && !prev.startsWith(HEADER)) {
        // A hand-written note existed before the plugin: preserve it below the auto block.
        remainder = SEP + prev.trim();
    }
    return HEADER + '\n' + sceneText.trim() + remainder;
}

// ---- v2: own per-chat storage + injection (no Author's Note) ----
// SillyTavern extension-prompt positions: 2 = Before Main Prompt,
// 0 = After Main Prompt, 1 = In-chat @ Depth. Roles: 0 system, 1 user,
// 2 assistant. Defaults mirror the old AN setup (in-chat, depth 4, system).
export const ANCHOR_DEFAULTS = { position: 1, depth: 4, role: 0, auto: true };

export function normalizeAnchorSettings(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    const pos = Number(r.position);
    const depth = Number(r.depth);
    const role = Number(r.role);
    return {
        position: [0, 1, 2].includes(pos) ? pos : ANCHOR_DEFAULTS.position,
        depth: Number.isFinite(depth) ? Math.min(999, Math.max(0, Math.round(depth))) : ANCHOR_DEFAULTS.depth,
        role: [0, 1, 2].includes(role) ? role : ANCHOR_DEFAULTS.role,
        auto: typeof r.auto === 'boolean' ? r.auto : ANCHOR_DEFAULTS.auto,
    };
}

// ---- v2.6: Auto Formatter coordination ----
// Scene Anchor and AutoFormatter both react to a new character reply.
// Auto Quick Format (AutoFormatter v1.5+, coordination API v1.6)
// rewrites that reply in place shortly after it lands; deriving the
// scene from the pre-format text wastes a model call, and the format
// edit then forces a second derivation anyway. So an arrival-driven
// update waits for AutoFormatter's settled signal first — but ONLY
// when an auto format will actually run. This decision is pure so it
// is unit-tested; it mirrors AutoFormatter's own autoFormatWillRun.
// Input: the autoFormatter entry of the shared extensionSettings,
// or undefined when AutoFormatter is not installed.
// v2.8.1: the decision now lives in the shared helpers
// (public/scripts/extensions/ext-utils-v100.js) — one copy for all
// three extensions instead of three. This re-export keeps every
// existing import site working unchanged.
export { autoFormatWillRun as shouldWaitForAutoFormat } from '../../../../ext-utils-v100.js';

// The header is injection dressing only; stored scene text stays clean.
export function buildInjectedText(sceneText) {
    const t = String(sceneText || '').trim();
    return t ? SCENE_HEADER + '\n' + t : '';
}

// One-time migration out of the Author's Note. Conservative: only a note
// that actually starts with our header is touched, and only while our own
// storage is empty. Returns { sceneText, noteText } or null.
export function planMigration(noteText, existingSceneText) {
    if (String(existingSceneText || '').trim()) return null;
    const note = String(noteText || '');
    if (!note.startsWith(SCENE_HEADER)) return null;
    const sceneText = extractAutoBlock(note);
    if (!sceneText.trim()) return null;
    const SEP = '\n---\n';
    const sepIdx = note.indexOf(SEP);
    const remainder = sepIdx >= 0 ? note.slice(sepIdx + SEP.length).trim() : '';
    return { sceneText, noteText: remainder };
}

export function extractAutoBlock(noteText) {
    const SEP = '\n---\n';
    const prev = noteText || '';
    const sepIdx = prev.indexOf(SEP);
    const block = sepIdx >= 0 ? prev.slice(0, sepIdx) : prev;
    // Return only the scene lines (strip the header line).
    return block.split('\n').filter(l => SCENE_KEYS.some(k => l.startsWith(k + ':'))).join('\n');
}

// ---- v2.4: per-swipe scene saves --------------------------------------
// Scene Anchor used to keep ONE scene per chat: every swipe flip forced
// a fresh extraction (a model call per flip) and overwrote the state.
// Now the scene is saved per WINDOW VIEW, exactly the way Harsh Critic
// maps its reviews: the key fingerprints the extraction window (the
// last 12 messages — index-free, but each message's name, ACTIVE swipe
// text and swipe_id — plus the chat length). Flipping a swipe, editing
// or deleting a message inside the window produces a different key;
// flipping back reproduces the old key and restores that view's saved
// scene with NO model call. A generation only runs for a window view
// that has never been derived. Hand edits are stored under the current
// view's key too, so an edit belongs to its view and comes back with it.
export const SCENE_CACHE_LIMIT = 40;

export function hashTextV24(s) {
    return hashText(s);
}

// windowMsgs: the extraction window (oldest to newest), raw ST messages
// or cleaned {name, mes, swipe_id} entries — only those three fields
// are read, and mes must be the ACTIVE swipe text (which is what ST
// keeps in mes).
export function sceneWindowKey(chatId, chatLength, windowMsgs) {
    const body = (windowMsgs || []).map(m => `${m?.name ?? ''}:${m?.mes ?? ''}:${m?.swipe_id ?? 0}`).join('\n');
    return `${chatId || ''}|${Number.isFinite(chatLength) ? chatLength : 0}|${hashTextV24(body)}`;
}

export function parseSceneCache(raw) {
    try {
        const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
        const out = {};
        for (const [k, s] of Object.entries(v)) {
            if (typeof s === 'string' && s.trim()) out[k] = s;
        }
        return out;
    } catch (e) { return {}; }
}

export function getCachedScene(cache, key) {
    if (!key || !cache || typeof cache !== 'object') return null;
    const s = cache[key];
    return (typeof s === 'string' && s.trim()) ? s : null;
}

export function putCachedScene(cache, key, sceneText, limit = SCENE_CACHE_LIMIT) {
    const out = { ...(cache && typeof cache === 'object' ? cache : {}) };
    const text = String(sceneText || '');
    if (!key || !text.trim()) return out;
    delete out[key]; // re-insert at the newest end
    out[key] = text;
    const keys = Object.keys(out);
    const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : SCENE_CACHE_LIMIT;
    while (keys.length > cap) delete out[keys.shift()];
    return out;
}

// ---- v2.8: two-version anchor + new-turn trigger -------------------
// the user's spec (2026-11-26): Scene Anchor anchors ONLY the scene BEFORE
// the latest reply. Two versions are stored: (1) the scene as it was
// before the swipe / before the latest message was generated, and
// (2) the scene created after the swipe / after generation. On a swipe
// the new generation anchors to version (1), shared from before, so the
// swiped-away attempt can never contaminate the new swipe.
// The trigger rule is the same spec: a FULL anchor run happens ONLY on
// a genuinely new turn — a new message from the user (or another person)
// after the character's reply. Consecutive character generations with
// no new input in between are a swipe, so they reuse the older anchor
// and never re-derive.

// userTurnKey(chat): fingerprint of the latest user/other-person message:
// `${index}:${hash}`. A new user message (or an edit to one) changes it;
// a consecutive character reply — a swipe or regenerate — does not.
// Solo chats only ever have the user on this side, so "user" here is
// any message with is_user set. Returns '' when there is no such message.
export function userTurnKey(chat) {
    if (!Array.isArray(chat)) return '';
    for (let i = chat.length - 1; i >= 0; i--) {
        const m = chat[i];
        if (m && m.is_user) return `${i}:${hashTextV24(m.mes ?? '')}`;
    }
    return '';
}

// Version (1), the pre-reply scene, stored in chat_metadata as JSON:
// { key, text } — key is the window key the text was captured for
// (the window as it stood when the latest reply's generation started),
// text is the scene injected for that window ('' when there was none).
export function parsePrevScene(raw) {
    try {
        const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
        if (typeof v.key !== 'string' || !v.key) return null;
        if (typeof v.text !== 'string') return null;
        return { key: v.key, text: v.text };
    } catch (e) { return null; }
}

export function formatPrevScene(prev) {
    if (!prev || typeof prev.key !== 'string' || !prev.key || typeof prev.text !== 'string') return '';
    return JSON.stringify({ key: prev.key, text: prev.text });
}

// ---- v2.5: per-view "Use scene anchor" --------------------------------
// The panel gains a per-chat "Use scene anchor" checkbox that controls
// INJECTION ONLY (derivation keeps running while it is off, so a view
// can recover on its own). Its automatic state is per window view:
// - a view with a validated / cached scene is used;
// - a view whose forced derivation (swipe / edit / delete) failed is
//   NOT used — the previous view's scene must not be injected into a
//   view it does not describe;
// - flipping back to a known view restores its scene and its use state
//   with no model call.
// A manual tick/untick is stored as an override for that view ONLY and
// is never flipped back by an automatic success or failure.

export const USE_ON = 'on';
export const USE_OFF = 'off';

function parseStringMap(raw, keep) {
    try {
        const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
        if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
        const out = {};
        for (const [k, s] of Object.entries(v)) {
            if (typeof s === 'string' && s.trim() && keep(s.trim())) out[k] = s.trim();
        }
        return out;
    } catch (e) { return {}; }
}

function putStringMap(map, key, value, limit = SCENE_CACHE_LIMIT) {
    const out = { ...(map && typeof map === 'object' ? map : {}) };
    if (!key) return out;
    delete out[key];
    if (value !== null && value !== undefined && String(value).trim()) out[key] = String(value).trim();
    const keys = Object.keys(out);
    const cap = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : SCENE_CACHE_LIMIT;
    while (keys.length > cap) delete out[keys.shift()];
    return out;
}

// Manual Use overrides: map windowKey -> 'on' | 'off'.
export function parseUseMap(raw) {
    return parseStringMap(raw, v => v === USE_ON || v === USE_OFF);
}

export function getUseOverride(map, key) {
    if (!key || !map || typeof map !== 'object') return null;
    const v = map[key];
    return (v === USE_ON || v === USE_OFF) ? v : null;
}

export function putUseOverride(map, key, value, limit = SCENE_CACHE_LIMIT) {
    return putStringMap(map, key, (value === USE_ON || value === USE_OFF) ? value : null, limit);
}

// Views whose derivation was rejected (after the retry) and must stay
// suspended quietly: map windowKey -> rejection reason. A view only
// leaves this map by deriving cleanly, being hand-fixed, being manually
// switched on, or the anchor being cleared.
export function parseFailedMap(raw) {
    return parseStringMap(raw, () => true);
}

export function getFailedReason(map, key) {
    if (!key || !map || typeof map !== 'object') return null;
    const v = map[key];
    return (typeof v === 'string' && v.trim()) ? v : null;
}

export function putFailedReason(map, key, reason, limit = SCENE_CACHE_LIMIT) {
    return putStringMap(map, key, reason || null, limit);
}

export function removeFailedReason(map, key) {
    return putStringMap(map, key, null);
}

// Should the stored scene be injected for the CURRENT view?
// override: 'on' | 'off' | null (null = automatic, per-view)
// cachedScene: this view's own saved scene, or null
// suspendedReason: this view's recorded failure, or null
// staleKey: the window key of a view that changed (swipe / edit /
// delete) and has not yet derived, restored, or been hand-fixed —
// the stored text is not trusted for that view until it resolves.
// NOTE: an ordinary appended message also changes the window key, and
// the stored scene must stay in use through it (it anchors the very
// generation that message triggers), so key inequality alone is never
// a reason to switch off — only an explicit stale mark is.
export function resolveViewUse({ override = null, sceneText = '', currentKey = '', cachedScene = null, suspendedReason = null, staleKey = '' } = {}) {
    if (override === USE_OFF) return false;
    if (override === USE_ON) return !!(String(sceneText || '').trim() || cachedScene);
    if (suspendedReason) return false;
    // v2.7.1 fix: the stale check must outrank the cache. A view that
    // changed (swipe / edit / delete) and has not resolved yet is not
    // "in use" just because some scene is cached — previously this
    // order made the stale guard dead code whenever a cache entry
    // existed, and applyScene injected the previous view's text.
    if (staleKey && currentKey && staleKey === currentKey) return false;
    if (cachedScene) return true;
    if (!String(sceneText || '').trim()) return false;
    return true;
}

// After a failed derivation, is the last good scene carried forward for
// this view (and kept in use), or is this view suspended? Carrying
// forward is only right when content was APPENDED (a new reply / the
// user's message / the follow-up pass) — the scene was fed the previous
// state and has probably not moved. A forced re-derive (swipe, edit,
// delete), opening a chat, or a manual run never adopts: if those fail,
// the view is suspended instead.
export function failureAdoptsPrevious({ force = false, reason = '' } = {}) {
    if (force) return false;
    return ['new reply', 'user message', 'follow-up'].includes(reason);
}
