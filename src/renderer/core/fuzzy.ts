import { fold } from './fold';

export const NAME_EXACT = 1000;
export const NAME_PREFIX = 900;
export const NAME_WORD_COVER = 820;
export const NAME_SUBSTRING = 700;

export interface PreparedQuery {
  query: string;
  tokens: readonly string[];
  invSqrtTokens: number;
}

export interface FoldedText {
  folded: string;
  words: readonly string[];
}

const INF = 0x3fffffff;
let dpCap = 64;
let dpPrev2 = new Int32Array(dpCap);
let dpPrev = new Int32Array(dpCap);
let dpCur = new Int32Array(dpCap);

function ensureDp(size: number): void {
  if (size <= dpCap) return;
  while (dpCap < size) dpCap *= 2;
  dpPrev2 = new Int32Array(dpCap);
  dpPrev = new Int32Array(dpCap);
  dpCur = new Int32Array(dpCap);
}

export function prepareQuery(rawQuery: string): PreparedQuery | null {
  const query = fold(rawQuery.trim());
  if (query === '') return null;
  const tokens = query.split(/\s+/).filter((t) => t !== '');
  if (tokens.length === 0) return null;
  return { query, tokens, invSqrtTokens: 1 / Math.sqrt(tokens.length) };
}

export function prepareText(raw: string): FoldedText {
  const folded = fold(raw);
  const words = folded.split(/[^a-z0-9]+/).filter((w) => w !== '');
  return { folded, words };
}

export function fuzzyScorePrepared(pq: PreparedQuery, target: FoldedText): number | null {
  let total = 0;
  for (let i = 0; i < pq.tokens.length; i += 1) {
    const s = tokenScore(pq.tokens[i]!, target.folded, target.words);
    if (s === null) return null;
    total += s;
  }
  return total * pq.invSqrtTokens;
}

export function nameMatchScorePrepared(pq: PreparedQuery, target: FoldedText): number | null {
  const name = target.folded;
  if (pq.query === name) return NAME_EXACT;
  if (name.startsWith(pq.query)) return NAME_PREFIX;
  let allCover = true;
  for (let i = 0; i < pq.tokens.length; i += 1) {
    const tok = pq.tokens[i]!;
    let covered = false;
    for (let j = 0; j < target.words.length; j += 1) {
      if (target.words[j]!.startsWith(tok)) {
        covered = true;
        break;
      }
    }
    if (!covered) {
      allCover = false;
      break;
    }
  }
  if (allCover) return NAME_WORD_COVER;
  if (name.includes(pq.query)) return NAME_SUBSTRING;
  return fuzzyScorePrepared(pq, target);
}

export function fuzzyScore(rawQuery: string, rawTarget: string): number | null {
  const pq = prepareQuery(rawQuery);
  if (pq === null) return 0;
  return fuzzyScorePrepared(pq, prepareText(rawTarget));
}

export function nameMatchScore(rawQuery: string, rawName: string): number | null {
  const pq = prepareQuery(rawQuery);
  if (pq === null) return null;
  return nameMatchScorePrepared(pq, prepareText(rawName));
}

function tokenScore(token: string, whole: string, words: readonly string[]): number | null {
  if (token === '') return 0;

  if (whole.includes(token)) {
    return 55 + Math.min(token.length, 12);
  }

  let best: number | null = null;
  for (let i = 0; i < words.length; i += 1) {
    const s = subsequenceInWord(token, words[i]!);
    if (s !== null && (best === null || s > best)) best = s;
  }
  if (best !== null) return best;

  return typoScore(token, words);
}

function typoScore(token: string, words: readonly string[]): number | null {
  if (token.length <= 2) return null;
  const budget = token.length <= 4 ? 1 : 2;
  let best: number | null = null;
  for (let i = 0; i < words.length; i += 1) {
    const d = editDistance(token, words[i]!, budget);
    if (d !== null && (best === null || d < best)) best = d;
  }
  if (best === null) return null;
  return Math.max(0.5, 10 - 4 * best);
}

function editDistance(a: string, b: string, max: number): number | null {
  if (a === b) return 0;
  const al = a.length;
  const bl = b.length;
  if (Math.abs(al - bl) > max) return null;

  ensureDp(bl + 1);
  let prev2 = dpPrev2;
  let prev = dpPrev;
  let cur = dpCur;
  for (let j = 0; j <= bl; j += 1) {
    prev2[j] = INF;
    prev[j] = j;
  }

  for (let i = 1; i <= al; i += 1) {
    cur[0] = i;
    let rowMin = i;
    const ai = a.charCodeAt(i - 1);
    const aiPrev = i > 1 ? a.charCodeAt(i - 2) : -1;
    for (let j = 1; j <= bl; j += 1) {
      const bj = b.charCodeAt(j - 1);
      const cost = ai === bj ? 0 : 1;
      const above = prev[j]! + 1;
      const left = cur[j - 1]! + 1;
      const diag = prev[j - 1]! + cost;
      let v = above < left ? above : left;
      if (diag < v) v = diag;
      if (i > 1 && j > 1 && ai === b.charCodeAt(j - 2) && aiPrev === bj) {
        const trans = prev2[j - 2]! + 1;
        if (trans < v) v = trans;
      }
      cur[j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return null;
    const tmp = prev2;
    prev2 = prev;
    prev = cur;
    cur = tmp;
  }
  return prev[bl]!;
}

function subsequenceInWord(token: string, word: string): number | null {
  if (token.length > word.length) return null;

  let wi = 0;
  let prev = -2;
  let score = 1;

  for (let qi = 0; qi < token.length; qi += 1) {
    const qc = token.charCodeAt(qi);
    let j = wi;
    while (j < word.length && word.charCodeAt(j) !== qc) j += 1;

    if (j >= word.length) {
      const swapped =
        qi + 1 < token.length &&
        wi < word.length - 1 &&
        word.charCodeAt(wi) === token.charCodeAt(qi + 1) &&
        word.charCodeAt(wi + 1) === qc;
      if (!swapped) return null;
      score += 2;
      prev = wi + 1;
      wi = wi + 2;
      qi += 1;
      continue;
    }

    if (prev >= 0 && j > prev + 1) {
      score -= Math.min((j - prev - 1) * 0.5, 3);
    }
    if (j === 0) score += 9;
    if (j === prev + 1) score += 5;

    score += 1;
    prev = j;
    wi = j + 1;
  }

  return Math.max(score, 0.5);
}
