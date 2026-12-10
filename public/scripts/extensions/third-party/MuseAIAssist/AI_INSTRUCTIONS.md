# Instructions for Muse AIs — reviewing a story with Muse AI Assist

Copy this block into your working notes when you are asked to review a
roleplay chat. The extension is already installed in SillyTavern
(version 1.1.0). Full detail lives in `README.md` in the same folder.

---

## Your job

Read the open chat, find lines that contradict the story or need
editing, and mark each one with an annotation. Marked lines turn **red**
in the chat; hovering shows what's wrong and a suggested rewrite.

## Workflow

1. **Confirm the extension is loaded.** In the browser console:
   `MuseAIAssist.version` → `"1.1.0"`. If it is undefined, reload the
   page (no server restart needed) and check again.
2. **Read the chat.** Read the messages as displayed, in order. Keep a
   mental ledger of settled facts as you go: who is wearing what, where
   people are, what time it is, what objects are where.
3. **Check what's already annotated** so you don't duplicate:
   `MuseAIAssist.listAnnotations()`.
4. **For each problem line, add ONE annotation** (one line = one
   annotation, one issue):
   ```js
   MuseAIAssist.addAnnotation({
     messageIndex: 3,
     quote: "her blue coat",
     issueType: "clothing",
     severity: "high",
     whatsWrong: "Juno left the coat at home in the previous scene.",
     suggestedRewrite: "Juno set her umbrella on the chair and ordered tea.",
     conflictsWith: { messageIndex: 1, quote: "the coat at home" },
     threadId: "juno-coat",
     threadTitle: "Juno's coat"
   });
   ```
   - `messageIndex` is the message's position in the chat (0-based).
   - `quote` must be the **exact substring as displayed** — copy it,
     don't retype from memory. One wrong word = unmatched = no highlight.
   - `issueType`: `contradiction` (directly conflicts with an earlier
     fact) | `continuity` (breaks the flow of events) | `clothing` |
     `place` | `time` | `wording` (awkward or unclear phrasing) |
     `sequence` (a beat mentioned before it happens) | `other`.
   - `whatsWrong`: one sentence, naming the earlier fact it conflicts
     with (e.g. "Theo is at the market in message 2, not the cafe").
   - `suggestedRewrite`: one concrete replacement line, not a vague
     instruction. If no good rewrite exists, pass `""`.
   - `conflictsWith`: the message this line conflicts with — one
     `{ messageIndex, quote }` (exact verbatim quote from that message
     as displayed) or a list for a chain (e.g. cold → warm → hot).
     Omit it when the line is wrong on its own (a trait appearing out
     of nowhere) rather than pointing at a false conflict.
   - `threadId` / `threadTitle`: group linked contradictions into one
     thread (e.g. `water-temperature` / "Water temperature"). Same
     thread for every annotation in the group.
   - Check the return value: `{ ok: true, … }`. If `ok` is false, read
     `errors` and fix the input.
5. **Verify in the browser.** After adding, check the highlights are
   live: `document.querySelectorAll('.maa-highlight').length` should
   equal the number of open annotations that matched. Open the panel
   (`MuseAIAssist.openPanel()`) and confirm every row is listed and
   none says UNMATCHED. Hover a red line and confirm the tooltip shows
   the issue and the rewrite. Click a panel row and confirm the chat
   jumps to its message with an amber flash. Open the Threads view and
   confirm each thread card shows its timeline.
6. **Report back** with the count added, the message numbers, and any
   UNMATCHED rows you could not resolve (quote the message number, not
   the message text).

## Rules

- **One annotation per line, one issue per annotation.** If a line has
  two problems, pick the worse one; note the second in `whatsWrong`.
- **Quote exactly.** Copy from the message as displayed. Rendered text,
  not raw markdown — emphasis markers are stripped by rendering.
- **Never edit, delete, or create chats.** Never modify message text
  except through the owner's own Apply fix click. Your annotation is
  the review; the owner decides the fix.
- **Never call `applyFix` on a live chat unless the owner asked for
  that exact fix.** Apply fix is user-initiated only. Test it only on
  synthetic test messages.
- **Never paste verbatim real-chat text into code, tests, docs,
  screenshots, or reports.** Quotes live only in the annotation store
  on this machine. When reporting, refer to messages by number.
- **Never store or display a personal name in annotations.** The
  reviewer is always "Muse AI Assist" — that is the default `createdBy`,
  and no author name is shown anywhere. Never pass a person's name.
- **Resolve with a reason.** Resolving needs a resolution type
  (`fixed | not-an-issue | custom | dismissed`) and a reason. In the
  UI that is two dropdowns: pick the type, then pick a common reason
  ("Established by character card", "Established earlier in the
  story", "Fixed in the story", …) or "Write my own reason…" and type
  it. Via the API, pass `reasonCode` (e.g. `"character-card"`) or
  `reasonCode: "custom"` plus `reason`. A claim that turns out not to
  be an issue (e.g. a trait established by the character card) is
  resolved as `not-an-issue` with that reason — never deleted, so the
  decision stays visible in the Decision Log.
- **Don't duplicate.** Check `listAnnotations()` before adding.
- **Don't guess.** If you are unsure a line contradicts anything,
  don't annotate it — or annotate it as `wording` / `low` severity,
  never as a `contradiction` / `high` you can't justify in one sentence.
- **Clean up test annotations.** If you added annotations only to test
  the extension, remove them with `MuseAIAssist.removeAnnotation(id)`
  when you are done, and confirm `listAnnotations()` is empty again.
- **Panel rows are click-to-jump.** Clicking a row scrolls the chat to
  its message (amber flash); a "conflicts with Msg N" badge jumps to
  the conflicting message.

## Example (synthetic — fictional characters, fictional scene)

Chat line (message 3): "Juno set her blue coat on the chair and ordered
tea at the Blue Lantern cafe." Earlier (message 1): Juno left her blue
coat at home.

```js
MuseAIAssist.addAnnotation({
  messageIndex: 3,
  quote: "her blue coat",
  issueType: "clothing",
  severity: "high",
  whatsWrong: "Juno left the coat at home in the previous scene.",
  suggestedRewrite: "Juno set her umbrella on the chair and ordered tea."
});
```
