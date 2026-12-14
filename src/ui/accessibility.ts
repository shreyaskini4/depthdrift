/**
 * Shared Accessibility Utilities for Drift
 * - Focus trap for modal dialogs & settings drawer
 * - Screen-reader aria-live announcer (polite & assertive)
 * - prefers-reduced-motion detection
 */

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  'summary',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

export function getFocusableElements(container: HTMLElement): HTMLElement[] {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR));
  return candidates.filter((el) => {
    if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') {
      return false;
    }
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden') {
      return false;
    }
    return el.getClientRects().length > 0;
  });
}

export interface FocusTrap {
  activate: (initialFocus?: HTMLElement | null) => void;
  deactivate: (restoreFocus?: boolean) => void;
  isActive: () => boolean;
}

export function createFocusTrap(
  container: HTMLElement,
  options?: { onEscape?: () => void }
): FocusTrap {
  let active = false;
  let previousFocus: HTMLElement | null = null;

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!active) return;

    if (e.key === 'Escape' && options?.onEscape) {
      e.preventDefault();
      e.stopPropagation();
      options.onEscape();
      return;
    }

    if (e.key !== 'Tab') return;

    const focusables = getFocusableElements(container);
    if (focusables.length === 0) {
      e.preventDefault();
      return;
    }

    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const current = document.activeElement as HTMLElement | null;

    if (e.shiftKey) {
      if (!current || !container.contains(current) || current === first) {
        e.preventDefault();
        last.focus();
      }
    } else {
      if (!current || !container.contains(current) || current === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  return {
    activate(initialFocus?: HTMLElement | null): void {
      if (!active) {
        previousFocus =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        window.addEventListener('keydown', onKeyDown, true);
        active = true;
      }

      const target =
        initialFocus && container.contains(initialFocus)
          ? initialFocus
          : getFocusableElements(container)[0];
      if (target) {
        target.focus();
      } else {
        if (!container.hasAttribute('tabindex')) {
          container.setAttribute('tabindex', '-1');
        }
        container.focus();
      }
    },

    deactivate(restoreFocus: boolean = true): void {
      if (!active) return;
      active = false;
      window.removeEventListener('keydown', onKeyDown, true);
      if (restoreFocus && previousFocus && previousFocus.isConnected) {
        previousFocus.focus();
      }
      previousFocus = null;
    },

    isActive(): boolean {
      return active;
    },
  };
}

let politeRegion: HTMLElement | null = null;
let assertiveRegion: HTMLElement | null = null;
let politeTimer: number | null = null;
let assertiveTimer: number | null = null;

function ensureLiveRegions(): void {
  if (typeof document === 'undefined') return;
  const parent = document.getElementById('ui-layer') || document.body;
  if (!parent) return;

  if (!politeRegion || !politeRegion.isConnected) {
    politeRegion = document.createElement('div');
    politeRegion.id = 'drift-announcer-polite';
    politeRegion.className = 'sr-only';
    politeRegion.setAttribute('role', 'status');
    politeRegion.setAttribute('aria-live', 'polite');
    politeRegion.setAttribute('aria-atomic', 'true');
    parent.appendChild(politeRegion);
  }

  if (!assertiveRegion || !assertiveRegion.isConnected) {
    assertiveRegion = document.createElement('div');
    assertiveRegion.id = 'drift-announcer-assertive';
    assertiveRegion.className = 'sr-only';
    assertiveRegion.setAttribute('role', 'alert');
    assertiveRegion.setAttribute('aria-live', 'assertive');
    assertiveRegion.setAttribute('aria-atomic', 'true');
    parent.appendChild(assertiveRegion);
  }
}

export function initAnnouncer(): void {
  ensureLiveRegions();
}

export function announce(message: string, priority: 'polite' | 'assertive' = 'polite'): void {
  if (typeof document === 'undefined' || !message.trim()) return;
  ensureLiveRegions();

  const region = priority === 'assertive' ? assertiveRegion : politeRegion;
  if (!region) return;

  if (priority === 'assertive' && assertiveTimer !== null) {
    window.clearTimeout(assertiveTimer);
    assertiveTimer = null;
  } else if (priority === 'polite' && politeTimer !== null) {
    window.clearTimeout(politeTimer);
    politeTimer = null;
  }

  region.textContent = '';
  const timerId = window.setTimeout(() => {
    region.textContent = message;
  }, 30);

  if (priority === 'assertive') {
    assertiveTimer = timerId;
  } else {
    politeTimer = timerId;
  }
}
