/**
 * Drift — 100% On-Device WebAudio Engine
 * Supports Microphone and Audio File sources with frequency band analysis,
 * attack/release smoothing, beat detection, and MediaStream export for video recording.
 */

import type { AudioFrameData, AudioMappings, AudioSourceType } from '@/types';

const FFT_SIZE = 1024;
const ATTACK_RATE = 35; // Fast attack (~28ms)
const RELEASE_RATE = 7; // Smooth release (~140ms)
const BEAT_COOLDOWN_MS = 200; // 180-250ms cooldown
const BEAT_THRESHOLD_MULT = 1.35;
const BEAT_MIN_ENERGY = 0.12;
const BEAT_DECAY_RATE = 8.5;

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function getPlainEnglishMicError(err: unknown): string {
  const name = err instanceof Error ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return 'Microphone access was blocked. Allow microphone permission in your browser site settings and try again.';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return 'No microphone was found on this device.';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return 'Microphone is currently in use by another application.';
  }
  if (name === 'SecurityError') {
    return 'Microphone input requires a secure (HTTPS) connection.';
  }
  return 'Could not start microphone input. Check browser audio permissions.';
}

export interface AudioEngineState {
  source: AudioSourceType;
  sensitivity: number;
  mappings: AudioMappings;
  error: string | null;
  fileName: string | null;
  isPlaying: boolean;
}

export class AudioEngine {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private freqData: Uint8Array<ArrayBuffer> | null = null;

  private sourceType: AudioSourceType = 'off';
  private sensitivity: number = 1.0;
  private mappings: AudioMappings = {
    bass: true,
    mid: true,
    treble: true,
  };
  private errorMessage: string | null = null;

  // Microphone nodes
  private micStream: MediaStream | null = null;
  private micSource: MediaStreamAudioSourceNode | null = null;

  // File nodes
  private audioEl: HTMLAudioElement | null = null;
  private fileSource: MediaElementAudioSourceNode | null = null;
  private fileStreamDest: MediaStreamAudioDestinationNode | null = null;
  private fileObjectUrl: string | null = null;
  private fileName: string | null = null;

  // Smoothing & beat detection state
  private smoothBass = 0;
  private smoothMid = 0;
  private smoothTreble = 0;
  private rollingBassAvg = 0;
  private beatEnvelope = 0;
  private lastBeatTimeMs = -1000;
  private lastUpdateMs = 0;

  private listeners = new Set<(state: AudioEngineState) => void>();

  private ensureContext(): AudioContext {
    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx();
    }
    if (!this.analyser) {
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = FFT_SIZE;
      this.analyser.smoothingTimeConstant = 0.0;
      this.freqData = new Uint8Array(this.analyser.frequencyBinCount);
    }
    return this.ctx;
  }

  private notify(): void {
    const state = this.getState();
    this.listeners.forEach((fn) => fn(state));
  }

  public onChange(listener: (state: AudioEngineState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getState(): AudioEngineState {
    return {
      source: this.sourceType,
      sensitivity: this.sensitivity,
      mappings: { ...this.mappings },
      error: this.errorMessage,
      fileName: this.fileName,
      isPlaying: this.isPlaying(),
    };
  }

  public getSource(): AudioSourceType {
    return this.sourceType;
  }

  public isActive(): boolean {
    return this.sourceType !== 'off';
  }

  public isFileSource(): boolean {
    return this.sourceType === 'file';
  }

  public getMappings(): AudioMappings {
    return { ...this.mappings };
  }

  public setMappings(partial: Partial<AudioMappings>): void {
    this.mappings = { ...this.mappings, ...partial };
    this.notify();
  }

  public getSensitivity(): number {
    return this.sensitivity;
  }

  public setSensitivity(value: number): void {
    this.sensitivity = clamp(value, 0.2, 3.0);
    this.notify();
  }

  public getError(): string | null {
    return this.errorMessage;
  }

  public getFileName(): string | null {
    return this.fileName;
  }

  public isPlaying(): boolean {
    return !!(this.audioEl && !this.audioEl.paused && !this.audioEl.ended);
  }

  /**
   * Returns a MediaStream containing the audio track when source is an audio file,
   * so VideoRecorder can optionally mix it into real-time recordings.
   */
  public getAudioStream(): MediaStream | null {
    if (this.sourceType !== 'file' || !this.fileStreamDest) {
      return null;
    }
    return this.fileStreamDest.stream;
  }

  private stopMic(): void {
    if (this.micSource) {
      try {
        this.micSource.disconnect();
      } catch {
        // ignore
      }
      this.micSource = null;
    }
    if (this.micStream) {
      this.micStream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore
        }
      });
      this.micStream = null;
    }
  }

  private disconnectFileFromAnalyser(): void {
    if (this.audioEl && !this.audioEl.paused) {
      this.audioEl.pause();
    }
    if (this.fileSource && this.analyser) {
      try {
        this.fileSource.disconnect();
      } catch {
        // ignore
      }
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // ignore
      }
    }
  }

  private resetAnalysisState(): void {
    this.smoothBass = 0;
    this.smoothMid = 0;
    this.smoothTreble = 0;
    this.rollingBassAvg = 0;
    this.beatEnvelope = 0;
    this.lastUpdateMs = 0;
  }

  public async setSource(next: AudioSourceType): Promise<void> {
    if (next === this.sourceType && next !== 'mic') {
      return;
    }

    this.errorMessage = null;

    if (next === 'off') {
      this.stopMic();
      this.disconnectFileFromAnalyser();
      this.sourceType = 'off';
      this.resetAnalysisState();
      this.notify();
      return;
    }

    if (next === 'mic') {
      this.disconnectFileFromAnalyser();
      await this.startMic();
      return;
    }

    if (next === 'file') {
      this.stopMic();
      this.sourceType = 'file';
      this.resetAnalysisState();
      this.ensureFileGraph();
      this.notify();
    }
  }

  private async startMic(): Promise<void> {
    this.stopMic();

    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.sourceType = 'off';
      this.errorMessage = 'Microphone input is not supported in this browser.';
      this.notify();
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const ctx = this.ensureContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }

      // Ensure analyser is not connected to destination when mic is active (prevents feedback)
      if (this.analyser) {
        try {
          this.analyser.disconnect();
        } catch {
          // ignore
        }
      }

      this.micStream = stream;
      this.micSource = ctx.createMediaStreamSource(stream);
      if (this.analyser) {
        this.micSource.connect(this.analyser);
      }

      this.sourceType = 'mic';
      this.errorMessage = null;
      this.resetAnalysisState();
      this.notify();
    } catch (err) {
      this.stopMic();
      this.sourceType = 'off';
      this.errorMessage = getPlainEnglishMicError(err);
      this.notify();
    }
  }

  private ensureFileGraph(): void {
    const ctx = this.ensureContext();

    if (!this.audioEl) {
      this.audioEl = document.createElement('audio');
      this.audioEl.loop = true;
      this.audioEl.preload = 'auto';
      this.audioEl.crossOrigin = 'anonymous';
      this.audioEl.addEventListener('play', () => this.notify());
      this.audioEl.addEventListener('pause', () => this.notify());
      this.audioEl.addEventListener('ended', () => this.notify());
    }

    if (!this.fileSource) {
      this.fileSource = ctx.createMediaElementSource(this.audioEl);
    }

    if (!this.fileStreamDest) {
      this.fileStreamDest = ctx.createMediaStreamDestination();
    }

    // Reconnect: fileSource -> analyser -> ctx.destination & fileStreamDest
    try {
      this.fileSource.disconnect();
    } catch {
      // ignore
    }
    if (this.analyser) {
      try {
        this.analyser.disconnect();
      } catch {
        // ignore
      }
      this.fileSource.connect(this.analyser);
      this.analyser.connect(ctx.destination);
      this.analyser.connect(this.fileStreamDest);
    }
  }

  public async loadFile(file: File): Promise<void> {
    this.stopMic();
    this.errorMessage = null;
    this.sourceType = 'file';
    this.ensureFileGraph();

    if (this.fileObjectUrl) {
      URL.revokeObjectURL(this.fileObjectUrl);
      this.fileObjectUrl = null;
    }

    this.fileObjectUrl = URL.createObjectURL(file);
    this.fileName = file.name;

    if (this.audioEl) {
      this.audioEl.src = this.fileObjectUrl;
      this.audioEl.currentTime = 0;
    }

    await this.play();
    this.notify();
  }

  public async play(): Promise<void> {
    if (!this.audioEl || !this.fileObjectUrl) return;
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
    try {
      await this.audioEl.play();
      this.errorMessage = null;
    } catch {
      this.errorMessage = 'Click play to start audio playback.';
    }
    this.notify();
  }

  public pause(): void {
    if (this.audioEl && !this.audioEl.paused) {
      this.audioEl.pause();
      this.notify();
    }
  }

  public async togglePlayPause(): Promise<void> {
    if (this.isPlaying()) {
      this.pause();
    } else {
      await this.play();
    }
  }

  /**
   * Computes bass (20-150 Hz), mid (150-2000 Hz), treble (> 2000 Hz)
   * and beat pulse for the current animation frame.
   */
  public update(nowMs: number = performance.now()): AudioFrameData {
    if (this.sourceType === 'off' || !this.analyser || !this.freqData || !this.ctx) {
      return { bass: 0, mid: 0, treble: 0, beat: 0, beatTriggered: false };
    }

    const dt =
      this.lastUpdateMs > 0
        ? clamp((nowMs - this.lastUpdateMs) / 1000, 0.001, 0.1)
        : 0.016;
    this.lastUpdateMs = nowMs;

    this.analyser.getByteFrequencyData(this.freqData);

    const sampleRate = this.ctx.sampleRate || 48000;
    const binHz = sampleRate / this.analyser.fftSize;
    const binCount = this.freqData.length;

    let bassSum = 0;
    let bassCount = 0;
    let midSum = 0;
    let midCount = 0;
    let trebleSum = 0;
    let trebleCount = 0;

    for (let i = 0; i < binCount; i++) {
      const freq = i * binHz;
      const val = this.freqData[i] / 255;
      if (freq >= 20 && freq < 150) {
        bassSum += val;
        bassCount++;
      } else if (freq >= 150 && freq < 2000) {
        midSum += val;
        midCount++;
      } else if (freq >= 2000) {
        trebleSum += val;
        trebleCount++;
      }
    }

    const rawBass = bassCount > 0 ? bassSum / bassCount : 0;
    const rawMid = midCount > 0 ? midSum / midCount : 0;
    const rawTreble = trebleCount > 0 ? trebleSum / trebleCount : 0;

    const targetBass = clamp(rawBass * this.sensitivity, 0, 1);
    const targetMid = clamp(rawMid * this.sensitivity, 0, 1);
    const targetTreble = clamp(rawTreble * this.sensitivity, 0, 1);

    // Attack/release smoothing
    this.smoothBass = this.smoothBand(this.smoothBass, targetBass, dt);
    this.smoothMid = this.smoothBand(this.smoothMid, targetMid, dt);
    this.smoothTreble = this.smoothBand(this.smoothTreble, targetTreble, dt);

    // Beat detection: instantaneous bass vs rolling average + cooldown
    const avgAlpha = 1 - Math.exp(-dt * 2.5);
    this.rollingBassAvg += (rawBass - this.rollingBassAvg) * avgAlpha;

    let beatTriggered = false;
    if (
      rawBass > this.rollingBassAvg * BEAT_THRESHOLD_MULT &&
      rawBass > BEAT_MIN_ENERGY &&
      nowMs - this.lastBeatTimeMs >= BEAT_COOLDOWN_MS
    ) {
      beatTriggered = true;
      this.beatEnvelope = 1.0;
      this.lastBeatTimeMs = nowMs;
    } else {
      this.beatEnvelope *= Math.exp(-dt * BEAT_DECAY_RATE);
      if (this.beatEnvelope < 0.005) {
        this.beatEnvelope = 0;
      }
    }

    return {
      bass: this.smoothBass,
      mid: this.smoothMid,
      treble: this.smoothTreble,
      beat: this.beatEnvelope,
      beatTriggered,
    };
  }

  private smoothBand(current: number, target: number, dt: number): number {
    const rate = target > current ? ATTACK_RATE : RELEASE_RATE;
    const alpha = 1 - Math.exp(-dt * rate);
    return current + (target - current) * alpha;
  }

  public dispose(): void {
    this.stopMic();
    this.disconnectFileFromAnalyser();
    if (this.fileObjectUrl) {
      URL.revokeObjectURL(this.fileObjectUrl);
      this.fileObjectUrl = null;
    }
    if (this.ctx) {
      this.ctx.close().catch(() => {
        // ignore
      });
      this.ctx = null;
    }
    this.analyser = null;
    this.freqData = null;
    this.listeners.clear();
  }
}
