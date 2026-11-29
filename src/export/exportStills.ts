/**
 * Drift - Stills, Depth Map PNG, and Binary PLY Point Cloud Exporters
 */

import type { ColorMode, DepthResult, ParticleEngine } from '../types';
import { getBackgroundColor, getExportTimestamp } from './exportSnapshot';

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const blobUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.style.display = 'none';
  link.href = blobUrl;
  link.download = filename;

  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);

  setTimeout(() => {
    URL.revokeObjectURL(blobUrl);
  }, 5000);
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new Error('[Drift Export] Failed to serialize canvas to PNG blob.'));
        return;
      }
      resolve(blob);
    }, 'image/png');
  });
}

export interface ScaledSnapshotOptions {
  engine: ParticleEngine;
  overlayCanvas: HTMLCanvasElement;
  colorMode: ColorMode;
  scale: 1 | 2 | 4;
  tSec?: number;
}

/**
 * Exports a composite PNG snapshot at 1x, 2x, or 4x the current viewport CSS size,
 * clamped safely to gl.MAX_RENDERBUFFER_SIZE.
 */
export async function exportScaledSnapshot(options: ScaledSnapshotOptions): Promise<string> {
  const { engine, overlayCanvas, colorMode, scale, tSec } = options;

  const baseW = Math.max(2, engine.canvas.clientWidth || engine.canvas.width || 1280);
  const baseH = Math.max(2, engine.canvas.clientHeight || engine.canvas.height || 720);
  const maxRb = engine.getMaxRenderbufferSize();

  let targetW = Math.round(baseW * scale);
  let targetH = Math.round(baseH * scale);

  if (targetW > maxRb || targetH > maxRb) {
    const clampScale = maxRb / Math.max(targetW, targetH);
    targetW = Math.max(2, Math.floor(targetW * clampScale));
    targetH = Math.max(2, Math.floor(targetH * clampScale));
  }

  const renderTime = tSec ?? engine.getRenderState().time;
  const renderedParticleCanvas = engine.renderOffline(renderTime, {
    width: targetW,
    height: targetH,
    fps: 30,
  });

  const composite = document.createElement('canvas');
  composite.width = targetW;
  composite.height = targetH;
  const ctx = composite.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('[Drift Export] Could not obtain 2D context for scaled snapshot.');
  }

  ctx.fillStyle = getBackgroundColor(colorMode);
  ctx.fillRect(0, 0, targetW, targetH);
  ctx.drawImage(renderedParticleCanvas, 0, 0, targetW, targetH);
  if (overlayCanvas && overlayCanvas.width > 0 && overlayCanvas.height > 0) {
    ctx.drawImage(overlayCanvas, 0, 0, targetW, targetH);
  }

  const blob = await canvasToPngBlob(composite);
  const filename = `drift-snapshot-${scale}x-${getExportTimestamp()}.png`;
  triggerBlobDownload(blob, filename);
  return filename;
}

/**
 * Exports the tuned depth map from engine.getTunedDepth() as a grayscale PNG.
 */
export async function exportDepthMapPng(depth: DepthResult | null): Promise<string> {
  if (!depth || depth.width <= 0 || depth.height <= 0) {
    throw new Error('[Drift Export] No depth map is currently available.');
  }

  const { width, height, data } = depth;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('[Drift Export] Could not obtain 2D context for depth map export.');
  }

  const imgData = ctx.createImageData(width, height);
  const pixels = imgData.data;
  const len = width * height;
  for (let i = 0; i < len; i++) {
    const val = Number.isFinite(data[i]) ? Math.max(0, Math.min(1, data[i])) : 0;
    const gray = Math.round(val * 255);
    const o = i * 4;
    pixels[o] = gray;
    pixels[o + 1] = gray;
    pixels[o + 2] = gray;
    pixels[o + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);

  const blob = await canvasToPngBlob(canvas);
  const filename = `drift-depth-${getExportTimestamp()}.png`;
  triggerBlobDownload(blob, filename);
  return filename;
}

/**
 * Estimates binary little-endian PLY file size in megabytes for a given vertex count.
 */
export function estimatePlySizeMB(count: number): number {
  const headerBytes = 190;
  const bytesPerVertex = 15; // 3 * float32 (12B) + 3 * uint8 (3B)
  return (headerBytes + Math.max(0, count) * bytesPerVertex) / (1024 * 1024);
}

/**
 * Exports current base particle positions and colors as a binary little-endian .ply point cloud.
 */
export function exportPointCloudPly(engine: ParticleEngine): { filename: string; count: number; bytes: number } {
  const { positions, colors, count } = engine.exportPointCloudData();
  if (count <= 0) {
    throw new Error('[Drift Export] No point cloud vertices available.');
  }

  const headerStr = [
    'ply',
    'format binary_little_endian 1.0',
    `element vertex ${count}`,
    'property float x',
    'property float y',
    'property float z',
    'property uchar red',
    'property uchar green',
    'property uchar blue',
    'end_header\n',
  ].join('\n');

  const headerBytes = new TextEncoder().encode(headerStr);
  const bodySize = count * 15;
  const buffer = new ArrayBuffer(headerBytes.length + bodySize);
  new Uint8Array(buffer, 0, headerBytes.length).set(headerBytes);

  const view = new DataView(buffer, headerBytes.length);
  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    const offset = i * 15;
    view.setFloat32(offset, positions[i3], true);
    view.setFloat32(offset + 4, positions[i3 + 1], true);
    view.setFloat32(offset + 8, positions[i3 + 2], true);

    const r = Math.max(0, Math.min(255, Math.round(colors[i3] * 255)));
    const g = Math.max(0, Math.min(255, Math.round(colors[i3 + 1] * 255)));
    const b = Math.max(0, Math.min(255, Math.round(colors[i3 + 2] * 255)));
    view.setUint8(offset + 12, r);
    view.setUint8(offset + 13, g);
    view.setUint8(offset + 14, b);
  }

  const blob = new Blob([buffer], { type: 'application/octet-stream' });
  const filename = `drift-pointcloud-${getExportTimestamp()}.ply`;
  triggerBlobDownload(blob, filename);
  return { filename, count, bytes: buffer.byteLength };
}
