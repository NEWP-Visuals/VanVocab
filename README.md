# VanVocab

VanVocab is a vocabulary plugin for Google Antigravity. It replaces plain English phrases 1-for-1 with daily target words in agent chat replies.

Dedicated to Mr. Van Meter, high school English teacher.

## Chat Display Example

![Antigravity chat hover popup example](assets/chat-preview.svg)

In Antigravity chat, each target word shows a subtle dotted underline and no file icon. Move the pointer over the word to display its pronunciation and all numbered definitions:

```text
Checksum validation helps fortify the asset updater against truncated downloads.
                          .......
                          ┌────────────────────────────────────────────────────────────────────────────┐
                          │ fortify  (FOR-tuh-fy)                                                      │
                          │                                                                            │
                          │ 1. (v.) Harden or reinforce a system, structure, or boundary against       │
                          │         attack, corruption, or failure.                                    │
                          │                                                                            │
                          │ 2. (v.) Invigorate or strengthen someone mentally, morally, or physically. │
                          │                                                                            │
                          │ 3. (v.) Enrich food, drink, or spirits by adding nutrients or alcohol.     │
                          └────────────────────────────────────────────────────────────────────────────┘
```

## Functions

- **600-Word Bank:** Supplies 200 verbs, 200 adjectives, and 200 nouns in `data/words.json`.
- **Spaced Recall:** Prioritizes 6 daily words and cycles 4 words from `1`, `3`, `7`, and `14` days ago.
- **Daily Rollover:** Updates `rules/AGENTS.md` at `04:00` local time through the `SessionStart` hook in `hooks.json`.
- **Code Protection:** Applies word swaps only to English prose, never to code, commands, links, or commit messages.
- **Persistent State:** Saves user settings, pinned words, excluded words, and history in `PLUGIN_DATA`.

## Install and Enable

### Option 1: Antigravity CLI

1. Install the plugin from GitHub:
   ```bash
   agy plugin install https://github.com/NEWP-Visuals/VanVocab
   ```
2. Enable the plugin:
   ```bash
   agy plugin enable vanvocab
   ```
3. Check the plugin status:
   ```bash
   agy plugin list
   ```

### Option 2: Manual Copy

1. Copy the `vanvocab` folder to `~/.gemini/config/plugins/vanvocab/` (global) or `.agents/plugins/vanvocab/` (workspace).
2. Open **Customizations > Installed** in Antigravity and set **VanVocab** to **On**.

## Commands

Type `/vanvocab` in chat, or run the CLI from the plugin directory:

| Command | Action |
| :--- | :--- |
| `node ./scripts/vanvocab.cjs --status` | Show today's active words, spaced-recall words, and settings. |
| `node ./scripts/vanvocab.cjs --preview [YYYY-MM-DD]` | Preview tomorrow's cohort or a specific date. |
| `node ./scripts/vanvocab.cjs --reroll` | Select a new cohort for today and update `rules/AGENTS.md`. |
| `node ./scripts/vanvocab.cjs --pin <word>` | Pin a word into the active cohort (`--unpin <word>` removes it). |
| `node ./scripts/vanvocab.cjs --exclude <word>` | Skip a word from future selection (`--include <word>` restores it). |
| `node ./scripts/vanvocab.cjs --count <1..15>` | Set the daily word count (default `6`). |
| `node ./scripts/vanvocab.cjs --echoes <0..8>` | Set the spaced-recall word count (default `4`). |
| `node ./scripts/vanvocab.cjs --cross-sync <on\|off>` | Toggle plain-text rule sync for `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`. |

## License

MIT License. See [LICENSE](LICENSE).
