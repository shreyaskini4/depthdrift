# Built-in Look White-Blob Diagnosis (`LOOK-DIAGNOSIS.md`)

## Executive Summary

Built-in looks with `bloom.enabled: true` (**Neon**, **Ember**, and **Ghost**) blow out to a full-frame or near-full-frame white blob (`meanLuma = 1.0000`, `nearWhiteFrac = 1.0000` for **Neon** and **Ember** across all three test images; `meanLuma = 0.9289–1.0000`, `nearWhiteFrac = 0.5585–0.9905` for **Ghost**).

**Primary Root Cause:**
1. **Unclamped `HalfFloatType` HDR accumulation + Additive Blending + `UnrealBloomPass` + `NoToneMapping`:**
   - For `TRUE` and `NEGATIVE` color modes, `ParticleEngine` uses additive blending (`THREE.CustomBlending`, `SrcAlphaFactor`, `OneFactor`, `AddEquation` in `src/engine/engine.ts:380-383`).
   - With `450,000` overlapping particles, pixel sums exceed `1.0` substantially.
   - When `bloom.enabled` is `false`, `this.renderer.render(...)` renders directly to the 8-bit `UnsignedByte` default framebuffer, clamping each pixel to `[0, 1]`.
   - When `bloom.enabled` is `true`, `EffectComposer` (`src/engine/engine.ts:1197-1222`) renders into a `HalfFloatType` (`1016`) offscreen target, which **does not clamp** HDR sums. `UnrealBloomPass` extracts `(HDR_sum - threshold)` across 5 mip levels and adds `strength * bloom` across the entire viewport, flooding even the `0x050506` background above `1.0`.
   - `renderer.toneMapping` is `0` (`THREE.NoToneMapping`), so `OutputPass` performs **no HDR tone-mapping** to compress `> 1.0` values back into `[0, 1]`.
2. **Double sRGB / Gamma Lift in `OutputPass`:**
   - `sourceColor` is uploaded as sRGB `[0, 1]` without sRGB-to-linear decoding, and `PARTICLE_FRAGMENT_SHADER` writes `gl_FragColor = vec4(vColor, alpha)` without `#include <colorspace_fragment>`.
   - When `bloom` is active, `OutputPass` sees `renderer.outputColorSpace === 'srgb'` and defines `SRGB_TRANSFER`, applying `LinearSRGBToSRGB` (`~c^(1/2.2)`) a second time to already-sRGB values.
3. **Compounding Factors:**
   - **Non-energy-conserving DOF (`src/engine/shaders.ts:388-390`):** Point size scales by `m = 1 + 4 * blur` (area grows by `m^2`), while alpha only divides by `1 + 6 * blur^2`, increasing total emitted energy per particle by up to **3.60x** (`3.54x` at Ghost's `dof.amount = 0.45`).
   - **`NEGATIVE` luminance floor (`src/engine/shaders.ts:372`):** Clamps inverted colors to a minimum of `vec3(0.16, 0.16, 0.20) * effectiveIntensity`, ensuring even pure-white input regions emit `>= 0.304` RGB * `0.45` alpha per overlapping particle in `Neon`.

**Bisection Proof:** Restoring `intensity`, `pointSize`, `depthScale`, `dof.amount`, `bloom.strength`, `colorMode`, `view`, or `noise` **individually** leaves **Neon** and **Ember** at `meanLuma = 1.0000`, `nearWhiteFrac = 1.0000`. **Only** restoring `bloom.enabled = false` removes the white blob (dropping Neon to `0.5286–0.5921` mean luma and Ember to `0.4394–0.5080` mean luma).

---

## 1. Built-in Looks (`src/ui/looks.ts`)

All 6 built-in looks use `DEFAULT_VIEW = { zoom: 1.0, panX: 0, panY: 0, yaw: 0, pitch: 0 }`:

### Ink (`id: "ink"`)
```json
{
  "v": 1,
  "mode": "GATHER",
  "colorMode": "ON_WHITE",
  "intensity": 1.55,
  "pointSize": 1.15,
  "depthScale": 0.35,
  "noiseSpeed": 0.45,
  "noiseFrequency": 1.35,
  "noiseStrength": 0.55,
  "splashStrength": 1.2,
  "overlays": { "active": { "LINKS": false, "TRACKERS": false, "SCAN": false, "TRAILS": false, "MARKS": true, "DRAW": false }, "lineWeight": 1.0, "trackerDensity": 0.5, "linkDistanceThreshold": 0.05, "scanSpeed": 1.0, "trailFade": 0.15, "cropMarks": true },
  "drift": { "x": 0.65, "y": 0, "feather": 0.35 },
  "depth": { "gamma": 1.05, "contrast": 1.25, "nearClip": 0, "farClip": 1, "invert": false, "edgeSmooth": 0.35 },
  "dof": { "amount": 0.12, "focus": 0.5, "range": 0.14 },
  "bloom": { "enabled": false, "strength": 0.4, "threshold": 0.7 },
  "view": { "zoom": 1.0, "panX": 0, "panY": 0, "yaw": 0, "pitch": 0 }
}
```

### Dust (`id: "dust"`)
```json
{
  "v": 1,
  "mode": "DRIFT",
  "colorMode": "TRUE",
  "intensity": 1.05,
  "pointSize": 0.9,
  "depthScale": 0.25,
  "noiseSpeed": 0.35,
  "noiseFrequency": 0.95,
  "noiseStrength": 0.65,
  "splashStrength": 1.0,
  "overlays": { "active": { "LINKS": false, "TRACKERS": false, "SCAN": false, "TRAILS": false, "MARKS": false, "DRAW": false }, "lineWeight": 1.0, "trackerDensity": 0.5, "linkDistanceThreshold": 0.05, "scanSpeed": 1.0, "trailFade": 0.15, "cropMarks": true },
  "drift": { "x": 0.58, "y": 0, "feather": 0.65 },
  "depth": { "gamma": 0.95, "contrast": 0.85, "nearClip": 0, "farClip": 1, "invert": false, "edgeSmooth": 0.55 },
  "dof": { "amount": 0.35, "focus": 0.5, "range": 0.16 },
  "bloom": { "enabled": false, "strength": 0.35, "threshold": 0.65 },
  "view": { "zoom": 1.0, "panX": 0, "panY": 0, "yaw": 0, "pitch": 0 }
}
```

### Ember (`id: "ember"`)
```json
{
  "v": 1,
  "mode": "SWARM",
  "colorMode": "TRUE",
  "intensity": 1.8,
  "pointSize": 1.35,
  "depthScale": 0.45,
  "noiseSpeed": 1.1,
  "noiseFrequency": 1.6,
  "noiseStrength": 1.25,
  "splashStrength": 1.85,
  "overlays": { "active": { "LINKS": false, "TRACKERS": true, "SCAN": false, "TRAILS": false, "MARKS": true, "DRAW": false }, "lineWeight": 1.0, "trackerDensity": 0.45, "linkDistanceThreshold": 0.05, "scanSpeed": 1.0, "trailFade": 0.15, "cropMarks": true },
  "drift": { "x": 0.65, "y": 0, "feather": 0.35 },
  "depth": { "gamma": 1.1, "contrast": 1.2, "nearClip": 0, "farClip": 1, "invert": false, "edgeSmooth": 0.3 },
  "dof": { "amount": 0.18, "focus": 0.48, "range": 0.12 },
  "bloom": { "enabled": true, "strength": 0.75, "threshold": 0.55 },
  "view": { "zoom": 1.0, "panX": 0, "panY": 0, "yaw": 0, "pitch": 0 }
}
```

### Ghost (`id: "ghost"`)
```json
{
  "v": 1,
  "mode": "DRIFT",
  "colorMode": "NEGATIVE",
  "intensity": 1.15,
  "pointSize": 1.0,
  "depthScale": 0.4,
  "noiseSpeed": 0.4,
  "noiseFrequency": 1.1,
  "noiseStrength": 0.7,
  "splashStrength": 1.2,
  "overlays": { "active": { "LINKS": false, "TRACKERS": false, "SCAN": false, "TRAILS": true, "MARKS": false, "DRAW": false }, "lineWeight": 1.0, "trackerDensity": 0.5, "linkDistanceThreshold": 0.05, "scanSpeed": 1.0, "trailFade": 0.12, "cropMarks": true },
  "drift": { "x": 0.52, "y": 90, "feather": 0.55 },
  "depth": { "gamma": 1.15, "contrast": 1.05, "nearClip": 0, "farClip": 1, "invert": false, "edgeSmooth": 0.5 },
  "dof": { "amount": 0.45, "focus": 0.48, "range": 0.18 },
  "bloom": { "enabled": true, "strength": 0.45, "threshold": 0.65 },
  "view": { "zoom": 1.0, "panX": 0, "panY": 0, "yaw": 0, "pitch": 0 }
}
```

### Paper (`id: "paper"`)
```json
{
  "v": 1,
  "mode": "DRIFT",
  "colorMode": "ON_WHITE",
  "intensity": 1.25,
  "pointSize": 0.85,
  "depthScale": 0.25,
  "noiseSpeed": 0.5,
  "noiseFrequency": 1.2,
  "noiseStrength": 0.5,
  "splashStrength": 1.3,
  "overlays": { "active": { "LINKS": false, "TRACKERS": false, "SCAN": false, "TRAILS": false, "MARKS": true, "DRAW": false }, "lineWeight": 0.8, "trackerDensity": 0.5, "linkDistanceThreshold": 0.05, "scanSpeed": 1.0, "trailFade": 0.15, "cropMarks": true },
  "drift": { "x": 0.7, "y": 0, "feather": 0.45 },
  "depth": { "gamma": 1.0, "contrast": 1.15, "nearClip": 0, "farClip": 1, "invert": false, "edgeSmooth": 0.4 },
  "dof": { "amount": 0, "focus": 0.5, "range": 0.12 },
  "bloom": { "enabled": false, "strength": 0.4, "threshold": 0.7 },
  "view": { "zoom": 1.0, "panX": 0, "panY": 0, "yaw": 0, "pitch": 0 }
}
```

### Neon (`id: "neon"`)
```json
{
  "v": 1,
  "mode": "SPLASH",
  "colorMode": "NEGATIVE",
  "intensity": 1.9,
  "pointSize": 1.45,
  "depthScale": 0.5,
  "noiseSpeed": 1.25,
  "noiseFrequency": 1.85,
  "noiseStrength": 1.45,
  "splashStrength": 2.1,
  "overlays": { "active": { "LINKS": true, "TRACKERS": true, "SCAN": false, "TRAILS": false, "MARKS": true, "DRAW": false }, "lineWeight": 1.0, "trackerDensity": 0.5, "linkDistanceThreshold": 0.06, "scanSpeed": 1.0, "trailFade": 0.15, "cropMarks": true },
  "drift": { "x": 0.65, "y": 0, "feather": 0.3 },
  "depth": { "gamma": 0.95, "contrast": 1.35, "nearClip": 0, "farClip": 1, "invert": false, "edgeSmooth": 0.3 },
  "dof": { "amount": 0.15, "focus": 0.5, "range": 0.12 },
  "bloom": { "enabled": true, "strength": 0.85, "threshold": 0.45 },
  "view": { "zoom": 1.0, "panX": 0, "panY": 0, "yaw": 0, "pitch": 0 }
}
```

---

## 2. 480x480 Framebuffer Measurements Across 3 Test Images

Measured in headless Chrome (`--enable-webgl --ignore-gpu-blocklist`) against `vite preview` (`dist/index.html`) using `renderOffline(1.0, { width: 480, height: 480, fps: 30, aspect: 1.0 })` at `particleCount = 450,000` on three synthetic `480x480` images (`bright`, `dark`, `high_contrast`) with a radial depth map `0..1`.
- **Mean Luma**: Rec.709 `0.2126*R + 0.7152*G + 0.0722*B` normalized to `[0, 1]`.
- **Near-White Fraction**: fraction of pixels where `R >= 0.97 && G >= 0.97 && B >= 0.97`.

| Look | Bloom | ColorMode | Bright: Mean Luma | Bright: Near-White | Dark: Mean Luma | Dark: Near-White | High-Contrast: Mean Luma | High-Contrast: Near-White |
| :--- | :--- | :--- | ---: | ---: | ---: | ---: | ---: | ---: |
| **Default** | `false` | `TRUE` | `0.5754` | `0.4714` | `0.3023` | `0.0115` | `0.4339` | `0.4042` |
| **Ink** | `false` | `ON_WHITE` | `0.5721` | `0.3705` | `0.4432` | `0.3704` | `0.5795` | `0.3834` |
| **Dust** | `false` | `TRUE` | `0.3771` | `0.3246` | `0.1782` | `0.0211` | `0.3537` | `0.3043` |
| **Ember** | `true` | `TRUE` | **`1.0000`** | **`1.0000`** | **`1.0000`** | **`1.0000`** | **`1.0000`** | **`1.0000`** |
| **Ghost** | `true` | `NEGATIVE` | `0.9289` | `0.5585` | **`1.0000`** | **`0.9905`** | `0.9394` | `0.6625` |
| **Paper** | `false` | `ON_WHITE` | `0.7008` | `0.5024` | `0.5896` | `0.5138` | `0.7022` | `0.5114` |
| **Neon** | `true` | `NEGATIVE` | **`1.0000`** | **`1.0000`** | **`1.0000`** | **`1.0000`** | **`1.0000`** | **`1.0000`** |

> Note: `Ink` and `Paper` use `ON_WHITE` (`#fcfcfd` background, `NormalBlending`), so ~37–51% near-white is the intentional white paper background around/between dark ink particles. Every look with `bloom.enabled: true` (**Ember**, **Neon**, **Ghost**) blows out.

---

## 3. Single-Field Bisection Results (Neon, Ember, Ghost)

Each field was restored **one at a time** to its default (`intensity: 1.35`, `pointSize: 1.0`, `depthScale: 0.3`, `dof.amount: 0`, `bloom.enabled: false`, `bloom.strength: 0.6`, `colorMode: "TRUE"`, `view: DEFAULT_VIEW`, `noise: { speed: 0.6, freq: 1.2, strength: 0.8 }`).

### Neon
| Restored Field | Bright Luma / White | Dark Luma / White | High-Contrast Luma / White | Removes Blob? |
| :--- | :---: | :---: | :---: | :---: |
| `NONE (baseline)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `intensity (1.35)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `pointSize (1.0)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `depthScale (0.3)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `dof.amount (0)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| **`bloom.enabled (false)`** | **`0.5921` / `0.4384`** | **`0.5874` / `0.5257`** | **`0.5286` / `0.4274`** | **YES** |
| `bloom.strength (0.6)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `colorMode (TRUE)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `view (default)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `noise (default)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |

### Ember
| Restored Field | Bright Luma / White | Dark Luma / White | High-Contrast Luma / White | Removes Blob? |
| :--- | :---: | :---: | :---: | :---: |
| `NONE (baseline)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `intensity (1.35)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `pointSize (1.0)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `depthScale (0.3)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `dof.amount (0)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| **`bloom.enabled (false)`** | **`0.5080` / `0.4939`** | **`0.4698` / `0.2796`** | **`0.4394` / `0.4098`** | **YES** |
| `bloom.strength (0.6)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `colorMode (TRUE)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `view (default)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `noise (default)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |

### Ghost
| Restored Field | Bright Luma / White | Dark Luma / White | High-Contrast Luma / White | Removes Blob? |
| :--- | :---: | :---: | :---: | :---: |
| `NONE (baseline)` | `0.9289` / `0.5586` | `0.9999` / `0.9902` | `0.9392` / `0.6610` | No |
| `intensity (1.35)` | `0.9514` / `0.6062` | `1.0000` / `1.0000` | `0.9596` / `0.7354` | No |
| `pointSize (1.0)` | `0.9319` / `0.5646` | `1.0000` / `0.9940` | `0.9416` / `0.6666` | No |
| `depthScale (0.3)` | `0.9385` / `0.5947` | `1.0000` / `0.9979` | `0.9489` / `0.6945` | No |
| `dof.amount (0)` | `0.8723` / `0.5025` | `0.9908` / `0.8574` | `0.8840` / `0.5491` | Partial |
| **`bloom.enabled (false)`** | **`0.3080` / `0.0323`** | **`0.4705` / `0.3538`** | **`0.3146` / `0.1097`** | **YES** |
| `bloom.strength (0.6)` | `0.9908` / `0.8013` | `1.0000` / `1.0000` | `0.9933` / `0.9201` | No |
| `colorMode (TRUE)` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | `1.0000` / `1.0000` | No |
| `view (default)` | `0.9427` / `0.5981` | `1.0000` / `0.9964` | `0.9502` / `0.6962` | No |
| `noise (default)` | `0.9460` / `0.6084` | `1.0000` / `0.9969` | `0.9525` / `0.7039` | No |

---

## 4. `applyLook()` Audit (`src/engine/engine.ts:783-824`)

- **Uniforms & settings consistency:** `applyLook()` delegates to `this.setSettings(...)` (`engine.ts:559-729`), which updates `this.settings` and all corresponding `this.material.uniforms` (`uPointSize`, `uDepthScale`, `uIntensity`, `uNoiseSpeed`, `uNoiseFrequency`, `uNoiseStrength`, `uSplashStrength`, `uMode`/`uPrevMode`/`uModeTransition`, `uColorMode`, `uDepthGamma`, `uDepthContrast`, `uDepthClip`, `uDepthInvert`, `uFocus`, `uFocusRange`, `uDofAmount`), and calls `updateClearColor()` to switch blending between `NormalBlending` (`ON_WHITE`) and `CustomBlending` additive (`TRUE`/`NEGATIVE`).
- **View (`zoom`/`pan`/`yaw`/`pitch`):** `applyLook()` clamps `zoom` to `[MIN_ZOOM, MAX_ZOOM]`, `yaw`/`pitch`, sets `panTX`/`panTY`, and calls `this.clampPan()`. When `!options?.animate`, it snaps `view` immediately. All 6 built-in looks specify `DEFAULT_VIEW` (`zoom: 1, panX: 0, panY: 0, yaw: 0, pitch: 0`). Camera framing is **not** the cause of the white blob.
- **Fields not reset by `applyLook()`:** `tiltToLook`, `centerOnContent`, `particleCount`, `quality`, `adaptiveFPS`, and `debug` are intentionally preserved as user/device preferences. If a partial/unvalidated `Look` omitted `drift` or `view`, `applyLook()` would leave previous values, though `validateAndClampLook()` always populates them.

---

## 5. Bloom & `EffectComposer` Chain Audit (`src/engine/engine.ts:1197-1222`)

Inspected live via `inspectRenderer()` and `node_modules/three/examples/jsm/postprocessing/`:
- **Composer pass chain:** `EffectComposer(this.renderer)` -> `RenderPass` -> `UnrealBloomPass` -> `OutputPass` (`passes: ["RenderPass", "UnrealBloomPass", "OutputPass"]`).
- **`renderer.toneMapping`:** `0` (`THREE.NoToneMapping`). `toneMappingExposure` is `1`.
- **Render target type:** `1016` (`THREE.HalfFloatType`, `EffectComposer.js:27`).
- **`renderer.outputColorSpace`:** `"srgb"` (`THREE.SRGBColorSpace`).
- **Double color-space conversion:** `OutputPass.js:58` enables `#define SRGB_TRANSFER` whenever `renderer.outputColorSpace` is `'srgb'`, applying `LinearSRGBToSRGB` (`~c^(1/2.2)`). Because `PARTICLE_VERTEX_SHADER` reads sRGB `sourceColor` directly (no sRGB->linear decode) and `PARTICLE_FRAGMENT_SHADER` writes raw sRGB without `#include <colorspace_fragment>`, `OutputPass` **double-encodes sRGB**, severely lifting darks/midtones.

---

## 6. DOF Energy Conservation Analysis (`src/engine/shaders.ts:388-390`)

```glsl
float blur = uDofAmount * smoothstep(uFocusRange, uFocusRange + 0.35, abs(dep - uFocus));
gl_PointSize *= 1.0 + blur * 4.0;
vAlpha *= 1.0 / (1.0 + blur * blur * 6.0);
```

- Point diameter scales by `m = 1 + 4 * blur`, so rendered disc **area** scales by `m^2 = (1 + 4 * blur)^2 = 1 + 8 * blur + 16 * blur^2`.
- Energy conservation requires `vAlpha` to scale by `1 / m^2`, i.e. `1 / (1 + 8 * blur + 16 * blur^2)`.
- Dividing by `1 + 6 * blur^2` fails to conserve energy, multiplying total emitted light per particle by `E(blur) = (1 + 4 * blur)^2 / (1 + 6 * blur^2)`:
  - `blur = 0.00` -> `1.00x`
  - `blur = 0.25` -> `2.91x`
  - `blur = 0.45` (Ghost max `dof.amount`) -> `3.54x`
  - `blur = 0.50` -> `3.60x`
  - `blur = 1.00` -> `3.57x`

This 3.5x energy amplification in out-of-focus regions directly explains why **Ghost** (`dof.amount: 0.45`) drops from `0.9902` to `0.8574` near-white on `dark` when `dof.amount` is restored to `0`, and why it compounds the additive + bloom blowout.
