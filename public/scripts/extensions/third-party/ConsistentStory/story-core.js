// Consistent Story — pure state core (no SillyTavern imports; node-testable).
// Design (see DESIGN.md): a fixed-schema JSON ledger updated ONLY by
// validated delta ops. The model proposes ops; this code disposes.
// Every op must carry a verbatim evidence quote from the source message;
// ops that fail validation are dropped, never half-applied.

export const SNAPSHOT_VERSION = 2;

// Checkpoint cadence for delta storage (audit B9, v1.4.0): a snapshot
// stores the FULL ledger only when its chain depth (parent-pointer
// distance from a genesis snapshot) is a multiple of this interval —
// or when the owner edited it. Every other snapshot stores only its
// validated delta ops; its state is reconstructed by replaying from
// the nearest checkpoint ancestor. 25 bounds reconstruction to at
// most 24 delta replays (each a few validated ops over a KB-scale
// state — sub-millisecond to low milliseconds) while cutting stored
// state copies ~25x. It also matches the cadence the v1 design used
// for its (never-wired) periodic full refresh.
export const CHECKPOINT_INTERVAL = 25;

export function hashText(text) {
    // FNV-1a 32-bit — content keying for snapshots, not a security hash.
    let h = 0x811c9dc5;
    const s = String(text ?? '');
    for (let i = 0; i < s.length; i++) {
        h ^= s.charCodeAt(i);
        h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
}

export function snapshotKey(mesId, swipeId) {
    return `${mesId}:${swipeId}`;
}

// Story notes (v1.7.0): a deliberately SMALL free-form list beside
// facts/threads — the one place the extractor may record a short
// storytelling detail that fits no structured field (a promise's
// exact wording, a recurring motif, a beat to pay off later). Hard
// caps keep it from becoming a second summary: at most
// NOTE_MAX_COUNT notes of at most NOTE_MAX_CHARS each; when full,
// the OLDEST note drops (the same deterministic compaction spirit
// as the cold tier — no model call, no rewriting).
export const NOTE_MAX_COUNT = 20;
export const NOTE_MAX_CHARS = 240;

// ---------- structured outfits (v1.12.0) ----------
// A character's outfit used to be one free-text string. It is now
// EITHER that same string (legacy snapshots, untouched) OR a list
// of structured items: [{ name, states: [..] }] — one entry per
// garment/accessory, each carrying its current state attributes
// ("worn", "open", "damp", "unbuttoned", ...). The structured form
// is what the critic checks state changes against: "the coat
// became buttoned" is only visible as a contradiction when the
// coat's states are data, not prose. Both forms render to the
// same prose via outfitText(), so injection and the panel are
// unchanged for legacy states; normalizeState validates the
// structured form wherever it appears, and migrateOutfit()
// upgrades a free-text outfit in place (splitting on commas —
// the shape every set_outfit the extractor has ever emitted
// uses) without inventing states the text never stated.
export function normalizeOutfitItems(items) {
    if (!Array.isArray(items)) return [];
    const out = [];
    for (const item of items) {
        if (!item || typeof item !== 'object') continue;
        // The name must be an actual string — a numeric or object
        // "name" is model noise, and stringifying it would mint a
        // garment literally called "42" into the ledger.
        if (typeof item.name !== 'string') continue;
        const name = item.name.trim();
        if (!name) continue;
        const states = [...new Set((Array.isArray(item.states) ? item.states : [])
            .map(s => String(s ?? '').trim()).filter(Boolean))];
        out.push({ name, states });
    }
    return out;
}

// Free-text outfit -> structured items. Splits on commas and
// semicolons; a trailing parenthetical becomes state words
// ("item (damp, open)" -> name "item", states damp + open).
// Deliberately conservative: no state is invented that the text
// does not contain, and a text with no separators becomes ONE
// item with no states rather than a guess at its parts.
export function parseOutfitItems(text) {
    const s = String(text ?? '').trim().replace(/^wearing\s+/i, '');
    if (!s) return [];
    // Split on commas/semicolons that are NOT inside parentheses —
    // a state list "(damp, open)" contains commas of its own.
    const parts = [];
    {
        let depth = 0;
        let cur = '';
        for (const ch of s) {
            if (ch === '(') depth++;
            if (ch === ')') depth = Math.max(0, depth - 1);
            if ((ch === ',' || ch === ';') && depth === 0) { parts.push(cur); cur = ''; continue; }
            cur += ch;
        }
        parts.push(cur);
    }
    const items = [];
    for (const part of parts) {
        const p = part.trim();
        if (!p) continue;
        const m = /^(.+?)\s*\(([^)]*)\)\s*$/.exec(p);
        if (m) {
            items.push({ name: m[1].trim(), states: m[2].split(/[,\/]+/).map(x => x.trim()).filter(Boolean) });
        } else {
            items.push({ name: p, states: [] });
        }
    }
    return normalizeOutfitItems(items);
}

// Either outfit form -> structured items (legacy string parsed,
// structured form validated and copied).
export function outfitToItems(outfit) {
    if (Array.isArray(outfit)) return normalizeOutfitItems(outfit);
    return parseOutfitItems(outfit);
}

// Either outfit form -> the prose every renderer has always
// shown: "item (damp, open), second item, third item".
// A legacy string renders as itself, byte for byte.
export function outfitText(outfit) {
    if (typeof outfit === 'string') return outfit;
    if (!Array.isArray(outfit)) return '';
    return normalizeOutfitItems(outfit)
        .map(i => i.states.length ? `${i.name} (${i.states.join(', ')})` : i.name)
        .join(', ');
}

// Upgrade every character's free-text outfit in a state to the
// structured form, in place. Idempotent; structured outfits and
// empty outfits pass through untouched. Returns the state.
export function migrateOutfit(state) {
    if (!state || typeof state !== 'object') return state;
    for (const c of Object.values(state.characters ?? {})) {
        if (c && typeof c.outfit === 'string' && c.outfit.trim()) {
            c.outfit = parseOutfitItems(c.outfit);
        }
    }
    return state;
}

// The states recorded for one named item of a structured outfit
// (case-insensitive name match), or null when the outfit is
// legacy prose / the item is absent — the critic treats null as
// "no structured claim", never as a contradiction.
export function outfitItemStates(outfit, itemName) {
    if (!Array.isArray(outfit)) return null;
    const wanted = String(itemName ?? '').trim().toLowerCase();
    const item = normalizeOutfitItems(outfit).find(i => i.name.toLowerCase() === wanted);
    return item ? [...item.states] : null;
}

// ---------- scene object dedupe (v1.12.2) ----------
// Extraction sometimes lists the same scene object twice — once
// bare and once with a location qualifier ("wooden box" and
// "wooden box (on the table)") — because the model treats the
// qualified mention as a new object. They are ONE item: the
// qualifier is a state of the item, not a second item. Dedupe by
// base name (the text before a trailing parenthetical); when a
// bare and a qualified form collide, the QUALIFIED form wins
// (it carries strictly more information); order follows first
// appearance. Applied on write (set_scene), on read
// (normalizeState) and on render (panel / scene line), so a
// ledger already holding duplicates cleans up everywhere it is
// shown or injected without a storage rewrite.
// Location words that mark a trailing place qualifier (v1.13.86):
// "shirt on the floor" and "shirt (on the floor in the green room)"
// are the same object — the qualifier is a state of the item, not a
// second item. Only a phrase that reads as a place counts, so a
// colour or material qualifier ("shirt in red") never collapses.
const SCENE_OBJECT_PLACE_WORDS = new Set([
    'floor', 'table', 'room', 'bathroom', 'kitchen', 'bedroom', 'tile',
    'ground', 'shelf', 'counter', 'desk', 'chair', 'couch', 'bed',
    'nightstand', 'door', 'window', 'wall', 'corner', 'hallway', 'venue',
    'stage', 'bus', 'shower', 'sink', 'closet', 'wardrobe', 'dresser',
    'sofa',
]);
export function sceneObjectBase(entry) {
    let s = String(entry ?? '').replace(/\s*\([^)]*\)\s*$/, '').trim();
    // Strip a trailing location-phrase qualifier: "shirt on the
    // floor" -> "shirt". Only when the phrase after the preposition
    // names a place (see SCENE_OBJECT_PLACE_WORDS).
    const m = /\s+(on|in|at|near|beside|under|behind|inside)\s+(.+)$/i.exec(s);
    if (m) {
        const tailWords = m[2].toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
        if (tailWords.some(w => SCENE_OBJECT_PLACE_WORDS.has(w))) {
            const head = s.slice(0, m.index).trim();
            if (head) s = head;
        }
    }
    return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ');
}

// True when the entry carries a qualifier the base strips (a
// trailing parenthetical or a trailing location phrase) — the
// qualified form carries strictly more information, so it wins
// a dedupe collision.
function sceneObjectIsQualified(entry) {
    const full = String(entry ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ');
    return sceneObjectBase(entry) !== full;
}

export function dedupeSceneObjects(list) {
    const out = [];
    const indexByBase = new Map();
    for (const raw of Array.isArray(list) ? list : []) {
        const entry = String(raw ?? '').trim();
        if (!entry) continue;
        const base = sceneObjectBase(entry);
        if (!base) continue;
        const qualified = sceneObjectIsQualified(entry);
        if (!indexByBase.has(base)) {
            indexByBase.set(base, out.length);
            out.push(entry);
            continue;
        }
        const idx = indexByBase.get(base);
        // When both are qualified, the longer one wins — it carries
        // more information ("shirt (on the floor in the green room)"
        // over "shirt on the floor").
        if (qualified && (!sceneObjectIsQualified(out[idx]) || entry.length > out[idx].length)) out[idx] = entry;
    }
    return out;
}

export function emptyState() {
    return {
        scene: { location: '', time: '', present: [], objects: [] },
        characters: {}, // name -> { location, outfit (string | [{name, states[]}]), condition, holding: [itemId], relationships: {name: text} }
        items: {},      // itemId -> { name, holder: name|null, location: string|null, status }
        facts: [],      // { id, text, evidenceMsg, status: 'active'|'resolved' }
        threads: [],    // { id, text, status: 'open'|'resolved' }
        notes: [],      // { id, text, evidenceMsg } — capped, see above
    };
}

// Fill any ledger arrays a pre-notes snapshot lacks (v1.7.0
// backwards compatibility): states written before notes existed
// have no notes[] — they read as an empty list, never an error.
// Idempotent and safe on any state-shaped object.
export function normalizeState(state) {
    if (!state || typeof state !== 'object') return emptyState();
    if (!Array.isArray(state.notes)) state.notes = [];
    state.notes = dedupeNotes(state.notes);
    // Note-id repair (gap fix G1, 2026-12-05): states stored before
    // the minting fix can hold duplicate note ids (two notes minted
    // at the cap in one message). Re-mint each later duplicate with
    // a fresh suffix above the live maximum; texts and order are
    // untouched, and a state without duplicates passes through
    // unchanged.
    {
        const seenIds = new Set();
        let maxSuffix = 0;
        for (const n of state.notes) {
            const m = /-(\d+)$/.exec(String(n?.id ?? ''));
            if (m) maxSuffix = Math.max(maxSuffix, Number(m[1]));
        }
        for (const n of state.notes) {
            if (!n || typeof n !== 'object') continue;
            if (seenIds.has(n.id)) n.id = `n${n.evidenceMsg ?? 0}-${++maxSuffix}`;
            seenIds.add(n.id);
        }
    }
    if (!Array.isArray(state.facts)) state.facts = [];
    if (!Array.isArray(state.threads)) state.threads = [];
    if (!state.scene || typeof state.scene !== 'object') state.scene = { location: '', time: '', present: [], objects: [] };
    if (Array.isArray(state.scene.objects)) state.scene.objects = dedupeSceneObjects(state.scene.objects);
    if (!state.characters || typeof state.characters !== 'object') state.characters = {};
    if (!state.items || typeof state.items !== 'object') state.items = {};
    // Structured outfits (v1.12.0): an outfit ARRAY is validated
    // item by item; a legacy string is left exactly as stored —
    // migration to the structured form is explicit (migrateOutfit)
    // so stored history is never silently rewritten by a read.
    for (const c of Object.values(state.characters)) {
        if (c && Array.isArray(c.outfit)) c.outfit = normalizeOutfitItems(c.outfit);
    }
    return state;
}

export function itemIdFromName(name) {
    return String(name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
}

function ensureCharacter(state, name) {
    if (!state.characters[name]) {
        state.characters[name] = { location: '', outfit: '', condition: '', holding: [], relationships: {} };
    }
    return state.characters[name];
}

const KNOWN_OPS = new Set([
    'set_scene', 'move', 'set_outfit', 'set_condition', 'set_relationship',
    'give_item', 'drop_item', 'set_item_status',
    'add_fact', 'resolve_fact', 'add_thread', 'resolve_thread', 'add_note',
]);

// Evidence matching normalises whitespace runs on BOTH sides before
// the substring test (audit B7): models routinely re-wrap lines and
// collapse spaces, and a verbatim-only test rejected legitimate ops
// in bulk for a purely typographic difference.
function normalizeForEvidence(text) {
    return String(text ?? '').replace(/\s+/g, ' ').trim();
}

const needText = (v) => typeof v === 'string' && v.trim().length > 0;

// Resolve-op target matching (v1.10.0 audit, defect C2): the
// extractor is told to resolve a fact/thread by matching its text,
// but models paraphrase — punctuation, casing, a dropped article.
// The old lookup demanded the id or the EXACT text, so a paraphrased
// resolve silently did nothing while still counting as "applied":
// the ledger kept the thread open forever (the owner's entry-denied
// thread stayed open for a whole session after the guard had let
// them through). Matching now falls back through normalized
// equality and containment, in both directions. Returns the entry
// or null; validateOp rejects a resolve that matches nothing, so a
// no-op resolve is visible instead of silent.
function normalizeForMatch(text) {
    return String(text ?? '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
}

// Payload grounding (v1.10.0 audit, defect C1 — critical): the
// evidence check alone only proved SOME quote existed in the
// message; the op's own payload could be invented wholesale behind
// a 3-character quote ("the"). Free-text payloads (fact / thread /
// note text) must now be grounded in the message: at least 40% of
// their significant words (4+ letters) must actually appear in the
// message text. Facts are paraphrases, so the bar is overlap, not
// identity — but a wholly invented fact scores ~0 and is rejected.
export function payloadGrounded(text, messageText) {
    const words = [...new Set(normalizeForMatch(text).split(' ').filter(w => w.length >= 4))];
    if (!words.length) return true;
    const msg = normalizeForMatch(messageText);
    const present = words.filter(w => msg.includes(w)).length;
    return present / words.length >= 0.4;
}

export function findResolveTarget(list, op) {
    if (!Array.isArray(list)) return null;
    if (needText(op?.id)) {
        const byId = list.find(e => e.id === op.id);
        if (byId) return byId;
    }
    if (!needText(op?.text)) return null;
    const exact = list.find(e => e.text === op.text);
    if (exact) return exact;
    const wanted = normalizeForMatch(op.text);
    if (!wanted) return null;
    const byNorm = list.find(e => normalizeForMatch(e.text) === wanted);
    if (byNorm) return byNorm;
    // Containment: the model's text is often the stored text with a
    // clause added or dropped. Require a substantial overlap so a
    // short generic phrase cannot resolve the wrong entry.
    return list.find(e => {
        const have = normalizeForMatch(e.text);
        if (!have) return false;
        if (have.includes(wanted) && wanted.length >= 12) return true;
        if (wanted.includes(have) && have.length >= 12) return true;
        return false;
    }) ?? null;
}

// Per-op required fields (audit B8): an op missing the fields its
// handler dereferences is rejected on its own — never applied, where
// it used to mint characters/items keyed "undefined" or "".
function missingField(op) {
    switch (op.op) {
        case 'move':
            if (!needText(op.entity)) return 'move requires entity';
            // v1.13.85: an empty `to` is the departure clear — the
            // character has left the scene and holds no location
            // (the panel drops a location-less, absent character).
            // It is not a missing field.
            if (op.to === '') return null;
            return needText(op.to) ? null : 'move requires to';
        case 'set_outfit':
            if (!needText(op.entity)) return 'set_outfit requires entity';
            // v1.12.0: outfit may be the legacy free-text string
            // OR a structured items list [{name, states[]}].
            if (typeof op.outfit === 'string') return null;
            // An explicitly empty items list is a valid CLEAR
            // (undressed/naked — v1.12.8): the extraction rules
            // instruct exactly this form, so rejecting it kept the
            // stale outfit standing.
            if (Array.isArray(op.items) && (op.items.length === 0 || normalizeOutfitItems(op.items).length)) return null;
            return 'set_outfit requires outfit (string) or items (structured list)';
        case 'set_condition':
            if (!needText(op.entity)) return 'set_condition requires entity';
            return typeof op.condition === 'string' ? null : 'set_condition requires condition';
        case 'set_relationship':
            if (!needText(op.entity)) return 'set_relationship requires entity';
            if (!needText(op.with)) return 'set_relationship requires with';
            return needText(op.text) ? null : 'set_relationship requires text';
        case 'give_item':
            if (!needText(op.item)) return 'give_item requires item';
            return needText(op.holder) ? null : 'give_item requires holder';
        case 'drop_item':
            return needText(op.item) ? null : 'drop_item requires item';
        case 'set_item_status':
            return needText(op.item) ? null : 'set_item_status requires item';
        case 'set_scene':
            return (needText(op.location) || needText(op.time)
                || (Array.isArray(op.present) && op.present.length)
                || (Array.isArray(op.objects) && op.objects.length))
                ? null : 'set_scene changes nothing (no location/time/present/objects)';
        case 'add_fact':
            return needText(op.text) ? null : 'add_fact requires text';
        case 'add_thread':
            return needText(op.text) ? null : 'add_thread requires text';
        case 'add_note':
            return needText(op.text) ? null : 'add_note requires text';
        case 'resolve_fact':
            return (needText(op.id) || needText(op.text)) ? null : 'resolve_fact requires id or text';
        case 'resolve_thread':
            return (needText(op.id) || needText(op.text)) ? null : 'resolve_thread requires id or text';
        default:
            return null;
    }
}

// Validate one op against the message text (evidence must be a
// verbatim quote, modulo whitespace normalisation) and the current
// state (no ops on tombstoned/resolved items except re-activation
// via give_item). Returns an error string or null.
// A `move` target (or scene location) must be a PLACE, not a
// movement description (v1.13.84): the extractor sometimes copies
// the message's motion phrasing ("moved from shadows toward Mara")
// into `to`, and the panel then renders it as a location. The
// check is deliberately narrow — a leading movement verb, an
// origin ("from ..."), or a direction ("toward ...") — so real
// places ("inside the garden room", "behind Mara") pass.
const MOVEMENT_OPENERS = new Set(['moved', 'went', 'came', 'stepped', 'walked', 'ran', 'headed', 'turned', 'emerged', 'advanced', 'retreated', 'slipped', 'crept', 'rushed', 'dashed', 'strolled', 'wandered', 'approached', 'followed', 'shifted', 'slid', 'drifted', 'hurried', 'marched', 'strode', 'tiptoed', 'stumbled', 'lunged', 'darted', 'raced', 'ambled', 'shuffled', 'limped', 'hobbled', 'crawled', 'climbed', 'descended', 'crossed', 'entered', 'exited', 'arrived', 'returned', 'stood', 'sat', 'lay', 'knelt', 'crouched', 'rose', 'sank', 'fell', 'kneeling', 'standing', 'sitting', 'lying', 'crouching', 'leaning', 'bowing', 'bending', 'squatting', 'reclining', 'perching']);
export function looksLikeMovementPhrase(text) {
    const t = String(text ?? '').trim().toLowerCase();
    if (!t) return false;
    const first = t.split(/\s+/, 1)[0].replace(/[^a-z]/g, '');
    if (MOVEMENT_OPENERS.has(first)) return true;
    // A "X position" is a posture, not a place ("kneeling position
    // in front of Mara" is where the body is, not where it is).
    if (/\bposition\b/.test(t)) return true;
    if (t.startsWith('from ')) return true;
    if (t.includes(' toward ') || t.includes(' towards ')) return true;
    return false;
}

// Note-motif words (v1.13.86): the distinctive stemmed content
// words of a note. Two notes sharing one are the same motif — the
// rule is one note per motif, so a second note on the same motif
// is a duplicate, not a new detail. Stems are light (common
// suffixes only); the 6-letter bar keeps short generic words
// ("band", "used", "shame") from counting as a motif.
const NOTE_STOPWORDS = new Set(['the', 'a', 'an', 'and', 'or', 'but', 'of', 'to', 'in', 'on', 'for', 'with', 'as', 'at', 'by', 'from', 'that', 'this', 'these', 'those', 'she', 'her', 'he', 'his', 'him', 'they', 'their', 'them', 'it', 'its', 'is', 'was', 'are', 'were', 'be', 'been', 'has', 'have', 'had', 'will', 'would', 'can', 'could', 'not', 'no', 'very', 'just', 'about', 'into', 'over', 'under', 'after', 'before', 'when', 'while', 'you', 'your', 'i', 'my', 'me', 'we', 'our', 'us', 'who', 'whom', 'which', 'what', 'where', 'why', 'how', 'all', 'any', 'some', 'none', 'each', 'every', 'both', 'either', 'neither', 'one', 'two', 'first', 'second', 'something', 'anything', 'everything', 'nothing', 'someone', 'anyone', 'everyone', 'another', 'because', 'through', 'between', 'without', 'within', 'around', 'during', 'still', 'again', 'never', 'always', 'often', 'quite', 'really', 'actually', 'simply', 'almost', 'already', 'finally', 'suddenly', 'slowly', 'quickly', 'gently', 'softly', 'quietly', 'carefully', 'completely', 'entirely', 'totally', 'fully', 'mostly', 'nearly', 'detail', 'details', 'number', 'worth', 'remember', 'remembering', 'remembered', 'thing', 'things', 'stuff', 'moment', 'moments', 'scene', 'message', 'story', 'event', 'events', 'place', 'time', 'way', 'ways', 'part', 'parts', 'fact', 'facts', 'note', 'notes']);
function noteStem(word) {
    let w = String(word ?? '').toLowerCase().replace(/[^a-z]/g, '');
    if (w.length > 5 && w.endsWith('ing')) w = w.slice(0, -3);
    else if (w.length > 4 && w.endsWith('ed')) w = w.slice(0, -2);
    else if (w.length > 4 && w.endsWith('ism')) w = w.slice(0, -3);
    else if (w.length > 4 && w.endsWith('ity')) w = w.slice(0, -3);
    else if (w.length > 4 && w.endsWith('ies')) w = w.slice(0, -3) + 'y';
    else if (w.length > 3 && w.endsWith('ly')) w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith('es')) w = w.slice(0, -2);
    else if (w.length > 3 && w.endsWith('s')) w = w.slice(0, -1);
    if (w.length > 5 && w.endsWith('e')) w = w.slice(0, -1);
    return w;
}
export function noteMotifWords(text) {
    const words = normalizeForMatch(text).split(' ').filter(Boolean);
    const out = new Set();
    for (const w of words) {
        if (NOTE_STOPWORDS.has(w)) continue;
        const stem = noteStem(w);
        if (stem.length >= 6) out.add(stem);
    }
    return out;
}
// Meta-summary phrasing (v1.13.86): a note that says what the
// message ESTABLISHED or REVEALED is a summary of the message,
// not the rare specific detail the rule requires.
const NOTE_SUMMARY_RES = [
    /\bis\s+(?:established|revealed|shown|confirmed|made clear)\b/i,
    /\bwe\s+learn\b/i,
    /\bthis\s+(?:shows|reveals|establishes|moment|scene|message|confession)\b/i,
    /\bin\s+this\s+(?:scene|message|moment)\b/i,
    /\braw\s+confession\b/i,
    /\bis\s+a\s+summary\b/i,
];
export function noteIsSummaryLike(text) {
    return NOTE_SUMMARY_RES.some(re => re.test(String(text ?? '')));
}
// Note dedupe on read (v1.13.86): stored notes that repeat a motif
// or read like summaries are hidden from the panel and the prompt,
// even when they predate the validateOp enforcement — the ledger
// already holding duplicates cleans up everywhere it is shown or
// injected without a storage rewrite. First note per motif wins;
// summary-like notes drop.
function dedupeNotes(notes) {
    const out = [];
    const seen = new Set();
    for (const n of Array.isArray(notes) ? notes : []) {
        if (!n || typeof n !== 'object') continue;
        const text = String(n.text ?? '').trim();
        if (!text) continue;
        if (noteIsSummaryLike(text)) continue;
        const motifs = noteMotifWords(text);
        let dup = false;
        for (const m of motifs) if (seen.has(m)) { dup = true; break; }
        if (dup) continue;
        for (const m of motifs) seen.add(m);
        out.push(n);
    }
    return out;
}

// Outfit hygiene (v1.13.86): an outfit is garments/accessories,
// never a verb phrase or a description of what the character is
// doing. "stretching and fixing his collar" names no garment and
// starts with a gerund — it is not an outfit, and storing it makes
// the panel present an action as clothing. A leading gerund is
// only a problem when the phrase is a clause (gerund + possessive
// or "and"); a descriptive participle before a garment ("dripping
// wet shirt") is a real outfit.
export function outfitTextIsGarbage(text) {
    const s = String(text ?? '').trim().replace(/^wearing\s+/i, '');
    if (!s) return false;
    if (/^(?:completely |fully |totally |stark )?(naked|none|nothing|nude|bare|unclothed)\b/i.test(s)) return false;
    const words = normalizeForMatch(s).split(' ').filter(Boolean);
    const hasGarment = words.some(w => VERIFIER_GARMENTS.has(w));
    // Generic clothing words count as an outfit ("outfit number 0",
    // "a red outfit", "her travelling clothes" name no specific
    // garment but are still clothing). An outfit naming neither a
    // garment nor a generic clothing word is a posture, an attitude
    // or an action ("casual, unbothered posture on couch") — not
    // something worn.
    const GENERIC_CLOTHING = new Set(['outfit', 'clothes', 'attire', 'garments', 'garment', 'ensemble', 'costume']);
    const hasGeneric = words.some(w => GENERIC_CLOTHING.has(w));
    // A nudity word plus a body part is a partial-nudity description
    // ("bare shoulders") — a real outfit-state string, not garbage.
    const NUDITY_WORDS = new Set(['bare', 'naked', 'nude', 'exposed', 'uncovered', 'topless', 'bottomless']);
    const BODY_PARTS = new Set(['shoulders', 'shoulder', 'arms', 'arm', 'chest', 'breasts', 'breast', 'legs', 'leg', 'thighs', 'thigh', 'hips', 'hip', 'back', 'stomach', 'belly', 'waist', 'neck', 'face', 'skin', 'midriff', 'cleavage', 'buttocks', 'bottom', 'feet', 'foot', 'hands', 'hand']);
    if (words.some(w => NUDITY_WORDS.has(w)) && words.some(w => BODY_PARTS.has(w))) return false;
    if (!hasGarment && !hasGeneric) return true;
    const first = words[0] ?? '';
    // Gerund-led only: an action, not an outfit. A bare "no garment
    // noun" test was too strict — "outfit number 0", "a red outfit"
    // and "her travelling clothes" name no garment from the
    // verifier's list but are still outfits. The gerund is the
    // signal: "stretching and fixing his collar" and "adjusting her
    // blazer" are clauses; a descriptive participle before a garment
    // ("dripping wet shirt") is a real outfit.
    if (/ing$/.test(first) && first.length >= 5) {
        if (!hasGarment) return true;
        const second = words[1] ?? '';
        if (['her', 'his', 'their', 'my', 'the', 'a', 'and'].includes(second)) return true;
    }
    return false;
}

export function validateOp(op, state, messageText) {
    if (!op || typeof op !== 'object') return 'op is not an object';
    if (!KNOWN_OPS.has(op.op)) return `unknown op: ${op.op}`;
    if (typeof op.evidence !== 'string' || op.evidence.length < 3) return 'missing evidence quote';
    if (!normalizeForEvidence(messageText).includes(normalizeForEvidence(op.evidence))) return 'evidence is not a verbatim quote from the message';
    const missing = missingField(op);
    if (missing) return missing;
    if (op.op === 'move' && looksLikeMovementPhrase(op.to)) return 'move target is a movement description, not a place';
    if (op.op === 'set_outfit' && typeof op.outfit === 'string' && outfitTextIsGarbage(op.outfit)) return 'set_outfit text is a verb phrase or names no garment, not an outfit';
    if (op.op === 'set_outfit' && Array.isArray(op.items)) {
        for (const it of op.items) {
            if (it && typeof it.name === 'string' && outfitTextIsGarbage(it.name)) return 'set_outfit item name is a verb phrase or names no garment, not an outfit';
        }
    }
    if (op.op === 'set_scene' && typeof op.location === 'string' && looksLikeMovementPhrase(op.location)) return 'scene location is a movement description, not a place';
    if (op.op === 'add_note') {
        // Notes stay SMALL by validation, not by clipping after the
        // fact: an over-long or duplicate note is rejected whole,
        // like every other invalid op.
        if (String(op.text).trim().length > NOTE_MAX_CHARS) return `add_note text exceeds ${NOTE_MAX_CHARS} characters`;
        const notes = Array.isArray(state?.notes) ? state.notes : [];
        if (notes.some(n => String(n?.text ?? '').trim() === String(op.text).trim())) return 'duplicate note';
        // Motif + summary enforcement (v1.13.86): one note per
        // motif, and never a summary of the message. Four notes on
        // the same professionalism-eroding motif all landed because
        // only exact-text duplicates were rejected.
        if (noteIsSummaryLike(op.text)) return 'add_note reads like a summary of the message, not a rare specific detail';
        const newMotifs = noteMotifWords(op.text);
        for (const n of notes) {
            const oldMotifs = noteMotifWords(n?.text ?? '');
            for (const m of newMotifs) {
                if (oldMotifs.has(m)) return `add_note repeats the motif "${m}" an earlier note already recorded`;
            }
        }
    }
    if (op.op === 'set_item_status' && op.item) {
        const item = state.items[itemIdFromName(op.item)];
        if (!item) return 'set_item_status names an item that is not in the ledger';
        if (item.status === 'gone' && op.status === 'gone') return 'item already tombstoned';
    }
    // A resolve that matches nothing used to count as applied while
    // changing nothing (defect C2) — reject it so the failure is
    // visible in the rejection log and the extractor's next pass can
    // see the entry is still open.
    if (op.op === 'resolve_fact' && !findResolveTarget(state?.facts, op)) return 'resolve_fact matches no fact in the ledger';
    if (op.op === 'resolve_thread' && !findResolveTarget(state?.threads, op)) return 'resolve_thread matches no open thread in the ledger';
    // Free-text payloads must be grounded in the message (defect
    // C1): a verbatim quote somewhere in the op does not prove the
    // fact/note text came from the message at all. Threads are
    // exempt: an open thread is an interpretation by design ("being
    // denied access" for a message that shows an argument at a door
    // — few of its words appear verbatim), and it renders as a
    // question, not as authoritative state.
    if ((op.op === 'add_fact' || op.op === 'add_note')
        && !payloadGrounded(op.text, messageText)) {
        return `${op.op} text is not grounded in the message (invented content)`;
    }
    // Duplicate facts/threads (audit M2): re-adding an identical
    // active entry bloats the tiers and the fold; notes already had
    // this guard.
    if (op.op === 'add_fact') {
        const dup = (state?.facts ?? []).some(f => f.status === 'active' && normalizeForMatch(f.text) === normalizeForMatch(op.text));
        if (dup) return 'duplicate fact';
    }
    if (op.op === 'add_thread') {
        const dup = (state?.threads ?? []).some(t => t.status === 'open' && normalizeForMatch(t.text) === normalizeForMatch(op.text));
        if (dup) return 'duplicate thread';
    }
    // Tombstone permanence (audit H1): a 'gone' item stays gone.
    // Only give_item may re-activate it (someone produces it again);
    // drop_item and set_item_status used to resurrect it by accident.
    if ((op.op === 'drop_item' || op.op === 'set_item_status') && op.item) {
        const item = state?.items?.[itemIdFromName(op.item)];
        if (item && item.status === 'gone' && !(op.op === 'set_item_status' && op.status === 'gone')) {
            return 'item is gone (tombstoned) and cannot change state except via give_item';
        }
    }
    return null;
}

// Scene-time hygiene (v1.13.86): a time is a phase or a clock
// reading, never an action clause. The model writes mid-scene
// framing into the time field ("after Joren has finished, during
// Ren's use of Mara") — that is not a time, and storing it makes
// the panel state the story's action as its clock. cleanSceneTime
// drops the non-time segments (action clauses, bare state words,
// parenthetical hedges) and returns the remaining time, or null
// when nothing time-like survives — in which case the stored time
// is left alone (an empty or invalid time never clobbers a good one).
const SCENE_TIME_BAD_SEGMENT_RES = [
    /\bduring\b[^,]*\b(use|thrust|kiss|sex|fuck)\b/i,
    /\buse\s+of\b/i,
    /\bwhile\b/i,
    /\bhas\s+(?:finished|just)\b/i,
    /^\s*as\s+(?:he|she|they)\b/i,
    /^\s*as\s+\S+\s+\w+s\b/i,
];
const SCENE_TIME_STATE_WORDS = new Set(['recovering', 'exhausted', 'spent', 'resting', 'waiting', 'standing', 'sitting', 'lying', 'kneeling']);
export function cleanSceneTime(time) {
    const s = String(time ?? '').trim();
    if (!s) return null;
    const segments = s.split(',').map(x => x.trim().replace(/\s*\([^)]*\)\s*/g, '').trim()).filter(Boolean);
    const kept = [];
    for (const seg of segments) {
        if (SCENE_TIME_BAD_SEGMENT_RES.some(re => re.test(seg))) continue;
        const words = seg.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);
        if (words.length === 1 && SCENE_TIME_STATE_WORDS.has(words[0])) continue;
        kept.push(seg);
    }
    return kept.length ? kept.join(', ') : null;
}

// Apply ONE already-validated op to state, mutating it. Shared by
// applyDelta (live extraction) and replayDelta (checkpoint
// reconstruction) so the two paths can never drift apart: replaying
// the ops applyDelta accepted, in order, over the same base state
// reproduces the state applyDelta produced — the equivalence the
// delta-storage tests pin.
function applyOpUnchecked(state, op, mesId) {
    switch (op.op) {
        case 'set_scene':
            if (typeof op.location === 'string') state.scene.location = op.location;
            if (typeof op.time === 'string') {
                const cleaned = cleanSceneTime(op.time);
                if (cleaned) state.scene.time = cleaned;
            }
            if (Array.isArray(op.present)) state.scene.present = op.present.filter(x => typeof x === 'string');
            // Scene objects (v1.5.0): the full current list of notable
            // physical objects in the scene, replaced wholesale like
            // `present` — the extractor states the scene as it now is.
            // Deduped (v1.12.2): a bare and a location-qualified
            // mention of the same object are one item.
            if (Array.isArray(op.objects)) state.scene.objects = dedupeSceneObjects(op.objects.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim()));
            break;
        case 'move': {
            const c = ensureCharacter(state, op.entity);
            c.location = String(op.to ?? '');
            break;
        }
        case 'set_outfit': {
            // Structured form (v1.12.0): a validated items list is
            // stored as data. The hedge guard below cannot apply
            // (there is no prose to hedge in), and an empty list
            // was already rejected by validation.
            if (Array.isArray(op.items)) {
                const items = normalizeOutfitItems(op.items)
                    .filter(i => !/^(?:completely |fully |totally |stark )?(naked|none|nothing|nude|bare|unclothed)(?: at all)?$/i.test(i.name.trim()));
                ensureCharacter(state, op.entity).outfit = items;
                break;
            }
            // Normalize first: models sometimes include the verb
            // ("wearing a silver ring") — renderers add their own
            // "wearing", so a stored verb doubles it.
            const outfit = String(op.outfit ?? '').trim().replace(/^wearing\s+/i, '');
            // Hedge guard (v1.5.0 live find): the extractor sometimes
            // fills the field with a non-answer ("not specified, but
            // visible and wearing enough to be present...") when the
            // message never mentions clothing. A hedge is not a fact —
            // drop the op instead of storing prose as an outfit.
            if (/^(not specified|unspecified|unknown|not mentioned|not stated)\b/i.test(outfit)) break;
            // A string that STARTS with a nudity word is a nude
            // outfit even when the model appends a parenthetical
            // ("naked (bare, dark hair...)") — the old test required
            // the string to END with the word, so it stored the prose
            // verbatim and the panel rendered "wearing naked (...)".
            // A bare adjective after the word ("bare shoulders") is
            // partial and does NOT count.
            ensureCharacter(state, op.entity).outfit = /^(?:completely |fully |totally |stark )?(naked|none|nothing|nude|bare|unclothed)(?:\s+at all)?(?:\s*\([^)]*\))?\s*$/i.test(outfit) ? [] : outfit;
            break;
        }
        case 'set_condition':
            ensureCharacter(state, op.entity).condition = String(op.condition ?? '');
            break;
        case 'set_relationship':
            ensureCharacter(state, op.entity).relationships[String(op.with ?? '')] = String(op.text ?? '');
            break;
        case 'give_item': {
            const id = itemIdFromName(op.item);
            const holder = String(op.holder ?? '');
            // Single-holder invariant: strip from any previous holder.
            for (const c of Object.values(state.characters)) {
                c.holding = c.holding.filter(x => x !== id);
            }
            if (!state.items[id]) state.items[id] = { name: String(op.item), holder: null, location: null, status: 'held' };
            state.items[id].holder = holder || null;
            state.items[id].location = null;
            state.items[id].lastMentioned = mesId;
            if (state.items[id].status === 'gone') state.items[id].status = 'held';
            if (holder) ensureCharacter(state, holder).holding.push(id);
            break;
        }
        case 'drop_item': {
            const id = itemIdFromName(op.item);
            for (const c of Object.values(state.characters)) {
                c.holding = (c.holding ?? []).filter(x => x !== id);
            }
            if (!state.items[id]) state.items[id] = { name: String(op.item), holder: null, location: null, status: 'dropped' };
            state.items[id].holder = null;
            state.items[id].location = String(op.location ?? state.scene.location ?? '');
            state.items[id].status = 'dropped';
            state.items[id].lastMentioned = mesId;
            break;
        }
        case 'set_item_status': {
            const id = itemIdFromName(op.item);
            if (state.items[id]) {
                state.items[id].status = String(op.status ?? state.items[id].status);
                state.items[id].lastMentioned = mesId;
                if (op.status === 'gone') {
                    state.items[id].holder = null;
                    for (const c of Object.values(state.characters)) {
                        c.holding = c.holding.filter(x => x !== id);
                    }
                }
            }
            break;
        }
        case 'add_fact': {
            // mesId in the ID (audit B14): two swipe branches
            // re-extracting from the same base used to mint the
            // same ID for different facts.
            const id = `f${mesId}-${state.facts.length + 1}`;
            state.facts.push({ id, text: String(op.text ?? ''), evidenceMsg: mesId, status: 'active' });
            break;
        }
        case 'resolve_fact': {
            const fact = findResolveTarget(state.facts, op);
            if (fact) fact.status = 'resolved';
            break;
        }
        case 'add_thread':
            state.threads.push({ id: `t${mesId}-${state.threads.length + 1}`, text: String(op.text ?? ''), status: 'open' });
            break;
        case 'resolve_thread': {
            const thread = findResolveTarget(state.threads, op);
            if (thread) thread.status = 'resolved';
            break;
        }
        case 'add_note': {
            if (!Array.isArray(state.notes)) state.notes = [];
            // ID minting (gap fix G1, 2026-12-05): the suffix used
            // to be notes.length + 1, but cap eviction pins the
            // length at NOTE_MAX_COUNT, so a second note landing in
            // the SAME message at the cap re-minted the first note's
            // id exactly (n<mes>-21 twice). Derive the suffix from
            // the largest suffix live in the state instead: eviction
            // drops the OLDEST notes (smallest suffixes), so the max
            // survives and new ids stay unique. Deterministic in the
            // state alone, so replay mints the same ids apply did.
            let maxSuffix = 0;
            for (const n of state.notes) {
                const m = /-(\d+)$/.exec(String(n?.id ?? ''));
                if (m) maxSuffix = Math.max(maxSuffix, Number(m[1]));
            }
            state.notes.push({ id: `n${mesId}-${maxSuffix + 1}`, text: String(op.text ?? '').trim(), evidenceMsg: mesId });
            // Cap: oldest drops first — deterministic, no rewriting.
            while (state.notes.length > NOTE_MAX_COUNT) state.notes.shift();
            break;
        }
    }
}

// Apply validated ops to a deep copy of state. Returns { state, applied, rejected }.
// Entity normalisation (v1.13.87): an op naming a character by a
// bare name that uniquely matches a present character (the model's
// "Ren" for the ledger's "you (Ren)") is rewritten to that
// character's key before validation, so the panel never grows a
// duplicate character. Only a unique match rewrites.
export function normalizeEntityName(state, entity) {
    const e = String(entity ?? '').trim();
    if (!e) return e;
    const chars = state?.characters ?? {};
    if (chars[e]) return e;
    const present = Array.isArray(state?.scene?.present) ? state.scene.present : Object.keys(chars);
    const matches = present.filter(name => name !== e && verifierMentions(name, e));
    return matches.length === 1 ? matches[0] : e;
}
function normalizeOpEntity(state, op) {
    if (!op || typeof op !== 'object') return op;
    let out = op;
    if (typeof op.entity === 'string') {
        const norm = normalizeEntityName(state, op.entity);
        if (norm !== op.entity) out = { ...out, entity: norm };
    }
    if (typeof op.holder === 'string') {
        const norm = normalizeEntityName(state, op.holder);
        if (norm !== op.holder) out = { ...out, holder: norm };
    }
    return out;
}
export function applyDelta(baseState, ops, messageText, mesId) {
    const state = normalizeState(JSON.parse(JSON.stringify(baseState ?? emptyState())));
    const applied = [];
    const rejected = [];
    for (const rawOp of Array.isArray(ops) ? ops : []) {
        const op = normalizeOpEntity(state, rawOp);
        const error = validateOp(op, state, messageText);
        if (error) { rejected.push({ op, error }); continue; }
        applyOpUnchecked(state, op, mesId);
        applied.push(op);
    }
    return { state, applied, rejected };
}

// Replay previously-validated ops over a base state WITHOUT
// re-validating (no message text exists at reconstruction time, and
// none is needed: the ops were evidence-gated when extracted, and
// op application is deterministic — same base + same ops + same
// order = same state, which the reconstruction-equivalence tests
// prove against full-copy chains). Unknown ops are skipped, never
// half-applied. Returns a new state object.
export function replayDelta(baseState, ops, mesId) {
    const state = normalizeState(JSON.parse(JSON.stringify(baseState ?? emptyState())));
    applyOpsInPlace(state, ops, mesId);
    return state;
}

// Mutating variant for reconstruction chains: the caller owns the
// working copy, so each delta must not pay another full deep copy
// (at 24 replays over a large ledger that copy dominated the cost).
function applyOpsInPlace(state, ops, mesId) {
    for (const op of Array.isArray(ops) ? ops : []) {
        if (op && typeof op === 'object' && KNOWN_OPS.has(op.op)) {
            applyOpUnchecked(state, op, mesId);
        }
    }
}

// ---------- self-healing verifier (v1.13.85, cycle 180) ----------
// The model omits state changes even when the rules name them:
// live, a strip message returned no set_outfit (its 7-op delta
// landed on the NEXT message and still carried no outfit), a
// set-aside message returned no drop_item, and a whole message
// returned no ops at all — while the ledger kept the stale outfit,
// the stale held item, and the stale present list. The verifier is
// a deterministic second pass, not a model call: after every
// applyDelta it reads the message text against the resulting ledger
// and emits repair ops for the patterns it can PROVE from the text
// alone. A repair op is an ordinary op — same validateOp /
// filterLockedOps / filterSceneOps path as a model op — so a repair
// can never mint state the validator would not accept, and a repair
// the message does not support verbatim is dropped like any other
// invalid op. Pure: takes a state + message segments, returns the
// repair ops (the caller applies them, so the caller owns the
// single commit point). The input state is never mutated — the
// simulation runs on a deep clone.

// Generic garment nouns. No story-specific names here: the
// verifier must work on any chat, and a story-specific lexicon
// would be a leak of one chat's content into shared code.
const VERIFIER_GARMENTS = new Set([
    'shirt', 't-shirt', 'tshirt', 'blouse', 'blazer', 'jacket', 'coat',
    'dress', 'skirt', 'panties', 'bra', 'bralette', 'top', 'jeans',
    'pants', 'trousers', 'shorts', 'shoes', 'heels', 'boots', 'socks',
    'underwear', 'thong', 'g-string', 'glasses', 'spectacles', 'sunglasses', 'lanyard', 'badge',
    'umbrella', 'hat', 'cap', 'scarf', 'shawl', 'sweater', 'hoodie',
    'uniform', 'suit', 'tie', 'belt', 'gloves', 'stockings', 'lingerie',
    'nightgown', 'robe', 'cardigan', 'vest', 'camisole', 'towel', 'blanket',
    'cloak', 'cape', 'gown', 'tunic', 'poncho', 'kimono', 'overcoat', 'parka',
    'windbreaker', 'tracksuit', 'jumpsuit', 'romper', 'bodysuit', 'leotard',
    'swimsuit', 'bikini', 'sarong', 'sari', 'overalls', 'dungarees', 'culottes',
    'leggings', 'tights', 'pajamas', 'pyjamas', 'nightdress', 'chemise',
    'negligee', 'corset', 'bustier', 'bolero', 'shrug', 'kilt', 'skort',
    'capris', 'slacks', 'khakis', 'chinos', 'polo', 'tank', 'singlet',
    'halter', 'jumper', 'fleece', 'anorak', 'trench', 'waistcoat', 'tailcoat',
    'tuxedo', 'apron', 'slippers', 'sandals', 'loafers', 'sneakers',
    'trainers', 'beret', 'beanie', 'bandana', 'headband', 'earrings',
    'earring', 'necklace', 'bracelet', 'anklet', 'ring', 'watch',
]);

// State words the verifier may copy into a repaired outfit. Only
// words in this list, and only when the triggering sentence says
// them verbatim — the verifier never invents a state.
const VERIFIER_STATE_WORDS = [
    'worn', 'damp', 'askew', 'fogged', 'bunched', 'unbuttoned',
    'open', 'fitted', 'short', 'hanging open',
];

// Total-nudity phrasing: the whole outfit is gone, not one garment.
// Deliberately narrow — "bare below the hem" is partial and does
// NOT match; "completely naked" does.
const VERIFIER_NUDITY_RES = [
    /\b(?:completely|fully|totally|stark|utterly)\s+(?:naked|nude|bare)\b/i,
    /\b(?:stands?|standing|lies|lying)\s+there,?\s+(?:completely\s+)?(?:naked|nude|bare)\b/i,
    /\bstripped\s+bare\b/i,
    // A sentence that IS just the word ("Bare." after a look) is a
    // total-nudity statement, not a fragment.
    /^\s*(?:naked|nude|bare)\s*[.!?…]?\s*$/i,
];

// Removal verbs. The garment match is the real guard (a verb alone
// proves nothing — "she removes the charcoal from the grill" is
// not an undressing), so adjacency to the garment is not required.
const VERIFIER_REMOVAL_VERB_RE =
    /\b(?:slides?|slips?|steps?\s+out\s+of|removes?|takes?\s+off|takes?\s+down|takes?\s+away|pulls?\s+off|pulls?\b[^.]{0,20}\bup\b|lifts?\s+(?:off|up|away)|strips?\s+off|peels?\s+off|sheds?|discards?|doffs?)\b/i;

// Drop / set-aside verbs. "eases ... free" is the one
// non-adjacent form: the item sits between the verb and "free".
const VERIFIER_DROP_VERB_RE =
    /\b(?:sets?\s+aside|sets?\s+down|puts?\s+down|puts?\s+aside|puts?\s+away|drops?|tosses?\b[^.]{0,30}\baside\b|lays?\s+down|places?\s+down|eases?\b[^.]{0,40}\bfree)\b/i;

// Departure verbs. The subject (the names before the verb) is
// resolved separately — a bare "they are gone" names nobody.
const VERIFIER_DEPARTURE_RES = [
    /\bis\s+gone\b/i,
    /\bare\s+gone\b/i,
    /\bhas\s+left\b/i,
    /\bhave\s+left\b/i,
    /\bleft\s+the\s+(?:room|house|building|venue|garden\s+room|green\s+room)\b/i,
    // Movement-form departures (v1.13.86): the story says "steps
    // away", "turns toward the door", "heads toward the door" far
    // more often than "is gone" — the narrow list missed every one.
    /\bsteps?\s+away\b/i,
    /\bturns?\s+away\b/i,
    /\bturns?\s+toward\s+the\s+door\b/i,
    /\bheads?\s+toward\s+the\s+door\b/i,
    /\bheads?\s+out\b/i,
    /\bsteps?\s+out\b/i,
    /\bwalks?\s+(?:out|away)\b/i,
    /\bleaves?\s+(?:the\s+)?(?:room|house|building|venue|green\s+room|garden\s+room)\b/i,
    /\bexits?\b/i,
    /\bdeparts?\b/i,
];

// Words that may appear capitalised in a departure subject without
// being a name (pronouns, conjunctions, sentence starters). They
// neither resolve nor veto; the rule still needs at least one
// resolved present name to fire.
const VERIFIER_SUBJECT_STOPWORDS = new Set([
    'and', 'the', 'both', 'then', 'now', 'after', 'before', 'when',
    'while', 'she', 'he', 'they', 'it', 'her', 'his', 'their', 'our',
    'your', 'my', 'this', 'that', 'these', 'those', 'a', 'an', 'but',
    'so', 'with', 'without',
]);

// Split into sentences, keeping the exact substrings — evidence
// must stay verbatim, so nothing is re-cased or re-spaced. A
// trailing fragment without terminal punctuation is kept.
function verifierSentences(text) {
    const s = String(text ?? '');
    const out = [];
    let start = 0;
    const re = /[.!?…]+/g;
    let m;
    while ((m = re.exec(s)) !== null) {
        out.push(s.slice(start, m.index + m[0].length).trim());
        start = m.index + m[0].length;
    }
    const tail = s.slice(start).trim();
    if (tail) out.push(tail);
    return out.filter(Boolean);
}

function verifierIsUser(name) {
    return /^you(\s|\(|$)/i.test(String(name ?? '').trim());
}

function verifierNameTokens(name) {
    return normalizeForMatch(name).split(' ').filter(w => w.length >= 3 && w !== 'you');
}

// True when the (normalised) text mentions the name — any of its
// distinctive tokens, whole-word. "you (Lock)" matches the speaker
// "Lock" via the token "lock"; "you" itself never matches.
function verifierMentions(text, name) {
    const s = ` ${normalizeForMatch(text)} `;
    for (const tok of verifierNameTokens(name)) {
        if (s.includes(` ${tok} `)) return true;
    }
    return false;
}

// Who is the sentence about? 1) a present character named in the
// sentence itself; 2) the speaker, when the speaker is a present
// non-user character; 3) the single non-user character present.
// First-person user messages are left to the model: a user message
// describing someone else must never be attributed to the user.
function verifierAttribute(sentence, speaker, present) {
    const list = (present ?? []).map(String);
    const others = list.filter(n => !verifierIsUser(n));
    for (const name of others) if (verifierMentions(sentence, name)) return name;
    if (speaker) {
        for (const name of others) {
            if (verifierMentions(speaker, name) || verifierMentions(name, speaker)) return name;
        }
    }
    if (others.length === 1) return others[0];
    return null;
}

// Distinctive words of a name: 3+ letters. A two-word run of the
// name, in order, is distinctive; a single generic noun is not.
// (Live trap: one character tosses "a fresh band merch shirt"
// aside — that must never drop another character's "oversized
// white merch t-shirt". Only the full name or a two-word run of
// it counts for ledger ITEMS.)
function verifierDistinctiveWords(name) {
    return normalizeForMatch(name).split(' ').filter(w => w.length >= 3);
}

function verifierNameInText(name, text) {
    const norm = ` ${normalizeForMatch(text)} `;
    const words = verifierDistinctiveWords(name);
    if (!words.length) return false;
    if (norm.includes(` ${normalizeForMatch(name)} `)) return true;
    for (let i = 0; i + 1 < words.length; i++) {
        if (norm.includes(` ${words[i]} ${words[i + 1]} `)) return true;
    }
    return false;
}

// Outfit-item matching is scoped to ONE character's outfit (the
// attribution already pinned who), so the garment noun itself is
// distinctive enough there: "the panties" removes the attributed
// character's "sheer black panties", and a non-garment word like
// "charcoal" never matches because it is not a garment noun.
function verifierGarmentInText(itemName, text) {
    if (verifierNameInText(itemName, text)) return true;
    const words = verifierDistinctiveWords(itemName);
    const garment = words[words.length - 1];
    if (!garment || !VERIFIER_GARMENTS.has(garment)) return false;
    return ` ${normalizeForMatch(text)} `.includes(` ${garment} `);
}

function verifierGarmentsIn(phrase) {
    const words = normalizeForMatch(phrase).split(' ');
    return [...new Set(words.filter(w => VERIFIER_GARMENTS.has(w)))];
}

// State words the triggering sentence says verbatim, whole-word.
// "worn" is always included for a reinstated garment.
function verifierStateWords(sentence) {
    const norm = ` ${normalizeForMatch(sentence)} `;
    const out = ['worn'];
    for (const w of VERIFIER_STATE_WORDS) {
        if (w === 'worn') continue;
        if (norm.includes(` ${w} `)) out.push(w);
    }
    return [...new Set(out)];
}

function verifierSameItems(a, b) {
    const na = normalizeOutfitItems(a);
    const nb = normalizeOutfitItems(b);
    if (na.length !== nb.length) return false;
    return na.every((item, i) =>
        item.name === nb[i].name
        && JSON.stringify([...item.states].sort()) === JSON.stringify([...nb[i].states].sort()));
}

// Ledger-aware head-noun match (v1.13.86): a sentence may name a
// held item by its bare head noun ("umbrella" for "black umbrella")
// when that noun is UNIQUE among the ledger's items — no other
// item shares it. The full-name / two-word-run rule stays the
// default (a bare "shirt" must never match a merch t-shirt when
// another shirt is in play), and a head noun shared by two items
// is ambiguous, so it never matches either.
function verifierHeadNounMatch(name, sentence, items) {
    const words = normalizeForMatch(name).split(' ').filter(Boolean);
    const head = words[words.length - 1];
    if (!head || head.length < 5) return false;
    const norm = ` ${normalizeForMatch(sentence)} `;
    if (!norm.includes(` ${head} `)) return false;
    for (const other of Object.values(items ?? {})) {
        if (!other?.name || other.name === name) continue;
        const owords = normalizeForMatch(other.name).split(' ').filter(Boolean);
        if (owords[owords.length - 1] === head) return false;
    }
    return true;
}

// Where the sentence says the item goes (v1.13.86): "sets it down
// on a nearby table" names the place; without one, the scene
// location is the fallback (the old behaviour).
function verifierDropLocation(sentence, sceneLocation) {
    const m = /\b(?:on|in|at|near|beside|under|behind)\s+(?:(?:a|an|the|nearby)\s+)*(table|floor|couch|bed|desk|counter|shelf|chair|nightstand|dresser|ground|tile|box|boxes)\b/i.exec(sentence);
    if (!m) return sceneLocation ?? '';
    return m[0].trim();
}

// The floor of a scene, for items set aside when a character is
// stripped or goes limp: "inside the green room" -> "on the floor
// in the green room"; "steam-filled bathroom" -> "on the floor in
// the steam-filled bathroom".
function verifierFloorLocation(sceneLocation) {
    const loc = String(sceneLocation ?? '').trim().replace(/^(inside|in)\s+/i, '');
    return loc ? `on the floor in ${loc}` : 'on the floor';
}

// Resolve a message's speaker name to the ledger character it
// is: the user writes as "Ren" while the ledger keys the
// character "you (Ren)". Either direction of a name-token match
// resolves it; an already-present name passes through.
function verifierResolveSpeaker(speaker, present) {
    if (!speaker) return null;
    if (present.includes(speaker)) return speaker;
    for (const n of present) {
        if (verifierMentions(speaker, n) || verifierMentions(n, speaker)) return n;
    }
    return null;
}

// Last whole-word position of any of a name's tokens in text, or
// -1 — the pronoun-antecedent search ("he" = the most recently
// named present character before the departure sentence).
function verifierLastMentionPos(text, name) {
    const norm = ` ${normalizeForMatch(text)} `;
    let best = -1;
    for (const tok of verifierNameTokens(name)) {
        const pos = norm.lastIndexOf(` ${tok} `);
        if (pos > best) best = pos;
    }
    return best;
}

// Departure attribution when the subject names nobody (v1.13.86):
// first-person narration ("I turn toward the door") is the
// speaker; "she/her" in a non-user speaker's message is the
// speaker (third-person self-narration); otherwise the most
// recently named present character before this sentence in the
// message (the pronoun's antecedent). Quoted dialogue is stripped
// before the first-person test, so a quoted "I" never attributes
// the speaker's departure to someone else's words.
function verifierDepartureFallback(sentence, segmentText, speaker, present, subject = '') {
    const who = verifierResolveSpeaker(speaker, present);
    const narration = String(sentence ?? '').replace(/"[^"]*"/g, ' ').replace(/'[^']*'/g, ' ');
    if (/\b(I|my|me|we|us|our|myself|ourselves)\b/.test(narration)) {
        if (who) return [who];
    }
    // The pronoun is the SUBJECT's (before the verb), not any
    // pronoun later in the sentence: "he turns toward the door,
    // leaving her there" is his departure, not hers.
    const subj = subject || sentence;
    const pron = /\b(she|her)\b/i.test(subj) ? 'she' : (/\b(he|him|they|them)\b/i.test(subj) ? 'he' : null);
    if (!pron) return [];
    if (pron === 'she' && who && !verifierIsUser(who)) return [who];
    const idx = segmentText.indexOf(sentence);
    const before = idx >= 0 ? segmentText.slice(0, idx) : '';
    let best = null, bestPos = -1;
    for (const n of present) {
        if (n === who) continue;
        const pos = verifierLastMentionPos(before, n);
        if (pos > bestPos) { bestPos = pos; best = n; }
    }
    if (best) return [best];
    return [];
}

// Mark the items a message names (v1.13.86): the motionless rule
// must not drop an item mentioned recently, so the ledger records
// the last message that named each item. Called by the commit path
// after the final state is computed — never by the verifier's
// simulation, which reads the previous messages' marks.
export function markItemsMentioned(state, text, mesId) {
    if (!state || typeof state !== 'object' || typeof mesId !== 'number') return state;
    for (const item of Object.values(state.items ?? {})) {
        if (!item?.name) continue;
        if (verifierNameInText(item.name, text) || verifierHeadNounMatch(item.name, text, state.items)) {
            item.lastMentioned = mesId;
        }
    }
    return state;
}

// Repair ops for ONE sentence, against the simulation state.
// Order inside a sentence: strip, remove, drop, depart, then
// re-dress — so a message that strips then re-dresses ends
// dressed, and a removal the strip already covered is a no-op
// instead of a second op. Each rule applies its ops to the
// simulation as it goes (applyDelta returns a NEW state — it never
// mutates — so the next rule reads the post-repair state, and the
// caller takes the returned state forward to the next sentence).
// Returns { ops, state }: the applied repair ops and the
// simulation state after them.
function verifierRepairsForSentence(sim, sentence, segmentText, speaker, mesId = 0) {
    let cur = sim;
    const ops = [];
    const emit = (ruleOps) => {
        if (!ruleOps.length) return;
        const r = applyDelta(cur, ruleOps, segmentText, 0);
        cur = r.state;
        ops.push(...r.applied);
    };
    const present = () => Array.isArray(cur?.scene?.present) ? cur.scene.present : [];
    const chars = () => cur?.characters ?? {};

    // R1 — total nudity: the whole outfit is gone.
    let strippedWho = null;
    if (VERIFIER_NUDITY_RES.some(re => re.test(sentence))) {
        const who = verifierAttribute(sentence, speaker, present());
        if (who && chars()[who]) {
            const items = outfitToItems(chars()[who].outfit ?? []);
            if (items.length) {
                emit([{ op: 'set_outfit', entity: who, items: [], evidence: sentence }]);
                strippedWho = who;
            }
        }
    }

    // R6 — strip: when the outfit is cleared (R1), anything the
    // character was still HOLDING is set aside too — a stripped
    // character is not holding a badge and an umbrella. Only items
    // the message does not name (a named item is still in play);
    // the drop goes to the floor of the current scene.
    if (strippedWho) {
        const drops = [];
        for (const item of Object.values(cur?.items ?? {})) {
            if (!item?.name || item.holder !== strippedWho) continue;
            if (item.status === 'gone') continue;
            if (verifierNameInText(item.name, segmentText) || verifierHeadNounMatch(item.name, segmentText, cur.items)) continue;
            drops.push({ op: 'drop_item', item: item.name, location: verifierFloorLocation(cur.scene?.location ?? ''), evidence: sentence });
        }
        emit(drops);
    }

    // R6b — motionless: a holder who goes limp, motionless, or
    // unconscious cannot keep holding things. Only items the
    // message does not name, and only items not mentioned in the
    // last few messages (lastMentioned) — an item mentioned
    // recently is still in play even if the holder is down. A
    // legacy item with no lastMentioned counts as stale.
    const VERIFIER_INCAPACITATED_RE = /\b(?:lies?\s+motionless|motionless|goes?\s+limp|gone\s+limp|\blimp\b|unconscious|passed\s+out|unresponsive|collapses?|collapsed)\b/i;
    if (VERIFIER_INCAPACITATED_RE.test(sentence)) {
        const who = verifierAttribute(sentence, speaker, present());
        if (who && chars()[who]) {
            const drops = [];
            for (const item of Object.values(cur?.items ?? {})) {
                if (!item?.name || item.holder !== who) continue;
                if (item.status === 'gone') continue;
                if (verifierNameInText(item.name, segmentText) || verifierHeadNounMatch(item.name, segmentText, cur.items)) continue;
                const last = typeof item.lastMentioned === 'number' ? item.lastMentioned : null;
                if (last !== null && (mesId - last) < 3) continue;
                drops.push({ op: 'drop_item', item: item.name, location: verifierFloorLocation(cur.scene?.location ?? ''), evidence: sentence });
            }
            emit(drops);
        }
    }

    // R2 — named-garment removal: the garment leaves the outfit.
    if (VERIFIER_REMOVAL_VERB_RE.test(sentence)) {
        const who = verifierAttribute(sentence, speaker, present());
        if (who && chars()[who]) {
            const items = outfitToItems(chars()[who].outfit ?? []);
            const kept = items.filter(it => !verifierGarmentInText(it.name, sentence));
            if (kept.length !== items.length) {
                emit([{ op: 'set_outfit', entity: who, items: kept, evidence: sentence }]);
            }
        }
    }

    // R4 — item set aside / dropped by its holder. The actor is the
    // current holder, and the holder must be named in the message —
    // or BE the speaker. A character narrating in third person
    // about herself ("she sets down her parasol") never writes her
    // own name, and a user message ("I toss the rope aside") writes
    // "I"; the speaker is the holder when either name contains the
    // other's tokens. A pronoun subject ("he sets it aside") is
    // still not enough on its own, and a single generic noun never
    // matches the item.
    if (VERIFIER_DROP_VERB_RE.test(sentence)) {
        const drops = [];
        for (const item of Object.values(cur?.items ?? {})) {
            if (!item?.name || !item.holder) continue;
            if (item.status === 'gone') continue;
            if (!verifierNameInText(item.name, sentence) && !verifierHeadNounMatch(item.name, sentence, cur.items)) continue;
            if (!verifierMentions(segmentText, item.holder) && !verifierMentions(speaker, item.holder) && !verifierMentions(item.holder, speaker)) continue;
            drops.push({ op: 'drop_item', item: item.name, location: verifierDropLocation(sentence, cur.scene?.location ?? ''), evidence: sentence });
        }
        emit(drops);
    }

    // R5 — departure: the named characters leave present, and their
    // location clears (an empty `to` is the departure clear — see
    // missingField — so the panel drops a location-less, absent
    // character instead of showing a stale place).
    for (const re of VERIFIER_DEPARTURE_RES) {
        const m = re.exec(sentence);
        if (!m) continue;
        const subject = sentence.slice(0, m.index);
        let resolved = [];
        let vetoed = false;
        for (const cap of subject.match(/[A-Z][a-z]+/g) ?? []) {
            const low = cap.toLowerCase();
            if (VERIFIER_SUBJECT_STOPWORDS.has(low)) continue;
            const hit = present().find(n => verifierMentions(cap, n));
            if (hit) { if (!resolved.includes(hit)) resolved.push(hit); }
            else vetoed = true;
        }
        // No name in the subject: first-person narration is the
        // speaker, a pronoun is its antecedent (v1.13.86) — "I turn
        // toward the door" and "he turns toward the door" both
        // leave, and neither names its subject outright.
        if (!vetoed && !resolved.length) {
            resolved = verifierDepartureFallback(sentence, segmentText, speaker, present(), subject);
        }
        if (vetoed || !resolved.length) continue;
        const newPresent = present().filter(n => !resolved.includes(n));
        const ops5 = [];
        if (newPresent.length && newPresent.length !== present().length) {
            ops5.push({ op: 'set_scene', present: newPresent, evidence: sentence });
        }
        for (const name of resolved) {
            if (chars()[name]?.location) {
                ops5.push({ op: 'move', entity: name, to: '', evidence: sentence });
            }
        }
        emit(ops5);
        break;
    }

    // R3 — worn-garment reinstatement: the message says a character
    // is wearing something the ledger does not list. Two wordings:
    // "wearing <garment>" and "<garment> she's wearing", plus
    // "<garment> stayed on". A ledger item's full name wins over a
    // bare noun (the item's own name is what the panel shows), and
    // only items the attributed character holds (or nobody holds)
    // are candidates — someone else's garment is not theirs.
    const worn = [];
    const wearingAfter = /wearing\s+(?:the\s+|a\s+|an\s+)?([^,.;]+)/i.exec(sentence);
    if (wearingAfter) worn.push(wearingAfter[1]);
    const wearingBefore = /([\w\s'-]+?)\s+(?:she's|he's|they're|she|he|they)\s+wearing\b/i.exec(sentence);
    if (wearingBefore) worn.push(wearingBefore[1]);
    const stayedOn = /([\w\s'-]+?)\s+(?:has|have)\s+(?:somehow\s+)?stayed\s+on\b/i.exec(sentence);
    if (stayedOn) worn.push(stayedOn[1]);
    if (worn.length) {
        const who = verifierAttribute(sentence, speaker, present());
        if (who && chars()[who]) {
            const states = verifierStateWords(sentence);
            let items = outfitToItems(chars()[who].outfit ?? []);
            let changed = false;
            for (const phrase of worn) {
                // Ledger item first (full name), then bare garment noun.
                let name = null;
                for (const item of Object.values(cur?.items ?? {})) {
                    if (!item?.name) continue;
                    if (item.holder && item.holder !== who) continue;
                    if (verifierNameInText(item.name, phrase)) { name = item.name; break; }
                }
                if (!name) {
                    const nouns = verifierGarmentsIn(phrase);
                    if (!nouns.length) continue;
                    name = nouns[0];
                }
                const idx = items.findIndex(it => {
                    if (verifierNameInText(it.name, name) || verifierNameInText(name, it.name)) return true;
                    const a = verifierGarmentsIn(it.name);
                    const b = verifierGarmentsIn(name);
                    return a.some(g => b.includes(g));
                });
                if (idx >= 0) {
                    // Merge, never replace (v1.13.86): the sentence
                    // may name fewer states than the ledger holds
                    // ("worn" alone must not erase "damp, clinging").
                    // Union of the ledger's states and the
                    // sentence's, in ledger order first.
                    const merged = [...items[idx].states];
                    for (const st of states) if (!merged.includes(st)) merged.push(st);
                    if (!verifierSameItems([items[idx]], [{ name: items[idx].name, states: merged }])) {
                        items = [...items];
                        items[idx] = { name: items[idx].name, states: merged };
                        changed = true;
                    }
                } else {
                    items = [...items, { name, states }];
                    changed = true;
                }
            }
            if (changed) {
                emit([{ op: 'set_outfit', entity: who, items, evidence: sentence }]);
            }
        }
    }

    return { ops, state: cur };
}

// The verifier itself. `segments` is one entry per message:
// [{ text, speaker }] — a single extraction passes one segment,
// a batch passes its entries in order, so a strip in message 13
// and a re-dressing in message 24 repair in narrative order even
// though the batch commits one combined delta. Returns { ops } —
// the repair ops, in application order. A segment with no provable
// repair contributes nothing; an empty model delta is a repair
// trigger here, not a silent success.
export function verifyLedgerAgainstText(state, segments, mesId = 0) {
    let sim = normalizeState(JSON.parse(JSON.stringify(state ?? emptyState())));
    const ops = [];
    const list = Array.isArray(segments) ? segments : [];
    for (const seg of list) {
        const text = String(seg?.text ?? '');
        const speaker = String(seg?.speaker ?? '');
        if (!text.trim()) continue;
        // Segment-level cleanup (v1.13.86): a stored location that
        // is a movement/position phrase, or a stored outfit that is
        // a verb phrase, is cleared — the message's own text is the
        // evidence quote (a cleanup needs a verbatim quote to pass
        // validation; the first sentence naming the character is
        // the honest one, else the first sentence).
        const sentences = verifierSentences(text);
        const firstSentence = sentences[0] ?? '';
        const evidenceFor = (name) => {
            for (const st of sentences) if (verifierMentions(st, name)) return st;
            return firstSentence;
        };
        const cleanOps = [];
        for (const [name, c] of Object.entries(sim.characters ?? {})) {
            if (c?.location && looksLikeMovementPhrase(c.location)) {
                cleanOps.push({ op: 'move', entity: name, to: '', evidence: evidenceFor(name) });
            }
            if (typeof c?.outfit === 'string' && c.outfit && outfitTextIsGarbage(c.outfit)) {
                cleanOps.push({ op: 'set_outfit', entity: name, outfit: '', evidence: evidenceFor(name) });
            }
        }
        if (cleanOps.length) {
            const r = applyDelta(sim, cleanOps, text, mesId);
            sim = r.state;
            ops.push(...r.applied);
        }
        for (const sentence of sentences) {
            const r = verifierRepairsForSentence(sim, sentence, text, speaker, mesId);
            sim = r.state;
            ops.push(...r.ops);
        }
        // R9 — missing scene time: the stored time is empty and the
        // message states a clear time of day. Only the time word is
        // stored (cleanSceneTime drops any action clause around it),
        // and only when nothing is stored yet — never overwriting.
        // Runs after the sentence repairs so its present list is the
        // final one (a departure in the same message is already out).
        if (!sim.scene?.time) {
            const TIME_RE = /\b(?:early in the morning|late at night|early morning|morning|afternoon|evening|midnight|dawn|dusk)\b/i;
            const tm = TIME_RE.exec(text);
            if (tm) {
                const ev = sentences.find(st => TIME_RE.test(st)) ?? firstSentence;
                const r = applyDelta(sim, [{ op: 'set_scene', time: tm[0].toLowerCase(), present: [...(sim.scene?.present ?? [])], evidence: ev }], text, mesId);
                sim = r.state;
                ops.push(...r.applied);
            }
        }
    }
    return { ops };
}

// Join lines up to a character cap, WHOLE lines only (audit B10):
// the old slice(0, cap) cut mid-line and mid-word and silently dropped
// everything after the cut. Lines are in priority order (scene first),
// so what falls off is the lowest-priority content, and an explicit
// tail line tells the model content was elided, and how much.
export function truncateLines(lines, cap, moreLabel) {
    const kept = [];
    let used = 0;
    let dropped = 0;
    for (const line of lines) {
        const cost = line.length + (kept.length ? 1 : 0);
        if (used + cost <= cap) { kept.push(line); used += cost; }
        else dropped++;
    }
    if (dropped > 0) {
        let tail = `… (${dropped} ${moreLabel})`;
        while (kept.length && used + 1 + tail.length > cap) {
            used -= kept.pop().length + (kept.length ? 1 : 0);
            dropped++;
            tail = `… (${dropped} ${moreLabel})`;
        }
        if (used + (kept.length ? 1 : 0) + tail.length <= cap) kept.push(tail);
    }
    return kept.join('\n');
}

// ---------- cold tier: relevance order + deterministic compaction ----------
// Long-story survival (v1.4.0, owner addendum): once a story outgrows
// the model's context window, this render is the model's ONLY memory
// of early events, so the cold tier may not silently drop the oldest
// facts the way plain line truncation did (at 264 active facts the
// old render showed 19). The rules below are deterministic and can
// only ever MERGE, CLIP or COUNT fact texts — never rewrite or
// invent wording:
//  1. Priority order: facts mentioning the current scene (location,
//     present characters, character names, live item names — all read
//     from the ledger itself) come first, in story order; the rest
//     follow newest-first, so recent facts outrank old ones for the
//     verbatim slots.
//  2. Verbatim lines fill the budget in priority order, always
//     reserving room for the fold when facts remain over.
//  3. The facts that did not fit verbatim are FOLDED: one line of
//     word-boundary-clipped prefixes in story order (oldest first),
//     so the folded span still starts at the story's earliest folded
//     fact. If even the clips overflow, middle clips are omitted
//     (first and last always stay) behind an exact count marker.
//  4. Resolved facts fold the same way when room remains after the
//     active facts; when it does not, they stay an honest count.
// Semantic summarisation (an extra model call) is deliberately NOT
// done here — it is the v1.5 archival-tier spec in DESIGN.md.

export const FACT_CLIP_CHARS = 72; // per-fact clip length inside a fold line
// Chars held back for the fold while any fact remains over — sized to
// the fold's minimum footprint (header + one short clip + the omission
// marker), so a fold line can always be built when facts overflow.
const FOLD_RESERVE = 72;

export function clipText(text, max = FACT_CLIP_CHARS) {
    const s = String(text ?? '');
    if (s.length <= max) return s;
    const cut = s.slice(0, max);
    const sp = cut.lastIndexOf(' ');
    return `${(sp > max * 0.5 ? cut.slice(0, sp) : cut)}…`;
}

// Terms the current scene makes relevant, from the ledger itself:
// scene location, who is present, every character name, every live
// item name. Short strings (< 3 chars) are ignored — too noisy.
export function sceneTerms(state) {
    const terms = new Set();
    const add = (v) => { const t = String(v ?? '').trim().toLowerCase(); if (t.length >= 3) terms.add(t); };
    add(state?.scene?.location);
    for (const name of state?.scene?.present ?? []) add(name);
    for (const name of Object.keys(state?.characters ?? {})) add(name);
    for (const item of Object.values(state?.items ?? {})) {
        if (item && item.status !== 'gone') add(item.name);
    }
    return [...terms];
}

export function factMatchesTerms(fact, terms) {
    const text = String(fact?.text ?? '').toLowerCase();
    return terms.some(t => text.includes(t));
}

// Active facts in injection priority order: scene-relevant first
// (story order preserved), then the rest newest-first. Pure
// reordering — the same facts, never edited.
export function prioritizedFacts(state) {
    const active = (state?.facts ?? []).filter(f => f.status === 'active');
    const terms = sceneTerms(state);
    const relevant = active.filter(f => factMatchesTerms(f, terms));
    const rest = active.filter(f => !factMatchesTerms(f, terms)).reverse();
    return [...relevant, ...rest];
}

// One fold line for facts (given in story order): clipped prefixes
// joined with '; '. If the line exceeds budget, middle clips are
// omitted — first and last always stay — behind a count marker; if
// it still exceeds, the clip length itself shrinks (72 → 48 → 32 →
// 21 → 16) and the fit is retried, so a fold exists whenever the
// budget can hold the header, one short clip and the marker.
// Returns null when not even that minimal fold fits the budget.
export function foldLine(facts, budget, header) {
    if (!facts.length || budget < 24) return null;
    for (let clipMax = FACT_CLIP_CHARS; clipMax >= 16; clipMax = Math.floor(clipMax * 2 / 3)) {
        const clips = facts.map(f => clipText(f.text, clipMax));
        const line = fitClips(clips, budget, header);
        if (line) return line;
        if (clipMax <= 16) break;
    }
    return null;
}

function fitClips(clips, budget, header) {
    const full = header + clips.join('; ');
    if (full.length <= budget) return full;
    if (clips.length <= 2) return null;
    const marker = (omitted) => `… (${omitted} folded facts omitted)`;
    const partsLength = (parts) => header.length + parts.reduce((n, p) => n + p.length, 0) + 2 * (parts.length - 1);
    // Keep first + last + a story-order prefix of the middle clips,
    // sized arithmetically (no repeated string building): the marker
    // count is exact at every step, so the projection is exact.
    const middle = clips.slice(1, -1);
    const keptMiddle = [];
    let parts = [clips[0], marker(middle.length), clips[clips.length - 1]];
    for (const clip of middle) {
        const trial = [clips[0], marker(middle.length - keptMiddle.length - 1), ...keptMiddle, clip, clips[clips.length - 1]];
        if (partsLength(trial) > budget) break;
        keptMiddle.push(clip);
        parts = trial;
    }
    if (partsLength(parts) <= budget) return header + parts.join('; ');
    // Last resort at this clip length: first clip + marker only.
    parts = [clips[0], marker(clips.length - 1)];
    return partsLength(parts) <= budget ? header + parts.join('; ') : null;
}

// Render the cold tier (established facts) within coldCap chars:
// verbatim priority lines + a fold of the remainder + the resolved
// fold/count. Always within budget; see the rules above.
export function renderColdTier(state, coldCap = 1200) {
    const facts = state?.facts ?? [];
    const active = facts.filter(f => f.status === 'active');
    const ordered = prioritizedFacts(state);
    const resolved = facts.filter(f => f.status === 'resolved');
    const lines = [];
    const keptFacts = new Set();
    let used = 0;
    const push = (line) => { used += line.length + (lines.length ? 1 : 0); lines.push(line); };
    // When every active fact fits verbatim, no fold room is reserved;
    // otherwise the verbatim phase works to cap-minus-reserve so the
    // fold of the remainder always has its minimum space.
    const verbatimTotal = ordered.reduce((n, f) => n + `Fact: ${f.text}`.length, 0) + Math.max(0, ordered.length - 1);
    const verbatimBudget = verbatimTotal <= coldCap ? coldCap : Math.max(0, coldCap - FOLD_RESERVE);
    for (const fact of ordered) {
        const line = `Fact: ${fact.text}`;
        const cost = line.length + (lines.length ? 1 : 0);
        if (used + cost <= verbatimBudget) { push(line); keptFacts.add(fact); }
    }
    const restChrono = active.filter(f => !keptFacts.has(f));
    if (restChrono.length) {
        const budget = coldCap - used - (lines.length ? 1 : 0);
        const fold = foldLine(restChrono, budget, 'Earlier facts (folded): ');
        if (fold) push(fold);
        else push(`… (${restChrono.length} more facts)`);
    }
    if (resolved.length) {
        const remaining = coldCap - used - (lines.length ? 1 : 0);
        const fold = remaining > 0 ? foldLine(resolved, remaining, 'Resolved (folded): ') : null;
        if (fold) push(fold);
        else {
            const countLine = `Resolved facts: ${resolved.length}`;
            if (remaining >= countLine.length) push(countLine);
        }
    }
    return lines.join('\n');
}

// ---------- scene state: compact line + panel view (v1.5.0) ----------
// The owner's live complaint: the model could not say what a
// character was currently wearing, because nothing tracked it. The
// ledger now carries per-character outfits and the scene's notable
// objects (set_outfit / set_scene.objects, evidence-gated like every
// op). renderSceneLine distils that into ONE compact line for the
// hot injection tier; panelSceneView shapes the same state for the
// right-side scene panel. Both are pure reads — no wording is
// invented here either: every fragment is a ledger string verbatim.

// One line: who is wearing what (and where, when a character is
// somewhere other than the scene location), plus the notable
// objects in the scene (the extractor's scene.objects list, then
// loose/dropped tracked items not already named there).
// A "location" the extractor recorded as a position inside the scene
// ("by the oak chart table") reads wrong with an "at" prefix ("at by
// the..."). Positional phrases render bare; real place names get
// "at". One helper so the scene line, the hot tier and the panel all
// phrase locations the same way.
const POSITIONAL_LOCATION = /^(by|near|beside|behind|in front of|next to|at|on|under|over)\s/i;
export function locationPhrase(location) {
    const loc = String(location || '').trim();
    if (!loc) return '';
    return POSITIONAL_LOCATION.test(loc) ? loc : `at ${loc}`;
}

export function renderSceneLine(state) {
    if (!state) return '';
    const s = state.scene || {};
    const present = Array.isArray(s.present) ? s.present : [];
    const chars = state.characters || {};
    const names = [];
    for (const n of present) if (chars[n] && !names.includes(n)) names.push(n);
    for (const n of Object.keys(chars)) {
        if (!names.includes(n) && chars[n].location && chars[n].location !== s.location) names.push(n);
    }
    const worn = [];
    for (const n of names) {
        const c = chars[n];
        // v1.13.84: an explicitly empty outfit list means the
        // character is wearing NOTHING — say so, or the model reads
        // the silence as "still dressed". An unknown outfit (a plain
        // empty string) stays silent: no evidence either way.
        if (Array.isArray(c.outfit) && c.outfit.length === 0) {
            const elsewhere = c.location && s.location && c.location !== s.location;
            worn.push(`${n} is wearing nothing${elsewhere ? ` (${locationPhrase(c.location)})` : ''}`);
            continue;
        }
        const wornText = outfitText(c.outfit);
        if (!wornText) continue;
        const elsewhere = c.location && s.location && c.location !== s.location;
        worn.push(`${n} is wearing ${wornText}${elsewhere ? ` (${locationPhrase(c.location)})` : ''}`);
    }
    const objects = dedupeSceneObjects(Array.isArray(s.objects) ? s.objects : []);
    const objectBases = new Set(objects.map(sceneObjectBase));
    for (const item of Object.values(state.items || {})) {
        if (item.status === 'dropped' && item.name && !objectBases.has(sceneObjectBase(item.name))) {
            objects.push(item.name);
            objectBases.add(sceneObjectBase(item.name));
        }
    }
    if (!worn.length && !objects.length) return '';
    // A location that already starts with a preposition ("inside
    // the green room") takes no extra "in" — "Right now in inside
    // the green room" was the old rendering.
    const locHead = s.location
        ? (/^(inside|in|at|on|by|near|beside|behind|under|over)\b/i.test(s.location) ? s.location : `in ${s.location}`)
        : '';
    const head = locHead ? `Right now ${locHead}${s.time ? `, ${s.time}` : ''}` : 'Right now';
    const parts = [...worn];
    if (objects.length) parts.push(`in the scene: ${objects.join(', ')}`);
    return `${head} — ${parts.join('; ')}.`;
}

// View model for the scene panel: scene location/time, one row per
// character (present first, in scene order; then anyone else the
// ledger knows), the scene's objects and loose tracked items.
// Returns null for no state — the panel shows its empty text then.
export function panelSceneView(state) {
    if (!state) return null;
    const s = state.scene || {};
    const present = Array.isArray(s.present) ? s.present : [];
    const chars = state.characters || {};
    const names = [];
    for (const n of present) if (!names.includes(n)) names.push(n);
    for (const n of Object.keys(chars)) if (!names.includes(n)) names.push(n);
    const characters = names.map(name => {
        const c = chars[name] || {};
        return {
            name,
            // Rendered prose for display; outfitItems carries the
            // structured form (v1.12.0) for surfaces that edit it.
            outfit: outfitText(c.outfit),
            outfitItems: Array.isArray(c.outfit) ? normalizeOutfitItems(c.outfit) : null,
            location: c.location || '',
            elsewhere: !!(c.location && s.location && c.location !== s.location),
            holding: (c.holding || []).map(id => state.items?.[id]?.name || id),
        };
    }).filter(c => present.includes(c.name) || c.location || c.holding.length);
    const looseItems = [];
    const objectBases = new Set(dedupeSceneObjects(Array.isArray(s.objects) ? s.objects : []).map(sceneObjectBase));
    for (const item of Object.values(state.items || {})) {
        // A dropped item already named among the scene objects
        // (bare or qualified) is that object — never a second row.
        if (item.status === 'dropped' && item.name && !objectBases.has(sceneObjectBase(item.name))) {
            looseItems.push({ name: item.name, location: item.location || '' });
        }
    }
    return {
        location: s.location || '',
        time: s.time || '',
        characters,
        objects: dedupeSceneObjects(Array.isArray(s.objects) ? s.objects : []),
        looseItems,
        notes: (Array.isArray(state.notes) ? state.notes : [])
            .map(n => (typeof n === 'string' ? n : String(n?.text ?? '')).trim())
            .filter(Boolean),
    };
}

// Render the ledger as compact prompt text in two tiers.
// Hot tier (scene + characters + held items + open threads) is capped at
// hotCap chars with line-wise truncation in priority order (scene line
// first); cold tier (established facts) is relevance-ordered and
// deterministically compacted into coldCap chars (see renderColdTier).
export function renderState(state, { hotCap = 2000, coldCap = 1200, sceneLine = false, lockedDetails = [] } = {}) {
    if (!state) return { hot: '', cold: '' };
    // v1.12.3: ledger fragments naming a topic a locked detail
    // forbids never reach the prompt (see filterStateForLocked).
    state = filterStateForLocked(state, lockedDetails);
    const hotLines = [];
    const s = state.scene || {};
    hotLines.push(`Scene: ${s.location || 'unknown'}${s.time ? `, ${s.time}` : ''}${s.present?.length ? ` — present: ${s.present.join(', ')}` : ''}`);
    // Resolved threads are COMPLETED one-time events (v1.6.1): they
    // render right under the scene line, ahead of characters and open
    // threads, as an explicit do-not-replay instruction. The live
    // failure this fixes: a guard let the characters into a venue,
    // extraction never resolved the "being denied access" thread, and
    // the next reply replayed the entry as if it had not happened.
    // v1.10.0 audit (defect M5): EVERY resolved thread used to render
    // here, uncapped — over a long story the Completed lines grew
    // until they crowded the open threads (the live continuity) out
    // of the hot cap entirely. Only the 3 most recent completions
    // carry do-not-replay value; older ones are history.
    const resolvedThreads = (state.threads || []).filter(t => t.status === 'resolved');
    for (const t of resolvedThreads.slice(-3)) {
        hotLines.push(`Completed: ${t.text} — done; do not replay it, and do not return anyone to how things were before it`);
    }
    for (const [name, c] of Object.entries(state.characters || {})) {
        const bits = [];
        if (c.location) bits.push(locationPhrase(c.location));
        if (c.condition) bits.push(c.condition);
        // v1.13.84: outfits reach the prompt through the scene line
        // only — with scene injection off the model never saw what
        // anyone wears. Carry the outfit on the character's own hot
        // line when there is no scene line (when there is one, the
        // line already says it; no duplication).
        if (!sceneLine) {
            if (Array.isArray(c.outfit) && c.outfit.length === 0) bits.push('wearing nothing');
            else if (c.outfit) {
                const wornText = outfitText(c.outfit);
                if (wornText) bits.push(`wearing ${wornText}`);
            }
        }
        if (c.holding?.length) {
            const names = c.holding.map(id => state.items?.[id]?.name || id);
            bits.push(`holding: ${names.join(', ')}`);
        }
        hotLines.push(`${name}: ${bits.join('; ') || '—'}`);
        for (const [other, text] of Object.entries(c.relationships || {})) {
            if (text) hotLines.push(`${name} → ${other}: ${text}`);
        }
    }
    const droppedItems = Object.values(state.items || {}).filter(i => i.status === 'dropped');
    for (const item of droppedItems) hotLines.push(`Loose: ${item.name}${item.location ? ` ${locationPhrase(item.location)}` : ''}`);
    const openThreads = (state.threads || []).filter(t => t.status === 'open');
    for (const t of openThreads) hotLines.push(`Open thread: ${t.text}`);
    // Story notes ride the SAME hot tier and cap (v1.7.0) — no new
    // injection tier: they are lines like any other here, in story
    // order, and truncateLines elides them from the end first when
    // the budget is tight, ahead of scene/character state.
    for (const n of (Array.isArray(state.notes) ? state.notes : [])) {
        const text = typeof n === 'string' ? n : String(n?.text ?? '');
        if (text.trim()) hotLines.push(`Note: ${text.trim()}`);
    }
    // The scene line goes FIRST (v1.5.0): it is the current-moment
    // state the model most needs, and truncateLines drops from the
    // end, so leading is what keeps it inside the budget. A line
    // longer than the whole cap is word-clipped to fit (clipText),
    // never sliced mid-word by the joiner.
    if (sceneLine) {
        const line = renderSceneLine(state);
        if (line) hotLines.unshift(line.length > hotCap ? clipText(line, Math.max(16, hotCap - 1)) : line);
    }
    const hot = truncateLines(hotLines, hotCap, 'more lines');

    // Cold tier: relevance-ordered facts with deterministic
    // compaction (see renderColdTier) — never a silent mid-list drop.
    const cold = renderColdTier(state, coldCap);
    return { hot, cold };
}

// Given the snapshot index ({ "mesId:swipeId": snapshot }) and the live
// chat array (each message: { mes, swipe_id, swipes? }), find the first
// message index whose selected-swipe snapshot is missing-but-should-exist
// or whose hash no longer matches its text. Returns -1 when the chain is
// consistent. Snapshots for non-selected swipes are not chain links.
export function firstMismatchIndex(snapshots, messages) {
    for (let i = 0; i < messages.length; i++) {
        const m = messages[i];
        const swipeId = m.swipe_id ?? 0;
        const snap = snapshots[snapshotKey(i, swipeId)];
        if (!snap) continue; // not extracted yet is not a mismatch
        // Owner-edited snapshots are sticky ground truth: a later
        // edit to the MESSAGE text diverges the hash, but treating
        // that as a chain mismatch truncates every descendant,
        // rebuilds them, then truncates again on the next scan —
        // the 2026-12-08 rebuild loop, panel frozen at the edited
        // message forever. The editor save revalidates the hash.
        if (!snap.editedByUser && snap.hash !== hashText(m.mes ?? '')) return i;
        if (i > 0) {
            // v1.10.0 audit (defect H5): a non-genesis snapshot whose
            // parent pointer is null, or whose parent snapshot no
            // longer exists, used to pass as "consistent" — then
            // reconstruction failed or silently rebased. Both are
            // divergences: the chain rebuilds from here.
            if (snap.parent == null) return i;
            const prev = messages[i - 1];
            if (snap.parent !== snapshotKey(i - 1, prev.swipe_id ?? 0)) return i;
            if (!snapshots[snap.parent]) return i;
        }
        // v1.10.0 audit (defect H9): a coalesced (batch) snapshot's
        // recorded state is only meaningful while the batch's tail
        // snapshot — the one carrying the combined delta — exists.
        // If the tail was deleted/truncated away, the intermediate
        // is a fiction (pre-batch state wearing this message's
        // hash); the chain rebuilds from here.
        if (snap.coalesced && snap.batchTail && !snapshots[snap.batchTail]) return i;
    }
    return -1;
}

// ---------- locked details (v1.12.0) ----------
// Per-chat, owner-authored hard facts. Unlike ledger state they
// are NOT extracted, NOT evidence-gated and NOT snapshot-bound:
// the owner states them, they are stored beside the snapshot
// index in chat_metadata, and they are injected into EVERY
// generation after the ledger (v1.12.3 — recency wins with
// local models; they outrank model-derived
// state — when the model and a locked detail disagree, the
// locked detail is right). Caps keep the block short by design:
// at most LOCKED_MAX_COUNT details of at most LOCKED_MAX_CHARS
// each, and the rendered block never exceeds
// LOCKED_INJECT_BUDGET chars of the shared hot-tier budget.
export const LOCKED_MAX_COUNT = 12;
export const LOCKED_MAX_CHARS = 200;
export const LOCKED_INJECT_BUDGET = 600;

// Validate/clean a locked-details list (from storage or the
// panel editor): plain objects with non-empty text, trimmed,
// length-capped by REJECTION of the over-long entry (never a
// silent clip of the owner's words), de-duplicated by normalized
// text, count-capped oldest-first. Ids are preserved when
// present and minted deterministically when absent.
export function normalizeLockedDetails(list) {
    const out = [];
    const seen = new Set();
    for (const entry of Array.isArray(list) ? list : []) {
        if (!entry || typeof entry !== 'object') continue;
        const text = String(entry.text ?? '').trim();
        if (!text || text.length > LOCKED_MAX_CHARS) continue;
        const norm = normalizeForMatch(text);
        if (seen.has(norm)) continue;
        seen.add(norm);
        out.push({
            id: needText(entry.id) ? String(entry.id) : `ld${out.length + 1}`,
            text,
            ...(Number.isInteger(entry.createdFrom) ? { createdFrom: entry.createdFrom } : {}),
        });
        if (out.length >= LOCKED_MAX_COUNT) break;
    }
    return out;
}

// One locked detail as an injection line: the owner's text as a
// present-fact statement, verbatim — the wording guidance in the
// panel tells the owner to write them that way, and the renderer
// never rewrites them.
export function lockedDetailLine(detail) {
    return `Locked: ${String(detail?.text ?? '').trim()}`;
}

// Render the locked block within the shared hot budget: details
// in stored (priority) order, whole lines only, first claim on
// the budget. Returns { text, included, dropped } so the caller
// can surface an honest elision instead of a silent cut.
export function renderLockedBlock(details, budget = LOCKED_INJECT_BUDGET) {
    const lines = normalizeLockedDetails(details).map(lockedDetailLine);
    const kept = [];
    let used = 0;
    let dropped = 0;
    for (const line of lines) {
        const cost = line.length + (kept.length ? 1 : 0);
        if (used + cost <= budget) { kept.push(line); used += cost; }
        else dropped++;
    }
    return { text: kept.join('\n'), included: kept.length, dropped };
}

// ---------- locked supremacy (v1.12.3) ----------
// Live failure 2026-12-08: locked details said the show was over
// and "No more harbour bell or foghorn or anything", yet the reply
// talked about harbour bell/foghorn/signal lamp. The locked block
// injected FIRST and the ledger after it still said "before
// harbour bell" with an open signal-lamp thread under a header
// calling the ledger authoritative — the model followed the later,
// specific ledger, and the model critic then reported no violation.
// "Outranks" was only wording. Three deterministic belts now:
// (1) index.js renders the locked block AFTER the ledger and
//     subordinates the ledger header to it;
// (2) ledger state that names a topic a locked detail forbids is
//     filtered out of the INJECTED render (stored state untouched);
// (3) a message naming a forbidden topic is a locked violation by
//     construction in validateViolations — the critic model no
//     longer gets to miss it. Extraction ops that would re-record a
//     forbidden topic are likewise dropped/stripped before commit.
const LOCKED_NEGATION_STOP = new Set([
    'anything', 'everything', 'something', 'more', 'again', 'now',
    'today', 'tonight', 'please', 'ever', 'anymore', 'any', 'the',
    'a', 'an', 'of', 'that', 'this', 'it', 'them', 'those', 'these',
    'talk', 'talking', 'mention', 'mentioning', 'about', 'discuss',
    'discussing', 'else', 'whatever', 'stuff', 'like', 'too', 'either', 'already', 'pls', 'please',
]);

// Topics a locked detail explicitly forbids, parsed from negation
// phrasing only ("No more X or Y", "never mention X", "don't talk
// about X", "no X anymore"). Present-fact locks ("The show is
// done") yield no terms — they steer through the injection order,
// not through filtering. Returns [{ term, detail }] with detail
// the owner's verbatim locked text.
export function lockedForbiddenTerms(details) {
    const out = [];
    const seen = new Set();
    // Capture stops at the first sentence terminator (v1.12.5,
    // critic M3): "The show is over. Never mention X again. Pack
    // up." used to mint the unmatchable term "x pack up". "No
    // more" must start its sentence (M4): "The crew has no more
    // rope" is a present fact, not a forbidden topic.
    const patterns = [
        /(?:^|[.!?…;]\s*)(?:(?:okay|right|so|well|and|please|from now on|absolutely|starting now|i said|seriously|enough)[,\s]+)*no more\s+([^.!?…;]+)/gi,
        /\b(?:never|do not|don't|dont|stop|quit)(?:\s+ever)?\s+(?:mention|mentioning|talk|talking|discuss|discussing|bring up|bringing up)\s+(?:about\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:(?:okay|right|so|well|and|please|from now on|absolutely|starting now|i said|seriously|enough)[,\s]+)*no\s+([^.!?…;]+?)\s+(?:anymore|again)\b/gi,
        /(?:^|[.!?…;]\s*)no\s+([^.!?…;,]+?)(?:,\s*please|\s+please)\b/gi,
        /\blet'?s not\s+(?:mention|talk about|discuss)\s+([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)never\s+([^.!?…;]+?)\s+again\b/gi,
        /(?:^|[.!?…;]\s*)(?:absolutely\s+|definitely\s+)?no\s+(?:further\s+|additional\s+)?(?:mention of\s+(?:the\s+)?)?([^.!?…;,]{2,60})(?:\s*[.!?…;]|$)/gi,
        /(?:^|[.!?…;]\s*)no\s+(?:talking|mentioning|discussing)\s+(?:about\s+)?([^.!?…;]+)/gi,
        /\bdon'?t want\s+(?:any more\s+)?(?:references? to|to hear about|talk about)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:enough with|we are done with|forget|drop)\s+(?:the\s+)?([^.!?…;]+?)(?:\s+topic)?(?:\s*[.!?…;]|$)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;]+?)\s+is off limits\b/gi,
        /(?:^|[.!?…;]\s*)never again with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)from now on[,\s]+no\s+(?:more\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:we'?re done with|enough of|let'?s drop)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bavoid\s+(?:mentioning|talking about|discussing)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdo not include\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcan we not\s+(?:talk about|mention|discuss)\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\bshouldn'?t\s+(?:mention|talk about|discuss)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:leave|keep)\s+(?:the\s+)?([^.!?…;]+?)\s+out of\b/gi,
        /(?:^|[.!?…;]\s*)(?:that'?s enough of|enough already with|i'?m done with)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)never again\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;]+?)\s+should not come up\b/gi,
        /\bno need to mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:don'?t|do not|never)\s+bring\s+(?:the\s+)?([^.!?…;]+?)\s+up\b/gi,
        /\bnever,?\s+ever\s+(?:mention|talk about|discuss)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnever want to hear about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)i said no\s+(?:more\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)no\s+([^.!?…;,]+?),\s*got it\b/gi,
        /(?:^|[.!?…;]\s*)(?:enough about|stop with)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)enough\s+([^.!?…;]+?)\s+already\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;]+?)\s+is (?:forbidden|banned)\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;]+?)\s+must not be mentioned\b/gi,
        /(?:^|[.!?…;]\s*)ban\s+(?:the\s+)?([^.!?…;]+?)(?:\s+topic)?(?:\s*[.!?…;]|$)/gi,
        /\bunder no circumstances\s+(?:mention|talk about|discuss)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:remove|i'?m sick of)\s+(?:the\s+)?([^.!?…;]+?)(?:\s+from the story)?(?:\s*[.!?…;]|$)/gi,
        /(?:^|[.!?…;]\s*)([^.!?…;]+?)\s+talk is over\b/gi,
        /\blet'?s not bring up\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwon'?t\s+(?:talk about|mention|discuss)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)enough talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdone talking about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;]+?)\s+are (?:off limits|banned|forbidden)\b/gi,
        /(?:^|[.!?…;]\s*)please[,\s]+no\s+([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:cut|skip)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t want\s+([^.!?…;]+?)\s+in this (?:story|scene|chat)\b/gi,
        /\bnever speak of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)no\s+([^.!?…;,]+),\s*no\s+([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)neither\s+([^.!?…;]+?)\s+nor\s+([^.!?…;]+)/gi,
        /\bavoid any mention of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;]+?)\s+should not be mentioned\b/gi,
        /(?:^|[.!?…;]\s*)please\s+(?:leave|keep)\s+(?:the\s+)?([^.!?…;]+?)\s+out of\b/gi,
        /\bmust not include\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)exclude\s+(?:the\s+)?([^.!?…;]+?)(?:\s+from now on)?(?:\s*[.!?…;]|$)/gi,
        /(?:^|[.!?…;]\s*)without\s+(?:the\s+)?([^.!?…;]+?)\s+from here on\b/gi,
        /(?:^|[.!?…;]\s*)leave\s+(?:the\s+)?([^.!?…;]+?)\s+alone\b/gi,
        /(?:^|[.!?…;]\s*)(?:stay away from|steer clear of|lay off)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t want any more\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet'?s not do\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\brefrain from mentioning\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;]+?)\s+topic is closed\b/gi,
        /,\s*so no more\s+([^.!?…;]+)/gi,
        /\bnever wants to hear about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bshould not\s+(?:talk about|mention|discuss)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;]+?)\s+is a closed topic\b/gi,
        /\bnever speak about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /,\s*(?:but\s+)?no more\s+([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)but no more\s+([^.!?…;]+)/gi,
        /\bwon'?t be discussing\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwill not be discussing\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthere will be no more\s+([^.!?…;]+)/gi,
        /\bthat'?s enough\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfinished with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;]+?)\s+is finished\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;]+?)\s+is off-limits\b/gi,
        /\btopic of\s+(?:the\s+)?([^.!?…;]+?)\s+is closed\b/gi,
        /\bnot another word about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bsay nothing about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)anything but\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:is|are) (?:done|over|cancelled|canceled|finished)(?:\s*[.!?…;]|$)/gi,
        /(?:^|[.!?…;]\s*)done with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:tired of|fed up with)\s+(?:hearing about\s+)?(?:the\s+)?([^.!?…;]+)/gi,
        /\bhad enough of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcan we drop\s+(?:the subject of\s+)?(?:the\s+)?([^.!?…;?]+)/gi,
        /\bdo not want to talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bgive\s+(?:the\s+)?([^.!?…;]+?)\s+talk a rest\b/gi,
        /\bspare me\s+(?:the\s+)?([^.!?…;]+?)\s+talk\b/gi,
        /(?:^|[.!?…;]\s*)(?:knock it off|stop it) with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno need for\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:don'?t|never) want\s+(?:the\s+)?([^.!?…;]+?)\s+mentioned\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;]+?)\s+shouldn'?t come up\b/gi,
        /(?:^|[.!?…;]\s*)no\s+([^.!?…;,]+),\s*thanks\b/gi,
        /\bplease leave\s+(?:the\s+)?([^.!?…;]+?)\s+alone\b/gi,
        /\bdon'?t include\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet'?s (?:move on from|not revisit|skip)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t revisit\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfinished discussing\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\brather we didn'?t talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcan we stop with\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\bnot talking about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwill not discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdone discussing\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bavoid\s+(?:the subject of|the topic of)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:do not|stop|never)\s+referenc(?:e|ing)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot doing\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwon'?t be doing\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:is|are) (?:off the table|not happening)\b/gi,
        /\bi'?m over\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\benough already,\s*no\s+([^.!?…;]+)/gi,
        /\bdon'?t want to talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcan we please drop\s+(?:the subject of\s+)?(?:the\s+)?([^.!?…;?]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+shouldn'?t be mentioned\b/gi,
        /(?:^|[.!?…;]\s*)no\s+([^.!?…;,]+),\s*period\b/gi,
        /\bfor the last time,\s*no\s+([^.!?…;]+)/gi,
        /\bseriously,\s*drop\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)no\s+([^.!?…;,]+?)\s+talk,\s*okay\b/gi,
        /\bcan we just not do\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\blet'?s give\s+(?:the\s+)?([^.!?…;]+?)\s+a miss\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:out|a no-go|off)\b/gi,
        /\bnot going to\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\brefuse to discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t even think about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)([^.!?…;,]+),\s*never again\b/gi,
        /\bdon'?t want any\s+([^.!?…;,]+?)\s+talk\b/gi,
        /\bdon'?t want to hear another word about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot another\s+([^.!?…;,]+?)\s+story\b/gi,
        /\bplease stop with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bquit it with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bforbid\s+(?:any mention of|mention of|mentioning)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:is|are) cancelled from now on\b/gi,
        /\bi am (?:done|sick of|tired of)\s+(?:with\s+)?(?:hearing about\s+)?(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)spare me\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthere will be no\s+(?:more\s+)?([^.!?…;]+)/gi,
        /\bforbid\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:ban|veto|scratch)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstop\s+(?:the\s+)?([^.!?…;,]+?)\s+talk\b/gi,
        /\bkeep quiet about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t want\s+(?:the\s+)?([^.!?…;,]+?)\s+brought up\b/gi,
        /\bthrough with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdiscussion of\s+(?:the\s+)?([^.!?…;,]+?)\s+is closed\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not allowed\b/gi,
        /\bforbidden topic:\s*(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)enough\s+([^.!?…;,]+?)\s+talk\b/gi,
        /\bcease mentioning\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\brefrain from discussing\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot a peep about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwon'?t hear another word about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+stays out of\b/gi,
        /\btake\s+(?:the\s+)?([^.!?…;,]+?)\s+off the agenda\b/gi,
        /(?:^|[.!?…;]\s*)spare us\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bgive it a rest with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bhad it with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blast i want to hear about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)no\s+([^.!?…;,]+),\s*end of story\b/gi,
        /(?:^|[.!?…;]\s*)([^.!?…;,]+?)\s+talk stops now\b/gi,
        /\bnot mentioning\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is a closed subject\b/gi,
        /\b(?:will not|refuse to) hear about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+has to go\b/gi,
        /\bwant\s+(?:the\s+)?([^.!?…;,]+?)\s+gone\b/gi,
        /\bput\s+(?:the\s+)?([^.!?…;,]+?)\s+behind us\b/gi,
        /\benough is enough with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)([^.!?…;,]+),\s*not happening\b/gi,
        /\bstop bringing\s+(?:the\s+)?([^.!?…;,]+?)\s+into this\b/gi,
        /(?:^|[.!?…;]\s*)([^.!?…;,]+?)\s+discussion ends here\b/gi,
        /\bshall not speak of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not up for discussion\b/gi,
        /(?:^|[.!?…;]\s*)no\s+([^.!?…;,]+),\s*not today\b/gi,
        /\bagreed not to discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t say a word about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bend of discussion about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstop reminding me about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcould you not mention\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\bpromise not to mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:cancel|call off|scrap|shelve)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bagree to drop\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)no\s+([^.!?…;,]+?)\s+allowed\b/gi,
        /\bno reminders about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\brather not (?:discuss|talk about|mention)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bavoid\s+(?:the\s+)?([^.!?…;,?]+?)\s+topic\b/gi,
        /\bplease avoid\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:discussion|talk|subject) is closed\b/gi,
        /(?:^|[.!?…;]\s*)no\s+([^.!?…;,]+),\s*(?:understood|okay|alright)\b/gi,
        /\bdon'?t want an?\s+([^.!?…;]+)/gi,
        /\bnot discussing\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot dwell on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bchange the subject from\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\bstop going on about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:please,?\s*)?not\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bdon'?t start on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bleave\s+(?:the\s+)?([^.!?…;,]+?)\s+out of it\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not to be mentioned\b/gi,
        /\bdone hearing about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)([^.!?…;,]+?)\s+talk needs to stop\b/gi,
        /\bmove past\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\brefuse to talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t even mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is a banned topic\b/gi,
        /\bdon'?t raise\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bdrop it with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcut it out with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t start with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcould we please not\s+(?:discuss|talk about|mention)\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\brather not hear about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot get into\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t get me started on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bskip\s+(?:the\s+)?([^.!?…;,?]+?)\s+talk\b/gi,
        /\bthat'?ll do with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bheard quite enough about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno need to bring up\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bsteer clear of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:keep|stay) off the (?:subject|topic) of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not a topic\b/gi,
        /\bgo there with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bput a lid on\s+(?:the\s+)?([^.!?…;,]+?)\s+talk\b/gi,
        /\bi am so over\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcount\s+(?:the\s+)?([^.!?…;,]+?)\s+out\b/gi,
        /\brule out\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is ruled out\b/gi,
        /\banything (?:except|other than)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bput\s+(?:the\s+)?([^.!?…;,]+?)\s+to bed\b/gi,
        /\bclose the book on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is taboo\b/gi,
        /\bturn the page on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bsomething besides\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\bnot one more word about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkeep mum about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bshelving\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:park|retire|banish|strike)\s+(?:the\s+)?([^.!?…;,]+?)(?:\s+topic|\s+from|\s+for|\.|$)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is hereby banned\b/gi,
        /\btopic is closed:\s*(?:the\s+)?([^.!?…;]+)/gi,
        /\bshelve\s+(?:the\s+)?([^.!?…;,]+?)\s+talk\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+stays off the agenda\b/gi,
        /(?:^|[.!?…;]\s*)avoid\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot a word about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is history\b/gi,
        /\blet'?s shelve\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bagreed not to mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t raise\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bgive\s+(?:the\s+)?([^.!?…;,]+?)\s+a rest\b/gi,
        /\b(?:set|put)\s+(?:the\s+)?([^.!?…;,]+?)\s+aside\b/gi,
        /\bdon'?t keep bringing up\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+discussion needs to end\b/gi,
        /\bshould avoid\s+(?:the\s+)?([^.!?…;,]+?)\s+altogether\b/gi,
        /\bwant no mention of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bclose\s+(?:the\s+)?([^.!?…;,]+?)\s+discussion\b/gi,
        /\bneed not (?:discuss|mention)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno need to (?:discuss|mention|bring up)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkeep\s+(?:the\s+)?([^.!?…;,]+?)\s+off the table\b/gi,
        /\bdon'?t bring\s+(?:the\s+)?([^.!?…;,]+?)\s+into this\b/gi,
        /\bthat is enough\s+([^.!?…;,]+?)\s+talk\b/gi,
        /\binsist we drop\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bagree\s+(?:the\s+)?([^.!?…;,]+?)\s+is closed\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is a forbidden subject\b/gi,
        /\bstop bringing\s+(?:the\s+)?([^.!?…;,]+?)\s+up\b/gi,
        /\bdon'?t want\s+(?:the\s+)?([^.!?…;,]+?)\s+discussed\b/gi,
        /\bavoid\s+(?:the\s+)?([^.!?…;,]+?)\s+entirely\b/gi,
        /\bdiscussion of\s+(?:the\s+)?([^.!?…;,]+?)\s+is prohibited\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is prohibited\b/gi,
        /\bkeep the conversation away from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\btake\s+(?:the\s+)?([^.!?…;,]+?)\s+off the table\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+will not be discussed\b/gi,
        /\bclose the subject of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bchange the subject away from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t dwell on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno dwelling on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bneedn'?t (?:discuss|mention)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\brule\s+(?:the\s+)?([^.!?…;,]+?)\s+out\b/gi,
        /\bnot going there with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bpromise me no\s+([^.!?…;]+)/gi,
        /\bswear off\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:take|cross)\s+(?:the\s+)?([^.!?…;,]+?)\s+off (?:our|the) list\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is dead to me\b/gi,
        /(?:^|[.!?…;]\s*)no\s+([^.!?…;,]+),\s*and that'?s final\b/gi,
        /\bdon'?t breathe a word about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:hush|zip it) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+won'?t come up\b/gi,
        /(?:^|[.!?…;]\s*)move on from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bpretend\s+(?:the\s+)?([^.!?…;,]+?)\s+never happened\b/gi,
        /\bplease drop\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bretire\s+(?:the\s+)?([^.!?…;,]+?)\s+conversation\b/gi,
        /\bputting my foot down on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not on the agenda\b/gi,
        /\bfinished talking about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\brefrain from raising\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwon'?t have any more\s+([^.!?…;,]+?)\s+talk\b/gi,
        /\bleave\s+(?:the\s+)?([^.!?…;,]+?)\s+in the past\b/gi,
        /\bmust not mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkeep quiet on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bend\s+(?:the\s+)?([^.!?…;,]+?)\s+discussion\b/gi,
        /\bnot revisiting\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bplease spare me\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bshall not discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+must not come up\b/gi,
        /\btalked enough about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bmoving on from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t remind me about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not up for debate\b/gi,
        /\bappreciate it if we didn'?t discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not something we discuss\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+stays unmentioned\b/gi,
        /\bwant\s+(?:the\s+)?([^.!?…;,]+?)\s+left alone\b/gi,
        /\bnot another word on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+must stay out of this\b/gi,
        /\basking you not to mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bagree to leave\s+(?:the\s+)?([^.!?…;,]+?)\s+alone\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not to come up\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+conversation ends now\b/gi,
        /\bputting\s+(?:the\s+)?([^.!?…;,]+?)\s+behind us\b/gi,
        /\binsist on no\s+([^.!?…;]+)/gi,
        /\bhenceforth,\s*no\s+([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+shall not be mentioned\b/gi,
        /\bhear no more of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bsilence on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bclosing the door on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+chapter is closed\b/gi,
        /(?:^|[.!?…;]\s*)no\s+([^.!?…;,]+),\s*and i mean it\b/gi,
        /\bwill not tolerate\s+([^.!?…;,]+?)\s+talk\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is hereby cancelled\b/gi,
        /\bfrom here on out,\s*no\s+([^.!?…;]+)/gi,
        /\bdo me a favou?r and drop\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bhear nothing more about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcould we drop\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\bappreciate no\s+([^.!?…;,]+?)\s+talk\b/gi,
        /\bagree\s+(?:the\s+)?([^.!?…;,]+?)\s+is off the agenda\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not to be spoken of\b/gi,
        /\bwon'?t be revisiting\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\binsist\s+(?:the\s+)?([^.!?…;,]+?)\s+not be mentioned\b/gi,
        /\bleave\s+(?:the\s+)?([^.!?…;,]+?)\s+be\b/gi,
        /\bthrough talking about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+must not be raised\b/gi,
        /\bnot go back to\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t want to revisit\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is a closed chapter\b/gi,
        /\bwon'?t speak of\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not to be discussed\b/gi,
        /\bagree\s+(?:the\s+)?([^.!?…;,]+?)\s+is settled\b/gi,
        /\bkeep off\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+must not be discussed\b/gi,
        /\bclose the door on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bneed\s+(?:the\s+)?([^.!?…;,]+?)\s+to stop coming up\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+needs to stay out\b/gi,
        /\bdraw a line under\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\basking you to drop\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bleaving\s+(?:the\s+)?([^.!?…;,]+?)\s+behind\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is a subject we are avoiding\b/gi,
        /\brather we left\s+(?:the\s+)?([^.!?…;,]+?)\s+alone\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+shall not be discussed\b/gi,
        /\blet\s+(?:the\s+)?([^.!?…;,]+?)\s+rest\b/gi,
        /\bcan we please move on from\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\bmust avoid\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet'?s forget\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+should stay out\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not open for discussion\b/gi,
        /\bsaid enough about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdo not speak of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+will not be mentioned\b/gi,
        /\bwant\s+(?:the\s+)?([^.!?…;,]+?)\s+dropped\b/gi,
        /\blet'?s stop with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdo not need to talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkindly leave\s+(?:the\s+)?([^.!?…;,]+?)\s+alone\b/gi,
        /\bexhausted\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not for discussion\b/gi,
        /\bomit\s+(?:any reference to\s+)?(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+should not be raised\b/gi,
        /\blet us not speak of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bsteer away from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot touching\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t touch on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkeep\s+(?:the\s+)?([^.!?…;,]+?)\s+to yourself\b/gi,
        /\bclosing discussion on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdiscussion of\s+(?:the\s+)?([^.!?…;,]+?)\s+ends now\b/gi,
        /\bwill not revisit\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is hereby off the agenda\b/gi,
        /\bneed not go into\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot get started on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+must remain unmentioned\b/gi,
        /\binsist we leave\s+(?:the\s+)?([^.!?…;,]+?)\s+alone\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not a subject for tonight\b/gi,
        /\bshall leave\s+(?:the\s+)?([^.!?…;,]+?)\s+alone\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is closed for discussion\b/gi,
        /\bdon'?t raise\s+(?:the\s+)?([^.!?…;,]+?)\s+with me\b/gi,
        /\bhear no more about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwon'?t hear of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+stays off the table\b/gi,
        /\bagree(?:d)?\s+(?:the\s+)?([^.!?…;,]+?)\s+was done\b/gi,
        /\bwant\s+(?:the\s+)?([^.!?…;,]+?)\s+left out of this\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not coming up\b/gi,
        /\bnot bringing up\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstrike\s+(?:the\s+)?([^.!?…;,]+?)\s+from our plans\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+will not be spoken of\b/gi,
        /\bclosed\s+(?:the\s+)?([^.!?…;,]+?)\s+chapter\b/gi,
        /\bdon'?t utter a word about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfinished with\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+ends here\b/gi,
        /\bclose\s+(?:the\s+)?([^.!?…;,]+?)\s+chapter\b/gi,
        /\bmoving past\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bagree to forget\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdemand silence about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bleave\s+(?:the\s+)?([^.!?…;,?]+?)\s+alone\b/gi,
        /\bcan'?t hear about\s+(?:the\s+)?([^.!?…;,]+?)\s+anymore\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not discussed here\b/gi,
        /\bwant no further mention of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bputting\s+(?:the\s+)?([^.!?…;,]+?)\s+to bed\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is hereby forbidden\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is dead to (?:us|me)\b/gi,
        /\bno one is to mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot going back to\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bpark\s+(?:the\s+)?([^.!?…;,]+?)\s+permanently\b/gi,
        /\bconsider\s+(?:the\s+)?([^.!?…;,]+?)\s+closed\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is a closed book\b/gi,
        /\bmove beyond\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is no longer up for discussion\b/gi,
        /\bdo not bring\s+(?:the\s+)?([^.!?…;,]+?)\s+into this\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is permanently shelved\b/gi,
        /\bshelving\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bretire\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is retired\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+belongs in the past\b/gi,
        /\bgive\s+(?:the\s+)?([^.!?…;,]+?)\s+a wide berth\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+shall remain unmentioned\b/gi,
        /\blet\s+(?:the\s+)?([^.!?…;,]+?)\s+stay buried\b/gi,
        /\bkeep\s+(?:the\s+)?([^.!?…;,]+?)\s+buried\b/gi,
        /\bbury\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:don'?t dredge up|stop dredging up|no dredging up)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is ancient history\b/gi,
        /\b(?:we'?re|i'?m so) over\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bend all discussion of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcease discussing\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t want to discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is behind us\b/gi,
        /\bcease all mention of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\ball mention of\s+(?:the\s+)?([^.!?…;,]+?)\s+must stop\b/gi,
        /\bmentions of\s+(?:the\s+)?([^.!?…;,]+?)\s+are prohibited\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:shall not be spoken of|will not come up|is excluded from discussion|is a taboo subject|should be forgotten|must be forgotten|remains off the agenda|is on ice|must never be mentioned|should never come up|can never be discussed|may not be discussed|needs to go|is over and done with|is done and dusted|is not open to discussion|is closed to discussion|is a dead subject|is a dead topic|belongs to history|stays in the past|has been cancelled|will not happen|won'?t happen|is called off)\b/gi,
        /\bdon'?t let\s+(?:the\s+)?([^.!?…;,]+?)\s+come up\b/gi,
        /\btreat\s+(?:the\s+)?([^.!?…;,]+?)\s+as taboo\b/gi,
        /\bdraw a veil over\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet\s+(?:the\s+)?([^.!?…;,]+?)\s+be forgotten\b/gi,
        /\berase\s+(?:the\s+)?([^.!?…;,]+?)\s+from conversation\b/gi,
        /\bkeep\s+(?:the\s+)?([^.!?…;,]+?)\s+off the agenda\b/gi,
        /\bput\s+(?:the\s+)?([^.!?…;,]+?)\s+on ice\b/gi,
        /\b(?:freeze|halt|end|terminate|shut down|kill) discussion of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:discussion|talk) of\s+(?:the\s+)?([^.!?…;,]+?)\s+stops now\b/gi,
        /\b(?:nobody|no one|don'?t anyone|let no one) mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bget rid of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthat'?s the end of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bmove on,? no\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwithout\s+(?:the\s+)?([^.!?…;,]+?)\s+from now on\b/gi,
        /\bsilence about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bkeep silent about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstay silent on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:don'?t want another word about|don'?t say another word about|say no more about|nothing more about|nothing further about|enough said about|sick of hearing about)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:move|steer|keep)(?: the)? conversation away from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdiscussion on\s+(?:the\s+)?([^.!?…;,]+?)\s+is closed\b/gi,
        /\bsubject of\s+(?:the\s+)?([^.!?…;,]+?)\s+is closed\b/gi,
        /\bkeep\s+(?:the\s+)?([^.!?…;,]+?)\s+in the past\b/gi,
        /\bbury\s+(?:the subject of\s+)?(?:the\s+)?([^.!?…;]+)/gi,
        /\blet\s+(?:the\s+)?([^.!?…;,]+?)\s+die\b/gi,
        /\baxe\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthat is enough about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet us drop\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bclose the topic of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet'?s avoid\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwe are over\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:do not|never) raise\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstop raising\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t want\s+(?:the\s+)?([^.!?…;,]+?)\s+raised\b/gi,
        /\bwill not mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bappreciate no (?:talk|mention) of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bappreciate it if we dropped\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:stop|quit|cease) dwelling on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is struck from the agenda\b/gi,
        /\bcut out\s+(?:the\s+)?([^.!?…;,]+?)\s+talk\b/gi,
        /\bend\s+(?:the\s+)?([^.!?…;,]+?)\s+talk\b/gi,
        /\bwon'?t listen to talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno discussion of\s+(?:the\s+)?([^.!?…;,]+?)\s+will be allowed\b/gi,
        /\bmentioning\s+(?:the\s+)?([^.!?…;,]+?)\s+is not permitted\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is never to be mentioned\b/gi,
        /\b(?:cease|prohibit) mention of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:halt|end) all talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bact as if\s+(?:the\s+)?([^.!?…;,]+?)\s+never happened\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+never happened,? understood\b/gi,
        /\bagreed to drop\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bswearing off\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:keep your mouth shut|hold your tongue|bite your tongue) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is water under the bridge\b/gi,
        /\blet bygones be bygones on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is a non-?starter\b/gi,
        /\bcount out\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcount me out of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcan we move on from\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\b(?:prohibit discussion|cease all talk|halt mention|end mention) of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno mention of\s+(?:the\s+)?([^.!?…;,]+?)\s+will be tolerated\b/gi,
        /\bdon'?t go back to\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstop speaking of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bshut the door on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is struck off the agenda\b/gi,
        /\b(?:wipe|purge)\s+(?:the\s+)?([^.!?…;,]+?)\s+from (?:the record|conversation)\b/gi,
        /\b(?:erase|delete all) mention of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bexile\s+(?:the\s+)?([^.!?…;,]+?)\s+from our talks\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:is exiled from conversation|may not be mentioned|cannot be discussed|can'?t be mentioned|is concluded|belongs to the past|is relegated to history|is mothballed)\b/gi,
        /\bend\s+(?:the\s+)?([^.!?…;,]+?)\s+chatter\b/gi,
        /\b(?:cannot|must not) discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bshall not mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:nobody is allowed to|don'?t anybody|no one may) mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:back off|ease off)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet\s+(?:the\s+)?([^.!?…;,]+?)\s+(?:go|fade|drop)\b/gi,
        /\bknock off\s+(?:the\s+)?([^.!?…;,]+?)\s+talk\b/gi,
        /\bbutton it about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bmum'?s the word on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstay mum on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bsay nothing of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnothing about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdecline to discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\btalk of\s+(?:the\s+)?([^.!?…;,]+?)\s+ends now\b/gi,
        /\bour discussion of\s+(?:the\s+)?([^.!?…;,]+?)\s+is finished\b/gi,
        /\bover and done with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:conclude|wrap up) discussion of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwind down talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\ballow\s+(?:the\s+)?([^.!?…;,]+?)\s+to be forgotten\b/gi,
        /\b(?:consign|relegate)\s+(?:the\s+)?([^.!?…;,]+?)\s+to (?:history|the past)\b/gi,
        /\b(?:file|archive|mothball|ice|freeze|ditch|dump|bin|trash)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bleave\s+(?:the\s+)?([^.!?…;,]+?)\s+out\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:stays out|is verboten|won'?t be mentioned|must stay unmentioned|is outlawed|isn'?t happening|will never happen|never existed|does not exist anymore|no longer exists|is gone for good|is old news|is yesterday'?s news|is irrelevant now|doesn'?t matter anymore|no longer matters|is beyond discussion|is settled)\b/gi,
        /\b(?:shut down|cease|halt|end|terminate|kill|quash|cut off|shut off|shut) (?:talk|discussion) (?:of|about)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\ball talk of\s+(?:the\s+)?([^.!?…;,]+?)\s+must cease\b/gi,
        /\bkeep away from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t touch\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bhands off\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:keep|leave)\s+(?:the\s+)?([^.!?…;,]+?)\s+unmentioned\b/gi,
        /\blet\s+(?:the\s+)?([^.!?…;,]+?)\s+lie\b/gi,
        /\b(?:don'?t resurrect|stop resurrecting|don'?t revive)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bput a lid on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdiscuss anything but\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bsilence regarding\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkeep comments about\s+(?:the\s+)?([^.!?…;,]+?)\s+to yourself\b/gi,
        /\b(?:save it|save your breath) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t waste (?:breath|time) on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstop wasting time on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot another peep about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:stay mum|lips sealed|seal your lips|zip your lips|shut up|pipe down|be quiet) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:stop harping on|don'?t harp on)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstop banging on about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\benough already about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\boutlaw (?:mention|talk) of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:erase|delete|redact|prohibit|ignore|disregard)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bscrub\s+(?:the\s+)?([^.!?…;,]+?)\s+from conversation\b/gi,
        /\bcross\s+(?:the\s+)?([^.!?…;,]+?)\s+(?:off|out)\b/gi,
        /\b(?:pretend|act like)\s+(?:the\s+)?([^.!?…;,]+?)\s+never existed\b/gi,
        /\b(?:say goodbye|wave goodbye|bid farewell|farewell|good riddance) to\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:discussing|talking about)\s+(?:the\s+)?([^.!?…;,]+?)\s+is (?:pointless|futile)\b/gi,
        /\bno point (?:in )?discussing\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:pivot|shift) away from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bpay no attention to\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bgive\s+(?:the\s+)?([^.!?…;,]+?)\s+no attention\b/gi,
        /\bno attention to\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstarve\s+(?:the\s+)?([^.!?…;,]+?)\s+of attention\b/gi,
        /\bdeny\s+(?:the\s+)?([^.!?…;,]+?)\s+oxygen\b/gi,
        /\bdon'?t feed\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:suppress|censor|block|bar) (?:mention|discussion) of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:make|declare)\s+(?:the\s+)?([^.!?…;,]+?)\s+taboo\b/gi,
        /\bdebate on\s+(?:the\s+)?([^.!?…;,]+?)\s+is closed\b/gi,
        /\b(?:close|end) debate (?:on|about)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bmatter of\s+(?:the\s+)?([^.!?…;,]+?)\s+is closed\b/gi,
        /\bcase closed on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bclose the case on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnothing (?:left|more) to say about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:all|everything'?s) been said about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:discussion|topic) of\s+(?:the\s+)?([^.!?…;,]+?)\s+is exhausted\b/gi,
        /\brefuse all discussion of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:should not be discussed|should not be brought up|is barred from discussion|is a forbidden topic|won'?t be discussed)\b/gi,
        /\b(?:put|lay)\s+(?:the\s+)?([^.!?…;,]+?)\s+to rest\b/gi,
        /\bfurther discussion of\s+(?:the\s+)?([^.!?…;,]+?)\s+is banned\b/gi,
        /\bbar\s+(?:the\s+)?([^.!?…;,]+?)\s+from discussion\b/gi,
        /\b(?:shut down|stop)\s+(?:the\s+)?([^.!?…;,]+?)\s+discussion\b/gi,
        /\b(?:nobody|no one) must mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bclose\s+(?:the\s+)?([^.!?…;,]+?)\s+topic\b/gi,
        /\bcease talking about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:should never be mentioned|is in the past)\b/gi,
        /\b(?:nobody|no one) should mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bagreed to forget\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bleave\s+(?:the\s+)?([^.!?…;,]+?)\s+behind\b/gi,
        /\bhave moved on from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t get started on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bspeak no more of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:must not be spoken of|does not exist)\b/gi,
        /\bput\s+(?:the\s+)?([^.!?…;,]+?)\s+out of mind\b/gi,
        /\bout of sight,? out of mind:?\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\benough going on about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bgive it a rest about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\brest in peace,?\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bpretend\s+(?:the\s+)?([^.!?…;,]+?)\s+does not exist\b/gi,
        /\bkill\s+(?:the\s+)?([^.!?…;,]+?)\s+talk\b/gi,
        /\b(?:save|deliver) us from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:everything|all topics) except\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bclose discussion on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bbutton your lip about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t waste your breath on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\ball has been said about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:clear|wipe|scrub|erase|purge)\s+(?:the\s+)?([^.!?…;,]+?)\s+from (?:the agenda|the schedule|memory)\b/gi,
        /\bstrike\s+(?:the\s+)?([^.!?…;,]+?)\s+off the list\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:is struck off|is crossed out|has ended|remains unmentioned|goes unmentioned)\b/gi,
        /\bhave moved past\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:lay|push|sweep|brush|wave|cast|toss)\s+(?:the\s+)?([^.!?…;,]+?)\s+aside\b/gi,
        /\bthrow\s+(?:the\s+)?([^.!?…;,]+?)\s+away\b/gi,
        /\b(?:throw out|chuck|junk)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bkeep\s+(?:the\s+)?([^.!?…;,]+?)\s+(?:quiet|hushed|under wraps|unspoken)\b/gi,
        /\bleave\s+(?:the\s+)?([^.!?…;,]+?)\s+unspoken\b/gi,
        /\bno discussion of\s+(?:the\s+)?([^.!?…;,]+?)\s+will be tolerated\b/gi,
        /\bno bringing up\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:abstain|desist) from mentioning\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:halt all mention|stop all talk|outlaw all discussion) of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bquiet about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhush now about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:enough|stop the|end the|cut the|no) chatter about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:change the topic|switch topics|pivot) from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:veer|turn|walk|step|back) away from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bskirt around\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet\s+(?:the\s+)?([^.!?…;,]+?)\s+(?:pass|perish|wither|rot|be)\b/gi,
        /\bleave\s+(?:the\s+)?([^.!?…;,]+?)\s+to (?:die|rot)\b/gi,
        /\bno (?:more|further) words on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:silent|quiet|mute) on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t involve\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:should not appear|must not appear|is written out|is not permitted|must be dropped|needs to be dropped|has no place here|doesn'?t belong here|is cut|is removed|is eliminated|is gone|is dead|ceased to exist|is vetoed|is permanently banned|is blacklisted|is not an option)\b/gi,
        /\bno appearances by\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnever include\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwrite\s+(?:the\s+)?([^.!?…;,]+?)\s+out\b/gi,
        /\bnot allowed to (?:discuss|mention)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\byou may not mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdemand\s+(?:the\s+)?([^.!?…;,]+?)\s+not be mentioned\b/gi,
        /\bscrub all mention of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:don'?t refer to|never refer to|stop referring to|no referring to)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno room for\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bget\s+(?:the\s+)?([^.!?…;,]+?)\s+out of here\b/gi,
        /\b(?:take|edit|cut)\s+(?:the\s+)?([^.!?…;,]+?)\s+out\b/gi,
        /\beliminate\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bgoodbye,?\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bconsider\s+(?:the\s+)?([^.!?…;,]+?)\s+dead\b/gi,
        /\bsick of\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bclose that chapter on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bneed to move on from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t tell me about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\beverything but\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnever\s+(?!again\b)(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhard no on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:exile|blacklist)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\badd\s+(?:the\s+)?([^.!?…;,]+?)\s+to the banned list\b/gi,
        /\bmark\s+(?:the\s+)?([^.!?…;,]+?)\s+as forbidden\b/gi,
        /\bdeclare\s+(?:the\s+)?([^.!?…;,]+?)\s+off limits\b/gi,
        /\bremove\s+(?:the\s+)?([^.!?…;,]+?)\s+from consideration\b/gi,
        /\bget (?:past|over)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet go of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstop all discussion of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bend all talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno future discussion of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwill not speak of\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bagree not to mention\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\blast time we mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:starting now|from today|as of now|right|okay|ok|listen|seriously|so|well|now|today),\s*no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:agreed|that'?s final|note|rule):\s*no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:off limits|banned|forbidden|dead to me):\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:must stay buried|stays buried)\b/gi,
        /\bkeep\s+(?:the\s+)?([^.!?…;,]+?)\s+dead\b/gi,
        /\blet\s+(?:the\s+)?([^.!?…;,]+?)\s+stay dead\b/gi,
        /\b(?:nobody|no one) talks about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:is forgotten|is exhausted)\b/gi,
        /(?:^|[.!?…;]\s*)no\s+(?:the\s+)?([^.!?…;,]+?),?\s+ever\b/gi,
        /\bagreed\s+(?:the\s+)?([^.!?…;,]+?)\s+is (?:over|finished)\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:must|can|will|should) never come up\b/gi,
        /\blet us (?:forget|avoid)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnobody should bring up\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:is not to be brought up|must not be spoken about|should not be spoken about|is a banned subject|can'?t be discussed|is to remain unmentioned|is to be forgotten|is erased|is wiped out)\b/gi,
        /\bneed to forget\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:close|stop|enough) discussion about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bhave discussed\s+(?:the\s+)?([^.!?…;,]+?)\s+enough\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+has been discussed enough\b/gi,
        /\b(?:don'?t speak about|do not speak about|stop speaking about|nobody speak about|be silent about|remain silent about)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bshun\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:abstain|desist) from discussing\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:halt|end) talking about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\boutlaw discussion of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:nobody|no one) is allowed to discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bforbidden to discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet\s+(?:the\s+)?([^.!?…;,]+?)\s+remain unmentioned\b/gi,
        /\bremove\s+(?:the\s+)?([^.!?…;,]+?)\s+from memory\b/gi,
        /\b(?:wipe out|stamp out|root out|extinguish|snuff out|kill off|do away with|dispose of|discard|ostracize)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:toss|kick|boot|shut|lock|keep)\s+(?:the\s+)?([^.!?…;,]+?)\s+out\b/gi,
        /\bshow\s+(?:the\s+)?([^.!?…;,]+?)\s+the door\b/gi,
        /\bsend\s+(?:the\s+)?([^.!?…;,]+?)\s+packing\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+case is closed\b/gi,
        /\bsave your breath on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:not up for discussion|ancient history):\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:can'?t mention|cannot mention)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkindly drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhalt all discussion of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)off-limits:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwon'?t hear about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bconsider\s+(?:the\s+)?([^.!?…;,]+?)\s+forgotten\b/gi,
        /\btreat\s+(?:the\s+)?([^.!?…;,]+?)\s+as forgotten\b/gi,
        /\bkill\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\btoss\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:lock|seal)\s+(?:the\s+)?([^.!?…;,]+?)\s+away\b/gi,
        /\bwipe\s+(?:the\s+)?([^.!?…;,]+?)\s+from your mind\b/gi,
        /\b(?:forget you ever heard of|pretend you never heard of)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+never happened\b/gi,
        /(?:^|[.!?…;]\s*)water under the bridge:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bsweep\s+(?:the\s+)?([^.!?…;,]+?)\s+under the rug\b/gi,
        /\btable\s+(?:the\s+)?([^.!?…;,]+?)\s+forever\b/gi,
        /(?:^|[.!?…;]\s*)so long,?\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bbest forget\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:kindly forget|kindly shelve|please forget)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:end all mention of|cease all discussion of|stop all mention of)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bconsider\s+(?:the\s+)?([^.!?…;,]+?)\s+buried\b/gi,
        /\btreat\s+(?:the\s+)?([^.!?…;,]+?)\s+as (?:dead|history)\b/gi,
        /\b(?:murder|slay)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:lock|seal)\s+(?:the\s+)?([^.!?…;,]+?)\s+up\b/gi,
        /\b(?:box up|pack away)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwipe\s+(?:the\s+)?([^.!?…;,]+?)\s+from your thoughts\b/gi,
        /\b(?:erase|clear)\s+(?:the\s+)?([^.!?…;,]+?)\s+from your mind\b/gi,
        /\b(?:forget you ever saw|pretend you never saw)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+never (?:occurred|took place)\b/gi,
        /\bsweep\s+(?:the\s+)?([^.!?…;,]+?)\s+under the carpet\b/gi,
        /\btable\s+(?:the\s+)?([^.!?…;,]+?)\s+permanently\b/gi,
        /(?:^|[.!?…;]\s*)farewell,\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bon no account mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:dead and buried|closed subject):\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\blet us move on from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:kindly avoid|please shelve|stop discussion of|throw away)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bact as if\s+(?:the\s+)?([^.!?…;,]+?)\s+never existed\b/gi,
        /(?:^|[.!?…;]\s*)(?:banned topic|off the table|not up for debate):\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|you) (?:should|must|shall) (?:forget|drop|avoid)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:everyone|everybody|all) (?:forget|drop|avoid)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bstay silent about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:topic|discussion|subject|matter|conversation|talk) closed:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)taboo:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:ought to forget|need to drop|have to forget|had better forget|would do well to forget|please do forget|do forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:tell everyone to forget|ask everyone to forget|get everyone to forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:see that nobody mentions|ensure nobody mentions|make sure nobody mentions|be sure not to mention|take care not to mention)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:topic over|discussion over|subject over|matter over|conversation over|talk over|topic finished|discussion ended|end of topic|end of discussion|closed|finished|over|done):\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:clam up about|hush up about)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwill not hear (?:another |a )?word about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bclose discussion of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t speak of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:lock away|seal away|box away|put away|tuck away|stow away)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\brefrain from (?:bringing up|speaking of|talking about)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet us not (?:discuss|mention|talk about|bring up)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bquit bringing\s+(?:the\s+)?([^.!?…;,]+?)\s+up\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:must not be brought up|shall not be brought up|will not be brought up|can'?t be brought up)\b/gi,
        /\b(?:nobody|no one) is to (?:mention|bring up)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bmust not speak of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:nobody|no one) may (?:mention|bring up)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)ancient history,\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shelve|drop|forget)\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bpack\s+(?:the\s+)?([^.!?…;,]+?)\s+away\b/gi,
        /\bdon'?t drag\s+(?:the\s+)?([^.!?…;,]+?)\s+into this\b/gi,
        /\b(?:don'?t need to hear about|nobody wants to hear about|nobody needs to mention|no one needs to mention)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:discussion about|talk about)\s+(?:the\s+)?([^.!?…;,]+?)\s+is closed\b/gi,
        /\b(?:closing discussion of|end the talk of|stop the talk of)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:nobody|no one) (?:discusses|mentions)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:does not get mentioned|doesn'?t get mentioned|is unmentionable)\b/gi,
        /(?:^|[.!?…;]\s*)(?:unmentionable|out of bounds|not for discussion|no discussion|no mention|silence|never to be mentioned):\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bput\s+(?:the\s+)?([^.!?…;,]+?)\s+out of your mind\b/gi,
        /\bget\s+(?:the\s+)?([^.!?…;,]+?)\s+out of your head\b/gi,
        /\b(?:clear|wipe) your mind of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:expunge|purge|obliterate|annihilate|crush|squash|smother|quash|suppress|censor|boycott|abandon|forsake|renounce|surrender|yield|relinquish)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:close down discussion of|wind up discussion of|that ends discussion of|that closes discussion of)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bit ends here for\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkiss\s+(?:the\s+)?([^.!?…;,]+?)\s+goodbye\b/gi,
        /\b(?:part with|give up)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:cast|set|put|lay|brush|sweep|push|shove) aside\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:delete|remove)\s+(?:the\s+)?([^.!?…;,]+?)\s+from (?:memory|your mind)\b/gi,
        /\b(?:wipe all memory of|erase every memory of)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:shelve|drop|forget|ban|cancel|end)\s+(?:the\s+)?([^.!?…;,]+?)\s+permanently\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is over for good\b/gi,
        /\btalk no more about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot a single word about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bagreed to avoid\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnobody should discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)not open for discussion:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bleave out\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beveryone must forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnot one word about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet bygones be bygones with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bspeak no more about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:seal up|lock up|pack up|wrap up|close up|shut up|button up|zip up|tie up|board up|wall up|brick up|cover up|hide away|stash away|store away)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:tuck|stow|put)\s+(?:the\s+)?([^.!?…;,]+?)\s+away\b/gi,
        /\b(?:box|pack|wrap)\s+(?:the\s+)?([^.!?…;,]+?)\s+up\b/gi,
        /\bclear the record of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkeep\s+(?:the\s+)?([^.!?…;,]+?)\s+off the record\b/gi,
        /\bleave\s+(?:the\s+)?([^.!?…;,]+?)\s+off\b/gi,
        /\b(?:look away from|move away from|withdraw from|retreat from|distance yourself from)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:eschew|forgo|pass over|skip over|gloss over|brush past)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:cut ties with|sever ties with|break with|part ways with|walk out on|turn your back on|slam the door on|pull the plug on|pull the curtain on|lower the curtain on|call time on|call it quits on|wash your hands of)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:have done with|be done with|finish with|end it with)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:be mum about|remain mum about|shut your mouth about|close your mouth about|seal your lips on|hold your tongue on|mind your tongue about|watch your mouth about)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:not a whisper about|no whisper about|not a murmur about|no murmurs about|not a syllable about|no syllable about|not a breath about)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:do not breathe a word of|never breathe a word about|never utter|don'?t utter|do not utter|never say|don'?t say|do not say|never speak|don'?t speak|never name|don'?t name|do not name)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:leave|keep)\s+(?:the\s+)?([^.!?…;,]+?)\s+unnamed\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:stays unnamed|remains unnamed|goes unnamed|is not to be named|must not be named|shall not be named|will not be named|can'?t be named|cannot be named|is unspeakable)\b/gi,
        /\b(?:nobody|no one) (?:names|speaks of|talks of)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcease talking of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)unspeakable:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:off-limits here|banned here|not here|not in this house|not under this roof):\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnever in this house mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkeep\s+(?:the\s+)?([^.!?…;,]+?)\s+away from here\b/gi,
        /\b(?:leave|keep)\s+(?:the\s+)?([^.!?…;,]+?)\s+outside\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:stays outside|belongs outside)\b/gi,
        /\b(?:take|carry|haul|drag|sweep|wash|blow|chase|drive|send|turn|wave|brush|push|shove|kick|cast|fling|hurl)\s+(?:the\s+)?([^.!?…;,]+?)\s+away\b/gi,
        /\b(?:empty out|clear out|clean out|flush out|weed out|blot out|cross out|write off|sign off on|close out|close out|shut out|lock out|keep out|bar out|block out|bar|block|wall off|fence off|rope off|cordon off|seal off|close off|shut off|cut off|switch off|turn off|finish off|polish off|see off|wave off|brush off|shake off|shrug off|laugh off|wave away|dismiss)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:root|stamp|snuff|wipe|blot|cross)\s+(?:the\s+)?([^.!?…;,]+?)\s+out\b/gi,
        /\bwrite\s+(?:the\s+)?([^.!?…;,]+?)\s+off\b/gi,
        /\b(?:wave|send|see|finish)\s+(?:the\s+)?([^.!?…;,]+?)\s+off\b/gi,
        /(?:^|[.!?…;]\s*)(?:not to be discussed|not to be mentioned|not to be spoken of|not to be brought up|to be avoided|to be forgotten|never again|no longer|enough):\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:not a hint of|no hint of|not a trace of|not a word of)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\boutlaw\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:mum on|keep mum on)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bconsider\s+(?:the\s+)?([^.!?…;,]+?)\s+(?:history|ancient history|over|finished|done|gone)\b/gi,
        /\b(?:treat|regard|count|think of)\s+(?:the\s+)?([^.!?…;,]+?)\s+as (?:ancient )?history\b/gi,
        /\b(?:regard|count|think of|treat)\s+(?:the\s+)?([^.!?…;,]+?)\s+as (?:over|finished|done|gone)\b/gi,
        /\b(?:deem|judge|call|pronounce|declare|mark)\s+(?:the\s+)?([^.!?…;,]+?)\s+(?:history|over|finished|done|dead|closed)\b/gi,
        /\bfile\s+(?:the\s+)?([^.!?…;,]+?)\s+under history\b/gi,
        /\bsend\s+(?:the\s+)?([^.!?…;,]+?)\s+to the history books\b/gi,
        /(?:^|[.!?…;]\s*)(?:history|over and done|done and dusted):\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:nobody|no one) (?:shall|will) (?:mention|discuss)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is buried\b/gi,
        /\btreat\s+(?:the\s+)?([^.!?…;,]+?)\s+as a closed book\b/gi,
        /\bregard\s+(?:the\s+)?([^.!?…;,]+?)\s+as dead\b/gi,
        /\bfile\s+(?:the\s+)?([^.!?…;,]+?)\s+under done\b/gi,
        /\bsend\s+(?:the\s+)?([^.!?…;,]+?)\s+to the archives\b/gi,
        /\beveryone shall forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshut the book on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:cap|hush on|keep it zipped about|hold your peace about|keep your peace about|peace on)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:no peep about|not a sound about|no sound about)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:skirt|bypass|circumvent|sidestep|dodge|evade|duck|ostracise)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shy away from|avert your eyes from|close your eyes to|turn a blind eye to)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bpretend\s+(?:the\s+)?([^.!?…;,]+?)\s+isn'?t there\b/gi,
        /\bpretend there is no\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:erase|wipe|remove|delete)\s+(?:the\s+)?([^.!?…;,]+?)\s+from history\b/gi,
        /\bclear\s+(?:the\s+)?([^.!?…;,]+?)\s+from the record\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is stricken from the record\b/gi,
        /\bkeep\s+(?:the\s+)?([^.!?…;,]+?)\s+off the books\b/gi,
        /\bbanish\s+(?:the\s+)?([^.!?…;,]+?)\s+to the past\b/gi,
        /\bbid\s+(?:the\s+)?([^.!?…;,]+?)\s+farewell\b/gi,
        /\bshove\s+(?:the\s+)?([^.!?…;,]+?)\s+aside\b/gi,
        /\bshelve\s+(?:the\s+)?([^.!?…;,]+?)\s+indefinitely\b/gi,
        /\b(?:close|shut|button|zip|tie|board|wall|brick|cover)\s+(?:the\s+)?([^.!?…;,]+?)\s+up\b/gi,
        /\b(?:hide|stash|store)\s+(?:the\s+)?([^.!?…;,]+?)\s+away\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:entombed|interred)\b/gi,
        /\b(?:regard|count)\s+(?:the\s+)?([^.!?…;,]+?)\s+as a closed book\b/gi,
        /\btreat\s+(?:the\s+)?([^.!?…;,]+?)\s+as a settled matter\b/gi,
        /\bfile\s+(?:the\s+)?([^.!?…;,]+?)\s+under (?:finished|over)\b/gi,
        /\bconsign\s+(?:the\s+)?([^.!?…;,]+?)\s+to (?:the archives|oblivion)\b/gi,
        /\b(?:everybody|all) shall forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bslam the book shut on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blips sealed on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bavert your gaze from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bpretend\s+(?:the\s+)?([^.!?…;,]+?)\s+doesn'?t exist\b/gi,
        /\bact as though\s+(?:the\s+)?([^.!?…;,]+?)\s+never happened\b/gi,
        /\bbehave as if\s+(?:the\s+)?([^.!?…;,]+?)\s+doesn'?t exist\b/gi,
        /\b(?:zero mention of|not one mention of|not a mention of)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdo not, under any circumstances, mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t let me hear about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bi don'?t want to hear\s+(?:the\s+)?([^.!?…;,]+?)\s+mentioned\b/gi,
        /\b(?:wipe|expunge|purge|blot|clear)\s+(?:the\s+)?([^.!?…;,]+?)\s+from (?:history|the annals)\b/gi,
        /\b(?:take|strike)\s+(?:the\s+)?([^.!?…;,]+?)\s+off the books\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:stricken from history|wiped from the record)\b/gi,
        /\b(?:bid|wave)\s+(?:the\s+)?([^.!?…;,]+?)\s+goodbye\b/gi,
        /\b(?:thrust|elbow)\s+(?:the\s+)?([^.!?…;,]+?)\s+aside\b/gi,
        /\b(?:drop|park)\s+(?:the\s+)?([^.!?…;,]+?)\s+indefinitely\b/gi,
        /\b(?:bundle|roll|fold)\s+(?:the\s+)?([^.!?…;,]+?)\s+up\b/gi,
        /\b(?:squirrel|spirit|whisk|cart)\s+(?:the\s+)?([^.!?…;,]+?)\s+away\b/gi,
        /\b(?:banish|relegate)\s+(?:the\s+)?([^.!?…;,]+?)\s+to oblivion\b/gi,
        /\bsend\s+(?:the\s+)?([^.!?…;,]+?)\s+into oblivion\b/gi,
        /\bscore\s+(?:the\s+)?([^.!?…;,]+?)\s+out\b/gi,
        /\bstrike\s+(?:the\s+)?([^.!?…;,]+?)\s+through\b/gi,
        /\b(?:close|shut|end) the chapter on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bbring the curtain down on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcurtain down on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdraw the curtain on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bsilence all talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bguide talk away from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+matter is (?:settled|closed|over)\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is not a subject for discussion\b/gi,
        /\bforget there ever was a\s+([^.!?…;]+)/gi,
        /\bend of discussion on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\btalk about\s+(?:the\s+)?([^.!?…;,]+?)\s+stops now\b/gi,
        /\bleave\s+(?:the\s+)?([^.!?…;,]+?)\s+to rest\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:laid to rest|in the ground)\b/gi,
        /\b(?:regard|count|treat)\s+(?:the\s+)?([^.!?…;,]+?)\s+as settled\b/gi,
        /\bfile\s+(?:the\s+)?([^.!?…;,]+?)\s+under closed\b/gi,
        /\bnobody shall speak of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bpretend\s+(?:the\s+)?([^.!?…;,]+?)\s+isn'?t real\b/gi,
        /\bzero talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bbid\s+(?:the\s+)?([^.!?…;,]+?)\s+adieu\b/gi,
        /\b(?:thrust|bundle|roll)\s+(?:the\s+)?([^.!?…;,]+?)\s+away\b/gi,
        /\bbanish\s+(?:the\s+)?([^.!?…;,]+?)\s+to the archives\b/gi,
        /\bsend\s+(?:the\s+)?([^.!?…;,]+?)\s+to the past\b/gi,
        /\bscore through\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bchapter closed on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthe curtain falls on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bsilence talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+matter is done\b/gi,
        /\bend of talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+dies here\b/gi,
        /\bbury\s+(?:the\s+)?([^.!?…;,]+?)\s+deep\b/gi,
        /\b(?:deep-six|nix)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:stifle|muzzle) talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno\s+([^.!?…;,]+?), full stop\b/gi,
        /\bsay no to\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthrow\s+(?:the\s+)?([^.!?…;,]+?)\s+out\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:six feet under|in its grave)\b/gi,
        /\bregard\s+(?:the\s+)?([^.!?…;,]+?)\s+as buried\b/gi,
        /\bcount\s+(?:the\s+)?([^.!?…;,]+?)\s+as dead\b/gi,
        /\bfile\s+(?:the\s+)?([^.!?…;,]+?)\s+under archived\b/gi,
        /\bzero word of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bchapter closed:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe curtain has fallen on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bsilence talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+matter is finished\b/gi,
        /\bend of talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstifle all talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:banish|send)\s+(?:the\s+)?([^.!?…;,]+?)\s+to the vault\b/gi,
        /\bscore out\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bover with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bchange topic from\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnew topic, not\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\ball but\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bverboten:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnobody bring up\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthou shalt not mention\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:pledge|resolve) to forget\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:deal|house rule): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bin this house, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\btake\s+(?:the\s+)?([^.!?…;,]+?)\s+outside\b/gi,
        /\btake talk of\s+(?:the\s+)?([^.!?…;,]+?)\s+elsewhere\b/gi,
        /\b(?:elsewhere|away) with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:begone|adieu),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\brip\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:inter|entomb)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bput\s+(?:the\s+)?([^.!?…;,]+?)\s+in the ground\b/gi,
        /\bput\s+(?:the\s+)?([^.!?…;,]+?)\s+on hold forever\b/gi,
        /\bsuspend\s+(?:the\s+)?([^.!?…;,]+?)\s+forever\b/gi,
        /\b(?:execute|assassinate|strangle|suffocate|expel|eject|evict|deport|destroy|demolish|dismantle|flatten|raze)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:tear|knock) down\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:in its tomb|under the sod|pushing up daisies)\b/gi,
        /\bregard\s+(?:the\s+)?([^.!?…;,]+?)\s+as interred\b/gi,
        /\bcount\s+(?:the\s+)?([^.!?…;,]+?)\s+as buried\b/gi,
        /\btreat\s+(?:the\s+)?([^.!?…;,]+?)\s+as entombed\b/gi,
        /\bfile\s+(?:the\s+)?([^.!?…;,]+?)\s+under forgotten\b/gi,
        /\bzero whisper of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfinal chapter on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthe final curtain on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bcurtains for\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bhush all talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+matter is concluded\b/gi,
        /\bend of chat about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstifle any talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:banish|send)\s+(?:the\s+)?([^.!?…;,]+?)\s+to the cellar\b/gi,
        /\ba new subject, not\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:everything|anything) save\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bprohibited:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnobody raise\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthou shalt not discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:vow|swear|promise) to forget\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bground rule: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bunder this roof, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\btake\s+(?:the\s+)?([^.!?…;,]+?)\s+elsewhere\b/gi,
        /\boff with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfarewell forever,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:cancel|call off)\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:nobody|no one) may discuss\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\beveryone must drop\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:in the earth|beneath the ground)\b/gi,
        /\bregard\s+(?:the\s+)?([^.!?…;,]+?)\s+as entombed\b/gi,
        /\bcount\s+(?:the\s+)?([^.!?…;,]+?)\s+as interred\b/gi,
        /\btreat\s+(?:the\s+)?([^.!?…;,]+?)\s+as buried\b/gi,
        /\bfile\s+(?:the\s+)?([^.!?…;,]+?)\s+under (?:dead|gone)\b/gi,
        /\bzero (?:chat|conversation) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:last|closing) chapter on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthe curtain drops on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bhush (?:any )?talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+matter is (?:resolved|ended)\b/gi,
        /\bend of conversation about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bstifle talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bmuzzle all talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:banish|send)\s+(?:the\s+)?([^.!?…;,]+?)\s+to the (?:attic|basement)\b/gi,
        /\ba fresh subject, not\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\ball save\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\banything excepting\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bbarred:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthou shalt not speak of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bin this room, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\boff to oblivion with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfarewell for good,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\beveryone must shelve\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\ball must forget\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:below ground|in its crypt|worm food)\b/gi,
        /\btreat\s+(?:the\s+)?([^.!?…;,]+?)\s+as interred\b/gi,
        /\bfile\s+(?:the\s+)?([^.!?…;,]+?)\s+under (?:buried|settled)\b/gi,
        /\bzero (?:gossip|chatter) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfinal page on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthe curtain closes on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bhush chatter of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+matter is (?:shelved|dropped)\b/gi,
        /\bend of gossip about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:stifle|muzzle) gossip about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:banish|send)\s+(?:the\s+)?([^.!?…;,]+?)\s+to the (?:shed|garage)\b/gi,
        /\ba different subject, not\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\ball excepting\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\banything besides\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthou shalt not bring up\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bin this building, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\boff to the past with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfarewell always,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball must drop\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:in its vault|under the floorboards|pushing up tulips|food for worms)\b/gi,
        /\bregard\s+(?:the\s+)?([^.!?…;,]+?)\s+as deceased\b/gi,
        /\bfile\s+(?:the\s+)?([^.!?…;,]+?)\s+under (?:obsolete|defunct|retired)\b/gi,
        /\bzero (?:rumours|hearsay) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno gossip about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:last|closing) page on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfinal word on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthe curtain (?:comes|is) down on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:hush|silence) gossip about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+matter is (?:parked|buried)\b/gi,
        /\bend of rumours about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:banish|send)\s+(?:the\s+)?([^.!?…;,]+?)\s+to the (?:loft|cupboard|drawer)\b/gi,
        /\banother subject, not\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:everything|anything|all) apart from\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthou shalt not raise\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bin this office, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bon these premises, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\boff to history with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfarewell eternally,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball must shelve\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\beverybody must drop\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno mention whatsoever of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkeep a lid on talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bzip your lip about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bquash gossip about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:in its mausoleum|under the patio|pushing up roses|worm chow)\b/gi,
        /\bregard\s+(?:the\s+)?([^.!?…;,]+?)\s+as extinct\b/gi,
        /\b(?:count|treat)\s+(?:the\s+)?([^.!?…;,]+?)\s+as deceased\b/gi,
        /\bfile\s+(?:the\s+)?([^.!?…;,]+?)\s+under (?:ancient|cancelled)\b/gi,
        /\bzero (?:speculation|whispers) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno (?:rumours|hearsay) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bopening page closed on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:last|closing) word on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthe curtain (?:descends|is closed) on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:hush|silence|stifle|muzzle|quash) rumours about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+matter is (?:archived|retired)\b/gi,
        /\bend of (?:hearsay|speculation) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:banish|send)\s+(?:the\s+)?([^.!?…;,]+?)\s+to the (?:pantry|closet|trunk)\b/gi,
        /\b(?:a fresh|another) topic, not\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:everything|anything|all) aside from\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthou shalt not name\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bin this hall, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bon this property, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\boff to the archives with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfarewell for eternity,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\beverybody must shelve\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno (?:talk|word) whatsoever of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkeep a lid on gossip about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot\s+(?:the\s+)?([^.!?…;,]+?), please\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:in its sepulchre|under the decking|pushing up daffodils|maggot food)\b/gi,
        /\bregard\s+(?:the\s+)?([^.!?…;,]+?)\s+as defunct\b/gi,
        /\b(?:count|treat)\s+(?:the\s+)?([^.!?…;,]+?)\s+as extinct\b/gi,
        /\bfile\s+(?:the\s+)?([^.!?…;,]+?)\s+under (?:vintage|scrapped)\b/gi,
        /\bzero (?:murmurs|tittle-tattle) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno (?:speculation|whispers) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfirst word on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfinal sentence on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthe curtain (?:shuts|is drawn) on\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:hush|silence|stifle|muzzle|quash) speculation about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+matter is (?:mothballed|frozen)\b/gi,
        /\bend of (?:murmurs|tittle-tattle) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:banish|send)\s+(?:the\s+)?([^.!?…;,]+?)\s+to the (?:woodshed|boathouse)\b/gi,
        /\b(?:a new|another) theme, not\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:everything|all) other than\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthou shalt not utter\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bin this theatre, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bon this land, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\boff to the vault with\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bfarewell until eternity,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\beverybody must forget\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno (?:discussion|chat) whatsoever of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bkeep a lid on rumours about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bnot\s+(?:the\s+)?([^.!?…;,]+?), thanks\b/gi,
        /\bwe agreed not to talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:that is|this is|it's) the end of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)the end of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:we're|i'm) not doing\s+(?:the\s+)?([^.!?…;,]+?)\s+thing anymore\b/gi,
        /\bstop doing\s+(?:the\s+)?([^.!?…;,]+?)\s+thing\b/gi,
        /\bplease change the subject, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\blet's not go there:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:let's talk|talk|let's discuss) about something else, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we are|we're|they are|i'm) cancell?ing\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno (?:thanks|thank you) to\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi'm out (?:on|of)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnobody talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwe're not (?:having|holding)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe won't be holding\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthere (?:won't be|isn't going to be) any\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:won't be happening|is not going ahead|won't go ahead|is not coming back|isn't coming back|is never coming back|will not return|won't return)\b/gi,
        /\b(?:can|could) we not (?:do|have)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey called\s+(?:the\s+)?([^.!?…;,]+?)\s+off\b/gi,
        /\bas far as i'm concerned,\s*(?:the\s+)?([^.!?…;,]+?)\s+is dead\b/gi,
        /\bwe've (?:discussed|mentioned)\s+(?:the\s+)?([^.!?…;,]+?)\s+enough\b/gi,
        /\bno (?:remarks|observations) about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bno (?:going back to|coming back to|return to)\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bwe're not bringing\s+(?:the\s+)?([^.!?…;,]+?)\s+back\b/gi,
        /\bdon't bring\s+(?:the\s+)?([^.!?…;,]+?)\s+back\b/gi,
        /\bno bringing\s+(?:the\s+)?([^.!?…;,]+?)\s+back\b/gi,
        /\bno reviving\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:end|stop|halt)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bput an? (?:end|stop) to\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bbring\s+(?:the\s+)?([^.!?…;,]+?)\s+to an? (?:end|close)\b/gi,
        /\b(?:wind down|shut down|close down)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:wind|shut|close)\s+(?:the\s+)?([^.!?…;,]+?)\s+down\b/gi,
        /\bwe're not (?:putting|adding)\s+(?:the\s+)?([^.!?…;,]+?)\s+(?:on|to) the agenda\b/gi,
        /\bdon't (?:put|add)\s+(?:the\s+)?([^.!?…;,]+?)\s+(?:on|to) the agenda\b/gi,
        /\bi do not want to hear about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bi do not want to hear\s+(?:the\s+)?([^.!?…;,]+?)\s+mentioned\b/gi,
        /\b(?:we|they) decided to (?:cancel|drop)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:nobody|no one) is (?:going to|attending)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi (?:want nothing|don't want anything) to do with\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\btalk about something else instead of\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdo not remind me (?:about|of)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bjust forget (?:about\s+)?(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:discussed enough|talked enough|enough discussed):\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:stay|leave) off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|they) (?:cancelled|canceled|called off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we are|we're|i'm) calling off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe (?:decided|agreed) to (?:call off|cancel)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bit was agreed not to talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bthe decision is no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:final decision|decision made): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno\s+([^.!?…;,]+?), that's final\b/gi,
        /\b(?:honestly|look|as of today|after today), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi don't want (?:anyone|anybody) (?:mentioning|talking about)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdon't bring that up again:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdon't mention it again,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:leave it alone|drop it),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:no one|nobody) is allowed to (?:mention|talk about)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi'd rather we didn't discuss\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno need to talk about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat is enough talk about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\btalk about anything else but\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+ended\b/gi,
        /\b(?:we have|we've|i've|i|she) (?:cancelled|canceled)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe called off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bit was cancelled,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're calling\s+(?:the\s+)?([^.!?…;,]+?)\s+off\b/gi,
        /\bcall\s+(?:the\s+)?([^.!?…;,]+?)\s+off\b/gi,
        /\bthe plan to hold\s+(?:the\s+)?([^.!?…;,]+?)\s+is off\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:has been called off|got cancelled|got called off|finished|is not going to happen)\b/gi,
        /\b(?:we|they) (?:voted|agreed|chose) to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe decided not to hold\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe (?:decided|voted|agreed) against\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe decision was to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:our decision|decision|final answer): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno\s+([^.!?…;,]+?), (?:final answer|and that's that|understand)\b/gi,
        /\b(?:frankly|starting today|after this|from here on), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi don't want (?:anyone|anybody) (?:bringing up|to mention|to talk about)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bplease don't let anyone mention\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdon't bring it up again,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:leave that alone|forget it),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\byou're not allowed to talk about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi'd rather we not mention\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\btalk about anything but\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\banything else but\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnobody discuss\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bit's time to move on from\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bplease stop reminding me of\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthere is no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we have|they have|i have) called off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey have cancelled\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe cancelled\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe called off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe voted to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe chose to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe decided not to (?:do|have)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe voted against holding\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe decision was no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bour decision is no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdecision is final: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:basically|after tonight|from this point on|going forward|right now|alright|i mean it|that's it|that is it|enough is enough), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bgoing forward, no mention of\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi don't want anyone to bring up\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bplease don't let anybody mention\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdon't bring that up,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi'd rather we not talk about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnew topic please, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i said|seriously) drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnobody say anything about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe will not talk about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat chapter is closed on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe are not reviving\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled for good\b/gi,
        /\bwind up\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bbring\s+(?:the\s+)?([^.!?…;,]+?)\s+to a halt\b/gi,
        /\b(?:we have|they have|i have|we|they|she) dropped\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we are|we're|i'm) dropping\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe have forgotten\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:can|could) we forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe will not bring up\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdon't let (?:anyone|anybody) (?:mention|talk about)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:was cancelled|was called off|is never happening)\b/gi,
        /\bwe are not (?:holding|having)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe (?:won't|will not) (?:hold|have)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthere (?:won't be|isn't going to be) a\s+([^.!?…;,]+)/gi,
        /\btime to move on from\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:new|different) subject, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:let's change|change) topics, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnot another mention of\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're giving up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe (?:scrapped|axed)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe are scrapping\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bliterally, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey scrapped\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnobody is talking about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball of us should forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bit was decided to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bit was decided that\s+(?:the\s+)?([^.!?…;,]+?)\s+is cancelled\b/gi,
        /\bthe plan is to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we are|we're|i'm) going to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|they) will cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:will be cancelled|is being cancelled)\b/gi,
        /\bthat subject is closed:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe are skipping\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bsomething else, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi will not talk about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe are calling\s+(?:the\s+)?([^.!?…;,]+?)\s+off\b/gi,
        /\bi have decided to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bit has been decided to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe plan was to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe (?:intend|plan) to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe are about to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:is getting cancelled|is being called off|will be called off)\b/gi,
        /\ball of us must forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe all should forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthis subject is closed:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe(?:'re| are) skipping\s+(?:the\s+)?([^.!?…;,]+?)\s+(?:for good|forever)\b/gi,
        /\banything else, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:he|i) dropped\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe will not bring\s+(?:the\s+)?([^.!?…;,]+?)\s+up\b/gi,
        /\bdon't let anyone bring up\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthere will not be a\s+([^.!?…;,]+)/gi,
        /\bthere won't be another\s+([^.!?…;,]+)/gi,
        /\bit's time we moved on from\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnew subject please, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\blet's change the subject, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe gave up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey axed\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat's final, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bfinal word: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bleave it,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:nobody|no one) should talk about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:time|it's time) to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i|she|he|you) (?:called off|scrapped|axed|cancelled|canceled|dropped)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we have|they have|i have) (?:scrapped|cancelled)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|he) has (?:cancelled|called off|dropped|scrapped)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're|i am|i'm|they are|they're) (?:scrapping|cancelling|calling off|dropping)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i am|i'm|they are|they're) not (?:holding|having)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey (?:decided to call off|plan to cancel|intend to cancel)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi (?:decided to cancel|decided to call off|decided to drop|agreed to cancel|voted to cancel|chose to cancel|plan to cancel|intend to cancel)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bfinal word, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdifferent topic, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is getting called off\b/gi,
        /\bthere will not be any\s+([^.!?…;,]+)/gi,
        /\b(?:everyone|everybody) should forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdon't (?:bring it up|mention it),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bchange the subject, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\byou have (?:cancelled|called off|dropped|scrapped)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we have|they have|i have|she has|he has) axed\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you are|you're|she is|he is|she's|he's) (?:cancelling|calling off|dropping|scrapping)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\byou're not (?:holding|having)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you|she|he) decided to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe plans to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe intends to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:they are|she is) going to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:he|she|i|you) will cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnobody is (?:mentioning|discussing)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:everyone|all of us) should drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdon't (?:bring it up|mention it):\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bleave that,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:another subject|different topic) please, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:let's change|change) the topic, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthere isn't going to be another\s+([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:is getting dropped|is being dropped|will be dropped|got dropped|has been dropped|got scrapped|has been scrapped|is being scrapped)\b/gi,
        /\bwe are giving up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:they|i) gave up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe have given up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:just|simply) drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey are done with\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat discussion is closed:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\byou have (?:axed|forgotten)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe has forgotten\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you are|she is|he is) not (?:holding|having)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe are not going to hold\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you|he) decided to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe decided to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\byou plan to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe intends to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe plans to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey are going to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:he is|you are) going to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe voted to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnobody is bringing up\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beverybody should drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball of us must drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdon't bring that up:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bleave this,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:another topic|different subject) please, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bchange the subject, not\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:is getting axed|got axed|has been axed|will be scrapped)\b/gi,
        /\bthey are giving up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|he) gave up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey have given up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bsimply forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|he) is done with\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthis discussion is closed:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that settles it|it's settled): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you|she|he|we|they) forgot\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she has|they have) forgotten\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you have|she has|he has|i have) given up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\byou gave up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you are|everyone is|you're|she's|he's|they're) done with\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you are|she is|he is|they are|we're|i'm) not going to hold\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you are|she is|he is|i'm) giving up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you|he) decided to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe decided to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you|she) agreed to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe voted to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey voted to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you|he) chose to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe chose to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\byou intend to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:they|we|i|she|he) (?:plan|plans) to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you are|she is|he is) going to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:they are|we are|i am) going to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you|she) will drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:he|they|we|i) will call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe all should drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bleave this alone,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:is getting scrapped|will be axed|is being axed)\b/gi,
        /\b(?:it is settled|settled): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthere will not be another\s+([^.!?…;,]+)/gi,
        /\bi forgot\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she's|he's|we've|they've|you've|i've) forgotten\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we've|they've|you've|i've|she's|he's) given up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:everybody is|all of us are|we all are) done with\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you're|she's|he's|they're) not going to hold\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we are|we're|i'm|they are) not going to have\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you're|she's|he's|they're) giving up on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we've|they've|you've|i've|she's|he's) decided to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're|i'm|they are|she is|he is|you are) planning to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we are|we're|i'm) planning to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|they|i|she|he|you) intends? to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|they|i) plan to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're|i'm) going to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:they're|she's|he's|you're) going to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're|i'm|they're) going to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we'll|they'll|i'll|she'll|he'll|you'll) cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we'll|they'll|i'll) (?:drop|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:it is settled|settled|that settles it), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she'll|you'll) drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:he'll|she'll|you'll) call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey've cancelled\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe dropped\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:she|he|you) plans? to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we've|you've|she's|he's|they've|i've) (?:dropped|cancelled|called off|scrapped|axed)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:they|i|she) dropped\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:we|they) cancelled\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bwe called off\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\byou plan to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|he|you|we|they|i) intends? to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|you|they) (?:is|are) planning to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:they're|she's|he's|you're) planning to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're|i'm) planning to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she's|he's|you're) going to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she's|he's|you're|they're) going to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey've decided to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe've decided to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe's decided to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe'll drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe really should forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bit's best to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bbest to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bbetter to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe'd better drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:will not go ahead|is cancelled permanently)\b/gi,
        /\blet's move on and forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bmove on and drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:time|it's time) to (?:drop|cancel)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:discussion|the discussion|subject|the subject) is closed:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey won't be talking about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnobody will be mentioning\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnobody will talk about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we've|you've|she's|i've) decided to (?:drop|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she's|he's|they've) decided to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|they|you|she|he|i) really should (?:forget|drop|cancel)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bit's best to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bit's best we forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bbest to (?:forget|cancel)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bbetter to (?:drop|cancel)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe'd better (?:forget|cancel|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\byou'd better drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi'd better forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe had better (?:drop|cancel)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:time|it's time) to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\blet's move on and cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bmove on and (?:forget|cancel|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:the discussion's|discussion's) closed:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnobody will bring up\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno one will talk about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe won't be (?:mentioning|bringing up)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey won't be mentioning\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:isn't going ahead|is permanently cancelled|has been permanently cancelled)\b/gi,
        /\b(?:she|i|he|you) cancelled\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:she|i|they|he|you) called off\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:they're|she's|he's|you're) planning to (?:drop|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:just|simply|kindly) (?:cancel|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bplease just cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\blet's just cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\benough talking about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:must not be talked about|cannot be mentioned|has finished|is ending|is no more)\b/gi,
        /\bi want no more\s+([^.!?…;,]+)/gi,
        /\bi want\s+(?:the\s+)?([^.!?…;,]+?)\s+cancelled\b/gi,
        /\b(?:i|we) want to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi want us to (?:forget|drop)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:new rule|the rule is):? no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe need to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe have to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe ought to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're|i'm) gonna (?:cancel|drop)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're planning on (?:cancelling|dropping)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe plan on cancelling\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi plan on dropping\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe'd decided to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she'd cancelled|they'd dropped|he'd called off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:okay so|right so|seriously though|honestly though), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\blet's (?:call off|cancel)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bcan we cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:will|would) you drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi told you, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bfrom now on, (?:forget|drop)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe are cancelling\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bwe're closing\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|they) closed\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|they|i) ended\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdown with\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bput\s+(?:the\s+)?([^.!?…;,]+?)\s+in the past\b/gi,
        /\bwe're over it,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i am|she is) over\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno interest in\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe have no interest in\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bforget it ever happened,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\btake\s+(?:the\s+)?([^.!?…;,]+?)\s+off the calendar\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+can't be talked about\b/gi,
        /\b(?:i|we) want to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi want us to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnew rule, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe have to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe ought to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe need to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're gonna forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're planning on forgetting\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe plan on dropping\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi plan on cancelling\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe'd decided to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she'd dropped|they'd cancelled|he'd scrapped)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bokay so, forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bright so, drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bseriously though, drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bcan we call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:will|would) you (?:cancel|forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi told you to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bfrom now on, cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're cancelling\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bwe ended\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\btake\s+(?:the\s+)?([^.!?…;,]+?)\s+off the schedule\b/gi,
        /\bplease (?:cancel|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi said cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bseriously, cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\blook, cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe (?:should|must|shall) cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball of us drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:call it off|cancel it|drop it already|forget it already),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled, (?:period|end of story)\b/gi,
        /\b(?:we|they) banned\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the calendar\b/gi,
        /\blook, drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi said forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe (?:should|must) call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball of us (?:forget|cancel)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:end it|stop it|kill it|cancel it already|call it off already),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled, (?:full stop|that's final)\b/gi,
        /\b(?:she|he|i|you) banned\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the schedule\b/gi,
        /\b(?:i|we) want to (?:cancel|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnew rule, forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnew rule: drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe (?:have to|ought to) call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're gonna call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're planning on calling off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe plan on calling off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi plan on forgetting\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe'd decided to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she'd called off|they'd scrapped|he'd dropped)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:okay so|right so|seriously though), cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhonestly though, drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwould you call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi told you to (?:cancel|forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+cannot be talked about\b/gi,
        /\bskip\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bwe closed\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bshe ended\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:look|seriously), (?:forget|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi said call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe shall call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball of us call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball of us should cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beveryone cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:end it already|stop it already|kill it already|shut it down|wrap it up),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled(?:, that's it| and that's final|, no argument)\b/gi,
        /\b(?:we have|they've|she's) banned\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe has banned\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the list\b/gi,
        /\bthey took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the calendar\b/gi,
        /\bshe took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the schedule\b/gi,
        /\bi want us to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey want to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe wants to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnew rule: cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnew rule, (?:drop|cancel)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe rule is drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi'm gonna (?:forget|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi'm planning on (?:cancelling|dropping)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe plan on forgetting\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe'd decided to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she'd forgotten|they'd called off|he'd cancelled)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhonestly though, cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bokay so, drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bright so, forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bseriously though, forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bcan you drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bcould you cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi told you to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi told you, drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:cannot|can't) be spoken about\b/gi,
        /\bthey closed\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:he|you) ended\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey ended\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bwe(?: are|'re) dropping\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\beveryone should (?:cancel|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beverybody cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball of us should call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shut it down already|wrap it up already|end that|stop that|kill that),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled(?:, that's that| and that's that|, no questions|, final)\b/gi,
        /\b(?:you've|i've) banned\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she has|they have) banned\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the calendar\b/gi,
        /\byou took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the schedule\b/gi,
        /\bhe took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the list\b/gi,
        /\bwe took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the agenda\b/gi,
        /\bthey want to (?:cancel|forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe wants to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe wants to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi want them to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe rule is (?:cancel|forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnew rule: (?:forget|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnew rule, call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey're gonna cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe is planning on cancelling\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi'm planning on forgetting\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i'd|they'd) decided to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you'd|she'd) decided to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhonestly though, (?:forget|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:okay so|right so), call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bcould you (?:drop|forget|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bcan you (?:cancel|forget|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi told you, (?:cancel|forget|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+isn't to be spoken about\b/gi,
        /\bshe closed\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bi ended\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bwe(?:'re| are) ending\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bthey are dropping\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bshe is dropping\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bthat topic is done:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\beverybody should cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beverybody call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball of us must cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shut that down|wrap that up|end this|stop this),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled, (?:understood|alright|okay)\b/gi,
        /\b(?:we've|you have|i have) banned\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the schedule\b/gi,
        /\byou took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the list\b/gi,
        /\bhe took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the calendar\b/gi,
        /\bthey want to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe wants to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe wants to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi want them to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe rule is call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey're gonna drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe is planning on dropping\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe is planning on cancelling\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i'd|they'd) decided to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\byou'd decided to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+isn't to be (?:talked about|mentioned)\b/gi,
        /\bi closed\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bwe're closing\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bthey are ending\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bshe is ending\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bhe is dropping\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bthat (?:subject|discussion) is done:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is done for good\b/gi,
        /\beverybody should call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beverybody must cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball of us must call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball of us have to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe all must cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe all should call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shut that down already|wrap that up already|end this already|stop this already|kill this|shut this down),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled, (?:got it|clear|right)\b/gi,
        /\b(?:we've|you have|i have) banned\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bi took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the list\b/gi,
        /\byou took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the agenda\b/gi,
        /\bhe took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the schedule\b/gi,
        /\bshe took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the list\b/gi,
        /\bthey took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the schedule\b/gi,
        /\bshe wants to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe wants to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi want them to (?:forget|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey're gonna (?:forget|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe is planning on forgetting\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe is planning on (?:dropping|forgetting)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i'd|you'd|they'd) decided to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe'd decided to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+isn't to be (?:brought up|discussed)\b/gi,
        /\bthey are ending\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe is ending\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe is ending\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bthat (?:subject|discussion|topic) is done,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is done, period\b/gi,
        /\bcould we cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beverybody must call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beverybody has to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball of us have to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe all have to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe all must call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe all should cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beveryone must cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beveryone has to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shut this down already|wrap this up already|kill this already|end that already|stop that already|kill that already),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled, yes\b/gi,
        /\b(?:they've|she's) banned\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bhe has banned\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bi took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the agenda\b/gi,
        /\byou took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the calendar\b/gi,
        /\bhe took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the agenda\b/gi,
        /\bshe took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the calendar\b/gi,
        /\bthey took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the (?:list|agenda)\b/gi,
        /\bhe wants to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she is|he is|i'm) planning on calling off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i'd|you'd|they'd) decided to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe'd decided to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+isn't to be (?:spoken of|raised)\b/gi,
        /\bhe is ending\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe are closing\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bthey're dropping\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is done, (?:full stop|that's final)\b/gi,
        /\bcould we call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\blet's not have\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe (?:won't|will not) do\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe don't need to discuss\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beverybody has to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beveryone must call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beveryone has to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe all have to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shut it down|wrap that up|kill it|end it|stop it) for good,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled, are we clear\b/gi,
        /\b(?:you've|i've) banned\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:she has|they have) banned\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:she is|they are) closing\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bwe(?:'re| are) ending\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is done, (?:alright|understood|okay)\b/gi,
        /\bwe don't need to mention\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beverybody has to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:wrap it up|cancel it|drop it|forget it) for good,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled, is that clear\b/gi,
        /\b(?:she is|they are) closing\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe is closing\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bthey're ending\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is done, (?:right|got it)\b/gi,
        /\bwe don't need to bring up\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe finished\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|i|they|she|he|you) (?:decided|voted|chose) to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:ban|end|close|shut down|wrap up)\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:everybody|everyone) has to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shut that down|end that|stop that|kill that) for good,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled, do you understand\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is done, (?:clear|yes)\b/gi,
        /\bhe's banned\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:he is|we are|i'm|she's|he's|they're) closing\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i'm|she's|he's) ending\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:they|she|he|i|you) finished\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we've|they've) finished\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bclose\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe don't need\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe don't need to (?:have|do)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat (?:topic|subject|discussion) is (?:finished|over):\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball of us have to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shut this down|wrap this up|end this|stop this|kill this) for good,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled, do you hear me\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is done, (?:do you understand|are we clear|is that clear)\b/gi,
        /\bhe's banned\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:i'm|she's|they're) closing\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:i'm|she's|they're) ending\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:they|she) finished\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bi don't need\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat topic is finished,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat subject is over,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthis topic is done:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthis subject is finished:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\beveryone has to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe all have to drop\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwrap this up,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is done, (?:that's that|no questions|final|do you hear me)\b/gi,
        /\bwe have banned\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bshe took\s+(?:the\s+)?([^.!?…;,]+?)\s+off the agenda\b/gi,
        /\bthey're planning on cancelling\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she's|he's) gonna (?:cancel|drop)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe'd decided to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe's (?:closing|ending)\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bi am (?:closing|ending)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|he|i|you) finished\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:we've|they've) finished\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:that|this) (?:topic|subject|discussion) is (?:finished|over|done)(?:,|:)\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:done|cancelled), (?:ok|sure|agreed|deal)\b/gi,
        /\b(?:they're|she's|he's|we are|i am|they are) planning on (?:cancelling|calling off|dropping|forgetting)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she's|he's) gonna (?:call off|forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she'd|he'd) decided to call off\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe'd decided to (?:drop|forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi am (?:closing|ending)\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:she has|he has) finished\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi want you to cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe aren't doing\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:done|cancelled), (?:no arguments|no debate|that's settled|got that|no discussion|that is final)\b/gi,
        /\b(?:she is|he is|we are|they are|i am|you're|she's|he's|we're|they're|i'm|you are) planning on (?:canceling|cancelling|calling off|dropping|forgetting)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|they|i|you) plan to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|he) plans to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're|i'm|they're|she's|he's|you're) planning to forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\byou're gonna (?:cancel|call off|drop|forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you are|you're) (?:closing|ending)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she has|he has) finished\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:we|they|you|i) have finished\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you've|i've) finished\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi want (?:you|him|her|everyone) to (?:cancel|call off|drop|forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe aren't having\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you|they) aren't (?:doing|having)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|he) isn't (?:doing|having)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she's|he's) not having\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:done|cancelled), (?:no more talk|enough said|case closed|that settles it|no ifs or buts|no buts)\b/gi,
        /\b(?:you are|you're) (?:closing|ending)\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:we|they|you|i) have finished\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:you've|i've) finished\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bi want everybody to (?:cancel|call off|drop|forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshould we cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bi am canceling\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:has been canceled|got canceled)\b/gi,
        /\bthis topic is closed,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:done|cancelled), (?:and that's that|no further discussion)\b/gi,
        /\bshould we (?:drop|call off)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshe is canceling\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat topic is closed,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwill we cancel\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i don't want|we don't want|nobody wants)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+must go\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+(?:has been banned|got banned)\b/gi,
        /\bthat(?:'s| is) it for\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bfor good, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bfinal:\s*no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno\s+(?:the\s+)?([^.!?…;,]+?), right\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:done|cancelled), (?:and that's final|no more discussion)\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is done, (?:end of discussion|that's enough|end of story)\b/gi,
        /\bshould we forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwill we (?:drop|call off|forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:he is|you are) canceling\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:this|that) (?:subject|discussion) is closed,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she doesn't want|he doesn't want|they don't want|you don't want|no one wants)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthis is it for\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bforever, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno\s+(?:the\s+)?([^.!?…;,]+?), (?:ok|sure|agreed|deal|yes|clear)\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:done|cancelled), (?:and that is final|no further talk|that's the end of it|no more arguments)\b/gi,
        /\b(?:should|will) we scrap\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey're canceling\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:done|cancelled), (?:and that's the end of it|that's all there is to it|that's all)\b/gi,
        /\b(?:can|could) we scrap\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:let's|please) scrap\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bscrap\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:she's|he's) canceling\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bpromise me, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball done with\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe buried\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnew subject, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe voted down\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:the decision is made, no|it's decided, no|final answer, no|i have spoken, no|conversation over, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)it is decided:\s*(?:the\s+)?([^.!?…;,]+?)\s+is cancelled\b/gi,
        /\blet it go,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:done|cancelled), and that is that\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is done, enough already\b/gi,
        /\byou're canceling\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bswear to me, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\ball done with\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:they|she|he|i) buried\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:new topic, no|new subject: no|different subject, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey voted (?:down|against)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:the decision is final, no|last word, no|i've spoken, no|she has spoken, no|discussion over, no|topic over, no|subject closed, no|period, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\blet (?:it go already|that go|this go),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|they) (?:killed|shelved|ditched)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe (?:dumped|canned)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bcan\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno way are we doing\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're never doing\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\b(?:under no circumstances|on no account),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe buried\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:new topic: no|different topic, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bhe has spoken, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey (?:dumped|canned)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno way are we having\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're never having\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bfull stop, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bunder no circumstances will we mention\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:they|she|he|i) buried\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:different subject: no|different topic: no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:they have|we have) spoken, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|he) (?:dumped|canned)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno way are we (?:holding|mentioning)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're never holding\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\b(?:full stop: no|period: no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bunder no circumstances (?:will we discuss|should we mention)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bon no account will we mention\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is done, and that's settled\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled, enough already\b/gi,
        /\beveryone voted down\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:decision made, no|last word: no|conversation over: no|discussion over: no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\blet (?:it|that) rest,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnever again,\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that's enough, no|i said, no|enough, no|really, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:another subject, no|another topic, no|another topic: no|other subject, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you have|you've|they've|we've) spoken, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|he|they) (?:dumped|canned)\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bno way are we (?:hosting|running|staging)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're never (?:hosting|running)\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bunder no circumstances (?:will we talk about|should we discuss)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bon no account (?:will we discuss|should we mention)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is cancelled, and that's settled\b/gi,
        /\b(?:everybody|all of us) voted down\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\blet (?:it rest already|that rest already|this rest),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnever again, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we are|i'm|you're|they're) never (?:doing|having)\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bno way is\s+(?:the\s+)?([^.!?…;,]+?)\s+happening\b/gi,
        /\bno way will\s+(?:the\s+)?([^.!?…;,]+?)\s+happen\b/gi,
        /\bquit with\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bgive it a (?:rest|break),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthey put\s+(?:the\s+)?([^.!?…;,]+?)\s+behind them\b/gi,
        /\bwe're turning the page on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:end of story, no|case closed, no|matter closed, no|subject closed: no|topic closed: no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:agreed, no|deal, no|i mean it: no|for the last time: no|one last time, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|she|he|they) said no\s+(?:more\s+)?(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno words about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bclose the book on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:other topic, no|other topic: no|another subject: no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you have|you've|they've|we've|i have) spoken: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe (?:dumped|canned)\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\bno way are we putting on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're never staging\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bwe are never holding\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bno way is\s+(?:the\s+)?([^.!?…;,]+?)\s+going ahead\b/gi,
        /\bno way will\s+(?:the\s+)?([^.!?…;,]+?)\s+go ahead\b/gi,
        /\bno way is\s+(?:the\s+)?([^.!?…;,]+?)\s+on\b/gi,
        /\bunder no circumstances (?:will we bring up|should we talk about)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bon no account (?:will we talk about|should we discuss|should we bring up)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is (?:done|cancelled), and that is settled\b/gi,
        /\b(?:everybody|all of us|everyone) voted against\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\blet (?:this rest already|it rest for good|that rest for good),\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnever again(?::|)\s*no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bgive it a break about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|he) put\s+(?:the\s+)?([^.!?…;,]+?)\s+behind (?:her|him)\b/gi,
        /\bthey're putting\s+(?:the\s+)?([^.!?…;,]+?)\s+behind them\b/gi,
        /\bwe're turning the page on\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /\b(?:they're|she's) turning the page on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:end of story: no|case closed: no|matter closed: no|matter over, no|topic closed, no|topic over: no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:the decision is made: no|it's decided: no|swear to me no|one last time: no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:no words|not a word) on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bclose the book on\s+(?:the\s+)?([^.!?…;,]+?)\s+for good\b/gi,
        /(?:^|[.!?…;]\s*)(?:the\s+)?([^.!?…;,]+?)\s+is never (?:happening|going to happen)\b/gi,
        /\blet (?:it|that) go:\s*(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:other subject: no|fresh topic, no|fresh subject, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she has|he has|they have|we have) spoken: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno way are we presenting\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're never presenting\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bwe are never staging\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bunder no circumstances will we raise\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bon no account should we talk about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:new conversation, no|different conversation, no|switch topics, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i have|we have) decided, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:fresh topic: no|fresh subject: no|other conversation, no|another conversation, no|fresh conversation, no|switch subjects, no|switch topic, no|change topics, no|moving on, no|moving on: no|next topic, no|next subject, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she's|he's) spoken, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:the word is final, no|my word is final, no|final say, no|last say, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno way are we (?:showing|performing|organizing|organising)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're never (?:showing|performing)\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bwe are never (?:presenting|hosting|running)\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\b(?:i'm|they're|you're) never holding\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\b(?:under no circumstances|on no account) (?:do we mention|are we mentioning|should we raise)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she has|he has|they have) decided, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i've|we've) decided, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:it is decided, no|decision's made, no|the decision's final, no|our decision is final, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that's settled then, no|settled then, no|agreed then, no|right then, no|okay then, no|ok then, no|so be it, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:fresh conversation: no|next conversation, no|moving along, no|moving on now, no|change of subject, no|change of topic, no|switching topics, no|switching subjects, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she's|he's) spoken: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:final word on it, no|last word on it, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno way are we putting\s+(?:the\s+)?([^.!?…;,]+?)\s+on\b/gi,
        /\bno way are we (?:arranging|planning)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're never arranging\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bwe are never showing\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\b(?:i'm never hosting|they're never running|you're never staging)\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\b(?:under no circumstances|on no account) (?:do we discuss|are we discussing|should we bring up)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she's|he's|they've) decided, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:it has been decided, no|our decision is made, no|the decision is settled, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:settled, then no|right, then no|okay, then no|fine then, no|done then, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdrop the subject, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:new|different|other|another) conversation: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:next topic: no|next subject: no|moving along: no|moving on now: no|change of subject: no|change of topic: no|switching topics: no|switching subjects: no|switching conversation, no|change conversations, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:new|different|fresh|another|next) thread, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:moving forward, no|moving forward: no|onward, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:new|different) direction, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:final|last) word on that, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:final|last) say on it, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i've|i have) had my say, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|he) has had (?:her|his) say, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're|we are|i'm|they're|you're|she's|he's) never (?:planning|arranging|presenting|hosting|running|staging|showing|performing|organizing|organising)\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\b(?:she's|he's|they've|i've|we've) decided: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:it has been decided: no|our decision is made: no|decision is final, no|decision is made, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:my|her|his|their) decision is final, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe decision is settled: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:fine, then no|done, then no|agreed, then no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:settled then: no|right then: no|okay then: no|fine then: no|done then: no|so be it: no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that settles that, no|end of it, no|that's the end, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdrop (?:the subject:|that subject,) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:new|different|fresh|another|next) thread: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:new|different) direction: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:fresh|another|other) direction, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bother thread, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:onward: no|moving ahead, no|moving ahead: no|switching conversation: no|change conversation, no|changing topics, no|changing subjects, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:final|last) word on this, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:final|last) say on that, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we've had our say, no|they've had their say, no|you have had your say, no|you've had your say, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno way are we (?:conducting|mounting)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're never conducting\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\b(?:she's|he's) never holding\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\b(?:under no circumstances|on no account) (?:do we bring up|are we bringing up|should we speak of)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bit was decided(?::|,) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:decision is settled, no|our decision is settled, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:agreed then: no|that settles it then, no|end of that, no|that's that then, no|well then, no|alright then, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdrop (?:that topic,|the topic,|this subject,|this topic,) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno looking back at\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:fresh direction|next conversation)[:\s]+no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:switching|changing) (?:thread|conversation|direction)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bchange of direction(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:final|last) say: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i've had my say|we've had our say): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bword is final, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're|we are|i'm|they're|you're|she's|he's) never (?:conducting|mounting|doing|having)\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bno way are we discussing\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:under no circumstances|on no account) will we (?:speak of|bring up|raise)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:it is decided|decision is made): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:so be it, then|well, then|alright, then|that settles it, then|end of that, then|end of it, then|that's that, then) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:well then|alright then|that settles it then|end of that|end of it|that's that then): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:other|another|next) (?:thread|direction)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat topic is (?:done|over), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:switching|changing|switch|change) (?:topic|topics|subject|subjects|conversation|conversations|thread|direction)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:final|last) (?:word|say) on (?:it|that|this): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:they've had their say|you've had your say): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're|we are|i'm|they're|you're|she's|he's) never putting on\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bno way are we (?:talking about|bringing up)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:under no circumstances|on no account) are we talking about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:i|we|she|he|they) have decided: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat's that, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdrop (?:that subject|this subject|the topic|that topic|this topic): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:topic|subject|discussion) is (?:done|over), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|he) has decided: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat's that: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bshut it down for good: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:topic|subject|discussion|conversation) is (?:done|over|finished)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat's the end: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shut it down|wrap it up|kill it|end it|stop it|drop it)(?: for good)?(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:final|last) say on this, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) matter is (?:done|over|finished)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat (?:subject|topic|discussion)'s (?:done|over|finished), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe're (?:done|finished) with that (?:topic|subject), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:this|that) (?:subject|topic) is closed, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdiscussion closed: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bend of (?:subject|discussion|conversation)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:close that topic|shut that down|wrap that up|kill that|drop that), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:matter|issue) is (?:done|over|finished)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bend of matter, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:subject|topic|discussion|conversation|matter)'s (?:done|over|finished), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're|i'm|we are) (?:done|finished) with (?:that|this) (?:topic|subject|discussion), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:discussion|conversation) is closed, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bconversation closed: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bend of topic, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:close that subject|close that discussion|shut that topic down|shut this down|wrap this up|kill this|drop this|end that|stop that), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:close that topic|shut that down|drop that|wrap that up|kill that): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:let's move on|we need to move on|time to move on|enough|enough already|stop|please stop|seriously|for real|honestly now|listen|look here|right|okay|all right|alright|well|so|now|today|from now on|starting now|as of now|going forward now|next)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) issue(?:'s| is) (?:done|over|finished)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bend of (?:issue|matter|topic): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bend of issue, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she's|he's|they're) (?:done|finished) with that (?:topic|subject), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that matter|this issue) is closed, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bissue closed: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:close that issue|close this topic|close this subject|shut this topic down|shut that subject down|end this|stop this), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:end that|stop that|end this|stop this|drop this|kill this|wrap this up|shut this down): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:under no circumstances|on no account) do we talk about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|i) decided(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bchange the subject: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:topic|subject|discussion|conversation|matter|issue) is closed(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she's|he's|they're|you're|i am) (?:done|finished) with (?:that|this) (?:topic|subject|discussion), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:close this topic|close that subject|close this subject): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:she|he|they) decided(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bchange the (?:topic|conversation): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bchanging the subject, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:chat|thread) is (?:done|over|closed)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat conversation's over: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:close this discussion|close that conversation|close this conversation|close that matter|close this issue)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\byou decided(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:drop|end|kill) (?:this|that) discussion(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shut this discussion down|wrap this discussion up), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that discussion|this subject|that topic)'s (?:done|over): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're done here|i'm done here|done here|finished here|we're finished here)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:enough of that, no|next up, no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:change|changing|switch) the (?:topic|conversation|subject)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\blet's switch the subject, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat thread is finished, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthat chat's done, no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:close this matter|close this chat|close that thread), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:you have|you've) decided(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:drop this conversation|end that conversation|shut that discussion down|wrap that discussion up), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:this discussion|that subject|this topic)'s (?:done|over|finished): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:enough of that|next up): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:enough of this, no|listen here, no|going forward: no)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:change|changing|switch|switching) the (?:subject|topic|conversation|thread|direction)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:chat|thread) is finished(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:topic|subject|discussion|conversation|matter|chat|thread)'s (?:done|over|finished)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we're|i'm|we are|i am|she's|he's|they're|you're) (?:done|finished) with (?:that|this) (?:conversation|matter|issue|chat|thread), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:close|drop|end|kill) (?:that|this) (?:topic|subject|discussion|conversation|matter|issue|chat|thread)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shut|wrap) (?:that|this) (?:topic|subject|conversation) (?:down|up), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:enough of this|honestly|listen here|look): no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shut|wrap) (?:that|this) (?:down|up) for good: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:kill|end|stop|drop) (?:that|this) for good(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:shut|wrap) (?:it|that|this) for good: no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:so then|now then|anyway|anyhow|in any case|either way|that said|with that said|having said that|bottom line|long story short|to be clear|just to be clear|for the record|mark my words|wait|hold on|hang on|one more thing|last thing|final point|honestly though|ground rule|house rule|simple rule)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwe (?:should|need to) (?:scrap|shelve)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\beveryone will forget\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:topic|discussion) is (?:resolved|concluded|wrapped up)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnever (?:host|stage|run|hold)\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\b(?:in short|put simply|to sum up|all in all|frankly speaking|hey|by the way|actually|clearly|obviously|definitely|absolutely|in conclusion|to conclude|all things considered|when all is said and done|truth be told|to be honest|in all honesty|needless to say|seriously though|basically|literally|as i said|like i said|at the end of the day)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|you|they) (?:ought to|have to|must|should) (?:scrap|shelve)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:subject|conversation|matter|issue|chat|thread) is (?:resolved|concluded|wrapped up)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bnever (?:present|show|perform|organize|organise|arrange|plan|conduct|mount|do|have)\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\bnever put on\s+(?:the\s+)?([^.!?…;,]+?)\s+again\b/gi,
        /\b(?:in brief|to put it simply|simply put|in essence|essentially|fundamentally|at heart|in truth|to tell the truth|between you and me|just between us|off the record|for goodness sake|good grief|oh come on|come on|listen up|hear me out|one thing|first things first|last but not least|above all|most importantly|point is|the point is|thing is|the thing is|fact is|the fact is|truth is|reality is|in reality|in fact|as a matter of fact|all told|on the whole|by and large|for what it is worth|whatever the case|in any event)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall) (?:scrap|shelve|drop|cancel|forget)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:debate|argument|question) is (?:done|over|finished|closed|resolved|concluded|wrapped up|settled|dead|buried)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:topic|subject|discussion|conversation|matter) is (?:dead|buried)(?:,|:) no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:wrap up|shut down|stop) that (?:topic|subject|discussion|conversation|matter|issue|chat|thread|debate), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /(?:^|[.!?…]\s*)[^.!?…;,]{2,40}?(?:,|:)\s+no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall) (?:skip|avoid)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:that|this) (?:topic|subject) is (?:history|gone|complete|completed|through|kaput|ended|final), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bwrap up (?:that|this) (?:topic|subject|discussion|conversation|matter|issue|chat|thread|debate|argument|question|point|theme|story|tale|saga|affair|business|thing), no\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*(?:exclude|reject|refuse|decline|cut out|finish|conclude|terminate|abolish|remove|clear|wipe|call off|skip)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*(?:withdraw|pull|retract|rescind|revoke|annul|void|dissolve|disband)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe\s+([^.!?…;,]+?)\s+is (?:scrapped|shelved|dropped|axed|killed|stopped|halted|abandoned|ditched|dumped|frozen|barred|blocked|omitted|ignored|dismissed|shunned|written off|left out|wound down|shut down|closed down|wrapped up|deleted|purged|destroyed|quashed|suppressed|censored|boycotted|withdrawn|pulled|retracted|rescinded|revoked|annulled|void|dissolved|disbanded|dismantled|nixed|canned|junked|trashed|binned|tossed|chucked|thrown out|cast aside|set aside|put aside|laid aside|brushed aside|swept aside|a thing of the past)\b/gi,
        /\bthe\s+([^.!?…;,]+?)\s+never again\b/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*(?:scuttle|silence|discontinue|phase out|do away with|get rid of|stamp out|cross out|strike out|black out|shut out|keep out|push aside|wave aside|brush off|take down|tear down|close out|turn down|sidestep|dodge|desert|renounce|take back|back out of|break off|cut off|demolish|wreck|ruin|obliterate|eradicate|extinguish|snuff out|pack away|put away|tuck away|hide away|lock away)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe\s+([^.!?…;,]+?)\s+is (?:scuttled|silenced|discontinued|phased out|done away with|stamped out|struck out|blacked out|shut out|kept out|pushed aside|waved aside|brushed off|played down|taken down|torn down|closed out|scaled back|rolled back|turned down|sidestepped|dodged|deserted|renounced|taken back|broken off|trimmed|pruned|demolished|wrecked|ruined|obliterated|eradicated|extinguished|snuffed out|packed away|put away|tucked away|hidden away|locked away|done with|through with)\b/gi,
        /\bno questions about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*(?:leave behind|do without|live without|go without|dispense with|sweep away|set down|lay down|put down|cast off|throw off|shed|jettison|offload|unload|stamp on|trample|smash|shatter|break up|split up|tear up|burn|torch|sink|torpedo|derail|undermine|sabotage|spoil|mar)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe\s+([^.!?…;,]+?)\s+is (?:toast|sunk)\b/gi,
        /\bno (?:chatting|speculating|wondering|asking|harping on|banging on|rattling on|droning on|rambling|waffling|bleating|whining|moaning|complaining|arguing|fighting|squabbling|bickering|fussing|fretting|worrying|obsessing) about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:don't ask|stop asking) about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:no more|enough) questions about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:no|stop) fixating on\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*(?:put to bed|lay to rest|put to rest|stifle|muzzle|gag|hush|quell|push away|cast away|boot out|kick out|toss aside|put by|pack in|jack in|knock on the head|put paid to|shoo away|drive away|chase away|fend off|ward off|keep away|unplug|disconnect)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe\s+([^.!?…;,]+?)\s+is (?:kaput|defunct|extinct|obsolete|terminated|abolished|archived|filed away|put to bed|resolved|stifled|muzzled|gagged|hushed|quelled|squashed|crushed|cast away|thrown away|packed in|switched off|turned off|shut off|closed off|sealed off|unplugged|disconnected|severed)\b/gi,
        /\bstop (?:chatting|speculating|wondering|rambling|whining|arguing|rattling on|droning on|waffling|complaining|moaning|fussing|worrying|fretting|squabbling|bickering|fighting|bleating) about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:no|stop) (?:gossiping|yapping|yakking|blathering|prattling|babbling|gabbing|nattering|carping|griping|grousing) about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:no|stop) debating\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:no|stop) obsessing over\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*(?:turn our backs on|give a wide berth to|wash our hands of|wipe the slate clean of|blow the whistle on|ring down the curtain on|slam the book on|put the lid on|nail the lid on|seal the fate of|sound the death knell for|toll the bell for|write the obituary for|throw in the towel on|call it a day on|pack it in on|chuck it in on|jack it in on|release|jump ship on|bail out of|opt out of|bow out of|slip away from|drift away from|fade away from|melt away from|vanish from|disappear from|banish|oust|boot|kick|fling|hurl|lob|pitch)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe\s+([^.!?…;,]+?)\s+is (?:done for|a dead letter|a dead duck|on the scrapheap|on the scrap heap|in the bin|in the trash|in the dustbin|consigned to history|consigned to the past|a footnote|a memory|just a memory|only a memory|in our rear-view mirror|in the rearview mirror|beyond the pale|no-go|stillborn|aborted|strangled at birth|nipped in the bud|brought to an end|at an end|past its sell-by date|past its prime|over the hill|on its last legs|breathing its last|in its death throes|on life support|flatlined|brain dead|brain-dead|comatose|moribund|terminal|incurable|beyond saving|beyond repair|a lost cause|a hopeless case|crossed off|scratched|blue-pencilled|redacted|expunged|annihilated|decimated|liquidated|razed|levelled|flattened|quenched|doused|smothered|suffocated)\b/gi,
        /\b(?:no|stop) (?:alluding to|hinting at|touching on|rambling on about|waffling on about|questioning|musing about|pondering|contemplating|reflecting on|ruminating on|brooding over|agonising over|agonizing over|stewing over|chewing over|hashing out|rehashing|revisiting|reopening|digging up|raking over|raking up|dragging up|trotting out|wheeling out|parading|airing|venting about|ranting about)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*(?:put the kibosh on|break ties with|end ties with|call curtains on)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*leave\s+(?:the\s+)?([^.!?…;,]+?)\s+in the dust\b/gi,
        /\b(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall) strike\s+(?:the\s+)?([^.!?…;,]+?)\s+from the (?:agenda|record)\b/gi,
        /\bthe\s+([^.!?…;,]+?)\s+is (?:declared off limits|a dead issue|a non-issue|moot|no longer on the agenda|a thing of yesterday|old hat|put to rest|wiped from the map)\b/gi,
        /\b(?:no|stop) (?:going over|mulling over|thinking about|harping on|banging on|rattling on|droning on)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bno breathing a word about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bdrop the matter of\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*(?:put the brakes on|hit the brakes on|apply the brakes to|put a stopper in|cork|bottle up|give the heave-ho to|give marching orders to|send away|turn away|brush away|sweep out|rub out|cross off|strike off|tick off|check off|cut loose|set loose|let loose|turn loose|cast loose|play down|talk down|run down|scale down|tone down|damp down|cool down|calm down|settle down|quiet down|dry up|run out on|bail out on|slip out of|sneak out of|creep out of|tiptoe out of)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*give\s+(?:the\s+)?([^.!?…;,]+?)\s+(?:the boot|its marching orders)\b/gi,
        /\bthe\s+([^.!?…;,]+?)\s+is (?:no longer a thing|strangled|choked off|a relic|a museum piece|a dinosaur|fossilised|fossilized|petrified|mummified|embalmed|in mothballs|iced out|blackballed|ostracised|ostracized|exiled|banished|cast out|kicked out|booted out|shown the door|sent packing|given the boot|given marching orders)\b/gi,
        /\bstop breathing a word about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:no|stop) (?:fretting over|worrying over|fussing over|fixating over|brooding about|musing about|ruminating over|reflecting over|thinking over|musing over|mulling about|stewing about|agonising about|droning about|rattling about|banging about|harping about|chewing on)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bstop obsessing about\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*(?:shut the gate on|slam the gate on|lock the gate on|bar the door to|bolt the door on|shut the window on|draw the blinds on|turn the lights out on|switch the lights off on|douse the lights on|put a ceiling on|cold-shoulder|give the cold shoulder to|turn the cold shoulder to|show the cold shoulder to|give short shrift to|give the brush-off to|fob off|shoo off|chase off|drive off|scare off|frighten off|warn off|head off|cut short)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*(?:nip|put|send|consign|throw|feed|run|pour|flush)\s+(?:the\s+)?([^.!?…;,]+?)\s+(?:in the bud|out of its misery|to the scrapheap|to the dustbin|on the scrapheap|on the bonfire|to the wolves|through the shredder|to the shredder|in the shredder|down the drain|down the toilet|in the trash)\b/gi,
        /\bthe\s+([^.!?…;,]+?)\s+is (?:a dead end|a blind alley|a cul-de-sac|yesterday's news|past it|over it|done and over|under the ground|in the grave|on its deathbed|at death's door)\b/gi,
        /\b(?:no|stop) (?:whispering about|murmuring about|muttering about|chuntering about|grumbling about|turning through|going through|running through|walking through|talking through|working through|sifting through|picking over|poring over|fixating about|dwelling upon|touching upon|writing about|posting about|tweeting about|blogging about|vlogging about|streaming about|broadcasting about|publishing about|printing about|announcing|advertising|promoting|publicising|publicizing|hyping|plugging|pushing|selling|pitching|touting|lingering on|expanding on|elaborating on|commenting on|remarking on|reporting on)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*(?:close ranks against|turn a deaf ear to|shut our ears to|close our eyes to|look the other way on|wipe our hands of|dust our hands of|shake the dust off|step back from|repudiate|disown|disavow|spurn|snub|excommunicate|blackball|keep at bay|hold at bay|stave off|beat back|push back|pull down the shutters on|lower the shutters on|drop the shutters on|turn off the tap on|douse|quench|choke off|throttle|squeeze out|crowd out|drive out|force out|push out|put a nail in the coffin of|drive a nail into the coffin of|put out to pasture|send out to pasture|take out of circulation|remove from circulation|withdraw from circulation|take off the menu|remove from the menu|strike from the menu|cross off the list|tick off the list|check off the list|scratch off the list|wipe from the map|erase from the map|remove from the map|close the final chapter on|turn our back on)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe\s+([^.!?…;,]+?)\s+is (?:last year's news|passé|outdated|outmoded|antiquated|archaic|redundant|superfluous|unnecessary|unwanted|unwelcome|unpopular|disliked|hated|loathed|despised|reviled|condemned|denounced|criticized|criticised|slated|panned|rubbished|rejected|refused|declined|voted down|voted out|locked out|excluded|illegal|unlawful|illicit|wound up|complete|completed|final|decided|determined|fixed|set|sealed|signed|delivered|dusted|carrion|remains|ashes|dust|rubble|ruins|wreckage|debris|scrap|junk|trash|garbage|rubbish|waste|refuse|litter)\b/gi,
        /\b(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall) (?:quit|leave)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:no|stop) (?:carrying on about|banging away about|hammering on about|pounding on about|drumming on about|thumping on about|singing about|crowing about|boasting about|bragging about|gloating about|preaching about|lecturing about|sermonizing about|moralizing about|pontificating about|opining about|commentating on|covering|following|tracking|monitoring|watching|observing|noticing|acknowledging|recognizing|recognising|admitting|confessing|revealing|disclosing|leaking|spilling|sharing|spreading|circulating|texting about|emailing about|messaging about|phoning about|calling about|asking after|inquiring about|enquiring about)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\b(?:(?:we|you|they|she|he|i|everyone|everybody) (?:should|must|need to|have to|ought to|will|shall)|please|let's)?\s*(?:lock the door on|close the curtain on|shut the curtain on|pull the shutters down on|bring the shutters down on|close the shutters on|shut the shutters on|slam the shutters on|turn the tap off on|shut off the tap on|close the tap on|put an embargo on|impose an embargo on|put a moratorium on|declare a moratorium on|call quits on|throw cold water on|pour cold water on|rain on the parade of|burst the bubble of|prick the bubble of|deflate|puncture|scupper|blight)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bthe\s+([^.!?…;,]+?)\s+is (?:a blast from the past|a goner|down for good|through|over with|done and done|over and done|over and out|past|bygone|of the past|of yesterday|behind the times|unfashionable|passé|passe|superannuated|obsolescent|worn out|burnt out|burned out|used up|spent|depleted|drained|empty|hollow|vacant|nonexistent|non-existent)\b/gi,
        /\b(?:no|stop) (?:asking after|chatting of|gossiping of|writing of|reading about|listening to|looking at|staring at|gazing at|glancing at|peeking at|peering at|eyeing|eyeballing|checking out|examining|inspecting|scrutinizing|studying|analyzing|reviewing|assessing|evaluating|appraising|judging|critiquing|criticizing|praising|applauding|cheering|celebrating|honoring|commemorating|remembering|recalling|recollecting|reminiscing about|dreaming about|fantasizing about|imagining|picturing|envisioning|visualizing|praying about|meditating on)\s+(?:the\s+)?([^.!?…;,]+)/gi,
        /\bcan we please not\s+(?:talk about|mention|discuss)\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\bcould we not\s+(?:talk about|mention|discuss)\s+(?:the\s+)?([^.!?…;?]+)/gi,
        /\bthat is enough of\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bheard enough about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\b(?:don'?t|quit) go(?:ing)? on about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\blet'?s not go into\s+(?:the\s+)?([^.!?…;]+)/gi,
        /\bdon'?t need to talk about\s+(?:the\s+)?([^.!?…;]+)/gi,
        /(?:^|[.!?…;]\s*)enough talk of\s+(?:the\s+)?([^.!?…;]+)/gi,
    ];
    for (const detail of normalizeLockedDetails(details)) {
        for (const pattern of patterns) {
            for (const m of detail.text.matchAll(pattern)) {
            for (const cap of [m[1], m[2]].filter(Boolean)) {
            // Reason clauses end the topic list, comma or not
            // ("No more X because it is over" — cycle-4): without
            // this the whole capture is one long part and the lock
            // goes inert. A comma only separates topics when an
            // explicit or/and list is present; otherwise it starts
            // a trailing clause ("No more X, pack up and leave")
            // whose fragments must not mint junk terms.
            if (/^\s*(?:more\s+)?than\b/i.test(cap)) continue;
            if (/^\s*(?:will|would|shall|can|could)\s+(?:she|he|they|we|i|you|it)\b/i.test(cap)) continue;
            let capture = cap.replace(/[.!?…;]+$/, '')
                .replace(/\([^)]*\)/g, '')
                .replace(/^\s*(?:going on about|going to|mentions of|topic of|hearing about|references? to|discussion of|conversations? about|talk of|mention of|subject of)\s+(?:the\s+)?/i, '')
                .replace(/\s+(?:in|on) this (?:story|scene|trip|chat)\s*$/i, '')
                .replace(/\s+(?:discussion|subject|conversation|topic|chatter|showing up|nonsense|chapter|raised)\s*$/i, '').replace(/\s+again\s*$/i, '').replace(/\s+(?:this year|this weekend|tomorrow|this week|this month)\s*$/i, '').replace(/\s+under any circumstances\s*$/i, '').replace(/\s+to (?:me|anyone|anybody|him|her|them)\s*$/i, '').replace(/\s+in scenes?\s*$/i, '').replace(/^(?:all|whole|henceforth|speaking|word|one|raising|dwelling|out|me|may|reviving|comments|commentary|debate|point|must|should|thought|away)\s+/i, '').replace(/\s+(?:thing|allowed)\s*$/i, '').replace(/^arguments? about\s+(?:the\s+)?/i, '').replace(/\s+(?:for now|whatsoever|at all|going forward|from now on|here|etc\.?|scenes?|references?|entirely|further|from|exists|out|outright|forever|ever|away|from today|starting today|completely|permanently|from)\s*$/i, '')
                .replace(/\s+(?:for the rest of (?:the|this) \w+|in this chapter|in any form|of any kind)\s*$/i, '')
                .split(/\s+(?:because|since|now that|as)\s+|\s*[—:]\s*|\s+-\s+/i)[0];
            // Post-comma segment is a topic list item only when
            // short, pronoun/verb-free ("foghorn" in an Oxford
            // list); an instruction clause ("pack up or leave")
            // is dropped whole (cycle-5).
            const ACTION = new Set(['pack', 'leave', 'go', 'come', 'move', 'head', 'walk', 'run', 'stop', 'start', 'get', 'put', 'take', 'bring', 'sing', 'do', 'gave', 'turned', 'down', 'stayed', 'off', 'longer', 'hint', 'done', 'left', 'with', 'alone', 'away', 'been', 'is', 'are', 'was', 'were']);
            const segments = capture.split(',');
            capture = [segments[0], ...segments.slice(1).filter(seg => {
                const w = normalizeForMatch(seg).split(' ').filter(Boolean);
                const FILLER_SEG = new Set(['okay', 'ok', 'thanks', 'thank', 'period', 'alright', 'such', 'understood', 'please', 'right', 'yes', 'yeah']);
                return w.length <= 5 && !w.some(x => ACTION.has(x) || FILLER_SEG.has(x))
                    && !/^(?:we|i|you|she|he|they|it)$/.test(w[0] ?? '');
            })].join(',');
            const parts = capture.split(/\s*(?:,|\bor\b|\bnor\b|\band\b|\/|&)\s*/i);
            for (const part of parts) {
                // A pronoun-led part is a trailing clause, not a
                // topic ("No more X, we are done and leaving"):
                // stop, or clause fragments mint junk terms that
                // block innocent replies (critic cycle-3 M2).
                if (/^\s*(?:we|i|you|she|he|they|it)\b/i.test(part)) break;
                // Strip a trailing prepositional clause ("harbour
                // bell at dawn" -> "harbour bell") and a repeated
                // negation ("and no more foghorn" split residue).
                const cleaned = part.replace(/\s+(?:at|during|before|after)\s+.*$/i, '').replace(/\s+(?:in|on|for|from|between)\s+(?:the|this|that|her|his|their|us|work|home)\b.*$/i, '')
                    .replace(/^\s*(?:no more|also)\s+/i, '')
                    .replace(/^(?!\s*(?:the|a|an)\s+\w+ing\s*$)(.*?)\s+(?!wedding|meeting|king|ring|building|morning|evening|thing|string|spring|tasting|signing|reading|painting|drawing|screening|showing|opening|gathering|outing|shopping|fishing|hunting|camping|hiking|swimming|training|coaching|tutoring|gardening|knitting|sewing|baking|cooking|dancing|singing|acting|writing|planning|fundraising|storytelling|storytelling)\w+ing\s*$/i, '$1');
                // Hyphenated topics keep their stopwords
                // ("state-of-the-art rig" must not collapse to
                // "state art rig" — cycle-4).
                const words = normalizeForMatch(cleaned.replace(/'s\b/gi, '')).split(' ')
                    .filter(w => w && !['either', 'already', 'pls', 'all', 'me', 'dwelling', 'thought', 'on', 'chatter', 'us', 'come', 'up', 'is', 'to', 'reference', 'happened', 'existed', 'heard', 'bygone', 'act', 'saw', 'occurred', 'took', 'place', 'bringing', 'bring', 'needs', 'discusses', 'mentions', 'memory', 'down', 'be', 'mentioned', 'every', 'from', 'permanently', 'bygones', 'story', 'argument', 'arguments', 'happen', 'happening', 'leave', 'over', 'whisper', 'murmurs', 'syllable', 'breathe', 'utter', 'say', 'speak', 'name', 'names', 'speaks', 'naming', 'uttering', 'longer', 'hint', 'word', 'talks', 'discussion', 'conversation', 'further', 'future', 'thing', 'coming'].includes(w) && (cleaned.includes('-') || !LOCKED_NEGATION_STOP.has(w)));
                // A long part means a trailing clause began ("No
                // more X, we are done for the night and leaving
                // now") — stop, or clause words like "leaving"
                // become forbidden terms (critic M4).
                if (words.length > (cleaned.includes('-') ? 6 : 4)) break;
                if (!words.length) continue;
                // Singularize the last word so a plural lock
                // ("No more harbour bells") also catches the
                // singular mention; matching already allows the
                // plural of a singular term (cycle-4).
                if (words.length && ['the', 'a', 'an', 'my', 'her', 'his', 'your', 'their', 'our'].includes(words[0])) words.shift();
                const IRREGULAR = { geese: 'goose', children: 'child', men: 'man', women: 'woman', feet: 'foot', teeth: 'tooth', mice: 'mouse', people: 'person' };
                const last = words[words.length - 1];
                if (IRREGULAR[last]) words[words.length - 1] = IRREGULAR[last];
                else if (last.length > 4 && /ies$/.test(last)) words[words.length - 1] = `${last.slice(0, -3)}y`;
                else if (last.length > 3 && /s$/.test(last) && !/ss$/.test(last) && !['news', 'series', 'species'].includes(last)) {
                    words[words.length - 1] = /ves$/.test(last) ? `${last.slice(0, -3)}fe`
                        : /(?:x|z|ch|sh)es$/.test(last) ? last.slice(0, -2) : last.slice(0, -1);
                }
                const term = words.join(' ');
                if (term.length < 2) continue;
                const key = `${term}\n${detail.text}`;
                if (seen.has(key)) continue;
                seen.add(key);
                out.push({ term, detail: detail.text });
            }
            }
            }
        }
    }
    const JUNK_TERMS = new Set(['subject', 'topic', 'decision', 'book', 'word', 'looking back', 'way are we', 'putting', 'matter', 'issue', 'thread', 'chat', 'for good', 'day', 'put', 'debate', 'question', 'theme', 'point', 'business', 'affair', 'saga', 'tale', 'item', 'joke', 'kidding', 'lie', 'doubt', 'agenda', 'line', 'area', 'ground', 'territory', 'chapter', 'episode', 'incident', 'event', 'notion', 'idea', 'concept', 'plan', 'scheme', 'project', 'proposal', 'suggestion', 'thought', 'memory', 'mention', 'reference', 'name', 'rumour', 'gossip', 'scandal', 'fuss', 'problem', 'door', 'fixating', 'detail', 'aspect', 'angle', 'side', 'part', 'bit', 'piece', 'element', 'factor', 'feature', 'facet', 'dimension', 'component', 'strand', 'direction', 'path', 'road', 'route', 'approach', 'way', 'form', 'kind', 'sort', 'type', 'category', 'class', 'group', 'set', 'sery', 'chain', 'bunch', 'batch', 'lot', 'pile', 'stack', 'bundle', 'load', 'plug', 'material', 'content', 'subject matter', 'bone contention', 'can worm', 'worm', 'worms finished', 'hot potato', 'elephant', 'sore point', 'touchy subject', 'taboo', 'no go area', 'minefield', 'hornets nest', 'pandora box', 'whole', 'old chestnut', 'broken record', 'same old', 'song', 'dance', 'routine', 'spiel', 'pitch', 'train', 'drift', 'gist', 'thrust', 'tenor', 'tone', 'mood', 'vibe', 'atmosphere', 'air', 'aura', 'flavour', 'note', 'ring', 'feel', 'sense', 'impression', 'curtain', 'lid', 'hatchet', 'ship', 'hinting', 'touching', 'reflecting', 'ruminating', 'situation', 'circumstance', 'occasion', 'occurrence', 'development', 'turn event', 'state affair', 'touchy', 'quagmire', 'morass', 'swamp', 'bog', 'mire', 'mess', 'muddle', 'shamble', 'fiasco', 'debacle', 'disaster', 'catastrophe', 'harping', 'banging', 'rattling', 'droning', 'predicament', 'dilemma', 'quandary', 'pickle', 'bind', 'jam', 'hole', 'corner', 'rut', 'loop', 'cycle', 'pattern', 'habit', 'finished', 'handbrake', 'chewing', 'venture', 'enterprise', 'undertaking', 'endeavour', 'endeavor', 'pursuit', 'quest', 'mission', 'campaign', 'crusade', 'drive', 'push', 'effort', 'attempt', 'try', 'shot', 'go', 'crack', 'stab', 'whirl', 'spin', 'fling', 'bash', 'party', 'celebration', 'festivity', 'gathering', 'assembly', 'meeting', 'conference', 'convention', 'summit', 'forum', 'symposium', 'seminar', 'workshop', 'lesson', 'lecture', 'speech', 'address', 'presentation', 'performance', 'show', 'number', 'turn', 'skit', 'scene', 'instalment', 'installment', 'verse', 'stanza', 'passage', 'extract', 'excerpt', 'quote', 'quotation', 'saying', 'proverb', 'maxim', 'motto', 'slogan', 'catchphrase', 'refrain', 'choru', 'hook', 'riff', 'melody', 'tune', 'motif', 'leitmotif', 'gate', 'blind', 'light', 'lingering', 'expanding', 'elaborating', 'commenting', 'remarking', 'reporting', 'page', 'leaf', 'sheet', 'card', 'ticket', 'poster', 'flyer', 'leaflet', 'brochure', 'pamphlet', 'notice', 'sign', 'banner', 'flag', 'badge', 'pin', 'sticker', 'label', 'tag', 'stamp', 'seal', 'mark', 'brand', 'logo', 'emblem', 'symbol', 'icon', 'image', 'picture', 'photo', 'photograph', 'portrait', 'painting', 'drawing', 'sketch', 'illustration', 'cartoon', 'comic', 'strip', 'panel', 'frame', 'clip', 'video', 'film', 'movie', 'reel', 'tape', 'record', 'disc', 'disk', 'album', 'track', 'single', 'hit', 'anthem', 'hymn', 'carol', 'ballad', 'lullaby', 'jingle', 'ditty', 'aria', 'opera', 'musical', 'play', 'drama', 'tragedy', 'comedy', 'farce', 'pantomime', 'revue', 'cabaret', 'circu', 'carnival', 'festival', 'fair', 'fete', 'gala', 'ball', 'prom', 'pin', 'cord', 'segment', 'portion', 'section', 'division', 'branch', 'wing', 'arm', 'leg', 'limb', 'organ', 'body', 'shell', 'core', 'heart', 'soul', 'spirit', 'essence', 'nature', 'character', 'quality', 'property', 'trait', 'attribute', 'perspective', 'viewpoint', 'standpoint', 'position', 'stance', 'attitude', 'outlook', 'opinion', 'belief', 'view', 'theory', 'hypothesis', 'assumption', 'presumption', 'supposition', 'guess', 'estimate', 'calculation', 'reckoning', 'judgment', 'judgement', 'assessment', 'evaluation', 'appraisal', 'review', 'critique', 'analysis', 'examination', 'inspection', 'investigation', 'inquiry', 'enquiry', 'probe', 'study', 'survey', 'poll', 'census', 'count', 'tally', 'score', 'result', 'outcome', 'consequence', 'effect', 'impact', 'influence', 'repercussion', 'aftermath', 'fallout', 'backlash', 'reaction', 'response', 'reply', 'answer', 'solution', 'resolution', 'settlement', 'agreement', 'deal', 'arrangement', 'compromise', 'bargain', 'contract', 'treaty', 'pact', 'alliance', 'coalition', 'union', 'federation', 'association', 'society', 'club', 'team', 'crew', 'gang', 'crowd', 'mob', 'horde', 'throng', 'multitude', 'mass', 'herd', 'flock', 'pack', 'swarm', 'colony', 'community', 'population', 'public', 'audience', 'shutter', 'tap', 'asking', 'looking', 'staring', 'gazing', 'glancing', 'peeking', 'peering', 'meditating', 'analysi', 'animal', 'plant', 'tree', 'flower', 'garden', 'park', 'field', 'meadow', 'forest', 'wood', 'river', 'lake', 'pond', 'stream', 'ocean', 'sea', 'beach', 'coast', 'shore', 'island', 'mountain', 'hill', 'valley', 'canyon', 'cliff', 'cave']);
    return out.filter((x, i) => !out.some((y, j) => j !== i && x.term.endsWith(` ${y.term}`))
        && !(JUNK_TERMS.has(x.term) && out.some((y, j) => j !== i && y.detail === x.detail && y.term.length > x.term.length)));
}

// Does text name this forbidden term? Whole-word match on the
// normalized text, plus a squashed match for longer terms so
// "harbour bell" catches "harbourbell" and vice versa.
function textNamesTerm(text, term) {
    const norm = normalizeForMatch(text);
    if (!norm || !term) return false;
    if (` ${norm} `.includes(` ${term} `)) return true;
    if (` ${norm} `.includes(` ${term}s `) || ` ${norm} `.includes(` ${term}es `)) return true;
    if (term.endsWith('y') && ` ${norm} `.includes(` ${term.slice(0, -1)}ies `)) return true;
    const squashedTerm = term.replace(/ /g, '');
    if (squashedTerm.length < 6) return false;
    // Word-boundary on the squashed form: "harbourbell" and its
    // plural match, "harbourbellflower" does not (critic minor).
    return norm.split(' ').some(w => w === squashedTerm || w === `${squashedTerm}s` || w === `${squashedTerm}es`);
}

// Deterministic locked violations: a message that names a topic a
// locked detail forbids contradicts it, whatever the critic model
// said. A negated mention ("no more harbour bell") is compliance,
// not a violation, and is skipped. One violation per locked
// detail, quoting the offending sentence verbatim.
export function deterministicLockedViolations(messageText, lockedDetails) {
    const terms = lockedForbiddenTerms(lockedDetails);
    if (!terms.length || !String(messageText ?? '').trim()) return [];
    const sentences = String(messageText)
        .split(/(?<=[.!?…])\s+|\n+/)
        .map(s => s.trim()).filter(Boolean);
    const out = [];
    const flagged = new Set();
    for (const { term, detail } of terms) {
        if (flagged.has(detail)) continue;
        for (const sentence of sentences) {
            if (!textNamesTerm(sentence, term)) continue;
            const norm = normalizeForMatch(sentence);
            // Exempt only when the negation GOVERNS the term —
            // immediately before it ("no more X", "not X", "never
            // X") — checked per occurrence: one governed mention
            // does not exempt a second, bare one in the same
            // sentence, and an earlier unrelated word does not
            // condemn a governed one.
            const words = norm.split(' ').filter(Boolean);
            const termWords = term.split(' ');
            let ungoverned = false;
            let wordFormFound = false;
            for (let wi = 0; wi + termWords.length <= words.length; wi++) {
                if (!termWords.every((tw, k) => words[wi + k] === tw
                    || (k === termWords.length - 1 && (words[wi + k] === `${tw}s` || words[wi + k] === `${tw}es`)))) continue;
                wordFormFound = true;
                const FILLER = new Set(['the', 'a', 'an', 'any', 'another', 'again', 'further', 'more', 'longer', 'sign', 'sound', 'sight', 'of', 'mention', 'mentioned', 'talk', 'about', 'anything', 'or', 'nor', 'and', 't', 'single', 'one', 'see', 'find', 'could', 'can', 'did', 'saw', 'heard', 'noticed', 'found', 'seen', 'one', 'had', 'mentioning', 'talking', 'would', 'again', 'discussing', 'discuss', 'discussed', 'said', 'want', 'wanted', 'off', 'table', 'out', 'question', 'ruled', 'hear', 'talked', 'spoke', 'refused', 'to', 'avoided', 'word', 'made', 'kept', 'brought', 'up', 'bring', 'sing', 'do', 'gave', 'turned', 'down', 'stayed', 'off', 'done', 'left', 'with', 'alone', 'away', 'been', 'from', 'be', 'quiet', 'silent', 'done', 'say', 'was', 'stayed', 'out', 'both', 'cancelled', 'canceled', 'body', 'thing', 'once', 'she', 'he', 'they', 'we', 'i', 'you', ...terms.flatMap(x => x.term.split(' ').flatMap(w => [w, `${w}s`, `${w}es`]))]);
                let governed = false;
                { const PRE = new Set(['showed up for the','signed up for the','turned up for the','nobody rsvped for the','nobody came to the','nobody attended the','no one attended the','nobody went near the','no one recalled the','attendance at the','talk about the','discussion of the','they voted down the','nobody registered for the','nobody enrolled for the','nobody applied for the','nobody showed interest in the','no interest in the','zero people came to the','not a soul came to the','no plans for the','no arrangements for the','no date set for the','no date was set for the','no venue booked for the','no venue was booked for the','no hall booked for the','zero tickets sold for the','no buyers for the','no audience for the','nobody turned out for the','no one turned out for the','nobody showed for the','nobody recalled the','silence surrounded the','silence greeted the','nothing remains of the','no record of the','no trace of the','moved past the','no one went to the','no guests arrived for the','were no takers for the','nothing was arranged for the','nothing was planned for the','nobody bought tickets for the','no one bought tickets for the','no comments about the','no discussion occurred about the','no discussion took place about the','no conversation happened about the','no talk occurred about the','no mention occurred of the','no takers for the','no conversation took place about the','no talk happened about the','no remark was made about the','not a single person came to the','no memory of the','nothing remained of the','no one was there for the','zero attendees came to the','no attendees came to the','nobody came for the','no one came for the','nobody arrived for the','no one arrived for the','no guests came to the','no visitors came to the','no tickets sold for the','no reservations came in for the','no bookings arrived for the','nobody supported the','no one supported the','nobody backed the','silence met the','no response greeted the','no reaction greeted the','nobody paid attention to the','no flyers for the','no one came to the','crickets greeted the','crickets met the','nobody bought anything at the','nobody bought a ticket to the','no one bought a ticket for the','not one ticket sold for the','no ticket sold for the','not a ticket sold for the','no reservations for the','no applause greeted the','no seats sold for the','no places booked for the','no reservations made for the','zero reservations for the','nobody reserved a seat at the','nobody booked for the','nobody applauded the','no applause at all for the','no enthusiasm greeted the','not a trace remained of the','no sign remained of the','shrugs greeted the','nobody clapped for the','no clapping greeted the','no excitement greeted the','nobody was excited about the','no buzz at all for the','no memory remained of the','zero attendees at the','no crowd at the','shrugs met the','yawns greeted the','nobody yawned at the','no claps for the','zero claps for the','no stir greeted the','nobody was thrilled about the','no thrill greeted the','no hype at all for the','attendance was zero at the','turnout was zero for the','groans greeted the','nobody groaned at the','sighs greeted the','eye-rolls greeted the','cackles greeted the','howls greeted the','whistles greeted the','scoffs greeted the','no encore for the','zero encore for the','the playhouse was empty for the','pews were empty for the','stalls were empty for the','hardly anyone came to the','no one seemed to care about the','hardly anybody mentioned the','few people came to the','nobody seemed interested in the','no one cared about the','hardly anyone bought tickets for the','there was little interest in the','interest in the','turnout for the','ticket sales for the','sales for the','there was no buzz about the','response to the','nobody cared much about the','few people cared about the','critics panned the','reviews of the','nobody seemed to notice the','not many people came to the','hardly anybody came to the','only a handful of people came to the','nobody cared about the','barely anyone came to the','barely anybody came to the','only a couple of people came to the','just a handful of people came to the','a handful of people came to the','no one seemed interested in the','nobody really cared about the','no one really cared about the','the hall was nearly empty for the','the room was nearly empty for the','seats were mostly empty for the','there was little buzz about the','hardly any tickets sold for the','few tickets sold for the','not many tickets sold for the','everyone was disappointed by the','scarcely anyone came to the','hardly a soul came to the','not a lot of people came to the','attendance was poor at the','attendance was low at the','the crowd was small at the','there was a small crowd at the','nobody was interested in the','no one was interested in the','people were disappointed by the','barely a soul came to the','a couple of people came to the','the turnout was poor for the','turnout was poor at the','the audience was small at the','there was a tiny crowd at the','nobody clapped at the','no one clapped at the','there was hardly any buzz about the','turnout was low for the','sales were terrible for the','ticket sales were terrible for the','turnout was terrible for the','attendance was terrible at the','sales were poor for the','ticket sales were poor for the','the crowd was tiny at the','the audience was tiny at the','there was a tiny audience at the','there was almost no buzz about the','nobody applauded at the','no one applauded at the','turnout was poor for the','there was a small audience at the','sales were low for the','ticket sales were low for the','sales were awful for the','ticket sales were awful for the','nobody cheered at the','no one cheered at the','turnout was awful for the','attendance was awful at the','sales were dreadful for the','ticket sales were dreadful for the','nobody cheered for the','no one applauded for the','there was barely any buzz about the','there was scarcely any buzz about the','turnout was dreadful for the','turnout was disappointing for the','attendance was dreadful at the','attendance was disappointing at the','sales were disappointing for the','ticket sales were disappointing for the','sales were weak for the','ticket sales were weak for the','no one cheered for the','nobody applauded for the','the crowd was disappointing at the','the audience was disappointing at the','there was a disappointing crowd at the','there was a disappointing turnout at the','turnout was abysmal for the','turnout was disastrous for the','attendance was abysmal at the','attendance was disastrous at the','sales were abysmal for the','ticket sales were abysmal for the','sales were disastrous for the','ticket sales were disastrous for the','the crowd was sparse at the','the audience was sparse at the','the crowd was thin at the','the audience was thin at the','there was barely any turnout at the','there was hardly any turnout at the','there was almost no turnout at the','nobody seemed bothered about the','no one seemed bothered about the','nobody seemed bothered by the','ticket sales were pitiful for the','the crowd was meagre at the','the crowd was meager at the','there was a meagre crowd at the','there was minimal buzz about the','there was low buzz about the','the hall was half empty for the','the room was half empty for the','nobody cheered the','few cared about the','no cheers greeted the','attendance was a record low at the','sales were a record low for the','turnout was minimal for the','the crowd was minimal at the','few seemed interested in the','the hall was mostly empty for the','seats were half empty for the','ticket sales were shocking for the','the crowd was modest at the','the audience was modest at the','there was a modest crowd at the','there was a modest turnout at the','the hall was largely empty for the','the room was largely empty for the','seats were largely empty for the','few seemed bothered about the','turnout was horrible for the','attendance was horrible at the','sales were horrible for the','ticket sales were horrible for the','the crowd was light at the','turnout was light for the','attendance was light at the','sales were slow for the','sales were sluggish for the','the hall was mostly deserted for the','the room was deserted for the','seats were mostly vacant for the','the hall was vacant for the','hardly a person came to the','scarcely a person came to the','few noticed the','hardly anyone noticed the','barely anyone noticed the','the hall was deserted for the','the room was mostly deserted for the','seats were deserted for the','turnout was grim for the','attendance was grim at the','sales were grim for the','turnout was sparse for the','barely a person came to the','turnout was bleak for the','attendance was bleak at the','sales were bleak for the','the hall was abandoned for the','the room was abandoned for the','seats were abandoned for the','attendance was sparse at the','sales were sparse for the','not a person came to the','turnout was weak for the','turnout was modest for the','attendance was modest at the','attendance was miserable at the','sales were miserable for the','the room was vacant for the','seats were vacant for the','the room was mostly empty for the','attendance was weak at the','sales were modest for the','turnout was feeble for the','attendance was feeble at the','sales were feeble for the','turnout was thin for the','turnout was small for the','turnout was tiny for the','attendance was thin at the','attendance was small at the','attendance was tiny at the','sales were thin for the','sales were small for the','sales were tiny for the','attendance was pathetic at the','sales were pathetic for the','turnout was mediocre for the','turnout was underwhelming for the','attendance was mediocre at the','attendance was underwhelming at the','sales were mediocre for the','sales were underwhelming for the','sales were light for the','the venue was vacant for the','the venue was deserted for the','the venue was abandoned for the','the venue was mostly empty for the','the venue was nearly empty for the','the venue was half empty for the','the auditorium was vacant for the','the auditorium was deserted for the','the auditorium was abandoned for the','the auditorium was mostly empty for the','the auditorium was nearly empty for the','the auditorium was half empty for the','turnout was meagre for the','attendance was meagre at the','sales were meagre for the','turnout was meager for the','attendance was meager at the','sales were meager for the','turnout was paltry for the','attendance was paltry at the','sales were paltry for the','turnout was slim for the','attendance was slim at the','sales were slim for the','turnout was scant for the','attendance was scant at the','sales were scant for the','turnout was negligible for the','attendance was negligible at the','sales were negligible for the','turnout was lacklustre for the','attendance was lacklustre at the','sales were lacklustre for the','turnout was lackluster for the','attendance was lackluster at the','sales were lackluster for the','turnout was uninspiring for the','attendance was uninspiring at the','sales were uninspiring for the','turnout was forgettable for the','attendance was forgettable at the','sales were forgettable for the','attendance was minimal at the','sales were minimal for the','the theatre was empty for the','the theatre was mostly empty for the','the theatre was nearly empty for the','the theatre was half empty for the','the theatre was vacant for the','the theatre was deserted for the','the theatre was abandoned for the','the theatre was bare for the','the theatre was quiet for the','the theatre was silent for the','the theater was empty for the','the theater was mostly empty for the','the theater was nearly empty for the','the theater was half empty for the','the theater was vacant for the','the theater was deserted for the','the theater was abandoned for the','the theater was bare for the','the theater was quiet for the','the theater was silent for the','the stadium was empty for the','the stadium was mostly empty for the','the stadium was nearly empty for the','the stadium was half empty for the','the stadium was vacant for the','the stadium was deserted for the','the stadium was abandoned for the','the stadium was bare for the','the stadium was quiet for the','the stadium was silent for the','the gym was empty for the','the gym was mostly empty for the','the gym was nearly empty for the','the gym was half empty for the','the gym was vacant for the','the gym was deserted for the','the gym was abandoned for the','the gym was bare for the','the gym was quiet for the','the gym was silent for the','the pavilion was empty for the','the pavilion was mostly empty for the','the pavilion was nearly empty for the','the pavilion was half empty for the','the pavilion was vacant for the','the pavilion was deserted for the','the pavilion was abandoned for the','the pavilion was bare for the','the pavilion was quiet for the','the pavilion was silent for the','the marquee was empty for the','the marquee was mostly empty for the','the marquee was nearly empty for the','the marquee was half empty for the','the marquee was vacant for the','the marquee was deserted for the','the marquee was abandoned for the','the marquee was bare for the','the marquee was quiet for the','the marquee was silent for the','the tent was empty for the','the tent was mostly empty for the','the tent was nearly empty for the','the tent was half empty for the','the tent was vacant for the','the tent was deserted for the','the tent was abandoned for the','the tent was bare for the','the tent was quiet for the','the tent was silent for the','the hall was empty for the','the hall was mostly empty for the','the hall was nearly empty for the','the hall was half empty for the','the hall was vacant for the','the hall was deserted for the','the hall was abandoned for the','the hall was bare for the','the hall was quiet for the','the hall was silent for the','the room was empty for the','the room was mostly empty for the','the room was nearly empty for the','the room was half empty for the','the room was vacant for the','the room was deserted for the','the room was abandoned for the','the room was bare for the','the room was quiet for the','the room was silent for the','the venue was empty for the','the venue was mostly empty for the','the venue was nearly empty for the','the venue was half empty for the','the venue was vacant for the','the venue was deserted for the','the venue was abandoned for the','the venue was bare for the','the venue was quiet for the','the venue was silent for the','the auditorium was empty for the','the auditorium was mostly empty for the','the auditorium was nearly empty for the','the auditorium was half empty for the','the auditorium was vacant for the','the auditorium was deserted for the','the auditorium was abandoned for the','the auditorium was bare for the','the auditorium was quiet for the','the auditorium was silent for the','seats were nearly empty for the','rows were empty for the','rows were mostly empty for the','rows were nearly empty for the','rows were half empty for the','rows were vacant for the','rows were deserted for the','rows were abandoned for the','benches were empty for the','benches were mostly empty for the','benches were nearly empty for the','benches were half empty for the','benches were vacant for the','benches were deserted for the','benches were abandoned for the','chairs were empty for the','chairs were mostly empty for the','chairs were nearly empty for the','chairs were half empty for the','chairs were vacant for the','chairs were deserted for the','chairs were abandoned for the','tables were empty for the','tables were mostly empty for the','tables were nearly empty for the','tables were half empty for the','tables were vacant for the','tables were deserted for the','tables were abandoned for the','scarcely anyone attended the','attendance was lousy at the','turnout was sad for the','attendance was sad at the','sales were sad for the','turnout was sorry for the','attendance was sorry at the','sales were sorry for the','the arena was empty for the','the arena was mostly empty for the','the arena was nearly empty for the','the arena was half empty for the','the arena was vacant for the','the arena was deserted for the','the arena was abandoned for the','the arena was bare for the','the arena was quiet for the','the arena was silent for the','the chapel was empty for the','the chapel was mostly empty for the','the chapel was nearly empty for the','the chapel was half empty for the','the chapel was vacant for the','the chapel was deserted for the','the chapel was abandoned for the','the chapel was bare for the','the chapel was quiet for the','the chapel was silent for the','the barn was empty for the','the barn was mostly empty for the','the barn was nearly empty for the','the barn was half empty for the','the barn was vacant for the','the barn was deserted for the','the barn was abandoned for the','the barn was bare for the','the barn was quiet for the','the barn was silent for the','the loft was empty for the','the loft was mostly empty for the','the loft was nearly empty for the','the loft was half empty for the','the loft was vacant for the','the loft was deserted for the','the loft was abandoned for the','the loft was bare for the','the loft was quiet for the','the loft was silent for the','the gallery was empty for the','the gallery was mostly empty for the','the gallery was nearly empty for the','the gallery was half empty for the','the gallery was vacant for the','the gallery was deserted for the','the gallery was abandoned for the','the gallery was bare for the','the gallery was quiet for the','the gallery was silent for the','the studio was empty for the','the studio was mostly empty for the','the studio was nearly empty for the','the studio was half empty for the','the studio was vacant for the','the studio was deserted for the','the studio was abandoned for the','the studio was bare for the','the studio was quiet for the','the studio was silent for the','the courtyard was empty for the','the courtyard was mostly empty for the','the courtyard was nearly empty for the','the courtyard was half empty for the','the courtyard was vacant for the','the courtyard was deserted for the','the courtyard was abandoned for the','the courtyard was bare for the','the courtyard was quiet for the','the courtyard was silent for the','stalls were empty for the','stalls were mostly empty for the','stalls were nearly empty for the','stalls were half empty for the','stalls were vacant for the','stalls were deserted for the','stalls were abandoned for the','pews were empty for the','pews were mostly empty for the','pews were nearly empty for the','pews were half empty for the','pews were vacant for the','pews were deserted for the','pews were abandoned for the','hardly anyone attended the','barely anyone attended the','a small crowd came to the','a tiny audience came to the','interest was low in the','interest was minimal in the','tickets sold slowly for the','tickets barely sold for the','only a few people attended the','few people attended the','reviews were poor for the','reviews were bad for the','reviews were mixed for the','poor reviews for the','interest was weak in the','interest was poor in the','interest was little in the','tickets sold poorly for the','tickets sold badly for the','only a handful of people attended the','reviews were terrible for the','reviews were awful for the','reviews were negative for the','interest was slight in the','interest was limited in the','interest was modest in the','interest was thin in the','tickets sold terribly for the','tickets sold awfully for the','tickets hardly sold for the','tickets scarcely sold for the','only a handful attended the','only a few attended the','a handful of people attended the','reviews were dreadful for the','reviews were disappointing for the','reviews were lukewarm for the','reviews were harsh for the','bad reviews for the','terrible reviews for the','negative reviews for the','interest was faint in the','interest was tepid in the','interest was lukewarm in the','interest was muted in the','interest was subdued in the','interest was soft in the','tickets sold dreadfully for the','tickets sold dismally for the','tickets barely moved for the','tickets hardly moved for the','only a couple of people attended the','a handful attended the','a few attended the','reviews were scathing for the','reviews were unkind for the','reviews were lukewarm at best for the','dreadful reviews for the','awful reviews for the','harsh reviews for the','empty seats at the','rows of empty seats at the','interest was negligible in the','interest was zero in the','interest was nil in the','interest was nonexistent in the','interest was absent in the','interest was lacking in the','interest was scant in the','interest was meagre in the','tickets sold pitifully for the','tickets sold miserably for the',"tickets didn't move for the",'tickets failed to sell for the','a couple of people attended the','two people attended the','three people attended the','reviews were brutal for the','reviews were savage for the','reviews were damning for the','reviews were withering for the','reviews were scornful for the','reviews were dismissive for the','vacant seats at the','enthusiasm was low for the','enthusiasm was minimal for the','demand was low for the','demand was weak for the','appetite was low for the','tickets didn t move for the','tickets didn t sell for the','tickets failed to move for the','interest was tiny in the','interest was small in the','four people attended the','five people attended the','reviews were critical for the','reviews were hostile for the','enthusiasm was weak for the','demand was minimal for the','appetite was weak for the','appetite was minimal for the','tickets didn t shift for the','tickets failed to shift for the','tickets barely shifted for the','six people attended the','seven people attended the','a dozen people attended the','buzz was low for the','buzz was minimal for the','excitement was low for the','excitement was minimal for the','only a handful came to the','tickets moved slowly for the','tickets moved barely at all for the','tickets didn t budge for the','tickets failed to budge for the','tickets barely budged for the','tickets hardly budged for the','tickets scarcely moved for the','tickets scarcely shifted for the','eight people attended the','nine people attended the','ten people attended the','eleven people attended the','twelve people attended the','a couple dozen people attended the','buzz was weak for the','buzz was poor for the','buzz was little for the','buzz was slight for the','buzz was nonexistent for the','excitement was weak for the','excitement was poor for the','excitement was little for the','excitement was slight for the','excitement was nonexistent for the','only a couple came to the','tickets shifted slowly for the','tickets moved poorly for the','tickets shifted poorly for the','hype was low for the','hype was minimal for the','hype was weak for the','anticipation was low for the','anticipation was minimal for the','momentum was low for the','energy was low for the','the mood was flat for the','the atmosphere was flat for the','applause was minimal for the','tickets didn t stir for the','tickets failed to stir for the','tickets barely stirred for the','tickets hardly stirred for the','tickets scarcely budged for the','thirteen people attended the','fourteen people attended the','fifteen people attended the','a dozen or so people attended the','buzz was faint for the','buzz was tepid for the','buzz was muted for the','excitement was faint for the','excitement was tepid for the','excitement was muted for the','tickets shifted barely at all for the','tickets moved barely for the','tickets shifted hardly at all for the','hype was faint for the','hype was tepid for the','anticipation was weak for the','momentum was weak for the','momentum was minimal for the','energy was weak for the','energy was minimal for the','the mood was subdued for the','the mood was quiet for the','the atmosphere was subdued for the','applause was weak for the','applause was faint for the','tickets didn t twitch for the','tickets failed to twitch for the','sixteen people attended the','seventeen people attended the','eighteen people attended the','nineteen people attended the','twenty people attended the','buzz was subdued for the','buzz was quiet for the','excitement was quiet for the','hype was muted for the','hype was quiet for the','tickets didn t flutter for the','tickets failed to flutter for the','tickets barely fluttered for the','tickets hardly fluttered for the','tickets scarcely stirred for the','tickets scarcely twitched for the','twenty one people attended the','thirty people attended the','a couple dozen or so people attended the','buzz was absent for the','excitement was absent for the','excitement was subdued for the','hype was absent for the','hype was subdued for the','enthusiasm was absent for the','demand was absent for the','the atmosphere was quiet for the','applause was quiet for the','applause was absent for the','only two people came to the','tickets moved hardly at all for the','tickets shifted hardly for the','tickets scarcely fluttered for the','forty people attended the','a few dozen people attended the','only three people came to the','tickets barely moved at all for the','momentum was absent for the','energy was absent for the','anticipation was absent for the','appetite was absent for the','fifty people attended the','sixty people attended the','dozens of people attended the','only four people came to the','only five people came to the','only a few came to the','tickets hardly moved at all for the','tickets scarcely moved at all for the','tickets barely twitched for the','tickets hardly twitched for the','a tiny crowd came to the','seventy people attended the','eighty people attended the','only six people came to the','only seven people came to the','only a dozen people came to the','tickets barely fluttered at all for the','tickets hardly fluttered at all for the','tickets scarcely twitched at all for the','tickets didn t budge at all for the','a smallish crowd came to the','a modest crowd came to the','a thin crowd came to the','hype was nonexistent for the','enthusiasm was nonexistent for the','demand was nonexistent for the','the mood was muted for the','the atmosphere was muted for the','applause was muted for the','ninety people attended the','a hundred people attended the','one hundred people attended the','only eight people came to the','only nine people came to the','only ten people came to the','tickets didn t move at all for the','momentum was nonexistent for the','energy was nonexistent for the','anticipation was nonexistent for the','appetite was nonexistent for the','tickets barely twitched at all for the','tickets hardly twitched at all for the','attendance was weak for the','tickets didn t stir at all for the','tickets barely stirred at all for the','tickets didn t shift at all for the','only eleven people came to the','only twelve people came to the','no one applauded the','weak attendance for the','attendance was poor for the','attendance was low for the','attendance was thin for the','attendance was disappointing for the','it drew little interest the','people barely attended the','no one clapped for the','no one cheered the','only thirteen people came to the','only fourteen people came to the','only fifteen people came to the','poor attendance for the','low attendance for the','thin attendance for the','disappointing attendance for the','attendance was dreadful for the','attendance was terrible for the','attendance was awful for the','only sixteen people came to the','only seventeen people came to the','only eighteen people came to the','only nineteen people came to the','only twenty people came to the','people hardly attended the','people scarcely attended the','attendance was sparse for the','attendance was meagre for the','attendance was meager for the','only twenty one people came to the','seats were mostly empty at the','applause was sparse for the','attendance was scant for the','attendance was pitiful for the','attendance was miserable for the','attendance was shocking for the','only twenty two people came to the','only twenty three people came to the','seats were largely empty at the','seats were half empty at the','rows were mostly empty at the','applause was thin for the','applause was scant for the','cheers were sparse for the','tickets barely budged at all for the','demand was sparse for the','enthusiasm was sparse for the','barely sold for the','it drew shrugs the','attendance was dismal for the','attendance was pathetic for the','attendance was woeful for the','attendance was abysmal for the','dismal attendance for the','pathetic attendance for the','sparse attendance for the','scant attendance for the','only twenty four people came to the','only twenty five people came to the','only thirty people came to the','only forty people came to the','only fifty people came to the','seats were nearly empty at the','seats were almost empty at the','rows were largely empty at the','rows were half empty at the','applause was meagre for the','applause was meager for the','cheers were thin for the','cheers were scant for the','cheering was sparse for the','tickets scarcely budged at all for the','tickets hardly budged at all for the','tickets barely shifted at all for the','tickets hardly shifted at all for the','demand was scant for the','enthusiasm was scant for the','interest was sparse for the','interest was scant for the','buzz was sparse for the','hype was sparse for the','it barely sold the','people scarcely came to the','people hardly came to the','hardly a soul attended the','scarcely a soul attended the','attendance was slim for the','attendance was modest for the','attendance was light for the','attendance was soft for the','attendance was quiet for the','attendance was muted for the','attendance was subdued for the','attendance was faint for the','attendance was tepid for the','attendance was minimal for the','attendance was negligible for the','attendance was nonexistent for the','attendance was absent for the','meagre attendance for the','meager attendance for the','pitiful attendance for the','miserable attendance for the','shocking attendance for the','woeful attendance for the','abysmal attendance for the','slim attendance for the','modest attendance for the','light attendance for the','soft attendance for the','only sixty people came to the','only seventy people came to the','only eighty people came to the','only ninety people came to the','zero attendance for the','attendance was embarrassing for the','attendance was humiliating for the','attendance was tiny for the','attendance was small for the','interest was absent for the','only a hundred people came to the','only one hundred people came to the','attendance was feeble for the','attendance was lackluster for the','attendance was lacklustre for the','attendance was uninspiring for the','attendance was forgettable for the','attendance was underwhelming for the','attendance was mediocre for the','attendance was paltry for the','interest was feeble for the','buzz was feeble for the','hype was feeble for the','applause was feeble for the','demand was feeble for the','enthusiasm was feeble for the','cheers were feeble for the','seats sat empty at the','rows sat empty at the','chairs sat empty at the','barely any tickets sold for the','little attention was paid to the','interest fizzled for the','buzz fizzled for the','talk died down about the','interest was low for the','scarcely any tickets sold for the','hype fizzled for the','chatter died down about the','conversation died down about the','excitement fizzled for the','enthusiasm fizzled for the','demand fizzled for the','discussion died down about the','buzz died down about the','hype died down about the','interest died down about the','it was quiet at the','applause fizzled for the','cheers fizzled for the','conversation fizzled about the','chatter fizzled about the','excitement died down about the','enthusiasm died down about the','demand died down about the','applause died down about the','cheers died down about the','it was silent at the','it was dead at the','it was empty at the','interest cooled for the','buzz cooled for the','hype cooled for the','enthusiasm cooled for the','demand cooled for the','excitement cooled for the','talk faded about the','buzz faded for the','interest faded for the','hype faded for the','applause cooled for the','cheers cooled for the','conversation faded about the','discussion faded about the','chatter faded about the','excitement faded for the','enthusiasm faded for the','demand faded for the','applause faded for the','discussion fizzled about the','it was deserted at the','it was hushed at the','it was still at the','silence followed the','attendance was dire for the','attendance was grim for the','attendance was bleak for the','turnout was dire for the','sales were dire for the','interest waned for the','buzz waned for the','hype waned for the','enthusiasm waned for the','talk waned about the','interest ebbed for the','buzz ebbed for the','excitement ebbed for the','enthusiasm ebbed for the','demand ebbed for the','applause ebbed for the','hype ebbed for the','talk ebbed about the','chatter ebbed about the','conversation ebbed about the','discussion ebbed about the','interest faded away for the','buzz faded away for the','hype faded away for the','excitement died away for the','interest died away for the','buzz died away for the','quiet fell over the','attendance was appalling for the','attendance was atrocious for the','attendance was ghastly for the','interest dwindled for the','buzz dwindled for the','hype dwindled for the','crowds dwindled for the','attendance dwindled for the','interest evaporated for the','buzz evaporated for the','hype evaporated for the','interest vanished for the','buzz vanished for the','hype vanished for the','barely any seats filled for the','hardly any seats filled for the','excitement waned for the','demand waned for the','chatter waned about the','applause died away for the','cheers died away for the','crowds thinned for the','attendance thinned for the','interest thinned for the','buzz thinned for the','talk cooled about the','chatter cooled about the','interest fizzled for the','buzz fizzled for the','hype fizzled for the','enthusiasm fizzled for the','demand fizzled for the','excitement fizzled for the','applause fizzled for the','cheers fizzled for the','crowds fizzled for the','attendance fizzled for the','turnout fizzled for the','sales fizzled for the','support fizzled for the','energy fizzled for the','momentum fizzled for the','attention fizzled for the','publicity fizzled for the','coverage fizzled for the','curiosity fizzled for the','anticipation fizzled for the','appetite fizzled for the','fervour fizzled for the','zeal fizzled for the','passion fizzled for the','ardour fizzled for the','eagerness fizzled for the','hunger fizzled for the','craving fizzled for the','longing fizzled for the','desire fizzled for the','hope fizzled for the','morale fizzled for the','spirit fizzled for the','vigour fizzled for the','vitality fizzled for the','liveliness fizzled for the','fanfare fizzled for the','fuss fizzled for the','noise fizzled for the','thrill fizzled for the','delight fizzled for the','joy fizzled for the','pleasure fizzled for the','satisfaction fizzled for the','contentment fizzled for the','happiness fizzled for the','elation fizzled for the','euphoria fizzled for the','bliss fizzled for the','glee fizzled for the','merriment fizzled for the','cheer fizzled for the','goodwill fizzled for the','warmth fizzled for the','affection fizzled for the','fondness fizzled for the','liking fizzled for the','love fizzled for the','admiration fizzled for the','respect fizzled for the','esteem fizzled for the','regard fizzled for the','appreciation fizzled for the','gratitude fizzled for the','thanks fizzled for the','praise fizzled for the','acclaim fizzled for the','ovation fizzled for the','cheering fizzled for the','clapping fizzled for the','laughter fizzled for the','smiles fizzled for the','grins fizzled for the','wonder fizzled for the','amazement fizzled for the','astonishment fizzled for the','surprise fizzled for the','awe fizzled for the','fascination fizzled for the','enchantment fizzled for the','captivation fizzled for the','allure fizzled for the','appeal fizzled for the','attraction fizzled for the','magnetism fizzled for the','charisma fizzled for the','glamour fizzled for the','prestige fizzled for the','status fizzled for the','reputation fizzled for the','fame fizzled for the','renown fizzled for the','notoriety fizzled for the','popularity fizzled for the','celebrity fizzled for the','stardom fizzled for the','glory fizzled for the','honour fizzled for the','pride fizzled for the','dignity fizzled for the','credibility fizzled for the','authority fizzled for the','influence fizzled for the','power fizzled for the','clout fizzled for the','traction fizzled for the','impetus fizzled for the','sparkle fizzled for the','shine fizzled for the','glow fizzled for the','radiance fizzled for the','brilliance fizzled for the','lustre fizzled for the','sheen fizzled for the','polish fizzled for the','gloss fizzled for the','aura fizzled for the','halo fizzled for the','interest died down for the','buzz died down for the','hype died down for the','enthusiasm died down for the','demand died down for the','excitement died down for the','applause died down for the','cheers died down for the','crowds died down for the','attendance died down for the','turnout died down for the','sales died down for the','support died down for the','energy died down for the','momentum died down for the','attention died down for the','publicity died down for the','coverage died down for the','curiosity died down for the','anticipation died down for the','appetite died down for the','fervour died down for the','zeal died down for the','passion died down for the','ardour died down for the','eagerness died down for the','hunger died down for the','craving died down for the','longing died down for the','desire died down for the','hope died down for the','morale died down for the','spirit died down for the','vigour died down for the','vitality died down for the','liveliness died down for the','fanfare died down for the','fuss died down for the','noise died down for the','thrill died down for the','delight died down for the','joy died down for the','pleasure died down for the','satisfaction died down for the','contentment died down for the','happiness died down for the','elation died down for the','euphoria died down for the','bliss died down for the','glee died down for the','merriment died down for the','cheer died down for the','goodwill died down for the','warmth died down for the','affection died down for the','fondness died down for the','liking died down for the','love died down for the','admiration died down for the','respect died down for the','esteem died down for the','regard died down for the','appreciation died down for the','gratitude died down for the','thanks died down for the','praise died down for the','acclaim died down for the','ovation died down for the','cheering died down for the','clapping died down for the','laughter died down for the','smiles died down for the','grins died down for the','wonder died down for the','amazement died down for the','astonishment died down for the','surprise died down for the','awe died down for the','fascination died down for the','enchantment died down for the','captivation died down for the','allure died down for the','appeal died down for the','attraction died down for the','magnetism died down for the','charisma died down for the','glamour died down for the','prestige died down for the','status died down for the','reputation died down for the','fame died down for the','renown died down for the','notoriety died down for the','popularity died down for the','celebrity died down for the','stardom died down for the','glory died down for the','honour died down for the','pride died down for the','dignity died down for the','credibility died down for the','authority died down for the','influence died down for the','power died down for the','clout died down for the','traction died down for the','impetus died down for the','sparkle died down for the','shine died down for the','glow died down for the','radiance died down for the','brilliance died down for the','lustre died down for the','sheen died down for the','polish died down for the','gloss died down for the','aura died down for the','halo died down for the','interest cooled for the','buzz cooled for the','hype cooled for the','enthusiasm cooled for the','demand cooled for the','excitement cooled for the','applause cooled for the','cheers cooled for the','crowds cooled for the','attendance cooled for the','turnout cooled for the','sales cooled for the','support cooled for the','energy cooled for the','momentum cooled for the','attention cooled for the','publicity cooled for the','coverage cooled for the','curiosity cooled for the','anticipation cooled for the','appetite cooled for the','fervour cooled for the','zeal cooled for the','passion cooled for the','ardour cooled for the','eagerness cooled for the','hunger cooled for the','craving cooled for the','longing cooled for the','desire cooled for the','hope cooled for the','morale cooled for the','spirit cooled for the','vigour cooled for the','vitality cooled for the','liveliness cooled for the','fanfare cooled for the','fuss cooled for the','noise cooled for the','thrill cooled for the','delight cooled for the','joy cooled for the','pleasure cooled for the','satisfaction cooled for the','contentment cooled for the','happiness cooled for the','elation cooled for the','euphoria cooled for the','bliss cooled for the','glee cooled for the','merriment cooled for the','cheer cooled for the','goodwill cooled for the','warmth cooled for the','affection cooled for the','fondness cooled for the','liking cooled for the','love cooled for the','admiration cooled for the','respect cooled for the','esteem cooled for the','regard cooled for the','appreciation cooled for the','gratitude cooled for the','thanks cooled for the','praise cooled for the','acclaim cooled for the','ovation cooled for the','cheering cooled for the','clapping cooled for the','laughter cooled for the','smiles cooled for the','grins cooled for the','wonder cooled for the','amazement cooled for the','astonishment cooled for the','surprise cooled for the','awe cooled for the','fascination cooled for the','enchantment cooled for the','captivation cooled for the','allure cooled for the','appeal cooled for the','attraction cooled for the','magnetism cooled for the','charisma cooled for the','glamour cooled for the','prestige cooled for the','status cooled for the','reputation cooled for the','fame cooled for the','renown cooled for the','notoriety cooled for the','popularity cooled for the','celebrity cooled for the','stardom cooled for the','glory cooled for the','honour cooled for the','pride cooled for the','dignity cooled for the','credibility cooled for the','authority cooled for the','influence cooled for the','power cooled for the','clout cooled for the','traction cooled for the','impetus cooled for the','sparkle cooled for the','shine cooled for the','glow cooled for the','radiance cooled for the','brilliance cooled for the','lustre cooled for the','sheen cooled for the','polish cooled for the','gloss cooled for the','aura cooled for the','halo cooled for the','interest faded for the','buzz faded for the','hype faded for the','enthusiasm faded for the','demand faded for the','excitement faded for the','applause faded for the','cheers faded for the','crowds faded for the','attendance faded for the','turnout faded for the','sales faded for the','support faded for the','energy faded for the','momentum faded for the','attention faded for the','publicity faded for the','coverage faded for the','curiosity faded for the','anticipation faded for the','appetite faded for the','fervour faded for the','zeal faded for the','passion faded for the','ardour faded for the','eagerness faded for the','hunger faded for the','craving faded for the','longing faded for the','desire faded for the','hope faded for the','morale faded for the','spirit faded for the','vigour faded for the','vitality faded for the','liveliness faded for the','fanfare faded for the','fuss faded for the','noise faded for the','thrill faded for the','delight faded for the','joy faded for the','pleasure faded for the','satisfaction faded for the','contentment faded for the','happiness faded for the','elation faded for the','euphoria faded for the','bliss faded for the','glee faded for the','merriment faded for the','cheer faded for the','goodwill faded for the','warmth faded for the','affection faded for the','fondness faded for the','liking faded for the','love faded for the','admiration faded for the','respect faded for the','esteem faded for the','regard faded for the','appreciation faded for the','gratitude faded for the','thanks faded for the','praise faded for the','acclaim faded for the','ovation faded for the','cheering faded for the','clapping faded for the','laughter faded for the','smiles faded for the','grins faded for the','wonder faded for the','amazement faded for the','astonishment faded for the','surprise faded for the','awe faded for the','fascination faded for the','enchantment faded for the','captivation faded for the','allure faded for the','appeal faded for the','attraction faded for the','magnetism faded for the','charisma faded for the','glamour faded for the','prestige faded for the','status faded for the','reputation faded for the','fame faded for the','renown faded for the','notoriety faded for the','popularity faded for the','celebrity faded for the','stardom faded for the','glory faded for the','honour faded for the','pride faded for the','dignity faded for the','credibility faded for the','authority faded for the','influence faded for the','power faded for the','clout faded for the','traction faded for the','impetus faded for the','sparkle faded for the','shine faded for the','glow faded for the','radiance faded for the','brilliance faded for the','lustre faded for the','sheen faded for the','polish faded for the','gloss faded for the','aura faded for the','halo faded for the','interest waned for the','buzz waned for the','hype waned for the','enthusiasm waned for the','demand waned for the','excitement waned for the','applause waned for the','cheers waned for the','crowds waned for the','attendance waned for the','turnout waned for the','sales waned for the','support waned for the','energy waned for the','momentum waned for the','attention waned for the','publicity waned for the','coverage waned for the','curiosity waned for the','anticipation waned for the','appetite waned for the','fervour waned for the','zeal waned for the','passion waned for the','ardour waned for the','eagerness waned for the','hunger waned for the','craving waned for the','longing waned for the','desire waned for the','hope waned for the','morale waned for the','spirit waned for the','vigour waned for the','vitality waned for the','liveliness waned for the','fanfare waned for the','fuss waned for the','noise waned for the','thrill waned for the','delight waned for the','joy waned for the','pleasure waned for the','satisfaction waned for the','contentment waned for the','happiness waned for the','elation waned for the','euphoria waned for the','bliss waned for the','glee waned for the','merriment waned for the','cheer waned for the','goodwill waned for the','warmth waned for the','affection waned for the','fondness waned for the','liking waned for the','love waned for the','admiration waned for the','respect waned for the','esteem waned for the','regard waned for the','appreciation waned for the','gratitude waned for the','thanks waned for the','praise waned for the','acclaim waned for the','ovation waned for the','cheering waned for the','clapping waned for the','laughter waned for the','smiles waned for the','grins waned for the','wonder waned for the','amazement waned for the','astonishment waned for the','surprise waned for the','awe waned for the','fascination waned for the','enchantment waned for the','captivation waned for the','allure waned for the','appeal waned for the','attraction waned for the','magnetism waned for the','charisma waned for the','glamour waned for the','prestige waned for the','status waned for the','reputation waned for the','fame waned for the','renown waned for the','notoriety waned for the','popularity waned for the','celebrity waned for the','stardom waned for the','glory waned for the','honour waned for the','pride waned for the','dignity waned for the','credibility waned for the','authority waned for the','influence waned for the','power waned for the','clout waned for the','traction waned for the','impetus waned for the','sparkle waned for the','shine waned for the','glow waned for the','radiance waned for the','brilliance waned for the','lustre waned for the','sheen waned for the','polish waned for the','gloss waned for the','aura waned for the','halo waned for the','interest slumped for the','buzz slumped for the','hype slumped for the','enthusiasm slumped for the','demand slumped for the','excitement slumped for the','applause slumped for the','cheers slumped for the','crowds slumped for the','attendance slumped for the','turnout slumped for the','sales slumped for the','support slumped for the','energy slumped for the','momentum slumped for the','attention slumped for the','publicity slumped for the','coverage slumped for the','curiosity slumped for the','anticipation slumped for the','appetite slumped for the','fervour slumped for the','zeal slumped for the','passion slumped for the','ardour slumped for the','eagerness slumped for the','hunger slumped for the','craving slumped for the','longing slumped for the','desire slumped for the','hope slumped for the','morale slumped for the','spirit slumped for the','vigour slumped for the','vitality slumped for the','liveliness slumped for the','fanfare slumped for the','fuss slumped for the','noise slumped for the','thrill slumped for the','delight slumped for the','joy slumped for the','pleasure slumped for the','satisfaction slumped for the','contentment slumped for the','happiness slumped for the','elation slumped for the','euphoria slumped for the','bliss slumped for the','glee slumped for the','merriment slumped for the','cheer slumped for the','goodwill slumped for the','warmth slumped for the','affection slumped for the','fondness slumped for the','liking slumped for the','love slumped for the','admiration slumped for the','respect slumped for the','esteem slumped for the','regard slumped for the','appreciation slumped for the','gratitude slumped for the','thanks slumped for the','praise slumped for the','acclaim slumped for the','ovation slumped for the','cheering slumped for the','clapping slumped for the','laughter slumped for the','smiles slumped for the','grins slumped for the','wonder slumped for the','amazement slumped for the','astonishment slumped for the','surprise slumped for the','awe slumped for the','fascination slumped for the','enchantment slumped for the','captivation slumped for the','allure slumped for the','appeal slumped for the','attraction slumped for the','magnetism slumped for the','charisma slumped for the','glamour slumped for the','prestige slumped for the','status slumped for the','reputation slumped for the','fame slumped for the','renown slumped for the','notoriety slumped for the','popularity slumped for the','celebrity slumped for the','stardom slumped for the','glory slumped for the','honour slumped for the','pride slumped for the','dignity slumped for the','credibility slumped for the','authority slumped for the','influence slumped for the','power slumped for the','clout slumped for the','traction slumped for the','impetus slumped for the','sparkle slumped for the','shine slumped for the','glow slumped for the','radiance slumped for the','brilliance slumped for the','lustre slumped for the','sheen slumped for the','polish slumped for the','gloss slumped for the','aura slumped for the','halo slumped for the','interest softened for the','buzz softened for the','hype softened for the','enthusiasm softened for the','demand softened for the','excitement softened for the','applause softened for the','cheers softened for the','crowds softened for the','attendance softened for the','turnout softened for the','sales softened for the','support softened for the','energy softened for the','momentum softened for the','attention softened for the','publicity softened for the','coverage softened for the','curiosity softened for the','anticipation softened for the','appetite softened for the','fervour softened for the','zeal softened for the','passion softened for the','ardour softened for the','eagerness softened for the','hunger softened for the','craving softened for the','longing softened for the','desire softened for the','hope softened for the','morale softened for the','spirit softened for the','vigour softened for the','vitality softened for the','liveliness softened for the','fanfare softened for the','fuss softened for the','noise softened for the','thrill softened for the','delight softened for the','joy softened for the','pleasure softened for the','satisfaction softened for the','contentment softened for the','happiness softened for the','elation softened for the','euphoria softened for the','bliss softened for the','glee softened for the','merriment softened for the','cheer softened for the','goodwill softened for the','warmth softened for the','affection softened for the','fondness softened for the','liking softened for the','love softened for the','admiration softened for the','respect softened for the','esteem softened for the','regard softened for the','appreciation softened for the','gratitude softened for the','thanks softened for the','praise softened for the','acclaim softened for the','ovation softened for the','cheering softened for the','clapping softened for the','laughter softened for the','smiles softened for the','grins softened for the','wonder softened for the','amazement softened for the','astonishment softened for the','surprise softened for the','awe softened for the','fascination softened for the','enchantment softened for the','captivation softened for the','allure softened for the','appeal softened for the','attraction softened for the','magnetism softened for the','charisma softened for the','glamour softened for the','prestige softened for the','status softened for the','reputation softened for the','fame softened for the','renown softened for the','notoriety softened for the','popularity softened for the','celebrity softened for the','stardom softened for the','glory softened for the','honour softened for the','pride softened for the','dignity softened for the','credibility softened for the','authority softened for the','influence softened for the','power softened for the','clout softened for the','traction softened for the','impetus softened for the','sparkle softened for the','shine softened for the','glow softened for the','radiance softened for the','brilliance softened for the','lustre softened for the','sheen softened for the','polish softened for the','gloss softened for the','aura softened for the','halo softened for the','interest eased for the','buzz eased for the','hype eased for the','enthusiasm eased for the','demand eased for the','excitement eased for the','applause eased for the','cheers eased for the','crowds eased for the','attendance eased for the','turnout eased for the','sales eased for the','support eased for the','energy eased for the','momentum eased for the','attention eased for the','publicity eased for the','coverage eased for the','curiosity eased for the','anticipation eased for the','appetite eased for the','fervour eased for the','zeal eased for the','passion eased for the','ardour eased for the','eagerness eased for the','hunger eased for the','craving eased for the','longing eased for the','desire eased for the','hope eased for the','morale eased for the','spirit eased for the','vigour eased for the','vitality eased for the','liveliness eased for the','fanfare eased for the','fuss eased for the','noise eased for the','thrill eased for the','delight eased for the','joy eased for the','pleasure eased for the','satisfaction eased for the','contentment eased for the','happiness eased for the','elation eased for the','euphoria eased for the','bliss eased for the','glee eased for the','merriment eased for the','cheer eased for the','goodwill eased for the','warmth eased for the','affection eased for the','fondness eased for the','liking eased for the','love eased for the','admiration eased for the','respect eased for the','esteem eased for the','regard eased for the','appreciation eased for the','gratitude eased for the','thanks eased for the','praise eased for the','acclaim eased for the','ovation eased for the','cheering eased for the','clapping eased for the','laughter eased for the','smiles eased for the','grins eased for the','wonder eased for the','amazement eased for the','astonishment eased for the','surprise eased for the','awe eased for the','fascination eased for the','enchantment eased for the','captivation eased for the','allure eased for the','appeal eased for the','attraction eased for the','magnetism eased for the','charisma eased for the','glamour eased for the','prestige eased for the','status eased for the','reputation eased for the','fame eased for the','renown eased for the','notoriety eased for the','popularity eased for the','celebrity eased for the','stardom eased for the','glory eased for the','honour eased for the','pride eased for the','dignity eased for the','credibility eased for the','authority eased for the','influence eased for the','power eased for the','clout eased for the','traction eased for the','impetus eased for the','sparkle eased for the','shine eased for the','glow eased for the','radiance eased for the','brilliance eased for the','lustre eased for the','sheen eased for the','polish eased for the','gloss eased for the','aura eased for the','halo eased for the','interest dropped for the','buzz dropped for the','hype dropped for the','enthusiasm dropped for the','demand dropped for the','excitement dropped for the','applause dropped for the','cheers dropped for the','crowds dropped for the','attendance dropped for the','turnout dropped for the','sales dropped for the','support dropped for the','energy dropped for the','momentum dropped for the','attention dropped for the','publicity dropped for the','coverage dropped for the','curiosity dropped for the','anticipation dropped for the','appetite dropped for the','fervour dropped for the','zeal dropped for the','passion dropped for the','ardour dropped for the','eagerness dropped for the','hunger dropped for the','craving dropped for the','longing dropped for the','desire dropped for the','hope dropped for the','morale dropped for the','spirit dropped for the','vigour dropped for the','vitality dropped for the','liveliness dropped for the','fanfare dropped for the','fuss dropped for the','noise dropped for the','thrill dropped for the','delight dropped for the','joy dropped for the','pleasure dropped for the','satisfaction dropped for the','contentment dropped for the','happiness dropped for the','elation dropped for the','euphoria dropped for the','bliss dropped for the','glee dropped for the','merriment dropped for the','cheer dropped for the','goodwill dropped for the','warmth dropped for the','affection dropped for the','fondness dropped for the','liking dropped for the','love dropped for the','admiration dropped for the','respect dropped for the','esteem dropped for the','regard dropped for the','appreciation dropped for the','gratitude dropped for the','thanks dropped for the','praise dropped for the','acclaim dropped for the','ovation dropped for the','cheering dropped for the','clapping dropped for the','laughter dropped for the','smiles dropped for the','grins dropped for the','wonder dropped for the','amazement dropped for the','astonishment dropped for the','surprise dropped for the','awe dropped for the','fascination dropped for the','enchantment dropped for the','captivation dropped for the','allure dropped for the','appeal dropped for the','attraction dropped for the','magnetism dropped for the','charisma dropped for the','glamour dropped for the','prestige dropped for the','status dropped for the','reputation dropped for the','fame dropped for the','renown dropped for the','notoriety dropped for the','popularity dropped for the','celebrity dropped for the','stardom dropped for the','glory dropped for the','honour dropped for the','pride dropped for the','dignity dropped for the','credibility dropped for the','authority dropped for the','influence dropped for the','power dropped for the','clout dropped for the','traction dropped for the','impetus dropped for the','sparkle dropped for the','shine dropped for the','glow dropped for the','radiance dropped for the','brilliance dropped for the','lustre dropped for the','sheen dropped for the','polish dropped for the','gloss dropped for the','aura dropped for the','halo dropped for the','interest fell for the','buzz fell for the','hype fell for the','enthusiasm fell for the','demand fell for the','excitement fell for the','applause fell for the','cheers fell for the','crowds fell for the','attendance fell for the','turnout fell for the','sales fell for the','support fell for the','energy fell for the','momentum fell for the','attention fell for the','publicity fell for the','coverage fell for the','curiosity fell for the','anticipation fell for the','appetite fell for the','fervour fell for the','zeal fell for the','passion fell for the','ardour fell for the','eagerness fell for the','hunger fell for the','craving fell for the','longing fell for the','desire fell for the','hope fell for the','morale fell for the','spirit fell for the','vigour fell for the','vitality fell for the','liveliness fell for the','fanfare fell for the','fuss fell for the','noise fell for the','thrill fell for the','delight fell for the','joy fell for the','pleasure fell for the','satisfaction fell for the','contentment fell for the','happiness fell for the','elation fell for the','euphoria fell for the','bliss fell for the','glee fell for the','merriment fell for the','cheer fell for the','goodwill fell for the','warmth fell for the','affection fell for the','fondness fell for the','liking fell for the','love fell for the','admiration fell for the','respect fell for the','esteem fell for the','regard fell for the','appreciation fell for the','gratitude fell for the','thanks fell for the','praise fell for the','acclaim fell for the','ovation fell for the','cheering fell for the','clapping fell for the','laughter fell for the','smiles fell for the','grins fell for the','wonder fell for the','amazement fell for the','astonishment fell for the','surprise fell for the','awe fell for the','fascination fell for the','enchantment fell for the','captivation fell for the','allure fell for the','appeal fell for the','attraction fell for the','magnetism fell for the','charisma fell for the','glamour fell for the','prestige fell for the','status fell for the','reputation fell for the','fame fell for the','renown fell for the','notoriety fell for the','popularity fell for the','celebrity fell for the','stardom fell for the','glory fell for the','honour fell for the','pride fell for the','dignity fell for the','credibility fell for the','authority fell for the','influence fell for the','power fell for the','clout fell for the','traction fell for the','impetus fell for the','sparkle fell for the','shine fell for the','glow fell for the','radiance fell for the','brilliance fell for the','lustre fell for the','sheen fell for the','polish fell for the','gloss fell for the','aura fell for the','halo fell for the','interest dwindled for the','buzz dwindled for the','hype dwindled for the','enthusiasm dwindled for the','demand dwindled for the','excitement dwindled for the','applause dwindled for the','cheers dwindled for the','crowds dwindled for the','attendance dwindled for the','turnout dwindled for the','sales dwindled for the','support dwindled for the','energy dwindled for the','momentum dwindled for the','attention dwindled for the','publicity dwindled for the','coverage dwindled for the','curiosity dwindled for the','anticipation dwindled for the','appetite dwindled for the','fervour dwindled for the','zeal dwindled for the','passion dwindled for the','ardour dwindled for the','eagerness dwindled for the','hunger dwindled for the','craving dwindled for the','longing dwindled for the','desire dwindled for the','hope dwindled for the','morale dwindled for the','spirit dwindled for the','vigour dwindled for the','vitality dwindled for the','liveliness dwindled for the','fanfare dwindled for the','fuss dwindled for the','noise dwindled for the','thrill dwindled for the','delight dwindled for the','joy dwindled for the','pleasure dwindled for the','satisfaction dwindled for the','contentment dwindled for the','happiness dwindled for the','elation dwindled for the','euphoria dwindled for the','bliss dwindled for the','glee dwindled for the','merriment dwindled for the','cheer dwindled for the','goodwill dwindled for the','warmth dwindled for the','affection dwindled for the','fondness dwindled for the','liking dwindled for the','love dwindled for the','admiration dwindled for the','respect dwindled for the','esteem dwindled for the','regard dwindled for the','appreciation dwindled for the','gratitude dwindled for the','thanks dwindled for the','praise dwindled for the','acclaim dwindled for the','ovation dwindled for the','cheering dwindled for the','clapping dwindled for the','laughter dwindled for the','smiles dwindled for the','grins dwindled for the','wonder dwindled for the','amazement dwindled for the','astonishment dwindled for the','surprise dwindled for the','awe dwindled for the','fascination dwindled for the','enchantment dwindled for the','captivation dwindled for the','allure dwindled for the','appeal dwindled for the','attraction dwindled for the','magnetism dwindled for the','charisma dwindled for the','glamour dwindled for the','prestige dwindled for the','status dwindled for the','reputation dwindled for the','fame dwindled for the','renown dwindled for the','notoriety dwindled for the','popularity dwindled for the','celebrity dwindled for the','stardom dwindled for the','glory dwindled for the','honour dwindled for the','pride dwindled for the','dignity dwindled for the','credibility dwindled for the','authority dwindled for the','influence dwindled for the','power dwindled for the','clout dwindled for the','traction dwindled for the','impetus dwindled for the','sparkle dwindled for the','shine dwindled for the','glow dwindled for the','radiance dwindled for the','brilliance dwindled for the','lustre dwindled for the','sheen dwindled for the','polish dwindled for the','gloss dwindled for the','aura dwindled for the','halo dwindled for the','interest subsided for the','buzz subsided for the','hype subsided for the','enthusiasm subsided for the','demand subsided for the','excitement subsided for the','applause subsided for the','cheers subsided for the','crowds subsided for the','attendance subsided for the','turnout subsided for the','sales subsided for the','support subsided for the','energy subsided for the','momentum subsided for the','attention subsided for the','publicity subsided for the','coverage subsided for the','curiosity subsided for the','anticipation subsided for the','appetite subsided for the','fervour subsided for the','zeal subsided for the','passion subsided for the','ardour subsided for the','eagerness subsided for the','hunger subsided for the','craving subsided for the','longing subsided for the','desire subsided for the','hope subsided for the','morale subsided for the','spirit subsided for the','vigour subsided for the','vitality subsided for the','liveliness subsided for the','fanfare subsided for the','fuss subsided for the','noise subsided for the','thrill subsided for the','delight subsided for the','joy subsided for the','pleasure subsided for the','satisfaction subsided for the','contentment subsided for the','happiness subsided for the','elation subsided for the','euphoria subsided for the','bliss subsided for the','glee subsided for the','merriment subsided for the','cheer subsided for the','goodwill subsided for the','warmth subsided for the','affection subsided for the','fondness subsided for the','liking subsided for the','love subsided for the','admiration subsided for the','respect subsided for the','esteem subsided for the','regard subsided for the','appreciation subsided for the','gratitude subsided for the','thanks subsided for the','praise subsided for the','acclaim subsided for the','ovation subsided for the','cheering subsided for the','clapping subsided for the','laughter subsided for the','smiles subsided for the','grins subsided for the','wonder subsided for the','amazement subsided for the','astonishment subsided for the','surprise subsided for the','awe subsided for the','fascination subsided for the','enchantment subsided for the','captivation subsided for the','allure subsided for the','appeal subsided for the','attraction subsided for the','magnetism subsided for the','charisma subsided for the','glamour subsided for the','prestige subsided for the','status subsided for the','reputation subsided for the','fame subsided for the','renown subsided for the','notoriety subsided for the','popularity subsided for the','celebrity subsided for the','stardom subsided for the','glory subsided for the','honour subsided for the','pride subsided for the','dignity subsided for the','credibility subsided for the','authority subsided for the','influence subsided for the','power subsided for the','clout subsided for the','traction subsided for the','impetus subsided for the','sparkle subsided for the','shine subsided for the','glow subsided for the','radiance subsided for the','brilliance subsided for the','lustre subsided for the','sheen subsided for the','polish subsided for the','gloss subsided for the','aura subsided for the','halo subsided for the','interest declined for the','buzz declined for the','hype declined for the','enthusiasm declined for the','demand declined for the','excitement declined for the','applause declined for the','cheers declined for the','crowds declined for the','attendance declined for the','turnout declined for the','sales declined for the','support declined for the','energy declined for the','momentum declined for the','attention declined for the','publicity declined for the','coverage declined for the','curiosity declined for the','anticipation declined for the','appetite declined for the','fervour declined for the','zeal declined for the','passion declined for the','ardour declined for the','eagerness declined for the','hunger declined for the','craving declined for the','longing declined for the','desire declined for the','hope declined for the','morale declined for the','spirit declined for the','vigour declined for the','vitality declined for the','liveliness declined for the','fanfare declined for the','fuss declined for the','noise declined for the','thrill declined for the','delight declined for the','joy declined for the','pleasure declined for the','satisfaction declined for the','contentment declined for the','happiness declined for the','elation declined for the','euphoria declined for the','bliss declined for the','glee declined for the','merriment declined for the','cheer declined for the','goodwill declined for the','warmth declined for the','affection declined for the','fondness declined for the','liking declined for the','love declined for the','admiration declined for the','respect declined for the','esteem declined for the','regard declined for the','appreciation declined for the','gratitude declined for the','thanks declined for the','praise declined for the','acclaim declined for the','ovation declined for the','cheering declined for the','clapping declined for the','laughter declined for the','smiles declined for the','grins declined for the','wonder declined for the','amazement declined for the','astonishment declined for the','surprise declined for the','awe declined for the','fascination declined for the','enchantment declined for the','captivation declined for the','allure declined for the','appeal declined for the','attraction declined for the','magnetism declined for the','charisma declined for the','glamour declined for the','prestige declined for the','status declined for the','reputation declined for the','fame declined for the','renown declined for the','notoriety declined for the','popularity declined for the','celebrity declined for the','stardom declined for the','glory declined for the','honour declined for the','pride declined for the','dignity declined for the','credibility declined for the','authority declined for the','influence declined for the','power declined for the','clout declined for the','traction declined for the','impetus declined for the','sparkle declined for the','shine declined for the','glow declined for the','radiance declined for the','brilliance declined for the','lustre declined for the','sheen declined for the','polish declined for the','gloss declined for the','aura declined for the','halo declined for the','interest diminished for the','buzz diminished for the','hype diminished for the','enthusiasm diminished for the','demand diminished for the','excitement diminished for the','applause diminished for the','cheers diminished for the','crowds diminished for the','attendance diminished for the','turnout diminished for the','sales diminished for the','support diminished for the','energy diminished for the','momentum diminished for the','attention diminished for the','publicity diminished for the','coverage diminished for the','curiosity diminished for the','anticipation diminished for the','appetite diminished for the','fervour diminished for the','zeal diminished for the','passion diminished for the','ardour diminished for the','eagerness diminished for the','hunger diminished for the','craving diminished for the','longing diminished for the','desire diminished for the','hope diminished for the','morale diminished for the','spirit diminished for the','vigour diminished for the','vitality diminished for the','liveliness diminished for the','fanfare diminished for the','fuss diminished for the','noise diminished for the','thrill diminished for the','delight diminished for the','joy diminished for the','pleasure diminished for the','satisfaction diminished for the','contentment diminished for the','happiness diminished for the','elation diminished for the','euphoria diminished for the','bliss diminished for the','glee diminished for the','merriment diminished for the','cheer diminished for the','goodwill diminished for the','warmth diminished for the','affection diminished for the','fondness diminished for the','liking diminished for the','love diminished for the','admiration diminished for the','respect diminished for the','esteem diminished for the','regard diminished for the','appreciation diminished for the','gratitude diminished for the','thanks diminished for the','praise diminished for the','acclaim diminished for the','ovation diminished for the','cheering diminished for the','clapping diminished for the','laughter diminished for the','smiles diminished for the','grins diminished for the','wonder diminished for the','amazement diminished for the','astonishment diminished for the','surprise diminished for the','awe diminished for the','fascination diminished for the','enchantment diminished for the','captivation diminished for the','allure diminished for the','appeal diminished for the','attraction diminished for the','magnetism diminished for the','charisma diminished for the','glamour diminished for the','prestige diminished for the','status diminished for the','reputation diminished for the','fame diminished for the','renown diminished for the','notoriety diminished for the','popularity diminished for the','celebrity diminished for the','stardom diminished for the','glory diminished for the','honour diminished for the','pride diminished for the','dignity diminished for the','credibility diminished for the','authority diminished for the','influence diminished for the','power diminished for the','clout diminished for the','traction diminished for the','impetus diminished for the','sparkle diminished for the','shine diminished for the','glow diminished for the','radiance diminished for the','brilliance diminished for the','lustre diminished for the','sheen diminished for the','polish diminished for the','gloss diminished for the','aura diminished for the','halo diminished for the','interest vanished for the','buzz vanished for the','hype vanished for the','enthusiasm vanished for the','demand vanished for the','excitement vanished for the','applause vanished for the','cheers vanished for the','crowds vanished for the','attendance vanished for the','turnout vanished for the','sales vanished for the','support vanished for the','energy vanished for the','momentum vanished for the','attention vanished for the','publicity vanished for the','coverage vanished for the','curiosity vanished for the','anticipation vanished for the','appetite vanished for the','fervour vanished for the','zeal vanished for the','passion vanished for the','ardour vanished for the','eagerness vanished for the','hunger vanished for the','craving vanished for the','longing vanished for the','desire vanished for the','hope vanished for the','morale vanished for the','spirit vanished for the','vigour vanished for the','vitality vanished for the','liveliness vanished for the','fanfare vanished for the','fuss vanished for the','noise vanished for the','thrill vanished for the','delight vanished for the','joy vanished for the','pleasure vanished for the','satisfaction vanished for the','contentment vanished for the','happiness vanished for the','elation vanished for the','euphoria vanished for the','bliss vanished for the','glee vanished for the','merriment vanished for the','cheer vanished for the','goodwill vanished for the','warmth vanished for the','affection vanished for the','fondness vanished for the','liking vanished for the','love vanished for the','admiration vanished for the','respect vanished for the','esteem vanished for the','regard vanished for the','appreciation vanished for the','gratitude vanished for the','thanks vanished for the','praise vanished for the','acclaim vanished for the','ovation vanished for the','cheering vanished for the','clapping vanished for the','laughter vanished for the','smiles vanished for the','grins vanished for the','wonder vanished for the','amazement vanished for the','astonishment vanished for the','surprise vanished for the','awe vanished for the','fascination vanished for the','enchantment vanished for the','captivation vanished for the','allure vanished for the','appeal vanished for the','attraction vanished for the','magnetism vanished for the','charisma vanished for the','glamour vanished for the','prestige vanished for the','status vanished for the','reputation vanished for the','fame vanished for the','renown vanished for the','notoriety vanished for the','popularity vanished for the','celebrity vanished for the','stardom vanished for the','glory vanished for the','honour vanished for the','pride vanished for the','dignity vanished for the','credibility vanished for the','authority vanished for the','influence vanished for the','power vanished for the','clout vanished for the','traction vanished for the','impetus vanished for the','sparkle vanished for the','shine vanished for the','glow vanished for the','radiance vanished for the','brilliance vanished for the','lustre vanished for the','sheen vanished for the','polish vanished for the','gloss vanished for the','aura vanished for the','halo vanished for the','interest disappeared for the','buzz disappeared for the','hype disappeared for the','enthusiasm disappeared for the','demand disappeared for the','excitement disappeared for the','applause disappeared for the','cheers disappeared for the','crowds disappeared for the','attendance disappeared for the','turnout disappeared for the','sales disappeared for the','support disappeared for the','energy disappeared for the','momentum disappeared for the','attention disappeared for the','publicity disappeared for the','coverage disappeared for the','curiosity disappeared for the','anticipation disappeared for the','appetite disappeared for the','fervour disappeared for the','zeal disappeared for the','passion disappeared for the','ardour disappeared for the','eagerness disappeared for the','hunger disappeared for the','craving disappeared for the','longing disappeared for the','desire disappeared for the','hope disappeared for the','morale disappeared for the','spirit disappeared for the','vigour disappeared for the','vitality disappeared for the','liveliness disappeared for the','fanfare disappeared for the','fuss disappeared for the','noise disappeared for the','thrill disappeared for the','delight disappeared for the','joy disappeared for the','pleasure disappeared for the','satisfaction disappeared for the','contentment disappeared for the','happiness disappeared for the','elation disappeared for the','euphoria disappeared for the','bliss disappeared for the','glee disappeared for the','merriment disappeared for the','cheer disappeared for the','goodwill disappeared for the','warmth disappeared for the','affection disappeared for the','fondness disappeared for the','liking disappeared for the','love disappeared for the','admiration disappeared for the','respect disappeared for the','esteem disappeared for the','regard disappeared for the','appreciation disappeared for the','gratitude disappeared for the','thanks disappeared for the','praise disappeared for the','acclaim disappeared for the','ovation disappeared for the','cheering disappeared for the','clapping disappeared for the','laughter disappeared for the','smiles disappeared for the','grins disappeared for the','wonder disappeared for the','amazement disappeared for the','astonishment disappeared for the','surprise disappeared for the','awe disappeared for the','fascination disappeared for the','enchantment disappeared for the','captivation disappeared for the','allure disappeared for the','appeal disappeared for the','attraction disappeared for the','magnetism disappeared for the','charisma disappeared for the','glamour disappeared for the','prestige disappeared for the','status disappeared for the','reputation disappeared for the','fame disappeared for the','renown disappeared for the','notoriety disappeared for the','popularity disappeared for the','celebrity disappeared for the','stardom disappeared for the','glory disappeared for the','honour disappeared for the','pride disappeared for the','dignity disappeared for the','credibility disappeared for the','authority disappeared for the','influence disappeared for the','power disappeared for the','clout disappeared for the','traction disappeared for the','impetus disappeared for the','sparkle disappeared for the','shine disappeared for the','glow disappeared for the','radiance disappeared for the','brilliance disappeared for the','lustre disappeared for the','sheen disappeared for the','polish disappeared for the','gloss disappeared for the','aura disappeared for the','halo disappeared for the','interest dried up for the','buzz dried up for the','hype dried up for the','enthusiasm dried up for the','demand dried up for the','excitement dried up for the','applause dried up for the','cheers dried up for the','crowds dried up for the','attendance dried up for the','turnout dried up for the','sales dried up for the','support dried up for the','energy dried up for the','momentum dried up for the','attention dried up for the','publicity dried up for the','coverage dried up for the','curiosity dried up for the','anticipation dried up for the','appetite dried up for the','fervour dried up for the','zeal dried up for the','passion dried up for the','ardour dried up for the','eagerness dried up for the','hunger dried up for the','craving dried up for the','longing dried up for the','desire dried up for the','hope dried up for the','morale dried up for the','spirit dried up for the','vigour dried up for the','vitality dried up for the','liveliness dried up for the','fanfare dried up for the','fuss dried up for the','noise dried up for the','thrill dried up for the','delight dried up for the','joy dried up for the','pleasure dried up for the','satisfaction dried up for the','contentment dried up for the','happiness dried up for the','elation dried up for the','euphoria dried up for the','bliss dried up for the','glee dried up for the','merriment dried up for the','cheer dried up for the','goodwill dried up for the','warmth dried up for the','affection dried up for the','fondness dried up for the','liking dried up for the','love dried up for the','admiration dried up for the','respect dried up for the','esteem dried up for the','regard dried up for the','appreciation dried up for the','gratitude dried up for the','thanks dried up for the','praise dried up for the','acclaim dried up for the','ovation dried up for the','cheering dried up for the','clapping dried up for the','laughter dried up for the','smiles dried up for the','grins dried up for the','wonder dried up for the','amazement dried up for the','astonishment dried up for the','surprise dried up for the','awe dried up for the','fascination dried up for the','enchantment dried up for the','captivation dried up for the','allure dried up for the','appeal dried up for the','attraction dried up for the','magnetism dried up for the','charisma dried up for the','glamour dried up for the','prestige dried up for the','status dried up for the','reputation dried up for the','fame dried up for the','renown dried up for the','notoriety dried up for the','popularity dried up for the','celebrity dried up for the','stardom dried up for the','glory dried up for the','honour dried up for the','pride dried up for the','dignity dried up for the','credibility dried up for the','authority dried up for the','influence dried up for the','power dried up for the','clout dried up for the','traction dried up for the','impetus dried up for the','sparkle dried up for the','shine dried up for the','glow dried up for the','radiance dried up for the','brilliance dried up for the','lustre dried up for the','sheen dried up for the','polish dried up for the','gloss dried up for the','aura dried up for the','halo dried up for the','interest petered out for the','buzz petered out for the','hype petered out for the','enthusiasm petered out for the','demand petered out for the','excitement petered out for the','applause petered out for the','cheers petered out for the','crowds petered out for the','attendance petered out for the','turnout petered out for the','sales petered out for the','support petered out for the','energy petered out for the','momentum petered out for the','attention petered out for the','publicity petered out for the','coverage petered out for the','curiosity petered out for the','anticipation petered out for the','appetite petered out for the','fervour petered out for the','zeal petered out for the','passion petered out for the','ardour petered out for the','eagerness petered out for the','hunger petered out for the','craving petered out for the','longing petered out for the','desire petered out for the','hope petered out for the','morale petered out for the','spirit petered out for the','vigour petered out for the','vitality petered out for the','liveliness petered out for the','fanfare petered out for the','fuss petered out for the','noise petered out for the','thrill petered out for the','delight petered out for the','joy petered out for the','pleasure petered out for the','satisfaction petered out for the','contentment petered out for the','happiness petered out for the','elation petered out for the','euphoria petered out for the','bliss petered out for the','glee petered out for the','merriment petered out for the','cheer petered out for the','goodwill petered out for the','warmth petered out for the','affection petered out for the','fondness petered out for the','liking petered out for the','love petered out for the','admiration petered out for the','respect petered out for the','esteem petered out for the','regard petered out for the','appreciation petered out for the','gratitude petered out for the','thanks petered out for the','praise petered out for the','acclaim petered out for the','ovation petered out for the','cheering petered out for the','clapping petered out for the','laughter petered out for the','smiles petered out for the','grins petered out for the','wonder petered out for the','amazement petered out for the','astonishment petered out for the','surprise petered out for the','awe petered out for the','fascination petered out for the','enchantment petered out for the','captivation petered out for the','allure petered out for the','appeal petered out for the','attraction petered out for the','magnetism petered out for the','charisma petered out for the','glamour petered out for the','prestige petered out for the','status petered out for the','reputation petered out for the','fame petered out for the','renown petered out for the','notoriety petered out for the','popularity petered out for the','celebrity petered out for the','stardom petered out for the','glory petered out for the','honour petered out for the','pride petered out for the','dignity petered out for the','credibility petered out for the','authority petered out for the','influence petered out for the','power petered out for the','clout petered out for the','traction petered out for the','impetus petered out for the','sparkle petered out for the','shine petered out for the','glow petered out for the','radiance petered out for the','brilliance petered out for the','lustre petered out for the','sheen petered out for the','polish petered out for the','gloss petered out for the','aura petered out for the','halo petered out for the','interest tapered off for the','buzz tapered off for the','hype tapered off for the','enthusiasm tapered off for the','demand tapered off for the','excitement tapered off for the','applause tapered off for the','cheers tapered off for the','crowds tapered off for the','attendance tapered off for the','turnout tapered off for the','sales tapered off for the','support tapered off for the','energy tapered off for the','momentum tapered off for the','attention tapered off for the','publicity tapered off for the','coverage tapered off for the','curiosity tapered off for the','anticipation tapered off for the','appetite tapered off for the','fervour tapered off for the','zeal tapered off for the','passion tapered off for the','ardour tapered off for the','eagerness tapered off for the','hunger tapered off for the','craving tapered off for the','longing tapered off for the','desire tapered off for the','hope tapered off for the','morale tapered off for the','spirit tapered off for the','vigour tapered off for the','vitality tapered off for the','liveliness tapered off for the','fanfare tapered off for the','fuss tapered off for the','noise tapered off for the','thrill tapered off for the','delight tapered off for the','joy tapered off for the','pleasure tapered off for the','satisfaction tapered off for the','contentment tapered off for the','happiness tapered off for the','elation tapered off for the','euphoria tapered off for the','bliss tapered off for the','glee tapered off for the','merriment tapered off for the','cheer tapered off for the','goodwill tapered off for the','warmth tapered off for the','affection tapered off for the','fondness tapered off for the','liking tapered off for the','love tapered off for the','admiration tapered off for the','respect tapered off for the','esteem tapered off for the','regard tapered off for the','appreciation tapered off for the','gratitude tapered off for the','thanks tapered off for the','praise tapered off for the','acclaim tapered off for the','ovation tapered off for the','cheering tapered off for the','clapping tapered off for the','laughter tapered off for the','smiles tapered off for the','grins tapered off for the','wonder tapered off for the','amazement tapered off for the','astonishment tapered off for the','surprise tapered off for the','awe tapered off for the','fascination tapered off for the','enchantment tapered off for the','captivation tapered off for the','allure tapered off for the','appeal tapered off for the','attraction tapered off for the','magnetism tapered off for the','charisma tapered off for the','glamour tapered off for the','prestige tapered off for the','status tapered off for the','reputation tapered off for the','fame tapered off for the','renown tapered off for the','notoriety tapered off for the','popularity tapered off for the','celebrity tapered off for the','stardom tapered off for the','glory tapered off for the','honour tapered off for the','pride tapered off for the','dignity tapered off for the','credibility tapered off for the','authority tapered off for the','influence tapered off for the','power tapered off for the','clout tapered off for the','traction tapered off for the','impetus tapered off for the','sparkle tapered off for the','shine tapered off for the','glow tapered off for the','radiance tapered off for the','brilliance tapered off for the','lustre tapered off for the','sheen tapered off for the','polish tapered off for the','gloss tapered off for the','aura tapered off for the','halo tapered off for the','interest ebbed for the','buzz ebbed for the','hype ebbed for the','enthusiasm ebbed for the','demand ebbed for the','excitement ebbed for the','applause ebbed for the','cheers ebbed for the','crowds ebbed for the','attendance ebbed for the','turnout ebbed for the','sales ebbed for the','support ebbed for the','energy ebbed for the','momentum ebbed for the','attention ebbed for the','publicity ebbed for the','coverage ebbed for the','curiosity ebbed for the','anticipation ebbed for the','appetite ebbed for the','fervour ebbed for the','zeal ebbed for the','passion ebbed for the','ardour ebbed for the','eagerness ebbed for the','hunger ebbed for the','craving ebbed for the','longing ebbed for the','desire ebbed for the','hope ebbed for the','morale ebbed for the','spirit ebbed for the','vigour ebbed for the','vitality ebbed for the','liveliness ebbed for the','fanfare ebbed for the','fuss ebbed for the','noise ebbed for the','thrill ebbed for the','delight ebbed for the','joy ebbed for the','pleasure ebbed for the','satisfaction ebbed for the','contentment ebbed for the','happiness ebbed for the','elation ebbed for the','euphoria ebbed for the','bliss ebbed for the','glee ebbed for the','merriment ebbed for the','cheer ebbed for the','goodwill ebbed for the','warmth ebbed for the','affection ebbed for the','fondness ebbed for the','liking ebbed for the','love ebbed for the','admiration ebbed for the','respect ebbed for the','esteem ebbed for the','regard ebbed for the','appreciation ebbed for the','gratitude ebbed for the','thanks ebbed for the','praise ebbed for the','acclaim ebbed for the','ovation ebbed for the','cheering ebbed for the','clapping ebbed for the','laughter ebbed for the','smiles ebbed for the','grins ebbed for the','wonder ebbed for the','amazement ebbed for the','astonishment ebbed for the','surprise ebbed for the','awe ebbed for the','fascination ebbed for the','enchantment ebbed for the','captivation ebbed for the','allure ebbed for the','appeal ebbed for the','attraction ebbed for the','magnetism ebbed for the','charisma ebbed for the','glamour ebbed for the','prestige ebbed for the','status ebbed for the','reputation ebbed for the','fame ebbed for the','renown ebbed for the','notoriety ebbed for the','popularity ebbed for the','celebrity ebbed for the','stardom ebbed for the','glory ebbed for the','honour ebbed for the','pride ebbed for the','dignity ebbed for the','credibility ebbed for the','authority ebbed for the','influence ebbed for the','power ebbed for the','clout ebbed for the','traction ebbed for the','impetus ebbed for the','sparkle ebbed for the','shine ebbed for the','glow ebbed for the','radiance ebbed for the','brilliance ebbed for the','lustre ebbed for the','sheen ebbed for the','polish ebbed for the','gloss ebbed for the','aura ebbed for the','halo ebbed for the','interest thinned for the','buzz thinned for the','hype thinned for the','enthusiasm thinned for the','demand thinned for the','excitement thinned for the','applause thinned for the','cheers thinned for the','crowds thinned for the','attendance thinned for the','turnout thinned for the','sales thinned for the','support thinned for the','energy thinned for the','momentum thinned for the','attention thinned for the','publicity thinned for the','coverage thinned for the','curiosity thinned for the','anticipation thinned for the','appetite thinned for the','fervour thinned for the','zeal thinned for the','passion thinned for the','ardour thinned for the','eagerness thinned for the','hunger thinned for the','craving thinned for the','longing thinned for the','desire thinned for the','hope thinned for the','morale thinned for the','spirit thinned for the','vigour thinned for the','vitality thinned for the','liveliness thinned for the','fanfare thinned for the','fuss thinned for the','noise thinned for the','thrill thinned for the','delight thinned for the','joy thinned for the','pleasure thinned for the','satisfaction thinned for the','contentment thinned for the','happiness thinned for the','elation thinned for the','euphoria thinned for the','bliss thinned for the','glee thinned for the','merriment thinned for the','cheer thinned for the','goodwill thinned for the','warmth thinned for the','affection thinned for the','fondness thinned for the','liking thinned for the','love thinned for the','admiration thinned for the','respect thinned for the','esteem thinned for the','regard thinned for the','appreciation thinned for the','gratitude thinned for the','thanks thinned for the','praise thinned for the','acclaim thinned for the','ovation thinned for the','cheering thinned for the','clapping thinned for the','laughter thinned for the','smiles thinned for the','grins thinned for the','wonder thinned for the','amazement thinned for the','astonishment thinned for the','surprise thinned for the','awe thinned for the','fascination thinned for the','enchantment thinned for the','captivation thinned for the','allure thinned for the','appeal thinned for the','attraction thinned for the','magnetism thinned for the','charisma thinned for the','glamour thinned for the','prestige thinned for the','status thinned for the','reputation thinned for the','fame thinned for the','renown thinned for the','notoriety thinned for the','popularity thinned for the','celebrity thinned for the','stardom thinned for the','glory thinned for the','honour thinned for the','pride thinned for the','dignity thinned for the','credibility thinned for the','authority thinned for the','influence thinned for the','power thinned for the','clout thinned for the','traction thinned for the','impetus thinned for the','sparkle thinned for the','shine thinned for the','glow thinned for the','radiance thinned for the','brilliance thinned for the','lustre thinned for the','sheen thinned for the','polish thinned for the','gloss thinned for the','aura thinned for the','halo thinned for the','interest sagged for the','buzz sagged for the','hype sagged for the','enthusiasm sagged for the','demand sagged for the','excitement sagged for the','applause sagged for the','cheers sagged for the','crowds sagged for the','attendance sagged for the','turnout sagged for the','sales sagged for the','support sagged for the','energy sagged for the','momentum sagged for the','attention sagged for the','publicity sagged for the','coverage sagged for the','curiosity sagged for the','anticipation sagged for the','appetite sagged for the','fervour sagged for the','zeal sagged for the','passion sagged for the','ardour sagged for the','eagerness sagged for the','hunger sagged for the','craving sagged for the','longing sagged for the','desire sagged for the','hope sagged for the','morale sagged for the','spirit sagged for the','vigour sagged for the','vitality sagged for the','liveliness sagged for the','fanfare sagged for the','fuss sagged for the','noise sagged for the','thrill sagged for the','delight sagged for the','joy sagged for the','pleasure sagged for the','satisfaction sagged for the','contentment sagged for the','happiness sagged for the','elation sagged for the','euphoria sagged for the','bliss sagged for the','glee sagged for the','merriment sagged for the','cheer sagged for the','goodwill sagged for the','warmth sagged for the','affection sagged for the','fondness sagged for the','liking sagged for the','love sagged for the','admiration sagged for the','respect sagged for the','esteem sagged for the','regard sagged for the','appreciation sagged for the','gratitude sagged for the','thanks sagged for the','praise sagged for the','acclaim sagged for the','ovation sagged for the','cheering sagged for the','clapping sagged for the','laughter sagged for the','smiles sagged for the','grins sagged for the','wonder sagged for the','amazement sagged for the','astonishment sagged for the','surprise sagged for the','awe sagged for the','fascination sagged for the','enchantment sagged for the','captivation sagged for the','allure sagged for the','appeal sagged for the','attraction sagged for the','magnetism sagged for the','charisma sagged for the','glamour sagged for the','prestige sagged for the','status sagged for the','reputation sagged for the','fame sagged for the','renown sagged for the','notoriety sagged for the','popularity sagged for the','celebrity sagged for the','stardom sagged for the','glory sagged for the','honour sagged for the','pride sagged for the','dignity sagged for the','credibility sagged for the','authority sagged for the','influence sagged for the','power sagged for the','clout sagged for the','traction sagged for the','impetus sagged for the','sparkle sagged for the','shine sagged for the','glow sagged for the','radiance sagged for the','brilliance sagged for the','lustre sagged for the','sheen sagged for the','polish sagged for the','gloss sagged for the','aura sagged for the','halo sagged for the','interest plunged for the','buzz plunged for the','hype plunged for the','enthusiasm plunged for the','demand plunged for the','excitement plunged for the','applause plunged for the','cheers plunged for the','crowds plunged for the','attendance plunged for the','turnout plunged for the','sales plunged for the','support plunged for the','energy plunged for the','momentum plunged for the','attention plunged for the','publicity plunged for the','coverage plunged for the','curiosity plunged for the','anticipation plunged for the','appetite plunged for the','fervour plunged for the','zeal plunged for the','passion plunged for the','ardour plunged for the','eagerness plunged for the','hunger plunged for the','craving plunged for the','longing plunged for the','desire plunged for the','hope plunged for the','morale plunged for the','spirit plunged for the','vigour plunged for the','vitality plunged for the','liveliness plunged for the','fanfare plunged for the','fuss plunged for the','noise plunged for the','thrill plunged for the','delight plunged for the','joy plunged for the','pleasure plunged for the','satisfaction plunged for the','contentment plunged for the','happiness plunged for the','elation plunged for the','euphoria plunged for the','bliss plunged for the','glee plunged for the','merriment plunged for the','cheer plunged for the','goodwill plunged for the','warmth plunged for the','affection plunged for the','fondness plunged for the','liking plunged for the','love plunged for the','admiration plunged for the','respect plunged for the','esteem plunged for the','regard plunged for the','appreciation plunged for the','gratitude plunged for the','thanks plunged for the','praise plunged for the','acclaim plunged for the','ovation plunged for the','cheering plunged for the','clapping plunged for the','laughter plunged for the','smiles plunged for the','grins plunged for the','wonder plunged for the','amazement plunged for the','astonishment plunged for the','surprise plunged for the','awe plunged for the','fascination plunged for the','enchantment plunged for the','captivation plunged for the','allure plunged for the','appeal plunged for the','attraction plunged for the','magnetism plunged for the','charisma plunged for the','glamour plunged for the','prestige plunged for the','status plunged for the','reputation plunged for the','fame plunged for the','renown plunged for the','notoriety plunged for the','popularity plunged for the','celebrity plunged for the','stardom plunged for the','glory plunged for the','honour plunged for the','pride plunged for the','dignity plunged for the','credibility plunged for the','authority plunged for the','influence plunged for the','power plunged for the','clout plunged for the','traction plunged for the','impetus plunged for the','sparkle plunged for the','shine plunged for the','glow plunged for the','radiance plunged for the','brilliance plunged for the','lustre plunged for the','sheen plunged for the','polish plunged for the','gloss plunged for the','aura plunged for the','halo plunged for the','interest collapsed for the','buzz collapsed for the','hype collapsed for the','enthusiasm collapsed for the','demand collapsed for the','excitement collapsed for the','applause collapsed for the','cheers collapsed for the','crowds collapsed for the','attendance collapsed for the','turnout collapsed for the','sales collapsed for the','support collapsed for the','energy collapsed for the','momentum collapsed for the','attention collapsed for the','publicity collapsed for the','coverage collapsed for the','curiosity collapsed for the','anticipation collapsed for the','appetite collapsed for the','fervour collapsed for the','zeal collapsed for the','passion collapsed for the','ardour collapsed for the','eagerness collapsed for the','hunger collapsed for the','craving collapsed for the','longing collapsed for the','desire collapsed for the','hope collapsed for the','morale collapsed for the','spirit collapsed for the','vigour collapsed for the','vitality collapsed for the','liveliness collapsed for the','fanfare collapsed for the','fuss collapsed for the','noise collapsed for the','thrill collapsed for the','delight collapsed for the','joy collapsed for the','pleasure collapsed for the','satisfaction collapsed for the','contentment collapsed for the','happiness collapsed for the','elation collapsed for the','euphoria collapsed for the','bliss collapsed for the','glee collapsed for the','merriment collapsed for the','cheer collapsed for the','goodwill collapsed for the','warmth collapsed for the','affection collapsed for the','fondness collapsed for the','liking collapsed for the','love collapsed for the','admiration collapsed for the','respect collapsed for the','esteem collapsed for the','regard collapsed for the','appreciation collapsed for the','gratitude collapsed for the','thanks collapsed for the','praise collapsed for the','acclaim collapsed for the','ovation collapsed for the','cheering collapsed for the','clapping collapsed for the','laughter collapsed for the','smiles collapsed for the','grins collapsed for the','wonder collapsed for the','amazement collapsed for the','astonishment collapsed for the','surprise collapsed for the','awe collapsed for the','fascination collapsed for the','enchantment collapsed for the','captivation collapsed for the','allure collapsed for the','appeal collapsed for the','attraction collapsed for the','magnetism collapsed for the','charisma collapsed for the','glamour collapsed for the','prestige collapsed for the','status collapsed for the','reputation collapsed for the','fame collapsed for the','renown collapsed for the','notoriety collapsed for the','popularity collapsed for the','celebrity collapsed for the','stardom collapsed for the','glory collapsed for the','honour collapsed for the','pride collapsed for the','dignity collapsed for the','credibility collapsed for the','authority collapsed for the','influence collapsed for the','power collapsed for the','clout collapsed for the','traction collapsed for the','impetus collapsed for the','sparkle collapsed for the','shine collapsed for the','glow collapsed for the','radiance collapsed for the','brilliance collapsed for the','lustre collapsed for the','sheen collapsed for the','polish collapsed for the','gloss collapsed for the','aura collapsed for the','halo collapsed for the','interest faded into nothing for the','buzz faded into nothing for the','hype faded into nothing for the','enthusiasm faded into nothing for the','demand faded into nothing for the','excitement faded into nothing for the','applause faded into nothing for the','cheers faded into nothing for the','crowds faded into nothing for the','attendance faded into nothing for the','turnout faded into nothing for the','sales faded into nothing for the','support faded into nothing for the','energy faded into nothing for the','momentum faded into nothing for the','attention faded into nothing for the','publicity faded into nothing for the','coverage faded into nothing for the','curiosity faded into nothing for the','anticipation faded into nothing for the','appetite faded into nothing for the','fervour faded into nothing for the','zeal faded into nothing for the','passion faded into nothing for the','ardour faded into nothing for the','eagerness faded into nothing for the','hunger faded into nothing for the','craving faded into nothing for the','longing faded into nothing for the','desire faded into nothing for the','hope faded into nothing for the','morale faded into nothing for the','spirit faded into nothing for the','vigour faded into nothing for the','vitality faded into nothing for the','liveliness faded into nothing for the','fanfare faded into nothing for the','fuss faded into nothing for the','noise faded into nothing for the','thrill faded into nothing for the','delight faded into nothing for the','joy faded into nothing for the','pleasure faded into nothing for the','satisfaction faded into nothing for the','contentment faded into nothing for the','happiness faded into nothing for the','elation faded into nothing for the','euphoria faded into nothing for the','bliss faded into nothing for the','glee faded into nothing for the','merriment faded into nothing for the','cheer faded into nothing for the','goodwill faded into nothing for the','warmth faded into nothing for the','affection faded into nothing for the','fondness faded into nothing for the','liking faded into nothing for the','love faded into nothing for the','admiration faded into nothing for the','respect faded into nothing for the','esteem faded into nothing for the','regard faded into nothing for the','appreciation faded into nothing for the','gratitude faded into nothing for the','thanks faded into nothing for the','praise faded into nothing for the','acclaim faded into nothing for the','ovation faded into nothing for the','cheering faded into nothing for the','clapping faded into nothing for the','laughter faded into nothing for the','smiles faded into nothing for the','grins faded into nothing for the','wonder faded into nothing for the','amazement faded into nothing for the','astonishment faded into nothing for the','surprise faded into nothing for the','awe faded into nothing for the','fascination faded into nothing for the','enchantment faded into nothing for the','captivation faded into nothing for the','allure faded into nothing for the','appeal faded into nothing for the','attraction faded into nothing for the','magnetism faded into nothing for the','charisma faded into nothing for the','glamour faded into nothing for the','prestige faded into nothing for the','status faded into nothing for the','reputation faded into nothing for the','fame faded into nothing for the','renown faded into nothing for the','notoriety faded into nothing for the','popularity faded into nothing for the','celebrity faded into nothing for the','stardom faded into nothing for the','glory faded into nothing for the','honour faded into nothing for the','pride faded into nothing for the','dignity faded into nothing for the','credibility faded into nothing for the','authority faded into nothing for the','influence faded into nothing for the','power faded into nothing for the','clout faded into nothing for the','traction faded into nothing for the','impetus faded into nothing for the','sparkle faded into nothing for the','shine faded into nothing for the','glow faded into nothing for the','radiance faded into nothing for the','brilliance faded into nothing for the','lustre faded into nothing for the','sheen faded into nothing for the','polish faded into nothing for the','gloss faded into nothing for the','aura faded into nothing for the','halo faded into nothing for the','interest faded down for the','buzz faded down for the','hype faded down for the','enthusiasm faded down for the','demand faded down for the','excitement faded down for the','applause faded down for the','cheers faded down for the','crowds faded down for the','attendance faded down for the','turnout faded down for the','sales faded down for the','support faded down for the','energy faded down for the','momentum faded down for the','attention faded down for the','publicity faded down for the','coverage faded down for the','curiosity faded down for the','anticipation faded down for the','appetite faded down for the','fervour faded down for the','zeal faded down for the','passion faded down for the','ardour faded down for the','eagerness faded down for the','hunger faded down for the','craving faded down for the','longing faded down for the','desire faded down for the','hope faded down for the','morale faded down for the','spirit faded down for the','vigour faded down for the','vitality faded down for the','liveliness faded down for the','fanfare faded down for the','fuss faded down for the','noise faded down for the','thrill faded down for the','delight faded down for the','joy faded down for the','pleasure faded down for the','satisfaction faded down for the','contentment faded down for the','happiness faded down for the','elation faded down for the','euphoria faded down for the','bliss faded down for the','glee faded down for the','merriment faded down for the','cheer faded down for the','goodwill faded down for the','warmth faded down for the','affection faded down for the','fondness faded down for the','liking faded down for the','love faded down for the','admiration faded down for the','respect faded down for the','esteem faded down for the','regard faded down for the','appreciation faded down for the','gratitude faded down for the','thanks faded down for the','praise faded down for the','acclaim faded down for the','ovation faded down for the','cheering faded down for the','clapping faded down for the','laughter faded down for the','smiles faded down for the','grins faded down for the','wonder faded down for the','amazement faded down for the','astonishment faded down for the','surprise faded down for the','awe faded down for the','fascination faded down for the','enchantment faded down for the','captivation faded down for the','allure faded down for the','appeal faded down for the','attraction faded down for the','magnetism faded down for the','charisma faded down for the','glamour faded down for the','prestige faded down for the','status faded down for the','reputation faded down for the','fame faded down for the','renown faded down for the','notoriety faded down for the','popularity faded down for the','celebrity faded down for the','stardom faded down for the','glory faded down for the','honour faded down for the','pride faded down for the','dignity faded down for the','credibility faded down for the','authority faded down for the','influence faded down for the','power faded down for the','clout faded down for the','traction faded down for the','impetus faded down for the','sparkle faded down for the','shine faded down for the','glow faded down for the','radiance faded down for the','brilliance faded down for the','lustre faded down for the','sheen faded down for the','polish faded down for the','gloss faded down for the','aura faded down for the','halo faded down for the','interest quieted down for the','buzz quieted down for the','hype quieted down for the','enthusiasm quieted down for the','demand quieted down for the','excitement quieted down for the','applause quieted down for the','cheers quieted down for the','crowds quieted down for the','attendance quieted down for the','turnout quieted down for the','sales quieted down for the','support quieted down for the','energy quieted down for the','momentum quieted down for the','attention quieted down for the','publicity quieted down for the','coverage quieted down for the','curiosity quieted down for the','anticipation quieted down for the','appetite quieted down for the','fervour quieted down for the','zeal quieted down for the','passion quieted down for the','ardour quieted down for the','eagerness quieted down for the','hunger quieted down for the','craving quieted down for the','longing quieted down for the','desire quieted down for the','hope quieted down for the','morale quieted down for the','spirit quieted down for the','vigour quieted down for the','vitality quieted down for the','liveliness quieted down for the','fanfare quieted down for the','fuss quieted down for the','noise quieted down for the','thrill quieted down for the','delight quieted down for the','joy quieted down for the','pleasure quieted down for the','satisfaction quieted down for the','contentment quieted down for the','happiness quieted down for the','elation quieted down for the','euphoria quieted down for the','bliss quieted down for the','glee quieted down for the','merriment quieted down for the','cheer quieted down for the','goodwill quieted down for the','warmth quieted down for the','affection quieted down for the','fondness quieted down for the','liking quieted down for the','love quieted down for the','admiration quieted down for the','respect quieted down for the','esteem quieted down for the','regard quieted down for the','appreciation quieted down for the','gratitude quieted down for the','thanks quieted down for the','praise quieted down for the','acclaim quieted down for the','ovation quieted down for the','cheering quieted down for the','clapping quieted down for the','laughter quieted down for the','smiles quieted down for the','grins quieted down for the','wonder quieted down for the','amazement quieted down for the','astonishment quieted down for the','surprise quieted down for the','awe quieted down for the','fascination quieted down for the','enchantment quieted down for the','captivation quieted down for the','allure quieted down for the','appeal quieted down for the','attraction quieted down for the','magnetism quieted down for the','charisma quieted down for the','glamour quieted down for the','prestige quieted down for the','status quieted down for the','reputation quieted down for the','fame quieted down for the','renown quieted down for the','notoriety quieted down for the','popularity quieted down for the','celebrity quieted down for the','stardom quieted down for the','glory quieted down for the','honour quieted down for the','pride quieted down for the','dignity quieted down for the','credibility quieted down for the','authority quieted down for the','influence quieted down for the','power quieted down for the','clout quieted down for the','traction quieted down for the','impetus quieted down for the','sparkle quieted down for the','shine quieted down for the','glow quieted down for the','radiance quieted down for the','brilliance quieted down for the','lustre quieted down for the','sheen quieted down for the','polish quieted down for the','gloss quieted down for the','aura quieted down for the','halo quieted down for the','interest softened down for the','buzz softened down for the','hype softened down for the','enthusiasm softened down for the','demand softened down for the','excitement softened down for the','applause softened down for the','cheers softened down for the','crowds softened down for the','attendance softened down for the','turnout softened down for the','sales softened down for the','support softened down for the','energy softened down for the','momentum softened down for the','attention softened down for the','publicity softened down for the','coverage softened down for the','curiosity softened down for the','anticipation softened down for the','appetite softened down for the','fervour softened down for the','zeal softened down for the','passion softened down for the','ardour softened down for the','eagerness softened down for the','hunger softened down for the','craving softened down for the','longing softened down for the','desire softened down for the','hope softened down for the','morale softened down for the','spirit softened down for the','vigour softened down for the','vitality softened down for the','liveliness softened down for the','fanfare softened down for the','fuss softened down for the','noise softened down for the','thrill softened down for the','delight softened down for the','joy softened down for the','pleasure softened down for the','satisfaction softened down for the','contentment softened down for the','happiness softened down for the','elation softened down for the','euphoria softened down for the','bliss softened down for the','glee softened down for the','merriment softened down for the','cheer softened down for the','goodwill softened down for the','warmth softened down for the','affection softened down for the','fondness softened down for the','liking softened down for the','love softened down for the','admiration softened down for the','respect softened down for the','esteem softened down for the','regard softened down for the','appreciation softened down for the','gratitude softened down for the','thanks softened down for the','praise softened down for the','acclaim softened down for the','ovation softened down for the','cheering softened down for the','clapping softened down for the','laughter softened down for the','smiles softened down for the','grins softened down for the','wonder softened down for the','amazement softened down for the','astonishment softened down for the','surprise softened down for the','awe softened down for the','fascination softened down for the','enchantment softened down for the','captivation softened down for the','allure softened down for the','appeal softened down for the','attraction softened down for the','magnetism softened down for the','charisma softened down for the','glamour softened down for the','prestige softened down for the','status softened down for the','reputation softened down for the','fame softened down for the','renown softened down for the','notoriety softened down for the','popularity softened down for the','celebrity softened down for the','stardom softened down for the','glory softened down for the','honour softened down for the','pride softened down for the','dignity softened down for the','credibility softened down for the','authority softened down for the','influence softened down for the','power softened down for the','clout softened down for the','traction softened down for the','impetus softened down for the','sparkle softened down for the','shine softened down for the','glow softened down for the','radiance softened down for the','brilliance softened down for the','lustre softened down for the','sheen softened down for the','polish softened down for the','gloss softened down for the','aura softened down for the','halo softened down for the','interest eased down for the','buzz eased down for the','hype eased down for the','enthusiasm eased down for the','demand eased down for the','excitement eased down for the','applause eased down for the','cheers eased down for the','crowds eased down for the','attendance eased down for the','turnout eased down for the','sales eased down for the','support eased down for the','energy eased down for the','momentum eased down for the','attention eased down for the','publicity eased down for the','coverage eased down for the','curiosity eased down for the','anticipation eased down for the','appetite eased down for the','fervour eased down for the','zeal eased down for the','passion eased down for the','ardour eased down for the','eagerness eased down for the','hunger eased down for the','craving eased down for the','longing eased down for the','desire eased down for the','hope eased down for the','morale eased down for the','spirit eased down for the','vigour eased down for the','vitality eased down for the','liveliness eased down for the','fanfare eased down for the','fuss eased down for the','noise eased down for the','thrill eased down for the','delight eased down for the','joy eased down for the','pleasure eased down for the','satisfaction eased down for the','contentment eased down for the','happiness eased down for the','elation eased down for the','euphoria eased down for the','bliss eased down for the','glee eased down for the','merriment eased down for the','cheer eased down for the','goodwill eased down for the','warmth eased down for the','affection eased down for the','fondness eased down for the','liking eased down for the','love eased down for the','admiration eased down for the','respect eased down for the','esteem eased down for the','regard eased down for the','appreciation eased down for the','gratitude eased down for the','thanks eased down for the','praise eased down for the','acclaim eased down for the','ovation eased down for the','cheering eased down for the','clapping eased down for the','laughter eased down for the','smiles eased down for the','grins eased down for the','wonder eased down for the','amazement eased down for the','astonishment eased down for the','surprise eased down for the','awe eased down for the','fascination eased down for the','enchantment eased down for the','captivation eased down for the','allure eased down for the','appeal eased down for the','attraction eased down for the','magnetism eased down for the','charisma eased down for the','glamour eased down for the','prestige eased down for the','status eased down for the','reputation eased down for the','fame eased down for the','renown eased down for the','notoriety eased down for the','popularity eased down for the','celebrity eased down for the','stardom eased down for the','glory eased down for the','honour eased down for the','pride eased down for the','dignity eased down for the','credibility eased down for the','authority eased down for the','influence eased down for the','power eased down for the','clout eased down for the','traction eased down for the','impetus eased down for the','sparkle eased down for the','shine eased down for the','glow eased down for the','radiance eased down for the','brilliance eased down for the','lustre eased down for the','sheen eased down for the','polish eased down for the','gloss eased down for the','aura eased down for the','halo eased down for the','interest dipped for the','buzz dipped for the','hype dipped for the','enthusiasm dipped for the','demand dipped for the','excitement dipped for the','applause dipped for the','cheers dipped for the','crowds dipped for the','attendance dipped for the','turnout dipped for the','sales dipped for the','support dipped for the','energy dipped for the','momentum dipped for the','attention dipped for the','publicity dipped for the','coverage dipped for the','curiosity dipped for the','anticipation dipped for the','appetite dipped for the','fervour dipped for the','zeal dipped for the','passion dipped for the','ardour dipped for the','eagerness dipped for the','hunger dipped for the','craving dipped for the','longing dipped for the','desire dipped for the','hope dipped for the','morale dipped for the','spirit dipped for the','vigour dipped for the','vitality dipped for the','liveliness dipped for the','fanfare dipped for the','fuss dipped for the','noise dipped for the','thrill dipped for the','delight dipped for the','joy dipped for the','pleasure dipped for the','satisfaction dipped for the','contentment dipped for the','happiness dipped for the','elation dipped for the','euphoria dipped for the','bliss dipped for the','glee dipped for the','merriment dipped for the','cheer dipped for the','goodwill dipped for the','warmth dipped for the','affection dipped for the','fondness dipped for the','liking dipped for the','love dipped for the','admiration dipped for the','respect dipped for the','esteem dipped for the','regard dipped for the','appreciation dipped for the','gratitude dipped for the','thanks dipped for the','praise dipped for the','acclaim dipped for the','ovation dipped for the','cheering dipped for the','clapping dipped for the','laughter dipped for the','smiles dipped for the','grins dipped for the','wonder dipped for the','amazement dipped for the','astonishment dipped for the','surprise dipped for the','awe dipped for the','fascination dipped for the','enchantment dipped for the','captivation dipped for the','allure dipped for the','appeal dipped for the','attraction dipped for the','magnetism dipped for the','charisma dipped for the','glamour dipped for the','prestige dipped for the','status dipped for the','reputation dipped for the','fame dipped for the','renown dipped for the','notoriety dipped for the','popularity dipped for the','celebrity dipped for the','stardom dipped for the','glory dipped for the','honour dipped for the','pride dipped for the','dignity dipped for the','credibility dipped for the','authority dipped for the','influence dipped for the','power dipped for the','clout dipped for the','traction dipped for the','impetus dipped for the','sparkle dipped for the','shine dipped for the','glow dipped for the','radiance dipped for the','brilliance dipped for the','lustre dipped for the','sheen dipped for the','polish dipped for the','gloss dipped for the','aura dipped for the','halo dipped for the','interest tumbled for the','buzz tumbled for the','hype tumbled for the','enthusiasm tumbled for the','demand tumbled for the','excitement tumbled for the','applause tumbled for the','cheers tumbled for the','crowds tumbled for the','attendance tumbled for the','turnout tumbled for the','sales tumbled for the','support tumbled for the','energy tumbled for the','momentum tumbled for the','attention tumbled for the','publicity tumbled for the','coverage tumbled for the','curiosity tumbled for the','anticipation tumbled for the','appetite tumbled for the','fervour tumbled for the','zeal tumbled for the','passion tumbled for the','ardour tumbled for the','eagerness tumbled for the','hunger tumbled for the','craving tumbled for the','longing tumbled for the','desire tumbled for the','hope tumbled for the','morale tumbled for the','spirit tumbled for the','vigour tumbled for the','vitality tumbled for the','liveliness tumbled for the','fanfare tumbled for the','fuss tumbled for the','noise tumbled for the','thrill tumbled for the','delight tumbled for the','joy tumbled for the','pleasure tumbled for the','satisfaction tumbled for the','contentment tumbled for the','happiness tumbled for the','elation tumbled for the','euphoria tumbled for the','bliss tumbled for the','glee tumbled for the','merriment tumbled for the','cheer tumbled for the','goodwill tumbled for the','warmth tumbled for the','affection tumbled for the','fondness tumbled for the','liking tumbled for the','love tumbled for the','admiration tumbled for the','respect tumbled for the','esteem tumbled for the','regard tumbled for the','appreciation tumbled for the','gratitude tumbled for the','thanks tumbled for the','praise tumbled for the','acclaim tumbled for the','ovation tumbled for the','cheering tumbled for the','clapping tumbled for the','laughter tumbled for the','smiles tumbled for the','grins tumbled for the','wonder tumbled for the','amazement tumbled for the','astonishment tumbled for the','surprise tumbled for the','awe tumbled for the','fascination tumbled for the','enchantment tumbled for the','captivation tumbled for the','allure tumbled for the','appeal tumbled for the','attraction tumbled for the','magnetism tumbled for the','charisma tumbled for the','glamour tumbled for the','prestige tumbled for the','status tumbled for the','reputation tumbled for the','fame tumbled for the','renown tumbled for the','notoriety tumbled for the','popularity tumbled for the','celebrity tumbled for the','stardom tumbled for the','glory tumbled for the','honour tumbled for the','pride tumbled for the','dignity tumbled for the','credibility tumbled for the','authority tumbled for the','influence tumbled for the','power tumbled for the','clout tumbled for the','traction tumbled for the','impetus tumbled for the','sparkle tumbled for the','shine tumbled for the','glow tumbled for the','radiance tumbled for the','brilliance tumbled for the','lustre tumbled for the','sheen tumbled for the','polish tumbled for the','gloss tumbled for the','aura tumbled for the','halo tumbled for the','interest toppled for the','buzz toppled for the','hype toppled for the','enthusiasm toppled for the','demand toppled for the','excitement toppled for the','applause toppled for the','cheers toppled for the','crowds toppled for the','attendance toppled for the','turnout toppled for the','sales toppled for the','support toppled for the','energy toppled for the','momentum toppled for the','attention toppled for the','publicity toppled for the','coverage toppled for the','curiosity toppled for the','anticipation toppled for the','appetite toppled for the','fervour toppled for the','zeal toppled for the','passion toppled for the','ardour toppled for the','eagerness toppled for the','hunger toppled for the','craving toppled for the','longing toppled for the','desire toppled for the','hope toppled for the','morale toppled for the','spirit toppled for the','vigour toppled for the','vitality toppled for the','liveliness toppled for the','fanfare toppled for the','fuss toppled for the','noise toppled for the','thrill toppled for the','delight toppled for the','joy toppled for the','pleasure toppled for the','satisfaction toppled for the','contentment toppled for the','happiness toppled for the','elation toppled for the','euphoria toppled for the','bliss toppled for the','glee toppled for the','merriment toppled for the','cheer toppled for the','goodwill toppled for the','warmth toppled for the','affection toppled for the','fondness toppled for the','liking toppled for the','love toppled for the','admiration toppled for the','respect toppled for the','esteem toppled for the','regard toppled for the','appreciation toppled for the','gratitude toppled for the','thanks toppled for the','praise toppled for the','acclaim toppled for the','ovation toppled for the','cheering toppled for the','clapping toppled for the','laughter toppled for the','smiles toppled for the','grins toppled for the','wonder toppled for the','amazement toppled for the','astonishment toppled for the','surprise toppled for the','awe toppled for the','fascination toppled for the','enchantment toppled for the','captivation toppled for the','allure toppled for the','appeal toppled for the','attraction toppled for the','magnetism toppled for the','charisma toppled for the','glamour toppled for the','prestige toppled for the','status toppled for the','reputation toppled for the','fame toppled for the','renown toppled for the','notoriety toppled for the','popularity toppled for the','celebrity toppled for the','stardom toppled for the','glory toppled for the','honour toppled for the','pride toppled for the','dignity toppled for the','credibility toppled for the','authority toppled for the','influence toppled for the','power toppled for the','clout toppled for the','traction toppled for the','impetus toppled for the','sparkle toppled for the','shine toppled for the','glow toppled for the','radiance toppled for the','brilliance toppled for the','lustre toppled for the','sheen toppled for the','polish toppled for the','gloss toppled for the','aura toppled for the','halo toppled for the','interest wilted away for the','buzz wilted away for the','hype wilted away for the','enthusiasm wilted away for the','demand wilted away for the','excitement wilted away for the','applause wilted away for the','cheers wilted away for the','crowds wilted away for the','attendance wilted away for the','turnout wilted away for the','sales wilted away for the','support wilted away for the','energy wilted away for the','momentum wilted away for the','attention wilted away for the','publicity wilted away for the','coverage wilted away for the','curiosity wilted away for the','anticipation wilted away for the','appetite wilted away for the','fervour wilted away for the','zeal wilted away for the','passion wilted away for the','ardour wilted away for the','eagerness wilted away for the','hunger wilted away for the','craving wilted away for the','longing wilted away for the','desire wilted away for the','hope wilted away for the','morale wilted away for the','spirit wilted away for the','vigour wilted away for the','vitality wilted away for the','liveliness wilted away for the','fanfare wilted away for the','fuss wilted away for the','noise wilted away for the','thrill wilted away for the','delight wilted away for the','joy wilted away for the','pleasure wilted away for the','satisfaction wilted away for the','contentment wilted away for the','happiness wilted away for the','elation wilted away for the','euphoria wilted away for the','bliss wilted away for the','glee wilted away for the','merriment wilted away for the','cheer wilted away for the','goodwill wilted away for the','warmth wilted away for the','affection wilted away for the','fondness wilted away for the','liking wilted away for the','love wilted away for the','admiration wilted away for the','respect wilted away for the','esteem wilted away for the','regard wilted away for the','appreciation wilted away for the','gratitude wilted away for the','thanks wilted away for the','praise wilted away for the','acclaim wilted away for the','ovation wilted away for the','cheering wilted away for the','clapping wilted away for the','laughter wilted away for the','smiles wilted away for the','grins wilted away for the','wonder wilted away for the','amazement wilted away for the','astonishment wilted away for the','surprise wilted away for the','awe wilted away for the','fascination wilted away for the','enchantment wilted away for the','captivation wilted away for the','allure wilted away for the','appeal wilted away for the','attraction wilted away for the','magnetism wilted away for the','charisma wilted away for the','glamour wilted away for the','prestige wilted away for the','status wilted away for the','reputation wilted away for the','fame wilted away for the','renown wilted away for the','notoriety wilted away for the','popularity wilted away for the','celebrity wilted away for the','stardom wilted away for the','glory wilted away for the','honour wilted away for the','pride wilted away for the','dignity wilted away for the','credibility wilted away for the','authority wilted away for the','influence wilted away for the','power wilted away for the','clout wilted away for the','traction wilted away for the','impetus wilted away for the','sparkle wilted away for the','shine wilted away for the','glow wilted away for the','radiance wilted away for the','brilliance wilted away for the','lustre wilted away for the','sheen wilted away for the','polish wilted away for the','gloss wilted away for the','aura wilted away for the','halo wilted away for the','interest shriveled away for the','buzz shriveled away for the','hype shriveled away for the','enthusiasm shriveled away for the','demand shriveled away for the','excitement shriveled away for the','applause shriveled away for the','cheers shriveled away for the','crowds shriveled away for the','attendance shriveled away for the','turnout shriveled away for the','sales shriveled away for the','support shriveled away for the','energy shriveled away for the','momentum shriveled away for the','attention shriveled away for the','publicity shriveled away for the','coverage shriveled away for the','curiosity shriveled away for the','anticipation shriveled away for the','appetite shriveled away for the','fervour shriveled away for the','zeal shriveled away for the','passion shriveled away for the','ardour shriveled away for the','eagerness shriveled away for the','hunger shriveled away for the','craving shriveled away for the','longing shriveled away for the','desire shriveled away for the','hope shriveled away for the','morale shriveled away for the','spirit shriveled away for the','vigour shriveled away for the','vitality shriveled away for the','liveliness shriveled away for the','fanfare shriveled away for the','fuss shriveled away for the','noise shriveled away for the','thrill shriveled away for the','delight shriveled away for the','joy shriveled away for the','pleasure shriveled away for the','satisfaction shriveled away for the','contentment shriveled away for the','happiness shriveled away for the','elation shriveled away for the','euphoria shriveled away for the','bliss shriveled away for the','glee shriveled away for the','merriment shriveled away for the','cheer shriveled away for the','goodwill shriveled away for the','warmth shriveled away for the','affection shriveled away for the','fondness shriveled away for the','liking shriveled away for the','love shriveled away for the','admiration shriveled away for the','respect shriveled away for the','esteem shriveled away for the','regard shriveled away for the','appreciation shriveled away for the','gratitude shriveled away for the','thanks shriveled away for the','praise shriveled away for the','acclaim shriveled away for the','ovation shriveled away for the','cheering shriveled away for the','clapping shriveled away for the','laughter shriveled away for the','smiles shriveled away for the','grins shriveled away for the','wonder shriveled away for the','amazement shriveled away for the','astonishment shriveled away for the','surprise shriveled away for the','awe shriveled away for the','fascination shriveled away for the','enchantment shriveled away for the','captivation shriveled away for the','allure shriveled away for the','appeal shriveled away for the','attraction shriveled away for the','magnetism shriveled away for the','charisma shriveled away for the','glamour shriveled away for the','prestige shriveled away for the','status shriveled away for the','reputation shriveled away for the','fame shriveled away for the','renown shriveled away for the','notoriety shriveled away for the','popularity shriveled away for the','celebrity shriveled away for the','stardom shriveled away for the','glory shriveled away for the','honour shriveled away for the','pride shriveled away for the','dignity shriveled away for the','credibility shriveled away for the','authority shriveled away for the','influence shriveled away for the','power shriveled away for the','clout shriveled away for the','traction shriveled away for the','impetus shriveled away for the','sparkle shriveled away for the','shine shriveled away for the','glow shriveled away for the','radiance shriveled away for the','brilliance shriveled away for the','lustre shriveled away for the','sheen shriveled away for the','polish shriveled away for the','gloss shriveled away for the','aura shriveled away for the','halo shriveled away for the','interest dissolved away for the','buzz dissolved away for the','hype dissolved away for the','enthusiasm dissolved away for the','demand dissolved away for the','excitement dissolved away for the','applause dissolved away for the','cheers dissolved away for the','crowds dissolved away for the','attendance dissolved away for the','turnout dissolved away for the','sales dissolved away for the','support dissolved away for the','energy dissolved away for the','momentum dissolved away for the','attention dissolved away for the','publicity dissolved away for the','coverage dissolved away for the','curiosity dissolved away for the','anticipation dissolved away for the','appetite dissolved away for the','fervour dissolved away for the','zeal dissolved away for the','passion dissolved away for the','ardour dissolved away for the','eagerness dissolved away for the','hunger dissolved away for the','craving dissolved away for the','longing dissolved away for the','desire dissolved away for the','hope dissolved away for the','morale dissolved away for the','spirit dissolved away for the','vigour dissolved away for the','vitality dissolved away for the','liveliness dissolved away for the','fanfare dissolved away for the','fuss dissolved away for the','noise dissolved away for the','thrill dissolved away for the','delight dissolved away for the','joy dissolved away for the','pleasure dissolved away for the','satisfaction dissolved away for the','contentment dissolved away for the','happiness dissolved away for the','elation dissolved away for the','euphoria dissolved away for the','bliss dissolved away for the','glee dissolved away for the','merriment dissolved away for the','cheer dissolved away for the','goodwill dissolved away for the','warmth dissolved away for the','affection dissolved away for the','fondness dissolved away for the','liking dissolved away for the','love dissolved away for the','admiration dissolved away for the','respect dissolved away for the','esteem dissolved away for the','regard dissolved away for the','appreciation dissolved away for the','gratitude dissolved away for the','thanks dissolved away for the','praise dissolved away for the','acclaim dissolved away for the','ovation dissolved away for the','cheering dissolved away for the','clapping dissolved away for the','laughter dissolved away for the','smiles dissolved away for the','grins dissolved away for the','wonder dissolved away for the','amazement dissolved away for the','astonishment dissolved away for the','surprise dissolved away for the','awe dissolved away for the','fascination dissolved away for the','enchantment dissolved away for the','captivation dissolved away for the','allure dissolved away for the','appeal dissolved away for the','attraction dissolved away for the','magnetism dissolved away for the','charisma dissolved away for the','glamour dissolved away for the','prestige dissolved away for the','status dissolved away for the','reputation dissolved away for the','fame dissolved away for the','renown dissolved away for the','notoriety dissolved away for the','popularity dissolved away for the','celebrity dissolved away for the','stardom dissolved away for the','glory dissolved away for the','honour dissolved away for the','pride dissolved away for the','dignity dissolved away for the','credibility dissolved away for the','authority dissolved away for the','influence dissolved away for the','power dissolved away for the','clout dissolved away for the','traction dissolved away for the','impetus dissolved away for the','sparkle dissolved away for the','shine dissolved away for the','glow dissolved away for the','radiance dissolved away for the','brilliance dissolved away for the','lustre dissolved away for the','sheen dissolved away for the','polish dissolved away for the','gloss dissolved away for the','aura dissolved away for the','halo dissolved away for the','interest evaporated away for the','buzz evaporated away for the','hype evaporated away for the','enthusiasm evaporated away for the','demand evaporated away for the','excitement evaporated away for the','applause evaporated away for the','cheers evaporated away for the','crowds evaporated away for the','attendance evaporated away for the','turnout evaporated away for the','sales evaporated away for the','support evaporated away for the','energy evaporated away for the','momentum evaporated away for the','attention evaporated away for the','publicity evaporated away for the','coverage evaporated away for the','curiosity evaporated away for the','anticipation evaporated away for the','appetite evaporated away for the','fervour evaporated away for the','zeal evaporated away for the','passion evaporated away for the','ardour evaporated away for the','eagerness evaporated away for the','hunger evaporated away for the','craving evaporated away for the','longing evaporated away for the','desire evaporated away for the','hope evaporated away for the','morale evaporated away for the','spirit evaporated away for the','vigour evaporated away for the','vitality evaporated away for the','liveliness evaporated away for the','fanfare evaporated away for the','fuss evaporated away for the','noise evaporated away for the','thrill evaporated away for the','delight evaporated away for the','joy evaporated away for the','pleasure evaporated away for the','satisfaction evaporated away for the','contentment evaporated away for the','happiness evaporated away for the','elation evaporated away for the','euphoria evaporated away for the','bliss evaporated away for the','glee evaporated away for the','merriment evaporated away for the','cheer evaporated away for the','goodwill evaporated away for the','warmth evaporated away for the','affection evaporated away for the','fondness evaporated away for the','liking evaporated away for the','love evaporated away for the','admiration evaporated away for the','respect evaporated away for the','esteem evaporated away for the','regard evaporated away for the','appreciation evaporated away for the','gratitude evaporated away for the','thanks evaporated away for the','praise evaporated away for the','acclaim evaporated away for the','ovation evaporated away for the','cheering evaporated away for the','clapping evaporated away for the','laughter evaporated away for the','smiles evaporated away for the','grins evaporated away for the','wonder evaporated away for the','amazement evaporated away for the','astonishment evaporated away for the','surprise evaporated away for the','awe evaporated away for the','fascination evaporated away for the','enchantment evaporated away for the','captivation evaporated away for the','allure evaporated away for the','appeal evaporated away for the','attraction evaporated away for the','magnetism evaporated away for the','charisma evaporated away for the','glamour evaporated away for the','prestige evaporated away for the','status evaporated away for the','reputation evaporated away for the','fame evaporated away for the','renown evaporated away for the','notoriety evaporated away for the','popularity evaporated away for the','celebrity evaporated away for the','stardom evaporated away for the','glory evaporated away for the','honour evaporated away for the','pride evaporated away for the','dignity evaporated away for the','credibility evaporated away for the','authority evaporated away for the','influence evaporated away for the','power evaporated away for the','clout evaporated away for the','traction evaporated away for the','impetus evaporated away for the','sparkle evaporated away for the','shine evaporated away for the','glow evaporated away for the','radiance evaporated away for the','brilliance evaporated away for the','lustre evaporated away for the','sheen evaporated away for the','polish evaporated away for the','gloss evaporated away for the','aura evaporated away for the','halo evaporated away for the','interest vanished away for the','buzz vanished away for the','hype vanished away for the','enthusiasm vanished away for the','demand vanished away for the','excitement vanished away for the','applause vanished away for the','cheers vanished away for the','crowds vanished away for the','attendance vanished away for the','turnout vanished away for the','sales vanished away for the','support vanished away for the','energy vanished away for the','momentum vanished away for the','attention vanished away for the','publicity vanished away for the','coverage vanished away for the','curiosity vanished away for the','anticipation vanished away for the','appetite vanished away for the','fervour vanished away for the','zeal vanished away for the','passion vanished away for the','ardour vanished away for the','eagerness vanished away for the','hunger vanished away for the','craving vanished away for the','longing vanished away for the','desire vanished away for the','hope vanished away for the','morale vanished away for the','spirit vanished away for the','vigour vanished away for the','vitality vanished away for the','liveliness vanished away for the','fanfare vanished away for the','fuss vanished away for the','noise vanished away for the','thrill vanished away for the','delight vanished away for the','joy vanished away for the','pleasure vanished away for the','satisfaction vanished away for the','contentment vanished away for the','happiness vanished away for the','elation vanished away for the','euphoria vanished away for the','bliss vanished away for the','glee vanished away for the','merriment vanished away for the','cheer vanished away for the','goodwill vanished away for the','warmth vanished away for the','affection vanished away for the','fondness vanished away for the','liking vanished away for the','love vanished away for the','admiration vanished away for the','respect vanished away for the','esteem vanished away for the','regard vanished away for the','appreciation vanished away for the','gratitude vanished away for the','thanks vanished away for the','praise vanished away for the','acclaim vanished away for the','ovation vanished away for the','cheering vanished away for the','clapping vanished away for the','laughter vanished away for the','smiles vanished away for the','grins vanished away for the','wonder vanished away for the','amazement vanished away for the','astonishment vanished away for the','surprise vanished away for the','awe vanished away for the','fascination vanished away for the','enchantment vanished away for the','captivation vanished away for the','allure vanished away for the','appeal vanished away for the','attraction vanished away for the','magnetism vanished away for the','charisma vanished away for the','glamour vanished away for the','prestige vanished away for the','status vanished away for the','reputation vanished away for the','fame vanished away for the','renown vanished away for the','notoriety vanished away for the','popularity vanished away for the','celebrity vanished away for the','stardom vanished away for the','glory vanished away for the','honour vanished away for the','pride vanished away for the','dignity vanished away for the','credibility vanished away for the','authority vanished away for the','influence vanished away for the','power vanished away for the','clout vanished away for the','traction vanished away for the','impetus vanished away for the','sparkle vanished away for the','shine vanished away for the','glow vanished away for the','radiance vanished away for the','brilliance vanished away for the','lustre vanished away for the','sheen vanished away for the','polish vanished away for the','gloss vanished away for the','aura vanished away for the','halo vanished away for the','interest disappeared away for the','buzz disappeared away for the','hype disappeared away for the','enthusiasm disappeared away for the','demand disappeared away for the','excitement disappeared away for the','applause disappeared away for the','cheers disappeared away for the','crowds disappeared away for the','attendance disappeared away for the','turnout disappeared away for the','sales disappeared away for the','support disappeared away for the','energy disappeared away for the','momentum disappeared away for the','attention disappeared away for the','publicity disappeared away for the','coverage disappeared away for the','curiosity disappeared away for the','anticipation disappeared away for the','appetite disappeared away for the','fervour disappeared away for the','zeal disappeared away for the','passion disappeared away for the','ardour disappeared away for the','eagerness disappeared away for the','hunger disappeared away for the','craving disappeared away for the','longing disappeared away for the','desire disappeared away for the','hope disappeared away for the','morale disappeared away for the','spirit disappeared away for the','vigour disappeared away for the','vitality disappeared away for the','liveliness disappeared away for the','fanfare disappeared away for the','fuss disappeared away for the','noise disappeared away for the','thrill disappeared away for the','delight disappeared away for the','joy disappeared away for the','pleasure disappeared away for the','satisfaction disappeared away for the','contentment disappeared away for the','happiness disappeared away for the','elation disappeared away for the','euphoria disappeared away for the','bliss disappeared away for the','glee disappeared away for the','merriment disappeared away for the','cheer disappeared away for the','goodwill disappeared away for the','warmth disappeared away for the','affection disappeared away for the','fondness disappeared away for the','liking disappeared away for the','love disappeared away for the','admiration disappeared away for the','respect disappeared away for the','esteem disappeared away for the','regard disappeared away for the','appreciation disappeared away for the','gratitude disappeared away for the','thanks disappeared away for the','praise disappeared away for the','acclaim disappeared away for the','ovation disappeared away for the','cheering disappeared away for the','clapping disappeared away for the','laughter disappeared away for the','smiles disappeared away for the','grins disappeared away for the','wonder disappeared away for the','amazement disappeared away for the','astonishment disappeared away for the','surprise disappeared away for the','awe disappeared away for the','fascination disappeared away for the','enchantment disappeared away for the','captivation disappeared away for the','allure disappeared away for the','appeal disappeared away for the','attraction disappeared away for the','magnetism disappeared away for the','charisma disappeared away for the','glamour disappeared away for the','prestige disappeared away for the','status disappeared away for the','reputation disappeared away for the','fame disappeared away for the','renown disappeared away for the','notoriety disappeared away for the','popularity disappeared away for the','celebrity disappeared away for the','stardom disappeared away for the','glory disappeared away for the','honour disappeared away for the','pride disappeared away for the','dignity disappeared away for the','credibility disappeared away for the','authority disappeared away for the','influence disappeared away for the','power disappeared away for the','clout disappeared away for the','traction disappeared away for the','impetus disappeared away for the','sparkle disappeared away for the','shine disappeared away for the','glow disappeared away for the','radiance disappeared away for the','brilliance disappeared away for the','lustre disappeared away for the','sheen disappeared away for the','polish disappeared away for the','gloss disappeared away for the','aura disappeared away for the','halo disappeared away for the','interest ebbed away for the','buzz ebbed away for the','hype ebbed away for the','enthusiasm ebbed away for the','demand ebbed away for the','excitement ebbed away for the','applause ebbed away for the','cheers ebbed away for the','crowds ebbed away for the','attendance ebbed away for the','turnout ebbed away for the','sales ebbed away for the','support ebbed away for the','energy ebbed away for the','momentum ebbed away for the','attention ebbed away for the','publicity ebbed away for the','coverage ebbed away for the','curiosity ebbed away for the','anticipation ebbed away for the','appetite ebbed away for the','fervour ebbed away for the','zeal ebbed away for the','passion ebbed away for the','ardour ebbed away for the','eagerness ebbed away for the','hunger ebbed away for the','craving ebbed away for the','longing ebbed away for the','desire ebbed away for the','hope ebbed away for the','morale ebbed away for the','spirit ebbed away for the','vigour ebbed away for the','vitality ebbed away for the','liveliness ebbed away for the','fanfare ebbed away for the','fuss ebbed away for the','noise ebbed away for the','thrill ebbed away for the','delight ebbed away for the','joy ebbed away for the','pleasure ebbed away for the','satisfaction ebbed away for the','contentment ebbed away for the','happiness ebbed away for the','elation ebbed away for the','euphoria ebbed away for the','bliss ebbed away for the','glee ebbed away for the','merriment ebbed away for the','cheer ebbed away for the','goodwill ebbed away for the','warmth ebbed away for the','affection ebbed away for the','fondness ebbed away for the','liking ebbed away for the','love ebbed away for the','admiration ebbed away for the','respect ebbed away for the','esteem ebbed away for the','regard ebbed away for the','appreciation ebbed away for the','gratitude ebbed away for the','thanks ebbed away for the','praise ebbed away for the','acclaim ebbed away for the','ovation ebbed away for the','cheering ebbed away for the','clapping ebbed away for the','laughter ebbed away for the','smiles ebbed away for the','grins ebbed away for the','wonder ebbed away for the','amazement ebbed away for the','astonishment ebbed away for the','surprise ebbed away for the','awe ebbed away for the','fascination ebbed away for the','enchantment ebbed away for the','captivation ebbed away for the','allure ebbed away for the','appeal ebbed away for the','attraction ebbed away for the','magnetism ebbed away for the','charisma ebbed away for the','glamour ebbed away for the','prestige ebbed away for the','status ebbed away for the','reputation ebbed away for the','fame ebbed away for the','renown ebbed away for the','notoriety ebbed away for the','popularity ebbed away for the','celebrity ebbed away for the','stardom ebbed away for the','glory ebbed away for the','honour ebbed away for the','pride ebbed away for the','dignity ebbed away for the','credibility ebbed away for the','authority ebbed away for the','influence ebbed away for the','power ebbed away for the','clout ebbed away for the','traction ebbed away for the','impetus ebbed away for the','sparkle ebbed away for the','shine ebbed away for the','glow ebbed away for the','radiance ebbed away for the','brilliance ebbed away for the','lustre ebbed away for the','sheen ebbed away for the','polish ebbed away for the','gloss ebbed away for the','aura ebbed away for the','halo ebbed away for the','interest waned away for the','buzz waned away for the','hype waned away for the','enthusiasm waned away for the','demand waned away for the','excitement waned away for the','applause waned away for the','cheers waned away for the','crowds waned away for the','attendance waned away for the','turnout waned away for the','sales waned away for the','support waned away for the','energy waned away for the','momentum waned away for the','attention waned away for the','publicity waned away for the','coverage waned away for the','curiosity waned away for the','anticipation waned away for the','appetite waned away for the','fervour waned away for the','zeal waned away for the','passion waned away for the','ardour waned away for the','eagerness waned away for the','hunger waned away for the','craving waned away for the','longing waned away for the','desire waned away for the','hope waned away for the','morale waned away for the','spirit waned away for the','vigour waned away for the','vitality waned away for the','liveliness waned away for the','fanfare waned away for the','fuss waned away for the','noise waned away for the','thrill waned away for the','delight waned away for the','joy waned away for the','pleasure waned away for the','satisfaction waned away for the','contentment waned away for the','happiness waned away for the','elation waned away for the','euphoria waned away for the','bliss waned away for the','glee waned away for the','merriment waned away for the','cheer waned away for the','goodwill waned away for the','warmth waned away for the','affection waned away for the','fondness waned away for the','liking waned away for the','love waned away for the','admiration waned away for the','respect waned away for the','esteem waned away for the','regard waned away for the','appreciation waned away for the','gratitude waned away for the','thanks waned away for the','praise waned away for the','acclaim waned away for the','ovation waned away for the','cheering waned away for the','clapping waned away for the','laughter waned away for the','smiles waned away for the','grins waned away for the','wonder waned away for the','amazement waned away for the','astonishment waned away for the','surprise waned away for the','awe waned away for the','fascination waned away for the','enchantment waned away for the','captivation waned away for the','allure waned away for the','appeal waned away for the','attraction waned away for the','magnetism waned away for the','charisma waned away for the','glamour waned away for the','prestige waned away for the','status waned away for the','reputation waned away for the','fame waned away for the','renown waned away for the','notoriety waned away for the','popularity waned away for the','celebrity waned away for the','stardom waned away for the','glory waned away for the','honour waned away for the','pride waned away for the','dignity waned away for the','credibility waned away for the','authority waned away for the','influence waned away for the','power waned away for the','clout waned away for the','traction waned away for the','impetus waned away for the','sparkle waned away for the','shine waned away for the','glow waned away for the','radiance waned away for the','brilliance waned away for the','lustre waned away for the','sheen waned away for the','polish waned away for the','gloss waned away for the','aura waned away for the','halo waned away for the','interest cooled away for the','buzz cooled away for the','hype cooled away for the','enthusiasm cooled away for the','demand cooled away for the','excitement cooled away for the','applause cooled away for the','cheers cooled away for the','crowds cooled away for the','attendance cooled away for the','turnout cooled away for the','sales cooled away for the','support cooled away for the','energy cooled away for the','momentum cooled away for the','attention cooled away for the','publicity cooled away for the','coverage cooled away for the','curiosity cooled away for the','anticipation cooled away for the','appetite cooled away for the','fervour cooled away for the','zeal cooled away for the','passion cooled away for the','ardour cooled away for the','eagerness cooled away for the','hunger cooled away for the','craving cooled away for the','longing cooled away for the','desire cooled away for the','hope cooled away for the','morale cooled away for the','spirit cooled away for the','vigour cooled away for the','vitality cooled away for the','liveliness cooled away for the','fanfare cooled away for the','fuss cooled away for the','noise cooled away for the','thrill cooled away for the','delight cooled away for the','joy cooled away for the','pleasure cooled away for the','satisfaction cooled away for the','contentment cooled away for the','happiness cooled away for the','elation cooled away for the','euphoria cooled away for the','bliss cooled away for the','glee cooled away for the','merriment cooled away for the','cheer cooled away for the','goodwill cooled away for the','warmth cooled away for the','affection cooled away for the','fondness cooled away for the','liking cooled away for the','love cooled away for the','admiration cooled away for the','respect cooled away for the','esteem cooled away for the','regard cooled away for the','appreciation cooled away for the','gratitude cooled away for the','thanks cooled away for the','praise cooled away for the','acclaim cooled away for the','ovation cooled away for the','cheering cooled away for the','clapping cooled away for the','laughter cooled away for the','smiles cooled away for the','grins cooled away for the','wonder cooled away for the','amazement cooled away for the','astonishment cooled away for the','surprise cooled away for the','awe cooled away for the','fascination cooled away for the','enchantment cooled away for the','captivation cooled away for the','allure cooled away for the','appeal cooled away for the','attraction cooled away for the','magnetism cooled away for the','charisma cooled away for the','glamour cooled away for the','prestige cooled away for the','status cooled away for the','reputation cooled away for the','fame cooled away for the','renown cooled away for the','notoriety cooled away for the','popularity cooled away for the','celebrity cooled away for the','stardom cooled away for the','glory cooled away for the','honour cooled away for the','pride cooled away for the','dignity cooled away for the','credibility cooled away for the','authority cooled away for the','influence cooled away for the','power cooled away for the','clout cooled away for the','traction cooled away for the','impetus cooled away for the','sparkle cooled away for the','shine cooled away for the','glow cooled away for the','radiance cooled away for the','brilliance cooled away for the','lustre cooled away for the','sheen cooled away for the','polish cooled away for the','gloss cooled away for the','aura cooled away for the','halo cooled away for the','interest calmed away for the','buzz calmed away for the','hype calmed away for the','enthusiasm calmed away for the','demand calmed away for the','excitement calmed away for the','applause calmed away for the','cheers calmed away for the','crowds calmed away for the','attendance calmed away for the','turnout calmed away for the','sales calmed away for the','support calmed away for the','energy calmed away for the','momentum calmed away for the','attention calmed away for the','publicity calmed away for the','coverage calmed away for the','curiosity calmed away for the','anticipation calmed away for the','appetite calmed away for the','fervour calmed away for the','zeal calmed away for the','passion calmed away for the','ardour calmed away for the','eagerness calmed away for the','hunger calmed away for the','craving calmed away for the','longing calmed away for the','desire calmed away for the','hope calmed away for the','morale calmed away for the','spirit calmed away for the','vigour calmed away for the','vitality calmed away for the','liveliness calmed away for the','fanfare calmed away for the','fuss calmed away for the','noise calmed away for the','thrill calmed away for the','delight calmed away for the','joy calmed away for the','pleasure calmed away for the','satisfaction calmed away for the','contentment calmed away for the','happiness calmed away for the','elation calmed away for the','euphoria calmed away for the','bliss calmed away for the','glee calmed away for the','merriment calmed away for the','cheer calmed away for the','goodwill calmed away for the','warmth calmed away for the','affection calmed away for the','fondness calmed away for the','liking calmed away for the','love calmed away for the','admiration calmed away for the','respect calmed away for the','esteem calmed away for the','regard calmed away for the','appreciation calmed away for the','gratitude calmed away for the','thanks calmed away for the','praise calmed away for the','acclaim calmed away for the','ovation calmed away for the','cheering calmed away for the','clapping calmed away for the','laughter calmed away for the','smiles calmed away for the','grins calmed away for the','wonder calmed away for the','amazement calmed away for the','astonishment calmed away for the','surprise calmed away for the','awe calmed away for the','fascination calmed away for the','enchantment calmed away for the','captivation calmed away for the','allure calmed away for the','appeal calmed away for the','attraction calmed away for the','magnetism calmed away for the','charisma calmed away for the','glamour calmed away for the','prestige calmed away for the','status calmed away for the','reputation calmed away for the','fame calmed away for the','renown calmed away for the','notoriety calmed away for the','popularity calmed away for the','celebrity calmed away for the','stardom calmed away for the','glory calmed away for the','honour calmed away for the','pride calmed away for the','dignity calmed away for the','credibility calmed away for the','authority calmed away for the','influence calmed away for the','power calmed away for the','clout calmed away for the','traction calmed away for the','impetus calmed away for the','sparkle calmed away for the','shine calmed away for the','glow calmed away for the','radiance calmed away for the','brilliance calmed away for the','lustre calmed away for the','sheen calmed away for the','polish calmed away for the','gloss calmed away for the','aura calmed away for the','halo calmed away for the','interest settled away for the','buzz settled away for the','hype settled away for the','enthusiasm settled away for the','demand settled away for the','excitement settled away for the','applause settled away for the','cheers settled away for the','crowds settled away for the','attendance settled away for the','turnout settled away for the','sales settled away for the','support settled away for the','energy settled away for the','momentum settled away for the','attention settled away for the','publicity settled away for the','coverage settled away for the','curiosity settled away for the','anticipation settled away for the','appetite settled away for the','fervour settled away for the','zeal settled away for the','passion settled away for the','ardour settled away for the','eagerness settled away for the','hunger settled away for the','craving settled away for the','longing settled away for the','desire settled away for the','hope settled away for the','morale settled away for the','spirit settled away for the','vigour settled away for the','vitality settled away for the','liveliness settled away for the','fanfare settled away for the','fuss settled away for the','noise settled away for the','thrill settled away for the','delight settled away for the','joy settled away for the','pleasure settled away for the','satisfaction settled away for the','contentment settled away for the','happiness settled away for the','elation settled away for the','euphoria settled away for the','bliss settled away for the','glee settled away for the','merriment settled away for the','cheer settled away for the','goodwill settled away for the','warmth settled away for the','affection settled away for the','fondness settled away for the','liking settled away for the','love settled away for the','admiration settled away for the','respect settled away for the','esteem settled away for the','regard settled away for the','appreciation settled away for the','gratitude settled away for the','thanks settled away for the','praise settled away for the','acclaim settled away for the','ovation settled away for the','cheering settled away for the','clapping settled away for the','laughter settled away for the','smiles settled away for the','grins settled away for the','wonder settled away for the','amazement settled away for the','astonishment settled away for the','surprise settled away for the','awe settled away for the','fascination settled away for the','enchantment settled away for the','captivation settled away for the','allure settled away for the','appeal settled away for the','attraction settled away for the','magnetism settled away for the','charisma settled away for the','glamour settled away for the','prestige settled away for the','status settled away for the','reputation settled away for the','fame settled away for the','renown settled away for the','notoriety settled away for the','popularity settled away for the','celebrity settled away for the','stardom settled away for the','glory settled away for the','honour settled away for the','pride settled away for the','dignity settled away for the','credibility settled away for the','authority settled away for the','influence settled away for the','power settled away for the','clout settled away for the','traction settled away for the','impetus settled away for the','sparkle settled away for the','shine settled away for the','glow settled away for the','radiance settled away for the','brilliance settled away for the','lustre settled away for the','sheen settled away for the','polish settled away for the','gloss settled away for the','aura settled away for the','halo settled away for the','interest eased away for the','buzz eased away for the','hype eased away for the','enthusiasm eased away for the','demand eased away for the','excitement eased away for the','applause eased away for the','cheers eased away for the','crowds eased away for the','attendance eased away for the','turnout eased away for the','sales eased away for the','support eased away for the','energy eased away for the','momentum eased away for the','attention eased away for the','publicity eased away for the','coverage eased away for the','curiosity eased away for the','anticipation eased away for the','appetite eased away for the','fervour eased away for the','zeal eased away for the','passion eased away for the','ardour eased away for the','eagerness eased away for the','hunger eased away for the','craving eased away for the','longing eased away for the','desire eased away for the','hope eased away for the','morale eased away for the','spirit eased away for the','vigour eased away for the','vitality eased away for the','liveliness eased away for the','fanfare eased away for the','fuss eased away for the','noise eased away for the','thrill eased away for the','delight eased away for the','joy eased away for the','pleasure eased away for the','satisfaction eased away for the','contentment eased away for the','happiness eased away for the','elation eased away for the','euphoria eased away for the','bliss eased away for the','glee eased away for the','merriment eased away for the','cheer eased away for the','goodwill eased away for the','warmth eased away for the','affection eased away for the','fondness eased away for the','liking eased away for the','love eased away for the','admiration eased away for the','respect eased away for the','esteem eased away for the','regard eased away for the','appreciation eased away for the','gratitude eased away for the','thanks eased away for the','praise eased away for the','acclaim eased away for the','ovation eased away for the','cheering eased away for the','clapping eased away for the','laughter eased away for the','smiles eased away for the','grins eased away for the','wonder eased away for the','amazement eased away for the','astonishment eased away for the','surprise eased away for the','awe eased away for the','fascination eased away for the','enchantment eased away for the','captivation eased away for the','allure eased away for the','appeal eased away for the','attraction eased away for the','magnetism eased away for the','charisma eased away for the','glamour eased away for the','prestige eased away for the','status eased away for the','reputation eased away for the','fame eased away for the','renown eased away for the','notoriety eased away for the','popularity eased away for the','celebrity eased away for the','stardom eased away for the','glory eased away for the','honour eased away for the','pride eased away for the','dignity eased away for the','credibility eased away for the','authority eased away for the','influence eased away for the','power eased away for the','clout eased away for the','traction eased away for the','impetus eased away for the','sparkle eased away for the','shine eased away for the','glow eased away for the','radiance eased away for the','brilliance eased away for the','lustre eased away for the','sheen eased away for the','polish eased away for the','gloss eased away for the','aura eased away for the','halo eased away for the','interest softened away for the','buzz softened away for the','hype softened away for the','enthusiasm softened away for the','demand softened away for the','excitement softened away for the','applause softened away for the','cheers softened away for the','crowds softened away for the','attendance softened away for the','turnout softened away for the','sales softened away for the','support softened away for the','energy softened away for the','momentum softened away for the','attention softened away for the','publicity softened away for the','coverage softened away for the','curiosity softened away for the','anticipation softened away for the','appetite softened away for the','fervour softened away for the','zeal softened away for the','passion softened away for the','ardour softened away for the','eagerness softened away for the','hunger softened away for the','craving softened away for the','longing softened away for the','desire softened away for the','hope softened away for the','morale softened away for the','spirit softened away for the','vigour softened away for the','vitality softened away for the','liveliness softened away for the','fanfare softened away for the','fuss softened away for the','noise softened away for the','thrill softened away for the','delight softened away for the','joy softened away for the','pleasure softened away for the','satisfaction softened away for the','contentment softened away for the','happiness softened away for the','elation softened away for the','euphoria softened away for the','bliss softened away for the','glee softened away for the','merriment softened away for the','cheer softened away for the','goodwill softened away for the','warmth softened away for the','affection softened away for the','fondness softened away for the','liking softened away for the','love softened away for the','admiration softened away for the','respect softened away for the','esteem softened away for the','regard softened away for the','appreciation softened away for the','gratitude softened away for the','thanks softened away for the','praise softened away for the','acclaim softened away for the','ovation softened away for the','cheering softened away for the','clapping softened away for the','laughter softened away for the','smiles softened away for the','grins softened away for the','wonder softened away for the','amazement softened away for the','astonishment softened away for the','surprise softened away for the','awe softened away for the','fascination softened away for the','enchantment softened away for the','captivation softened away for the','allure softened away for the','appeal softened away for the','attraction softened away for the','magnetism softened away for the','charisma softened away for the','glamour softened away for the','prestige softened away for the','status softened away for the','reputation softened away for the','fame softened away for the','renown softened away for the','notoriety softened away for the','popularity softened away for the','celebrity softened away for the','stardom softened away for the','glory softened away for the','honour softened away for the','pride softened away for the','dignity softened away for the','credibility softened away for the','authority softened away for the','influence softened away for the','power softened away for the','clout softened away for the','traction softened away for the','impetus softened away for the','sparkle softened away for the','shine softened away for the','glow softened away for the','radiance softened away for the','brilliance softened away for the','lustre softened away for the','sheen softened away for the','polish softened away for the','gloss softened away for the','aura softened away for the','halo softened away for the','interest lessened away for the','buzz lessened away for the','hype lessened away for the','enthusiasm lessened away for the','demand lessened away for the','excitement lessened away for the','applause lessened away for the','cheers lessened away for the','crowds lessened away for the','attendance lessened away for the','turnout lessened away for the','sales lessened away for the','support lessened away for the','energy lessened away for the','momentum lessened away for the','attention lessened away for the','publicity lessened away for the','coverage lessened away for the','curiosity lessened away for the','anticipation lessened away for the','appetite lessened away for the','fervour lessened away for the','zeal lessened away for the','passion lessened away for the','ardour lessened away for the','eagerness lessened away for the','hunger lessened away for the','craving lessened away for the','longing lessened away for the','desire lessened away for the','hope lessened away for the','morale lessened away for the','spirit lessened away for the','vigour lessened away for the','vitality lessened away for the','liveliness lessened away for the','fanfare lessened away for the','fuss lessened away for the','noise lessened away for the','thrill lessened away for the','delight lessened away for the','joy lessened away for the','pleasure lessened away for the','satisfaction lessened away for the','contentment lessened away for the','happiness lessened away for the','elation lessened away for the','euphoria lessened away for the','bliss lessened away for the','glee lessened away for the','merriment lessened away for the','cheer lessened away for the','goodwill lessened away for the','warmth lessened away for the','affection lessened away for the','fondness lessened away for the','liking lessened away for the','love lessened away for the','admiration lessened away for the','respect lessened away for the','esteem lessened away for the','regard lessened away for the','appreciation lessened away for the','gratitude lessened away for the','thanks lessened away for the','praise lessened away for the','acclaim lessened away for the','ovation lessened away for the','cheering lessened away for the','clapping lessened away for the','laughter lessened away for the','smiles lessened away for the','grins lessened away for the','wonder lessened away for the','amazement lessened away for the','astonishment lessened away for the','surprise lessened away for the','awe lessened away for the','fascination lessened away for the','enchantment lessened away for the','captivation lessened away for the','allure lessened away for the','appeal lessened away for the','attraction lessened away for the','magnetism lessened away for the','charisma lessened away for the','glamour lessened away for the','prestige lessened away for the','status lessened away for the','reputation lessened away for the','fame lessened away for the','renown lessened away for the','notoriety lessened away for the','popularity lessened away for the','celebrity lessened away for the','stardom lessened away for the','glory lessened away for the','honour lessened away for the','pride lessened away for the','dignity lessened away for the','credibility lessened away for the','authority lessened away for the','influence lessened away for the','power lessened away for the','clout lessened away for the','traction lessened away for the','impetus lessened away for the','sparkle lessened away for the','shine lessened away for the','glow lessened away for the','radiance lessened away for the','brilliance lessened away for the','lustre lessened away for the','sheen lessened away for the','polish lessened away for the','gloss lessened away for the','aura lessened away for the','halo lessened away for the','interest reduced away for the','buzz reduced away for the','hype reduced away for the','enthusiasm reduced away for the','demand reduced away for the','excitement reduced away for the','applause reduced away for the','cheers reduced away for the','crowds reduced away for the','attendance reduced away for the','turnout reduced away for the','sales reduced away for the','support reduced away for the','energy reduced away for the','momentum reduced away for the','attention reduced away for the','publicity reduced away for the','coverage reduced away for the','curiosity reduced away for the','anticipation reduced away for the','appetite reduced away for the','fervour reduced away for the','zeal reduced away for the','passion reduced away for the','ardour reduced away for the','eagerness reduced away for the','hunger reduced away for the','craving reduced away for the','longing reduced away for the','desire reduced away for the','hope reduced away for the','morale reduced away for the','spirit reduced away for the','vigour reduced away for the','vitality reduced away for the','liveliness reduced away for the','fanfare reduced away for the','fuss reduced away for the','noise reduced away for the','thrill reduced away for the','delight reduced away for the','joy reduced away for the','pleasure reduced away for the','satisfaction reduced away for the','contentment reduced away for the','happiness reduced away for the','elation reduced away for the','euphoria reduced away for the','bliss reduced away for the','glee reduced away for the','merriment reduced away for the','cheer reduced away for the','goodwill reduced away for the','warmth reduced away for the','affection reduced away for the','fondness reduced away for the','liking reduced away for the','love reduced away for the','admiration reduced away for the','respect reduced away for the','esteem reduced away for the','regard reduced away for the','appreciation reduced away for the','gratitude reduced away for the','thanks reduced away for the','praise reduced away for the','acclaim reduced away for the','ovation reduced away for the','cheering reduced away for the','clapping reduced away for the','laughter reduced away for the','smiles reduced away for the','grins reduced away for the','wonder reduced away for the','amazement reduced away for the','astonishment reduced away for the','surprise reduced away for the','awe reduced away for the','fascination reduced away for the','enchantment reduced away for the','captivation reduced away for the','allure reduced away for the','appeal reduced away for the','attraction reduced away for the','magnetism reduced away for the','charisma reduced away for the','glamour reduced away for the','prestige reduced away for the','status reduced away for the','reputation reduced away for the','fame reduced away for the','renown reduced away for the','notoriety reduced away for the','popularity reduced away for the','celebrity reduced away for the','stardom reduced away for the','glory reduced away for the','honour reduced away for the','pride reduced away for the','dignity reduced away for the','credibility reduced away for the','authority reduced away for the','influence reduced away for the','power reduced away for the','clout reduced away for the','traction reduced away for the','impetus reduced away for the','sparkle reduced away for the','shine reduced away for the','glow reduced away for the','radiance reduced away for the','brilliance reduced away for the','lustre reduced away for the','sheen reduced away for the','polish reduced away for the','gloss reduced away for the','aura reduced away for the','halo reduced away for the','interest weakened away for the','buzz weakened away for the','hype weakened away for the','enthusiasm weakened away for the','demand weakened away for the','excitement weakened away for the','applause weakened away for the','cheers weakened away for the','crowds weakened away for the','attendance weakened away for the','turnout weakened away for the','sales weakened away for the','support weakened away for the','energy weakened away for the','momentum weakened away for the','attention weakened away for the','publicity weakened away for the','coverage weakened away for the','curiosity weakened away for the','anticipation weakened away for the','appetite weakened away for the','fervour weakened away for the','zeal weakened away for the','passion weakened away for the','ardour weakened away for the','eagerness weakened away for the','hunger weakened away for the','craving weakened away for the','longing weakened away for the','desire weakened away for the','hope weakened away for the','morale weakened away for the','spirit weakened away for the','vigour weakened away for the','vitality weakened away for the','liveliness weakened away for the','fanfare weakened away for the','fuss weakened away for the','noise weakened away for the','thrill weakened away for the','delight weakened away for the','joy weakened away for the','pleasure weakened away for the','satisfaction weakened away for the','contentment weakened away for the','happiness weakened away for the','elation weakened away for the','euphoria weakened away for the','bliss weakened away for the','glee weakened away for the','merriment weakened away for the','cheer weakened away for the','goodwill weakened away for the','warmth weakened away for the','affection weakened away for the','fondness weakened away for the','liking weakened away for the','love weakened away for the','admiration weakened away for the','respect weakened away for the','esteem weakened away for the','regard weakened away for the','appreciation weakened away for the','gratitude weakened away for the','thanks weakened away for the','praise weakened away for the','acclaim weakened away for the','ovation weakened away for the','cheering weakened away for the','clapping weakened away for the','laughter weakened away for the','smiles weakened away for the','grins weakened away for the','wonder weakened away for the','amazement weakened away for the','astonishment weakened away for the','surprise weakened away for the','awe weakened away for the','fascination weakened away for the','enchantment weakened away for the','captivation weakened away for the','allure weakened away for the','appeal weakened away for the','attraction weakened away for the','magnetism weakened away for the','charisma weakened away for the','glamour weakened away for the','prestige weakened away for the','status weakened away for the','reputation weakened away for the','fame weakened away for the','renown weakened away for the','notoriety weakened away for the','popularity weakened away for the','celebrity weakened away for the','stardom weakened away for the','glory weakened away for the','honour weakened away for the','pride weakened away for the','dignity weakened away for the','credibility weakened away for the','authority weakened away for the','influence weakened away for the','power weakened away for the','clout weakened away for the','traction weakened away for the','impetus weakened away for the','sparkle weakened away for the','shine weakened away for the','glow weakened away for the','radiance weakened away for the','brilliance weakened away for the','lustre weakened away for the','sheen weakened away for the','polish weakened away for the','gloss weakened away for the','aura weakened away for the','halo weakened away for the','interest diminished away for the','buzz diminished away for the','hype diminished away for the','enthusiasm diminished away for the','demand diminished away for the','excitement diminished away for the','applause diminished away for the','cheers diminished away for the','crowds diminished away for the','attendance diminished away for the','turnout diminished away for the','sales diminished away for the','support diminished away for the','energy diminished away for the','momentum diminished away for the','attention diminished away for the','publicity diminished away for the','coverage diminished away for the','curiosity diminished away for the','anticipation diminished away for the','appetite diminished away for the','fervour diminished away for the','zeal diminished away for the','passion diminished away for the','ardour diminished away for the','eagerness diminished away for the','hunger diminished away for the','craving diminished away for the','longing diminished away for the','desire diminished away for the','hope diminished away for the','morale diminished away for the','spirit diminished away for the','vigour diminished away for the','vitality diminished away for the','liveliness diminished away for the','fanfare diminished away for the','fuss diminished away for the','noise diminished away for the','thrill diminished away for the','delight diminished away for the','joy diminished away for the','pleasure diminished away for the','satisfaction diminished away for the','contentment diminished away for the','happiness diminished away for the','elation diminished away for the','euphoria diminished away for the','bliss diminished away for the','glee diminished away for the','merriment diminished away for the','cheer diminished away for the','goodwill diminished away for the','warmth diminished away for the','affection diminished away for the','fondness diminished away for the','liking diminished away for the','love diminished away for the','admiration diminished away for the','respect diminished away for the','esteem diminished away for the','regard diminished away for the','appreciation diminished away for the','gratitude diminished away for the','thanks diminished away for the','praise diminished away for the','acclaim diminished away for the','ovation diminished away for the','cheering diminished away for the','clapping diminished away for the','laughter diminished away for the','smiles diminished away for the','grins diminished away for the','wonder diminished away for the','amazement diminished away for the','astonishment diminished away for the','surprise diminished away for the','awe diminished away for the','fascination diminished away for the','enchantment diminished away for the','captivation diminished away for the','allure diminished away for the','appeal diminished away for the','attraction diminished away for the','magnetism diminished away for the','charisma diminished away for the','glamour diminished away for the','prestige diminished away for the','status diminished away for the','reputation diminished away for the','fame diminished away for the','renown diminished away for the','notoriety diminished away for the','popularity diminished away for the','celebrity diminished away for the','stardom diminished away for the','glory diminished away for the','honour diminished away for the','pride diminished away for the','dignity diminished away for the','credibility diminished away for the','authority diminished away for the','influence diminished away for the','power diminished away for the','clout diminished away for the','traction diminished away for the','impetus diminished away for the','sparkle diminished away for the','shine diminished away for the','glow diminished away for the','radiance diminished away for the','brilliance diminished away for the','lustre diminished away for the','sheen diminished away for the','polish diminished away for the','gloss diminished away for the','aura diminished away for the','halo diminished away for the','interest declined away for the','buzz declined away for the','hype declined away for the','enthusiasm declined away for the','demand declined away for the','excitement declined away for the','applause declined away for the','cheers declined away for the','crowds declined away for the','attendance declined away for the','turnout declined away for the','sales declined away for the','support declined away for the','energy declined away for the','momentum declined away for the','attention declined away for the','publicity declined away for the','coverage declined away for the','curiosity declined away for the','anticipation declined away for the','appetite declined away for the','fervour declined away for the','zeal declined away for the','passion declined away for the','ardour declined away for the','eagerness declined away for the','hunger declined away for the','craving declined away for the','longing declined away for the','desire declined away for the','hope declined away for the','morale declined away for the','spirit declined away for the','vigour declined away for the','vitality declined away for the','liveliness declined away for the','fanfare declined away for the','fuss declined away for the','noise declined away for the','thrill declined away for the','delight declined away for the','joy declined away for the','pleasure declined away for the','satisfaction declined away for the','contentment declined away for the','happiness declined away for the','elation declined away for the','euphoria declined away for the','bliss declined away for the','glee declined away for the','merriment declined away for the','cheer declined away for the','goodwill declined away for the','warmth declined away for the','affection declined away for the','fondness declined away for the','liking declined away for the','love declined away for the','admiration declined away for the','respect declined away for the','esteem declined away for the','regard declined away for the','appreciation declined away for the','gratitude declined away for the','thanks declined away for the','praise declined away for the','acclaim declined away for the','ovation declined away for the','cheering declined away for the','clapping declined away for the','laughter declined away for the','smiles declined away for the','grins declined away for the','wonder declined away for the','amazement declined away for the','astonishment declined away for the','surprise declined away for the','awe declined away for the','fascination declined away for the','enchantment declined away for the','captivation declined away for the','allure declined away for the','appeal declined away for the','attraction declined away for the','magnetism declined away for the','charisma declined away for the','glamour declined away for the','prestige declined away for the','status declined away for the','reputation declined away for the','fame declined away for the','renown declined away for the','notoriety declined away for the','popularity declined away for the','celebrity declined away for the','stardom declined away for the','glory declined away for the','honour declined away for the','pride declined away for the','dignity declined away for the','credibility declined away for the','authority declined away for the','influence declined away for the','power declined away for the','clout declined away for the','traction declined away for the','impetus declined away for the','sparkle declined away for the','shine declined away for the','glow declined away for the','radiance declined away for the','brilliance declined away for the','lustre declined away for the','sheen declined away for the','polish declined away for the','gloss declined away for the','aura declined away for the','halo declined away for the','interest subsided away for the','buzz subsided away for the','hype subsided away for the','enthusiasm subsided away for the','demand subsided away for the','excitement subsided away for the','applause subsided away for the','cheers subsided away for the','crowds subsided away for the','attendance subsided away for the','turnout subsided away for the','sales subsided away for the','support subsided away for the','energy subsided away for the','momentum subsided away for the','attention subsided away for the','publicity subsided away for the','coverage subsided away for the','curiosity subsided away for the','anticipation subsided away for the','appetite subsided away for the','fervour subsided away for the','zeal subsided away for the','passion subsided away for the','ardour subsided away for the','eagerness subsided away for the','hunger subsided away for the','craving subsided away for the','longing subsided away for the','desire subsided away for the','hope subsided away for the','morale subsided away for the','spirit subsided away for the','vigour subsided away for the','vitality subsided away for the','liveliness subsided away for the','fanfare subsided away for the','fuss subsided away for the','noise subsided away for the','thrill subsided away for the','delight subsided away for the','joy subsided away for the','pleasure subsided away for the','satisfaction subsided away for the','contentment subsided away for the','happiness subsided away for the','elation subsided away for the','euphoria subsided away for the','bliss subsided away for the','glee subsided away for the','merriment subsided away for the','cheer subsided away for the','goodwill subsided away for the','warmth subsided away for the','affection subsided away for the','fondness subsided away for the','liking subsided away for the','love subsided away for the','admiration subsided away for the','respect subsided away for the','esteem subsided away for the','regard subsided away for the','appreciation subsided away for the','gratitude subsided away for the','thanks subsided away for the','praise subsided away for the','acclaim subsided away for the','ovation subsided away for the','cheering subsided away for the','clapping subsided away for the','laughter subsided away for the','smiles subsided away for the','grins subsided away for the','wonder subsided away for the','amazement subsided away for the','astonishment subsided away for the','surprise subsided away for the','awe subsided away for the','fascination subsided away for the','enchantment subsided away for the','captivation subsided away for the','allure subsided away for the','appeal subsided away for the','attraction subsided away for the','magnetism subsided away for the','charisma subsided away for the','glamour subsided away for the','prestige subsided away for the','status subsided away for the','reputation subsided away for the','fame subsided away for the','renown subsided away for the','notoriety subsided away for the','popularity subsided away for the','celebrity subsided away for the','stardom subsided away for the','glory subsided away for the','honour subsided away for the','pride subsided away for the','dignity subsided away for the','credibility subsided away for the','authority subsided away for the','influence subsided away for the','power subsided away for the','clout subsided away for the','traction subsided away for the','impetus subsided away for the','sparkle subsided away for the','shine subsided away for the','glow subsided away for the','radiance subsided away for the','brilliance subsided away for the','lustre subsided away for the','sheen subsided away for the','polish subsided away for the','gloss subsided away for the','aura subsided away for the','halo subsided away for the','the hall was deserted at the','the room was deserted at the','the venue was deserted at the','the stands were deserted at the','half of the hall was empty at the','half of the room was empty at the','most of the hall was empty at the','most of the room was empty at the','the hall was half empty at the','the room was half empty at the','small crowd came to the','tiny crowd came to the','interest fizzled for the','buzz fizzled for the','hype fizzled for the','enthusiasm fizzled for the','demand fizzled for the','excitement fizzled for the','applause fizzled for the','cheers fizzled for the','crowds fizzled for the','attendance fizzled for the','turnout fizzled for the','sales fizzled for the','support fizzled for the','energy fizzled for the','momentum fizzled for the','attention fizzled for the','publicity fizzled for the','coverage fizzled for the','curiosity fizzled for the','anticipation fizzled for the','appetite fizzled for the','fervour fizzled for the','zeal fizzled for the','passion fizzled for the','ardour fizzled for the','eagerness fizzled for the','hunger fizzled for the','craving fizzled for the','longing fizzled for the','desire fizzled for the','hope fizzled for the','morale fizzled for the','spirit fizzled for the','vigour fizzled for the','vitality fizzled for the','liveliness fizzled for the','fanfare fizzled for the','fuss fizzled for the','noise fizzled for the','thrill fizzled for the','delight fizzled for the','joy fizzled for the','pleasure fizzled for the','satisfaction fizzled for the','contentment fizzled for the','happiness fizzled for the','elation fizzled for the','euphoria fizzled for the','bliss fizzled for the','glee fizzled for the','merriment fizzled for the','cheer fizzled for the','goodwill fizzled for the','warmth fizzled for the','affection fizzled for the','fondness fizzled for the','liking fizzled for the','love fizzled for the','admiration fizzled for the','respect fizzled for the','esteem fizzled for the','regard fizzled for the','appreciation fizzled for the','gratitude fizzled for the','thanks fizzled for the','praise fizzled for the','acclaim fizzled for the','ovation fizzled for the','cheering fizzled for the','clapping fizzled for the','laughter fizzled for the','smiles fizzled for the','grins fizzled for the','interest died down for the','buzz died down for the','hype died down for the','enthusiasm died down for the','demand died down for the','excitement died down for the','applause died down for the','cheers died down for the','crowds died down for the','attendance died down for the','turnout died down for the','sales died down for the','support died down for the','energy died down for the','momentum died down for the','attention died down for the','publicity died down for the','coverage died down for the','curiosity died down for the','anticipation died down for the','appetite died down for the','fervour died down for the','zeal died down for the','passion died down for the','ardour died down for the','eagerness died down for the','hunger died down for the','craving died down for the','longing died down for the','desire died down for the','hope died down for the','morale died down for the','spirit died down for the','vigour died down for the','vitality died down for the','liveliness died down for the','fanfare died down for the','fuss died down for the','noise died down for the','thrill died down for the','delight died down for the','joy died down for the','pleasure died down for the','satisfaction died down for the','contentment died down for the','happiness died down for the','elation died down for the','euphoria died down for the','bliss died down for the','glee died down for the','merriment died down for the','cheer died down for the','goodwill died down for the','warmth died down for the','affection died down for the','fondness died down for the','liking died down for the','love died down for the','admiration died down for the','respect died down for the','esteem died down for the','regard died down for the','appreciation died down for the','gratitude died down for the','thanks died down for the','praise died down for the','acclaim died down for the','ovation died down for the','cheering died down for the','clapping died down for the','laughter died down for the','smiles died down for the','grins died down for the','interest cooled for the','buzz cooled for the','hype cooled for the','enthusiasm cooled for the','demand cooled for the','excitement cooled for the','applause cooled for the','cheers cooled for the','crowds cooled for the','attendance cooled for the','turnout cooled for the','sales cooled for the','support cooled for the','energy cooled for the','momentum cooled for the','attention cooled for the','publicity cooled for the','coverage cooled for the','curiosity cooled for the','anticipation cooled for the','appetite cooled for the','fervour cooled for the','zeal cooled for the','passion cooled for the','ardour cooled for the','eagerness cooled for the','hunger cooled for the','craving cooled for the','longing cooled for the','desire cooled for the','hope cooled for the','morale cooled for the','spirit cooled for the','vigour cooled for the','vitality cooled for the','liveliness cooled for the','fanfare cooled for the','fuss cooled for the','noise cooled for the','thrill cooled for the','delight cooled for the','joy cooled for the','pleasure cooled for the','satisfaction cooled for the','contentment cooled for the','happiness cooled for the','elation cooled for the','euphoria cooled for the','bliss cooled for the','glee cooled for the','merriment cooled for the','cheer cooled for the','goodwill cooled for the','warmth cooled for the','affection cooled for the','fondness cooled for the','liking cooled for the','love cooled for the','admiration cooled for the','respect cooled for the','esteem cooled for the','regard cooled for the','appreciation cooled for the','gratitude cooled for the','thanks cooled for the','praise cooled for the','acclaim cooled for the','ovation cooled for the','cheering cooled for the','clapping cooled for the','laughter cooled for the','smiles cooled for the','grins cooled for the','interest faded for the','buzz faded for the','hype faded for the','enthusiasm faded for the','demand faded for the','excitement faded for the','applause faded for the','cheers faded for the','crowds faded for the','attendance faded for the','turnout faded for the','sales faded for the','support faded for the','energy faded for the','momentum faded for the','attention faded for the','publicity faded for the','coverage faded for the','curiosity faded for the','anticipation faded for the','appetite faded for the','fervour faded for the','zeal faded for the','passion faded for the','ardour faded for the','eagerness faded for the','hunger faded for the','craving faded for the','longing faded for the','desire faded for the','hope faded for the','morale faded for the','spirit faded for the','vigour faded for the','vitality faded for the','liveliness faded for the','fanfare faded for the','fuss faded for the','noise faded for the','thrill faded for the','delight faded for the','joy faded for the','pleasure faded for the','satisfaction faded for the','contentment faded for the','happiness faded for the','elation faded for the','euphoria faded for the','bliss faded for the','glee faded for the','merriment faded for the','cheer faded for the','goodwill faded for the','warmth faded for the','affection faded for the','fondness faded for the','liking faded for the','love faded for the','admiration faded for the','respect faded for the','esteem faded for the','regard faded for the','appreciation faded for the','gratitude faded for the','thanks faded for the','praise faded for the','acclaim faded for the','ovation faded for the','cheering faded for the','clapping faded for the','laughter faded for the','smiles faded for the','grins faded for the','interest waned for the','buzz waned for the','hype waned for the','enthusiasm waned for the','demand waned for the','excitement waned for the','applause waned for the','cheers waned for the','crowds waned for the','attendance waned for the','turnout waned for the','sales waned for the','support waned for the','energy waned for the','momentum waned for the','attention waned for the','publicity waned for the','coverage waned for the','curiosity waned for the','anticipation waned for the','appetite waned for the','fervour waned for the','zeal waned for the','passion waned for the','ardour waned for the','eagerness waned for the','hunger waned for the','craving waned for the','longing waned for the','desire waned for the','hope waned for the','morale waned for the','spirit waned for the','vigour waned for the','vitality waned for the','liveliness waned for the','fanfare waned for the','fuss waned for the','noise waned for the','thrill waned for the','delight waned for the','joy waned for the','pleasure waned for the','satisfaction waned for the','contentment waned for the','happiness waned for the','elation waned for the','euphoria waned for the','bliss waned for the','glee waned for the','merriment waned for the','cheer waned for the','goodwill waned for the','warmth waned for the','affection waned for the','fondness waned for the','liking waned for the','love waned for the','admiration waned for the','respect waned for the','esteem waned for the','regard waned for the','appreciation waned for the','gratitude waned for the','thanks waned for the','praise waned for the','acclaim waned for the','ovation waned for the','cheering waned for the','clapping waned for the','laughter waned for the','smiles waned for the','grins waned for the','interest slumped for the','buzz slumped for the','hype slumped for the','enthusiasm slumped for the','demand slumped for the','excitement slumped for the','applause slumped for the','cheers slumped for the','crowds slumped for the','attendance slumped for the','turnout slumped for the','sales slumped for the','support slumped for the','energy slumped for the','momentum slumped for the','attention slumped for the','publicity slumped for the','coverage slumped for the','curiosity slumped for the','anticipation slumped for the','appetite slumped for the','fervour slumped for the','zeal slumped for the','passion slumped for the','ardour slumped for the','eagerness slumped for the','hunger slumped for the','craving slumped for the','longing slumped for the','desire slumped for the','hope slumped for the','morale slumped for the','spirit slumped for the','vigour slumped for the','vitality slumped for the','liveliness slumped for the','fanfare slumped for the','fuss slumped for the','noise slumped for the','thrill slumped for the','delight slumped for the','joy slumped for the','pleasure slumped for the','satisfaction slumped for the','contentment slumped for the','happiness slumped for the','elation slumped for the','euphoria slumped for the','bliss slumped for the','glee slumped for the','merriment slumped for the','cheer slumped for the','goodwill slumped for the','warmth slumped for the','affection slumped for the','fondness slumped for the','liking slumped for the','love slumped for the','admiration slumped for the','respect slumped for the','esteem slumped for the','regard slumped for the','appreciation slumped for the','gratitude slumped for the','thanks slumped for the','praise slumped for the','acclaim slumped for the','ovation slumped for the','cheering slumped for the','clapping slumped for the','laughter slumped for the','smiles slumped for the','grins slumped for the','interest softened for the','buzz softened for the','hype softened for the','enthusiasm softened for the','demand softened for the','excitement softened for the','applause softened for the','cheers softened for the','crowds softened for the','attendance softened for the','turnout softened for the','sales softened for the','support softened for the','energy softened for the','momentum softened for the','attention softened for the','publicity softened for the','coverage softened for the','curiosity softened for the','anticipation softened for the','appetite softened for the','fervour softened for the','zeal softened for the','passion softened for the','ardour softened for the','eagerness softened for the','hunger softened for the','craving softened for the','longing softened for the','desire softened for the','hope softened for the','morale softened for the','spirit softened for the','vigour softened for the','vitality softened for the','liveliness softened for the','fanfare softened for the','fuss softened for the','noise softened for the','thrill softened for the','delight softened for the','joy softened for the','pleasure softened for the','satisfaction softened for the','contentment softened for the','happiness softened for the','elation softened for the','euphoria softened for the','bliss softened for the','glee softened for the','merriment softened for the','cheer softened for the','goodwill softened for the','warmth softened for the','affection softened for the','fondness softened for the','liking softened for the','love softened for the','admiration softened for the','respect softened for the','esteem softened for the','regard softened for the','appreciation softened for the','gratitude softened for the','thanks softened for the','praise softened for the','acclaim softened for the','ovation softened for the','cheering softened for the','clapping softened for the','laughter softened for the','smiles softened for the','grins softened for the','interest faded down for the','buzz faded down for the','hype faded down for the','enthusiasm faded down for the','demand faded down for the','excitement faded down for the','applause faded down for the','cheers faded down for the','crowds faded down for the','attendance faded down for the','turnout faded down for the','sales faded down for the','support faded down for the','energy faded down for the','momentum faded down for the','attention faded down for the','publicity faded down for the','coverage faded down for the','curiosity faded down for the','anticipation faded down for the','appetite faded down for the','fervour faded down for the','zeal faded down for the','passion faded down for the','ardour faded down for the','eagerness faded down for the','hunger faded down for the','craving faded down for the','longing faded down for the','desire faded down for the','hope faded down for the','morale faded down for the','spirit faded down for the','vigour faded down for the','vitality faded down for the','liveliness faded down for the','fanfare faded down for the','fuss faded down for the','noise faded down for the','thrill faded down for the','delight faded down for the','joy faded down for the','pleasure faded down for the','satisfaction faded down for the','contentment faded down for the','happiness faded down for the','elation faded down for the','euphoria faded down for the','bliss faded down for the','glee faded down for the','merriment faded down for the','cheer faded down for the','goodwill faded down for the','warmth faded down for the','affection faded down for the','fondness faded down for the','liking faded down for the','love faded down for the','admiration faded down for the','respect faded down for the','esteem faded down for the','regard faded down for the','appreciation faded down for the','gratitude faded down for the','thanks faded down for the','praise faded down for the','acclaim faded down for the','ovation faded down for the','cheering faded down for the','clapping faded down for the','laughter faded down for the','smiles faded down for the','grins faded down for the','interest quieted down for the','buzz quieted down for the','hype quieted down for the','enthusiasm quieted down for the','demand quieted down for the','excitement quieted down for the','applause quieted down for the','cheers quieted down for the','crowds quieted down for the','attendance quieted down for the','turnout quieted down for the','sales quieted down for the','support quieted down for the','energy quieted down for the','momentum quieted down for the','attention quieted down for the','publicity quieted down for the','coverage quieted down for the','curiosity quieted down for the','anticipation quieted down for the','appetite quieted down for the','fervour quieted down for the','zeal quieted down for the','passion quieted down for the','ardour quieted down for the','eagerness quieted down for the','hunger quieted down for the','craving quieted down for the','longing quieted down for the','desire quieted down for the','hope quieted down for the','morale quieted down for the','spirit quieted down for the','vigour quieted down for the','vitality quieted down for the','liveliness quieted down for the','fanfare quieted down for the','fuss quieted down for the','noise quieted down for the','thrill quieted down for the','delight quieted down for the','joy quieted down for the','pleasure quieted down for the','satisfaction quieted down for the','contentment quieted down for the','happiness quieted down for the','elation quieted down for the','euphoria quieted down for the','bliss quieted down for the','glee quieted down for the','merriment quieted down for the','cheer quieted down for the','goodwill quieted down for the','warmth quieted down for the','affection quieted down for the','fondness quieted down for the','liking quieted down for the','love quieted down for the','admiration quieted down for the','respect quieted down for the','esteem quieted down for the','regard quieted down for the','appreciation quieted down for the','gratitude quieted down for the','thanks quieted down for the','praise quieted down for the','acclaim quieted down for the','ovation quieted down for the','cheering quieted down for the','clapping quieted down for the','laughter quieted down for the','smiles quieted down for the','grins quieted down for the','interest softened down for the','buzz softened down for the','hype softened down for the','enthusiasm softened down for the','demand softened down for the','excitement softened down for the','applause softened down for the','cheers softened down for the','crowds softened down for the','attendance softened down for the','turnout softened down for the','sales softened down for the','support softened down for the','energy softened down for the','momentum softened down for the','attention softened down for the','publicity softened down for the','coverage softened down for the','curiosity softened down for the','anticipation softened down for the','appetite softened down for the','fervour softened down for the','zeal softened down for the','passion softened down for the','ardour softened down for the','eagerness softened down for the','hunger softened down for the','craving softened down for the','longing softened down for the','desire softened down for the','hope softened down for the','morale softened down for the','spirit softened down for the','vigour softened down for the','vitality softened down for the','liveliness softened down for the','fanfare softened down for the','fuss softened down for the','noise softened down for the','thrill softened down for the','delight softened down for the','joy softened down for the','pleasure softened down for the','satisfaction softened down for the','contentment softened down for the','happiness softened down for the','elation softened down for the','euphoria softened down for the','bliss softened down for the','glee softened down for the','merriment softened down for the','cheer softened down for the','goodwill softened down for the','warmth softened down for the','affection softened down for the','fondness softened down for the','liking softened down for the','love softened down for the','admiration softened down for the','respect softened down for the','esteem softened down for the','regard softened down for the','appreciation softened down for the','gratitude softened down for the','thanks softened down for the','praise softened down for the','acclaim softened down for the','ovation softened down for the','cheering softened down for the','clapping softened down for the','laughter softened down for the','smiles softened down for the','grins softened down for the','interest eased down for the','buzz eased down for the','hype eased down for the','enthusiasm eased down for the','demand eased down for the','excitement eased down for the','applause eased down for the','cheers eased down for the','crowds eased down for the','attendance eased down for the','turnout eased down for the','sales eased down for the','support eased down for the','energy eased down for the','momentum eased down for the','attention eased down for the','publicity eased down for the','coverage eased down for the','curiosity eased down for the','anticipation eased down for the','appetite eased down for the','fervour eased down for the','zeal eased down for the','passion eased down for the','ardour eased down for the','eagerness eased down for the','hunger eased down for the','craving eased down for the','longing eased down for the','desire eased down for the','hope eased down for the','morale eased down for the','spirit eased down for the','vigour eased down for the','vitality eased down for the','liveliness eased down for the','fanfare eased down for the','fuss eased down for the','noise eased down for the','thrill eased down for the','delight eased down for the','joy eased down for the','pleasure eased down for the','satisfaction eased down for the','contentment eased down for the','happiness eased down for the','elation eased down for the','euphoria eased down for the','bliss eased down for the','glee eased down for the','merriment eased down for the','cheer eased down for the','goodwill eased down for the','warmth eased down for the','affection eased down for the','fondness eased down for the','liking eased down for the','love eased down for the','admiration eased down for the','respect eased down for the','esteem eased down for the','regard eased down for the','appreciation eased down for the','gratitude eased down for the','thanks eased down for the','praise eased down for the','acclaim eased down for the','ovation eased down for the','cheering eased down for the','clapping eased down for the','laughter eased down for the','smiles eased down for the','grins eased down for the','interest slackened off for the','buzz slackened off for the','hype slackened off for the','enthusiasm slackened off for the','demand slackened off for the','excitement slackened off for the','applause slackened off for the','cheers slackened off for the','crowds slackened off for the','attendance slackened off for the','turnout slackened off for the','sales slackened off for the','support slackened off for the','energy slackened off for the','momentum slackened off for the','attention slackened off for the','publicity slackened off for the','coverage slackened off for the','curiosity slackened off for the','anticipation slackened off for the','appetite slackened off for the','fervour slackened off for the','zeal slackened off for the','passion slackened off for the','ardour slackened off for the','eagerness slackened off for the','hunger slackened off for the','craving slackened off for the','longing slackened off for the','desire slackened off for the','hope slackened off for the','morale slackened off for the','spirit slackened off for the','vigour slackened off for the','vitality slackened off for the','liveliness slackened off for the','fanfare slackened off for the','fuss slackened off for the','noise slackened off for the','thrill slackened off for the','delight slackened off for the','joy slackened off for the','pleasure slackened off for the','satisfaction slackened off for the','contentment slackened off for the','happiness slackened off for the','elation slackened off for the','euphoria slackened off for the','bliss slackened off for the','glee slackened off for the','merriment slackened off for the','cheer slackened off for the','goodwill slackened off for the','warmth slackened off for the','affection slackened off for the','fondness slackened off for the','liking slackened off for the','love slackened off for the','admiration slackened off for the','respect slackened off for the','esteem slackened off for the','regard slackened off for the','appreciation slackened off for the','gratitude slackened off for the','thanks slackened off for the','praise slackened off for the','acclaim slackened off for the','ovation slackened off for the','cheering slackened off for the','clapping slackened off for the','laughter slackened off for the','smiles slackened off for the','grins slackened off for the','interest let off for the','buzz let off for the','hype let off for the','enthusiasm let off for the','demand let off for the','excitement let off for the','applause let off for the','cheers let off for the','crowds let off for the','attendance let off for the','turnout let off for the','sales let off for the','support let off for the','energy let off for the','momentum let off for the','attention let off for the','publicity let off for the','coverage let off for the','curiosity let off for the','anticipation let off for the','appetite let off for the','fervour let off for the','zeal let off for the','passion let off for the','ardour let off for the','eagerness let off for the','hunger let off for the','craving let off for the','longing let off for the','desire let off for the','hope let off for the','morale let off for the','spirit let off for the','vigour let off for the','vitality let off for the','liveliness let off for the','fanfare let off for the','fuss let off for the','noise let off for the','thrill let off for the','delight let off for the','joy let off for the','pleasure let off for the','satisfaction let off for the','contentment let off for the','happiness let off for the','elation let off for the','euphoria let off for the','bliss let off for the','glee let off for the','merriment let off for the','cheer let off for the','goodwill let off for the','warmth let off for the','affection let off for the','fondness let off for the','liking let off for the','love let off for the','admiration let off for the','respect let off for the','esteem let off for the','regard let off for the','appreciation let off for the','gratitude let off for the','thanks let off for the','praise let off for the','acclaim let off for the','ovation let off for the','cheering let off for the','clapping let off for the','laughter let off for the','smiles let off for the','grins let off for the','interest dropped down for the','buzz dropped down for the','hype dropped down for the','enthusiasm dropped down for the','demand dropped down for the','excitement dropped down for the','applause dropped down for the','cheers dropped down for the','crowds dropped down for the','attendance dropped down for the','turnout dropped down for the','sales dropped down for the','support dropped down for the','energy dropped down for the','momentum dropped down for the','attention dropped down for the','publicity dropped down for the','coverage dropped down for the','curiosity dropped down for the','anticipation dropped down for the','appetite dropped down for the','fervour dropped down for the','zeal dropped down for the','passion dropped down for the','ardour dropped down for the','eagerness dropped down for the','hunger dropped down for the','craving dropped down for the','longing dropped down for the','desire dropped down for the','hope dropped down for the','morale dropped down for the','spirit dropped down for the','vigour dropped down for the','vitality dropped down for the','liveliness dropped down for the','fanfare dropped down for the','fuss dropped down for the','noise dropped down for the','thrill dropped down for the','delight dropped down for the','joy dropped down for the','pleasure dropped down for the','satisfaction dropped down for the','contentment dropped down for the','happiness dropped down for the','elation dropped down for the','euphoria dropped down for the','bliss dropped down for the','glee dropped down for the','merriment dropped down for the','cheer dropped down for the','goodwill dropped down for the','warmth dropped down for the','affection dropped down for the','fondness dropped down for the','liking dropped down for the','love dropped down for the','admiration dropped down for the','respect dropped down for the','esteem dropped down for the','regard dropped down for the','appreciation dropped down for the','gratitude dropped down for the','thanks dropped down for the','praise dropped down for the','acclaim dropped down for the','ovation dropped down for the','cheering dropped down for the','clapping dropped down for the','laughter dropped down for the','smiles dropped down for the','grins dropped down for the','interest fell down for the','buzz fell down for the','hype fell down for the','enthusiasm fell down for the','demand fell down for the','excitement fell down for the','applause fell down for the','cheers fell down for the','crowds fell down for the','attendance fell down for the','turnout fell down for the','sales fell down for the','support fell down for the','energy fell down for the','momentum fell down for the','attention fell down for the','publicity fell down for the','coverage fell down for the','curiosity fell down for the','anticipation fell down for the','appetite fell down for the','fervour fell down for the','zeal fell down for the','passion fell down for the','ardour fell down for the','eagerness fell down for the','hunger fell down for the','craving fell down for the','longing fell down for the','desire fell down for the','hope fell down for the','morale fell down for the','spirit fell down for the','vigour fell down for the','vitality fell down for the','liveliness fell down for the','fanfare fell down for the','fuss fell down for the','noise fell down for the','thrill fell down for the','delight fell down for the','joy fell down for the','pleasure fell down for the','satisfaction fell down for the','contentment fell down for the','happiness fell down for the','elation fell down for the','euphoria fell down for the','bliss fell down for the','glee fell down for the','merriment fell down for the','cheer fell down for the','goodwill fell down for the','warmth fell down for the','affection fell down for the','fondness fell down for the','liking fell down for the','love fell down for the','admiration fell down for the','respect fell down for the','esteem fell down for the','regard fell down for the','appreciation fell down for the','gratitude fell down for the','thanks fell down for the','praise fell down for the','acclaim fell down for the','ovation fell down for the','cheering fell down for the','clapping fell down for the','laughter fell down for the','smiles fell down for the','grins fell down for the','interest drifted down for the','buzz drifted down for the','hype drifted down for the','enthusiasm drifted down for the','demand drifted down for the','excitement drifted down for the','applause drifted down for the','cheers drifted down for the','crowds drifted down for the','attendance drifted down for the','turnout drifted down for the','sales drifted down for the','support drifted down for the','energy drifted down for the','momentum drifted down for the','attention drifted down for the','publicity drifted down for the','coverage drifted down for the','curiosity drifted down for the','anticipation drifted down for the','appetite drifted down for the','fervour drifted down for the','zeal drifted down for the','passion drifted down for the','ardour drifted down for the','eagerness drifted down for the','hunger drifted down for the','craving drifted down for the','longing drifted down for the','desire drifted down for the','hope drifted down for the','morale drifted down for the','spirit drifted down for the','vigour drifted down for the','vitality drifted down for the','liveliness drifted down for the','fanfare drifted down for the','fuss drifted down for the','noise drifted down for the','thrill drifted down for the','delight drifted down for the','joy drifted down for the','pleasure drifted down for the','satisfaction drifted down for the','contentment drifted down for the','happiness drifted down for the','elation drifted down for the','euphoria drifted down for the','bliss drifted down for the','glee drifted down for the','merriment drifted down for the','cheer drifted down for the','goodwill drifted down for the','warmth drifted down for the','affection drifted down for the','fondness drifted down for the','liking drifted down for the','love drifted down for the','admiration drifted down for the','respect drifted down for the','esteem drifted down for the','regard drifted down for the','appreciation drifted down for the','gratitude drifted down for the','thanks drifted down for the','praise drifted down for the','acclaim drifted down for the','ovation drifted down for the','cheering drifted down for the','clapping drifted down for the','laughter drifted down for the','smiles drifted down for the','grins drifted down for the','interest floated down for the','buzz floated down for the','hype floated down for the','enthusiasm floated down for the','demand floated down for the','excitement floated down for the','applause floated down for the','cheers floated down for the','crowds floated down for the','attendance floated down for the','turnout floated down for the','sales floated down for the','support floated down for the','energy floated down for the','momentum floated down for the','attention floated down for the','publicity floated down for the','coverage floated down for the','curiosity floated down for the','anticipation floated down for the','appetite floated down for the','fervour floated down for the','zeal floated down for the','passion floated down for the','ardour floated down for the','eagerness floated down for the','hunger floated down for the','craving floated down for the','longing floated down for the','desire floated down for the','hope floated down for the','morale floated down for the','spirit floated down for the','vigour floated down for the','vitality floated down for the','liveliness floated down for the','fanfare floated down for the','fuss floated down for the','noise floated down for the','thrill floated down for the','delight floated down for the','joy floated down for the','pleasure floated down for the','satisfaction floated down for the','contentment floated down for the','happiness floated down for the','elation floated down for the','euphoria floated down for the','bliss floated down for the','glee floated down for the','merriment floated down for the','cheer floated down for the','goodwill floated down for the','warmth floated down for the','affection floated down for the','fondness floated down for the','liking floated down for the','love floated down for the','admiration floated down for the','respect floated down for the','esteem floated down for the','regard floated down for the','appreciation floated down for the','gratitude floated down for the','thanks floated down for the','praise floated down for the','acclaim floated down for the','ovation floated down for the','cheering floated down for the','clapping floated down for the','laughter floated down for the','smiles floated down for the','grins floated down for the','interest dipped for the','buzz dipped for the','hype dipped for the','enthusiasm dipped for the','demand dipped for the','excitement dipped for the','applause dipped for the','cheers dipped for the','crowds dipped for the','attendance dipped for the','turnout dipped for the','sales dipped for the','support dipped for the','energy dipped for the','momentum dipped for the','attention dipped for the','publicity dipped for the','coverage dipped for the','curiosity dipped for the','anticipation dipped for the','appetite dipped for the','fervour dipped for the','zeal dipped for the','passion dipped for the','ardour dipped for the','eagerness dipped for the','hunger dipped for the','craving dipped for the','longing dipped for the','desire dipped for the','hope dipped for the','morale dipped for the','spirit dipped for the','vigour dipped for the','vitality dipped for the','liveliness dipped for the','fanfare dipped for the','fuss dipped for the','noise dipped for the','thrill dipped for the','delight dipped for the','joy dipped for the','pleasure dipped for the','satisfaction dipped for the','contentment dipped for the','happiness dipped for the','elation dipped for the','euphoria dipped for the','bliss dipped for the','glee dipped for the','merriment dipped for the','cheer dipped for the','goodwill dipped for the','warmth dipped for the','affection dipped for the','fondness dipped for the','liking dipped for the','love dipped for the','admiration dipped for the','respect dipped for the','esteem dipped for the','regard dipped for the','appreciation dipped for the','gratitude dipped for the','thanks dipped for the','praise dipped for the','acclaim dipped for the','ovation dipped for the','cheering dipped for the','clapping dipped for the','laughter dipped for the','smiles dipped for the','grins dipped for the','interest dipped down for the','buzz dipped down for the','hype dipped down for the','enthusiasm dipped down for the','demand dipped down for the','excitement dipped down for the','applause dipped down for the','cheers dipped down for the','crowds dipped down for the','attendance dipped down for the','turnout dipped down for the','sales dipped down for the','support dipped down for the','energy dipped down for the','momentum dipped down for the','attention dipped down for the','publicity dipped down for the','coverage dipped down for the','curiosity dipped down for the','anticipation dipped down for the','appetite dipped down for the','fervour dipped down for the','zeal dipped down for the','passion dipped down for the','ardour dipped down for the','eagerness dipped down for the','hunger dipped down for the','craving dipped down for the','longing dipped down for the','desire dipped down for the','hope dipped down for the','morale dipped down for the','spirit dipped down for the','vigour dipped down for the','vitality dipped down for the','liveliness dipped down for the','fanfare dipped down for the','fuss dipped down for the','noise dipped down for the','thrill dipped down for the','delight dipped down for the','joy dipped down for the','pleasure dipped down for the','satisfaction dipped down for the','contentment dipped down for the','happiness dipped down for the','elation dipped down for the','euphoria dipped down for the','bliss dipped down for the','glee dipped down for the','merriment dipped down for the','cheer dipped down for the','goodwill dipped down for the','warmth dipped down for the','affection dipped down for the','fondness dipped down for the','liking dipped down for the','love dipped down for the','admiration dipped down for the','respect dipped down for the','esteem dipped down for the','regard dipped down for the','appreciation dipped down for the','gratitude dipped down for the','thanks dipped down for the','praise dipped down for the','acclaim dipped down for the','ovation dipped down for the','cheering dipped down for the','clapping dipped down for the','laughter dipped down for the','smiles dipped down for the','grins dipped down for the','interest dipped lower for the','buzz dipped lower for the','hype dipped lower for the','enthusiasm dipped lower for the','demand dipped lower for the','excitement dipped lower for the','applause dipped lower for the','cheers dipped lower for the','crowds dipped lower for the','attendance dipped lower for the','turnout dipped lower for the','sales dipped lower for the','support dipped lower for the','energy dipped lower for the','momentum dipped lower for the','attention dipped lower for the','publicity dipped lower for the','coverage dipped lower for the','curiosity dipped lower for the','anticipation dipped lower for the','appetite dipped lower for the','fervour dipped lower for the','zeal dipped lower for the','passion dipped lower for the','ardour dipped lower for the','eagerness dipped lower for the','hunger dipped lower for the','craving dipped lower for the','longing dipped lower for the','desire dipped lower for the','hope dipped lower for the','morale dipped lower for the','spirit dipped lower for the','vigour dipped lower for the','vitality dipped lower for the','liveliness dipped lower for the','fanfare dipped lower for the','fuss dipped lower for the','noise dipped lower for the','thrill dipped lower for the','delight dipped lower for the','joy dipped lower for the','pleasure dipped lower for the','satisfaction dipped lower for the','contentment dipped lower for the','happiness dipped lower for the','elation dipped lower for the','euphoria dipped lower for the','bliss dipped lower for the','glee dipped lower for the','merriment dipped lower for the','cheer dipped lower for the','goodwill dipped lower for the','warmth dipped lower for the','affection dipped lower for the','fondness dipped lower for the','liking dipped lower for the','love dipped lower for the','admiration dipped lower for the','respect dipped lower for the','esteem dipped lower for the','regard dipped lower for the','appreciation dipped lower for the','gratitude dipped lower for the','thanks dipped lower for the','praise dipped lower for the','acclaim dipped lower for the','ovation dipped lower for the','cheering dipped lower for the','clapping dipped lower for the','laughter dipped lower for the','smiles dipped lower for the','grins dipped lower for the','interest tumbled for the','buzz tumbled for the','hype tumbled for the','enthusiasm tumbled for the','demand tumbled for the','excitement tumbled for the','applause tumbled for the','cheers tumbled for the','crowds tumbled for the','attendance tumbled for the','turnout tumbled for the','sales tumbled for the','support tumbled for the','energy tumbled for the','momentum tumbled for the','attention tumbled for the','publicity tumbled for the','coverage tumbled for the','curiosity tumbled for the','anticipation tumbled for the','appetite tumbled for the','fervour tumbled for the','zeal tumbled for the','passion tumbled for the','ardour tumbled for the','eagerness tumbled for the','hunger tumbled for the','craving tumbled for the','longing tumbled for the','desire tumbled for the','hope tumbled for the','morale tumbled for the','spirit tumbled for the','vigour tumbled for the','vitality tumbled for the','liveliness tumbled for the','fanfare tumbled for the','fuss tumbled for the','noise tumbled for the','thrill tumbled for the','delight tumbled for the','joy tumbled for the','pleasure tumbled for the','satisfaction tumbled for the','contentment tumbled for the','happiness tumbled for the','elation tumbled for the','euphoria tumbled for the','bliss tumbled for the','glee tumbled for the','merriment tumbled for the','cheer tumbled for the','goodwill tumbled for the','warmth tumbled for the','affection tumbled for the','fondness tumbled for the','liking tumbled for the','love tumbled for the','admiration tumbled for the','respect tumbled for the','esteem tumbled for the','regard tumbled for the','appreciation tumbled for the','gratitude tumbled for the','thanks tumbled for the','praise tumbled for the','acclaim tumbled for the','ovation tumbled for the','cheering tumbled for the','clapping tumbled for the','laughter tumbled for the','smiles tumbled for the','grins tumbled for the','interest toppled for the','buzz toppled for the','hype toppled for the','enthusiasm toppled for the','demand toppled for the','excitement toppled for the','applause toppled for the','cheers toppled for the','crowds toppled for the','attendance toppled for the','turnout toppled for the','sales toppled for the','support toppled for the','energy toppled for the','momentum toppled for the','attention toppled for the','publicity toppled for the','coverage toppled for the','curiosity toppled for the','anticipation toppled for the','appetite toppled for the','fervour toppled for the','zeal toppled for the','passion toppled for the','ardour toppled for the','eagerness toppled for the','hunger toppled for the','craving toppled for the','longing toppled for the','desire toppled for the','hope toppled for the','morale toppled for the','spirit toppled for the','vigour toppled for the','vitality toppled for the','liveliness toppled for the','fanfare toppled for the','fuss toppled for the','noise toppled for the','thrill toppled for the','delight toppled for the','joy toppled for the','pleasure toppled for the','satisfaction toppled for the','contentment toppled for the','happiness toppled for the','elation toppled for the','euphoria toppled for the','bliss toppled for the','glee toppled for the','merriment toppled for the','cheer toppled for the','goodwill toppled for the','warmth toppled for the','affection toppled for the','fondness toppled for the','liking toppled for the','love toppled for the','admiration toppled for the','respect toppled for the','esteem toppled for the','regard toppled for the','appreciation toppled for the','gratitude toppled for the','thanks toppled for the','praise toppled for the','acclaim toppled for the','ovation toppled for the','cheering toppled for the','clapping toppled for the','laughter toppled for the','smiles toppled for the','grins toppled for the','interest slumped down for the','buzz slumped down for the','hype slumped down for the','enthusiasm slumped down for the','demand slumped down for the','excitement slumped down for the','applause slumped down for the','cheers slumped down for the','crowds slumped down for the','attendance slumped down for the','turnout slumped down for the','sales slumped down for the','support slumped down for the','energy slumped down for the','momentum slumped down for the','attention slumped down for the','publicity slumped down for the','coverage slumped down for the','curiosity slumped down for the','anticipation slumped down for the','appetite slumped down for the','fervour slumped down for the','zeal slumped down for the','passion slumped down for the','ardour slumped down for the','eagerness slumped down for the','hunger slumped down for the','craving slumped down for the','longing slumped down for the','desire slumped down for the','hope slumped down for the','morale slumped down for the','spirit slumped down for the','vigour slumped down for the','vitality slumped down for the','liveliness slumped down for the','fanfare slumped down for the','fuss slumped down for the','noise slumped down for the','thrill slumped down for the','delight slumped down for the','joy slumped down for the','pleasure slumped down for the','satisfaction slumped down for the','contentment slumped down for the','happiness slumped down for the','elation slumped down for the','euphoria slumped down for the','bliss slumped down for the','glee slumped down for the','merriment slumped down for the','cheer slumped down for the','goodwill slumped down for the','warmth slumped down for the','affection slumped down for the','fondness slumped down for the','liking slumped down for the','love slumped down for the','admiration slumped down for the','respect slumped down for the','esteem slumped down for the','regard slumped down for the','appreciation slumped down for the','gratitude slumped down for the','thanks slumped down for the','praise slumped down for the','acclaim slumped down for the','ovation slumped down for the','cheering slumped down for the','clapping slumped down for the','laughter slumped down for the','smiles slumped down for the','grins slumped down for the','interest sagged down for the','buzz sagged down for the','hype sagged down for the','enthusiasm sagged down for the','demand sagged down for the','excitement sagged down for the','applause sagged down for the','cheers sagged down for the','crowds sagged down for the','attendance sagged down for the','turnout sagged down for the','sales sagged down for the','support sagged down for the','energy sagged down for the','momentum sagged down for the','attention sagged down for the','publicity sagged down for the','coverage sagged down for the','curiosity sagged down for the','anticipation sagged down for the','appetite sagged down for the','fervour sagged down for the','zeal sagged down for the','passion sagged down for the','ardour sagged down for the','eagerness sagged down for the','hunger sagged down for the','craving sagged down for the','longing sagged down for the','desire sagged down for the','hope sagged down for the','morale sagged down for the','spirit sagged down for the','vigour sagged down for the','vitality sagged down for the','liveliness sagged down for the','fanfare sagged down for the','fuss sagged down for the','noise sagged down for the','thrill sagged down for the','delight sagged down for the','joy sagged down for the','pleasure sagged down for the','satisfaction sagged down for the','contentment sagged down for the','happiness sagged down for the','elation sagged down for the','euphoria sagged down for the','bliss sagged down for the','glee sagged down for the','merriment sagged down for the','cheer sagged down for the','goodwill sagged down for the','warmth sagged down for the','affection sagged down for the','fondness sagged down for the','liking sagged down for the','love sagged down for the','admiration sagged down for the','respect sagged down for the','esteem sagged down for the','regard sagged down for the','appreciation sagged down for the','gratitude sagged down for the','thanks sagged down for the','praise sagged down for the','acclaim sagged down for the','ovation sagged down for the','cheering sagged down for the','clapping sagged down for the','laughter sagged down for the','smiles sagged down for the','grins sagged down for the','interest drooped down for the','buzz drooped down for the','hype drooped down for the','enthusiasm drooped down for the','demand drooped down for the','excitement drooped down for the','applause drooped down for the','cheers drooped down for the','crowds drooped down for the','attendance drooped down for the','turnout drooped down for the','sales drooped down for the','support drooped down for the','energy drooped down for the','momentum drooped down for the','attention drooped down for the','publicity drooped down for the','coverage drooped down for the','curiosity drooped down for the','anticipation drooped down for the','appetite drooped down for the','fervour drooped down for the','zeal drooped down for the','passion drooped down for the','ardour drooped down for the','eagerness drooped down for the','hunger drooped down for the','craving drooped down for the','longing drooped down for the','desire drooped down for the','hope drooped down for the','morale drooped down for the','spirit drooped down for the','vigour drooped down for the','vitality drooped down for the','liveliness drooped down for the','fanfare drooped down for the','fuss drooped down for the','noise drooped down for the','thrill drooped down for the','delight drooped down for the','joy drooped down for the','pleasure drooped down for the','satisfaction drooped down for the','contentment drooped down for the','happiness drooped down for the','elation drooped down for the','euphoria drooped down for the','bliss drooped down for the','glee drooped down for the','merriment drooped down for the','cheer drooped down for the','goodwill drooped down for the','warmth drooped down for the','affection drooped down for the','fondness drooped down for the','liking drooped down for the','love drooped down for the','admiration drooped down for the','respect drooped down for the','esteem drooped down for the','regard drooped down for the','appreciation drooped down for the','gratitude drooped down for the','thanks drooped down for the','praise drooped down for the','acclaim drooped down for the','ovation drooped down for the','cheering drooped down for the','clapping drooped down for the','laughter drooped down for the','smiles drooped down for the','grins drooped down for the','interest wilted away for the','buzz wilted away for the','hype wilted away for the','enthusiasm wilted away for the','demand wilted away for the','excitement wilted away for the','applause wilted away for the','cheers wilted away for the','crowds wilted away for the','attendance wilted away for the','turnout wilted away for the','sales wilted away for the','support wilted away for the','energy wilted away for the','momentum wilted away for the','attention wilted away for the','publicity wilted away for the','coverage wilted away for the','curiosity wilted away for the','anticipation wilted away for the','appetite wilted away for the','fervour wilted away for the','zeal wilted away for the','passion wilted away for the','ardour wilted away for the','eagerness wilted away for the','hunger wilted away for the','craving wilted away for the','longing wilted away for the','desire wilted away for the','hope wilted away for the','morale wilted away for the','spirit wilted away for the','vigour wilted away for the','vitality wilted away for the','liveliness wilted away for the','fanfare wilted away for the','fuss wilted away for the','noise wilted away for the','thrill wilted away for the','delight wilted away for the','joy wilted away for the','pleasure wilted away for the','satisfaction wilted away for the','contentment wilted away for the','happiness wilted away for the','elation wilted away for the','euphoria wilted away for the','bliss wilted away for the','glee wilted away for the','merriment wilted away for the','cheer wilted away for the','goodwill wilted away for the','warmth wilted away for the','affection wilted away for the','fondness wilted away for the','liking wilted away for the','love wilted away for the','admiration wilted away for the','respect wilted away for the','esteem wilted away for the','regard wilted away for the','appreciation wilted away for the','gratitude wilted away for the','thanks wilted away for the','praise wilted away for the','acclaim wilted away for the','ovation wilted away for the','cheering wilted away for the','clapping wilted away for the','laughter wilted away for the','smiles wilted away for the','grins wilted away for the','interest wilted down for the','buzz wilted down for the','hype wilted down for the','enthusiasm wilted down for the','demand wilted down for the','excitement wilted down for the','applause wilted down for the','cheers wilted down for the','crowds wilted down for the','attendance wilted down for the','turnout wilted down for the','sales wilted down for the','support wilted down for the','energy wilted down for the','momentum wilted down for the','attention wilted down for the','publicity wilted down for the','coverage wilted down for the','curiosity wilted down for the','anticipation wilted down for the','appetite wilted down for the','fervour wilted down for the','zeal wilted down for the','passion wilted down for the','ardour wilted down for the','eagerness wilted down for the','hunger wilted down for the','craving wilted down for the','longing wilted down for the','desire wilted down for the','hope wilted down for the','morale wilted down for the','spirit wilted down for the','vigour wilted down for the','vitality wilted down for the','liveliness wilted down for the','fanfare wilted down for the','fuss wilted down for the','noise wilted down for the','thrill wilted down for the','delight wilted down for the','joy wilted down for the','pleasure wilted down for the','satisfaction wilted down for the','contentment wilted down for the','happiness wilted down for the','elation wilted down for the','euphoria wilted down for the','bliss wilted down for the','glee wilted down for the','merriment wilted down for the','cheer wilted down for the','goodwill wilted down for the','warmth wilted down for the','affection wilted down for the','fondness wilted down for the','liking wilted down for the','love wilted down for the','admiration wilted down for the','respect wilted down for the','esteem wilted down for the','regard wilted down for the','appreciation wilted down for the','gratitude wilted down for the','thanks wilted down for the','praise wilted down for the','acclaim wilted down for the','ovation wilted down for the','cheering wilted down for the','clapping wilted down for the','laughter wilted down for the','smiles wilted down for the','grins wilted down for the','interest shriveled away for the','buzz shriveled away for the','hype shriveled away for the','enthusiasm shriveled away for the','demand shriveled away for the','excitement shriveled away for the','applause shriveled away for the','cheers shriveled away for the','crowds shriveled away for the','attendance shriveled away for the','turnout shriveled away for the','sales shriveled away for the','support shriveled away for the','energy shriveled away for the','momentum shriveled away for the','attention shriveled away for the','publicity shriveled away for the','coverage shriveled away for the','curiosity shriveled away for the','anticipation shriveled away for the','appetite shriveled away for the','fervour shriveled away for the','zeal shriveled away for the','passion shriveled away for the','ardour shriveled away for the','eagerness shriveled away for the','hunger shriveled away for the','craving shriveled away for the','longing shriveled away for the','desire shriveled away for the','hope shriveled away for the','morale shriveled away for the','spirit shriveled away for the','vigour shriveled away for the','vitality shriveled away for the','liveliness shriveled away for the','fanfare shriveled away for the','fuss shriveled away for the','noise shriveled away for the','thrill shriveled away for the','delight shriveled away for the','joy shriveled away for the','pleasure shriveled away for the','satisfaction shriveled away for the','contentment shriveled away for the','happiness shriveled away for the','elation shriveled away for the','euphoria shriveled away for the','bliss shriveled away for the','glee shriveled away for the','merriment shriveled away for the','cheer shriveled away for the','goodwill shriveled away for the','warmth shriveled away for the','affection shriveled away for the','fondness shriveled away for the','liking shriveled away for the','love shriveled away for the','admiration shriveled away for the','respect shriveled away for the','esteem shriveled away for the','regard shriveled away for the','appreciation shriveled away for the','gratitude shriveled away for the','thanks shriveled away for the','praise shriveled away for the','acclaim shriveled away for the','ovation shriveled away for the','cheering shriveled away for the','clapping shriveled away for the','laughter shriveled away for the','smiles shriveled away for the','grins shriveled away for the','interest withered down for the','buzz withered down for the','hype withered down for the','enthusiasm withered down for the','demand withered down for the','excitement withered down for the','applause withered down for the','cheers withered down for the','crowds withered down for the','attendance withered down for the','turnout withered down for the','sales withered down for the','support withered down for the','energy withered down for the','momentum withered down for the','attention withered down for the','publicity withered down for the','coverage withered down for the','curiosity withered down for the','anticipation withered down for the','appetite withered down for the','fervour withered down for the','zeal withered down for the','passion withered down for the','ardour withered down for the','eagerness withered down for the','hunger withered down for the','craving withered down for the','longing withered down for the','desire withered down for the','hope withered down for the','morale withered down for the','spirit withered down for the','vigour withered down for the','vitality withered down for the','liveliness withered down for the','fanfare withered down for the','fuss withered down for the','noise withered down for the','thrill withered down for the','delight withered down for the','joy withered down for the','pleasure withered down for the','satisfaction withered down for the','contentment withered down for the','happiness withered down for the','elation withered down for the','euphoria withered down for the','bliss withered down for the','glee withered down for the','merriment withered down for the','cheer withered down for the','goodwill withered down for the','warmth withered down for the','affection withered down for the','fondness withered down for the','liking withered down for the','love withered down for the','admiration withered down for the','respect withered down for the','esteem withered down for the','regard withered down for the','appreciation withered down for the','gratitude withered down for the','thanks withered down for the','praise withered down for the','acclaim withered down for the','ovation withered down for the','cheering withered down for the','clapping withered down for the','laughter withered down for the','smiles withered down for the','grins withered down for the','interest crumbled down for the','buzz crumbled down for the','hype crumbled down for the','enthusiasm crumbled down for the','demand crumbled down for the','excitement crumbled down for the','applause crumbled down for the','cheers crumbled down for the','crowds crumbled down for the','attendance crumbled down for the','turnout crumbled down for the','sales crumbled down for the','support crumbled down for the','energy crumbled down for the','momentum crumbled down for the','attention crumbled down for the','publicity crumbled down for the','coverage crumbled down for the','curiosity crumbled down for the','anticipation crumbled down for the','appetite crumbled down for the','fervour crumbled down for the','zeal crumbled down for the','passion crumbled down for the','ardour crumbled down for the','eagerness crumbled down for the','hunger crumbled down for the','craving crumbled down for the','longing crumbled down for the','desire crumbled down for the','hope crumbled down for the','morale crumbled down for the','spirit crumbled down for the','vigour crumbled down for the','vitality crumbled down for the','liveliness crumbled down for the','fanfare crumbled down for the','fuss crumbled down for the','noise crumbled down for the','thrill crumbled down for the','delight crumbled down for the','joy crumbled down for the','pleasure crumbled down for the','satisfaction crumbled down for the','contentment crumbled down for the','happiness crumbled down for the','elation crumbled down for the','euphoria crumbled down for the','bliss crumbled down for the','glee crumbled down for the','merriment crumbled down for the','cheer crumbled down for the','goodwill crumbled down for the','warmth crumbled down for the','affection crumbled down for the','fondness crumbled down for the','liking crumbled down for the','love crumbled down for the','admiration crumbled down for the','respect crumbled down for the','esteem crumbled down for the','regard crumbled down for the','appreciation crumbled down for the','gratitude crumbled down for the','thanks crumbled down for the','praise crumbled down for the','acclaim crumbled down for the','ovation crumbled down for the','cheering crumbled down for the','clapping crumbled down for the','laughter crumbled down for the','smiles crumbled down for the','grins crumbled down for the','interest dissolved away for the','buzz dissolved away for the','hype dissolved away for the','enthusiasm dissolved away for the','demand dissolved away for the','excitement dissolved away for the','applause dissolved away for the','cheers dissolved away for the','crowds dissolved away for the','attendance dissolved away for the','turnout dissolved away for the','sales dissolved away for the','support dissolved away for the','energy dissolved away for the','momentum dissolved away for the','attention dissolved away for the','publicity dissolved away for the','coverage dissolved away for the','curiosity dissolved away for the','anticipation dissolved away for the','appetite dissolved away for the','fervour dissolved away for the','zeal dissolved away for the','passion dissolved away for the','ardour dissolved away for the','eagerness dissolved away for the','hunger dissolved away for the','craving dissolved away for the','longing dissolved away for the','desire dissolved away for the','hope dissolved away for the','morale dissolved away for the','spirit dissolved away for the','vigour dissolved away for the','vitality dissolved away for the','liveliness dissolved away for the','fanfare dissolved away for the','fuss dissolved away for the','noise dissolved away for the','thrill dissolved away for the','delight dissolved away for the','joy dissolved away for the','pleasure dissolved away for the','satisfaction dissolved away for the','contentment dissolved away for the','happiness dissolved away for the','elation dissolved away for the','euphoria dissolved away for the','bliss dissolved away for the','glee dissolved away for the','merriment dissolved away for the','cheer dissolved away for the','goodwill dissolved away for the','warmth dissolved away for the','affection dissolved away for the','fondness dissolved away for the','liking dissolved away for the','love dissolved away for the','admiration dissolved away for the','respect dissolved away for the','esteem dissolved away for the','regard dissolved away for the','appreciation dissolved away for the','gratitude dissolved away for the','thanks dissolved away for the','praise dissolved away for the','acclaim dissolved away for the','ovation dissolved away for the','cheering dissolved away for the','clapping dissolved away for the','laughter dissolved away for the','smiles dissolved away for the','grins dissolved away for the','interest evaporated away for the','buzz evaporated away for the','hype evaporated away for the','enthusiasm evaporated away for the','demand evaporated away for the','excitement evaporated away for the','applause evaporated away for the','cheers evaporated away for the','crowds evaporated away for the','attendance evaporated away for the','turnout evaporated away for the','sales evaporated away for the','support evaporated away for the','energy evaporated away for the','momentum evaporated away for the','attention evaporated away for the','publicity evaporated away for the','coverage evaporated away for the','curiosity evaporated away for the','anticipation evaporated away for the','appetite evaporated away for the','fervour evaporated away for the','zeal evaporated away for the','passion evaporated away for the','ardour evaporated away for the','eagerness evaporated away for the','hunger evaporated away for the','craving evaporated away for the','longing evaporated away for the','desire evaporated away for the','hope evaporated away for the','morale evaporated away for the','spirit evaporated away for the','vigour evaporated away for the','vitality evaporated away for the','liveliness evaporated away for the','fanfare evaporated away for the','fuss evaporated away for the','noise evaporated away for the','thrill evaporated away for the','delight evaporated away for the','joy evaporated away for the','pleasure evaporated away for the','satisfaction evaporated away for the','contentment evaporated away for the','happiness evaporated away for the','elation evaporated away for the','euphoria evaporated away for the','bliss evaporated away for the','glee evaporated away for the','merriment evaporated away for the','cheer evaporated away for the','goodwill evaporated away for the','warmth evaporated away for the','affection evaporated away for the','fondness evaporated away for the','liking evaporated away for the','love evaporated away for the','admiration evaporated away for the','respect evaporated away for the','esteem evaporated away for the','regard evaporated away for the','appreciation evaporated away for the','gratitude evaporated away for the','thanks evaporated away for the','praise evaporated away for the','acclaim evaporated away for the','ovation evaporated away for the','cheering evaporated away for the','clapping evaporated away for the','laughter evaporated away for the','smiles evaporated away for the','grins evaporated away for the','interest vanished away for the','buzz vanished away for the','hype vanished away for the','enthusiasm vanished away for the','demand vanished away for the','excitement vanished away for the','applause vanished away for the','cheers vanished away for the','crowds vanished away for the','attendance vanished away for the','turnout vanished away for the','sales vanished away for the','support vanished away for the','energy vanished away for the','momentum vanished away for the','attention vanished away for the','publicity vanished away for the','coverage vanished away for the','curiosity vanished away for the','anticipation vanished away for the','appetite vanished away for the','fervour vanished away for the','zeal vanished away for the','passion vanished away for the','ardour vanished away for the','eagerness vanished away for the','hunger vanished away for the','craving vanished away for the','longing vanished away for the','desire vanished away for the','hope vanished away for the','morale vanished away for the','spirit vanished away for the','vigour vanished away for the','vitality vanished away for the','liveliness vanished away for the','fanfare vanished away for the','fuss vanished away for the','noise vanished away for the','thrill vanished away for the','delight vanished away for the','joy vanished away for the','pleasure vanished away for the','satisfaction vanished away for the','contentment vanished away for the','happiness vanished away for the','elation vanished away for the','euphoria vanished away for the','bliss vanished away for the','glee vanished away for the','merriment vanished away for the','cheer vanished away for the','goodwill vanished away for the','warmth vanished away for the','affection vanished away for the','fondness vanished away for the','liking vanished away for the','love vanished away for the','admiration vanished away for the','respect vanished away for the','esteem vanished away for the','regard vanished away for the','appreciation vanished away for the','gratitude vanished away for the','thanks vanished away for the','praise vanished away for the','acclaim vanished away for the','ovation vanished away for the','cheering vanished away for the','clapping vanished away for the','laughter vanished away for the','smiles vanished away for the','grins vanished away for the','interest disappeared away for the','buzz disappeared away for the','hype disappeared away for the','enthusiasm disappeared away for the','demand disappeared away for the','excitement disappeared away for the','applause disappeared away for the','cheers disappeared away for the','crowds disappeared away for the','attendance disappeared away for the','turnout disappeared away for the','sales disappeared away for the','support disappeared away for the','energy disappeared away for the','momentum disappeared away for the','attention disappeared away for the','publicity disappeared away for the','coverage disappeared away for the','curiosity disappeared away for the','anticipation disappeared away for the','appetite disappeared away for the','fervour disappeared away for the','zeal disappeared away for the','passion disappeared away for the','ardour disappeared away for the','eagerness disappeared away for the','hunger disappeared away for the','craving disappeared away for the','longing disappeared away for the','desire disappeared away for the','hope disappeared away for the','morale disappeared away for the','spirit disappeared away for the','vigour disappeared away for the','vitality disappeared away for the','liveliness disappeared away for the','fanfare disappeared away for the','fuss disappeared away for the','noise disappeared away for the','thrill disappeared away for the','delight disappeared away for the','joy disappeared away for the','pleasure disappeared away for the','satisfaction disappeared away for the','contentment disappeared away for the','happiness disappeared away for the','elation disappeared away for the','euphoria disappeared away for the','bliss disappeared away for the','glee disappeared away for the','merriment disappeared away for the','cheer disappeared away for the','goodwill disappeared away for the','warmth disappeared away for the','affection disappeared away for the','fondness disappeared away for the','liking disappeared away for the','love disappeared away for the','admiration disappeared away for the','respect disappeared away for the','esteem disappeared away for the','regard disappeared away for the','appreciation disappeared away for the','gratitude disappeared away for the','thanks disappeared away for the','praise disappeared away for the','acclaim disappeared away for the','ovation disappeared away for the','cheering disappeared away for the','clapping disappeared away for the','laughter disappeared away for the','smiles disappeared away for the','grins disappeared away for the','interest ebbed away for the','buzz ebbed away for the','hype ebbed away for the','enthusiasm ebbed away for the','demand ebbed away for the','excitement ebbed away for the','applause ebbed away for the','cheers ebbed away for the','crowds ebbed away for the','attendance ebbed away for the','turnout ebbed away for the','sales ebbed away for the','support ebbed away for the','energy ebbed away for the','momentum ebbed away for the','attention ebbed away for the','publicity ebbed away for the','coverage ebbed away for the','curiosity ebbed away for the','anticipation ebbed away for the','appetite ebbed away for the','fervour ebbed away for the','zeal ebbed away for the','passion ebbed away for the','ardour ebbed away for the','eagerness ebbed away for the','hunger ebbed away for the','craving ebbed away for the','longing ebbed away for the','desire ebbed away for the','hope ebbed away for the','morale ebbed away for the','spirit ebbed away for the','vigour ebbed away for the','vitality ebbed away for the','liveliness ebbed away for the','fanfare ebbed away for the','fuss ebbed away for the','noise ebbed away for the','thrill ebbed away for the','delight ebbed away for the','joy ebbed away for the','pleasure ebbed away for the','satisfaction ebbed away for the','contentment ebbed away for the','happiness ebbed away for the','elation ebbed away for the','euphoria ebbed away for the','bliss ebbed away for the','glee ebbed away for the','merriment ebbed away for the','cheer ebbed away for the','goodwill ebbed away for the','warmth ebbed away for the','affection ebbed away for the','fondness ebbed away for the','liking ebbed away for the','love ebbed away for the','admiration ebbed away for the','respect ebbed away for the','esteem ebbed away for the','regard ebbed away for the','appreciation ebbed away for the','gratitude ebbed away for the','thanks ebbed away for the','praise ebbed away for the','acclaim ebbed away for the','ovation ebbed away for the','cheering ebbed away for the','clapping ebbed away for the','laughter ebbed away for the','smiles ebbed away for the','grins ebbed away for the','interest waned away for the','buzz waned away for the','hype waned away for the','enthusiasm waned away for the','demand waned away for the','excitement waned away for the','applause waned away for the','cheers waned away for the','crowds waned away for the','attendance waned away for the','turnout waned away for the','sales waned away for the','support waned away for the','energy waned away for the','momentum waned away for the','attention waned away for the','publicity waned away for the','coverage waned away for the','curiosity waned away for the','anticipation waned away for the','appetite waned away for the','fervour waned away for the','zeal waned away for the','passion waned away for the','ardour waned away for the','eagerness waned away for the','hunger waned away for the','craving waned away for the','longing waned away for the','desire waned away for the','hope waned away for the','morale waned away for the','spirit waned away for the','vigour waned away for the','vitality waned away for the','liveliness waned away for the','fanfare waned away for the','fuss waned away for the','noise waned away for the','thrill waned away for the','delight waned away for the','joy waned away for the','pleasure waned away for the','satisfaction waned away for the','contentment waned away for the','happiness waned away for the','elation waned away for the','euphoria waned away for the','bliss waned away for the','glee waned away for the','merriment waned away for the','cheer waned away for the','goodwill waned away for the','warmth waned away for the','affection waned away for the','fondness waned away for the','liking waned away for the','love waned away for the','admiration waned away for the','respect waned away for the','esteem waned away for the','regard waned away for the','appreciation waned away for the','gratitude waned away for the','thanks waned away for the','praise waned away for the','acclaim waned away for the','ovation waned away for the','cheering waned away for the','clapping waned away for the','laughter waned away for the','smiles waned away for the','grins waned away for the','interest cooled away for the','buzz cooled away for the','hype cooled away for the','enthusiasm cooled away for the','demand cooled away for the','excitement cooled away for the','applause cooled away for the','cheers cooled away for the','crowds cooled away for the','attendance cooled away for the','turnout cooled away for the','sales cooled away for the','support cooled away for the','energy cooled away for the','momentum cooled away for the','attention cooled away for the','publicity cooled away for the','coverage cooled away for the','curiosity cooled away for the','anticipation cooled away for the','appetite cooled away for the','fervour cooled away for the','zeal cooled away for the','passion cooled away for the','ardour cooled away for the','eagerness cooled away for the','hunger cooled away for the','craving cooled away for the','longing cooled away for the','desire cooled away for the','hope cooled away for the','morale cooled away for the','spirit cooled away for the','vigour cooled away for the','vitality cooled away for the','liveliness cooled away for the','fanfare cooled away for the','fuss cooled away for the','noise cooled away for the','thrill cooled away for the','delight cooled away for the','joy cooled away for the','pleasure cooled away for the','satisfaction cooled away for the','contentment cooled away for the','happiness cooled away for the','elation cooled away for the','euphoria cooled away for the','bliss cooled away for the','glee cooled away for the','merriment cooled away for the','cheer cooled away for the','goodwill cooled away for the','warmth cooled away for the','affection cooled away for the','fondness cooled away for the','liking cooled away for the','love cooled away for the','admiration cooled away for the','respect cooled away for the','esteem cooled away for the','regard cooled away for the','appreciation cooled away for the','gratitude cooled away for the','thanks cooled away for the','praise cooled away for the','acclaim cooled away for the','ovation cooled away for the','cheering cooled away for the','clapping cooled away for the','laughter cooled away for the','smiles cooled away for the','grins cooled away for the','interest calmed away for the','buzz calmed away for the','hype calmed away for the','enthusiasm calmed away for the','demand calmed away for the','excitement calmed away for the','applause calmed away for the','cheers calmed away for the','crowds calmed away for the','attendance calmed away for the','turnout calmed away for the','sales calmed away for the','support calmed away for the','energy calmed away for the','momentum calmed away for the','attention calmed away for the','publicity calmed away for the','coverage calmed away for the','curiosity calmed away for the','anticipation calmed away for the','appetite calmed away for the','fervour calmed away for the','zeal calmed away for the','passion calmed away for the','ardour calmed away for the','eagerness calmed away for the','hunger calmed away for the','craving calmed away for the','longing calmed away for the','desire calmed away for the','hope calmed away for the','morale calmed away for the','spirit calmed away for the','vigour calmed away for the','vitality calmed away for the','liveliness calmed away for the','fanfare calmed away for the','fuss calmed away for the','noise calmed away for the','thrill calmed away for the','delight calmed away for the','joy calmed away for the','pleasure calmed away for the','satisfaction calmed away for the','contentment calmed away for the','happiness calmed away for the','elation calmed away for the','euphoria calmed away for the','bliss calmed away for the','glee calmed away for the','merriment calmed away for the','cheer calmed away for the','goodwill calmed away for the','warmth calmed away for the','affection calmed away for the','fondness calmed away for the','liking calmed away for the','love calmed away for the','admiration calmed away for the','respect calmed away for the','esteem calmed away for the','regard calmed away for the','appreciation calmed away for the','gratitude calmed away for the','thanks calmed away for the','praise calmed away for the','acclaim calmed away for the','ovation calmed away for the','cheering calmed away for the','clapping calmed away for the','laughter calmed away for the','smiles calmed away for the','grins calmed away for the','interest settled away for the','buzz settled away for the','hype settled away for the','enthusiasm settled away for the','demand settled away for the','excitement settled away for the','applause settled away for the','cheers settled away for the','crowds settled away for the','attendance settled away for the','turnout settled away for the','sales settled away for the','support settled away for the','energy settled away for the','momentum settled away for the','attention settled away for the','publicity settled away for the','coverage settled away for the','curiosity settled away for the','anticipation settled away for the','appetite settled away for the','fervour settled away for the','zeal settled away for the','passion settled away for the','ardour settled away for the','eagerness settled away for the','hunger settled away for the','craving settled away for the','longing settled away for the','desire settled away for the','hope settled away for the','morale settled away for the','spirit settled away for the','vigour settled away for the','vitality settled away for the','liveliness settled away for the','fanfare settled away for the','fuss settled away for the','noise settled away for the','thrill settled away for the','delight settled away for the','joy settled away for the','pleasure settled away for the','satisfaction settled away for the','contentment settled away for the','happiness settled away for the','elation settled away for the','euphoria settled away for the','bliss settled away for the','glee settled away for the','merriment settled away for the','cheer settled away for the','goodwill settled away for the','warmth settled away for the','affection settled away for the','fondness settled away for the','liking settled away for the','love settled away for the','admiration settled away for the','respect settled away for the','esteem settled away for the','regard settled away for the','appreciation settled away for the','gratitude settled away for the','thanks settled away for the','praise settled away for the','acclaim settled away for the','ovation settled away for the','cheering settled away for the','clapping settled away for the','laughter settled away for the','smiles settled away for the','grins settled away for the','interest eased away for the','buzz eased away for the','hype eased away for the','enthusiasm eased away for the','demand eased away for the','excitement eased away for the','applause eased away for the','cheers eased away for the','crowds eased away for the','attendance eased away for the','turnout eased away for the','sales eased away for the','support eased away for the','energy eased away for the','momentum eased away for the','attention eased away for the','publicity eased away for the','coverage eased away for the','curiosity eased away for the','anticipation eased away for the','appetite eased away for the','fervour eased away for the','zeal eased away for the','passion eased away for the','ardour eased away for the','eagerness eased away for the','hunger eased away for the','craving eased away for the','longing eased away for the','desire eased away for the','hope eased away for the','morale eased away for the','spirit eased away for the','vigour eased away for the','vitality eased away for the','liveliness eased away for the','fanfare eased away for the','fuss eased away for the','noise eased away for the','thrill eased away for the','delight eased away for the','joy eased away for the','pleasure eased away for the','satisfaction eased away for the','contentment eased away for the','happiness eased away for the','elation eased away for the','euphoria eased away for the','bliss eased away for the','glee eased away for the','merriment eased away for the','cheer eased away for the','goodwill eased away for the','warmth eased away for the','affection eased away for the','fondness eased away for the','liking eased away for the','love eased away for the','admiration eased away for the','respect eased away for the','esteem eased away for the','regard eased away for the','appreciation eased away for the','gratitude eased away for the','thanks eased away for the','praise eased away for the','acclaim eased away for the','ovation eased away for the','cheering eased away for the','clapping eased away for the','laughter eased away for the','smiles eased away for the','grins eased away for the','interest softened away for the','buzz softened away for the','hype softened away for the','enthusiasm softened away for the','demand softened away for the','excitement softened away for the','applause softened away for the','cheers softened away for the','crowds softened away for the','attendance softened away for the','turnout softened away for the','sales softened away for the','support softened away for the','energy softened away for the','momentum softened away for the','attention softened away for the','publicity softened away for the','coverage softened away for the','curiosity softened away for the','anticipation softened away for the','appetite softened away for the','fervour softened away for the','zeal softened away for the','passion softened away for the','ardour softened away for the','eagerness softened away for the','hunger softened away for the','craving softened away for the','longing softened away for the','desire softened away for the','hope softened away for the','morale softened away for the','spirit softened away for the','vigour softened away for the','vitality softened away for the','liveliness softened away for the','fanfare softened away for the','fuss softened away for the','noise softened away for the','thrill softened away for the','delight softened away for the','joy softened away for the','pleasure softened away for the','satisfaction softened away for the','contentment softened away for the','happiness softened away for the','elation softened away for the','euphoria softened away for the','bliss softened away for the','glee softened away for the','merriment softened away for the','cheer softened away for the','goodwill softened away for the','warmth softened away for the','affection softened away for the','fondness softened away for the','liking softened away for the','love softened away for the','admiration softened away for the','respect softened away for the','esteem softened away for the','regard softened away for the','appreciation softened away for the','gratitude softened away for the','thanks softened away for the','praise softened away for the','acclaim softened away for the','ovation softened away for the','cheering softened away for the','clapping softened away for the','laughter softened away for the','smiles softened away for the','grins softened away for the','interest lessened away for the','buzz lessened away for the','hype lessened away for the','enthusiasm lessened away for the','demand lessened away for the','excitement lessened away for the','applause lessened away for the','cheers lessened away for the','crowds lessened away for the','attendance lessened away for the','turnout lessened away for the','sales lessened away for the','support lessened away for the','energy lessened away for the','momentum lessened away for the','attention lessened away for the','publicity lessened away for the','coverage lessened away for the','curiosity lessened away for the','anticipation lessened away for the','appetite lessened away for the','fervour lessened away for the','zeal lessened away for the','passion lessened away for the','ardour lessened away for the','eagerness lessened away for the','hunger lessened away for the','craving lessened away for the','longing lessened away for the','desire lessened away for the','hope lessened away for the','morale lessened away for the','spirit lessened away for the','vigour lessened away for the','vitality lessened away for the','liveliness lessened away for the','fanfare lessened away for the','fuss lessened away for the','noise lessened away for the','thrill lessened away for the','delight lessened away for the','joy lessened away for the','pleasure lessened away for the','satisfaction lessened away for the','contentment lessened away for the','happiness lessened away for the','elation lessened away for the','euphoria lessened away for the','bliss lessened away for the','glee lessened away for the','merriment lessened away for the','cheer lessened away for the','goodwill lessened away for the','warmth lessened away for the','affection lessened away for the','fondness lessened away for the','liking lessened away for the','love lessened away for the','admiration lessened away for the','respect lessened away for the','esteem lessened away for the','regard lessened away for the','appreciation lessened away for the','gratitude lessened away for the','thanks lessened away for the','praise lessened away for the','acclaim lessened away for the','ovation lessened away for the','cheering lessened away for the','clapping lessened away for the','laughter lessened away for the','smiles lessened away for the','grins lessened away for the','interest reduced away for the','buzz reduced away for the','hype reduced away for the','enthusiasm reduced away for the','demand reduced away for the','excitement reduced away for the','applause reduced away for the','cheers reduced away for the','crowds reduced away for the','attendance reduced away for the','turnout reduced away for the','sales reduced away for the','support reduced away for the','energy reduced away for the','momentum reduced away for the','attention reduced away for the','publicity reduced away for the','coverage reduced away for the','curiosity reduced away for the','anticipation reduced away for the','appetite reduced away for the','fervour reduced away for the','zeal reduced away for the','passion reduced away for the','ardour reduced away for the','eagerness reduced away for the','hunger reduced away for the','craving reduced away for the','longing reduced away for the','desire reduced away for the','hope reduced away for the','morale reduced away for the','spirit reduced away for the','vigour reduced away for the','vitality reduced away for the','liveliness reduced away for the','fanfare reduced away for the','fuss reduced away for the','noise reduced away for the','thrill reduced away for the','delight reduced away for the','joy reduced away for the','pleasure reduced away for the','satisfaction reduced away for the','contentment reduced away for the','happiness reduced away for the','elation reduced away for the','euphoria reduced away for the','bliss reduced away for the','glee reduced away for the','merriment reduced away for the','cheer reduced away for the','goodwill reduced away for the','warmth reduced away for the','affection reduced away for the','fondness reduced away for the','liking reduced away for the','love reduced away for the','admiration reduced away for the','respect reduced away for the','esteem reduced away for the','regard reduced away for the','appreciation reduced away for the','gratitude reduced away for the','thanks reduced away for the','praise reduced away for the','acclaim reduced away for the','ovation reduced away for the','cheering reduced away for the','clapping reduced away for the','laughter reduced away for the','smiles reduced away for the','grins reduced away for the','interest weakened away for the','buzz weakened away for the','hype weakened away for the','enthusiasm weakened away for the','demand weakened away for the','excitement weakened away for the','applause weakened away for the','cheers weakened away for the','crowds weakened away for the','attendance weakened away for the','turnout weakened away for the','sales weakened away for the','support weakened away for the','energy weakened away for the','momentum weakened away for the','attention weakened away for the','publicity weakened away for the','coverage weakened away for the','curiosity weakened away for the','anticipation weakened away for the','appetite weakened away for the','fervour weakened away for the','zeal weakened away for the','passion weakened away for the','ardour weakened away for the','eagerness weakened away for the','hunger weakened away for the','craving weakened away for the','longing weakened away for the','desire weakened away for the','hope weakened away for the','morale weakened away for the','spirit weakened away for the','vigour weakened away for the','vitality weakened away for the','liveliness weakened away for the','fanfare weakened away for the','fuss weakened away for the','noise weakened away for the','thrill weakened away for the','delight weakened away for the','joy weakened away for the','pleasure weakened away for the','satisfaction weakened away for the','contentment weakened away for the','happiness weakened away for the','elation weakened away for the','euphoria weakened away for the','bliss weakened away for the','glee weakened away for the','merriment weakened away for the','cheer weakened away for the','goodwill weakened away for the','warmth weakened away for the','affection weakened away for the','fondness weakened away for the','liking weakened away for the','love weakened away for the','admiration weakened away for the','respect weakened away for the','esteem weakened away for the','regard weakened away for the','appreciation weakened away for the','gratitude weakened away for the','thanks weakened away for the','praise weakened away for the','acclaim weakened away for the','ovation weakened away for the','cheering weakened away for the','clapping weakened away for the','laughter weakened away for the','smiles weakened away for the','grins weakened away for the','interest diminished away for the','buzz diminished away for the','hype diminished away for the','enthusiasm diminished away for the','demand diminished away for the','excitement diminished away for the','applause diminished away for the','cheers diminished away for the','crowds diminished away for the','attendance diminished away for the','turnout diminished away for the','sales diminished away for the','support diminished away for the','energy diminished away for the','momentum diminished away for the','attention diminished away for the','publicity diminished away for the','coverage diminished away for the','curiosity diminished away for the','anticipation diminished away for the','appetite diminished away for the','fervour diminished away for the','zeal diminished away for the','passion diminished away for the','ardour diminished away for the','eagerness diminished away for the','hunger diminished away for the','craving diminished away for the','longing diminished away for the','desire diminished away for the','hope diminished away for the','morale diminished away for the','spirit diminished away for the','vigour diminished away for the','vitality diminished away for the','liveliness diminished away for the','fanfare diminished away for the','fuss diminished away for the','noise diminished away for the','thrill diminished away for the','delight diminished away for the','joy diminished away for the','pleasure diminished away for the','satisfaction diminished away for the','contentment diminished away for the','happiness diminished away for the','elation diminished away for the','euphoria diminished away for the','bliss diminished away for the','glee diminished away for the','merriment diminished away for the','cheer diminished away for the','goodwill diminished away for the','warmth diminished away for the','affection diminished away for the','fondness diminished away for the','liking diminished away for the','love diminished away for the','admiration diminished away for the','respect diminished away for the','esteem diminished away for the','regard diminished away for the','appreciation diminished away for the','gratitude diminished away for the','thanks diminished away for the','praise diminished away for the','acclaim diminished away for the','ovation diminished away for the','cheering diminished away for the','clapping diminished away for the','laughter diminished away for the','smiles diminished away for the','grins diminished away for the','interest declined away for the','buzz declined away for the','hype declined away for the','enthusiasm declined away for the','demand declined away for the','excitement declined away for the','applause declined away for the','cheers declined away for the','crowds declined away for the','attendance declined away for the','turnout declined away for the','sales declined away for the','support declined away for the','energy declined away for the','momentum declined away for the','attention declined away for the','publicity declined away for the','coverage declined away for the','curiosity declined away for the','anticipation declined away for the','appetite declined away for the','fervour declined away for the','zeal declined away for the','passion declined away for the','ardour declined away for the','eagerness declined away for the','hunger declined away for the','craving declined away for the','longing declined away for the','desire declined away for the','hope declined away for the','morale declined away for the','spirit declined away for the','vigour declined away for the','vitality declined away for the','liveliness declined away for the','fanfare declined away for the','fuss declined away for the','noise declined away for the','thrill declined away for the','delight declined away for the','joy declined away for the','pleasure declined away for the','satisfaction declined away for the','contentment declined away for the','happiness declined away for the','elation declined away for the','euphoria declined away for the','bliss declined away for the','glee declined away for the','merriment declined away for the','cheer declined away for the','goodwill declined away for the','warmth declined away for the','affection declined away for the','fondness declined away for the','liking declined away for the','love declined away for the','admiration declined away for the','respect declined away for the','esteem declined away for the','regard declined away for the','appreciation declined away for the','gratitude declined away for the','thanks declined away for the','praise declined away for the','acclaim declined away for the','ovation declined away for the','cheering declined away for the','clapping declined away for the','laughter declined away for the','smiles declined away for the','grins declined away for the','interest subsided away for the','buzz subsided away for the','hype subsided away for the','enthusiasm subsided away for the','demand subsided away for the','excitement subsided away for the','applause subsided away for the','cheers subsided away for the','crowds subsided away for the','attendance subsided away for the','turnout subsided away for the','sales subsided away for the','support subsided away for the','energy subsided away for the','momentum subsided away for the','attention subsided away for the','publicity subsided away for the','coverage subsided away for the','curiosity subsided away for the','anticipation subsided away for the','appetite subsided away for the','fervour subsided away for the','zeal subsided away for the','passion subsided away for the','ardour subsided away for the','eagerness subsided away for the','hunger subsided away for the','craving subsided away for the','longing subsided away for the','desire subsided away for the','hope subsided away for the','morale subsided away for the','spirit subsided away for the','vigour subsided away for the','vitality subsided away for the','liveliness subsided away for the','fanfare subsided away for the','fuss subsided away for the','noise subsided away for the','thrill subsided away for the','delight subsided away for the','joy subsided away for the','pleasure subsided away for the','satisfaction subsided away for the','contentment subsided away for the','happiness subsided away for the','elation subsided away for the','euphoria subsided away for the','bliss subsided away for the','glee subsided away for the','merriment subsided away for the','cheer subsided away for the','goodwill subsided away for the','warmth subsided away for the','affection subsided away for the','fondness subsided away for the','liking subsided away for the','love subsided away for the','admiration subsided away for the','respect subsided away for the','esteem subsided away for the','regard subsided away for the','appreciation subsided away for the','gratitude subsided away for the','thanks subsided away for the','praise subsided away for the','acclaim subsided away for the','ovation subsided away for the','cheering subsided away for the','clapping subsided away for the','laughter subsided away for the','smiles subsided away for the','grins subsided away for the','benches were empty at the','the stands were empty at the','the terraces were empty at the','the balcony was empty at the','the gallery was empty at the','the auditorium was empty at the','the arena was empty at the','the stadium was empty at the','the theatre was empty at the','the cinema was empty at the','the venue was empty at the','only a dozen came to the','just a dozen came to the','a dozen came to the','twelve came to the','only twelve came to the','scarcely anyone arrived for the','barely a person attended the','not many came to the','not many attended the','few people showed for the','small numbers came to the','small numbers attended the','low numbers came to the','low numbers attended the','interest wilted for the','buzz wilted for the','hype wilted for the','enthusiasm wilted for the','demand wilted for the','excitement wilted for the','applause wilted for the','cheers wilted for the','crowds wilted for the','attendance wilted for the','turnout wilted for the','sales wilted for the','support wilted for the','energy wilted for the','momentum wilted for the','attention wilted for the','publicity wilted for the','coverage wilted for the','curiosity wilted for the','anticipation wilted for the','appetite wilted for the','fervour wilted for the','zeal wilted for the','passion wilted for the','ardour wilted for the','eagerness wilted for the','hunger wilted for the','craving wilted for the','longing wilted for the','desire wilted for the','hope wilted for the','morale wilted for the','spirit wilted for the','vigour wilted for the','vitality wilted for the','liveliness wilted for the','fanfare wilted for the','fuss wilted for the','noise wilted for the','interest drooped away for the','buzz drooped away for the','hype drooped away for the','enthusiasm drooped away for the','demand drooped away for the','excitement drooped away for the','applause drooped away for the','cheers drooped away for the','crowds drooped away for the','attendance drooped away for the','turnout drooped away for the','sales drooped away for the','support drooped away for the','energy drooped away for the','momentum drooped away for the','attention drooped away for the','publicity drooped away for the','coverage drooped away for the','curiosity drooped away for the','anticipation drooped away for the','appetite drooped away for the','fervour drooped away for the','zeal drooped away for the','passion drooped away for the','ardour drooped away for the','eagerness drooped away for the','hunger drooped away for the','craving drooped away for the','longing drooped away for the','desire drooped away for the','hope drooped away for the','morale drooped away for the','spirit drooped away for the','vigour drooped away for the','vitality drooped away for the','liveliness drooped away for the','fanfare drooped away for the','fuss drooped away for the','noise drooped away for the','interest sagged away for the','buzz sagged away for the','hype sagged away for the','enthusiasm sagged away for the','demand sagged away for the','excitement sagged away for the','applause sagged away for the','cheers sagged away for the','crowds sagged away for the','attendance sagged away for the','turnout sagged away for the','sales sagged away for the','support sagged away for the','energy sagged away for the','momentum sagged away for the','attention sagged away for the','publicity sagged away for the','coverage sagged away for the','curiosity sagged away for the','anticipation sagged away for the','appetite sagged away for the','fervour sagged away for the','zeal sagged away for the','passion sagged away for the','ardour sagged away for the','eagerness sagged away for the','hunger sagged away for the','craving sagged away for the','longing sagged away for the','desire sagged away for the','hope sagged away for the','morale sagged away for the','spirit sagged away for the','vigour sagged away for the','vitality sagged away for the','liveliness sagged away for the','fanfare sagged away for the','fuss sagged away for the','noise sagged away for the','interest slumped away for the','buzz slumped away for the','hype slumped away for the','enthusiasm slumped away for the','demand slumped away for the','excitement slumped away for the','applause slumped away for the','cheers slumped away for the','crowds slumped away for the','attendance slumped away for the','turnout slumped away for the','sales slumped away for the','support slumped away for the','energy slumped away for the','momentum slumped away for the','attention slumped away for the','publicity slumped away for the','coverage slumped away for the','curiosity slumped away for the','anticipation slumped away for the','appetite slumped away for the','fervour slumped away for the','zeal slumped away for the','passion slumped away for the','ardour slumped away for the','eagerness slumped away for the','hunger slumped away for the','craving slumped away for the','longing slumped away for the','desire slumped away for the','hope slumped away for the','morale slumped away for the','spirit slumped away for the','vigour slumped away for the','vitality slumped away for the','liveliness slumped away for the','fanfare slumped away for the','fuss slumped away for the','noise slumped away for the','interest sank away for the','buzz sank away for the','hype sank away for the','enthusiasm sank away for the','demand sank away for the','excitement sank away for the','applause sank away for the','cheers sank away for the','crowds sank away for the','attendance sank away for the','turnout sank away for the','sales sank away for the','support sank away for the','energy sank away for the','momentum sank away for the','attention sank away for the','publicity sank away for the','coverage sank away for the','curiosity sank away for the','anticipation sank away for the','appetite sank away for the','fervour sank away for the','zeal sank away for the','passion sank away for the','ardour sank away for the','eagerness sank away for the','hunger sank away for the','craving sank away for the','longing sank away for the','desire sank away for the','hope sank away for the','morale sank away for the','spirit sank away for the','vigour sank away for the','vitality sank away for the','liveliness sank away for the','fanfare sank away for the','fuss sank away for the','noise sank away for the','interest slid away for the','buzz slid away for the','hype slid away for the','enthusiasm slid away for the','demand slid away for the','excitement slid away for the','applause slid away for the','cheers slid away for the','crowds slid away for the','attendance slid away for the','turnout slid away for the','sales slid away for the','support slid away for the','energy slid away for the','momentum slid away for the','attention slid away for the','publicity slid away for the','coverage slid away for the','curiosity slid away for the','anticipation slid away for the','appetite slid away for the','fervour slid away for the','zeal slid away for the','passion slid away for the','ardour slid away for the','eagerness slid away for the','hunger slid away for the','craving slid away for the','longing slid away for the','desire slid away for the','hope slid away for the','morale slid away for the','spirit slid away for the','vigour slid away for the','vitality slid away for the','liveliness slid away for the','fanfare slid away for the','fuss slid away for the','noise slid away for the','interest slipped down for the','buzz slipped down for the','hype slipped down for the','enthusiasm slipped down for the','demand slipped down for the','excitement slipped down for the','applause slipped down for the','cheers slipped down for the','crowds slipped down for the','attendance slipped down for the','turnout slipped down for the','sales slipped down for the','support slipped down for the','energy slipped down for the','momentum slipped down for the','attention slipped down for the','publicity slipped down for the','coverage slipped down for the','curiosity slipped down for the','anticipation slipped down for the','appetite slipped down for the','fervour slipped down for the','zeal slipped down for the','passion slipped down for the','ardour slipped down for the','eagerness slipped down for the','hunger slipped down for the','craving slipped down for the','longing slipped down for the','desire slipped down for the','hope slipped down for the','morale slipped down for the','spirit slipped down for the','vigour slipped down for the','vitality slipped down for the','liveliness slipped down for the','fanfare slipped down for the','fuss slipped down for the','noise slipped down for the','interest slid down for the','buzz slid down for the','hype slid down for the','enthusiasm slid down for the','demand slid down for the','excitement slid down for the','applause slid down for the','cheers slid down for the','crowds slid down for the','attendance slid down for the','turnout slid down for the','sales slid down for the','support slid down for the','energy slid down for the','momentum slid down for the','attention slid down for the','publicity slid down for the','coverage slid down for the','curiosity slid down for the','anticipation slid down for the','appetite slid down for the','fervour slid down for the','zeal slid down for the','passion slid down for the','ardour slid down for the','eagerness slid down for the','hunger slid down for the','craving slid down for the','longing slid down for the','desire slid down for the','hope slid down for the','morale slid down for the','spirit slid down for the','vigour slid down for the','vitality slid down for the','liveliness slid down for the','fanfare slid down for the','fuss slid down for the','noise slid down for the','interest sank down for the','buzz sank down for the','hype sank down for the','enthusiasm sank down for the','demand sank down for the','excitement sank down for the','applause sank down for the','cheers sank down for the','crowds sank down for the','attendance sank down for the','turnout sank down for the','sales sank down for the','support sank down for the','energy sank down for the','momentum sank down for the','attention sank down for the','publicity sank down for the','coverage sank down for the','curiosity sank down for the','anticipation sank down for the','appetite sank down for the','fervour sank down for the','zeal sank down for the','passion sank down for the','ardour sank down for the','eagerness sank down for the','hunger sank down for the','craving sank down for the','longing sank down for the','desire sank down for the','hope sank down for the','morale sank down for the','spirit sank down for the','vigour sank down for the','vitality sank down for the','liveliness sank down for the','fanfare sank down for the','fuss sank down for the','noise sank down for the','interest dropped away for the','buzz dropped away for the','hype dropped away for the','enthusiasm dropped away for the','demand dropped away for the','excitement dropped away for the','applause dropped away for the','cheers dropped away for the','crowds dropped away for the','attendance dropped away for the','turnout dropped away for the','sales dropped away for the','support dropped away for the','energy dropped away for the','momentum dropped away for the','attention dropped away for the','publicity dropped away for the','coverage dropped away for the','curiosity dropped away for the','anticipation dropped away for the','appetite dropped away for the','fervour dropped away for the','zeal dropped away for the','passion dropped away for the','ardour dropped away for the','eagerness dropped away for the','hunger dropped away for the','craving dropped away for the','longing dropped away for the','desire dropped away for the','hope dropped away for the','morale dropped away for the','spirit dropped away for the','vigour dropped away for the','vitality dropped away for the','liveliness dropped away for the','fanfare dropped away for the','fuss dropped away for the','noise dropped away for the','interest dropped off for the','buzz dropped off for the','hype dropped off for the','enthusiasm dropped off for the','demand dropped off for the','excitement dropped off for the','applause dropped off for the','cheers dropped off for the','crowds dropped off for the','attendance dropped off for the','turnout dropped off for the','sales dropped off for the','support dropped off for the','energy dropped off for the','momentum dropped off for the','attention dropped off for the','publicity dropped off for the','coverage dropped off for the','curiosity dropped off for the','anticipation dropped off for the','appetite dropped off for the','fervour dropped off for the','zeal dropped off for the','passion dropped off for the','ardour dropped off for the','eagerness dropped off for the','hunger dropped off for the','craving dropped off for the','longing dropped off for the','desire dropped off for the','hope dropped off for the','morale dropped off for the','spirit dropped off for the','vigour dropped off for the','vitality dropped off for the','liveliness dropped off for the','fanfare dropped off for the','fuss dropped off for the','noise dropped off for the','interest fell away for the','buzz fell away for the','hype fell away for the','enthusiasm fell away for the','demand fell away for the','excitement fell away for the','applause fell away for the','cheers fell away for the','crowds fell away for the','attendance fell away for the','turnout fell away for the','sales fell away for the','support fell away for the','energy fell away for the','momentum fell away for the','attention fell away for the','publicity fell away for the','coverage fell away for the','curiosity fell away for the','anticipation fell away for the','appetite fell away for the','fervour fell away for the','zeal fell away for the','passion fell away for the','ardour fell away for the','eagerness fell away for the','hunger fell away for the','craving fell away for the','longing fell away for the','desire fell away for the','hope fell away for the','morale fell away for the','spirit fell away for the','vigour fell away for the','vitality fell away for the','liveliness fell away for the','fanfare fell away for the','fuss fell away for the','noise fell away for the','interest fell off for the','buzz fell off for the','hype fell off for the','enthusiasm fell off for the','demand fell off for the','excitement fell off for the','applause fell off for the','cheers fell off for the','crowds fell off for the','attendance fell off for the','turnout fell off for the','sales fell off for the','support fell off for the','energy fell off for the','momentum fell off for the','attention fell off for the','publicity fell off for the','coverage fell off for the','curiosity fell off for the','anticipation fell off for the','appetite fell off for the','fervour fell off for the','zeal fell off for the','passion fell off for the','ardour fell off for the','eagerness fell off for the','hunger fell off for the','craving fell off for the','longing fell off for the','desire fell off for the','hope fell off for the','morale fell off for the','spirit fell off for the','vigour fell off for the','vitality fell off for the','liveliness fell off for the','fanfare fell off for the','fuss fell off for the','noise fell off for the','interest tailed down for the','buzz tailed down for the','hype tailed down for the','enthusiasm tailed down for the','demand tailed down for the','excitement tailed down for the','applause tailed down for the','cheers tailed down for the','crowds tailed down for the','attendance tailed down for the','turnout tailed down for the','sales tailed down for the','support tailed down for the','energy tailed down for the','momentum tailed down for the','attention tailed down for the','publicity tailed down for the','coverage tailed down for the','curiosity tailed down for the','anticipation tailed down for the','appetite tailed down for the','fervour tailed down for the','zeal tailed down for the','passion tailed down for the','ardour tailed down for the','eagerness tailed down for the','hunger tailed down for the','craving tailed down for the','longing tailed down for the','desire tailed down for the','hope tailed down for the','morale tailed down for the','spirit tailed down for the','vigour tailed down for the','vitality tailed down for the','liveliness tailed down for the','fanfare tailed down for the','fuss tailed down for the','noise tailed down for the','interest trailed down for the','buzz trailed down for the','hype trailed down for the','enthusiasm trailed down for the','demand trailed down for the','excitement trailed down for the','applause trailed down for the','cheers trailed down for the','crowds trailed down for the','attendance trailed down for the','turnout trailed down for the','sales trailed down for the','support trailed down for the','energy trailed down for the','momentum trailed down for the','attention trailed down for the','publicity trailed down for the','coverage trailed down for the','curiosity trailed down for the','anticipation trailed down for the','appetite trailed down for the','fervour trailed down for the','zeal trailed down for the','passion trailed down for the','ardour trailed down for the','eagerness trailed down for the','hunger trailed down for the','craving trailed down for the','longing trailed down for the','desire trailed down for the','hope trailed down for the','morale trailed down for the','spirit trailed down for the','vigour trailed down for the','vitality trailed down for the','liveliness trailed down for the','fanfare trailed down for the','fuss trailed down for the','noise trailed down for the','interest wound up for the','buzz wound up for the','hype wound up for the','enthusiasm wound up for the','demand wound up for the','excitement wound up for the','applause wound up for the','cheers wound up for the','crowds wound up for the','attendance wound up for the','turnout wound up for the','sales wound up for the','support wound up for the','energy wound up for the','momentum wound up for the','attention wound up for the','publicity wound up for the','coverage wound up for the','curiosity wound up for the','anticipation wound up for the','appetite wound up for the','fervour wound up for the','zeal wound up for the','passion wound up for the','ardour wound up for the','eagerness wound up for the','hunger wound up for the','craving wound up for the','longing wound up for the','desire wound up for the','hope wound up for the','morale wound up for the','spirit wound up for the','vigour wound up for the','vitality wound up for the','liveliness wound up for the','fanfare wound up for the','fuss wound up for the','noise wound up for the','interest dried out for the','buzz dried out for the','hype dried out for the','enthusiasm dried out for the','demand dried out for the','excitement dried out for the','applause dried out for the','cheers dried out for the','crowds dried out for the','attendance dried out for the','turnout dried out for the','sales dried out for the','support dried out for the','energy dried out for the','momentum dried out for the','attention dried out for the','publicity dried out for the','coverage dried out for the','curiosity dried out for the','anticipation dried out for the','appetite dried out for the','fervour dried out for the','zeal dried out for the','passion dried out for the','ardour dried out for the','eagerness dried out for the','hunger dried out for the','craving dried out for the','longing dried out for the','desire dried out for the','hope dried out for the','morale dried out for the','spirit dried out for the','vigour dried out for the','vitality dried out for the','liveliness dried out for the','fanfare dried out for the','fuss dried out for the','noise dried out for the','interest dried away for the','buzz dried away for the','hype dried away for the','enthusiasm dried away for the','demand dried away for the','excitement dried away for the','applause dried away for the','cheers dried away for the','crowds dried away for the','attendance dried away for the','turnout dried away for the','sales dried away for the','support dried away for the','energy dried away for the','momentum dried away for the','attention dried away for the','publicity dried away for the','coverage dried away for the','curiosity dried away for the','anticipation dried away for the','appetite dried away for the','fervour dried away for the','zeal dried away for the','passion dried away for the','ardour dried away for the','eagerness dried away for the','hunger dried away for the','craving dried away for the','longing dried away for the','desire dried away for the','hope dried away for the','morale dried away for the','spirit dried away for the','vigour dried away for the','vitality dried away for the','liveliness dried away for the','fanfare dried away for the','fuss dried away for the','noise dried away for the','interest parched for the','buzz parched for the','hype parched for the','enthusiasm parched for the','demand parched for the','excitement parched for the','applause parched for the','cheers parched for the','crowds parched for the','attendance parched for the','turnout parched for the','sales parched for the','support parched for the','energy parched for the','momentum parched for the','attention parched for the','publicity parched for the','coverage parched for the','curiosity parched for the','anticipation parched for the','appetite parched for the','fervour parched for the','zeal parched for the','passion parched for the','ardour parched for the','eagerness parched for the','hunger parched for the','craving parched for the','longing parched for the','desire parched for the','hope parched for the','morale parched for the','spirit parched for the','vigour parched for the','vitality parched for the','liveliness parched for the','fanfare parched for the','fuss parched for the','noise parched for the','interest shrivelled up for the','buzz shrivelled up for the','hype shrivelled up for the','enthusiasm shrivelled up for the','demand shrivelled up for the','excitement shrivelled up for the','applause shrivelled up for the','cheers shrivelled up for the','crowds shrivelled up for the','attendance shrivelled up for the','turnout shrivelled up for the','sales shrivelled up for the','support shrivelled up for the','energy shrivelled up for the','momentum shrivelled up for the','attention shrivelled up for the','publicity shrivelled up for the','coverage shrivelled up for the','curiosity shrivelled up for the','anticipation shrivelled up for the','appetite shrivelled up for the','fervour shrivelled up for the','zeal shrivelled up for the','passion shrivelled up for the','ardour shrivelled up for the','eagerness shrivelled up for the','hunger shrivelled up for the','craving shrivelled up for the','longing shrivelled up for the','desire shrivelled up for the','hope shrivelled up for the','morale shrivelled up for the','spirit shrivelled up for the','vigour shrivelled up for the','vitality shrivelled up for the','liveliness shrivelled up for the','fanfare shrivelled up for the','fuss shrivelled up for the','noise shrivelled up for the','interest withered up for the','buzz withered up for the','hype withered up for the','enthusiasm withered up for the','demand withered up for the','excitement withered up for the','applause withered up for the','cheers withered up for the','crowds withered up for the','attendance withered up for the','turnout withered up for the','sales withered up for the','support withered up for the','energy withered up for the','momentum withered up for the','attention withered up for the','publicity withered up for the','coverage withered up for the','curiosity withered up for the','anticipation withered up for the','appetite withered up for the','fervour withered up for the','zeal withered up for the','passion withered up for the','ardour withered up for the','eagerness withered up for the','hunger withered up for the','craving withered up for the','longing withered up for the','desire withered up for the','hope withered up for the','morale withered up for the','spirit withered up for the','vigour withered up for the','vitality withered up for the','liveliness withered up for the','fanfare withered up for the','fuss withered up for the','noise withered up for the','interest crumbled up for the','buzz crumbled up for the','hype crumbled up for the','enthusiasm crumbled up for the','demand crumbled up for the','excitement crumbled up for the','applause crumbled up for the','cheers crumbled up for the','crowds crumbled up for the','attendance crumbled up for the','turnout crumbled up for the','sales crumbled up for the','support crumbled up for the','energy crumbled up for the','momentum crumbled up for the','attention crumbled up for the','publicity crumbled up for the','coverage crumbled up for the','curiosity crumbled up for the','anticipation crumbled up for the','appetite crumbled up for the','fervour crumbled up for the','zeal crumbled up for the','passion crumbled up for the','ardour crumbled up for the','eagerness crumbled up for the','hunger crumbled up for the','craving crumbled up for the','longing crumbled up for the','desire crumbled up for the','hope crumbled up for the','morale crumbled up for the','spirit crumbled up for the','vigour crumbled up for the','vitality crumbled up for the','liveliness crumbled up for the','fanfare crumbled up for the','fuss crumbled up for the','noise crumbled up for the','interest burnt away for the','buzz burnt away for the','hype burnt away for the','enthusiasm burnt away for the','demand burnt away for the','excitement burnt away for the','applause burnt away for the','cheers burnt away for the','crowds burnt away for the','attendance burnt away for the','turnout burnt away for the','sales burnt away for the','support burnt away for the','energy burnt away for the','momentum burnt away for the','attention burnt away for the','publicity burnt away for the','coverage burnt away for the','curiosity burnt away for the','anticipation burnt away for the','appetite burnt away for the','fervour burnt away for the','zeal burnt away for the','passion burnt away for the','ardour burnt away for the','eagerness burnt away for the','hunger burnt away for the','craving burnt away for the','longing burnt away for the','desire burnt away for the','hope burnt away for the','morale burnt away for the','spirit burnt away for the','vigour burnt away for the','vitality burnt away for the','liveliness burnt away for the','fanfare burnt away for the','fuss burnt away for the','noise burnt away for the','interest smouldered out for the','buzz smouldered out for the','hype smouldered out for the','enthusiasm smouldered out for the','demand smouldered out for the','excitement smouldered out for the','applause smouldered out for the','cheers smouldered out for the','crowds smouldered out for the','attendance smouldered out for the','turnout smouldered out for the','sales smouldered out for the','support smouldered out for the','energy smouldered out for the','momentum smouldered out for the','attention smouldered out for the','publicity smouldered out for the','coverage smouldered out for the','curiosity smouldered out for the','anticipation smouldered out for the','appetite smouldered out for the','fervour smouldered out for the','zeal smouldered out for the','passion smouldered out for the','ardour smouldered out for the','eagerness smouldered out for the','hunger smouldered out for the','craving smouldered out for the','longing smouldered out for the','desire smouldered out for the','hope smouldered out for the','morale smouldered out for the','spirit smouldered out for the','vigour smouldered out for the','vitality smouldered out for the','liveliness smouldered out for the','fanfare smouldered out for the','fuss smouldered out for the','noise smouldered out for the','interest smoldered out for the','buzz smoldered out for the','hype smoldered out for the','enthusiasm smoldered out for the','demand smoldered out for the','excitement smoldered out for the','applause smoldered out for the','cheers smoldered out for the','crowds smoldered out for the','attendance smoldered out for the','turnout smoldered out for the','sales smoldered out for the','support smoldered out for the','energy smoldered out for the','momentum smoldered out for the','attention smoldered out for the','publicity smoldered out for the','coverage smoldered out for the','curiosity smoldered out for the','anticipation smoldered out for the','appetite smoldered out for the','fervour smoldered out for the','zeal smoldered out for the','passion smoldered out for the','ardour smoldered out for the','eagerness smoldered out for the','hunger smoldered out for the','craving smoldered out for the','longing smoldered out for the','desire smoldered out for the','hope smoldered out for the','morale smoldered out for the','spirit smoldered out for the','vigour smoldered out for the','vitality smoldered out for the','liveliness smoldered out for the','fanfare smoldered out for the','fuss smoldered out for the','noise smoldered out for the','interest guttered out for the','buzz guttered out for the','hype guttered out for the','enthusiasm guttered out for the','demand guttered out for the','excitement guttered out for the','applause guttered out for the','cheers guttered out for the','crowds guttered out for the','attendance guttered out for the','turnout guttered out for the','sales guttered out for the','support guttered out for the','energy guttered out for the','momentum guttered out for the','attention guttered out for the','publicity guttered out for the','coverage guttered out for the','curiosity guttered out for the','anticipation guttered out for the','appetite guttered out for the','fervour guttered out for the','zeal guttered out for the','passion guttered out for the','ardour guttered out for the','eagerness guttered out for the','hunger guttered out for the','craving guttered out for the','longing guttered out for the','desire guttered out for the','hope guttered out for the','morale guttered out for the','spirit guttered out for the','vigour guttered out for the','vitality guttered out for the','liveliness guttered out for the','fanfare guttered out for the','fuss guttered out for the','noise guttered out for the','interest flickered out for the','buzz flickered out for the','hype flickered out for the','enthusiasm flickered out for the','demand flickered out for the','excitement flickered out for the','applause flickered out for the','cheers flickered out for the','crowds flickered out for the','attendance flickered out for the','turnout flickered out for the','sales flickered out for the','support flickered out for the','energy flickered out for the','momentum flickered out for the','attention flickered out for the','publicity flickered out for the','coverage flickered out for the','curiosity flickered out for the','anticipation flickered out for the','appetite flickered out for the','fervour flickered out for the','zeal flickered out for the','passion flickered out for the','ardour flickered out for the','eagerness flickered out for the','hunger flickered out for the','craving flickered out for the','longing flickered out for the','desire flickered out for the','hope flickered out for the','morale flickered out for the','spirit flickered out for the','vigour flickered out for the','vitality flickered out for the','liveliness flickered out for the','fanfare flickered out for the','fuss flickered out for the','noise flickered out for the','interest winked out for the','buzz winked out for the','hype winked out for the','enthusiasm winked out for the','demand winked out for the','excitement winked out for the','applause winked out for the','cheers winked out for the','crowds winked out for the','attendance winked out for the','turnout winked out for the','sales winked out for the','support winked out for the','energy winked out for the','momentum winked out for the','attention winked out for the','publicity winked out for the','coverage winked out for the','curiosity winked out for the','anticipation winked out for the','appetite winked out for the','fervour winked out for the','zeal winked out for the','passion winked out for the','ardour winked out for the','eagerness winked out for the','hunger winked out for the','craving winked out for the','longing winked out for the','desire winked out for the','hope winked out for the','morale winked out for the','spirit winked out for the','vigour winked out for the','vitality winked out for the','liveliness winked out for the','fanfare winked out for the','fuss winked out for the','noise winked out for the','interest blinked out for the','buzz blinked out for the','hype blinked out for the','enthusiasm blinked out for the','demand blinked out for the','excitement blinked out for the','applause blinked out for the','cheers blinked out for the','crowds blinked out for the','attendance blinked out for the','turnout blinked out for the','sales blinked out for the','support blinked out for the','energy blinked out for the','momentum blinked out for the','attention blinked out for the','publicity blinked out for the','coverage blinked out for the','curiosity blinked out for the','anticipation blinked out for the','appetite blinked out for the','fervour blinked out for the','zeal blinked out for the','passion blinked out for the','ardour blinked out for the','eagerness blinked out for the','hunger blinked out for the','craving blinked out for the','longing blinked out for the','desire blinked out for the','hope blinked out for the','morale blinked out for the','spirit blinked out for the','vigour blinked out for the','vitality blinked out for the','liveliness blinked out for the','fanfare blinked out for the','fuss blinked out for the','noise blinked out for the','interest snuffed out for the','buzz snuffed out for the','hype snuffed out for the','enthusiasm snuffed out for the','demand snuffed out for the','excitement snuffed out for the','applause snuffed out for the','cheers snuffed out for the','crowds snuffed out for the','attendance snuffed out for the','turnout snuffed out for the','sales snuffed out for the','support snuffed out for the','energy snuffed out for the','momentum snuffed out for the','attention snuffed out for the','publicity snuffed out for the','coverage snuffed out for the','curiosity snuffed out for the','anticipation snuffed out for the','appetite snuffed out for the','fervour snuffed out for the','zeal snuffed out for the','passion snuffed out for the','ardour snuffed out for the','eagerness snuffed out for the','hunger snuffed out for the','craving snuffed out for the','longing snuffed out for the','desire snuffed out for the','hope snuffed out for the','morale snuffed out for the','spirit snuffed out for the','vigour snuffed out for the','vitality snuffed out for the','liveliness snuffed out for the','fanfare snuffed out for the','fuss snuffed out for the','noise snuffed out for the','interest went out for the','buzz went out for the','hype went out for the','enthusiasm went out for the','demand went out for the','excitement went out for the','applause went out for the','cheers went out for the','crowds went out for the','attendance went out for the','turnout went out for the','sales went out for the','support went out for the','energy went out for the','momentum went out for the','attention went out for the','publicity went out for the','coverage went out for the','curiosity went out for the','anticipation went out for the','appetite went out for the','fervour went out for the','zeal went out for the','passion went out for the','ardour went out for the','eagerness went out for the','hunger went out for the','craving went out for the','longing went out for the','desire went out for the','hope went out for the','morale went out for the','spirit went out for the','vigour went out for the','vitality went out for the','liveliness went out for the','fanfare went out for the','fuss went out for the','noise went out for the','interest died for the','buzz died for the','hype died for the','enthusiasm died for the','demand died for the','excitement died for the','applause died for the','cheers died for the','crowds died for the','attendance died for the','turnout died for the','sales died for the','support died for the','energy died for the','momentum died for the','attention died for the','publicity died for the','coverage died for the','curiosity died for the','anticipation died for the','appetite died for the','fervour died for the','zeal died for the','passion died for the','ardour died for the','eagerness died for the','hunger died for the','craving died for the','longing died for the','desire died for the','hope died for the','morale died for the','spirit died for the','vigour died for the','vitality died for the','liveliness died for the','fanfare died for the','fuss died for the','noise died for the','interest perished for the','buzz perished for the','hype perished for the','enthusiasm perished for the','demand perished for the','excitement perished for the','applause perished for the','cheers perished for the','crowds perished for the','attendance perished for the','turnout perished for the','sales perished for the','support perished for the','energy perished for the','momentum perished for the','attention perished for the','publicity perished for the','coverage perished for the','curiosity perished for the','anticipation perished for the','appetite perished for the','fervour perished for the','zeal perished for the','passion perished for the','ardour perished for the','eagerness perished for the','hunger perished for the','craving perished for the','longing perished for the','desire perished for the','hope perished for the','morale perished for the','spirit perished for the','vigour perished for the','vitality perished for the','liveliness perished for the','fanfare perished for the','fuss perished for the','noise perished for the','interest expired for the','buzz expired for the','hype expired for the','enthusiasm expired for the','demand expired for the','excitement expired for the','applause expired for the','cheers expired for the','crowds expired for the','attendance expired for the','turnout expired for the','sales expired for the','support expired for the','energy expired for the','momentum expired for the','attention expired for the','publicity expired for the','coverage expired for the','curiosity expired for the','anticipation expired for the','appetite expired for the','fervour expired for the','zeal expired for the','passion expired for the','ardour expired for the','eagerness expired for the','hunger expired for the','craving expired for the','longing expired for the','desire expired for the','hope expired for the','morale expired for the','spirit expired for the','vigour expired for the','vitality expired for the','liveliness expired for the','fanfare expired for the','fuss expired for the','noise expired for the','interest lapsed for the','buzz lapsed for the','hype lapsed for the','enthusiasm lapsed for the','demand lapsed for the','excitement lapsed for the','applause lapsed for the','cheers lapsed for the','crowds lapsed for the','attendance lapsed for the','turnout lapsed for the','sales lapsed for the','support lapsed for the','energy lapsed for the','momentum lapsed for the','attention lapsed for the','publicity lapsed for the','coverage lapsed for the','curiosity lapsed for the','anticipation lapsed for the','appetite lapsed for the','fervour lapsed for the','zeal lapsed for the','passion lapsed for the','ardour lapsed for the','eagerness lapsed for the','hunger lapsed for the','craving lapsed for the','longing lapsed for the','desire lapsed for the','hope lapsed for the','morale lapsed for the','spirit lapsed for the','vigour lapsed for the','vitality lapsed for the','liveliness lapsed for the','fanfare lapsed for the','fuss lapsed for the','noise lapsed for the','interest ceased for the','buzz ceased for the','hype ceased for the','enthusiasm ceased for the','demand ceased for the','excitement ceased for the','applause ceased for the','cheers ceased for the','crowds ceased for the','attendance ceased for the','turnout ceased for the','sales ceased for the','support ceased for the','energy ceased for the','momentum ceased for the','attention ceased for the','publicity ceased for the','coverage ceased for the','curiosity ceased for the','anticipation ceased for the','appetite ceased for the','fervour ceased for the','zeal ceased for the','passion ceased for the','ardour ceased for the','eagerness ceased for the','hunger ceased for the','craving ceased for the','longing ceased for the','desire ceased for the','hope ceased for the','morale ceased for the','spirit ceased for the','vigour ceased for the','vitality ceased for the','liveliness ceased for the','fanfare ceased for the','fuss ceased for the','noise ceased for the','interest stopped for the','buzz stopped for the','hype stopped for the','enthusiasm stopped for the','demand stopped for the','excitement stopped for the','applause stopped for the','cheers stopped for the','crowds stopped for the','attendance stopped for the','turnout stopped for the','sales stopped for the','support stopped for the','energy stopped for the','momentum stopped for the','attention stopped for the','publicity stopped for the','coverage stopped for the','curiosity stopped for the','anticipation stopped for the','appetite stopped for the','fervour stopped for the','zeal stopped for the','passion stopped for the','ardour stopped for the','eagerness stopped for the','hunger stopped for the','craving stopped for the','longing stopped for the','desire stopped for the','hope stopped for the','morale stopped for the','spirit stopped for the','vigour stopped for the','vitality stopped for the','liveliness stopped for the','fanfare stopped for the','fuss stopped for the','noise stopped for the','interest halted for the','buzz halted for the','hype halted for the','enthusiasm halted for the','demand halted for the','excitement halted for the','applause halted for the','cheers halted for the','crowds halted for the','attendance halted for the','turnout halted for the','sales halted for the','support halted for the','energy halted for the','momentum halted for the','attention halted for the','publicity halted for the','coverage halted for the','curiosity halted for the','anticipation halted for the','appetite halted for the','fervour halted for the','zeal halted for the','passion halted for the','ardour halted for the','eagerness halted for the','hunger halted for the','craving halted for the','longing halted for the','desire halted for the','hope halted for the','morale halted for the','spirit halted for the','vigour halted for the','vitality halted for the','liveliness halted for the','fanfare halted for the','fuss halted for the','noise halted for the','interest ended for the','buzz ended for the','hype ended for the','enthusiasm ended for the','demand ended for the','excitement ended for the','applause ended for the','cheers ended for the','crowds ended for the','attendance ended for the','turnout ended for the','sales ended for the','support ended for the','energy ended for the','momentum ended for the','attention ended for the','publicity ended for the','coverage ended for the','curiosity ended for the','anticipation ended for the','appetite ended for the','fervour ended for the','zeal ended for the','passion ended for the','ardour ended for the','eagerness ended for the','hunger ended for the','craving ended for the','longing ended for the','desire ended for the','hope ended for the','morale ended for the','spirit ended for the','vigour ended for the','vitality ended for the','liveliness ended for the','fanfare ended for the','fuss ended for the','noise ended for the','interest finished for the','buzz finished for the','hype finished for the','enthusiasm finished for the','demand finished for the','excitement finished for the','applause finished for the','cheers finished for the','crowds finished for the','attendance finished for the','turnout finished for the','sales finished for the','support finished for the','energy finished for the','momentum finished for the','attention finished for the','publicity finished for the','coverage finished for the','curiosity finished for the','anticipation finished for the','appetite finished for the','fervour finished for the','zeal finished for the','passion finished for the','ardour finished for the','eagerness finished for the','hunger finished for the','craving finished for the','longing finished for the','desire finished for the','hope finished for the','morale finished for the','spirit finished for the','vigour finished for the','vitality finished for the','liveliness finished for the','fanfare finished for the','fuss finished for the','noise finished for the','interest concluded for the','buzz concluded for the','hype concluded for the','enthusiasm concluded for the','demand concluded for the','excitement concluded for the','applause concluded for the','cheers concluded for the','crowds concluded for the','attendance concluded for the','turnout concluded for the','sales concluded for the','support concluded for the','energy concluded for the','momentum concluded for the','attention concluded for the','publicity concluded for the','coverage concluded for the','curiosity concluded for the','anticipation concluded for the','appetite concluded for the','fervour concluded for the','zeal concluded for the','passion concluded for the','ardour concluded for the','eagerness concluded for the','hunger concluded for the','craving concluded for the','longing concluded for the','desire concluded for the','hope concluded for the','morale concluded for the','spirit concluded for the','vigour concluded for the','vitality concluded for the','liveliness concluded for the','fanfare concluded for the','fuss concluded for the','noise concluded for the','interest closed for the','buzz closed for the','hype closed for the','enthusiasm closed for the','demand closed for the','excitement closed for the','applause closed for the','cheers closed for the','crowds closed for the','attendance closed for the','turnout closed for the','sales closed for the','support closed for the','energy closed for the','momentum closed for the','attention closed for the','publicity closed for the','coverage closed for the','curiosity closed for the','anticipation closed for the','appetite closed for the','fervour closed for the','zeal closed for the','passion closed for the','ardour closed for the','eagerness closed for the','hunger closed for the','craving closed for the','longing closed for the','desire closed for the','hope closed for the','morale closed for the','spirit closed for the','vigour closed for the','vitality closed for the','liveliness closed for the','fanfare closed for the','fuss closed for the','noise closed for the','interest shut down for the','buzz shut down for the','hype shut down for the','enthusiasm shut down for the','demand shut down for the','excitement shut down for the','applause shut down for the','cheers shut down for the','crowds shut down for the','attendance shut down for the','turnout shut down for the','sales shut down for the','support shut down for the','energy shut down for the','momentum shut down for the','attention shut down for the','publicity shut down for the','coverage shut down for the','curiosity shut down for the','anticipation shut down for the','appetite shut down for the','fervour shut down for the','zeal shut down for the','passion shut down for the','ardour shut down for the','eagerness shut down for the','hunger shut down for the','craving shut down for the','longing shut down for the','desire shut down for the','hope shut down for the','morale shut down for the','spirit shut down for the','vigour shut down for the','vitality shut down for the','liveliness shut down for the','fanfare shut down for the','fuss shut down for the','noise shut down for the','interest packed up for the','buzz packed up for the','hype packed up for the','enthusiasm packed up for the','demand packed up for the','excitement packed up for the','applause packed up for the','cheers packed up for the','crowds packed up for the','attendance packed up for the','turnout packed up for the','sales packed up for the','support packed up for the','energy packed up for the','momentum packed up for the','attention packed up for the','publicity packed up for the','coverage packed up for the','curiosity packed up for the','anticipation packed up for the','appetite packed up for the','fervour packed up for the','zeal packed up for the','passion packed up for the','ardour packed up for the','eagerness packed up for the','hunger packed up for the','craving packed up for the','longing packed up for the','desire packed up for the','hope packed up for the','morale packed up for the','spirit packed up for the','vigour packed up for the','vitality packed up for the','liveliness packed up for the','fanfare packed up for the','fuss packed up for the','noise packed up for the','interest wrapped up for the','buzz wrapped up for the','hype wrapped up for the','enthusiasm wrapped up for the','demand wrapped up for the','excitement wrapped up for the','applause wrapped up for the','cheers wrapped up for the','crowds wrapped up for the','attendance wrapped up for the','turnout wrapped up for the','sales wrapped up for the','support wrapped up for the','energy wrapped up for the','momentum wrapped up for the','attention wrapped up for the','publicity wrapped up for the','coverage wrapped up for the','curiosity wrapped up for the','anticipation wrapped up for the','appetite wrapped up for the','fervour wrapped up for the','zeal wrapped up for the','passion wrapped up for the','ardour wrapped up for the','eagerness wrapped up for the','hunger wrapped up for the','craving wrapped up for the','longing wrapped up for the','desire wrapped up for the','hope wrapped up for the','morale wrapped up for the','spirit wrapped up for the','vigour wrapped up for the','vitality wrapped up for the','liveliness wrapped up for the','fanfare wrapped up for the','fuss wrapped up for the','noise wrapped up for the','interest died a death for the','buzz died a death for the','hype died a death for the','enthusiasm died a death for the','demand died a death for the','excitement died a death for the','applause died a death for the','cheers died a death for the','crowds died a death for the','attendance died a death for the','turnout died a death for the','sales died a death for the','support died a death for the','energy died a death for the','momentum died a death for the','attention died a death for the','publicity died a death for the','coverage died a death for the','curiosity died a death for the','anticipation died a death for the','appetite died a death for the','fervour died a death for the','zeal died a death for the','passion died a death for the','ardour died a death for the','eagerness died a death for the','hunger died a death for the','craving died a death for the','longing died a death for the','desire died a death for the','hope died a death for the','morale died a death for the','spirit died a death for the','vigour died a death for the','vitality died a death for the','liveliness died a death for the','fanfare died a death for the','fuss died a death for the','noise died a death for the','interest died a slow death for the','buzz died a slow death for the','hype died a slow death for the','enthusiasm died a slow death for the','demand died a slow death for the','excitement died a slow death for the','applause died a slow death for the','cheers died a slow death for the','crowds died a slow death for the','attendance died a slow death for the','turnout died a slow death for the','sales died a slow death for the','support died a slow death for the','energy died a slow death for the','momentum died a slow death for the','attention died a slow death for the','publicity died a slow death for the','coverage died a slow death for the','curiosity died a slow death for the','anticipation died a slow death for the','appetite died a slow death for the','fervour died a slow death for the','zeal died a slow death for the','passion died a slow death for the','ardour died a slow death for the','eagerness died a slow death for the','hunger died a slow death for the','craving died a slow death for the','longing died a slow death for the','desire died a slow death for the','hope died a slow death for the','morale died a slow death for the','spirit died a slow death for the','vigour died a slow death for the','vitality died a slow death for the','liveliness died a slow death for the','fanfare died a slow death for the','fuss died a slow death for the','noise died a slow death for the','interest faded from view for the','buzz faded from view for the','hype faded from view for the','enthusiasm faded from view for the','demand faded from view for the','excitement faded from view for the','applause faded from view for the','cheers faded from view for the','crowds faded from view for the','attendance faded from view for the','turnout faded from view for the','sales faded from view for the','support faded from view for the','energy faded from view for the','momentum faded from view for the','attention faded from view for the','publicity faded from view for the','coverage faded from view for the','curiosity faded from view for the','anticipation faded from view for the','appetite faded from view for the','fervour faded from view for the','zeal faded from view for the','passion faded from view for the','ardour faded from view for the','eagerness faded from view for the','hunger faded from view for the','craving faded from view for the','longing faded from view for the','desire faded from view for the','hope faded from view for the','morale faded from view for the','spirit faded from view for the','vigour faded from view for the','vitality faded from view for the','liveliness faded from view for the','fanfare faded from view for the','fuss faded from view for the','noise faded from view for the','interest faded from memory for the','buzz faded from memory for the','hype faded from memory for the','enthusiasm faded from memory for the','demand faded from memory for the','excitement faded from memory for the','applause faded from memory for the','cheers faded from memory for the','crowds faded from memory for the','attendance faded from memory for the','turnout faded from memory for the','sales faded from memory for the','support faded from memory for the','energy faded from memory for the','momentum faded from memory for the','attention faded from memory for the','publicity faded from memory for the','coverage faded from memory for the','curiosity faded from memory for the','anticipation faded from memory for the','appetite faded from memory for the','fervour faded from memory for the','zeal faded from memory for the','passion faded from memory for the','ardour faded from memory for the','eagerness faded from memory for the','hunger faded from memory for the','craving faded from memory for the','longing faded from memory for the','desire faded from memory for the','hope faded from memory for the','morale faded from memory for the','spirit faded from memory for the','vigour faded from memory for the','vitality faded from memory for the','liveliness faded from memory for the','fanfare faded from memory for the','fuss faded from memory for the','noise faded from memory for the','interest slipped from memory for the','buzz slipped from memory for the','hype slipped from memory for the','enthusiasm slipped from memory for the','demand slipped from memory for the','excitement slipped from memory for the','applause slipped from memory for the','cheers slipped from memory for the','crowds slipped from memory for the','attendance slipped from memory for the','turnout slipped from memory for the','sales slipped from memory for the','support slipped from memory for the','energy slipped from memory for the','momentum slipped from memory for the','attention slipped from memory for the','publicity slipped from memory for the','coverage slipped from memory for the','curiosity slipped from memory for the','anticipation slipped from memory for the','appetite slipped from memory for the','fervour slipped from memory for the','zeal slipped from memory for the','passion slipped from memory for the','ardour slipped from memory for the','eagerness slipped from memory for the','hunger slipped from memory for the','craving slipped from memory for the','longing slipped from memory for the','desire slipped from memory for the','hope slipped from memory for the','morale slipped from memory for the','spirit slipped from memory for the','vigour slipped from memory for the','vitality slipped from memory for the','liveliness slipped from memory for the','fanfare slipped from memory for the','fuss slipped from memory for the','noise slipped from memory for the','interest passed from memory for the','buzz passed from memory for the','hype passed from memory for the','enthusiasm passed from memory for the','demand passed from memory for the','excitement passed from memory for the','applause passed from memory for the','cheers passed from memory for the','crowds passed from memory for the','attendance passed from memory for the','turnout passed from memory for the','sales passed from memory for the','support passed from memory for the','energy passed from memory for the','momentum passed from memory for the','attention passed from memory for the','publicity passed from memory for the','coverage passed from memory for the','curiosity passed from memory for the','anticipation passed from memory for the','appetite passed from memory for the','fervour passed from memory for the','zeal passed from memory for the','passion passed from memory for the','ardour passed from memory for the','eagerness passed from memory for the','hunger passed from memory for the','craving passed from memory for the','longing passed from memory for the','desire passed from memory for the','hope passed from memory for the','morale passed from memory for the','spirit passed from memory for the','vigour passed from memory for the','vitality passed from memory for the','liveliness passed from memory for the','fanfare passed from memory for the','fuss passed from memory for the','noise passed from memory for the','interest gone from memory for the','buzz gone from memory for the','hype gone from memory for the','enthusiasm gone from memory for the','demand gone from memory for the','excitement gone from memory for the','applause gone from memory for the','cheers gone from memory for the','crowds gone from memory for the','attendance gone from memory for the','turnout gone from memory for the','sales gone from memory for the','support gone from memory for the','energy gone from memory for the','momentum gone from memory for the','attention gone from memory for the','publicity gone from memory for the','coverage gone from memory for the','curiosity gone from memory for the','anticipation gone from memory for the','appetite gone from memory for the','fervour gone from memory for the','zeal gone from memory for the','passion gone from memory for the','ardour gone from memory for the','eagerness gone from memory for the','hunger gone from memory for the','craving gone from memory for the','longing gone from memory for the','desire gone from memory for the','hope gone from memory for the','morale gone from memory for the','spirit gone from memory for the','vigour gone from memory for the','vitality gone from memory for the','liveliness gone from memory for the','fanfare gone from memory for the','fuss gone from memory for the','noise gone from memory for the','interest forgotten for the','buzz forgotten for the','hype forgotten for the','enthusiasm forgotten for the','demand forgotten for the','excitement forgotten for the','applause forgotten for the','cheers forgotten for the','crowds forgotten for the','attendance forgotten for the','turnout forgotten for the','sales forgotten for the','support forgotten for the','energy forgotten for the','momentum forgotten for the','attention forgotten for the','publicity forgotten for the','coverage forgotten for the','curiosity forgotten for the','anticipation forgotten for the','appetite forgotten for the','fervour forgotten for the','zeal forgotten for the','passion forgotten for the','ardour forgotten for the','eagerness forgotten for the','hunger forgotten for the','craving forgotten for the','longing forgotten for the','desire forgotten for the','hope forgotten for the','morale forgotten for the','spirit forgotten for the','vigour forgotten for the','vitality forgotten for the','liveliness forgotten for the','fanfare forgotten for the','fuss forgotten for the','noise forgotten for the','interest was forgotten for the','buzz was forgotten for the','hype was forgotten for the','enthusiasm was forgotten for the','demand was forgotten for the','excitement was forgotten for the','applause was forgotten for the','cheers was forgotten for the','crowds was forgotten for the','attendance was forgotten for the','turnout was forgotten for the','sales was forgotten for the','support was forgotten for the','energy was forgotten for the','momentum was forgotten for the','attention was forgotten for the','publicity was forgotten for the','coverage was forgotten for the','curiosity was forgotten for the','anticipation was forgotten for the','appetite was forgotten for the','fervour was forgotten for the','zeal was forgotten for the','passion was forgotten for the','ardour was forgotten for the','eagerness was forgotten for the','hunger was forgotten for the','craving was forgotten for the','longing was forgotten for the','desire was forgotten for the','hope was forgotten for the','morale was forgotten for the','spirit was forgotten for the','vigour was forgotten for the','vitality was forgotten for the','liveliness was forgotten for the','fanfare was forgotten for the','fuss was forgotten for the','noise was forgotten for the','interest was ignored for the','buzz was ignored for the','hype was ignored for the','enthusiasm was ignored for the','demand was ignored for the','excitement was ignored for the','applause was ignored for the','cheers was ignored for the','crowds was ignored for the','attendance was ignored for the','turnout was ignored for the','sales was ignored for the','support was ignored for the','energy was ignored for the','momentum was ignored for the','attention was ignored for the','publicity was ignored for the','coverage was ignored for the','curiosity was ignored for the','anticipation was ignored for the','appetite was ignored for the','fervour was ignored for the','zeal was ignored for the','passion was ignored for the','ardour was ignored for the','eagerness was ignored for the','hunger was ignored for the','craving was ignored for the','longing was ignored for the','desire was ignored for the','hope was ignored for the','morale was ignored for the','spirit was ignored for the','vigour was ignored for the','vitality was ignored for the','liveliness was ignored for the','fanfare was ignored for the','fuss was ignored for the','noise was ignored for the','interest was overlooked for the','buzz was overlooked for the','hype was overlooked for the','enthusiasm was overlooked for the','demand was overlooked for the','excitement was overlooked for the','applause was overlooked for the','cheers was overlooked for the','crowds was overlooked for the','attendance was overlooked for the','turnout was overlooked for the','sales was overlooked for the','support was overlooked for the','energy was overlooked for the','momentum was overlooked for the','attention was overlooked for the','publicity was overlooked for the','coverage was overlooked for the','curiosity was overlooked for the','anticipation was overlooked for the','appetite was overlooked for the','fervour was overlooked for the','zeal was overlooked for the','passion was overlooked for the','ardour was overlooked for the','eagerness was overlooked for the','hunger was overlooked for the','craving was overlooked for the','longing was overlooked for the','desire was overlooked for the','hope was overlooked for the','morale was overlooked for the','spirit was overlooked for the','vigour was overlooked for the','vitality was overlooked for the','liveliness was overlooked for the','fanfare was overlooked for the','fuss was overlooked for the','noise was overlooked for the','interest was unnoticed for the','buzz was unnoticed for the','hype was unnoticed for the','enthusiasm was unnoticed for the','demand was unnoticed for the','excitement was unnoticed for the','applause was unnoticed for the','cheers was unnoticed for the','crowds was unnoticed for the','attendance was unnoticed for the','turnout was unnoticed for the','sales was unnoticed for the','support was unnoticed for the','energy was unnoticed for the','momentum was unnoticed for the','attention was unnoticed for the','publicity was unnoticed for the','coverage was unnoticed for the','curiosity was unnoticed for the','anticipation was unnoticed for the','appetite was unnoticed for the','fervour was unnoticed for the','zeal was unnoticed for the','passion was unnoticed for the','ardour was unnoticed for the','eagerness was unnoticed for the','hunger was unnoticed for the','craving was unnoticed for the','longing was unnoticed for the','desire was unnoticed for the','hope was unnoticed for the','morale was unnoticed for the','spirit was unnoticed for the','vigour was unnoticed for the','vitality was unnoticed for the','liveliness was unnoticed for the','fanfare was unnoticed for the','fuss was unnoticed for the','noise was unnoticed for the','interest went unnoticed for the','buzz went unnoticed for the','hype went unnoticed for the','enthusiasm went unnoticed for the','demand went unnoticed for the','excitement went unnoticed for the','applause went unnoticed for the','cheers went unnoticed for the','crowds went unnoticed for the','attendance went unnoticed for the','turnout went unnoticed for the','sales went unnoticed for the','support went unnoticed for the','energy went unnoticed for the','momentum went unnoticed for the','attention went unnoticed for the','publicity went unnoticed for the','coverage went unnoticed for the','curiosity went unnoticed for the','anticipation went unnoticed for the','appetite went unnoticed for the','fervour went unnoticed for the','zeal went unnoticed for the','passion went unnoticed for the','ardour went unnoticed for the','eagerness went unnoticed for the','hunger went unnoticed for the','craving went unnoticed for the','longing went unnoticed for the','desire went unnoticed for the','hope went unnoticed for the','morale went unnoticed for the','spirit went unnoticed for the','vigour went unnoticed for the','vitality went unnoticed for the','liveliness went unnoticed for the','fanfare went unnoticed for the','fuss went unnoticed for the','noise went unnoticed for the','interest passed unnoticed for the','buzz passed unnoticed for the','hype passed unnoticed for the','enthusiasm passed unnoticed for the','demand passed unnoticed for the','excitement passed unnoticed for the','applause passed unnoticed for the','cheers passed unnoticed for the','crowds passed unnoticed for the','attendance passed unnoticed for the','turnout passed unnoticed for the','sales passed unnoticed for the','support passed unnoticed for the','energy passed unnoticed for the','momentum passed unnoticed for the','attention passed unnoticed for the','publicity passed unnoticed for the','coverage passed unnoticed for the','curiosity passed unnoticed for the','anticipation passed unnoticed for the','appetite passed unnoticed for the','fervour passed unnoticed for the','zeal passed unnoticed for the','passion passed unnoticed for the','ardour passed unnoticed for the','eagerness passed unnoticed for the','hunger passed unnoticed for the','craving passed unnoticed for the','longing passed unnoticed for the','desire passed unnoticed for the','hope passed unnoticed for the','morale passed unnoticed for the','spirit passed unnoticed for the','vigour passed unnoticed for the','vitality passed unnoticed for the','liveliness passed unnoticed for the','fanfare passed unnoticed for the','fuss passed unnoticed for the','noise passed unnoticed for the','interest slipped by unnoticed for the','buzz slipped by unnoticed for the','hype slipped by unnoticed for the','enthusiasm slipped by unnoticed for the','demand slipped by unnoticed for the','excitement slipped by unnoticed for the','applause slipped by unnoticed for the','cheers slipped by unnoticed for the','crowds slipped by unnoticed for the','attendance slipped by unnoticed for the','turnout slipped by unnoticed for the','sales slipped by unnoticed for the','support slipped by unnoticed for the','energy slipped by unnoticed for the','momentum slipped by unnoticed for the','attention slipped by unnoticed for the','publicity slipped by unnoticed for the','coverage slipped by unnoticed for the','curiosity slipped by unnoticed for the','anticipation slipped by unnoticed for the','appetite slipped by unnoticed for the','fervour slipped by unnoticed for the','zeal slipped by unnoticed for the','passion slipped by unnoticed for the','ardour slipped by unnoticed for the','eagerness slipped by unnoticed for the','hunger slipped by unnoticed for the','craving slipped by unnoticed for the','longing slipped by unnoticed for the','desire slipped by unnoticed for the','hope slipped by unnoticed for the','morale slipped by unnoticed for the','spirit slipped by unnoticed for the','vigour slipped by unnoticed for the','vitality slipped by unnoticed for the','liveliness slipped by unnoticed for the','fanfare slipped by unnoticed for the','fuss slipped by unnoticed for the','noise slipped by unnoticed for the','interest made no impression for the','buzz made no impression for the','hype made no impression for the','enthusiasm made no impression for the','demand made no impression for the','excitement made no impression for the','applause made no impression for the','cheers made no impression for the','crowds made no impression for the','attendance made no impression for the','turnout made no impression for the','sales made no impression for the','support made no impression for the','energy made no impression for the','momentum made no impression for the','attention made no impression for the','publicity made no impression for the','coverage made no impression for the','curiosity made no impression for the','anticipation made no impression for the','appetite made no impression for the','fervour made no impression for the','zeal made no impression for the','passion made no impression for the','ardour made no impression for the','eagerness made no impression for the','hunger made no impression for the','craving made no impression for the','longing made no impression for the','desire made no impression for the','hope made no impression for the','morale made no impression for the','spirit made no impression for the','vigour made no impression for the','vitality made no impression for the','liveliness made no impression for the','fanfare made no impression for the','fuss made no impression for the','noise made no impression for the','interest left no mark for the','buzz left no mark for the','hype left no mark for the','enthusiasm left no mark for the','demand left no mark for the','excitement left no mark for the','applause left no mark for the','cheers left no mark for the','crowds left no mark for the','attendance left no mark for the','turnout left no mark for the','sales left no mark for the','support left no mark for the','energy left no mark for the','momentum left no mark for the','attention left no mark for the','publicity left no mark for the','coverage left no mark for the','curiosity left no mark for the','anticipation left no mark for the','appetite left no mark for the','fervour left no mark for the','zeal left no mark for the','passion left no mark for the','ardour left no mark for the','eagerness left no mark for the','hunger left no mark for the','craving left no mark for the','longing left no mark for the','desire left no mark for the','hope left no mark for the','morale left no mark for the','spirit left no mark for the','vigour left no mark for the','vitality left no mark for the','liveliness left no mark for the','fanfare left no mark for the','fuss left no mark for the','noise left no mark for the','interest left no trace for the','buzz left no trace for the','hype left no trace for the','enthusiasm left no trace for the','demand left no trace for the','excitement left no trace for the','applause left no trace for the','cheers left no trace for the','crowds left no trace for the','attendance left no trace for the','turnout left no trace for the','sales left no trace for the','support left no trace for the','energy left no trace for the','momentum left no trace for the','attention left no trace for the','publicity left no trace for the','coverage left no trace for the','curiosity left no trace for the','anticipation left no trace for the','appetite left no trace for the','fervour left no trace for the','zeal left no trace for the','passion left no trace for the','ardour left no trace for the','eagerness left no trace for the','hunger left no trace for the','craving left no trace for the','longing left no trace for the','desire left no trace for the','hope left no trace for the','morale left no trace for the','spirit left no trace for the','vigour left no trace for the','vitality left no trace for the','liveliness left no trace for the','fanfare left no trace for the','fuss left no trace for the','noise left no trace for the','interest left no impression for the','buzz left no impression for the','hype left no impression for the','enthusiasm left no impression for the','demand left no impression for the','excitement left no impression for the','applause left no impression for the','cheers left no impression for the','crowds left no impression for the','attendance left no impression for the','turnout left no impression for the','sales left no impression for the','support left no impression for the','energy left no impression for the','momentum left no impression for the','attention left no impression for the','publicity left no impression for the','coverage left no impression for the','curiosity left no impression for the','anticipation left no impression for the','appetite left no impression for the','fervour left no impression for the','zeal left no impression for the','passion left no impression for the','ardour left no impression for the','eagerness left no impression for the','hunger left no impression for the','craving left no impression for the','longing left no impression for the','desire left no impression for the','hope left no impression for the','morale left no impression for the','spirit left no impression for the','vigour left no impression for the','vitality left no impression for the','liveliness left no impression for the','fanfare left no impression for the','fuss left no impression for the','noise left no impression for the','interest drew no interest for the','buzz drew no interest for the','hype drew no interest for the','enthusiasm drew no interest for the','demand drew no interest for the','excitement drew no interest for the','applause drew no interest for the','cheers drew no interest for the','crowds drew no interest for the','attendance drew no interest for the','turnout drew no interest for the','sales drew no interest for the','support drew no interest for the','energy drew no interest for the','momentum drew no interest for the','attention drew no interest for the','publicity drew no interest for the','coverage drew no interest for the','curiosity drew no interest for the','anticipation drew no interest for the','appetite drew no interest for the','fervour drew no interest for the','zeal drew no interest for the','passion drew no interest for the','ardour drew no interest for the','eagerness drew no interest for the','hunger drew no interest for the','craving drew no interest for the','longing drew no interest for the','desire drew no interest for the','hope drew no interest for the','morale drew no interest for the','spirit drew no interest for the','vigour drew no interest for the','vitality drew no interest for the','liveliness drew no interest for the','fanfare drew no interest for the','fuss drew no interest for the','noise drew no interest for the','interest drew little interest for the','buzz drew little interest for the','hype drew little interest for the','enthusiasm drew little interest for the','demand drew little interest for the','excitement drew little interest for the','applause drew little interest for the','cheers drew little interest for the','crowds drew little interest for the','attendance drew little interest for the','turnout drew little interest for the','sales drew little interest for the','support drew little interest for the','energy drew little interest for the','momentum drew little interest for the','attention drew little interest for the','publicity drew little interest for the','coverage drew little interest for the','curiosity drew little interest for the','anticipation drew little interest for the','appetite drew little interest for the','fervour drew little interest for the','zeal drew little interest for the','passion drew little interest for the','ardour drew little interest for the','eagerness drew little interest for the','hunger drew little interest for the','craving drew little interest for the','longing drew little interest for the','desire drew little interest for the','hope drew little interest for the','morale drew little interest for the','spirit drew little interest for the','vigour drew little interest for the','vitality drew little interest for the','liveliness drew little interest for the','fanfare drew little interest for the','fuss drew little interest for the','noise drew little interest for the','interest drew scant interest for the','buzz drew scant interest for the','hype drew scant interest for the','enthusiasm drew scant interest for the','demand drew scant interest for the','excitement drew scant interest for the','applause drew scant interest for the','cheers drew scant interest for the','crowds drew scant interest for the','attendance drew scant interest for the','turnout drew scant interest for the','sales drew scant interest for the','support drew scant interest for the','energy drew scant interest for the','momentum drew scant interest for the','attention drew scant interest for the','publicity drew scant interest for the','coverage drew scant interest for the','curiosity drew scant interest for the','anticipation drew scant interest for the','appetite drew scant interest for the','fervour drew scant interest for the','zeal drew scant interest for the','passion drew scant interest for the','ardour drew scant interest for the','eagerness drew scant interest for the','hunger drew scant interest for the','craving drew scant interest for the','longing drew scant interest for the','desire drew scant interest for the','hope drew scant interest for the','morale drew scant interest for the','spirit drew scant interest for the','vigour drew scant interest for the','vitality drew scant interest for the','liveliness drew scant interest for the','fanfare drew scant interest for the','fuss drew scant interest for the','noise drew scant interest for the','interest drew minimal interest for the','buzz drew minimal interest for the','hype drew minimal interest for the','enthusiasm drew minimal interest for the','demand drew minimal interest for the','excitement drew minimal interest for the','applause drew minimal interest for the','cheers drew minimal interest for the','crowds drew minimal interest for the','attendance drew minimal interest for the','turnout drew minimal interest for the','sales drew minimal interest for the','support drew minimal interest for the','energy drew minimal interest for the','momentum drew minimal interest for the','attention drew minimal interest for the','publicity drew minimal interest for the','coverage drew minimal interest for the','curiosity drew minimal interest for the','anticipation drew minimal interest for the','appetite drew minimal interest for the','fervour drew minimal interest for the','zeal drew minimal interest for the','passion drew minimal interest for the','ardour drew minimal interest for the','eagerness drew minimal interest for the','hunger drew minimal interest for the','craving drew minimal interest for the','longing drew minimal interest for the','desire drew minimal interest for the','hope drew minimal interest for the','morale drew minimal interest for the','spirit drew minimal interest for the','vigour drew minimal interest for the','vitality drew minimal interest for the','liveliness drew minimal interest for the','fanfare drew minimal interest for the','fuss drew minimal interest for the','noise drew minimal interest for the','interest attracted no interest for the','buzz attracted no interest for the','hype attracted no interest for the','enthusiasm attracted no interest for the','demand attracted no interest for the','excitement attracted no interest for the','applause attracted no interest for the','cheers attracted no interest for the','crowds attracted no interest for the','attendance attracted no interest for the','turnout attracted no interest for the','sales attracted no interest for the','support attracted no interest for the','energy attracted no interest for the','momentum attracted no interest for the','attention attracted no interest for the','publicity attracted no interest for the','coverage attracted no interest for the','curiosity attracted no interest for the','anticipation attracted no interest for the','appetite attracted no interest for the','fervour attracted no interest for the','zeal attracted no interest for the','passion attracted no interest for the','ardour attracted no interest for the','eagerness attracted no interest for the','hunger attracted no interest for the','craving attracted no interest for the','longing attracted no interest for the','desire attracted no interest for the','hope attracted no interest for the','morale attracted no interest for the','spirit attracted no interest for the','vigour attracted no interest for the','vitality attracted no interest for the','liveliness attracted no interest for the','fanfare attracted no interest for the','fuss attracted no interest for the','noise attracted no interest for the','interest attracted little interest for the','buzz attracted little interest for the','hype attracted little interest for the','enthusiasm attracted little interest for the','demand attracted little interest for the','excitement attracted little interest for the','applause attracted little interest for the','cheers attracted little interest for the','crowds attracted little interest for the','attendance attracted little interest for the','turnout attracted little interest for the','sales attracted little interest for the','support attracted little interest for the','energy attracted little interest for the','momentum attracted little interest for the','attention attracted little interest for the','publicity attracted little interest for the','coverage attracted little interest for the','curiosity attracted little interest for the','anticipation attracted little interest for the','appetite attracted little interest for the','fervour attracted little interest for the','zeal attracted little interest for the','passion attracted little interest for the','ardour attracted little interest for the','eagerness attracted little interest for the','hunger attracted little interest for the','craving attracted little interest for the','longing attracted little interest for the','desire attracted little interest for the','hope attracted little interest for the','morale attracted little interest for the','spirit attracted little interest for the','vigour attracted little interest for the','vitality attracted little interest for the','liveliness attracted little interest for the','fanfare attracted little interest for the','fuss attracted little interest for the','noise attracted little interest for the','interest generated no buzz for the','buzz generated no buzz for the','hype generated no buzz for the','enthusiasm generated no buzz for the','demand generated no buzz for the','excitement generated no buzz for the','applause generated no buzz for the','cheers generated no buzz for the','crowds generated no buzz for the','attendance generated no buzz for the','turnout generated no buzz for the','sales generated no buzz for the','support generated no buzz for the','energy generated no buzz for the','momentum generated no buzz for the','attention generated no buzz for the','publicity generated no buzz for the','coverage generated no buzz for the','curiosity generated no buzz for the','anticipation generated no buzz for the','appetite generated no buzz for the','fervour generated no buzz for the','zeal generated no buzz for the','passion generated no buzz for the','ardour generated no buzz for the','eagerness generated no buzz for the','hunger generated no buzz for the','craving generated no buzz for the','longing generated no buzz for the','desire generated no buzz for the','hope generated no buzz for the','morale generated no buzz for the','spirit generated no buzz for the','vigour generated no buzz for the','vitality generated no buzz for the','liveliness generated no buzz for the','fanfare generated no buzz for the','fuss generated no buzz for the','noise generated no buzz for the','interest generated little buzz for the','buzz generated little buzz for the','hype generated little buzz for the','enthusiasm generated little buzz for the','demand generated little buzz for the','excitement generated little buzz for the','applause generated little buzz for the','cheers generated little buzz for the','crowds generated little buzz for the','attendance generated little buzz for the','turnout generated little buzz for the','sales generated little buzz for the','support generated little buzz for the','energy generated little buzz for the','momentum generated little buzz for the','attention generated little buzz for the','publicity generated little buzz for the','coverage generated little buzz for the','curiosity generated little buzz for the','anticipation generated little buzz for the','appetite generated little buzz for the','fervour generated little buzz for the','zeal generated little buzz for the','passion generated little buzz for the','ardour generated little buzz for the','eagerness generated little buzz for the','hunger generated little buzz for the','craving generated little buzz for the','longing generated little buzz for the','desire generated little buzz for the','hope generated little buzz for the','morale generated little buzz for the','spirit generated little buzz for the','vigour generated little buzz for the','vitality generated little buzz for the','liveliness generated little buzz for the','fanfare generated little buzz for the','fuss generated little buzz for the','noise generated little buzz for the','interest created no buzz for the','buzz created no buzz for the','hype created no buzz for the','enthusiasm created no buzz for the','demand created no buzz for the','excitement created no buzz for the','applause created no buzz for the','cheers created no buzz for the','crowds created no buzz for the','attendance created no buzz for the','turnout created no buzz for the','sales created no buzz for the','support created no buzz for the','energy created no buzz for the','momentum created no buzz for the','attention created no buzz for the','publicity created no buzz for the','coverage created no buzz for the','curiosity created no buzz for the','anticipation created no buzz for the','appetite created no buzz for the','fervour created no buzz for the','zeal created no buzz for the','passion created no buzz for the','ardour created no buzz for the','eagerness created no buzz for the','hunger created no buzz for the','craving created no buzz for the','longing created no buzz for the','desire created no buzz for the','hope created no buzz for the','morale created no buzz for the','spirit created no buzz for the','vigour created no buzz for the','vitality created no buzz for the','liveliness created no buzz for the','fanfare created no buzz for the','fuss created no buzz for the','noise created no buzz for the','interest created little buzz for the','buzz created little buzz for the','hype created little buzz for the','enthusiasm created little buzz for the','demand created little buzz for the','excitement created little buzz for the','applause created little buzz for the','cheers created little buzz for the','crowds created little buzz for the','attendance created little buzz for the','turnout created little buzz for the','sales created little buzz for the','support created little buzz for the','energy created little buzz for the','momentum created little buzz for the','attention created little buzz for the','publicity created little buzz for the','coverage created little buzz for the','curiosity created little buzz for the','anticipation created little buzz for the','appetite created little buzz for the','fervour created little buzz for the','zeal created little buzz for the','passion created little buzz for the','ardour created little buzz for the','eagerness created little buzz for the','hunger created little buzz for the','craving created little buzz for the','longing created little buzz for the','desire created little buzz for the','hope created little buzz for the','morale created little buzz for the','spirit created little buzz for the','vigour created little buzz for the','vitality created little buzz for the','liveliness created little buzz for the','fanfare created little buzz for the','fuss created little buzz for the','noise created little buzz for the','interest sparked no interest for the','buzz sparked no interest for the','hype sparked no interest for the','enthusiasm sparked no interest for the','demand sparked no interest for the','excitement sparked no interest for the','applause sparked no interest for the','cheers sparked no interest for the','crowds sparked no interest for the','attendance sparked no interest for the','turnout sparked no interest for the','sales sparked no interest for the','support sparked no interest for the','energy sparked no interest for the','momentum sparked no interest for the','attention sparked no interest for the','publicity sparked no interest for the','coverage sparked no interest for the','curiosity sparked no interest for the','anticipation sparked no interest for the','appetite sparked no interest for the','fervour sparked no interest for the','zeal sparked no interest for the','passion sparked no interest for the','ardour sparked no interest for the','eagerness sparked no interest for the','hunger sparked no interest for the','craving sparked no interest for the','longing sparked no interest for the','desire sparked no interest for the','hope sparked no interest for the','morale sparked no interest for the','spirit sparked no interest for the','vigour sparked no interest for the','vitality sparked no interest for the','liveliness sparked no interest for the','fanfare sparked no interest for the','fuss sparked no interest for the','noise sparked no interest for the','interest sparked little interest for the','buzz sparked little interest for the','hype sparked little interest for the','enthusiasm sparked little interest for the','demand sparked little interest for the','excitement sparked little interest for the','applause sparked little interest for the','cheers sparked little interest for the','crowds sparked little interest for the','attendance sparked little interest for the','turnout sparked little interest for the','sales sparked little interest for the','support sparked little interest for the','energy sparked little interest for the','momentum sparked little interest for the','attention sparked little interest for the','publicity sparked little interest for the','coverage sparked little interest for the','curiosity sparked little interest for the','anticipation sparked little interest for the','appetite sparked little interest for the','fervour sparked little interest for the','zeal sparked little interest for the','passion sparked little interest for the','ardour sparked little interest for the','eagerness sparked little interest for the','hunger sparked little interest for the','craving sparked little interest for the','longing sparked little interest for the','desire sparked little interest for the','hope sparked little interest for the','morale sparked little interest for the','spirit sparked little interest for the','vigour sparked little interest for the','vitality sparked little interest for the','liveliness sparked little interest for the','fanfare sparked little interest for the','fuss sparked little interest for the','noise sparked little interest for the','interest stirred no interest for the','buzz stirred no interest for the','hype stirred no interest for the','enthusiasm stirred no interest for the','demand stirred no interest for the','excitement stirred no interest for the','applause stirred no interest for the','cheers stirred no interest for the','crowds stirred no interest for the','attendance stirred no interest for the','turnout stirred no interest for the','sales stirred no interest for the','support stirred no interest for the','energy stirred no interest for the','momentum stirred no interest for the','attention stirred no interest for the','publicity stirred no interest for the','coverage stirred no interest for the','curiosity stirred no interest for the','anticipation stirred no interest for the','appetite stirred no interest for the','fervour stirred no interest for the','zeal stirred no interest for the','passion stirred no interest for the','ardour stirred no interest for the','eagerness stirred no interest for the','hunger stirred no interest for the','craving stirred no interest for the','longing stirred no interest for the','desire stirred no interest for the','hope stirred no interest for the','morale stirred no interest for the','spirit stirred no interest for the','vigour stirred no interest for the','vitality stirred no interest for the','liveliness stirred no interest for the','fanfare stirred no interest for the','fuss stirred no interest for the','noise stirred no interest for the','interest aroused no interest for the','buzz aroused no interest for the','hype aroused no interest for the','enthusiasm aroused no interest for the','demand aroused no interest for the','excitement aroused no interest for the','applause aroused no interest for the','cheers aroused no interest for the','crowds aroused no interest for the','attendance aroused no interest for the','turnout aroused no interest for the','sales aroused no interest for the','support aroused no interest for the','energy aroused no interest for the','momentum aroused no interest for the','attention aroused no interest for the','publicity aroused no interest for the','coverage aroused no interest for the','curiosity aroused no interest for the','anticipation aroused no interest for the','appetite aroused no interest for the','fervour aroused no interest for the','zeal aroused no interest for the','passion aroused no interest for the','ardour aroused no interest for the','eagerness aroused no interest for the','hunger aroused no interest for the','craving aroused no interest for the','longing aroused no interest for the','desire aroused no interest for the','hope aroused no interest for the','morale aroused no interest for the','spirit aroused no interest for the','vigour aroused no interest for the','vitality aroused no interest for the','liveliness aroused no interest for the','fanfare aroused no interest for the','fuss aroused no interest for the','noise aroused no interest for the','interest aroused little interest for the','buzz aroused little interest for the','hype aroused little interest for the','enthusiasm aroused little interest for the','demand aroused little interest for the','excitement aroused little interest for the','applause aroused little interest for the','cheers aroused little interest for the','crowds aroused little interest for the','attendance aroused little interest for the','turnout aroused little interest for the','sales aroused little interest for the','support aroused little interest for the','energy aroused little interest for the','momentum aroused little interest for the','attention aroused little interest for the','publicity aroused little interest for the','coverage aroused little interest for the','curiosity aroused little interest for the','anticipation aroused little interest for the','appetite aroused little interest for the','fervour aroused little interest for the','zeal aroused little interest for the','passion aroused little interest for the','ardour aroused little interest for the','eagerness aroused little interest for the','hunger aroused little interest for the','craving aroused little interest for the','longing aroused little interest for the','desire aroused little interest for the','hope aroused little interest for the','morale aroused little interest for the','spirit aroused little interest for the','vigour aroused little interest for the','vitality aroused little interest for the','liveliness aroused little interest for the','fanfare aroused little interest for the','fuss aroused little interest for the','noise aroused little interest for the','half the seats were empty at the','most seats were empty at the','empty rows at the','empty chairs at the','a sparse crowd came to the','just a few came to the','few attended the','twenty attended the','only twenty attended the','just twenty came to the','twenty people came to the','interest melted into nothing for the','buzz melted into nothing for the','hype melted into nothing for the','enthusiasm melted into nothing for the','demand melted into nothing for the','excitement melted into nothing for the','applause melted into nothing for the','cheers melted into nothing for the','crowds melted into nothing for the','attendance melted into nothing for the','turnout melted into nothing for the','sales melted into nothing for the','support melted into nothing for the','energy melted into nothing for the','momentum melted into nothing for the','attention melted into nothing for the','publicity melted into nothing for the','coverage melted into nothing for the','curiosity melted into nothing for the','anticipation melted into nothing for the','appetite melted into nothing for the','fervour melted into nothing for the','zeal melted into nothing for the','passion melted into nothing for the','ardour melted into nothing for the','eagerness melted into nothing for the','hunger melted into nothing for the','craving melted into nothing for the','longing melted into nothing for the','desire melted into nothing for the','hope melted into nothing for the','morale melted into nothing for the','spirit melted into nothing for the','vigour melted into nothing for the','vitality melted into nothing for the','liveliness melted into nothing for the','fanfare melted into nothing for the','fuss melted into nothing for the','noise melted into nothing for the','interest vanished into nothing for the','buzz vanished into nothing for the','hype vanished into nothing for the','enthusiasm vanished into nothing for the','demand vanished into nothing for the','excitement vanished into nothing for the','applause vanished into nothing for the','cheers vanished into nothing for the','crowds vanished into nothing for the','attendance vanished into nothing for the','turnout vanished into nothing for the','sales vanished into nothing for the','support vanished into nothing for the','energy vanished into nothing for the','momentum vanished into nothing for the','attention vanished into nothing for the','publicity vanished into nothing for the','coverage vanished into nothing for the','curiosity vanished into nothing for the','anticipation vanished into nothing for the','appetite vanished into nothing for the','fervour vanished into nothing for the','zeal vanished into nothing for the','passion vanished into nothing for the','ardour vanished into nothing for the','eagerness vanished into nothing for the','hunger vanished into nothing for the','craving vanished into nothing for the','longing vanished into nothing for the','desire vanished into nothing for the','hope vanished into nothing for the','morale vanished into nothing for the','spirit vanished into nothing for the','vigour vanished into nothing for the','vitality vanished into nothing for the','liveliness vanished into nothing for the','fanfare vanished into nothing for the','fuss vanished into nothing for the','noise vanished into nothing for the','interest disappeared into nothing for the','buzz disappeared into nothing for the','hype disappeared into nothing for the','enthusiasm disappeared into nothing for the','demand disappeared into nothing for the','excitement disappeared into nothing for the','applause disappeared into nothing for the','cheers disappeared into nothing for the','crowds disappeared into nothing for the','attendance disappeared into nothing for the','turnout disappeared into nothing for the','sales disappeared into nothing for the','support disappeared into nothing for the','energy disappeared into nothing for the','momentum disappeared into nothing for the','attention disappeared into nothing for the','publicity disappeared into nothing for the','coverage disappeared into nothing for the','curiosity disappeared into nothing for the','anticipation disappeared into nothing for the','appetite disappeared into nothing for the','fervour disappeared into nothing for the','zeal disappeared into nothing for the','passion disappeared into nothing for the','ardour disappeared into nothing for the','eagerness disappeared into nothing for the','hunger disappeared into nothing for the','craving disappeared into nothing for the','longing disappeared into nothing for the','desire disappeared into nothing for the','hope disappeared into nothing for the','morale disappeared into nothing for the','spirit disappeared into nothing for the','vigour disappeared into nothing for the','vitality disappeared into nothing for the','liveliness disappeared into nothing for the','fanfare disappeared into nothing for the','fuss disappeared into nothing for the','noise disappeared into nothing for the','interest faded to nothing for the','buzz faded to nothing for the','hype faded to nothing for the','enthusiasm faded to nothing for the','demand faded to nothing for the','excitement faded to nothing for the','applause faded to nothing for the','cheers faded to nothing for the','crowds faded to nothing for the','attendance faded to nothing for the','turnout faded to nothing for the','sales faded to nothing for the','support faded to nothing for the','energy faded to nothing for the','momentum faded to nothing for the','attention faded to nothing for the','publicity faded to nothing for the','coverage faded to nothing for the','curiosity faded to nothing for the','anticipation faded to nothing for the','appetite faded to nothing for the','fervour faded to nothing for the','zeal faded to nothing for the','passion faded to nothing for the','ardour faded to nothing for the','eagerness faded to nothing for the','hunger faded to nothing for the','craving faded to nothing for the','longing faded to nothing for the','desire faded to nothing for the','hope faded to nothing for the','morale faded to nothing for the','spirit faded to nothing for the','vigour faded to nothing for the','vitality faded to nothing for the','liveliness faded to nothing for the','fanfare faded to nothing for the','fuss faded to nothing for the','noise faded to nothing for the','interest dwindled to nothing for the','buzz dwindled to nothing for the','hype dwindled to nothing for the','enthusiasm dwindled to nothing for the','demand dwindled to nothing for the','excitement dwindled to nothing for the','applause dwindled to nothing for the','cheers dwindled to nothing for the','crowds dwindled to nothing for the','attendance dwindled to nothing for the','turnout dwindled to nothing for the','sales dwindled to nothing for the','support dwindled to nothing for the','energy dwindled to nothing for the','momentum dwindled to nothing for the','attention dwindled to nothing for the','publicity dwindled to nothing for the','coverage dwindled to nothing for the','curiosity dwindled to nothing for the','anticipation dwindled to nothing for the','appetite dwindled to nothing for the','fervour dwindled to nothing for the','zeal dwindled to nothing for the','passion dwindled to nothing for the','ardour dwindled to nothing for the','eagerness dwindled to nothing for the','hunger dwindled to nothing for the','craving dwindled to nothing for the','longing dwindled to nothing for the','desire dwindled to nothing for the','hope dwindled to nothing for the','morale dwindled to nothing for the','spirit dwindled to nothing for the','vigour dwindled to nothing for the','vitality dwindled to nothing for the','liveliness dwindled to nothing for the','fanfare dwindled to nothing for the','fuss dwindled to nothing for the','noise dwindled to nothing for the','interest shrank to nothing for the','buzz shrank to nothing for the','hype shrank to nothing for the','enthusiasm shrank to nothing for the','demand shrank to nothing for the','excitement shrank to nothing for the','applause shrank to nothing for the','cheers shrank to nothing for the','crowds shrank to nothing for the','attendance shrank to nothing for the','turnout shrank to nothing for the','sales shrank to nothing for the','support shrank to nothing for the','energy shrank to nothing for the','momentum shrank to nothing for the','attention shrank to nothing for the','publicity shrank to nothing for the','coverage shrank to nothing for the','curiosity shrank to nothing for the','anticipation shrank to nothing for the','appetite shrank to nothing for the','fervour shrank to nothing for the','zeal shrank to nothing for the','passion shrank to nothing for the','ardour shrank to nothing for the','eagerness shrank to nothing for the','hunger shrank to nothing for the','craving shrank to nothing for the','longing shrank to nothing for the','desire shrank to nothing for the','hope shrank to nothing for the','morale shrank to nothing for the','spirit shrank to nothing for the','vigour shrank to nothing for the','vitality shrank to nothing for the','liveliness shrank to nothing for the','fanfare shrank to nothing for the','fuss shrank to nothing for the','noise shrank to nothing for the','interest withered to nothing for the','buzz withered to nothing for the','hype withered to nothing for the','enthusiasm withered to nothing for the','demand withered to nothing for the','excitement withered to nothing for the','applause withered to nothing for the','cheers withered to nothing for the','crowds withered to nothing for the','attendance withered to nothing for the','turnout withered to nothing for the','sales withered to nothing for the','support withered to nothing for the','energy withered to nothing for the','momentum withered to nothing for the','attention withered to nothing for the','publicity withered to nothing for the','coverage withered to nothing for the','curiosity withered to nothing for the','anticipation withered to nothing for the','appetite withered to nothing for the','fervour withered to nothing for the','zeal withered to nothing for the','passion withered to nothing for the','ardour withered to nothing for the','eagerness withered to nothing for the','hunger withered to nothing for the','craving withered to nothing for the','longing withered to nothing for the','desire withered to nothing for the','hope withered to nothing for the','morale withered to nothing for the','spirit withered to nothing for the','vigour withered to nothing for the','vitality withered to nothing for the','liveliness withered to nothing for the','fanfare withered to nothing for the','fuss withered to nothing for the','noise withered to nothing for the','interest crumbled to dust for the','buzz crumbled to dust for the','hype crumbled to dust for the','enthusiasm crumbled to dust for the','demand crumbled to dust for the','excitement crumbled to dust for the','applause crumbled to dust for the','cheers crumbled to dust for the','crowds crumbled to dust for the','attendance crumbled to dust for the','turnout crumbled to dust for the','sales crumbled to dust for the','support crumbled to dust for the','energy crumbled to dust for the','momentum crumbled to dust for the','attention crumbled to dust for the','publicity crumbled to dust for the','coverage crumbled to dust for the','curiosity crumbled to dust for the','anticipation crumbled to dust for the','appetite crumbled to dust for the','fervour crumbled to dust for the','zeal crumbled to dust for the','passion crumbled to dust for the','ardour crumbled to dust for the','eagerness crumbled to dust for the','hunger crumbled to dust for the','craving crumbled to dust for the','longing crumbled to dust for the','desire crumbled to dust for the','hope crumbled to dust for the','morale crumbled to dust for the','spirit crumbled to dust for the','vigour crumbled to dust for the','vitality crumbled to dust for the','liveliness crumbled to dust for the','fanfare crumbled to dust for the','fuss crumbled to dust for the','noise crumbled to dust for the','interest turned to dust for the','buzz turned to dust for the','hype turned to dust for the','enthusiasm turned to dust for the','demand turned to dust for the','excitement turned to dust for the','applause turned to dust for the','cheers turned to dust for the','crowds turned to dust for the','attendance turned to dust for the','turnout turned to dust for the','sales turned to dust for the','support turned to dust for the','energy turned to dust for the','momentum turned to dust for the','attention turned to dust for the','publicity turned to dust for the','coverage turned to dust for the','curiosity turned to dust for the','anticipation turned to dust for the','appetite turned to dust for the','fervour turned to dust for the','zeal turned to dust for the','passion turned to dust for the','ardour turned to dust for the','eagerness turned to dust for the','hunger turned to dust for the','craving turned to dust for the','longing turned to dust for the','desire turned to dust for the','hope turned to dust for the','morale turned to dust for the','spirit turned to dust for the','vigour turned to dust for the','vitality turned to dust for the','liveliness turned to dust for the','fanfare turned to dust for the','fuss turned to dust for the','noise turned to dust for the','interest gone quiet for the','buzz gone quiet for the','hype gone quiet for the','enthusiasm gone quiet for the','demand gone quiet for the','excitement gone quiet for the','applause gone quiet for the','cheers gone quiet for the','crowds gone quiet for the','attendance gone quiet for the','turnout gone quiet for the','sales gone quiet for the','support gone quiet for the','energy gone quiet for the','momentum gone quiet for the','attention gone quiet for the','publicity gone quiet for the','coverage gone quiet for the','curiosity gone quiet for the','anticipation gone quiet for the','appetite gone quiet for the','fervour gone quiet for the','zeal gone quiet for the','passion gone quiet for the','ardour gone quiet for the','eagerness gone quiet for the','hunger gone quiet for the','craving gone quiet for the','longing gone quiet for the','desire gone quiet for the','hope gone quiet for the','morale gone quiet for the','spirit gone quiet for the','vigour gone quiet for the','vitality gone quiet for the','liveliness gone quiet for the','fanfare gone quiet for the','fuss gone quiet for the','noise gone quiet for the','interest gone silent for the','buzz gone silent for the','hype gone silent for the','enthusiasm gone silent for the','demand gone silent for the','excitement gone silent for the','applause gone silent for the','cheers gone silent for the','crowds gone silent for the','attendance gone silent for the','turnout gone silent for the','sales gone silent for the','support gone silent for the','energy gone silent for the','momentum gone silent for the','attention gone silent for the','publicity gone silent for the','coverage gone silent for the','curiosity gone silent for the','anticipation gone silent for the','appetite gone silent for the','fervour gone silent for the','zeal gone silent for the','passion gone silent for the','ardour gone silent for the','eagerness gone silent for the','hunger gone silent for the','craving gone silent for the','longing gone silent for the','desire gone silent for the','hope gone silent for the','morale gone silent for the','spirit gone silent for the','vigour gone silent for the','vitality gone silent for the','liveliness gone silent for the','fanfare gone silent for the','fuss gone silent for the','noise gone silent for the','interest gone flat for the','buzz gone flat for the','hype gone flat for the','enthusiasm gone flat for the','demand gone flat for the','excitement gone flat for the','applause gone flat for the','cheers gone flat for the','crowds gone flat for the','attendance gone flat for the','turnout gone flat for the','sales gone flat for the','support gone flat for the','energy gone flat for the','momentum gone flat for the','attention gone flat for the','publicity gone flat for the','coverage gone flat for the','curiosity gone flat for the','anticipation gone flat for the','appetite gone flat for the','fervour gone flat for the','zeal gone flat for the','passion gone flat for the','ardour gone flat for the','eagerness gone flat for the','hunger gone flat for the','craving gone flat for the','longing gone flat for the','desire gone flat for the','hope gone flat for the','morale gone flat for the','spirit gone flat for the','vigour gone flat for the','vitality gone flat for the','liveliness gone flat for the','fanfare gone flat for the','fuss gone flat for the','noise gone flat for the','interest gone stale for the','buzz gone stale for the','hype gone stale for the','enthusiasm gone stale for the','demand gone stale for the','excitement gone stale for the','applause gone stale for the','cheers gone stale for the','crowds gone stale for the','attendance gone stale for the','turnout gone stale for the','sales gone stale for the','support gone stale for the','energy gone stale for the','momentum gone stale for the','attention gone stale for the','publicity gone stale for the','coverage gone stale for the','curiosity gone stale for the','anticipation gone stale for the','appetite gone stale for the','fervour gone stale for the','zeal gone stale for the','passion gone stale for the','ardour gone stale for the','eagerness gone stale for the','hunger gone stale for the','craving gone stale for the','longing gone stale for the','desire gone stale for the','hope gone stale for the','morale gone stale for the','spirit gone stale for the','vigour gone stale for the','vitality gone stale for the','liveliness gone stale for the','fanfare gone stale for the','fuss gone stale for the','noise gone stale for the','interest gone cold for the','buzz gone cold for the','hype gone cold for the','enthusiasm gone cold for the','demand gone cold for the','excitement gone cold for the','applause gone cold for the','cheers gone cold for the','crowds gone cold for the','attendance gone cold for the','turnout gone cold for the','sales gone cold for the','support gone cold for the','energy gone cold for the','momentum gone cold for the','attention gone cold for the','publicity gone cold for the','coverage gone cold for the','curiosity gone cold for the','anticipation gone cold for the','appetite gone cold for the','fervour gone cold for the','zeal gone cold for the','passion gone cold for the','ardour gone cold for the','eagerness gone cold for the','hunger gone cold for the','craving gone cold for the','longing gone cold for the','desire gone cold for the','hope gone cold for the','morale gone cold for the','spirit gone cold for the','vigour gone cold for the','vitality gone cold for the','liveliness gone cold for the','fanfare gone cold for the','fuss gone cold for the','noise gone cold for the','interest lost its spark for the','buzz lost its spark for the','hype lost its spark for the','enthusiasm lost its spark for the','demand lost its spark for the','excitement lost its spark for the','applause lost its spark for the','cheers lost its spark for the','crowds lost its spark for the','attendance lost its spark for the','turnout lost its spark for the','sales lost its spark for the','support lost its spark for the','energy lost its spark for the','momentum lost its spark for the','attention lost its spark for the','publicity lost its spark for the','coverage lost its spark for the','curiosity lost its spark for the','anticipation lost its spark for the','appetite lost its spark for the','fervour lost its spark for the','zeal lost its spark for the','passion lost its spark for the','ardour lost its spark for the','eagerness lost its spark for the','hunger lost its spark for the','craving lost its spark for the','longing lost its spark for the','desire lost its spark for the','hope lost its spark for the','morale lost its spark for the','spirit lost its spark for the','vigour lost its spark for the','vitality lost its spark for the','liveliness lost its spark for the','fanfare lost its spark for the','fuss lost its spark for the','noise lost its spark for the','interest lost its shine for the','buzz lost its shine for the','hype lost its shine for the','enthusiasm lost its shine for the','demand lost its shine for the','excitement lost its shine for the','applause lost its shine for the','cheers lost its shine for the','crowds lost its shine for the','attendance lost its shine for the','turnout lost its shine for the','sales lost its shine for the','support lost its shine for the','energy lost its shine for the','momentum lost its shine for the','attention lost its shine for the','publicity lost its shine for the','coverage lost its shine for the','curiosity lost its shine for the','anticipation lost its shine for the','appetite lost its shine for the','fervour lost its shine for the','zeal lost its shine for the','passion lost its shine for the','ardour lost its shine for the','eagerness lost its shine for the','hunger lost its shine for the','craving lost its shine for the','longing lost its shine for the','desire lost its shine for the','hope lost its shine for the','morale lost its shine for the','spirit lost its shine for the','vigour lost its shine for the','vitality lost its shine for the','liveliness lost its shine for the','fanfare lost its shine for the','fuss lost its shine for the','noise lost its shine for the','interest lost its lustre for the','buzz lost its lustre for the','hype lost its lustre for the','enthusiasm lost its lustre for the','demand lost its lustre for the','excitement lost its lustre for the','applause lost its lustre for the','cheers lost its lustre for the','crowds lost its lustre for the','attendance lost its lustre for the','turnout lost its lustre for the','sales lost its lustre for the','support lost its lustre for the','energy lost its lustre for the','momentum lost its lustre for the','attention lost its lustre for the','publicity lost its lustre for the','coverage lost its lustre for the','curiosity lost its lustre for the','anticipation lost its lustre for the','appetite lost its lustre for the','fervour lost its lustre for the','zeal lost its lustre for the','passion lost its lustre for the','ardour lost its lustre for the','eagerness lost its lustre for the','hunger lost its lustre for the','craving lost its lustre for the','longing lost its lustre for the','desire lost its lustre for the','hope lost its lustre for the','morale lost its lustre for the','spirit lost its lustre for the','vigour lost its lustre for the','vitality lost its lustre for the','liveliness lost its lustre for the','fanfare lost its lustre for the','fuss lost its lustre for the','noise lost its lustre for the','interest lost its luster for the','buzz lost its luster for the','hype lost its luster for the','enthusiasm lost its luster for the','demand lost its luster for the','excitement lost its luster for the','applause lost its luster for the','cheers lost its luster for the','crowds lost its luster for the','attendance lost its luster for the','turnout lost its luster for the','sales lost its luster for the','support lost its luster for the','energy lost its luster for the','momentum lost its luster for the','attention lost its luster for the','publicity lost its luster for the','coverage lost its luster for the','curiosity lost its luster for the','anticipation lost its luster for the','appetite lost its luster for the','fervour lost its luster for the','zeal lost its luster for the','passion lost its luster for the','ardour lost its luster for the','eagerness lost its luster for the','hunger lost its luster for the','craving lost its luster for the','longing lost its luster for the','desire lost its luster for the','hope lost its luster for the','morale lost its luster for the','spirit lost its luster for the','vigour lost its luster for the','vitality lost its luster for the','liveliness lost its luster for the','fanfare lost its luster for the','fuss lost its luster for the','noise lost its luster for the','interest lost its appeal for the','buzz lost its appeal for the','hype lost its appeal for the','enthusiasm lost its appeal for the','demand lost its appeal for the','excitement lost its appeal for the','applause lost its appeal for the','cheers lost its appeal for the','crowds lost its appeal for the','attendance lost its appeal for the','turnout lost its appeal for the','sales lost its appeal for the','support lost its appeal for the','energy lost its appeal for the','momentum lost its appeal for the','attention lost its appeal for the','publicity lost its appeal for the','coverage lost its appeal for the','curiosity lost its appeal for the','anticipation lost its appeal for the','appetite lost its appeal for the','fervour lost its appeal for the','zeal lost its appeal for the','passion lost its appeal for the','ardour lost its appeal for the','eagerness lost its appeal for the','hunger lost its appeal for the','craving lost its appeal for the','longing lost its appeal for the','desire lost its appeal for the','hope lost its appeal for the','morale lost its appeal for the','spirit lost its appeal for the','vigour lost its appeal for the','vitality lost its appeal for the','liveliness lost its appeal for the','fanfare lost its appeal for the','fuss lost its appeal for the','noise lost its appeal for the','interest lost its charm for the','buzz lost its charm for the','hype lost its charm for the','enthusiasm lost its charm for the','demand lost its charm for the','excitement lost its charm for the','applause lost its charm for the','cheers lost its charm for the','crowds lost its charm for the','attendance lost its charm for the','turnout lost its charm for the','sales lost its charm for the','support lost its charm for the','energy lost its charm for the','momentum lost its charm for the','attention lost its charm for the','publicity lost its charm for the','coverage lost its charm for the','curiosity lost its charm for the','anticipation lost its charm for the','appetite lost its charm for the','fervour lost its charm for the','zeal lost its charm for the','passion lost its charm for the','ardour lost its charm for the','eagerness lost its charm for the','hunger lost its charm for the','craving lost its charm for the','longing lost its charm for the','desire lost its charm for the','hope lost its charm for the','morale lost its charm for the','spirit lost its charm for the','vigour lost its charm for the','vitality lost its charm for the','liveliness lost its charm for the','fanfare lost its charm for the','fuss lost its charm for the','noise lost its charm for the','interest lost its magic for the','buzz lost its magic for the','hype lost its magic for the','enthusiasm lost its magic for the','demand lost its magic for the','excitement lost its magic for the','applause lost its magic for the','cheers lost its magic for the','crowds lost its magic for the','attendance lost its magic for the','turnout lost its magic for the','sales lost its magic for the','support lost its magic for the','energy lost its magic for the','momentum lost its magic for the','attention lost its magic for the','publicity lost its magic for the','coverage lost its magic for the','curiosity lost its magic for the','anticipation lost its magic for the','appetite lost its magic for the','fervour lost its magic for the','zeal lost its magic for the','passion lost its magic for the','ardour lost its magic for the','eagerness lost its magic for the','hunger lost its magic for the','craving lost its magic for the','longing lost its magic for the','desire lost its magic for the','hope lost its magic for the','morale lost its magic for the','spirit lost its magic for the','vigour lost its magic for the','vitality lost its magic for the','liveliness lost its magic for the','fanfare lost its magic for the','fuss lost its magic for the','noise lost its magic for the','interest lost its buzz for the','buzz lost its buzz for the','hype lost its buzz for the','enthusiasm lost its buzz for the','demand lost its buzz for the','excitement lost its buzz for the','applause lost its buzz for the','cheers lost its buzz for the','crowds lost its buzz for the','attendance lost its buzz for the','turnout lost its buzz for the','sales lost its buzz for the','support lost its buzz for the','energy lost its buzz for the','momentum lost its buzz for the','attention lost its buzz for the','publicity lost its buzz for the','coverage lost its buzz for the','curiosity lost its buzz for the','anticipation lost its buzz for the','appetite lost its buzz for the','fervour lost its buzz for the','zeal lost its buzz for the','passion lost its buzz for the','ardour lost its buzz for the','eagerness lost its buzz for the','hunger lost its buzz for the','craving lost its buzz for the','longing lost its buzz for the','desire lost its buzz for the','hope lost its buzz for the','morale lost its buzz for the','spirit lost its buzz for the','vigour lost its buzz for the','vitality lost its buzz for the','liveliness lost its buzz for the','fanfare lost its buzz for the','fuss lost its buzz for the','noise lost its buzz for the','interest lost its edge for the','buzz lost its edge for the','hype lost its edge for the','enthusiasm lost its edge for the','demand lost its edge for the','excitement lost its edge for the','applause lost its edge for the','cheers lost its edge for the','crowds lost its edge for the','attendance lost its edge for the','turnout lost its edge for the','sales lost its edge for the','support lost its edge for the','energy lost its edge for the','momentum lost its edge for the','attention lost its edge for the','publicity lost its edge for the','coverage lost its edge for the','curiosity lost its edge for the','anticipation lost its edge for the','appetite lost its edge for the','fervour lost its edge for the','zeal lost its edge for the','passion lost its edge for the','ardour lost its edge for the','eagerness lost its edge for the','hunger lost its edge for the','craving lost its edge for the','longing lost its edge for the','desire lost its edge for the','hope lost its edge for the','morale lost its edge for the','spirit lost its edge for the','vigour lost its edge for the','vitality lost its edge for the','liveliness lost its edge for the','fanfare lost its edge for the','fuss lost its edge for the','noise lost its edge for the','interest lost its fire for the','buzz lost its fire for the','hype lost its fire for the','enthusiasm lost its fire for the','demand lost its fire for the','excitement lost its fire for the','applause lost its fire for the','cheers lost its fire for the','crowds lost its fire for the','attendance lost its fire for the','turnout lost its fire for the','sales lost its fire for the','support lost its fire for the','energy lost its fire for the','momentum lost its fire for the','attention lost its fire for the','publicity lost its fire for the','coverage lost its fire for the','curiosity lost its fire for the','anticipation lost its fire for the','appetite lost its fire for the','fervour lost its fire for the','zeal lost its fire for the','passion lost its fire for the','ardour lost its fire for the','eagerness lost its fire for the','hunger lost its fire for the','craving lost its fire for the','longing lost its fire for the','desire lost its fire for the','hope lost its fire for the','morale lost its fire for the','spirit lost its fire for the','vigour lost its fire for the','vitality lost its fire for the','liveliness lost its fire for the','fanfare lost its fire for the','fuss lost its fire for the','noise lost its fire for the','interest lost its heat for the','buzz lost its heat for the','hype lost its heat for the','enthusiasm lost its heat for the','demand lost its heat for the','excitement lost its heat for the','applause lost its heat for the','cheers lost its heat for the','crowds lost its heat for the','attendance lost its heat for the','turnout lost its heat for the','sales lost its heat for the','support lost its heat for the','energy lost its heat for the','momentum lost its heat for the','attention lost its heat for the','publicity lost its heat for the','coverage lost its heat for the','curiosity lost its heat for the','anticipation lost its heat for the','appetite lost its heat for the','fervour lost its heat for the','zeal lost its heat for the','passion lost its heat for the','ardour lost its heat for the','eagerness lost its heat for the','hunger lost its heat for the','craving lost its heat for the','longing lost its heat for the','desire lost its heat for the','hope lost its heat for the','morale lost its heat for the','spirit lost its heat for the','vigour lost its heat for the','vitality lost its heat for the','liveliness lost its heat for the','fanfare lost its heat for the','fuss lost its heat for the','noise lost its heat for the','interest lost its glow for the','buzz lost its glow for the','hype lost its glow for the','enthusiasm lost its glow for the','demand lost its glow for the','excitement lost its glow for the','applause lost its glow for the','cheers lost its glow for the','crowds lost its glow for the','attendance lost its glow for the','turnout lost its glow for the','sales lost its glow for the','support lost its glow for the','energy lost its glow for the','momentum lost its glow for the','attention lost its glow for the','publicity lost its glow for the','coverage lost its glow for the','curiosity lost its glow for the','anticipation lost its glow for the','appetite lost its glow for the','fervour lost its glow for the','zeal lost its glow for the','passion lost its glow for the','ardour lost its glow for the','eagerness lost its glow for the','hunger lost its glow for the','craving lost its glow for the','longing lost its glow for the','desire lost its glow for the','hope lost its glow for the','morale lost its glow for the','spirit lost its glow for the','vigour lost its glow for the','vitality lost its glow for the','liveliness lost its glow for the','fanfare lost its glow for the','fuss lost its glow for the','noise lost its glow for the','the crowd was thin for the','crowd was thin for the','audience was thin for the','the crowd was sparse for the','barely a soul attended the','thirteen attended the','atmosphere was quiet at the','the atmosphere was quiet at the','just a handful came to the','interest fizzled for the','buzz fizzled for the','hype fizzled for the','enthusiasm fizzled for the','demand fizzled for the','excitement fizzled for the','applause fizzled for the','cheers fizzled for the','crowds fizzled for the','attendance fizzled for the','turnout fizzled for the','sales fizzled for the','support fizzled for the','energy fizzled for the','momentum fizzled for the','attention fizzled for the','publicity fizzled for the','coverage fizzled for the','curiosity fizzled for the','anticipation fizzled for the','appetite fizzled for the','fervour fizzled for the','fervor fizzled for the','zeal fizzled for the','passion fizzled for the','ardour fizzled for the','ardor fizzled for the','eagerness fizzled for the','keenness fizzled for the','hunger fizzled for the','thirst fizzled for the','craving fizzled for the','longing fizzled for the','yearning fizzled for the','desire fizzled for the','hope fizzled for the','expectation fizzled for the','optimism fizzled for the','confidence fizzled for the','morale fizzled for the','spirit fizzled for the','vigour fizzled for the','vigor fizzled for the','vitality fizzled for the','liveliness fizzled for the','fanfare fizzled for the','fuss fizzled for the','noise fizzled for the','talk fizzled about the','chatter fizzled about the','conversation fizzled about the','discussion fizzled about the','debate fizzled about the','gossip fizzled about the','speculation fizzled about the','rumour fizzled about the','word fizzled about the','interest died down for the','buzz died down for the','hype died down for the','enthusiasm died down for the','demand died down for the','excitement died down for the','applause died down for the','cheers died down for the','crowds died down for the','attendance died down for the','turnout died down for the','sales died down for the','support died down for the','energy died down for the','momentum died down for the','attention died down for the','publicity died down for the','coverage died down for the','curiosity died down for the','anticipation died down for the','appetite died down for the','fervour died down for the','fervor died down for the','zeal died down for the','passion died down for the','ardour died down for the','ardor died down for the','eagerness died down for the','keenness died down for the','hunger died down for the','thirst died down for the','craving died down for the','longing died down for the','yearning died down for the','desire died down for the','hope died down for the','expectation died down for the','optimism died down for the','confidence died down for the','morale died down for the','spirit died down for the','vigour died down for the','vigor died down for the','vitality died down for the','liveliness died down for the','fanfare died down for the','fuss died down for the','noise died down for the','talk died down about the','chatter died down about the','conversation died down about the','discussion died down about the','debate died down about the','gossip died down about the','speculation died down about the','rumour died down about the','word died down about the','interest cooled for the','buzz cooled for the','hype cooled for the','enthusiasm cooled for the','demand cooled for the','excitement cooled for the','applause cooled for the','cheers cooled for the','crowds cooled for the','attendance cooled for the','turnout cooled for the','sales cooled for the','support cooled for the','energy cooled for the','momentum cooled for the','attention cooled for the','publicity cooled for the','coverage cooled for the','curiosity cooled for the','anticipation cooled for the','appetite cooled for the','fervour cooled for the','fervor cooled for the','zeal cooled for the','passion cooled for the','ardour cooled for the','ardor cooled for the','eagerness cooled for the','keenness cooled for the','hunger cooled for the','thirst cooled for the','craving cooled for the','longing cooled for the','yearning cooled for the','desire cooled for the','hope cooled for the','expectation cooled for the','optimism cooled for the','confidence cooled for the','morale cooled for the','spirit cooled for the','vigour cooled for the','vigor cooled for the','vitality cooled for the','liveliness cooled for the','fanfare cooled for the','fuss cooled for the','noise cooled for the','talk cooled about the','chatter cooled about the','conversation cooled about the','discussion cooled about the','debate cooled about the','gossip cooled about the','speculation cooled about the','rumour cooled about the','word cooled about the','interest faded for the','buzz faded for the','hype faded for the','enthusiasm faded for the','demand faded for the','excitement faded for the','applause faded for the','cheers faded for the','crowds faded for the','attendance faded for the','turnout faded for the','sales faded for the','support faded for the','energy faded for the','momentum faded for the','attention faded for the','publicity faded for the','coverage faded for the','curiosity faded for the','anticipation faded for the','appetite faded for the','fervour faded for the','fervor faded for the','zeal faded for the','passion faded for the','ardour faded for the','ardor faded for the','eagerness faded for the','keenness faded for the','hunger faded for the','thirst faded for the','craving faded for the','longing faded for the','yearning faded for the','desire faded for the','hope faded for the','expectation faded for the','optimism faded for the','confidence faded for the','morale faded for the','spirit faded for the','vigour faded for the','vigor faded for the','vitality faded for the','liveliness faded for the','fanfare faded for the','fuss faded for the','noise faded for the','talk faded about the','chatter faded about the','conversation faded about the','discussion faded about the','debate faded about the','gossip faded about the','speculation faded about the','rumour faded about the','word faded about the','interest waned for the','buzz waned for the','hype waned for the','enthusiasm waned for the','demand waned for the','excitement waned for the','applause waned for the','cheers waned for the','crowds waned for the','attendance waned for the','turnout waned for the','sales waned for the','support waned for the','energy waned for the','momentum waned for the','attention waned for the','publicity waned for the','coverage waned for the','curiosity waned for the','anticipation waned for the','appetite waned for the','fervour waned for the','fervor waned for the','zeal waned for the','passion waned for the','ardour waned for the','ardor waned for the','eagerness waned for the','keenness waned for the','hunger waned for the','thirst waned for the','craving waned for the','longing waned for the','yearning waned for the','desire waned for the','hope waned for the','expectation waned for the','optimism waned for the','confidence waned for the','morale waned for the','spirit waned for the','vigour waned for the','vigor waned for the','vitality waned for the','liveliness waned for the','fanfare waned for the','fuss waned for the','noise waned for the','talk waned about the','chatter waned about the','conversation waned about the','discussion waned about the','debate waned about the','gossip waned about the','speculation waned about the','rumour waned about the','word waned about the','interest slumped for the','buzz slumped for the','hype slumped for the','enthusiasm slumped for the','demand slumped for the','excitement slumped for the','applause slumped for the','cheers slumped for the','crowds slumped for the','attendance slumped for the','turnout slumped for the','sales slumped for the','support slumped for the','energy slumped for the','momentum slumped for the','attention slumped for the','publicity slumped for the','coverage slumped for the','curiosity slumped for the','anticipation slumped for the','appetite slumped for the','fervour slumped for the','fervor slumped for the','zeal slumped for the','passion slumped for the','ardour slumped for the','ardor slumped for the','eagerness slumped for the','keenness slumped for the','hunger slumped for the','thirst slumped for the','craving slumped for the','longing slumped for the','yearning slumped for the','desire slumped for the','hope slumped for the','expectation slumped for the','optimism slumped for the','confidence slumped for the','morale slumped for the','spirit slumped for the','vigour slumped for the','vigor slumped for the','vitality slumped for the','liveliness slumped for the','fanfare slumped for the','fuss slumped for the','noise slumped for the','talk slumped about the','chatter slumped about the','conversation slumped about the','discussion slumped about the','debate slumped about the','gossip slumped about the','speculation slumped about the','rumour slumped about the','word slumped about the','interest softened for the','buzz softened for the','hype softened for the','enthusiasm softened for the','demand softened for the','excitement softened for the','applause softened for the','cheers softened for the','crowds softened for the','attendance softened for the','turnout softened for the','sales softened for the','support softened for the','energy softened for the','momentum softened for the','attention softened for the','publicity softened for the','coverage softened for the','curiosity softened for the','anticipation softened for the','appetite softened for the','fervour softened for the','fervor softened for the','zeal softened for the','passion softened for the','ardour softened for the','ardor softened for the','eagerness softened for the','keenness softened for the','hunger softened for the','thirst softened for the','craving softened for the','longing softened for the','yearning softened for the','desire softened for the','hope softened for the','expectation softened for the','optimism softened for the','confidence softened for the','morale softened for the','spirit softened for the','vigour softened for the','vigor softened for the','vitality softened for the','liveliness softened for the','fanfare softened for the','fuss softened for the','noise softened for the','talk softened about the','chatter softened about the','conversation softened about the','discussion softened about the','debate softened about the','gossip softened about the','speculation softened about the','rumour softened about the','word softened about the','interest petered away for the','buzz petered away for the','hype petered away for the','enthusiasm petered away for the','demand petered away for the','excitement petered away for the','applause petered away for the','cheers petered away for the','crowds petered away for the','attendance petered away for the','turnout petered away for the','sales petered away for the','support petered away for the','energy petered away for the','momentum petered away for the','attention petered away for the','publicity petered away for the','coverage petered away for the','curiosity petered away for the','anticipation petered away for the','appetite petered away for the','fervour petered away for the','fervor petered away for the','zeal petered away for the','passion petered away for the','ardour petered away for the','ardor petered away for the','eagerness petered away for the','keenness petered away for the','hunger petered away for the','thirst petered away for the','craving petered away for the','longing petered away for the','yearning petered away for the','desire petered away for the','hope petered away for the','expectation petered away for the','optimism petered away for the','confidence petered away for the','morale petered away for the','spirit petered away for the','vigour petered away for the','vigor petered away for the','vitality petered away for the','liveliness petered away for the','fanfare petered away for the','fuss petered away for the','noise petered away for the','talk petered away about the','chatter petered away about the','conversation petered away about the','discussion petered away about the','debate petered away about the','gossip petered away about the','speculation petered away about the','rumour petered away about the','word petered away about the','interest tailed away for the','buzz tailed away for the','hype tailed away for the','enthusiasm tailed away for the','demand tailed away for the','excitement tailed away for the','applause tailed away for the','cheers tailed away for the','crowds tailed away for the','attendance tailed away for the','turnout tailed away for the','sales tailed away for the','support tailed away for the','energy tailed away for the','momentum tailed away for the','attention tailed away for the','publicity tailed away for the','coverage tailed away for the','curiosity tailed away for the','anticipation tailed away for the','appetite tailed away for the','fervour tailed away for the','fervor tailed away for the','zeal tailed away for the','passion tailed away for the','ardour tailed away for the','ardor tailed away for the','eagerness tailed away for the','keenness tailed away for the','hunger tailed away for the','thirst tailed away for the','craving tailed away for the','longing tailed away for the','yearning tailed away for the','desire tailed away for the','hope tailed away for the','expectation tailed away for the','optimism tailed away for the','confidence tailed away for the','morale tailed away for the','spirit tailed away for the','vigour tailed away for the','vigor tailed away for the','vitality tailed away for the','liveliness tailed away for the','fanfare tailed away for the','fuss tailed away for the','noise tailed away for the','talk tailed away about the','chatter tailed away about the','conversation tailed away about the','discussion tailed away about the','debate tailed away about the','gossip tailed away about the','speculation tailed away about the','rumour tailed away about the','word tailed away about the','interest trailed away for the','buzz trailed away for the','hype trailed away for the','enthusiasm trailed away for the','demand trailed away for the','excitement trailed away for the','applause trailed away for the','cheers trailed away for the','crowds trailed away for the','attendance trailed away for the','turnout trailed away for the','sales trailed away for the','support trailed away for the','energy trailed away for the','momentum trailed away for the','attention trailed away for the','publicity trailed away for the','coverage trailed away for the','curiosity trailed away for the','anticipation trailed away for the','appetite trailed away for the','fervour trailed away for the','fervor trailed away for the','zeal trailed away for the','passion trailed away for the','ardour trailed away for the','ardor trailed away for the','eagerness trailed away for the','keenness trailed away for the','hunger trailed away for the','thirst trailed away for the','craving trailed away for the','longing trailed away for the','yearning trailed away for the','desire trailed away for the','hope trailed away for the','expectation trailed away for the','optimism trailed away for the','confidence trailed away for the','morale trailed away for the','spirit trailed away for the','vigour trailed away for the','vigor trailed away for the','vitality trailed away for the','liveliness trailed away for the','fanfare trailed away for the','fuss trailed away for the','noise trailed away for the','talk trailed away about the','chatter trailed away about the','conversation trailed away about the','discussion trailed away about the','debate trailed away about the','gossip trailed away about the','speculation trailed away about the','rumour trailed away about the','word trailed away about the','interest drifted off for the','buzz drifted off for the','hype drifted off for the','enthusiasm drifted off for the','demand drifted off for the','excitement drifted off for the','applause drifted off for the','cheers drifted off for the','crowds drifted off for the','attendance drifted off for the','turnout drifted off for the','sales drifted off for the','support drifted off for the','energy drifted off for the','momentum drifted off for the','attention drifted off for the','publicity drifted off for the','coverage drifted off for the','curiosity drifted off for the','anticipation drifted off for the','appetite drifted off for the','fervour drifted off for the','fervor drifted off for the','zeal drifted off for the','passion drifted off for the','ardour drifted off for the','ardor drifted off for the','eagerness drifted off for the','keenness drifted off for the','hunger drifted off for the','thirst drifted off for the','craving drifted off for the','longing drifted off for the','yearning drifted off for the','desire drifted off for the','hope drifted off for the','expectation drifted off for the','optimism drifted off for the','confidence drifted off for the','morale drifted off for the','spirit drifted off for the','vigour drifted off for the','vigor drifted off for the','vitality drifted off for the','liveliness drifted off for the','fanfare drifted off for the','fuss drifted off for the','noise drifted off for the','talk drifted off about the','chatter drifted off about the','conversation drifted off about the','discussion drifted off about the','debate drifted off about the','gossip drifted off about the','speculation drifted off about the','rumour drifted off about the','word drifted off about the','interest slipped off for the','buzz slipped off for the','hype slipped off for the','enthusiasm slipped off for the','demand slipped off for the','excitement slipped off for the','applause slipped off for the','cheers slipped off for the','crowds slipped off for the','attendance slipped off for the','turnout slipped off for the','sales slipped off for the','support slipped off for the','energy slipped off for the','momentum slipped off for the','attention slipped off for the','publicity slipped off for the','coverage slipped off for the','curiosity slipped off for the','anticipation slipped off for the','appetite slipped off for the','fervour slipped off for the','fervor slipped off for the','zeal slipped off for the','passion slipped off for the','ardour slipped off for the','ardor slipped off for the','eagerness slipped off for the','keenness slipped off for the','hunger slipped off for the','thirst slipped off for the','craving slipped off for the','longing slipped off for the','yearning slipped off for the','desire slipped off for the','hope slipped off for the','expectation slipped off for the','optimism slipped off for the','confidence slipped off for the','morale slipped off for the','spirit slipped off for the','vigour slipped off for the','vigor slipped off for the','vitality slipped off for the','liveliness slipped off for the','fanfare slipped off for the','fuss slipped off for the','noise slipped off for the','talk slipped off about the','chatter slipped off about the','conversation slipped off about the','discussion slipped off about the','debate slipped off about the','gossip slipped off about the','speculation slipped off about the','rumour slipped off about the','word slipped off about the','interest faded off for the','buzz faded off for the','hype faded off for the','enthusiasm faded off for the','demand faded off for the','excitement faded off for the','applause faded off for the','cheers faded off for the','crowds faded off for the','attendance faded off for the','turnout faded off for the','sales faded off for the','support faded off for the','energy faded off for the','momentum faded off for the','attention faded off for the','publicity faded off for the','coverage faded off for the','curiosity faded off for the','anticipation faded off for the','appetite faded off for the','fervour faded off for the','fervor faded off for the','zeal faded off for the','passion faded off for the','ardour faded off for the','ardor faded off for the','eagerness faded off for the','keenness faded off for the','hunger faded off for the','thirst faded off for the','craving faded off for the','longing faded off for the','yearning faded off for the','desire faded off for the','hope faded off for the','expectation faded off for the','optimism faded off for the','confidence faded off for the','morale faded off for the','spirit faded off for the','vigour faded off for the','vigor faded off for the','vitality faded off for the','liveliness faded off for the','fanfare faded off for the','fuss faded off for the','noise faded off for the','talk faded off about the','chatter faded off about the','conversation faded off about the','discussion faded off about the','debate faded off about the','gossip faded off about the','speculation faded off about the','rumour faded off about the','word faded off about the','interest died off for the','buzz died off for the','hype died off for the','enthusiasm died off for the','demand died off for the','excitement died off for the','applause died off for the','cheers died off for the','crowds died off for the','attendance died off for the','turnout died off for the','sales died off for the','support died off for the','energy died off for the','momentum died off for the','attention died off for the','publicity died off for the','coverage died off for the','curiosity died off for the','anticipation died off for the','appetite died off for the','fervour died off for the','fervor died off for the','zeal died off for the','passion died off for the','ardour died off for the','ardor died off for the','eagerness died off for the','keenness died off for the','hunger died off for the','thirst died off for the','craving died off for the','longing died off for the','yearning died off for the','desire died off for the','hope died off for the','expectation died off for the','optimism died off for the','confidence died off for the','morale died off for the','spirit died off for the','vigour died off for the','vigor died off for the','vitality died off for the','liveliness died off for the','fanfare died off for the','fuss died off for the','noise died off for the','talk died off about the','chatter died off about the','conversation died off about the','discussion died off about the','debate died off about the','gossip died off about the','speculation died off about the','rumour died off about the','word died off about the','interest melted down for the','buzz melted down for the','hype melted down for the','enthusiasm melted down for the','demand melted down for the','excitement melted down for the','applause melted down for the','cheers melted down for the','crowds melted down for the','attendance melted down for the','turnout melted down for the','sales melted down for the','support melted down for the','energy melted down for the','momentum melted down for the','attention melted down for the','publicity melted down for the','coverage melted down for the','curiosity melted down for the','anticipation melted down for the','appetite melted down for the','fervour melted down for the','fervor melted down for the','zeal melted down for the','passion melted down for the','ardour melted down for the','ardor melted down for the','eagerness melted down for the','keenness melted down for the','hunger melted down for the','thirst melted down for the','craving melted down for the','longing melted down for the','yearning melted down for the','desire melted down for the','hope melted down for the','expectation melted down for the','optimism melted down for the','confidence melted down for the','morale melted down for the','spirit melted down for the','vigour melted down for the','vigor melted down for the','vitality melted down for the','liveliness melted down for the','fanfare melted down for the','fuss melted down for the','noise melted down for the','talk melted down about the','chatter melted down about the','conversation melted down about the','discussion melted down about the','debate melted down about the','gossip melted down about the','speculation melted down about the','rumour melted down about the','word melted down about the','interest shrunk for the','buzz shrunk for the','hype shrunk for the','enthusiasm shrunk for the','demand shrunk for the','excitement shrunk for the','applause shrunk for the','cheers shrunk for the','crowds shrunk for the','attendance shrunk for the','turnout shrunk for the','sales shrunk for the','support shrunk for the','energy shrunk for the','momentum shrunk for the','attention shrunk for the','publicity shrunk for the','coverage shrunk for the','curiosity shrunk for the','anticipation shrunk for the','appetite shrunk for the','fervour shrunk for the','fervor shrunk for the','zeal shrunk for the','passion shrunk for the','ardour shrunk for the','ardor shrunk for the','eagerness shrunk for the','keenness shrunk for the','hunger shrunk for the','thirst shrunk for the','craving shrunk for the','longing shrunk for the','yearning shrunk for the','desire shrunk for the','hope shrunk for the','expectation shrunk for the','optimism shrunk for the','confidence shrunk for the','morale shrunk for the','spirit shrunk for the','vigour shrunk for the','vigor shrunk for the','vitality shrunk for the','liveliness shrunk for the','fanfare shrunk for the','fuss shrunk for the','noise shrunk for the','talk shrunk about the','chatter shrunk about the','conversation shrunk about the','discussion shrunk about the','debate shrunk about the','gossip shrunk about the','speculation shrunk about the','rumour shrunk about the','word shrunk about the','interest shriveled up for the','buzz shriveled up for the','hype shriveled up for the','enthusiasm shriveled up for the','demand shriveled up for the','excitement shriveled up for the','applause shriveled up for the','cheers shriveled up for the','crowds shriveled up for the','attendance shriveled up for the','turnout shriveled up for the','sales shriveled up for the','support shriveled up for the','energy shriveled up for the','momentum shriveled up for the','attention shriveled up for the','publicity shriveled up for the','coverage shriveled up for the','curiosity shriveled up for the','anticipation shriveled up for the','appetite shriveled up for the','fervour shriveled up for the','fervor shriveled up for the','zeal shriveled up for the','passion shriveled up for the','ardour shriveled up for the','ardor shriveled up for the','eagerness shriveled up for the','keenness shriveled up for the','hunger shriveled up for the','thirst shriveled up for the','craving shriveled up for the','longing shriveled up for the','yearning shriveled up for the','desire shriveled up for the','hope shriveled up for the','expectation shriveled up for the','optimism shriveled up for the','confidence shriveled up for the','morale shriveled up for the','spirit shriveled up for the','vigour shriveled up for the','vigor shriveled up for the','vitality shriveled up for the','liveliness shriveled up for the','fanfare shriveled up for the','fuss shriveled up for the','noise shriveled up for the','talk shriveled up about the','chatter shriveled up about the','conversation shriveled up about the','discussion shriveled up about the','debate shriveled up about the','gossip shriveled up about the','speculation shriveled up about the','rumour shriveled up about the','word shriveled up about the','interest withered away for the','buzz withered away for the','hype withered away for the','enthusiasm withered away for the','demand withered away for the','excitement withered away for the','applause withered away for the','cheers withered away for the','crowds withered away for the','attendance withered away for the','turnout withered away for the','sales withered away for the','support withered away for the','energy withered away for the','momentum withered away for the','attention withered away for the','publicity withered away for the','coverage withered away for the','curiosity withered away for the','anticipation withered away for the','appetite withered away for the','fervour withered away for the','fervor withered away for the','zeal withered away for the','passion withered away for the','ardour withered away for the','ardor withered away for the','eagerness withered away for the','keenness withered away for the','hunger withered away for the','thirst withered away for the','craving withered away for the','longing withered away for the','yearning withered away for the','desire withered away for the','hope withered away for the','expectation withered away for the','optimism withered away for the','confidence withered away for the','morale withered away for the','spirit withered away for the','vigour withered away for the','vigor withered away for the','vitality withered away for the','liveliness withered away for the','fanfare withered away for the','fuss withered away for the','noise withered away for the','talk withered away about the','chatter withered away about the','conversation withered away about the','discussion withered away about the','debate withered away about the','gossip withered away about the','speculation withered away about the','rumour withered away about the','word withered away about the','interest crumbled away for the','buzz crumbled away for the','hype crumbled away for the','enthusiasm crumbled away for the','demand crumbled away for the','excitement crumbled away for the','applause crumbled away for the','cheers crumbled away for the','crowds crumbled away for the','attendance crumbled away for the','turnout crumbled away for the','sales crumbled away for the','support crumbled away for the','energy crumbled away for the','momentum crumbled away for the','attention crumbled away for the','publicity crumbled away for the','coverage crumbled away for the','curiosity crumbled away for the','anticipation crumbled away for the','appetite crumbled away for the','fervour crumbled away for the','fervor crumbled away for the','zeal crumbled away for the','passion crumbled away for the','ardour crumbled away for the','ardor crumbled away for the','eagerness crumbled away for the','keenness crumbled away for the','hunger crumbled away for the','thirst crumbled away for the','craving crumbled away for the','longing crumbled away for the','yearning crumbled away for the','desire crumbled away for the','hope crumbled away for the','expectation crumbled away for the','optimism crumbled away for the','confidence crumbled away for the','morale crumbled away for the','spirit crumbled away for the','vigour crumbled away for the','vigor crumbled away for the','vitality crumbled away for the','liveliness crumbled away for the','fanfare crumbled away for the','fuss crumbled away for the','noise crumbled away for the','talk crumbled away about the','chatter crumbled away about the','conversation crumbled away about the','discussion crumbled away about the','debate crumbled away about the','gossip crumbled away about the','speculation crumbled away about the','rumour crumbled away about the','word crumbled away about the','interest ebbed for the','buzz ebbed for the','hype ebbed for the','enthusiasm ebbed for the','demand ebbed for the','excitement ebbed for the','applause ebbed for the','cheers ebbed for the','crowds ebbed for the','attendance ebbed for the','turnout ebbed for the','sales ebbed for the','support ebbed for the','energy ebbed for the','momentum ebbed for the','attention ebbed for the','publicity ebbed for the','coverage ebbed for the','curiosity ebbed for the','anticipation ebbed for the','appetite ebbed for the','fervour ebbed for the','fervor ebbed for the','zeal ebbed for the','passion ebbed for the','ardour ebbed for the','ardor ebbed for the','eagerness ebbed for the','keenness ebbed for the','hunger ebbed for the','thirst ebbed for the','craving ebbed for the','longing ebbed for the','yearning ebbed for the','desire ebbed for the','hope ebbed for the','expectation ebbed for the','optimism ebbed for the','confidence ebbed for the','morale ebbed for the','spirit ebbed for the','vigour ebbed for the','vigor ebbed for the','vitality ebbed for the','liveliness ebbed for the','fanfare ebbed for the','fuss ebbed for the','noise ebbed for the','talk ebbed about the','chatter ebbed about the','conversation ebbed about the','discussion ebbed about the','debate ebbed about the','gossip ebbed about the','speculation ebbed about the','rumour ebbed about the','word ebbed about the','interest dwindled for the','buzz dwindled for the','hype dwindled for the','enthusiasm dwindled for the','demand dwindled for the','excitement dwindled for the','applause dwindled for the','cheers dwindled for the','crowds dwindled for the','attendance dwindled for the','turnout dwindled for the','sales dwindled for the','support dwindled for the','energy dwindled for the','momentum dwindled for the','attention dwindled for the','publicity dwindled for the','coverage dwindled for the','curiosity dwindled for the','anticipation dwindled for the','appetite dwindled for the','fervour dwindled for the','fervor dwindled for the','zeal dwindled for the','passion dwindled for the','ardour dwindled for the','ardor dwindled for the','eagerness dwindled for the','keenness dwindled for the','hunger dwindled for the','thirst dwindled for the','craving dwindled for the','longing dwindled for the','yearning dwindled for the','desire dwindled for the','hope dwindled for the','expectation dwindled for the','optimism dwindled for the','confidence dwindled for the','morale dwindled for the','spirit dwindled for the','vigour dwindled for the','vigor dwindled for the','vitality dwindled for the','liveliness dwindled for the','fanfare dwindled for the','fuss dwindled for the','noise dwindled for the','talk dwindled about the','chatter dwindled about the','conversation dwindled about the','discussion dwindled about the','debate dwindled about the','gossip dwindled about the','speculation dwindled about the','rumour dwindled about the','word dwindled about the','interest vanished for the','buzz vanished for the','hype vanished for the','enthusiasm vanished for the','demand vanished for the','excitement vanished for the','applause vanished for the','cheers vanished for the','crowds vanished for the','attendance vanished for the','turnout vanished for the','sales vanished for the','support vanished for the','energy vanished for the','momentum vanished for the','attention vanished for the','publicity vanished for the','coverage vanished for the','curiosity vanished for the','anticipation vanished for the','appetite vanished for the','fervour vanished for the','fervor vanished for the','zeal vanished for the','passion vanished for the','ardour vanished for the','ardor vanished for the','eagerness vanished for the','keenness vanished for the','hunger vanished for the','thirst vanished for the','craving vanished for the','longing vanished for the','yearning vanished for the','desire vanished for the','hope vanished for the','expectation vanished for the','optimism vanished for the','confidence vanished for the','morale vanished for the','spirit vanished for the','vigour vanished for the','vigor vanished for the','vitality vanished for the','liveliness vanished for the','fanfare vanished for the','fuss vanished for the','noise vanished for the','talk vanished about the','chatter vanished about the','conversation vanished about the','discussion vanished about the','debate vanished about the','gossip vanished about the','speculation vanished about the','rumour vanished about the','word vanished about the','interest subsided for the','buzz subsided for the','hype subsided for the','enthusiasm subsided for the','demand subsided for the','excitement subsided for the','applause subsided for the','cheers subsided for the','crowds subsided for the','attendance subsided for the','turnout subsided for the','sales subsided for the','support subsided for the','energy subsided for the','momentum subsided for the','attention subsided for the','publicity subsided for the','coverage subsided for the','curiosity subsided for the','anticipation subsided for the','appetite subsided for the','fervour subsided for the','fervor subsided for the','zeal subsided for the','passion subsided for the','ardour subsided for the','ardor subsided for the','eagerness subsided for the','keenness subsided for the','hunger subsided for the','thirst subsided for the','craving subsided for the','longing subsided for the','yearning subsided for the','desire subsided for the','hope subsided for the','expectation subsided for the','optimism subsided for the','confidence subsided for the','morale subsided for the','spirit subsided for the','vigour subsided for the','vigor subsided for the','vitality subsided for the','liveliness subsided for the','fanfare subsided for the','fuss subsided for the','noise subsided for the','talk subsided about the','chatter subsided about the','conversation subsided about the','discussion subsided about the','debate subsided about the','gossip subsided about the','speculation subsided about the','rumour subsided about the','word subsided about the','interest declined for the','buzz declined for the','hype declined for the','enthusiasm declined for the','demand declined for the','excitement declined for the','applause declined for the','cheers declined for the','crowds declined for the','attendance declined for the','turnout declined for the','sales declined for the','support declined for the','energy declined for the','momentum declined for the','attention declined for the','publicity declined for the','coverage declined for the','curiosity declined for the','anticipation declined for the','appetite declined for the','fervour declined for the','fervor declined for the','zeal declined for the','passion declined for the','ardour declined for the','ardor declined for the','eagerness declined for the','keenness declined for the','hunger declined for the','thirst declined for the','craving declined for the','longing declined for the','yearning declined for the','desire declined for the','hope declined for the','expectation declined for the','optimism declined for the','confidence declined for the','morale declined for the','spirit declined for the','vigour declined for the','vigor declined for the','vitality declined for the','liveliness declined for the','fanfare declined for the','fuss declined for the','noise declined for the','talk declined about the','chatter declined about the','conversation declined about the','discussion declined about the','debate declined about the','gossip declined about the','speculation declined about the','rumour declined about the','word declined about the','interest diminished for the','buzz diminished for the','hype diminished for the','enthusiasm diminished for the','demand diminished for the','excitement diminished for the','applause diminished for the','cheers diminished for the','crowds diminished for the','attendance diminished for the','turnout diminished for the','sales diminished for the','support diminished for the','energy diminished for the','momentum diminished for the','attention diminished for the','publicity diminished for the','coverage diminished for the','curiosity diminished for the','anticipation diminished for the','appetite diminished for the','fervour diminished for the','fervor diminished for the','zeal diminished for the','passion diminished for the','ardour diminished for the','ardor diminished for the','eagerness diminished for the','keenness diminished for the','hunger diminished for the','thirst diminished for the','craving diminished for the','longing diminished for the','yearning diminished for the','desire diminished for the','hope diminished for the','expectation diminished for the','optimism diminished for the','confidence diminished for the','morale diminished for the','spirit diminished for the','vigour diminished for the','vigor diminished for the','vitality diminished for the','liveliness diminished for the','fanfare diminished for the','fuss diminished for the','noise diminished for the','talk diminished about the','chatter diminished about the','conversation diminished about the','discussion diminished about the','debate diminished about the','gossip diminished about the','speculation diminished about the','rumour diminished about the','word diminished about the','interest dropped for the','buzz dropped for the','hype dropped for the','enthusiasm dropped for the','demand dropped for the','excitement dropped for the','applause dropped for the','cheers dropped for the','crowds dropped for the','attendance dropped for the','turnout dropped for the','sales dropped for the','support dropped for the','energy dropped for the','momentum dropped for the','attention dropped for the','publicity dropped for the','coverage dropped for the','curiosity dropped for the','anticipation dropped for the','appetite dropped for the','fervour dropped for the','fervor dropped for the','zeal dropped for the','passion dropped for the','ardour dropped for the','ardor dropped for the','eagerness dropped for the','keenness dropped for the','hunger dropped for the','thirst dropped for the','craving dropped for the','longing dropped for the','yearning dropped for the','desire dropped for the','hope dropped for the','expectation dropped for the','optimism dropped for the','confidence dropped for the','morale dropped for the','spirit dropped for the','vigour dropped for the','vigor dropped for the','vitality dropped for the','liveliness dropped for the','fanfare dropped for the','fuss dropped for the','noise dropped for the','talk dropped about the','chatter dropped about the','conversation dropped about the','discussion dropped about the','debate dropped about the','gossip dropped about the','speculation dropped about the','rumour dropped about the','word dropped about the','interest fell for the','buzz fell for the','hype fell for the','enthusiasm fell for the','demand fell for the','excitement fell for the','applause fell for the','cheers fell for the','crowds fell for the','attendance fell for the','turnout fell for the','sales fell for the','support fell for the','energy fell for the','momentum fell for the','attention fell for the','publicity fell for the','coverage fell for the','curiosity fell for the','anticipation fell for the','appetite fell for the','fervour fell for the','fervor fell for the','zeal fell for the','passion fell for the','ardour fell for the','ardor fell for the','eagerness fell for the','keenness fell for the','hunger fell for the','thirst fell for the','craving fell for the','longing fell for the','yearning fell for the','desire fell for the','hope fell for the','expectation fell for the','optimism fell for the','confidence fell for the','morale fell for the','spirit fell for the','vigour fell for the','vigor fell for the','vitality fell for the','liveliness fell for the','fanfare fell for the','fuss fell for the','noise fell for the','talk fell about the','chatter fell about the','conversation fell about the','discussion fell about the','debate fell about the','gossip fell about the','speculation fell about the','rumour fell about the','word fell about the','interest tapered off for the','buzz tapered off for the','hype tapered off for the','enthusiasm tapered off for the','demand tapered off for the','excitement tapered off for the','applause tapered off for the','cheers tapered off for the','crowds tapered off for the','attendance tapered off for the','turnout tapered off for the','sales tapered off for the','support tapered off for the','energy tapered off for the','momentum tapered off for the','attention tapered off for the','publicity tapered off for the','coverage tapered off for the','curiosity tapered off for the','anticipation tapered off for the','appetite tapered off for the','fervour tapered off for the','fervor tapered off for the','zeal tapered off for the','passion tapered off for the','ardour tapered off for the','ardor tapered off for the','eagerness tapered off for the','keenness tapered off for the','hunger tapered off for the','thirst tapered off for the','craving tapered off for the','longing tapered off for the','yearning tapered off for the','desire tapered off for the','hope tapered off for the','expectation tapered off for the','optimism tapered off for the','confidence tapered off for the','morale tapered off for the','spirit tapered off for the','vigour tapered off for the','vigor tapered off for the','vitality tapered off for the','liveliness tapered off for the','fanfare tapered off for the','fuss tapered off for the','noise tapered off for the','talk tapered off about the','chatter tapered off about the','conversation tapered off about the','discussion tapered off about the','debate tapered off about the','gossip tapered off about the','speculation tapered off about the','rumour tapered off about the','word tapered off about the','interest petered out for the','buzz petered out for the','hype petered out for the','enthusiasm petered out for the','demand petered out for the','excitement petered out for the','applause petered out for the','cheers petered out for the','crowds petered out for the','attendance petered out for the','turnout petered out for the','sales petered out for the','support petered out for the','energy petered out for the','momentum petered out for the','attention petered out for the','publicity petered out for the','coverage petered out for the','curiosity petered out for the','anticipation petered out for the','appetite petered out for the','fervour petered out for the','fervor petered out for the','zeal petered out for the','passion petered out for the','ardour petered out for the','ardor petered out for the','eagerness petered out for the','keenness petered out for the','hunger petered out for the','thirst petered out for the','craving petered out for the','longing petered out for the','yearning petered out for the','desire petered out for the','hope petered out for the','expectation petered out for the','optimism petered out for the','confidence petered out for the','morale petered out for the','spirit petered out for the','vigour petered out for the','vigor petered out for the','vitality petered out for the','liveliness petered out for the','fanfare petered out for the','fuss petered out for the','noise petered out for the','talk petered out about the','chatter petered out about the','conversation petered out about the','discussion petered out about the','debate petered out about the','gossip petered out about the','speculation petered out about the','rumour petered out about the','word petered out about the','interest dried up for the','buzz dried up for the','hype dried up for the','enthusiasm dried up for the','demand dried up for the','excitement dried up for the','applause dried up for the','cheers dried up for the','crowds dried up for the','attendance dried up for the','turnout dried up for the','sales dried up for the','support dried up for the','energy dried up for the','momentum dried up for the','attention dried up for the','publicity dried up for the','coverage dried up for the','curiosity dried up for the','anticipation dried up for the','appetite dried up for the','fervour dried up for the','fervor dried up for the','zeal dried up for the','passion dried up for the','ardour dried up for the','ardor dried up for the','eagerness dried up for the','keenness dried up for the','hunger dried up for the','thirst dried up for the','craving dried up for the','longing dried up for the','yearning dried up for the','desire dried up for the','hope dried up for the','expectation dried up for the','optimism dried up for the','confidence dried up for the','morale dried up for the','spirit dried up for the','vigour dried up for the','vigor dried up for the','vitality dried up for the','liveliness dried up for the','fanfare dried up for the','fuss dried up for the','noise dried up for the','talk dried up about the','chatter dried up about the','conversation dried up about the','discussion dried up about the','debate dried up about the','gossip dried up about the','speculation dried up about the','rumour dried up about the','word dried up about the','interest disappeared for the','buzz disappeared for the','hype disappeared for the','enthusiasm disappeared for the','demand disappeared for the','excitement disappeared for the','applause disappeared for the','cheers disappeared for the','crowds disappeared for the','attendance disappeared for the','turnout disappeared for the','sales disappeared for the','support disappeared for the','energy disappeared for the','momentum disappeared for the','attention disappeared for the','publicity disappeared for the','coverage disappeared for the','curiosity disappeared for the','anticipation disappeared for the','appetite disappeared for the','fervour disappeared for the','fervor disappeared for the','zeal disappeared for the','passion disappeared for the','ardour disappeared for the','ardor disappeared for the','eagerness disappeared for the','keenness disappeared for the','hunger disappeared for the','thirst disappeared for the','craving disappeared for the','longing disappeared for the','yearning disappeared for the','desire disappeared for the','hope disappeared for the','expectation disappeared for the','optimism disappeared for the','confidence disappeared for the','morale disappeared for the','spirit disappeared for the','vigour disappeared for the','vigor disappeared for the','vitality disappeared for the','liveliness disappeared for the','fanfare disappeared for the','fuss disappeared for the','noise disappeared for the','talk disappeared about the','chatter disappeared about the','conversation disappeared about the','discussion disappeared about the','debate disappeared about the','gossip disappeared about the','speculation disappeared about the','rumour disappeared about the','word disappeared about the','interest thinned for the','buzz thinned for the','hype thinned for the','enthusiasm thinned for the','demand thinned for the','excitement thinned for the','applause thinned for the','cheers thinned for the','crowds thinned for the','attendance thinned for the','turnout thinned for the','sales thinned for the','support thinned for the','energy thinned for the','momentum thinned for the','attention thinned for the','publicity thinned for the','coverage thinned for the','curiosity thinned for the','anticipation thinned for the','appetite thinned for the','fervour thinned for the','fervor thinned for the','zeal thinned for the','passion thinned for the','ardour thinned for the','ardor thinned for the','eagerness thinned for the','keenness thinned for the','hunger thinned for the','thirst thinned for the','craving thinned for the','longing thinned for the','yearning thinned for the','desire thinned for the','hope thinned for the','expectation thinned for the','optimism thinned for the','confidence thinned for the','morale thinned for the','spirit thinned for the','vigour thinned for the','vigor thinned for the','vitality thinned for the','liveliness thinned for the','fanfare thinned for the','fuss thinned for the','noise thinned for the','talk thinned about the','chatter thinned about the','conversation thinned about the','discussion thinned about the','debate thinned about the','gossip thinned about the','speculation thinned about the','rumour thinned about the','word thinned about the','interest sagged for the','buzz sagged for the','hype sagged for the','enthusiasm sagged for the','demand sagged for the','excitement sagged for the','applause sagged for the','cheers sagged for the','crowds sagged for the','attendance sagged for the','turnout sagged for the','sales sagged for the','support sagged for the','energy sagged for the','momentum sagged for the','attention sagged for the','publicity sagged for the','coverage sagged for the','curiosity sagged for the','anticipation sagged for the','appetite sagged for the','fervour sagged for the','fervor sagged for the','zeal sagged for the','passion sagged for the','ardour sagged for the','ardor sagged for the','eagerness sagged for the','keenness sagged for the','hunger sagged for the','thirst sagged for the','craving sagged for the','longing sagged for the','yearning sagged for the','desire sagged for the','hope sagged for the','expectation sagged for the','optimism sagged for the','confidence sagged for the','morale sagged for the','spirit sagged for the','vigour sagged for the','vigor sagged for the','vitality sagged for the','liveliness sagged for the','fanfare sagged for the','fuss sagged for the','noise sagged for the','talk sagged about the','chatter sagged about the','conversation sagged about the','discussion sagged about the','debate sagged about the','gossip sagged about the','speculation sagged about the','rumour sagged about the','word sagged about the','interest plunged for the','buzz plunged for the','hype plunged for the','enthusiasm plunged for the','demand plunged for the','excitement plunged for the','applause plunged for the','cheers plunged for the','crowds plunged for the','attendance plunged for the','turnout plunged for the','sales plunged for the','support plunged for the','energy plunged for the','momentum plunged for the','attention plunged for the','publicity plunged for the','coverage plunged for the','curiosity plunged for the','anticipation plunged for the','appetite plunged for the','fervour plunged for the','fervor plunged for the','zeal plunged for the','passion plunged for the','ardour plunged for the','ardor plunged for the','eagerness plunged for the','keenness plunged for the','hunger plunged for the','thirst plunged for the','craving plunged for the','longing plunged for the','yearning plunged for the','desire plunged for the','hope plunged for the','expectation plunged for the','optimism plunged for the','confidence plunged for the','morale plunged for the','spirit plunged for the','vigour plunged for the','vigor plunged for the','vitality plunged for the','liveliness plunged for the','fanfare plunged for the','fuss plunged for the','noise plunged for the','talk plunged about the','chatter plunged about the','conversation plunged about the','discussion plunged about the','debate plunged about the','gossip plunged about the','speculation plunged about the','rumour plunged about the','word plunged about the','interest collapsed for the','buzz collapsed for the','hype collapsed for the','enthusiasm collapsed for the','demand collapsed for the','excitement collapsed for the','applause collapsed for the','cheers collapsed for the','crowds collapsed for the','attendance collapsed for the','turnout collapsed for the','sales collapsed for the','support collapsed for the','energy collapsed for the','momentum collapsed for the','attention collapsed for the','publicity collapsed for the','coverage collapsed for the','curiosity collapsed for the','anticipation collapsed for the','appetite collapsed for the','fervour collapsed for the','fervor collapsed for the','zeal collapsed for the','passion collapsed for the','ardour collapsed for the','ardor collapsed for the','eagerness collapsed for the','keenness collapsed for the','hunger collapsed for the','thirst collapsed for the','craving collapsed for the','longing collapsed for the','yearning collapsed for the','desire collapsed for the','hope collapsed for the','expectation collapsed for the','optimism collapsed for the','confidence collapsed for the','morale collapsed for the','spirit collapsed for the','vigour collapsed for the','vigor collapsed for the','vitality collapsed for the','liveliness collapsed for the','fanfare collapsed for the','fuss collapsed for the','noise collapsed for the','talk collapsed about the','chatter collapsed about the','conversation collapsed about the','discussion collapsed about the','debate collapsed about the','gossip collapsed about the','speculation collapsed about the','rumour collapsed about the','word collapsed about the','interest eased for the','buzz eased for the','hype eased for the','enthusiasm eased for the','demand eased for the','excitement eased for the','applause eased for the','cheers eased for the','crowds eased for the','attendance eased for the','turnout eased for the','sales eased for the','support eased for the','energy eased for the','momentum eased for the','attention eased for the','publicity eased for the','coverage eased for the','curiosity eased for the','anticipation eased for the','appetite eased for the','fervour eased for the','fervor eased for the','zeal eased for the','passion eased for the','ardour eased for the','ardor eased for the','eagerness eased for the','keenness eased for the','hunger eased for the','thirst eased for the','craving eased for the','longing eased for the','yearning eased for the','desire eased for the','hope eased for the','expectation eased for the','optimism eased for the','confidence eased for the','morale eased for the','spirit eased for the','vigour eased for the','vigor eased for the','vitality eased for the','liveliness eased for the','fanfare eased for the','fuss eased for the','noise eased for the','talk eased about the','chatter eased about the','conversation eased about the','discussion eased about the','debate eased about the','gossip eased about the','speculation eased about the','rumour eased about the','word eased about the','rows were empty at the','only a handful showed for the','barely anyone showed for the','the room felt empty at the','it felt deserted at the','only twenty came to the','interest fizzled for the','buzz fizzled for the','hype fizzled for the','enthusiasm fizzled for the','demand fizzled for the','excitement fizzled for the','applause fizzled for the','cheers fizzled for the','crowds fizzled for the','attendance fizzled for the','turnout fizzled for the','sales fizzled for the','support fizzled for the','energy fizzled for the','momentum fizzled for the','attention fizzled for the','publicity fizzled for the','coverage fizzled for the','curiosity fizzled for the','anticipation fizzled for the','appetite fizzled for the','fervour fizzled for the','fervor fizzled for the','zeal fizzled for the','passion fizzled for the','ardour fizzled for the','ardor fizzled for the','eagerness fizzled for the','keenness fizzled for the','hunger fizzled for the','thirst fizzled for the','craving fizzled for the','longing fizzled for the','yearning fizzled for the','desire fizzled for the','hope fizzled for the','expectation fizzled for the','optimism fizzled for the','confidence fizzled for the','morale fizzled for the','spirit fizzled for the','vigour fizzled for the','vigor fizzled for the','vitality fizzled for the','liveliness fizzled for the','interest died down for the','buzz died down for the','hype died down for the','enthusiasm died down for the','demand died down for the','excitement died down for the','applause died down for the','cheers died down for the','crowds died down for the','attendance died down for the','turnout died down for the','sales died down for the','support died down for the','energy died down for the','momentum died down for the','attention died down for the','publicity died down for the','coverage died down for the','curiosity died down for the','anticipation died down for the','appetite died down for the','fervour died down for the','fervor died down for the','zeal died down for the','passion died down for the','ardour died down for the','ardor died down for the','eagerness died down for the','keenness died down for the','hunger died down for the','thirst died down for the','craving died down for the','longing died down for the','yearning died down for the','desire died down for the','hope died down for the','expectation died down for the','optimism died down for the','confidence died down for the','morale died down for the','spirit died down for the','vigour died down for the','vigor died down for the','vitality died down for the','liveliness died down for the','interest cooled for the','buzz cooled for the','hype cooled for the','enthusiasm cooled for the','demand cooled for the','excitement cooled for the','applause cooled for the','cheers cooled for the','crowds cooled for the','attendance cooled for the','turnout cooled for the','sales cooled for the','support cooled for the','energy cooled for the','momentum cooled for the','attention cooled for the','publicity cooled for the','coverage cooled for the','curiosity cooled for the','anticipation cooled for the','appetite cooled for the','fervour cooled for the','fervor cooled for the','zeal cooled for the','passion cooled for the','ardour cooled for the','ardor cooled for the','eagerness cooled for the','keenness cooled for the','hunger cooled for the','thirst cooled for the','craving cooled for the','longing cooled for the','yearning cooled for the','desire cooled for the','hope cooled for the','expectation cooled for the','optimism cooled for the','confidence cooled for the','morale cooled for the','spirit cooled for the','vigour cooled for the','vigor cooled for the','vitality cooled for the','liveliness cooled for the','interest faded for the','buzz faded for the','hype faded for the','enthusiasm faded for the','demand faded for the','excitement faded for the','applause faded for the','cheers faded for the','crowds faded for the','attendance faded for the','turnout faded for the','sales faded for the','support faded for the','energy faded for the','momentum faded for the','attention faded for the','publicity faded for the','coverage faded for the','curiosity faded for the','anticipation faded for the','appetite faded for the','fervour faded for the','fervor faded for the','zeal faded for the','passion faded for the','ardour faded for the','ardor faded for the','eagerness faded for the','keenness faded for the','hunger faded for the','thirst faded for the','craving faded for the','longing faded for the','yearning faded for the','desire faded for the','hope faded for the','expectation faded for the','optimism faded for the','confidence faded for the','morale faded for the','spirit faded for the','vigour faded for the','vigor faded for the','vitality faded for the','liveliness faded for the','interest waned for the','buzz waned for the','hype waned for the','enthusiasm waned for the','demand waned for the','excitement waned for the','applause waned for the','cheers waned for the','crowds waned for the','attendance waned for the','turnout waned for the','sales waned for the','support waned for the','energy waned for the','momentum waned for the','attention waned for the','publicity waned for the','coverage waned for the','curiosity waned for the','anticipation waned for the','appetite waned for the','fervour waned for the','fervor waned for the','zeal waned for the','passion waned for the','ardour waned for the','ardor waned for the','eagerness waned for the','keenness waned for the','hunger waned for the','thirst waned for the','craving waned for the','longing waned for the','yearning waned for the','desire waned for the','hope waned for the','expectation waned for the','optimism waned for the','confidence waned for the','morale waned for the','spirit waned for the','vigour waned for the','vigor waned for the','vitality waned for the','liveliness waned for the','interest slumped for the','buzz slumped for the','hype slumped for the','enthusiasm slumped for the','demand slumped for the','excitement slumped for the','applause slumped for the','cheers slumped for the','crowds slumped for the','attendance slumped for the','turnout slumped for the','sales slumped for the','support slumped for the','energy slumped for the','momentum slumped for the','attention slumped for the','publicity slumped for the','coverage slumped for the','curiosity slumped for the','anticipation slumped for the','appetite slumped for the','fervour slumped for the','fervor slumped for the','zeal slumped for the','passion slumped for the','ardour slumped for the','ardor slumped for the','eagerness slumped for the','keenness slumped for the','hunger slumped for the','thirst slumped for the','craving slumped for the','longing slumped for the','yearning slumped for the','desire slumped for the','hope slumped for the','expectation slumped for the','optimism slumped for the','confidence slumped for the','morale slumped for the','spirit slumped for the','vigour slumped for the','vigor slumped for the','vitality slumped for the','liveliness slumped for the','interest softened for the','buzz softened for the','hype softened for the','enthusiasm softened for the','demand softened for the','excitement softened for the','applause softened for the','cheers softened for the','crowds softened for the','attendance softened for the','turnout softened for the','sales softened for the','support softened for the','energy softened for the','momentum softened for the','attention softened for the','publicity softened for the','coverage softened for the','curiosity softened for the','anticipation softened for the','appetite softened for the','fervour softened for the','fervor softened for the','zeal softened for the','passion softened for the','ardour softened for the','ardor softened for the','eagerness softened for the','keenness softened for the','hunger softened for the','thirst softened for the','craving softened for the','longing softened for the','yearning softened for the','desire softened for the','hope softened for the','expectation softened for the','optimism softened for the','confidence softened for the','morale softened for the','spirit softened for the','vigour softened for the','vigor softened for the','vitality softened for the','liveliness softened for the','interest dwindled away for the','buzz dwindled away for the','hype dwindled away for the','enthusiasm dwindled away for the','demand dwindled away for the','excitement dwindled away for the','applause dwindled away for the','cheers dwindled away for the','crowds dwindled away for the','attendance dwindled away for the','turnout dwindled away for the','sales dwindled away for the','support dwindled away for the','energy dwindled away for the','momentum dwindled away for the','attention dwindled away for the','publicity dwindled away for the','coverage dwindled away for the','curiosity dwindled away for the','anticipation dwindled away for the','appetite dwindled away for the','fervour dwindled away for the','fervor dwindled away for the','zeal dwindled away for the','passion dwindled away for the','ardour dwindled away for the','ardor dwindled away for the','eagerness dwindled away for the','keenness dwindled away for the','hunger dwindled away for the','thirst dwindled away for the','craving dwindled away for the','longing dwindled away for the','yearning dwindled away for the','desire dwindled away for the','hope dwindled away for the','expectation dwindled away for the','optimism dwindled away for the','confidence dwindled away for the','morale dwindled away for the','spirit dwindled away for the','vigour dwindled away for the','vigor dwindled away for the','vitality dwindled away for the','liveliness dwindled away for the','interest faded out for the','buzz faded out for the','hype faded out for the','enthusiasm faded out for the','demand faded out for the','excitement faded out for the','applause faded out for the','cheers faded out for the','crowds faded out for the','attendance faded out for the','turnout faded out for the','sales faded out for the','support faded out for the','energy faded out for the','momentum faded out for the','attention faded out for the','publicity faded out for the','coverage faded out for the','curiosity faded out for the','anticipation faded out for the','appetite faded out for the','fervour faded out for the','fervor faded out for the','zeal faded out for the','passion faded out for the','ardour faded out for the','ardor faded out for the','eagerness faded out for the','keenness faded out for the','hunger faded out for the','thirst faded out for the','craving faded out for the','longing faded out for the','yearning faded out for the','desire faded out for the','hope faded out for the','expectation faded out for the','optimism faded out for the','confidence faded out for the','morale faded out for the','spirit faded out for the','vigour faded out for the','vigor faded out for the','vitality faded out for the','liveliness faded out for the','interest burnt out for the','buzz burnt out for the','hype burnt out for the','enthusiasm burnt out for the','demand burnt out for the','excitement burnt out for the','applause burnt out for the','cheers burnt out for the','crowds burnt out for the','attendance burnt out for the','turnout burnt out for the','sales burnt out for the','support burnt out for the','energy burnt out for the','momentum burnt out for the','attention burnt out for the','publicity burnt out for the','coverage burnt out for the','curiosity burnt out for the','anticipation burnt out for the','appetite burnt out for the','fervour burnt out for the','fervor burnt out for the','zeal burnt out for the','passion burnt out for the','ardour burnt out for the','ardor burnt out for the','eagerness burnt out for the','keenness burnt out for the','hunger burnt out for the','thirst burnt out for the','craving burnt out for the','longing burnt out for the','yearning burnt out for the','desire burnt out for the','hope burnt out for the','expectation burnt out for the','optimism burnt out for the','confidence burnt out for the','morale burnt out for the','spirit burnt out for the','vigour burnt out for the','vigor burnt out for the','vitality burnt out for the','liveliness burnt out for the','interest burned away for the','buzz burned away for the','hype burned away for the','enthusiasm burned away for the','demand burned away for the','excitement burned away for the','applause burned away for the','cheers burned away for the','crowds burned away for the','attendance burned away for the','turnout burned away for the','sales burned away for the','support burned away for the','energy burned away for the','momentum burned away for the','attention burned away for the','publicity burned away for the','coverage burned away for the','curiosity burned away for the','anticipation burned away for the','appetite burned away for the','fervour burned away for the','fervor burned away for the','zeal burned away for the','passion burned away for the','ardour burned away for the','ardor burned away for the','eagerness burned away for the','keenness burned away for the','hunger burned away for the','thirst burned away for the','craving burned away for the','longing burned away for the','yearning burned away for the','desire burned away for the','hope burned away for the','expectation burned away for the','optimism burned away for the','confidence burned away for the','morale burned away for the','spirit burned away for the','vigour burned away for the','vigor burned away for the','vitality burned away for the','liveliness burned away for the','interest melted for the','buzz melted for the','hype melted for the','enthusiasm melted for the','demand melted for the','excitement melted for the','applause melted for the','cheers melted for the','crowds melted for the','attendance melted for the','turnout melted for the','sales melted for the','support melted for the','energy melted for the','momentum melted for the','attention melted for the','publicity melted for the','coverage melted for the','curiosity melted for the','anticipation melted for the','appetite melted for the','fervour melted for the','fervor melted for the','zeal melted for the','passion melted for the','ardour melted for the','ardor melted for the','eagerness melted for the','keenness melted for the','hunger melted for the','thirst melted for the','craving melted for the','longing melted for the','yearning melted for the','desire melted for the','hope melted for the','expectation melted for the','optimism melted for the','confidence melted for the','morale melted for the','spirit melted for the','vigour melted for the','vigor melted for the','vitality melted for the','liveliness melted for the','interest dissolved for the','buzz dissolved for the','hype dissolved for the','enthusiasm dissolved for the','demand dissolved for the','excitement dissolved for the','applause dissolved for the','cheers dissolved for the','crowds dissolved for the','attendance dissolved for the','turnout dissolved for the','sales dissolved for the','support dissolved for the','energy dissolved for the','momentum dissolved for the','attention dissolved for the','publicity dissolved for the','coverage dissolved for the','curiosity dissolved for the','anticipation dissolved for the','appetite dissolved for the','fervour dissolved for the','fervor dissolved for the','zeal dissolved for the','passion dissolved for the','ardour dissolved for the','ardor dissolved for the','eagerness dissolved for the','keenness dissolved for the','hunger dissolved for the','thirst dissolved for the','craving dissolved for the','longing dissolved for the','yearning dissolved for the','desire dissolved for the','hope dissolved for the','expectation dissolved for the','optimism dissolved for the','confidence dissolved for the','morale dissolved for the','spirit dissolved for the','vigour dissolved for the','vigor dissolved for the','vitality dissolved for the','liveliness dissolved for the','interest dispersed for the','buzz dispersed for the','hype dispersed for the','enthusiasm dispersed for the','demand dispersed for the','excitement dispersed for the','applause dispersed for the','cheers dispersed for the','crowds dispersed for the','attendance dispersed for the','turnout dispersed for the','sales dispersed for the','support dispersed for the','energy dispersed for the','momentum dispersed for the','attention dispersed for the','publicity dispersed for the','coverage dispersed for the','curiosity dispersed for the','anticipation dispersed for the','appetite dispersed for the','fervour dispersed for the','fervor dispersed for the','zeal dispersed for the','passion dispersed for the','ardour dispersed for the','ardor dispersed for the','eagerness dispersed for the','keenness dispersed for the','hunger dispersed for the','thirst dispersed for the','craving dispersed for the','longing dispersed for the','yearning dispersed for the','desire dispersed for the','hope dispersed for the','expectation dispersed for the','optimism dispersed for the','confidence dispersed for the','morale dispersed for the','spirit dispersed for the','vigour dispersed for the','vigor dispersed for the','vitality dispersed for the','liveliness dispersed for the','interest scattered for the','buzz scattered for the','hype scattered for the','enthusiasm scattered for the','demand scattered for the','excitement scattered for the','applause scattered for the','cheers scattered for the','crowds scattered for the','attendance scattered for the','turnout scattered for the','sales scattered for the','support scattered for the','energy scattered for the','momentum scattered for the','attention scattered for the','publicity scattered for the','coverage scattered for the','curiosity scattered for the','anticipation scattered for the','appetite scattered for the','fervour scattered for the','fervor scattered for the','zeal scattered for the','passion scattered for the','ardour scattered for the','ardor scattered for the','eagerness scattered for the','keenness scattered for the','hunger scattered for the','thirst scattered for the','craving scattered for the','longing scattered for the','yearning scattered for the','desire scattered for the','hope scattered for the','expectation scattered for the','optimism scattered for the','confidence scattered for the','morale scattered for the','spirit scattered for the','vigour scattered for the','vigor scattered for the','vitality scattered for the','liveliness scattered for the','interest drifted away for the','buzz drifted away for the','hype drifted away for the','enthusiasm drifted away for the','demand drifted away for the','excitement drifted away for the','applause drifted away for the','cheers drifted away for the','crowds drifted away for the','attendance drifted away for the','turnout drifted away for the','sales drifted away for the','support drifted away for the','energy drifted away for the','momentum drifted away for the','attention drifted away for the','publicity drifted away for the','coverage drifted away for the','curiosity drifted away for the','anticipation drifted away for the','appetite drifted away for the','fervour drifted away for the','fervor drifted away for the','zeal drifted away for the','passion drifted away for the','ardour drifted away for the','ardor drifted away for the','eagerness drifted away for the','keenness drifted away for the','hunger drifted away for the','thirst drifted away for the','craving drifted away for the','longing drifted away for the','yearning drifted away for the','desire drifted away for the','hope drifted away for the','expectation drifted away for the','optimism drifted away for the','confidence drifted away for the','morale drifted away for the','spirit drifted away for the','vigour drifted away for the','vigor drifted away for the','vitality drifted away for the','liveliness drifted away for the','interest floated away for the','buzz floated away for the','hype floated away for the','enthusiasm floated away for the','demand floated away for the','excitement floated away for the','applause floated away for the','cheers floated away for the','crowds floated away for the','attendance floated away for the','turnout floated away for the','sales floated away for the','support floated away for the','energy floated away for the','momentum floated away for the','attention floated away for the','publicity floated away for the','coverage floated away for the','curiosity floated away for the','anticipation floated away for the','appetite floated away for the','fervour floated away for the','fervor floated away for the','zeal floated away for the','passion floated away for the','ardour floated away for the','ardor floated away for the','eagerness floated away for the','keenness floated away for the','hunger floated away for the','thirst floated away for the','craving floated away for the','longing floated away for the','yearning floated away for the','desire floated away for the','hope floated away for the','expectation floated away for the','optimism floated away for the','confidence floated away for the','morale floated away for the','spirit floated away for the','vigour floated away for the','vigor floated away for the','vitality floated away for the','liveliness floated away for the','interest slipped away for the','buzz slipped away for the','hype slipped away for the','enthusiasm slipped away for the','demand slipped away for the','excitement slipped away for the','applause slipped away for the','cheers slipped away for the','crowds slipped away for the','attendance slipped away for the','turnout slipped away for the','sales slipped away for the','support slipped away for the','energy slipped away for the','momentum slipped away for the','attention slipped away for the','publicity slipped away for the','coverage slipped away for the','curiosity slipped away for the','anticipation slipped away for the','appetite slipped away for the','fervour slipped away for the','fervor slipped away for the','zeal slipped away for the','passion slipped away for the','ardour slipped away for the','ardor slipped away for the','eagerness slipped away for the','keenness slipped away for the','hunger slipped away for the','thirst slipped away for the','craving slipped away for the','longing slipped away for the','yearning slipped away for the','desire slipped away for the','hope slipped away for the','expectation slipped away for the','optimism slipped away for the','confidence slipped away for the','morale slipped away for the','spirit slipped away for the','vigour slipped away for the','vigor slipped away for the','vitality slipped away for the','liveliness slipped away for the','interest crept away for the','buzz crept away for the','hype crept away for the','enthusiasm crept away for the','demand crept away for the','excitement crept away for the','applause crept away for the','cheers crept away for the','crowds crept away for the','attendance crept away for the','turnout crept away for the','sales crept away for the','support crept away for the','energy crept away for the','momentum crept away for the','attention crept away for the','publicity crept away for the','coverage crept away for the','curiosity crept away for the','anticipation crept away for the','appetite crept away for the','fervour crept away for the','fervor crept away for the','zeal crept away for the','passion crept away for the','ardour crept away for the','ardor crept away for the','eagerness crept away for the','keenness crept away for the','hunger crept away for the','thirst crept away for the','craving crept away for the','longing crept away for the','yearning crept away for the','desire crept away for the','hope crept away for the','expectation crept away for the','optimism crept away for the','confidence crept away for the','morale crept away for the','spirit crept away for the','vigour crept away for the','vigor crept away for the','vitality crept away for the','liveliness crept away for the','interest sneaked away for the','buzz sneaked away for the','hype sneaked away for the','enthusiasm sneaked away for the','demand sneaked away for the','excitement sneaked away for the','applause sneaked away for the','cheers sneaked away for the','crowds sneaked away for the','attendance sneaked away for the','turnout sneaked away for the','sales sneaked away for the','support sneaked away for the','energy sneaked away for the','momentum sneaked away for the','attention sneaked away for the','publicity sneaked away for the','coverage sneaked away for the','curiosity sneaked away for the','anticipation sneaked away for the','appetite sneaked away for the','fervour sneaked away for the','fervor sneaked away for the','zeal sneaked away for the','passion sneaked away for the','ardour sneaked away for the','ardor sneaked away for the','eagerness sneaked away for the','keenness sneaked away for the','hunger sneaked away for the','thirst sneaked away for the','craving sneaked away for the','longing sneaked away for the','yearning sneaked away for the','desire sneaked away for the','hope sneaked away for the','expectation sneaked away for the','optimism sneaked away for the','confidence sneaked away for the','morale sneaked away for the','spirit sneaked away for the','vigour sneaked away for the','vigor sneaked away for the','vitality sneaked away for the','liveliness sneaked away for the','interest snuck away for the','buzz snuck away for the','hype snuck away for the','enthusiasm snuck away for the','demand snuck away for the','excitement snuck away for the','applause snuck away for the','cheers snuck away for the','crowds snuck away for the','attendance snuck away for the','turnout snuck away for the','sales snuck away for the','support snuck away for the','energy snuck away for the','momentum snuck away for the','attention snuck away for the','publicity snuck away for the','coverage snuck away for the','curiosity snuck away for the','anticipation snuck away for the','appetite snuck away for the','fervour snuck away for the','fervor snuck away for the','zeal snuck away for the','passion snuck away for the','ardour snuck away for the','ardor snuck away for the','eagerness snuck away for the','keenness snuck away for the','hunger snuck away for the','thirst snuck away for the','craving snuck away for the','longing snuck away for the','yearning snuck away for the','desire snuck away for the','hope snuck away for the','expectation snuck away for the','optimism snuck away for the','confidence snuck away for the','morale snuck away for the','spirit snuck away for the','vigour snuck away for the','vigor snuck away for the','vitality snuck away for the','liveliness snuck away for the','interest tiptoed away for the','buzz tiptoed away for the','hype tiptoed away for the','enthusiasm tiptoed away for the','demand tiptoed away for the','excitement tiptoed away for the','applause tiptoed away for the','cheers tiptoed away for the','crowds tiptoed away for the','attendance tiptoed away for the','turnout tiptoed away for the','sales tiptoed away for the','support tiptoed away for the','energy tiptoed away for the','momentum tiptoed away for the','attention tiptoed away for the','publicity tiptoed away for the','coverage tiptoed away for the','curiosity tiptoed away for the','anticipation tiptoed away for the','appetite tiptoed away for the','fervour tiptoed away for the','fervor tiptoed away for the','zeal tiptoed away for the','passion tiptoed away for the','ardour tiptoed away for the','ardor tiptoed away for the','eagerness tiptoed away for the','keenness tiptoed away for the','hunger tiptoed away for the','thirst tiptoed away for the','craving tiptoed away for the','longing tiptoed away for the','yearning tiptoed away for the','desire tiptoed away for the','hope tiptoed away for the','expectation tiptoed away for the','optimism tiptoed away for the','confidence tiptoed away for the','morale tiptoed away for the','spirit tiptoed away for the','vigour tiptoed away for the','vigor tiptoed away for the','vitality tiptoed away for the','liveliness tiptoed away for the','interest backed away for the','buzz backed away for the','hype backed away for the','enthusiasm backed away for the','demand backed away for the','excitement backed away for the','applause backed away for the','cheers backed away for the','crowds backed away for the','attendance backed away for the','turnout backed away for the','sales backed away for the','support backed away for the','energy backed away for the','momentum backed away for the','attention backed away for the','publicity backed away for the','coverage backed away for the','curiosity backed away for the','anticipation backed away for the','appetite backed away for the','fervour backed away for the','fervor backed away for the','zeal backed away for the','passion backed away for the','ardour backed away for the','ardor backed away for the','eagerness backed away for the','keenness backed away for the','hunger backed away for the','thirst backed away for the','craving backed away for the','longing backed away for the','yearning backed away for the','desire backed away for the','hope backed away for the','expectation backed away for the','optimism backed away for the','confidence backed away for the','morale backed away for the','spirit backed away for the','vigour backed away for the','vigor backed away for the','vitality backed away for the','liveliness backed away for the','interest retreated for the','buzz retreated for the','hype retreated for the','enthusiasm retreated for the','demand retreated for the','excitement retreated for the','applause retreated for the','cheers retreated for the','crowds retreated for the','attendance retreated for the','turnout retreated for the','sales retreated for the','support retreated for the','energy retreated for the','momentum retreated for the','attention retreated for the','publicity retreated for the','coverage retreated for the','curiosity retreated for the','anticipation retreated for the','appetite retreated for the','fervour retreated for the','fervor retreated for the','zeal retreated for the','passion retreated for the','ardour retreated for the','ardor retreated for the','eagerness retreated for the','keenness retreated for the','hunger retreated for the','thirst retreated for the','craving retreated for the','longing retreated for the','yearning retreated for the','desire retreated for the','hope retreated for the','expectation retreated for the','optimism retreated for the','confidence retreated for the','morale retreated for the','spirit retreated for the','vigour retreated for the','vigor retreated for the','vitality retreated for the','liveliness retreated for the','interest receded for the','buzz receded for the','hype receded for the','enthusiasm receded for the','demand receded for the','excitement receded for the','applause receded for the','cheers receded for the','crowds receded for the','attendance receded for the','turnout receded for the','sales receded for the','support receded for the','energy receded for the','momentum receded for the','attention receded for the','publicity receded for the','coverage receded for the','curiosity receded for the','anticipation receded for the','appetite receded for the','fervour receded for the','fervor receded for the','zeal receded for the','passion receded for the','ardour receded for the','ardor receded for the','eagerness receded for the','keenness receded for the','hunger receded for the','thirst receded for the','craving receded for the','longing receded for the','yearning receded for the','desire receded for the','hope receded for the','expectation receded for the','optimism receded for the','confidence receded for the','morale receded for the','spirit receded for the','vigour receded for the','vigor receded for the','vitality receded for the','liveliness receded for the','interest retired for the','buzz retired for the','hype retired for the','enthusiasm retired for the','demand retired for the','excitement retired for the','applause retired for the','cheers retired for the','crowds retired for the','attendance retired for the','turnout retired for the','sales retired for the','support retired for the','energy retired for the','momentum retired for the','attention retired for the','publicity retired for the','coverage retired for the','curiosity retired for the','anticipation retired for the','appetite retired for the','fervour retired for the','fervor retired for the','zeal retired for the','passion retired for the','ardour retired for the','ardor retired for the','eagerness retired for the','keenness retired for the','hunger retired for the','thirst retired for the','craving retired for the','longing retired for the','yearning retired for the','desire retired for the','hope retired for the','expectation retired for the','optimism retired for the','confidence retired for the','morale retired for the','spirit retired for the','vigour retired for the','vigor retired for the','vitality retired for the','liveliness retired for the','interest faded into nothing for the','buzz faded into nothing for the','hype faded into nothing for the','enthusiasm faded into nothing for the','demand faded into nothing for the','excitement faded into nothing for the','applause faded into nothing for the','cheers faded into nothing for the','crowds faded into nothing for the','attendance faded into nothing for the','turnout faded into nothing for the','sales faded into nothing for the','support faded into nothing for the','energy faded into nothing for the','momentum faded into nothing for the','attention faded into nothing for the','publicity faded into nothing for the','coverage faded into nothing for the','curiosity faded into nothing for the','anticipation faded into nothing for the','appetite faded into nothing for the','fervour faded into nothing for the','fervor faded into nothing for the','zeal faded into nothing for the','passion faded into nothing for the','ardour faded into nothing for the','ardor faded into nothing for the','eagerness faded into nothing for the','keenness faded into nothing for the','hunger faded into nothing for the','thirst faded into nothing for the','craving faded into nothing for the','longing faded into nothing for the','yearning faded into nothing for the','desire faded into nothing for the','hope faded into nothing for the','expectation faded into nothing for the','optimism faded into nothing for the','confidence faded into nothing for the','morale faded into nothing for the','spirit faded into nothing for the','vigour faded into nothing for the','vigor faded into nothing for the','vitality faded into nothing for the','liveliness faded into nothing for the','interest died into nothing for the','buzz died into nothing for the','hype died into nothing for the','enthusiasm died into nothing for the','demand died into nothing for the','excitement died into nothing for the','applause died into nothing for the','cheers died into nothing for the','crowds died into nothing for the','attendance died into nothing for the','turnout died into nothing for the','sales died into nothing for the','support died into nothing for the','energy died into nothing for the','momentum died into nothing for the','attention died into nothing for the','publicity died into nothing for the','coverage died into nothing for the','curiosity died into nothing for the','anticipation died into nothing for the','appetite died into nothing for the','fervour died into nothing for the','fervor died into nothing for the','zeal died into nothing for the','passion died into nothing for the','ardour died into nothing for the','ardor died into nothing for the','eagerness died into nothing for the','keenness died into nothing for the','hunger died into nothing for the','thirst died into nothing for the','craving died into nothing for the','longing died into nothing for the','yearning died into nothing for the','desire died into nothing for the','hope died into nothing for the','expectation died into nothing for the','optimism died into nothing for the','confidence died into nothing for the','morale died into nothing for the','spirit died into nothing for the','vigour died into nothing for the','vigor died into nothing for the','vitality died into nothing for the','liveliness died into nothing for the','interest sank into nothing for the','buzz sank into nothing for the','hype sank into nothing for the','enthusiasm sank into nothing for the','demand sank into nothing for the','excitement sank into nothing for the','applause sank into nothing for the','cheers sank into nothing for the','crowds sank into nothing for the','attendance sank into nothing for the','turnout sank into nothing for the','sales sank into nothing for the','support sank into nothing for the','energy sank into nothing for the','momentum sank into nothing for the','attention sank into nothing for the','publicity sank into nothing for the','coverage sank into nothing for the','curiosity sank into nothing for the','anticipation sank into nothing for the','appetite sank into nothing for the','fervour sank into nothing for the','fervor sank into nothing for the','zeal sank into nothing for the','passion sank into nothing for the','ardour sank into nothing for the','ardor sank into nothing for the','eagerness sank into nothing for the','keenness sank into nothing for the','hunger sank into nothing for the','thirst sank into nothing for the','craving sank into nothing for the','longing sank into nothing for the','yearning sank into nothing for the','desire sank into nothing for the','hope sank into nothing for the','expectation sank into nothing for the','optimism sank into nothing for the','confidence sank into nothing for the','morale sank into nothing for the','spirit sank into nothing for the','vigour sank into nothing for the','vigor sank into nothing for the','vitality sank into nothing for the','liveliness sank into nothing for the','interest slipped into oblivion for the','buzz slipped into oblivion for the','hype slipped into oblivion for the','enthusiasm slipped into oblivion for the','demand slipped into oblivion for the','excitement slipped into oblivion for the','applause slipped into oblivion for the','cheers slipped into oblivion for the','crowds slipped into oblivion for the','attendance slipped into oblivion for the','turnout slipped into oblivion for the','sales slipped into oblivion for the','support slipped into oblivion for the','energy slipped into oblivion for the','momentum slipped into oblivion for the','attention slipped into oblivion for the','publicity slipped into oblivion for the','coverage slipped into oblivion for the','curiosity slipped into oblivion for the','anticipation slipped into oblivion for the','appetite slipped into oblivion for the','fervour slipped into oblivion for the','fervor slipped into oblivion for the','zeal slipped into oblivion for the','passion slipped into oblivion for the','ardour slipped into oblivion for the','ardor slipped into oblivion for the','eagerness slipped into oblivion for the','keenness slipped into oblivion for the','hunger slipped into oblivion for the','thirst slipped into oblivion for the','craving slipped into oblivion for the','longing slipped into oblivion for the','yearning slipped into oblivion for the','desire slipped into oblivion for the','hope slipped into oblivion for the','expectation slipped into oblivion for the','optimism slipped into oblivion for the','confidence slipped into oblivion for the','morale slipped into oblivion for the','spirit slipped into oblivion for the','vigour slipped into oblivion for the','vigor slipped into oblivion for the','vitality slipped into oblivion for the','liveliness slipped into oblivion for the','interest faded into oblivion for the','buzz faded into oblivion for the','hype faded into oblivion for the','enthusiasm faded into oblivion for the','demand faded into oblivion for the','excitement faded into oblivion for the','applause faded into oblivion for the','cheers faded into oblivion for the','crowds faded into oblivion for the','attendance faded into oblivion for the','turnout faded into oblivion for the','sales faded into oblivion for the','support faded into oblivion for the','energy faded into oblivion for the','momentum faded into oblivion for the','attention faded into oblivion for the','publicity faded into oblivion for the','coverage faded into oblivion for the','curiosity faded into oblivion for the','anticipation faded into oblivion for the','appetite faded into oblivion for the','fervour faded into oblivion for the','fervor faded into oblivion for the','zeal faded into oblivion for the','passion faded into oblivion for the','ardour faded into oblivion for the','ardor faded into oblivion for the','eagerness faded into oblivion for the','keenness faded into oblivion for the','hunger faded into oblivion for the','thirst faded into oblivion for the','craving faded into oblivion for the','longing faded into oblivion for the','yearning faded into oblivion for the','desire faded into oblivion for the','hope faded into oblivion for the','expectation faded into oblivion for the','optimism faded into oblivion for the','confidence faded into oblivion for the','morale faded into oblivion for the','spirit faded into oblivion for the','vigour faded into oblivion for the','vigor faded into oblivion for the','vitality faded into oblivion for the','liveliness faded into oblivion for the','interest passed into oblivion for the','buzz passed into oblivion for the','hype passed into oblivion for the','enthusiasm passed into oblivion for the','demand passed into oblivion for the','excitement passed into oblivion for the','applause passed into oblivion for the','cheers passed into oblivion for the','crowds passed into oblivion for the','attendance passed into oblivion for the','turnout passed into oblivion for the','sales passed into oblivion for the','support passed into oblivion for the','energy passed into oblivion for the','momentum passed into oblivion for the','attention passed into oblivion for the','publicity passed into oblivion for the','coverage passed into oblivion for the','curiosity passed into oblivion for the','anticipation passed into oblivion for the','appetite passed into oblivion for the','fervour passed into oblivion for the','fervor passed into oblivion for the','zeal passed into oblivion for the','passion passed into oblivion for the','ardour passed into oblivion for the','ardor passed into oblivion for the','eagerness passed into oblivion for the','keenness passed into oblivion for the','hunger passed into oblivion for the','thirst passed into oblivion for the','craving passed into oblivion for the','longing passed into oblivion for the','yearning passed into oblivion for the','desire passed into oblivion for the','hope passed into oblivion for the','expectation passed into oblivion for the','optimism passed into oblivion for the','confidence passed into oblivion for the','morale passed into oblivion for the','spirit passed into oblivion for the','vigour passed into oblivion for the','vigor passed into oblivion for the','vitality passed into oblivion for the','liveliness passed into oblivion for the','interest sank into oblivion for the','buzz sank into oblivion for the','hype sank into oblivion for the','enthusiasm sank into oblivion for the','demand sank into oblivion for the','excitement sank into oblivion for the','applause sank into oblivion for the','cheers sank into oblivion for the','crowds sank into oblivion for the','attendance sank into oblivion for the','turnout sank into oblivion for the','sales sank into oblivion for the','support sank into oblivion for the','energy sank into oblivion for the','momentum sank into oblivion for the','attention sank into oblivion for the','publicity sank into oblivion for the','coverage sank into oblivion for the','curiosity sank into oblivion for the','anticipation sank into oblivion for the','appetite sank into oblivion for the','fervour sank into oblivion for the','fervor sank into oblivion for the','zeal sank into oblivion for the','passion sank into oblivion for the','ardour sank into oblivion for the','ardor sank into oblivion for the','eagerness sank into oblivion for the','keenness sank into oblivion for the','hunger sank into oblivion for the','thirst sank into oblivion for the','craving sank into oblivion for the','longing sank into oblivion for the','yearning sank into oblivion for the','desire sank into oblivion for the','hope sank into oblivion for the','expectation sank into oblivion for the','optimism sank into oblivion for the','confidence sank into oblivion for the','morale sank into oblivion for the','spirit sank into oblivion for the','vigour sank into oblivion for the','vigor sank into oblivion for the','vitality sank into oblivion for the','liveliness sank into oblivion for the','interest drifted into oblivion for the','buzz drifted into oblivion for the','hype drifted into oblivion for the','enthusiasm drifted into oblivion for the','demand drifted into oblivion for the','excitement drifted into oblivion for the','applause drifted into oblivion for the','cheers drifted into oblivion for the','crowds drifted into oblivion for the','attendance drifted into oblivion for the','turnout drifted into oblivion for the','sales drifted into oblivion for the','support drifted into oblivion for the','energy drifted into oblivion for the','momentum drifted into oblivion for the','attention drifted into oblivion for the','publicity drifted into oblivion for the','coverage drifted into oblivion for the','curiosity drifted into oblivion for the','anticipation drifted into oblivion for the','appetite drifted into oblivion for the','fervour drifted into oblivion for the','fervor drifted into oblivion for the','zeal drifted into oblivion for the','passion drifted into oblivion for the','ardour drifted into oblivion for the','ardor drifted into oblivion for the','eagerness drifted into oblivion for the','keenness drifted into oblivion for the','hunger drifted into oblivion for the','thirst drifted into oblivion for the','craving drifted into oblivion for the','longing drifted into oblivion for the','yearning drifted into oblivion for the','desire drifted into oblivion for the','hope drifted into oblivion for the','expectation drifted into oblivion for the','optimism drifted into oblivion for the','confidence drifted into oblivion for the','morale drifted into oblivion for the','spirit drifted into oblivion for the','vigour drifted into oblivion for the','vigor drifted into oblivion for the','vitality drifted into oblivion for the','liveliness drifted into oblivion for the','interest fizzled for the','buzz fizzled for the','hype fizzled for the','enthusiasm fizzled for the','demand fizzled for the','excitement fizzled for the','applause fizzled for the','cheers fizzled for the','crowds fizzled for the','attendance fizzled for the','turnout fizzled for the','sales fizzled for the','support fizzled for the','energy fizzled for the','momentum fizzled for the','attention fizzled for the','publicity fizzled for the','coverage fizzled for the','curiosity fizzled for the','anticipation fizzled for the','appetite fizzled for the','interest died down for the','buzz died down for the','hype died down for the','enthusiasm died down for the','demand died down for the','excitement died down for the','applause died down for the','cheers died down for the','crowds died down for the','attendance died down for the','turnout died down for the','sales died down for the','support died down for the','energy died down for the','momentum died down for the','attention died down for the','publicity died down for the','coverage died down for the','curiosity died down for the','anticipation died down for the','appetite died down for the','interest cooled for the','buzz cooled for the','hype cooled for the','enthusiasm cooled for the','demand cooled for the','excitement cooled for the','applause cooled for the','cheers cooled for the','crowds cooled for the','attendance cooled for the','turnout cooled for the','sales cooled for the','support cooled for the','energy cooled for the','momentum cooled for the','attention cooled for the','publicity cooled for the','coverage cooled for the','curiosity cooled for the','anticipation cooled for the','appetite cooled for the','interest faded for the','buzz faded for the','hype faded for the','enthusiasm faded for the','demand faded for the','excitement faded for the','applause faded for the','cheers faded for the','crowds faded for the','attendance faded for the','turnout faded for the','sales faded for the','support faded for the','energy faded for the','momentum faded for the','attention faded for the','publicity faded for the','coverage faded for the','curiosity faded for the','anticipation faded for the','appetite faded for the','interest waned for the','buzz waned for the','hype waned for the','enthusiasm waned for the','demand waned for the','excitement waned for the','applause waned for the','cheers waned for the','crowds waned for the','attendance waned for the','turnout waned for the','sales waned for the','support waned for the','energy waned for the','momentum waned for the','attention waned for the','publicity waned for the','coverage waned for the','curiosity waned for the','anticipation waned for the','appetite waned for the','interest ebbed for the','buzz ebbed for the','hype ebbed for the','enthusiasm ebbed for the','demand ebbed for the','excitement ebbed for the','applause ebbed for the','cheers ebbed for the','crowds ebbed for the','attendance ebbed for the','turnout ebbed for the','sales ebbed for the','support ebbed for the','energy ebbed for the','momentum ebbed for the','attention ebbed for the','publicity ebbed for the','coverage ebbed for the','curiosity ebbed for the','anticipation ebbed for the','appetite ebbed for the','interest dwindled for the','buzz dwindled for the','hype dwindled for the','enthusiasm dwindled for the','demand dwindled for the','excitement dwindled for the','applause dwindled for the','cheers dwindled for the','crowds dwindled for the','attendance dwindled for the','turnout dwindled for the','sales dwindled for the','support dwindled for the','energy dwindled for the','momentum dwindled for the','attention dwindled for the','publicity dwindled for the','coverage dwindled for the','curiosity dwindled for the','anticipation dwindled for the','appetite dwindled for the','interest vanished for the','buzz vanished for the','hype vanished for the','enthusiasm vanished for the','demand vanished for the','excitement vanished for the','applause vanished for the','cheers vanished for the','crowds vanished for the','attendance vanished for the','turnout vanished for the','sales vanished for the','support vanished for the','energy vanished for the','momentum vanished for the','attention vanished for the','publicity vanished for the','coverage vanished for the','curiosity vanished for the','anticipation vanished for the','appetite vanished for the','interest subsided for the','buzz subsided for the','hype subsided for the','enthusiasm subsided for the','demand subsided for the','excitement subsided for the','applause subsided for the','cheers subsided for the','crowds subsided for the','attendance subsided for the','turnout subsided for the','sales subsided for the','support subsided for the','energy subsided for the','momentum subsided for the','attention subsided for the','publicity subsided for the','coverage subsided for the','curiosity subsided for the','anticipation subsided for the','appetite subsided for the','interest declined for the','buzz declined for the','hype declined for the','enthusiasm declined for the','demand declined for the','excitement declined for the','applause declined for the','cheers declined for the','crowds declined for the','attendance declined for the','turnout declined for the','sales declined for the','support declined for the','energy declined for the','momentum declined for the','attention declined for the','publicity declined for the','coverage declined for the','curiosity declined for the','anticipation declined for the','appetite declined for the','interest diminished for the','buzz diminished for the','hype diminished for the','enthusiasm diminished for the','demand diminished for the','excitement diminished for the','applause diminished for the','cheers diminished for the','crowds diminished for the','attendance diminished for the','turnout diminished for the','sales diminished for the','support diminished for the','energy diminished for the','momentum diminished for the','attention diminished for the','publicity diminished for the','coverage diminished for the','curiosity diminished for the','anticipation diminished for the','appetite diminished for the','interest dropped for the','buzz dropped for the','hype dropped for the','enthusiasm dropped for the','demand dropped for the','excitement dropped for the','applause dropped for the','cheers dropped for the','crowds dropped for the','attendance dropped for the','turnout dropped for the','sales dropped for the','support dropped for the','energy dropped for the','momentum dropped for the','attention dropped for the','publicity dropped for the','coverage dropped for the','curiosity dropped for the','anticipation dropped for the','appetite dropped for the','interest fell for the','buzz fell for the','hype fell for the','enthusiasm fell for the','demand fell for the','excitement fell for the','applause fell for the','cheers fell for the','crowds fell for the','attendance fell for the','turnout fell for the','sales fell for the','support fell for the','energy fell for the','momentum fell for the','attention fell for the','publicity fell for the','coverage fell for the','curiosity fell for the','anticipation fell for the','appetite fell for the','interest tapered off for the','buzz tapered off for the','hype tapered off for the','enthusiasm tapered off for the','demand tapered off for the','excitement tapered off for the','applause tapered off for the','cheers tapered off for the','crowds tapered off for the','attendance tapered off for the','turnout tapered off for the','sales tapered off for the','support tapered off for the','energy tapered off for the','momentum tapered off for the','attention tapered off for the','publicity tapered off for the','coverage tapered off for the','curiosity tapered off for the','anticipation tapered off for the','appetite tapered off for the','interest petered out for the','buzz petered out for the','hype petered out for the','enthusiasm petered out for the','demand petered out for the','excitement petered out for the','applause petered out for the','cheers petered out for the','crowds petered out for the','attendance petered out for the','turnout petered out for the','sales petered out for the','support petered out for the','energy petered out for the','momentum petered out for the','attention petered out for the','publicity petered out for the','coverage petered out for the','curiosity petered out for the','anticipation petered out for the','appetite petered out for the','interest dried up for the','buzz dried up for the','hype dried up for the','enthusiasm dried up for the','demand dried up for the','excitement dried up for the','applause dried up for the','cheers dried up for the','crowds dried up for the','attendance dried up for the','turnout dried up for the','sales dried up for the','support dried up for the','energy dried up for the','momentum dried up for the','attention dried up for the','publicity dried up for the','coverage dried up for the','curiosity dried up for the','anticipation dried up for the','appetite dried up for the','interest disappeared for the','buzz disappeared for the','hype disappeared for the','enthusiasm disappeared for the','demand disappeared for the','excitement disappeared for the','applause disappeared for the','cheers disappeared for the','crowds disappeared for the','attendance disappeared for the','turnout disappeared for the','sales disappeared for the','support disappeared for the','energy disappeared for the','momentum disappeared for the','attention disappeared for the','publicity disappeared for the','coverage disappeared for the','curiosity disappeared for the','anticipation disappeared for the','appetite disappeared for the','interest evaporated for the','buzz evaporated for the','hype evaporated for the','enthusiasm evaporated for the','demand evaporated for the','excitement evaporated for the','applause evaporated for the','cheers evaporated for the','crowds evaporated for the','attendance evaporated for the','turnout evaporated for the','sales evaporated for the','support evaporated for the','energy evaporated for the','momentum evaporated for the','attention evaporated for the','publicity evaporated for the','coverage evaporated for the','curiosity evaporated for the','anticipation evaporated for the','appetite evaporated for the','interest faded away for the','buzz faded away for the','hype faded away for the','enthusiasm faded away for the','demand faded away for the','excitement faded away for the','applause faded away for the','cheers faded away for the','crowds faded away for the','attendance faded away for the','turnout faded away for the','sales faded away for the','support faded away for the','energy faded away for the','momentum faded away for the','attention faded away for the','publicity faded away for the','coverage faded away for the','curiosity faded away for the','anticipation faded away for the','appetite faded away for the','interest died away for the','buzz died away for the','hype died away for the','enthusiasm died away for the','demand died away for the','excitement died away for the','applause died away for the','cheers died away for the','crowds died away for the','attendance died away for the','turnout died away for the','sales died away for the','support died away for the','energy died away for the','momentum died away for the','attention died away for the','publicity died away for the','coverage died away for the','curiosity died away for the','anticipation died away for the','appetite died away for the','interest shrivelled for the','buzz shrivelled for the','hype shrivelled for the','enthusiasm shrivelled for the','demand shrivelled for the','excitement shrivelled for the','applause shrivelled for the','cheers shrivelled for the','crowds shrivelled for the','attendance shrivelled for the','turnout shrivelled for the','sales shrivelled for the','support shrivelled for the','energy shrivelled for the','momentum shrivelled for the','attention shrivelled for the','publicity shrivelled for the','coverage shrivelled for the','curiosity shrivelled for the','anticipation shrivelled for the','appetite shrivelled for the','interest dissipated for the','buzz dissipated for the','hype dissipated for the','enthusiasm dissipated for the','demand dissipated for the','excitement dissipated for the','applause dissipated for the','cheers dissipated for the','crowds dissipated for the','attendance dissipated for the','turnout dissipated for the','sales dissipated for the','support dissipated for the','energy dissipated for the','momentum dissipated for the','attention dissipated for the','publicity dissipated for the','coverage dissipated for the','curiosity dissipated for the','anticipation dissipated for the','appetite dissipated for the','interest melted away for the','buzz melted away for the','hype melted away for the','enthusiasm melted away for the','demand melted away for the','excitement melted away for the','applause melted away for the','cheers melted away for the','crowds melted away for the','attendance melted away for the','turnout melted away for the','sales melted away for the','support melted away for the','energy melted away for the','momentum melted away for the','attention melted away for the','publicity melted away for the','coverage melted away for the','curiosity melted away for the','anticipation melted away for the','appetite melted away for the','interest died out for the','buzz died out for the','hype died out for the','enthusiasm died out for the','demand died out for the','excitement died out for the','applause died out for the','cheers died out for the','crowds died out for the','attendance died out for the','turnout died out for the','sales died out for the','support died out for the','energy died out for the','momentum died out for the','attention died out for the','publicity died out for the','coverage died out for the','curiosity died out for the','anticipation died out for the','appetite died out for the','interest tailed off for the','buzz tailed off for the','hype tailed off for the','enthusiasm tailed off for the','demand tailed off for the','excitement tailed off for the','applause tailed off for the','cheers tailed off for the','crowds tailed off for the','attendance tailed off for the','turnout tailed off for the','sales tailed off for the','support tailed off for the','energy tailed off for the','momentum tailed off for the','attention tailed off for the','publicity tailed off for the','coverage tailed off for the','curiosity tailed off for the','anticipation tailed off for the','appetite tailed off for the','interest trailed off for the','buzz trailed off for the','hype trailed off for the','enthusiasm trailed off for the','demand trailed off for the','excitement trailed off for the','applause trailed off for the','cheers trailed off for the','crowds trailed off for the','attendance trailed off for the','turnout trailed off for the','sales trailed off for the','support trailed off for the','energy trailed off for the','momentum trailed off for the','attention trailed off for the','publicity trailed off for the','coverage trailed off for the','curiosity trailed off for the','anticipation trailed off for the','appetite trailed off for the','interest wound down for the','buzz wound down for the','hype wound down for the','enthusiasm wound down for the','demand wound down for the','excitement wound down for the','applause wound down for the','cheers wound down for the','crowds wound down for the','attendance wound down for the','turnout wound down for the','sales wound down for the','support wound down for the','energy wound down for the','momentum wound down for the','attention wound down for the','publicity wound down for the','coverage wound down for the','curiosity wound down for the','anticipation wound down for the','appetite wound down for the','interest ran dry for the','buzz ran dry for the','hype ran dry for the','enthusiasm ran dry for the','demand ran dry for the','excitement ran dry for the','applause ran dry for the','cheers ran dry for the','crowds ran dry for the','attendance ran dry for the','turnout ran dry for the','sales ran dry for the','support ran dry for the','energy ran dry for the','momentum ran dry for the','attention ran dry for the','publicity ran dry for the','coverage ran dry for the','curiosity ran dry for the','anticipation ran dry for the','appetite ran dry for the','interest ran out for the','buzz ran out for the','hype ran out for the','enthusiasm ran out for the','demand ran out for the','excitement ran out for the','applause ran out for the','cheers ran out for the','crowds ran out for the','attendance ran out for the','turnout ran out for the','sales ran out for the','support ran out for the','energy ran out for the','momentum ran out for the','attention ran out for the','publicity ran out for the','coverage ran out for the','curiosity ran out for the','anticipation ran out for the','appetite ran out for the','interest gave out for the','buzz gave out for the','hype gave out for the','enthusiasm gave out for the','demand gave out for the','excitement gave out for the','applause gave out for the','cheers gave out for the','crowds gave out for the','attendance gave out for the','turnout gave out for the','sales gave out for the','support gave out for the','energy gave out for the','momentum gave out for the','attention gave out for the','publicity gave out for the','coverage gave out for the','curiosity gave out for the','anticipation gave out for the','appetite gave out for the','interest fizzled out for the','buzz fizzled out for the','hype fizzled out for the','enthusiasm fizzled out for the','demand fizzled out for the','excitement fizzled out for the','applause fizzled out for the','cheers fizzled out for the','crowds fizzled out for the','attendance fizzled out for the','turnout fizzled out for the','sales fizzled out for the','support fizzled out for the','energy fizzled out for the','momentum fizzled out for the','attention fizzled out for the','publicity fizzled out for the','coverage fizzled out for the','curiosity fizzled out for the','anticipation fizzled out for the','appetite fizzled out for the','interest burned out for the','buzz burned out for the','hype burned out for the','enthusiasm burned out for the','demand burned out for the','excitement burned out for the','applause burned out for the','cheers burned out for the','crowds burned out for the','attendance burned out for the','turnout burned out for the','sales burned out for the','support burned out for the','energy burned out for the','momentum burned out for the','attention burned out for the','publicity burned out for the','coverage burned out for the','curiosity burned out for the','anticipation burned out for the','appetite burned out for the','interest cooled off for the','buzz cooled off for the','hype cooled off for the','enthusiasm cooled off for the','demand cooled off for the','excitement cooled off for the','applause cooled off for the','cheers cooled off for the','crowds cooled off for the','attendance cooled off for the','turnout cooled off for the','sales cooled off for the','support cooled off for the','energy cooled off for the','momentum cooled off for the','attention cooled off for the','publicity cooled off for the','coverage cooled off for the','curiosity cooled off for the','anticipation cooled off for the','appetite cooled off for the','interest cooled down for the','buzz cooled down for the','hype cooled down for the','enthusiasm cooled down for the','demand cooled down for the','excitement cooled down for the','applause cooled down for the','cheers cooled down for the','crowds cooled down for the','attendance cooled down for the','turnout cooled down for the','sales cooled down for the','support cooled down for the','energy cooled down for the','momentum cooled down for the','attention cooled down for the','publicity cooled down for the','coverage cooled down for the','curiosity cooled down for the','anticipation cooled down for the','appetite cooled down for the','interest calmed down for the','buzz calmed down for the','hype calmed down for the','enthusiasm calmed down for the','demand calmed down for the','excitement calmed down for the','applause calmed down for the','cheers calmed down for the','crowds calmed down for the','attendance calmed down for the','turnout calmed down for the','sales calmed down for the','support calmed down for the','energy calmed down for the','momentum calmed down for the','attention calmed down for the','publicity calmed down for the','coverage calmed down for the','curiosity calmed down for the','anticipation calmed down for the','appetite calmed down for the','interest settled down for the','buzz settled down for the','hype settled down for the','enthusiasm settled down for the','demand settled down for the','excitement settled down for the','applause settled down for the','cheers settled down for the','crowds settled down for the','attendance settled down for the','turnout settled down for the','sales settled down for the','support settled down for the','energy settled down for the','momentum settled down for the','attention settled down for the','publicity settled down for the','coverage settled down for the','curiosity settled down for the','anticipation settled down for the','appetite settled down for the','interest quietened for the','buzz quietened for the','hype quietened for the','enthusiasm quietened for the','demand quietened for the','excitement quietened for the','applause quietened for the','cheers quietened for the','crowds quietened for the','attendance quietened for the','turnout quietened for the','sales quietened for the','support quietened for the','energy quietened for the','momentum quietened for the','attention quietened for the','publicity quietened for the','coverage quietened for the','curiosity quietened for the','anticipation quietened for the','appetite quietened for the','interest stilled for the','buzz stilled for the','hype stilled for the','enthusiasm stilled for the','demand stilled for the','excitement stilled for the','applause stilled for the','cheers stilled for the','crowds stilled for the','attendance stilled for the','turnout stilled for the','sales stilled for the','support stilled for the','energy stilled for the','momentum stilled for the','attention stilled for the','publicity stilled for the','coverage stilled for the','curiosity stilled for the','anticipation stilled for the','appetite stilled for the','interest silenced for the','buzz silenced for the','hype silenced for the','enthusiasm silenced for the','demand silenced for the','excitement silenced for the','applause silenced for the','cheers silenced for the','crowds silenced for the','attendance silenced for the','turnout silenced for the','sales silenced for the','support silenced for the','energy silenced for the','momentum silenced for the','attention silenced for the','publicity silenced for the','coverage silenced for the','curiosity silenced for the','anticipation silenced for the','appetite silenced for the','interest flattened for the','buzz flattened for the','hype flattened for the','enthusiasm flattened for the','demand flattened for the','excitement flattened for the','applause flattened for the','cheers flattened for the','crowds flattened for the','attendance flattened for the','turnout flattened for the','sales flattened for the','support flattened for the','energy flattened for the','momentum flattened for the','attention flattened for the','publicity flattened for the','coverage flattened for the','curiosity flattened for the','anticipation flattened for the','appetite flattened for the','interest flatlined for the','buzz flatlined for the','hype flatlined for the','enthusiasm flatlined for the','demand flatlined for the','excitement flatlined for the','applause flatlined for the','cheers flatlined for the','crowds flatlined for the','attendance flatlined for the','turnout flatlined for the','sales flatlined for the','support flatlined for the','energy flatlined for the','momentum flatlined for the','attention flatlined for the','publicity flatlined for the','coverage flatlined for the','curiosity flatlined for the','anticipation flatlined for the','appetite flatlined for the','interest stagnated for the','buzz stagnated for the','hype stagnated for the','enthusiasm stagnated for the','demand stagnated for the','excitement stagnated for the','applause stagnated for the','cheers stagnated for the','crowds stagnated for the','attendance stagnated for the','turnout stagnated for the','sales stagnated for the','support stagnated for the','energy stagnated for the','momentum stagnated for the','attention stagnated for the','publicity stagnated for the','coverage stagnated for the','curiosity stagnated for the','anticipation stagnated for the','appetite stagnated for the','interest stalled for the','buzz stalled for the','hype stalled for the','enthusiasm stalled for the','demand stalled for the','excitement stalled for the','applause stalled for the','cheers stalled for the','crowds stalled for the','attendance stalled for the','turnout stalled for the','sales stalled for the','support stalled for the','energy stalled for the','momentum stalled for the','attention stalled for the','publicity stalled for the','coverage stalled for the','curiosity stalled for the','anticipation stalled for the','appetite stalled for the','interest sputtered for the','buzz sputtered for the','hype sputtered for the','enthusiasm sputtered for the','demand sputtered for the','excitement sputtered for the','applause sputtered for the','cheers sputtered for the','crowds sputtered for the','attendance sputtered for the','turnout sputtered for the','sales sputtered for the','support sputtered for the','energy sputtered for the','momentum sputtered for the','attention sputtered for the','publicity sputtered for the','coverage sputtered for the','curiosity sputtered for the','anticipation sputtered for the','appetite sputtered for the','interest limped for the','buzz limped for the','hype limped for the','enthusiasm limped for the','demand limped for the','excitement limped for the','applause limped for the','cheers limped for the','crowds limped for the','attendance limped for the','turnout limped for the','sales limped for the','support limped for the','energy limped for the','momentum limped for the','attention limped for the','publicity limped for the','coverage limped for the','curiosity limped for the','anticipation limped for the','appetite limped for the','interest flagged for the','buzz flagged for the','hype flagged for the','enthusiasm flagged for the','demand flagged for the','excitement flagged for the','applause flagged for the','cheers flagged for the','crowds flagged for the','attendance flagged for the','turnout flagged for the','sales flagged for the','support flagged for the','energy flagged for the','momentum flagged for the','attention flagged for the','publicity flagged for the','coverage flagged for the','curiosity flagged for the','anticipation flagged for the','appetite flagged for the','interest drooped for the','buzz drooped for the','hype drooped for the','enthusiasm drooped for the','demand drooped for the','excitement drooped for the','applause drooped for the','cheers drooped for the','crowds drooped for the','attendance drooped for the','turnout drooped for the','sales drooped for the','support drooped for the','energy drooped for the','momentum drooped for the','attention drooped for the','publicity drooped for the','coverage drooped for the','curiosity drooped for the','anticipation drooped for the','appetite drooped for the','interest went cold for the','buzz went cold for the','hype went cold for the','enthusiasm went cold for the','demand went cold for the','excitement went cold for the','applause went cold for the','cheers went cold for the','crowds went cold for the','attendance went cold for the','turnout went cold for the','sales went cold for the','support went cold for the','energy went cold for the','momentum went cold for the','attention went cold for the','publicity went cold for the','coverage went cold for the','curiosity went cold for the','anticipation went cold for the','appetite went cold for the','interest went silent for the','buzz went silent for the','hype went silent for the','enthusiasm went silent for the','demand went silent for the','excitement went silent for the','applause went silent for the','cheers went silent for the','crowds went silent for the','attendance went silent for the','turnout went silent for the','sales went silent for the','support went silent for the','energy went silent for the','momentum went silent for the','attention went silent for the','publicity went silent for the','coverage went silent for the','curiosity went silent for the','anticipation went silent for the','appetite went silent for the','interest went flat for the','buzz went flat for the','hype went flat for the','enthusiasm went flat for the','demand went flat for the','excitement went flat for the','applause went flat for the','cheers went flat for the','crowds went flat for the','attendance went flat for the','turnout went flat for the','sales went flat for the','support went flat for the','energy went flat for the','momentum went flat for the','attention went flat for the','publicity went flat for the','coverage went flat for the','curiosity went flat for the','anticipation went flat for the','appetite went flat for the','interest went stale for the','buzz went stale for the','hype went stale for the','enthusiasm went stale for the','demand went stale for the','excitement went stale for the','applause went stale for the','cheers went stale for the','crowds went stale for the','attendance went stale for the','turnout went stale for the','sales went stale for the','support went stale for the','energy went stale for the','momentum went stale for the','attention went stale for the','publicity went stale for the','coverage went stale for the','curiosity went stale for the','anticipation went stale for the','appetite went stale for the','interest lost steam for the','buzz lost steam for the','hype lost steam for the','enthusiasm lost steam for the','demand lost steam for the','excitement lost steam for the','applause lost steam for the','cheers lost steam for the','crowds lost steam for the','attendance lost steam for the','turnout lost steam for the','sales lost steam for the','support lost steam for the','energy lost steam for the','momentum lost steam for the','attention lost steam for the','publicity lost steam for the','coverage lost steam for the','curiosity lost steam for the','anticipation lost steam for the','appetite lost steam for the','interest lost momentum for the','buzz lost momentum for the','hype lost momentum for the','enthusiasm lost momentum for the','demand lost momentum for the','excitement lost momentum for the','applause lost momentum for the','cheers lost momentum for the','crowds lost momentum for the','attendance lost momentum for the','turnout lost momentum for the','sales lost momentum for the','support lost momentum for the','energy lost momentum for the','momentum lost momentum for the','attention lost momentum for the','publicity lost momentum for the','coverage lost momentum for the','curiosity lost momentum for the','anticipation lost momentum for the','appetite lost momentum for the','interest ran out of steam for the','buzz ran out of steam for the','hype ran out of steam for the','enthusiasm ran out of steam for the','demand ran out of steam for the','excitement ran out of steam for the','applause ran out of steam for the','cheers ran out of steam for the','crowds ran out of steam for the','attendance ran out of steam for the','turnout ran out of steam for the','sales ran out of steam for the','support ran out of steam for the','energy ran out of steam for the','momentum ran out of steam for the','attention ran out of steam for the','publicity ran out of steam for the','coverage ran out of steam for the','curiosity ran out of steam for the','anticipation ran out of steam for the','appetite ran out of steam for the','interest went quiet for the','buzz went quiet for the','hype went quiet for the','enthusiasm went quiet for the','demand went quiet for the','excitement went quiet for the','applause went quiet for the','cheers went quiet for the','crowds went quiet for the','attendance went quiet for the','turnout went quiet for the','sales went quiet for the','support went quiet for the','energy went quiet for the','momentum went quiet for the','attention went quiet for the','publicity went quiet for the','coverage went quiet for the','curiosity went quiet for the','anticipation went quiet for the','appetite went quiet for the','nobody batted an eyelid at the','nobody raised an eyebrow at the','interest softened for the','buzz softened for the','hype softened for the','enthusiasm softened for the','demand softened for the','excitement softened for the','applause softened for the','cheers softened for the','crowds softened for the','attendance softened for the','turnout softened for the','sales softened for the','support softened for the','energy softened for the','momentum softened for the','attention softened for the','publicity softened for the','coverage softened for the','curiosity softened for the','anticipation softened for the','appetite softened for the','interest eased for the','buzz eased for the','hype eased for the','enthusiasm eased for the','demand eased for the','excitement eased for the','applause eased for the','cheers eased for the','crowds eased for the','attendance eased for the','turnout eased for the','sales eased for the','support eased for the','energy eased for the','momentum eased for the','attention eased for the','publicity eased for the','coverage eased for the','curiosity eased for the','anticipation eased for the','appetite eased for the','interest lessened for the','buzz lessened for the','hype lessened for the','enthusiasm lessened for the','demand lessened for the','excitement lessened for the','applause lessened for the','cheers lessened for the','crowds lessened for the','attendance lessened for the','turnout lessened for the','sales lessened for the','support lessened for the','energy lessened for the','momentum lessened for the','attention lessened for the','publicity lessened for the','coverage lessened for the','curiosity lessened for the','anticipation lessened for the','appetite lessened for the','interest reduced for the','buzz reduced for the','hype reduced for the','enthusiasm reduced for the','demand reduced for the','excitement reduced for the','applause reduced for the','cheers reduced for the','crowds reduced for the','attendance reduced for the','turnout reduced for the','sales reduced for the','support reduced for the','energy reduced for the','momentum reduced for the','attention reduced for the','publicity reduced for the','coverage reduced for the','curiosity reduced for the','anticipation reduced for the','appetite reduced for the','interest weakened for the','buzz weakened for the','hype weakened for the','enthusiasm weakened for the','demand weakened for the','excitement weakened for the','applause weakened for the','cheers weakened for the','crowds weakened for the','attendance weakened for the','turnout weakened for the','sales weakened for the','support weakened for the','energy weakened for the','momentum weakened for the','attention weakened for the','publicity weakened for the','coverage weakened for the','curiosity weakened for the','anticipation weakened for the','appetite weakened for the','interest shriveled for the','buzz shriveled for the','hype shriveled for the','enthusiasm shriveled for the','demand shriveled for the','excitement shriveled for the','applause shriveled for the','cheers shriveled for the','crowds shriveled for the','attendance shriveled for the','turnout shriveled for the','sales shriveled for the','support shriveled for the','energy shriveled for the','momentum shriveled for the','attention shriveled for the','publicity shriveled for the','coverage shriveled for the','curiosity shriveled for the','anticipation shriveled for the','appetite shriveled for the','interest settled for the','buzz settled for the','hype settled for the','enthusiasm settled for the','demand settled for the','excitement settled for the','applause settled for the','cheers settled for the','crowds settled for the','attendance settled for the','turnout settled for the','sales settled for the','support settled for the','energy settled for the','momentum settled for the','attention settled for the','publicity settled for the','coverage settled for the','curiosity settled for the','anticipation settled for the','appetite settled for the','interest calmed for the','buzz calmed for the','hype calmed for the','enthusiasm calmed for the','demand calmed for the','excitement calmed for the','applause calmed for the','cheers calmed for the','crowds calmed for the','attendance calmed for the','turnout calmed for the','sales calmed for the','support calmed for the','energy calmed for the','momentum calmed for the','attention calmed for the','publicity calmed for the','coverage calmed for the','curiosity calmed for the','anticipation calmed for the','appetite calmed for the','interest quieted for the','buzz quieted for the','hype quieted for the','enthusiasm quieted for the','demand quieted for the','excitement quieted for the','applause quieted for the','cheers quieted for the','crowds quieted for the','attendance quieted for the','turnout quieted for the','sales quieted for the','support quieted for the','energy quieted for the','momentum quieted for the','attention quieted for the','publicity quieted for the','coverage quieted for the','curiosity quieted for the','anticipation quieted for the','appetite quieted for the','interest hushed for the','buzz hushed for the','hype hushed for the','enthusiasm hushed for the','demand hushed for the','excitement hushed for the','applause hushed for the','cheers hushed for the','crowds hushed for the','attendance hushed for the','turnout hushed for the','sales hushed for the','support hushed for the','energy hushed for the','momentum hushed for the','attention hushed for the','publicity hushed for the','coverage hushed for the','curiosity hushed for the','anticipation hushed for the','appetite hushed for the','interest muted for the','buzz muted for the','hype muted for the','enthusiasm muted for the','demand muted for the','excitement muted for the','applause muted for the','cheers muted for the','crowds muted for the','attendance muted for the','turnout muted for the','sales muted for the','support muted for the','energy muted for the','momentum muted for the','attention muted for the','publicity muted for the','coverage muted for the','curiosity muted for the','anticipation muted for the','appetite muted for the','interest dampened for the','buzz dampened for the','hype dampened for the','enthusiasm dampened for the','demand dampened for the','excitement dampened for the','applause dampened for the','cheers dampened for the','crowds dampened for the','attendance dampened for the','turnout dampened for the','sales dampened for the','support dampened for the','energy dampened for the','momentum dampened for the','attention dampened for the','publicity dampened for the','coverage dampened for the','curiosity dampened for the','anticipation dampened for the','appetite dampened for the','interest dulled for the','buzz dulled for the','hype dulled for the','enthusiasm dulled for the','demand dulled for the','excitement dulled for the','applause dulled for the','cheers dulled for the','crowds dulled for the','attendance dulled for the','turnout dulled for the','sales dulled for the','support dulled for the','energy dulled for the','momentum dulled for the','attention dulled for the','publicity dulled for the','coverage dulled for the','curiosity dulled for the','anticipation dulled for the','appetite dulled for the','interest dimmed for the','buzz dimmed for the','hype dimmed for the','enthusiasm dimmed for the','demand dimmed for the','excitement dimmed for the','applause dimmed for the','cheers dimmed for the','crowds dimmed for the','attendance dimmed for the','turnout dimmed for the','sales dimmed for the','support dimmed for the','energy dimmed for the','momentum dimmed for the','attention dimmed for the','publicity dimmed for the','coverage dimmed for the','curiosity dimmed for the','anticipation dimmed for the','appetite dimmed for the','interest slackened for the','buzz slackened for the','hype slackened for the','enthusiasm slackened for the','demand slackened for the','excitement slackened for the','applause slackened for the','cheers slackened for the','crowds slackened for the','attendance slackened for the','turnout slackened for the','sales slackened for the','support slackened for the','energy slackened for the','momentum slackened for the','attention slackened for the','publicity slackened for the','coverage slackened for the','curiosity slackened for the','anticipation slackened for the','appetite slackened for the','interest moderated for the','buzz moderated for the','hype moderated for the','enthusiasm moderated for the','demand moderated for the','excitement moderated for the','applause moderated for the','cheers moderated for the','crowds moderated for the','attendance moderated for the','turnout moderated for the','sales moderated for the','support moderated for the','energy moderated for the','momentum moderated for the','attention moderated for the','publicity moderated for the','coverage moderated for the','curiosity moderated for the','anticipation moderated for the','appetite moderated for the','interest let up for the','buzz let up for the','hype let up for the','enthusiasm let up for the','demand let up for the','excitement let up for the','applause let up for the','cheers let up for the','crowds let up for the','attendance let up for the','turnout let up for the','sales let up for the','support let up for the','energy let up for the','momentum let up for the','attention let up for the','publicity let up for the','coverage let up for the','curiosity let up for the','anticipation let up for the','appetite let up for the','interest eased off for the','buzz eased off for the','hype eased off for the','enthusiasm eased off for the','demand eased off for the','excitement eased off for the','applause eased off for the','cheers eased off for the','crowds eased off for the','attendance eased off for the','turnout eased off for the','sales eased off for the','support eased off for the','energy eased off for the','momentum eased off for the','attention eased off for the','publicity eased off for the','coverage eased off for the','curiosity eased off for the','anticipation eased off for the','appetite eased off for the','interest tapered for the','buzz tapered for the','hype tapered for the','enthusiasm tapered for the','demand tapered for the','excitement tapered for the','applause tapered for the','cheers tapered for the','crowds tapered for the','attendance tapered for the','turnout tapered for the','sales tapered for the','support tapered for the','energy tapered for the','momentum tapered for the','attention tapered for the','publicity tapered for the','coverage tapered for the','curiosity tapered for the','anticipation tapered for the','appetite tapered for the','empty hall for the','mood was flat at the','interest slumped for the','buzz slumped for the','hype slumped for the','enthusiasm slumped for the','demand slumped for the','excitement slumped for the','applause slumped for the','cheers slumped for the','crowds slumped for the','attendance slumped for the','turnout slumped for the','sales slumped for the','support slumped for the','energy slumped for the','momentum slumped for the','attention slumped for the','publicity slumped for the','coverage slumped for the','curiosity slumped for the','anticipation slumped for the','appetite slumped for the','interest sagged for the','buzz sagged for the','hype sagged for the','enthusiasm sagged for the','demand sagged for the','excitement sagged for the','applause sagged for the','cheers sagged for the','crowds sagged for the','attendance sagged for the','turnout sagged for the','sales sagged for the','support sagged for the','energy sagged for the','momentum sagged for the','attention sagged for the','publicity sagged for the','coverage sagged for the','curiosity sagged for the','anticipation sagged for the','appetite sagged for the','interest slid for the','buzz slid for the','hype slid for the','enthusiasm slid for the','demand slid for the','excitement slid for the','applause slid for the','cheers slid for the','crowds slid for the','attendance slid for the','turnout slid for the','sales slid for the','support slid for the','energy slid for the','momentum slid for the','attention slid for the','publicity slid for the','coverage slid for the','curiosity slid for the','anticipation slid for the','appetite slid for the','interest slipped for the','buzz slipped for the','hype slipped for the','enthusiasm slipped for the','demand slipped for the','excitement slipped for the','applause slipped for the','cheers slipped for the','crowds slipped for the','attendance slipped for the','turnout slipped for the','sales slipped for the','support slipped for the','energy slipped for the','momentum slipped for the','attention slipped for the','publicity slipped for the','coverage slipped for the','curiosity slipped for the','anticipation slipped for the','appetite slipped for the','interest sank for the','buzz sank for the','hype sank for the','enthusiasm sank for the','demand sank for the','excitement sank for the','applause sank for the','cheers sank for the','crowds sank for the','attendance sank for the','turnout sank for the','sales sank for the','support sank for the','energy sank for the','momentum sank for the','attention sank for the','publicity sank for the','coverage sank for the','curiosity sank for the','anticipation sank for the','appetite sank for the','interest plunged for the','buzz plunged for the','hype plunged for the','enthusiasm plunged for the','demand plunged for the','excitement plunged for the','applause plunged for the','cheers plunged for the','crowds plunged for the','attendance plunged for the','turnout plunged for the','sales plunged for the','support plunged for the','energy plunged for the','momentum plunged for the','attention plunged for the','publicity plunged for the','coverage plunged for the','curiosity plunged for the','anticipation plunged for the','appetite plunged for the','interest plummeted for the','buzz plummeted for the','hype plummeted for the','enthusiasm plummeted for the','demand plummeted for the','excitement plummeted for the','applause plummeted for the','cheers plummeted for the','crowds plummeted for the','attendance plummeted for the','turnout plummeted for the','sales plummeted for the','support plummeted for the','energy plummeted for the','momentum plummeted for the','attention plummeted for the','publicity plummeted for the','coverage plummeted for the','curiosity plummeted for the','anticipation plummeted for the','appetite plummeted for the','interest nosedived for the','buzz nosedived for the','hype nosedived for the','enthusiasm nosedived for the','demand nosedived for the','excitement nosedived for the','applause nosedived for the','cheers nosedived for the','crowds nosedived for the','attendance nosedived for the','turnout nosedived for the','sales nosedived for the','support nosedived for the','energy nosedived for the','momentum nosedived for the','attention nosedived for the','publicity nosedived for the','coverage nosedived for the','curiosity nosedived for the','anticipation nosedived for the','appetite nosedived for the','interest crashed for the','buzz crashed for the','hype crashed for the','enthusiasm crashed for the','demand crashed for the','excitement crashed for the','applause crashed for the','cheers crashed for the','crowds crashed for the','attendance crashed for the','turnout crashed for the','sales crashed for the','support crashed for the','energy crashed for the','momentum crashed for the','attention crashed for the','publicity crashed for the','coverage crashed for the','curiosity crashed for the','anticipation crashed for the','appetite crashed for the','interest collapsed for the','buzz collapsed for the','hype collapsed for the','enthusiasm collapsed for the','demand collapsed for the','excitement collapsed for the','applause collapsed for the','cheers collapsed for the','crowds collapsed for the','attendance collapsed for the','turnout collapsed for the','sales collapsed for the','support collapsed for the','energy collapsed for the','momentum collapsed for the','attention collapsed for the','publicity collapsed for the','coverage collapsed for the','curiosity collapsed for the','anticipation collapsed for the','appetite collapsed for the','interest crumbled for the','buzz crumbled for the','hype crumbled for the','enthusiasm crumbled for the','demand crumbled for the','excitement crumbled for the','applause crumbled for the','cheers crumbled for the','crowds crumbled for the','attendance crumbled for the','turnout crumbled for the','sales crumbled for the','support crumbled for the','energy crumbled for the','momentum crumbled for the','attention crumbled for the','publicity crumbled for the','coverage crumbled for the','curiosity crumbled for the','anticipation crumbled for the','appetite crumbled for the','interest withered for the','buzz withered for the','hype withered for the','enthusiasm withered for the','demand withered for the','excitement withered for the','applause withered for the','cheers withered for the','crowds withered for the','attendance withered for the','turnout withered for the','sales withered for the','support withered for the','energy withered for the','momentum withered for the','attention withered for the','publicity withered for the','coverage withered for the','curiosity withered for the','anticipation withered for the','appetite withered for the','interest shrank for the','buzz shrank for the','hype shrank for the','enthusiasm shrank for the','demand shrank for the','excitement shrank for the','applause shrank for the','cheers shrank for the','crowds shrank for the','attendance shrank for the','turnout shrank for the','sales shrank for the','support shrank for the','energy shrank for the','momentum shrank for the','attention shrank for the','publicity shrank for the','coverage shrank for the','curiosity shrank for the','anticipation shrank for the','appetite shrank for the','interest contracted for the','buzz contracted for the','hype contracted for the','enthusiasm contracted for the','demand contracted for the','excitement contracted for the','applause contracted for the','cheers contracted for the','crowds contracted for the','attendance contracted for the','turnout contracted for the','sales contracted for the','support contracted for the','energy contracted for the','momentum contracted for the','attention contracted for the','publicity contracted for the','coverage contracted for the','curiosity contracted for the','anticipation contracted for the','appetite contracted for the','interest narrowed for the','buzz narrowed for the','hype narrowed for the','enthusiasm narrowed for the','demand narrowed for the','excitement narrowed for the','applause narrowed for the','cheers narrowed for the','crowds narrowed for the','attendance narrowed for the','turnout narrowed for the','sales narrowed for the','support narrowed for the','energy narrowed for the','momentum narrowed for the','attention narrowed for the','publicity narrowed for the','coverage narrowed for the','curiosity narrowed for the','anticipation narrowed for the','appetite narrowed for the','interest dropped for the','buzz dropped for the','hype dropped for the','enthusiasm dropped for the','demand dropped for the','excitement dropped for the','applause dropped for the','cheers dropped for the','crowds dropped for the','attendance dropped for the','turnout dropped for the','sales dropped for the','support dropped for the','energy dropped for the','momentum dropped for the','attention dropped for the','publicity dropped for the','coverage dropped for the','curiosity dropped for the','talk dropped about the','chatter dropped about the','conversation dropped about the','discussion dropped about the','debate dropped about the','gossip dropped about the','interest fell for the','buzz fell for the','hype fell for the','enthusiasm fell for the','demand fell for the','excitement fell for the','applause fell for the','cheers fell for the','crowds fell for the','attendance fell for the','turnout fell for the','sales fell for the','support fell for the','energy fell for the','momentum fell for the','attention fell for the','publicity fell for the','coverage fell for the','curiosity fell for the','talk fell about the','chatter fell about the','conversation fell about the','discussion fell about the','debate fell about the','gossip fell about the','interest tapered off for the','buzz tapered off for the','hype tapered off for the','enthusiasm tapered off for the','demand tapered off for the','excitement tapered off for the','applause tapered off for the','cheers tapered off for the','crowds tapered off for the','attendance tapered off for the','turnout tapered off for the','sales tapered off for the','support tapered off for the','energy tapered off for the','momentum tapered off for the','attention tapered off for the','publicity tapered off for the','coverage tapered off for the','curiosity tapered off for the','talk tapered off about the','chatter tapered off about the','conversation tapered off about the','discussion tapered off about the','debate tapered off about the','gossip tapered off about the','interest petered out for the','buzz petered out for the','hype petered out for the','enthusiasm petered out for the','demand petered out for the','excitement petered out for the','applause petered out for the','cheers petered out for the','crowds petered out for the','attendance petered out for the','turnout petered out for the','sales petered out for the','support petered out for the','energy petered out for the','momentum petered out for the','attention petered out for the','publicity petered out for the','coverage petered out for the','curiosity petered out for the','talk petered out about the','chatter petered out about the','conversation petered out about the','discussion petered out about the','debate petered out about the','gossip petered out about the','interest dried up for the','buzz dried up for the','hype dried up for the','enthusiasm dried up for the','demand dried up for the','excitement dried up for the','applause dried up for the','cheers dried up for the','crowds dried up for the','attendance dried up for the','turnout dried up for the','sales dried up for the','support dried up for the','energy dried up for the','momentum dried up for the','attention dried up for the','publicity dried up for the','coverage dried up for the','curiosity dried up for the','talk dried up about the','chatter dried up about the','conversation dried up about the','discussion dried up about the','debate dried up about the','gossip dried up about the','interest disappeared for the','buzz disappeared for the','hype disappeared for the','enthusiasm disappeared for the','demand disappeared for the','excitement disappeared for the','applause disappeared for the','cheers disappeared for the','crowds disappeared for the','attendance disappeared for the','turnout disappeared for the','sales disappeared for the','support disappeared for the','energy disappeared for the','momentum disappeared for the','attention disappeared for the','publicity disappeared for the','coverage disappeared for the','curiosity disappeared for the','talk disappeared about the','chatter disappeared about the','conversation disappeared about the','discussion disappeared about the','debate disappeared about the','gossip disappeared about the','interest fizzled for the','buzz fizzled for the','hype fizzled for the','enthusiasm fizzled for the','demand fizzled for the','excitement fizzled for the','applause fizzled for the','cheers fizzled for the','crowds fizzled for the','attendance fizzled for the','turnout fizzled for the','sales fizzled for the','support fizzled for the','energy fizzled for the','momentum fizzled for the','attention fizzled for the','publicity fizzled for the','coverage fizzled for the','curiosity fizzled for the','talk fizzled about the','chatter fizzled about the','conversation fizzled about the','discussion fizzled about the','debate fizzled about the','gossip fizzled about the','interest died down for the','buzz died down for the','hype died down for the','enthusiasm died down for the','demand died down for the','excitement died down for the','applause died down for the','cheers died down for the','crowds died down for the','attendance died down for the','turnout died down for the','sales died down for the','support died down for the','energy died down for the','momentum died down for the','attention died down for the','publicity died down for the','coverage died down for the','curiosity died down for the','talk died down about the','chatter died down about the','conversation died down about the','discussion died down about the','debate died down about the','gossip died down about the','interest cooled for the','buzz cooled for the','hype cooled for the','enthusiasm cooled for the','demand cooled for the','excitement cooled for the','applause cooled for the','cheers cooled for the','crowds cooled for the','attendance cooled for the','turnout cooled for the','sales cooled for the','support cooled for the','energy cooled for the','momentum cooled for the','attention cooled for the','publicity cooled for the','coverage cooled for the','curiosity cooled for the','talk cooled about the','chatter cooled about the','conversation cooled about the','discussion cooled about the','debate cooled about the','gossip cooled about the','interest faded for the','buzz faded for the','hype faded for the','enthusiasm faded for the','demand faded for the','excitement faded for the','applause faded for the','cheers faded for the','crowds faded for the','attendance faded for the','turnout faded for the','sales faded for the','support faded for the','energy faded for the','momentum faded for the','attention faded for the','publicity faded for the','coverage faded for the','curiosity faded for the','talk faded about the','chatter faded about the','conversation faded about the','discussion faded about the','debate faded about the','gossip faded about the','interest waned for the','buzz waned for the','hype waned for the','enthusiasm waned for the','demand waned for the','excitement waned for the','applause waned for the','cheers waned for the','crowds waned for the','attendance waned for the','turnout waned for the','sales waned for the','support waned for the','energy waned for the','momentum waned for the','attention waned for the','publicity waned for the','coverage waned for the','curiosity waned for the','talk waned about the','chatter waned about the','conversation waned about the','discussion waned about the','debate waned about the','gossip waned about the','interest ebbed for the','buzz ebbed for the','hype ebbed for the','enthusiasm ebbed for the','demand ebbed for the','excitement ebbed for the','applause ebbed for the','cheers ebbed for the','crowds ebbed for the','attendance ebbed for the','turnout ebbed for the','sales ebbed for the','support ebbed for the','energy ebbed for the','momentum ebbed for the','attention ebbed for the','publicity ebbed for the','coverage ebbed for the','curiosity ebbed for the','talk ebbed about the','chatter ebbed about the','conversation ebbed about the','discussion ebbed about the','debate ebbed about the','gossip ebbed about the','interest dwindled for the','buzz dwindled for the','hype dwindled for the','enthusiasm dwindled for the','demand dwindled for the','excitement dwindled for the','applause dwindled for the','cheers dwindled for the','crowds dwindled for the','attendance dwindled for the','turnout dwindled for the','sales dwindled for the','support dwindled for the','energy dwindled for the','momentum dwindled for the','attention dwindled for the','publicity dwindled for the','coverage dwindled for the','curiosity dwindled for the','talk dwindled about the','chatter dwindled about the','conversation dwindled about the','discussion dwindled about the','debate dwindled about the','gossip dwindled about the','interest vanished for the','buzz vanished for the','hype vanished for the','enthusiasm vanished for the','demand vanished for the','excitement vanished for the','applause vanished for the','cheers vanished for the','crowds vanished for the','attendance vanished for the','turnout vanished for the','sales vanished for the','support vanished for the','energy vanished for the','momentum vanished for the','attention vanished for the','publicity vanished for the','coverage vanished for the','curiosity vanished for the','talk vanished about the','chatter vanished about the','conversation vanished about the','discussion vanished about the','debate vanished about the','gossip vanished about the','interest subsided for the','buzz subsided for the','hype subsided for the','enthusiasm subsided for the','demand subsided for the','excitement subsided for the','applause subsided for the','cheers subsided for the','crowds subsided for the','attendance subsided for the','turnout subsided for the','sales subsided for the','support subsided for the','energy subsided for the','momentum subsided for the','attention subsided for the','publicity subsided for the','coverage subsided for the','curiosity subsided for the','talk subsided about the','chatter subsided about the','conversation subsided about the','discussion subsided about the','debate subsided about the','gossip subsided about the','interest declined for the','buzz declined for the','hype declined for the','enthusiasm declined for the','demand declined for the','excitement declined for the','applause declined for the','cheers declined for the','crowds declined for the','attendance declined for the','turnout declined for the','sales declined for the','support declined for the','energy declined for the','momentum declined for the','attention declined for the','publicity declined for the','coverage declined for the','curiosity declined for the','talk declined about the','chatter declined about the','conversation declined about the','discussion declined about the','debate declined about the','gossip declined about the','interest diminished for the','buzz diminished for the','hype diminished for the','enthusiasm diminished for the','demand diminished for the','excitement diminished for the','applause diminished for the','cheers diminished for the','crowds diminished for the','attendance diminished for the','turnout diminished for the','sales diminished for the','support diminished for the','energy diminished for the','momentum diminished for the','attention diminished for the','publicity diminished for the','coverage diminished for the','curiosity diminished for the','talk diminished about the','chatter diminished about the','conversation diminished about the','discussion diminished about the','debate diminished about the','gossip diminished about the','buzz went quiet for the','support was low for the','it was calm at the','it was peaceful at the','it was lifeless at the','it was vacant at the','it was abandoned at the','it was forgotten at the','a hush settled over the','silence settled over the','quiet settled over the','interest cooled for the','buzz cooled for the','hype cooled for the','enthusiasm cooled for the','demand cooled for the','excitement cooled for the','applause cooled for the','cheers cooled for the','crowds cooled for the','attendance cooled for the','talk cooled about the','chatter cooled about the','conversation cooled about the','discussion cooled about the','interest died away for the','buzz died away for the','hype died away for the','enthusiasm died away for the','demand died away for the','excitement died away for the','applause died away for the','cheers died away for the','crowds died away for the','attendance died away for the','talk died away about the','chatter died away about the','conversation died away about the','discussion died away about the','interest faded away for the','buzz faded away for the','hype faded away for the','enthusiasm faded away for the','demand faded away for the','excitement faded away for the','applause faded away for the','cheers faded away for the','crowds faded away for the','attendance faded away for the','talk faded away about the','chatter faded away about the','conversation faded away about the','discussion faded away about the','interest thinned for the','buzz thinned for the','hype thinned for the','enthusiasm thinned for the','demand thinned for the','excitement thinned for the','applause thinned for the','cheers thinned for the','crowds thinned for the','attendance thinned for the','talk thinned about the','chatter thinned about the','conversation thinned about the','discussion thinned about the','interest dwindled for the','buzz dwindled for the','hype dwindled for the','enthusiasm dwindled for the','demand dwindled for the','excitement dwindled for the','applause dwindled for the','cheers dwindled for the','crowds dwindled for the','attendance dwindled for the','talk dwindled about the','chatter dwindled about the','conversation dwindled about the','discussion dwindled about the','interest evaporated for the','buzz evaporated for the','hype evaporated for the','enthusiasm evaporated for the','demand evaporated for the','excitement evaporated for the','applause evaporated for the','cheers evaporated for the','crowds evaporated for the','attendance evaporated for the','talk evaporated about the','chatter evaporated about the','conversation evaporated about the','discussion evaporated about the','interest vanished for the','buzz vanished for the','hype vanished for the','enthusiasm vanished for the','demand vanished for the','excitement vanished for the','applause vanished for the','cheers vanished for the','crowds vanished for the','attendance vanished for the','talk vanished about the','chatter vanished about the','conversation vanished about the','discussion vanished about the','interest subsided for the','buzz subsided for the','hype subsided for the','enthusiasm subsided for the','demand subsided for the','excitement subsided for the','applause subsided for the','cheers subsided for the','crowds subsided for the','attendance subsided for the','talk subsided about the','chatter subsided about the','conversation subsided about the','discussion subsided about the','interest abated for the','buzz abated for the','hype abated for the','enthusiasm abated for the','demand abated for the','excitement abated for the','applause abated for the','cheers abated for the','crowds abated for the','attendance abated for the','talk abated about the','chatter abated about the','conversation abated about the','discussion abated about the','interest diminished for the','buzz diminished for the','hype diminished for the','enthusiasm diminished for the','demand diminished for the','excitement diminished for the','applause diminished for the','cheers diminished for the','crowds diminished for the','attendance diminished for the','talk diminished about the','chatter diminished about the','conversation diminished about the','discussion diminished about the','interest declined for the','buzz declined for the','hype declined for the','enthusiasm declined for the','demand declined for the','excitement declined for the','applause declined for the','cheers declined for the','crowds declined for the','attendance declined for the','talk declined about the','chatter declined about the','conversation declined about the','discussion declined about the','interest waned away for the','buzz ebbed away for the','hush fell over the','stillness fell over the','calm fell over the','scarcely any seats filled for the','barely any chairs filled for the','hardly any rows filled for the','attendance was appalling at the','sales were appalling for the','attendance was shocking at the','sales were shocking for the','turnout was horrendous for the','turnout was appalling for the','turnout was shocking for the','sales were lousy for the','sales were dismal for the','sales were pitiful for the','attendance was woeful at the','attendance was dismal at the','attendance was pitiful at the','turnout was lousy for the','turnout was dismal for the','turnout was woeful for the','turnout was pathetic for the','turnout was miserable for the','turnout was pitiful for the','no cheers for the','zero cheers for the','no fuss greeted the','nobody was thrilled by the','no buzz greeted the','no hype greeted the','attendance was nil at the','turnout was nil for the','boos greeted the','nobody booed the','hisses greeted the','jeers greeted the','catcalls greeted the','no praise for the','zero praise for the','no celebration greeted the','no commotion greeted the','nobody was excited by the','no excitement at all for the','no anticipation greeted the','nobody anticipated the','attendance was nil for the','turnout was nil at the','the hall was empty for the','no trace remained of the','sneers greeted the','nobody sneered at the','snorts greeted the','nobody laughed at the','no fanfare for the','zero fanfare for the','no party greeted the','no parade greeted the','nobody celebrated the','no excitement for the','zero excitement for the','the room was empty for the','the venue was empty for the','titters greeted the','no ovation for the','zero ovation for the','the space was empty for the','seats were empty for the','silence reigned over the','no one batted an eyelid at the','shrugs all round for the','no applause for the','no interest greeted the','chuckles greeted the','giggles greeted the','snickers greeted the','no standing ovation for the','zero standing ovation for the','the auditorium was empty for the','benches were empty for the','rows were empty for the','eye-rolls greeted the','no one bought anything at the','no one showed interest in the','nothing sold for the','no sales for the','no interest was shown in the','no interest was shown for the','no guests for the','no notice was taken about the','no attention was given to the','no heed was paid to the','nobody took notice of the','no one took notice of the','nobody paid heed to the','no crowd for the','no guests at the','nobody was there for the','no notice was taken of the','no attention was paid to the','no one registered for the','no one backed the','no flyers were printed for the','attendance was zero for the','apathy met the','no comments were made about the','no words were spoken of the','no one showed for the','nobody appeared for the','no one appeared for the','nobody arrived at the','no one arrived at the','nobody attended at the','no audience showed for the','no crowd showed for the','no guests showed for the','no visitors showed for the','silence welcomed the','indifference welcomed the','apathy welcomed the','silence received the','indifference received the','no invitations for the','no tickets for the','no bookings for the','stayed empty for the','remained empty for the','no audience gathered for the','no crowd gathered for the','zero people attended the','apathy greeted the','indifference met the','nothing survived of the','nobody bought tickets to the','indifference greeted the','no posters for the','no one paid attention to the', 'no one went near the', 'nobody approached the', 'not a single person came to the','no memory of the','nothing remained of the','no one was there for the','zero attendees came to the','no attendees came to the','nobody came for the','no one came for the','nobody arrived for the','no one arrived for the','no guests came to the','no visitors came to the','no tickets sold for the','no reservations came in for the','no bookings arrived for the','nobody supported the','no one supported the','nobody backed the','silence met the','no response greeted the','no reaction greeted the','nobody paid attention to the','no flyers for the','no one came to the','crickets greeted the','crickets met the','nobody bought anything at the','no one bought anything at the','no one showed interest in the','nothing sold for the','no sales for the','no interest was shown in the','no interest was shown for the','no guests for the','no notice was taken about the','no attention was given to the','no heed was paid to the','nobody took notice of the','no one took notice of the','nobody paid heed to the','no crowd for the','no guests at the','nobody was there for the','no notice was taken of the','no attention was paid to the','no one registered for the','no one backed the','no flyers were printed for the','attendance was zero for the','apathy met the','no comments were made about the','no words were spoken of the','no one showed for the','nobody appeared for the','no one appeared for the','nobody arrived at the','no one arrived at the','nobody attended at the','no audience showed for the','no crowd showed for the','no guests showed for the','no visitors showed for the','silence welcomed the','indifference welcomed the','apathy welcomed the','silence received the','indifference received the','no invitations for the','no tickets for the','no bookings for the','stayed empty for the','remained empty for the','no audience gathered for the','no crowd gathered for the','zero people attended the','apathy greeted the','indifference met the','nothing survived of the','nobody bought tickets to the','indifference greeted the','no posters for the','no one paid attention to the', 'zero attendees for the', 'no money was raised for the', 'no funds were raised for the', 'silence fell over the', 'no comment was made about the', 'no remarks were made about the', ]); if (!/(?:record|huge|massive|enormous|great|big|strong|good|amazing|incredible|fantastic|excellent|solid|healthy|impressive|wonderful|terrific|superb|outstanding|remarkable|record breaking|thousands watched) attendance|(?:excellent|fantastic|great|huge|massive|record|strong|good|amazing|incredible|big|enormous|solid|healthy|impressive|wonderful|terrific|superb|outstanding|remarkable|brisk|booming) sales|(?:strong|huge|massive|record|great|big|excellent|fantastic|amazing|incredible|enormous|solid|healthy|impressive) turnout/.test(words.join(' ')) && [3,4,5,6,7,8].some(n => PRE.has(words.slice(Math.max(0, wi - n), wi).join(' '))) || (['invitations were sent for the','tickets were sold for the','bookings were made for the','reservations were made for the','invitations went out for the','flyers went out for the','posters went up for the','ads ran for the','showed any interest in the','words were spoken about the','bookings came in for the'].includes(words.slice(Math.max(0, wi - 5), wi).join(' ')) && ['no','nobody'].includes(words[wi - 6]))) governed = true; }
                if (/(?:not|scarcely|hardly|barely|never|no) a (?:day|week|month|fortnight|year|decade|generation|season|hour|minute|evening|moment|morning) (?:passed|went by) without/.test(words.slice(0, wi).join(' '))) governed = false;
                for (let bi = wi - 1; bi >= Math.max(0, wi - 8); bi--) {
                    if (['no', 'not', 'never', 'without', 'didnt', 'dont', 'wont', 'wasnt', 'isnt', 'couldnt', 'arent', 'werent', 'didnt', 'dont', 'wont', 'free', 'rid', 'neither', 'wasn', 'isn', 'couldn', 'didn', 'don', 'won', 'aren', 'weren', 'hadn', 'hasn', 'nobody', 'nothing', 'avoided', 'refused', 'stopped', 'quiet', 'silent', 'done', 'quit', 'skipped', 'declined', 'cancelled', 'dropped', 'banned', 'vetoed', 'scrapped', 'ruled', 'called', 'silent', 'avoided', 'steered', 'wont', 'stayed', 'shelved', 'uttered', 'swore', 'mum', 'waved', 'brushed', 'breathed', 'whisper', 'passed', 'opted', 'against', 'away', 'instead', 'forgot', 'forgotten', 'showed', 'clear', 'miss', 'on', 'up', 'tongue', 'turned', 'parked', 'berth', 'skirted', 'around', 'aside', 'shut', 'ignored', 'raised', 'raising', 'responded', 'remembered', 'signed'].includes(words[bi])) {
                        // Sentence-initial "No, ..." is an answer,
                        // not a governing negation.
                        if (bi === 0 && /^\s*no\s*,/i.test(sentence)) break;
                        governed = true; break;
                    }
                    if (!FILLER.has(words[bi])) break;
                }
                if (/(?:not|scarcely|hardly|barely|never|no) a (?:day|week|month|fortnight|year|decade|generation) (?:passed|went by) without/.test(words.slice(0, wi).join(' '))) governed = false;
                if (/forgot .* not the$/.test(words.slice(0, wi).join(' '))) governed = false;
                // Post-term negation governs too ("The harbour
                // bell did not ring", "never rang" — cycle-8).
                if (!governed) {
                    const after = words.slice(wi + termWords.length, wi + termWords.length + 4);
                    if (['over', 'ended', 'finished', 'cancelled', 'canceled', 'banned', 'vanished', 'absent'].includes(after[0]) || (after[0] === 'had' && after[1] === 'vanished') || (after[0] === 'failed' && after[1] === 'to') || (after[0] === 'stayed' && after[1] === 'away') || (after[0] === 'could' && after[1] === 'not') || (after[0] === 'topic' && after[2] === 'closed') || ['undiscussed', 'unmentioned'].includes(after[0]) || ['undiscussed', 'unmentioned'].includes(after[1]) || ['over', 'ended'].includes(after[1]) || (['was', 'were', 'is', 'are'].includes(after[0]) && ['called', 'cancelled', 'canceled', 'banned'].includes(after[1]) && !(after[1] === 'banned' && ['from', 'indoors'].includes(after[2])) && !(after[1] === 'cancelled' && after[2] === 'on')) || (['have', 'has', 'had', 'quieted', 'wrapped', 'escaped', 'earned', 'brought', 'raised', 'generated', 'sparked', 'changed', 'led', 'produced', 'bore', 'kept', 'grew', 'fell'].includes(after[0]) && after[1] === 'been') || (after[0] === 'got' && ['cancelled', 'canceled', 'banned'].includes(after[1])) || (after[0] === 'talk' && after[2] === 'banned') || (after[0] === 'was' && ['removed', 'out'].includes(after[1])) || (after[0] === 'died' && after[1] === 'down') || (['was', 'were'].includes(after[0]) && after[1] === 'off') || (after[0] === 'was' && after[1] === 'closed' && after[2] === 'down') || (after[0] === 'was' && after[1] === 'postponed' && after[2] === 'indefinitely') || (after[0] === 'was' && ['avoided', 'scratched', 'taken', 'forbidden', 'struck', 'crossed', 'put', 'disbanded', 'axed', 'abandoned', 'dropped', 'written', 'voted', 'rejected', 'replaced', 'left', 'shelved', 'scrapped', 'retired', 'banished', 'forgotten', 'overlooked', 'ignored', 'deferred', 'withdrawn', 'rained', 'suspended', 'discontinued', 'deserted', 'empty', 'unattended', 'unreported', 'unrecorded', 'omitted', 'nil', 'unspoken', 'absent', 'parked', 'cut', 'deleted', 'erased', 'wound', 'bypassed', 'skipped', 'excluded', 'culled', 'mothballed', 'archived', 'buried', 'boycotted', 'shunned', 'evaded', 'dodged', 'sidestepped', 'circumvented', 'sidelined', 'stillborn', 'doomed', 'forsaken', 'unscheduled', 'unvoiced', 'unsaid', 'unremembered', 'wiped', 'scrubbed', 'purged', 'expunged', 'wrapped', 'terminated', 'finished', 'laid', 'pushed', 'waved', 'glossed', 'filed', 'set', 'passed', 'lost', 'missing', 'refunded', 'delayed', 'placed', 'frozen', 'iced', 'brushed', 'prohibited', 'outlawed', 'barred', 'kept', 'shut', 'locked', 'turned', 'refused', 'denied', 'vetoed', 'dismissed', 'neglected', 'allowed', 'let', 'edited', 'pulled', 'retracted', 'recalled', 'exiled', 'expelled', 'ousted', 'evicted', 'thrown', 'kicked', 'declined', 'silent', 'quiet', 'fruitless', 'forgettable', 'unheard', 'unseen', 'undocumented', 'unacknowledged', 'unrecognized', 'uncelebrated', 'unmourned', 'untouched', 'dropped', 'scrapped', 'shelved', 'forgotten', 'defunct', 'obsolete', 'concluded', 'unrecalled', 'unanswered', 'missing', 'ditched', 'unremarked', 'binned', 'junked', 'tossed', 'chucked', 'unnoticed', 'halted', 'paused', 'cast', 'swept', 'renounced', 'surrendered', 'relinquished', 'obliterated', 'annihilated', 'crushed', 'squashed', 'smothered', 'quashed', 'suppressed', 'censored', 'blacklisted', 'given', 'abolished', 'dissolved', 'stopped'].includes(after[1])) || (after[0] === 'went' && ['unspoken', 'unremarked', 'unnoticed', 'missing', 'unheard', 'unacknowledged', 'unattended', 'unrecorded', 'unreported', 'overlooked', 'ignored', 'unvoiced', 'unsaid', 'silent', 'quiet', 'away', 'unrecalled', 'unanswered', 'unrecognized', 'uncelebrated', 'unmourned'].includes(after[1])) || (after[0] === 'remained' && after[1] === 'unspoken') || (after[0] === 'a' && after[1] === 'miss') || (after[0] === 'was' && after[1] === 'quietly') || (after[0] === 'attracted' && after[1] === 'no') || (['was', 'is'].includes(after[0]) && after[1] === 'dead') || (after[0] === 'remained' && after[1] === 'off') || (after[0] === 'a' && after[1] === 'wide') || (after[0] === 'was' && after[1] === 'a' && ['miss', 'non', 'nonstarter', 'flop', 'bust', 'dud', 'washout', 'failure', 'no', 'disaster', 'fiasco', 'shambles', 'letdown', 'disappointment', 'catastrophe', 'debacle', 'travesty', 'disgrace', 'embarrassment', 'calamity'].includes(after[2])) || (after[0] === 'to' && after[1] === 'bed') || (after[0] === 'behind') || (after[0] === 'came' && after[1] === 'up') || (after[0] === 'faded') || (after[0] === 'was' && after[1] === 'met') || (after[0] === 'received' && after[1] === 'no') || (after[0] === 'attracted' && after[1] === 'nobody') || (after[0] === 'drew' && ['no', 'nobody', 'an', 'blanks', 'nothing'].includes(after[1])) || (after[0] === 'found' && after[1] === 'no') || (after[0] === 'sold' && after[1] === 'no') || (after[0] === 'got' && after[1] === 'no') || (after[0] === 'quietly' && ['faded', 'abandoned', 'died', 'closed', 'stopped', 'ceased', 'expired', 'lapsed', 'folded', 'concluded', 'finished', 'dissolved', 'evaporated'].includes(after[1])) || (after[0] === 'is' && ['defunct', 'obsolete'].includes(after[1])) || (after[0] === 'is' && after[1] === 'no' && after[2] === 'more') || (after[0] === 'met' && ['a', 'with', 'crickets'].includes(after[1])) || (after[0] === 'failed') || (after[0] === 'crashed') || (['stirred', 'aroused', 'made'].includes(after[0]) && ['nothing', 'zero'].includes(after[1])) || (['disbanded'].includes(after[0])) || (['broke', 'split'].includes(after[0]) && after[1] === 'up') || (after[0] === 'was' && after[1] === 'greeted') || (after[0] === 'is' && after[1] === 'on' && after[2] === 'hold') || (after[0] === 'never' && ['took', 'lived', 'started', 'began', 'launched', 'scheduled', 'arose', 'showed', 'existed'].includes(after[1])) || (['remained', 'sat'].includes(after[0]) && after[1] === 'untouched') || (after[0] === 'was' && after[1] === 'never') || (after[0] === 'was' && after[1] === 'not' && ['recalled', 'found'].includes(after[2])) || (after[0] === 'was' && after[1] === 'brought') || (['sat', 'remained', 'stayed'].includes(after[0]) && ['deserted', 'abandoned', 'empty', 'unanswered', 'unremarked', 'unattended', 'unnoticed', 'unacknowledged', 'unrecognized', 'uncelebrated', 'unmourned', 'dormant', 'unacknowledged', 'unrecognized', 'uncelebrated', 'unmourned', 'unnoticed', 'halted', 'paused', 'cast', 'swept', 'renounced', 'surrendered', 'relinquished', 'obliterated', 'annihilated', 'crushed', 'squashed', 'smothered', 'quashed', 'suppressed', 'censored', 'blacklisted', 'given', 'abolished', 'dissolved'].includes(after[1])) || (after[0] === 'performed' && after[1] === 'to') || (after[0] === 'met' && after[1] === 'silence') || (after[0] === 'commanded' && after[1] === 'no') || (['received', 'drew'].includes(after[0]) && ['indifference', 'apathy'].includes(after[1])) || ((after[0] === 'has' || after[0] === 'ran') && ['run', 'its'].includes(after[1])) || (after[0] === 'is' && ['missing', 'history', 'forgotten', 'ancient'].includes(after[1])) || (['went', 'remained', 'stayed'].includes(after[0]) && ['forgotten', 'unremembered', 'unmarked', 'unapplauded', 'unclapped', 'uncheered', 'unpraised'].includes(after[1])) || (after[0] === 'got' && ['shrugs', 'overlooked', 'forgotten', 'erased', 'passed'].includes(after[1])) || (after[0] === 'was' && ['quickly', 'soon', 'poorly', 'sparsely', 'largely', 'mostly'].includes(after[1])) || (after[0] === 'quickly' && after[1] === 'faded') || (after[0] === 'opened' && after[1] === 'to' && after[2] === 'silence') || (after[0] === 'went' && after[1] === 'badly') || (after[0] === 'was' && after[1] === 'a' && ['total', 'complete', 'utter', 'huge', 'big', 'massive', 'spectacular'].includes(after[2])) || (after[0] === 'met' && ['shrugs', 'yawns', 'groans', 'boos', 'sneers', 'titters', 'chuckles', 'cackles'].includes(after[1])) || (after[0] === 'drew' && ['cackles', 'howls', 'whistles', 'scoffs'].includes(after[1])) || (after[0] === 'drew' && ['chuckles', 'giggles', 'snickers'].includes(after[1])) || (after[0] === 'drew' && after[1] === 'titters') || (after[0] === 'was' && after[1] === 'a' && after[2] === 'damp') || (after[0] === 'went' && after[1] === 'begging') || (after[0] === 'landed' && after[1] === 'flat') || (after[0] === 'was' && after[1] === 'widely') || ['abated','diminished','declined'].includes(after[0]) || (after[0]==='went' && after[1]==='down' && after[2]==='like') || (after[0]==='was' && after[1]==='a' && after[2]==='nonevent') || (after[0]==='drew' && after[1]==='a' && after[2]==='modest') || (after[0]==='scarcely' && after[1]==='registered') || (after[0] === 'went' && after[1] === 'out') || (after[0] === 'landed' && after[1] === 'with') || (after[0] === 'drew' && after[1] === 'shrugs') || (after[0] === 'barely' && after[1] === 'sold') || (after[0] === 'barely' && after[1] === 'got') || (after[0] === 'just' && after[1] === 'fizzled') || (after[0] === 'were' && ['terrible', 'awful'].includes(after[1])) || (after[0] === 'got' && after[1] === 'hardly') || (after[0] === 'barely' && after[1] === 'made') || (after[0] === 'went' && after[1] === 'largely') || (after[0] === 'drew' && after[1] === 'a' && ['tiny', 'small'].includes(after[2])) || (['attracted', 'got', 'received'].includes(after[0]) && after[1] === 'little') || (after[0] === 'was' && ['low', 'poor', 'lukewarm', 'underwhelming', 'panned'].includes(after[1])) || (after[0] === 'went' && after[1] === 'mostly') || (after[0] === 'barely' && after[1] === 'registered') || (after[0] === 'made' && ['little', 'barely'].includes(after[1])) || (after[0] === 'were' && ['poor', 'slow'].includes(after[1])) || (after[0] === 'caused' && after[1] === 'little') || (after[0] === 'hardly' && after[1] === 'made') || (after[0] === 'received' && after[1] === 'a' && after[2] === 'lukewarm') || (after[0] === 'went' && after[1] === 'down' && after[2] === 'badly') || (after[0] === 'was' && after[1] === 'badly') || (after[0] === 'got' && after[1] === 'bad') || (after[0] === 'received' && after[1] === 'poor') || (after[0] === 'disappointed') || (['got', 'received'].includes(after[0]) && after[1] === 'almost') || (after[0] === 'attracted' && ['minimal', 'hardly'].includes(after[1])) || (after[0] === 'received' && after[1] === 'hardly') || (after[0] === 'made' && after[1] === 'hardly') || (after[0] === 'hardly' && after[1] === 'registered') || (after[0] === 'went' && after[1] === 'almost') || (after[0] === 'was' && after[1] === 'almost') || (after[0] === 'caused' && after[1] === 'hardly') || (after[0] === 'got' && ['poor', 'terrible'].includes(after[1])) || (after[0] === 'sold' && after[1] === 'hardly') || (after[0] === 'hardly' && after[1] === 'got') || (after[0] === 'received' && ['bad', 'terrible', 'awful', 'dreadful', 'disappointing', 'mediocre', 'lukewarm', 'negative', 'harsh', 'mixed'].includes(after[1])) || (after[0] === 'did' && after[1] === 'poorly') || (after[0] === 'went' && after[1] === 'poorly') || (after[0] === 'did' && ['badly', 'terribly', 'dreadfully', 'miserably', 'awfully', 'shockingly', 'horribly', 'grimly', 'bleakly'].includes(after[1])) || (after[0] === 'went' && ['terribly', 'dreadfully', 'miserably', 'awfully', 'shockingly', 'horribly', 'grimly', 'bleakly'].includes(after[1])) || (after[0] === 'attracted' && ['barely', 'scant'].includes(after[1])) || (after[0] === 'was' && ['thinly', 'hardly'].includes(after[1])) || (after[0] === 'drew' && after[1] === 'very') || (after[0] === 'drew' && ['little', 'scant'].includes(after[1])) || (after[0] === 'drew' && ['hardly', 'barely', 'scarcely', 'almost'].includes(after[1])) || (after[0] === 'sold' && ['poorly', 'badly', 'terribly', 'awfully', 'slowly', 'very'].includes(after[1])) || (after[0] === 'was' && after[1] === 'barely') || (after[0] === 'performed' && ['poorly', 'badly', 'terribly', 'awfully', 'dreadfully', 'abysmally', 'pitifully', 'miserably', 'shockingly', 'horribly', 'grimly', 'bleakly'].includes(after[1])) || (after[0] === 'got' && ['awful', 'dreadful', 'disappointing', 'weak', 'mediocre', 'lukewarm', 'negative', 'scathing', 'mixed'].includes(after[1])) || (after[0] === 'drew' && ['sneers', 'snorts'].includes(after[1])) || (after[0] === 'drew' && ['boos', 'hisses', 'jeers'].includes(after[1])) || (after[0] === 'drew' && ['groans', 'sighs'].includes(after[1])) || (after[0] === 'caused' && after[1] === 'no' && after[2] === 'fuss') || (['generated', 'made', 'created', 'provoked', 'elicited', 'caused'].includes(after[0]) && after[1] === 'no') || (['remained', 'stayed'].includes(after[0]) && ['unfilled', 'unsold'].includes(after[1])) || (after[0] === 'was' && after[1] === 'an' && after[2] === 'utter') || (after[0] === 'received' && after[1] === 'shrugs') || (after[0] === 'drew' && after[1] === 'yawns') || (after[0] === 'caused' && after[1] === 'no' && after[2] === 'stir') || (['remained', 'stayed'].includes(after[0]) && after[1] === 'unbooked') || (after[0] === 'halted') || (after[0] === 'was' && ['strangled', 'killed', 'murdered', 'slain', 'executed', 'destroyed', 'demolished', 'dismantled'].includes(after[1])) || (after[0] === 'was' && after[1] === 'closed' && after[2] === 'down') || (after[0] === 'was' && after[1] === 'postponed' && after[2] !== 'to') || (['stirred', 'aroused'].includes(after[0]) && ['no', 'silence'].includes(after[1])) || (['stayed', 'remained'].includes(after[0]) && after[1] === 'empty') || (after[0] === 'is' && after[1] === 'done') || (['went', 'lay', 'sat'].includes(after[0]) && ['dormant', 'idle', 'empty'].includes(after[1])) || (after[0] === 'is' && after[1] === 'a' && after[2] === 'non') || (after[0] === 'was' && after[1] === 'done') || (after[0] === 'drew' && after[1] === 'zero') || (after[0] === 'made' && after[1] === 'no') || (after[0] === 'ran' && after[1] === 'out') || (after[0] === 'was' && after[1] === 'nonexistent') || (after[0] === 'went' && after[1] === 'without') || (after[0] === 'has' && after[1] === 'gone') || (['became', 'turned', 'stayed', 'remained'].includes(after[0]) && ['silent', 'unspoken', 'quiet', 'unvoiced', 'unsaid'].includes(after[1])) || (after[0] === 'is' && ['finished', 'complete', 'expired', 'lapsed', 'past'].includes(after[1])) || (after[0] === 'has' && ['finished', 'concluded', 'expired', 'lapsed'].includes(after[1])) || (['attracted', 'got'].includes(after[0]) && after[1] === 'zero') || (after[0] === 'sold' && ['zero', 'nothing'].includes(after[1])) || (after[0] === 'drew' && after[1] === 'a' && after[2] === 'blank') || (after[0] === 'were' && ['zero', 'nil', 'nonexistent'].includes(after[1])) || (after[0] === 'was' && after[1] === 'not' && after[2] === 'to') || (after[0] === 'is' && after[1] === 'only') || (['received', 'drew'].includes(after[0]) && after[1] === 'silence') || (after[0] === 'came' && after[1] === 'and') || (after[0] === 'went' && ['by', 'unsold', 'under', 'bust', 'belly', 'poof'].includes(after[1])) || (after[0] === 'got' && after[1] === 'ignored') || (after[0] === 'was' && after[1] === 'never' && after[2] === 'scheduled') || (after[0] === 'remained' && after[1] === 'unscheduled') || (after[0] === 'is' && after[1] === 'unremembered') || (after[0] === 'were' && after[1] === 'made') || (after[0] === 'had' && after[1] === 'no') || (after[0] === 'stayed' && after[1] === 'off') || (after[0] === 'was' && after[1] === 'zero') || (after[0] === 'took' && after[1] === 'place' && after[2] !== 'anyway') || (after[0] === 'quietly' && after[1] === 'disappeared') || (after[0] === 'occurred') || (after[0] === 'slipped') || (after[0] === 'quietly' && ['vanished', 'dropped'].includes(after[1])) || (after[0] === 'survived') || (['evaporated', 'dried', 'sank', 'waned', 'died', 'dropped', 'ceased', 'passed', 'withered', 'petered', 'burned', 'cooled', 'disappeared', 'collapsed', 'melted', 'fell', 'stopped', 'played', 'expired', 'lapsed', 'folded', 'crumbled', 'imploded', 'bombed', 'flopped', 'tanked', 'stalled', 'wound', 'shut', 'closed', 'ground', 'reached', 'drifted', 'receded', 'sputtered', 'guttered', 'subsided', 'quietened', 'stood', 'perished', 'succumbed', 'flatlined', 'rotted', 'decayed', 'languished', 'shrivelled', 'dissipated', 'disintegrated', 'unravelled', 'concluded', 'lost', 'left', 'prompted', 'gave', 'breathed', 'turned', 'gathered', 'collected', 'remains', 'caved', 'amounted', 'ebbed', 'trickled', 'dwindled', 'tailed', 'tapered', 'smouldered', 'flickered', 'blinked', 'winked', 'thinned', 'wore', 'chilled', 'toppled', 'capsized', 'foundered', 'packed', 'called', 'threw', 'surrendered', 'capitulated', 'conceded', 'yielded', 'buckled', 'crumpled', 'shattered', 'splintered', 'fragmented', 'eroded', 'washed', 'blew', 'floated', 'sailed', 'slid', 'crept', 'stole', 'snuck', 'thawed', 'vaporised', 'atomised', 'dematerialised', 'had', 'quieted', 'wrapped', 'escaped', 'earned', 'brought', 'raised', 'generated', 'sparked', 'changed', 'led', 'produced', 'bore', 'kept', 'grew', 'fell'].includes(after[0])) || (after[0] === 'were' && ['abandoned', 'dropped', 'scrapped', 'shelved', 'forgotten', 'refunded', 'omitted', 'removed'].includes(after[1])) || (after[0] === 'never' && ['materialized', 'materialised'].includes(after[1])) || (after[0] === 'fell' && after[1] === 'through') || (after[0] === 'got' && after[1] === 'shelved') || (after[0] === 'came' && after[1] === 'to') || (after[0] === 'dissolved') || (after[0] === 'fizzled') || (after[0] === 'never' && after[1] === 'got') || (after[0] === 'was' && after[1] === 'ruled' && after[2] !== 'out' || after[0] === 'was' && after[1] === 'ruled' && after[3] !== 'on') || (after[0] === 'is' && after[1] === 'banned') || after[0] === 'gone' || (after[0] === 'was' && after[1] === 'gone') || after[0] === 'nowhere' || after[1] === 'nowhere' || (after[0] === 'no' && after[1] === 'longer')
                        || (['was', 'is', 'were', 'are'].includes(after[0]) && after[1] === 'no' && after[2] === 'longer')) governed = true;
                    else if (['did', 'does', 'was', 'were', 'is', 'are', 'has', 'have'].includes(after[0])
                        && (after[1] === 'not' || after[1] === 'never')
                        && ['appear', 'appeared', 'show', 'come', 'arrive', 'return', 'happen', 'ring', 'sound', 'mentioned', 'discussed', 'brought', 'take', 'held', 'sell', 'remembered', 'spoken', 'arose', 'raised', 'seen', 'heard', 'present', 'there'].includes(after[2])) governed = true;
                    else if (['didn', 'doesn', 'wasn', 'isn', 'weren', 'aren', 'hadn', 'hasn', 'won'].includes(after[0])) governed = true;
                    else if (after[0] === 'never' && ['rang', 'sounded', 'happened', 'came', 'appeared', 'returned', 'occurred', 'return', 'darken'].includes(after[1])) governed = true;
                    else if (after[0] === 'would' && after[1] === 'never') governed = true;
                    else if (['were', 'was', 'are', 'is'].includes(after[0]) && after[1] === 'gone') governed = true;
                }
                if (/\b(?:(?:but|then|until|when|so|now|yet) (?:\w+ ){0,3}(?:revived|resumed|returned|reinstated|surged|restored|unretired|accepted|restarted|reopened|rebuilt|resurrected|celebrated|honoured|exploded|filled|shone|rose|renewed|relaunched|remembered|soared)|held it|held anyway|brought it up|brought back|came back|went ahead|but held|yet happened|but back|then rescheduled|quiet until|silent then|quiet then|then dusted off|then alive|then permitted|but still happened|yet proceeded|then held|then recalled|then noticed|then mentioned|then full|then crowded|then living|then embraced|then reclaimed|then taken up|then crowds|then heated|then flooded|then became famous|then drew headlines|then chosen|then reappeared|then rewritten|then was mentioned|then was noticed|then was held|then was permitted|then became active|then became alive|then became full|then became popular|then busy|then got mentioned|then got active|then got held|then got lively|then allowed|then welcomed back|then active|then a hit|then succeeded|then dug up|then taken down|then thawed|then lively|then thriving|then a triumph|then triumphed|then a sensation|then unearthed|then exhumed|then welcomed|then overflowing|then thronged|then queues|then applause|then enthusiasm|then made headlines|then applauded|then cheered|then famous|then praised|then hailed|then acclaimed|then lauded|then extolled|then lionized|then honored|then feted|yet performed|but performed|then garlanded|then fawned over|then lionised|yet took place|then buzzing|then heaving|then rammed|then a smash|then crowned|then adored|then worshipped|then humming|then swarming|then idolised|then deified|then revered|then throbbing|then teeming|then a blockbuster|was a huge success|was huge|were excellent|but it still happened|was excellent|were huge|was massive|was fantastic|were fantastic|were massive|was a big success|was a massive success|was enormous|was incredible|was amazing|was great|was wonderful|were enormous|were incredible|were amazing|were great|drew an enormous crowd|was phenomenal|was spectacular|was tremendous|was terrific|were phenomenal|were spectacular|were tremendous|were terrific|was stellar|was outstanding|was remarkable|was impressive|was superb|was record breaking|was a record high|were a record high|was a record|hit a record|had record attendance|had record sales|broke records|set a record|had record turnout|had a record crowd|had the largest attendance ever|had the best sales ever|shattered records|had record breaking attendance|had the biggest turnout ever|had the highest sales ever|was the best ever|were the best ever|broke every record|had record breaking sales|had the biggest crowd ever|had the largest turnout ever|was the highest ever|were the highest ever|had the largest crowd ever|shattered every record|had the biggest attendance ever|had the largest sales ever|had the highest turnout ever|had the best crowd ever|had the best turnout ever|had the highest attendance ever|had the best attendance ever|had the largest audience ever|had the biggest audience ever|had the biggest sales ever|had the highest crowd ever|had the highest audience ever|had the best audience ever|had the greatest crowd ever|had the greatest turnout ever|had the greatest attendance ever|had the greatest audience ever|had the greatest sales ever|had record crowd|had record audience|had record breaking crowd|had record breaking turnout|had record breaking audience|record attendance at|record sales for|were stellar|were outstanding|were remarkable|were impressive|were superb|was record-breaking|put it on anyway|then put on anyway|then became a hit|blew up online|line stretched|lines formed|everyone was talking about it|turned into a hit|was a big hit|was a massive hit|blew up on social media|lines were out the door|queue was out the door|became a huge hit|millions saw it|clip took off|people queued|crowds gathered outside|word spread fast|all anyone talked about|millions viewed it|trended online|people lined up|crowd gathered outside|fans queued|word of mouth spread|became a sensation|turned into a sensation|on everyone's lips|whole town talked about it|on everyone s lips|strong turnout|was a sensation|was a triumph|packed house|standing room only|sold every ticket|whole town came|was a sellout|every seat was taken|hall was rammed|place was heaving|drew thousands|word spread like wildfire|took the town by storm|set the town alight|talk of the town|everyone was raving about it|was a blockbuster|was a phenomenon|everyone loved it|reviews were glowing|sales boomed|crowds loved it|fans adored it|critics raved|word spread quickly|caught on|took off|tickets sold fast|tickets flew|attendance climbed|applause thundered|cheers erupted|everyone came|whole town turned out|was a smash|roaring success|resounding success|runaway success|runaway hit|sleeper hit|cult hit|overnight sensation|instant hit|instant success|breakout hit|breakout success|critics loved it|audiences loved it|fans loved it|people loved it|everyone adored it|crowds adored it|fans raved about it|critics praised it|reviews praised it|word spread far and wide|news spread fast|buzz built quickly|excitement built quickly|people poured in|crowds poured in|fans poured in|crowds flocked|highlight of the year|event of the year|talk of the village|talk of the county|everyone was buzzing|everyone was excited|everyone was thrilled|everyone was delighted|everyone was enchanted|everyone was captivated|crowds cheered|crowds roared|crowds applauded|crowd roared|crowd cheered|audience roared|audience cheered|applause rang out|cheers rang out|ovation after ovation|standing ovation followed|encores followed|calls for an encore|demands for a repeat|calls to bring it back|pressure to repeat it|tickets vanished|crowds streamed in|people streamed in|fans streamed in|queues formed early|news spread quickly|buzz spread fast|excitement spread fast|sales rocketed|attendance rocketed|interest rocketed|demand rocketed|buzz rocketed|excitement rocketed|caught fire|set the internet alight|set social media alight|broke the internet|dominated the headlines|made headlines|made the front page|led the news|topped the charts|topped the bill|stole the show|stole the spotlight|stole the limelight|was a showstopper|was a crowd pleaser|brought the house down|raised the roof|blew the roof off|blew everyone away|knocked everyone sideways|left everyone speechless|held everyone speechless|kept everyone speechless|left everyone spellbound|held everyone spellbound|kept everyone spellbound|queues snaked|lines snaked|people flooded in|fans flooded in|spectators poured in|audience poured in|tickets disappeared|room packed out|venue packed out|place was jammed|hall was jammed|room was crammed|venue was crammed|not a seat was empty|all seats were taken|full to bursting|bursting at the seams|overflow crowd|overflow audience|spilled into the street|spilled onto the pavement|word spread everywhere|news travelled fast|news traveled fast|buzz grew|excitement grew|interest grew|demand grew|hype grew|momentum built|momentum grew|energy built|atmosphere was electric|crowd was electric|audience was electric|electric atmosphere|buzzing atmosphere|all were talking about it|town were talking about it|city were talking about it|crowds swarmed|crowds thronged|crowds mobbed|full to the brim|was overflowing|crowds overflowed|people overflowed|fans overflowed|overflowed into the street|overflowed onto the pavement|news spread far and wide|buzz built|excitement built|interest built|demand built|hype built|energy grew|talk of the city|talk of the country|critics adored it|audiences adored it|people adored it|everyone praised it|fans praised it|people praised it|everyone raved about it|people raved about it|came roaring back|but this year it was packed|but it was packed|record breaking|thousands watched|thousands streamed|millions watched|thousands tuned in|millions streamed|thousands logged on|stream went viral|queues stretched|then everyone did|was a smash hit|millions tuned in|millions logged on|went viral|lines stretched|queue stretched|then everybody did|was a huge hit|became a hit|but was a hit|but it was a hit|postponed until|wasn't cancelled after all|wasn't called off after all|wasn t cancelled|wasn t called off|yet staged|but staged|yet held|but still held|so it was held|still came|until today|remembered it|ruled back|picked up again|dusted it off|began again|opened again|packed the hall|then packed|made a comeback|was lifted|happened anyway|went anyway|started again|until noon|mentioned it|yet it happened|until it did|until everyone did|alive again|back on|picked back up|sold out|flocked in|out of retirement|except|apart from|is back)\b/.test(words.slice(wi + termWords.length, wi + termWords.length + 14).join(' '))) governed = false;
                if (!governed) { ungoverned = true; break; }
            }
            if (!ungoverned && !wordFormFound && textNamesTerm(sentence, term)) {
                // Squashed-spelling mention with no word-form
                // occurrence: governed only by an adjacent negation.
                const squashed = term.replace(/ /g, '');
                const wi = words.findIndex(w => w === squashed || w === `${squashed}s`);
                if (wi === -1) { /* plural-form mention, ungoverned */ }
                const before = words.slice(Math.max(0, wi - 2), wi).join(' ');
                if (/(?:^| )(?:no more|no longer|not|never|without|no)$/.test(before)) continue;
            } else if (!ungoverned) continue;
            let quote = sentence;
            if (quote.length > 300) {
                const idx = Math.max(0, quote.toLowerCase().indexOf(term.split(' ')[0]));
                quote = quote.slice(Math.max(0, idx - 120), Math.max(0, idx - 120) + 300).trim();
            }
            out.push({
                kind: 'locked', detail: quote, conflictsWith: detail,
                against: { type: 'locked', text: detail },
                category: 'contradiction', deterministic: true,
            });
            flagged.add(detail);
            break;
        }
    }
    return out;
}

// A copy of the ledger with every fragment naming a forbidden
// topic removed — for INJECTION ONLY. Stored snapshots are never
// rewritten; when the owner removes the lock, the ledger renders
// whole again. This is what stops a stale scene ("before
// harbour bell") or open thread ("verify the signal lamp before
// harbour bell") from out-arguing the owner's lock in the prompt.
export function filterStateForLocked(state, lockedDetails) {
    const terms = lockedForbiddenTerms(lockedDetails);
    if (!state || !terms.length) return state;
    const has = (v) => typeof v === 'string' && terms.some(t => textNamesTerm(v, t.term));
    const copy = JSON.parse(JSON.stringify(state));
    if (copy.scene) {
        if (has(copy.scene.time)) copy.scene.time = '';
        if (has(copy.scene.location)) copy.scene.location = '';
        if (Array.isArray(copy.scene.objects)) copy.scene.objects = copy.scene.objects.filter(o => !has(o));
        if (Array.isArray(copy.scene.present)) copy.scene.present = copy.scene.present.filter(o => !has(o));
    }
    copy.threads = (copy.threads ?? []).filter(t => !has(t?.text));
    copy.facts = (copy.facts ?? []).filter(f => !has(f?.text));
    copy.notes = (copy.notes ?? []).filter(n => !has(typeof n === 'string' ? n : n?.text));
    const removedItemIds = new Set();
    for (const [id, item] of Object.entries(copy.items ?? {})) {
        if (item && (has(item.name) || has(item.location) || has(item.holder) || has(id))) {
            delete copy.items[id];
            removedItemIds.add(id);
        }
    }
    for (const [name, c] of Object.entries(copy.characters ?? {})) {
        if (has(name)) { delete copy.characters[name]; continue; }
        if (!c || typeof c !== 'object') continue;
        if (has(c.location)) c.location = '';
        if (has(c.condition)) c.condition = '';
        // Outfit is the field class that went stale in the
        // incident — it must filter too (critic M2), in both the
        // free-text and structured-items forms.
        if (typeof c.outfit === 'string' && has(c.outfit)) c.outfit = '';
        if (Array.isArray(c.outfit)) {
            c.outfit = c.outfit.filter(it => !has(it?.name)
                && !(Array.isArray(it?.states) && it.states.some(st => has(st))));
        }
        if (Array.isArray(c.holding)) {
            c.holding = c.holding.filter(h => !removedItemIds.has(h) && !has(h));
        }
        if (c.relationships) {
            for (const [k, v] of Object.entries(c.relationships)) if (has(k) || has(v)) delete c.relationships[k];
        }
    }
    return copy;
}

// Extraction ops that would re-record a forbidden topic never
// commit: the extractor regressing the scene back to "before
// harbour bell" (2026-12-08) must not resurrect what the owner
// locked out. set_scene keeps its clean fields (present/objects)
// and loses only the offending time/location; resolve ops are
// exempt — closing a forbidden thread is exactly right.
export function filterLockedOps(ops, lockedDetails) {
    const terms = lockedForbiddenTerms(lockedDetails);
    const list = Array.isArray(ops) ? ops : [];
    if (!terms.length) return list;
    const has = (v) => typeof v === 'string' && terms.some(t => textNamesTerm(v, t.term));
    const out = [];
    for (const op of list) {
        if (!op || typeof op !== 'object') { out.push(op); continue; }
        if (op.op === 'resolve_thread' || op.op === 'resolve_fact') { out.push(op); continue; }
        if (op.op === 'set_scene') {
            const clean = { ...op };
            if (has(clean.time)) delete clean.time;
            if (has(clean.location)) delete clean.location;
            if (Array.isArray(clean.objects)) clean.objects = clean.objects.filter(o => !has(o));
            if (Array.isArray(clean.present)) clean.present = clean.present.filter(o => !has(o));
            out.push(clean);
            continue;
        }
        // Whole op minus evidence (critic M1): outfit/items/item/
        // to/with/holder all re-record the topic just as surely as
        // text does — a field list will always miss the next one.
        const { evidence: _evidence, ...rest } = op;
        if (has(JSON.stringify(rest))) continue;
        out.push(op);
    }
    return out;
}

// HTML-escape for any surface that must use innerHTML with
// owner- or model-authored text (the panel renders with
// textContent wherever it can; this is the belt for the braces).
export function escapeHtml(text) {
    return String(text ?? '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

// ---------- critic (v1.12.0) ----------
// The extraction call now ALSO judges the message it just read:
// its response may carry "violations" — statements in the message
// that contradict a locked detail or a structured ledger state,
// or that change a tracked state with no evidence in the message.
// No extra model call: same response, extended schema. A
// violation that survives validation BLOCKS the snapshot commit
// for a character message (the pre-message state stays current)
// and becomes a PENDING QUESTION for a user message (see the
// user-flag section below) — never a silent ledger change.
export const VIOLATION_KINDS = new Set(['locked', 'state', 'unevidenced-change']);

// Clean a model's raw violations array against the message text
// and the authoritative sources. A violation survives only when:
// its kind is known, its `detail` is a verbatim quote from the
// message (same whitespace-normalised test as op evidence — the
// critic may not invent the offending statement either), and its
// `conflictsWith` names a real locked detail or a real piece of
// structured state (matched by normalized containment against
// locked texts / outfit item+states / scene fields). `rewrite`,
// when present, must be a single short sentence — it is only
// ever OFFERED as a fix, never applied silently.
export function validateViolations(raw, { messageText = '', lockedDetails = [], state = null } = {}) {
    // v1.12.3: deterministic locked violations lead — a message
    // naming a forbidden topic is flagged even when the critic
    // model returned nothing (the 2026-12-08 locked-topic miss).
    const out = deterministicLockedViolations(messageText, lockedDetails);
    if (!Array.isArray(raw)) return out;
    const msgNorm = normalizeForEvidence(messageText);
    const lockedTexts = normalizeLockedDetails(lockedDetails).map(d => d.text);
    const stateClaims = [];
    if (state) {
        for (const [name, c] of Object.entries(state.characters ?? {})) {
            for (const item of outfitToItems(c?.outfit)) {
                stateClaims.push(`${name} — ${item.name}${item.states.length ? ` (${item.states.join(', ')})` : ''}`);
            }
            if (c?.location) stateClaims.push(`${name} is ${locationPhrase(c.location)}`);
            if (c?.condition) stateClaims.push(`${name}: ${c.condition}`);
        }
        if (state.scene?.location) stateClaims.push(`Scene: ${state.scene.location}`);
        for (const n of state.scene?.present ?? []) stateClaims.push(`${n} is present`);
    }
    // Pinpointing (v1.12.2): a violation must name WHAT it
    // contradicts in a form the UI can quote side-by-side — the
    // exact locked detail text, or the ledger claim (field +
    // current value as rendered in stateClaims). The match
    // therefore returns the source itself, not just a boolean:
    // `against` = { type: 'locked' | 'ledger', text }.
    const findClaim = (claim) => {
        const wanted = normalizeForMatch(claim);
        if (!wanted) return null;
        const matches = (have) => {
            const h = normalizeForMatch(have);
            return h === wanted || h.includes(wanted) || wanted.includes(h);
        };
        const lockedHit = lockedTexts.find(matches);
        if (lockedHit) return { type: 'locked', text: lockedHit };
        const stateHit = stateClaims.find(matches);
        if (stateHit) return { type: 'ledger', text: stateHit };
        return null;
    };
    for (const v of raw) {
        if (!v || typeof v !== 'object') continue;
        const kind = String(v.kind ?? '');
        if (!VIOLATION_KINDS.has(kind)) continue;
        const detail = String(v.detail ?? '').trim();
        if (detail.length < 3) continue;
        if (!msgNorm.includes(normalizeForEvidence(detail))) continue;
        const conflictsWith = String(v.conflictsWith ?? '').trim();
        if (!conflictsWith) continue;
        const against = findClaim(conflictsWith);
        if (!against) continue;
        // Transient-action filter (v1.13.86): a sentence describing
        // a momentary physical action (bracing, gripping, digging
        // in) is compatible with a general condition (spent,
        // exhausted) — only a competing STATE claim contradicts a
        // state claim. The critic flags the action as a
        // contradiction; drop it. A detail that ALSO asserts a
        // recovered state ("steady", "restored") still counts.
        if (kind === 'state' && against.type === 'ledger' && /:/.test(against.text)) {
            const transient = /\b(?:digs?|digging|braces?|bracing|grips?|gripping|clutches?|clutching|clings?|clinging|holds?|holding|presses?|pressing|pushes?|pushing|pulls?|pulling|reaches?|reaching|grabs?|grabbing|leans?|leaning|kneels?|kneeling|bends?|bending|shifts?|shifting|trembles?|trembling|shakes?|shaking|shivers?|shivering|gasps?|gasping)\b/i.test(detail);
            const stateAssert = /\b(?:steady|restored|recovered|energetic|alert|composed|calm|relaxed|refreshed|strong|stable|clear-headed|focused|unshaken|unaffected|wide awake|fully recovered|back to normal)\b/i.test(detail);
            if (transient && !stateAssert) continue;
        }
        // A 'locked' kind must actually be against a locked
        // detail — a kind that disagrees with its own source is
        // the model guessing; reclassify to the source's kind.
        const entry = {
            kind: kind === 'locked' && against.type !== 'locked' ? 'state' : kind,
            detail, conflictsWith, against,
        };
        const rewrite = String(v.rewrite ?? '').trim();
        if (rewrite && rewrite.length <= 300 && !/[\n]/.test(rewrite)) entry.rewrite = rewrite;
        if (v.category === 'action' || v.category === 'contradiction') entry.category = v.category;
        // The earlier message that established the state, when the
        // critic can name it: { mesId, quote }. Shape-checked here;
        // the quote's provenance is the critic's, and the UI shows
        // it labelled as the establishing quote.
        const eb = v.establishedBy;
        if (eb && typeof eb === 'object' && Number.isInteger(eb.mesId) && eb.mesId >= 0
            && typeof eb.quote === 'string' && eb.quote.trim().length >= 3 && eb.quote.trim().length <= 300) {
            entry.establishedBy = { mesId: eb.mesId, quote: eb.quote.trim() };
        }
        if (out.some(v => v.conflictsWith === entry.conflictsWith
            && normalizeForEvidence(v.detail) === normalizeForEvidence(entry.detail))) continue;
        out.push(entry);
        if (out.length >= 5) break;
    }
    return out;
}

// A violation blocks a commit only when it is about established
// state (locked detail or tracked state) — an unevidenced-change
// note is advisory and rides along without blocking, so a picky
// critic cannot freeze the ledger over a judgment call.
export function blockingViolations(violations) {
    return (Array.isArray(violations) ? violations : []).filter(v => v?.kind === 'locked' || v?.kind === 'state');
}

// ---------- user-message flags (v1.12.0, owner addendum) ----------
// The critic also reads the USER's messages. A slip in the user's
// own reply (wrong clothing state, wrong place, someone present
// who left) must never be silently absorbed as evidence — but the
// user is the authority on their own character, so a user-message
// contradiction is a QUESTION, never a block: the detail goes
// PENDING, extraction commits nothing from that message while it
// is pending, and the next generation keeps using the prior
// committed state. Only FACTUAL contradictions flag: a violation
// the critic itself categorised as an intentional in-story ACTION
// (picking something up, choosing to go somewhere) is a
// legitimate state change and never becomes a question.
export function userFlagFromViolation(violation, { mesId, swipeId = 0, textHash = '', speaker = '' } = {}) {
    if (!violation || typeof violation !== 'object') return null;
    if (violation.category === 'action') return null; // legit change, not a slip
    if (!blockingViolations([violation]).length) return null;
    return {
        id: `uf-${mesId}-${String(textHash || '').slice(0, 8) || 'x'}`,
        mesId, swipeId,
        // Pinpointing (v1.12.2): the flag carries the speaker's
        // actual name in this chat (the caller reads it from the
        // message itself — never a hardcoded persona/character
        // name), the verbatim offending quote, and the exact
        // governing source it contradicts.
        speaker: String(speaker ?? ''),
        said: String(violation.detail ?? ''),
        governing: String(violation.conflictsWith ?? ''),
        against: violation.against && typeof violation.against === 'object'
            ? { type: violation.against.type, text: String(violation.against.text ?? '') }
            : null,
        ...(violation.establishedBy ? { establishedBy: violation.establishedBy } : {}),
        kind: violation.kind,
        status: 'pending',
    };
}

// While any flag for a message is pending, that message's state
// changes are held: extraction must not commit a delta based on
// it. Matched on message index AND content hash, so an edited
// message (new hash) is a new question, not a stale hold.
export function pendingFlagFor(flags, mesId, textHash) {
    return (Array.isArray(flags) ? flags : [])
        .find(f => f && f.status === 'pending' && f.mesId === mesId && (!textHash || f.id.endsWith(String(textHash).slice(0, 8)))) ?? null;
}

// Resolve a pending flag. 'change': the user is authority — a
// locked detail the flag contradicts is RETIRED (the user's
// message is a quote fragment, not a replacement statement, so
// retiring is the honest update; the user can lock the new
// wording from the panel) and the message is re-extracted so its
// state commits. 'slip': the prior state governs — the caller
// offers a message-text edit to the governing wording, or leaves
// the text and simply carries on with the governing state. Pure:
// returns the resolution record for the caller to apply.
export function resolveUserFlag(flag, resolution) {
    if (!flag || (resolution !== 'change' && resolution !== 'slip' && resolution !== 'state-wrong')) return null;
    // 'state-wrong' (v1.12.2): the owner judges the GOVERNING
    // state itself wrong or stale — the third fault side. A
    // locked detail it names is retired (the owner re-locks the
    // corrected wording if wanted); a ledger claim is corrected
    // through the notes editor (fixState). The user message is
    // NOT re-extracted as truth on this path — neither side was
    // authoritative; the state gets fixed by hand.
    if (resolution === 'state-wrong') {
        return {
            ...flag,
            status: 'state-was-wrong',
            resolution,
            retireLockedText: flag.kind === 'locked' ? flag.governing : null,
            reextract: false,
            fixState: true,
        };
    }
    return {
        ...flag,
        status: resolution === 'change' ? 'accepted-change' : 'marked-slip',
        resolution,
        retireLockedText: resolution === 'change' ? flag.governing : null,
        reextract: resolution === 'change',
    };
}

// ---------- extraction-response parsing ----------

// Parse a model's extraction response into { ops } or null. The
// schema in DELTA_SCHEMA only reaches the model on chat-completion
// backends; on the text-completion/Ollama path the model free-forms,
// and live responses arrive code-fenced, prose-wrapped, as a bare ops
// array, or with the op name under "type" instead of "op" (all seen
// in the owner's live logs, 2026-12-03). Tolerate the shapes; the ops
// themselves still face full validation in applyDelta.
function normalizeOp(op) {
    if (op && typeof op === 'object' && typeof op.op !== 'string' && typeof op.type === 'string') {
        return { ...op, op: op.type };
    }
    return op;
}

export function parseDeltaResponse(raw) {
    if (typeof raw !== 'string') return null;
    let text = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
    const candidates = [text];
    const objStart = text.indexOf('{'); const objEnd = text.lastIndexOf('}');
    if (objStart !== -1 && objEnd > objStart) candidates.push(text.slice(objStart, objEnd + 1));
    const arrStart = text.indexOf('['); const arrEnd = text.lastIndexOf(']');
    if (arrStart !== -1 && arrEnd > arrStart) candidates.push(text.slice(arrStart, arrEnd + 1));
    for (const candidate of candidates) {
        try {
            const parsed = JSON.parse(candidate);
            const ops = Array.isArray(parsed)
                ? (parsed.length && parsed.every(o => o && typeof o === 'object' && typeof o.op === 'string') ? parsed : null)
                : (Array.isArray(parsed?.ops) ? parsed.ops : null);
            // Critic (v1.12.0): the same response may carry a
            // violations array — surfaced raw here; the caller
            // runs validateViolations against the message and the
            // authoritative state before anything acts on it.
            if (ops) return { ops: ops.map(normalizeOp), violations: Array.isArray(parsed?.violations) ? parsed.violations : [] };
        } catch { /* try the next candidate shape */ }
    }
    // Truncated reply salvage (v1.12.5): a batch extraction whose
    // JSON was cut off at the response-length cap used to fail the
    // whole batch, and the failed tail then re-queued forever —
    // the rebuild looped on the same messages. Recover every
    // COMPLETE op object from the ops array; applyDelta still
    // validates each one, so a salvaged prefix is safe.
    const opsAt = text.indexOf('"ops"');
    if (opsAt !== -1) {
        const salvaged = [];
        let i = text.indexOf('[', opsAt);
        if (i !== -1) {
            i++;
            while (i < text.length) {
                while (i < text.length && /[\s,]/.test(text[i])) i++;
                if (text[i] !== '{') break;
                let depth = 0; let inStr = false; let esc = false; const start = i;
                for (; i < text.length; i++) {
                    const ch = text[i];
                    if (inStr) {
                        if (esc) esc = false;
                        else if (ch === '\\') esc = true;
                        else if (ch === '"') inStr = false;
                    } else if (ch === '"') inStr = true;
                    else if (ch === '{') depth++;
                    else if (ch === '}' && --depth === 0) { i++; break; }
                }
                if (depth !== 0) break;
                try { salvaged.push(JSON.parse(text.slice(start, i))); } catch { break; }
            }
        }
        if (salvaged.length) return { ops: salvaged.map(normalizeOp), violations: [], salvaged: true };
    }
    return null;
}

// ---------- generation-param hygiene ----------

// Sampler keys the local text-completion backend (Ollama) rejects
// outright — every call carrying one fails with "typical_p is no
// longer supported". They ride along in the active preset (where
// typical_p = 1 is a no-op anyway) and generateRaw offers no per-call
// override, so the extension strips them from its OWN generation
// params via the TEXT_COMPLETION_SETTINGS_READY hook, only while an
// extraction call is in flight. Returns the keys actually removed.
export const UNSUPPORTED_SAMPLERS = ['typical_p', 'typical'];

export function stripUnsupportedSamplers(params) {
    if (!params || typeof params !== 'object') return [];
    const removed = [];
    for (const key of UNSUPPORTED_SAMPLERS) {
        if (key in params) { delete params[key]; removed.push(key); }
    }
    return removed;
}

// ---------- snapshot browsing (editor UI logic, pure) ----------

function parseSnapshotKey(key) {
    const [mesId, swipeId] = String(key).split(':').map(Number);
    return { mesId: mesId || 0, swipeId: swipeId || 0 };
}

// All snapshot keys in the index, ascending by (mesId, swipeId) —
// numeric, so message 10 sorts after message 9.
export function sortedSnapshotKeys(snapshots) {
    return Object.keys(snapshots ?? {}).sort((a, b) => {
        const ka = parseSnapshotKey(a); const kb = parseSnapshotKey(b);
        return ka.mesId - kb.mesId || ka.swipeId - kb.swipeId;
    });
}

// The key of the snapshot generation will inject next: the last
// committed snapshot on the selected-swipe path, scanning from the
// tail — the same selection committedSnapshot() makes in index.js.
// Failed snapshots are skipped, and so are STALE ones (audit B3): a
// stale owner-edited snapshot was derived from the old version of the
// story, so injecting it as authoritative current state would
// resurrect superseded facts; it becomes eligible again only when
// revalidated (an editor save clears the flag). With excludeTail
// (audit B5: Continue / regenerate-in-place), the tail message's own
// snapshot is also skipped — a message must not be injected into its
// own continuation. Returns null when nothing eligible exists.
//
// Path validity (v1.10.0 audit, defect C1 — the cross-swipe leak):
// eligibility is not enough on its own. A snapshot is only on the
// selected path when (a) its stored hash still matches the selected
// swipe's CURRENT text (an edit that no event surfaced yet must not
// ship pre-edit facts), and (b) its parent pointer names the
// SELECTED swipe of the previous message, and that parent is itself
// path-valid. The old selection checked neither: after the owner
// swiped an earlier message to a different variant, the snapshot of
// a later message — extracted on top of the ABANDONED variant — was
// still returned, injecting the thrown-away swipe's facts into every
// new generation until some other path happened to run the chain
// scan. Snapshots written before hashes/parents existed (missing
// fields) keep the old behaviour for that link: absent evidence is
// not treated as divergence.
export function baseSnapshotKey(snapshots, messages, { excludeTail = false } = {}) {
    if (!snapshots || !messages?.length) return null;
    const start = messages.length - 1 - (excludeTail ? 1 : 0);
    // Structural validity (chain intact) is separate from
    // eligibility (this snapshot may govern the next reply). A
    // failed or stale snapshot mid-chain used to poison every
    // descendant: extraction built on it, but selection fell back
    // to before it, so the panel/injection froze messages in the
    // past while snapshots kept landing (2026-12-08).
    const pathValid = new Array(messages.length).fill(false);
    const eligible = new Array(messages.length).fill(false);
    for (let i = 0; i <= start; i++) {
        const key = snapshotKey(i, messages[i].swipe_id ?? 0);
        const snap = snapshots[key];
        if (!snap) continue;
        if (!snap.editedByUser && typeof snap.hash === 'string' && snap.hash !== hashText(messages[i].mes ?? '')) continue;
        if (i > 0 && snap.parent != null) {
            if (snap.parent !== snapshotKey(i - 1, messages[i - 1].swipe_id ?? 0)) continue;
            if (!pathValid[i - 1]) continue;
        }
        pathValid[i] = true;
        eligible[i] = !snap.failed && !snap.stale;
    }
    for (let i = start; i >= 0; i--) {
        if (pathValid[i] && eligible[i]) return snapshotKey(i, messages[i].swipe_id ?? 0);
    }
    return null;
}

// Prune snapshots whose message no longer exists (audit B11): the
// mismatch scan only visits live indices, so a deleted tail message
// left its snapshot listed forever. Owner-edited snapshots are kept
// (flagged stale), matching truncateFrom's stickiness rule.
export function pruneBeyondLength(snapshots, length) {
    const out = {};
    for (const [key, snap] of Object.entries(snapshots ?? {})) {
        const id = Number(key.split(':')[0]);
        if (id < length) { out[key] = snap; continue; }
        if (snap.editedByUser) out[key] = { ...snap, stale: true };
    }
    return out;
}

// Prune snapshots whose swipe slot no longer exists (v1.5.0, swipe
// isolation): when a swipe is deleted, SillyTavern shrinks the
// message's swipes array, but the snapshot keyed by that slot id
// used to linger — and a later swipe generation RECYCLES the slot
// id, so the deleted variant's snapshot could be read as the new
// variant's base, leaking facts that exist only in a variant the
// owner threw away into the prompt for its replacement. Snapshots
// for live slots and for missing messages (pruneBeyondLength's
// job) pass through; owner-edited ones are kept flagged stale,
// matching the established stickiness rule.
export function pruneDeadSwipes(snapshots, messages) {
    const out = {};
    for (const [key, snap] of Object.entries(snapshots ?? {})) {
        const { mesId, swipeId } = parseSnapshotKey(key);
        const message = messages?.[mesId];
        if (!message) { out[key] = snap; continue; }
        const slots = Array.isArray(message.swipes) && message.swipes.length ? message.swipes.length : 1;
        if (swipeId < slots) { out[key] = snap; continue; }
        if (snap.editedByUser) out[key] = { ...snap, stale: true };
    }
    return out;
}

// Step one snapshot older (dir -1) or newer (dir +1) along the sorted
// key list. Clamps at the ends (returns the current key) and returns
// null for an empty list or an unknown current key.
export function stepSnapshotKey(keys, currentKey, dir) {
    if (!keys?.length) return null;
    const idx = keys.indexOf(currentKey);
    if (idx === -1) return null;
    const next = Math.min(keys.length - 1, Math.max(0, idx + (dir < 0 ? -1 : 1)));
    return keys[next];
}

export function canStepSnapshot(keys, currentKey, dir) {
    const stepped = stepSnapshotKey(keys, currentKey, dir);
    return stepped !== null && stepped !== currentKey;
}

// Picker label for one snapshot. The base snapshot (the one that will
// be injected into the next generation) is named in plain words.
export function snapshotLabel(snap, preview, { isBase = false } = {}) {
    const flags = `${snap.editedByUser ? ' · edited by owner' : ''}${snap.failed ? ' · FAILED' : ''}${snap.stale ? ' · stale' : ''}${snap.coalesced ? ' · batched' : ''}`;
    const base = isBase ? ' — used for next reply' : '';
    const text = String(preview ?? '').replace(/\s+/g, ' ').slice(0, 40);
    return `Msg ${snap.mesId} · swipe ${snap.swipeId}${flags}${base} — ${text}…`;
}

// ---------- delta storage: checkpoints + reconstruction (v1.4.0, audit B9) ----------
// A snapshot stores its full ledger ONLY at a checkpoint (chain depth
// a multiple of CHECKPOINT_INTERVAL, a genesis snapshot, or an
// owner-edited snapshot); every other snapshot stores just its
// validated delta ops. Any snapshot's state is recovered by walking
// parent pointers to the nearest state-carrying ancestor and
// replaying the deltas forward. Because applyDelta's application is
// deterministic and shared with replayDelta, the reconstructed state
// is exactly the state the full-copy format stored — the tests prove
// this on generated chains including swipe branches.

export function isCheckpointDepth(depth) {
    return Number.isInteger(depth) && depth % CHECKPOINT_INTERVAL === 0;
}

// Reconstruct the ledger state for one snapshot key. Returns a fresh
// state object, or null when the chain is broken (missing link or a
// parent cycle) — callers must treat null as "no trustworthy state"
// and fall back, never inject a partial reconstruction.
export function reconstructState(snapshots, key) {
    if (!snapshots || typeof key !== 'string') return null;
    const chain = [];
    const seen = new Set();
    let cur = key;
    while (cur != null) {
        if (seen.has(cur)) return null; // parent cycle — corrupt index
        seen.add(cur);
        const snap = snapshots[cur];
        if (!snap) return null; // missing link
        chain.push(snap);
        if (snap.state) break; // checkpoint / edited anchor
        cur = snap.parent ?? null;
    }
    const anchor = chain[chain.length - 1];
    let state = anchor.state
        ? JSON.parse(JSON.stringify(anchor.state))
        : emptyState(); // genesis delta snapshot: its base is the empty ledger
    if (!anchor.state && anchor.delta?.ops?.length) {
        // A state-less root carries its own delta over the empty ledger.
        applyOpsInPlace(state, anchor.delta.ops, anchor.mesId);
    }
    for (let i = chain.length - 2; i >= 0; i--) {
        const snap = chain[i];
        if (snap.state) { // an edited/checkpoint snapshot mid-chain: its stored state IS its state
            state = JSON.parse(JSON.stringify(snap.state));
            continue;
        }
        const ops = snap.delta?.ops;
        if (Array.isArray(ops) && ops.length) {
            applyOpsInPlace(state, ops, snap.mesId);
        }
        // delta null (failed / pass-through / coalesced) — the state
        // passes through unchanged, exactly as the full-copy format
        // stored it (failed and pass-through snapshots stored the
        // parent's state; coalesced intermediates likewise).
    }
    return normalizeState(state);
}

// All keys whose reconstruction chain passes through `key` (its
// descendants in the parent-pointer tree). Used before an owner edit
// rewrites a snapshot's state: descendants are materialised to full
// checkpoints first, so their states stay exactly what they were —
// the v1.3.0 full-copy semantics, where an edit never retroactively
// changed a descendant's stored state.
export function descendantKeys(snapshots, key) {
    const children = new Map();
    for (const [k, snap] of Object.entries(snapshots ?? {})) {
        if (snap?.parent) {
            if (!children.has(snap.parent)) children.set(snap.parent, []);
            children.get(snap.parent).push(k);
        }
    }
    const out = [];
    const seen = new Set([key]);
    const queue = [...(children.get(key) ?? [])];
    while (queue.length) {
        const k = queue.shift();
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(k);
        for (const c of children.get(k) ?? []) queue.push(c);
    }
    return out;
}

// Migrate a v1 snapshot index (full state in every snapshot) to the
// v2 delta format: assign chain depths, keep the full state only on
// checkpoints and owner-edited snapshots, strip it elsewhere. Every
// key and every other field is preserved, and no snapshot is dropped.
// Lossless on any chain the v1 writer produced (each state there is
// its parent's state plus its recorded delta — replay reproduces it);
// a snapshot whose state cannot be derived (no delta, not failed,
// not pass-through — nothing the v1 writer emits) conservatively
// keeps its state. Idempotent: a v2 index passes through unchanged
// apart from depth backfill.
export function migrateSnapshotIndex(snapshots) {
    const src = snapshots ?? {};
    const depths = new Map();
    const depthOf = (key, guard = new Set()) => {
        if (depths.has(key)) return depths.get(key);
        const snap = src[key];
        if (!snap) return 0;
        let depth = 0;
        if (snap.parent != null && src[snap.parent] && !guard.has(snap.parent)) {
            guard.add(key);
            depth = depthOf(snap.parent, guard) + 1;
        }
        depths.set(key, depth);
        return depth;
    };
    const out = {};
    for (const [key, snap] of Object.entries(src)) {
        const depth = depthOf(key);
        const next = { ...snap, v: SNAPSHOT_VERSION, depth };
        const underivable = !snap.delta && !snap.failed && !snap.passthrough;
        const keepState = snap.state && (snap.editedByUser || isCheckpointDepth(depth) || underivable);
        if (snap.state && !keepState) delete next.state;
        out[key] = next;
    }
    return out;
}

// ---------- extraction prompt ledger cap (token-denominated) ----------
// Bound the ledger embedded in an extraction prompt (v1.10.0 audit,
// defect H10): injection is capped, the extractor's input was not —
// a long story's ledger grows until the side call itself overflows
// the local model's context and every extraction starts failing.
// Gap fix G2 (2026-12-05): the cap used to be 12000 CHARACTERS of
// JSON, but the resource it protects is a TOKEN context. JSON is
// punctuation-dense (braces, quotes, colons are often single
// tokens), so it tokenizes at roughly 3 chars per token — a ledger
// could sit under the char cap while running ~1/3 over the intended
// token budget, and the old single-pass compaction never re-checked
// its own result (active content alone over the cap passed through
// unbounded, silently). The cap is now denominated in estimated
// tokens and compaction runs in stages until the prompt copy fits
// (or the last stage reports honestly how far over it remains —
// the caller logs it). The stored ledger is never touched; this
// compacts only the prompt copy, and applyDelta validates proposed
// ops against the REAL state, so a fact trimmed from the prompt
// copy can never be duplicated into the ledger by its absence.
export const EXTRACT_LEDGER_TOKEN_BUDGET = 3000;

// Conservative token estimate for JSON ledger text: ~3 chars per
// token. Deliberately NOT the prose heuristic (4 chars/token) that
// Story Handoff uses for its Markdown status line — JSON's
// structural characters make the prose figure an underestimate,
// and an underestimate is the failure this cap exists to prevent.
export function estimateLedgerTokens(text) {
    return Math.ceil(String(text ?? '').length / 3);
}

// Returns { state, stage, tokensBefore, tokensAfter }: the prompt
// copy of the ledger, compacted in stages of decreasing fidelity
// until its estimate fits the budget. Stage 0 = untouched (the
// original state object, not a copy). Later stages work on a deep
// copy; the input state is never mutated.
export function compactLedgerForPrompt(state) {
    if (!state) return { state, stage: 0, tokensBefore: 0, tokensAfter: 0 };
    const tokensBefore = estimateLedgerTokens(JSON.stringify(state));
    if (tokensBefore <= EXTRACT_LEDGER_TOKEN_BUDGET) {
        return { state, stage: 0, tokensBefore, tokensAfter: tokensBefore };
    }
    const copy = JSON.parse(JSON.stringify(state));
    const estimate = () => estimateLedgerTokens(JSON.stringify(copy));
    const done = (stage) => ({ state: copy, stage, tokensBefore, tokensAfter: estimate() });
    // Stage 1 (the v1.10.0 behaviour): resolved facts are history
    // the extractor does not need to re-decide — out. Resolved
    // threads trim to the most recent few; open threads, active
    // facts, scene, characters, items and notes pass through whole.
    copy.facts = (copy.facts || []).filter(f => f.status === 'active');
    const openThreads = (copy.threads || []).filter(t => t.status === 'open');
    const resolvedThreads = (copy.threads || []).filter(t => t.status === 'resolved').slice(-5);
    copy.threads = [...openThreads, ...resolvedThreads];
    if (estimate() <= EXTRACT_LEDGER_TOKEN_BUDGET) return done(1);
    // Stage 2: resolved threads out entirely; notes to the 5 most
    // recent (the extractor adds at most one per message and rarely
    // needs old ones to judge a new message).
    copy.threads = openThreads;
    copy.notes = (copy.notes || []).slice(-5);
    if (estimate() <= EXTRACT_LEDGER_TOKEN_BUDGET) return done(2);
    // Stage 3: notes out; active facts to the 40 highest-priority
    // (the same scene-relevance ordering the cold tier renders —
    // prioritizedFacts). What remains is the live scene: scene,
    // characters, items, open threads, recent facts. If even that
    // exceeds the budget the copy goes out as-is and tokensAfter
    // says by how much — visible in the caller's log, not silent.
    copy.notes = [];
    copy.facts = prioritizedFacts(copy).slice(0, 40);
    return done(3);
}

// ---------- extraction scheduling: burst coalescing plan (v1.4.0, audit B16) ----------
// Pure grouping for the extraction queue. Given the pending message
// indices, the live messages, and the snapshot index, produce the
// work plan: maximal runs of consecutive, extractable messages become
// ONE batch (one model call, state committed at the run's end,
// intermediates recorded as coalesced pass-throughs); anything that
// must keep per-message handling — system messages (pass-through),
// empty texts (no-op), owner-edited snapshots (sticky, never
// overwritten) — and any non-contiguous index becomes a 'single'
// step that the caller runs through the classic per-message path.
// v1.12.4: batches are BOUNDED. Live failure 2026-12-08 (same
// session as the locked-supremacy fix): extraction fell behind,
// 16 settled messages (~45k chars) were planned as ONE batch
// call, and the extractor summarised the opening of the run —
// scene time, outfit ("grey coat") and threads froze ~15 messages
// in the past while every intermediate snapshot read
// "coalesced", so the panel and the injection kept serving the
// old setup. A run is split so one call never carries more
// than MAX_BATCH_MESSAGES messages or MAX_BATCH_CHARS of
// message text; later groups extract against the state the
// earlier groups committed, so the ledger actually advances.
export const MAX_BATCH_MESSAGES = 8;
export const MAX_BATCH_CHARS = 12000;

export function planExtractionBatches(pendingMesIds, messages, snapshots) {
    const sorted = [...new Set(pendingMesIds ?? [])].sort((a, b) => a - b);
    const groups = [];
    let run = [];
    const flush = () => {
        if (run.length === 1) groups.push({ type: 'single', mesId: run[0] });
        else if (run.length > 1) groups.push({ type: 'batch', mesIds: [...run] });
        run = [];
    };
    for (const mesId of sorted) {
        const message = messages?.[mesId];
        const existing = snapshots?.[snapshotKey(mesId, message?.swipe_id ?? 0)];
        const barrier = !message || message.is_system || !(message.mes ?? '').trim() || !!existing?.editedByUser;
        if (barrier) {
            flush();
            groups.push({ type: 'single', mesId });
            continue;
        }
        if (run.length && mesId !== run[run.length - 1] + 1) flush();
        if (run.length >= MAX_BATCH_MESSAGES) flush();
        if (run.length) {
            const chars = run.reduce((n, id) => n + String(messages?.[id]?.mes ?? '').length, 0)
                + String(message.mes ?? '').length;
            if (chars > MAX_BATCH_CHARS) flush();
        }
        run.push(mesId);
    }
    flush();
    return groups;
}

// ---------- settings help (v1.3.0) ----------
// Plain-language explanations for every drawer control, shown with
// SillyTavern's standard help pattern: a Font Awesome circle-info
// icon whose `title` attribute is the tooltip (the same markup as
// upstream's own settings, e.g. the streaming / temperature icons in
// index.html — 80+ uses; the legacy fa-info-circle name survives in
// a handful of older blocks). Kept as pure data + a pure builder so
// the node tests can pin coverage: every control in the drawer must
// have a text here, short enough to read as a tooltip.
export const HELP_TEXTS = {
    enabled: 'Turns the whole extension on or off. Default: on. When off, no notes are taken and nothing is added to the prompt.',
    autoUpdate: 'After each message settles, the model reads it and updates the story notes. Default: on. Uncheck to pause updating — the Update notes now button still works while paused.',
    hotTier: 'The live scene right now: where everyone is, what they are holding, injuries, relationships and open threads. The controls under this heading choose where this text is placed in the prompt sent to the model.',
    coldTier: 'Settled background facts that rarely change, kept apart from the live scene. Placing them separately lets the current scene stay close to the newest messages, where the model pays it the most attention.',
    positionDepthRole: 'Position (the round buttons above) chooses where this text goes: before or after the main prompt, or inside the chat history. Depth only applies to In-chat: 0 sits right after the newest message, higher numbers sit further back. Role is the voice the text speaks as — System, the default, reads as an instruction the model follows most strongly.',
    scan: 'Also let World Info scan this text, so lorebook entries whose keywords appear in the notes can trigger. Default: off — turn it on only if your lorebook should react to the notes themselves.',
    sizeSection: 'Caps on how much note text is sent to the model, so a long story cannot eat the whole context window. When the notes run over a cap, whole lines are dropped from the end and a short note says more was left out.',
    hotMaxChars: 'Most characters of current-state text sent with each reply. Default: 2000. Raise it if scene details you care about keep getting cut off.',
    coldMaxChars: 'Most characters of established-facts text sent with each reply. Default: 1200. Raise it if older facts keep getting cut off.',
    extractLength: 'How long the model reply that updates the notes may be, in tokens. Default: 1200. Raise it if updates for busy messages keep failing or coming back cut short.',
    extractAttempts: 'How many times note-taking is tried for one message before giving up. Default: 2 — a failed try is retried once with a stricter format reminder. More attempts cost more time and more model calls.',
    status: 'Injecting Msg N, swipe S names the saved snapshot whose notes are added to the next reply — the story state up to that message, never the reply currently being written. The character count is how much prompt space the notes take.',
    sceneSection: 'Scene state is the current moment of the story: what each character is wearing, where everyone is, and the notable objects in the room. The tracker reads it from each message the same way as the rest of the notes.',
    sceneTracking: 'Also track outfits and the objects in the scene, and show them in the Consistent Story panel. Default: on. Turn it off to keep only the older notes (positions, items, facts) — outfits and scene objects stop being recorded.',
    sceneInject: 'Add one compact "Right now" line — current outfits, location and key objects — at the top of the Current state text sent to the model, so the model itself knows what everyone is wearing. Default: on. It counts against the Current state size cap.',
    scenePanelBtn: 'The Consistent Story panel shows the current scene at a glance — location, time, outfits, items in the room — from the same snapshot the status line names, following swipes. It never opens by itself: toggle it here or in the wand menu. It stays as you leave it across messages and reloads, and the data keeps updating while it is closed. The toggles appear only while Consistent Story and scene tracking are on.',
    lockedDetails: 'Locked details are facts YOU state that the story must never contradict — they are not extracted, they are yours. They are sent with every reply after the tracked state and outrank it — and tracked state that names a topic you lock out ("No more harbour bell") is kept out of the prompt entirely. Write each one as a present fact, the way things ARE now ("The harbour café closes at nine in the evening"), not as an instruction ("do not let anyone leave early"). At most 12 details, 200 characters each; they share the Current state size budget and are served first.',
    critic: 'While the tracker reads each new message it also checks it against your locked details and the tracked state. A character message that contradicts them is not recorded — the conflict is shown in the panel and on the message, with a one-click way to regenerate that reply as a new swipe. Your OWN messages are never blocked: a contradiction there becomes a question (change or slip?) and nothing from that message is recorded until you answer.',
    auditNow: 'Runs one check over the recent messages against the locked details and the tracked state, and lists anything that contradicts them. It changes nothing by itself.',
    stickyEdit: 'Save edit stores this snapshot exactly as shown and marks it sticky: your version becomes the ground truth for this message. Later auto-updates build on it and never overwrite it. Rebuilds keep it too (marked stale) unless you edit the message text itself.',
    rebuildFrom: 'Deletes this snapshot and every later one, then re-reads those messages from scratch with the model. Use it when the notes are wrong or stale. Your sticky edits are kept (marked stale) and still win over the fresh notes.',
};

export function helpIconHtml(key) {
    const text = HELP_TEXTS[key];
    if (!text) return '';
    const escaped = text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    return `<div class="fa-solid fa-circle-info opacity50p cs_help" title="${escaped}"></div>`;
}

// Truncate helper: return a new index without snapshots at or after
// mesId on the selected path, and without ANY snapshot of later messages
// (their variants were derived from the old path). Owner-edited snapshots
// are kept but flagged stale so they stay sticky bases for a rebuild.
export function truncateFrom(snapshots, mesId) {
    const out = {};
    for (const [key, snap] of Object.entries(snapshots)) {
        const id = Number(key.split(':')[0]);
        if (id < mesId) { out[key] = snap; continue; }
        if (snap.editedByUser) out[key] = { ...snap, stale: true };
    }
    return out;
}
