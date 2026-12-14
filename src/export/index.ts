/**
 * Drift - Export Module
 * Provides PNG snapshots (1x/2x/4x), Depth PNG, Binary PLY point clouds,
 * deterministic offline video/GIF/PNG-sequence export, and real-time MediaRecorder capture.
 */

export {
  exportSnapshot,
  getBackgroundColor,
  getExportTimestamp,
  type SnapshotOptions,
} from './exportSnapshot';

export {
  buildDepthExportFilename,
  estimatePlySizeMB,
  exportDepthMapPng,
  exportPointCloudPly,
  exportScaledSnapshot,
  normalizeDepthMinMax,
  prepareDepthForExport,
  triggerBlobDownload,
  type DepthBitDepth,
  type DepthExportResolution,
  type DepthMapExportOptions,
  type ScaledSnapshotOptions,
} from './exportStills';

export { encodeGrayscale16Png } from './png16';

export {
  VideoRecorder,
  formatDuration,
  getSupportedVideoMimeType,
  type CodecOption,
  type RecordingStatus,
  type VideoRecorderOptions,
} from './exportVideo';

export {
  GIF_FPS,
  GIF_MAX_DURATION_SEC,
  GIF_MAX_LONG_EDGE,
  RESOLUTION_LONG_EDGE,
  computeExportDimensions,
  isWebCodecsSupported,
  resolveAspectRatio,
  runOfflineExport,
  type ComputedExportDimensions,
  type ExportAspect,
  type ExportFormat,
  type ExportFps,
  type ExportProgressInfo,
  type ExportResolution,
  type OfflineExportOptions,
} from './offlineExporter';
