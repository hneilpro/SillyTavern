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
| Panel Tweaks | In-repo (dedicated) | 1.1.0 | Extensions panel readability: third-party (custom) extensions highlighted yellow with a CUSTOM tag in the Manage Extensions panel AND the settings drawer, panel lists and drawer blocks auto-sorted by name, and the two settings-drawer columns rebalanced (by height when visible, by count when hidden). | enabled | 2026-12-03 | 2026-12-03 | `public/scripts/extensions/third-party/PanelTweaks/` | Implemented as an extension (no core edits) per the least-conflict rule. v1.1.0 fixes two failures the owner found in the real UI (v1.0 was only harness-checked): the balance used scrollHeight while the drawer was hidden, so every block piled into column 1; and it only moved .extension_container nodes, leaving plain third-party blocks (Consistent Story) unmoved and unhighlighted in the drawer. Pure split logic in balance-core.js with node tests (5/5). Installed live and re-verified 2026-12-03 in the REAL rendered app (headless Chromium driven over CDP against the live server, fresh profile): both extensions activate with no console errors, the drawer columns split 17/16 with Consistent Story's block moved into the sorted layout, and its block carries the pt_custom highlight class. One path not exercisable headless: the drawer never lays out there (columns report zero height even when opened), so the visible-height re-balance is covered by the unit tests and the IntersectionObserver wiring; the hidden-drawer split it replaces is the verified one. |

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
