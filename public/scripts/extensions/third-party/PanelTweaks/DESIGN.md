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

- Highlight: blocks whose toggle `data-name` starts with `third-party`
  get `.pt_custom` → yellow wash, gold left bar, CUSTOM tag (style.css).
- Sort: each popup section's blocks are re-appended in display-name
  order on every render.
- Balance: after APP_READY (and when new containers appear), all drawer
  containers are name-sorted, detached, and greedily appended to the
  currently shorter column.

## Limits / notes

- Balance runs on load and on drawer mutations; an extension that adds
  settings very late still gets folded in by the observer.
- If upstream ever changes the popup's DOM (`.extensions_info`,
  `.extension_block`, toggle `data-name`), the highlight silently stops
  matching — check here first after a sync.
- Manual check: `window.PanelTweaks.balanceColumns()` /
  `window.PanelTweaks.processPanel()` from the browser console.
