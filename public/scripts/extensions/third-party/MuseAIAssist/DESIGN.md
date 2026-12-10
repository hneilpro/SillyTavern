# Muse AI Assist — design notes (v1.0.0)

## Goal

Let a Muse AI (and the user) review a roleplay story and mark lines
that are contradictory or need editing, with the marks visible in the
chat itself. Non-goals: editing message text, auto-fixing, auto-detecting
contradictions with a model call, prompt injection. The extension is a
review overlay, not an editor.

## Architecture

Two JS files, following the Consistent Story split:

- `maa-core.js` — pure logic, zero SillyTavern imports, importable by
  Node tests as-is: annotation schema + validation, exact-quote search,
  `splitByQuote` segmentation, HTML escaping, import/export parsing,
  filtering/sorting, and the per-chat store helpers. Anything that can
  be unit-tested lives here.
- `index.js` — SillyTavern integration: extension settings, settings
  drawer block, native right-side drawer panel, highlight engine,
  tooltip, event bindings, and the `window.MuseAIAssist` API. Imports
  `getContext` from `extensions.js`, `eventSource` / `event_types` /
  `doNavbarIconClick` from `script.js`, and the core with a `?v=1.0.0`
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
corrupt a chat, and removing them leaves zero trace.

Trade-off (deliberate): annotations do not travel with an exported
`.jsonl` chat. The JSON export/import in the panel is the portable form.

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
viewport (flips left/up near edges), `pointer-events: none` so it never
steals the hover. Click on a highlight opens the panel and scrolls the
row into view with a brief flash outline.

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
render. Filters are issue type + status; the list is sorted by
message, swipe, creation time.

## API

`window.MuseAIAssist` (built in `buildApi` at init): `version`,
`addAnnotation`, `listAnnotations`, `getAnnotation`,
`removeAnnotation`, `resolveAnnotation`, `reopenAnnotation`,
`exportAnnotations`, `importAnnotations`, `openPanel`,
`refreshHighlights`, plus `annotationKey` / `escapeHtml` helpers.
Every mutating call validates via the core, persists, and re-renders
highlights + panel. Return values are `{ ok, … }` objects (or the
annotation / boolean for the simple getters) so a console/CDP caller
can check success without reading the UI.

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
  resolved. Reopening re-highlights.
- **Disabled** (settings checkbox) removes all highlights but keeps
  the annotations; re-enabling re-applies them.
- **No chat open** → panel shows "No chat open." and the form's message
  picker is empty; `addAnnotation` still validates `messageIndex`
  (≥ 0) but the quote will be unmatched until a chat is open.
- **HTML in quotes/issues** → inert: rendering uses text nodes /
  `textContent` throughout; `escapeHtml` exists for the rare static
  template need. The test suite asserts a `<script>` quote splits as
  plain text and escapes cleanly.
- **Duplicate ids on import** → skipped with an error entry; the rest
  of the import proceeds.
- **Chat switching** → highlights and panel re-render for the new
  chat's annotations; other chats' annotations are untouched.

## Tests

`test-muse-ai-assist.mjs` (Node built-in `node:test`, no deps) covers
the core: schema validation incl. all enums, exact matching (found /
case-sensitive miss / whitespace miss / empty), highlight segmentation
(start / middle / end), unmatched handling, HTML escaping, import/export
round-trip, partial import with bad entries, malformed JSON, per-chat
and per-message+swipe store isolation, duplicate-id refusal, status
transitions, filtering and sorting. Run with
`node --test test-muse-ai-assist.mjs` (17 tests). Browser behaviour
(highlight DOM wrapping, tooltip, panel, persistence across reload) is
validated live on the 4090 with headless Edge + CDP, not by these tests.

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

