// Consistent Story v1.8.0 — auto-generated continuity ledger for the
// current chat: who is where, who holds what, conditions, relationships,
// facts and open threads. See DESIGN.md for the full design and the
// research behind it. Short version:
//  - The ledger is a fixed-schema JSON object. The model only proposes
//    DELTA ops with verbatim evidence quotes; story-core.js validates
//    and applies them. No recursive prose summaries (they drift).
//  - One snapshot per (message, swipe): { parent, hash, delta, state? }.
//    Generation always injects the last COMMITTED snapshot — the state
//    through the previous settled message — never state derived from
//    the message currently being generated. Swiping selects that
//    swipe's snapshot; continuing from a swipe builds on its snapshot.
//  - Storage is delta/checkpoint (audit B9): a snapshot stores the
//    full ledger only at a checkpoint (chain depth a multiple of 25,
//    or owner-edited); the rest store just their delta ops and their
//    state is reconstructed by replay — proven deep-equal to the old
//    full-copy states. v1 stores migrate in place on load.
//  - Extraction is scheduled (audit B16): it never runs while a
//    generation is in progress, and a burst of settled messages is
//    coalesced into ONE model call for the newest state instead of
//    one call per message.
//  - Snapshots live in chat_metadata (index of record) and are mirrored
//    into message.extra / swipe_info[swipeId].extra when present.
//  - Scene state (v1.5.0): the ledger also tracks each character's
//    current outfit and the scene's notable objects, evidence-gated
//    like everything else. A compact "Right now" line rides the hot
//    injection tier, and a right-side scene panel shows the current
//    snapshot at a glance (outfits, locations, items in the room).
//  - Swipe isolation (v1.5.0, owner-verified): while the tail message
//    is being (re)written — swipe, regenerate, continue — its own
//    snapshot is excluded from injection, so a replacement variant
//    is generated from the state BEFORE that message, identical for
//    every swipe; and snapshots of deleted swipe slots are pruned,
//    so a recycled slot id can never resurrect a thrown-away
//    variant's facts. Proven by prompt capture on the live install
//    (see DESIGN.md).
//  - Edits/deletes/swipes are caught by a content-hash scan: the first
//    divergent message truncates the chain and re-extraction runs
//    forward from there. Owner-edited snapshots are sticky.
import { getContext } from '../../../extensions.js';
import {
    eventSource, event_types, chat_metadata, setExtensionPrompt,
    generateRaw, saveChatConditional, doNavbarIconClick,
} from '../../../../script.js';
import { callGenericPopup, POPUP_TYPE } from '../../../popup.js';
import {
    emptyState, applyDelta, renderState, hashText, snapshotKey,
    firstMismatchIndex, truncateFrom, SNAPSHOT_VERSION,
    sortedSnapshotKeys, baseSnapshotKey, stepSnapshotKey,
    canStepSnapshot, snapshotLabel, stripUnsupportedSamplers,
    parseDeltaResponse, pruneBeyondLength, pruneDeadSwipes, helpIconHtml,
    reconstructState, migrateSnapshotIndex, descendantKeys,
    planExtractionBatches, panelSceneView, locationPhrase, CHECKPOINT_INTERVAL, isCheckpointDepth,
} from './story-core.js';

const MODULE = 'consistent_story';
const LOG = '[ConsistentStory]';
const INJECT_HOT = 'consistent_story_state';
const INJECT_COLD = 'consistent_story_archive';

// Settings schema (audit 2026-12-03 §5, implemented as-is). Position
// values are extension_prompt_types (-1 None, 0 IN_PROMPT,
// 2 BEFORE_PROMPT, 1 IN_CHAT); role values are extension_prompt_roles
// (0 SYSTEM, 1 USER, 2 ASSISTANT). Migration: settings() fills any
// missing key from these defaults, so an existing install keeps its
// current behaviour until the owner opens the new controls.
const defaultSettings = {
    enabled: true,
    autoUpdate: true,      // extract after each settled message
    debounceMs: 1200,      // batching window for rapid-fire messages
    // hot tier (current scene state)
    hotPosition: 1,
    hotDepth: 1,
    hotRole: 0,
    hotScan: false,
    hotMaxChars: 2000,     // was the hard-coded hotCap in renderState
    // cold tier (established facts)
    coldPosition: 1,
    coldDepth: 4,
    coldRole: 0,
    coldScan: false,
    coldMaxChars: 1200,    // was the hard-coded coldCap
    // extraction
    extractResponseLength: 1200,  // was hard-coded 600 (audit B6)
    extractAttempts: 2,           // attempt 2+ = repair prompt
    // scene state (v1.5.0)
    sceneEnabled: true,    // track outfits + scene objects; show the panel
    sceneInject: true,     // add the compact "Right now" line to the hot tier
    scenePanelOpen: false, // panel visibility, persisted across reloads
    scenePanelPinned: false, // native drawer pin (v1.8.0): exempt from core's drawer close-all
};

function settings() {
    const ctx = getContext();
    const stored = ctx.extensionSettings[MODULE];
    if (!stored) {
        ctx.extensionSettings[MODULE] = { ...defaultSettings };
        return ctx.extensionSettings[MODULE];
    }
    // Fill missing keys with defaults; drop the dead rebuildEvery
    // setting (audit B13 — declared and counted in v1, never read).
    for (const [key, value] of Object.entries(defaultSettings)) {
        if (stored[key] === undefined) stored[key] = value;
    }
    if ('rebuildEvery' in stored) delete stored.rebuildEvery;
    return stored;
}

function store() {
    if (!chat_metadata[MODULE]) {
        chat_metadata[MODULE] = { version: SNAPSHOT_VERSION, snapshots: {} };
    }
    const st = chat_metadata[MODULE];
    if (st.version !== SNAPSHOT_VERSION && st.snapshots && Object.keys(st.snapshots).length) {
        // v1 -> v2 storage migration (audit B9): assign chain depths,
        // strip full states from non-checkpoint snapshots. Lossless —
        // reconstruction replays the recorded deltas (proven against
        // the full-copy states in the core tests and on the owner's
        // real chat at ship time); the pre-migration chat file is also
        // backed up outside the app before deploy. Runs once per chat.
        const before = Object.keys(st.snapshots).length;
        st.snapshots = migrateSnapshotIndex(st.snapshots);
        st.version = SNAPSHOT_VERSION;
        clearStateCache();
        console.log(LOG, `migrated ${before} snapshot(s) to delta storage (v${SNAPSHOT_VERSION})`);
        persist();
    }
    return st;
}

function persist() {
    // Every persist follows a mutation of the snapshot index; cached
    // reconstructions may predate it.
    clearStateCache();
    saveChatConditional();
}

function chat() {
    return getContext().chat;
}

// True between GENERATION_STARTED and GENERATION_ENDED for a
// generation that (re)writes the tail message (Continue /
// regenerate / swipe): the tail's own snapshot must not be
// injected into its own replacement (audit B5; swipe added
// v1.5.0 for the owner's swipe-isolation requirement). Normal
// sends keep the tail — it is settled, and the NEXT message is
// the one being generated.
let excludeTailForGeneration = false;

// What refreshInjection last wrote, for the status line (audit G9).
let lastInjection = { key: null, chars: 0 };

// ---------- snapshot state access (delta storage) ----------
// A snapshot's state comes from its stored copy when it has one
// (checkpoint / owner-edited), else from reconstruction over its
// parent chain. Reconstructions are cached per store; the cache is
// dropped on every persist (persist follows every mutation) and
// whenever the store object changes. Callers must not mutate the
// returned state — renderers and applyDelta never do (applyDelta
// deep-copies its base).
let stateCacheStore = null;
const stateCache = new Map();

function clearStateCache() {
    stateCache.clear();
    stateCacheStore = null;
}

function snapshotState(storeRef, key) {
    const snap = storeRef?.snapshots?.[key];
    if (!snap) return null;
    if (snap.state) return snap.state;
    if (stateCacheStore !== storeRef) { stateCache.clear(); stateCacheStore = storeRef; }
    if (stateCache.has(key)) return stateCache.get(key);
    const state = reconstructState(storeRef.snapshots, key);
    if (state) stateCache.set(key, state);
    else console.warn(LOG, `snapshot ${key}: state reconstruction failed (broken chain) — treating as no state`);
    return state;
}

// The snapshot generation should inject right now: state through the
// last settled message on the selected path. For the tail message this
// is its own snapshot once committed (it is settled — the NEXT message
// is the one being generated); while the tail is a swipe being
// regenerated, MESSAGE_SWIPED switches injection to the parent.
function committedSnapshot() {
    const st = store();
    const key = baseSnapshotKey(st.snapshots, chat(), { excludeTail: excludeTailForGeneration });
    if (!key) return null;
    const state = snapshotState(st, key);
    return state ? { key, snap: st.snapshots[key], state } : null;
}

function refreshInjection() {
    const s = settings();
    const found = s.enabled ? committedSnapshot() : null;
    if (!found) {
        setExtensionPrompt(INJECT_HOT, '', s.hotPosition, s.hotDepth, s.hotScan, s.hotRole);
        setExtensionPrompt(INJECT_COLD, '', s.coldPosition, s.coldDepth, s.coldScan, s.coldRole);
        lastInjection = { key: null, chars: 0 };
        updateStatusLine();
        refreshScenePanel();
        return;
    }
    const { hot, cold } = renderState(found.state, {
        hotCap: s.hotMaxChars, coldCap: s.coldMaxChars,
        sceneLine: s.sceneEnabled && s.sceneInject,
    });
    const header = '[Story state — authoritative continuity ledger. If the reply would contradict it, follow the ledger. This is where everyone is NOW: never move characters back to earlier locations, and never replay an event the ledger marks completed.]';
    const hotText = hot ? `${header}\n${hot}` : '';
    const coldText = cold ? `[Established facts]\n${cold}` : '';
    setExtensionPrompt(INJECT_HOT, hotText, s.hotPosition, s.hotDepth, s.hotScan, s.hotRole);
    setExtensionPrompt(INJECT_COLD, coldText, s.coldPosition, s.coldDepth, s.coldScan, s.coldRole);
    lastInjection = { key: found.key, chars: hotText.length + coldText.length };
    updateStatusLine();
    refreshScenePanel();
}

// ---------- extraction ----------
// (No DELTA_SCHEMA constant: see the generateRaw call site for why the
// extension deliberately does not use generateRaw's jsonSchema path.)

// The extraction prompt's shared rules block (single + batch forms).
const EXTRACTION_RULES = [
    'You maintain a story continuity ledger. Given the CURRENT LEDGER and ONE new message, output ONLY the changes the message makes, as delta ops.',
    'Rules: every op needs "evidence": a verbatim quote copied exactly from the message. Only record durable facts: scene location/time, who is present, character locations, conditions/injuries, who holds which item, item state changes, relationship changes, hard facts, and plot threads opened or resolved. No style, no dialogue summaries, no guesses. If nothing durable changed, return {"ops": []}.',
    'Op shapes: set_scene {location?, time?, present?[], objects?[]}; move {entity, to}; set_outfit {entity, outfit}; set_condition {entity, condition}; set_relationship {entity, with, text}; give_item {item, holder}; drop_item {item, location?}; set_item_status {item, status: intact|damaged|lost|gone}; add_fact {text}; resolve_fact {id or text}; add_thread {text}; resolve_thread {id or text}; add_note {text}.',
    'Story notes (add_note): RARELY, when the message holds a small storytelling detail that fits NO other op — the exact wording of a promise, a recurring motif or symbol, a mood beat clearly meant to pay off later — record it as ONE short add_note (a single sentence, under 240 characters). Never use add_note for facts, locations, items or threads (those have their own ops), never summarise the message, and never add more than one note per message. Most messages need no note at all.',
    'Output format: ONLY a JSON object {"ops": [ ... ]}. Every op is a JSON object with "op" set to the op name and "evidence" set to its verbatim quote, plus the fields shown for that op.',
    'Location transitions are the highest-priority change in any message: when anyone enters or leaves a place, goes indoors or outdoors, passes a checkpoint, guard, gate or door, or arrives somewhere new, emit set_scene with the location where the action ENDS (never a place that is only mentioned, faced, or looked at), the FULL updated present list (anyone left behind — a guard at his post, someone who stayed outside — is REMOVED from present), and a move op for each character whose place changed.',
    'Completed one-time events must be closed out in the same delta so they are never replayed: when a blocker is removed or an obstacle is passed (a guard lets someone through, a door is unlocked, entry is granted, a journey arrives), emit resolve_thread for the open thread it resolves (match its text) AND add_fact stating the completed outcome (e.g. "X is inside the venue; she was let past the security guard — entry is finished"). If the CURRENT LEDGER still shows an old location, a stale present list, or an open blocked/entry thread that this message has overtaken, fix it in this same delta.',
];
// Scene-state rules (v1.5.0), appended only while scene tracking is
// enabled in settings — when it is off the model is never asked for
// outfits/objects, and filterSceneOps drops them if they arrive
// anyway, so the toggle means what it says.
const SCENE_RULES = [
    'Scene state: when the message states what a character is wearing (or that their clothing changed), emit set_outfit {entity, outfit} — outfit is a short description of what the character is wearing now, in the message\'s own terms. When the notable physical objects in the scene change (furniture, props, things visibly present in the room — NOT items someone holds), emit set_scene with "objects": the FULL current list of notable objects in the scene, replacing the old list.',
    'If the message does not say what a character is wearing, emit NO set_outfit for them — never fill the field with a placeholder or hedge (no "not specified", no describing that they are merely visible or present); leaving their recorded outfit unchanged is correct.',
    'A character location (move) is a place — a room, a building, an area, a town. A position inside the scene ("by the table", "near the window", "at the chart table") is NOT a location: do not emit a move for it; the scene location already says where they are.',
];
const EXTRACTION_REPAIR_LINE = 'IMPORTANT: your previous reply was not valid JSON ops. Reply with ONLY the JSON object — no prose, no code fences — and keep evidence quotes short.';

function buildExtractionPrompt(baseState, speaker, text, { repair = false, scene = true } = {}) {
    const lines = [...EXTRACTION_RULES, ...(scene ? SCENE_RULES : [])];
    if (repair) lines.push(EXTRACTION_REPAIR_LINE);
    lines.push(`CURRENT LEDGER:\n${JSON.stringify(baseState)}`, `NEW MESSAGE (${speaker}):\n${text}`);
    return lines.join('\n\n');
}

// Batch form (B16 coalescing): several settled messages, ONE call.
// Same rules; the evidence pool is the union of the batch's texts.
function buildBatchExtractionPrompt(baseState, entries, { repair = false, scene = true } = {}) {
    const lines = [...EXTRACTION_RULES, ...(scene ? SCENE_RULES : [])];
    if (repair) lines.push(EXTRACTION_REPAIR_LINE);
    lines.push(`CURRENT LEDGER:\n${JSON.stringify(baseState)}`);
    lines.push(`NEW MESSAGES (in order — evidence quotes may come from any of them):\n${entries.map(e => `(${e.speaker}):\n${e.text}`).join('\n\n')}`);
    return lines.join('\n\n');
}

// Scene tracking off (settings): strip the scene-only ops from a
// model's reply before validation — set_outfit entirely, and the
// objects list off set_scene (its location/time/present are core
// ledger, not scene extras, and keep working). Stored deltas from
// when tracking was on are untouched: history stays history, and
// reconstruction replays them as recorded.
function filterSceneOps(ops) {
    if (settings().sceneEnabled) return ops;
    return (Array.isArray(ops) ? ops : []).filter(op => op?.op !== 'set_outfit')
        .map(op => {
            if (op?.op === 'set_scene' && 'objects' in op) {
                const { objects: _dropped, ...rest } = op;
                return rest;
            }
            return op;
        });
}

const queue = [];
let processing = false;
let debounceTimer = null;
// True only while this extension's own generateRaw extraction call is
// in flight; gates the sampler strip in bindEvents so the owner's
// own generations are never touched.
let extractionInFlight = false;

// True between GENERATION_STARTED and GENERATION_ENDED/STOPPED for a
// real (non-dry-run) generation (audit B16). Extraction never starts
// while this is set, and a call that a generation overtakes is
// abandoned and re-queued instead of committing into the middle of
// the owner's reply or being written off as failed. (generateRaw
// does not emit these events — the extension's own calls never trip
// the gate.)
let generationInProgress = false;

// Cross-chat race guard (audit B2): extraction awaits a model call
// for seconds while chat()/store()/persist() re-resolve against the
// CURRENT chat. Every queued item and extraction captures the chat
// epoch + store object at start; CHAT_CHANGED bumps the epoch, and a
// result whose epoch/store no longer matches is discarded — never
// written into the newly opened chat's store.
let chatEpoch = 0;

function isAbortError(err) {
    return err?.name === 'AbortError' || /abort/i.test(String(err?.message ?? ''));
}

// One extraction's model-call loop, shared by the single and batch
// paths: up to extractAttempts tries, later tries with the repair
// prompt. Returns { status: 'ok', ops } | { status: 'failed' } |
// { status: 'aborted' } — aborted means "a generation took the GPU
// or the owner stopped one": the caller re-queues, and NO failed
// snapshot is written (audit B16: an abort is not a failure).
async function runExtractionAttempts(promptFor) {
    const s = settings();
    const attempts = Math.max(1, s.extractAttempts || 2);
    extractionInFlight = true;
    try {
        for (let attempt = 0; attempt < attempts; attempt++) {
            try {
                // No jsonSchema argument on purpose: generateRaw's
                // schema path (extractJsonFromData) only implements
                // chat-completion APIs — on the text-completion
                // backend it discards the model's output and returns
                // '{}' every time, which failed every extraction here
                // until 2026-12-03. The prompt carries the format,
                // parseDeltaResponse tolerates the shapes the model
                // actually returns, and applyDelta validates every op.
                const raw = await generateRaw({
                    prompt: promptFor(attempt > 0),
                    systemPrompt: 'You are a precise continuity tracker. Output only the requested JSON.',
                    responseLength: s.extractResponseLength,
                });
                const parsed = parseDeltaResponse(raw);
                if (parsed) return { status: 'ok', ops: parsed.ops };
                console.warn(LOG, 'extraction response was not a JSON ops object:', String(raw).slice(0, 200));
            } catch (err) {
                if (isAbortError(err)) return { status: 'aborted' };
                console.warn(LOG, `extraction attempt ${attempt + 1} failed`, err);
            }
            if (generationInProgress) return { status: 'aborted' };
        }
        return { status: 'failed' };
    } finally {
        extractionInFlight = false;
    }
}

// Build the stored form of a snapshot (delta storage, audit B9): the
// full ledger is attached only at a checkpoint depth (see
// CHECKPOINT_INTERVAL) — every other snapshot reconstructs from its
// delta. A snapshot whose parent is missing restarts at depth 0,
// which is always a checkpoint, so its state is stored and the chain
// behind it can never dangle.
function makeSnapshot({ mesId, swipeId, text, parentKey, parentSnap, delta, state, failed = false, passthrough = false, coalesced = false }) {
    const depth = parentSnap && Number.isInteger(parentSnap.depth) ? parentSnap.depth + 1 : 0;
    const snap = {
        v: SNAPSHOT_VERSION, mesId, swipeId, hash: hashText(text), parent: parentKey,
        delta, failed, editedByUser: false, depth,
    };
    if (passthrough) snap.passthrough = true;
    if (coalesced) snap.coalesced = true;
    if (isCheckpointDepth(depth)) snap.state = state;
    return snap;
}

function enqueue(mesId, { manual = false, sequential = false } = {}) {
    if (!settings().enabled) return;
    if (!manual && !settings().autoUpdate) return; // manual means manual (audit B12)
    if (!queue.some(item => item.mesId === mesId && item.epoch === chatEpoch)) {
        queue.push({ mesId, epoch: chatEpoch, storeRef: store(), sequential });
    }
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(processQueue, settings().debounceMs);
}

// After a generation ends, give the reply's own MESSAGE_RECEIVED
// enqueue a beat to land, then drain — so a full exchange (user
// message + reply) coalesces into one batch instead of two calls.
function kickExtractionQueue() {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(processQueue, settings().debounceMs + 350);
}

function requeueUnfinished(mesIds, { epoch, storeRef }) {
    const messages = chat();
    for (const mesId of mesIds) {
        const message = messages[mesId];
        if (!message) continue;
        const snap = storeRef.snapshots[snapshotKey(mesId, message.swipe_id ?? 0)];
        const done = snap && snap.hash === hashText(message.mes ?? '') && !snap.failed;
        if (!done && !queue.some(q => q.mesId === mesId && q.epoch === epoch)) {
            queue.push({ mesId, epoch, storeRef });
        }
    }
}

async function processQueue() {
    if (processing) return;
    // Audit B16: while the owner's reply is generating, extraction
    // waits — GENERATION_ENDED/STOPPED re-kicks the queue.
    if (generationInProgress) { updateStatusLine(); return; }
    processing = true;
    try {
        while (queue.length) {
            if (generationInProgress) break;
            const item = queue.shift();
            if (item.epoch !== chatEpoch || item.storeRef !== store()) {
                console.log(LOG, `dropping queued extraction for message ${item.mesId}: the chat changed`);
                continue;
            }
            if (item.sequential) {
                // Explicit rebuilds keep per-message granularity.
                const r = await extractForMessage(item.mesId, { epoch: item.epoch, storeRef: item.storeRef })
                    .catch(err => { console.warn(LOG, 'extraction failed', item.mesId, err); return 'error'; });
                if (r === 'aborted') { queue.unshift(item); break; }
                continue;
            }
            // Coalescing: everything else queued for this chat joins
            // this drain and is planned into batches — a burst costs
            // one model call per contiguous run, not one per message.
            const groupIds = [item.mesId];
            for (let i = queue.length - 1; i >= 0; i--) {
                const q = queue[i];
                if (!q.sequential && q.epoch === item.epoch && q.storeRef === item.storeRef) {
                    groupIds.push(q.mesId);
                    queue.splice(i, 1);
                }
            }
            const groups = planExtractionBatches(groupIds, chat(), item.storeRef.snapshots);
            let aborted = false;
            for (const group of groups) {
                if (generationInProgress) { aborted = true; break; }
                const r = group.type === 'single'
                    ? await extractForMessage(group.mesId, { epoch: item.epoch, storeRef: item.storeRef })
                        .catch(err => { console.warn(LOG, 'extraction failed', group.mesId, err); return 'error'; })
                    : await extractBatch(group.mesIds, { epoch: item.epoch, storeRef: item.storeRef })
                        .catch(err => { console.warn(LOG, 'batch extraction failed', err); return 'error'; });
                if (r === 'aborted') { aborted = true; break; }
            }
            if (aborted) {
                requeueUnfinished(groupIds, item);
                break;
            }
        }
    } finally {
        processing = false;
        updateStatusLine();
    }
}

function parentSnapshotFor(mesId, storeRef = store()) {
    const messages = chat();
    if (mesId <= 0) return null;
    const prev = messages[mesId - 1];
    if (!prev) return null;
    return storeRef.snapshots[snapshotKey(mesId - 1, prev.swipe_id ?? 0)] ?? null;
}

// The parent snapshot's STATE (reconstructed when delta-stored), or
// null when there is no parent snapshot / its chain is broken.
function parentStateFor(mesId, storeRef = store()) {
    const messages = chat();
    if (mesId <= 0) return null;
    const prev = messages[mesId - 1];
    if (!prev) return null;
    const key = snapshotKey(mesId - 1, prev.swipe_id ?? 0);
    return storeRef.snapshots[key] ? snapshotState(storeRef, key) : null;
}

// Extract one message. Returns 'ok' (committed or legitimately
// skipped), 'aborted' (a generation took precedence — re-queue, do
// not mark failed), or 'discarded' (the chat changed mid-flight).
async function extractForMessage(mesId, { force = false, epoch = chatEpoch, storeRef = store() } = {}) {
    const stillCurrent = () => epoch === chatEpoch && storeRef === store();
    const messages = chat();
    const message = messages[mesId];
    if (!message) return 'ok';
    const swipeId = message.swipe_id ?? 0;
    const text = message.mes ?? '';
    const key = snapshotKey(mesId, swipeId);
    const parentKey = mesId === 0 ? null : snapshotKey(mesId - 1, messages[mesId - 1].swipe_id ?? 0);

    if (message.is_system) {
        // Pass-through snapshot (audit B4): a system message used to
        // be skipped entirely, so the NEXT real message found no
        // parent and the ledger silently reset to empty. A system
        // message changes no story state — carry the parent's state
        // forward under its own snapshot so the chain stays unbroken.
        const existingSys = storeRef.snapshots[key];
        if (existingSys && existingSys.hash === hashText(text) && !existingSys.failed) return 'ok';
        if (mesId > 0 && !parentSnapshotFor(mesId, storeRef)) {
            const r = await extractForMessage(mesId - 1, { force, epoch, storeRef });
            if (r === 'aborted') return 'aborted';
            if (!stillCurrent()) return 'discarded';
        }
        const baseSys = (mesId === 0 ? null : parentStateFor(mesId, storeRef)) ?? emptyState();
        storeRef.snapshots[key] = makeSnapshot({
            mesId, swipeId, text, parentKey,
            parentSnap: mesId === 0 ? null : parentSnapshotFor(mesId, storeRef),
            delta: null, state: baseSys, passthrough: true,
        });
        persist();
        refreshInjection();
        return 'ok';
    }
    if (!text.trim()) return 'ok';
    const existing = storeRef.snapshots[key];
    if (existing && existing.hash === hashText(text)) {
        if (existing.editedByUser) return 'ok'; // sticky: never overwrite the owner's corrections
        if (!force && !existing.failed) return 'ok'; // a FAILED snapshot retries instead of sticking forever
    }
    if (existing?.editedByUser) return 'ok';

    if (mesId > 0 && !parentSnapshotFor(mesId, storeRef)) {
        // Chain gap: extract the parent first (rebuild path).
        const r = await extractForMessage(mesId - 1, { force, epoch, storeRef });
        if (r === 'aborted') return 'aborted';
        if (!stillCurrent()) return 'discarded';
    }
    const base = (mesId === 0 ? null : parentStateFor(mesId, storeRef)) ?? emptyState();
    const parentSnap = mesId === 0 ? null : parentSnapshotFor(mesId, storeRef);

    const result = await runExtractionAttempts(
        (repair) => buildExtractionPrompt(base, message.name || (message.is_user ? 'User' : 'Character'), text, { repair, scene: settings().sceneEnabled }),
    );
    if (!stillCurrent()) {
        // The owner switched chats while the model was answering.
        // The result belongs to the old chat; writing it here would
        // contaminate the new chat's store (audit B2).
        console.log(LOG, `discarding extraction for message ${mesId}: the chat changed during the call`);
        return 'discarded';
    }
    if (result.status === 'aborted' || generationInProgress) return 'aborted';
    if (result.status === 'failed') {
        storeRef.snapshots[key] = makeSnapshot({
            mesId, swipeId, text, parentKey, parentSnap, delta: null, state: base, failed: true,
        });
        persist();
        updateStatusLine('extraction failed — keeping previous state');
        return 'ok';
    }
    const { state, applied, rejected } = applyDelta(base, filterSceneOps(result.ops), text, mesId);
    if (rejected.length) console.warn(LOG, `message ${mesId}: ${rejected.length} op(s) rejected`, rejected);
    const snapshot = makeSnapshot({
        mesId, swipeId, text, parentKey, parentSnap, delta: { ops: applied }, state,
    });
    storeRef.snapshots[key] = snapshot;
    mirrorSnapshot(message, swipeId, snapshot);
    persist();
    refreshInjection();
    return 'ok';
}

// Extract a contiguous run of settled messages with ONE model call
// (audit B16 coalescing). The combined delta is applied over the
// run's base and committed at the run's newest message; intermediates
// are recorded as coalesced pass-through snapshots (their state is
// the base — the delta lands at the end of the run, which is the
// snapshot one-behind injection reads). Same return contract as
// extractForMessage.
async function extractBatch(mesIds, { epoch = chatEpoch, storeRef = store() } = {}) {
    const stillCurrent = () => epoch === chatEpoch && storeRef === store();
    const messages = chat();
    const first = mesIds[0];
    const last = mesIds[mesIds.length - 1];
    if (first > 0 && !parentSnapshotFor(first, storeRef)) {
        // Chain gap under the run: fall back to the per-message path,
        // whose recursion rebuilds the chain link by link.
        for (const id of mesIds) {
            const r = await extractForMessage(id, { epoch, storeRef });
            if (r !== 'ok') return r;
        }
        return 'ok';
    }
    const parentSnap = first === 0 ? null : parentSnapshotFor(first, storeRef);
    const parentKey = first === 0 ? null : snapshotKey(first - 1, messages[first - 1].swipe_id ?? 0);
    const base = (first === 0 ? null : parentStateFor(first, storeRef)) ?? emptyState();
    const entries = mesIds.map(id => {
        const m = messages[id];
        return { mesId: id, swipeId: m.swipe_id ?? 0, speaker: m.name || (m.is_user ? 'User' : 'Character'), text: m.mes ?? '' };
    });
    const combinedText = entries.map(e => e.text).join('\n');
    console.log(LOG, `batch extraction: ${entries.length} messages (${first}-${last}) in one call`);
    const result = await runExtractionAttempts(
        (repair) => buildBatchExtractionPrompt(base, entries, { repair, scene: settings().sceneEnabled }),
    );
    if (!stillCurrent()) {
        console.log(LOG, `discarding batch ${first}-${last}: the chat changed during the call`);
        return 'discarded';
    }
    if (result.status === 'aborted' || generationInProgress) return 'aborted';
    let prevKey = parentKey;
    let prevSnap = parentSnap;
    const commit = (entry, delta, state, flags = {}) => {
        const snap = makeSnapshot({
            mesId: entry.mesId, swipeId: entry.swipeId, text: entry.text,
            parentKey: prevKey, parentSnap: prevSnap, delta, state, ...flags,
        });
        storeRef.snapshots[snapshotKey(entry.mesId, entry.swipeId)] = snap;
        mirrorSnapshot(messages[entry.mesId], entry.swipeId, snap);
        prevKey = snapshotKey(entry.mesId, entry.swipeId);
        prevSnap = snap;
    };
    if (result.status === 'failed') {
        for (const entry of entries.slice(0, -1)) commit(entry, null, base, { coalesced: true });
        commit(entries[entries.length - 1], null, base, { failed: true });
        persist();
        updateStatusLine('extraction failed — keeping previous state');
        return 'ok';
    }
    const { state, applied, rejected } = applyDelta(base, filterSceneOps(result.ops), combinedText, last);
    if (rejected.length) console.warn(LOG, `batch ${first}-${last}: ${rejected.length} op(s) rejected`, rejected);
    for (const entry of entries.slice(0, -1)) commit(entry, null, base, { coalesced: true });
    commit(entries[entries.length - 1], { ops: applied }, state);
    persist();
    refreshInjection();
    return 'ok';
}

function mirrorSnapshot(message, swipeId, snapshot) {
    try {
        message.extra = message.extra ?? {};
        if ((message.swipe_id ?? 0) === swipeId) message.extra[MODULE] = snapshot;
        const info = message.swipe_info?.[swipeId];
        if (info) {
            info.extra = info.extra ?? {};
            info.extra[MODULE] = snapshot;
        }
    } catch { /* mirror is best-effort; chat_metadata is the index of record */ }
}

// Overswipe trap: a brand-new swipe slot has no swipe_info and
// message.extra still holds the PREVIOUS swipe's snapshot. When the
// selected swipe has no snapshot of its own, drop the stale mirror so
// nothing reads the old swipe's state as the new swipe's.
function clearStaleMirror(message) {
    try {
        if (message.extra?.[MODULE]) delete message.extra[MODULE];
    } catch { /* ignore */ }
}

// ---------- invalidation ----------

function validateChainAndRepair() {
    const messages = chat();
    if (!messages?.length) { refreshInjection(); return; }
    const st = store();
    // Prune snapshots of messages that no longer exist (audit B11).
    const pruned = pruneBeyondLength(st.snapshots, messages.length);
    if (Object.keys(pruned).length !== Object.keys(st.snapshots).length) {
        st.snapshots = pruned;
        persist();
    }
    const mismatch = firstMismatchIndex(st.snapshots, messages);
    if (mismatch === -1) {
        // Swipe isolation (v1.5.0): snapshots keyed by swipe slots
        // that no longer exist (a deleted swipe shrinks the array)
        // are pruned even when the selected path is consistent —
        // the mismatch scan only visits selected swipes, and a
        // lingering snapshot at a recycled slot id would otherwise
        // be read as a future variant's base.
        const deadPruned = pruneDeadSwipes(st.snapshots, messages);
        const deadChanged = Object.keys(deadPruned).length !== Object.keys(st.snapshots).length
            || Object.entries(deadPruned).some(([k, v]) => v.stale && !st.snapshots[k]?.stale);
        if (deadChanged) {
            st.snapshots = deadPruned;
            persist();
        }
        refreshInjection();
        return;
    }
    console.log(LOG, `chain diverges at message ${mismatch}; truncating and rebuilding forward`);
    st.snapshots = truncateFrom(st.snapshots, mismatch);
    persist();
    refreshInjection();
    for (let i = mismatch; i < messages.length; i++) enqueue(i);
}

// ---------- events ----------

function onMessageSettled(mesId) {
    validateChainAndRepair();
    enqueue(mesId);
}

function bindEvents() {
    // The local Ollama backend rejects the preset's typical_p sampler
    // ("typical_p is no longer supported"), which failed EVERY
    // extraction while the owner's own generations (a different API
    // path) kept working. generateRaw has no per-call override, so
    // strip the rejected keys from the outgoing params of this
    // extension's extraction calls only, via the settings-ready hook.
    if (event_types?.TEXT_COMPLETION_SETTINGS_READY) {
        eventSource.on(event_types.TEXT_COMPLETION_SETTINGS_READY, (params) => {
            if (extractionInFlight) stripUnsupportedSamplers(params);
        });
    }
    eventSource.on(event_types.MESSAGE_RECEIVED, (mesId) => onMessageSettled(mesId));
    eventSource.on(event_types.MESSAGE_SENT, (mesId) => onMessageSettled(mesId));
    eventSource.on(event_types.MESSAGE_EDITED, () => validateChainAndRepair());
    eventSource.on(event_types.MESSAGE_DELETED, () => validateChainAndRepair());
    eventSource.on(event_types.MESSAGE_SWIPE_DELETED, () => validateChainAndRepair());
    eventSource.on(event_types.CHAT_CHANGED, () => {
        chatEpoch++; // invalidate every in-flight/queued extraction (B2)
        validateChainAndRepair();
    });
    // Re-assert the injection at generation start (audit B5): the
    // last refresh before prompt assembly is the one that ships, and
    // for Continue / regenerate the tail's own snapshot is excluded
    // so a message is never injected into its own continuation. The
    // extraction-lag half of B5 is surfaced, not hidden: the status
    // line flags "notes catching up" while the queue is non-empty.
    // The same hook drives the B16 scheduling gate: while a real
    // generation runs, extraction waits (see generationInProgress).
    if (event_types?.GENERATION_STARTED) {
        eventSource.on(event_types.GENERATION_STARTED, (type, _options, dryRun) => {
            if (dryRun) return;
            generationInProgress = true;
            // Swipe joins continue/regenerate here (v1.5.0): all
            // three (re)write the tail message, so the tail's own
            // snapshot — state extracted FROM the variant being
            // replaced — must never be injected into its
            // replacement. The base becomes the snapshot from
            // before that message, identical for every swipe of
            // it. (For a fresh swipe, swipe_id already points at
            // the new slot, which has no snapshot; the exclusion
            // makes the guarantee structural, including recycled
            // slot ids.) Owner-verified by prompt capture, see
            // DESIGN.md.
            excludeTailForGeneration = (type === 'continue' || type === 'regenerate' || type === 'swipe');
            // Re-validate before re-asserting (v1.6.1): the injection
            // is only as fresh as the last chain scan, and an edit or
            // delete whose event fired while this extension was not
            // listening (reload, disabled, another tab) would
            // otherwise let a snapshot whose message text no longer
            // matches be injected as authoritative. The scan is
            // hash-only and cheap; on divergence it truncates and
            // queues the rebuild (extraction stays gated while the
            // generation runs, B16), and refreshInjection then falls
            // back to the last unaffected snapshot — never the stale
            // one. validateChainAndRepair ends by refreshing the
            // injection itself.
            validateChainAndRepair();
        });
    }
    if (event_types?.GENERATION_ENDED) {
        eventSource.on(event_types.GENERATION_ENDED, () => {
            generationInProgress = false;
            if (excludeTailForGeneration) {
                excludeTailForGeneration = false;
                refreshInjection();
            }
            kickExtractionQueue();
        });
    }
    if (event_types?.GENERATION_STOPPED) {
        // The owner stopped a generation: no reply is coming, so the
        // queued extractions may proceed (and an extraction the stop
        // aborted is re-queued, never marked failed — audit B16).
        eventSource.on(event_types.GENERATION_STOPPED, () => {
            generationInProgress = false;
            kickExtractionQueue();
        });
    }
    eventSource.on(event_types.MESSAGE_SWIPED, (mesId) => {
        const message = chat()[mesId];
        if (!message) return;
        const swipeId = message.swipe_id ?? 0;
        const snap = store().snapshots[snapshotKey(mesId, swipeId)];
        if (snap) {
            // Both directions: this swipe already has notes — they
            // become current again, no model call needed.
            mirrorSnapshot(message, swipeId, snap);
            refreshInjection();
        } else {
            clearStaleMirror(message);
            // New/never-extracted swipe: injection falls back to the
            // parent (one-behind) until this swipe's notes are built.
            refreshInjection();
            enqueue(mesId);
        }
    });
}

// ---------- UI (standard SillyTavern chrome only) ----------
// Settings: the standard extension settings block in the extensions
// drawer (left panel — AI Response Configuration), like every other
// extension. Notes viewer/editor: a large center Popup, the same
// chrome as Manage Extensions. No new panels are invented.

function updateStatusLine(note) {
    const el = document.getElementById('cs_status');
    if (!el) return;
    if (note) { el.textContent = note; return; }
    // Audit G9: the line shows what is ACTUALLY being injected —
    // which snapshot and its size — plus a flag when the notes are
    // behind (queue non-empty / extraction running) or the tail
    // snapshot failed, instead of a bare count that hid all three.
    const snaps = store().snapshots;
    const count = Object.values(snaps).filter(s => !s.failed).length;
    const failed = Object.values(snaps).filter(s => s.failed).length;
    const parts = [];
    if (!settings().enabled) {
        parts.push('Disabled — nothing is injected.');
    } else if (lastInjection.key) {
        const [mesId, swipeId] = lastInjection.key.split(':');
        parts.push(`Injecting Msg ${mesId} · swipe ${swipeId} (${lastInjection.chars} chars)`);
    } else {
        parts.push('Nothing injected yet');
    }
    parts.push(`${count} snapshot(s) tracked${failed ? `, ${failed} failed` : ''}`);
    if (generationInProgress && (queue.length || processing)) parts.push('notes queued — will update when the reply finishes');
    else if (queue.length || processing) parts.push('notes catching up…');
    else if (failed) parts.push('last extraction failed');
    el.textContent = parts.join(' · ') + '.';
}

async function openNotesEditor() {
    const messages = chat();
    const st = store();
    const wrap = document.createElement('div');
    wrap.classList.add('cs_editor');
    const intro = document.createElement('p');
    intro.classList.add('cs_intro');
    intro.textContent = 'One snapshot per message per swipe. Edits are sticky.';
    wrap.appendChild(intro);
    const keys = sortedSnapshotKeys(st.snapshots);
    const baseKey = baseSnapshotKey(st.snapshots, messages);
    // Picker row: Prev / dropdown / Next, so older snapshots are one
    // click away without opening the dropdown.
    const pickerRow = document.createElement('div');
    pickerRow.classList.add('cs_pickerrow');
    const prevBtn = document.createElement('button');
    prevBtn.classList.add('menu_button');
    prevBtn.textContent = '‹ Prev';
    const select = document.createElement('select');
    select.classList.add('text_pole');
    for (const key of keys) {
        const snap = st.snapshots[key];
        const opt = document.createElement('option');
        opt.value = key;
        opt.textContent = snapshotLabel(snap, messages[snap.mesId]?.mes ?? '', { isBase: key === baseKey });
        select.appendChild(opt);
    }
    if (!keys.length) {
        const opt = document.createElement('option');
        opt.textContent = 'No snapshots yet in this chat';
        select.appendChild(opt);
    }
    const nextBtn = document.createElement('button');
    nextBtn.classList.add('menu_button');
    nextBtn.textContent = 'Next ›';
    pickerRow.append(prevBtn, select, nextBtn);
    wrap.appendChild(pickerRow);
    // Status line for the picked snapshot: names the base snapshot in
    // plain words, and explains a FAILED one instead of letting its
    // empty fallback ledger read as broken.
    const status = document.createElement('div');
    status.classList.add('cs_snap_status');
    wrap.appendChild(status);
    const area = document.createElement('textarea');
    area.classList.add('text_pole', 'wide100p');
    area.rows = 18;
    const loadSelected = () => {
        const snap = st.snapshots[select.value];
        // Delta-stored snapshots carry no state of their own — the
        // editor shows the reconstructed ledger (identical content).
        const state = snap ? snapshotState(st, select.value) : null;
        area.value = state ? JSON.stringify(state, null, 2) : '';
        if (!keys.length) {
            status.textContent = 'No snapshots yet in this chat. A snapshot is created automatically after the first tracked message (with Enabled and Auto-update on above), or press "Update notes now" in the Consistent Story settings to build one for the latest message.';
        } else if (snap?.failed) {
            status.textContent = 'Extraction failed for this message, so the ledger below is the empty fallback — not a saved state. "Rebuild from this message" retries it.';
        } else if (select.value === baseKey) {
            status.textContent = 'This snapshot is used for the next reply.';
        } else {
            status.textContent = '';
        }
        status.style.display = status.textContent ? '' : 'none';
        prevBtn.disabled = !canStepSnapshot(keys, select.value, -1);
        nextBtn.disabled = !canStepSnapshot(keys, select.value, 1);
    };
    const step = (dir) => {
        const next = stepSnapshotKey(keys, select.value, dir);
        if (next && next !== select.value) { select.value = next; loadSelected(); }
    };
    prevBtn.addEventListener('click', () => step(-1));
    nextBtn.addEventListener('click', () => step(1));
    select.addEventListener('change', loadSelected);
    // Open on the current base snapshot — the one that will be
    // injected into the next generation — not the oldest.
    if (keys.length) select.value = baseKey ?? keys[keys.length - 1];
    loadSelected();
    wrap.appendChild(area);
    const row = document.createElement('div');
    row.classList.add('flex-container', 'gap10px', 'cs_actionrow');
    const saveBtn = document.createElement('button');
    saveBtn.classList.add('menu_button');
    saveBtn.textContent = 'Save edit (sticky)';
    saveBtn.addEventListener('click', () => {
        const snap = st.snapshots[select.value];
        if (!snap) return;
        try {
            const parsed = JSON.parse(area.value);
            // Delta storage: descendants' states are DERIVED from this
            // snapshot, so before the edit lands, freeze every
            // descendant at its current (pre-edit) state by
            // materialising it to a full checkpoint — the exact
            // v1.3.0 full-copy semantics, where an edit never
            // retroactively changed a descendant's stored state.
            for (const k of descendantKeys(st.snapshots, select.value)) {
                const d = st.snapshots[k];
                if (d && !d.state) {
                    const frozen = snapshotState(st, k);
                    if (frozen) d.state = frozen;
                }
            }
            snap.state = parsed;
            snap.editedByUser = true;
            snap.stale = false;
            persist();
            refreshInjection();
            toastr.success('Snapshot saved. The tracker will build on your version.');
        } catch {
            toastr.error('That is not valid JSON — nothing was saved.');
        }
    });
    const rebuildBtn = document.createElement('button');
    rebuildBtn.classList.add('menu_button');
    rebuildBtn.textContent = 'Rebuild from this message';
    rebuildBtn.addEventListener('click', () => {
        const snap = st.snapshots[select.value];
        if (!snap) return;
        store().snapshots = truncateFrom(store().snapshots, snap.mesId);
        persist();
        // An explicit rebuild keeps per-message granularity (the
        // owner asked for THIS chain rebuilt, not a batched pass).
        for (let i = snap.mesId; i < chat().length; i++) enqueue(i, { sequential: true });
        toastr.success(`Rebuilding from message ${snap.mesId}.`);
    });
    row.append(saveBtn, rebuildBtn);
    wrap.appendChild(row);
    // No `large`: that forces a 90%-of-screen popup and strands the
    // content at the top of a mostly empty shell. Wide only — the
    // popup sizes to the editor, and the textarea flexes to fill any
    // extra height (see style.css).
    await callGenericPopup(wrap, POPUP_TYPE.TEXT, '', { okButton: 'Close', wide: true });
}

// ---------- scene panel (v1.5.0) ----------
// A small right-side overlay in the standard drawer chrome (the
// theme's blur tint, border and radius vars — the same surface the
// .drawer-content panels use). Placement rationale is in DESIGN.md:
// the right nav panel is Character Management (reserved by the
// fork's panel standard) and upstream's drawers are top-anchored,
// so a compact fixed overlay toggled from the wand menu / drawer
// block is the least invasive right-side surface. It renders the
// SAME committed snapshot refreshInjection injects, refreshed from
// that one funnel, so the panel can never disagree with the
// prompt. All story text is written with textContent — the panel
// displays ledger strings, it never parses them as HTML.

function panelLag(baseKey) {
    const messages = chat();
    if (!messages?.length) return { behind: false, failed: false };
    const tailIdx = messages.length - 1;
    const tailKey = snapshotKey(tailIdx, messages[tailIdx].swipe_id ?? 0);
    if (tailKey === baseKey) return { behind: false, failed: false };
    const tailSnap = store().snapshots[tailKey];
    return { behind: true, failed: !!tailSnap?.failed };
}

function refreshScenePanel() {
    const panel = document.getElementById('cs_scene_panel');
    if (!panel) return;
    const meta = panel.querySelector('.cs_panel_meta');
    const body = panel.querySelector('.cs_panel_body');
    if (!meta || !body) return;
    body.replaceChildren();
    const s = settings();
    const line = (text, cls) => {
        const d = document.createElement('div');
        if (cls) d.classList.add(cls);
        d.textContent = text;
        body.appendChild(d);
        return d;
    };
    if (!s.enabled || !s.sceneEnabled) {
        meta.textContent = '';
        line(s.enabled ? 'Scene tracking is off — turn it on in the Consistent Story settings (left panel).' : 'Consistent Story is disabled.');
        return;
    }
    const found = committedSnapshot();
    if (!found) {
        meta.textContent = '';
        line('No scene notes yet — they appear after the first tracked message.');
        return;
    }
    const [mesId, swipeId] = found.key.split(':');
    const lag = panelLag(found.key);
    meta.textContent = `Snapshot · msg ${mesId} · swipe ${swipeId}${lag.behind ? (lag.failed ? ' · last extraction failed — showing earlier state' : ' · catching up — showing earlier state') : ''}`;
    const view = panelSceneView(found.state);
    if (!view) { line('Nothing recorded for the current scene yet.'); return; }
    // Presentation (v1.6.0): labelled sections, bold reserved for
    // names, one labelled row per character detail. Same data as
    // before — every string below is a ledger string verbatim; only
    // the grouping and chrome changed.
    const section = (label) => {
        const sec = document.createElement('div');
        sec.classList.add('cs_panel_section');
        const lab = document.createElement('div');
        lab.classList.add('cs_panel_label');
        lab.textContent = label;
        sec.appendChild(lab);
        body.appendChild(sec);
        return sec;
    };
    const detailRow = (parent, label, text) => {
        const r = document.createElement('div');
        r.classList.add('cs_panel_detail');
        const l = document.createElement('span');
        l.classList.add('cs_panel_dlabel');
        l.textContent = label;
        const v = document.createElement('span');
        v.textContent = text;
        r.append(l, v);
        parent.appendChild(r);
    };
    if (view.location || view.time) {
        const sec = section('Scene');
        if (view.location) {
            const loc = document.createElement('div');
            loc.classList.add('cs_panel_loc');
            loc.textContent = view.location;
            sec.appendChild(loc);
        }
        if (view.time) {
            const t = document.createElement('div');
            t.classList.add('cs_panel_time');
            t.textContent = view.time;
            sec.appendChild(t);
        }
    }
    if (view.characters.length) {
        const sec = section('Characters');
        for (const c of view.characters) {
            const row = document.createElement('div');
            row.classList.add('cs_panel_char');
            const nameEl = document.createElement('div');
            nameEl.classList.add('cs_panel_name');
            nameEl.textContent = c.name;
            row.appendChild(nameEl);
            let details = 0;
            if (c.outfit) { detailRow(row, 'Wearing', c.outfit); details++; }
            if (c.elsewhere) { detailRow(row, 'Where', locationPhrase(c.location)); details++; }
            if (c.holding.length) { detailRow(row, 'Holding', c.holding.join(', ')); details++; }
            if (!details) {
                const none = document.createElement('div');
                none.classList.add('cs_panel_detail', 'cs_panel_none');
                none.textContent = 'present — no details recorded';
                row.appendChild(none);
            }
            sec.appendChild(row);
        }
    }
    const sceneBits = [...view.objects];
    for (const item of view.looseItems) {
        sceneBits.push(item.location && item.location !== view.location ? `${item.name} (${locationPhrase(item.location)})` : item.name);
    }
    if (sceneBits.length) {
        const sec = section('In the scene');
        const items = document.createElement('div');
        items.classList.add('cs_panel_items');
        items.textContent = sceneBits.join(', ');
        sec.appendChild(items);
    }
    if (view.notes?.length) {
        const sec = section('Story notes');
        for (const note of view.notes) {
            const el = document.createElement('div');
            el.classList.add('cs_panel_items');
            el.textContent = note;
            sec.appendChild(el);
        }
    }
    if (!view.characters.length && !sceneBits.length && !view.location && !view.notes?.length) {
        line('Nothing recorded for the current scene yet.');
    }
}

// ---------- native right drawer (v1.8.0) ----------
// The scene panel is a REAL SillyTavern drawer now, for the same
// reason Story Handoff's panel is (see its v1.4.0 note): core's
// drawer system is a reusable pattern — a .drawer in
// #top-settings-holder with a .drawer-content.fillRight, toggled
// by core's exported doNavbarIconClick — not a single core-owned
// panel. Migrating in gives the panel core's geometry (the exact
// right-gutter formula the custom overlay had copied by hand),
// theme, full-height sizing that resizes with the window, and
// one-at-a-time exclusivity against every other drawer, instead
// of a private fixed overlay approximating all four. Stacking
// below another right-side surface does not exist in the native
// flow (fillRight drawers are full-height and identically
// positioned, and the toggle closes the others first); the pin
// below is the native "keep it open" answer. The drawer's inner
// structure (head / body / meta footer) and all scene rendering
// are unchanged — only the shell moved.
function setScenePanelOpen(open) {
    const target = !!open && sceneFeatureOn();
    const panel = document.getElementById('cs_scene_panel');
    const toggle = document.querySelector('#cs_drawer .drawer-toggle');
    if (!panel || !toggle) {
        // Drawer not built (feature was off at build time): fall
        // back to recording the state; buildSceneDrawer restores.
        settings().scenePanelOpen = target;
        getContext().saveSettingsDebounced();
        syncPanelToggleLabels();
        return;
    }
    if (target === panel.classList.contains('openDrawer')) {
        syncScenePanelStateFromDrawer();
        return;
    }
    doNavbarIconClick.call(toggle);
}

// State sync: however the drawer was opened or closed — its
// top-bar icon, the wand entry, the settings button, another
// drawer's exclusivity — the persisted setting and both toggle
// labels follow the drawer's real class state.
function syncScenePanelStateFromDrawer() {
    const panel = document.getElementById('cs_scene_panel');
    if (!panel) return;
    const open = panel.classList.contains('openDrawer');
    if (open !== !!settings().scenePanelOpen) {
        settings().scenePanelOpen = open;
        getContext().saveSettingsDebounced();
    }
    if (open) refreshScenePanel();
    syncPanelToggleLabels();
}

// Both toggles (wand entry + drawer button) name the action they
// will take, so the current state is readable at a glance.
function syncPanelToggleLabels() {
    const open = !!settings().scenePanelOpen;
    const wandLabel = document.querySelector('#cs_wand_scene .cs_wand_label');
    if (wandLabel) wandLabel.textContent = open ? 'Hide scene panel' : 'Show scene panel';
    const btn = document.getElementById('cs_open_panel');
    if (btn) btn.textContent = open ? 'Hide scene panel' : 'Show scene panel';
}

function buildScenePanel(attempt = 0) {
    if (document.getElementById('cs_drawer')) return;
    if (!sceneFeatureOn()) return; // syncWandMenuItem builds it when the feature turns on
    const holder = document.getElementById('top-settings-holder');
    if (!holder) {
        if (attempt < 10) setTimeout(() => buildScenePanel(attempt + 1), 500);
        return;
    }
    const drawer = document.createElement('div');
    drawer.classList.add('drawer');
    drawer.id = 'cs_drawer';
    // Static chrome only — no story text ever enters via innerHTML.
    drawer.innerHTML = `
        <div class="drawer-toggle drawer-header">
            <div id="csDrawerIcon" class="drawer-icon fa-solid fa-clapperboard fa-fw closedIcon" title="Scene right now (Consistent Story)"></div>
        </div>
        <div id="cs_scene_panel" class="drawer-content fillRight closedDrawer cs_scene_panel">
            <div class="cs_panel_head">
                <b>Scene right now</b>
                <span class="cs_panel_btns">
                    <button class="menu_button cs_panel_edit">Edit notes</button>
                    <span class="cs_pin_div" title="Locked = Scene panel will stay open">
                        <input type="checkbox" class="cs_panel_pin" ${settings().scenePanelPinned ? 'checked' : ''}>
                        <label class="cs_pin_label">
                            <span class="unchecked fa-solid fa-unlock right_menu_button"></span>
                            <span class="checked fa-solid fa-lock right_menu_button"></span>
                        </label>
                    </span>
                    <span class="fa-fw fa-solid fa-circle-xmark floating_panel_close cs_panel_close" title="Close scene panel"></span>
                </span>
            </div>
            <div class="cs_scroll">
                <div class="cs_panel_body"></div>
                <div class="cs_panel_meta"></div>
            </div>
        </div>`;
    holder.appendChild(drawer);
    const panel = drawer.querySelector('#cs_scene_panel');
    const toggle = drawer.querySelector('.drawer-toggle');
    // Core binds .drawer-toggle clicks once at startup, before
    // this element exists, so the drawer wires its own toggle to
    // the SAME core handler (this = the toggle element).
    toggle.addEventListener('click', () => doNavbarIconClick.call(toggle));
    panel.querySelector('.cs_panel_close').addEventListener('click', () => setScenePanelOpen(false));
    panel.querySelector('.cs_panel_edit').addEventListener('click', () => openNotesEditor());
    // Pin: the native pattern — .pinnedOpen on the drawer exempts
    // it from core's close-all, .drawerPinnedOpen on the icon
    // exempts the icon reset. Unpinning while another drawer is
    // open closes this one, exactly like core's own pin handler.
    const pinBox = panel.querySelector('.cs_panel_pin');
    pinBox.addEventListener('click', () => {
        const pinned = pinBox.checked;
        settings().scenePanelPinned = pinned;
        getContext().saveSettingsDebounced();
        panel.classList.toggle('pinnedOpen', pinned);
        drawer.querySelector('#csDrawerIcon').classList.toggle('drawerPinnedOpen', pinned);
        if (!pinned && panel.classList.contains('openDrawer')
            && document.querySelectorAll('.drawer-content.openDrawer').length > 1) {
            doNavbarIconClick.call(toggle);
        }
    });
    if (settings().scenePanelPinned) {
        panel.classList.add('pinnedOpen');
        drawer.querySelector('#csDrawerIcon').classList.add('drawerPinnedOpen');
    }
    new MutationObserver(() => syncScenePanelStateFromDrawer()).observe(panel, { attributes: true, attributeFilter: ['class'] });
    // The drawer exists only while the scene feature is on
    // (syncWandMenuItem removes the whole drawer otherwise), and
    // it never opens itself beyond the persisted state: left
    // open, it is restored open here; left closed, it stays.
    if (settings().scenePanelOpen && sceneFeatureOn()) {
        doNavbarIconClick.call(toggle);
    }
    refreshScenePanel();
}

// Wand-menu entry (the built-in pattern: an item appended into
// #extensionsMenu, like the gallery / token-counter entries).
function buildWandMenuItem() {
    const menu = document.getElementById('extensionsMenu');
    if (!menu || document.getElementById('cs_wand_scene')) return;
    const item = document.createElement('div');
    item.id = 'cs_wand_scene';
    item.classList.add('list-group-item', 'flex-container', 'flexGap5');
    const icon = document.createElement('div');
    icon.classList.add('fa-solid', 'fa-clapperboard', 'extensionsMenuExtensionButton');
    const label = document.createElement('span');
    label.classList.add('cs_wand_label');
    label.textContent = 'Show scene panel';
    item.append(icon, label);
    item.addEventListener('click', () => setScenePanelOpen(!settings().scenePanelOpen));
    menu.appendChild(item);
    syncPanelToggleLabels();
}

// The scene feature as a whole: Consistent Story enabled AND
// scene tracking on. Both panel toggles exist only while it is on.
function sceneFeatureOn() {
    return !!settings().enabled && !!settings().sceneEnabled;
}

// The wand entry, the drawer button and the native drawer itself
// exist ONLY while the scene feature is on (owner requirement):
// turning Consistent Story or scene tracking off removes the
// entry, hides the button, closes the drawer if it is open and
// removes it from the top bar; turning them back on restores all
// three (buildScenePanel re-applies the persisted open state).
function syncWandMenuItem() {
    if (!sceneFeatureOn()) {
        document.getElementById('cs_wand_scene')?.remove();
        const row = document.getElementById('cs_panel_btn_row');
        if (row) row.style.display = 'none';
        if (settings().scenePanelOpen) setScenePanelOpen(false);
        document.getElementById('cs_drawer')?.remove();
        return;
    }
    buildWandMenuItem();
    buildScenePanel();
    const row = document.getElementById('cs_panel_btn_row');
    if (row) row.style.display = '';
    syncPanelToggleLabels();
}

// One injection tier's controls, copied from the built-in injector
// pattern (Author's Note / Summarize / Vectors): a .radio_group of
// the three positions plus None, the depth number and role select
// inline on the In-chat row, and the World Info scan checkbox. No
// invented chrome (audit §2/§5).
function tierControlsHtml(prefix, title, s) {
    const pos = s[`${prefix}Position`];
    const radio = (value, label) => `<label><input type="radio" name="cs_${prefix}_position" value="${value}" ${pos === value ? 'checked' : ''}><span>${label}</span></label>`;
    const roleOpt = (value, label) => `<option value="${value}" ${s[`${prefix}Role`] === value ? 'selected' : ''}>${label}</option>`;
    return `
        <div class="cs_section"><span>${title}</span>${helpIconHtml(`${prefix}Tier`)}</div>
        <div class="radio_group">
            ${radio(-1, 'None (not injected)')}
            ${radio(2, 'Before Main Prompt / Story String')}
            ${radio(0, 'After Main Prompt / Story String')}
            <label class="flex-container alignItemsCenter">
                <input type="radio" name="cs_${prefix}_position" value="1" ${pos === 1 ? 'checked' : ''}>
                <span>In-chat @ Depth</span>
                <input id="cs_${prefix}_depth" class="text_pole widthUnset" type="number" min="0" max="9999" value="${s[`${prefix}Depth`]}">
                <span>as</span>
                <select id="cs_${prefix}_role" class="text_pole widthNatural">
                    ${roleOpt(0, 'System')}${roleOpt(1, 'User')}${roleOpt(2, 'Assistant')}
                </select>
                ${helpIconHtml('positionDepthRole')}
            </label>
        </div>
        <label class="checkbox_label"><input type="checkbox" id="cs_${prefix}_scan" ${s[`${prefix}Scan`] ? 'checked' : ''}><span>Include in World Info Scanning</span>${helpIconHtml('scan')}</label>`;
}

function renderSettings() {
    const container = document.getElementById('extensions_settings2') || document.getElementById('extensions_settings');
    if (!container || document.getElementById('cs_settings_block')) return;
    const s = settings();
    const block = document.createElement('div');
    block.id = 'cs_settings_block';
    block.classList.add('cs_settings');
    block.innerHTML = `
        <div class="inline-drawer">
            <div class="inline-drawer-toggle inline-drawer-header">
                <b>Consistent Story</b>
                <div class="inline-drawer-icon fa-solid fa-circle-chevron-down down"></div>
            </div>
            <div class="inline-drawer-content">
                <div class="cs_body">
                    <label class="checkbox_label"><input type="checkbox" id="cs_enabled" ${s.enabled ? 'checked' : ''}><span>Enabled</span>${helpIconHtml('enabled')}</label>
                    <label class="checkbox_label"><input type="checkbox" id="cs_auto" ${s.autoUpdate ? 'checked' : ''}><span>Auto-update notes after each message (uncheck to pause)</span>${helpIconHtml('autoUpdate')}</label>
                    ${tierControlsHtml('hot', 'Current state injection', s)}
                    ${tierControlsHtml('cold', 'Established facts injection', s)}
                    <div class="cs_section"><span>Scene state</span>${helpIconHtml('sceneSection')}</div>
                    <label class="checkbox_label"><input type="checkbox" id="cs_scene_enabled" ${s.sceneEnabled ? 'checked' : ''}><span>Track scene state (outfits + objects in the scene)</span>${helpIconHtml('sceneTracking')}</label>
                    <label class="checkbox_label"><input type="checkbox" id="cs_scene_inject" ${s.sceneInject ? 'checked' : ''}><span>Add the "Right now" scene line to Current state injection</span>${helpIconHtml('sceneInject')}</label>
                    <div class="cs_btnrow" id="cs_panel_btn_row">
                        <button id="cs_open_panel" class="menu_button">Show scene panel</button>
                        ${helpIconHtml('scenePanelBtn')}
                    </div>
                    <div class="cs_section"><span>Injection size</span>${helpIconHtml('sizeSection')}</div>
                    <div class="cs_numrow">
                        <label><span>Current state max characters</span>${helpIconHtml('hotMaxChars')}<input id="cs_hot_maxchars" class="text_pole widthUnset" type="number" min="0" max="100000" value="${s.hotMaxChars}"></label>
                        <label><span>Facts max characters</span>${helpIconHtml('coldMaxChars')}<input id="cs_cold_maxchars" class="text_pole widthUnset" type="number" min="0" max="100000" value="${s.coldMaxChars}"></label>
                    </div>
                    <div class="cs_section"><span>Extraction</span></div>
                    <div class="cs_numrow">
                        <label><span>Response length</span>${helpIconHtml('extractLength')}<input id="cs_extract_len" class="text_pole widthUnset" type="number" min="50" max="10000" value="${s.extractResponseLength}"></label>
                        <label><span>Attempts</span>${helpIconHtml('extractAttempts')}<input id="cs_extract_attempts" class="text_pole widthUnset" type="number" min="1" max="5" value="${s.extractAttempts}"></label>
                    </div>
                    <div class="cs_statusrow">${helpIconHtml('status')}<div id="cs_status" class="cs_status"></div></div>
                    <div class="cs_btnrow">
                        <button id="cs_open_editor" class="menu_button">View / edit notes</button>
                        <button id="cs_extract_last" class="menu_button">Update notes now</button>
                    </div>
                </div>
            </div>
        </div>`;
    container.appendChild(block);
    const save = () => getContext().saveSettingsDebounced();
    const numOr = (v, fallback) => {
        const n = Number(v);
        return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
    };
    // Every injection control writes extensionSettings, saves, and
    // re-injects — the same handler shape as the Enabled checkbox.
    const wireTier = (prefix) => {
        block.querySelectorAll(`input[name="cs_${prefix}_position"]`).forEach(radio => {
            radio.addEventListener('change', (e) => {
                settings()[`${prefix}Position`] = Number(e.target.value);
                save(); refreshInjection();
            });
        });
        const depthEl = block.querySelector(`#cs_${prefix}_depth`);
        depthEl.addEventListener('change', () => {
            settings()[`${prefix}Depth`] = numOr(depthEl.value, defaultSettings[`${prefix}Depth`]);
            depthEl.value = settings()[`${prefix}Depth`];
            save(); refreshInjection();
        });
        block.querySelector(`#cs_${prefix}_role`).addEventListener('change', (e) => {
            settings()[`${prefix}Role`] = Number(e.target.value);
            save(); refreshInjection();
        });
        block.querySelector(`#cs_${prefix}_scan`).addEventListener('change', (e) => {
            settings()[`${prefix}Scan`] = e.target.checked;
            save(); refreshInjection();
        });
    };
    wireTier('hot');
    wireTier('cold');
    const wireNum = (id, key, { reinject = true } = {}) => {
        const el = block.querySelector(id);
        el.addEventListener('change', () => {
            settings()[key] = numOr(el.value, defaultSettings[key]);
            el.value = settings()[key];
            save();
            if (reinject) refreshInjection();
        });
    };
    wireNum('#cs_hot_maxchars', 'hotMaxChars');
    wireNum('#cs_cold_maxchars', 'coldMaxChars');
    wireNum('#cs_extract_len', 'extractResponseLength', { reinject: false });
    wireNum('#cs_extract_attempts', 'extractAttempts', { reinject: false });
    block.querySelector('#cs_enabled').addEventListener('change', (e) => { settings().enabled = e.target.checked; save(); refreshInjection(); syncWandMenuItem(); });
    block.querySelector('#cs_auto').addEventListener('change', (e) => { settings().autoUpdate = e.target.checked; save(); });
    block.querySelector('#cs_scene_enabled').addEventListener('change', (e) => { settings().sceneEnabled = e.target.checked; save(); refreshInjection(); syncWandMenuItem(); });
    block.querySelector('#cs_open_panel').addEventListener('click', () => setScenePanelOpen(!settings().scenePanelOpen));
    block.querySelector('#cs_scene_inject').addEventListener('change', (e) => { settings().sceneInject = e.target.checked; save(); refreshInjection(); });
    block.querySelector('#cs_open_editor').addEventListener('click', openNotesEditor);
    block.querySelector('#cs_extract_last').addEventListener('click', () => {
        // Manual means manual (audit B12): bypass the Auto-update
        // pause, and say so honestly when the extension is disabled
        // instead of toasting success over a dead button.
        if (!settings().enabled) { toastr.error('Consistent Story is disabled — enable it first.'); return; }
        const n = chat().length;
        if (n) { enqueue(n - 1, { manual: true }); toastr.info('Updating notes for the latest message…'); }
    });
    updateStatusLine();
}

export function init() {
    renderSettings();
    buildScenePanel();
    syncWandMenuItem();
    bindEvents();
    validateChainAndRepair();
    console.log(LOG, 'active: per-swipe continuity ledger, one-behind injection, scene state + panel');
}
