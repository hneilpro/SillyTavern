# AGENTS.md — working in this fork (read this first)

This is a **public** fork of SillyTavern. Everything committed here is visible
to the whole internet, forever, including in git history. Work accordingly.

Standing context for this install also lives in `ai/` (`ai/README.md`,
`ai/NOTES.md`, `ai/SECURITY-CHECKS.md`). This file is the operating manual;
`ai/NOTES.md` is the live-setup fact sheet. If they disagree, verify against
the live install before trusting either.

## Branch strategy (least upstream conflict)

- `release` tracks upstream `SillyTavern/SillyTavern` as closely as possible.
  It is branch-protected: nothing lands on it except by pull request, and it
  is never force-pushed. Do not commit customisations to `release`.
- `custom` is the one long-lived customisation branch. All fork-only work —
  dedicated extensions, tracked core modifications, these docs — lives here.
- Never create extra long-lived branches. Short-lived topic branches off
  `custom` are fine for risky work; delete them after merge.
- Prefer, in order:
  1. A third-party extension under
     `public/scripts/extensions/third-party/<Name>/` (zero core conflict).
  2. A user-level setting, preset, or CSS snippet the app already supports.
  3. A minimal core edit, isolated to the smallest possible hunk, recorded in
     `docs/EXTENSIONS.md` as a tracked modification with the exact files
     touched and the reason an extension could not do the job.
- Core edits are the conflict surface at every upstream sync. Keep them few,
  small, and listed in the registry — an unlisted core edit is treated as a
  mistake to be reverted or registered.

## Upstream sync routine

1. Fetch upstream; check how far `release` is behind.
2. Fast-forward / merge upstream into `release` via pull request only.
3. Merge `release` into `custom`. Resolve conflicts only in the registered
   core-edit files first; extension folders should never conflict.
4. Re-run the test pass below, then update `ai/NOTES.md` with the new
   upstream version and date.

## UI / panel conventions (owner's standard — do not invent new chrome)

Reuse SillyTavern's existing panels and drawers; never invent a new UI
surface. The owner's map of the standard layout:

- **Left panel** — AI Response Configuration. This is also where the
  extensions settings drawer lives: every extension's settings block
  goes there (`#extensions_settings` / `#extensions_settings2`), built
  as a standard inline drawer, like every other extension.
- **Center panel / drawers from the top menu bar** — Connection
  Profiles, Advanced Formatting, and large popups such as Manage
  Extensions. Data viewers and editors (anything the user reads or
  edits at length) open here as a large center Popup with the standard
  chrome — the Manage Extensions pattern.
- **Right panel** — Character Management. Extensions do not put UI
  here unless they are genuinely character-management tools.

Decide the placement for every feature before building, and note the
choice in the extension's DESIGN.md. After building, do a UI check:
open the panel in place, confirm it renders inside the standard
chrome, controls work, and nothing overlaps or breaks the existing
layout — and record the check in the registry notes.

## Extensions: lifecycle

Every extension or modification is registered in `docs/EXTENSIONS.md`
**before or in the same commit that adds it**. Registry fields: name, source,
version/commit, purpose, status, dates, files touched, notes.

Lifecycle states: `proposed` → `installed` → `enabled` / `disabled` →
`removed`. Changing status is a registry edit in the same commit as the
change itself. A removed extension's registry row stays (history matters);
its files are deleted from the tree.

### Adding an extension

1. Research first: read the extension's source repo, its open issues, and
   what permissions/data it touches. No source available = do not install.
2. Security pass (below) on the extension's code before it ever runs.
3. Install under `public/scripts/extensions/third-party/<Name>/`. That path
   is gitignored upstream; dedicated extensions for this fork are force-added
   deliberately (`git add -f`) so they are backed up and reviewable here.
   Third-party extensions that are *not* dedicated to this fork are installed
   locally only and registered as `installed (local only)` — never committed.
4. Test (below), then register it.

### Updating

- Note the old and new version/commit in the registry.
- Re-run the security pass on the diff, not just the changelog.
- Test, then commit the update and the registry edit together.

### Enabling / disabling

- Enable/disable is done in the app's Extensions panel (a user setting), not
  by deleting files. Record the status change in the registry with the date.

### Removing

- Disable first; if nothing breaks for a few sessions, delete the folder,
  mark the registry row `removed` with the date, and commit both together.

## Model baseline

- The live model configuration (model, samplers, templates, system prompt,
  reasoning, context) is a recorded standard: `docs/MODEL_BASELINE.md`.
- Do not change the live default model or its settings ad hoc. A challenger
  is adopted only by rerunning the battery in that document verbatim and
  meeting its decision rule, and the document is updated in the same commit
  series.
- Edit app settings only with the server stopped — the app overwrites
  `settings.json` from memory on shutdown and will silently revert file
  edits. Re-audit the live config after any restart.

## Testing habits

- **Character cards are the owner's, never test fixtures.** Never
  create, edit, or delete character cards unless the owner explicitly
  asks for help with that specific character card. For tests, use the
  built-in default character and a throwaway chat, and remove the
  chat afterwards — including its automatic backups under
  `data/default-user/backups/`, so no test residue stays visible in
  the owner's character list or Recent Chats.
- After any change: the app must load to the main screen with no new browser
  console errors; the Extensions panel must open and render.
- Test extension changes on a throwaway chat (on the built-in default
  character, per the rule above), never on live story
  data. Deleting test data afterwards is part of the change.
- Extensions in this repo carry their own node tests (`test-*.mjs`) where
  they have testable cores — run them before pushing, and add tests for new
  logic rather than only manual checks.
- A change that cannot be tested is labelled untested in its registry notes,
  never silently shipped.

## Research habits

- Check upstream source and upstream issues before writing anything — the
  feature or the fix often already exists.
- For third-party extensions, check the source repo's issues and last-commit
  date; abandonware with open security reports is not adopted.
- Record what you found in the registry notes (one or two lines), so the
  next assistant does not redo the research.

## Security habits (public repo — this section outranks convenience)

- **Never commit**: anything under `data/`, `settings.json`, API keys,
  tokens, passwords, `secrets.json`, `.env` files, character cards, chat
  logs, personas, generated images, or any personal information about the
  owner or anyone else — real names, email addresses, home domains,
  hostnames, local file paths, IP addresses.
- Refer to the owner as "the owner" / "the user" in everything committed.
- Before **every** push, run the checklist in `ai/SECURITY-CHECKS.md`, plus:
  `git diff --stat` review of every file, and a grep of the diff for
  `@`, `token`, `key`, `password`, `secret`, drive-letter paths, and the
  owner's identifiers. If in doubt, leave it out.
- History is forever: a secret committed once is compromised even if deleted
  in the next commit. If one is ever pushed, stop, tell the owner, and let
  the owner decide on history rewrite — never force-push a rewrite unasked.
- Extensions are code from the internet running with full page access:
  read before installing, pin a version, re-scan on update.
- Keep `.gitignore` hardening intact (see the marked section at its end);
  if a needed file is ignored, force-add that one file deliberately and say
  so in the commit message — never blanket-disable an ignore rule.
