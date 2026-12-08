import * as THREE from 'three';
import {RoundedBoxGeometry} from 'three/addons/geometries/RoundedBoxGeometry.js';

import {
  getMoveSpec,
  getTargetLayersForMove,
  snapQuaternionToExact90,
  type CubeMoveNotation,
  type CubeMoveSpec,
} from './cubeMoves';
import {LAB_DIMENSIONS} from './kinematics';
import type {LabMaterialLibrary} from './materials';
import type {
  CubieCoord,
  FaceAxis,
  FaceLayer,
  FaceStripMetrics,
  PuzzleBoundsSnapshot,
  PuzzleType,
  StandardLayer,
} from './types';

export interface CubieUnit {
  group: THREE.Group;
  coord: CubieCoord;
  readonly solvedCoord: Readonly<CubieCoord>;
  /** Exact cubie-center position in cube-local space when solved (relative to core `(0, 0, 0)`). */
  readonly solvedPos: THREE.Vector3;
  /** Exact cubie-local AABB minimum corner (relative to cubie center, including outer beveled tiles). */
  readonly localMin: THREE.Vector3;
  /** Exact cubie-local AABB maximum corner (relative to cubie center, including outer beveled tiles). */
  readonly localMax: THREE.Vector3;
}

/**
 * Exact Mirror Cube (Bump Cube) slice thicknesses in cubie units (`1 unit = CUBE_SIZE / 3 = 0.070m`).
 * Crucial Core-Alignment Rule:
 * - Middle slice `M = 0.86` is IDENTICAL across all 3 axes and centered at `(0, 0, 0)`,
 *   placing all 6 internal cut planes mathematically at `±0.43` units (`±0.0301m`).
 * - Total solved footprint along each axis is `3.00` units (`0.210m`), matching Classic 3x3.
 */
export const MIRROR_CORE_SLICE_UNIT = 0.86;
export const MIRROR_LAYER_UNITS: Record<FaceAxis, Record<StandardLayer, number>> = {
  x: {'-1': 0.54, '0': MIRROR_CORE_SLICE_UNIT, '1': 1.6},
  y: {'-1': 0.68, '0': MIRROR_CORE_SLICE_UNIT, '1': 1.46},
  z: {'-1': 0.78, '0': MIRROR_CORE_SLICE_UNIT, '1': 1.36},
};

const MIRROR_CUBIE_GAP = 0.0026;
const MIRROR_TILE_THICKNESS = 0.0016;
const MIRROR_TILE_INSET = 0.0068;
const MIRROR_FLUSH_EPS = 0.0005;

/** Computes the exact center offset (in cubie units) of a Mirror Cube layer relative to core `0`. */
export function getMirrorLayerCenterUnit(
  axis: FaceAxis,
  layer: StandardLayer,
): number {
  const halfM = MIRROR_CORE_SLICE_UNIT / 2;
  if (layer === 0) return 0;
  const thickness = MIRROR_LAYER_UNITS[axis][layer];
  return layer < 0 ? -(halfM + thickness / 2) : halfM + thickness / 2;
}

/** Rotates discrete integer cubie coordinates by an exact 90-degree multiple around `axis`. */
function rotateCoordExact90(
  coord: CubieCoord,
  axis: FaceAxis,
  quarterTurns: number,
): void {
  const steps = ((quarterTurns % 4) + 4) % 4;
  for (let i = 0; i < steps; i++) {
    const {x, y, z} = coord;
    if (axis === 'x') {
      coord.y = (-z || 0) as FaceLayer;
      coord.z = (y || 0) as FaceLayer;
    } else if (axis === 'y') {
      coord.x = (z || 0) as FaceLayer;
      coord.z = (-x || 0) as FaceLayer;
    } else {
      coord.x = (-y || 0) as FaceLayer;
      coord.y = (x || 0) as FaceLayer;
    }
  }
}

/**
 * Creates a rounded-rectangle extruded tile geometry for both glossy Classic 3x3
 * stickers and brushed silver-chrome Mirror Cube outer plates.
 */
function createRoundedRectTileGeometry(
  width: number,
  height: number,
  cornerRadius: number,
  thickness: number,
): THREE.ExtrudeGeometry {
  const hw = width / 2;
  const hh = height / 2;
  const r = Math.min(cornerRadius, hw * 0.42, hh * 0.42);
  const shape = new THREE.Shape();

  shape.moveTo(-hw + r, -hh);
  shape.lineTo(hw - r, -hh);
  shape.quadraticCurveTo(hw, -hh, hw, -hh + r);
  shape.lineTo(hw, hh - r);
  shape.quadraticCurveTo(hw, hh, hw - r, hh);
  shape.lineTo(-hw + r, hh);
  shape.quadraticCurveTo(-hw, hh, -hw, hh - r);
  shape.lineTo(-hw, -hh + r);
  shape.quadraticCurveTo(-hw, -hh, -hw + r, -hh);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: thickness,
    bevelEnabled: true,
    bevelThickness: thickness * 0.42,
    bevelSize: thickness * 0.42,
    bevelSegments: 2,
    curveSegments: 6,
  });
  geo.center();

  // Normalize UVs smoothly into [0, 1] x [0, 1] so procedural brushed-chrome grain renders crisply
  const posAttr = geo.attributes.position;
  const uvAttr = geo.attributes.uv;
  if (posAttr && uvAttr) {
    const spanW = Math.max(1e-5, width);
    const spanH = Math.max(1e-5, height);
    for (let i = 0; i < posAttr.count; i++) {
      const px = posAttr.getX(i);
      const py = posAttr.getY(i);
      uvAttr.setXY(i, px / spanW + 0.5, py / spanH + 0.5);
    }
    uvAttr.needsUpdate = true;
  }

  return geo;
}

/**
 * Modular 3x3x3 Puzzle supporting both:
 * - `'classic'`: Standard 27-cubie glossy 6-color Rubik's Cube
 * - `'mirror'`: Shape-shifting 27-cubie Metallic Mirror Cube (Bump Cube) with exact
 *   core-aligned `M = 0.86` cut planes, asymmetric outer layers, and brushed silver-chrome tiles
 *
 * Includes exact 90-degree pivot turns, zero-drift orthogonal snapping, persistent `moveHistory`,
 * and real-time `getBoundsSnapshot()` outer surface measurements for dynamic robotic grippers.
 */
export class RubiksCube extends THREE.Group {
  public readonly cubies: CubieUnit[] = [];
  public readonly pivotGroup: THREE.Group;
  public readonly cubieSpacing: number;
  public readonly totalSize: number;

  /** Persistent ordered record of every committed face turn for Auto-Solve. */
  public readonly moveHistory: CubeMoveNotation[] = [];

  private readonly materials: LabMaterialLibrary;
  private puzzleType: PuzzleType;
  private ownedGeometries: THREE.BufferGeometry[] = [];
  private internalCoreGroup: THREE.Group | null = null;
  private activeLayerCubies: CubieUnit[] = [];
  private activeMoveSpec: CubeMoveSpec | null = null;

  // Reusable scratch vectors for zero-allocation bounds measurement
  private readonly _cornerA = new THREE.Vector3();
  private readonly _cornerB = new THREE.Vector3();

  constructor(
    materials: LabMaterialLibrary,
    initialType: PuzzleType = 'classic',
  ) {
    super();
    this.name = 'RubiksCube';
    this.materials = materials;
    this.puzzleType = initialType;

    this.totalSize = LAB_DIMENSIONS.CUBE_SIZE;
    this.cubieSpacing = this.totalSize / 3;

    this.pivotGroup = new THREE.Group();
    this.pivotGroup.name = 'FaceRotationPivot';
    this.add(this.pivotGroup);

    this.rebuildPuzzle(initialType);
  }

  getPuzzleType(): PuzzleType {
    return this.puzzleType;
  }

  /**
   * Switches between `'classic'` and `'mirror'` puzzles cleanly:
   * disposes previous cubie geometries, clears move history, and constructs a fresh solved puzzle.
   */
  setPuzzleType(type: PuzzleType): void {
    this.rebuildPuzzle(type);
  }

  private clearExistingCubies(): void {
    if (this.activeMoveSpec) {
      this.activeMoveSpec = null;
      this.activeLayerCubies = [];
    }
    this.pivotGroup.rotation.set(0, 0, 0);
    this.pivotGroup.position.set(0, 0, 0);
    this.pivotGroup.clear();

    if (this.internalCoreGroup) {
      this.internalCoreGroup.removeFromParent();
      this.internalCoreGroup = null;
    }

    for (const unit of this.cubies) {
      unit.group.removeFromParent();
    }
    this.cubies.length = 0;

    for (const geo of this.ownedGeometries) {
      geo.dispose();
    }
    this.ownedGeometries = [];
    this.moveHistory.length = 0;
  }

  private trackGeometry<T extends THREE.BufferGeometry>(geo: T): T {
    this.ownedGeometries.push(geo);
    return geo;
  }

  private rebuildPuzzle(type: PuzzleType): void {
    this.clearExistingCubies();
    this.puzzleType = type;

    if (type === 'classic') {
      this.buildClassicCubies();
    } else if (type === 'mirror') {
      this.buildMirrorCubies();
    } else if (type === 'domino') {
      this.buildDominoCubies();
    } else if (type === 'revenge') {
      this.buildRevengeCubies();
    } else {
      this.buildVoidCubies();
    }
    this.tagCubiesForRaycast();
    this.updateMatrixWorld(true);
  }

  private tagCubiesForRaycast(): void {
    for (const unit of this.cubies) {
      unit.group.userData.cubieUnit = unit;
      unit.group.traverse((child) => {
        child.userData.cubieUnit = unit;
      });
    }
  }

  /** Returns all cubie root groups for direct pointer raycasting in Manual Mode. */
  getRaycastTargets(): THREE.Object3D[] {
    return this.cubies.map((unit) => unit.group);
  }

  private buildClassicCubies(): void {
    const cubieSize = this.cubieSpacing * 0.962;
    const tileSize = cubieSize * 0.81;
    const tileThickness = 0.0022;
    const tileOffset = cubieSize / 2 + tileThickness * 0.35;
    const tileHalfDepth = tileThickness * 0.5 + tileThickness * 0.42;
    const tileProtrusion = tileOffset + tileHalfDepth - cubieSize / 2;

    const bodyGeo = this.trackGeometry(
      new RoundedBoxGeometry(
        cubieSize,
        cubieSize,
        cubieSize,
        3,
        cubieSize * 0.11,
      ),
    );
    const tileGeo = this.trackGeometry(
      createRoundedRectTileGeometry(
        tileSize,
        tileSize,
        tileSize * 0.16,
        tileThickness,
      ),
    );

    const layers: FaceLayer[] = [-1, 0, 1];
    for (const x of layers) {
      for (const y of layers) {
        for (const z of layers) {
          const cubieGroup = new THREE.Group();
          cubieGroup.name = `Cubie_${x}_${y}_${z}`;
          const solvedPos = new THREE.Vector3(
            x * this.cubieSpacing,
            y * this.cubieSpacing,
            z * this.cubieSpacing,
          );
          cubieGroup.position.copy(solvedPos);

          const body = new THREE.Mesh(bodyGeo, this.materials.cubeCore);
          body.castShadow = true;
          body.receiveShadow = true;
          cubieGroup.add(body);

          // Standard Western color scheme:
          // +Y White, -Y Yellow, +X Red, -X Orange, +Z Green, -Z Blue
          if (y === 1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.cubeTiles.white,
              new THREE.Vector3(0, tileOffset, 0),
              new THREE.Euler(-Math.PI / 2, 0, 0),
            );
          }
          if (y === -1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.cubeTiles.yellow,
              new THREE.Vector3(0, -tileOffset, 0),
              new THREE.Euler(Math.PI / 2, 0, 0),
            );
          }
          if (x === 1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.cubeTiles.red,
              new THREE.Vector3(tileOffset, 0, 0),
              new THREE.Euler(0, Math.PI / 2, 0),
            );
          }
          if (x === -1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.cubeTiles.orange,
              new THREE.Vector3(-tileOffset, 0, 0),
              new THREE.Euler(0, -Math.PI / 2, 0),
            );
          }
          if (z === 1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.cubeTiles.green,
              new THREE.Vector3(0, 0, tileOffset),
              new THREE.Euler(0, 0, 0),
            );
          }
          if (z === -1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.cubeTiles.blue,
              new THREE.Vector3(0, 0, -tileOffset),
              new THREE.Euler(0, Math.PI, 0),
            );
          }

          const half = cubieSize / 2;
          const localMin = new THREE.Vector3(
            -half - (x === -1 ? tileProtrusion : 0),
            -half - (y === -1 ? tileProtrusion : 0),
            -half - (z === -1 ? tileProtrusion : 0),
          );
          const localMax = new THREE.Vector3(
            half + (x === 1 ? tileProtrusion : 0),
            half + (y === 1 ? tileProtrusion : 0),
            half + (z === 1 ? tileProtrusion : 0),
          );

          this.add(cubieGroup);
          this.cubies.push({
            group: cubieGroup,
            coord: {x, y, z},
            solvedCoord: {x, y, z},
            solvedPos,
            localMin,
            localMax,
          });
        }
      }
    }
  }

  private buildMirrorCubies(): void {
    const unit = this.cubieSpacing;
    const tileThickness = MIRROR_TILE_THICKNESS;
    const tileCenterBump = tileThickness * 0.25;
    const tileHalfDepth = tileThickness * 0.5 + tileThickness * 0.42;
    const tileProtrusion = tileCenterBump + tileHalfDepth;

    const layers: StandardLayer[] = [-1, 0, 1];
    for (const x of layers) {
      for (const y of layers) {
        for (const z of layers) {
          const sx = MIRROR_LAYER_UNITS.x[x] * unit;
          const sy = MIRROR_LAYER_UNITS.y[y] * unit;
          const sz = MIRROR_LAYER_UNITS.z[z] * unit;

          const bx = sx - MIRROR_CUBIE_GAP;
          const by = sy - MIRROR_CUBIE_GAP;
          const bz = sz - MIRROR_CUBIE_GAP;
          const minDim = Math.min(bx, by, bz);
          const cornerRadius = Math.min(0.0042, minDim * 0.11);

          const cubieGroup = new THREE.Group();
          cubieGroup.name = `MirrorCubie_${x}_${y}_${z}`;

          const solvedPos = new THREE.Vector3(
            getMirrorLayerCenterUnit('x', x) * unit,
            getMirrorLayerCenterUnit('y', y) * unit,
            getMirrorLayerCenterUnit('z', z) * unit,
          );
          cubieGroup.position.copy(solvedPos);

          const bodyGeo = this.trackGeometry(
            new RoundedBoxGeometry(bx, by, bz, 3, cornerRadius),
          );
          const body = new THREE.Mesh(bodyGeo, this.materials.mirrorCubeCore);
          body.castShadow = true;
          body.receiveShadow = true;
          cubieGroup.add(body);

          // Brushed silver-chrome metallic tiles on all outward faces
          if (y === 1 || y === -1) {
            const tw = Math.max(0.012, bx - MIRROR_TILE_INSET);
            const th = Math.max(0.012, bz - MIRROR_TILE_INSET);
            const tileGeo = this.trackGeometry(
              createRoundedRectTileGeometry(
                tw,
                th,
                Math.min(0.0055, Math.min(tw, th) * 0.16),
                tileThickness,
              ),
            );
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.mirrorCubeTiles.yAxis,
              new THREE.Vector3(0, y * (by / 2 + tileCenterBump), 0),
              new THREE.Euler(y === 1 ? -Math.PI / 2 : Math.PI / 2, 0, 0),
            );
          }

          if (x === 1 || x === -1) {
            const tw = Math.max(0.012, bz - MIRROR_TILE_INSET);
            const th = Math.max(0.012, by - MIRROR_TILE_INSET);
            const tileGeo = this.trackGeometry(
              createRoundedRectTileGeometry(
                tw,
                th,
                Math.min(0.0055, Math.min(tw, th) * 0.16),
                tileThickness,
              ),
            );
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.mirrorCubeTiles.xAxis,
              new THREE.Vector3(x * (bx / 2 + tileCenterBump), 0, 0),
              new THREE.Euler(0, x === 1 ? Math.PI / 2 : -Math.PI / 2, 0),
            );
          }

          if (z === 1 || z === -1) {
            const tw = Math.max(0.012, bx - MIRROR_TILE_INSET);
            const th = Math.max(0.012, by - MIRROR_TILE_INSET);
            const tileGeo = this.trackGeometry(
              createRoundedRectTileGeometry(
                tw,
                th,
                Math.min(0.0055, Math.min(tw, th) * 0.16),
                tileThickness,
              ),
            );
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.mirrorCubeTiles.zAxis,
              new THREE.Vector3(0, 0, z * (bz / 2 + tileCenterBump)),
              new THREE.Euler(0, z === 1 ? 0 : Math.PI, 0),
            );
          }

          const localMin = new THREE.Vector3(
            -bx / 2 - (x === -1 ? tileProtrusion : 0),
            -by / 2 - (y === -1 ? tileProtrusion : 0),
            -bz / 2 - (z === -1 ? tileProtrusion : 0),
          );
          const localMax = new THREE.Vector3(
            bx / 2 + (x === 1 ? tileProtrusion : 0),
            by / 2 + (y === 1 ? tileProtrusion : 0),
            bz / 2 + (z === 1 ? tileProtrusion : 0),
          );

          this.add(cubieGroup);
          this.cubies.push({
            group: cubieGroup,
            coord: {x, y, z},
            solvedCoord: {x, y, z},
            solvedPos,
            localMin,
            localMax,
          });
        }
      }
    }
  }

  /**
   * Builds the 18-cubie 3x3x2 Domino Cuboid (`3.00` wide × `2.00` tall × `3.00` deep),
   * centered at local `(0, 0, 0)` with exact grid coordinates:
   * - `X ∈ {-1, 0, +1}`, `Y ∈ {-0.5, +0.5}`, `Z ∈ {-1, 0, +1}` (scaled by `cubieSpacing`).
   * Styled with a matte obsidian inner body, glossy Ivory White top (`+Y`), Amber Yellow
   * bottom (`-Y`), and crisp color-coded side bands around the 2-layer perimeter.
   */
  private buildDominoCubies(): void {
    const cubieSize = this.cubieSpacing * 0.962;
    const tileSize = cubieSize * 0.82;
    const tileThickness = 0.0022;
    const tileOffset = cubieSize / 2 + tileThickness * 0.35;
    const tileHalfDepth = tileThickness * 0.5 + tileThickness * 0.42;
    const tileProtrusion = tileOffset + tileHalfDepth - cubieSize / 2;

    const bodyGeo = this.trackGeometry(
      new RoundedBoxGeometry(
        cubieSize,
        cubieSize,
        cubieSize,
        3,
        cubieSize * 0.11,
      ),
    );
    const tileGeo = this.trackGeometry(
      createRoundedRectTileGeometry(
        tileSize,
        tileSize,
        tileSize * 0.16,
        tileThickness,
      ),
    );

    const xzLayers: StandardLayer[] = [-1, 0, 1];
    const yLayers: Array<-0.5 | 0.5> = [-0.5, 0.5];

    for (const x of xzLayers) {
      for (const y of yLayers) {
        for (const z of xzLayers) {
          const cubieGroup = new THREE.Group();
          cubieGroup.name = `DominoCubie_${x}_${y > 0 ? 'top' : 'bot'}_${z}`;
          const solvedPos = new THREE.Vector3(
            x * this.cubieSpacing,
            y * this.cubieSpacing,
            z * this.cubieSpacing,
          );
          cubieGroup.position.copy(solvedPos);

          const body = new THREE.Mesh(bodyGeo, this.materials.dominoCubeCore);
          body.castShadow = true;
          body.receiveShadow = true;
          cubieGroup.add(body);

          // Glossy Ivory White top (+Y) and Amber Yellow bottom (-Y)
          if (y === 0.5) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.dominoCubeTiles.white,
              new THREE.Vector3(0, tileOffset, 0),
              new THREE.Euler(-Math.PI / 2, 0, 0),
            );
          }
          if (y === -0.5) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.dominoCubeTiles.yellow,
              new THREE.Vector3(0, -tileOffset, 0),
              new THREE.Euler(Math.PI / 2, 0, 0),
            );
          }
          // Bold color-coded side bands around the 2-layer perimeter
          if (x === 1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.dominoCubeTiles.red,
              new THREE.Vector3(tileOffset, 0, 0),
              new THREE.Euler(0, Math.PI / 2, 0),
            );
          }
          if (x === -1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.dominoCubeTiles.orange,
              new THREE.Vector3(-tileOffset, 0, 0),
              new THREE.Euler(0, -Math.PI / 2, 0),
            );
          }
          if (z === 1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.dominoCubeTiles.green,
              new THREE.Vector3(0, 0, tileOffset),
              new THREE.Euler(0, 0, 0),
            );
          }
          if (z === -1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.dominoCubeTiles.blue,
              new THREE.Vector3(0, 0, -tileOffset),
              new THREE.Euler(0, Math.PI, 0),
            );
          }

          const half = cubieSize / 2;
          const localMin = new THREE.Vector3(
            -half - (x === -1 ? tileProtrusion : 0),
            -half - (y === -0.5 ? tileProtrusion : 0),
            -half - (z === -1 ? tileProtrusion : 0),
          );
          const localMax = new THREE.Vector3(
            half + (x === 1 ? tileProtrusion : 0),
            half + (y === 0.5 ? tileProtrusion : 0),
            half + (z === 1 ? tileProtrusion : 0),
          );

          this.add(cubieGroup);
          this.cubies.push({
            group: cubieGroup,
            coord: {x, y, z},
            solvedCoord: {x, y, z},
            solvedPos,
            localMin,
            localMax,
          });
        }
      }
    }
  }

  /**
   * Builds the 4x4x4 Rubik's Revenge (Precision Carbon-Magnetic Speedcube):
   * - Exact outer bounding match to Classic 3x3 (`cubiePitch = totalSize / 4 = 0.0525m`,
   *   outer half-extent ~0.1063m <= CUBE_OUTER_HALF = 0.107m).
   * - Exactly 56 visible exterior cubies on half-integer lattice `{-1.5, -0.5, +0.5, +1.5}`
   *   (the 8 hidden interior slots are omitted).
   * - Dark anodized metallic spherical core (`radius = 0.38 * totalSize`) with machined
   *   equatorial rings visible through micro-gaps during mid-turn rotations.
   */
  private buildRevengeCubies(): void {
    const pitch = this.totalSize / 4;
    const cubieSize = pitch * 0.962;
    const tileSize = cubieSize * 0.8;
    const tileThickness = 0.0018;
    const tileOffset = cubieSize / 2 + tileThickness * 0.35;
    const tileHalfDepth = tileThickness * 0.5 + tileThickness * 0.42;
    const tileProtrusion = tileOffset + tileHalfDepth - cubieSize / 2;

    // Compact dark anodized metallic internal spherical core
    const coreRadius = 0.38 * this.totalSize;
    const coreGroup = new THREE.Group();
    coreGroup.name = 'RevengeInternalCore';

    const coreSphereGeo = this.trackGeometry(
      new THREE.SphereGeometry(coreRadius, 28, 20),
    );
    const coreSphere = new THREE.Mesh(
      coreSphereGeo,
      this.materials.revengeInternalCore,
    );
    coreSphere.castShadow = false;
    coreSphere.receiveShadow = true;
    coreGroup.add(coreSphere);

    // Subtle machined orthogonal axis rings peeking through micro-gaps mid-twist
    const coreRingGeo = this.trackGeometry(
      new THREE.TorusGeometry(coreRadius * 0.985, 0.0018, 10, 40),
    );
    const ringXY = new THREE.Mesh(coreRingGeo, this.materials.machinedSteel);
    const ringYZ = new THREE.Mesh(coreRingGeo, this.materials.machinedSteel);
    ringYZ.rotation.y = Math.PI / 2;
    const ringXZ = new THREE.Mesh(coreRingGeo, this.materials.machinedSteel);
    ringXZ.rotation.x = Math.PI / 2;
    coreGroup.add(ringXY, ringYZ, ringXZ);

    this.internalCoreGroup = coreGroup;
    this.add(coreGroup);

    const bodyGeo = this.trackGeometry(
      new RoundedBoxGeometry(
        cubieSize,
        cubieSize,
        cubieSize,
        3,
        cubieSize * 0.12,
      ),
    );
    const tileGeo = this.trackGeometry(
      createRoundedRectTileGeometry(
        tileSize,
        tileSize,
        tileSize * 0.16,
        tileThickness,
      ),
    );

    const layers: readonly FaceLayer[] = [-1.5, -0.5, 0.5, 1.5];
    for (const x of layers) {
      for (const y of layers) {
        for (const z of layers) {
          // Skip the 8 hidden interior slots so only the 56 exterior cubies are generated
          if (
            Math.abs(x) === 0.5 &&
            Math.abs(y) === 0.5 &&
            Math.abs(z) === 0.5
          ) {
            continue;
          }

          const cubieGroup = new THREE.Group();
          cubieGroup.name = `RevengeCubie_${x}_${y}_${z}`;
          const solvedPos = new THREE.Vector3(x * pitch, y * pitch, z * pitch);
          cubieGroup.position.copy(solvedPos);

          const body = new THREE.Mesh(bodyGeo, this.materials.revengeCubeCore);
          body.castShadow = true;
          body.receiveShadow = true;
          cubieGroup.add(body);

          // WCA competition speedcube color scheme:
          // +Y White, -Y Yellow, +X Red, -X Orange, +Z Green, -Z Blue
          if (y === 1.5) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.revengeCubeTiles.white,
              new THREE.Vector3(0, tileOffset, 0),
              new THREE.Euler(-Math.PI / 2, 0, 0),
            );
          }
          if (y === -1.5) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.revengeCubeTiles.yellow,
              new THREE.Vector3(0, -tileOffset, 0),
              new THREE.Euler(Math.PI / 2, 0, 0),
            );
          }
          if (x === 1.5) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.revengeCubeTiles.red,
              new THREE.Vector3(tileOffset, 0, 0),
              new THREE.Euler(0, Math.PI / 2, 0),
            );
          }
          if (x === -1.5) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.revengeCubeTiles.orange,
              new THREE.Vector3(-tileOffset, 0, 0),
              new THREE.Euler(0, -Math.PI / 2, 0),
            );
          }
          if (z === 1.5) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.revengeCubeTiles.green,
              new THREE.Vector3(0, 0, tileOffset),
              new THREE.Euler(0, 0, 0),
            );
          }
          if (z === -1.5) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.revengeCubeTiles.blue,
              new THREE.Vector3(0, 0, -tileOffset),
              new THREE.Euler(0, Math.PI, 0),
            );
          }

          const half = cubieSize / 2;
          const localMin = new THREE.Vector3(
            -half - (x === -1.5 ? tileProtrusion : 0),
            -half - (y === -1.5 ? tileProtrusion : 0),
            -half - (z === -1.5 ? tileProtrusion : 0),
          );
          const localMax = new THREE.Vector3(
            half + (x === 1.5 ? tileProtrusion : 0),
            half + (y === 1.5 ? tileProtrusion : 0),
            half + (z === 1.5 ? tileProtrusion : 0),
          );

          this.add(cubieGroup);
          this.cubies.push({
            group: cubieGroup,
            coord: {x, y, z},
            solvedCoord: {x, y, z},
            solvedPos,
            localMin,
            localMax,
          });
        }
      }
    }
  }

  /**
   * Builds the 5th puzzle variant: 3x3x3 CNC Hollow Void Cube.
   * - Strictly 20 exterior edge and corner cubies (`|x| + |y| + |z| >= 2`),
   *   omitting `(0, 0, 0)` and all 6 face centers so 3 intersecting see-through
   *   orthogonal tunnels pierce straight through the X, Y, and Z axes.
   * - Brushed dark-titanium metallic cubie housings + glossy WCA outer stickers.
   * - On the 2 inward tunnel-facing walls of all 12 edge cubies: recessed curved
   *   CNC metallic track trims with subtle emissive cyan/amber optical alignment strips
   *   that visibly form circular track rings inside the hollow bores and separate/realign on twists.
   */
  private buildVoidCubies(): void {
    const cubieSize = this.cubieSpacing * 0.962;
    const half = cubieSize / 2;
    const tileSize = cubieSize * 0.8;
    const tileThickness = 0.0022;
    const tileOffset = half + tileThickness * 0.35;
    const tileHalfDepth = tileThickness * 0.5 + tileThickness * 0.42;
    const tileProtrusion = tileOffset + tileHalfDepth - half;

    const bodyGeo = this.trackGeometry(
      new RoundedBoxGeometry(
        cubieSize,
        cubieSize,
        cubieSize,
        3,
        cubieSize * 0.13,
      ),
    );
    const tileGeo = this.trackGeometry(
      createRoundedRectTileGeometry(
        tileSize,
        tileSize,
        tileSize * 0.16,
        tileThickness,
      ),
    );

    // Curved CNC metallic tunnel track segment (recessed cleanly flush on each edge's inward bore wall)
    const trackArcShape = new THREE.Shape();
    const tw = cubieSize * 0.44;
    const th = cubieSize * 0.4;
    const archDepth = cubieSize * 0.08;
    trackArcShape.moveTo(-tw, -th);
    trackArcShape.lineTo(tw, -th);
    trackArcShape.lineTo(tw, th * 0.38);
    trackArcShape.quadraticCurveTo(0, th + archDepth, -tw, th * 0.38);
    trackArcShape.closePath();

    const innerCut = new THREE.Path();
    const iw = tw * 0.68;
    const ih = th * 0.58;
    innerCut.moveTo(-iw, -ih);
    innerCut.lineTo(iw, -ih);
    innerCut.lineTo(iw, ih * 0.28);
    innerCut.quadraticCurveTo(0, ih + archDepth * 0.5, -iw, ih * 0.28);
    innerCut.closePath();
    trackArcShape.holes.push(innerCut);

    const trackDepth = 0.0018;
    const trackGeo = this.trackGeometry(
      new THREE.ExtrudeGeometry(trackArcShape, {
        depth: trackDepth,
        bevelEnabled: true,
        bevelThickness: 0.0005,
        bevelSize: 0.0005,
        bevelSegments: 2,
        curveSegments: 10,
      }),
    );
    trackGeo.center();

    // Recessed glowing optical alignment strip nested along the curved track crest
    const stripGeo = this.trackGeometry(
      new THREE.BoxGeometry(cubieSize * 0.62, 0.0042, 0.0014),
    );

    // Subtle metallic guide rails framing the bore opening
    const sideRailGeo = this.trackGeometry(
      new THREE.BoxGeometry(0.0036, cubieSize * 0.72, 0.0018),
    );

    const mountTunnelTrim = (
      parent: THREE.Group,
      inwardNormal: THREE.Vector3,
      stripMat: THREE.Material,
    ) => {
      const trimGroup = new THREE.Group();
      // Keep strictly flush within `half` (+0.0002m micro-relief inside the open bore, never exceeding outer cube bounds)
      const insetOffset = half - 0.0004;
      trimGroup.position.copy(inwardNormal).multiplyScalar(insetOffset);
      const q = new THREE.Quaternion().setFromUnitVectors(
        new THREE.Vector3(0, 0, 1),
        inwardNormal,
      );
      trimGroup.quaternion.copy(q);

      const trackMesh = new THREE.Mesh(trackGeo, this.materials.voidInnerTrack);
      trackMesh.castShadow = false;
      trackMesh.receiveShadow = true;
      trimGroup.add(trackMesh);

      const stripMesh = new THREE.Mesh(stripGeo, stripMat);
      stripMesh.position.set(0, 0, 0.0008);
      stripMesh.castShadow = false;
      stripMesh.receiveShadow = false;
      trimGroup.add(stripMesh);

      const railL = new THREE.Mesh(sideRailGeo, this.materials.voidInnerTrack);
      railL.position.set(-cubieSize * 0.39, 0, 0.0004);
      const railR = new THREE.Mesh(sideRailGeo, this.materials.voidInnerTrack);
      railR.position.set(cubieSize * 0.39, 0, 0.0004);
      trimGroup.add(railL, railR);

      parent.add(trimGroup);
    };

    const layers: StandardLayer[] = [-1, 0, 1];
    for (const x of layers) {
      for (const y of layers) {
        for (const z of layers) {
          const nonZero = Math.abs(x) + Math.abs(y) + Math.abs(z);
          // Strictly omit core (0,0,0) and all 6 face centers (nonZero === 1) -> 20 hollow-frame cubies
          if (nonZero < 2) {
            continue;
          }

          const cubieGroup = new THREE.Group();
          cubieGroup.name = `VoidCubie_${x}_${y}_${z}`;
          const solvedPos = new THREE.Vector3(
            x * this.cubieSpacing,
            y * this.cubieSpacing,
            z * this.cubieSpacing,
          );
          cubieGroup.position.copy(solvedPos);

          const body = new THREE.Mesh(bodyGeo, this.materials.voidCubeBody);
          body.castShadow = true;
          body.receiveShadow = true;
          cubieGroup.add(body);

          // Glossy WCA outer stickers
          if (y === 1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.voidCubeTiles.white,
              new THREE.Vector3(0, tileOffset, 0),
              new THREE.Euler(-Math.PI / 2, 0, 0),
            );
          }
          if (y === -1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.voidCubeTiles.yellow,
              new THREE.Vector3(0, -tileOffset, 0),
              new THREE.Euler(Math.PI / 2, 0, 0),
            );
          }
          if (x === 1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.voidCubeTiles.red,
              new THREE.Vector3(tileOffset, 0, 0),
              new THREE.Euler(0, Math.PI / 2, 0),
            );
          }
          if (x === -1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.voidCubeTiles.orange,
              new THREE.Vector3(-tileOffset, 0, 0),
              new THREE.Euler(0, -Math.PI / 2, 0),
            );
          }
          if (z === 1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.voidCubeTiles.green,
              new THREE.Vector3(0, 0, tileOffset),
              new THREE.Euler(0, 0, 0),
            );
          }
          if (z === -1) {
            this.addTile(
              cubieGroup,
              tileGeo,
              this.materials.voidCubeTiles.blue,
              new THREE.Vector3(0, 0, -tileOffset),
              new THREE.Euler(0, Math.PI, 0),
            );
          }

          // On the 12 edge cubies (nonZero === 2), add recessed CNC track trims & optical strips
          // on the 2 inward walls facing the intersecting hollow center tunnels!
          if (nonZero === 2) {
            if (x !== 0) {
              mountTunnelTrim(
                cubieGroup,
                new THREE.Vector3(-x, 0, 0),
                z === 0 ? this.materials.voidStripCyan : this.materials.voidStripAmber,
              );
            }
            if (y !== 0) {
              mountTunnelTrim(
                cubieGroup,
                new THREE.Vector3(0, -y, 0),
                this.materials.voidStripCyan,
              );
            }
            if (z !== 0) {
              mountTunnelTrim(
                cubieGroup,
                new THREE.Vector3(0, 0, -z),
                this.materials.voidStripAmber,
              );
            }
          }

          const localMin = new THREE.Vector3(
            -half - (x === -1 ? tileProtrusion : 0),
            -half - (y === -1 ? tileProtrusion : 0),
            -half - (z === -1 ? tileProtrusion : 0),
          );
          const localMax = new THREE.Vector3(
            half + (x === 1 ? tileProtrusion : 0),
            half + (y === 1 ? tileProtrusion : 0),
            half + (z === 1 ? tileProtrusion : 0),
          );

          this.add(cubieGroup);
          this.cubies.push({
            group: cubieGroup,
            coord: {x, y, z},
            solvedCoord: {x, y, z},
            solvedPos,
            localMin,
            localMax,
          });
        }
      }
    }
  }

  private addTile(
    parent: THREE.Group,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    position: THREE.Vector3,
    rotation: THREE.Euler,
  ): void {
    const tile = new THREE.Mesh(geometry, material);
    tile.position.copy(position);
    tile.rotation.copy(rotation);
    tile.castShadow = false;
    tile.receiveShadow = true;
    parent.add(tile);
  }

  /**
   * Identifies the cubies belonging to the requested layer(s) strictly by their
   * discrete layer coordinates:
   * - 3x3x3 (`classic`, `mirror`): 9 cubies matching `coord[axis] === layer` (`-1`, `0`, `1`).
   * - 3x3x2 (`domino`): 9 cubies on `U` (`y > 0`) / `D` (`y < 0`), or 6 cubies on `L`/`R`/`F`/`B`.
   * - 4x4x4 (`revenge`): 16 outer (`±1.5`), 28 wide (`±1.5, ±0.5`), or 12 inner (`±0.5`) cubies.
   */
  getLayerCubies(
    axis: FaceAxis,
    layerOrLayers: FaceLayer | readonly FaceLayer[],
  ): CubieUnit[] {
    if (Array.isArray(layerOrLayers)) {
      return this.cubies.filter((unit) =>
        layerOrLayers.includes(unit.coord[axis]),
      );
    }
    const layer = layerOrLayers as FaceLayer;
    if (this.puzzleType === 'domino') {
      if (axis === 'y') {
        return this.cubies.filter((unit) =>
          layer > 0 ? unit.coord.y > 0 : unit.coord.y < 0,
        );
      }
      return this.cubies.filter((unit) =>
        layer > 0 ? unit.coord[axis] > 0.5 : unit.coord[axis] < -0.5,
      );
    }
    if (this.puzzleType === 'revenge' && (layer === 1 || layer === -1)) {
      const target = (layer > 0 ? 1.5 : -1.5) as FaceLayer;
      return this.cubies.filter((unit) => unit.coord[axis] === target);
    }
    return this.cubies.filter((unit) => unit.coord[axis] === layer);
  }

  /**
   * Measures exact outer surface extents of the puzzle and every gripped strip
   * in cube-local space so robotic grippers sit flush on Classic, Mirror, Domino, and 4x4x4 Revenge.
   */
  getBoundsSnapshot(): PuzzleBoundsSnapshot {
    if (
      this.puzzleType === 'classic' ||
      this.puzzleType === 'revenge' ||
      this.puzzleType === 'void'
    ) {
      const h = LAB_DIMENSIONS.CUBE_OUTER_HALF;
      const symmetricFace: FaceStripMetrics = {
        stripNormal: h,
        faceNormal: h,
        jawPos: h,
        jawNeg: h,
      };
      return {
        puzzleType: this.puzzleType,
        minX: -h,
        maxX: h,
        minY: -h,
        maxY: h,
        minZ: -h,
        maxZ: h,
        maxSpinRadius: Math.hypot(h, h),
        faces: {
          L: {...symmetricFace},
          R: {...symmetricFace},
          U: {...symmetricFace},
          D: {...symmetricFace},
          F: {...symmetricFace},
          B: {...symmetricFace},
          U_FB: {...symmetricFace},
        },
      };
    }

    if (this.puzzleType === 'domino') {
      const cubieSize = this.cubieSpacing * 0.962;
      const tileThickness = 0.0022;
      const tileOffset = cubieSize / 2 + tileThickness * 0.35;
      const tileHalfDepth = tileThickness * 0.5 + tileThickness * 0.42;
      const tileProtrusion = tileOffset + tileHalfDepth - cubieSize / 2;

      const exactHalfXZ = this.cubieSpacing + cubieSize / 2 + tileProtrusion;
      const exactHalfY = this.cubieSpacing * 0.5 + cubieSize / 2 + tileProtrusion;
      const hXZ = exactHalfXZ + MIRROR_FLUSH_EPS;
      const hY = exactHalfY + MIRROR_FLUSH_EPS;

      const sideFace: FaceStripMetrics = {
        stripNormal: hXZ,
        faceNormal: hXZ,
        jawPos: hXZ,
        jawNeg: hXZ,
      };
      const topBottomFace: FaceStripMetrics = {
        stripNormal: hY,
        faceNormal: hY,
        jawPos: hXZ,
        jawNeg: hXZ,
      };

      return {
        puzzleType: 'domino',
        minX: -exactHalfXZ,
        maxX: exactHalfXZ,
        minY: -exactHalfY,
        maxY: exactHalfY,
        minZ: -exactHalfXZ,
        maxZ: exactHalfXZ,
        maxSpinRadius: Math.hypot(hXZ, hXZ),
        faces: {
          L: {...sideFace},
          R: {...sideFace},
          U: {...topBottomFace},
          D: {...topBottomFace},
          F: {...sideFace},
          B: {...sideFace},
          U_FB: {...topBottomFace},
        },
      };
    }

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let minZ = Infinity;
    let maxZ = -Infinity;
    let maxSpinRadius = 0;

    const initFace = (): FaceStripMetrics => ({
      stripNormal: 0,
      faceNormal: 0,
      jawPos: 0,
      jawNeg: 0,
    });
    const faces = {
      L: initFace(),
      R: initFace(),
      U: initFace(),
      D: initFace(),
      F: initFace(),
      B: initFace(),
      U_FB: initFace(),
    };

    const eps = MIRROR_FLUSH_EPS;

    for (const unit of this.cubies) {
      // Exact rotated AABB of this cubie in cube-local space (quaternion is exact 90-deg orthogonal)
      this._cornerA
        .copy(unit.localMin)
        .applyQuaternion(unit.group.quaternion)
        .add(unit.group.position);
      this._cornerB
        .copy(unit.localMax)
        .applyQuaternion(unit.group.quaternion)
        .add(unit.group.position);

      const cMinX = Math.min(this._cornerA.x, this._cornerB.x);
      const cMaxX = Math.max(this._cornerA.x, this._cornerB.x);
      const cMinY = Math.min(this._cornerA.y, this._cornerB.y);
      const cMaxY = Math.max(this._cornerA.y, this._cornerB.y);
      const cMinZ = Math.min(this._cornerA.z, this._cornerB.z);
      const cMaxZ = Math.max(this._cornerA.z, this._cornerB.z);

      if (cMinX < minX) minX = cMinX;
      if (cMaxX > maxX) maxX = cMaxX;
      if (cMinY < minY) minY = cMinY;
      if (cMaxY > maxY) maxY = cMaxY;
      if (cMinZ < minZ) minZ = cMinZ;
      if (cMaxZ > maxZ) maxZ = cMaxZ;

      const absX = Math.max(Math.abs(cMinX), Math.abs(cMaxX));
      const absZ = Math.max(Math.abs(cMinZ), Math.abs(cMaxZ));
      const spinR = Math.hypot(absX, absZ);
      if (spinR > maxSpinRadius) maxSpinRadius = spinR;

      const {x, y, z} = unit.coord;

      // L (-X face)
      if (x === -1) {
        faces.L.faceNormal = Math.max(faces.L.faceNormal, -cMinX + eps);
        if (y === 0) {
          faces.L.stripNormal = Math.max(faces.L.stripNormal, -cMinX + eps);
          faces.L.jawPos = Math.max(faces.L.jawPos, cMaxZ + eps);
          faces.L.jawNeg = Math.max(faces.L.jawNeg, -cMinZ + eps);
        }
      }

      // R (+X face)
      if (x === 1) {
        faces.R.faceNormal = Math.max(faces.R.faceNormal, cMaxX + eps);
        if (y === 0) {
          faces.R.stripNormal = Math.max(faces.R.stripNormal, cMaxX + eps);
          faces.R.jawPos = Math.max(faces.R.jawPos, cMaxZ + eps);
          faces.R.jawNeg = Math.max(faces.R.jawNeg, -cMinZ + eps);
        }
      }

      // U (+Y face): standard strip along Z (x === 0) and F/B stabilizing strip along X (z === 0)
      if (y === 1) {
        faces.U.faceNormal = Math.max(faces.U.faceNormal, cMaxY + eps);
        faces.U_FB.faceNormal = Math.max(faces.U_FB.faceNormal, cMaxY + eps);
        if (x === 0) {
          faces.U.stripNormal = Math.max(faces.U.stripNormal, cMaxY + eps);
          faces.U.jawPos = Math.max(faces.U.jawPos, cMaxZ + eps);
          faces.U.jawNeg = Math.max(faces.U.jawNeg, -cMinZ + eps);
        }
        if (z === 0) {
          faces.U_FB.stripNormal = Math.max(
            faces.U_FB.stripNormal,
            cMaxY + eps,
          );
          faces.U_FB.jawPos = Math.max(faces.U_FB.jawPos, cMaxX + eps);
          faces.U_FB.jawNeg = Math.max(faces.U_FB.jawNeg, -cMinX + eps);
        }
      }

      // D (-Y face, flipped upside-down to +Y during D moves): strip along Z (x === 0)
      if (y === -1) {
        faces.D.faceNormal = Math.max(faces.D.faceNormal, -cMinY + eps);
        if (x === 0) {
          faces.D.stripNormal = Math.max(faces.D.stripNormal, -cMinY + eps);
          faces.D.jawPos = Math.max(faces.D.jawPos, cMaxZ + eps);
          faces.D.jawNeg = Math.max(faces.D.jawNeg, -cMinZ + eps);
        }
      }

      // F (+Z face, presented to Left arm via yaw -PI/2): strip along X (y === 0)
      if (z === 1) {
        faces.F.faceNormal = Math.max(faces.F.faceNormal, cMaxZ + eps);
        if (y === 0) {
          faces.F.stripNormal = Math.max(faces.F.stripNormal, cMaxZ + eps);
          faces.F.jawPos = Math.max(faces.F.jawPos, cMaxX + eps);
          faces.F.jawNeg = Math.max(faces.F.jawNeg, -cMinX + eps);
        }
      }

      // B (-Z face, presented to Left arm via yaw +PI/2): strip along X (y === 0)
      if (z === -1) {
        faces.B.faceNormal = Math.max(faces.B.faceNormal, -cMinZ + eps);
        if (y === 0) {
          faces.B.stripNormal = Math.max(faces.B.stripNormal, -cMinZ + eps);
          faces.B.jawPos = Math.max(faces.B.jawPos, cMaxX + eps);
          faces.B.jawNeg = Math.max(faces.B.jawNeg, -cMinX + eps);
        }
      }
    }

    return {
      puzzleType: 'mirror',
      minX: minX - eps,
      maxX: maxX + eps,
      minY: minY - eps,
      maxY: maxY + eps,
      minZ: minZ - eps,
      maxZ: maxZ + eps,
      maxSpinRadius: maxSpinRadius + eps,
      faces,
    };
  }

  /**
   * Begins an animated face/slice turn for standard or 4x4x4 WCA notation
   * (`U`, `R'`, `Rw`, `u2`, etc.) and attaches the target layer cubies to `pivotGroup`.
   */
  beginMove(notation: CubeMoveNotation): CubeMoveSpec {
    if (this.activeMoveSpec) {
      this.commitActiveMove();
    }
    const spec = getMoveSpec(notation);
    this.activeMoveSpec = spec;
    const targetLayers = getTargetLayersForMove(spec, this.puzzleType);
    this.beginFaceTurn(spec.axis, targetLayers);
    return spec;
  }

  /**
   * Updates the active pivot rotation smoothly using eased progress `t ∈ [0, 1]`.
   */
  setActiveMoveProgress(easedProgress: number, angleSign: 1 | -1 = 1): void {
    if (!this.activeMoveSpec) return;
    this.pivotGroup.rotation.set(0, 0, 0);
    this.pivotGroup.rotation[this.activeMoveSpec.axis] =
      this.activeMoveSpec.angleRad * angleSign * easedProgress;
  }

  /**
   * Commits the active face turn, snaps all moved cubies to exact discrete grid
   * coordinates, exact 90-degree orthogonal quaternions, and zero-drift local positions,
   * and appends to `moveHistory`.
   */
  commitActiveMove(
    recordHistory = true,
    historyOverride?: CubeMoveNotation,
  ): void {
    if (!this.activeMoveSpec) return;
    const spec = this.activeMoveSpec;
    this.activeMoveSpec = null;
    this.commitFaceTurn(spec.axis, spec.quarterTurns);
    if (recordHistory) {
      this.moveHistory.push(historyOverride ?? spec.notation);
    }
  }

  /** Convenience helper for instant deterministic execution (used in tests/solvers). */
  applyMoveInstant(
    notation: CubeMoveNotation,
    recordHistory = true,
    historyOverride?: CubeMoveNotation,
  ): void {
    this.beginMove(notation);
    this.setActiveMoveProgress(1);
    this.commitActiveMove(recordHistory, historyOverride);
  }

  getMoveHistory(): readonly CubeMoveNotation[] {
    return this.moveHistory;
  }

  /** Clears the recorded move history once an Auto-Solve completes cleanly. */
  clearMoveHistory(): void {
    this.moveHistory.length = 0;
  }

  /**
   * Mathematically verifies that all cubies sit at their exact solved discrete grid
   * coordinates, exact solved local positions, and exact solved orientations.
   */
  isSolved(): boolean {
    const identity = new THREE.Quaternion();
    const normal = new THREE.Vector3();
    const expected = new THREE.Vector3();
    const revengePitch = this.totalSize / 4;

    for (const unit of this.cubies) {
      const {x, y, z} = unit.solvedCoord;

      if (this.puzzleType === 'revenge') {
        const outerAxes =
          (Math.abs(x) === 1.5 ? 1 : 0) +
          (Math.abs(y) === 1.5 ? 1 : 0) +
          (Math.abs(z) === 1.5 ? 1 : 0);

        if (outerAxes >= 2) {
          // 8 corners & 24 chiral wing edges have unique solved slots and identity orientations
          if (unit.coord.x !== x || unit.coord.y !== y || unit.coord.z !== z) {
            return false;
          }
          if (unit.group.position.distanceTo(unit.solvedPos) > 1e-6) {
            return false;
          }
          if (unit.group.quaternion.angleTo(identity) > 1e-4) {
            return false;
          }
        } else {
          // 24 single-color center tiles must sit on their exact solved face plane with matching outward normal
          const expectedPosX = unit.coord.x * revengePitch;
          const expectedPosY = unit.coord.y * revengePitch;
          const expectedPosZ = unit.coord.z * revengePitch;
          if (
            Math.abs(unit.group.position.x - expectedPosX) > 1e-6 ||
            Math.abs(unit.group.position.y - expectedPosY) > 1e-6 ||
            Math.abs(unit.group.position.z - expectedPosZ) > 1e-6
          ) {
            return false;
          }
          if (Math.abs(x) === 1.5) {
            if (
              unit.coord.x !== x ||
              Math.abs(unit.coord.y) !== 0.5 ||
              Math.abs(unit.coord.z) !== 0.5
            ) {
              return false;
            }
            expected.set(Math.sign(x), 0, 0);
          } else if (Math.abs(y) === 1.5) {
            if (
              unit.coord.y !== y ||
              Math.abs(unit.coord.x) !== 0.5 ||
              Math.abs(unit.coord.z) !== 0.5
            ) {
              return false;
            }
            expected.set(0, Math.sign(y), 0);
          } else {
            if (
              unit.coord.z !== z ||
              Math.abs(unit.coord.x) !== 0.5 ||
              Math.abs(unit.coord.y) !== 0.5
            ) {
              return false;
            }
            expected.set(0, 0, Math.sign(z));
          }
          normal.copy(expected).applyQuaternion(unit.group.quaternion);
          if (normal.dot(expected) < 0.9999) {
            return false;
          }
        }
        continue;
      }

      // 1. Exact grid slot & zero-drift local position
      if (unit.coord.x !== x || unit.coord.y !== y || unit.coord.z !== z) {
        return false;
      }
      if (unit.group.position.distanceTo(unit.solvedPos) > 1e-6) {
        return false;
      }

      // 2. Orientation check: corners & edges must match exact identity;
      //    single-color face centers must preserve their outward face normal.
      if (this.puzzleType === 'domino') {
        if (x === 0 && z === 0) {
          expected.set(0, Math.sign(y), 0);
          normal.copy(expected).applyQuaternion(unit.group.quaternion);
          if (normal.dot(expected) < 0.9999) {
            return false;
          }
        } else if (unit.group.quaternion.angleTo(identity) > 1e-4) {
          return false;
        }
      } else {
        const nonZeroAxes = Math.abs(x) + Math.abs(y) + Math.abs(z);
        if (nonZeroAxes >= 2) {
          if (unit.group.quaternion.angleTo(identity) > 1e-4) {
            return false;
          }
        } else if (nonZeroAxes === 1) {
          expected.set(x, y, z);
          normal.copy(expected).applyQuaternion(unit.group.quaternion);
          if (normal.dot(expected) < 0.9999) {
            return false;
          }
        }
      }
    }
    return true;
  }

  /**
   * Attaches the cubies of `(axis, layerOrLayers)` to `pivotGroup` so callers can
   * smoothly animate `pivotGroup.rotation[axis]` from `0` to `±Math.PI / 2` or `±Math.PI`.
   */
  beginFaceTurn(
    axis: FaceAxis,
    layerOrLayers: FaceLayer | readonly FaceLayer[],
  ): THREE.Group {
    this.pivotGroup.rotation.set(0, 0, 0);
    this.pivotGroup.position.set(0, 0, 0);
    this.updateMatrixWorld(true);

    this.activeLayerCubies = this.getLayerCubies(axis, layerOrLayers);
    for (const unit of this.activeLayerCubies) {
      this.pivotGroup.attach(unit.group);
    }
    return this.pivotGroup;
  }

  /**
   * Commits a finished face turn back into the cube root and enforces strict
   * zero-drift snapping on discrete grid coordinates (`-1, 0, 1` or half-integer
   * `-1.5, -0.5, 0.5, 1.5`), exact 90-degree orthogonal quaternions, and zero-drift
   * local positions.
   */
  commitFaceTurn(axis: FaceAxis, quarterTurns: number): void {
    const angle = quarterTurns * (Math.PI / 2);
    this.pivotGroup.rotation.set(0, 0, 0);
    this.pivotGroup.rotation[axis] = angle;
    this.updateMatrixWorld(true);

    const revengePitch = this.totalSize / 4;

    for (const unit of this.activeLayerCubies) {
      this.attach(unit.group);

      // 1. Rotate discrete coordinates cleanly across integer & half-integer lattices
      rotateCoordExact90(unit.coord, axis, quarterTurns);

      // 2. Snap quaternion to exact orthogonal 90-degree matrix (zero drift!)
      snapQuaternionToExact90(unit.group.quaternion);
      unit.group.rotation.setFromQuaternion(unit.group.quaternion);

      // 3. Enforce zero-drift local coordinates
      if (this.puzzleType === 'revenge') {
        unit.coord.x = (Math.round(unit.coord.x - 0.5) + 0.5) as FaceLayer;
        unit.coord.y = (Math.round(unit.coord.y - 0.5) + 0.5) as FaceLayer;
        unit.coord.z = (Math.round(unit.coord.z - 0.5) + 0.5) as FaceLayer;
        unit.group.position.set(
          (Math.round(unit.group.position.x / revengePitch - 0.5) + 0.5) *
            revengePitch,
          (Math.round(unit.group.position.y / revengePitch - 0.5) + 0.5) *
            revengePitch,
          (Math.round(unit.group.position.z / revengePitch - 0.5) + 0.5) *
            revengePitch,
        );
      } else {
        unit.group.position
          .copy(unit.solvedPos)
          .applyQuaternion(unit.group.quaternion);
      }
    }

    this.pivotGroup.rotation.set(0, 0, 0);
    this.activeLayerCubies = [];
    this.updateMatrixWorld(true);
  }

  dispose(): void {
    this.clearExistingCubies();
  }
}
