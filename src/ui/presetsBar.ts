/**
 * Guided Presets Bar for Drift
 * Renders a compact horizontal row of curated presets near the top of the UI,
 * with palette/mood swatches, device-cap clamping, and automatic "Custom" state tracking.
 */

import type {
  BloomSettings,
  ColorMode,
  DofSettings,
  GradeSettings,
  ModeName,
  ParticleSettings,
  QualityLevel,
} from '@/types';

export type PresetSettings = Partial<
  Pick<
    ParticleSettings,
    | 'mode'
    | 'colorMode'
    | 'quality'
    | 'particleCount'
    | 'adaptiveFPS'
    | 'pointSize'
    | 'depthScale'
    | 'intensity'
    | 'noiseSpeed'
    | 'noiseFrequency'
    | 'noiseStrength'
    | 'splashStrength'
  >
> & {
  bloom?: BloomSettings;
  dof?: DofSettings;
  grade?: GradeSettings;
};

export interface GuidedPreset {
  id: string;
  label: string;
  description: string;
  swatch: string;
  settings: PresetSettings;
}

export interface DeviceQualityCap {
  maxQuality: QualityLevel;
  maxParticleCount: number;
}

const QUALITY_RANK: Record<QualityLevel, number> = {
  STANDARD: 0,
  HIGH: 1,
  ULTRA: 2,
};

export function getDefaultDeviceQualityCap(): DeviceQualityCap {
  const isCoarse =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;

  const cores =
    typeof navigator !== 'undefined' && typeof navigator.hardwareConcurrency === 'number'
      ? navigator.hardwareConcurrency
      : 8;

  if (isCoarse || cores <= 4) {
    return { maxQuality: 'STANDARD', maxParticleCount: 200_000 };
  }

  return { maxQuality: 'HIGH', maxParticleCount: 450_000 };
}

export function clampPresetToDeviceCap(
  settings: PresetSettings,
  cap: DeviceQualityCap = getDefaultDeviceQualityCap()
): PresetSettings {
  const cloned: PresetSettings = {
    ...settings,
    bloom: settings.bloom ? { ...settings.bloom } : undefined,
    dof: settings.dof ? { ...settings.dof } : undefined,
    grade: settings.grade ? { ...settings.grade } : undefined,
  };

  if (cloned.quality && QUALITY_RANK[cloned.quality] > QUALITY_RANK[cap.maxQuality]) {
    cloned.quality = cap.maxQuality;
  }

  if (typeof cloned.particleCount === 'number' && cloned.particleCount > cap.maxParticleCount) {
    cloned.particleCount = cap.maxParticleCount;
  }

  return cloned;
}

const NEUTRAL_GRADE: GradeSettings = {
  mix: 0,
  a: '#050506',
  b: '#808080',
  c: '#ffffff',
};

export const GUIDED_PRESETS: GuidedPreset[] = [
  {
    id: 'quick-start',
    label: 'Quick start',
    description: 'Balanced depth and gentle motion with safe performance settings',
    swatch: 'linear-gradient(135deg, #ece8e1 0%, #8f8b84 100%)',
    settings: {
      mode: 'DRIFT' as ModeName,
      colorMode: 'TRUE' as ColorMode,
      quality: 'HIGH',
      particleCount: 250_000,
      adaptiveFPS: true,
      pointSize: 1.05,
      depthScale: 0.32,
      intensity: 1.3,
      noiseSpeed: 0.55,
      noiseFrequency: 1.2,
      noiseStrength: 0.7,
      splashStrength: 1.4,
      bloom: { enabled: false, strength: 0.45, threshold: 0.7 },
      dof: { amount: 0.08, focus: 0.5, range: 0.14 },
      grade: { ...NEUTRAL_GRADE },
    },
  },
  {
    id: 'calm-drift',
    label: 'Calm Drift',
    description: 'Slow atmospheric drift with cool slate tint and soft focus',
    swatch: 'linear-gradient(135deg, #687a92 0%, #e8eef8 100%)',
    settings: {
      mode: 'DRIFT',
      colorMode: 'TRUE',
      pointSize: 1.1,
      depthScale: 0.35,
      intensity: 1.2,
      noiseSpeed: 0.35,
      noiseFrequency: 0.9,
      noiseStrength: 0.55,
      splashStrength: 1.1,
      bloom: { enabled: false, strength: 0.35, threshold: 0.72 },
      dof: { amount: 0.22, focus: 0.5, range: 0.16 },
      grade: { mix: 0.55, a: '#070a0f', b: '#687a92', c: '#e8eef8' },
    },
  },
  {
    id: 'depth-pop',
    label: 'Depth Pop',
    description: 'Pronounced 3D relief with crisp foreground separation',
    swatch: 'linear-gradient(135deg, #1d222b 0%, #d8e1eb 100%)',
    settings: {
      mode: 'DEPTH',
      colorMode: 'TRUE',
      pointSize: 1.2,
      depthScale: 0.65,
      intensity: 1.38,
      noiseSpeed: 0.45,
      noiseFrequency: 1.1,
      noiseStrength: 0.45,
      splashStrength: 1.3,
      bloom: { enabled: false, strength: 0.4, threshold: 0.7 },
      dof: { amount: 0.34, focus: 0.52, range: 0.11 },
      grade: { mix: 0.2, a: '#050506', b: '#7d838c', c: '#f5f4f0' },
    },
  },
  {
    id: 'storm',
    label: 'Storm',
    description: 'High-energy swarm turbulence with electric slate highlights',
    swatch: 'linear-gradient(135deg, #273c5a 0%, #98c1d9 100%)',
    settings: {
      mode: 'SWARM',
      colorMode: 'TRUE',
      pointSize: 1.15,
      depthScale: 0.45,
      intensity: 1.35,
      noiseSpeed: 1.55,
      noiseFrequency: 2.1,
      noiseStrength: 1.45,
      splashStrength: 2.4,
      bloom: { enabled: true, strength: 0.28, threshold: 0.78 },
      dof: { amount: 0.1, focus: 0.5, range: 0.16 },
      grade: { mix: 0.65, a: '#060812', b: '#3d5a80', c: '#98c1d9' },
    },
  },
  {
    id: 'ink-dust',
    label: 'Ink Dust',
    description: 'Fine stipple particles gathering on bright archival paper',
    swatch: 'linear-gradient(135deg, #f5f1ea 0%, #3a3733 100%)',
    settings: {
      mode: 'GATHER',
      colorMode: 'ON_WHITE',
      pointSize: 0.9,
      depthScale: 0.28,
      intensity: 1.05,
      noiseSpeed: 0.42,
      noiseFrequency: 1.35,
      noiseStrength: 0.6,
      splashStrength: 1.2,
      bloom: { enabled: false, strength: 0.3, threshold: 0.75 },
      dof: { amount: 0.05, focus: 0.5, range: 0.14 },
      grade: { mix: 0.35, a: '#121110', b: '#6f6a63', c: '#f5f1ea' },
    },
  },
  {
    id: 'glow-field',
    label: 'Glow Field',
    description: 'Luminous travel field with bloom and magenta-cyan grade',
    swatch: 'linear-gradient(135deg, #b83280 0%, #4fd1c5 100%)',
    settings: {
      mode: 'TRAVEL',
      colorMode: 'TRUE',
      pointSize: 0.95,
      depthScale: 0.48,
      intensity: 1.42,
      noiseSpeed: 0.75,
      noiseFrequency: 1.45,
      noiseStrength: 0.85,
      splashStrength: 1.7,
      bloom: { enabled: true, strength: 0.52, threshold: 0.62 },
      dof: { amount: 0.18, focus: 0.48, range: 0.15 },
      grade: { mix: 0.75, a: '#0b0314', b: '#b83280', c: '#4fd1c5' },
    },
  },
  {
    id: 'liquid-melt',
    label: 'Liquid Melt',
    description: 'Fluid downward melt with warm amber glow',
    swatch: 'linear-gradient(135deg, #c85a17 0%, #ffd180 100%)',
    settings: {
      mode: 'MELT',
      colorMode: 'TRUE',
      pointSize: 1.3,
      depthScale: 0.42,
      intensity: 1.28,
      noiseSpeed: 0.65,
      noiseFrequency: 0.85,
      noiseStrength: 1.15,
      splashStrength: 1.5,
      bloom: { enabled: true, strength: 0.22, threshold: 0.74 },
      dof: { amount: 0.2, focus: 0.5, range: 0.15 },
      grade: { mix: 0.7, a: '#0e0402', b: '#c85a17', c: '#ffd180' },
    },
  },
];

export interface PresetsBarOptions {
  onSelectPreset: (settings: PresetSettings, preset: GuidedPreset) => void;
  getDeviceQualityCap?: () => DeviceQualityCap;
}

export class PresetsBar {
  private container: HTMLElement;
  private options: PresetsBarOptions;
  private activePresetId: string | null = null;
  private isVisible: boolean = false;

  constructor(parent: HTMLElement, options: PresetsBarOptions) {
    this.options = options;
    this.container = document.createElement('nav');
    this.container.className = 'presets-bar';
    this.container.setAttribute('aria-label', 'Guided presets');

    this.render();
    parent.appendChild(this.container);
  }

  public setVisible(visible: boolean): void {
    if (this.isVisible === visible) return;
    this.isVisible = visible;
    this.container.classList.toggle('is-visible', visible);
    this.container.setAttribute('aria-hidden', String(!visible));
  }

  public getActivePresetId(): string | null {
    return this.activePresetId;
  }

  public setActivePreset(presetId: string | null): void {
    if (this.activePresetId === presetId) return;
    this.activePresetId = presetId;
    this.syncActiveClasses();
  }

  public setCustom(): void {
    this.setActivePreset(null);
  }

  private syncActiveClasses(): void {
    const isCustom = this.activePresetId === null;
    this.container.querySelectorAll<HTMLButtonElement>('.preset-chip').forEach((btn) => {
      const id = btn.getAttribute('data-preset-id');
      const active = id === this.activePresetId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    const customPill = this.container.querySelector('.preset-custom-indicator');
    if (customPill) {
      customPill.classList.toggle('active', isCustom);
    }
  }

  private render(): void {
    const isCustom = this.activePresetId === null;

    this.container.innerHTML = `
      <div class="presets-bar-track glassmorphic-panel">
        <span class="presets-bar-label">Presets</span>
        <div class="presets-bar-list" role="group" aria-label="Preset looks">
          ${GUIDED_PRESETS.map((preset) => {
            const active = preset.id === this.activePresetId;
            return `
              <button
                type="button"
                class="preset-chip ${active ? 'active' : ''}"
                data-preset-id="${preset.id}"
                aria-pressed="${active}"
                title="${preset.description}"
              >
                <span class="preset-swatch" style="background: ${preset.swatch};" aria-hidden="true"></span>
                <span class="preset-label">${preset.label}</span>
              </button>
            `;
          }).join('')}
        </div>
        <span
          class="preset-custom-indicator ${isCustom ? 'active' : ''}"
          aria-live="polite"
          title="Active when settings differ from a preset"
        >Custom</span>
      </div>
    `;

    this.container.setAttribute('aria-hidden', String(!this.isVisible));

    this.container.querySelectorAll<HTMLButtonElement>('.preset-chip').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.getAttribute('data-preset-id');
        const preset = GUIDED_PRESETS.find((p) => p.id === id);
        if (!preset) return;

        const cap = this.options.getDeviceQualityCap?.() ?? getDefaultDeviceQualityCap();
        const clamped = clampPresetToDeviceCap(preset.settings, cap);

        this.activePresetId = preset.id;
        this.syncActiveClasses();
        this.options.onSelectPreset(clamped, preset);
      });
    });
  }
}
