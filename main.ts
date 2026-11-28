// diff-speed-01-run-20261126: a faster drop-in for makefun-diff 1.0.0.
//
// The harness runs `node /bot/main.ts` (Node 22). It reads every case from
// /input/cases.json (a JSON array of {id, input}), answers each one alone
// with run(), and writes /output/answers.json. Outside a container
// MAKEFUN_INPUT_DIR and MAKEFUN_OUTPUT_DIR stand in for /input and /output.
//
// The answer for one case is makefun-diff 1.0.0's own patch of the case's
// input { old, new }, two texts, as one JSON string. This program returns
// byte-identical answers while using far less CPU time. The reference's rule
// (vendor/makefun-diff/index.js in the kit) is, in short: a text is cut after
// every "\n" (the only separator; "\r" is part of its line), a last line with
// no "\n" is a line too; two lines are equal only when the same code units,
// newline or its absence included; the edit script keeps the common prefix,
// then the common suffix of the lines left, and between them runs Myers's
// greedy search, keeping on each diagonal the path reaching furthest into the
// old text and, when a deletion and an insertion reach the same point, the
// deletion's; the first path to reach both ends is the script.
//
// How it is fast:
// - Lines are tokenized once into plain strings; the Myers snakes compare
//   them with `===` only, and bounds checks are gone: each trimmed text gets
//   a sentinel line appended that is longer than every line in both texts, so
//   a sentinel can never equal a real line, and the two sentinels differ from
//   each other, so a snake stops exactly at either text's end.
// - The Myers forward pass keeps the full V history in one flat Int32Array
//   (row d starts at d*d, diagonal k at +k+d) so the exact script is
//   recovered by backtracking with only the forward tie-break rule — no
//   per-step path objects, no linked lists, no snake walk-back. The
//   backtrack reads V[d-1] and the tie-break (deletion wins ties) to find
//   each step's pre-snake point, which is exact by construction.
// - Two modes: while the wavefront is provably inside both texts (the
//   previous row's max x is below N, and below M - d, so every insertion
//   candidate's y is below M), validity checks are skipped and a DEAD
//   sentinel propagates through max(); once the wavefront touches an edge
//   the loop switches to the reference's exact validity rules for the
//   remaining rows. The switch is sound: max x only grows with d.
// - Nothing is cached between cases; each run(input) answers alone.

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';

// V8's incremental marking off, set before any of the work runs (the rules:
// the house baseline runs with --no-incremental-marking, and an entry may
// tune V8's flags too).
setFlagsFromString('--no-incremental-marking');

/** A value no real x can take: a diagonal the search never reached. */
const DEAD = -1e9;

/** One run of the edit script: kept, deleted or inserted lines, in order. */
type Run = { kind: string; count: number };

/** A text's lines, each with its "\n" (the last one without, when the text
 * does not end in one). The empty text has no lines; "\n" has one, an empty
 * line. */
function tokenize(text: string): string[] {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const lines = new Array<string>(last + (parts[last] !== '' ? 1 : 0));
  let w = 0;
  for (let i = 0; i < last; i++) lines[w++] = parts[i] + '\n';
  if (parts[last] !== '') lines[w++] = parts[last];
  return lines;
}

/**
 * Myers's greedy search over the trimmed line arrays a (N lines) and b
 * (M lines), both carrying a sentinel line at index N / M that matches
 * nothing. Returns the edit distance D, the winning diagonal k, and the
 * flat V history: row d starts at d*d, diagonal k at +k+d, value the old
 * lines consumed (0..N), DEAD when unreachable.
 */
function myers(a: string[], b: string[], N: number, M: number): { D: number; k: number; V: Int32Array } {
  const maxD = N + M;
  let cap = 4096;
  let V = new Int32Array(cap * cap);
  const ensure = (d: number): void => {
    const need = (d + 1) * (d + 1);
    if (need <= V.length) return;
    let nc = cap;
    while (nc * nc < need) nc *= 2;
    const nV = new Int32Array(nc * nc);
    nV.set(V);
    V = nV;
    cap = nc;
  };
  // d = 0: the snake from (0, 0); the sentinels stop it at either end.
  let x = 0;
  let y = 0;
  while (a[x] === b[y]) {
    x++;
    y++;
  }
  V[0] = x;
  if (x === N && y === M) return { D: 0, k: 0, V };
  let rowMaxX = x;
  let checked = false;
  for (let d = 1; d <= maxD; d++) {
    ensure(d);
    const prevBase = (d - 1) * (d - 1);
    const base = d * d;
    // The wavefront touches an edge only in the last rows: max x only grows
    // with d, so once this flips it stays flipped.
    if (!checked && !(rowMaxX < N && rowMaxX + d < M)) checked = true;
    let nMaxX = 0;
    if (!checked) {
      // Unchecked: every live candidate is valid by the guard above, and
      // DEAD propagates (DEAD + 1 and DEAD stay far below zero).
      {
        const ins = V[prevBase];
        if (ins >= 0) {
          let xx = ins;
          let yy = ins + d;
          while (a[xx] === b[yy]) {
            xx++;
            yy++;
          }
          V[base] = xx;
          if (xx > nMaxX) nMaxX = xx;
          if (xx === N && yy === M) return { D: d, k: -d, V };
        } else V[base] = DEAD;
      }
      // Middle diagonals. The deletion candidate for step k is the insertion
      // candidate of step k - 2, carried in a register: one V load per step.
      let del = V[prevBase];
      let insIdx = 2;
      let curIdx = 2;
      for (let k = -d + 2; k <= d - 2; k += 2) {
        const ins = V[prevBase + insIdx];
        // max() picks the deletion on ties (the values are equal then), which
        // is the reference's tie-break; measured faster than the branch.
        const xv = Math.max(del + 1, ins);
        if (xv >= 0) {
          let xx = xv;
          let yy = xv - k;
          while (a[xx] === b[yy]) {
            xx++;
            yy++;
          }
          V[base + curIdx] = xx;
          if (xx > nMaxX) nMaxX = xx;
          if (xx === N && yy === M) return { D: d, k, V };
        } else V[base + curIdx] = DEAD;
        del = ins;
        insIdx += 2;
        curIdx += 2;
      }
      {
        const xv = del + 1;
        if (xv >= 0) {
          let xx = xv;
          let yy = xv - d;
          while (a[xx] === b[yy]) {
            xx++;
            yy++;
          }
          V[base + 2 * d] = xx;
          if (xx > nMaxX) nMaxX = xx;
          if (xx === N && yy === M) return { D: d, k: d, V };
        } else V[base + 2 * d] = DEAD;
      }
    } else {
      // Checked: the reference's exact validity rules (a move past the end
      // of either text is no candidate; the deletion wins ties).
      {
        const ins = V[prevBase];
        let xv = -1;
        if (ins >= 0 && ins - (-d + 1) < M) xv = ins;
        if (xv !== -1) {
          let xx = xv;
          let yy = xv + d;
          while (a[xx] === b[yy]) {
            xx++;
            yy++;
          }
          V[base] = xx;
          if (xx > nMaxX) nMaxX = xx;
          if (xx === N && yy === M) return { D: d, k: -d, V };
        } else V[base] = DEAD;
      }
      let del = V[prevBase];
      let insIdx = 2;
      let curIdx = 2;
      for (let k = -d + 2; k <= d - 2; k += 2) {
        const ins = V[prevBase + insIdx];
        const delOk = del >= 0 && del < N;
        const insOk = ins >= 0 && ins - (k + 1) < M;
        const delVal = delOk ? del + 1 : -2;
        const insVal = insOk ? ins : -2;
        // max() is the same choice: on ties the values are equal, and the
        // deletion is the one the reference takes.
        const xv = Math.max(delVal, insVal);
        if (xv >= 0) {
          let xx = xv;
          let yy = xv - k;
          while (a[xx] === b[yy]) {
            xx++;
            yy++;
          }
          V[base + curIdx] = xx;
          if (xx > nMaxX) nMaxX = xx;
          if (xx === N && yy === M) return { D: d, k, V };
        } else V[base + curIdx] = DEAD;
        del = ins;
        insIdx += 2;
        curIdx += 2;
      }
      {
        const delv = del;
        let xv = -1;
        if (delv >= 0 && delv < N) xv = delv + 1;
        if (xv !== -1) {
          let xx = xv;
          let yy = xv - d;
          while (a[xx] === b[yy]) {
            xx++;
            yy++;
          }
          V[base + 2 * d] = xx;
          if (xx > nMaxX) nMaxX = xx;
          if (xx === N && yy === M) return { D: d, k: d, V };
        } else V[base + 2 * d] = DEAD;
      }
    }
    rowMaxX = nMaxX;
  }
  throw new Error('no path');
}

/**
 * The edit script's runs, recovered from the V history. At distance d on
 * diagonal k the current point is (V_d[k], V_d[k] - k); the step into it
 * came from the candidate the forward pass picked, which the same
 * tie-break recomputes from V[d-1]; the snake between the pre-snake point
 * and the current point is all kept lines. No snake is ever walked back.
 */
function backtrack(N: number, M: number, res: { D: number; k: number; V: Int32Array }): Run[] {
  const { D, k: kEnd, V } = res;
  const runs: Run[] = [];
  let d = D;
  let k = kEnd;
  let x = V[d * d + k + d];
  const push = (kind: string, count: number): void => {
    if (count <= 0) return;
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === kind) last.count += count;
    else runs.push({ kind, count });
  };
  while (d > 0) {
    const prevBase = (d - 1) * (d - 1);
    // Diagonals k-1 / k+1 are only defined at d-1 inside [-(d-1), d-1];
    // outside that range the flat slot belongs to another d and must not
    // be read.
    const del = k - 1 >= -(d - 1) && k - 1 <= d - 1 ? V[prevBase + (k - 1) + (d - 1)] : DEAD;
    const ins = k + 1 >= -(d - 1) && k + 1 <= d - 1 ? V[prevBase + (k + 1) + (d - 1)] : DEAD;
    const delOk = del >= 0 && del < N;
    const insOk = ins >= 0 && ins - (k + 1) < M;
    const delVal = delOk ? del + 1 : -2;
    const insVal = insOk ? ins : -2;
    const isDel = delVal >= insVal;
    const xPre = isDel ? delVal : insVal;
    push('=', x - xPre);
    if (isDel) {
      push('-', 1);
      x = xPre - 1;
      k = k - 1;
    } else {
      push('+', 1);
      x = xPre;
      k = k + 1;
    }
    d--;
  }
  push('=', x);
  runs.reverse();
  return runs;
}

/** A line as the patch writes it: its op, the line, a newline, and "%" on a
 * line of its own when it had none. */
function written(op: string, line: string): string {
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** make.fun's own patch of the two texts, from the edit script's runs. */
function buildPatch(a: string[], b: string[], runs: Run[], n: number, m: number): string {
  const changes: { o: number; p: number; dels: number; ins: number }[] = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === '=') {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === '-') {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }
  // The hunks: change runs at most 2 * 3 kept lines apart share one.
  const hunks: { o: number; p: number; dels: number; ins: number }[][] = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h?.[h.length - 1];
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0] as { o: number; p: number; dels: number; ins: number };
    const last = h[h.length - 1] as { o: number; p: number; dels: number; ins: number };
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', a[at] as string));
      for (let i = 0; i < c.dels; i++) out.push(written('-', a[c.o + i] as string));
      for (let i = 0; i < c.ins; i++) out.push(written('+', b[c.p + i] as string));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', a[at] as string));
  }
  return out.join('');
}

/** makefun-diff 1.0.0's answer for one case's input. */
export function run(input: { old: string; new: string }): string {
  const a = tokenize(input.old);
  const b = tokenize(input.new);
  const n = a.length;
  const m = b.length;
  // The common prefix, then the common suffix of what is left.
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const aa = a.slice(prefix, n - suffix);
  const bb = b.slice(prefix, m - suffix);
  // Sentinels longer than every line in both texts: they can never equal a
  // real line, and they differ from each other, so a snake stops exactly at
  // either text's end without bounds checks.
  let maxLen = 0;
  for (let i = 0; i < aa.length; i++) {
    const l = (aa[i] as string).length;
    if (l > maxLen) maxLen = l;
  }
  for (let i = 0; i < bb.length; i++) {
    const l = (bb[i] as string).length;
    if (l > maxLen) maxLen = l;
  }
  aa.push('x'.repeat(maxLen + 1));
  bb.push('x'.repeat(maxLen + 2));
  const N = aa.length - 1;
  const M = bb.length - 1;
  const runs: Run[] = [];
  if (prefix > 0) runs.push({ kind: '=', count: prefix });
  if (N > 0 || M > 0) runs.push(...backtrack(N, M, myers(aa, bb, N, M)));
  if (suffix > 0) runs.push({ kind: '=', count: suffix });
  return buildPatch(a, b, runs, n, m);
}

// ---------------------------------------------------------------- the driver

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const cases = JSON.parse(readFileSync(join(INPUT_DIR, 'cases.json'), 'utf8')) as { id: string; input: { old: string; new: string } }[];
const answers: string[] = [];
for (const c of cases) answers.push(run(c.input));
writeFileSync(join(OUTPUT_DIR, 'answers.json'), JSON.stringify(answers));
