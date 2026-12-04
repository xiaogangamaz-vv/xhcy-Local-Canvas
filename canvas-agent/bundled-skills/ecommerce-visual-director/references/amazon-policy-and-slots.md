# Amazon policy and slot architecture

## Contents

- Policy evidence and freshness
- Listing MAIN working baseline
- Secondary Gallery architecture
- Basic and Premium A+ routing
- A+ content restrictions
- Category overrides

## Policy evidence and freshness

Treat marketplace rules as volatile platform facts, not permanent creative doctrine. Record the target locale, category, account/A+ eligibility, date checked, and exact official URLs in every production plan.

Sources checked 2026-09-03:

- Amazon Seller Central product image requirements: https://sellercentral.amazon.com/help/hub/reference/external/G1881
- Amazon A+ Content overview: https://sell.amazon.com/tools/a-content
- Amazon A+ Content design guide: https://sell.amazon.com/blog/a-plus-content-design-guide

Re-check Seller Central before upload. Category style guides, locale rules, technical limits, and account eligibility can override this reference. Internal slots below are production heuristics; Amazon does not mandate that secondary image 2 or 3 serve a particular purpose.

## Listing MAIN working baseline

Use exactly one `MAIN` slot at Listing position 1.

Unless the current category rule explicitly establishes an exception, the working baseline is:

- actual sellable product represented accurately;
- pure white background (`RGB 255,255,255`);
- product complete, clear, in focus, and large enough to identify;
- only included items whose presence and positive quantity are recorded in the separate included-item ledger and backed by reviewed packing/fact evidence;
- no promotional copy, price, discount, rating, marketplace badge, border, watermark, decorative graphic, or lifestyle scene;
- no invented rear view, ports, controls, packaging, or accessories.

Prefer a real packshot, product-preserving cleanup, or verified 3D render. A generative reconstruction may be useful for concept review, but its plan must be `concept_only` or `production_candidate` and carry `VISUAL_DRAFT_NOT_COMPLIANCE_VERIFIED`. It cannot be an `upload_candidate` merely because it looks realistic.

Do not promise compliance. Use `REQUIRES_FINAL_MARKETPLACE_REVIEW` for asset-preserving production candidates.

## Secondary Gallery architecture

Choose the smallest set that answers the buyer's actual uncertainties. Slot 1 is fixed; slots 2–8 are a default decision sequence, not a compulsory template.

| Slot | Default role | Buyer question | Typical evidence |
|---:|---|---|---|
| 1 | `MAIN` | What exactly is sold? | Verified product authority |
| 2 | `PRIMARY_VALUE` | Why should I care? | Strongest approved benefit |
| 3 | `FEATURE_MECHANISM` | Why or how does it work? | Visible feature, approved diagram, substantiated mechanism |
| 4 | `USABILITY_CONTROL` | Is it easy and appropriate to use? | Verified controls or steps |
| 5 | `LIFESTYLE` | How does it fit my context? | Truthful scale and plausible use |
| 6 | `SIZE_FIT_INSTALLATION` | Will it fit or install? | Approved dimensions and compatibility |
| 7 | `DETAIL_QUALITY_PACKAGE` | What are the details and included items? | Macro references and packing list |
| 8 | `DECISION_CLOSER` | What final uncertainty remains? | Verified specs, care, comparison within the brand, or another category-specific proof |

For fewer images, retain `MAIN`, then select secondary roles by buyer importance and available evidence. Do not create a weak or invented slot merely to reach a requested count; mark it `blocked` and identify the missing evidence.

Every Listing slot has one unique `message_key`. Avoid multiple variants of the same headline. Variation in scenery is not information architecture.

## Basic and Premium A+ routing

A+ is a collection of content modules, not a fixed number of exported long images.

Current Amazon-owned guidance checked 2026-09-03 states:

- Basic A+: up to 5 modules per ASIN;
- Premium A+: up to 7 modules per ASIN;
- Brand Story is a separate content type;
- Premium may offer larger imagery, video, hotspots, carousels, Q&A, and enhanced comparison formats, subject to eligibility and current templates.

If tier is unknown, ask or mark A+ planning blocked. Never infer Premium eligibility.

### Basic A+ default compression

| Module | Default role |
|---:|---|
| 1 | Product/brand value hero |
| 2 | Top approved benefits |
| 3 | Mechanism or product detail |
| 4 | Lifestyle plus usage |
| 5 | Specs/comparison/closing based on verified evidence |

### Premium A+ default sequence

| Module | Default role |
|---:|---|
| 1 | Value hero |
| 2 | Benefit scan |
| 3 | Technology or mechanism |
| 4 | Lifestyle/use cases |
| 5 | How to use, install, or control |
| 6 | Specs or within-brand comparison |
| 7 | Q&A, trust, or closing |

A+ must deepen the Gallery narrative:

- Gallery introduces `WHAT`.
- A+ may explain `WHY`, demonstrate `HOW`, or provide `PROOF`.
- Repeating the same claim, headline, composition, and depth is not acceptable deepening.

## A+ content restrictions

Before submission, re-check the current A+ rules. The current working baseline excludes unsupported or disallowed material such as:

- unsubstantiated awards, endorsements, bestseller, or top-rated claims;
- pricing, discounts, promotional or shipping details;
- warranty or guarantee copy in placements where current rules prohibit it;
- QR codes, external links, contact details, or directions away from Amazon;
- direct competitor references or copied competitor creative;
- assets without necessary rights;
- unreadable embedded text or layouts not reviewed on mobile and desktop.

Use Amazon's text fields when practical instead of baking dense copy into images. Preview both mobile and desktop variants before final submission.

## Category overrides

Reorder secondary roles only when buyer uncertainty and evidence justify it:

- Toys: operation, scale, age/safety evidence, durability evidence, and exact in-box contents.
- Consumer electronics: display/performance evidence, compatibility, ports, controls, stand/fit, and included cables.
- Home/outdoor: scale, placement, installation, power, weather/performance substantiation, and maintenance.
- Beauty, wellness, food, child-safety, or regulated products: claims and visual implications require heightened review; do not turn lifestyle imagery into an outcome promise.

Document the reason for every override in the plan.
