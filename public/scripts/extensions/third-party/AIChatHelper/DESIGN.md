# AI Chat Helper — design note (v2.0.6, 2026-11-26)

Merged from AI Chat Helper 1.14.0 (ex-Gemini Chat) + External AI Assistant
2.1.3. One extension, kept under the AI Chat Helper name. External AI
Assistant was removed after a backup; Gemini Chat was already gone from
the live install (renamed to AI Chat Helper 1.14.0 on 2026-11-25).

## Flow (one simple path)

1. Panel (wand menu in a live chat, or Extensions settings → Open).
2. Provider picker: Gemini / ChatGPT / Claude / Copilot / Perplexity /
   Custom site (custom URL, https only, validated — javascript: and
   data: URLs are rejected, never opened).
3. Optional standing prompt (presets: Respond as me / as character /
   Generate next reply / Fix last reply / Advisor / Brainstorm, or
   custom). Optional guidance field — empty means the other AI invents
   the next reply freely from the story. Last copied guidance is saved;
   "Reuse last guidance" puts it back.
4. Three export buttons only (v2.0.4): "Download TXT & copy prompt":
   history as `ai-chat-context-<char>-<stamp>.txt` (ST export format,
   capped at context size) + prompt on clipboard. Attach the file in the
   other AI chat instead of pasting a long block. "Copy prompt only":
   prompt on clipboard, no history. "Preview prompt": read-only preview
   of the exact prompt copy in the panel; copies nothing. Download TXT
   is now the ONLY way history leaves the extension — the old "Copy for
   any AI" button, which inlined history + prompt into one clipboard
   paste (with clipboard read-back verification and a file fallback on
   truncation), was removed in v2.0.4; see that section.

## What came from where

Kept from 1.14.0 (the stronger core): ST token counting
(getTokenCountAsync), content-hash history cache (swipe/edit safe),
clipboard read-back verification (still in copyToClipboard, but no
button triggers it since Copy all was removed in v2.0.4 — it comes
back with that button), speaker map (live names, follows
persona switches), user-only clarification for as-me modes, tiered
history/prompt rephrasing, mature primer (long, honest, not a jailbreak),
formatting rules, prompt-first Copy all, standard hooks.activate init,
settings key `geminiChat` (kept so saved settings survive the rename).

Ported from EAA 2.1.3: provider picker (6 providers + custom URL),
Preview, Open-provider-&-copy, Fix-last and Next-reply presets,
character description + story summary in the history file header,
bounded-retry wand registration (10x 500ms).

Deliberately NOT carried over: EAA's v1 char-count builders
(buildContext/buildPrompt/MODES — ~200 lines of dead legacy code, the
modal never used them), its crude word-swap softener (e.g. cock→him
applied blindly; the tiered rephraser is strictly better), and its
prompt-last combined copy (the prompt sat after ~8.5k tokens of history
and was the first thing lost to truncation — fixed in 1.14.0).

## Compatibility

- Settings key stays `geminiChat` and element ids stay `gc_*`, so the
  saved standing prompt and options survive the upgrade.
- Settings block id changed `gemini_chat_settings` →
  `ai_chat_helper_settings` (the old id was a rename leftover); the
  yellow rule in the CSS follows the new id.
- One-time migration from the old `external-ai-assistant` settings key:
  provider, custom URL, token budget, and standing text (only if AI
  Chat Helper has none) move over. Toggles are NOT migrated: EAA's
  adult context was a one-line primer (default on) while this
  extension's mature primer is a long block (default off).
- Pure logic lives in `ai-core-v200.js` (unit-testable, no ST imports);
  `index-v200.js` is UI + SillyTavern wiring only. Tests:
  `node test-ai-core.mjs` (needs package.json {"type":"module"}).
- Mature primer is honest framing, not a jailbreak: most AI chats bar
  graphic explicit content regardless of framing; it asks for tension,
  implication and fade-to-black instead of stopping.

## Security

- Copy-paste only. No API keys, no provider calls, no chat editing.
- No eval, no fetch/XHR, no browser storage of chat data. The only
  network action is window.open of the selected provider URL at the
  user's click, validated https.
- Dynamic text goes into textarea .value / .textContent only; the panel
  HTML is a static template and preset options are built with DOM
  nodes, never innerHTML.
- Clipboard read is used only for verification (Copy all / large
  copies) and for "Insert reply from clipboard", both at the user's
  action, with denial handled as "unverified", never as success.

## v2.0.1 (2026-11-26, user screenshot 23:03 EST: long paragraphs in the drawer)

Same UI-friendliness treatment Continuity Suite 1.0.5/1.0.6 got. The
drawer showed the "Ask another AI..." explanation plus the "Full off..."
text under the Open button all the time, filling the column.

- Main view is now one compact row (Enabled toggle + one-line summary
  "Ask another AI about this roleplay." + Details + info icon) plus a
  full-width Open button — no paragraphs. The row never wraps: nowrap,
  min-width:0 on the summary (ellipsizes), fixed-size controls, same
  recipe as the Suite rows.
- The long explanation moved to the info pop-up (standard
  callGenericPopup, POPUP_TYPE.TEXT), opened by the info button — a
  lowercase "i" in a circle (CSS circle, `.st_info_icon`, shared with
  Continuity Suite 1.0.7 and Auto Formatter 1.7.3), not a "?".
- Details expands the quick actions inline: provider select (mirrors
  the panel picker, same settings key), Copy for any AI, Download TXT
  & copy prompt, Copy prompt only, Preview prompt, Open provider &
  copy prompt — all calling the same handlers as the panel buttons —
  plus the status line. The drawer Enabled info toggle is gone; its
  text lives in the info pop-up.
- The old drawer CSS rule that forced every drawer button to
  flex 1 1 130px with wrapping text is retargeted: only detail
  buttons stack full-width, nowrap, one per line. Same root cause as
  the Suite 1.0.5 wrap.
- applyEnabledState now also disables the Details quick actions while
  the extension is off, same as the Open button. No Show/hide bug:
  this extension has no panel show/hide button that flips Enabled
  (openPanel/closePanel only toggle the overlay display).
- No behaviour change otherwise: same ids for Enabled/Open/status,
  same settings keys, same panel, same wand entry, same core
  (ai-core-v200.js untouched). Version bumped to 2.0.1 (manifest,
  index-v201.js, ai-chat-helper-v23.css).

## v2.0.2 (2026-11-26, user request: downloads should overwrite instead of making (1), (2) copies)

"Overwrite existing file" checkbox, default OFF so existing behaviour
is unchanged unless he turns it on. In the panel (under the action
buttons, next to the download controls) and in Details in the drawer —
never in the compact main drawer row. One settings key
(`overwriteDownload`), both checkboxes synced via refreshPanel and the
shared toggle handler; getSettings() backfills it to false for
installs saved by older versions.

- When ON: history and Copy-all fallback downloads use a deterministic
  filename with no timestamp (`ai-chat-context-<chat>.txt`,
  `ai-copy-all-<chat>.txt`), and the download prefers the File System
  Access picker (showSaveFilePicker with the suggested name), so the
  browser offers to replace the existing file. The prepared-file cache
  key covers the setting, so toggling rebuilds instead of reusing the
  other name; the stats line shows the name the next download will use.
- When OFF: the timestamped filenames and the plain anchor download
  are exactly as before — downloads never collide.
- A picker cancel stays cancelled (AbortError returns cancelled, no
  fallback download, and no status line ever claims "Downloaded X"
  when no file was saved). Any other picker failure (e.g. the user
  gesture expired after an await) falls back to the anchor download.
- Honest limitation, stated in the help pop-up (not claimed away):
  the replace prompt needs a Chromium browser and a download started
  from a button click; other browsers, or a browser set to save
  downloads automatically, still save a new (1), (2) copy.
- ai-core-v200.js untouched. Version bumped to 2.0.2 (manifest,
  index-v202.js). The Details checkbox is disabled while the extension
  is off, same as the other Details controls.

## v2.0.3 (2026-11-26, user request: opt-in censor for internal thoughts in the export)

"Censor internal thoughts" checkbox, default OFF so existing behaviour
is unchanged unless he turns it on. In the panel, in the Context group
right after "Attach history" — one settings key (`censorThoughts`),
synced via refreshPanel like the other checkboxes; getSettings()
backfills it to false for installs saved by older versions.

- When ON: `prepareContext` strips `*'...'*` thoughts from every
  exported history message (core `stripInternalThoughts`, same pattern
  as the global Regex script "Inner thoughts — strip from prompt"),
  after the explicit-scene rephrase, so token counts reflect the
  actual file. Both export paths go through `prepareContext`, so the
  .txt download and the inlined prompt history (Copy all) are both
  censored; the file header notes the removal, and the stats line says
  so. The live chat is never touched.
- When OFF: the export is byte-for-byte as before — thoughts verbatim,
  and it is up to the other AI to censor if it wants.
- Unclosed thoughts: the global regex misses `*'...` with no closing
  `'*`, and so did this — the stripper also removes a trailing
  unclosed thought to the end of the message.
- ai-core-v200.js: only addition is `stripInternalThoughts` +
  `INTERNAL_THOUGHT_RE` and the `censored` option on
  `buildContextFile`. Version bumped to 2.0.3 (manifest,
  index-v203.js). Tests: `node test-ai-core.mjs`, incl. the new
  censor cases (normal / multi-line / multiple / apostrophes /
  unclosed / no-thoughts unchanged).

## v2.0.4 (2026-11-26, user request: simplify the six export buttons down to three)

Panel and drawer now show exactly three export buttons: "Download TXT
& copy prompt", "Copy prompt only", "Preview prompt" (Preview stays —
it does something different: it shows the composed prompt in the panel
without copying anything). Removed: "Copy for any AI" (gc_send /
gc_drawer_send), "Open provider & copy prompt" (gc_open_provider /
gc_drawer_open_provider), "Insert reply from clipboard"
(gc_insert_reply, panel only — the drawer never had it). Removed from
both the panel markup and the drawer markup, plus their click
bindings; the provider picker itself stays in the drawer.

- Consequence (the user chose this knowing it): "Copy for any AI" was the
  ONLY button that inlined the full history + prompt into one
  clipboard paste. After this change the only way to get history out
  is the downloaded .txt file. The clipboard read-back verification
  and truncation file-fallback lived in that path, so they go with it;
  the stats line no longer mentions Copy all.
- Reversibility: the handlers are all still in index-v204.js, unbound
  — onSend/onCopyAll, onOpenProvider, onInsertReply — plus a comment
  at the panel buttons and above onOpenProvider. To restore a button,
  re-add its markup line in the panel and (if it had one) the drawer,
  and re-add its click binding in both places. No other code changes
  needed; the functions were not edited.
- Also fixed while here: three user-facing strings that named removed
  buttons (panel intro text, Preview status line, empty-guidance
  warning) now name the kept buttons; the stats line drops the Copy
  all size note. The "Censor internal thoughts" checkbox is untouched
  and still works on both remaining export paths. Yellow title bar
  rule (#f5c518) untouched.
- Version bumped to 2.0.4 (manifest, index-v203.js → index-v204.js,
  drawer version text). Tests: `node test-ai-core.mjs`, 19 passed
  (18 before + new buttons check: exactly the three kept buttons in
  both places, removed ids/bindings gone, handlers retained, censor
  checkbox present).

## v2.0.6 (2026-11-26 — preset select overflow at 360px, Track C)

Live headless-Edge check (fresh profile, 360px): the "Standing prompt"
preset select rendered 399px wide in a 323px row and clipped under
the panel's `overflow-x: hidden` — its right border and dropdown
chevron sat off-screen, so the picker looked like a plain text field.
Desktop was unclipped but also uncapped (375px instead of the
intended 320px).

Root cause: the select carried core's `widthNatural` class, which sets
`width: unset !important; min-width: unset !important; max-width:
unset !important` (public/css/st-tailwind.css). The `!important`
max-width defeated both of the extension's own `#gc_preset` rules —
the 320px cap and the phones `max-width: 100%; width: 100%` — so the
select sized to its longest option at every width. The CSS was
correct; the class was the bug.

Fix (index-v206.js only, no CSS change): the select is now
`class="text_pole"`. The existing rules take effect as designed:
320px on desktop, 100% of the row on phones. Verified live in the
test browser before the edit: removing the class made the select
323px at 360px and 320px at 1280px. The `#gc_provider` select keeps
`widthNatural` — its options are short provider names, no defect
observed; same latent cause, noted for later. Defaults untouched.
Tests: `node test-ai-core.mjs`, 21 passed (20 before + new preset
check: no widthNatural on #gc_preset, mobile preset rule present).

## v2.0.5 (2026-11-26 — shared helpers + two small fixes, Track B)

No behaviour change to the export. The local copies of hashText /
toast / setStatus moved to the one shared helper file,
public/scripts/extensions/ext-utils-v100.js; index-v204.js ->
index-v205.js (imports them from there). Two fixes while here:
- EAA provider migration: the old code tested the stored provider
  against the capitalised PROVIDER_URLS keys but then mapped
  lowercase spellings, so a stored 'Gemini' passed the guard and
  fell through to 'Custom'. The mapping is case-insensitive now; an
  unknown value migrates nothing. (One-shot migration, almost
  certainly already consumed — fixed by inspection, not live-proven.)
- The init log said v2.0.2 (stale since the 2.0.3/2.0.4 bumps); it
  says v2.0.5 now. Drawer version text updated. Defaults untouched:
  export still verbatim by default, censor checkbox still opt-in off.
  Tests: `node test-ai-core.mjs`, 20 passed (19 before + new
  shared-helpers check: index imports from ext-utils, no local
  hashText/toast/setStatus/esc copies left, init log version).

## Release gate

No release is called done without a REAL browser screenshot at drawer
width showing: one yellow bar, one compact row (Enabled + summary +
Details + info icon, all on one line), Open button on one line,
Details expanded with its buttons on one line each, info pop-up open.
Measurements (row height, child tops) plus the screenshots are the
proof; harness pass alone is not. The check runs in a fresh headless
Edge profile on the 4090 against localhost:8000, never in the cloud
browser while an Abby test is running, and never with an ST restart
while a test is running.
