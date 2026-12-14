/**
 * UIManager for Drift
 * Coordinates all UI components and bridges interactions with the main application loop.
 */

import type { AudioEngineState } from '@/audio';
import { modelState, type ModelErrorInfo, type ModelStateSnapshot } from '@/depth';
import { formatParticleCountShort, QUALITY_LABELS, stepDownQualitySettings } from '@/engine';
import type {
  AppState,
  AudioFrameData,
  AudioMappings,
  AudioSourceType,
  ColorMode,
  DepthCacheStatus,
  DepthProgressEvent,
  DepthResult,
  ImageItem,
  Look,
  ModeName,
  OverlayName,
  ParticleEngine,
  ParticleSettings,
} from '@/types';
import { announce, initAnnouncer } from './accessibility';
import { CreditsModal } from './creditsModal';
import { DepthDebugModal } from './depthDebugModal';
import { DEMO_PRESETS } from './demoArt';
import { FloatingControls } from './floatingControls';
import { LiveSourcePanel, type LiveSourceKind } from './liveSourcePanel';
import { LoadingOverlay } from './loadingOverlay';
import { OnboardingTour } from './onboardingTour';
import { PerformanceIndicator } from './performanceIndicator';
import {
  type DeviceQualityCap,
  type GuidedPreset,
  PresetsBar,
  type PresetSettings,
} from './presetsBar';
import { ReframeModal, type ReframeResult } from './reframeModal';
import { SettingsDrawer } from './settingsDrawer';
import { TitleScreen } from './titleScreen';
import { TopBar } from './topBar';
import { TelemetryBadge } from './telemetryBadge';

export interface UIManagerCallbacks {
  onModeChange: (mode: ModeName) => void;
  onColorModeChange: (colorMode: ColorMode) => void;
  onOverlayToggle: (overlay: OverlayName) => void;
  onSettingsChange: (settings: Partial<ParticleSettings>) => void;
  onImagesAdded: (files: File[], options?: { skipReframe?: boolean }) => void;
  onSelectImage: (index: number) => void;
  onNextImage: () => void;
  onPrevImage: () => void;
  onExport: () => void;
  onToggleRecordVideo: () => void;
  onResetDefaults: () => void;
  onRetryModel: () => void;
  onUseProceduralFallback: () => void;
  onToggleDepthView?: () => void;
  onToggleHandTool?: () => void;
  onTogglePause?: () => void;
  onZoomIn?: () => void;
  onZoomOut?: () => void;
  onZoomReset?: () => void;
  onDriftChange?: (drift: Partial<{ pos: number; angleDeg: number; feather: number }>) => void;
  getCurrentLook?: () => Look;
  onApplyLook?: (look: Look) => void;
  onClearCachedModels?: () => Promise<void>;
  onGetCacheStatus?: () => Promise<DepthCacheStatus>;
  onClickToFocusChange?: (active: boolean) => void;
  getAudioState?: () => AudioEngineState;
  onAudioSourceSelect?: (source: AudioSourceType) => void;
  onAudioFileSelect?: (file: File) => void;
  onAudioTogglePlayPause?: () => void;
  onAudioSensitivityChange?: (value: number) => void;
  onAudioMappingToggle?: (band: keyof AudioMappings) => void;
  getEngine?: () => ParticleEngine;
  getOverlayCanvas?: () => HTMLCanvasElement;
  onLiveVideoReady?: (video: HTMLVideoElement, kind: LiveSourceKind, mirrored: boolean) => void;
  onLiveSourceClosed?: () => void;
  onLiveMirrorChange?: (mirrored: boolean) => void;
  onFreezeFrame?: (canvas: HTMLCanvasElement) => void;
  onSelectPreset?: (settings: PresetSettings, preset: GuidedPreset) => void;
  getDeviceQualityCap?: () => DeviceQualityCap;
}

export class UIManager {
  private titleScreen: TitleScreen;
  private topBar: TopBar;
  private presetsBar: PresetsBar;
  private floatingControls: FloatingControls;
  private settingsDrawer: SettingsDrawer;
  private loadingOverlay: LoadingOverlay;
  private creditsModal: CreditsModal;
  private depthDebugModal: DepthDebugModal;
  private reframeModal: ReframeModal;
  private telemetryBadge: TelemetryBadge;
  private performanceIndicator!: PerformanceIndicator;
  private liveSourcePanel: LiveSourcePanel;
  private onboardingTour: OnboardingTour;

  private state: AppState;
  private callbacks: UIManagerCallbacks;

  private inactivityTimer: number | null = null;
  private isChromeHidden: boolean = false;
  private readonly autoHideDelayMs: number = 3000;
  private activityListeners: Array<() => void> = [];
  private toastEl: HTMLElement;
  private offlineBannerEl: HTMLElement;
  private wasOffline: boolean = false;
  private toastTimer: number | null = null;
  private isRecordingActive: boolean = false;
  private isSavingRecording: boolean = false;
  private lastAnnouncedModelState: string = '';

  constructor(initialState: AppState, callbacks: UIManagerCallbacks) {
    this.state = initialState;
    this.callbacks = callbacks;
    initAnnouncer();

    const header = document.getElementById('app-header') || document.body;
    const main = document.getElementById('app-main') || document.body;
    const drawer = document.getElementById('app-drawer') || document.body;
    const footer = document.getElementById('app-footer') || document.body;
    const uiLayer = document.getElementById('ui-layer') || document.body;

    // 1. Top Bar
    this.topBar = new TopBar(header, {
      onNext: () => this.callbacks.onNextImage(),
      onPrev: () => this.callbacks.onPrevImage(),
      onSelect: (idx) => this.callbacks.onSelectImage(idx),
      onAddImages: () => this.openAddImagesDialog(),
      onAddWebcam: () => this.openWebcamSource(),
      onAddVideoFile: () => this.openVideoFileSource(),
      onAddMenuToggle: (isOpen) => {
        if (isOpen) {
          this.revealChrome();
        }
        this.resetActivityTimer();
      },
      onToggleDepthView: () => {
        if (this.callbacks.onToggleDepthView) {
          this.callbacks.onToggleDepthView();
        } else {
          this.toggleDepthDebug();
        }
      },
    });

    // 1b. Guided Presets Bar (visible when an image or live source is active)
    this.presetsBar = new PresetsBar(header, {
      onSelectPreset: (settings, preset) => {
        this.revealChrome();
        this.callbacks.onSelectPreset?.(settings, preset);
      },
      getDeviceQualityCap: this.callbacks.getDeviceQualityCap,
    });

    // 2. Title Screen & Drop Zone
    this.titleScreen = new TitleScreen(main, {
      onFilesSelected: (files) => {
        this.titleScreen.hide();
        this.callbacks.onImagesAdded(files);
      },
      onDemoArtRequested: async () => {
        this.titleScreen.hide();
        this.showLoading('inferring', 25, 'Generating demo image...');
        try {
          const demoFile = await DEMO_PRESETS[0].generate();
          this.hideLoading();
          this.callbacks.onImagesAdded([demoFile], { skipReframe: true });
        } catch (err) {
          console.error('[UIManager] Failed to generate demo art:', err);
          this.showError('Could not generate demo image.');
        }
      },
      onWebcamRequested: () => {
        this.titleScreen.hide();
        this.openWebcamSource();
      },
      onVideoFileRequested: () => {
        this.titleScreen.hide();
        this.openVideoFileSource();
      },
      onClose: () => {
        this.titleScreen.hide();
      },
      onError: (msg) => {
        this.showToast(msg, 4500);
      },
      onRetryModel: () => this.callbacks.onRetryModel(),
      onUseProceduralFallback: () => this.callbacks.onUseProceduralFallback(),
    });

    // 3. Floating Bottom Controls
    this.floatingControls = new FloatingControls(footer, {
      onModeSelect: (mode) => this.callbacks.onModeChange(mode),
      onOverlayToggle: (overlay) => this.callbacks.onOverlayToggle(overlay),
      onColorModeSelect: (colorMode) => this.callbacks.onColorModeChange(colorMode),
      onOpenSettings: () => this.openSettings(),
      onOpenCredits: () => this.openCredits(),
      onExport: () => {
        this.callbacks.onExport();
        this.showToast('Snapshot saved');
      },
      onToggleRecordVideo: () => this.callbacks.onToggleRecordVideo(),
      onToggleHandTool: () => this.callbacks.onToggleHandTool?.(),
      onTogglePause: () => this.callbacks.onTogglePause?.(),
      onZoomIn: () => this.callbacks.onZoomIn?.(),
      onZoomOut: () => this.callbacks.onZoomOut?.(),
      onZoomReset: () => this.callbacks.onZoomReset?.(),
      onDriftChange: (drift) => this.callbacks.onDriftChange?.(drift),
      getCurrentLook: this.callbacks.getCurrentLook,
      onApplyLook: (look) => this.callbacks.onApplyLook?.(look),
      onShowToast: (msg) => this.showToast(msg),
      getAudioState: this.callbacks.getAudioState,
      onAudioSourceSelect: this.callbacks.onAudioSourceSelect,
      onAudioFileSelect: this.callbacks.onAudioFileSelect,
      onAudioTogglePlayPause: this.callbacks.onAudioTogglePlayPause,
      onAudioSensitivityChange: this.callbacks.onAudioSensitivityChange,
      onAudioMappingToggle: this.callbacks.onAudioMappingToggle,
      getEngine: this.callbacks.getEngine,
      getOverlayCanvas: this.callbacks.getOverlayCanvas,
      getLiveSourceKind: () => (this.liveSourcePanel?.isActive() ? this.liveSourcePanel.getKind() : null),
      getCurrentImage: () => this.getCurrentImage(),
      onPopoverToggle: (isOpen) => {
        if (isOpen) {
          this.revealChrome();
        }
        this.resetActivityTimer();
      },
    });

    // 4. Settings Drawer
    this.settingsDrawer = new SettingsDrawer(drawer, this.state.settings, {
      onSettingsChange: (settings) => this.callbacks.onSettingsChange(settings),
      onResetDefaults: () => this.callbacks.onResetDefaults(),
      onClose: () => {
        this.state.drawerOpen = false;
      },
      onToggleDepthView: () => {
        if (this.callbacks.onToggleDepthView) {
          this.callbacks.onToggleDepthView();
        } else {
          this.toggleDepthDebug();
        }
      },
      onClearCachedModels: () =>
        this.callbacks.onClearCachedModels ? this.callbacks.onClearCachedModels() : Promise.resolve(),
      onGetCacheStatus: this.callbacks.onGetCacheStatus,
      onRetryModel: () => this.callbacks.onRetryModel(),
      onUseProceduralFallback: () => this.callbacks.onUseProceduralFallback(),
      onClickToFocusChange: (active) => this.callbacks.onClickToFocusChange?.(active),
      onShowToast: (msg) => this.showToast(msg),
      onReplayTour: () => this.replayOnboardingTour(),
      isPerfIndicatorVisible: () => this.performanceIndicator?.isVisible() ?? true,
      onTogglePerfIndicator: (visible) => this.performanceIndicator?.setVisible(visible),
    });

    // 5. Loading & Error Overlay
    this.loadingOverlay = new LoadingOverlay(main, {
      onRetry: () => this.callbacks.onRetryModel(),
      onUseProceduralFallback: () => this.callbacks.onUseProceduralFallback(),
    });

    // 6. Credits Modal
    this.creditsModal = new CreditsModal(main, {
      onClose: () => {
        this.state.creditsOpen = false;
      },
    });

    // 7. Depth Map Inspector Modal
    this.depthDebugModal = new DepthDebugModal(main, {
      onClose: () => {
        // Closed
      },
    });

    // 7b. Reframe Crop Modal
    this.reframeModal = new ReframeModal(main);

    // 8. Live Real-Time Telemetry Badge
    this.telemetryBadge = new TelemetryBadge(uiLayer);
    this.telemetryBadge.setDebug(!!this.state.settings.debug);

    // 8a. Toggleable FPS & Quality Performance Indicator
    this.performanceIndicator = new PerformanceIndicator(uiLayer, {
      initialQuality: this.state.settings.quality,
      canReduceQuality: () => stepDownQualitySettings(this.state.settings) !== null,
      onReduceQuality: () => {
        const next = stepDownQualitySettings(this.state.settings);
        if (next) {
          this.callbacks.onSettingsChange(next);
          const qLabel = QUALITY_LABELS[next.quality ?? this.state.settings.quality];
          const countLabel = formatParticleCountShort(
            next.particleCount ?? this.state.settings.particleCount
          );
          this.showToast(`Quality reduced to ${qLabel} · ${countLabel}`, 2800);
        }
      },
      onVisibilityChange: (visible) => {
        this.settingsDrawer.syncPerfIndicatorToggle(visible);
      },
    });

    // 8b. Live Source Panel (Webcam & Video file)
    this.liveSourcePanel = new LiveSourcePanel(uiLayer, {
      onLiveVideoReady: (video, kind, mirrored) => {
        this.titleScreen.hide();
        this.presetsBar.setVisible(true);
        this.revealChrome();
        this.floatingControls.syncLiveSourceState();
        this.callbacks.onLiveVideoReady?.(video, kind, mirrored);
      },
      onLiveSourceClosed: () => {
        this.floatingControls.syncLiveSourceState();
        this.callbacks.onLiveSourceClosed?.();
        this.presetsBar.setVisible(this.state.images.length > 0);
        if (this.state.images.length === 0) {
          this.titleScreen.show();
        }
      },
      onMirrorChange: (mirrored) => {
        this.callbacks.onLiveMirrorChange?.(mirrored);
      },
      onFreezeFrame: (canvas) => {
        this.callbacks.onFreezeFrame?.(canvas);
        this.showToast('Frame captured');
      },
      onError: (msg) => {
        this.showToast(msg, 4500);
      },
    });

    // 9. Quiet Confirmation Toast
    this.toastEl = document.createElement('div');
    this.toastEl.className = 'ui-toast';
    this.toastEl.setAttribute('role', 'status');
    this.toastEl.setAttribute('aria-live', 'polite');
    uiLayer.appendChild(this.toastEl);

    // 10. Quiet Offline Notice Banner
    this.offlineBannerEl = document.createElement('div');
    this.offlineBannerEl.className = 'offline-banner';
    this.offlineBannerEl.setAttribute('role', 'status');
    this.offlineBannerEl.setAttribute('aria-live', 'polite');
    this.offlineBannerEl.innerHTML =
      '<span class="offline-banner-dot" aria-hidden="true"></span><span>Offline — cached canvas and local depth remain available</span>';
    uiLayer.appendChild(this.offlineBannerEl);
    this.setupNetworkListeners();

    // 11. Guided First-Run Onboarding Tour
    this.onboardingTour = new OnboardingTour(uiLayer, {
      onDismiss: () => this.resetActivityTimer(),
      onComplete: () => this.resetActivityTimer(),
    });

    // Initial state reflection
    this.update(initialState);

    // Setup Chrome Auto-Hide
    this.setupAutoHide();
  }

  private setupAutoHide(): void {
    const onActivity = () => {
      this.revealChrome();
    };

    window.addEventListener('mousemove', onActivity, { passive: true });
    window.addEventListener('pointermove', onActivity, { passive: true });
    window.addEventListener('touchstart', onActivity, { passive: true });
    window.addEventListener('keydown', onActivity, { passive: true });

    this.activityListeners.push(() => {
      window.removeEventListener('mousemove', onActivity);
      window.removeEventListener('pointermove', onActivity);
      window.removeEventListener('touchstart', onActivity);
      window.removeEventListener('keydown', onActivity);
    });

    this.resetActivityTimer();
  }

  public isAnyOverlayOrModalOpen(): boolean {
    if (this.topBar.getIsAddMenuOpen?.()) return true;
    if (this.floatingControls.getIsModesPopoverOpen?.()) return true;
    if (this.floatingControls.getIsOverlaysPopoverOpen?.()) return true;
    if (this.floatingControls.getIsLooksPopoverOpen?.()) return true;
    if (this.floatingControls.getIsAudioPopoverOpen?.()) return true;
    if (this.floatingControls.getIsExportPopoverOpen?.()) return true;
    if (this.settingsDrawer.getIsOpen()) return true;
    if (this.creditsModal.getIsOpen()) return true;
    if (this.depthDebugModal.getIsOpen()) return true;
    if (this.reframeModal.getIsOpen()) return true;
    if (this.titleScreen.isOpen()) return true;
    if (this.state.isLoading) return true;
    if (typeof document !== 'undefined') {
      const activeDialog = document.querySelector(
        '.popover.open, [data-popover-open="true"], .drawer-backdrop.active, .credits-modal-backdrop.active, .depth-debug-backdrop.active, .reframe-modal-backdrop.active'
      );
      if (activeDialog) return true;
    }
    return false;
  }

  public revealChrome(): void {
    if (this.isChromeHidden) {
      this.isChromeHidden = false;
      document.body.classList.remove('chrome-hidden');
    }
    this.resetActivityTimer();
  }

  public hideChrome(): void {
    // Guard: NEVER hide chrome while any modal, drawer, popover, or onboarding tour is open
    if (this.isAnyOverlayOrModalOpen() || this.onboardingTour?.isActive()) {
      return;
    }

    // Guard: do not hide if cursor is hovering over interactive chrome
    if (typeof document !== 'undefined') {
      const isHovering = document.querySelector(
        '.app-header:hover, .app-footer:hover, .floating-controls:hover, .top-bar:hover, .settings-drawer-panel:hover'
      );
      if (isHovering) {
        this.resetActivityTimer();
        return;
      }
    }

    this.isChromeHidden = true;
    document.body.classList.add('chrome-hidden');
  }

  public resetActivityTimer(): void {
    if (this.inactivityTimer !== null) {
      window.clearTimeout(this.inactivityTimer);
      this.inactivityTimer = null;
    }

    if (this.isAnyOverlayOrModalOpen() || this.onboardingTour?.isActive()) {
      if (this.isChromeHidden) {
        this.revealChrome();
      }
      return;
    }

    this.inactivityTimer = window.setTimeout(() => {
      this.hideChrome();
    }, this.autoHideDelayMs);
  }

  public openAddImagesDialog(): void {
    this.revealChrome();
    this.titleScreen.setHasExistingImages(this.state.images.length > 0);
    this.titleScreen.show();
  }

  public openWebcamSource(): void {
    this.revealChrome();
    this.titleScreen.hide();
    this.liveSourcePanel.openWebcam();
  }

  public openVideoFileSource(): void {
    this.revealChrome();
    this.liveSourcePanel.openVideoPicker(true);
  }

  public closeLiveSource(): void {
    this.liveSourcePanel.close();
  }

  public isLiveSourceActive(): boolean {
    return this.liveSourcePanel.isActive();
  }

  public syncLiveSourceState(): void {
    this.floatingControls.syncLiveSourceState();
  }

  public openSettings(): void {
    this.revealChrome();
    this.state.drawerOpen = true;
    this.settingsDrawer.open();
  }

  public closeSettings(): void {
    this.state.drawerOpen = false;
    this.settingsDrawer.close();
    this.resetActivityTimer();
  }

  public toggleSettings(): void {
    if (this.settingsDrawer.getIsOpen()) {
      this.closeSettings();
    } else {
      this.openSettings();
    }
  }

  public openCredits(): void {
    this.revealChrome();
    this.state.creditsOpen = true;
    this.creditsModal.open();
  }

  public closeCredits(): void {
    this.state.creditsOpen = false;
    this.creditsModal.close();
    this.resetActivityTimer();
  }

  public toggleCredits(): void {
    if (this.creditsModal.getIsOpen()) {
      this.closeCredits();
    } else {
      this.openCredits();
    }
  }

  public setRecordingState(isRecording: boolean, timeStr?: string): void {
    if (isRecording) {
      this.isRecordingActive = true;
      if (timeStr === 'SAVING') {
        this.isSavingRecording = true;
      }
    } else {
      if (this.isRecordingActive && this.isSavingRecording) {
        this.showToast('Recording saved');
      }
      this.isRecordingActive = false;
      this.isSavingRecording = false;
    }
    this.floatingControls.setRecordingState(isRecording, timeStr);
  }

  public showToast(message: string, durationMs: number = 2200): void {
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.toastEl.textContent = message;
    this.toastEl.classList.add('visible');
    this.toastTimer = window.setTimeout(() => {
      this.toastEl.classList.remove('visible');
      this.toastTimer = null;
    }, durationMs);
  }

  public openDepthDebug(depthResult?: DepthResult, fileName?: string): void {
    this.revealChrome();
    const cur = this.getCurrentImage();
    const dr = depthResult ?? cur?.depthResult;
    const fn = fileName ?? cur?.fileName;
    this.depthDebugModal.open(dr, fn);
  }

  public closeDepthDebug(): void {
    this.depthDebugModal.close();
    this.resetActivityTimer();
  }

  public toggleDepthDebug(depthResult?: DepthResult, fileName?: string): void {
    const cur = this.getCurrentImage();
    const dr = depthResult ?? cur?.depthResult;
    const fn = fileName ?? cur?.fileName;
    if (this.depthDebugModal.getIsOpen()) {
      this.depthDebugModal.close();
      this.resetActivityTimer();
    } else {
      this.revealChrome();
      this.depthDebugModal.open(dr, fn);
    }
  }

  public updateDepthDebug(depthResult?: DepthResult, fileName?: string): void {
    const cur = this.getCurrentImage();
    const dr = depthResult ?? cur?.depthResult;
    const fn = fileName ?? cur?.fileName;
    this.depthDebugModal.updateDepth(dr, fn);
  }

  public isDepthDebugOpen(): boolean {
    return this.depthDebugModal.getIsOpen();
  }

  public updateTelemetry(data: {
    fps: number;
    width: number;
    height: number;
    particleCount?: number;
    dpr?: number;
    zoom?: number;
    drift?: { pos: number; angleDeg: number; feather: number };
    yaw?: number;
    pitch?: number;
    panX?: number;
    panY?: number;
    alphaNorm?: number;
    pointerTarget?: string;
    liveDepthHz?: number | null;
    liveDepthMode?: string;
  }): void {
    this.telemetryBadge.update(data);
    const isActiveAndUnpaused =
      typeof document !== 'undefined' &&
      !document.hidden &&
      !this.state.isLoading &&
      !this.titleScreen.isOpen() &&
      (this.state.images.length > 0 || this.liveSourcePanel.isActive());
    this.performanceIndicator.update(data.fps, this.state.settings.quality, isActiveAndUnpaused);
    if (data.dpr) {
      this.topBar.setDpr(data.dpr);
    }
    if (data.zoom !== undefined) {
      this.floatingControls.setZoom(data.zoom);
    }
    if (data.drift) {
      this.floatingControls.setDrift(data.drift);
    }
  }

  public setPipelineProvider(provider: string): void {
    this.topBar.setPipelineProvider(provider);
    this.telemetryBadge.setProvider(provider);
    this.settingsDrawer.setPipelineProvider(provider);
  }

  public setDepthMode(mode: 'MODEL' | 'HEURISTIC', provider?: string): void {
    this.topBar.setDepthMode(mode, provider);
    if (provider) {
      this.telemetryBadge.setProvider(provider);
    }
    this.settingsDrawer.setDepthMode(mode, provider);
  }

  private getCurrentImage(): ImageItem | undefined {
    if (this.state.currentIndex >= 0 && this.state.currentIndex < this.state.images.length) {
      return this.state.images[this.state.currentIndex];
    }
    return undefined;
  }

  private setupNetworkListeners(): void {
    const syncNetworkState = (snap?: ModelStateSnapshot) => {
      const currentSnap = snap ?? modelState.getSnapshot();
      const offline = typeof navigator !== 'undefined' && !navigator.onLine;
      modelState.setOffline(offline);
      this.offlineBannerEl.classList.toggle('visible', offline);
      const textSpan = this.offlineBannerEl.querySelector('span:last-child');
      if (textSpan) {
        textSpan.textContent = currentSnap.hasCachedModel
          ? 'Offline — cached model and local depth remain available'
          : 'Offline — no cached model; approximate local depth remains available';
      }
      if (offline) {
        this.wasOffline = true;
      } else if (this.wasOffline) {
        this.wasOffline = false;
        this.showToast('Back online');
      }
    };

    window.addEventListener('online', () => syncNetworkState());
    window.addEventListener('offline', () => syncNetworkState());
    modelState.subscribe((snap) => {
      this.offlineBannerEl.classList.toggle('visible', snap.isOffline);
      const textSpan = this.offlineBannerEl.querySelector('span:last-child');
      if (textSpan) {
        textSpan.textContent = snap.hasCachedModel
          ? 'Offline — cached model and local depth remain available'
          : 'Offline — no cached model; approximate local depth remains available';
      }
      if (snap.backend !== 'unknown') {
        const mode: 'MODEL' | 'HEURISTIC' = snap.backend === 'heuristic' ? 'HEURISTIC' : 'MODEL';
        const prov = snap.backend === 'heuristic' ? 'PROCEDURAL' : snap.backend.toUpperCase();
        this.setDepthMode(mode, prov);
      }
      const stateKey = `${snap.state}:${snap.backend}:${snap.error?.title ?? ''}`;
      if (stateKey !== this.lastAnnouncedModelState) {
        this.lastAnnouncedModelState = stateKey;
        if (snap.state === 'error' && snap.error) {
          announce(`Depth model error: ${snap.error.title}. ${snap.error.message}`, 'assertive');
        } else if (snap.state === 'downloading') {
          announce('Downloading depth model.');
        } else if (snap.state === 'initializing') {
          announce('Initializing depth model.');
        } else if (snap.state === 'ready') {
          announce(
            snap.backend === 'heuristic'
              ? 'Depth model ready using approximate local depth.'
              : 'Depth model ready.'
          );
        }
      }
    });
    syncNetworkState();
  }

  public async reframeFile(
    file: File,
    queueInfo?: { index: number; total: number }
  ): Promise<ReframeResult | null> {
    this.revealChrome();
    return this.reframeModal.openForFile(file, queueInfo);
  }

  public closeAllModals(): boolean {
    let closedAny = false;
    if (this.topBar.getIsAddMenuOpen()) {
      this.topBar.closeAddMenu(true);
      closedAny = true;
    }
    if (this.reframeModal.getIsOpen()) {
      this.reframeModal.cancel();
      closedAny = true;
    }
    if (this.floatingControls.getIsModesPopoverOpen()) {
      this.floatingControls.closeModesPopover(true);
      closedAny = true;
    }
    if (this.floatingControls.getIsOverlaysPopoverOpen()) {
      this.floatingControls.closeOverlaysPopover(true);
      closedAny = true;
    }
    if (this.floatingControls.getIsLooksPopoverOpen()) {
      this.floatingControls.closeLooksPopover(true);
      closedAny = true;
    }
    if (this.floatingControls.getIsAudioPopoverOpen()) {
      this.floatingControls.closeAudioPopover(true);
      closedAny = true;
    }
    if (this.floatingControls.getIsExportPopoverOpen()) {
      this.floatingControls.closeExportPopover(true);
      closedAny = true;
    }
    if (this.depthDebugModal.getIsOpen()) {
      this.closeDepthDebug();
      closedAny = true;
    }
    if (this.creditsModal.getIsOpen()) {
      this.closeCredits();
      closedAny = true;
    }
    if (this.settingsDrawer.getIsOpen()) {
      this.closeSettings();
      closedAny = true;
    }
    if (this.titleScreen.isOpen() && this.state.images.length > 0) {
      this.titleScreen.hide();
      closedAny = true;
    }
    if (!closedAny && this.onboardingTour.isActive()) {
      this.onboardingTour.skip();
      closedAny = true;
    }
    if (closedAny) {
      this.resetActivityTimer();
    }
    return closedAny;
  }

  public setHandToolActive(active: boolean): void {
    this.floatingControls.setHandToolActive(active);
  }

  public setPausedState(paused: boolean): void {
    this.floatingControls.setPausedState(paused);
    announce(paused ? 'Particles paused.' : 'Particles resumed.');
  }

  public announceStatus(message: string, priority: 'polite' | 'assertive' = 'polite'): void {
    announce(message, priority);
  }

  public syncAudioState(): void {
    this.floatingControls.syncAudioState();
  }

  public updateAudioMeter(frame: AudioFrameData): void {
    this.floatingControls.updateAudioMeter(frame);
  }

  public setZoom(zoom: number): void {
    this.floatingControls.setZoom(zoom);
  }

  public showLoading(
    stage: string,
    progress: number,
    detail?: string | DepthProgressEvent
  ): void {
    // Do not obscure the TitleScreen during background startup model warm-up
    if (this.state.images.length === 0 && this.titleScreen.isOpen()) {
      return;
    }

    this.loadingOverlay.showProgress(stage, progress, detail, modelState.getSnapshot().backend);
    this.onboardingTour?.refreshPosition();
  }

  public notifyModelReady(event?: DepthProgressEvent): void {
    if (event?.fromCache) {
      this.showToast('Loaded from cache', 2500);
    }
  }

  public showError(message: string | ModelErrorInfo): void {
    const errText =
      typeof message === 'string' ? message : `${message.title}: ${message.message}`;
    announce(errText, 'assertive');
    if (this.state.images.length === 0 && this.titleScreen.isOpen()) {
      this.loadingOverlay.hide();
      return;
    }
    this.loadingOverlay.showError(message);
  }

  public hideLoading(): void {
    this.loadingOverlay.hide();
    this.onboardingTour?.refreshPosition();
  }

  public update(newState: Partial<AppState>): void {
    Object.assign(this.state, newState);

    const hasImages = this.state.images.length > 0;
    this.titleScreen.setHasExistingImages(hasImages);

    // If there are no images loaded and no live source/dialog open, keep title screen visible
    if (!hasImages && !this.liveSourcePanel.isOpen()) {
      this.titleScreen.show();
    }

    // Top Bar & Presets Bar
    const showTopBarLoading = this.state.isLoading && (hasImages || !this.titleScreen.isOpen());
    this.topBar.update(
      this.state.images,
      this.state.currentIndex,
      showTopBarLoading,
      this.state.loadingMessage
    );
    this.presetsBar.setVisible(hasImages || this.liveSourcePanel.isActive());

    // Floating Controls
    this.floatingControls.update(
      this.state.settings.mode,
      this.state.settings.colorMode,
      this.state.settings.overlays
    );

    // Settings Drawer
    this.settingsDrawer.updateSettings(this.state.settings);
    this.performanceIndicator.setQuality(this.state.settings.quality);

    // Telemetry Badge Debug Visibility
    this.telemetryBadge.setDebug(!!this.state.settings.debug);

    // Modals
    if (this.state.drawerOpen && !this.settingsDrawer.getIsOpen()) {
      this.settingsDrawer.open();
    } else if (!this.state.drawerOpen && this.settingsDrawer.getIsOpen()) {
      this.settingsDrawer.close();
    }

    if (this.state.creditsOpen && !this.creditsModal.getIsOpen()) {
      this.creditsModal.open();
    } else if (!this.state.creditsOpen && this.creditsModal.getIsOpen()) {
      this.creditsModal.close();
    }

    if (this.state.isLoading) {
      if (hasImages || !this.titleScreen.isOpen()) {
        this.showLoading(
          'inferring',
          this.state.loadingProgress,
          this.state.loadingMessage
        );
      } else {
        this.hideLoading();
      }
    } else if (this.state.error) {
      this.showError(this.state.error);
    } else {
      this.hideLoading();
    }
  }

  public updateImages(images: ImageItem[], currentIndex: number): void {
    this.state.images = images;
    this.state.currentIndex = currentIndex;
    this.titleScreen.setHasExistingImages(images.length > 0);
    this.topBar.update(images, currentIndex, this.state.isLoading, this.state.loadingMessage);
    this.presetsBar.setVisible(images.length > 0 || this.liveSourcePanel.isActive());
    this.floatingControls.syncDepthState();
    this.onboardingTour?.refreshPosition();
  }

  public markPresetCustom(): void {
    this.presetsBar.setCustom();
  }

  public notifyOnboardingImageSelected(alreadyHasDepth: boolean = false): void {
    this.onboardingTour.notifyImageSelectedOrAdded(alreadyHasDepth);
  }

  public notifyOnboardingDepthCompleted(): void {
    this.onboardingTour.notifyDepthCompleted();
  }

  public notifyOnboardingModeChanged(): void {
    this.onboardingTour.notifyModeChanged();
  }

  public replayOnboardingTour(): void {
    this.revealChrome();
    this.onboardingTour.replay();
  }
}
