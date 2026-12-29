import {
  POSITIONNEL_DEFAUTS,
  construireModelePositionnel,
  scorePositionnel,
  scoreFrequence,
  statsFeedback,
} from './positionnel.mjs';
import {
  HUMAIN_DEFAUTS,
  analyseFeedback,
  accessibilitesCoups,
  construireCroyanceHumaine,
} from './humain.mjs';

export const ENSEMBLE_DEFAUTS = Object.freeze({
  weights: Object.freeze({ pos: 0.25, quad: 0.25, find: 0.25, human: 0.25 }),
  frequencyWeight: 0.5,
  candidateBonus: 0.15,
  candidateOnlyAfterFirst: true,
  maxAttempts: 6,
  tieEps: 0.005,
  priorAlpha: 0.3,
  priorMix: 0.965,
  humanTopK: HUMAIN_DEFAUTS.topK,
  humanLoad: HUMAIN_DEFAUTS.load,
  humanGuess: HUMAIN_DEFAUTS.guess,
  humanYellow: HUMAIN_DEFAUTS.yellow,
  humanDistinctYellow: HUMAIN_DEFAUTS.distinctYellow,
  humanGray: HUMAIN_DEFAUTS.gray,
  humanDuplicate: HUMAIN_DEFAUTS.duplicate,
  findBits: 12,
});

export function choisirCoupEnsemble({
  pool,
  remaining,
  k,
  attemptsLeft,
  maxPairs = 3000000,
  freq = null,
  degree = 'd1',
  config = {},
  fctx = null,
  outils,
}) {
  if (!remaining.length) return null;
  if (remaining.length === 1) return remaining[0];
  if (!outils?.feedbackCode) throw new Error('feedbackCode requis');
  const cfg = { ...POSITIONNEL_DEFAUTS, ...ENSEMBLE_DEFAUTS, ...config };
  const weights = { ...ENSEMBLE_DEFAUTS.weights, ...(config.weights || {}) };
  const endgame = remaining.length <= attemptsLeft;
  const candidats = new Set(remaining.map(s => s.w));
  let source = endgame ? remaining : pool;
  if (cfg.candidateOnlyAfterFirst && attemptsLeft < cfg.maxAttempts) {
    const candidatsSource = source.filter(m => candidats.has(m.w));
    if (candidatsSource.length) source = candidatsSource;
  }
  const model = construireModelePositionnel(remaining, k);
  const nMax = Math.max(1, Math.floor(maxPairs / Math.max(1, remaining.length)));
  let W;
  if (!endgame && outils.prefiltrer) W = outils.prefiltrer(source, remaining, k, maxPairs);
  else if (source.length <= nMax) W = source;
  else {
    const scored = source.map(m => ({ m, sc: scorePositionnel(m, model, degree, cfg) }));
    scored.sort((a, b) => b.sc - a.sc || (freq ? (freq.get(a.m.w) ?? 1000000) - (freq.get(b.m.w) ?? 1000000) : 0));
    W = scored.slice(0, nMax).map(x => x.m);
  }
  const N = remaining.length;
  const nClasses = 3 ** k;
  const toutVert = nClasses - 1;
  const stats = statsFeedback(k);
  const cnt = new Int32Array(nClasses);
  const P = new Float64Array(nClasses);
  const M = new Float64Array(nClasses);
  const H = new Float64Array(nClasses);
  const rankSum = new Float64Array(nClasses);
  let pi = null;
  if (cfg.countsMap && cfg.priorMix > 0 && outils.poidsPrior) {
    let somme = 0;
    for (const s of remaining) somme += outils.poidsPrior(cfg.countsMap, s.w, cfg.priorAlpha);
    if (somme > 0) {
      pi = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        pi[i] = (1 - cfg.priorMix) / N + cfg.priorMix * (outils.poidsPrior(cfg.countsMap, remaining[i].w, cfg.priorAlpha) / somme);
      }
    }
  }
  let maxLog = 0;
  if (cfg.countsMap) {
    for (const m of source) maxLog = Math.max(maxLog, Math.log10((cfg.countsMap.get(m.w) || 0) + 1));
  }
  const belief = construireCroyanceHumaine(remaining, fctx, cfg.humanTopK);
  const access = accessibilitesCoups(W, cfg.countsMap);
  const F = fctx?.F || null;
  const fsum = fctx?.fsum || 1;
  const fRank = x => x <= 1 ? 1 : 1 + Math.log2(x) / cfg.findBits;
  const feedbackWeights = {
    yellow: cfg.humanYellow,
    distinctYellow: cfg.humanDistinctYellow,
    gray: cfg.humanGray,
    duplicate: cfg.humanDuplicate,
  };
  const items = [];
  for (const m of W) {
    cnt.fill(0); P.fill(0); M.fill(0); H.fill(0); rankSum.fill(0);
    for (let i = 0; i < N; i++) {
      const s = remaining[i];
      const code = outils.feedbackCode(m.codes, s.codes, k);
      cnt[code]++;
      P[code] += pi ? pi[i] : 1 / N;
      if (F) M[code] += F.get(s.w) || 0;
      H[code] += belief.h[i];
      rankSum[code] += belief.h[i] * belief.ranks[i];
    }
    let quad = 0;
    let find = 0;
    let human = 1;
    let useful = 0;
    let maxLose = 0;
    let winMass = 0;
    for (let c = 0; c < nClasses; c++) {
      const n = cnt[c];
      if (!n) continue;
      if (c !== toutVert && n > maxLose) maxLose = n;
      if (c === toutVert) {
        winMass = H[c];
        continue;
      }
      const p = P[c];
      quad += p * p;
      find += F ? p * (M[c] / fsum) ** 2 : p * p;
      const h = H[c];
      const rank = h > 0 ? rankSum[c] / h : 1;
      const load = analyseFeedback(m.codes, c, k, feedbackWeights).load;
      human += h * fRank(rank) * (1 + cfg.humanLoad * load);
      useful += (n / N) * (cfg.greenWeight * stats.green[c] + cfg.grayWeight * stats.gray[c] + cfg.yellowWeight * stats.yellow[c]);
    }
    human -= cfg.humanGuess * winMass * (access.get(m.w) || 0);
    items.push({
      m,
      quad,
      find,
      human,
      pos: scorePositionnel(m, model, degree, cfg),
      useful,
      frequency: scoreFrequence(m, cfg, freq, maxLog),
      cand: candidats.has(m.w),
      maxLose,
      garanti: maxLose <= attemptsLeft - 1,
      rank: freq ? (freq.get(m.w) ?? 1000000) : 0,
    });
  }
  normaliser(items, 'quad', true);
  normaliser(items, 'find', true);
  normaliser(items, 'human', true);
  normaliser(items, 'pos', false);
  normaliser(items, 'useful', false);
  normaliser(items, 'frequency', false);
  const totalWeight = ['pos', 'quad', 'find', 'human'].reduce((sum, key) => sum + (weights[key] || 0), 0);
  if (totalWeight <= 0) throw new Error('poids d’ensemble invalides');
  for (const item of items) {
    item.primary = (
      weights.pos * item.n_pos
      + weights.quad * item.n_quad
      + weights.find * item.n_find
      + weights.human * item.n_human
    ) / totalWeight;
    item.secondary = cfg.frequencyWeight * item.n_frequency
      + cfg.feedbackWeight * item.n_useful
      + cfg.candidateBonus * (item.cand ? 1 : 0);
    item.score = item.primary + item.secondary;
  }
  let best = null;
  let bestSplit = null;
  for (const item of items) {
    const mieux = (a, b) => {
      if (a.garanti !== b.garanti) return b.garanti - a.garanti;
      const scale = Math.max(1e-12, Math.abs(a.primary), Math.abs(b.primary));
      const dp = b.primary - a.primary;
      if (Math.abs(dp) > cfg.tieEps * scale) return dp;
      const ds = b.secondary - a.secondary;
      if (Math.abs(ds) > 1e-12) return ds;
      return (a.rank - b.rank) || (a.maxLose - b.maxLose);
    };
    if (!best || mieux(item, best) < 0) best = item;
    if (!bestSplit || item.maxLose < bestSplit.maxLose || (item.maxLose === bestSplit.maxLose && item.score > bestSplit.score)) bestSplit = item;
  }
  if (bestSplit && best && best.maxLose >= N - 1 && bestSplit.maxLose < best.maxLose) return bestSplit.m;
  return best ? best.m : null;
}

function normaliser(items, key, lowerBetter) {
  if (!items.length) return;
  let min = Infinity;
  let max = -Infinity;
  for (const item of items) {
    const value = item[key];
    if (value < min) min = value;
    if (value > max) max = value;
  }
  const range = max - min;
  for (const item of items) {
    item[`n_${key}`] = range > 1e-12
      ? (lowerBetter ? (max - item[key]) / range : (item[key] - min) / range)
      : 0.5;
  }
}
