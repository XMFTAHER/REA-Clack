// Bingo ↔ 猫咪「推推搡搡 + 渐进挤压蓄压 → 狠劲一下弹飞」交接动画
// - 猫 → Bingo: 猫死赖桌前伸爪反抗，Bingo 推搡拉锯后后撤深蹲狠使一身劲，"噗"将猫弹飞出右侧
// - Bingo → 猫: 猫反复拱挤，Bingo 软陶身体越挤越扁拉高拼命顶抗，极限时"噗"地弹簧般弹飞

import { defaultPose, type Pose } from "../pose/pose";
import { createDefaultParameters } from "../bingo/parameters";
import type { PushBingoState } from "../bingo/types";
import type { Breed } from "../../types/protocol";
import { drawWalkingCat, type WalkCat } from "./cat/handover";
import { paletteOf } from "./cat/palette";
import { lerp, norm, sittingHitRegions, smooth, type EllipseRegion } from "./cat/shared";
import { drawCatArm, drawCatHead, drawSittingCatBack, drawSittingCatFront } from "./cat/sitting";

export type { PushBingoState };

export const PUSH_HANDOVER_TIMELINE = {
  approachEnd: 650,
  shoveEnd: 2350,
  burstEnd: 2750,
  popEnd: 3500,
  settleEnd: 4050,
  end: 4400,
} as const;

export interface PushCatState {
  breed: "black" | "siamese";
  x: number;
  y: number;
  tilt: number;
  scaleX: number;
  scaleY: number;
  alpha: number;
  mode: "sitting" | "walking";
  walkCat?: WalkCat;
  look: number;
  tension: number;
  pushBack: number;
  working: number;
}

export interface PushHandoverFrame {
  from: Breed;
  to: Breed;
  elapsed: number;
  bingo: PushBingoState | null;
  cat: PushCatState | null;
}

export type PushBingoDrawer = (
  ctx: CanvasRenderingContext2D,
  state: PushBingoState,
  pass: "back" | "front" | "all",
  pose: Pose,
) => void;

function fadeByEdges(x: number, enterLo: number, enterHi: number, exitLo: number, exitHi: number): number {
  const enter = norm(x, enterLo, enterHi);
  const exit = 1 - norm(x, exitLo, exitHi);
  return smooth(Math.min(enter, exit));
}

/** 计算给定时间点 (ms) 下 Bingo ↔ 猫「挤压蓄压 + 弹飞」交接双方的完整状态 */
export function computePushHandoverFrame(from: Breed, to: Breed, elapsedMs: number): PushHandoverFrame {
  const T = PUSH_HANDOVER_TIMELINE;
  const t = Math.max(0, Math.min(T.end, elapsedMs));

  // 方向 A: 猫 → Bingo（推推搡搡拉锯 + 狠劲蓄力 → 噗！猫被弹飞）
  if (to === "bingo") {
    const catBreed: "black" | "siamese" = from === "siamese" ? "siamese" : "black";

    // ---------- 猫状态 ----------
    let catX = 231;
    let catY = 330;
    let catTilt = 0;
    let catScaleX = 1;
    let catScaleY = 1;
    let catLook = 0;
    let catTension = 0;
    let catPushBack = 0;
    let catWorking = 1;
    let catAlpha = 1;

    if (t < T.approachEnd) {
      const p = smooth(norm(t, 100, T.approachEnd));
      catLook = lerp(0, -0.7, p);
      catTension = 0.55 * p;
      catWorking = 1 - p;
    } else if (t < T.shoveEnd) {
      const u = norm(t, T.approachEnd, T.shoveEnd);
      const su = smooth(u);
      const bout = Math.sin(u * Math.PI * 5); // 3 轮不情愿推搡拉锯
      catX = lerp(231, 268, su) + bout * 11;
      catTilt = -0.08 * smooth(norm(u, 0, 0.15)) - 0.06 * Math.max(0, -bout);
      catScaleX = 1 - 0.14 * su - 0.06 * Math.max(0, bout);
      catScaleY = 1 + 0.1 * su + 0.04 * Math.max(0, bout);
      catLook = -0.82;
      catTension = 0.85 + 0.15 * Math.abs(bout);
      catPushBack = Math.max(0, -bout) * smooth(norm(u, 0, 0.12));
      catWorking = 0;
    } else if (t < T.burstEnd) {
      const b = norm(t, T.shoveEnd, T.burstEnd);
      catLook = -0.88;
      catTension = 1;
      catWorking = 0;
      if (b < 0.55) {
        const w = smooth(norm(b, 0, 0.55));
        catX = lerp(268, 252, w);
        catTilt = lerp(-0.08, -0.14, w);
        catScaleX = lerp(0.86, 0.9, w);
        catScaleY = lerp(1.1, 1.04, w);
        catPushBack = 0.55 * w;
      } else {
        const c = smooth(norm(b, 0.55, 1));
        const tremble = Math.sin(b * 42) * 2.5 * c;
        catX = lerp(252, 280, c) + tremble;
        catTilt = lerp(-0.14, -0.05, c);
        catScaleX = lerp(0.9, 0.66, c);
        catScaleY = lerp(1.04, 1.28, c);
        catPushBack = 0.55 * (1 - c);
      }
    } else if (t < T.popEnd) {
      const p = norm(t, T.burstEnd, T.popEnd);
      const popEase = 1 - Math.pow(1 - p, 2.3);
      const damped = Math.exp(-p * 3.8) * Math.sin(p * Math.PI * 3.5);
      const stretchP = smooth(Math.min(1, p * 3));
      catX = lerp(280, 650, popEase);
      catY = 330 - Math.sin(Math.PI * Math.min(1, p * 1.15)) * 72;
      catTilt = lerp(-0.05, 0.42, smooth(norm(p, 0, 0.5)));
      catScaleX = lerp(0.66, 1.16, stretchP) + 0.12 * damped;
      catScaleY = lerp(1.28, 0.86, stretchP) - 0.12 * damped;
      catLook = -0.92;
      catTension = 1;
      catWorking = 0;
      catAlpha = fadeByEdges(catX, -120, -40, 485, 630);
    } else {
      catAlpha = 0;
    }

    const cat: PushCatState | null =
      t < T.popEnd && catAlpha > 0.01
        ? {
            breed: catBreed,
            x: catX,
            y: catY,
            tilt: catTilt,
            scaleX: catScaleX,
            scaleY: catScaleY,
            alpha: catAlpha,
            mode: "sitting",
            look: catLook,
            tension: catTension,
            pushBack: catPushBack,
            working: catWorking,
          }
        : null;

    // ---------- Bingo 状态 ----------
    let bx = 230;
    let by = 335;
    let scaleX = 0.94;
    let scaleY = 0.94;
    const tilt = 0;
    let pawWeight = 0;
    let pawTargetWorld: { x: number; y: number } | undefined;
    let passMode: "all" | "split" = "all";
    let working = 0;
    const params = createDefaultParameters();

    if (t < T.approachEnd) {
      const p = smooth(norm(t, 0, T.approachEnd));
      bx = lerp(-75, 84, p);
      by = 335 - Math.sin(Math.PI * p) * 14;
      params.BodyAngle = lerp(14, 10, p);
      params.BodyBounce = Math.sin(Math.PI * p) * 12;
      params.BodySquash = (p - 0.5) * 0.12;
      params.EyeLookX = 0.92;
      params.EyeOpenL = 1.04;
      params.EyeOpenR = 1.04;
      params.MouthOpen = 0.32;
      params.MouthSmile = 0.45;
      params.CheekBlush = 1.05;
      params.CreamSwayL = -8 * p;
      params.CreamSwayC = -9 * p;
      params.CreamSwayR = -11 * p;
      pawWeight = lerp(0, 0.9, smooth(norm(t, 220, T.approachEnd)));
      pawTargetWorld = { x: lerp(bx + 70, 177, p), y: 278 };
    } else if (t < T.shoveEnd) {
      const u = norm(t, T.approachEnd, T.shoveEnd);
      const su = smooth(u);
      const bout = Math.sin(u * Math.PI * 5);
      bx = lerp(84, 128, su) + bout * 14;
      by = 335 - Math.max(0, bout) * 6;
      params.BodyAngle = 12 + bout * 8;
      params.BodySquash = -0.06 * Math.max(0, -bout) + 0.08 * Math.max(0, bout);
      params.BodyBounce = Math.max(0, bout) * 7;
      params.EyeLookX = 0.95;
      params.EyeOpenL = 0.88 - 0.1 * Math.abs(bout);
      params.EyeOpenR = 0.88 - 0.1 * Math.abs(bout);
      params.MouthOpen = 0.24 + 0.18 * Math.max(0, bout);
      params.MouthSmile = -0.25 + 0.35 * bout;
      params.CheekBlush = 1.25;
      params.ArmAngleL = 22 + bout * 12;
      params.CreamSwayL = -8 - bout * 9;
      params.CreamSwayC = -10 - bout * 10;
      params.CreamSwayR = -12 - bout * 12;
      pawWeight = 1;
      pawTargetWorld = { x: catX - 54, y: 278 };
    } else if (t < T.burstEnd) {
      const b = norm(t, T.shoveEnd, T.burstEnd);
      params.EyeLookX = 0.95;
      params.CheekBlush = 1.45;
      pawWeight = 1;
      if (b < 0.55) {
        // 狠了一身劲：后撤深蹲蓄力
        const w = smooth(norm(b, 0, 0.55));
        bx = lerp(128, 92, w) + Math.sin(b * 44) * 1.6 * w;
        scaleX = lerp(0.94, 1.12, w);
        scaleY = lerp(0.94, 0.78, w);
        params.BodyAngle = lerp(12, -16, w);
        params.BodySquash = lerp(0, -0.22, w);
        params.EyeOpenL = lerp(0.88, 0.62, w);
        params.EyeOpenR = lerp(0.88, 0.62, w);
        params.MouthOpen = 0.16;
        params.MouthSmile = -0.45;
        params.ArmAngleL = 32;
        params.CreamSwayL = lerp(-8, 12, w);
        params.CreamSwayC = lerp(-10, 14, w);
        params.CreamSwayR = lerp(-12, 16, w);
        pawTargetWorld = { x: lerp(214, catX - 56, w), y: 282 };
      } else {
        // 猛冲顶压猫咪到极限
        const c = smooth(norm(b, 0.55, 1));
        bx = lerp(92, 188, c);
        scaleX = lerp(1.12, 0.96, c);
        scaleY = lerp(0.78, 0.98, c);
        params.BodyAngle = lerp(-16, 20, c);
        params.BodySquash = lerp(-0.22, 0.16, c);
        params.BodyBounce = 12 * c;
        params.EyeOpenL = lerp(0.62, 1.05, c);
        params.EyeOpenR = lerp(0.62, 1.05, c);
        params.MouthOpen = lerp(0.16, 0.72, c);
        params.MouthSmile = lerp(-0.45, 0.75, c);
        params.ArmAngleL = 36;
        params.CreamSwayL = lerp(12, -18, c);
        params.CreamSwayC = lerp(14, -20, c);
        params.CreamSwayR = lerp(16, -22, c);
        pawTargetWorld = { x: Math.min(catX - 48, bx + 132), y: 274 };
      }
    } else if (t < T.popEnd) {
      const p = smooth(norm(t, T.burstEnd, T.popEnd));
      bx = lerp(188, 204, p);
      by = 335 - Math.sin(Math.PI * p) * 10;
      scaleX = lerp(0.96, 0.98, p);
      scaleY = lerp(0.98, 0.98, p);
      params.BodyAngle = lerp(20, 6, p);
      params.BodyBounce = 10 * (1 - p);
      params.EyeLookX = lerp(0.9, 0.45, p);
      params.MouthOpen = lerp(0.72, 0.55, p);
      params.MouthSmile = 0.9;
      params.CheekBlush = 1.25;
      params.ArmAngleL = 24 * (1 - p);
      params.CreamSwayL = -16 * (1 - p);
      params.CreamSwayC = -18 * (1 - p);
      params.CreamSwayR = -20 * (1 - p);
      pawWeight = lerp(1, 0.3, p);
      pawTargetWorld = { x: bx + 128, y: lerp(274, 288, p) };
    } else if (t < T.settleEnd) {
      const p = smooth(norm(t, T.popEnd, T.settleEnd));
      bx = lerp(204, 230, p);
      by = 335 - Math.sin(Math.PI * p) * 14;
      scaleX = lerp(0.98, 1, p);
      scaleY = lerp(0.98, 1, p);
      const wavePulse = Math.sin(Math.PI * p);
      params.BodyAngle = lerp(6, 0, p);
      params.BodySquash = -0.18 * Math.sin(Math.PI * norm(p, 0.45, 1));
      params.EyeLookX = lerp(0.45, 0, p);
      params.MouthOpen = lerp(0.55, 0.16, p);
      params.MouthSmile = lerp(0.9, 0.4, p);
      params.CheekBlush = lerp(1.2, 0.9, p);
      params.ArmAngleL = 12 * wavePulse;
      params.ArmAngleR = 46 * wavePulse;
      pawWeight = lerp(0.3, 0, smooth(norm(p, 0, 0.45)));
      if (pawWeight > 0.01) {
        pawTargetWorld = { x: lerp(bx + 120, 294, p), y: lerp(288, 305, p) };
      }
      if (p > 0.68) passMode = "split";
    } else {
      const p = smooth(norm(t, T.settleEnd, T.end));
      bx = 230;
      by = 335;
      scaleX = 1;
      scaleY = 1;
      passMode = "split";
      working = p;
      params.MouthSmile = 0.4;
      params.MouthOpen = 0.16;
    }

    const bingoAlpha = fadeByEdges(bx, -75, 15, 560, 660);
    const bingo: PushBingoState = {
      x: bx,
      y: by,
      scaleX,
      scaleY,
      tilt,
      alpha: bingoAlpha,
      params,
      ...(pawTargetWorld ? { pawTargetWorld } : {}),
      pawWeight,
      passMode,
      working,
    };

    return { from, to, elapsed: t, bingo, cat };
  }

  // 方向 B: Bingo → 猫（猫拱挤、Bingo 越挤越扁并电阻抗 → 噗！软陶 Bingo 弹飞）
  const catBreed: "black" | "siamese" = to === "siamese" ? "siamese" : "black";

  // ---------- Bingo（原住者）----------
  let bingo: PushBingoState | null = null;
  if (t < T.popEnd) {
    const bp = createDefaultParameters();
    let bx = 230;
    let by = 335;
    let bScaleX = 1;
    let bScaleY = 1;
    let bTilt = 0;
    let passMode: "all" | "split" = "split";
    let bWorking = 0;

    if (t < T.approachEnd) {
      const p = smooth(norm(t, 100, T.approachEnd));
      bWorking = 1 - p;
      bp.BodyAngle = 4 * p;
      bp.BodySquash = 0.05 * p;
      bp.EyeLookX = -0.9 * p;
      bp.EyeOpenL = lerp(1, 1.18, p);
      bp.EyeOpenR = lerp(1, 1.18, p);
      bp.MouthOpen = lerp(0.12, 0.42, p);
      bp.MouthSmile = lerp(0.35, -0.1, p);
      bp.ArmAngleL = 22 * p;
      bp.CreamSwayL = 6 * p;
      bp.CreamSwayC = 7 * p;
      bp.CreamSwayR = 8 * p;
    } else if (t < T.shoveEnd) {
      // 被猫反复拱挤，越挤越扁拉高，死扛不让位
      const u = norm(t, T.approachEnd, T.shoveEnd);
      const su = smooth(u);
      const shoveCycle = Math.sin(u * Math.PI * 5);
      const squeeze = su * 0.82 + Math.max(0, shoveCycle) * 0.12;
      passMode = "all";
      bx = lerp(230, 266, su) + shoveCycle * 6 + Math.sin(u * 38) * 1.8 * su;
      bScaleX = 1 - 0.3 * squeeze;
      bScaleY = 1 + 0.22 * squeeze;
      bp.BodyAngle = -8 + shoveCycle * 6;
      bp.EyeLookX = -0.95;
      bp.EyeOpenL = lerp(1.05, 0.58, su);
      bp.EyeOpenR = lerp(1.05, 0.58, su);
      bp.MouthOpen = 0.14;
      bp.MouthSmile = lerp(-0.2, -0.75, su);
      bp.CheekBlush = 1.45;
      bp.ArmAngleL = 42;
      bp.ArmAngleR = -16;
      bp.CreamSwayL = 8 - shoveCycle * 6;
      bp.CreamSwayC = 9 - shoveCycle * 7;
      bp.CreamSwayR = 11 - shoveCycle * 8;
    } else if (t < T.burstEnd) {
      // 猫蓄力狠狠一顶，Bingo 被挤压到极限形变！
      const b = norm(t, T.shoveEnd, T.burstEnd);
      passMode = "all";
      bp.EyeLookX = -0.95;
      bp.CheekBlush = 1.5;
      bp.ArmAngleL = 48;
      bp.ArmAngleR = -18;
      if (b < 0.45) {
        const w = smooth(norm(b, 0, 0.45));
        bx = lerp(266, 258, w);
        bScaleX = lerp(0.754, 0.81, w);
        bScaleY = lerp(1.18, 1.12, w);
        bp.BodyAngle = lerp(-8, -12, w);
        bp.EyeOpenL = 0.7;
        bp.EyeOpenR = 0.7;
        bp.MouthOpen = 0.2;
        bp.MouthSmile = -0.65;
      } else {
        const c = smooth(norm(b, 0.45, 1));
        bx = lerp(258, 282, c) + Math.sin(b * 46) * 3 * c;
        bScaleX = lerp(0.81, 0.56, c);
        bScaleY = lerp(1.12, 1.38, c);
        bp.BodyAngle = lerp(-12, 6, c);
        bp.EyeOpenL = 0.42;
        bp.EyeOpenR = 0.42;
        bp.MouthOpen = 0.35;
        bp.MouthSmile = -0.85;
        bp.CreamSwayL = -10 * c;
        bp.CreamSwayC = -12 * c;
        bp.CreamSwayR = -14 * c;
      }
    } else {
      // 噗！像被挤扁后脱手的软糖一般抛物线弹飞出去
      const p = norm(t, T.burstEnd, T.popEnd);
      const popEase = 1 - Math.pow(1 - p, 2.3);
      const damped = Math.exp(-p * 3.8) * Math.sin(p * Math.PI * 3.5);
      const springP = smooth(Math.min(1, p * 3.2));
      passMode = "all";
      bx = lerp(282, 650, popEase);
      by = 335 - Math.sin(Math.PI * Math.min(1, p * 1.15)) * 78;
      bTilt = lerp(0, 0.34, smooth(norm(p, 0, 0.5)));
      bScaleX = lerp(0.56, 1.15, springP) + 0.14 * damped;
      bScaleY = lerp(1.38, 0.84, springP) - 0.14 * damped;
      bp.BodyAngle = 14;
      bp.EyeLookX = -0.95;
      bp.EyeOpenL = 1.24;
      bp.EyeOpenR = 1.24;
      bp.MouthOpen = 0.92;
      bp.MouthSmile = -0.2;
      bp.CheekBlush = 1.3;
      bp.ArmAngleL = 56;
      bp.ArmAngleR = 46;
      bp.CreamSwayL = -18;
      bp.CreamSwayC = -20;
      bp.CreamSwayR = -22;
    }

    const bingoAlpha = fadeByEdges(bx, -140, -50, 485, 630);
    if (bingoAlpha > 0.01) {
      bingo = {
        x: bx,
        y: by,
        scaleX: bScaleX,
        scaleY: bScaleY,
        tilt: bTilt,
        alpha: bingoAlpha,
        params: bp,
        pawWeight: 0,
        passMode,
        working: bWorking,
      };
    }
  }

  // ---------- 猫（来访推挤者）----------
  let catX = 231;
  let catY = 324;
  let stand = 1;
  let stride = 0;
  let tension = 0.8;
  let lean = 0.6;
  let crouch = 0;
  let look = 0.68;
  let working = 0;
  let mode: "sitting" | "walking" = "walking";

  if (t < T.approachEnd) {
    const p = smooth(norm(t, 0, T.approachEnd));
    catX = lerp(-110, 96, p);
    stride = Math.sin(Math.PI * p) * 0.95;
    tension = 0.72 * p;
    lean = 0.45 * p;
  } else if (t < T.shoveEnd) {
    const u = norm(t, T.approachEnd, T.shoveEnd);
    const shoveCycle = Math.sin(u * Math.PI * 5);
    catX = lerp(96, 158, smooth(u)) + shoveCycle * 10;
    stride = Math.abs(Math.cos(u * Math.PI * 5)) * 0.65;
    tension = 0.9;
    lean = 1.1 + 0.5 * Math.max(0, shoveCycle);
  } else if (t < T.burstEnd) {
    const b = norm(t, T.shoveEnd, T.burstEnd);
    tension = 1;
    if (b < 0.45) {
      const w = smooth(norm(b, 0, 0.45));
      catX = lerp(158, 140, w);
      crouch = 0.65 * w;
      lean = lerp(1.1, -0.35, w);
      stride = 0.25 * w;
    } else {
      const c = smooth(norm(b, 0.45, 1));
      catX = lerp(140, 196, c);
      crouch = 0.65 * (1 - c);
      lean = lerp(-0.35, 1.85, c);
      stride = 0.95 * Math.sin(Math.PI * c);
    }
  } else if (t < T.popEnd) {
    const p = smooth(norm(t, T.burstEnd, T.popEnd));
    catX = lerp(196, 212, p);
    lean = lerp(1.85, 0.2, p);
    tension = lerp(1, 0.35, p);
    stride = 0.35 * Math.sin(Math.PI * p);
  } else if (t < T.settleEnd) {
    const p = smooth(norm(t, T.popEnd, T.settleEnd));
    catX = lerp(212, 231, p);
    catY = lerp(324, 330, p);
    stand = 1 - smooth(norm(p, 0.2, 0.95));
    crouch = Math.sin(Math.PI * norm(p, 0.25, 0.85)) * 0.55;
    stride = Math.sin(Math.PI * norm(p, 0, 0.45)) * 0.38;
    tension = lerp(0.35, 0, p);
    lean = 0;
    look = lerp(0.45, 0, p);
    if (stand <= 0.001) {
      mode = "sitting";
      stand = 0;
    }
  } else {
    catX = 231;
    catY = 330;
    stand = 0;
    tension = 0;
    lean = 0;
    look = 0;
    mode = "sitting";
    working = smooth(norm(t, T.settleEnd, T.end));
  }

  const catAlpha = fadeByEdges(catX, -105, -20, 560, 660);
  const walkCat: WalkCat | undefined =
    mode === "walking"
      ? {
          breed: catBreed,
          x: catX,
          y: catY,
          settlingAtKeys: t >= T.popEnd,
          stand,
          heading: t < T.popEnd + 160 ? 1 : lerp(1, 0, norm(t, T.popEnd, T.settleEnd)),
          look,
          pitch: 0,
          tension,
          lean,
          stride,
          step: ((catX + 110) / 86) * 2 * Math.PI,
          crouch,
          working,
        }
      : undefined;

  const cat: PushCatState = {
    breed: catBreed,
    x: catX,
    y: catY,
    tilt: 0,
    scaleX: 1,
    scaleY: 1,
    alpha: catAlpha,
    mode,
    ...(walkCat ? { walkCat } : {}),
    look,
    tension,
    pushBack: 0,
    working,
  };

  return { from, to, elapsed: t, bingo, cat };
}

export class BingoPushHandover {
  private active: { from: Breed; to: Breed; start: number } | undefined;

  get playing(): boolean {
    return this.active !== undefined;
  }

  start(from: Breed, to: Breed, now: number): void {
    if (from === to) {
      this.active = undefined;
      return;
    }
    this.active = { from, to, start: now };
  }

  stop(): void {
    this.active = undefined;
  }

  debugFrame(from: Breed, to: Breed, elapsedMs: number): PushHandoverFrame {
    return computePushHandoverFrame(from, to, elapsedMs);
  }

  frame(now: number): PushHandoverFrame | null {
    if (!this.active) return null;
    const elapsed = now - this.active.start;
    if (elapsed >= PUSH_HANDOVER_TIMELINE.end) {
      this.active = undefined;
      return null;
    }
    return computePushHandoverFrame(this.active.from, this.active.to, elapsed);
  }
}

function pushedSittingPose(cat: PushCatState, pose: Pose): Pose {
  const base = defaultPose();
  const w = cat.working;
  const brace = cat.pushBack;
  const pawLift = cat.y < 328 ? 16 : 0; // 被弹起腾空时前爪惊慌抬起
  return {
    ...base,
    headYaw: lerp(cat.look, pose.headYaw, w),
    headPitch: lerp(0, pose.headPitch, w),
    gaze: {
      x: lerp(cat.look * 10, pose.gaze.x, w),
      y: lerp(0, pose.gaze.y, w),
    },
    earLeft: lerp(-0.22 * cat.tension, pose.earLeft, w),
    earRight: lerp(-0.22 * cat.tension, pose.earRight, w),
    left: {
      x: lerp(209 - 10 * cat.tension - 26 * brace, pose.left.x, w),
      y: lerp(322 - 22 * cat.tension - 34 * brace - pawLift, pose.left.y, w),
      vx: 0,
      vy: 0,
    },
    right: {
      x: lerp(250 + 8 * cat.tension, pose.right.x, w),
      y: lerp(323 - 14 * cat.tension - pawLift, pose.right.y, w),
      vx: 0,
      vy: 0,
    },
    keyboardReady: pose.keyboardReady * w,
    mouseReach: pose.mouseReach * w,
    closed: pose.closed * w,
  };
}

function drawPushCatFull(ctx: CanvasRenderingContext2D, cat: PushCatState, pose: Pose): void {
  if (cat.alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha *= cat.alpha;
  if (cat.mode === "walking" && cat.walkCat) {
    drawWalkingCat(ctx, cat.walkCat);
  } else {
    const pal = paletteOf(cat.breed);
    const p = pushedSittingPose(cat, pose);
    ctx.translate(cat.x, cat.y);
    if (cat.tilt !== 0) ctx.rotate(cat.tilt);
    if (cat.scaleX !== 1 || cat.scaleY !== 1) ctx.scale(cat.scaleX, cat.scaleY);
    ctx.translate(-231, -330);
    drawSittingCatBack(ctx, p, pal);
    drawCatArm(ctx, p, "left", pal);
    drawCatArm(ctx, p, "right", pal);
    drawCatHead(ctx, p, pal, cat.tension * 0.55);
  }
  ctx.restore();
}

/** 背层绘制:推走交接过程中的全体或键盘下背层 */
export function drawPushHandoverBack(
  ctx: CanvasRenderingContext2D,
  frame: PushHandoverFrame,
  pose: Pose,
  drawBingo: PushBingoDrawer,
): void {
  const { bingo, cat, to } = frame;

  // Cat → Bingo: 先画被推的猫，再画伸爪推猫的 Bingo，确保白色大爪压在猫咪左侧推动
  if (to === "bingo") {
    if (cat) drawPushCatFull(ctx, cat, pose);
    if (bingo && bingo.alpha > 0.01) {
      drawBingo(ctx, bingo, bingo.passMode === "split" ? "back" : "all", pose);
    }
    return;
  }

  // Bingo → Cat: 先画被挤扁弹飞的 Bingo，再画从左侧拱推的猫
  if (bingo && bingo.alpha > 0.01) {
    drawBingo(ctx, bingo, bingo.passMode === "split" ? "back" : "all", pose);
  }
  if (cat) {
    if (cat.mode === "sitting" && cat.tilt === 0 && cat.scaleX === 1 && cat.scaleY === 1) {
      ctx.save();
      ctx.globalAlpha *= cat.alpha;
      const p = pushedSittingPose(cat, pose);
      drawSittingCatBack(ctx, p, paletteOf(cat.breed));
      ctx.restore();
    } else {
      drawPushCatFull(ctx, cat, pose);
    }
  }
}

/** 前层绘制:仅在落座过渡期绘制键盘上方前爪/头部 */
export function drawPushHandoverFront(
  ctx: CanvasRenderingContext2D,
  frame: PushHandoverFrame,
  pose: Pose,
  drawBingo: PushBingoDrawer,
): void {
  const { bingo, cat } = frame;
  if (cat && cat.mode === "sitting" && cat.tilt === 0 && cat.scaleX === 1 && cat.scaleY === 1 && cat.alpha > 0.01) {
    ctx.save();
    ctx.globalAlpha *= cat.alpha;
    const p = pushedSittingPose(cat, pose);
    drawSittingCatFront(ctx, p, paletteOf(cat.breed));
    ctx.restore();
  }
  if (bingo && bingo.passMode === "split" && bingo.alpha > 0.01) {
    drawBingo(ctx, bingo, "front", pose);
  }
}

/** 推走交接期间动态命中区域 */
export function pushHandoverHitRegions(frame: PushHandoverFrame, pose: Pose): EllipseRegion[] {
  const out: EllipseRegion[] = [];
  if (frame.cat && frame.cat.alpha > 0.1) {
    const cx = frame.cat.x;
    const cy = frame.cat.y;
    if (frame.cat.mode === "sitting" && Math.abs(cx - 231) < 2 && frame.cat.tilt === 0) {
      out.push(...sittingHitRegions(pushedSittingPose(frame.cat, pose)));
    } else {
      const sx = frame.cat.scaleX;
      const sy = frame.cat.scaleY;
      out.push({ kind: "ellipse", x: cx - 72 * sx, y: cy - 175 * sy, width: 144 * sx, height: 170 * sy });
    }
  }
  if (frame.bingo && frame.bingo.alpha > 0.1) {
    const sx = frame.bingo.scaleX;
    const sy = frame.bingo.scaleY;
    const bx = frame.bingo.x;
    const by = frame.bingo.y;
    out.push({ kind: "ellipse", x: bx - 118 * sx, y: by - 148 * sy, width: 236 * sx, height: 152 * sy });
    out.push({ kind: "ellipse", x: bx - 98 * sx, y: by - 210 * sy, width: 196 * sx, height: 96 * sy });
  }
  return out;
}
