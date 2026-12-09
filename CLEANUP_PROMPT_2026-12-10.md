# WeatherGPT repo cleanup — Tier 1 + Tier 2 (for Antigravity)

Verified by Muse against the repo on 2026-12-10 (file sizes, CI contents, README references all checked). Execute exactly this; Tier 3 is NOT approved yet — touch nothing listed there.

## Tier 1 — remove from git (use `git rm`; `.opencode/` may need `git rm -r`)
- `.opencode/` (entire folder)
- `FIX_PACK_PROMPT_2026-12-09.md`
- `DOCS/Memory.md`
- `DOCS/Phases.md`
- `public/favicon.png` (byte-size-identical duplicate of favicon.ico, referenced nowhere)

## Tier 2 — move screenshots out of public/
- `git mv public/screenshots DOCS/screenshots` (note: target is the existing uppercase `DOCS/` folder — do not create a lowercase `docs/`)
- Update every reference from `./public/screenshots/` to `./DOCS/screenshots/` in `README.md` (there are 13+).
- Update `scripts/capture-real-screenshots.mjs`: its output dir must point at the new location (`DOCS/screenshots` relative to repo root — check how OUT_DIR is currently expressed and adjust minimally).

## README Documentation table
- Remove the rows linking `DOCS/Memory.md` and `DOCS/Phases.md`. Leave all other rows (including Rules/CHECKLIST/Design_v2 — Tier 3 undecided).

## .gitignore
- Remove the `.env.example` line (the template should be trackable). If `.env.example` exists on disk and is untracked, stage it (`git add .env.example`).
- Append:
  ```
  # AI agent / tooling artifacts
  .opencode/
  FIX_PACK*.md
  GEMINI_DIAGNOSTIC*.md
  CHAT_UX_FIX_REPORT*.md
  ```

## Rules
- Do NOT delete or modify anything else: no Docker files, no community files, no DOCS/Rules.md, DOCS/CHECKLIST.md, DOCS/Design_v2.md, no capture-script removal.
- No commit, no push. Stage the changes with git rm/git mv/git add as above and leave them staged.
- After the moves: run `npm test` and `npm run build` — both must still pass (the build also proves no runtime code referenced the moved screenshots).
- Write a short report to `CLEANUP_REPORT_2026-12-10.md` in the repo root (leave untracked): what was removed/moved, README reference count updated, git status summary (staged), and test/build results.
