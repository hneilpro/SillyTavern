# Extension & Modification Registry

Every custom extension and every tracked core modification for this fork is
listed here. Rules for working with this registry are in `../AGENTS.md`.
Status values: `proposed`, `installed`, `enabled`, `disabled`, `removed`.
"Installed" describes the live install; "tracked" means the source is
committed in this repo (on the `custom` branch).

Baseline note (2026-12-03): the live install's third-party folder was empty
at the rebuild — no custom extensions were installed live. The three
dedicated extensions below are tracked on the `custom` branch and are
installed when the live install runs that branch.

## Dedicated extensions (tracked in this repo)

| Name | Source | Version | Purpose | Status | Added | Last change | Files | Notes |
|---|---|---|---|---|---|---|---|---|
| AI Chat Helper | In-repo (dedicated) | 2.0.6 | Consultation sidecar: hands the current roleplay to an external AI via copy-paste prompt + history export. No API keys, no provider calls, never edits chat history. | installed (tracked) | 2025-11-25 | 2026-11-26 | `public/scripts/extensions/third-party/AIChatHelper/` | Merged from AI Chat Helper 1.14.0 + External AI Assistant 2.1.3. Has node tests (`test-ai-core.mjs`). |
| Auto Formatter | In-repo (dedicated) | 1.7.7 | Deterministic reply formatting fixes. | installed (tracked) | 2025-11-25 | 2026-11-26 | `public/scripts/extensions/third-party/AutoFormatter/` | Has node tests (`test-formatter-core.mjs`). |
| Continuity Suite | In-repo (dedicated) | 1.0.11 | Five consistency tools in one extension (critic, grounding, invention detection, scene anchor, story continuity). No extra model calls. | installed (tracked) | 2025-11-25 | 2026-11-26 | `public/scripts/extensions/third-party/ContinuitySuite/` | Modules each carry their own tests. This is the suite the planned "consistent story" work builds on — see Proposed below. |
| Panel Tweaks | In-repo (dedicated) | 1.2.0 | Extensions panel readability: third-party (custom) extensions highlighted yellow with a CUSTOM tag in the Manage Extensions panel AND the settings drawer, panel lists and drawer blocks auto-sorted by name, and the two settings-drawer columns rebalanced by count AND measured height over the blocks that actually render content. | enabled | 2026-12-03 | 2026-12-03 | `public/scripts/extensions/third-party/PanelTweaks/` | Implemented as an extension (no core edits) per the least-conflict rule. v1.2.0 fixes the failure the owner found in the real UI at v1.1.0 (whose 17/16 verification was the hidden-drawer count split over all blocks, not the rendered one): upstream styles .extension_container as display:contents, so its offsetHeight is always 0 and v1.1.0 weighed every built-in block 1 against the plain-div custom block's real 34px — the greedy visible pass produced 4/29 (2 vs 11 visible rows), reproduced exactly from live CDP dumps fed into the old distribute(). Fix: blockWeight() weighs a boxless block by its rendered children, selectLive() admits only content-bearing blocks (the ~22 empty containers are invisible), distribute() caps each column at ceil(n/2), the drawer observer watches subtree population, and balances defer while a drawer input has focus. Pure logic in balance-core.js with node tests (8/8, including a regression test built from the live dump). The orange "?" beside Image Generation is upstream's SD docs link (.notes-link), left as-is. Live verification 2026-12-03 (headless Edge over CDP against the live server, fresh profile, no server restart): drawer open with no manual call splits the 11 content blocks 6/5, measured heights 204px vs 204px, visible rows 6 vs 6, Consistent Story keeps .pt_custom, zero console errors; close → hidden balance → reopen restores the 204/204 split by itself. Full detail in the extension's DESIGN.md. |

## Tracked core modifications (on `custom`, not upstream)

| Area | Files touched | Why it cannot be an extension | Added | Notes |
|---|---|---|---|---|
| Shared extension utilities | `public/scripts/extensions/ext-utils-v100.js`, `public/scripts/extensions/test-ext-utils.mjs` | Shared helpers imported by the three dedicated extensions; lives beside them by design. | 2025-11-25 | Versioned filename (`-v100`) is the update mechanism. |
| Image generation | `public/scripts/extensions/stable-diffusion/index.js`, `dropdown.html`, `manifest.json`; `src/endpoints/stable-diffusion.js` | Extends the built-in SD extension and its server endpoint. | 2025-11-25 | Largest conflict surface at sync time; check first on upstream merges. |
| Core UI / server fixes | `public/scripts/extensions.js`, `public/scripts/popup.js`, `public/scripts/chats.js`, `src/charx.js`, `src/constants.js`, `src/endpoints/characters.js`, `src/endpoints/users-admin.js`, `src/endpoints/users-private.js` | Behaviour changes inside core flows. | 2025-11-25 | Each hunk should be re-justified at every upstream sync; drop hunks upstream has since fixed. |
| Tests | `tests/charx-assets.test.js`, `tests/frontend/MessageStyleBlocks.e2e.js` | — | 2025-11-25 | Run before pushing core changes. |

| Consistent Story | In-repo (dedicated) | 1.0.0 | Auto-generated continuity ledger — items/holders, character positions, conditions, relationships, facts, open threads — updated after each settled message by evidence-gated delta ops applied in code. One snapshot per (message, swipe); generation injects the last committed (one-behind) snapshot; swipes select their own snapshot in both directions; edits/deletes truncate and rebuild forward; owner edits are sticky. | enabled | 2026-12-03 | 2026-12-03 | `public/scripts/extensions/third-party/ConsistentStory/` | Spec completed by the owner 2026-12-03 (supersedes the earlier "proposed" placeholder). Pure core carries node tests (`test-story-core.mjs`, 8 passing). UI per the panel standard: settings in the extensions drawer, notes viewer/editor as a large center Popup. Live checks 2026-12-03: server discovers the extension, survives restart; browser-side swipe walk-through is the owner's visual check (see DESIGN.md). |

## Proposed

_None open. New proposals get a row here with the owner's spec summary before any build starts._

## Removed

_None yet. Removed extensions keep their row here with the removal date._
