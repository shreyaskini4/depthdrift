/**
 * Audio Popover Panel for Drift
 * Controls on-device WebAudio reactivity: source (Off / Mic / Audio file),
 * sensitivity, frequency band mappings, and live level meter.
 */

import type { AudioEngineState } from '@/audio';
import type { AudioFrameData, AudioMappings, AudioSourceType } from '@/types';
import { ICONS } from './icons';

export interface AudioPanelOptions {
  getState: () => AudioEngineState;
  onSelectSource: (source: AudioSourceType) => void;
  onSelectFile: (file: File) => void;
  onTogglePlayPause: () => void;
  onSensitivityChange: (value: number) => void;
  onMappingToggle: (band: keyof AudioMappings) => void;
  onToggleChange?: (isOpen: boolean) => void;
  getTriggerButton?: () => HTMLButtonElement | null;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SOURCE_OPTIONS: { value: AudioSourceType; label: string }[] = [
  { value: 'off', label: 'Off' },
  { value: 'mic', label: 'Mic' },
  { value: 'file', label: 'Audio file' },
];

const MAPPING_OPTIONS: { key: keyof AudioMappings; label: string }[] = [
  { key: 'bass', label: 'Bass → Intensity & burst' },
  { key: 'mid', label: 'Mid → Noise strength' },
  { key: 'treble', label: 'Treble → Sparkle' },
];

export class AudioPanel {
  private el: HTMLElement;
  private options: AudioPanelOptions;
  private isOpen = false;

  private bassBarEl: HTMLElement | null = null;
  private midBarEl: HTMLElement | null = null;
  private trebleBarEl: HTMLElement | null = null;
  private beatPipEl: HTMLElement | null = null;

  constructor(parent: HTMLElement, options: AudioPanelOptions) {
    this.options = options;

    this.el = document.createElement('div');
    this.el.className = 'audio-popover glassmorphic-panel';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Audio Reactive Controls');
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
    if (this.isOpen) {
      this.render();
    }
  }

  public updateMeter(frame: AudioFrameData): void {
    if (!this.isOpen) return;
    if (this.bassBarEl) {
      this.bassBarEl.style.transform = `scaleX(${Math.max(0, Math.min(1, frame.bass))})`;
    }
    if (this.midBarEl) {
      this.midBarEl.style.transform = `scaleX(${Math.max(0, Math.min(1, frame.mid))})`;
    }
    if (this.trebleBarEl) {
      this.trebleBarEl.style.transform = `scaleX(${Math.max(0, Math.min(1, frame.treble))})`;
    }
    if (this.beatPipEl) {
      this.beatPipEl.classList.toggle('is-beat', frame.beat > 0.25);
      this.beatPipEl.style.opacity = String(0.2 + frame.beat * 0.8);
    }
  }

  private render(): void {
    const state = this.options.getState();

    this.el.innerHTML = `
      <div class="popover-header">
        <span class="popover-title">Audio</span>
        <button type="button" class="popover-close-btn audio-close-btn" aria-label="Close Audio Popover" title="Close">
          ${ICONS.close}
        </button>
      </div>

      <div class="audio-section">
        <div class="audio-section-label">Source</div>
        <div class="audio-source-segmented" role="radiogroup" aria-label="Audio source">
          ${SOURCE_OPTIONS.map((opt) => {
            const active = state.source === opt.value;
            return `
              <button
                type="button"
                class="audio-source-btn ${active ? 'active' : ''}"
                data-source="${opt.value}"
                role="radio"
                aria-checked="${active ? 'true' : 'false'}"
              >
                ${opt.label}
              </button>
            `;
          }).join('')}
        </div>
        <p class="audio-source-hint">
          ${
            state.source === 'mic'
              ? 'Microphone active — select Off to stop mic.'
              : 'Selecting Mic will ask for browser microphone permission.'
          }
        </p>
      </div>

      ${
        state.source === 'file'
          ? `
        <div class="audio-section audio-file-box">
          <div class="audio-file-row">
            <label class="audio-file-picker-btn" tabindex="0">
              <span>${state.fileName ? 'Replace file' : 'Choose audio file'}</span>
              <input type="file" accept="audio/*" class="audio-file-input" />
            </label>
            ${
              state.fileName
                ? `
              <button
                type="button"
                class="audio-play-btn"
                data-action="toggle-play"
                aria-label="${state.isPlaying ? 'Pause audio' : 'Play audio'}"
                title="${state.isPlaying ? 'Pause' : 'Play'}"
              >
                ${state.isPlaying ? ICONS.pause : ICONS.play}
              </button>
            `
                : ''
            }
          </div>
          <div class="audio-file-name" title="${escapeHtml(state.fileName || 'Drop an audio file here')}">
            ${state.fileName ? escapeHtml(state.fileName) : 'Drop an MP3, WAV, or OGG file here'}
          </div>
        </div>
      `
          : ''
      }

      ${
        state.error
          ? `
        <div class="audio-error-notice" role="alert">
          <span class="audio-error-icon">${ICONS.alert}</span>
          <span>${escapeHtml(state.error)}</span>
        </div>
      `
          : ''
      }

      <div class="audio-section">
        <div class="audio-slider-header">
          <label class="audio-section-label" for="audio-sensitivity-slider">Sensitivity</label>
          <span class="audio-sensitivity-val" id="audio-sensitivity-val">${state.sensitivity.toFixed(2)}×</span>
        </div>
        <input
          type="range"
          id="audio-sensitivity-slider"
          class="range-slider audio-sensitivity-slider"
          min="0.2"
          max="3.0"
          step="0.05"
          value="${state.sensitivity}"
          aria-label="Audio sensitivity"
        />
      </div>

      <div class="audio-section">
        <div class="audio-section-label">Mappings</div>
        <div class="audio-mappings-list" role="group" aria-label="Audio band mappings">
          ${MAPPING_OPTIONS.map((m) => {
            const on = state.mappings[m.key];
            return `
              <button
                type="button"
                class="audio-mapping-row ${on ? 'active' : ''}"
                data-mapping="${m.key}"
                role="switch"
                aria-checked="${on ? 'true' : 'false'}"
              >
                <span class="audio-mapping-label">${m.label}</span>
                <span class="audio-switch-track" aria-hidden="true">
                  <span class="audio-switch-thumb"></span>
                </span>
              </button>
            `;
          }).join('')}
        </div>
      </div>

      <div class="audio-section audio-meter-section">
        <div class="audio-meter-header">
          <span class="audio-section-label">Levels</span>
          <span class="audio-beat-indicator">
            <span class="audio-beat-pip" aria-hidden="true"></span>
            <span>Beat</span>
          </span>
        </div>
        <div class="audio-meter-bars">
          <div class="audio-meter-row">
            <span class="audio-meter-name">Bass</span>
            <div class="audio-meter-track"><div class="audio-meter-fill" data-band="bass"></div></div>
          </div>
          <div class="audio-meter-row">
            <span class="audio-meter-name">Mid</span>
            <div class="audio-meter-track"><div class="audio-meter-fill" data-band="mid"></div></div>
          </div>
          <div class="audio-meter-row">
            <span class="audio-meter-name">Treble</span>
            <div class="audio-meter-track"><div class="audio-meter-fill" data-band="treble"></div></div>
          </div>
        </div>
      </div>
    `;

    this.bassBarEl = this.el.querySelector('.audio-meter-fill[data-band="bass"]');
    this.midBarEl = this.el.querySelector('.audio-meter-fill[data-band="mid"]');
    this.trebleBarEl = this.el.querySelector('.audio-meter-fill[data-band="treble"]');
    this.beatPipEl = this.el.querySelector('.audio-beat-pip');

    this.bindEvents();
  }

  private bindEvents(): void {
    const closeBtn = this.el.querySelector<HTMLButtonElement>('.audio-close-btn');
    closeBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.close(true);
    });

    const sourceBtns = this.el.querySelectorAll<HTMLButtonElement>('.audio-source-btn');
    sourceBtns.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const src = btn.dataset.source as AudioSourceType | undefined;
        if (src) {
          this.options.onSelectSource(src);
        }
      });
    });

    const fileInput = this.el.querySelector<HTMLInputElement>('.audio-file-input');
    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (file) {
        this.options.onSelectFile(file);
      }
    });

    const fileBox = this.el.querySelector<HTMLElement>('.audio-file-box');
    if (fileBox) {
      fileBox.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        fileBox.classList.add('is-dragover');
      });
      fileBox.addEventListener('dragleave', () => {
        fileBox.classList.remove('is-dragover');
      });
      fileBox.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        fileBox.classList.remove('is-dragover');
        const file = e.dataTransfer?.files?.[0];
        if (file && file.type.startsWith('audio/')) {
          this.options.onSelectFile(file);
        }
      });
    }

    const playBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-play"]');
    playBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      this.options.onTogglePlayPause();
    });

    const slider = this.el.querySelector<HTMLInputElement>('#audio-sensitivity-slider');
    const valEl = this.el.querySelector<HTMLElement>('#audio-sensitivity-val');
    slider?.addEventListener('input', () => {
      const v = Number(slider.value);
      if (valEl) {
        valEl.textContent = `${v.toFixed(2)}×`;
      }
      this.options.onSensitivityChange(v);
    });

    const mappingBtns = this.el.querySelectorAll<HTMLButtonElement>('.audio-mapping-row');
    mappingBtns.forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const band = btn.dataset.mapping as keyof AudioMappings | undefined;
        if (band) {
          this.options.onMappingToggle(band);
        }
      });
    });
  }

  public dispose(): void {
    this.el.remove();
  }
}
