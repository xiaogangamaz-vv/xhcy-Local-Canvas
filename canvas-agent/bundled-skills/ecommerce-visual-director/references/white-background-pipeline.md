# White-background path: turning a casual photo into a MAIN image

When slot 1 (MAIN) is blocked because the only photo has a background, props, text, or a hand in frame, there are three honest routes. Pick by evidence, not by convenience.

## Route comparison

| Route | What it does | Cost | Readiness ceiling | Use when |
|---|---|---|---|---|
| **A · Local matting** (`scripts/white_main.py`) | Removes background, keeps the photographed product pixels exactly | Free, ~15 s/image after the one-time 176 MB model download | `upload_candidate` after human review | One clear product, background differs from product, product not occluded |
| **B · Generative rebuild** (ImageGen / qwen_image) | Model redraws the product on white | 5–10 credits per image | **`concept_only`** only | Product is occluded, or background is inseparable; output is for concept/listing-mood review, never upload |
| **C · Reshoot** | New white-background photo | Time | `upload_candidate` | Everything else — always the cheapest reliable path |

**The rule that governs all three:** background removal is `real_asset_preserving_edit`. Generative rebuild is not. A rebuilt MAIN can look flawless and still be non-compliant, because the pixels no longer correspond to the sold unit. Never promote Route B above `concept_only` merely because it looks real.

## Decision order

1. **Is the product occluded?** Hand, prop, or crop cutting through the silhouette → Route A cannot fix it. Stop: reshoot or use Route B as concept only.
2. **Does the background share the product's dominant color?** Red product on red backdrop, white product on white sheet → matting will bleed. Try Route A with `--bbox` on a single item, expect `review`/`fail`, then reshoot.
3. **Is there only one product in frame?** Multiple items → matting returns multiple components. Either crop one item with `--bbox`, or shoot items individually.
4. **Is the product transparent, mirrored, or white-on-white?** Glossy glass, chrome, and white plastic lose edge definition. Route A often passes but leaves a grey rim; inspect at 200% and prefer a reshoot when the rim is visible at thumbnail size.
5. **Is the crop big enough?** A MAIN at 2000 px needs roughly 1000 px of real product pixels. Under that, upscaling turns edges to mush. The script reports `source_pixels` and `upscale_factor`; above 2× is a warning, above 3× is a hard fail. A tight crop from a poster almost never survives this gate.
6. Otherwise run Route A and read the verdict.

## Running Route A

```bash
python scripts/white_main.py \
  --input photo.jpg \
  --output out/main \
  --size 2000 \
  --share 0.85
```

Useful flags:

- `--bbox 120,80,900,1100` — crop one product out of a multi-item shot before matting.
- `--shadow` — adds a soft contact shadow. Off by default; some categories expect a grounded look, many do not. Decide per category, do not add it reflexively.
- `--no-matting` — faster, harder edges. Only for hard-edged opaque products on high-contrast backgrounds.
- `--model isnet-general-use` — alternative model; try only when `u2net` visibly fails on a clean single-product shot.

Outputs into `--output`: `main-white.jpg` (the deliverable), `cutout.png` (alpha, for compositing later), `white-main-report.json` (the verdict).

### Model cache

The `u2net` model is 176 MB and downloads once. Point it away from the system drive:

```bash
set U2NET_HOME=E:\path\to\.models
```

The script also probes a few known local locations, so an already-downloaded model is reused instead of fetched twice.

## Reading the verdict

| Verdict | Meaning | What to do |
|---|---|---|
| `pass` | Single clean subject, sane occupancy, no hard edge contact | Inspect at 200% and at thumbnail; then it may enter a plan as `upload_candidate` |
| `review` | Something is off but possibly usable | Read the reasons; fix by `--bbox`, crop, or reshoot |
| `fail` | Background survived, or nothing was found | Do not use. Reshoot or Route B as concept |

Report fields:

- `foreground_ratio` — share of the original frame kept. 25–65% is normal for a product. Above 75% means the background probably came along.
- `component_count` — separated blobs kept. A MAIN image must be 1.
- `semi_transparent_ratio` — share of soft alpha pixels. High values on glass/chrome mean the rim is unreliable.
- `touches_edge` — the subject runs into the frame edge; the original likely cropped the product.
- `source_pixels` — pixel size of the product after cropping, before scaling. This is the ceiling on final sharpness.
- `upscale_factor` — how much the product must be enlarged to fill the canvas. Above 2× softens; above 3× is unusable.
- `product_pixels_regenerated` — always `false` for this route. If a plan claims otherwise, the plan is wrong.

## Measured behaviour (2026-11-22, local)

| Input | Result | Why |
|---|---|---|
| Glass teapot on a wooden desk, soft evening light, 840×1149 | `pass`, 44.6% foreground, 1 component | Clear separation; glass, metal and tea colour preserved exactly |
| Six ornaments on a red poster with Cyrillic text and a gloved hand | `review`, 77.3% foreground, 2 components, touching edge | Red backdrop became foreground; text and hand kept |
| One ornament cropped out of that poster (140×271 px) | `fail`, upscale 6.3× | Source pixels too few; the result is visibly soft at 2000 px |

**Takeaways:**

1. Route A is strong on plain domestic photos and fails predictably on promotional posters. A poster is not a product photo — do not feed it to the matting route.
2. A tight crop rescued from a poster can pass the edge tests and still be worthless because of resolution. Sharpness is a gate, not a preference.
3. When the only asset is a poster, the honest answer is Route C (reshoot), not a bigger model.

## After a pass

Even a `pass` does not close the slot by itself. The plan still needs:

1. a verified `product_authority` source for the fact set (the cutout counts, the original photo must be the source);
2. human comparison of silhouette, controls, logo, colour, and any printed copy against the physical unit;
3. a statement in the plan that the image is `real_asset_preserving_edit`, not a rebuild.

Amazon still requires the final marketplace review. This path removes a blocker; it does not certify compliance.
