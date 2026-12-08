import * as THREE from 'three';
import type {OrbitControls} from 'three/addons/controls/OrbitControls.js';

import type {AnimationController} from './AnimationController';
import type {CubeMoveNotation} from './cubeMoves';
import type {CubieUnit, RubiksCube} from './RubiksCube';
import type {CubieCoord, FaceAxis, PuzzleType, Vec3} from './types';

export interface ManualDragInput {
  puzzleType: PuzzleType;
  cubieCoord: CubieCoord;
  /** Outward face normal in cube-local space (snapped or raw unit vector). */
  faceNormalLocal: Vec3;
  /** Drag direction vector in cube-local space (tangent to hit face). */
  dragDirLocal: Vec3;
}

function snapDominantAxis(v: Vec3): {axis: FaceAxis; sign: 1 | -1} {
  const ax = Math.abs(v.x);
  const ay = Math.abs(v.y);
  const az = Math.abs(v.z);
  if (ax >= ay && ax >= az) {
    return {axis: 'x', sign: v.x >= 0 ? 1 : -1};
  }
  if (ay >= ax && ay >= az) {
    return {axis: 'y', sign: v.y >= 0 ? 1 : -1};
  }
  return {axis: 'z', sign: v.z >= 0 ? 1 : -1};
}

function crossVec3(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

/**
 * Pure, framework-agnostic resolver mapping a 3D cubie face hit + local tangent drag
 * into an exact legal WCA move notation across all 5 puzzle variants:
 * - Classic 3x3, Mirror Cube, Void Cube: outer 90° turns (`U/D/L/R/F/B` + `'`)
 * - 3x3x2 Domino Cuboid: 90° `U/D` turns and 180° `L2/R2/F2/B2` side turns
 * - 4x4x4 Rubik's Revenge: outer (`U/D/L/R/F/B`) and inner (`u/d/l/r/f/b`) slices + `'`
 */
export function resolveManualDragMove(
  input: ManualDragInput,
): CubeMoveNotation | null {
  const nAxis = snapDominantAxis(input.faceNormalLocal);
  const normalVec: Vec3 = {
    x: nAxis.axis === 'x' ? nAxis.sign : 0,
    y: nAxis.axis === 'y' ? nAxis.sign : 0,
    z: nAxis.axis === 'z' ? nAxis.sign : 0,
  };

  // Project drag direction strictly onto the hit face's tangent plane
  const projDrag: Vec3 = {
    x: nAxis.axis === 'x' ? 0 : input.dragDirLocal.x,
    y: nAxis.axis === 'y' ? 0 : input.dragDirLocal.y,
    z: nAxis.axis === 'z' ? 0 : input.dragDirLocal.z,
  };
  const dragMag = Math.hypot(projDrag.x, projDrag.y, projDrag.z);
  if (dragMag < 1e-4) return null;

  const tAxis = snapDominantAxis(projDrag);
  if (tAxis.axis === nAxis.axis) return null;
  const tangentVec: Vec3 = {
    x: tAxis.axis === 'x' ? tAxis.sign : 0,
    y: tAxis.axis === 'y' ? tAxis.sign : 0,
    z: tAxis.axis === 'z' ? tAxis.sign : 0,
  };

  // Right-hand rotation vector ω = n × t gives exact axis and signed quarter-turn around +axis
  const omega = crossVec3(normalVec, tangentVec);
  const omegaMag = Math.hypot(omega.x, omega.y, omega.z);
  if (omegaMag < 0.5) return null;

  const rotAxisInfo = snapDominantAxis(omega);
  const rotAxis = rotAxisInfo.axis;
  const signedQuarterTurn = rotAxisInfo.sign; // +1 = +90deg around +axis, -1 = -90deg around +axis
  const coordVal = input.cubieCoord[rotAxis];

  const posFace = rotAxis === 'x' ? 'R' : rotAxis === 'y' ? 'U' : 'F';
  const negFace = rotAxis === 'x' ? 'L' : rotAxis === 'y' ? 'D' : 'B';

  // Helper: CW quarter turn around +axis is -1 for positive faces (R/U/F) and +1 for negative faces (L/D/B)
  const formatQuarterMove = (
    face: 'U' | 'D' | 'L' | 'R' | 'F' | 'B',
    inner: boolean,
  ): CubeMoveNotation => {
    const isPositiveFace = face === 'U' || face === 'R' || face === 'F';
    const cwQuarterTurn = isPositiveFace ? -1 : 1;
    const isCw = signedQuarterTurn === cwQuarterTurn;
    const prefix = inner ? face.toLowerCase() : face;
    return (isCw ? prefix : `${prefix}'`) as CubeMoveNotation;
  };

  if (input.puzzleType === 'revenge') {
    if (coordVal === 1.5) return formatQuarterMove(posFace, false);
    if (coordVal === -1.5) return formatQuarterMove(negFace, false);
    if (coordVal === 0.5) return formatQuarterMove(posFace, true);
    if (coordVal === -0.5) return formatQuarterMove(negFace, true);
    return null;
  }

  if (input.puzzleType === 'domino') {
    if (rotAxis === 'y') {
      if (coordVal > 0) return formatQuarterMove('U', false);
      if (coordVal < 0) return formatQuarterMove('D', false);
      return null;
    }
    // Side faces on 3x3x2 Domino Cuboid legally rotate by 180 degrees only
    if (coordVal > 0.5) return `${posFace}2` as CubeMoveNotation;
    if (coordVal < -0.5) return `${negFace}2` as CubeMoveNotation;
    return null;
  }

  // Classic 3x3, Mirror Cube, and CNC Hollow Void Cube
  if (coordVal > 0.5) return formatQuarterMove(posFace, false);
  if (coordVal < -0.5) return formatQuarterMove(negFace, false);
  return null;
}

interface ActiveDragSession {
  pointerId: number;
  cubieUnit: CubieUnit;
  faceNormalLocal: THREE.Vector3;
  tangentULocal: THREE.Vector3;
  tangentVLocal: THREE.Vector3;
  screenDirU: THREE.Vector2;
  screenDirV: THREE.Vector2;
  startX: number;
  startY: number;
  committed: boolean;
}

const DRAG_THRESHOLD_PX = 14;

/**
 * Direct 3D raycasted drag-to-twist pointer controller for Manual Mode:
 * - Click & drag directly on any cubie face to twist that layer with magnetic detent snap
 * - Temporarily locks OrbitControls during cube drag and cleanly releases on pointer-up
 * - Automatically transitions into Manual Mode if user grabs the cube while idle in STANDBY
 */
export class ManualTwistController {
  private readonly domElement: HTMLCanvasElement;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: OrbitControls;
  private readonly rubiksCube: RubiksCube;
  private readonly controller: AnimationController;

  private readonly raycaster = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  private readonly invCubeQuat = new THREE.Quaternion();
  private readonly worldMatrix3 = new THREE.Matrix3();
  private readonly tmpWorldA = new THREE.Vector3();
  private readonly tmpWorldB = new THREE.Vector3();
  private readonly tmpNdcA = new THREE.Vector3();
  private readonly tmpNdcB = new THREE.Vector3();

  private activeSession: ActiveDragSession | null = null;
  private controlsLockedByDrag = false;
  private enabled = true;

  private readonly handlePointerDown: (e: PointerEvent) => void;
  private readonly handlePointerMove: (e: PointerEvent) => void;
  private readonly handlePointerUp: (e: PointerEvent) => void;

  constructor(options: {
    domElement: HTMLCanvasElement;
    camera: THREE.PerspectiveCamera;
    controls: OrbitControls;
    rubiksCube: RubiksCube;
    controller: AnimationController;
  }) {
    this.domElement = options.domElement;
    this.camera = options.camera;
    this.controls = options.controls;
    this.rubiksCube = options.rubiksCube;
    this.controller = options.controller;

    this.handlePointerDown = (e) => this.onPointerDown(e);
    this.handlePointerMove = (e) => this.onPointerMove(e);
    this.handlePointerUp = (e) => this.onPointerUp(e);

    // Use capture phase on pointerdown so we intercept before OrbitControls starts an orbit drag
    this.domElement.addEventListener('pointerdown', this.handlePointerDown, true);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    window.addEventListener('pointercancel', this.handlePointerUp);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.endSession();
    }
  }

  private getPointerNdc(e: PointerEvent): void {
    const rect = this.domElement.getBoundingClientRect();
    this.ndc.x = ((e.clientX - rect.left) / Math.max(1, rect.width)) * 2 - 1;
    this.ndc.y = -((e.clientY - rect.top) / Math.max(1, rect.height)) * 2 + 1;
  }

  private projectDirectionToScreen(
    originWorld: THREE.Vector3,
    dirLocal: THREE.Vector3,
    cubeWorldQuat: THREE.Quaternion,
  ): THREE.Vector2 {
    const rect = this.domElement.getBoundingClientRect();
    this.tmpWorldA.copy(originWorld);
    this.tmpWorldB
      .copy(dirLocal)
      .applyQuaternion(cubeWorldQuat)
      .multiplyScalar(0.05)
      .add(originWorld);

    this.tmpNdcA.copy(this.tmpWorldA).project(this.camera);
    this.tmpNdcB.copy(this.tmpWorldB).project(this.camera);

    const sx = (this.tmpNdcB.x - this.tmpNdcA.x) * (rect.width * 0.5);
    const sy = -(this.tmpNdcB.y - this.tmpNdcA.y) * (rect.height * 0.5);
    const vec = new THREE.Vector2(sx, sy);
    if (vec.lengthSq() > 1e-6) {
      vec.normalize();
    }
    return vec;
  }

  private onPointerDown(e: PointerEvent): void {
    if (!this.enabled || e.button !== 0) return;

    const snap = this.controller.getSnapshot();
    // Allow direct cubie interaction when resting cleanly in STANDBY (either Manual Mode or auto-handoff from Robot STANDBY)
    if (snap.state !== 'STANDBY' || snap.isBusy) {
      return;
    }

    this.getPointerNdc(e);
    this.rubiksCube.updateMatrixWorld(true);
    this.raycaster.setFromCamera(this.ndc, this.camera);

    const hits = this.raycaster.intersectObjects(
      this.rubiksCube.getRaycastTargets(),
      true,
    );
    if (hits.length === 0) return;

    const hit = hits[0];
    const cubieUnit = hit.object.userData?.cubieUnit as CubieUnit | undefined;
    if (!cubieUnit || !hit.face) return;

    // Transform hit face normal from hit mesh local space -> world space -> cube-local space
    this.worldMatrix3.getNormalMatrix(hit.object.matrixWorld);
    const normalWorld = hit.face.normal
      .clone()
      .applyMatrix3(this.worldMatrix3)
      .normalize();

    const cubeWorldQuat = new THREE.Quaternion();
    this.rubiksCube.getWorldQuaternion(cubeWorldQuat);
    this.invCubeQuat.copy(cubeWorldQuat).invert();

    const rawNormalLocal = normalWorld.clone().applyQuaternion(this.invCubeQuat);
    const nSnap = snapDominantAxis(rawNormalLocal);
    const faceNormalLocal = new THREE.Vector3(
      nSnap.axis === 'x' ? nSnap.sign : 0,
      nSnap.axis === 'y' ? nSnap.sign : 0,
      nSnap.axis === 'z' ? nSnap.sign : 0,
    );

    // Build two orthogonal unit tangent axes in cube-local space lying on the hit face
    let tangentULocal: THREE.Vector3;
    let tangentVLocal: THREE.Vector3;
    if (nSnap.axis === 'x') {
      tangentULocal = new THREE.Vector3(0, 1, 0);
      tangentVLocal = new THREE.Vector3(0, 0, 1);
    } else if (nSnap.axis === 'y') {
      tangentULocal = new THREE.Vector3(1, 0, 0);
      tangentVLocal = new THREE.Vector3(0, 0, 1);
    } else {
      tangentULocal = new THREE.Vector3(1, 0, 0);
      tangentVLocal = new THREE.Vector3(0, 1, 0);
    }

    const screenDirU = this.projectDirectionToScreen(
      hit.point,
      tangentULocal,
      cubeWorldQuat,
    );
    const screenDirV = this.projectDirectionToScreen(
      hit.point,
      tangentVLocal,
      cubeWorldQuat,
    );

    // Temporarily lock OrbitControls so dragging the cube never spins the camera
    this.controls.enabled = false;
    this.controlsLockedByDrag = true;
    this.domElement.style.cursor = 'grabbing';

    // Stop event propagation to OrbitControls' own bubble listener
    e.stopImmediatePropagation();

    this.activeSession = {
      pointerId: e.pointerId,
      cubieUnit,
      faceNormalLocal,
      tangentULocal,
      tangentVLocal,
      screenDirU,
      screenDirV,
      startX: e.clientX,
      startY: e.clientY,
      committed: false,
    };
  }

  private onPointerMove(e: PointerEvent): void {
    const session = this.activeSession;
    if (!session || session.pointerId !== e.pointerId || session.committed) {
      return;
    }

    const dx = e.clientX - session.startX;
    const dy = e.clientY - session.startY;
    if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) {
      return;
    }

    const dragScreen = new THREE.Vector2(dx, dy).normalize();
    const dotU = dragScreen.dot(session.screenDirU);
    const dotV = dragScreen.dot(session.screenDirV);

    const dragDirLocal = new THREE.Vector3();
    if (Math.abs(dotU) >= Math.abs(dotV)) {
      dragDirLocal.copy(session.tangentULocal).multiplyScalar(dotU >= 0 ? 1 : -1);
    } else {
      dragDirLocal.copy(session.tangentVLocal).multiplyScalar(dotV >= 0 ? 1 : -1);
    }

    const move = resolveManualDragMove({
      puzzleType: this.controller.getPuzzleType(),
      cubieCoord: session.cubieUnit.coord,
      faceNormalLocal: session.faceNormalLocal,
      dragDirLocal,
    });

    session.committed = true;
    if (move) {
      // Automatically enter Manual Mode (retracting arms cleanly to Lab Standby) if clicked while in Robot STANDBY
      if (this.controller.getInteractionMode() !== 'manual') {
        this.controller.setInteractionMode('manual');
      }
      this.controller.executeManualTwist(move);
    }
  }

  private onPointerUp(e: PointerEvent): void {
    if (!this.activeSession || this.activeSession.pointerId !== e.pointerId) {
      return;
    }
    this.endSession();
  }

  private endSession(): void {
    this.activeSession = null;
    if (this.controlsLockedByDrag) {
      this.controls.enabled = true;
      this.controlsLockedByDrag = false;
    }
    this.domElement.style.cursor = '';
  }

  dispose(): void {
    this.endSession();
    this.domElement.removeEventListener(
      'pointerdown',
      this.handlePointerDown,
      true,
    );
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    window.removeEventListener('pointercancel', this.handlePointerUp);
  }
}
