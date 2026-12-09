// Consistent Story v1.13.91 — auto-generated continuity ledger for the
// current chat: who is where, who holds what, conditions, relationships,
// facts and open threads. See DESIGN.md for the full design and the
// research behind it. Short version:
//  - Structured outfits + Locked Details + critic (v1.12.2): outfits
//    may be structured items with state attributes (backward
//    compatible with the free-text string); Locked Details are
//    owner-authored hard facts stored per chat beside the snapshot
//    index — never extracted, never evidence-gated, injected ahead
//    of the ledger with first claim on the hot budget. The existing
//    extraction call also returns critic violations (no extra call
//    per message): a character message contradicting a locked
//    detail or tracked state is NOT committed and is surfaced in
//    the panel and on the message with a regenerate-as-new-swipe
//    fix path; a USER message contradiction becomes a pending
//    question (change or slip?) and commits nothing until the
//    owner answers — intentional in-story actions never flag.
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
    planExtractionBatches, panelSceneView, isNotesSectionCollapsed, locationPhrase, CHECKPOINT_INTERVAL, isCheckpointDepth, normalizeState,
    compactLedgerForPrompt, EXTRACT_LEDGER_TOKEN_BUDGET,
    outfitText, normalizeLockedDetails, renderLockedBlock,
    validateViolations, blockingViolations, userFlagFromViolation,
    pendingFlagFor, resolveUserFlag, escapeHtml, filterLockedOps,
    verifyLedgerAgainstText, markItemsMentioned, validateOp,
    verifierErrorsText, majorityVoteOps, verifyInvariants,
} from './story-core.js?v=1.13.94';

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
    // Sampling for the extraction call (v1.13.93, report §5):
    // temperature 0 for the single greedy extraction — the
    // model's most probable token at each step. It does not make
    // a wrong argmax right, but it makes the error reproducible
    // (the same input fails the same way, so a golden-set test
    // can catch it) and removes sampling noise from the ledger.
    // Applied only to this extension's own extraction calls via
    // the TEXT_COMPLETION_SETTINGS_READY hook — the owner's own
    // generations are never touched. 0 = greedy; raise only to
    // sample (self-consistency mode uses 0.7 for its samples).
    extractTemperature: 0,
    // Self-consistency (v1.13.93, report §2a): OFF by default.
    // When on, each extraction samples 3 times at temperature 0.7
    // and majority-votes per op. That is 3x the model calls per
    // message — only worth it on high-value turns, and only with
    // the owner's eyes open. The default greedy path never pays it.
    selfConsistency: false,
    // scene state (v1.5.0)
    sceneEnabled: true,    // track outfits + scene objects; show the panel
    sceneInject: true,     // add the compact "Right now" line to the hot tier
    scenePanelOpen: false, // panel visibility, persisted across reloads
    scenePanelPinned: true, // native drawer pin (v1.8.0): exempt from core's drawer close-all.
    // Default ON since 2026-12-05, the owner's explicit preference:
    // core autocloses any unpinned drawer on an outside click, and
    // the owner wants the panel to stay active until HE closes it.
    // Unpinning in the panel restores core's autoclose by his own
    // explicit act — nothing else may take the panel down.
    // Story Notes collapse (v1.13.94): the notes section is
    // collapsed by default — the owner checks them on demand while
    // their quality is still being proven. Persisted like
    // scenePanelOpen; the settings migration fills it for existing
    // installs, so everyone gets the collapsed default.
    notesCollapsed: true,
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
    // v1.12.2 per-chat owner/critic data, stored beside the snapshot
    // index (never inside snapshots: locked details are not derived
    // from messages, so chain rebuilds must never touch them).
    if (!Array.isArray(st.lockedDetails)) st.lockedDetails = [];
    if (!Array.isArray(st.violations)) st.violations = [];
    if (!Array.isArray(st.userFlags)) st.userFlags = [];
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
    // v1.10.0 audit (defect L4): a checkpoint's stored state used to
    // be returned by reference — any caller mutating it corrupted
    // the stored ledger without a persist boundary. Hand out a copy.
    if (snap.state) return structuredClone(snap.state);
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
    // v1.10.0 audit (defect C3b): if the selected snapshot's chain
    // cannot be reconstructed, injection used to turn OFF entirely.
    // Fall back to the next older eligible snapshot instead —
    // slightly older truth beats silence.
    const excluded = {};
    for (let attempt = 0; attempt < 50; attempt++) {
        const pool = attempt === 0 ? st.snapshots : { ...st.snapshots, ...excluded };
        const key = baseSnapshotKey(pool, chat(), { excludeTail: excludeTailForGeneration });
        if (!key) return null;
        const state = snapshotState(st, key);
        if (state) return { key, snap: st.snapshots[key], state };
        console.warn(LOG, `snapshot ${key}: state reconstruction failed — falling back to an older snapshot for injection`);
        excluded[key] = { ...st.snapshots[key], failed: true };
    }
    return null;
}

function refreshInjection() {
    const s = settings();
    const found = s.enabled ? committedSnapshot() : null;
    // Locked Details (v1.12.2, order fixed v1.12.4): owner-authored
    // hard facts take the FIRST claim on the shared hot-tier budget
    // (capped inside renderLockedBlock) but render AFTER the ledger
    // — recency wins with local models, and on 2026-12-08 a stale
    // ledger ("before the harbour bell" + open signal-lamp thread) rendered
    // after the locks simply out-argued them. They inject even
    // before the
    // first snapshot exists: the owner's facts do not wait for the
    // tracker to catch up.
    const locked = s.enabled
        ? renderLockedBlock(store().lockedDetails, Math.max(0, s.hotMaxChars))
        : { text: '', included: 0, dropped: 0 };
    const lockedBlock = locked.text
        ? `[Locked details — stated by the owner as current fact. These outrank the story state: never contradict them, never restate them as if they could change.]\n${locked.text}`
        : '';
    if (!found) {
        setExtensionPrompt(INJECT_HOT, lockedBlock, s.hotPosition, s.hotDepth, s.hotScan, s.hotRole);
        setExtensionPrompt(INJECT_COLD, '', s.coldPosition, s.coldDepth, s.coldScan, s.coldRole);
        lastInjection = { key: null, chars: lockedBlock.length };
        updateStatusLine();
        refreshScenePanel();
        return;
    }
    const remainingHot = Math.max(0, s.hotMaxChars - (lockedBlock ? lockedBlock.length + 1 : 0));
    const { hot, cold } = renderState(found.state, {
        hotCap: remainingHot, coldCap: s.coldMaxChars,
        sceneLine: s.sceneEnabled && s.sceneInject,
        lockedDetails: store().lockedDetails,
    });
    const header = lockedBlock
        ? '[Story state — continuity ledger, subordinate to the Locked details below. Where the ledger and a Locked detail disagree, the Locked detail is right and the ledger entry is stale: ignore it. This is where everyone is NOW: never move characters back to earlier locations, and never replay an event the ledger marks completed.]'
        : '[Story state — authoritative continuity ledger. If the reply would contradict it, follow the ledger. This is where everyone is NOW: never move characters back to earlier locations, and never replay an event the ledger marks completed.]';
    const hotText = [hot ? `${header}\n${hot}` : '', lockedBlock].filter(Boolean).join('\n');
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
    'When an item stops being held, worn or carried — taken away, removed, set aside, put down, dropped, or replaced by something else — record it with drop_item or set_item_status (set_outfit when it was worn), never only as a condition or a fact. A condition saying an item was removed does not remove it from the ledger.',
    'Before returning {"ops": []}, check the message once more for exactly four things: anyone undressing, stripping, or left bare; any item set aside, put down, dropped, or taken away; anyone leaving, gone, or no longer present; anyone changing clothes. If any of them happened, emit the op for it — an empty delta for such a message is a failure, not a success.',
    'Story notes (add_note): RARELY, when the message holds a small storytelling detail that fits NO other op — the exact wording of a promise, a recurring motif or symbol, a mood beat clearly meant to pay off later — record it as ONE short add_note (a single sentence, under 240 characters). Never use add_note for facts, locations, items or threads (those have their own ops), never summarise the message, never repeat a motif an earlier note already recorded, and never add more than one note per message. Most messages need no note at all.',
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
    'Structured outfits: when you emit set_outfit, prefer the structured form — "items": [{"name": "<the garment or accessory, in the message\'s own words>", "states": ["<one current state word>", "..."]}, ...] — one entry per garment or accessory, with each item\'s CURRENT state words (the states the message supports: worn, open, closed, damp, and the like). The free-text "outfit" string is still accepted for simple cases. Carry forward the states of items the message does not change: the items list is the character\'s FULL current outfit, replacing the old one.',
    'Clothing CHANGES are outfit ops even when no new garment is named: undressing, stripping, removing or discarding a garment, or being naked/bare means emit set_outfit with the FULL remaining outfit (an empty items list when nothing is worn). A garment on the floor, folded, or held in a hand is NOT worn — remove it from items. When a message shows a character wearing something the ledger does not list, or no longer wearing something it does, emit the corrected full outfit in this same delta; never leave a stale outfit standing because the change was described as an action instead of a description.',
    'Record outfits for EVERY character whose clothing the message mentions — including secondary characters and the user character (jeans, a t-shirt, a uniform) — not only the main character. If their outfit is unknown and the message names a garment they wear, set_outfit with what is named.',
    'A character location (move) is a place — a room, a building, an area, a town. A position inside the scene ("by the table", "near the window", "at the chart table") is NOT a location: do not emit a move for it; the scene location already says where they are.',
    'Scene time is a phase or clock reading ("after the performance", "late at night", "morning") — never an action clause ("during X\'s use of Y", "while he...", "after X has finished"). If the message gives no time, omit it; never invent one.',
    'An outfit is the garments and accessories the character wears, in the message\'s own terms — never a verb phrase or a description of what they are doing ("stretching and fixing his collar" is not an outfit; omit the outfit when the message names no garment).',
];
const EXTRACTION_REPAIR_LINE = 'IMPORTANT: your previous reply was not valid JSON ops. Reply with ONLY the JSON object — no prose, no code fences — and keep evidence quotes short.';

// Critic rules (v1.12.2, narrowed v1.13.93, report §4b): the SAME
// extraction response also judges the message — no extra model call
// per message. The critic checks against the LOCKED DETAILS block
// (when present) and the CURRENT LEDGER in the prompt;
// validateViolations in story-core re-checks every claimed
// violation against the real sources before anything acts on it,
// so an invented violation dies in validation. Narrowed: one claim
// at a time, source span first, quote required, ternary verdict —
// the critic judges each candidate contradiction separately and
// returns SUPPORT / CONTRADICT / NO-MENTION with the exact source
// span that decides it; only CONTRADICT is a violation. A broad
// holistic "is this state correct?" invites the position and
// verbosity biases the report documents; a per-claim ternary
// verdict with a required quote does not. The critic advises,
// code decides: validateViolations drops any verdict that is not
// CONTRADICT, and any detail that is not a verbatim quote.
const CRITIC_RULES = [
    'Critic check (same reply): also return "violations": a list of statements in the message that CONTRADICT a locked detail or the tracked state in the CURRENT LEDGER (a character\'s recorded outfit items and their states, who is present, locations, conditions, held items), or that CHANGE such a tracked state with no evidence in the message itself. Judge ONE claim at a time: for each candidate, put the source span first (the exact sentence from the NEW MESSAGE, then the locked detail or ledger claim it is judged against), quote both verbatim, and give a ternary verdict — "verdict": "SUPPORT" (the message supports the recorded state), "CONTRADICT" (the message contradicts it), or "NO-MENTION" (the message says nothing about it). Only CONTRADICT is a violation: list ONLY the CONTRADICT claims in "violations". Each violation is {"kind": "locked" | "state" | "unevidenced-change", "verdict": "CONTRADICT", "detail": a verbatim quote of the exact offending sentence or phrase from the message, "conflictsWith": the locked detail text or the ledger claim it contradicts, copied exactly from LOCKED DETAILS / CURRENT LEDGER, "category": "contradiction" | "action", "rewrite": one corrected sentence (optional — only when a single sentence can be fixed cleanly), "establishedBy": {"mesId": the index of an earlier message that established the contradicted state, "quote": a verbatim quote from it} (optional — include it when you can name that message)}. Pinpoint, never generalise: a violation without the exact quote and the exact contradicted text is useless and will be discarded. When the message contradicts nothing, "violations" is []. Never invent a violation to fill the list.',
    'Outfits in the ledger may be structured items with states (an item name with its current states in parentheses). A message that shows such an item in a different state (fastened instead of open, removed, suddenly dry) without the message itself showing the change happen contradicts the ledger: kind "state", or "locked" when a locked detail covers it.',
    'For a message from the USER\'s own character: their ACTIONS legitimately change the story (picking something up, going somewhere, deciding something) — mark those "action" and still record their ops normally. Only mark "contradiction" when the message ASSERTS an established fact differently (a clothing state, a place, who is present). Never flag dialogue, opinions, intentions, questions or new choices.',
];

// Bound the ledger embedded in an extraction prompt (v1.10.0
// audit, defect H10): injection is capped, the extractor's input
// was not — a long story's ledger grows until the side call itself
// overflows the local model's context and every extraction starts
// failing. The compaction itself lives in story-core.js
// (compactLedgerForPrompt): staged, and denominated in ESTIMATED
// TOKENS since gap fix G2 (2026-12-05) — the old cap here counted
// 12000 characters of JSON against a token context, and never
// re-checked its own result. This wrapper only adds the logging:
// every compaction is visible, and a prompt copy that still
// exceeds the budget after the final stage warns loudly instead
// of passing silently.
function ledgerForPrompt(state) {
    const r = compactLedgerForPrompt(state);
    if (r.stage > 0) {
        console.log(LOG, `extraction prompt ledger compacted (stage ${r.stage}, ~${r.tokensBefore} -> ~${r.tokensAfter} est. tokens)`);
    }
    if (r.tokensAfter > EXTRACT_LEDGER_TOKEN_BUDGET) {
        console.warn(LOG, `extraction prompt ledger still ~${r.tokensAfter} est. tokens after compaction (budget ${EXTRACT_LEDGER_TOKEN_BUDGET}) — the live scene alone exceeds it`);
    }
    return r.state;
}

function lockedBlockForPrompt(lockedDetails) {
    const locked = normalizeLockedDetails(lockedDetails);
    if (!locked.length) return null;
    return `LOCKED DETAILS (owner-stated current facts — they outrank the ledger; a message statement contradicting one is a "locked" violation):\n${locked.map(d => `- ${d.text}`).join('\n')}`;
}

function buildExtractionPrompt(baseState, speaker, text, { repair = false, scene = true, lockedDetails = [], verifierErrors = '' } = {}) {
    const lines = [...EXTRACTION_RULES, ...(scene ? SCENE_RULES : []), ...CRITIC_RULES];
    if (repair) lines.push(EXTRACTION_REPAIR_LINE);
    // Verifier-driven re-prompt (v1.13.93, report §4a): the verifier
    // rejected the previous attempt's ops. Its exact error text is
    // appended so the model can fix the specific failure — a
    // re-prompt WITH the error, never a bare "review and improve".
    if (verifierErrors) lines.push(verifierErrors);
    const lockedBlock = lockedBlockForPrompt(lockedDetails);
    if (lockedBlock) lines.push(lockedBlock);
    lines.push(`CURRENT LEDGER:\n${JSON.stringify(baseState)}`, `NEW MESSAGE (${speaker}):\n${text}`);
    return lines.join('\n\n');
}

// Batch form (B16 coalescing): several settled messages, ONE call.
// Same rules; the evidence pool is the union of the batch's texts.
function buildBatchExtractionPrompt(baseState, entries, { repair = false, scene = true, lockedDetails = [], verifierErrors = '' } = {}) {
    const lines = [...EXTRACTION_RULES, ...(scene ? SCENE_RULES : []), ...CRITIC_RULES];
    if (repair) lines.push(EXTRACTION_REPAIR_LINE);
    if (verifierErrors) lines.push(verifierErrors);
    const lockedBlock = lockedBlockForPrompt(lockedDetails);
    if (lockedBlock) lines.push(lockedBlock);
    lines.push(`CURRENT LEDGER:\n${JSON.stringify(baseState)}`);
    lines.push('Keep the reply compact so it fits: at most 14 ops total, evidence quotes under 12 words each, and only the changes that matter at the END of the run.');
    lines.push('These messages are a SEQUENCE: process them in order, and where they disagree the LATER message wins. The delta must describe the state at the END of the last message — scene location/time, outfits, who is present — never the state at the start of the run. If clothing, location or scene time changed at any point in the run, emit the op for its final state.');
    lines.push(`NEW MESSAGES (in order — evidence quotes may come from any of them):\n${entries.map(e => `(${e.speaker}):\n${e.text}`).join('\n\n')}`);
    return lines.join('\n\n');
}

// Scene tracking off (settings): strip the scene-only ops from a
// model's reply before validation — set_outfit entirely, and the
// objects list off set_scene (its location/time/present are core
// ledger, not scene extras, and keep working). Stored deltas from
// when tracking was on are untouched: history stays history, and
// reconstruction replays them as recorded.

// v1.13.85 (cycle 180): self-healing commit — the model ops go
// through the normal filters + validation, then the deterministic
// verifier reads the same message text against the resulting
// ledger and repairs the provable misses (a strip with no outfit
// op, a set-aside item with no drop, a departure with no present
// removal). Repair ops take the same filtered + validated path as
// model ops, so a repair the message does not support verbatim is
// dropped like any invalid op. The call sites keep passing the
// already-filtered model ops, so this helper only filters the
// REPAIR ops. Returns { state, applied, rejected, repaired } —
// `repaired` counts the applied repair ops, so the snapshot can
// say the fix came from the verifier. An empty model delta is a
// repair trigger here, not a silent success.
function applyDeltaVerified(base, ops, fullText, mesId, { lockedDetails = [], segments = null } = {}) {
    const first = applyDelta(base, ops, fullText, mesId);
    const segs = segments ?? [{ text: fullText, speaker: '' }];
    const repair = verifyLedgerAgainstText(first.state, segs, mesId);
    let state = first.state;
    let applied = [...first.applied];
    let rejected = [...first.rejected];
    let repaired = 0;
    if (repair.ops.length) {
        const second = applyDelta(state, filterLockedOps(filterSceneOps(repair.ops), lockedDetails), fullText, mesId);
        state = second.state;
        applied = [...applied, ...second.applied];
        rejected = [...rejected, ...second.rejected];
        repaired = second.applied.length;
        if (repaired) console.log(LOG, `message ${mesId}: verifier repaired ${repaired} op(s)`, second.applied.map(o => o.op));
    }
    // Record which items this message named, so the verifier's
    // motionless rule can tell a recently-mentioned item (still in
    // play) from a stale one (v1.13.90).
    markItemsMentioned(state, fullText, mesId);
    return { state, applied, rejected, repaired };
}

// Stored-state revalidation (v1.13.91): a sticky owner-edited
// snapshot is never re-extracted — the model never sees it again —
// so a fact the stored state gets wrong never heals, and later
// rules build on the wrong fact (live: Hana 8:0 stored the umbrella
// as held with no location, although the message says she sets it
// on a nearby table; msg 23's motionless rule then dropped it to
// the floor). Revalidating the stored state against its OWN message
// text with the verifier repairs exactly the text-supported facts
// (R4 sets the umbrella on the table) and nothing else: the
// owner's corrections survive unless the message text itself
// contradicts them, the repair takes the same filtered + validated
// path as model ops, and the snapshot is marked repaired so the
// fix is visible. Deterministic and idempotent — a repaired state
// yields no further ops on re-run — so it is safe to run on every
// sticky touch (rebuild, backfill, chain repair, batch). Returns
// the number of applied repair ops.
function revalidateStoredState(storeRef, key, text, speaker, mesId) {
    const snap = storeRef?.snapshots?.[key];
    if (!snap?.state) return 0;
    const repair = verifyLedgerAgainstText(snap.state, [{ text, speaker }], mesId);
    if (!repair.ops.length) return 0;
    const second = applyDelta(snap.state, filterLockedOps(filterSceneOps(repair.ops), storeRef.lockedDetails ?? []), text, mesId);
    if (!second.applied.length) return 0;
    snap.state = second.state;
    snap.repaired = true;
    // Record the repair ops on the delta so the snapshot's delta
    // stays an honest record of the ops that produced this state
    // (the applyDeltaVerified convention); reconstruction reads the
    // stored state, not the delta, so this never double-applies.
    if (snap.delta && Array.isArray(snap.delta.ops)) snap.delta.ops.push(...second.applied);
    else snap.delta = { ops: [...second.applied] };
    markItemsMentioned(snap.state, text, mesId);
    console.log(LOG, `snapshot ${key}: revalidated stored state, repaired ${second.applied.length} op(s)`, second.applied.map(o => o.op));
    return second.applied.length;
}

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
// True only while a self-consistency sample is in flight (v1.13.93):
// the sampler hook sets temperature 0.7 for those calls (diversity
// for the vote) instead of the greedy extractTemperature (0).
let selfConsistencySampling = false;

// True between GENERATION_STARTED and GENERATION_ENDED/STOPPED for a
// real (non-dry-run) generation (audit B16). Extraction never starts
// while this is set, and a call that a generation overtakes is
// abandoned and re-queued instead of committing into the middle of
// the owner's reply or being written off as failed. (generateRaw
// does not emit these events — the extension's own calls never trip
// the gate.)
let generationInProgress = false;
// When the current generation started (defect M8 watchdog).
let generationStartedAt = 0;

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
// One extraction call gets at most this long before it counts as
// abandoned (v1.10.0 audit, defect C5): a generateRaw call that never
// settles used to wedge the queue processor with `processing` stuck
// true — extractions silently stopped landing for the rest of the
// session (the owner's snapshots once fell 40+ minutes behind with
// no error anywhere). A timeout takes the 'aborted' path: re-queue,
// never mark failed, and the queue lives to drain another day.
const EXTRACT_TIMEOUT_MS = 240000;

// Verifier-driven re-prompt and self-consistency (v1.13.93).
// verifyOps: optional (ops) => string[] — the caller's verifier
// (validateOp over the base state + message text). When it returns
// rejection reasons and an attempt remains, the next attempt is
// re-prompted WITH the verifier's exact error text (cap 2 attempts
// total, the extractAttempts setting), then the clean ops commit
// and the rejections are logged — never an unbounded "review and
// improve" loop, never the model correcting itself on its own say-so.
// The parse-level retry (invalid JSON / truncation) and the
// verifier-level retry share the same attempt budget; a verifier
// rejection consumes one attempt, which is the point — the model
// gets exactly one chance to fix the specific failure.
// Self-consistency (opt-in, default OFF): when
// settings().selfConsistency is true, each extraction samples 3
// times at temperature 0.7 and majority-votes per op. That is 3x
// the model calls per message; the default greedy path never pays
// it. Violations ride the extraction, so they are voted the same
// way (a violation kept only if ≥2 samples agree on its detail).
async function runExtractionAttempts(promptFor, { verifyOps = null } = {}) {
    const s = settings();
    // Self-consistency (v1.13.93, report §2a): 3 samples at
    // temperature 0.7, majority vote per op. Opt-in, default off.
    if (s.selfConsistency) {
        const opSamples = [];
        const violationSamples = [];
        extractionInFlight = true;
        selfConsistencySampling = true;
        try {
            for (let n = 0; n < 3; n++) {
                let timeoutId = null;
                try {
                    const raw = await Promise.race([
                        generateRaw({
                            prompt: promptFor(false),
                            systemPrompt: 'You are a precise continuity tracker. Output only the requested JSON.',
                            responseLength: s.extractResponseLength,
                        }),
                        new Promise((_, reject) => {
                            timeoutId = setTimeout(() => reject(new Error('extraction timed out')), EXTRACT_TIMEOUT_MS);
                        }),
                    ]).finally(() => clearTimeout(timeoutId));
                    const parsed = parseDeltaResponse(raw);
                    if (parsed) {
                        opSamples.push(parsed.ops || []);
                        violationSamples.push(parsed.violations ?? []);
                    }
                } catch (err) {
                    if (isAbortError(err)) return { status: 'aborted' };
                    if (String(err?.message ?? '') === 'extraction timed out') {
                        console.warn(LOG, 'self-consistency sample timed out — treating as aborted (re-queue, not failed)');
                        return { status: 'aborted' };
                    }
                    console.warn(LOG, `self-consistency sample ${n + 1} failed`, err);
                }
                if (generationInProgress) return { status: 'aborted' };
            }
        } finally {
            extractionInFlight = false;
            selfConsistencySampling = false;
        }
        if (!opSamples.length) return { status: 'failed', lastRaw: '' };
        // Majority-vote the violations by (kind, detail,
        // conflictsWith): a violation kept only if ≥2 samples
        // agree on it — the same ≥2 rule as the ops vote.
        const vCounts = new Map();
        const vByKey = new Map();
        for (const vs of violationSamples) for (const v of vs) {
            const k = JSON.stringify([v.kind ?? '', v.detail ?? '', v.conflictsWith ?? '']);
            vCounts.set(k, (vCounts.get(k) ?? 0) + 1);
            if (!vByKey.has(k)) vByKey.set(k, v);
        }
        const violations = [...vCounts.entries()].filter(([, n]) => n >= 2).map(([k]) => vByKey.get(k));
        return { status: 'ok', ops: majorityVoteOps(opSamples), violations };
    }
    const attempts = Math.max(1, s.extractAttempts || 2);
    extractionInFlight = true;
    let lastRaw = '';
    let verifierErrors = '';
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
                let timeoutId = null;
                const raw = await Promise.race([
                    generateRaw({
                        prompt: promptFor(attempt > 0, verifierErrors),
                        systemPrompt: 'You are a precise continuity tracker. Output only the requested JSON.',
                        responseLength: s.extractResponseLength,
                    }),
                    new Promise((_, reject) => {
                        timeoutId = setTimeout(() => reject(new Error('extraction timed out')), EXTRACT_TIMEOUT_MS);
                    }),
                ]).finally(() => clearTimeout(timeoutId));
                lastRaw = String(raw ?? '').slice(0, 300);
                const parsed = parseDeltaResponse(raw);
                // A salvaged (truncated) reply is a partial delta:
                // END-state ops and critic violations in the lost
                // tail never land if it commits as full success.
                // Retry with the repair prompt; accept salvage only
                // on the final attempt, where partial beats failed.
                if (parsed && (!parsed.salvaged || attempt === attempts - 1)) {
                    // Verifier-driven re-prompt: the verifier
                    // rejected some ops. Give the model exactly one
                    // chance to fix the specific failure, with the
                    // verifier's exact error text in the prompt.
                    // If this is the last attempt, the clean ops
                    // commit and the rejections are logged (the
                    // applyDeltaVerified path) — no-change fallback.
                    if (verifyOps && attempt < attempts - 1) {
                        const reasons = verifyOps(parsed.ops || []);
                        if (reasons.length) {
                            verifierErrors = verifierErrorsText(reasons.map(r => ({ error: r })));
                            console.warn(LOG, `verifier rejected ${reasons.length} op(s) — re-prompting with the exact errors`, reasons);
                            continue;
                        }
                    }
                    return { status: 'ok', ops: parsed.ops, violations: parsed.violations ?? [] };
                }
                if (parsed?.salvaged) console.warn(LOG, 'extraction response truncated — salvaged ops held for repair retry');
                console.warn(LOG, 'extraction response was not a JSON ops object:', String(raw).slice(0, 200));
            } catch (err) {
                if (isAbortError(err)) return { status: 'aborted' };
                if (String(err?.message ?? '') === 'extraction timed out') {
                    console.warn(LOG, 'extraction attempt timed out — treating as aborted (re-queue, not failed)');
                    return { status: 'aborted' };
                }
                lastRaw = String(err?.message ?? err).slice(0, 300);
                console.warn(LOG, `extraction attempt ${attempt + 1} failed`, err);
            }
            if (generationInProgress) return { status: 'aborted' };
        }
        // The failed snapshot keeps the last raw response (defect
        // C6): until now a failed extraction left NO trace of what
        // the model actually returned, so the failure mode (empty
        // '{}', truncated JSON, prose) was unrecoverable after the
        // fact — the owner's msg-12 extraction failed exactly this
        // way and nobody could say why.
        return { status: 'failed', lastRaw };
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
function makeSnapshot({ mesId, swipeId, text, parentKey, parentSnap, delta, state, failed = false, passthrough = false, coalesced = false, batchTail = null, error = null, violations = null, userHeld = false, repaired = false }) {
    const depth = parentSnap && Number.isInteger(parentSnap.depth) ? parentSnap.depth + 1 : 0;
    const snap = {
        v: SNAPSHOT_VERSION, mesId, swipeId, hash: hashText(text), parent: parentKey,
        delta, failed, editedByUser: false, depth,
    };
    if (error) snap.error = String(error).slice(0, 300);
    if (passthrough) snap.passthrough = true;
    if (coalesced) snap.coalesced = true;
    if (batchTail) snap.batchTail = batchTail;
    // Critic (v1.12.2): a snapshot committed as a pass-through
    // because the critic blocked it (character message) or held it
    // (user message awaiting the owner's answer) says so on its
    // face, with the validated violations attached.
    if (Array.isArray(violations) && violations.length) snap.violations = violations;
    if (repaired) snap.repaired = true;
    if (userHeld) snap.userHeld = true;
    if (isCheckpointDepth(depth)) snap.state = state;
    return snap;
}

// Record validated violations in the per-chat log the panel and
// the message banners read (capped; newest last). Returns the
// entries added.
function recordViolations(storeRef, mesId, swipeId, violations, { advisory = false, speaker = '' } = {}) {
    // Supersede on re-extraction (v1.13.90): a re-extracted message
    // replaces its own advisories with the new run's — a stale
    // advisory (a false positive the new run no longer produces)
    // must not hang on the panel forever. Other swipes keep theirs.
    if (Array.isArray(storeRef.violations)) {
        storeRef.violations = storeRef.violations.filter(v => !(v.mesId === mesId && v.swipeId === swipeId));
    }
    const entries = (Array.isArray(violations) ? violations : []).map(v => ({
        mesId, swipeId, kind: v.kind, detail: v.detail, conflictsWith: v.conflictsWith,
        // Pinpointing (v1.12.2): who said it (the message's own
        // name in this chat), exactly what it contradicts (the
        // locked detail text or the ledger claim), and the
        // establishing earlier-message quote when the critic
        // named one.
        speaker: String(speaker ?? ''),
        ...(v.against ? { against: v.against } : {}),
        ...(v.establishedBy ? { establishedBy: v.establishedBy } : {}),
        ...(v.rewrite ? { rewrite: v.rewrite } : {}),
        ...(advisory ? { advisory: true } : {}),
        at: Date.now(),
    }));
    if (!entries.length) return entries;
    storeRef.violations = [...(Array.isArray(storeRef.violations) ? storeRef.violations : []), ...entries].slice(-20);
    return entries;
}

// Bounded automatic retry for FAILED extractions (v1.10.0 audit,
// defect C7): a failed snapshot used to stay failed until the owner
// noticed and pressed "Update notes now" — nothing ever re-queued
// it, so one bad model response froze the ledger at that message
// for the rest of the session (the owner's msg-12 state never
// landed). A failure now re-queues itself a few times with a delay;
// the cap keeps a persistently unparseable message from looping
// forever, and the failed flag + status line stay honest meanwhile.
const failedRetryCounts = new Map();

function scheduleFailedRetry(mesId, textHash) {
    const epoch = chatEpoch;
    const k = `${epoch}:${mesId}:${textHash}`;
    const n = failedRetryCounts.get(k) ?? 0;
    if (n >= 2) return;
    failedRetryCounts.set(k, n + 1);
    // Gap fix G6 (2026-12-05): the timer used to enqueue blindly —
    // switch chats inside the 20s window and it queued that message
    // INDEX in the new chat, a different message entirely. The
    // retry belongs to the chat that scheduled it or to none.
    setTimeout(() => { if (epoch === chatEpoch) enqueue(mesId); }, 20000);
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
    // v1.10.0 audit (defect M8): if a generation died without either
    // ENDED or STOPPED firing (backend disconnect, tab failure), the
    // B16 gate used to stay up forever and extraction silently
    // stopped for the session. A generation older than the watchdog
    // window is treated as dead and the gates are reset.
    if (generationInProgress && generationStartedAt && Date.now() - generationStartedAt > 600000) {
        console.warn(LOG, 'generation gate watchdog: no ENDED/STOPPED for 10 minutes — resetting the gate');
        generationInProgress = false;
        if (excludeTailForGeneration) { excludeTailForGeneration = false; refreshInjection(); }
    }
    // v1.10.0 audit (defect M7): disabling the extension mid-drain
    // now actually stops it — queued items are dropped, not
    // committed behind a disabled toggle.
    if (!settings().enabled) { queue.length = 0; updateStatusLine(); return; }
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

    if (message.is_system || !text.trim()) {
        // Pass-through snapshot (audit B4): a system message used to
        // be skipped entirely, so the NEXT real message found no
        // parent and the ledger silently reset to empty. A system
        // message changes no story state — carry the parent's state
        // forward under its own snapshot so the chain stays unbroken.
        // v1.10.0 audit (defect H7): EMPTY messages (blank swipe
        // variants, empty imports) hit the same trap through a bare
        // early return and are pass-throughs for the same reason.
        const existingSys = storeRef.snapshots[key];
        if (existingSys?.editedByUser) {
            if (existingSys.hash !== hashText(text) || existingSys.stale) {
                existingSys.hash = hashText(text);
                existingSys.stale = false;
                persist();
            }
            return 'ok';
        }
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
        mirrorSnapshot(message, swipeId, storeRef.snapshots[key]);
        persist();
        refreshInjection();
        return 'ok';
    }
    const existing = storeRef.snapshots[key];
    if (existing && existing.hash === hashText(text)) {
        if (existing.editedByUser) {
            // v1.13.84: a hash match does not mean fresh — the
            // snapshot can still carry the stale flag from an
            // earlier truncate. Clear it here (and only here is the
            // flag cleared without re-extraction; the sticky state
            // itself is never overwritten).
            const wasStale = !!existing.stale;
            if (wasStale) existing.stale = false;
            // v1.13.91: revalidate the stored state against its own
            // message text (see revalidateStoredState) — a sticky
            // snapshot is never re-extracted, so without this a
            // wrong stored fact never heals.
            const repaired = revalidateStoredState(storeRef, key, text, message.name || (message.is_user ? 'User' : 'Character'), mesId);
            if (repaired > 0 || wasStale) {
                mirrorSnapshot(message, swipeId, existing);
                persist();
                refreshInjection();
            }
            return 'ok'; // sticky: never overwrite the owner's corrections
        }
        if (!force && !existing.failed) return 'ok'; // a FAILED snapshot retries instead of sticking forever
    }
    if (existing?.editedByUser) {
        // Sticky owner state, message text since edited: revalidate
        // in place (refresh hash, clear stale) instead of leaving a
        // permanently diverged snapshot that chain repair kept
        // truncating descendants over (2026-12-08 rebuild loop).
        const hashChanged = existing.hash !== hashText(text);
        const wasStale = !!existing.stale;
        if (hashChanged || wasStale) {
            existing.hash = hashText(text);
            existing.stale = false;
        }
        // v1.13.91: revalidate the stored state (see
        // revalidateStoredState) — the sticky state is never
        // re-extracted, so this is the only live path that heals
        // a wrong stored fact.
        const repaired = revalidateStoredState(storeRef, key, text, message.name || (message.is_user ? 'User' : 'Character'), mesId);
        if (repaired > 0 || hashChanged || wasStale) {
            mirrorSnapshot(message, swipeId, existing);
            persist();
            refreshInjection();
        }
        return 'ok';
    }

    if (mesId > 0 && !parentSnapshotFor(mesId, storeRef)) {
        // Chain gap: extract the parent first (rebuild path).
        const r = await extractForMessage(mesId - 1, { force, epoch, storeRef });
        if (r === 'aborted') return 'aborted';
        if (!stillCurrent()) return 'discarded';
    }
    const parentSnap = mesId === 0 ? null : parentSnapshotFor(mesId, storeRef);
    let base;
    if (mesId === 0) {
        base = emptyState();
    } else {
        base = parentStateFor(mesId, storeRef);
        if (base === null) {
            // v1.10.0 audit (defect C3): the parent snapshot EXISTS
            // but its state cannot be reconstructed (broken chain).
            // The old code silently fell back to an EMPTY ledger and
            // committed the result as this message's snapshot —
            // wiping the whole story history forward from here with
            // no error anywhere. Fail closed instead: write nothing,
            // surface it, and let the chain repair path rebuild.
            if (parentSnap) {
                console.error(LOG, `message ${mesId}: parent snapshot ${parentKey} exists but its state cannot be reconstructed (broken chain) — refusing to extract against an empty ledger`);
                updateStatusLine('notes chain is broken — rebuild from the notes editor');
                return 'error';
            }
            base = emptyState();
        }
    }

    // Pending user flag (v1.12.2): a question about THIS message is
    // waiting for the owner's answer — extraction must not commit
    // a state change based on it. Commit/keep a held pass-through
    // (prior state governs the next generation) and make NO model
    // call while the question stands.
    const pendingFlag = message.is_user ? pendingFlagFor(storeRef.userFlags, mesId, hashText(text)) : null;
    if (pendingFlag) {
        const held = storeRef.snapshots[key];
        if (!held || held.hash !== hashText(text) || !held.userHeld) {
            const snap = makeSnapshot({
                mesId, swipeId, text, parentKey, parentSnap, delta: null, state: base, passthrough: true, userHeld: true,
            });
            storeRef.snapshots[key] = snap;
            mirrorSnapshot(message, swipeId, snap);
            persist();
            refreshInjection();
        }
        return 'ok';
    }

    const result = await runExtractionAttempts(
        (repair, verifierErrors) => buildExtractionPrompt(ledgerForPrompt(base), message.name || (message.is_user ? 'User' : 'Character'), text, { repair, scene: settings().sceneEnabled, lockedDetails: storeRef.lockedDetails, verifierErrors }),
        {
            // Verifier-driven re-prompt (v1.13.93): validate each op
            // against the base state + message text; the rejection
            // reasons are the re-prompt. The sequential apply in
            // applyDeltaVerified is the authority at commit time —
            // this is only the re-prompt signal, so a false positive
            // costs at most one extra model call, never a wrong commit.
            verifyOps: (ops) => {
                const reasons = [];
                for (const op of ops) {
                    const err = validateOp(op, base, text);
                    if (err) reasons.push(err);
                }
                return reasons;
            },
        },
    );
    if (!stillCurrent()) {
        // The owner switched chats while the model was answering.
        // The result belongs to the old chat; writing it here would
        // contaminate the new chat's store (audit B2).
        console.log(LOG, `discarding extraction for message ${mesId}: the chat changed during the call`);
        return 'discarded';
    }
    if (result.status === 'aborted' || generationInProgress) return 'aborted';
    // v1.10.0 audit (defect H3): the owner may have edited THIS
    // snapshot in the editor while the model call was in flight.
    // The sticky check at the top ran before the call; re-check at
    // commit time or the in-flight result overwrites the owner's
    // correction seconds after the "tracker will build on your
    // version" toast.
    const atKeyNow = storeRef.snapshots[key];
    if (atKeyNow?.editedByUser) return 'ok';
    if (result.status === 'failed') {
        storeRef.snapshots[key] = makeSnapshot({
            mesId, swipeId, text, parentKey, parentSnap, delta: null, state: base, failed: true, error: result.lastRaw ?? null,
        });
        mirrorSnapshot(message, swipeId, storeRef.snapshots[key]);
        persist();
        updateStatusLine('extraction failed — keeping previous state');
        scheduleFailedRetry(mesId, hashText(text));
        return 'ok';
    }
    // Critic gating (v1.12.2): validated violations decide whether
    // this message's delta may commit at all.
    const violations = validateViolations(result.violations, {
        messageText: text, lockedDetails: storeRef.lockedDetails, state: base,
    });
    if (violations.length && message.is_user) {
        // User message: contradictions become pending QUESTIONS —
        // never a block, never a silent change. Actions and
        // advisory notes never flag (userFlagFromViolation
        // filters). While a flag stands, the message is held
        // (see the pending check above) and the prior committed
        // state governs the next generation.
        const flags = violations
            .map(v => userFlagFromViolation(v, {
                mesId, swipeId, textHash: hashText(text),
                speaker: message.name || 'User',
            }))
            .filter(Boolean);
        if (flags.length) {
            storeRef.userFlags = [
                ...(Array.isArray(storeRef.userFlags) ? storeRef.userFlags : []).filter(f => !flags.some(n => n.id === f.id)),
                ...flags,
            ];
            const snap = makeSnapshot({
                mesId, swipeId, text, parentKey, parentSnap, delta: null, state: base, passthrough: true, userHeld: true, violations,
            });
            storeRef.snapshots[key] = snap;
            mirrorSnapshot(message, swipeId, snap);
            persist();
            refreshInjection();
            updateStatusLine('a question about your message is waiting in the Consistent Story panel');
            return 'ok';
        }
    }
    if (violations.length && !message.is_user) {
        const blocking = blockingViolations(violations);
        const lockedBlocking = blocking.filter(v => v.kind === 'locked');
        recordViolations(storeRef, mesId, swipeId, violations, {
            advisory: !lockedBlocking.length,
            speaker: message.name || 'Character',
        });
        if (lockedBlocking.length) {
            // v1.13.84 (cycle 179): a locked-TOPIC block used to
            // discard the whole message — one mentioned word froze
            // every state change in the reply (live: msg 14, Hana
            // chat, Dec 2026). A locked detail bans its TOPIC, not
            // the message: commit the ops that do not re-record the
            // forbidden topic (filterLockedOps drops those), keep
            // the violation surfaced, and only fall back to the
            // pass-through when nothing clean remains.
            // v1.13.85 (cycle 180): ONLY a locked violation still
            // vetoes. A 'state'-only block no longer does — a state
            // violation means the newest message changed tracked
            // state, and the newest message is the truth; the ledger
            // is stale by definition. Vetoing froze the ledger on
            // legitimate change (live: the strip message's outfit
            // change never landed). State-only blocks fall through
            // to the normal commit below (model ops + verifier),
            // with the violation recorded as advisory.
            if (blocking.every(v => v.kind === 'locked')) {
                const { state, applied, rejected, repaired } = applyDeltaVerified(base, filterLockedOps(filterSceneOps(result.ops), storeRef.lockedDetails), text, mesId, { lockedDetails: storeRef.lockedDetails, segments: [{ text, speaker: message.name || '' }] });
                if (rejected.length) console.warn(LOG, `message ${mesId}: ${rejected.length} op(s) rejected`, rejected);
                if (applied.length) {
                    const snapshot = makeSnapshot({
                        mesId, swipeId, text, parentKey, parentSnap, delta: { ops: applied }, state, violations: blocking, repaired: repaired > 0,
                    });
                    storeRef.snapshots[key] = snapshot;
                    mirrorSnapshot(message, swipeId, snapshot);
                    persist();
                    refreshInjection();
                    updateStatusLine('the last reply mentioned a locked-out topic — that part was left out, the rest was recorded');
                    return 'ok';
                }
            }
            // Character message contradicting a locked detail: the
            // snapshot does NOT commit — the pre-message state stays
            // current, and the violation is surfaced in the panel
            // and on the message with a regenerate-as-new-swipe fix
            // path.
            const snap = makeSnapshot({
                mesId, swipeId, text, parentKey, parentSnap, delta: null, state: base, passthrough: true, violations: blocking,
            });
            storeRef.snapshots[key] = snap;
            mirrorSnapshot(message, swipeId, snap);
            persist();
            refreshInjection();
            updateStatusLine('the last reply contradicted the story state — not recorded (see the panel)');
            return 'ok';
        }
        persist();
    } else if (!message.is_user) {
        // Clean re-extraction (v1.13.90): the new run produced no
        // violations, so this message's old advisories are stale
        // and must clear. recordViolations with an empty list
        // supersedes (removes this message's entries) without
        // adding anything — without this the `violations.length`
        // guard above meant a fixed message's advisory hung on the
        // panel forever.
        recordViolations(storeRef, mesId, swipeId, [], { speaker: message.name || 'Character' });
    }
    const { state, applied, rejected, repaired } = applyDeltaVerified(base, filterLockedOps(filterSceneOps(result.ops), storeRef.lockedDetails), text, mesId, { lockedDetails: storeRef.lockedDetails, segments: [{ text, speaker: message.name || '' }] });
    if (rejected.length) console.warn(LOG, `message ${mesId}: ${rejected.length} op(s) rejected`, rejected);
    if (applied.length === 0 && rejected.length > 0) {
        // v1.10.0 audit (defect C2): a reply whose ops were ALL
        // rejected used to commit as a SUCCESSFUL empty delta — the
        // message was marked tracked forever, injection kept serving
        // the pre-message state, and the UI reported it as learned.
        // That is a failed extraction: record it as one (with the
        // rejection reasons) so the bounded retry can heal it.
        const why = rejected.map(r => r.error).filter(Boolean).slice(0, 3).join('; ');
        storeRef.snapshots[key] = makeSnapshot({
            mesId, swipeId, text, parentKey, parentSnap, delta: null, state: base, failed: true,
            error: `all ${rejected.length} op(s) rejected: ${why}`,
        });
        mirrorSnapshot(message, swipeId, storeRef.snapshots[key]);
        persist();
        updateStatusLine('extraction failed — keeping previous state');
        scheduleFailedRetry(mesId, hashText(text));
        return 'ok';
    }
    const snapshot = makeSnapshot({
        mesId, swipeId, text, parentKey, parentSnap, delta: { ops: applied }, state, repaired: repaired > 0,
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
    let base;
    if (first === 0) {
        base = emptyState();
    } else {
        base = parentStateFor(first, storeRef);
        if (base === null) {
            // Defect C3, batch path: never extract a run against a
            // silently-emptied ledger (see extractForMessage).
            if (parentSnap) {
                console.error(LOG, `batch ${first}-${last}: parent snapshot ${parentKey} exists but its state cannot be reconstructed (broken chain) — refusing to extract against an empty ledger`);
                updateStatusLine('notes chain is broken — rebuild from the notes editor');
                return 'error';
            }
            base = emptyState();
        }
    }
    const entries = mesIds.map(id => {
        const m = messages[id];
        return { mesId: id, swipeId: m.swipe_id ?? 0, speaker: m.name || (m.is_user ? 'User' : 'Character'), text: m.mes ?? '' };
    });
    const combinedText = entries.map(e => e.text).join('\n');
    console.log(LOG, `batch extraction: ${entries.length} messages (${first}-${last}) in one call`);
    const result = await runExtractionAttempts(
        (repair, verifierErrors) => buildBatchExtractionPrompt(ledgerForPrompt(base), entries, { repair, scene: settings().sceneEnabled, lockedDetails: storeRef.lockedDetails, verifierErrors }),
        {
            // Verifier-driven re-prompt (v1.13.93): validate each op
            // against the base state + the combined batch text (the
            // evidence pool is the union of the batch's texts).
            verifyOps: (ops) => {
                const reasons = [];
                for (const op of ops) {
                    const err = validateOp(op, base, combinedText);
                    if (err) reasons.push(err);
                }
                return reasons;
            },
        },
    );
    if (!stillCurrent()) {
        console.log(LOG, `discarding batch ${first}-${last}: the chat changed during the call`);
        return 'discarded';
    }
    if (result.status === 'aborted' || generationInProgress) return 'aborted';
    // Critic in a batch (v1.12.2): a combined call cannot attribute
    // a violation to one message reliably, and the gating rules
    // differ for user vs character messages — so a batch carrying
    // any validated violation falls back to the per-message path,
    // which gates each message precisely. This costs extra calls
    // only on the rare violation path; the common burst stays one
    // call. Pending-held user messages likewise leave the batch:
    // their hold is per-message state, checked in the single path.
    if (result.status === 'ok') {
        const batchViolations = validateViolations(result.violations, {
            messageText: combinedText, lockedDetails: storeRef.lockedDetails, state: base,
        });
        const anyHeld = entries.some(e => messages[e.mesId]?.is_user
            && pendingFlagFor(storeRef.userFlags, e.mesId, hashText(e.text)));
        if (batchViolations.length || anyHeld) {
            console.log(LOG, `batch ${first}-${last}: ${batchViolations.length} violation(s)${anyHeld ? ' / a held user message' : ''} — falling back to per-message extraction for precise gating`);
            for (const id of mesIds) {
                const r = await extractForMessage(id, { epoch, storeRef });
                if (r !== 'ok') return r;
            }
            return 'ok';
        }
    }
    let prevKey = parentKey;
    let prevSnap = parentSnap;
    const commit = (entry, delta, state, flags = {}) => {
        // Defect H3, batch path: never overwrite an owner-edited
        // snapshot for the same text, even mid-batch.
        const atKey = storeRef.snapshots[snapshotKey(entry.mesId, entry.swipeId)];
        if (atKey?.editedByUser) {
            if (atKey.hash !== hashText(entry.text) || atKey.stale) {
                atKey.hash = hashText(entry.text);
                atKey.stale = false;
            }
            // v1.13.91: revalidate the stored state (see
            // revalidateStoredState) — the batch never overwrites an
            // owner-edited snapshot, so this is the only live path
            // that heals a wrong stored fact mid-batch.
            revalidateStoredState(storeRef, snapshotKey(entry.mesId, entry.swipeId), entry.text, entry.speaker, entry.mesId);
            prevKey = snapshotKey(entry.mesId, entry.swipeId);
            prevSnap = atKey;
            return;
        }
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
        // v1.12.5: a failed BATCH (truncated/unparseable reply for
        // a multi-message run) falls back to per-message
        // extraction instead of committing a failed tail. The old
        // path re-queued the same batch on retry, so a rebuild
        // looped forever on the same messages and the panel never
        // caught up. Single-message calls are smaller and parse.
        console.warn(LOG, `batch ${first}-${last} failed (${String(result.lastRaw ?? '').slice(0, 80)}…) — falling back to per-message extraction`);
        for (const id of mesIds) {
            const r = await extractForMessage(id, { epoch, storeRef });
            if (r !== 'ok') return r;
        }
        return 'ok';
    }
    const { state, applied, rejected, repaired } = applyDeltaVerified(base, filterLockedOps(filterSceneOps(result.ops), storeRef.lockedDetails), combinedText, last, { lockedDetails: storeRef.lockedDetails, segments: entries.map(e => ({ text: e.text, speaker: e.speaker })) });
    if (rejected.length) console.warn(LOG, `batch ${first}-${last}: ${rejected.length} op(s) rejected`, rejected);
    // Intermediates carry batchTail (defect H9): their recorded state
    // is the batch base, which is only honest while the tail snapshot
    // carrying the combined delta exists. firstMismatchIndex treats
    // a coalesced snapshot whose batchTail vanished as a divergence.
    const batchTail = snapshotKey(last, entries[entries.length - 1].swipeId);
    if (applied.length === 0 && rejected.length > 0) {
        // Defect C2, batch path: all ops rejected is not a
        // successful empty batch. v1.12.5: fall back per-message
        // (evidence pools shrink to one message, which is what
        // the validator expects) instead of a failed tail that
        // retries the identical batch.
        console.warn(LOG, `batch ${first}-${last}: all ${rejected.length} op(s) rejected — falling back to per-message extraction`);
        for (const id of mesIds) {
            const r = await extractForMessage(id, { epoch, storeRef });
            if (r !== 'ok') return r;
        }
        return 'ok';
    }
    for (const entry of entries.slice(0, -1)) commit(entry, null, base, { coalesced: true, batchTail });
    commit(entries[entries.length - 1], { ops: applied }, state, { repaired: repaired > 0 });
    // Violation clearing (v1.13.93): a clean batch re-extraction
    // supersedes each message's stored violations, the same as the
    // single-message path's "clean re-extraction clears" rule.
    // The batch path never did this — a message re-extracted via a
    // batch (a failed single's retry coalesces into one) kept its
    // stale violation forever, because only extractForMessage
    // called recordViolations. Live: the msg-18 locked violation
    // survived a full rebuild that re-extracted the message cleanly
    // (the critic never re-flagged it; the old entry just never
    // cleared). A clean batch means no message in it contradicted
    // anything, so their stored violations are stale by definition.
    for (const entry of entries) {
        recordViolations(storeRef, entry.mesId, entry.swipeId, [], { speaker: entry.speaker || 'Character' });
    }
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

// Mirror hygiene (gap fix G3, 2026-12-05): the commit paths all
// mirror now, but snapshots also LEAVE the index — chain repair
// prunes and truncates, the editor rebuilds — and their mirrors
// used to linger in message.extra / swipe_info indefinitely, a
// deleted snapshot still travelling with the chat as if current.
// After any repair pass, drop every mirror whose snapshot key is
// no longer in the index of record. Mirrors whose key still exists
// are the commit paths' own fresh copies and are left alone.
function purgeStaleMirrors() {
    try {
        const st = store();
        const messages = chat();
        for (let i = 0; i < (messages?.length ?? 0); i++) {
            const message = messages[i];
            if (message.extra?.[MODULE] && !st.snapshots[snapshotKey(i, message.swipe_id ?? 0)]) {
                delete message.extra[MODULE];
            }
            if (Array.isArray(message.swipe_info)) {
                message.swipe_info.forEach((info, j) => {
                    if (info?.extra?.[MODULE] && !st.snapshots[snapshotKey(i, j)]) {
                        delete info.extra[MODULE];
                    }
                });
            }
        }
    } catch { /* mirror hygiene is best-effort; chat_metadata is the index of record */ }
}

// ---------- invalidation ----------

function validateChainAndRepair() {
    const messages = chat();
    if (!messages?.length) { refreshInjection(); return; }
    // v1.10.0 audit (defect M6a): a DISABLED extension must not
    // mutate story data. Repairs (prune/truncate/rebuild) only run
    // while enabled; the injection slots are cleared by
    // refreshInjection either way.
    if (!settings().enabled) { refreshInjection(); return; }
    const st = store();
    // Prune snapshots of messages that no longer exist (audit B11).
    const pruned = pruneBeyondLength(st.snapshots, messages.length);
    if (Object.keys(pruned).length !== Object.keys(st.snapshots).length) {
        st.snapshots = pruned;
        persist();
    }
    // Swipe isolation (v1.5.0): snapshots keyed by swipe slots that
    // no longer exist (a deleted swipe shrinks the array) are pruned
    // — the mismatch scan only visits selected swipes, and a
    // lingering snapshot at a recycled slot id would otherwise be
    // read as a future variant's base. v1.10.0 audit (defect H6):
    // this prune used to run ONLY when the chain was otherwise
    // clean, so the recycled-slot leak survived exactly when the
    // chain was already dirty. It now runs unconditionally, first.
    const deadPruned = pruneDeadSwipes(st.snapshots, messages);
    const deadChanged = Object.keys(deadPruned).length !== Object.keys(st.snapshots).length
        || Object.entries(deadPruned).some(([k, v]) => v.stale && !st.snapshots[k]?.stale);
    if (deadChanged) {
        st.snapshots = deadPruned;
        persist();
    }
    const mismatch = firstMismatchIndex(st.snapshots, messages);
    if (mismatch === -1) {
        // The prunes above may have removed snapshots; their
        // mirrors must not outlive them (gap fix G3).
        purgeStaleMirrors();
        // v1.13.84: revalidate stale owner edits (same reason as
        // in backfillMissingSnapshots — the mismatch scan skips
        // them by design, so this is the only live path that
        // requeues them).
        for (let i = 0; i < messages.length; i++) {
            const s = st.snapshots[snapshotKey(i, messages[i].swipe_id ?? 0)];
            if (s?.editedByUser && s.stale) enqueue(i);
        }
        refreshInjection();
        return;
    }
    console.log(LOG, `chain diverges at message ${mismatch}; truncating and rebuilding forward`);
    st.snapshots = truncateFrom(st.snapshots, mismatch);
    persist();
    purgeStaleMirrors();
    refreshInjection();
    for (let i = mismatch; i < messages.length; i++) enqueue(i);
}

// ---------- events ----------

function onMessageSettled(mesId) {
    validateChainAndRepair();
    enqueue(mesId);
}

// Backfill (v1.10.0 audit, defect M6b): messages that simply have
// NO snapshot (lost to a conditional-save race, a chat imported
// from elsewhere, extraction off when they settled) were never
// queued again — the chat sat indefinitely on an older snapshot
// with no "catching up" signal. On chat open, queue every message
// whose selected swipe lacks a snapshot; the queue coalesces them.
function backfillMissingSnapshots() {
    if (!settings().enabled || !settings().autoUpdate) return;
    const messages = chat();
    const st = store();
    let queued = 0;
    for (let i = 0; i < messages.length; i++) {
        const snap = st.snapshots[snapshotKey(i, messages[i].swipe_id ?? 0)];
        if (!snap) { enqueue(i); queued++; }
        // v1.13.84: a stale owner-edited snapshot is never a chain
        // mismatch (firstMismatchIndex skips it by design), so
        // nothing ever requeued it — it stayed stale forever.
        // Revalidate it: the sticky branch refreshes its hash and
        // clears the flag without re-extracting.
        else if (snap.editedByUser && snap.stale) { enqueue(i); queued++; }
    }
    if (queued) console.log(LOG, `backfilling ${queued} message(s) with no snapshot`);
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
            // Gap fix G4 (2026-12-05): the flag alone cannot tell
            // WHOSE settings these are — core emits this event from
            // getTextGenGenerationData for the owner's main
            // generations too, with no caller identity in the
            // payload. An extraction already in flight when the
            // owner hits send used to strip the OWNER's params as
            // they were prepared mid-overlap, silently changing his
            // sampler settings for that reply. While a real
            // generation is in progress the settings being prepared
            // are treated as the owner's and never touched: the
            // overlapped extraction may go out unstripped and fail
            // against the backend, which is the safe direction — a
            // failed extraction retries on its own; an altered
            // owner generation is invisible and unrecoverable.
            if (extractionInFlight && !generationInProgress) {
                stripUnsupportedSamplers(params);
                // Temperature 0 (v1.13.93, report §5): the single
                // greedy extraction runs at temperature 0 (the
                // extractTemperature setting, default 0). A
                // self-consistency sample run sets
                // selfConsistencySampling instead, which takes
                // temperature 0.7 for diversity — the two modes
                // are different calls, not a contradiction.
                if (selfConsistencySampling) params.temperature = 0.7;
                else if (typeof settings().extractTemperature === 'number') params.temperature = settings().extractTemperature;
            }
        });
    }
    eventSource.on(event_types.MESSAGE_RECEIVED, (mesId) => onMessageSettled(mesId));
    eventSource.on(event_types.MESSAGE_SENT, (mesId) => onMessageSettled(mesId));
    eventSource.on(event_types.MESSAGE_EDITED, () => validateChainAndRepair());
    eventSource.on(event_types.MESSAGE_DELETED, () => validateChainAndRepair());
    eventSource.on(event_types.MESSAGE_SWIPE_DELETED, () => validateChainAndRepair());
    // Message decorations (v1.12.2): banners + the lock-a-detail
    // action ride the message DOM, which core rebuilds on swipes,
    // edits and chat loads without always firing an event this
    // extension hears. A debounced observer keeps them attached.
    {
        let decoTimer = null;
        const chatEl = document.getElementById('chat');
        if (chatEl) {
            new MutationObserver(() => {
                clearTimeout(decoTimer);
                decoTimer = setTimeout(() => decorateMessages(), 600);
            }).observe(chatEl, { childList: true, subtree: false });
        }
    }
    eventSource.on(event_types.CHAT_CHANGED, () => {
        chatEpoch++; // invalidate every in-flight/queued extraction (B2)
        validateChainAndRepair();
        backfillMissingSnapshots();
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
            generationStartedAt = Date.now();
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
    // Gap fix G5 (2026-12-05): the GENERATION_STARTED re-assert
    // above rests on core's event order, verified against this
    // fork's script.js — Generate() awaits the GENERATION_STARTED
    // emit at its entry (before slash commands, before any prompt
    // assembly), so the handler's refresh is the one that ships.
    // This second hook is defence in depth for that assumption:
    // it fires later in the same Generate() call, still before
    // prompt assembly, and re-runs the same cheap hash-only scan —
    // so if a future core update ever moves prompt assembly ahead
    // of the first hook, the injection is still re-asserted from
    // validated state before the prompt is built. Idempotent: when
    // nothing diverged it costs one scan and one refresh.
    if (event_types?.GENERATION_AFTER_COMMANDS) {
        eventSource.on(event_types.GENERATION_AFTER_COMMANDS, (_type, _options, dryRun) => {
            if (dryRun) return;
            validateChainAndRepair();
        });
    }
    if (event_types?.GENERATION_ENDED) {
        eventSource.on(event_types.GENERATION_ENDED, () => {
            generationInProgress = false;
            generationStartedAt = 0;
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
            generationStartedAt = 0;
            // v1.10.0 audit (defect C4): GENERATION_ENDED clears the
            // tail exclusion, this handler never did — after the
            // owner stopped a continue/regenerate/swipe, the flag
            // stayed set and every later refresh injected one message
            // BEHIND the last committed snapshot, silently dropping
            // the newest settled state until some unrelated
            // generation happened to end normally.
            if (excludeTailForGeneration) {
                excludeTailForGeneration = false;
                refreshInjection();
            }
            kickExtractionQueue();
        });
    }
    eventSource.on(event_types.MESSAGE_SWIPED, (mesId) => {
        // v1.10.0 audit (defect C3): a swipe can orphan LATER
        // messages' snapshots (their parent pointer names the swipe
        // that was just abandoned). This handler used to refresh the
        // injection directly, shipping the orphaned snapshot's facts
        // — the previous swipe's details — into the panel and the
        // next prompt. Validate/repair first: on divergence the
        // chain truncates and rebuilds, and the injection falls back
        // to the last snapshot that is genuinely on the selected
        // path. validateChainAndRepair ends by refreshing injection.
        validateChainAndRepair();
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
            // v1.13.84: the base snapshot is not always the tail —
            // when the newest snapshots are failed or still
            // catching up, an older one governs the next reply.
            // Say so instead of letting the older snapshot read
            // as the latest.
            const tailKey = messages.length ? snapshotKey(messages.length - 1, messages[messages.length - 1].swipe_id ?? 0) : null;
            status.textContent = baseKey !== tailKey
                ? 'This snapshot is used for the next reply. Newer messages exist, but their notes are not ready yet — the tracker is catching up or their extraction failed.'
                : 'This snapshot is used for the next reply.';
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
            // v1.10.0 audit (defect C8): any valid JSON used to be
            // accepted as a ledger — an array, a string, or a partial
            // object would be stored as the snapshot's state and fed
            // to the renderers, which assume the fixed schema. Only
            // a plain object is a ledger; normalizeState fills any
            // missing schema fields before it is stored.
            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                toastr.error('That is not a ledger object — nothing was saved.');
                return;
            }
            normalizeState(parsed);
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
                    if (frozen) {
                        d.state = frozen;
                        // Gap fix G3: a materialised descendant is a
                        // state write like any other — mirror it.
                        const dm = chat()[d.mesId];
                        if (dm) mirrorSnapshot(dm, d.swipeId, d);
                    }
                }
            }
            snap.state = parsed;
            snap.editedByUser = true;
            snap.stale = false;
            snap.failed = false;
            snap.error = null;
            const editedMsg = chat()[snap.mesId];
            if (editedMsg) snap.hash = hashText(editedMsg.mes ?? '');
            // Gap fix G3: the edit is a state write — the message
            // mirror must carry the owner's version, not the
            // pre-edit snapshot it was left holding.
            const editedMessage = chat()[snap.mesId];
            if (editedMessage) mirrorSnapshot(editedMessage, snap.swipeId, snap);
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
        purgeStaleMirrors();
        // An explicit rebuild keeps per-message granularity (the
        // owner asked for THIS chain rebuilt, not a batched pass).
        for (let i = snap.mesId; i < chat().length; i++) enqueue(i, { sequential: true });
        toastr.success(`Rebuilding from message ${snap.mesId}.`);
    });
    // Help icons use the same circle-info + title pattern as the
    // settings drawer (helpIconHtml) — the icon is the tooltip.
    // A one-line hint under the row states the sticky rule in
    // plain words, since the button label alone never explained it.
    const editorHelpIcon = (key) => {
        const span = document.createElement('span');
        span.innerHTML = helpIconHtml(key);
        return span;
    };
    row.append(saveBtn, editorHelpIcon('stickyEdit'), rebuildBtn, editorHelpIcon('rebuildFrom'));
    wrap.appendChild(row);
    const hint = document.createElement('div');
    hint.classList.add('cs_hint');
    hint.textContent = 'Sticky means your edited version is kept: later auto-updates build on it and never overwrite it.';
    wrap.appendChild(hint);
    // No `large`: that forces a 90%-of-screen popup and strands the
    // content at the top of a mostly empty shell. Wide only — the
    // popup sizes to the editor, and the textarea flexes to fill any
    // extra height (see style.css).
    await callGenericPopup(wrap, POPUP_TYPE.TEXT, '', { okButton: 'Close', wide: true });
}

// ---------- locked details + critic UI (v1.12.2) ----------
// All dynamic text below is written with textContent / createElement
// — owner- and model-authored strings are never parsed as HTML.

let lockedDraft = '';

// Section cards (v1.12.2 visual hierarchy): every panel section
// is its own card — accent border + icon + clear header + a
// one-line purpose — so the sections read apart at a glance.
// Types: scene / characters / objects / notes / locked / checks.
function panelSection(body, type, label, purpose, icon, opts = {}) {
    const sec = document.createElement('div');
    sec.classList.add('cs_panel_section', `cs_sec_${type}`);
    if (opts.collapsible) sec.classList.add('cs_collapsible');
    if (opts.collapsible && opts.collapsed) sec.classList.add('cs_collapsed');
    const lab = document.createElement('div');
    lab.classList.add('cs_panel_label');
    if (icon) {
        const i = document.createElement('i');
        i.classList.add('fa-solid', icon, 'cs_sec_icon');
        lab.appendChild(i);
    }
    const t = document.createElement('span');
    t.textContent = label;
    lab.appendChild(t);
    if (opts.collapsible) {
        if (opts.count) {
            const c = document.createElement('span');
            c.classList.add('cs_sec_count');
            c.textContent = `(${opts.count})`;
            lab.appendChild(c);
        }
        const chev = document.createElement('i');
        chev.classList.add('fa-solid', opts.collapsed ? 'fa-chevron-right' : 'fa-chevron-down', 'cs_sec_chevron');
        lab.appendChild(chev);
    }
    sec.appendChild(lab);
    if (purpose) {
        const p = document.createElement('div');
        p.classList.add('cs_panel_purpose');
        p.textContent = purpose;
        sec.appendChild(p);
    }
    body.appendChild(sec);
    return sec;
}

// One pinpointed quote pair (v1.12.2): what the message said vs
// what the governing source says, side by side — never a vague
// "possible inconsistency".
function quotePair(parent, saidLabel, saidText, stateLabel, stateText) {
    const wrap = document.createElement('div');
    wrap.classList.add('cs_quote_pair');
    const mk = (label, text, cls) => {
        const box = document.createElement('div');
        box.classList.add('cs_quote_box', cls);
        const l = document.createElement('div');
        l.classList.add('cs_quote_label');
        l.textContent = label;
        const q = document.createElement('div');
        q.classList.add('cs_quote_text');
        q.textContent = `"${text}"`;
        box.append(l, q);
        wrap.appendChild(box);
    };
    mk(saidLabel, saidText, 'cs_quote_said');
    mk(stateLabel, stateText, 'cs_quote_state');
    parent.appendChild(wrap);
    return wrap;
}

function panelButton(parent, text, onClick, cls = '') {
    const b = document.createElement('button');
    b.classList.add('menu_button');
    if (cls) b.classList.add(cls);
    b.textContent = text;
    b.addEventListener('click', onClick);
    parent.appendChild(b);
    return b;
}

function addLockedDetail(text, createdFrom = null) {
    const st = store();
    const clean = String(text ?? '').trim();
    if (!clean) { toastr.error('Write the detail first — one present-tense fact.'); return false; }
    const next = normalizeLockedDetails([
        ...normalizeLockedDetails(st.lockedDetails),
        { id: `ld${Date.now()}`, text: clean, ...(Number.isInteger(createdFrom) ? { createdFrom } : {}) },
    ]);
    const landed = next.some(d => d.text === clean);
    if (!landed) {
        toastr.error(`That detail was not saved — the limit is 12 details of 200 characters each, with no duplicates.`);
        return false;
    }
    st.lockedDetails = next;
    persist();
    refreshInjection();
    return true;
}

function deleteLockedDetail(id) {
    const st = store();
    st.lockedDetails = normalizeLockedDetails(st.lockedDetails).filter(d => d.id !== id);
    persist();
    refreshInjection();
}

// Flag action (on/near a message): turn a plain-words correction
// into a locked detail without opening the panel.
async function openLockDetailPopup(mesId = null) {
    const wrap = document.createElement('div');
    wrap.classList.add('cs_editor');
    const intro = document.createElement('p');
    intro.classList.add('cs_intro');
    intro.textContent = 'Lock a detail: a fact the story must never contradict. State it as a present fact — the way things ARE now ("The harbour café closes at nine in the evening"), not an instruction ("do not let anyone leave early"). It is sent with every reply after the tracked state and outranks it — tracked state naming a topic you lock out ("No more harbour bell") is kept out of the prompt entirely.';
    wrap.appendChild(intro);
    const area = document.createElement('textarea');
    area.classList.add('text_pole', 'wide100p');
    area.rows = 3;
    area.maxLength = 200;
    area.placeholder = 'One present-tense fact, up to 200 characters';
    wrap.appendChild(area);
    const row = document.createElement('div');
    row.classList.add('flex-container', 'gap10px', 'cs_actionrow');
    const saveBtn = document.createElement('button');
    saveBtn.classList.add('menu_button');
    saveBtn.textContent = 'Lock this detail';
    saveBtn.addEventListener('click', () => {
        if (addLockedDetail(area.value, mesId)) {
            toastr.success('Detail locked — it now outranks the tracked state.');
        }
    });
    row.appendChild(saveBtn);
    wrap.appendChild(row);
    await callGenericPopup(wrap, POPUP_TYPE.TEXT, '', { okButton: 'Close', wide: true });
    area.focus();
}

// Resolve a pending user flag (see resolveUserFlag in the core).
function applyUserFlagResolution(flag, resolution, { edit = false } = {}) {
    const st = store();
    const rec = resolveUserFlag(flag, resolution);
    if (!rec) return;
    st.userFlags = (Array.isArray(st.userFlags) ? st.userFlags : []).map(f => (f.id === flag.id ? rec : f));
    if (rec.retireLockedText) {
        // The owner overrode a locked detail with their message:
        // retire the detail it contradicted (containment match,
        // the same rule the critic validated against).
        const wanted = rec.retireLockedText.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
        st.lockedDetails = normalizeLockedDetails(st.lockedDetails).filter(d => {
            const have = d.text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
            return !(have === wanted || have.includes(wanted) || wanted.includes(have));
        });
    }
    persist();
    if (rec.fixState) {
        // The governing state itself was wrong/stale: any locked
        // detail it named was retired above; a ledger claim is
        // corrected in the notes editor, which opens on the
        // latest snapshot.
        toastr.success('Marked: the recorded state was wrong. Correct it in the notes editor — your edit is sticky.');
        openNotesEditor();
    } else if (rec.reextract) {
        // Drop the held pass-through so the message's own state
        // can commit now that the owner has confirmed the change.
        const key = snapshotKey(flag.mesId, flag.swipeId ?? 0);
        if (st.snapshots[key]?.userHeld) {
            delete st.snapshots[key];
            persist();
        }
        enqueue(flag.mesId, { manual: true });
        toastr.success('Confirmed as a change — the tracker will record it, and the locked detail it replaced is retired.');
    } else if (edit) {
        openNativeMessageEdit(flag.mesId, flag.governing);
    } else {
        toastr.success('Marked as a slip — the recorded state governs the next reply.');
    }
    refreshInjection();
    decorateMessages();
}

function openNativeMessageEdit(mesId, governing = '') {
    const el = document.querySelector(`#chat .mes[mesid="${mesId}"]`);
    if (!el) { toastr.error('That message is not on screen right now.'); return; }
    el.scrollIntoView({ block: 'center' });
    const editBtn = el.querySelector('.mes_edit');
    if (editBtn) {
        editBtn.click();
        if (governing) toastr.info(`Edit your message so it matches the recorded state: ${governing}`);
    } else {
        toastr.error('The message editor could not be opened for that message.');
    }
}

// One-click fix path for a blocked character message: regenerate
// that reply as a NEW swipe (the flagged swipe stays in the swipe
// list; the new swipe generates from the pre-message state, which
// is exactly the state the critic protected).
function regenerateAsNewSwipe(mesId) {
    const messages = chat();
    if (mesId !== messages.length - 1) {
        toastr.error('Only the latest reply can be regenerated as a new swipe.');
        return;
    }
    const el = document.querySelector(`#chat .mes[mesid="${mesId}"]`);
    const btn = el?.querySelector('.swipe_right');
    if (!btn) { toastr.error('The swipe control for that message was not found.'); return; }
    clearViolationsFor(mesId);
    btn.click();
    toastr.info('Regenerating as a new swipe — swipe back any time to see the flagged version.');
}

// Targeted sentence fix: only when the critic offered a rewrite
// AND the offending sentence appears verbatim exactly once — the
// fix then swaps that one sentence and lands as a new swipe.
function applySentenceFix(entry) {
    const messages = chat();
    const m = messages[entry.mesId];
    if (!m || !entry.rewrite) return;
    const text = m.mes ?? '';
    if (text.split(entry.detail).length - 1 !== 1) {
        toastr.error('The flagged sentence no longer matches the message exactly — use regenerate instead.');
        return;
    }
    const fixed = text.replace(entry.detail, entry.rewrite);
    if (!Array.isArray(m.swipes) || !m.swipes.length) m.swipes = [text];
    m.swipes = [...m.swipes, fixed];
    m.swipe_id = m.swipes.length - 1;
    m.mes = fixed;
    clearViolationsFor(entry.mesId);
    persist();
    const ctx = getContext();
    if (typeof ctx.reloadCurrentChat === 'function') ctx.reloadCurrentChat();
    else toastr.success('Sentence fix saved as a new swipe — it appears when the chat reloads.');
}

// Fix-the-state path for a character-message violation
// (v1.12.2): sometimes the MESSAGE is right and the governing
// state is wrong or stale. When the contradiction is against a
// locked detail, that exact detail is removed (the owner can
// re-lock corrected wording); against a ledger claim, the notes
// editor opens so the owner can correct the ledger itself —
// the sticky owner edit then governs.
function fixStateForViolation(v) {
    const st = store();
    if (v.against?.type === 'locked' || v.kind === 'locked') {
        const target = v.against?.text ?? v.conflictsWith;
        const before = normalizeLockedDetails(st.lockedDetails).length;
        st.lockedDetails = normalizeLockedDetails(st.lockedDetails).filter(d => d.text !== target);
        if (st.lockedDetails.length !== before) {
            clearViolationsFor(v.mesId);
            toastr.success('Locked detail removed — re-lock the corrected wording any time.');
            return;
        }
    }
    clearViolationsFor(v.mesId);
    toastr.success('Correct the recorded state in the notes editor — your edit is sticky.');
    openNotesEditor();
}

function clearViolationsFor(mesId) {
    const st = store();
    st.violations = (Array.isArray(st.violations) ? st.violations : []).filter(v => v.mesId !== mesId);
    persist();
    refreshScenePanel();
    decorateMessages();
}

// Manual audit: ONE critic call over the recent messages against
// the locked details + current ledger (the owner's own trigger —
// the per-message critic rides the extraction call instead).
async function runAudit() {
    if (generationInProgress || extractionInFlight || processing) {
        toastr.error('Wait for the current reply / note update to finish, then audit.');
        return;
    }
    const found = committedSnapshot();
    if (!found) { toastr.error('No tracked state yet — there is nothing to audit against.'); return; }
    const messages = chat();
    const recent = messages.slice(-8);
    if (!recent.length) return;
    const st = store();
    const firstIdx = messages.length - recent.length;
    const prompt = [
        'You are a story continuity critic. Given LOCKED DETAILS, the CURRENT LEDGER and the RECENT MESSAGES, list every statement in the messages that contradicts a locked detail or the ledger state (outfit items and their states, who is present, locations, conditions, held items), or that changes such a state with no evidence in the messages.',
        'Output ONLY a JSON object {"violations": [{"kind": "locked" | "state" | "unevidenced-change", "detail": a verbatim quote from the messages, "conflictsWith": the locked detail text or ledger claim it contradicts, "category": "contradiction" | "action", "rewrite": one corrected sentence (optional)}]}. Actions a character (including the user\'s) deliberately takes are category "action" and are NOT contradictions. If nothing contradicts, return {"violations": []}.',
        lockedBlockForPrompt(st.lockedDetails) ?? 'LOCKED DETAILS: none',
        `CURRENT LEDGER:\n${JSON.stringify(ledgerForPrompt(found.state))}`,
        `RECENT MESSAGES:\n${recent.map((m, i) => `(${m.name || (m.is_user ? 'User' : 'Character')}):\n${m.mes ?? ''}`).join('\n\n')}`,
    ].join('\n\n');
    toastr.info('Auditing the recent story…');
    const result = await runExtractionAttempts(() => prompt);
    if (result.status !== 'ok') { toastr.error('The audit call did not complete — nothing was changed.'); return; }
    const combined = recent.map(m => m.mes ?? '').join('\n');
    const violations = validateViolations(result.violations, {
        messageText: combined, lockedDetails: st.lockedDetails, state: found.state,
    });
    const attributed = violations.map(v => {
        const idx = recent.findIndex(m => String(m.mes ?? '').replace(/\s+/g, ' ').includes(String(v.detail).replace(/\s+/g, ' ')));
        const m = idx >= 0 ? recent[idx] : recent[recent.length - 1];
        return {
            ...v,
            mesId: idx >= 0 ? firstIdx + idx : messages.length - 1,
            speaker: m?.name || (m?.is_user ? 'User' : 'Character'),
        };
    });
    st.lastAudit = { at: Date.now(), violations: attributed };
    persist();
    refreshScenePanel();
    toastr.success(attributed.length ? `Audit found ${attributed.length} contradiction(s) — listed in the panel.` : 'Audit clean — no contradictions found.');
}

// Panel: the Locked Details section (CRUD) — rendered on every
// panel refresh; the add-input's draft survives refreshes via
// lockedDraft so a background note update cannot eat typing.
function renderLockedSection(body) {
    const st = store();
    const sec = panelSection(body, 'locked', 'Locked Details', 'Your facts — sent last with every reply, they outrank the tracker.', 'fa-lock');
    const details = normalizeLockedDetails(st.lockedDetails);
    if (!details.length) {
        const none = document.createElement('div');
        none.classList.add('cs_panel_items');
        none.textContent = 'None yet. Lock a fact the story must never contradict.';
        sec.appendChild(none);
    }
    for (const d of details) {
        const row = document.createElement('div');
        row.classList.add('cs_locked_row');
        const txt = document.createElement('span');
        txt.classList.add('cs_locked_text');
        txt.textContent = d.text;
        const del = document.createElement('button');
        del.classList.add('menu_button', 'cs_locked_del');
        del.textContent = 'Remove';
        del.addEventListener('click', () => deleteLockedDetail(d.id));
        row.append(txt, del);
        sec.appendChild(row);
    }
    const hint = document.createElement('div');
    hint.classList.add('cs_panel_hint');
    hint.textContent = 'State each as a present fact — the way things ARE now. Up to 12 details, 200 characters each; they are sent last with every reply and outrank the tracked state.';
    sec.appendChild(hint);
    const addRow = document.createElement('div');
    addRow.classList.add('cs_locked_addrow');
    const input = document.createElement('input');
    input.classList.add('text_pole', 'cs_locked_input');
    input.type = 'text';
    input.maxLength = 200;
    input.placeholder = 'New locked detail';
    input.value = lockedDraft;
    input.addEventListener('input', () => { lockedDraft = input.value; });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') addBtn.click(); });
    const addBtn = document.createElement('button');
    addBtn.classList.add('menu_button');
    addBtn.textContent = 'Lock it';
    addBtn.addEventListener('click', () => {
        if (addLockedDetail(input.value)) { lockedDraft = ''; input.value = ''; }
    });
    addRow.append(input, addBtn);
    sec.appendChild(addRow);
}

// Panel: the Checks section — pending questions about the owner's
// own messages first (they gate state), then critic violations on
// character messages with their fix paths, then the manual audit.
function renderChecksSection(body) {
    const st = store();
    const sec = panelSection(body, 'checks', 'Checks', 'Contradictions the tracker caught in new messages.', 'fa-triangle-exclamation');
    const againstLabel = (entry) => entry.against?.type === 'locked'
        ? 'But this locked detail says'
        : 'But the recorded state says';
    const pending = (Array.isArray(st.userFlags) ? st.userFlags : []).filter(f => f.status === 'pending');
    for (const flag of pending) {
        const box = document.createElement('div');
        box.classList.add('cs_check_box', 'cs_check_pending');
        const head = document.createElement('div');
        head.classList.add('cs_check_text');
        head.textContent = `Message ${flag.mesId} · ${flag.speaker || 'You'} (your message) — which side is right? Nothing from this message is recorded until you answer.`;
        box.appendChild(head);
        quotePair(box,
            `${flag.speaker || 'You'} said`,
            flag.said,
            againstLabel(flag),
            flag.against?.text ?? flag.governing);
        if (flag.establishedBy) {
            const est = document.createElement('div');
            est.classList.add('cs_check_text');
            est.textContent = `Established in message ${flag.establishedBy.mesId}: "${flag.establishedBy.quote}"`;
            box.appendChild(est);
        }
        const row = document.createElement('div');
        row.classList.add('cs_check_btns');
        panelButton(row, "It's a change", () => applyUserFlagResolution(flag, 'change'));
        panelButton(row, "It's a slip — edit my message", () => applyUserFlagResolution(flag, 'slip', { edit: true }));
        panelButton(row, "It's a slip — state governs", () => applyUserFlagResolution(flag, 'slip'));
        panelButton(row, 'The recorded state is wrong', () => applyUserFlagResolution(flag, 'state-wrong'));
        box.appendChild(row);
        sec.appendChild(box);
    }
    const viols = (Array.isArray(st.violations) ? st.violations : []).slice(-5).reverse();
    for (const v of viols) {
        const box = document.createElement('div');
        box.classList.add('cs_check_box');
        const head = document.createElement('div');
        head.classList.add('cs_check_text');
        head.textContent = `Message ${v.mesId} · ${v.speaker || 'Character'}${v.advisory ? ' — noted; the state change was recorded.' : ' — that reply was NOT recorded.'}`;
        box.appendChild(head);
        quotePair(box,
            `${v.speaker || 'The message'} said`,
            v.detail,
            againstLabel(v),
            v.against?.text ?? v.conflictsWith);
        if (v.establishedBy) {
            const est = document.createElement('div');
            est.classList.add('cs_check_text');
            est.textContent = `Established in message ${v.establishedBy.mesId}: "${v.establishedBy.quote}"`;
            box.appendChild(est);
        }
        const row = document.createElement('div');
        row.classList.add('cs_check_btns');
        if (!v.advisory && v.mesId === chat().length - 1) {
            panelButton(row, 'Regenerate as new swipe', () => regenerateAsNewSwipe(v.mesId));
        }
        if (v.rewrite) panelButton(row, 'Apply sentence fix as new swipe', () => applySentenceFix(v));
        panelButton(row, 'The recorded state is wrong', () => fixStateForViolation(v));
        panelButton(row, 'Dismiss', () => clearViolationsFor(v.mesId));
        box.appendChild(row);
        sec.appendChild(box);
    }
    const audit = st.lastAudit;
    if (audit?.violations?.length) {
        const head = document.createElement('div');
        head.classList.add('cs_check_text');
        head.textContent = `Last audit (${new Date(audit.at).toLocaleTimeString()}): ${audit.violations.length} contradiction(s):`;
        sec.appendChild(head);
        for (const v of audit.violations) {
            const box = document.createElement('div');
            box.classList.add('cs_check_box');
            const head = document.createElement('div');
            head.classList.add('cs_check_text');
            head.textContent = `Message ${v.mesId} · ${v.speaker || 'Character'}`;
            box.appendChild(head);
            quotePair(box,
                `${v.speaker || 'The message'} said`,
                v.detail,
                v.against?.type === 'locked' ? 'But this locked detail says' : 'But the recorded state says',
                v.against?.text ?? v.conflictsWith);
            sec.appendChild(box);
        }
    }
    if (!pending.length && !viols.length && !audit?.violations?.length) {
        const none = document.createElement('div');
        none.classList.add('cs_panel_items');
        none.textContent = 'No contradictions caught. The tracker checks every new message as it reads it.';
        sec.appendChild(none);
    }
    const row = document.createElement('div');
    row.classList.add('cs_check_btns');
    panelButton(row, 'Audit now', () => runAudit());
    sec.appendChild(row);
}

// Message-surface decorations: a banner inside a message carrying
// a pending question or a critic violation, and a "Lock a detail"
// action in every message's button row. Rebuilt from the store on
// each call. Two layout/re-entrancy rules, both from the v1.12.2
// screenshot review: (1) banners go inside .mes_block (the
// message's block-layout column) — appended to .mes itself they
// became flex siblings of the avatar/text and squeezed the
// message into a narrow column; (2) the function is re-entrancy
// guarded, because its own appends retrigger the chat
// MutationObserver, and two interleaved passes could each append
// a banner after both had removed.
let decoratingMessages = false;
function decorateMessages() {
    if (!settings().enabled || decoratingMessages) return;
    decoratingMessages = true;
    try {
        decorateMessagesInner();
    } finally {
        decoratingMessages = false;
    }
}
function decorateMessagesInner() {
    const st = store();
    document.querySelectorAll('#chat .mes').forEach(el => {
        const mesId = Number(el.getAttribute('mesid'));
        if (Number.isNaN(mesId)) return;
        el.querySelectorAll('.cs_msg_banner').forEach(b => b.remove());
        const banners = [];
        for (const flag of (Array.isArray(st.userFlags) ? st.userFlags : [])) {
            if (flag.mesId === mesId && flag.status === 'pending') {
                banners.push({
                    text: `Question — message ${mesId} · ${flag.speaker || 'You'} (your message): "${flag.said}" — but ${flag.against?.type === 'locked' ? 'this locked detail' : 'the recorded state'} says "${flag.against?.text ?? flag.governing}". Nothing from this message is recorded until you answer in the Consistent Story panel.`,
                    cls: 'cs_banner_pending',
                });
            }
        }
        for (const v of (Array.isArray(st.violations) ? st.violations : [])) {
            if (v.mesId === mesId && !v.advisory) {
                banners.push({
                    text: `Not recorded — message ${mesId} · ${v.speaker || 'Character'}: "${v.detail}" contradicts ${v.against?.type === 'locked' ? 'this locked detail' : 'the recorded state'}: "${v.against?.text ?? v.conflictsWith}". Fix either side from the Consistent Story panel (Checks).`,
                    cls: 'cs_banner_blocked',
                });
            }
        }
        const host = el.querySelector('.mes_block') ?? el;
        for (const b of banners) {
            const div = document.createElement('div');
            div.classList.add('cs_msg_banner', b.cls);
            div.textContent = b.text;
            host.appendChild(div);
        }
        const btns = el.querySelector('.mes_buttons');
        if (btns && !btns.querySelector('.cs_lock_btn')) {
            const btn = document.createElement('div');
            btn.classList.add('mes_button', 'cs_lock_btn', 'fa-solid', 'fa-lock');
            btn.title = 'Consistent Story: lock a detail from this message';
            btn.addEventListener('click', () => openLockDetailPopup(mesId));
            btns.appendChild(btn);
        }
    });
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
        // Locked details are the owner's, not the tracker's: their
        // CRUD works before the first snapshot exists.
        renderLockedSection(body);
        decorateMessages();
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
    const section = (type, label, purpose, icon, opts) => panelSection(body, type, label, purpose, icon, opts);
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
        const sec = section('scene', 'Scene', 'Where and when the story is right now.', 'fa-location-dot');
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
        const sec = section('characters', 'Characters', 'Who is here — what they are wearing, where they are, what they are holding.', 'fa-user-group');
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
        const sec = section('objects', 'In the Scene', 'Notable objects in the scene.', 'fa-cubes');
        const items = document.createElement('div');
        items.classList.add('cs_panel_items');
        items.textContent = sceneBits.join(', ');
        sec.appendChild(items);
    }
    if (view.notes?.length) {
        // Story Notes is collapsible and collapsed by default
        // (v1.13.94): the header (label + count + chevron) stays
        // visible, the note list hides until the owner expands it.
        // The choice persists in settings; the default is collapsed.
        const collapsed = isNotesSectionCollapsed(settings());
        const sec = section('notes', 'Story Notes', 'Small details the tracker is remembering.', 'fa-note-sticky', { collapsible: true, collapsed, count: view.notes.length });
        const notesBody = document.createElement('div');
        notesBody.classList.add('cs_panel_notes_body');
        for (let i = 0; i < view.notes.length; i++) {
            const el = document.createElement('div');
            el.classList.add('cs_panel_items', 'cs_panel_note');
            const num = document.createElement('span');
            num.classList.add('cs_note_num');
            num.textContent = String(i + 1);
            const txt = document.createElement('span');
            txt.textContent = view.notes[i];
            el.append(num, txt);
            notesBody.appendChild(el);
        }
        sec.appendChild(notesBody);
        // Disabled indicator (v1.13.96): notes are tracked but not
        // sent with replies yet (owner decision, Dec 9 2026). An
        // info icon + short label in the purpose line makes that
        // obvious even while the section is collapsed.
        const purposeEl = sec.querySelector('.cs_panel_purpose');
        if (purposeEl) {
            const badge = document.createElement('span');
            badge.classList.add('cs_notes_disabled_badge');
            badge.title = 'Story notes are tracked but not sent with replies yet — they will only be used once their quality is consistently good.';
            const info = document.createElement('i');
            info.classList.add('fa-solid', 'fa-circle-info');
            badge.appendChild(info);
            const bt = document.createElement('span');
            bt.textContent = 'Not used in replies yet';
            badge.appendChild(bt);
            purposeEl.appendChild(badge);
        }
        const lab = sec.querySelector('.cs_panel_label');
        lab.setAttribute('role', 'button');
        lab.setAttribute('tabindex', '0');
        lab.setAttribute('aria-expanded', String(!collapsed));
        lab.title = collapsed ? 'Show story notes' : 'Hide story notes';
        const toggleNotes = () => {
            const nowCollapsed = sec.classList.toggle('cs_collapsed');
            settings().notesCollapsed = nowCollapsed;
            getContext().saveSettingsDebounced();
            lab.setAttribute('aria-expanded', String(!nowCollapsed));
            lab.title = nowCollapsed ? 'Show story notes' : 'Hide story notes';
            const chev = lab.querySelector('.cs_sec_chevron');
            if (chev) {
                chev.classList.toggle('fa-chevron-right', nowCollapsed);
                chev.classList.toggle('fa-chevron-down', !nowCollapsed);
            }
        };
        lab.addEventListener('click', toggleNotes);
        lab.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleNotes(); }
        });
    }
    if (!view.characters.length && !sceneBits.length && !view.location && !view.notes?.length) {
        line('Nothing recorded for the current scene yet.');
    }
    renderLockedSection(body);
    renderChecksSection(body);
    decorateMessages();
}

// ---------- native right drawer (v1.8.0, restored v1.10.0) ----------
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

// Wand label (v1.12.2, the owner's direction, superseding the
// Show/Hide wording): the label is STATIC — always "Consistent
// Story" — and the open state rides an eye indicator beside it
// (eye = open, eye-slash = closed) plus an open highlight class
// on the entry. The settings button is static too.
function syncPanelToggleLabels() {
    const open = !!settings().scenePanelOpen;
    const item = document.getElementById('cs_wand_scene');
    if (item) {
        item.classList.toggle('cs_wand_open', open);
        const label = item.querySelector('.cs_wand_label');
        if (label) label.textContent = 'Consistent Story';
        const ind = item.querySelector('.cs_wand_indicator');
        if (ind) {
            ind.classList.toggle('fa-eye', open);
            ind.classList.toggle('fa-eye-slash', !open);
            ind.title = open ? 'Panel is open' : 'Panel is closed';
        }
    }
    const btn = document.getElementById('cs_open_panel');
    if (btn) btn.textContent = 'Consistent Story panel';
}

function buildScenePanel(attempt = 0) {
    // v1.10.0: the drawer keeps its .drawer-toggle element — core's
    // doNavbarIconClick operates on it — but the toggle carries
    // .cs_drawer_toggle_hidden (display:none), so NO icon appears in
    // the top bar. That was the one legitimate complaint behind the
    // v1.9.0 move; the fix is hiding the toggle, not relocating the
    // panel. The wand entry and the settings button call
    // setScenePanelOpen(), which drives the hidden toggle through
    // core's own handler, so exclusivity/geometry stay core's.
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
        <div class="drawer-toggle drawer-header cs_drawer_toggle_hidden">
            <div id="csDrawerIcon" class="drawer-icon fa-solid fa-clapperboard fa-fw closedIcon" title="Consistent Story"></div>
        </div>
        <div id="cs_scene_panel" class="drawer-content fillRight closedDrawer cs_scene_panel">
            <div class="cs_panel_head">
                <b>Consistent Story</b>
                <span class="cs_panel_btns">
                    <button class="menu_button cs_panel_edit">Edit notes</button>
                    <span class="cs_pin_div" title="Locked = Consistent Story panel will stay open">
                        <input type="checkbox" class="cs_panel_pin" ${settings().scenePanelPinned ? 'checked' : ''}>
                        <label class="cs_pin_label">
                            <span class="unchecked fa-solid fa-unlock right_menu_button"></span>
                            <span class="checked fa-solid fa-lock right_menu_button"></span>
                        </label>
                    </span>
                    <span class="fa-fw fa-solid fa-circle-xmark floating_panel_close cs_panel_close" title="Close Consistent Story panel"></span>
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
    label.textContent = 'Consistent Story';
    const indicator = document.createElement('span');
    indicator.classList.add('fa-solid', 'fa-eye-slash', 'cs_wand_indicator');
    item.append(icon, label, indicator);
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
                        <button id="cs_open_panel" class="menu_button">Consistent Story panel</button>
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
                        <label><span>Extraction temperature</span>${helpIconHtml('extractTemperature')}<input id="cs_extract_temp" class="text_pole widthUnset" type="number" min="0" max="2" step="0.1" value="${s.extractTemperature}"></label>
                        <label><span>Self-consistency (3 samples, majority vote)</span>${helpIconHtml('selfConsistency')}<input id="cs_self_consistency" type="checkbox" ${s.selfConsistency ? 'checked' : ''}></label>
                    </div>
                    <div class="cs_section"><span>Locked details &amp; checks</span>${helpIconHtml('lockedDetails')}</div>
                    <div class="cs_hintline">Locked details and contradiction checks live in the Consistent Story panel (right side) — add, remove and audit them there, or use the lock icon on any message.${helpIconHtml('critic')}${helpIconHtml('auditNow')}</div>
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
    wireNum('#cs_extract_temp', 'extractTemperature', { reinject: false });
    block.querySelector('#cs_self_consistency').addEventListener('change', (e) => {
        settings().selfConsistency = !!e.target.checked;
        save();
    });
    block.querySelector('#cs_enabled').addEventListener('change', (e) => { settings().enabled = e.target.checked; save(); refreshInjection(); syncWandMenuItem(); });
    block.querySelector('#cs_auto').addEventListener('change', (e) => { settings().autoUpdate = e.target.checked; save(); });
    block.querySelector('#cs_scene_enabled').addEventListener('change', (e) => { settings().sceneEnabled = e.target.checked; save(); refreshInjection(); syncWandMenuItem(); });
    block.querySelector('#cs_open_panel').addEventListener('click', () => setScenePanelOpen(!settings().scenePanelOpen));
    buildScenePanel();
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
    backfillMissingSnapshots();
    console.log(LOG, 'active: per-swipe continuity ledger, one-behind injection, scene state + native right drawer scene panel (hidden toggle), structured outfits, locked details + critic');
}
