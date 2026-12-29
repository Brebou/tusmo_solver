export const HUMAIN_DEFAUTS = Object.freeze({
  topK: 32,
  load: 0.15,
  guess: 1,
  yellow: 1,
  distinctYellow: 0.25,
  gray: 0.1,
  duplicate: 0.5,
});

export function construireCroyanceHumaine(remaining, fctx, topK = HUMAIN_DEFAUTS.topK) {
  const n = remaining.length;
  const order = remaining.map((_, i) => i).sort((a, b) =>
    (fctx?.F?.get(remaining[b].w) || 0) - (fctx?.F?.get(remaining[a].w) || 0));
  const h = new Float64Array(n);
  const ranks = new Float64Array(n);
  if (!n) return { h, ranks, order, accessibleMass: 0, topK: 0 };
  const k = Math.max(0, Math.min(n, Math.floor(Number.isFinite(topK) ? topK : HUMAIN_DEFAUTS.topK)));
  if (!fctx?.F || !(fctx.fsum > 0)) {
    for (let j = 0; j < n; j++) {
      const i = order[j];
      h[i] = 1 / n;
      ranks[i] = (n + 1) / 2;
    }
    return { h, ranks, order, accessibleMass: 1, topK: 0 };
  }
  let accessibleMass = 0;
  for (let j = 0; j < k; j++) {
    const i = order[j];
    h[i] = (fctx.F.get(remaining[i].w) || 0) / fctx.fsum;
    ranks[i] = j + 1;
    accessibleMass += h[i];
  }
  const tail = Math.max(0, 1 - accessibleMass);
  if (k < n) {
    for (let j = k; j < n; j++) {
      const i = order[j];
      h[i] = tail / (n - k);
      ranks[i] = k + (n - k + 1) / 2;
    }
  }
  return { h, ranks, order, accessibleMass, topK: k };
}

export function analyseFeedback(codes, code, k, weights = {}) {
  const w = { ...HUMAIN_DEFAUTS, ...weights };
  if (code === 3 ** k - 1) return { load: 0, yellow: 0, distinctYellow: 0, gray: 0, duplicate: 0 };
  let x = code;
  let yellow = 0;
  const yellowLetters = new Set();
  const grayLetters = new Set();
  const counts = new Int32Array(26);
  for (let j = 0; j < k; j++) {
    const d = x % 3;
    x = Math.floor(x / 3);
    const letter = codes[j];
    counts[letter]++;
    if (d === 1) {
      yellow++;
      yellowLetters.add(letter);
    } else if (d === 0) {
      grayLetters.add(letter);
    }
  }
  let duplicate = 0;
  for (const letter of yellowLetters) if (counts[letter] > 1) duplicate = 1;
  for (const letter of grayLetters) if (counts[letter] > 1) duplicate = 1;
  const load = yellow * w.yellow
    + Math.max(0, yellowLetters.size - 1) * w.distinctYellow
    + grayLetters.size * w.gray
    + duplicate * w.duplicate;
  return { load, yellow, distinctYellow: yellowLetters.size, gray: grayLetters.size, duplicate };
}

export function accessibilitesCoups(mots, countsMap) {
  const values = new Map();
  let max = 0;
  for (const m of mots) {
    const value = Math.log10((countsMap?.get(m.w) || 0) + 1);
    values.set(m.w, value);
    if (value > max) max = value;
  }
  const out = new Map();
  for (const m of mots) {
    out.set(m.w, max > 0 ? 0.05 + 0.95 * values.get(m.w) / max : 0.5);
  }
  return out;
}
