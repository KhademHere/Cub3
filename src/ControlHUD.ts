import type {
  CameraPreset,
  InteractionMode,
  MachineSnapshot,
  MotionSpeed,
  PuzzleType,
} from './types';

export interface ControlHUDCallbacks {
  onPrimaryAction: () => void;
  onScramble: () => void;
  onAutoSolve: () => void;
  onSelectPuzzle: (puzzle: PuzzleType) => void;
  onSetInteractionMode: (mode: InteractionMode) => void;
  onUndoManual: () => void;
  onManualScrambleAndSolve: () => void;
  onSetSpeed: (speed: MotionSpeed) => void;
  onSelectCameraPreset: (preset: CameraPreset) => void;
  onResetCamera: () => void;
  onToggleMute: () => boolean;
  onSetVolume: (volume: number) => void;
  getInitialVolume: () => number;
  isCubeSolved: () => boolean;
}

const SPEED_TICKS: Array<{value: MotionSpeed; label: string; title: string}> = [
  {value: 0.25, label: '0.25x', title: 'Slow-Motion Lab (0.25x)'},
  {value: 1, label: '1x', title: 'Precision Lab (1.0x)'},
  {value: 2.5, label: '2.5x', title: 'Competition Speed (2.5x)'},
  {value: 4, label: '4x', title: 'Hyper-Speed Overclock (4.0x)'},
];

const CAMERA_OPTIONS: Array<{
  value: CameraPreset;
  label: string;
  title: string;
}> = [
  {
    value: 'overview',
    label: 'Lab Overview',
    title: 'Balanced Studio Workbench Framing',
  },
  {
    value: 'macro',
    label: 'Macro Clamp',
    title: 'Tight Low-Angle Clamp & Void Tunnel Tracking Cam',
  },
  {
    value: 'overhead',
    label: 'Overhead',
    title: 'Top-Down Dual-Arm Kinematics Telemetry View',
  },
  {
    value: 'director',
    label: 'Auto-Director',
    title: 'Smooth Damped Orbital Spline Cross-Glide (yields on mouse drag)',
  },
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
  {
    value: 'revenge',
    label: '4x4x4 Revenge',
    title: '4x4x4 Rubik’s Revenge (Precision Carbon-Magnetic Speedcube)',
    icon: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><line x1="7.5" y1="3" x2="7.5" y2="21"/><line x1="12" y1="3" x2="12" y2="21"/><line x1="16.5" y1="3" x2="16.5" y2="21"/><line x1="3" y1="7.5" x2="21" y2="7.5"/><line x1="3" y1="12" x2="21" y2="12"/><line x1="3" y1="16.5" x2="21" y2="16.5"/></svg>`,
  },
  {
    value: 'void',
    label: 'Void Cube',
    title: '3x3x3 CNC Hollow Void Cube (20 Cubies, 3 Intersecting Tunnels)',
    icon: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="12" cy="12" r="3.6"/><line x1="9" y1="3" x2="9" y2="8.5"/><line x1="15" y1="3" x2="15" y2="8.5"/><line x1="9" y1="15.5" x2="9" y2="21"/><line x1="15" y1="15.5" x2="15" y2="21"/><line x1="3" y1="9" x2="8.5" y2="9"/><line x1="15.5" y1="9" x2="21" y2="9"/><line x1="3" y1="15" x2="8.5" y2="15"/><line x1="15.5" y1="15" x2="21" y2="15"/></svg>`,
  },
];

const ICON_PICKUP = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5"/><path d="m5 12 7-7 7 7"/></svg>`;
const ICON_PUTDOWN = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 5v14"/><path d="m19 12-7 7-7-7"/></svg>`;
const ICON_SCRAMBLE = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="16 3 21 3 21 8"/><line x1="4" y1="20" x2="21" y2="3"/><polyline points="21 16 21 21 16 21"/><line x1="15" y1="15" x2="21" y2="21"/><line x1="4" y1="4" x2="9" y2="9"/></svg>`;
const ICON_STOP = `<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2.5"/></svg>`;
const ICON_SOLVE = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3z"/><path d="M19 3v4"/><path d="M21 5h-4"/></svg>`;
const ICON_CHECK = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`;
const ICON_UNDO = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13"/></svg>`;
const ICON_RESET_CAM = `<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>`;
const ICON_SOUND_ON = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`;
const ICON_SOUND_OFF = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><line x1="23" y1="9" x2="17" y2="15"/><line x1="17" y1="9" x2="23" y2="15"/></svg>`;

function formatSec(sec: number): string {
  return `${sec.toFixed(2).padStart(5, '0')}s`;
}

/**
 * Minimal, dark-slate 2D HUD overlay for CubeBotics Lab:
 * - Top-Left: Machine State pill + compact Live Robotics Telemetry strip (`tabular-nums`)
 * - Top-Center: 5-variant Puzzle Switcher (Classic 3x3 | Mirror | 3x3x2 Domino | 4x4x4 Revenge | Void Cube)
 * - Top-Right: Mute toggle + continuous Volume slider
 * - Bottom Collapsible Dock:
 *   - Row 1: Robot / Manual mode toggle, contextual actions (Pick Up / Scramble / Auto-Solve or Undo / Manual Scramble+Solve / Hand to Robot), Overclock Speed Slider (0.25x -> 4.0x)
 *   - Row 2: Multi-Camera Lab Director presets (Lab Overview | Macro Clamp | Overhead | Auto-Director) + Reset Camera
 */
export class ControlHUD {
  private readonly root: HTMLElement;
  private readonly callbacks: ControlHUDCallbacks;
  private readonly statusSwatch: HTMLSpanElement;
  private readonly statusValue: HTMLSpanElement;

  // Live Robotics Telemetry strip value cells
  private readonly telMoveVal: HTMLSpanElement;
  private readonly telTpsVal: HTMLSpanElement;
  private readonly telTimerVal: HTMLSpanElement;
  private readonly telMovesVal: HTMLSpanElement;
  private readonly telBestVal: HTMLSpanElement;

  private readonly puzzleButtons = new Map<PuzzleType, HTMLButtonElement>();
  private readonly modeButtons = new Map<InteractionMode, HTMLButtonElement>();
  private readonly cameraButtons = new Map<CameraPreset, HTMLButtonElement>();

  // Robot Mode action group
  private readonly robotActionGroup: HTMLDivElement;
  private readonly primaryBtn: HTMLButtonElement;
  private readonly primaryIcon: HTMLSpanElement;
  private readonly primaryText: HTMLSpanElement;
  private readonly scrambleBtn: HTMLButtonElement;
  private readonly scrambleIcon: HTMLSpanElement;
  private readonly scrambleText: HTMLSpanElement;

  // Manual Mode action group
  private readonly manualActionGroup: HTMLDivElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly manualDemoBtn: HTMLButtonElement;

  // Shared Auto-Solve / Hand to Robot button
  private readonly solveBtn: HTMLButtonElement;
  private readonly solveIcon: HTMLSpanElement;
  private readonly solveText: HTMLSpanElement;

  // Overclock speed slider & tick buttons
  private readonly speedSlider: HTMLInputElement;
  private readonly speedReadout: HTMLSpanElement;
  private readonly speedTickButtons = new Map<MotionSpeed, HTMLButtonElement>();

  // Audio controls
  private readonly muteBtn: HTMLButtonElement;
  private readonly volumeSlider: HTMLInputElement;

  private readonly resetCamBtn: HTMLButtonElement;
  private readonly controlHint: HTMLSpanElement;
  private readonly collapseBtn: HTMLButtonElement;
  private readonly dockWrap: HTMLDivElement;

  private collapsed = false;
  private activeInteractionMode: InteractionMode = 'robot';
  private readonly onKeyDown: (e: KeyboardEvent) => void;

  constructor(root: HTMLElement, callbacks: ControlHUDCallbacks) {
    this.root = root;
    this.callbacks = callbacks;
    this.root.innerHTML = '';

    // 1. Top-Left Machine Status Pill + Live Robotics Telemetry Strip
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

    const telemetryStrip = document.createElement('div');
    telemetryStrip.className = 'telemetry-strip';
    telemetryStrip.setAttribute('data-testid', 'telemetry-strip');

    const makeTelCell = (label: string, initial: string, testId: string) => {
      const cell = document.createElement('div');
      cell.className = 'tel-cell';
      const k = document.createElement('span');
      k.className = 'tel-key';
      k.textContent = label;
      const v = document.createElement('span');
      v.className = 'tel-val';
      v.textContent = initial;
      v.setAttribute('data-testid', testId);
      cell.append(k, v);
      telemetryStrip.append(cell);
      return v;
    };

    this.telMoveVal = makeTelCell('MOVE', '—', 'tel-move');
    this.telTpsVal = makeTelCell('TPS', '0.0', 'tel-tps');
    this.telTimerVal = makeTelCell('TIME', '00.00s', 'tel-timer');
    this.telMovesVal = makeTelCell('MOVES', '0', 'tel-moves');
    this.telBestVal = makeTelCell('BEST', '—', 'tel-best');

    statusCluster.append(statusPill, telemetryStrip);

    // 1b. Top-Center 5-Variant Puzzle Switcher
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
      btn.setAttribute(
        'aria-pressed',
        option.value === 'classic' ? 'true' : 'false',
      );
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

    // 2. Top-Right Audio Mute + Volume Control Capsule
    const audioCluster = document.createElement('div');
    audioCluster.className = 'audio-cluster';

    const audioCapsule = document.createElement('div');
    audioCapsule.className = 'audio-capsule';

    this.muteBtn = document.createElement('button');
    this.muteBtn.type = 'button';
    this.muteBtn.className = 'btn-audio-icon';
    this.muteBtn.setAttribute('data-testid', 'mute-btn');
    this.muteBtn.setAttribute('aria-label', 'Mute mechanical audio');
    this.muteBtn.setAttribute('aria-pressed', 'false');
    this.muteBtn.title = 'Toggle Mechanical Audio (M)';
    this.muteBtn.innerHTML = ICON_SOUND_ON;
    this.muteBtn.addEventListener('click', () => {
      const muted = callbacks.onToggleMute();
      this.setMutedVisual(muted);
    });

    this.volumeSlider = document.createElement('input');
    this.volumeSlider.type = 'range';
    this.volumeSlider.className = 'volume-slider';
    this.volumeSlider.min = '0';
    this.volumeSlider.max = '100';
    this.volumeSlider.step = '2';
    this.volumeSlider.value = String(
      Math.round(callbacks.getInitialVolume() * 100),
    );
    this.volumeSlider.setAttribute('aria-label', 'Audio volume');
    this.volumeSlider.setAttribute('data-testid', 'volume-slider');
    this.volumeSlider.title = 'Mechanical Soundscape Volume';
    this.volumeSlider.addEventListener('input', () => {
      const vol = Number(this.volumeSlider.value) / 100;
      callbacks.onSetVolume(vol);
      this.setMutedVisual(vol <= 0.001);
    });

    audioCapsule.append(this.muteBtn, this.volumeSlider);
    audioCluster.append(audioCapsule);

    // 3. Bottom Floating Collapsible Control Dock
    this.dockWrap = document.createElement('div');
    this.dockWrap.className = 'control-dock-wrap';

    this.collapseBtn = document.createElement('button');
    this.collapseBtn.type = 'button';
    this.collapseBtn.className = 'dock-collapse-btn';
    this.collapseBtn.setAttribute('aria-expanded', 'true');
    this.collapseBtn.textContent = '▾ Hide Controls';
    this.collapseBtn.addEventListener('click', () => this.toggleCollapsed());

    const dockPanel = document.createElement('div');
    dockPanel.className = 'control-dock-panel';

    // Row 1: Mode Switcher + Contextual Actions + Overclock Speed Slider
    const bar = document.createElement('div');
    bar.className = 'control-bar';
    bar.setAttribute('role', 'toolbar');
    bar.setAttribute('aria-label', 'Robotics workbench controls');

    // Interaction Mode Toggle (Robot | Manual)
    const modeSegmented = document.createElement('div');
    modeSegmented.className = 'mode-segmented';
    modeSegmented.setAttribute('role', 'group');
    modeSegmented.setAttribute('aria-label', 'Interaction mode');

    for (const mode of [
      {value: 'robot' as const, label: 'Robot', title: 'Dual-Arm Automated Robotics Mode'},
      {
        value: 'manual' as const,
        label: 'Manual',
        title: 'Retract arms & drag cube faces directly (Hand to Robot anytime)',
      },
    ]) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'mode-btn';
      btn.textContent = mode.label;
      btn.title = mode.title;
      btn.setAttribute('data-testid', `mode-${mode.value}`);
      btn.setAttribute('aria-pressed', mode.value === 'robot' ? 'true' : 'false');
      if (mode.value === 'robot') btn.classList.add('active');
      btn.addEventListener('click', () => {
        callbacks.onSetInteractionMode(mode.value);
      });
      this.modeButtons.set(mode.value, btn);
      modeSegmented.append(btn);
    }

    const dividerMode = document.createElement('div');
    dividerMode.className = 'dock-divider';
    dividerMode.setAttribute('aria-hidden', 'true');

    // Robot Mode Buttons
    this.robotActionGroup = document.createElement('div');
    this.robotActionGroup.className = 'action-group';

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

    this.robotActionGroup.append(this.primaryBtn, this.scrambleBtn);

    // Manual Mode Buttons (Undo + Quick Manual Scramble + Solve)
    this.manualActionGroup = document.createElement('div');
    this.manualActionGroup.className = 'action-group hidden';

    this.undoBtn = document.createElement('button');
    this.undoBtn.type = 'button';
    this.undoBtn.className = 'btn-secondary';
    this.undoBtn.setAttribute('data-testid', 'undo-manual-btn');
    this.undoBtn.title = 'Undo Last Manual Twist (Ctrl+Z)';
    this.undoBtn.disabled = true;
    const undoIcon = document.createElement('span');
    undoIcon.innerHTML = ICON_UNDO;
    undoIcon.style.display = 'inline-flex';
    const undoLabel = document.createElement('span');
    undoLabel.textContent = 'Undo';
    this.undoBtn.append(undoIcon, undoLabel);
    this.undoBtn.addEventListener('click', () => {
      callbacks.onUndoManual();
    });

    this.manualDemoBtn = document.createElement('button');
    this.manualDemoBtn.type = 'button';
    this.manualDemoBtn.className = 'btn-scramble';
    this.manualDemoBtn.setAttribute('data-testid', 'manual-demo-btn');
    this.manualDemoBtn.title =
      'Perform 8 manual pedestal twists then automatically hand off to the robotic solver';
    const demoIcon = document.createElement('span');
    demoIcon.innerHTML = ICON_SCRAMBLE;
    demoIcon.style.display = 'inline-flex';
    const demoLabel = document.createElement('span');
    demoLabel.textContent = 'Manual Scramble + Solve';
    this.manualDemoBtn.append(demoIcon, demoLabel);
    this.manualDemoBtn.addEventListener('click', () => {
      callbacks.onManualScrambleAndSolve();
    });

    this.manualActionGroup.append(this.undoBtn, this.manualDemoBtn);

    // Shared Auto-Solve / Hand to Robot Button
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

    const dividerSpeed = document.createElement('div');
    dividerSpeed.className = 'dock-divider';
    dividerSpeed.setAttribute('aria-hidden', 'true');

    // Overclock Speed Control (0.25x -> 4.0x smooth slider + quick ticks)
    const overclockWrap = document.createElement('div');
    overclockWrap.className = 'overclock-wrap';

    const overclockHeader = document.createElement('div');
    overclockHeader.className = 'overclock-top';

    const overclockTag = document.createElement('span');
    overclockTag.className = 'overclock-tag';
    overclockTag.textContent = 'SPEED';

    this.speedReadout = document.createElement('span');
    this.speedReadout.className = 'overclock-val';
    this.speedReadout.setAttribute('data-testid', 'speed-readout');
    this.speedReadout.textContent = '1.00×';

    const tickRow = document.createElement('div');
    tickRow.className = 'speed-ticks';
    for (const opt of SPEED_TICKS) {
      const tBtn = document.createElement('button');
      tBtn.type = 'button';
      tBtn.className = 'speed-tick-btn';
      tBtn.textContent = opt.label;
      tBtn.title = opt.title;
      tBtn.setAttribute('data-testid', `speed-${opt.label}`);
      if (opt.value === 1) tBtn.classList.add('active');
      tBtn.addEventListener('click', () => {
        callbacks.onSetSpeed(opt.value);
      });
      this.speedTickButtons.set(opt.value, tBtn);
      tickRow.append(tBtn);
    }

    overclockHeader.append(overclockTag, this.speedReadout, tickRow);

    this.speedSlider = document.createElement('input');
    this.speedSlider.type = 'range';
    this.speedSlider.className = 'overclock-slider';
    this.speedSlider.min = '0.25';
    this.speedSlider.max = '4.00';
    this.speedSlider.step = '0.05';
    this.speedSlider.value = '1.00';
    this.speedSlider.setAttribute('aria-label', 'Overclock robot speed');
    this.speedSlider.setAttribute('data-testid', 'speed-slider');
    this.speedSlider.addEventListener('input', () => {
      const val = Number(this.speedSlider.value);
      callbacks.onSetSpeed(val);
    });

    overclockWrap.append(overclockHeader, this.speedSlider);

    bar.append(
      modeSegmented,
      dividerMode,
      this.robotActionGroup,
      this.manualActionGroup,
      this.solveBtn,
      dividerSpeed,
      overclockWrap,
    );

    // Row 2: Multi-Camera Lab Director Strip + Reset Camera + Contextual Hint
    const camBar = document.createElement('div');
    camBar.className = 'director-bar';

    const camTag = document.createElement('span');
    camTag.className = 'director-tag';
    camTag.textContent = 'CAM';

    const camGroup = document.createElement('div');
    camGroup.className = 'camera-segmented';
    camGroup.setAttribute('role', 'group');
    camGroup.setAttribute('aria-label', 'Camera preset selector');

    for (const cam of CAMERA_OPTIONS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cam-btn';
      btn.textContent = cam.label;
      btn.title = cam.title;
      btn.setAttribute('data-testid', `cam-${cam.value}`);
      btn.setAttribute(
        'aria-pressed',
        cam.value === 'overview' ? 'true' : 'false',
      );
      if (cam.value === 'overview') btn.classList.add('active');
      btn.addEventListener('click', () => {
        callbacks.onSelectCameraPreset(cam.value);
      });
      this.cameraButtons.set(cam.value, btn);
      camGroup.append(btn);
    }

    this.resetCamBtn = document.createElement('button');
    this.resetCamBtn.type = 'button';
    this.resetCamBtn.className = 'btn-icon-sm';
    this.resetCamBtn.setAttribute('aria-label', 'Reset camera view');
    this.resetCamBtn.setAttribute('data-testid', 'reset-cam-btn');
    this.resetCamBtn.title = 'Reset Camera View (R)';
    this.resetCamBtn.innerHTML = ICON_RESET_CAM;
    this.resetCamBtn.addEventListener('click', () => callbacks.onResetCamera());

    this.controlHint = document.createElement('span');
    this.controlHint.className = 'control-hint';
    this.controlHint.textContent = 'Drag Space: Orbit · Drag Cube: Twist';

    camBar.append(camTag, camGroup, this.resetCamBtn, this.controlHint);

    dockPanel.append(bar, camBar);
    this.dockWrap.append(this.collapseBtn, dockPanel);

    this.root.append(statusCluster, puzzleCluster, audioCluster, this.dockWrap);

    this.onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if ((e.ctrlKey || e.metaKey) && e.code === 'KeyZ') {
        if (this.activeInteractionMode === 'manual') {
          e.preventDefault();
          callbacks.onUndoManual();
        }
        return;
      }
      if (e.code === 'KeyH') {
        this.toggleCollapsed();
      } else if (e.code === 'KeyR') {
        callbacks.onResetCamera();
      } else if (e.code === 'KeyM') {
        this.setMutedVisual(callbacks.onToggleMute());
      } else if (e.key === '1') {
        callbacks.onSetSpeed(0.25);
      } else if (e.key === '2') {
        callbacks.onSetSpeed(1);
      } else if (e.key === '3') {
        callbacks.onSetSpeed(2.5);
      } else if (e.key === '4') {
        callbacks.onSetSpeed(4);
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
      muted ? 'Unmute mechanical audio' : 'Mute mechanical audio',
    );
    this.muteBtn.innerHTML = muted ? ICON_SOUND_OFF : ICON_SOUND_ON;
  }

  updateCameraPreset(preset: CameraPreset): void {
    for (const [val, btn] of this.cameraButtons.entries()) {
      const active = val === preset;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
    document.body.dataset.cameraPreset = preset;
  }

  /** Hides 2D DOM HUD when presenting inside a WebXR headset (spatial UICard takes over). */
  setVisible(visible: boolean): void {
    this.root.style.display = visible ? '' : 'none';
  }

  updateFromSnapshot(snapshot: MachineSnapshot): void {
    this.activeInteractionMode = snapshot.interactionMode;
    this.statusSwatch.setAttribute('data-led', snapshot.ledMode);
    this.statusValue.textContent = snapshot.statusLabel;

    // Telemetry strip updates (`tabular-nums`)
    const tel = snapshot.telemetry;
    this.telMoveVal.textContent = tel.activeMoveNotation;
    this.telTpsVal.textContent = tel.tps.toFixed(1);
    this.telTimerVal.textContent = formatSec(tel.solveTimerSec);
    this.telMovesVal.textContent =
      snapshot.isSolving && snapshot.solveProgress
        ? `${snapshot.solveProgress.currentMoveNumber}/${snapshot.solveProgress.totalMoves}`
        : String(tel.movesCompleted);
    this.telBestVal.textContent =
      tel.bestSolveSec !== null ? formatSec(tel.bestSolveSec) : '—';

    // Mode segmented buttons & contextual action groups
    const isManual = snapshot.interactionMode === 'manual';
    const modeSwitchDisabled =
      (snapshot.isBusy && snapshot.state !== 'HOLDING') ||
      snapshot.isManualTwisting ||
      snapshot.isComputingSolve;

    for (const [modeVal, btn] of this.modeButtons.entries()) {
      const active = snapshot.interactionMode === modeVal;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
      btn.disabled = modeSwitchDisabled;
    }

    this.robotActionGroup.classList.toggle('hidden', isManual);
    this.manualActionGroup.classList.toggle('hidden', !isManual);

    this.undoBtn.disabled = !snapshot.canUndoManual;
    this.manualDemoBtn.disabled =
      snapshot.state !== 'STANDBY' ||
      snapshot.isBusy ||
      snapshot.isManualTwisting;

    this.controlHint.textContent = isManual
      ? 'Drag Cube Faces: Twist · Ctrl+Z: Undo · Drag Space: Orbit'
      : 'Drag Space: Orbit · Click Cube (Standby): Manual Twist';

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

    // Auto-Solve / Hand to Robot button state & styling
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

    // Segmented 5-variant puzzle switcher state
    for (const [puzzleVal, btn] of this.puzzleButtons.entries()) {
      const isActive = snapshot.puzzleType === puzzleVal;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', String(isActive));
      btn.disabled = snapshot.puzzleSwitcherDisabled;
    }

    // Overclock speed slider & ticks
    const sp = snapshot.speedMultiplier;
    this.speedSlider.value = sp.toFixed(2);
    this.speedReadout.textContent = `${sp.toFixed(2)}×`;
    this.speedReadout.classList.toggle('overclock-hot', sp >= 2.5);
    for (const [tickVal, btn] of this.speedTickButtons.entries()) {
      btn.classList.toggle('active', Math.abs(sp - tickVal) < 0.03);
    }

    // Expose machine state cleanly on body for accessibility & automated checks
    document.body.dataset.machineState = snapshot.state;
    document.body.dataset.puzzleType = snapshot.puzzleType;
    document.body.dataset.interactionMode = snapshot.interactionMode;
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
