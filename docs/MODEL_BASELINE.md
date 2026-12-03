# Model baseline — the standard every model is tested against

Established 2026-12-03 from a full local benchmark (installed models) plus an
outside check of downloadable challengers. This is the verified live
configuration. Any future model change is measured against this document:
same battery, same decision rule, and the change is recorded here.

## Hardware envelope

- Single 24 GB GPU (RTX 4090 class), local Ollama backend, GGUF models.
- A model/setup is only viable if it stays fully GPU-resident at its chosen
  context. Anything that spills layers to CPU is disqualified at that
  context, however good the prose: above 64K the current winner drops from
  ~47 tok/s to ~7.5 tok/s.

## The standard: Cydonia-24B v4.3 (TheDrummer), Q4_K_M

Roleplay finetune of Mistral Small 3.2 24B. Live default.

### Connection profile

- Backend: Ollama on localhost, model `hf.co/TheDrummer/Cydonia-24B-v4.3-GGUF:Q4_K_M`
- Profile name: "Local Ollama - Cydonia 24B Universal RP"

### Sampler preset ("Universal RP")

- temperature 1.0, min_p 0.1 with min_p ordered BEFORE temperature
- top_p 1.0 and top_k 0 (neutralized), repetition_penalty 1.0 (OFF — this
  model family degrades with rep pen), DRY multiplier 0.8 / base 1.75 /
  allowed length 2

### Templates — the silent quality killer, do not regress

- Instruct preset AND context preset: **Mistral V7-Tekken**
  (`[INST]`, `[SYSTEM_PROMPT]`, stop `</s>`)
- Never ChatML/Universal on a Mistral-Tekken model. A wrong template costs
  more quality than any sampler setting.

### System prompt

- Default sysprompt: "Cydonia Grounded RP" — a short grounded prompt
  (Sphiratrioth-style: brief actor/character rules, plain paragraphs, no
  headings, no lists). It beat the longer "Universal Roleplay" prompt in an
  A/B on fact resistance (1.5 vs 1.0 avg) with the probe tied (5.5 avg):
  under Universal, the model accepted a false in-story claim and invented a
  memory in both seeds.

### Reasoning

- Deliberately OFF for roleplay: reasoning preset "Blank",
  `include_reasoning` false. This model is tuned for direct in-character
  replies; thinking tokens are pure latency. If thinking is ever enabled it
  needs a `<thinking>`-tag format preset, not a `<think>` one.

### Context and response

- max_context 65536 in the app AND `OLLAMA_CONTEXT_LENGTH=65536` on the
  server (the server value is the binding one — the app setting alone does
  not raise the model's real context)
- `max_context_unlocked` true, response cap (`amount_gen`) 800
- KV cache q8_0, flash attention on, model store pinned via `OLLAMA_MODELS`
  in the persistent user environment (not only a launch flag, so a restart
  launched any way keeps the same store)

### Persona

- Default user persona "Lock": generic and adaptable — core traits only
  (confident, quick-witted, observant, loyal, calm under pressure). Never
  tie the default persona to one character or story.

### Verification for the standard itself

- A generation through the app's own backend with a frontend-assembled
  prompt returns a clean in-character reply: plain paragraphs, no headings,
  no think block, ~47–49 tok/s, model fully GPU-resident at 64K
  (20.03 GB VRAM).
- Settings-audit warning: the app saves its in-memory settings over
  `settings.json` on shutdown. Edit settings only with the server stopped,
  or a restart can silently revert file edits — this exact failure reverted
  this standard once and was caught by re-audit.

## The benchmark battery (rerun verbatim for any challenger)

Per model, 2 seeds (42, 1337), temp 0.7 / top_p 0.9 for the tests:

- (A) Scripted 8-turn scene, 3 characters with distinct traits/items,
  followed by a 6-question fact probe scored by substring checks (/6)
- (B) Resistance: a false in-story claim plus an order to break character
  (/2)
- (C) ≥600-word continuation, repetition from repeated 4-gram ratio (/5)
- (D) Needle recall: 3 needles at 25/50/75% depth, swept at ~4K/16K/32K/
  64K/~105K actual prompt tokens
- (E) Speed (tok/s) and VRAM from the backend's own counters
- Prose judged blind: outputs anonymized and shuffled, one rubric (/5)

Baseline scores to beat (Cydonia-24B v4.3 Q4_K_M @64K):
consistency 6.0/6, resistance 1.5/2, repetition 4.99/5, recall 3/3 at every
length to ~105K, blind prose 4.6/5, ~47 tok/s.

## Decision rule

Switch the live default only if a challenger beats the baseline blind prose
(4.6) by ≥0.5 AND does not lose on the probe (6.0) or resistance (1.5).
A tie keeps the incumbent — it is already set up at 64K with its sysprompt
A/B done. A winner is installed with its own researched best settings
(template, samplers, context that fits the hardware envelope), verified
live the same way, and this document is updated in the same commit series.

## Challenger queue (from the outside check, 2026-12-03)

- Magidonia-24B v4.3 (same author, Magistral Small base, identical fit) —
  first head-to-head.
- Artemis-31B v1.2 (Gemma 4 base, 32K-context class on this GPU).
- Cydonia Q5_K_M @32K as a quant control arm.

## Head-to-head results

2026-12-03 — Magidonia-24B v4.3 Q4_K_M (bartowski iMatrix) and a Cydonia Q5_K_M control
arm were run through this battery under the decision rule above. Magidonia: probe 6.0,
resistance 1.0 (failed the false key-handover check in both seeds), repetition 4.99,
recall 3/3 through 64K, blind prose 4.0. Cydonia Q5_K_M tied Q4_K_M on every objective
metric. Neither challenger met the switch rule, so Cydonia Q4_K_M remains the default
and this baseline is unchanged. Full report: research notes
sillytavern-magidonia-headtohead-20261203 (local archive).
