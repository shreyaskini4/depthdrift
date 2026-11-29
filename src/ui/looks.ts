/**
 * Looks & Sharing for Drift
 * Built-in look presets, validation/clamping, Surprise generator,
 * URL hash compression (#look=...), and localStorage persistence.
 */

import type {
  BloomSettings,
  ColorMode,
  DepthTuningSettings,
  DofSettings,
  GradeSettings,
  Look,
  ModeName,
  OverlayName,
  OverlaySettings,
} from '@/types';

const VALID_MODES: readonly ModeName[] = [
  'DRIFT',
  'SPLASH',
  'GATHER',
  'DEPTH',
  'TRAVEL',
  'SWARM',
  'MELT',
];

const VALID_COLOR_MODES: readonly ColorMode[] = ['TRUE', 'NEGATIVE', 'ON_WHITE'];

const VALID_OVERLAYS: readonly OverlayName[] = [
  'LINKS',
  'TRACKERS',
  'SCAN',
  'TRAILS',
  'MARKS',
  'DRAW',
];

const MAX_PITCH = (Math.PI * 85) / 180;

export const SAVED_LOOKS_STORAGE_KEY = 'drift:saved-looks:v1';
export const CURRENT_SETTINGS_STORAGE_KEY = 'drift:current-settings:v1';

export interface BuiltinLook {
  id: string;
  name: string;
  subtitle: string;
  look: Look;
}

export interface SavedLook {
  id: string;
  name: string;
  createdAt: number;
  look: Look;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function finiteOr(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function boolOr(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const DEFAULT_GRADE: GradeSettings = {
  mix: 0,
  a: '#050506',
  b: '#808080',
  c: '#ffffff',
};

function normalizeHex(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const trimmed = value.trim();
  return /^#[0-9a-fA-F]{6}$/.test(trimmed) ? trimmed.toLowerCase() : fallback;
}

function createBaseOverlays(
  overrides?: Omit<Partial<OverlaySettings>, 'active'> & {
    active?: Partial<Record<OverlayName, boolean>>;
  }
): OverlaySettings {
  return {
    active: {
      LINKS: false,
      TRACKERS: false,
      SCAN: false,
      TRAILS: false,
      MARKS: true,
      DRAW: false,
      ...(overrides?.active ?? {}),
    },
    lineWeight: overrides?.lineWeight ?? 1.0,
    trackerDensity: overrides?.trackerDensity ?? 0.5,
    linkDistanceThreshold: overrides?.linkDistanceThreshold ?? 0.05,
    scanSpeed: overrides?.scanSpeed ?? 1.0,
    trailFade: overrides?.trailFade ?? 0.15,
    cropMarks: overrides?.cropMarks ?? true,
  };
}

const DEFAULT_VIEW = {
  zoom: 1.0,
  panX: 0,
  panY: 0,
  yaw: 0,
  pitch: 0,
};

export const BUILTIN_LOOKS: BuiltinLook[] = [
  {
    id: 'ink',
    name: 'Ink',
    subtitle: 'Crisp stipple monochrome',
    look: {
      v: 1,
      mode: 'DRIFT',
      colorMode: 'TRUE',
      intensity: 1.25,
      pointSize: 1.2,
      depthScale: 0.35,
      noiseSpeed: 0.45,
      noiseFrequency: 1.35,
      noiseStrength: 0.55,
      splashStrength: 1.2,
      overlays: createBaseOverlays({ active: { MARKS: true, TRACKERS: false }, lineWeight: 1.0 }),
      drift: { x: 0.65, y: 0, feather: 0.35 },
      depth: { gamma: 1.05, contrast: 1.25, nearClip: 0, farClip: 1, invert: false, edgeSmooth: 0.35 },
      dof: { amount: 0.12, focus: 0.5, range: 0.14 },
      bloom: { enabled: false, strength: 0.4, threshold: 0.7 },
      grade: { ...DEFAULT_GRADE, mix: 0 },
      view: { ...DEFAULT_VIEW },
    },
  },
  {
    id: 'dust',
    name: 'Dust',
    subtitle: 'Warm archival drift',
    look: {
      v: 1,
      mode: 'DRIFT',
      colorMode: 'TRUE',
      intensity: 1.2,
      pointSize: 1.1,
      depthScale: 0.3,
      noiseSpeed: 0.35,
      noiseFrequency: 0.95,
      noiseStrength: 0.65,
      splashStrength: 1.0,
      overlays: createBaseOverlays({ active: { MARKS: false, TRACKERS: false } }),
      drift: { x: 0.58, y: 0, feather: 0.65 },
      depth: { gamma: 0.95, contrast: 0.95, nearClip: 0, farClip: 1, invert: false, edgeSmooth: 0.5 },
      dof: { amount: 0.25, focus: 0.5, range: 0.16 },
      bloom: { enabled: false, strength: 0.35, threshold: 0.7 },
      grade: { mix: 0.85, a: '#0a0806', b: '#8a7a66', c: '#f2e6d0' },
      view: { ...DEFAULT_VIEW },
    },
  },
  {
    id: 'ember',
    name: 'Ember',
    subtitle: 'Glowing ember drift',
    look: {
      v: 1,
      mode: 'DRIFT',
      colorMode: 'TRUE',
      intensity: 1.3,
      pointSize: 1.35,
      depthScale: 0.4,
      noiseSpeed: 0.85,
      noiseFrequency: 1.4,
      noiseStrength: 0.9,
      splashStrength: 1.6,
      overlays: createBaseOverlays({ active: { TRACKERS: true, MARKS: true }, trackerDensity: 0.45 }),
      drift: { x: 0.65, y: 0, feather: 0.35 },
      depth: { gamma: 1.05, contrast: 1.15, nearClip: 0, farClip: 1, invert: false, edgeSmooth: 0.3 },
      dof: { amount: 0.15, focus: 0.5, range: 0.14 },
      bloom: { enabled: false, strength: 0.3, threshold: 0.8 },
      grade: { mix: 0.9, a: '#0d0200', b: '#d0400a', c: '#ffd27a' },
      view: { ...DEFAULT_VIEW },
    },
  },
  {
    id: 'neon',
    name: 'Neon',
    subtitle: 'Electric cyan-violet grade',
    look: {
      v: 1,
      mode: 'DRIFT',
      colorMode: 'TRUE',
      intensity: 0.55,
      pointSize: 0.7,
      depthScale: 0.45,
      noiseSpeed: 1.0,
      noiseFrequency: 1.6,
      noiseStrength: 1.0,
      splashStrength: 1.9,
      overlays: createBaseOverlays({ active: { LINKS: true, TRACKERS: true, MARKS: true }, linkDistanceThreshold: 0.06 }),
      drift: { x: 0.65, y: 0, feather: 0.3 },
      depth: { gamma: 1.0, contrast: 1.2, nearClip: 0, farClip: 1, invert: false, edgeSmooth: 0.3 },
      dof: { amount: 0.2, focus: 0.5, range: 0.15 },
      bloom: { enabled: true, strength: 0.04, threshold: 0.92 },
      grade: { mix: 0.9, a: '#05010f', b: '#c01ff0', c: '#3ff2ff' },
      view: { ...DEFAULT_VIEW },
    },
  },
  {
    id: 'ghost',
    name: 'Ghost',
    subtitle: 'Cool mist silhouette',
    look: {
      v: 1,
      mode: 'DRIFT',
      colorMode: 'TRUE',
      intensity: 1.1,
      pointSize: 1.0,
      depthScale: 0.35,
      noiseSpeed: 0.4,
      noiseFrequency: 1.1,
      noiseStrength: 0.7,
      splashStrength: 1.2,
      overlays: createBaseOverlays({ active: { TRAILS: true, MARKS: false }, trailFade: 0.12 }),
      drift: { x: 0.52, y: 90, feather: 0.55 },
      depth: { gamma: 1.1, contrast: 1.05, nearClip: 0, farClip: 1, invert: false, edgeSmooth: 0.45 },
      dof: { amount: 0.3, focus: 0.5, range: 0.15 },
      bloom: { enabled: false, strength: 0.35, threshold: 0.75 },
      grade: { mix: 0.8, a: '#05070a', b: '#4a5b73', c: '#dfe9ff' },
      view: { ...DEFAULT_VIEW },
    },
  },
  {
    id: 'paper',
    name: 'Paper',
    subtitle: 'Fine archival print stipple',
    look: {
      v: 1,
      mode: 'DRIFT',
      colorMode: 'ON_WHITE',
      intensity: 1.0,
      pointSize: 0.9,
      depthScale: 0.25,
      noiseSpeed: 0.5,
      noiseFrequency: 1.2,
      noiseStrength: 0.5,
      splashStrength: 1.3,
      overlays: createBaseOverlays({ active: { MARKS: true, TRACKERS: false }, lineWeight: 0.8, cropMarks: true }),
      drift: { x: 0.7, y: 0, feather: 0.45 },
      depth: { gamma: 1.0, contrast: 1.15, nearClip: 0, farClip: 1, invert: false, edgeSmooth: 0.4 },
      dof: { amount: 0, focus: 0.5, range: 0.12 },
      bloom: { enabled: false, strength: 0.4, threshold: 0.7 },
      grade: { ...DEFAULT_GRADE, mix: 0 },
      view: { ...DEFAULT_VIEW },
    },
  },
];

/**
 * Validates and clamps an unknown value into a safe Look v1 object.
 * Returns null if raw is not an object or has an unknown version.
 */
export function validateAndClampLook(raw: unknown): Look | null {
  if (!isRecord(raw) || raw.v !== 1) {
    return null;
  }

  const mode: ModeName = VALID_MODES.includes(raw.mode as ModeName)
    ? (raw.mode as ModeName)
    : 'DRIFT';

  const colorMode: ColorMode = VALID_COLOR_MODES.includes(raw.colorMode as ColorMode)
    ? (raw.colorMode as ColorMode)
    : 'TRUE';

  const rawOverlays = isRecord(raw.overlays) ? raw.overlays : {};
  const rawActive = isRecord(rawOverlays.active) ? rawOverlays.active : {};
  const active = {
    LINKS: false,
    TRACKERS: false,
    SCAN: false,
    TRAILS: false,
    MARKS: false,
    DRAW: false,
  } as Record<OverlayName, boolean>;

  for (const name of VALID_OVERLAYS) {
    active[name] = boolOr(rawActive[name], name === 'TRACKERS' || name === 'MARKS');
  }

  const overlays: OverlaySettings = {
    active,
    lineWeight: clamp(finiteOr(rawOverlays.lineWeight, 1.0), 0.5, 4.0),
    trackerDensity: clamp(finiteOr(rawOverlays.trackerDensity, 0.5), 0.1, 1.0),
    linkDistanceThreshold: clamp(finiteOr(rawOverlays.linkDistanceThreshold, 0.05), 0.01, 0.15),
    scanSpeed: clamp(finiteOr(rawOverlays.scanSpeed, 1.0), 0.2, 3.0),
    trailFade: clamp(finiteOr(rawOverlays.trailFade, 0.15), 0.05, 0.5),
    cropMarks: boolOr(rawOverlays.cropMarks, true),
  };

  const rawDrift = isRecord(raw.drift) ? raw.drift : {};
  const drift = {
    x: clamp(finiteOr(rawDrift.x, 0.65), 0.0, 1.0),
    y: clamp(finiteOr(rawDrift.y, 0), -360, 360),
    feather: clamp(finiteOr(rawDrift.feather, 0.35), 0.01, 2.0),
  };

  const rawDepth = isRecord(raw.depth) ? raw.depth : {};
  const nearClip = clamp(finiteOr(rawDepth.nearClip, 0), 0.0, 0.95);
  const farClip = clamp(finiteOr(rawDepth.farClip, 1), Math.min(1.0, nearClip + 0.05), 1.0);
  const depth: DepthTuningSettings = {
    gamma: clamp(finiteOr(rawDepth.gamma, 1), 0.2, 3.0),
    contrast: clamp(finiteOr(rawDepth.contrast, 1), 0.2, 3.0),
    nearClip,
    farClip,
    invert: boolOr(rawDepth.invert, false),
    edgeSmooth: clamp(finiteOr(rawDepth.edgeSmooth, 0.4), 0.0, 1.0),
  };

  const rawDof = isRecord(raw.dof) ? raw.dof : {};
  const dof: DofSettings = {
    amount: clamp(finiteOr(rawDof.amount, 0), 0.0, 0.7),
    focus: clamp(finiteOr(rawDof.focus, 0.5), 0.0, 1.0),
    range: clamp(finiteOr(rawDof.range, 0.12), 0.02, 0.5),
  };

  const rawBloom = isRecord(raw.bloom) ? raw.bloom : {};
  const bloom: BloomSettings = {
    enabled: boolOr(rawBloom.enabled, false),
    strength: clamp(finiteOr(rawBloom.strength, 0.6), 0.0, 0.9),
    threshold: clamp(finiteOr(rawBloom.threshold, 0.6), 0.4, 0.95),
  };

  const rawGrade = isRecord(raw.grade) ? raw.grade : {};
  const grade: GradeSettings = {
    mix: clamp(finiteOr(rawGrade.mix, DEFAULT_GRADE.mix), 0.0, 1.0),
    a: normalizeHex(rawGrade.a, DEFAULT_GRADE.a),
    b: normalizeHex(rawGrade.b, DEFAULT_GRADE.b),
    c: normalizeHex(rawGrade.c, DEFAULT_GRADE.c),
  };

  const rawView = isRecord(raw.view) ? raw.view : {};
  const view = {
    zoom: clamp(finiteOr(rawView.zoom, 1.0), 0.5, 12.0),
    panX: clamp(finiteOr(rawView.panX, 0), -4000, 4000),
    panY: clamp(finiteOr(rawView.panY, 0), -4000, 4000),
    yaw: finiteOr(rawView.yaw, 0),
    pitch: clamp(finiteOr(rawView.pitch, 0), -MAX_PITCH, MAX_PITCH),
  };

  return {
    v: 1,
    mode,
    colorMode,
    intensity: clamp(finiteOr(raw.intensity, 1.35), 0.5, 1.8),
    pointSize: clamp(finiteOr(raw.pointSize, 1.0), 0.6, 2.4),
    depthScale: clamp(finiteOr(raw.depthScale, 0.3), 0.0, 1.0),
    noiseSpeed: clamp(finiteOr(raw.noiseSpeed, 0.6), 0.0, 2.5),
    noiseFrequency: clamp(finiteOr(raw.noiseFrequency, 1.2), 0.1, 5.0),
    noiseStrength: clamp(finiteOr(raw.noiseStrength, 0.8), 0.0, 3.0),
    splashStrength: clamp(finiteOr(raw.splashStrength, 1.5), 0.2, 4.0),
    overlays,
    drift,
    depth,
    dof,
    bloom,
    grade,
    view,
  };
}

function randRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function pickRandom<T>(items: readonly T[]): T {
  return items[Math.floor(Math.random() * items.length)];
}

/**
 * Generates a randomized Look within safe aesthetic ranges while preserving
 * the current image and camera framing.
 */
export function createSurpriseLook(current: Look): Look {
  const mode = pickRandom(VALID_MODES);
  const colorMode = pickRandom(VALID_COLOR_MODES);
  const driftAngles = [0, 90, 180, 270] as const;

  const enableBloom = colorMode !== 'ON_WHITE' && Math.random() > 0.45;
  const enableDof = Math.random() > 0.5;

  const candidate: Look = {
    v: 1,
    mode,
    colorMode,
    intensity: Number(randRange(0.95, 1.8).toFixed(2)),
    pointSize: Number(randRange(0.8, 1.75).toFixed(2)),
    depthScale: Number(randRange(0.2, 0.65).toFixed(2)),
    noiseSpeed: Number(randRange(0.35, 1.35).toFixed(2)),
    noiseFrequency: Number(randRange(0.8, 2.1).toFixed(2)),
    noiseStrength: Number(randRange(0.45, 1.6).toFixed(2)),
    splashStrength: Number(randRange(0.9, 2.2).toFixed(2)),
    overlays: {
      active: {
        LINKS: Math.random() > 0.72,
        TRACKERS: Math.random() > 0.45,
        SCAN: Math.random() > 0.78,
        TRAILS: Math.random() > 0.78,
        MARKS: Math.random() > 0.35,
        DRAW: false,
      },
      lineWeight: Number(randRange(0.7, 1.6).toFixed(1)),
      trackerDensity: Number(randRange(0.25, 0.75).toFixed(2)),
      linkDistanceThreshold: Number(randRange(0.03, 0.08).toFixed(3)),
      scanSpeed: Number(randRange(0.6, 1.6).toFixed(2)),
      trailFade: Number(randRange(0.08, 0.25).toFixed(2)),
      cropMarks: Math.random() > 0.25,
    },
    drift: {
      x: Number(randRange(0.45, 0.8).toFixed(2)),
      y: pickRandom(driftAngles),
      feather: Number(randRange(0.2, 0.65).toFixed(2)),
    },
    depth: {
      gamma: Number(randRange(0.85, 1.25).toFixed(2)),
      contrast: Number(randRange(0.85, 1.35).toFixed(2)),
      nearClip: 0,
      farClip: 1,
      invert: Math.random() > 0.88,
      edgeSmooth: Number(randRange(0.25, 0.6).toFixed(2)),
    },
    dof: {
      amount: enableDof ? Number(randRange(0.12, 0.45).toFixed(2)) : 0,
      focus: Number(randRange(0.35, 0.65).toFixed(2)),
      range: Number(randRange(0.08, 0.22).toFixed(2)),
    },
    bloom: {
      enabled: enableBloom,
      strength: enableBloom ? Number(randRange(0.35, 0.85).toFixed(2)) : 0.6,
      threshold: Number(randRange(0.45, 0.7).toFixed(2)),
    },
    view: { ...current.view },
  };

  return validateAndClampLook(candidate) ?? candidate;
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(b64url: string): Uint8Array {
  const padded = b64url.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((b64url.length + 3) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function runStreamTransform(
  bytes: Uint8Array,
  stream: TransformStream<Uint8Array, Uint8Array>
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const writePromise = writer.write(bytes).then(() => writer.close());
  const chunks: Uint8Array[] = [];
  const reader = stream.readable.getReader();
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      total += value.byteLength;
    }
  }
  await writePromise;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

/**
 * Encodes a Look (never images) into a `#look=...` URL hash.
 * Uses CompressionStream('deflate-raw') when available, falling back to plain base64url.
 */
export async function encodeLookToHash(look: Look): Promise<string> {
  const safeLook = validateAndClampLook(look) ?? look;
  const json = JSON.stringify(safeLook);
  const rawBytes = new TextEncoder().encode(json);

  if (typeof CompressionStream !== 'undefined') {
    for (const format of ['deflate-raw', 'deflate'] as const) {
      try {
        const compressed = await runStreamTransform(
          rawBytes,
          new CompressionStream(format) as unknown as TransformStream<Uint8Array, Uint8Array>
        );
        const prefix = format === 'deflate-raw' ? 'z:' : 'd:';
        return `#look=${prefix}${bytesToBase64Url(compressed)}`;
      } catch {
        // Try next compression format or fallback to plain JSON
      }
    }
  }

  return `#look=j:${bytesToBase64Url(rawBytes)}`;
}

/**
 * Decodes and validates a `#look=...` hash string. Returns null if invalid or unknown version.
 */
export async function decodeLookFromHash(hash: string): Promise<Look | null> {
  if (!hash) return null;
  const trimmed = hash.startsWith('#') ? hash.slice(1) : hash;
  const match = trimmed.match(/(?:^|&)look=([^&]+)/);
  const token = match ? match[1] : trimmed.startsWith('look=') ? trimmed.slice(5) : null;
  if (!token) return null;

  try {
    const decodedToken = decodeURIComponent(token);

    if (decodedToken.startsWith('j:')) {
      const bytes = base64UrlToBytes(decodedToken.slice(2));
      const parsed = JSON.parse(new TextDecoder().decode(bytes));
      return validateAndClampLook(parsed);
    }

    if (decodedToken.startsWith('z:') || decodedToken.startsWith('d:')) {
      if (typeof DecompressionStream === 'undefined') return null;
      const format = decodedToken.startsWith('z:') ? 'deflate-raw' : 'deflate';
      const bytes = base64UrlToBytes(decodedToken.slice(2));
      const inflated = await runStreamTransform(
        bytes,
        new DecompressionStream(format) as unknown as TransformStream<Uint8Array, Uint8Array>
      );
      const parsed = JSON.parse(new TextDecoder().decode(inflated));
      return validateAndClampLook(parsed);
    }

    // Unprefixed fallback: try deflate-raw, then deflate, then plain JSON
    const bytes = base64UrlToBytes(decodedToken);
    if (typeof DecompressionStream !== 'undefined') {
      for (const format of ['deflate-raw', 'deflate'] as const) {
        try {
          const inflated = await runStreamTransform(
            bytes,
            new DecompressionStream(format) as unknown as TransformStream<Uint8Array, Uint8Array>
          );
          const parsed = JSON.parse(new TextDecoder().decode(inflated));
          return validateAndClampLook(parsed);
        } catch {
          // Try next
        }
      }
    }
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    return validateAndClampLook(parsed);
  } catch {
    return null;
  }
}

export function loadSavedLooks(): SavedLook[] {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(SAVED_LOOKS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const result: SavedLook[] = [];
    for (const item of parsed) {
      if (!isRecord(item)) continue;
      const look = validateAndClampLook(item.look);
      if (!look) continue;
      const id = typeof item.id === 'string' && item.id ? item.id : `look_${result.length + 1}`;
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : 'Untitled look';
      const createdAt = typeof item.createdAt === 'number' && Number.isFinite(item.createdAt)
        ? item.createdAt
        : Date.now();
      result.push({ id, name, createdAt, look });
    }
    return result;
  } catch {
    return [];
  }
}

export function saveSavedLooks(looks: SavedLook[]): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SAVED_LOOKS_STORAGE_KEY, JSON.stringify(looks));
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

export function addSavedLook(name: string, look: Look): SavedLook[] {
  const safeLook = validateAndClampLook(look) ?? look;
  const existing = loadSavedLooks();
  const trimmed = name.trim() || `Look ${existing.length + 1}`;
  const entry: SavedLook = {
    id: `look_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: trimmed,
    createdAt: Date.now(),
    look: safeLook,
  };
  const next = [entry, ...existing];
  saveSavedLooks(next);
  return next;
}

export function renameSavedLook(id: string, name: string): SavedLook[] {
  const trimmed = name.trim();
  const existing = loadSavedLooks();
  if (!trimmed) return existing;
  const next = existing.map((item) => (item.id === id ? { ...item, name: trimmed } : item));
  saveSavedLooks(next);
  return next;
}

export function deleteSavedLook(id: string): SavedLook[] {
  const next = loadSavedLooks().filter((item) => item.id !== id);
  saveSavedLooks(next);
  return next;
}

export function loadCurrentSettingsLook(): Look | null {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(CURRENT_SETTINGS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return validateAndClampLook(parsed);
  } catch {
    return null;
  }
}

export function saveCurrentSettingsLook(look: Look): void {
  if (typeof localStorage === 'undefined') return;
  try {
    const safeLook = validateAndClampLook(look) ?? look;
    localStorage.setItem(CURRENT_SETTINGS_STORAGE_KEY, JSON.stringify(safeLook));
  } catch {
    // Ignore storage errors
  }
}
