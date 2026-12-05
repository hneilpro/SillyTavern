# Panel Tweaks — design notes

Owner request (2026-12-03): custom (third-party) extensions must be
visually obvious in the Extensions panel, and the extensions lists /
two-column settings layout must sort and balance properly.

## Why an extension, not a core edit

The Manage Extensions popup is rebuilt from scratch on every open
(`showExtensionsDetails()` in core `extensions.js`), and each block's
toggle input already carries the full extension name in `data-name`
(`third-party/...` for custom extensions). That makes the highlight and
the sort pure presentation work a third-party extension can do with a
MutationObserver — zero core files touched, zero upstream-sync conflict.

The two settings columns (`#extensions_settings`,
`#extensions_settings2`) are plain flex columns; which column an
extension's settings land in is decided by load order. Re-parenting
`.extension_container` nodes after load is safe: DOM moves preserve
event listeners and input state.

## Behaviour

- Highlight (popup): blocks whose toggle `data-name` starts with
  `third-party` get `.pt_custom` → yellow wash, gold left bar, CUSTOM
  tag (style.css).
- Highlight (drawer): a settings block that is not one of the built-in
  containers hardcoded in `index.html` gets `.pt_custom` too — the
  drawer is the surface the owner actually reads, and v1.0 never
  styled it.
- Sort: each popup section's blocks are re-appended in display-name
  order on every render; drawer blocks are name-sorted during balance.
- Balance: after APP_READY (and when new blocks appear), ALL drawer
  settings blocks are redistributed between the two columns by the
  pure `distribute()` in `balance-core.js` — `.extension_container`
  blocks and plain blocks carrying an inline drawer alike.

## v1.1.0 — what was wrong in v1.0 (found in the real UI, 2026-12-03)

The v1.0 verification was a headless harness only; in the owner's
browser both headline features failed:

1. Balance measured `scrollHeight`, but the extensions drawer is
   hidden at APP_READY, so both columns measured 0 and the greedy
   choice picked column 1 for every block — everything piled into
   one column. Fix: weights are real heights only when the columns
   are visible, otherwise 1 per block (strict alternation), and an
   IntersectionObserver re-runs the balance with real heights when
   the drawer becomes visible.
2. Balance only moved `.extension_container` nodes. Consistent Story
   appends a plain `div` (no container class) to column 2, so it was
   never moved or counted and sat alone in column 2. Fix: a settings
   block is a container OR any direct child carrying an inline drawer.
3. The yellow highlight existed only in the Manage Extensions popup,
   not in the drawer. Fix: drawer blocks that are not built-in
   containers get `.pt_custom` + CUSTOM tag as well.

## v1.3.0 — cache-clear button (owner request, 2026-12-04)

The owner keeps having to close/reopen everything after extension
updates and cannot tell a stale cached asset from a real bug
(2026-12-03: a load hang was stale browser site data while the
server was fine). Stock SillyTavern has no button that flushes its
own cache, so Panel Tweaks grew a settings surface:

- Placement (per the fork's panel standard): a standard inline
  drawer block titled "Panel Tweaks" in the extensions settings
  columns — the same chrome as every other extension, folded into
  the two-column balance like any other block (it lands wherever
  the balance puts it; it carries the CUSTOM tag like the other
  dedicated extensions).
- One button: "Clear SillyTavern cache & reload". After a confirm
  it deletes every Cache Storage entry for this origin, unregisters
  every service worker for this origin (the pure logic is
  `clearOriginCaches()` in `cache-core.js`, node-tested), stamps a
  sessionStorage marker, and reloads via `location.replace()` with
  a one-off cache-busting query. The reloaded page reads the
  marker and shows "Cache cleared — this page reloaded fresh at
  <time>" inside the block, so the effect is provable at a glance.
- What it does NOT touch: localStorage, IndexedDB, cookies,
  settings, chats, characters, login. Those are the app's data,
  not its cache; the goal is fresh code/assets, not a factory
  reset. sessionStorage is untouched except the single marker key
  (`panelTweaksCacheReload`), which is consumed when shown.
- If the clear itself throws, the page is NOT reloaded; the block
  shows a failure note and the button re-enables.

Verified live 2026-12-04 (headless Edge over CDP against the live
server, fresh profiles, no server restart — static files served
fresh): block renders in the drawer with the button visible; a
seeded test cache was deleted by a real click (confirm stubbed)
while a seeded localStorage key survived; the reload carried the
cache-bust parameter and the notice rendered with the stamped
time; zero console errors on the clean passes (one unrelated
one-off upstream localization exception seen on a single load did
not recur). Screenshot critique in the same pass caught the
default menu_button shrink-wrapping the label into four cramped
lines — fixed by making the button full-width (380px, one line;
block height 251px → 168px).

## Limits / notes

- Balance runs on load, on drawer mutations, and when the drawer
  becomes visible; an extension that adds settings very late still
  gets folded in by the observer.
- The built-in container id list in `index.js` mirrors `index.html`
  (ST 1.19.1); re-check it after an upstream sync that adds built-in
  extension containers, or a new built-in would be tagged CUSTOM.
- If upstream ever changes the popup's DOM (`.extensions_info`,
  `.extension_block`, toggle `data-name`), the popup highlight
  silently stops matching — check here first after a sync.
- Tests: `node test-paneltweaks.mjs` (pure split logic).
- Manual check: `window.PanelTweaks.balanceColumns()` /
  `window.PanelTweaks.processPanel()` from the browser console.

## v1.2.0 — what was wrong in v1.1.0 (diagnosed live, 2026-12-03)

v1.1.0 was "verified" at 17/16 — but that was the hidden-drawer
count split over ALL blocks, not what the owner sees. In the real
rendered drawer the split was 2 visible rows vs 11. Live CDP
diagnosis (fresh profile, drawer opened, manual re-balance, close /
reopen cycle) proved the mechanism:

1. Upstream styles every built-in `.extension_container` with
   `display: contents` (`public/css/extensions-panel.css`), so the
   container has no box and `offsetHeight` is always 0 — in every
   browser, not just headless. v1.1.0 weighed it `max(1, 0) = 1`.
2. The one plain-div third-party block (Consistent Story) is a real
   box and weighed its true 34px. Greedy by weight then parked it
   in one column and dumped all 29 remaining weight-1 blocks into
   the other: 4/29 by count. Feeding the measured weights into
   v1.1.0's `distribute()` reproduced the live columns exactly.
3. The triggers were innocent: the IntersectionObserver fired on
   every open (the layout got WORSE on open, 17/16 → 4/29), the
   populated set was complete before the balance ran, and no other
   extension re-sorted anything. The ~22 empty containers were
   counted too, but alone they cannot produce 4/29 (the hidden
   split including them was 17/16, visible subset 6/5).

Fixes: `blockWeight()` in balance-core.js weighs a boxless block by
its rendered children; `selectLive()` admits only blocks carrying
content; `distribute()` caps each column at ceil(n/2) blocks; the
drawer MutationObserver also watches `subtree` (built-ins populate
their container in place — a subtree change, not a column childList
change); a balance never runs while focus is in a drawer input.
The orange "?" beside Image Generation is upstream's own docs link
(`.notes-link` in the SD extension's settings header) — left alone;
the sort key now excludes it so the block sorts as "image
generation".

Verified live 2026-12-03 (headless Edge over CDP against the live
server, fresh profile, PanelTweaks v1.2.0, no server restart —
static files served fresh): drawer open with no manual call splits
the 11 content blocks 6/5 with measured heights 204px vs 204px
(the SD container weighs 68px — it renders two drawers); visible
rows 6 vs 6; Consistent Story keeps .pt_custom; zero console
errors. Trap sequence also proven: close drawer → balance while
hidden → reopen with no manual call → the open trigger restores
the 204/204 visible split by itself.
