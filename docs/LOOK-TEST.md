# Look Render Test Results

Rendered at `960x460` via `renderOffline` across 3 synthetic scenes (`bright`, `dark`, `high_contrast`).

- **Additive looks** (`Ink`, `Dust`, `Ember`, `Neon`, `Ghost`): mean luma `0.06–0.50`, near-white (`>= 0.97`) `< 6%`, near-black (`<= 0.05`) `> 25%`.
- **Paper** (`ON_WHITE`): non-white (`any channel < 0.95`) `5–60%`.

| Look | Image | Palette | Mean Luma | Near-White (%) | Near-Black (%) | Non-White (%) | Result | Notes |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| Ink | bright | TRUE | 0.182 | 4.05% | 45.6% | 95.8% | PASS | OK |
| Dust | bright | TRUE | 0.187 | 3.42% | 43.3% | 96.5% | PASS | OK |
| Ember | bright | TRUE | 0.155 | 0.24% | 44.5% | 99.7% | PASS | OK |
| Neon | bright | TRUE | 0.235 | 5.23% | 41.3% | 94.7% | PASS | OK |
| Ghost | bright | TRUE | 0.153 | 3.08% | 52.6% | 96.8% | PASS | OK |
| Paper | bright | ON_WHITE | 0.718 | 57.10% | 0.0% | 42.4% | PASS | OK |
| Ink | dark | TRUE | 0.117 | 5.22% | 80.5% | 94.7% | PASS | OK |
| Dust | dark | TRUE | 0.123 | 4.93% | 75.9% | 95.0% | PASS | OK |
| Ember | dark | TRUE | 0.106 | 1.54% | 73.9% | 98.4% | PASS | OK |
| Neon | dark | TRUE | 0.140 | 4.71% | 57.9% | 95.2% | PASS | OK |
| Ghost | dark | TRUE | 0.109 | 3.74% | 75.5% | 96.2% | PASS | OK |
| Paper | dark | ON_WHITE | 0.708 | 61.40% | 0.0% | 38.2% | PASS | OK |
| Ink | high_contrast | TRUE | 0.101 | 5.73% | 88.0% | 94.2% | PASS | OK |
| Dust | high_contrast | TRUE | 0.108 | 5.22% | 80.6% | 94.7% | PASS | OK |
| Ember | high_contrast | TRUE | 0.093 | 1.19% | 78.5% | 98.8% | PASS | OK |
| Neon | high_contrast | TRUE | 0.114 | 5.41% | 59.7% | 94.5% | PASS | OK |
| Ghost | high_contrast | TRUE | 0.097 | 3.89% | 79.3% | 96.0% | PASS | OK |
| Paper | high_contrast | ON_WHITE | 0.703 | 61.60% | 0.0% | 38.0% | PASS | OK |
