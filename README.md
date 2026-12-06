# VanVocab

VanVocab is a vocabulary plugin for Google Antigravity. It sprinkles a daily or custom-curated set of target words 1-for-1 into agent chat replies. Ask the agent in chat to add, pin, exclude, or curate a specific set of vocabulary words at any time.

Dedicated to Mr. Van Meter, high school English teacher.

## Chat Display Example

![Antigravity chat hover popup example](assets/chat-preview.svg)

In Antigravity chat, each target word shows a subtle dotted underline and no file icon. Move the pointer over the word to display its pronunciation and all numbered definitions, with the active sense row shown in bold:

```text
Checksum validation helps fortify the asset updater against truncated downloads.
                          .......
                          ┌──────────────────────────────────────────────────────────────────────────────┐
                          │ fortify  (FOR-tuh-fy)                                                        │
                          │                                                                              │
                          │ ▸ 𝟭. (𝘃.) 𝗛𝗮𝗿𝗱𝗲𝗻 𝗼𝗿 𝗿𝗲𝗶𝗻𝗳𝗼𝗿𝗰𝗲 𝗮 𝘀𝘆𝘀𝘁𝗲𝗺, 𝘀𝘁𝗿𝘂𝗰𝘁𝘂𝗿𝗲, 𝗼𝗿 𝗯𝗼𝘂𝗻𝗱𝗮𝗿𝘆 𝗮𝗴𝗮𝗶𝗻𝘀𝘁   │
                          │           𝗮𝘁𝘁𝗮𝗰𝗸, 𝗰𝗼𝗿𝗿𝘂𝗽𝘁𝗶𝗼𝗻, 𝗼𝗿 𝗳𝗮𝗶𝗹𝘂𝗿𝗲.                                  │
                          │                                                                              │
                          │ 2. (v.) Invigorate or strengthen someone mentally, morally, or physically.   │
                          │                                                                              │
                          │ 3. (v.) Enrich food, drink, or spirits by adding nutrients or alcohol.       │
                          └──────────────────────────────────────────────────────────────────────────────┘
```

## Functions

- **Agent Word Curation:** Ask the agent in chat to add, update, pin, or curate a specific set of target words (`custom-words.json`), or set `--mode custom` to cycle only your list.
- **600-Word Starter Bank:** Supplies 200 verbs, 200 adjectives, and 200 nouns in `data/words.json`, ready to use alone or blended with custom words.
- **Spaced Recall & Usage Balancing:** Prioritizes 6 daily words and circulates prior cohorts across 3 tapering waves (`1–3d`, 5-day rest, `9–11d`, 10-day rest, `22–24d`), while `Stop` hooks track real per-word prose usage across turns to randomly spotlight least-used words and place overused words on soft cooldown.
- **Daily Rollover:** Updates `rules/AGENTS.md` at `04:00` local time through the `SessionStart` hook in `hooks.json`.
- **Code Protection:** Applies word swaps only to English prose, never to code, commands, links, or commit messages.
- **Persistent State:** Saves custom words, user settings, pinned words, excluded words, and history in `~/.gemini/config/plugin-data/vanvocab/`.

## Curate Your Word List

Ask Antigravity in plain language (or type `/vanvocab`) to update your word set:

- *"Add `pellucid`, `trenchant`, and `halcyon` to my VanVocab words and pin them for today."*
- *"Curate a custom 12-word list of analytical verbs and switch VanVocab to custom-only mode."*
- *"Exclude `cant` and switch back to blending my custom words with the 600-word bank."*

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
| `node ./scripts/vanvocab.cjs --status` | Show today's active words, spaced-recall words, usage counts, mode, and settings. |
| `node ./scripts/vanvocab.cjs --backfill-today` | Scan today's Antigravity, Claude, and Codex transcripts to backfill usage counts. |
| `node ./scripts/vanvocab.cjs --reset-usage` | Reset today's tracked usage counts and re-sync rule files. |
| `node ./scripts/vanvocab.cjs --preview [YYYY-MM-DD]` | Preview tomorrow's cohort or a specific date. |
| `node ./scripts/vanvocab.cjs --add <word> [--pos ...] [--pron ...] [--swap ...] [--def ...] [--pin]` | Add or update a custom word in `custom-words.json`. |
| `node ./scripts/vanvocab.cjs --upsert-json <json-or-@file>` | Batch-add or update custom words from JSON. |
| `node ./scripts/vanvocab.cjs --remove <word>` | Remove a custom word from `custom-words.json`. |
| `node ./scripts/vanvocab.cjs --list-custom` | List all words saved in `custom-words.json`. |
| `node ./scripts/vanvocab.cjs --clear-custom` | Clear `custom-words.json` and reset mode to `blend`. |
| `node ./scripts/vanvocab.cjs --mode <blend\|custom>` | Blend custom words with the 600-word bank (`blend`) or rotate only custom words (`custom`). |
| `node ./scripts/vanvocab.cjs --reroll` | Select a new cohort for today and update `rules/AGENTS.md`. |
| `node ./scripts/vanvocab.cjs --pin <word>` | Pin a word into the active cohort (`--unpin <word>` removes it). |
| `node ./scripts/vanvocab.cjs --exclude <word>` | Skip a word from future selection (`--include <word>` restores it). |
| `node ./scripts/vanvocab.cjs --count <1..15>` | Set the daily word count (default `6`). |
| `node ./scripts/vanvocab.cjs --echoes <0..8>` | Set the spaced-recall word count (default `4`). |
| `node ./scripts/vanvocab.cjs --cross-sync <on\|off>` | Toggle plain-text rule sync for `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md`. |

## License

MIT License. See [LICENSE](LICENSE).
