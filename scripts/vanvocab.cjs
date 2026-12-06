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
const USAGE_LEDGER_PATH = path.join(DATA_DIR, 'usage-ledger.json');

const GEMINI_RULE_PATH = path.join(PLUGIN_ROOT, 'rules', 'AGENTS.md');
const CLAUDE_RULE_PATH = path.join(os.homedir(), '.claude', 'CLAUDE.md');
const CODEX_RULE_PATH = path.join(os.homedir(), '.codex', 'AGENTS.md');

const MARKER_START = '<!-- VANVOCAB:START -->';
const MARKER_END = '<!-- VANVOCAB:END -->';
const RULE_TEMPLATE_VERSION = 'vanvocab-v3';
const LEDGER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const USAGE_RETENTION_DAYS = 35;
const MAX_PROCESSED_TURNS_PER_DAY = 400;
const LEGACY_V1_ECHO_LAGS_JSON = JSON.stringify([1, 3, 7, 14]);
const DEFAULT_ECHO_WAVES = [
  // Wave 1: 3-day taper immediately after Day 0 introduction
  { lag: 1,  wave: 1, dayInWave: 1, waveStartLag: 1,  slots: 2, maxPerWord: 3, dailyCohortCap: 10, weight: 0.55 },
  { lag: 2,  wave: 1, dayInWave: 2, waveStartLag: 1,  slots: 1, maxPerWord: 2, dailyCohortCap: 5,  weight: 0.35 },
  { lag: 3,  wave: 1, dayInWave: 3, waveStartLag: 1,  slots: 1, maxPerWord: 1, dailyCohortCap: 3,  weight: 0.20 },
  // 5 rest days off (lags 4, 5, 6, 7, 8)
  // Wave 2: Reintroduce after 5-day break with gentler 3-day taper
  { lag: 9,  wave: 2, dayInWave: 1, waveStartLag: 9,  slots: 1, maxPerWord: 1, dailyCohortCap: 3,  weight: 0.15 },
  { lag: 10, wave: 2, dayInWave: 2, waveStartLag: 9,  slots: 1, maxPerWord: 1, dailyCohortCap: 2,  weight: 0.10 },
  { lag: 11, wave: 2, dayInWave: 3, waveStartLag: 9,  slots: 1, maxPerWord: 1, dailyCohortCap: 1,  weight: 0.06 },
  // 10 rest days off (lags 12..21)
  // Wave 3: Reintroduce after 10-day break with lightest 3-day taper
  { lag: 22, wave: 3, dayInWave: 1, waveStartLag: 22, slots: 1, maxPerWord: 1, dailyCohortCap: 2,  weight: 0.08 },
  { lag: 23, wave: 3, dayInWave: 2, waveStartLag: 22, slots: 1, maxPerWord: 1, dailyCohortCap: 1,  weight: 0.05 },
  { lag: 24, wave: 3, dayInWave: 3, waveStartLag: 22, slots: 1, maxPerWord: 1, dailyCohortCap: 1,  weight: 0.03 },
];
const DEFAULT_ECHO_WAVE_BY_LAG = new Map(DEFAULT_ECHO_WAVES.map((w) => [w.lag, w]));
const DEFAULT_ECHO_LAGS = DEFAULT_ECHO_WAVES.map((w) => w.lag);
const HISTORY_RETENTION_DAYS = 120;
const REROLL_RETENTION_DAYS = 60;

function getEchoWaveSpec(lag) {
  if (DEFAULT_ECHO_WAVE_BY_LAG.has(lag)) {
    return DEFAULT_ECHO_WAVE_BY_LAG.get(lag);
  }
  return {
    lag,
    wave: lag <= 3 ? 1 : (lag <= 11 ? 2 : 3),
    dayInWave: 1,
    waveStartLag: lag,
    slots: 1,
    maxPerWord: lag <= 2 ? 2 : 1,
    dailyCohortCap: lag <= 3 ? 4 : 2,
    weight: Math.max(0.03, 0.45 / Math.sqrt(Math.max(1, lag))),
  };
}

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
    if (parsedLags.length > 0 && JSON.stringify(parsedLags) !== LEGACY_V1_ECHO_LAGS_JSON) {
      echoLags = parsedLags;
    }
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

function evaluateEchoHorizons(studyDate, settings, rerollsMap, words, byWord, excludedSet, seenPrimary, historyMap, usageLedger) {
  if (!settings.includeSpacedEcho || settings.echoCount <= 0) {
    return { horizons: [], allEchoPoolWords: [] };
  }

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

  const claimedAcrossHorizons = new Set(seenPrimary);
  const allEchoPoolWords = [];
  const horizons = [];
  const dayUsage = getDayUsage(usageLedger || {}, studyDate);
  const todayCounts = dayUsage.counts || {};
  const lastUsedSeq = dayUsage.lastUsedSeq || {};
  const turnSeq = Number(dayUsage.turnSeq || 0);

  for (const lag of settings.echoLags) {
    const priorDate = shiftYmd(studyDate, -lag);
    if (priorDate < settings.studyStartDate || priorDate >= studyDate) continue;

    const spec = getEchoWaveSpec(lag);
    const priorWords = getPriorCohortWords(priorDate);
    if (priorWords.length === 0) continue;

    const cohortItems = [];
    for (const w of priorWords) {
      const key = String(w?.word || '').toLowerCase();
      if (!key || claimedAcrossHorizons.has(key)) continue;
      claimedAcrossHorizons.add(key);

      const entry = {
        ...w,
        echoDaysAgo: lag,
        echoDate: priorDate,
        echoWave: spec.wave,
        echoDayInWave: spec.dayInWave,
        echoMaxPerWord: spec.maxPerWord,
      };
      allEchoPoolWords.push(entry);

      let wavePriorHits = 0;
      for (let d = spec.waveStartLag; d < lag; d++) {
        const waveDate = shiftYmd(priorDate, d);
        if (waveDate >= studyDate) break;
        wavePriorHits += Number(usageLedger?.[waveDate]?.counts?.[key] || 0);
      }

      const todayHits = Number(todayCounts[key] || 0);
      cohortItems.push({ entry, key, todayHits, wavePriorHits });
    }
    if (cohortItems.length === 0) continue;

    let rawTodayHits = 0;
    let cappedTodayHits = 0;
    const eligibleWords = [];
    for (const item of cohortItems) {
      rawTodayHits += item.todayHits;
      cappedTodayHits += Math.min(item.todayHits, spec.maxPerWord);
      if (item.todayHits < spec.maxPerWord) {
        eligibleWords.push(item);
      }
    }

    const remainingQuota = Math.max(0, spec.dailyCohortCap - cappedTodayHits);
    horizons.push({
      spec,
      priorDate,
      cohortItems,
      eligibleWords,
      rawTodayHits,
      cappedTodayHits,
      remainingQuota,
      turnSeq,
      lastUsedSeq,
      todayCounts,
    });
  }

  return { horizons, allEchoPoolWords };
}

function selectSpacedEchoes(studyDate, settings, rerollsMap, words, byWord, excludedSet, seenPrimary, historyMap, usageLedger = null, seedStr = '') {
  const { horizons, allEchoPoolWords } = evaluateEchoHorizons(
    studyDate,
    settings,
    rerollsMap,
    words,
    byWord,
    excludedSet,
    seenPrimary,
    historyMap,
    usageLedger
  );
  if (horizons.length === 0) {
    return { echoes: [], allEchoPoolWords, horizons };
  }

  const rng = mulberry32(fnv1a(String(seedStr || `${studyDate}:echo`)));
  const tickets = [];

  for (const h of horizons) {
    if (h.remainingQuota <= 0 || h.eligibleWords.length === 0) continue;
    const ranked = h.eligibleWords
      .map((item) => {
        const recent = h.turnSeq > 0 && Number(h.lastUsedSeq[item.key] || 0) >= h.turnSeq ? 3 : 0;
        const score = item.todayHits * 10 + item.wavePriorHits * 2 + recent + rng() * 0.9;
        return { ...item, score };
      })
      .sort((a, b) => a.score - b.score);

    const k = Math.min(h.spec.slots, h.remainingQuota, ranked.length);
    for (let idx = 0; idx < k; idx++) {
      const weight = idx === 0
        ? h.spec.weight * (1 + h.remainingQuota * 0.25)
        : h.spec.weight * 0.65 * (1 + h.remainingQuota * 0.15);
      tickets.push({
        wordEntry: ranked[idx].entry,
        weight: Math.max(0.001, weight),
      });
    }
  }

  const echoes = [];
  const remainingTickets = tickets.slice();
  while (echoes.length < settings.echoCount && remainingTickets.length > 0) {
    let totalWeight = 0;
    for (const t of remainingTickets) totalWeight += t.weight;
    let pickIdx = 0;
    if (totalWeight > 0) {
      let r = rng() * totalWeight;
      for (let i = 0; i < remainingTickets.length; i++) {
        r -= remainingTickets[i].weight;
        if (r <= 0) {
          pickIdx = i;
          break;
        }
      }
    }
    const [picked] = remainingTickets.splice(pickIdx, 1);
    if (picked?.wordEntry) echoes.push(picked.wordEntry);
  }

  return { echoes, allEchoPoolWords, horizons };
}

function resolveCohort(studyDate, settings, rerollsMap, words, historyMap = null, usageLedger = null, seedStr = '') {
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

  const { echoes, allEchoPoolWords, horizons } = selectSpacedEchoes(
    studyDate,
    settings,
    rerollsMap,
    words,
    byWord,
    excludedSet,
    seen,
    history,
    usageLedger,
    seedStr
  );

  return { cohort: chosen, echoes, allEchoPoolWords, horizons, rerollOffset };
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

function loadUsageLedger() {
  const raw = readJsonSafe(USAGE_LEDGER_PATH, {});
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
}

function normalizeDayUsage(entry) {
  const src = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {};
  const counts = {};
  if (src.counts && typeof src.counts === 'object' && !Array.isArray(src.counts)) {
    for (const [k, v] of Object.entries(src.counts)) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) counts[String(k).toLowerCase()] = Math.round(n);
    }
  }
  const lastUsedSeq = {};
  if (src.lastUsedSeq && typeof src.lastUsedSeq === 'object' && !Array.isArray(src.lastUsedSeq)) {
    for (const [k, v] of Object.entries(src.lastUsedSeq)) {
      const n = Number(v);
      if (Number.isFinite(n) && n > 0) lastUsedSeq[String(k).toLowerCase()] = Math.round(n);
    }
  }
  const processedTurns = Array.isArray(src.processedTurns)
    ? src.processedTurns.map((x) => String(x)).filter(Boolean).slice(-MAX_PROCESSED_TURNS_PER_DAY)
    : [];
  const turnSeqRaw = Number(src.turnSeq);
  return {
    turnSeq: Number.isFinite(turnSeqRaw) && turnSeqRaw > 0 ? Math.round(turnSeqRaw) : 0,
    counts,
    lastUsedSeq,
    processedTurns,
  };
}

function getDayUsage(usageLedger, studyDate) {
  return normalizeDayUsage(usageLedger?.[studyDate]);
}

function pruneUsageLedger(usageLedger, studyDate) {
  let dirty = false;
  const cutoff = shiftYmd(studyDate, -USAGE_RETENTION_DAYS);
  for (const k of Object.keys(usageLedger)) {
    if (!isValidYmd(k) || k < cutoff) {
      delete usageLedger[k];
      dirty = true;
      continue;
    }
    if (k < studyDate && usageLedger[k] && typeof usageLedger[k] === 'object') {
      if ('processedTurns' in usageLedger[k]) {
        delete usageLedger[k].processedTurns;
        dirty = true;
      }
      if ('lastUsedSeq' in usageLedger[k]) {
        delete usageLedger[k].lastUsedSeq;
        dirty = true;
      }
    }
  }
  return dirty;
}

function escapeRegex(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripNonProseForCounting(rawText) {
  return String(rawText || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/~~~[\s\S]*?~~~/g, ' ')
    .replace(/`[^`\n]+`/g, ' ')
    .replace(/\]\([^)\n]*\)/g, '] ')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '');
}

function countActiveWordHits(rawText, activeWords) {
  const cleaned = stripNonProseForCounting(rawText);
  if (!cleaned.trim() || !Array.isArray(activeWords) || activeWords.length === 0) return {};
  const hits = {};
  const seenWords = new Set();
  for (const w of activeWords) {
    if (!w || !w.word) continue;
    const key = String(w.word).toLowerCase().trim();
    if (!key || seenWords.has(key)) continue;
    seenWords.add(key);

    const formSet = new Set([key]);
    if (Array.isArray(w.forms)) {
      for (const f of w.forms) {
        const cleanForm = String(f || '').toLowerCase().trim();
        if (cleanForm) formSet.add(cleanForm);
      }
    }
    const formsPattern = [...formSet]
      .sort((a, b) => b.length - a.length)
      .map(escapeRegex)
      .join('|');
    if (!formsPattern) continue;

    const re = new RegExp(`\\b(?:${formsPattern})\\b`, 'gi');
    const matches = cleaned.match(re);
    if (matches && matches.length > 0) {
      hits[key] = matches.length;
    }
  }
  return hits;
}

function rankCohortAndEchoes(cohort, echoes, dayUsage, seedStr) {
  const counts = dayUsage?.counts || {};
  const lastUsedSeq = dayUsage?.lastUsedSeq || {};
  const turnSeq = Number(dayUsage?.turnSeq || 0);
  const rng = mulberry32(fnv1a(String(seedStr || 'vanvocab')));

  const scoreItem = (entry) => {
    const key = String(entry?.word || '').toLowerCase();
    const count = Number(counts[key] || 0);
    const recentPenalty = (turnSeq > 0 && Number(lastUsedSeq[key] || 0) >= turnSeq) ? 0.6 : 0;
    const jitter = rng() * 0.45;
    return { entry, key, count, score: count + recentPenalty + jitter };
  };

  const sortedCohort = (Array.isArray(cohort) ? cohort : []).map(scoreItem).sort((a, b) => a.score - b.score);
  const spotlightCount = Math.min(3, sortedCohort.length);
  const spotlight = shuffled(sortedCohort.slice(0, spotlightCount).map((x) => x.entry), `${seedStr}:spot`);
  const anchorCount = sortedCohort.length > 1 ? sortedCohort[1].count : (sortedCohort[0]?.count || 0);
  const cooldownFloor = anchorCount + 2;

  const activeCohort = [];
  const cooldownCohort = [];
  for (const item of sortedCohort.slice(spotlightCount)) {
    if (item.count >= cooldownFloor) cooldownCohort.push(item.entry);
    else activeCohort.push(item.entry);
  }

  const freshEchoes = Array.isArray(echoes) ? echoes.slice() : [];
  const cooldownEchoes = [];

  const cooldownSet = new Set(cooldownCohort.map((w) => String(w.word).toLowerCase()));
  const spotlightSet = new Set(spotlight.map((w) => String(w.word).toLowerCase()));

  return { spotlight, activeCohort, cooldownCohort, freshEchoes, cooldownEchoes, cooldownSet, spotlightSet };
}

function formatRuleBlock(studyDate, cohort, echoes, enabled, provider = 'plain', dayUsage = null, jitterSeed = '') {
  if (!enabled || cohort.length === 0) {
    return `${MARKER_START}\n<!-- VanVocab disabled -->\n${MARKER_END}`;
  }

  const counts = dayUsage?.counts || {};
  const effectiveSeed = jitterSeed || `${studyDate}:${dayUsage?.turnSeq || 0}`;
  const {
    spotlight,
    activeCohort,
    cooldownCohort,
    freshEchoes,
    cooldownEchoes,
  } = rankCohortAndEchoes(cohort, echoes, dayUsage, effectiveSeed);

  const hasEchoes = echoes.length > 0;
  const intro = hasEchoes
    ? 'In every substantive user-facing reply (`>=2` sentences, including post-execution summaries), swap 2–3 plain defaults 1-for-1—**prioritizing today\'s spotlight** (2+ swaps) while **occasionally cycling in 0–1 spaced-recall word** (~every 2–3 replies when its trigger fits naturally, never crowding out today\'s underused words):'
    : 'In every substantive user-facing reply (`>=2` sentences, including post-execution summaries), swap 2–3 plain defaults 1-for-1, prioritizing today\'s spotlight:';

  const formatCohortLine = (w) => {
    const swap = getSwapText(w);
    const gloss = conciseGloss(w.definition, 68);
    const pron = w.pronunciation ? `, ${w.pronunciation}` : '';
    const count = Number(counts[String(w.word).toLowerCase()] || 0);
    return `- \`${swap}\` -> \`${w.word}\` (${posShort(w.pos)}${pron}: ${gloss}; ${count}x today)`;
  };

  const formatEchoLine = (w) => {
    const swap = getSwapText(w);
    const gloss = conciseGloss(w.definition, 68);
    const pron = w.pronunciation ? `, ${w.pronunciation}` : '';
    const count = Number(counts[String(w.word).toLowerCase()] || 0);
    const cap = Number(w.echoMaxPerWord || 1);
    const waveTag = `W${w.echoWave || 1}·${w.echoDaysAgo || 1}d ago`;
    return `- \`${swap}\` -> \`${w.word}\` (${posShort(w.pos)}${pron}, ${waveTag}: ${gloss}; ${count}/${cap}x today)`;
  };

  const lines = [
    MARKER_START,
    `## VanVocab — Active Working Diction (${studyDate})`,
    '',
    intro,
    '',
    'Today\'s priority spotlight (least-used & randomly rotated — check these first):',
  ];

  for (const w of spotlight) {
    lines.push(formatCohortLine(w));
  }

  if (activeCohort.length > 0) {
    lines.push('');
    lines.push('Also active in today\'s cohort:');
    for (const w of activeCohort) {
      lines.push(formatCohortLine(w));
    }
  }

  if (cooldownCohort.length > 0) {
    lines.push('');
    lines.push('Soft cooldown (already 2+ uses ahead today — skip unless no spotlight/active word genuinely fits):');
    for (const w of cooldownCohort) {
      lines.push(formatCohortLine(w));
    }
  }

  if (hasEchoes) {
    lines.push('');
    lines.push('Spaced recall (prior days — weave in 0–1 occasionally, favoring least-used):');
    for (const w of freshEchoes) {
      lines.push(formatEchoLine(w));
    }
  }

  lines.push('');
  lines.push('Rules:');
  lines.push('- **1-for-1 precision, zero length inflation:** Substitute grammatical forms (`-s`, `-ed`, `-ing`, `-ly`) directly where the swap trigger or stated definition sense genuinely fits 1-for-1; prioritize spotlight/underused words over soft-cooldown words, and skip any word whose meaning does not genuinely fit.');

  if (provider === 'gemini') {
    lines.push('- **Dotted-underline multi-sense hover popup (Antigravity prose ONLY):** Wrap each swapped vocabulary word inline as `<span title="lemma  (PRONUNCIATION)&#10;&#10;▸ 𝟭. (𝗽𝗼𝘀.) 𝗔𝗰𝘁𝗶𝘃𝗲 𝘀𝗲𝗻𝘀𝗲 𝘂𝘀𝗲𝗱 𝗶𝗻 𝘁𝗵𝗶𝘀 𝘀𝗲𝗻𝘁𝗲𝗻𝗰𝗲.&#10;&#10;2. (pos.) Other distinct dictionary sense (include all genuine senses across parts of speech, numbered 1..N)." style="text-decoration: underline dotted; text-underline-offset: 3px; cursor: help">word</span>`. Prefix `▸ ` and render **only** the numbered definition row (whichever sense `1..N` matches how the word is used in that sentence) in Unicode Mathematical Sans-Serif Bold (`𝟬𝟭𝟮𝟯𝟰𝟱𝟲𝟳𝟴𝟵 𝗔𝗕𝗖𝗗𝗘𝗙𝗚𝗛𝗜𝗝𝗞𝗟𝗠𝗡𝗢𝗣𝗤𝗥𝗦𝗧𝗨𝗩𝗪𝗫𝗬𝗭 𝗮𝗯𝗰𝗱𝗲𝗳𝗴𝗵𝗶𝗷𝗸𝗹𝗺𝗻𝗼𝗽𝗾𝗿𝘀𝘁𝘂𝘃𝘄𝘅𝘆𝘇`), keeping all other definition rows in normal weight. Keep the `<span>` on one Markdown line using `&#10;&#10;` for blank-line spacing, never put raw `"` or `>` or literal line breaks inside `title`, and never announce, bold, quote, mention usage counts, or meta-comment on the word in prose.');
    lines.push('- **User-facing English prose ONLY:** Strictly exclude vocabulary swaps and `<span>` tags from source code, inline code backticks, fenced blocks, Mermaid labels, headings, file links, identifiers, comments, commit messages, worker/subagent briefs, ASD-STE100 manuals/changelogs, and terse ASG collab/wake messages.');
  } else {
    lines.push('- **Invisible:** Never announce, bold, quote, flag vocabulary words, or mention usage counts.');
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

function computeSyncSignature(studyDate, settings, cohort, echoes, dayUsage = null, jitterSeed = '') {
  const counts = dayUsage?.counts || {};
  const activeCounts = [...cohort, ...echoes].map((w) => [w.word, Number(counts[String(w.word).toLowerCase()] || 0)]);
  const payload = JSON.stringify({
    v: RULE_TEMPLATE_VERSION,
    studyDate,
    enabled: settings.enabled,
    sourceMode: settings.sourceMode,
    syncOtherProviders: settings.syncOtherProviders,
    turnSeq: Number(dayUsage?.turnSeq || 0),
    jitterSeed: String(jitterSeed || ''),
    activeCounts,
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

  const usageLedger = options.usageLedger || loadUsageLedger();
  const dayUsage = options.dayUsage || getDayUsage(usageLedger, studyDate);
  const jitterSeed = options.jitterSeed || `${studyDate}:${dayUsage.turnSeq || 0}`;
  const geminiOnly = Boolean(options.geminiOnly);

  const { cohort, echoes, allEchoPoolWords, horizons } = settings.enabled
    ? resolveCohort(studyDate, settings, rerolls, words, history, usageLedger, jitterSeed)
    : { cohort: [], echoes: [], allEchoPoolWords: [], horizons: [] };

  if (settings.enabled && recordCohortInHistory(history, studyDate, cohort)) {
    historyDirty = true;
  }
  if (historyDirty) {
    writeJsonAtomic(HISTORY_PATH, history);
  }

  const signature = computeSyncSignature(studyDate, settings, cohort, echoes, dayUsage, jitterSeed);
  const prevState = readJsonSafe(SYNC_STATE_PATH, null);

  if (
    !options.force &&
    prevState &&
    prevState.studyDate === studyDate &&
    prevState.signature === signature &&
    fs.existsSync(GEMINI_RULE_PATH)
  ) {
    return { synced: false, cohort, echoes, allEchoPoolWords, horizons, dayUsage };
  }

  const geminiBlock = formatRuleBlock(studyDate, cohort, echoes, settings.enabled, 'gemini', dayUsage, jitterSeed);
  writeTextAtomic(GEMINI_RULE_PATH, `${geminiBlock}\n`);

  if (!geminiOnly && settings.syncOtherProviders) {
    const plainBlock = formatRuleBlock(studyDate, cohort, echoes, settings.enabled, 'plain', dayUsage, jitterSeed);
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

  return { synced: true, cohort, echoes, allEchoPoolWords, horizons, dayUsage };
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
    } else if (a === '--backfill-today') {
      out.cmd = 'backfill-today';
    } else if (a === '--reset-usage') {
      out.cmd = 'reset-usage';
    } else if (a === '--mode' && args[i + 1]) {
      out.cmd = 'mode';
      out.modeArg = args[++i].toLowerCase().trim();
    }
  }
  return out;
}

function clearTodayLedgerEntries(studyDate, options = { resetUsage: false }) {
  const ledger = readJsonSafe(LEDGER_PATH, {});
  let changed = false;
  for (const [k, v] of Object.entries(ledger)) {
    if (v && v.studyDate === studyDate) {
      delete ledger[k];
      changed = true;
    }
  }
  if (changed) writeJsonAtomic(LEDGER_PATH, ledger);

  if (options && options.resetUsage) {
    const usageLedger = loadUsageLedger();
    if (Object.prototype.hasOwnProperty.call(usageLedger, studyDate)) {
      delete usageLedger[studyDate];
      writeJsonAtomic(USAGE_LEDGER_PATH, usageLedger);
    }
  }
}

function printStatusBlock(label, studyDate, cohort, echoes, settings, rerollOffset, customCount = 0, dayUsage = null, horizons = []) {
  console.log(`=== VanVocab (${label}: ${studyDate}${rerollOffset ? `, reroll #${rerollOffset}` : ''}) ===`);
  const echoSummary = settings.includeSpacedEcho
    ? `${settings.echoCount} (waves: ${settings.echoLags.join(',')}d, floor: ${settings.studyStartDate})`
    : '0';
  console.log(`Settings: enabled=${settings.enabled} | mode=${settings.sourceMode} | customWords=${customCount} | wordsPerDay=${settings.wordsPerDay} | echoes=${echoSummary} | rollover=${String(settings.rolloverHourLocal).padStart(2, '0')}:00 local | crossSync=${settings.syncOtherProviders}`);
  if (settings.pinnedWords.length) console.log(`Pinned: ${settings.pinnedWords.join(', ')}`);
  if (settings.excludedWords.length) console.log(`Excluded: ${settings.excludedWords.join(', ')}`);

  const counts = dayUsage?.counts || {};
  const ranked = rankCohortAndEchoes(cohort, echoes, dayUsage, `${studyDate}:${dayUsage?.turnSeq || 0}`);
  const primarySum = cohort.reduce((acc, w) => acc + Number(counts[String(w.word).toLowerCase()] || 0), 0);
  const recallSum = horizons.reduce((acc, h) => acc + Number(h.rawTodayHits || 0), 0);
  if (dayUsage) {
    console.log(`Today's usage: primary=${primarySum} swaps, recall=${recallSum} swaps across ${dayUsage.turnSeq || 0} tracked turn(s)`);
  }
  console.log('');

  cohort.forEach((w, idx) => {
    const key = String(w.word).toLowerCase();
    const used = Number(counts[key] || 0);
    const meta = [w.pos, w.pronunciation].filter(Boolean).join(', ');
    const roleTag = ranked.spotlightSet.has(key) ? ' [spotlight]' : (ranked.cooldownSet.has(key) ? ' [cooldown]' : '');
    const badges = `${w.pinned ? ' [pinned]' : ''}${w.custom ? ' [custom]' : ''}${roleTag} [used ${used}x today]`;
    console.log(`${idx + 1}. ${w.word} (${meta})${badges}`);
    if (w.swap) console.log(`   Swap:    ${w.swap}`);
    console.log(`   Meaning: ${w.definition}`);
    if (w.forms && w.forms.length) console.log(`   Forms:   ${w.forms.join(', ')}`);
    if (w.example) console.log(`   Example: "${w.example}"`);
  });

  if (horizons.length > 0) {
    console.log('');
    console.log('3-Wave Spaced Recall Horizons:');
    for (const h of horizons) {
      const wordTags = h.cohortItems
        .map((item) => {
          const cappedTag = item.todayHits >= h.spec.maxPerWord ? ' [cap]' : '';
          return `${item.entry.word}(${item.todayHits}/${h.spec.maxPerWord}${cappedTag})`;
        })
        .join(', ');
      const stateTag = h.remainingQuota <= 0 ? ' [resting: daily target met]' : ` [${h.remainingQuota} left]`;
      console.log(`- Wave ${h.spec.wave} · ${h.spec.lag}d ago [${h.priorDate}]: ${h.cappedTodayHits}/${h.spec.dailyCohortCap} target${stateTag} — ${wordTags}`);
    }
  }

  if (settings.includeSpacedEcho && settings.echoCount > 0) {
    console.log('');
    if (echoes.length) {
      console.log('Spaced recall (active turn candidates):');
      echoes.forEach((w) => {
        const key = String(w.word).toLowerCase();
        const used = Number(counts[key] || 0);
        const cap = Number(w.echoMaxPerWord || 1);
        console.log(`- ${w.word} (${w.pos}${w.pronunciation ? `, ${w.pronunciation}` : ''}, W${w.echoWave || 1}·${w.echoDaysAgo || 1}d ago [${w.echoDate || shiftYmd(studyDate, -1)}], used ${used}/${cap}x${w.swap ? `, swap: ${w.swap}` : ''}) — ${w.definition}`);
      });
    } else if (horizons.length > 0) {
      console.log('Spaced recall (active turn candidates):');
      console.log('- (all daily recall targets met — resting until tomorrow)');
    }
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
    const usageLedger = loadUsageLedger();
    const dayUsage = getDayUsage(usageLedger, today);
    const { cohort, echoes, horizons, rerollOffset } = resolveCohort(today, settings, rerolls, words, null, usageLedger, `${today}:${dayUsage.turnSeq || 0}`);
    printStatusBlock('Today', today, cohort, echoes, settings, rerollOffset, customWords.length, dayUsage, horizons);
    return;
  }

  if (cli.cmd === 'backfill-today') {
    const { usageLedger, dayUsage } = backfillTodayUsage(today, settings, rerolls, words);
    syncRuleFiles(today, settings, rerolls, words, { force: true, usageLedger, dayUsage });
    const { cohort, echoes, horizons, rerollOffset } = resolveCohort(today, settings, rerolls, words, null, usageLedger, `${today}:${dayUsage.turnSeq || 0}`);
    printStatusBlock('Backfilled', today, cohort, echoes, settings, rerollOffset, customWords.length, dayUsage, horizons);
    return;
  }

  if (cli.cmd === 'reset-usage') {
    clearTodayLedgerEntries(today, { resetUsage: true });
    const usageLedger = loadUsageLedger();
    const dayUsage = getDayUsage(usageLedger, today);
    syncRuleFiles(today, settings, rerolls, words, { force: true, usageLedger, dayUsage });
    const { cohort, echoes, horizons, rerollOffset } = resolveCohort(today, settings, rerolls, words, null, usageLedger, `${today}:0`);
    printStatusBlock('Usage Reset', today, cohort, echoes, settings, rerollOffset, customWords.length, dayUsage, horizons);
    return;
  }

  if (cli.cmd === 'preview') {
    const targetDate = isValidYmd(cli.dateArg) ? cli.dateArg : shiftYmd(today, 1);
    const usageLedger = loadUsageLedger();
    const { cohort, echoes, horizons, rerollOffset } = resolveCohort(targetDate, settings, rerolls, words, null, usageLedger, `${targetDate}:0`);
    printStatusBlock('Preview', targetDate, cohort, echoes, settings, rerollOffset, customWords.length, null, horizons);
    return;
  }

  if (cli.cmd === 'reroll') {
    rerolls[today] = Number(rerolls[today] || 0) + 1;
    const cutoff = shiftYmd(today, -REROLL_RETENTION_DAYS);
    for (const k of Object.keys(rerolls)) {
      if (k < cutoff) delete rerolls[k];
    }
    writeJsonAtomic(REROLLS_PATH, rerolls);
    clearTodayLedgerEntries(today, { resetUsage: true });
    const usageLedger = loadUsageLedger();
    const dayUsage = getDayUsage(usageLedger, today);
    syncRuleFiles(today, settings, rerolls, words, { force: true, usageLedger, dayUsage });
    const { cohort, echoes, horizons, rerollOffset } = resolveCohort(today, settings, rerolls, words, null, usageLedger, `${today}:0`);
    printStatusBlock('Rerolled', today, cohort, echoes, settings, rerollOffset, customWords.length, dayUsage, horizons);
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
    clearTodayLedgerEntries(today, { resetUsage: true });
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

function readTailUtf8(filePath, maxBytes = 512 * 1024) {
  let fd;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return { text: '', truncatedStart: false, size: 0, mtimeMs: st.mtimeMs };
    const readLen = Math.min(st.size, maxBytes);
    const offset = st.size - readLen;
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(readLen);
    const bytesRead = fs.readSync(fd, buf, 0, readLen, offset);
    return {
      text: buf.slice(0, bytesRead).toString('utf8'),
      truncatedStart: offset > 0,
      size: st.size,
      mtimeMs: st.mtimeMs,
    };
  } catch {
    return { text: '', truncatedStart: false, size: 0, mtimeMs: 0 };
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function readHeadUtf8(filePath, maxBytes = 64 * 1024) {
  let fd;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size === 0) return '';
    const readLen = Math.min(st.size, maxBytes);
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.allocUnsafe(readLen);
    const bytesRead = fs.readSync(fd, buf, 0, readLen, 0);
    return buf.slice(0, bytesRead).toString('utf8');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function parseJsonlLines(text, skipFirstPartial) {
  const lines = String(text || '').split(/\r?\n/);
  const start = skipFirstPartial ? 1 : 0;
  const out = [];
  for (let i = start; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      out.push(JSON.parse(line));
    } catch { /* ignore partial/corrupt line */ }
  }
  return out;
}

function loadGeminiFullContentMap(transcriptPath) {
  const map = new Map();
  try {
    const fullPath = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
    if (!fs.existsSync(fullPath)) return map;
    const raw = fs.readFileSync(fullPath, 'utf8');
    for (const line of raw.split(/\r?\n/)) {
      if (!line.includes('PLANNER_RESPONSE')) continue;
      try {
        const e = JSON.parse(line);
        if (e?.type === 'PLANNER_RESPONSE' && e.step_index !== undefined && typeof e.content === 'string') {
          map.set(e.step_index, e.content);
        }
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return map;
}

function readGeminiFullContent(transcriptPath, stepIndex) {
  try {
    const fullPath = path.join(path.dirname(transcriptPath), 'transcript_full.jsonl');
    if (!fs.existsSync(fullPath)) return '';
    const tail = readTailUtf8(fullPath, 768 * 1024);
    const entries = parseJsonlLines(tail.text, tail.truncatedStart);
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i]?.step_index === stepIndex && typeof entries[i]?.content === 'string') {
        return entries[i].content;
      }
    }
  } catch { /* ignore */ }
  return '';
}

function extractClaudeTextBlocks(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n');
}

function isClaudeRootUserEntry(e) {
  if (!e || e.type !== 'user' || e.isSidechain === true || e.message?.role !== 'user') return false;
  const c = e.message.content;
  if (typeof c === 'string') return Boolean(c.trim());
  if (Array.isArray(c)) {
    return c.some((b) => b && (b.type === 'text' || b.type === 'image') && b.type !== 'tool_result');
  }
  return false;
}

function collectGeminiSegments(entries, sessionId, transcriptPath, options = {}) {
  const { scanAll = false, minTimestampMs = 0, fileMtimeMs = 0, truncatedStart = false, fullContentMap = null } = options;
  let lastUserIdx = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.type === 'USER_INPUT' && entries[i]?.source === 'USER_EXPLICIT') {
      lastUserIdx = i;
      break;
    }
  }

  let hasRootUser = lastUserIdx >= 0;
  if (!hasRootUser && truncatedStart && transcriptPath) {
    const headEntries = parseJsonlLines(readHeadUtf8(transcriptPath, 64 * 1024), false);
    hasRootUser = headEntries.some((e) => e?.type === 'USER_INPUT' && e?.source === 'USER_EXPLICIT');
  }
  if (!hasRootUser) return [];

  const startIdx = scanAll ? 0 : (lastUserIdx >= 0 ? lastUserIdx + 1 : 0);
  const segments = [];
  for (let i = startIdx; i < entries.length; i++) {
    const e = entries[i];
    if (!e || e.type !== 'PLANNER_RESPONSE') continue;
    if (minTimestampMs > 0) {
      const ts = e.created_at ? Date.parse(e.created_at) : fileMtimeMs;
      if (!Number.isFinite(ts) || ts < minTimestampMs) continue;
    }
    let content = typeof e.content === 'string' ? e.content : '';
    if (Array.isArray(e.truncated_fields) && e.truncated_fields.includes('content')) {
      const fullContent = fullContentMap
        ? (fullContentMap.get(e.step_index) || '')
        : readGeminiFullContent(transcriptPath, e.step_index);
      if (fullContent) content = fullContent;
    }
    if (!content.trim()) continue;
    const stepTag = e.step_index !== undefined ? e.step_index : i;
    segments.push({
      fingerprint: `gemini:${sessionId}:step:${stepTag}`,
      text: content,
    });
  }
  return segments;
}

function collectClaudeSegments(entries, sessionId, options = {}) {
  const { scanAll = false, minTimestampMs = 0, fileMtimeMs = 0 } = options;
  let lastUserIdx = -1;
  if (!scanAll) {
    for (let i = entries.length - 1; i >= 0; i--) {
      if (isClaudeRootUserEntry(entries[i])) {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx < 0) return [];
  }

  const startIdx = scanAll ? 0 : lastUserIdx + 1;
  const segments = [];
  for (let i = startIdx; i < entries.length; i++) {
    const e = entries[i];
    if (!e || e.isSidechain === true || e.message?.role !== 'assistant') continue;
    if (minTimestampMs > 0) {
      const ts = e.timestamp ? Date.parse(e.timestamp) : fileMtimeMs;
      if (!Number.isFinite(ts) || ts < minTimestampMs) continue;
    }
    const txt = extractClaudeTextBlocks(e.message.content);
    if (!txt.trim()) continue;
    const tag = e.uuid || `idx:${i}:${fnv1a(txt).toString(36)}`;
    segments.push({
      fingerprint: `claude:${sessionId}:${tag}`,
      text: txt,
    });
  }
  return segments;
}

function collectCodexSegments(entries, sessionId, options = {}) {
  const { scanAll = false, minTimestampMs = 0, fileMtimeMs = 0 } = options;
  let startIdx = 0;
  if (!scanAll) {
    let lastUserIdx = -1;
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i];
      if (e?.type === 'event_msg' && e?.payload?.type === 'user_message') {
        lastUserIdx = i;
        break;
      }
    }
    if (lastUserIdx < 0) return [];
    startIdx = lastUserIdx;
  }

  const segments = [];
  let currentTurnSkip = false;
  let currentTurnText = '';
  let currentTurnTs = fileMtimeMs;
  let turnCounter = 0;

  const flushTurn = () => {
    if (!currentTurnSkip && currentTurnText.trim()) {
      if (minTimestampMs <= 0 || (Number.isFinite(currentTurnTs) && currentTurnTs >= minTimestampMs)) {
        segments.push({
          fingerprint: `codex:${sessionId}:t:${turnCounter}:${fnv1a(currentTurnText).toString(36)}`,
          text: currentTurnText,
        });
      }
    }
    currentTurnSkip = false;
    currentTurnText = '';
    currentTurnTs = fileMtimeMs;
    turnCounter++;
  };

  for (let i = startIdx; i < entries.length; i++) {
    const e = entries[i];
    if (!e) continue;
    if (e.type === 'event_msg' && e.payload?.type === 'user_message') {
      flushTurn();
      if (e.timestamp) currentTurnTs = Date.parse(e.timestamp);
      continue;
    }
    if (e.type === 'event_msg' && e.payload?.type === 'task_started') {
      const attr = e.payload.turn_attribution || {};
      if (attr.turn_trigger === 'guardian_review' || attr.parent_turn_id) {
        currentTurnSkip = true;
      }
    }
    if (e.type === 'response_item' && e.payload?.type === 'message' && e.payload?.role === 'assistant') {
      const content = e.payload.content;
      if (Array.isArray(content)) {
        const txt = content
          .filter((b) => b && (b.type === 'output_text' || b.type === 'text') && typeof b.text === 'string')
          .map((b) => b.text)
          .join('\n');
        if (txt.trim()) currentTurnText = txt;
      }
      if (e.timestamp) currentTurnTs = Date.parse(e.timestamp);
    }
    if (e.type === 'event_msg' && e.payload?.type === 'task_complete' && typeof e.payload?.last_agent_message === 'string') {
      if (e.payload.last_agent_message.trim()) {
        currentTurnText = e.payload.last_agent_message;
      }
      if (e.timestamp) currentTurnTs = Date.parse(e.timestamp);
    }
  }
  flushTurn();

  return segments;
}

function extractStopProseSegments(provider, input) {
  if (provider === 'gemini') {
    if (['USER_CANCELED', 'ERROR'].includes(String(input.terminationReason || ''))) return [];
    const sessionId = String(input.conversationId || '').trim() || 'anon';
    const transcriptPath = String(input.transcriptPath || '');
    if (transcriptPath && fs.existsSync(transcriptPath)) {
      const tail = readTailUtf8(transcriptPath, 512 * 1024);
      const entries = parseJsonlLines(tail.text, tail.truncatedStart);
      return collectGeminiSegments(entries, sessionId, transcriptPath, {
        scanAll: false,
        truncatedStart: tail.truncatedStart,
      });
    }
    const txt = String(input.lastAssistantMessage || input.last_assistant_message || '').trim();
    return txt ? [{ fingerprint: `gemini:${sessionId}:h:${fnv1a(txt).toString(36)}`, text: txt }] : [];
  }

  if (provider === 'claude') {
    const sessionId = String(input.session_id || input.sessionId || '').trim() || 'anon';
    const transcriptPath = String(input.transcript_path || input.transcriptPath || '');
    if (transcriptPath && fs.existsSync(transcriptPath)) {
      const tail = readTailUtf8(transcriptPath, 512 * 1024);
      const entries = parseJsonlLines(tail.text, tail.truncatedStart);
      const segs = collectClaudeSegments(entries, sessionId, { scanAll: false });
      if (segs.length > 0) return segs;
    }
    const txt = String(input.last_assistant_message || input.lastAssistantMessage || '').trim();
    return txt ? [{ fingerprint: `claude:${sessionId}:h:${fnv1a(txt).toString(36)}`, text: txt }] : [];
  }

  if (provider === 'codex') {
    const sessionId = String(input.session_id || input.thread_id || input.sessionId || '').trim() || 'anon';
    const transcriptPath = String(input.transcript_path || input.transcriptPath || '');
    const fallbackTxt = String(input.last_assistant_message || input.lastAssistantMessage || '').trim();
    if (transcriptPath && fs.existsSync(transcriptPath)) {
      const tail = readTailUtf8(transcriptPath, 512 * 1024);
      const entries = parseJsonlLines(tail.text, tail.truncatedStart);
      const segs = collectCodexSegments(entries, sessionId, { scanAll: false });
      if (segs.length > 0) {
        if (fallbackTxt) {
          return [{ fingerprint: `codex:${sessionId}:h:${fnv1a(fallbackTxt).toString(36)}`, text: fallbackTxt }];
        }
        return segs;
      }
      const hasGuardian = entries.some((e) => {
        const attr = e?.payload?.turn_attribution;
        return e?.type === 'event_msg' && e?.payload?.type === 'task_started' && (attr?.turn_trigger === 'guardian_review' || attr?.parent_turn_id);
      });
      if (hasGuardian) return [];
    }
    return fallbackTxt ? [{ fingerprint: `codex:${sessionId}:h:${fnv1a(fallbackTxt).toString(36)}`, text: fallbackTxt }] : [];
  }

  return [];
}

function recordSegmentsIntoDayUsage(dayUsage, segments, countingWords) {
  if (!Array.isArray(segments) || segments.length === 0) return false;
  const seenFp = new Set(dayUsage.processedTurns);
  let changed = false;
  let addedTurnSeq = false;

  for (const seg of segments) {
    if (!seg || !seg.fingerprint || seenFp.has(seg.fingerprint)) continue;
    seenFp.add(seg.fingerprint);
    dayUsage.processedTurns.push(seg.fingerprint);
    if (dayUsage.processedTurns.length > MAX_PROCESSED_TURNS_PER_DAY) {
      dayUsage.processedTurns = dayUsage.processedTurns.slice(-MAX_PROCESSED_TURNS_PER_DAY);
    }
    changed = true;
    if (!addedTurnSeq && String(seg.text || '').trim()) {
      dayUsage.turnSeq += 1;
      addedTurnSeq = true;
    }
    const hits = countActiveWordHits(seg.text, countingWords);
    for (const [word, count] of Object.entries(hits)) {
      dayUsage.counts[word] = Number(dayUsage.counts[word] || 0) + count;
      dayUsage.lastUsedSeq[word] = dayUsage.turnSeq;
    }
  }
  return changed;
}

function recordStopUsage(provider, input, studyDate, countingWords) {
  const usageLedger = loadUsageLedger();
  const dayUsage = getDayUsage(usageLedger, studyDate);
  const segments = extractStopProseSegments(provider, input);
  const changed = recordSegmentsIntoDayUsage(dayUsage, segments, countingWords);
  if (changed) {
    usageLedger[studyDate] = dayUsage;
    pruneUsageLedger(usageLedger, studyDate);
    writeJsonAtomic(USAGE_LEDGER_PATH, usageLedger);
  }
  return { changed, usageLedger, dayUsage };
}

function listJsonlFilesUnder(dirPath, maxDepth, minMtimeMs) {
  const out = [];
  if (!dirPath || !fs.existsSync(dirPath)) return out;
  const walk = (cur, depth) => {
    let entries;
    try { entries = fs.readdirSync(cur, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      const full = path.join(cur, ent.name);
      if (ent.isDirectory()) {
        if (depth < maxDepth) walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.endsWith('.jsonl')) {
        try {
          const st = fs.statSync(full);
          if (st.mtimeMs >= minMtimeMs) out.push({ path: full, mtimeMs: st.mtimeMs });
        } catch { /* ignore */ }
      }
    }
  };
  walk(dirPath, 0);
  return out;
}

function backfillTodayUsage(today, settings, rerolls, words) {
  const [ry, rm, rd] = today.split('-').map(Number);
  const rolloverStartMs = new Date(ry, rm - 1, rd, settings.rolloverHourLocal, 0, 0, 0).getTime();

  const usageLedger = loadUsageLedger();
  const dayUsage = { turnSeq: 0, counts: {}, lastUsedSeq: {}, processedTurns: [] };
  usageLedger[today] = dayUsage;

  const { cohort, allEchoPoolWords } = resolveCohort(today, settings, rerolls, words, null, usageLedger, `${today}:0`);
  const countingWords = [...cohort, ...(allEchoPoolWords || [])];

  // 1. Antigravity transcripts
  const geminiBrainDir = path.join(os.homedir(), '.gemini', 'antigravity', 'brain');
  if (fs.existsSync(geminiBrainDir)) {
    let dirs = [];
    try { dirs = fs.readdirSync(geminiBrainDir, { withFileTypes: true }); } catch { dirs = []; }
    for (const ent of dirs) {
      if (!ent.isDirectory()) continue;
      const tp = path.join(geminiBrainDir, ent.name, '.system_generated', 'logs', 'transcript.jsonl');
      if (!fs.existsSync(tp)) continue;
      let st;
      try { st = fs.statSync(tp); } catch { continue; }
      if (st.mtimeMs < rolloverStartMs) continue;
      try {
        const raw = fs.readFileSync(tp, 'utf8');
        const entries = parseJsonlLines(raw, false);
        const fullMap = entries.some((e) => Array.isArray(e?.truncated_fields) && e.truncated_fields.includes('content'))
          ? loadGeminiFullContentMap(tp)
          : null;
        const segs = collectGeminiSegments(entries, ent.name, tp, {
          scanAll: true,
          minTimestampMs: rolloverStartMs,
          fileMtimeMs: st.mtimeMs,
          fullContentMap: fullMap,
        });
        for (const seg of segs) {
          recordSegmentsIntoDayUsage(dayUsage, [seg], countingWords);
        }
      } catch { /* ignore */ }
    }
  }

  // 2. Claude Code transcripts
  const claudeProjectsDir = path.join(os.homedir(), '.claude', 'projects');
  for (const fileInfo of listJsonlFilesUnder(claudeProjectsDir, 2, rolloverStartMs)) {
    if (fileInfo.path.includes(`${path.sep}subagents${path.sep}`)) continue;
    try {
      const entries = parseJsonlLines(fs.readFileSync(fileInfo.path, 'utf8'), false);
      const sid = path.basename(fileInfo.path, '.jsonl');
      const segs = collectClaudeSegments(entries, sid, {
        scanAll: true,
        minTimestampMs: rolloverStartMs,
        fileMtimeMs: fileInfo.mtimeMs,
      });
      for (const seg of segs) {
        recordSegmentsIntoDayUsage(dayUsage, [seg], countingWords);
      }
    } catch { /* ignore */ }
  }

  // 3. Codex transcripts
  const codexSessionsDir = path.join(os.homedir(), '.codex', 'sessions');
  for (const fileInfo of listJsonlFilesUnder(codexSessionsDir, 4, rolloverStartMs)) {
    try {
      const entries = parseJsonlLines(fs.readFileSync(fileInfo.path, 'utf8'), false);
      const sid = path.basename(fileInfo.path, '.jsonl');
      const segs = collectCodexSegments(entries, sid, {
        scanAll: true,
        minTimestampMs: rolloverStartMs,
        fileMtimeMs: fileInfo.mtimeMs,
      });
      for (const seg of segs) {
        recordSegmentsIntoDayUsage(dayUsage, [seg], countingWords);
      }
    } catch { /* ignore */ }
  }

  usageLedger[today] = dayUsage;
  pruneUsageLedger(usageLedger, today);
  writeJsonAtomic(USAGE_LEDGER_PATH, usageLedger);
  return { usageLedger, dayUsage };
}

function buildTurnSpotlight(cohort, echoes, dayUsage, jitterSeed) {
  if (!Array.isArray(cohort) || cohort.length === 0) return { primary: [], recall: null, cooldown: [] };
  const ranked = rankCohortAndEchoes(cohort, echoes, dayUsage, jitterSeed);
  const rng = mulberry32(fnv1a(`${jitterSeed}:recall`));
  const hasRecall = ranked.freshEchoes.length > 0 && rng() < 0.45;
  const primaryCount = hasRecall ? Math.min(2, ranked.spotlight.length) : Math.min(3, ranked.spotlight.length);
  return {
    primary: ranked.spotlight.slice(0, primaryCount),
    recall: hasRecall ? ranked.freshEchoes[0] : null,
    cooldown: ranked.cooldownCohort.map((w) => w.word),
  };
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

  if (provider === 'gemini') {
    if (event === 'PreInvocation') {
      syncRuleFiles(studyDate, settings, rerolls, words, {
        force: true,
        geminiOnly: true,
        jitterSeed: `${studyDate}:${nowMs}:${Math.random()}`,
      });
      emitEmpty('gemini');
      return;
    }

    if (event === 'Stop') {
      const { cohort, allEchoPoolWords } = ensureSynced(studyDate, settings, rerolls, words);
      if (settings.enabled && cohort.length > 0) {
        const countingWords = [...cohort, ...(allEchoPoolWords || [])];
        const { changed, usageLedger, dayUsage } = recordStopUsage('gemini', input, studyDate, countingWords);
        if (changed) {
          syncRuleFiles(studyDate, settings, rerolls, words, {
            usageLedger,
            dayUsage,
            jitterSeed: `${studyDate}:${nowMs}:${dayUsage.turnSeq}`,
          });
        }
      }
      emitEmpty('gemini');
      return;
    }

    ensureSynced(studyDate, settings, rerolls, words);
    emitEmpty('gemini');
    return;
  }

  const { cohort } = ensureSynced(studyDate, settings, rerolls, words);

  if (!settings.enabled || cohort.length === 0) {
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
    if (event === 'Stop') {
      const usageLedger = loadUsageLedger();
      const { cohort: cNow, allEchoPoolWords } = resolveCohort(studyDate, settings, rerolls, words, null, usageLedger);
      const countingWords = [...cNow, ...(allEchoPoolWords || [])];
      const { changed, usageLedger: nextLedger, dayUsage } = recordStopUsage('codex', input, studyDate, countingWords);
      if (changed) {
        syncRuleFiles(studyDate, settings, rerolls, words, {
          usageLedger: nextLedger,
          dayUsage,
          jitterSeed: `${studyDate}:${nowMs}:${dayUsage.turnSeq}`,
        });
      }
      if (ledgerDirty) writeJsonAtomic(LEDGER_PATH, ledger);
      return;
    }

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

    if (event === 'Stop') {
      const usageLedger = loadUsageLedger();
      const { cohort: cNow, allEchoPoolWords } = resolveCohort(studyDate, settings, rerolls, words, null, usageLedger);
      const countingWords = [...cNow, ...(allEchoPoolWords || [])];
      const { changed, usageLedger: nextLedger, dayUsage } = recordStopUsage('claude', input, studyDate, countingWords);
      if (changed) {
        syncRuleFiles(studyDate, settings, rerolls, words, {
          usageLedger: nextLedger,
          dayUsage,
          jitterSeed: `${studyDate}:${nowMs}:${dayUsage.turnSeq}`,
        });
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
      const usageLedger = loadUsageLedger();
      const dayUsage = getDayUsage(usageLedger, studyDate);
      const jitterSeed = `${studyDate}:${nowMs}:${Math.random()}`;
      const { cohort: activeCohort, echoes: activeEchoes } = resolveCohort(studyDate, settings, rerolls, words, null, usageLedger, jitterSeed);
      const { primary, recall, cooldown } = buildTurnSpotlight(activeCohort, activeEchoes, dayUsage, jitterSeed);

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
        ? ` | optional W${recall.echoWave || 1}·${recall.echoDaysAgo || 1}d recall: ${recall.word} (${getSwapText(recall)})`
        : '';
      const cooldownStr = cooldown.length > 0
        ? ` | soft cooldown (skip if others fit): ${cooldown.join(', ')}`
        : '';
      const cue = `[VanVocab turn cue — if replying in >=2 prose sentences, swap 2–3 naturally (never code/ASG); today focus (least-used): ${primaryStr}${recallStr}${cooldownStr}]`;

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
