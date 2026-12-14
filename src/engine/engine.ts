/**
 * ThreeParticleEngine - 3D WebGL Particle Engine for Drift
 * Implements the ParticleEngine interface using Three.js and custom GLSL shaders.
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type {
  AudioFrameData,
  BloomSettings,
  ColorMode,
  DepthResult,
  DepthTuningSettings,
  DofSettings,
  DriftBar,
  EngineRenderState,
  GradeSettings,
  LiveSourceInput,
  Look,
  LookApplyOptions,
  ModeName,
  OfflineRenderOptions,
  OverlaySettings,
  ParticleEngine,
  ParticleSettings,
  PointCloudData,
  TrackerPoint,
  UserDrawingPoint,
} from '../types';
import { FPSRegulator } from './fpsRegulator';
import { refineDepth, tuneDepth } from '../depth/postprocess';
import { getSafeAreaInsets } from '../utils/safeArea';
import {
  type BaseTracker,
  createDefaultParticles,
  extractImageData,
  MAX_PARTICLE_CAPACITY,
  sampleImageAndDepth,
  type SampledParticles,
  type SampleOptions,
} from './sampling';
import { PARTICLE_FRAGMENT_SHADER, PARTICLE_VERTEX_SHADER } from './shaders';
import {
  computeTrackerWorldPosition,
  type TrackerDisplacementParams,
} from '../overlays/trackerDisplacement';

export const MODE_INDICES: Record<ModeName, number> = {
  DRIFT: 0,
  SPLASH: 1,
  GATHER: 2,
  DEPTH: 3,
  TRAVEL: 4,
  SWARM: 5,
  MELT: 6,
};

export const COLOR_MODE_INDICES: Record<ColorMode, number> = {
  TRUE: 0,
  NEGATIVE: 1,
  ON_WHITE: 2,
};

export const MAX_PITCH = (Math.PI * 85) / 180; // ~1.4835 rad (±85 deg)
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 12.0;
const MAX_TILT_YAW = (Math.PI * 35) / 180;

// Calibrated so DEFAULT settings (450k pts, pointSize 1.0, intensity 1.35, zoom 1.0,
// imageAspect 1.0) at 1920x917 yield coverage * intensity = 2.387414 -> alphaNorm = 1.0.
const EXPOSURE_CAL = 2.387413891176473;

function finiteClamp(value: unknown, min: number, max: number, fallback: number): number {
  const num = typeof value === 'number' && Number.isFinite(value) ? value : fallback;
  return THREE.MathUtils.clamp(num, min, max);
}

const DEFAULT_GRADE: GradeSettings = {
  mix: 0,
  a: '#050506',
  b: '#808080',
  c: '#ffffff',
};

function normalizeHex(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function setVec3FromHex(target: THREE.Vector3, hex: string): THREE.Vector3 {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const num = parseInt(clean, 16);
  if (Number.isNaN(num)) return target;
  target.set(((num >> 16) & 0xff) / 255, ((num >> 8) & 0xff) / 255, (num & 0xff) / 255);
  return target;
}

const DEFAULT_LOOK: Look = {
  v: 1,
  mode: 'DRIFT',
  colorMode: 'TRUE',
  intensity: 1.35,
  pointSize: 1.0,
  depthScale: 0.3,
  noiseSpeed: 0.6,
  noiseFrequency: 1.2,
  noiseStrength: 0.8,
  splashStrength: 1.5,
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
  drift: { x: 0.65, y: 0, feather: 0.35 },
  depth: { gamma: 1, contrast: 1, nearClip: 0, farClip: 1, invert: false, edgeSmooth: 0.4 },
  dof: { amount: 0, focus: 0.5, range: 0.12 },
  bloom: { enabled: false, strength: 0.6, threshold: 0.6 },
  grade: { ...DEFAULT_GRADE },
  view: { zoom: 1.0, panX: 0, panY: 0, yaw: 0, pitch: 0 },
};

function wrapAngle(angle: number): number {
  let wrapped = (((angle + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  if (wrapped <= -Math.PI) wrapped += 2 * Math.PI;
  return wrapped;
}

export class ThreeParticleEngine implements ParticleEngine {
  public readonly canvas: HTMLCanvasElement;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private geometry: THREE.BufferGeometry;
  private material: THREE.ShaderMaterial;
  private points: THREE.Points;

  private settings: ParticleSettings;
  private fpsRegulator: FPSRegulator;

  private width: number = 800;
  private height: number = 600;
  private dpr: number = 1.0;

  // Trackers and interactive state
  private baseTrackers: BaseTracker[] = [];
  private hasPointerMoved: boolean = false;
  private pointerState = {
    x: 400,
    y: 300,
    isDown: false,
    vx: 0,
    vy: 0,
  };
  private lastContentCenter = { x: 0, y: 0 };
  private pointerWorld = new THREE.Vector2(0, 0);
  private lastPointerWorld = new THREE.Vector2(0, 0);
  private lastPointerTime: number = 0;
  private lastBurstAt: number = -100;
  private orientation = new THREE.Vector2(0, 0);
  private impulseStrength: number = 0.0;
  private impulseCenter = new THREE.Vector2(0, 0);

  // Transitions
  private prevMode: ModeName = 'DRIFT';
  private modeTransitionStartTime: number = 0;
  private modeTransitionDuration: number = 500;

  private isMorphing: boolean = false;
  private morphStartTime: number = 0;
  private morphDuration: number = 800;
  private currentDataCount: number = MAX_PARTICLE_CAPACITY;
  private lastPixels: HTMLCanvasElement | ImageBitmap | ImageData | null = null;
  private lastDepth: DepthResult | null = null;
  private cachedTunedDepth: DepthResult | null = null;
  private rawDepth: DepthResult | null = null;

  // Post-processing (optional half-res bloom)
  private bloomComposer: EffectComposer | null = null;
  private bloomRenderPass: RenderPass | null = null;
  private bloomPass: UnrealBloomPass | null = null;
  private bloomOutputPass: OutputPass | null = null;
  private offlineCanvas: HTMLCanvasElement | null = null;
  private cachedImageData: ImageData | null = null;
  private edgeSmoothTimer: ReturnType<typeof setTimeout> | null = null;
  private imageAspect: number = 1.0;
  private stillImageAspect: number = 1.0;
  private stillDataCount: number = MAX_PARTICLE_CAPACITY;
  private isLiveSource: boolean = false;
  private baseCamZ = 2.0;
  private travelBlend: number = 0;
  private alphaNorm: number = 1.0;

  // Spherical orbit, pan, and zoom state
  private view = {
    zoom: 1,
    zoomT: 1,
    panX: 0,
    panY: 0,
    panTX: 0,
    panTY: 0,
    yaw: 0,
    yawT: 0,
    pitch: 0,
    pitchT: 0,
  };
  private tiltYawTarget: number = 0;
  private tiltPitchTarget: number = 0;
  private tiltYaw: number = 0;
  private tiltPitch: number = 0;

  // Render timing & caching
  private startMs: number = typeof performance !== 'undefined' ? performance.now() : Date.now();
  private lastTime: number = -1;
  private paused: boolean = false;
  private pausedAtMs: number = 0;
  private accumulatedPauseMs: number = 0;
  private latestRenderState: EngineRenderState | null = null;
  private tempVec = new THREE.Vector3();
  private tempRay = new THREE.Ray();
  private tempHit = new THREE.Vector3();
  private readonly zPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  private tempDriftAxis = new THREE.Vector2(1, 0);

  // Drift state
  public drift = { pos: 0.65, angleDeg: 0, feather: 0.35 };
  private posSmooth: number = 0.65;
  private isDriftDragging: boolean = false;
  private currentDriftBar: DriftBar | null = null;

  // Settings change subscribers
  private changeListeners = new Set<(settings: ParticleSettings) => void>();
  private isSettingBatch: boolean = false;

  constructor(canvas?: HTMLCanvasElement, initialSettings?: Partial<ParticleSettings>) {
    this.canvas = canvas ?? document.createElement('canvas');

    const isDebug =
      (typeof window !== 'undefined' && window.location.search.includes('debug')) ||
      !!initialSettings?.debug;

    const isCoarse =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(pointer: coarse)').matches;

    const defaultQuality: 'STANDARD' | 'HIGH' | 'ULTRA' = isCoarse
      ? 'STANDARD'
      : 'HIGH';
    const defaultParticleCount = isCoarse ? 200_000 : 450_000;

    // Default settings
    this.settings = {
      particleCount: initialSettings?.particleCount ?? defaultParticleCount,
      pointSize: initialSettings?.pointSize ?? 1.0,
      depthScale: initialSettings?.depthScale ?? 0.3,
      intensity: initialSettings?.intensity ?? 1.35,
      quality: initialSettings?.quality ?? defaultQuality,
      noiseSpeed: initialSettings?.noiseSpeed ?? 0.6,
      noiseFrequency: initialSettings?.noiseFrequency ?? 1.2,
      noiseStrength: initialSettings?.noiseStrength ?? 0.8,
      splashStrength: initialSettings?.splashStrength ?? 1.5,
      mode: initialSettings?.mode ?? 'DRIFT',
      colorMode: initialSettings?.colorMode ?? 'TRUE',
      overlays: initialSettings?.overlays ?? {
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
      },
      adaptiveFPS: initialSettings?.adaptiveFPS ?? true,
      depth: {
        gamma: initialSettings?.depth?.gamma ?? 1,
        contrast: initialSettings?.depth?.contrast ?? 1,
        nearClip: initialSettings?.depth?.nearClip ?? 0,
        farClip: initialSettings?.depth?.farClip ?? 1,
        invert: initialSettings?.depth?.invert ?? false,
        edgeSmooth: initialSettings?.depth?.edgeSmooth ?? 0.4,
      },
      dof: {
        amount: initialSettings?.dof?.amount ?? 0,
        focus: initialSettings?.dof?.focus ?? 0.5,
        range: initialSettings?.dof?.range ?? 0.12,
      },
      bloom: {
        enabled: initialSettings?.bloom?.enabled ?? false,
        strength: initialSettings?.bloom?.strength ?? 0.6,
        threshold: initialSettings?.bloom?.threshold ?? 0.6,
      },
      grade: {
        mix: finiteClamp(initialSettings?.grade?.mix, 0.0, 1.0, DEFAULT_GRADE.mix),
        a: normalizeHex(initialSettings?.grade?.a, DEFAULT_GRADE.a),
        b: normalizeHex(initialSettings?.grade?.b, DEFAULT_GRADE.b),
        c: normalizeHex(initialSettings?.grade?.c, DEFAULT_GRADE.c),
      },
      tiltToLook: initialSettings?.tiltToLook ?? false,
      modelId: initialSettings?.modelId ?? 'v2-small',
      debug: isDebug,
      centerOnContent: initialSettings?.centerOnContent ?? true,
    };

    this.fpsRegulator = new FPSRegulator(this.settings.particleCount, this.settings.adaptiveFPS);

    // Initial width & height
    this.width = this.canvas.clientWidth || 800;
    this.height = this.canvas.clientHeight || 600;
    this.pointerState.x = this.width / 2;
    this.pointerState.y = this.height / 2;
    this.dpr = this.effectivePixelRatio();

    // Three.js renderer
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: false,
      alpha: true,
      powerPreference: 'high-performance',
      stencil: false,
      depth: true,
      preserveDrawingBuffer: true,
    });
    this.renderer.toneMapping = THREE.NoToneMapping;
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    this.renderer.setPixelRatio(this.dpr);
    this.renderer.setSize(this.width, this.height, false);

    // Camera setup
    this.camera = new THREE.PerspectiveCamera(50, this.width / this.height, 0.1, 50);
    this.fitCamera();

    // Scene
    this.scene = new THREE.Scene();

    // Geometry buffers for MAX_PARTICLE_CAPACITY
    this.geometry = new THREE.BufferGeometry();
    const capacity = MAX_PARTICLE_CAPACITY;

    const positions = new Float32Array(capacity * 3);
    const targetPositions = new Float32Array(capacity * 3);
    const colors = new Float32Array(capacity * 3);
    const targetColors = new Float32Array(capacity * 3);
    const randomSeeds = new Float32Array(capacity * 2);
    const saliences = new Float32Array(capacity);
    const targetSaliences = new Float32Array(capacity);
    const sourceDepths = new Float32Array(capacity);
    const targetDepths = new Float32Array(capacity);

    this.geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    this.geometry.setAttribute('targetPosition', new THREE.BufferAttribute(targetPositions, 3));
    this.geometry.setAttribute('sourceColor', new THREE.BufferAttribute(colors, 3));
    this.geometry.setAttribute('targetColor', new THREE.BufferAttribute(targetColors, 3));
    this.geometry.setAttribute('randomSeed', new THREE.BufferAttribute(randomSeeds, 2));
    this.geometry.setAttribute('salience', new THREE.BufferAttribute(saliences, 1));
    this.geometry.setAttribute('targetSalience', new THREE.BufferAttribute(targetSaliences, 1));
    this.geometry.setAttribute('sourceDepth', new THREE.BufferAttribute(sourceDepths, 1));
    this.geometry.setAttribute('targetDepth', new THREE.BufferAttribute(targetDepths, 1));
    this.geometry.setAttribute('uvCoord', new THREE.BufferAttribute(this.createShuffledUvCoords(capacity), 2));

    // Shader Material
    this.material = new THREE.ShaderMaterial({
      vertexShader: PARTICLE_VERTEX_SHADER,
      fragmentShader: PARTICLE_FRAGMENT_SHADER,
      uniforms: {
        uTime: { value: 0.0 },
        uPointSize: { value: this.settings.pointSize },
        uDepthScale: { value: this.settings.depthScale },
        uNoiseSpeed: { value: this.settings.noiseSpeed },
        uNoiseFrequency: { value: this.settings.noiseFrequency },
        uNoiseStrength: { value: this.settings.noiseStrength },
        uSplashStrength: { value: this.settings.splashStrength },
        uMode: { value: MODE_INDICES[this.settings.mode] },
        uPrevMode: { value: MODE_INDICES[this.settings.mode] },
        uModeTransition: { value: 1.0 },
        uColorMode: { value: COLOR_MODE_INDICES[this.settings.colorMode] },
        uPointer: { value: new THREE.Vector3(999, 999, 0) },
        uPointerVelocity: { value: new THREE.Vector2(0, 0) },
        uPointerRadius: { value: 0.5 },
        uBurst: { value: new THREE.Vector3(0, 0, -100) },
        uAttractor: { value: new THREE.Vector3(0, 0, 0.6) },
        uOrientation: { value: new THREE.Vector2(0, 0) },
        uPixelRatio: { value: this.dpr },
        uZoom: { value: this.view.zoom },
        uIntensity: { value: this.settings.intensity },
        uMorphProgress: { value: 0.0 },
        uImpulseCenter: { value: new THREE.Vector2(0, 0) },
        uImpulseStrength: { value: 0.0 },
        uDebug: { value: isDebug ? 1 : 0 },
        uDriftAxis: { value: new THREE.Vector2(1, 0) },
        uDriftOrigin: { value: 0 },
        uDriftFeather: { value: 0.35 },
        uDepthGamma: { value: this.settings.depth.gamma },
        uDepthContrast: { value: this.settings.depth.contrast },
        uDepthClip: {
          value: new THREE.Vector2(this.settings.depth.nearClip, this.settings.depth.farClip),
        },
        uDepthInvert: { value: this.settings.depth.invert ? 1.0 : 0.0 },
        uFocus: { value: this.settings.dof.focus },
        uFocusRange: { value: this.settings.dof.range },
        uDofAmount: { value: this.settings.dof.amount },
        uAlphaNorm: { value: 1.0 },
        uAudioBass: { value: 0.0 },
        uAudioMid: { value: 0.0 },
        uAudioTreble: { value: 0.0 },
        uBeat: { value: 0.0 },
        uGradA: { value: setVec3FromHex(new THREE.Vector3(), this.settings.grade?.a ?? DEFAULT_GRADE.a) },
        uGradB: { value: setVec3FromHex(new THREE.Vector3(), this.settings.grade?.b ?? DEFAULT_GRADE.b) },
        uGradC: { value: setVec3FromHex(new THREE.Vector3(), this.settings.grade?.c ?? DEFAULT_GRADE.c) },
        uGradMix: { value: this.settings.grade?.mix ?? DEFAULT_GRADE.mix },
        uUseLiveTex: { value: 0.0 },
        uColorTex: { value: null },
        uDepthTex: { value: null },
        uLiveAspect: { value: 1.0 },
      },
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending:
        this.settings.colorMode === 'ON_WHITE' ? THREE.NormalBlending : THREE.CustomBlending,
      blendSrc: THREE.SrcAlphaFactor,
      blendDst: THREE.OneFactor,
      blendEquation: THREE.AddEquation,
    });

    this.points = new THREE.Points(this.geometry, this.material);
    this.points.frustumCulled = false;
    this.scene.add(this.points);

    // Initial default particles: allocate full capacity so all buffer indices are populated
    const defaultData = createDefaultParticles(MAX_PARTICLE_CAPACITY);
    this.applySampledData(defaultData, false);

    // Initial clear color
    this.updateClearColor(this.settings.colorMode);
  }

  private createShuffledUvCoords(capacity: number): Float32Array {
    const uvCoords = new Float32Array(capacity * 2);
    const cols = Math.ceil(Math.sqrt(capacity));
    const rows = Math.ceil(capacity / cols);

    let idx = 0;
    for (let gy = 0; gy < rows && idx < capacity; gy++) {
      for (let gx = 0; gx < cols && idx < capacity; gx++) {
        const u = Math.min(1, Math.max(0, (gx + 0.5 + (Math.random() - 0.5) * 0.85) / cols));
        const v = Math.min(1, Math.max(0, (gy + 0.5 + (Math.random() - 0.5) * 0.85) / rows));
        const i2 = idx * 2;
        uvCoords[i2] = u;
        uvCoords[i2 + 1] = v;
        idx++;
      }
    }

    for (let i = capacity - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      if (i === j) continue;
      const i2 = i * 2;
      const j2 = j * 2;
      const tu = uvCoords[i2];
      const tv = uvCoords[i2 + 1];
      uvCoords[i2] = uvCoords[j2];
      uvCoords[i2 + 1] = uvCoords[j2 + 1];
      uvCoords[j2] = tu;
      uvCoords[j2 + 1] = tv;
    }

    return uvCoords;
  }

  private effectivePixelRatio(): number {
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const ss = { STANDARD: 1, HIGH: 2, ULTRA: 3 }[this.settings.quality];
    const cap = Math.sqrt(14e6 / Math.max(1, this.width * this.height));
    return Math.max(1, Math.min(Math.max(dpr, ss), cap));
  }

  private fitCamera(aspect?: number, ignoreSafeArea: boolean = false): void {
    if (aspect !== undefined) {
      this.imageAspect = aspect;
    }
    if (!this.camera) return;
    const t = Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2);
    const viewAspect = this.width / Math.max(1, this.height);
    const fill = 0.82;

    if (ignoreSafeArea) {
      this.camera.clearViewOffset();
      const distH = 0.5 / (t * fill);
      const distW = (0.5 * this.imageAspect) / (t * viewAspect * fill);
      this.baseCamZ = Math.max(distH, distW);
      this.updateCamera(0.016, (performance.now() - this.startMs) / 1000, 0);
      return;
    }

    const insets = getSafeAreaInsets(this.height);
    const safeH = Math.max(120, this.height - insets.top - insets.bottom);
    const safeHeightRatio = safeH / Math.max(1, this.height);

    const distH = 0.5 / (t * fill * safeHeightRatio);
    const distW = (0.5 * this.imageAspect) / (t * viewAspect * fill);
    this.baseCamZ = Math.max(distH, distW);

    // Vertically center the subject within [insets.top, height - insets.bottom]
    const offsetY = (insets.bottom - insets.top) * 0.5;
    if (Math.abs(offsetY) > 0.5) {
      this.camera.setViewOffset(this.width, this.height, 0, offsetY, this.width, this.height);
    } else {
      this.camera.clearViewOffset();
    }

    this.updateCamera(0.016, (performance.now() - this.startMs) / 1000, 0);
  }

  private updateClearColor(colorMode: ColorMode): void {
    if (colorMode === 'ON_WHITE') {
      const white = new THREE.Color().setRGB(
        0xfc / 255,
        0xfc / 255,
        0xfd / 255,
        THREE.LinearSRGBColorSpace
      );
      this.renderer.setClearColor(white, 1.0);
      this.material.blending = THREE.NormalBlending;
    } else {
      const dark = new THREE.Color().setRGB(
        0x05 / 255,
        0x05 / 255,
        0x06 / 255,
        THREE.LinearSRGBColorSpace
      );
      this.renderer.setClearColor(dark, 1.0);
      this.material.blending = THREE.CustomBlending;
      this.material.blendSrc = THREE.SrcAlphaFactor;
      this.material.blendDst = THREE.OneFactor;
      this.material.blendEquation = THREE.AddEquation;
    }
    this.material.needsUpdate = true;
  }

  private triggerBurst(x: number, y: number): void {
    const t = (performance.now() - this.startMs) / 1000;
    this.material.uniforms.uBurst.value.set(x, y, t);
    this.lastBurstAt = t;
  }

  private applySampledData(data: SampledParticles, morph: boolean = true): void {
    const posAttr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    const tgtPosAttr = this.geometry.getAttribute('targetPosition') as THREE.BufferAttribute;
    const colAttr = this.geometry.getAttribute('sourceColor') as THREE.BufferAttribute;
    const tgtColAttr = this.geometry.getAttribute('targetColor') as THREE.BufferAttribute;
    const seedAttr = this.geometry.getAttribute('randomSeed') as THREE.BufferAttribute;
    const salAttr = this.geometry.getAttribute('salience') as THREE.BufferAttribute;
    const tgtSalAttr = this.geometry.getAttribute('targetSalience') as THREE.BufferAttribute;
    const depAttr = this.geometry.getAttribute('sourceDepth') as THREE.BufferAttribute;
    const tgtDepAttr = this.geometry.getAttribute('targetDepth') as THREE.BufferAttribute;

    const count = Math.max(1, Math.min(MAX_PARTICLE_CAPACITY, data.count));

    if (morph) {
      // Current rendered positions become source, new data becomes target
      (tgtPosAttr.array as Float32Array).set(data.positions.subarray(0, count * 3));
      (tgtColAttr.array as Float32Array).set(data.colors.subarray(0, count * 3));
      (tgtSalAttr.array as Float32Array).set(data.saliences.subarray(0, count));
      (tgtDepAttr.array as Float32Array).set(data.depths.subarray(0, count));

      tgtPosAttr.needsUpdate = true;
      tgtColAttr.needsUpdate = true;
      tgtSalAttr.needsUpdate = true;
      tgtDepAttr.needsUpdate = true;

      if (data.randomSeeds) {
        (seedAttr.array as Float32Array).set(data.randomSeeds.subarray(0, count * 2));
        seedAttr.needsUpdate = true;
      }

      // If particle count increased, populate source buffers for new particles
      if (count > this.currentDataCount) {
        const start = this.currentDataCount;
        (posAttr.array as Float32Array).set(data.positions.subarray(start * 3, count * 3), start * 3);
        (colAttr.array as Float32Array).set(data.colors.subarray(start * 3, count * 3), start * 3);
        (salAttr.array as Float32Array).set(data.saliences.subarray(start, count), start);
        (depAttr.array as Float32Array).set(data.depths.subarray(start, count), start);

        posAttr.needsUpdate = true;
        colAttr.needsUpdate = true;
        salAttr.needsUpdate = true;
        depAttr.needsUpdate = true;
      }

      this.currentDataCount = count;
      this.stillDataCount = count;
      this.isMorphing = true;
      this.morphStartTime = performance.now();
      this.morphDuration = 800;
    } else {
      (posAttr.array as Float32Array).set(data.positions.subarray(0, count * 3));
      (tgtPosAttr.array as Float32Array).set(data.positions.subarray(0, count * 3));
      (colAttr.array as Float32Array).set(data.colors.subarray(0, count * 3));
      (tgtColAttr.array as Float32Array).set(data.colors.subarray(0, count * 3));
      (seedAttr.array as Float32Array).set(data.randomSeeds.subarray(0, count * 2));
      (salAttr.array as Float32Array).set(data.saliences.subarray(0, count));
      (tgtSalAttr.array as Float32Array).set(data.saliences.subarray(0, count));
      (depAttr.array as Float32Array).set(data.depths.subarray(0, count));
      (tgtDepAttr.array as Float32Array).set(data.depths.subarray(0, count));

      posAttr.needsUpdate = true;
      tgtPosAttr.needsUpdate = true;
      colAttr.needsUpdate = true;
      tgtColAttr.needsUpdate = true;
      seedAttr.needsUpdate = true;
      salAttr.needsUpdate = true;
      tgtSalAttr.needsUpdate = true;
      depAttr.needsUpdate = true;
      tgtDepAttr.needsUpdate = true;

      this.material.uniforms.uMorphProgress.value = 0.0;
      this.isMorphing = false;
      this.currentDataCount = count;
      this.stillDataCount = count;
    }

    if (data.aspect) {
      this.imageAspect = data.aspect;
      this.stillImageAspect = data.aspect;
      this.fitCamera();
      this.clampPan();
    }

    if (data.contentCenter) {
      this.lastContentCenter = { ...data.contentCenter };
    }

    this.baseTrackers = data.trackers;
    if (this.baseTrackers.length > 0) {
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let i = 0; i < this.baseTrackers.length; i++) {
        const d = this.baseTrackers[i].rawDepth;
        if (d < minZ) minZ = d;
        if (d > maxZ) maxZ = d;
      }
      console.log(
        `[Drift Engine] Trackers updated: count=${this.baseTrackers.length}, zMin=${minZ.toFixed(4)}, zMax=${maxZ.toFixed(4)}, zSpan=${(maxZ - minZ).toFixed(4)}`
      );
    }
    const effectiveCount = this.fpsRegulator
      ? Math.min(count, this.fpsRegulator.getEffectiveParticleCount())
      : Math.min(count, this.settings.particleCount);
    this.geometry.setDrawRange(0, effectiveCount);
  }

  public setImage(
    pixels: HTMLCanvasElement | ImageBitmap | ImageData,
    depth: DepthResult,
    options?: number | SampleOptions
  ): void {
    if (this.edgeSmoothTimer !== null) {
      clearTimeout(this.edgeSmoothTimer);
      this.edgeSmoothTimer = null;
    }
    this.rawDepth = depth;
    this.cachedImageData = extractImageData(pixels, 2048);
    const refinedDepth = refineDepth(
      depth,
      this.cachedImageData,
      this.settings.depth.edgeSmooth
    );
    this.lastPixels = this.cachedImageData;
    this.lastDepth = refinedDepth;
    this.cachedTunedDepth = null;
    void options;
    // Always sample at full MAX_PARTICLE_CAPACITY; the user's particleCount only changes the draw range
    const targetCount = MAX_PARTICLE_CAPACITY;
    const sampled = sampleImageAndDepth(this.cachedImageData, refinedDepth, targetCount);
    this.isLiveSource = false;
    this.material.uniforms.uUseLiveTex.value = 0.0;
    this.material.uniforms.uColorTex.value = null;
    this.material.uniforms.uDepthTex.value = null;

    this.imageAspect = sampled.aspect || (pixels.width / Math.max(1, pixels.height)) || 1.0;
    this.stillImageAspect = this.imageAspect;
    this.lastContentCenter = sampled.contentCenter || { x: 0, y: 0 };

    // Reset pan, yaw, pitch, and zoom on every setImage
    this.view.yaw = 0;
    this.view.yawT = 0;
    this.view.pitch = 0;
    this.view.pitchT = 0;
    this.view.zoom = 1.0;
    this.view.zoomT = 1.0;

    this.applyCenterOnContent(true);
    this.fitCamera();
    this.clampPan();
    this.applySampledData(sampled, true);
  }

  public setLiveSource(source: LiveSourceInput): void {
    const { color, depth, aspect } = source;
    color.minFilter = THREE.LinearFilter;
    color.magFilter = THREE.LinearFilter;
    color.generateMipmaps = false;
    color.needsUpdate = true;

    depth.minFilter = THREE.LinearFilter;
    depth.magFilter = THREE.LinearFilter;
    depth.generateMipmaps = false;
    depth.needsUpdate = true;

    const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 1.0;
    this.material.uniforms.uColorTex.value = color;
    this.material.uniforms.uDepthTex.value = depth;
    this.material.uniforms.uLiveAspect.value = safeAspect;
    this.material.uniforms.uUseLiveTex.value = 1.0;
    this.material.needsUpdate = true;

    this.isLiveSource = true;
    this.currentDataCount = MAX_PARTICLE_CAPACITY;
    this.imageAspect = safeAspect;
    this.isMorphing = false;
    this.material.uniforms.uMorphProgress.value = 0.0;

    this.fitCamera();
    this.clampPan();

    const effectiveCount = this.fpsRegulator
      ? Math.min(this.currentDataCount, this.fpsRegulator.getEffectiveParticleCount())
      : Math.min(this.currentDataCount, this.settings.particleCount);
    this.geometry.setDrawRange(0, effectiveCount);
  }

  public clearLiveSource(): void {
    if (!this.isLiveSource) {
      this.material.uniforms.uUseLiveTex.value = 0.0;
      return;
    }

    this.isLiveSource = false;
    this.material.uniforms.uUseLiveTex.value = 0.0;
    this.material.uniforms.uColorTex.value = null;
    this.material.uniforms.uDepthTex.value = null;
    this.material.needsUpdate = true;

    this.currentDataCount = this.stillDataCount;
    this.imageAspect = this.stillImageAspect;
    this.fitCamera();
    this.clampPan();

    this.material.uniforms.uMorphProgress.value = 0.0;
    this.isMorphing = true;
    this.morphStartTime = performance.now();
    this.morphDuration = 800;

    const effectiveCount = this.fpsRegulator
      ? Math.min(this.currentDataCount, this.fpsRegulator.getEffectiveParticleCount())
      : Math.min(this.currentDataCount, this.settings.particleCount);
    this.geometry.setDrawRange(0, effectiveCount);
  }

  private applyCenterOnContent(immediate: boolean = false): void {
    if (this.settings.centerOnContent) {
      const limX = 0.25 * this.imageAspect;
      const limY = 0.2;
      const targetX = THREE.MathUtils.clamp(this.lastContentCenter.x, -limX, limX);
      const targetY = THREE.MathUtils.clamp(this.lastContentCenter.y, -limY, limY);
      this.view.panTX = targetX;
      this.view.panTY = targetY;
      if (immediate) {
        this.view.panX = targetX;
        this.view.panY = targetY;
      }
    } else {
      this.view.panTX = 0;
      this.view.panTY = 0;
      if (immediate) {
        this.view.panX = 0;
        this.view.panY = 0;
      }
    }
  }

  public setSettings(settings: Partial<ParticleSettings>): void {
    const wasInBatch = this.isSettingBatch;
    this.isSettingBatch = true;
    try {
      if (settings.particleCount !== undefined) {
        this.settings.particleCount = settings.particleCount;
        this.fpsRegulator.setTargetCount(settings.particleCount);
        const effectiveCount = this.fpsRegulator.getEffectiveParticleCount();
        if (this.lastPixels && this.lastDepth && settings.particleCount > this.currentDataCount) {
          const sampled = sampleImageAndDepth(this.lastPixels, this.lastDepth, settings.particleCount);
          this.applySampledData(sampled, false);
        }
        this.geometry.setDrawRange(0, effectiveCount);
      }

      if (settings.pointSize !== undefined) {
        this.settings.pointSize = finiteClamp(settings.pointSize, 0.6, 2.4, this.settings.pointSize);
        this.material.uniforms.uPointSize.value = this.settings.pointSize;
      }

      if (settings.depthScale !== undefined) {
        this.settings.depthScale = finiteClamp(settings.depthScale, 0.0, 1.0, this.settings.depthScale);
        this.material.uniforms.uDepthScale.value = this.settings.depthScale;
      }

      if (settings.intensity !== undefined) {
        this.settings.intensity = finiteClamp(settings.intensity, 0.5, 1.8, this.settings.intensity);
        this.material.uniforms.uIntensity.value = this.settings.intensity;
      }

      if (settings.quality !== undefined) {
        this.settings.quality = settings.quality;
        const targetDpr = this.effectivePixelRatio();
        this.dpr = targetDpr;
        this.renderer.setPixelRatio(targetDpr);
        this.renderer.setSize(this.width, this.height, false);
        this.material.uniforms.uPixelRatio.value = targetDpr;
        this.resizeBloomComposer();
      }

      if (settings.noiseSpeed !== undefined) {
        this.settings.noiseSpeed = finiteClamp(settings.noiseSpeed, 0.0, 2.5, this.settings.noiseSpeed);
        this.material.uniforms.uNoiseSpeed.value = this.settings.noiseSpeed;
      }

      if (settings.noiseFrequency !== undefined) {
        this.settings.noiseFrequency = finiteClamp(settings.noiseFrequency, 0.1, 5.0, this.settings.noiseFrequency);
        this.material.uniforms.uNoiseFrequency.value = this.settings.noiseFrequency;
      }

      if (settings.noiseStrength !== undefined) {
        this.settings.noiseStrength = finiteClamp(settings.noiseStrength, 0.0, 3.0, this.settings.noiseStrength);
        this.material.uniforms.uNoiseStrength.value = this.settings.noiseStrength;
      }

      if (settings.splashStrength !== undefined) {
        this.settings.splashStrength = finiteClamp(settings.splashStrength, 0.2, 4.0, this.settings.splashStrength);
        this.material.uniforms.uSplashStrength.value = this.settings.splashStrength;
      }

      if (settings.mode !== undefined && settings.mode !== this.settings.mode) {
        this.setMode(settings.mode);
      }

      if (settings.colorMode !== undefined && settings.colorMode !== this.settings.colorMode) {
        this.setColorMode(settings.colorMode);
      }

      if (settings.adaptiveFPS !== undefined) {
        this.settings.adaptiveFPS = settings.adaptiveFPS;
        this.fpsRegulator.setEnabled(settings.adaptiveFPS);
      }

      if (settings.depth !== undefined) {
        const prevEdgeSmooth = this.settings.depth.edgeSmooth;
        this.settings.depth = { ...this.settings.depth, ...settings.depth };
        this.cachedTunedDepth = null;
        this.material.uniforms.uDepthGamma.value = this.settings.depth.gamma;
        this.material.uniforms.uDepthContrast.value = this.settings.depth.contrast;
        this.material.uniforms.uDepthClip.value.set(
          this.settings.depth.nearClip,
          this.settings.depth.farClip
        );
        this.material.uniforms.uDepthInvert.value = this.settings.depth.invert ? 1.0 : 0.0;

        if (
          settings.depth.edgeSmooth !== undefined &&
          settings.depth.edgeSmooth !== prevEdgeSmooth &&
          this.rawDepth &&
          this.cachedImageData
        ) {
          if (this.edgeSmoothTimer !== null) {
            clearTimeout(this.edgeSmoothTimer);
          }
          this.edgeSmoothTimer = setTimeout(() => {
            this.edgeSmoothTimer = null;
            if (!this.rawDepth || !this.cachedImageData) return;
            const refined = refineDepth(
              this.rawDepth,
              this.cachedImageData,
              this.settings.depth.edgeSmooth
            );
            this.lastDepth = refined;
            this.cachedTunedDepth = null;
            const sampled = sampleImageAndDepth(
              this.cachedImageData,
              refined,
              MAX_PARTICLE_CAPACITY
            );
            this.applySampledData(sampled, true);
            this.emitChange();
          }, 200);
        }
      }

      if (settings.grade !== undefined) {
        const cur = this.settings.grade ?? DEFAULT_GRADE;
        const next: GradeSettings = {
          mix: finiteClamp(settings.grade.mix, 0.0, 1.0, cur.mix),
          a: normalizeHex(settings.grade.a, cur.a),
          b: normalizeHex(settings.grade.b, cur.b),
          c: normalizeHex(settings.grade.c, cur.c),
        };
        this.settings.grade = next;
        setVec3FromHex(this.material.uniforms.uGradA.value, next.a);
        setVec3FromHex(this.material.uniforms.uGradB.value, next.b);
        setVec3FromHex(this.material.uniforms.uGradC.value, next.c);
        this.material.uniforms.uGradMix.value = next.mix;
      }

      if (settings.dof !== undefined) {
        const mergedDof = { ...this.settings.dof, ...settings.dof };
        this.settings.dof = {
          amount: finiteClamp(mergedDof.amount, 0.0, 0.7, this.settings.dof.amount),
          focus: finiteClamp(mergedDof.focus, 0.0, 1.0, this.settings.dof.focus),
          range: finiteClamp(mergedDof.range, 0.02, 0.5, this.settings.dof.range),
        };
        this.material.uniforms.uFocus.value = this.settings.dof.focus;
        this.material.uniforms.uFocusRange.value = this.settings.dof.range;
        this.material.uniforms.uDofAmount.value = this.settings.dof.amount;
      }

      if (settings.bloom !== undefined) {
        const mergedBloom = { ...this.settings.bloom, ...settings.bloom };
        this.settings.bloom = {
          enabled: !!mergedBloom.enabled,
          strength: finiteClamp(mergedBloom.strength, 0.0, 0.9, this.settings.bloom.strength),
          threshold: finiteClamp(mergedBloom.threshold, 0.4, 0.95, this.settings.bloom.threshold),
        };
      }

      if (settings.tiltToLook !== undefined) {
        this.settings.tiltToLook = settings.tiltToLook;
        if (!settings.tiltToLook) {
          this.tiltYawTarget = 0;
          this.tiltPitchTarget = 0;
          this.orientation.set(0, 0);
          this.material.uniforms.uOrientation.value.set(0, 0);
        }
      }

      if (settings.modelId !== undefined) {
        this.settings.modelId = settings.modelId;
      }

      if (settings.debug !== undefined) {
        this.settings.debug = settings.debug;
        this.material.uniforms.uDebug.value = settings.debug ? 1 : 0;
      }

      if (settings.centerOnContent !== undefined) {
        const changed = this.settings.centerOnContent !== settings.centerOnContent;
        this.settings.centerOnContent = settings.centerOnContent;
        if (changed) {
          this.applyCenterOnContent(false);
        }
      }

      if (settings.overlays !== undefined) {
        this.settings.overlays = {
          ...this.settings.overlays,
          ...settings.overlays,
          active: {
            ...this.settings.overlays.active,
            ...(settings.overlays.active || {}),
          },
        };
      }
    } finally {
      this.isSettingBatch = wasInBatch;
    }

    if (!wasInBatch) {
      this.emitChange();
    }
  }

  public getSettings(): ParticleSettings {
    return {
      ...this.settings,
      depth: { ...this.settings.depth },
      dof: { ...this.settings.dof },
      bloom: { ...this.settings.bloom },
      overlays: {
        ...this.settings.overlays,
        active: { ...this.settings.overlays.active },
      },
    };
  }

  public onChange(listener: (settings: ParticleSettings) => void): () => void {
    this.changeListeners.add(listener);
    return () => {
      this.changeListeners.delete(listener);
    };
  }

  private emitChange(): void {
    if (this.changeListeners.size === 0) return;
    const snapshot = this.getSettings();
    for (const listener of this.changeListeners) {
      listener(snapshot);
    }
  }

  public getLook(): Look {
    const s = this.getSettings();
    const d = this.getDrift();
    const v = this.getView();
    return {
      v: 1,
      mode: s.mode,
      colorMode: s.colorMode,
      intensity: s.intensity,
      pointSize: s.pointSize,
      depthScale: s.depthScale,
      noiseSpeed: s.noiseSpeed,
      noiseFrequency: s.noiseFrequency,
      noiseStrength: s.noiseStrength,
      splashStrength: s.splashStrength,
      overlays: s.overlays,
      drift: { x: d.pos, y: d.angleDeg, feather: d.feather },
      depth: s.depth,
      dof: s.dof,
      bloom: s.bloom,
      grade: s.grade ? { ...s.grade } : { ...DEFAULT_GRADE },
      view: v,
    };
  }

  public applyLook(look: Look, options?: LookApplyOptions): void {
    const base = DEFAULT_LOOK;
    const rawOverlays = look.overlays;
    const overlays: OverlaySettings = {
      active: {
        ...base.overlays.active,
        ...(rawOverlays?.active ?? {}),
      },
      lineWeight: finiteClamp(rawOverlays?.lineWeight, 0.5, 4.0, base.overlays.lineWeight),
      trackerDensity: finiteClamp(rawOverlays?.trackerDensity, 0.1, 1.0, base.overlays.trackerDensity),
      linkDistanceThreshold: finiteClamp(
        rawOverlays?.linkDistanceThreshold,
        0.01,
        0.15,
        base.overlays.linkDistanceThreshold
      ),
      scanSpeed: finiteClamp(rawOverlays?.scanSpeed, 0.2, 3.0, base.overlays.scanSpeed),
      trailFade: finiteClamp(rawOverlays?.trailFade, 0.05, 0.5, base.overlays.trailFade),
      cropMarks:
        typeof rawOverlays?.cropMarks === 'boolean'
          ? rawOverlays.cropMarks
          : base.overlays.cropMarks,
    };

    const nearClip = finiteClamp(look.depth?.nearClip, 0.0, 0.95, base.depth.nearClip);
    const farClip = finiteClamp(
      look.depth?.farClip,
      Math.min(1.0, nearClip + 0.05),
      1.0,
      base.depth.farClip
    );
    const depth: DepthTuningSettings = {
      gamma: finiteClamp(look.depth?.gamma, 0.2, 3.0, base.depth.gamma),
      contrast: finiteClamp(look.depth?.contrast, 0.2, 3.0, base.depth.contrast),
      nearClip,
      farClip,
      invert: typeof look.depth?.invert === 'boolean' ? look.depth.invert : base.depth.invert,
      edgeSmooth: finiteClamp(look.depth?.edgeSmooth, 0.0, 1.0, base.depth.edgeSmooth),
    };

    const dof: DofSettings = {
      amount: finiteClamp(look.dof?.amount, 0.0, 0.7, base.dof.amount),
      focus: finiteClamp(look.dof?.focus, 0.0, 1.0, base.dof.focus),
      range: finiteClamp(look.dof?.range, 0.02, 0.5, base.dof.range),
    };

    const bloom: BloomSettings = {
      enabled:
        typeof look.bloom?.enabled === 'boolean' ? look.bloom.enabled : base.bloom.enabled,
      strength: finiteClamp(look.bloom?.strength, 0.0, 0.9, base.bloom.strength),
      threshold: finiteClamp(look.bloom?.threshold, 0.4, 0.95, base.bloom.threshold),
    };

    const baseGrade = base.grade ?? DEFAULT_GRADE;
    const grade: GradeSettings = {
      mix: finiteClamp(look.grade?.mix, 0.0, 1.0, baseGrade.mix),
      a: normalizeHex(look.grade?.a, baseGrade.a),
      b: normalizeHex(look.grade?.b, baseGrade.b),
      c: normalizeHex(look.grade?.c, baseGrade.c),
    };

    this.setSettings({
      mode: look.mode ?? base.mode,
      colorMode: look.colorMode ?? base.colorMode,
      intensity: finiteClamp(look.intensity, 0.5, 1.8, base.intensity),
      pointSize: finiteClamp(look.pointSize, 0.6, 2.4, base.pointSize),
      depthScale: finiteClamp(look.depthScale, 0.0, 1.0, base.depthScale),
      noiseSpeed: finiteClamp(look.noiseSpeed, 0.0, 2.5, base.noiseSpeed),
      noiseFrequency: finiteClamp(look.noiseFrequency, 0.1, 5.0, base.noiseFrequency),
      noiseStrength: finiteClamp(look.noiseStrength, 0.0, 3.0, base.noiseStrength),
      splashStrength: finiteClamp(look.splashStrength, 0.2, 4.0, base.splashStrength),
      overlays,
      depth,
      dof,
      bloom,
      grade,
    });

    const drift = {
      pos: finiteClamp(look.drift?.x, 0.0, 1.0, base.drift.x),
      angleDeg: finiteClamp(look.drift?.y, -360, 360, base.drift.y),
      feather: finiteClamp(look.drift?.feather, 0.01, 2.0, base.drift.feather),
    };
    this.setDrift(drift);

    const view = look.view ?? base.view;
    this.view.zoomT = finiteClamp(view.zoom, MIN_ZOOM, MAX_ZOOM, base.view.zoom);
    this.view.yawT = Number.isFinite(view.yaw) ? view.yaw : base.view.yaw;
    this.view.pitchT = finiteClamp(view.pitch, -MAX_PITCH, MAX_PITCH, base.view.pitch);
    this.view.panTX = Number.isFinite(view.panX) ? view.panX : base.view.panX;
    this.view.panTY = Number.isFinite(view.panY) ? view.panY : base.view.panY;
    this.clampPan();

    if (!options?.animate) {
      this.view.zoom = this.view.zoomT;
      this.view.yaw = this.view.yawT;
      this.view.pitch = this.view.pitchT;
      this.view.panX = this.view.panTX;
      this.view.panY = this.view.panTY;
    }
  }

  public setMode(mode: ModeName, transitionDurationMs: number = 600): void {
    if (this.settings.mode === mode) return;

    this.prevMode = this.settings.mode;
    this.settings.mode = mode;

    if (mode === 'SPLASH') {
      this.triggerBurst(0, 0);
    }

    this.modeTransitionStartTime = performance.now();
    this.modeTransitionDuration = Math.max(100, transitionDurationMs);

    this.material.uniforms.uPrevMode.value = MODE_INDICES[this.prevMode];
    this.material.uniforms.uMode.value = MODE_INDICES[mode];
    this.material.uniforms.uModeTransition.value = 0.0;

    if (!this.isSettingBatch) {
      this.emitChange();
    }
  }

  public setColorMode(colorMode: ColorMode): void {
    this.settings.colorMode = colorMode;
    this.material.uniforms.uColorMode.value = COLOR_MODE_INDICES[colorMode];
    this.updateClearColor(colorMode);

    if (!this.isSettingBatch) {
      this.emitChange();
    }
  }

  public screenToWorld(x: number, y: number): THREE.Vector2 | null {
    let px = x;
    let py = y;
    if (typeof this.canvas?.getBoundingClientRect === 'function') {
      const rect = this.canvas.getBoundingClientRect();
      if (
        (rect.left !== 0 || rect.top !== 0) &&
        px >= rect.left &&
        px <= rect.right &&
        py >= rect.top &&
        py <= rect.bottom
      ) {
        px -= rect.left;
        py -= rect.top;
      }
    }
    const ndcX = (px / Math.max(1, this.width)) * 2 - 1;
    const ndcY = -(py / Math.max(1, this.height)) * 2 + 1;

    this.camera.updateMatrixWorld();
    this.tempVec.set(ndcX, ndcY, 0.5).unproject(this.camera);
    this.tempRay.set(
      this.camera.position,
      this.tempVec.sub(this.camera.position).normalize()
    );
    const hit = this.tempRay.intersectPlane(this.zPlane, this.tempHit);
    if (!hit) return null;

    return new THREE.Vector2(hit.x, hit.y);
  }

  public setDrift(partial: Partial<{ pos: number; angleDeg: number; feather: number }>): void {
    if (partial.pos !== undefined) {
      this.drift.pos = THREE.MathUtils.clamp(partial.pos, 0, 1);
    }
    if (partial.angleDeg !== undefined) {
      this.drift.angleDeg = partial.angleDeg;
    }
    if (partial.feather !== undefined) {
      this.drift.feather = THREE.MathUtils.clamp(partial.feather, 0.01, 2.0);
    }
  }

  public getDrift(): { pos: number; angleDeg: number; feather: number } {
    return { ...this.drift };
  }

  public setDriftFromScreen(x: number, y: number): void {
    const w = this.screenToWorld(x, y);
    if (!w) return;
    const a = THREE.MathUtils.degToRad(this.drift.angleDeg);
    const axis = new THREE.Vector2(Math.cos(a), Math.sin(a));
    const half = 0.5 * (Math.abs(axis.x) * this.imageAspect + Math.abs(axis.y));
    if (half <= 1e-6) return;
    const s = w.x * axis.x + w.y * axis.y;
    this.drift.pos = THREE.MathUtils.clamp((s + half) / (2 * half), 0, 1);
  }

  private distToSegment(
    px: number,
    py: number,
    ax: number,
    ay: number,
    bx: number,
    by: number
  ): number {
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-6) {
      return Math.hypot(px - ax, py - ay);
    }
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
    const projX = ax + t * dx;
    const projY = ay + t * dy;
    return Math.hypot(px - projX, py - projY);
  }

  public hitDriftBar(x: number, y: number): boolean {
    if (this.settings.mode !== 'DRIFT') return false;
    const bar = this.latestRenderState?.driftBar ?? this.currentDriftBar;
    if (!bar) return false;
    let px = x;
    let py = y;
    if (typeof this.canvas?.getBoundingClientRect === 'function') {
      const rect = this.canvas.getBoundingClientRect();
      if (
        (rect.left !== 0 || rect.top !== 0) &&
        px >= rect.left &&
        px <= rect.right &&
        py >= rect.top &&
        py <= rect.bottom
      ) {
        px -= rect.left;
        py -= rect.top;
      }
    }
    return this.distToSegment(px, py, bar.a.x, bar.a.y, bar.b.x, bar.b.y) <= 14;
  }

  public setDriftDragging(dragging: boolean): void {
    this.isDriftDragging = dragging;
  }

  public burstAt(x: number, y: number): void {
    const world = this.screenToWorld(x, y);
    if (!world) return;
    this.triggerBurst(world.x, world.y);
  }

  public setPointer(x: number, y: number, isDown: boolean): void {
    this.hasPointerMoved = true;
    this.pointerState.x = x;
    this.pointerState.y = y;
    this.pointerState.isDown = isDown;

    const world = this.screenToWorld(x, y);
    if (!world) return;
    const worldX = world.x;
    const worldY = world.y;

    const now = performance.now();
    const dt = Math.max(0.001, (now - this.lastPointerTime) / 1000);

    if (this.lastPointerTime > 0) {
      this.pointerState.vx = (worldX - this.lastPointerWorld.x) / dt;
      this.pointerState.vy = (worldY - this.lastPointerWorld.y) / dt;
    }

    this.lastPointerWorld.set(worldX, worldY);
    this.pointerWorld.set(worldX, worldY);
    this.lastPointerTime = now;

    this.material.uniforms.uPointer.value.set(worldX, worldY, isDown ? 1.0 : 0.0);
    this.material.uniforms.uPointerVelocity.value.set(this.pointerState.vx, this.pointerState.vy);
  }

  public setOrientation(pitch: number, roll: number): void {
    this.orientation.set(pitch, roll);
    this.material.uniforms.uOrientation.value.set(pitch, roll);
  }

  public setTiltOffset(yawRad: number, pitchRad: number): void {
    if (!this.settings.tiltToLook) {
      this.tiltYawTarget = 0;
      this.tiltPitchTarget = 0;
      return;
    }
    this.tiltYawTarget = THREE.MathUtils.clamp(yawRad, -MAX_TILT_YAW, MAX_TILT_YAW);
    this.tiltPitchTarget = THREE.MathUtils.clamp(pitchRad, -MAX_PITCH * 0.5, MAX_PITCH * 0.5);
  }

  public addDrawImpulse(points: UserDrawingPoint[]): void {
    if (!points || points.length === 0) return;

    const last = points[points.length - 1];
    const px = last.x <= 1.0 ? last.x * this.width : last.x;
    const py = last.y <= 1.0 ? last.y * this.height : last.y;
    const world = this.screenToWorld(px, py);
    if (!world) return;

    this.impulseCenter.set(world.x, world.y);
    this.impulseStrength = 1.0;

    this.material.uniforms.uImpulseCenter.value.set(world.x, world.y);
    this.material.uniforms.uImpulseStrength.value = 1.0;
  }

  public resize(width: number, height: number, _dpr?: number): void {
    if (width <= 0 || height <= 0) return;

    this.width = width;
    this.height = height;
    if (!this.hasPointerMoved) {
      this.pointerState.x = width / 2;
      this.pointerState.y = height / 2;
    }
    const targetDpr = this.effectivePixelRatio();
    this.dpr = targetDpr;

    this.renderer.setPixelRatio(targetDpr);
    this.renderer.setSize(width, height, false);

    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();

    this.fitCamera();
    this.clampPan();

    this.material.uniforms.uPixelRatio.value = targetDpr;
    this.resizeBloomComposer();
  }

  public half(z: number): { hh: number; hw: number } {
    const hh = (this.baseCamZ * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2)) / z;
    return { hh, hw: (hh * this.width) / Math.max(1, this.height) };
  }

  public halfExtents(z: number): { hw: number; hh: number } {
    return this.half(z);
  }

  public zoomAt(f: number, nx: number = 0, ny: number = 0): void {
    const z1 = THREE.MathUtils.clamp(this.view.zoomT * f, MIN_ZOOM, MAX_ZOOM);
    const a = this.half(this.view.zoomT);
    const b = this.half(z1);
    this.camera.updateMatrixWorld();
    const m = this.camera.matrixWorld.elements;
    const rx = m[0];
    const ry = m[1];
    const ux = m[4];
    const uy = m[5];
    const dx = nx * (a.hw - b.hw);
    const dy = ny * (a.hh - b.hh);
    this.view.panTX += dx * rx + dy * ux;
    this.view.panTY += dx * ry + dy * uy;
    this.view.zoomT = z1;
    this.clampPan();
  }

  public setZoom(zoom: number): void {
    this.view.zoomT = THREE.MathUtils.clamp(zoom, MIN_ZOOM, MAX_ZOOM);
    this.clampPan();
  }

  public orbitByPixels(dx: number, dy: number): void {
    const v = this.view;
    v.yawT -= dx * 0.006;
    v.pitchT = THREE.MathUtils.clamp(v.pitchT + dy * 0.006, -MAX_PITCH, MAX_PITCH);
  }

  public panByPixels(dx: number, dy: number): void {
    const e = this.half(this.view.zoomT);
    this.camera.updateMatrixWorld();
    const m = this.camera.matrixWorld.elements;
    const rx = m[0];
    const ry = m[1];
    const ux = m[4];
    const uy = m[5];
    const sx = (-dx / Math.max(1, this.width)) * 2 * e.hw;
    const sy = (dy / Math.max(1, this.height)) * 2 * e.hh;
    this.view.panTX += sx * rx + sy * ux;
    this.view.panTY += sx * ry + sy * uy;
    this.clampPan();
  }

  public clampPan(): void {
    const e = this.half(this.view.zoomT);
    const limX = Math.max(0.3, this.imageAspect / 2 - 0.5 * e.hw);
    const limY = Math.max(0.2, 0.5 - 0.5 * e.hh);
    this.view.panTX = THREE.MathUtils.clamp(this.view.panTX, -limX, limX);
    this.view.panTY = THREE.MathUtils.clamp(this.view.panTY, -limY, limY);
  }

  public resetView(): void {
    this.view.yaw = wrapAngle(this.view.yaw);
    this.view.yawT = wrapAngle(this.view.yawT);
    this.view.zoomT = 1.0;
    this.view.yawT = 0;
    this.view.pitchT = 0;
    this.applyCenterOnContent(false);
  }

  public flipView(): void {
    this.view.yawT += Math.PI;
  }

  public getView(): { zoom: number; panX: number; panY: number; yaw: number; pitch: number } {
    return {
      zoom: this.view.zoom,
      panX: this.view.panX,
      panY: this.view.panY,
      yaw: this.view.yaw,
      pitch: this.view.pitch,
    };
  }

  private projectImageNdcBounds(): { minX: number; maxX: number; minY: number; maxY: number } {
    const hw = this.imageAspect / 2, hh = 0.5;
    this.camera.updateMatrixWorld();
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const [x, y] of [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]) {
      this.tempVec.set(x, y, 0).project(this.camera);
      minX = Math.min(minX, this.tempVec.x); maxX = Math.max(maxX, this.tempVec.x);
      minY = Math.min(minY, this.tempVec.y); maxY = Math.max(maxY, this.tempVec.y);
    }
    return { minX, maxX, minY, maxY };
  }

  public measureImageCenter(): { cx: number; cy: number; offsetPx: [number, number] } {
    const { minX, maxX, minY, maxY } = this.projectImageNdcBounds();
    const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2; // 0,0 = centred
    return { cx, cy, offsetPx: [(cx * this.width) / 2, (-cy * this.height) / 2] };
  }

  private measureImageRectDevicePx(): { w: number; h: number } {
    const { minX, maxX, minY, maxY } = this.projectImageNdcBounds();
    return {
      w: Math.max(0, (maxX - minX) * 0.5 * this.width * this.dpr),
      h: Math.max(0, (maxY - minY) * 0.5 * this.height * this.dpr),
    };
  }

  private computeTargetAlphaNorm(drawCount: number, camDist: number): number {
    const zoomScale = Math.pow(Math.max(this.view.zoom, 0.05), 0.65);
    const sizePx =
      this.settings.pointSize *
      this.dpr *
      zoomScale *
      1.1 *
      (2.0 / Math.max(0.15, camDist));
    const area = 0.785 * sizePx * sizePx;
    const rect = this.measureImageRectDevicePx();
    const coverage = (drawCount * area) / Math.max(1, rect.w * rect.h);
    const target = EXPOSURE_CAL / Math.max(1e-3, coverage * this.settings.intensity);
    return THREE.MathUtils.clamp(target, 0.12, 1.0);
  }

  public getCenteringDiagnostics() {
    const rect =
      typeof this.canvas.getBoundingClientRect === 'function'
        ? this.canvas.getBoundingClientRect()
        : { left: 0, top: 0, width: this.width, height: this.height, right: this.width, bottom: this.height };
    const winW = typeof window !== 'undefined' ? window.innerWidth : this.width;
    const winH = typeof window !== 'undefined' ? window.innerHeight : this.height;
    const canvasCenter = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const winCenter = { x: winW / 2, y: winH / 2 };
    const imageCenter = this.measureImageCenter();
    return {
      imageCenter,
      canvasRect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
      canvasCenter,
      windowCenter: winCenter,
      canvasVsWindowCenterOffset: { dx: canvasCenter.x - winCenter.x, dy: canvasCenter.y - winCenter.y },
      engineSize: { width: this.width, height: this.height },
      rendererDomElementDividedByDpr: {
        width: this.renderer.domElement.width / this.dpr,
        height: this.renderer.domElement.height / this.dpr,
      },
      cameraPosition: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      lookAtTarget: [this.view.panX, this.view.panY, 0],
      pan: { panX: this.view.panX, panY: this.view.panY, panTX: this.view.panTX, panTY: this.view.panTY },
      yaw: this.view.yaw,
      pitch: this.view.pitch,
      pointerState: { ...this.pointerState },
      hasPointerMoved: this.hasPointerMoved,
      centerOnContent: this.settings.centerOnContent,
      contentCenter: { ...this.lastContentCenter },
    };
  }

  public setDebug(debug: boolean): void {
    this.settings.debug = debug;
    this.material.uniforms.uDebug.value = debug ? 1 : 0;
  }

  public setAudioData(data: AudioFrameData): void {
    const mappings = data.mappings ?? { bass: true, mid: true, treble: true };
    this.material.uniforms.uAudioBass.value = mappings.bass ? data.bass : 0;
    this.material.uniforms.uBeat.value = mappings.bass ? data.beat : 0;
    this.material.uniforms.uAudioMid.value = mappings.mid ? data.mid : 0;
    this.material.uniforms.uAudioTreble.value = mappings.treble ? data.treble : 0;

    if (data.beatTriggered && mappings.bass && this.settings.mode === 'SPLASH') {
      this.triggerBurst((Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.4);
    }
  }

  public getTunedDepth(): DepthResult | null {
    if (!this.lastDepth) return null;
    if (this.cachedTunedDepth) return this.cachedTunedDepth;
    const { width, height, data, provider, source } = this.lastDepth;
    const out = new Float32Array(data.length);
    for (let i = 0; i < data.length; i++) {
      out[i] = tuneDepth(data[i], this.settings.depth);
    }
    this.cachedTunedDepth = { width, height, data: out, provider, source };
    return this.cachedTunedDepth;
  }

  public sampleDepthAtScreen(x: number, y: number): number | null {
    if (this.isLiveSource) return null;
    const depth = this.getTunedDepth();
    if (!depth || depth.width <= 0 || depth.height <= 0) return null;
    const world = this.screenToWorld(x, y);
    if (!world) return null;
    const u = world.x / Math.max(0.01, this.imageAspect) + 0.5;
    const v = 0.5 - world.y;
    if (u < -0.05 || u > 1.05 || v < -0.05 || v > 1.05) return null;
    const cu = THREE.MathUtils.clamp(u, 0, 1);
    const cv = THREE.MathUtils.clamp(v, 0, 1);
    const px = Math.min(depth.width - 1, Math.max(0, Math.round(cu * (depth.width - 1))));
    const py = Math.min(depth.height - 1, Math.max(0, Math.round(cv * (depth.height - 1))));
    const val = depth.data[py * depth.width + px];
    return Number.isFinite(val) ? THREE.MathUtils.clamp(val, 0, 1) : null;
  }

  private ensureBloomComposer(): void {
    if (this.bloomComposer) return;
    const bw = Math.max(1, Math.floor((this.width * this.dpr) / 2));
    const bh = Math.max(1, Math.floor((this.height * this.dpr) / 2));
    const rt = new THREE.WebGLRenderTarget(bw, bh, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
    });
    const composer = new EffectComposer(this.renderer, rt);
    composer.setPixelRatio(1);
    composer.setSize(bw, bh);

    const renderPass = new RenderPass(this.scene, this.camera);
    renderPass.clear = true;
    renderPass.clearAlpha = 1.0;
    const bloomPass = new UnrealBloomPass(
      new THREE.Vector2(bw, bh),
      this.settings.bloom.strength,
      0.4,
      this.settings.bloom.threshold
    );
    const outputPass = new OutputPass();

    composer.addPass(renderPass);
    composer.addPass(bloomPass);
    composer.addPass(outputPass);

    this.bloomComposer = composer;
    this.bloomRenderPass = renderPass;
    this.bloomPass = bloomPass;
    this.bloomOutputPass = outputPass;
  }

  private resizeBloomComposer(): void {
    if (!this.bloomComposer) return;
    const bw = Math.max(1, Math.floor((this.width * this.dpr) / 2));
    const bh = Math.max(1, Math.floor((this.height * this.dpr) / 2));
    this.bloomComposer.setPixelRatio(1);
    this.bloomComposer.setSize(bw, bh);
    if (this.bloomPass) {
      this.bloomPass.resolution.set(bw, bh);
    }
  }

  private updateCamera(dt: number, _tSec?: number, dolly: number = 0): void {
    const v = this.view;
    const k = 1 - Math.exp(-dt * 10);
    v.zoom += (v.zoomT - v.zoom) * k;
    v.panX += (v.panTX - v.panX) * k;
    v.panY += (v.panTY - v.panY) * k;
    v.yaw += (v.yawT - v.yaw) * k;
    v.pitch += (v.pitchT - v.pitch) * k;

    const targetTiltYaw = this.settings.tiltToLook ? this.tiltYawTarget : 0;
    const targetTiltPitch = this.settings.tiltToLook ? this.tiltPitchTarget : 0;
    this.tiltYaw += (targetTiltYaw - this.tiltYaw) * k;
    this.tiltPitch += (targetTiltPitch - this.tiltPitch) * k;

    const effectiveYaw = v.yaw + this.tiltYaw;
    const effectivePitch = THREE.MathUtils.clamp(v.pitch + this.tiltPitch, -MAX_PITCH, MAX_PITCH);

    const r = this.baseCamZ - dolly;
    this.camera.position.set(
      v.panX + r * Math.sin(effectiveYaw) * Math.cos(effectivePitch),
      v.panY + r * Math.sin(effectivePitch),
      r * Math.cos(effectiveYaw) * Math.cos(effectivePitch)
    );
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(v.panX, v.panY, 0);
    this.camera.zoom = v.zoom;
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld();
  }

  public setPaused(paused: boolean): void {
    if (this.paused === paused) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (paused) {
      this.paused = true;
      this.pausedAtMs = now;
    } else {
      this.paused = false;
      if (this.pausedAtMs > 0) {
        this.accumulatedPauseMs += Math.max(0, now - this.pausedAtMs);
      }
      this.pausedAtMs = 0;
    }
  }

  public isPaused(): boolean {
    return this.paused;
  }

  public render(_t?: number): EngineRenderState {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (this.startMs === 0) {
      this.startMs = now;
    }
    const effectiveNow = this.paused && this.pausedAtMs > 0 ? this.pausedAtMs : now;
    const tSec = Math.max(0, (effectiveNow - this.startMs - this.accumulatedPauseMs) / 1000);
    const dt = this.paused
      ? 0
      : this.lastTime >= 0
        ? Math.max(0.001, Math.min(0.2, tSec - this.lastTime))
        : 0.016;
    this.lastTime = tSec;

    // 1. Velocity decay
    const dec = Math.exp(-dt * 6);
    this.pointerState.vx *= dec;
    this.pointerState.vy *= dec;
    this.material.uniforms.uPointerVelocity.value.set(this.pointerState.vx, this.pointerState.vy);

    // 2. Splash auto-burst
    if (this.settings.mode === 'SPLASH' && tSec - this.lastBurstAt > 6) {
      this.triggerBurst((Math.random() - 0.5) * 0.6, (Math.random() - 0.5) * 0.4);
    }

    // 3. Attractor smoothing
    const recent =
      this.hasPointerMoved &&
      this.lastPointerTime > 0 &&
      performance.now() - this.lastPointerTime < 2500;
    let tx: number, ty: number, amt: number;
    if (this.pointerState.isDown || recent) {
      tx = this.pointerWorld.x;
      ty = this.pointerWorld.y;
      amt = this.pointerState.isDown ? 1.0 : 0.8;
    } else {
      tx = 0.28 * Math.sin(tSec * 0.4);
      ty = 0.2 * Math.cos(tSec * 0.33);
      amt = 0.6;
    }
    const kAttractor = 1 - Math.exp(-dt * 3.0);
    const att = this.material.uniforms.uAttractor.value;
    att.x += (tx - att.x) * kAttractor;
    att.y += (ty - att.y) * kAttractor;
    att.z += (amt - att.z) * kAttractor;

    // Adaptive FPS regulation
    const { fps, effectiveParticleCount } = this.fpsRegulator.update(dt);
    const drawCount = Math.max(1, Math.min(this.currentDataCount, effectiveParticleCount));
    this.geometry.setDrawRange(0, drawCount);

    // Uniform updates
    this.material.uniforms.uTime.value = tSec;

    // Drift parameters
    const a = THREE.MathUtils.degToRad(this.drift.angleDeg);
    const axis = this.tempDriftAxis.set(Math.cos(a), Math.sin(a));
    const half = 0.5 * (Math.abs(axis.x) * this.imageAspect + Math.abs(axis.y));
    this.posSmooth += (this.drift.pos - this.posSmooth) * (1 - Math.exp(-dt * 10));
    const origin = -half + 2 * half * this.posSmooth;
    this.material.uniforms.uDriftOrigin.value = origin;
    this.material.uniforms.uDriftAxis.value.copy(axis);
    this.material.uniforms.uDriftFeather.value = this.drift.feather;

    // Mode transition animation
    if (this.material.uniforms.uModeTransition.value < 1.0) {
      const elapsed = now - this.modeTransitionStartTime;
      const progress = Math.min(1.0, elapsed / this.modeTransitionDuration);
      this.material.uniforms.uModeTransition.value = progress;
    }

    // Image morph transition animation
    if (this.isMorphing) {
      const morphElapsed = now - this.morphStartTime;
      const morphProgress = Math.min(1.0, morphElapsed / this.morphDuration);
      this.material.uniforms.uMorphProgress.value = morphProgress;

      if (morphProgress >= 1.0) {
        // Morph complete: promote target to source
        const posAttr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
        const tgtPosAttr = this.geometry.getAttribute('targetPosition') as THREE.BufferAttribute;
        const colAttr = this.geometry.getAttribute('sourceColor') as THREE.BufferAttribute;
        const tgtColAttr = this.geometry.getAttribute('targetColor') as THREE.BufferAttribute;
        const salAttr = this.geometry.getAttribute('salience') as THREE.BufferAttribute;
        const tgtSalAttr = this.geometry.getAttribute('targetSalience') as THREE.BufferAttribute;
        const depAttr = this.geometry.getAttribute('sourceDepth') as THREE.BufferAttribute;
        const tgtDepAttr = this.geometry.getAttribute('targetDepth') as THREE.BufferAttribute;

        (posAttr.array as Float32Array).set(tgtPosAttr.array as Float32Array);
        (colAttr.array as Float32Array).set(tgtColAttr.array as Float32Array);
        (salAttr.array as Float32Array).set(tgtSalAttr.array as Float32Array);
        (depAttr.array as Float32Array).set(tgtDepAttr.array as Float32Array);

        posAttr.needsUpdate = true;
        colAttr.needsUpdate = true;
        salAttr.needsUpdate = true;
        depAttr.needsUpdate = true;

        this.material.uniforms.uMorphProgress.value = 0.0;
        this.isMorphing = false;
      }
    }

    // Decay draw impulse
    if (this.impulseStrength > 0.001) {
      this.impulseStrength *= 0.94;
      this.material.uniforms.uImpulseStrength.value = this.impulseStrength;
    } else if (this.impulseStrength !== 0.0) {
      this.impulseStrength = 0.0;
      this.material.uniforms.uImpulseStrength.value = 0.0;
    }

    // Travel camera dolly motion
    const target = this.settings.mode === 'TRAVEL' ? 1 : 0;
    this.travelBlend += (target - this.travelBlend) * (1 - Math.exp(-dt * 2.0));
    const dolly = 0.5 * (1 - Math.cos(tSec * 0.3)) * 1.5 * this.travelBlend;

    this.updateCamera(dt, tSec, dolly);
    this.material.uniforms.uZoom.value = this.view.zoom;
    this.material.uniforms.uIntensity.value = this.settings.intensity;

    // Automatic exposure (smoothed so it never pumps)
    const camDist = Math.max(0.15, this.baseCamZ - dolly);
    const targetAlphaNorm = this.computeTargetAlphaNorm(drawCount, camDist);
    const kExposure = 1 - Math.exp(-dt * 4);
    this.alphaNorm += (targetAlphaNorm - this.alphaNorm) * kExposure;
    this.material.uniforms.uAlphaNorm.value = this.alphaNorm;

    // Render WebGL (half-res bloom when enabled and FPS regulator hasn't reduced particle count)
    const bloomActive =
      this.settings.bloom.enabled &&
      effectiveParticleCount >= this.settings.particleCount;
    if (bloomActive) {
      this.ensureBloomComposer();
      if (this.bloomComposer && this.bloomPass) {
        this.bloomPass.strength = this.settings.bloom.strength;
        this.bloomPass.threshold = this.settings.bloom.threshold;
        this.bloomComposer.render(dt);
      } else {
        this.renderer.render(this.scene, this.camera);
      }
    } else {
      this.renderer.render(this.scene, this.camera);
    }

    // Combined view-projection matrix for overlay projection
    const vpm = new THREE.Matrix4().multiplyMatrices(
      this.camera.projectionMatrix,
      this.camera.matrixWorldInverse
    );
    const viewProjElements = new Float32Array(vpm.elements);

    // Motion parameters for CPU tracker displacement
    const dispParams: TrackerDisplacementParams = {
      time: tSec,
      depthScale: this.settings.depthScale,
      noiseSpeed: this.settings.noiseSpeed,
      noiseFrequency: this.settings.noiseFrequency,
      noiseStrength: this.settings.noiseStrength,
      splashStrength: this.settings.splashStrength,
      mode: this.settings.mode,
      prevMode: this.prevMode,
      modeTransition: this.material.uniforms.uModeTransition.value,
      pointerPos: [this.pointerWorld.x, this.pointerWorld.y],
      pointerDown: this.pointerState.isDown,
      pointerVelocity: [this.pointerState.vx, this.pointerState.vy],
      pointerRadius: 0.5,
      orientation: [this.orientation.x, this.orientation.y],
      impulseCenter: [this.impulseCenter.x, this.impulseCenter.y],
      impulseStrength: this.impulseStrength,
      driftAxis: [axis.x, axis.y],
      driftOrigin: origin,
      driftFeather: this.drift.feather,
    };

    // Transform salient tracker points with mode displacement to normalized [0..1] canvas coordinates
    // Suppress trackers in TRAVEL mode or when non-DEPTH travel dolly is blending/active
    const hideTrackers =
      this.settings.mode === 'TRAVEL' ||
      (this.settings.mode !== 'DEPTH' && this.travelBlend > 0.05);
    const computedTrackers: TrackerPoint[] = [];

    if (!hideTrackers) {
      const numTrackers = this.baseTrackers.length;

      for (let i = 0; i < numTrackers; i++) {
        const trk = this.baseTrackers[i];
        const seed = trk.seed ?? ((trk.id * 0.1337 + 0.1) % 1.0);
        const sal = trk.salience ?? trk.intensity;
        const tunedDepth = tuneDepth(trk.rawDepth, this.settings.depth);

        // Displaced 3D world position matching particle vertex shader
        const [wx, wy, wz] = computeTrackerWorldPosition(
          trk.baseX,
          trk.baseY,
          tunedDepth,
          seed,
          sal,
          dispParams
        );

        this.tempVec.set(wx, wy, wz);
        this.tempVec.project(this.camera);

        // Filter out points behind camera (Three.js NDC z > 1.0)
        if (this.tempVec.z > 1.0) continue;

        // Normalized screen coordinates
        const screenX = (this.tempVec.x + 1.0) * 0.5;
        const screenY = (1.0 - this.tempVec.y) * 0.5;

        // Filter out points out of frustum [-0.15, 1.15]
        if (screenX < -0.15 || screenX > 1.15 || screenY < -0.15 || screenY > 1.15) {
          continue;
        }

        // Real normalized monocular depth [0.0..1.0] (1.0 = near, 0.0 = far)
        const screenZ = tunedDepth;

        computedTrackers.push({
          id: trk.id,
          x: screenX,
          y: screenY,
          z: screenZ,
          intensity: trk.intensity,
          label: trk.label,
          baseX: trk.baseX,
          baseY: trk.baseY,
          baseZ: trk.baseZ,
          rawDepth: trk.rawDepth,
          seed,
          salience: sal,
        });
      }
    }

    // Drift bar projection in DRIFT mode (canvas CSS pixels)
    let driftBar: DriftBar | undefined = undefined;
    if (this.settings.mode === 'DRIFT') {
      // centre c = axis * origin (world)
      const cx = axis.x * origin;
      const cy = axis.y * origin;
      // perpendicular n = (-axis.y, axis.x)
      const nx = -axis.y;
      const ny = axis.x;
      const perpHalf = 0.5 * (Math.abs(axis.y) * this.imageAspect + Math.abs(axis.x)) + 0.06;
      const worldAx = cx + nx * perpHalf;
      const worldAy = cy + ny * perpHalf;
      const worldBx = cx - nx * perpHalf;
      const worldBy = cy - ny * perpHalf;

      // Project world points through camera (z = 0)
      this.tempVec.set(worldAx, worldAy, 0).project(this.camera);
      const scrAx = (this.tempVec.x + 1.0) * 0.5 * this.width;
      const scrAy = (1.0 - this.tempVec.y) * 0.5 * this.height;

      this.tempVec.set(worldBx, worldBy, 0).project(this.camera);
      const scrBx = (this.tempVec.x + 1.0) * 0.5 * this.width;
      const scrBy = (1.0 - this.tempVec.y) * 0.5 * this.height;

      this.tempVec.set(cx, cy, 0).project(this.camera);
      const handleX = (this.tempVec.x + 1.0) * 0.5 * this.width;
      const handleY = (1.0 - this.tempVec.y) * 0.5 * this.height;

      this.tempVec.set(cx + axis.x * 0.1, cy + axis.y * 0.1, 0).project(this.camera);
      const tgtX = (this.tempVec.x + 1.0) * 0.5 * this.width;
      const tgtY = (1.0 - this.tempVec.y) * 0.5 * this.height;

      const dDirX = tgtX - handleX;
      const dDirY = tgtY - handleY;
      const lenDir = Math.hypot(dDirX, dDirY);
      const dir = lenDir > 1e-6 ? { x: dDirX / lenDir, y: dDirY / lenDir } : { x: 1, y: 0 };

      const isHovered =
        this.distToSegment(this.pointerState.x, this.pointerState.y, scrAx, scrAy, scrBx, scrBy) <= 14;

      driftBar = {
        a: { x: scrAx, y: scrAy },
        b: { x: scrBx, y: scrBy },
        handle: { x: handleX, y: handleY },
        dir,
        hovered: isHovered,
        dragging: this.isDriftDragging,
      };
      this.currentDriftBar = driftBar;
    } else {
      this.currentDriftBar = null;
    }

    this.latestRenderState = {
      time: tSec,
      deltaTime: dt,
      width: this.width,
      height: this.height,
      dpr: this.dpr,
      fps,
      particleCount: effectiveParticleCount,
      activeMode: this.settings.mode,
      colorMode: this.settings.colorMode,
      overlays: {
        ...this.settings.overlays,
        active: { ...this.settings.overlays.active },
      },
      pointer: { ...this.pointerState },
      zoom: this.view.zoom,
      panX: this.view.panX,
      panY: this.view.panY,
      yaw: this.view.yaw,
      pitch: this.view.pitch,
      viewMatrix: new Float32Array(this.camera.matrixWorldInverse.elements),
      projectionMatrix: new Float32Array(this.camera.projectionMatrix.elements),
      viewProjectionMatrix: viewProjElements,
      cameraPosition: [this.camera.position.x, this.camera.position.y, this.camera.position.z],
      imageAspect: this.imageAspect,
      trackers: computedTrackers,
      depthScale: this.settings.depthScale,
      noiseSpeed: this.settings.noiseSpeed,
      noiseFrequency: this.settings.noiseFrequency,
      noiseStrength: this.settings.noiseStrength,
      splashStrength: this.settings.splashStrength,
      orientation: [this.orientation.x, this.orientation.y],
      pointerWorld: [this.pointerWorld.x, this.pointerWorld.y],
      pointerRadius: 0.5,
      impulseCenter: [this.impulseCenter.x, this.impulseCenter.y],
      impulseStrength: this.impulseStrength,
      prevMode: this.prevMode,
      modeTransition: this.material.uniforms.uModeTransition.value,
      drift: { pos: this.drift.pos, angleDeg: this.drift.angleDeg, feather: this.drift.feather },
      driftBar,
      debug: !!this.settings.debug,
      alphaNorm: this.alphaNorm,
      contentCenter: { ...this.lastContentCenter },
      depth: { ...this.settings.depth },
    };

    return this.latestRenderState;
  }

  public getRenderState(): EngineRenderState {
    if (this.latestRenderState) {
      if (
        this.settings.mode === 'TRAVEL' ||
        (this.settings.mode !== 'DEPTH' && this.travelBlend > 0.05)
      ) {
        return {
          ...this.latestRenderState,
          trackers: [],
        };
      }
      return this.latestRenderState;
    }
    return this.render();
  }

  public getMaxRenderbufferSize(): number {
    const gl = this.renderer.getContext();
    const val = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
    return typeof val === 'number' && val > 0 ? val : 4096;
  }

  public getRenderer(): THREE.WebGLRenderer {
    return this.renderer;
  }

  public exportPointCloudData(): PointCloudData {
    const count = Math.max(0, Math.min(this.currentDataCount, this.settings.particleCount));
    const posAttr = this.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = this.geometry.getAttribute('sourceColor') as THREE.BufferAttribute;
    const positions = new Float32Array((posAttr.array as Float32Array).subarray(0, count * 3));
    const colors = new Float32Array((colAttr.array as Float32Array).subarray(0, count * 3));
    return { positions, colors, count };
  }

  public renderOffline(tSec: number, opts: OfflineRenderOptions): HTMLCanvasElement {
    const width = Math.max(2, Math.floor(opts.width));
    const height = Math.max(2, Math.floor(opts.height));
    const fps = Math.max(1, opts.fps);
    const dt = 1 / fps;

    // Snapshot all mutable engine/camera/renderer/uniform state
    const prevWidth = this.width;
    const prevHeight = this.height;
    const prevDpr = this.dpr;
    const prevAspect = this.camera.aspect;
    const prevBaseCamZ = this.baseCamZ;
    const prevView = { ...this.view };
    const prevCamPos = this.camera.position.clone();
    const prevCamQuat = this.camera.quaternion.clone();
    const prevCamZoom = this.camera.zoom;
    const prevViewOffset = this.camera.view ? { ...this.camera.view } : null;
    const prevDrawStart = this.geometry.drawRange.start;
    const prevDrawCount = this.geometry.drawRange.count;
    const prevPixelRatio = this.material.uniforms.uPixelRatio.value;
    const prevTime = this.material.uniforms.uTime.value;
    const prevZoom = this.material.uniforms.uZoom.value;
    const prevIntensity = this.material.uniforms.uIntensity.value;
    const prevDriftOrigin = this.material.uniforms.uDriftOrigin.value;
    const prevDriftAxis = this.material.uniforms.uDriftAxis.value.clone();
    const prevDriftFeather = this.material.uniforms.uDriftFeather.value;
    const prevAttractor = this.material.uniforms.uAttractor.value.clone();
    const prevPosSmooth = this.posSmooth;
    const prevTravelBlend = this.travelBlend;
    const prevAlphaNorm = this.alphaNorm;
    const prevUAlphaNorm = this.material.uniforms.uAlphaNorm.value;

    try {
      this.width = width;
      this.height = height;
      this.dpr = 1;

      this.renderer.setPixelRatio(1);
      this.renderer.setSize(width, height, false);

      this.camera.aspect = opts.aspect ?? width / Math.max(1, height);
      this.fitCamera(undefined, true);

      // Full particle count (bypass FPS regulator)
      const drawCount = Math.max(1, Math.min(this.currentDataCount, this.settings.particleCount));
      this.geometry.setDrawRange(0, drawCount);

      // Deterministic frame uniforms
      this.material.uniforms.uTime.value = tSec;
      this.material.uniforms.uPixelRatio.value = 1;
      this.material.uniforms.uZoom.value = this.view.zoom;
      this.material.uniforms.uIntensity.value = this.settings.intensity;

      if (!this.pointerState.isDown) {
        const tx = 0.28 * Math.sin(tSec * 0.4);
        const ty = 0.2 * Math.cos(tSec * 0.33);
        this.material.uniforms.uAttractor.value.set(tx, ty, 0.6);
      }

      const a = THREE.MathUtils.degToRad(this.drift.angleDeg);
      const axis = this.tempDriftAxis.set(Math.cos(a), Math.sin(a));
      const half = 0.5 * (Math.abs(axis.x) * this.imageAspect + Math.abs(axis.y));
      const origin = -half + 2 * half * this.drift.pos;
      this.material.uniforms.uDriftOrigin.value = origin;
      this.material.uniforms.uDriftAxis.value.copy(axis);
      this.material.uniforms.uDriftFeather.value = this.drift.feather;

      const travelTarget = this.settings.mode === 'TRAVEL' ? 1 : 0;
      const dolly = 0.5 * (1 - Math.cos(tSec * 0.3)) * 1.5 * travelTarget;
      this.updateCamera(dt, tSec, dolly);

      const offlineCamDist = Math.max(0.15, this.baseCamZ - dolly);
      const offlineAlphaNorm = this.computeTargetAlphaNorm(drawCount, offlineCamDist);
      this.alphaNorm = offlineAlphaNorm;
      this.material.uniforms.uAlphaNorm.value = offlineAlphaNorm;

      if (this.settings.bloom.enabled) {
        this.ensureBloomComposer();
        this.resizeBloomComposer();
        if (this.bloomComposer && this.bloomPass) {
          this.bloomPass.strength = this.settings.bloom.strength;
          this.bloomPass.threshold = this.settings.bloom.threshold;
          this.bloomComposer.render(dt);
        } else {
          this.renderer.render(this.scene, this.camera);
        }
      } else {
        this.renderer.render(this.scene, this.camera);
      }

      if (!this.offlineCanvas) {
        this.offlineCanvas = document.createElement('canvas');
      }
      if (this.offlineCanvas.width !== width || this.offlineCanvas.height !== height) {
        this.offlineCanvas.width = width;
        this.offlineCanvas.height = height;
      }
      const ctx = this.offlineCanvas.getContext('2d', { alpha: false });
      if (ctx) {
        ctx.fillStyle = this.settings.colorMode === 'ON_WHITE' ? '#fcfcfd' : '#050506';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(this.canvas, 0, 0, width, height);
      }

      return this.offlineCanvas;
    } finally {
      this.width = prevWidth;
      this.height = prevHeight;
      this.dpr = prevDpr;

      this.renderer.setPixelRatio(prevDpr);
      this.renderer.setSize(prevWidth, prevHeight, false);

      this.camera.aspect = prevAspect;
      this.baseCamZ = prevBaseCamZ;
      Object.assign(this.view, prevView);
      this.camera.position.copy(prevCamPos);
      this.camera.quaternion.copy(prevCamQuat);
      this.camera.zoom = prevCamZoom;
      if (prevViewOffset && prevViewOffset.enabled) {
        this.camera.setViewOffset(
          prevViewOffset.fullWidth,
          prevViewOffset.fullHeight,
          prevViewOffset.offsetX,
          prevViewOffset.offsetY,
          prevViewOffset.width,
          prevViewOffset.height
        );
      } else {
        this.camera.clearViewOffset();
      }
      this.camera.updateProjectionMatrix();
      this.camera.updateMatrixWorld();

      this.geometry.setDrawRange(prevDrawStart, prevDrawCount);
      this.material.uniforms.uPixelRatio.value = prevPixelRatio;
      this.material.uniforms.uTime.value = prevTime;
      this.material.uniforms.uZoom.value = prevZoom;
      this.material.uniforms.uIntensity.value = prevIntensity;
      this.material.uniforms.uDriftOrigin.value = prevDriftOrigin;
      this.material.uniforms.uDriftAxis.value.copy(prevDriftAxis);
      this.material.uniforms.uDriftFeather.value = prevDriftFeather;
      this.material.uniforms.uAttractor.value.copy(prevAttractor);
      this.posSmooth = prevPosSmooth;
      this.travelBlend = prevTravelBlend;
      this.alphaNorm = prevAlphaNorm;
      this.material.uniforms.uAlphaNorm.value = prevUAlphaNorm;

      this.resizeBloomComposer();
    }
  }

  public dispose(): void {
    if (this.edgeSmoothTimer !== null) {
      clearTimeout(this.edgeSmoothTimer);
      this.edgeSmoothTimer = null;
    }
    if (this.bloomComposer) {
      this.bloomComposer.dispose();
      this.bloomComposer = null;
    }
    if (this.bloomPass) {
      this.bloomPass.dispose();
      this.bloomPass = null;
    }
    if (this.bloomOutputPass) {
      this.bloomOutputPass.dispose();
      this.bloomOutputPass = null;
    }
    if (this.bloomRenderPass) {
      this.bloomRenderPass.dispose();
      this.bloomRenderPass = null;
    }
    this.changeListeners.clear();
    this.geometry.dispose();
    this.material.dispose();
    this.renderer.dispose();
    this.scene.clear();
  }
}
