#!/usr/bin/env node
/**
 * Converts Pig_Live2D Cubism v3 model assets into a normalized REA-Clack
 * Universal Pet Pack under `app/public/assets/pets/pig/`.
 *
 * Usage:
 *   node app/tools/convert_pig_pet.mjs --src <path/to/Pig_Live2D> [--out <out_dir>]
 *   PIG_LIVE2D_DIR=<path/to/Pig_Live2D> node app/tools/convert_pig_pet.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WORKTREE_ROOT = path.resolve(__dirname, "../..");
const DEFAULT_OUT = path.join(WORKTREE_ROOT, "app/public/assets/pets/pig");

function resolveDefaultSrc() {
  const candidates = [
    process.env.PIG_LIVE2D_DIR,
    path.join(WORKTREE_ROOT, "Pig_Live2D"),
    path.resolve(WORKTREE_ROOT, "../Pig_Live2D"),
  ].filter(Boolean);
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, "model/Pig_Live2D.rig.json"))) {
      return path.resolve(dir);
    }
  }
  return "";
}

function parseArgs(argv) {
  let src = "";
  let out = DEFAULT_OUT;
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === "--src" && argv[i + 1]) {
      src = path.resolve(argv[++i]);
    } else if (argv[i] === "--out" && argv[i + 1]) {
      out = path.resolve(argv[++i]);
    }
  }
  if (!src) {
    src = resolveDefaultSrc();
  }
  if (!src || !fs.existsSync(path.join(src, "model/Pig_Live2D.rig.json"))) {
    throw new Error(
      "Pig_Live2D source directory not found. Pass --src <path/to/Pig_Live2D> or set PIG_LIVE2D_DIR.",
    );
  }
  return { src, out };
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(obj, null, 2) + "\n", "utf8");
}

function round(n, digits = 6) {
  const f = Math.pow(10, digits);
  return Math.round(n * f) / f;
}

// --- Cubism Motion3 Curve Evaluator ---

function cubicBezier1D(p0, p1, p2, p3, t) {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 + t * t * t * p3;
}

function evaluateCubismSegments(segments, time) {
  if (!segments || segments.length < 2) return 0;
  let t0 = segments[0];
  let v0 = segments[1];
  if (time <= t0) return v0;

  let i = 2;
  while (i < segments.length) {
    const segType = segments[i];
    if (segType === 1) {
      const cp1t = segments[i + 1];
      const cp1v = segments[i + 2];
      const cp2t = segments[i + 3];
      const cp2v = segments[i + 4];
      const t1 = segments[i + 5];
      const v1 = segments[i + 6];
      if (time <= t1) {
        const span = t1 - t0;
        if (span <= 1e-6) return v1;
        let lo = 0;
        let hi = 1;
        for (let k = 0; k < 8; k++) {
          const mid = (lo + hi) * 0.5;
          const tm = cubicBezier1D(t0, cp1t, cp2t, t1, mid);
          if (tm < time) lo = mid;
          else hi = mid;
        }
        const u = (lo + hi) * 0.5;
        return cubicBezier1D(v0, cp1v, cp2v, v1, u);
      }
      t0 = t1;
      v0 = v1;
      i += 7;
    } else {
      const t1 = segments[i + 1];
      const v1 = segments[i + 2];
      if (time <= t1) {
        const span = t1 - t0;
        if (span <= 1e-6) return v1;
        if (segType === 2) return v0;
        if (segType === 3) return v1;
        return v0 + (v1 - v0) * ((time - t0) / span);
      }
      t0 = t1;
      v0 = v1;
      i += 3;
    }
  }
  return v0;
}

function convertMotion3ToClip(motionJson, { loopOverride, nextState, transitionSec = 0.24, excludeIds = [] } = {}) {
  const duration = round(motionJson.Meta?.Duration ?? 1.0, 4);
  const loop = loopOverride ?? Boolean(motionJson.Meta?.Loop ?? true);
  const exclude = new Set(excludeIds);
  const tracks = {};

  for (const curve of motionJson.Curves ?? []) {
    if (exclude.has(curve.Id)) continue;
    const segs = curve.Segments;
    if (!segs || segs.length < 2) continue;

    // Collect key times from Cubism segments + midpoints of curved segments for smooth Hermite sampling
    const sampleTimes = new Set([segs[0]]);
    let tPrev = segs[0];
    let i = 2;
    while (i < segs.length) {
      const segType = segs[i];
      if (segType === 1) {
        const tNext = segs[i + 5];
        if (tNext > tPrev + 0.02) {
          sampleTimes.add(round((tPrev + tNext) * 0.5, 4));
        }
        sampleTimes.add(round(tNext, 4));
        tPrev = tNext;
        i += 7;
      } else {
        const tNext = segs[i + 1];
        sampleTimes.add(round(tNext, 4));
        tPrev = tNext;
        i += 3;
      }
    }

    const sortedTimes = Array.from(sampleTimes).sort((a, b) => a - b);
    const keys = sortedTimes.map((t) => ({
      t: round(t, 4),
      v: round(evaluateCubismSegments(segs, t), 4),
    }));

    // Deduplicate redundant constant tracks into base if only 2 identical points
    if (keys.length >= 2) {
      tracks[curve.Id] = keys;
    }
  }

  const clip = {
    loop,
    duration,
    ...(nextState ? { nextState } : {}),
    transitionSec,
    base: {},
    tracks,
  };
  return clip;
}

// --- Mesh Grid Builder ---

function buildGridMesh(canvasPos, uvRect, cols, rows, weightFn) {
  const vertices = [];
  const uvs = [];
  const normalized = [];
  const weights = [];
  const indices = [];

  const w = canvasPos.right - canvasPos.x;
  const h = canvasPos.bottom - canvasPos.y;
  const uSpan = uvRect.u1 - uvRect.u0;
  const vSpan = uvRect.v1 - uvRect.v0;

  for (let r = 0; r <= rows; r++) {
    const nv = r / rows;
    for (let c = 0; c <= cols; c++) {
      const nu = c / cols;
      vertices.push(round(canvasPos.x + nu * w, 3), round(canvasPos.y + nv * h, 3));
      uvs.push(round(uvRect.u0 + nu * uSpan, 6), round(uvRect.v0 + nv * vSpan, 6));
      normalized.push(round(nu, 4), round(nv, 4));
      weights.push(weightFn(nu, nv));
    }
  }

  const stride = cols + 1;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const tl = r * stride + c;
      const tr = tl + 1;
      const bl = tl + stride;
      const br = bl + 1;
      indices.push(tl, tr, bl, tr, br, bl);
    }
  }

  return { cols, rows, vertices, uvs, normalized, indices, weights };
}

function armWeightFn(armBone) {
  // Smooth blend from Body at shoulder (nv=0) to 100% armBone along the 6-row shaft
  return (_nu, nv) => {
    if (nv >= 0.45) return [[armBone, 1]];
    const armW = round(0.65 + (nv / 0.45) * 0.35, 4);
    const bodyW = round(1 - armW, 4);
    return bodyW > 0.001 ? [["Body", bodyW], [armBone, armW]] : [[armBone, 1]];
  };
}

function earWeightFn(earBone) {
  return (_nu, nv) => {
    if (nv <= 0.01) return [["Head", 0.25], [earBone, 0.75]];
    if (nv < 0.34) {
      const w = round(0.75 + (nv / 0.34) * 0.25, 4);
      return [["Head", round(1 - w, 4)], [earBone, w]];
    }
    return [[earBone, 1]];
  };
}

function tailWeightFn() {
  return (nu, _nv) => {
    if (nu <= 0.01) return [["Body", 0.25], ["Tail", 0.75]];
    if (nu < 0.34) {
      const w = round(0.75 + (nu / 0.34) * 0.25, 4);
      return [["Body", round(1 - w, 4)], ["Tail", w]];
    }
    return [["Tail", 1]];
  };
}

function solidWeightFn(boneName) {
  return () => [[boneName, 1]];
}

// --- Pig SVG Avatar ---

const PIG_AVATAR_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
  <defs>
    <radialGradient id="pigSkin" cx="0.45" cy="0.38" r="0.68">
      <stop offset="0%" stop-color="#FFE0E6"/>
      <stop offset="68%" stop-color="#FFC6D0"/>
      <stop offset="100%" stop-color="#F7AEB9"/>
    </radialGradient>
  </defs>
  <!-- Left & Right Ears -->
  <path d="M18,22 C11,16 7,22 9,29 C10,33 14,34 18,30 Z" fill="#FBB9C5" stroke="#22191B" stroke-width="2.2" stroke-linejoin="round"/>
  <path d="M46,22 C53,16 57,22 55,29 C54,33 50,34 46,30 Z" fill="#FBB9C5" stroke="#22191B" stroke-width="2.2" stroke-linejoin="round"/>
  <!-- Head -->
  <ellipse cx="32" cy="36" rx="20" ry="17.5" fill="url(#pigSkin)" stroke="#22191B" stroke-width="2.2"/>
  <!-- Cheeks -->
  <ellipse cx="18.5" cy="40.5" rx="4.2" ry="3.1" fill="#FF92A5" opacity="0.72"/>
  <ellipse cx="45.5" cy="40.5" rx="4.2" ry="3.1" fill="#FF92A5" opacity="0.72"/>
  <!-- Eyes -->
  <circle cx="23.5" cy="34.5" r="2.3" fill="#1E1718"/>
  <circle cx="40.5" cy="34.5" r="2.3" fill="#1E1718"/>
  <circle cx="22.8" cy="33.7" r="0.75" fill="#FFF"/>
  <circle cx="39.8" cy="33.7" r="0.75" fill="#FFF"/>
  <!-- Snout -->
  <ellipse cx="32" cy="39.5" rx="7.2" ry="4.9" fill="#F897A8" stroke="#22191B" stroke-width="2"/>
  <ellipse cx="29.4" cy="39.5" rx="1.2" ry="1.7" fill="#22191B"/>
  <ellipse cx="34.6" cy="39.5" rx="1.2" ry="1.7" fill="#22191B"/>
  <!-- Little Hooves -->
  <ellipse cx="22.5" cy="53.5" rx="4.2" ry="3.1" fill="#FFC6D0" stroke="#22191B" stroke-width="2"/>
  <ellipse cx="41.5" cy="53.5" rx="4.2" ry="3.1" fill="#FFC6D0" stroke="#22191B" stroke-width="2"/>
</svg>
`;

// --- Main Conversion ---

function convertPig(srcDir, outDir) {
  const pigRig = readJson(path.join(srcDir, "model/Pig_Live2D.rig.json"));
  const pigAtlas = readJson(path.join(srcDir, "textures/texture_00.atlas.json"));
  const walkingMeta = readJson(path.join(srcDir, "motions/walking/walking.json"));

  const expNormal = readJson(path.join(srcDir, "expressions/normal.exp3.json"));
  const expTyping = readJson(path.join(srcDir, "expressions/typing.exp3.json"));
  const expSleeping = readJson(path.join(srcDir, "expressions/sleeping.exp3.json"));

  const motionIdle = readJson(path.join(srcDir, "motions/idle.motion3.json"));
  const motionTyping = readJson(path.join(srcDir, "motions/typing.motion3.json"));
  const motionMouse = readJson(path.join(srcDir, "motions/mouse.motion3.json"));
  const motionSleeping = readJson(path.join(srcDir, "motions/sleeping.motion3.json"));
  const motionPrivacy = readJson(path.join(srcDir, "motions/privacy.motion3.json"));

  const anchors = pigRig.anchors;
  const srcW = pigRig.canvasSize.w;
  const srcH = pigRig.canvasSize.h;
  const groundAnchor = { x: anchors.Ground_Line.px[0], y: anchors.Ground_Line.px[1] };

  // 1. Convert atlas.json + copy atlas.png
  const frames = {};
  for (const [name, f] of Object.entries(pigAtlas.frames)) {
    frames[name] = {
      atlasRect: { x: f.x, y: f.y, w: f.w, h: f.h },
      sourceRect: {
        x: f.canvasPos.x,
        y: f.canvasPos.y,
        w: f.canvasPos.right - f.canvasPos.x,
        h: f.canvasPos.bottom - f.canvasPos.y,
      },
      uvRect: {
        u0: f.uv.u0,
        v0: f.uv.v0,
        u1: f.uv.u1,
        v1: f.uv.v1,
      },
    };
  }

  const normalizedAtlas = {
    image: "atlas.png",
    size: pigAtlas.size,
    sourceSize: pigAtlas.canvasSize,
    frames,
  };

  // 2. Build normalized rig.json (bones + slots + data-driven bindings/physics/rules)
  const pawLeftCenter = {
    x: round((pigAtlas.frames.Paw_Left.canvasPos.x + pigAtlas.frames.Paw_Left.canvasPos.right) * 0.5, 2),
    y: round((pigAtlas.frames.Paw_Left.canvasPos.y + pigAtlas.frames.Paw_Left.canvasPos.bottom) * 0.5, 2),
  };
  const pawRightCenter = {
    x: round((pigAtlas.frames.Paw_Right.canvasPos.x + pigAtlas.frames.Paw_Right.canvasPos.right) * 0.5, 2),
    y: round((pigAtlas.frames.Paw_Right.canvasPos.y + pigAtlas.frames.Paw_Right.canvasPos.bottom) * 0.5, 2),
  };

  const bones = [
    { name: "Root", parent: null, x: groundAnchor.x, y: groundAnchor.y, rotation: 0, sx: 1, sy: 1 },
    { name: "Body", parent: "Root", x: anchors.Torso_Center.px[0], y: anchors.Torso_Center.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Belly", parent: "Body", x: anchors.Belly_Center.px[0], y: anchors.Belly_Center.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Leg_Left", parent: "Body", x: anchors.Hind_Foot_L.px[0], y: anchors.Hind_Foot_L.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Leg_Right", parent: "Body", x: anchors.Hind_Foot_R.px[0], y: anchors.Hind_Foot_R.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Tail", parent: "Body", x: anchors.Tail_Root.px[0], y: anchors.Tail_Root.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Arm_Left", parent: "Body", x: anchors.Shoulder_L.px[0], y: anchors.Shoulder_L.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Paw_Left", parent: "Arm_Left", x: pawLeftCenter.x, y: pawLeftCenter.y, rotation: 0, sx: 1, sy: 1 },
    { name: "Arm_Right", parent: "Body", x: anchors.Shoulder_R.px[0], y: anchors.Shoulder_R.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Paw_Right", parent: "Arm_Right", x: pawRightCenter.x, y: pawRightCenter.y, rotation: 0, sx: 1, sy: 1 },
    { name: "Head", parent: "Root", x: anchors.Neck_Pivot.px[0], y: anchors.Neck_Pivot.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Ear_Left", parent: "Head", x: anchors.Ear_Root_L.px[0], y: anchors.Ear_Root_L.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Ear_Right", parent: "Head", x: anchors.Ear_Root_R.px[0], y: anchors.Ear_Root_R.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Face", parent: "Head", x: 512, y: 420, rotation: 0, sx: 1, sy: 1 },
    { name: "Eye_Left", parent: "Face", x: anchors.Eye_Center_L.px[0], y: anchors.Eye_Center_L.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Eye_Right", parent: "Face", x: anchors.Eye_Center_R.px[0], y: anchors.Eye_Center_R.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Nose", parent: "Face", x: anchors.Nose_Center.px[0], y: anchors.Nose_Center.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Mouth", parent: "Face", x: anchors.Mouth_Point.px[0], y: anchors.Mouth_Point.px[1], rotation: 0, sx: 1, sy: 1 },
    { name: "Effect_Sleep", parent: "Root", x: 816, y: 144, rotation: 0, sx: 1, sy: 1 },
  ];

  // Explicit slot order: back pass (body/head/face/effects) then front pass (arms + paws above keyboard/mouse)
  const slotSpecs = [
    { name: "Tail_Curl", bone: "Tail", pass: "back", kind: "tail", cols: 4, rows: 4, wf: tailWeightFn() },
    { name: "Leg_Left", bone: "Leg_Left", pass: "back", kind: "leg", cols: 4, rows: 4 },
    { name: "Leg_Right", bone: "Leg_Right", pass: "back", kind: "leg", cols: 4, rows: 4 },
    { name: "Body_Base", bone: "Body", pass: "back", kind: "body", cols: 6, rows: 6 },
    { name: "Body_Shadow", bone: "Body", pass: "back", kind: "body", cols: 6, rows: 6 },
    { name: "Body_Highlight", bone: "Body", pass: "back", kind: "body", cols: 4, rows: 4 },
    { name: "Belly_White", bone: "Belly", pass: "back", kind: "belly", cols: 4, rows: 4 },
    { name: "Head_Base", bone: "Head", pass: "back", kind: "head", cols: 6, rows: 6 },
    { name: "Head_Shadow", bone: "Head", pass: "back", kind: "head", cols: 4, rows: 4 },
    { name: "Head_Highlight", bone: "Head", pass: "back", kind: "head", cols: 4, rows: 4 },
    { name: "Ear_Left", bone: "Ear_Left", pass: "back", kind: "ear", cols: 4, rows: 4, wf: earWeightFn("Ear_Left") },
    { name: "Ear_Right", bone: "Ear_Right", pass: "back", kind: "ear", cols: 4, rows: 4, wf: earWeightFn("Ear_Right") },
    { name: "Blush_Left", bone: "Face", pass: "back", kind: "cheek", cols: 4, rows: 4 },
    { name: "Blush_Right", bone: "Face", pass: "back", kind: "cheek", cols: 4, rows: 4 },
    { name: "Eye_Left", bone: "Eye_Left", pass: "back", kind: "eye", cols: 4, rows: 4 },
    { name: "Eye_Left_Closed", bone: "Eye_Left", pass: "back", kind: "eyelid", cols: 4, rows: 4 },
    { name: "Eye_Right", bone: "Eye_Right", pass: "back", kind: "eye", cols: 4, rows: 4 },
    { name: "Eye_Right_Closed", bone: "Eye_Right", pass: "back", kind: "eyelid", cols: 4, rows: 4 },
    { name: "Nose", bone: "Nose", pass: "back", kind: "nose", cols: 4, rows: 4 },
    { name: "Nose_Left", bone: "Nose", pass: "back", kind: "nose", cols: 4, rows: 4 },
    { name: "Nose_Right", bone: "Nose", pass: "back", kind: "nose", cols: 4, rows: 4 },
    { name: "Mouth", bone: "Mouth", pass: "back", kind: "mouth", cols: 4, rows: 4 },
    { name: "Mouth_Sleeping", bone: "Mouth", pass: "back", kind: "mouth", cols: 4, rows: 4 },
    { name: "Sleep_Effect", bone: "Effect_Sleep", pass: "back", kind: "effect", cols: 2, rows: 2 },
    { name: "Typing_Effect", bone: "Root", pass: "back", kind: "effect", cols: 2, rows: 2 },
    { name: "Interaction_Effect", bone: "Root", pass: "back", kind: "effect", cols: 2, rows: 2 },
    // Front pass: front arms & paws render ABOVE virtual keyboard & mouse
    { name: "Arm_Left", bone: "Arm_Left", pass: "front", kind: "arm", cols: 2, rows: 6, wf: armWeightFn("Arm_Left") },
    { name: "Arm_Right", bone: "Arm_Right", pass: "front", kind: "arm", cols: 2, rows: 6, wf: armWeightFn("Arm_Right") },
    { name: "Paw_Left", bone: "Paw_Left", pass: "front", kind: "hand", cols: 4, rows: 4 },
    { name: "Paw_Right", bone: "Paw_Right", pass: "front", kind: "hand", cols: 4, rows: 4 },
  ];

  const slots = slotSpecs.map((spec) => {
    const f = pigAtlas.frames[spec.name];
    if (!f) throw new Error(`Missing atlas frame for slot ${spec.name}`);
    return {
      name: spec.name,
      frame: spec.name,
      bone: spec.bone,
      renderPass: spec.pass,
      maskSlot: null,
      deformKind: spec.kind,
      mesh: buildGridMesh(f.canvasPos, f.uv, spec.cols, spec.rows, spec.wf ?? solidWeightFn(spec.bone)),
    };
  });

  const normalizedRig = {
    version: 1,
    name: "Pig_Live2D",
    sourceSize: { w: srcW, h: srcH },
    groundAnchor,
    bones,
    slots,
    pawIK: {
      leftArmBone: "Arm_Left",
      leftHandBone: "Paw_Left",
      rightArmBone: "Arm_Right",
      rightHandBone: "Paw_Right",
      maxReach: 520,
      stretchLimit: 4.6,
      handAimScale: 0.25,
    },
    boneBindings: {
      Body: [
        { param: "ParamBodyOffsetX", axis: "dx", scale: 1 },
        { param: "ParamBodyOffsetY", axis: "dy", scale: 1 },
        { param: "ParamBodyAngle", axis: "drot", scale: 1, unit: "deg" },
        { param: "ParamBodyBreath", axis: "sx", ref: 0.5, scale: 0.036 },
        { param: "ParamBodyBreath", axis: "sy", ref: 0.5, scale: 0.044 },
      ],
      Tail: [
        { param: "ParamTailAngle", axis: "drot", scale: 1, unit: "deg" },
      ],
      Arm_Left: [
        { param: "ParamArmLAngle", axis: "drot", scale: 1, unit: "deg" },
      ],
      Arm_Right: [
        { param: "ParamArmRAngle", axis: "drot", scale: 1, unit: "deg" },
      ],
      Head: [
        { param: "ParamBodyOffsetX", axis: "dx", scale: 0.92 },
        { param: "ParamBodyOffsetY", axis: "dy", scale: 0.92 },
        { param: "ParamAngleX", axis: "dx", scale: 0.4667 },
        { param: "ParamAngleY", axis: "dy", scale: -0.5 },
        { param: "ParamAngleZ", axis: "drot", scale: 1, unit: "deg" },
        { param: "ParamBodyAngle", axis: "drot", scale: 0.55, unit: "deg" },
      ],
      Ear_Left: [
        { param: "ParamAngleX", axis: "dx", scale: -0.2667, clampMin: -10, clampMax: 10 },
        { param: "ParamEarL", axis: "drot", scale: 1, unit: "deg" },
      ],
      Ear_Right: [
        { param: "ParamAngleX", axis: "dx", scale: -0.2667, clampMin: -10, clampMax: 10 },
        { param: "ParamEarR", axis: "drot", scale: 1, unit: "deg" },
      ],
      Face: [
        { param: "ParamAngleX", axis: "dx", scale: 0.5333 },
        { param: "ParamAngleY", axis: "dy", scale: -0.6 },
      ],
      Eye_Left: [
        { param: "ParamEyeBallX", axis: "dx", scale: 5.0 },
        { param: "ParamEyeBallY", axis: "dy", scale: -4.5 },
        { param: "ParamEyeLOpen", axis: "sx", scale: 0.08, mode: "oneMinusClamped", clampMin: 0, clampMax: 1 },
        { param: "ParamEyeLOpen", axis: "sy", scale: 1, mode: "set", clampMin: 0.15, clampMax: 1.15 },
      ],
      Eye_Right: [
        { param: "ParamEyeBallX", axis: "dx", scale: 5.0 },
        { param: "ParamEyeBallY", axis: "dy", scale: -4.5 },
        { param: "ParamEyeROpen", axis: "sx", scale: 0.08, mode: "oneMinusClamped", clampMin: 0, clampMax: 1 },
        { param: "ParamEyeROpen", axis: "sy", scale: 1, mode: "set", clampMin: 0.15, clampMax: 1.15 },
      ],
      Nose: [
        { param: "ParamAngleX", axis: "dx", scale: 0.08 },
        { param: "ParamAngleY", axis: "dy", scale: -0.09 },
        { param: "ParamNoseScale", axis: "sx", ref: 1, scale: 0.45 },
        { param: "ParamNoseScale", axis: "sy", ref: 1, scale: 1.0 },
        { param: "ParamBreath", axis: "sy", ref: 0.5, scale: 0.014 },
      ],
      Effect_Sleep: [
        { param: "ParamBreath", axis: "dy", ref: 0.5, scale: 16 },
      ],
    },
    physicsChains: [
      {
        id: "PhysicsSetting_EarL",
        param: "ParamEarL",
        omega: 10.5,
        zeta: 0.35,
        clampAmp: 16,
        impulseScale: 0.85,
        impulseKind: "sway",
        inputs: [
          { param: "ParamAngleX", targetScale: 0.15, derivativeScale: -0.45 },
          { param: "ParamAngleZ", targetScale: 0.45 },
          { param: "ParamBodyOffsetY", derivativeScale: -0.25 },
        ],
      },
      {
        id: "PhysicsSetting_EarR",
        param: "ParamEarR",
        omega: 10.5,
        zeta: 0.35,
        clampAmp: 16,
        impulseScale: 0.85,
        impulseKind: "sway",
        inputs: [
          { param: "ParamAngleX", targetScale: 0.15, derivativeScale: -0.45 },
          { param: "ParamAngleZ", targetScale: 0.45 },
          { param: "ParamBodyOffsetY", derivativeScale: -0.25 },
        ],
      },
      {
        id: "PhysicsSetting_Tail",
        param: "ParamTailAngle",
        omega: 9.2,
        zeta: 0.28,
        clampAmp: 16,
        impulseScale: 1.1,
        impulseKind: "sway",
        inputs: [
          { param: "ParamBodyAngle", targetScale: 0.6 },
          { param: "ParamBodyOffsetX", derivativeScale: -0.4 },
          { param: "ParamBodyBreath", targetScale: 3.0, ref: 0.5 },
        ],
      },
      {
        id: "PhysicsSetting_HeadFollow",
        param: "ParamAngleZ",
        omega: 8.5,
        zeta: 0.38,
        clampAmp: 10,
        impulseScale: 0.45,
        impulseKind: "sway",
        inputs: [
          { param: "ParamBodyAngle", targetScale: 0.25 },
          { param: "ParamBodyOffsetX", derivativeScale: -0.2 },
          { param: "ParamBodyOffsetY", derivativeScale: 0.15 },
        ],
      },
      {
        id: "PhysicsSetting_ArmL",
        param: "ParamArmLAngle",
        omega: 11.0,
        zeta: 0.34,
        clampAmp: 16,
        inputs: [
          { param: "ParamBodyAngle", targetScale: 0.35 },
          { param: "ParamBodyOffsetX", derivativeScale: -0.35 },
        ],
      },
      {
        id: "PhysicsSetting_ArmR",
        param: "ParamArmRAngle",
        omega: 11.0,
        zeta: 0.34,
        clampAmp: 16,
        inputs: [
          { param: "ParamBodyAngle", targetScale: 0.35 },
          { param: "ParamBodyOffsetX", derivativeScale: -0.35 },
        ],
      },
    ],
    signalMap: [
      { signal: "gazeX", param: "ParamEyeBallX", op: "set", scale: 1, whenNotHovering: true },
      { signal: "gazeY", param: "ParamEyeBallY", op: "set", scale: -1, whenNotHovering: true },
      { signal: "gazeX", param: "ParamAngleX", op: "add", scale: 18, whenNotHovering: true },
      { signal: "gazeY", param: "ParamAngleY", op: "add", scale: -12, whenNotHovering: true },
      { signal: "headYaw", param: "ParamAngleX", op: "add", scale: 12 },
      { signal: "headPitch", param: "ParamAngleY", op: "add", scale: -8 },
      { signal: "breath", param: "ParamBreath", op: "set", scale: 0.4, offset: 0.5 },
      { signal: "breath", param: "ParamBodyBreath", op: "set", scale: 0.4, offset: 0.5 },
      { signal: "dragX", param: "ParamBodyOffsetX", op: "add", scale: 18 },
      { signal: "dragX", param: "ParamBodyAngle", op: "add", scale: 6 },
      { signal: "dragY", param: "ParamBodyOffsetY", op: "add", scale: -16 },
      { signal: "typingActivity", param: "ParamMouthState", op: "max", scale: 1, threshold: 0.15, whenNotDragging: true },
      { signal: "typingActivity", param: "ParamBodyOffsetY", op: "add", scale: 6, threshold: 0.05, whenNotDragging: true },
      { signal: "typingActivity", param: "ParamAngleY", op: "add", scale: -6, threshold: 0.05, whenNotDragging: true },
      { signal: "typingActivity", param: "ParamEyeBallY", op: "min", scale: -0.35, threshold: 0.05, whenNotHovering: true, whenNotDragging: true },
      { signal: "typingPulse", param: "ParamBodyOffsetY", op: "add", scale: 6, whenNotDragging: true },
      { signal: "typingPulse", param: "ParamNoseScale", op: "add", scale: 0.015, whenNotDragging: true },
      { signal: "typingLeanX", param: "ParamBodyAngle", op: "add", scale: 0.25, whenNotDragging: true },
      { signal: "typingLeanX", param: "ParamAngleX", op: "add", scale: 0.35, whenNotDragging: true },
      { signal: "mouseReach", param: "ParamBodyOffsetX", op: "add", scale: -10, threshold: 0.05, whenNotDragging: true },
      { signal: "mouseReach", param: "ParamBodyAngle", op: "add", scale: -4, threshold: 0.05, whenNotDragging: true },
      { signal: "mouseReach", param: "ParamAngleX", op: "add", scale: -12, threshold: 0.05, whenNotDragging: true },
      { signal: "mouseReach", param: "ParamEyeBallX", op: "add", scale: -0.5, threshold: 0.05, whenNotHovering: true, whenNotDragging: true },
      { signal: "petting", param: "ParamTailAngle", op: "add", scale: 14, threshold: 0.1, whenNotDragging: true },
      { signal: "petting", param: "ParamEarL", op: "add", scale: 12, threshold: 0.1, whenNotDragging: true },
      { signal: "petting", param: "ParamEarR", op: "add", scale: 12, threshold: 0.1, whenNotDragging: true },
      { signal: "petting", param: "ParamMouthState", op: "max", scale: 1, threshold: 0.15, whenNotDragging: true },
      { signal: "mouthOpen", param: "ParamMouthState", op: "max", scale: 1, threshold: 0.25 },
      { signal: "sleeping", param: "ParamMouthState", op: "override", scale: 0, offset: 2, threshold: 0.5 },
      { signal: "privacy", param: "ParamEyeLOpen", op: "override", scale: 0, offset: 0, threshold: 0.5 },
      { signal: "privacy", param: "ParamEyeROpen", op: "override", scale: 0, offset: 0, threshold: 0.5 },
    ],
    opacityRule: {
      Eye_Left: { kind: "step", param: "ParamEyeLOpen", threshold: 0.22, above: 1, below: 0 },
      Eye_Left_Closed: { kind: "step", param: "ParamEyeLOpen", threshold: 0.22, above: 0, below: 1 },
      Eye_Right: { kind: "step", param: "ParamEyeROpen", threshold: 0.22, above: 1, below: 0 },
      Eye_Right_Closed: { kind: "step", param: "ParamEyeROpen", threshold: 0.22, above: 0, below: 1 },
      Mouth: { kind: "range", param: "ParamMouthState", min: 0.5, max: 1.5, fadeIn: 0.25 },
      Mouth_Sleeping: { kind: "step", param: "ParamMouthState", threshold: 1.5, above: 1, below: 0 },
      Sleep_Effect: { kind: "state", states: ["sleep", "sleeping"], pulseFreq: 1.8, pulseBase: 0.85, pulseAmp: 0.15 },
      Typing_Effect: {
        kind: "state",
        states: ["typing"],
        signal: "typingActivity",
        signalThreshold: 0.25,
        pulseFreq: 16,
        pulseBase: 0.55,
        pulseAmp: 0.45,
      },
      Interaction_Effect: {
        kind: "state",
        states: ["privacy"],
        signal: "privacy",
        signalThreshold: 0.5,
        pulseFreq: 20,
        pulseBase: 0.65,
        pulseAmp: 0.35,
      },
    },
    morphRule: {
      Arm_Left: {
        kind: "armStretch",
        stretchParam: "ParamArmLStretch",
        shoulderY: anchors.Shoulder_L.px[1],
        armBone: "Arm_Left",
        handBone: "Paw_Left",
        bendSign: -1,
      },
      Arm_Right: {
        kind: "armStretch",
        stretchParam: "ParamArmRStretch",
        shoulderY: anchors.Shoulder_R.px[1],
        armBone: "Arm_Right",
        handBone: "Paw_Right",
        bendSign: 1,
      },
    },
  };

  // 3. Build animations.json from Cubism expressions + motions + interactive clips
  const parameters = {};
  for (const p of pigRig.parameters) {
    parameters[p.id] = { min: p.min, max: p.max, default: p.default };
  }

  const convertExp = (expJson) => {
    const out = {};
    for (const p of expJson.Parameters ?? []) {
      const blend = (p.Blend ?? "Overwrite").toLowerCase();
      out[p.Id] = blend === "overwrite" ? p.Value : { value: p.Value, blend };
    }
    return out;
  };

  const idleClip = convertMotion3ToClip(motionIdle, { transitionSec: 0.3, excludeIds: ["ParamEyeLOpen", "ParamEyeROpen"] });
  const sleepClip = convertMotion3ToClip(motionSleeping, { transitionSec: 0.42 });
  const typingClip = convertMotion3ToClip(motionTyping, { transitionSec: 0.18 });
  const mouseClip = convertMotion3ToClip(motionMouse, { transitionSec: 0.22 });
  const privacyClip = convertMotion3ToClip(motionPrivacy, { transitionSec: 0.18 });

  const animations = {
    version: 1,
    defaultTransitionSec: 0.24,
    parameters,
    expressions: {
      normal: convertExp(expNormal),
      typing: convertExp(expTyping),
      sleeping: convertExp(expSleeping),
    },
    states: {
      idle: idleClip,
      hover: {
        loop: true,
        duration: 2.2,
        transitionSec: 0.22,
        base: {
          ParamMouthState: 1,
          ParamEarL: 6,
          ParamEarR: 6,
          ParamBodyBreath: 0.65,
        },
        tracks: {
          ParamBodyOffsetY: [
            { t: 0, v: -2 },
            { t: 1.1, v: -6 },
            { t: 2.2, v: -2 },
          ],
          ParamTailAngle: [
            { t: 0, v: -12 },
            { t: 1.1, v: 12 },
            { t: 2.2, v: -12 },
          ],
        },
      },
      happy: {
        loop: true,
        duration: 1.1,
        transitionSec: 0.18,
        base: {
          ParamMouthState: 1,
          ParamEyeLOpen: 0.9,
          ParamEyeROpen: 0.9,
        },
        tracks: {
          ParamBodyOffsetY: [
            { t: 0, v: 0 },
            { t: 0.24, v: -18 },
            { t: 0.55, v: 4 },
            { t: 0.82, v: -14 },
            { t: 1.1, v: 0 },
          ],
          ParamBodyAngle: [
            { t: 0, v: -5 },
            { t: 0.55, v: 5 },
            { t: 1.1, v: -5 },
          ],
          ParamEarL: [
            { t: 0, v: 14 },
            { t: 0.55, v: -6 },
            { t: 1.1, v: 14 },
          ],
          ParamEarR: [
            { t: 0, v: 14 },
            { t: 0.55, v: -6 },
            { t: 1.1, v: 14 },
          ],
          ParamTailAngle: [
            { t: 0, v: -16 },
            { t: 0.55, v: 16 },
            { t: 1.1, v: -16 },
          ],
          ParamArmLAngle: [
            { t: 0, v: 32 },
            { t: 0.55, v: 55 },
            { t: 1.1, v: 32 },
          ],
          ParamArmRAngle: [
            { t: 0, v: -32 },
            { t: 0.55, v: -55 },
            { t: 1.1, v: -32 },
          ],
        },
      },
      wave: {
        loop: false,
        duration: 1.6,
        nextState: "idle",
        transitionSec: 0.16,
        base: {
          ParamMouthState: 1,
          ParamAngleZ: -6,
        },
        tracks: {
          ParamBodyOffsetY: [
            { t: 0, v: 0 },
            { t: 0.25, v: -10 },
            { t: 1.3, v: -6 },
            { t: 1.6, v: 0 },
          ],
          ParamArmRAngle: [
            { t: 0, v: -10 },
            { t: 0.2, v: -72 },
            { t: 0.45, v: -38 },
            { t: 0.7, v: -76 },
            { t: 0.95, v: -38 },
            { t: 1.2, v: -70 },
            { t: 1.6, v: 0 },
          ],
          ParamEarR: [
            { t: 0, v: 0 },
            { t: 0.35, v: 12 },
            { t: 1.1, v: 8 },
            { t: 1.6, v: 0 },
          ],
          ParamTailAngle: [
            { t: 0, v: -10 },
            { t: 0.8, v: 14 },
            { t: 1.6, v: 0 },
          ],
        },
      },
      thinking: {
        loop: true,
        duration: 3.0,
        transitionSec: 0.26,
        base: {
          ParamAngleX: 12,
          ParamAngleY: 8,
          ParamAngleZ: -8,
          ParamEyeBallX: 0.65,
          ParamEyeBallY: 0.55,
          ParamEyeLOpen: 0.85,
          ParamEyeROpen: 1.0,
          ParamMouthState: 0,
          ParamArmRAngle: -42,
        },
        tracks: {
          ParamAngleZ: [
            { t: 0, v: -7 },
            { t: 1.5, v: -10 },
            { t: 3.0, v: -7 },
          ],
          ParamEarL: [
            { t: 0, v: 4 },
            { t: 1.5, v: 10 },
            { t: 3.0, v: 4 },
          ],
        },
      },
      talking: {
        loop: true,
        duration: 1.2,
        transitionSec: 0.14,
        base: {
          ParamEyeLOpen: 1.0,
          ParamEyeROpen: 1.0,
        },
        tracks: {
          ParamMouthState: [
            { t: 0, v: 0 },
            { t: 0.18, v: 1 },
            { t: 0.45, v: 1 },
            { t: 0.6, v: 0 },
            { t: 0.8, v: 1 },
            { t: 1.05, v: 1 },
            { t: 1.2, v: 0 },
          ],
          ParamBodyOffsetY: [
            { t: 0, v: 0 },
            { t: 0.3, v: -6 },
            { t: 0.6, v: 0 },
            { t: 0.9, v: -5 },
            { t: 1.2, v: 0 },
          ],
          ParamAngleZ: [
            { t: 0, v: -3 },
            { t: 0.6, v: 3 },
            { t: 1.2, v: -3 },
          ],
        },
      },
      surprised: {
        loop: false,
        duration: 1.2,
        nextState: "idle",
        transitionSec: 0.12,
        base: {
          ParamEyeLOpen: 1.0,
          ParamEyeROpen: 1.0,
          ParamMouthState: 1,
        },
        tracks: {
          ParamBodyOffsetY: [
            { t: 0, v: 0 },
            { t: 0.12, v: -22 },
            { t: 0.45, v: -8 },
            { t: 0.8, v: 2 },
            { t: 1.2, v: 0 },
          ],
          ParamEarL: [
            { t: 0, v: 0 },
            { t: 0.14, v: 22 },
            { t: 0.7, v: 10 },
            { t: 1.2, v: 0 },
          ],
          ParamEarR: [
            { t: 0, v: 0 },
            { t: 0.14, v: 22 },
            { t: 0.7, v: 10 },
            { t: 1.2, v: 0 },
          ],
          ParamArmLAngle: [
            { t: 0, v: 0 },
            { t: 0.14, v: 64 },
            { t: 0.6, v: 32 },
            { t: 1.2, v: 0 },
          ],
          ParamArmRAngle: [
            { t: 0, v: 0 },
            { t: 0.14, v: -64 },
            { t: 0.6, v: -32 },
            { t: 1.2, v: 0 },
          ],
        },
      },
      sleep: sleepClip,
      dragging: {
        loop: true,
        duration: 1.4,
        transitionSec: 0.12,
        base: {
          ParamBodyOffsetY: -10,
          ParamEyeLOpen: 1.0,
          ParamEyeROpen: 1.0,
          ParamMouthState: 1,
        },
        tracks: {
          ParamArmLAngle: [
            { t: 0, v: -26 },
            { t: 0.7, v: -12 },
            { t: 1.4, v: -26 },
          ],
          ParamArmRAngle: [
            { t: 0, v: 12 },
            { t: 0.7, v: 26 },
            { t: 1.4, v: 12 },
          ],
          ParamEarL: [
            { t: 0, v: -8 },
            { t: 0.7, v: 8 },
            { t: 1.4, v: -8 },
          ],
          ParamEarR: [
            { t: 0, v: 8 },
            { t: 0.7, v: -8 },
            { t: 1.4, v: 8 },
          ],
        },
      },
      landing: {
        loop: false,
        duration: 0.65,
        nextState: "idle",
        transitionSec: 0.08,
        base: {
          ParamEyeLOpen: 0.18,
          ParamEyeROpen: 0.18,
          ParamMouthState: 1,
        },
        tracks: {
          ParamBodyOffsetY: [
            { t: 0, v: 10 },
            { t: 0.16, v: 16 },
            { t: 0.36, v: -6 },
            { t: 0.52, v: 2 },
            { t: 0.65, v: 0 },
          ],
          ParamEarL: [
            { t: 0, v: -18 },
            { t: 0.25, v: 12 },
            { t: 0.65, v: 0 },
          ],
          ParamEarR: [
            { t: 0, v: -18 },
            { t: 0.25, v: 12 },
            { t: 0.65, v: 0 },
          ],
        },
      },
      typing: typingClip,
      mouse: mouseClip,
      privacy: privacyClip,
    },
    motions: {
      wave: { state: "wave", physicsKick: { sway: 45, squash: 0.15 } },
      happy: { state: "happy", durationSec: 1.35 },
      surprised: { state: "surprised", physicsKick: { sway: 110, squash: 0.35 } },
      bounce: { state: "happy", durationSec: 1.35, physicsKick: { sway: 110, squash: 0.35 } },
      nod: { state: "hover", durationSec: 1.35 },
    },
  };

  // 4. Build pet.manifest.json
  const walkingFrameFiles = (walkingMeta.frames ?? []).map((f) => `walking/${f}`);
  const manifest = {
    schemaVersion: 1,
    id: "pig",
    name: "粉色小猪",
    subtitle: "Live2D 骨骼网格",
    author: "REA-Clack",
    version: "1.0.0",
    rendererKind: "mesh-rig",
    avatar: "avatar.svg",
    assets: {
      rig: "rig.json",
      atlas: "atlas.json",
      atlasImage: "atlas.png",
      animations: "animations.json",
      walkingMeta: "walking/walking.json",
      walkingFrames: walkingFrameFiles,
    },
    stageAlignment: {
      sourceSize: { w: srcW, h: srcH },
      groundAnchor,
      targetWorldHeight: 270,
      assetToWorld: 0.31,
      worldAnchor: { x: 230, y: 335 },
      renderMargin: 320,
      providesOwnShadow: false,
    },
    capabilities: {
      pawIK: true,
      gazeTracking: true,
      mouthMode: "discrete",
      lipSync: true,
      dragPhysics: true,
      clickReactions: true,
      wireframeDebug: true,
      walkingSprite: true,
      states: [
        "idle",
        "hover",
        "happy",
        "wave",
        "thinking",
        "talking",
        "surprised",
        "sleep",
        "dragging",
        "landing",
      ],
      expressions: ["normal", "typing", "sleeping"],
      motions: ["wave", "happy", "surprised", "bounce", "nod"],
    },
    interactions: {
      hitZones: [
        {
          id: "ear_l",
          bone: "Ear_Left",
          offset: { x: -45, y: 55 },
          rx: 105,
          ry: 95,
          space: "asset",
          action: "surprised",
          label: "左耳",
        },
        {
          id: "ear_r",
          bone: "Ear_Right",
          offset: { x: 45, y: 55 },
          rx: 105,
          ry: 95,
          space: "asset",
          action: "surprised",
          label: "右耳",
        },
        {
          id: "nose",
          bone: "Nose",
          offset: { x: 0, y: 0 },
          rx: 85,
          ry: 55,
          space: "asset",
          action: "happy",
          label: "猪鼻",
        },
        {
          id: "paw_l",
          bone: "Paw_Left",
          offset: { x: 0, y: 0 },
          rx: 68,
          ry: 52,
          space: "asset",
          action: "wave",
          label: "左爪",
        },
        {
          id: "paw_r",
          bone: "Paw_Right",
          offset: { x: 0, y: 0 },
          rx: 68,
          ry: 52,
          space: "asset",
          action: "wave",
          label: "右爪",
        },
        {
          id: "belly",
          bone: "Belly",
          offset: { x: 0, y: 0 },
          rx: 145,
          ry: 115,
          space: "asset",
          action: "bounce",
          label: "肚皮",
        },
        {
          id: "head",
          bone: "Head",
          offset: { x: 0, y: -195 },
          rx: 260,
          ry: 200,
          space: "asset",
          action: "happy",
          label: "头部",
        },
        {
          id: "body",
          bone: "Body",
          offset: { x: 0, y: 35 },
          rx: 240,
          ry: 175,
          space: "asset",
          action: "happy",
          label: "身体",
        },
      ],
      onDoubleClick: "wave",
      typingFallback: "bounce",
      pettingResponse: {
        param: "ParamTailAngle",
        base: 0,
        scale: 14,
        weight: 0.85,
      },
    },
    handover: {
      style: "push-squish",
    },
  };

  // 5. Write output pack
  fs.mkdirSync(outDir, { recursive: true });
  fs.mkdirSync(path.join(outDir, "walking"), { recursive: true });

  writeJson(path.join(outDir, "pet.manifest.json"), manifest);
  writeJson(path.join(outDir, "rig.json"), normalizedRig);
  writeJson(path.join(outDir, "atlas.json"), normalizedAtlas);
  writeJson(path.join(outDir, "animations.json"), animations);
  fs.writeFileSync(path.join(outDir, "avatar.svg"), PIG_AVATAR_SVG, "utf8");
  fs.copyFileSync(path.join(srcDir, "textures/texture_00.png"), path.join(outDir, "atlas.png"));

  // Copy walking metadata & 5 PNG frames (excluding walking_sheet.png so bundle stays lean)
  const outWalkingMeta = {
    name: walkingMeta.name,
    fps: walkingMeta.fps,
    loop: walkingMeta.loop,
    frameSize: walkingMeta.frameSize,
    groundLineY: walkingMeta.groundLineY,
    frames: walkingMeta.frames,
  };
  writeJson(path.join(outDir, "walking/walking.json"), outWalkingMeta);
  for (const frameFile of walkingMeta.frames ?? []) {
    fs.copyFileSync(
      path.join(srcDir, "motions/walking", frameFile),
      path.join(outDir, "walking", frameFile),
    );
  }

  return {
    outDir,
    bones: bones.length,
    slots: slots.length,
    frames: Object.keys(frames).length,
    walkingFrames: (walkingMeta.frames ?? []).length,
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const { src, out } = parseArgs(process.argv);
    const res = convertPig(src, out);
    console.log(
      `[OK] Converted Pig_Live2D -> ${res.outDir} (bones=${res.bones}, slots=${res.slots}, atlasFrames=${res.frames}, walkingFrames=${res.walkingFrames})`,
    );
  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    process.exit(1);
  }
}
