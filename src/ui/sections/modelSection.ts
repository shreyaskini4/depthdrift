/**
 * Depth Model & Cache Management Section for Drift Settings Drawer
 *
 * Follows Drift's darkroom instrument design tokens (sentence case, 40px tap targets,
 * quiet graphite surfaces, tabular-nums status readout).
 */

import {
  getBackendHelpText,
  getBackendLabel,
  getOfflineStatusNote,
  modelState,
  type ModelStateSnapshot,
} from '@/depth';
import type { DepthCacheStatus, DepthModelId } from '@/types';
import { ICONS } from '../icons';

export interface ModelSectionOptions {
  initialModelId?: DepthModelId;
  onModelChange: (modelId: DepthModelId) => void;
  onClearCache?: () => Promise<void>;
  onGetCacheStatus?: () => Promise<DepthCacheStatus>;
  onRetryModel?: () => void;
  onUseProceduralFallback?: () => void;
}

const MODEL_NOTES: Record<DepthModelId, string> = {
  'v2-small': 'Standard: Depth Anything V2 Small (Apache-2.0).',
  'v3-small': 'Experimental: Depth Anything V3 Small (Apache-2.0).',
};

export class ModelSection {
  private root: HTMLElement | null = null;
  private modelId: DepthModelId;
  private options: ModelSectionOptions;
  private clearFeedbackTimer: number | null = null;
  private unsubscribeModelState: (() => void) | null = null;

  constructor(options: ModelSectionOptions) {
    this.options = options;
    this.modelId = options.initialModelId ?? 'v2-small';
  }

  public getMarkup(modelId: DepthModelId = this.modelId): string {
    this.modelId = modelId;
    return `
      <div class="settings-section" id="settings-model-section">
        <h3 class="section-title">Depth model</h3>

        <div class="setting-item">
          <span class="setting-subhead" id="label-depth-model">Model variant</span>
          <div class="quality-segmented-control" role="radiogroup" aria-labelledby="label-depth-model" aria-describedby="model-variant-note">
            <button
              type="button"
              class="quality-seg-btn model-seg-btn ${modelId === 'v2-small' ? 'active' : ''}"
              data-model-id="v2-small"
              role="radio"
              aria-checked="${modelId === 'v2-small'}"
              style="min-height: 40px;"
            >
              Standard (V2 Small)
            </button>
            <button
              type="button"
              class="quality-seg-btn model-seg-btn ${modelId === 'v3-small' ? 'active' : ''}"
              data-model-id="v3-small"
              role="radio"
              aria-checked="${modelId === 'v3-small'}"
              style="min-height: 40px;"
            >
              Experimental (V3 Small)
            </button>
          </div>
          <span class="quality-note" id="model-variant-note">
            ${MODEL_NOTES[modelId]}
          </span>
        </div>

        <div class="setting-item">
          <span class="setting-subhead">Model &amp; backend status</span>
          <div class="model-state-card" id="model-state-card">
            ${this.renderModelStateCard(modelState.getSnapshot())}
          </div>
        </div>

        <div class="setting-item action-item">
          <div class="setting-label-row">
            <span class="setting-label-text">Local model cache</span>
            <span class="setting-value" id="model-cache-feedback" aria-live="polite"></span>
          </div>
          <button
            type="button"
            id="btn-clear-cached-models"
            class="btn-drawer-action"
            style="min-height: 40px;"
            title="Delete cached ONNX weights from browser storage"
          >
            ${ICONS.refresh}
            <span>Clear cached models</span>
          </button>
          <span class="quality-note" id="model-cache-status">
            Checking local cache status...
          </span>
        </div>
      </div>
    `;
  }

  public bind(container: HTMLElement): void {
    this.root = container.querySelector('#settings-model-section');
    if (!this.root) return;

    const modelBtns = this.root.querySelectorAll<HTMLButtonElement>('.model-seg-btn');
    const modelNote = this.root.querySelector('#model-variant-note');

    modelBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        const nextId = btn.dataset.modelId as DepthModelId | undefined;
        if (!nextId || nextId === this.modelId) return;
        this.modelId = nextId;
        this.syncModelId(nextId);
        if (modelNote) {
          modelNote.textContent = MODEL_NOTES[nextId];
        }
        this.options.onModelChange(nextId);
      });
    });

    const clearBtn = this.root.querySelector<HTMLButtonElement>('#btn-clear-cached-models');
    clearBtn?.addEventListener('click', async () => {
      if (!this.options.onClearCache) return;
      clearBtn.disabled = true;
      this.setFeedback('Clearing...');
      try {
        await this.options.onClearCache();
        modelState.setHasCachedModel(false);
        this.setFeedback('Cache cleared', 2600);
      } catch {
        this.setFeedback('Clear failed', 2600);
      } finally {
        clearBtn.disabled = false;
        void this.refreshStatus();
      }
    });

    this.bindStateCardActions();

    this.unsubscribeModelState?.();
    this.unsubscribeModelState = modelState.subscribe((snap) => {
      this.updateStateCard(snap);
    });

    void this.refreshStatus();
  }

  public dispose(): void {
    this.unsubscribeModelState?.();
    this.unsubscribeModelState = null;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  private getStateDisplay(snap: ModelStateSnapshot): { icon: string; label: string } {
    switch (snap.state) {
      case 'downloading':
        return { icon: ICONS.download, label: `Downloading (${snap.progress}%)` };
      case 'initializing':
        return { icon: ICONS.loader, label: 'Initializing' };
      case 'inferring':
        return { icon: ICONS.loader, label: `Estimating depth (${snap.progress}%)` };
      case 'ready':
        return {
          icon: ICONS.check,
          label: snap.fromCache || snap.hasCachedModel ? 'Ready (Cached)' : 'Ready',
        };
      case 'error':
        return { icon: ICONS.alert, label: snap.error?.title || 'Error' };
      case 'idle':
      default:
        return { icon: ICONS.layers, label: 'Idle' };
    }
  }

  private renderModelStateCard(snap: ModelStateSnapshot): string {
    const { icon, label } = this.getStateDisplay(snap);
    const backendLabel = getBackendLabel(snap.backend);
    const backendHelp = getBackendHelpText(snap.backend);
    const offlineNote = getOfflineStatusNote(snap);
    const showProgress =
      snap.state === 'downloading' || snap.state === 'initializing' || snap.state === 'inferring';
    const indeterminate = snap.state === 'initializing';
    const pct = Math.min(100, Math.max(0, Math.round(snap.progress)));

    return `
      <div class="model-state-header">
        <span class="model-state-badge state-${snap.state}">
          ${icon}
          <span>${this.escapeHtml(label)}</span>
        </span>
        <span
          class="model-backend-pill backend-${snap.backend}"
          title="${this.escapeHtml(backendHelp)}"
        >
          ${this.escapeHtml(backendLabel)}
        </span>
      </div>

      ${showProgress ? `
        <div
          class="progress-track ${indeterminate ? 'indeterminate' : ''}"
          role="progressbar"
          aria-valuenow="${pct}"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-label="${this.escapeHtml(label)}"
        >
          <div class="progress-fill" style="width: ${pct}%;"></div>
        </div>
      ` : ''}

      <div class="model-state-help">${this.escapeHtml(backendHelp)}</div>
      <div class="model-state-offline ${snap.isOffline && !snap.hasCachedModel ? 'is-warning' : ''}">
        ${snap.isOffline ? ICONS.wifiOff : ICONS.info}
        <span>${this.escapeHtml(offlineNote)}</span>
      </div>

      ${snap.state === 'error' && snap.error ? `
        <div class="model-state-error-box" role="alert">
          <div class="model-state-error-msg">${this.escapeHtml(snap.error.message)}</div>
          <div class="model-state-error-hint">${this.escapeHtml(snap.error.actionHint)}</div>
          <div class="model-state-actions">
            <button type="button" class="btn-drawer-action btn-xs" id="btn-model-retry">
              ${ICONS.refresh}
              <span>Retry</span>
            </button>
            <button type="button" class="btn-drawer-action btn-xs" id="btn-model-fallback">
              <span>Use approximate depth</span>
            </button>
          </div>
        </div>
      ` : snap.isOffline && !snap.hasCachedModel ? `
        <div class="model-state-actions">
          <button type="button" class="btn-drawer-action btn-xs" id="btn-model-retry">
            ${ICONS.refresh}
            <span>Retry</span>
          </button>
        </div>
      ` : ''}
    `;
  }

  private updateStateCard(snap: ModelStateSnapshot): void {
    const card = this.root?.querySelector('#model-state-card');
    if (!card) return;
    card.innerHTML = this.renderModelStateCard(snap);
    this.bindStateCardActions();
  }

  private bindStateCardActions(): void {
    this.root?.querySelector('#btn-model-retry')?.addEventListener('click', () => {
      this.options.onRetryModel?.();
    });
    this.root?.querySelector('#btn-model-fallback')?.addEventListener('click', () => {
      this.options.onUseProceduralFallback?.();
    });
  }

  public syncModelId(modelId: DepthModelId): void {
    this.modelId = modelId;
    if (!this.root) return;

    this.root.querySelectorAll<HTMLButtonElement>('.model-seg-btn').forEach((btn) => {
      const active = btn.dataset.modelId === modelId;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-checked', active ? 'true' : 'false');
    });

    const modelNote = this.root.querySelector('#model-variant-note');
    if (modelNote) {
      modelNote.textContent = MODEL_NOTES[modelId];
    }
  }

  public async refreshStatus(): Promise<void> {
    if (!this.root) return;
    const statusEl = this.root.querySelector('#model-cache-status');
    if (!statusEl) return;

    if (!this.options.onGetCacheStatus) {
      statusEl.textContent = 'Cache status unavailable in this context.';
      return;
    }

    try {
      const status = await this.options.onGetCacheStatus();
      if (!status.supported) {
        statusEl.textContent = 'Cache API unavailable; weights stream on demand.';
        return;
      }

      const countLabel =
        status.cachedCount === 0
          ? 'No cached weights'
          : `${status.cachedCount} cached ${status.cachedCount === 1 ? 'file' : 'files'}`;
      const persistLabel = status.persisted ? 'Persistent storage' : 'Standard storage';
      const usageLabel =
        typeof status.usageBytes === 'number' && status.usageBytes > 0
          ? ` (${Math.round(status.usageBytes / (1024 * 1024))} MB used)`
          : '';

      statusEl.textContent = `${countLabel}${usageLabel} · ${persistLabel}`;
    } catch {
      statusEl.textContent = 'Unable to read local cache status.';
    }
  }

  private setFeedback(text: string, clearAfterMs?: number): void {
    if (this.clearFeedbackTimer !== null) {
      window.clearTimeout(this.clearFeedbackTimer);
      this.clearFeedbackTimer = null;
    }
    const feedbackEl = this.root?.querySelector('#model-cache-feedback');
    if (feedbackEl) {
      feedbackEl.textContent = text;
    }
    if (clearAfterMs) {
      this.clearFeedbackTimer = window.setTimeout(() => {
        if (feedbackEl) feedbackEl.textContent = '';
        this.clearFeedbackTimer = null;
      }, clearAfterMs);
    }
  }
}
