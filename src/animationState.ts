import {
  ContinuousScrambleGenerator,
  computeOptimizedSolution,
  getInnerDecomposition,
  getMoveSpec,
  type CubeMoveNotation,
  type CubeMoveSpec,
} from './cubeMoves';
import {
  LAB_DIMENSIONS,
  clamp01,
  easeInOutCubic,
  easeInOutQuint,
  evalCubicBezier3,
  lerp,
  solveArmIK,
} from './kinematics';
import {
  MACHINE_STATUS_LABELS,
  getArmLedMode,
  isMachineBusy,
  type ArmJointAngles,
  type FaceStripMetrics,
  type InteractionMode,
  type MachineSnapshot,
  type MachineState,
  type MotionSpeed,
  type PuzzleBoundsSnapshot,
  type PuzzleType,
  type ScrambleButtonMode,
  type ScrambleProgress,
  type SolveProgress,
  type TelemetrySnapshot,
  type Vec3,
} from './types';

export interface ChoreographyDurations {
  approach: number;
  grip: number;
  lift: number;
  celebrate: number;
  lower: number;
  release: number;
  returnHome: number;
  swap: number;
}

export const DEFAULT_DURATIONS: ChoreographyDurations = {
  approach: 1.35,
  grip: 0.65,
  lift: 1.25,
  celebrate: 1.5,
  lower: 1.25,
  release: 0.6,
  returnHome: 1.3,
  swap: 0.64,
};

export interface ActiveFaceTurnFrame {
  move: CubeMoveNotation;
  /** Monotonic ID uniquely identifying this individual physical layer turn execution. */
  turnId: number;
  /** Smooth eased progress ∈ [0, 1] of the layer twist. */
  easedProgress: number;
  /** Optional angular direction override (-1 for 180-deg counter-outer return). */
  angleSign?: 1 | -1;
}

export interface CommittedMoveEvent {
  /** Physical layer turn committed to RubiksCube (e.g. 'Rw' or "R'" for inner 'r'). */
  physicalMove: CubeMoveNotation;
  /** Logical move recorded in moveHistory & shadowState (null on phase 1 of 2-phase inner move). */
  logicalMove: CubeMoveNotation | null;
}

export interface ChoreographyFrame {
  leftAngles: ArmJointAngles;
  rightAngles: ArmJointAngles;
  cubePosition: Vec3;
  /** Whole-cube pitch around world X during completion presentation flourish or D-flip (0 otherwise). */
  cubePitch: number;
  /** Whole-cube yaw around world Y during F/B overhead pass-off moves or puzzle swap (0 at rest/hold). */
  cubeYaw: number;
  /** Uniform scale of the puzzle mesh (1 normally; smoothly animates 1 -> 0 -> 1 during SWAPPING). */
  cubeScale: number;
  cubeAttached: boolean;
  /** Height of cube above resting pad (0 when seated, > 0 when lifted). */
  cubeLiftHeight: number;
  /** Present while a face layer is actively being twisted by a clamped gripper wrist. */
  activeFaceTurn: ActiveFaceTurnFrame | null;
  /** Logical moves whose full manipulation finished during this step() call (ordered). */
  committedMoves: CubeMoveNotation[];
  /** Physical layer turn commit events (1 per outer/wide move, 2 per decomposed inner slice move). */
  committedPhysicalMoves: CommittedMoveEvent[];
  /** Whether committed moves in this frame should be appended to RubiksCube moveHistory. */
  committedMovesRecordHistory: boolean;
  /** True on the exact frame a solve completes so RubiksCube clears moveHistory. */
  clearHistoryOnFinish: boolean;
  /** Non-null on the exact mid-swap frame when AnimationController should rebuild the puzzle geometry. */
  commitPuzzleSwap: PuzzleType | null;
  snapshot: MachineSnapshot;
}

interface MoveSubStep {
  kind: string;
  duration: number;
  isTwist?: boolean;
  physicalMove?: CubeMoveNotation;
  recordsLogicalMove?: boolean;
  angleSign?: 1 | -1;
}

export function createClassicBoundsSnapshot(): PuzzleBoundsSnapshot {
  const h = LAB_DIMENSIONS.CUBE_OUTER_HALF;
  const symmetric: FaceStripMetrics = {
    stripNormal: h,
    faceNormal: h,
    jawPos: h,
    jawNeg: h,
  };
  return {
    puzzleType: 'classic',
    minX: -h,
    maxX: h,
    minY: -h,
    maxY: h,
    minZ: -h,
    maxZ: h,
    maxSpinRadius: Math.hypot(h, h),
    faces: {
      L: {...symmetric},
      R: {...symmetric},
      U: {...symmetric},
      D: {...symmetric},
      F: {...symmetric},
      B: {...symmetric},
      U_FB: {...symmetric},
    },
  };
}

function cloneBoundsSnapshot(b: PuzzleBoundsSnapshot): PuzzleBoundsSnapshot {
  return {
    puzzleType: b.puzzleType,
    minX: b.minX,
    maxX: b.maxX,
    minY: b.minY,
    maxY: b.maxY,
    minZ: b.minZ,
    maxZ: b.maxZ,
    maxSpinRadius: b.maxSpinRadius,
    faces: {
      L: {...b.faces.L},
      R: {...b.faces.R},
      U: {...b.faces.U},
      D: {...b.faces.D},
      F: {...b.faces.F},
      B: {...b.faces.B},
      U_FB: {...b.faces.U_FB},
    },
  };
}

/** Computes the exact cube center Y so its lowest face/block sits flush on the circular pad. */
function getCubeRestY(bounds: PuzzleBoundsSnapshot): number {
  if (
    bounds.puzzleType === 'classic' ||
    bounds.puzzleType === 'revenge' ||
    bounds.puzzleType === 'void'
  ) {
    return LAB_DIMENSIONS.CUBE_REST_Y;
  }
  return LAB_DIMENSIONS.TABLE_TOP_Y + LAB_DIMENSIONS.PAD_SURFACE_OFFSET + -bounds.minY;
}

/** Computes the mid-air hover height (slightly elevated for Mirror Cube's taller protruding blocks). */
function getCubeHoldY(bounds: PuzzleBoundsSnapshot): number {
  return bounds.puzzleType === 'mirror'
    ? LAB_DIMENSIONS.CUBE_HOLD_Y + 0.03
    : LAB_DIMENSIONS.CUBE_HOLD_Y;
}

const DOMINO_LOWER_LAYER_Y_OFFSET = -0.036;
const DOMINO_SHIFT_RETRACT = 0.044;
const REVENGE_LOWER_HALF_Y_OFFSET = -0.0525;
const REVENGE_FB_RIGHT_HALF_X_OFFSET = 0.0525;
const INNER_DETENT_PAUSE_DUR = 0.08;

/**
 * Builds the ordered physical manipulation micro-steps for any move across Classic 3x3,
 * Mirror Cube, 3x3x2 Domino Cuboid, and 4x4x4 Rubik's Revenge (outer, symmetric half-cube
 * wide `Uw/Dw/Lw/Rw/Fw/Bw`, and mechanical 2-phase wide+counter-outer inner slices `u/d/l/r/f/b`).
 */
function buildMoveSteps(
  spec: CubeMoveSpec,
  puzzleType: PuzzleType = 'classic',
): MoveSubStep[] {
  const isDomino = puzzleType === 'domino';
  const isRevenge = puzzleType === 'revenge';
  const isRevengeMultiLayer = isRevenge && spec.depth !== 'outer';
  const innerDecomp = isRevenge ? getInnerDecomposition(spec) : null;
  const twistDur = spec.isHalfTurn ? 0.44 : 0.3;

  if (spec.face === 'L' || spec.face === 'R') {
    if (innerDecomp) {
      return [
        {
          kind: 'lr_twist',
          duration: twistDur,
          isTwist: true,
          physicalMove: innerDecomp.wide,
          recordsLogicalMove: false,
        },
        {kind: 'lr_inner_pause', duration: INNER_DETENT_PAUSE_DUR},
        {
          kind: 'lr_inner_return',
          duration: twistDur,
          isTwist: true,
          physicalMove: innerDecomp.counterOuter,
          recordsLogicalMove: true,
          angleSign: spec.isHalfTurn ? -1 : 1,
        },
      ];
    }
    return [
      {kind: 'lr_twist', duration: twistDur, isTwist: true},
      {kind: 'lr_open_retract', duration: 0.14},
      {kind: 'lr_unwind', duration: spec.isHalfTurn ? 0.28 : 0.2},
      {kind: 'lr_approach_close', duration: 0.15},
    ];
  }
  if (spec.face === 'U') {
    const uToSideDur = spec.isHalfTurn ? 0.38 : 0.32;
    const needsLowerShift = isDomino || isRevengeMultiLayer;
    if (innerDecomp) {
      return [
        {kind: 'u_open_right', duration: 0.14},
        {kind: 'u_to_top', duration: 0.32},
        {kind: 'u_clamp_top', duration: 0.14},
        {kind: 'u_left_shift_down', duration: 0.24},
        {
          kind: 'u_twist',
          duration: twistDur,
          isTwist: true,
          physicalMove: innerDecomp.wide,
          recordsLogicalMove: false,
        },
        {kind: 'u_inner_pause', duration: INNER_DETENT_PAUSE_DUR},
        {
          kind: 'u_inner_return',
          duration: twistDur,
          isTwist: true,
          physicalMove: innerDecomp.counterOuter,
          recordsLogicalMove: true,
          angleSign: spec.isHalfTurn ? -1 : 1,
        },
        {kind: 'u_release_top', duration: 0.14},
        {kind: 'u_to_side', duration: 0.32},
        {kind: 'u_clamp_side', duration: 0.14},
        {kind: 'u_left_shift_up', duration: 0.24},
      ];
    }
    if (needsLowerShift) {
      // Domino & 4x4x4 wide/inner U have an equatorial cut plane at y = 0. Once Right clamps +Y,
      // Left shifts cleanly down onto the stationary bottom half so it never clips the rotating
      // upper half, then returns to y = 0 after Right reclamps +X.
      return [
        {kind: 'u_open_right', duration: 0.14},
        {kind: 'u_to_top', duration: 0.32},
        {kind: 'u_clamp_top', duration: 0.14},
        {kind: 'u_left_shift_down', duration: 0.24},
        {kind: 'u_twist', duration: twistDur, isTwist: true},
        {kind: 'u_release_top', duration: 0.14},
        {kind: 'u_to_side', duration: uToSideDur},
        {kind: 'u_clamp_side', duration: 0.14},
        {kind: 'u_left_shift_up', duration: 0.24},
      ];
    }
    return [
      {kind: 'u_open_right', duration: 0.14},
      {kind: 'u_to_top', duration: 0.32},
      {kind: 'u_clamp_top', duration: 0.14},
      {kind: 'u_twist', duration: twistDur, isTwist: true},
      {kind: 'u_release_top', duration: 0.14},
      {kind: 'u_to_side', duration: uToSideDur},
      {kind: 'u_clamp_side', duration: 0.14},
    ];
  }
  if (spec.face === 'D') {
    const dToSideDur = spec.isHalfTurn ? 0.38 : 0.32;
    const needsLowerShift = isDomino || isRevengeMultiLayer;
    if (innerDecomp) {
      return [
        {kind: 'd_flip_cube', duration: 0.34},
        {kind: 'd_open_right', duration: 0.14},
        {kind: 'd_to_top', duration: 0.32},
        {kind: 'd_clamp_top', duration: 0.14},
        {kind: 'd_left_shift_down', duration: 0.24},
        {
          kind: 'd_twist',
          duration: twistDur,
          isTwist: true,
          physicalMove: innerDecomp.wide,
          recordsLogicalMove: false,
        },
        {kind: 'd_inner_pause', duration: INNER_DETENT_PAUSE_DUR},
        {
          kind: 'd_inner_return',
          duration: twistDur,
          isTwist: true,
          physicalMove: innerDecomp.counterOuter,
          recordsLogicalMove: true,
          angleSign: spec.isHalfTurn ? -1 : 1,
        },
        {kind: 'd_release_top', duration: 0.14},
        {kind: 'd_to_side', duration: 0.32},
        {kind: 'd_clamp_side', duration: 0.14},
        {kind: 'd_left_shift_up', duration: 0.24},
        {kind: 'd_unflip_cube', duration: 0.34},
      ];
    }
    if (needsLowerShift) {
      return [
        {kind: 'd_flip_cube', duration: 0.34},
        {kind: 'd_open_right', duration: 0.14},
        {kind: 'd_to_top', duration: 0.32},
        {kind: 'd_clamp_top', duration: 0.14},
        {kind: 'd_left_shift_down', duration: 0.24},
        {kind: 'd_twist', duration: twistDur, isTwist: true},
        {kind: 'd_release_top', duration: 0.14},
        {kind: 'd_to_side', duration: dToSideDur},
        {kind: 'd_clamp_side', duration: 0.14},
        {kind: 'd_left_shift_up', duration: 0.24},
        {kind: 'd_unflip_cube', duration: 0.34},
      ];
    }
    return [
      {kind: 'd_flip_cube', duration: 0.34},
      {kind: 'd_open_right', duration: 0.14},
      {kind: 'd_to_top', duration: 0.32},
      {kind: 'd_clamp_top', duration: 0.14},
      {kind: 'd_twist', duration: twistDur, isTwist: true},
      {kind: 'd_release_top', duration: 0.14},
      {kind: 'd_to_side', duration: dToSideDur},
      {kind: 'd_clamp_side', duration: 0.14},
      {kind: 'd_unflip_cube', duration: 0.34},
    ];
  }
  // F / F' / F2, Fw / Fw' / Fw2, f / f' / f2 and B / B' / B2, Bw / Bw' / Bw2, b / b' / b2:
  if (innerDecomp) {
    return [
      {kind: 'fb_open_right', duration: 0.13},
      {kind: 'fb_right_to_top', duration: 0.3},
      {kind: 'fb_clamp_top', duration: 0.13},
      {kind: 'fb_open_retract_left', duration: 0.15},
      {kind: 'fb_present_cube', duration: 0.26},
      {kind: 'fb_advance_clamp_left', duration: 0.15},
      {kind: 'fb_right_release_top_unwind', duration: 0.13},
      {kind: 'fb_right_unwind_top', duration: 0.18},
      {kind: 'fb_right_reclamp_top', duration: 0.13},
      {
        kind: 'fb_twist',
        duration: twistDur,
        isTwist: true,
        physicalMove: innerDecomp.wide,
        recordsLogicalMove: false,
      },
      {kind: 'fb_inner_pause', duration: INNER_DETENT_PAUSE_DUR},
      {
        kind: 'fb_inner_return',
        duration: twistDur,
        isTwist: true,
        physicalMove: innerDecomp.counterOuter,
        recordsLogicalMove: true,
        angleSign: spec.isHalfTurn ? -1 : 1,
      },
      {kind: 'fb_right_recenter_top', duration: 0.24},
      {kind: 'fb_open_retract_left_post', duration: 0.15},
      {kind: 'fb_restore_cube', duration: 0.26},
      {kind: 'fb_advance_reclamp_left', duration: 0.15},
      {kind: 'fb_release_top', duration: 0.13},
      {kind: 'fb_right_to_side', duration: 0.3},
      {kind: 'fb_reclamp_right', duration: 0.13},
    ];
  }
  if (isRevengeMultiLayer) {
    return [
      {kind: 'fb_open_right', duration: 0.13},
      {kind: 'fb_right_to_top', duration: 0.3},
      {kind: 'fb_clamp_top', duration: 0.13},
      {kind: 'fb_open_retract_left', duration: 0.15},
      {kind: 'fb_present_cube', duration: 0.26},
      {kind: 'fb_advance_clamp_left', duration: 0.15},
      {kind: 'fb_right_release_top_unwind', duration: 0.13},
      {kind: 'fb_right_unwind_top', duration: 0.18},
      {kind: 'fb_right_reclamp_top', duration: 0.13},
      {kind: 'fb_twist', duration: twistDur, isTwist: true},
      {kind: 'fb_right_recenter_top', duration: 0.24},
      {kind: 'fb_open_retract_left_post', duration: 0.15},
      {kind: 'fb_unwind_left_clear', duration: spec.isHalfTurn ? 0.26 : 0.16},
      {kind: 'fb_restore_cube', duration: 0.26},
      {kind: 'fb_advance_reclamp_left', duration: 0.15},
      {kind: 'fb_release_top', duration: 0.13},
      {kind: 'fb_right_to_side', duration: 0.3},
      {kind: 'fb_reclamp_right', duration: 0.13},
    ];
  }
  return [
    {kind: 'fb_open_right', duration: 0.13},
    {kind: 'fb_right_to_top', duration: 0.3},
    {kind: 'fb_clamp_top', duration: 0.13},
    {kind: 'fb_open_retract_left', duration: 0.15},
    {kind: 'fb_present_cube', duration: 0.26},
    {kind: 'fb_advance_clamp_left', duration: 0.15},
    {kind: 'fb_right_release_top_unwind', duration: 0.13},
    {kind: 'fb_right_unwind_top', duration: 0.18},
    {kind: 'fb_right_reclamp_top', duration: 0.13},
    {kind: 'fb_twist', duration: twistDur, isTwist: true},
    {kind: 'fb_open_retract_left_post', duration: 0.15},
    {kind: 'fb_unwind_left_clear', duration: spec.isHalfTurn ? 0.26 : 0.16},
    {kind: 'fb_restore_cube', duration: 0.26},
    {kind: 'fb_advance_reclamp_left', duration: 0.15},
    {kind: 'fb_release_top', duration: 0.13},
    {kind: 'fb_right_to_side', duration: 0.3},
    {kind: 'fb_reclamp_right', duration: 0.13},
  ];
}

/** Computes dynamic waypoints tailored to the live puzzle's measured outer surface extents. */
function makeDynamicWaypoints(
  preBounds: PuzzleBoundsSnapshot,
  curBounds: PuzzleBoundsSnapshot,
) {
  const z = LAB_DIMENSIONS.TABLE_CENTER_Z;
  const isMirror = curBounds.puzzleType === 'mirror';
  const isDomino = curBounds.puzzleType === 'domino';
  const restY = getCubeRestY(curBounds);
  const holdY = getCubeHoldY(curBounds);

  const preL = preBounds.faces.L;
  const preR = preBounds.faces.R;
  const curL = curBounds.faces.L;
  const curR = curBounds.faces.R;

  const standbyX = isMirror ? 0.34 : 0.32;
  const leftStandby: Vec3 = {x: -standbyX, y: restY + 0.265, z: z - 0.035};
  const rightStandby: Vec3 = {x: standbyX, y: restY + 0.265, z: z - 0.035};

  // Wide flanking Lab Standby Pose for unobstructed Manual Mode interaction
  const leftManualStandby: Vec3 = {x: -0.435, y: restY + 0.305, z: z - 0.14};
  const rightManualStandby: Vec3 = {x: 0.435, y: restY + 0.305, z: z - 0.14};

  const ctrl1X = isMirror ? 0.315 : 0.295;
  const ctrl2X = isMirror
    ? Math.max(0.265, Math.max(curL.faceNormal, curR.faceNormal) + 0.12)
    : 0.225;
  const leftCtrl1: Vec3 = {x: -ctrl1X, y: restY + 0.28, z: z - 0.012};
  const leftCtrl2: Vec3 = {x: -ctrl2X, y: restY + 0.095, z};
  const rightCtrl1: Vec3 = {x: ctrl1X, y: restY + 0.28, z: z - 0.012};
  const rightCtrl2: Vec3 = {x: ctrl2X, y: restY + 0.095, z};

  const preClampGap = isMirror ? 0.062 : 0.058;
  const leftPreClamp: Vec3 = {x: -(curL.faceNormal + preClampGap), y: restY, z};
  const rightPreClamp: Vec3 = {x: curR.faceNormal + preClampGap, y: restY, z};

  const leftClampRest: Vec3 = {x: -curL.stripNormal, y: restY, z};
  const rightClampRest: Vec3 = {x: curR.stripNormal, y: restY, z};

  const leftClampHoldPre: Vec3 = {x: -preL.stripNormal, y: holdY, z};
  const rightClampHoldPre: Vec3 = {x: preR.stripNormal, y: holdY, z};
  const leftClampHoldCur: Vec3 = {x: -curL.stripNormal, y: holdY, z};
  const rightClampHoldCur: Vec3 = {x: curR.stripNormal, y: holdY, z};

  const lrUnwindRetract = isMirror ? 0.068 : 0.062;
  const maxLFace = Math.max(preL.faceNormal, curL.faceNormal);
  const maxRFace = Math.max(preR.faceNormal, curR.faceNormal);
  const leftUnwindClear: Vec3 = {x: -(maxLFace + lrUnwindRetract), y: holdY, z};
  const rightUnwindClear: Vec3 = {x: maxRFace + lrUnwindRetract, y: holdY, z};

  const sideRetract = isMirror ? 0.092 : 0.088;
  const rightSideClearPre: Vec3 = {x: preR.faceNormal + sideRetract, y: holdY, z};
  const rightSideClearCur: Vec3 = {x: curR.faceNormal + sideRetract, y: holdY, z};

  // Overhead (U/D/F/B) cube shift position: keeps Right arm strictly inside IK envelope
  // and keeps Domino 180-degree jaw sweeps well above the tabletop!
  const cubeTopPos: Vec3 = isMirror
    ? {x: 0.13, y: 1.12, z}
    : isDomino
      ? {x: 0.09, y: 1.14, z}
      : {x: 0.09, y: 1.13, z};

  const maxUFace = Math.max(preBounds.faces.U.faceNormal, curBounds.faces.U.faceNormal);
  const maxDFace = Math.max(preBounds.faces.D.faceNormal, curBounds.faces.D.faceNormal);

  const topClearGap = isMirror ? 0.084 : 0.082;
  const rightTopContactU: Vec3 = {
    x: cubeTopPos.x,
    y: cubeTopPos.y + preBounds.faces.U.stripNormal,
    z,
  };
  const rightTopContactUFB: Vec3 = {
    x: cubeTopPos.x,
    y: cubeTopPos.y + curBounds.faces.U_FB.stripNormal,
    z,
  };
  const rightTopClearU: Vec3 = {
    x: cubeTopPos.x,
    y: cubeTopPos.y + maxUFace + topClearGap,
    z,
  };

  const rightTopContactD: Vec3 = {
    x: cubeTopPos.x,
    y: cubeTopPos.y + preBounds.faces.D.stripNormal,
    z,
  };
  const rightTopClearD: Vec3 = {
    x: cubeTopPos.x,
    y: cubeTopPos.y + maxDFace + topClearGap,
    z,
  };

  const arcTopY = Math.max(rightTopClearU.y, rightTopClearD.y);
  const rightTopArc1: Vec3 = isMirror
    ? {
        x: Math.max(0.35, Math.max(rightSideClearPre.x, rightSideClearCur.x) + 0.12),
        y: Math.max(1.36, arcTopY - 0.01),
        z,
      }
    : {x: 0.34, y: 1.34, z};
  const rightTopArc2: Vec3 = isMirror
    ? {
        x: Math.max(0.3, cubeTopPos.x + 0.18),
        y: Math.max(1.42, arcTopY + 0.04),
        z,
      }
    : {x: 0.28, y: 1.42, z};

  // Wide diagonal + opposing-rail clearance for Left arm during F/B whole-cube 90deg yaw
  const maxSpinR = Math.max(preBounds.maxSpinRadius, curBounds.maxSpinRadius);
  const leftSpinClearDist = isMirror
    ? Math.max(maxSpinR, 0.195) + 0.06
    : LAB_DIMENSIONS.CUBE_OUTER_HALF + 0.125;

  return {
    restY,
    holdY,
    leftStandby,
    rightStandby,
    leftManualStandby,
    rightManualStandby,
    leftCtrl1,
    leftCtrl2,
    rightCtrl1,
    rightCtrl2,
    leftPreClamp,
    rightPreClamp,
    leftClampRest,
    rightClampRest,
    leftClampHoldPre,
    rightClampHoldPre,
    leftClampHoldCur,
    rightClampHoldCur,
    leftUnwindClear,
    rightUnwindClear,
    rightSideClearPre,
    rightSideClearCur,
    cubeTopPos,
    rightTopContactU,
    rightTopContactUFB,
    rightTopClearU,
    rightTopContactD,
    rightTopClearD,
    rightTopArc1,
    rightTopArc2,
    leftSpinClearDist,
  };
}

/**
 * Pure, framework-agnostic robotics choreography state machine.
 * Handles Pick Up / Put Down, Indefinite Continuous Scrambling, Deterministic Auto-Solve,
 * Dynamic Mirror Cube Gripper Adaptation, and Smooth Puzzle Switching.
 */
export class RoboticsChoreography {
  private state: MachineState = 'STANDBY';
  private phaseElapsed = 0;
  private totalTime = 0;
  private readonly durations: ChoreographyDurations;
  private readonly listeners = new Set<(snapshot: MachineSnapshot) => void>();

  // Active Puzzle Mode & Live Surface Bounds (adapted dynamically for Mirror Cube)
  private puzzleType: PuzzleType = 'classic';
  private activeBounds: PuzzleBoundsSnapshot = createClassicBoundsSnapshot();
  private twistStartBounds: PuzzleBoundsSnapshot = createClassicBoundsSnapshot();
  private pendingPuzzleSwap: PuzzleType | null = null;
  private swapTargetPuzzle: PuzzleType | null = null;
  private swapCommitted = false;

  // Indefinite Continuous Scramble + Deterministic Auto-Solve Queue State
  private readonly scrambleGenerator: ContinuousScrambleGenerator;
  private continuousScrambleActive = false;
  private pendingContinuousScramble = false;
  private stopScrambleRequested = false;

  private moveQueue: CubeMoveNotation[] = [];
  private pendingMoveQueue: CubeMoveNotation[] | null = null;
  private pendingSolveQueue: CubeMoveNotation[] | null = null;
  private currentMoveIndex = 0;
  private currentMoveSpec: CubeMoveSpec | null = null;
  private currentSteps: MoveSubStep[] = [];
  private currentStepIndex = 0;
  private stepElapsed = 0;
  private turnIdCounter = 0;
  private currentTurnId = 0;
  private physicalTurnIdCounter = 0;
  private activePhysicalTurnId = 0;
  private scrambledFlag = false;
  private justSolvedFlag = false;
  private totalCommittedMoves = 0;
  private solveTotalMoves = 0;
  private speedMultiplier: MotionSpeed = 1;
  private pendingClearHistory = false;
  private computingSolve = false;
  private showComputingStatus = false;

  // Interactive Manual Mode & Seamless Robot Handoff state
  private interactionMode: InteractionMode = 'robot';
  private pendingManualMode = false;
  private manualPoseBlend = 0; // 0 = standard robot standby, 1 = wide flanking Lab Standby
  private manualTwisting = false;
  private canUndoManualFlag = false;
  private returnToPedestalAfterSolve = false;

  // Live Robotics Telemetry snapshot (updated by AnimationController)
  private telemetry: TelemetrySnapshot = {
    puzzleLabel: 'Classic 3x3',
    activeMoveNotation: '—',
    tps: 0,
    solveTimerSec: 0,
    movesCompleted: 0,
    movesRemaining: 0,
    bestSolveSec: null,
  };

  // Scratch vectors to prevent GC allocations during 60fps evaluation
  private readonly _leftPos: Vec3 = {x: 0, y: 0, z: 0};
  private readonly _rightPos: Vec3 = {x: 0, y: 0, z: 0};
  private readonly _cubePos: Vec3 = {
    x: 0,
    y: LAB_DIMENSIONS.CUBE_REST_Y,
    z: LAB_DIMENSIONS.TABLE_CENTER_Z,
  };

  constructor(
    durations: Partial<ChoreographyDurations> = {},
    rng: () => number = Math.random,
  ) {
    this.durations = {...DEFAULT_DURATIONS, ...durations};
    this.scrambleGenerator = new ContinuousScrambleGenerator(rng);
  }

  getState(): MachineState {
    return this.state;
  }

  getPuzzleType(): PuzzleType {
    return this.puzzleType;
  }

  /**
   * Synchronizes live measured outer surface bounds from `RubiksCube.getBoundsSnapshot()`
   * so approach standoffs, resting height, and jaw carriages stay dead-flush on Mirror Cube blocks.
   */
  syncPuzzleBounds(bounds: PuzzleBoundsSnapshot): void {
    this.activeBounds = cloneBoundsSnapshot(bounds);
    this.puzzleType = bounds.puzzleType;
    if (this.state === 'STANDBY' || this.state === 'HOLDING') {
      this.twistStartBounds = cloneBoundsSnapshot(bounds);
    }
  }

  isBusy(): boolean {
    return isMachineBusy(this.state) || this.computingSolve;
  }

  isComputingSolve(): boolean {
    return this.computingSolve;
  }

  /**
   * Locks action controls cleanly while an asynchronous optimal solver job is running.
   * `showStatus` is delayed (> 50ms) so fast solves feel instantaneous without HUD flicker.
   */
  setComputingSolve(computing: boolean, showStatus = false): void {
    const nextShow = computing && showStatus;
    if (
      this.computingSolve === computing &&
      this.showComputingStatus === nextShow
    ) {
      return;
    }
    this.computingSolve = computing;
    this.showComputingStatus = nextShow;
    this.notify();
  }

  isHolding(): boolean {
    return this.state === 'HOLDING';
  }

  isScrambled(): boolean {
    return this.scrambledFlag;
  }

  getSpeedMultiplier(): MotionSpeed {
    return this.speedMultiplier;
  }

  /**
   * Adjusts choreography playback speed live across Overclock range [0.25x, 4.0x]
   * even mid-scramble or mid-solve without disrupting easing or zero-drift snapping.
   */
  setSpeedMultiplier(speed: MotionSpeed): void {
    const clamped = Math.round(Math.max(0.25, Math.min(4.0, speed)) * 100) / 100;
    if (this.speedMultiplier === clamped) return;
    this.speedMultiplier = clamped;
    this.notify();
  }

  getInteractionMode(): InteractionMode {
    return this.interactionMode;
  }

  /**
   * Switches between `'robot'` and `'manual'` mode cleanly:
   * - Entering Manual Mode while HOLDING smoothly puts the cube down first, then retracts
   *   both robotic arms wide to the flanking Lab Standby Pose.
   * - Entering Manual Mode while STANDBY immediately glides arms wide open to Lab Standby.
   */
  setInteractionMode(mode: InteractionMode): boolean {
    if (this.computingSolve) return false;
    if (mode === this.interactionMode && !this.pendingManualMode) {
      return true;
    }
    if (mode === 'manual') {
      if (this.state === 'HOLDING') {
        this.pendingManualMode = true;
        this.pendingMoveQueue = null;
        this.pendingContinuousScramble = false;
        this.pendingSolveQueue = null;
        this.pendingPuzzleSwap = null;
        this.transitionTo('LOWERING');
        return true;
      }
      if (this.state === 'STANDBY') {
        this.interactionMode = 'manual';
        this.pendingManualMode = false;
        this.notify();
        return true;
      }
      return false;
    }

    // Returning to Robot Mode
    this.pendingManualMode = false;
    if (this.interactionMode !== 'robot') {
      this.interactionMode = 'robot';
      this.notify();
    }
    return true;
  }

  /** Updates manual twist status, undo availability, and scramble state from AnimationController. */
  syncManualState(options: {
    moveHistoryCount: number;
    isSolved: boolean;
    isTwisting: boolean;
    canUndo: boolean;
  }): void {
    this.totalCommittedMoves = options.moveHistoryCount;
    this.scrambledFlag = !options.isSolved && options.moveHistoryCount > 0;
    if (options.isSolved && options.moveHistoryCount === 0) {
      this.justSolvedFlag = false;
    } else if (options.isSolved) {
      this.justSolvedFlag = true;
      this.scrambledFlag = false;
    } else {
      this.justSolvedFlag = false;
    }
    this.manualTwisting = options.isTwisting;
    this.canUndoManualFlag = options.canUndo;
    this.notify();
  }

  /** Updates live telemetry fields surfaced in the HUD strip. */
  setTelemetry(next: TelemetrySnapshot, notifyListeners = false): void {
    this.telemetry = {...next};
    if (notifyListeners) {
      this.notify();
    }
  }

  /** Checks whether the cube is currently held in neutral mid-air ready for moves. */
  canPerformCubeMove(): boolean {
    return this.state === 'HOLDING';
  }

  /**
   * Switches between all 5 puzzle variants cleanly:
   * - Ignored while any animation, scramble, solve, swap, or manual twist is running.
   * - If currently in `HOLDING`, smoothly executes Put Down Cube first, then swaps on the pad.
   * - If in `STANDBY`, smoothly animates the swap directly on the resting pad.
   */
  requestPuzzleSwitch(target: PuzzleType): boolean {
    if (
      isMachineBusy(this.state) ||
      this.manualTwisting ||
      target === this.puzzleType
    ) {
      return false;
    }
    this.computingSolve = false;
    this.showComputingStatus = false;
    this.pendingMoveQueue = null;
    this.pendingContinuousScramble = false;
    this.pendingSolveQueue = null;
    this.pendingManualMode = false;
    this.returnToPedestalAfterSolve = false;

    if (this.state === 'HOLDING') {
      this.pendingPuzzleSwap = target;
      this.transitionTo('LOWERING');
      return true;
    }
    if (this.state === 'STANDBY') {
      this.startSwapTo(target);
      return true;
    }
    return false;
  }

  private startSwapTo(target: PuzzleType, carryElapsed = 0): void {
    this.pendingPuzzleSwap = null;
    this.swapTargetPuzzle = target;
    this.swapCommitted = false;
    this.transitionTo('SWAPPING', carryElapsed);
  }

  getSnapshot(): MachineSnapshot {
    const duration = this.getPhaseDuration(this.state);
    const phaseProgress = duration > 0 ? clamp01(this.phaseElapsed / duration) : 1;
    const holdingOrLowering =
      this.state === 'HOLDING' ||
      this.state === 'LOWERING' ||
      this.state === 'RELEASING' ||
      this.state === 'RETURNING';

    let primaryButtonLabel = 'Pick Up Cube';
    if (
      this.state === 'HOLDING' ||
      this.state === 'SCRAMBLING' ||
      this.state === 'SOLVING' ||
      this.state === 'CELEBRATING'
    ) {
      primaryButtonLabel = 'Put Down Cube';
    } else if (
      this.state === 'APPROACHING' ||
      this.state === 'GRIPPING' ||
      this.state === 'LIFTING'
    ) {
      primaryButtonLabel = 'Picking Up...';
    } else if (holdingOrLowering) {
      primaryButtonLabel = 'Putting Down...';
    } else if (this.state === 'SWAPPING') {
      primaryButtonLabel = 'Swapping...';
    }

    const isScrambling = this.state === 'SCRAMBLING';
    const isStoppingScramble = isScrambling && this.stopScrambleRequested;
    const isSolving = this.state === 'SOLVING';
    const isCelebrating = this.state === 'CELEBRATING';
    const isComputingSolve = this.computingSolve;
    const showComputingStatus = this.computingSolve && this.showComputingStatus;
    const isAutoLiftingToScramble =
      (this.pendingContinuousScramble || this.pendingMoveQueue !== null) &&
      isMachineBusy(this.state) &&
      !isScrambling;
    const isAutoLiftingToSolve =
      this.pendingSolveQueue !== null && isMachineBusy(this.state) && !isSolving;

    let scrambleProgress: ScrambleProgress | null = null;
    let solveProgress: SolveProgress | null = null;
    let statusLabel = MACHINE_STATUS_LABELS[this.state];
    let scrambleButtonLabel = 'Scramble';
    let scrambleButtonMode: ScrambleButtonMode = 'start';
    let scrambleButtonDisabled = this.isBusy();

    const isSolvedBadge =
      isCelebrating || (this.justSolvedFlag && !this.scrambledFlag);

    let solveButtonLabel = 'Auto-Solve';
    let solveButtonDisabled =
      this.isBusy() || !this.scrambledFlag || this.totalCommittedMoves === 0;

    const puzzleBadge =
      this.puzzleType === 'mirror'
        ? 'MIRROR'
        : this.puzzleType === 'domino'
          ? '3x3x2'
          : this.puzzleType === 'revenge'
            ? '4x4x4'
            : this.puzzleType === 'void'
              ? 'VOID'
              : null;
    const puzzleStandbyName =
      this.puzzleType === 'mirror'
        ? 'MIRROR CUBE'
        : this.puzzleType === 'domino'
          ? '3x3x2 DOMINO'
          : this.puzzleType === 'revenge'
            ? '4x4x4 REVENGE'
            : this.puzzleType === 'void'
              ? 'VOID CUBE'
              : null;

    if (isComputingSolve) {
      if (showComputingStatus) {
        statusLabel = 'COMPUTING OPTIMAL SOLVE...';
      }
      solveButtonLabel = 'Solving...';
      solveButtonDisabled = true;
      scrambleButtonDisabled = true;
    } else if (isScrambling && this.currentMoveSpec) {
      const moveNumber = this.currentTurnId;
      scrambleProgress = {
        moveNumber,
        currentMove: this.currentMoveSpec.notation,
        isStopping: isStoppingScramble,
      };
      if (isStoppingScramble) {
        statusLabel = `STOPPING... • Move ${moveNumber} (${this.currentMoveSpec.notation})`;
        scrambleButtonLabel = 'Stopping...';
        scrambleButtonMode = 'busy';
        scrambleButtonDisabled = true;
        solveButtonDisabled = true;
      } else {
        statusLabel = `SCRAMBLING • Move ${moveNumber} (${this.currentMoveSpec.notation})`;
        scrambleButtonLabel = 'Stop Scramble';
        scrambleButtonMode = 'stop';
        scrambleButtonDisabled = false;
        // Allow clicking Auto-Solve mid-scramble (In-Flight Move Guard finishes current turn first)
        solveButtonDisabled = false;
      }
    } else if (isSolving && this.currentMoveSpec) {
      const currentMoveNumber = Math.min(
        this.solveTotalMoves,
        this.currentMoveIndex + 1,
      );
      const remainingMoves = Math.max(
        1,
        this.moveQueue.length - this.currentMoveIndex,
      );
      solveProgress = {
        currentMoveNumber,
        remainingMoves,
        totalMoves: this.solveTotalMoves,
        currentMove: this.currentMoveSpec.notation,
      };
      statusLabel = `SOLVING • Move ${currentMoveNumber} / ${this.solveTotalMoves} (${this.currentMoveSpec.notation})`;
      solveButtonLabel = 'Solving...';
      solveButtonDisabled = true;
    } else if (isCelebrating) {
      statusLabel = puzzleBadge ? `SOLVED ✓ • ${puzzleBadge}` : 'SOLVED ✓';
      solveButtonLabel = 'Solved';
      solveButtonDisabled = true;
    } else if (this.state === 'SWAPPING') {
      const target = this.swapTargetPuzzle ?? this.puzzleType;
      const targetName =
        target === 'mirror'
          ? 'MIRROR CUBE'
          : target === 'domino'
            ? '3x3x2 DOMINO'
            : target === 'revenge'
              ? '4x4x4 REVENGE'
              : target === 'void'
                ? 'VOID CUBE'
                : 'CLASSIC 3x3';
      statusLabel = `SWAPPING • ${targetName}`;
    } else if (isAutoLiftingToSolve) {
      solveButtonLabel = 'Lifting...';
      solveButtonDisabled = true;
    } else if (this.state === 'HOLDING' && this.scrambledFlag) {
      statusLabel = puzzleBadge
        ? `HOLDING — SCRAMBLED • ${puzzleBadge}`
        : 'HOLDING — SCRAMBLED';
      scrambleButtonLabel = 'Scramble';
      scrambleButtonMode = 'start';
      scrambleButtonDisabled = false;
    } else if (this.state === 'HOLDING' && this.justSolvedFlag) {
      statusLabel = puzzleBadge
        ? `HOLDING — SOLVED ✓ • ${puzzleBadge}`
        : 'HOLDING — SOLVED ✓';
      solveButtonLabel = 'Solved';
      solveButtonDisabled = true;
    } else if (this.state === 'HOLDING' && puzzleBadge) {
      statusLabel = `HOLDING — READY • ${puzzleBadge}`;
    } else if (this.state === 'STANDBY') {
      if (this.interactionMode === 'manual') {
        statusLabel = this.scrambledFlag
          ? `MANUAL — SCRAMBLED (${this.totalCommittedMoves})`
          : puzzleStandbyName
            ? `MANUAL • ${puzzleStandbyName}`
            : 'MANUAL MODE';
        if (this.scrambledFlag && !this.manualTwisting) {
          solveButtonLabel = 'Hand to Robot';
        }
      } else if (puzzleStandbyName) {
        statusLabel = `STANDBY • ${puzzleStandbyName}`;
      }
      if (this.justSolvedFlag && !this.scrambledFlag) {
        solveButtonLabel = 'Solved';
        solveButtonDisabled = true;
      }
    } else if (isAutoLiftingToScramble) {
      scrambleButtonLabel = 'Lifting...';
      scrambleButtonMode = 'busy';
      scrambleButtonDisabled = true;
    }

    if (this.manualTwisting) {
      solveButtonDisabled = true;
      scrambleButtonDisabled = true;
    }

    return {
      state: this.state,
      puzzleType: this.puzzleType,
      interactionMode: this.interactionMode,
      statusLabel,
      ledMode: isComputingSolve ? 'solving' : getArmLedMode(this.state),
      isBusy: this.isBusy() || this.manualTwisting,
      isHolding: this.isHolding(),
      isScrambled: this.scrambledFlag,
      isScrambling,
      isStoppingScramble,
      isSolving,
      isComputingSolve,
      showComputingStatus,
      isSolvedBadge,
      isManualTwisting: this.manualTwisting,
      canUndoManual:
        this.canUndoManualFlag &&
        this.state === 'STANDBY' &&
        !this.isBusy() &&
        !this.manualTwisting,
      primaryButtonLabel,
      primaryButtonDisabled: this.isBusy() || this.manualTwisting,
      scrambleButtonLabel,
      scrambleButtonMode,
      scrambleButtonDisabled,
      solveButtonLabel,
      solveButtonDisabled,
      puzzleSwitcherDisabled: isMachineBusy(this.state) || this.manualTwisting,
      speedMultiplier: this.speedMultiplier,
      phaseProgress,
      scrambleProgress,
      solveProgress,
      moveHistoryCount: this.totalCommittedMoves,
      telemetry: {...this.telemetry},
    };
  }

  subscribe(listener: (snapshot: MachineSnapshot) => void): () => void {
    this.listeners.add(listener);
    listener(this.getSnapshot());
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Triggers Pick Up when in STANDBY, or Put Down when in HOLDING.
   * Cleanly ignored while any animation, scramble, solve, or swap is mid-flight.
   */
  triggerPrimaryAction(): boolean {
    if (this.computingSolve || this.manualTwisting) return false;
    if (this.state === 'STANDBY') {
      this.interactionMode = 'robot';
      this.pendingManualMode = false;
      this.returnToPedestalAfterSolve = false;
      this.pendingMoveQueue = null;
      this.pendingContinuousScramble = false;
      this.pendingSolveQueue = null;
      this.pendingPuzzleSwap = null;
      this.transitionTo('APPROACHING');
      return true;
    }
    if (this.state === 'HOLDING') {
      this.pendingManualMode = false;
      this.returnToPedestalAfterSolve = false;
      this.pendingMoveQueue = null;
      this.pendingContinuousScramble = false;
      this.pendingSolveQueue = null;
      this.pendingPuzzleSwap = null;
      this.transitionTo('LOWERING');
      return true;
    }
    return false;
  }

  /**
   * Toggle control for the "Scramble" ↔ "Stop Scramble" button:
   * - In STANDBY: auto-lifts the cube and starts indefinite continuous scrambling.
   * - In HOLDING: immediately starts (or resumes) indefinite continuous scrambling without resetting history.
   * - In SCRAMBLING: requests a graceful stop after the current 90-degree turn and neutral regrip finish.
   */
  toggleScramble(): boolean {
    if (this.state === 'SCRAMBLING') {
      return this.requestStopScramble();
    }
    if (this.isBusy() || this.manualTwisting) return false;

    if (this.state === 'STANDBY') {
      this.interactionMode = 'robot';
      this.pendingManualMode = false;
      this.returnToPedestalAfterSolve = false;
      this.pendingMoveQueue = null;
      this.pendingSolveQueue = null;
      this.pendingPuzzleSwap = null;
      this.pendingContinuousScramble = true;
      this.justSolvedFlag = false;
      this.transitionTo('APPROACHING');
      return true;
    }
    if (this.state === 'HOLDING') {
      this.returnToPedestalAfterSolve = false;
      this.startContinuousScramble();
      return true;
    }
    return false;
  }

  /**
   * Requests a graceful stop of the active scramble.
   * Never cuts off a face twist mid-rotation — finishes the active move, snaps cubies
   * cleanly to grid, returns grippers to neutral left/right hold, then exits to HOLDING.
   */
  requestStopScramble(): boolean {
    if (this.state !== 'SCRAMBLING' || this.stopScrambleRequested) {
      return false;
    }
    this.stopScrambleRequested = true;
    this.notify();
    return true;
  }

  /**
   * Starts either indefinite continuous scrambling (when no customSequence is passed)
   * or an explicit deterministic move queue.
   */
  triggerScramble(customSequence?: CubeMoveNotation[]): boolean {
    if (this.isBusy()) return false;

    if (!customSequence || customSequence.length === 0) {
      return this.toggleScramble();
    }

    const sequence = [...customSequence];
    if (this.state === 'STANDBY') {
      this.pendingContinuousScramble = false;
      this.pendingSolveQueue = null;
      this.pendingPuzzleSwap = null;
      this.pendingMoveQueue = sequence;
      this.justSolvedFlag = false;
      this.transitionTo('APPROACHING');
      return true;
    }
    if (this.state === 'HOLDING') {
      this.startMoveSequence(sequence);
      return true;
    }
    return false;
  }

  /**
   * Computes a mathematically exact, optimized solution from accumulated `moveHistory`
   * and executes it through the synchronized dual-arm manipulation engine.
   * Automatically lifts the cube first if currently resting in STANDBY.
   */
  triggerAutoSolve(moveHistory: readonly CubeMoveNotation[]): boolean {
    if (this.isBusy() || moveHistory.length === 0) {
      return false;
    }

    const solution = computeOptimizedSolution(moveHistory, this.puzzleType);
    return this.startPrecomputedSolve(solution);
  }

  /**
   * Executes a precomputed, virtually verified optimal solution sequence
   * (automatically lifting first if in STANDBY, or reporting solved immediately
   * with zero arm motion when `solution.length === 0`).
   */
  startPrecomputedSolve(
    solution: readonly CubeMoveNotation[],
    options?: {returnToPedestal?: boolean},
  ): boolean {
    this.computingSolve = false;
    this.showComputingStatus = false;

    if (isMachineBusy(this.state)) {
      this.notify();
      return false;
    }

    if (solution.length === 0) {
      this.scrambledFlag = false;
      this.justSolvedFlag = true;
      this.totalCommittedMoves = 0;
      this.solveTotalMoves = 0;
      this.pendingClearHistory = true;
      this.returnToPedestalAfterSolve = false;
      this.notify();
      return true;
    }

    const queue = [...solution];
    this.returnToPedestalAfterSolve = options?.returnToPedestal === true;
    if (this.state === 'STANDBY') {
      this.interactionMode = 'robot';
      this.pendingManualMode = false;
      this.pendingContinuousScramble = false;
      this.pendingMoveQueue = null;
      this.pendingPuzzleSwap = null;
      this.pendingSolveQueue = queue;
      this.transitionTo('APPROACHING');
      return true;
    }
    if (this.state === 'HOLDING') {
      this.startSolveSequence(queue);
      return true;
    }
    return false;
  }

  /** Advances choreography by `dt` seconds and returns the current pose frame. */
  step(dt: number): ChoreographyFrame {
    const safeDt = Math.max(0, Math.min(dt, 0.25));
    this.totalTime += safeDt;

    // Smoothly glide arms between standard STANDBY and wide flanking Manual Lab Standby
    const targetManualBlend =
      this.state === 'STANDBY' || this.state === 'SWAPPING'
        ? this.interactionMode === 'manual'
          ? 1
          : 0
        : 0;
    const blendRate = 2.4; // ~0.42s smooth glide
    if (this.manualPoseBlend < targetManualBlend) {
      this.manualPoseBlend = Math.min(
        targetManualBlend,
        this.manualPoseBlend + safeDt * blendRate,
      );
    } else if (this.manualPoseBlend > targetManualBlend) {
      this.manualPoseBlend = Math.max(
        targetManualBlend,
        this.manualPoseBlend - safeDt * blendRate,
      );
    }

    const scaledDt = safeDt * this.speedMultiplier;
    const committedMoves: CubeMoveNotation[] = [];
    const committedPhysicalMoves: CommittedMoveEvent[] = [];
    let committedMovesRecordHistory = this.state !== 'SOLVING';
    let clearHistoryOnFinish = this.pendingClearHistory;
    this.pendingClearHistory = false;
    let commitPuzzleSwap: PuzzleType | null = null;

    if (this.state === 'SCRAMBLING' || this.state === 'SOLVING') {
      committedMovesRecordHistory = this.state === 'SCRAMBLING';
      const solvedNow = this.advanceActiveMove(
        scaledDt,
        committedMoves,
        committedPhysicalMoves,
      );
      if (solvedNow) {
        clearHistoryOnFinish = true;
      }
    } else if (isMachineBusy(this.state)) {
      this.phaseElapsed += scaledDt;
      const result = this.advancePhasesIfComplete(
        committedMoves,
        committedPhysicalMoves,
      );
      if (result.didSolveMove) {
        committedMovesRecordHistory = false;
      }
      if (result.solvedNow) {
        clearHistoryOnFinish = true;
      }
      if (result.commitPuzzleSwap) {
        commitPuzzleSwap = result.commitPuzzleSwap;
      }
    }

    // Mid-swap commit hook (triggers once at 45% of SWAPPING phase)
    if (
      this.state === 'SWAPPING' &&
      !this.swapCommitted &&
      this.swapTargetPuzzle !== null &&
      this.phaseElapsed / this.durations.swap >= 0.45
    ) {
      commitPuzzleSwap = this.applySwapCommit();
    }

    return this.evaluateFrame(
      committedMoves,
      committedMovesRecordHistory,
      clearHistoryOnFinish,
      commitPuzzleSwap,
      committedPhysicalMoves,
    );
  }

  private applySwapCommit(): PuzzleType | null {
    if (this.swapCommitted || !this.swapTargetPuzzle) return null;
    const target = this.swapTargetPuzzle;
    this.swapCommitted = true;
    this.puzzleType = target;
    this.scrambledFlag = false;
    this.justSolvedFlag = false;
    this.totalCommittedMoves = 0;
    this.solveTotalMoves = 0;
    this.moveQueue = [];
    this.notify();
    return target;
  }

  /** Evaluates the exact kinematic pose for the current state without advancing time. */
  evaluateFrame(
    committedMoves: CubeMoveNotation[] = [],
    committedMovesRecordHistory = true,
    clearHistoryOnFinish = false,
    commitPuzzleSwap: PuzzleType | null = null,
    committedPhysicalMoves: CommittedMoveEvent[] = [],
  ): ChoreographyFrame {
    const curBounds = this.activeBounds;
    const preBounds = this.twistStartBounds;
    const wp = makeDynamicWaypoints(preBounds, curBounds);
    const useDynamicJaws =
      curBounds.puzzleType === 'mirror' || curBounds.puzzleType === 'domino';

    let leftJawOpen = 1;
    let rightJawOpen = 1;
    let leftPitch = 0;
    let rightPitch = 0;
    let leftRoll = 0;
    let rightRoll = 0;
    let cubePitch = 0;
    let cubeYaw = 0;
    let cubeScale = 1;
    let cubeAttached = false;
    let activeFaceTurn: ActiveFaceTurnFrame | null = null;

    // Live jaw extents (undefined for Classic 3x3 -> uses exact symmetric CUBE_OUTER_HALF)
    let leftFrontJaw: number | undefined = useDynamicJaws ? curBounds.faces.L.jawPos : undefined;
    let leftRearJaw: number | undefined = useDynamicJaws ? curBounds.faces.L.jawNeg : undefined;
    let rightFrontJaw: number | undefined = useDynamicJaws ? curBounds.faces.R.jawPos : undefined;
    let rightRearJaw: number | undefined = useDynamicJaws ? curBounds.faces.R.jawNeg : undefined;

    this._cubePos.x = 0;
    this._cubePos.y = wp.restY;
    this._cubePos.z = LAB_DIMENSIONS.TABLE_CENTER_Z;

    const manualEase = easeInOutCubic(this.manualPoseBlend);
    const activeLeftStandby: Vec3 = {
      x: lerp(wp.leftStandby.x, wp.leftManualStandby.x, manualEase),
      y: lerp(wp.leftStandby.y, wp.leftManualStandby.y, manualEase),
      z: lerp(wp.leftStandby.z, wp.leftManualStandby.z, manualEase),
    };
    const activeRightStandby: Vec3 = {
      x: lerp(wp.rightStandby.x, wp.rightManualStandby.x, manualEase),
      y: lerp(wp.rightStandby.y, wp.rightManualStandby.y, manualEase),
      z: lerp(wp.rightStandby.z, wp.rightManualStandby.z, manualEase),
    };
    const activeStandbyPitch = lerp(-0.14, -0.22, manualEase);

    switch (this.state) {
      case 'STANDBY': {
        const breatheY = Math.sin(this.totalTime * 1.45) * 0.0045;
        const breatheX = Math.cos(this.totalTime * 0.9) * 0.002;
        this._leftPos.x = activeLeftStandby.x - breatheX;
        this._leftPos.y = activeLeftStandby.y + breatheY;
        this._leftPos.z = activeLeftStandby.z;

        this._rightPos.x = activeRightStandby.x + breatheX;
        this._rightPos.y = activeRightStandby.y + breatheY;
        this._rightPos.z = activeRightStandby.z;

        leftPitch = activeStandbyPitch;
        rightPitch = activeStandbyPitch;
        leftJawOpen = 1;
        rightJawOpen = 1;
        break;
      }

      case 'SWAPPING': {
        const breatheY = Math.sin(this.totalTime * 1.45) * 0.0045;
        const breatheX = Math.cos(this.totalTime * 0.9) * 0.002;
        this._leftPos.x = activeLeftStandby.x - breatheX;
        this._leftPos.y = activeLeftStandby.y + breatheY;
        this._leftPos.z = activeLeftStandby.z;

        this._rightPos.x = activeRightStandby.x + breatheX;
        this._rightPos.y = activeRightStandby.y + breatheY;
        this._rightPos.z = activeRightStandby.z;

        leftPitch = activeStandbyPitch;
        rightPitch = activeStandbyPitch;
        leftJawOpen = 1;
        rightJawOpen = 1;

        const rawT = clamp01(this.phaseElapsed / this.durations.swap);
        if (rawT < 0.45) {
          const u = easeInOutCubic(rawT / 0.45);
          cubeScale = lerp(1, 0.001, u);
          cubeYaw = lerp(0, Math.PI * 0.45, u);
          this._cubePos.y = wp.restY + Math.sin(u * Math.PI * 0.5) * 0.036;
        } else {
          const v = easeInOutQuint((rawT - 0.45) / 0.55);
          cubeScale = lerp(0.001, 1, v);
          cubeYaw = lerp(-Math.PI * 0.45, 0, v);
          this._cubePos.y = wp.restY + (1 - v) * 0.042;
        }
        break;
      }

      case 'APPROACHING': {
        const rawT = clamp01(this.phaseElapsed / this.durations.approach);
        const t = easeInOutQuint(rawT);
        evalCubicBezier3(
          activeLeftStandby,
          wp.leftCtrl1,
          wp.leftCtrl2,
          wp.leftPreClamp,
          t,
          this._leftPos,
        );
        evalCubicBezier3(
          activeRightStandby,
          wp.rightCtrl1,
          wp.rightCtrl2,
          wp.rightPreClamp,
          t,
          this._rightPos,
        );
        const pitch = lerp(activeStandbyPitch, 0, easeInOutCubic(rawT));
        leftPitch = pitch;
        rightPitch = pitch;
        leftJawOpen = 1;
        rightJawOpen = 1;
        break;
      }

      case 'GRIPPING': {
        const rawT = clamp01(this.phaseElapsed / this.durations.grip);
        const tPos = easeInOutQuint(clamp01(rawT / 0.52));
        const tJaw = easeInOutCubic(clamp01((rawT - 0.45) / 0.55));

        this._leftPos.x = lerp(wp.leftPreClamp.x, wp.leftClampRest.x, tPos);
        this._leftPos.y = wp.leftClampRest.y;
        this._leftPos.z = wp.leftClampRest.z;

        this._rightPos.x = lerp(wp.rightPreClamp.x, wp.rightClampRest.x, tPos);
        this._rightPos.y = wp.rightClampRest.y;
        this._rightPos.z = wp.rightClampRest.z;

        leftJawOpen = lerp(1, 0, tJaw);
        rightJawOpen = leftJawOpen;
        break;
      }

      case 'LIFTING': {
        const rawT = clamp01(this.phaseElapsed / this.durations.lift);
        const t = easeInOutQuint(rawT);
        const y = lerp(wp.restY, wp.holdY, t);

        this._leftPos.x = wp.leftClampRest.x;
        this._leftPos.y = y;
        this._leftPos.z = wp.leftClampRest.z;

        this._rightPos.x = wp.rightClampRest.x;
        this._rightPos.y = y;
        this._rightPos.z = wp.rightClampRest.z;

        this._cubePos.y = y;
        cubeAttached = true;
        leftJawOpen = 0;
        rightJawOpen = 0;
        break;
      }

      case 'HOLDING': {
        const microHover = Math.sin(this.totalTime * 1.1) * 0.0018;
        const y = wp.holdY + microHover;

        this._leftPos.x = wp.leftClampHoldCur.x;
        this._leftPos.y = y;
        this._leftPos.z = wp.leftClampHoldCur.z;

        this._rightPos.x = wp.rightClampHoldCur.x;
        this._rightPos.y = y;
        this._rightPos.z = wp.rightClampHoldCur.z;

        this._cubePos.y = y;
        cubeAttached = true;
        leftJawOpen = 0;
        rightJawOpen = 0;
        break;
      }

      case 'SCRAMBLING':
      case 'SOLVING': {
        const pose = this.evaluateActiveMovePose(wp, preBounds, curBounds);
        this._leftPos.x = pose.leftPos.x;
        this._leftPos.y = pose.leftPos.y;
        this._leftPos.z = pose.leftPos.z;
        this._rightPos.x = pose.rightPos.x;
        this._rightPos.y = pose.rightPos.y;
        this._rightPos.z = pose.rightPos.z;
        this._cubePos.x = pose.cubePos.x;
        this._cubePos.y = pose.cubePos.y;
        this._cubePos.z = pose.cubePos.z;
        cubePitch = pose.cubePitch;
        cubeYaw = pose.cubeYaw;
        leftPitch = pose.leftPitch;
        rightPitch = pose.rightPitch;
        leftRoll = pose.leftRoll;
        rightRoll = pose.rightRoll;
        leftJawOpen = pose.leftJawOpen;
        rightJawOpen = pose.rightJawOpen;
        leftFrontJaw = pose.leftFrontJaw;
        leftRearJaw = pose.leftRearJaw;
        rightFrontJaw = pose.rightFrontJaw;
        rightRearJaw = pose.rightRearJaw;
        activeFaceTurn = pose.activeFaceTurn;
        cubeAttached = true;
        break;
      }

      case 'CELEBRATING': {
        const rawT = clamp01(this.phaseElapsed / this.durations.celebrate);
        const liftFlourish = Math.sin(rawT * Math.PI) * 0.026;
        const y = wp.holdY + liftFlourish;

        let tilt = 0;
        if (rawT < 0.36) {
          tilt = lerp(0, 0.44, easeInOutQuint(rawT / 0.36));
        } else if (rawT < 0.72) {
          tilt = lerp(0.44, -0.22, easeInOutQuint((rawT - 0.36) / 0.36));
        } else {
          tilt = lerp(-0.22, 0, easeInOutQuint((rawT - 0.72) / 0.28));
        }

        this._leftPos.x = wp.leftClampHoldCur.x;
        this._leftPos.y = y;
        this._leftPos.z = wp.leftClampHoldCur.z;

        this._rightPos.x = wp.rightClampHoldCur.x;
        this._rightPos.y = y;
        this._rightPos.z = wp.rightClampHoldCur.z;

        this._cubePos.y = y;
        cubePitch = tilt;
        leftRoll = tilt;
        rightRoll = -tilt;
        leftJawOpen = 0;
        rightJawOpen = 0;
        cubeAttached = true;
        break;
      }

      case 'LOWERING': {
        const rawT = clamp01(this.phaseElapsed / this.durations.lower);
        const t = easeInOutQuint(rawT);
        const y = lerp(wp.holdY, wp.restY, t);

        this._leftPos.x = wp.leftClampRest.x;
        this._leftPos.y = y;
        this._leftPos.z = wp.leftClampRest.z;

        this._rightPos.x = wp.rightClampRest.x;
        this._rightPos.y = y;
        this._rightPos.z = wp.rightClampRest.z;

        this._cubePos.y = y;
        cubeAttached = true;
        leftJawOpen = 0;
        rightJawOpen = 0;
        break;
      }

      case 'RELEASING': {
        const rawT = clamp01(this.phaseElapsed / this.durations.release);
        const tJaw = easeInOutCubic(clamp01(rawT / 0.48));
        const tRetract = easeInOutQuint(clamp01((rawT - 0.42) / 0.58));

        this._leftPos.x = lerp(wp.leftClampRest.x, wp.leftPreClamp.x, tRetract);
        this._leftPos.y = wp.leftClampRest.y;
        this._leftPos.z = wp.leftClampRest.z;

        this._rightPos.x = lerp(wp.rightClampRest.x, wp.rightPreClamp.x, tRetract);
        this._rightPos.y = wp.rightClampRest.y;
        this._rightPos.z = wp.rightClampRest.z;

        leftJawOpen = lerp(0, 1, tJaw);
        rightJawOpen = leftJawOpen;
        break;
      }

      case 'RETURNING': {
        const rawT = clamp01(this.phaseElapsed / this.durations.returnHome);
        const t = easeInOutQuint(rawT);
        const targetLeft = this.pendingManualMode
          ? wp.leftManualStandby
          : wp.leftStandby;
        const targetRight = this.pendingManualMode
          ? wp.rightManualStandby
          : wp.rightStandby;
        const targetPitch = this.pendingManualMode ? -0.22 : -0.14;
        evalCubicBezier3(
          wp.leftPreClamp,
          wp.leftCtrl2,
          wp.leftCtrl1,
          targetLeft,
          t,
          this._leftPos,
        );
        evalCubicBezier3(
          wp.rightPreClamp,
          wp.rightCtrl2,
          wp.rightCtrl1,
          targetRight,
          t,
          this._rightPos,
        );
        const pitch = lerp(0, targetPitch, easeInOutCubic(rawT));
        leftPitch = pitch;
        rightPitch = pitch;
        leftJawOpen = 1;
        rightJawOpen = 1;
        break;
      }
    }

    const leftAngles = solveArmIK('left', this._leftPos, {
      jawOpen: leftJawOpen,
      wristRoll: leftRoll,
      gripperWorldPitch: leftPitch,
      frontJawExtent: leftFrontJaw,
      rearJawExtent: leftRearJaw,
    });
    const rightAngles = solveArmIK('right', this._rightPos, {
      jawOpen: rightJawOpen,
      wristRoll: rightRoll,
      gripperWorldPitch: rightPitch,
      frontJawExtent: rightFrontJaw,
      rearJawExtent: rightRearJaw,
    });

    return {
      leftAngles,
      rightAngles,
      cubePosition: {
        x: this._cubePos.x,
        y: this._cubePos.y,
        z: this._cubePos.z,
      },
      cubePitch,
      cubeYaw,
      cubeScale,
      cubeAttached,
      cubeLiftHeight: Math.max(0, this._cubePos.y - wp.restY),
      activeFaceTurn,
      committedMoves,
      committedPhysicalMoves,
      committedMovesRecordHistory,
      clearHistoryOnFinish,
      commitPuzzleSwap,
      snapshot: this.getSnapshot(),
    };
  }

  /**
   * Computes exact dual-arm positions, wrist pitches, wrist rolls, jaw openings,
   * live jaw carriage extents, and synchronized face-turn progress for the active micro-step.
   */
  private evaluateActiveMovePose(
    wp: ReturnType<typeof makeDynamicWaypoints>,
    preBounds: PuzzleBoundsSnapshot,
    curBounds: PuzzleBoundsSnapshot,
  ): {
    leftPos: Vec3;
    rightPos: Vec3;
    cubePos: Vec3;
    cubePitch: number;
    cubeYaw: number;
    leftPitch: number;
    rightPitch: number;
    leftRoll: number;
    rightRoll: number;
    leftJawOpen: number;
    rightJawOpen: number;
    leftFrontJaw: number | undefined;
    leftRearJaw: number | undefined;
    rightFrontJaw: number | undefined;
    rightRearJaw: number | undefined;
    activeFaceTurn: ActiveFaceTurnFrame | null;
  } {
    const isMirror = curBounds.puzzleType === 'mirror';
    const isDomino = curBounds.puzzleType === 'domino';
    const isRevenge = curBounds.puzzleType === 'revenge';
    const useDynamicJaws = isMirror || isDomino;
    const z = LAB_DIMENSIONS.TABLE_CENTER_Z;
    const holdY = wp.holdY;

    const preL = preBounds.faces.L;
    const preR = preBounds.faces.R;
    const curL = curBounds.faces.L;
    const curR = curBounds.faces.R;

    const cubePos: Vec3 = {x: 0, y: holdY, z};
    const leftPos: Vec3 = {x: -preL.stripNormal, y: holdY, z};
    const rightPos: Vec3 = {x: preR.stripNormal, y: holdY, z};
    let cubePitch = 0;
    let cubeYaw = 0;
    let leftPitch = 0;
    let rightPitch = 0;
    let leftRoll = 0;
    let rightRoll = 0;
    let leftJawOpen = 0;
    let rightJawOpen = 0;
    let leftFrontJaw: number | undefined = useDynamicJaws ? preL.jawPos : undefined;
    let leftRearJaw: number | undefined = useDynamicJaws ? preL.jawNeg : undefined;
    let rightFrontJaw: number | undefined = useDynamicJaws ? preR.jawPos : undefined;
    let rightRearJaw: number | undefined = useDynamicJaws ? preR.jawNeg : undefined;
    let activeFaceTurn: ActiveFaceTurnFrame | null = null;

    const spec = this.currentMoveSpec;
    const step = this.currentSteps[this.currentStepIndex];
    if (!spec || !step) {
      return {
        leftPos,
        rightPos,
        cubePos,
        cubePitch,
        cubeYaw,
        leftPitch,
        rightPitch,
        leftRoll,
        rightRoll,
        leftJawOpen,
        rightJawOpen,
        leftFrontJaw,
        leftRearJaw,
        rightFrontJaw,
        rightRearJaw,
        activeFaceTurn,
      };
    }

    const isInner = isRevenge && spec.depth === 'inner';
    const lowerYOffset = isDomino
      ? DOMINO_LOWER_LAYER_Y_OFFSET
      : isRevenge && spec.depth !== 'outer'
        ? REVENGE_LOWER_HALF_Y_OFFSET
        : 0;
    const fbRightShiftX =
      isRevenge && spec.depth !== 'outer' ? REVENGE_FB_RIGHT_HALF_X_OFFSET : 0;

    const rawT = clamp01(this.stepElapsed / step.duration);
    const tQuint = easeInOutQuint(rawT);

    // Helper for clean 3-stage open-retract -> vertical shift -> advance-clamp on Left arm
    // (used for 3x3x2 Domino U/D and 4x4x4 Revenge wide/inner U/D so Left grips strictly
    // inside the stationary bottom half below y = 0).
    const evalLeftVerticalRegrip = (
      flushX: number,
      startY: number,
      endY: number,
    ): void => {
      const clearX = flushX - DOMINO_SHIFT_RETRACT;
      if (rawT < 0.34) {
        const u = rawT / 0.34;
        leftJawOpen = easeInOutCubic(clamp01(u / 0.55));
        leftPos.x = lerp(flushX, clearX, easeInOutQuint(clamp01((u - 0.3) / 0.7)));
        leftPos.y = startY;
      } else if (rawT < 0.66) {
        const u = (rawT - 0.34) / 0.32;
        leftJawOpen = 1;
        leftPos.x = clearX;
        leftPos.y = lerp(startY, endY, easeInOutQuint(u));
      } else {
        const u = (rawT - 0.66) / 0.34;
        leftPos.x = lerp(clearX, flushX, easeInOutQuint(clamp01(u / 0.62)));
        leftPos.y = endY;
        leftJawOpen = lerp(1, 0, easeInOutCubic(clamp01((u - 0.52) / 0.48)));
      }
    };

    // -------------------------------------------------------------------------
    // 1. L / R (Outer, Wide Lw/Rw, and 2-Phase Inner l/r)
    // -------------------------------------------------------------------------
    if (spec.face === 'L' || spec.face === 'R') {
      const isLeft = spec.face === 'L';
      const twistTarget = isLeft ? spec.angleRad : -spec.angleRad;

      switch (step.kind) {
        case 'lr_twist':
          if (isLeft) leftRoll = twistTarget * tQuint;
          else rightRoll = twistTarget * tQuint;
          activeFaceTurn = {
            move: step.physicalMove ?? spec.notation,
            turnId: this.activePhysicalTurnId,
            easedProgress: tQuint,
            angleSign: step.angleSign,
          };
          break;
        case 'lr_inner_pause':
          if (isLeft) leftRoll = twistTarget;
          else rightRoll = twistTarget;
          break;
        case 'lr_inner_return':
          if (isLeft) leftRoll = lerp(twistTarget, 0, tQuint);
          else rightRoll = lerp(twistTarget, 0, tQuint);
          activeFaceTurn = {
            move: step.physicalMove ?? spec.notation,
            turnId: this.activePhysicalTurnId,
            easedProgress: tQuint,
            angleSign: step.angleSign,
          };
          break;
        case 'lr_open_retract': {
          const tOpen = easeInOutCubic(clamp01(rawT / 0.5));
          const tRetract = easeInOutQuint(clamp01((rawT - 0.32) / 0.68));
          if (isLeft) {
            leftRoll = twistTarget;
            leftJawOpen = tOpen;
            leftPos.x = lerp(wp.leftClampHoldPre.x, wp.leftUnwindClear.x, tRetract);
          } else {
            rightRoll = twistTarget;
            rightJawOpen = tOpen;
            rightPos.x = lerp(wp.rightClampHoldPre.x, wp.rightUnwindClear.x, tRetract);
          }
          break;
        }
        case 'lr_unwind':
          if (isLeft) {
            leftPos.x = wp.leftUnwindClear.x;
            leftRoll = lerp(twistTarget, 0, tQuint);
            leftJawOpen = 1;
            if (useDynamicJaws) {
              leftFrontJaw = lerp(preL.jawPos, curL.jawPos, tQuint);
              leftRearJaw = lerp(preL.jawNeg, curL.jawNeg, tQuint);
            }
          } else {
            rightPos.x = wp.rightUnwindClear.x;
            rightRoll = lerp(twistTarget, 0, tQuint);
            rightJawOpen = 1;
            if (useDynamicJaws) {
              rightFrontJaw = lerp(preR.jawPos, curR.jawPos, tQuint);
              rightRearJaw = lerp(preR.jawNeg, curR.jawNeg, tQuint);
            }
          }
          break;
        case 'lr_approach_close': {
          const tIn = easeInOutQuint(clamp01(rawT / 0.58));
          const tClose = easeInOutCubic(clamp01((rawT - 0.48) / 0.52));
          if (isLeft) {
            leftPos.x = lerp(wp.leftUnwindClear.x, wp.leftClampHoldCur.x, tIn);
            leftJawOpen = lerp(1, 0, tClose);
            if (useDynamicJaws) {
              leftFrontJaw = curL.jawPos;
              leftRearJaw = curL.jawNeg;
            }
          } else {
            rightPos.x = lerp(wp.rightUnwindClear.x, wp.rightClampHoldCur.x, tIn);
            rightJawOpen = lerp(1, 0, tClose);
            if (useDynamicJaws) {
              rightFrontJaw = curR.jawPos;
              rightRearJaw = curR.jawNeg;
            }
          }
          break;
        }
      }
      return {
        leftPos,
        rightPos,
        cubePos,
        cubePitch,
        cubeYaw,
        leftPitch,
        rightPitch,
        leftRoll,
        rightRoll,
        leftJawOpen,
        rightJawOpen,
        leftFrontJaw,
        leftRearJaw,
        rightFrontJaw,
        rightRearJaw,
        activeFaceTurn,
      };
    }

    // -------------------------------------------------------------------------
    // 2. U (Outer, Wide Uw, and 2-Phase Inner u)
    // -------------------------------------------------------------------------
    if (spec.face === 'U') {
      const twistTarget = -spec.angleRad;
      const postTwistRoll = isInner ? 0 : twistTarget;
      const preU = preBounds.faces.U;

      switch (step.kind) {
        case 'u_open_right':
          rightJawOpen = easeInOutCubic(clamp01(rawT / 0.45));
          rightPos.x = lerp(
            wp.rightClampHoldPre.x,
            wp.rightSideClearPre.x,
            easeInOutQuint(clamp01((rawT - 0.25) / 0.75)),
          );
          break;
        case 'u_to_top':
          cubePos.x = lerp(0, wp.cubeTopPos.x, tQuint);
          cubePos.y = lerp(holdY, wp.cubeTopPos.y, tQuint);
          leftPos.x = cubePos.x - preL.stripNormal;
          leftPos.y = cubePos.y;
          evalCubicBezier3(
            wp.rightSideClearPre,
            wp.rightTopArc1,
            wp.rightTopArc2,
            wp.rightTopClearU,
            tQuint,
            rightPos,
          );
          rightPitch = lerp(0, -Math.PI / 2, easeInOutCubic(clamp01((rawT - 0.14) / 0.86)));
          rightJawOpen = 1;
          if (useDynamicJaws) {
            rightFrontJaw = lerp(preR.jawPos, preU.jawPos, tQuint);
            rightRearJaw = lerp(preR.jawNeg, preU.jawNeg, tQuint);
          }
          break;
        case 'u_clamp_top':
          cubePos.x = wp.cubeTopPos.x;
          cubePos.y = wp.cubeTopPos.y;
          leftPos.x = cubePos.x - preL.stripNormal;
          leftPos.y = cubePos.y;
          rightPos.x = wp.rightTopContactU.x;
          rightPos.y = lerp(
            wp.rightTopClearU.y,
            wp.rightTopContactU.y,
            easeInOutQuint(clamp01(rawT / 0.56)),
          );
          rightPitch = -Math.PI / 2;
          rightJawOpen = lerp(1, 0, easeInOutCubic(clamp01((rawT - 0.48) / 0.52)));
          if (useDynamicJaws) {
            rightFrontJaw = preU.jawPos;
            rightRearJaw = preU.jawNeg;
          }
          break;
        case 'u_left_shift_down':
          cubePos.x = wp.cubeTopPos.x;
          cubePos.y = wp.cubeTopPos.y;
          rightPos.x = wp.rightTopContactU.x;
          rightPos.y = wp.rightTopContactU.y;
          rightPitch = -Math.PI / 2;
          rightJawOpen = 0;
          evalLeftVerticalRegrip(
            cubePos.x - preL.stripNormal,
            cubePos.y,
            cubePos.y + lowerYOffset,
          );
          if (useDynamicJaws) {
            rightFrontJaw = preU.jawPos;
            rightRearJaw = preU.jawNeg;
          }
          break;
        case 'u_twist':
          cubePos.x = wp.cubeTopPos.x;
          cubePos.y = wp.cubeTopPos.y;
          leftPos.x = cubePos.x - preL.stripNormal;
          leftPos.y = cubePos.y + lowerYOffset;
          rightPos.x = wp.rightTopContactU.x;
          rightPos.y = wp.rightTopContactU.y;
          rightPitch = -Math.PI / 2;
          rightRoll = twistTarget * tQuint;
          if (useDynamicJaws) {
            rightFrontJaw = preU.jawPos;
            rightRearJaw = preU.jawNeg;
          }
          activeFaceTurn = {
            move: step.physicalMove ?? spec.notation,
            turnId: this.activePhysicalTurnId,
            easedProgress: tQuint,
            angleSign: step.angleSign,
          };
          break;
        case 'u_inner_pause':
          cubePos.x = wp.cubeTopPos.x;
          cubePos.y = wp.cubeTopPos.y;
          leftPos.x = cubePos.x - preL.stripNormal;
          leftPos.y = cubePos.y + lowerYOffset;
          rightPos.x = wp.rightTopContactU.x;
          rightPos.y = wp.rightTopContactU.y;
          rightPitch = -Math.PI / 2;
          rightRoll = twistTarget;
          break;
        case 'u_inner_return':
          cubePos.x = wp.cubeTopPos.x;
          cubePos.y = wp.cubeTopPos.y;
          leftPos.x = cubePos.x - preL.stripNormal;
          leftPos.y = cubePos.y + lowerYOffset;
          rightPos.x = wp.rightTopContactU.x;
          rightPos.y = wp.rightTopContactU.y;
          rightPitch = -Math.PI / 2;
          rightRoll = lerp(twistTarget, 0, tQuint);
          activeFaceTurn = {
            move: step.physicalMove ?? spec.notation,
            turnId: this.activePhysicalTurnId,
            easedProgress: tQuint,
            angleSign: step.angleSign,
          };
          break;
        case 'u_release_top':
          cubePos.x = wp.cubeTopPos.x;
          cubePos.y = wp.cubeTopPos.y;
          leftPos.x = cubePos.x - preL.stripNormal;
          leftPos.y = cubePos.y + lowerYOffset;
          rightPos.x = wp.rightTopContactU.x;
          rightPos.y = lerp(
            wp.rightTopContactU.y,
            wp.rightTopClearU.y,
            easeInOutQuint(clamp01((rawT - 0.35) / 0.65)),
          );
          rightPitch = -Math.PI / 2;
          rightRoll = postTwistRoll;
          rightJawOpen = easeInOutCubic(clamp01(rawT / 0.48));
          if (useDynamicJaws) {
            rightFrontJaw = preU.jawPos;
            rightRearJaw = preU.jawNeg;
          }
          break;
        case 'u_to_side':
          cubePos.x = lerp(wp.cubeTopPos.x, 0, tQuint);
          cubePos.y = lerp(wp.cubeTopPos.y, holdY, tQuint);
          leftPos.x = cubePos.x - curL.stripNormal;
          leftPos.y = cubePos.y + lowerYOffset;
          evalCubicBezier3(
            wp.rightTopClearU,
            wp.rightTopArc2,
            wp.rightTopArc1,
            wp.rightSideClearCur,
            tQuint,
            rightPos,
          );
          rightPitch = lerp(-Math.PI / 2, 0, easeInOutCubic(clamp01(rawT / 0.86)));
          rightRoll = lerp(postTwistRoll, 0, tQuint);
          rightJawOpen = 1;
          if (useDynamicJaws) {
            rightFrontJaw = lerp(preU.jawPos, curR.jawPos, tQuint);
            rightRearJaw = lerp(preU.jawNeg, curR.jawNeg, tQuint);
          }
          break;
        case 'u_clamp_side':
          leftPos.x = -curL.stripNormal;
          leftPos.y = holdY + lowerYOffset;
          rightPos.x = lerp(
            wp.rightSideClearCur.x,
            wp.rightClampHoldCur.x,
            easeInOutQuint(clamp01(rawT / 0.56)),
          );
          rightJawOpen = lerp(1, 0, easeInOutCubic(clamp01((rawT - 0.48) / 0.52)));
          if (useDynamicJaws) {
            rightFrontJaw = curR.jawPos;
            rightRearJaw = curR.jawNeg;
          }
          break;
        case 'u_left_shift_up':
          rightPos.x = wp.rightClampHoldCur.x;
          rightPos.y = holdY;
          rightJawOpen = 0;
          evalLeftVerticalRegrip(
            -curL.stripNormal,
            holdY + lowerYOffset,
            holdY,
          );
          if (useDynamicJaws) {
            rightFrontJaw = curR.jawPos;
            rightRearJaw = curR.jawNeg;
          }
          break;
      }
      return {
        leftPos,
        rightPos,
        cubePos,
        cubePitch,
        cubeYaw,
        leftPitch,
        rightPitch,
        leftRoll,
        rightRoll,
        leftJawOpen,
        rightJawOpen,
        leftFrontJaw,
        leftRearJaw,
        rightFrontJaw,
        rightRearJaw,
        activeFaceTurn,
      };
    }

    // -------------------------------------------------------------------------
    // 3. D (Outer, Wide Dw, and 2-Phase Inner d)
    // -------------------------------------------------------------------------
    if (spec.face === 'D') {
      const twistTarget = spec.angleRad;
      const postTwistRoll = isInner ? 0 : twistTarget;
      const preD = preBounds.faces.D;
      // When cubePitch = PI, cube-local +Z maps to world -Z and -Z maps to world +Z
      const dFrontJaw = preD.jawNeg;
      const dRearJaw = preD.jawPos;

      switch (step.kind) {
        case 'd_flip_cube':
          cubePitch = Math.PI * tQuint;
          leftRoll = cubePitch;
          rightRoll = -cubePitch;
          break;
        case 'd_open_right':
          cubePitch = Math.PI;
          leftRoll = Math.PI;
          rightRoll = -Math.PI;
          rightJawOpen = easeInOutCubic(clamp01(rawT / 0.45));
          rightPos.x = lerp(
            wp.rightClampHoldPre.x,
            wp.rightSideClearPre.x,
            easeInOutQuint(clamp01((rawT - 0.25) / 0.75)),
          );
          break;
        case 'd_to_top':
          cubePitch = Math.PI;
          leftRoll = Math.PI;
          cubePos.x = lerp(0, wp.cubeTopPos.x, tQuint);
          cubePos.y = lerp(holdY, wp.cubeTopPos.y, tQuint);
          leftPos.x = cubePos.x - preL.stripNormal;
          leftPos.y = cubePos.y;
          evalCubicBezier3(
            wp.rightSideClearPre,
            wp.rightTopArc1,
            wp.rightTopArc2,
            wp.rightTopClearD,
            tQuint,
            rightPos,
          );
          rightPitch = lerp(0, -Math.PI / 2, easeInOutCubic(clamp01((rawT - 0.14) / 0.86)));
          rightRoll = lerp(-Math.PI, 0, easeInOutCubic(clamp01((rawT - 0.1) / 0.8)));
          rightJawOpen = 1;
          if (useDynamicJaws) {
            rightFrontJaw = lerp(preR.jawPos, dFrontJaw, tQuint);
            rightRearJaw = lerp(preR.jawNeg, dRearJaw, tQuint);
          }
          break;
        case 'd_clamp_top':
          cubePitch = Math.PI;
          leftRoll = Math.PI;
          cubePos.x = wp.cubeTopPos.x;
          cubePos.y = wp.cubeTopPos.y;
          leftPos.x = cubePos.x - preL.stripNormal;
          leftPos.y = cubePos.y;
          rightPos.x = wp.rightTopContactD.x;
          rightPos.y = lerp(
            wp.rightTopClearD.y,
            wp.rightTopContactD.y,
            easeInOutQuint(clamp01(rawT / 0.56)),
          );
          rightPitch = -Math.PI / 2;
          rightRoll = 0;
          rightJawOpen = lerp(1, 0, easeInOutCubic(clamp01((rawT - 0.48) / 0.52)));
          if (useDynamicJaws) {
            rightFrontJaw = dFrontJaw;
            rightRearJaw = dRearJaw;
          }
          break;
        case 'd_left_shift_down':
          cubePitch = Math.PI;
          leftRoll = Math.PI;
          cubePos.x = wp.cubeTopPos.x;
          cubePos.y = wp.cubeTopPos.y;
          rightPos.x = wp.rightTopContactD.x;
          rightPos.y = wp.rightTopContactD.y;
          rightPitch = -Math.PI / 2;
          rightRoll = 0;
          rightJawOpen = 0;
          evalLeftVerticalRegrip(
            cubePos.x - preL.stripNormal,
            cubePos.y,
            cubePos.y + lowerYOffset,
          );
          if (useDynamicJaws) {
            rightFrontJaw = dFrontJaw;
            rightRearJaw = dRearJaw;
          }
          break;
        case 'd_twist':
          cubePitch = Math.PI;
          leftRoll = Math.PI;
          cubePos.x = wp.cubeTopPos.x;
          cubePos.y = wp.cubeTopPos.y;
          leftPos.x = cubePos.x - preL.stripNormal;
          leftPos.y = cubePos.y + lowerYOffset;
          rightPos.x = wp.rightTopContactD.x;
          rightPos.y = wp.rightTopContactD.y;
          rightPitch = -Math.PI / 2;
          rightRoll = twistTarget * tQuint;
          if (useDynamicJaws) {
            rightFrontJaw = dFrontJaw;
            rightRearJaw = dRearJaw;
          }
          activeFaceTurn = {
            move: step.physicalMove ?? spec.notation,
            turnId: this.activePhysicalTurnId,
            easedProgress: tQuint,
            angleSign: step.angleSign,
          };
          break;
        case 'd_inner_pause':
          cubePitch = Math.PI;
          leftRoll = Math.PI;
          cubePos.x = wp.cubeTopPos.x;
          cubePos.y = wp.cubeTopPos.y;
          leftPos.x = cubePos.x - preL.stripNormal;
          leftPos.y = cubePos.y + lowerYOffset;
          rightPos.x = wp.rightTopContactD.x;
          rightPos.y = wp.rightTopContactD.y;
          rightPitch = -Math.PI / 2;
          rightRoll = twistTarget;
          break;
        case 'd_inner_return':
          cubePitch = Math.PI;
          leftRoll = Math.PI;
          cubePos.x = wp.cubeTopPos.x;
          cubePos.y = wp.cubeTopPos.y;
          leftPos.x = cubePos.x - preL.stripNormal;
          leftPos.y = cubePos.y + lowerYOffset;
          rightPos.x = wp.rightTopContactD.x;
          rightPos.y = wp.rightTopContactD.y;
          rightPitch = -Math.PI / 2;
          rightRoll = lerp(twistTarget, 0, tQuint);
          activeFaceTurn = {
            move: step.physicalMove ?? spec.notation,
            turnId: this.activePhysicalTurnId,
            easedProgress: tQuint,
            angleSign: step.angleSign,
          };
          break;
        case 'd_release_top':
          cubePitch = Math.PI;
          leftRoll = Math.PI;
          cubePos.x = wp.cubeTopPos.x;
          cubePos.y = wp.cubeTopPos.y;
          leftPos.x = cubePos.x - preL.stripNormal;
          leftPos.y = cubePos.y + lowerYOffset;
          rightPos.x = wp.rightTopContactD.x;
          rightPos.y = lerp(
            wp.rightTopContactD.y,
            wp.rightTopClearD.y,
            easeInOutQuint(clamp01((rawT - 0.35) / 0.65)),
          );
          rightPitch = -Math.PI / 2;
          rightRoll = postTwistRoll;
          rightJawOpen = easeInOutCubic(clamp01(rawT / 0.48));
          if (useDynamicJaws) {
            rightFrontJaw = dFrontJaw;
            rightRearJaw = dRearJaw;
          }
          break;
        case 'd_to_side':
          cubePitch = Math.PI;
          leftRoll = Math.PI;
          cubePos.x = lerp(wp.cubeTopPos.x, 0, tQuint);
          cubePos.y = lerp(wp.cubeTopPos.y, holdY, tQuint);
          leftPos.x = cubePos.x - curL.stripNormal;
          leftPos.y = cubePos.y + lowerYOffset;
          evalCubicBezier3(
            wp.rightTopClearD,
            wp.rightTopArc2,
            wp.rightTopArc1,
            wp.rightSideClearCur,
            tQuint,
            rightPos,
          );
          rightPitch = lerp(-Math.PI / 2, 0, easeInOutCubic(clamp01(rawT / 0.86)));
          rightRoll = lerp(postTwistRoll, -Math.PI, easeInOutCubic(clamp01((rawT - 0.1) / 0.8)));
          rightJawOpen = 1;
          if (useDynamicJaws) {
            rightFrontJaw = lerp(dFrontJaw, curR.jawPos, tQuint);
            rightRearJaw = lerp(dRearJaw, curR.jawNeg, tQuint);
          }
          break;
        case 'd_clamp_side':
          cubePitch = Math.PI;
          leftRoll = Math.PI;
          rightRoll = -Math.PI;
          leftPos.x = -curL.stripNormal;
          leftPos.y = holdY + lowerYOffset;
          rightPos.x = lerp(
            wp.rightSideClearCur.x,
            wp.rightClampHoldCur.x,
            easeInOutQuint(clamp01(rawT / 0.56)),
          );
          rightJawOpen = lerp(1, 0, easeInOutCubic(clamp01((rawT - 0.48) / 0.52)));
          if (useDynamicJaws) {
            rightFrontJaw = curR.jawPos;
            rightRearJaw = curR.jawNeg;
          }
          break;
        case 'd_left_shift_up':
          cubePitch = Math.PI;
          leftRoll = Math.PI;
          rightRoll = -Math.PI;
          rightPos.x = wp.rightClampHoldCur.x;
          rightPos.y = holdY;
          rightJawOpen = 0;
          evalLeftVerticalRegrip(
            -curL.stripNormal,
            holdY + lowerYOffset,
            holdY,
          );
          if (useDynamicJaws) {
            rightFrontJaw = curR.jawPos;
            rightRearJaw = curR.jawNeg;
          }
          break;
        case 'd_unflip_cube':
          cubePitch = lerp(Math.PI, 0, tQuint);
          leftRoll = cubePitch;
          rightRoll = -cubePitch;
          leftPos.x = -curL.stripNormal;
          rightPos.x = curR.stripNormal;
          if (useDynamicJaws) {
            leftFrontJaw = curL.jawPos;
            leftRearJaw = curL.jawNeg;
            rightFrontJaw = curR.jawPos;
            rightRearJaw = curR.jawNeg;
          }
          break;
      }
      return {
        leftPos,
        rightPos,
        cubePos,
        cubePitch,
        cubeYaw,
        leftPitch,
        rightPitch,
        leftRoll,
        rightRoll,
        leftJawOpen,
        rightJawOpen,
        leftFrontJaw,
        leftRearJaw,
        rightFrontJaw,
        rightRearJaw,
        activeFaceTurn,
      };
    }

    // -------------------------------------------------------------------------
    // 4. F / B (Outer, Wide Fw/Bw, and 2-Phase Inner f/b)
    // -------------------------------------------------------------------------
    const isFront = spec.face === 'F';
    const presentYaw = isFront ? -Math.PI / 2 : Math.PI / 2;
    const leftTwistTarget = isFront ? -spec.angleRad : spec.angleRad;
    const postLeftRoll = isInner ? 0 : leftTwistTarget;
    const rightTopShiftedX = wp.rightTopContactUFB.x + fbRightShiftX;

    const preU = preBounds.faces.U;
    const preTargetFace = isFront ? preBounds.faces.F : preBounds.faces.B;
    const uFbFace = curBounds.faces.U_FB;

    // World +Z maps to cube +X at cubeYaw = -PI/2 (F), and to cube -X at cubeYaw = +PI/2 (B)
    const fbLeftFrontJaw = isFront ? preTargetFace.jawPos : preTargetFace.jawNeg;
    const fbLeftRearJaw = isFront ? preTargetFace.jawNeg : preTargetFace.jawPos;
    const uFbRightFrontJaw = isFront ? uFbFace.jawPos : uFbFace.jawNeg;
    const uFbRightRearJaw = isFront ? uFbFace.jawNeg : uFbFace.jawPos;

    const leftAtPreLX = wp.cubeTopPos.x - preL.stripNormal;
    const leftAtCurLX = wp.cubeTopPos.x - curL.stripNormal;
    const leftAtTargetX = wp.cubeTopPos.x - preTargetFace.stripNormal;
    const leftClearX = wp.cubeTopPos.x - wp.leftSpinClearDist;

    switch (step.kind) {
      case 'fb_open_right':
        rightJawOpen = easeInOutCubic(clamp01(rawT / 0.45));
        rightPos.x = lerp(
          wp.rightClampHoldPre.x,
          wp.rightSideClearPre.x,
          easeInOutQuint(clamp01((rawT - 0.25) / 0.75)),
        );
        break;
      case 'fb_right_to_top':
        cubePos.x = lerp(0, wp.cubeTopPos.x, tQuint);
        cubePos.y = lerp(holdY, wp.cubeTopPos.y, tQuint);
        leftPos.x = cubePos.x - preL.stripNormal;
        leftPos.y = cubePos.y;
        evalCubicBezier3(
          wp.rightSideClearPre,
          wp.rightTopArc1,
          wp.rightTopArc2,
          wp.rightTopClearU,
          tQuint,
          rightPos,
        );
        rightPitch = lerp(0, -Math.PI / 2, easeInOutCubic(clamp01((rawT - 0.14) / 0.86)));
        rightJawOpen = 1;
        if (useDynamicJaws) {
          rightFrontJaw = lerp(preR.jawPos, preU.jawPos, tQuint);
          rightRearJaw = lerp(preR.jawNeg, preU.jawNeg, tQuint);
        }
        break;
      case 'fb_clamp_top':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        leftPos.x = leftAtPreLX;
        leftPos.y = cubePos.y;
        rightPos.x = wp.rightTopContactU.x;
        rightPos.y = lerp(
          wp.rightTopClearU.y,
          wp.rightTopContactU.y,
          easeInOutQuint(clamp01(rawT / 0.56)),
        );
        rightPitch = -Math.PI / 2;
        rightJawOpen = lerp(1, 0, easeInOutCubic(clamp01((rawT - 0.48) / 0.52)));
        if (useDynamicJaws) {
          rightFrontJaw = preU.jawPos;
          rightRearJaw = preU.jawNeg;
        }
        break;
      case 'fb_open_retract_left':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        rightPos.x = wp.rightTopContactU.x;
        rightPos.y = wp.rightTopContactU.y;
        rightPitch = -Math.PI / 2;
        leftJawOpen = easeInOutCubic(clamp01(rawT / 0.42));
        leftPos.x = lerp(
          leftAtPreLX,
          leftClearX,
          easeInOutQuint(clamp01((rawT - 0.22) / 0.78)),
        );
        leftPos.y = cubePos.y;
        if (useDynamicJaws) {
          rightFrontJaw = preU.jawPos;
          rightRearJaw = preU.jawNeg;
        }
        break;
      case 'fb_present_cube':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        cubeYaw = presentYaw * tQuint;
        rightPos.x = wp.rightTopContactU.x;
        rightPos.y = wp.rightTopContactU.y;
        rightPitch = -Math.PI / 2;
        rightRoll = -cubeYaw;
        leftPos.x = leftClearX;
        leftPos.y = cubePos.y;
        leftJawOpen = 1;
        if (useDynamicJaws) {
          rightFrontJaw = preU.jawPos;
          rightRearJaw = preU.jawNeg;
          leftFrontJaw = lerp(preL.jawPos, fbLeftFrontJaw, tQuint);
          leftRearJaw = lerp(preL.jawNeg, fbLeftRearJaw, tQuint);
        }
        break;
      case 'fb_advance_clamp_left':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        cubeYaw = presentYaw;
        rightPos.x = wp.rightTopContactU.x;
        rightPos.y = wp.rightTopContactU.y;
        rightPitch = -Math.PI / 2;
        rightRoll = -presentYaw;
        leftPos.x = lerp(
          leftClearX,
          leftAtTargetX,
          easeInOutQuint(clamp01(rawT / 0.58)),
        );
        leftPos.y = cubePos.y;
        leftJawOpen = lerp(1, 0, easeInOutCubic(clamp01((rawT - 0.48) / 0.52)));
        if (useDynamicJaws) {
          rightFrontJaw = preU.jawPos;
          rightRearJaw = preU.jawNeg;
          leftFrontJaw = fbLeftFrontJaw;
          leftRearJaw = fbLeftRearJaw;
        }
        break;
      case 'fb_right_release_top_unwind':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        cubeYaw = presentYaw;
        leftPos.x = leftAtTargetX;
        leftPos.y = cubePos.y;
        rightPos.x = wp.rightTopContactU.x;
        rightPos.y = lerp(
          wp.rightTopContactU.y,
          wp.rightTopClearU.y,
          easeInOutQuint(clamp01((rawT - 0.35) / 0.65)),
        );
        rightPitch = -Math.PI / 2;
        rightRoll = -presentYaw;
        rightJawOpen = easeInOutCubic(clamp01(rawT / 0.48));
        if (useDynamicJaws) {
          rightFrontJaw = preU.jawPos;
          rightRearJaw = preU.jawNeg;
          leftFrontJaw = fbLeftFrontJaw;
          leftRearJaw = fbLeftRearJaw;
        }
        break;
      case 'fb_right_unwind_top':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        cubeYaw = presentYaw;
        leftPos.x = leftAtTargetX;
        leftPos.y = cubePos.y;
        rightPos.x = lerp(wp.rightTopClearU.x, rightTopShiftedX, tQuint);
        rightPos.y = wp.rightTopClearU.y;
        rightPitch = -Math.PI / 2;
        rightRoll = lerp(-presentYaw, 0, tQuint);
        rightJawOpen = 1;
        if (useDynamicJaws) {
          rightFrontJaw = lerp(preU.jawPos, uFbRightFrontJaw, tQuint);
          rightRearJaw = lerp(preU.jawNeg, uFbRightRearJaw, tQuint);
          leftFrontJaw = fbLeftFrontJaw;
          leftRearJaw = fbLeftRearJaw;
        }
        break;
      case 'fb_right_reclamp_top':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        cubeYaw = presentYaw;
        leftPos.x = leftAtTargetX;
        leftPos.y = cubePos.y;
        rightPos.x = rightTopShiftedX;
        rightPos.y = lerp(
          wp.rightTopClearU.y,
          wp.rightTopContactUFB.y,
          easeInOutQuint(clamp01(rawT / 0.56)),
        );
        rightPitch = -Math.PI / 2;
        rightRoll = 0;
        rightJawOpen = lerp(1, 0, easeInOutCubic(clamp01((rawT - 0.48) / 0.52)));
        if (useDynamicJaws) {
          rightFrontJaw = uFbRightFrontJaw;
          rightRearJaw = uFbRightRearJaw;
          leftFrontJaw = fbLeftFrontJaw;
          leftRearJaw = fbLeftRearJaw;
        }
        break;
      case 'fb_twist':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        cubeYaw = presentYaw;
        rightPos.x = rightTopShiftedX;
        rightPos.y = wp.rightTopContactUFB.y;
        rightPitch = -Math.PI / 2;
        rightRoll = 0;
        leftPos.x = leftAtTargetX;
        leftPos.y = cubePos.y;
        leftRoll = leftTwistTarget * tQuint;
        if (useDynamicJaws) {
          rightFrontJaw = uFbRightFrontJaw;
          rightRearJaw = uFbRightRearJaw;
          leftFrontJaw = fbLeftFrontJaw;
          leftRearJaw = fbLeftRearJaw;
        }
        activeFaceTurn = {
          move: step.physicalMove ?? spec.notation,
          turnId: this.activePhysicalTurnId,
          easedProgress: tQuint,
          angleSign: step.angleSign,
        };
        break;
      case 'fb_inner_pause':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        cubeYaw = presentYaw;
        rightPos.x = rightTopShiftedX;
        rightPos.y = wp.rightTopContactUFB.y;
        rightPitch = -Math.PI / 2;
        rightRoll = 0;
        leftPos.x = leftAtTargetX;
        leftPos.y = cubePos.y;
        leftRoll = leftTwistTarget;
        break;
      case 'fb_inner_return':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        cubeYaw = presentYaw;
        rightPos.x = rightTopShiftedX;
        rightPos.y = wp.rightTopContactUFB.y;
        rightPitch = -Math.PI / 2;
        rightRoll = 0;
        leftPos.x = leftAtTargetX;
        leftPos.y = cubePos.y;
        leftRoll = lerp(leftTwistTarget, 0, tQuint);
        activeFaceTurn = {
          move: step.physicalMove ?? spec.notation,
          turnId: this.activePhysicalTurnId,
          easedProgress: tQuint,
          angleSign: step.angleSign,
        };
        break;
      case 'fb_right_recenter_top':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        cubeYaw = presentYaw;
        leftPos.x = leftAtTargetX;
        leftPos.y = cubePos.y;
        leftRoll = postLeftRoll;
        leftJawOpen = 0;
        rightPitch = -Math.PI / 2;
        rightRoll = 0;
        if (rawT < 0.34) {
          const u = rawT / 0.34;
          rightJawOpen = easeInOutCubic(clamp01(u / 0.5));
          rightPos.x = rightTopShiftedX;
          rightPos.y = lerp(
            wp.rightTopContactUFB.y,
            wp.rightTopClearU.y,
            easeInOutQuint(clamp01((u - 0.3) / 0.7)),
          );
        } else if (rawT < 0.66) {
          const u = (rawT - 0.34) / 0.32;
          rightJawOpen = 1;
          rightPos.x = lerp(
            rightTopShiftedX,
            wp.rightTopContactUFB.x,
            easeInOutQuint(u),
          );
          rightPos.y = wp.rightTopClearU.y;
        } else {
          const u = (rawT - 0.66) / 0.34;
          rightPos.x = wp.rightTopContactUFB.x;
          rightPos.y = lerp(
            wp.rightTopClearU.y,
            wp.rightTopContactUFB.y,
            easeInOutQuint(clamp01(u / 0.6)),
          );
          rightJawOpen = lerp(1, 0, easeInOutCubic(clamp01((u - 0.5) / 0.5)));
        }
        break;
      case 'fb_open_retract_left_post':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        cubeYaw = presentYaw;
        rightPos.x = wp.rightTopContactUFB.x;
        rightPos.y = wp.rightTopContactUFB.y;
        rightPitch = -Math.PI / 2;
        rightRoll = 0;
        leftJawOpen = easeInOutCubic(clamp01(rawT / 0.42));
        leftPos.x = lerp(
          leftAtTargetX,
          leftClearX,
          easeInOutQuint(clamp01((rawT - 0.25) / 0.75)),
        );
        leftPos.y = cubePos.y;
        leftRoll = postLeftRoll;
        if (useDynamicJaws) {
          rightFrontJaw = uFbRightFrontJaw;
          rightRearJaw = uFbRightRearJaw;
          leftFrontJaw = fbLeftFrontJaw;
          leftRearJaw = fbLeftRearJaw;
        }
        break;
      case 'fb_unwind_left_clear':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        cubeYaw = presentYaw;
        rightPos.x = wp.rightTopContactUFB.x;
        rightPos.y = wp.rightTopContactUFB.y;
        rightPitch = -Math.PI / 2;
        rightRoll = 0;
        leftPos.x = leftClearX;
        leftPos.y = cubePos.y;
        leftJawOpen = 1;
        leftRoll = lerp(leftTwistTarget, 0, tQuint);
        if (useDynamicJaws) {
          rightFrontJaw = uFbRightFrontJaw;
          rightRearJaw = uFbRightRearJaw;
          leftFrontJaw = lerp(fbLeftFrontJaw, curL.jawPos, tQuint);
          leftRearJaw = lerp(fbLeftRearJaw, curL.jawNeg, tQuint);
        }
        break;
      case 'fb_restore_cube':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        cubeYaw = lerp(presentYaw, 0, tQuint);
        rightPos.x = wp.rightTopContactUFB.x;
        rightPos.y = wp.rightTopContactUFB.y;
        rightPitch = -Math.PI / 2;
        rightRoll = presentYaw * tQuint;
        leftPos.x = leftClearX;
        leftPos.y = cubePos.y;
        leftJawOpen = 1;
        if (useDynamicJaws) {
          rightFrontJaw = uFbRightFrontJaw;
          rightRearJaw = uFbRightRearJaw;
          leftFrontJaw = curL.jawPos;
          leftRearJaw = curL.jawNeg;
        }
        break;
      case 'fb_advance_reclamp_left':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        rightPos.x = wp.rightTopContactUFB.x;
        rightPos.y = wp.rightTopContactUFB.y;
        rightPitch = -Math.PI / 2;
        rightRoll = presentYaw;
        leftPos.x = lerp(
          leftClearX,
          leftAtCurLX,
          easeInOutQuint(clamp01(rawT / 0.58)),
        );
        leftPos.y = cubePos.y;
        leftJawOpen = lerp(1, 0, easeInOutCubic(clamp01((rawT - 0.48) / 0.52)));
        if (useDynamicJaws) {
          rightFrontJaw = uFbRightFrontJaw;
          rightRearJaw = uFbRightRearJaw;
          leftFrontJaw = curL.jawPos;
          leftRearJaw = curL.jawNeg;
        }
        break;
      case 'fb_release_top':
        cubePos.x = wp.cubeTopPos.x;
        cubePos.y = wp.cubeTopPos.y;
        leftPos.x = leftAtCurLX;
        leftPos.y = cubePos.y;
        rightPos.x = wp.rightTopContactUFB.x;
        rightPos.y = lerp(
          wp.rightTopContactUFB.y,
          wp.rightTopClearU.y,
          easeInOutQuint(clamp01((rawT - 0.35) / 0.65)),
        );
        rightPitch = -Math.PI / 2;
        rightRoll = presentYaw;
        rightJawOpen = easeInOutCubic(clamp01(rawT / 0.48));
        if (useDynamicJaws) {
          rightFrontJaw = uFbRightFrontJaw;
          rightRearJaw = uFbRightRearJaw;
          leftFrontJaw = curL.jawPos;
          leftRearJaw = curL.jawNeg;
        }
        break;
      case 'fb_right_to_side':
        cubePos.x = lerp(wp.cubeTopPos.x, 0, tQuint);
        cubePos.y = lerp(wp.cubeTopPos.y, holdY, tQuint);
        leftPos.x = cubePos.x - curL.stripNormal;
        leftPos.y = cubePos.y;
        evalCubicBezier3(
          wp.rightTopClearU,
          wp.rightTopArc2,
          wp.rightTopArc1,
          wp.rightSideClearCur,
          tQuint,
          rightPos,
        );
        rightPitch = lerp(-Math.PI / 2, 0, easeInOutCubic(clamp01(rawT / 0.86)));
        rightRoll = lerp(presentYaw, 0, tQuint);
        rightJawOpen = 1;
        if (useDynamicJaws) {
          rightFrontJaw = lerp(uFbRightFrontJaw, curR.jawPos, tQuint);
          rightRearJaw = lerp(uFbRightRearJaw, curR.jawNeg, tQuint);
          leftFrontJaw = curL.jawPos;
          leftRearJaw = curL.jawNeg;
        }
        break;
      case 'fb_reclamp_right':
        leftPos.x = -curL.stripNormal;
        rightPos.x = lerp(
          wp.rightSideClearCur.x,
          wp.rightClampHoldCur.x,
          easeInOutQuint(clamp01(rawT / 0.56)),
        );
        rightJawOpen = lerp(1, 0, easeInOutCubic(clamp01((rawT - 0.48) / 0.52)));
        if (useDynamicJaws) {
          rightFrontJaw = curR.jawPos;
          rightRearJaw = curR.jawNeg;
          leftFrontJaw = curL.jawPos;
          leftRearJaw = curL.jawNeg;
        }
        break;
    }

    return {
      leftPos,
      rightPos,
      cubePos,
      cubePitch,
      cubeYaw,
      leftPitch,
      rightPitch,
      leftRoll,
      rightRoll,
      leftJawOpen,
      rightJawOpen,
      leftFrontJaw,
      leftRearJaw,
      rightFrontJaw,
      rightRearJaw,
      activeFaceTurn,
    };
  }

  private startContinuousScramble(): void {
    this.continuousScrambleActive = true;
    this.pendingContinuousScramble = false;
    this.pendingSolveQueue = null;
    this.stopScrambleRequested = false;
    this.justSolvedFlag = false;
    this.moveQueue = [];
    this.pendingMoveQueue = null;
    this.currentMoveIndex = 0;
    this.solveTotalMoves = 0;
    this.loadMoveNotation(this.scrambleGenerator.next(this.puzzleType));
    this.transitionTo('SCRAMBLING');
  }

  private startMoveSequence(sequence: CubeMoveNotation[]): void {
    this.continuousScrambleActive = false;
    this.pendingContinuousScramble = false;
    this.pendingSolveQueue = null;
    this.stopScrambleRequested = false;
    this.justSolvedFlag = false;
    this.moveQueue = sequence;
    this.pendingMoveQueue = null;
    this.currentMoveIndex = 0;
    this.solveTotalMoves = 0;
    const first = this.moveQueue[0];
    if (first) {
      this.scrambleGenerator.recordExternalFace(getMoveSpec(first).face);
      this.loadMoveNotation(first);
      this.transitionTo('SCRAMBLING');
    }
  }

  private startSolveSequence(solution: CubeMoveNotation[]): void {
    this.continuousScrambleActive = false;
    this.pendingContinuousScramble = false;
    this.pendingMoveQueue = null;
    this.pendingSolveQueue = null;
    this.stopScrambleRequested = false;
    this.justSolvedFlag = false;
    this.moveQueue = solution;
    this.currentMoveIndex = 0;
    this.solveTotalMoves = solution.length;
    const first = this.moveQueue[0];
    if (first) {
      this.loadMoveNotation(first);
      this.transitionTo('SOLVING');
    }
  }

  private loadMoveNotation(notation: CubeMoveNotation): void {
    this.currentMoveSpec = getMoveSpec(notation);
    this.currentSteps = buildMoveSteps(this.currentMoveSpec, this.puzzleType);
    this.currentStepIndex = 0;
    this.stepElapsed = 0;
    this.turnIdCounter += 1;
    this.currentTurnId = this.turnIdCounter;
    this.physicalTurnIdCounter += 1;
    this.activePhysicalTurnId = this.physicalTurnIdCounter;
    this.twistStartBounds = cloneBoundsSnapshot(this.activeBounds);
  }

  /**
   * Advances active SCRAMBLING or SOLVING micro-steps.
   * Returns `true` if a SOLVING sequence finished during this call.
   */
  private advanceActiveMove(
    dt: number,
    committedMoves: CubeMoveNotation[],
    committedPhysicalMoves: CommittedMoveEvent[],
  ): boolean {
    this.stepElapsed += dt;
    let solvedNow = false;

    while (this.state === 'SCRAMBLING' || this.state === 'SOLVING') {
      const isSolving = this.state === 'SOLVING';
      const step = this.currentSteps[this.currentStepIndex];
      if (!step) {
        if (isSolving) {
          this.finishSolve();
          solvedNow = true;
        } else {
          this.finishScramble();
        }
        break;
      }
      if (this.stepElapsed < step.duration) {
        break;
      }

      const overflow = this.stepElapsed - step.duration;
      if (step.isTwist && this.currentMoveSpec) {
        const physicalMove = step.physicalMove ?? this.currentMoveSpec.notation;
        const recordsLogical = step.recordsLogicalMove !== false;
        const logicalMove = recordsLogical
          ? this.currentMoveSpec.notation
          : null;
        committedPhysicalMoves.push({physicalMove, logicalMove});
        if (logicalMove !== null) {
          committedMoves.push(logicalMove);
          if (!isSolving) {
            this.totalCommittedMoves += 1;
            this.scrambledFlag = true;
          }
        }
        this.physicalTurnIdCounter += 1;
        this.activePhysicalTurnId = this.physicalTurnIdCounter;
      }

      this.currentStepIndex += 1;
      if (this.currentStepIndex < this.currentSteps.length) {
        this.stepElapsed = overflow;
      } else {
        if (!isSolving && this.stopScrambleRequested) {
          this.finishScramble();
          break;
        }

        if (!isSolving && this.continuousScrambleActive) {
          const nextMove = this.scrambleGenerator.next(this.puzzleType);
          this.loadMoveNotation(nextMove);
          this.stepElapsed = overflow;
          this.notify();
        } else {
          this.currentMoveIndex += 1;
          if (this.currentMoveIndex < this.moveQueue.length) {
            const nextMove = this.moveQueue[this.currentMoveIndex];
            if (!isSolving) {
              this.scrambleGenerator.recordExternalFace(getMoveSpec(nextMove).face);
            }
            this.loadMoveNotation(nextMove);
            this.stepElapsed = overflow;
            this.notify();
          } else if (isSolving) {
            this.finishSolve(overflow);
            solvedNow = true;
            break;
          } else {
            this.finishScramble();
            break;
          }
        }
      }
    }

    return solvedNow;
  }

  private finishScramble(): void {
    this.continuousScrambleActive = false;
    this.stopScrambleRequested = false;
    this.moveQueue = [];
    this.currentMoveSpec = null;
    this.currentSteps = [];
    this.currentStepIndex = 0;
    this.stepElapsed = 0;
    this.transitionTo('HOLDING');
  }

  private finishSolve(carryElapsed = 0): void {
    this.continuousScrambleActive = false;
    this.stopScrambleRequested = false;
    this.moveQueue = [];
    this.currentMoveSpec = null;
    this.currentSteps = [];
    this.currentStepIndex = 0;
    this.stepElapsed = 0;
    this.scrambledFlag = false;
    this.justSolvedFlag = true;
    this.totalCommittedMoves = 0;
    this.solveTotalMoves = 0;
    this.transitionTo('CELEBRATING', carryElapsed);
  }

  private getPhaseDuration(state: MachineState): number {
    switch (state) {
      case 'APPROACHING':
        return this.durations.approach;
      case 'GRIPPING':
        return this.durations.grip;
      case 'LIFTING':
        return this.durations.lift;
      case 'CELEBRATING':
        return this.durations.celebrate;
      case 'LOWERING':
        return this.durations.lower;
      case 'RELEASING':
        return this.durations.release;
      case 'RETURNING':
        return this.durations.returnHome;
      case 'SWAPPING':
        return this.durations.swap;
      default:
        return 0;
    }
  }

  private getNextState(state: MachineState): MachineState | null {
    switch (state) {
      case 'APPROACHING':
        return 'GRIPPING';
      case 'GRIPPING':
        return 'LIFTING';
      case 'LIFTING':
        return 'HOLDING';
      case 'CELEBRATING':
        return 'HOLDING';
      case 'LOWERING':
        return 'RELEASING';
      case 'RELEASING':
        return 'RETURNING';
      case 'RETURNING':
        return 'STANDBY';
      case 'SWAPPING':
        return 'STANDBY';
      default:
        return null;
    }
  }

  private advancePhasesIfComplete(
    committedMoves: CubeMoveNotation[],
    committedPhysicalMoves: CommittedMoveEvent[],
  ): {
    didSolveMove: boolean;
    solvedNow: boolean;
    commitPuzzleSwap: PuzzleType | null;
  } {
    let didSolveMove = false;
    let solvedNow = false;
    let commitPuzzleSwap: PuzzleType | null = null;

    while (
      isMachineBusy(this.state) &&
      this.state !== 'SCRAMBLING' &&
      this.state !== 'SOLVING'
    ) {
      const duration = this.getPhaseDuration(this.state);
      if (duration <= 0 || this.phaseElapsed < duration) {
        break;
      }

      // If SWAPPING completed inside a single large dt step, ensure swap still commits!
      if (this.state === 'SWAPPING' && !this.swapCommitted) {
        commitPuzzleSwap = this.applySwapCommit();
      }

      const overflow = this.phaseElapsed - duration;
      const next = this.getNextState(this.state);
      if (!next) {
        this.phaseElapsed = duration;
        break;
      }

      // If user requested Manual Mode while HOLDING, Put Down finished -> land in Manual Mode Lab Standby!
      if (next === 'STANDBY' && this.pendingManualMode) {
        this.pendingManualMode = false;
        this.interactionMode = 'manual';
        this.manualPoseBlend = 1;
      }

      // If user clicked the Puzzle Switcher while HOLDING, Put Down finished -> seamlessly enter SWAPPING!
      if (next === 'STANDBY' && this.pendingPuzzleSwap !== null) {
        this.startSwapTo(this.pendingPuzzleSwap, overflow);
        continue;
      }

      if (next === 'STANDBY' && this.state === 'SWAPPING') {
        this.swapTargetPuzzle = null;
        this.swapCommitted = false;
      }

      // If solve originated from Manual Mode ("Hand to Robot"), automatically return cube to pedestal after CELEBRATING!
      if (
        this.state === 'CELEBRATING' &&
        next === 'HOLDING' &&
        this.returnToPedestalAfterSolve
      ) {
        this.returnToPedestalAfterSolve = false;
        this.transitionTo('LOWERING', overflow);
        continue;
      }

      // Seamless Auto-Lift Integration: once LIFTING reaches HOLDING, immediately start scrambling or solving!
      if (next === 'HOLDING' && this.pendingContinuousScramble) {
        this.startContinuousScramble();
        if (overflow > 0) {
          this.advanceActiveMove(
            overflow,
            committedMoves,
            committedPhysicalMoves,
          );
        }
        break;
      }
      if (
        next === 'HOLDING' &&
        this.pendingMoveQueue &&
        this.pendingMoveQueue.length > 0
      ) {
        const queued = this.pendingMoveQueue;
        this.startMoveSequence(queued);
        if (overflow > 0) {
          this.advanceActiveMove(
            overflow,
            committedMoves,
            committedPhysicalMoves,
          );
        }
        break;
      }
      if (
        next === 'HOLDING' &&
        this.pendingSolveQueue &&
        this.pendingSolveQueue.length > 0
      ) {
        const solution = this.pendingSolveQueue;
        this.startSolveSequence(solution);
        didSolveMove = true;
        if (overflow > 0) {
          solvedNow = this.advanceActiveMove(
            overflow,
            committedMoves,
            committedPhysicalMoves,
          );
        }
        break;
      }

      this.transitionTo(next, overflow);
    }

    return {didSolveMove, solvedNow, commitPuzzleSwap};
  }

  private transitionTo(next: MachineState, carryElapsed = 0): void {
    this.state = next;
    this.phaseElapsed = isMachineBusy(next) ? carryElapsed : 0;
    this.notify();
  }

  private notify(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }
}
