// Ember-style two-phase Rubik's Cube solver, written for the make.fun bounty
// "Build the best Rubik's Cube solver, 29 November 2026" (rubiks-cube-solver-01-run-20261129).
//
// The solver is Herbert Kociemba's two-phase algorithm, implemented here from the
// published description (kociemba.org): a cube is carried in cubie form, phase 1
// searches (IDA*, with pruning tables) to the subgroup H = <U, D, R2, L2, F2, B2>
// where every corner and edge is oriented and the four UD-slice edges sit in the
// middle slice, and phase 2 finishes inside H with its ten moves. The search
// keeps going after its first solution for shorter ones, as Kociemba's own Cube
// Explorer does, until a fixed node budget is spent.
//
// What beats the house baseline (a first-solution two-phase run, capped at 22
// moves) is breadth, not a new algorithm: each cube is solved from six views -
// the cube itself, its inverse, and both of those conjugated by the two 120-degree
// rotations about the URF-DBL body diagonal - and the shortest of the six wins.
// The budget is counted in search nodes, never in wall-clock time, so two runs
// of this program write the same bytes. No clock, no randomness, no network, no
// files outside /bot, /input, /output: the whole program is this one file.
//
// Layout: Node 22 runs `node /bot/main.ts`. It reads /input/<id>/cube.txt (or
// MAKEFUN_INPUT_DIR) and writes /output/<id>/solution.txt (or MAKEFUN_OUTPUT_DIR)
// for every instance id it finds, creating the output directories itself.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------- cube model
//
// Faces in Kociemba's order: U, R, F, D, L, B. A move is face * 3 + power,
// power 0 a clockwise quarter turn as seen looking at the face, 1 a half turn,
// 2 a counter-clockwise quarter turn. Each move counts one in the half-turn metric.

const FACES = 'URFDLB';

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB (0..7) and edges UR, UF, UL,
// UB, DR, DF, DL, DB, FR, FL, BL, BR (0..11). A cube state is the permutation
// of each set plus an orientation per piece (corners mod 3, edges mod 2).
// The six face turns below are the standard Kociemba tables: for a turn, cp and
// ep say which piece moves to each position, co and eo how its orientation changes.

const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// The 54 facelets of Kociemba's facelet string, face by face in the order above,
// nine per face, read row by row as the face is seen from outside. These tables
// say which three facelets belong to each corner and which two to each edge.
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

class Cube {
  constructor(o) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() { return new Cube(this); }
  // This cube composed with `m`: the piece that `m` puts at each position is
  // then moved by this cube. Corners and edges compose independently.
  cornerMultiply(m) {
    const cp = new Array(8);
    const co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp;
    this.co = co;
    return this;
  }
  edgeMultiply(m) {
    const ep = new Array(12);
    const eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep;
    this.eo = eo;
    return this;
  }
  // Compose this cube with `m` (a face turn or any cube state).
  multiply(m) { return this.cornerMultiply(m).edgeMultiply(m); }
  // Apply move number `m`: a quarter turn applies its face turn once, a half
  // turn twice, a counter-quarter three times.
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.multiply(face);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  // The facelet string of this cube (centres always in their home places).
  toFacelets() {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
  // The cube a facelet string names, or null when no cube can be in that state.
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]];
      const b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// The inverse of one move: a quarter turn inverts to a counter-quarter, a half
// turn to itself. The inverse of a sequence is each move inverted, in reverse.
const invMove = (m) => { const f = (m / 3) | 0, p = m % 3; return f * 3 + (2 - p); };
const invertMoves = (moves) => moves.map(invMove).reverse();
// The inverse of a cube state: the state that undoes it.
function cubeInverse(c) {
  const inv = new Cube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}
// Compose two cube states: a followed by b, in this model's multiplication order.
const compose = (a, b) => a.clone().multiply(b);

// ---------------------------------------------------------------- orientations
//
// A whole-cube rotation is a cube state like any other: the state of a solved
// cube turned in space. The two rotations used here turn the cube by 120 and 240
// degrees about the URF-DBL body diagonal, cycling the faces U -> R -> F -> U and
// D -> L -> B -> D (and the reverse cycle). Their states below were derived from
// the 3D geometry of the facelets, not guessed: each facelet's (position, normal)
// is rotated by the matrix (x, y, z) -> (y, z, x), and the resulting facelet
// string is parsed back into cubies. The two states are each other's inverse.
//
// Conjugating a cube C by a rotation S - that is, S^-1 . C . S - is the same cube
// seen from a rotated frame, and a solution of the conjugated cube maps back to
// a solution of C by relabelling each move's face through the inverse face cycle
// (a turn of the face now at F is a turn of the face that used to be at U, and so
// on). The face maps below are those inverse cycles, as face indices.

const ROT_FWD = new Cube({
  cp: [0, 4, 5, 1, 3, 7, 6, 2], co: [1, 2, 1, 2, 2, 1, 2, 1],
  ep: [1, 8, 5, 9, 3, 11, 7, 10, 0, 4, 6, 2], eo: [1, 0, 1, 0, 1, 0, 1, 0, 1, 1, 1, 1],
});
const ROT_INV = new Cube({
  cp: [0, 3, 7, 4, 1, 2, 6, 5], co: [2, 1, 2, 1, 1, 2, 1, 2],
  ep: [8, 0, 11, 4, 9, 2, 10, 6, 1, 3, 7, 5], eo: [1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0],
});
// MAP_FWD[f] is the face a move of face f in the 120-degree-rotated frame
// answers to in the original frame; MAP_INV the same for the 240-degree frame.
const MAP_FWD = [2, 0, 1, 5, 3, 4];
const MAP_INV = [1, 2, 0, 4, 5, 3];

// Conjugate cube C by rotation S (whose inverse is Sinv): S^-1 . C . S.
const conjugate = (cube, S, Sinv) => compose(compose(Sinv, cube), S);
// Relabel a move list through a face map, keeping each move's power.
const relabelMoves = (moves, map) => moves.map((m) => map[(m / 3) | 0] * 3 + (m % 3));

// ---------------------------------------------------------------- coordinates
//
// Kociemba's coordinates, each a single number that summarises part of a cube:
//
//   twist    corner orientations as a base-3 number over corners 0..6 (3^7)
//   flip     edge orientations as a base-2 number over edges 0..10 (2^11)
//   FRtoBR   where the four UD-slice edges (FR, FL, BL, BR) sit and in what
//            order: a combination of 4 positions out of 12 (495) times a
//            permutation of the four (24), 11880 in all
//   URFtoDLF the permutation of the six corners other than URF and DLF (20160)
//   URtoDF   the permutation of the six edges other than UR and DF (20160)
//   URtoUL   the permutation of the three edges UR, UF, UL (1320)
//   UBtoDF   the permutation of the three edges UB, DR, DF (1320)
//
// A partial permutation (some pieces among all positions) is ranked by splitting
// its index into a combination part (which positions the tracked pieces occupy,
// ranked by the binomial coefficients of the sorted positions) and a permutation
// part (their order, ranked Lehmer-style by successive rotations). The same
// ranking, run backwards, rebuilds a cube from an index. The combination part
// of FRtoBR is ranked from the far end, so the solved cube's slice combination
// is 0 and a cube in the subgroup H has FRtoBR below 24 (its permutation part).

const Cnk = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const factorial = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
// Rotate the segment a[l..r] one step left / right, in place.
const rotateLeft = (a, l, r) => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};
const rotateRight = (a, l, r) => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};

// A coordinate for the pieces `start..end` of the corners or the edges.
// get(cube) ranks the tracked pieces' positions and order; set(cube, index)
// rebuilds a cube (tracked pieces placed, the rest left as -1) from a rank.
// fromEnd ranks the combination from the far end of the position list.
function permCoord(isCorner, start, end, fromEnd = false) {
  const n = end - start;
  const fact = factorial(n + 1);
  const last = isCorner ? 7 : 11;
  const key = isCorner ? 'cp' : 'ep';
  const ours = new Array(n + 1);
  return {
    set(cube, index) {
      for (let i = 0; i <= n; i++) ours[i] = i + start;
      let b = index % fact;
      let a = (index / fact) | 0;
      const perm = cube[key];
      for (let i = 0; i <= last; i++) perm[i] = -1;
      for (let j = 1; j <= n; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) { rotateRight(ours, 0, j); k--; }
      }
      let x = n;
      if (fromEnd) {
        for (let j = 0; j <= last; j++) {
          const c = Cnk(last - j, x + 1);
          if (a - c >= 0) { perm[j] = ours[n - x]; a -= c; x--; }
        }
      } else {
        for (let j = last; j >= 0; j--) {
          const c = Cnk(j, x + 1);
          if (a - c >= 0) { perm[j] = ours[x]; a -= c; x--; }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[key];
      for (let i = 0; i <= n; i++) ours[i] = -1;
      let a = 0;
      let b = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = last; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) {
            a += Cnk(last - j, x + 1);
            ours[n - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= last; j++) {
          if (start <= perm[j] && perm[j] <= end) {
            a += Cnk(j, x + 1);
            ours[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = n; j >= 0; j--) {
        let k = 0;
        while (ours[j] !== start + j) { rotateLeft(ours, 0, j); k++; }
        b = (j + 1) * b + k;
      }
      return a * fact + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube, twist) {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = twist % 3;
        twist = (twist / 3) | 0;
        cube.co[i] = ori;
        parity += ori;
      }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
      return v;
    },
  },
  flip: {
    set(cube, flip) {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = flip % 2;
        flip = (flip / 2) | 0;
        cube.eo[i] = ori;
        parity += ori;
      }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube) {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
      return v;
    },
  },
  URFtoDLF: permCoord(true, 0, 5),
  URtoUL: permCoord(false, 0, 2),
  UBtoDF: permCoord(false, 3, 5),
  URtoDF: permCoord(false, 0, 5),
  FRtoBR: permCoord(false, 8, 11, true),
};

// The parity of the corner permutation (0 even, 1 odd). Phase 2 flips it with
// every quarter turn of a face, never with a half turn.
const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE = 495; // combinations of 4 slice-edge positions out of 12
const N_SLICE_PERM = 24; // permutations of the four slice edges
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;
const N_PARITY = 2;

// How a quarter turn (power 0) or half turn (power 1) changes corner parity:
// quarter turns of any face flip it, half turns do not; index by move number.
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

// Phase 2's ten moves: quarter and half turns of U and D, half turns of the rest.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// The moves allowed after a move of face `last` (last 6 means none yet): never
// the same face twice running, and two opposite faces only in the order U D,
// R L, F B, so no sequence cancels or commutes with its neighbour. Phase 1
// allows all 18 moves, phase 2 only its ten.
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

const T = {};

// A move table: for every value of a coordinate and every one of the 18 moves,
// the coordinate's value after that move. Built by setting a cube to each value
// and turning it: four quarter turns of a face bring it back, so the cube is
// restored after each face's three powers.
function moveTable(isCorner, coord, size) {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = isCorner ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        cube[apply](BASIC[j]);
        table[i * 18 + j * 3 + k] = COORD[coord].get(cube);
      }
      cube[apply](BASIC[j]);
    }
  }
  return table;
}

// A pruning table: breadth-first distances from the solved value (0) over a
// move set, following the transition `next`. Unreached entries stay 255.
function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}

// Builds every table once, on first use (about a second and a half).
function initTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  // Merging the two three-edge coordinates into the six-edge one: in the
  // subgroup H the three edges of each live among the eight non-slice positions,
  // so each takes only 56 combinations x 6 orders = 336 values there.
  T.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { v = -1; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  // Phase-1 pruning: how far a (twist, slice) or (flip, slice) pair is from the
  // subgroup. The slice combination after a move depends only on the combination
  // before it, so the table is entered with the permutation part set to 0.
  T.sliceTwist = pruningTable(N_SLICE * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase-2 pruning: how far a (six-piece coordinate, slice permutation,
  // parity) triple is from solved, over the ten phase-2 moves. In H the slice
  // combination is home, so the FRtoBR coordinate is just its permutation part.
  T.sliceURFtoDLFParity = pruningTable(N_SLICE_PERM * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE_PERM;
    const c = (i / 2 / N_SLICE_PERM) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE_PERM + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE_PERM * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE_PERM;
    const c = (i / 2 / N_SLICE_PERM) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE_PERM + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = true;
}

// ---------------------------------------------------------------- the search
//
// solve() returns the shortest solution of `cube` it finds within `maxLength`
// moves and `nodes` search nodes: {moves, nodes}. Phase 1 deepens iteratively
// over the number of moves to the subgroup; for each phase-1 prefix it deepens
// phase 2 over the moves left. With `first` it stops at its first solution;
// otherwise it keeps searching for shorter ones until the node budget is spent.
// A node is one recursive search call, so the count - and therefore the answer -
// never depends on how fast the machine runs.

function solve(cube, { maxLength = 22, nodes = Infinity, first = false } = {}) {
  initTables();
  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const path = new Int8Array(64);
  let best = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip, twist, slice) => Math.max(T.sliceFlip[N_SLICE * flip + slice], T.sliceTwist[N_SLICE * twist + slice]);
  const dist2 = (urtodf, urftodlf, frtobr, parity) =>
    Math.max(T.sliceURtoDFParity[(N_SLICE_PERM * urtodf + frtobr) * 2 + parity], T.sliceURFtoDLFParity[(N_SLICE_PERM * urftodlf + frtobr) * 2 + parity]);

  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, T.URtoDF[urtodf * 18 + m], T.URFtoDLF[urftodlf * 18 + m], T.FRtoBR[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = T.URFtoDLF[urftodlf * 18 + m];
      frtobr = T.FRtoBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = T.URtoUL[urtoul * 18 + m];
      ubtodf = T.UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = T.merge[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth, togo, flip, twist, slice, last) {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      // A phase-1 prefix that already ends in a phase-2 move would be found
      // again with a shorter phase 1, so it is skipped here.
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, T.flip[flip * 18 + m], T.twist[twist * 18 + m], (T.FRtoBR[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// ---------------------------------------------------------------- the driver
//
// Six views of one cube, each a (cube to solve, way to map its solution back):
// the cube itself, its inverse (a solution of the inverse, inverted, solves
// the cube), and both of those conjugated by the two diagonal rotations.
// Conjugation relabels the faces; inversion reverses and inverts the moves.

function buildViews(cube) {
  const inv = cubeInverse(cube);
  return [
    { cube, back: (moves) => moves },
    { cube: inv, back: (moves) => invertMoves(moves) },
    { cube: conjugate(cube, ROT_FWD, ROT_INV), back: (moves) => relabelMoves(moves, MAP_FWD) },
    { cube: conjugate(inv, ROT_FWD, ROT_INV), back: (moves) => invertMoves(relabelMoves(moves, MAP_FWD)) },
    { cube: conjugate(cube, ROT_INV, ROT_FWD), back: (moves) => relabelMoves(moves, MAP_INV) },
    { cube: conjugate(inv, ROT_INV, ROT_FWD), back: (moves) => invertMoves(relabelMoves(moves, MAP_INV)) },
  ];
}

// Node budgets, fixed: the screen runs every view briefly, the deepening reruns
// the two most promising views with a larger budget. The whole set costs at most
// (6 x 2M + 2 x 8M) nodes a cube, about fifteen seconds here, inside the 60 s
// wall with room for a slower machine and a harder set.
const SCREEN_NODES = 2000000;
const DEEP_NODES = 8000000;
const MAX_LENGTH = 22;

function solveCube(cube) {
  const views = buildViews(cube);
  const found = [];
  for (const v of views) {
    const r = solve(v.cube, { maxLength: MAX_LENGTH, nodes: SCREEN_NODES });
    if (r.moves) found.push({ view: v, moves: r.moves });
  }
  // Deepen the two shortest screen results (the screen order breaks ties, so
  // this choice is deterministic) and keep the shortest solution of all.
  found.sort((a, b) => a.moves.length - b.moves.length);
  for (const f of found.slice(0, 2)) {
    const r = solve(f.view.cube, { maxLength: MAX_LENGTH, nodes: DEEP_NODES });
    if (r.moves && r.moves.length < f.moves.length) f.moves = r.moves;
  }
  if (found.length > 0) {
    found.sort((a, b) => a.moves.length - b.moves.length);
    return found[0].view.back(found[0].moves);
  }
  // Nothing within 22 moves at the screen budget (not expected for a 16-18 move
  // scramble, whose optimum is at most its own length): take the first solution
  // the search finds, so the instance is still answered in the stated format.
  const fallback = solve(cube, { maxLength: MAX_LENGTH, first: true });
  if (fallback.moves) return fallback.moves;
  return [];
}

// Exports for tests only; the grader runs this file, it does not import it.
export { Cube, COORD, T, initTables, solve, buildViews, solveCube, moveName, ROT_FWD, ROT_INV, conjugate, cubeInverse, invertMoves, relabelMoves, MAP_FWD, MAP_INV };

// ---------------------------------------------------------------- entry point
//
// Runs only when this file is the program Node was started with, so the solver
// can also be imported (for tests) without answering a set.

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

export function run() {
  for (const id of readdirSync(INPUT).sort()) {
    const text = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
    const cube = Cube.fromFacelets(text);
    const moves = cube ? solveCube(cube) : [];
    mkdirSync(join(OUTPUT, id), { recursive: true });
    writeFileSync(join(OUTPUT, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) run();
