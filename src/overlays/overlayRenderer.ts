/**
 * Drift - Overlay Renderer Implementation
 * Manages 2D HTML5 canvas overlays synchronized with 3D particle state,
 * rendering Links, Trackers, Scan beam, Trails, Marks, and Interactive Draw vectors.
 */
import type {
  EngineRenderState,
  OverlayRenderer,
  OverlaySettings,
  UserDrawingPoint,
} from '../types';
import { DrawManager } from './draw';
import { renderDriftBar } from './driftBar';
import { renderLinks } from './links';
import { renderMarks } from './marks';
import { renderScan } from './scan';
import { renderTrackers } from './trackers';
import { TrailsBuffer } from './trails';

export class OverlayRendererImpl implements OverlayRenderer {
  public readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D | null;
  private trailsBuffer: TrailsBuffer;
  private drawManager: DrawManager;

  private width = 0;
  private height = 0;
  private dpr = 1;
  private focusIndicator: { x: number; y: number; startMs: number } | null = null;

  constructor(canvas?: HTMLCanvasElement) {
    if (canvas) {
      this.canvas = canvas;
    } else {
      this.canvas = document.createElement('canvas');
      this.canvas.className = 'overlay-canvas';
    }

    this.ctx = this.canvas.getContext('2d', {
      alpha: true,
      desynchronized: true,
    });

    this.trailsBuffer = new TrailsBuffer();
    this.drawManager = new DrawManager();
  }

  /**
   * Resize overlay canvas to match viewport and DPR.
   */
  public resize(width: number, height: number, dpr = window.devicePixelRatio || 1): void {
    if (width <= 0 || height <= 0) return;

    this.width = width;
    this.height = height;
    this.dpr = dpr;

    // High-DPI buffer scaling
    this.canvas.width = Math.max(1, Math.round(width * dpr));
    this.canvas.height = Math.max(1, Math.round(height * dpr));

    // CSS display style dimensions
    this.canvas.style.width = `${width}px`;
    this.canvas.style.height = `${height}px`;

    // Resize trail buffer
    this.trailsBuffer.resize(width, height, dpr);
  }

  /**
   * Main overlay render loop pass. Synchronized with EngineRenderState and OverlaySettings.
   */
  public render(renderState: EngineRenderState, settings?: OverlaySettings): void {
    const ctx = this.ctx;
    if (!ctx) return;

    // Auto-resync dimensions if state changed
    if (
      renderState.width !== this.width ||
      renderState.height !== this.height ||
      (renderState.dpr && renderState.dpr !== this.dpr)
    ) {
      this.resize(renderState.width, renderState.height, renderState.dpr || 1);
    }

    if (this.width <= 0 || this.height <= 0) return;

    // 1. Reset and Clear canvas for this frame
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);

    // 2. High-DPI Context Scaling: maps [0..width, 0..height] logical screen coordinates
    ctx.scale(this.dpr, this.dpr);

    const currentSettings = renderState.overlays ?? settings ?? {
      active: {
        LINKS: false,
        TRACKERS: true,
        SCAN: false,
        TRAILS: false,
        MARKS: true,
        DRAW: false,
      },
      lineWeight: 1.0,
      trackerDensity: 0.5,
      linkDistanceThreshold: 0.05,
      scanSpeed: 1.0,
      trailFade: 0.15,
    };

    const active = currentSettings.active;

    // 3. Render TRAILS (Motion trail composite)
    if (active.TRAILS) {
      this.trailsBuffer.update(renderState, currentSettings);
      this.trailsBuffer.renderTo(ctx, this.width, this.height);
    } else {
      this.trailsBuffer.clear();
    }

    // 4. Render MARKS (Blueprint corners, registration reticles, telemetry readouts)
    if (active.MARKS) {
      renderMarks(ctx, renderState, currentSettings);
    }

    // 5. Render LINKS (Glowing lines connecting salient tracker points)
    if (active.LINKS) {
      renderLinks(ctx, renderState, currentSettings);
    }

    // 6. Render TRACKERS (Technical HUD brackets, target reticles, monospace labels)
    if (active.TRACKERS) {
      renderTrackers(ctx, renderState, currentSettings);
    }

    // 7. Render SCAN (Sweeping laser beam, gradient tail, depth slice ping)
    if (active.SCAN) {
      renderScan(ctx, renderState, currentSettings);
    }

    // 8. Render DRAW (User interactive path ribbons & attraction vector chevrons)
    if (active.DRAW) {
      this.drawManager.render(ctx, renderState, currentSettings);
    } else {
      // Even if inactive, prune expired points to keep memory clean
      this.drawManager.prune(renderState.time || performance.now() / 1000);
    }

    // 9. Render DRIFT BAR (independent of overlay toggles)
    if (renderState.driftBar) {
      renderDriftBar(ctx, renderState.driftBar, renderState.colorMode);
    }

    // 9b. Render brief click-to-focus reticle indicator (~600ms fade)
    if (this.focusIndicator) {
      this.renderFocusIndicator(ctx, renderState);
    }

    // 10. Permanent Debug Crosshair at Canvas Centre (active when ?debug or debug setting is enabled)
    const isDebug =
      !!renderState.debug ||
      (typeof window !== 'undefined' && window.location.search.includes('debug'));
    if (isDebug) {
      this.renderDebugCrosshair(ctx, renderState);
    }

    ctx.restore();
  }

  /**
   * Renders a permanent precision crosshair at exact canvas center when debug mode is enabled.
   */
  private renderDebugCrosshair(ctx: CanvasRenderingContext2D, renderState: EngineRenderState): void {
    const cx = this.width * 0.5;
    const cy = this.height * 0.5;
    const isOnWhite = renderState.colorMode === 'ON_WHITE';
    const inkBase = isOnWhite ? '20, 20, 22' : '236, 232, 225';

    ctx.save();
    ctx.lineWidth = 1.0;
    ctx.strokeStyle = `rgba(${inkBase}, 0.90)`;
    ctx.fillStyle = `rgba(${inkBase}, 0.85)`;

    const arm = 20;
    const gap = 3;

    ctx.beginPath();
    // Horizontal crosshair arms
    ctx.moveTo(cx - arm, cy);
    ctx.lineTo(cx - gap, cy);
    ctx.moveTo(cx + gap, cy);
    ctx.lineTo(cx + arm, cy);

    // Vertical crosshair arms
    ctx.moveTo(cx, cy - arm);
    ctx.lineTo(cx, cy - gap);
    ctx.moveTo(cx, cy + gap);
    ctx.lineTo(cx, cy + arm);
    ctx.stroke();

    // Center reticle ring
    ctx.beginPath();
    ctx.arc(cx, cy, 3, 0, Math.PI * 2);
    ctx.stroke();

    // Coordinates label
    ctx.font = '10px ui-monospace, "SF Mono", Menlo, Consolas, monospace';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`+ [${cx.toFixed(0)}, ${cy.toFixed(0)}]`, cx + 6, cy + 6);

    ctx.restore();
  }

  /**
   * Add a user drawing point (normalized or canvas pixel space).
   */
  public addDrawPoint(x: number, y: number): void {
    this.drawManager.addPoint(x, y, this.width, this.height);
  }

  /**
   * Clear all active user drawing points.
   */
  public clearDrawPoints(): void {
    this.drawManager.clear();
  }

  /**
   * Get active user drawing points for particle engine attraction forces.
   */
  public getDrawPoints(): UserDrawingPoint[] {
    return this.drawManager.getPoints();
  }

  /**
   * Show a brief 1px focus reticle at the given client/screen coordinates.
   */
  public showFocusIndicator(clientX: number, clientY: number): void {
    let x = clientX;
    let y = clientY;
    if (typeof this.canvas.getBoundingClientRect === 'function') {
      const rect = this.canvas.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        x = clientX - rect.left;
        y = clientY - rect.top;
      }
    }
    this.focusIndicator = {
      x,
      y,
      startMs: typeof performance !== 'undefined' ? performance.now() : Date.now(),
    };
  }

  private renderFocusIndicator(ctx: CanvasRenderingContext2D, renderState: EngineRenderState): void {
    if (!this.focusIndicator) return;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const duration = 600;
    const elapsed = now - this.focusIndicator.startMs;
    if (elapsed >= duration) {
      this.focusIndicator = null;
      return;
    }

    const t = Math.max(0, Math.min(1, elapsed / duration));
    const alpha = (1 - t) * (1 - t);
    const { x, y } = this.focusIndicator;
    const isOnWhite = renderState.colorMode === 'ON_WHITE';
    const inkBase = isOnWhite ? '20, 20, 22' : '236, 232, 225';
    const radius = 14 - t * 4;
    const tickInner = 4;
    const tickOuter = 9;

    ctx.save();
    ctx.lineWidth = 1.0;
    ctx.strokeStyle = `rgba(${inkBase}, ${(0.88 * alpha).toFixed(3)})`;

    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x - tickOuter, y);
    ctx.lineTo(x - tickInner, y);
    ctx.moveTo(x + tickInner, y);
    ctx.lineTo(x + tickOuter, y);
    ctx.moveTo(x, y - tickOuter);
    ctx.lineTo(x, y - tickInner);
    ctx.moveTo(x, y + tickInner);
    ctx.lineTo(x, y + tickOuter);
    ctx.stroke();

    ctx.restore();
  }

  /**
   * Clean up resources and offscreen buffers.
   */
  public dispose(): void {
    this.trailsBuffer.dispose();
    this.drawManager.clear();
    if (this.ctx) {
      this.ctx.setTransform(1, 0, 0, 1, 0, 0);
      this.ctx.clearRect(0, 0, this.canvas.width, this.canvas.height);
    }
    this.ctx = null;
  }
}

/**
 * Factory function to create an OverlayRenderer.
 */
export function createOverlayRenderer(canvas?: HTMLCanvasElement): OverlayRenderer {
  return new OverlayRendererImpl(canvas);
}
