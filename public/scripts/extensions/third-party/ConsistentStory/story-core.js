// Consistent Story — pure state core (no SillyTavern imports; node-testable).
// Design (see DESIGN.md): a fixed-schema JSON ledger updated ONLY by
// validated delta ops. The model proposes ops; this code disposes.
// Every op must carry a verbatim evidence quote from the source message;
// ops that fail validation are dropped, never half-applied.

export const SNAPSHOT_VERSION = 1;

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

export function emptyState() {
    return {
        scene: { location: '', time: '', present: [] },
        characters: {}, // name -> { location, condition, holding: [itemId], relationships: {name: text} }
        items: {},      // itemId -> { name, holder: name|null, location: string|null, status }
        facts: [],      // { id, text, evidenceMsg, status: 'active'|'resolved' }
        threads: [],    // { id, text, status: 'open'|'resolved' }
    };
}

export function itemIdFromName(name) {
    return String(name ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'item';
}

function ensureCharacter(state, name) {
    if (!state.characters[name]) {
        state.characters[name] = { location: '', condition: '', holding: [], relationships: {} };
    }
    return state.characters[name];
}

const KNOWN_OPS = new Set([
    'set_scene', 'move', 'set_condition', 'set_relationship',
    'give_item', 'drop_item', 'set_item_status',
    'add_fact', 'resolve_fact', 'add_thread', 'resolve_thread',
]);

// Validate one op against the message text (evidence must be a verbatim
// substring) and the current state (no ops on tombstoned/resolved items
// except re-activation via give_item). Returns an error string or null.
export function validateOp(op, state, messageText) {
    if (!op || typeof op !== 'object') return 'op is not an object';
    if (!KNOWN_OPS.has(op.op)) return `unknown op: ${op.op}`;
    if (typeof op.evidence !== 'string' || op.evidence.length < 3) return 'missing evidence quote';
    if (!String(messageText).includes(op.evidence)) return 'evidence is not a verbatim quote from the message';
    if (op.op === 'set_item_status' && op.item) {
        const item = state.items[itemIdFromName(op.item)];
        if (item && item.status === 'gone' && op.status === 'gone') return 'item already tombstoned';
    }
    return null;
}

// Apply validated ops to a deep copy of state. Returns { state, applied, rejected }.
export function applyDelta(baseState, ops, messageText, mesId) {
    const state = JSON.parse(JSON.stringify(baseState ?? emptyState()));
    const applied = [];
    const rejected = [];
    for (const op of Array.isArray(ops) ? ops : []) {
        const error = validateOp(op, state, messageText);
        if (error) { rejected.push({ op, error }); continue; }
        switch (op.op) {
            case 'set_scene':
                if (typeof op.location === 'string') state.scene.location = op.location;
                if (typeof op.time === 'string') state.scene.time = op.time;
                if (Array.isArray(op.present)) state.scene.present = op.present.filter(x => typeof x === 'string');
                break;
            case 'move': {
                const c = ensureCharacter(state, op.entity);
                c.location = String(op.to ?? '');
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
                const id = `f${state.facts.length + 1}`;
                state.facts.push({ id, text: String(op.text ?? ''), evidenceMsg: mesId, status: 'active' });
                break;
            }
            case 'resolve_fact': {
                const fact = state.facts.find(f => f.id === op.id) || state.facts.find(f => f.text === op.text);
                if (fact) fact.status = 'resolved';
                break;
            }
            case 'add_thread':
                state.threads.push({ id: `t${state.threads.length + 1}`, text: String(op.text ?? ''), status: 'open' });
                break;
            case 'resolve_thread': {
                const thread = state.threads.find(t => t.id === op.id) || state.threads.find(t => t.text === op.text);
                if (thread) thread.status = 'resolved';
                break;
            }
        }
        applied.push(op);
    }
    return { state, applied, rejected };
}

// Render the ledger as compact prompt text in two tiers.
// Hot tier (scene + characters + held items + open threads) is capped at
// hotCap chars; cold tier (active facts, then resolved counts) at coldCap.
// Current scene state is never dropped; cold content is dropped first.
export function renderState(state, { hotCap = 2000, coldCap = 1200 } = {}) {
    if (!state) return { hot: '', cold: '' };
    const hotLines = [];
    const s = state.scene || {};
    hotLines.push(`Scene: ${s.location || 'unknown'}${s.time ? `, ${s.time}` : ''}${s.present?.length ? ` — present: ${s.present.join(', ')}` : ''}`);
    for (const [name, c] of Object.entries(state.characters || {})) {
        const bits = [];
        if (c.location) bits.push(`at ${c.location}`);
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
    for (const item of droppedItems) hotLines.push(`Loose: ${item.name}${item.location ? ` at ${item.location}` : ''}`);
    const openThreads = (state.threads || []).filter(t => t.status === 'open');
    for (const t of openThreads) hotLines.push(`Open thread: ${t.text}`);
    let hot = hotLines.join('\n');
    if (hot.length > hotCap) hot = hot.slice(0, hotCap) + '\n…';

    const coldLines = [];
    for (const f of (state.facts || []).filter(f => f.status === 'active')) {
        coldLines.push(`Fact: ${f.text}`);
    }
    let cold = coldLines.join('\n');
    if (cold.length > coldCap) cold = cold.slice(0, coldCap) + '\n…';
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
// committed (non-failed) snapshot on the selected-swipe path, scanning
// from the tail — the same selection committedSnapshot() makes in
// index.js. Returns null when nothing committed exists yet.
export function baseSnapshotKey(snapshots, messages) {
    if (!snapshots || !messages?.length) return null;
    for (let i = messages.length - 1; i >= 0; i--) {
        const key = snapshotKey(i, messages[i].swipe_id ?? 0);
        const snap = snapshots[key];
        if (snap && !snap.failed) return key;
    }
    return null;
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
    const flags = `${snap.editedByUser ? ' · edited by owner' : ''}${snap.failed ? ' · FAILED' : ''}${snap.stale ? ' · stale' : ''}`;
    const base = isBase ? ' — used for next reply' : '';
    const text = String(preview ?? '').replace(/\s+/g, ' ').slice(0, 40);
    return `Msg ${snap.mesId} · swipe ${snap.swipeId}${flags}${base} — ${text}…`;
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
