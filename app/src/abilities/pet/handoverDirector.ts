import type { Breed, EllipseRegion } from "../../types/protocol";
import {
  PUSH_HANDOVER_TIMELINE,
  computePushHandoverFrame,
  drawPushHandoverBack,
  drawPushHandoverFront,
  pushHandoverHitRegions,
  type PushBingoDrawer,
  type PushHandoverFrame,
} from "../character/bingoPushHandover";
import { DuelVoice } from "../character/cat/duelVoice";
import {
  CatHandover,
  drawHandoverBack,
  drawHandoverFront,
  handoverHitRegions,
  type HandoverFrame,
} from "../character/cat/handover";
import { paletteOf, type CatPalette } from "../character/cat/palette";
import { lerp, norm, smooth } from "../character/cat/shared";
import type { Pose } from "../pose/pose";
import type { PetActor, PetTransform } from "./petActor";
import type { PetRegistry } from "./petRegistry";
import { ProceduralCatActor } from "./proceduralCatActor";

export interface GenericHandoverActorSlot {
  actor: PetActor;
  transform: PetTransform;
  passMode: "all" | "split";
}

export interface GenericHandoverFrame {
  from: Breed;
  to: Breed;
  elapsed: number;
  resident: GenericHandoverActorSlot | null;
  visitor: GenericHandoverActorSlot | null;
}

function fadeByEdges(x: number, enterLo: number, enterHi: number, exitLo: number, exitHi: number): number {
  const enter = norm(x, enterLo, enterHi);
  const exit = 1 - norm(x, exitLo, exitHi);
  return smooth(Math.min(enter, exit));
}

function pushBingoStateToTransform(
  state: NonNullable<PushHandoverFrame["bingo"]>,
): PetTransform {
  return {
    x: state.x,
    y: state.y,
    scaleX: state.scaleX,
    scaleY: state.scaleY,
    tilt: state.tilt,
    alpha: state.alpha,
    working: state.working,
    paramOverrides: state.params as unknown as Record<string, number>,
    ...(state.pawTargetWorld ? { pawTargetWorld: state.pawTargetWorld } : {}),
    pawWeight: state.pawWeight,
    pawSide: "right",
  };
}

function isCatDuelActor(actor: PetActor): boolean {
  return actor.manifest.handover.duelGroup === "cat";
}

function resolveActorWorldAnchor(actor: PetActor): { x: number; y: number } {
  if (actor.manifest.rendererKind === "procedural-cat") {
    return actor.manifest.stageAlignment.worldAnchor ?? { x: 230, y: 330 };
  }
  return actor.manifest.stageAlignment.worldAnchor ?? { x: 230, y: 335 };
}

/**
 * 通用交接帧计算（适用于任意两个宠物，包括 Bingo↔Pig、Pig↔Cat、Custom↔Custom 等）：
 * - 复用紧凑有力的 `approach -> shove -> burst -> pop -> settle` 时间线；
 * - 尊重双方 `stageAlignment.worldAnchor` 锚点落座；
 * - 若来访者/原住者支持 `walkingSprite`（如小猪 5 帧侧面行走图或四足猫），在走入阶段自动触发行走精灵；
 * - 推挤与落座阶段对 mesh-rig 保留 `split`（back/front 分层），保证前爪始终处于键盘/鼠标之上；
 * - 若来访者为 `hop-slide` 风格，使用轻盈跃入曲线；默认为 `push-squish` 推挤弹飞。
 */
export function computeGenericPushFrame(
  fromActor: PetActor,
  toActor: PetActor,
  elapsedMs: number,
): GenericHandoverFrame {
  const T = PUSH_HANDOVER_TIMELINE;
  const t = Math.max(0, Math.min(T.end, elapsedMs));
  const useHopSlide = toActor.manifest.handover.style === "hop-slide";
  const rAnchor = resolveActorWorldAnchor(fromActor);
  const vAnchor = resolveActorWorldAnchor(toActor);

  // 1. 原住者（被推出右侧）
  let resident: GenericHandoverActorSlot | null = null;
  if (t < T.popEnd) {
    let rx = rAnchor.x;
    let ry = rAnchor.y;
    let rScaleX = 1;
    let rScaleY = 1;
    let rTilt = 0;
    let rWorking = 0;
    let rGazeX = 0;
    let rTension = 0;
    let rPushBack = 0;

    if (t < T.approachEnd) {
      const p = smooth(norm(t, 100, T.approachEnd));
      rWorking = 1 - p;
      rGazeX = -0.85 * p;
      rTension = 0.55 * p;
    } else if (t < T.shoveEnd) {
      const u = norm(t, T.approachEnd, T.shoveEnd);
      const su = smooth(u);
      const bout = Math.sin(u * Math.PI * 5);
      const squeeze = su * 0.8 + Math.max(0, bout) * 0.12;
      rx = lerp(rAnchor.x, rAnchor.x + 38, su) + bout * 7;
      rScaleX = 1 - 0.26 * squeeze;
      rScaleY = 1 + 0.19 * squeeze;
      rTilt = -0.06 + 0.05 * bout;
      rGazeX = -0.92;
      rTension = 0.85 + 0.15 * Math.abs(bout);
      rPushBack = Math.max(0, -bout) * smooth(norm(u, 0, 0.12));
    } else if (t < T.burstEnd) {
      const b = norm(t, T.shoveEnd, T.burstEnd);
      rGazeX = -0.95;
      rTension = 1;
      if (b < 0.45) {
        const w = smooth(norm(b, 0, 0.45));
        rx = lerp(rAnchor.x + 38, rAnchor.x + 26, w);
        rScaleX = lerp(0.76, 0.84, w);
        rScaleY = lerp(1.16, 1.08, w);
        rTilt = lerp(-0.06, -0.12, w);
        rPushBack = 0.5 * w;
      } else {
        const c = smooth(norm(b, 0.45, 1));
        rx = lerp(rAnchor.x + 26, rAnchor.x + 52, c) + Math.sin(b * 46) * 2.8 * c;
        rScaleX = lerp(0.84, 0.58, c);
        rScaleY = lerp(1.08, 1.32, c);
        rTilt = lerp(-0.12, 0.04, c);
      }
    } else {
      const p = norm(t, T.burstEnd, T.popEnd);
      const popEase = 1 - Math.pow(1 - p, 2.3);
      const damped = Math.exp(-p * 3.8) * Math.sin(p * Math.PI * 3.5);
      const springP = smooth(Math.min(1, p * 3.2));
      rx = lerp(rAnchor.x + 52, 650, popEase);
      ry = rAnchor.y - Math.sin(Math.PI * Math.min(1, p * 1.15)) * 74;
      rTilt = lerp(0.04, 0.36, smooth(norm(p, 0, 0.5)));
      rScaleX = lerp(0.58, 1.15, springP) + 0.12 * damped;
      rScaleY = lerp(1.32, 0.85, springP) - 0.12 * damped;
      rGazeX = -0.95;
      rTension = 1;
    }

    const rAlpha = fadeByEdges(rx, -140, -50, 485, 630);
    if (rAlpha > 0.01) {
      resident = {
        actor: fromActor,
        passMode:
          t < T.approachEnd || (fromActor.manifest.rendererKind === "mesh-rig" && t < T.burstEnd)
            ? "split"
            : "all",
        transform: {
          x: rx,
          y: ry,
          scaleX: rScaleX,
          scaleY: rScaleY,
          tilt: rTilt,
          alpha: rAlpha,
          working: rWorking,
          paramOverrides: {
            look: rGazeX,
            tension: rTension,
            pushBack: rPushBack,
            BodyAngle: rTilt * 28,
            BodySquash: rScaleY - 1,
            EyeLookX: rGazeX,
            ParamAngleX: rGazeX * 24,
            ParamEyeBallX: rGazeX,
            ParamBodyAngle: rTilt * 16,
          },
          signalOverrides: {
            gazeX: rGazeX,
          },
        },
      };
    }
  }

  // 2. 来访者（从左侧入场并夺位）
  let vx = vAnchor.x;
  let vy = vAnchor.y;
  let vScaleX = 1;
  let vScaleY = 1;
  let vTilt = 0;
  let vWorking = 0;
  let vGazeX = 0.85;
  let vUseWalk = false;
  let vWalkPhase = 0;
  let vPawWeight = 0;
  let vPawTarget: { x: number; y: number } | undefined;
  let vPassMode: "all" | "split" =
    toActor.manifest.rendererKind === "mesh-rig" ? "split" : "all";

  const rxForPaw = resident?.transform.x ?? rAnchor.x + 30;
  const pawTargetY = rAnchor.y - 57;

  if (t < T.approachEnd) {
    const p = smooth(norm(t, 0, T.approachEnd));
    vx = lerp(-85, vAnchor.x - 144, p);
    vy = vAnchor.y - Math.abs(Math.sin(Math.PI * p * (useHopSlide ? 2 : 1))) * (useHopSlide ? 26 : 14);
    vUseWalk = Boolean(toActor.capabilities.walkingSprite || toActor.manifest.handover.duelGroup === "cat");
    vWalkPhase = t / 1000;
    if (vUseWalk) vPassMode = "all";
    // 在 650ms 落地切换前先抑制伸爪，切换后从 0 平滑拉起避免瞬间突变
    vPawWeight = !vUseWalk && toActor.capabilities.pawIK ? lerp(0, 0.85, smooth(norm(t, 220, T.approachEnd))) : 0;
    if (vPawWeight > 0) vPawTarget = { x: lerp(vx + 65, 178, p), y: pawTargetY };
  } else if (t < T.shoveEnd) {
    const u = norm(t, T.approachEnd, T.shoveEnd);
    const su = smooth(u);
    const bout = Math.sin(u * Math.PI * 5);
    const ikBlend = smooth(norm(t, T.approachEnd, T.approachEnd + 150));
    vx = lerp(vAnchor.x - 144, vAnchor.x - 98, su) + bout * 13;
    vy = vAnchor.y - Math.max(0, bout) * 6;
    vTilt = lerp(0, 0.08 + bout * 0.06, ikBlend);
    vGazeX = lerp(0.85, 0.92, ikBlend);
    vPawWeight = toActor.capabilities.pawIK ? ikBlend : 0;
    if (vPawWeight > 0) vPawTarget = { x: lerp(vx + 60, rxForPaw - 54, ikBlend), y: pawTargetY };
  } else if (t < T.burstEnd) {
    const b = norm(t, T.shoveEnd, T.burstEnd);
    vGazeX = 0.95;
    vPawWeight = toActor.capabilities.pawIK ? 1 : 0;
    if (b < 0.55) {
      const w = smooth(norm(b, 0, 0.55));
      vx = lerp(vAnchor.x - 98, vAnchor.x - 138, w) + Math.sin(b * 44) * 1.5 * w;
      vScaleX = lerp(1, 1.12, w);
      vScaleY = lerp(1, 0.8, w);
      vTilt = lerp(0.08, -0.14, w);
      if (vPawWeight > 0) vPawTarget = { x: lerp(214, rxForPaw - 56, w), y: pawTargetY + 4 };
    } else {
      const c = smooth(norm(b, 0.55, 1));
      vx = lerp(vAnchor.x - 138, vAnchor.x - 42, c);
      vScaleX = lerp(1.12, 0.96, c);
      vScaleY = lerp(0.8, 0.98, c);
      vTilt = lerp(-0.14, 0.16, c);
      if (vPawWeight > 0) vPawTarget = { x: Math.min(rxForPaw - 48, vx + 132), y: pawTargetY - 4 };
    }
  } else if (t < T.popEnd) {
    const p = smooth(norm(t, T.burstEnd, T.popEnd));
    vx = lerp(vAnchor.x - 42, vAnchor.x - 26, p);
    vy = vAnchor.y - Math.sin(Math.PI * p) * 10;
    vTilt = lerp(0.16, 0.05, p);
    vGazeX = lerp(0.9, 0.45, p);
    vPawWeight = toActor.capabilities.pawIK ? lerp(1, 0.3, p) : 0;
    if (vPawWeight > 0) vPawTarget = { x: vx + 128, y: lerp(pawTargetY - 4, pawTargetY + 10, p) };
  } else if (t < T.settleEnd) {
    const p = smooth(norm(t, T.popEnd, T.settleEnd));
    vx = lerp(vAnchor.x - 26, vAnchor.x, p);
    vy = vAnchor.y - Math.sin(Math.PI * p) * 14;
    vTilt = lerp(0.05, 0, p);
    vScaleY = 1 - 0.12 * Math.sin(Math.PI * norm(p, 0.45, 1));
    vScaleX = 1 / Math.sqrt(Math.max(0.7, vScaleY));
    vGazeX = lerp(0.45, 0, p);
    vPawWeight = toActor.capabilities.pawIK ? lerp(0.3, 0, smooth(norm(p, 0, 0.45))) : 0;
    if (vPawWeight > 0.01) {
      vPawTarget = { x: lerp(vx + 120, vAnchor.x + 64, p), y: lerp(pawTargetY + 10, vAnchor.y - 30, p) };
    }
    if (p > 0.68) vPassMode = "split";
  } else {
    const p = smooth(norm(t, T.settleEnd, T.end));
    vx = vAnchor.x;
    vy = vAnchor.y;
    vGazeX = 0;
    vPassMode = "split";
    vWorking = p;
  }

  const vAlpha = fadeByEdges(vx, -105, -20, 560, 660);
  const visitor: GenericHandoverActorSlot | null =
    vAlpha > 0.01
      ? {
          actor: toActor,
          passMode: vPassMode,
          transform: {
            x: vx,
            y: vy,
            scaleX: vScaleX,
            scaleY: vScaleY,
            tilt: vTilt,
            alpha: vAlpha,
            working: vWorking,
            useWalkingSprite: vUseWalk,
            walkingPhase: vWalkPhase,
            facing: 1,
            ...(vPawTarget ? { pawTargetWorld: vPawTarget } : {}),
            pawWeight: vPawWeight,
            pawSide: "right",
            paramOverrides: {
              look: vGazeX,
              tension: t < T.popEnd ? 0.85 : 0,
              BodyAngle: vTilt * 24,
              EyeLookX: vGazeX,
              ParamAngleX: vGazeX * 22,
              ParamEyeBallX: vGazeX,
              ParamBodyAngle: vTilt * 14,
              ParamBodyOffsetY: (vy - vAnchor.y) * 0.8,
            },
            signalOverrides: {
              gazeX: vGazeX,
            },
          },
        }
      : null;

  return {
    from: fromActor.id,
    to: toActor.id,
    elapsed: t,
    resident,
    visitor,
  };
}

/**
 * 统一角色交接导演：
 * - 若双方 `handover.duelGroup === "cat"`，运行原版双猫对峙交接与 `DuelVoice`；
 * - 若一方为 `"bingo"` 另一方为内置猫，精确复刻原版推走抢座帧并经由 `drawWithTransform` 绘制；
 * - 其余任意两只宠物（如 Bingo↔Pig、Pig↔猫、自定义包↔任意角色），统一走数据驱动通用推走/跃入交接。
 */
export class HandoverDirector {
  private readonly catHandover = new CatHandover();
  private readonly duelVoice = new DuelVoice();

  private activePush: { from: Breed; to: Breed; start: number } | null = null;
  private debugCatFrame: HandoverFrame | null = null;
  private debugPushFrame: PushHandoverFrame | null = null;
  private debugGenericFrame: GenericHandoverFrame | null = null;

  private lastCatFrame: HandoverFrame | null = null;
  private lastPushFrame: PushHandoverFrame | null = null;
  private lastGenericFrame: GenericHandoverFrame | null = null;
  private duelVoiceEnabled = true;

  setDuelVoiceEnabled(enabled: boolean, now = performance.now()): void {
    this.duelVoiceEnabled = enabled;
    if (!enabled) this.duelVoice.sync(null, now);
  }

  isActive(): boolean {
    return (
      this.debugCatFrame !== null ||
      this.debugPushFrame !== null ||
      this.debugGenericFrame !== null ||
      this.activePush !== null ||
      this.catHandover.playing
    );
  }

  clearDebug(): void {
    this.debugCatFrame = null;
    this.debugPushFrame = null;
    this.debugGenericFrame = null;
  }

  stop(now = performance.now()): void {
    this.activePush = null;
    this.catHandover.play = undefined;
    this.clearDebug();
    this.lastCatFrame = null;
    this.lastPushFrame = null;
    this.lastGenericFrame = null;
    this.duelVoice.sync(null, now);
  }

  start(
    registry: PetRegistry,
    from: Breed,
    to: Breed,
    animate: boolean,
    now = performance.now(),
  ): void {
    this.clearDebug();
    this.lastCatFrame = null;
    this.lastPushFrame = null;
    this.lastGenericFrame = null;

    const fromActor = registry.getOrCreateActor(from);
    const toActor = registry.getOrCreateActor(to);

    if (!animate || from === to) {
      this.activePush = null;
      if (isCatDuelActor(toActor)) {
        this.catHandover.select(to, now, false);
      } else {
        this.catHandover.play = undefined;
      }
      this.duelVoice.sync(null, now);
      return;
    }

    if (isCatDuelActor(fromActor) && isCatDuelActor(toActor)) {
      this.activePush = null;
      this.catHandover.chosen = from;
      this.catHandover.select(to, now, true);
      return;
    }

    this.catHandover.play = undefined;
    if (isCatDuelActor(toActor)) this.catHandover.chosen = to;
    this.duelVoice.sync(null, now);
    this.activePush = { from, to, start: now };
  }

  debugFrame(
    registry: PetRegistry,
    from: Breed,
    to: Breed,
    t: number,
    scale: number,
  ): void {
    const fromActor = registry.getOrCreateActor(from);
    const toActor = registry.getOrCreateActor(to);
    this.clearDebug();

    if (isCatDuelActor(fromActor) && isCatDuelActor(toActor)) {
      this.debugCatFrame = this.catHandover.debugFrame(from, to, t, scale);
      return;
    }

    const isBingoCatLegacy =
      (from === "bingo" && (to === "black" || to === "siamese")) ||
      (to === "bingo" && (from === "black" || from === "siamese"));
    if (isBingoCatLegacy) {
      this.debugPushFrame = computePushHandoverFrame(from, to, t);
      return;
    }

    this.debugGenericFrame = computeGenericPushFrame(fromActor, toActor, t);
  }

  private resolveCurrentPushFrame(now: number): PushHandoverFrame | null {
    if (this.debugPushFrame) return this.debugPushFrame;
    if (!this.activePush) return null;
    const { from, to } = this.activePush;
    const isBingoCatLegacy =
      (from === "bingo" && (to === "black" || to === "siamese")) ||
      (to === "bingo" && (from === "black" || from === "siamese"));
    if (!isBingoCatLegacy) return null;
    const elapsed = now - this.activePush.start;
    if (elapsed >= PUSH_HANDOVER_TIMELINE.end) {
      this.activePush = null;
      return null;
    }
    return computePushHandoverFrame(from, to, elapsed);
  }

  private resolveCurrentGenericFrame(registry: PetRegistry, now: number): GenericHandoverFrame | null {
    if (this.debugGenericFrame) return this.debugGenericFrame;
    if (!this.activePush) return null;
    const { from, to } = this.activePush;
    const isBingoCatLegacy =
      (from === "bingo" && (to === "black" || to === "siamese")) ||
      (to === "bingo" && (from === "black" || from === "siamese"));
    if (isBingoCatLegacy) return null;
    const elapsed = now - this.activePush.start;
    if (elapsed >= PUSH_HANDOVER_TIMELINE.end) {
      this.activePush = null;
      return null;
    }
    return computeGenericPushFrame(
      registry.getOrCreateActor(from),
      registry.getOrCreateActor(to),
      elapsed,
    );
  }

  private resolveCurrentCatFrame(now: number, scale: number): HandoverFrame | null {
    if (this.debugCatFrame) return this.debugCatFrame;
    const frame = this.catHandover.frame(now, scale);
    this.duelVoice.sync(
      this.duelVoiceEnabled && this.catHandover.playing ? this.catHandover.duelStart : null,
      now,
    );
    return frame;
  }

  private paletteResolver(registry: PetRegistry): (breed: Breed) => CatPalette {
    return (breed: Breed) => {
      const actor = registry.getOrCreateActor(breed);
      if (actor instanceof ProceduralCatActor) {
        return actor.getPalette();
      }
      return paletteOf(breed);
    };
  }

  drawBack(
    ctx: CanvasRenderingContext2D,
    registry: PetRegistry,
    pose: Pose,
    scale: number,
    now = performance.now(),
  ): boolean {
    const push = this.resolveCurrentPushFrame(now);
    if (push) {
      this.lastPushFrame = push;
      this.lastGenericFrame = null;
      this.lastCatFrame = null;
      this.duelVoice.sync(null, now);
      const bingoActor = registry.getOrCreateActor("bingo");
      const drawBingo: PushBingoDrawer = (c, st, pass, p) => {
        bingoActor.drawWithTransform(c, pushBingoStateToTransform(st), pass, p);
      };
      drawPushHandoverBack(ctx, push, pose, drawBingo);
      return true;
    }
    this.lastPushFrame = null;

    const gen = this.resolveCurrentGenericFrame(registry, now);
    if (gen) {
      this.lastGenericFrame = gen;
      this.lastCatFrame = null;
      this.duelVoice.sync(null, now);
      if (gen.resident) {
        gen.resident.actor.drawWithTransform(
          ctx,
          gen.resident.transform,
          gen.resident.passMode === "split" ? "back" : "all",
          pose,
        );
      }
      if (gen.visitor) {
        gen.visitor.actor.drawWithTransform(
          ctx,
          gen.visitor.transform,
          gen.visitor.passMode === "split" ? "back" : "all",
          pose,
        );
      }
      return true;
    }
    this.lastGenericFrame = null;

    const catFrame = this.resolveCurrentCatFrame(now, scale);
    this.lastCatFrame = catFrame;
    if (catFrame) {
      drawHandoverBack(ctx, catFrame, pose, this.paletteResolver(registry));
      return true;
    }

    return false;
  }

  drawFront(
    ctx: CanvasRenderingContext2D,
    registry: PetRegistry,
    pose: Pose,
  ): boolean {
    if (this.lastPushFrame) {
      const push = this.lastPushFrame;
      this.lastPushFrame = null;
      const bingoActor = registry.getOrCreateActor("bingo");
      const drawBingo: PushBingoDrawer = (c, st, pass, p) => {
        bingoActor.drawWithTransform(c, pushBingoStateToTransform(st), pass, p);
      };
      drawPushHandoverFront(ctx, push, pose, drawBingo);
      return true;
    }

    if (this.lastGenericFrame) {
      const gen = this.lastGenericFrame;
      this.lastGenericFrame = null;
      if (gen.resident && gen.resident.passMode === "split") {
        gen.resident.actor.drawWithTransform(ctx, gen.resident.transform, "front", pose);
      }
      if (gen.visitor && gen.visitor.passMode === "split") {
        gen.visitor.actor.drawWithTransform(ctx, gen.visitor.transform, "front", pose);
      }
      return true;
    }

    if (this.lastCatFrame) {
      const catFrame = this.lastCatFrame;
      this.lastCatFrame = null;
      drawHandoverFront(ctx, catFrame, pose, this.paletteResolver(registry));
      return true;
    }

    return false;
  }

  hitRegions(registry: PetRegistry, pose: Pose, scale: number, now = performance.now()): EllipseRegion[] | null {
    const push = this.lastPushFrame ?? this.resolveCurrentPushFrame(now);
    if (push) return pushHandoverHitRegions(push, pose);

    const gen = this.lastGenericFrame ?? this.resolveCurrentGenericFrame(registry, now);
    if (gen) {
      const out: EllipseRegion[] = [];
      for (const slot of [gen.resident, gen.visitor]) {
        if (!slot || slot.transform.alpha <= 0.1) continue;
        const sx = slot.transform.scaleX;
        const sy = slot.transform.scaleY;
        const x = slot.transform.x;
        const y = slot.transform.y;
        out.push({
          kind: "ellipse",
          x: x - 110 * sx,
          y: y - 190 * sy,
          width: 220 * sx,
          height: 185 * sy,
        });
      }
      return out;
    }

    const catFrame = this.lastCatFrame ?? (this.debugCatFrame ?? this.catHandover.frame(now, scale));
    if (catFrame) return handoverHitRegions(catFrame, pose);

    return null;
  }

  dispose(): void {
    this.stop();
    this.duelVoice.dispose();
  }
}
