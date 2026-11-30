/**
 * Depth Estimation Types & Model Pipeline Interfaces for Drift
 * 
 * Model Attribution & License Notice:
 * - Depth Anything V2 Small ONNX (fp16 / q4f16 / q8)
 *   Repository: onnx-community/Depth-Anything-V2-Small-ONNX
 *   Original Work: Depth Anything V2 (Lihe Yang et al.)
 *   License: Apache-2.0 (https://www.apache.org/licenses/LICENSE-2.0)
 * - Depth Anything V3 Small ONNX (Experimental, fp16 / q8)
 *   Repository: en970/depth-anything-v3-small-onnx
 *   License: Apache-2.0 (https://www.apache.org/licenses/LICENSE-2.0)
 */

import type {
  DepthCacheStatus,
  DepthModelId,
  DepthProgressEvent,
  DepthResult,
  DepthEstimator,
  DepthWorkerRequest,
  DepthWorkerResponse,
  LiveDepthEstimateOptions,
} from '@/types';
import type { RollingPercentileState } from './postprocess';

export type {
  DepthCacheStatus,
  DepthModelId,
  DepthProgressEvent,
  DepthResult,
  DepthEstimator,
  DepthWorkerRequest,
  DepthWorkerResponse,
  LiveDepthEstimateOptions,
};

export type ExecutionProvider = 'webgpu' | 'wasm' | 'heuristic';

export interface ModelConfig {
  id: string;
  modelId: DepthModelId;
  name: string;
  primaryUrl: string;
  mobileWebGpuUrl?: string;
  wasmUrl?: string;
  fallbackUrls?: string[];
  license: string;
  licenseUrl: string;
  inputWidth: number;
  inputHeight: number;
  /**
   * Input tensor rank:
   * - 4: [1, 3, H, W] (Depth Anything V2)
   * - 5: [1, 1, 3, H, W] (Depth Anything V3)
   */
  inputRank?: 4 | 5;
  mean: [number, number, number];
  std: [number, number, number];
  layout: 'NCHW' | 'NHWC';
  /**
   * Disparity: higher value = closer to camera (1.0 = foreground, 0.0 = background)
   * Metric: higher value = further distance (must be inverted for 1.0 = foreground)
   */
  outputType: 'disparity' | 'metric';
}

export interface PipelineEstimateOptions {
  maxDimension?: number;
  inputSize?: number;
  resampleToOriginal?: boolean;
  rollingState?: RollingPercentileState;
  rollingAlpha?: number;
}

export interface ModelPipeline {
  readonly id: string;
  readonly name: string;
  readonly provider: ExecutionProvider;
  readonly isReady: boolean;

  init(onProgress?: (event: DepthProgressEvent) => void): Promise<void>;
  estimate(
    imageBitmap: ImageBitmap,
    options?: PipelineEstimateOptions
  ): Promise<DepthResult>;
  dispose(): void;
}

export interface ProgressCallback {
  (event: DepthProgressEvent): void;
}
