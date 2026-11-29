# Look Render Test Results

Rendered at `960x460` via `renderOffline` across 3 synthetic scenes (`bright`, `dark`, `high_contrast`).

- **Additive looks** (`Ink`, `Dust`, `Ember`, `Neon`, `Ghost`): mean luma `0.06–0.50`, near-white (`>= 0.97`) `< 6%`, near-black (`<= 0.05`) `> 25%`.
- **Paper** (`ON_WHITE`): non-white (`any channel < 0.95`) `5–60%`.

| Look | Image | Palette | Mean Luma | Near-White (%) | Near-Black (%) | Non-White (%) | Result | Notes |
| --- | --- | --- | ---: | ---: | ---: | ---: | --- | --- |
| Ink | bright | TRUE | 0.182 | 4.05% | 45.6% | 95.8% | PASS | OK |
| Dust | bright | TRUE | 0.187 | 3.43% | 43.3% | 96.5% | PASS | OK |
| Ember | bright | TRUE | 0.155 | 0.22% | 44.4% | 99.7% | PASS | OK |
| Neon | bright | TRUE | 0.235 | 5.23% | 41.2% | 94.7% | PASS | OK |
| Ghost | bright | TRUE | 0.153 | 3.09% | 52.6% | 96.8% | PASS | OK |
| Paper | bright | ON_WHITE | 0.718 | 57.14% | 0.0% | 42.4% | PASS | OK |
| Ink | dark | TRUE | 0.117 | 5.22% | 80.5% | 94.7% | PASS | OK |
| Dust | dark | TRUE | 0.124 | 4.94% | 76.0% | 95.0% | PASS | OK |
| Ember | dark | TRUE | 0.106 | 1.53% | 74.0% | 98.4% | PASS | OK |
| Neon | dark | TRUE | 0.140 | 4.75% | 58.0% | 95.2% | PASS | OK |
| Ghost | dark | TRUE | 0.108 | 3.71% | 75.5% | 96.2% | PASS | OK |
| Paper | dark | ON_WHITE | 0.708 | 61.41% | 0.0% | 38.2% | PASS | OK |
| Ink | high_contrast | TRUE | 0.101 | 5.71% | 88.0% | 94.2% | PASS | OK |
| Dust | high_contrast | TRUE | 0.108 | 5.21% | 80.6% | 94.7% | PASS | OK |
| Ember | high_contrast | TRUE | 0.093 | 1.19% | 78.6% | 98.8% | PASS | OK |
| Neon | high_contrast | TRUE | 0.114 | 5.44% | 59.7% | 94.5% | PASS | OK |
| Ghost | high_contrast | TRUE | 0.097 | 3.90% | 79.2% | 96.0% | PASS | OK |
| Paper | high_contrast | ON_WHITE | 0.704 | 61.69% | 0.0% | 37.9% | PASS | OK |
