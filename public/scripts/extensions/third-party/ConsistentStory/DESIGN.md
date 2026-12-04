# Consistent Story — design notes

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
  `{ parent, hash, delta, state }`, full state stored (rollback is
  O(1), no chain replay). Storage: index of record in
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
  (default 1200 ms) so rapid-fire messages batch; one call per settled
  message, sequential queue, short response cap. Pause = uncheck
  Auto-update in settings; "Update notes now" extracts on demand.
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

## UI placement (owner's panel standard)

- Settings: the standard extension settings block in the extensions
  drawer (left panel, AI Response Configuration) — where every
  extension's settings live.
- Notes viewer/editor: a large center Popup — the same chrome as
  Manage Extensions. No new panels or drawers invented.

## Testing

- `test-story-core.mjs`: node tests for the pure core (delta apply,
  evidence rejection, single-holder invariant, render tiers, hash
  mismatch scan, swipe re-parenting, truncation with sticky edits,
  picker ordering/base selection/prev-next stepping/labels, sampler
  strip, extraction-response parsing, stale-skip and tail-exclusion
  in base selection, line-wise truncation, whitespace-tolerant
  evidence, per-op required fields, message-indexed IDs, orphan
  pruning, help-text coverage and help-icon markup). 24 passing
  at v1.3.0; the v1.3.0 tests fail against the v1.2.0 core (the
  help exports do not exist there).
- Live checks: server discovery of the extension, restart survival,
  and the state-machine paths exercised against the real event wiring
  are recorded in the registry row's notes.
