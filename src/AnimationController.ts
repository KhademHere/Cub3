import * as THREE from 'three';

import {RoboticsChoreography} from './animationState';
import {getMoveSpec, type CubeMoveNotation} from './cubeMoves';
import type {RoboticArm} from './RoboticArm';
import type {RubiksCube} from './RubiksCube';
import type {ServoAudio} from './ServoAudio';
import {CubeSolverService, PuzzleShadowState} from './solver';
import type {
  MachineSnapshot,
  MachineState,
  MotionSpeed,
  PuzzleType,
} from './types';

export interface AnimationControllerConfig {
  leftArm: RoboticArm;
  rightArm: RoboticArm;
  rubiksCube: RubiksCube;
  cubeShadowMesh: THREE.Mesh;
  audio: ServoAudio;
}

const COMPUTING_STATUS_DELAY_MS = 50;

/**
 * Coordinates the RoboticsChoreography state machine with the 3D RoboticArms,
 * RubiksCube (Classic 3x3, Mirror Cube, 3x3x2 Domino Cuboid) face-turn pivot engine,
 * shadow logical state + optimal solver service, dynamic tabletop contact shadow,
 * and procedural servo audio.
 */
export class AnimationController {
  public readonly choreography: RoboticsChoreography;
  private readonly leftArm: RoboticArm;
  private readonly rightArm: RoboticArm;
  private readonly rubiksCube: RubiksCube;
  private readonly cubeShadowMesh: THREE.Mesh;
  private readonly audio: ServoAudio;
  private readonly shadowState: PuzzleShadowState;
  private readonly solver: CubeSolverService;

  private lastState: MachineState = 'STANDBY';
  private activeTurnId = -1;
  private unsubscribeAudio: () => void;

  // Race-free async solver & In-Flight Move Guard coordination
  private solveRequestId = 0;
  private pendingAutoSolveAfterTurn = false;
  private computingBannerTimer: ReturnType<typeof setTimeout> | null = null;
  private prewarmTimer: ReturnType<typeof setTimeout> | null = null;
  private prewarmRafId: number | null = null;
  private disposed = false;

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

    this.unsubscribeAudio = this.choreography.subscribe((snapshot) => {
      if (snapshot.state !== this.lastState) {
        this.lastState = snapshot.state;
        this.audio.playTransitionCue(snapshot.state);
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
    return this.choreography.getSnapshot();
  }

  getPuzzleType(): PuzzleType {
    return this.choreography.getPuzzleType();
  }

  subscribe(listener: (snapshot: MachineSnapshot) => void): () => void {
    return this.choreography.subscribe(listener);
  }

  /** Triggers Pick Up or Put Down depending on whether the cube is currently held. */
  togglePickUpPutDown(): boolean {
    this.audio.unlock();
    return this.choreography.triggerPrimaryAction();
  }

  /**
   * Switches between Classic 3x3, Mirror Cube, and 3x3x2 Domino Cuboid.
   * Cancels any pending solver computation cleanly before swapping.
   */
  requestPuzzleSwitch(target: PuzzleType): boolean {
    this.audio.unlock();
    if (target === this.choreography.getPuzzleType()) {
      return false;
    }
    this.cancelPendingSolve();
    return this.choreography.requestPuzzleSwitch(target);
  }

  /**
   * Toggles indefinite continuous scrambling ("Scramble" ↔ "Stop Scramble"):
   * auto-lifts from STANDBY, resumes smoothly from HOLDING, or requests a graceful stop if active.
   */
  toggleScramble(): boolean {
    this.audio.unlock();
    if (this.pendingAutoSolveAfterTurn) {
      this.pendingAutoSolveAfterTurn = false;
    }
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
    return this.choreography.triggerScramble(customSequence);
  }

  /**
   * Launches the state-based optimal Auto-Solve engine with an In-Flight Move Guard:
   * - If a scramble turn is mid-flight, finishes that atomic turn and syncs shadow state first.
   * - If already solved (0 moves), immediately reports solved without moving the arms.
   * - Otherwise computes a verified ~15-22 move optimal solution off the main thread.
   */
  triggerAutoSolve(): boolean {
    this.audio.unlock();
    if (this.choreography.isComputingSolve() || this.pendingAutoSolveAfterTurn) {
      return false;
    }

    const state = this.choreography.getState();

    // In-Flight Move Guard: let active atomic scramble turn finish & sync shadowState first
    if (state === 'SCRAMBLING') {
      this.pendingAutoSolveAfterTurn = true;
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
      return this.choreography.startPrecomputedSolve([]);
    }

    this.launchOptimalSolve();
    return true;
  }

  /** Updates live playback speed multiplier (0.5x, 1x, 2x) even mid-sequence. */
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

  /** Advances choreography and updates all 3D transforms with zero per-frame allocations. */
  update(dt: number): void {
    const safeDt = Math.max(0, Math.min(dt, 0.25));
    const frame = this.choreography.step(safeDt);
    this.applyFrame(frame, safeDt);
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

    if (stateSnapshot.isSolved()) {
      this.rubiksCube.clearMoveHistory();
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
      }
      this.choreography.startPrecomputedSolve(result.moves);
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
      this.cancelPendingSolve();
      this.rubiksCube.setPuzzleType(activeFrame.commitPuzzleSwap);
      this.shadowState.reset(activeFrame.commitPuzzleSwap);
      this.choreography.syncPuzzleBounds(this.rubiksCube.getBoundsSnapshot());
      activeFrame = this.choreography.evaluateFrame();
      this.audio.playLayerLockClick();
    }

    const recordHistory = activeFrame.committedMovesRecordHistory;

    // 1. Commit any face turns that finished during this frame step (zero skipped moves)
    if (activeFrame.committedMoves.length > 0) {
      for (const completedMove of activeFrame.committedMoves) {
        if (this.activeTurnId === -1) {
          this.rubiksCube.applyMoveInstant(completedMove, recordHistory);
        } else {
          this.rubiksCube.commitActiveMove(recordHistory);
          this.activeTurnId = -1;
        }
        this.shadowState.applyMove(completedMove);
        this.audio.playLayerLockClick();
      }
      // Measure live asymmetric outer surface extents immediately after cubies snap to grid
      this.choreography.syncPuzzleBounds(this.rubiksCube.getBoundsSnapshot());
    }

    // 2. Clear accumulated moveHistory & reset shadow state once Auto-Solve completes
    if (activeFrame.clearHistoryOnFinish) {
      this.rubiksCube.clearMoveHistory();
      this.shadowState.reset(this.rubiksCube.getPuzzleType());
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
        this.rubiksCube.beginMove(activeFrame.activeFaceTurn.move);
        this.audio.playFaceTwistCue(
          getMoveSpec(activeFrame.activeFaceTurn.move).prime,
          activeFrame.snapshot.speedMultiplier,
        );
      }
      this.rubiksCube.setActiveMoveProgress(
        activeFrame.activeFaceTurn.easedProgress,
      );
    }

    // 4. Apply arm joint angles & LED visuals
    this.leftArm.applyJointAngles(activeFrame.leftAngles);
    this.rightArm.applyJointAngles(activeFrame.rightAngles);

    this.leftArm.updateVisuals(dt);
    this.rightArm.updateVisuals(dt);

    // 5. Position, orient & scale the active puzzle rigidly at the gripper midpoint or pad
    this.rubiksCube.position.set(
      activeFrame.cubePosition.x,
      activeFrame.cubePosition.y,
      activeFrame.cubePosition.z,
    );
    this.rubiksCube.rotation.set(activeFrame.cubePitch, activeFrame.cubeYaw, 0);
    this.rubiksCube.scale.setScalar(activeFrame.cubeScale);

    // 6. Softly expand, translate, and soften the radial contact shadow on the pad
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

