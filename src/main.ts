/**
 * Drift - Generative Particle Depth Canvas
 * Main Application Orchestrator and Render Loop
 */

import './style.css';
import { AudioEngine } from './audio';
import {
  classifyModelError,
  createDepthEstimator,
  createSyntheticDepth,
  detectBrowserBackendCapability,
  modelState,
  RealtimeDepthLoop,
} from './depth';
import { createParticleEngine, getDeviceCapabilities } from './engine';
import { exportSnapshot, VideoRecorder } from './export';
import { OverlayRendererImpl } from './overlays';
import type {
  AppState,
  ColorMode,
  DepthProgressEvent,
  ImageItem,
  Look,
  ModeName,
  OverlayName,
  ParticleSettings,
} from './types';
import {
  decodeLookFromHash,
  GestureController,
  type LiveSourceKind,
  loadCurrentSettingsLook,
  prefersReducedMotion,
  type PresetSettings,
  renderUnsupportedGraphicsFallback,
  saveCurrentSettingsLook,
  TiltController,
  UIManager,
} from './ui';
import { saveTiltPreference } from './ui/sections/tiltSection';

const deviceCapabilities = getDeviceCapabilities();
const reducedMotion = prefersReducedMotion();

export const DEFAULT_SETTINGS: ParticleSettings = {
  particleCount: deviceCapabilities.recommendedParticleCount,
  pointSize: 1.0,
  depthScale: 0.3,
  intensity: 1.35,
  quality: deviceCapabilities.recommendedQuality,
  noiseSpeed: reducedMotion ? 0.15 : 0.6,
  noiseFrequency: 1.2,
  noiseStrength: reducedMotion ? 0.25 : 0.8,
  splashStrength: reducedMotion ? 0.6 : 1.5,
  mode: 'DRIFT',
  colorMode: 'TRUE',
  overlays: {
    active: {
      LINKS: false,
      TRACKERS: true,
      SCAN: false,
      TRAILS: false,
      MARKS: true,
      DRAW: false,
    },
    lineWeight: 1.0,
    trackerDensity: 0.5,
    linkDistanceThreshold: 0.05,
    scanSpeed: 1.0,
    trailFade: 0.15,
    cropMarks: true,
  },
  adaptiveFPS: true,
  depth: {
    gamma: 1,
    contrast: 1,
    nearClip: 0,
    farClip: 1,
    invert: false,
    edgeSmooth: 0.4,
  },
  dof: {
    amount: 0,
    focus: 0.5,
    range: 0.12,
  },
  bloom: {
    enabled: false,
    strength: 0.6,
    threshold: 0.6,
  },
  grade: {
    mix: 0,
    a: '#050506',
    b: '#808080',
    c: '#ffffff',
  },
  tiltToLook: false,
  modelId: 'v2-small',
  centerOnContent: true,
};

const MODE_MAP: Record<string, ModeName> = {
  '1': 'DRIFT',
  '2': 'SPLASH',
  '3': 'GATHER',
  '4': 'DEPTH',
  '5': 'TRAVEL',
  '6': 'SWARM',
  '7': 'MELT',
};

function disposeImageItem(item: ImageItem): void {
  try {
    if (item.imageBitmap && typeof item.imageBitmap.close === 'function') {
      item.imageBitmap.close();
    }
  } catch {
    // ignore
  }
  try {
    if (item.previewUrl && item.previewUrl.startsWith('blob:')) {
      URL.revokeObjectURL(item.previewUrl);
    }
  } catch {
    // ignore
  }
}

declare global {
  interface Window {
    driftEngine?: ReturnType<typeof createParticleEngine>;
    __driftApp?: DriftApp;
  }
}

class DriftApp {
  private state: AppState = {
    images: [],
    currentIndex: -1,
    settings: {
      ...DEFAULT_SETTINGS,
      overlays: { ...DEFAULT_SETTINGS.overlays, active: { ...DEFAULT_SETTINGS.overlays.active } },
      debug: typeof window !== 'undefined' && window.location.search.includes('debug'),
    },
    isLoading: false,
    loadingMessage: '',
    loadingProgress: 0,
    error: null,
    drawerOpen: false,
    creditsOpen: false,
  };

  private particleCanvas!: HTMLCanvasElement;
  private overlayCanvas!: HTMLCanvasElement;

  private depthEstimator = createDepthEstimator();
  private particleEngine!: ReturnType<typeof createParticleEngine>;
  private overlayRenderer!: OverlayRendererImpl;
  private videoRecorder!: VideoRecorder;
  private audioEngine: AudioEngine = new AudioEngine();
  private uiManager!: UIManager;
  private gestureController!: GestureController;
  private tiltController!: TiltController;

  private animationFrameId: number | null = null;
  private useProceduralFallbackOnly: boolean = false;
  private clickToFocusActive: boolean = false;
  private isApplyingPreset: boolean = false;
  private canvasResizeObserver: ResizeObserver | null = null;
  private settingsSaveTimer: number | null = null;
  private unsubscribeEngineChange: (() => void) | null = null;
  private unsubscribeAudioChange: (() => void) | null = null;
  private realtimeDepthLoop: RealtimeDepthLoop | null = null;
  private savedParticleCountBeforeLive: number | null = null;
  private liveDepthHz: number | null = null;
  private liveDepthMode: 'model' | 'heuristic' | undefined = undefined;

  constructor() {
    this.particleCanvas = document.getElementById('particle-canvas') as HTMLCanvasElement;
    this.overlayCanvas = document.getElementById('overlay-canvas') as HTMLCanvasElement;

    if (!this.particleCanvas || !this.overlayCanvas) {
      throw new Error('[Drift] Canvas elements not found in DOM.');
    }

    if (!deviceCapabilities.supported) {
      renderUnsupportedGraphicsFallback(deviceCapabilities);
      return;
    }

    // Initialize particle engine and overlay renderer once with the DOM canvas elements
    try {
      this.particleEngine = createParticleEngine(this.particleCanvas, this.state.settings);
    } catch (err) {
      renderUnsupportedGraphicsFallback(
        deviceCapabilities,
        err instanceof Error ? err.message : undefined
      );
      return;
    }
    window.driftEngine = this.particleEngine;
    window.__driftApp = this;
    this.overlayRenderer = new OverlayRendererImpl(this.overlayCanvas);

    // Restore saved settings from localStorage (unless #look= hash overrides below)
    const hasLookHash = typeof window !== 'undefined' && window.location.hash.includes('look=');
    if (!hasLookHash) {
      const savedLook = loadCurrentSettingsLook();
      if (savedLook) {
        this.particleEngine.applyLook(savedLook, { animate: false });
        this.state.settings = this.particleEngine.getSettings();
      }
    }

    // Initialize Video Recorder
    this.videoRecorder = new VideoRecorder({
      particleCanvas: this.particleCanvas,
      overlayCanvas: this.overlayCanvas,
      getColorMode: () => this.state.settings.colorMode,
      getAudioStream: () => this.audioEngine.getAudioStream(),
      fps: 60,
      maxDurationSeconds: 60,
      onStatusChange: (status) => {
        if (status === 'recording') {
          this.uiManager.setRecordingState(true, '00:00');
        } else if (status === 'processing') {
          this.uiManager.setRecordingState(true, 'SAVING');
        } else {
          this.uiManager.setRecordingState(false);
        }
      },
      onTimeUpdate: (_sec, formatted) => {
        this.uiManager.setRecordingState(true, formatted);
      },
      onError: (err) => {
        console.error('[Drift Video] Recording error:', err);
        this.uiManager.setRecordingState(false);
      },
    });

    // Initialize UI Manager
    this.uiManager = new UIManager(this.state, {
      onModeChange: (mode) => this.setMode(mode),
      onColorModeChange: (colorMode) => this.setColorMode(colorMode),
      onOverlayToggle: (overlay) => this.toggleOverlay(overlay),
      onSettingsChange: (settings) => this.updateSettings(settings),
      onImagesAdded: (files, options) => this.addImages(files, options),
      onSelectImage: (index) => this.selectImage(index),
      onNextImage: () => this.nextImage(),
      onPrevImage: () => this.prevImage(),
      onExport: () => this.exportSnapshot(),
      onToggleRecordVideo: () => this.toggleRecordVideo(),
      onResetDefaults: () => this.resetSettings(),
      onRetryModel: () => this.initDepthModel(),
      onUseProceduralFallback: () => this.enableProceduralFallback(),
      onToggleDepthView: () => this.toggleDepthDebugView(),
      onToggleHandTool: () => this.gestureController.toggleHandTool(),
      onTogglePause: () => this.togglePauseParticles(),
      onZoomIn: () => this.particleEngine.zoomAt(1.25, 0, 0),
      onZoomOut: () => this.particleEngine.zoomAt(0.8, 0, 0),
      onZoomReset: () => this.particleEngine.resetView(),
      onDriftChange: (drift) => this.particleEngine.setDrift(drift),
      getCurrentLook: () => this.particleEngine.getLook(),
      onApplyLook: (look) => this.applyLook(look, { animate: true }),
      onClearCachedModels: () => this.depthEstimator.clearCachedModels(),
      onGetCacheStatus: () => this.depthEstimator.getCacheStatus(),
      onClickToFocusChange: (active) => {
        this.clickToFocusActive = active;
        this.gestureController.updateCursor();
      },
      getAudioState: () => this.audioEngine.getState(),
      onAudioSourceSelect: (source) => {
        void this.audioEngine.setSource(source);
      },
      onAudioFileSelect: (file) => {
        void this.audioEngine.loadFile(file);
      },
      onAudioTogglePlayPause: () => {
        void this.audioEngine.togglePlayPause();
      },
      onAudioSensitivityChange: (value) => {
        this.audioEngine.setSensitivity(value);
      },
      onAudioMappingToggle: (band) => {
        const current = this.audioEngine.getMappings();
        this.audioEngine.setMappings({ [band]: !current[band] });
      },
      getEngine: () => this.particleEngine,
      getOverlayCanvas: () => this.overlayCanvas,
      onLiveVideoReady: (video, kind, mirrored) => this.handleLiveVideoReady(video, kind, mirrored),
      onLiveSourceClosed: () => this.handleLiveSourceClosed(),
      onLiveMirrorChange: (mirrored) => this.realtimeDepthLoop?.setMirrored(mirrored),
      onFreezeFrame: (canvas) => {
        void this.handleFreezeFrame(canvas);
      },
      onSelectPreset: (settings) => this.applyPreset(settings),
      getDeviceQualityCap: () => ({
        maxQuality: DEFAULT_SETTINGS.quality,
        maxParticleCount: DEFAULT_SETTINGS.particleCount,
      }),
    });

    this.unsubscribeAudioChange = this.audioEngine.onChange((audioState) => {
      this.uiManager.syncAudioState();
      if (audioState.source === 'off') {
        this.particleEngine.setAudioData?.({
          bass: 0,
          mid: 0,
          treble: 0,
          beat: 0,
          beatTriggered: false,
        });
        this.uiManager.updateAudioMeter({ bass: 0, mid: 0, treble: 0, beat: 0 });
      }
    });

    // Initialize Viewport Gestures & Interaction Controller
    this.gestureController = new GestureController({
      canvas: this.particleCanvas,
      engine: this.particleEngine,
      getMode: () => this.state.settings.mode,
      isDrawActive: () => !!this.state.settings.overlays.active.DRAW,
      onDrawPoint: (clientX, clientY) => {
        this.overlayRenderer.addDrawPoint(clientX, clientY);
        this.particleEngine.addDrawImpulse(this.overlayRenderer.getDrawPoints());
      },
      onHandToolChange: (active) => {
        this.uiManager.setHandToolActive(active);
      },
      isClickToFocusActive: () => this.clickToFocusActive,
      onFocusClick: (clientX, clientY) => this.handleClickToFocus(clientX, clientY),
    });

    this.tiltController = new TiltController({
      onTiltOffset: (yawRad, pitchRad) => {
        this.particleEngine.setTiltOffset(yawRad, pitchRad);
      },
    });
    // Sensors/trackers are always off at startup until explicitly enabled in this session
    this.state.settings.tiltToLook = false;
    this.tiltController.setEnabled(false);

    this.setupWindowEvents();
    this.setupKeyboardEvents();

    // Persist current settings on engine change (debounced 250ms)
    this.unsubscribeEngineChange = this.particleEngine.onChange(() => {
      this.scheduleSaveCurrentSettings();
      if (this.uiManager.isDepthDebugOpen()) {
        const current = this.getCurrentImage();
        const tuned = this.particleEngine.getTunedDepth?.() ?? current?.depthResult;
        this.uiManager.updateDepthDebug(tuned, current?.fileName);
      }
    });

    // Apply #look= URL hash if present (overrides localStorage)
    void this.restoreLookFromHash();

    this.handleResize();
    this.startAnimationLoop();

    // Sync initial model state & cache availability, then start background model download
    modelState.setModelId(this.state.settings.modelId ?? 'v2-small');
    modelState.setState({ backend: detectBrowserBackendCapability() });
    void this.depthEstimator
      .getCacheStatus()
      .then((status) => {
        modelState.setHasCachedModel(status.cachedCount > 0);
      })
      .catch(() => {
        // ignore cache status probe error
      });
    this.initDepthModel();
  }

  private handleLiveVideoReady(
    video: HTMLVideoElement,
    _kind: LiveSourceKind,
    mirrored: boolean
  ): void {
    if (this.realtimeDepthLoop) {
      this.realtimeDepthLoop.stop();
      this.realtimeDepthLoop = null;
    }

    if (this.savedParticleCountBeforeLive === null) {
      this.savedParticleCountBeforeLive = this.state.settings.particleCount;
    }

    // Live mode performance default: 200k particles with adaptive FPS regulator enabled
    this.updateSettings({
      particleCount: 200_000,
      adaptiveFPS: true,
    });

    const renderer = this.particleEngine.getRenderer?.();
    if (!renderer) {
      console.warn('[Drift] WebGLRenderer unavailable for RealtimeDepthLoop.');
      return;
    }

    this.realtimeDepthLoop = new RealtimeDepthLoop({
      video,
      estimator: this.depthEstimator,
      renderer,
      inputSize: 308,
      mirrored,
      onSourceReady: (source) => {
        this.particleEngine.setLiveSource(source);
      },
      onTelemetry: (t) => {
        this.liveDepthHz = t.hz;
        this.liveDepthMode = t.mode;
        this.uiManager.updateTelemetry({
          ...this.particleEngine.getRenderState(),
          liveDepthHz: t.hz,
          liveDepthMode: t.mode,
        });
      },
      onNotice: (msg) => {
        this.uiManager.showToast(msg, 4500);
      },
    });

    this.realtimeDepthLoop.start();
    if (document.hidden) {
      this.realtimeDepthLoop.pause();
    }
    this.uiManager.syncLiveSourceState();
  }

  private handleLiveSourceClosed(): void {
    if (this.realtimeDepthLoop) {
      this.realtimeDepthLoop.stop();
      this.realtimeDepthLoop = null;
    }

    this.clearLiveTelemetry();
    this.particleEngine.clearLiveSource();
    this.restoreSavedParticleCount();
    this.uiManager.syncLiveSourceState();
  }

  private async handleFreezeFrame(canvas: HTMLCanvasElement): Promise<void> {
    if (this.realtimeDepthLoop) {
      this.realtimeDepthLoop.stop();
      this.realtimeDepthLoop = null;
    }

    this.clearLiveTelemetry();
    this.restoreSavedParticleCount();

    try {
      const imageBitmap = await createImageBitmap(canvas);
      const previewUrl = canvas.toDataURL('image/jpeg', 0.85);

      if (this.state.images.length >= 4) {
        this.state.images.forEach((img) => disposeImageItem(img));
        this.state.images = [];
        this.state.currentIndex = -1;
      }

      const timestamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const item: ImageItem = {
        id: `img_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        fileName: `freeze-${timestamp}.jpg`,
        fileSize: previewUrl.length,
        imageBitmap,
        previewUrl,
        status: 'pending',
      };

      this.state.images.push(item);
      this.state.currentIndex = this.state.images.length - 1;
      this.uiManager.updateImages(this.state.images, this.state.currentIndex);
      this.uiManager.notifyOnboardingImageSelected(false);

      // Close live panel (triggers handleLiveSourceClosed -> clearLiveSource & ExportPanel sync)
      this.uiManager.closeLiveSource();

      // Run full-quality still depth pipeline so frozen frame matches normal still look
      await this.processImageDepth(item);
    } catch (err) {
      console.error('[Drift] Failed to freeze live frame:', err);
      this.uiManager.closeLiveSource();
      this.uiManager.showToast('Failed to capture frame', 3500);
    }
  }

  private clearLiveTelemetry(): void {
    this.liveDepthHz = null;
    this.liveDepthMode = undefined;
    this.uiManager.updateTelemetry({
      ...this.particleEngine.getRenderState(),
      liveDepthHz: null,
      liveDepthMode: '',
    });
  }

  private restoreSavedParticleCount(): void {
    if (this.savedParticleCountBeforeLive !== null) {
      const restored = this.savedParticleCountBeforeLive;
      this.savedParticleCountBeforeLive = null;
      this.updateSettings({ particleCount: restored });
    }
  }

  private onVisibilityChange = (): void => {
    if (document.hidden) {
      this.realtimeDepthLoop?.pause();
    } else {
      this.realtimeDepthLoop?.resume();
    }
  };

  private handleClickToFocus(clientX: number, clientY: number): void {
    const sampledFocus = this.particleEngine.sampleDepthAtScreen?.(clientX, clientY);
    if (sampledFocus === null || sampledFocus === undefined) return;
    this.particleEngine.setSettings({
      dof: {
        ...this.state.settings.dof,
        focus: sampledFocus,
      },
    });
    this.state.settings = this.particleEngine.getSettings();
    this.uiManager.update({ settings: this.state.settings });
    this.overlayRenderer.showFocusIndicator?.(clientX, clientY);
  }

  /**
   * Initializes the Depth Estimator Web Worker and model weights.
   */
  private async initDepthModel(): Promise<void> {
    this.useProceduralFallbackOnly = false;
    this.state.error = null;
    this.state.isLoading = true;
    this.state.loadingMessage = 'Preparing depth model...';
    this.state.loadingProgress = 0;
    modelState.setModelId(this.state.settings.modelId ?? 'v2-small');
    modelState.transition('downloading', {
      progress: 0,
      loaded: undefined,
      total: undefined,
      error: null,
      statusMessage: 'Preparing depth model...',
    });
    this.uiManager.update({
      isLoading: true,
      error: null,
      loadingProgress: 0,
      loadingMessage: 'Preparing depth model...',
    });

    let lastEvent: DepthProgressEvent | undefined;
    try {
      await this.depthEstimator.init((prog: DepthProgressEvent) => {
        lastEvent = prog;
        modelState.applyProgressEvent(prog);
        this.state.loadingProgress = prog.progress;
        this.state.loadingMessage = prog.message || `${prog.stage}...`;
        if (prog.stage === 'ready') {
          this.uiManager.notifyModelReady(prog);
        } else {
          this.uiManager.showLoading(prog.stage, prog.progress, prog);
        }
      });

      this.state.isLoading = false;
      if (modelState.getSnapshot().state !== 'ready') {
        modelState.transition('ready', { progress: 100 });
      }
      this.uiManager.hideLoading();
      this.uiManager.update({ isLoading: false });
      if (lastEvent?.stage !== 'ready') {
        this.uiManager.notifyModelReady(lastEvent);
      }

      // If an image is active and had no neural depth yet (e.g. after retry), process it now
      const cur = this.getCurrentImage();
      if (cur && (!cur.depthResult || cur.depthResult.source === 'heuristic')) {
        void this.processImageDepth(cur);
      }
    } catch (err: unknown) {
      console.warn('[Drift] Depth model init failed. Procedural fallback available:', err);
      const snap = modelState.getSnapshot();
      const errorInfo = classifyModelError(err, {
        isOffline: snap.isOffline,
        hasCachedModel: snap.hasCachedModel,
        stage: snap.state,
      });
      modelState.setError(errorInfo);
      this.state.isLoading = false;
      this.state.error = errorInfo.message;
      this.uiManager.showError(errorInfo);
    }
  }

  /**
   * Enables immediate local procedural depth fallback.
   */
  private enableProceduralFallback(): void {
    this.useProceduralFallbackOnly = true;
    this.state.error = null;
    this.state.isLoading = false;
    modelState.transition('ready', {
      backend: 'heuristic',
      progress: 100,
      error: null,
      statusMessage: 'Approximate local depth active',
    });
    this.uiManager.hideLoading();
    this.uiManager.setDepthMode('HEURISTIC', 'PROCEDURAL');
    console.warn('[Drift] Procedural heuristic fallback enabled. Depth mode: HEURISTIC');

    // If an image was pending, recompute depth now
    if (this.state.currentIndex >= 0 && this.state.currentIndex < this.state.images.length) {
      const cur = this.state.images[this.state.currentIndex];
      if (!cur.depthResult) {
        this.processImageDepth(cur);
      }
    }
  }

  /**
   * Ingests up to 4 image files, presents the Reframe step, and enqueues them for depth processing.
   */
  private async addImages(files: File[], options?: { skipReframe?: boolean }): Promise<void> {
    if (!files || files.length === 0) return;

    // Limit to max 4 images total
    const remainingSlots = Math.max(0, 4 - this.state.images.length);
    const toAdd = files.slice(0, remainingSlots > 0 ? remainingSlots : 4);
    if (toAdd.length === 0) return;

    const reframedItems: Array<{ file: File; imageBitmap: ImageBitmap; previewUrl: string }> = [];

    if (options?.skipReframe) {
      for (const file of toAdd) {
        const imageBitmap = await createImageBitmap(file);
        const previewUrl = URL.createObjectURL(file);
        reframedItems.push({ file, imageBitmap, previewUrl });
      }
    } else {
      for (let i = 0; i < toAdd.length; i++) {
        const file = toAdd[i];
        const reframed = await this.uiManager.reframeFile(file, {
          index: i,
          total: toAdd.length,
        });
        if (!reframed) {
          break;
        }
        reframedItems.push({
          file,
          imageBitmap: reframed.imageBitmap,
          previewUrl: reframed.previewUrl,
        });
      }
    }

    if (reframedItems.length === 0) {
      if (this.state.images.length === 0) {
        this.uiManager.update({ images: this.state.images });
      }
      return;
    }

    if (remainingSlots === 0) {
      // If already at 4, replace from beginning and free memory
      this.state.images.forEach((img) => disposeImageItem(img));
      this.state.images = [];
      this.state.currentIndex = -1;
    }

    const startIndex = this.state.images.length;

    for (const entry of reframedItems) {
      const item: ImageItem = {
        id: `img_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
        fileName: entry.file.name,
        fileSize: entry.file.size,
        imageBitmap: entry.imageBitmap,
        previewUrl: entry.previewUrl,
        status: 'pending',
      };

      this.state.images.push(item);
    }

    if (this.state.images.length > 0 && this.state.currentIndex === -1) {
      this.state.currentIndex = startIndex;
    }

    this.uiManager.updateImages(this.state.images, this.state.currentIndex);
    this.uiManager.notifyOnboardingImageSelected(false);

    // Process depth for added images
    for (let idx = startIndex; idx < this.state.images.length; idx++) {
      await this.processImageDepth(this.state.images[idx]);
    }
  }

  /**
   * Calculates depth for an image item and applies it if it is active.
   */
  private async processImageDepth(item: ImageItem): Promise<void> {
    item.status = 'processing';
    this.state.isLoading = true;
    this.state.loadingMessage = `Analyzing depth: ${item.fileName}`;
    this.state.loadingProgress = 30;
    modelState.transition('inferring', {
      progress: 30,
      backend: this.useProceduralFallbackOnly ? 'heuristic' : modelState.getSnapshot().backend,
      statusMessage: `Estimating depth for ${item.fileName}`,
    });
    this.uiManager.update({
      isLoading: true,
      loadingProgress: 30,
      loadingMessage: `Analyzing depth geometry for ${item.fileName}...`,
    });

    try {
      let depthResult;

      if (this.useProceduralFallbackOnly) {
        // Fast procedural heuristic depth
        const offCanvas = document.createElement('canvas');
        offCanvas.width = item.imageBitmap.width;
        offCanvas.height = item.imageBitmap.height;
        const ctx = offCanvas.getContext('2d');
        let imgData: ImageData | undefined;
        if (ctx) {
          ctx.drawImage(item.imageBitmap, 0, 0);
          imgData = ctx.getImageData(0, 0, offCanvas.width, offCanvas.height);
        }
        depthResult = createSyntheticDepth(item.imageBitmap.width, item.imageBitmap.height, imgData);
      } else {
        // Run neural depth estimation
        depthResult = await this.depthEstimator.estimateDepth(
          item.imageBitmap,
          (prog: DepthProgressEvent) => {
            modelState.applyProgressEvent(prog);
            this.state.loadingProgress = prog.progress;
            this.state.loadingMessage = prog.message || 'Estimating depth...';
            this.uiManager.showLoading(prog.stage, prog.progress, prog);
          }
        );
      }

      item.depthResult = depthResult;
      item.status = 'ready';

      const isHeuristic = depthResult.source === 'heuristic' || this.useProceduralFallbackOnly;
      const depthMode: 'MODEL' | 'HEURISTIC' = isHeuristic ? 'HEURISTIC' : 'MODEL';
      const provider = depthResult.provider?.toUpperCase() || (isHeuristic ? 'PROCEDURAL' : 'WASM');
      const resolvedBackend = isHeuristic ? 'heuristic' : (depthResult.provider ?? 'wasm');

      modelState.transition('ready', {
        backend: resolvedBackend,
        progress: 100,
        hasCachedModel: modelState.getSnapshot().hasCachedModel || !isHeuristic,
      });

      console.log(`[Drift] Active Depth Pipeline: ${depthMode} (${provider}) for "${item.fileName}"`);
      this.uiManager.setDepthMode(depthMode, provider);

      // If this item is currently selected, apply to engine
      const current = this.state.images[this.state.currentIndex];
      if (current && current.id === item.id) {
        this.particleEngine.setImage(item.imageBitmap, depthResult);
        this.uiManager.updateDepthDebug(
          this.particleEngine.getTunedDepth?.() ?? depthResult,
          item.fileName
        );
      }
    } catch (err) {
      console.warn('[Drift] Depth estimation failed, using procedural fallback:', err);
      // Heuristic fallback so image is always rendered
      const fallback = createSyntheticDepth(item.imageBitmap.width, item.imageBitmap.height);
      fallback.source = 'heuristic';
      fallback.provider = 'heuristic';
      item.depthResult = fallback;
      item.status = 'ready';

      modelState.transition('ready', {
        backend: 'heuristic',
        progress: 100,
        statusMessage: 'Approximate local depth active',
      });

      console.warn('[Drift] Active Depth Pipeline: HEURISTIC (PROCEDURAL) fallback triggered');
      this.uiManager.setDepthMode('HEURISTIC', 'PROCEDURAL');

      const current = this.state.images[this.state.currentIndex];
      if (current && current.id === item.id) {
        this.particleEngine.setImage(item.imageBitmap, fallback);
        this.uiManager.updateDepthDebug(fallback, item.fileName);
      }
    } finally {
      this.state.isLoading = false;
      this.uiManager.hideLoading();
      this.uiManager.updateImages(this.state.images, this.state.currentIndex);
      if (item.status === 'ready') {
        this.uiManager.notifyOnboardingDepthCompleted();
      }
    }
  }

  /**
   * Jump to selected image index.
   */
  private selectImage(index: number): void {
    if (index < 0 || index >= this.state.images.length || index === this.state.currentIndex) return;
    this.state.currentIndex = index;
    const item = this.state.images[index];

    if (item.depthResult) {
      this.particleEngine.setImage(item.imageBitmap, item.depthResult);
      this.uiManager.updateDepthDebug(
        this.particleEngine.getTunedDepth?.() ?? item.depthResult,
        item.fileName
      );
    }

    this.uiManager.updateImages(this.state.images, index);
    this.uiManager.notifyOnboardingImageSelected(!!item.depthResult);
  }

  /**
   * Cycle to next loaded image with smooth particle morphing.
   */
  public nextImage(): void {
    if (this.state.images.length <= 1) return;
    const nextIdx = (this.state.currentIndex + 1) % this.state.images.length;
    this.selectImage(nextIdx);
  }

  /**
   * Cycle to previous loaded image.
   */
  public prevImage(): void {
    if (this.state.images.length <= 1) return;
    const prevIdx = (this.state.currentIndex - 1 + this.state.images.length) % this.state.images.length;
    this.selectImage(prevIdx);
  }

  /**
   * Changes motion mode.
   */
  public setMode(mode: ModeName): void {
    const prevMode = this.state.settings.mode;
    this.state.settings.mode = mode;
    this.particleEngine.setMode(mode, 500);
    if (!this.isApplyingPreset) {
      this.uiManager.markPresetCustom();
    }
    this.uiManager.update({ settings: this.state.settings });
    this.gestureController?.updateCursor();
    if (prevMode !== mode) {
      this.uiManager.notifyOnboardingModeChanged();
      this.uiManager.announceStatus(`Mode changed to ${mode.toLowerCase()}.`);
    }
  }

  /**
   * Changes color rendering palette.
   */
  public setColorMode(colorMode: ColorMode): void {
    const prevColor = this.state.settings.colorMode;
    this.state.settings.colorMode = colorMode;
    this.particleEngine.setColorMode(colorMode);
    if (!this.isApplyingPreset) {
      this.uiManager.markPresetCustom();
    }
    this.uiManager.update({ settings: this.state.settings });
    if (prevColor !== colorMode) {
      const label = colorMode === 'ON_WHITE' ? 'Paper' : colorMode.toLowerCase();
      this.uiManager.announceStatus(`Palette changed to ${label}.`);
    }
  }

  /**
   * Toggles particle simulation pause/resume.
   */
  public togglePauseParticles(): void {
    const nextPaused = !(this.particleEngine.isPaused?.() ?? false);
    this.particleEngine.setPaused?.(nextPaused);
    this.uiManager.setPausedState(nextPaused);
  }

  /**
   * Toggles an overlay layer on or off.
   */
  public toggleOverlay(overlay: OverlayName): void {
    const currentActive = !!this.particleEngine.getSettings().overlays.active[overlay];
    const next = !currentActive;

    this.particleEngine.setSettings({
      overlays: {
        ...this.particleEngine.getSettings().overlays,
        active: {
          ...this.particleEngine.getSettings().overlays.active,
          [overlay]: next,
        },
      },
    });

    this.state.settings.overlays = this.particleEngine.getSettings().overlays;

    if (overlay === 'DRAW' && !next) {
      this.overlayRenderer.clearDrawPoints();
    }

    if (!this.isApplyingPreset) {
      this.uiManager.markPresetCustom();
    }
    this.uiManager.update({ settings: this.state.settings });
    this.gestureController?.updateCursor();
  }

  /**
   * Updates partial particle and overlay settings live.
   */
  public updateSettings(partial: Partial<ParticleSettings>): void {
    if (partial.overlays) {
      this.state.settings.overlays = {
        ...this.state.settings.overlays,
        ...partial.overlays,
        active: {
          ...this.state.settings.overlays.active,
          ...(partial.overlays.active || {}),
        },
      };
    }

    if (partial.depth) {
      this.state.settings.depth = {
        ...this.state.settings.depth,
        ...partial.depth,
      };
    }

    const prevModelId = this.state.settings.modelId ?? 'v2-small';
    const prevQuality = this.state.settings.quality;
    const { overlays: _ov, depth: _dp, ...rest } = partial;
    Object.assign(this.state.settings, rest);
    this.particleEngine.setSettings(this.state.settings);
    this.tiltController?.setEnabled(!!this.state.settings.tiltToLook);
    this.state.settings.overlays = this.particleEngine.getSettings().overlays;
    if (!this.isApplyingPreset) {
      this.uiManager.markPresetCustom();
    }
    this.uiManager.update({ settings: this.state.settings });

    if (partial.quality && partial.quality !== prevQuality) {
      this.uiManager.announceStatus(`Render quality set to ${partial.quality.toLowerCase()}.`);
    }

    if (partial.modelId && partial.modelId !== prevModelId) {
      this.depthEstimator.setModelId(partial.modelId);
      modelState.setModelId(partial.modelId);
      modelState.reset();
      const current = this.getCurrentImage();
      if (current && !this.useProceduralFallbackOnly) {
        void this.processImageDepth(current);
      } else {
        void this.initDepthModel();
      }
    }
  }

  /**
   * Applies a guided preset's settings to the engine and syncs UI state.
   */
  public applyPreset(settings: PresetSettings): void {
    this.isApplyingPreset = true;
    try {
      this.updateSettings(settings);
      this.gestureController?.updateCursor();
    } finally {
      this.isApplyingPreset = false;
    }
  }

  /**
   * Applies a Look preset or shared Look to the engine and syncs UI state.
   */
  public applyLook(look: Look, options: { animate?: boolean } = { animate: true }): void {
    this.particleEngine.applyLook(look, options);
    this.state.settings = this.particleEngine.getSettings();
    // Never let an imported/restored Look silently turn on device sensors
    this.state.settings.tiltToLook = false;
    this.tiltController?.setEnabled(false);
    if (!this.isApplyingPreset) {
      this.uiManager.markPresetCustom();
    }
    this.uiManager.update({ settings: this.state.settings });
    this.gestureController?.updateCursor();
  }

  private scheduleSaveCurrentSettings(): void {
    if (this.settingsSaveTimer !== null) {
      window.clearTimeout(this.settingsSaveTimer);
    }
    this.settingsSaveTimer = window.setTimeout(() => {
      this.settingsSaveTimer = null;
      saveCurrentSettingsLook(this.particleEngine.getLook());
    }, 250);
  }

  private async restoreLookFromHash(): Promise<void> {
    if (typeof window === 'undefined' || !window.location.hash) return;
    const look = await decodeLookFromHash(window.location.hash);
    if (look) {
      this.applyLook(look, { animate: false });
    }
  }

  private onHashChange = (): void => {
    void this.restoreLookFromHash();
  };

  /**
   * Resets simulation settings to default values.
   */
  public resetSettings(): void {
    this.state.settings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
    saveTiltPreference(false);
    this.particleEngine.setSettings(this.state.settings);
    this.tiltController?.setEnabled(!!this.state.settings.tiltToLook);
    this.state.settings.overlays = this.particleEngine.getSettings().overlays;
    this.particleEngine.setMode(this.state.settings.mode);
    this.particleEngine.setColorMode(this.state.settings.colorMode);
    if (!this.isApplyingPreset) {
      this.uiManager.markPresetCustom();
    }
    this.uiManager.update({ settings: this.state.settings });
  }

  /**
   * Exports a combined high-resolution PNG snapshot of the 3D particles and 2D HUD.
   */
  public async exportSnapshot(): Promise<void> {
    try {
      await exportSnapshot({
        particleCanvas: this.particleCanvas,
        overlayCanvas: this.overlayCanvas,
        colorMode: this.state.settings.colorMode,
      });
    } catch (err) {
      console.error('[Drift] Failed to export snapshot:', err);
    }
  }

  /**
   * Toggles canvas stream video recording on/off.
   */
  public toggleRecordVideo(): void {
    if (this.videoRecorder.isRecording()) {
      this.videoRecorder.stop();
    } else {
      this.videoRecorder.start();
    }
  }

  /**
   * Toggles the 2D Monocular Depth Map debug inspector modal.
   */
  public toggleDepthDebugView(): void {
    const current = this.getCurrentImage();
    const tuned = this.particleEngine.getTunedDepth?.() ?? current?.depthResult;
    this.uiManager.toggleDepthDebug(tuned, current?.fileName);
  }

  private getCurrentImage(): ImageItem | undefined {
    if (this.state.currentIndex >= 0 && this.state.currentIndex < this.state.images.length) {
      return this.state.images[this.state.currentIndex];
    }
    return undefined;
  }

  private setupKeyboardEvents(): void {
    window.addEventListener('keydown', (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      // Ignore when focused in text inputs or selects
      if (
        targetEl instanceof HTMLInputElement ||
        targetEl instanceof HTMLTextAreaElement ||
        targetEl instanceof HTMLSelectElement ||
        targetEl?.isContentEditable
      ) {
        return;
      }

      // Space: Cycle to next image (unless focused on an interactive control that uses Space)
      if (e.code === 'Space') {
        const role = targetEl?.getAttribute('role');
        if (
          targetEl instanceof HTMLButtonElement ||
          targetEl instanceof HTMLAnchorElement ||
          targetEl?.tagName === 'SUMMARY' ||
          role === 'button' ||
          role === 'radio' ||
          role === 'switch' ||
          role === 'tab' ||
          role === 'menuitem'
        ) {
          return;
        }
        e.preventDefault();
        this.nextImage();
        return;
      }

      // P: Pause / Resume particles
      if ((e.key === 'p' || e.key === 'P') && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        this.togglePauseParticles();
        return;
      }

      // 1-7: Mode shortcuts
      if (MODE_MAP[e.key]) {
        e.preventDefault();
        this.setMode(MODE_MAP[e.key]);
        return;
      }

      // S: Export High-Res Snapshot
      if (e.key === 's' || e.key === 'S') {
        e.preventDefault();
        this.exportSnapshot();
        return;
      }

      // R: Record Video Loop
      if (e.key === 'r' || e.key === 'R') {
        e.preventDefault();
        this.toggleRecordVideo();
        return;
      }

      // O: Toggle Settings Drawer
      if (e.key === 'o' || e.key === 'O') {
        e.preventDefault();
        this.uiManager.toggleSettings();
        return;
      }

      // C: Toggle Credits Modal
      if (e.key === 'c' || e.key === 'C') {
        e.preventDefault();
        this.uiManager.toggleCredits();
        return;
      }

      // D: Toggle Depth Map Debug View
      if (e.key === 'd' || e.key === 'D') {
        e.preventDefault();
        this.toggleDepthDebugView();
        return;
      }

      // Escape: Close any open modal or drawer
      if (e.key === 'Escape') {
        this.uiManager.closeAllModals();
        return;
      }
    });
  }

  private setupWindowEvents(): void {
    window.addEventListener('resize', () => this.handleResize());
    window.addEventListener('hashchange', this.onHashChange);
    document.addEventListener('visibilitychange', this.onVisibilityChange);

    if (typeof ResizeObserver !== 'undefined' && this.particleCanvas) {
      this.canvasResizeObserver = new ResizeObserver((entries) => {
        for (const entry of entries) {
          if (entry.target === this.particleCanvas) {
            const rect = entry.contentRect;
            const w = Math.round(rect.width) || window.innerWidth;
            const h = Math.round(rect.height) || window.innerHeight;
            const dpr = Math.min(window.devicePixelRatio || 1, 2.0);
            this.particleEngine.resize(w, h, dpr);
            this.overlayRenderer.resize(w, h, dpr);
          }
        }
      });
      this.canvasResizeObserver.observe(this.particleCanvas);
    }
  }

  private handleResize(): void {
    const rect = this.particleCanvas?.getBoundingClientRect?.();
    const width = rect && rect.width > 0 ? Math.round(rect.width) : window.innerWidth;
    const height = rect && rect.height > 0 ? Math.round(rect.height) : window.innerHeight;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.0);

    this.particleEngine.resize(width, height, dpr);
    this.overlayRenderer.resize(width, height, dpr);
  }

  private startAnimationLoop(): void {
    const loop = (timestamp: number) => {
      this.animationFrameId = requestAnimationFrame(loop);

      // 0. Sample on-device audio when active
      if (this.audioEngine.isActive()) {
        const frame = this.audioEngine.update(timestamp);
        this.particleEngine.setAudioData?.({
          ...frame,
          mappings: this.audioEngine.getMappings(),
        });
        this.uiManager.updateAudioMeter(frame);
      }

      // 1. Render 3D particle state
      const renderState = this.particleEngine.render(timestamp);

      // 2. Render 2D overlays synchronized with particle camera and tracker points
      this.overlayRenderer.render(renderState, renderState.overlays);

      // 3. Update real-time HUD telemetry (live FPS from FPSRegulator, dimensions, particles)
      this.uiManager.updateTelemetry({
        ...renderState,
        liveDepthHz: this.liveDepthHz,
        liveDepthMode: this.liveDepthMode,
      });

      // 4. Composite video stream frame if currently recording
      if (this.videoRecorder && this.videoRecorder.isRecording()) {
        this.videoRecorder.compositeFrame();
      }
    };

    this.animationFrameId = requestAnimationFrame(loop);
  }

  public dispose(): void {
    window.removeEventListener('hashchange', this.onHashChange);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
    if (this.realtimeDepthLoop) {
      this.realtimeDepthLoop.stop();
      this.realtimeDepthLoop = null;
    }
    if (this.unsubscribeEngineChange) {
      this.unsubscribeEngineChange();
      this.unsubscribeEngineChange = null;
    }
    if (this.unsubscribeAudioChange) {
      this.unsubscribeAudioChange();
      this.unsubscribeAudioChange = null;
    }
    this.audioEngine.dispose();
    if (this.settingsSaveTimer !== null) {
      window.clearTimeout(this.settingsSaveTimer);
      this.settingsSaveTimer = null;
    }
    if (this.canvasResizeObserver) {
      this.canvasResizeObserver.disconnect();
      this.canvasResizeObserver = null;
    }
    if (this.animationFrameId !== null) {
      cancelAnimationFrame(this.animationFrameId);
    }
    this.gestureController.dispose();
    this.tiltController?.dispose();
    this.videoRecorder.dispose();
    this.particleEngine.dispose();
    this.overlayRenderer.dispose();
    this.depthEstimator.dispose();
    this.state.images.forEach((img) => disposeImageItem(img));
  }
}

// Instantiate Drift App on DOM Ready
let appInstance: DriftApp | null = null;

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    appInstance = new DriftApp();
  });
} else {
  appInstance = new DriftApp();
}

// Register PWA Service Worker cleanly on window load
if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch((err) => {
      console.warn('[Drift] Service worker registration failed:', err);
    });
  });
}

export { DriftApp, appInstance };
