import type { DepthTuningSettings } from '@/types';

export function renderDepthSection(depth: DepthTuningSettings): string {
  return `
        <!-- Section: Depth -->
        <div class="settings-section" data-section="depth">
          <h3 class="section-title">Depth</h3>

          <!-- Contrast Slider (0.2 to 2.5) -->
          <div class="setting-item">
            <div class="setting-label-row">
              <label for="slider-depth-contrast">Contrast</label>
              <span class="setting-value" id="val-depth-contrast">${depth.contrast.toFixed(2)}</span>
            </div>
            <input
              type="range"
              id="slider-depth-contrast"
              min="0.2"
              max="2.5"
              step="0.05"
              value="${depth.contrast}"
              class="range-slider"
            />
          </div>

          <!-- Gamma Slider (0.3 to 2.5) -->
          <div class="setting-item">
            <div class="setting-label-row">
              <label for="slider-depth-gamma">Gamma</label>
              <span class="setting-value" id="val-depth-gamma">${depth.gamma.toFixed(2)}</span>
            </div>
            <input
              type="range"
              id="slider-depth-gamma"
              min="0.3"
              max="2.5"
              step="0.05"
              value="${depth.gamma}"
              class="range-slider"
            />
          </div>

          <!-- Near clip Slider (0.0 to 0.9) -->
          <div class="setting-item">
            <div class="setting-label-row">
              <label for="slider-depth-near-clip">Near clip</label>
              <span class="setting-value" id="val-depth-near-clip">${depth.nearClip.toFixed(2)}</span>
            </div>
            <input
              type="range"
              id="slider-depth-near-clip"
              min="0.0"
              max="0.9"
              step="0.02"
              value="${depth.nearClip}"
              class="range-slider"
            />
          </div>

          <!-- Far clip Slider (0.1 to 1.0) -->
          <div class="setting-item">
            <div class="setting-label-row">
              <label for="slider-depth-far-clip">Far clip</label>
              <span class="setting-value" id="val-depth-far-clip">${depth.farClip.toFixed(2)}</span>
            </div>
            <input
              type="range"
              id="slider-depth-far-clip"
              min="0.1"
              max="1.0"
              step="0.02"
              value="${depth.farClip}"
              class="range-slider"
            />
          </div>

          <!-- Edge smoothing Slider (0.0 to 1.0) -->
          <div class="setting-item">
            <div class="setting-label-row">
              <label for="slider-depth-edge-smooth">Edge smoothing</label>
              <span class="setting-value" id="val-depth-edge-smooth">${depth.edgeSmooth.toFixed(2)}</span>
            </div>
            <input
              type="range"
              id="slider-depth-edge-smooth"
              min="0.0"
              max="1.0"
              step="0.05"
              value="${depth.edgeSmooth}"
              class="range-slider"
            />
          </div>

          <!-- Invert Toggle -->
          <div class="setting-item toggle-item">
            <div class="toggle-text">
              <label for="toggle-depth-invert" class="toggle-label">Invert</label>
              <span class="toggle-description" id="desc-depth-invert">Flips near and far depth orientation</span>
            </div>
            <label class="switch">
              <input type="checkbox" id="toggle-depth-invert" aria-describedby="desc-depth-invert" ${depth.invert ? 'checked' : ''} />
              <span class="slider-switch"></span>
            </label>
          </div>
        </div>
  `;
}

export function syncDepthSection(container: HTMLElement, depth: DepthTuningSettings): void {
  const setSlider = (sliderSel: string, valSel: string, num: number) => {
    const slider = container.querySelector<HTMLInputElement>(sliderSel);
    const valEl = container.querySelector(valSel);
    if (slider) slider.value = String(num);
    if (valEl) valEl.textContent = num.toFixed(2);
  };

  setSlider('#slider-depth-contrast', '#val-depth-contrast', depth.contrast);
  setSlider('#slider-depth-gamma', '#val-depth-gamma', depth.gamma);
  setSlider('#slider-depth-near-clip', '#val-depth-near-clip', depth.nearClip);
  setSlider('#slider-depth-far-clip', '#val-depth-far-clip', depth.farClip);
  setSlider('#slider-depth-edge-smooth', '#val-depth-edge-smooth', depth.edgeSmooth);

  const invertCheck = container.querySelector<HTMLInputElement>('#toggle-depth-invert');
  if (invertCheck) invertCheck.checked = !!depth.invert;
}

export function bindDepthSection(
  container: HTMLElement,
  getDepth: () => DepthTuningSettings,
  onDepthChange: (partial: Partial<DepthTuningSettings>) => void
): void {
  const contrastSlider = container.querySelector<HTMLInputElement>('#slider-depth-contrast');
  const contrastVal = container.querySelector('#val-depth-contrast');
  contrastSlider?.addEventListener('input', () => {
    const contrast = parseFloat(contrastSlider.value);
    if (contrastVal) contrastVal.textContent = contrast.toFixed(2);
    onDepthChange({ contrast });
  });

  const gammaSlider = container.querySelector<HTMLInputElement>('#slider-depth-gamma');
  const gammaVal = container.querySelector('#val-depth-gamma');
  gammaSlider?.addEventListener('input', () => {
    const gamma = parseFloat(gammaSlider.value);
    if (gammaVal) gammaVal.textContent = gamma.toFixed(2);
    onDepthChange({ gamma });
  });

  const nearSlider = container.querySelector<HTMLInputElement>('#slider-depth-near-clip');
  const nearVal = container.querySelector('#val-depth-near-clip');
  nearSlider?.addEventListener('input', () => {
    const maxNear = Math.max(0.0, getDepth().farClip - 0.05);
    const nearClip = Math.min(parseFloat(nearSlider.value), maxNear);
    nearSlider.value = String(nearClip);
    if (nearVal) nearVal.textContent = nearClip.toFixed(2);
    onDepthChange({ nearClip });
  });

  const farSlider = container.querySelector<HTMLInputElement>('#slider-depth-far-clip');
  const farVal = container.querySelector('#val-depth-far-clip');
  farSlider?.addEventListener('input', () => {
    const minFar = Math.min(1.0, getDepth().nearClip + 0.05);
    const farClip = Math.max(parseFloat(farSlider.value), minFar);
    farSlider.value = String(farClip);
    if (farVal) farVal.textContent = farClip.toFixed(2);
    onDepthChange({ farClip });
  });

  const edgeSlider = container.querySelector<HTMLInputElement>('#slider-depth-edge-smooth');
  const edgeVal = container.querySelector('#val-depth-edge-smooth');
  edgeSlider?.addEventListener('input', () => {
    const edgeSmooth = parseFloat(edgeSlider.value);
    if (edgeVal) edgeVal.textContent = edgeSmooth.toFixed(2);
    onDepthChange({ edgeSmooth });
  });

  const invertCheck = container.querySelector<HTMLInputElement>('#toggle-depth-invert');
  invertCheck?.addEventListener('change', () => {
    onDepthChange({ invert: invertCheck.checked });
  });
}
