# Bingo Character Assets & 2D Skeletal Runtime Licensing

## Original Character & Visual Assets (`app/assets/bingo/`, `app/public/assets/bingo/`)
- **Author**: Created specifically for the REA-Clack / Bingo desktop pet project.
- **License**: MIT License (same as project), free for offline local bundling and modification.
- **Editable Sources**:
  - `app/assets/bingo/source/*.svg` — Individual layered SVG files on a shared `1024×1024` registration canvas.
  - `app/assets/bingo/source/bingo_master.svg` — Composite master layered SVG.
  - `app/assets/bingo/build_bingo_assets.py` — Deterministic build script generating rasterized PNG layers (`layers/*.png`), packed texture atlas (`bingo_atlas.png`, `bingo_atlas.json`), and skeletal mesh rig (`bingo.rig.json`).

## 2D Skeletal & Deformable Mesh Runtime (`app/src/bingo/`)
- **Implementation**: Zero-dependency, custom TypeScript WebGL + Canvas 2D textured triangle mesh skinning, lattice deformation, spring-damper secondary motion physics, and animation state machine.
- **License**: MIT License. No proprietary Live2D Cubism SDK, Spine Runtime, or remote SaaS dependencies are used.

## Build-Time Tooling (Not Bundled at Runtime)
- `rsvg-convert` (librsvg, LGPL-2.1+) — used only at asset build time to rasterize editable SVG layers into PNGs.
- `Pillow` (PIL, HPND License) — used only at asset build time for atlas packing and preview contact sheets.
