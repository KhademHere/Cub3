import type {MachineSnapshot, MotionSpeed, PuzzleType} from './types';

export interface ControlHUDCallbacks {
  onPrimaryAction: () => void;
  onScramble: () => void;
  onAutoSolve: () => void;
  onSelectPuzzle: (puzzle: PuzzleType) => void;
  onSetSpeed: (speed: MotionSpeed) => void;
  onResetCamera: () => void;
  onToggleMute: () => boolean;
  isCubeSolved: () => boolean;
}

const SPEED_OPTIONS: Array<{value: MotionSpeed; label: string; title: string}> = [
  {value: 0.5, label: '0.5x', title: 'Precision Slow-Motion (0.5x)'},
  {value: 1, label: '1x', title: 'Default Smooth (1x)'},
  {value: 2, label: '2x', title: 'Turbo Speed (2x)'},
];

const PUZZLE_OPTIONS: Array<{
  value: PuzzleType;
  label: string;
  title: string;
  icon: string;
}> = [
  {
    value: 'classic',
    label: 'Classic 3x3',
    title: 'Standard 6-Color 3x3x3 Rubik’s Cube',
    icon: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="9" y1="3" x2="9" y2="21"/><line x1="15" y1="3" x2="15" y2="21"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="21" y2="15"/></svg>`,
  },
  {
    value: 'mirror',
    label: 'Mirror Cube',
    title: 'Shape-Shifting Metallic Mirror Cube (Bump Cube)',
    icon: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="7" y1="3" x2="7" y2="21"/><line x1="13" y1="3" x2="13" y2="21"/><line x1="3" y1="8" x2="21" y2="8"/><line x1="3" y1="14" x2="21" y2="14"/></svg>`,
  },
  {
    value: 'domino',
    label: '3x3x2 Domino',
    title: '3x3x2 Domino Cuboid (90° Top/Bottom, 180° Sides)',
    icon: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="6" width="18" height="12" rx="2"/><line x1="9" y1="6" x2="9" y2="18"/><line x1="15" y1="6" x2="15" y2="18"/><line x1="3" y1="12" x2="21" y2="12"/></svg>`,
  },
];

const ICON_PICKUP = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>`;
const ICON_PUTDOWN = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>`;
const ICON_SCRAMBLE = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>`;
const ICON_STOP = `<svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>`;
const ICON_SOLVE = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 3v4"/><path d="M21 5h-4"/></svg>`;
const ICON_CHECK = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
const ICON_RESET_CAM = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`;
const ICON_SOUND_ON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
const ICON_SOUND_OFF = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;

/**
 * Minimal, accessible 2D DOM HUD overlay:
 * - Top-left compact machine status pill with live scramble/solve telemetry
 * - Top-center segmented Puzzle Switcher (Classic 3x3 | Mirror Cube)
 * - Top-right audio mute/unmute toggle pill
 * - Sleek collapsible floating bottom control bar with Pick Up / Put Down,
 *   Scramble ↔ Stop Scramble, Auto-Solve, live Speed selector (0.5x / 1x / 2x),
 *   and camera reset.
 */
export class ControlHUD {
  private readonly root: HTMLElement;
  private readonly callbacks: ControlHUDCallbacks;
  private readonly statusSwatch: HTMLSpanElement;
  private readonly statusValue: HTMLSpanElement;
  private readonly puzzleButtons = new Map<PuzzleType, HTMLButtonElement>();
  private readonly primaryBtn: HTMLButtonElement;
  private readonly primaryIcon: HTMLSpanElement;
  private readonly primaryText: HTMLSpanElement;
  private readonly scrambleBtn: HTMLButtonElement;
  private readonly scrambleIcon: HTMLSpanElement;
  private readonly scrambleText: HTMLSpanElement;
  private readonly solveBtn: HTMLButtonElement;
  private readonly solveIcon: HTMLSpanElement;
  private readonly solveText: HTMLSpanElement;
  private readonly speedButtons = new Map<MotionSpeed, HTMLButtonElement>();
  private readonly muteBtn: HTMLButtonElement;
  private readonly resetCamBtn: HTMLButtonElement;
  private readonly collapseBtn: HTMLButtonElement;
  private readonly dockWrap: HTMLDivElement;

  private collapsed = false;
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  constructor(root: HTMLElement, callbacks: ControlHUDCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.root.innerHTML = '';

    // 1. Top-Left Machine Status Pill
    const statusCluster = document.createElement('div');
    statusCluster.className = 'status-cluster';

    const statusPill = document.createElement('div');
    statusPill.className = 'status-pill';
    statusPill.setAttribute('role', 'status');
    statusPill.setAttribute('data-testid', 'machine-status-pill');

    this.statusSwatch = document.createElement('span');
    this.statusSwatch.className = 'status-swatch';
    this.statusSwatch.setAttribute('data-led', 'idle');

    const statusMeta = document.createElement('div');
    statusMeta.className = 'status-meta';

    const statusTag = document.createElement('span');
    statusTag.className = 'status-tag';
    statusTag.textContent = 'STATE';

    this.statusValue = document.createElement('span');
    this.statusValue.className = 'status-value';
    this.statusValue.textContent = 'STANDBY';

    statusMeta.append(statusTag, this.statusValue);
    statusPill.append(this.statusSwatch, statusMeta);
    statusCluster.append(statusPill);

    // 1b. Top-Center Segmented Puzzle Switcher (Classic 3x3 | Mirror Cube)
    const puzzleCluster = document.createElement('div');
    puzzleCluster.className = 'puzzle-cluster';

    const puzzleSegmented = document.createElement('div');
    puzzleSegmented.className = 'puzzle-segmented';
    puzzleSegmented.setAttribute('role', 'group');
    puzzleSegmented.setAttribute('aria-label', 'Active puzzle selector');
    puzzleSegmented.setAttribute('data-testid', 'puzzle-switcher');

    for (const option of PUZZLE_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'puzzle-btn';
      btn.title = option.title;
      btn.setAttribute('data-testid', `puzzle-${option.value}`);
      btn.setAttribute('aria-pressed', option.value === 'classic' ? 'true' : 'false');
      if (option.value === 'classic') {
        btn.classList.add('active');
      }
      const iconSpan = document.createElement('span');
      iconSpan.innerHTML = option.icon;
      iconSpan.style.display = 'inline-flex';
      const labelSpan = document.createElement('span');
      labelSpan.textContent = option.label;
      btn.append(iconSpan, labelSpan);
      btn.addEventListener('click', () => {
        callbacks.onSelectPuzzle(option.value);
      });
      this.puzzleButtons.set(option.value, btn);
      puzzleSegmented.append(btn);
    }
    puzzleCluster.append(puzzleSegmented);

    // 2. Top-Right Tactile Audio Mute Toggle
    const audioCluster = document.createElement('div');
    audioCluster.className = 'audio-cluster';

    this.muteBtn = document.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'btn-audio-corner';
    this.muteBtn.setAttribute('data-testid', 'mute-btn');
    this.muteBtn.setAttribute('aria-label', 'Mute servo audio');
    this.muteBtn.setAttribute('aria-pressed', 'false');
    this.muteBtn.title = 'Toggle Servo Audio (M)';
    this.muteBtn.innerHTML = ICON_SOUND_ON;
    this.muteBtn.addEventListener('click', () => {
      const muted = callbacks.onToggleMute();
      this.setMutedVisual(muted);
    });
    audioCluster.append(this.muteBtn);

    // 3. Bottom Floating Collapsible Control Dock
    this.dockWrap = document.createElement('div');
    this.dockWrap.className = 'control-dock-wrap';

    this.collapseBtn = document.createElement('button');
    this.collapseBtn.type = 'button';
    this.collapseBtn.className = 'dock-collapse-btn';
    this.collapseBtn.setAttribute('aria-expanded', 'true');
    this.collapseBtn.textContent = '▾ Hide Controls';
    this.collapseBtn.addEventListener('click', () => this.toggleCollapsed());

    const bar = document.createElement('div');
    bar.className = 'control-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Robotics workbench controls');

    this.primaryBtn = document.createElement('button');
    this.primaryBtn.type = 'button';
    this.primaryBtn.className = 'btn-primary';
    this.primaryBtn.setAttribute('data-mode', 'pickup');
    this.primaryBtn.setAttribute('data-testid', 'primary-action-btn');

    this.primaryIcon = document.createElement('span');
    this.primaryIcon.innerHTML = ICON_PICKUP;
    this.primaryIcon.style.display = 'inline-flex';

    this.primaryText = document.createElement('span');
    this.primaryText.textContent = 'Pick Up Cube';

    this.primaryBtn.append(this.primaryIcon, this.primaryText);
    this.primaryBtn.addEventListener('click', () => {
      callbacks.onPrimaryAction();
    });

    this.scrambleBtn = document.createElement('button');
    this.scrambleBtn.type = 'button';
    this.scrambleBtn.className = 'btn-scramble';
    this.scrambleBtn.setAttribute('data-mode', 'start');
    this.scrambleBtn.setAttribute('data-testid', 'scramble-btn');

    this.scrambleIcon = document.createElement('span');
    this.scrambleIcon.innerHTML = ICON_SCRAMBLE;
    this.scrambleIcon.style.display = 'inline-flex';

    this.scrambleText = document.createElement('span');
    this.scrambleText.textContent = 'Scramble';

    this.scrambleBtn.append(this.scrambleIcon, this.scrambleText);
    this.scrambleBtn.addEventListener('click', () => {
      callbacks.onScramble();
    });

    this.solveBtn = document.createElement('button');
    this.solveBtn.type = 'button';
    this.solveBtn.className = 'btn-solve';
    this.solveBtn.setAttribute('data-mode', 'idle');
    this.solveBtn.setAttribute('data-testid', 'solve-btn');
    this.solveBtn.disabled = true;

    this.solveIcon = document.createElement('span');
    this.solveIcon.innerHTML = ICON_SOLVE;
    this.solveIcon.style.display = 'inline-flex';

    this.solveText = document.createElement('span');
    this.solveText.textContent = 'Auto-Solve';

    this.solveBtn.append(this.solveIcon, this.solveText);
    this.solveBtn.addEventListener('click', () => {
      callbacks.onAutoSolve();
    });

    const divider1 = document.createElement('div');
    divider1.className = 'dock-divider';
    divider1.setAttribute('aria-hidden', 'true');

    // Compact segmented speed selector (0.5x | 1x | 2x) — always interactive
    const speedGroup = document.createElement('div');
    speedGroup.className = 'speed-segmented';
    speedGroup.setAttribute('role', 'group');
    speedGroup.setAttribute('aria-label', 'Robot motion speed');

    for (const option of SPEED_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'speed-btn';
      btn.textContent = option.label;
      btn.title = option.title;
      btn.setAttribute('data-testid', `speed-${option.label}`);
      btn.setAttribute('aria-pressed', option.value === 1 ? 'true' : 'false');
      if (option.value === 1) {
        btn.classList.add('active');
      }
      btn.addEventListener('click', () => {
        callbacks.onSetSpeed(option.value);
      });
      this.speedButtons.set(option.value, btn);
      speedGroup.append(btn);
    }

    const divider2 = document.createElement('div');
    divider2.className = 'dock-divider';
    divider2.setAttribute('aria-hidden', 'true');

    this.resetCamBtn = document.createElement('button');
    this.resetCamBtn.type = 'button';
    this.resetCamBtn.className = 'btn-icon';
    this.resetCamBtn.setAttribute('aria-label', 'Reset camera view');
    this.resetCamBtn.title = 'Reset Camera View (R)';
    this.resetCamBtn.innerHTML = ICON_RESET_CAM;
    this.resetCamBtn.addEventListener('click', () => callbacks.onResetCamera());

    const hint = document.createElement('span');
    hint.className = 'control-hint';
    hint.textContent = 'Drag: Orbit · Scroll: Zoom';

    bar.append(
      this.primaryBtn,
      this.scrambleBtn,
      this.solveBtn,
      divider1,
      speedGroup,
      divider2,
      this.resetCamBtn,
      hint,
    );
    this.dockWrap.append(this.collapseBtn, bar);

    this.root.append(statusCluster, puzzleCluster, audioCluster, this.dockWrap);

    this.onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.code === 'KeyH') {
        this.toggleCollapsed();
      } else if (e.code === 'KeyR') {
        callbacks.onResetCamera();
      } else if (e.code === 'KeyM') {
        this.setMutedVisual(callbacks.onToggleMute());
      } else if (e.key === '1') {
        callbacks.onSetSpeed(0.5);
      } else if (e.key === '2') {
        callbacks.onSetSpeed(1);
      } else if (e.key === '3') {
        callbacks.onSetSpeed(2);
      }
    };
    window.addEventListener('keydown', this.onKeyDown);
  }

  private toggleCollapsed(): void {
    this.collapsed = !this.collapsed;
    this.dockWrap.classList.toggle('collapsed', this.collapsed);
    this.collapseBtn.setAttribute('aria-expanded', String(!this.collapsed));
    this.collapseBtn.textContent = this.collapsed
      ? '▴ Show Controls'
      : '▾ Hide Controls';
  }

  private setMutedVisual(muted: boolean): void {
    this.muteBtn.setAttribute('aria-pressed', String(muted));
    this.muteBtn.setAttribute(
      'aria-label',
      muted ? 'Unmute servo audio' : 'Mute servo audio',
    );
    this.muteBtn.innerHTML = muted ? ICON_SOUND_OFF : ICON_SOUND_ON;
  }

  /** Hides 2D DOM HUD when presenting inside a WebXR headset (spatial UICard takes over). */
  setVisible(visible: boolean): void {
    this.root.style.display = visible ? '' : 'none';
  }

  updateFromSnapshot(snapshot: MachineSnapshot): void {
    this.statusSwatch.setAttribute('data-led', snapshot.ledMode);
    this.statusValue.textContent = snapshot.statusLabel;

    const showPutDown =
      snapshot.isHolding ||
      snapshot.state === 'SCRAMBLING' ||
      snapshot.state === 'SOLVING' ||
      snapshot.state === 'CELEBRATING' ||
      snapshot.state === 'LOWERING' ||
      snapshot.state === 'RELEASING' ||
      snapshot.state === 'RETURNING';

    this.primaryBtn.disabled = snapshot.primaryButtonDisabled;
    this.primaryBtn.setAttribute('data-mode', showPutDown ? 'putdown' : 'pickup');
    this.primaryText.textContent = snapshot.primaryButtonLabel;
    this.primaryIcon.innerHTML = showPutDown ? ICON_PUTDOWN : ICON_PICKUP;

    this.scrambleBtn.disabled = snapshot.scrambleButtonDisabled;
    this.scrambleBtn.setAttribute('data-mode', snapshot.scrambleButtonMode);
    this.scrambleText.textContent = snapshot.scrambleButtonLabel;
    this.scrambleIcon.innerHTML =
      snapshot.scrambleButtonMode === 'stop' ? ICON_STOP : ICON_SCRAMBLE;

    // Auto-Solve button state & styling
    const solveMode =
      snapshot.isSolving || snapshot.isComputingSolve
        ? 'solving'
        : snapshot.isSolvedBadge
          ? 'solved'
          : (snapshot.isScrambled && !snapshot.isBusy) ||
              (snapshot.isScrambling && !snapshot.isStoppingScramble)
            ? 'ready'
            : 'idle';
    this.solveBtn.disabled = snapshot.solveButtonDisabled;
    this.solveBtn.setAttribute('data-mode', solveMode);
    this.solveText.textContent = snapshot.solveButtonLabel;
    this.solveIcon.innerHTML = snapshot.isSolvedBadge ? ICON_CHECK : ICON_SOLVE;

    // Segmented puzzle switcher state (disabled cleanly while any animation/scramble/solve runs)
    for (const [puzzleVal, btn] of this.puzzleButtons.entries()) {
      const isActive = snapshot.puzzleType === puzzleVal;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
      btn.disabled = snapshot.puzzleSwitcherDisabled;
    }

    // Segmented motion speed selector state
    for (const [speedVal, btn] of this.speedButtons.entries()) {
      const isActive = snapshot.speedMultiplier === speedVal;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
    }

    // Expose machine state cleanly on body for accessibility & automated checks
    document.body.dataset.machineState = snapshot.state;
    document.body.dataset.puzzleType = snapshot.puzzleType;
    document.body.dataset.scrambled = String(snapshot.isScrambled);
    document.body.dataset.stopping = String(snapshot.isStoppingScramble);
    document.body.dataset.solving = String(snapshot.isSolving);
    document.body.dataset.computingSolve = String(snapshot.isComputingSolve);
    document.body.dataset.moveHistoryCount = String(snapshot.moveHistoryCount);
    document.body.dataset.speed = String(snapshot.speedMultiplier);
    document.body.dataset.cubeSolved = String(this.callbacks.isCubeSolved());
  }

  dispose(): void {
    window.removeEventListener('keydown', this.onKeyDown);
    this.root.innerHTML = '';
  }
}
