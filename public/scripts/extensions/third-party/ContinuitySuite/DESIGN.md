# Continuity Suite — design note (v1.0.5, 2026-11-25)

One extension, four stability tools. The user asked for one super
extension; the earlier consolidation report said don't merge (failure
isolation, rewrite risk). This design takes the merge order while
keeping the isolation: nothing was rewritten, each tool stays in its
own files and loads separately.

## What merged, what did not

Merged whole, code unchanged except a one-level import re-point:
- Grounding Checker 1.1.0 — post-generation check, regenerate once
  (modules/grounding/)
- Scene Anchor 2.7.2 — state/clothing/object tracking + injection
  (modules/scene/)
- Harsh Critic 1.5.2 — left-panel critique, display only
  (modules/critic/)
- Story Chat 1.0.1 — /chat Q&A with the story's own model
  (modules/story/)

NOT merged, on purpose: AI Chat Helper (the generic external-AI
copy-paste helper, formerly GeminiChat). It is not a stability tool
and the user asked for it to stay its own simple helper.

Nothing was dropped. If a piece could not merge safely it would be
listed here — there is no such piece.

## How the merge works

- One manifest (display_name "Continuity Suite", loading_order 99),
  one `index.js` bootstrap, one `continuity-suite.css` (the four
  stylesheets concatenated; all selectors are prefixed, no collisions;
  each module keeps its yellow settings-header rule, plus a new one
  for the suite block itself).
- The bootstrap loads each module with a dynamic `import()` inside
  its own try/catch, then calls its `init()`. If one module fails to
  load or throws during init, the other three still load, and the
  suite settings block shows which one failed (full error in the
  browser console).
- Settings live under each module's original key (groundingChecker,
  sceneAnchor, harshCritic, storyChat), so saved settings survive the
  merge. Each module keeps its own settings block and on/off switch
  below the suite intro block. No settings were renamed, no prompts
  changed, no event wiring changed.
- The only code edits in the moved files are the SillyTavern import
  paths (one folder deeper: `../../../extensions.js` →
  `../../../../extensions.js`, same for `script.js`,
  `slash-commands/*`, `authors-note.js`). Core files are untouched.

## Self-review (harsh critic, applied to this merge)

1. Dynamic import is the one unverified mechanism. Static relative
   imports already work in ST's loader, and dynamic import resolves
   the same way, but it has not been proven in this loader until the
   live UI check. If it fails, the fallback is a bootstrap with four
   static imports (loses per-module isolation, still one extension).
   Rollback is removing the suite folder and restoring the four
   folders from backup — see below.
2. The four old folders MUST be removed after the suite is verified
   loading. Leaving them means every listener, review, extraction
   and /chat registration runs twice, and Grounding Checker would
   swipe twice. This is the most dangerous step in the whole job.
3. Harsh Critic and Scene Anchor each cost one quiet model call per
   new reply/view; Grounding Checker costs none (deterministic).
   The merge changes no call counts — it only changes packaging.
   Total extra cost per reply is unchanged from the four separate
   extensions.
4. Grounding Checker v1.1 changed one v1.0 behaviour on purpose:
   the quoted-span check now only fires for quotes presented as
   recalled text (recall marker or past-speech verb in the sentence).
   Plain new dialogue no longer flags. This is what makes the
   checker usable as an auto-regenerator instead of a noise machine.
5. Scene Anchor v2.7.2 rejects a scene whose Character state / Key
   objects name a garment or object that is not in the chat. The
   retry prompt now tells the extractor to reuse exact transcript
   wording for those fields too, not just Location.

## Rollback

Backup of the pre-merge state:
`~/st-extension-backups/2026-11-25-continuity-suite/third-party-before/`
(whole third-party folder, incl. AIChatHelper 1.14.0, Grounding
Checker 1.1.0, Scene Anchor 2.7.2). To roll back: stop ST, delete
`third-party/ContinuitySuite`, restore the four folders from the
backup, restart ST.

## Verification status

- `node --check` on all 9 suite JS files: pass.
- Core unit tests from the new paths: Grounding Checker 11/11,
  Scene Anchor 5/5, AI Chat Helper 10/10 (untouched by the merge).
- Live UI check (suite block, four module blocks, wand entries,
  /chat command, Abby re-test): NOT done by this agent — needs a
  live browser session; handed to the parent agent.

## Fix 1.0.1 (2026-11-25, after live UI check found all four "Failed to load")

Root cause: the import re-point added only one `../` to every import,
but the move was two folders deeper, and the two SillyTavern targets sit
in different places. `script.js` lives at `public/script.js` (4 ups
standalone, 5 ups merged — the +1 landed correctly). `extensions.js`,
`authors-note.js` and `slash-commands/*` live at `public/scripts/`
(3 ups standalone, 5 ups merged — the +1 left them one short). Every
module imported `../../../../extensions.js`, which resolves to
`public/scripts/extensions/extensions.js` — a file that does not exist —
so all four dynamic imports failed at module evaluation, before any
`init()` ran. That is why all four rows said "Failed to load" at once:
one shared wrong path, not four separate bugs. `node --check` could not
catch it (it only parses syntax); the live UI check did.

Fix: `extensions.js`, `authors-note.js`, `slash-commands/*` imports now
use `../../../../../` (5 ups). Verified by path resolution against the
live tree plus `node --check` on all five changed JS files.

Second bug, same check: the suite block and the Grounding Checker block
used a plain `<h4>` header, but the yellow rule targets
`.inline-drawer-header`, so neither could ever show the yellow bar or a
chevron. Both blocks now use the standard
`.inline-drawer > .inline-drawer-toggle.inline-drawer-header` pattern
(the other three modules already did). Grounding Checker's rule was
already in the CSS; the suite's was too.

## Fix 1.0.2 (2026-11-25, after browser diagnosis 8:13-8:18 PM EST found all four still "Failed to load")

Root cause, missed by the 1.0.1 fix: `script.js` lives at `public/script.js`,
which is 6 ups from `modules/<name>/`, not 5. Standalone it was 4 ups;
the merge is two folders deeper, so it needed +2, but 1.0.1 only added +1
(the DESIGN note above wrongly says "5 ups merged — the +1 landed
correctly"). All four modules imported `../../../../../script.js`, which
resolves to `public/scripts/script.js` — a file that does not exist — so
all four dynamic imports failed at module evaluation, same symptom as
1.0.1, one shared wrong path. The `extensions.js`, `authors-note.js` and
`slash-commands/*` imports at 5 ups were correct and are unchanged.

Fix: all four `modules/*/index.js` now import `script.js` with
`../../../../../../` (6 ups). Verified by path resolution against the
live tree (regex extension at `public/scripts/extensions/regex/` uses
`../../../script.js`, 3 ups to `public/`, as reference) plus `node --check`
on all JS files. Manifest and suite header/log aligned to 1.0.2.

Note on the 8:13 PM diagnosis claim that `grounding-core-v1.1.js` and
`critic-core-v1.4.js` were missing (404): no such filenames exist. The
modules import `./grounding-core-v110.js` and `./critic-core-v14.js`,
and both files were present on the 4090 disk with md5s matching the work
copy. The 1.0.2 deploy re-ships them unchanged as part of the full
consistent set; server-side fetches after restart must confirm they load.

## Fix 1.0.3 (2026-11-25, live screenshot: 3 of 4 Loaded, Grounding Checker still "Failed to load")

Correction to the 8:13 PM diagnosis: `grounding-core-v1.1.js` was never
missing. No file by that name exists anywhere; the module imports
`./grounding-core-v110.js`, which was on the 4090 disk all along (md5
dcba332044a317936d7f89869f31e48a) and served HTTP 200 in the 1.0.2
verification. The live failure was in the module itself.

Root cause: `modules/grounding/index.js` used five identifiers that were
never defined anywhere — `getSettings`, `checkedKeys`, `feedbackFor`,
`regenAttempts`, `initialized`. `init()` threw `ReferenceError:
initialized is not defined` on its first line, so the module never
loaded. The standalone Grounding Checker v1.1.0 has the identical hole
(the state block was lost in an earlier edit), so this module never ran
anywhere, standalone or merged — the 1.0.0/1.0.1 "Failed to load" rows
were this bug plus the bad `script.js` import, not a missing core file.
Proven in a Node harness with stubbed SillyTavern: the other three
modules initialized, Grounding threw the ReferenceError.

Fix: restored the missing state block (`initialized`, `checkedKeys`,
`feedbackFor`, `regenAttempts`, `getSettings` merging DEFAULTS, same
pattern as Harsh Critic). Also in this fix: the character + user names
are now part of the allowed sources, so the hardcoded other-cards
names (`hana`, `mizuki`, `seraphina`) were removed from IGNORE_NAMES;
and the flag toast now uses `escapeHtml: true` because the flag list
quotes model output, which must never render as HTML.

## Fix 1.0.4 (2026-11-25, live cloud-browser check 8:37 PM EST found Grounding Checker still "Failed to load" on 1.0.3)

Root cause is stale cache, not code: the 1.0.3 code is proven correct.
A fresh headless Edge profile on the 4090 against localhost:8000 showed
all four rows Loaded, the grounding module imported and initialized
cleanly in the live page (IMPORT-OK, INIT-OK), zero exceptions, zero
failed requests, and the served files match the deployed 1.0.3 md5s.
The failing check ran 2 minutes after the 1.0.3 deploy in a browser
environment that had previously loaded 1.0.1/1.0.2, and it saw a fresh
manifest (1.0.3) but a stale grounding module (1.0.2 behaviour: 3
Loaded, Grounding Failed). Verified in the ST source that this can
happen: the extension loader builds plain URLs with no cache-buster
(`public/scripts/extensions.js`: `await import(url)` with
`` `/scripts/extensions/${name}/${manifest.js}` ``, and the suite's own
dynamic imports were plain relative paths). Express serves `public/`
with `max-age=0` + ETag, so a normal reload revalidates, but a
dynamically imported module can be served stale from browser or
Cloudflare edge cache with no invalidation on deploy.

Fix: every suite-owned JS URL now carries a version query so each
release fetches fresh files — manifest `js` is `index.js?v=1.0.4`
(the `js` field is used only for URL building, verified by grep),
the suite loader imports modules as `` `${m.file}?v=${VERSION}` ``,
and each module imports its core file with `?v=1.0.4`. ST core imports
(`script.js`, `extensions.js`, `authors-note.js`, `slash-commands/*`)
are unchanged — they only change with ST itself. Rule going forward:
bump VERSION in the suite loader and the `?v=` queries on every
release; the manifest version and the query must match.

## Fix 1.0.5 (2026-11-25, user screenshot 21:26 EST: four separate bars)

Root cause: the merge moved the code into one folder but each module
still appended its own settings block (with its own yellow header and
paragraphs) to #extensions_settings. The drawer therefore showed five
bars — Continuity Suite plus Grounding Checker, Scene Anchor, Harsh
Critic, Story Chat — and the Suite looked pointless. The standalone
extension folders were already removed from the live install (verified
2026-11-26: live third-party/ holds only AIChatHelper, AutoFormatter,
ContinuitySuite), so the separate bars were the modules' own blocks,
not leftover extensions.

Redesign (compact, one line per tool, no paragraphs in the main view):
- One Continuity Suite bar (yellow header kept). Inside: four rows,
  each toggle checkbox + name + status pill (Loaded / Off / Failed) +
  Details + "?" — nothing else. One tiny version line at the bottom.
- Details expands that tool's controls inline inside the Suite
  (expandable sub-panel, collapsed by default). Controls are the same
  ones as before, same element ids and handlers: Grounding mode
  select; Scene Anchor open/update/clear + status; Harsh Critic
  auto-review + show panel/review now + status; Story Chat open/clear
  + status. The row toggle owns on/off: each module exports
  isEnabled()/setEnabled() replicating its old checkbox handler's
  side effects (scene applyScene + schedule, critic panel sync +
  schedule, story wand + status). The critic's "Show / hide panel"
  button only shows/hides the left panel (see Fix 1.0.6 — it used to
  toggle enabled, which was a bug).
- "?" opens a standard SillyTavern pop-up (callGenericPopup,
  POPUP_TYPE.TEXT from public/scripts/popup.js — the pattern official
  extensions like Regex, Gallery and Expressions use) with a short
  explanation. The long <small> paragraphs were removed from the
  drawer entirely; their content now lives only in those pop-ups.
- The modules' floating panels are untouched (Scene Anchor panel,
  Harsh Critic left panel, Story Chat overlay, wand entries) — they
  are not drawer bars.
- No behaviour change otherwise: same settings keys, same prompts,
  same event wiring, no extra model calls, same per-module isolation
  (dynamic import + try/catch per module). Version bumped to 1.0.5
  everywhere (manifest, suite VERSION, module ?v= queries, core
  ?v= queries) per the cache-busting rule from 1.0.4.
- Dead CSS removed: the four per-module yellow-header rules and the
  per-module drawer flex/button rules (retargeted at .cs_detail).

## Fix 1.0.6 (2026-11-26, live browser check Nov 25, 9:36-9:38 PM EST)

Failures: (1) each module row wrapped to 3-4 lines in the drawer —
checkbox alone, then name + Loaded, then Details alone, then ? alone;
(2) detail buttons wrapped ("Open Scene Anchor panel" 3 lines,
"Show / hide panel" 4 lines) and Story Chat's buttons were cut off at
the drawer viewport bottom; (3) Harsh Critic "Show / hide panel"
flipped the module toggle — first click hid the panel AND changed the
module from Loaded to Off.

Root causes: (1) the row's minimum content width exceeded the narrow
drawer column (#extensions_settings is a flex column; the drawer shows
two side-by-side columns, so each row gets ~half the drawer width) and
the name's default min-width:auto refused to shrink. (2) detail
buttons sat side-by-side at flex 1 1 130px with white-space:normal, so
in a narrow column each button was ~130px wide and its label wrapped.
(3) the host-mode Show/hide handler called setEnabled(!isEnabled())
and then dispatched a change event on the suite row toggle.

Fixes: rows are explicit nowrap (scoped #continuity_suite_settings,
!important) with min-width:0 on the name (ellipsizes) and fixed-size
controls; row buttons width:auto !important so no core .menu_button
width rule can stretch them to a full line; detail buttons stack one
per line, nowrap, full width, ellipsis; Grounding label+select row
keeps wrapping with a max-width select. Critic Show/hide now only
flips a session-only panelHidden flag; syncPanelVisibility shows the
panel only when enabled AND not hidden, and updates the button label
(Show panel / Hide panel, neutral "Show / hide panel" when disabled).
Same fix in the standalone-fallback branch. No behaviour change
otherwise; version bumped to 1.0.6 everywhere per the cache-busting
rule.

## Fix 1.0.7 (2026-11-26, user ask: replace "?" with a standard info icon)

The "?" help button on each module row is now a standard info icon — a
lowercase "i" in a circle. Same button (same id, title, aria-label,
click handler, pop-up), only the glyph changed: the button content is
now `<span class="st_info_icon">i</span>`, styled as an 18px CSS circle
with a 1.5px border (not a font glyph, so it renders identically
everywhere). The same `.st_info_icon` rule and markup are used by AI
Chat Helper 2.0.1 and Auto Formatter 1.7.3, so all three custom
extensions share one info control. Version bumped to 1.0.7 everywhere
(manifest, suite VERSION, module core ?v= queries) per the
cache-busting rule.

## Release gate (banked 2026-11-26, after 1.0.5 shipped without a UI review)

1.0.5 passed its jsdom harness but failed the live check: rows wrapped to
3-4 lines, buttons wrapped and were cut off, and Critic Show/hide flipped
the module off. The harness cannot see wrapping. Rule from now on: no
Suite release is called done without a REAL browser screenshot at drawer
width showing the rows — one yellow bar, four rows each on one line
(toggle + name + status pill + Details + info icon), Details expanded for at
least one module with its buttons on one line each, info pop-up open, and
Critic Show/hide clicked twice with the toggle still on and status still
Loaded. Measurements (row heights, child tops) plus the screenshots are
the proof; harness pass alone is not. The check runs in a fresh headless
Edge profile on the 4090 against localhost:8000 (scripts:
~/workspace/sillytavern/cs106-cdp.py + cs106-launch.ps1), never in the
cloud browser while an Abby test is running, and never with an ST restart
while a test is running.

## Fix 1.0.8 (2026-11-26, swipe isolation + Scene Anchor two-version anchor)

The user's spec: Scene Anchor anchors ONLY the scene BEFORE the latest reply;
store two versions (pre-reply and post-generation); on a swipe the new
generation anchors to the PRE-swipe version, shared from before, so the
swiped-away attempt cannot contaminate the new swipe. Full anchor run
ONLY on a genuinely new turn (new message from the user/another person
after the reply); consecutive character generations with no new input are
a swipe — reuse the older anchor, never re-derive.

What the investigation found (live code + the real Abby chat,
2026-11-25, 5 msgs, first reply at 11 swipes):
- Scene Anchor was NOT missing: the standalone extension is gone, but its
  logic lives on as ContinuitySuite/modules/scene (v2.7.1, enabled live).
  Do NOT reinstall the standalone — same EXT_ID/settings keys, it would
  duplicate and fight the suite module. The audit's "missing" line and the
  EXPERT-REFERENCE drift note are wrong on this point.
- The v2.7.1 rewind existed but almost never fired with a scene: it looks
  up the pre-reply window in the per-view cache, which is almost never
  populated (the send-time derivation usually waits for generation idle
  and then keys on the post-reply window). Proven on the real Abby chat
  with the real key function: pre-reply window NOT cached, stored text
  belongs to another view, current view stale+suspended (its forced
  update failed: "model call failed") — a swipe right now would have
  anchored to NOTHING. Contamination via the rewind itself was impossible
  (both its branches return pre-scenes), but the pre-scene was lost.
- Grounding Checker had three real cross-swipe leaks (live, mode auto):
  correction keyed by message not swipe (flipping to a clean swipe left
  the discarded swipe's correction in the prompt), no MESSAGE_SWIPED
  handler, and the 1s auto-regen timer never re-checked the flagged
  swipe was still active (could pile an unwanted swipe onto the user's
  manual one). Its poisoned-source mark was also per-message, so a clean
  swipe's text could never be a source.
- Harsh Critic was already well isolated (per-swipe key incl. swipe_id +
  text, mid-flight view guard, v1.5.1 legacy-fallback fix) except one
  display leak: a swipe to an unreviewed combination left the previous
  swipe's critique on screen until the new review landed.
- AutoFormatter was already swipe-safe (cache key incl. swipe_id,
  stale-target checks incl. swipe_id, undo checks swipe_id, intercept
  cancellation tokens). AIChatHelper's cache was fixed in v1.13.1
  (content hash, not chatId+length). Story Chat touches no swipes.

Changes in 1.0.8 (all in ContinuitySuite; version bumped everywhere per
the cache-busting rule, manifest + suite VERSION + scene-core ?v=):
- Scene Anchor v2.8 (modules/scene/index.js + scene-core-v26.js):
  `scene_anchor_prev` ({key, text}) stores version (1), captured at
  GENERATION_STARTED for every non-swipe generation, for the window as it
  stood then; `scene_anchor_last_turn` (userTurnKey) records what the last
  derivation covered. Rewind consults the pre-window cache, then the
  stored v1 (key must match the pre-window), then the stored text only
  when it belongs to the pre-window. updateScene derives ONLY on a new
  turn (manual / re-enable / chat-opened-with-no-scene bypass); a swipe
  skips derivation and keeps the stale mark, and applyScene now injects
  v1 for a stale view instead of nothing. A manual Use-ON for a stale
  view also resolves to v1, never the stored text. The panel textarea
  shows the view's effective scene and the Use box shows effective use.
  Tests: modules/scene/test-scene-core-v26.mjs, 49 checks, node.
- Grounding Checker v1.1.1 (modules/grounding/index.js): correction is
  one slot owned by {chatId, mesId, swipeId}; MESSAGE_SWIPED and
  MESSAGE_SWIPE_DELETED clear it when the flagged swipe is no longer
  active; the auto-regen timer re-checks swipe_id + text hash before
  swiping; the poisoned-source mark is per swipe (old boolean saves keep
  the old all-swipes behaviour). One-regen-per-message cap unchanged.
- Harsh Critic v1.5.3 (modules/critic/index.js): a swipe to an
  unreviewed combination now clears the panel to the empty state first
  (renderReview on cache miss) instead of showing the old critique.
- Not changed: AutoFormatter, AIChatHelper, Story Chat (verified
  swipe-safe already); core SillyTavern files (untouched).

Live verification still needed (browser, after reload — extension JS is
cached, the ST tab must be reloaded): swipe Abby's latest reply, confirm
the Scene Anchor status says the older anchor is kept with no model call,
flip between the swipes and confirm each keeps its own scene, and confirm
no extra swipe appears after a Grounding Checker flag + manual swipe.
The Abby chat's current view is stale+suspended (failed model call) —
"Update scene now" or a new user turn recovers it; that state predates
1.0.8 and is not caused by it.

## Fix 1.0.11 (2026-11-26, Track C UI testing — Invention Detector detail button)

Live headless-Edge check (fresh profile, 1280px and 360px): the
Invention Detector's "Check the latest reply now" button rendered as a
54px-wide column with its label wrapped over five lines ("Check / the /
latest / reply / now"), 108px tall, in the drawer at both widths. The
other four modules' detail buttons are full-width one-liners.

Root cause: the button sits alone in a `.flex-container` with no
stacking rule. Core `.menu_button` widths resolve to `min-content` in
that row, so the button shrinks to its longest word ("Check", ~54px).
The 1.0.6 stacked one-line recipe covered Scene, Critic and Story
(and Grounding's label+select keeps wrapping) — the Invention
Detector, added in 1.0.9, never got a rule.

Fix (continuity-suite.css only): the same two 1.0.6 rules scoped to
`#cs_detail_invention` — flex-container column, nowrap, stretch;
button flex none, width 100%, nowrap, ellipsis. No markup, behaviour,
or settings change. Verified live in the test browser before the
edit: injecting the rule made the button 315px × 34px at 360px and
292px × 34px at 1280px (half-width drawer column), one line each.
Version bumped to 1.0.11 everywhere per the cache-busting rule
(manifest, suite VERSION, module core ?v= queries).

## Fix 1.0.10 (2026-11-26, Track D guard + Track G Invention Detector false positives)

### A. Scene Anchor quiet-generation guard (Track D)

The problem (Track D verification, 2026-11-26): the GENERATION_STARTED
handler in Scene Anchor v2.8.1 records the "pre-reply" anchor for ANY
non-swipe/regenerate/continue generation type — including 'quiet' and
'impersonate'. `generateQuietPrompt` (used by Summarize and by the
expressions / memory extensions) fires a real 'quiet' GENERATION_STARTED.
If one fires between a reply landing and a swipe, it overwrites the good
pre-reply prev with the POST-reply window key, and the swipe's rewind
(computeRewindText key-mismatch) falls back to the usually-empty
pre-window cache — the swipe anchors to nothing. `generateRaw` does NOT
emit GENERATION_STARTED (verified in public/script.js), so scene/critic/
story extractions cannot clobber prev; the quiet path is the live risk.
Not yet observed live (no prev exists in Abby metadata to clobber;
expressions is effectively off, memory source is Extras, Summarize
unconfigured) — preventive fix.

Fix (modules/scene/index.js, GENERATION_STARTED handler): for types
'quiet' and 'impersonate', call applyScene() and return before any
rewind arming or prev capture. Real reply generations ('normal',
'swipe', 'regenerate', 'continue') are unaffected.

### B. Invention Detector false positives (Track G, from Track D verification)

Track D's verification replayed the real Abby + Hana chats and found
four false-positive classes in `modules/invention/invention-core-v10.js`
(28 pass / 2 fail on track-d-verify.mjs before this fix). All four are
fixed in this release; the guard above rides the same 1.0.10 bump
(one version, not two).

1. P1 — checkPeople flagged sentence-initial words as invented persons:
   contractions (It's, I'm, I'll, You're, There's), interjections (Um,
   Mmmph), common words (Nothing, Panic, Early, Dropped, ...). Worst
   case: the sanitiser DELETED the Time line from a clean scene save
   ("Early morning, just after sunrise" — 'Early' flagged as a person).
   Fix: `isNameCandidate` (shared by `buildEstablished` and
   `checkPeople`, so the two agree) — a name candidate is never
   sentence-initial (i === 0, same rule as the Grounding Checker's
   properPhrases), never contains an apostrophe, never an ambient noun,
   never in the expanded NOT_A_NAME (the listed words + interjections).
   Accepted blind spot, documented in the core: an invented name that
   appears ONLY sentence-initially is missed ("Marcus walked in" does
   not flag); it is still caught when mentioned again mid-sentence or
   in a scene note's Present line (i >= 1). The sanitiser checks
   people/deadlines/locations against the FULL field line ("Present:
   Marcus"), because a field value is not a sentence and its first
   word is not sentence-initial — without this, a bare "Present:
   Marcus" line would survive the sanitiser. Objects are still checked
   against the bare value (the "Key objects" label contains 'key').
2. P1 — checkObjects (b): body-part 'hand'/'hands' in INTERACTION_VERBS
   collided with the noun ("Her hands move" flagged 'move'; "hands
   pump frantically" flagged 'pump'; "her hand patting" flagged
   'patting'). Fix: bare 'hand'/'hands' removed from INTERACTION_VERBS
   ('handed' kept — unambiguously a verb). Trade-off: "hands him a
   wrench" no longer flags via this rule; the determiner rule still
   catches "hands him the brass key".
3. P2 — checkObjects (b): an adjective was flagged as the noun
   ("clutches her soaked clipboard" flagged 'soaked'). Fix: the noun
   is the second word when the first is an adjective/participle
   (KEYOBJ_ADJ, or -ed/-ing/-en ending) or the second is a known
   object — unless the first word is itself a known object, and
   unless the second word is STOP or short. Guard: "clutching the
   bundle of wet clothes" still keeps 'bundle' (m[2] 'of' is STOP).
   'soaked'/'damp' also added to KEYOBJ_ADJ.
4. P2 — sanitiser persona gap: "sweatpants on the floor" was wrongly
   removed — sweatpants is established ONLY by the John Doe persona,
   which the scene hook never passed. Fix: Scene Anchor's
   `buildCardText` now includes `fields.persona` (best-effort, same
   pattern as the Invention Detector's own `buildAllowedText`).

Test evidence (all on the 4090, Windows node): track-d-verify.mjs
31/31 (was 28/2 — the clean scene save is no longer changed, the
Sunlight probe is clean, and D3 now asserts persona-established
sweatpants are kept); invention core 49/49 (was 31/31, +18 regression
tests: 9 for fix 1 incl. the pinned blind spot, 4 for fix 2, 3 for
fix 3, 2 for fix 4/sanitiser). The invention-core test file and track-d-verify.mjs are local-only harness files (they replay real chats/cards) and are not in the repo. Full suite green: scene 49/49 + 52/52,
swipe-flow 22/22, grounding 24/24, critic 46/46, story 40/40.
Remaining Hana-replay flags are the documented by-design limitations
(first-message first-mentions, negation blindness, part-whole
'paper', abstract 'position', 'mirror' first-mention fixture).

Also in this release: the four stale "?v=1.0.7" cache-bust comments in
grounding/critic/story/scene index.js now read "?v=1.0.10", and all core
imports are bumped to ?v=1.0.10, so a browser that cached a 1.0.9 core
cannot keep serving it after the tab reloads.

## Fix 1.0.9 (2026-11-26, Invention Detector — phantom-object detection)

The problem (ABBY-STORY-REVIEW-2026-11-26, Gaps 4 + 9): the model and
the scene notes invent objects/facts out of nowhere. Three of the five
saved scene notes for Abby msg 5 invent a "forgotten towel on floor" /
"dropped towel on the floor" that appears in NO chat message; msg 1
invents Emily's "back by noon" note — a deadline the story now owes.
Scene Anchor's own validation (v2.5+) checks Location/State words
against the transcript, but the Key-objects field was never checked
that way, so the towel sailed through.

New module: Invention Detector v1.0 (modules/invention/).
- `invention-core-v10.js` — pure, deterministic, no model call. Sources
  = card (description/personality/scenario) + persona + chat messages
  before the checked text (active swipe only; flagged swipes excluded,
  so an invention cannot launder itself into "established"). Checks:
  (1) invented object — concrete-noun lexicon with a determiner /
  possessive ("the towel", "her phone"), an interaction-verb catch-all
  for nouns outside the lexicon ("drops the wrench", "picks up the
  brass key" — the noun is 'key', not the adjective 'brass'), a
  "dropped X on the floor" pattern, and a bare-noun-list rule for a
  scene note's "Key objects" field; (2) invented deadline — "back by
  noon", "by midnight", "at 3pm", "in two hours" (relative durations
  flag unless that exact phrase is already in the sources); (3)
  invented person — proper names (sentence-initial names count when
  they are not common words) and relationship words with no match in
  the sources; (4) invented location — named places other than rooms
  of a house. Deliberate allowances: ambient nouns need no
  establishment (sun, air, floor, wall, door, silence); a room implies
  its fixtures (bedroom → bed, bathroom → shower/sink/mirror) — but
  NOT a towel (the bathroom does not imply a towel: that is exactly
  the ghost-towel case, and implying it would blind the detector to
  the bug it exists for); rooms of a house are ambient when the
  setting is a house (kitchen, hallway), while basement/garage/attic/
  pool/garden are location claims and must be established.
- `sanitizeSceneText(sceneText, allowedText)` — the blocking path.
  Removes invented fragments from a derived scene note: invented
  items are dropped from the "Key objects" comma list, sentences
  naming an invented thing are dropped from prose fields, an emptied
  field is dropped entirely. Sources are ONLY the transcript + card —
  never the previous scene. Returns '' when nothing survives (the
  caller treats that as a failed derivation and keeps the previous
  scene). "Frosted glass shower door" passes: glass + shower + door
  are all established — a paraphrase, not an invention.
- `index.js` — ST wiring. Checks each character reply on
  MESSAGE_RECEIVED (dedupe key chat+message+swipe+text hash), flag-only:
  toast + note on the message, per-swipe poisoned-source mark
  (`msg.extra.inventionFlagged`), no auto-regen — Grounding Checker
  already owns the one-regen path and two modules regenerating would
  double-swipe. Notes are re-checked (still the active swipe, same
  text) before every re-append and cleared on MESSAGE_SWIPED /
  MESSAGE_SWIPE_DELETED, so a swiped-away reply's flag cannot ride
  onto the clean swipe. Details panel: "Block invented items from the
  scene" (default ON) + "Check the latest reply now". Settings key
  `inventionDetector` (`enabled`, `blockFromScene`, both default on).
  No settings.json disk edit — the toggles live in the UI.
- Scene hook (modules/scene/index.js, Scene Anchor v2.8.1 after the
  Track B merge — the hook applies identically to v2.8): after
  a derived scene validates, it is sanitised against the transcript +
  card before saving; blocked items are named in the status line
  ("Invention Detector removed: ..."); a scene that sanitises to
  nothing is a failed derivation (previous scene kept). Guarded: if
  the invention core cannot load, or the block toggle is off, the scene
  is saved exactly as before. The hook is a dynamic import inside the
  derivation, so a missing/broken invention core cannot take Scene
  Anchor down. Trigger discipline is unchanged: derivation still runs
  only on a genuinely new turn (v2.8 rule), so a swiped-away reply's
  inventions cannot enter the scene through a swipe.
- Suite wiring (index.js, manifest.json): fifth module row (toggle +
  status + Details + info icon, same pattern as the other four), VERSION
  1.0.9 everywhere per the cache-busting rule (manifest `js` query,
  suite VERSION, invention core `?v=1.0.9`, scene's dynamic import
  `?v=1.0.9`). No new yellow header — the module's controls live in
  the suite's Details sub-panel under the one suite bar; its flag note
  reuses the yellow `.invention-note` style (continuity-suite.css,
  same rule as `.grounding-note`, Keep on merge).

Tests (node, offline replay of the real Abby chat + card):
modules/invention/test-invention-core-v10.mjs — 31/31 pass. Note: that test file stays local-only — it replays the real chat + card, which never go to GitHub — so it is not in the repo. Ghost
towel caught in all three real scene saves; "frosted glass shower
door" NOT flagged; clean scene save zero flags; "back by noon"
caught in msg 1 (card-only and card+first_mes sources); fresh cases
caught: brass key, Marcus, back by midnight, basement, dropped
wrench, invented brother, "in two hours"; negatives clean: bottle of
body wash (established msg 2), ambient nouns, card possessions,
kitchen (house-ambient), established deadline, real msgs 3 and 5
(zero flags); sanitiser removes the towel and keeps the rest, drops
an invented Key-objects line, empties a pure-invention scene,
leaves a clean scene unchanged.
Regression: scene tests 49/49 + 22/22 still green; `node --check`
clean on all changed files.

Live verification still needed (browser, after reload): the suite
drawer shows five rows; the Invention Detector Details has the block
toggle (on) and "Check the latest reply now"; a throwaway test chat
with an invented object in a reply shows the toast + note; a scene
derivation that would invent a towel has it removed with the status
line naming it. Live generation tests only in a throwaway chat,
deleted afterwards — never in the user's real chats.

Note (2026-11-26, Track F — updated after deploy): the shared work
copy `~/workspace/sillytavern-rp/track-b/ContinuitySuite/` was being
edited concurrently by Track B during this build (its own 1.0.9: shared
helpers ext-utils-v100.js, Grounding v1.1.2, Scene v2.8.1, Critic
v1.5.4). This release was therefore built on a fresh copy pulled from
the live 1.0.8 install (`~/workspace/sillytavern-rp/track-f/`) — but
Track B deployed from the shared copy at 07:56–07:57 EST, in the same
minutes as this deploy, so the live install is now a MERGE of both
tracks under one 1.0.9: suite shell / manifest / CSS / DESIGN.md /
invention module are Track F's (md5-verified), and Scene Anchor v2.8.1,
Grounding v1.1.2, Harsh Critic v1.5.4, story core, scene-core-v27 and
ext-utils-v100.js are Track B's. The Track F scene hook survived the
merge intact (it had been applied to the shared copy's scene/index.js
first, so Track B's deploy carried it: live scene/index.js is v2.8.1
+ the invention sanitiser, verified by grep). All live test suites
pass on the 4090 (scene v26 49/49, v27 52/52, swipe-flow 22/22,
grounding 24/24, critic 46/46, story 40/40, invention 31/31;
`node --check` clean on all 14 live JS files). The version collision
is therefore resolved by the merge, not by a rebase — but the
coordinator should still confirm with Track B that its 1.0.9 work is
fully represented live, and that no further Track B file is still
sitting un-deployed in the shared copy. The F work copy's
scene/index.js has been replaced with the live (merged) file so the
work copy matches the box.
