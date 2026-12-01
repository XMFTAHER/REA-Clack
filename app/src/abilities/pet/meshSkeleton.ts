import type { HitZoneSpec, StageAlignmentSpec } from "../../types/petManifest";
import type { EllipseRegion } from "../../types/protocol";
import type { Pose } from "../pose/pose";
import { PAW_REST } from "../scene/layout";
import type {
  BoneBindingRule,
  GenericDeformedSlot,
  GenericRigData,
  GenericSkeletonPose,
  Mat2D,
  PawIKConfig,
  PawIKTargets,
  ResolvedStageAlignment,
  RigBoneDef,
  RigSlotDef,
  SlotMorphRule,
  SlotOpacityRule,
} from "./meshTypes";
import type { NormalizedPetSignals } from "./signals";

const DEG_TO_RAD = Math.PI / 180;
const IDENTITY_MAT: Mat2D = [1, 0, 0, 1, 0, 0];

export const DEFAULT_WORLD_ANCHOR = { x: 230, y: 335 };
export const DEFAULT_RENDER_MARGIN = 320;
export const DEFAULT_ASSET_TO_WORLD = 0.285;

export function resolveStageAlignment(
  alignment?: Partial<StageAlignmentSpec>,
  rig?: Pick<GenericRigData, "sourceSize" | "groundAnchor">,
): ResolvedStageAlignment {
  const sourceSize = alignment?.sourceSize ?? rig?.sourceSize ?? { w: 1024, h: 1024 };
  const groundAnchor = alignment?.groundAnchor ?? rig?.groundAnchor ?? {
    x: sourceSize.w * 0.5,
    y: sourceSize.h * 0.865,
  };
  const worldAnchor = alignment?.worldAnchor ?? DEFAULT_WORLD_ANCHOR;
  let assetToWorld = DEFAULT_ASSET_TO_WORLD;
  if (typeof alignment?.assetToWorld === "number" && alignment.assetToWorld > 0) {
    assetToWorld = alignment.assetToWorld;
  } else if (typeof alignment?.targetWorldHeight === "number" && alignment.targetWorldHeight > 0) {
    assetToWorld = alignment.targetWorldHeight / Math.max(1, sourceSize.h);
  }
  return {
    sourceSize,
    groundAnchor,
    worldAnchor,
    assetToWorld,
    renderMargin: alignment?.renderMargin ?? DEFAULT_RENDER_MARGIN,
    providesOwnShadow: alignment?.providesOwnShadow ?? false,
  };
}

export function assetToWorldGeneric(
  ax: number,
  ay: number,
  align: Pick<ResolvedStageAlignment, "groundAnchor" | "worldAnchor" | "assetToWorld">,
): { x: number; y: number } {
  return {
    x: align.worldAnchor.x + (ax - align.groundAnchor.x) * align.assetToWorld,
    y: align.worldAnchor.y + (ay - align.groundAnchor.y) * align.assetToWorld,
  };
}

export function worldToAssetGeneric(
  wx: number,
  wy: number,
  align: Pick<ResolvedStageAlignment, "groundAnchor" | "worldAnchor" | "assetToWorld">,
): { x: number; y: number } {
  return {
    x: align.groundAnchor.x + (wx - align.worldAnchor.x) / align.assetToWorld,
    y: align.groundAnchor.y + (wy - align.worldAnchor.y) / align.assetToWorld,
  };
}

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

function invertMat(m: Mat2D): Mat2D {
  const det = m[0] * m[3] - m[1] * m[2];
  if (Math.abs(det) < 1e-8) return [1, 0, 0, 1, -m[4], -m[5]];
  const invDet = 1 / det;
  const a = m[3] * invDet;
  const b = -m[1] * invDet;
  const c = -m[2] * invDet;
  const d = m[0] * invDet;
  return [a, b, c, d, -(a * m[4] + c * m[5]), -(b * m[4] + d * m[5])];
}

function localTransform(tx: number, ty: number, rotRad: number, sx: number, sy: number): Mat2D {
  const c = Math.cos(rotRad);
  const s = Math.sin(rotRad);
  return [c * sx, s * sx, -s * sy, c * sy, tx, ty];
}

function applyMat(m: Mat2D, x: number, y: number): [number, number] {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

function clamp(v: number, min?: number, max?: number): number {
  let out = v;
  if (typeof min === "number") out = Math.max(min, out);
  if (typeof max === "number") out = Math.min(max, out);
  return out;
}

function stripScale(m: Mat2D): Mat2D {
  const sx = Math.hypot(m[0], m[1]) || 1;
  const sy = Math.hypot(m[2], m[3]) || 1;
  return [m[0] / sx, m[1] / sx, m[2] / sy, m[3] / sy, m[4], m[5]];
}

interface BoneDelta {
  dx: number;
  dy: number;
  drot: number;
  sx: number;
  sy: number;
}

function evaluateDataDrivenBoneDelta(
  boneName: string,
  rules: BoneBindingRule[] | undefined,
  rig: GenericRigData,
  params: Readonly<Record<string, number>>,
): BoneDelta {
  const out: BoneDelta = { dx: 0, dy: 0, drot: 0, sx: 1, sy: 1 };
  if (!Array.isArray(rules) || rules.length === 0) return out;

  const postRules: BoneBindingRule[] = [];
  for (const rule of rules) {
    if (!rule || typeof rule !== "object") continue;
    if (rule.mode === "volumeSquashFromSy") {
      postRules.push(rule);
      continue;
    }
    const val = params[rule.param] ?? 0;
    const raw = val - (rule.ref ?? 0);
    const v = rule.abs ? Math.abs(raw) : raw;
    const off = rule.offset ?? 0;
    const mode = rule.mode ?? "add";

    let contrib = 0;
    if (mode === "positive") {
      contrib = clamp(Math.max(0, v) * rule.scale + off, rule.clampMin, rule.clampMax);
    } else if (mode === "oneMinusClamped") {
      const clampedIn = clamp(val, rule.clampMin ?? 0, rule.clampMax ?? 1);
      contrib = 1 + (1 - clampedIn) * rule.scale + off;
    } else if (mode === "inverse") {
      const denom = Math.max(rule.clampMin ?? 0.35, val);
      contrib = rule.scale / denom + off;
    } else if (mode === "bounceShrink") {
      contrib = clamp(1 - Math.max(0, val) * rule.scale + off, rule.clampMin ?? 0.6, rule.clampMax ?? 1);
    } else {
      contrib = clamp(v * rule.scale + off, rule.clampMin, rule.clampMax);
    }

    if (rule.axis === "dx") {
      out.dx = mode === "set" ? contrib : out.dx + contrib;
    } else if (rule.axis === "dy") {
      out.dy = mode === "set" ? contrib : out.dy + contrib;
    } else if (rule.axis === "drot") {
      const rad = rule.unit === "rad" ? contrib : contrib * DEG_TO_RAD;
      out.drot = mode === "set" ? rad : out.drot + rad;
    } else if (rule.axis === "sx") {
      if (mode === "set" || mode === "oneMinusClamped" || mode === "inverse") {
        out.sx = contrib;
      } else if (mode === "bounceShrink") {
        out.sx *= contrib;
      } else if (mode === "mul") {
        out.sx *= 1 + contrib;
      } else {
        out.sx += contrib;
      }
    } else if (rule.axis === "sy") {
      if (mode === "set" || mode === "oneMinusClamped" || mode === "inverse") {
        out.sy = contrib;
      } else if (mode === "bounceShrink") {
        out.sy *= contrib;
      } else if (mode === "mul") {
        out.sy *= 1 + contrib;
      } else {
        out.sy += contrib;
      }
    }
  }

  const bc = rig.boneClamps?.[boneName];
  if (bc) {
    out.dx = clamp(out.dx, bc.dxMin, bc.dxMax);
    out.dy = clamp(out.dy, bc.dyMin, bc.dyMax);
    out.sx = clamp(out.sx, bc.sxMin, bc.sxMax);
    out.sy = clamp(out.sy, bc.syMin, bc.syMax);
  }

  for (const rule of postRules) {
    if (rule.axis === "sx") {
      out.sx *= 1 / Math.sqrt(Math.max(rule.clampMin ?? 0.55, out.sy));
    }
  }

  return out;
}

/** 仅当旧版 Bingo rig.json 未携带 boneBindings 时使用的内置回退规则 */
function legacyBingoBoneDelta(name: string, params: Readonly<Record<string, number>>): BoneDelta {
  const p = (k: string, def = 0) => params[k] ?? def;
  const squashClamped = Math.max(-0.35, Math.min(0.4, p("BodySquash") + p("Breath") * 0.024));
  const bodyScaleY = 1 + squashClamped;
  const bodyScaleX = 1 / Math.sqrt(Math.max(0.55, bodyScaleY));

  switch (name) {
    case "Shadow": {
      const bounceShrink = Math.max(0.6, 1 - Math.max(0, p("BodyBounce")) * 0.01);
      return {
        dx: p("DragX") * 14,
        dy: 0,
        drot: 0,
        sx: bodyScaleX * bounceShrink,
        sy: bounceShrink,
      };
    }
    case "Body":
      return {
        dx: p("DragX") * 22,
        dy: -p("BodyBounce") * 2.1 - p("DragY") * 18,
        drot: (p("BodyAngle") + p("DragX") * 6.5) * DEG_TO_RAD,
        sx: bodyScaleX,
        sy: bodyScaleY,
      };
    case "Cream_L":
      return {
        dx: p("EyeLookX") * 2.5,
        dy: -p("Breath") * 2.2,
        drot: p("CreamSwayL") * 0.55 * DEG_TO_RAD,
        sx: 1,
        sy: 1 + p("Breath") * 0.018,
      };
    case "Cream_L_Tip":
      return {
        dx: p("CreamSwayL") * 1.15,
        dy: -Math.abs(p("CreamSwayL")) * 0.16,
        drot: p("CreamSwayL") * 1.15 * DEG_TO_RAD,
        sx: 1,
        sy: 1,
      };
    case "Cream_C":
      return {
        dx: p("EyeLookX") * 2.0,
        dy: -p("Breath") * 2.6,
        drot: p("CreamSwayC") * 0.52 * DEG_TO_RAD,
        sx: 1,
        sy: 1 + p("Breath") * 0.02,
      };
    case "Cream_C_Tip":
      return {
        dx: p("CreamSwayC") * 1.2,
        dy: -Math.abs(p("CreamSwayC")) * 0.16,
        drot: p("CreamSwayC") * 1.1 * DEG_TO_RAD,
        sx: 1,
        sy: 1,
      };
    case "Cream_R":
      return {
        dx: p("EyeLookX") * 2.5,
        dy: -p("Breath") * 2.4,
        drot: p("CreamSwayR") * 0.55 * DEG_TO_RAD,
        sx: 1,
        sy: 1 + p("Breath") * 0.018,
      };
    case "Cream_R_Tip":
      return {
        dx: p("CreamSwayR") * 1.35,
        dy: -Math.abs(p("CreamSwayR")) * 0.2,
        drot: p("CreamSwayR") * 1.25 * DEG_TO_RAD,
        sx: 1,
        sy: 1,
      };
    case "Face":
      return {
        dx: p("EyeLookX") * 14,
        dy: p("EyeLookY") * 9 - p("Breath") * 2.2,
        drot: p("EyeLookX") * 2.2 * DEG_TO_RAD,
        sx: 1,
        sy: 1,
      };
    case "Eye_L":
      return {
        dx: 0,
        dy: 0,
        drot: 0,
        sx: 1 + (1 - Math.min(1, p("EyeOpenL", 1))) * 0.08,
        sy: Math.max(0.08, p("EyeOpenL", 1)),
      };
    case "Eye_R":
      return {
        dx: 0,
        dy: 0,
        drot: 0,
        sx: 1 + (1 - Math.min(1, p("EyeOpenR", 1))) * 0.08,
        sy: Math.max(0.08, p("EyeOpenR", 1)),
      };
    case "Pupil_L":
    case "Pupil_R": {
      const eyeOpen = name === "Pupil_L" ? p("EyeOpenL", 1) : p("EyeOpenR", 1);
      return {
        dx: p("EyeLookX") * 13,
        dy: p("EyeLookY") * 14,
        drot: 0,
        sx: 1,
        sy: 1 / Math.max(0.35, eyeOpen),
      };
    }
    case "Mouth":
      return {
        dx: p("EyeLookX") * 2.5,
        dy: p("EyeLookY") * 1.5,
        drot: 0,
        sx: 1 + p("MouthSmile") * 0.08,
        sy: 1,
      };
    case "Cheek_L":
    case "Cheek_R":
      return {
        dx: 0,
        dy: Math.max(0, p("MouthSmile")) * -2.5,
        drot: 0,
        sx: 1 + Math.max(0, p("CheekBlush", 0.85) - 0.85) * 0.16,
        sy: 1 + Math.max(0, p("CheekBlush", 0.85) - 0.85) * 0.12,
      };
    case "Arm_L":
      return { dx: 0, dy: -p("Breath") * 1.5, drot: -p("ArmAngleL") * DEG_TO_RAD, sx: 1, sy: 1 };
    case "Arm_R":
      return { dx: 0, dy: -p("Breath") * 1.5, drot: p("ArmAngleR") * DEG_TO_RAD, sx: 1, sy: 1 };
    case "Hand_L":
      return { dx: 0, dy: 0, drot: p("HandAngleL") * DEG_TO_RAD, sx: 1, sy: 1 };
    case "Hand_R":
      return { dx: 0, dy: 0, drot: p("HandAngleR") * DEG_TO_RAD, sx: 1, sy: 1 };
    default:
      return { dx: 0, dy: 0, drot: 0, sx: 1, sy: 1 };
  }
}

function resolvePawIKConfig(rig: GenericRigData, boneMap: Map<string, RigBoneDef>): PawIKConfig | null {
  if (rig.pawIK) return rig.pawIK;
  if (
    boneMap.has("Arm_L") &&
    boneMap.has("Hand_L") &&
    boneMap.has("Arm_R") &&
    boneMap.has("Hand_R")
  ) {
    return {
      leftArmBone: "Arm_L",
      leftHandBone: "Hand_L",
      rightArmBone: "Arm_R",
      rightHandBone: "Hand_R",
      maxReach: 360,
      stretchLimit: 4.6,
      handAimScale: 0.25,
    };
  }
  return null;
}

export interface EvaluateSkeletonOptions {
  ik?: PawIKTargets;
  align?: ResolvedStageAlignment;
  state?: string;
  time?: number;
  signals?: NormalizedPetSignals;
}

/**
 * 数据驱动的通用层级骨骼与三角网格变形评估器：
 * 依据 `boneBindings`、`boneClamps`、`pawIK`、`opacityRule`、`morphRule` 统一驱动任意 2D 骨骼模型；
 * 当旧版 `bingo.rig.json` 缺少扩展字段时自动平滑回退到等价内置规则。
 */
export function evaluateGenericSkeletonAndMeshes(
  rig: GenericRigData,
  params: Readonly<Record<string, number>>,
  opts: EvaluateSkeletonOptions = {},
): GenericSkeletonPose {
  const align = opts.align ?? resolveStageAlignment(undefined, rig);
  const ik = opts.ik;
  const boneMap = new Map<string, RigBoneDef>();
  for (const b of rig.bones) boneMap.set(b.name, b);

  const worldMats = new Map<string, Mat2D>();
  const bonePositions = new Map<string, { x: number; y: number; parent: string | null }>();
  const restWorld = new Map<string, Mat2D>();
  const skinMats = new Map<string, Mat2D>();
  const useDataBindings = Boolean(rig.boneBindings);

  for (const bone of rig.bones) {
    const parentBone = bone.parent ? boneMap.get(bone.parent) : undefined;
    const relX = parentBone ? bone.x - parentBone.x : bone.x;
    const relY = parentBone ? bone.y - parentBone.y : bone.y;

    const restLocal = localTransform(relX, relY, bone.rotation, bone.sx, bone.sy);
    const parentRest: Mat2D = bone.parent ? (restWorld.get(bone.parent) ?? IDENTITY_MAT) : IDENTITY_MAT;
    restWorld.set(bone.name, mulMat(parentRest, restLocal));

    const d = useDataBindings
      ? evaluateDataDrivenBoneDelta(bone.name, rig.boneBindings?.[bone.name], rig, params)
      : legacyBingoBoneDelta(bone.name, params);

    const posedLocal = localTransform(
      relX + d.dx,
      relY + d.dy,
      bone.rotation + d.drot,
      bone.sx * d.sx,
      bone.sy * d.sy,
    );
    const rawParentPosed: Mat2D = bone.parent ? (worldMats.get(bone.parent) ?? IDENTITY_MAT) : IDENTITY_MAT;
    const parentPosed = bone.inheritScale === false ? stripScale(rawParentPosed) : rawParentPosed;
    const posedW = mulMat(parentPosed, posedLocal);
    worldMats.set(bone.name, posedW);
    bonePositions.set(bone.name, { x: posedW[4], y: posedW[5], parent: bone.parent });
  }

  const ikActiveBones = new Set<string>();
  const pawIKCfg = resolvePawIKConfig(rig, boneMap);
  if (pawIKCfg && ik && (ik.leftWeight > 0.001 || ik.rightWeight > 0.001)) {
    const maxReach = pawIKCfg.maxReach ?? 360;
    const stretchLimit = pawIKCfg.stretchLimit ?? 4.6;
    const handAimScale = pawIKCfg.handAimScale ?? 0.25;

    const applyPawIK = (
      armName: string,
      handName: string,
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

      ikActiveBones.add(armName);
      ikActiveBones.add(handName);

      const targetAsset = worldToAssetGeneric(targetWorld.x, targetWorld.y, align);
      const restDx = targetAsset.x - handWorld[4];
      const restDy = targetAsset.y - handWorld[5];

      const reachDist = Math.hypot(targetAsset.x - armWorld[4], targetAsset.y - armWorld[5]);
      const clampedScale = reachDist > maxReach ? maxReach / reachDist : 1;
      const clampedTargetX = armWorld[4] + (targetAsset.x - armWorld[4]) * clampedScale;
      const clampedTargetY = armWorld[5] + (targetAsset.y - armWorld[5]) * clampedScale;

      const wx = handWorld[4] + (clampedTargetX - handWorld[4]) * w;
      const wy = handWorld[5] + (clampedTargetY - handWorld[5]) * w;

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

      const stretch = Math.min(stretchLimit, nLen / rLen);
      const perp = Math.max(0.72, Math.min(1.05, 1 / Math.sqrt(Math.max(0.5, stretch))));

      const a = nx * stretch * ux + qx * perp * px;
      const b = ny * stretch * ux + qy * perp * px;
      const c = nx * stretch * uy + qx * perp * py;
      const d = ny * stretch * uy + qy * perp * py;

      worldMats.set(armName, [a, b, c, d, sx, sy]);

      const restAngle = Math.atan2(rvy, rvx);
      const curAngle = Math.atan2(nvy, nvx);
      let dAngle = curAngle - restAngle;
      while (dAngle > Math.PI) dAngle -= Math.PI * 2;
      while (dAngle < -Math.PI) dAngle += Math.PI * 2;
      const aimAngle = Math.max(-0.42, Math.min(0.42, dAngle * handAimScale * w));
      const handScale = 1 - 0.16 * w;
      const hc = Math.cos(aimAngle) * handScale;
      const hs = Math.sin(aimAngle) * handScale;

      worldMats.set(handName, [hc, hs, -hs, hc, wx, wy]);
      bonePositions.set(armName, { x: sx, y: sy, parent: armBone.parent });
      bonePositions.set(handName, { x: wx, y: wy, parent: armName });
    };

    applyPawIK(pawIKCfg.leftArmBone, pawIKCfg.leftHandBone, ik.leftWeight, ik.leftWorld);
    applyPawIK(pawIKCfg.rightArmBone, pawIKCfg.rightHandBone, ik.rightWeight, ik.rightWorld);
  }

  for (const bone of rig.bones) {
    const rw = restWorld.get(bone.name)!;
    const pw = worldMats.get(bone.name)!;
    skinMats.set(bone.name, mulMat(pw, invertMat(rw)));
  }

  const deformedSlots: GenericDeformedSlot[] = rig.slots.map((slot) =>
    deformGenericSlot(slot, rig, params, skinMats, ikActiveBones, opts),
  );

  return { worldMats, bonePositions, deformedSlots };
}

function evaluateOpacityRule(
  rule: SlotOpacityRule,
  params: Readonly<Record<string, number>>,
  opts: EvaluateSkeletonOptions,
): number {
  if (rule.kind === "state") {
    const curState = opts.state ?? "idle";
    const stateMatch = Boolean(rule.states?.includes(curState));
    const sigVal = rule.signal && opts.signals ? opts.signals[rule.signal] : 0;
    const sigMatch = Boolean(rule.signal && sigVal >= (rule.signalThreshold ?? 0.25));
    if (!stateMatch && !sigMatch) return 0;
    const base = rule.pulseBase ?? 1;
    const amp = rule.pulseAmp ?? 0;
    const freq = rule.pulseFreq ?? 0;
    if (amp === 0 || freq === 0) return clamp(base, 0, 1);
    return clamp(base + amp * Math.sin((opts.time ?? 0) * freq), 0, 1);
  }

  const val = rule.param ? (params[rule.param] ?? 0) : 0;
  if (rule.kind === "step") {
    const th = rule.threshold ?? 0.5;
    return val >= th ? (rule.above ?? 1) : (rule.below ?? 0);
  }

  if (rule.kind === "range") {
    const lo = rule.min ?? 0;
    const hi = rule.max ?? 1;
    if (val < lo || val >= hi) return 0;
    const fadeIn = rule.fadeIn ?? 0;
    if (fadeIn > 0) {
      return Math.max(0, Math.min(1, (val - lo) / fadeIn));
    }
    return 1;
  }

  // "ramp"
  const lo = rule.min ?? 0;
  const hi = rule.max ?? 1;
  const span = hi - lo;
  const t = Math.abs(span) < 1e-6 ? (val >= hi ? 1 : 0) : Math.max(0, Math.min(1, (val - lo) / span));
  const outMin = rule.outMin ?? 0;
  const outMax = rule.outMax ?? 1;
  return outMin + (outMax - outMin) * t;
}

function legacyBingoSlotOpacity(slot: RigSlotDef, params: Readonly<Record<string, number>>): number {
  const { deformKind, name } = slot;
  const p = (k: string, def = 0) => params[k] ?? def;
  if (deformKind === "eyelid") {
    const eyeOpen = name.endsWith("_L") ? p("EyeOpenL", 1) : p("EyeOpenR", 1);
    return Math.max(0, Math.min(1, (0.36 - eyeOpen) / 0.28));
  }
  if (deformKind === "eye" || deformKind === "pupil") {
    const eyeOpen = name.endsWith("_L") ? p("EyeOpenL", 1) : p("EyeOpenR", 1);
    return Math.max(0, Math.min(1, (eyeOpen - 0.1) / 0.22));
  }
  if (deformKind === "mouthOpen") {
    return Math.max(0, Math.min(1, (p("MouthOpen", 0.12) - 0.14) / 0.24));
  }
  if (deformKind === "mouthClosed") {
    return Math.max(0, Math.min(1, (0.32 - p("MouthOpen", 0.12)) / 0.24));
  }
  if (deformKind === "cheek") {
    return Math.max(0.2, Math.min(1, p("CheekBlush", 0.85)));
  }
  return 1;
}

function resolveMorphRule(slot: RigSlotDef, rig: GenericRigData): SlotMorphRule | null {
  const explicit = rig.morphRule?.[slot.name];
  if (explicit) return explicit;
  if (rig.morphRule) return null;

  // 旧版 Bingo deformKind 回退
  switch (slot.deformKind) {
    case "body":
      return { kind: "bodyBreathShear", breathParam: "Breath", dragXParam: "DragX", dragYParam: "DragY" };
    case "mouthOpen":
      return { kind: "mouthOpen", openParam: "MouthOpen", smileParam: "MouthSmile", centerY: 724 };
    case "mouthClosed":
      return { kind: "mouthClosed", smileParam: "MouthSmile" };
    case "eye":
      return { kind: "eyeWiden", openParam: slot.name.endsWith("_L") ? "EyeOpenL" : "EyeOpenR" };
    default:
      return null;
  }
}

function deformGenericSlot(
  slot: RigSlotDef,
  rig: GenericRigData,
  params: Readonly<Record<string, number>>,
  skinMats: Map<string, Mat2D>,
  ikActiveBones: Set<string>,
  opts: EvaluateSkeletonOptions,
): GenericDeformedSlot {
  const { mesh } = slot;
  const vCount = mesh.vertices.length / 2;
  const outVerts = new Float32Array(mesh.vertices.length);
  const outUvs = new Float32Array(mesh.uvs);
  const outIndices = new Uint16Array(mesh.indices);

  const opRule = rig.opacityRule?.[slot.name];
  const opacity = opRule
    ? evaluateOpacityRule(opRule, params, opts)
    : rig.opacityRule
      ? 1
      : legacyBingoSlotOpacity(slot, params);

  const morph = resolveMorphRule(slot, rig);
  const skipArmStretch = Boolean(
    morph?.kind === "armStretch" && ikActiveBones.has(morph.armBone ?? slot.bone),
  );

  for (let i = 0; i < vCount; i++) {
    let lx = mesh.vertices[i * 2] ?? 0;
    let ly = mesh.vertices[i * 2 + 1] ?? 0;
    const rawNu = mesh.normalized?.[i * 2] ?? 0.5;
    const rawNv = mesh.normalized?.[i * 2 + 1] ?? 0.5;
    const nu = Math.max(0, Math.min(1, Number.isFinite(rawNu) ? rawNu : 0.5));
    const nv = Math.max(0, Math.min(1, Number.isFinite(rawNv) ? rawNv : 0.5));

    if (morph && !skipArmStretch) {
      if (morph.kind === "bodyBreathShear") {
        const breath = params[morph.breathParam ?? "Breath"] ?? 0;
        const dragX = params[morph.dragXParam ?? "DragX"] ?? 0;
        const dragY = params[morph.dragYParam ?? "DragY"] ?? 0;
        const bellyWeight = Math.sin(nv * Math.PI) * Math.sin(nu * Math.PI);
        const bulge = breath * 6.5 * bellyWeight;
        lx += (nu - 0.5) * bulge * 1.4;
        ly -= breath * 3.5 * (1 - nv);
        lx += dragX * 14 * (1 - nv);
        ly += Math.abs(dragX) * 6 * nv + dragY * 14 * nv;
      } else if (morph.kind === "mouthOpen") {
        const mouthOpen = params[morph.openParam ?? "MouthOpen"] ?? 0.12;
        const mouthSmile = params[morph.smileParam ?? "MouthSmile"] ?? 0.35;
        const openScale = 0.35 + mouthOpen * 0.95;
        const cy = morph.centerY ?? 724;
        ly = cy + (ly - cy) * openScale;
        const cornerDist = Math.abs(nu - 0.5) * 2;
        ly -= mouthSmile * 10 * cornerDist * cornerDist * (1 - nv * 0.6);
        lx += (nu - 0.5) * mouthSmile * 6;
      } else if (morph.kind === "mouthClosed") {
        const mouthSmile = params[morph.smileParam ?? "MouthSmile"] ?? 0.35;
        const cornerDist = Math.abs(nu - 0.5) * 2;
        ly -= mouthSmile * 12 * cornerDist * cornerDist;
      } else if (morph.kind === "eyeWiden") {
        const eyeOpen = params[morph.openParam ?? "EyeOpenL"] ?? 1;
        if (eyeOpen > 1.05) {
          lx += (nu - 0.5) * 4 * (eyeOpen - 1);
        }
      } else if (morph.kind === "armStretch") {
        const stretch = params[morph.stretchParam ?? "ParamArmLStretch"] ?? 1;
        if (Math.abs(stretch - 1) > 0.005) {
          const shoulderY = morph.shoulderY ?? 650;
          const frac = Math.max(0, Math.min(1, nv));
          if (ly >= shoulderY - 8) {
            const extra = (stretch - 1) * 145 * Math.pow(frac, 1.08);
            const bend = (stretch - 1) * (morph.bendSign ?? 0) * 4 * Math.sin(Math.PI * frac);
            ly += extra;
            lx += bend;
          }
        }
      }
    }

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
 * 依据 manifest.interactions.hitZones（或旧版 Bingo 骨骼兜底）实时计算世界空间命中椭圆区域。
 */
export function computeGenericHitRegions(
  rig: GenericRigData,
  skelPose: GenericSkeletonPose,
  hitZones?: HitZoneSpec[],
  align?: ResolvedStageAlignment,
): EllipseRegion[] {
  const resolvedAlign = align ?? resolveStageAlignment(undefined, rig);
  const toWorld = (ax: number, ay: number) => assetToWorldGeneric(ax, ay, resolvedAlign);

  if (hitZones && hitZones.length > 0) {
    const out: EllipseRegion[] = [];
    for (const z of hitZones) {
      const bonePos = z.bone ? skelPose.bonePositions.get(z.bone) : undefined;
      const baseAsset = bonePos ?? { x: resolvedAlign.sourceSize.w * 0.5, y: resolvedAlign.groundAnchor.y * 0.65 };
      if (z.space === "world") {
        const wCenter = toWorld(baseAsset.x, baseAsset.y);
        const cx = wCenter.x + (z.offset?.x ?? 0);
        const cy = wCenter.y + (z.offset?.y ?? 0);
        out.push({
          x: cx - z.rx,
          y: cy - z.ry,
          width: z.rx * 2,
          height: z.ry * 2,
          kind: "ellipse",
        });
      } else {
        const wCenter = toWorld(baseAsset.x + (z.offset?.x ?? 0), baseAsset.y + (z.offset?.y ?? 0));
        const rx = z.rx * resolvedAlign.assetToWorld;
        const ry = z.ry * resolvedAlign.assetToWorld;
        out.push({
          x: wCenter.x - rx,
          y: wCenter.y - ry,
          width: rx * 2,
          height: ry * 2,
          kind: "ellipse",
        });
      }
    }
    if (out.length > 0) return out;
  }

  const regions: EllipseRegion[] = [];
  const posOf = (name: string) => skelPose.bonePositions.get(name);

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

  if (regions.length > 0) return regions;

  // 任意新骨骼的通用兜底包围盒
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const [, bp] of skelPose.bonePositions) {
    const w = toWorld(bp.x, bp.y);
    minX = Math.min(minX, w.x);
    minY = Math.min(minY, w.y);
    maxX = Math.max(maxX, w.x);
    maxY = Math.max(maxY, w.y);
  }
  if (Number.isFinite(minX)) {
    const pad = 42;
    return [
      {
        x: minX - pad,
        y: minY - pad,
        width: Math.max(90, maxX - minX + pad * 2),
        height: Math.max(90, maxY - minY + pad * 2),
        kind: "ellipse",
      },
    ];
  }
  return [{ x: 112, y: 185, width: 236, height: 155, kind: "ellipse" }];
}

/** 将 Pose 映射为左右双爪通用 IK 目标 */
export function poseToGenericPawIK(pose: Pose): PawIKTargets | undefined {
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
