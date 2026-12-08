import type {CubeMoveNotation} from './cubeMoves';

export type PuzzleType = 'classic' | 'mirror' | 'domino' | 'revenge' | 'void';

export type InteractionMode = 'robot' | 'manual';

export type CameraPreset = 'overview' | 'macro' | 'overhead' | 'director';

export type MachineState =
  | 'STANDBY'
  | 'APPROACHING'
  | 'GRIPPING'
  | 'LIFTING'
  | 'HOLDING'
  | 'SCRAMBLING'
  | 'SOLVING'
  | 'CELEBRATING'
  | 'LOWERING'
  | 'RELEASING'
  | 'RETURNING'
  | 'SWAPPING';

export type ArmLedMode =
  | 'idle'
  | 'moving'
  | 'gripping'
  | 'scrambling'
  | 'solving'
  | 'celebrating';

export type ArmSide = 'left' | 'right';

export type MotionSpeed = number;

export type FaceAxis = 'x' | 'y' | 'z';
export type StandardLayer = -1 | 0 | 1;
export type FaceLayer = -1.5 | -1 | -0.5 | 0 | 0.5 | 1 | 1.5;

export interface CubieCoord {
  x: FaceLayer;
  y: FaceLayer;
  z: FaceLayer;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Exact outer surface measurements of one face's gripped 3-cubie strip and full 9-cubie face
 * in cube-local space (relative to core `(0, 0, 0)`).
 */
export interface FaceStripMetrics {
  /** Distance from core to outermost point of the 3-cubie gripped strip along face normal (> 0). */
  stripNormal: number;
  /** Distance from core to outermost point of all 9 cubies on this face along face normal (> 0). */
  faceNormal: number;
  /** Positive-side extent along the jaw-sliding axis of the gripped strip (> 0). */
  jawPos: number;
  /** Negative-side extent (as positive distance) along the jaw-sliding axis of the gripped strip (> 0). */
  jawNeg: number;
}

export interface PuzzleBoundsSnapshot {
  puzzleType: PuzzleType;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  minZ: number;
  maxZ: number;
  /** Maximum 2D diagonal extent around core (0, 0, 0) for spin/unwind clearance scaling. */
  maxSpinRadius: number;
  faces: {
    L: FaceStripMetrics;
    R: FaceStripMetrics;
    U: FaceStripMetrics;
    D: FaceStripMetrics;
    F: FaceStripMetrics;
    B: FaceStripMetrics;
    /** +Y face strip along X (z=0), used when Right arm stabilizes middle slice during F/B. */
    U_FB: FaceStripMetrics;
  };
}

export interface ArmJointAngles {
  /** Turret yaw rotation around Y axis (radians). 0 points toward cube along ±X. */
  baseYaw: number;
  /** Shoulder elevation angle measured from horizontal inward direction (radians). */
  shoulderPitch: number;
  /** Relative elbow pitch angle from lower boom to forearm (radians, negative bends downward). */
  elbowPitch: number;
  /** Relative wrist pitch angle keeping the gripper aligned in world space (radians). */
  wristPitch: number;
  /** Wrist roll around the gripper's inward axis (radians). */
  wristRoll: number;
  /** Normalized jaw opening: 0 = exact clamp contact on cube, 1 = fully open standby. */
  jawOpen: number;
  /** Optional live front (+Z) jaw clamp distance from wrist center when jawOpen = 0 (defaults to CUBE_OUTER_HALF). */
  frontJawExtent?: number;
  /** Optional live rear (-Z) jaw clamp distance from wrist center when jawOpen = 0 (defaults to CUBE_OUTER_HALF). */
  rearJawExtent?: number;
}

export type ScrambleButtonMode = 'start' | 'stop' | 'busy';

export interface ScrambleProgress {
  /** 1-based open-ended live move number across scramble sessions. */
  moveNumber: number;
  currentMove: CubeMoveNotation;
  isStopping: boolean;
}

export interface SolveProgress {
  /** 1-based index of the currently executing solve move. */
  currentMoveNumber: number;
  /** Moves remaining including the currently executing move. */
  remainingMoves: number;
  totalMoves: number;
  currentMove: CubeMoveNotation;
}

export interface TelemetrySnapshot {
  puzzleLabel: string;
  activeMoveNotation: string;
  tps: number;
  solveTimerSec: number;
  movesCompleted: number;
  movesRemaining: number;
  bestSolveSec: number | null;
}

export interface MachineSnapshot {
  state: MachineState;
  puzzleType: PuzzleType;
  interactionMode: InteractionMode;
  statusLabel: string;
  ledMode: ArmLedMode;
  isBusy: boolean;
  isHolding: boolean;
  isScrambled: boolean;
  isScrambling: boolean;
  isStoppingScramble: boolean;
  isSolving: boolean;
  isComputingSolve: boolean;
  showComputingStatus: boolean;
  isSolvedBadge: boolean;
  isManualTwisting: boolean;
  canUndoManual: boolean;
  primaryButtonLabel: string;
  primaryButtonDisabled: boolean;
  scrambleButtonLabel: string;
  scrambleButtonMode: ScrambleButtonMode;
  scrambleButtonDisabled: boolean;
  solveButtonLabel: string;
  solveButtonDisabled: boolean;
  puzzleSwitcherDisabled: boolean;
  speedMultiplier: MotionSpeed;
  phaseProgress: number;
  scrambleProgress: ScrambleProgress | null;
  solveProgress: SolveProgress | null;
  moveHistoryCount: number;
  telemetry: TelemetrySnapshot;
}

export const MACHINE_STATUS_LABELS: Record<MachineState, string> = {
  STANDBY: 'STANDBY',
  APPROACHING: 'APPROACHING',
  GRIPPING: 'GRIPPING',
  LIFTING: 'GRIPPING — LIFTING',
  HOLDING: 'HOLDING — READY',
  SCRAMBLING: 'SCRAMBLING',
  SOLVING: 'SOLVING',
  CELEBRATING: 'SOLVED ✓',
  LOWERING: 'GRIPPING — LOWERING',
  RELEASING: 'RELEASING',
  RETURNING: 'RETURNING',
  SWAPPING: 'SWAPPING PUZZLE',
};

export function getArmLedMode(state: MachineState): ArmLedMode {
  switch (state) {
    case 'STANDBY':
    case 'SWAPPING':
      return 'idle';
    case 'APPROACHING':
    case 'RELEASING':
    case 'RETURNING':
      return 'moving';
    case 'SCRAMBLING':
      return 'scrambling';
    case 'SOLVING':
      return 'solving';
    case 'CELEBRATING':
      return 'celebrating';
    case 'GRIPPING':
    case 'LIFTING':
    case 'HOLDING':
    case 'LOWERING':
      return 'gripping';
  }
}

export function isMachineBusy(state: MachineState): boolean {
  return state !== 'STANDBY' && state !== 'HOLDING';
}
