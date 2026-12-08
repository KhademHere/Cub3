import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';

import {
  ContinuousScrambleGenerator,
  DOMINO_MOVES,
  MOVE_SPECS,
  computeOptimizedSolution,
  generateScrambleSequence,
  getInverseMove,
  getMoveSpec,
  getTargetLayersForMove,
  optimizeMoveSequence,
  snapQuaternionToExact90,
  type CubeFace,
  type CubeMoveNotation,
} from './cubeMoves';
import type {LabMaterialLibrary} from './materials';
import {resolveManualDragMove} from './ManualTwistController';
import {
  MIRROR_CORE_SLICE_UNIT,
  MIRROR_LAYER_UNITS,
  RubiksCube,
} from './RubiksCube';
import {
  CubeSolverService,
  DOMINO_SOLVER_MOVES,
  PuzzleShadowState,
  simplifyDominoMoves,
  solveDominoState,
  solveShadowStateSync,
} from './solver';

const ALL_CUBE_MOVES = Object.keys(MOVE_SPECS) as CubeMoveNotation[];

/** Minimal headless material stub so RubiksCube runs cleanly in node:test without DOM canvas. */
function createHeadlessMaterials(): LabMaterialLibrary {
  const std = new THREE.MeshStandardMaterial();
  const phys = new THREE.MeshPhysicalMaterial();
  const basic = new THREE.MeshBasicMaterial();
  return {
    tableTop: std,
    tableEdge: std,
    tableFrame: std,
    padRecess: std,
    padRing: std,
    labFloor: std,
    gunmetal: std,
    brushedAluminum: phys,
    darkAnodized: std,
    machinedSteel: phys,
    rubberGrip: std,
    cableSheath: std,
    cubeCore: std,
    cubeTiles: {
      white: phys,
      yellow: phys,
      red: phys,
      orange: phys,
      blue: phys,
      green: phys,
    },
    mirrorCubeCore: std,
    mirrorCubeTiles: {
      xAxis: phys,
      yAxis: phys,
      zAxis: phys,
    },
    dominoCubeCore: std,
    dominoCubeTiles: {
      white: phys,
      yellow: phys,
      red: phys,
      orange: phys,
      blue: phys,
      green: phys,
    },
    revengeCubeCore: std,
    revengeInternalCore: phys,
    revengeCubeTiles: {
      white: phys,
      yellow: phys,
      red: phys,
      orange: phys,
      blue: phys,
      green: phys,
    },
    voidCubeBody: phys,
    voidInnerTrack: phys,
    voidStripCyan: std,
    voidStripAmber: std,
    voidCubeTiles: {
      white: phys,
      yellow: phys,
      red: phys,
      orange: phys,
      blue: phys,
      green: phys,
    },
    contactShadow: basic,
    dispose: () => {
      std.dispose();
      phys.dispose();
      basic.dispose();
    },
  };
}

function makeSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

test('all 54 WCA cube moves (18 outer + 18 wide + 18 inner) have exact inverses and consistent axes', () => {
  assert.equal(ALL_CUBE_MOVES.length, 54);
  for (const notation of ALL_CUBE_MOVES) {
    const spec = getMoveSpec(notation);
    const inv = getInverseMove(notation);
    const invSpec = MOVE_SPECS[inv];

    assert.equal(spec.face, invSpec.face);
    assert.equal(spec.axis, invSpec.axis);
    assert.equal(spec.layer, invSpec.layer);
    assert.equal(spec.depth, invSpec.depth);
    if (spec.isHalfTurn) {
      assert.equal(inv, notation);
      assert.equal(spec.quarterTurns, 2);
      assert.ok(Math.abs(Math.abs(spec.angleRad) - Math.PI) < 1e-9);
    } else {
      assert.equal(spec.quarterTurns, -invSpec.quarterTurns);
      assert.ok(Math.abs(Math.abs(spec.angleRad) - Math.PI / 2) < 1e-9);
    }
    assert.equal(getInverseMove(inv), notation);
  }
});

test('generateScrambleSequence produces balanced 14-16 move sequences across 50 seeds', () => {
  const opposite: Record<CubeFace, CubeFace> = {
    U: 'D',
    D: 'U',
    L: 'R',
    R: 'L',
    F: 'B',
    B: 'F',
  };

  for (let seed = 1; seed <= 50; seed++) {
    const seq = generateScrambleSequence(makeSeededRng(seed));
    assert.ok(
      seq.length >= 14 && seq.length <= 16,
      `Seed ${seed}: expected 14-16 moves, got ${seq.length}`,
    );

    const facesSeen = new Set<CubeFace>();
    for (let i = 0; i < seq.length; i++) {
      const face = getMoveSpec(seq[i]).face;
      facesSeen.add(face);
      if (i > 0) {
        const prevFace = getMoveSpec(seq[i - 1]).face;
        assert.notEqual(
          face,
          prevFace,
          `Seed ${seed}: consecutive same face ${face} at index ${i}`,
        );
      }
      if (i > 1) {
        const prevFace = getMoveSpec(seq[i - 1]).face;
        const prevPrevFace = getMoveSpec(seq[i - 2]).face;
        assert.ok(
          !(face === prevPrevFace && prevFace === opposite[face]),
          `Seed ${seed}: redundant ABA sequence ${seq[i - 2]} ${seq[i - 1]} ${seq[i]}`,
        );
      }
    }

    assert.equal(
      facesSeen.size,
      6,
      `Seed ${seed}: expected all 6 faces distributed in scramble`,
    );
  }
});

test('snapQuaternionToExact90 locks noisy orientations to exact orthogonal 90-degree matrices', () => {
  const m = new THREE.Matrix4();
  const baseEuler = new THREE.Euler(Math.PI / 2, -Math.PI / 2, Math.PI);
  const noisy = new THREE.Quaternion().setFromEuler(baseEuler);
  const jitter = new THREE.Quaternion().setFromEuler(
    new THREE.Euler(0.03, -0.025, 0.018),
  );
  noisy.multiply(jitter).normalize();

  snapQuaternionToExact90(noisy);
  m.makeRotationFromQuaternion(noisy);

  const e = m.elements;
  const rotEntries = [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]];
  for (const val of rotEntries) {
    assert.ok(
      Math.abs(val - Math.round(val)) < 1e-6,
      `Expected exact integer basis entry (-1, 0, 1), got ${val}`,
    );
  }
  assert.ok(Math.abs(m.determinant() - 1) < 1e-6);
});

test('RubiksCube executes 2 consecutive scrambles (32 moves) with zero drift and exact inverse solve', () => {
  const materials = createHeadlessMaterials();
  const cube = new RubiksCube(materials);
  assert.equal(cube.cubies.length, 27);

  // Snapshot initial solved coordinates & identity quaternions
  const initialCoords = cube.cubies.map((u) => ({...u.coord}));

  const scramble1 = generateScrambleSequence(makeSeededRng(101));
  const scramble2 = generateScrambleSequence(makeSeededRng(202));
  const allMoves: CubeMoveNotation[] = [...scramble1, ...scramble2];
  assert.ok(allMoves.length >= 28 && allMoves.length <= 32);

  // Run every move through the exact animated pivot pipeline (partial progress + commit)
  for (const move of allMoves) {
    cube.beginMove(move);
    cube.setActiveMoveProgress(0.25);
    cube.setActiveMoveProgress(0.75);
    cube.setActiveMoveProgress(1.0);
    cube.commitActiveMove(true);
  }

  assert.equal(cube.getMoveHistory().length, allMoves.length);
  assert.deepEqual([...cube.getMoveHistory()], allMoves);

  // Verify zero positional drift & exact 90-degree orthogonal quaternions across all 27 cubies
  const occupied = new Set<string>();
  const mat = new THREE.Matrix4();
  for (const unit of cube.cubies) {
    assert.equal(unit.group.parent, cube);

    const {x, y, z} = unit.coord;
    assert.ok(x === -1 || x === 0 || x === 1);
    assert.ok(y === -1 || y === 0 || y === 1);
    assert.ok(z === -1 || z === 0 || z === 1);
    occupied.add(`${x},${y},${z}`);

    assert.ok(Math.abs(unit.group.position.x - x * cube.cubieSpacing) < 1e-12);
    assert.ok(Math.abs(unit.group.position.y - y * cube.cubieSpacing) < 1e-12);
    assert.ok(Math.abs(unit.group.position.z - z * cube.cubieSpacing) < 1e-12);

    mat.makeRotationFromQuaternion(unit.group.quaternion);
    const e = mat.elements;
    for (const val of [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]]) {
      assert.ok(
        Math.abs(val - Math.round(val)) < 1e-6,
        `Non-orthogonal rotation entry after 30+ moves: ${val}`,
      );
    }
  }
  assert.equal(occupied.size, 27, 'All 27 cubies must occupy 27 unique grid slots');

  // Verify Part 3 Auto-Solve readiness: reversed inverse of moveHistory restores exact solved cube
  const solveSequence = [...cube.getMoveHistory()].reverse().map(getInverseMove);
  for (const invMove of solveSequence) {
    cube.beginMove(invMove);
    cube.setActiveMoveProgress(1);
    cube.commitActiveMove(false);
  }

  const identity = new THREE.Quaternion();
  for (let i = 0; i < cube.cubies.length; i++) {
    const unit = cube.cubies[i];
    const orig = initialCoords[i];
    assert.deepEqual(unit.coord, orig, `Cubie ${i} did not return to original slot`);
    assert.ok(
      unit.group.quaternion.angleTo(identity) < 1e-5,
      `Cubie ${i} quaternion did not return to exact identity`,
    );
  }

  cube.dispose();
  materials.dispose();
});

test('ContinuousScrambleGenerator produces 200+ evenly balanced non-redundant moves on the fly', () => {
  const opposite: Record<CubeFace, CubeFace> = {
    U: 'D',
    D: 'U',
    L: 'R',
    R: 'L',
    F: 'B',
    B: 'F',
  };

  const gen = new ContinuousScrambleGenerator(makeSeededRng(777));
  const moves: CubeMoveNotation[] = [];
  for (let i = 0; i < 200; i++) {
    const move = gen.next();
    moves.push(move);
    const face = getMoveSpec(move).face;
    if (i > 0) {
      assert.notEqual(face, getMoveSpec(moves[i - 1]).face);
    }
    if (i > 1) {
      const prev = getMoveSpec(moves[i - 1]).face;
      const prevPrev = getMoveSpec(moves[i - 2]).face;
      assert.ok(!(face === prevPrev && prev === opposite[face]));
    }
  }

  const counts = Object.values(gen.getFaceCounts());
  const minCount = Math.min(...counts);
  const maxCount = Math.max(...counts);
  assert.ok(
    maxCount - minCount <= 2,
    `Expected even distribution across 6 faces over 200 moves, got ${JSON.stringify(gen.getFaceCounts())}`,
  );
});

test('optimizeMoveSequence cancels inverse pairs, collapses triples, quads, commuting opposite faces, and cascades', () => {
  // Adjacent inverse cancellation
  assert.deepEqual(optimizeMoveSequence(['L', "L'"]), []);
  assert.deepEqual(optimizeMoveSequence(['R', 'U', "U'", "R'"]), []);

  // Triple identical move collapse: U U U -> U' and R' R' R' -> R
  assert.deepEqual(optimizeMoveSequence(['U', 'U', 'U']), ["U'"]);
  assert.deepEqual(optimizeMoveSequence(["R'", "R'", "R'"]), ['R']);

  // Quad identical cancellation: F F F F -> []
  assert.deepEqual(optimizeMoveSequence(['F', 'F', 'F', 'F']), []);

  // Commuting opposite faces: R L R' -> L
  assert.deepEqual(optimizeMoveSequence(['R', 'L', "R'"]), ['L']);

  // Cascading cancellation across multiple axes: F U R L R' L' U' F' -> []
  assert.deepEqual(
    optimizeMoveSequence(['F', 'U', 'R', 'L', "R'", "L'", "U'", "F'"]),
    [],
  );

  // Mixed sequence preserving non-redundant moves
  assert.deepEqual(
    optimizeMoveSequence(['R', 'U', 'U', 'U', 'F', "F'", 'D']),
    ['R', "U'", 'D'],
  );
});

test('computeOptimizedSolution solves back-to-back scrambles on RubiksCube back to 100% solved state with zero drift', () => {
  const materials = createHeadlessMaterials();
  const cube = new RubiksCube(materials);
  assert.equal(cube.isSolved(), true);

  // Perform two back-to-back scrambles + redundant junction moves to exercise optimizer
  const scramble1 = generateScrambleSequence(makeSeededRng(303));
  const scramble2 = generateScrambleSequence(makeSeededRng(404));
  const junction: CubeMoveNotation[] = ['U', 'U', 'U', 'R', "R'", 'L', 'R', "L'"];
  const combined: CubeMoveNotation[] = [...scramble1, ...junction, ...scramble2];

  for (const move of combined) {
    cube.beginMove(move);
    cube.setActiveMoveProgress(1);
    cube.commitActiveMove(true);
  }

  assert.equal(cube.isSolved(), false);
  assert.equal(cube.getMoveHistory().length, combined.length);

  const solution = computeOptimizedSolution(cube.getMoveHistory());
  // Optimizer must strictly reduce the redundant junction moves
  assert.ok(
    solution.length < combined.length,
    `Expected optimized solution (${solution.length}) to be shorter than raw history (${combined.length})`,
  );

  for (const move of solution) {
    cube.beginMove(move);
    cube.setActiveMoveProgress(0.5);
    cube.setActiveMoveProgress(1);
    cube.commitActiveMove(false);
  }

  cube.clearMoveHistory();
  assert.equal(cube.getMoveHistory().length, 0);
  assert.equal(cube.isSolved(), true, 'Cube must be 100% solved after optimized Auto-Solve');

  cube.dispose();
  materials.dispose();
});

test('Mirror Cube has exact M=0.86 core alignment, 3.00-unit solved footprint, zero cubie overlap over 50 moves, and exact Auto-Solve', () => {
  const materials = createHeadlessMaterials();
  const cube = new RubiksCube(materials, 'mirror');

  assert.equal(cube.getPuzzleType(), 'mirror');
  assert.equal(cube.cubies.length, 27);
  assert.equal(cube.isSolved(), true);

  // 1. Verify exact M = 0.86 core alignment and 3.00-unit total solved width on all 3 axes
  for (const axis of ['x', 'y', 'z'] as const) {
    assert.equal(MIRROR_LAYER_UNITS[axis]['0'], MIRROR_CORE_SLICE_UNIT);
    const totalUnits =
      MIRROR_LAYER_UNITS[axis]['-1'] +
      MIRROR_LAYER_UNITS[axis]['0'] +
      MIRROR_LAYER_UNITS[axis]['1'];
    assert.ok(
      Math.abs(totalUnits - 3.0) < 1e-9,
      `Expected ${axis}-axis total 3.00 units, got ${totalUnits}`,
    );
  }

  // Solved outer bounds must be strictly asymmetric around core (0,0,0) yet span ~0.210m+tiles per axis
  const solvedBounds = cube.getBoundsSnapshot();
  assert.equal(solvedBounds.puzzleType, 'mirror');
  assert.ok(Math.abs(solvedBounds.maxX) > Math.abs(solvedBounds.minX) + 0.05);
  assert.ok(Math.abs(solvedBounds.maxY) > Math.abs(solvedBounds.minY) + 0.04);
  assert.ok(Math.abs(solvedBounds.maxZ) > Math.abs(solvedBounds.minZ) + 0.03);
  assert.ok(Math.abs((solvedBounds.maxX - solvedBounds.minX) - 0.214) < 0.004);
  assert.ok(Math.abs((solvedBounds.maxY - solvedBounds.minY) - 0.214) < 0.004);
  assert.ok(Math.abs((solvedBounds.maxZ - solvedBounds.minZ) - 0.214) < 0.004);

  // Helper: pairwise cubie AABB intersection check (verifies zero cubie-to-cubie overlap!)
  const assertZeroCubieOverlap = (stepLabel: string) => {
    const boxes = cube.cubies.map((u) => {
      const a = u.localMin.clone().applyQuaternion(u.group.quaternion).add(u.group.position);
      const b = u.localMax.clone().applyQuaternion(u.group.quaternion).add(u.group.position);
      return {
        name: u.group.name,
        minX: Math.min(a.x, b.x),
        maxX: Math.max(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxY: Math.max(a.y, b.y),
        minZ: Math.min(a.z, b.z),
        maxZ: Math.max(a.z, b.z),
      };
    });
    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const A = boxes[i];
        const B = boxes[j];
        const ox = Math.min(A.maxX, B.maxX) - Math.max(A.minX, B.minX);
        const oy = Math.min(A.maxY, B.maxY) - Math.max(A.minY, B.minY);
        const oz = Math.min(A.maxZ, B.maxZ) - Math.max(A.minZ, B.minZ);
        assert.ok(
          ox <= 1e-4 || oy <= 1e-4 || oz <= 1e-4,
          `Cubie overlap at ${stepLabel}: ${A.name} vs ${B.name} (${(ox * 1000).toFixed(2)}, ${(oy * 1000).toFixed(2)}, ${(oz * 1000).toFixed(2)} mm)`,
        );
      }
    }
  };

  assertZeroCubieOverlap('solved');

  // 2. Run 50 continuous random moves on Mirror Cube and verify shape-shifting + zero overlap
  const gen = new ContinuousScrambleGenerator(makeSeededRng(9001));
  let maxObservedSpan = 0;
  for (let i = 0; i < 50; i++) {
    const move = gen.next();
    cube.beginMove(move);
    cube.setActiveMoveProgress(0.5);
    cube.setActiveMoveProgress(1);
    cube.commitActiveMove(true);
    assertZeroCubieOverlap(`scramble move ${i + 1} (${move})`);

    const b = cube.getBoundsSnapshot();
    maxObservedSpan = Math.max(
      maxObservedSpan,
      b.maxX - b.minX,
      b.maxY - b.minY,
      b.maxZ - b.minZ,
    );
  }

  assert.equal(cube.isSolved(), false);
  assert.ok(
    maxObservedSpan > 0.24,
    `Expected scrambled Mirror Cube to physically expand beyond solved 0.214m width, got ${maxObservedSpan.toFixed(4)}m`,
  );

  // 3. Deterministic optimized Auto-Solve restores 100% solved Mirror Cube with zero drift
  const solution = computeOptimizedSolution(cube.getMoveHistory());
  for (let i = 0; i < solution.length; i++) {
    cube.beginMove(solution[i]);
    cube.setActiveMoveProgress(1);
    cube.commitActiveMove(false);
    assertZeroCubieOverlap(`solve move ${i + 1} (${solution[i]})`);
  }
  cube.clearMoveHistory();
  assert.equal(cube.isSolved(), true, 'Mirror Cube must fold back to 100% solved state');

  // 4. Switching back to Classic 3x3 rebuilds cleanly and clears history
  cube.applyMoveInstant('R', true);
  assert.equal(cube.getMoveHistory().length, 1);
  cube.setPuzzleType('classic');
  assert.equal(cube.getPuzzleType(), 'classic');
  assert.equal(cube.getMoveHistory().length, 0);
  assert.equal(cube.isSolved(), true);

  cube.dispose();
  materials.dispose();
});

test('Domino Cuboid optimizer cancels 180-degree pairs, handles commuting half-turns, and collapses U/D triples', () => {
  // Identical 180-degree self-inverse cancellation
  assert.deepEqual(optimizeMoveSequence(['R2', 'R2'], 'domino'), []);
  assert.deepEqual(optimizeMoveSequence(['L2', 'L2'], 'domino'), []);
  assert.deepEqual(optimizeMoveSequence(['F2', 'F2'], 'domino'), []);
  assert.deepEqual(optimizeMoveSequence(['B2', 'B2'], 'domino'), []);

  // Commuting opposite 180-degree faces: R2 L2 R2 -> L2, F2 B2 F2 -> B2
  assert.deepEqual(optimizeMoveSequence(['R2', 'L2', 'R2'], 'domino'), ['L2']);
  assert.deepEqual(optimizeMoveSequence(['F2', 'B2', 'F2'], 'domino'), ['B2']);

  // Cascading cancellation across U/D and 180-degree side flips
  assert.deepEqual(optimizeMoveSequence(['R2', 'U', "U'", 'R2'], 'domino'), []);
  assert.deepEqual(
    optimizeMoveSequence(['F2', 'U', 'U', 'U', 'D', "D'", 'F2'], 'domino'),
    ['F2', "U'", 'F2'],
  );

  // U/D double turn stays two quarter-turns (never emits invalid U2)
  assert.deepEqual(optimizeMoveSequence(['U', 'U'], 'domino'), ['U', 'U']);

  // computeOptimizedSolution reverses and inverts Domino moves properly
  assert.deepEqual(
    computeOptimizedSolution(['U', 'R2', "D'", 'F2'], 'domino'),
    ['F2', 'D', 'R2', "U'"],
  );
});

test('ContinuousScrambleGenerator in domino mode produces 120 balanced legal Domino moves without redundancy', () => {
  const opposite: Record<CubeFace, CubeFace> = {
    U: 'D',
    D: 'U',
    L: 'R',
    R: 'L',
    F: 'B',
    B: 'F',
  };
  const legalDomino = new Set<CubeMoveNotation>(DOMINO_MOVES);

  const gen = new ContinuousScrambleGenerator(makeSeededRng(2026));
  const moves: CubeMoveNotation[] = [];
  for (let i = 0; i < 120; i++) {
    const move = gen.next('domino');
    assert.ok(legalDomino.has(move), `Illegal Domino move generated: ${move}`);
    moves.push(move);
    const face = getMoveSpec(move).face;
    if (i > 0) {
      assert.notEqual(face, getMoveSpec(moves[i - 1]).face);
    }
    if (i > 1) {
      const prev = getMoveSpec(moves[i - 1]).face;
      const prevPrev = getMoveSpec(moves[i - 2]).face;
      assert.ok(!(face === prevPrev && prev === opposite[face]));
    }
  }

  const counts = Object.values(gen.getFaceCounts());
  const minCount = Math.min(...counts);
  const maxCount = Math.max(...counts);
  assert.ok(
    maxCount - minCount <= 2,
    `Expected balanced Domino face distribution over 120 moves, got ${JSON.stringify(gen.getFaceCounts())}`,
  );
});

test('3x3x2 Domino Cuboid has 18 cubies, 3x2x3 footprint, zero cubie overlap over 50 moves, and exact Auto-Solve', () => {
  const materials = createHeadlessMaterials();
  const cube = new RubiksCube(materials, 'domino');

  assert.equal(cube.getPuzzleType(), 'domino');
  assert.equal(cube.cubies.length, 18);
  assert.equal(cube.isSolved(), true);

  // Verify exact 3x2x3 solved bounds (~0.214m x 0.144m x 0.214m) centered at (0,0,0)
  const solvedBounds = cube.getBoundsSnapshot();
  assert.equal(solvedBounds.puzzleType, 'domino');
  assert.ok(Math.abs(solvedBounds.maxX + solvedBounds.minX) < 1e-6);
  assert.ok(Math.abs(solvedBounds.maxY + solvedBounds.minY) < 1e-6);
  assert.ok(Math.abs(solvedBounds.maxZ + solvedBounds.minZ) < 1e-6);
  assert.ok(Math.abs((solvedBounds.maxX - solvedBounds.minX) - 0.214) < 0.004);
  assert.ok(Math.abs((solvedBounds.maxY - solvedBounds.minY) - 0.144) < 0.004);
  assert.ok(Math.abs((solvedBounds.maxZ - solvedBounds.minZ) - 0.214) < 0.004);

  // Verify exact cubie counts per layer: 9 on U/D, 6 on L2/R2/F2/B2
  assert.equal(cube.getLayerCubies('y', 1).length, 9);
  assert.equal(cube.getLayerCubies('y', -1).length, 9);
  assert.equal(cube.getLayerCubies('x', -1).length, 6);
  assert.equal(cube.getLayerCubies('x', 1).length, 6);
  assert.equal(cube.getLayerCubies('z', 1).length, 6);
  assert.equal(cube.getLayerCubies('z', -1).length, 6);

  const assertZeroDominoDriftAndOverlap = (stepLabel: string) => {
    const occupied = new Set<string>();
    const boxes = cube.cubies.map((u) => {
      assert.equal(u.group.parent, cube);
      const {x, y, z} = u.coord;
      assert.ok(x === -1 || x === 0 || x === 1, `Bad X coord ${x} at ${stepLabel}`);
      assert.ok(y === -0.5 || y === 0.5, `Bad Y coord ${y} at ${stepLabel}`);
      assert.ok(z === -1 || z === 0 || z === 1, `Bad Z coord ${z} at ${stepLabel}`);
      occupied.add(`${x},${y},${z}`);

      assert.ok(Math.abs(u.group.position.x - x * cube.cubieSpacing) < 1e-12);
      assert.ok(Math.abs(u.group.position.y - y * cube.cubieSpacing) < 1e-12);
      assert.ok(Math.abs(u.group.position.z - z * cube.cubieSpacing) < 1e-12);

      const a = u.localMin.clone().applyQuaternion(u.group.quaternion).add(u.group.position);
      const b = u.localMax.clone().applyQuaternion(u.group.quaternion).add(u.group.position);
      return {
        name: u.group.name,
        minX: Math.min(a.x, b.x),
        maxX: Math.max(a.x, b.x),
        minY: Math.min(a.y, b.y),
        maxY: Math.max(a.y, b.y),
        minZ: Math.min(a.z, b.z),
        maxZ: Math.max(a.z, b.z),
      };
    });
    assert.equal(occupied.size, 18, `Expected 18 unique Domino slots at ${stepLabel}`);

    for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const A = boxes[i];
        const B = boxes[j];
        const ox = Math.min(A.maxX, B.maxX) - Math.max(A.minX, B.minX);
        const oy = Math.min(A.maxY, B.maxY) - Math.max(A.minY, B.minY);
        const oz = Math.min(A.maxZ, B.maxZ) - Math.max(A.minZ, B.minZ);
        assert.ok(
          ox <= 1e-4 || oy <= 1e-4 || oz <= 1e-4,
          `Domino cubie overlap at ${stepLabel}: ${A.name} vs ${B.name}`,
        );
      }
    }
  };

  assertZeroDominoDriftAndOverlap('solved');

  // Execute 50 random Domino moves (mix of ±90° U/D and 180° L2/R2/F2/B2)
  const gen = new ContinuousScrambleGenerator(makeSeededRng(3322));
  for (let i = 0; i < 50; i++) {
    const move = gen.next('domino');
    cube.beginMove(move);
    cube.setActiveMoveProgress(0.5);
    cube.setActiveMoveProgress(1);
    cube.commitActiveMove(true);
    assertZeroDominoDriftAndOverlap(`scramble ${i + 1} (${move})`);
  }
  assert.equal(cube.isSolved(), false);

  // Optimized Auto-Solve restores 100% solved Domino Cuboid
  const solution = computeOptimizedSolution(cube.getMoveHistory(), 'domino');
  for (let i = 0; i < solution.length; i++) {
    cube.beginMove(solution[i]);
    cube.setActiveMoveProgress(0.5);
    cube.setActiveMoveProgress(1);
    cube.commitActiveMove(false);
    assertZeroDominoDriftAndOverlap(`solve ${i + 1} (${solution[i]})`);
  }
  cube.clearMoveHistory();
  assert.equal(cube.isSolved(), true, 'Domino Cuboid must return to 100% solved state');

  cube.dispose();
  materials.dispose();
});

test('Optimal solver: Already-Solved check returns [] immediately for Classic 3x3, Mirror Cube, and 3x3x2 Domino', async () => {
  const service = new CubeSolverService();
  try {
    for (const puzzle of ['classic', 'mirror', 'domino'] as const) {
      const shadow = new PuzzleShadowState(puzzle);
      assert.equal(shadow.isSolved(), true);
      assert.deepEqual(solveShadowStateSync(shadow), []);

      const res = await service.solve(shadow, []);
      assert.deepEqual(res.moves, []);
      assert.equal(res.source, 'already-solved');
      assert.equal(res.verified, true);
      assert.equal(res.cancelled, false);

      // Even after cancelling moves (e.g., R R' or L2 L2) that return to solved
      if (puzzle === 'domino') {
        shadow.applyMoves(['U', "U'", 'L2', 'L2']);
      } else {
        shadow.applyMoves(['R', "R'", 'U2', 'U2']);
      }
      assert.equal(shadow.isSolved(), true);
      const resAfterCancel = await service.solve(shadow, ['U', "U'"]);
      assert.deepEqual(resAfterCancel.moves, []);
      assert.equal(resAfterCancel.source, 'already-solved');
    }
  } finally {
    service.dispose();
  }
});

test('Optimal solver: Classic 3x3 solves 200-move scramble in <= 25 moves and restores all 27 cubies with zero drift', () => {
  const materials = createHeadlessMaterials();
  const cube = new RubiksCube(materials, 'classic');
  const shadow = new PuzzleShadowState('classic');
  const gen = new ContinuousScrambleGenerator(makeSeededRng(202601));

  for (let i = 0; i < 200; i++) {
    const move = gen.next('classic');
    cube.applyMoveInstant(move, true);
    shadow.applyMove(move);
  }
  assert.equal(cube.isSolved(), false);
  assert.equal(shadow.isSolved(), false);

  const solution = solveShadowStateSync(shadow);
  assert.ok(
    solution.length > 0 && solution.length <= 25,
    `Expected Classic 3x3 optimal solution <= 25 moves after 200-move scramble, got ${solution.length}`,
  );
  assert.equal(shadow.verifySolution(solution), true);

  for (const move of solution) {
    cube.beginMove(move);
    cube.setActiveMoveProgress(0.5);
    cube.setActiveMoveProgress(1);
    cube.commitActiveMove(false);
    shadow.applyMove(move);
  }

  assert.equal(shadow.isSolved(), true);
  assert.equal(cube.isSolved(), true, 'All 27 Classic 3x3 cubies must return to exact solved gridPos and orientation');

  cube.dispose();
  materials.dispose();
});

test('Optimal solver: Mirror Cube solves 200-move scramble in <= 25 moves and restores all 27 asymmetric cubies', () => {
  const materials = createHeadlessMaterials();
  const cube = new RubiksCube(materials, 'mirror');
  const shadow = new PuzzleShadowState('mirror');
  const gen = new ContinuousScrambleGenerator(makeSeededRng(202602));

  for (let i = 0; i < 200; i++) {
    const move = gen.next('mirror');
    cube.applyMoveInstant(move, true);
    shadow.applyMove(move);
  }
  assert.equal(cube.isSolved(), false);
  assert.equal(shadow.isSolved(), false);

  const solution = solveShadowStateSync(shadow);
  assert.ok(
    solution.length > 0 && solution.length <= 25,
    `Expected Mirror Cube optimal solution <= 25 moves after 200-move scramble, got ${solution.length}`,
  );
  assert.equal(shadow.verifySolution(solution), true);

  for (const move of solution) {
    cube.beginMove(move);
    cube.setActiveMoveProgress(1);
    cube.commitActiveMove(false);
    shadow.applyMove(move);
  }

  assert.equal(shadow.isSolved(), true);
  assert.equal(cube.isSolved(), true, 'All 27 asymmetric Mirror Cube cubies must return to exact solved positions & orientations');

  cube.dispose();
  materials.dispose();
});

test('Optimal solver: 3x3x2 Domino Cuboid solves 200-move and 2,000-move scrambles in <= 25 moves under 200ms', async () => {
  const materials = createHeadlessMaterials();
  const cube = new RubiksCube(materials, 'domino');
  const shadow = new PuzzleShadowState('domino');
  const rng = makeSeededRng(202603);

  // 1. 200 random legal Domino moves (covering all 10 Domino moves including U2/D2)
  for (let i = 0; i < 200; i++) {
    const move = DOMINO_SOLVER_MOVES[Math.floor(rng() * DOMINO_SOLVER_MOVES.length)];
    cube.applyMoveInstant(move, true);
    shadow.applyMove(move);
  }
  assert.equal(cube.isSolved(), false);
  assert.equal(shadow.isSolved(), false);

  const t0 = performance.now();
  const solution200 = solveDominoState(shadow.getDominoState());
  const elapsedMs = performance.now() - t0;

  assert.ok(
    solution200.length > 0 && solution200.length <= 25,
    `Expected Domino optimal solution <= 25 moves after 200-move scramble, got ${solution200.length}`,
  );
  assert.ok(
    elapsedMs < 200,
    `Expected Domino solver to finish in < 200ms (including lazy table init), took ${elapsedMs.toFixed(1)}ms`,
  );
  assert.equal(shadow.verifySolution(solution200), true);

  for (const move of solution200) {
    cube.beginMove(move);
    cube.setActiveMoveProgress(0.5);
    cube.setActiveMoveProgress(1);
    cube.commitActiveMove(false);
    shadow.applyMove(move);
  }

  assert.equal(shadow.isSolved(), true);
  assert.equal(cube.isSolved(), true, 'All 18 Domino cubies must return to exact solved positions & orientations');

  // 2. 2,000-move deep scramble through async CubeSolverService (verifies virtual verification + <= 25 moves)
  const history2k: CubeMoveNotation[] = [];
  for (let i = 0; i < 2000; i++) {
    const move = DOMINO_SOLVER_MOVES[Math.floor(rng() * DOMINO_SOLVER_MOVES.length)];
    cube.applyMoveInstant(move, false);
    shadow.applyMove(move);
    history2k.push(move);
  }

  const service = new CubeSolverService();
  try {
    const t1 = performance.now();
    const res = await service.solve(shadow, history2k);
    const solve2kMs = performance.now() - t1;

    assert.equal(res.cancelled, false);
    assert.equal(res.verified, true);
    assert.equal(res.source, 'optimal');
    assert.ok(
      res.moves.length <= 25,
      `Expected Domino 2,000-move solution <= 25 moves, got ${res.moves.length}`,
    );
    assert.ok(
      solve2kMs < 200,
      `Expected warm Domino solve in < 200ms, took ${solve2kMs.toFixed(1)}ms`,
    );

    for (const move of res.moves) {
      cube.applyMoveInstant(move, false);
      shadow.applyMove(move);
    }
    assert.equal(shadow.isSolved(), true);
    assert.equal(cube.isSolved(), true);
  } finally {
    service.dispose();
  }

  // Verify aggressive Domino simplification merges U+U -> U2 and cancels commuting R2/L2
  assert.deepEqual(simplifyDominoMoves(['U', 'U']), ['U2']);
  assert.deepEqual(simplifyDominoMoves(['D', 'U', 'D', 'U']), ['U2', 'D2']);
  assert.deepEqual(simplifyDominoMoves(['R2', 'L2', 'R2']), ['L2']);

  cube.dispose();
  materials.dispose();
});

test('4x4x4 Rubik\'s Revenge: 56 exterior cubies, internal spherical core, exact Classic 3x3 scale match, and 500-move zero-drift stress test', () => {
  const materials = createHeadlessMaterials();
  const classicCube = new RubiksCube(materials, 'classic');
  const revengeCube = new RubiksCube(materials, 'revenge');

  assert.equal(revengeCube.getPuzzleType(), 'revenge');
  assert.equal(revengeCube.cubies.length, 56, '4x4x4 must contain exactly 56 exterior cubies');
  assert.equal(revengeCube.isSolved(), true);

  // Verify internal spherical core mesh exists inside 4x4x4
  const internalCore = revengeCube.getObjectByName('RevengeInternalCore');
  assert.ok(internalCore, 'Expected RevengeInternalCore spherical mechanism inside 4x4x4');

  // Verify exact outer bounding match with Classic 3x3 (within 0.5mm)
  const classicBounds = classicCube.getBoundsSnapshot();
  const revengeBounds = revengeCube.getBoundsSnapshot();
  assert.equal(revengeBounds.puzzleType, 'revenge');
  assert.ok(Math.abs(revengeBounds.maxX - classicBounds.maxX) < 0.0005);
  assert.ok(Math.abs(revengeBounds.minX - classicBounds.minX) < 0.0005);
  assert.ok(Math.abs(revengeBounds.maxY - classicBounds.maxY) < 0.0005);
  assert.ok(Math.abs(revengeBounds.minY - classicBounds.minY) < 0.0005);
  assert.ok(Math.abs(revengeBounds.maxZ - classicBounds.maxZ) < 0.0005);
  assert.ok(Math.abs(revengeBounds.minZ - classicBounds.minZ) < 0.0005);

  // Verify exact layer cubie counts: 16 outer, 28 wide, 12 inner
  assert.equal(
    revengeCube.getLayerCubies('y', getTargetLayersForMove(getMoveSpec('U'), 'revenge')).length,
    16,
  );
  assert.equal(
    revengeCube.getLayerCubies('y', getTargetLayersForMove(getMoveSpec('Uw'), 'revenge')).length,
    28,
  );
  assert.equal(
    revengeCube.getLayerCubies('y', getTargetLayersForMove(getMoveSpec('u'), 'revenge')).length,
    12,
  );
  assert.equal(
    revengeCube.getLayerCubies('x', getTargetLayersForMove(getMoveSpec('Rw2'), 'revenge')).length,
    28,
  );
  assert.equal(
    revengeCube.getLayerCubies('z', getTargetLayersForMove(getMoveSpec("f'"), 'revenge')).length,
    12,
  );

  // Verify default scramble generator produces 32-40 moves with no consecutive same-axis moves
  for (let seed = 1; seed <= 10; seed++) {
    const seq = generateScrambleSequence(makeSeededRng(seed * 97), undefined, 'revenge');
    assert.ok(
      seq.length >= 32 && seq.length <= 40,
      `Expected 32-40 4x4x4 scramble moves, got ${seq.length}`,
    );
    const depthsSeen = new Set(seq.map((m) => getMoveSpec(m).depth));
    assert.equal(depthsSeen.size, 3, '4x4x4 scramble must mix outer, wide, and inner turns');
    for (let i = 1; i < seq.length; i++) {
      assert.notEqual(
        getMoveSpec(seq[i]).axis,
        getMoveSpec(seq[i - 1]).axis,
        `Consecutive same-axis moves in 4x4x4 scramble: ${seq[i - 1]} -> ${seq[i]}`,
      );
    }
  }

  // 500-move stress test across all 54 WCA moves (outer, wide, inner; CW, CCW, 2)
  const gen = new ContinuousScrambleGenerator(makeSeededRng(444500));
  const validCoords = new Set([-1.5, -0.5, 0.5, 1.5]);
  const mat = new THREE.Matrix4();

  for (let i = 0; i < 500; i++) {
    const move = gen.next('revenge');
    revengeCube.beginMove(move);
    revengeCube.setActiveMoveProgress(0.5);
    revengeCube.setActiveMoveProgress(1);
    revengeCube.commitActiveMove(true);

    // Every 50 moves (and final move), assert exact half-integer grid & orthogonal matrices
    if ((i + 1) % 50 === 0) {
      const occupied = new Set<string>();
      for (const u of revengeCube.cubies) {
        assert.equal(u.group.parent, revengeCube);
        assert.ok(validCoords.has(u.coord.x), `Invalid 4x4x4 x coord ${u.coord.x}`);
        assert.ok(validCoords.has(u.coord.y), `Invalid 4x4x4 y coord ${u.coord.y}`);
        assert.ok(validCoords.has(u.coord.z), `Invalid 4x4x4 z coord ${u.coord.z}`);
        assert.ok(
          !(Math.abs(u.coord.x) === 0.5 && Math.abs(u.coord.y) === 0.5 && Math.abs(u.coord.z) === 0.5),
          'Exterior 4x4x4 cubie entered hidden interior 2x2x2 slot',
        );
        occupied.add(`${u.coord.x},${u.coord.y},${u.coord.z}`);

        const pitch = revengeCube.totalSize / 4;
        assert.ok(Math.abs(u.group.position.x - u.coord.x * pitch) < 1e-12);
        assert.ok(Math.abs(u.group.position.y - u.coord.y * pitch) < 1e-12);
        assert.ok(Math.abs(u.group.position.z - u.coord.z * pitch) < 1e-12);

        mat.makeRotationFromQuaternion(u.group.quaternion);
        const e = mat.elements;
        for (const val of [e[0], e[1], e[2], e[4], e[5], e[6], e[8], e[9], e[10]]) {
          assert.ok(Math.abs(val - Math.round(val)) < 1e-6);
        }
      }
      assert.equal(occupied.size, 56, `Expected 56 unique exterior slots at move ${i + 1}`);
    }
  }

  // Final pairwise zero cubie-to-cubie overlap check on all 56 cubies
  const boxes = revengeCube.cubies.map((u) => {
    const a = u.localMin.clone().applyQuaternion(u.group.quaternion).add(u.group.position);
    const b = u.localMax.clone().applyQuaternion(u.group.quaternion).add(u.group.position);
    return {
      name: u.group.name,
      minX: Math.min(a.x, b.x),
      maxX: Math.max(a.x, b.x),
      minY: Math.min(a.y, b.y),
      maxY: Math.max(a.y, b.y),
      minZ: Math.min(a.z, b.z),
      maxZ: Math.max(a.z, b.z),
    };
  });
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const A = boxes[i];
      const B = boxes[j];
      const ox = Math.min(A.maxX, B.maxX) - Math.max(A.minX, B.minX);
      const oy = Math.min(A.maxY, B.maxY) - Math.max(A.minY, B.minY);
      const oz = Math.min(A.maxZ, B.maxZ) - Math.max(A.minZ, B.minZ);
      assert.ok(
        ox <= 1e-4 || oy <= 1e-4 || oz <= 1e-4,
        `4x4x4 cubie overlap after 500 moves: ${A.name} vs ${B.name}`,
      );
    }
  }

  classicCube.dispose();
  revengeCube.dispose();
  materials.dispose();
});

test('4x4x4 Rubik\'s Revenge Auto-Solver solves 40-move scrambles and back-to-back cycles with exact 56-cubie verification + clean 4-way disposal', async () => {
  const materials = createHeadlessMaterials();
  const cube = new RubiksCube(materials, 'revenge');
  const shadow = new PuzzleShadowState('revenge');
  const service = new CubeSolverService();

  try {
    // 1. Already-solved fast path
    const solvedRes = await service.solve(shadow, []);
    assert.deepEqual(solvedRes.moves, []);
    assert.equal(solvedRes.source, 'already-solved');

    // 2. Two consecutive 40-move scramble + Auto-Solve cycles
    for (let cycle = 1; cycle <= 2; cycle++) {
      const scramble = generateScrambleSequence(makeSeededRng(4000 + cycle), undefined, 'revenge');
      // Append redundant same-axis outer/wide/inner moves to exercise 4-slice group optimizer
      const extra: CubeMoveNotation[] = ['Uw', "Uw'", 'r', 'r', 'r', 'r', 'R', 'R', 'R'];
      const fullScramble = [...scramble, ...extra];

      for (const move of fullScramble) {
        cube.applyMoveInstant(move, true);
        shadow.applyMove(move);
      }
      assert.equal(cube.isSolved(), false);
      assert.equal(shadow.isSolved(), false);

      const res = await service.solve(shadow, cube.getMoveHistory());
      assert.equal(res.cancelled, false);
      assert.equal(res.verified, true);
      assert.ok(
        res.moves.length > 0 && res.moves.length < fullScramble.length,
        `Cycle ${cycle}: expected optimized 4x4x4 solution < ${fullScramble.length}, got ${res.moves.length}`,
      );

      for (const move of res.moves) {
        cube.beginMove(move);
        cube.setActiveMoveProgress(0.5);
        cube.setActiveMoveProgress(1);
        cube.commitActiveMove(false);
        shadow.applyMove(move);
      }
      cube.clearMoveHistory();
      assert.equal(shadow.isSolved(), true, `Cycle ${cycle}: shadow must be solved`);
      assert.equal(cube.isSolved(), true, `Cycle ${cycle}: 56-cubie 4x4x4 must be 100% solved`);
    }

    // 3. Repeated 4-way puzzle switching verifies clean GPU disposal & zero orphaned core meshes
    for (let round = 0; round < 3; round++) {
      cube.setPuzzleType('classic');
      assert.equal(cube.cubies.length, 27);
      assert.equal(cube.getObjectByName('RevengeInternalCore'), undefined);

      cube.setPuzzleType('mirror');
      assert.equal(cube.cubies.length, 27);
      assert.equal(cube.getObjectByName('RevengeInternalCore'), undefined);

      cube.setPuzzleType('domino');
      assert.equal(cube.cubies.length, 18);
      assert.equal(cube.getObjectByName('RevengeInternalCore'), undefined);

      cube.setPuzzleType('revenge');
      assert.equal(cube.cubies.length, 56);
      assert.ok(cube.getObjectByName('RevengeInternalCore'));
    }
  } finally {
    service.dispose();
    cube.dispose();
    materials.dispose();
  }
});

test('3x3x3 CNC Hollow Void Cube has strictly 20 exterior cubies, exact Classic 3x3 outer bounds, optimal Auto-Solve cycles, and clean 5-way disposal', async () => {
  const materials = createHeadlessMaterials();
  const classicCube = new RubiksCube(materials, 'classic');
  const voidCube = new RubiksCube(materials, 'void');
  const shadow = new PuzzleShadowState('void');
  const service = new CubeSolverService();

  try {
    // 1. Strictly 20 exterior edge/corner cubies — zero core and zero face-centers
    assert.equal(voidCube.cubies.length, 20, 'Void Cube must have exactly 20 cubies');
    const seen = new Set<string>();
    let edgeCount = 0;
    let cornerCount = 0;
    for (const unit of voidCube.cubies) {
      const {x, y, z} = unit.coord;
      const manhattan = Math.abs(x) + Math.abs(y) + Math.abs(z);
      assert.ok(
        manhattan >= 2,
        `Void Cube must omit core (0) and face centers (1), found (${x},${y},${z})`,
      );
      if (manhattan === 2) edgeCount += 1;
      if (manhattan === 3) cornerCount += 1;
      seen.add(`${x},${y},${z}`);
    }
    assert.equal(seen.size, 20);
    assert.equal(edgeCount, 12, 'Void Cube must have 12 edge cubies');
    assert.equal(cornerCount, 8, 'Void Cube must have 8 corner cubies');
    assert.equal(seen.has('0,0,0'), false);
    assert.equal(seen.has('1,0,0'), false);
    assert.equal(seen.has('0,1,0'), false);
    assert.equal(seen.has('0,0,1'), false);

    // 2. Exact Classic 3x3 outer bounding box match
    const cBounds = classicCube.getBoundsSnapshot();
    const vBounds = voidCube.getBoundsSnapshot();
    assert.ok(Math.abs(cBounds.maxX - vBounds.maxX) < 1e-5);
    assert.ok(Math.abs(cBounds.minX - vBounds.minX) < 1e-5);
    assert.ok(Math.abs(cBounds.maxY - vBounds.maxY) < 1e-5);
    assert.ok(Math.abs(cBounds.minY - vBounds.minY) < 1e-5);
    assert.ok(Math.abs(cBounds.maxZ - vBounds.maxZ) < 1e-5);
    assert.ok(Math.abs(cBounds.minZ - vBounds.minZ) < 1e-5);

    // 3. Every cubie mesh is raycast-tagged with cubieUnit
    const targets = voidCube.getRaycastTargets();
    assert.ok(targets.length >= 20, 'Expected raycast targets for all 20 Void cubies');
    for (const t of targets) {
      assert.ok(t.userData.cubieUnit, 'Every raycast target must expose cubieUnit');
    }

    // 4. Two consecutive scramble + Kociemba optimal Auto-Solve cycles (<= 25 moves, 0.000mm drift)
    for (let cycle = 1; cycle <= 2; cycle++) {
      const scramble = generateScrambleSequence(makeSeededRng(7000 + cycle), 36, 'void');
      for (const move of scramble) {
        voidCube.applyMoveInstant(move, true);
        shadow.applyMove(move);
      }
      assert.equal(voidCube.isSolved(), false);
      assert.equal(shadow.isSolved(), false);

      const res = await service.solve(shadow, voidCube.getMoveHistory());
      assert.equal(res.cancelled, false);
      assert.equal(res.verified, true);
      assert.ok(
        res.moves.length > 0 && res.moves.length <= 25,
        `Void Cube cycle ${cycle} expected optimal solution <= 25 moves, got ${res.moves.length}`,
      );

      for (const move of res.moves) {
        voidCube.beginMove(move);
        voidCube.setActiveMoveProgress(0.5);
        voidCube.setActiveMoveProgress(1);
        voidCube.commitActiveMove(false);
        shadow.applyMove(move);
      }
      voidCube.clearMoveHistory();
      assert.equal(shadow.isSolved(), true);
      assert.equal(voidCube.isSolved(), true, `Void Cube cycle ${cycle} must return 100% solved`);
    }

    // 5. Full 5-way puzzle switcher disposal verification
    for (let round = 0; round < 2; round++) {
      voidCube.setPuzzleType('classic');
      assert.equal(voidCube.cubies.length, 27);
      voidCube.setPuzzleType('mirror');
      assert.equal(voidCube.cubies.length, 27);
      voidCube.setPuzzleType('domino');
      assert.equal(voidCube.cubies.length, 18);
      voidCube.setPuzzleType('revenge');
      assert.equal(voidCube.cubies.length, 56);
      voidCube.setPuzzleType('void');
      assert.equal(voidCube.cubies.length, 20);
    }
  } finally {
    service.dispose();
    classicCube.dispose();
    voidCube.dispose();
    materials.dispose();
  }
});

test('resolveManualDragMove maps 3D face normal + tangent drag to exact WCA notation across all 5 puzzles', () => {
  // Classic 3x3 / Mirror / Void: front face (+Z), top-right corner (1,1,1)
  // Dragging -X on +Z face => ω = (0,0,1) × (-1,0,0) = (0,-1,0) => CW around U => 'U'
  for (const puzzleType of ['classic', 'mirror', 'void'] as const) {
    assert.equal(
      resolveManualDragMove({
        puzzleType,
        cubieCoord: {x: 1, y: 1, z: 1},
        faceNormalLocal: {x: 0, y: 0, z: 1},
        dragDirLocal: {x: -1, y: 0, z: 0},
      }),
      'U',
    );
    // Dragging +X on +Z face => ω = (0,1,0) => CCW around U => "U'"
    assert.equal(
      resolveManualDragMove({
        puzzleType,
        cubieCoord: {x: 1, y: 1, z: 1},
        faceNormalLocal: {x: 0, y: 0, z: 1},
        dragDirLocal: {x: 1, y: 0, z: 0},
      }),
      "U'",
    );
    // Dragging +Y on +Z face at x=1 => ω = (0,0,1) × (0,1,0) = (-1,0,0) => CW around R => 'R'
    assert.equal(
      resolveManualDragMove({
        puzzleType,
        cubieCoord: {x: 1, y: 1, z: 1},
        faceNormalLocal: {x: 0, y: 0, z: 1},
        dragDirLocal: {x: 0, y: 1, z: 0},
      }),
      'R',
    );
    // Middle slice on 3x3 returns null (outer faces only)
    assert.equal(
      resolveManualDragMove({
        puzzleType,
        cubieCoord: {x: 0, y: 1, z: 1},
        faceNormalLocal: {x: 0, y: 0, z: 1},
        dragDirLocal: {x: 0, y: 1, z: 0},
      }),
      null,
    );
  }

  // 3x3x2 Domino Cuboid: U/D are 90°, side faces L/R/F/B are 180° (R2/L2/F2/B2)
  assert.equal(
    resolveManualDragMove({
      puzzleType: 'domino',
      cubieCoord: {x: 1, y: 0.5, z: 1},
      faceNormalLocal: {x: 0, y: 0, z: 1},
      dragDirLocal: {x: -1, y: 0, z: 0},
    }),
    'U',
  );
  assert.equal(
    resolveManualDragMove({
      puzzleType: 'domino',
      cubieCoord: {x: 1, y: -0.5, z: 1},
      faceNormalLocal: {x: 0, y: 0, z: 1},
      dragDirLocal: {x: -1, y: 0, z: 0},
    }),
    "D'",
  );
  assert.equal(
    resolveManualDragMove({
      puzzleType: 'domino',
      cubieCoord: {x: 1, y: 0.5, z: 1},
      faceNormalLocal: {x: 0, y: 0, z: 1},
      dragDirLocal: {x: 0, y: 1, z: 0},
    }),
    'R2',
  );
  assert.equal(
    resolveManualDragMove({
      puzzleType: 'domino',
      cubieCoord: {x: -1, y: 0.5, z: 1},
      faceNormalLocal: {x: 0, y: 0, z: 1},
      dragDirLocal: {x: 0, y: -1, z: 0},
    }),
    'L2',
  );

  // 4x4x4 Rubik's Revenge: supports both outer (±1.5) and inner (±0.5) slices
  assert.equal(
    resolveManualDragMove({
      puzzleType: 'revenge',
      cubieCoord: {x: 1.5, y: 1.5, z: 1.5},
      faceNormalLocal: {x: 0, y: 0, z: 1},
      dragDirLocal: {x: 0, y: 1, z: 0},
    }),
    'R',
  );
  assert.equal(
    resolveManualDragMove({
      puzzleType: 'revenge',
      cubieCoord: {x: 0.5, y: 1.5, z: 1.5},
      faceNormalLocal: {x: 0, y: 0, z: 1},
      dragDirLocal: {x: 0, y: 1, z: 0},
    }),
    'r',
  );
  assert.equal(
    resolveManualDragMove({
      puzzleType: 'revenge',
      cubieCoord: {x: -0.5, y: 1.5, z: 1.5},
      faceNormalLocal: {x: 0, y: 0, z: 1},
      dragDirLocal: {x: 0, y: 1, z: 0},
    }),
    "l'",
  );
  assert.equal(
    resolveManualDragMove({
      puzzleType: 'revenge',
      cubieCoord: {x: 0.5, y: 0.5, z: 1.5},
      faceNormalLocal: {x: 0, y: 0, z: 1},
      dragDirLocal: {x: -1, y: 0, z: 0},
    }),
    'u',
  );
});






