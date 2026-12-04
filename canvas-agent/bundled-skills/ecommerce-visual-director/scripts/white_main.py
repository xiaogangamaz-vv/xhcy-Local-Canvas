#!/usr/bin/env python3
"""Turn an casual phone photo into an Amazon-style pure-white MAIN image.

Two hard rules this script will not break:
1. It never regenerates product pixels. It only removes background, trims,
   scales and centers what was actually photographed.
2. It refuses to output a "pass" when the evidence says the cutout is bad.
   A dishonest white image is worse than a blocked slot.

Usage:
  python scripts/white_main.py --input photo.jpg --output out_dir
  python scripts/white_main.py --input photo.jpg --output out_dir --size 2000 --share 0.85 --shadow
  python scripts/white_main.py --input multi.jpg --output out_dir --bbox 120,80,900,1100

Environment:
  U2NET_HOME  model cache dir. Falls back to a set of known local paths so a
              model already downloaded elsewhere is reused instead of fetched
              again (~176 MB).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

KNOWN_MODEL_HOMES = [
    r"E:\workbuddy\2026-11-21-12-01-21\.models",
    str(Path.home() / ".u2net"),
]


def resolve_model_home() -> str | None:
    env = os.environ.get("U2NET_HOME")
    if env and (Path(env) / "models" / "u2net" / "u2net.onnx").exists():
        return env
    for candidate in KNOWN_MODEL_HOMES:
        if (Path(candidate) / "models" / "u2net" / "u2net.onnx").exists():
            return candidate
    return env


def load_deps():
    try:
        import numpy as np
        from PIL import Image, ImageDraw, ImageFilter
    except ImportError as exc:  # pragma: no cover
        raise SystemExit(f"Missing dependency: {exc}. Install pillow and numpy.")
    try:
        from rembg import new_session, remove
    except ImportError:
        raise SystemExit(
            "Missing dependency: rembg. Install with:\n"
            "  pip install rembg onnxruntime\n"
            "Then re-run. The u2net model (~176 MB) downloads on first use."
        )
    try:
        from scipy import ndimage
    except ImportError:
        ndimage = None
    return np, Image, ImageDraw, ImageFilter, new_session, remove, ndimage


def keep_foreground_components(alpha, np, ndimage, min_ratio: float = 0.02):
    """Drop stray specks; keep every component that is big enough to matter."""
    if ndimage is None:
        return alpha, 1
    mask = alpha > 10
    labels, count = ndimage.label(mask)
    if count <= 1:
        return alpha, count
    sizes = ndimage.sum(mask, labels, range(1, count + 1))
    threshold = max(sizes) * min_ratio
    keep = {idx + 1 for idx, size in enumerate(sizes) if size >= threshold}
    filtered = np.where(np.isin(labels, list(keep)), alpha, 0)
    return filtered.astype("uint8"), len(keep)


def assess(alpha, np, component_count: int) -> dict:
    """Judge whether this cutout can honestly become a white MAIN image."""
    total = alpha.size
    foreground = alpha > 32
    fg_ratio = float(foreground.sum()) / total
    semi = ((alpha > 10) & (alpha < 245)).sum() / max(1, foreground.sum())

    rows = np.where(foreground.any(axis=1))[0]
    cols = np.where(foreground.any(axis=0))[0]
    reasons: list[str] = []
    verdict = "pass"

    if len(rows) == 0:
        return {
            "verdict": "fail",
            "foreground_ratio": 0.0,
            "semi_transparent_ratio": 0.0,
            "component_count": 0,
            "touches_edge": True,
            "reasons": ["没有抠出任何前景，背景可能被整体保留或整张被判为背景。"],
        }

    h, w = alpha.shape
    touches = bool(rows[0] <= 1 or cols[0] <= 1 or rows[-1] >= h - 2 or cols[-1] >= w - 2)
    bbox_w = (cols[-1] - cols[0] + 1) / w
    bbox_h = (rows[-1] - rows[0] + 1) / h

    if bbox_w > 0.97 and bbox_h > 0.97:
        verdict = "fail"
        reasons.append(
            "抠出的区域几乎等于整张原图，背景没有被移除（纯色海报、红底宣传图常见）。"
        )
    elif fg_ratio > 0.88:
        verdict = "fail"
        reasons.append(
            f"前景占画面 {fg_ratio:.0%}，背景很可能被当成产品一起保留了。"
        )
    elif fg_ratio > 0.75:
        if verdict == "pass":
            verdict = "review"
        reasons.append(
            f"前景占画面 {fg_ratio:.0%}，偏高，背景可能仍有残留，需人工看边缘。"
        )
    elif fg_ratio < 0.04:
        verdict = "review"
        reasons.append(f"前景只占 {fg_ratio:.1%}，产品太小或抠漏了。")

    if component_count > 1:
        if verdict == "pass":
            verdict = "review"
        reasons.append(
            f"抠出 {component_count} 个分离的主体，单只主图只应有一个产品。"
        )

    if semi > 0.45:
        if verdict == "pass":
            verdict = "review"
        reasons.append(
            f"半透明像素占前景 {semi:.0%}，透明实体（玻璃、亚克力）边缘可能发灰。"
        )

    if touches:
        if verdict == "pass":
            verdict = "review"
        reasons.append("主体贴着画面边缘，原图可能把产品裁断了。")

    return {
        "verdict": verdict,
        "foreground_ratio": round(fg_ratio, 4),
        "semi_transparent_ratio": round(semi, 4),
        "component_count": component_count,
        "touches_edge": touches,
        "reasons": reasons,
    }


def compose_white(cut, Image, ImageDraw, ImageFilter, size: int, share: float, shadow: bool):
    """Center the cutout on pure white so its longest side occupies `share`."""
    bbox = cut.getbbox()
    if not bbox:
        raise SystemExit("Cutout is empty; nothing to place on white.")
    product = cut.crop(bbox)
    pw, ph = product.size
    target = size * share
    scale = target / max(pw, ph)
    new_size = (max(1, round(pw * scale)), max(1, round(ph * scale)))
    product = product.resize(new_size, Image.LANCZOS)

    canvas = Image.new("RGBA", (size, size), (255, 255, 255, 255))
    x = (size - new_size[0]) // 2
    y = (size - new_size[1]) // 2

    if shadow:
        shadow_layer = Image.new("RGBA", (size, size), (0, 0, 0, 0))
        draw = ImageDraw.Draw(shadow_layer)
        ellipse_w = int(new_size[0] * 0.62)
        ellipse_h = max(6, int(new_size[1] * 0.035))
        cx = size // 2
        cy = min(size - ellipse_h, y + new_size[1] + ellipse_h // 2)
        draw.ellipse(
            (cx - ellipse_w // 2, cy - ellipse_h // 2, cx + ellipse_w // 2, cy + ellipse_h // 2),
            fill=(0, 0, 0, 46),
        )
        shadow_layer = shadow_layer.filter(ImageFilter.GaussianBlur(max(6, ellipse_h)))
        canvas = Image.alpha_composite(canvas, shadow_layer)

    canvas.alpha_composite(product, (x, y))
    return canvas, {"x": x, "y": y, "w": new_size[0], "h": new_size[1]}


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(description="Casual photo -> Amazon white MAIN image")
    parser.add_argument("--input", required=True, type=Path)
    parser.add_argument("--output", required=True, type=Path, help="output directory")
    parser.add_argument("--size", type=int, default=2000, help="square canvas, default 2000")
    parser.add_argument("--share", type=float, default=0.85, help="longest side occupancy, default 0.85")
    parser.add_argument("--shadow", action="store_true", help="add a soft contact shadow")
    parser.add_argument("--bbox", default=None, help="manual crop 'x0,y0,x1,y1' before matting")
    parser.add_argument("--matting", action="store_true", default=True, help="alpha matting (default on)")
    parser.add_argument("--no-matting", dest="matting", action="store_false")
    parser.add_argument("--model", default="u2net", help="rembg model name")
    args = parser.parse_args(argv[1:])

    np, Image, ImageDraw, ImageFilter, new_session, remove, ndimage = load_deps()

    model_home = resolve_model_home()
    if model_home:
        os.environ["U2NET_HOME"] = model_home

    if not args.input.exists():
        print(f"INVALID: input not found: {args.input}", file=sys.stderr)
        return 1

    args.output.mkdir(parents=True, exist_ok=True)
    source = Image.open(args.input).convert("RGBA")

    if args.bbox:
        try:
            x0, y0, x1, y1 = (int(part) for part in args.bbox.split(","))
        except ValueError:
            print("INVALID: --bbox must look like 120,80,900,1100", file=sys.stderr)
            return 1
        source = source.crop((x0, y0, x1, y1))

    session = new_session(args.model)
    cut = remove(
        source,
        session=session,
        alpha_matting=args.matting,
        alpha_matting_foreground_threshold=240,
        alpha_matting_background_threshold=15,
        alpha_matting_erode_size=8,
    )

    alpha = np.array(cut.split()[-1])
    filtered_alpha, component_count = keep_foreground_components(alpha, np, ndimage)
    cut.putalpha(Image.fromarray(filtered_alpha))

    report = assess(filtered_alpha, np, component_count)

    # Source resolution gate: blowing up a small crop produces a soft, unusable MAIN.
    bbox = cut.getbbox()
    if bbox:
        src_w, src_h = bbox[2] - bbox[0], bbox[3] - bbox[1]
        target_px = args.size * args.share
        upscale = target_px / max(1, max(src_w, src_h))
        report["source_pixels"] = [src_w, src_h]
        report["upscale_factor"] = round(upscale, 2)
        if upscale > 3.0:
            report["verdict"] = "fail"
            report["reasons"].append(
                f"源图像素只有 {src_w}×{src_h}，要放大 {upscale:.1f} 倍才够 {args.size}px，成品会明显发虚。"
            )
        elif upscale > 2.0:
            if report["verdict"] == "pass":
                report["verdict"] = "review"
            report["reasons"].append(
                f"需要放大 {upscale:.1f} 倍（源 {src_w}×{src_h}），边缘会偏软，建议用更高的原图。"
            )

    cut.save(args.output / "cutout.png")
    canvas, placement = compose_white(
        cut, Image, ImageDraw, ImageFilter, args.size, args.share, args.shadow
    )
    jpg_path = args.output / "main-white.jpg"
    canvas.convert("RGB").save(jpg_path, format="JPEG", quality=96, optimize=True, progressive=True)

    report.update(
        {
            "input": str(args.input),
            "output_jpg": str(jpg_path),
            "output_png": str(args.output / "cutout.png"),
            "canvas": args.size,
            "share": args.share,
            "shadow": args.shadow,
            "placement": placement,
            "product_pixels_regenerated": False,
            "note": "背景移除属于 real_asset_preserving_edit；仍须人工比对产品轮廓、颜色与文字后再上传。",
        }
    )
    (args.output / "white-main-report.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )

    print(f"VERDICT: {report['verdict'].upper()}")
    print(f"- foreground ratio: {report['foreground_ratio']:.1%}")
    print(f"- components: {report['component_count']}")
    print(f"- semi-transparent share: {report['semi_transparent_ratio']:.1%}")
    for reason in report["reasons"]:
        print(f"- {reason}")
    print(f"OUTPUT: {jpg_path}")
    return 0 if report["verdict"] == "pass" else 2


if __name__ == "__main__":
    raise SystemExit(main(sys.argv))
