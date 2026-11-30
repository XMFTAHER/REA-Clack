#!/usr/bin/env python3
"""Parametric layered SVG & Apple Icon Composer (.icon) generator for REA Clack Pet."""

from __future__ import annotations

import json
import os
import shutil
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SRC_DIR = ROOT / "source"
ICON_DIR = ROOT / "AppIcon.icon"
ASSETS_DIR = ICON_DIR / "Assets"
PREVIEW_DIR = ROOT / "preview"

SVG_HEADER = (
    '<svg xmlns="http://www.w3.org/2000/svg" '
    'viewBox="0 0 1024 1024" width="1024" height="1024">'
)


def write_svg(path: Path, body: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"{SVG_HEADER}\n{body}\n</svg>\n", encoding="utf-8")


# Shared boundary curve between Whipped Cream Hair (03a) and Caramel Bun Body (02).
# Left-to-right hairline scallop from (100, 628) -> (405, 540) -> (655, 558) -> (912, 642).
# Keeping both shapes strictly partitioned along the identical Bezier arcs prevents
# hidden overlap seams in Mono and Clear Liquid Glass modes.
HAIRLINE_LTR = (
    "C 145,650 325,585 405,540 "
    "C 465,585 595,585 655,558 "
    "C 740,598 860,648 912,642"
)
HAIRLINE_RTL = (
    "C 860,648 740,598 655,558 "
    "C 595,585 465,585 405,540 "
    "C 325,585 145,650 100,628"
)

# Caramel Bun Body closed contour (top follows hairline LTR, bottom curves smoothly around bun).
BODY_PATH = (
    f"M 100,628 {HAIRLINE_LTR} "
    "C 932,685 930,775 882,825 "
    "C 825,882 700,886 512,886 "
    "C 324,886 198,882 140,825 "
    "C 90,775 86,685 100,628 Z"
)

# Whipped Cream Hair outer single-contour silhouette (top peaks L->R, bottom follows hairline RTL).
CREAM_PATH = (
    "M 100,628 "
    "C 86,580 112,515 178,480 "
    "C 178,448 212,418 242,402 "
    "C 252,320 342,248 446,232 "
    "C 424,288 430,352 486,396 "
    "C 535,342 602,296 668,274 "
    "C 652,312 658,342 688,354 "
    "C 748,292 818,232 868,188 "
    "C 886,258 880,356 854,432 "
    "C 908,454 934,515 918,572 "
    "C 922,604 920,626 912,642 "
    f"{HAIRLINE_RTL} Z"
)

# Internal sculptural curl shadows & 3D cream folds strictly inside the cream silhouette (glass: false).
# Smooth sweeping curved ribbons mirroring whipped-cream piping contours, with zero stop-opacity="0",
# zero clipPath, zero filters.
CREAM_FOLDS = """
  <defs>
    <linearGradient id="foldGradA" x1="0.2" y1="0.1" x2="0.8" y2="0.95">
      <stop offset="0%" stop-color="#ECE4EE" stop-opacity="0.40"/>
      <stop offset="100%" stop-color="#CFC4DA" stop-opacity="0.62"/>
    </linearGradient>
    <linearGradient id="foldGradB" x1="0.15" y1="0" x2="0.85" y2="1">
      <stop offset="0%" stop-color="#EAE1EC" stop-opacity="0.34"/>
      <stop offset="100%" stop-color="#C8BDD4" stop-opacity="0.58"/>
    </linearGradient>
    <linearGradient id="foldHighlight" x1="0.3" y1="0" x2="0.7" y2="1">
      <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.78"/>
      <stop offset="100%" stop-color="#F7F2F7" stop-opacity="0.35"/>
    </linearGradient>
  </defs>
  <!-- Left puff underside & swirl crease -->
  <path d="M 106,620 C 134,580 236,534 388,534 C 400,534 405,537 405,540 C 325,585 152,644 106,620 Z" fill="url(#foldGradA)"/>
  <!-- Left swirl S-curve piping fold (under upper-left curl) -->
  <path d="M 178,480 C 232,462 326,482 396,532 C 330,506 244,500 176,534 C 166,512 170,492 178,480 Z" fill="url(#foldGradB)"/>
  <!-- Left peak inner twist crease -->
  <path d="M 244,404 C 282,422 332,456 382,504 C 336,472 284,454 242,454 C 228,434 232,414 244,404 Z" fill="url(#foldGradB)"/>
  <!-- Center puff plush underside shading -->
  <path d="M 412,538 C 468,510 562,510 644,544 C 652,548 656,554 655,558 C 595,585 465,585 412,538 Z" fill="url(#foldGradA)"/>
  <!-- Middle swirl S-curve crease -->
  <path d="M 486,396 C 460,428 432,474 416,522 C 446,486 500,456 568,458 C 534,434 504,414 486,396 Z" fill="url(#foldGradB)"/>
  <!-- Right puff underside shading -->
  <path d="M 656,556 C 722,522 832,524 904,588 C 912,604 914,626 910,640 C 858,646 740,598 656,556 Z" fill="url(#foldGradA)"/>
  <!-- Right swirl fold separating right puff and tall peak -->
  <path d="M 688,354 C 718,386 774,418 852,434 C 814,458 748,472 686,464 C 658,432 666,382 688,354 Z" fill="url(#foldGradB)"/>
  <!-- Subtle plush white crest highlights on the three front puffs -->
  <path d="M 152,566 C 216,522 314,504 388,524 C 318,524 226,544 152,566 Z" fill="url(#foldHighlight)"/>
  <path d="M 442,508 C 498,468 584,468 634,514 C 578,492 504,492 442,508 Z" fill="url(#foldHighlight)"/>
  <path d="M 688,514 C 756,478 844,484 892,538 C 838,508 758,504 688,514 Z" fill="url(#foldHighlight)"/>
"""

# Slight darkening of cream in Dark mode is avoided by using slightly tinted off-white #FAF7FC instead of pure #FFFFFF
# on 03a-cream-silhouette so Icon Composer preserves warm cream luminosity in Dark mode while keeping glass: true.

# Left & Right plump white paws with subtle inward-facing toe scallops.
LEFT_PAW_PATH = (
    "M 142,798 "
    "C 142,744 184,710 232,716 "
    "C 246,718 256,724 263,731 "
    "C 272,728 284,734 289,745 "
    "C 298,747 308,756 310,770 "
    "C 316,792 314,818 304,840 "
    "C 290,868 252,882 214,880 "
    "C 168,876 142,844 142,798 Z"
)

RIGHT_PAW_PATH = (
    "M 880,800 "
    "C 880,746 838,714 790,720 "
    "C 776,722 766,728 759,735 "
    "C 750,732 738,738 733,749 "
    "C 724,751 714,760 712,774 "
    "C 706,796 708,822 718,842 "
    "C 732,870 770,884 808,882 "
    "C 854,878 880,846 880,800 Z"
)


def capsule_path(cx: float, cy: float, length: float, width: float, angle_deg: float) -> str:
    """Return an explicit closed SVG <path> for a rounded capsule pill (no transform needed)."""
    import math
    rad = math.radians(angle_deg)
    ux, uy = math.cos(rad), math.sin(rad)
    nx, ny = -uy, ux
    r = width / 2.0
    half_straight = max(0.0, length / 2.0 - r)

    p1x, p1y = cx - ux * half_straight, cy - uy * half_straight
    p2x, p2y = cx + ux * half_straight, cy + uy * half_straight

    a1x, a1y = p1x + nx * r, p1y + ny * r
    a2x, a2y = p2x + nx * r, p2y + ny * r
    b2x, b2y = p2x - nx * r, p2y - ny * r
    b1x, b1y = p1x - nx * r, p1y - ny * r

    return (
        f"M {a1x:.2f},{a1y:.2f} "
        f"L {a2x:.2f},{a2y:.2f} "
        f"A {r:.2f},{r:.2f} 0 0 0 {b2x:.2f},{b2y:.2f} "
        f"L {b1x:.2f},{b1y:.2f} "
        f"A {r:.2f},{r:.2f} 0 0 0 {a1x:.2f},{a1y:.2f} Z"
    )


def ellipse_path(cx: float, cy: float, rx: float, ry: float) -> str:
    return (
        f"M {cx - rx:.2f},{cy:.2f} "
        f"A {rx:.2f},{ry:.2f} 0 1 0 {cx + rx:.2f},{cy:.2f} "
        f"A {rx:.2f},{ry:.2f} 0 1 0 {cx - rx:.2f},{cy:.2f} Z"
    )


def build_svgs() -> None:
    # 01-background.svg: Full-bleed unmasked 1024x1024 rect (standalone/composite only)
    write_svg(
        SRC_DIR / "01-background.svg",
        """  <defs>
    <linearGradient id="skyBg" x1="0.25" y1="0" x2="0.75" y2="1">
      <stop offset="0%" stop-color="#B9DDFF"/>
      <stop offset="55%" stop-color="#9BC7F4"/>
      <stop offset="100%" stop-color="#83B2E6"/>
    </linearGradient>
  </defs>
  <rect x="0" y="0" width="1024" height="1024" fill="url(#skyBg)"/>""",
    )

    # 02-caramel-body.svg: Caramel bun body (glass: true)
    write_svg(
        SRC_DIR / "02-caramel-body.svg",
        f"""  <defs>
    <radialGradient id="caramelBody" cx="0.34" cy="0.34" r="0.75" fx="0.28" fy="0.28">
      <stop offset="0%" stop-color="#F6C59F"/>
      <stop offset="45%" stop-color="#E4A77D"/>
      <stop offset="78%" stop-color="#C98761"/>
      <stop offset="100%" stop-color="#9E654A"/>
    </radialGradient>
  </defs>
  <path id="caramel-bun" d="{BODY_PATH}" fill="url(#caramelBody)"/>""",
    )

    # 03a-cream-silhouette.svg: Whipped cream crown single-contour silhouette (glass: true)
    write_svg(
        SRC_DIR / "03a-cream-silhouette.svg",
        f"""  <defs>
    <linearGradient id="creamBase" x1="0.3" y1="0.05" x2="0.7" y2="0.98">
      <stop offset="0%" stop-color="#FFFDFD"/>
      <stop offset="55%" stop-color="#FAF7FA"/>
      <stop offset="100%" stop-color="#EAE1EC"/>
    </linearGradient>
  </defs>
  <path id="cream-crown" d="{CREAM_PATH}" fill="url(#creamBase)"/>""",
    )

    # 03b-cream-folds.svg: Internal sculptural curl folds (glass: false)
    write_svg(SRC_DIR / "03b-cream-folds.svg", CREAM_FOLDS.strip("\n"))

    # 04-paws.svg: Plump left and right paws (glass: true)
    write_svg(
        SRC_DIR / "04-paws.svg",
        f"""  <defs>
    <linearGradient id="pawLeftGrad" x1="0.35" y1="0.05" x2="0.65" y2="0.98">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="58%" stop-color="#F5F2F7"/>
      <stop offset="100%" stop-color="#C4C2D8"/>
    </linearGradient>
    <linearGradient id="pawRightGrad" x1="0.35" y1="0.05" x2="0.65" y2="0.98">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="58%" stop-color="#F5F2F7"/>
      <stop offset="100%" stop-color="#C0BED5"/>
    </linearGradient>
  </defs>
  <path id="left-paw" d="{LEFT_PAW_PATH}" fill="url(#pawLeftGrad)"/>
  <path id="right-paw" d="{RIGHT_PAW_PATH}" fill="url(#pawRightGrad)"/>""",
    )

    # 05-face-expression.svg: Eyes, cheek blushes, mouth cavity, and non-overlapping tongue (glass: false)
    left_eye = ellipse_path(391, 661, 28, 44)
    right_eye = ellipse_path(644, 661, 28, 44)
    left_blush = ellipse_path(322, 728, 46, 22)
    right_blush = ellipse_path(709, 726, 46, 22)

    # Cat mouth cavity and tongue share exact internal curve along y≈724
    mouth_top = (
        "M 472,695 "
        "C 482,690 496,704 517,710 "
        "C 538,704 552,690 562,695 "
        "C 565,712 560,728 548,742 "
        "C 538,727 528,722 517,722 "
        "C 506,722 496,727 486,742 "
        "C 474,728 469,712 472,695 Z"
    )
    tongue_bottom = (
        "M 486,742 "
        "C 496,727 506,722 517,722 "
        "C 528,722 538,727 548,742 "
        "C 539,758 529,764 517,764 "
        "C 505,764 495,758 486,742 Z"
    )

    write_svg(
        SRC_DIR / "05-face-expression.svg",
        f"""  <defs>
    <linearGradient id="eyeGrad" x1="0.3" y1="0" x2="0.7" y2="1">
      <stop offset="0%" stop-color="#4A2B29"/>
      <stop offset="100%" stop-color="#6B443D"/>
    </linearGradient>
    <linearGradient id="blushLeftGrad" x1="0" y1="0.5" x2="1" y2="0.5">
      <stop offset="0%" stop-color="#EDA8A0" stop-opacity="0.82"/>
      <stop offset="100%" stop-color="#E79C95" stop-opacity="0.88"/>
    </linearGradient>
    <linearGradient id="blushRightGrad" x1="0" y1="0.5" x2="1" y2="0.5">
      <stop offset="0%" stop-color="#DE958F" stop-opacity="0.88"/>
      <stop offset="100%" stop-color="#D48D88" stop-opacity="0.82"/>
    </linearGradient>
    <linearGradient id="tongueGrad" x1="0.5" y1="0" x2="0.5" y2="1">
      <stop offset="0%" stop-color="#F08A8F"/>
      <stop offset="100%" stop-color="#DC6E76"/>
    </linearGradient>
  </defs>
  <path id="blush-left" d="{left_blush}" fill="url(#blushLeftGrad)"/>
  <path id="blush-right" d="{right_blush}" fill="url(#blushRightGrad)"/>
  <path id="eye-left" d="{left_eye}" fill="url(#eyeGrad)"/>
  <path id="eye-right" d="{right_eye}" fill="url(#eyeGrad)"/>
  <path id="mouth-cavity" d="{mouth_top}" fill="#5D3033"/>
  <path id="tongue" d="{tongue_bottom}" fill="url(#tongueGrad)"/>""",
    )

    # 06-sparks-and-glints.svg: Top-left white spark pills + crisp eye catchlights (glass: false)
    spark1 = capsule_path(171, 270, 114, 34, 24.0)
    spark2 = capsule_path(204, 200, 134, 34, 52.0)
    spark3 = capsule_path(298, 168, 96, 33, 84.0)
    glint_l = ellipse_path(384, 641, 10.5, 13.5)
    glint_r = ellipse_path(636, 641, 10.5, 13.5)
    glint_l2 = ellipse_path(401, 678, 5.0, 5.5)
    glint_r2 = ellipse_path(653, 678, 5.0, 5.5)

    write_svg(
        SRC_DIR / "06-sparks-and-glints.svg",
        f"""  <path id="spark-lower" d="{spark1}" fill="#FCFBFD"/>
  <path id="spark-middle" d="{spark2}" fill="#FCFBFD"/>
  <path id="spark-upper" d="{spark3}" fill="#FCFBFD"/>
  <path id="glint-left" d="{glint_l}" fill="#FCFBFD"/>
  <path id="glint-right" d="{glint_r}" fill="#FCFBFD"/>
  <path id="glint-left-sub" d="{glint_l2}" fill="#FCFBFD" opacity="0.72"/>
  <path id="glint-right-sub" d="{glint_r2}" fill="#FCFBFD" opacity="0.72"/>""",
    )


def build_icon_bundle() -> None:
    if ICON_DIR.exists():
        shutil.rmtree(ICON_DIR)
    ASSETS_DIR.mkdir(parents=True, exist_ok=True)

    fg_files = [
        "02-caramel-body.svg",
        "03a-cream-silhouette.svg",
        "03b-cream-folds.svg",
        "04-paws.svg",
        "05-face-expression.svg",
        "06-sparks-and-glints.svg",
    ]
    for name in fg_files:
        shutil.copy2(SRC_DIR / name, ASSETS_DIR / name)

    icon_json = {
        "fill": {
            "linear-gradient": [
                "extended-srgb:0.72549,0.86667,1.00000,1.00000",
                "extended-srgb:0.51373,0.69804,0.90196,1.00000",
            ]
        },
        "groups": [
            {
                "layers": [
                    {
                        "glass": False,
                        "image-name": "06-sparks-and-glints.svg",
                        "name": "Sparks & Eye Glints",
                    },
                    {
                        "glass": False,
                        "image-name": "05-face-expression.svg",
                        "name": "Facial Expression",
                    },
                ],
                "name": "Facial Features & Sparks",
                "shadow": {
                    "kind": "neutral",
                    "opacity": 0.16,
                },
                "translucency": {
                    "enabled": False,
                    "value": 0.0,
                },
            },
            {
                "layers": [
                    {
                        "glass": True,
                        "image-name": "04-paws.svg",
                        "name": "Plump Paws",
                    }
                ],
                "lighting": "individual",
                "name": "Paws",
                "shadow": {
                    "kind": "neutral",
                    "opacity": 0.42,
                },
                "specular": True,
                "translucency": {
                    "enabled": False,
                    "value": 0.0,
                },
            },
            {
                "layers": [
                    {
                        "glass": False,
                        "image-name": "03b-cream-folds.svg",
                        "name": "Whipped Cream Folds",
                    },
                    {
                        "glass": True,
                        "image-name": "03a-cream-silhouette.svg",
                        "name": "Whipped Cream Silhouette",
                    },
                ],
                "lighting": "combined",
                "name": "Whipped Cream Hair",
                "shadow": {
                    "kind": "neutral",
                    "opacity": 0.44,
                },
                "specular": True,
                "translucency": {
                    "enabled": False,
                    "value": 0.0,
                },
            },
            {
                "layers": [
                    {
                        "glass": True,
                        "image-name": "02-caramel-body.svg",
                        "name": "Caramel Bun Body",
                    }
                ],
                "lighting": "combined",
                "name": "Caramel Bun Body",
                "shadow": {
                    "kind": "neutral",
                    "opacity": 0.56,
                },
                "specular": True,
                "translucency": {
                    "enabled": False,
                    "value": 0.0,
                },
            },
        ],
        "supported-platforms": {
            "squares": ["macOS"]
        },
    }
    (ICON_DIR / "icon.json").write_text(
        json.dumps(icon_json, indent=2) + "\n", encoding="utf-8"
    )


def build_composite() -> None:
    """Assemble reproducible preview/composite.svg from source/01..06 back-to-front."""
    order = [
        "01-background.svg",
        "02-caramel-body.svg",
        "03a-cream-silhouette.svg",
        "03b-cream-folds.svg",
        "04-paws.svg",
        "05-face-expression.svg",
        "06-sparks-and-glints.svg",
    ]
    inner_blocks = []
    for idx, fname in enumerate(order):
        txt = (SRC_DIR / fname).read_text(encoding="utf-8")
        # Strip outer <svg ...> and </svg>
        start = txt.find(">") + 1
        end = txt.rfind("</svg>")
        content = txt[start:end].strip()
        # Namespace gradient IDs per layer to guarantee zero ID collisions in composite
        prefix = f"L{idx}_"
        for gid in [
            "skyBg",
            "caramelBody",
            "creamBase",
            "foldGradA",
            "foldGradB",
            "foldHighlight",
            "pawLeftGrad",
            "pawRightGrad",
            "eyeGrad",
            "blushLeftGrad",
            "blushRightGrad",
            "tongueGrad",
        ]:
            content = content.replace(f'id="{gid}"', f'id="{prefix}{gid}"')
            content = content.replace(f"url(#{gid})", f"url(#{prefix}{gid})")
        inner_blocks.append(f'  <g id="{fname[:-4]}">\n{content}\n  </g>')

    PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
    write_svg(PREVIEW_DIR / "composite.svg", "\n".join(inner_blocks))


def main() -> None:
    build_svgs()
    build_icon_bundle()
    build_composite()
    print(f"Generated SVGs in {SRC_DIR}, bundle in {ICON_DIR}, composite in {PREVIEW_DIR / 'composite.svg'}")


if __name__ == "__main__":
    main()
