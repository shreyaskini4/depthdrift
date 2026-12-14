/**
 * Safe-area inset measurement for the live viewport between the top header
 * (`#app-header`) and the bottom dock (`#app-footer` / `.floating-controls`).
 */

export interface SafeAreaInsets {
  top: number;
  bottom: number;
}

const DEFAULT_HEADER_H = 64;
const DEFAULT_DOCK_H = 76;

function parseCssPx(value: string, fallback: number): number {
  const parsed = parseFloat(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/**
 * Measure the top (header) and bottom (dock) safe-area insets in CSS pixels.
 * Falls back to `--header-h` (~64px) and `--dock-h` (~76px) when DOM elements
 * are not mounted or in non-DOM environments.
 */
export function getSafeAreaInsets(viewportHeight: number): SafeAreaInsets {
  if (typeof document === 'undefined') {
    return { top: DEFAULT_HEADER_H, bottom: DEFAULT_DOCK_H };
  }

  const rootStyle =
    typeof getComputedStyle === 'function'
      ? getComputedStyle(document.documentElement)
      : null;

  const cssHeaderH = rootStyle
    ? parseCssPx(rootStyle.getPropertyValue('--header-h'), DEFAULT_HEADER_H)
    : DEFAULT_HEADER_H;
  const cssDockH = rootStyle
    ? parseCssPx(rootStyle.getPropertyValue('--dock-h'), DEFAULT_DOCK_H)
    : DEFAULT_DOCK_H;

  const headerEl = document.getElementById('app-header');
  const headerH =
    headerEl && headerEl.offsetHeight > 0 ? headerEl.offsetHeight : cssHeaderH;

  const footerEl = document.getElementById('app-footer');
  const dockEl = document.querySelector('.floating-controls') as HTMLElement | null;
  let dockH = cssDockH;
  if (footerEl && footerEl.offsetHeight > 0) {
    dockH = footerEl.offsetHeight;
  } else if (dockEl && dockEl.offsetHeight > 0) {
    dockH = dockEl.offsetHeight + 16;
  }

  // Clamp so insets never collapse the drawable area on very short viewports
  const maxTotal = Math.max(0, viewportHeight - 120);
  const total = headerH + dockH;
  if (total > maxTotal && total > 0) {
    const scale = maxTotal / total;
    return {
      top: Math.round(headerH * scale),
      bottom: Math.round(dockH * scale),
    };
  }

  return { top: headerH, bottom: dockH };
}
