/**
 * Tilt-to-look Settings Section for Drift
 * Follows darkroom tokens (sentence case, 40px tap target, :focus-visible, 1px --line).
 */

const TILT_PREFERENCE_STORAGE_KEY = 'drift:tilt-preference:v1';

type DeviceOrientationWithPermission = typeof DeviceOrientationEvent & {
  requestPermission?: () => Promise<'granted' | 'denied'>;
};

export function loadTiltPreference(): boolean {
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(TILT_PREFERENCE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function saveTiltPreference(enabled: boolean): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (enabled) {
      localStorage.setItem(TILT_PREFERENCE_STORAGE_KEY, 'true');
    } else {
      localStorage.removeItem(TILT_PREFERENCE_STORAGE_KEY);
    }
  } catch {
    // Ignore storage quota or privacy mode errors
  }
}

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

function getTiltDescription(tiltToLook: boolean): string {
  if (!hasOrientationApi()) {
    return 'Orientation sensor unavailable in this browser';
  }
  if (tiltToLook) {
    return 'Tilt sensor active — toggle off to stop';
  }
  if (loadTiltPreference()) {
    return 'Previously enabled — toggle on to resume (asks for sensor permission)';
  }
  if (!isTouchOrCoarseDevice()) {
    return 'No motion sensor detected on desktop — enabling asks for sensor permission if supported';
  }
  return 'Tilts camera gently as you move your device (asks for sensor permission)';
}

export function renderTiltSection(tiltToLook: boolean): string {
  const supported = hasOrientationApi();
  const description = getTiltDescription(tiltToLook);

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
                aria-describedby="tilt-status-note"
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
  const noteEl = container.querySelector<HTMLElement>('#tilt-status-note');
  if (noteEl && !noteEl.dataset.permissionDenied) {
    noteEl.textContent = getTiltDescription(!!tiltToLook);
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
    if (noteEl) {
      delete noteEl.dataset.permissionDenied;
    }

    if (!check.checked) {
      saveTiltPreference(false);
      if (noteEl) {
        noteEl.textContent = getTiltDescription(false);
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
            saveTiltPreference(true);
            if (noteEl) {
              noteEl.textContent = getTiltDescription(true);
            }
            onTiltToLookChange(true);
          } else {
            check.checked = false;
            saveTiltPreference(false);
            if (noteEl) {
              noteEl.dataset.permissionDenied = 'true';
              noteEl.textContent =
                'Motion permission denied. Allow motion access in your browser site settings and try again.';
            }
            onShowToast?.('Orientation permission denied — check browser site settings');
            onTiltToLookChange(false);
          }
        })
        .catch(() => {
          check.checked = false;
          saveTiltPreference(false);
          if (noteEl) {
            noteEl.dataset.permissionDenied = 'true';
            noteEl.textContent =
              'Motion permission denied. Allow motion access in your browser site settings and try again.';
          }
          onShowToast?.('Orientation permission denied — check browser site settings');
          onTiltToLookChange(false);
        });
    } else {
      saveTiltPreference(true);
      if (noteEl) {
        noteEl.textContent = getTiltDescription(true);
      }
      onTiltToLookChange(true);
    }
  });
}
