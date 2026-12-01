// 主渲染器:画布管理、世界变换、子渲染器编排、命中区域收集

import type { EllipseRegion, HitRegion } from "../../types/protocol";
import { defaultPose, type Pose } from "../pose/pose";
import {
  ANCHOR_X,
  ANCHOR_Y,
  CANVAS_HEIGHT,
  CANVAS_WIDTH,
  GLOBAL_SCALE,
  KEYBOARD_RECT,
  TRACKPAD_RECT,
  projectKeyPoint,
} from "./layout";
import { drawKeyboard } from "./keyboard";
import { drawMouse } from "./mouse";
import { drawTrackpad } from "./trackpad";
import { drawShadow } from "./shadow";
import { drawBubbles, drawSleep } from "./effects";

export interface RenderOptions {
  scale: number; // 用户缩放 0.65..1.40
  showKeyLabels: boolean;
  showKeyBubbles: boolean;
  reducedMotion: boolean;
}

/** 角色层窄契约 —— 消除 scene 对 character 的强耦合 */
export interface CharacterRenderLayer {
  setScale(scale: number): void;
  isHandoverActive(): boolean;
  providesOwnShadow?(): boolean;
  /** @deprecated 请优先使用 providesOwnShadow() */
  isUsingBingo?(): boolean;
  /** @deprecated 请优先使用 providesOwnShadow() */
  isBingoReady?(): boolean;
  drawBack(ctx: CanvasRenderingContext2D, pose: Pose): void;
  drawFront(ctx: CanvasRenderingContext2D, pose: Pose): void;
  hitRegions(pose: Pose): EllipseRegion[];
}

export class Renderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private options: RenderOptions;
  private character: CharacterRenderLayer;
  private recoveryRect: { x: number; y: number; width: number; height: number } | null = null;
  private lastPose: Pose | null = null; // 最近一帧渲染姿态(命中区域同源用)

  constructor(canvas: HTMLCanvasElement, options: RenderOptions, character: CharacterRenderLayer) {
    this.canvas = canvas;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("无法创建 Canvas 2D 上下文");
    this.ctx = ctx;
    this.options = options;
    this.character = character;
    this.resize();
  }

  setOptions(o: Partial<RenderOptions>): void {
    this.options = { ...this.options, ...o };
  }

  /** 恢复交互按钮的画布内矩形(穿透模式下上报给 Rust) */
  setRecoveryRect(r: { x: number; y: number; width: number; height: number } | null): void {
    this.recoveryRect = r;
  }

  resize(): void {
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.canvas.width = Math.round(CANVAS_WIDTH * dpr);
    this.canvas.height = Math.round(CANVAS_HEIGHT * dpr);
    this.canvas.style.width = `${CANVAS_WIDTH}px`;
    this.canvas.style.height = `${CANVAS_HEIGHT}px`;
  }

  /** 命中区域集合(窗口逻辑坐标)—— 由原生层换算屏幕坐标后生效。
   *  场景坐标(角色/键盘/鼠标设备)先经用户缩放换算到窗口逻辑;
   *  恢复按钮本就是窗口逻辑坐标,不转换。 */
  hitRegions(): HitRegion[] {
    const regions: HitRegion[] = [];
    const k = this.options.scale * GLOBAL_SCALE;
    const toWindow = <T extends { x: number; y: number; width: number; height: number }>(r: T) => ({
      ...r,
      x: ANCHOR_X + (r.x - ANCHOR_X) * k,
      y: ANCHOR_Y + (r.y - ANCHOR_Y) * k,
      width: r.width * k,
      height: r.height * k,
    });
    const MARGIN = 30;
    regions.push(
      ...this.character
        .hitRegions(this.lastPose ?? defaultPose())
        .map(toWindow)
        .map((r) => ({
          ...r,
          x: r.x - MARGIN,
          y: r.y - MARGIN,
          width: r.width + 2 * MARGIN,
          height: r.height + 2 * MARGIN,
        })),
    );
    const tl = projectKeyPoint(KEYBOARD_RECT.x, KEYBOARD_RECT.y, 0);
    const br = projectKeyPoint(KEYBOARD_RECT.x + KEYBOARD_RECT.width, KEYBOARD_RECT.y + KEYBOARD_RECT.height, 0);
    regions.push(
      toWindow({ x: tl.x, y: tl.y, width: br.x - tl.x, height: br.y - tl.y, kind: "rect" }),
    );
    if (this.lastPose?.pointingDevice === "trackpad") {
      regions.push(toWindow({ ...TRACKPAD_RECT, kind: "rect" }));
    } else {
      const mouse = this.lastPose?.mouse ?? defaultPose().mouse;
      regions.push(toWindow({ x: mouse.x - 20, y: mouse.y - 16, width: 40, height: 41, kind: "ellipse" }));
    }
    if (this.recoveryRect) {
      regions.push({ ...this.recoveryRect, kind: "rect", recovery: true });
    }
    return regions;
  }

  draw(pose: Pose, now: number): void {
    this.lastPose = pose;
    const ctx = this.ctx;
    const dpr = this.canvas.width / CANVAS_WIDTH;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT);

    ctx.save();
    ctx.translate(ANCHOR_X, ANCHOR_Y);
    const k = this.options.scale * GLOBAL_SCALE;
    ctx.scale(k, k);
    ctx.translate(-230, -405);
    ctx.lineJoin = "round";
    ctx.lineCap = "round";

    // 1. 阴影层(自带 Shadow 网格的模型就绪后由自身动态渲染;其余角色使用固定地面投影)
    this.character.setScale(this.options.scale);
    drawShadow(ctx, { x: 230, y: 382, rx: 140, ry: 7, alpha: 0.1 });
    const ownShadow = this.character.providesOwnShadow
      ? this.character.providesOwnShadow()
      : Boolean(this.character.isUsingBingo?.() && this.character.isBingoReady?.());
    if (!this.character.isHandoverActive() && !ownShadow) {
      drawShadow(ctx, { x: 230, y: 330, rx: 75, ry: 6, alpha: 0.23 });
    }
    if (pose.pointingDevice === "trackpad") {
      drawShadow(ctx, { x: TRACKPAD_RECT.x + TRACKPAD_RECT.width / 2, y: TRACKPAD_RECT.y + TRACKPAD_RECT.height, rx: 27, ry: 4, alpha: 0.2 });
    } else {
      drawShadow(ctx, { x: pose.mouse.x - 4, y: pose.mouse.y + 20, rx: 19, ry: 4.3, alpha: 0.2 });
    }

    // 2. 角色背层(尾+身,键盘/鼠标之下)
    this.character.drawBack(ctx, pose);

    // 3. 虚拟键盘
    drawKeyboard(ctx, pose, now, {
      showLabels: this.options.showKeyLabels,
      reducedMotion: this.options.reducedMotion,
    });

    // 4. 指针设备
    if (pose.pointingDevice === "trackpad") drawTrackpad(ctx, pose, now);
    else drawMouse(ctx, pose, now);

    // 5. 角色前层(双臂+头,键盘/鼠标之上)
    this.character.drawFront(ctx, pose);

    // 6. 特效层
    if (this.options.showKeyBubbles && !pose.privacy && !pose.paused) {
      drawBubbles(ctx, pose, now);
    }
    if (pose.sleeping) drawSleep(ctx, pose, this.options.reducedMotion);

    ctx.restore();
  }
}
