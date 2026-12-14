/**
 * Web Worker for Client-Side Depth Estimation in Drift
 *
 * ============================================================================
 * MODEL ATTRIBUTION & LICENSE NOTICE:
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
 * Features:
 * - Versioned Cache API persistence under 'drift-models-v2'
 * - Streaming download with percent progress reporting
 * - Automatic retry on network failure
 * - Execution provider fallback: WebGPU -> WASM -> Heuristic
 * - Min-max depth normalization to [0.0, 1.0] (1.0 = foreground, 0.0 = background)
 * ============================================================================
 */

import type {
  DepthModelId,
  DepthProgressEvent,
  DepthWorkerRequest,
  DepthWorkerResponse,
} from '@/types';
import { DEFAULT_MODEL_CACHE_NAME, ModelCacheManager } from './cache';
import {
  CompositeModelPipeline,
  getModelConfig,
  HeuristicModelPipeline,
  ONNXModelPipeline,
} from './pipeline';
import { computeDepthStats, createRollingPercentileState } from './postprocess';

interface WorkerContext {
  postMessage(message: DepthWorkerResponse, transfer?: Transferable[]): void;
  onmessage: ((e: MessageEvent<DepthWorkerRequest>) => void) | null;
}

const workerScope = self as unknown as WorkerContext;
const cacheManager = new ModelCacheManager(DEFAULT_MODEL_CACHE_NAME);

let compositePipeline: CompositeModelPipeline | null = null;
let currentModelId: DepthModelId = 'v2-small';
let currentCustomUrl: string | undefined;
let liveRollingState = createRollingPercentileState();
let requestQueue: Promise<void> = Promise.resolve();

function getOrCreatePipeline(
  preferWebGPU: boolean = true,
  modelId: DepthModelId = 'v2-small',
  customModelUrl?: string
): CompositeModelPipeline {
  if (compositePipeline && currentModelId === modelId && currentCustomUrl === customModelUrl) {
    return compositePipeline;
  }

  if (compositePipeline) {
    compositePipeline.dispose();
    compositePipeline = null;
  }

  currentModelId = modelId;
  currentCustomUrl = customModelUrl;

  const baseConfig = getModelConfig(modelId);
  const primaryConfig = { ...baseConfig };
  if (customModelUrl) {
    primaryConfig.primaryUrl = customModelUrl;
  }

  const primaryPipeline = new ONNXModelPipeline(primaryConfig, {
    preferWebGPU,
    cacheName: DEFAULT_MODEL_CACHE_NAME,
  });

  const heuristicFallback = new HeuristicModelPipeline();

  compositePipeline = new CompositeModelPipeline(
    [primaryPipeline],
    heuristicFallback
  );

  return compositePipeline;
}

workerScope.onmessage = (event: MessageEvent<DepthWorkerRequest>) => {
  const request = event.data;
  if (!request || !request.type) return;

  requestQueue = requestQueue
    .catch(() => {})
    .then(() => handleWorkerMessage(request));
};

async function handleWorkerMessage(request: DepthWorkerRequest): Promise<void> {

  const { type, id, imageBitmap, modelUrl, modelId: reqModelId, options } = request;
  const resolvedModelId: DepthModelId = reqModelId || options?.modelId || currentModelId || 'v2-small';

  try {
    switch (type) {
      case 'INIT': {
        const preferWebGPU = options?.preferWebGPU ?? true;
        const pipeline = getOrCreatePipeline(preferWebGPU, resolvedModelId, modelUrl);
        let lastModelName: string | undefined;
        let lastFromCache = false;

        const onProgress = (prog: DepthProgressEvent) => {
          if (prog.modelName) lastModelName = prog.modelName;
          if (prog.fromCache) lastFromCache = true;
          const response: DepthWorkerResponse = {
            type: 'INIT_PROGRESS',
            id,
            progress: prog,
          };
          workerScope.postMessage(response);
        };

        await pipeline.init(onProgress);
        liveRollingState = createRollingPercentileState();

        const completeResponse: DepthWorkerResponse = {
          type: 'INIT_COMPLETE',
          id,
          progress: {
            stage: 'ready',
            progress: 100,
            modelName: lastModelName,
            fromCache: lastFromCache,
            provider: pipeline.provider,
            message: `Depth pipeline initialized (${pipeline.provider})`,
          },
        };
        workerScope.postMessage(completeResponse);
        break;
      }

      case 'ESTIMATE': {
        if (!imageBitmap) {
          throw new Error('ESTIMATE request received without an ImageBitmap payload.');
        }

        const isLive = !!options?.live;
        if (isLive && options?.resetRollingBounds) {
          liveRollingState = createRollingPercentileState();
        }

        const preferWebGPU = options?.preferWebGPU ?? true;
        const pipeline = getOrCreatePipeline(preferWebGPU, resolvedModelId, modelUrl);

        if (!pipeline.isReady) {
          await pipeline.init((prog) => {
            workerScope.postMessage({
              type: 'INIT_PROGRESS',
              id,
              progress: prog,
            });
          });
        }

        if (!isLive) {
          workerScope.postMessage({
            type: 'INIT_PROGRESS',
            id,
            progress: {
              stage: 'inferring',
              progress: 50,
              provider: pipeline.provider,
              message: 'Calculating monocular depth tensor...',
            },
          });
        }

        const depthResult = await pipeline.estimate(imageBitmap, {
          maxDimension: options?.maxDimension,
          inputSize: options?.inputSize,
          resampleToOriginal: options?.resampleToOriginal ?? !isLive,
          rollingState: isLive && options?.rollingBounds !== false ? liveRollingState : undefined,
          rollingAlpha: options?.rollingAlpha,
        });

        depthResult.provider = pipeline.provider;
        depthResult.source = pipeline.provider === 'heuristic' ? 'heuristic' : 'model';

        if (!isLive) {
          const stats = computeDepthStats(depthResult.data);
          console.log(
            `[Drift Depth Worker] Model=${resolvedModelId} | Depth result: min=${stats.min.toFixed(4)}, max=${stats.max.toFixed(4)}, mean=${stats.mean.toFixed(4)}, std=${stats.std.toFixed(4)} | Provider: ${pipeline.provider.toUpperCase()} | Source: ${depthResult.source.toUpperCase()}`
          );
        }

        try {
          imageBitmap.close();
        } catch {
          // Best effort
        }

        const estimateResponse: DepthWorkerResponse = {
          type: 'ESTIMATE_RESULT',
          id,
          result: depthResult,
        };

        workerScope.postMessage(estimateResponse, [depthResult.data.buffer]);
        break;
      }

      case 'CLEAR_CACHE': {
        await cacheManager.clearCachedModels();
        const cacheStatus = await cacheManager.getCacheStatus();
        workerScope.postMessage({
          type: 'CACHE_CLEARED',
          id,
          cacheStatus,
        });
        break;
      }

      case 'GET_CACHE_STATUS': {
        const cacheStatus = await cacheManager.getCacheStatus();
        workerScope.postMessage({
          type: 'CACHE_STATUS',
          id,
          cacheStatus,
        });
        break;
      }

      default:
        throw new Error(`Unknown DepthWorkerRequest type: ${(request as DepthWorkerRequest).type}`);
    }
  } catch (error) {
    const errorMsg = error instanceof Error ? error.message : String(error);
    console.error(`[DepthWorker] Error handling ${type} request [id=${id}]:`, error);

    if (imageBitmap) {
      try {
        imageBitmap.close();
      } catch {
        // Best effort
      }
    }

    const errorResponse: DepthWorkerResponse = {
      type: 'ERROR',
      id,
      error: errorMsg,
    };
    workerScope.postMessage(errorResponse);
  }
}
