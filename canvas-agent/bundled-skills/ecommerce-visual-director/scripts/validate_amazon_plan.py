#!/usr/bin/env python3
"""Validate an Ecommerce Visual Director Amazon plan JSON file."""

import json
import sys
from datetime import date
from pathlib import Path
from urllib.parse import urlparse


READINESS = {"concept_only", "production_candidate", "upload_candidate"}
COMPLIANCE_LABELS = {
    "VISUAL_DRAFT_NOT_COMPLIANCE_VERIFIED",
    "REQUIRES_FINAL_MARKETPLACE_REVIEW",
}
FACT_STATUS = {"verified", "unverified", "conflicting"}
CLAIM_STATUS = {"approved", "pending", "rejected"}
ITEM_STATUS = {"ready", "draft", "blocked"}
PRODUCTION_MODES = {
    "real_asset_preserving_edit",
    "composite",
    "full_generation",
    "concept_only",
}
MESSAGE_STAGES = {"WHAT", "WHY", "HOW", "PROOF"}
STAGE_ORDER = {"WHAT": 0, "WHY": 1, "HOW": 2, "PROOF": 3}
SOURCE_ROLES = {
    "product_authority",
    "fact_authority",
    "packaging_authority",
    "brand_authority",
    "scene_reference",
    "layout_reference",
}
EVIDENCE_SOURCE_ROLES = {
    "product_authority",
    "fact_authority",
    "packaging_authority",
    "brand_authority",
}
CLAIM_EVIDENCE_SOURCE_ROLES = {
    "product_authority",
    "fact_authority",
    "packaging_authority",
}
INCLUSION_SOURCE_ROLES = {"fact_authority", "packaging_authority"}
OFFICIAL_AMAZON_DOMAINS = {
    "amazon.com",
    "amazon.ca",
    "amazon.com.mx",
    "amazon.com.br",
    "amazon.co.uk",
    "amazon.de",
    "amazon.fr",
    "amazon.it",
    "amazon.es",
    "amazon.nl",
    "amazon.se",
    "amazon.pl",
    "amazon.com.be",
    "amazon.ie",
    "amazon.co.jp",
    "amazon.in",
    "amazon.com.au",
    "amazon.sg",
    "amazon.ae",
    "amazon.sa",
    "amazon.com.tr",
    "amazon.eg",
}
TOP_LEVEL_FIELDS = {
    "schema_version",
    "marketplace",
    "readiness",
    "compliance_label",
    "source_assets",
    "product_truth",
    "included_items",
    "claim_ledger",
    "visual_system",
    "listing",
    "a_plus",
    "open_questions",
}
COMMON_ITEM_FIELDS = {
    "number",
    "role",
    "status",
    "message_key",
    "message_stage",
    "production_mode",
    "claim_ids",
    "fact_ids",
    "included_item_ids",
    "prompt",
    "objective",
    "visual_idea",
    "blocked_reason",
    "unlock_condition",
}
COMMON_REQUIRED_ITEM_FIELDS = {
    "number",
    "role",
    "status",
    "message_key",
    "message_stage",
    "production_mode",
    "claim_ids",
    "fact_ids",
    "included_item_ids",
    "prompt",
}
LISTING_ITEM_FIELDS = COMMON_ITEM_FIELDS | {
    "text_elements",
    "badges",
}
LISTING_REQUIRED_ITEM_FIELDS = COMMON_REQUIRED_ITEM_FIELDS | {
    "text_elements",
    "badges",
}
NONREADY_TEXT_LIMITS = {
    "objective": 180,
    "visual_idea": 180,
    "blocked_reason": 260,
    "unlock_condition": 260,
}
EXECUTION_MARKERS = {
    "render",
    "generate an image",
    "generate a scene",
    "camera angle",
    "lighting setup",
    "negative prompt",
    "photorealistic",
    "aspect ratio",
    "渲染",
    "生成图片",
    "生成一张",
    "镜头角度",
    "灯光设置",
    "负面提示",
    "宽高比",
}


def require_dict(value, path, errors):
    if not isinstance(value, dict):
        errors.append(f"{path} must be an object")
        return {}
    return value


def require_list(value, path, errors):
    if not isinstance(value, list):
        errors.append(f"{path} must be an array")
        return []
    return value


def nonempty_string(value):
    return isinstance(value, str) and bool(value.strip())


def enum_value(value, allowed):
    return isinstance(value, str) and value in allowed


def reject_unknown_fields(record, allowed, path, errors):
    for field in record:
        if field not in allowed:
            errors.append(f"{path} has unsupported field {field}")


def require_fields(record, fields, path, errors):
    for field in fields:
        if field not in record:
            errors.append(f"{path}.{field} is required")


def require_string_list(value, path, errors):
    values = require_list(value, path, errors)
    valid_values = []
    for entry in values:
        if not nonempty_string(entry):
            errors.append(f"{path} entries must be non-empty strings")
        else:
            valid_values.append(entry)
    return valid_values


def is_official_amazon_host(hostname):
    if not hostname:
        return False
    hostname = hostname.lower().rstrip(".")
    return any(
        hostname == domain or hostname.endswith("." + domain)
        for domain in OFFICIAL_AMAZON_DOMAINS
    )


def index_by_id(records, path, errors):
    result = {}
    for index, raw in enumerate(records):
        record = require_dict(raw, f"{path}[{index}]", errors)
        record_id = record.get("id")
        if not nonempty_string(record_id):
            errors.append(f"{path}[{index}].id must be a non-empty string")
            continue
        if record_id in result:
            errors.append(f"{path} contains duplicate id {record_id}")
            continue
        result[record_id] = record
    return result


def validate_source_ids(
    source_ids,
    path,
    sources,
    errors,
    require_verified=False,
    allowed_roles=None,
):
    source_ids = require_string_list(source_ids, path, errors)
    for source_id in source_ids:
        if source_id not in sources:
            errors.append(f"{path} references unknown source {source_id}")
        elif require_verified and sources[source_id].get("verified") is not True:
            errors.append(f"{path} references unverified source {source_id}")
        elif allowed_roles and not enum_value(sources[source_id].get("role"), allowed_roles):
            errors.append(
                f"{path} references source {source_id} with an invalid evidence role"
            )
    return source_ids


def validate_fact_refs(ids, path, facts, errors, must_be_verified):
    ids = require_string_list(ids, path, errors)
    for fact_id in ids:
        fact = facts.get(fact_id)
        if fact is None:
            errors.append(f"{path} references unknown fact {fact_id}")
        elif must_be_verified and fact.get("status") != "verified":
            errors.append(f"{path} uses {fact_id}, which is not verified")
    return ids


def validate_included_refs(ids, path, included_items, errors, must_be_verified):
    ids = require_string_list(ids, path, errors)
    for included_id in ids:
        included = included_items.get(included_id)
        if included is None:
            errors.append(f"{path} references unknown included item {included_id}")
        elif must_be_verified and included.get("status") != "verified":
            errors.append(f"{path} uses {included_id}, which is not verified")
    return ids


def validate_claim_refs(ids, path, claims, placement, errors, must_be_approved):
    ids = require_string_list(ids, path, errors)
    for claim_id in ids:
        claim = claims.get(claim_id)
        if claim is None:
            errors.append(f"{path} references unknown claim {claim_id}")
            continue
        if must_be_approved and claim.get("status") != "approved":
            errors.append(f"{path} uses {claim_id}, which is not approved")
        allowed_placements = claim.get("allowed_placements", [])
        if not isinstance(allowed_placements, list):
            allowed_placements = []
        if must_be_approved and placement not in allowed_placements:
            errors.append(f"{path} uses {claim_id}, which is not allowed in {placement}")
    return ids


def validate_numbered_items(items, path, errors):
    numbers = []
    for index, raw in enumerate(items):
        item = require_dict(raw, f"{path}[{index}]", errors)
        number = item.get("number")
        if not isinstance(number, int) or isinstance(number, bool):
            errors.append(f"{path}[{index}].number must be an integer")
            continue
        numbers.append(number)
    expected = list(range(1, len(items) + 1))
    if sorted(numbers) != expected:
        errors.append(f"{path} numbers must be unique and contiguous from 1")


def validate_item_common(item, path, facts, claims, placement, errors):
    status = item.get("status")
    if not enum_value(status, ITEM_STATUS):
        errors.append(f"{path}.status must be one of {sorted(ITEM_STATUS)}")
    if not nonempty_string(item.get("role")):
        errors.append(f"{path}.role must be a non-empty string")
    must_be_verified = status == "ready"
    fact_ids = validate_fact_refs(
        item.get("fact_ids", []),
        f"{path}.fact_ids",
        facts,
        errors,
        must_be_verified,
    )
    if status == "ready" and not fact_ids:
        errors.append(f"{path} ready item must cite at least one verified fact")
    validate_claim_refs(
        item.get("claim_ids", []),
        f"{path}.claim_ids",
        claims,
        placement,
        errors,
        must_be_verified,
    )
    message_key = item.get("message_key")
    if not nonempty_string(message_key):
        errors.append(f"{path}.message_key must be a non-empty string")
    message_stage = item.get("message_stage")
    if not enum_value(message_stage, MESSAGE_STAGES):
        errors.append(f"{path}.message_stage must be one of {sorted(MESSAGE_STAGES)}")


def validate_item_execution(item, path, errors):
    status = item.get("status")
    production_mode = item.get("production_mode")
    if not enum_value(production_mode, PRODUCTION_MODES):
        errors.append(f"{path}.production_mode must be one of {sorted(PRODUCTION_MODES)}")

    prompt = item.get("prompt")
    if status == "ready":
        if not nonempty_string(prompt):
            errors.append(f"{path} is ready and must contain a production prompt")
        if production_mode == "concept_only":
            errors.append(f"{path} is ready and must not use concept_only production mode")
        return

    if prompt != "":
        errors.append(f"{path} is {status} and must not contain a production prompt")
    if production_mode != "concept_only":
        errors.append(f"{path} is {status} and must use concept_only production mode")
    for field in ("objective", "visual_idea", "blocked_reason", "unlock_condition"):
        value = item.get(field)
        if not nonempty_string(value):
            errors.append(f"{path}.{field} must be a non-empty string when status is {status}")
            continue
        lowered = value.lower()
        if (
            len(value) > NONREADY_TEXT_LIMITS[field]
            or "\n" in value
            or any(marker in lowered for marker in EXECUTION_MARKERS)
        ):
            errors.append(
                f"{path}.{field} must stay short and non-executable when status is {status}"
            )


def validate_display_copy(values, path, item, claims, errors):
    values = require_list(values, path, errors)
    if item.get("status") != "ready" and values:
        errors.append(f"{path} must be empty unless the item is ready")
    raw_claim_ids = item.get("claim_ids", [])
    if not isinstance(raw_claim_ids, list):
        raw_claim_ids = []
    referenced_claims = {
        claims[claim_id].get("text")
        for claim_id in raw_claim_ids
        if nonempty_string(claim_id)
        and claim_id in claims
        and claims[claim_id].get("status") == "approved"
        and isinstance(claims[claim_id].get("allowed_placements"), list)
        and "listing" in claims[claim_id].get("allowed_placements", [])
    }
    for value in values:
        if not nonempty_string(value):
            errors.append(f"{path} entries must be non-empty strings")
        elif value not in referenced_claims:
            errors.append(f"{path} value {value!r} is not exact approved claim copy")
    return values


def has_verified_product_authority(item, facts, sources):
    raw_fact_ids = item.get("fact_ids", [])
    if not isinstance(raw_fact_ids, list):
        return False
    for fact_id in raw_fact_ids:
        if not nonempty_string(fact_id):
            continue
        fact = facts.get(fact_id)
        if not fact or fact.get("status") != "verified":
            continue
        raw_source_ids = fact.get("source_ids", [])
        if not isinstance(raw_source_ids, list):
            continue
        for source_id in raw_source_ids:
            if not nonempty_string(source_id):
                continue
            source = sources.get(source_id)
            if (
                source
                and source.get("verified") is True
                and source.get("role") == "product_authority"
            ):
                return True
    return False


def validate_plan(plan):
    errors = []
    warnings = []
    plan = require_dict(plan, "plan", errors)
    reject_unknown_fields(plan, TOP_LEVEL_FIELDS, "plan", errors)
    require_fields(plan, TOP_LEVEL_FIELDS, "plan", errors)

    if plan.get("schema_version") != "1.0":
        errors.append('schema_version must be "1.0"')

    marketplace = require_dict(plan.get("marketplace"), "marketplace", errors)
    reject_unknown_fields(
        marketplace,
        {"name", "locale", "policy_checked_at", "policy_source_urls"},
        "marketplace",
        errors,
    )
    require_fields(
        marketplace,
        {"name", "locale", "policy_checked_at", "policy_source_urls"},
        "marketplace",
        errors,
    )
    if marketplace.get("name") != "Amazon":
        errors.append('marketplace.name must be "Amazon"')
    if not nonempty_string(marketplace.get("locale")):
        errors.append("marketplace.locale must be a non-empty string")
    checked_at = marketplace.get("policy_checked_at")
    if not nonempty_string(checked_at):
        errors.append("marketplace.policy_checked_at must be an ISO date")
    else:
        try:
            checked_date = date.fromisoformat(checked_at)
            if (date.today() - checked_date).days > 30:
                warnings.append("marketplace policy check is older than 30 days; re-check before upload")
        except ValueError:
            errors.append("marketplace.policy_checked_at must be an ISO date")
    source_urls = require_list(
        marketplace.get("policy_source_urls"),
        "marketplace.policy_source_urls",
        errors,
    )
    if not source_urls:
        errors.append("marketplace.policy_source_urls must include at least one official source")
    for url in source_urls:
        parsed = urlparse(url) if isinstance(url, str) else None
        if not parsed or parsed.scheme != "https" or not parsed.netloc:
            errors.append(f"invalid marketplace policy source URL: {url}")
        elif not is_official_amazon_host(parsed.hostname):
            errors.append(f"marketplace policy URL must use an official Amazon host: {url}")

    readiness = plan.get("readiness")
    if not enum_value(readiness, READINESS):
        errors.append(f"readiness must be one of {sorted(READINESS)}")
    compliance_label = plan.get("compliance_label")
    if not enum_value(compliance_label, COMPLIANCE_LABELS):
        errors.append(f"compliance_label must be one of {sorted(COMPLIANCE_LABELS)}")
    if readiness == "upload_candidate" and compliance_label != "REQUIRES_FINAL_MARKETPLACE_REVIEW":
        errors.append(
            "upload_candidate requires compliance_label REQUIRES_FINAL_MARKETPLACE_REVIEW"
        )
    if readiness == "concept_only" and compliance_label != "VISUAL_DRAFT_NOT_COMPLIANCE_VERIFIED":
        errors.append(
            "concept_only requires compliance_label VISUAL_DRAFT_NOT_COMPLIANCE_VERIFIED"
        )

    source_records = require_list(plan.get("source_assets"), "source_assets", errors)
    sources = index_by_id(source_records, "source_assets", errors)
    for source_id, source in sources.items():
        path = f"source_assets[{source_id}]"
        reject_unknown_fields(
            source,
            {"id", "role", "verified", "label", "locator"},
            path,
            errors,
        )
        require_fields(
            source,
            {"id", "role", "verified", "label", "locator"},
            path,
            errors,
        )
        if not enum_value(source.get("role"), SOURCE_ROLES):
            errors.append(f"{path}.role must be one of {sorted(SOURCE_ROLES)}")
        if not isinstance(source.get("verified"), bool):
            errors.append(f"{path}.verified must be boolean")
        if not nonempty_string(source.get("label")):
            errors.append(f"{path}.label must be a non-empty string")
        if not nonempty_string(source.get("locator")):
            errors.append(f"{path}.locator must be a non-empty string")

    fact_records = require_list(plan.get("product_truth"), "product_truth", errors)
    facts = index_by_id(fact_records, "product_truth", errors)
    for fact_id, fact in facts.items():
        path = f"product_truth[{fact_id}]"
        reject_unknown_fields(
            fact,
            {"id", "field", "value", "status", "source_ids"},
            path,
            errors,
        )
        require_fields(
            fact,
            {"id", "field", "value", "status", "source_ids"},
            path,
            errors,
        )
        if not nonempty_string(fact.get("field")):
            errors.append(f"{path}.field must be a non-empty string")
        fact_value = fact.get("value")
        if (
            fact_value is None
            or (isinstance(fact_value, str) and not fact_value.strip())
            or (isinstance(fact_value, (list, dict)) and not fact_value)
        ):
            errors.append(f"{path}.value must contain a meaningful value")
        if not enum_value(fact.get("status"), FACT_STATUS):
            errors.append(f"{path}.status must be one of {sorted(FACT_STATUS)}")
        fact_sources = validate_source_ids(
            fact.get("source_ids", []),
            f"{path}.source_ids",
            sources,
            errors,
            require_verified=fact.get("status") == "verified",
            allowed_roles=EVIDENCE_SOURCE_ROLES if fact.get("status") == "verified" else None,
        )
        if fact.get("status") == "verified" and not fact_sources:
            errors.append(f"verified fact {fact_id} must cite at least one verified source")

    included_records = require_list(plan.get("included_items"), "included_items", errors)
    included_items = index_by_id(included_records, "included_items", errors)
    for included_id, included in included_items.items():
        path = f"included_items[{included_id}]"
        reject_unknown_fields(
            included,
            {"id", "item_name", "quantity", "status", "source_ids"},
            path,
            errors,
        )
        require_fields(
            included,
            {"id", "item_name", "quantity", "status", "source_ids"},
            path,
            errors,
        )
        if not nonempty_string(included.get("item_name")):
            errors.append(f"{path}.item_name must be a non-empty string")
        status = included.get("status")
        if not enum_value(status, FACT_STATUS):
            errors.append(f"{path}.status must be one of {sorted(FACT_STATUS)}")
        if status == "verified":
            quantity = included.get("quantity")
            if not isinstance(quantity, int) or isinstance(quantity, bool) or quantity < 1:
                errors.append(f"{path}.quantity must be a positive integer when verified")
        included_sources = validate_source_ids(
            included.get("source_ids", []),
            f"{path}.source_ids",
            sources,
            errors,
            require_verified=status == "verified",
            allowed_roles=INCLUSION_SOURCE_ROLES if status == "verified" else None,
        )
        if status == "verified" and not included_sources:
            errors.append(
                f"verified included item {included_id} must cite packaging or approved fact evidence"
            )

    claim_records = require_list(plan.get("claim_ledger"), "claim_ledger", errors)
    claims = index_by_id(claim_records, "claim_ledger", errors)
    for claim_id, claim in claims.items():
        path = f"claim_ledger[{claim_id}]"
        reject_unknown_fields(
            claim,
            {"id", "text", "status", "source_ids", "allowed_placements"},
            path,
            errors,
        )
        require_fields(
            claim,
            {"id", "text", "status", "source_ids", "allowed_placements"},
            path,
            errors,
        )
        if not nonempty_string(claim.get("text")):
            errors.append(f"{path}.text must be a non-empty string")
        if not enum_value(claim.get("status"), CLAIM_STATUS):
            errors.append(f"{path}.status must be one of {sorted(CLAIM_STATUS)}")
        claim_sources = validate_source_ids(
            claim.get("source_ids", []),
            f"{path}.source_ids",
            sources,
            errors,
            require_verified=claim.get("status") == "approved",
            allowed_roles=(
                CLAIM_EVIDENCE_SOURCE_ROLES
                if claim.get("status") == "approved"
                else None
            ),
        )
        if claim.get("status") == "approved" and not claim_sources:
            errors.append(f"approved claim {claim_id} must cite at least one verified source")
        placements = require_string_list(
            claim.get("allowed_placements", []),
            f"{path}.allowed_placements",
            errors,
        )
        for placement in placements:
            if placement not in {"listing", "a_plus"}:
                errors.append(f"claim_ledger[{claim_id}] has invalid placement {placement}")

    visual_system = require_dict(plan.get("visual_system"), "visual_system", errors)
    reject_unknown_fields(
        visual_system,
        {"palette", "type_style", "graphic_language", "retouching"},
        "visual_system",
        errors,
    )
    require_fields(
        visual_system,
        {"palette", "type_style", "graphic_language", "retouching"},
        "visual_system",
        errors,
    )
    for field in ("palette", "type_style", "graphic_language", "retouching"):
        value = visual_system.get(field)
        if field == "palette":
            if not isinstance(value, list) or not value:
                errors.append("visual_system.palette must be a non-empty array")
        elif not nonempty_string(value):
            errors.append(f"visual_system.{field} must be a non-empty string")

    listing = require_dict(plan.get("listing"), "listing", errors)
    reject_unknown_fields(listing, {"requested_count", "slots"}, "listing", errors)
    require_fields(listing, {"requested_count", "slots"}, "listing", errors)
    slots = require_list(listing.get("slots"), "listing.slots", errors)
    requested_count = listing.get("requested_count")
    if requested_count != len(slots):
        errors.append("listing.requested_count must equal the number of listing.slots")
    if not 1 <= len(slots) <= 8:
        errors.append("listing.slots must contain between 1 and 8 supported slots")
    validate_numbered_items(slots, "listing.slots", errors)

    main_slots = []
    listing_messages = {}
    for index, raw in enumerate(slots):
        slot = require_dict(raw, f"listing.slots[{index}]", errors)
        path = f"listing.slots[{slot.get('number', index + 1)}]"
        reject_unknown_fields(slot, LISTING_ITEM_FIELDS, path, errors)
        require_fields(slot, LISTING_REQUIRED_ITEM_FIELDS, path, errors)
        validate_item_common(slot, path, facts, claims, "listing", errors)
        status = slot.get("status")
        production_mode = slot.get("production_mode")
        validate_item_execution(slot, path, errors)
        if production_mode == "full_generation" and readiness == "upload_candidate":
            errors.append(f"{path} full_generation cannot be an upload_candidate")
        validate_display_copy(slot.get("text_elements"), f"{path}.text_elements", slot, claims, errors)
        validate_display_copy(slot.get("badges"), f"{path}.badges", slot, claims, errors)
        included_ids = validate_included_refs(
            slot.get("included_item_ids", []),
            f"{path}.included_item_ids",
            included_items,
            errors,
            must_be_verified=True,
        )
        if included_ids and slot.get("status") != "ready":
            errors.append(f"{path} must not list included items unless the slot is ready")
        message_key = slot.get("message_key")
        if nonempty_string(message_key):
            if message_key in listing_messages:
                errors.append(f"listing message_key {message_key} is duplicated")
            else:
                listing_messages[message_key] = slot.get("message_stage")
        if slot.get("role") == "MAIN":
            main_slots.append(slot)
            if slot.get("number") != 1:
                errors.append("Amazon MAIN must be listing slot 1")
            if slot.get("text_elements"):
                errors.append("Amazon MAIN must not contain text_elements")
            if slot.get("badges"):
                errors.append("Amazon MAIN must not contain badges")
            if slot.get("claim_ids"):
                errors.append("Amazon MAIN must not contain claim_ids")
            if status == "ready" and not has_verified_product_authority(slot, facts, sources):
                errors.append(
                    "ready MAIN must cite a verified product_authority through fact_ids"
                )
            if production_mode == "full_generation":
                if compliance_label != "VISUAL_DRAFT_NOT_COMPLIANCE_VERIFIED":
                    errors.append(
                        "MAIN full_generation requires compliance_label "
                        "VISUAL_DRAFT_NOT_COMPLIANCE_VERIFIED"
                    )
    if len(main_slots) != 1:
        errors.append("listing must contain exactly one MAIN slot")

    a_plus = require_dict(plan.get("a_plus"), "a_plus", errors)
    reject_unknown_fields(a_plus, {"tier", "modules"}, "a_plus", errors)
    require_fields(a_plus, {"tier", "modules"}, "a_plus", errors)
    tier = a_plus.get("tier")
    modules = require_list(a_plus.get("modules"), "a_plus.modules", errors)
    limits = {"none": 0, "basic": 5, "premium": 7}
    if not enum_value(tier, limits):
        errors.append('a_plus.tier must be "none", "basic", or "premium"')
    else:
        if len(modules) > limits[tier]:
            tier_label = {"none": "No A+", "basic": "Basic A+", "premium": "Premium A+"}[tier]
            errors.append(f"{tier_label} supports at most {limits[tier]} modules in this plan")
        if tier == "none" and modules:
            errors.append("a_plus.modules must be empty when tier is none")
    validate_numbered_items(modules, "a_plus.modules", errors)
    module_messages = set()
    for index, raw in enumerate(modules):
        module = require_dict(raw, f"a_plus.modules[{index}]", errors)
        path = f"a_plus.modules[{module.get('number', index + 1)}]"
        reject_unknown_fields(module, COMMON_ITEM_FIELDS, path, errors)
        require_fields(module, COMMON_REQUIRED_ITEM_FIELDS, path, errors)
        validate_item_common(module, path, facts, claims, "a_plus", errors)
        validate_item_execution(module, path, errors)
        included_ids = validate_included_refs(
            module.get("included_item_ids", []),
            f"{path}.included_item_ids",
            included_items,
            errors,
            must_be_verified=True,
        )
        if included_ids and module.get("status") != "ready":
            errors.append(f"{path} must not list included items unless the module is ready")
        if module.get("production_mode") == "full_generation" and readiness == "upload_candidate":
            errors.append(f"{path} full_generation cannot be an upload_candidate")
        message_key = module.get("message_key")
        message_stage = module.get("message_stage")
        if nonempty_string(message_key):
            if message_key in module_messages:
                errors.append(f"A+ message_key {message_key} is duplicated")
            module_messages.add(message_key)
            listing_stage = listing_messages.get(message_key)
            if enum_value(listing_stage, STAGE_ORDER) and enum_value(message_stage, STAGE_ORDER):
                if STAGE_ORDER[message_stage] <= STAGE_ORDER[listing_stage]:
                    errors.append(
                        f"A+ message_key {message_key} must deepen its Listing message "
                        "from WHAT toward WHY, HOW, or PROOF"
                    )

    require_list(plan.get("open_questions"), "open_questions", errors)

    if readiness == "concept_only":
        ready_items = [
            f"listing slot {slot.get('number')}"
            for slot in slots
            if isinstance(slot, dict) and slot.get("status") == "ready"
        ]
        ready_items.extend(
            f"A+ module {module.get('number')}"
            for module in modules
            if isinstance(module, dict) and module.get("status") == "ready"
        )
        if ready_items:
            errors.append("concept_only plan contains ready items: " + ", ".join(ready_items))

    if readiness == "upload_candidate":
        unfinished = [
            f"listing slot {slot.get('number')}"
            for slot in slots
            if isinstance(slot, dict) and slot.get("status") != "ready"
        ]
        unfinished.extend(
            f"A+ module {module.get('number')}"
            for module in modules
            if isinstance(module, dict) and module.get("status") != "ready"
        )
        if unfinished:
            errors.append("upload_candidate contains unfinished items: " + ", ".join(unfinished))

    return errors, warnings


def main(argv):
    if len(argv) != 2 or argv[1] in {"-h", "--help"}:
        print("Usage: python scripts/validate_amazon_plan.py <plan.json>")
        return 0 if len(argv) == 2 else 2

    path = Path(argv[1])
    try:
        plan = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        print(f"INVALID:\n- plan file not found: {path}", file=sys.stderr)
        return 1
    except (OSError, json.JSONDecodeError) as exc:
        print(f"INVALID:\n- unable to read valid JSON from {path}: {exc}", file=sys.stderr)
        return 1

    errors, warnings = validate_plan(plan)
    if errors:
        print("INVALID:", file=sys.stderr)
        for error in errors:
            print(f"- {error}", file=sys.stderr)
        return 1

    print(f"STRUCTURALLY_VALID_REQUIRES_HUMAN_EVIDENCE_REVIEW: {path}")
    for warning in warnings:
        print(f"WARNING: {warning}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
