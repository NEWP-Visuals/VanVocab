# Changelog

## [Unreleased]

## [1.1.0] - 2026-12-05

### Added
- Added: `Stop` hooks count visible prose word swaps per day across Antigravity, Claude Code, and Codex.
- Added: `PreInvocation` rotates the 3 least-used daily words into a priority spotlight before each Antigravity turn.
- Added: `--backfill-today` scans today's transcripts to rebuild daily word usage counts.
- Added: `--reset-usage` clears today's tracked word usage counts.
- Added: `--status` shows daily swap counts, spotlight or soft-cooldown state, and recall wave progress.

### Changed
- Changed: Spaced recall runs in 3 tapering waves (`1–3d`, `9–11d`, `22–24d`) with 5-day and 10-day rest breaks.
- Changed: Words two or more uses ahead of underused cohort words move into soft cooldown.

### Fixed
- Fixed: Capped recall words rotate out so all words in a prior cohort circulate.

## [1.0.0] - 2026-12-05

### Added
- Added: Initial Antigravity plugin with a 600-word starter bank, custom word curation, and hover popups.
