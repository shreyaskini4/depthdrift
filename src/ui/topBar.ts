/**
 * Top Bar and Filmstrip Component for Drift
 * Displays wordmark branding, loading indicator, filmstrip thumbnails, inline image counter, and add action.
 */

import type { ImageItem } from '@/types';
import { ICONS } from './icons';

export interface TopBarOptions {
  onNext: () => void;
  onPrev: () => void;
  onSelect: (index: number) => void;
  onAddImages: () => void;
  onAddWebcam?: () => void;
  onAddVideoFile?: () => void;
  onAddMenuToggle?: (isOpen: boolean) => void;
  onToggleDepthView?: () => void;
}

export class TopBar {
  private container: HTMLElement;
  private options: TopBarOptions;
  private images: ImageItem[] = [];
  private currentIndex: number = -1;
  private isLoading: boolean = false;
  private loadingMessage: string = '';
  private isAddMenuOpen: boolean = false;

  constructor(parent: HTMLElement, options: TopBarOptions) {
    this.options = options;
    this.container = document.createElement('div');
    this.container.className = 'top-bar';

    document.addEventListener('pointerdown', (e) => {
      if (this.isAddMenuOpen && !this.container.contains(e.target as Node)) {
        this.closeAddMenu(false);
      }
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.isAddMenuOpen) {
        e.preventDefault();
        e.stopPropagation();
        this.closeAddMenu(true);
      }
    });

    this.render();
    parent.appendChild(this.container);
  }

  public getIsAddMenuOpen(): boolean {
    return this.isAddMenuOpen;
  }

  public closeAddMenu(returnFocus: boolean = false): void {
    if (!this.isAddMenuOpen) return;
    this.isAddMenuOpen = false;
    this.render();
    this.options.onAddMenuToggle?.(false);
    if (returnFocus) {
      (this.container.querySelector('.btn-add-images') as HTMLButtonElement | null)?.focus();
    }
  }

  /**
   * Retained for API compatibility with UIManager.
   * Model/provider status is displayed in Settings > About and ?debug telemetry.
   */
  public setPipelineProvider(_provider: string): void {
    // No-op: developer telemetry removed from main top bar
  }

  /**
   * Retained for API compatibility with UIManager.
   * Model/provider status is displayed in Settings > About and ?debug telemetry.
   */
  public setDepthMode(_mode: 'MODEL' | 'HEURISTIC', _provider?: string): void {
    // No-op: developer telemetry removed from main top bar
  }

  /**
   * Retained for API compatibility with UIManager telemetry stream.
   * Realtime telemetry is rendered in TelemetryBadge / debug readout.
   */
  public setDpr(_dpr: number): void {
    // No-op: telemetry pills removed from top bar
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  public update(images: ImageItem[], currentIndex: number, isLoading: boolean, loadingMessage = ''): void {
    this.images = images;
    this.currentIndex = currentIndex;
    this.isLoading = isLoading;
    this.loadingMessage = loadingMessage;
    this.render();
  }

  public render(): void {
    const hasImages = this.images.length > 0;
    const current = hasImages && this.currentIndex >= 0 && this.currentIndex < this.images.length
      ? this.images[this.currentIndex]
      : null;

    const countText = hasImages
      ? `${this.currentIndex + 1} / ${this.images.length}`
      : '0 / 0';

    const displayName = this.escapeHtml(current ? current.fileName : 'No images loaded');
    const loadingText = this.escapeHtml(this.loadingMessage || 'Processing...');

    this.container.innerHTML = `
      <!-- Left cluster: Wordmark ("Drift" and "浮流") & Loading indicator -->
      <div class="top-bar-left">
        <div class="app-branding" aria-label="Drift">
          <span class="app-branding-title">Drift</span>
          <span class="app-branding-sub" lang="zh-Hant" aria-hidden="true">浮流</span>
        </div>

        ${this.isLoading ? `
          <div 
            class="top-bar-loading-pill" 
            role="status" 
            aria-live="polite" 
            title="${loadingText}"
          >
            <div class="pulse-dot" aria-hidden="true"></div>
            <span class="loading-label">${loadingText}</span>
          </div>
        ` : ''}
      </div>

      <!-- Right cluster: Filmstrip thumbnails, inline nowrap image counter, and Add button -->
      <div class="top-bar-right">
        <div class="filmstrip-thumbnails carousel-thumbnails" role="tablist" aria-label="Loaded images">
          ${this.images.map((img, idx) => {
            const isActive = idx === this.currentIndex;
            const isProcessing = img.status === 'processing';
            const safeName = this.escapeHtml(img.fileName);
            return `
              <button 
                type="button"
                class="thumb-pill ${isActive ? 'active' : ''} ${isProcessing ? 'processing' : ''}" 
                data-index="${idx}"
                role="tab"
                aria-selected="${isActive}"
                aria-label="Image ${idx + 1}: ${safeName}"
                title="${safeName}"
              >
                ${img.previewUrl ? `<img src="${this.escapeHtml(img.previewUrl)}" alt="${safeName}" class="thumb-img" />` : ''}
                <span class="thumb-number">${idx + 1}</span>
                ${isProcessing ? '<div class="thumb-spinner" aria-hidden="true"></div>' : ''}
              </button>
            `;
          }).join('')}
        </div>

        <span class="image-counter" ${hasImages ? '' : 'style="display: none;"'} title="${displayName}">${countText}</span>

        <div class="add-menu-wrapper">
          <button 
            type="button" 
            class="top-bar-btn btn-add-images ${this.isAddMenuOpen ? 'active' : ''}" 
            aria-label="Add source" 
            aria-haspopup="menu"
            aria-expanded="${this.isAddMenuOpen}"
            title="Add images, webcam, or video"
          >
            ${ICONS.plus}
            <span class="btn-text">Add</span>
          </button>

          <div 
            class="add-menu-popover glassmorphic-panel ${this.isAddMenuOpen ? 'is-open' : ''}" 
            role="menu" 
            aria-label="Add media source"
          >
            <button type="button" class="add-menu-item" role="menuitem" data-add-action="images">
              ${ICONS.sparkles}
              <span>Images</span>
            </button>
            <button type="button" class="add-menu-item" role="menuitem" data-add-action="webcam">
              ${ICONS.camera}
              <span>Webcam</span>
            </button>
            <button type="button" class="add-menu-item" role="menuitem" data-add-action="video">
              ${ICONS.film}
              <span>Video file</span>
            </button>
          </div>
        </div>
      </div>
    `;

    // Bind event handlers
    const addBtn = this.container.querySelector('.btn-add-images');
    addBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.isAddMenuOpen = !this.isAddMenuOpen;
      this.render();
      this.options.onAddMenuToggle?.(this.isAddMenuOpen);
    });

    const addMenu = this.container.querySelector('.add-menu-popover');
    addMenu?.addEventListener('pointerdown', (e) => e.stopPropagation());

    this.container.querySelectorAll('.add-menu-item').forEach((item) => {
      item.addEventListener('click', () => {
        const action = item.getAttribute('data-add-action');
        this.closeAddMenu(false);
        if (action === 'images') {
          this.options.onAddImages();
        } else if (action === 'webcam') {
          this.options.onAddWebcam?.();
        } else if (action === 'video') {
          this.options.onAddVideoFile?.();
        }
      });
    });

    const thumbPills = this.container.querySelectorAll('.thumb-pill');
    thumbPills.forEach((pill) => {
      pill.addEventListener('click', () => {
        const idx = parseInt(pill.getAttribute('data-index') || '0', 10);
        this.options.onSelect(idx);
      });
    });
  }
}
