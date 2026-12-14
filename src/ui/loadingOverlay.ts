/**
 * Loading & Error Overlay for Drift
 * Handles model download progress, depth inference status, and failure recovery.
 */

import {
  getBackendHelpText,
  getBackendLabel,
  type ModelBackend,
  type ModelErrorInfo,
  type ModelLifecycleState,
} from '@/depth';
import type { DepthProgressEvent } from '@/types';
import { ICONS } from './icons';

export interface LoadingOverlayOptions {
  onRetry: () => void;
  onUseProceduralFallback: () => void;
}

export class LoadingOverlay {
  private container: HTMLElement;
  private options: LoadingOverlayOptions;

  private isVisible: boolean = false;
  private isError: boolean = false;
  private errorInfo: ModelErrorInfo | null = null;
  private errorMessage: string = '';
  private stage: ModelLifecycleState = 'idle';
  private backend: ModelBackend = 'unknown';
  private progress: number = 0;
  private loadedBytes?: number;
  private totalBytes?: number;
  private modelName?: string;

  constructor(parent: HTMLElement, options: LoadingOverlayOptions) {
    this.options = options;
    this.container = document.createElement('div');
    this.container.className = 'loading-overlay hidden';
    this.container.setAttribute('role', 'status');
    this.container.setAttribute('aria-live', 'polite');
    this.render();
    parent.appendChild(this.container);
  }

  public showProgress(
    stage: string,
    progress: number,
    detail?: string | DepthProgressEvent,
    backend?: ModelBackend
  ): void {
    const event = typeof detail === 'object' && detail !== null ? detail : undefined;
    if (event?.fromCache && (stage === 'downloading' || stage === 'compiling' || stage === 'initializing')) {
      return;
    }

    const mappedStage: ModelLifecycleState =
      stage === 'compiling' || stage === 'initializing'
        ? 'initializing'
        : stage === 'downloading'
          ? 'downloading'
          : stage === 'ready'
            ? 'ready'
            : 'inferring';

    this.isVisible = true;
    this.isError = false;
    this.errorInfo = null;
    this.stage = mappedStage;
    this.backend = event?.provider ?? backend ?? this.backend;
    this.progress = Math.min(100, Math.max(0, progress));
    this.loadedBytes = event?.loaded;
    this.totalBytes = event?.total;
    this.modelName = event?.modelName;
    this.container.setAttribute('role', 'status');
    this.container.setAttribute('aria-live', 'polite');
    this.container.classList.remove('hidden');
    this.render();
  }

  public showError(message: string | ModelErrorInfo): void {
    this.isVisible = true;
    this.isError = true;
    this.stage = 'error';
    if (typeof message === 'string') {
      this.errorMessage = message;
      this.errorInfo = null;
    } else {
      this.errorInfo = message;
      this.errorMessage = message.message;
    }
    this.container.setAttribute('role', 'alert');
    this.container.setAttribute('aria-live', 'assertive');
    this.container.classList.remove('hidden');
    this.render();
  }

  public hide(): void {
    this.isVisible = false;
    this.isError = false;
    this.container.classList.add('hidden');
  }

  private formatErrorMessage(raw: string): string {
    if (!raw) {
      return 'The on-device depth model could not be loaded right now.';
    }
    const lower = raw.toLowerCase();
    if (
      lower.includes('onnx') ||
      lower.includes('wasm') ||
      lower.includes('webgpu') ||
      lower.includes('fetch') ||
      lower.includes('network') ||
      lower.includes('typeerror') ||
      raw.includes('\n') ||
      raw.length > 140
    ) {
      return 'The on-device depth model could not be loaded right now.';
    }
    return raw;
  }

  public render(): void {
    if (!this.isVisible) {
      this.container.innerHTML = '';
      return;
    }

    if (this.isError) {
      const title = this.errorInfo?.title || 'Depth model unavailable';
      const description = this.errorInfo?.message || this.formatErrorMessage(this.errorMessage);
      const actionHint =
        this.errorInfo?.actionHint ||
        'Retry loading the model, or continue with approximate local depth.';
      this.container.innerHTML = `
        <div class="loading-card error-card glassmorphic-panel">
          <div class="error-icon-wrap" aria-hidden="true">${ICONS.alert}</div>
          <h3 class="loading-title">${this.escapeHtml(title)}</h3>
          <p class="error-description">${this.escapeHtml(description)}</p>
          <p class="error-action-hint">${this.escapeHtml(actionHint)}</p>
          <div class="error-action-row">
            <button type="button" class="btn btn-primary btn-retry" id="btn-err-retry">
              ${ICONS.refresh}
              <span>Retry</span>
            </button>
            <button type="button" class="btn btn-secondary btn-fallback" id="btn-err-fallback">
              <span>Continue with approximate depth</span>
            </button>
          </div>
        </div>
      `;

      this.container.querySelector('#btn-err-retry')?.addEventListener('click', () => {
        this.options.onRetry();
      });

      this.container.querySelector('#btn-err-fallback')?.addEventListener('click', () => {
        this.options.onUseProceduralFallback();
      });
      return;
    }

    // Normal Loading state
    const pct = Math.round(this.progress);
    const stageLabel =
      this.stage === 'downloading'
        ? `Downloading ${this.modelName || 'depth model'}`
        : this.stage === 'initializing'
          ? `Initializing ${this.modelName || 'depth model'}`
          : this.stage === 'inferring'
            ? 'Estimating depth'
            : this.modelName || 'Preparing depth model';

    const stageIcon = this.stage === 'downloading' ? ICONS.download : ICONS.loader;
    const indeterminate = this.stage === 'initializing';
    const sizeText = this.formatByteProgress(this.loadedBytes, this.totalBytes);
    const backendLabel = getBackendLabel(this.backend);
    const backendHelp = getBackendHelpText(this.backend);

    this.container.innerHTML = `
      <div class="loading-card glassmorphic-panel">
        <div class="loading-header-row">
          <span class="loading-title-wrap">
            ${stageIcon}
            <span class="loading-title">${this.escapeHtml(stageLabel)}</span>
          </span>
          <span class="loading-pct">${pct}%</span>
        </div>

        <div
          class="progress-track ${indeterminate ? 'indeterminate' : ''}"
          role="progressbar"
          aria-valuenow="${pct}"
          aria-valuemin="0"
          aria-valuemax="100"
          aria-label="${this.escapeHtml(stageLabel)}"
        >
          <div class="progress-fill" style="width: ${pct}%;"></div>
        </div>

        <div class="loading-meta-row">
          ${this.backend !== 'unknown' ? `<span class="model-backend-pill backend-${this.backend}" title="${this.escapeHtml(backendHelp)}">${this.escapeHtml(backendLabel)}</span>` : '<span></span>'}
          ${sizeText ? `<span class="loading-size-row">${sizeText}</span>` : ''}
        </div>
        ${this.backend === 'wasm' ? `<div class="loading-backend-note">${this.escapeHtml(backendHelp)}</div>` : ''}
      </div>
    `;
  }

  private formatByteProgress(loaded?: number, total?: number): string {
    if (this.stage !== 'downloading' || typeof loaded !== 'number' || loaded <= 0) {
      return '';
    }
    const mb = (bytes: number) => (bytes / (1024 * 1024)).toFixed(1);
    if (typeof total === 'number' && total > 0) {
      return `${mb(loaded)} / ${mb(total)} MB`;
    }
    return `${mb(loaded)} MB`;
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
