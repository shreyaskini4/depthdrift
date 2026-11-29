# Drift Export Architecture & Library Evaluation

## 1. Library Evaluation

We evaluated the following client-side video muxing/recording libraries for Drift's WebGL + WebCodecs offline export pipeline:

| Library | Version | License | Unpacked Size | Runtime Dependencies | WebGL / WebCodecs Support | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| **`mp4-muxer`** | `5.2.2` | **MIT** | ~156 kB | 0 | Direct `VideoEncoder` (`VideoFrame` from WebGL/2D canvas) -> MP4 (`ArrayBufferTarget`) | Tiny, zero-dependency, fastStart in-memory MP4. Marked superseded by Mediabunny, but stable and self-contained. |
| **`webm-muxer`** | `5.1.4` | **MIT** | ~148 kB | 0 | Direct `VideoEncoder` (VP9/VP8 `VideoFrame`) -> WebM (`ArrayBufferTarget`) | Companion to `mp4-muxer` with identical ergonomics and zero dependencies. |
| **`mediabunny`** | `1.66.5` | **MPL-2.0** | ~11.9 MB | 0 | Full media framework (mux/demux/transcode/WebCodecs) | Successor to `mp4-muxer`/`webm-muxer`, but much larger package footprint and MPL-2.0 file-level copyleft license. |
| **`canvas-record`** | `6.0.1` | **MIT** | ~217 kB | Multiple encoder wrappers | Wraps `MediaRecorder`, WebCodecs, and WASM encoders | Adds an opinionated recording loop abstraction that duplicates Drift's own `renderOffline` loop, progress/ETA tracking, and `AbortSignal` cancellation. |

### Decision
**Selected:** `mp4-muxer` + `webm-muxer` (both MIT, zero runtime dependencies), paired with:
- A zero-dependency **GIF89a LZW + 256-color quantizer** (`src/export/gifEncoder.ts`) for short clips (`<= 480px` long edge, `15 fps`, `<= 8 s`).
- A zero-dependency **CRC32 + ZIP (Store)** builder (`src/export/zipBuilder.ts`) for **PNG sequence** archives.
- **`MediaRecorder` fallback** (`src/export/exportVideo.ts` & `src/export/offlineExporter.ts`) when WebCodecs `VideoEncoder` is unavailable or an audio-reactive file source requires real-time audio track capture.

This keeps the production bundle lean, avoids MPL-2.0 licensing friction, and gives Drift deterministic frame-by-frame control over `engine.renderOffline(tSec, opts)`.

---

## 2. Offline Deterministic Rendering (`engine.renderOffline`)

`ThreeParticleEngine.renderOffline(tSec, opts)` in `src/engine/engine.ts` renders a single frame at an explicit timestamp `tSec` with `dt = 1 / opts.fps`:
1. Saves all mutable engine state (viewport size, `dpr`, `camera.aspect`, `baseCamZ`, `view` orbit/pan/zoom, `geometry.drawRange`, shader uniforms, and `bloomComposer` size).
2. Configures the renderer to `pixelRatio = 1` at `opts.width × opts.height`, sets `camera.aspect = opts.aspect ?? width / height`, runs `fitCamera()` + `updateCamera()`, and sets `drawRange` to the full `settings.particleCount` (bypassing `FPSRegulator`).
3. Renders the scene (including half-res `EffectComposer` + `UnrealBloomPass` when `settings.bloom.enabled` is true).
4. Copies the WebGL frame into an offscreen 2D canvas and restores all live engine, camera, renderer, and `drawRange` state in a `finally` block.

`ParticleEngine` also exposes:
- `getMaxRenderbufferSize(): number` — queries `gl.getParameter(gl.MAX_RENDERBUFFER_SIZE)` so the Export UI can clamp or disable resolutions exceeding GPU limits.
- `exportPointCloudData(): PointCloudData` — reads base `position` and `sourceColor` buffer attributes up to `settings.particleCount`.

---

## 3. Supported Export Formats

### Video & Sequences (`src/export/offlineExporter.ts`)
- **MP4:** WebCodecs `VideoEncoder` (H.264 `avc1.*`) + `mp4-muxer` (`fastStart: 'in-memory'`). Falls back to `MediaRecorder` WebM if WebCodecs H.264 is unavailable.
- **WebM:** WebCodecs `VideoEncoder` (VP9 `vp09.00.10.08` or VP8 `vp8`) + `webm-muxer`. Falls back to `MediaRecorder` WebM if WebCodecs is unavailable.
- **GIF:** Clamped to `<= 480px` long edge, `15 fps`, `<= 8 s` (`src/export/gifEncoder.ts`).
- **PNG sequence:** Renders each frame to PNG and packages `frame-0001.png`, ... into a `.zip` archive (`src/export/zipBuilder.ts`).
- **Real-time Record (`R`):** Preserved in `src/export/exportVideo.ts` (`VideoRecorder`), including live audio track capture when an audio-reactive file source is active.

### Stills & 3D (`src/export/exportStills.ts`)
- **Scaled Snapshots (`1×`, `2×`, `4×`):** Renders via `engine.renderOffline` (clamped to `MAX_RENDERBUFFER_SIZE`), composites background and HUD overlays, and downloads PNG.
- **Depth Map PNG:** Exports `engine.getTunedDepth()` as an 8-bit grayscale PNG.
- **PLY Point Cloud:** Exports binary little-endian `.ply` (`float x, y, z` + `uchar red, green, blue`) from `engine.exportPointCloudData()`.
