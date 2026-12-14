/**
 * Performance Indicator & Low-FPS Prompt for Drift
 * Displays a toggleable compact FPS / quality pill (e.g. "58 FPS · High")
 * with a one-click "Reduce quality" action, and automatically prompts
 * when measured FPS stays below 40 FPS for ~3 seconds while active.
 */

import { QUALITY_LABELS, type DeviceCapabilities } from '@/engine';
import type { QualityLevel } from '@/types';

const STORAGE_KEY_VISIBLE = 'drift:perf-indicator-visible:v1';
const LOW_FPS_THRESHOLD = 40;
const LOW_FPS_DURATION_SEC = 3.0;
const DISMISS_COOLDOWN_MS = 60_000;
const UPDATE_INTERVAL_MS = 250;

export interface PerformanceIndicatorOptions {
  initialQuality: QualityLevel;
  onReduceQuality: () => void;
  canReduceQuality: () => boolean;
  onVisibilityChange?: (visible: boolean) => void;
}

function loadInitialVisibility(): boolean {
  try {
    if (typeof localStorage === 'undefined') return true;
    const raw = localStorage.getItem(STORAGE_KEY_VISIBLE);
    if (raw === 'false') return false;
    return true;
  } catch {
    return true;
  }
}

function saveVisibility(visible: boolean): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY_VISIBLE, visible ? 'true' : 'false');
    }
  } catch {
    // ignore storage errors
  }
}

export class PerformanceIndicator {
  private root: HTMLElement;
  private pillEl!: HTMLElement;
  private dotEl!: HTMLElement;
  private textEl!: HTMLElement;
  private reduceBtn!: HTMLButtonElement;
  private hideBtn!: HTMLButtonElement;
  private showBtn!: HTMLButtonElement;

  private promptEl!: HTMLElement;
  private promptTextEl!: HTMLElement;
  private promptReduceBtn!: HTMLButtonElement;
  private promptDismissBtn!: HTMLButtonElement;

  private options: PerformanceIndicatorOptions;
  private visible: boolean;
  private currentFps: number = 60;
  private currentQuality: QualityLevel;
  private lastSampleTime: number = 0;
  private lastDomUpdateTime: number = 0;
  private lowFpsAccumSec: number = 0;
  private promptVisible: boolean = false;
  private dismissedUntil: number = 0;

  constructor(parent: HTMLElement, options: PerformanceIndicatorOptions) {
    this.options = options;
    this.currentQuality = options.initialQuality;
    this.visible = loadInitialVisibility();

    this.root = document.createElement('div');
    this.root.className = 'perf-indicator-root';

    this.render();
    parent.appendChild(this.root);
    this.syncVisibility();
    this.syncCanReduce();
  }

  private render(): void {
    this.root.innerHTML = `
      <div class="perf-lowfps-prompt glassmorphic-panel" role="alert" aria-live="polite" hidden>
        <div class="perf-prompt-msg">Low frame rate detected.</div>
        <div class="perf-prompt-actions">
          <button type="button" class="perf-prompt-btn perf-prompt-btn-primary" data-action="prompt-reduce">
            Reduce quality
          </button>
          <button type="button" class="perf-prompt-btn" data-action="prompt-dismiss">
            Dismiss
          </button>
        </div>
      </div>

      <div class="perf-pill glassmorphic-panel" role="status" aria-label="Performance indicator">
        <span class="perf-dot dot-good" aria-hidden="true"></span>
        <span class="perf-text">60 FPS · ${QUALITY_LABELS[this.currentQuality]}</span>
        <button
          type="button"
          class="perf-reduce-btn"
          title="Step down particle count and render quality"
        >
          Reduce quality
        </button>
        <button
          type="button"
          class="perf-toggle-btn"
          aria-label="Hide FPS indicator"
          title="Hide FPS indicator"
        >
          ×
        </button>
      </div>

      <button
        type="button"
        class="perf-restore-btn glassmorphic-panel"
        aria-label="Show FPS and quality indicator"
        title="Show FPS & quality indicator"
      >
        FPS
      </button>
    `;

    this.promptEl = this.root.querySelector('.perf-lowfps-prompt') as HTMLElement;
    this.promptTextEl = this.root.querySelector('.perf-prompt-msg') as HTMLElement;
    this.promptReduceBtn = this.root.querySelector('[data-action="prompt-reduce"]') as HTMLButtonElement;
    this.promptDismissBtn = this.root.querySelector('[data-action="prompt-dismiss"]') as HTMLButtonElement;

    this.pillEl = this.root.querySelector('.perf-pill') as HTMLElement;
    this.dotEl = this.root.querySelector('.perf-dot') as HTMLElement;
    this.textEl = this.root.querySelector('.perf-text') as HTMLElement;
    this.reduceBtn = this.root.querySelector('.perf-reduce-btn') as HTMLButtonElement;
    this.hideBtn = this.root.querySelector('.perf-toggle-btn') as HTMLButtonElement;
    this.showBtn = this.root.querySelector('.perf-restore-btn') as HTMLButtonElement;

    this.reduceBtn.addEventListener('click', () => this.triggerReduceQuality());
    this.promptReduceBtn.addEventListener('click', () => this.triggerReduceQuality());
    this.promptDismissBtn.addEventListener('click', () => this.dismissPrompt());

    this.hideBtn.addEventListener('click', () => this.setVisible(false));
    this.showBtn.addEventListener('click', () => this.setVisible(true));
  }

  private triggerReduceQuality(): void {
    this.hidePrompt();
    this.lowFpsAccumSec = 0;
    this.options.onReduceQuality();
    this.syncCanReduce();
  }

  private dismissPrompt(): void {
    this.hidePrompt();
    this.lowFpsAccumSec = 0;
    this.dismissedUntil = performance.now() + DISMISS_COOLDOWN_MS;
  }

  private showPrompt(): void {
    if (this.promptVisible) return;
    this.promptVisible = true;
    this.promptEl.hidden = false;
    this.promptEl.classList.add('visible');
    this.promptTextEl.textContent = `Low frame rate (${Math.round(this.currentFps)} FPS). Reduce quality for smoother motion?`;
  }

  private hidePrompt(): void {
    if (!this.promptVisible) return;
    this.promptVisible = false;
    this.promptEl.classList.remove('visible');
    this.promptEl.hidden = true;
  }

  private syncVisibility(): void {
    this.pillEl.hidden = !this.visible;
    this.showBtn.hidden = this.visible;
  }

  public syncCanReduce(): void {
    const canReduce = this.options.canReduceQuality();
    this.reduceBtn.disabled = !canReduce;
    this.reduceBtn.title = canReduce
      ? 'Step down particle count and render quality'
      : 'Already at minimum quality';
    if (!canReduce) {
      this.hidePrompt();
    }
  }

  public isVisible(): boolean {
    return this.visible;
  }

  public setVisible(visible: boolean): void {
    if (this.visible === visible) return;
    this.visible = visible;
    saveVisibility(visible);
    this.syncVisibility();
    this.options.onVisibilityChange?.(visible);
  }

  public toggle(): void {
    this.setVisible(!this.visible);
  }

  public setQuality(quality: QualityLevel): void {
    if (this.currentQuality !== quality) {
      this.currentQuality = quality;
      this.applyDomUpdate();
    }
    this.syncCanReduce();
  }

  public update(fps: number, quality: QualityLevel, isActiveAndUnpaused: boolean): void {
    const now = performance.now();
    const dt = this.lastSampleTime > 0 ? Math.min(0.25, Math.max(0, (now - this.lastSampleTime) / 1000)) : 0;
    this.lastSampleTime = now;

    this.currentFps = fps;
    this.currentQuality = quality;

    // Track sustained low FPS only while active & unpaused
    if (isActiveAndUnpaused && this.options.canReduceQuality()) {
      if (fps < LOW_FPS_THRESHOLD) {
        this.lowFpsAccumSec += dt;
        if (this.lowFpsAccumSec >= LOW_FPS_DURATION_SEC && now >= this.dismissedUntil) {
          this.showPrompt();
        }
      } else {
        this.lowFpsAccumSec = Math.max(0, this.lowFpsAccumSec - dt * 0.5);
      }
    } else {
      this.lowFpsAccumSec = 0;
    }

    if (now - this.lastDomUpdateTime < UPDATE_INTERVAL_MS) {
      return;
    }
    this.lastDomUpdateTime = now;
    this.applyDomUpdate();
  }

  private applyDomUpdate(): void {
    const fpsRound = Math.round(this.currentFps);
    const qLabel = QUALITY_LABELS[this.currentQuality] ?? 'High';
    this.textEl.textContent = `${fpsRound} FPS · ${qLabel}`;

    this.dotEl.className = 'perf-dot';
    if (fpsRound >= 55) {
      this.dotEl.classList.add('dot-good');
    } else if (fpsRound >= LOW_FPS_THRESHOLD) {
      this.dotEl.classList.add('dot-warn');
    } else {
      this.dotEl.classList.add('dot-poor');
    }

    if (this.promptVisible) {
      this.promptTextEl.textContent = `Low frame rate (${fpsRound} FPS). Reduce quality for smoother motion?`;
    }
  }

  public dispose(): void {
    this.root.remove();
  }
}

/**
 * Renders a graceful fallback notice when WebGL/WebGL2 is unavailable
 * instead of crashing with an unhandled WebGLRenderer exception.
 */
export function renderUnsupportedGraphicsFallback(
  caps: DeviceCapabilities,
  errorDetail?: string
): void {
  const host = document.getElementById('app-main') || document.getElementById('ui-layer') || document.body;
  const el = document.createElement('div');
  el.className = 'unsupported-graphics-overlay';
  el.setAttribute('role', 'alert');

  const detailText =
    errorDetail ||
    caps.reason ||
    'WebGL / WebGL2 graphics acceleration is unavailable in this browser.';

  el.innerHTML = `
    <div class="unsupported-graphics-card glassmorphic-panel">
      <h1 class="unsupported-graphics-title">WebGL Graphics Required</h1>
      <p class="unsupported-graphics-desc">
        Drift renders interactive 3D particle fields on your GPU using WebGL, which could not be initialized on this device or browser session.
      </p>
      <p class="unsupported-graphics-detail"></p>
      <ul class="unsupported-graphics-tips">
        <li>Enable <strong>Hardware Acceleration</strong> in your browser settings and restart the browser.</li>
        <li>Update your graphics drivers or try a current version of Chrome, Edge, Firefox, or Safari.</li>
        <li>If you are in a restricted/headless environment, ensure GPU/WebGL support is enabled.</li>
      </ul>
    </div>
  `;

  const detailEl = el.querySelector('.unsupported-graphics-detail');
  if (detailEl) {
    detailEl.textContent = detailText;
  }

  host.appendChild(el);
}
