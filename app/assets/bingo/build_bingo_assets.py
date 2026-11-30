#!/usr/bin/env python3
"""Build Bingo 2D Soft Clay / 2.5D layered assets, packed atlas, and skeletal mesh rig.

Generates:
  - app/assets/bingo/source/*.svg (individual editable SVG layers + bingo_master.svg)
  - app/assets/bingo/layers/*.png (transparent 1024x1024 rasterized layers)
  - app/public/assets/bingo/bingo_atlas.png (2048x2048 packed RGBA texture atlas)
  - app/public/assets/bingo/bingo_atlas.json (atlas UV & pivot metadata)
  - app/public/assets/bingo/bingo.rig.json (skeleton hierarchy + subdivided LBS meshes)
  - app/assets/bingo/preview_assembled.png & preview_layers_grid.png (visual verification)
"""

from __future__ import annotations

import json
import math
import subprocess
from pathlib import Path
from typing import Dict, List, Tuple

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent
APP_DIR = ROOT.parent.parent
SRC_DIR = ROOT / "source"
LAYERS_DIR = ROOT / "layers"
PUBLIC_DIR = APP_DIR / "public" / "assets" / "bingo"

CANVAS_SIZE = 1024
ATLAS_SIZE = 2048
ATLAS_PADDING = 14


def ensure_dirs() -> None:
    SRC_DIR.mkdir(parents=True, exist_ok=True)
    LAYERS_DIR.mkdir(parents=True, exist_ok=True)
    PUBLIC_DIR.mkdir(parents=True, exist_ok=True)


# ---------------------------------------------------------------------------
# Editable Soft Clay / 2.5D SVG Layers (1024x1024 shared registration space)
# ---------------------------------------------------------------------------

def svg_wrap(inner: str, defs: str = "") -> str:
    defs_block = f"<defs>\n{defs}\n</defs>" if defs.strip() else ""
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {CANVAS_SIZE} {CANVAS_SIZE}" '
        f'width="{CANVAS_SIZE}" height="{CANVAS_SIZE}">\n'
        f"{defs_block}\n{inner}\n</svg>\n"
    )


def layer_svgs() -> Dict[str, Tuple[str, str]]:
    """Return mapping of layer_name -> (defs, body_group_content)."""
    layers: Dict[str, Tuple[str, str]] = {}

    # 1. Shadow (ground contact shadow)
    layers["Shadow"] = (
        """
  <radialGradient id="groundShadowGrad" cx="0.5" cy="0.5" r="0.5">
    <stop offset="0%" stop-color="#3E2218" stop-opacity="0.34"/>
    <stop offset="55%" stop-color="#4A2A1D" stop-opacity="0.16"/>
    <stop offset="100%" stop-color="#4A2A1D" stop-opacity="0"/>
  </radialGradient>
        """,
        """
  <ellipse cx="512" cy="884" rx="345" ry="38" fill="url(#groundShadowGrad)"/>
        """,
    )

    # 2. Body (plump baked bread bun, full inpainted top dome behind cream crown)
    layers["Body"] = (
        """
  <radialGradient id="caramelBodyGrad" cx="0.36" cy="0.36" r="0.72" fx="0.30" fy="0.28">
    <stop offset="0%" stop-color="#FAD0AB"/>
    <stop offset="35%" stop-color="#EDB186"/>
    <stop offset="72%" stop-color="#CD8B64"/>
    <stop offset="100%" stop-color="#9A6146"/>
  </radialGradient>
  <linearGradient id="bunTopHighlight" x1="0.5" y1="0" x2="0.5" y2="1">
    <stop offset="0%" stop-color="#FFE6CE" stop-opacity="0.82"/>
    <stop offset="100%" stop-color="#FAD0AB" stop-opacity="0"/>
  </linearGradient>
  <radialGradient id="bunBellyGlow" cx="0.5" cy="0.65" r="0.5">
    <stop offset="0%" stop-color="#FFDCC0" stop-opacity="0.48"/>
    <stop offset="100%" stop-color="#E4A77D" stop-opacity="0"/>
  </radialGradient>
  <linearGradient id="bunBottomAO" x1="0.5" y1="0" x2="0.5" y2="1">
    <stop offset="0%" stop-color="#7B4532" stop-opacity="0"/>
    <stop offset="100%" stop-color="#6B3A28" stop-opacity="0.56"/>
  </linearGradient>
  <linearGradient id="creamUnderAO" x1="0.5" y1="0" x2="0.5" y2="1">
    <stop offset="0%" stop-color="#7D4632" stop-opacity="0.44"/>
    <stop offset="100%" stop-color="#7D4632" stop-opacity="0"/>
  </linearGradient>
  <filter id="softClayBlur" x="-25%" y="-25%" width="150%" height="150%">
    <feGaussianBlur stdDeviation="14"/>
  </filter>
  <filter id="tightClayBlur" x="-25%" y="-25%" width="150%" height="150%">
    <feGaussianBlur stdDeviation="7"/>
  </filter>
  <clipPath id="bunClip">
    <path d="M 96,630 C 102,570 155,472 512,468 C 869,472 922,570 928,630 C 942,728 918,805 868,846 C 806,892 678,894 512,894 C 346,894 218,892 156,846 C 106,805 82,728 96,630 Z"/>
  </clipPath>
        """,
        """
  <g clip-path="url(#bunClip)">
    <!-- Base baked bun silhouette (fully inpainted behind creams, tucked neatly at side shoulders) -->
    <path d="M 96,630 C 102,570 155,472 512,468 C 869,472 922,570 928,630 C 942,728 918,805 868,846 C 806,892 678,894 512,894 C 346,894 218,892 156,846 C 106,805 82,728 96,630 Z" fill="url(#caramelBodyGrad)"/>
    <!-- Subsurface warm belly bounce -->
    <ellipse cx="512" cy="730" rx="310" ry="135" fill="url(#bunBellyGlow)" filter="url(#softClayBlur)"/>
    <!-- Soft clay top rim specular -->
    <ellipse cx="475" cy="548" rx="315" ry="74" fill="url(#bunTopHighlight)" filter="url(#softClayBlur)"/>
    <!-- Toasted bottom shadow -->
    <rect x="70" y="795" width="884" height="115" fill="url(#bunBottomAO)" filter="url(#softClayBlur)"/>
    <!-- Soft contact AO under the cream crown contour -->
    <path d="M 88,616 C 145,642 320,582 405,536 C 468,582 592,582 655,554 C 742,596 862,644 934,626 L 934,672 C 858,688 738,638 655,594 C 590,624 466,624 404,578 C 318,624 146,684 88,656 Z" fill="url(#creamUnderAO)" filter="url(#tightClayBlur)"/>
    <!-- Crisp inner highlight along upper cheek rim -->
    <path d="M 118,676 C 114,644 128,624 156,612" fill="none" stroke="#FFE8D4" stroke-width="6" stroke-linecap="round" opacity="0.45" filter="url(#tightClayBlur)"/>
  </g>
        """,
    )

    # 3. Cream_L (left soft-serve peak, inpainted rounded underside + overlap)
    layers["Cream_L"] = (
        """
  <linearGradient id="creamLBase" x1="0.25" y1="0.05" x2="0.72" y2="0.98">
    <stop offset="0%" stop-color="#FFFFFF"/>
    <stop offset="56%" stop-color="#FAF7FA"/>
    <stop offset="86%" stop-color="#EDE4F0"/>
    <stop offset="100%" stop-color="#D7CBE0"/>
  </linearGradient>
  <linearGradient id="creamLFold" x1="0.15" y1="0" x2="0.85" y2="1">
    <stop offset="0%" stop-color="#E7DCEB" stop-opacity="0.32"/>
    <stop offset="100%" stop-color="#C8BBD4" stop-opacity="0.62"/>
  </linearGradient>
  <linearGradient id="creamLSpec" x1="0.3" y1="0" x2="0.7" y2="1">
    <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.92"/>
    <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
  </linearGradient>
  <filter id="creamBlurL" x="-25%" y="-25%" width="150%" height="150%">
    <feGaussianBlur stdDeviation="7"/>
  </filter>
  <clipPath id="creamLClip">
    <path d="M 102,630 C 86,582 114,512 178,478 C 178,446 212,416 242,400 C 254,316 344,244 446,230 C 424,286 430,350 482,396 C 492,438 486,496 446,538 C 398,568 310,602 222,626 C 156,642 118,644 102,630 Z"/>
  </clipPath>
        """,
        """
  <g clip-path="url(#creamLClip)">
    <path d="M 102,630 C 86,582 114,512 178,478 C 178,446 212,416 242,400 C 254,316 344,244 446,230 C 424,286 430,350 482,396 C 492,438 486,496 446,538 C 398,568 310,602 222,626 C 156,642 118,644 102,630 Z" fill="url(#creamLBase)"/>
    <!-- Bottom plush shading -->
    <path d="M 96,620 C 132,576 238,530 412,530 C 446,530 462,544 444,560 C 350,612 150,656 96,620 Z" fill="url(#creamLFold)" filter="url(#creamBlurL)"/>
    <!-- Swirl S-curve creases -->
    <path d="M 176,478 C 236,460 338,482 418,534 C 344,504 246,498 174,534 C 164,512 168,492 176,478 Z" fill="url(#creamLFold)" filter="url(#creamBlurL)"/>
    <path d="M 244,402 C 284,420 342,456 394,506 C 342,472 288,452 242,452 C 228,434 232,414 244,402 Z" fill="url(#creamLFold)" filter="url(#creamBlurL)"/>
    <!-- Soft clay rim specular highlights -->
    <path d="M 152,566 C 216,520 318,504 398,526 C 324,524 228,544 152,566 Z" fill="url(#creamLSpec)" filter="url(#creamBlurL)"/>
    <path d="M 262,388 C 292,318 358,266 424,246 C 378,282 326,336 296,396 Z" fill="url(#creamLSpec)" filter="url(#creamBlurL)"/>
  </g>
        """,
    )

    # 4. Cream_C (center soft-serve peak, overlaps Cream_L/R smoothly)
    layers["Cream_C"] = (
        """
  <linearGradient id="creamCBase" x1="0.3" y1="0.05" x2="0.7" y2="0.98">
    <stop offset="0%" stop-color="#FFFFFF"/>
    <stop offset="56%" stop-color="#FAF7FA"/>
    <stop offset="86%" stop-color="#EDE4F0"/>
    <stop offset="100%" stop-color="#D7CBE0"/>
  </linearGradient>
  <linearGradient id="creamCFold" x1="0.15" y1="0" x2="0.85" y2="1">
    <stop offset="0%" stop-color="#E7DCEB" stop-opacity="0.34"/>
    <stop offset="100%" stop-color="#C8BBD4" stop-opacity="0.62"/>
  </linearGradient>
  <linearGradient id="creamCSpec" x1="0.3" y1="0" x2="0.7" y2="1">
    <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.92"/>
    <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
  </linearGradient>
  <filter id="creamBlurC" x="-25%" y="-25%" width="150%" height="150%">
    <feGaussianBlur stdDeviation="7"/>
  </filter>
  <clipPath id="creamCClip">
    <path d="M 392,534 C 392,478 430,424 478,388 C 524,334 596,290 668,272 C 652,310 658,342 688,360 C 704,412 698,496 664,554 C 602,590 462,590 392,534 Z"/>
  </clipPath>
        """,
        """
  <g clip-path="url(#creamCClip)">
    <path d="M 392,534 C 392,478 430,424 478,388 C 524,334 596,290 668,272 C 652,310 658,342 688,360 C 704,412 698,496 664,554 C 602,590 462,590 392,534 Z" fill="url(#creamCBase)"/>
    <!-- Underside plush fold -->
    <path d="M 400,536 C 464,508 566,508 654,544 C 664,552 664,564 654,570 C 594,598 460,596 400,536 Z" fill="url(#creamCFold)" filter="url(#creamBlurC)"/>
    <!-- Center swirl S-curve crease -->
    <path d="M 484,394 C 456,426 426,474 410,524 C 444,484 504,454 576,458 C 538,432 504,412 484,394 Z" fill="url(#creamCFold)" filter="url(#creamBlurC)"/>
    <!-- Soft clay highlight -->
    <path d="M 438,504 C 496,464 588,466 644,514 C 584,490 504,490 438,504 Z" fill="url(#creamCSpec)" filter="url(#creamBlurC)"/>
    <path d="M 508,378 C 546,336 600,302 648,284 C 612,316 566,352 530,388 Z" fill="url(#creamCSpec)" filter="url(#creamBlurC)"/>
  </g>
        """,
    )

    # 5. Cream_R (tall right soft-serve peak, inpainted rounded underside + left overlap)
    layers["Cream_R"] = (
        """
  <linearGradient id="creamRBase" x1="0.3" y1="0.05" x2="0.72" y2="0.98">
    <stop offset="0%" stop-color="#FFFFFF"/>
    <stop offset="56%" stop-color="#FAF7FA"/>
    <stop offset="86%" stop-color="#EDE4F0"/>
    <stop offset="100%" stop-color="#D7CBE0"/>
  </linearGradient>
  <linearGradient id="creamRFold" x1="0.15" y1="0" x2="0.85" y2="1">
    <stop offset="0%" stop-color="#E7DCEB" stop-opacity="0.34"/>
    <stop offset="100%" stop-color="#C8BBD4" stop-opacity="0.64"/>
  </linearGradient>
  <linearGradient id="creamRSpec" x1="0.3" y1="0" x2="0.7" y2="1">
    <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.92"/>
    <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
  </linearGradient>
  <filter id="creamBlurR" x="-25%" y="-25%" width="150%" height="150%">
    <feGaussianBlur stdDeviation="7"/>
  </filter>
  <clipPath id="creamRClip">
    <path d="M 632,542 C 626,474 646,396 686,352 C 748,290 818,230 868,186 C 888,258 882,356 854,432 C 908,454 934,516 918,572 C 922,606 918,630 910,644 C 858,650 738,602 652,558 C 638,552 633,548 632,542 Z"/>
  </clipPath>
        """,
        """
  <g clip-path="url(#creamRClip)">
    <path d="M 632,542 C 626,474 646,396 686,352 C 748,290 818,230 868,186 C 888,258 882,356 854,432 C 908,454 934,516 918,572 C 922,606 918,630 910,644 C 858,650 738,602 652,558 C 638,552 633,548 632,542 Z" fill="url(#creamRBase)"/>
    <!-- Right underside plush shadow -->
    <path d="M 642,552 C 718,518 836,522 908,588 C 916,606 916,628 910,642 C 856,648 738,600 642,552 Z" fill="url(#creamRFold)" filter="url(#creamBlurR)"/>
    <!-- Swirl fold separating puff and tall peak -->
    <path d="M 686,354 C 718,386 776,418 854,434 C 814,458 746,474 684,464 C 656,432 664,382 686,354 Z" fill="url(#creamRFold)" filter="url(#creamBlurR)"/>
    <!-- Crest highlights -->
    <path d="M 684,512 C 756,476 846,482 894,538 C 838,506 758,502 684,512 Z" fill="url(#creamRSpec)" filter="url(#creamBlurR)"/>
    <path d="M 718,342 C 766,288 820,236 858,204 C 836,256 792,312 752,356 Z" fill="url(#creamRSpec)" filter="url(#creamBlurR)"/>
  </g>
        """,
    )

    # 6. Cheek_L & Cheek_R (soft Gaussian-blurred warm coral blush)
    layers["Cheek_L"] = (
        """
  <radialGradient id="cheekGradL" cx="0.5" cy="0.5" r="0.5">
    <stop offset="0%" stop-color="#F29F97" stop-opacity="0.92"/>
    <stop offset="65%" stop-color="#EC978F" stop-opacity="0.55"/>
    <stop offset="100%" stop-color="#EC978F" stop-opacity="0"/>
  </radialGradient>
        """,
        """
  <ellipse cx="322" cy="730" rx="54" ry="28" fill="url(#cheekGradL)"/>
        """,
    )

    layers["Cheek_R"] = (
        """
  <radialGradient id="cheekGradR" cx="0.5" cy="0.5" r="0.5">
    <stop offset="0%" stop-color="#EA978F" stop-opacity="0.90"/>
    <stop offset="65%" stop-color="#E28E86" stop-opacity="0.52"/>
    <stop offset="100%" stop-color="#E28E86" stop-opacity="0"/>
  </radialGradient>
        """,
        """
  <ellipse cx="709" cy="728" rx="54" ry="28" fill="url(#cheekGradR)"/>
        """,
    )

    # 7. Eye_L & Eye_R (warm dark espresso socket oval)
    for suffix, cx in [("L", 391), ("R", 644)]:
        layers[f"Eye_{suffix}"] = (
            f"""
  <linearGradient id="eyeSocketGrad{suffix}" x1="0.3" y1="0" x2="0.7" y2="1">
    <stop offset="0%" stop-color="#4A2B29"/>
    <stop offset="55%" stop-color="#5B3732"/>
    <stop offset="100%" stop-color="#6F473E"/>
  </linearGradient>
  <radialGradient id="eyeRimGlow{suffix}" cx="0.5" cy="0.88" r="0.45">
    <stop offset="0%" stop-color="#9B6652" stop-opacity="0.55"/>
    <stop offset="100%" stop-color="#6F473E" stop-opacity="0"/>
  </radialGradient>
            """,
            f"""
  <ellipse cx="{cx}" cy="662" rx="30" ry="45" fill="url(#eyeSocketGrad{suffix})"/>
  <ellipse cx="{cx}" cy="670" rx="26" ry="34" fill="url(#eyeRimGlow{suffix})"/>
            """,
        )

    # 8. Pupil_L & Pupil_R (movable glossy pupil + dual catchlights, clipped to Eye_L/R at runtime)
    for suffix, cx in [("L", 391), ("R", 644)]:
        layers[f"Pupil_{suffix}"] = (
            f"""
  <radialGradient id="pupilCoreGrad{suffix}" cx="0.48" cy="0.44" r="0.55">
    <stop offset="0%" stop-color="#351B19"/>
    <stop offset="70%" stop-color="#482725"/>
    <stop offset="100%" stop-color="#5A342F" stop-opacity="0"/>
  </radialGradient>
            """,
            f"""
  <ellipse cx="{cx}" cy="664" rx="22" ry="34" fill="url(#pupilCoreGrad{suffix})"/>
  <ellipse cx="{cx - 7}" cy="643" rx="10.5" ry="13.5" fill="#FFFDFD"/>
  <ellipse cx="{cx + 9}" cy="680" rx="5.2" ry="5.8" fill="#FFFDFD" opacity="0.78"/>
            """,
        )

    # 9. Eyelid_L & Eyelid_R (closed / happy-sleep curved lash arc)
    for suffix, cx in [("L", 391), ("R", 644)]:
        x0, x1 = cx - 32, cx + 32
        layers[f"Eyelid_{suffix}"] = (
            "",
            f"""
  <path d="M {x0},664 Q {cx},684 {x1},664" fill="none" stroke="#4D2D29" stroke-width="11" stroke-linecap="round"/>
  <path d="M {x0 + 4},660 Q {cx},676 {x1 - 4},660" fill="none" stroke="#7A4B3D" stroke-width="4" stroke-linecap="round" opacity="0.45"/>
            """,
        )

    # 10. Mouth (happy open smile with tongue) & Mouth_Closed (cute 'w' cat mouth)
    layers["Mouth"] = (
        """
  <linearGradient id="tongueGrad" x1="0.5" y1="0" x2="0.5" y2="1">
    <stop offset="0%" stop-color="#F6959A"/>
    <stop offset="100%" stop-color="#DA6A73"/>
  </linearGradient>
        """,
        """
  <path d="M 472,695 C 484,690 498,704 517,710 C 536,704 550,690 562,695 C 566,714 560,732 548,745 C 538,730 528,724 517,724 C 506,724 496,730 486,745 C 474,732 468,714 472,695 Z" fill="#5D3033"/>
  <path d="M 486,745 C 496,730 506,724 517,724 C 528,724 538,730 548,745 C 539,762 529,768 517,768 C 505,768 495,762 486,745 Z" fill="url(#tongueGrad)"/>
  <ellipse cx="517" cy="738" rx="14" ry="5" fill="#FFBEC2" opacity="0.42"/>
        """,
    )

    layers["Mouth_Closed"] = (
        "",
        """
  <path d="M 475,708 Q 496,732 517,708 Q 538,732 559,708" fill="none" stroke="#532D2B" stroke-width="10.5" stroke-linecap="round" stroke-linejoin="round"/>
        """,
    )

    # 11. Arm_L & Arm_R (short stubby soft-clay arms, tucked neatly behind paws at rest, rounded caps for rotation)
    layers["Arm_L"] = (
        """
  <linearGradient id="armLGrad" x1="0.2" y1="0" x2="0.8" y2="1">
    <stop offset="0%" stop-color="#E7AC82"/>
    <stop offset="55%" stop-color="#D79972"/>
    <stop offset="100%" stop-color="#B97B5B"/>
  </linearGradient>
        """,
        """
  <path d="M 172,762 C 168,740 194,728 222,742 C 246,754 256,782 246,804 C 236,822 208,822 190,806 C 178,794 174,776 172,762 Z" fill="url(#armLGrad)"/>
        """,
    )

    layers["Arm_R"] = (
        """
  <linearGradient id="armRGrad" x1="0.8" y1="0" x2="0.2" y2="1">
    <stop offset="0%" stop-color="#E7AC82"/>
    <stop offset="55%" stop-color="#D79972"/>
    <stop offset="100%" stop-color="#B97B5B"/>
  </linearGradient>
        """,
        """
  <path d="M 852,762 C 856,740 830,728 802,742 C 778,754 768,782 778,804 C 788,822 816,822 834,806 C 846,794 850,776 852,762 Z" fill="url(#armRGrad)"/>
        """,
    )

    # 12. Hand_L & Hand_R (plump cream-white paws matching app/icons/source/04-paws.svg)
    layers["Hand_L"] = (
        """
  <linearGradient id="pawLGrad" x1="0.35" y1="0.05" x2="0.65" y2="0.98">
    <stop offset="0%" stop-color="#FFFFFF"/>
    <stop offset="58%" stop-color="#F5F2F7"/>
    <stop offset="100%" stop-color="#C4C2D8"/>
  </linearGradient>
  <radialGradient id="pawLSpec" cx="0.38" cy="0.28" r="0.45">
    <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.95"/>
    <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
  </radialGradient>
  <filter id="pawAO" x="-25%" y="-25%" width="150%" height="150%">
    <feGaussianBlur stdDeviation="8"/>
  </filter>
        """,
        """
  <ellipse cx="228" cy="806" rx="88" ry="82" fill="#5D3324" opacity="0.18" filter="url(#pawAO)"/>
  <path d="M 142,798 C 142,744 184,710 232,716 C 246,718 256,724 263,731 C 272,728 284,734 289,745 C 298,747 308,756 310,770 C 316,792 314,818 304,840 C 290,868 252,882 214,880 C 168,876 142,844 142,798 Z" fill="url(#pawLGrad)"/>
  <ellipse cx="212" cy="766" rx="46" ry="34" fill="url(#pawLSpec)"/>
        """,
    )

    layers["Hand_R"] = (
        """
  <linearGradient id="pawRGrad" x1="0.35" y1="0.05" x2="0.65" y2="0.98">
    <stop offset="0%" stop-color="#FFFFFF"/>
    <stop offset="58%" stop-color="#F5F2F7"/>
    <stop offset="100%" stop-color="#C0BED5"/>
  </linearGradient>
  <radialGradient id="pawRSpec" cx="0.38" cy="0.28" r="0.45">
    <stop offset="0%" stop-color="#FFFFFF" stop-opacity="0.95"/>
    <stop offset="100%" stop-color="#FFFFFF" stop-opacity="0"/>
  </radialGradient>
  <filter id="pawAOR" x="-25%" y="-25%" width="150%" height="150%">
    <feGaussianBlur stdDeviation="8"/>
  </filter>
        """,
        """
  <ellipse cx="794" cy="808" rx="88" ry="82" fill="#5D3324" opacity="0.18" filter="url(#pawAOR)"/>
  <path d="M 880,800 C 880,746 838,714 790,720 C 776,722 766,728 759,735 C 750,732 738,738 733,749 C 724,751 714,760 712,774 C 706,796 708,822 718,842 C 732,870 770,884 808,882 C 854,878 880,846 880,800 Z" fill="url(#pawRGrad)"/>
  <ellipse cx="810" cy="768" rx="46" ry="34" fill="url(#pawRSpec)"/>
        """,
    )

    return layers


def write_svg_sources(layers: Dict[str, Tuple[str, str]]) -> None:
    master_defs: List[str] = []
    master_groups: List[str] = []
    order = [
        "Shadow",
        "Body",
        "Cream_L",
        "Cream_R",
        "Cream_C",
        "Cheek_L",
        "Cheek_R",
        "Eye_L",
        "Pupil_L",
        "Eyelid_L",
        "Eye_R",
        "Pupil_R",
        "Eyelid_R",
        "Mouth_Closed",
        "Mouth",
        "Arm_L",
        "Arm_R",
        "Hand_L",
        "Hand_R",
    ]
    for name in order:
        defs, content = layers[name]
        svg_path = SRC_DIR / f"{name}.svg"
        svg_path.write_text(svg_wrap(content, defs), encoding="utf-8")
        if defs.strip():
            master_defs.append(defs.strip())
        # Hide Eyelid & Mouth_Closed by default in composite preview of happy Bingo
        vis = ' opacity="0"' if name in ("Eyelid_L", "Eyelid_R", "Mouth_Closed") else ""
        master_groups.append(f'  <g id="{name}"{vis}>\n{content.strip()}\n  </g>')

    master_svg = (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {CANVAS_SIZE} {CANVAS_SIZE}" '
        f'width="{CANVAS_SIZE}" height="{CANVAS_SIZE}">\n'
        f"<defs>\n" + "\n".join(master_defs) + "\n</defs>\n" + "\n".join(master_groups) + "\n</svg>\n"
    )
    (SRC_DIR / "bingo_master.svg").write_text(master_svg, encoding="utf-8")


# ---------------------------------------------------------------------------
# Rasterization + Atlas Packing
# ---------------------------------------------------------------------------

def rasterize_layers(names: List[str]) -> Dict[str, Dict[str, object]]:
    """Rasterize each SVG to a 1024x1024 transparent PNG and compute trimmed bounds."""
    layer_meta: Dict[str, Dict[str, object]] = {}
    for name in names:
        svg_path = SRC_DIR / f"{name}.svg"
        png_path = LAYERS_DIR / f"{name}.png"
        subprocess.run(
            ["rsvg-convert", "-w", str(CANVAS_SIZE), "-h", str(CANVAS_SIZE), str(svg_path), "-o", str(png_path)],
            check=True,
        )
        img = Image.open(png_path).convert("RGBA")
        bbox = img.getbbox()
        if bbox is None:
            bbox = (0, 0, 64, 64)
        pad = 10
        x0 = max(0, bbox[0] - pad)
        y0 = max(0, bbox[1] - pad)
        x1 = min(CANVAS_SIZE, bbox[2] + pad)
        y1 = min(CANVAS_SIZE, bbox[3] + pad)
        cropped = img.crop((x0, y0, x1, y1))
        layer_meta[name] = {
            "image": cropped,
            "bbox": (x0, y0, x1, y1),
            "width": x1 - x0,
            "height": y1 - y0,
        }
    return layer_meta


def pack_atlas(layer_meta: Dict[str, Dict[str, object]]) -> Dict[str, Dict[str, object]]:
    """Simple shelf-packer into 2048x2048 RGBA atlas."""
    atlas = Image.new("RGBA", (ATLAS_SIZE, ATLAS_SIZE), (0, 0, 0, 0))
    items = sorted(layer_meta.items(), key=lambda kv: int(kv[1]["height"]), reverse=True)
    x = ATLAS_PADDING
    y = ATLAS_PADDING
    row_h = 0
    frames: Dict[str, Dict[str, object]] = {}

    for name, info in items:
        img: Image.Image = info["image"]  # type: ignore[assignment]
        w = int(info["width"])
        h = int(info["height"])
        if x + w + ATLAS_PADDING > ATLAS_SIZE:
            x = ATLAS_PADDING
            y += row_h + ATLAS_PADDING
            row_h = 0
        if y + h + ATLAS_PADDING > ATLAS_SIZE:
            raise RuntimeError(f"Atlas overflow packing {name}")
        atlas.paste(img, (x, y))
        x0, y0, x1, y1 = info["bbox"]  # type: ignore[misc]
        frames[name] = {
            "atlasRect": {"x": x, "y": y, "w": w, "h": h},
            "sourceRect": {"x": x0, "y": y0, "w": w, "h": h},
            "uvRect": {
                "u0": x / ATLAS_SIZE,
                "v0": y / ATLAS_SIZE,
                "u1": (x + w) / ATLAS_SIZE,
                "v1": (y + h) / ATLAS_SIZE,
            },
        }
        x += w + ATLAS_PADDING
        row_h = max(row_h, h)

    atlas.save(PUBLIC_DIR / "bingo_atlas.png")
    atlas_json = {
        "image": "bingo_atlas.png",
        "size": {"w": ATLAS_SIZE, "h": ATLAS_SIZE},
        "sourceSize": {"w": CANVAS_SIZE, "h": CANVAS_SIZE},
        "frames": frames,
    }
    (PUBLIC_DIR / "bingo_atlas.json").write_text(json.dumps(atlas_json, indent=2), encoding="utf-8")
    return frames


# ---------------------------------------------------------------------------
# Subdivided Deformable Mesh & Skeleton Rig Generation
# ---------------------------------------------------------------------------

def build_grid_mesh(
    rect: Tuple[int, int, int, int],
    uv_rect: Dict[str, float],
    cols: int,
    rows: int,
    weight_fn,
) -> Dict[str, object]:
    """Generate a subdivided grid triangle mesh with vertex UVs, normalized coords, and LBS bone weights."""
    rx, ry, rw, rh = rect
    u0, v0, u1, v1 = uv_rect["u0"], uv_rect["v0"], uv_rect["u1"], uv_rect["v1"]
    vertices: List[float] = []
    uvs: List[float] = []
    normalized: List[float] = []
    weights: List[List[Tuple[str, float]]] = []

    for r in range(rows + 1):
        tv = r / rows
        py = ry + tv * rh
        vv = v0 + tv * (v1 - v0)
        for c in range(cols + 1):
            tu = c / cols
            px = rx + tu * rw
            uu = u0 + tu * (u1 - u0)
            vertices.extend([round(px, 2), round(py, 2)])
            uvs.extend([round(uu, 6), round(vv, 6)])
            normalized.extend([round(tu, 4), round(tv, 4)])
            w = weight_fn(tu, tv, px, py)
            total = sum(v for _, v in w) or 1.0
            weights.append([(b, round(v / total, 4)) for b, v in w if v > 0.001])

    indices: List[int] = []
    stride = cols + 1
    for r in range(rows):
        for c in range(cols):
            i0 = r * stride + c
            i1 = i0 + 1
            i2 = i0 + stride
            i3 = i2 + 1
            indices.extend([i0, i1, i2, i1, i3, i2])

    return {
        "cols": cols,
        "rows": rows,
        "vertices": vertices,
        "uvs": uvs,
        "normalized": normalized,
        "indices": indices,
        "weights": weights,
    }


def build_rig(frames: Dict[str, Dict[str, object]]) -> None:
    bones = [
        {"name": "Root", "parent": None, "x": 512.0, "y": 886.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Shadow", "parent": "Root", "x": 512.0, "y": 884.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Body", "parent": "Root", "x": 512.0, "y": 884.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Cream_L", "parent": "Body", "x": 270.0, "y": 545.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Cream_L_Tip", "parent": "Cream_L", "x": 412.0, "y": 290.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Cream_C", "parent": "Body", "x": 538.0, "y": 535.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Cream_C_Tip", "parent": "Cream_C", "x": 625.0, "y": 315.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Cream_R", "parent": "Body", "x": 765.0, "y": 550.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Cream_R_Tip", "parent": "Cream_R", "x": 850.0, "y": 235.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Face", "parent": "Body", "x": 517.0, "y": 692.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Eye_L", "parent": "Face", "x": 391.0, "y": 662.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Pupil_L", "parent": "Eye_L", "x": 391.0, "y": 662.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Eye_R", "parent": "Face", "x": 644.0, "y": 662.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Pupil_R", "parent": "Eye_R", "x": 644.0, "y": 662.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Mouth", "parent": "Face", "x": 517.0, "y": 722.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Cheek_L", "parent": "Face", "x": 322.0, "y": 730.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Cheek_R", "parent": "Face", "x": 709.0, "y": 728.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Arm_L", "parent": "Body", "x": 195.0, "y": 748.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Hand_L", "parent": "Arm_L", "x": 228.0, "y": 798.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Arm_R", "parent": "Body", "x": 828.0, "y": 748.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
        {"name": "Hand_R", "parent": "Arm_R", "x": 794.0, "y": 800.0, "rotation": 0.0, "sx": 1.0, "sy": 1.0},
    ]

    def smoothstep(t: float) -> float:
        t = max(0.0, min(1.0, t))
        return t * t * (3.0 - 2.0 * t)

    def cream_weights(base_bone: str, tip_bone: str):
        def fn(_tu: float, tv: float, _px: float, _py: float):
            # tv=0 is top tip, tv=1 is base anchored into bun
            tip_w = smoothstep(1.0 - tv) * 0.88
            return [(base_bone, 1.0 - tip_w), (tip_bone, tip_w)]
        return fn

    def arm_weights(arm_bone: str, is_left: bool):
        def fn(tu: float, tv: float, _px: float, _py: float):
            # Inner shoulder blends smoothly with Body
            shoulder_side = tu if is_left else (1.0 - tu)
            body_w = max(0.0, 0.35 * (1.0 - tv) * (1.0 - shoulder_side))
            return [("Body", body_w), (arm_bone, 1.0 - body_w)]
        return fn

    slot_specs = [
        ("Shadow", "Shadow", 4, 2, lambda _u, _v, _x, _y: [("Shadow", 1.0)], "back", None, "shadow"),
        ("Body", "Body", 10, 8, lambda _u, _v, _x, _y: [("Body", 1.0)], "back", None, "body"),
        ("Cream_L", "Cream_L", 6, 8, cream_weights("Cream_L", "Cream_L_Tip"), "back", None, "cream"),
        ("Cream_R", "Cream_R", 6, 8, cream_weights("Cream_R", "Cream_R_Tip"), "back", None, "cream"),
        ("Cream_C", "Cream_C", 6, 8, cream_weights("Cream_C", "Cream_C_Tip"), "back", None, "cream"),
        ("Cheek_L", "Cheek_L", 4, 4, lambda _u, _v, _x, _y: [("Cheek_L", 1.0)], "back", None, "cheek"),
        ("Cheek_R", "Cheek_R", 4, 4, lambda _u, _v, _x, _y: [("Cheek_R", 1.0)], "back", None, "cheek"),
        ("Eye_L", "Eye_L", 6, 6, lambda _u, _v, _x, _y: [("Eye_L", 1.0)], "back", None, "eye"),
        ("Pupil_L", "Pupil_L", 4, 4, lambda _u, _v, _x, _y: [("Pupil_L", 1.0)], "back", "Eye_L", "pupil"),
        ("Eyelid_L", "Eye_L", 6, 4, lambda _u, _v, _x, _y: [("Eye_L", 1.0)], "back", None, "eyelid"),
        ("Eye_R", "Eye_R", 6, 6, lambda _u, _v, _x, _y: [("Eye_R", 1.0)], "back", None, "eye"),
        ("Pupil_R", "Pupil_R", 4, 4, lambda _u, _v, _x, _y: [("Pupil_R", 1.0)], "back", "Eye_R", "pupil"),
        ("Eyelid_R", "Eye_R", 6, 4, lambda _u, _v, _x, _y: [("Eye_R", 1.0)], "back", None, "eyelid"),
        ("Mouth_Closed", "Mouth", 6, 4, lambda _u, _v, _x, _y: [("Mouth", 1.0)], "back", None, "mouthClosed"),
        ("Mouth", "Mouth", 6, 6, lambda _u, _v, _x, _y: [("Mouth", 1.0)], "back", None, "mouthOpen"),
        ("Arm_L", "Arm_L", 4, 4, arm_weights("Arm_L", True), "front", None, "arm"),
        ("Arm_R", "Arm_R", 4, 4, arm_weights("Arm_R", False), "front", None, "arm"),
        ("Hand_L", "Hand_L", 6, 6, lambda _u, _v, _x, _y: [("Hand_L", 1.0)], "front", None, "hand"),
        ("Hand_R", "Hand_R", 6, 6, lambda _u, _v, _x, _y: [("Hand_R", 1.0)], "front", None, "hand"),
    ]

    slots = []
    for name, bone, cols, rows, wfn, render_pass, mask_slot, deform_kind in slot_specs:
        f = frames[name]
        sr = f["sourceRect"]  # type: ignore[index]
        uv = f["uvRect"]  # type: ignore[index]
        mesh = build_grid_mesh((sr["x"], sr["y"], sr["w"], sr["h"]), uv, cols, rows, wfn)
        slots.append(
            {
                "name": name,
                "frame": name,
                "bone": bone,
                "renderPass": render_pass,
                "maskSlot": mask_slot,
                "deformKind": deform_kind,
                "mesh": mesh,
            }
        )

    rig = {
        "version": 1,
        "name": "Bingo",
        "sourceSize": {"w": CANVAS_SIZE, "h": CANVAS_SIZE},
        "groundAnchor": {"x": 512.0, "y": 886.0},
        "bones": bones,
        "slots": slots,
    }
    (PUBLIC_DIR / "bingo.rig.json").write_text(json.dumps(rig, indent=2), encoding="utf-8")


# ---------------------------------------------------------------------------
# Visual Verification Previews
# ---------------------------------------------------------------------------

def render_previews(layer_meta: Dict[str, Dict[str, object]]) -> None:
    # 1. Assembled preview on checkerboard + dark + light strips
    w, h = 1024, 1024
    assembled = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    subprocess.run(
        ["rsvg-convert", "-w", str(w), "-h", str(h), str(SRC_DIR / "bingo_master.svg"), "-o", str(ROOT / "_tmp_master.png")],
        check=True,
    )
    master = Image.open(ROOT / "_tmp_master.png").convert("RGBA")
    (ROOT / "_tmp_master.png").unlink()

    # Build 3-strip comparison (checkerboard, dark slate, warm ivory)
    tile = 24
    bg = Image.new("RGBA", (w, h), (255, 255, 255, 255))
    draw = ImageDraw.Draw(bg)
    for yy in range(0, h, tile):
        for xx in range(0, w, tile):
            if xx < w // 3:
                c = (232, 232, 236, 255) if ((xx // tile + yy // tile) % 2 == 0) else (202, 202, 210, 255)
            elif xx < (2 * w) // 3:
                c = (34, 32, 42, 255)
            else:
                c = (248, 244, 238, 255)
            draw.rectangle([xx, yy, xx + tile, yy + tile], fill=c)

    assembled = Image.alpha_composite(bg, master)
    assembled.save(ROOT / "preview_assembled.png")

    # 2. Separated layers contact sheet
    names = list(layer_meta.keys())
    cols = 5
    rows = math.ceil(len(names) / cols)
    cell = 220
    pad = 16
    grid = Image.new("RGBA", (cols * cell + pad, rows * cell + pad), (32, 30, 38, 255))
    gdraw = ImageDraw.Draw(grid)
    font = ImageFont.load_default()
    for idx, name in enumerate(names):
        r = idx // cols
        c = idx % cols
        cx = pad + c * cell
        cy = pad + r * cell
        # Checkerboard box
        for yy in range(cy, cy + cell - 28, 16):
            for xx in range(cx, cx + cell - pad, 16):
                col = (56, 54, 66, 255) if (((xx + yy) // 16) % 2 == 0) else (46, 44, 54, 255)
                gdraw.rectangle([xx, yy, min(xx + 16, cx + cell - pad), min(yy + 16, cy + cell - 28)], fill=col)
        img: Image.Image = layer_meta[name]["image"]  # type: ignore[assignment]
        thumb = img.copy()
        thumb.thumbnail((cell - pad - 12, cell - 40), Image.Resampling.LANCZOS)
        tx = cx + (cell - pad - thumb.width) // 2
        ty = cy + (cell - 28 - thumb.height) // 2
        grid.alpha_composite(thumb, (tx, ty))
        gdraw.text((cx + 4, cy + cell - 22), name, fill=(235, 232, 240, 255), font=font)

    grid.save(ROOT / "preview_layers_grid.png")


def main() -> None:
    ensure_dirs()
    layers = layer_svgs()
    write_svg_sources(layers)
    layer_meta = rasterize_layers(list(layers.keys()))
    frames = pack_atlas(layer_meta)
    build_rig(frames)
    render_previews(layer_meta)
    print(f"Built {len(layers)} Bingo layers, atlas ({ATLAS_SIZE}x{ATLAS_SIZE}), and rig JSON.")


if __name__ == "__main__":
    main()
