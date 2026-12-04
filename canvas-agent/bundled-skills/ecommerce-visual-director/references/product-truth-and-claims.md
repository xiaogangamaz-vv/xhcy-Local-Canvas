# Product truth, asset authority, and claims

## Contents

- Source roles
- Product truth table
- Included-item ledger
- Product Lock
- Claim Ledger
- Missing and conflicting evidence
- Competitor references and rights

## Source roles

Assign every input exactly one enumerated primary role. Record a human-readable `label`, resolvable `locator`, and whether the source was actually reviewed. A source may support several facts, but its authority must be explicit.

| Role | Can establish | Cannot establish |
|---|---|---|
| `product_authority` | Visible identity, silhouette, proportions, color, controls, ports, material appearance | Hidden features or package contents not shown |
| `fact_authority` | Approved specifications, dimensions, behavior, compatibility, measured claims | Visual identity unless accompanied by product evidence |
| `packaging_authority` | Package design, quantity, included items | Performance not documented there |
| `brand_authority` | Approved logo, type, palette, copy tone | Product features or certification |
| `scene_reference` | Lighting, mood, environment | Product geometry, included items, claims |
| `layout_reference` | Abstract hierarchy and density | Copyable composition, trade dress, product truth |

Supplier statements, competitor listings, AI concept images, and common category assumptions are not verified fact authority by themselves.

The validator checks structure and recorded authority; it cannot determine whether a file is genuine or its content is true. A human must inspect every source marked `verified`.

## Product truth table

Represent each fact with:

- unique `id`;
- precise field and value;
- status: `verified`, `unverified`, or `conflicting`;
- one or more source IDs when verified.

Verified means the cited source is appropriate for that fact—not merely that a file exists. If two sources disagree, mark the fact `conflicting`, state both sources, and block dependent production.

Unknown facts stay unknown. Do not estimate dimensions, infer port types, turn a visible loose accessory into confirmed package content, or treat a competitor's specification as this SKU's specification.

## Included-item ledger

Do not use ordinary product facts as package-content evidence. Record each proposed included item separately with `id`, `item_name`, positive integer `quantity`, status, and source IDs. A verified included item must cite reviewed `packaging_authority` or `fact_authority` evidence such as an approved packing list. Listing and A+ `included_item_ids` may reference only these records.

## Product Lock

Lock the attributes that make the sellable SKU identifiable:

- model, SKU, ASIN/variant, color, finish, and quantity;
- silhouette, dimensions, proportions, front/back/side geometry;
- controls, display, ports, seams, vents, wheels, propellers, fasteners, and distinctive details;
- logo, label position, readable packaging, pattern, and artwork;
- included items, packaging version, and accessory count;
- approved usage states and assembly.

For each planned view, map the source that actually shows the required surface. Every ready item cites a verified fact, and a ready MAIN must trace one cited fact to reviewed `product_authority`. A front photograph does not authorize a rear view. If the authoritative view is missing, the slot is `blocked`.

Use product-preserving masks, real cutouts, approved label art, or verified 3D assets when exact identity matters. Do not rely on unconstrained generation for exact logo, label, ports, or packaging.

## Claim Ledger

Every explicit or implied buyer-facing claim gets a ledger record:

| Field | Meaning |
|---|---|
| `id` | Stable reference used by slots/modules |
| `text` | Exact proposed claim |
| `status` | `approved`, `pending`, or `rejected` |
| `source_ids` | Evidence or approval sources |
| `allowed_placements` | `listing`, `a_plus`, or both |

Only `approved` claims with verified `product_authority`, `fact_authority`, or `packaging_authority` evidence may appear in a `ready` item. `brand_authority` may approve wording and tone but cannot substantiate a feature, performance, certification, or other factual claim by itself. Treat numbers, comparative language, safety, durability, weather resistance, runtime, charging, performance outcomes, certifications, pricing, awards, reviews, guarantees, and included quantities as claims or product facts requiring evidence.

Every buyer-facing `text_elements` or badge string must exactly match approved claim-ledger copy referenced by that item. The prompt must not introduce additional claims; review this semantically because a structural validator cannot prove prompt meaning.

The following are not substantiation:

- “competitors say it”;
- “the supplier said it on a call” without an approved record;
- “it is normal for this category”;
- an AI-generated diagram;
- a disclaimer in tiny type;
- changing an absolute claim into a visually implied promise.

For regulated, health, safety, environmental, child-related, comparative, testimonial, or endorsement claims, request the appropriate brand/compliance/legal approval. Do not provide legal advice.

## Missing and conflicting evidence

Use state rather than placeholders to control production:

- `ready`: all used facts and claims are verified/approved; a production prompt is allowed.
- `draft`: creative direction is useful, but evidence or approval is incomplete; no image-generation prompt.
- `blocked`: the objective cannot be truthfully represented with current assets; no image-generation prompt.

For `draft` or `blocked`, provide exactly four short, single-line strings: objective, one visual idea, blocker, and unlock condition. They must not contain a complete scene, rendering command, camera/lighting setup, typography, negative prompt, production mode, or other model-ready instructions. Do not evade the boundary by adding an unknown field or renaming an executable prompt a "concept," "conditional," "example," or "creative direction" prompt.

Put missing facts in `open_questions`. Do not place `[VERIFY SIZE]`, `[ADD ACCESSORY]`, generic manuals, fake labels, or other placeholders inside a prompt. Small disclaimers do not turn an unverified depiction into a safe depiction.

An `upload_candidate` may contain only `ready` items. It still requires final marketplace, product, rights, and copy review.

## Competitor references and rights

Extract non-exclusive category grammar—such as information density, dark technical mood, or broad card hierarchy—without copying distinctive composition, trade dress, icons, artwork, screenshots, characters, copy, or branded UI.

Track licenses, ownership, model/property releases, and AI provenance when commercial delivery requires them. Do not introduce marketplace badges, third-party logos, copyrighted game imagery, certification marks, or endorsements without authority.
