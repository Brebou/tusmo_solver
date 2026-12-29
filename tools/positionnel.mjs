export const POSITIONNEL_DEFAUTS = Object.freeze({
  posWeight: 1,
  quadWeight: 1,
  infoWeight: 0,
  feedbackWeight: 0,
  futureWeight: 0,
  candidateBonus: 0.1,
  baseWeight: 0.05,
  degree2Weight: 0.5,
  degree3Weight: 0.25,
  greenWeight: 1,
  grayWeight: 0.5,
  yellowWeight: 0,
  frequencyWeight: 0,
  candidateOnlyAfterFirst: false,
  maxAttempts: 6,
  tieEps: 0.005,
});

const positionsModele = Array.from({ length: 26 }, () => []);
const lettresModele = [];
const positionsScore = Array.from({ length: 26 }, () => []);
const lettresScore = [];
const statsCache = new Map();

export function construireModelePositionnel(remaining, k) {
  const N = remaining.length;
  const pos1 = new Int32Array(k * 26);
  const pos2 = new Int32Array(k * 26);
  const pos3 = new Int32Array(k * 26);
  const occ = [new Int32Array(k * 26), new Int32Array(k * 26), new Int32Array(k * 26)];
  const base = new Int32Array(26);
  lettresModele.length = 0;
  for (const s of remaining) {
    for (let c = 0; c < 26; c++) positionsModele[c].length = 0;
    lettresModele.length = 0;
    for (let i = 0; i < k; i++) {
      const c = s.codes[i];
      if (!positionsModele[c].length) lettresModele.push(c);
      positionsModele[c].push(i);
      pos1[i * 26 + c]++;
      const d = positionsModele[c].length - 1;
      if (d < 3) occ[d][i * 26 + c]++;
    }
    for (const c of lettresModele) {
      const ps = positionsModele[c];
      base[c]++;
      if (ps.length >= 2) for (const i of ps) pos2[i * 26 + c]++;
      if (ps.length >= 3) for (const i of ps) pos3[i * 26 + c]++;
    }
  }
  return { N, k, pos1, pos2, pos3, occ, base };
}

export function scorePositionnel(m, model, degree = 'd1', config = {}) {
  const { N, k, pos1, pos2, pos3, occ, base } = model;
  if (!N || !k) return 0;
  const baseWeight = config.baseWeight ?? POSITIONNEL_DEFAUTS.baseWeight;
  const degree2Weight = config.degree2Weight ?? POSITIONNEL_DEFAUTS.degree2Weight;
  const degree3Weight = config.degree3Weight ?? POSITIONNEL_DEFAUTS.degree3Weight;
  for (const c of lettresScore) positionsScore[c].length = 0;
  lettresScore.length = 0;
  for (let i = 0; i < k; i++) {
    const c = m.codes[i];
    if (!positionsScore[c].length) lettresScore.push(c);
    positionsScore[c].push(i);
  }
  let raw = 0;
  if (degree === 'd1') {
    for (let i = 0; i < k; i++) raw += pos1[i * 26 + m.codes[i]] / N;
  } else {
    const maxDegree = degree === 'occ2' || degree === 'atleast2' ? 2 : 3;
    const atLeast = degree.startsWith('atleast');
    if (!['occ2', 'occ3', 'atleast2', 'atleast3'].includes(degree)) throw new Error(`degré positionnel inconnu : ${degree}`);
    for (const c of lettresScore) {
      const ps = positionsScore[c];
      const i0 = ps[0];
      if (atLeast) {
        raw += pos1[i0 * 26 + c] / N;
        if (maxDegree >= 2) raw += degree2Weight * pos2[i0 * 26 + c] / N;
        if (maxDegree >= 3) raw += degree3Weight * pos3[i0 * 26 + c] / N;
        for (let d = 1; d < ps.length && d < maxDegree; d++) {
          const i = ps[d];
          raw += (d === 1 ? degree2Weight : degree3Weight)
            * (d === 1 ? pos2[i * 26 + c] : pos3[i * 26 + c]) / N;
        }
      } else {
        raw += occ[0][i0 * 26 + c] / N;
        if (maxDegree >= 2) raw += degree2Weight * occ[1][i0 * 26 + c] / N;
        if (maxDegree >= 3) raw += degree3Weight * occ[2][i0 * 26 + c] / N;
        for (let d = 1; d < ps.length && d < maxDegree; d++) {
          const i = ps[d];
          raw += (d === 1 ? degree2Weight : degree3Weight) * occ[d][i * 26 + c] / N;
        }
      }
    }
  }
  for (const c of lettresScore) raw += baseWeight * base[c] / N;
  return raw / k;
}

export function scoreFrequence(m, config = {}, freq = null, maxLog = 1) {
  if (config.countsMap) {
    const value = Math.log10((config.countsMap.get(m.w) || 0) + 1);
    return maxLog > 0 ? value / maxLog : 0.5;
  }
  if (freq) {
    const rank = freq.get(m.w) ?? 1000000;
    return 1 / Math.log2(rank + 1);
  }
  return 0.5;
}

export function choisirCoupPositionnel({
  pool,
  remaining,
  k,
  attemptsLeft,
  maxPairs = 3000000,
  freq = null,
  mode = 'quad',
  degree = 'd1',
  config = {},
  fctx = null,
  outils,
}) {
  if (!remaining.length) return null;
  if (remaining.length === 1) return remaining[0];
  if (!outils?.feedbackCode) throw new Error('feedbackCode requis');
  if (!['pos', 'quad'].includes(mode)) throw new Error(`mode positionnel inconnu : ${mode}`);
  const cfg = { ...POSITIONNEL_DEFAUTS, ...config };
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
  if (mode === 'quad' && !endgame && outils.prefiltrer) W = outils.prefiltrer(source, remaining, k, maxPairs);
  else if (source.length <= nMax) W = source;
  else {
    const scored = source.map(m => ({ m, sc: scorePositionnel(m, model, degree, cfg) }));
    scored.sort((a, b) => b.sc - a.sc || (freq ? (freq.get(a.m.w) ?? 1000000) - (freq.get(b.m.w) ?? 1000000) : 0));
    W = scored.slice(0, nMax).map(x => x.m);
  }
  const nClasses = 3 ** k;
  const toutVert = nClasses - 1;
  const stats = statsFeedback(k);
  const cnt = new Int32Array(nClasses);
  const N = remaining.length;
  let maxLog = 0;
  if (cfg.frequencyWeight > 0 && cfg.countsMap) {
    for (const m of source) maxLog = Math.max(maxLog, Math.log10((cfg.countsMap.get(m.w) || 0) + 1));
  }
  let pi = null;
  const priorAlpha = cfg.priorAlpha ?? 0.3;
  const priorMix = cfg.priorMix ?? 0.965;
  if (mode === 'quad' && cfg.countsMap && priorMix > 0 && outils.poidsPrior) {
    let somme = 0;
    for (const s of remaining) somme += outils.poidsPrior(cfg.countsMap, s.w, priorAlpha);
    if (somme > 0) {
      pi = new Float64Array(N);
      for (let i = 0; i < N; i++) {
        pi[i] = (1 - priorMix) / N + priorMix * (outils.poidsPrior(cfg.countsMap, remaining[i].w, priorAlpha) / somme);
      }
    }
  }
  const probaP = new Float64Array(nClasses);
  const massF = cfg.futureWeight > 0 && fctx?.F ? new Float64Array(nClasses) : null;
  const biais = outils.biaisDeFreq ? outils.biaisDeFreq(attemptsLeft, N) : 0;
  let rangBest = Infinity;
  if (freq && biais > 0) {
    for (const s of remaining) {
      const r = freq.get(s.w);
      if (r !== undefined && r < rangBest) rangBest = r;
    }
  }
  let best = null;
  let bestSplit = null;
  for (const m of W) {
    cnt.fill(0);
    probaP.fill(0);
    if (massF) massF.fill(0);
    let maxLose = 0;
    for (let i = 0; i < N; i++) {
      const s = remaining[i];
      const code = outils.feedbackCode(m.codes, s.codes, k);
      cnt[code]++;
      if (pi) probaP[code] += pi[i];
      if (massF) massF[code] += fctx.F.get(s.w) || 0;
    }
    let entropy = 0;
    let quad = 0;
    let useful = 0;
    let future = 0;
    for (let c = 0; c < nClasses; c++) {
      const n = cnt[c];
      if (!n) continue;
      if (c !== toutVert && n > maxLose) maxLose = n;
      if (c === toutVert) continue;
      const p = n / N;
      entropy -= p * Math.log2(p);
      quad += pi ? probaP[c] * probaP[c] : p * p;
      useful += p * (cfg.greenWeight * stats.green[c] + cfg.grayWeight * stats.gray[c] + cfg.yellowWeight * stats.yellow[c]);
      if (massF) future += p * ((massF[c] / (fctx.fsum || 1)) / (1 + Math.log2(n)));
    }
    const pos = scorePositionnel(m, model, degree, cfg);
    const cand = candidats.has(m.w);
    const frequence = cfg.frequencyWeight > 0 ? scoreFrequence(m, cfg, freq, maxLog) : 0;
    let primaryScore = quad;
    if (mode === 'quad' && rangBest !== Infinity) {
      const rank = freq ? (freq.get(m.w) ?? 1000000) : 0;
      const ratio = rank <= rangBest ? 1 : rangBest / rank;
      primaryScore *= 1 + biais * (1 - ratio);
    }
    const primary = mode === 'quad'
      ? -cfg.quadWeight * primaryScore
      : cfg.infoWeight * entropy + cfg.posWeight * pos;
    const secondary = mode === 'quad'
      ? cfg.posWeight * pos + cfg.feedbackWeight * useful + cfg.futureWeight * future + cfg.frequencyWeight * frequence + cfg.candidateBonus * (cand ? 1 : 0)
      : cfg.feedbackWeight * useful + cfg.futureWeight * future + cfg.frequencyWeight * frequence + cfg.candidateBonus * (cand ? 1 : 0);
    const score = primary + secondary;
    const garanti = maxLose <= attemptsLeft - 1;
    const rank = freq ? (freq.get(m.w) ?? 1000000) : 0;
    const item = { m, score, primary, secondary, maxLose, garanti, rank };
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

export function statsFeedback(k) {
  let stats = statsCache.get(k);
  if (stats) return stats;
  const n = 3 ** k;
  const green = new Int32Array(n);
  const yellow = new Int32Array(n);
  const gray = new Int32Array(n);
  for (let code = 0; code < n; code++) {
    let x = code;
    for (let i = 0; i < k; i++) {
      const d = x % 3;
      x = Math.floor(x / 3);
      if (d === 2) green[code]++;
      else if (d === 1) yellow[code]++;
      else gray[code]++;
    }
  }
  stats = { green, yellow, gray };
  statsCache.set(k, stats);
  return stats;
}
