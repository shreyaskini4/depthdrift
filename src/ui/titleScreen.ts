/**
 * Title Screen and Drop Zone for Drift
 * Minimalist opening overlay and drag-and-drop ingestion interface.
 */

import { ICONS } from './icons';

export interface TitleScreenOptions {
  onFilesSelected: (files: File[]) => void;
  onDemoArtRequested: () => void;
  onWebcamRequested?: () => void;
  onVideoFileRequested?: () => void;
  onClose?: () => void;
  onError?: (message: string) => void;
}

export class TitleScreen {
  private container: HTMLElement;
  private options: TitleScreenOptions;
  private fileInput: HTMLInputElement;
  private isVisible: boolean = true;
  private isDragOver: boolean = false;
  private hasExistingImages: boolean = false;

  constructor(parent: HTMLElement, options: TitleScreenOptions) {
    this.options = options;

    this.container = document.createElement('div');
    this.container.className = 'title-screen';
    this.container.setAttribute('role', 'region');
    this.container.setAttribute('aria-label', 'Add images to Drift');

    // Hidden file input
    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = 'image/*';
    this.fileInput.multiple = true;
    this.fileInput.className = 'visually-hidden-file-input';
    this.fileInput.style.display = 'none';

    this.fileInput.addEventListener('change', (e) => {
      const target = e.target as HTMLInputElement;
      if (target.files && target.files.length > 0) {
        this.handleFiles(Array.from(target.files));
        target.value = ''; // Reset for re-selection
      }
    });

    this.render();
    this.setupDragAndDrop();
    this.setupClipboardPaste();
    parent.appendChild(this.container);
    parent.appendChild(this.fileInput);
  }

  public setHasExistingImages(hasImages: boolean): void {
    this.hasExistingImages = hasImages;
    this.render();
  }

  public show(): void {
    this.isVisible = true;
    this.container.classList.remove('hidden');
    this.container.classList.add('visible');
  }

  public hide(): void {
    this.isVisible = false;
    this.container.classList.remove('visible');
    this.container.classList.add('hidden');
  }

  public isOpen(): boolean {
    return this.isVisible;
  }

  private handleFiles(files: File[]): void {
    const valid = files.filter((f) => f.type.startsWith('image/'));
    if (valid.length === 0) return;
    // Enforce max 4 images
    const limited = valid.slice(0, 4);
    this.options.onFilesSelected(limited);
  }

  private setupDragAndDrop(): void {
    // Window-wide drag and drop detection
    window.addEventListener('dragover', (e: DragEvent) => {
      e.preventDefault();
      if (!this.isDragOver) {
        this.isDragOver = true;
        this.container.classList.add('drag-active');
      }
    });

    window.addEventListener('dragleave', (e: DragEvent) => {
      // Check if left the window
      if (e.clientX <= 0 || e.clientY <= 0 || e.clientX >= window.innerWidth || e.clientY >= window.innerHeight) {
        this.isDragOver = false;
        this.container.classList.remove('drag-active');
      }
    });

    window.addEventListener('drop', (e: DragEvent) => {
      e.preventDefault();
      this.isDragOver = false;
      this.container.classList.remove('drag-active');

      if (!e.dataTransfer) return;

      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
        this.handleFiles(Array.from(e.dataTransfer.files));
        return;
      }

      const urls = this.extractImageUrlsFromDataTransfer(e.dataTransfer);
      if (urls.length > 0) {
        void this.handleDroppedUrls(urls.slice(0, 4));
      }
    });
  }

  private setupClipboardPaste(): void {
    window.addEventListener('paste', (e: ClipboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target?.isContentEditable
      ) {
        return;
      }

      const clipboard = e.clipboardData;
      if (!clipboard) return;

      const pastedFiles: File[] = [];
      if (clipboard.files && clipboard.files.length > 0) {
        for (const file of Array.from(clipboard.files)) {
          if (file.type.startsWith('image/')) {
            pastedFiles.push(file);
          }
        }
      } else if (clipboard.items && clipboard.items.length > 0) {
        for (const item of Array.from(clipboard.items)) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            const f = item.getAsFile();
            if (f) pastedFiles.push(f);
          }
        }
      }

      if (pastedFiles.length > 0) {
        e.preventDefault();
        this.handleFiles(pastedFiles.slice(0, 4));
      }
    });
  }

  private extractImageUrlsFromDataTransfer(dt: DataTransfer): string[] {
    const urls: string[] = [];

    const uriList = dt.getData('text/uri-list');
    if (uriList) {
      for (const rawLine of uriList.split(/\r?\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith('#')) continue;
        if (/^(https?:|data:image\/|blob:)/i.test(line)) {
          urls.push(line);
        }
      }
    }

    if (urls.length === 0) {
      const html = dt.getData('text/html');
      if (html) {
        try {
          const doc = new DOMParser().parseFromString(html, 'text/html');
          const imgs = doc.querySelectorAll('img[src]');
          imgs.forEach((img) => {
            const src = img.getAttribute('src')?.trim();
            if (src && /^(https?:|data:image\/|blob:)/i.test(src)) {
              urls.push(src);
            }
          });
        } catch {
          // ignore malformed HTML
        }
      }
    }

    return urls;
  }

  private async handleDroppedUrls(urls: string[]): Promise<void> {
    const loaded: File[] = [];
    let blockedByCors = false;

    for (const url of urls) {
      try {
        const file = await this.loadCrossOriginImageAsFile(url);
        if (file) loaded.push(file);
      } catch {
        blockedByCors = true;
      }
    }

    if (loaded.length > 0) {
      this.handleFiles(loaded);
    } else if (blockedByCors) {
      this.options.onError?.(
        'This image is protected by the source site. Save it to your device and drop the file instead.'
      );
    }
  }

  private async loadCrossOriginImageAsFile(url: string): Promise<File> {
    const nameFromUrl = (() => {
      try {
        const u = new URL(url, window.location.href);
        const base = u.pathname.split('/').pop() || 'dropped-image.png';
        return base.includes('.') ? base : `${base}.png`;
      } catch {
        return 'dropped-image.png';
      }
    })();

    // 1. Try CORS fetch first
    try {
      const res = await fetch(url, { mode: 'cors' });
      if (res.ok) {
        const blob = await res.blob();
        if (blob.type.startsWith('image/') || blob.size > 0) {
          return new File([blob], nameFromUrl, { type: blob.type || 'image/png' });
        }
      }
    } catch {
      // Fall through to Image + crossOrigin='anonymous' check
    }

    // 2. Fallback: load via HTMLImageElement with crossOrigin = 'anonymous'
    return new Promise<File>((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth || img.width;
          canvas.height = img.naturalHeight || img.height;
          const ctx = canvas.getContext('2d');
          if (!ctx) {
            reject(new Error('Canvas context unavailable'));
            return;
          }
          ctx.drawImage(img, 0, 0);
          // Reading pixels verifies the canvas is not tainted by CORS
          ctx.getImageData(0, 0, 1, 1);
          canvas.toBlob((blob) => {
            if (blob) {
              resolve(new File([blob], nameFromUrl, { type: 'image/png' }));
            } else {
              reject(new Error('Failed to encode dropped image'));
            }
          }, 'image/png');
        } catch {
          reject(new Error('CORS_TAINTED'));
        }
      };
      img.onerror = () => reject(new Error('CORS_LOAD_FAILED'));
      img.src = url;
    });
  }

  public render(): void {
    this.container.innerHTML = `
      <div class="title-screen-inner">
        ${this.hasExistingImages ? `
          <button class="title-close-btn" aria-label="Close" title="Return to canvas">
            ${ICONS.close}
          </button>
        ` : ''}

        <div class="brand-header">
          <h1 class="brand-title">
            <span>Drift</span>
            <span class="brand-title-zh" lang="zh-Hant">浮流</span>
          </h1>
        </div>

        <div class="drop-zone" id="drop-zone" tabindex="0" role="button" aria-label="Drop up to four images or browse">
          <div class="drop-zone-content">
            <div class="drop-zone-icon">
              ${ICONS.upload}
            </div>
            <div class="drop-zone-text-primary">Drop up to four images</div>
          </div>
        </div>

        <div class="title-action-buttons">
          <button class="btn btn-primary" id="btn-add-pictures">
            ${ICONS.plus}
            <span>Add images</span>
          </button>

          <button class="btn btn-secondary" id="btn-try-demo">
            ${ICONS.sparkles}
            <span>Load demo artwork</span>
          </button>

          <button class="btn btn-secondary" id="btn-start-webcam">
            ${ICONS.camera}
            <span>Webcam</span>
          </button>

          <button class="btn btn-secondary" id="btn-open-video">
            ${ICONS.film}
            <span>Video file</span>
          </button>
        </div>

        <div class="title-footer-hint">
          <span>Runs locally on your device</span>
        </div>
      </div>
    `;

    // Bind local click events
    const dropZone = this.container.querySelector('#drop-zone');
    dropZone?.addEventListener('click', () => {
      this.fileInput.click();
    });
    dropZone?.addEventListener('keydown', (e: Event) => {
      const keyEvent = e as KeyboardEvent;
      if (keyEvent.key === 'Enter' || keyEvent.key === ' ') {
        keyEvent.preventDefault();
        this.fileInput.click();
      }
    });

    const addBtn = this.container.querySelector('#btn-add-pictures');
    addBtn?.addEventListener('click', () => {
      this.fileInput.click();
    });

    const demoBtn = this.container.querySelector('#btn-try-demo');
    demoBtn?.addEventListener('click', () => {
      this.options.onDemoArtRequested();
    });

    const webcamBtn = this.container.querySelector('#btn-start-webcam');
    webcamBtn?.addEventListener('click', () => {
      this.options.onWebcamRequested?.();
    });

    const videoBtn = this.container.querySelector('#btn-open-video');
    videoBtn?.addEventListener('click', () => {
      this.options.onVideoFileRequested?.();
    });

    const closeBtn = this.container.querySelector('.title-close-btn');
    closeBtn?.addEventListener('click', () => {
      if (this.options.onClose) {
        this.options.onClose();
      } else {
        this.hide();
      }
    });
  }
}
