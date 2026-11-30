/**
 * Real-Time Per-Frame Depth Estimation Loop for Live Video / MediaStream Sources
 *
 * Features:
 * - Non-queuing frame grabber via createImageBitmap(video) (skips while in-flight)
 * - Fast live ONNX inference at configurable input size (256-322px, default 308px)
 * - Rolling EMA percentile normalization (anti-pumping) handled in worker/postprocess
 * - GPU Ping-Pong exponential smoothing: new = lerp(prev, raw, 0.35)
 * - Horizontal mirroring support keeping color and depth textures aligned
 * - Automatic slow-inference fallback (< 3 Hz / > 350ms) to fast heuristic depth with notice
 */

import * as THREE from 'three';
import type {
  DepthEstimator,
  DepthResult,
  LiveSourceInput,
} from '@/types';
import type { ExecutionProvider } from './types';
import { createSyntheticDepth } from './synthetic';

export interface RealtimeDepthTelemetry {
  hz: number;
  inferenceMs: number;
  mode: 'model' | 'heuristic';
  provider: ExecutionProvider;
}

export interface RealtimeDepthOptions {
  video: HTMLVideoElement;
  estimator: DepthEstimator;
  renderer: THREE.WebGLRenderer;
  /** Live model input size in px (256-322 recommended, default 308) */
  inputSize?: number;
  /** GPU ping-pong exponential smoothing factor (default 0.35) */
  smoothingAlpha?: number;
  /** Rolling percentile bounds EMA alpha (default 0.15) */
  rollingPercentileAlpha?: number;
  /** Mirror both color and depth horizontally (default false) */
  mirrored?: boolean;
  /** Minimum Hz before falling back to heuristic (default 3) */
  minHzThreshold?: number;
  /** Max inference ms per frame before counting as slow (default 350) */
  maxInferenceMs?: number;
  /** Consecutive slow frames after warmup before fallback (default 4) */
  slowFrameCountThreshold?: number;
  /** Called when live source textures are ready or texture identity changes */
  onSourceReady?: (source: LiveSourceInput) => void;
  /** Called on each depth update with live Hz and mode telemetry */
  onTelemetry?: (telemetry: RealtimeDepthTelemetry) => void;
  /** Called when falling back to heuristic or emitting status notices */
  onNotice?: (message: string) => void;
}

const FULLSCREEN_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const PINGPONG_FRAG = /* glsl */ `
  precision highp float;
  uniform sampler2D uPrevTex;
  uniform sampler2D uRawTex;
  uniform float uAlpha;
  uniform float uMirrored;
  varying vec2 vUv;

  void main() {
    vec2 rawUv = vec2(uMirrored > 0.5 ? 1.0 - vUv.x : vUv.x, vUv.y);
    float rawVal = texture2D(uRawTex, rawUv).r;
    float prevVal = texture2D(uPrevTex, vUv).r;
    float smoothed = mix(prevVal, rawVal, uAlpha);
    gl_FragColor = vec4(smoothed, smoothed, smoothed, 1.0);
  }
`;

const MIRROR_COLOR_FRAG = /* glsl */ `
  precision mediump float;
  uniform sampler2D uColorTex;
  varying vec2 vUv;

  void main() {
    vec2 uv = vec2(1.0 - vUv.x, vUv.y);
    gl_FragColor = texture2D(uColorTex, uv);
  }
`;

function supportsHalfFloatRenderTarget(renderer: THREE.WebGLRenderer): boolean {
  const gl = renderer.getContext();
  if (!gl) return false;
  if (renderer.capabilities.isWebGL2) {
    return !!(
      gl.getExtension('EXT_color_buffer_half_float') ||
      gl.getExtension('EXT_color_buffer_float')
    );
  }
  return !!gl.getExtension('OES_texture_half_float');
}

function createPingPongTarget(
  width: number,
  height: number,
  useHalfFloat: boolean
): THREE.WebGLRenderTarget {
  return new THREE.WebGLRenderTarget(width, height, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: false,
    depthBuffer: false,
    stencilBuffer: false,
    format: THREE.RGBAFormat,
    type: useHalfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType,
  });
}

/**
 * GPU Ping-Pong Exponential Depth Smoother.
 * Computes `new = lerp(prev, raw, alpha)` on the GPU using two WebGLRenderTargets.
 */
export class PingPongDepthSmoother {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly useHalfFloat: boolean;
  private targets: [THREE.WebGLRenderTarget, THREE.WebGLRenderTarget] | null = null;
  private readIndex: 0 | 1 = 0;
  private hasFrame: boolean = false;
  private width: number = 0;
  private height: number = 0;

  private rawTex: THREE.DataTexture | null = null;
  private rawBytes: Uint8Array<ArrayBuffer> | null = null;

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.OrthographicCamera;
  private readonly geometry: THREE.PlaneGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly mesh: THREE.Mesh;

  constructor(renderer: THREE.WebGLRenderer) {
    this.renderer = renderer;
    this.useHalfFloat = supportsHalfFloatRenderTarget(renderer);

    this.scene = new THREE.Scene();
    this.camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    this.geometry = new THREE.PlaneGeometry(2, 2);
    this.material = new THREE.ShaderMaterial({
      vertexShader: FULLSCREEN_VERT,
      fragmentShader: PINGPONG_FRAG,
      uniforms: {
        uPrevTex: { value: null },
        uRawTex: { value: null },
        uAlpha: { value: 0.35 },
        uMirrored: { value: 0.0 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.mesh = new THREE.Mesh(this.geometry, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
  }

  private ensureSize(width: number, height: number): void {
    if (this.targets && this.width === width && this.height === height) {
      return;
    }

    if (this.targets) {
      this.targets[0].dispose();
      this.targets[1].dispose();
    }
    if (this.rawTex) {
      this.rawTex.dispose();
    }

    this.width = width;
    this.height = height;
    this.targets = [
      createPingPongTarget(width, height, this.useHalfFloat),
      createPingPongTarget(width, height, this.useHalfFloat),
    ];
    this.readIndex = 0;
    this.hasFrame = false;

    this.rawBytes = new Uint8Array(new ArrayBuffer(width * height));
    this.rawTex = new THREE.DataTexture(
      this.rawBytes,
      width,
      height,
      THREE.RedFormat,
      THREE.UnsignedByteType
    );
    this.rawTex.minFilter = THREE.LinearFilter;
    this.rawTex.magFilter = THREE.LinearFilter;
    this.rawTex.generateMipmaps = false;
    // DepthResult row 0 is top of image; Three.js VideoTexture uses flipY = true
    this.rawTex.flipY = true;
    this.rawTex.needsUpdate = true;
  }

  public reset(): void {
    this.hasFrame = false;
  }

  public getOutputTexture(): THREE.Texture | null {
    if (!this.targets) return null;
    return this.targets[this.readIndex].texture;
  }

  public smooth(
    depth: DepthResult,
    alpha: number = 0.35,
    mirrored: boolean = false
  ): THREE.Texture {
    const w = Math.max(1, depth.width);
    const h = Math.max(1, depth.height);
    this.ensureSize(w, h);

    const bytes = this.rawBytes!;
    const src = depth.data;
    const len = Math.min(bytes.length, src.length);
    for (let i = 0; i < len; i++) {
      const v = src[i];
      bytes[i] = v <= 0 ? 0 : v >= 1 ? 255 : (v * 255 + 0.5) | 0;
    }

    this.rawTex!.needsUpdate = true;

    const prevTarget = this.targets![this.readIndex];
    const writeIndex: 0 | 1 = this.readIndex === 0 ? 1 : 0;
    const nextTarget = this.targets![writeIndex];

    this.material.uniforms.uPrevTex.value = prevTarget.texture;
    this.material.uniforms.uRawTex.value = this.rawTex;
    this.material.uniforms.uAlpha.value = this.hasFrame ? Math.max(0.01, Math.min(1.0, alpha)) : 1.0;
    this.material.uniforms.uMirrored.value = mirrored ? 1.0 : 0.0;

    const prevRendererTarget = this.renderer.getRenderTarget();
    const prevAutoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.setRenderTarget(nextTarget);
    this.renderer.render(this.scene, this.camera);
    this.renderer.setRenderTarget(prevRendererTarget);
    this.renderer.autoClear = prevAutoClear;

    this.readIndex = writeIndex;
    this.hasFrame = true;

    return nextTarget.texture;
  }

  public dispose(): void {
    if (this.targets) {
      this.targets[0].dispose();
      this.targets[1].dispose();
      this.targets = null;
    }
    if (this.rawTex) {
      this.rawTex.dispose();
      this.rawTex = null;
    }
    this.rawBytes = null;
    this.geometry.dispose();
    this.material.dispose();
    this.hasFrame = false;
  }
}

/**
 * Lightweight standalone helper that performs a single GPU ping-pong smoothing step.
 */
export function pingPongSmooth(
  smoother: PingPongDepthSmoother,
  rawDepth: DepthResult,
  alpha: number = 0.35,
  mirrored: boolean = false
): THREE.Texture {
  return smoother.smooth(rawDepth, alpha, mirrored);
}

/**
 * Real-time non-queuing depth estimation loop for live <video> / MediaStream sources.
 */
export class RealtimeDepthLoop {
  private readonly video: HTMLVideoElement;
  private readonly estimator: DepthEstimator;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly inputSize: number;
  private readonly smoothingAlpha: number;
  private readonly rollingPercentileAlpha: number;
  private readonly minHzThreshold: number;
  private readonly maxInferenceMs: number;
  private readonly slowFrameCountThreshold: number;

  private readonly onSourceReady?: (source: LiveSourceInput) => void;
  private readonly onTelemetry?: (telemetry: RealtimeDepthTelemetry) => void;
  private readonly onNotice?: (message: string) => void;

  private mirrored: boolean;
  private running: boolean = false;
  private paused: boolean = false;
  private isInferring: boolean = false;
  private rafId: number | null = null;

  private mode: 'model' | 'heuristic' = 'model';
  private provider: ExecutionProvider = 'webgpu';
  private firstFrameSent: boolean = false;
  private sourceEmitted: boolean = false;

  private completedFrames: number = 0;
  private slowFrameStreak: number = 0;
  private lastCompletionTime: number = 0;
  private emaIntervalMs: number = 0;
  private currentHz: number = 0;
  private lastHeuristicTime: number = 0;

  private smoother: PingPongDepthSmoother;
  private videoTexture: THREE.VideoTexture | null = null;
  private colorRT: THREE.WebGLRenderTarget | null = null;
  private mirrorScene: THREE.Scene | null = null;
  private mirrorCamera: THREE.OrthographicCamera | null = null;
  private mirrorGeom: THREE.PlaneGeometry | null = null;
  private mirrorMat: THREE.ShaderMaterial | null = null;

  private heuristicCanvas: HTMLCanvasElement | null = null;
  private heuristicCtx: CanvasRenderingContext2D | null = null;

  constructor(options: RealtimeDepthOptions) {
    this.video = options.video;
    this.estimator = options.estimator;
    this.renderer = options.renderer;
    this.inputSize = Math.max(256, Math.min(322, options.inputSize ?? 308));
    this.smoothingAlpha = options.smoothingAlpha ?? 0.35;
    this.rollingPercentileAlpha = options.rollingPercentileAlpha ?? 0.15;
    this.mirrored = options.mirrored ?? false;
    this.minHzThreshold = options.minHzThreshold ?? 3;
    this.maxInferenceMs = options.maxInferenceMs ?? 350;
    this.slowFrameCountThreshold = options.slowFrameCountThreshold ?? 4;

    this.onSourceReady = options.onSourceReady;
    this.onTelemetry = options.onTelemetry;
    this.onNotice = options.onNotice;

    this.smoother = new PingPongDepthSmoother(this.renderer);
  }

  public start(): void {
    if (this.running) return;
    this.running = true;
    this.paused = false;
    this.isInferring = false;
    this.mode = 'model';
    this.firstFrameSent = false;
    this.sourceEmitted = false;
    this.completedFrames = 0;
    this.slowFrameStreak = 0;
    this.lastCompletionTime = 0;
    this.emaIntervalMs = 0;
    this.currentHz = 0;
    this.smoother.reset();

    this.ensureVideoTexture();
    this.scheduleNextTick();
  }

  public pause(): void {
    this.paused = true;
  }

  public resume(): void {
    if (!this.running) return;
    this.paused = false;
    this.lastCompletionTime = 0;
    if (this.rafId === null) {
      this.scheduleNextTick();
    }
  }

  public stop(): void {
    this.running = false;
    this.paused = false;
    this.isInferring = false;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.smoother.dispose();

    if (this.videoTexture) {
      this.videoTexture.dispose();
      this.videoTexture = null;
    }
    if (this.colorRT) {
      this.colorRT.dispose();
      this.colorRT = null;
    }
    if (this.mirrorGeom) {
      this.mirrorGeom.dispose();
      this.mirrorGeom = null;
    }
    if (this.mirrorMat) {
      this.mirrorMat.dispose();
      this.mirrorMat = null;
    }
    this.mirrorScene = null;
    this.mirrorCamera = null;
    this.heuristicCanvas = null;
    this.heuristicCtx = null;
    this.sourceEmitted = false;
  }

  public setMirrored(mirrored: boolean): void {
    if (this.mirrored === mirrored) return;
    this.mirrored = mirrored;
    this.smoother.reset();
    this.updateVideoTextureMirrorProps();

    if (this.sourceEmitted) {
      const source = this.getLiveSource();
      if (source && this.onSourceReady) {
        this.onSourceReady(source);
      }
    }
  }

  public isRunning(): boolean {
    return this.running;
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public getHz(): number {
    return this.currentHz;
  }

  public getMode(): 'model' | 'heuristic' {
    return this.mode;
  }

  public getProvider(): ExecutionProvider {
    return this.provider;
  }

  public getLiveSource(): LiveSourceInput | null {
    const depthTex = this.smoother.getOutputTexture();
    const colorTex = this.getActiveColorTexture();
    if (!depthTex || !colorTex) return null;

    const vw = this.video.videoWidth || 16;
    const vh = this.video.videoHeight || 9;
    return {
      color: colorTex,
      depth: depthTex,
      aspect: vw / vh,
    };
  }

  private ensureVideoTexture(): THREE.VideoTexture {
    if (!this.videoTexture) {
      this.videoTexture = new THREE.VideoTexture(this.video);
      this.videoTexture.minFilter = THREE.LinearFilter;
      this.videoTexture.magFilter = THREE.LinearFilter;
      this.videoTexture.generateMipmaps = false;
      this.updateVideoTextureMirrorProps();
    }
    return this.videoTexture;
  }

  private updateVideoTextureMirrorProps(): void {
    if (!this.videoTexture) return;
    if (this.mirrored) {
      this.videoTexture.wrapS = THREE.RepeatWrapping;
      this.videoTexture.repeat.set(-1, 1);
      this.videoTexture.offset.set(1, 0);
    } else {
      this.videoTexture.wrapS = THREE.ClampToEdgeWrapping;
      this.videoTexture.repeat.set(1, 1);
      this.videoTexture.offset.set(0, 0);
    }
  }

  private getActiveColorTexture(): THREE.Texture | null {
    if (!this.videoTexture) return null;
    if (this.mirrored) {
      this.ensureMirrorBlitter();
      return this.colorRT ? this.colorRT.texture : this.videoTexture;
    }
    return this.videoTexture;
  }

  private ensureMirrorBlitter(): void {
    const vw = Math.max(1, Math.min(1280, this.video.videoWidth || 640));
    const vh = Math.max(1, Math.min(1280, this.video.videoHeight || 480));

    if (!this.colorRT || this.colorRT.width !== vw || this.colorRT.height !== vh) {
      if (this.colorRT) this.colorRT.dispose();
      this.colorRT = new THREE.WebGLRenderTarget(vw, vh, {
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        generateMipmaps: false,
        depthBuffer: false,
        stencilBuffer: false,
        format: THREE.RGBAFormat,
        type: THREE.UnsignedByteType,
      });
    }

    if (!this.mirrorScene) {
      this.mirrorScene = new THREE.Scene();
      this.mirrorCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
      this.mirrorGeom = new THREE.PlaneGeometry(2, 2);
      this.mirrorMat = new THREE.ShaderMaterial({
        vertexShader: FULLSCREEN_VERT,
        fragmentShader: MIRROR_COLOR_FRAG,
        uniforms: {
          uColorTex: { value: this.videoTexture },
        },
        depthTest: false,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.mirrorGeom, this.mirrorMat);
      mesh.frustumCulled = false;
      this.mirrorScene.add(mesh);
    }
  }

  private updateMirroredColor(): void {
    if (!this.mirrored || !this.videoTexture || !this.canGrabFrame()) return;
    this.ensureMirrorBlitter();
    if (!this.colorRT || !this.mirrorScene || !this.mirrorCamera || !this.mirrorMat) return;

    this.mirrorMat.uniforms.uColorTex.value = this.videoTexture;
    const prevTarget = this.renderer.getRenderTarget();
    const prevAutoClear = this.renderer.autoClear;
    this.renderer.autoClear = false;
    this.renderer.setRenderTarget(this.colorRT);
    this.renderer.render(this.mirrorScene, this.mirrorCamera);
    this.renderer.setRenderTarget(prevTarget);
    this.renderer.autoClear = prevAutoClear;
  }

  private canGrabFrame(): boolean {
    if (this.video.readyState < 2 || this.video.paused || this.video.ended) {
      return false;
    }
    if (this.video.videoWidth === 0 || this.video.videoHeight === 0) {
      return false;
    }
    const stream = this.video.srcObject as MediaStream | null;
    if (stream && !stream.active) {
      return false;
    }
    return true;
  }

  private scheduleNextTick(): void {
    if (!this.running || this.paused) {
      this.rafId = null;
      return;
    }
    this.rafId = requestAnimationFrame(this.tick);
  }

  private tick = (): void => {
    this.rafId = null;
    if (!this.running || this.paused) return;

    if (this.mirrored) {
      this.updateMirroredColor();
    }

    if (!this.isInferring && this.canGrabFrame()) {
      if (this.mode === 'heuristic') {
        const now = performance.now();
        // Run heuristic at ~15 Hz to keep CPU overhead minimal
        if (now - this.lastHeuristicTime >= 66) {
          this.lastHeuristicTime = now;
          this.runHeuristicFrame();
        }
      } else {
        void this.runModelFrame();
      }
    }

    this.scheduleNextTick();
  };

  private async runModelFrame(): Promise<void> {
    this.isInferring = true;
    const startMs = performance.now();
    let bitmap: ImageBitmap | null = null;

    try {
      bitmap = await createImageBitmap(this.video);
      if (!this.running) {
        bitmap.close();
        return;
      }

      const resetRollingBounds = !this.firstFrameSent;
      this.firstFrameSent = true;

      let result: DepthResult;
      if (this.estimator.estimateLiveFrame) {
        result = await this.estimator.estimateLiveFrame(bitmap, {
          inputSize: this.inputSize,
          maxDimension: this.inputSize,
          resampleToOriginal: false,
          rollingBounds: true,
          rollingAlpha: this.rollingPercentileAlpha,
          resetRollingBounds,
        });
        // Ownership transferred to worker
        bitmap = null;
      } else {
        result = await this.estimator.estimateDepth(bitmap);
        bitmap.close();
        bitmap = null;
      }

      if (!this.running) return;

      const inferenceMs = performance.now() - startMs;
      this.provider = result.provider ?? 'webgpu';
      this.handleDepthResult(result, inferenceMs);
      this.evaluatePerformance(inferenceMs);
    } catch (err) {
      console.warn('[RealtimeDepthLoop] Frame inference failed:', err);
    } finally {
      if (bitmap) {
        try {
          bitmap.close();
        } catch {
          // ignore
        }
      }
      this.isInferring = false;
    }
  }

  private runHeuristicFrame(): void {
    const startMs = performance.now();
    const vw = this.video.videoWidth || 160;
    const vh = this.video.videoHeight || 120;
    const maxDim = 160;
    const aspect = vw / vh;
    const w = vw >= vh ? maxDim : Math.max(1, Math.round(maxDim * aspect));
    const h = vh > vw ? maxDim : Math.max(1, Math.round(maxDim / aspect));

    if (!this.heuristicCanvas) {
      this.heuristicCanvas = document.createElement('canvas');
    }
    if (this.heuristicCanvas.width !== w || this.heuristicCanvas.height !== h) {
      this.heuristicCanvas.width = w;
      this.heuristicCanvas.height = h;
      this.heuristicCtx = this.heuristicCanvas.getContext('2d', { willReadFrequently: true });
    }
    const ctx = this.heuristicCtx;
    if (!ctx) return;

    ctx.drawImage(this.video, 0, 0, w, h);
    const imgData = ctx.getImageData(0, 0, w, h);
    const result = createSyntheticDepth(w, h, imgData);
    result.provider = 'heuristic';
    result.source = 'heuristic';
    this.provider = 'heuristic';

    const inferenceMs = performance.now() - startMs;
    this.handleDepthResult(result, inferenceMs);
  }

  private handleDepthResult(result: DepthResult, inferenceMs: number): void {
    const smoothedDepthTex = this.smoother.smooth(result, this.smoothingAlpha, this.mirrored);
    const colorTex = this.getActiveColorTexture();

    const now = performance.now();
    if (this.lastCompletionTime > 0) {
      const dt = Math.max(1, now - this.lastCompletionTime);
      this.emaIntervalMs =
        this.emaIntervalMs > 0 ? this.emaIntervalMs * 0.75 + dt * 0.25 : dt;
      this.currentHz = 1000 / this.emaIntervalMs;
    } else if (inferenceMs > 0) {
      this.currentHz = Math.min(60, 1000 / Math.max(16, inferenceMs));
    }
    this.lastCompletionTime = now;
    this.completedFrames++;

    if (!this.sourceEmitted && colorTex && this.onSourceReady) {
      this.sourceEmitted = true;
      const vw = this.video.videoWidth || 16;
      const vh = this.video.videoHeight || 9;
      this.onSourceReady({
        color: colorTex,
        depth: smoothedDepthTex,
        aspect: vw / vh,
      });
    }

    if (this.onTelemetry) {
      this.onTelemetry({
        hz: this.currentHz,
        inferenceMs,
        mode: this.mode,
        provider: this.provider,
      });
    }
  }

  private evaluatePerformance(inferenceMs: number): void {
    // Allow first frame for WebGPU/WASM shader/session warmup
    if (this.completedFrames <= 1 || this.mode === 'heuristic') {
      return;
    }

    const isSlow =
      inferenceMs > this.maxInferenceMs ||
      (this.completedFrames >= 3 && this.currentHz > 0 && this.currentHz < this.minHzThreshold);

    if (isSlow) {
      this.slowFrameStreak++;
      if (this.slowFrameStreak >= this.slowFrameCountThreshold) {
        this.mode = 'heuristic';
        this.provider = 'heuristic';
        this.onNotice?.(
          'Live depth switched to fast heuristic mode (model inference was below 3 Hz).'
        );
      }
    } else {
      this.slowFrameStreak = 0;
    }
  }
}
