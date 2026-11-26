# Notes — SillyTavern live setup (2026-11-26)

Verified live on the 4090, 2026-11-26. Re-verify before trusting any line
here; the live box is the source of truth, not this file.

## Install

- Location: primary box, SillyTavern repo (see workspace notes for path).
- Live branch: `custom`, HEAD `82b64a45c`, package.json 1.19.1
- Fork on GitHub: `release` and `custom` both still at `06bde939f`
  (1.19.0, Sep 14) — stale, unpushed. Live is ahead of the fork.
- Upstream `release` is at 1.19.1 (Nov 19). Live matches upstream 1.19.1
  exactly; all local customisation is uncommitted/untracked, not in git.
- Running: node PID 83760 since Nov 25 23:22 EST, :8000, st.hneil.net
- Model: Ollama 127.0.0.1:11434, Cydonia-24B-v4.3 Q4_K_M default
  (alternate stock Qwen3-30B). Preset + sysprompt `RP - Universal`
  (top_p 0.95, top_k 40, min_p 0.05, rep_pen 1.08), max_context 16384,
  Instruct Mistral V7-Tekken.
- VRAM fix in place: on-demand Ollama eviction keep_alive:0, ST keepAlive -1.

## Design choices

- `release` tracks upstream; `custom` is where the work lives.
  `release` is branch-protected (require PR, block force push/deletion),
  verified in GitHub Settings 2026-11-26. Nothing lands on `release`
  except by PR from `custom`.
- Push scope is ONLY the SillyTavern app + its dedicated extensions.
  Generated images, extra characters, and all of `data/` never go to GitHub.
- Inner thoughts are `*'...'*` everywhere, light-blue via global Regex + CSS.
- Persona assignments per character live in the workspace reference only,
  never in the repo.
- Scene Anchor v2.4: per-swipe scene saves, cap 40/chat, restore with NO
  model call. DRIFT 2026-11-26: its code is missing from the live box while
  its settings entry remains — check the UI, reinstall from the workspace
  scene-anchor source if wanted.
- Scene Anchor design (2026-11-26): in ContinuitySuite, anchor ONLY the
  scene BEFORE the latest reply. Store two versions: the scene before the
  swipe / before the latest message was generated, and the scene created
  after the swipe / after generation. On a swipe, the new generation
  anchors to the PRE-swipe version, so the swiped-away attempt cannot
  corrupt the new swipe. Trigger: full anchor run ONLY on a new turn (a
  new message from the user or another person after the character's
  reply); consecutive character generations with no new input are most
  likely a swipe, so reuse the older pre-reply anchor.
- Third-party extensions live: AIChatHelper, AutoFormatter,
  ContinuitySuite (new, Nov 25).
- Design call (2026-11-25, verified live in the CSS): custom extensions
  carry a yellow (#f5c518) settings title bar, so they are instantly
  identifiable as custom in the repo. Rule is in each extension's CSS
  with a "Keep on merge" comment, documented in each DESIGN.md, and
  covered by a test asserting the yellow rule and the exact colour.
- Settings drift 2026-11-26: disk `amount_gen` reads 220, Oct report said
  600. Verify temp + amount_gen in the UI before trusting either number.
- Auto Formatter v1.7.4 (2026-11-26): asterisk post-pass fixed — thoughts
  with punctuation outside the closing quote, multi-line spans, **bold**,
  spaced markers, short spans. Full detail in the workspace deep-dive
  report. New code loads on the next page reload; no server restart.
- False-memory traps are a model limit (~half of seeds on some characters);
  remedy is edit-out/swipe, not a prompt fix. Strict Qwen alternate exists
  for trap-heavy scenes.

## Full reference

Workspace: `sillytavern-rp/EXPERT-REFERENCE-2026-11-26.md` (Cola's working
reference) and `sillytavern-rp/REPORT.md` (Oct rebuild).
