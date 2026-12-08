# Story Handoff — design note (v1.3.0, 2026-12-04; v1.2.2, v1.2.1, v1.2.0, v1.1.0 2026-12-04; v1.0.0 2026-12-03)

v1.3.0 (owner's asks, 2026-12-04): five new include toggles, a
collapsible include group with a live size estimate, a center
pop-out for the panel, native-format panel headers, and left-side
exclusivity with the built-in panels.

New includes (each its own checkbox, mirrored in the left panel
and the drawer block; section order in the file: prompt, card,
scenario, examples, persona, Author's Note, system prompt,
post-history, world info, ledger, summary, transcript):
- Author's Note: the chat's own note text (chat_metadata
  .note_prompt) — the note SillyTavern actually applies to this
  chat. There is no separate global/default note value in this
  build; the per-chat note IS the applied one.
- Scenario: split out of the character-card section into its own
  toggle. Uses the app's own resolver (chat scenario override
  wins over the card's scenario); an override is labelled
  "# Scenario (chat override)" in the file so its source is
  never ambiguous.
- Example dialogues: the resolved example messages (chat
  mes_example override, else the card's), macros substituted.
- System prompt: the character system prompt in effect (chat
  system_prompt override, else the card's data.system_prompt).
  Read from the raw fields as a fallback because the app's
  resolver returns '' when the "prefer character prompt" power
  setting is off — the export's job is to hand over what the
  card/chat carries. The GLOBAL main/preset prompt is NOT
  included: this build exposes no clean getter for the active
  preset's main prompt to extensions, and scraping preset DOM
  or internals would be fragile. Skipped deliberately, not
  faked.
- Post-history instructions: the card's data
  .post_history_instructions, taken raw for the same reason
  (the resolver blanks it when "prefer character jailbreak"
  is off).

Lorebook: unchanged mechanism, now documented as the contract —
only entries that would actually trigger are exported:
constant entries always, keyword entries only when a key
matches the exported transcript text, via the app's
getSortedEntries() plus the same key-matching the app uses.
The whole book is never dumped.

Collapsible includes: the whole "Include in the context file"
group collapses (persisted; starts collapsed; the heading shows
how many of the 12 are on). A live estimate line under the
group rebuilds the actual context file through the same code
path as Download (~tokens / characters / messages / section
names), debounced, refreshed on any include or count change,
on panel open, on expanding the group, and on chat switch.

Pop-out: the panel header carries the same pop-out control the
Author's Note panel has. It follows the native convention
(upstream's .floating_panel_maximize / .floating_panel_close
icon classes and the .maximized geometry family) but is wired
by this extension: upstream's maximize click handler is a
delegated listener for core .drawer-content elements, and
this panel is not one. The SAME panel element gains/loses
.maximized, so every control's state (checkboxes, group
open/closed, mode, extra-request text, estimate) is preserved
by construction; the drawer block stays mirrored through the
shared settings. Mode persists across reloads (panelMode).
Center mode spends the room: two-column include grid, taller
template and extra-request fields.

Headers (defect fix, owner's screenshot): both custom panels
(Story Handoff, Consistent Story scene panel) now use the
native floating-panel header format — one row, title left,
plain upstream-styled glyphs (20px, 50% opacity, full on
hover) right-aligned in that row. The bordered menu_button
boxes that read as pasted-on custom chrome are gone; the
scene panel keeps its Edit notes button as the one labelled
action in the row.

Left-side exclusivity (defect fix): the panel is a left-side
surface and now follows the native rule — one left surface at
a time. Native top-bar drawers are exclusive by class
(doNavbarIconClick closes every .openDrawer and resets every
.openIcon before opening another; pinned drawers exempt).
Opening Story Handoff performs that same close-all first,
and a MutationObserver closes Story Handoff the moment any
native drawer gains .openDrawer. The Author's Note is the
exception in this build: it is NOT in the drawer class system
(its own module shows/hides #floatingPrompt by display). So
opening Handoff closes it through its own #ANClose button,
and its opening is detected two ways — an edge-triggered
observer on the note element (hidden-to-visible only, so the
note's own close fade never masquerades as an opening) and a
capture-phase click hook on its one opening action
(#option_toggle_AN), which is the deterministic signal when
CSS transitions stall in background/headless tabs. The wand
entry re-syncs through the same setPanelOpen path both ways.
The center pop-out is the same element, so no side copy is
ever left behind it.

Vector memory: NOT included. This build exposes no clean,
reliable source for a chat's vector-store insertions to
extensions; bolting on a scrape of the Vectors extension's
internals would be fragile. Skipped deliberately.

Verification: node suite for handoff-core covers every new
toggle removing exactly its section, the scenario/override
split, empty-input suppression, panel-mode/count helpers, and
help-text coverage. Live (headless Edge over CDP, throwaway
chat on the stock Seraphina card, removed afterwards): real
downloads contained exactly the checked sections — Author's
Note and Scenario proven with in-memory chat fixtures,
Example dialogues and System prompt proven with in-memory
chat overrides (Seraphina's card genuinely carries none of
those three fields, verified from the card data), toggling
off removed exactly those sections; the side/center round
trip preserved a changed checkbox, the group state, and
typed extra-request text in panel AND drawer; exclusivity
verified both directions over two full cycles (Author's Note
opens -> Handoff closes; Handoff opens -> note closes and
stays open; same for the center mode); screenshots at full
and half window of collapsed/expanded/center/drawer/scene
states reviewed, headers compared side-by-side with the
Author's Note header. Zero app console errors. Owner
settings restored from a pre-test snapshot and re-verified
after reload; his real chat untouched.


v1.2.2 (UI audit fix, 2026-12-04): the left panel no longer floats
8px off the top bar and screen edge as a rounded card — that
floating-card form read as a modal overlay, unlike every native
SillyTavern panel. It now docks flush under the top bar and flush
against the left edge, like a native .drawer-content
(top: var(--topBarBlockSize)), with the top-bar shadow, square
attached edges, and a width capped by the gutter beside the chat
column ((100dvw - var(--sheldWidth)) / 2, the native #movingDivs
math) so it cannot cover the chat at desktop widths. The panel
head is sticky (title + close stay reachable while scrolled) and
wheel scrolling is contained (overscroll-behavior) so it no longer
chains into the chat. At <=1000px (SillyTavern's own breakpoint,
where the chat goes full-width and native drawers overlay too) the
floating-card form returns. CSS only; no behaviour change.


v1.2.1 (owner's explicit rule, 2026-12-04): both templates now carry
a prominent hard rule — ALL speech and narration is for {{user}}
only, the one character he plays. The hosted AI must not speak for,
narrate for, or invent actions/reactions/thoughts for the other
character(s): no dialogue lines for them, no describing what they
do, say, or feel next. The reply stays inside {{user}}'s perspective
and ends where the other character can respond. (Both templates
already forbade writing other characters' dialogue/actions; v1.2.1
promotes it to a standalone, explicit rule, per his ask.) His live
saved templates were updated to the new defaults in the same pass.

v1.2.0 (owner's ask, 2026-12-04): the Polish prompt was rewritten.
What he pastes in Polish mode is GUIDANCE — a short note saying what
his next reply should contain and accomplish — not a finished draft,
and the old template ("change NOTHING, do not add details") made the
hosted AI echo his summary back almost verbatim and write weakly.
The new Polish default tells the AI to treat the note as direction:
build a full, vivid, first-person reply from it (real spoken
dialogue, sensory detail, body language, tone, internal feeling —
show, don't tell), rephrase/reorder/dramatize freely, keep every
beat, intention, and fact from the guidance and the context file,
and output only the reply. The "Write my reply" default gained the
same descriptive-richness instruction. The owner's live saved
templates in settings.json (which differed from the old defaults)
were updated to the new defaults in the same pass, with a backup —
so what he copies is the new text, not just what a reset would give.

Purpose: the owner roleplays locally, then continues in a hosted chat AI
and wants that AI to draft HIS next reply — written as his persona, in
first person — which he pastes back into SillyTavern. A second mode
instead builds a full reply from a short guidance note he wrote
himself (v1.2.0; it was a literal draft-polish before). The extension produces
exactly two artifacts and makes no API calls of its own:

1. **Copy prompt** — an instruction prompt on the clipboard, pasted into
   the hosted chat.
2. **Download context file** — one Markdown file to attach there, named
   `story-context-<character>.md`. The name is stable per character (no
   timestamps, no counters) so repeat downloads target the same file;
   whether the browser replaces or suffixes an existing download is the
   browser's own download setting — the extension always requests the
   identical name, which is the part it controls.

## Flow

1. Owner opens the chat locally, clicks **Copy prompt**, pastes into the
   hosted chat (in Polish mode he then pastes his guidance note after it).
2. Clicks **Download context file**, attaches the `.md` in the same
   hosted chat. The download is a plain programmatic anchor click
   (Blob + `URL.createObjectURL` + `a.download` = the stable
   filename) — no File System Access API, no save picker from the
   extension. The one thing no extension can override: if the
   browser's own "Ask where to save each file before downloading"
   setting is on, the browser shows its dialog for every download
   browser-wide; with it off (the owner's setup), the file lands in
   Downloads directly and the stable name replaces the previous
   export there.
3. The hosted AI reads the context and returns only the reply text,
   which the owner pastes back into SillyTavern.

## Placement (panel standard)

Settings live in the extensions settings drawer (left panel), as a
standard inline drawer block — no new UI surface. Every control carries
upstream's standard help icon (fa-circle-info at 50% opacity, `title`
tooltip). There is no editor/viewer popup: the prompt template is edited
in place in a textarea inside the block.

Quick access lives in the standard extensions (wand) menu beside the
chat input: the extension creates its own `sh_wand_container` inside
`#extensionsMenu` (the built-ins' per-extension container pattern from
the wandMenu template; third-party extensions create their container
the same way — AI Chat Helper's approach, with its bounded retry so
the entry cannot silently go missing). v1.0.0 put two entries there —
**Copy prompt** and **Download context file**. v1.1.0 (owner's ask,
2026-12-04) replaces them with ONE entry, **Show Story Handoff**,
whose label flips to **Hide Story Handoff** while the panel is open.

### The left panel (v1.1.0)

The single wand entry toggles a left-side panel holding the FULL
controls — the same markup (`controlsHtml()`), the same wiring
(`wireControls()`), and the same single settings object as the drawer
block. Every change on either surface writes the settings and mirrors
into the other via `syncControlsFromSettings()` (the field being
typed in is never overwritten), so the two surfaces cannot diverge.
The Copy prompt / Download context file buttons at the panel's bottom
call the exact handlers the drawer buttons call.

Surface choice, investigated before building: SillyTavern's built-in
left drawer (`#left-nav-panel`, which hosts the AI Response
Configuration / Text Completion presets) is a core-managed drawer —
its open/pin state and its content belong to the app's own
configuration, it has no per-extension persisted toggle, and opening
it would bury the handoff controls among core sections instead of
giving the extension its own panel. The built-in gallery popup is a
bottom-anchored sheet, which the owner explicitly did not want. So
the panel is a custom left overlay mirroring Consistent Story's scene
panel mechanics with the anchor flipped: fixed, top-anchored under
the top bar (`--topBarBlockSize`), left 8px, max-height stopping
above the send form (`--bottomFormBlockSize`), standard chrome vars
(`--SmartThemeBlurTintColor`, `--SmartThemeBorderColor`, blur),
z-index 3000, shown only by the `.open` class.

Header and closing: the panel header carries the **Story Handoff**
title and its own X close button (like the gallery's X). Closing via
the X, closing via the wand toggle, and disabling the extension all
funnel through the same state (`settings.panelOpen` + `setPanelOpen` /
`syncWandMenu`), so the wand label, the persisted state, and the
panel's visibility can never disagree. Behaviour rules, copied from
the scene panel standard: the panel NEVER opens itself; it toggles
only when the owner toggles it; open/closed persists across messages
and reloads exactly as he left it; the wand entry is visible only
while the extension is enabled — disabling hides the entry AND
closes an open panel (and clears the persisted open state, so
re-enabling never resurrects it). The pure state rules
(`panelToggleLabel`, `wandEntryVisible`, `panelVisible`) live in
`handoff-core.js` and are pinned by the node tests.

Fit: the block reuses the built-in block markup rhythm exactly
(inline-drawer chrome, padded inner body like Consistent Story's,
checkbox_label rows, menu_button rows, text_pole inputs), adds no
layout of its own beyond flex rows inside that body, and leaves Panel
Tweaks' column balancing to Panel Tweaks — it neither forces heights
nor opts out of the balancing. Textareas are width:100% of the padded
body, so they track the real drawer column (~384px).

## What's in the context file (in order)

1. Title + character name + export date.
2. **Character card** — description, personality, scenario, resolved by
   SillyTavern's own `getCharacterCardFields()` (macros substituted,
   per-chat scenario override honoured), so the hosted AI sees the same
   text generations see. *(Toggle: Include character card, default on.)*
3. **Persona** — current persona name + description, macros resolved
   via `substituteParams` (a description that leads with `{{user}}`
   exports with the persona's name in place). *(Toggle, default on.)*
4. **World info** — via `getSortedEntries()` from `world-info.js`
   (global + character + chat + persona lorebooks in the app's own
   order), filtered by the pure core: constant entries always, keyword
   entries when any primary key matches the exported transcript
   (substring by default; whole-word / case-sensitive honoured per
   entry or global setting; `/regex/` keys honoured). *(Toggle,
   default on.)*
5. **Consistent Story ledger** — when that extension has data for the
   chat: read from `chat_metadata.consistent_story`, the injected
   snapshot chosen by its own `baseSnapshotKey()`, state rebuilt by its
   own `reconstructState()` (delta storage resolves correctly), rendered
   by its own `renderState()` into the hot (current state) and cold
   (established facts) tiers. Absence or any shape drift reads as "no
   ledger", silently. *(Toggle, default on.)*
6. **Summary** — the Summarize extension's newest `extra.memory` across
   the chat. *(Toggle, default on.)*
7. **Transcript** — the last N messages (setting, default 50): visible
   messages only (system/hidden excluded), each with its currently
   selected swipe's text. The greeting is the first visible message and
   is included exactly when it falls inside the kept range. *(Toggle,
   default on.)*

The three toggles for card / persona / lorebook default ON because a
fresh hosted chat needs them; for follow-up exports in a hosted chat
that already has them, the owner unchecks them and sends a leaner file.
The status line records the last export's mode, message count,
approximate token count (~4 chars/token), and the section names
actually included.

## Modes and prompts

One mode select: **Write my reply** (default) or **Polish my draft**.
Each mode has its OWN editable template; one textarea shows the current
mode's text and switching modes saves/loads accordingly. Placeholders:
`{{char}}` (character name), `{{user}}` (persona name), `{{persona}}`
(persona description).

Default "Write my reply" template:

> You are helping continue a roleplay story. A story context file is attached to this chat — read the whole file first: it contains the character, my persona, the story so far, and the recent conversation.
>
> From now on, write my next reply for me. I play {{user}}. Write ONLY as {{user}}, in the first person ("I"), in my voice — match the tone and style of {{user}}'s previous replies in the transcript. Continue the scene naturally from the last message.
>
> Write a full, vivid reply, not a minimal one:
> - Be descriptive: bring in sensory detail (sight, sound, touch, smell where they fit), the environment and atmosphere, my body language and facial expressions, my tone of voice, and my internal feelings — show, don't tell.
> - Expand and enrich: the reply should be noticeably more fleshed-out than a bare statement of what I do or say, and at least as substantial as the other character's replies in the transcript. Do not write a short, flat, or summary-like reply.
>
> Rules:
> - Output only the reply text for {{user}} — no explanations, no commentary, no quotation marks around the whole reply, nothing else.
> - Never write dialogue, actions, or thoughts for any other character (including {{char}}).
> - Never break character, and never mention that you are an AI or that this is a roleplay.
> - Stay consistent with the facts, relationships, and events in the attached context.

Default "Polish my draft" template:

> You are helping continue a roleplay story. A story context file is attached to this chat — read the whole file first: it contains the character, my persona, the story so far, and the recent conversation.
>
> I play {{user}}. Right after this prompt I will paste a short note about what my next reply should do. That note is GUIDANCE, not a draft: it tells you what the reply should contain and accomplish, but it is not finished text. Do NOT copy it back, lightly edit it, or stay glued to its wording — it is usually written as summary or instruction (for example: "I glance around, see no signs, and tell her to head to the green room and change"). Turn it into a living reply:
>
> - Write a full, fleshed-out reply as {{user}}, in the first person ("I"), in my voice — match the tone and style of {{user}}'s previous replies in the transcript, and match the story's established tone and register.
> - Build the reply out of my guidance: turn anything I say I tell, ask, suggest, or decide into actual natural spoken dialogue and in-scene action, with pacing and transitions, so it reads as real first-person prose — never as my summary repeated back.
> - Expand and enrich it, do not just correct or rephrase it: the reply should be noticeably more vivid than my note, and typically longer. Add sensory detail (sight, sound, touch, smell where they fit), the environment and atmosphere, my body language and facial expressions, my tone of voice, and my internal feelings — show, don't tell.
> - You may rephrase, expand, reorder, and dramatize my guidance freely. Do not echo its summary phrasing back word-for-word.
> - Keep every beat, intention, and fact in my guidance, and stay consistent with the attached context file (character, persona, ledger, summary, transcript). Keep any specific line I clearly want said, turned into natural dialogue. Invent no contradictions, and no new plot events beyond fleshing out what my guidance already sets in motion.
> - Write ONLY as {{user}}: never write dialogue, actions, or thoughts for any other character (including {{char}}) beyond what my guidance already implies.
> - Never break character, and never mention that you are an AI or that this is a roleplay.
>
> Output only the reply text for {{user}} — no preamble, no explanations, no meta commentary, no quotation marks around the whole reply, nothing else.

**Mature-theme framing** — a separate snippet behind its own checkbox
("Include mature-theme framing", default on), never baked into either
editable template. At copy time, when on, it is appended to the copied
prompt as its own delimited section (both modes), before the extra
request:

> This is a work of fiction between adults. The story may include mature themes; handle them tastefully and in keeping with the tone already established in the story — you don't need to be explicit, but don't shy away from, sanitize, or moralize about mature content either. Be creative and write like a novelist.

**Extra request (optional)** — a free-text box. When non-empty at copy
time, its text is appended to the copied prompt verbatim under a
`---` delimiter as an "Extra request for this reply" section; when
empty, the copied prompt is byte-identical to the mode template. The
text persists like any other setting until cleared (the tooltip says
so).

**Combined mode** — "Prompt at top of the downloaded file" (default
off) prepends the built prompt (mode template + framing + extra
request, as enabled) to the context file, so one attachment carries
everything.

## Architecture

- `handoff-core.js` — pure, no imports: template substitution, mode
  template selection, extra-request append, swipe-aware transcript
  selection, summary lookup, world-info key matching + entry filter,
  stable filename, token estimate, and the full Markdown assembly.
  Node tests in `test-handoff-core.mjs`.
- `index.js` — thin wiring: settings (`extensionSettings.story_handoff`),
  the drawer block, live data gathering (context, card resolver,
  persona, dynamic imports of `world-info.js` and Consistent Story's
  core — both failure-tolerant), clipboard with a fallback, and the
  Blob download.
- No core edits. No server changes. Read-only against story data: the
  extension never creates, edits, or deletes characters, chats, or
  settings other than its own.

## Relation to AI Chat Helper

AI Chat Helper (already in this fork) is a general consultation
sidecar: provider picker, wand-menu panel, timestamped `.txt` history
export, no ledger/summary/world-info sections. Story Handoff is the
narrower, dedicated flow the owner asked for: drawer block, Markdown
context with card/persona/lorebook/ledger/summary sections and
per-section toggles, stable overwrite-friendly filename, and the two
first-person reply modes. Both coexist; neither replaces the other.

## Known limits

- Persona = the currently selected persona (`user_avatar`). A persona
  locked to a specific chat/character by connection rules is not
  resolved separately.
- World-info filtering approximates activation for export: recursive
  scanning, min-activation depth walks, and group scoring are not
  replicated — the export takes constants plus direct keyword hits on
  the exported transcript, which is the set a reader needs.
- Group chats: card fields resolve through the app's own resolver;
  the ledger read is skipped only if Consistent Story has no store
  for the chat.
- The token count is an estimate for sizing the attachment, not a
  tokenizer count.

## Gap analysis (2026-12-03, pre-ship)

Walked before calling the build done; each case is handled in code
and, where marked, pinned by a node test:

- **Empty chat / greeting-only chat** — transcript selection yields
  zero or one entries; the file still emits the conversation section
  ("(No messages yet.)") so its absence is never silent. *(tested)*
- **No persona set** — the persona name falls back to the app's own
  `name1` (never empty in practice); a persona with neither name nor
  description omits its section. *(tested)*
- **Group chat** — card fields resolve through the app's own
  group-aware resolver; the raw-card fallback tolerates a missing
  character record; ledger/summary/transcript read from the group
  chat's own data. Covered by code path, not live-tested (a live
  group test would mean creating group data on the owner's install).
- **Very long transcript vs N** — selection slices the last N before
  anything else runs; the world-info scan text is the exported
  transcript, so it is bounded by the same N. *(tested)*
- **Missing lorebook** — `getSortedEntries()` returning [] (or the
  import failing) omits the section. *(tested + live: the stock test
  chat has zero active entries and exports without the section)*
- **Consistent Story / Summarize absent** — both reads are
  failure-tolerant and read as "no data", omitting their sections;
  the Consistent Story import is dynamic so the extension loads and
  works with that extension removed entirely. *(tested + live)*
- **Clipboard denied** — see Bugs fixed, item 2.
- **Filename safety** — see Bugs fixed, item 3. *(tested)*
- **Settings migration** — missing keys are filled from defaults on
  every read, and stored values are type-normalized (mode enum,
  positive-integer count, string templates, boolean toggles), so a
  hand-edited or partially migrated settings object cannot reach the
  DOM or the prompt builder in a surprising shape.

## Bugs found & fixed (same pass)

1. **Stale textarea reads.** Template and extra-request text reach
   settings on `change` (blur); a copy/download issued in the same
   gesture could have used the previous text. Both button handlers
   (and the wand entries, which share them) now sync the live DOM
   values into settings first.
2. **Clipboard fallback never engaged on denial.** The first version
   tried the legacy textarea path only when the async Clipboard API
   was *absent*; a *rejection* (permission denied) went straight to
   the error toast. Now a rejection falls through to the
   textarea + execCommand path, its return value is checked, and the
   error toast appears only when both paths genuinely fail.
3. **Unbounded filename stem.** A very long character name produced
   an equally long download filename. The stem is now capped at 60
   characters (trailing dash re-trimmed), keeping the full filename
   far inside filesystem limits; path characters and separators were
   already collapsed by the sanitizer. *(tested)*
4. **Unnormalized settings interpolation.** The transcript count was
   interpolated into the block HTML straight from storage; the
   settings normalization above makes it a guaranteed integer (and
   the mode a guaranteed enum value) before any interpolation.

## Security

- **No network calls.** The extension contains no `fetch`, XHR, or
  WebSocket use; its only imports are the app context, `user_avatar`,
  and dynamic imports of two local modules (`world-info.js`,
  Consistent Story's core). Story data leaves the app only through
  the owner's own two explicit actions: the clipboard copy and the
  file download, both initiated by his click.
- **DOM safety.** No chat, card, persona, lorebook, ledger, or
  summary text is ever rendered into the extension's UI: the block's
  HTML is static markup plus settings values that are
  type-normalized before interpolation; the template and
  extra-request textareas are populated via `.value`; the status
  line is written with `textContent`. Help tooltips are static
  strings with attribute-escaped quotes. The exported Markdown is a
  downloaded file, never inserted into the page.
- **Persistence.** The only writes are the extension's own settings
  (`extensionSettings.story_handoff`, including the last-export
  record: mode, section names, message/token counts, filename — no
  story content — and, since v1.1.0, the panel's open/closed flag). It creates, edits, and deletes no characters,
  chats, or other extensions' data; the Consistent Story and
  Summarize reads are read-only.
- **Repo hygiene.** Test fixtures use invented names only; nothing
  from the owner's install appears in the code, tests, or this
  document. Pre-push checklist in `ai/SECURITY-CHECKS.md` applies as
  usual.

## Verification (2026-12-03)

- Node tests: `test-handoff-core.mjs` — all assertions pass (template
  substitution in both modes, mode selection + fallback, extra-request
  on/off + verbatim, swipe selection, hidden/empty exclusion, trimming
  + greeting range, filename stability, world-info matching incl.
  whole-word/case/regex keys, section order + toggles + graceful
  absence, combined mode, help-text coverage, and a guard that no
  hosted product is named in the defaults or help texts). All existing
  suites re-run green (Consistent Story 37/37, Ollama Sampler Compat,
  Panel Tweaks 8/8, AI Chat Helper 21, Auto Formatter 52, Continuity
  Suite modules).
- Live verification on the owner's install (headless Edge over CDP,
  fresh profiles, no server restart; server served v1.0.0): drawer
  block rendered at the real 378px column with 14 help icons, no
  overflow anywhere, textareas exactly the padded body width; wand
  menu carried both entries and its Copy produced the same prompt as
  the drawer button. Seeded throwaway chats on the two stock cards
  (deleted afterwards with their automatic backups, disk-verified;
  no character created or edited): on the default Assistant (whose
  card is genuinely empty — all fields length 0 in its PNG) the
  export correctly omitted the card section and included persona,
  ledger (planted checkpoint snapshot: scene, held item, fact, open
  thread all rendered), summary, and the 7 visible of 8 messages —
  selected swipe's text present, first swipe and the planted system
  message absent. On the stock Seraphina card the card section
  appeared with the card's real description text. A second export
  with persona/lorebook unchecked replaced the same filename and
  dropped exactly those sections; the status line tracked mode,
  message count, token estimate, and sections after each export.
  Mode switching round-tripped both templates losslessly; the
  copied prompt carried the persona's name (no placeholders left),
  the framing section, and the extra-request section (in that
  order) when set, and gained no extra-request section when the
  field was empty (its default state — placeholder hint only).
  Zero app console errors (only Edge's own extension/localization
  noise, present pre-fix too). Screenshots viewed:
  sh-drawer-block.png, sh-drawer-full.png, sh-wand-menu.png.
  Harsh critique of fit: the block keeps the panel's rhythm —
  checkbox rows with right-edge icons matching Consistent Story,
  the same status-row icon-first pattern, buttons at CS's exact
  two-across geometry; it is tall (805px expanded) by control count,
  and Panel Tweaks' balancing treats it as one weighed block, so
  the two-column arrangement is undisturbed. Two honest nits, both
  inherited from the established panel patterns and left: the
  framing checkbox sits with the prompt controls it modifies rather
  than in the include-toggle group, and section-header icons sit
  inline after their labels while row icons right-align (the same
  dual rhythm Consistent Story ships).

## Verification (2026-12-04, v1.1.0)

- Node tests: `test-handoff-core.mjs` — all assertions pass,
  including the new panel/wand state section (`panelToggleLabel`,
  `wandEntryVisible`, `panelVisible`: label flips, entry only while
  enabled, panel only while enabled AND left open, null-safe).
  Existing suites re-run green on the install (Consistent Story
  47/47, Panel Tweaks 8/8, Ollama Sampler Compat all assertions).
- Live verification on the owner's install (headless Edge over CDP,
  fresh profile, server restarted clean on v1.1.0; screenshots
  viewed): the wand menu carries exactly ONE Story Handoff entry,
  "Show Story Handoff", below Consistent Story's scene entry — the
  old Copy prompt / Download context file entries are gone. The
  entry opens the left panel (360px, top under the top bar, bottom
  stopping 3px above the send form) with the title + X header and
  all controls; the label flips to "Hide Story Handoff" and the
  state persists. The panel and Consistent Story's right-side scene
  panel were open simultaneously with no overlap. Toggling
  "Character card" in the panel mirrored instantly in the drawer
  block (and back). Closing via the X closed the panel, flipped the
  label back, and persisted closed; reopening and reloading the
  page restored the panel open. Disabling the extension in the
  drawer hid the wand entry, closed the open panel, and cleared the
  persisted open state; re-enabling restored the entry with the
  panel closed.
- Exports from the PANEL (throwaway stock-Assistant chat, removed
  afterwards with its automatic backup, disk-verified): Copy
  produced the full prompt (built-in template start, mature-theme
  framing, and the extra request typed into the panel, verbatim) —
  success toast matched. Download produced
  `story-context-assistant.md` whose only section was Transcript,
  exactly the checked includes for that chat (card/persona/lorebook
  unchecked in the owner's settings; ledger/summary absent for that
  chat and gracefully omitted); the status line updated identically
  in the panel and the drawer block. With no chat open, both panel
  buttons refuse with "Open a chat first.", as before. The owner's
  settings were restored after the pass (enabled, panel closed,
  no last-export record, his include choices untouched).
- One unrelated console error was seen on the very first fresh-
  profile load (`getBackgrounds` fetch, core code, immediately
  after the server restart); it did not recur on reload or in the
  export pass, and no Story Handoff errors appeared anywhere.

## v1.4.0 — native drawer migration + dependency-aware includes (2026-12-04)

Owner's question: why was this panel a custom overlay instead of
SillyTavern's built-in flow, and why did it not resize/lock into
the theme like the built-ins? Answer, from the code:

- The original reasoning (v1.1.0) was half right: the built-in
  LEFT drawer (#left-nav-panel) is one specific core panel (AI
  Response Configuration) whose content and open/pin state belong
  to core, so a third-party panel cannot live INSIDE it, and the
  only other ready-made surface (the gallery popup) is a bottom
  sheet the owner did not want. So the panel was built as a
  private fixed overlay that COPIED the native gutter formula,
  theme variables and header styling by hand.
- What that reasoning missed: core's drawer system is a reusable
  PATTERN, not that one panel. Any .drawer placed in
  #top-settings-holder with a .drawer-toggle and a
  .drawer-content.fillLeft gets core's geometry
  (width calc((100dvw - var(--sheldWidth) - 2px) / 2), full
  height, flush left), core's theme, and core's open/close
  behaviour — and core EXPORTS the toggle handler
  (doNavbarIconClick, public/script.js) for reuse; RossAscends-
  mods calls it the same way. Extensions are not limited to the
  one built-in drawer.
- v1.4.0 is that migration: #sh_panel is a native .fillLeft
  drawer. Deleted: the copied geometry, the hand-rolled
  close-all-other-drawers code, and the body-class
  MutationObserver that watched for native drawers. Core's
  doNavbarIconClick closes every other
  .openDrawer:not(.pinnedOpen) before opening one, so overlap
  with AI-config / world-info / character drawers is impossible
  by construction. Pop-out is core's own .inline-drawer-maximize
  delegated handler toggling .maximized (the v1.3.0 comment
  claimed it could not be reused because the overlay was not a
  .drawer-content — true then, and the actual fix was becoming
  one). A pin checkbox (core's pattern, restated CSS because
  core's pin styles are ID-locked to the native pins) sets
  .pinnedOpen, exempting the drawer from the close-all.
- What the native flow CANNOT do: stack two left surfaces one
  below the other. .fillLeft drawers are full-height and
  identically positioned per side, and the toggle logic is
  one-at-a-time by design — stacking below does not exist
  upstream. The pin is the native answer to "keep it open".
- The one deliberate deviation that remains: the Author's Note.
  It is NOT a drawer in this build — #floatingPrompt is a
  movable floating panel with its own show/hide module, outside
  the class system — so core exclusivity never sees it. The
  owner's confirmed behaviour (note open → open Handoff → note
  closes, and vice versa) is kept with two small hooks on the
  note only: opening the drawer clicks the note's own #ANClose;
  the note showing itself (edge-triggered observer + the
  #option_toggle_AN click hook) closes the drawer through the
  native toggle.
- State: panelOpen/panelMode are now SYNCED FROM the drawer's
  real classes via a class observer (however it was opened or
  closed — icon, wand, exclusivity, pin), never the other way
  round. panelPinned is new and persisted the same way.

Dependency-aware includes (same release, owner's audit ask):
- Before: the "Consistent Story ledger" include read
  chatMetadata snapshots without checking whether Consistent
  Story was enabled — with the extension disabled it silently
  exported STALE leftover snapshots as current, and with no data
  the section (like every empty include) was silently omitted
  from the file; the last-export line and the estimate named
  only the sections present. The "Story summary" include had
  the same silent-omission behaviour when Summarize was off.
- Now: the ledger and summary checkboxes consult their owning
  extension (findExtension for the app-level disabled list, plus
  Consistent Story's own enabled setting). Unavailable →
  checkbox disabled (saved on/off state untouched), label
  dimmed, and a reason line under it ("Consistent Story is
  disabled — turn it on in Manage Extensions to export its
  ledger."). gatherLedger refuses to read snapshots while the
  dependency is off.
- The export itself is explicit: buildContextFile collects every
  checked-but-empty include into a `missing` list and appends a
  "# Requested but not included" section to the context file
  naming each with its reason (dependency reason when supplied,
  else "no data in this chat."). The panel's last-export line
  and the estimate append "Requested but no data: …" likewise.
  Core tests pin all of this.

## v1.6.0 — native left drawer restored (2026-12-04)

The v1.5.0 move of the panel into the extensions drawer put it in
the wrong place (the owner's design: Story Handoff LEFT, Consistent
Story RIGHT). The v1.4.0 native drawer construction is restored
from the 2249 backup (fillLeft, pin, side/center pop-out, Author's
Note hooks, drawer-state sync). The legitimate v1.5.0 complaint —
a book icon in the top bar — is solved inside the restore: the
.drawer-toggle stays in the DOM for core's doNavbarIconClick but
is display:none; the wand entry drives it. The v1.5.1 spellcheck
fix is kept (the controls template is shared by both surfaces).

## Mobile (v1.6.1)

The v1.6.0 verification was desktop-only (1570px viewport) and
mobile was never rendered — the gap the owner hit. Core's mobile
stylesheet (public/css/mobile-styles.css, max-width: 1000px)
gives its own side panels their mobile geometry BY ID
(#left-nav-panel, #right-nav-panel, #floatingPrompt, #cfgConfig,
#logprobsViewer): width 100dvw, height calc(100dvh - 45px),
top var(--topBarBlockSize), border-radius 0 0 20px 20px, blur x2.
This drawer is not in that list, and the desktop .fillLeft
height:100% does not resolve to a usable height in the mobile
layout: measured at 390x844 the open panel was 390x100 — the
100px min-height sliver — vs the native panels' 390x799; the
"Include in the context file" heading was sliced mid-glyph.
Fix (style.css only): a max-width:1000px block restating core's
own mobile rule for #sh_panel (the ID rule also wins over the
.maximized center-mode width if the panel was left maximized
from desktop; core already hides the maximize control itself on
mobile), plus the pin hidden on mobile exactly as core hides
the native pins. Desktop docking is byte-identical in behavior.
Verified at 390x844 (CDP device emulation) before/after, with
desktop geometry re-verified in the same pass.

## v1.6.2 (2026-12-05) — export caps + narrow-band content fix

- G7: gatherLedger rendered the exported ledger with
  renderState's DEFAULT caps (2000/1200, no scene line) while
  Consistent Story injects with the owner's configured
  hotMaxChars/coldMaxChars and scene-line choice — once the
  owner changed those settings, the handoff file silently
  stopped matching what the model actually sees. The export now
  reads Consistent Story's settings and renders identically.
- Responsive (same day's width sweep): just above the 1000px
  breakpoint the native left drawer is the 249px screen gutter.
  The button rows' nowrap labels overflowed that panel —
  "Download context file" clipped mid-word, the Reset button
  cut off, and the include heading's "N of 12 on" count clipped.
  The rows now wrap (buttons stack full-width in the gutter
  band), labels may wrap, the heading title ellipsizes and the
  count stays whole. Rendering is unchanged at mobile
  full-width and normal desktop widths, where nothing wraps.
- Wand label (owner's request, 2026-12-05): the wand entry now
  reads "Show AI Story Helper" / "Hide AI Story Helper" and
  the panel header "AI Story Helper" (was "Story Handoff") —
  the feature assists an external AI rather than handing the
  story off outright. Labels only; the extension's internal
  name, folder and data keys are unchanged.
- Click-away persistence (owner's explicit preference,
  2026-12-05): core autocloses any UNPINNED drawer on an
  outside click, so panelPinned now defaults to true — the
  panel stays active until the owner closes it himself,
  exactly like a pinned native panel; unpinning restores
  core's autoclose by his own explicit act. The deliberate
  Author's Note exclusivity is unchanged: that is another
  panel opening, not a click-away.

## v1.7.0 (2026-12-05) — per-item include Preview + panel close X

- Per-item Preview (owner's request): every include checkbox
  row gains a Preview button. It opens core's centered pop-up
  (DISPLAY type — core hides the bottom button row and shows
  its own close X top-right; `wide`, so not full-screen on
  desktop and near-full-width on mobile) titled with the
  section's name. The content is NOT a re-render:
  buildContextFile now returns `sectionTexts`, the exact part
  strings it joined into the exported markdown, keyed by
  include key; the preview runs a fresh
  buildCurrentFile({ allIncludes: true }) and shows that
  section's part — same caps, same ledger render (G7 path),
  same truncation as the next Download. A section with no
  content says so plainly (with the missing reason when one is
  known); a section whose checkbox is off is labelled off, so
  the preview is never mistaken for what will be included.
  Read-only: the build never writes settings or chat data.
- Close X (owner's live report: "the story handoff is missing
  the close button"): the panel head row never had a close
  element — the only close paths were the wand entry and the
  hidden drawer toggle, and on mobile (pin and popout hidden)
  the head row showed no control at all. Classified (b)
  latent defect: the markup never contained the element; it
  was not a CSS hide. The header now follows the native
  Author's Note pattern — title left, controls top-right
  (pin, maximize, close X last) — with core's own
  .floating_panel_close glyph, wired to setPanelOpen(false).
  Present and functional in docked, maximized and mobile
  states; the UI regression suite's `headers` group pins it.
- Wand-label discrepancy (owner's screenshot, same day): his
  live wand menu still showed the OLD labels ("Hide scene
  panel", "Show Story Handoff") after the rename shipped.
  Verified against the running server: the served JS for both
  extensions contains ONLY the new labels (and, after this
  pass, the preview code) — the old strings survive only in
  DESIGN.md history and _backups. His browser was running
  stale cached extension JS; the fix on his side is Panel
  Tweaks' "Clear SillyTavern cache & reload" button.

## v1.8.0 (2026-12-08) — transcript quick-pick

- Owner's request: the plain "Transcript messages" number box
  is replaced by a transcript quick-pick in an indented
  sub-panel directly under the Transcript checkbox, visible
  only while Transcript is on: pills 1 / 2 / 4 / 8 / All plus a
  small Custom number box (secondary). Fresh default drops
  from 50 to 2; the owner's live saved setting was set to 2
  the same day.
- ONE stored setting, as before: both controls write
  transcriptCount, and the shown selection is DERIVED from it
  (core: normalizeTranscriptCount / transcriptSelection /
  transcriptQuickPickHtml, all unit-tested). All is stored as
  0 — selectTranscript already treated 0 as "no trim", so no
  parallel state and no migration. A preset value highlights
  its pill and leaves the Custom box empty; any other value is
  a Custom value (no pill lit). A pill click blurs the Custom
  box first, or the sync's never-overwrite-the-focused-field
  guard would leave the old Custom value visible (found in the
  first live pass, fixed same pass).
- Estimate, per-item Preview and Download/Copy already flow
  through transcriptCount via gatherExport, so all three
  follow the pick with no other change. Verified live at
  1920x1080, 960x1080, 390x844 and 1024px: pill 8 → estimate 8
  messages, All → 15 (whole test chat), Custom 50 → 15, pill
  2 → 2, Preview at 2 shows exactly 2 transcript messages;
  sub-panel hidden at every size while Transcript is off; no
  horizontal overflow at any size; pills 40x32px tap targets
  at phone size.

## Cache-busting rule (2026-12-05, owner's hard-reset requirement)

Every change to this extension MUST ship with a manifest version
bump: the manifest `js`/`css` fields and every internal `./`
import in index.js carry `?v=<version>` stamps, so the bump
changes every asset URL and no cache can serve stale code. The UI
regression suite (in Consistent Story) asserts the stamps for all
three custom extensions. Full mechanism + audit: the Tools
extension's DESIGN.md, v2.1.0 section.
