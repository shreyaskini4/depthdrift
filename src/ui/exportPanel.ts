/**
 * Export Popover Panel for Drift
 * Provides offline deterministic Video (MP4/WebM), GIF, PNG sequence (ZIP),
 * and Stills (1x/2x/4x Snapshot, Depth Map PNG, Binary PLY Point Cloud).
 */

import type { AudioEngineState } from '@/audio';
import {
  GIF_FPS,
  GIF_MAX_DURATION_SEC,
  GIF_MAX_LONG_EDGE,
  RESOLUTION_LONG_EDGE,
  computeExportDimensions,
  estimatePlySizeMB,
  exportDepthMapPng,
  exportPointCloudPly,
  exportScaledSnapshot,
  isWebCodecsSupported,
  resolveAspectRatio,
  runOfflineExport,
  type DepthBitDepth,
  type DepthExportResolution,
  type ExportAspect,
  type ExportFormat,
  type ExportFps,
  type ExportProgressInfo,
  type ExportResolution,
} from '@/export';
import type { ColorMode, DepthResult, ImageItem, ParticleEngine } from '@/types';
import { ICONS } from './icons';
import type { LiveSourceKind } from './liveSourcePanel';

export interface ExportPanelOptions {
  getEngine: () => ParticleEngine;
  getOverlayCanvas: () => HTMLCanvasElement;
  getColorMode: () => ColorMode;
  getAudioState?: () => AudioEngineState;
  getLiveSourceKind?: () => LiveSourceKind | null;
  getCurrentImage?: () => ImageItem | undefined;
  onToggleRecordVideo: () => void;
  onShowToast: (message: string) => void;
  onToggleChange?: (isOpen: boolean) => void;
  getTriggerButton?: () => HTMLButtonElement | null;
}

const FORMATS: { id: ExportFormat; label: string }[] = [
  { id: 'mp4', label: 'MP4' },
  { id: 'webm', label: 'WebM' },
  { id: 'gif', label: 'GIF' },
  { id: 'png-seq', label: 'PNG sequence' },
];

const RESOLUTIONS: { id: ExportResolution; label: string }[] = [
  { id: '720p', label: '720p' },
  { id: '1080p', label: '1080p' },
  { id: '1440p', label: '1440p' },
  { id: '4k', label: '4K' },
];

const ASPECTS: { id: ExportAspect; label: string }[] = [
  { id: 'current', label: 'Current view' },
  { id: 'image', label: 'Image' },
  { id: '16:9', label: '16:9' },
  { id: '9:16', label: '9:16' },
  { id: '1:1', label: '1:1' },
  { id: '4:5', label: '4:5' },
];

const FPS_OPTIONS: ExportFps[] = [24, 30, 60];

function formatEta(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return 'Estimating…';
  const s = Math.max(0, Math.ceil(seconds));
  if (s < 60) return `ETA ${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `ETA ${m}m ${rem}s`;
}

export class ExportPanel {
  private el: HTMLElement;
  private options: ExportPanelOptions;
  private isOpen = false;

  private format: ExportFormat = 'mp4';
  private resolution: ExportResolution = '1080p';
  private aspect: ExportAspect = 'current';
  private fps: ExportFps = 30;
  private durationSec = 6;
  private depthResolution: DepthExportResolution = 'original';
  private depthBitDepth: DepthBitDepth = 8;
  private depthInvert = false;

  private isExporting = false;
  private isBusyStill = false;
  private progressInfo: ExportProgressInfo | null = null;
  private abortController: AbortController | null = null;

  constructor(parent: HTMLElement, options: ExportPanelOptions) {
    this.options = options;

    this.el = document.createElement('div');
    this.el.className = 'export-popover glassmorphic-panel';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Export');
    this.el.setAttribute('aria-modal', 'false');

    parent.appendChild(this.el);

    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.el.addEventListener('mousedown', (e) => e.stopPropagation());

    this.render();
  }

  public getElement(): HTMLElement {
    return this.el;
  }

  public getIsOpen(): boolean {
    return this.isOpen;
  }

  public open(): void {
    if (this.isOpen) return;
    this.isOpen = true;
    this.el.classList.add('is-open');
    this.render();
    this.options.onToggleChange?.(true);
  }

  public close(returnFocus: boolean = false): void {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.el.classList.remove('is-open');
    this.options.onToggleChange?.(false);
    if (returnFocus) {
      this.options.getTriggerButton?.()?.focus();
    }
  }

  public toggle(): void {
    if (this.isOpen) {
      this.close(false);
    } else {
      this.open();
    }
  }

  public handleEscape(): boolean {
    if (!this.isOpen) return false;
    this.close(true);
    return true;
  }

  public syncState(): void {
    if (this.isOpen && !this.isExporting) {
      this.render();
    }
  }

  private getDimensionSummary(): {
    width: number;
    height: number;
    maxRb: number;
    clamped: boolean;
    effectiveDuration: number;
    effectiveFps: number;
  } {
    const engine = this.options.getEngine();
    const maxRb = engine.getMaxRenderbufferSize();
    const state = engine.getRenderState();
    const viewAspect = (state.width || 16) / Math.max(1, state.height || 9);
    const imgAspect = state.imageAspect || viewAspect;
    const ratio = resolveAspectRatio(this.aspect, viewAspect, imgAspect);
    const dims = computeExportDimensions(this.resolution, ratio, this.format, maxRb);
    const effectiveFps = this.format === 'gif' ? GIF_FPS : this.fps;
    const effectiveDuration =
      this.format === 'gif' ? Math.min(GIF_MAX_DURATION_SEC, this.durationSec) : this.durationSec;

    return {
      width: dims.width,
      height: dims.height,
      maxRb,
      clamped: dims.clamped,
      effectiveDuration,
      effectiveFps,
    };
  }

  private async startVideoExport(): Promise<void> {
    if (this.isExporting || this.isBusyStill || this.options.getLiveSourceKind?.()) return;

    const engine = this.options.getEngine();
    const state = engine.getRenderState();
    const currentViewAspect = (state.width || 16) / Math.max(1, state.height || 9);
    const imageAspect = state.imageAspect || currentViewAspect;

    this.isExporting = true;
    this.abortController = new AbortController();
    this.progressInfo = {
      frame: 0,
      totalFrames: Math.max(
        1,
        Math.round(
          (this.format === 'gif' ? Math.min(GIF_MAX_DURATION_SEC, this.durationSec) : this.durationSec) *
            (this.format === 'gif' ? GIF_FPS : this.fps)
        )
      ),
      progress: 0,
      etaSeconds: null,
      phase: 'rendering',
    };
    this.render();

    try {
      const filename = await runOfflineExport({
        engine,
        overlayCanvas: this.options.getOverlayCanvas(),
        includeOverlays: false,
        colorMode: this.options.getColorMode(),
        format: this.format,
        resolution: this.resolution,
        aspect: this.aspect,
        fps: this.fps,
        durationSec: this.durationSec,
        currentViewAspect,
        imageAspect,
        signal: this.abortController.signal,
        onProgress: (info) => {
          this.progressInfo = info;
          this.updateProgressDom();
        },
      });
      this.options.onShowToast(`Exported ${filename}`);
    } catch (err: unknown) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        this.options.onShowToast('Export cancelled');
      } else {
        console.error('[Drift ExportPanel] Export failed:', err);
        const msg = err instanceof Error ? err.message : 'Export failed';
        this.options.onShowToast(msg);
      }
    } finally {
      this.isExporting = false;
      this.abortController = null;
      this.progressInfo = null;
      this.render();
    }
  }

  private cancelExport(): void {
    this.abortController?.abort();
  }

  private updateProgressDom(): void {
    const info = this.progressInfo;
    if (!info) return;
    const pct = Math.round(info.progress * 100);
    const bar = this.el.querySelector<HTMLElement>('.export-progress-bar');
    const fill = this.el.querySelector<HTMLElement>('.export-progress-fill');
    const meta = this.el.querySelector<HTMLElement>('.export-progress-meta');
    if (bar) {
      bar.setAttribute('aria-valuenow', String(pct));
    }
    if (fill) {
      fill.style.transform = `scaleX(${Math.max(0, Math.min(1, info.progress))})`;
    }
    if (meta) {
      meta.textContent = `${pct}% · ${info.frame}/${info.totalFrames} · ${formatEta(info.etaSeconds)}`;
    }
  }

  private async handleScaledSnapshot(scale: 1 | 2 | 4): Promise<void> {
    if (this.isExporting || this.isBusyStill) return;
    this.isBusyStill = true;
    this.render();
    try {
      const filename = await exportScaledSnapshot({
        engine: this.options.getEngine(),
        overlayCanvas: this.options.getOverlayCanvas(),
        colorMode: this.options.getColorMode(),
        scale,
      });
      this.options.onShowToast(`Saved ${filename}`);
    } catch (err) {
      console.error('[Drift ExportPanel] Snapshot failed:', err);
      this.options.onShowToast('Snapshot export failed');
    } finally {
      this.isBusyStill = false;
      this.render();
    }
  }

  private resolveDepthContext(): {
    depth: DepthResult | null;
    isDepthReady: boolean;
    isProcessing: boolean;
    fileName?: string;
    originalWidth?: number;
    originalHeight?: number;
  } {
    const engine = this.options.getEngine();
    const currentImage = this.options.getCurrentImage?.();
    const isProcessing = currentImage
      ? currentImage.status === 'pending' || currentImage.status === 'processing'
      : false;
    const rawDepth = !isProcessing ? (currentImage?.depthResult ?? null) : null;
    const fallbackDepth = !isProcessing && !rawDepth ? (engine.getTunedDepth?.() ?? null) : null;
    const depth = rawDepth ?? fallbackDepth;
    const isDepthReady = Boolean(depth && depth.width > 0 && depth.height > 0);
    return {
      depth,
      isDepthReady,
      isProcessing,
      fileName: currentImage?.fileName,
      originalWidth: currentImage?.imageBitmap?.width,
      originalHeight: currentImage?.imageBitmap?.height,
    };
  }

  private async handleDepthExport(): Promise<void> {
    if (this.isExporting || this.isBusyStill) return;
    const ctx = this.resolveDepthContext();
    if (!ctx.isDepthReady || !ctx.depth) {
      this.options.onShowToast('Depth estimation is not ready yet');
      return;
    }
    this.isBusyStill = true;
    this.render();
    try {
      const filename = await exportDepthMapPng({
        depth: ctx.depth,
        fileName: ctx.fileName,
        targetWidth: ctx.originalWidth,
        targetHeight: ctx.originalHeight,
        resolutionMode: this.depthResolution,
        bitDepth: this.depthBitDepth,
        invert: this.depthInvert,
      });
      this.options.onShowToast(`Saved ${filename}`);
    } catch (err) {
      console.error('[Drift ExportPanel] Depth export failed:', err);
      this.options.onShowToast(err instanceof Error ? err.message : 'Depth map unavailable');
    } finally {
      this.isBusyStill = false;
      this.render();
    }
  }

  private handlePlyExport(): void {
    if (this.isExporting || this.isBusyStill) return;
    try {
      const res = exportPointCloudPly(this.options.getEngine());
      this.options.onShowToast(`Saved ${res.filename}`);
    } catch (err) {
      console.error('[Drift ExportPanel] PLY export failed:', err);
      this.options.onShowToast(err instanceof Error ? err.message : 'PLY export failed');
    }
  }

  private render(): void {
    const engine = this.options.getEngine();
    const dims = this.getDimensionSummary();
    const safeLimit = Math.max(480, Math.min(dims.maxRb, 4096));
    const webCodecsOk = isWebCodecsSupported();
    const audioState = this.options.getAudioState?.();
    const isAudioFileActive = audioState?.source === 'file';
    const liveKind = this.options.getLiveSourceKind?.() ?? null;
    const isLiveMode = liveKind !== null;
    const liveOfflineMsg =
      liveKind === 'webcam'
        ? 'Offline export is unavailable for live webcam. Use Record (R) or Freeze frame instead.'
        : liveKind === 'video'
          ? 'Offline export is unavailable for live video. Use Record (R) or Freeze frame instead.'
          : '';
    const controlsDisabled = this.isExporting || isLiveMode;
    const pointCount = engine.getSettings().particleCount;
    const plyMb = estimatePlySizeMB(pointCount).toFixed(1);
    const depthCtx = this.resolveDepthContext();
    const hasDepth = depthCtx.isDepthReady;
    const depthTargetW =
      this.depthResolution === 'original' && depthCtx.originalWidth
        ? depthCtx.originalWidth
        : depthCtx.depth?.width ?? 0;
    const depthTargetH =
      this.depthResolution === 'original' && depthCtx.originalHeight
        ? depthCtx.originalHeight
        : depthCtx.depth?.height ?? 0;
    const depthMetaText = depthCtx.isProcessing
      ? 'Estimating…'
      : hasDepth
        ? `${depthTargetW}×${depthTargetH} · ${this.depthBitDepth}-bit`
        : 'Unavailable';
    const depthOptionDisabled = this.isExporting || this.isBusyStill || !hasDepth;

    const exportBtnLabel =
      this.format === 'gif'
        ? 'Export GIF'
        : this.format === 'png-seq'
          ? 'Export PNG zip'
          : `Export ${this.format.toUpperCase()}`;

    const pct = this.progressInfo ? Math.round(this.progressInfo.progress * 100) : 0;

    this.el.innerHTML = `
      <div class="popover-header">
        <span class="popover-title">Export</span>
        <button class="popover-close-btn export-close-btn" aria-label="Close Export Popover" title="Close">
          ${ICONS.close}
        </button>
      </div>

      <div class="export-section">
        <div class="export-section-label">
          <span>Video &amp; sequence</span>
          <span class="export-dim-readout">${dims.width}×${dims.height} · ${dims.effectiveFps} fps</span>
        </div>

        <div class="export-pill-group" role="radiogroup" aria-label="Export format">
          ${FORMATS.map(
            (f) => `
            <button
              type="button"
              class="export-pill-btn ${this.format === f.id ? 'active' : ''}"
              data-format="${f.id}"
              role="radio"
              aria-checked="${this.format === f.id}"
              ${controlsDisabled ? 'disabled' : ''}
            >${f.label}</button>
          `
          ).join('')}
        </div>

        <div class="export-sub-label">Resolution</div>
        <div class="export-pill-group" role="radiogroup" aria-label="Export resolution">
          ${RESOLUTIONS.map((r) => {
            const exceeds = RESOLUTION_LONG_EDGE[r.id] > safeLimit;
            const disabled = controlsDisabled || exceeds || this.format === 'gif';
            return `
              <button
                type="button"
                class="export-pill-btn ${this.resolution === r.id && this.format !== 'gif' ? 'active' : ''}"
                data-resolution="${r.id}"
                role="radio"
                aria-checked="${this.resolution === r.id}"
                ${disabled ? 'disabled' : ''}
                title="${exceeds ? `Exceeds GPU limit (${safeLimit}px)` : r.label}"
              >${r.label}</button>
            `;
          }).join('')}
        </div>
        ${
          this.format === 'gif'
            ? `<div class="export-note">GIF is clamped to ≤ ${GIF_MAX_LONG_EDGE}px, ${GIF_FPS} fps, ≤ ${GIF_MAX_DURATION_SEC} s.</div>`
            : dims.clamped
              ? `<div class="export-note">Clamped to GPU renderbuffer limit (${safeLimit}px).</div>`
              : ''
        }

        <div class="export-sub-label">Aspect</div>
        <div class="export-pill-group export-aspect-grid" role="radiogroup" aria-label="Aspect ratio">
          ${ASPECTS.map(
            (a) => `
            <button
              type="button"
              class="export-pill-btn ${this.aspect === a.id ? 'active' : ''}"
              data-aspect="${a.id}"
              role="radio"
              aria-checked="${this.aspect === a.id}"
              ${controlsDisabled ? 'disabled' : ''}
            >${a.label}</button>
          `
          ).join('')}
        </div>

        <div class="export-row-split">
          <div class="export-col">
            <div class="export-sub-label">Frame rate</div>
            <div class="export-pill-group" role="radiogroup" aria-label="Frame rate">
              ${FPS_OPTIONS.map(
                (fpsVal) => `
                <button
                  type="button"
                  class="export-pill-btn ${this.fps === fpsVal && this.format !== 'gif' ? 'active' : ''}"
                  data-fps="${fpsVal}"
                  role="radio"
                  aria-checked="${this.fps === fpsVal}"
                  ${controlsDisabled || this.format === 'gif' ? 'disabled' : ''}
                >${fpsVal}</button>
              `
              ).join('')}
            </div>
          </div>

          <div class="export-col">
            <div class="export-sub-label">
              <span>Duration</span>
              <span class="export-duration-val">${dims.effectiveDuration} s</span>
            </div>
            <input
              type="range"
              class="export-duration-slider"
              min="3"
              max="${this.format === 'gif' ? GIF_MAX_DURATION_SEC : 30}"
              step="1"
              value="${dims.effectiveDuration}"
              aria-label="Export duration in seconds"
              ${controlsDisabled ? 'disabled' : ''}
            />
          </div>
        </div>

        ${
          !webCodecsOk && (this.format === 'mp4' || this.format === 'webm')
            ? `<div class="export-note">WebCodecs unavailable — using MediaRecorder WebM fallback.</div>`
            : ''
        }

        ${
          isLiveMode
            ? `
          <div class="export-audio-note">
            <span>${liveOfflineMsg}</span>
            <button type="button" class="export-inline-link export-record-audio-btn">Record live (R)</button>
          </div>
        `
            : isAudioFileActive
              ? `
          <div class="export-audio-note">
            <span>Audio file active — offline export is silent.</span>
            <button type="button" class="export-inline-link export-record-audio-btn">Record with audio (R)</button>
          </div>
        `
              : ''
        }

        ${
          this.isExporting && this.progressInfo
            ? `
          <div class="export-progress-wrap">
            <div
              class="export-progress-bar"
              role="progressbar"
              aria-label="Export progress"
              aria-valuemin="0"
              aria-valuemax="100"
              aria-valuenow="${pct}"
            >
              <div class="export-progress-fill" style="transform: scaleX(${this.progressInfo.progress})"></div>
            </div>
            <div class="export-progress-footer">
              <span class="export-progress-meta">${pct}% · ${this.progressInfo.frame}/${this.progressInfo.totalFrames} · ${formatEta(this.progressInfo.etaSeconds)}</span>
              <button type="button" class="export-cancel-btn">Cancel</button>
            </div>
          </div>
        `
            : `
          <button type="button" class="export-primary-btn" ${this.isBusyStill || isLiveMode ? 'disabled' : ''}>
            ${ICONS.download}
            <span>${exportBtnLabel}</span>
          </button>
        `
        }
      </div>

      <div class="export-divider" aria-hidden="true"></div>

      <div class="export-section export-stills-section">
        <div class="export-section-label">
          <span>Stills &amp; point cloud</span>
        </div>

        <div class="export-stills-row">
          <span class="export-stills-name">Snapshot</span>
          <div class="export-pill-group" role="group" aria-label="Snapshot scale">
            <button type="button" class="export-pill-btn export-snap-btn" data-scale="1" ${this.isExporting || this.isBusyStill ? 'disabled' : ''}>1×</button>
            <button type="button" class="export-pill-btn export-snap-btn" data-scale="2" ${this.isExporting || this.isBusyStill ? 'disabled' : ''}>2×</button>
            <button type="button" class="export-pill-btn export-snap-btn" data-scale="4" ${this.isExporting || this.isBusyStill ? 'disabled' : ''}>4×</button>
          </div>
        </div>

        <div class="export-stills-row">
          <span class="export-stills-name">Depth map</span>
          <div class="export-pill-group" role="group" aria-label="Depth map options">
            <button
              type="button"
              class="export-pill-btn export-depth-res-btn ${this.depthResolution === 'original' ? 'active' : ''}"
              data-depth-res="original"
              aria-pressed="${this.depthResolution === 'original'}"
              ${depthOptionDisabled ? 'disabled' : ''}
              title="Resample depth to original image dimensions"
            >Original</button>
            <button
              type="button"
              class="export-pill-btn export-depth-res-btn ${this.depthResolution === 'native' ? 'active' : ''}"
              data-depth-res="native"
              aria-pressed="${this.depthResolution === 'native'}"
              ${depthOptionDisabled ? 'disabled' : ''}
              title="Native model output resolution"
            >Native</button>
            <button
              type="button"
              class="export-pill-btn export-depth-bit-btn ${this.depthBitDepth === 8 ? 'active' : ''}"
              data-depth-bit="8"
              aria-pressed="${this.depthBitDepth === 8}"
              ${depthOptionDisabled ? 'disabled' : ''}
              title="8-bit grayscale PNG"
            >8-bit</button>
            <button
              type="button"
              class="export-pill-btn export-depth-bit-btn ${this.depthBitDepth === 16 ? 'active' : ''}"
              data-depth-bit="16"
              aria-pressed="${this.depthBitDepth === 16}"
              ${depthOptionDisabled ? 'disabled' : ''}
              title="16-bit grayscale PNG"
            >16-bit</button>
            <button
              type="button"
              class="export-pill-btn export-depth-invert-btn ${this.depthInvert ? 'active' : ''}"
              aria-pressed="${this.depthInvert}"
              ${depthOptionDisabled ? 'disabled' : ''}
              title="Invert depth (default: white = near; inverted: white = far)"
            >Invert</button>
          </div>
        </div>

        <div class="export-stills-actions">
          <button
            type="button"
            class="export-secondary-btn export-depth-btn"
            ${depthOptionDisabled ? 'disabled' : ''}
            title="${hasDepth ? 'Export grayscale depth map PNG (white = near by default)' : depthCtx.isProcessing ? 'Waiting for depth estimation to finish' : 'Load an image first'}"
          >
            <span>Depth map PNG</span>
            <span class="export-ply-meta">${depthMetaText}</span>
          </button>
          <button
            type="button"
            class="export-secondary-btn export-ply-btn"
            ${this.isExporting || this.isBusyStill || pointCount <= 0 ? 'disabled' : ''}
          >
            <span>PLY point cloud</span>
            <span class="export-ply-meta">${pointCount.toLocaleString()} pts · ${plyMb} MB</span>
          </button>
        </div>
      </div>
    `;

    this.bindEvents();
  }

  private bindEvents(): void {
    this.el.querySelector('.export-close-btn')?.addEventListener('click', () => {
      this.close(true);
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-format]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fmt = btn.dataset.format as ExportFormat;
        if (fmt) {
          this.format = fmt;
          this.render();
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-resolution]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const res = btn.dataset.resolution as ExportResolution;
        if (res) {
          this.resolution = res;
          this.render();
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-aspect]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const asp = btn.dataset.aspect as ExportAspect;
        if (asp) {
          this.aspect = asp;
          this.render();
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-fps]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const fps = Number(btn.dataset.fps) as ExportFps;
        if (fps === 24 || fps === 30 || fps === 60) {
          this.fps = fps;
          this.render();
        }
      });
    });

    const slider = this.el.querySelector<HTMLInputElement>('.export-duration-slider');
    slider?.addEventListener('input', () => {
      this.durationSec = Math.max(3, Math.min(30, Number(slider.value) || 6));
      const valEl = this.el.querySelector('.export-duration-val');
      if (valEl) {
        const eff = this.format === 'gif' ? Math.min(GIF_MAX_DURATION_SEC, this.durationSec) : this.durationSec;
        valEl.textContent = `${eff} s`;
      }
    });

    this.el.querySelector('.export-record-audio-btn')?.addEventListener('click', () => {
      this.close(false);
      this.options.onToggleRecordVideo();
    });

    this.el.querySelector('.export-primary-btn')?.addEventListener('click', () => {
      void this.startVideoExport();
    });

    this.el.querySelector('.export-cancel-btn')?.addEventListener('click', () => {
      this.cancelExport();
    });

    this.el.querySelectorAll<HTMLButtonElement>('.export-snap-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const scale = Number(btn.dataset.scale) as 1 | 2 | 4;
        if (scale === 1 || scale === 2 || scale === 4) {
          void this.handleScaledSnapshot(scale);
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('.export-depth-res-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const res = btn.dataset.depthRes as DepthExportResolution | undefined;
        if (res === 'original' || res === 'native') {
          this.depthResolution = res;
          this.render();
        }
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('.export-depth-bit-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const bit = Number(btn.dataset.depthBit) as DepthBitDepth;
        if (bit === 8 || bit === 16) {
          this.depthBitDepth = bit;
          this.render();
        }
      });
    });

    this.el.querySelector('.export-depth-invert-btn')?.addEventListener('click', () => {
      this.depthInvert = !this.depthInvert;
      this.render();
    });

    this.el.querySelector('.export-depth-btn')?.addEventListener('click', () => {
      void this.handleDepthExport();
    });

    this.el.querySelector('.export-ply-btn')?.addEventListener('click', () => {
      this.handlePlyExport();
    });
  }

  public dispose(): void {
    this.abortController?.abort();
    this.el.remove();
  }
}
