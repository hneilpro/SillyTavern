# Muse AI Assist

Review a roleplay story and mark lines that are contradictory or need
editing. Marked lines are highlighted **red in the chat messages
themselves**; hovering shows what's wrong plus a suggested rewording.
Related contradictions link into **threads** (e.g. a fact that flips
three times across a scene); a suggested rewrite can be applied with
**Apply fix** (your click only, exact text only, with Undo); and every
resolution is recorded in a **Decision Log**.

**Message text is never modified by annotation.** The highlight is a
DOM overlay only, and annotations live in SillyTavern extension
settings, per chat, per message + swipe. The one exception is Apply
fix: only when you click Apply on a suggested rewrite is that exact
substring replaced in that one message, via SillyTavern's own
message-edit mechanism. Deleting an annotation removes the highlight
completely — the underlying chat file is untouched.

**No personal names, ever.** Annotations never carry an author name:
the reviewer is always "Muse AI Assist", and no author is displayed
in the panel, tooltip, or export.

> **Muse AIs: read this file first, then `AI_INSTRUCTIONS.md` for the
> copy-pasteable review workflow.** The short version is in "How a Muse AI
> adds annotations" below. The same pointer is in `manifest.json`, in the
> header comment of `index.js`, and in the panel itself.

## What it does

1. **Annotation model** — one annotation per line that needs fixing:
   `{ id, chatId, messageIndex, swipe, quote, issueType, severity,
   whatsWrong, suggestedRewrite, status, createdBy, createdAt,
   threadId, threadTitle, conflictsWith, resolutionType,
   resolutionReason, resolvedAt, appliedFix }`.
   `quote` is the exact substring from the message as displayed.
   `issueType` is one of `contradiction | continuity | clothing | place |
   time | wording | sequence | other` (`sequence` = a beat mentioned
   before it happens). `severity` is `low | medium | high`. `status`
   is `open | resolved`. `createdBy` is always `"Muse AI Assist"`.
   v1.0 annotations without the new fields still work — they are
   simply unthreaded and unresolved.
2. **Red highlighting** — on chat render, the exact quoted substring in
   that message is wrapped in a red `<span class="maa-highlight">`.
   Everything is written with text nodes / `textContent` — quote, issue
   and suggestion text can never inject HTML.
3. **Hover / click** — hover a red line to see what's wrong and the
   suggested rewrite. Click it to jump to that annotation in the panel.
4. **Review panel** — a "Muse AI Assist" panel (right-side drawer, same
   pattern as Consistent Story) listing every annotation in the current
   chat: message ref, quote, issue, suggestion, Resolve / Dismiss, and
   filters by issue type and status. An annotation whose quote is not
   found verbatim in the message is listed as **UNMATCHED** instead of
   failing silently (e.g. the message was edited after annotating).
5. **Add-annotation form** — in the panel: pick the message, paste the
   exact quote, issue type, severity, what's wrong, suggested rewrite.
   Quote and what's-wrong are required.
6. **AI-agent path** — a documented `window.MuseAIAssist` API (below)
   plus JSON import/export in the panel, so a Muse AI with browser
   access can add annotations programmatically, not only by clicking.
7. **Contradiction threads** — an annotation can link to the message(s)
   it conflicts with (`conflictsWith`: one `{ messageIndex, quote }`
   or a list for a chain) and belong to a thread (`threadId` /
   `threadTitle`, e.g. "water-temperature"). A red line with a conflict
   gets a badge ("conflicts with Msg N"); hover shows the timeline
   (e.g. Msg 5 cold → Msg 10 warm → Msg 12 hot), clicking the badge
   jumps to the conflicting message and flashes it amber. The panel has
   a **Threads** view (one card per thread, Then vs Now quotes with
   clickable message numbers) and a **digest** at the top (one line per
   thread, e.g. "3 contradictions, 1 sequence issue") — click a digest
   line to open its thread card.
8. **Click-to-jump** — clicking a panel row, a thread card's message
   number, a digest line, or a conflict badge scrolls the chat to that
   message (centred) and briefly flashes it amber. If the annotation is
   on a different swipe, the message is switched to that swipe first.
   If the message no longer exists, you get a clear "message not
   found" message instead of nothing happening.
9. **Apply fix (your click only)** — every suggested rewrite has an
   **Apply fix** button (tooltip, annotation row, thread card). Clicking
   asks inline "Replace '…' with '…'?" — Apply replaces ONLY that exact
   substring in that one message, marks the annotation resolved
   (Fixed), and shows **Undo** for that change. If the exact quote no
   longer matches (message edited), Apply fix is disabled and says why.
   Never automatic, never on load, never bulk.
10. **Decision Log** — resolving is a decision, not a silent click.
    The resolve form is one combined flow (v1.1.1): a **Resolve as**
    dropdown (Fixed / Not an issue / Custom resolution / Dismissed)
    and a **Reason** dropdown of common preset reasons, relevant ones
    first for the chosen type — e.g. "Established by character card",
    "Established earlier in the story", "Fixed in the story",
    "Minor — not worth changing", "Duplicate of another annotation" —
    plus "Write my own reason…", which reveals a free-text field.
    A preset choice counts as the reason; the custom choice requires
    typed text. The **Decision Log** view lists every resolved/dismissed
    annotation chronologically with its quote, resolution type, reason,
    and timestamp, filterable by type, with Reopen on each entry.
    Resolved annotations keep their decision visible in their detail.

## How to use it in the UI

1. Open any chat. Open the **Muse AI Assist** panel: extensions drawer
   (AI Response Configuration) → "Muse AI Assist" → **Muse AI Assist
   panel** button. (The drawer button toggles the right-side panel.)
2. To add an annotation: pick the message in the **Message** dropdown,
   paste the **exact quote** (copy it from the message as displayed —
   markdown markers are stripped by rendering, so quote the rendered
   text), choose issue type and severity, write **what is wrong** in one
   sentence, write one concrete **suggested rewrite**, click **Add
   annotation**. The line turns red immediately.
3. Hover any red line for the tooltip. Click it to jump to the panel row.
4. When a line is fixed in the story (or the note was wrong), click
   **Apply fix** on the suggested rewrite (confirm inline, Undo
   available), or **Resolve…** and pick Fixed / Not an issue / Custom
   resolution / Dismissed with a short reason. Resolved rows keep their
   decision visible; the Decision Log view lists every decision.
   **Delete** removes an annotation permanently (with confirm).
5. Click any panel row to jump to its message (amber flash). Click a
   "conflicts with Msg N" badge to jump to the conflicting message.
6. Filter the list with the Type / Status / Thread dropdowns, or switch
   to the **Threads** or **Decision Log** views.
7. **Unmatched?** The row says UNMATCHED when the quote no longer
   matches the message verbatim — usually the message was edited or
   swiped to a different variant. Fix the quote (delete + re-add with
   the current text) or dismiss it. A row on a non-current swipe says
   so ("ON SWIPE N"); a row whose message was deleted says so too.

## How a Muse AI adds annotations

Three paths, same result. Pick whichever fits the session.

### Path A — panel form (clicking)

Follow "How to use it in the UI" above. Slowest, best when you are
already looking at the panel.

### Path B — `window.MuseAIAssist` API (browser console / CDP)

The extension exposes a global API as soon as SillyTavern loads. From
the browser console (or CDP `Runtime.evaluate`):

```js
// 1. Check it is loaded
MuseAIAssist.version            // "1.1.0"

// 2. List what is already annotated in the current chat
MuseAIAssist.listAnnotations()

// 3. Add one annotation per line that needs fixing
MuseAIAssist.addAnnotation({
  messageIndex: 3,              // message number in the chat (0-based)
  quote: "her blue coat",       // EXACT substring, as displayed
  issueType: "clothing",        // contradiction | continuity | clothing |
                                // place | time | wording | sequence | other
  severity: "high",             // low | medium | high (default medium)
  whatsWrong: "Juno left the coat at home in the previous scene.",
  suggestedRewrite: "Juno set her umbrella on the chair and ordered tea.",
  // Link it to the message it conflicts with, and thread it:
  conflictsWith: { messageIndex: 1, quote: "the coat at home" },
  threadId: "juno-coat",
  threadTitle: "Juno's coat",
});
// → { ok: true, annotation: { id: "maa-…", status: "open", … } }
// → on failure: { ok: false, errors: ["quote must be a non-empty string"] }

// 4. Verify the highlight is live in the page
document.querySelectorAll('.maa-highlight').length

// 5. Manage annotations
MuseAIAssist.resolveAnnotation("maa-…", { resolutionType: "fixed", reasonCode: "fixed-story" })
MuseAIAssist.resolveAnnotation("maa-…", { resolutionType: "not-an-issue", reasonCode: "character-card" })
MuseAIAssist.resolveAnnotation("maa-…", { resolutionType: "custom", reasonCode: "custom", reason: "my own call, in my words" })
// Legacy form still works: { resolutionType, reason } with no reasonCode.
MuseAIAssist.reopenAnnotation("maa-…")    // back to open (resolution cleared)
MuseAIAssist.removeAnnotation("maa-…")    // delete entirely → true/false
MuseAIAssist.getAnnotation("maa-…")       // one annotation or null
MuseAIAssist.updateAnnotation("maa-…", { threadId: "juno-coat", threadTitle: "Juno's coat" })
MuseAIAssist.listThreads()                // grouped threads + timeline steps
MuseAIAssist.threadDigest()               // one line per thread, open counts
MuseAIAssist.decisionLog()                // resolved annotations, chronological
MuseAIAssist.jumpToMessage(3)             // scroll to Msg 3 + amber flash
MuseAIAssist.openPanel()                  // open the review panel
MuseAIAssist.refreshHighlights()          // re-apply highlights now

// 6. Apply fix (user-initiated only — never call this on a live chat
//    without the owner asking for that exact fix)
MuseAIAssist.checkApplyFix("maa-…")      // { canApply, reason, reasonText }
MuseAIAssist.applyFix("maa-…")           // { ok, annotation } — resolves as Fixed
MuseAIAssist.undoFix("maa-…")            // restores the exact previous text
```

Notes:

- `messageIndex` is the message's position in the chat (the `mesid`
  you see on the message element). `swipe` defaults to the message's
  current swipe; pass it explicitly only when annotating a non-current
  swipe variant.
- The API targets the **currently open chat** unless you pass a `chatId`
  (second argument of list/get/remove/resolve, or `chatId` in the
  `addAnnotation` object). You almost never need to pass one.
- Every call validates and returns `{ ok, … }` — check `ok` before
  assuming it worked. A quote that does not match verbatim still saves
  (it shows as UNMATCHED in the panel); a missing quote or missing
  `whatsWrong` is rejected.
- Annotations save to extension settings immediately
  (`saveSettingsDebounced`), so they survive reload.
- `resolveAnnotation` requires a reason: pass `{ resolutionType,
  reasonCode }` with a preset code (`character-card`, `earlier-story`,
  `character-trait`, `fixed-story`, `minor`, `duplicate`) — the stored
  reason is the preset label — or `{ resolutionType, reasonCode:
  "custom", reason: "…" }` with typed text. The legacy form
  `{ resolutionType, reason }` (no code) still works. A resolution
  without a reason is refused. `resolutionType` is one of
  `fixed | not-an-issue | custom | dismissed`. Reopening clears the
  resolution (the Decision Log entry goes away with it).
- `conflictsWith` takes one `{ messageIndex, quote }` or a list (for a
  chain). The quote must be the exact verbatim text from the target
  message as displayed. `updateAnnotation` patches `issueType`,
  `severity`, `whatsWrong`, `suggestedRewrite`, `threadId`,
  `threadTitle`, `conflictsWith`, `createdBy` — never `status` (use
  resolve/reopen for that).
- `applyFix` / `undoFix` are **user-initiated only**: they edit message
  text. Never call them on a live chat unless the owner asked for that
  exact fix. `checkApplyFix` first — it refuses when the quote no
  longer matches, appears more than once, or there is no rewrite.
- `createdBy` defaults to `"Muse AI Assist"` and is never a personal
  name. Never pass a person's name, and never display one.
- `addTestMessage(text)` / `removeTestMessage(index)` are test-only
  helpers: they create/remove a synthetic system message for Apply-fix
  testing. `removeTestMessage` refuses any message that is not a test
  message.

### Path C — JSON import (panel or API)

Export first to see the shape, or build the JSON yourself:

```json
{
  "format": "muse-ai-assist-annotations",
  "version": 2,
  "exportedAt": "2026-12-09T19:00:00.000Z",
  "annotations": [
    {
      "id": "maa-example-1",
      "chatId": "Example Chat - 2026-12-09@12h00m00s000ms",
      "messageIndex": 3,
      "swipe": 0,
      "quote": "her blue coat",
      "issueType": "clothing",
      "severity": "high",
      "whatsWrong": "Juno left the coat at home in the previous scene.",
      "suggestedRewrite": "Juno set her umbrella on the chair and ordered tea.",
      "status": "open",
      "createdBy": "Muse AI Assist",
      "createdAt": "2026-12-09T19:00:00.000Z",
      "threadId": "juno-coat",
      "threadTitle": "Juno's coat",
      "conflictsWith": { "messageIndex": 1, "quote": "the coat at home" },
      "resolutionType": "",
      "resolutionReason": "",
      "resolvedAt": ""
    }
  ]
}
```

- Panel: paste JSON into the Import box → **Import pasted JSON**, or use
  **Import file**. **Export JSON** downloads the current chat's
  annotations and fills the box.
- API: `MuseAIAssist.importAnnotations(jsonText)` returns
  `{ ok, imported, errors }` — one bad entry is skipped with an error
  listed, the rest still import. `MuseAIAssist.exportAnnotations()`
  returns the JSON string.
- A bare JSON array of annotations is also accepted on import.
- `id` is optional on import (one is generated); `chatId` is ignored on
  import — annotations always land in the currently open chat.
- Keep the file: it is the portable backup of a review pass.

## JSON schema

| Field | Type | Required | Notes |
|---|---|---|---|
| `id` | string | no (generated) | Unique per annotation, `maa-…` |
| `chatId` | string | yes (API) | SillyTavern chat id; defaults to current chat |
| `messageIndex` | integer ≥ 0 | yes | Message position (`mesid`) |
| `swipe` | integer ≥ 0 | no (0) | Swipe variant of the message |
| `quote` | string, non-empty | yes | Exact substring as displayed |
| `issueType` | enum | no (`contradiction`) | `contradiction \| continuity \| clothing \| place \| time \| wording \| sequence \| other` |
| `severity` | enum | no (`medium`) | `low \| medium \| high` |
| `whatsWrong` | string, non-empty | yes | One sentence |
| `suggestedRewrite` | string | no (`""`) | One concrete rewrite |
| `status` | enum | no (`open`) | `open \| resolved` |
| `createdBy` | string | no (`"Muse AI Assist"`) | Reviewer name — always "Muse AI Assist", never a personal name |
| `createdAt` | ISO string | no (now) | Creation time |
| `threadId` | string | no (`""`) | Thread slug, e.g. `water-temperature` |
| `threadTitle` | string | no (`""`) | Thread display title |
| `conflictsWith` | object or list | no (`[]`) | `{ messageIndex, quote }` or a list for a chain |
| `resolutionType` | enum | no (`""`) | `fixed \| not-an-issue \| custom \| dismissed` (set on resolve) |
| `resolutionReason` | string | no (`""`) | Short reason, required when resolving — preset label, or custom text |
| `reasonCode` | string | no (`""`) | Preset code (`character-card`, `earlier-story`, `character-trait`, `fixed-story`, `minor`, `duplicate`), `"custom"`, or `""` (legacy) |
| `resolvedAt` | ISO string | no (`""`) | When the decision was made |
| `appliedFix` | object | no | `{ previousText, fixedText, replacement, fixedAt }` — set by Apply fix, enables Undo |

## How highlighting / hover works

- Highlights re-apply on chat change, new/sent/edited/deleted/swiped
  messages. Only `open` annotations highlight; resolving one removes
  its highlight.
- Matching is **exact only**: `indexOf` on the message's rendered text.
  No fuzzy matching — a near-miss is UNMATCHED in the panel, never
  silently highlighted on the wrong words.
- The quote must match the **rendered** text (what you see in the
  message), not the raw markdown: emphasis markers, for example, are
  stripped by rendering. If a line is `*Juno* set her blue coat…` in
  the raw text, the quote is `Juno set her blue coat…`.
- Overlapping annotations on the same message: the first (earliest in
  the message) wins the overlap; the other still lists in the panel.
- Tooltip is a single fixed-position element, clamped to the viewport,
  so it is never clipped by the message list. It is interactive: the
  conflict timeline has Msg buttons that jump, and Apply fix confirms
  inline in the tooltip.
- A red line with a `conflictsWith` gets an amber badge after it
  ("conflicts with Msg N"). Clicking the badge jumps to the conflicting
  message and flashes it amber. A badge whose target message is gone
  says so and does nothing on click.
- Clicking a panel row, a thread-card message number, a digest line, or
  a badge scrolls the chat to that message (centred) and flashes it
  amber for ~2.6 s. If the annotation is on another swipe, the message
  switches to that swipe first (via SillyTavern's own swipe sync).

## Apply fix — how it works, and its limits

- Apply fix replaces ONLY the annotation's exact quote with its
  suggested rewrite, in that one message, via SillyTavern's own
  message-edit path (same field updates as editing the message by
  hand, then re-render + chat save). The annotation is resolved as
  Fixed with the reason recorded, and Undo restores the exact previous
  text (Undo refuses if the message changed since the fix).
- It refuses when: the quote no longer matches, the quote appears more
  than once in the message (ambiguous), there is no suggested rewrite,
  or the message is gone — and says which. It never runs on load, never
  in bulk, never without a click.
- A fix is tested only on synthetic test messages, never on a live
  story chat, unless the owner asked for that exact fix.

## What NOT to do

- **Never edit, delete, or create chats from this extension.** It
  annotates; it does not touch chat files.
- **Never modify message text except through the user's own Apply fix
  click (or its Undo).** No auto-fix, no bulk fix, no fix on load. If a
  line needs fixing in the story, say so in `suggestedRewrite` — the
  owner decides.
- **Never store or display a personal name in annotations.** The
  reviewer is always "Muse AI Assist". No "by <name>" line anywhere —
  not in the panel, not in tooltips, not in exports.
- **Never paste verbatim real-chat text into code, tests, docs,
  screenshots, or commit messages.** All examples in this folder use
  synthetic lines about fictional characters (Juno and Theo at the Blue
  Lantern cafe). When you annotate a real chat in the browser, the
  quote lives only in extension settings on that machine — never copy
  it into a file, a test, or a report.
- **Never annotate from memory.** Read the message as displayed, copy
  the quote exactly. A quote you typed from memory that differs by one
  word is UNMATCHED and highlights nothing.
- Do not annotate the same line twice — check `listAnnotations()` first.
- Do not use the API to bulk-import annotations you have not verified
  against the displayed messages.

## Troubleshooting

- **Extension not loaded:** open the console — `MuseAIAssist` should
  exist and `MuseAIAssist.version` should be `"1.1.0"`. If it is
  undefined, the extension did not load: check the Extensions drawer
  for "Muse AI Assist" and reload the page. No server restart is needed
  for extensions — a page reload is enough.
- **No red highlight after adding:** check the panel row — UNMATCHED
  means the quote does not match verbatim. Re-copy it from the message
  as displayed. Also check the **Enabled** checkbox in the settings
  drawer block, and that the annotation's `status` is `open` and its
  `swipe` matches the message's current swipe.
- **Tooltip not showing:** hover directly over the red text, not the
  message around it. The tooltip follows the cursor and hides when the
  mouse leaves the highlight.
- **Annotations gone after reload:** they persist in extension
  settings; if they are gone, the browser profile changed (settings
  are per profile) or another profile was used. Export JSON regularly
  as a backup.
- **Panel won't open:** use the settings-drawer button, or
  `MuseAIAssist.openPanel()` in the console.

## Files

| File | What it is |
|---|---|
| `manifest.json` | Extension metadata, v1.1.1 |
| `index.js` | SillyTavern integration: settings, panel, highlights, tooltip, threads, Apply fix, decision log, API |
| `maa-core.js` | Pure logic (validation, matching, threads, Apply fix, resolutions, import/export) — no ST imports |
| `style.css` | Red highlight, tooltip, panel, thread cards, badges, resolve form styles |
| `test-muse-ai-assist.mjs` | Unit tests — `node --test test-muse-ai-assist.mjs` |
| `test-v110-features.mjs` | v1.1.0 tests (threads, Apply fix, resolutions, decision log) — `node --test test-v110-features.mjs` |
| `README.md` | This file |
| `AI_INSTRUCTIONS.md` | Copy-pasteable review workflow for Muse AIs |
| `DESIGN.md` | Architecture, storage, rendering, edge cases |
