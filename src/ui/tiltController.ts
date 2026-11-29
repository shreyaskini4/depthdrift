/**
 * TiltController for Drift
 * Manages gated DeviceOrientationEvent listening, zero-baseline capture,
 * wrap-around delta calculation, dead-zone filtering, and low-pass smoothing.
 */

const DEAD_ZONE_DEG = 2.0;
const LOW_PASS_ALPHA = 0.16;
const DEG_TO_RAD = Math.PI / 180;
const YAW_GAIN = 0.65;
const PITCH_GAIN = 0.55;
const MAX_TILT_DEG = 35;

function wrapDeltaDeg(current: number, baseline: number): number {
  let delta = current - baseline;
  while (delta > 180) delta -= 360;
  while (delta < -180) delta += 360;
  return delta;
}

function applyDeadZone(deg: number, deadZoneDeg: number): number {
  if (Math.abs(deg) <= deadZoneDeg) return 0;
  return deg > 0 ? deg - deadZoneDeg : deg + deadZoneDeg;
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

export interface TiltControllerOptions {
  onTiltOffset: (yawRad: number, pitchRad: number) => void;
}

export class TiltController {
  private onTiltOffset: (yawRad: number, pitchRad: number) => void;
  private enabled: boolean = false;
  private listening: boolean = false;
  private beta0: number | null = null;
  private gamma0: number | null = null;
  private filteredYawDeg: number = 0;
  private filteredPitchDeg: number = 0;

  constructor(options: TiltControllerOptions) {
    this.onTiltOffset = options.onTiltOffset;
  }

  public setEnabled(enabled: boolean): void {
    if (this.enabled === enabled && this.listening === enabled) {
      return;
    }

    this.enabled = enabled;
    this.resetFilterState();

    if (enabled) {
      this.startListening();
    } else {
      this.stopListening();
      this.onTiltOffset(0, 0);
    }
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public dispose(): void {
    this.enabled = false;
    this.stopListening();
    this.resetFilterState();
  }

  private resetFilterState(): void {
    this.beta0 = null;
    this.gamma0 = null;
    this.filteredYawDeg = 0;
    this.filteredPitchDeg = 0;
  }

  private startListening(): void {
    if (this.listening) return;
    if (typeof window === 'undefined' || !('DeviceOrientationEvent' in window)) {
      return;
    }
    window.addEventListener('deviceorientation', this.handleOrientation, { passive: true });
    this.listening = true;
  }

  private stopListening(): void {
    if (!this.listening) return;
    if (typeof window !== 'undefined') {
      window.removeEventListener('deviceorientation', this.handleOrientation);
    }
    this.listening = false;
  }

  private handleOrientation = (e: DeviceOrientationEvent): void => {
    if (!this.enabled) return;
    if (
      typeof e.beta !== 'number' ||
      !Number.isFinite(e.beta) ||
      typeof e.gamma !== 'number' ||
      !Number.isFinite(e.gamma)
    ) {
      return;
    }

    // Capture first valid reading as zero baseline
    if (this.beta0 === null || this.gamma0 === null) {
      this.beta0 = e.beta;
      this.gamma0 = e.gamma;
      return;
    }

    const rawDeltaBeta = wrapDeltaDeg(e.beta, this.beta0);
    const rawDeltaGamma = wrapDeltaDeg(e.gamma, this.gamma0);

    const dzBeta = clamp(applyDeadZone(rawDeltaBeta, DEAD_ZONE_DEG), -MAX_TILT_DEG, MAX_TILT_DEG);
    const dzGamma = clamp(applyDeadZone(rawDeltaGamma, DEAD_ZONE_DEG), -MAX_TILT_DEG, MAX_TILT_DEG);

    // Exponential low-pass filter
    this.filteredYawDeg += (dzGamma - this.filteredYawDeg) * LOW_PASS_ALPHA;
    this.filteredPitchDeg += (dzBeta - this.filteredPitchDeg) * LOW_PASS_ALPHA;

    const yawRad = this.filteredYawDeg * DEG_TO_RAD * YAW_GAIN;
    const pitchRad = this.filteredPitchDeg * DEG_TO_RAD * PITCH_GAIN;

    this.onTiltOffset(yawRad, pitchRad);
  };
}
