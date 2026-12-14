/**
 * Explicit Depth Model & Capability State Machine for Drift
 *
 * Centralizes model lifecycle states (`idle`, `downloading`, `initializing`,
 * `inferring`, `ready`, `error`), active backend detection (`webgpu`, `wasm`,
 * `heuristic`, `unknown`), download/cache progress, offline status, and
 * structured error recovery metadata.
 */

import type { DepthModelId, DepthProgressEvent } from '@/types';

export type ModelLifecycleState =
  | 'idle'
  | 'downloading'
  | 'initializing'
  | 'inferring'
  | 'ready'
  | 'error';

export type ModelBackend = 'webgpu' | 'wasm' | 'heuristic' | 'unknown';

export interface ModelErrorInfo {
  title: string;
  message: string;
  actionHint: string;
  code?: string;
}

export interface ModelStateSnapshot {
  state: ModelLifecycleState;
  modelId: DepthModelId;
  modelName: string;
  backend: ModelBackend;
  progress: number;
  loaded?: number;
  total?: number;
  fromCache: boolean;
  isOffline: boolean;
  hasCachedModel: boolean;
  error: ModelErrorInfo | null;
  statusMessage?: string;
}

export type ModelStateListener = (snapshot: ModelStateSnapshot) => void;

export function getModelDisplayName(modelId: DepthModelId): string {
  return modelId === 'v3-small' ? 'Depth Anything V3 Small' : 'Depth Anything V2 Small';
}

export function detectBrowserBackendCapability(): ModelBackend {
  if (typeof navigator === 'undefined') return 'unknown';
  const nav = navigator as Navigator & { gpu?: unknown };
  if ('gpu' in nav && !!nav.gpu) {
    return 'webgpu';
  }
  return 'wasm';
}

export function getBackendLabel(backend: ModelBackend): string {
  switch (backend) {
    case 'webgpu':
      return 'WebGPU';
    case 'wasm':
      return 'WASM';
    case 'heuristic':
      return 'Heuristic';
    default:
      return 'Detecting';
  }
}

export function getBackendHelpText(backend: ModelBackend): string {
  switch (backend) {
    case 'webgpu':
      return 'Hardware-accelerated inference via WebGPU.';
    case 'wasm':
      return 'Running on CPU via WASM — slower than WebGPU, but works everywhere.';
    case 'heuristic':
      return 'Approximate local depth — no neural model weights required.';
    default:
      return 'Checking WebGPU and WASM availability on this device.';
  }
}

export function getOfflineStatusNote(snapshot: Pick<ModelStateSnapshot, 'isOffline' | 'hasCachedModel' | 'backend'>): string {
  if (snapshot.backend === 'heuristic') {
    return snapshot.isOffline
      ? 'Offline — approximate local depth active.'
      : 'Approximate local depth active — no model download needed.';
  }
  if (snapshot.isOffline) {
    return snapshot.hasCachedModel
      ? 'Offline — cached model works without an internet connection.'
      : 'Offline with no cached model — connect to download, or retry.';
  }
  if (snapshot.hasCachedModel) {
    return 'Cached locally — works offline after first download.';
  }
  return 'After first download, the model is cached and works offline.';
}

export function classifyModelError(
  err: unknown,
  context: {
    isOffline: boolean;
    hasCachedModel: boolean;
    stage?: ModelLifecycleState;
  }
): ModelErrorInfo {
  const raw = err instanceof Error ? err.message : String(err ?? '');
  const lower = raw.toLowerCase();

  if (context.isOffline && !context.hasCachedModel) {
    return {
      title: 'Offline — model not cached',
      message: 'You are offline and the depth model has not been downloaded yet.',
      actionHint: 'Connect to the internet and retry, or continue with approximate depth.',
      code: 'OFFLINE_NO_CACHE',
    };
  }

  if (
    lower.includes('fetch') ||
    lower.includes('network') ||
    lower.includes('failed to download') ||
    lower.includes('timeout') ||
    lower.includes('http') ||
    lower.includes('cors')
  ) {
    return {
      title: 'Model download failed',
      message: 'The depth model weights could not be downloaded right now.',
      actionHint: 'Check your connection and click Retry, or continue with approximate depth.',
      code: 'NETWORK_ERROR',
    };
  }

  if (context.stage === 'inferring') {
    return {
      title: 'Depth estimation failed',
      message: 'Could not compute depth for this image.',
      actionHint: 'Click Retry to try again, or continue with approximate depth.',
      code: 'INFERENCE_ERROR',
    };
  }

  return {
    title: 'Model initialization failed',
    message: 'The on-device depth model could not be initialized on this browser.',
    actionHint: 'Click Retry, switch model variant in Settings, or continue with approximate depth.',
    code: 'INIT_ERROR',
  };
}

export class ModelStateStore {
  private snapshot: ModelStateSnapshot;
  private listeners: Set<ModelStateListener> = new Set();

  constructor(initialModelId: DepthModelId = 'v2-small') {
    const isOffline = typeof navigator !== 'undefined' ? !navigator.onLine : false;
    this.snapshot = {
      state: 'idle',
      modelId: initialModelId,
      modelName: getModelDisplayName(initialModelId),
      backend: 'unknown',
      progress: 0,
      fromCache: false,
      isOffline,
      hasCachedModel: false,
      error: null,
    };

    if (typeof window !== 'undefined') {
      const syncOnline = () => {
        this.setOffline(!navigator.onLine);
      };
      window.addEventListener('online', syncOnline);
      window.addEventListener('offline', syncOnline);
    }
  }

  public getSnapshot(): ModelStateSnapshot {
    return {
      ...this.snapshot,
      error: this.snapshot.error ? { ...this.snapshot.error } : null,
    };
  }

  public subscribe(listener: ModelStateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    const snap = this.getSnapshot();
    for (const listener of this.listeners) {
      listener(snap);
    }
  }

  public setState(partial: Partial<ModelStateSnapshot>): void {
    this.snapshot = {
      ...this.snapshot,
      ...partial,
    };
    this.emit();
  }

  public setModelId(modelId: DepthModelId): void {
    if (this.snapshot.modelId === modelId) return;
    this.setState({
      modelId,
      modelName: getModelDisplayName(modelId),
    });
  }

  public setOffline(isOffline: boolean): void {
    if (this.snapshot.isOffline === isOffline) return;
    this.setState({ isOffline });
  }

  public setHasCachedModel(hasCachedModel: boolean): void {
    if (this.snapshot.hasCachedModel === hasCachedModel) return;
    this.setState({ hasCachedModel });
  }

  public transition(state: ModelLifecycleState, patch: Partial<ModelStateSnapshot> = {}): void {
    this.setState({
      state,
      error: state === 'error' ? (patch.error ?? this.snapshot.error) : null,
      ...patch,
    });
  }

  public applyProgressEvent(event: DepthProgressEvent): void {
    let nextState: ModelLifecycleState;
    switch (event.stage) {
      case 'downloading':
        nextState = 'downloading';
        break;
      case 'compiling':
        nextState = 'initializing';
        break;
      case 'inferring':
        nextState = 'inferring';
        break;
      case 'ready':
      default:
        nextState = 'ready';
        break;
    }

    const nextBackend: ModelBackend = event.provider ?? this.snapshot.backend;
    const fromCache = event.fromCache ?? (nextState === 'downloading' ? false : this.snapshot.fromCache);
    const hasCachedModel =
      this.snapshot.hasCachedModel ||
      fromCache ||
      (nextState === 'ready' && nextBackend !== 'heuristic');

    this.setState({
      state: nextState,
      progress: Math.min(100, Math.max(0, Math.round(event.progress))),
      loaded: event.loaded,
      total: event.total,
      modelName: event.modelName || this.snapshot.modelName,
      fromCache,
      hasCachedModel,
      backend: nextBackend,
      statusMessage: event.message,
      error: null,
    });
  }

  public setError(error: ModelErrorInfo): void {
    this.setState({
      state: 'error',
      error,
      progress: 0,
    });
  }

  public reset(): void {
    this.setState({
      state: 'idle',
      progress: 0,
      loaded: undefined,
      total: undefined,
      error: null,
      statusMessage: undefined,
    });
  }
}

export const modelState = new ModelStateStore();
