# Ollama Sampler Compat — design

## Problem

On the owner's setup (text-completion API, Ollama backend, preset
typical_p = 1), generations fail with:

```
Error: {"error":"typical_p is no longer supported"}
```

Summarize (built-in memory extension, source = main) could not produce
a single summary; Consistent Story's extraction had already hit the
same wall and survived only by stripping the key from its own calls.
A CDP probe against the live app (2026-12-03, fresh profile) showed
the failure is not auxiliary-only: a plain main reply sent through the
UI also carried typical_p and also threw the same error.

## Mechanism (from the fork source)

1. `createTextGenGenerationData` (`public/scripts/textgen-settings.js`)
   unconditionally emits `'typical_p': settings.typical_p` and
   `'typical': settings.typical_p` for EVERY text-completion
   generation — main replies, `generateQuietPrompt` (Summarize),
   and `generateRaw` (Consistent Story) all funnel through
   `getTextGenGenerationData`.
2. That function fires `TEXT_COMPLETION_SETTINGS_READY` with the
   mutable params object before the request is sent. The params carry
   `api_type` (the textgen backend type), so a listener can tell
   exactly where the request is going.
3. The SillyTavern server's `/api/backends/text-completions/generate`
   handler forwards `typical_p` into Ollama's `/api/generate` options
   for `api_type === 'ollama'` — it is in the server's `OLLAMA_KEYS`
   allow-list (upstream 1.19.1 `src/constants.js`). (This fork's
   `custom` branch already drops it from `OLLAMA_KEYS` as a tracked
   core modification, but the live server still runs the upstream
   list; this extension fixes the behaviour at the client layer,
   which is upstream-sync-proof and works regardless of which server
   build is running.)
4. Ollama itself rejects the request: verified live against the
   installed Ollama 0.34.1 — `POST /api/generate` with
   `options.typical_p = 1.0` returns HTTP 400
   `{"error":"typical_p is no longer supported"}`; the identical call
   without the key succeeds.

Other API types are not affected: oobabooga / KoboldCpp / Aphrodite
implement typical sampling for real, and the OpenAI-compatible
'generic' path is filtered server-side through `OPENAI_KEYS`, which
never included the key. Chat Completion APIs use a different event
and param shape and never carried this key.

## Why stripping is behaviour-safe

- Ollama does not implement typical sampling in these versions — the
  key is a hard error, never an input — so it cannot be influencing
  any successful generation today.
- The preset value is typical_p = 1, and typical sampling at p = 1
  keeps 100% of the token distribution: a mathematical no-op even on
  backends that implement it.

## Design

A dedicated third-party extension (least-conflict option per the
repo's AGENTS.md — no core edits):

- `compat-core.js` — pure logic. `applyCompat(params, enabled)`
  removes `typical_p` and `typical` only when the extension is
  enabled and `params.api_type === 'ollama'`. Returns the keys
  removed. Mirrors Consistent Story's `stripUnsupportedSamplers` on
  purpose: the two listeners compose idempotently (whoever runs
  second finds nothing to do), so CS's in-flight strip and this
  general strip can coexist in any order.
- `index.js` — one `TEXT_COMPLETION_SETTINGS_READY` listener calling
  `applyCompat`, plus the settings block.
- UI placement (panel standard): a standard inline-drawer block in
  the extensions settings drawer (left panel), one Enabled checkbox
  (default on) with the standard circled-i help tooltip, and a
  one-line note. No other settings — the extension must never change
  model behaviour, only remove a key the backend rejects.
- Scope decision: the strip covers ALL text-completion generations
  (main + auxiliary), not just auxiliary ones, because the probe
  proved main-path requests carry the key and hit the same rejection,
  and the inertness evidence above covers every generation equally.
  There is no reliable way to distinguish "quiet" from "main" in the
  event params anyway (the generation type is not carried into the
  params object), so an auxiliary-only scope would have meant
  fragile heuristics for zero benefit.

## Verification (2026-12-03, live install)

- **Backend proof (direct):** Ollama 0.34.1 `POST /api/generate` with
  `options.typical_p = 1.0` → HTTP 400
  `{"error":"typical_p is no longer supported"}`; the identical call
  without the key succeeds.
- **Pre-fix probe (CDP, fresh profile):** a quiet generation failed
  with the exact error, params captured at the settings-ready event
  carrying `typical_p: 1, typical: 1, api_type: 'ollama'`; a main UI
  reply carried the same keys and threw the same error — the basis
  for covering all generations, not just auxiliary ones.
- **A/B live (CDP, fresh profile, no server restart; the server
  served v1.0.0 on page load):** extension on → `generateQuietPrompt`
  succeeds and the probe listener (registered after this extension's)
  sees both keys ABSENT; toggle off in the drawer → the same call
  fails with the typical_p error and the keys are present again;
  toggle back on → success. Zero app console errors (the only
  exceptions logged were an Edge extension's own content-script
  noise, present before the fix too).
- **Summarize end-to-end:** on the built-in default Assistant card
  with a throwaway chat seeded with planted facts (Mara Venn /
  Gull Rock, Corin, the brass key, the Saltmarsh Fair promise, the
  hidden logbook, Tobin's six coins, the October ferry, Biscuit the
  cat), Summarize's own Force button produced a real 728-character
  summary retaining every planted fact and inventing none; it stored
  on the message's `extra.memory` and injected through the memory
  slot wrapped in the owner's template at position 0 / depth 2 /
  role SYSTEM. A follow-up main reply answered both check questions
  correctly from that summary.
- **Consistent Story regression:** in the same throwaway chat, CS
  extraction committed a snapshot (status ok) — its own gated strip
  and this extension's strip coexisted with no errors.
- **UI check:** the drawer block renders inside the standard chrome
  with the Panel Tweaks CUSTOM wash, content inset via `.osc_body`,
  checkbox + standard help icon aligned with the neighbouring
  Consistent Story block; two-column balance undisturbed.
  Screenshots: osc-drawer-block.png, osc-drawer-full.png.
- **Cleanup:** the throwaway chat file and its six automatic backups
  were deleted and disk-verified (`chats/` back to only the owner's
  real folder; no test character was ever created).
- Node tests: `test-compat-core.mjs` all assertions pass; Consistent
  Story (37/37) and Panel Tweaks (8/8) suites re-run clean.
