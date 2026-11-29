import type { GradeSettings } from '@/types';

const DEFAULT_GRADE: GradeSettings = {
  mix: 0,
  a: '#050506',
  b: '#808080',
  c: '#ffffff',
};

function resolveGrade(grade?: GradeSettings): GradeSettings {
  return {
    mix: grade?.mix ?? DEFAULT_GRADE.mix,
    a: grade?.a ?? DEFAULT_GRADE.a,
    b: grade?.b ?? DEFAULT_GRADE.b,
    c: grade?.c ?? DEFAULT_GRADE.c,
  };
}

export function renderGradeSection(grade?: GradeSettings): string {
  const g = resolveGrade(grade);
  return `
        <!-- Section: Colour grade -->
        <div class="settings-section" data-section="colour-grade">
          <h3 class="section-title">Colour grade</h3>

          <!-- Grade Mix Slider (0.0 to 1.0) -->
          <div class="setting-item">
            <div class="setting-label-row">
              <label for="slider-grade-mix">Mix</label>
              <span class="setting-value" id="val-grade-mix">${g.mix.toFixed(2)}</span>
            </div>
            <input
              type="range"
              id="slider-grade-mix"
              min="0.0"
              max="1.0"
              step="0.01"
              value="${g.mix}"
              class="range-slider"
            />
          </div>

          <!-- Three-stop Gradient Colours -->
          <div class="setting-item">
            <span class="setting-subhead">Tone stops</span>
            <div class="grade-color-grid">
              <label class="grade-color-stop" for="color-grade-a">
                <span class="grade-color-label">Shadow</span>
                <input
                  type="color"
                  id="color-grade-a"
                  value="${g.a}"
                  class="grade-color-input"
                />
              </label>
              <label class="grade-color-stop" for="color-grade-b">
                <span class="grade-color-label">Mid</span>
                <input
                  type="color"
                  id="color-grade-b"
                  value="${g.b}"
                  class="grade-color-input"
                />
              </label>
              <label class="grade-color-stop" for="color-grade-c">
                <span class="grade-color-label">Highlight</span>
                <input
                  type="color"
                  id="color-grade-c"
                  value="${g.c}"
                  class="grade-color-input"
                />
              </label>
            </div>
          </div>
        </div>
  `;
}

export function syncGradeSection(container: HTMLElement, grade?: GradeSettings): void {
  const g = resolveGrade(grade);
  const slider = container.querySelector<HTMLInputElement>('#slider-grade-mix');
  const valEl = container.querySelector('#val-grade-mix');
  if (slider) slider.value = String(g.mix);
  if (valEl) valEl.textContent = g.mix.toFixed(2);

  const inputA = container.querySelector<HTMLInputElement>('#color-grade-a');
  const inputB = container.querySelector<HTMLInputElement>('#color-grade-b');
  const inputC = container.querySelector<HTMLInputElement>('#color-grade-c');
  if (inputA) inputA.value = g.a;
  if (inputB) inputB.value = g.b;
  if (inputC) inputC.value = g.c;
}

export function bindGradeSection(
  container: HTMLElement,
  onGradeChange: (partial: Partial<GradeSettings>) => void
): void {
  const slider = container.querySelector<HTMLInputElement>('#slider-grade-mix');
  const valEl = container.querySelector('#val-grade-mix');
  slider?.addEventListener('input', () => {
    const mix = parseFloat(slider.value);
    if (valEl) valEl.textContent = mix.toFixed(2);
    onGradeChange({ mix });
  });

  const bindColor = (sel: string, key: 'a' | 'b' | 'c') => {
    const input = container.querySelector<HTMLInputElement>(sel);
    input?.addEventListener('input', () => {
      onGradeChange({ [key]: input.value });
    });
  };

  bindColor('#color-grade-a', 'a');
  bindColor('#color-grade-b', 'b');
  bindColor('#color-grade-c', 'c');
}
