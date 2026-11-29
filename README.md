# Drift — Generative Particle Depth Canvas

> Browser-only generative particle art tool driven by client-side depth estimation.

Drift transforms still imagery into interactive, 3D point cloud particle sculptures with client-side monocular depth estimation, dynamic motion vector fields, colour grading, audio reactivity, and technical HUD overlays.

---

## Architecture Overview

```
src/
├── types.ts          # Central TypeScript interfaces and type contracts
├── main.ts           # Application entry point & bootstrap lifecycle
├── style.css         # Dark theme (#050506), safe-area insets, reset & typography
├── audio/            # Web Audio API analyser (mic & file) with band & beat detection
├── depth/            # ONNX Runtime Web depth estimation worker (V2 Small & V3 Small)
├── engine/           # Three.js WebGL particle engine (up to 600k points, DOF, bloom, auto-exposure)
├── modes/            # Motion behavior implementations (DRIFT, SPLASH, GATHER, DEPTH, etc.)
├── overlays/         # 2D HUD overlays (trackers, links, scanlines, trails, markings, crop marks)
├── ui/               # Floating controls, looks/sharing, settings drawer, gestures, and tilt-to-look
└── export/           # Offline & real-time export (MP4, WebM, GIF, PNG ZIP, snapshots, PLY, depth PNG)
```

### Core Technologies
- **Vite 5 + TypeScript 5**: ES module development and production bundling.
- **Three.js**: GPU particle rendering, custom GLSL shaders, HalfFloatType EffectComposer bloom, energy-conserving DOF, and automatic exposure (`uAlphaNorm`).
- **onnxruntime-web**: Client-side depth estimation in dedicated Web Workers with WebGPU and WASM fallback.
- **mp4-muxer & webm-muxer**: Deterministic offline WebCodecs H.264/VP9 video muxing.
- **Manrope & Noto Serif TC**: Typography for technical HUD clarity.

---

## Features

- **Client-Side Neural Depth Estimation**: Depth Anything V2 Small (fp16/q4f16/q8) and experimental Depth Anything V3 Small (8-bit ONNX) running in a Web Worker with edge-aware guided filtering (`refineDepth`) and model cache management.
- **High-Capacity Particle Engine**: Up to 600,000 particles with bilinear color sampling, tone-weighted importance CDF distribution, automatic exposure normalization (`uAlphaNorm`), and adaptive framerate regulation.
- **Depth Tuning, DOF & Bloom**: Live depth gamma, contrast, near/far clip, invert, and edge smoothing; click-to-focus depth of field with energy-conserving blur; and half-resolution `UnrealBloomPass` with `NoToneMapping` so blacks stay `#050506`.
- **Looks, Colour Grading & Sharing**: 6 built-in looks (`Ink`, `Dust`, `Ember`, `Neon`, `Ghost`, `Paper`), 3-stop shadow/mid/highlight colour grading, `Surprise me` generator, JSON import/export, and compressed `#look=` URL share links.
- **7 Motion Modes**: `DRIFT`, `SPLASH`, `GATHER`, `DEPTH`, `TRAVEL`, `SWARM`, and `MELT` with smooth transition blending, directional drift bar, and freehand attractors.
- **Full 360° Orbit & Behind-the-Image Navigation**: Unbounded 360° yaw orbit with inertia, ±85° pitch clamp, `B` key front/back flip, shortest-path reset (`0` / double-click), camera-relative panning, cursor-anchored zooming (0.5x to 12x), two-finger pinch, and optional tilt-to-look gyroscope control.
- **Audio-Reactive Mode**: Microphone or audio file input with bass/mid/treble band analysis and beat detection driving particle uniforms.
- **Export Pipeline**: Deterministic offline rendering for MP4, WebM, GIF, and PNG sequence ZIP, plus 1x/2x/4x snapshots, depth PNG, and binary PLY point clouds.
- **PWA & Input**: Installable offline-capable service worker, clipboard paste, cross-origin drag-and-drop, and pre-depth crop/reframe modal.

---

## Getting Started

### Prerequisites
- Node.js 18+ (tested on Node 20+)
- Modern browser with WebGL2 support (Chrome, Edge, Firefox, Safari)

### Installation
```bash
npm install
```

### Development Server
```bash
npm run dev
```
Starts the Vite local dev server with COOP/COEP isolation headers configured for WebAssembly and Web Workers.

### Production Build
```bash
npm run build
```
Executes TypeScript type checking (`tsc`) followed by the Vite production bundle output in `dist/`.

### Preview Production Build
```bash
npm run preview
```

### Code Quality & Tests
```bash
npm run lint       # ESLint TypeScript source inspection
npm run format     # Prettier code formatting
npm test           # Unit & verification test suite
npm run test:looks # Headless 960x460 renderOffline look verification (docs/LOOK-TEST.md)
```
