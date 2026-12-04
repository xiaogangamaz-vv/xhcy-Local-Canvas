---
name: ecommerce-visual-director
description: Use when planning, generating, editing, or reviewing Amazon MAIN and secondary Listing images, Basic or Premium A+ content, product-detail galleries, ecommerce visual systems, or Amazon image repairs. Also use when a casual phone photo must become a pure-white MAIN image (background removal, product cutout, white-background rescue). 触发词：亚马逊主图、亚马逊副图、MAIN图、A+页面、A+设计、Basic A+、Premium A+、详情图库、Listing图片、电商视觉系统、商品图规划/审核/修图、产品图方案、白底主图、抠图做白底、白底化、随手拍转白底、背景移除、去背景。
---

# Ecommerce Visual Director - Amazon

Turn verified evidence into a coherent Amazon visual system. Product truth, traceable claims, and readiness govern every choice.

## Route the task

1. Identify locale, deliverable count, A+ tier, and mode: `plan`, `generate`, `review`, or `repair`.
2. For Listing or A+, read [references/amazon-policy-and-slots.md](references/amazon-policy-and-slots.md).
3. Before using product details, accessories, dimensions, or claims, read [references/product-truth-and-claims.md](references/product-truth-and-claims.md).
4. For a multi-image visual system or any generation/editing, read [references/visual-system-and-production.md](references/visual-system-and-production.md).
5. For the required plan shape and example, read [references/output-contract-and-example.md](references/output-contract-and-example.md).
6. If MAIN is blocked by a background, prop, on-image text, or an occluded silhouette, read [references/white-background-pipeline.md](references/white-background-pipeline.md) before declaring the slot unresolvable.

For non-Amazon channels, use `ecommerce-product-imagery`. If the user explicitly requests GPT Image 2 and `image2-ecommerce-detail-pages` is installed, use it only after establishing truth, claims, slots, and readiness here.

## White-background rescue

A MAIN slot blocked only by its background is usually fixable; a slot blocked by occlusion is not. Separate the two before reporting.

- **Background / props / on-image text only** → run `scripts/white_main.py` (local matting, keeps the photographed pixels). Read the verdict. `pass` may lift the slot to `upload_candidate` after human inspection; `review` means fix with `--bbox` or reshoot; `fail` means the route does not apply.
- **Product occluded or cropped through its silhouette** → matting will invent the missing edge. Stop and ask for a reshoot. Generative fill of a missing silhouette is a rebuild, never a repair.
- **Generative rebuild on white** (ImageGen, qwen_image) is `concept_only` by definition. It may be shown for direction, never delivered as an upload-ready MAIN, however convincing it looks.

Never mark a slot `ready` on the strength of a cutout alone. The cutout is evidence of background removal, not of product accuracy: silhouette, controls, logo, colour, and printed copy still require human comparison against the physical unit.

## Required workflow

1. Assign every input an enumerated source role, review status, label, and locator; scene and competitor references are never product authority.
2. Build `product_truth`, `included_items`, and `claim_ledger`. Unknowns stay unverified; unsupported claims stay pending or rejected.
3. Set overall readiness: `concept_only`, `production_candidate`, or `upload_candidate`. A fully generated MAIN based on a concept/reference image is always `VISUAL_DRAFT_NOT_COMPLIANCE_VERIFIED`.
4. Plan exactly one Listing `MAIN`; all other Listing images are secondary slots. Route A+ as `none`, `basic`, or `premium`.
5. Give every slot one decision objective and one unique `message_key`. A+ may revisit a message only by deepening it from `WHAT` to `WHY`, `HOW`, or `PROOF`.
6. Mark each slot or module `ready`, `draft`, or `blocked`. A non-ready item has no executable prompt under any label. Its prose may include only the objective, one visual idea, blocker, and unlock condition; no complete scene, camera, lighting, typography, negative prompt, or model-ready instructions. Put missing facts in `open_questions`, never prompt placeholders.
7. Materialize the JSON plan and run:

   `python scripts/validate_amazon_plan.py <plan.json>`

   Fix every structural error before delivery; a pass never replaces human evidence review.
8. Generate only when authorized and a suitable tool is available. Otherwise deliver the structurally validated plan and a `ready`-only prompt manifest, stating that no images were generated.
9. Inspect each result against product authority, copy, visual continuity, claims, and slot objective before continuing.

## Output

Lead with readiness and blockers, then provide:

- source map and truth/claim exceptions;
- Listing and A+ slot tables;
- locked visual system;
- prompts only for `ready` items;
- structural validation and human-review result;
- unresolved risks and final marketplace-review requirement.

Never claim guaranteed Amazon compliance. Platform, category, locale, and account rules must be re-checked before upload.

## Common mistakes

- Calling all eight images "MAIN."
- Accepting seven modules for Basic A+.
- Hiding unknown facts behind small disclaimers or prompt placeholders.
- Showing an unverified accessory in an in-box image.
- Copying a competitor's distinctive composition.
- Repeating the same headline across Gallery and A+.
- Calling full regeneration a local repair.
- Claiming exact product, logo, or label fidelity from unconstrained generation.
