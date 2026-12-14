/**
 * Extensible Model Pipeline Architecture for Drift
 *
 * Model Attribution & License Notice:
 * - Depth Anything V2 Small ONNX (FP16 Desktop WebGPU, Q4F16 Mobile WebGPU, Q8 WASM)
 *   Repository: onnx-community/Depth-Anything-V2-Small-ONNX
 *   Original Authors: Lihe Yang et al. (TikTok / ByteDance / Univ of Hong Kong)
 *   License: Apache License 2.0 (Apache-2.0)
 *   https://www.apache.org/licenses/LICENSE-2.0
 *
 * - Depth Anything V3 Small ONNX (Experimental, FP16 WebGPU, Q8 WASM)
 *   Repository: en970/depth-anything-v3-small-onnx
 *   License: Apache License 2.0 (Apache-2.0)
 *   https://www.apache.org/licenses/LICENSE-2.0
 *
 * Provides:
 * - ONNXModelPipeline (device-aware WebGPU -> WASM fallback & versioned Cache API)
 * - HeuristicModelPipeline (procedural / offline fallback)
 * - CompositeModelPipeline (orchestration with automatic fallback chains)
 */

import * as ort from 'onnxruntime-web/webgpu';
import type {
  DepthModelId,
  DepthProgressEvent,
  DepthResult,
  ExecutionProvider,
  ModelConfig,
  ModelPipeline,
  PipelineEstimateOptions,
} from './types';
import { DEFAULT_MODEL_CACHE_NAME, ModelCacheManager } from './cache';
import { preprocessImage } from './preprocess';
import { postprocessDepthTensor } from './postprocess';
import { createSyntheticDepth } from './synthetic';

// Configure ONNX Runtime Web local WASM binaries paths.
// Inside a bundled Web Worker, keep numThreads = 1 and proxy = false so Emscripten
// does not spawn nested pthread workers pointing at depth.worker.js.
try {
  ort.env.wasm.wasmPaths = '/wasm/';
  const isWorker = typeof window === 'undefined' && typeof self !== 'undefined';
  ort.env.wasm.numThreads = isWorker
    ? 1
    : typeof navigator !== 'undefined'
      ? Math.min(4, Math.max(1, (navigator.hardwareConcurrency || 2) - 1))
      : 1;
  ort.env.wasm.proxy = false;
} catch {
  // Best-effort config
}

/**
 * Verified Hugging Face ONNX Model URLs for Depth Anything V2 Small.
 * - Desktop WebGPU: FP16 ONNX weights (model_fp16.onnx + model_fp16.onnx_data)
 * - Mobile WebGPU: Q4F16 ONNX weights (model_q4f16.onnx + model_q4f16.onnx_data)
 * - WASM: Q8 Quantized ONNX weights (model_quantized.onnx + model_quantized.onnx_data)
 */
export const HF_MODEL_FP16_URL =
  'https://huggingface.co/onnx-community/Depth-Anything-V2-Small-ONNX/resolve/main/onnx/model_fp16.onnx';
export const HF_MODEL_Q4F16_URL =
  'https://huggingface.co/onnx-community/Depth-Anything-V2-Small-ONNX/resolve/main/onnx/model_q4f16.onnx';
export const HF_MODEL_Q8_URL =
  'https://huggingface.co/onnx-community/Depth-Anything-V2-Small-ONNX/resolve/main/onnx/model_quantized.onnx';

/**
 * Verified Hugging Face ONNX Model URLs for Depth Anything V3 Small (Experimental).
 * Repository: en970/depth-anything-v3-small-onnx (Apache-2.0)
 * - WebGPU: model_fp16.onnx (self-contained)
 * - WASM: model_quantized.onnx (self-contained)
 */
export const HF_V3_MODEL_FP16_URL =
  'https://huggingface.co/en970/depth-anything-v3-small-onnx/resolve/main/onnx/model_fp16.onnx';
export const HF_V3_MODEL_Q8_URL =
  'https://huggingface.co/en970/depth-anything-v3-small-onnx/resolve/main/onnx/model_quantized.onnx';

/**
 * Depth Anything V2 Small configuration (Standard, Default).
 * License: Apache-2.0
 */
export const DEPTH_ANYTHING_V2_CONFIG: ModelConfig = {
  id: 'depth-anything-v2-small',
  modelId: 'v2-small',
  name: 'Depth Anything V2 Small',
  primaryUrl: HF_MODEL_FP16_URL,
  mobileWebGpuUrl: HF_MODEL_Q4F16_URL,
  wasmUrl: HF_MODEL_Q8_URL,
  fallbackUrls: [HF_MODEL_Q8_URL],
  license: 'Apache-2.0',
  licenseUrl: 'https://www.apache.org/licenses/LICENSE-2.0',
  inputWidth: 518,
  inputHeight: 518,
  inputRank: 4,
  mean: [0.485, 0.456, 0.406],
  std: [0.229, 0.224, 0.225],
  layout: 'NCHW',
  outputType: 'disparity',
};

/**
 * Depth Anything V3 Small configuration (Experimental).
 * Takes rank-5 input [1, 1, 3, H, W] and outputs direct depth (large = far),
 * so outputType is 'metric' to invert polarity to match V2 Small (1.0 = near, 0.0 = far).
 * License: Apache-2.0
 */
export const DEPTH_ANYTHING_V3_CONFIG: ModelConfig = {
  id: 'depth-anything-v3-small',
  modelId: 'v3-small',
  name: 'Depth Anything V3 Small (Experimental)',
  primaryUrl: HF_V3_MODEL_FP16_URL,
  wasmUrl: HF_V3_MODEL_Q8_URL,
  fallbackUrls: [HF_V3_MODEL_Q8_URL],
  license: 'Apache-2.0',
  licenseUrl: 'https://www.apache.org/licenses/LICENSE-2.0',
  inputWidth: 518,
  inputHeight: 518,
  inputRank: 5,
  mean: [0.485, 0.456, 0.406],
  std: [0.229, 0.224, 0.225],
  layout: 'NCHW',
  outputType: 'metric',
};

export function getModelConfig(modelId: DepthModelId = 'v2-small'): ModelConfig {
  return modelId === 'v3-small' ? DEPTH_ANYTHING_V3_CONFIG : DEPTH_ANYTHING_V2_CONFIG;
}

/**
 * Detect mobile devices inside both Window and Web Worker contexts.
 */
export function isMobileDevice(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { mobile?: boolean } };
  if (nav.userAgentData && typeof nav.userAgentData.mobile === 'boolean') {
    return nav.userAgentData.mobile;
  }
  const ua = navigator.userAgent || '';
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobi/i.test(ua);
}

interface SessionMetadataShape {
  dimensions?: ReadonlyArray<number | string>;
}

/**
 * Standard ONNX Runtime Depth Model Pipeline.
 * Supports device-aware WebGPU (FP16 desktop / Q4F16 mobile) with resilient WASM (Q8) fallback.
 */
export class ONNXModelPipeline implements ModelPipeline {
  public readonly id: string;
  public readonly name: string;
  private readonly config: ModelConfig;
  private readonly cacheManager: ModelCacheManager;
  private session: ort.InferenceSession | null = null;
  private activeProvider: ExecutionProvider = 'wasm';
  private activeWeightTag: string = 'q8';
  private ready: boolean = false;
  private preferWebGPU: boolean = true;
  private lastLoadedFromCache: boolean = false;
  private lastModelDisplayName: string = '';

  constructor(
    config: ModelConfig = DEPTH_ANYTHING_V2_CONFIG,
    options: { preferWebGPU?: boolean; cacheName?: string } = {}
  ) {
    this.config = config;
    this.id = config.id;
    this.name = config.name;
    this.preferWebGPU = options.preferWebGPU ?? true;
    this.cacheManager = new ModelCacheManager(options.cacheName || DEFAULT_MODEL_CACHE_NAME);
  }

  public get provider(): ExecutionProvider {
    return this.activeProvider;
  }

  public get weightTag(): string {
    return this.activeWeightTag;
  }

  public get isReady(): boolean {
    return this.ready && this.session !== null;
  }

  private getCandidateUrlsForProvider(
    targetProvider: 'webgpu' | 'wasm'
  ): Array<{ url: string; label: string }> {
    if (targetProvider === 'wasm') {
      return [{ url: this.config.wasmUrl || this.config.primaryUrl, label: 'Q8' }];
    }

    const mobile = isMobileDevice();
    if (mobile && this.config.mobileWebGpuUrl) {
      return [
        { url: this.config.mobileWebGpuUrl, label: 'Q4F16' },
        { url: this.config.primaryUrl, label: 'FP16' },
      ];
    }

    return [{ url: this.config.primaryUrl, label: 'FP16' }];
  }

  private async createSessionForUrl(
    targetProvider: 'webgpu' | 'wasm',
    modelUrl: string,
    weightLabel: string,
    onProgress?: (event: DepthProgressEvent) => void
  ): Promise<ort.InferenceSession> {
    const modelDisplayName = `${this.name} (${weightLabel.toLowerCase()})`;
    this.lastModelDisplayName = modelDisplayName;
    let loadedFromCache = false;

    if (onProgress) {
      onProgress({
        stage: 'downloading',
        progress: 0,
        modelName: modelDisplayName,
        provider: targetProvider,
        message: `Preparing ${modelDisplayName}...`,
      });
    }

    const expectExternalData = this.config.modelId === 'v2-small';
    const { modelBuffer, externalData } = await this.cacheManager.getModelWithExternalData(
      modelUrl,
      (dl) => {
        if (dl.fromCache) {
          loadedFromCache = true;
        }
        if (onProgress) {
          onProgress({
            stage: 'downloading',
            progress: dl.fromCache ? 100 : Math.min(85, Math.round(dl.percent * 0.85)),
            loaded: dl.loaded,
            total: dl.total,
            modelName: modelDisplayName,
            fromCache: dl.fromCache,
            provider: targetProvider,
            message: dl.fromCache
              ? `Loaded ${modelDisplayName} from cache`
              : `Downloading ${modelDisplayName}...`,
          });
        }
      },
      this.config.modelId,
      expectExternalData
    );

    this.lastLoadedFromCache = loadedFromCache;

    if (onProgress) {
      onProgress({
        stage: 'compiling',
        progress: 90,
        modelName: modelDisplayName,
        fromCache: loadedFromCache,
        provider: targetProvider,
        message: `Compiling ONNX session with ${targetProvider.toUpperCase()} provider...`,
      });
    }

    const sessionOptions: ort.InferenceSession.SessionOptions = {
      graphOptimizationLevel: 'all',
      enableCpuMemArena: true,
      enableMemPattern: true,
      executionMode: 'sequential',
      executionProviders: [targetProvider],
    };

    if (externalData) {
      sessionOptions.externalData = [externalData];
    }

    const session = await ort.InferenceSession.create(modelBuffer, sessionOptions);
    this.activeProvider = targetProvider;
    this.activeWeightTag = weightLabel.toLowerCase();
    console.log(
      `[ONNXModelPipeline] Active ${this.name} provider: ${targetProvider.toUpperCase()} (${weightLabel})`
    );
    return session;
  }

  private async createSessionForProvider(
    targetProvider: 'webgpu' | 'wasm',
    onProgress?: (event: DepthProgressEvent) => void
  ): Promise<ort.InferenceSession> {
    const candidates = this.getCandidateUrlsForProvider(targetProvider);
    let lastError: unknown = null;

    for (const candidate of candidates) {
      try {
        return await this.createSessionForUrl(
          targetProvider,
          candidate.url,
          candidate.label,
          onProgress
        );
      } catch (err) {
        lastError = err;
        console.warn(
          `[ONNXModelPipeline] Failed ${targetProvider.toUpperCase()} (${candidate.label}) at ${candidate.url}:`,
          err
        );
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  public async init(onProgress?: (event: DepthProgressEvent) => void): Promise<void> {
    if (this.isReady) {
      if (onProgress) {
        onProgress({
          stage: 'ready',
          progress: 100,
          modelName: this.lastModelDisplayName || this.name,
          fromCache: this.lastLoadedFromCache,
          provider: this.activeProvider,
          message: `${this.name} already initialized.`,
        });
      }
      return;
    }

    const canAttemptWebGPU =
      this.preferWebGPU && typeof navigator !== 'undefined' && 'gpu' in navigator && !!navigator.gpu;

    // Attempt 1: WebGPU execution provider (FP16 on desktop, Q4F16 -> FP16 on mobile)
    if (canAttemptWebGPU) {
      try {
        console.log(`[ONNXModelPipeline] Attempting WebGPU initialization for ${this.name}...`);
        this.session = await this.createSessionForProvider('webgpu', onProgress);
        this.ready = true;
        if (onProgress) {
          onProgress({
            stage: 'ready',
            progress: 100,
            modelName: this.lastModelDisplayName || `${this.name} (${this.activeWeightTag.toLowerCase()})`,
            fromCache: this.lastLoadedFromCache,
            provider: 'webgpu',
            message: `${this.name} initialized with WebGPU (${this.activeWeightTag.toUpperCase()}).`,
          });
        }
        return;
      } catch (gpuError) {
        console.warn('[ONNXModelPipeline] WebGPU session creation failed; recreating session with WASM:', gpuError);
        this.dispose();
      }
    }

    // Attempt 2: WASM execution provider with Q8 model
    try {
      console.log(`[ONNXModelPipeline] Initializing ${this.name} with WASM provider (Q8)...`);
      this.session = await this.createSessionForProvider('wasm', onProgress);
      this.ready = true;
      if (onProgress) {
        onProgress({
          stage: 'ready',
          progress: 100,
          modelName: this.lastModelDisplayName || `${this.name} (${this.activeWeightTag.toLowerCase()})`,
          fromCache: this.lastLoadedFromCache,
          provider: 'wasm',
          message: `${this.name} initialized with WASM provider (Q8).`,
        });
      }
    } catch (wasmError) {
      console.error('[ONNXModelPipeline] WASM session creation failed:', wasmError);
      this.dispose();
      throw wasmError;
    }
  }

  /**
   * Inspect session metadata to determine expected input rank and spatial dimensions.
   */
  private resolveInputSpec(
    inputName: string,
    requestedInputSize?: number
  ): {
    rank: 4 | 5;
    targetWidth: number;
    targetHeight: number;
  } {
    let rank: 4 | 5 = this.config.inputRank ?? 4;
    let targetWidth = this.config.inputWidth;
    let targetHeight = this.config.inputHeight;
    let hasFixedHeight = false;
    let hasFixedWidth = false;

    try {
      const metadataMap = (
        this.session as unknown as {
          inputMetadata?: Record<string, SessionMetadataShape> | SessionMetadataShape[];
        }
      )?.inputMetadata;

      const meta = Array.isArray(metadataMap)
        ? metadataMap[0]
        : metadataMap?.[inputName];

      if (meta?.dimensions && meta.dimensions.length >= 4) {
        if (meta.dimensions.length === 5) {
          rank = 5;
        } else if (meta.dimensions.length === 4) {
          rank = 4;
        }
        const hDim = meta.dimensions[meta.dimensions.length - 2];
        const wDim = meta.dimensions[meta.dimensions.length - 1];
        if (typeof hDim === 'number' && hDim > 0) {
          targetHeight = hDim;
          hasFixedHeight = true;
        }
        if (typeof wDim === 'number' && wDim > 0) {
          targetWidth = wDim;
          hasFixedWidth = true;
        }
      }
    } catch {
      // Fallback to static model config
    }

    if (requestedInputSize && requestedInputSize > 0 && !hasFixedHeight && !hasFixedWidth) {
      // ViT-S/14 patch size requires dimensions to be multiples of 14
      const snapped = Math.max(140, Math.round(requestedInputSize / 14) * 14);
      targetWidth = snapped;
      targetHeight = snapped;
    }

    return { rank, targetWidth, targetHeight };
  }

  private async runInference(
    imageBitmap: ImageBitmap,
    options?: PipelineEstimateOptions
  ): Promise<DepthResult> {
    if (!this.session) {
      throw new Error(`Pipeline ${this.name} session is not active.`);
    }

    // 1. Determine input node name & expected tensor shape dynamically
    const inputName = this.session.inputNames[0] || 'pixel_values';
    const { rank, targetWidth, targetHeight } = this.resolveInputSpec(inputName, options?.inputSize);

    // 2. Preprocess Image
    const { tensor: baseTensor, originalWidth, originalHeight } = preprocessImage(imageBitmap, {
      targetWidth,
      targetHeight,
      mean: this.config.mean,
      std: this.config.std,
    });

    const inputTensor =
      rank === 5
        ? new ort.Tensor('float32', baseTensor.data as Float32Array, [1, 1, 3, targetHeight, targetWidth])
        : baseTensor;

    const feeds: Record<string, ort.Tensor> = {
      [inputName]: inputTensor,
    };

    // 3. Run Inference
    const outputMap = await this.session.run(feeds);
    const outputName = this.session.outputNames[0] || 'predicted_depth';
    const outputTensor =
      outputMap[outputName] ??
      outputMap['predicted_depth'] ??
      outputMap['depth'] ??
      outputMap['logits'];

    if (!outputTensor) {
      throw new Error(`Expected output tensor "${outputName}" not found in model outputs.`);
    }

    // 4. Postprocess Tensor (invert metric/direct depth so 1.0 = near, 0.0 = far)
    const result = postprocessDepthTensor(outputTensor, originalWidth, originalHeight, {
      invert: this.config.outputType === 'metric',
      resampleToOriginal: options?.resampleToOriginal ?? true,
      maxDimension: options?.maxDimension,
      rollingState: options?.rollingState,
      rollingAlpha: options?.rollingAlpha,
    });

    result.provider = this.activeProvider;
    result.source = 'model';
    return result;
  }

  public async estimate(
    imageBitmap: ImageBitmap,
    options?: PipelineEstimateOptions
  ): Promise<DepthResult> {
    if (!this.session) {
      throw new Error(`Pipeline ${this.name} is not initialized.`);
    }

    try {
      return await this.runInference(imageBitmap, options);
    } catch (inferenceErr) {
      // On runtime failure during WebGPU inference, recreate session with WASM and retry before falling back to heuristic
      if (this.activeProvider === 'webgpu') {
        console.warn(
          '[ONNXModelPipeline] Runtime failure during WebGPU inference; recreating session with WASM and retrying:',
          inferenceErr
        );
        try {
          this.dispose();
          this.session = await this.createSessionForProvider('wasm');
          this.ready = true;
          return await this.runInference(imageBitmap, options);
        } catch (wasmRetryErr) {
          console.error('[ONNXModelPipeline] WASM retry after WebGPU failure also failed:', wasmRetryErr);
          this.dispose();
          throw wasmRetryErr;
        }
      }
      throw inferenceErr;
    }
  }

  public dispose(): void {
    if (this.session) {
      try {
        this.session.release();
      } catch (err) {
        console.warn('[ONNXModelPipeline] Error releasing session:', err);
      }
      this.session = null;
    }
    this.ready = false;
  }
}

/**
 * Heuristic Procedural Depth Pipeline for instant offline fallback.
 */
export class HeuristicModelPipeline implements ModelPipeline {
  public readonly id = 'heuristic-fallback';
  public readonly name = 'Procedural Heuristic Depth (Offline Fallback)';
  public readonly provider: ExecutionProvider = 'heuristic';
  private ready: boolean = false;

  public get isReady(): boolean {
    return this.ready;
  }

  public async init(onProgress?: (event: DepthProgressEvent) => void): Promise<void> {
    this.ready = true;
    if (onProgress) {
      onProgress({
        stage: 'ready',
        progress: 100,
        provider: 'heuristic',
        message: 'Procedural heuristic depth pipeline active (offline fallback).',
      });
    }
  }

  public async estimate(
    imageBitmap: ImageBitmap,
    options?: PipelineEstimateOptions
  ): Promise<DepthResult> {
    let targetW = imageBitmap.width;
    let targetH = imageBitmap.height;

    const maxDim = options?.maxDimension ?? options?.inputSize;
    if (maxDim && (targetW > maxDim || targetH > maxDim)) {
      const aspect = targetW / targetH;
      if (targetW > targetH) {
        targetW = maxDim;
        targetH = Math.max(1, Math.round(targetW / aspect));
      } else {
        targetH = maxDim;
        targetW = Math.max(1, Math.round(targetH * aspect));
      }
    }

    const canvas = new OffscreenCanvas(targetW, targetH);
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      throw new Error('Failed to create OffscreenCanvas 2d context for heuristic depth.');
    }
    ctx.drawImage(imageBitmap, 0, 0, targetW, targetH);
    const imgData = ctx.getImageData(0, 0, targetW, targetH);

    const result = createSyntheticDepth(targetW, targetH, imgData);
    result.provider = 'heuristic';
    result.source = 'heuristic';
    return result;
  }

  public dispose(): void {
    this.ready = false;
  }
}

/**
 * Composite Pipeline with automatic fallback chain:
 * Primary Model (WebGPU FP16/Q4F16) -> WASM Retry (Q8) -> Heuristic Offline Fallback.
 */
export class CompositeModelPipeline implements ModelPipeline {
  public readonly id = 'composite-depth-pipeline';
  public readonly name = 'Drift Composite Depth Pipeline';
  private readonly candidates: ModelPipeline[];
  private activePipeline: ModelPipeline;
  private readonly fallbackPipeline: HeuristicModelPipeline;

  constructor(
    primaryPipelines: ModelPipeline[] = [
      new ONNXModelPipeline(DEPTH_ANYTHING_V2_CONFIG),
    ],
    fallbackPipeline: HeuristicModelPipeline = new HeuristicModelPipeline()
  ) {
    this.candidates = primaryPipelines;
    this.fallbackPipeline = fallbackPipeline;
    this.activePipeline = this.fallbackPipeline;
  }

  public get provider(): ExecutionProvider {
    return this.activePipeline.provider;
  }

  public get isReady(): boolean {
    return this.activePipeline.isReady;
  }

  public get activeModelName(): string {
    return this.activePipeline.name;
  }

  public async init(onProgress?: (event: DepthProgressEvent) => void): Promise<void> {
    let initialized = false;
    let lastError: unknown = null;

    for (const pipeline of this.candidates) {
      try {
        console.log(`[CompositePipeline] Attempting initialization of ${pipeline.name}...`);
        await pipeline.init(onProgress);
        this.activePipeline = pipeline;
        initialized = true;
        console.log(`[CompositePipeline] Successfully initialized ${pipeline.name} [provider: ${pipeline.provider}].`);
        break;
      } catch (candidateErr) {
        lastError = candidateErr;
        console.warn(
          `[CompositePipeline] Candidate ${pipeline.name} failed initialization:`,
          candidateErr
        );
      }
    }

    if (!initialized) {
      throw lastError instanceof Error
        ? lastError
        : new Error('Failed to download or initialize depth model.');
    }
  }

  public async estimate(
    imageBitmap: ImageBitmap,
    options?: PipelineEstimateOptions
  ): Promise<DepthResult> {
    try {
      return await this.activePipeline.estimate(imageBitmap, options);
    } catch (err) {
      console.error(
        `[CompositePipeline] Active pipeline (${this.activePipeline.name}) inference failed, falling back to heuristic:`,
        err
      );
      if (this.activePipeline !== this.fallbackPipeline) {
        await this.fallbackPipeline.init();
        this.activePipeline = this.fallbackPipeline;
        return await this.fallbackPipeline.estimate(imageBitmap, options);
      }
      throw err;
    }
  }

  public dispose(): void {
    for (const candidate of this.candidates) {
      candidate.dispose();
    }
    this.fallbackPipeline.dispose();
  }
}
