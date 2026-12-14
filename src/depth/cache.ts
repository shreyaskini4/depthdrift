/**
 * Cache API and Resilient Model Downloader for Drift
 *
 * Manages model caching under versioned CacheStorage 'drift-models-v2'
 * keyed by modelId + fileName, cleans up stale 'drift-models-*' caches,
 * requests persistent storage, and provides streaming progress + retry.
 *
 * License: Apache-2.0
 */

import type { DepthCacheStatus } from '@/types';

export interface DownloadProgress {
  loaded: number;
  total: number;
  percent: number;
  fromCache?: boolean;
}

export const MODEL_CACHE_VERSION = 'v2';
export const MODEL_CACHE_PREFIX = 'drift-models-';
export const DEFAULT_MODEL_CACHE_NAME = `${MODEL_CACHE_PREFIX}${MODEL_CACHE_VERSION}`;

export class ModelCacheManager {
  private readonly cacheName: string;
  private staleCleaned: boolean = false;
  private persistenceRequested: boolean = false;

  constructor(cacheName: string = DEFAULT_MODEL_CACHE_NAME) {
    this.cacheName = cacheName;
  }

  /**
   * Check if Cache API is available in the current execution context.
   */
  private isCacheAvailable(): boolean {
    return typeof caches !== 'undefined' && typeof caches.open === 'function';
  }

  /**
   * Build a versioned cache key URL scoped by modelId and fileName.
   */
  public buildCacheKey(modelId: string, url: string): string {
    const fileName = url.split('/').pop()?.split('?')[0] || 'model.onnx';
    return `https://drift.cache/${this.cacheName}-${encodeURIComponent(modelId)}-${encodeURIComponent(fileName)}`;
  }

  /**
   * Delete any stale Drift model caches from previous versions (e.g. drift-models-v1).
   */
  public async cleanupStaleCaches(): Promise<void> {
    if (this.staleCleaned || !this.isCacheAvailable() || typeof caches.keys !== 'function') {
      return;
    }
    this.staleCleaned = true;
    try {
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(MODEL_CACHE_PREFIX) && key !== this.cacheName)
          .map((staleKey) => caches.delete(staleKey))
      );
    } catch (err) {
      console.warn('[ModelCacheManager] Failed to clean up stale caches:', err);
    }
  }

  /**
   * Best-effort request for persistent storage so the browser does not evict cached weights.
   */
  public async requestStoragePersistence(): Promise<boolean> {
    if (typeof navigator === 'undefined' || !navigator.storage?.persist) {
      return false;
    }
    try {
      const alreadyPersisted = navigator.storage.persisted
        ? await navigator.storage.persisted()
        : false;
      if (alreadyPersisted) return true;
      return await navigator.storage.persist();
    } catch {
      return false;
    }
  }

  /**
   * Open the Drift models cache storage.
   */
  private async getCache(): Promise<Cache | null> {
    if (!this.isCacheAvailable()) return null;
    await this.cleanupStaleCaches();
    try {
      return await caches.open(this.cacheName);
    } catch (err) {
      console.warn(`[ModelCacheManager] Unable to open cache "${this.cacheName}":`, err);
      return null;
    }
  }

  /**
   * Clear all Drift model caches (current and legacy).
   */
  public async clearCachedModels(): Promise<void> {
    if (!this.isCacheAvailable()) return;
    try {
      if (typeof caches.keys === 'function') {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((key) => key.startsWith(MODEL_CACHE_PREFIX))
            .map((key) => caches.delete(key))
        );
      } else {
        await caches.delete(this.cacheName);
      }
      this.staleCleaned = false;
    } catch (err) {
      console.warn('[ModelCacheManager] Failed to clear cached models:', err);
      throw err;
    }
  }

  /**
   * Inspect CacheStorage & StorageManager persistence status.
   */
  public async getCacheStatus(): Promise<DepthCacheStatus> {
    const supported = this.isCacheAvailable();
    let persisted = false;
    let usageBytes: number | undefined;
    const cachedKeys: string[] = [];

    if (typeof navigator !== 'undefined' && navigator.storage) {
      try {
        if (navigator.storage.persisted) {
          persisted = await navigator.storage.persisted();
        }
        if (navigator.storage.estimate) {
          const est = await navigator.storage.estimate();
          if (typeof est.usage === 'number') {
            usageBytes = est.usage;
          }
        }
      } catch {
        // Ignore storage inspection errors
      }
    }

    if (supported) {
      try {
        const cache = await this.getCache();
        if (cache) {
          const requests = await cache.keys();
          for (const req of requests) {
            const label = req.url.replace(`https://drift.cache/${this.cacheName}-`, '');
            cachedKeys.push(decodeURIComponent(label));
          }
        }
      } catch {
        // Ignore cache key listing errors
      }
    }

    return {
      supported,
      persisted,
      cachedCount: cachedKeys.length,
      cachedKeys,
      usageBytes,
    };
  }

  /**
   * Check if a model URL is already cached.
   */
  public async isCached(url: string, modelId: string = 'default'): Promise<boolean> {
    const cache = await this.getCache();
    if (!cache) return false;
    try {
      const versionedKey = this.buildCacheKey(modelId, url);
      const match = (await cache.match(versionedKey)) || (await cache.match(url));
      return !!match;
    } catch {
      return false;
    }
  }

  /**
   * Retrieve cached model ArrayBuffer or fetch from network with progress and retry.
   */
  public async getOrFetch(
    primaryUrl: string,
    fallbackUrls: string[] = [],
    onProgress?: (progress: DownloadProgress) => void,
    modelId: string = 'default'
  ): Promise<ArrayBuffer> {
    const cache = await this.getCache();
    const urlsToTry = [primaryUrl, ...fallbackUrls];

    // 1. Check cache for primary and fallback URLs using versioned keys
    if (cache) {
      try {
        for (const url of urlsToTry) {
          const versionedKey = this.buildCacheKey(modelId, url);
          const cachedResponse = (await cache.match(versionedKey)) || (await cache.match(url));
          if (cachedResponse) {
            const buffer = await cachedResponse.arrayBuffer();
            if (onProgress) {
              onProgress({
                loaded: buffer.byteLength,
                total: buffer.byteLength,
                percent: 100,
                fromCache: true,
              });
            }
            return buffer;
          }
        }
      } catch (cacheErr) {
        console.warn('[ModelCacheManager] Cache lookup error, falling back to network:', cacheErr);
      }
    }

    // 2. Fetch with retries
    let lastError: Error | null = null;

    for (const url of urlsToTry) {
      try {
        const buffer = await this.fetchWithRetry(url, onProgress, 1);

        // Cache the downloaded buffer under versioned key
        if (cache) {
          if (!this.persistenceRequested) {
            this.persistenceRequested = true;
            void this.requestStoragePersistence();
          }
          try {
            const versionedKey = this.buildCacheKey(modelId, url);
            const responseToCache = new Response(buffer.slice(0), {
              headers: {
                'Content-Type': 'application/octet-stream',
                'Content-Length': buffer.byteLength.toString(),
              },
            });
            await cache.put(versionedKey, responseToCache);
          } catch (putErr) {
            console.warn('[ModelCacheManager] Failed to write downloaded model to cache:', putErr);
          }
        }

        return buffer;
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        console.warn(`[ModelCacheManager] Attempt for ${url} failed: ${lastError.message}`);
      }
    }

    throw lastError || new Error('Failed to download model from all configured URLs.');
  }

  /**
   * Retrieves an ONNX model buffer and any associated external data file (.onnx_data).
   */
  public async getModelWithExternalData(
    modelUrl: string,
    onProgress?: (progress: DownloadProgress) => void,
    modelId: string = 'default',
    expectExternalData: boolean = true
  ): Promise<{ modelBuffer: ArrayBuffer; externalData?: { path: string; data: Uint8Array } }> {
    // 1. Fetch primary .onnx graph definition
    const modelBuffer = await this.getOrFetch(modelUrl, [], expectExternalData ? undefined : onProgress, modelId);

    // 2. Check and fetch associated .onnx_data file if expected
    if (expectExternalData && modelUrl.endsWith('.onnx')) {
      const dataUrl = modelUrl.replace(/\.onnx$/, '.onnx_data');
      const dataFileName = dataUrl.split('/').pop() || 'model.onnx_data';

      try {
        const dataBuffer = await this.getOrFetch(dataUrl, [], onProgress, modelId);
        return {
          modelBuffer,
          externalData: {
            path: dataFileName,
            data: new Uint8Array(dataBuffer),
          },
        };
      } catch (dataErr) {
        // Model might be self-contained without a separate external data file
        console.log(`[ModelCacheManager] No external data file loaded for ${modelUrl}:`, dataErr);
      }
    }

    return { modelBuffer };
  }

  /**
   * Fetch a resource with ReadableStream progress tracking and at least 1 retry.
   */
  private async fetchWithRetry(
    url: string,
    onProgress?: (progress: DownloadProgress) => void,
    maxRetries: number = 1
  ): Promise<ArrayBuffer> {
    let attempt = 0;
    while (attempt <= maxRetries) {
      try {
        return await this.streamingFetch(url, onProgress);
      } catch (err) {
        attempt++;
        if (attempt > maxRetries) {
          throw err;
        }
        // Wait 1 second before retry
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    throw new Error(`Exceeded max retries for ${url}`);
  }

  /**
   * Stream download using fetch and ReadableStream reader to calculate exact percentage.
   */
  private async streamingFetch(
    url: string,
    onProgress?: (progress: DownloadProgress) => void
  ): Promise<ArrayBuffer> {
    const response = await fetch(url, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-cache',
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status} (${response.statusText}) while fetching ${url}`);
    }

    const contentLengthHeader = response.headers.get('content-length');
    const totalBytes = contentLengthHeader ? parseInt(contentLengthHeader, 10) : 0;

    if (!response.body) {
      // Body stream not available; fallback to standard arrayBuffer()
      const buffer = await response.arrayBuffer();
      if (onProgress) {
        onProgress({ loaded: buffer.byteLength, total: buffer.byteLength, percent: 100 });
      }
      return buffer;
    }

    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let loadedBytes = 0;

    let doneReading = false;
    while (!doneReading) {
      const { done, value } = await reader.read();
      if (done) {
        doneReading = true;
        break;
      }

      if (value) {
        chunks.push(value);
        loadedBytes += value.byteLength;

        if (onProgress) {
          const percent = totalBytes > 0
            ? Math.min(100, Math.round((loadedBytes / totalBytes) * 100))
            : 0;
          onProgress({ loaded: loadedBytes, total: totalBytes, percent });
        }
      }
    }

    // Combine chunks into single ArrayBuffer
    const combined = new Uint8Array(loadedBytes);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }

    if (onProgress) {
      onProgress({ loaded: loadedBytes, total: loadedBytes, percent: 100 });
    }

    return combined.buffer;
  }
}
