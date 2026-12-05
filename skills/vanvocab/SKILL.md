---
name: vanvocab
description: Inspect, reroll, preview, pin, exclude, or tune VanVocab — the inline daily vocabulary and spaced-recall working-diction trainer.
---

# VanVocab

VanVocab weaves a curated daily cohort of expressive English words (plus multi-day spaced-recall callbacks) seamlessly into Antigravity's user-facing prose via 1-for-1 plain-English swap triggers, paired with dotted-underline multi-definition hover popups (`rules/AGENTS.md`).

All user state (settings overrides, pins, exclusions, rerolls, and spaced-recall history) persists in `PLUGIN_DATA` (`~/.gemini/config/plugin-data/vanvocab/` by default), keeping the plugin bundle clean across updates. A `SessionStart` hook (`hooks.json`) automatically refreshes `rules/AGENTS.md` whenever the study day rolls over at `04:00` local time.

## Locating & Running the CLI

`scripts/vanvocab.cjs` sits two levels above this skill file (`../../scripts/vanvocab.cjs` relative to `skills/vanvocab/SKILL.md`). Resolve that path from the active plugin directory and run with Node.js (`node <plugin-dir>/scripts/vanvocab.cjs <flag>`):

- `--status` — Show the current study date, today's active primary words (with swap triggers, pronunciations, definitions, forms, and examples), spaced-recall echoes from prior days, and settings.
- `--preview [YYYY-MM-DD]` — Preview tomorrow's cohort (default) or any `YYYY-MM-DD` date.
- `--reroll` — Pick a fresh cohort for today, update `rules/AGENTS.md` immediately, and reset today's session ledger.
- `--pin <word>` / `--unpin <word>` — Pin or unpin a word in user settings and sync immediately.
- `--exclude <word>` / `--include <word>` — Permanently skip or restore a word from future cohorts and sync immediately.
- `--count <1..15>` — Set `wordsPerDay` (`1..15`, default `6`) and sync immediately.
- `--echoes <0..8>` — Set `echoCount` (`0..8`, default `4`) and sync immediately.
- `--cross-sync <on|off>` — Opt in or out of syncing plain-text rules into `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` (default `off`).
- `--sync [--quiet]` — Force-regenerate `rules/AGENTS.md` (and optional cross-provider rule files if `--cross-sync on`).

## Settings Reference

Defaults ship in `vanvocab-settings.json`; user overrides are written to `PLUGIN_DATA/settings.json`:

- `enabled` (`boolean`): Master toggle for rule sync.
- `wordsPerDay` (`1..15`): Number of daily primary words injected (default `6`).
- `includeSpacedEcho` (`boolean`): Master toggle for spaced-recall callback words from prior cohorts (default `true`).
- `echoCount` (`0..8`): Number of spaced-recall words included once prior cohorts exist (default `4`).
- `echoLags` (`number[]`): Day offsets for spaced-recall lookbacks (default `[1, 3, 7, 14]`).
- `studyStartDate` (`YYYY-MM-DD`): Earliest study date eligible for spaced-recall lookbacks (auto-recorded on first run).
- `rolloverHourLocal` (`0..23`): Local hour when the study day advances (default `4`).
- `syncOtherProviders` (`boolean`): Also sync plain-text marked blocks to `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` (default `false`).
- `pinnedWords` (`string[]`): Words pinned into today's active cohort.
- `excludedWords` (`string[]`): Words permanently skipped from selection.
