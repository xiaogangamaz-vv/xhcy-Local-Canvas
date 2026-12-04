import copy
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


SKILL_ROOT = Path(__file__).resolve().parents[1]
VALIDATOR = SKILL_ROOT / "scripts" / "validate_amazon_plan.py"


def base_plan():
    return {
        "schema_version": "1.0",
        "marketplace": {
            "name": "Amazon",
            "locale": "US",
            "policy_checked_at": "2026-09-03",
            "policy_source_urls": [
                "https://sellercentral.amazon.com/help/hub/reference/external/G1881",
                "https://sell.amazon.com/blog/a-plus-content-design-guide",
            ],
        },
        "readiness": "production_candidate",
        "compliance_label": "REQUIRES_FINAL_MARKETPLACE_REVIEW",
        "source_assets": [
            {
                "id": "asset-product-front",
                "role": "product_authority",
                "verified": True,
                "label": "Approved front product photograph",
                "locator": "asset://product-front",
            },
            {
                "id": "asset-spec-sheet",
                "role": "fact_authority",
                "verified": True,
                "label": "Approved model specification sheet",
                "locator": "document://approved-spec-sheet-v1",
            },
        ],
        "product_truth": [
            {
                "id": "fact-product-identity",
                "field": "product_identity",
                "value": "27-inch gaming monitor",
                "status": "verified",
                "source_ids": ["asset-product-front"],
            },
            {
                "id": "fact-qhd",
                "field": "native_resolution",
                "value": "2560 x 1440",
                "status": "verified",
                "source_ids": ["asset-spec-sheet"],
            },
            {
                "id": "fact-remote",
                "field": "included_remote_control",
                "value": "unknown",
                "status": "unverified",
                "source_ids": [],
            },
        ],
        "included_items": [
            {
                "id": "included-remote",
                "item_name": "Remote control",
                "quantity": None,
                "status": "unverified",
                "source_ids": [],
            }
        ],
        "claim_ledger": [
            {
                "id": "claim-qhd",
                "text": "QHD 2560 x 1440",
                "status": "approved",
                "source_ids": ["asset-spec-sheet"],
                "allowed_placements": ["listing", "a_plus"],
            }
        ],
        "visual_system": {
            "palette": ["graphite", "electric-blue"],
            "type_style": "modern sans serif",
            "graphic_language": "restrained technical editorial",
            "retouching": "realistic commercial product photography",
        },
        "listing": {
            "requested_count": 2,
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
                    "prompt": "Preserve the verified product on a pure white background.",
                },
                {
                    "number": 2,
                    "role": "PRIMARY_VALUE",
                    "status": "ready",
                    "message_key": "qhd-resolution",
                    "message_stage": "WHAT",
                    "production_mode": "composite",
                    "text_elements": ["QHD 2560 x 1440"],
                    "badges": [],
                    "claim_ids": ["claim-qhd"],
                    "fact_ids": ["fact-product-identity", "fact-qhd"],
                    "included_item_ids": [],
                    "prompt": "Use the verified monitor asset and approved QHD claim.",
                },
            ],
        },
        "a_plus": {
            "tier": "basic",
            "modules": [
                {
                    "number": 1,
                    "role": "PRODUCT_HERO",
                    "status": "ready",
                    "message_key": "qhd-resolution",
                    "message_stage": "WHY",
                    "production_mode": "composite",
                    "claim_ids": ["claim-qhd"],
                    "fact_ids": ["fact-product-identity", "fact-qhd"],
                    "included_item_ids": [],
                    "prompt": "Use the verified monitor asset and approved QHD claim.",
                }
            ],
        },
        "open_questions": [],
    }


class ValidateAmazonPlanTests(unittest.TestCase):
    def run_validator(self, plan):
        self.assertTrue(
            VALIDATOR.exists(),
            "Expected validator implementation at scripts/validate_amazon_plan.py",
        )
        with tempfile.TemporaryDirectory() as temp_dir:
            plan_path = Path(temp_dir) / "plan.json"
            plan_path.write_text(json.dumps(plan), encoding="utf-8")
            return subprocess.run(
                [sys.executable, str(VALIDATOR), str(plan_path)],
                capture_output=True,
                text=True,
                encoding="utf-8",
                errors="replace",
                check=False,
            )

    def assert_invalid(self, plan, expected_fragment):
        result = self.run_validator(plan)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertIn(expected_fragment, result.stderr + result.stdout)

    def test_accepts_a_traceable_basic_plan(self):
        result = self.run_validator(base_plan())
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("STRUCTURALLY_VALID_REQUIRES_HUMAN_EVIDENCE_REVIEW", result.stdout)

    def test_rejects_seven_modules_for_basic_a_plus(self):
        plan = base_plan()
        plan["a_plus"]["modules"] = [
            {
                "number": number,
                "role": f"MODULE_{number}",
                "status": "ready",
                "message_key": f"module-{number}",
                "message_stage": "WHY",
                "production_mode": "composite",
                "claim_ids": [],
                "fact_ids": ["fact-product-identity"],
                "included_item_ids": [],
                "prompt": f"Create approved Basic A+ module {number}.",
            }
            for number in range(1, 8)
        ]
        self.assert_invalid(plan, "Basic A+")

    def test_rejects_text_and_badges_on_main(self):
        plan = base_plan()
        main = plan["listing"]["slots"][0]
        main["text_elements"] = ["50% OFF"]
        main["badges"] = ["Amazon's Choice"]
        self.assert_invalid(plan, "MAIN")

    def test_rejects_pending_claim_used_in_a_ready_slot(self):
        plan = base_plan()
        plan["claim_ledger"].append(
            {
                "id": "claim-waterproof",
                "text": "IP65 waterproof",
                "status": "pending",
                "source_ids": [],
                "allowed_placements": [],
            }
        )
        plan["listing"]["slots"][1]["claim_ids"].append("claim-waterproof")
        self.assert_invalid(plan, "claim-waterproof")

    def test_rejects_unverified_in_box_item(self):
        plan = base_plan()
        plan["listing"]["slots"][1]["included_item_ids"] = ["included-remote"]
        self.assert_invalid(plan, "included-remote")

    def test_rejects_prompt_on_nonready_a_plus_module(self):
        plan = base_plan()
        module = plan["a_plus"]["modules"][0]
        module["status"] = "draft"
        module["production_mode"] = "concept_only"
        module["objective"] = "Explain the verified display benefit."
        module["visual_idea"] = "A restrained product-led benefit composition."
        module["blocked_reason"] = "Approved A+ copy is missing."
        module["unlock_condition"] = "Provide approved A+ copy."
        module["prompt"] = "Render a complete feature scene with polished lighting."
        self.assert_invalid(plan, "must not contain a production prompt")

    def test_rejects_prompt_alias_on_nonready_listing_slot(self):
        plan = base_plan()
        slot = plan["listing"]["slots"][1]
        slot.update(
            {
                "status": "blocked",
                "production_mode": "concept_only",
                "text_elements": [],
                "claim_ids": [],
                "prompt": "",
                "objective": "Explain the primary value.",
                "visual_idea": "A single product-led value composition.",
                "blocked_reason": "Approved value evidence is missing.",
                "unlock_condition": "Provide an approved value claim and source.",
                "creative_direction": "Render a complete studio scene with camera and lighting instructions.",
            }
        )
        self.assert_invalid(plan, "unsupported field creative_direction")

    def test_rejects_execution_language_inside_nonready_direction(self):
        plan = base_plan()
        slot = plan["listing"]["slots"][1]
        slot.update(
            {
                "status": "blocked",
                "production_mode": "concept_only",
                "text_elements": [],
                "claim_ids": [],
                "prompt": "",
                "objective": "Explain the primary value.",
                "visual_idea": "Render a complete studio scene with a 50 mm camera and dramatic lighting.",
                "blocked_reason": "Approved value evidence is missing.",
                "unlock_condition": "Provide an approved value claim and source.",
            }
        )
        self.assert_invalid(plan, "must stay short and non-executable")

    def test_rejects_unrelated_fact_as_included_item(self):
        plan = base_plan()
        plan["listing"]["slots"][0]["included_item_ids"] = ["fact-qhd"]
        self.assert_invalid(plan, "unknown included item fact-qhd")

    def test_rejects_product_photo_as_package_evidence(self):
        plan = base_plan()
        plan["included_items"].append(
            {
                "id": "included-stand",
                "item_name": "Monitor stand",
                "quantity": 1,
                "status": "verified",
                "source_ids": ["asset-product-front"],
            }
        )
        plan["listing"]["slots"][0]["included_item_ids"] = ["included-stand"]
        self.assert_invalid(plan, "invalid evidence role")

    def test_rejects_zero_verified_included_quantity(self):
        plan = base_plan()
        plan["included_items"].append(
            {
                "id": "included-cable",
                "item_name": "Display cable",
                "quantity": 0,
                "status": "verified",
                "source_ids": ["asset-spec-sheet"],
            }
        )
        self.assert_invalid(plan, "quantity must be a positive integer")

    def test_accepts_verified_included_item_in_a_plus(self):
        plan = base_plan()
        plan["source_assets"].append(
            {
                "id": "asset-pack-list",
                "role": "packaging_authority",
                "verified": True,
                "label": "Approved packing list",
                "locator": "document://approved-packing-list-v1",
            }
        )
        plan["included_items"].append(
            {
                "id": "included-cable",
                "item_name": "Display cable",
                "quantity": 1,
                "status": "verified",
                "source_ids": ["asset-pack-list"],
            }
        )
        plan["a_plus"]["modules"][0]["included_item_ids"] = ["included-cable"]
        result = self.run_validator(plan)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_rejects_unverified_included_item_in_a_plus(self):
        plan = base_plan()
        plan["a_plus"]["modules"][0]["included_item_ids"] = ["included-remote"]
        self.assert_invalid(plan, "included-remote")

    def test_rejects_arbitrary_verified_source_role(self):
        plan = base_plan()
        plan["source_assets"][1]["role"] = "competitor_listing"
        self.assert_invalid(plan, "source_assets[asset-spec-sheet].role")

    def test_rejects_brand_authority_as_claim_evidence(self):
        plan = base_plan()
        plan["source_assets"].append(
            {
                "id": "asset-brand-guide",
                "role": "brand_authority",
                "verified": True,
                "label": "Approved brand guide",
                "locator": "document://approved-brand-guide-v1",
            }
        )
        plan["claim_ledger"][0]["source_ids"] = ["asset-brand-guide"]
        self.assert_invalid(plan, "invalid evidence role")

    def test_rejects_verified_source_without_locator(self):
        plan = base_plan()
        del plan["source_assets"][1]["locator"]
        self.assert_invalid(plan, "source_assets[asset-spec-sheet].locator")

    def test_rejects_blank_approved_claim(self):
        plan = base_plan()
        plan["claim_ledger"][0]["text"] = "   "
        self.assert_invalid(plan, "claim_ledger[claim-qhd].text")

    def test_rejects_blank_verified_fact_value(self):
        plan = base_plan()
        plan["product_truth"][1]["value"] = "   "
        self.assert_invalid(plan, "product_truth[fact-qhd].value")

    def test_rejects_unledgered_display_copy(self):
        plan = base_plan()
        plan["listing"]["slots"][1]["text_elements"] = ["Unproven brighter colors"]
        self.assert_invalid(plan, "is not exact approved claim copy")

    def test_requires_unlock_condition_on_nonready_item(self):
        plan = base_plan()
        slot = plan["listing"]["slots"][1]
        slot.update(
            {
                "status": "blocked",
                "production_mode": "concept_only",
                "text_elements": [],
                "claim_ids": [],
                "prompt": "",
                "objective": "Explain the primary value.",
                "visual_idea": "A single product-led value composition.",
                "blocked_reason": "Approved value evidence is missing.",
            }
        )
        self.assert_invalid(plan, "unlock_condition")

    def test_requires_prompt_on_ready_item(self):
        plan = base_plan()
        plan["listing"]["slots"][1]["prompt"] = ""
        self.assert_invalid(plan, "ready and must contain a production prompt")

    def test_requires_prompt_on_ready_a_plus_module(self):
        plan = base_plan()
        plan["a_plus"]["modules"][0]["prompt"] = ""
        self.assert_invalid(plan, "ready and must contain a production prompt")

    def test_rejects_non_amazon_policy_source(self):
        plan = base_plan()
        plan["marketplace"]["policy_source_urls"] = ["https://example.org/not-amazon"]
        self.assert_invalid(plan, "official Amazon host")

    def test_rejects_invented_compliance_label(self):
        plan = base_plan()
        plan["compliance_label"] = "FULLY_AMAZON_APPROVED"
        self.assert_invalid(plan, "compliance_label must be one of")

    def test_isolates_ai_main_draft_label_requirement(self):
        plan = base_plan()
        plan["listing"]["slots"][0]["production_mode"] = "full_generation"
        self.assert_invalid(plan, "VISUAL_DRAFT_NOT_COMPLIANCE_VERIFIED")

    def test_accepts_verified_included_item_on_main(self):
        plan = base_plan()
        plan["source_assets"].append(
            {
                "id": "asset-pack-list",
                "role": "packaging_authority",
                "verified": True,
                "label": "Approved packing list",
                "locator": "document://approved-packing-list-v1",
            }
        )
        plan["included_items"].append(
            {
                "id": "included-controller",
                "item_name": "Remote control",
                "quantity": 1,
                "status": "verified",
                "source_ids": ["asset-pack-list"],
            }
        )
        plan["listing"]["slots"][0]["included_item_ids"] = [
            "included-controller"
        ]
        result = self.run_validator(plan)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_rejects_ai_reconstructed_main_as_upload_candidate(self):
        plan = base_plan()
        plan["readiness"] = "upload_candidate"
        plan["compliance_label"] = "AMAZON_COMPLIANT"
        plan["listing"]["slots"][0]["production_mode"] = "full_generation"
        self.assert_invalid(plan, "full_generation")

    def test_rejects_full_generation_secondary_as_upload_candidate(self):
        plan = base_plan()
        plan["readiness"] = "upload_candidate"
        plan["listing"]["slots"][1]["production_mode"] = "full_generation"
        self.assert_invalid(plan, "full_generation cannot be an upload_candidate")

    def test_rejects_full_generation_a_plus_as_upload_candidate(self):
        plan = base_plan()
        plan["readiness"] = "upload_candidate"
        plan["a_plus"]["modules"][0]["production_mode"] = "full_generation"
        self.assert_invalid(plan, "full_generation cannot be an upload_candidate")

    def test_rejects_ready_items_in_concept_only_plan(self):
        plan = base_plan()
        plan["readiness"] = "concept_only"
        plan["compliance_label"] = "VISUAL_DRAFT_NOT_COMPLIANCE_VERIFIED"
        self.assert_invalid(plan, "concept_only plan contains ready items")

    def test_rejects_empty_item_role(self):
        plan = base_plan()
        plan["listing"]["slots"][1]["role"] = ""
        self.assert_invalid(plan, ".role must be a non-empty string")

    def test_rejects_ready_main_without_product_authority_chain(self):
        plan = base_plan()
        plan["source_assets"] = [
            source
            for source in plan["source_assets"]
            if source["id"] != "asset-product-front"
        ]
        plan["product_truth"][0]["source_ids"] = ["asset-spec-sheet"]
        self.assert_invalid(plan, "ready MAIN must cite a verified product_authority")

    def test_rejects_ready_listing_item_without_facts(self):
        plan = base_plan()
        plan["listing"]["slots"][1]["fact_ids"] = []
        self.assert_invalid(plan, "ready item must cite at least one verified fact")

    def test_rejects_ready_a_plus_item_without_facts(self):
        plan = base_plan()
        plan["a_plus"]["modules"][0]["fact_ids"] = []
        self.assert_invalid(plan, "ready item must cite at least one verified fact")

    def test_malformed_reference_ids_return_validation_errors(self):
        cases = []

        plan = base_plan()
        plan["listing"]["slots"][1]["fact_ids"] = [{"id": "fact-qhd"}]
        cases.append(("fact_ids", plan))

        plan = base_plan()
        plan["listing"]["slots"][1]["claim_ids"] = [{"id": "claim-qhd"}]
        cases.append(("claim_ids", plan))

        plan = base_plan()
        plan["listing"]["slots"][1]["included_item_ids"] = [
            {"id": "included-remote"}
        ]
        cases.append(("included_item_ids", plan))

        plan = base_plan()
        plan["product_truth"][1]["source_ids"] = [{"id": "asset-spec-sheet"}]
        cases.append(("source_ids", plan))

        plan = base_plan()
        plan["product_truth"][0]["source_ids"] = [{"id": "asset-product-front"}]
        cases.append(("main_source_ids", plan))

        for label, malformed_plan in cases:
            with self.subTest(label=label):
                result = self.run_validator(malformed_plan)
                output = result.stderr + result.stdout
                self.assertNotEqual(result.returncode, 0, output)
                self.assertNotIn("Traceback", output)
                self.assertIn("entries must be non-empty strings", output)

    def test_malformed_enum_values_return_validation_errors(self):
        cases = []

        plan = base_plan()
        plan["readiness"] = {"value": "upload_candidate"}
        cases.append(("readiness", plan))

        plan = base_plan()
        plan["a_plus"]["tier"] = {"value": "basic"}
        cases.append(("tier", plan))

        plan = base_plan()
        plan["listing"]["slots"][1]["status"] = {"value": "ready"}
        cases.append(("status", plan))

        plan = base_plan()
        plan["listing"]["slots"][1]["production_mode"] = {"value": "composite"}
        cases.append(("production_mode", plan))

        plan = base_plan()
        plan["a_plus"]["modules"][0]["message_stage"] = {"value": "WHY"}
        cases.append(("message_stage", plan))

        for label, malformed_plan in cases:
            with self.subTest(label=label):
                result = self.run_validator(malformed_plan)
                output = result.stderr + result.stdout
                self.assertNotEqual(result.returncode, 0, output)
                self.assertNotIn("Traceback", output)

    def test_rejects_duplicate_listing_message_key(self):
        plan = base_plan()
        duplicate = copy.deepcopy(plan["listing"]["slots"][1])
        duplicate["number"] = 3
        plan["listing"]["requested_count"] = 3
        plan["listing"]["slots"].append(duplicate)
        self.assert_invalid(plan, "message_key")

    def test_accepts_seven_modules_for_premium_a_plus(self):
        plan = base_plan()
        plan["a_plus"]["tier"] = "premium"
        plan["a_plus"]["modules"] = [
            {
                "number": number,
                "role": f"MODULE_{number}",
                "status": "ready",
                "message_key": f"premium-{number}",
                "message_stage": "WHY",
                "production_mode": "composite",
                "claim_ids": [],
                "fact_ids": ["fact-product-identity"],
                "included_item_ids": [],
                "prompt": f"Create approved Premium A+ module {number}.",
            }
            for number in range(1, 8)
        ]
        result = self.run_validator(plan)
        self.assertEqual(result.returncode, 0, result.stderr)


if __name__ == "__main__":
    unittest.main()
