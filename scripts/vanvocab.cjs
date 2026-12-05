#!/usr/bin/env node
'use strict';

/**
 * VanVocab — Portable cross-platform working-vocabulary plugin engine.
 * Dedicated to Mr. Van Meter.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const PLUGIN_ROOT = path.resolve(__dirname, '..');
const WORDS_PATH = path.join(PLUGIN_ROOT, 'data', 'words.json');
const DEFAULT_SETTINGS_PATH = path.join(PLUGIN_ROOT, 'vanvocab-settings.json');
const DATA_DIR = process.env.VANVOCAB_DATA_DIR || path.join(os.homedir(), '.gemini', 'config', 'plugin-data', 'vanvocab');

const USER_SETTINGS_PATH = path.join(DATA_DIR, 'settings.json');
const CUSTOM_WORDS_PATH = path.join(DATA_DIR, 'custom-words.json');
const LEDGER_PATH = path.join(DATA_DIR, 'session-ledger.json');
const REROLLS_PATH = path.join(DATA_DIR, 'rerolls.json');
const SYNC_STATE_PATH = path.join(DATA_DIR, 'sync-state.json');
const HISTORY_PATH = path.join(DATA_DIR, 'cohort-history.json');
const INSTALL_META_PATH = path.join(DATA_DIR, 'install-meta.json');

const GEMINI_RULE_PATH = path.join(PLUGIN_ROOT, 'rules', 'AGENTS.md');
const CLAUDE_RULE_PATH = path.join(os.homedir(), '.claude', 'CLAUDE.md');
const CODEX_RULE_PATH = path.join(os.homedir(), '.codex', 'AGENTS.md');

const MARKER_START = '<!-- VANVOCAB:START -->';
const MARKER_END = '<!-- VANVOCAB:END -->';
const RULE_TEMPLATE_VERSION = 'vanvocab-v2';
const LEDGER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_ECHO_LAGS = [1, 3, 7, 14];
const HISTORY_RETENTION_DAYS = 120;
const REROLL_RETENTION_DAYS = 60;

function readJsonSafe(filePath, fallback) {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeTextAtomic(filePath, text) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  fs.writeFileSync(tmp, text, 'utf8');
  try {
    fs.renameSync(tmp, filePath);
  } catch {
    fs.writeFileSync(filePath, text, 'utf8');
    try { fs.unlinkSync(tmp); } catch { /* ignore */ }
  }
}

function writeJsonAtomic(filePath, data) {
  writeTextAtomic(filePath, JSON.stringify(data, null, 2) + '\n');
}

function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled(arr, seedStr) {
  const out = arr.slice();
  const rng = mulberry32(fnv1a(seedStr));
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const tmp = out[i];
    out[i] = out[j];
    out[j] = tmp;
  }
  return out;
}

function formatLocalYmd(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function getStudyDate(nowMs, rolloverHourLocal) {
  const hour = Number.isFinite(rolloverHourLocal) ? Math.max(0, Math.min(23, rolloverHourLocal)) : 4;
  const shifted = new Date(nowMs - hour * 60 * 60 * 1000);
  return formatLocalYmd(shifted);
}

function shiftYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
}

function ymdToEpochDays(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

function isValidYmd(str) {
  return typeof str === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(str);
}

function inferStudyStartDate(fallbackToday) {
  const meta = readJsonSafe(INSTALL_META_PATH, null);
  if (meta && isValidYmd(meta.firstStudyDate)) return meta.firstStudyDate;

  const candidates = [];
  const history = readJsonSafe(HISTORY_PATH, {});
  for (const k of Object.keys(history || {})) {
    if (isValidYmd(k)) candidates.push(k);
  }
  const ledger = readJsonSafe(LEDGER_PATH, {});
  for (const v of Object.values(ledger || {})) {
    if (v && isValidYmd(v.studyDate)) candidates.push(v.studyDate);
  }
  if (candidates.length === 0) return fallbackToday;
  candidates.sort();
  return candidates[0];
}

function loadRawMergedSettings() {
  const defaults = readJsonSafe(DEFAULT_SETTINGS_PATH, {});
  const user = readJsonSafe(USER_SETTINGS_PATH, {});
  return {
    ...(defaults && typeof defaults === 'object' ? defaults : {}),
    ...(user && typeof user === 'object' ? user : {}),
  };
}

function loadUserOverrides() {
  const user = readJsonSafe(USER_SETTINGS_PATH, {});
  return user && typeof user === 'object' && !Array.isArray(user) ? user : {};
}

function loadSettings(nowMs = Date.now()) {
  const raw = loadRawMergedSettings();
  const wordsPerDayRaw = Number(raw.wordsPerDay);
  const wordsPerDay = Number.isFinite(wordsPerDayRaw) ? Math.max(1, Math.min(15, Math.round(wordsPerDayRaw))) : 6;
  const echoRaw = Number(raw.echoCount);
  const echoCount = Number.isFinite(echoRaw) ? Math.max(0, Math.min(8, Math.round(echoRaw))) : 4;
  const rolloverRaw = Number(raw.rolloverHourLocal);
  const rolloverHourLocal = Number.isFinite(rolloverRaw) ? Math.max(0, Math.min(23, Math.round(rolloverRaw))) : 4;

  let echoLags = DEFAULT_ECHO_LAGS.slice();
  if (Array.isArray(raw.echoLags)) {
    const parsedLags = [...new Set(
      raw.echoLags
        .map((n) => Math.round(Number(n)))
        .filter((n) => Number.isFinite(n) && n >= 1 && n <= 90)
    )].sort((a, b) => a - b);
    if (parsedLags.length > 0) echoLags = parsedLags;
  }

  const todayFallback = getStudyDate(nowMs, rolloverHourLocal);
  const studyStartDate = isValidYmd(raw.studyStartDate)
    ? raw.studyStartDate
    : inferStudyStartDate(todayFallback);

  return {
    enabled: raw.enabled !== false,
    sourceMode: raw.sourceMode === 'custom' ? 'custom' : 'blend',
    wordsPerDay,
    includeSpacedEcho: raw.includeSpacedEcho !== false && raw.includeYesterdayEcho !== false,
    echoCount,
    echoLags,
    studyStartDate,
    rolloverHourLocal,
    syncOtherProviders: raw.syncOtherProviders === true,
    pinnedWords: Array.isArray(raw.pinnedWords) ? raw.pinnedWords.map((w) => String(w).toLowerCase().trim()).filter(Boolean) : [],
    excludedWords: Array.isArray(raw.excludedWords) ? raw.excludedWords.map((w) => String(w).toLowerCase().trim()).filter(Boolean) : [],
  };
}

function normalizePos(pos) {
  const p = String(pos || '').toLowerCase().trim();
  if (p === 'verb' || p === 'v' || p === 'v.') return 'verb';
  if (p === 'adjective' || p === 'adj' || p === 'adj.') return 'adjective';
  if (p === 'noun' || p === 'n' || p === 'n.') return 'noun';
  return 'noun';
}

function normalizeWordEntry(item, fallback = null) {
  if (!item || typeof item !== 'object') return null;
  const word = String(item.word || '').toLowerCase().trim();
  if (!word) return null;

  const pos = normalizePos(item.pos || fallback?.pos);
  const pronunciation = String(item.pronunciation ?? item.pron ?? fallback?.pronunciation ?? '').trim();
  const definition = String(item.definition ?? item.def ?? fallback?.definition ?? 'custom vocabulary word').trim();
  const rawSwap = String(item.swap ?? fallback?.swap ?? '').trim();
  const swap = rawSwap || conciseGloss(definition, 32);

  let forms = [];
  if (Array.isArray(item.forms)) {
    forms = item.forms.map((f) => String(f).trim()).filter(Boolean);
  } else if (typeof item.forms === 'string') {
    forms = item.forms.split(',').map((f) => f.trim()).filter(Boolean);
  } else if (Array.isArray(fallback?.forms)) {
    forms = fallback.forms.map((f) => String(f).trim()).filter(Boolean);
  }
  if (forms.length === 0) forms = [word];

  const example = String(item.example ?? fallback?.example ?? '').trim();

  return {
    word,
    pos,
    pronunciation,
    definition,
    forms,
    example,
    swap,
    custom: true,
  };
}

function loadCustomWords() {
  const raw = readJsonSafe(CUSTOM_WORDS_PATH, []);
  if (!Array.isArray(raw)) return [];
  const byWord = new Map();
  for (const item of raw) {
    const norm = normalizeWordEntry(item);
    if (norm) byWord.set(norm.word, norm);
  }
  return [...byWord.values()];
}

function mergeWordPool(builtInWords, customWords, sourceMode) {
  const base = Array.isArray(builtInWords) ? builtInWords : [];
  const custom = Array.isArray(customWords) ? customWords : [];
  if (sourceMode === 'custom' && custom.length > 0) {
    return custom;
  }
  if (custom.length === 0) return base;

  const customMap = new Map(custom.map((w) => [w.word.toLowerCase(), w]));
  const merged = [];
  const seen = new Set();
  for (const w of base) {
    if (!w || !w.word) continue;
    const key = w.word.toLowerCase();
    seen.add(key);
    merged.push(customMap.get(key) || w);
  }
  for (const cw of custom) {
    if (!seen.has(cw.word)) {
      seen.add(cw.word);
      merged.push(cw);
    }
  }
  return merged;
}

function shuffleBuckets(arr, bucketCount, seedPrefix) {
  if (arr.length === 0) return [];
  const k = Math.max(1, Math.min(bucketCount, arr.length));
  const out = [];
  for (let b = 0; b < k; b++) {
    const start = Math.floor((b * arr.length) / k);
    const end = Math.floor(((b + 1) * arr.length) / k);
    const slice = arr.slice(start, end);
    out.push(...shuffled(slice, `${seedPrefix}:b${b}`));
  }
  return out;
}

function buildBalancedCycle(words, excludedSet, seedPrefix) {
  const verbs = [];
  const adjectives = [];
  const nouns = [];
  for (const w of words) {
    if (!w || !w.word || excludedSet.has(w.word.toLowerCase())) continue;
    if (w.pos === 'verb') verbs.push(w);
    else if (w.pos === 'adjective') adjectives.push(w);
    else nouns.push(w);
  }

  const sv = shuffleBuckets(verbs, 4, `${seedPrefix}:verb`);
  const sa = shuffleBuckets(adjectives, 4, `${seedPrefix}:adjective`);
  const sn = shuffleBuckets(nouns, 4, `${seedPrefix}:noun`);

  const maxLen = Math.max(sv.length, sa.length, sn.length);
  const cycle = [];
  for (let i = 0; i < maxLen; i++) {
    if (i < sv.length) cycle.push(sv[i]);
    if (i < sa.length) cycle.push(sa[i]);
    if (i < sn.length) cycle.push(sn[i]);
  }
  return cycle;
}

function selectBaseCohort(words, studyDate, wordsPerDay, excludedSet, rerollOffset) {
  const epochDays = ymdToEpochDays(studyDate);
  const approxPoolSize = Math.max(1, words.filter((w) => !excludedSet.has(w.word.toLowerCase())).length);
  const daysPerCycle = Math.max(1, Math.floor(approxPoolSize / wordsPerDay));
  const cycleIdx = Math.floor(epochDays / daysPerCycle);

  const cycle = buildBalancedCycle(words, excludedSet, `lexicon-v1:${cycleIdx}`);
  if (cycle.length === 0) return [];

  if (!rerollOffset || rerollOffset <= 0) {
    const slotInCycle = ((epochDays % daysPerCycle) + daysPerCycle) % daysPerCycle;
    const start = (slotInCycle * wordsPerDay) % cycle.length;
    const out = [];
    for (let i = 0; i < Math.min(wordsPerDay, cycle.length); i++) {
      out.push(cycle[(start + i) % cycle.length]);
    }
    return out;
  }

  const rerollCycle = buildBalancedCycle(words, excludedSet, `lexicon-reroll:${studyDate}:${rerollOffset}`);
  const baseWords = new Set(selectBaseCohort(words, studyDate, wordsPerDay, excludedSet, 0).map((w) => w.word));
  const fresh = rerollCycle.filter((w) => !baseWords.has(w.word));
  const source = fresh.length >= wordsPerDay ? fresh : rerollCycle;
  return source.slice(0, Math.min(wordsPerDay, source.length));
}

function loadCohortHistory() {
  const raw = readJsonSafe(HISTORY_PATH, {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function ensureInstallMeta(studyStartDate) {
  const meta = readJsonSafe(INSTALL_META_PATH, null);
  if (!meta || !isValidYmd(meta.firstStudyDate)) {
    writeJsonAtomic(INSTALL_META_PATH, {
      firstStudyDate: studyStartDate,
      createdAt: new Date().toISOString(),
    });
  }
}

function ensureHistoryBackfilled(history, today, settings, rerollsMap, words, excludedSet) {
  let dirty = false;
  const earliestAllowed = shiftYmd(today, -30);
  const floorDate = settings.studyStartDate > earliestAllowed ? settings.studyStartDate : earliestAllowed;
  const startDays = ymdToEpochDays(floorDate);
  const endDays = ymdToEpochDays(shiftYmd(today, -1));

  for (let d = startDays; d <= endDays; d++) {
    const dt = new Date(d * 86400000);
    const ymd = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
    if (!Array.isArray(history[ymd]) || history[ymd].length === 0) {
      const rerollOffset = Number(rerollsMap?.[ymd] || 0);
      const base = selectBaseCohort(words, ymd, settings.wordsPerDay, excludedSet, rerollOffset);
      if (base.length > 0) {
        history[ymd] = base.map((w) => w.word.toLowerCase());
        dirty = true;
      }
    }
  }
  return dirty;
}

function recordCohortInHistory(history, studyDate, cohort) {
  let dirty = false;
  if (Array.isArray(cohort) && cohort.length > 0) {
    const nextWords = cohort.map((w) => String(w.word || '').toLowerCase()).filter(Boolean);
    const prev = history[studyDate];
    if (!Array.isArray(prev) || prev.length !== nextWords.length || prev.some((w, idx) => w !== nextWords[idx])) {
      history[studyDate] = nextWords;
      dirty = true;
    }
  }
  const cutoff = shiftYmd(studyDate, -HISTORY_RETENTION_DAYS);
  for (const k of Object.keys(history)) {
    if (!isValidYmd(k) || k < cutoff) {
      delete history[k];
      dirty = true;
    }
  }
  return dirty;
}

function selectSpacedEchoes(studyDate, settings, rerollsMap, words, byWord, excludedSet, seen, historyMap) {
  if (!settings.includeSpacedEcho || settings.echoCount <= 0) return [];

  const getPriorCohortWords = (priorDate) => {
    const recorded = historyMap?.[priorDate];
    if (Array.isArray(recorded) && recorded.length > 0) {
      const mapped = recorded
        .map((w) => byWord.get(String(w).toLowerCase()))
        .filter((w) => w && w.word && !excludedSet.has(w.word.toLowerCase()));
      if (mapped.length > 0) return mapped;
    }
    const rerollOffset = Number(rerollsMap?.[priorDate] || 0);
    return selectBaseCohort(words, priorDate, settings.wordsPerDay, excludedSet, rerollOffset);
  };

  const echoes = [];
  const pickedPerDate = new Map();

  // Pass 1: Scheduled spaced horizons (e.g. 1d, 3d, 7d, 14d)
  for (let slotIdx = 0; slotIdx < settings.echoLags.length && echoes.length < settings.echoCount; slotIdx++) {
    const lag = settings.echoLags[slotIdx];
    const priorDate = shiftYmd(studyDate, -lag);
    if (priorDate < settings.studyStartDate || priorDate >= studyDate) continue;

    const priorWords = getPriorCohortWords(priorDate);
    if (priorWords.length === 0) continue;

    const perm = shuffled(priorWords, `lexicon-recall-v1:${priorDate}`);
    const startIdx = slotIdx % perm.length;
    let pick = null;
    for (let offset = 0; offset < perm.length; offset++) {
      const candidate = perm[(startIdx + offset) % perm.length];
      if (candidate && candidate.word && !seen.has(candidate.word.toLowerCase())) {
        pick = candidate;
        break;
      }
    }
    if (!pick) continue;

    seen.add(pick.word.toLowerCase());
    pickedPerDate.set(priorDate, (pickedPerDate.get(priorDate) || 0) + 1);
    echoes.push({ ...pick, echoDaysAgo: lag, echoDate: priorDate });
  }

  // Pass 2: Young-history / sparse backfill when fewer than echoCount horizons are mature
  if (echoes.length < settings.echoCount) {
    const maxHorizon = Math.max(...settings.echoLags, 14);
    const validPriorDates = [];
    for (let d = 1; d <= maxHorizon; d++) {
      const priorDate = shiftYmd(studyDate, -d);
      if (priorDate >= settings.studyStartDate && priorDate < studyDate) {
        validPriorDates.push({ lag: d, priorDate });
      }
    }

    while (echoes.length < settings.echoCount && validPriorDates.length > 0) {
      validPriorDates.sort((a, b) => {
        const countDiff = (pickedPerDate.get(a.priorDate) || 0) - (pickedPerDate.get(b.priorDate) || 0);
        return countDiff !== 0 ? countDiff : a.lag - b.lag;
      });

      let added = false;
      for (const entry of validPriorDates) {
        const priorWords = getPriorCohortWords(entry.priorDate);
        if (priorWords.length === 0) continue;
        const perm = shuffled(priorWords, `lexicon-recall-fill:${studyDate}:${entry.priorDate}`);
        const pick = perm.find((w) => w && w.word && !seen.has(w.word.toLowerCase()));
        if (!pick) continue;

        seen.add(pick.word.toLowerCase());
        pickedPerDate.set(entry.priorDate, (pickedPerDate.get(entry.priorDate) || 0) + 1);
        echoes.push({ ...pick, echoDaysAgo: entry.lag, echoDate: entry.priorDate });
        added = true;
        break;
      }
      if (!added) break;
    }
  }

  return echoes;
}

function resolveCohort(studyDate, settings, rerollsMap, words, historyMap = null) {
  const excludedSet = new Set(settings.excludedWords);
  const byWord = new Map(words.map((w) => [w.word.toLowerCase(), w]));
  const rerollOffset = Number(rerollsMap?.[studyDate] || 0);
  const history = historyMap || loadCohortHistory();

  const base = selectBaseCohort(words, studyDate, settings.wordsPerDay, excludedSet, rerollOffset);
  const chosen = [];
  const seen = new Set();

  for (const pw of settings.pinnedWords) {
    if (seen.has(pw)) continue;
    seen.add(pw);
    const found = byWord.get(pw);
    if (found) {
      chosen.push({ ...found, pinned: true });
    } else {
      chosen.push({
        word: pw,
        pos: 'pinned',
        pronunciation: '',
        definition: 'user-pinned vocabulary word',
        swap: pw,
        forms: [pw],
        example: '',
        pinned: true,
      });
    }
  }

  for (const item of base) {
    if (chosen.length >= Math.max(settings.wordsPerDay, settings.pinnedWords.length)) break;
    const key = item.word.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    chosen.push(item);
  }

  const echoes = selectSpacedEchoes(studyDate, settings, rerollsMap, words, byWord, excludedSet, seen, history);

  return { cohort: chosen, echoes, rerollOffset };
}

function posShort(pos) {
  if (pos === 'verb') return 'v.';
  if (pos === 'adjective') return 'adj.';
  if (pos === 'noun') return 'n.';
  return pos;
}

function conciseGloss(definition, maxLen = 68) {
  const clean = String(definition || '').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  let sliced = clean.slice(0, maxLen).replace(/\s+\S*$/, '').trim();
  if (!sliced) sliced = clean.slice(0, maxLen).trim();
  const trailingWordRe = /\s+(?:or|and|of|to|with|for|in|on|by|at|from|into|like|a|an|the|as|that|which|against|toward|across|between|through)$/i;
  let prev;
  do {
    prev = sliced;
    sliced = sliced.replace(/[,:;.\-]+$/, '').replace(trailingWordRe, '').trim();
  } while (sliced && sliced !== prev);
  return sliced || clean.slice(0, maxLen).replace(/[,:;.\-]+$/, '').trim();
}

function getSwapText(w) {
  const s = String(w?.swap || '').trim();
  if (s) return s;
  return conciseGloss(w?.definition || w?.word || '', 32);
}

function formatRuleBlock(studyDate, cohort, echoes, enabled, provider = 'plain') {
  if (!enabled || cohort.length === 0) {
    return `${MARKER_START}\n<!-- VanVocab disabled -->\n${MARKER_END}`;
  }

  const hasEchoes = echoes.length > 0;
  const intro = hasEchoes
    ? 'In every substantive user-facing reply (`>=2` sentences, including post-execution summaries), swap 2–3 plain defaults 1-for-1—**prioritizing today\'s cohort** (2+ swaps) while **occasionally cycling in 0–1 spaced-recall word** (~every 2–3 replies when its trigger fits naturally, never crowding out today\'s words):'
    : 'In every substantive user-facing reply (`>=2` sentences, including post-execution summaries), swap 2–3 plain defaults 1-for-1 with today\'s cohort:';

  const lines = [
    MARKER_START,
    `## VanVocab — Active Working Diction (${studyDate})`,
    '',
    intro,
    '',
    hasEchoes ? 'Today\'s cohort (primary):' : 'Today\'s cohort:',
  ];

  for (const w of cohort) {
    const swap = getSwapText(w);
    const gloss = conciseGloss(w.definition, 68);
    const pron = w.pronunciation ? `, ${w.pronunciation}` : '';
    lines.push(`- \`${swap}\` -> \`${w.word}\` (${posShort(w.pos)}${pron}: ${gloss})`);
  }

  if (hasEchoes) {
    lines.push('');
    lines.push('Spaced recall (prior days — weave in 0–1 occasionally to reinforce working memory):');
    for (const w of echoes) {
      const swap = getSwapText(w);
      const gloss = conciseGloss(w.definition, 68);
      const pron = w.pronunciation ? `, ${w.pronunciation}` : '';
      lines.push(`- \`${swap}\` -> \`${w.word}\` (${posShort(w.pos)}${pron}, ${w.echoDaysAgo || 1}d ago: ${gloss})`);
    }
  }

  lines.push('');
  lines.push('Rules:');
  const rotateClause = hasEchoes
    ? 'rotate across today\'s cohort over consecutive turns and sprinkle spaced-recall words periodically'
    : 'rotate across today\'s cohort over consecutive turns';
  lines.push(`- **1-for-1 precision, zero length inflation:** Substitute grammatical forms (\`-s\`, \`-ed\`, \`-ing\`, \`-ly\`) directly where the plain sense already occurs; ${rotateClause}; skip any word whose meaning does not genuinely fit.`);

  if (provider === 'gemini') {
    lines.push('- **Dotted-underline multi-sense hover popup (Antigravity prose ONLY):** Wrap each swapped vocabulary word inline as `<span title="lemma  (PRONUNCIATION)&#10;&#10;▸ 𝟭. (𝗽𝗼𝘀.) 𝗔𝗰𝘁𝗶𝘃𝗲 𝘀𝗲𝗻𝘀𝗲 𝘂𝘀𝗲𝗱 𝗶𝗻 𝘁𝗵𝗶𝘀 𝘀𝗲𝗻𝘁𝗲𝗻𝗰𝗲.&#10;&#10;2. (pos.) Other distinct dictionary sense (include all genuine senses across parts of speech, numbered 1..N)." style="text-decoration: underline dotted; text-underline-offset: 3px; cursor: help">word</span>`. Prefix `▸ ` and render **only** the numbered definition row (whichever sense `1..N` matches how the word is used in that sentence) in Unicode Mathematical Sans-Serif Bold (`𝟬𝟭𝟮𝟯𝟰𝟱𝟲𝟳𝟴𝟵 𝗔𝗕𝗖𝗗𝗘𝗙𝗚𝗛𝗜𝗝𝗞𝗟𝗠𝗡𝗢𝗣𝗤𝗥𝗦𝗧𝗨𝗩𝗪𝗫𝗬𝗭 𝗮𝗯𝗰𝗱𝗲𝗳𝗴𝗵𝗶𝗷𝗸𝗹𝗺𝗻𝗼𝗽𝗾𝗿𝘀𝘁𝘂𝘃𝘄𝘅𝘆𝘇`), keeping all other definition rows in normal weight. Keep the `<span>` on one Markdown line using `&#10;&#10;` for blank-line spacing, never put raw `"` or `>` or literal line breaks inside `title`, and never announce, bold, quote, or meta-comment on the word in prose.');
    lines.push('- **User-facing English prose ONLY:** Strictly exclude vocabulary swaps and `<span>` tags from source code, inline code backticks, fenced blocks, Mermaid labels, headings, file links, identifiers, comments, commit messages, worker/subagent briefs, ASD-STE100 manuals/changelogs, and terse ASG collab/wake messages.');
  } else {
    lines.push('- **Invisible:** Never announce, bold, quote, or flag vocabulary words.');
    lines.push('- **User-facing English prose ONLY:** Strictly exclude from source code, identifiers, comments, commit messages, worker/subagent briefs, ASD-STE100 manuals/changelogs, and terse ASG collab/wake messages.');
  }

  lines.push(MARKER_END);
  return lines.join('\n');
}

function upsertMarkedSection(existingText, newBlock, legacyRegex) {
  const text = String(existingText || '');
  const startIdx = text.indexOf(MARKER_START);
  const endIdx = text.indexOf(MARKER_END);

  if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
    const before = text.slice(0, startIdx);
    const after = text.slice(endIdx + MARKER_END.length);
    return `${before}${newBlock}${after}`.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
  }

  if (legacyRegex && legacyRegex.test(text)) {
    const replaced = text.replace(legacyRegex, newBlock);
    return replaced.replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
  }

  const trimmed = text.trimEnd();
  if (!trimmed) return `${newBlock}\n`;
  return `${trimmed}\n\n${newBlock}\n`;
}

function computeSyncSignature(studyDate, settings, cohort, echoes) {
  const payload = JSON.stringify({
    v: RULE_TEMPLATE_VERSION,
    studyDate,
    enabled: settings.enabled,
    sourceMode: settings.sourceMode,
    syncOtherProviders: settings.syncOtherProviders,
    cohort: cohort.map((w) => [w.word, w.swap || '', w.pronunciation || '', w.definition || '']),
    echoes: echoes.map((w) => [w.word, w.swap || '', w.pronunciation || '', w.echoDaysAgo || 1, w.definition || '']),
  });
  return crypto.createHash('sha1').update(payload).digest('hex');
}

function syncRuleFiles(studyDate, settings, rerolls, words, options = {}) {
  const excludedSet = new Set(settings.excludedWords);
  if (settings.enabled) {
    ensureInstallMeta(settings.studyStartDate);
  }

  const history = loadCohortHistory();
  let historyDirty = settings.enabled
    ? ensureHistoryBackfilled(history, studyDate, settings, rerolls, words, excludedSet)
    : false;

  const { cohort, echoes } = settings.enabled
    ? resolveCohort(studyDate, settings, rerolls, words, history)
    : { cohort: [], echoes: [] };

  if (settings.enabled && recordCohortInHistory(history, studyDate, cohort)) {
    historyDirty = true;
  }
  if (historyDirty) {
    writeJsonAtomic(HISTORY_PATH, history);
  }

  const signature = computeSyncSignature(studyDate, settings, cohort, echoes);
  const prevState = readJsonSafe(SYNC_STATE_PATH, null);

  if (
    !options.force &&
    prevState &&
    prevState.studyDate === studyDate &&
    prevState.signature === signature &&
    fs.existsSync(GEMINI_RULE_PATH)
  ) {
    return { synced: false, cohort, echoes };
  }

  const geminiBlock = formatRuleBlock(studyDate, cohort, echoes, settings.enabled, 'gemini');
  writeTextAtomic(GEMINI_RULE_PATH, `${geminiBlock}\n`);

  if (settings.syncOtherProviders) {
    const plainBlock = formatRuleBlock(studyDate, cohort, echoes, settings.enabled, 'plain');
    const legacyDailyLexiconRe = /<!-- DAILY-LEXICON:START -->[\s\S]*?<!-- DAILY-LEXICON:END -->/;

    if (fs.existsSync(CLAUDE_RULE_PATH) || fs.existsSync(path.dirname(CLAUDE_RULE_PATH))) {
      const existingClaude = fs.existsSync(CLAUDE_RULE_PATH) ? fs.readFileSync(CLAUDE_RULE_PATH, 'utf8') : '';
      const nextClaude = upsertMarkedSection(existingClaude, plainBlock, legacyDailyLexiconRe);
      if (nextClaude !== existingClaude) {
        writeTextAtomic(CLAUDE_RULE_PATH, nextClaude);
      }
    }

    if (fs.existsSync(CODEX_RULE_PATH) || fs.existsSync(path.dirname(CODEX_RULE_PATH))) {
      const existingCodex = fs.existsSync(CODEX_RULE_PATH) ? fs.readFileSync(CODEX_RULE_PATH, 'utf8') : '';
      const nextCodex = upsertMarkedSection(existingCodex, plainBlock, legacyDailyLexiconRe);
      if (nextCodex !== existingCodex) {
        writeTextAtomic(CODEX_RULE_PATH, nextCodex);
      }
    }
  }

  writeJsonAtomic(SYNC_STATE_PATH, {
    studyDate,
    signature,
    updatedAt: new Date().toISOString(),
  });

  return { synced: true, cohort, echoes };
}

function ensureSynced(studyDate, settings, rerolls, words) {
  return syncRuleFiles(studyDate, settings, rerolls, words, { force: false });
}

function parseCliArgs(argv) {
  const args = argv.slice(2);
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--provider' && args[i + 1]) out.provider = args[++i].toLowerCase();
    else if (a === '--event' && args[i + 1]) out.event = args[++i];
    else if (a === '--status') out.cmd = 'status';
    else if (a === '--sync') out.cmd = 'sync';
    else if (a === '--quiet') out.quiet = true;
    else if (a === '--reroll') out.cmd = 'reroll';
    else if (a === '--preview') {
      out.cmd = 'preview';
      if (args[i + 1] && !args[i + 1].startsWith('--')) out.dateArg = args[++i];
    } else if (a === '--pin') {
      if (!out.cmd && args[i + 1] && !args[i + 1].startsWith('--')) {
        out.cmd = 'pin';
        out.wordArg = args[++i];
      } else {
        out.pinAlso = true;
      }
    } else if (a === '--unpin' && args[i + 1]) {
      out.cmd = 'unpin';
      out.wordArg = args[++i];
    } else if (a === '--exclude' && args[i + 1]) {
      out.cmd = 'exclude';
      out.wordArg = args[++i];
    } else if (a === '--include' && args[i + 1]) {
      out.cmd = 'include';
      out.wordArg = args[++i];
    } else if (a === '--count' && args[i + 1]) {
      out.cmd = 'count';
      out.countArg = Number(args[++i]);
    } else if (a === '--echoes' && args[i + 1]) {
      out.cmd = 'echoes';
      out.echoesArg = Number(args[++i]);
    } else if (a === '--cross-sync' && args[i + 1]) {
      out.cmd = 'cross-sync';
      out.modeArg = args[++i].toLowerCase();
    } else if (a === '--add' && args[i + 1]) {
      out.cmd = 'add';
      out.wordArg = args[++i];
    } else if (a === '--pos' && args[i + 1]) {
      out.posArg = args[++i].toLowerCase().trim();
    } else if (a === '--pron' && args[i + 1]) {
      out.pronArg = args[++i];
    } else if (a === '--swap' && args[i + 1]) {
      out.swapArg = args[++i];
    } else if (a === '--def' && args[i + 1]) {
      out.defArg = args[++i];
    } else if (a === '--forms' && args[i + 1]) {
      out.formsArg = args[++i];
    } else if (a === '--example' && args[i + 1]) {
      out.exampleArg = args[++i];
    } else if (a === '--upsert-json' && args[i + 1]) {
      out.cmd = 'upsert-json';
      out.jsonArg = args[++i];
    } else if (a === '--remove' && args[i + 1]) {
      out.cmd = 'remove';
      out.wordArg = args[++i];
    } else if (a === '--list-custom') {
      out.cmd = 'list-custom';
    } else if (a === '--clear-custom') {
      out.cmd = 'clear-custom';
    } else if (a === '--mode' && args[i + 1]) {
      out.cmd = 'mode';
      out.modeArg = args[++i].toLowerCase().trim();
    }
  }
  return out;
}

function clearTodayLedgerEntries(studyDate) {
  const ledger = readJsonSafe(LEDGER_PATH, {});
  let changed = false;
  for (const [k, v] of Object.entries(ledger)) {
    if (v && v.studyDate === studyDate) {
      delete ledger[k];
      changed = true;
    }
  }
  if (changed) writeJsonAtomic(LEDGER_PATH, ledger);
}

function printStatusBlock(label, studyDate, cohort, echoes, settings, rerollOffset, customCount = 0) {
  console.log(`=== VanVocab (${label}: ${studyDate}${rerollOffset ? `, reroll #${rerollOffset}` : ''}) ===`);
  const echoSummary = settings.includeSpacedEcho
    ? `${settings.echoCount} (lags: ${settings.echoLags.join(',')}d, floor: ${settings.studyStartDate})`
    : '0';
  console.log(`Settings: enabled=${settings.enabled} | mode=${settings.sourceMode} | customWords=${customCount} | wordsPerDay=${settings.wordsPerDay} | echoes=${echoSummary} | rollover=${String(settings.rolloverHourLocal).padStart(2, '0')}:00 local | crossSync=${settings.syncOtherProviders}`);
  if (settings.pinnedWords.length) console.log(`Pinned: ${settings.pinnedWords.join(', ')}`);
  if (settings.excludedWords.length) console.log(`Excluded: ${settings.excludedWords.join(', ')}`);
  console.log('');
  cohort.forEach((w, idx) => {
    const meta = [w.pos, w.pronunciation].filter(Boolean).join(', ');
    const badges = `${w.pinned ? ' [pinned]' : ''}${w.custom ? ' [custom]' : ''}`;
    console.log(`${idx + 1}. ${w.word} (${meta})${badges}`);
    if (w.swap) console.log(`   Swap:    ${w.swap}`);
    console.log(`   Meaning: ${w.definition}`);
    if (w.forms && w.forms.length) console.log(`   Forms:   ${w.forms.join(', ')}`);
    if (w.example) console.log(`   Example: "${w.example}"`);
  });
  if (echoes.length) {
    console.log('');
    console.log('Spaced recall (prior days):');
    echoes.forEach((w) => console.log(`- ${w.word} (${w.pos}${w.pronunciation ? `, ${w.pronunciation}` : ''}, ${w.echoDaysAgo || 1}d ago [${w.echoDate || shiftYmd(studyDate, -1)}]${w.swap ? `, swap: ${w.swap}` : ''}) — ${w.definition}`));
  }
}

function runCli(cli) {
  const nowMs = Date.now();
  const builtInWords = readJsonSafe(WORDS_PATH, []);
  const customWords = loadCustomWords();
  const settings = loadSettings(nowMs);
  const words = mergeWordPool(builtInWords, customWords, settings.sourceMode);
  const rerolls = readJsonSafe(REROLLS_PATH, {});
  const today = getStudyDate(nowMs, settings.rolloverHourLocal);

  if (cli.cmd === 'sync') {
    syncRuleFiles(today, settings, rerolls, words, { force: true });
    if (!cli.quiet) {
      const targetMsg = settings.syncOtherProviders
        ? 'Antigravity, Claude Code, and Codex rule files'
        : 'Antigravity rules/AGENTS.md';
      console.log(`Synced VanVocab (${today}) to ${targetMsg}.`);
    }
    return;
  }

  if (cli.cmd === 'status') {
    const { cohort, echoes, rerollOffset } = resolveCohort(today, settings, rerolls, words);
    printStatusBlock('Today', today, cohort, echoes, settings, rerollOffset, customWords.length);
    return;
  }

  if (cli.cmd === 'preview') {
    const targetDate = isValidYmd(cli.dateArg) ? cli.dateArg : shiftYmd(today, 1);
    const { cohort, echoes, rerollOffset } = resolveCohort(targetDate, settings, rerolls, words);
    printStatusBlock('Preview', targetDate, cohort, echoes, settings, rerollOffset, customWords.length);
    return;
  }

  if (cli.cmd === 'reroll') {
    rerolls[today] = Number(rerolls[today] || 0) + 1;
    const cutoff = shiftYmd(today, -REROLL_RETENTION_DAYS);
    for (const k of Object.keys(rerolls)) {
      if (k < cutoff) delete rerolls[k];
    }
    writeJsonAtomic(REROLLS_PATH, rerolls);
    clearTodayLedgerEntries(today);
    syncRuleFiles(today, settings, rerolls, words, { force: true });
    const { cohort, echoes, rerollOffset } = resolveCohort(today, settings, rerolls, words);
    printStatusBlock('Rerolled', today, cohort, echoes, settings, rerollOffset, customWords.length);
    return;
  }

  if (cli.cmd === 'list-custom') {
    console.log(`=== VanVocab Custom Words (mode=${settings.sourceMode}, total=${customWords.length}) ===`);
    if (customWords.length === 0) {
      console.log('(none)');
      return;
    }
    customWords.forEach((w, idx) => {
      const meta = [w.pos, w.pronunciation].filter(Boolean).join(', ');
      console.log(`${idx + 1}. ${w.word} (${meta}) — swap: ${w.swap} — ${w.definition}`);
    });
    return;
  }

  if (cli.cmd === 'clear-custom') {
    writeJsonAtomic(CUSTOM_WORDS_PATH, []);
    const overrides = loadUserOverrides();
    if (overrides.sourceMode === 'custom') {
      overrides.sourceMode = 'blend';
      writeJsonAtomic(USER_SETTINGS_PATH, overrides);
    }
    clearTodayLedgerEntries(today);
    const updatedSettings = loadSettings(nowMs);
    const nextPool = mergeWordPool(builtInWords, [], updatedSettings.sourceMode);
    syncRuleFiles(today, updatedSettings, rerolls, nextPool, { force: true });
    console.log(`Cleared all custom words. sourceMode=${updatedSettings.sourceMode}.`);
    return;
  }

  if (cli.cmd === 'add') {
    const word = String(cli.wordArg || '').toLowerCase().trim();
    if (!word) {
      console.error('Provide a non-empty word.');
      process.exit(1);
    }
    const existingCustom = customWords.find((w) => w.word === word) || null;
    const existingBuiltIn = builtInWords.find((w) => w && w.word && w.word.toLowerCase() === word) || null;
    const fallback = existingCustom || existingBuiltIn || null;

    const entry = normalizeWordEntry({
      word,
      pos: cli.posArg,
      pronunciation: cli.pronArg,
      swap: cli.swapArg,
      definition: cli.defArg,
      forms: cli.formsArg,
      example: cli.exampleArg,
    }, fallback);

    const nextCustom = customWords.filter((w) => w.word !== word);
    nextCustom.push(entry);
    writeJsonAtomic(CUSTOM_WORDS_PATH, nextCustom);

    if (cli.pinAlso) {
      const overrides = loadUserOverrides();
      const currentPins = Array.isArray(overrides.pinnedWords)
        ? overrides.pinnedWords.map((w) => String(w).toLowerCase().trim()).filter(Boolean)
        : settings.pinnedWords;
      overrides.pinnedWords = [...new Set([...currentPins, word])];
      writeJsonAtomic(USER_SETTINGS_PATH, overrides);
    }

    clearTodayLedgerEntries(today);
    const updatedSettings = loadSettings(nowMs);
    const nextPool = mergeWordPool(builtInWords, nextCustom, updatedSettings.sourceMode);
    syncRuleFiles(today, updatedSettings, rerolls, nextPool, { force: true });
    console.log(`Saved custom word "${word}" (${entry.pos}). Total customWords: ${nextCustom.length}${cli.pinAlso ? ' [pinned]' : ''}.`);
    return;
  }

  if (cli.cmd === 'upsert-json') {
    let rawInput = cli.jsonArg || '';
    if (rawInput.startsWith('@')) {
      const filePath = rawInput.slice(1);
      if (!fs.existsSync(filePath)) {
        console.error(`File not found: ${filePath}`);
        process.exit(1);
      }
      rawInput = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    }
    let parsed;
    try {
      parsed = JSON.parse(rawInput);
    } catch (err) {
      console.error(`Invalid JSON for --upsert-json: ${err.message}`);
      process.exit(1);
    }
    const items = Array.isArray(parsed) ? parsed : [parsed];
    const byWord = new Map(customWords.map((w) => [w.word, w]));
    const builtInMap = new Map(builtInWords.filter((w) => w && w.word).map((w) => [w.word.toLowerCase(), w]));
    let addedOrUpdated = 0;
    for (const item of items) {
      const key = String(item?.word || '').toLowerCase().trim();
      if (!key) continue;
      const fallback = byWord.get(key) || builtInMap.get(key) || null;
      const norm = normalizeWordEntry(item, fallback);
      if (norm) {
        byWord.set(norm.word, norm);
        addedOrUpdated++;
      }
    }
    const nextCustom = [...byWord.values()];
    writeJsonAtomic(CUSTOM_WORDS_PATH, nextCustom);
    clearTodayLedgerEntries(today);
    const nextPool = mergeWordPool(builtInWords, nextCustom, settings.sourceMode);
    syncRuleFiles(today, settings, rerolls, nextPool, { force: true });
    console.log(`Upserted ${addedOrUpdated} custom word(s). Total customWords: ${nextCustom.length}.`);
    return;
  }

  if (cli.cmd === 'remove') {
    const word = String(cli.wordArg || '').toLowerCase().trim();
    if (!word) {
      console.error('Provide a non-empty word.');
      process.exit(1);
    }
    const nextCustom = customWords.filter((w) => w.word !== word);
    writeJsonAtomic(CUSTOM_WORDS_PATH, nextCustom);
    const overrides = loadUserOverrides();
    if (Array.isArray(overrides.pinnedWords) && overrides.pinnedWords.includes(word)) {
      overrides.pinnedWords = overrides.pinnedWords.filter((w) => w !== word);
      writeJsonAtomic(USER_SETTINGS_PATH, overrides);
    }
    clearTodayLedgerEntries(today);
    const updatedSettings = loadSettings(nowMs);
    const nextPool = mergeWordPool(builtInWords, nextCustom, updatedSettings.sourceMode);
    syncRuleFiles(today, updatedSettings, rerolls, nextPool, { force: true });
    console.log(`Removed custom word "${word}". Total customWords: ${nextCustom.length}.`);
    return;
  }

  if (cli.cmd === 'mode') {
    if (cli.modeArg !== 'blend' && cli.modeArg !== 'custom') {
      console.error('Provide --mode blend or --mode custom.');
      process.exit(1);
    }
    const overrides = loadUserOverrides();
    overrides.sourceMode = cli.modeArg;
    writeJsonAtomic(USER_SETTINGS_PATH, overrides);
    clearTodayLedgerEntries(today);
    const updatedSettings = loadSettings(nowMs);
    const nextPool = mergeWordPool(builtInWords, customWords, updatedSettings.sourceMode);
    syncRuleFiles(today, updatedSettings, rerolls, nextPool, { force: true });
    if (cli.modeArg === 'custom' && customWords.length === 0) {
      console.log('Updated sourceMode to "custom" (warning: custom-words.json is empty; falling back to built-in bank until words are added).');
    } else {
      console.log(`Updated sourceMode to "${cli.modeArg}" (${nextPool.length} active pool words).`);
    }
    return;
  }

  if (cli.cmd === 'pin' || cli.cmd === 'unpin') {
    const word = String(cli.wordArg || '').toLowerCase().trim();
    if (!word) {
      console.error('Provide a non-empty word.');
      process.exit(1);
    }
    const overrides = loadUserOverrides();
    const current = Array.isArray(overrides.pinnedWords)
      ? overrides.pinnedWords.map((w) => String(w).toLowerCase().trim()).filter(Boolean)
      : settings.pinnedWords;
    const next = cli.cmd === 'pin'
      ? [...new Set([...current, word])]
      : current.filter((w) => w !== word);
    overrides.pinnedWords = next;
    writeJsonAtomic(USER_SETTINGS_PATH, overrides);
    clearTodayLedgerEntries(today);
    const updatedSettings = loadSettings(nowMs);
    syncRuleFiles(today, updatedSettings, rerolls, words, { force: true });
    console.log(`${cli.cmd === 'pin' ? 'Pinned' : 'Unpinned'} "${word}". Active pinnedWords: ${next.length ? next.join(', ') : '(none)'}`);
    return;
  }

  if (cli.cmd === 'exclude' || cli.cmd === 'include') {
    const word = String(cli.wordArg || '').toLowerCase().trim();
    if (!word) {
      console.error('Provide a non-empty word.');
      process.exit(1);
    }
    const overrides = loadUserOverrides();
    const current = Array.isArray(overrides.excludedWords)
      ? overrides.excludedWords.map((w) => String(w).toLowerCase().trim()).filter(Boolean)
      : settings.excludedWords;
    const next = cli.cmd === 'exclude'
      ? [...new Set([...current, word])]
      : current.filter((w) => w !== word);
    overrides.excludedWords = next;
    writeJsonAtomic(USER_SETTINGS_PATH, overrides);
    clearTodayLedgerEntries(today);
    const updatedSettings = loadSettings(nowMs);
    syncRuleFiles(today, updatedSettings, rerolls, words, { force: true });
    console.log(`${cli.cmd === 'exclude' ? 'Excluded' : 'Included'} "${word}". Active excludedWords: ${next.length ? next.join(', ') : '(none)'}`);
    return;
  }

  if (cli.cmd === 'count') {
    const n = cli.countArg;
    if (!Number.isFinite(n) || n < 1 || n > 15) {
      console.error('Provide a count between 1 and 15.');
      process.exit(1);
    }
    const overrides = loadUserOverrides();
    overrides.wordsPerDay = Math.round(n);
    writeJsonAtomic(USER_SETTINGS_PATH, overrides);
    clearTodayLedgerEntries(today);
    const updatedSettings = loadSettings(nowMs);
    syncRuleFiles(today, updatedSettings, rerolls, words, { force: true });
    console.log(`Updated wordsPerDay to ${overrides.wordsPerDay}.`);
    return;
  }

  if (cli.cmd === 'echoes') {
    const n = cli.echoesArg;
    if (!Number.isFinite(n) || n < 0 || n > 8) {
      console.error('Provide an echo count between 0 and 8.');
      process.exit(1);
    }
    const overrides = loadUserOverrides();
    overrides.echoCount = Math.round(n);
    writeJsonAtomic(USER_SETTINGS_PATH, overrides);
    clearTodayLedgerEntries(today);
    const updatedSettings = loadSettings(nowMs);
    syncRuleFiles(today, updatedSettings, rerolls, words, { force: true });
    console.log(`Updated echoCount to ${overrides.echoCount}.`);
    return;
  }

  if (cli.cmd === 'cross-sync') {
    if (cli.modeArg !== 'on' && cli.modeArg !== 'off') {
      console.error('Provide --cross-sync on or --cross-sync off.');
      process.exit(1);
    }
    const overrides = loadUserOverrides();
    overrides.syncOtherProviders = cli.modeArg === 'on';
    writeJsonAtomic(USER_SETTINGS_PATH, overrides);
    const updatedSettings = loadSettings(nowMs);
    syncRuleFiles(today, updatedSettings, rerolls, words, { force: true });
    console.log(`Updated syncOtherProviders to ${overrides.syncOtherProviders}.`);
  }
}

function readStdinJson() {
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    if (!raw) return {};
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function emitEmpty(provider) {
  if (provider === 'gemini') {
    process.stdout.write('{}\n');
  }
}

function pruneLedger(ledger, nowMs) {
  let dirty = false;
  for (const [k, v] of Object.entries(ledger)) {
    const ts = Date.parse(v?.updatedAt || 0);
    if (!Number.isFinite(ts) || nowMs - ts > LEDGER_TTL_MS) {
      delete ledger[k];
      dirty = true;
    }
  }
  return dirty;
}

function buildTurnSpotlight(cohort, echoes, turnCount) {
  if (!Array.isArray(cohort) || cohort.length === 0) return { primary: [], recall: null };
  const hasRecall = Array.isArray(echoes) && echoes.length > 0 && turnCount % 2 === 1;
  const primaryCount = hasRecall ? Math.min(2, cohort.length) : Math.min(3, cohort.length);
  const start = ((turnCount * 2) % cohort.length + cohort.length) % cohort.length;
  const primary = [];
  for (let i = 0; i < primaryCount; i++) {
    primary.push(cohort[(start + i) % cohort.length]);
  }
  const recall = hasRecall
    ? echoes[Math.floor(turnCount / 2) % echoes.length]
    : null;
  return { primary, recall };
}

function runHook(cli) {
  const provider = cli.provider || 'gemini';
  const event = cli.event || 'SessionStart';
  const input = readStdinJson();
  const nowMs = Date.now();
  const settings = loadSettings(nowMs);
  const builtInWords = readJsonSafe(WORDS_PATH, []);
  const customWords = loadCustomWords();
  const words = mergeWordPool(builtInWords, customWords, settings.sourceMode);

  if (!Array.isArray(words) || words.length === 0) {
    emitEmpty(provider);
    return;
  }

  const studyDate = getStudyDate(nowMs, settings.rolloverHourLocal);
  const rerolls = readJsonSafe(REROLLS_PATH, {});

  // Silently sync rules/AGENTS.md across daily rollover or settings changes
  const { cohort, echoes } = ensureSynced(studyDate, settings, rerolls, words);

  if (!settings.enabled || cohort.length === 0) {
    emitEmpty(provider);
    return;
  }

  // Antigravity reads rules/AGENTS.md directly; return {} without injecting steps
  if (provider === 'gemini') {
    emitEmpty('gemini');
    return;
  }

  const sessionId = String(
    input.conversationId ||
    input.session_id ||
    input.sessionId ||
    input.thread_id ||
    input.threadId ||
    ''
  ).trim();
  const ledgerKey = sessionId ? `${provider}:${sessionId}` : '';

  const ledger = readJsonSafe(LEDGER_PATH, {});
  let ledgerDirty = pruneLedger(ledger, nowMs);

  if (provider === 'codex') {
    if (ledgerKey) {
      const prev = ledger[ledgerKey];
      const prevTurns = prev && prev.studyDate === studyDate ? Number(prev.turnCount || 0) : 0;
      ledger[ledgerKey] = {
        studyDate,
        turnCount: prevTurns,
        updatedAt: new Date(nowMs).toISOString(),
      };
      ledgerDirty = true;
    }
    if (ledgerDirty) writeJsonAtomic(LEDGER_PATH, ledger);
    return;
  }

  if (provider === 'claude') {
    if (event === 'SessionStart') {
      if (ledgerKey) {
        ledger[ledgerKey] = {
          studyDate,
          turnCount: 0,
          updatedAt: new Date(nowMs).toISOString(),
        };
        ledgerDirty = true;
      }
      if (ledgerDirty) writeJsonAtomic(LEDGER_PATH, ledger);
      return;
    }

    if (event === 'UserPromptSubmit') {
      const promptText = String(input.prompt || '').trim();
      if (promptText.startsWith('/')) {
        if (ledgerDirty) writeJsonAtomic(LEDGER_PATH, ledger);
        return;
      }

      const prev = ledgerKey ? ledger[ledgerKey] : null;
      const turnCount = prev && prev.studyDate === studyDate ? Number(prev.turnCount || 0) : 0;
      const { primary, recall } = buildTurnSpotlight(cohort, echoes, turnCount);

      if (ledgerKey) {
        ledger[ledgerKey] = {
          studyDate,
          turnCount: turnCount + 1,
          updatedAt: new Date(nowMs).toISOString(),
        };
        ledgerDirty = true;
      }
      if (ledgerDirty) writeJsonAtomic(LEDGER_PATH, ledger);

      const primaryStr = primary.map((w) => `${w.word} (${getSwapText(w)})`).join(', ');
      const recallStr = recall
        ? ` | optional ${recall.echoDaysAgo || 1}d recall: ${recall.word} (${getSwapText(recall)})`
        : '';
      const cue = `[VanVocab turn cue — if replying in >=2 prose sentences, swap 2–3 naturally (never code/ASG); today focus: ${primaryStr}${recallStr}]`;

      process.stdout.write(JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'UserPromptSubmit',
          additionalContext: cue,
        },
      }) + '\n');
      return;
    }
  }

  if (ledgerDirty) writeJsonAtomic(LEDGER_PATH, ledger);
}

function main() {
  const cli = parseCliArgs(process.argv);
  if (cli.cmd) {
    runCli(cli);
  } else {
    runHook(cli);
  }
}

try {
  main();
} catch {
  try {
    const cli = parseCliArgs(process.argv);
    if (!cli.cmd && (!cli.provider || cli.provider === 'gemini')) {
      process.stdout.write('{}\n');
    }
  } catch { /* ignore */ }
}
process.exit(0);
