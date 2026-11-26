# Auto Formatter — design note (v1.7.7, 2026-11-26)

## v1.7.7 (2026-11-26 — bottom bar was block, not flex; guard badge wrapped — Track C live-browser check)

Live headless-Edge render against localhost:8000 (desktop 1280px)
proved the bottom bar never laid out as designed: the "Quick Format"
button, the "Auto-format new replies" checkbox and the amber guard
badge each took their own full-width line, so the badge sat BELOW the
checkbox instead of right next to it as v1.7.5 specified. Root cause
in `applyEnabledState` (index-v176.js): `bar.style.display = on ?
'' : 'none'`. Setting `style.display = ''` deletes the display
declaration from the bar's inline style — and the markup's
`display:flex` was the only thing making `#af_quick_bar` a flex row.
With it gone the bar fell back to `display:block` (div default):
computed `display: block`, label width = full bar width (636px at
1280), badge wrapped to a third line. The v1.7.5 CSS (`#af_guard_badge
{ width: auto !important; flex: 0 0 auto; }`) was correct and never
had a chance to apply — the flex container itself was gone.

Fix (index-v176.js → index-v177.js, manifest 1.7.7): restore
`'flex'`, not `''` — `bar.style.display = on ? 'flex' : 'none'`.
The `? ''` on the wand container in the same function is fine (its
markup carries no inline display; '' restores block) and is untouched,
as are the overlay's explicit 'flex'/'none'. No CSS change (v15
stays). Regression check added to `test-formatter-core.mjs`: the
source must contain the `'flex'` restore, must not contain the `''`
restore for the bar, and the bottom-bar markup must still declare
`display:flex`. Tests: `node test-formatter-core.mjs`, 52 passed (49
before + 3 new). Verified live after deploy: bar computes
`display:flex`, checkbox label ~200px, badge on the same row right
next to it (see ui-evidence-2026-11-26/desktop3/d-16-af-bottombar-badge.png).

## v1.7.6 (2026-11-26 — shared helpers, Track B)

No behaviour change. The local copies of esc / toast / setStatus and
the autoFormatWillRun coordination decision moved to the one shared
helper file, public/scripts/extensions/ext-utils-v100.js (hashText,
esc, autoFormatWillRun, createToast, makeSetStatus, the two waits).
formatter-core-v173.js -> formatter-core-v174.js (autoFormatWillRun is
now a re-export of the shared function; everything else byte-identical),
index-v175.js -> index-v176.js (imports esc/toast/setStatus from the
shared file; coordination API version string 1.7.6). Defaults
untouched: Auto Quick Format still on by default, guard behaviour
unchanged, held-output badge unchanged. Tests: `node
test-formatter-core.mjs`, 49 passed (44 before + 5 new
autoFormatWillRun cases). The shared helpers have their own suite,
`node test-ext-utils.mjs` at public/scripts/extensions/ (35 passed).

## v1.7.5 (2026-11-26 — guard-trip review badge)

The user approved the badge despite misgivings: when Auto Quick Format's
guard trips, the chat is untouched and the output waits in the panel,
but the only signal was a disappearing toast. Now a small amber badge
— "⚠ Review held format" — appears right next to the bottom
"Auto-format new replies" checkbox, ONLY while held output is waiting
for review in the current chat (hidden otherwise, no permanent
clutter). Clicking it opens the panel on the held output (original in
Input, formatted in Output); it never applies anything by itself.
The panel gains two buttons, shown only while held output waits:
"Apply held format" (writes the Output box — editable first — into
the message in place, re-guarded, with the same stale-target check
as Undo; the held record clears and Undo is available) and "Discard
held" (drops the held output; the chat was never changed). The badge
clears on Apply, on Discard, on panel Clear, or when a later
successful Quick Format to the SAME message supersedes it; held
output for a different message stays waiting. Merely opening the
panel to look does NOT clear it — the badge stays until a decision
is made. Guard behaviour is unchanged: trips still hold output back,
the chat is still untouched on a trip, and auto-format still applies
automatically when the guard passes. One held record only, in
memory: a newer trip replaces an older one, so the badge always
reflects the LATEST held output. The state machine is pure and lives
in formatter-core-v173.js (createHeldState / recordGuardTrip /
clearHeldOutput / heldOutputVisible / heldOutputMatches), tested in
test-formatter-core.mjs. Yellow title bar rule (#f5c518, "Keep on
merge") untouched.

## v1.7.4 (2026-11-26 — asterisk post-pass fixes + intercept settle honesty)

The user reported asterisk auto-formatting and Quick Format not working
properly. Investigation (repro harness `test-formatter-core.mjs`,
33 cases run through the real core): the auto path itself is wired
correctly — live settings are enabled + autoQuickFormat on, Prose
mode; ST core awaits MESSAGE_RECEIVED (non-streaming, which is
the user's mode), so the v1.7 intercept can and does run; the rewrite
guard (15% words, macro check, 80% word overlap) passes asterisk-only
changes. The failures were all in the deterministic Prose post-pass
`unwrapActionAsterisks` (formatter-core-v171.js), which is the only
part of asterisk formatting that does not depend on the model
following the prompt:
- A thought with punctuation OUTSIDE the closing quote — *'...'.*
  / *'...'!* — was not recognised as a thought and got unwrapped to
  plain quoted text, destroying the thought marker.
- A span over ONE newline (a whole paragraph wrapped in asterisks
  across two lines) never matched.
- **bold** was deliberately left alone, but Prose allows no asterisk
  form except *'thought'*, so bold survived into the chat.
- Spaces just inside the markers (* text *) never matched.
- The "two letters" test needed two CONSECUTIVE letters, so a span
  such as *a b* survived.
Fix (formatter-core-v172.js, index-v174.js, manifest 1.7.4): thought
detection tolerates trailing punctuation outside the quote; spans may
cross a single newline but never a blank line (\n\n) or an inner
asterisk (paragraph protection kept); **bold** is stripped to plain
words; spaces inside the markers are allowed; the letter test counts
total letters (≥2). Deliberately NOT fixed: a bare *thought* span
(no quotes) still unwraps to plain text — it is ambiguous (narration
vs thought) and guessing "thought" would mislabel narration; a lone
unmatched `*` stays — ambiguous with math (`2 * 3`); a single-letter
span (*a*) stays — math guard. Before: 6 of 33 cases failed. After:
33/33 pass (node test-formatter-core.mjs).
- Intercept settle honesty (index-v174.js): onQuickFormat resolves
  false on a guard trip / failure, but the intercept settled
  `ran:true` for every non-error return, so Scene Anchor / Harsh
  Critic proceeded believing the reply was formatted when it was
  not. It now settles `ran: result === 'done'`; a guard-tripped
  reply correctly reports not-formatted and consumers fall back to
  running on the raw text.
- Guard-trip signal: RESOLVED in v1.7.5 — the badge above (the user's
  pick, approved 2026-11-26 despite misgivings).
- No behaviour change otherwise. Yellow title bar rule (#f5c518,
  "Keep on merge") untouched. Tests: new `test-formatter-core.mjs`
  in this dir (the extension previously had no test file) — run with
  `node test-formatter-core.mjs`, exit 1 on any failure.

## v1.7.3 (2026-11-26, user screenshot 23:03 EST: long paragraphs in the drawer)

Manual + automatic text formatter for SillyTavern. Manual panel: paste
a draft or a copied reply, pick a mode (Format Only / Format + Light
Polish / Clean Paste / Dialogue & Action Style / Prose Style), run one
pass with the chat's current model, copy the result back. Quick Format
(bottom-of-chat button, also in the panel) formats the last character
reply only, in Prose Style, and writes it back in place. Auto Quick
Format (default on) Quick Formats each new character reply
automatically, before it is posted, with the same rewrite guard; a
guard trip leaves the chat untouched and the output waits in the panel.

Pure logic lives in `formatter-core-v171.js` (unit-testable, no ST
imports); `index-v173.js` is UI + SillyTavern wiring only. Settings
key and element ids are stable across versions so saved settings
survive upgrades. One setting, three Auto Quick Format checkboxes
(settings drawer / panel / bottom bar), kept in sync by
syncAutoCheckboxes().

## v1.7.3 (2026-11-26, user screenshot 23:03 EST: long paragraphs in the drawer)

Same UI-friendliness treatment Continuity Suite 1.0.5/1.0.6 got. The
drawer showed the whole manual-formatter / Quick Format / Auto Quick
Format explanation all the time, filling most of the right column.

- Main view is now one compact row (Enabled toggle + one-line summary
  "Format replies automatically or on tap." + Details + info icon) —
  no paragraphs. The row never wraps: nowrap, min-width:0 on the
  summary (ellipsizes), fixed-size controls, same recipe as the Suite
  rows.
- The long explanation moved to the info pop-up (standard
  callGenericPopup, POPUP_TYPE.TEXT), opened by the info button — a
  lowercase "i" in a circle (CSS circle, `.st_info_icon`, shared with
  Continuity Suite 1.0.7 and AI Chat Helper 2.0.1), not a "?". The
  "checkbox above" wording in that text now says "in Details".
- Details expands the Auto Quick Format toggle, the Open button and
  the status line inline. Same element ids, same handlers, same
  syncAutoCheckboxes() behaviour.
- The old drawer CSS rule that forced every drawer button to
  flex 1 1 130px with wrapping text is retargeted: only detail
  buttons stack full-width, nowrap, one per line. Same root cause as
  the Suite 1.0.5 wrap.
- Show/hide check (Harsh Critic 1.0.6 bug pattern): no fix needed.
  This extension has no show/hide button that flips Enabled —
  openPanel/closePanel only toggle the overlay display, and
  applyEnabledState closing the panel when the toggle itself goes
  off is the toggle's own job.
- No behaviour change otherwise: same panel, same bottom bar, same
  wand entry, same core (formatter-core-v171.js untouched). Version
  bumped to 1.7.3 (manifest, index-v173.js,
  auto-formatter-v14.css, window.AutoFormatter.version).

## Security

- No eval, no fetch/XHR, no browser storage of chat data. The only
  model call is generateRaw through SillyTavern's own API, at the
  user's action (or Auto Quick Format, when on).
- Dynamic text goes into textarea .value / .textContent only; the
  recent-runs list escapes its labels with esc().

## Release gate

No release is called done without a REAL browser screenshot at drawer
width showing: one yellow bar, one compact row (Enabled + summary +
Details + info icon, all on one line), Details expanded with its
toggle and button on one line each, info pop-up open. Measurements
(row height, child tops) plus the screenshots are the proof; harness
pass alone is not. The check runs in a fresh headless Edge profile on
the 4090 against localhost:8000, never in the cloud browser while an
Abby test is running, and never with an ST restart while a test is
running.
