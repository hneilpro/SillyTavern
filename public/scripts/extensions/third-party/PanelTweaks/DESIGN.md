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
