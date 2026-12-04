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

export function emptyState() {
    return {
        scene: { location: '', time: '', present: [], objects: [] },
        characters: {}, // name -> { location, outfit, condition, holding: [itemId], relationships: {name: text} }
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
    if (!Array.isArray(state.facts)) state.facts = [];
    if (!Array.isArray(state.threads)) state.threads = [];
    if (!state.scene || typeof state.scene !== 'object') state.scene = { location: '', time: '', present: [], objects: [] };
    if (!state.characters || typeof state.characters !== 'object') state.characters = {};
    if (!state.items || typeof state.items !== 'object') state.items = {};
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

// Per-op required fields (audit B8): an op missing the fields its
// handler dereferences is rejected on its own — never applied, where
// it used to mint characters/items keyed "undefined" or "".
function missingField(op) {
    switch (op.op) {
        case 'move':
            return needText(op.entity) ? null : 'move requires entity';
        case 'set_outfit':
            if (!needText(op.entity)) return 'set_outfit requires entity';
            return typeof op.outfit === 'string' ? null : 'set_outfit requires outfit';
        case 'set_condition':
            if (!needText(op.entity)) return 'set_condition requires entity';
            return typeof op.condition === 'string' ? null : 'set_condition requires condition';
        case 'set_relationship':
            if (!needText(op.entity)) return 'set_relationship requires entity';
            return needText(op.with) ? null : 'set_relationship requires with';
        case 'give_item':
            if (!needText(op.item)) return 'give_item requires item';
            return needText(op.holder) ? null : 'give_item requires holder';
        case 'drop_item':
            return needText(op.item) ? null : 'drop_item requires item';
        case 'set_item_status':
            return needText(op.item) ? null : 'set_item_status requires item';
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
export function validateOp(op, state, messageText) {
    if (!op || typeof op !== 'object') return 'op is not an object';
    if (!KNOWN_OPS.has(op.op)) return `unknown op: ${op.op}`;
    if (typeof op.evidence !== 'string' || op.evidence.length < 3) return 'missing evidence quote';
    if (!normalizeForEvidence(messageText).includes(normalizeForEvidence(op.evidence))) return 'evidence is not a verbatim quote from the message';
    const missing = missingField(op);
    if (missing) return missing;
    if (op.op === 'add_note') {
        // Notes stay SMALL by validation, not by clipping after the
        // fact: an over-long or duplicate note is rejected whole,
        // like every other invalid op.
        if (String(op.text).trim().length > NOTE_MAX_CHARS) return `add_note text exceeds ${NOTE_MAX_CHARS} characters`;
        const notes = Array.isArray(state?.notes) ? state.notes : [];
        if (notes.some(n => String(n?.text ?? '').trim() === String(op.text).trim())) return 'duplicate note';
    }
    if (op.op === 'set_item_status' && op.item) {
        const item = state.items[itemIdFromName(op.item)];
        if (item && item.status === 'gone' && op.status === 'gone') return 'item already tombstoned';
    }
    return null;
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
            if (typeof op.time === 'string') state.scene.time = op.time;
            if (Array.isArray(op.present)) state.scene.present = op.present.filter(x => typeof x === 'string');
            // Scene objects (v1.5.0): the full current list of notable
            // physical objects in the scene, replaced wholesale like
            // `present` — the extractor states the scene as it now is.
            if (Array.isArray(op.objects)) state.scene.objects = op.objects.filter(x => typeof x === 'string' && x.trim()).map(x => x.trim());
            break;
        case 'move': {
            const c = ensureCharacter(state, op.entity);
            c.location = String(op.to ?? '');
            break;
        }
        case 'set_outfit': {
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
            ensureCharacter(state, op.entity).outfit = outfit;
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
            if (state.items[id].status === 'gone') state.items[id].status = 'held';
            if (holder) ensureCharacter(state, holder).holding.push(id);
            break;
        }
        case 'drop_item': {
            const id = itemIdFromName(op.item);
            for (const c of Object.values(state.characters)) {
                c.holding = c.holding.filter(x => x !== id);
            }
            if (!state.items[id]) state.items[id] = { name: String(op.item), holder: null, location: null, status: 'dropped' };
            state.items[id].holder = null;
            state.items[id].location = String(op.location ?? state.scene.location ?? '');
            state.items[id].status = 'dropped';
            break;
        }
        case 'set_item_status': {
            const id = itemIdFromName(op.item);
            if (state.items[id]) {
                state.items[id].status = String(op.status ?? state.items[id].status);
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
            const fact = state.facts.find(f => f.id === op.id) || state.facts.find(f => f.text === op.text);
            if (fact) fact.status = 'resolved';
            break;
        }
        case 'add_thread':
            state.threads.push({ id: `t${mesId}-${state.threads.length + 1}`, text: String(op.text ?? ''), status: 'open' });
            break;
        case 'resolve_thread': {
            const thread = state.threads.find(t => t.id === op.id) || state.threads.find(t => t.text === op.text);
            if (thread) thread.status = 'resolved';
            break;
        }
        case 'add_note': {
            if (!Array.isArray(state.notes)) state.notes = [];
            state.notes.push({ id: `n${mesId}-${state.notes.length + 1}`, text: String(op.text ?? '').trim(), evidenceMsg: mesId });
            // Cap: oldest drops first — deterministic, no rewriting.
            while (state.notes.length > NOTE_MAX_COUNT) state.notes.shift();
            break;
        }
    }
}

// Apply validated ops to a deep copy of state. Returns { state, applied, rejected }.
export function applyDelta(baseState, ops, messageText, mesId) {
    const state = normalizeState(JSON.parse(JSON.stringify(baseState ?? emptyState())));
    const applied = [];
    const rejected = [];
    for (const op of Array.isArray(ops) ? ops : []) {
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
        if (!names.includes(n) && (chars[n].outfit || (chars[n].location && chars[n].location !== s.location))) names.push(n);
    }
    const worn = [];
    for (const n of names) {
        const c = chars[n];
        if (!c.outfit) continue;
        const elsewhere = c.location && s.location && c.location !== s.location;
        worn.push(`${n} is wearing ${c.outfit}${elsewhere ? ` (${locationPhrase(c.location)})` : ''}`);
    }
    const objects = [...(Array.isArray(s.objects) ? s.objects : [])];
    for (const item of Object.values(state.items || {})) {
        if (item.status === 'dropped' && item.name && !objects.includes(item.name)) objects.push(item.name);
    }
    if (!worn.length && !objects.length) return '';
    const head = s.location ? `Right now in ${s.location}${s.time ? `, ${s.time}` : ''}` : 'Right now';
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
            outfit: c.outfit || '',
            location: c.location || '',
            elsewhere: !!(c.location && s.location && c.location !== s.location),
            holding: (c.holding || []).map(id => state.items?.[id]?.name || id),
        };
    }).filter(c => c.outfit || c.location || c.holding.length || present.includes(c.name));
    const looseItems = [];
    for (const item of Object.values(state.items || {})) {
        if (item.status === 'dropped' && item.name) looseItems.push({ name: item.name, location: item.location || '' });
    }
    return {
        location: s.location || '',
        time: s.time || '',
        characters,
        objects: [...(Array.isArray(s.objects) ? s.objects : [])],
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
export function renderState(state, { hotCap = 2000, coldCap = 1200, sceneLine = false } = {}) {
    if (!state) return { hot: '', cold: '' };
    const hotLines = [];
    const s = state.scene || {};
    hotLines.push(`Scene: ${s.location || 'unknown'}${s.time ? `, ${s.time}` : ''}${s.present?.length ? ` — present: ${s.present.join(', ')}` : ''}`);
    // Resolved threads are COMPLETED one-time events (v1.6.1): they
    // render right under the scene line, ahead of characters and open
    // threads, as an explicit do-not-replay instruction. The live
    // failure this fixes: a guard let the characters into a venue,
    // extraction never resolved the "being denied access" thread, and
    // the next reply replayed the entry as if it had not happened.
    for (const t of (state.threads || []).filter(t => t.status === 'resolved')) {
        hotLines.push(`Completed: ${t.text} — done; do not replay it, and do not return anyone to how things were before it`);
    }
    for (const [name, c] of Object.entries(state.characters || {})) {
        const bits = [];
        if (c.location) bits.push(locationPhrase(c.location));
        if (c.condition) bits.push(c.condition);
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
        if (snap.hash !== hashText(m.mes ?? '')) return i;
        if (i > 0 && snap.parent != null) {
            const prev = messages[i - 1];
            if (snap.parent !== snapshotKey(i - 1, prev.swipe_id ?? 0)) return i;
        }
    }
    return -1;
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
            const ops = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.ops) ? parsed.ops : null);
            if (ops) return { ops: ops.map(normalizeOp) };
        } catch { /* try the next candidate shape */ }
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
export function baseSnapshotKey(snapshots, messages, { excludeTail = false } = {}) {
    if (!snapshots || !messages?.length) return null;
    const start = messages.length - 1 - (excludeTail ? 1 : 0);
    for (let i = start; i >= 0; i--) {
        const key = snapshotKey(i, messages[i].swipe_id ?? 0);
        const snap = snapshots[key];
        if (snap && !snap.failed && !snap.stale) return key;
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
    sceneTracking: 'Also track outfits and the objects in the scene, and show them in the scene panel. Default: on. Turn it off to keep only the older notes (positions, items, facts) — outfits and scene objects stop being recorded.',
    sceneInject: 'Add one compact "Right now" line — current outfits, location and key objects — at the top of the Current state text sent to the model, so the model itself knows what everyone is wearing. Default: on. It counts against the Current state size cap.',
    scenePanelBtn: 'The scene panel shows the current scene at a glance — location, time, outfits, items in the room — from the same snapshot the status line names, following swipes. It never opens by itself: toggle it here or in the wand (extensions) menu. It stays as you leave it across messages and reloads, and the data keeps updating while it is closed. The toggles appear only while Consistent Story and scene tracking are both on.',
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
