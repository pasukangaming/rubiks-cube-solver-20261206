// Rubik's Cube solver — a deterministic Kociemba two-phase solver, written from scratch.
//
// Reads /input/<id>/cube.txt for every instance in the input directory (i001..i010)
// and writes /output/<id>/solution.txt for each, creating the directories as needed.
// Runs as `node /bot/main.ts` on Node 22. No network, no wall clock, no randomness:
// every search budget is a node count, so two executions write byte-identical output.
//
// Method: phase 1 drives the cube into the G1 subgroup (all corners/edges oriented
// and the four middle-slice edges in the middle layer) over the twist/flip/slice
// coordinates, guided by pruning tables built at runtime by breadth-first search.
// Phase 2 then solves the remaining corner/edge permutations using only the ten
// moves that stay inside G1 (U, D quarter/half turns and R, L, F, B half turns).
// An iterative-deepening search over the total length keeps the shortest solution
// found across several phase-1 candidates.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Small combinatorial helpers
// ---------------------------------------------------------------------------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function C(n, k) {
  if (k < 0 || k > n || n < 0) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

const FACES = 'URFDLB';
// Opposite face of each face: U<->D, R<->L, F<->B.
const OPP = [3, 4, 5, 0, 1, 2];

// ---------------------------------------------------------------------------
// The six quarter turns, as cubie permutations and orientation deltas.
// Face order U, R, F, D, L, B; corner order URF UFL ULB UBR DFR DLF DBL DRB;
// edge order UR UF UL UB DR DF DL DB FR FL BL BR. A move applies as
// newCp[to] = cp[m.cp[to]], newCo[to] = (co[m.cp[to]] + m.co[to]) % 3 (edges likewise).
// ---------------------------------------------------------------------------
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// A move number is face * 3 + power: power 0 = quarter turn, 1 = half turn,
// 2 = counter-quarter turn. Its name is e.g. "U", "U2", "U'".
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// The ten moves that stay inside the G1 subgroup, in search order.
const P2MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16]; // U U2 U' D D2 D' R2 L2 F2 B2

// ---------------------------------------------------------------------------
// Facelet string <-> cubie state. Facelet order is Kociemba's: faces U R F D L B,
// nine facelets each, row by row as seen from outside the cube.
// ---------------------------------------------------------------------------
// Facelet indices of each corner position (U/D facelet first, then the other two
// clockwise) and each edge position, in the corner/edge orders above.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function parseFacelets(s) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    const pos = CORNER_FACELET[i];
    let ori = 0;
    while (ori < 3 && s[pos[ori]] !== 'U' && s[pos[ori]] !== 'D') ori++;
    const c0 = s[pos[ori]], c1 = s[pos[(ori + 1) % 3]], c2 = s[pos[(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      const cc = CORNER_COLOR[k];
      if (cc[0] === c0 && cc[1] === c1 && cc[2] === c2) { j = k; break; }
    }
    cp[i] = j;
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const pos = EDGE_FACELET[i];
    const a = s[pos[0]], b = s[pos[1]];
    let j = -1, o = 0;
    for (let k = 0; k < 12; k++) {
      const ec = EDGE_COLOR[k];
      if (ec[0] === a && ec[1] === b) { j = k; o = 0; break; }
      if (ec[0] === b && ec[1] === a) { j = k; o = 1; break; }
    }
    ep[i] = j;
    eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Coordinates. Twist: co[0..6] as base-3 digits. Flip: eo[0..10] as bits.
// Slice: the four middle-slice edges (values 8..11) sit at four of the twelve edge
// slots; the coordinate is 494 minus the combinatorial rank of those slots, so the
// solved cube (slice edges at slots 8, 9, 10, 11) has slice 0.
// Corner/edge permutations use the factorial number system.
// ---------------------------------------------------------------------------
function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function sliceOf(ep) {
  const pos = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  return 494 - (C(pos[0], 1) + C(pos[1], 2) + C(pos[2], 3) + C(pos[3], 4));
}
function permIndex(p) {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  const p = new Array(n);
  let x = idx;
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (x / f) | 0;
    x -= q * f;
    p[i] = avail.splice(q, 1)[0];
  }
  return p;
}

// ---------------------------------------------------------------------------
// Single-array quarter-turn appliers, used to build the move tables.
// ---------------------------------------------------------------------------
function rotCp(cp, face) {
  const p = BASIC[face].cp, o = new Array(8);
  for (let i = 0; i < 8; i++) o[i] = cp[p[i]];
  return o;
}
function rotEp(ep, face) {
  const p = BASIC[face].ep, o = new Array(12);
  for (let i = 0; i < 12; i++) o[i] = ep[p[i]];
  return o;
}
function rotCo(co, face) {
  const p = BASIC[face].cp, c = BASIC[face].co, o = new Array(8);
  for (let i = 0; i < 8; i++) o[i] = (co[p[i]] + c[i]) % 3;
  return o;
}
function rotEo(eo, face) {
  const p = BASIC[face].ep, e = BASIC[face].eo, o = new Array(12);
  for (let i = 0; i < 12; i++) o[i] = (eo[p[i]] + e[i]) % 2;
  return o;
}
// Apply move m (face*3+power) to an array with a quarter-turn applier.
function applyArr(fn, arr, m) {
  let a = arr;
  const face = (m / 3) | 0;
  const n = (m % 3) + 1;
  for (let k = 0; k < n; k++) a = fn(a, face);
  return a;
}

// Representative arrays for each coordinate value (everything else solved).
function coFromTwist(t) {
  const co = new Array(8).fill(0);
  let x = t;
  for (let i = 6; i >= 0; i--) { co[i] = x % 3; x = (x / 3) | 0; }
  let s = 0;
  for (let i = 0; i < 7; i++) s += co[i];
  co[7] = (3 - (s % 3)) % 3;
  return co;
}
function eoFromFlip(f) {
  const eo = new Array(12).fill(0);
  let x = f;
  for (let i = 10; i >= 0; i--) { eo[i] = x % 2; x = (x / 2) | 0; }
  // Edge orientation has even parity over all twelve edges, so the last edge's
  // orientation is forced by the other eleven; R and B moves pull it into the
  // first eleven slots, so the representative must carry the right value.
  let s = 0;
  for (let i = 0; i < 11; i++) s += eo[i];
  eo[11] = s % 2;
  return eo;
}
function epFromSlice(s) {
  // Unrank the combinatorial number system: positions p0<p1<p2<p3 with
  // 494 - s = C(p3,4) + C(p2,3) + C(p1,2) + C(p0,1).
  let rem = 494 - s;
  const p = [0, 0, 0, 0];
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (C(n + 1, k) <= rem) n++;
    p[k - 1] = n;
    rem -= C(n, k);
  }
  const ep = new Array(12);
  const others = [0, 1, 2, 3, 4, 5, 6, 7];
  let oi = 0, si = 0;
  for (let i = 0; i < 12; i++) {
    if (si < 4 && p[si] === i) { ep[i] = 8 + si; si++; }
    else ep[i] = others[oi++];
  }
  return ep;
}
function epFromEp8(e) {
  const p = permFromIndex(e, 8);
  const ep = new Array(12);
  for (let i = 0; i < 8; i++) ep[i] = p[i];
  for (let i = 8; i < 12; i++) ep[i] = i;
  return ep;
}
function epFromSlicePerm(s) {
  const p = permFromIndex(s, 4);
  const ep = new Array(12);
  for (let i = 0; i < 8; i++) ep[i] = i;
  for (let i = 0; i < 4; i++) ep[8 + i] = 8 + p[i];
  return ep;
}

// ---------------------------------------------------------------------------
// Move tables: how each coordinate changes under each of the 18 moves.
// TM[twist*18+m], FM[flip*18+m], SM[slice*18+m], CPM[cornerPerm*18+m],
// EPM[edgePerm8*18+m] and SPM[slicePerm*18+m]. EPM/SPM are only filled for the
// ten phase-2 moves (the other columns stay 0 and are never read).
// ---------------------------------------------------------------------------
let TM, FM, SM, CPM, EPM, SPM;
let STT, STF, TFT, CPS, EPS; // pruning tables (see below)

function buildMoveTables() {
  TM = new Int16Array(2187 * 18);
  FM = new Int16Array(2048 * 18);
  SM = new Int16Array(495 * 18);
  CPM = new Int32Array(40320 * 18);
  EPM = new Int32Array(40320 * 18);
  SPM = new Int16Array(24 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = coFromTwist(t);
    for (let m = 0; m < 18; m++) TM[t * 18 + m] = twistOf(applyArr(rotCo, co, m));
  }
  for (let f = 0; f < 2048; f++) {
    const eo = eoFromFlip(f);
    for (let m = 0; m < 18; m++) FM[f * 18 + m] = flipOf(applyArr(rotEo, eo, m));
  }
  for (let s = 0; s < 495; s++) {
    const ep = epFromSlice(s);
    for (let m = 0; m < 18; m++) SM[s * 18 + m] = sliceOf(applyArr(rotEp, ep, m));
  }
  for (let c = 0; c < 40320; c++) {
    const cp = permFromIndex(c, 8);
    for (let m = 0; m < 18; m++) CPM[c * 18 + m] = permIndex(applyArr(rotCp, cp, m));
  }
  for (let e = 0; e < 40320; e++) {
    const ep = epFromEp8(e);
    for (const m of P2MOVES) EPM[e * 18 + m] = permIndex(applyArr(rotEp, ep, m).slice(0, 8));
  }
  for (let s = 0; s < 24; s++) {
    const ep = epFromSlicePerm(s);
    for (const m of P2MOVES) {
      const after = applyArr(rotEp, ep, m);
      SPM[s * 18 + m] = permIndex([after[8] - 8, after[9] - 8, after[10] - 8, after[11] - 8]);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables, built by breadth-first search from the solved coordinate.
//   STT[slice*2187+twist], STF[slice*2048+flip], TFT[twist*2048+flip]:
//     exact phase-1 distances over the two coordinates named.
//   CPS[cornerPerm*24+slicePerm], EPS[edgePerm8*24+slicePerm]:
//     exact phase-2 distances over the two coordinates named.
// Each entry is the smallest number of moves that can reach the solved pair.
// ---------------------------------------------------------------------------
function bfs18(aSize, bSize, AM, BM) {
  const N = aSize * bSize;
  const tab = new Int8Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0, tail = 0;
  tab[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    const cur = q[head++];
    const d = tab[cur];
    const a = (cur / bSize) | 0;
    const b = cur - a * bSize;
    const aBase = a * 18, bBase = b * 18;
    for (let m = 0; m < 18; m++) {
      const ni = AM[aBase + m] * bSize + BM[bBase + m];
      if (tab[ni] < 0) { tab[ni] = d + 1; q[tail++] = ni; }
    }
  }
  return tab;
}
function bfs10(aSize, bSize, AM, BM) {
  const N = aSize * bSize;
  const tab = new Int8Array(N).fill(-1);
  const q = new Int32Array(N);
  let head = 0, tail = 0;
  tab[0] = 0;
  q[tail++] = 0;
  while (head < tail) {
    const cur = q[head++];
    const d = tab[cur];
    const a = (cur / bSize) | 0;
    const b = cur - a * bSize;
    const aBase = a * 18, bBase = b * 18;
    for (let k = 0; k < 10; k++) {
      const m = P2MOVES[k];
      const ni = AM[aBase + m] * bSize + BM[bBase + m];
      if (tab[ni] < 0) { tab[ni] = d + 1; q[tail++] = ni; }
    }
  }
  return tab;
}
function buildPruningTables() {
  STT = bfs18(495, 2187, SM, TM);
  STF = bfs18(495, 2048, SM, FM);
  TFT = bfs18(2187, 2048, TM, FM);
  CPS = bfs10(40320, 24, CPM, SPM);
  EPS = bfs10(40320, 24, EPM, SPM);
}

function prune1(t, f, s) {
  const a = STT[s * 2187 + t];
  const b = STF[s * 2048 + f];
  const c = TFT[t * 2048 + f];
  return a > b ? (a > c ? a : c) : (b > c ? b : c);
}
function prune2(cp, ep, sp) {
  const a = CPS[cp * 24 + sp];
  const b = EPS[ep * 24 + sp];
  return a > b ? a : b;
}

// ---------------------------------------------------------------------------
// Phase-1 search: iterative-deepening depth-first search over (twist, flip,
// slice) to (0, 0, 0), collecting up to maxSolutions distinct solutions of the
// smallest depths found. Move pruning: never two moves on the same face in a
// row, and never a face, its opposite, then the first face again (that pattern
// always has a shorter equivalent, since opposite faces commute).
// Node budget is a hard count: the search stops when it is spent.
// ---------------------------------------------------------------------------
function phase1Search(t0, f0, s0, maxDepth, maxSolutions, nodeBudget) {
  const sols = [];
  const seq = new Array(maxDepth);
  let nodes = 0;
  let aborted = false;
  const h0 = prune1(t0, f0, s0);

  function dfs(d, t, f, s, prevFace, limit) {
    if (sols.length >= maxSolutions || aborted) return;
    if (++nodes > nodeBudget) { aborted = true; return; }
    if (t === 0 && f === 0 && s === 0) {
      if (d === limit) sols.push(seq.slice(0, d));
      return;
    }
    if (d >= limit) return;
    if (d + prune1(t, f, s) > limit) return;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === prevFace) continue;
      // Opposite faces commute, so a pair on opposite faces is only tried in
      // increasing face order (U before D, R before L, F before B); the reverse
      // order reaches the same state. This also rules out the face/opposite/
      // face pattern, which always has a shorter equivalent. Every minimal
      // solution has a representative obeying both rules.
      if (prevFace >= 0 && face === OPP[prevFace] && prevFace > face) continue;
      seq[d] = m;
      dfs(d + 1, TM[t * 18 + m], FM[f * 18 + m], SM[s * 18 + m], face, limit);
      if (sols.length >= maxSolutions || aborted) return;
    }
  }

  for (let limit = h0; limit <= maxDepth && sols.length < maxSolutions && !aborted; limit++) {
    dfs(0, t0, f0, s0, -1, limit);
  }
  return sols;
}

// ---------------------------------------------------------------------------
// Phase-2 search: iterative-deepening search over (cornerPerm, edgePerm8,
// slicePerm) with the ten G1 moves, returning the first (hence shortest)
// solution within maxDepth, or null. prevFace/prevPrevFace carry the tail of
// the phase-1 solution so the join has no redundant face pattern either.
// ---------------------------------------------------------------------------
function phase2Search(cp0, ep0, sp0, maxDepth, nodeBudget, prevFace) {
  const seq = new Array(Math.max(maxDepth, 0));
  let nodes = 0;
  let aborted = false;
  let found = null;
  const h0 = prune2(cp0, ep0, sp0);

  function dfs(d, cp, ep, sp, pf, limit) {
    if (found || aborted) return;
    if (++nodes > nodeBudget) { aborted = true; return; }
    if (cp === 0 && ep === 0 && sp === 0) {
      if (d === limit) found = seq.slice(0, d);
      return;
    }
    if (d >= limit) return;
    if (d + prune2(cp, ep, sp) > limit) return;
    for (let k = 0; k < 10; k++) {
      const m = P2MOVES[k];
      const face = (m / 3) | 0;
      if (face === pf) continue;
      if (pf >= 0 && face === OPP[pf] && pf > face) continue;
      seq[d] = m;
      dfs(d + 1, CPM[cp * 18 + m], EPM[ep * 18 + m], SPM[sp * 18 + m], face, limit);
      if (found || aborted) return;
    }
  }

  for (let limit = h0; limit <= maxDepth && !found && !aborted; limit++) {
    dfs(0, cp0, ep0, sp0, prevFace, limit);
  }
  return found;
}

// ---------------------------------------------------------------------------
// Apply a move list to a cubie state (plain arrays, for the phase-1 -> phase-2
// handover only; the searches themselves work on coordinates).
// ---------------------------------------------------------------------------
function applyMovesToState(st, moves) {
  let cp = st.cp.slice(), co = st.co.slice(), ep = st.ep.slice(), eo = st.eo.slice();
  for (const m of moves) {
    const face = (m / 3) | 0;
    const n = (m % 3) + 1;
    for (let k = 0; k < n; k++) {
      cp = rotCp(cp, face);
      co = rotCo(co, face);
      ep = rotEp(ep, face);
      eo = rotEo(eo, face);
    }
  }
  return { cp, co, ep, eo };
}

// ---------------------------------------------------------------------------
// Solve one cube. Phase-2 distance after a minimal phase-1 solution is
// typically 12, so a short total needs a lucky phase-1 state; the way to find
// one is to collect many phase-1 states and test each against a rising total
// target, using the phase-2 lower bound as a cheap pre-filter so most states
// are rejected without a search. The first total that yields a solution is
// (up to the node budgets) the minimal total.
// ---------------------------------------------------------------------------
function solveCube(facelets) {
  const cube = parseFacelets(facelets);
  const t0 = twistOf(cube.co), f0 = flipOf(cube.eo), s0 = sliceOf(cube.ep);

  // Collect many phase-1 states, keeping only distinct G1 states.
  const sols1 = phase1Search(t0, f0, s0, 13, 10000, 60000000);
  const states = [];
  const seen = new Set();
  for (const s1 of sols1) {
    const after = applyMovesToState(cube, s1);
    const cp = permIndex(after.cp);
    const ep = permIndex(after.ep.slice(0, 8));
    const sp = permIndex([after.ep[8] - 8, after.ep[9] - 8, after.ep[10] - 8, after.ep[11] - 8]);
    const key = cp * 967680 + ep * 24 + sp;
    if (seen.has(key)) continue;
    seen.add(key);
    states.push({ s1, cp, ep, sp, lb: prune2(cp, ep, sp) });
  }
  // Most promising first: smallest lower bound on the total.
  states.sort((a, b) => (a.s1.length + a.lb) - (b.s1.length + b.lb) || a.s1.length - b.s1.length);

  for (let T = 18; T <= 22; T++) {
    for (const st of states) {
      const rem = T - st.s1.length;
      if (rem < 0 || st.lb > rem) continue;
      const lastFace = st.s1.length > 0 ? (st.s1[st.s1.length - 1] / 3) | 0 : -1;
      const s2 = phase2Search(st.cp, st.ep, st.sp, rem, 150000, lastFace);
      if (s2 !== null) return st.s1.concat(s2);
    }
  }

  // Fallback, rarely reached: deeper phase 1, more states, higher totals.
  const sols1c = phase1Search(t0, f0, s0, 13, 600, 5000000);
  for (const s1 of sols1c) {
    const after = applyMovesToState(cube, s1);
    const cp = permIndex(after.cp);
    const ep = permIndex(after.ep.slice(0, 8));
    const sp = permIndex([after.ep[8] - 8, after.ep[9] - 8, after.ep[10] - 8, after.ep[11] - 8]);
    const key = cp * 967680 + ep * 24 + sp;
    if (seen.has(key)) continue;
    seen.add(key);
    states.push({ s1, cp, ep, sp, lb: prune2(cp, ep, sp) });
  }
  states.sort((a, b) => (a.s1.length + a.lb) - (b.s1.length + b.lb) || a.s1.length - b.s1.length);
  for (let T = 23; T <= 24; T++) {
    for (const st of states) {
      const rem = T - st.s1.length;
      if (rem < 0 || st.lb > rem) continue;
      const lastFace = st.s1.length > 0 ? (st.s1[st.s1.length - 1] / 3) | 0 : -1;
      const s2 = phase2Search(st.cp, st.ep, st.sp, rem, 200000, lastFace);
      if (s2 !== null) return st.s1.concat(s2);
    }
  }
  return [];
}

// ---------------------------------------------------------------------------
// Entry point: solve every instance in the input directory, write solutions.
// ---------------------------------------------------------------------------
const IN = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildMoveTables();
buildPruningTables();

for (const id of readdirSync(IN).sort()) {
  const facelets = readFileSync(join(IN, id, 'cube.txt'), 'utf8').trim();
  const sol = solveCube(facelets);
  mkdirSync(join(OUT, id), { recursive: true });
  writeFileSync(join(OUT, id, 'solution.txt'), sol.map(moveName).join(' ') + '\n');
}
