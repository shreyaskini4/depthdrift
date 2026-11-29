/**
 * Tilt-to-look Settings Section for Drift
 * Follows darkroom tokens (sentence case, 40px tap target, :focus-visible, 1px --line).
 */

type DeviceOrientationWithPermission = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

function hasOrientationApi(): boolean {
  return typeof window !== 'undefined' && 'DeviceOrientationEvent' in window;
}

function isTouchOrCoarseDevice(): boolean {
  if (typeof window === 'undefined') return false;
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  const touchPoints = typeof navigator !== 'undefined' && (navigator.maxTouchPoints ?? 0) > 0;
  return coarse || touchPoints;
}

function getDefaultDescription(): string {
  if (!hasOrientationApi()) {
    return 'Orientation sensor unavailable in this browser';
  }
  if (!isTouchOrCoarseDevice()) {
    return 'No motion sensor detected on desktop — toggle ready for testing';
  }
  return 'Tilts camera gently as you move your device';
}

export function renderTiltSection(tiltToLook: boolean): string {
  const supported = hasOrientationApi();
  const description = getDefaultDescription();

  return `
        <!-- Section: Tilt -->
        <div class="settings-section" data-section="tilt">
          <h3 class="section-title">Tilt</h3>

          <div class="setting-item toggle-item">
            <div class="toggle-text">
              <label for="toggle-tilt-to-look" class="toggle-label">Tilt to look</label>
              <span class="toggle-description" id="tilt-status-note">${description}</span>
            </div>
            <label class="switch">
              <input
                type="checkbox"
                id="toggle-tilt-to-look"
                ${tiltToLook ? 'checked' : ''}
                ${supported ? '' : 'disabled'}
              />
              <span class="slider-switch"></span>
            </label>
          </div>
        </div>
  `;
}

export function syncTiltSection(container: HTMLElement, tiltToLook: boolean): void {
  const check = container.querySelector<HTMLInputElement>('#toggle-tilt-to-look');
  if (check) {
    check.checked = !!tiltToLook;
  }
}

export function bindTiltSection(
  container: HTMLElement,
  onTiltToLookChange: (enabled: boolean) => void,
  onShowToast?: (message: string) => void
): void {
  const check = container.querySelector<HTMLInputElement>('#toggle-tilt-to-look');
  const noteEl = container.querySelector<HTMLElement>('#tilt-status-note');
  if (!check) return;

  check.addEventListener('change', () => {
    if (!check.checked) {
      if (noteEl) {
        noteEl.textContent = getDefaultDescription();
      }
      onTiltToLookChange(false);
      return;
    }

    const requestPermission =
      typeof DeviceOrientationEvent !== 'undefined'
        ? (DeviceOrientationEvent as unknown as DeviceOrientationWithPermission).requestPermission
        : undefined;

    if (typeof requestPermission === 'function') {
      // Must be invoked synchronously inside the user gesture handler on iOS 13+
      requestPermission()
        .then((result) => {
          if (result === 'granted') {
            if (noteEl) {
              noteEl.textContent = getDefaultDescription();
            }
            onTiltToLookChange(true);
          } else {
            check.checked = false;
            if (noteEl) {
              noteEl.textContent = 'Motion permission denied in browser settings';
            }
            onShowToast?.('Orientation permission denied');
            onTiltToLookChange(false);
          }
        })
        .catch(() => {
          check.checked = false;
          if (noteEl) {
            noteEl.textContent = 'Motion permission denied in browser settings';
          }
          onShowToast?.('Orientation permission denied');
          onTiltToLookChange(false);
        });
    } else {
      if (noteEl) {
        noteEl.textContent = getDefaultDescription();
      }
      onTiltToLookChange(true);
    }
  });
}
