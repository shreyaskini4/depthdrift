/**
 * Drift - Offline Deterministic Video, GIF, and PNG-Sequence Exporter
 * Supports WebCodecs MP4 (mp4-muxer), WebCodecs WebM (webm-muxer),
 * MediaRecorder fallback, GIF89a, and ZIP PNG sequences.
 */

import { ArrayBufferTarget as Mp4ArrayBufferTarget, Muxer as Mp4Muxer } from 'mp4-muxer';
import { ArrayBufferTarget as WebmArrayBufferTarget, Muxer as WebmMuxer } from 'webm-muxer';
import type { ColorMode, ParticleEngine } from '../types';
import { getBackgroundColor, getExportTimestamp } from './exportSnapshot';
import { canvasToPngBlob, triggerBlobDownload } from './exportStills';
import { getSupportedVideoMimeType } from './exportVideo';
import { GifEncoder } from './gifEncoder';
import { buildZip, type ZipEntryInput } from './zipBuilder';

export type ExportFormat = 'mp4' | 'webm' | 'gif' | 'png-seq';
export type ExportResolution = '720p' | '1080p' | '1440p' | '4k';
export type ExportAspect = 'current' | 'image' | '16:9' | '9:16' | '1:1' | '4:5';
export type ExportFps = 24 | 30 | 60;

export const RESOLUTION_LONG_EDGE: Record<ExportResolution, number> = {
  '720p': 1280,
  '1080p': 1920,
  '1440p': 2560,
  '4k': 3840,
};

export const GIF_MAX_LONG_EDGE = 480;
export const GIF_FPS = 15;
export const GIF_MAX_DURATION_SEC = 8;

export interface ExportProgressInfo {
  frame: number;
  totalFrames: number;
  progress: number; // 0..1
  etaSeconds: number | null;
  phase: 'rendering' | 'encoding' | 'packaging';
}

export interface OfflineExportOptions {
  engine: ParticleEngine;
  overlayCanvas?: HTMLCanvasElement | null;
  includeOverlays?: boolean;
  colorMode: ColorMode;
  format: ExportFormat;
  resolution: ExportResolution;
  aspect: ExportAspect;
  fps: ExportFps;
  durationSec: number;
  currentViewAspect: number;
  imageAspect: number;
  signal?: AbortSignal;
  onProgress?: (info: ExportProgressInfo) => void;
}

export interface ComputedExportDimensions {
  width: number;
  height: number;
  aspectRatio: number;
  clamped: boolean;
  exceedsLimit: boolean;
}

export function isWebCodecsSupported(): boolean {
  return typeof VideoEncoder !== 'undefined' && typeof VideoFrame !== 'undefined';
}

export function resolveAspectRatio(
  aspect: ExportAspect,
  currentViewAspect: number,
  imageAspect: number
): number {
  switch (aspect) {
    case 'current':
      return Math.max(0.2, currentViewAspect || 16 / 9);
    case 'image':
      return Math.max(0.2, imageAspect || 1);
    case '16:9':
      return 16 / 9;
    case '9:16':
      return 9 / 16;
    case '1:1':
      return 1;
    case '4:5':
      return 4 / 5;
  }
}

export function computeExportDimensions(
  resolution: ExportResolution,
  aspectRatio: number,
  format: ExportFormat,
  maxRenderbufferSize: number
): ComputedExportDimensions {
  const safeMax = Math.max(480, Math.min(maxRenderbufferSize || 4096, 4096));
  const rawLongEdge = RESOLUTION_LONG_EDGE[resolution];
  const exceedsLimit = rawLongEdge > safeMax;
  let longEdge = Math.min(rawLongEdge, safeMax);
  let clamped = exceedsLimit;

  if (format === 'gif' && longEdge > GIF_MAX_LONG_EDGE) {
    longEdge = GIF_MAX_LONG_EDGE;
    clamped = true;
  }

  let width: number;
  let height: number;
  if (aspectRatio >= 1) {
    width = longEdge;
    height = Math.round(longEdge / aspectRatio);
  } else {
    height = longEdge;
    width = Math.round(longEdge * aspectRatio);
  }

  // Video codecs require even dimensions
  width = Math.max(2, width - (width % 2));
  height = Math.max(2, height - (height % 2));

  return { width, height, aspectRatio, clamped, exceedsLimit };
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Export cancelled by user.', 'AbortError');
  }
}

function yieldToEventLoop(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function estimateBitrate(width: number, height: number, fps: number): number {
  const pixels = width * height;
  const base = pixels >= 3840 * 2160 ? 28_000_000 : pixels >= 2560 * 1440 ? 16_000_000 : pixels >= 1920 * 1080 ? 10_000_000 : 6_000_000;
  return fps > 30 ? Math.round(base * 1.3) : base;
}

async function selectSupportedVideoConfig(
  codecs: string[],
  width: number,
  height: number,
  fps: number,
  bitrate: number
): Promise<VideoEncoderConfig | null> {
  if (!isWebCodecsSupported()) return null;
  for (const codec of codecs) {
    const config: VideoEncoderConfig = {
      codec,
      width,
      height,
      bitrate,
      framerate: fps,
    };
    try {
      const support = await VideoEncoder.isConfigSupported(config);
      if (support.supported) {
        return support.config ?? config;
      }
    } catch {
      // Try next codec
    }
  }
  return null;
}

function renderCompositeFrame(
  engine: ParticleEngine,
  tSec: number,
  width: number,
  height: number,
  fps: number,
  aspectRatio: number,
  colorMode: ColorMode,
  compositeCtx: CanvasRenderingContext2D,
  overlayCanvas?: HTMLCanvasElement | null,
  includeOverlays?: boolean
): void {
  const rendered = engine.renderOffline(tSec, {
    width,
    height,
    fps,
    aspect: aspectRatio,
  });

  compositeCtx.fillStyle = getBackgroundColor(colorMode);
  compositeCtx.fillRect(0, 0, width, height);
  compositeCtx.drawImage(rendered, 0, 0, width, height);

  if (includeOverlays && overlayCanvas && overlayCanvas.width > 0 && overlayCanvas.height > 0) {
    compositeCtx.drawImage(overlayCanvas, 0, 0, width, height);
  }
}

async function exportWithMediaRecorderFallback(
  options: OfflineExportOptions,
  width: number,
  height: number,
  fps: number,
  durationSec: number,
  aspectRatio: number,
  compositeCanvas: HTMLCanvasElement,
  compositeCtx: CanvasRenderingContext2D
): Promise<string> {
  if (
    typeof HTMLCanvasElement === 'undefined' ||
    !('captureStream' in HTMLCanvasElement.prototype) ||
    typeof MediaRecorder === 'undefined'
  ) {
    throw new Error('Neither WebCodecs nor MediaRecorder video encoding is supported in this browser.');
  }

  const codec = getSupportedVideoMimeType();
  const stream = compositeCanvas.captureStream(fps);
  const chunks: Blob[] = [];
  const recorderOptions: MediaRecorderOptions = {
    videoBitsPerSecond: estimateBitrate(width, height, fps),
  };
  if (codec.mimeType) {
    recorderOptions.mimeType = codec.mimeType;
  }

  const recorder = new MediaRecorder(stream, recorderOptions);
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const stoppedPromise = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = () => reject(new Error('MediaRecorder fallback failed.'));
  });

  const totalFrames = Math.max(1, Math.round(durationSec * fps));
  const frameIntervalMs = 1000 / fps;
  const startTimeSec = options.engine.getRenderState().time;
  const startedAt = performance.now();

  recorder.start(500);
  try {
    for (let i = 0; i < totalFrames; i++) {
      throwIfAborted(options.signal);
      const tSec = startTimeSec + i / fps;
      renderCompositeFrame(
        options.engine,
        tSec,
        width,
        height,
        fps,
        aspectRatio,
        options.colorMode,
        compositeCtx,
        options.overlayCanvas,
        options.includeOverlays
      );

      const elapsed = (performance.now() - startedAt) / 1000;
      const done = i + 1;
      const eta = done > 1 ? Math.max(0, (elapsed / done) * (totalFrames - done)) : null;
      options.onProgress?.({
        frame: done,
        totalFrames,
        progress: done / totalFrames,
        etaSeconds: eta,
        phase: 'encoding',
      });

      await new Promise((r) => setTimeout(r, frameIntervalMs));
    }
  } finally {
    if (recorder.state !== 'inactive') {
      recorder.stop();
    }
    stream.getTracks().forEach((t) => t.stop());
  }

  await stoppedPromise;
  throwIfAborted(options.signal);

  const blob = new Blob(chunks, { type: codec.mimeType || 'video/webm' });
  const ext = codec.extension || 'webm';
  const filename = `drift-export-${getExportTimestamp()}.${ext}`;
  triggerBlobDownload(blob, filename);
  return filename;
}

/**
 * Runs an offline deterministic export and triggers browser download on completion.
 */
export async function runOfflineExport(options: OfflineExportOptions): Promise<string> {
  const {
    engine,
    overlayCanvas,
    includeOverlays = false,
    colorMode,
    format,
    resolution,
    aspect,
    currentViewAspect,
    imageAspect,
    signal,
    onProgress,
  } = options;

  throwIfAborted(signal);

  const maxRb = engine.getMaxRenderbufferSize();
  const aspectRatio = resolveAspectRatio(aspect, currentViewAspect, imageAspect);
  const dims = computeExportDimensions(resolution, aspectRatio, format, maxRb);
  const { width, height } = dims;

  const effectiveFps = format === 'gif' ? GIF_FPS : options.fps;
  const effectiveDuration =
    format === 'gif'
      ? Math.max(1, Math.min(GIF_MAX_DURATION_SEC, options.durationSec))
      : Math.max(1, Math.min(30, options.durationSec));
  const totalFrames = Math.max(1, Math.round(effectiveDuration * effectiveFps));

  const compositeCanvas = document.createElement('canvas');
  compositeCanvas.width = width;
  compositeCanvas.height = height;
  const compositeCtx = compositeCanvas.getContext('2d', {
    alpha: false,
    willReadFrequently: format === 'gif',
  });
  if (!compositeCtx) {
    throw new Error('[Drift Export] Could not create 2D composite canvas.');
  }

  const startTimeSec = engine.getRenderState().time;
  const exportStartMs = performance.now();

  const reportProgress = (frame: number, phase: ExportProgressInfo['phase']) => {
    const elapsedSec = (performance.now() - exportStartMs) / 1000;
    const eta =
      frame >= 2 && frame < totalFrames
        ? Math.max(0, (elapsedSec / frame) * (totalFrames - frame))
        : frame >= totalFrames
          ? 0
          : null;
    onProgress?.({
      frame,
      totalFrames,
      progress: Math.min(1, frame / totalFrames),
      etaSeconds: eta,
      phase,
    });
  };

  // 1. GIF export
  if (format === 'gif') {
    const gif = new GifEncoder(width, height, effectiveFps);
    for (let i = 0; i < totalFrames; i++) {
      throwIfAborted(signal);
      const tSec = startTimeSec + i / effectiveFps;
      renderCompositeFrame(
        engine,
        tSec,
        width,
        height,
        effectiveFps,
        aspectRatio,
        colorMode,
        compositeCtx,
        overlayCanvas,
        includeOverlays
      );
      const imgData = compositeCtx.getImageData(0, 0, width, height);
      gif.addFrame(imgData.data);
      reportProgress(i + 1, 'encoding');
      await yieldToEventLoop();
    }
    throwIfAborted(signal);
    reportProgress(totalFrames, 'packaging');
    const blob = gif.finish();
    const filename = `drift-export-${getExportTimestamp()}.gif`;
    triggerBlobDownload(blob, filename);
    return filename;
  }

  // 2. PNG Sequence (ZIP) export
  if (format === 'png-seq') {
    const entries: ZipEntryInput[] = [];
    for (let i = 0; i < totalFrames; i++) {
      throwIfAborted(signal);
      const tSec = startTimeSec + i / effectiveFps;
      renderCompositeFrame(
        engine,
        tSec,
        width,
        height,
        effectiveFps,
        aspectRatio,
        colorMode,
        compositeCtx,
        overlayCanvas,
        includeOverlays
      );
      const pngBlob = await canvasToPngBlob(compositeCanvas);
      const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
      const frameNum = String(i + 1).padStart(4, '0');
      entries.push({ name: `frame-${frameNum}.png`, data: pngBytes });
      reportProgress(i + 1, 'rendering');
      await yieldToEventLoop();
    }
    throwIfAborted(signal);
    reportProgress(totalFrames, 'packaging');
    const zipBlob = buildZip(entries);
    const filename = `drift-frames-${getExportTimestamp()}.zip`;
    triggerBlobDownload(zipBlob, filename);
    return filename;
  }

  // 3. MP4 (WebCodecs + mp4-muxer) or WebM (WebCodecs + webm-muxer)
  const bitrate = estimateBitrate(width, height, effectiveFps);

  if (format === 'mp4') {
    const avcConfig = await selectSupportedVideoConfig(
      ['avc1.640033', 'avc1.640028', 'avc1.4d002a', 'avc1.42001f', 'avc1.42E01E'],
      width,
      height,
      effectiveFps,
      bitrate
    );

    if (!avcConfig) {
      // Fallback to MediaRecorder WebM when WebCodecs H.264 is unavailable
      return exportWithMediaRecorderFallback(
        options,
        width,
        height,
        effectiveFps,
        effectiveDuration,
        aspectRatio,
        compositeCanvas,
        compositeCtx
      );
    }

    const target = new Mp4ArrayBufferTarget();
    const muxer = new Mp4Muxer({
      target,
      video: {
        codec: 'avc',
        width,
        height,
      },
      fastStart: 'in-memory',
    });

    let encoderError: Error | null = null;
    const encoder = new VideoEncoder({
      output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
      error: (err) => {
        encoderError = err instanceof Error ? err : new Error(String(err));
      },
    });
    encoder.configure(avcConfig);

    const frameDurationUs = Math.round(1_000_000 / effectiveFps);
    try {
      for (let i = 0; i < totalFrames; i++) {
        throwIfAborted(signal);
        if (encoderError) throw encoderError;

        const tSec = startTimeSec + i / effectiveFps;
        renderCompositeFrame(
          engine,
          tSec,
          width,
          height,
          effectiveFps,
          aspectRatio,
          colorMode,
          compositeCtx,
          overlayCanvas,
          includeOverlays
        );

        const timestampUs = Math.round(i * (1_000_000 / effectiveFps));
        const frame = new VideoFrame(compositeCanvas, {
          timestamp: timestampUs,
          duration: frameDurationUs,
        });
        encoder.encode(frame, { keyFrame: i % (effectiveFps * 2) === 0 });
        frame.close();

        while (encoder.encodeQueueSize > 8) {
          throwIfAborted(signal);
          await yieldToEventLoop();
        }

        reportProgress(i + 1, 'encoding');
        await yieldToEventLoop();
      }

      throwIfAborted(signal);
      reportProgress(totalFrames, 'packaging');
      await encoder.flush();
      if (encoderError) throw encoderError;
      muxer.finalize();
    } finally {
      if (encoder.state !== 'closed') {
        encoder.close();
      }
    }

    const blob = new Blob([target.buffer], { type: 'video/mp4' });
    const filename = `drift-export-${getExportTimestamp()}.mp4`;
    triggerBlobDownload(blob, filename);
    return filename;
  }

  // format === 'webm'
  const vpConfig = await selectSupportedVideoConfig(
    ['vp09.00.10.08', 'vp8'],
    width,
    height,
    effectiveFps,
    bitrate
  );

  if (!vpConfig) {
    return exportWithMediaRecorderFallback(
      options,
      width,
      height,
      effectiveFps,
      effectiveDuration,
      aspectRatio,
      compositeCanvas,
      compositeCtx
    );
  }

  const isVp9 = vpConfig.codec.startsWith('vp09');
  const target = new WebmArrayBufferTarget();
  const muxer = new WebmMuxer({
    target,
    video: {
      codec: isVp9 ? 'V_VP9' : 'V_VP8',
      width,
      height,
      frameRate: effectiveFps,
    },
  });

  let encoderError: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => muxer.addVideoChunk(chunk, meta),
    error: (err) => {
      encoderError = err instanceof Error ? err : new Error(String(err));
    },
  });
  encoder.configure(vpConfig);

  const frameDurationUs = Math.round(1_000_000 / effectiveFps);
  try {
    for (let i = 0; i < totalFrames; i++) {
      throwIfAborted(signal);
      if (encoderError) throw encoderError;

      const tSec = startTimeSec + i / effectiveFps;
      renderCompositeFrame(
        engine,
        tSec,
        width,
        height,
        effectiveFps,
        aspectRatio,
        colorMode,
        compositeCtx,
        overlayCanvas,
        includeOverlays
      );

      const timestampUs = Math.round(i * (1_000_000 / effectiveFps));
      const frame = new VideoFrame(compositeCanvas, {
        timestamp: timestampUs,
        duration: frameDurationUs,
      });
      encoder.encode(frame, { keyFrame: i % (effectiveFps * 2) === 0 });
      frame.close();

      while (encoder.encodeQueueSize > 8) {
        throwIfAborted(signal);
        await yieldToEventLoop();
      }

      reportProgress(i + 1, 'encoding');
      await yieldToEventLoop();
    }

    throwIfAborted(signal);
    reportProgress(totalFrames, 'packaging');
    await encoder.flush();
    if (encoderError) throw encoderError;
    muxer.finalize();
  } finally {
    if (encoder.state !== 'closed') {
      encoder.close();
    }
  }

  const blob = new Blob([target.buffer], { type: 'video/webm' });
  const filename = `drift-export-${getExportTimestamp()}.webm`;
  triggerBlobDownload(blob, filename);
  return filename;
}
