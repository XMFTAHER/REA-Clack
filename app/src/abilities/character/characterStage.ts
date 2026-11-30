// 角色舞台编排:拥有清晰实例作用域与 dispose() 的有状态 Ability
// 支持 Bingo（冰狗 2D 骨骼网格）与 原版双猫（黑猫 / 暹罗猫）切换:
// - Bingo ↔ 猫: 伸爪推走抢座演出（bingoPushHandover）
// - 黑猫 ↔ 暹罗猫: 保留原版双猫对峙交接演出（handover + DuelVoice）

import type { Breed, EllipseRegion } from "../../types/protocol";
import type { Pose } from "../pose/pose";
import { BingoController } from "../bingo/controller";
import type { CharacterRenderLayer } from "../scene/renderer";
import {
  BingoPushHandover,
  drawPushHandoverBack,
  drawPushHandoverFront,
  pushHandoverHitRegions,
  type PushBingoDrawer,
  type PushHandoverFrame,
} from "./bingoPushHandover";
import { DuelVoice } from "./cat/duelVoice";
import {
  CatHandover,
  drawHandoverBack,
  drawHandoverFront,
  handoverHitRegions,
  type HandoverFrame,
} from "./cat/handover";
import { paletteOf } from "./cat/palette";
import { sittingHitRegions } from "./cat/shared";
import { drawSittingCatBack, drawSittingCatFront } from "./cat/sitting";

export interface CharacterConfigureOptions {
  duelVoice?: boolean;
  reducedMotion?: boolean;
  animationEnabled?: boolean;
}

/**
 * 角色舞台实例:
 * 所有者为 PetSessionActivity（或独立测试），生命周期随会话创建与 dispose() 释放，
 * 避免模块级可变全局状态在多会话或测试间互相污染。
 */
export class CharacterStage implements CharacterRenderLayer {
  private readonly bingo: BingoController;
  private readonly handover = new CatHandover();
  private readonly pushHandover = new BingoPushHandover();
  private readonly duelVoice = new DuelVoice();

  private activeBreed: Breed = "bingo";
  private scale = 1;
  private duelVoiceEnabled = true;
  private debugFrame: HandoverFrame | null = null;
  private debugPushFrame: PushHandoverFrame | null = null;
  private lastCatFrame: HandoverFrame | null = null;
  private lastPushFrame: PushHandoverFrame | null = null;
  private disposed = false;

  private readonly drawPushBingo: PushBingoDrawer = (ctx, state, pass, pose) => {
    this.bingo.drawPushHandover(ctx, state, pass, pose);
  };

  constructor(bingo?: BingoController) {
    this.bingo = bingo ?? new BingoController();
  }

  getBingoController(): BingoController {
    return this.bingo;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  init(basePath?: string): Promise<void> {
    if (this.disposed) return Promise.resolve();
    return this.bingo.init(basePath);
  }

  update(dt: number, pose?: Pose): void {
    if (this.disposed) return;
    if (this.activeBreed !== "bingo" && !this.isHandoverActive()) return;
    this.bingo.update(dt, pose);
  }

  setDebugWireframe(enabled: boolean): void {
    this.bingo.setDebugWireframe(enabled);
  }

  isUsingBingo(): boolean {
    return this.activeBreed === "bingo";
  }

  isBingoReady(): boolean {
    return this.bingo.isReady();
  }

  setScale(scale: number): void {
    this.scale = scale;
  }

  /** 角色切换(Bingo ↔ 猫播放伸爪推走动画，黑猫 ↔ 暹罗猫保留原版对峙交接) */
  selectBreed(breed: Breed, animate: boolean, now = performance.now()): void {
    const prev = this.activeBreed;
    this.activeBreed = breed;
    this.debugFrame = null;
    this.debugPushFrame = null;
    this.lastCatFrame = null;
    this.lastPushFrame = null;

    if (!animate || prev === breed) {
      this.pushHandover.stop();
      if (breed === "bingo") this.handover.play = undefined;
      else this.handover.select(breed, now, false);
      this.duelVoice.sync(null, now);
      return;
    }

    if (prev === "bingo" || breed === "bingo") {
      this.handover.play = undefined;
      if (breed !== "bingo") this.handover.chosen = breed;
      this.duelVoice.sync(null, now);
      this.pushHandover.start(prev, breed, now);
      return;
    }

    this.pushHandover.stop();
    this.handover.chosen = prev;
    this.handover.select(breed, now, true);
  }

  getBreed(): Breed {
    return this.activeBreed;
  }

  configure(opts: CharacterConfigureOptions): void {
    if (typeof opts.duelVoice === "boolean") {
      this.duelVoiceEnabled = opts.duelVoice;
      if (!opts.duelVoice) this.duelVoice.sync(null, performance.now());
    }
    if (typeof opts.reducedMotion === "boolean") this.bingo.setReducedMotion(opts.reducedMotion);
    if (typeof opts.animationEnabled === "boolean") this.bingo.setAnimationEnabled(opts.animationEnabled);
  }

  isHandoverActive(): boolean {
    return (
      this.debugPushFrame !== null ||
      this.debugFrame !== null ||
      this.pushHandover.playing ||
      this.handover.playing
    );
  }

  debugHandoverFrame(from: Breed, to: Breed, t: number): void {
    if (from === "bingo" || to === "bingo") {
      this.debugFrame = null;
      this.debugPushFrame = this.pushHandover.debugFrame(from, to, t);
    } else {
      this.debugPushFrame = null;
      this.debugFrame = this.handover.debugFrame(from, to, t, this.scale);
    }
  }

  clearDebugHandover(): void {
    this.debugFrame = null;
    this.debugPushFrame = null;
  }

  private currentPushFrame(): PushHandoverFrame | null {
    if (this.debugPushFrame) return this.debugPushFrame;
    return this.pushHandover.frame(performance.now());
  }

  private currentCatFrame(): HandoverFrame | null {
    if (this.debugFrame) return this.debugFrame;
    const now = performance.now();
    const frame = this.handover.frame(now, this.scale);
    this.duelVoice.sync(this.duelVoiceEnabled && this.handover.playing ? this.handover.duelStart : null, now);
    return frame;
  }

  /** 背层:推走交接 / 双猫交接 或常驻角色背层(键盘/鼠标之下) */
  drawBack(ctx: CanvasRenderingContext2D, pose: Pose): void {
    if (this.disposed) return;
    const push = this.currentPushFrame();
    if (push) {
      this.lastPushFrame = push;
      this.lastCatFrame = null;
      this.duelVoice.sync(null, performance.now());
      drawPushHandoverBack(ctx, push, pose, this.drawPushBingo);
      return;
    }

    this.lastPushFrame = null;
    const catFrame = this.currentCatFrame();
    this.lastCatFrame = catFrame;
    if (catFrame) {
      drawHandoverBack(ctx, catFrame, pose);
      return;
    }
    if (this.activeBreed === "bingo") this.bingo.drawBack(ctx);
    else drawSittingCatBack(ctx, pose, paletteOf(this.activeBreed));
  }

  /** 前层:落座过渡前掌 / 双猫前层 或常驻角色前层(键盘/鼠标之上) */
  drawFront(ctx: CanvasRenderingContext2D, pose: Pose): void {
    if (this.disposed) return;
    if (this.lastPushFrame) {
      const push = this.lastPushFrame;
      this.lastPushFrame = null;
      drawPushHandoverFront(ctx, push, pose, this.drawPushBingo);
      return;
    }

    const catFrame = this.lastCatFrame;
    this.lastCatFrame = null;
    if (catFrame) {
      drawHandoverFront(ctx, catFrame, pose);
      return;
    }
    if (this.activeBreed === "bingo") this.bingo.drawFront(ctx);
    else drawSittingCatFront(ctx, pose, paletteOf(this.activeBreed));
  }

  /** 命中区域:与当前角色/交接帧同源 */
  hitRegions(pose: Pose): EllipseRegion[] {
    const push = this.lastPushFrame ?? (this.debugPushFrame ?? this.pushHandover.frame(performance.now()));
    if (push) return pushHandoverHitRegions(push, pose);
    const catFrame = this.lastCatFrame ?? (this.debugFrame ?? this.handover.frame(performance.now(), this.scale));
    if (catFrame) return handoverHitRegions(catFrame, pose);
    if (this.activeBreed === "bingo") return this.bingo.hitRegions();
    return sittingHitRegions(pose);
  }

  /** 卸载释放 GPU/WebGL、音频与交接状态 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.clearDebugHandover();
    this.lastCatFrame = null;
    this.lastPushFrame = null;
    this.pushHandover.stop();
    this.handover.play = undefined;
    this.bingo.dispose();
    this.duelVoice.dispose();
  }
}
