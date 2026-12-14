/**
 * Guided First-Run Onboarding Tour for Drift
 * Compact, non-blocking 3-step coach-mark stepper:
 *   1. Choose an image
 *   2. Wait for depth estimation
 *   3. Try a motion mode
 */

import { ICONS } from './icons';

export type OnboardingStep = 1 | 2 | 3;

export interface OnboardingTourOptions {
  onDismiss?: () => void;
  onComplete?: () => void;
}

interface StepCopy {
  title: string;
  description: string;
  selectors: string[];
}

const STORAGE_KEY = 'drift:onboarding-dismissed';
const AUTO_DISMISS_DELAY_MS = 1200;

const STEP_COPY: Record<OnboardingStep, StepCopy> = {
  1: {
    title: 'Choose an image',
    description: 'Drop a photo, pick a file, or load the demo image to begin.',
    selectors: [
      '.title-screen:not(.hidden) #btn-add-pictures',
      '.title-screen:not(.hidden) #drop-zone',
      '.btn-add-images',
    ],
  },
  2: {
    title: 'Estimating depth',
    description: 'Hold on while depth geometry is computed locally on your device.',
    selectors: [
      '.loading-overlay:not(.hidden) .loading-card',
      '.top-bar-loading-pill',
      '.top-bar-left',
    ],
  },
  3: {
    title: 'Try a motion mode',
    description: 'Switch modes below (or press 1–7) to animate the particles.',
    selectors: ['.modes-segmented-control', '.bottom-dock'],
  },
};

function readDismissedStorage(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

function writeDismissedStorage(dismissed: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    if (dismissed) {
      window.localStorage.setItem(STORAGE_KEY, 'true');
    } else {
      window.localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors (private browsing / quota / disabled)
  }
}

export class OnboardingTour {
  private layer: HTMLElement;
  private highlightEl: HTMLElement;
  private cardEl: HTMLElement;
  private options: OnboardingTourOptions;

  private active: boolean = false;
  private step: OnboardingStep = 1;
  private completed: boolean = false;
  private autoDismissTimer: number | null = null;
  private positionRaf: number | null = null;

  constructor(parent: HTMLElement, options: OnboardingTourOptions = {}) {
    this.options = options;

    this.layer = document.createElement('div');
    this.layer.className = 'onboarding-layer hidden';
    this.layer.setAttribute('aria-hidden', 'true');

    this.highlightEl = document.createElement('div');
    this.highlightEl.className = 'onboarding-highlight hidden';
    this.highlightEl.setAttribute('aria-hidden', 'true');

    this.cardEl = document.createElement('div');
    this.cardEl.className = 'onboarding-card glassmorphic-panel';
    this.cardEl.setAttribute('role', 'region');
    this.cardEl.setAttribute('aria-label', 'Guided tour');

    this.layer.appendChild(this.highlightEl);
    this.layer.appendChild(this.cardEl);
    parent.appendChild(this.layer);

    window.addEventListener('resize', this.onWindowResize);
    this.cardEl.addEventListener('keydown', this.onCardKeyDown);

    if (!readDismissedStorage()) {
      this.start(1);
    }
  }

  public isActive(): boolean {
    return this.active;
  }

  public getStep(): OnboardingStep {
    return this.step;
  }

  public start(step: OnboardingStep = 1): void {
    this.clearAutoDismissTimer();
    this.active = true;
    this.completed = false;
    this.step = step;

    this.layer.classList.remove('hidden');
    this.layer.setAttribute('aria-hidden', 'false');
    this.render();
    this.schedulePositionUpdate();
  }

  public replay(): void {
    this.start(1);
  }

  public skip(): void {
    if (!this.active) return;
    this.hide();
    this.options.onDismiss?.();
  }

  public dismissPermanently(): void {
    writeDismissedStorage(true);
    if (!this.active) return;
    this.hide();
    this.options.onDismiss?.();
  }

  public complete(): void {
    writeDismissedStorage(true);
    if (!this.active) return;
    this.hide();
    this.options.onComplete?.();
  }

  public notifyImageSelectedOrAdded(alreadyHasDepth: boolean = false): void {
    if (!this.active || this.completed) return;
    if (this.step === 1) {
      this.step = alreadyHasDepth ? 3 : 2;
      this.render();
      this.schedulePositionUpdate();
    }
  }

  public notifyDepthCompleted(): void {
    if (!this.active || this.completed) return;
    if (this.step === 2) {
      this.step = 3;
      this.render();
      this.schedulePositionUpdate();
    }
  }

  public notifyModeChanged(): void {
    if (!this.active || this.completed) return;
    if (this.step === 3) {
      this.completed = true;
      writeDismissedStorage(true);
      this.render();
      this.schedulePositionUpdate();
      this.clearAutoDismissTimer();
      this.autoDismissTimer = window.setTimeout(() => {
        this.autoDismissTimer = null;
        if (this.active) {
          this.hide();
          this.options.onComplete?.();
        }
      }, AUTO_DISMISS_DELAY_MS);
    }
  }

  public refreshPosition(): void {
    if (!this.active) return;
    this.schedulePositionUpdate();
  }

  private hide(): void {
    this.clearAutoDismissTimer();
    if (this.positionRaf !== null) {
      cancelAnimationFrame(this.positionRaf);
      this.positionRaf = null;
    }
    this.active = false;
    this.completed = false;
    this.layer.classList.add('hidden');
    this.layer.setAttribute('aria-hidden', 'true');
    this.highlightEl.classList.add('hidden');
  }

  private clearAutoDismissTimer(): void {
    if (this.autoDismissTimer !== null) {
      window.clearTimeout(this.autoDismissTimer);
      this.autoDismissTimer = null;
    }
  }

  private onWindowResize = (): void => {
    if (this.active) {
      this.schedulePositionUpdate();
    }
  };

  private onCardKeyDown = (e: KeyboardEvent): void => {
    if (e.key === 'Escape' && this.active) {
      e.preventDefault();
      e.stopPropagation();
      this.skip();
    }
  };

  private schedulePositionUpdate(): void {
    if (this.positionRaf !== null) {
      cancelAnimationFrame(this.positionRaf);
    }
    this.positionRaf = requestAnimationFrame(() => {
      this.positionRaf = null;
      this.updatePosition();
    });
  }

  private isElementVisible(el: HTMLElement | null): el is HTMLElement {
    if (!el || !el.isConnected) return false;
    if (el.closest('.title-screen.hidden, .loading-overlay.hidden')) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) === 0) {
      return false;
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  private findTargetElement(): HTMLElement | null {
    const copy = STEP_COPY[this.step];
    for (const selector of copy.selectors) {
      const el = document.querySelector<HTMLElement>(selector);
      if (this.isElementVisible(el)) {
        return el;
      }
    }
    return null;
  }

  private updatePosition(): void {
    if (!this.active) return;

    const target = this.completed ? null : this.findTargetElement();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 12;
    const gap = 14;

    if (target) {
      const rect = target.getBoundingClientRect();
      const pad = 6;
      this.highlightEl.style.left = `${Math.max(4, rect.left - pad)}px`;
      this.highlightEl.style.top = `${Math.max(4, rect.top - pad)}px`;
      this.highlightEl.style.width = `${rect.width + pad * 2}px`;
      this.highlightEl.style.height = `${rect.height + pad * 2}px`;
      this.highlightEl.classList.remove('hidden');

      const cardWidth = this.cardEl.offsetWidth || 296;
      const cardHeight = this.cardEl.offsetHeight || 140;

      // For Step 3, anchor above the dock (and above the drift strip if visible)
      let anchorTop = rect.top;
      if (this.step === 3) {
        const driftStrip = document.querySelector<HTMLElement>('.drift-strip.is-visible');
        if (this.isElementVisible(driftStrip)) {
          anchorTop = Math.min(anchorTop, driftStrip.getBoundingClientRect().top);
        }
      }

      let left = rect.left + rect.width / 2 - cardWidth / 2;
      let top: number;

      if (this.step === 3) {
        top = anchorTop - gap - cardHeight;
      } else if (rect.bottom + gap + cardHeight <= vh - margin) {
        top = rect.bottom + gap;
      } else if (anchorTop - gap - cardHeight >= margin) {
        top = anchorTop - gap - cardHeight;
      } else {
        top = vh - margin - cardHeight;
      }

      left = Math.max(margin, Math.min(vw - cardWidth - margin, left));
      top = Math.max(margin, Math.min(vh - cardHeight - margin, top));

      this.cardEl.style.left = `${Math.round(left)}px`;
      this.cardEl.style.top = `${Math.round(top)}px`;
    } else {
      this.highlightEl.classList.add('hidden');
      const cardWidth = this.cardEl.offsetWidth || 296;
      const cardHeight = this.cardEl.offsetHeight || 120;
      const left = Math.max(margin, (vw - cardWidth) / 2);
      const top = Math.max(margin, vh - cardHeight - 92);
      this.cardEl.style.left = `${Math.round(left)}px`;
      this.cardEl.style.top = `${Math.round(top)}px`;
    }
  }

  private render(): void {
    const copy = STEP_COPY[this.step];
    const steps: OnboardingStep[] = [1, 2, 3];

    if (this.completed) {
      this.cardEl.innerHTML = `
        <div class="onboarding-header">
          <div class="onboarding-steps" aria-label="Tour progress">
            ${steps
              .map(
                () =>
                  `<span class="onboarding-step-dot done" aria-hidden="true"></span>`
              )
              .join('')}
          </div>
          <span class="onboarding-step-label">Complete</span>
        </div>
        <div class="onboarding-body onboarding-complete-body">
          <span class="onboarding-complete-icon" aria-hidden="true">${ICONS.check}</span>
          <div>
            <div class="onboarding-title">You're all set</div>
            <p class="onboarding-desc">Explore modes, overlays, and settings anytime.</p>
          </div>
        </div>
        <div class="onboarding-actions">
          <button type="button" class="onboarding-btn onboarding-btn-primary" id="btn-onboarding-done">
            Done
          </button>
        </div>
      `;

      this.cardEl.querySelector('#btn-onboarding-done')?.addEventListener('click', () => {
        this.complete();
      });
      return;
    }

    this.cardEl.innerHTML = `
      <div class="onboarding-header">
        <div class="onboarding-steps" role="list" aria-label="Tour steps">
          ${steps
            .map((s) => {
              const stateClass = s < this.step ? 'done' : s === this.step ? 'active' : '';
              return `<span class="onboarding-step-dot ${stateClass}" role="listitem" ${
                s === this.step ? 'aria-current="step"' : ''
              } aria-label="Step ${s}${s === this.step ? ' (current)' : ''}"></span>`;
            })
            .join('')}
        </div>
        <span class="onboarding-step-label">Step ${this.step} of 3</span>
      </div>

      <div class="onboarding-body">
        <div class="onboarding-title">${copy.title}</div>
        <p class="onboarding-desc">${copy.description}</p>
      </div>

      <div class="onboarding-actions">
        <button type="button" class="onboarding-btn onboarding-btn-subtle" id="btn-onboarding-never">
          Don't show again
        </button>
        <div class="onboarding-actions-right">
          <button type="button" class="onboarding-btn" id="btn-onboarding-skip">
            Skip
          </button>
          ${
            this.step === 3
              ? `<button type="button" class="onboarding-btn onboarding-btn-primary" id="btn-onboarding-done">Done</button>`
              : ''
          }
        </div>
      </div>
    `;

    this.cardEl.querySelector('#btn-onboarding-skip')?.addEventListener('click', () => {
      this.skip();
    });
    this.cardEl.querySelector('#btn-onboarding-never')?.addEventListener('click', () => {
      this.dismissPermanently();
    });
    this.cardEl.querySelector('#btn-onboarding-done')?.addEventListener('click', () => {
      this.complete();
    });
  }

  public dispose(): void {
    this.hide();
    window.removeEventListener('resize', this.onWindowResize);
    this.cardEl.removeEventListener('keydown', this.onCardKeyDown);
    this.layer.remove();
  }
}
