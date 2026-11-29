# Camera & Orbit System

## Orbit & Zoom Limits

| Parameter | Limit / Range | Notes |
| --- | --- | --- |
| **Yaw (`yaw`, `yawT`)** | Unbounded (`-∞` to `+∞`) | Continuous 360°+ accumulated angle; supports orbiting behind the artwork. |
| **Pitch (`pitch`, `pitchT`)** | `±85°` (`±1.4835 rad`, `MAX_PITCH = (Math.PI * 85) / 180`) | Clamped so `camera.up` `(0, 1, 0)` never flips at the poles. |
| **Zoom (`zoom`, `zoomT`)** | `0.5` to `12.0` (`MIN_ZOOM` to `MAX_ZOOM`) | Perspective camera zoom factor. |
| **Pan (`panTX`, `panTY`)** | `±limX`, `±limY` | World-space `z = 0` look-at target clamped via `clampPan()`. |
| **Hover / Tilt Parallax** | Yaw offset `±35°`, Pitch offset `±42.5°` (`MAX_PITCH * 0.5`) | Added to `yaw` / `pitch` in `updateCamera()`; `effectivePitch` stays clamped to `±85°`. |

## Controls

- **Orbit**: Left-drag on canvas (`orbitByPixels(dx, dy)` uses `0.006 rad/px` sensitivity).
- **Pan**: Middle-drag, `Space` + left-drag, Hand tool (`H`), two-finger pan, or arrow keys (when `zoom > 1`).
- **Zoom**: Wheel, pinch, `+`/`-` keys, or zoom buttons.
- **Flip View (`B`)**: Pressing `b` or `B` (outside text inputs/selects) calls `flipView()`, adding `π` rad (`180°`) to `yawT`.
- **Reset View (`0` / double-click / double-tap)**: Wraps `yaw` and `yawT` into `(-π, π]` so the reset animation always takes the shortest angular path, then resets `zoomT`, `yawT`, `pitchT`, and `panT` to defaults.

## Behind-the-Image Coordinate Mapping

- **Screen-to-World (`screenToWorld`)**: Uses `THREE.Ray.intersectPlane` against the `z = 0` plane (`normal = (0, 0, 1)`), working identically from front, back, and oblique angles, and returning `null` when the ray is parallel or does not intersect in front of the camera. All callers (`setPointer`, `addDrawImpulse`, `burstAt`, `setDriftFromScreen`, `sampleDepthAtScreen` / click-to-focus) guard for `null`.
- **Camera-Relative Pan & Zoom Anchor**: `panByPixels` and `zoomAt` project the camera's world-space right (`matrixWorld` elements `0..1`) and up (`matrixWorld` elements `4..5`) vectors onto the XY plane so dragging right always moves the artwork right on screen from both front and back views, with `clampPan()` applied in world space afterward.
