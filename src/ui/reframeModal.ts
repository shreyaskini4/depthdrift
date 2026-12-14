/**
 * Reframe Modal for Drift
 * Calm darkroom crop & aspect-ratio framing step before depth estimation runs.
 */

import { createFocusTrap, type FocusTrap } from './accessibility';
import { ICONS } from './icons';

export type AspectPreset = 'original' | '1:1' | '4:5' | '16:9' | '9:16';

export interface ReframeResult {
  imageBitmap: ImageBitmap;
  previewUrl: string;
  width: number;
  height: number;
}

interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

type DragMode = 'move' | 'nw' | 'ne' | 'sw' | 'se' | null;

const PRESETS: Array<{ id: AspectPreset; label: string; ratio: number | null }> = [
  { id: 'original', label: 'Original', ratio: null },
  { id: '1:1', label: '1:1', ratio: 1 },
  { id: '4:5', label: '4:5', ratio: 4 / 5 },
  { id: '16:9', label: '16:9', ratio: 16 / 9 },
  { id: '9:16', label: '9:16', ratio: 9 / 16 },
];

export class ReframeModal {
  private backdrop: HTMLElement;
  private panel: HTMLElement;
  private titleQueueEl!: HTMLElement;
  private fileNameEl!: HTMLElement;
  private imageWrapEl!: HTMLElement;
  private previewImgEl!: HTMLImageElement;
  private cropBoxEl!: HTMLElement;
  private dimsEl!: HTMLElement;
  private presetButtons: Map<AspectPreset, HTMLButtonElement> = new Map();

  private isOpen: boolean = false;
  private activePreset: AspectPreset = 'original';
  private crop: NormalizedRect = { x: 0, y: 0, w: 1, h: 1 };
  private sourceBitmap: ImageBitmap | null = null;
  private sourceUrl: string | null = null;
  private natW: number = 1;
  private natH: number = 1;

  private dragMode: DragMode = null;
  private dragStartX: number = 0;
  private dragStartY: number = 0;
  private dragStartCrop: NormalizedRect = { x: 0, y: 0, w: 1, h: 1 };

  private resolver: ((result: ReframeResult | null) => void) | null = null;
  private focusTrap: FocusTrap;

  constructor(parent: HTMLElement) {
    this.backdrop = document.createElement('div');
    this.backdrop.className = 'reframe-modal-backdrop';
    this.backdrop.addEventListener('click', (e) => {
      if (e.target === this.backdrop) {
        this.cancel();
      }
    });

    this.panel = document.createElement('div');
    this.panel.className = 'reframe-modal-panel';
    this.panel.setAttribute('role', 'dialog');
    this.panel.setAttribute('aria-modal', 'true');
    this.panel.setAttribute('aria-labelledby', 'reframe-modal-title');
    this.panel.setAttribute('aria-hidden', 'true');

    this.focusTrap = createFocusTrap(this.panel, {
      onEscape: () => this.cancel(),
    });

    this.render();
    this.bindEvents();

    parent.appendChild(this.backdrop);
    parent.appendChild(this.panel);
  }

  private render(): void {
    this.panel.innerHTML = `
      <div class="reframe-modal-header">
        <div class="reframe-title-group">
          <div class="reframe-title-row">
            <h2 class="reframe-modal-title" id="reframe-modal-title">Reframe</h2>
            <span class="reframe-queue-badge" id="reframe-queue-badge" hidden></span>
          </div>
          <span class="reframe-file-name" id="reframe-file-name"></span>
        </div>
        <button type="button" class="reframe-close-btn" id="reframe-close-btn" aria-label="Cancel reframe">
          ${ICONS.close}
        </button>
      </div>

      <div class="reframe-stage">
        <div class="reframe-image-wrap" id="reframe-image-wrap">
          <img class="reframe-preview-img" id="reframe-preview-img" alt="Image preview for framing" draggable="false" />
          <div class="reframe-crop-box" id="reframe-crop-box" role="application" aria-label="Crop region">
            <div class="reframe-grid-h1"></div>
            <div class="reframe-grid-h2"></div>
            <div class="reframe-grid-v1"></div>
            <div class="reframe-grid-v2"></div>
            <div class="reframe-handle nw" data-handle="nw" aria-hidden="true"></div>
            <div class="reframe-handle ne" data-handle="ne" aria-hidden="true"></div>
            <div class="reframe-handle sw" data-handle="sw" aria-hidden="true"></div>
            <div class="reframe-handle se" data-handle="se" aria-hidden="true"></div>
          </div>
        </div>
      </div>

      <div class="reframe-controls-bar">
        <div class="reframe-presets" role="group" aria-label="Aspect ratio presets">
          ${PRESETS.map(
            (p) => `
            <button type="button" class="reframe-preset-btn${p.id === 'original' ? ' active' : ''}" data-preset="${p.id}" aria-pressed="${p.id === 'original' ? 'true' : 'false'}">
              ${p.label}
            </button>
          `
          ).join('')}
        </div>
        <span class="reframe-dims" id="reframe-dims"></span>
      </div>

      <div class="reframe-modal-footer">
        <button type="button" class="btn btn-secondary reframe-btn" id="reframe-cancel-btn">Cancel</button>
        <div class="reframe-footer-actions">
          <button type="button" class="btn btn-secondary reframe-btn" id="reframe-full-btn">Use full image</button>
          <button type="button" class="btn btn-primary reframe-btn" id="reframe-continue-btn">Continue</button>
        </div>
      </div>
    `;

    this.titleQueueEl = this.panel.querySelector('#reframe-queue-badge') as HTMLElement;
    this.fileNameEl = this.panel.querySelector('#reframe-file-name') as HTMLElement;
    this.imageWrapEl = this.panel.querySelector('#reframe-image-wrap') as HTMLElement;
    this.previewImgEl = this.panel.querySelector('#reframe-preview-img') as HTMLImageElement;
    this.cropBoxEl = this.panel.querySelector('#reframe-crop-box') as HTMLElement;
    this.dimsEl = this.panel.querySelector('#reframe-dims') as HTMLElement;

    this.presetButtons.clear();
    this.panel.querySelectorAll<HTMLButtonElement>('.reframe-preset-btn').forEach((btn) => {
      const id = btn.dataset.preset as AspectPreset;
      this.presetButtons.set(id, btn);
    });
  }

  private bindEvents(): void {
    const closeBtn = this.panel.querySelector('#reframe-close-btn');
    const cancelBtn = this.panel.querySelector('#reframe-cancel-btn');
    const fullBtn = this.panel.querySelector('#reframe-full-btn');
    const continueBtn = this.panel.querySelector('#reframe-continue-btn');

    closeBtn?.addEventListener('click', () => this.cancel());
    cancelBtn?.addEventListener('click', () => this.cancel());
    fullBtn?.addEventListener('click', () => this.confirm(true));
    continueBtn?.addEventListener('click', () => this.confirm(false));

    this.presetButtons.forEach((btn, preset) => {
      btn.addEventListener('click', () => this.applyPreset(preset));
    });

    this.cropBoxEl.addEventListener('pointerdown', (e: PointerEvent) => {
      if (!this.isOpen) return;
      e.preventDefault();
      const target = e.target as HTMLElement;
      const handle = target.dataset.handle as DragMode | undefined;
      this.dragMode = handle || 'move';
      this.dragStartX = e.clientX;
      this.dragStartY = e.clientY;
      this.dragStartCrop = { ...this.crop };
      this.cropBoxEl.setPointerCapture(e.pointerId);
    });

    this.cropBoxEl.addEventListener('pointermove', (e: PointerEvent) => {
      if (!this.dragMode || !this.isOpen) return;
      const rect = this.imageWrapEl.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;

      const dx = (e.clientX - this.dragStartX) / rect.width;
      const dy = (e.clientY - this.dragStartY) / rect.height;

      if (this.dragMode === 'move') {
        const nextX = Math.max(0, Math.min(1 - this.dragStartCrop.w, this.dragStartCrop.x + dx));
        const nextY = Math.max(0, Math.min(1 - this.dragStartCrop.h, this.dragStartCrop.y + dy));
        this.crop = { ...this.dragStartCrop, x: nextX, y: nextY };
      } else {
        this.resizeCrop(this.dragMode, dx, dy);
      }

      this.syncCropUI();
    });

    const endDrag = (e: PointerEvent) => {
      if (!this.dragMode) return;
      this.dragMode = null;
      if (this.cropBoxEl.hasPointerCapture(e.pointerId)) {
        this.cropBoxEl.releasePointerCapture(e.pointerId);
      }
    };

    this.cropBoxEl.addEventListener('pointerup', endDrag);
    this.cropBoxEl.addEventListener('pointercancel', endDrag);
  }

  private resizeCrop(handle: Exclude<DragMode, 'move' | null>, dx: number, dy: number): void {
    const start = this.dragStartCrop;
    const minNormW = Math.min(0.4, Math.max(0.08, 48 / this.natW));
    const minNormH = Math.min(0.4, Math.max(0.08, 48 / this.natH));

    const anchorX = handle === 'nw' || handle === 'sw' ? start.x + start.w : start.x;
    const anchorY = handle === 'nw' || handle === 'ne' ? start.y + start.h : start.y;

    let movingX = handle === 'nw' || handle === 'sw' ? start.x + dx : start.x + start.w + dx;
    let movingY = handle === 'nw' || handle === 'ne' ? start.y + dy : start.y + start.h + dy;

    movingX = Math.max(0, Math.min(1, movingX));
    movingY = Math.max(0, Math.min(1, movingY));

    let x = Math.min(anchorX, movingX);
    let y = Math.min(anchorY, movingY);
    let w = Math.abs(movingX - anchorX);
    let h = Math.abs(movingY - anchorY);

    if (w < minNormW) {
      w = minNormW;
      x = handle === 'nw' || handle === 'sw' ? anchorX - w : anchorX;
    }
    if (h < minNormH) {
      h = minNormH;
      y = handle === 'nw' || handle === 'ne' ? anchorY - h : anchorY;
    }

    const presetDef = PRESETS.find((p) => p.id === this.activePreset);
    const targetRatio = presetDef?.ratio ?? null;

    if (targetRatio !== null) {
      // Convert normalized dimensions to image pixel aspect ratio
      const imgAspect = this.natW / this.natH;
      const normRatio = targetRatio / imgAspect; // (w / h) in normalized [0..1] space

      // Fit within available bounds from anchor
      const maxW = handle === 'nw' || handle === 'sw' ? anchorX : 1 - anchorX;
      const maxH = handle === 'nw' || handle === 'ne' ? anchorY : 1 - anchorY;

      if (w / h > normRatio) {
        w = h * normRatio;
      } else {
        h = w / normRatio;
      }

      if (w > maxW) {
        w = maxW;
        h = w / normRatio;
      }
      if (h > maxH) {
        h = maxH;
        w = h * normRatio;
      }

      if (w < minNormW) {
        w = minNormW;
        h = w / normRatio;
      }
      if (h < minNormH) {
        h = minNormH;
        w = h * normRatio;
      }

      x = handle === 'nw' || handle === 'sw' ? anchorX - w : anchorX;
      y = handle === 'nw' || handle === 'ne' ? anchorY - h : anchorY;
    }

    this.crop = {
      x: Math.max(0, Math.min(1 - w, x)),
      y: Math.max(0, Math.min(1 - h, y)),
      w: Math.max(minNormW, Math.min(1, w)),
      h: Math.max(minNormH, Math.min(1, h)),
    };
  }

  private applyPreset(preset: AspectPreset): void {
    this.activePreset = preset;
    this.presetButtons.forEach((btn, id) => {
      const isActive = id === preset;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });

    const presetDef = PRESETS.find((p) => p.id === preset);
    const targetRatio = presetDef?.ratio ?? null;

    if (targetRatio === null) {
      this.crop = { x: 0, y: 0, w: 1, h: 1 };
    } else {
      const imgAspect = this.natW / this.natH;
      const normRatio = targetRatio / imgAspect;
      let w = 1;
      let h = 1 / normRatio;
      if (h > 1) {
        h = 1;
        w = normRatio;
      }
      this.crop = {
        x: (1 - w) * 0.5,
        y: (1 - h) * 0.5,
        w,
        h,
      };
    }

    this.syncCropUI();
  }

  private syncCropUI(): void {
    const leftPct = (this.crop.x * 100).toFixed(3);
    const topPct = (this.crop.y * 100).toFixed(3);
    const widthPct = (this.crop.w * 100).toFixed(3);
    const heightPct = (this.crop.h * 100).toFixed(3);

    this.cropBoxEl.style.left = `${leftPct}%`;
    this.cropBoxEl.style.top = `${topPct}%`;
    this.cropBoxEl.style.width = `${widthPct}%`;
    this.cropBoxEl.style.height = `${heightPct}%`;

    const pxW = Math.max(1, Math.round(this.crop.w * this.natW));
    const pxH = Math.max(1, Math.round(this.crop.h * this.natH));
    this.dimsEl.textContent = `${pxW} × ${pxH}`;
  }

  public getIsOpen(): boolean {
    return this.isOpen;
  }

  public async openForFile(
    file: File,
    queueInfo?: { index: number; total: number }
  ): Promise<ReframeResult | null> {
    let bitmap: ImageBitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch (err) {
      console.error('[ReframeModal] Failed to decode image:', file.name, err);
      return null;
    }

    const previewUrl = URL.createObjectURL(file);
    this.cleanupSource();
    this.sourceBitmap = bitmap;
    this.sourceUrl = previewUrl;
    this.natW = bitmap.width;
    this.natH = bitmap.height;

    this.fileNameEl.textContent = file.name;
    if (queueInfo && queueInfo.total > 1) {
      this.titleQueueEl.textContent = `${queueInfo.index + 1} of ${queueInfo.total}`;
      this.titleQueueEl.hidden = false;
    } else {
      this.titleQueueEl.hidden = true;
    }

    this.previewImgEl.src = previewUrl;
    this.activePreset = 'original';
    this.applyPreset('original');

    this.isOpen = true;
    this.backdrop.classList.add('active');
    this.panel.classList.add('open');
    this.panel.setAttribute('aria-hidden', 'false');

    const continueBtn = this.panel.querySelector('#reframe-continue-btn') as HTMLElement | null;
    window.setTimeout(() => this.focusTrap.activate(continueBtn), 0);

    return new Promise<ReframeResult | null>((resolve) => {
      this.resolver = resolve;
    });
  }

  private async confirm(useFullImage: boolean): Promise<void> {
    if (!this.isOpen || !this.sourceBitmap) return;

    const bitmap = this.sourceBitmap;
    const crop = useFullImage ? { x: 0, y: 0, w: 1, h: 1 } : this.crop;

    const isFull =
      crop.x <= 0.001 &&
      crop.y <= 0.001 &&
      crop.w >= 0.998 &&
      crop.h >= 0.998;

    let result: ReframeResult;

    if (isFull && this.sourceUrl) {
      // Transfer ownership of the decoded bitmap & URL directly
      result = {
        imageBitmap: bitmap,
        previewUrl: this.sourceUrl,
        width: bitmap.width,
        height: bitmap.height,
      };
      this.sourceBitmap = null;
      this.sourceUrl = null;
    } else {
      const sx = Math.max(0, Math.round(crop.x * bitmap.width));
      const sy = Math.max(0, Math.round(crop.y * bitmap.height));
      const sw = Math.max(1, Math.min(bitmap.width - sx, Math.round(crop.w * bitmap.width)));
      const sh = Math.max(1, Math.min(bitmap.height - sy, Math.round(crop.h * bitmap.height)));

      const canvas = document.createElement('canvas');
      canvas.width = sw;
      canvas.height = sh;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, sw, sh);
      }

      const croppedBitmap = await createImageBitmap(canvas);
      const croppedUrl = await new Promise<string>((resolve) => {
        canvas.toBlob(
          (blob) => {
            if (blob) {
              resolve(URL.createObjectURL(blob));
            } else {
              resolve(canvas.toDataURL('image/png'));
            }
          },
          'image/png'
        );
      });

      result = {
        imageBitmap: croppedBitmap,
        previewUrl: croppedUrl,
        width: sw,
        height: sh,
      };
      this.cleanupSource();
    }

    const res = this.resolver;
    this.resolver = null;
    this.closeInternal();
    res?.(result);
  }

  public cancel(): void {
    if (!this.isOpen) return;
    this.cleanupSource();
    const res = this.resolver;
    this.resolver = null;
    this.closeInternal();
    res?.(null);
  }

  private closeInternal(): void {
    this.isOpen = false;
    this.dragMode = null;
    this.backdrop.classList.remove('active');
    this.panel.classList.remove('open');
    this.panel.setAttribute('aria-hidden', 'true');
    this.previewImgEl.removeAttribute('src');
    this.focusTrap.deactivate(true);
  }

  private cleanupSource(): void {
    if (this.sourceBitmap) {
      try {
        this.sourceBitmap.close();
      } catch {
        // ignore
      }
      this.sourceBitmap = null;
    }
    if (this.sourceUrl && this.sourceUrl.startsWith('blob:')) {
      try {
        URL.revokeObjectURL(this.sourceUrl);
      } catch {
        // ignore
      }
      this.sourceUrl = null;
    }
  }
}
