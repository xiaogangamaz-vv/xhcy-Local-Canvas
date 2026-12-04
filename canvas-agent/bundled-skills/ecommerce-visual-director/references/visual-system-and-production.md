# Visual system and production

## Contents

- Visual System Lock
- Message architecture
- Production modes
- Capability gate
- Prompt contract
- Generation and repair loop
- Visual QA

## Visual System Lock

Define one system before drafting individual images:

| Field | Lock |
|---|---|
| Product treatment | scale, camera family, shadow/reflection, retouching realism |
| Typography | headline family/style, body style, casing, hierarchy, maximum density |
| Palette | base, accent, background, contrast behavior |
| Layout | margins, grid, callout positions, product occupancy |
| Graphics | icon family, arrows, diagrams, cards, borders |
| Lifestyle | casting, environment, light, product scale, safety/context limits |
| Continuity | recurring elements and allowed variations |

Different scenes may vary, but they must look like one system. “Every image uses a different style for variety” is a failure, not a creative strategy.

## Message architecture

Each Listing slot receives one dominant purchase-decision objective and one unique `message_key`.

Use four depths:

- `WHAT`: identify feature or value.
- `WHY`: explain why it matters to the buyer.
- `HOW`: show operation, mechanism, setup, or use.
- `PROOF`: provide substantiated evidence, verified detail, or approved comparison.

Gallery normally introduces a message at `WHAT`. A+ may reuse the same key only at a deeper stage. Do not repeat the same headline, evidence, and visual structure across placements.

## Production modes

Choose a mode per slot:

| Mode | Use when | Readiness ceiling |
|---|---|---|
| `real_asset_preserving_edit` | Cleaning, background replacement, crop, color-neutral correction while retaining real product pixels | `upload_candidate` after review |
| `composite` | Placing a real cutout/verified render/approved label art into generated or designed context | `upload_candidate` after review |
| `full_generation` | Concept exploration where the model reconstructs product pixels | `production_candidate`; MAIN also requires `VISUAL_DRAFT_NOT_COMPLIANCE_VERIFIED` |
| `concept_only` | Planning without authoritative assets or executable tools | `concept_only` |

Prefer real product photography, verified 3D, or asset-preserving compositing for MAIN, exact labels, ports, packaging, dimensions, and included-item layouts.

If the user explicitly chooses full-screen GPT Image 2 direct generation, route to `image2-ecommerce-detail-pages` when installed. Respect that Skill's whole-screen regeneration behavior, but do not promote its output beyond the readiness ceiling above. Its inability to composite exact art is a material limitation, not a reason to relax Product Lock.

## Capability gate

Before execution, state which capability is actually available:

- Planning only: deliver a structurally validated plan and ready-only prompts; do not claim images exist.
- Image generation: generate only after the user has requested or approved generation and any cost-bearing action is authorized.
- Image editing/compositing: preserve the product authority and approved art; inspect the final pixels.
- No appropriate product-preserving path: stop at `concept_only` or `production_candidate`.

Never silently switch provider, model, API, browser service, or paid path. Never claim a tool was called when it was not.

## Prompt contract

Every `ready` slot or module must have a non-empty prompt identifying:

1. Placement and objective.
2. Exact source roles and which product surfaces they authorize.
3. Fixed product facts and included-item quantity.
4. Approved claim IDs and verbatim copy.
5. Composition, product occupancy, camera, lighting, palette, type, and graphics.
6. Continuity rules from the Visual System Lock.
7. Negative constraints tied to known drift risks.
8. Production mode and expected deliverable.

Do not copy the entire project brief into every prompt. Repeat only invariants needed to prevent cross-image drift.

## Generation and repair loop

For each ready item:

1. Generate or edit one deliverable.
2. Inspect it at full size and thumbnail/mobile scale.
3. Compare against the authoritative product view and exact copy.
4. Accept it, repair the failed dimension, or reject it.
5. Continue only after the current item preserves the locked system.

Sequential execution is the default when later images depend on accepted product treatment, casting, layout, or style. Parallel execution is acceptable only when dependencies are absent and the shared lock is already explicit.

Repair semantics must be honest:

- If the tool supports masked or local editing, preserve accepted pixels and repair the isolated defect.
- If the tool only supports full-screen generation, request a complete replacement and call it regeneration, not local repair.
- If exact text/logo repeatedly fails, use approved compositing or stop at a non-final concept; do not keep drawing fake text.

## Visual QA

Reject or block when any of these fail:

- wrong SKU, variant, color, quantity, silhouette, ports, controls, packaging, or included item;
- invented or garbled logo, label, certification, measurement, UI, or copy;
- unsupported explicit or implied claim;
- MAIN contains prohibited overlays or reconstructed product pixels presented as upload-ready;
- repeated `message_key` without deeper information;
- typography, palette, icon, grid, lighting, or retouching drift;
- unrealistic material, excessive plastic appearance, misleading product scale, or unsafe usage;
- inaccessible text at mobile size, crop collisions, or missing desktop/mobile preview;
- unlicensed third-party creative, competitor trade dress, or unauthorized person/property.

Record pass/fail and residual risk for every accepted item. “Looks good” is not evidence of product accuracy, compliance, or rights approval.
