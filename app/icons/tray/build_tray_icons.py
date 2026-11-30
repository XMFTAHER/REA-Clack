#!/usr/bin/env python3
"""Build Bingo menu bar / system tray icons (full-color, monochrome template, and 8 status variants).

Generates:
  - app/icons/tray/source/*.svg (editable 256x256 vector sources)
  - app/icons/tray/export/{color,template,status}/*.png (16..48px multi-size PNGs)
  - app/src-tauri/icons/tray/*.png (44x44 & 32x32 embedded runtime tray icons)
  - app/icons/tray/preview_tray_sheet.png (light/dark bar + status contact sheet)
"""

from __future__ import annotations

import subprocess
from pathlib import Path
from typing import Dict, List, Tuple

from PIL import Image, ImageDraw, ImageFont

TRAY_ROOT = Path(__file__).resolve().parent
APP_DIR = TRAY_ROOT.parent.parent
SRC_DIR = TRAY_ROOT / "source"
EXPORT_DIR = TRAY_ROOT / "export"
TAURI_TRAY_DIR = APP_DIR / "src-tauri" / "icons" / "tray"

VIEW_SIZE = 256


def ensure_dirs() -> None:
    SRC_DIR.mkdir(parents=True, exist_ok=True)
    for sub in ("color", "template", "status"):
        (EXPORT_DIR / sub).mkdir(parents=True, exist_ok=True)
    TAURI_TRAY_DIR.mkdir(parents=True, exist_ok=True)


def wrap_svg(inner: str, defs: str = "") -> str:
    defs_block = f"<defs>\n{defs}\n</defs>" if defs.strip() else ""
    return (
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {VIEW_SIZE} {VIEW_SIZE}" '
        f'width="{VIEW_SIZE}" height="{VIEW_SIZE}">\n'
        f"{defs_block}\n{inner}\n</svg>\n"
    )


# ---------------------------------------------------------------------------
# Full-color Bingo cutout (scaled from 1024x1024 -> 256x256 and optically tuned)
# Transform maps original character bounds (x: 86..934, y: 186..894) cleanly into 256x256:
#   scale = 0.275, tx = -12.8, ty = -24.0
# ---------------------------------------------------------------------------

COLOR_DEFS = """
  <radialGradient id="trayBunGrad" cx="0.36" cy="0.34" r="0.72" fx="0.30" fy="0.28">
    <stop offset="0%" stop-color="#FAD0AB"/>
    <stop offset="38%" stop-color="#EBAC81"/>
    <stop offset="76%" stop-color="#C9855E"/>
    <stop offset="100%" stop-color="#965B40"/>
  </radialGradient>
  <linearGradient id="trayCreamGrad" x1="0.28" y1="0.04" x2="0.72" y2="0.98">
    <stop offset="0%" stop-color="#FFFFFF"/>
    <stop offset="58%" stop-color="#F8F5FA"/>
    <stop offset="100%" stop-color="#DDD2E5"/>
  </linearGradient>
  <linearGradient id="trayFoldGrad" x1="0.2" y1="0.1" x2="0.8" y2="0.95">
    <stop offset="0%" stop-color="#E6DAE9" stop-opacity="0.38"/>
    <stop offset="100%" stop-color="#BFB0CE" stop-opacity="0.72"/>
  </linearGradient>
  <linearGradient id="trayPawGrad" x1="0.35" y1="0.05" x2="0.65" y2="0.98">
    <stop offset="0%" stop-color="#FFFFFF"/>
    <stop offset="56%" stop-color="#F4F1F8"/>
    <stop offset="100%" stop-color="#BEBCD4"/>
  </linearGradient>
  <linearGradient id="trayTongueGrad" x1="0.5" y1="0" x2="0.5" y2="1">
    <stop offset="0%" stop-color="#FF969C"/>
    <stop offset="100%" stop-color="#DC6570"/>
  </linearGradient>
  <filter id="trayDropShadow" x="-15%" y="-15%" width="130%" height="135%">
    <feDropShadow dx="0" dy="3" stdDeviation="3.5" flood-color="#1E100A" flood-opacity="0.28"/>
  </filter>
"""


def bingo_color_group(
    eyes_mode: str = "open",
    mouth_mode: str = "happy",
    extra_overlay: str = "",
) -> str:
    if eyes_mode == "open":
        eyes_svg = """
      <!-- Bold optical eyes for 16-24px legibility -->
      <ellipse cx="388" cy="662" rx="34" ry="48" fill="#3D201E"/>
      <ellipse cx="647" cy="662" rx="34" ry="48" fill="#3D201E"/>
      <ellipse cx="378" cy="642" rx="13" ry="15" fill="#FFFFFF"/>
      <ellipse cx="637" cy="642" rx="13" ry="15" fill="#FFFFFF"/>
        """
    elif eyes_mode == "sleep":
        eyes_svg = """
      <path d="M 352,664 Q 388,690 424,664" fill="none" stroke="#3D201E" stroke-width="16" stroke-linecap="round"/>
      <path d="M 611,664 Q 647,690 683,664" fill="none" stroke="#3D201E" stroke-width="16" stroke-linecap="round"/>
        """
    else:  # pensive / thinking
        eyes_svg = """
      <ellipse cx="388" cy="664" rx="32" ry="42" fill="#3D201E"/>
      <ellipse cx="647" cy="664" rx="32" ry="42" fill="#3D201E"/>
      <ellipse cx="395" cy="646" rx="12" ry="13" fill="#FFFFFF"/>
      <ellipse cx="654" cy="646" rx="12" ry="13" fill="#FFFFFF"/>
        """

    if mouth_mode == "happy":
        mouth_svg = """
      <path d="M 466,695 C 482,690 498,704 517,710 C 536,704 552,690 568,695 C 572,718 564,740 549,754 C 539,738 529,732 517,732 C 505,732 495,738 485,754 C 470,740 462,718 466,695 Z" fill="#4E2528"/>
      <path d="M 485,754 C 495,738 505,732 517,732 C 529,732 539,738 549,754 C 540,770 530,776 517,776 C 504,776 494,770 485,754 Z" fill="url(#trayTongueGrad)"/>
        """
    elif mouth_mode == "sleep":
        mouth_svg = """
      <path d="M 482,714 Q 499,734 517,714 Q 535,734 552,714" fill="none" stroke="#4E2528" stroke-width="14" stroke-linecap="round" stroke-linejoin="round"/>
        """
    else:  # small / thinking / alert
        mouth_svg = """
      <path d="M 486,722 Q 517,706 548,722" fill="none" stroke="#4E2528" stroke-width="14" stroke-linecap="round"/>
        """

    return f"""
  <g filter="url(#trayDropShadow)">
    <g transform="translate(-12.8 -24.0) scale(0.275)">
      <!-- Caramel bread body -->
      <path d="M 96,630 C 102,570 155,472 512,468 C 869,472 922,570 928,630 C 942,728 918,805 868,846 C 806,892 678,894 512,894 C 346,894 218,892 156,846 C 106,805 82,728 96,630 Z" fill="url(#trayBunGrad)"/>
      <!-- Subtle soft rim contrast under cream -->
      <path d="M 94,622 C 145,648 320,586 405,540 C 468,586 592,586 655,558 C 742,600 862,648 930,632 L 930,664 C 856,678 738,630 655,586 C 590,614 466,614 404,570 C 318,614 146,674 94,648 Z" fill="#6F3C2A" opacity="0.34"/>
      <!-- Cream silhouette (3 distinct peaks) -->
      <path d="M 100,628 C 86,580 112,515 178,480 C 178,448 212,418 242,402 C 252,320 342,248 446,232 C 424,288 430,352 486,396 C 535,342 602,296 668,274 C 652,312 658,342 688,354 C 748,292 818,232 868,188 C 886,258 880,356 854,432 C 908,454 934,515 918,572 C 922,604 920,626 912,642 C 860,648 740,598 655,558 C 595,585 465,585 405,540 C 325,585 145,650 100,628 Z" fill="url(#trayCreamGrad)"/>
      <!-- Sculptural cream fold shading -->
      <path d="M 106,620 C 134,580 236,534 388,534 C 400,534 405,537 405,540 C 325,585 152,644 106,620 Z" fill="url(#trayFoldGrad)"/>
      <path d="M 178,480 C 232,462 326,482 396,532 C 330,506 244,500 176,534 C 166,512 170,492 178,480 Z" fill="url(#trayFoldGrad)"/>
      <path d="M 486,396 C 460,428 432,474 416,522 C 446,486 500,456 568,458 C 534,434 504,414 486,396 Z" fill="url(#trayFoldGrad)"/>
      <path d="M 688,354 C 718,386 774,418 852,434 C 814,458 748,472 686,464 C 658,432 666,382 688,354 Z" fill="url(#trayFoldGrad)"/>
      <path d="M 656,556 C 722,522 832,524 904,588 C 912,604 914,626 910,640 C 858,646 740,598 656,556 Z" fill="url(#trayFoldGrad)"/>
      <!-- Rosy blushes -->
      <ellipse cx="322" cy="730" rx="50" ry="25" fill="#EA9088" opacity="0.82"/>
      <ellipse cx="709" cy="728" rx="50" ry="25" fill="#E38880" opacity="0.82"/>
      {eyes_svg}
      {mouth_svg}
      <!-- Cute plump paws -->
      <path d="M 142,798 C 142,744 184,710 232,716 C 246,718 256,724 263,731 C 272,728 284,734 289,745 C 298,747 308,756 310,770 C 316,792 314,818 304,840 C 290,868 252,882 214,880 C 168,876 142,844 142,798 Z" fill="url(#trayPawGrad)"/>
      <path d="M 880,800 C 880,746 838,714 790,720 C 776,722 766,728 759,735 C 750,732 738,738 733,749 C 724,751 714,760 712,774 C 706,796 708,822 718,842 C 732,870 770,884 808,882 C 854,878 880,846 880,800 Z" fill="url(#trayPawGrad)"/>
    </g>
  </g>
  {extra_overlay}
    """


def template_svg(ink_color: str) -> str:
    """Monochrome template silhouette matching the center strip of the reference image."""
    inner = f"""
  <g transform="translate(-12.8 -22.0) scale(0.275)">
    <!-- Solid cream crown silhouette -->
    <path d="M 96,626 C 82,578 110,510 176,476 C 178,444 212,414 242,398 C 254,316 344,244 448,228 C 426,284 432,348 486,394 C 536,340 604,294 670,272 C 654,310 660,342 690,354 C 750,292 820,232 870,186 C 890,256 882,354 856,430 C 910,452 938,512 920,570 C 926,602 924,624 914,642 C 862,648 740,596 655,556 C 595,585 465,585 405,538 C 325,585 145,648 100,628 Z" fill="{ink_color}"/>
    <!-- Bold rounded bun outline with open face cavity -->
    <path d="M 114,648 C 102,732 126,804 176,842 C 232,882 346,884 512,884 C 678,884 792,882 848,842 C 898,804 922,732 910,648" fill="none" stroke="{ink_color}" stroke-width="52" stroke-linecap="round" stroke-linejoin="round"/>
    <!-- Eyes & cute mouth -->
    <ellipse cx="386" cy="686" rx="34" ry="42" fill="{ink_color}"/>
    <ellipse cx="648" cy="686" rx="34" ry="42" fill="{ink_color}"/>
    <path d="M 468,742 Q 492,768 517,738 Q 542,768 566,742" fill="none" stroke="{ink_color}" stroke-width="34" stroke-linecap="round" stroke-linejoin="round"/>
    <!-- Bold rounded bottom paw silhouettes -->
    <circle cx="222" cy="816" r="78" fill="{ink_color}"/>
    <circle cx="802" cy="816" r="78" fill="{ink_color}"/>
  </g>
    """
    return wrap_svg(inner)


def status_badges() -> Dict[str, Tuple[str, str, str]]:
    """Return variant_name -> (eyes_mode, mouth_mode, overlay_svg)."""
    return {
        "default": ("open", "happy", ""),
        "thinking": (
            "thinking",
            "small",
            """
  <g transform="translate(178 14)">
    <circle cx="32" cy="32" r="30" fill="#1D273B" opacity="0.18"/>
    <path d="M 17,22 C 17,11 26,5 36,5 C 46,5 54,12 54,22 C 54,30 47,35 41,39 C 37,42 36,45 36,50" fill="none" stroke="#53A8FF" stroke-width="11" stroke-linecap="round"/>
    <circle cx="36" cy="66" r="6.5" fill="#53A8FF"/>
  </g>
            """,
        ),
        "sleep": (
            "sleep",
            "sleep",
            """
  <g transform="translate(168 14)">
    <path d="M 4,40 L 28,40 L 4,64 L 28,64" fill="none" stroke="#5DA9FF" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="M 38,8 L 72,8 L 38,44 L 72,44" fill="none" stroke="#6BB5FF" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
            """,
        ),
        "alert": (
            "open",
            "small",
            """
  <g>
    <path d="M 88,30 L 100,52" stroke="#F8C846" stroke-width="11" stroke-linecap="round"/>
    <path d="M 128,16 L 128,44" stroke="#F8C846" stroke-width="11" stroke-linecap="round"/>
    <path d="M 168,30 L 156,52" stroke="#F8C846" stroke-width="11" stroke-linecap="round"/>
  </g>
            """,
        ),
        "busy": (
            "open",
            "happy",
            """
  <g transform="translate(154 148)">
    <circle cx="46" cy="46" r="44" fill="#FFFFFF" opacity="0.92"/>
    <circle cx="46" cy="46" r="36" fill="none" stroke="#DCE9F8" stroke-width="12"/>
    <path d="M 46,10 A 36,36 0 1 1 13,60" fill="none" stroke="#3688F0" stroke-width="12" stroke-linecap="round"/>
  </g>
            """,
        ),
        "running": (
            "open",
            "happy",
            """
  <g transform="translate(154 148)">
    <circle cx="46" cy="46" r="44" fill="#2CC978" stroke="#FFFFFF" stroke-width="6"/>
    <path d="M 35,27 L 67,46 L 35,65 Z" fill="#FFFFFF" stroke="#FFFFFF" stroke-width="4" stroke-linejoin="round"/>
  </g>
            """,
        ),
        "error": (
            "open",
            "small",
            """
  <g transform="translate(154 148)">
    <circle cx="46" cy="46" r="44" fill="#EF4B42" stroke="#FFFFFF" stroke-width="6"/>
    <rect x="40" y="21" width="12" height="31" rx="6" fill="#FFFFFF"/>
    <circle cx="46" cy="65" r="6.8" fill="#FFFFFF"/>
  </g>
            """,
        ),
        "update": (
            "open",
            "happy",
            """
  <g transform="translate(154 148)">
    <circle cx="46" cy="46" r="44" fill="#3688F0" stroke="#FFFFFF" stroke-width="6"/>
    <path d="M 27,42 A 20,20 0 0 1 62,33" fill="none" stroke="#FFFFFF" stroke-width="7.5" stroke-linecap="round"/>
    <path d="M 64,23 L 65,37 L 51,36 Z" fill="#FFFFFF"/>
    <path d="M 65,50 A 20,20 0 0 1 30,59" fill="none" stroke="#FFFFFF" stroke-width="7.5" stroke-linecap="round"/>
    <path d="M 28,69 L 27,55 L 41,56 Z" fill="#FFFFFF"/>
  </g>
            """,
        ),
    }


def rsvg_png(svg_path: Path, png_path: Path, size: int) -> None:
    subprocess.run(
        ["rsvg-convert", "-w", str(size), "-h", str(size), str(svg_path), "-o", str(png_path)],
        check=True,
    )


def build_all() -> None:
    ensure_dirs()

    # 1. Color SVG + sizes
    color_svg = SRC_DIR / "tray-color.svg"
    color_svg.write_text(wrap_svg(bingo_color_group("open", "happy"), COLOR_DEFS), encoding="utf-8")
    for sz in (16, 18, 20, 24, 32, 36, 40, 44, 48):
        rsvg_png(color_svg, EXPORT_DIR / "color" / f"tray-color-{sz}.png", sz)

    # 2. Monochrome template SVGs (black mask for macOS template tinting + white preview)
    tmpl_svg = SRC_DIR / "tray-template.svg"
    tmpl_svg.write_text(template_svg("#000000"), encoding="utf-8")
    tmpl_white_svg = SRC_DIR / "tray-template-white.svg"
    tmpl_white_svg.write_text(template_svg("#FFFFFF"), encoding="utf-8")
    for sz in (16, 18, 20, 24, 32, 36, 40, 44, 48):
        rsvg_png(tmpl_svg, EXPORT_DIR / "template" / f"tray-template-{sz}.png", sz)
        rsvg_png(tmpl_white_svg, EXPORT_DIR / "template" / f"tray-template-white-{sz}.png", sz)

    # 3. 8 Status variants (44x44 for macOS + 32x32 for Windows)
    badges = status_badges()
    for name, (eyes, mouth, overlay) in badges.items():
        svg_path = SRC_DIR / f"tray-status-{name}.svg"
        svg_path.write_text(wrap_svg(bingo_color_group(eyes, mouth, overlay), COLOR_DEFS), encoding="utf-8")
        for sz in (32, 36, 44):
            rsvg_png(svg_path, EXPORT_DIR / "status" / f"tray-status-{name}-{sz}.png", sz)
        # Runtime embedded 44x44 (macOS) & 32x32 (Windows) PNGs
        rsvg_png(svg_path, TAURI_TRAY_DIR / f"tray-status-{name}.png", 44)
        rsvg_png(svg_path, TAURI_TRAY_DIR / f"tray-status-{name}-32.png", 32)

    # Copy core runtime icons into src-tauri/icons/tray/
    for src_name, dst_name in [
        ("color/tray-color-44.png", "tray-color-44.png"),
        ("color/tray-color-32.png", "tray-color-32.png"),
        ("template/tray-template-44.png", "tray-template-44.png"),
        ("template/tray-template-32.png", "tray-template-32.png"),
        ("template/tray-template-white-32.png", "tray-template-white-32.png"),
    ]:
        (TAURI_TRAY_DIR / dst_name).write_bytes((EXPORT_DIR / src_name).read_bytes())

    # 4. Build visual contact sheet matching the reference presentation
    render_preview_sheet(list(badges.keys()))
    print("Built Bingo tray icon SVGs, multi-size exports, Tauri embedded PNGs, and preview_tray_sheet.png.")


def render_preview_sheet(status_names: List[str]) -> None:
    W, H = 1280, 420
    sheet = Image.new("RGBA", (W, H), (28, 30, 42, 255))
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()

    # Left panel: Light macOS menu bar strip (24, 20, 18, 16)
    draw.rounded_rectangle([24, 36, 410, 290], radius=16, fill=(242, 240, 244, 255))
    draw.text((38, 50), "Light Menu Bar (Color 24/20/18/16px)", fill=(70, 66, 78, 255), font=font)
    x = 56
    for sz in (24, 20, 18, 16):
        im = Image.open(EXPORT_DIR / "color" / f"tray-color-{sz}.png").convert("RGBA")
        # Paste 1:1 native px and 2x magnified preview below
        sheet.alpha_composite(im, (x, 118 - sz // 2))
        big = Image.open(EXPORT_DIR / "color" / f"tray-color-{sz * 2}.png").convert("RGBA")
        sheet.alpha_composite(big, (x - sz // 2, 180))
        draw.text((x - 4, 252), f"{sz}px", fill=(85, 80, 95, 255), font=font)
        x += 88

    # Center panel: Dark macOS menu bar strip (Template White 24, 20, 18, 16)
    draw.rounded_rectangle([430, 36, 816, 290], radius=16, fill=(22, 23, 30, 255))
    draw.text((444, 50), "Dark Menu Bar (Template 24/20/18/16px)", fill=(195, 192, 206, 255), font=font)
    x = 462
    for sz in (24, 20, 18, 16):
        im = Image.open(EXPORT_DIR / "template" / f"tray-template-white-{sz}.png").convert("RGBA")
        sheet.alpha_composite(im, (x, 118 - sz // 2))
        big = Image.open(EXPORT_DIR / "template" / f"tray-template-white-{sz * 2}.png").convert("RGBA")
        sheet.alpha_composite(big, (x - sz // 2, 180))
        draw.text((x - 4, 252), f"{sz}px", fill=(180, 178, 192, 255), font=font)
        x += 88

    # Right panel: 8 Status variants (both 18px actual + 44px @2x)
    draw.rounded_rectangle([836, 36, 1256, 384], radius=16, fill=(36, 38, 52, 255))
    draw.text((854, 50), "Status Variants (18px & 44px@2x)", fill=(205, 204, 218, 255), font=font)
    for idx, name in enumerate(status_names):
        col = idx % 4
        row = idx // 4
        cx = 868 + col * 94
        cy = 96 + row * 140
        im44 = Image.open(EXPORT_DIR / "status" / f"tray-status-{name}-44.png").convert("RGBA")
        im18 = im44.resize((18, 18), Image.Resampling.LANCZOS)
        sheet.alpha_composite(im44, (cx, cy))
        sheet.alpha_composite(im18, (cx + 13, cy + 56))
        draw.text((cx, cy + 84), name, fill=(210, 208, 224, 255), font=font)

    sheet.save(TRAY_ROOT / "preview_tray_sheet.png")


if __name__ == "__main__":
    build_all()
