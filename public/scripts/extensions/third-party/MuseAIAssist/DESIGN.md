# Muse AI Assist — design notes (v1.1.1)

## Goal

Let a Muse AI (and the user) review a roleplay story and mark lines
that are contradictory or need editing, with the marks visible in the
chat itself. Non-goals: auto-fixing, auto-detecting contradictions
with a model call, prompt injection. The extension is a review overlay,
not an editor — except for Apply fix, which is a deliberate,
user-clicked, single-substring edit with Undo (see below).

## Architecture

Two JS files, following the Consistent Story split:

- `maa-core.js` — pure logic, zero SillyTavern imports, importable by
  Node tests as-is: annotation schema + validation, exact-quote search,
  `splitByQuote` segmentation, HTML escaping, import/export parsing,
  filtering/sorting, thread grouping + digest, Apply-fix check/apply,
  resolution store helpers + decision log, and the per-chat store
  helpers. Anything that can be unit-tested lives here.
- `index.js` — SillyTavern integration: extension settings, settings
  drawer block, native right-side drawer panel (Annotations / Threads /
  Decision Log views), highlight engine + conflict badges, interactive
  tooltip, click-to-jump, Apply fix / Undo via ST's own edit path,
  resolve dialog, event bindings, and the `window.MuseAIAssist` API.
  Imports `getContext` from `extensions.js`, `eventSource` /
  `event_types` / `doNavbarIconClick` / `saveSettings` /
  `updateMessageBlock` / `syncSwipeToMes` / `refreshSwipeButtons` /
  `addOneMessage` from `script.js`, and the core with a `?v=1.1.1`
  cache-buster, mirroring Consistent Story's `story-core.js` import.

## Storage

Annotations live in extension settings:
`extensionSettings.muse_ai_assist.annotationsByChat[chatId]`, an array
of annotation objects per chat. `chatId` comes from
`getContext().chatId` (fallback: `getCurrentChatId()`, then `'default'`).
Saved with `getContext().saveSettingsDebounced()` on every mutation, so
annotations survive reload and live with the rest of the user's
settings. Nothing is written to chat files, `chat_metadata`, or message
`extra` — the chat file is never touched, so annotations can never
corrupt a chat, and removing them leaves zero trace. (The one exception
is Apply fix, which edits message text through ST's own edit path —
see "Apply fix" below. The undo snapshot lives on the annotation
itself, so it persists across reload exactly like the annotation.)

v1.1.0 fields (all optional, defaulted on validation — v1.0
annotations import and validate fine): `threadId`, `threadTitle`,
`conflictsWith` (normalized to a list of `{ messageIndex, quote }`),
`resolutionType` / `resolutionReason` / `resolvedAt` (set on resolve,
cleared on reopen), `appliedFix` (set by Apply fix). `createdBy`
defaults to `"Muse AI Assist"` and is never a personal name; no author
name is displayed anywhere in the UI or export.

Trade-off (deliberate): annotations do not travel with an exported
`.jsonl` chat. The JSON export/import in the panel is the portable form.
Export format version is 2 in v1.1.0; version-1 exports still import.

## Rendering (highlight engine)

1. On `CHAT_CHANGED`, `MESSAGE_RECEIVED`, `MESSAGE_SENT`,
   `MESSAGE_EDITED`, `MESSAGE_DELETED`, `MESSAGE_SWIPED`:
   schedule a highlight pass (150 ms debounce; an extra 800 ms pass
   after chat change because rendering can lag the event).
2. For each `.mes[mesid]` in `#chat`, take its `.mes_text`, unwrap any
   existing `.maa-highlight` spans and `normalize()` the text nodes.
3. Snapshot the message's rendered text (concatenated text nodes) once.
   For each **open** annotation on that (message, current swipe), find
   the quote with exact `indexOf`. Unmatched quotes are skipped here
   and surfaced as UNMATCHED in the panel.
4. Wrap in reverse document order so already-wrapped ranges (which sit
   after the current range) cannot shift its offsets. Overlapping ranges
   are skipped — the earliest range in the message wins the overlap.
5. Wrapping splits text nodes at the range boundaries and wraps only
   the in-range nodes in `<span class="maa-highlight"
   data-maa-id="…">`. No `innerHTML` with user data anywhere; the span
   is built with `createElement` and the text stays as text nodes.
6. After wrapping, an annotation with a `conflictsWith` gets an amber
   badge span after its last highlight span ("conflicts with Msg N" /
   "+M more" / "(gone)" when the target is deleted). Badges are DOM
   overlays, not message text: the text walkers skip badge subtrees so
   badge text can never shift match offsets, and `clearHighlights`
   removes badges before every re-wrap.

Matching is against the **rendered** text, not the raw message: ST
renders markdown into `.mes_text`, so emphasis markers etc. are gone.
A quote must be copied from the message as displayed. This is
documented in the README and the panel form label.

## Tooltip

A single `#maa-tooltip` div on `document.body`, filled with
`textContent` only. Delegated `mouseover` / `mousemove` / `mouseout`
on `#chat`: hovering a `.maa-highlight` shows the annotation's
issue type / severity / status, what's wrong, and the suggested
rewrite. Positioned fixed at the cursor + 14 px, clamped to the
viewport (flips left/up near edges), capped at `50vh` with its own
scroll. Click on a highlight opens the panel and scrolls the row into
view with a brief flash outline.

v1.1.0: the tooltip is interactive (`pointer-events: auto`) because it
now carries buttons: the conflict timeline (Msg buttons jump to each
step) and Apply fix (inline confirm inside the tooltip). Hide logic
uses a 350 ms delay on leaving the highlight, cancelled when the mouse
enters the tooltip, so the user can move from the red line onto the
tooltip's buttons without it vanishing. No author name is ever shown.

## Panel

Native right-side drawer, the Consistent Story pattern: a `.drawer` in
`#top-settings-holder` with a hidden `.drawer-toggle` (no extra top-bar
icon), `.drawer-content.fillRight`, toggled through core's own
`doNavbarIconClick` so drawer exclusivity/geometry stay core's. The
settings drawer block (`#extensions_settings2`) holds the Enabled
checkbox, the panel button, the version/count line, and the pointer to
`README.md`. The panel body is built once (static HTML for chrome
only); the annotation list is rebuilt with `createElement` /
`textContent` on every render, so annotation text never passes through
`innerHTML`. The message picker is rebuilt from the live chat on each
render. Filters are issue type + status + thread; the list is sorted by
message, swipe, creation time.

Three views (toggle buttons at the top):
- **Annotations** — the flat list. Every row is click-to-jump: the
  whole row (cursor pointer, hover state) scrolls the chat to its
  message and flashes it amber; buttons/links/form controls inside the
  row stop propagation so Resolve/Delete/Apply fix never trigger a
  jump. A row shows its conflict links (Msg buttons), thread link,
  match state (UNMATCHED / ON SWIPE N / MESSAGE DELETED), Apply-fix
  controls, and Resolve… / Reopen / Delete.
- **Threads** — one card per thread: title + open/total counts, the
  Then-vs-Now timeline (steps sorted by message, each with a Msg jump
  button and a truncated quote), then the thread's annotation rows.
- **Decision Log** — resolved annotations in chronological order by
  `resolvedAt`, with quote, resolution type + reason + timestamp, and
  Reopen on each entry; filterable by resolution type. The log is
  derived from the annotations (no second store), so it persists
  exactly as they do.
A **digest** sits above the list in every view: one line per thread
("N open · X contradictions, Y sequence issues", or "all resolved"),
clickable to open that thread card.

Resolve is a dialog, not a bare button: Resolve… opens an inline form
with two dropdowns (v1.1.1 — supersedes the v1.1.0 four-radio form).
**Research:** the pattern review tools converge on is a hybrid —
a mandatory structured reason (a fixed set of reason codes, fast to
pick by recognition rather than recall, consistent wording, groupable
in the log) with an "Other / write my own" escape hatch for the nuance
a list cannot anticipate (structured reasons are faster and more
consistent than free text — under 5 s vs 30–90 s to capture, and free
text needs a whole classification layer before it can be grouped —
while free text alone is the only way to capture reasoning a taxonomy
missed). That is why the form is one "Resolve as" dropdown (Fixed /
Not an issue / Custom resolution / Dismissed, short labels, no hints)
plus one "Reason" dropdown of common preset reasons, relevant ones
first for the chosen type, ending in "Write my own reason…", which
reveals the free-text field. A preset choice counts as the reason; the
custom choice requires typed text. Confirm refuses an empty reason —
a silent resolve is not possible. The Dec 9 complaint that drove this:
the v1.1.0 form repeated "e.g. established by the character card" in
the option label, the placeholder, and the required hint — three
repeats of one phrase. In v1.1.1 that phrase appears exactly once, as
one option in the Reason dropdown. `reasonCode` (preset code or
`'custom'`) is stored on the annotation; a preset code is the single
source of truth for the stored reason text, so it can never drift
from the list. Codes are append-only — never rename one. Reopen
clears the resolution (type/reason/code/timestamp) and the log entry
goes away with it.

## Apply fix

The only feature that writes message text, and only on the user's
click. Flow (`apiApplyFix`): `checkApplyFix` on the stored raw text
(`chat[mesId].mes`) — refuses when the message is gone, there is no
rewrite, the quote is absent (or matches only the displayed text, e.g.
a `display_text` override), or the quote occurs more than once. Then
`applyFixToText` re-checks the single-occurrence rule and builds the
new text. The undo snapshot (`previousText` + `fixedText`) is recorded
on the annotation BEFORE the edit, so a failure after the edit can
never leave a fix without its undo. The edit itself mirrors ST's own
`updateMessage` exactly: `mes.mes = newText`, and when the message has
swipes, `mes.swipes[mes.swipe_id] = newText`; `chat_metadata.tainted =
true`; re-render with `updateMessageBlock`; emit `MESSAGE_EDITED` (+
`MESSAGE_UPDATED`); `saveChat` (conditional). The annotation is
resolved as Fixed with an auto reason ("Applied suggested rewrite:
replaced … with …"). Undo (`apiUndoFix`) refuses unless the current
stored text still equals the recorded `fixedText` — if the message was
changed after the fix, Undo says so instead of restoring the wrong
thing — then restores `previousText` through the same edit path and
reopens the annotation.

## Click-to-jump

`jumpToMessage(messageIndex, annotationId)`: missing message → toast
"Message N is no longer in this chat" and `false` (never silent).
When the annotation is on another swipe, switch first with ST's own
`syncSwipeToMes` (exported from `script.js`), re-render with
`updateMessageBlock`, refresh swipe buttons, mark the chat tainted and
save — then `scrollIntoView({ behavior: 'smooth', block: 'center' })`
and add `.maa-jump-flash` (amber outline + tint) to the message element
and to that annotation's highlight spans for ~2.6 s. Note the swipe
buttons only exist on `.last_mes`, which is why the jump uses the
programmatic sync instead of clicking swipe buttons.

## API

`window.MuseAIAssist` (built in `buildApi` at init): `version`,
`addAnnotation`, `listAnnotations`, `getAnnotation`,
`updateAnnotation` (patches review fields — never `status`),
`removeAnnotation`, `resolveAnnotation(id, { resolutionType, reason })`
(reason required), `reopenAnnotation`, `applyFix`, `undoFix`,
`checkApplyFix`, `listThreads`, `threadDigest`, `decisionLog`,
`jumpToMessage`, `currentChatId`, `getMessageText`,
`exportAnnotations`, `importAnnotations`, `openPanel`,
`refreshHighlights`, plus `annotationKey` / `escapeHtml` helpers.
Test-only: `addTestMessage(text)` / `removeTestMessage(index)` — a
synthetic system message for Apply-fix testing; `removeTestMessage`
refuses any message that is not a test message.
Every mutating call validates via the core, persists, and re-renders
highlights + panel. Return values are `{ ok, … }` objects (or the
annotation / boolean for the simple getters) so a console/CDP caller
can check success without reading the UI.

Breaking change from v1.0: `resolveAnnotation(id)` with no options no
longer silently resolves — it now requires `{ resolutionType, reason }`.

## Edge cases

- **Quote not found verbatim** → no highlight; panel row shows
  UNMATCHED. Cause is usually an edited message or a different swipe.
  Never fuzzy-matched by design: a near-miss highlighting the wrong
  words is worse than no highlight.
- **Overlapping quotes on one message** → earliest range wins the
  overlap; both rows still list in the panel. A quote fully inside an
  already-highlighted range therefore shows as matched in the panel
  but unhighlighted — a known, documented limitation (the panel is the
  source of truth, not the highlight count).
- **Immediate save (found Dec 9, CDP run 6):** annotation mutations
  used the 1 s debounced settings save, and an annotation added ~2.5 s
  before a reload never reached disk — the debounced write lost the
  race with the navigation. Fix: mutations call the imported
  `saveSettings()` directly (immediate POST of the live settings
  object), with the debounced save only as a fallback if the direct
  call throws. The debounced path is fine for slider drags; user data
  must not depend on page lifetime.
- **Cold load race (found Dec 9, CDP run 5):** the chat can finish
  loading before the extension's `init` binds events, so `CHAT_CHANGED`
  never fires for it and a single init-time highlight pass can race the
  message render — annotations persisted fine but zero highlights showed
  after reload. Fix: `init` runs passes at 150 ms, 800 ms and 2000 ms,
  and a `childList`-only `MutationObserver` on `#chat` re-applies
  highlights whenever message nodes are added/removed. Subtree
  observation is deliberately off, so the span-wrapping inside
  `.mes_text` never re-triggers the observer.
- **Quote spanning rendered markup** (e.g. half of an emphasized
  phrase): text-node walking handles multi-node ranges, but the quote
  must match the rendered text exactly — markup boundaries inside the
  quote are invisible to the matcher because it works on concatenated
  text nodes. One annotation can therefore produce several
  `.maa-highlight` spans (one per text node in the range) — the
  highlight is one logical range, and the panel row count, not the
  span count, is the number of annotated lines.
- **Resolved annotations** don't highlight; they stay listed as
  resolved with their decision (type + reason + timestamp) visible.
  Reopening clears the decision and re-highlights. The blue-eyes case
  (Dec 2026): a trait established by the character card is resolved as
  `not-an-issue` with that reason — never deleted, so the decision
  stays visible in the Decision Log.
- **Disabled** (settings checkbox) removes all highlights but keeps
  the annotations; re-enabling re-applies them. Badges are removed
  with the highlights.
- **No chat open** → panel shows "No chat open." and the form's message
  picker is empty; `addAnnotation` still validates `messageIndex`
  (≥ 0) but the quote will be unmatched until a chat is open.
- **Message deleted** → rows say MESSAGE DELETED, badges for it say
  "(gone)", jump toasts instead of silently doing nothing, Apply fix
  refuses with 'message-no-longer-exists'.
- **Annotation on a non-current swipe** → row says ON SWIPE N; the
  highlight follows the active swipe (keyed by message + swipe), and
  click-to-jump switches the swipe first via `syncSwipeToMes`.
- **Duplicate quotes in one message** → highlight uses the first
  occurrence; Apply fix refuses as ambiguous ('quote-appears-multiple-times').
- **Quote matches displayed text but not stored text** (e.g. a
  `display_text` override) → Apply fix refuses with
  'quote-matches-display-only'; the highlight still works off the
  displayed text.
- **Undo after reload** → the undo snapshot is on the annotation in
  settings, so Undo works after a reload; it refuses if the message
  was changed since the fix ('message-changed-since-fix').
- **Reopening after a fix** → the quote no longer matches (the message
  now has the rewrite), so the row shows UNMATCHED until the quote is
  updated; the Undo button stays available.
- **HTML in quotes/issues** → inert: rendering uses text nodes /
  `textContent` throughout; `escapeHtml` exists for the rare static
  template need. The test suite asserts a `<script>` quote splits as
  plain text and escapes cleanly.
- **Duplicate ids on import** → skipped with an error entry; the rest
  of the import proceeds.
- **Chat switching** → highlights and panel re-render for the new
  chat's annotations; other chats' annotations are untouched.
- **Digest counts on resolve** → the digest counts OPEN annotations
  only and re-renders on every mutation; a fully resolved thread stays
  listed as "all resolved" instead of vanishing.

## Tests

`test-muse-ai-assist.mjs` (Node built-in `node:test`, no deps) covers
the core: schema validation incl. all enums, exact matching (found /
case-sensitive miss / whitespace miss / empty), highlight segmentation
(start / middle / end), unmatched handling, HTML escaping, import/export
round-trip, partial import with bad entries, malformed JSON, per-chat
and per-message+swipe store isolation, duplicate-id refusal, status
transitions, filtering and sorting, and the createdBy default
("Muse AI Assist"). `test-v110-features.mjs` covers v1.1.0:
conflictsWith normalization (single/list/duplicates/bad entries),
thread grouping + timeline steps + digest counts, thread filtering,
Apply-fix check/apply (single occurrence, missing, ambiguous, empty
rewrite, display-only mismatch), applied-fix record round-trip,
match states, resolution validation (type + reason required, all four
types), decision-log ordering, resolution import validation, export
round-trip with the new fields, and long / multi-paragraph / markup
quotes. `test-v111-features.mjs` covers v1.1.1: preset-reason ordering
(relevant first), preset-code resolve storing the preset label,
mismatched passed reason ignored, custom-code requiring typed text,
unknown code refused, legacy resolve without a code, reasonCode
validation + import, reopen clearing the code. Run with `node --test
test-muse-ai-assist.mjs test-v110-features.mjs
test-v111-features.mjs` (38 + 9 tests). Browser behaviour
(highlight DOM wrapping, tooltip, panel, threads, Apply fix, decision
log, persistence across reload) is validated live on the 4090 with
headless Edge + CDP, not by these tests.

## UI fixes (v1.0.0, Dec 9 — harsh review round)

Two layout bugs found by the owner in a screenshot of the live settings
drawer, plus the standing harsh-review pass:

- **Squished panel button:** "Muse AI Assist panel" rendered as a
  narrow vertical strip (one word per line). Root cause: an inherited
  drawer/flex rule squeezed the button. Fix: the settings button wrapper
  is a plain block and `#maa_open_panel` is explicitly full-width
  (`display: block; width: 100%; box-sizing: border-box; white-space:
  normal; text-align: center; padding: 8px 10px; min-height: 34px`).
  Verified by computed style + bounding rect + screenshot in the CDP
  run, at normal and narrow viewport widths.
- **Code block breaking mid-word:** the inline API example split
  identifiers (`{messageInde` / `x, …`). Fix: the API line is now a
  block `<code class="maa_code">` with `overflow-x: auto;
  white-space: pre; word-break: keep-all; overflow-wrap: normal`, so
  it scrolls instead of splitting a word; the same guard applies to
  every `code`/`pre` in Muse AI Assist UI.
- **Harsh-review robustness fixes in the same pass:** panel is a flex
  column with a flexing scroll body (no content pushed under the drawer
  edge); filters stack label-above-select with full-width selects;
  every form/IO control is `width: 100%; box-sizing: border-box`; the
  Add-annotation button is full-width; row buttons wrap; the tooltip
  is capped at `50vh` with its own scroll so long suggestions can't
  run off-screen.

