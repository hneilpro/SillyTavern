# Consistent Story — design notes

Story notes (v1.7.0, 2026-12-04, owner's ask): the ledger gains
ONE deliberately simple extra capability — a capped list of
short free-form notes (notes[] alongside facts/threads) for
storytelling details that fit no other field. Design kept
minimal on purpose:
- Schema: notes is a plain string array on the ledger state.
  normalizeState() backfills it (and any other missing field)
  on every state load path — applyDelta, replayDelta, and the
  end of reconstructState — so pre-v1.7 snapshots without
  notes[] load as empty notes with no migration step, and
  delta-stored snapshots keep working exactly like facts.
- Writes: extraction may propose add_note with the same
  verbatim-evidence gate as every other op (the quote must
  appear in the message text). Deterministic validation:
  text capped at 240 chars (NOTE_MAX_CHARS), exact duplicates
  rejected, count capped at 20 (NOTE_MAX_COUNT) with the
  OLDEST note dropped when full. The extraction prompt asks
  for notes rarely — at most one short note per message, and
  never for anything a fact, location, or thread already
  covers, and never as a summary.
- Injection: notes render inside the EXISTING hot tier (no
  new tier, no new budget) as "Note: ..." lines after the
  open threads, subject to the same whole-line truncation.
- Surfaces: the snapshot viewer's JSON editor shows/edits
  notes[] like any other field; the scene panel gains a small
  "Story notes" section fed by panelSceneView().notes.
- Explicitly NOT added (owner's decisions, same day):
  who-knows-what / knowledge tracking (too complex, would
  risk the ledger), and per-chat settings (global settings
  are enough).

Header fix (v1.7.0, owner's screenshot): the scene panel
header now matches the native Author's Note / drawer header
format — one row, title left, actions right-aligned in that
row, and the close is upstream's own .floating_panel_close
glyph (fa-circle-xmark, 20px, 50% opacity) instead of the
custom round button that sat out of line. Story Handoff's
panel header was fixed to the same format in its v1.3.0.

Verification: core suite 55/55 — new tests cover add_note
applying with evidence, the evidence/length/duplicate gates,
the cap dropping the oldest, hot-tier + panel rendering, and
pre-notes snapshots loading as empty notes through both
direct state and delta reconstruction. Live: a real
extraction on a throwaway stock-card chat committed an
add_note whose text appeared in the scene panel's Story
notes section in the same pass; headers screenshot-compared
against the Author's Note panel. Zero app console errors.


UI audit fix (v1.6.2, 2026-12-04): the scene panel no longer floats
8px off the top bar and screen edge as a rounded card — that
floating-card form read as a modal overlay, unlike every native
SillyTavern panel. It now docks flush under the top bar and flush
against the right edge, like a native .drawer-content
(top: var(--topBarBlockSize)), with the top-bar shadow, square
attached edges, and a width capped by the gutter beside the chat
column ((100dvw - var(--sheldWidth)) / 2, the native #movingDivs
math) so it cannot cover the chat at desktop widths. The panel
head is sticky (title + Edit notes + close stay reachable while
scrolled) and wheel scrolling is contained
(overscroll-behavior). At <=1000px (SillyTavern's own breakpoint,
where the chat goes full-width and native drawers overlay too) the
floating-card form returns; at <=700px with both panels open the
scene panel raises its z-index above Story Handoff so it stays
reachable when the two overlap. CSS only; no behaviour change.


Owner spec (2026-12-03): automatically maintained story notes tracking
continuity state (items/holders, character positions, conditions,
relationships, facts, threads), updated as each message is created,
with swipe-safe versioning. Design follows the sourced research pass on
story-consistency tracking (structured trackers and per-swipe storage
are the proven pattern; recursive prose summaries are the known drift
failure mode).

## Core design

- **Structured ledger, delta updates.** The state is a fixed-schema
  JSON object (scene / characters / items / facts / threads). After
  each settled message, a side call (`generateRaw` with a JSON schema)
  proposes delta ops against the previous snapshot. Every op must
  carry a **verbatim evidence quote** from the message; deterministic
  code (`story-core.js`) validates ops (schema, evidence substring,
  invariants: one holder per item, one location per character,
  tombstoned items stay gone) and applies them. The model never writes
  the ledger directly. On parse/validation failure: one retry, then
  the snapshot is marked `failed` and the previous state stays current
  — visible in the UI, never silent.
- **Per-swipe snapshots.** One snapshot per (message index, swipe id):
  `{ parent, hash, delta, state? }`. Since v1.4.0 the full state is
  stored only at checkpoints (see "Long-story design" below); other
  snapshots store just their validated delta and reconstruct by
  replay. Storage: index of record in
  `chat_metadata.consistent_story.snapshots`, mirrored into
  `message.extra` and `swipe_info[swipeId].extra` when present.
- **One-behind injection.** Generation always sees the last COMMITTED
  snapshot — state through the previous settled message — via the
  extension's own `setExtensionPrompt` slots (hot tier at in-chat
  depth 1, cold facts at depth 4, both system role, WI scan off).
  Never the user's Author's Note slot, never front-of-prompt (prefix
  caching), never state derived from the message being generated.
- **Swipes both ways.** `MESSAGE_SWIPED` selects that swipe's
  snapshot if one exists (no model call — swipe back and forth freely);
  a never-extracted swipe falls back to the parent snapshot for
  injection and is extracted from the parent base. Continuing from a
  swipe builds on that swipe's snapshot. `continue` generations
  re-extract the same (message, swipe) from the parent base with the
  full continued text. **Overswipe trap handled**: a brand-new swipe
  slot has no `swipe_info` yet and `message.extra` still holds the
  previous swipe's snapshot — the stale mirror is cleared explicitly.
- **Invalidation (gap: edits/deletes of earlier messages).** Events
  are not trusted for arguments; after edit/delete/swipe-delete/
  chat-change a content-hash scan finds the first message whose
  selected-swipe text no longer matches its snapshot (or whose parent
  pointer broke), truncates the chain there, and re-extracts forward
  in the background. Owner-edited snapshots are sticky: kept as bases,
  flagged stale, never overwritten by the tracker.
- **Cost/latency (gap).** Extractions are queued and debounced
  (default 1200 ms). Since v1.4.0 they are also scheduled and
  coalesced (audit B16): never run during a generation, and a burst
  of settled messages costs one model call per contiguous run, not
  one per message. Pause = uncheck Auto-update in settings; "Update
  notes now" extracts on demand.
- **Drift control (gap).** Structured state + evidence-gated deltas
  are the primary defence, and the editor's "Rebuild from this
  message" runs the truncation + forward re-extraction path manually
  at any time. (v1's `rebuildEvery` counter was dead — declared and
  incremented, never read — and was deleted in v1.2.0, audit B13.)
- **Token budget (gap).** The render is tiered and capped by
  owner-set budgets (hot default 2000 chars ≈ 500 tokens: scene,
  characters, held/loose items, open threads; cold default 1200
  chars: active facts). Truncation is line-wise in priority order
  with an explicit "… (N more)" tail (v1.2.0, audit B10); current
  scene state is never dropped.
- **Manual correction (gap).** "View / edit notes" opens the snapshot
  browser/editor: pick any snapshot, see its ledger as JSON, edit and
  save — the edit is sticky (`editedByUser`) and becomes the base for
  everything built after it.
- **Events covered (gap).** User and character messages both extract
  (user turns move items and characters too); system/hidden messages
  are skipped; group chats work unchanged (speaker name is passed to
  the extractor); impersonate/continue land as settled messages and
  are handled by the same path, with `continue` re-extracting its own
  (message, swipe). Greeting/first message is message 0 and extracts
  like any other (its own swipes included); an empty chat has a
  genesis empty state and injects nothing. All state is per-chat in
  `chat_metadata`; `CHAT_CHANGED` revalidates and re-injects for the
  newly opened chat.

## v1.1.0 — UI fixes + the extraction failure chain (2026-12-03)

From the owner's rendered-UI review of v1.0.0, all diagnosed against
the live app before editing:

- **Drawer layout.** Upstream toggles `.inline-drawer-content` with
  an inline `display:block` and gives it no padding, and upstream
  `.menu_button` is `width:min-content`. v1.0.0's block therefore sat
  flush on the block edge (the status line slid under Panel Tweaks'
  gold inset bar and read as clipped), its label text was not a real
  flex item (wrap lines lost the hanging indent), and the two action
  buttons stacked into tall narrow towers. Fix: layout lives on an
  inner `.cs_body` wrapper (padding, column flex, gap), label text is
  wrapped in a `<span>` flex item, and the button row forces
  `flex:1 + width:auto + nowrap`. Verified in the rendered drawer:
  status inset 8px, buttons 179×28 single-line, 10px below the row.
- **Snapshot browsing.** The editor now opens on the current base
  snapshot (the one-behind snapshot `refreshInjection()` will inject
  next — selection logic shared with `committedSnapshot()` via
  `baseSnapshotKey()` in the core), labels it "— used for next
  reply", and adds Prev/Next buttons beside the picker that step one
  snapshot at a time (disabled at the ends). A picked FAILED snapshot
  gets a status line explaining the empty fallback ledger and that
  Rebuild retries it; the no-snapshots state says what creates one.
  The popup no longer passes `large` (90%-of-screen shell, content
  stranded at the top); it sizes to the editor and the textarea
  flexes to fill. The intro is one short line.
- **Extraction was failing on every message** in the owner's live
  setup — three stacked causes, each proven from live evidence:
  1. The local Ollama backend rejects the active preset's
     `typical_p` sampler ("typical_p is no longer supported"), and
     `generateRaw` has no per-call override. Fix: strip the rejected
     keys from this extension's OWN generation params via the
     `TEXT_COMPLETION_SETTINGS_READY` hook, gated by an in-flight
     flag so the owner's generations are never touched
     (`stripUnsupportedSamplers` in the core).
  2. With that fixed, `generateRaw`'s `jsonSchema` path returned
     `'{}'` for every call: upstream `extractJsonFromData` only
     implements chat-completion APIs, so on the text-completion
     backend the model's output is discarded. Fix: the extension no
     longer passes `jsonSchema`; the prompt carries the format and
     its own parser + validator do the work on every backend.
  3. The model's actual reply was code-fenced JSON with the op name
     under `"type"` instead of `"op"`. Fix: `parseDeltaResponse`
     tolerates fences, prose wrapping, bare arrays, and the `type`
     alias; ops still face full validation in `applyDelta` (the
     same live reply's two ops with non-verbatim "evidence" were
     correctly rejected by the evidence gate). The extraction prompt
     now also states the output object shape explicitly. FAILED
     snapshots now retry on the next pass instead of sticking
     forever (previously a same-hash failed snapshot was skipped by
     every non-force extraction).
  End-to-end proof after the fixes: a real extraction against the
  live model committed in ~12s, applying the valid ops (item holder
  changed) and rejecting the two fabricated-evidence ops.

## v1.2.0 — injection controls + audit bug pass (2026-12-03)

Implements the fix plan from the deep audit of the same day
(injection fact sheet, gap list G1–G10, bugs B1–B16):

- **Per-tier injection controls (G1/G2/G3/G8).** The drawer now
  exposes, for each tier, the built-in injector pattern copied from
  Author's Note / Summarize: a radio group (None / Before Main
  Prompt / After Main Prompt / In-chat @ Depth) with the depth
  number and role select inline on the In-chat row, plus the
  "Include in World Info Scanning" checkbox. Defaults are unchanged
  behaviour: hot IN_CHAT depth 1 SYSTEM scan off; cold IN_CHAT
  depth 4 SYSTEM scan off. `refreshInjection()` passes all six
  `setExtensionPrompt` arguments per tier from settings.
- **Size budgets (G4).** Hot/cold max-characters are settings
  (2000/1200 defaults), replacing the hard-coded render caps, and
  `renderState` truncates whole lines in priority order with an
  explicit elision tail (B10) instead of slicing mid-line.
- **Extraction (B6/G5).** Response length is a setting (default
  1200, was a hard-coded 600) and attempts a setting (default 2);
  attempts after the first use a repair prompt ("previous reply was
  not valid JSON — output only the JSON, shorten evidence quotes")
  instead of re-sending the identical prompt.
- **B2 — cross-chat race.** Queue items and extractions capture the
  chat epoch (bumped on CHAT_CHANGED) and the store object; a result
  that lands after a chat switch is discarded, never written into
  the new chat's store.
- **B3 — stale base.** `baseSnapshotKey` skips stale snapshots as
  well as failed ones; a stale owner-edited snapshot is eligible
  again only when an editor save revalidates it.
- **B4 — system messages.** A system message now gets a pass-through
  snapshot (parent's state, no delta) instead of being skipped, so
  the next real message no longer loses its parent and resets the
  ledger to empty.
- **B5 — Continue one-behind.** A GENERATION_STARTED hook
  re-asserts the injection at generation start; for `continue` and
  `regenerate` the tail's own snapshot is excluded until
  GENERATION_ENDED, so a message is never injected into its own
  continuation. Extraction lag is surfaced by the status line
  (below), not hidden.
- **G9 — status line.** The drawer status line shows what is
  actually injected (snapshot key + rendered size), the tracked /
  failed counts, and a "notes catching up…" or "last extraction
  failed" flag.
- **Small P2s landed in the same pass:** B7 (evidence matching
  normalises whitespace on both sides), B8 (per-op required-field
  validation — no more characters keyed "undefined"), B11 (orphan
  snapshots of deleted tail messages are pruned, owner-edited kept
  stale), B12 ("Update notes now" bypasses the Auto-update pause
  and says so honestly when the extension is disabled), B14
  (fact/thread IDs carry their message index).
- **Settings migration.** Missing keys take the §5 defaults on
  load; a stored `rebuildEvery` is dropped. Nothing about current
  behaviour changes for an owner who never opens the controls.
- **Deferred (named in the audit, not in this pass):** B9
  (checkpoint storage for long chats), B16 (extraction scheduling
  off MESSAGE_SENT), G6 (extraction connection-profile choice),
  G7 (per-chat setting overrides), B15 (32-bit hash).

Live verification 2026-12-03 (headless Edge over CDP against the
live server, fresh profiles, no server restart): the drawer renders
both tiers' controls at real column width (screenshot
cs-injection-controls.png, viewed); on a throwaway test character
(deleted afterwards, disk-verified gone) a real extraction
committed snapshot 0:0 (scene + character + item applied); changing
the hot tier in the drawer to Before-prompt / depth 3 / Assistant /
scan-on changed exactly what `setExtensionPrompt` received
(position 2, depth 3, role 2, scan true), and restoring the
controls restored the defaults; emitting GENERATION_STARTED with
type `continue` emptied the hot slot (165 → 0 chars) while `normal`
kept it, and GENERATION_ENDED restored it; the live settings store
showed the migrated schema with `rebuildEvery` absent; zero console
errors in every pass.

## v1.3.0 — standardized help icons (2026-12-03)

The owner's review of the v1.2.0 drawer: many controls, none of
them self-explanatory, and SillyTavern's own help icons are
inconsistent across blocks. Research first, in the fork source:

- The standard pattern (80+ uses in index.html and the built-in
  blocks, e.g. the streaming and temperature settings): a Font
  Awesome `<div class="fa-solid fa-circle-info opacity50p">` whose
  `title` attribute carries the explanation — the browser's native
  tooltip on hover. The Assets block uses the same icon inside a
  `<small title="…">`.
- The Caption block's `fa-info-circle` is the legacy FA5 name for
  the same glyph (5 uses left) — an alias, not a second pattern.
- The orange "?" beside Image Generation is neither: it is the SD
  extension's `.notes-link` anchor to its online docs, a plain text
  link with no dedicated styling in core CSS, so it renders as a
  bare orange "?". Upstream by design; it only looks broken next
  to the icon pattern. Reported, not modified (upstream code).

So v1.3.0 standardizes Consistent Story on the circle-info +
`title` pattern only. Every drawer control gets one icon beside
its label: Enabled, Auto-update, each injection tier (what the
tier is; position + depth + role on the In-chat row; World Info
scanning), the injection-size section and both caps, extraction
response length and attempts, and the status line (what
"Injecting Msg N" means). Texts live in `HELP_TEXTS` /
`helpIconHtml` in story-core.js — pure data + builder, pinned by
node tests (coverage for every control, tooltip length bounds,
the exact upstream markup). No invented tooltip chrome: native
`title` tooltips behave exactly like the rest of SillyTavern,
including their limits (hover-only, ~1s delay, no touch support).

Live verification 2026-12-03 (headless Edge over CDP against the
live server, fresh profile, no server restart — the server served
v1.3.0): 14 icons render in the expanded block at real column
width (378px), none overflowing the block, every `title`
non-empty; dispatching a hover over the Enabled icon puts that
icon at the mouse point with its full tooltip text (native
`title` bubbles are OS-drawn and do not appear in headless
screenshots — the same is true of every upstream icon using this
pattern); zero console errors. Screenshots viewed:
cs-help-icons.png (block clip), cs-help-tooltip.png (full page,
drawer in context).

## v1.4.0 — performance pass: delta storage, extraction scheduling, cold-tier compaction (2026-12-03)

Closes audit B9 and B16, plus the owner's long-story addendum of the
same evening (design target above). Baseline first, measured on a
deterministic synthetic 1000-message story (final ledger 58.9 KB,
357 facts) built with the real core, plus live timings on the
owner's install:

| metric (1000 messages) | v1.3.0 | v1.4.0 |
|---|---|---|
| chat_metadata payload | 31.24 MB | 1.58 MB |
| average snapshot | 32.0 KB | 1.6 KB |
| JSON stringify (save) | ~124–139 ms | ~5.5–7.4 ms |
| JSON parse (load) | ~155–159 ms | ~8.8–9.4 ms |
| deepest state read | stored copy | 0.42 ms reconstruction |
| cold tier at cap 1200 | 19 of 264 facts, oldest silently dropped | 16 verbatim (scene-relevant first) + fold covering the whole span |
| burst of 5 settled messages | 5 model calls, 16.6 s | 1 model call |
| extraction during a generation | committed 4.3 s into an open generation window | never starts; commits after the generation ends |

- **Delta/checkpoint storage (B9).** A snapshot stores the full
  ledger only when its chain depth (parent-pointer distance from a
  genesis snapshot) is a multiple of `CHECKPOINT_INTERVAL` (25), or
  when the owner edited it; every other snapshot stores only its
  validated delta ops, and its state is reconstructed by walking to
  the nearest state-carrying ancestor and replaying deltas forward
  (`reconstructState` / `replayDelta` in the core — replay shares
  `applyDelta`'s op-application switch, so the two paths cannot
  drift). Failed / pass-through / coalesced snapshots store no state
  either: their state IS the parent's, which is what reconstruction
  yields. A snapshot whose parent is missing restarts at depth 0 —
  always a checkpoint — so its chain can never dangle. Broken chains
  reconstruct to null and callers fall back to injecting nothing,
  never a partial state. The injection path stays O(state):
  base selection is a key scan, reconstruction is bounded by the
  interval (≤ 24 replays, 0.42 ms at the 1000-message scale), and
  renders read only the current snapshot's state (small per-store
  cache, dropped on every persist).
- **Migration.** v1 stores migrate in place on first load
  (`migrateSnapshotIndex`): depths are assigned, non-checkpoint
  states stripped, every key and field preserved, idempotent. The
  equivalence is proven three ways: unit tests on generated chains
  with swipe branches, a 1000/1000 deep-equal harness run, and the
  owner's real chat (6 snapshots, states byte-identical after
  migration; pre-migration file backed up outside the app first).
  One deliberate parity rule: an owner edit in the editor first
  MATERIALISES the edited snapshot's descendants to full
  checkpoints, freezing their pre-edit states — in the full-copy
  format an edit never retroactively changed a descendant's stored
  state, and it still does not.
- **Extraction scheduling (B16).** `GENERATION_STARTED` (non-dry-run)
  raises a gate; the queue never starts a call while it is up, and
  `GENERATION_ENDED` / `GENERATION_STOPPED` re-kick the drain after
  a beat so the reply's own settle event lands first. A call a
  generation overtakes — or one the owner's Stop aborts through
  generateRaw's own GENERATION_STOPPED hook — returns 'aborted':
  re-queued, never written as a FAILED snapshot. (generateRaw emits
  no generation events, so the extension's own calls never trip the
  gate.) The status line says so honestly: "notes queued — will
  update when the reply finishes".
- **Burst coalescing (B16).** Each drain gathers everything queued
  for the chat and plans it with `planExtractionBatches`: maximal
  contiguous runs of extractable messages become ONE batch call
  (a combined prompt; evidence validates against the union of the
  run's texts; the combined delta lands at the run's newest
  message). Intermediates are recorded as coalesced pass-through
  snapshots (labelled "· batched" in the editor) whose state is the
  batch base — the snapshot one-behind injection reads is the run's
  end, so injection semantics are unchanged. System messages, empty
  texts and owner-edited snapshots split runs and keep the classic
  per-message path, as do explicit editor rebuilds (queued
  `sequential`) and any run whose parent chain has a gap.
- **Cold-tier compaction (long-story addendum).** `renderColdTier`
  replaces plain truncation for facts. Priority: scene-relevant
  facts (terms read from the ledger itself — scene location,
  present characters, character names, live item names) verbatim
  first in story order, then the rest newest-first. Overflow facts
  are FOLDED into one line of word-boundary-clipped prefixes in
  story order — the folded span always starts at the earliest
  unfolded fact; if even clips overflow, middle clips are omitted
  behind an exact count marker (first and last always stay), and
  the clip length itself shrinks before the fold gives up. Resolved
  facts fold the same way when room remains, else stay a count.
  Compaction can only merge, clip or count — never rewrite or
  invent wording (pinned by tests that check every rendered
  fragment is a verbatim fact or a prefix of one). The extraction
  prompt still embeds the base ledger as raw JSON (the other half
  of B9's note) — deliberately unchanged: the model needs fact and
  thread IDs to resolve them, and the capped renderer does not
  carry IDs.
- **Deferred to v1.5 (spec only, not built).** Chapter checkpoints +
  semantic archival: every K messages, a model-written chapter
  summary (names, relationships, promises, secrets, open threads —
  the owner's Summarize template rules) stored as an archival tier;
  relevance-ranked retrieval of older individual facts against the
  latest messages (embedding or keyword scoring beyond the
  scene-term match) when the fold's span coverage is not enough.
  Both need model calls or embeddings whose output cannot be
  proven lossless by unit tests, so per the owner's rule they ship
  as this spec, not code, until they get their own pass. Also still
  deferred: G6 (extraction connection profile), G7 (per-chat
  overrides), B15 (32-bit hash).

Live verification 2026-12-03 (headless Edge over CDP against the
live server, fresh profile, no restart; server served v1.4.0):
zero console errors; a throwaway character (deleted afterwards,
disk-verified) — message 0 extracted singly in ~3.0 s; a burst of 5
settled messages produced the log line "batch extraction: 5
messages (1-5) in one call", snapshots 1–4 flagged coalesced, the
delta on 5, depths 0–5, state stored only on the depth-0
checkpoint; one op was evidence-rejected inside the batch (the
gate working). Generation-window test: with an artificial
generation window open, a settled user message produced NO commit
for the full 6.3 s window (v1.3.0 committed 4.3 s into the same
test); after the window closed, the commit landed ~5 s later. The
editor opened on the base snapshot ("used for next reply"),
stepped Prev to a delta-stored snapshot and back, its reconstructed
JSON parsing cleanly with the cumulative state; picker labels show
"· batched" on the coalesced snapshots. The owner's real chat
migrated on open ("migrated 6 snapshot(s) to delta storage (v2)")
and its file-level states verified byte-identical afterwards.
Screenshots viewed: cs-v140-drawer.png (drawer unchanged from
v1.3.0, status line live), cs-v140-editor.png (editor on the base
snapshot, reconstructed ledger).

## v1.5.0 — scene state: outfits, scene objects, scene panel, swipe isolation (2026-12-03)

From the owner's live complaint: mid-roleplay he asked what the
character was currently wearing and the model could not answer —
nothing tracked it. And his follow-up: a quick at-a-glance scene
view, on the right side, that follows swipes.

- **Ledger.** Two additions, evidence-gated like every op:
  `set_outfit {entity, outfit}` sets a character's current outfit
  (a new `outfit` field on the character record), and `set_scene`
  gains `objects`: the FULL current list of notable physical
  objects in the scene, replaced wholesale like `present`. The
  extraction prompt asks for them only while scene tracking is on
  (a "Scene state" settings section: Track scene state / Add the
  "Right now" line, both default on); when it is off,
  `filterSceneOps` strips scene ops from model replies before
  validation, so the toggle means what it says. Stored deltas from
  when it was on are untouched.
- **Injection.** `renderSceneLine` distils the state into ONE
  compact line ("Right now in <location>, <time> — <name> is
  wearing <outfit> (at <elsewhere>); …; in the scene: <objects>.")
  built only from ledger strings verbatim. With scene injection on
  it is unshifted as the FIRST hot-tier line — current-moment state
  is what the model most needs, and truncation drops from the end —
  word-clipped to the hot cap if it alone would exceed it. It
  counts against the owner's hot budget like everything else.
- **Scene panel.** A compact right-side overlay in the standard
  drawer chrome vars (blur tint, border, radius — the
  `.drawer-content` surface language), top-anchored below the top
  bar, stopping above the send form, 330px wide (viewport-capped).
  Placement: the fork panel standard reserves the right nav panel
  for Character Management and upstream drawers are top-anchored,
  so a fixed overlay toggled from the wand menu is the least
  invasive right-side surface; the owner explicitly asked for the
  right side for this view. It renders the SAME committed snapshot
  `refreshInjection()` injects, refreshed from that one funnel, so
  the panel can never disagree with the prompt; its meta line
  names the snapshot and flags "catching up" / "last extraction
  failed" when the tail is ahead of it. All story text is written
  with `textContent` — ledger strings are displayed, never parsed
  as HTML. Characters show outfit / elsewhere-location / held
  items; the scene line lists objects plus loose dropped items.
- **Opening rule (owner's exact words, amended 2026-12-03
  22:21–22:22 ET).** The panel NEVER opens itself — no auto-popup
  on new messages, no heuristics. It toggles only when the owner
  toggles it: primarily the wand (extensions) menu entry beside
  the message box ("Show scene panel" / "Hide scene panel" — the
  label names the action it will take, so the state is readable
  at a glance), following the built-in `#extensionsMenu` item
  pattern, and secondarily a button in the drawer block's Scene
  state section. Its open/closed state persists in the extension
  settings (`scenePanelOpen`), so it stays exactly as he left it
  across messages and reloads — a panel left open is restored
  open on load. Scene data keeps updating in the background
  whether the panel is open or closed (refreshInjection
  re-renders it), so whenever he opens it, it is already
  current. Both toggles exist ONLY while the scene feature is
  on — Consistent Story enabled AND scene tracking on:
  `syncWandMenuItem()` removes the wand entry, hides the drawer
  button, and closes the panel the moment either is turned off,
  and restores both when they come back on. (v1.5.0 as first
  shipped had the panel start closed on every load and no
  drawer button; the owner's 22:21–22:22 clarification replaced
  that with this rule, shipped as v1.5.1 the same evening and
  live-verified: toggle labels flip Show/Hide, background
  currency proven by extracting with the panel closed and
  opening it onto the committed state, persistence proven by
  reload with the panel open and again closed, gating proven
  for both toggles.)
- **Swipe isolation (owner-verified requirement).** `swipe` joins
  `continue`/`regenerate` in the GENERATION_STARTED tail
  exclusion: a replacement variant is generated from the snapshot
  BEFORE its message — identical for every swipe — never from the
  variant being replaced. Plus `pruneDeadSwipes`: snapshots keyed
  by swipe slots that no longer exist (a deleted swipe shrinks the
  swipes array) are pruned on chain validation even when the
  selected path is consistent, so a recycled slot id can never
  resurrect a thrown-away variant's facts as a new variant's base
  (owner-edited dead-slot snapshots are kept, flagged stale, per
  the stickiness rule).

Live verification 2026-12-03 (headless Edge over CDP against the
live server, fresh profiles, no restart; server served v1.5.0
including the ship-pass fixes): zero console errors throughout.
On crafted throwaway chats on the stock Assistant card (deleted
afterwards with their auto-backups, disk-verified): a real
extraction committed Msg 2 with the outfit + held item applied;
the hot slot's first content line was the scene line ("Right now
in old observatory, dusk — Mara Venn is wearing crimson velvet
dress…; in the scene: oak chart table, green-shaded lamp, star
charts."), 387 chars total against the 2000 cap. The wand menu
listed "Scene panel" between Token Counter and Copy prompt;
clicking it opened the panel showing location/time, the outfit,
the elsewhere location, the held item and the scene objects; the
left extensions drawer and the panel were open simultaneously
with no overlap (drawer right edge left of panel left edge).
Swipe proof: the captured generation request for a fresh swipe
contained the pre-tail ledger (observatory + objects) and did NOT
contain the replaced variant's outfit, its held item, or its
message text; after the new variant settled and extracted, the
panel showed swipe 1's state, and swiping back restored swipe 0's
crimson dress exactly. Recycled-slot proof: a crafted chat with a
lingering snapshot for a deleted swipe slot (state carrying a
brass sextant + oilskin outfit found nowhere else) had that
snapshot pruned on load — the snapshot editor's picker listed
exactly 0:0, 1:0, 2:0 — and a captured swipe-generation prompt
for that chat contained neither the deleted variant's facts nor
the selected variant's, only the pre-message base state. Empty state ("No scene notes yet…"), a floor-length outfit
with six scene objects (wraps cleanly, no overflow), the disable
test (wand entry removed + panel closed; re-enable restored the
entry), and half-window geometry (900×800: panel on-screen, no
overlap with the send form) all verified. Screenshots viewed:
cs-scene-panel-drawer.png, cs-scene-panel-wand.png,
cs-scene-panel-open-a.png, cs-scene-panel-both-open.png,
cs-scene-panel-panel-b.png, cs-scene-panel-back-a.png,
cs-scene-panel-empty.png, cs-scene-panel-long-clip.png,
cs-scene-panel-half.png.

Harsh critique of those screenshots, and what changed in the same
pass: (1) the empty-state panel kept an empty meta line's 6px gap
above the text — fixed with a `:empty` rule hiding the meta row,
and the meta opacity raised 0.8 → 0.9 (it read dim against the
blur tint); (2) wrapped outfit lines sat flush under the
character's name with tight leading — body line-height set to
1.35 and character-row spacing widened; re-shot after the fix,
no breakage. Noted, not code defects: the
panel intentionally covers the right edge of the chat while open
(it is a toggle overlay, and it closes from the same wand entry).
The extractor-quality issue visible in the same screenshots — an
outfit stored as a junk "not specified, but visible…" sentence
for an outfit-less reply — was fixed in the ship pass; see the
addendum below.

### v1.5.0 addendum — extraction-quality fixes + post-fix re-verification

**Bugs found & fixed (same pass).**
- Hedge outfits: for a reply that never mentions clothing, the
  extractor filled `set_outfit` with hedged prose ("not specified,
  but visible and wearing enough to be present…"), which then
  rendered as the character's outfit in the panel, the scene line
  and the hot tier. Three layers now prevent it: the scene rules
  explicitly forbid placeholder/hedge outfits (no op is correct
  when the text is silent); a core guard in `applyDelta` drops a
  `set_outfit` whose value opens with a hedge ("not specified",
  "unknown", "not mentioned", …) instead of storing prose as an
  outfit; and a leading verb in a model-supplied outfit
  ("wearing a silver ring") is normalized off at apply time, so
  renderers never double it ("wearing wearing…"). Unit-tested.
- "at by the…": the extractor recorded a position inside the
  scene ("by the oak chart table") as a character location, and
  every renderer prefixed it with "at". The scene rules now state
  a location is a place, not a position; and renderers share one
  `locationPhrase()` helper — positional phrases render bare,
  place names get "at" — across the scene line, the hot tier and
  the panel. Unit-tested.

**Gaps.**
- Extraction fidelity is bounded by the local model: grounded but
  loose readings still occur (a ring mentioned in passing became
  the recorded outfit). The ledger is owner-correctable in the
  snapshot editor; no code gate can grade prose fidelity.
- A stale owner-edited snapshot at a recycled swipe slot stays
  sticky and blocks fresh extraction of the new variant there
  (pre-existing edited-snapshot semantics) — a missing-notes
  issue, not a leak; unchanged by this version.
- Scene state inherits the standing gaps: no per-chat settings
  (G7) and no extraction profile choice (G6).

**Security.**
- No new data leaves the machine: extraction uses the owner's
  existing connection, the panel renders only the owner's own
  ledger, all story text via `textContent`.
- The diff was grepped per `ai/SECURITY-CHECKS.md` (no
  credentials, personal data, real names, local paths or IPs);
  test fixtures use invented names only.

**Post-fix live re-verification (same evening, after the fixes
above were deployed).** Fresh throwaway chats, default Assistant:
extraction committed Msg 2 (352 chars injected, 3 snapshots);
panel showed the crimson dress + held astrolabe with no "at by"
artefact; the captured swipe-generation prompt (2,398 chars)
again contained the base observatory state and none of the
replaced variant's outfit, item or text; the new variant's panel
state carried no hedge outfit, and after the normalization fix
its stored "wearing a silver ring" renders as "wearing a silver
ring" (single verb, verified on replay of the stored delta);
swiping back restored swipe 0's state exactly. Recycled-slot
chat: editor picker listed exactly 0:0 / 1:0 / 2:0 after load,
and its captured swipe prompt was free of both variants' planted
facts. Empty-state text, long-content wrapping, and half-window
geometry re-checked (900×800: panel bottom 355 vs send-form top
761 — no overlap); the panel was closed at the end of every run
so its persisted open flag ends false. Core suite: 47 passing.

## Long-story design target (owner addendum, 2026-12-03)

Stories are assumed to get LONG — hundreds to thousands of messages,
past the model's context window. Once the raw chat scrolls out of
context, the injected ledger is the model's only memory of early
events, so the design targets unbounded story length:

- Storage must grow with the number of DELTAS, not with
  messages × state size (delta/checkpoint snapshots, v1.4.0).
- Saving/loading a chat must stay fast at 1000+ messages (the
  metadata payload is the chat file's growth term).
- The injected cold tier must keep covering the story's whole span
  within its character budget — oldest facts are folded, never
  silently dropped (deterministic compaction, v1.4.0).
- The ledger is the memory of record: when chat history and ledger
  disagree because the history is no longer in context, the ledger
  is what the model sees, so its correctness outranks every
  performance goal in this document.

## UI placement (owner's panel standard)

- Settings: the standard extension settings block in the extensions
  drawer (left panel, AI Response Configuration) — where every
  extension's settings live.
- Notes viewer/editor: a large center Popup — the same chrome as
  Manage Extensions. No new panels or drawers invented.
- Scene panel (v1.5.0, owner's explicit ask, overriding the
  right-panel reservation for this view only): a compact right-side
  overlay in the standard chrome vars, toggled from the wand
  menu or the drawer block, never self-opening, its state
  persisted. See the v1.5.0 section.

## v1.6.0 — scene panel presentation pass (2026-12-04)

Owner's call after seeing the panel live on the Hana chat: "doesn't
look right" — a harsh-review pass on the rendered panel (live CDP
screenshots, before/after) found: everything read bold so nothing
stood out; no grouping between location, people and props; bare
bold names ("security guard", "you (Lock)") for characters with no
recorded details; the character line a semicolon run-on; a crammed
header with two bordered buttons; snapshot metadata ("Msg 2 ·
swipe 0") given content-level prominence; dead space with no
visual closure.

Presentation only — same data, same ledger strings verbatim, no
logic or snapshot change:

- Panel restructured into labelled sections (SCENE / CHARACTERS /
  IN THE SCENE): small muted uppercase labels, consistent spacing.
- Bold reserved for the title and character names; body text is
  normal weight (explicit `font-weight: 400`), location normal,
  time a muted sub-line.
- Each character is a block: name line, then labelled detail rows
  (Wearing / Where / Holding) with a muted fixed-width label column
  and hanging indent; a character with no details gets a muted
  "present — no details recorded" row instead of a bare bold name.
- Header: "Edit notes" smaller/quieter; close is a borderless icon
  button. Snapshot meta moved to a muted footer under a hairline,
  worded "Snapshot · msg N · swipe M".

## v1.6.1 — location transitions + completed events (2026-12-04)

Live failure (owner's Hana chat): the guard let Hana and Lock into the
venue in message 3, but extraction re-asserted the old scene
("outside… backstage door looms") and never resolved the open
"being denied access" thread or recorded the completed entry. Every
later snapshot therefore injected *outside, guard present, entry
denied* as authoritative state, and the next reply replayed the entry
— Hana hurried to the backstage door and got waved through a second
time before finally landing in the hallway. Root cause was the
extraction miss, faithfully amplified by injection (not truncation,
not the model ignoring a correct ledger).

Fix, three parts:

- Extraction rules (index.js, core rules, always on): location
  transitions are the highest-priority delta — set_scene carries the
  location where the action ENDS and the full updated present list
  (people left behind drop out); completed one-time events (entry
  granted, blocker passed) must be closed in the same delta with
  resolve_thread + an add_fact stating the completed outcome, and a
  stale ledger the message has overtaken must be repaired in that
  same delta.
- Injection (story-core renderState): resolved threads now render in
  the hot tier, directly under the scene line, as
  "Completed: … — done; do not replay it…". The injection header also
  states the ledger is where everyone is NOW and completed events
  must not be replayed.
- Regression test replays outside → guard → inside through
  applyDelta + renderState and asserts inside location, guard gone
  from present, the denied-access thread rendered Completed (never
  Open), and the completed-entry fact in the cold tier.

The owner's live chat snapshot for the final message was corrected
through the same sticky owner-edit mechanism the snapshot editor uses
(state attached, editedByUser): guard removed from present, the
denied-access thread resolved, and a completed-entry fact added. Chat
messages themselves were not touched.

Delete / edit / regenerate handling (owner's follow-up question,
verified in this pass): MESSAGE_DELETED and MESSAGE_EDITED already
ran the chain scan — a deleted tail message's snapshot is pruned
(pruneBeyondLength), a hash mismatch truncates every snapshot from
the first changed message and rebuilds forward, and stale
owner-edited snapshots are kept for the editor but never chosen as
an injection base (baseSnapshotKey skips stale/failed). One real gap
was found and fixed: GENERATION_STARTED re-asserted the injection
without re-validating, so an edit/delete whose event fired while the
extension was not listening (reload, disabled, another tab) could
have let a stale snapshot ship as authoritative. The generation-start
hook now runs validateChainAndRepair() first; on divergence the
injection falls back to the last unaffected snapshot while the
rebuild queues behind the running generation (B16 gate) — the new
reply's extraction then commits on the rebuilt base, and swipes of
it snapshot independently as before. A core-level regression test
replays the owner's exact sequence (delete the scene-changing
reply → edit the preceding user message → regenerate) and asserts
the deleted change and the old edit's facts are both gone and the
rebuilt chain is consistent. System messages remain extraction
barriers (no snapshot, no ledger reset) — checked in
planExtractionBatches.

## Testing

- `test-story-core.mjs`: node tests for the pure core (delta apply,
  evidence rejection, single-holder invariant, render tiers, hash
  mismatch scan, swipe re-parenting, truncation with sticky edits,
  picker ordering/base selection/prev-next stepping/labels, sampler
  strip, extraction-response parsing, stale-skip and tail-exclusion
  in base selection, line-wise truncation, whitespace-tolerant
  evidence, per-op required fields, message-indexed IDs, orphan
  pruning, help-text coverage and help-icon markup, replay/reconstruction
  equivalence incl. branches and checkpoint edges, migration
  losslessness, batch planning, cold-tier compaction and relevance
  ordering). 37 passing at v1.4.0; the v1.4.0 tests fail against the
  v1.3.0 core (the storage/compaction exports do not exist there).
  47 passing at v1.5.0, adding: set_outfit/set_scene-objects apply
  + validation, per-swipe scene-state isolation (two swipes, two
  outfits, switching restores each exactly), scene state identical
  through delta+checkpoint reconstruction, renderSceneLine /
  panelSceneView shaping, and pruneDeadSwipes (recycled slots
  removed, live slots kept, owner-edited kept stale).
- Live checks: server discovery of the extension, restart survival,
  and the state-machine paths exercised against the real event wiring
  are recorded in the registry row's notes.

## v1.8.0 — scene panel migrated to a native right drawer (2026-12-04)

Same owner question and same answer as Story Handoff v1.4.0: the
scene panel was a private fixed overlay that copied the native
right-gutter formula, top-bar offset and drawer chrome by hand
(including a mobile floating-card fallback and a 700px z-index
tiebreak against Story Handoff). Core's drawer system is a
reusable pattern — a .drawer in #top-settings-holder with a
.drawer-content.fillRight, toggled by core's exported
doNavbarIconClick — so v1.8.0 migrates the panel into it:

- Geometry, theme, full-height sizing and resize behaviour are
  core's (.drawer-content / .fillRight / .openDrawer in
  public/style.css), identical to #right-nav-panel. Exclusivity
  is core's: opening any other drawer closes this one and vice
  versa; overlap is impossible by construction. Stacking below
  another right-side surface does not exist in the native flow
  (full-height, identically positioned, one-at-a-time by
  design); a pin checkbox (.pinnedOpen, core's pattern) is the
  native "keep it open" answer and is persisted
  (scenePanelPinned).
- The custom overlay CSS (gutter clamp, top-bar offset, mobile
  card form, z-index tiebreak) is deleted; only the inner layout
  remains (fixed head row, self-scrolling body, meta footer).
- scenePanelOpen is synced FROM the drawer's real class state
  via a class observer; the wand entry, the settings-block
  button and the top-bar icon all drive the same native toggle.
- Feature-off behaviour unchanged in effect, stronger in form:
  with Consistent Story or scene tracking off, the wand entry
  and button hide as before AND the whole .drawer is removed
  from the top bar (a native drawer has no disabled state);
  turning the feature back on rebuilds it and restores the
  persisted open state.
