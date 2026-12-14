/**
 * Live Source Panel for Drift
 * Manages on-device Webcam and Video file input, playback/mirror controls,
 * privacy notice, and still-frame freezing.
 */

import { ICONS } from './icons';

export type LiveSourceKind = 'webcam' | 'video';

export interface LiveSourcePanelCallbacks {
  onLiveVideoReady: (video: HTMLVideoElement, kind: LiveSourceKind, mirrored: boolean) => void;
  onLiveSourceClosed: () => void;
  onMirrorChange: (mirrored: boolean) => void;
  onFreezeFrame: (canvas: HTMLCanvasElement) => void;
  onError?: (message: string) => void;
}

type PanelMode =
  | 'closed'
  | 'webcam-prompt'
  | 'webcam-requesting'
  | 'webcam-active'
  | 'webcam-error'
  | 'video-idle'
  | 'video-loading'
  | 'video-active'
  | 'video-error';

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export class LiveSourcePanel {
  private container: HTMLElement;
  private callbacks: LiveSourcePanelCallbacks;

  private mode: PanelMode = 'closed';
  private kind: LiveSourceKind | null = null;
  private mirrored: boolean = true;
  private loop: boolean = true;
  private muted: boolean = true;
  private isPlaying: boolean = false;
  private isScrubbing: boolean = false;

  private errorMessage: string = '';
  private cameraLabel: string = '';
  private fileName: string = '';
  private resolutionText: string = '';

  private videoEl: HTMLVideoElement;
  private fileInput: HTMLInputElement;
  private mediaStream: MediaStream | null = null;
  private objectUrl: string | null = null;
  private hasNotifiedReady: boolean = false;
  private loadRequestId: number = 0;

  // Live DOM refs updated without full re-render
  private previewMountEl: HTMLElement | null = null;
  private scrubInputEl: HTMLInputElement | null = null;
  private timeReadoutEl: HTMLElement | null = null;
  private resolutionEl: HTMLElement | null = null;
  private playPauseBtnEl: HTMLButtonElement | null = null;
  private freezeBtnEl: HTMLButtonElement | null = null;

  constructor(parent: HTMLElement, callbacks: LiveSourcePanelCallbacks) {
    this.callbacks = callbacks;

    this.container = document.createElement('aside');
    this.container.className = 'live-source-panel glassmorphic-panel';
    this.container.setAttribute('role', 'region');
    this.container.setAttribute('aria-label', 'Live video source');
    this.container.setAttribute('aria-hidden', 'true');

    // Prevent canvas orbit/drag from capturing panel interactions
    this.container.addEventListener('pointerdown', (e) => e.stopPropagation());
    this.container.addEventListener('mousedown', (e) => e.stopPropagation());

    // Persistent video element for reliable texture & frame capture
    this.videoEl = document.createElement('video');
    this.videoEl.className = 'live-source-video';
    this.videoEl.playsInline = true;
    this.videoEl.muted = true;
    this.videoEl.loop = true;
    this.videoEl.preload = 'auto';
    this.bindVideoEvents();

    // Hidden video file input
    this.fileInput = document.createElement('input');
    this.fileInput.type = 'file';
    this.fileInput.accept = 'video/*';
    this.fileInput.style.display = 'none';
    this.fileInput.addEventListener('change', () => {
      const file = this.fileInput.files?.[0];
      this.fileInput.value = '';
      if (file) {
        this.loadVideoFile(file);
      }
    });

    parent.appendChild(this.container);
    parent.appendChild(this.fileInput);
  }

  public isOpen(): boolean {
    return this.mode !== 'closed';
  }

  public isActive(): boolean {
    return this.mode === 'webcam-active' || this.mode === 'video-active';
  }

  public getKind(): LiveSourceKind | null {
    return this.kind;
  }

  public getVideoElement(): HTMLVideoElement {
    return this.videoEl;
  }

  public isMirrored(): boolean {
    return this.kind === 'webcam' && this.mirrored;
  }

  /**
   * Opens the webcam permission prompt step.
   */
  public openWebcam(): void {
    this.teardownMedia(true);
    this.kind = 'webcam';
    this.mirrored = true;
    this.errorMessage = '';
    this.cameraLabel = '';
    this.resolutionText = '';
    this.mode = 'webcam-prompt';
    this.showPanel();
    this.render();
  }

  /**
   * Opens the video file flow and optionally triggers the native file picker immediately.
   */
  public openVideoPicker(triggerPicker: boolean = true): void {
    if (this.kind !== 'video' || !this.isActive()) {
      this.teardownMedia(true);
      this.kind = 'video';
      this.mirrored = false;
      this.loop = true;
      this.muted = true;
      this.errorMessage = '';
      this.fileName = '';
      this.resolutionText = '';
      this.mode = 'video-idle';
      this.showPanel();
      this.render();
    }
    if (triggerPicker) {
      this.fileInput.click();
    }
  }

  /**
   * Closes the panel and immediately releases any active camera stream or video URL.
   */
  public close(): void {
    if (this.mode === 'closed') return;
    this.teardownMedia(true);
    this.kind = null;
    this.mode = 'closed';
    this.errorMessage = '';
    this.cameraLabel = '';
    this.fileName = '';
    this.resolutionText = '';
    this.container.classList.remove('is-open');
    this.container.setAttribute('aria-hidden', 'true');
  }

  public handleEscape(): boolean {
    if (this.mode === 'closed') return false;
    this.close();
    return true;
  }

  private showPanel(): void {
    this.container.classList.add('is-open');
    this.container.setAttribute('aria-hidden', 'false');
  }

  private teardownMedia(notifyIfReady: boolean): void {
    this.loadRequestId++;
    const wasReady = this.hasNotifiedReady;
    this.hasNotifiedReady = false;
    this.isPlaying = false;

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch {
          // ignore track stop errors
        }
      });
      this.mediaStream = null;
    }

    try {
      this.videoEl.pause();
    } catch {
      // ignore
    }
    this.videoEl.srcObject = null;
    this.videoEl.removeAttribute('src');
    this.videoEl.load();

    if (this.objectUrl) {
      try {
        URL.revokeObjectURL(this.objectUrl);
      } catch {
        // ignore
      }
      this.objectUrl = null;
    }

    if (notifyIfReady && wasReady) {
      this.callbacks.onLiveSourceClosed();
    }
  }

  private async startWebcam(): Promise<void> {
    if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
      this.mode = 'webcam-error';
      this.errorMessage =
        'Camera access is unavailable in this browser or requires a secure (HTTPS) connection.';
      this.render();
      return;
    }

    const requestId = ++this.loadRequestId;
    this.mode = 'webcam-requesting';
    this.errorMessage = '';
    this.render();

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      // If user closed or switched sources while waiting for permission, stop immediately
      if (requestId !== this.loadRequestId || this.kind !== 'webcam') {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      this.mediaStream = stream;
      const videoTrack = stream.getVideoTracks()[0];
      this.cameraLabel = videoTrack?.label || 'Camera';

      videoTrack?.addEventListener('ended', () => {
        if (this.kind === 'webcam' && this.mode === 'webcam-active') {
          this.teardownMedia(true);
          this.mode = 'webcam-error';
          this.errorMessage = 'Camera disconnected or permission was revoked.';
          this.render();
        }
      });

      this.videoEl.muted = true;
      this.videoEl.loop = false;
      this.videoEl.srcObject = stream;
      await this.videoEl.play();

      if (requestId !== this.loadRequestId || this.kind !== 'webcam') {
        return;
      }

      this.isPlaying = true;
      this.mode = 'webcam-active';
      this.updateResolutionText();
      this.render();

      if (!this.hasNotifiedReady) {
        this.hasNotifiedReady = true;
        this.callbacks.onLiveVideoReady(this.videoEl, 'webcam', this.mirrored);
      }
    } catch (err) {
      if (requestId !== this.loadRequestId) return;
      this.mode = 'webcam-error';
      this.errorMessage = this.formatWebcamError(err);
      this.render();
      this.callbacks.onError?.(this.errorMessage);
    }
  }

  private formatWebcamError(err: unknown): string {
    const name = err instanceof Error ? err.name : '';
    switch (name) {
      case 'NotAllowedError':
      case 'PermissionDeniedError':
        return 'Camera permission was denied. Allow camera access in your browser site settings and try again.';
      case 'NotFoundError':
      case 'DevicesNotFoundError':
        return 'No camera was found on this device. Connect a camera and try again.';
      case 'NotReadableError':
      case 'TrackStartError':
        return 'Camera is busy or in use by another application. Close it elsewhere and try again.';
      case 'OverconstrainedError':
        return 'Your camera does not support the requested video constraints.';
      default:
        return 'Could not start the camera. Check browser permissions and try again.';
    }
  }

  public loadVideoFile(file: File): void {
    if (file.type && !file.type.startsWith('video/')) {
      this.teardownMedia(true);
      this.kind = 'video';
      this.fileName = file.name;
      this.mode = 'video-error';
      this.errorMessage = 'Please select a valid video file (such as MP4 or WebM).';
      this.showPanel();
      this.render();
      return;
    }

    this.teardownMedia(true);
    const requestId = ++this.loadRequestId;
    this.kind = 'video';
    this.mirrored = false;
    this.fileName = file.name;
    this.errorMessage = '';
    this.resolutionText = '';
    this.mode = 'video-loading';
    this.showPanel();
    this.render();

    if (file.type && this.videoEl.canPlayType(file.type) === '') {
      // Some containers (e.g. .mov/.mkv) report empty string yet still decode;
      // we still try loading and catch MediaError in onerror if unsupported.
    }

    const url = URL.createObjectURL(file);
    this.objectUrl = url;
    this.videoEl.srcObject = null;
    this.videoEl.loop = this.loop;
    this.videoEl.muted = this.muted;
    this.videoEl.src = url;
    this.videoEl.load();

    const onCanPlay = () => {
      cleanup();
      if (requestId !== this.loadRequestId || this.kind !== 'video') return;
      this.mode = 'video-active';
      this.updateResolutionText();
      void this.videoEl.play().then(
        () => {
          this.isPlaying = !this.videoEl.paused;
          this.syncPlaybackUI();
        },
        () => {
          this.isPlaying = false;
          this.syncPlaybackUI();
        }
      );
      this.render();
      if (!this.hasNotifiedReady) {
        this.hasNotifiedReady = true;
        this.callbacks.onLiveVideoReady(this.videoEl, 'video', false);
      }
    };

    const onError = () => {
      cleanup();
      if (requestId !== this.loadRequestId || this.kind !== 'video') return;
      this.teardownMedia(false);
      this.mode = 'video-error';
      this.errorMessage = this.formatVideoError();
      this.render();
      this.callbacks.onError?.(this.errorMessage);
    };

    const cleanup = () => {
      this.videoEl.removeEventListener('loadeddata', onCanPlay);
      this.videoEl.removeEventListener('error', onError);
    };

    this.videoEl.addEventListener('loadeddata', onCanPlay);
    this.videoEl.addEventListener('error', onError);
  }

  private formatVideoError(): string {
    const code = this.videoEl.error?.code;
    if (code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
      return 'This video format or codec is not supported by your browser. Try an MP4 (H.264) or WebM file.';
    }
    if (code === MediaError.MEDIA_ERR_DECODE) {
      return 'Could not decode this video file. It may be corrupted or use an unsupported codec.';
    }
    return 'Unable to load this video file. Try an MP4 or WebM file.';
  }

  private bindVideoEvents(): void {
    this.videoEl.addEventListener('loadedmetadata', () => {
      this.updateResolutionText();
      this.syncScrubUI();
      this.syncFreezeButton();
    });

    this.videoEl.addEventListener('resize', () => {
      this.updateResolutionText();
      this.syncFreezeButton();
    });

    this.videoEl.addEventListener('timeupdate', () => {
      this.syncScrubUI();
    });

    this.videoEl.addEventListener('durationchange', () => {
      this.syncScrubUI();
    });

    this.videoEl.addEventListener('play', () => {
      this.isPlaying = true;
      this.syncPlaybackUI();
      this.syncFreezeButton();
    });

    this.videoEl.addEventListener('pause', () => {
      this.isPlaying = false;
      this.syncPlaybackUI();
    });

    this.videoEl.addEventListener('ended', () => {
      if (!this.loop) {
        this.isPlaying = false;
        this.syncPlaybackUI();
      }
      this.syncScrubUI();
    });
  }

  private updateResolutionText(): void {
    const w = this.videoEl.videoWidth;
    const h = this.videoEl.videoHeight;
    this.resolutionText = w > 0 && h > 0 ? `${w}×${h}` : '';
    if (this.resolutionEl) {
      this.resolutionEl.textContent = this.resolutionText;
    }
  }

  private syncScrubUI(): void {
    if (this.kind !== 'video') return;
    const duration = Number.isFinite(this.videoEl.duration) ? this.videoEl.duration : 0;
    const current = Number.isFinite(this.videoEl.currentTime) ? this.videoEl.currentTime : 0;

    if (this.scrubInputEl && !this.isScrubbing) {
      this.scrubInputEl.max = duration > 0 ? String(duration) : '0';
      this.scrubInputEl.value = String(Math.min(current, duration || 0));
      this.scrubInputEl.disabled = duration <= 0;
    }
    if (this.timeReadoutEl) {
      this.timeReadoutEl.textContent = `${formatTime(current)} / ${formatTime(duration)}`;
    }
  }

  private syncPlaybackUI(): void {
    if (!this.playPauseBtnEl) return;
    this.playPauseBtnEl.innerHTML = this.isPlaying ? ICONS.pause : ICONS.play;
    this.playPauseBtnEl.setAttribute('aria-label', this.isPlaying ? 'Pause video' : 'Play video');
    this.playPauseBtnEl.setAttribute('title', this.isPlaying ? 'Pause' : 'Play');
  }

  private syncFreezeButton(): void {
    if (!this.freezeBtnEl) return;
    const ready =
      this.videoEl.readyState >= 2 &&
      this.videoEl.videoWidth > 0 &&
      this.videoEl.videoHeight > 0;
    this.freezeBtnEl.disabled = !ready;
  }

  private togglePlayPause(): void {
    if (this.kind !== 'video' || this.mode !== 'video-active') return;
    if (this.videoEl.paused || this.videoEl.ended) {
      void this.videoEl.play().catch(() => {
        this.isPlaying = false;
        this.syncPlaybackUI();
      });
    } else {
      this.videoEl.pause();
    }
  }

  private toggleMirror(): void {
    this.mirrored = !this.mirrored;
    this.videoEl.classList.toggle('is-mirrored', this.kind === 'webcam' && this.mirrored);
    this.callbacks.onMirrorChange(this.mirrored);
    this.render();
  }

  private toggleLoop(): void {
    this.loop = !this.loop;
    this.videoEl.loop = this.loop;
    this.render();
  }

  private toggleMute(): void {
    this.muted = !this.muted;
    this.videoEl.muted = this.muted;
    this.render();
  }

  private freezeCurrentFrame(): void {
    const w = this.videoEl.videoWidth;
    const h = this.videoEl.videoHeight;
    if (this.videoEl.readyState < 2 || w <= 0 || h <= 0) return;

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (this.kind === 'webcam' && this.mirrored) {
      ctx.save();
      ctx.translate(w, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(this.videoEl, 0, 0, w, h);
      ctx.restore();
    } else {
      ctx.drawImage(this.videoEl, 0, 0, w, h);
    }

    this.callbacks.onFreezeFrame(canvas);
  }

  private render(): void {
    if (this.mode === 'closed') {
      this.container.innerHTML = '';
      return;
    }

    const isWebcam = this.kind === 'webcam';
    const title = isWebcam ? 'Webcam' : 'Video file';
    const showPreview = this.mode === 'webcam-active' || this.mode === 'video-active';

    this.videoEl.classList.toggle('is-mirrored', isWebcam && this.mirrored);

    this.container.innerHTML = `
      <div class="live-source-header">
        <div class="live-source-title-row">
          ${this.mode === 'webcam-active' ? `
            <span class="live-status-pill" aria-live="polite">
              <span class="live-status-dot" aria-hidden="true"></span>
              <span>Live</span>
            </span>
          ` : `
            <span class="live-source-icon" aria-hidden="true">${isWebcam ? ICONS.camera : ICONS.film}</span>
          `}
          <span class="live-source-title">${title}</span>
          ${this.resolutionText ? `<span class="live-source-res">${escapeHtml(this.resolutionText)}</span>` : ''}
        </div>
        <button
          type="button"
          class="live-source-close-btn"
          aria-label="Close live source"
          title="Close"
        >
          ${ICONS.close}
        </button>
      </div>

      ${showPreview ? `
        <div class="live-source-preview" data-preview-mount></div>
      ` : ''}

      ${this.renderBody()}
    `;

    // Re-attach persistent video element into preview mount when active
    this.previewMountEl = this.container.querySelector('[data-preview-mount]');
    if (this.previewMountEl && showPreview) {
      this.previewMountEl.appendChild(this.videoEl);
    }

    this.resolutionEl = this.container.querySelector('.live-source-res');
    this.scrubInputEl = this.container.querySelector('.live-video-scrub');
    this.timeReadoutEl = this.container.querySelector('.live-video-time');
    this.playPauseBtnEl = this.container.querySelector('[data-action="play-pause"]');
    this.freezeBtnEl = this.container.querySelector('[data-action="freeze"]');

    this.bindRenderedEvents();
    this.syncScrubUI();
    this.syncFreezeButton();
  }

  private renderBody(): string {
    switch (this.mode) {
      case 'webcam-prompt':
        return `
          <div class="live-source-body">
            <p class="live-source-desc">
              Use your camera as a live depth-reactive particle source.
            </p>
            <p class="live-privacy-note">
              Enabling will ask for browser camera permission. Everything stays on-device; no frames or video ever leave your browser.
            </p>
            <div class="live-source-actions">
              <button type="button" class="btn btn-primary live-action-btn" data-action="allow-camera">
                ${ICONS.camera}
                <span>Allow camera</span>
              </button>
              <button type="button" class="btn btn-secondary live-action-btn" data-action="cancel">
                <span>Cancel</span>
              </button>
            </div>
          </div>
        `;

      case 'webcam-requesting':
        return `
          <div class="live-source-body">
            <p class="live-source-desc">Requesting camera permission…</p>
            <p class="live-privacy-note">
              Everything stays on-device. No frames or video ever leave your browser.
            </p>
          </div>
        `;

      case 'webcam-error':
        return `
          <div class="live-source-body">
            <div class="live-source-error" role="alert">
              <span class="live-source-error-icon" aria-hidden="true">${ICONS.alert}</span>
              <span>${escapeHtml(this.errorMessage)}</span>
            </div>
            <div class="live-source-actions">
              <button type="button" class="btn btn-primary live-action-btn" data-action="retry-camera">
                ${ICONS.refresh}
                <span>Try again</span>
              </button>
              <button type="button" class="btn btn-secondary live-action-btn" data-action="cancel">
                <span>Close</span>
              </button>
            </div>
          </div>
        `;

      case 'webcam-active':
        return `
          <div class="live-source-body">
            ${this.cameraLabel ? `
              <div class="live-source-meta" title="${escapeHtml(this.cameraLabel)}">
                ${escapeHtml(this.cameraLabel)}
              </div>
            ` : ''}
            <div class="live-source-toolbar">
              <button
                type="button"
                class="live-control-btn ${this.mirrored ? 'active' : ''}"
                data-action="mirror"
                aria-pressed="${this.mirrored}"
                title="Mirror camera horizontally"
              >
                ${ICONS.mirror}
                <span>Mirror</span>
              </button>
              <button
                type="button"
                class="live-control-btn live-freeze-btn"
                data-action="freeze"
                title="Freeze current frame into full-quality still"
              >
                ${ICONS.freeze}
                <span>Freeze frame</span>
              </button>
              <button
                type="button"
                class="live-control-btn"
                data-action="cancel"
                title="Stop camera and release stream"
              >
                ${ICONS.close}
                <span>Stop</span>
              </button>
            </div>
            <p class="live-privacy-note">
              Everything stays on-device.
            </p>
          </div>
        `;

      case 'video-idle':
        return `
          <div class="live-source-body">
            <p class="live-source-desc">
              Choose a local MP4 or WebM video to drive the particle field.
            </p>
            <p class="live-privacy-note">
              Everything stays on-device. No frames or video ever leave your browser.
            </p>
            <div class="live-source-actions">
              <button type="button" class="btn btn-primary live-action-btn" data-action="pick-video">
                ${ICONS.upload}
                <span>Choose video file</span>
              </button>
            </div>
          </div>
        `;

      case 'video-loading':
        return `
          <div class="live-source-body">
            <p class="live-source-desc">Loading ${escapeHtml(this.fileName || 'video')}…</p>
            <p class="live-privacy-note">
              Everything stays on-device.
            </p>
          </div>
        `;

      case 'video-error':
        return `
          <div class="live-source-body">
            <div class="live-source-error" role="alert">
              <span class="live-source-error-icon" aria-hidden="true">${ICONS.alert}</span>
              <span>${escapeHtml(this.errorMessage)}</span>
            </div>
            <div class="live-source-actions">
              <button type="button" class="btn btn-primary live-action-btn" data-action="pick-video">
                ${ICONS.upload}
                <span>Choose another file</span>
              </button>
              <button type="button" class="btn btn-secondary live-action-btn" data-action="cancel">
                <span>Close</span>
              </button>
            </div>
          </div>
        `;

      case 'video-active': {
        const duration = Number.isFinite(this.videoEl.duration) ? this.videoEl.duration : 0;
        const current = Number.isFinite(this.videoEl.currentTime) ? this.videoEl.currentTime : 0;
        return `
          <div class="live-source-body">
            ${this.fileName ? `
              <div class="live-source-meta" title="${escapeHtml(this.fileName)}">
                ${escapeHtml(this.fileName)}
              </div>
            ` : ''}

            <div class="live-video-scrubber-row">
              <button
                type="button"
                class="live-icon-btn"
                data-action="play-pause"
                aria-label="${this.isPlaying ? 'Pause video' : 'Play video'}"
                title="${this.isPlaying ? 'Pause' : 'Play'}"
              >
                ${this.isPlaying ? ICONS.pause : ICONS.play}
              </button>
              <input
                type="range"
                class="live-video-scrub"
                min="0"
                max="${duration > 0 ? duration : 0}"
                step="0.01"
                value="${Math.min(current, duration || 0)}"
                aria-label="Seek video"
              />
              <span class="live-video-time">${formatTime(current)} / ${formatTime(duration)}</span>
            </div>

            <div class="live-source-toolbar">
              <button
                type="button"
                class="live-control-btn ${this.loop ? 'active' : ''}"
                data-action="loop"
                aria-pressed="${this.loop}"
                title="Loop video"
              >
                ${ICONS.loop}
                <span>Loop</span>
              </button>
              <button
                type="button"
                class="live-control-btn ${this.muted ? 'active' : ''}"
                data-action="mute"
                aria-pressed="${this.muted}"
                title="${this.muted ? 'Unmute video' : 'Mute video'}"
              >
                ${this.muted ? ICONS.volumeOff : ICONS.volumeOn}
                <span>${this.muted ? 'Muted' : 'Sound'}</span>
              </button>
              <button
                type="button"
                class="live-control-btn live-freeze-btn"
                data-action="freeze"
                title="Freeze current frame into full-quality still"
              >
                ${ICONS.freeze}
                <span>Freeze</span>
              </button>
            </div>

            <div class="live-source-footer-row">
              <button type="button" class="live-text-btn" data-action="pick-video">
                Change video
              </button>
              <span class="live-privacy-note">Everything stays on-device.</span>
            </div>
          </div>
        `;
      }

      default:
        return '';
    }
  }

  private bindRenderedEvents(): void {
    this.container
      .querySelector('.live-source-close-btn')
      ?.addEventListener('click', () => this.close());

    this.container
      .querySelector('[data-action="cancel"]')
      ?.addEventListener('click', () => this.close());

    this.container
      .querySelector('[data-action="allow-camera"]')
      ?.addEventListener('click', () => void this.startWebcam());

    this.container
      .querySelector('[data-action="retry-camera"]')
      ?.addEventListener('click', () => void this.startWebcam());

    this.container
      .querySelector('[data-action="pick-video"]')
      ?.addEventListener('click', () => this.fileInput.click());

    this.container
      .querySelector('[data-action="mirror"]')
      ?.addEventListener('click', () => this.toggleMirror());

    this.container
      .querySelector('[data-action="play-pause"]')
      ?.addEventListener('click', () => this.togglePlayPause());

    this.container
      .querySelector('[data-action="loop"]')
      ?.addEventListener('click', () => this.toggleLoop());

    this.container
      .querySelector('[data-action="mute"]')
      ?.addEventListener('click', () => this.toggleMute());

    this.container
      .querySelector('[data-action="freeze"]')
      ?.addEventListener('click', () => this.freezeCurrentFrame());

    if (this.scrubInputEl) {
      const startScrub = () => {
        this.isScrubbing = true;
      };
      const endScrub = () => {
        this.isScrubbing = false;
        this.syncScrubUI();
      };
      this.scrubInputEl.addEventListener('pointerdown', startScrub);
      this.scrubInputEl.addEventListener('mousedown', startScrub);
      this.scrubInputEl.addEventListener('touchstart', startScrub, { passive: true });
      this.scrubInputEl.addEventListener('input', () => {
        if (!this.scrubInputEl) return;
        const targetTime = Number(this.scrubInputEl.value);
        if (Number.isFinite(targetTime)) {
          this.videoEl.currentTime = targetTime;
          if (this.timeReadoutEl) {
            const duration = Number.isFinite(this.videoEl.duration) ? this.videoEl.duration : 0;
            this.timeReadoutEl.textContent = `${formatTime(targetTime)} / ${formatTime(duration)}`;
          }
        }
      });
      this.scrubInputEl.addEventListener('change', endScrub);
      this.scrubInputEl.addEventListener('pointerup', endScrub);
      this.scrubInputEl.addEventListener('mouseup', endScrub);
      this.scrubInputEl.addEventListener('touchend', endScrub);
    }
  }
}
