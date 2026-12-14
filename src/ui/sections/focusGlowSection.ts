import type { BloomSettings, DofSettings } from '@/types';

export function renderFocusGlowSection(
  dof: DofSettings,
  bloom: BloomSettings,
  clickToFocus: boolean
): string {
  return `
        <!-- Section: Focus and glow -->
        <div class="settings-section" data-section="focus-glow">
          <h3 class="section-title">Focus and glow</h3>

          <span class="setting-subhead">Depth of field</span>

          <!-- DoF Amount Slider (0.0 to 0.7) -->
          <div class="setting-item">
            <div class="setting-label-row">
              <label for="slider-dof-amount">Amount</label>
              <span class="setting-value" id="val-dof-amount">${dof.amount.toFixed(2)}</span>
            </div>
            <input
              type="range"
              id="slider-dof-amount"
              min="0.0"
              max="0.7"
              step="0.02"
              value="${dof.amount}"
              class="range-slider"
            />
          </div>

          <!-- DoF Focus Slider (0.0 to 1.0) -->
          <div class="setting-item">
            <div class="setting-label-row">
              <label for="slider-dof-focus">Focus</label>
              <span class="setting-value" id="val-dof-focus">${dof.focus.toFixed(2)}</span>
            </div>
            <input
              type="range"
              id="slider-dof-focus"
              min="0.0"
              max="1.0"
              step="0.01"
              value="${dof.focus}"
              class="range-slider"
            />
          </div>

          <!-- DoF Range Slider (0.02 to 0.5) -->
          <div class="setting-item">
            <div class="setting-label-row">
              <label for="slider-dof-range">Range</label>
              <span class="setting-value" id="val-dof-range">${dof.range.toFixed(2)}</span>
            </div>
            <input
              type="range"
              id="slider-dof-range"
              min="0.02"
              max="0.5"
              step="0.01"
              value="${dof.range}"
              class="range-slider"
            />
          </div>

          <!-- Click to focus Toggle -->
          <div class="setting-item toggle-item">
            <div class="toggle-text">
              <label for="toggle-click-to-focus" class="toggle-label">Click to focus</label>
              <span class="toggle-description" id="desc-click-to-focus">Click or tap canvas to sample focus depth</span>
            </div>
            <label class="switch">
              <input type="checkbox" id="toggle-click-to-focus" aria-describedby="desc-click-to-focus" ${clickToFocus ? 'checked' : ''} />
              <span class="slider-switch"></span>
            </label>
          </div>

          <span class="setting-subhead">Glow</span>

          <!-- Enable glow Toggle -->
          <div class="setting-item toggle-item">
            <div class="toggle-text">
              <label for="toggle-bloom-enabled" class="toggle-label">Enable glow</label>
              <span class="toggle-description" id="desc-bloom-enabled">Half-resolution bloom on bright particles</span>
            </div>
            <label class="switch">
              <input type="checkbox" id="toggle-bloom-enabled" aria-describedby="desc-bloom-enabled" ${bloom.enabled ? 'checked' : ''} />
              <span class="slider-switch"></span>
            </label>
          </div>

          <!-- Bloom Strength Slider (0.0 to 0.9) -->
          <div class="setting-item">
            <div class="setting-label-row">
              <label for="slider-bloom-strength">Strength</label>
              <span class="setting-value" id="val-bloom-strength">${bloom.strength.toFixed(2)}</span>
            </div>
            <input
              type="range"
              id="slider-bloom-strength"
              min="0.0"
              max="0.9"
              step="0.05"
              value="${bloom.strength}"
              class="range-slider"
            />
          </div>

          <!-- Bloom Threshold Slider (0.4 to 0.95) -->
          <div class="setting-item">
            <div class="setting-label-row">
              <label for="slider-bloom-threshold">Threshold</label>
              <span class="setting-value" id="val-bloom-threshold">${bloom.threshold.toFixed(2)}</span>
            </div>
            <input
              type="range"
              id="slider-bloom-threshold"
              min="0.4"
              max="0.95"
              step="0.01"
              value="${bloom.threshold}"
              class="range-slider"
            />
          </div>
        </div>
  `;
}

export function syncFocusGlowSection(
  container: HTMLElement,
  dof: DofSettings,
  bloom: BloomSettings,
  clickToFocus: boolean
): void {
  const setSlider = (sliderSel: string, valSel: string, num: number) => {
    const slider = container.querySelector<HTMLInputElement>(sliderSel);
    const valEl = container.querySelector(valSel);
    if (slider) slider.value = String(num);
    if (valEl) valEl.textContent = num.toFixed(2);
  };

  setSlider('#slider-dof-amount', '#val-dof-amount', dof.amount);
  setSlider('#slider-dof-focus', '#val-dof-focus', dof.focus);
  setSlider('#slider-dof-range', '#val-dof-range', dof.range);
  setSlider('#slider-bloom-strength', '#val-bloom-strength', bloom.strength);
  setSlider('#slider-bloom-threshold', '#val-bloom-threshold', bloom.threshold);

  const clickFocusCheck = container.querySelector<HTMLInputElement>('#toggle-click-to-focus');
  if (clickFocusCheck) clickFocusCheck.checked = clickToFocus;

  const bloomCheck = container.querySelector<HTMLInputElement>('#toggle-bloom-enabled');
  if (bloomCheck) bloomCheck.checked = !!bloom.enabled;
}

export function bindFocusGlowSection(
  container: HTMLElement,
  onDofChange: (partial: Partial<DofSettings>) => void,
  onBloomChange: (partial: Partial<BloomSettings>) => void,
  onClickToFocusChange: (active: boolean) => void
): void {
  const bindSlider = (
    sliderSel: string,
    valSel: string,
    onChange: (val: number) => void
  ) => {
    const slider = container.querySelector<HTMLInputElement>(sliderSel);
    const valEl = container.querySelector(valSel);
    slider?.addEventListener('input', () => {
      const val = parseFloat(slider.value);
      if (valEl) valEl.textContent = val.toFixed(2);
      onChange(val);
    });
  };

  bindSlider('#slider-dof-amount', '#val-dof-amount', (amount) => onDofChange({ amount }));
  bindSlider('#slider-dof-focus', '#val-dof-focus', (focus) => onDofChange({ focus }));
  bindSlider('#slider-dof-range', '#val-dof-range', (range) => onDofChange({ range }));
  bindSlider('#slider-bloom-strength', '#val-bloom-strength', (strength) =>
    onBloomChange({ strength })
  );
  bindSlider('#slider-bloom-threshold', '#val-bloom-threshold', (threshold) =>
    onBloomChange({ threshold })
  );

  const clickFocusCheck = container.querySelector<HTMLInputElement>('#toggle-click-to-focus');
  clickFocusCheck?.addEventListener('change', () => {
    onClickToFocusChange(clickFocusCheck.checked);
  });

  const bloomCheck = container.querySelector<HTMLInputElement>('#toggle-bloom-enabled');
  bloomCheck?.addEventListener('change', () => {
    onBloomChange({ enabled: bloomCheck.checked });
  });
}
