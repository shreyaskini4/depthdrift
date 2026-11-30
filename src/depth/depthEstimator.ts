/**
 * DepthEstimator Manager for Drift
 * 
 * Manages the background Depth Estimation Web Worker:
 * - Worker lifecycle management and message correlation
 * - Vite module worker integration
 * - Zero-copy transfer of ImageBitmap and depth Float32Array buffers
 * - Graceful fallback to synthetic depth generation if worker/model is unavailable
 * 
 * Model Attribution & License:
 * Depth Anything V2 Small ONNX (Quantized Q8)
 * Apache License 2.0 (Apache-2.0)
 * https://www.apache.org/licenses/LICENSE-2.0
 */

import type {
  DepthCacheStatus,
  DepthEstimator,
  DepthModelId,
  DepthProgressEvent,
  DepthResult,
  DepthWorkerRequest,
  DepthWorkerResponse,
  LiveDepthEstimateOptions,
} from '@/types';
import { ModelCacheManager } from './cache';
import { createSyntheticDepth } from './synthetic';
import { computeDepthStats } from './postprocess';

interface PendingRequest {
  resolve: (value?: unknown) => void;
  reject: (reason?: unknown) => void;
  onProgress?: (progress: DepthProgressEvent) => void;
}

export class DepthEstimatorImpl implements DepthEstimator {
  private worker: Worker | null = null;
  private ready: boolean = false;
  private initializing: boolean = false;
  private modelId: DepthModelId = 'v2-small';
  private pendingRequests: Map<string, PendingRequest> = new Map();
  private requestCounter: number = 0;
  private fallbackOnly: boolean = false;
  private localCacheManager: ModelCacheManager = new ModelCacheManager();

  constructor() {
    this.ensureWorker();
  }

  private ensureWorker(): Worker | null {
    if (this.fallbackOnly) return null;
    if (this.worker) return this.worker;

    try {
      this.worker = new Worker(
        new URL('./depth.worker.ts', import.meta.url),
        { type: 'module' }
      );

      this.worker.onmessage = this.handleWorkerMessage.bind(this);
      this.worker.onerror = this.handleWorkerError.bind(this);
      return this.worker;
    } catch (err) {
      console.warn('[DepthEstimator] Failed to instantiate Web Worker. Entering fallback mode:', err);
      this.fallbackOnly = true;
      this.ready = true;
      return null;
    }
  }

  private handleWorkerMessage(event: MessageEvent<DepthWorkerResponse>): void {
    const data = event.data;
    if (!data || !data.id) return;

    const pending = this.pendingRequests.get(data.id);
    if (!pending) return;

    switch (data.type) {
      case 'INIT_PROGRESS':
        if (data.progress && pending.onProgress) {
          pending.onProgress(data.progress);
        }
        break;

      case 'INIT_COMPLETE':
        this.ready = true;
        this.pendingRequests.delete(data.id);
        pending.resolve(undefined);
        break;

      case 'ESTIMATE_RESULT':
        this.pendingRequests.delete(data.id);
        if (data.result) {
          if (!data.id.startsWith('live_')) {
            const stats = computeDepthStats(data.result.data);
            console.log(
              `[Drift Depth] Processed depth: min=${stats.min.toFixed(4)}, max=${stats.max.toFixed(4)}, mean=${stats.mean.toFixed(4)}, std=${stats.std.toFixed(4)}, provider=${data.result.provider || 'wasm'}, source=${data.result.source || 'model'}`
            );
          }
          pending.resolve(data.result);
        } else {
          pending.reject(new Error('Depth worker returned empty result.'));
        }
        break;

      case 'CACHE_CLEARED':
      case 'CACHE_STATUS':
        this.pendingRequests.delete(data.id);
        pending.resolve(data.cacheStatus);
        break;

      case 'ERROR':
        this.pendingRequests.delete(data.id);
        pending.reject(new Error(data.error || 'Unknown worker error occurred.'));
        break;
    }
  }

  private handleWorkerError(err: ErrorEvent): void {
    console.error('[DepthEstimator] Unhandled Web Worker error:', err);
    // Reject all active pending requests
    for (const [id, req] of this.pendingRequests) {
      req.reject(new Error(`Worker error: ${err.message || 'Worker encountered an uncaught error'}`));
      this.pendingRequests.delete(id);
    }
  }

  private nextId(prefix: string = 'req'): string {
    return `${prefix}_${Date.now()}_${++this.requestCounter}`;
  }

  public isReady(): boolean {
    return this.ready;
  }

  public getModelId(): DepthModelId {
    return this.modelId;
  }

  public setModelId(modelId: DepthModelId): void {
    if (this.modelId === modelId) return;
    this.modelId = modelId;
    if (!this.fallbackOnly) {
      this.ready = false;
      this.initializing = false;
    }
  }

  public async clearCachedModels(): Promise<void> {
    const worker = this.worker;
    if (this.fallbackOnly || !worker) {
      await this.localCacheManager.clearCachedModels();
      return;
    }

    const reqId = this.nextId('clear_cache');
    return new Promise<void>((resolve, reject) => {
      this.pendingRequests.set(reqId, {
        resolve: () => resolve(),
        reject: (err) => reject(err),
      });
      worker.postMessage({ type: 'CLEAR_CACHE', id: reqId } satisfies DepthWorkerRequest);
    });
  }

  public async getCacheStatus(): Promise<DepthCacheStatus> {
    const worker = this.worker;
    if (this.fallbackOnly || !worker) {
      return this.localCacheManager.getCacheStatus();
    }

    const reqId = this.nextId('cache_status');
    return new Promise<DepthCacheStatus>((resolve) => {
      this.pendingRequests.set(reqId, {
        resolve: (status) => {
          resolve(
            (status as DepthCacheStatus | undefined) ?? {
              supported: false,
              persisted: false,
              cachedCount: 0,
              cachedKeys: [],
            }
          );
        },
        reject: async () => {
          resolve(await this.localCacheManager.getCacheStatus());
        },
      });
      worker.postMessage({ type: 'GET_CACHE_STATUS', id: reqId } satisfies DepthWorkerRequest);
    });
  }

  public async init(onProgress?: (progress: DepthProgressEvent) => void): Promise<void> {
    if (this.ready) {
      if (onProgress) {
        onProgress({ stage: 'ready', progress: 100, message: 'Depth model already ready.' });
      }
      return;
    }

    if (this.fallbackOnly) {
      this.ready = true;
      if (onProgress) {
        onProgress({
          stage: 'ready',
          progress: 100,
          message: 'Offline procedural fallback active.',
        });
      }
      return;
    }

    if (this.initializing) {
      // Wait for existing initialization to complete
      return new Promise<void>((resolve, reject) => {
        const check = () => {
          if (this.ready) resolve();
          else if (!this.initializing) reject(new Error('Initialization failed previously.'));
          else setTimeout(check, 50);
        };
        check();
      });
    }

    this.initializing = true;
    const worker = this.ensureWorker();

    if (!worker) {
      this.ready = true;
      this.initializing = false;
      return;
    }

    const reqId = this.nextId('init');

    return new Promise<void>((resolve) => {
      this.pendingRequests.set(reqId, {
        resolve: () => {
          this.initializing = false;
          resolve();
        },
        reject: (err) => {
          this.initializing = false;
          console.warn('[DepthEstimator] Remote model init failed, switching to procedural fallback:', err);
          // Don't leave app stranded; mark fallback as active
          this.ready = true;
          if (onProgress) {
            onProgress({
              stage: 'ready',
              progress: 100,
              message: 'Using heuristic fallback depth estimator.',
            });
          }
          resolve();
        },
        onProgress,
      });

      const request: DepthWorkerRequest = {
        type: 'INIT',
        id: reqId,
        modelId: this.modelId,
        options: {
          preferWebGPU: true,
          modelId: this.modelId,
        },
      };

      worker.postMessage(request);
    });
  }

  public async estimateDepth(
    source: ImageBitmap | HTMLImageElement | HTMLCanvasElement | ImageData,
    onProgress?: (progress: DepthProgressEvent) => void
  ): Promise<DepthResult> {
    // 1. Create primary ImageBitmap for worker transfer
    const imageBitmap = await createImageBitmap(source);

    // 2. Create an independent clone/copy of the ImageBitmap before transferring to the worker
    // Used for computeLocalFallback if needed; closed on success to prevent memory leaks
    const fallbackCopy = await createImageBitmap(imageBitmap);

    // If running in local fallback mode
    const worker = this.worker;
    if (this.fallbackOnly || !worker) {
      try {
        imageBitmap.close();
      } catch {
        // ignore
      }
      try {
        const result = await this.computeLocalFallback(fallbackCopy, onProgress);
        return result;
      } finally {
        try {
          fallbackCopy.close();
        } catch {
          // ignore
        }
      }
    }

    const reqId = this.nextId('estimate');

    return new Promise<DepthResult>((resolve, reject) => {
      this.pendingRequests.set(reqId, {
        resolve: (result?: unknown) => {
          // Close the fallback copy on success to prevent memory leaks
          try {
            fallbackCopy.close();
          } catch {
            // ignore
          }

          if (result) {
            resolve(result as DepthResult);
          } else {
            reject(new Error('Depth worker returned empty result.'));
          }
        },
        reject: async (err) => {
          console.warn('[DepthEstimator] Worker depth estimation failed, computing procedural fallback:', err);
          try {
            const fallbackResult = await this.computeLocalFallback(fallbackCopy, onProgress);
            resolve(fallbackResult);
          } catch (fbErr) {
            reject(fbErr);
          } finally {
            // Close the fallback copy after computeLocalFallback completes
            try {
              fallbackCopy.close();
            } catch {
              // ignore
            }
          }
        },
        onProgress,
      });

      const request: DepthWorkerRequest = {
        type: 'ESTIMATE',
        id: reqId,
        imageBitmap,
        modelId: this.modelId,
        options: {
          preferWebGPU: true,
          maxDimension: 518,
          modelId: this.modelId,
        },
      };

      // Transfer ImageBitmap for zero-copy transmission to worker
      worker.postMessage(request, [imageBitmap]);
    });
  }

  /**
   * Fast non-logging, zero-copy live-frame depth estimation for real-time video streams.
   * Transfers ownership of `imageBitmap` to the worker (or closes it in fallback mode).
   */
  public async estimateLiveFrame(
    imageBitmap: ImageBitmap,
    options: LiveDepthEstimateOptions = {}
  ): Promise<DepthResult> {
    const worker = this.worker;
    if (this.fallbackOnly || !worker) {
      try {
        return await this.computeLocalFallback(imageBitmap);
      } finally {
        try {
          imageBitmap.close();
        } catch {
          // ignore
        }
      }
    }

    const reqId = this.nextId('live');
    const inputSize = options.inputSize ?? 308;

    return new Promise<DepthResult>((resolve, reject) => {
      this.pendingRequests.set(reqId, {
        resolve: (result?: unknown) => {
          if (result) {
            resolve(result as DepthResult);
          } else {
            reject(new Error('Depth worker returned empty live result.'));
          }
        },
        reject: (err) => {
          reject(err);
        },
      });

      const request: DepthWorkerRequest = {
        type: 'ESTIMATE',
        id: reqId,
        imageBitmap,
        modelId: this.modelId,
        options: {
          preferWebGPU: true,
          live: true,
          inputSize,
          maxDimension: options.maxDimension ?? inputSize,
          resampleToOriginal: options.resampleToOriginal ?? false,
          rollingBounds: options.rollingBounds ?? true,
          rollingAlpha: options.rollingAlpha ?? 0.15,
          resetRollingBounds: options.resetRollingBounds ?? false,
          modelId: this.modelId,
        },
      };

      worker.postMessage(request, [imageBitmap]);
    });
  }

  /**
   * Generates a procedural heuristic depth map on the main thread
   * if the worker is unavailable or fails.
   */
  private async computeLocalFallback(
    imageBitmap: ImageBitmap,
    onProgress?: (progress: DepthProgressEvent) => void
  ): Promise<DepthResult> {
    if (onProgress) {
      onProgress({
        stage: 'inferring',
        progress: 50,
        message: 'Calculating procedural depth map...',
      });
    }

    const w = imageBitmap.width;
    const h = imageBitmap.height;

    // Read pixel data via offscreen canvas
    let imgData: ImageData | undefined;
    try {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(imageBitmap, 0, 0);
        imgData = ctx.getImageData(0, 0, w, h);
      }
    } catch (e) {
      console.warn('[DepthEstimator] Failed to read ImageData for fallback:', e);
    }

    const result = createSyntheticDepth(w, h, imgData);
    result.provider = 'heuristic';
    result.source = 'heuristic';
    const stats = computeDepthStats(result.data);
    console.log(
      `[Drift Depth] Processed depth (fallback): min=${stats.min.toFixed(4)}, max=${stats.max.toFixed(4)}, mean=${stats.mean.toFixed(4)}, std=${stats.std.toFixed(4)}, provider=heuristic, source=heuristic`
    );

    if (onProgress) {
      onProgress({
        stage: 'ready',
        progress: 100,
        message: 'Procedural depth map generated.',
      });
    }

    return result;
  }

  public dispose(): void {
    if (this.worker) {
      // Reject any pending requests
      for (const [id, req] of this.pendingRequests) {
        req.reject(new Error('DepthEstimator was disposed.'));
        this.pendingRequests.delete(id);
      }
      this.worker.terminate();
      this.worker = null;
    }
    this.ready = false;
    this.initializing = false;
  }
}

/**
 * Creates and returns a DepthEstimator instance.
 */
export function createDepthEstimator(): DepthEstimator {
  return new DepthEstimatorImpl();
}

export { createSyntheticDepth };
