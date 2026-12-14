/**
 * Device & Graphics Capability Detection for Drift
 * Probes WebGL2 / WebGL / WebGPU availability, GPU renderer string,
 * and hardware heuristics to recommend safe quality and particle defaults.
 */

import type { ParticleSettings, QualityLevel } from '../types';

export type GpuTier = 'low' | 'medium' | 'high';

export interface DeviceCapabilities {
  supported: boolean;
  webgl2: boolean;
  webgl: boolean;
  webgpu: boolean;
  renderer: string | null;
  vendor: string | null;
  isMobileOrCoarse: boolean;
  hardwareConcurrency: number | null;
  deviceMemoryGb: number | null;
  gpuTier: GpuTier;
  recommendedQuality: QualityLevel;
  recommendedParticleCount: number;
  reason?: string;
}

export const QUALITY_ORDER: Record<QualityLevel, number> = {
  STANDARD: 0,
  HIGH: 1,
  ULTRA: 2,
};

export const QUALITY_LABELS: Record<QualityLevel, string> = {
  STANDARD: 'Standard',
  HIGH: 'High',
  ULTRA: 'Ultra',
};

let cachedCapabilities: DeviceCapabilities | null = null;

function probeWebGLContext(canvas: HTMLCanvasElement, type: 'webgl2' | 'webgl' | 'experimental-webgl'): WebGLRenderingContext | WebGL2RenderingContext | null {
  try {
    const ctx = canvas.getContext(type, {
      alpha: true,
      antialias: false,
      powerPreference: 'high-performance',
      failIfMajorPerformanceCaveat: false,
    });
    return ctx as WebGLRenderingContext | WebGL2RenderingContext | null;
  } catch {
    return null;
  }
}

function classifyGpuTier(params: {
  renderer: string | null;
  isMobileOrCoarse: boolean;
  hardwareConcurrency: number | null;
  deviceMemoryGb: number | null;
  webgl2: boolean;
}): GpuTier {
  const { renderer, isMobileOrCoarse, hardwareConcurrency, deviceMemoryGb, webgl2 } = params;

  if (!webgl2) {
    return 'low';
  }

  const r = (renderer ?? '').toLowerCase();

  // Software / virtualized renderers
  if (
    r.includes('swiftshader') ||
    r.includes('llvmpipe') ||
    r.includes('software') ||
    r.includes('microsoft basic render') ||
    r.includes('mesa offscreen')
  ) {
    return 'low';
  }

  // Mobile / coarse pointer devices
  if (isMobileOrCoarse) {
    if (
      (deviceMemoryGb !== null && deviceMemoryGb <= 4) ||
      (hardwareConcurrency !== null && hardwareConcurrency <= 4) ||
      r.includes('mali-g5') ||
      r.includes('mali-g7') ||
      r.includes('adreno (tm) 5') ||
      r.includes('adreno (tm) 6') ||
      r.includes('powervr')
    ) {
      return 'low';
    }
    return 'medium';
  }

  // Discrete / Apple Silicon high-performance GPUs
  const isHighEndGpu =
    r.includes('nvidia') ||
    r.includes('geforce') ||
    r.includes('rtx') ||
    r.includes('gtx') ||
    r.includes('quadro') ||
    r.includes('radeon rx') ||
    r.includes('radeon pro') ||
    r.includes('intel arc') ||
    r.includes('apple m1') ||
    r.includes('apple m2') ||
    r.includes('apple m3') ||
    r.includes('apple m4');

  if (isHighEndGpu) {
    if (deviceMemoryGb !== null && deviceMemoryGb <= 4) {
      return 'medium';
    }
    return 'high';
  }

  // Integrated / generic GPUs
  if (
    r.includes('intel') ||
    r.includes('uhd') ||
    r.includes('iris') ||
    r.includes('hd graphics') ||
    r.includes('vega') ||
    r.includes('radeon graphics') ||
    r.includes('apple gpu')
  ) {
    if (
      (deviceMemoryGb !== null && deviceMemoryGb <= 4) ||
      (hardwareConcurrency !== null && hardwareConcurrency <= 2)
    ) {
      return 'low';
    }
    return 'medium';
  }

  // Fallback when renderer string is masked or unavailable
  if (
    (deviceMemoryGb !== null && deviceMemoryGb <= 4) ||
    (hardwareConcurrency !== null && hardwareConcurrency <= 4)
  ) {
    return 'low';
  }

  if (hardwareConcurrency !== null && hardwareConcurrency >= 12 && (deviceMemoryGb === null || deviceMemoryGb >= 8)) {
    return 'high';
  }

  return 'medium';
}

function recommendationForTier(tier: GpuTier): {
  recommendedQuality: QualityLevel;
  recommendedParticleCount: number;
} {
  switch (tier) {
    case 'low':
      return { recommendedQuality: 'STANDARD', recommendedParticleCount: 120_000 };
    case 'high':
      return { recommendedQuality: 'HIGH', recommendedParticleCount: 300_000 };
    case 'medium':
    default:
      return { recommendedQuality: 'HIGH', recommendedParticleCount: 200_000 };
  }
}

export function detectDeviceCapabilities(): DeviceCapabilities {
  const hasWindow = typeof window !== 'undefined';
  const hasDocument = typeof document !== 'undefined';
  const hasNavigator = typeof navigator !== 'undefined';

  const isCoarsePointer =
    hasWindow &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(pointer: coarse)').matches;

  const maxTouchPoints = hasNavigator ? navigator.maxTouchPoints ?? 0 : 0;
  const ua = hasNavigator ? navigator.userAgent ?? '' : '';
  const isMobileUa = /Mobi|Android|iPhone|iPad|iPod/i.test(ua);
  const isMobileOrCoarse = isCoarsePointer || (maxTouchPoints > 1 && isMobileUa);

  const hardwareConcurrency =
    hasNavigator && typeof navigator.hardwareConcurrency === 'number' && navigator.hardwareConcurrency > 0
      ? navigator.hardwareConcurrency
      : null;

  const rawMem = hasNavigator ? (navigator as Navigator & { deviceMemory?: number }).deviceMemory : undefined;
  const deviceMemoryGb = typeof rawMem === 'number' && Number.isFinite(rawMem) && rawMem > 0 ? rawMem : null;

  const webgpu = hasNavigator && 'gpu' in navigator;

  let webgl2 = false;
  let webgl = false;
  let renderer: string | null = null;
  let vendor: string | null = null;

  if (hasDocument) {
    const probeCanvas = document.createElement('canvas');
    probeCanvas.width = 1;
    probeCanvas.height = 1;

    const gl2 = probeWebGLContext(probeCanvas, 'webgl2');
    let activeGl: WebGLRenderingContext | WebGL2RenderingContext | null = gl2;
    if (gl2) {
      webgl2 = true;
      webgl = true;
    } else {
      const gl1 =
        probeWebGLContext(probeCanvas, 'webgl') ??
        probeWebGLContext(probeCanvas, 'experimental-webgl');
      if (gl1) {
        webgl = true;
        activeGl = gl1;
      }
    }

    if (activeGl) {
      try {
        const debugInfo = activeGl.getExtension('WEBGL_debug_renderer_info');
        if (debugInfo) {
          const r = activeGl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL);
          const v = activeGl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL);
          if (typeof r === 'string' && r.trim()) renderer = r.trim();
          if (typeof v === 'string' && v.trim()) vendor = v.trim();
        }
        if (!renderer) {
          const fallbackRenderer = activeGl.getParameter(activeGl.RENDERER);
          if (typeof fallbackRenderer === 'string' && fallbackRenderer.trim()) {
            renderer = fallbackRenderer.trim();
          }
        }
      } catch {
        // Ignore restricted WebGL parameter access
      }

      try {
        const loseCtx = activeGl.getExtension('WEBGL_lose_context');
        loseCtx?.loseContext();
      } catch {
        // Ignore cleanup failure
      }
    }
  }

  const supported = webgl2 || webgl;
  const gpuTier = supported
    ? classifyGpuTier({
        renderer,
        isMobileOrCoarse,
        hardwareConcurrency,
        deviceMemoryGb,
        webgl2,
      })
    : 'low';

  const { recommendedQuality, recommendedParticleCount } = recommendationForTier(gpuTier);

  return {
    supported,
    webgl2,
    webgl,
    webgpu,
    renderer,
    vendor,
    isMobileOrCoarse,
    hardwareConcurrency,
    deviceMemoryGb,
    gpuTier,
    recommendedQuality,
    recommendedParticleCount,
    reason: supported
      ? undefined
      : 'Neither WebGL2 nor WebGL is available in this browser environment.',
  };
}

export function getDeviceCapabilities(forceRefresh: boolean = false): DeviceCapabilities {
  if (!cachedCapabilities || forceRefresh) {
    cachedCapabilities = detectDeviceCapabilities();
  }
  return cachedCapabilities;
}

export function formatParticleCountShort(count: number): string {
  return `${Math.round(count / 1000)}k`;
}

export function formatRecommendationSummary(caps: DeviceCapabilities): string {
  const qLabel = QUALITY_LABELS[caps.recommendedQuality] ?? 'High';
  return `Recommended for your device: ${qLabel}, ${formatParticleCountShort(caps.recommendedParticleCount)} particles`;
}

export function isQualityAboveRecommended(quality: QualityLevel, caps: DeviceCapabilities): boolean {
  return QUALITY_ORDER[quality] > QUALITY_ORDER[caps.recommendedQuality];
}

export function isParticleCountAboveRecommended(count: number, caps: DeviceCapabilities): boolean {
  return count > caps.recommendedParticleCount;
}

export function isAboveRecommendation(
  settings: Pick<ParticleSettings, 'quality' | 'particleCount'>,
  caps: DeviceCapabilities
): boolean {
  return (
    isQualityAboveRecommended(settings.quality, caps) ||
    isParticleCountAboveRecommended(settings.particleCount, caps)
  );
}

/**
 * Computes a stepped-down quality + particleCount update for the one-click
 * "Reduce quality" action. Returns null if already at minimum.
 */
export function stepDownQualitySettings(
  current: Pick<ParticleSettings, 'quality' | 'particleCount'>
): Partial<ParticleSettings> | null {
  const minCount = 100_000;
  const stepAlign = (n: number) => Math.max(minCount, Math.round(n / 25_000) * 25_000);

  if (current.quality === 'ULTRA') {
    const nextCount =
      current.particleCount > 300_000
        ? stepAlign(Math.min(300_000, current.particleCount * 0.75))
        : current.particleCount;
    return {
      quality: 'HIGH',
      particleCount: nextCount,
      adaptiveFPS: true,
    };
  }

  if (current.quality === 'HIGH') {
    if (current.particleCount > 200_000) {
      return {
        quality: 'HIGH',
        particleCount: stepAlign(Math.max(200_000, current.particleCount * 0.7)),
        adaptiveFPS: true,
      };
    }
    return {
      quality: 'STANDARD',
      particleCount: Math.min(current.particleCount, 150_000),
      adaptiveFPS: true,
    };
  }

  // Already STANDARD
  if (current.particleCount > minCount) {
    return {
      quality: 'STANDARD',
      particleCount: Math.max(minCount, stepAlign(current.particleCount - 50_000)),
      adaptiveFPS: true,
    };
  }

  return null;
}
