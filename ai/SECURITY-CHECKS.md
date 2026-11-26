# Security + sensitivity checks — before EVERY GitHub push

Standing rule from the user (2026-11-26): always run a thorough security and
sensitivity check before any GitHub push. No push until the check passes
clean. GitHub is the backup — that is exactly why nothing sensitive may
ever be pushed.

## Allow-list (may be pushed)

- SillyTavern app code (upstream 1.19.1 + the user's code changes).
- Dedicated extensions that help the app (in `public/extensions/` and
  `third-party/`, when they are the user's own extension code).
- This `ai/` notes folder (notes only, no secrets, no user data).

## Block-list (never pushed)

- Generated images — any generated/test image.
- Extra characters — any character files.
- All of `data/` — characters, chats, personas, settings, world info.
- Chat logs, personas, and any user data.
- Secrets: API keys, tokens, passwords, credentials, `.env`, private keys,
  Cloudflare tokens, Ollama/Gemini keys, file paths with usernames.
- Logs, `.bak` files, test scripts, `packet-*.txt`, SD work-in-progress
  files that are not a finished dedicated extension.
- `.gemini/config.yaml` unless it is verified to hold no credentials.

## Pre-push checklist (every push, every time)

1. `git status --porcelain` and `git diff` — read every file in the push.
   Nothing goes in that has not been read.
2. Secret scan: grep the diff for keys/tokens/passwords/`Authorization`,
   `api_key`, `secret`, `BEGIN PRIVATE KEY`, and credential-like strings.
3. Sensitivity scan: no images, no characters, no chats, no personas,
   no names/emails/addresses, no user data of any kind.
4. `.gitignore` check: confirm `data/`, `third-party/` (if it holds user
   data), `.env`, logs, and images are ignored or explicitly excluded.
   A file that is not in the allow-list does not get pushed, even if git
   would include it.
5. Branch check: push to `custom` only. `release` is protected — it
   changes only by PR from `custom`.
6. If anything in the block-list is in the diff, stop. Remove it, or
   redact it, and re-run the check from step 1. Do not push around it.

## After the push

Re-check the pushed branch on GitHub (files list, not just the local diff)
and confirm nothing from the block-list landed. If it did, remove it
immediately and tell the user.
