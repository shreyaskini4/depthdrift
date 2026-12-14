/**
 * Shared Type Definitions for Drift - Browser Generative Art Tool
 */

import type { Texture, Vector2, WebGLRenderer } from 'three';

export interface DepthResult {
  width: number;
  height: number;
  /** Normalized depth values in range [0.0, 1.0], Float32Array of length width * height */
  data: Float32Array;
  /** Active execution provider used to compute this depth map */
  provider?: 'webgpu' | 'wasm' | 'heuristic';
  /** High-level pipeline classification */
  source?: 'model' | 'heuristic';
}

export type ModeName = 'DRIFT' | 'SPLASH' | 'GATHER' | 'DEPTH' | 'TRAVEL' | 'SWARM' | 'MELT';

export type OverlayName = 'LINKS' | 'TRACKERS' | 'SCAN' | 'TRAILS' | 'MARKS' | 'DRAW';

export type ColorMode = 'TRUE' | 'NEGATIVE' | 'ON_WHITE';

export type QualityLevel = 'STANDARD' | 'HIGH' | 'ULTRA';

export interface DepthTuningSettings {
  gamma: number;
  contrast: number;
  nearClip: number;
  farClip: number;
  invert: boolean;
  edgeSmooth: number;
}

export interface DofSettings {
  amount: number;
  focus: number;
  range: number;
}

export interface BloomSettings {
  enabled: boolean;
  strength: number;
  threshold: number;
}

export interface GradeSettings {
  mix: number;
  a: string;
  b: string;
  c: string;
}

export interface OverlaySettings {
  /** Active overlays toggled on/off */
  active: Record<OverlayName, boolean>;
  /** Line weight for links, marks, trackers, scan (e.g. 0.5 to 4.0) */
  lineWeight: number;
  /** Tracker density: 0.0 (SPARSE) to 1.0 (DENSE) */
  trackerDensity: number;
  /** Link distance threshold in normalized canvas space (0.01 to 0.15) */
  linkDistanceThreshold: number;
  /** Scan plane animation speed */
  scanSpeed: number;
  /** Trails persistence / alpha fade factor (0.05 to 0.5) */
  trailFade: number;
  /** Whether image bounding crop marks are rendered */
  cropMarks?: boolean;
}

export interface ParticleSettings {
  /** Target particle count between 50,000 and 200,000 (default: 200,000) */
  particleCount: number;
  /** Point rendering size in physical pixels (default: 1.3) */
  pointSize: number;
  /** Max depth extrusion along Z axis (default: 0.3) */
  depthScale: number;
  /** Luminance / color intensity multiplier (default: 1.35) */
  intensity: number;
  /** Rendering quality preset (default: 'HIGH'; 'STANDARD' on touch/coarse pointers) */
  quality: 'STANDARD' | 'HIGH' | 'ULTRA';
  /** Turbulence / noise animation speed */
  noiseSpeed: number;
  /** Noise spatial frequency */
  noiseFrequency: number;
  /** Noise displacement amplitude */
  noiseStrength: number;
  /** Scatter impulse strength for SPLASH mode */
  splashStrength: number;
  /** Current active motion mode */
  mode: ModeName;
  /** Current color rendering palette mode */
  colorMode: ColorMode;
  /** Overlays configuration */
  overlays: OverlaySettings;
  /** Whether to dynamically adapt particle count to maintain 60 FPS */
  adaptiveFPS: boolean;
  /** Depth map tone/range tuning */
  depth: DepthTuningSettings;
  /** Depth of field post-processing settings */
  dof: DofSettings;
  /** Bloom post-processing settings */
  bloom: BloomSettings;
  /** Optional 3-stop colour grade */
  grade?: GradeSettings;
  /** Device tilt-to-look parallax toggle */
  tiltToLook?: boolean;
  /** Depth estimation model variant */
  modelId?: 'v2-small' | 'v3-small';
  /** Debug mode flag */
  debug?: boolean;
  /** Center view on subject visual mass / content center (default: true) */
  centerOnContent?: boolean;
}

export interface Look {
  v: 1;
  mode: ModeName;
  colorMode: ColorMode;
  intensity: number;
  pointSize: number;
  depthScale: number;
  noiseSpeed: number;
  noiseFrequency: number;
  noiseStrength: number;
  splashStrength: number;
  overlays: OverlaySettings;
  /**
   * Drift bar state:
   * - `x`: bar position along drift axis in [0..1]
   * - `y`: drift angle in degrees
   * - `feather`: dissolve front softness in [0.01..2.0]
   */
  drift: { x: number; y: number; feather: number };
  depth: DepthTuningSettings;
  dof: DofSettings;
  bloom: BloomSettings;
  grade?: GradeSettings;
  view: { zoom: number; panX: number; panY: number; yaw: number; pitch: number };
}

export interface LookApplyOptions {
  animate?: boolean;
}

export interface TrackerPoint {
  id: number;
  /** Normalized screen space coordinate [0..1] */
  x: number;
  y: number;
  /** Depth value [0..1] */
  z: number;
  /** Luminance or contrast intensity */
  intensity: number;
  /** Optional descriptive tag or index label */
  label: string;
  /** Base 3D position in world coordinates before displacement */
  baseX?: number;
  baseY?: number;
  baseZ?: number;
  rawDepth?: number;
  seed?: number;
  salience?: number;
}

export interface DriftBar {
  a: { x: number; y: number };
  b: { x: number; y: number };
  handle: { x: number; y: number };
  dir: { x: number; y: number };
  hovered?: boolean;
  dragging?: boolean;
}

export interface EngineRenderState {
  time: number;
  deltaTime: number;
  width: number;
  height: number;
  dpr: number;
  fps: number;
  particleCount: number;
  activeMode: ModeName;
  colorMode: ColorMode;
  overlays: OverlaySettings;
  /** Pointer position in canvas space [0..width, 0..height] */
  pointer: { x: number; y: number; isDown: boolean; vx: number; vy: number };
  /** Camera zoom factor (1 = fit / 100%, range [0.5..12]) */
  zoom: number;
  /** Horizontal pan offset in physical pixels */
  panX: number;
  /** Vertical pan offset in physical pixels */
  panY: number;
  /** Camera orbit yaw angle in radians */
  yaw: number;
  /** Camera orbit pitch angle in radians */
  pitch: number;
  /** Camera projection and view matrix (4x4 Float32Array or array) */
  viewMatrix: Float32Array;
  projectionMatrix: Float32Array;
  /** Combined view-projection matrix (4x4 Float32Array) */
  viewProjectionMatrix?: Float32Array;
  /** Camera position in 3D world space */
  cameraPosition: [number, number, number];
  /** Fitted image aspect ratio (width / height) */
  imageAspect?: number;
  /** Sampled salient points for overlays (trackers, markers, links) in normalized [0..1] canvas coordinates */
  trackers: TrackerPoint[];
  /** Motion and simulation parameters for overlay synchronization */
  depthScale?: number;
  noiseSpeed?: number;
  noiseFrequency?: number;
  noiseStrength?: number;
  splashStrength?: number;
  orientation?: [number, number];
  pointerWorld?: [number, number];
  pointerRadius?: number;
  impulseCenter?: [number, number];
  impulseStrength?: number;
  prevMode?: ModeName;
  modeTransition?: number;
  drift?: { pos: number; angleDeg: number; feather: number };
  driftBar?: DriftBar;
  debug?: boolean;
  alphaNorm?: number;
  contentCenter?: { x: number; y: number };
  depth?: DepthTuningSettings;
}

export interface UserDrawingPoint {
  x: number;
  y: number;
  time: number;
}

export interface DepthProgressEvent {
  stage: 'downloading' | 'compiling' | 'inferring' | 'ready';
  progress: number; // 0..100
  message?: string;
  loaded?: number;
  total?: number;
  modelName?: string;
  fromCache?: boolean;
  provider?: 'webgpu' | 'wasm' | 'heuristic';
}

export type DepthModelId = 'v2-small' | 'v3-small';

export interface DepthCacheStatus {
  supported: boolean;
  persisted: boolean;
  cachedCount: number;
  cachedKeys: string[];
  usageBytes?: number;
}

export interface LiveDepthEstimateOptions {
  /** Target square input size for live inference (e.g. 256-322, default 308) */
  inputSize?: number;
  /** Optional max output dimension if resampling */
  maxDimension?: number;
  /** Whether to resample output to original video dimensions (default false for live) */
  resampleToOriginal?: boolean;
  /** Enable rolling EMA percentile normalization to prevent depth pumping (default true) */
  rollingBounds?: boolean;
  /** EMA alpha for rolling percentile bounds (default 0.15) */
  rollingAlpha?: number;
  /** Reset rolling percentile bounds (e.g. when starting a new live source) */
  resetRollingBounds?: boolean;
}

export interface DepthWorkerRequest {
  type: 'INIT' | 'ESTIMATE' | 'CLEAR_CACHE' | 'GET_CACHE_STATUS';
  id: string;
  imageBitmap?: ImageBitmap;
  modelUrl?: string;
  modelId?: DepthModelId;
  options?: {
    preferWebGPU?: boolean;
    maxDimension?: number;
    modelId?: DepthModelId;
    live?: boolean;
    inputSize?: number;
    resampleToOriginal?: boolean;
    rollingBounds?: boolean;
    rollingAlpha?: number;
    resetRollingBounds?: boolean;
  };
}

export interface DepthWorkerResponse {
  type: 'INIT_PROGRESS' | 'INIT_COMPLETE' | 'ESTIMATE_RESULT' | 'CACHE_CLEARED' | 'CACHE_STATUS' | 'ERROR';
  id: string;
  result?: DepthResult;
  progress?: DepthProgressEvent;
  cacheStatus?: DepthCacheStatus;
  error?: string;
}

/**
 * Interface for Depth Estimation Module (/src/depth/)
 */
export interface DepthEstimator {
  init(onProgress?: (progress: DepthProgressEvent) => void): Promise<void>;
  estimateDepth(
    source: ImageBitmap | HTMLImageElement | HTMLCanvasElement | ImageData,
    onProgress?: (progress: DepthProgressEvent) => void
  ): Promise<DepthResult>;
  estimateLiveFrame?(
    imageBitmap: ImageBitmap,
    options?: LiveDepthEstimateOptions
  ): Promise<DepthResult>;
  setModelId(modelId: DepthModelId): void;
  getModelId(): DepthModelId;
  clearCachedModels(): Promise<void>;
  getCacheStatus(): Promise<DepthCacheStatus>;
  isReady(): boolean;
  dispose(): void;
}

export interface OfflineRenderOptions {
  width: number;
  height: number;
  fps: number;
  aspect?: number;
}

export interface PointCloudData {
  positions: Float32Array;
  colors: Float32Array;
  count: number;
}

export interface LiveSourceInput {
  color: Texture;
  depth: Texture;
  aspect: number;
}

/**
 * Interface for Particle Engine (/src/engine/)
 */
export interface ParticleEngine {
  readonly canvas: HTMLCanvasElement;
  setImage(
    pixels: HTMLCanvasElement | ImageBitmap | ImageData,
    depth: DepthResult,
    options?: { count?: number; targetCount?: number } | number
  ): void;
  setLiveSource(source: LiveSourceInput): void;
  clearLiveSource(): void;
  getRenderer?(): WebGLRenderer;
  setSettings(settings: Partial<ParticleSettings>): void;
  getSettings(): ParticleSettings;
  onChange(listener: (settings: ParticleSettings) => void): () => void;
  getLook(): Look;
  applyLook(look: Look, options?: LookApplyOptions): void;
  setMode(mode: ModeName, transitionDurationMs?: number): void;
  setColorMode(colorMode: ColorMode): void;
  setPointer(x: number, y: number, isDown: boolean): void;
  setOrientation(pitch: number, roll: number): void;
  setTiltOffset(yawRad: number, pitchRad: number): void;
  addDrawImpulse(points: UserDrawingPoint[]): void;
  resize(width: number, height: number, dpr?: number): void;
  zoomAt(factor: number, ndcX?: number, ndcY?: number): void; // ndc -1..1, y up
  setZoom(zoom: number): void;
  panByPixels(dx: number, dy: number): void;
  orbitByPixels(dx: number, dy: number): void;
  burstAt(x: number, y: number): void;
  screenToWorld(x: number, y: number): Vector2 | null;
  resetView(): void;
  flipView?(): void;
  getView(): { zoom: number; panX: number; panY: number; yaw: number; pitch: number };
  setDrift(partial: Partial<{ pos: number; angleDeg: number; feather: number }>): void;
  getDrift(): { pos: number; angleDeg: number; feather: number };
  setDriftFromScreen(x: number, y: number): void;
  hitDriftBar(x: number, y: number): boolean;
  setDriftDragging?(dragging: boolean): void;
  render(t?: number): EngineRenderState;
  setPaused?(paused: boolean): void;
  isPaused?(): boolean;
  getRenderState(): EngineRenderState;
  measureImageCenter?(): { cx: number; cy: number; offsetPx: [number, number] };
  getCenteringDiagnostics?(): Record<string, unknown>;
  setDebug?(debug: boolean): void;
  setAudioData?(data: AudioFrameData): void;
  getTunedDepth?(): DepthResult | null;
  sampleDepthAtScreen?(x: number, y: number): number | null;
  renderOffline(tSec: number, opts: OfflineRenderOptions): HTMLCanvasElement;
  getMaxRenderbufferSize(): number;
  exportPointCloudData(): PointCloudData;
  dispose(): void;
}

export type AudioSourceType = 'off' | 'mic' | 'file';

export interface AudioMappings {
  bass: boolean;
  mid: boolean;
  treble: boolean;
}

export interface AudioFrameData {
  bass: number;
  mid: number;
  treble: number;
  beat: number;
  beatTriggered?: boolean;
  mappings?: AudioMappings;
}

/**
 * Interface for Overlay Layer (/src/overlays/)
 */
export interface OverlayRenderer {
  readonly canvas: HTMLCanvasElement;
  resize(width: number, height: number, dpr?: number): void;
  render(renderState: EngineRenderState, settings?: OverlaySettings): void;
  addDrawPoint(x: number, y: number): void;
  clearDrawPoints(): void;
  getDrawPoints(): UserDrawingPoint[];
  showFocusIndicator?(x: number, y: number): void;
  dispose(): void;
}

/**
 * Image Item metadata handled by UI
 */
export interface ImageItem {
  id: string;
  fileName: string;
  fileSize: number;
  imageBitmap: ImageBitmap;
  previewUrl: string;
  depthResult?: DepthResult;
  status: 'pending' | 'processing' | 'ready' | 'error';
  errorMessage?: string;
}

export interface TelemetryData {
  fps: number;
  width: number;
  height: number;
  particleCount?: number;
  dpr?: number;
  provider?: string;
  yaw?: number;
  pitch?: number;
  zoom?: number;
  panX?: number;
  panY?: number;
  alphaNorm?: number;
  pointerTarget?: string;
  liveDepthHz?: number | null;
  liveDepthMode?: string;
}

/**
 * Top level App State
 */
export interface AppState {
  images: ImageItem[];
  currentIndex: number;
  settings: ParticleSettings;
  isLoading: boolean;
  loadingMessage: string;
  loadingProgress: number;
  error: string | null;
  drawerOpen: boolean;
  creditsOpen: boolean;
}
