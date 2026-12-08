import * as THREE from 'three';

import {RoboticsChoreography} from './animationState';
import type {RoboticsAudio} from './audio';
import {
  generateScrambleSequence,
  getInverseMove,
  getMoveSpec,
  type CubeMoveNotation,
} from './cubeMoves';
import {clamp01} from './kinematics';
import type {RoboticArm} from './RoboticArm';
import type {RubiksCube} from './RubiksCube';
import {CubeSolverService, PuzzleShadowState} from './solver';
import type {
  ArmJointAngles,
  InteractionMode,
  MachineSnapshot,
  MachineState,
  MotionSpeed,
  PuzzleType,
  TelemetrySnapshot,
} from './types';

export interface AnimationControllerConfig {
  leftArm: RoboticArm;
  rightArm: RoboticArm;
  rubiksCube: RubiksCube;
  cubeShadowMesh: THREE.Mesh;
  audio: RoboticsAudio;
}

const COMPUTING_STATUS_DELAY_MS = 50;
const BEST_SOLVE_STORAGE_KEY = 'cubebotics.bestSolveSec.v1';

const PUZZLE_LABELS: Record<PuzzleType, string> = {
  classic: 'Classic 3x3',
  mirror: 'Mirror Cube',
  domino: '3x3x2 Domino',
  revenge: '4x4x4 Revenge',
  void: 'Void Cube',
};

interface ActiveManualTwist {
  move: CubeMoveNotation;
  elapsed: number;
  duration: number;
  isUndo: boolean;
}

function easeOutCubic(t: number): number {
  const u = 1 - clamp01(t);
  return 1 - u * u * u;
}

function loadBestSolveTimes(): Partial<Record<PuzzleType, number>> {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return {};
    const raw = window.localStorage.getItem(BEST_SOLVE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const out: Partial<Record<PuzzleType, number>> = {};
    for (const key of ['classic', 'mirror', 'domino', 'revenge', 'void'] as const) {
      const val = parsed[key];
      if (typeof val === 'number' && Number.isFinite(val) && val > 0) {
        out[key] = val;
      }
    }
    return out;
  } catch {
    return {};
  }
}

function saveBestSolveTimes(times: Partial<Record<PuzzleType, number>>): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(BEST_SOLVE_STORAGE_KEY, JSON.stringify(times));
  } catch {
    // Ignore restricted/private-browsing storage errors
  }
}

function computeJointAngularDelta(
  prev: ArmJointAngles | null,
  cur: ArmJointAngles,
): number {
  if (!prev) return 0;
  return (
    Math.abs(cur.baseYaw - prev.baseYaw) +
    Math.abs(cur.shoulderPitch - prev.shoulderPitch) +
    Math.abs(cur.elbowPitch - prev.elbowPitch) +
    Math.abs(cur.wristPitch - prev.wristPitch) +
    Math.abs(cur.wristRoll - prev.wristRoll)
  );
}

/**
 * Coordinates the RoboticsChoreography state machine with the 3D RoboticArms,
 * RubiksCube (Classic 3x3, Mirror Cube, 3x3x2 Domino, 4x4x4 Revenge, Void Cube),
 * Manual drag-to-twist + Robot Handoff engine, shadow logical state + optimal solver,
 * live Robotics Telemetry (TPS, Solve Timer, Best Time), and procedural Web Audio.
 */
export class AnimationController {
  public readonly choreography: RoboticsChoreography;
  private readonly leftArm: RoboticArm;
  private readonly rightArm: RoboticArm;
  private readonly rubiksCube: RubiksCube;
  private readonly cubeShadowMesh: THREE.Mesh;
  private readonly audio: RoboticsAudio;
  private readonly shadowState: PuzzleShadowState;
  private readonly solver: CubeSolverService;

  private lastState: MachineState = 'STANDBY';
  private activeTurnId = -1;
  private unsubscribeAudio: () => void;

  // Race-free async solver & In-Flight Move Guard coordination
  private solveRequestId = 0;
  private pendingAutoSolveAfterTurn = false;
  private pendingReturnToPedestal = false;
  private computingBannerTimer: ReturnType<typeof setTimeout> | null = null;
  private prewarmTimer: ReturnType<typeof setTimeout> | null = null;
  private prewarmRafId: number | null = null;
  private disposed = false;

  // Manual Mode drag-to-twist animation & undo stack
  private activeManualTwist: ActiveManualTwist | null = null;
  private manualTwistQueue: Array<{move: CubeMoveNotation; isUndo: boolean}> = [];
  private manualUndoStack: CubeMoveNotation[] = [];
  private autoHandoffAfterManualQueue = false;

  // Real-time servo velocity & pneumatic clamp audio tracking
  private prevLeftAngles: ArmJointAngles | null = null;
  private prevRightAngles: ArmJointAngles | null = null;
  private prevLeftClamped = false;
  private prevRightClamped = false;

  // Live Robotics Telemetry (TPS, Solve Timer, Best Auto-Solve per puzzle)
  private elapsedClockSec = 0;
  private moveTimestamps: number[] = [];
  private lastMoveNotation = '—';
  private solveTimerSec = 0;
  private solveMovesCompleted = 0;
  private solveMovesRemaining = 0;
  private bestSolveTimes: Partial<Record<PuzzleType, number>> = loadBestSolveTimes();
  private lastTelemetryNotifyClock = 0;

  constructor(config: AnimationControllerConfig) {
    this.leftArm = config.leftArm;
    this.rightArm = config.rightArm;
    this.rubiksCube = config.rubiksCube;
    this.cubeShadowMesh = config.cubeShadowMesh;
    this.audio = config.audio;

    this.shadowState = new PuzzleShadowState(this.rubiksCube.getPuzzleType());
    this.solver = new CubeSolverService();

    this.choreography = new RoboticsChoreography();
    this.choreography.syncPuzzleBounds(this.rubiksCube.getBoundsSnapshot());
    this.pushTelemetrySnapshot(false);

    this.unsubscribeAudio = this.choreography.subscribe((snapshot) => {
      if (snapshot.state !== this.lastState) {
        const prev = this.lastState;
        this.lastState = snapshot.state;
        this.audio.playTransitionCue(snapshot.state);

        // Start / finalize Solve Timer accurately on SOLVING transitions
        if (snapshot.state === 'SOLVING') {
          this.solveTimerSec = 0;
          this.solveMovesCompleted = 0;
          this.solveMovesRemaining = snapshot.solveProgress?.totalMoves ?? 0;
        } else if (prev === 'SOLVING' && snapshot.state === 'CELEBRATING') {
          this.recordBestSolveIfImproved(snapshot.puzzleType, this.solveTimerSec);
          this.solveMovesRemaining = 0;
        }
      }
      this.leftArm.setLedMode(snapshot.ledMode);
      this.rightArm.setLedMode(snapshot.ledMode);
    });

    // Apply initial poised standby pose immediately on frame 0
    this.applyFrame(this.choreography.evaluateFrame(), 0.016);

    // Pre-warm the Kociemba solver Web Worker silently after first render so boot never blocks
    this.scheduleSolverPrewarm();
  }

  getSnapshot(): MachineSnapshot {
    this.pushTelemetrySnapshot(false);
    return this.choreography.getSnapshot();
  }

  getPuzzleType(): PuzzleType {
    return this.choreography.getPuzzleType();
  }

  getInteractionMode(): InteractionMode {
    return this.choreography.getInteractionMode();
  }

  subscribe(listener: (snapshot: MachineSnapshot) => void): () => void {
    return this.choreography.subscribe(listener);
  }

  /** Switches between Robot Mode and unobstructed Manual Mode (retracting arms cleanly). */
  setInteractionMode(mode: InteractionMode): boolean {
    this.audio.unlock();
    if (this.activeManualTwist || this.manualTwistQueue.length > 0) {
      return false;
    }
    return this.choreography.setInteractionMode(mode);
  }

  /** Triggers Pick Up or Put Down depending on whether the cube is currently held. */
  togglePickUpPutDown(): boolean {
    this.audio.unlock();
    if (this.activeManualTwist || this.manualTwistQueue.length > 0) {
      return false;
    }
    return this.choreography.triggerPrimaryAction();
  }

  /**
   * Switches between all 5 puzzle variants cleanly.
   * Cancels any pending solver computation or manual queue before swapping.
   */
  requestPuzzleSwitch(target: PuzzleType): boolean {
    this.audio.unlock();
    if (
      target === this.choreography.getPuzzleType() ||
      this.activeManualTwist !== null
    ) {
      return false;
    }
    this.manualTwistQueue.length = 0;
    this.autoHandoffAfterManualQueue = false;
    this.cancelPendingSolve();
    return this.choreography.requestPuzzleSwitch(target);
  }

  /**
   * Toggles indefinite continuous scrambling ("Scramble" ↔ "Stop Scramble"):
   * auto-lifts from STANDBY, resumes smoothly from HOLDING, or requests a graceful stop if active.
   */
  toggleScramble(): boolean {
    this.audio.unlock();
    if (this.activeManualTwist || this.manualTwistQueue.length > 0) {
      return false;
    }
    if (this.pendingAutoSolveAfterTurn) {
      this.pendingAutoSolveAfterTurn = false;
    }
    this.solveTimerSec = 0;
    return this.choreography.toggleScramble();
  }

  /** Requests a graceful stop after the currently executing face turn finishes. */
  requestStopScramble(): boolean {
    return this.choreography.requestStopScramble();
  }

  /**
   * Triggers either continuous scrambling or an explicit deterministic move queue.
   * Automatically lifts the cube first if currently resting in STANDBY.
   */
  triggerScramble(customSequence?: CubeMoveNotation[]): boolean {
    this.audio.unlock();
    if (this.activeManualTwist || this.manualTwistQueue.length > 0) {
      return false;
    }
    this.solveTimerSec = 0;
    return this.choreography.triggerScramble(customSequence);
  }

  /**
   * Executes a smooth animated manual face/slice twist right on the pedestal
   * with magnetic detent snap, zero-drift commit, shadow state sync, and undo stack update.
   */
  executeManualTwist(move: CubeMoveNotation): boolean {
    this.audio.unlock();
    const state = this.choreography.getState();
    if (state !== 'STANDBY' || this.choreography.isComputingSolve()) {
      return false;
    }
    if (this.manualTwistQueue.length >= 24) {
      return false;
    }
    this.solveTimerSec = 0;
    this.manualTwistQueue.push({move, isUndo: false});
    this.pumpManualTwistQueue();
    return true;
  }

  /** Undoes the most recent manual twist with a smooth reverse animation (`Ctrl+Z` / `Cmd+Z`). */
  undoManualTwist(): boolean {
    this.audio.unlock();
    const state = this.choreography.getState();
    if (
      state !== 'STANDBY' ||
      this.choreography.isComputingSolve() ||
      this.activeManualTwist !== null ||
      this.manualTwistQueue.length > 0 ||
      this.manualUndoStack.length === 0
    ) {
      return false;
    }
    const lastMove = this.manualUndoStack.pop()!;
    const inverse = getInverseMove(lastMove);
    this.manualTwistQueue.push({move: inverse, isUndo: true});
    this.pumpManualTwistQueue();
    return true;
  }

  /**
   * Quick Manual Mode demo helper: performs an 8-move manual scramble burst right on the pedestal
   * and seamlessly hands the cube off to the robotic arms for a full optimal Auto-Solve!
   */
  triggerManualScrambleAndSolve(): boolean {
    this.audio.unlock();
    const state = this.choreography.getState();
    if (
      state !== 'STANDBY' ||
      this.choreography.isComputingSolve() ||
      this.activeManualTwist !== null ||
      this.manualTwistQueue.length > 0
    ) {
      return false;
    }
    if (this.choreography.getInteractionMode() !== 'manual') {
      this.choreography.setInteractionMode('manual');
    }
    const puzzleType = this.choreography.getPuzzleType();
    const burst = generateScrambleSequence(Math.random, 8, puzzleType);
    this.solveTimerSec = 0;
    for (const move of burst) {
      this.manualTwistQueue.push({move, isUndo: false});
    }
    this.autoHandoffAfterManualQueue = true;
    this.pumpManualTwistQueue();
    return true;
  }

  /**
   * Launches the state-based optimal Auto-Solve engine with an In-Flight Move Guard
   * and seamless Manual Mode -> Robot Handoff (returning the solved cube to the pedestal).
   */
  triggerAutoSolve(): boolean {
    this.audio.unlock();
    if (
      this.choreography.isComputingSolve() ||
      this.pendingAutoSolveAfterTurn ||
      this.activeManualTwist !== null ||
      this.manualTwistQueue.length > 0
    ) {
      return false;
    }

    const state = this.choreography.getState();
    const fromManualMode =
      this.choreography.getInteractionMode() === 'manual' ||
      this.autoHandoffAfterManualQueue;

    // In-Flight Move Guard: let active atomic scramble turn finish & sync shadowState first
    if (state === 'SCRAMBLING') {
      this.pendingAutoSolveAfterTurn = true;
      this.pendingReturnToPedestal = false;
      const stopping = this.choreography.requestStopScramble();
      if (!stopping) {
        this.pendingAutoSolveAfterTurn = false;
        return false;
      }
      return true;
    }

    if (state !== 'STANDBY' && state !== 'HOLDING') {
      return false;
    }

    if (this.shadowState.isSolved()) {
      this.rubiksCube.clearMoveHistory();
      this.manualUndoStack.length = 0;
      return this.choreography.startPrecomputedSolve([]);
    }

    this.pendingReturnToPedestal = fromManualMode;
    this.launchOptimalSolve();
    return true;
  }

  /** Updates live Overclock playback speed multiplier [0.25x .. 4.0x] even mid-sequence. */
  setSpeedMultiplier(speed: MotionSpeed): void {
    this.choreography.setSpeedMultiplier(speed);
  }

  getSpeedMultiplier(): MotionSpeed {
    return this.choreography.getSpeedMultiplier();
  }

  isCubeSolved(): boolean {
    return this.rubiksCube.isSolved();
  }

  canRunCubeMoves(): boolean {
    return this.choreography.canPerformCubeMove();
  }

  /** Advances choreography, manual twists, live telemetry, and 3D transforms. */
  update(dt: number): void {
    const safeDt = Math.max(0, Math.min(dt, 0.25));
    this.elapsedClockSec += safeDt;

    if (this.choreography.getState() === 'SOLVING') {
      this.solveTimerSec += safeDt;
    }

    // Advance active manual pedestal twist animation (if any)
    this.stepManualTwist(safeDt);

    const frame = this.choreography.step(safeDt);
    this.applyFrame(frame, safeDt);

    // Refresh rolling TPS & live Solve Timer smoothly (~15 Hz while active)
    if (
      this.choreography.getState() === 'SOLVING' ||
      this.choreography.getState() === 'SCRAMBLING' ||
      this.moveTimestamps.length > 0
    ) {
      if (this.elapsedClockSec - this.lastTelemetryNotifyClock >= 0.065) {
        this.lastTelemetryNotifyClock = this.elapsedClockSec;
        this.pushTelemetrySnapshot(true);
      }
    }
  }

  private pumpManualTwistQueue(): void {
    if (this.activeManualTwist || this.manualTwistQueue.length === 0) return;
    const next = this.manualTwistQueue.shift()!;
    const spec = getMoveSpec(next.move);
    const speed = this.choreography.getSpeedMultiplier();
    const baseDur = spec.isHalfTurn ? 0.21 : 0.16;
    const duration = Math.max(0.065, baseDur / Math.max(0.65, Math.min(speed, 2.5)));

    this.activeManualTwist = {
      move: next.move,
      elapsed: 0,
      duration,
      isUndo: next.isUndo,
    };
    this.lastMoveNotation = next.move;
    this.rubiksCube.beginMove(next.move);
    this.audio.playFaceTwistCue(spec.prime, Math.max(1, speed));

    this.choreography.syncManualState({
      moveHistoryCount: this.rubiksCube.getMoveHistory().length,
      isSolved: this.shadowState.isSolved(),
      isTwisting: true,
      canUndo: this.manualUndoStack.length > 0,
    });
  }

  private stepManualTwist(dt: number): void {
    if (!this.activeManualTwist) return;
    this.activeManualTwist.elapsed += dt;
    const rawT = clamp01(
      this.activeManualTwist.elapsed / this.activeManualTwist.duration,
    );
    const eased = easeOutCubic(rawT);
    this.rubiksCube.setActiveMoveProgress(eased);

    if (rawT >= 1) {
      const finished = this.activeManualTwist;
      this.activeManualTwist = null;

      if (finished.isUndo) {
        this.rubiksCube.commitActiveMove(false);
        // Remove the undone move from RubiksCube's moveHistory if present
        if (this.rubiksCube.moveHistory.length > 0) {
          this.rubiksCube.moveHistory.pop();
        }
      } else {
        this.rubiksCube.commitActiveMove(true);
        this.manualUndoStack.push(finished.move);
      }

      this.shadowState.applyMove(finished.move);
      this.recordMoveTimestamp(finished.move);
      this.audio.playMagneticDetent(this.choreography.getSpeedMultiplier());
      this.choreography.syncPuzzleBounds(this.rubiksCube.getBoundsSnapshot());

      const isNowSolved = this.shadowState.isSolved();
      if (isNowSolved) {
        this.rubiksCube.clearMoveHistory();
        this.manualUndoStack.length = 0;
      }

      if (this.manualTwistQueue.length > 0) {
        this.pumpManualTwistQueue();
      } else {
        this.choreography.syncManualState({
          moveHistoryCount: this.rubiksCube.getMoveHistory().length,
          isSolved: isNowSolved,
          isTwisting: false,
          canUndo: this.manualUndoStack.length > 0,
        });
        this.pushTelemetrySnapshot(true);

        if (this.autoHandoffAfterManualQueue) {
          this.autoHandoffAfterManualQueue = false;
          if (!isNowSolved) {
            this.pendingReturnToPedestal = true;
            this.launchOptimalSolve();
          }
        }
      }
    }
  }

  private recordMoveTimestamp(notation: string): void {
    this.lastMoveNotation = notation;
    this.moveTimestamps.push(this.elapsedClockSec);
    const cutoff = this.elapsedClockSec - 2.5;
    while (this.moveTimestamps.length > 0 && this.moveTimestamps[0] < cutoff) {
      this.moveTimestamps.shift();
    }
  }

  private computeLiveTps(): number {
    const cutoff = this.elapsedClockSec - 2.5;
    while (this.moveTimestamps.length > 0 && this.moveTimestamps[0] < cutoff) {
      this.moveTimestamps.shift();
    }
    if (this.moveTimestamps.length === 0) return 0;
    const span = Math.max(
      0.45,
      this.elapsedClockSec - this.moveTimestamps[0],
    );
    return Math.round((this.moveTimestamps.length / span) * 10) / 10;
  }

  private recordBestSolveIfImproved(
    puzzleType: PuzzleType,
    durationSec: number,
  ): void {
    if (!Number.isFinite(durationSec) || durationSec <= 0.05) return;
    const rounded = Math.round(durationSec * 100) / 100;
    const prev = this.bestSolveTimes[puzzleType];
    if (prev === undefined || rounded < prev) {
      this.bestSolveTimes[puzzleType] = rounded;
      saveBestSolveTimes(this.bestSolveTimes);
    }
  }

  private pushTelemetrySnapshot(notifyListeners: boolean): void {
    const puzzleType = this.choreography.getPuzzleType();
    const state = this.choreography.getState();
    const snap = this.choreography.getSnapshot();

    let activeMove = this.lastMoveNotation;
    if (this.activeManualTwist) {
      activeMove = this.activeManualTwist.move;
    } else if (snap.scrambleProgress) {
      activeMove = snap.scrambleProgress.currentMove;
    } else if (snap.solveProgress) {
      activeMove = snap.solveProgress.currentMove;
    }

    const movesCompleted =
      state === 'SOLVING' || state === 'CELEBRATING'
        ? this.solveMovesCompleted
        : snap.moveHistoryCount;
    const movesRemaining =
      state === 'SOLVING'
        ? snap.solveProgress?.remainingMoves ?? this.solveMovesRemaining
        : 0;

    const telemetry: TelemetrySnapshot = {
      puzzleLabel: PUZZLE_LABELS[puzzleType],
      activeMoveNotation: activeMove,
      tps: this.computeLiveTps(),
      solveTimerSec: this.solveTimerSec,
      movesCompleted,
      movesRemaining,
      bestSolveSec: this.bestSolveTimes[puzzleType] ?? null,
    };

    this.choreography.setTelemetry(telemetry, notifyListeners);
  }

  private scheduleSolverPrewarm(): void {
    if (typeof window === 'undefined' || typeof requestAnimationFrame === 'undefined') {
      return;
    }
    this.prewarmRafId = requestAnimationFrame(() => {
      this.prewarmRafId = null;
      if (this.disposed) return;
      this.prewarmTimer = setTimeout(() => {
        this.prewarmTimer = null;
        if (!this.disposed) {
          this.solver.prewarm();
        }
      }, 150);
    });
  }

  private clearComputingBannerTimer(): void {
    if (this.computingBannerTimer !== null) {
      clearTimeout(this.computingBannerTimer);
      this.computingBannerTimer = null;
    }
  }

  private cancelPendingSolve(): void {
    this.pendingAutoSolveAfterTurn = false;
    this.pendingReturnToPedestal = false;
    this.solveRequestId += 1;
    this.clearComputingBannerTimer();
    this.solver.cancelPendingJobs();
    if (this.choreography.isComputingSolve()) {
      this.choreography.setComputingSolve(false, false);
    }
  }

  private launchOptimalSolve(): void {
    const requestId = ++this.solveRequestId;
    const stateSnapshot = this.shadowState.clone();
    const fallbackHistory = [...this.rubiksCube.getMoveHistory()];
    const returnToPedestal = this.pendingReturnToPedestal;

    if (stateSnapshot.isSolved()) {
      this.rubiksCube.clearMoveHistory();
      this.manualUndoStack.length = 0;
      this.choreography.startPrecomputedSolve([]);
      return;
    }

    this.choreography.setComputingSolve(true, false);
    this.clearComputingBannerTimer();
    this.computingBannerTimer = setTimeout(() => {
      this.computingBannerTimer = null;
      if (!this.disposed && requestId === this.solveRequestId) {
        this.choreography.setComputingSolve(true, true);
      }
    }, COMPUTING_STATUS_DELAY_MS);

    void this.solver.solve(stateSnapshot, fallbackHistory).then((result) => {
      this.clearComputingBannerTimer();
      if (this.disposed || requestId !== this.solveRequestId || result.cancelled) {
        return;
      }
      if (result.moves.length === 0) {
        this.rubiksCube.clearMoveHistory();
        this.manualUndoStack.length = 0;
      }
      this.solveMovesCompleted = 0;
      this.solveMovesRemaining = result.moves.length;
      this.solveTimerSec = 0;
      this.choreography.startPrecomputedSolve(result.moves, {returnToPedestal});
      this.pushTelemetrySnapshot(false);
    });
  }

  private applyFrame(
    frame: ReturnType<RoboticsChoreography['evaluateFrame']>,
    dt: number,
  ): void {
    let activeFrame = frame;

    // 0. Rebuild puzzle geometry mid-swap while scaled down to 0 and immediately sync new bounds
    if (activeFrame.commitPuzzleSwap) {
      this.activeTurnId = -1;
      this.activeManualTwist = null;
      this.manualTwistQueue.length = 0;
      this.manualUndoStack.length = 0;
      this.autoHandoffAfterManualQueue = false;
      this.lastMoveNotation = '—';
      this.solveTimerSec = 0;
      this.solveMovesCompleted = 0;
      this.solveMovesRemaining = 0;
      this.moveTimestamps.length = 0;
      this.cancelPendingSolve();
      this.rubiksCube.setPuzzleType(activeFrame.commitPuzzleSwap);
      this.shadowState.reset(activeFrame.commitPuzzleSwap);
      this.choreography.syncPuzzleBounds(this.rubiksCube.getBoundsSnapshot());
      this.pushTelemetrySnapshot(false);
      activeFrame = this.choreography.evaluateFrame();
      this.audio.playMagneticDetent(1);
    }

    const recordHistory = activeFrame.committedMovesRecordHistory;

    // 1. Commit any physical layer turns that finished during this frame step (zero skipped moves)
    if (activeFrame.committedPhysicalMoves.length > 0) {
      for (const evt of activeFrame.committedPhysicalMoves) {
        const shouldRecord = recordHistory && evt.logicalMove !== null;
        if (this.activeTurnId === -1) {
          this.rubiksCube.applyMoveInstant(
            evt.physicalMove,
            shouldRecord,
            evt.logicalMove ?? undefined,
          );
        } else {
          this.rubiksCube.commitActiveMove(
            shouldRecord,
            evt.logicalMove ?? undefined,
          );
          this.activeTurnId = -1;
        }
        if (evt.logicalMove !== null) {
          this.shadowState.applyMove(evt.logicalMove);
          this.recordMoveTimestamp(evt.logicalMove);
          if (!recordHistory) {
            this.solveMovesCompleted += 1;
          }
        }
        this.audio.playMagneticDetent(activeFrame.snapshot.speedMultiplier);
      }
      // Measure live asymmetric outer surface extents immediately after cubies snap to grid
      this.choreography.syncPuzzleBounds(this.rubiksCube.getBoundsSnapshot());
      this.pushTelemetrySnapshot(false);
    }

    // 2. Clear accumulated moveHistory & reset shadow state once Auto-Solve completes
    if (activeFrame.clearHistoryOnFinish) {
      this.rubiksCube.clearMoveHistory();
      this.manualUndoStack.length = 0;
      this.shadowState.reset(this.rubiksCube.getPuzzleType());
      this.pushTelemetrySnapshot(false);
    }

    // 2b. In-Flight Move Guard handoff: once stopping scramble settles in HOLDING, solve synced state
    if (
      this.pendingAutoSolveAfterTurn &&
      activeFrame.snapshot.state === 'HOLDING'
    ) {
      this.pendingAutoSolveAfterTurn = false;
      this.launchOptimalSolve();
      activeFrame = this.choreography.evaluateFrame();
    }

    // 3. Drive live active face-turn pivot in exact lockstep with the twisting gripper wrist
    if (activeFrame.activeFaceTurn) {
      if (this.activeTurnId !== activeFrame.activeFaceTurn.turnId) {
        this.activeTurnId = activeFrame.activeFaceTurn.turnId;
        this.lastMoveNotation = activeFrame.activeFaceTurn.move;
        this.rubiksCube.beginMove(activeFrame.activeFaceTurn.move);
        this.audio.playFaceTwistCue(
          getMoveSpec(activeFrame.activeFaceTurn.move).prime,
          activeFrame.snapshot.speedMultiplier,
        );
      }
      this.rubiksCube.setActiveMoveProgress(
        activeFrame.activeFaceTurn.easedProgress,
        activeFrame.activeFaceTurn.angleSign ?? 1,
      );
    }

    // 4. Drive real-time velocity-modulated stepper-motor servo whir & pneumatic clamp actuation cues
    if (dt > 1e-4) {
      const leftDelta = computeJointAngularDelta(
        this.prevLeftAngles,
        activeFrame.leftAngles,
      );
      const rightDelta = computeJointAngularDelta(
        this.prevRightAngles,
        activeFrame.rightAngles,
      );
      const angularSpeed = (leftDelta + rightDelta) / dt;
      this.audio.updateServoMotion(angularSpeed);

      const leftClamped = activeFrame.leftAngles.jawOpen < 0.25;
      const rightClamped = activeFrame.rightAngles.jawOpen < 0.25;
      if (
        this.prevLeftAngles !== null &&
        (activeFrame.snapshot.state === 'SCRAMBLING' ||
          activeFrame.snapshot.state === 'SOLVING')
      ) {
        if (leftClamped !== this.prevLeftClamped) {
          this.audio.playClampActuation(leftClamped);
        } else if (rightClamped !== this.prevRightClamped) {
          this.audio.playClampActuation(rightClamped);
        }
      }
      this.prevLeftClamped = leftClamped;
      this.prevRightClamped = rightClamped;
    }
    this.prevLeftAngles = {...activeFrame.leftAngles};
    this.prevRightAngles = {...activeFrame.rightAngles};

    // 5. Apply arm joint angles & LED visuals
    this.leftArm.applyJointAngles(activeFrame.leftAngles);
    this.rightArm.applyJointAngles(activeFrame.rightAngles);

    this.leftArm.updateVisuals(dt);
    this.rightArm.updateVisuals(dt);

    // 6. Position, orient & scale the active puzzle rigidly at the gripper midpoint or pad
    this.rubiksCube.position.set(
      activeFrame.cubePosition.x,
      activeFrame.cubePosition.y,
      activeFrame.cubePosition.z,
    );
    this.rubiksCube.rotation.set(activeFrame.cubePitch, activeFrame.cubeYaw, 0);
    this.rubiksCube.scale.setScalar(activeFrame.cubeScale);

    // 7. Softly expand, translate, and soften the radial contact shadow on the pad
    const liftNorm = Math.min(1, activeFrame.cubeLiftHeight / 0.28);
    const shadowScale = (1 + liftNorm * 0.42) * Math.max(0.15, activeFrame.cubeScale);
    this.cubeShadowMesh.scale.setScalar(shadowScale);
    this.cubeShadowMesh.position.x = activeFrame.cubePosition.x * 0.65;
    const mat = this.cubeShadowMesh.material as THREE.MeshBasicMaterial;
    mat.opacity = 0.56 * (1 - liftNorm * 0.62) * activeFrame.cubeScale;
  }

  dispose(): void {
    this.disposed = true;
    if (this.prewarmRafId !== null && typeof cancelAnimationFrame !== 'undefined') {
      cancelAnimationFrame(this.prewarmRafId);
      this.prewarmRafId = null;
    }
    if (this.prewarmTimer !== null) {
      clearTimeout(this.prewarmTimer);
      this.prewarmTimer = null;
    }
    this.cancelPendingSolve();
    this.solver.dispose();
    this.unsubscribeAudio();
  }
}
