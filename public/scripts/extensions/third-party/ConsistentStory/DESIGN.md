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

## UI placement (owner's panel standard)

- Settings: the standard extension settings block in the extensions
  drawer (left panel, AI Response Configuration) — where every
  extension's settings live.
- Notes viewer/editor: a large center Popup — the same chrome as
  Manage Extensions. No new panels or drawers invented.

## Testing

- `test-story-core.mjs`: node tests for the pure core (delta apply,
  evidence rejection, single-holder invariant, render tiers, hash
  mismatch scan, swipe re-parenting, truncation with sticky edits).
- Live checks: server discovery of the extension, restart survival,
  and the state-machine paths exercised against the real event wiring
  are recorded in the registry row's notes.
