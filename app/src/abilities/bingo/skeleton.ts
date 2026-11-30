import type { Pose } from "../pose/pose";
import { ANCHOR_X, ANCHOR_Y, GLOBAL_SCALE, PAW_REST } from "../scene/layout";
import type { EllipseRegion } from "../../types/protocol";
import type {
  BingoBoneDef,
  BingoParameters,
  BingoRigData,
  BingoSkeletonPose,
  BingoSlotDef,
  DeformedSlot,
  Mat2D,
} from "./types";

const DEG_TO_RAD = Math.PI / 180;

/** Maps Bingo's 1024x1024 asset space into REA-Clack's world coordinate system */
export const BINGO_ASSET_TO_WORLD = 0.285;
export const BINGO_WORLD_ANCHOR_X = 230;
export const BINGO_WORLD_ANCHOR_Y = 335;

export function assetToWorld(ax: number, ay: number, groundAnchor = { x: 512, y: 886 }): { x: number; y: number } {
  return {
    x: BINGO_WORLD_ANCHOR_X + (ax - groundAnchor.x) * BINGO_ASSET_TO_WORLD,
    y: BINGO_WORLD_ANCHOR_Y + (ay - groundAnchor.y) * BINGO_ASSET_TO_WORLD,
  };
}

export function worldToAsset(wx: number, wy: number, groundAnchor = { x: 512, y: 886 }): { x: number; y: number } {
  return {
    x: groundAnchor.x + (wx - BINGO_WORLD_ANCHOR_X) / BINGO_ASSET_TO_WORLD,
    y: groundAnchor.y + (wy - BINGO_WORLD_ANCHOR_Y) / BINGO_ASSET_TO_WORLD,
  };
}

export function canvasToWorld(cx: number, cy: number, scale: number): { x: number; y: number } {
  const k = scale * GLOBAL_SCALE;
  return {
    x: (cx - ANCHOR_X) / k + 230,
    y: (cy - ANCHOR_Y) / k + 405,
  };
}

const IDENTITY_MAT: Mat2D = [1, 0, 0, 1, 0, 0];

function mulMat(m1: Mat2D, m2: Mat2D): Mat2D {
  return [
    m1[0] * m2[0] + m1[2] * m2[1],
    m1[1] * m2[0] + m1[3] * m2[1],
    m1[0] * m2[2] + m1[2] * m2[3],
    m1[1] * m2[2] + m1[3] * m2[3],
    m1[0] * m2[4] + m1[2] * m2[5] + m1[4],
    m1[1] * m2[4] + m1[3] * m2[5] + m1[5],
  ];
}

function localTransform(tx: number, ty: number, rotRad: number, sx: number, sy: number): Mat2D {
  const c = Math.cos(rotRad);
  const s = Math.sin(rotRad);
  return [c * sx, s * sx, -s * sy, c * sy, tx, ty];
}

function applyMat(m: Mat2D, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

export interface PawIKTargets {
  leftWorld?: { x: number; y: number };
  rightWorld?: { x: number; y: number };
  leftWeight: number;
  rightWeight: number;
  mouseReach: number;
}

/**
 * Evaluates Bingo's hierarchical skeleton (FK + optional paw IK) and deforms
 * all slot triangle meshes (Linear Blend Skinning, volume-preserving squash/stretch,
 * drag shear lattice, eye blink morph, and mouth open/smile morph).
 */
export function evaluateSkeletonAndMeshes(
  rig: BingoRigData,
  params: Readonly<BingoParameters>,
  ik?: PawIKTargets,
): BingoSkeletonPose {
  const boneMap = new Map<string, BingoBoneDef>();
  for (const b of rig.bones) boneMap.set(b.name, b);

  // Volume-preserving squash & stretch
  const squashClamped = Math.max(-0.35, Math.min(0.4, params.BodySquash + params.Breath * 0.024));
  const bodyScaleY = 1 + squashClamped;
  const bodyScaleX = 1 / Math.sqrt(Math.max(0.55, bodyScaleY));

  const worldMats = new Map<string, Mat2D>();
  const bonePositions = new Map<string, { x: number; y: number; parent: string | null }>();

  // Helper to compute relative offset & delta rotation per bone
  const boneDelta = (name: string): { dx: number; dy: number; drot: number; sx: number; sy: number } => {
    switch (name) {
      case "Shadow": {
        const bounceShrink = Math.max(0.6, 1 - Math.max(0, params.BodyBounce) * 0.01);
        return {
          dx: params.DragX * 14,
          dy: 0,
          drot: 0,
          sx: bodyScaleX * bounceShrink,
          sy: bounceShrink,
        };
      }
      case "Body":
        return {
          dx: params.DragX * 22,
          dy: -params.BodyBounce * 2.1 - params.DragY * 18,
          drot: (params.BodyAngle + params.DragX * 6.5) * DEG_TO_RAD,
          sx: bodyScaleX,
          sy: bodyScaleY,
        };
      case "Cream_L":
        return {
          dx: params.EyeLookX * 2.5,
          dy: -params.Breath * 2.2,
          drot: params.CreamSwayL * 0.55 * DEG_TO_RAD,
          sx: 1,
          sy: 1 + params.Breath * 0.018,
        };
      case "Cream_L_Tip":
        return {
          dx: params.CreamSwayL * 1.15,
          dy: -Math.abs(params.CreamSwayL) * 0.16,
          drot: params.CreamSwayL * 1.15 * DEG_TO_RAD,
          sx: 1,
          sy: 1,
        };
      case "Cream_C":
        return {
          dx: params.EyeLookX * 2.0,
          dy: -params.Breath * 2.6,
          drot: params.CreamSwayC * 0.52 * DEG_TO_RAD,
          sx: 1,
          sy: 1 + params.Breath * 0.02,
        };
      case "Cream_C_Tip":
        return {
          dx: params.CreamSwayC * 1.2,
          dy: -Math.abs(params.CreamSwayC) * 0.16,
          drot: params.CreamSwayC * 1.1 * DEG_TO_RAD,
          sx: 1,
          sy: 1,
        };
      case "Cream_R":
        return {
          dx: params.EyeLookX * 2.5,
          dy: -params.Breath * 2.4,
          drot: params.CreamSwayR * 0.55 * DEG_TO_RAD,
          sx: 1,
          sy: 1 + params.Breath * 0.018,
        };
      case "Cream_R_Tip":
        return {
          dx: params.CreamSwayR * 1.35,
          dy: -Math.abs(params.CreamSwayR) * 0.2,
          drot: params.CreamSwayR * 1.25 * DEG_TO_RAD,
          sx: 1,
          sy: 1,
        };
      case "Face":
        // 2.5D head-look parallax: face shifts gently towards gaze direction
        return {
          dx: params.EyeLookX * 14,
          dy: params.EyeLookY * 9 - params.Breath * 2.2,
          drot: params.EyeLookX * 2.2 * DEG_TO_RAD,
          sx: 1,
          sy: 1,
        };
      case "Eye_L":
        return {
          dx: 0,
          dy: 0,
          drot: 0,
          sx: 1 + (1 - Math.min(1, params.EyeOpenL)) * 0.08,
          sy: Math.max(0.08, params.EyeOpenL),
        };
      case "Eye_R":
        return {
          dx: 0,
          dy: 0,
          drot: 0,
          sx: 1 + (1 - Math.min(1, params.EyeOpenR)) * 0.08,
          sy: Math.max(0.08, params.EyeOpenR),
        };
      case "Pupil_L":
      case "Pupil_R":
        return {
          dx: params.EyeLookX * 13,
          dy: params.EyeLookY * 14,
          drot: 0,
          sx: 1,
          sy: 1 / Math.max(0.35, name === "Pupil_L" ? params.EyeOpenL : params.EyeOpenR),
        };
      case "Mouth":
        return {
          dx: params.EyeLookX * 2.5,
          dy: params.EyeLookY * 1.5,
          drot: 0,
          sx: 1 + params.MouthSmile * 0.08,
          sy: 1,
        };
      case "Cheek_L":
      case "Cheek_R":
        return {
          dx: 0,
          dy: Math.max(0, params.MouthSmile) * -2.5,
          drot: 0,
          sx: 1 + Math.max(0, params.CheekBlush - 0.85) * 0.16,
          sy: 1 + Math.max(0, params.CheekBlush - 0.85) * 0.12,
        };
      case "Arm_L":
        return {
          dx: 0,
          dy: -params.Breath * 1.5,
          // Positive ArmAngleL raises left arm up (counter-clockwise in Y-down screen space = negative angle)
          drot: -params.ArmAngleL * DEG_TO_RAD,
          sx: 1,
          sy: 1,
        };
      case "Arm_R":
        return {
          dx: 0,
          dy: -params.Breath * 1.5,
          // Positive ArmAngleR raises right arm up (clockwise in Y-down screen space = positive angle)
          drot: params.ArmAngleR * DEG_TO_RAD,
          sx: 1,
          sy: 1,
        };
      case "Hand_L":
        return {
          dx: 0,
          dy: 0,
          drot: params.HandAngleL * DEG_TO_RAD,
          sx: 1,
          sy: 1,
        };
      case "Hand_R":
        return {
          dx: 0,
          dy: 0,
          drot: params.HandAngleR * DEG_TO_RAD,
          sx: 1,
          sy: 1,
        };
      default:
        return { dx: 0, dy: 0, drot: 0, sx: 1, sy: 1 };
    }
  };

  // Compute rest inverse matrices (in bone-local coordinates) and posed world matrices
  const restWorld = new Map<string, Mat2D>();
  const skinMats = new Map<string, Mat2D>();

  for (const bone of rig.bones) {
    const parentBone = bone.parent ? boneMap.get(bone.parent) : undefined;
    const relX = parentBone ? bone.x - parentBone.x : bone.x;
    const relY = parentBone ? bone.y - parentBone.y : bone.y;

    const restLocal = localTransform(relX, relY, bone.rotation, bone.sx, bone.sy);
    const parentRest: Mat2D = bone.parent ? (restWorld.get(bone.parent) ?? IDENTITY_MAT) : IDENTITY_MAT;
    restWorld.set(bone.name, mulMat(parentRest, restLocal));

    const d = boneDelta(bone.name);
    const posedLocal = localTransform(relX + d.dx, relY + d.dy, bone.rotation + d.drot, bone.sx * d.sx, bone.sy * d.sy);
    const parentPosed: Mat2D = bone.parent ? (worldMats.get(bone.parent) ?? IDENTITY_MAT) : IDENTITY_MAT;
    const posedW = mulMat(parentPosed, posedLocal);
    worldMats.set(bone.name, posedW);
    bonePositions.set(bone.name, { x: posedW[4], y: posedW[5], parent: bone.parent });
  }

  // Connected 2D elastic arm-and-paw IK for keyboard typing / mouse gripping
  if (ik && (ik.leftWeight > 0.001 || ik.rightWeight > 0.001)) {
    const applyPawIK = (
      armName: "Arm_L" | "Arm_R",
      handName: "Hand_L" | "Hand_R",
      wRaw: number,
      targetWorld?: { x: number; y: number },
    ) => {
      const w = Math.max(0, Math.min(1, wRaw));
      if (!targetWorld || w <= 0.001) return;
      const armBone = boneMap.get(armName);
      const handBone = boneMap.get(handName);
      const armWorld = worldMats.get(armName);
      const handWorld = worldMats.get(handName);
      if (!armBone || !handBone || !armWorld || !handWorld) return;

      const targetAsset = worldToAsset(targetWorld.x, targetWorld.y, rig.groundAnchor);
      const restDx = targetAsset.x - handWorld[4];
      const restDy = targetAsset.y - handWorld[5];

      // Clamp maximum reach radius around shoulder so arm never over-stretches unnaturally
      const maxReach = 360;
      const reachDist = Math.hypot(targetAsset.x - armWorld[4], targetAsset.y - armWorld[5]);
      const clampedScale = reachDist > maxReach ? maxReach / reachDist : 1;
      const clampedTargetX = armWorld[4] + (targetAsset.x - armWorld[4]) * clampedScale;
      const clampedTargetY = armWorld[5] + (targetAsset.y - armWorld[5]) * clampedScale;

      const wx = handWorld[4] + (clampedTargetX - handWorld[4]) * w;
      const wy = handWorld[5] + (clampedTargetY - handWorld[5]) * w;

      // Subtle elastic shoulder pull keeping shoulder firmly embedded in Body
      const sx = armWorld[4] + Math.max(-18, Math.min(18, restDx * 0.08 * w));
      const sy = armWorld[5] + Math.max(-14, Math.min(14, restDy * 0.08 * w));

      const rvx = handBone.x - armBone.x;
      const rvy = handBone.y - armBone.y;
      const rLen = Math.max(1, Math.hypot(rvx, rvy));
      const ux = rvx / rLen;
      const uy = rvy / rLen;
      const px = -uy;
      const py = ux;

      const nvx = wx - sx;
      const nvy = wy - sy;
      const nLen = Math.max(16, Math.hypot(nvx, nvy));
      const nx = nvx / nLen;
      const ny = nvy / nLen;
      const qx = -ny;
      const qy = nx;

      // Stretch Arm seamlessly from shoulder (sx, sy) to wrist (wx, wy)
      const stretch = Math.min(4.6, nLen / rLen);
      const perp = Math.max(0.72, Math.min(1.05, 1 / Math.sqrt(Math.max(0.5, stretch))));

      const a = nx * stretch * ux + qx * perp * px;
      const b = ny * stretch * ux + qy * perp * px;
      const c = nx * stretch * uy + qx * perp * py;
      const d = ny * stretch * uy + qy * perp * py;

      worldMats.set(armName, [a, b, c, d, sx, sy]);

      // Aim and slightly compact Hand at wrist so it sits neatly on keycap / mouse
      const restAngle = Math.atan2(rvy, rvx);
      const curAngle = Math.atan2(nvy, nvx);
      let dAngle = curAngle - restAngle;
      while (dAngle > Math.PI) dAngle -= Math.PI * 2;
      while (dAngle < -Math.PI) dAngle += Math.PI * 2;
      const aimAngle = Math.max(-0.42, Math.min(0.42, dAngle * 0.25 * w));
      const handScale = 1 - 0.16 * w;
      const hc = Math.cos(aimAngle) * handScale;
      const hs = Math.sin(aimAngle) * handScale;

      worldMats.set(handName, [hc, hs, -hs, hc, wx, wy]);
      bonePositions.set(armName, { x: sx, y: sy, parent: "Body" });
      bonePositions.set(handName, { x: wx, y: wy, parent: armName });
    };

    applyPawIK("Arm_L", "Hand_L", ik.leftWeight, ik.leftWorld);
    applyPawIK("Arm_R", "Hand_R", ik.rightWeight, ik.rightWorld);
  }

  // Skinning matrix = posedWorld * inverse(restWorld) (here restWorld is pure translation [1,0,0,1,bx,by])
  for (const bone of rig.bones) {
    const rw = restWorld.get(bone.name)!;
    const pw = worldMats.get(bone.name)!;
    // Since rest rotations=0 and rest scale=1, inverse(rw) = [1, 0, 0, 1, -rw[4], -rw[5]]
    const invRest: Mat2D = [1, 0, 0, 1, -rw[4], -rw[5]];
    skinMats.set(bone.name, mulMat(pw, invRest));
  }

  // Deform each slot's triangle mesh
  const deformedSlots: DeformedSlot[] = rig.slots.map((slot) => deformSlot(slot, params, skinMats));

  return { worldMats, bonePositions, deformedSlots };
}

function deformSlot(
  slot: BingoSlotDef,
  params: Readonly<BingoParameters>,
  skinMats: Map<string, Mat2D>,
): DeformedSlot {
  const { mesh, deformKind, name } = slot;
  const vCount = mesh.vertices.length / 2;
  const outVerts = new Float32Array(mesh.vertices.length);
  const outUvs = new Float32Array(mesh.uvs);
  const outIndices = new Uint16Array(mesh.indices);

  // Compute slot opacity (e.g. eyelid fade, mouth open vs closed crossfade, cheek blush)
  let opacity = 1;
  if (deformKind === "eyelid") {
    const eyeOpen = name.endsWith("_L") ? params.EyeOpenL : params.EyeOpenR;
    opacity = Math.max(0, Math.min(1, (0.36 - eyeOpen) / 0.28));
  } else if (deformKind === "eye" || deformKind === "pupil") {
    const eyeOpen = name.endsWith("_L") ? params.EyeOpenL : params.EyeOpenR;
    opacity = Math.max(0, Math.min(1, (eyeOpen - 0.1) / 0.22));
  } else if (deformKind === "mouthOpen") {
    opacity = Math.max(0, Math.min(1, (params.MouthOpen - 0.14) / 0.24));
  } else if (deformKind === "mouthClosed") {
    opacity = Math.max(0, Math.min(1, (0.32 - params.MouthOpen) / 0.24));
  } else if (deformKind === "cheek") {
    opacity = Math.max(0.2, Math.min(1, params.CheekBlush));
  }

  for (let i = 0; i < vCount; i++) {
    let lx = mesh.vertices[i * 2] ?? 0;
    let ly = mesh.vertices[i * 2 + 1] ?? 0;
    const nu = mesh.normalized[i * 2] ?? 0.5;
    const nv = mesh.normalized[i * 2 + 1] ?? 0.5;

    // Local mesh-space morph deformations prior to skeletal LBS
    if (deformKind === "body") {
      // Soft clay belly breathing bulge + drag shear (top moves with drag, bottom lags slightly)
      const bellyWeight = Math.sin(nv * Math.PI) * Math.sin(nu * Math.PI);
      const bulge = params.Breath * 6.5 * bellyWeight;
      lx += (nu - 0.5) * bulge * 1.4;
      ly -= params.Breath * 3.5 * (1 - nv);
      // Drag shear: top edge pulls along DragX, bottom hangs down slightly
      lx += params.DragX * 14 * (1 - nv);
      ly += Math.abs(params.DragX) * 6 * nv + params.DragY * 14 * nv;
    } else if (deformKind === "mouthOpen") {
      // Continuous vertical mouth opening & smile corner lift
      const openScale = 0.35 + params.MouthOpen * 0.95;
      const cy = 724;
      ly = cy + (ly - cy) * openScale;
      const cornerDist = Math.abs(nu - 0.5) * 2;
      ly -= params.MouthSmile * 10 * cornerDist * cornerDist * (1 - nv * 0.6);
      lx += (nu - 0.5) * params.MouthSmile * 6;
    } else if (deformKind === "mouthClosed") {
      const cornerDist = Math.abs(nu - 0.5) * 2;
      ly -= params.MouthSmile * 12 * cornerDist * cornerDist;
    } else if (deformKind === "eye") {
      // Surprised widens, squinting compresses vertically via bone + subtle rim curve
      if (params.EyeOpenL > 1.05 && name.endsWith("_L")) {
        lx += (nu - 0.5) * 4 * (params.EyeOpenL - 1);
      }
      if (params.EyeOpenR > 1.05 && name.endsWith("_R")) {
        lx += (nu - 0.5) * 4 * (params.EyeOpenR - 1);
      }
    }

    // Linear Blend Skinning across bound bones
    const weights = mesh.weights[i] ?? [];
    let wx = 0;
    let wy = 0;
    for (let wIdx = 0; wIdx < weights.length; wIdx++) {
      const pair = weights[wIdx]!;
      const mat = skinMats.get(pair[0]);
      if (!mat) continue;
      const [px, py] = applyMat(mat, lx, ly);
      wx += px * pair[1];
      wy += py * pair[1];
    }
    if (weights.length === 0) {
      wx = lx;
      wy = ly;
    }

    outVerts[i * 2] = wx;
    outVerts[i * 2 + 1] = wy;
  }

  return {
    slot,
    vertices: outVerts,
    uvs: outUvs,
    indices: outIndices,
    opacity,
  };
}

/**
 * Derive live world-space elliptical hit regions from Bingo's deformed skeleton
 * so native macOS/Windows click-through & dragging work accurately everywhere on Bingo.
 */
export function computeBingoHitRegions(rig: BingoRigData, skelPose: BingoSkeletonPose): EllipseRegion[] {
  const regions: EllipseRegion[] = [];
  const posOf = (name: string) => skelPose.bonePositions.get(name);
  const toWorld = (ax: number, ay: number) => assetToWorld(ax, ay, rig.groundAnchor);

  const body = posOf("Body");
  if (body) {
    const bw = toWorld(body.x, body.y - 195);
    regions.push({
      x: bw.x - 122,
      y: bw.y - 68,
      width: 244,
      height: 136,
      kind: "ellipse",
    });
  }

  // Three cream peaks
  for (const [tipName, rx, ry] of [
    ["Cream_L_Tip", 56, 52],
    ["Cream_C_Tip", 56, 52],
    ["Cream_R_Tip", 56, 58],
  ] as const) {
    const tip = posOf(tipName);
    if (tip) {
      const w = toWorld(tip.x, tip.y + 40);
      regions.push({
        x: w.x - rx,
        y: w.y - ry,
        width: rx * 2,
        height: ry * 2,
        kind: "ellipse",
      });
    }
  }

  // Hands
  for (const handName of ["Hand_L", "Hand_R"] as const) {
    const hand = posOf(handName);
    if (hand) {
      const w = toWorld(hand.x, hand.y);
      regions.push({
        x: w.x - 28,
        y: w.y - 28,
        width: 56,
        height: 56,
        kind: "ellipse",
      });
    }
  }

  return regions;
}

/**
 * Map existing PoseEngine Pose (typing/mouse/sleep/petting) into independent left/right Bingo paw IK targets.
 * - While mousing (`!isTyping && mouseReach > 0.02`), Hand_L hugs the top of `pose.mouse` 1:1 while Hand_R rests.
 * - The instant typing starts (`isTyping`), both paws immediately switch to keyboard typing targets.
 */
export function poseToPawIK(pose: Pose): PawIKTargets | undefined {
  if (pose.sleeping || pose.paused) return undefined;
  const isTyping = pose.keyboardReady > 0.08 || pose.pressed.size > 0 || pose.anonymousTyping;

  if (!isTyping && pose.mouseReach > 0.02) {
    return {
      leftWorld: { x: pose.mouse.x + 2, y: pose.mouse.y - 6 },
      rightWorld: { x: pose.right.x, y: pose.right.y },
      leftWeight: Math.min(1, Math.pow(pose.mouseReach, 0.6)),
      rightWeight: 0,
      mouseReach: pose.mouseReach,
    };
  }

  const leftDist = Math.hypot(pose.left.x - PAW_REST.left.x, pose.left.y - PAW_REST.left.y);
  const rightDist = Math.hypot(pose.right.x - PAW_REST.right.x, pose.right.y - PAW_REST.right.y);

  const leftTyping = leftDist > 2.5 ? Math.min(1, pose.keyboardReady + (pose.pressed.size > 0 ? 0.35 : 0)) : 0;
  const rightTyping = rightDist > 2.5 ? Math.min(1, pose.keyboardReady + (pose.pressed.size > 0 ? 0.35 : 0)) : 0;

  const leftWeight = Math.min(1, Math.max(pose.mouseReach, leftTyping, pose.anonymousTyping ? 1 : 0));
  const rightWeight = Math.min(1, Math.max(rightTyping, pose.anonymousTyping ? 1 : 0));

  if (leftWeight <= 0.02 && rightWeight <= 0.02) return undefined;
  return {
    leftWorld: { x: pose.left.x, y: pose.left.y },
    rightWorld: { x: pose.right.x, y: pose.right.y },
    leftWeight,
    rightWeight,
    mouseReach: pose.mouseReach,
  };
}
