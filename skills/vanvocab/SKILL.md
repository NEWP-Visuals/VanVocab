---
name: vanvocab
description: Inspect, curate, add, pin, exclude, reroll, or customize VanVocab vocabulary words and custom study lists — use whenever the user wants to view today's words or have an agent add, update, or curate a specific set of vocabulary words to sprinkle into chat.
---

# VanVocab

VanVocab weaves a daily or custom-curated cohort of expressive English words (plus multi-day spaced-recall callbacks) into Antigravity's user-facing prose via 1-for-1 plain-English swap triggers, paired with dotted-underline multi-definition hover popups (`rules/AGENTS.md`) where the active sense used in that sentence is highlighted in bold.

All user state (`custom-words.json`, `settings.json`, `usage-ledger.json`, pins, exclusions, rerolls, and spaced-recall history) persists in `~/.gemini/config/plugin-data/vanvocab/` (overridable with `VANVOCAB_DATA_DIR`), keeping `SessionStart`/`PreInvocation`/`Stop` hooks and CLI updates unified across plugin upgrades. `Stop` hooks automatically track actual prose usage across today's cohort and 3 tapering recall waves (`1–3d`, 5-day break, `9–11d`, 10-day break, `22–24d`) to randomly spotlight least-used words and place overused words on soft cooldown.

## Locating & Running the CLI

`scripts/vanvocab.cjs` sits two levels above this skill file (`../../scripts/vanvocab.cjs` relative to `skills/vanvocab/SKILL.md`). Resolve that path from the active plugin directory and run with Node.js (`node <plugin-dir>/scripts/vanvocab.cjs <flag>`):

### Agent Curation Workflow

1. **Add or update a single word:**
   ```bash
   node <plugin-dir>/scripts/vanvocab.cjs --add pellucid --pos adjective --pron puh-LOO-sid --swap "crystal clear" --def "translucently clear and effortlessly easy to understand" --forms "pellucid,pellucidly" --example "Pellucid error messages cut debugging time in half." --pin
   ```
2. **Batch-curate a themed or custom word list (`--upsert-json`):**
   - Pass a JSON array (or `@path/to/words.json`) containing objects with `word`, `pos` (`verb` | `adjective` | `noun`), `pronunciation` (`CAPS-syllable` stress style), a crisp 2–4 word `swap` trigger, `definition`, `forms`, and `example`.
   - Use `--clear-custom` before `--upsert-json` when replacing a curated set cleanly.
3. **Choose blend vs. custom-only mode (`--mode`):**
   - `--mode blend` (default): mixes `custom-words.json` into the 600-word starter bank (`data/words.json`), overriding matching words.
   - `--mode custom`: cycles *only* the user's curated `custom-words.json` set (falls back safely to the built-in bank if empty).
4. **Verify:** Run `--status` or `--list-custom` after curating so you can confirm the updated active cohort and mode.

### CLI Reference

- `--status` — Show today's active words, spaced-recall echoes, per-word usage counts, mode, custom word count, and settings.
- `--backfill-today` — Scan today's Antigravity, Claude, and Codex transcripts to rebuild today's usage counts and re-sync.
- `--reset-usage` — Clear today's usage counters in `usage-ledger.json` and re-sync immediately.
- `--preview [YYYY-MM-DD]` — Preview tomorrow's cohort (default) or any `YYYY-MM-DD` date.
- `--add <word> [--pos ...] [--pron ...] [--swap ...] [--def ...] [--forms ...] [--example ...] [--pin]` — Add or update a custom word.
- `--upsert-json <json-or-@file>` — Batch-add or update custom words from JSON.
- `--remove <word>` — Remove a word from `custom-words.json` (and unpin if pinned).
- `--list-custom` / `--clear-custom` — List or clear `custom-words.json`.
- `--mode <blend|custom>` — Blend custom words with the 600-word bank (`blend`) or rotate only custom words (`custom`).
- `--pin <word>` / `--unpin <word>` — Pin or unpin a word in `settings.json` and sync immediately.
- `--exclude <word>` / `--include <word>` — Skip or restore a word and sync immediately.
- `--reroll` — Pick a fresh cohort for today and sync immediately.
- `--count <1..15>` / `--echoes <0..8>` — Tune daily cohort size (default `6`) or spaced-recall count (default `4`).
- `--cross-sync <on|off>` — Opt in or out of plain-text rule sync for `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` (default `off`).
- `--sync [--quiet]` — Force-regenerate `rules/AGENTS.md` (and optional cross-provider rule files if `--cross-sync on`).
