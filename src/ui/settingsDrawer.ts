/**
 * Collapsible Settings Drawer for Drift
 * Real-time particle geometry, rendering quality, motion dynamics, HUD overlay toggles,
 * debug telemetry control, and Depth Anything V2/V3 ONNX architecture details.
 */

import { getBackendHelpText, type ModelBackend } from '@/depth';
import {
  formatRecommendationSummary,
  getDeviceCapabilities,
  isParticleCountAboveRecommended,
  isQualityAboveRecommended,
  type DeviceCapabilities,
} from '@/engine';
import type {
  ColorMode,
  DepthCacheStatus,
  DepthModelId,
  ModeName,
  OverlayName,
  ParticleSettings,
  QualityLevel,
} from '@/types';
import { createFocusTrap, prefersReducedMotion, type FocusTrap } from './accessibility';
import { ICONS } from './icons';
import { bindDepthSection, renderDepthSection, syncDepthSection } from './sections/depthSection';
import {
  bindFocusGlowSection,
  renderFocusGlowSection,
  syncFocusGlowSection,
} from './sections/focusGlowSection';
import { bindGradeSection, renderGradeSection, syncGradeSection } from './sections/gradeSection';
import { ModelSection } from './sections/modelSection';
import {
  bindTiltSection,
  renderTiltSection,
  saveTiltPreference,
  syncTiltSection,
} from './sections/tiltSection';

export interface SettingsDrawerOptions {
  onSettingsChange: (settings: Partial<ParticleSettings>) => void;
  onResetDefaults: () => void;
  onClose: () => void;
  onToggleDepthView?: () => void;
  onZoomReset?: () => void;
  onOpenCredits?: () => void;
  onReplayTour?: () => void;
  onClearCachedModels?: () => Promise<void>;
  onGetCacheStatus?: () => Promise<DepthCacheStatus>;
  onRetryModel?: () => void;
  onUseProceduralFallback?: () => void;
  onClickToFocusChange?: (active: boolean) => void;
  onShowToast?: (msg: string) => void;
  isPerfIndicatorVisible?: () => boolean;
  onTogglePerfIndicator?: (visible: boolean) => void;
}

type SectionId =
  | 'quick'
  | 'motion'
  | 'look'
  | 'depth'
  | 'focus-glow'
  | 'performance'
  | 'advanced';

const QUALITY_NOTES: Record<QualityLevel, string> = {
  STANDARD: 'Standard: 1x DPR, lowest GPU load and best battery life.',
  HIGH: 'High: 2x supersampling, balanced clarity and frame rate.',
  ULTRA: 'Ultra: 3x supersampling, highest fidelity with heavy GPU load.',
};

const MOTION_MODES: { value: ModeName; label: string }[] = [
  { value: 'DRIFT', label: 'Drift' },
  { value: 'SPLASH', label: 'Splash' },
  { value: 'GATHER', label: 'Gather' },
  { value: 'DEPTH', label: 'Depth' },
  { value: 'TRAVEL', label: 'Travel' },
  { value: 'SWARM', label: 'Swarm' },
  { value: 'MELT', label: 'Melt' },
];

const PALETTE_OPTIONS: { value: ColorMode; label: string }[] = [
  { value: 'TRUE', label: 'True' },
  { value: 'NEGATIVE', label: 'Negative' },
  { value: 'ON_WHITE', label: 'Paper' },
];

const OVERLAYS_LIST: { name: OverlayName; label: string }[] = [
  { name: 'MARKS', label: 'Marks' },
  { name: 'TRACKERS', label: 'Trackers' },
  { name: 'LINKS', label: 'Links' },
  { name: 'SCAN', label: 'Scan' },
  { name: 'TRAILS', label: 'Trails' },
  { name: 'DRAW', label: 'Draw' },
];

const SEARCH_ICON_SVG = `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
  <circle cx="11" cy="11" r="8"></circle>
  <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
</svg>`;

function isCoarsePointerDevice(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches
  );
}

export class SettingsDrawer {
  private container: HTMLElement;
  private backdrop: HTMLElement;
  private options: SettingsDrawerOptions;
  private settings: ParticleSettings;
  private isOpen: boolean = false;
  private clickToFocus: boolean = false;
  private depthMode: 'MODEL' | 'HEURISTIC' = 'MODEL';
  private pipelineProvider: string = 'WEBGPU';
  private driftFeather: number = 0.35;
  private focusTrap: FocusTrap;
  private modelSection: ModelSection;
  private deviceCaps: DeviceCapabilities = getDeviceCapabilities();
  private searchQuery: string = '';
  private expandedSections: Record<SectionId, boolean> = {
    quick: true,
    motion: false,
    look: false,
    depth: false,
    'focus-glow': false,
    performance: false,
    advanced: false,
  };

  constructor(parent: HTMLElement, initialSettings: ParticleSettings, options: SettingsDrawerOptions) {
    this.options = options;
    this.settings = JSON.parse(JSON.stringify(initialSettings));

    this.modelSection = new ModelSection({
      initialModelId: this.settings.modelId ?? 'v2-small',
      onModelChange: (modelId: DepthModelId) => {
        this.settings.modelId = modelId;
        this.updateAboutModelName(modelId);
        this.options.onSettingsChange({ modelId });
      },
      onClearCache: () =>
        this.options.onClearCachedModels ? this.options.onClearCachedModels() : Promise.resolve(),
      onGetCacheStatus: this.options.onGetCacheStatus,
      onRetryModel: this.options.onRetryModel,
      onUseProceduralFallback: this.options.onUseProceduralFallback,
    });

    if (typeof navigator !== 'undefined' && 'gpu' in navigator) {
      this.pipelineProvider = 'WEBGPU';
    } else {
      this.pipelineProvider = 'WASM';
    }

    this.backdrop = document.createElement('div');
    this.backdrop.className = 'drawer-backdrop';
    this.backdrop.addEventListener('click', () => this.close());

    this.container = document.createElement('div');
    this.container.className = 'settings-drawer-panel';
    this.container.setAttribute('role', 'dialog');
    this.container.setAttribute('aria-modal', 'true');
    this.container.setAttribute('aria-label', 'Simulation settings');
    this.container.setAttribute('aria-hidden', 'true');

    this.focusTrap = createFocusTrap(this.container, {
      onEscape: () => this.close(),
    });

    this.render();
    parent.appendChild(this.backdrop);
    parent.appendChild(this.container);
  }

  public updateSettings(settings: ParticleSettings): void {
    this.settings = JSON.parse(JSON.stringify(settings));
    if (this.container.querySelector('.drawer-body')) {
      this.syncDOM();
    } else {
      this.render();
    }
  }

  public setPipelineProvider(provider: string): void {
    const formatted = provider.toUpperCase();
    if (this.pipelineProvider !== formatted) {
      this.pipelineProvider = formatted;
      if (formatted === 'PROCEDURAL' || formatted === 'HEURISTIC') {
        this.depthMode = 'HEURISTIC';
      }
      this.syncProviderStatus();
    }
  }

  public setDepthMode(mode: 'MODEL' | 'HEURISTIC', provider?: string): void {
    let changed = false;
    if (this.depthMode !== mode) {
      this.depthMode = mode;
      changed = true;
    }
    if (provider) {
      const formatted = provider.toUpperCase();
      if (this.pipelineProvider !== formatted) {
        this.pipelineProvider = formatted;
        changed = true;
      }
    }
    if (changed) {
      this.syncProviderStatus();
    }
  }

  public open(): void {
    this.syncFeatherFromDock();
    void this.modelSection.refreshStatus();
    this.isOpen = true;
    this.backdrop.classList.add('active');
    this.container.classList.add('open');
    this.container.setAttribute('aria-hidden', 'false');
    const closeBtn = this.container.querySelector<HTMLButtonElement>('.drawer-close-btn');
    this.focusTrap.activate(closeBtn);
  }

  public close(): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.backdrop.classList.remove('active');
    this.container.classList.remove('open');
    this.container.setAttribute('aria-hidden', 'true');
    this.options.onClose();
    this.focusTrap.deactivate(true);
  }

  public toggle(): void {
    if (this.isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  public getIsOpen(): boolean {
    return this.isOpen;
  }

  public isDrawerOpen(): boolean {
    return this.isOpen;
  }

  public refreshCacheStatus(): Promise<void> {
    return this.modelSection.refreshStatus();
  }

  public syncAudioState(): void {
    // Audio controls live in AudioPanel; retained for interface parity.
  }

  public updateAudioMeter(_frame?: unknown): void {
    // Audio meter lives in AudioPanel; retained for interface parity.
  }

  public syncPerfIndicatorToggle(visible: boolean): void {
    const check = this.container.querySelector<HTMLInputElement>('#toggle-perf-indicator');
    if (check) {
      check.checked = visible;
    }
  }

  private syncRecommendationWarnings(): void {
    const pWarn = this.container.querySelector<HTMLElement>('#warn-particle-count');
    if (pWarn) {
      pWarn.hidden = !isParticleCountAboveRecommended(this.settings.particleCount, this.deviceCaps);
    }
    const qWarn = this.container.querySelector<HTMLElement>('#warn-render-quality');
    if (qWarn) {
      qWarn.hidden = !isQualityAboveRecommended(this.settings.quality, this.deviceCaps);
    }
  }

  private formatCount(val: number): string {
    return (val / 1000).toFixed(0) + 'k';
  }

  private formatTrackerDensity(val: number): string {
    const label = val <= 0.3 ? 'Sparse' : val >= 0.7 ? 'Dense' : 'Balanced';
    return `${label} (${val.toFixed(2)})`;
  }

  private formatModeLabel(): string {
    return this.depthMode === 'MODEL' ? 'Model' : 'Heuristic';
  }

  private formatProviderLabel(): string {
    if (this.pipelineProvider === 'WEBGPU') return 'WebGPU';
    if (this.pipelineProvider === 'WASM') return 'WASM';
    if (this.pipelineProvider === 'PROCEDURAL') return 'Procedural';
    return this.pipelineProvider;
  }

  private syncFeatherFromDock(): void {
    const dockSlider = document.querySelector<HTMLInputElement>('#drift-softness-slider');
    if (dockSlider) {
      const val = parseFloat(dockSlider.value);
      if (!Number.isNaN(val)) {
        this.driftFeather = val;
        const drawerSlider = this.container.querySelector<HTMLInputElement>('#slider-drift-feather');
        const drawerVal = this.container.querySelector('#val-drift-feather');
        if (drawerSlider) drawerSlider.value = String(val);
        if (drawerVal) drawerVal.textContent = `${Math.round(val * 100)}%`;
      }
    }
  }

  private syncProviderStatus(): void {
    const pill = this.container.querySelector('.depth-hud-pill');
    const modeEl = this.container.querySelector('.depth-hud-mode');
    const provEl = this.container.querySelector('.depth-hud-provider');
    const backendKey: ModelBackend =
      this.pipelineProvider === 'WEBGPU'
        ? 'webgpu'
        : this.pipelineProvider === 'WASM'
          ? 'wasm'
          : this.depthMode === 'HEURISTIC'
            ? 'heuristic'
            : 'unknown';
    if (pill) {
      pill.className = `depth-hud-pill depth-hud-${this.depthMode.toLowerCase()}`;
      pill.setAttribute('title', getBackendHelpText(backendKey));
    }
    if (modeEl) modeEl.textContent = this.formatModeLabel();
    if (provEl) provEl.textContent = this.formatProviderLabel();
  }

  private updateAboutModelName(modelId: DepthModelId): void {
    const aboutName = this.container.querySelector('.about-model-name');
    if (aboutName) {
      aboutName.textContent =
        modelId === 'v3-small' ? 'Depth Anything V3 Small' : 'Depth Anything V2 Small';
    }
  }

  private syncDOM(): void {
    const s = this.settings;
    const ov = s.overlays;

    // Motion mode pills
    this.container.querySelectorAll<HTMLButtonElement>('.drawer-mode-btn').forEach((btn) => {
      const active = btn.dataset.mode === s.mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    });

    // Palette
    this.container.querySelectorAll<HTMLButtonElement>('.palette-seg-btn').forEach((btn) => {
      const active = btn.dataset.color === s.colorMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    });

    // Quality
    this.container.querySelectorAll<HTMLButtonElement>('.quality-seg-btn[data-quality]').forEach((btn) => {
      const active = btn.dataset.quality === s.quality;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    });
    const qualityNote = this.container.querySelector('#quality-cost-note');
    if (qualityNote) {
      qualityNote.textContent = QUALITY_NOTES[s.quality] || QUALITY_NOTES.HIGH;
    }
    this.syncRecommendationWarnings();

    // Model section & About label
    const modelId: DepthModelId = s.modelId ?? 'v2-small';
    this.modelSection.syncModelId(modelId);
    this.updateAboutModelName(modelId);

    // Sliders
    this.setSlider('#slider-intensity', '#val-intensity', s.intensity, `${s.intensity.toFixed(2)}x`);
    this.setSlider('#slider-point-size', '#val-point-size', s.pointSize, `${s.pointSize.toFixed(1)}px`);
    this.setSlider('#slider-noise-speed', '#val-noise-speed', s.noiseSpeed, s.noiseSpeed.toFixed(2));
    this.setSlider('#slider-noise-strength', '#val-noise-strength', s.noiseStrength, s.noiseStrength.toFixed(2));
    this.setSlider('#slider-splash-strength', '#val-splash-strength', s.splashStrength, s.splashStrength.toFixed(2));
    this.setSlider('#slider-depth-scale', '#val-depth-scale', s.depthScale, `${s.depthScale.toFixed(2)}x`);
    this.setSlider('#slider-particle-count', '#val-particle-count', s.particleCount, this.formatCount(s.particleCount));
    this.setSlider('#slider-line-weight', '#val-line-weight', ov.lineWeight, `${ov.lineWeight.toFixed(1)}px`);
    this.setSlider(
      '#slider-tracker-density',
      '#val-tracker-density',
      ov.trackerDensity,
      this.formatTrackerDensity(ov.trackerDensity)
    );
    this.setSlider(
      '#slider-link-distance',
      '#val-link-distance',
      ov.linkDistanceThreshold,
      ov.linkDistanceThreshold.toFixed(3)
    );
    this.setSlider('#slider-scan-speed', '#val-scan-speed', ov.scanSpeed, `${ov.scanSpeed.toFixed(2)}x`);
    this.setSlider('#slider-trail-fade', '#val-trail-fade', ov.trailFade, ov.trailFade.toFixed(2));
    syncDepthSection(this.container, s.depth);
    syncGradeSection(this.container, s.grade);
    syncFocusGlowSection(this.container, s.dof, s.bloom, this.clickToFocus);
    syncTiltSection(this.container, !!s.tiltToLook);

    // Checkboxes
    const fpsCheck = this.container.querySelector<HTMLInputElement>('#toggle-adaptive-fps');
    if (fpsCheck) fpsCheck.checked = !!s.adaptiveFPS;

    const centerCheck = this.container.querySelector<HTMLInputElement>('#toggle-center-on-content');
    if (centerCheck) centerCheck.checked = s.centerOnContent !== false;

    const debugCheck = this.container.querySelector<HTMLInputElement>('#toggle-debug-readout');
    if (debugCheck) debugCheck.checked = !!s.debug;

    if (this.options.isPerfIndicatorVisible) {
      this.syncPerfIndicatorToggle(this.options.isPerfIndicatorVisible());
    }

    // Overlays
    this.container.querySelectorAll<HTMLButtonElement>('.drawer-overlay-btn').forEach((btn) => {
      const overlayName = btn.dataset.overlay as OverlayName | undefined;
      const toggleType = btn.dataset.toggle;
      if (toggleType === 'cropMarks') {
        const active = ov.cropMarks !== false;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      } else if (overlayName) {
        const active = !!ov.active[overlayName];
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-pressed', active ? 'true' : 'false');
      }
    });
  }

  private setSlider(sliderSel: string, valSel: string, numValue: number, textValue: string): void {
    const slider = this.container.querySelector<HTMLInputElement>(sliderSel);
    const valEl = this.container.querySelector(valSel);
    if (slider) slider.value = String(numValue);
    if (valEl) valEl.textContent = textValue;
  }

  private renderCollapsibleSection(
    id: Exclude<SectionId, 'quick'>,
    title: string,
    keywords: string,
    bodyHtml: string,
    hideInnerTitles: boolean = false
  ): string {
    const isExpanded = this.expandedSections[id];
    return `
      <section
        class="settings-section drawer-section drawer-collapsible ${isExpanded ? 'is-expanded' : ''}"
        data-section-id="${id}"
        data-section-keywords="${keywords}"
      >
        <button
          type="button"
          class="drawer-section-toggle"
          aria-expanded="${isExpanded}"
          aria-controls="drawer-section-panel-${id}"
        >
          <span class="drawer-section-toggle-title">${title}</span>
          <span class="drawer-section-chevron" aria-hidden="true">${ICONS.chevronDown}</span>
        </button>
        <div
          class="drawer-section-panel"
          id="drawer-section-panel-${id}"
          aria-hidden="${isExpanded ? 'false' : 'true'}"
          ${isExpanded ? '' : 'inert'}
        >
          <div class="drawer-section-panel-inner">
            <div class="drawer-section-content ${hideInnerTitles ? 'drawer-section-hide-inner-title' : ''}">
              ${bodyHtml}
              <div class="section-footer-reset">
                <button
                  type="button"
                  class="section-reset-btn"
                  data-reset-section="${id}"
                  title="Reset ${title} to defaults"
                >
                  ${ICONS.refresh}
                  <span>Reset to defaults</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    `;
  }

  private setSectionExpanded(id: Exclude<SectionId, 'quick'>, expanded: boolean): void {
    const section = this.container.querySelector<HTMLElement>(`.drawer-collapsible[data-section-id="${id}"]`);
    if (!section) return;
    const toggle = section.querySelector<HTMLButtonElement>('.drawer-section-toggle');
    const panel = section.querySelector<HTMLElement>('.drawer-section-panel');
    section.classList.toggle('is-expanded', expanded);
    toggle?.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    if (panel) {
      panel.setAttribute('aria-hidden', expanded ? 'false' : 'true');
      panel.inert = !expanded;
    }
  }

  private applySearchFilter(): void {
    const query = this.searchQuery.trim().toLowerCase();
    const clearBtn = this.container.querySelector<HTMLButtonElement>('#drawer-search-clear');
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', query.length === 0);
    }

    const sections = this.container.querySelectorAll<HTMLElement>('.drawer-section[data-section-id]');
    let visibleSectionCount = 0;

    sections.forEach((section) => {
      const sectionId = section.dataset.sectionId as SectionId;
      const sectionKeywords = (section.dataset.sectionKeywords || '').toLowerCase();
      const titleText = (
        section.querySelector('.drawer-section-toggle-title, .section-title')?.textContent || ''
      ).toLowerCase();

      const items = section.querySelectorAll<HTMLElement>(
        '.setting-item, .about-card, .about-licenses, .drawer-help-actions'
      );

      if (!query) {
        section.classList.remove('hidden');
        items.forEach((item) => item.classList.remove('hidden'));
        if (sectionId !== 'quick') {
          this.setSectionExpanded(sectionId, this.expandedSections[sectionId]);
        }
        visibleSectionCount++;
        return;
      }

      const sectionMatches = titleText.includes(query) || sectionKeywords.includes(query);
      let matchedItems = 0;

      items.forEach((item) => {
        const itemText = (item.textContent || '').toLowerCase();
        const itemKeywords = (item.dataset.keywords || '').toLowerCase();
        const isMatch = sectionMatches || itemText.includes(query) || itemKeywords.includes(query);
        item.classList.toggle('hidden', !isMatch);
        if (isMatch) matchedItems++;
      });

      const showSection = matchedItems > 0;
      section.classList.toggle('hidden', !showSection);
      if (showSection) {
        visibleSectionCount++;
        if (sectionId !== 'quick') {
          this.setSectionExpanded(sectionId, true);
        }
      }
    });

    const emptyEl = this.container.querySelector<HTMLElement>('#drawer-search-empty');
    const queryEl = this.container.querySelector<HTMLElement>('#drawer-search-query');
    if (emptyEl) {
      emptyEl.classList.toggle('hidden', !query || visibleSectionCount > 0);
    }
    if (queryEl) {
      queryEl.textContent = this.searchQuery.trim();
    }
  }

  private resetSection(sectionId: SectionId): void {
    const isCoarse = isCoarsePointerDevice();
    let patch: Partial<ParticleSettings> = {};
    let label = '';

    switch (sectionId) {
      case 'quick':
        patch = {
          mode: 'DRIFT',
          particleCount: isCoarse ? 200_000 : 450_000,
          pointSize: 1.0,
          quality: isCoarse ? 'STANDARD' : 'HIGH',
        };
        label = 'Quick controls';
        break;
      case 'motion':
        patch = {
          noiseSpeed: 0.6,
          noiseStrength: 0.8,
          splashStrength: 1.5,
          depthScale: 0.3,
        };
        this.driftFeather = 0.35;
        this.setSlider('#slider-drift-feather', '#val-drift-feather', 0.35, '35%');
        {
          const dockSlider = document.querySelector<HTMLInputElement>('#drift-softness-slider');
          if (dockSlider) {
            dockSlider.value = '0.35';
            dockSlider.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
        label = 'Motion & dynamics';
        break;
      case 'look':
        patch = {
          intensity: 1.35,
          colorMode: 'TRUE',
          grade: { mix: 0, a: '#050506', b: '#808080', c: '#ffffff' },
        };
        label = 'Look & grade';
        break;
      case 'depth':
        patch = {
          depth: {
            gamma: 1,
            contrast: 1,
            nearClip: 0,
            farClip: 1,
            invert: false,
            edgeSmooth: 0.4,
          },
        };
        label = 'Image & depth';
        break;
      case 'focus-glow':
        patch = {
          dof: { amount: 0, focus: 0.5, range: 0.12 },
          bloom: { enabled: false, strength: 0.6, threshold: 0.6 },
        };
        this.clickToFocus = false;
        this.options.onClickToFocusChange?.(false);
        label = 'Focus & glow';
        break;
      case 'performance':
        patch = {
          adaptiveFPS: true,
          centerOnContent: true,
        };
        label = 'Quality & performance';
        break;
      case 'advanced':
        patch = {
          overlays: {
            active: {
              LINKS: false,
              TRACKERS: true,
              SCAN: false,
              TRAILS: false,
              MARKS: true,
              DRAW: false,
            },
            lineWeight: 1.0,
            trackerDensity: 0.5,
            linkDistanceThreshold: 0.05,
            scanSpeed: 1.0,
            trailFade: 0.15,
            cropMarks: true,
          },
          tiltToLook: false,
          modelId: 'v2-small',
          debug: false,
        };
        saveTiltPreference(false);
        label = 'Advanced';
        break;
    }

    this.settings = {
      ...this.settings,
      ...patch,
      overlays: patch.overlays
        ? { ...patch.overlays, active: { ...patch.overlays.active } }
        : this.settings.overlays,
      depth: patch.depth ? { ...patch.depth } : this.settings.depth,
      dof: patch.dof ? { ...patch.dof } : this.settings.dof,
      bloom: patch.bloom ? { ...patch.bloom } : this.settings.bloom,
      grade: patch.grade ? { ...patch.grade } : this.settings.grade,
    };

    this.options.onSettingsChange(patch);
    this.syncDOM();
    this.options.onShowToast?.(`${label} reset to defaults`);
  }

  public render(): void {
    const s = this.settings;
    const ov = s.overlays;
    const isCropMarksActive = ov.cropMarks !== false;

    const motionBody = `
      <!-- Speed Slider -->
      <div class="setting-item" data-keywords="noise speed motion dynamics">
        <div class="setting-label-row">
          <label for="slider-noise-speed">Speed</label>
          <span class="setting-value" id="val-noise-speed">${s.noiseSpeed.toFixed(2)}</span>
        </div>
        <input
          type="range"
          id="slider-noise-speed"
          min="0.0"
          max="2.5"
          step="0.05"
          value="${s.noiseSpeed}"
          class="range-slider"
          aria-label="Particle motion turbulence speed"
        />
      </div>

      <!-- Strength Slider -->
      <div class="setting-item" data-keywords="noise strength turbulence amplitude">
        <div class="setting-label-row">
          <label for="slider-noise-strength">Strength</label>
          <span class="setting-value" id="val-noise-strength">${s.noiseStrength.toFixed(2)}</span>
        </div>
        <input
          type="range"
          id="slider-noise-strength"
          min="0.0"
          max="3.0"
          step="0.05"
          value="${s.noiseStrength}"
          class="range-slider"
          aria-label="Particle motion displacement strength"
        />
      </div>

      <!-- Splash Impulse Slider -->
      <div class="setting-item" data-keywords="splash impulse scatter">
        <div class="setting-label-row">
          <label for="slider-splash-strength">Splash impulse</label>
          <span class="setting-value" id="val-splash-strength">${s.splashStrength.toFixed(2)}</span>
        </div>
        <input
          type="range"
          id="slider-splash-strength"
          min="0.2"
          max="4.0"
          step="0.1"
          value="${s.splashStrength}"
          class="range-slider"
          aria-label="Splash mode scatter impulse strength"
        />
      </div>

      <!-- Softness (Drift feather) Slider -->
      <div class="setting-item" data-keywords="softness drift feather">
        <div class="setting-label-row">
          <label for="slider-drift-feather">Softness</label>
          <span class="setting-value" id="val-drift-feather">${Math.round(this.driftFeather * 100)}%</span>
        </div>
        <input
          type="range"
          id="slider-drift-feather"
          min="0.05"
          max="1.0"
          step="0.05"
          value="${this.driftFeather}"
          class="range-slider"
          aria-label="Drift dissolve front softness"
        />
      </div>

      <!-- Depth Extrusion Slider (0.0 to 1.0) -->
      <div class="setting-item" data-keywords="depth extrusion z scale">
        <div class="setting-label-row">
          <label for="slider-depth-scale">Depth extrusion</label>
          <span class="setting-value" id="val-depth-scale">${s.depthScale.toFixed(2)}x</span>
        </div>
        <input
          type="range"
          id="slider-depth-scale"
          min="0.0"
          max="1.0"
          step="0.05"
          value="${s.depthScale}"
          class="range-slider"
        />
      </div>
    `;

    const lookBody = `
      <!-- Intensity Slider (0.5 to 1.8) -->
      <div class="setting-item" data-keywords="intensity brightness luminance">
        <div class="setting-label-row">
          <label for="slider-intensity">Intensity</label>
          <span class="setting-value" id="val-intensity">${s.intensity.toFixed(2)}x</span>
        </div>
        <input
          type="range"
          id="slider-intensity"
          min="0.5"
          max="1.8"
          step="0.05"
          value="${s.intensity}"
          class="range-slider"
          aria-label="Color luminance intensity multiplier"
        />
      </div>

      <!-- Palette Selector -->
      <div class="setting-item" data-keywords="palette color mode true negative paper">
        <span class="setting-subhead" id="label-palette-select">Palette</span>
        <div class="quality-segmented-control" role="radiogroup" aria-labelledby="label-palette-select">
          ${PALETTE_OPTIONS.map((opt) => {
            const active = s.colorMode === opt.value;
            return `
              <button
                type="button"
                class="quality-seg-btn palette-seg-btn ${active ? 'active' : ''}"
                data-color="${opt.value}"
                role="radio"
                aria-checked="${active}"
              >
                ${opt.label}
              </button>
            `;
          }).join('')}
        </div>
      </div>

      ${renderGradeSection(s.grade)}
    `;

    const depthBody = `
      ${renderDepthSection(s.depth)}

      <!-- Inspect Depth Map -->
      <div class="setting-item action-item" data-keywords="inspect depth map view d">
        <div class="setting-label-row">
          <span class="setting-label-text">Depth map inspector</span>
          <span class="setting-shortcut">Key [D]</span>
        </div>
        <button type="button" id="btn-show-depth-map" class="btn-drawer-action" title="View 2D monocular depth map">
          ${ICONS.layers}
          <span>Inspect depth map (D)</span>
        </button>
      </div>
    `;

    const perfVisible = this.options.isPerfIndicatorVisible ? this.options.isPerfIndicatorVisible() : true;
    const performanceBody = `
      <!-- Adaptive 60 FPS Toggle -->
      <div class="setting-item toggle-item" data-keywords="adaptive fps 60 performance">
        <div class="toggle-text">
          <label for="toggle-adaptive-fps" class="toggle-label">Adaptive 60 FPS</label>
          <span class="toggle-description" id="desc-adaptive-fps">Balances particle count to maintain 60 FPS</span>
        </div>
        <label class="switch">
          <input type="checkbox" id="toggle-adaptive-fps" aria-describedby="desc-adaptive-fps" ${s.adaptiveFPS ? 'checked' : ''} />
          <span class="slider-switch"></span>
        </label>
      </div>

      <!-- Performance Indicator Toggle -->
      <div class="setting-item toggle-item" data-keywords="performance indicator fps quality badge hud">
        <div class="toggle-text">
          <label for="toggle-perf-indicator" class="toggle-label">Performance indicator</label>
          <span class="toggle-description" id="desc-perf-indicator">Shows compact FPS &amp; quality pill on canvas</span>
        </div>
        <label class="switch">
          <input type="checkbox" id="toggle-perf-indicator" aria-describedby="desc-perf-indicator" ${perfVisible ? 'checked' : ''} />
          <span class="slider-switch"></span>
        </label>
      </div>

      <!-- Centre on subject Toggle -->
      <div class="setting-item toggle-item" data-keywords="centre center subject viewport">
        <div class="toggle-text">
          <label for="toggle-center-on-content" class="toggle-label">Centre on subject</label>
          <span class="toggle-description" id="desc-center-on-content">Centers viewport on subject visual mass</span>
        </div>
        <label class="switch">
          <input type="checkbox" id="toggle-center-on-content" aria-describedby="desc-center-on-content" ${s.centerOnContent !== false ? 'checked' : ''} />
          <span class="slider-switch"></span>
        </label>
      </div>

      <!-- Reset View -->
      <div class="setting-item action-item" data-keywords="viewport camera reset zoom pan">
        <div class="setting-label-row">
          <span class="setting-label-text">Viewport camera</span>
          <span class="setting-shortcut">Key [0]</span>
        </div>
        <button type="button" id="btn-reset-view" class="btn-drawer-action" title="Reset camera zoom and pan (0)">
          ${ICONS.refresh}
          <span>Reset view</span>
        </button>
      </div>
    `;

    const advancedBody = `
      <!-- Active Overlays Pills -->
      <div class="setting-item" data-keywords="overlays marks trackers links scan trails draw crop">
        <span class="setting-subhead" id="label-overlay-layers">Overlay layers</span>
        <div class="drawer-overlays-grid" role="group" aria-labelledby="label-overlay-layers">
          ${OVERLAYS_LIST.map((item) => {
            const active = !!ov.active[item.name];
            return `
              <button
                type="button"
                class="drawer-overlay-btn ${active ? 'active' : ''}"
                data-overlay="${item.name}"
                aria-pressed="${active}"
              >
                <span class="indicator-dot" aria-hidden="true"></span>
                <span>${item.label}</span>
              </button>
            `;
          }).join('')}
          <button
            type="button"
            class="drawer-overlay-btn ${isCropMarksActive ? 'active' : ''}"
            data-toggle="cropMarks"
            aria-pressed="${isCropMarksActive}"
          >
            <span class="indicator-dot" aria-hidden="true"></span>
            <span>Crop marks</span>
          </button>
        </div>
      </div>

      <!-- Line Weight Slider -->
      <div class="setting-item" data-keywords="overlay line weight thickness">
        <div class="setting-label-row">
          <label for="slider-line-weight">Overlay line weight</label>
          <span class="setting-value" id="val-line-weight">${ov.lineWeight.toFixed(1)}px</span>
        </div>
        <input
          type="range"
          id="slider-line-weight"
          min="0.5"
          max="4.0"
          step="0.1"
          value="${ov.lineWeight}"
          class="range-slider"
        />
      </div>

      <!-- Tracker Density Slider -->
      <div class="setting-item" data-keywords="tracker density sparse dense">
        <div class="setting-label-row">
          <label for="slider-tracker-density">Tracker density</label>
          <span class="setting-value" id="val-tracker-density">
            ${this.formatTrackerDensity(ov.trackerDensity)}
          </span>
        </div>
        <input
          type="range"
          id="slider-tracker-density"
          min="0.1"
          max="1.0"
          step="0.05"
          value="${ov.trackerDensity}"
          class="range-slider"
        />
      </div>

      <!-- Link Distance Threshold Slider -->
      <div class="setting-item" data-keywords="link distance threshold">
        <div class="setting-label-row">
          <label for="slider-link-distance">Link distance threshold</label>
          <span class="setting-value" id="val-link-distance">${ov.linkDistanceThreshold.toFixed(3)}</span>
        </div>
        <input
          type="range"
          id="slider-link-distance"
          min="0.01"
          max="0.15"
          step="0.005"
          value="${ov.linkDistanceThreshold}"
          class="range-slider"
        />
      </div>

      <!-- Scan Speed Slider -->
      <div class="setting-item" data-keywords="scan plane speed">
        <div class="setting-label-row">
          <label for="slider-scan-speed">Scan plane speed</label>
          <span class="setting-value" id="val-scan-speed">${ov.scanSpeed.toFixed(2)}x</span>
        </div>
        <input
          type="range"
          id="slider-scan-speed"
          min="0.2"
          max="3.0"
          step="0.1"
          value="${ov.scanSpeed}"
          class="range-slider"
        />
      </div>

      <!-- Trail Persistence / Fade Slider -->
      <div class="setting-item" data-keywords="trail persistence fade">
        <div class="setting-label-row">
          <label for="slider-trail-fade">Trail persistence</label>
          <span class="setting-value" id="val-trail-fade">${ov.trailFade.toFixed(2)}</span>
        </div>
        <input
          type="range"
          id="slider-trail-fade"
          min="0.05"
          max="0.50"
          step="0.01"
          value="${ov.trailFade}"
          class="range-slider"
        />
      </div>

      ${renderTiltSection(!!s.tiltToLook)}

      ${this.modelSection.getMarkup(s.modelId ?? 'v2-small')}

      <!-- Debug Readout Toggle -->
      <div class="setting-item toggle-item" data-keywords="debug readout hud fps resolution dpr provider">
        <div class="toggle-text">
          <label for="toggle-debug-readout" class="toggle-label">Debug readout HUD</label>
          <span class="toggle-description" id="desc-debug-readout">Compact readout (FPS, resolution, points, DPR, provider)</span>
        </div>
        <label class="switch">
          <input type="checkbox" id="toggle-debug-readout" aria-describedby="desc-debug-readout" ${s.debug ? 'checked' : ''} />
          <span class="slider-switch"></span>
        </label>
      </div>

      <!-- About & Licenses -->
      <div class="about-card" data-keywords="about depth anything onnx webgpu wasm privacy">
        <div class="about-card-header">
          <span class="about-model-name">${(s.modelId ?? 'v2-small') === 'v3-small' ? 'Depth Anything V3 Small' : 'Depth Anything V2 Small'}</span>
          <div class="depth-hud-pill depth-hud-${this.depthMode.toLowerCase()}">
            <span class="depth-hud-dot" aria-hidden="true"></span>
            <span class="depth-hud-mode">${this.formatModeLabel()}</span>
            <span class="depth-hud-divider" aria-hidden="true">/</span>
            <span class="depth-hud-provider">${this.formatProviderLabel()}</span>
          </div>
        </div>
        <p class="about-desc">
          Relative monocular depth estimation quantized for web deployment via ONNX Runtime Web. Computes continuous depth geometry directly in your browser.
        </p>
        <div class="about-security-badge">
          <span class="security-dot" aria-hidden="true"></span>
          <span>100% client-side. No telemetry or images leave your machine.</span>
        </div>
      </div>

      <div class="about-licenses" data-keywords="open-source licenses mit apache three.js">
        <span class="about-licenses-title">Open-source licenses</span>
        <ul class="license-list">
          <li><strong>Drift Engine:</strong> MIT License</li>
          <li><strong>Depth Anything V2 Small:</strong> Apache License 2.0</li>
          <li><strong>Depth Anything V3 Small:</strong> Apache License 2.0</li>
          <li><strong>ONNX Runtime Web:</strong> MIT License</li>
          <li><strong>Three.js:</strong> MIT License</li>
          <li><strong>Manrope &amp; Noto Serif TC:</strong> SIL OFL 1.1</li>
        </ul>
      </div>

      <div class="drawer-help-actions" data-keywords="replay tour credits licenses help">
        <button type="button" id="btn-replay-tour" class="btn-drawer-action" title="Replay the 3-step guided tour">
          ${ICONS.play}
          <span>Replay tour</span>
        </button>
        <button type="button" id="btn-open-credits" class="btn-drawer-action" title="View credits and full license text (C)">
          ${ICONS.info}
          <span>Credits &amp; licenses</span>
        </button>
      </div>
    `;

    this.container.innerHTML = `
      <div class="drawer-header">
        <div class="drawer-header-top">
          <div class="drawer-title-group">
            <h2 class="drawer-title">Settings</h2>
            <span class="drawer-subtitle">Particle &amp; HUD parameters</span>
          </div>
          <button type="button" class="drawer-close-btn" aria-label="Close settings (Esc)" title="Close settings (Esc)">
            ${ICONS.close}
          </button>
        </div>

        <!-- Search / Filter Box -->
        <div class="drawer-search-wrap">
          <span class="drawer-search-icon" aria-hidden="true">${SEARCH_ICON_SVG}</span>
          <input
            type="search"
            id="drawer-settings-search"
            class="drawer-search-input"
            placeholder="Search settings..."
            aria-label="Search settings"
            autocomplete="off"
            value="${this.searchQuery.replace(/"/g, '&quot;')}"
          />
          <button
            type="button"
            id="drawer-search-clear"
            class="drawer-search-clear ${this.searchQuery ? '' : 'hidden'}"
            aria-label="Clear search"
            title="Clear search"
          >
            ${ICONS.close}
          </button>
        </div>
      </div>

      <div class="drawer-body">
        <div id="drawer-search-empty" class="drawer-search-empty hidden" role="status" aria-live="polite">
          No settings match "<span id="drawer-search-query"></span>".
        </div>

        <!-- Section: Quick Controls (Visible by default) -->
        <section
          class="settings-section drawer-section drawer-section-quick"
          data-section-id="quick"
          data-section-keywords="quick motion mode particle count point size quality render"
        >
          <div class="drawer-section-header-static">
            <h3 class="section-title">Quick controls</h3>
            <button
              type="button"
              class="section-reset-btn"
              data-reset-section="quick"
              title="Reset Quick controls to defaults"
            >
              ${ICONS.refresh}
              <span>Reset to defaults</span>
            </button>
          </div>

          <!-- Motion Mode -->
          <div class="setting-item" data-keywords="motion mode drift splash gather depth travel swarm melt">
            <span class="setting-subhead" id="label-motion-mode">Motion mode</span>
            <div class="drawer-mode-grid" role="radiogroup" aria-labelledby="label-motion-mode">
              ${MOTION_MODES.map((m) => {
                const active = s.mode === m.value;
                return `
                  <button
                    type="button"
                    class="drawer-mode-btn ${active ? 'active' : ''}"
                    data-mode="${m.value}"
                    role="radio"
                    aria-checked="${active}"
                  >
                    ${m.label}
                  </button>
                `;
              }).join('')}
            </div>
          </div>

          <!-- Particle Count Slider (100k to 600k) -->
          <div class="setting-item" data-keywords="particle count density">
            <span class="quality-recommendation-note" id="quality-recommendation-note">
              ${formatRecommendationSummary(this.deviceCaps)}
            </span>
            <div class="setting-label-row">
              <label for="slider-particle-count">Particle count</label>
              <span class="setting-value" id="val-particle-count">${this.formatCount(s.particleCount)}</span>
            </div>
            <input
              type="range"
              id="slider-particle-count"
              min="100000"
              max="600000"
              step="25000"
              value="${s.particleCount}"
              class="range-slider"
            />
            <span class="setting-warn-note" id="warn-particle-count" ${isParticleCountAboveRecommended(s.particleCount, this.deviceCaps) ? '' : 'hidden'}>
              May be slow on this device
            </span>
          </div>

          <!-- Point Size Slider (0.6 to 2.4) -->
          <div class="setting-item" data-keywords="point size particle radius">
            <div class="setting-label-row">
              <label for="slider-point-size">Point size</label>
              <span class="setting-value" id="val-point-size">${s.pointSize.toFixed(1)}px</span>
            </div>
            <input
              type="range"
              id="slider-point-size"
              min="0.6"
              max="2.4"
              step="0.1"
              value="${s.pointSize}"
              class="range-slider"
            />
          </div>

          <!-- Render Quality Segmented Control -->
          <div class="setting-item" data-keywords="render quality standard high ultra dpr supersampling">
            <span class="setting-subhead" id="label-render-quality">Render quality</span>
            <div class="quality-segmented-control" role="radiogroup" aria-labelledby="label-render-quality" aria-describedby="quality-cost-note">
              <button
                type="button"
                class="quality-seg-btn ${s.quality === 'STANDARD' ? 'active' : ''}"
                data-quality="STANDARD"
                role="radio"
                aria-checked="${s.quality === 'STANDARD'}"
              >
                Standard
              </button>
              <button
                type="button"
                class="quality-seg-btn ${s.quality === 'HIGH' ? 'active' : ''}"
                data-quality="HIGH"
                role="radio"
                aria-checked="${s.quality === 'HIGH'}"
              >
                High
              </button>
              <button
                type="button"
                class="quality-seg-btn ${s.quality === 'ULTRA' ? 'active' : ''}"
                data-quality="ULTRA"
                role="radio"
                aria-checked="${s.quality === 'ULTRA'}"
              >
                Ultra
              </button>
            </div>
            <span class="quality-note" id="quality-cost-note">
              ${QUALITY_NOTES[s.quality] || QUALITY_NOTES.HIGH}
            </span>
            <span class="setting-warn-note" id="warn-render-quality" ${isQualityAboveRecommended(s.quality, this.deviceCaps) ? '' : 'hidden'}>
              May be slow on this device
            </span>
          </div>
        </section>

        ${this.renderCollapsibleSection(
          'motion',
          'Motion & dynamics',
          'motion dynamics speed strength splash impulse softness drift feather depth extrusion',
          motionBody
        )}

        ${this.renderCollapsibleSection(
          'look',
          'Look & grade',
          'look colour color grade intensity palette tone stops shadow mid highlight mix',
          lookBody,
          true
        )}

        ${this.renderCollapsibleSection(
          'depth',
          'Image & depth',
          'image depth contrast gamma near clip far clip edge smoothing invert inspect map',
          depthBody,
          true
        )}

        ${this.renderCollapsibleSection(
          'focus-glow',
          'Focus & glow',
          'focus glow depth of field dof bloom amount range click threshold',
          renderFocusGlowSection(s.dof, s.bloom, this.clickToFocus),
          true
        )}

        ${this.renderCollapsibleSection(
          'performance',
          'Quality & performance',
          'quality performance adaptive fps 60 centre center subject viewport camera reset view',
          performanceBody
        )}

        ${this.renderCollapsibleSection(
          'advanced',
          'Advanced',
          'advanced overlays marks trackers links scan trails draw crop line weight tilt model cache debug about licenses tour credits',
          advancedBody
        )}
      </div>

      <div class="drawer-footer">
        <button type="button" class="btn btn-secondary btn-reset-defaults" id="btn-reset-defaults">
          ${ICONS.refresh}
          <span>Reset all to defaults</span>
        </button>
      </div>
    `;

    this.bindInputs();
    this.applySearchFilter();
  }

  private bindInputs(): void {
    const closeBtn = this.container.querySelector('.drawer-close-btn');
    closeBtn?.addEventListener('click', () => this.close());

    // Search / Filter
    const searchInput = this.container.querySelector<HTMLInputElement>('#drawer-settings-search');
    const searchClear = this.container.querySelector<HTMLButtonElement>('#drawer-search-clear');
    searchInput?.addEventListener('input', () => {
      this.searchQuery = searchInput.value;
      this.applySearchFilter();
    });
    searchClear?.addEventListener('click', () => {
      this.searchQuery = '';
      if (searchInput) {
        searchInput.value = '';
        searchInput.focus();
      }
      this.applySearchFilter();
    });

    // Collapsible Section Toggles
    this.container.querySelectorAll<HTMLButtonElement>('.drawer-section-toggle').forEach((btn) => {
      btn.addEventListener('click', () => {
        const section = btn.closest<HTMLElement>('.drawer-collapsible');
        const id = section?.dataset.sectionId as Exclude<SectionId, 'quick'> | undefined;
        if (!id) return;
        const nextExpanded = !(btn.getAttribute('aria-expanded') === 'true');
        if (!this.searchQuery.trim()) {
          this.expandedSections[id] = nextExpanded;
        }
        this.setSectionExpanded(id, nextExpanded);
        if (nextExpanded && section) {
          requestAnimationFrame(() => {
            section.scrollIntoView({
              block: 'start',
              behavior: prefersReducedMotion() ? 'auto' : 'smooth',
            });
          });
        }
      });
    });

    // Per-Section Reset Buttons
    this.container.querySelectorAll<HTMLButtonElement>('.section-reset-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const sectionId = btn.dataset.resetSection as SectionId | undefined;
        if (sectionId) {
          this.resetSection(sectionId);
        }
      });
    });

    // Motion Mode Pills
    const modeBtns = this.container.querySelectorAll<HTMLButtonElement>('.drawer-mode-btn');
    modeBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.mode as ModeName | undefined;
        if (!mode) return;
        modeBtns.forEach((b) => {
          b.classList.toggle('active', b === btn);
          b.setAttribute('aria-checked', b === btn ? 'true' : 'false');
        });
        this.settings.mode = mode;
        this.options.onSettingsChange({ mode });
      });
    });

    // Palette Segmented Buttons
    const paletteBtns = this.container.querySelectorAll<HTMLButtonElement>('.palette-seg-btn');
    paletteBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const cm = btn.dataset.color as ColorMode | undefined;
        if (!cm) return;
        paletteBtns.forEach((b) => {
          b.classList.toggle('active', b === btn);
          b.setAttribute('aria-checked', b === btn ? 'true' : 'false');
        });
        this.settings.colorMode = cm;
        const dockSwatch = document.querySelector<HTMLButtonElement>(`.palette-swatch-btn[data-color="${cm}"]`);
        if (dockSwatch) {
          dockSwatch.click();
        } else {
          this.options.onSettingsChange({ colorMode: cm });
        }
      });
    });

    // Quality Preset Segmented Buttons
    const qualityBtns = this.container.querySelectorAll<HTMLButtonElement>('.quality-seg-btn[data-quality]');
    const qualityNote = this.container.querySelector('#quality-cost-note');
    qualityBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = btn.dataset.quality as QualityLevel | undefined;
        if (!q) return;
        qualityBtns.forEach((b) => {
          b.classList.toggle('active', b === btn);
          b.setAttribute('aria-checked', b === btn ? 'true' : 'false');
        });
        if (qualityNote) {
          qualityNote.textContent = QUALITY_NOTES[q];
        }
        this.settings.quality = q;
        this.syncRecommendationWarnings();
        this.options.onSettingsChange({ quality: q });
      });
    });

    // Intensity Slider
    const intSlider = this.container.querySelector<HTMLInputElement>('#slider-intensity');
    const intVal = this.container.querySelector('#val-intensity');
    intSlider?.addEventListener('input', () => {
      const val = parseFloat(intSlider.value);
      if (intVal) intVal.textContent = val.toFixed(2) + 'x';
      this.settings.intensity = val;
      this.options.onSettingsChange({ intensity: val });
    });

    // Particle Count Slider
    const pCountSlider = this.container.querySelector<HTMLInputElement>('#slider-particle-count');
    const pCountVal = this.container.querySelector('#val-particle-count');
    pCountSlider?.addEventListener('input', () => {
      const count = parseInt(pCountSlider.value, 10);
      if (pCountVal) pCountVal.textContent = this.formatCount(count);
      this.settings.particleCount = count;
      this.syncRecommendationWarnings();
      this.options.onSettingsChange({ particleCount: count });
    });

    // Point Size Slider
    const pSizeSlider = this.container.querySelector<HTMLInputElement>('#slider-point-size');
    const pSizeVal = this.container.querySelector('#val-point-size');
    pSizeSlider?.addEventListener('input', () => {
      const size = parseFloat(pSizeSlider.value);
      if (pSizeVal) pSizeVal.textContent = size.toFixed(1) + 'px';
      this.settings.pointSize = size;
      this.options.onSettingsChange({ pointSize: size });
    });

    // Depth Scale Slider
    const dScaleSlider = this.container.querySelector<HTMLInputElement>('#slider-depth-scale');
    const dScaleVal = this.container.querySelector('#val-depth-scale');
    dScaleSlider?.addEventListener('input', () => {
      const scale = parseFloat(dScaleSlider.value);
      if (dScaleVal) dScaleVal.textContent = scale.toFixed(2) + 'x';
      this.settings.depthScale = scale;
      this.options.onSettingsChange({ depthScale: scale });
    });

    bindDepthSection(
      this.container,
      () => this.settings.depth,
      (partial) => {
        this.settings.depth = { ...this.settings.depth, ...partial };
        this.options.onSettingsChange({ depth: this.settings.depth });
      }
    );

    bindGradeSection(this.container, (partial) => {
      const base = this.settings.grade ?? { mix: 0, a: '#050506', b: '#808080', c: '#ffffff' };
      this.settings.grade = { ...base, ...partial };
      this.options.onSettingsChange({ grade: this.settings.grade });
    });

    bindFocusGlowSection(
      this.container,
      (partial) => {
        this.settings.dof = { ...this.settings.dof, ...partial };
        this.options.onSettingsChange({ dof: this.settings.dof });
      },
      (partial) => {
        this.settings.bloom = { ...this.settings.bloom, ...partial };
        this.options.onSettingsChange({ bloom: this.settings.bloom });
      },
      (active) => {
        this.clickToFocus = active;
        this.options.onClickToFocusChange?.(active);
      }
    );

    // Softness (Drift Feather) Slider
    const featherSlider = this.container.querySelector<HTMLInputElement>('#slider-drift-feather');
    const featherVal = this.container.querySelector('#val-drift-feather');
    featherSlider?.addEventListener('input', () => {
      const feather = parseFloat(featherSlider.value);
      this.driftFeather = feather;
      if (featherVal) featherVal.textContent = `${Math.round(feather * 100)}%`;
      const dockSlider = document.querySelector<HTMLInputElement>('#drift-softness-slider');
      if (dockSlider) {
        dockSlider.value = String(feather);
        dockSlider.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });

    // Adaptive FPS Checkbox
    const fpsCheck = this.container.querySelector<HTMLInputElement>('#toggle-adaptive-fps');
    fpsCheck?.addEventListener('change', () => {
      const adaptive = fpsCheck.checked;
      this.settings.adaptiveFPS = adaptive;
      this.options.onSettingsChange({ adaptiveFPS: adaptive });
    });

    // Performance Indicator Checkbox
    const perfCheck = this.container.querySelector<HTMLInputElement>('#toggle-perf-indicator');
    perfCheck?.addEventListener('change', () => {
      this.options.onTogglePerfIndicator?.(perfCheck.checked);
    });

    // Centre on subject Checkbox
    const centerOnContentCheck = this.container.querySelector<HTMLInputElement>('#toggle-center-on-content');
    centerOnContentCheck?.addEventListener('change', () => {
      const center = centerOnContentCheck.checked;
      this.settings.centerOnContent = center;
      this.options.onSettingsChange({ centerOnContent: center });
    });

    // Reset View Button
    const resetViewBtn = this.container.querySelector('#btn-reset-view');
    resetViewBtn?.addEventListener('click', () => {
      if (this.options.onZoomReset) {
        this.options.onZoomReset();
      } else {
        document.querySelector<HTMLButtonElement>('.btn-zoom-reset')?.click();
      }
    });

    // Debug Readout Toggle
    const debugCheck = this.container.querySelector<HTMLInputElement>('#toggle-debug-readout');
    debugCheck?.addEventListener('change', () => {
      const debug = debugCheck.checked;
      this.settings.debug = debug;
      this.options.onSettingsChange({ debug });
    });

    // Inspect Depth Map
    const depthBtn = this.container.querySelector('#btn-show-depth-map');
    depthBtn?.addEventListener('click', () => {
      if (this.options.onToggleDepthView) {
        this.options.onToggleDepthView();
      }
    });

    // Noise Speed Slider
    const nSpeedSlider = this.container.querySelector<HTMLInputElement>('#slider-noise-speed');
    const nSpeedVal = this.container.querySelector('#val-noise-speed');
    nSpeedSlider?.addEventListener('input', () => {
      const speed = parseFloat(nSpeedSlider.value);
      if (nSpeedVal) nSpeedVal.textContent = speed.toFixed(2);
      this.settings.noiseSpeed = speed;
      this.options.onSettingsChange({ noiseSpeed: speed });
    });

    // Noise Strength Slider
    const nStrSlider = this.container.querySelector<HTMLInputElement>('#slider-noise-strength');
    const nStrVal = this.container.querySelector('#val-noise-strength');
    nStrSlider?.addEventListener('input', () => {
      const str = parseFloat(nStrSlider.value);
      if (nStrVal) nStrVal.textContent = str.toFixed(2);
      this.settings.noiseStrength = str;
      this.options.onSettingsChange({ noiseStrength: str });
    });

    // Splash Strength Slider
    const splSlider = this.container.querySelector<HTMLInputElement>('#slider-splash-strength');
    const splVal = this.container.querySelector('#val-splash-strength');
    splSlider?.addEventListener('input', () => {
      const spl = parseFloat(splSlider.value);
      if (splVal) splVal.textContent = spl.toFixed(2);
      this.settings.splashStrength = spl;
      this.options.onSettingsChange({ splashStrength: spl });
    });

    // Overlay Toggles Grid
    const overlayBtns = this.container.querySelectorAll<HTMLButtonElement>('.drawer-overlay-btn');
    overlayBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const overlayName = btn.dataset.overlay as OverlayName | undefined;
        const toggleType = btn.dataset.toggle;

        if (toggleType === 'cropMarks') {
          const current = this.settings.overlays.cropMarks !== false;
          const updated = !current;
          btn.classList.toggle('active', updated);
          btn.setAttribute('aria-pressed', updated ? 'true' : 'false');
          this.settings.overlays.cropMarks = updated;
          this.options.onSettingsChange({ overlays: { ...this.settings.overlays, cropMarks: updated } });
          return;
        }

        if (overlayName) {
          const current = !!this.settings.overlays.active[overlayName];
          const updated = !current;
          btn.classList.toggle('active', updated);
          btn.setAttribute('aria-pressed', updated ? 'true' : 'false');
          this.settings.overlays.active[overlayName] = updated;
          this.options.onSettingsChange({
            overlays: {
              ...this.settings.overlays,
              active: { ...this.settings.overlays.active, [overlayName]: updated },
            },
          });
        }
      });
    });

    // Line Weight Slider
    const lwSlider = this.container.querySelector<HTMLInputElement>('#slider-line-weight');
    const lwVal = this.container.querySelector('#val-line-weight');
    lwSlider?.addEventListener('input', () => {
      const lw = parseFloat(lwSlider.value);
      if (lwVal) lwVal.textContent = lw.toFixed(1) + 'px';
      this.settings.overlays.lineWeight = lw;
      this.options.onSettingsChange({ overlays: { ...this.settings.overlays, lineWeight: lw } });
    });

    // Tracker Density Slider
    const tdSlider = this.container.querySelector<HTMLInputElement>('#slider-tracker-density');
    const tdVal = this.container.querySelector('#val-tracker-density');
    tdSlider?.addEventListener('input', () => {
      const td = parseFloat(tdSlider.value);
      if (tdVal) tdVal.textContent = this.formatTrackerDensity(td);
      this.settings.overlays.trackerDensity = td;
      this.options.onSettingsChange({ overlays: { ...this.settings.overlays, trackerDensity: td } });
    });

    // Link Distance Threshold Slider
    const ldSlider = this.container.querySelector<HTMLInputElement>('#slider-link-distance');
    const ldVal = this.container.querySelector('#val-link-distance');
    ldSlider?.addEventListener('input', () => {
      const ld = parseFloat(ldSlider.value);
      if (ldVal) ldVal.textContent = ld.toFixed(3);
      this.settings.overlays.linkDistanceThreshold = ld;
      this.options.onSettingsChange({ overlays: { ...this.settings.overlays, linkDistanceThreshold: ld } });
    });

    // Scan Speed Slider
    const scSlider = this.container.querySelector<HTMLInputElement>('#slider-scan-speed');
    const scVal = this.container.querySelector('#val-scan-speed');
    scSlider?.addEventListener('input', () => {
      const sc = parseFloat(scSlider.value);
      if (scVal) scVal.textContent = sc.toFixed(2) + 'x';
      this.settings.overlays.scanSpeed = sc;
      this.options.onSettingsChange({ overlays: { ...this.settings.overlays, scanSpeed: sc } });
    });

    // Trail Fade Slider
    const tfSlider = this.container.querySelector<HTMLInputElement>('#slider-trail-fade');
    const tfVal = this.container.querySelector('#val-trail-fade');
    tfSlider?.addEventListener('input', () => {
      const tf = parseFloat(tfSlider.value);
      if (tfVal) tfVal.textContent = tf.toFixed(2);
      this.settings.overlays.trailFade = tf;
      this.options.onSettingsChange({ overlays: { ...this.settings.overlays, trailFade: tf } });
    });

    // Replay Tour Button
    const replayTourBtn = this.container.querySelector('#btn-replay-tour');
    replayTourBtn?.addEventListener('click', () => {
      this.close();
      this.options.onReplayTour?.();
    });

    // Credits Button
    const creditsBtn = this.container.querySelector('#btn-open-credits');
    creditsBtn?.addEventListener('click', () => {
      this.close();
      if (this.options.onOpenCredits) {
        this.options.onOpenCredits();
      } else {
        document.querySelector<HTMLButtonElement>('.btn-credits')?.click();
      }
    });

    // Reset All Defaults
    const resetBtn = this.container.querySelector('#btn-reset-defaults');
    resetBtn?.addEventListener('click', () => {
      this.driftFeather = 0.35;
      this.clickToFocus = false;
      saveTiltPreference(false);
      const dockSlider = document.querySelector<HTMLInputElement>('#drift-softness-slider');
      if (dockSlider) {
        dockSlider.value = '0.35';
        dockSlider.dispatchEvent(new Event('input', { bubbles: true }));
      }
      this.setSlider('#slider-drift-feather', '#val-drift-feather', 0.35, '35%');
      this.options.onClickToFocusChange?.(false);
      this.options.onResetDefaults();
    });

    this.modelSection.bind(this.container);
    bindTiltSection(
      this.container,
      (tiltToLook) => {
        this.settings.tiltToLook = tiltToLook;
        this.options.onSettingsChange({ tiltToLook });
      },
      this.options.onShowToast
    );
  }
}
