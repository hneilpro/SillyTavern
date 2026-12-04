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
  are the primary defence. A `rebuildEvery` counter (default 25
  messages) is tracked for periodic full re-reads, and the editor's
  "Rebuild from this message" runs the truncation + forward
  re-extraction path manually at any time.
- **Token budget (gap).** The render is tiered and capped (hot
  ~2000 chars ≈ 500 tokens: scene, characters, held/loose items, open
  threads; cold ~1200 chars: active facts). Cold content is truncated
  first; current scene state is never dropped.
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
  strip, extraction-response parsing). 15 passing at v1.1.0.
- Live checks: server discovery of the extension, restart survival,
  and the state-machine paths exercised against the real event wiring
  are recorded in the registry row's notes.
