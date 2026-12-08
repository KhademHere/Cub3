import * as THREE from 'three';

import type {FaceAxis, FaceLayer, PuzzleType} from './types';

export type CubeFace = 'U' | 'D' | 'L' | 'R' | 'F' | 'B';
export type MoveLayerDepth = 'outer' | 'wide' | 'inner';

export type OuterMoveNotation =
  | 'U'
  | "U'"
  | 'U2'
  | 'D'
  | "D'"
  | 'D2'
  | 'L'
  | "L'"
  | 'L2'
  | 'R'
  | "R'"
  | 'R2'
  | 'F'
  | "F'"
  | 'F2'
  | 'B'
  | "B'"
  | 'B2';

export type WideMoveNotation =
  | 'Uw'
  | "Uw'"
  | 'Uw2'
  | 'Dw'
  | "Dw'"
  | 'Dw2'
  | 'Lw'
  | "Lw'"
  | 'Lw2'
  | 'Rw'
  | "Rw'"
  | 'Rw2'
  | 'Fw'
  | "Fw'"
  | 'Fw2'
  | 'Bw'
  | "Bw'"
  | 'Bw2';

export type InnerMoveNotation =
  | 'u'
  | "u'"
  | 'u2'
  | 'd'
  | "d'"
  | 'd2'
  | 'l'
  | "l'"
  | 'l2'
  | 'r'
  | "r'"
  | 'r2'
  | 'f'
  | "f'"
  | 'f2'
  | 'b'
  | "b'"
  | 'b2';

export type CubeMoveNotation =
  | OuterMoveNotation
  | WideMoveNotation
  | InnerMoveNotation;

export interface CubeMoveSpec {
  notation: CubeMoveNotation;
  face: CubeFace;
  axis: FaceAxis;
  /** Standard outer sign (+1 for U/R/F, -1 for D/L/B). */
  layer: FaceLayer;
  /** Layer depth: outer single-layer, wide double-layer (4x4), or inner single-slice (4x4). */
  depth: MoveLayerDepth;
  /** Signed quarter-turns (+1 = +90deg, -1 = -90deg, 2 = 180deg) around the positive world axis. */
  quarterTurns: 1 | -1 | 2;
  /** Exact target rotation in radians around the cube's local axis. */
  angleRad: number;
  /** True for prime (counter-clockwise) quarter-turn moves. */
  prime: boolean;
  /** True for 180-degree half-turn moves (e.g. U2, Rw2, f2). */
  isHalfTurn: boolean;
}

const FACE_META: Record<
  CubeFace,
  {axis: FaceAxis; layer: FaceLayer; cwQuarterTurn: 1 | -1; opposite: CubeFace}
> = {
  U: {axis: 'y', layer: 1, cwQuarterTurn: -1, opposite: 'D'},
  D: {axis: 'y', layer: -1, cwQuarterTurn: 1, opposite: 'U'},
  R: {axis: 'x', layer: 1, cwQuarterTurn: -1, opposite: 'L'},
  L: {axis: 'x', layer: -1, cwQuarterTurn: 1, opposite: 'R'},
  F: {axis: 'z', layer: 1, cwQuarterTurn: -1, opposite: 'B'},
  B: {axis: 'z', layer: -1, cwQuarterTurn: 1, opposite: 'F'},
};

const AXIS_FACES: Record<FaceAxis, {neg: CubeFace; pos: CubeFace}> = {
  x: {neg: 'L', pos: 'R'},
  y: {neg: 'D', pos: 'U'},
  z: {neg: 'B', pos: 'F'},
};

export const ALL_FACES: readonly CubeFace[] = ['U', 'D', 'L', 'R', 'F', 'B'];
export const DOMINO_MOVES: readonly CubeMoveNotation[] = [
  'U',
  "U'",
  'U2',
  'D',
  "D'",
  'D2',
  'L2',
  'R2',
  'F2',
  'B2',
];

export const MOVE_SPECS: Record<CubeMoveNotation, CubeMoveSpec> = (() => {
  const specs = {} as Record<CubeMoveNotation, CubeMoveSpec>;
  const depths: readonly MoveLayerDepth[] = ['outer', 'wide', 'inner'];

  for (const face of ALL_FACES) {
    const meta = FACE_META[face];
    const cw = meta.cwQuarterTurn;
    const ccw = (cw * -1) as 1 | -1;
    // Use -Math.PI for D/Dw/d half-turns so the inverted right wrist lands cleanly
    // at -Math.PI without an extra 360-degree unwind during d_to_side.
    const halfAngle = face === 'D' ? -Math.PI : cw * Math.PI;

    for (const depth of depths) {
      const prefix =
        depth === 'outer'
          ? face
          : depth === 'wide'
            ? `${face}w`
            : face.toLowerCase();

      const cwNotation = prefix as CubeMoveNotation;
      const ccwNotation = `${prefix}'` as CubeMoveNotation;
      const halfNotation = `${prefix}2` as CubeMoveNotation;

      specs[cwNotation] = {
        notation: cwNotation,
        face,
        axis: meta.axis,
        layer: meta.layer,
        depth,
        quarterTurns: cw,
        angleRad: cw * (Math.PI / 2),
        prime: false,
        isHalfTurn: false,
      };
      specs[ccwNotation] = {
        notation: ccwNotation,
        face,
        axis: meta.axis,
        layer: meta.layer,
        depth,
        quarterTurns: ccw,
        angleRad: ccw * (Math.PI / 2),
        prime: true,
        isHalfTurn: false,
      };
      specs[halfNotation] = {
        notation: halfNotation,
        face,
        axis: meta.axis,
        layer: meta.layer,
        depth,
        quarterTurns: 2,
        angleRad: halfAngle,
        prime: false,
        isHalfTurn: true,
      };
    }
  }
  return specs;
})();

export function getMoveSpec(notation: CubeMoveNotation): CubeMoveSpec {
  return MOVE_SPECS[notation];
}

/**
 * Resolves the exact discrete layer coordinate set targeted by `spec` for the active puzzle.
 * - Classic / Mirror 3x3x3: `[-1]` or `[1]`
 * - Domino 3x3x2: `[-0.5]` / `[0.5]` on Y, `[-1]` / `[1]` on X/Z
 * - Revenge 4x4x4: outer `[±1.5]`, wide `[±1.5, ±0.5]`, inner `[±0.5]`
 */
export function getTargetLayersForMove(
  spec: CubeMoveSpec,
  puzzleType: PuzzleType,
): readonly FaceLayer[] {
  const sign = spec.layer > 0 ? 1 : -1;
  if (puzzleType === 'revenge') {
    if (spec.depth === 'outer') {
      return [(sign * 1.5) as FaceLayer];
    }
    if (spec.depth === 'wide') {
      return [(sign * 1.5) as FaceLayer, (sign * 0.5) as FaceLayer];
    }
    return [(sign * 0.5) as FaceLayer];
  }
  if (puzzleType === 'domino' && spec.axis === 'y') {
    return [(sign * 0.5) as FaceLayer];
  }
  return [spec.layer];
}

/**
 * Decomposes a 4x4x4 inner single-slice move (`u/d/l/r/f/b` + `'`, `2`) into its
 * exact physical mechanical equivalent: a wide double-layer turn followed by a
 * counter-rotating outer single-layer return (`wide(θ)` then `outer(-θ)`).
 */
export function getInnerDecomposition(spec: CubeMoveSpec): {
  wide: CubeMoveNotation;
  counterOuter: CubeMoveNotation;
} | null {
  if (spec.depth !== 'inner') return null;
  const suffix = spec.isHalfTurn ? '2' : spec.prime ? "'" : '';
  const wide = `${spec.face}w${suffix}` as CubeMoveNotation;
  const outerSame = `${spec.face}${suffix}` as CubeMoveNotation;
  const counterOuter = getInverseMove(outerSame);
  return {wide, counterOuter};
}

export function isValidCubeMove(token: string): token is CubeMoveNotation {
  return Object.prototype.hasOwnProperty.call(MOVE_SPECS, token);
}

/** Parses a whitespace-delimited Singmaster / WCA move string into validated CubeMoveNotation tokens. */
export function parseSingmasterMoves(alg: string): CubeMoveNotation[] {
  const trimmed = alg.trim();
  if (!trimmed) return [];
  const tokens = trimmed.split(/\s+/);
  const moves: CubeMoveNotation[] = [];
  for (const token of tokens) {
    if (!isValidCubeMove(token)) {
      throw new Error(`Unsupported cube move token: "${token}"`);
    }
    moves.push(token);
  }
  return moves;
}

export function getInverseMove(notation: CubeMoveNotation): CubeMoveNotation {
  if (notation.endsWith('2')) {
    return notation;
  }
  return notation.endsWith("'")
    ? (notation.slice(0, -1) as CubeMoveNotation)
    : (`${notation}'` as CubeMoveNotation);
}

/**
 * Stateful on-the-fly scramble move generator supporting indefinite continuous scrambling.
 * - Supports Classic 3x3, Mirror Cube, 3x3x2 Domino Cuboid, and 4x4x4 Rubik's Revenge
 *   (mixing outer `U/D/L/R/F/B`, wide `Uw/Dw/Lw/Rw/Fw/Bw`, and inner `u/d/l/r/f/b` turns).
 * - Never repeats the exact same face twice in a row (and on 4x4x4 avoids consecutive
 *   same-axis layer overlaps or immediate inverse cancellations).
 * - Continuously balances face frequency so turns remain evenly distributed across all 6 faces.
 */
export class ContinuousScrambleGenerator {
  private readonly rng: () => number;
  private readonly faceCounts: Record<CubeFace, number> = {
    U: 0,
    D: 0,
    L: 0,
    R: 0,
    F: 0,
    B: 0,
  };
  private prevFace: CubeFace | null = null;
  private prevPrevFace: CubeFace | null = null;
  private prevDepth: MoveLayerDepth | null = null;

  constructor(rng: () => number = Math.random) {
    this.rng = rng;
  }

  /** Generates the next balanced, non-redundant random face turn on the fly. */
  next(puzzleType: PuzzleType = 'classic'): CubeMoveNotation {
    const allowedFaces = ALL_FACES.filter((face) => {
      if (face === this.prevFace) return false;
      if (puzzleType === 'revenge') {
        // Strictly prevent consecutive same-axis turns on 4x4x4 so outer/wide/inner
        // slices never redundantly overlap or cancel adjacent turns.
        if (
          this.prevFace !== null &&
          FACE_META[face].axis === FACE_META[this.prevFace].axis
        ) {
          return false;
        }
        return true;
      }
      if (
        this.prevFace !== null &&
        this.prevPrevFace !== null &&
        FACE_META[this.prevFace].opposite === this.prevPrevFace &&
        face === this.prevPrevFace
      ) {
        return false;
      }
      return true;
    });

    const minCount = Math.min(...allowedFaces.map((f) => this.faceCounts[f]));
    const balanced = allowedFaces.filter((f) => this.faceCounts[f] <= minCount + 1);
    const pool = balanced.length > 0 ? balanced : allowedFaces;

    const chosenFace = pool[Math.floor(this.rng() * pool.length)];
    let notation: CubeMoveNotation;
    let chosenDepth: MoveLayerDepth = 'outer';

    if (puzzleType === 'revenge') {
      const depthRoll = this.rng();
      if (depthRoll < 0.42) {
        chosenDepth = 'outer';
      } else if (depthRoll < 0.76) {
        chosenDepth = 'wide';
      } else {
        chosenDepth = 'inner';
      }
      // Avoid 3+ identical depth streaks when mixing layers
      if (chosenDepth === this.prevDepth && this.rng() < 0.35) {
        chosenDepth =
          chosenDepth === 'outer'
            ? 'wide'
            : chosenDepth === 'wide'
              ? 'inner'
              : 'outer';
      }

      const prefix =
        chosenDepth === 'outer'
          ? chosenFace
          : chosenDepth === 'wide'
            ? `${chosenFace}w`
            : chosenFace.toLowerCase();

      const angleRoll = this.rng();
      if (angleRoll < 0.38) {
        notation = prefix as CubeMoveNotation;
      } else if (angleRoll < 0.76) {
        notation = `${prefix}'` as CubeMoveNotation;
      } else {
        notation = `${prefix}2` as CubeMoveNotation;
      }
    } else if (
      puzzleType === 'domino' &&
      chosenFace !== 'U' &&
      chosenFace !== 'D'
    ) {
      notation = `${chosenFace}2` as CubeMoveNotation;
    } else {
      const prime = this.rng() < 0.5;
      notation = (prime ? `${chosenFace}'` : chosenFace) as CubeMoveNotation;
    }

    this.faceCounts[chosenFace] += 1;
    this.prevPrevFace = this.prevFace;
    this.prevFace = chosenFace;
    this.prevDepth = chosenDepth;
    return notation;
  }

  /** Seeds history context when resuming after a custom move without resetting counts. */
  recordExternalFace(face: CubeFace): void {
    this.faceCounts[face] += 1;
    this.prevPrevFace = this.prevFace;
    this.prevFace = face;
  }

  getFaceCounts(): Readonly<Record<CubeFace, number>> {
    return {...this.faceCounts};
  }
}

/**
 * Generates a finite balanced random scramble sequence (useful for tests & scripted demos).
 * Defaults to 32–40 moves for 4x4x4 Revenge and 14–16 moves for 3x3 / Domino puzzles.
 */
export function generateScrambleSequence(
  rng: () => number = Math.random,
  lengthOverride?: number,
  puzzleType: PuzzleType = 'classic',
): CubeMoveNotation[] {
  const length =
    lengthOverride !== undefined
      ? Math.max(6, Math.floor(lengthOverride))
      : puzzleType === 'revenge'
        ? 32 + Math.floor(rng() * 9)
        : 14 + Math.floor(rng() * 3);

  const generator = new ContinuousScrambleGenerator(rng);
  const sequence: CubeMoveNotation[] = [];
  for (let i = 0; i < length; i++) {
    sequence.push(generator.next(puzzleType));
  }
  return sequence;
}

function formatAxisDeltaMove(
  face: CubeFace,
  depth: MoveLayerDepth,
  mod4AroundPosAxis: number,
): CubeMoveNotation | null {
  const mod = ((mod4AroundPosAxis % 4) + 4) % 4;
  if (mod === 0) return null;
  const cw = FACE_META[face].cwQuarterTurn;
  const prefix =
    depth === 'outer'
      ? face
      : depth === 'wide'
        ? `${face}w`
        : face.toLowerCase();
  if (mod === 2) {
    return `${prefix}2` as CubeMoveNotation;
  }
  const isCw = (mod === 1 && cw === 1) || (mod === 3 && cw === -1);
  return (isCw ? prefix : `${prefix}'`) as CubeMoveNotation;
}

/**
 * Exact 4-slice group-theory move optimizer for 4x4x4 Rubik's Revenge:
 * decomposes every contiguous same-axis run across the 4 independent slices
 * `[-1.5, -0.5, +0.5, +1.5]`, cancels inverse pairs, merges repeated 90° turns into
 * 180° double turns, commutes disjoint slices, and collapses matching outer+inner pairs
 * into single wide turns (`R r -> Rw`, `Rw R' -> r`) until fixed-point convergence.
 */
function optimizeRevengeMoveSequence(
  moves: readonly CubeMoveNotation[],
): CubeMoveNotation[] {
  let current: CubeMoveNotation[] = [...moves];

  let changed = true;
  while (changed) {
    changed = false;
    const next: CubeMoveNotation[] = [];
    let i = 0;

    while (i < current.length) {
      const axis = getMoveSpec(current[i]).axis;
      let j = i;

      // Signed quarter-turns around +axis for slices: [-1.5, -0.5, +0.5, +1.5]
      const slices = [0, 0, 0, 0];
      while (j < current.length && getMoveSpec(current[j]).axis === axis) {
        const spec = getMoveSpec(current[j]);
        const targetLayers = getTargetLayersForMove(spec, 'revenge');
        for (const layer of targetLayers) {
          const idx =
            layer === -1.5 ? 0 : layer === -0.5 ? 1 : layer === 0.5 ? 2 : 3;
          slices[idx] += spec.quarterTurns;
        }
        j += 1;
      }

      const sNegOuter = ((slices[0] % 4) + 4) % 4;
      const sNegInner = ((slices[1] % 4) + 4) % 4;
      const sPosInner = ((slices[2] % 4) + 4) % 4;
      const sPosOuter = ((slices[3] % 4) + 4) % 4;

      const {neg: negFace, pos: posFace} = AXIS_FACES[axis];
      const reduced: CubeMoveNotation[] = [];

      // Negative half (-1.5, -0.5)
      if (sNegOuter === sNegInner && sNegOuter !== 0) {
        const m = formatAxisDeltaMove(negFace, 'wide', sNegOuter);
        if (m) reduced.push(m);
      } else {
        const outerM = formatAxisDeltaMove(negFace, 'outer', sNegOuter);
        if (outerM) reduced.push(outerM);
        const innerM = formatAxisDeltaMove(negFace, 'inner', sNegInner);
        if (innerM) reduced.push(innerM);
      }

      // Positive half (+0.5, +1.5)
      if (sPosOuter === sPosInner && sPosOuter !== 0) {
        const m = formatAxisDeltaMove(posFace, 'wide', sPosOuter);
        if (m) reduced.push(m);
      } else {
        const outerM = formatAxisDeltaMove(posFace, 'outer', sPosOuter);
        if (outerM) reduced.push(outerM);
        const innerM = formatAxisDeltaMove(posFace, 'inner', sPosInner);
        if (innerM) reduced.push(innerM);
      }

      const runLen = j - i;
      if (
        reduced.length !== runLen ||
        reduced.some((m, idx) => m !== current[i + idx])
      ) {
        changed = true;
      }

      next.push(...reduced);
      i = j;
    }

    current = next;
  }

  return current;
}

/**
 * Optimizes a cube move sequence to eliminate all redundant turns:
 * - Cancels adjacent inverse pairs (e.g., `L L'` -> removed, `R L R'` -> `L`)
 * - Cancels adjacent identical 180° turns (e.g., `R2 R2` -> removed, `R2 L2 R2` -> `L2`)
 * - Collapses triple identical turns into a single inverse (`U U U` -> `U'`)
 * - Cancels 4 identical turns (`F F F F` -> removed)
 * - For 4x4x4 Revenge, also commutes disjoint layers on the same axis, merges repeated
 *   90° turns into 180° moves, and combines outer+inner slices into wide moves.
 * - Repeats passes until full fixed-point convergence so cascading cancellations
 *   (e.g., `R U U' R'` or `R2 U U' R2`) also reduce cleanly to empty.
 */
export function optimizeMoveSequence(
  moves: readonly CubeMoveNotation[],
  puzzleType: PuzzleType = 'classic',
): CubeMoveNotation[] {
  if (
    puzzleType === 'revenge' ||
    moves.some((m) => getMoveSpec(m).depth !== 'outer')
  ) {
    return optimizeRevengeMoveSequence(moves);
  }

  let current: CubeMoveNotation[] = [...moves];

  let changed = true;
  while (changed) {
    changed = false;
    const next: CubeMoveNotation[] = [];
    let i = 0;

    while (i < current.length) {
      const startSpec = getMoveSpec(current[i]);
      const axis = startSpec.axis;
      // Collect maximal contiguous run of moves sharing the same rotation axis
      let j = i;
      const runFaces = new Map<CubeFace, number>();
      const faceHadHalfTurn = new Map<CubeFace, boolean>();
      const faceOrder: CubeFace[] = [];

      while (j < current.length && getMoveSpec(current[j]).axis === axis) {
        const spec = getMoveSpec(current[j]);
        if (!runFaces.has(spec.face)) {
          faceOrder.push(spec.face);
          runFaces.set(spec.face, 0);
        }
        if (spec.isHalfTurn) {
          faceHadHalfTurn.set(spec.face, true);
        }
        // Track clockwise quarter-turns (+1 CW, -1 prime, +2 half-turn)
        const delta = spec.isHalfTurn ? 2 : spec.prime ? -1 : 1;
        runFaces.set(spec.face, (runFaces.get(spec.face) ?? 0) + delta);
        j += 1;
      }

      const reduced: CubeMoveNotation[] = [];
      for (const face of faceOrder) {
        const raw = runFaces.get(face) ?? 0;
        const mod = ((raw % 4) + 4) % 4;
        if (mod === 1) {
          reduced.push(face as CubeMoveNotation);
        } else if (mod === 2) {
          const emitHalfTurn =
            (face !== 'U' && face !== 'D' && puzzleType === 'domino') ||
            faceHadHalfTurn.get(face) === true;
          if (emitHalfTurn) {
            reduced.push(`${face}2` as CubeMoveNotation);
          } else {
            reduced.push(face as CubeMoveNotation, face as CubeMoveNotation);
          }
        } else if (mod === 3) {
          reduced.push(`${face}'` as CubeMoveNotation);
        }
      }

      const runLen = j - i;
      if (
        reduced.length !== runLen ||
        reduced.some((m, idx) => m !== current[i + idx])
      ) {
        changed = true;
      }

      next.push(...reduced);
      i = j;
    }

    current = next;
  }

  return current;
}

/**
 * Generates an exact, optimized Auto-Solve queue from accumulated `moveHistory`:
 * 1. Reverses the recorded history and inverts every move (`R` <-> `R'`, `Rw` <-> `Rw'`, `u` <-> `u'`, `R2` <-> `R2`).
 * 2. Runs the fixed-point Move Optimization Pass for an intelligent, minimal solve.
 */
export function computeOptimizedSolution(
  moveHistory: readonly CubeMoveNotation[],
  puzzleType: PuzzleType = 'classic',
): CubeMoveNotation[] {
  if (moveHistory.length === 0) return [];
  const reversedInverses: CubeMoveNotation[] = [];
  for (let i = moveHistory.length - 1; i >= 0; i--) {
    reversedInverses.push(getInverseMove(moveHistory[i]));
  }
  return optimizeMoveSequence(reversedInverses, puzzleType);
}

const _rotMat = new THREE.Matrix4();
const _snappedMat = new THREE.Matrix4();
const _colX = new THREE.Vector3();
const _colY = new THREE.Vector3();
const _colZ = new THREE.Vector3();

function snapAxisColumn(v: THREE.Vector3): void {
  const ax = Math.abs(v.x);
  const ay = Math.abs(v.y);
  const az = Math.abs(v.z);
  if (ax >= ay && ax >= az) {
    v.set(v.x >= 0 ? 1 : -1, 0, 0);
  } else if (ay >= ax && ay >= az) {
    v.set(0, v.y >= 0 ? 1 : -1, 0);
  } else {
    v.set(0, 0, v.z >= 0 ? 1 : -1);
  }
}

/**
 * Zero-drift orthogonal snapping: snaps any quaternion to the nearest exact
 * 90-degree cube orientation matrix (entries strictly in {-1, 0, 1}, det = +1).
 */
export function snapQuaternionToExact90(q: THREE.Quaternion): THREE.Quaternion {
  _rotMat.makeRotationFromQuaternion(q);
  _rotMat.extractBasis(_colX, _colY, _colZ);

  snapAxisColumn(_colX);
  snapAxisColumn(_colY);
  // Guarantee right-handed orthogonality (det = +1)
  _colZ.crossVectors(_colX, _colY);
  if (_colZ.lengthSq() < 0.5) {
    // Fallback if floating point somehow snapped X and Y onto same axis
    _rotMat.extractBasis(_colX, _colY, _colZ);
    snapAxisColumn(_colX);
    snapAxisColumn(_colZ);
    _colY.crossVectors(_colZ, _colX);
  }
  snapAxisColumn(_colZ);

  _snappedMat.makeBasis(_colX, _colY, _colZ);
  q.setFromRotationMatrix(_snappedMat).normalize();
  return q;
}
