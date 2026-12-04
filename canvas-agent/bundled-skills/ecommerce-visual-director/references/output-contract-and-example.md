# Output contract and example

## Contents

- Human-readable delivery order
- Plan JSON contract
- Status and readiness rules
- Representative example
- Validation

## Human-readable delivery order

Deliver the decision before the detail:

1. Overall readiness and compliance label.
2. Blocked facts, claims, slots, and required evidence.
3. Source map and Product Lock exceptions.
4. Listing slot table.
5. A+ module table when requested.
6. Visual System Lock.
7. Prompts for `ready` items only.
8. Validator result and remaining human reviews.

Do not make the user inspect prompts to discover whether an item is blocked.

## Plan JSON contract

Use `schema_version: "1.0"`. The validator requires these top-level fields:

| Field | Required content |
|---|---|
| `marketplace` | `name`, `locale`, `policy_checked_at`, official `policy_source_urls` |
| `readiness` | `concept_only`, `production_candidate`, or `upload_candidate` |
| `compliance_label` | `VISUAL_DRAFT_NOT_COMPLIANCE_VERIFIED` or `REQUIRES_FINAL_MARKETPLACE_REVIEW` |
| `source_assets` | Unique IDs, enumerated roles, review status, labels, and locators |
| `product_truth` | Source-linked fact records and statuses |
| `included_items` | Separately verified item names, positive quantities, and packing/fact evidence |
| `claim_ledger` | Exact copy, approval status, sources, and allowed placements |
| `visual_system` | Palette, type style, graphic language, retouching |
| `listing` | Requested count and numbered slots |
| `a_plus` | Tier and numbered modules |
| `open_questions` | Missing decisions or evidence |

Each Listing slot includes:

- `number`, `role`, `status`;
- unique `message_key` and `message_stage`;
- `production_mode`;
- `text_elements`, `badges`, `claim_ids`, `fact_ids`, `included_item_ids`;
- `prompt`, required for `ready` and exactly empty otherwise;
- for non-ready items: `objective`, `visual_idea`, `blocked_reason`, and `unlock_condition`.

Each A+ module includes the common identity, status, message, `production_mode`, claim/fact/included-item references, and prompt fields. Every ready item cites at least one verified fact; a ready MAIN must trace through one of those facts to reviewed `product_authority`. Non-ready modules use the same four short, single-line direction fields without execution language. Unknown item fields are rejected so an executable prompt cannot hide behind an alias.

## Status and readiness rules

| State | Meaning | Production prompt |
|---|---|---|
| `ready` | Every used fact and claim is verified/approved | Non-empty; required for execution |
| `draft` | Short direction is useful but not evidence-complete | Exactly empty; four direction fields required |
| `blocked` | Current evidence cannot truthfully support the objective | Exactly empty; four direction fields required |

A `concept_only` plan contains no `ready` item and uses `VISUAL_DRAFT_NOT_COMPLIANCE_VERIFIED`. An `upload_candidate` contains only ready items, uses `REQUIRES_FINAL_MARKETPLACE_REVIEW`, and contains no `full_generation` item. It remains subject to final product, rights, copy, category, locale, and marketplace review.

`verified` is a recorded human evidence decision, not a truth claim made by the script. Structural validation never replaces source inspection.

## Representative example

This small example demonstrates a valid MAIN, a ready benefit image, and a blocked in-box image. It intentionally does not stretch to eight images when package evidence is missing.

```json
{
  "schema_version": "1.0",
  "marketplace": {
    "name": "Amazon",
    "locale": "US",
    "policy_checked_at": "2026-09-03",
    "policy_source_urls": [
      "https://sellercentral.amazon.com/help/hub/reference/external/G1881",
      "https://sell.amazon.com/blog/a-plus-content-design-guide"
    ]
  },
  "readiness": "production_candidate",
  "compliance_label": "REQUIRES_FINAL_MARKETPLACE_REVIEW",
  "source_assets": [
    {
      "id": "asset-product-front",
      "role": "product_authority",
      "verified": true,
      "label": "Approved front product photograph",
      "locator": "asset://product-front"
    },
    {
      "id": "asset-spec-sheet",
      "role": "fact_authority",
      "verified": true,
      "label": "Approved feature sheet",
      "locator": "document://approved-feature-sheet-v1"
    }
  ],
  "product_truth": [
    {
      "id": "fact-product-identity",
      "field": "product_identity",
      "value": "Remote-control EPP toy airplane",
      "status": "verified",
      "source_ids": ["asset-product-front"]
    },
    {
      "id": "fact-controls",
      "field": "control_modes",
      "value": "Forward/back, ascent/descent, left/right, headless mode, three speed modes",
      "status": "verified",
      "source_ids": ["asset-spec-sheet"]
    },
    {
      "id": "fact-package-battery",
      "field": "included_battery_quantity",
      "value": "unknown",
      "status": "unverified",
      "source_ids": []
    }
  ],
  "included_items": [],
  "claim_ledger": [
    {
      "id": "claim-control-modes",
      "text": "Multiple ways to control every flight",
      "status": "approved",
      "source_ids": ["asset-spec-sheet"],
      "allowed_placements": ["listing", "a_plus"]
    },
    {
      "id": "claim-drop-test",
      "text": "Survives more than 80 drops",
      "status": "pending",
      "source_ids": [],
      "allowed_placements": []
    }
  ],
  "visual_system": {
    "palette": ["deep-navy", "electric-cyan", "warm-orange"],
    "type_style": "bold geometric headline with neutral sans-serif body",
    "graphic_language": "clean flight paths and restrained control diagrams",
    "retouching": "realistic EPP texture and natural outdoor light"
  },
  "listing": {
    "requested_count": 3,
    "slots": [
      {
        "number": 1,
        "role": "MAIN",
        "status": "ready",
        "message_key": "product-identity",
        "message_stage": "WHAT",
        "production_mode": "real_asset_preserving_edit",
        "text_elements": [],
        "badges": [],
        "claim_ids": [],
        "fact_ids": ["fact-product-identity"],
        "included_item_ids": [],
        "prompt": "Preserve the approved product pixels; isolate the exact airplane on pure white with a natural contact shadow. Add no text, badge, accessory, or reconstructed product detail."
      },
      {
        "number": 2,
        "role": "PRIMARY_VALUE",
        "status": "ready",
        "message_key": "control-modes",
        "message_stage": "WHAT",
        "production_mode": "composite",
      "text_elements": ["Multiple ways to control every flight"],
        "badges": [],
        "claim_ids": ["claim-control-modes"],
        "fact_ids": ["fact-product-identity", "fact-controls"],
        "included_item_ids": [],
        "prompt": "Composite the approved airplane asset into an original open-sky scene. Use the locked navy/cyan/orange system and restrained direction arrows. Preserve exact geometry and show only approved control modes."
      },
      {
        "number": 3,
        "role": "DETAIL_QUALITY_PACKAGE",
        "status": "blocked",
        "message_key": "package-contents",
        "message_stage": "WHAT",
        "production_mode": "concept_only",
        "text_elements": [],
        "badges": [],
        "claim_ids": [],
        "fact_ids": ["fact-product-identity"],
        "included_item_ids": [],
        "prompt": "",
        "objective": "Show exactly what arrives in the box.",
        "visual_idea": "A simple inventory arrangement after packing evidence is approved.",
        "blocked_reason": "Battery quantity and complete packing list are not verified.",
        "unlock_condition": "Provide an approved packing list and a photograph of every included item and quantity."
      }
    ]
  },
  "a_plus": {
    "tier": "none",
    "modules": []
  },
  "open_questions": [
    "Provide the approved packing list and a photograph showing every included item and quantity."
  ]
}
```

## Validation

Save the plan as UTF-8 JSON and run from the Skill folder:

```text
python scripts/validate_amazon_plan.py path/to/plan.json
```

Success prints `STRUCTURALLY_VALID_REQUIRES_HUMAN_EVIDENCE_REVIEW`. Failure prints every detected boundary violation and exits non-zero. Fix the plan rather than bypassing the validator, then inspect the actual evidence and rendered assets before marketplace use.
