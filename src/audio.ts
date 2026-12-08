import type {MachineState} from './types';

/**
 * 100% procedural Web Audio API mechanical & magnetic soundscape (zero external audio files):
 * - Lazy-initialized AudioContext routed through master GainNode + DynamicsCompressorNode
 * - Continuous stepper-motor servo whir modulated in real time by arm joint angular velocity
 * - Pneumatic parallel-clamp actuation (35ms filtered white-noise air hiss + metallic latch click)
 * - Magnetic speedcube detent snap (woody-plastic percussive click + 18ms high-frequency magnet tick)
 * - Understated futuristic two-note harmonic Solve Complete confirmation ping
 */
export class RoboticsAudio {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  // Persistent continuous stepper-motor servo whir bus
  private servoOscA: OscillatorNode | null = null;
  private servoOscB: OscillatorNode | null = null;
  private servoFilter: BiquadFilterNode | null = null;
  private servoGain: GainNode | null = null;

  private muted = false;
  private volume = 0.72;
  private lastDetentTimeMs = 0;

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyMasterGain();
  }

  toggleMuted(): boolean {
    this.muted = !this.muted;
    this.applyMasterGain();
    return this.muted;
  }

  getVolume(): number {
    return this.volume;
  }

  setVolume(nextVolume: number): void {
    this.volume = Math.max(0, Math.min(1, nextVolume));
    if (this.volume > 0 && this.muted) {
      this.muted = false;
    }
    this.applyMasterGain();
  }

  /** Lazily initializes and unlocks AudioContext on the first user gesture. */
  unlock(): void {
    if (typeof window === 'undefined') return;
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as {webkitAudioContext?: typeof AudioContext})
          .webkitAudioContext;
      if (AudioCtx) {
        try {
          this.ctx = new AudioCtx();
          this.initGraph(this.ctx);
        } catch {
          this.ctx = null;
          return;
        }
      }
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      void this.ctx.resume();
    }
    this.applyMasterGain();
  }

  private initGraph(ctx: AudioContext): void {
    const masterGain = ctx.createGain();
    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.setValueAtTime(-14, ctx.currentTime);
    compressor.knee.setValueAtTime(14, ctx.currentTime);
    compressor.ratio.setValueAtTime(6, ctx.currentTime);
    compressor.attack.setValueAtTime(0.003, ctx.currentTime);
    compressor.release.setValueAtTime(0.11, ctx.currentTime);

    masterGain.gain.setValueAtTime(
      this.muted ? 0 : this.volume,
      ctx.currentTime,
    );
    masterGain.connect(compressor);
    compressor.connect(ctx.destination);

    this.masterGain = masterGain;
    this.compressor = compressor;

    // Pre-generate reusable procedural white-noise buffer (80ms) for pneumatic bursts
    const noiseLen = Math.max(1, Math.floor(ctx.sampleRate * 0.08));
    const noiseBuf = ctx.createBuffer(1, noiseLen, ctx.sampleRate);
    const data = noiseBuf.getChannelData(0);
    let seed = 918273;
    for (let i = 0; i < noiseLen; i++) {
      seed = (seed * 16807) % 2147483647;
      data[i] = ((seed - 1) / 2147483646) * 2 - 1;
    }
    this.noiseBuffer = noiseBuf;

    // Continuous Stepper-Motor Servo Whir (triangle + 1.5x sawtooth through resonant bandpass)
    const oscA = ctx.createOscillator();
    const oscB = ctx.createOscillator();
    const mixB = ctx.createGain();
    const filter = ctx.createBiquadFilter();
    const servoGain = ctx.createGain();

    oscA.type = 'triangle';
    oscB.type = 'sawtooth';
    oscA.frequency.setValueAtTime(135, ctx.currentTime);
    oscB.frequency.setValueAtTime(202.5, ctx.currentTime);
    mixB.gain.setValueAtTime(0.24, ctx.currentTime);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(340, ctx.currentTime);
    filter.Q.setValueAtTime(3.2, ctx.currentTime);

    servoGain.gain.setValueAtTime(0.0001, ctx.currentTime);

    oscA.connect(filter);
    oscB.connect(mixB);
    mixB.connect(filter);
    filter.connect(servoGain);
    servoGain.connect(masterGain);

    oscA.start(ctx.currentTime);
    oscB.start(ctx.currentTime);

    this.servoOscA = oscA;
    this.servoOscB = oscB;
    this.servoFilter = filter;
    this.servoGain = servoGain;
  }

  private applyMasterGain(): void {
    if (!this.ctx || !this.masterGain) return;
    const target = this.muted ? 0 : this.volume;
    this.masterGain.gain.setTargetAtTime(target, this.ctx.currentTime, 0.018);
  }

  private isReady(): boolean {
    return (
      !this.muted &&
      this.volume > 0.001 &&
      this.ctx !== null &&
      this.masterGain !== null &&
      this.ctx.state === 'running'
    );
  }

  /**
   * Modulates the continuous stepper-motor servo whir smoothly based on live
   * robotic arm joint angular velocity (rad/s), fading to silence when resting.
   */
  updateServoMotion(angularSpeedRadPerSec: number): void {
    if (!this.ctx || !this.servoGain || !this.servoOscA || !this.servoOscB || !this.servoFilter) {
      return;
    }
    const now = this.ctx.currentTime;
    const speed =
      this.muted || this.ctx.state !== 'running'
        ? 0
        : Math.max(0, Math.min(angularSpeedRadPerSec, 14));

    if (speed < 0.06) {
      this.servoGain.gain.setTargetAtTime(0.0001, now, 0.055);
      return;
    }

    const norm = Math.min(1, (speed - 0.06) / 6.2);
    const freq = 128 + norm * 275;
    const targetGain = 0.004 + Math.pow(norm, 0.85) * 0.038;
    const filterFreq = freq * 2.15;

    this.servoOscA.frequency.setTargetAtTime(freq, now, 0.032);
    this.servoOscB.frequency.setTargetAtTime(freq * 1.5, now, 0.032);
    this.servoFilter.frequency.setTargetAtTime(filterFreq, now, 0.035);
    this.servoGain.gain.setTargetAtTime(targetGain, now, 0.038);
  }

  /**
   * Plays a crisp pneumatic parallel-clamp actuation:
   * - 35ms bandpass white-noise air-hiss micro-burst
   * - Damped metallic latch click
   */
  playClampActuation(engaging: boolean): void {
    if (!this.isReady() || !this.ctx || !this.masterGain) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    // 1. 35ms pneumatic air-hiss burst
    if (this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;

      const hp = ctx.createBiquadFilter();
      hp.type = 'bandpass';
      hp.frequency.setValueAtTime(engaging ? 3100 : 2400, now);
      hp.Q.setValueAtTime(1.4, now);

      const nGain = ctx.createGain();
      nGain.gain.setValueAtTime(0.0001, now);
      nGain.gain.linearRampToValueAtTime(engaging ? 0.055 : 0.044, now + 0.005);
      nGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.038);

      noise.connect(hp);
      hp.connect(nGain);
      nGain.connect(this.masterGain);

      noise.start(now);
      noise.stop(now + 0.042);
    }

    // 2. Damped metallic latch click
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const startF = engaging ? 620 : 410;
    const endF = engaging ? 210 : 165;
    osc.frequency.setValueAtTime(startF, now + 0.006);
    osc.frequency.exponentialRampToValueAtTime(endF, now + 0.068);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(engaging ? 0.068 : 0.048, now + 0.009);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.072);

    osc.connect(gain);
    gain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.078);
  }

  /**
   * Plays a tactile Magnetic Speedcube Detent Snap on 90-degree alignment:
   * - Woody-plastic percussive click body
   * - Crisp 18ms high-frequency magnetic lock tick
   * Automatically rate- and gain-scaled for clip-free 4.0x Turbo solves.
   */
  playMagneticDetent(speedMultiplier = 1): void {
    if (!this.isReady() || !this.ctx || !this.masterGain) return;
    const nowMs = performance.now();
    if (nowMs - this.lastDetentTimeMs < 26) return;
    this.lastDetentTimeMs = nowMs;

    const ctx = this.ctx;
    const now = ctx.currentTime;
    const speedNorm = Math.max(0.25, Math.min(4.0, speedMultiplier));
    // Gently scale gain down slightly at extreme 4x TPS so rapid snaps never fatigue or clip
    const gainScale = speedNorm > 2.0 ? 0.78 : 1.0;

    // 1. Warm woody-plastic percussive body
    const bodyOsc = ctx.createOscillator();
    const bodyFilter = ctx.createBiquadFilter();
    const bodyGain = ctx.createGain();

    bodyOsc.type = 'triangle';
    bodyOsc.frequency.setValueAtTime(310, now);
    bodyOsc.frequency.exponentialRampToValueAtTime(98, now + 0.036);

    bodyFilter.type = 'bandpass';
    bodyFilter.frequency.setValueAtTime(640, now);
    bodyFilter.Q.setValueAtTime(1.8, now);

    bodyGain.gain.setValueAtTime(0.0001, now);
    bodyGain.gain.linearRampToValueAtTime(0.075 * gainScale, now + 0.003);
    bodyGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.04);

    bodyOsc.connect(bodyFilter);
    bodyFilter.connect(bodyGain);
    bodyGain.connect(this.masterGain);
    bodyOsc.start(now);
    bodyOsc.stop(now + 0.045);

    // 2. Crisp 18ms high-frequency magnetic snap tick
    const tickOsc = ctx.createOscillator();
    const tickGain = ctx.createGain();
    tickOsc.type = 'sine';
    tickOsc.frequency.setValueAtTime(2350, now);
    tickOsc.frequency.exponentialRampToValueAtTime(1420, now + 0.018);

    tickGain.gain.setValueAtTime(0.0001, now);
    tickGain.gain.linearRampToValueAtTime(0.044 * gainScale, now + 0.002);
    tickGain.gain.exponentialRampToValueAtTime(0.0001, now + 0.019);

    tickOsc.connect(tickGain);
    tickGain.connect(this.masterGain);
    tickOsc.start(now);
    tickOsc.stop(now + 0.022);
  }

  /** Plays an understated futuristic two-note harmonic confirmation ping on Solve Complete. */
  playSolveCompleteChime(): void {
    if (!this.isReady() || !this.ctx || !this.masterGain) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;

    const notes = [
      {freq: 659.25, delay: 0, gain: 0.052}, // E5
      {freq: 987.77, delay: 0.105, gain: 0.056}, // B5 (clean futuristic open fifth)
    ];

    for (const note of notes) {
      const start = now + note.delay;

      const osc = ctx.createOscillator();
      const overtone = ctx.createOscillator();
      const gMain = ctx.createGain();
      const gOver = ctx.createGain();

      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, start);
      overtone.type = 'triangle';
      overtone.frequency.setValueAtTime(note.freq * 2, start);

      gMain.gain.setValueAtTime(0.0001, start);
      gMain.gain.linearRampToValueAtTime(note.gain, start + 0.014);
      gMain.gain.exponentialRampToValueAtTime(0.0001, start + 0.42);

      gOver.gain.setValueAtTime(0.0001, start);
      gOver.gain.linearRampToValueAtTime(note.gain * 0.22, start + 0.01);
      gOver.gain.exponentialRampToValueAtTime(0.0001, start + 0.18);

      osc.connect(gMain);
      overtone.connect(gOver);
      gMain.connect(this.masterGain);
      gOver.connect(this.masterGain);

      osc.start(start);
      overtone.start(start);
      osc.stop(start + 0.45);
      overtone.stop(start + 0.22);
    }
  }

  playTransitionCue(nextState: MachineState): void {
    if (!this.isReady()) return;
    switch (nextState) {
      case 'GRIPPING':
        this.playClampActuation(true);
        break;
      case 'RELEASING':
        this.playClampActuation(false);
        break;
      case 'CELEBRATING':
        this.playSolveCompleteChime();
        break;
      case 'SWAPPING':
        this.playMagneticDetent(1);
        break;
      default:
        break;
    }
  }

  /** Plays a subtle weighted wrist-actuator start pulse for each layer twist. */
  playFaceTwistCue(prime: boolean, speedMultiplier = 1): void {
    if (!this.isReady() || !this.ctx || !this.masterGain) return;
    const ctx = this.ctx;
    const now = ctx.currentTime;
    const dur = Math.max(0.055, 0.16 / Math.max(0.4, speedMultiplier));
    const gainScale = speedMultiplier > 2.2 ? 0.65 : 1.0;

    const osc = ctx.createOscillator();
    const filter = ctx.createBiquadFilter();
    const gain = ctx.createGain();

    osc.type = 'triangle';
    const startFreq = prime ? 330 : 270;
    const endFreq = prime ? 240 : 385;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(endFreq, now + dur);

    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(startFreq * 1.9, now);
    filter.Q.setValueAtTime(2.8, now);

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.018 * gainScale, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);

    osc.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);

    osc.start(now);
    osc.stop(now + dur + 0.015);
  }

  /** Backward-compatible alias for magnetic detent lock snap. */
  playLayerLockClick(speedMultiplier = 1): void {
    this.playMagneticDetent(speedMultiplier);
  }

  dispose(): void {
    try {
      this.servoOscA?.stop();
      this.servoOscB?.stop();
    } catch {
      // Oscillator may already be stopped
    }
    this.servoOscA?.disconnect();
    this.servoOscB?.disconnect();
    this.servoFilter?.disconnect();
    this.servoGain?.disconnect();
    this.masterGain?.disconnect();
    this.compressor?.disconnect();
    this.servoOscA = null;
    this.servoOscB = null;
    this.servoFilter = null;
    this.servoGain = null;
    this.masterGain = null;
    this.compressor = null;
    this.noiseBuffer = null;

    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
  }
}

export {RoboticsAudio as ServoAudio};
