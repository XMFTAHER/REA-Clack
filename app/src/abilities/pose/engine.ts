// PoseEngine —— 姿态求解与弹簧物理
// 参数基线来自 ANIMATION_ENGINE.md §4(逆向实测值);角色无关,仅求解 Pose。

import { defaultPose, type Pose, type Vec2 } from "./pose";
import type { PointingDevice } from "../../types/protocol";
import {
  keyCapCenterProjection,
  bubbleLifetimeMs,
  MOUSE_BOUNDS,
  PAW_REST,
  KEYBOARD_RECT,
} from "../scene/layout";

export interface EngineSettings {
  privacyMode: boolean;
  paused: boolean;
  reducedMotion: boolean;
  scale: number;
  showKeyBubbles: boolean;
  idleSleepEnabled: boolean;
}

/** 帧输入(来自 DesktopInputProvider / 浏览器输入) */
export interface FrameInput {
  seq: number;
  keys: Set<string>;
  buttons: Set<string>;
  /** 光标(世界坐标)。省略 = 不触碰光标状态(脉冲注入不擦除追踪);哨兵 {-10000,-10000} = 显式失效 */
  cursor?: { x: number; y: number };
  pointingDevice?: PointingDevice;
  pulses: { id: number; code: string; atMs: number }[];
  privacy: boolean;
  systemPrivacy: boolean;
  typingActive: boolean;
  paused: boolean;
}

/** 弹簧积分器(逆向 ke():k/c 双模式,固定 1/120s 子步) */
export function springStep(
  s: { x: number; y: number; vx: number; vy: number },
  target: Vec2,
  dt: number,
  fast: boolean,
): void {
  const stiffness = fast ? 3600 : 330;
  const damping = fast ? 112 : 29;
  const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
  const h = Math.min(dt / steps, 1 / 120);
  for (let i = 0; i < steps; i++) {
    s.vx += ((target.x - s.x) * stiffness - s.vx * damping) * h;
    s.vy += ((target.y - s.y) * stiffness - s.vy * damping) * h;
    s.x += s.vx * h;
    s.y += s.vy * h;
  }
}

const expLerp = (cur: number, target: number, lambda: number, dt: number): number =>
  cur + (target - cur) * (1 - Math.exp(-lambda * dt));

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

const GRIP_HOLD_MS = 2200;
const READY_HOLD_MS = 440;
const GRASP_MS = 0.075;
const SLEEP_AFTER_MS = 25_000;
const BLINK_SCHEDULE = [4.1, 5.7, 3.3];
const BLINK_WINDOW = 0.29;

export class PoseEngine {
  pose: Pose = defaultPose();
  private settings: EngineSettings;
  private lastSeq = 0;
  private lastPulseId = 0;
  private lastActionMs = Date.now();
  private mouseTarget: Vec2 = { x: 96, y: 344 };
  private mouseSample: Vec2 | null = null;
  private gripUntil = 0;
  private readyUntil = 0;
  private keyDirection = 0;
  private graspStart: Vec2 | null = null;
  private graspTime = 0;
  private breathPhase = 0;
  private tailPhase = 0;
  private nextBlink = 2.4;
  private blinkIndex = 0;
  private latestPress = new Map<string, number>();
  private smoothDx = 0;
  private smoothDy = 0;
  private lastWheelBubbleAt = 0;
  private lastWheelBubbleCode = "";

  constructor(settings: EngineSettings) {
    this.settings = settings;
    this.mouseTarget = { x: 96, y: 344 }; // 休息位(逆向 Qt)
  }

  configure(s: EngineSettings): void {
    const privacyTurnedOn = s.privacyMode && !this.settings.privacyMode;
    const pausedTurnedOn = s.paused && !this.settings.paused;
    this.settings = { ...s };
    if (privacyTurnedOn || pausedTurnedOn) this.resetInput(true);
  }

  /** 接收一帧输入(seq 单调检查) */
  receive(f: FrameInput, now = Date.now()): void {
    if (f.seq !== 0) {
      if (f.seq <= this.lastSeq) return;
      this.lastSeq = f.seq;
    }
    const suppressed = f.privacy || f.systemPrivacy || f.paused || this.settings.privacyMode || this.settings.paused;
    this.markFrameFlags(f);
    this.pose.privacy = this.isPrivacyActive();
    this.pose.paused = f.paused || this.settings.paused;
    if (suppressed) {
      this.resetInput(true);
      return;
    }
    this.pose.pressed = new Set(f.keys);
    this.pose.buttons = new Set(f.buttons);
    if (f.pointingDevice) this.pose.pointingDevice = f.pointingDevice;
    if (f.cursor !== undefined) this.sampleMouse(f.cursor, now);
    for (const p of f.pulses) {
      if (p.id <= this.lastPulseId) continue;
      this.lastPulseId = p.id;
      this.latestPress.set(p.code, p.atMs);
      this.pose.flashes.set(p.code, p.atMs);
      this.lastActionMs = now;
      if (this.settings.showKeyBubbles && now - p.atMs < 1000) {
        const isWheel = p.code.startsWith("Wheel");
        if (isWheel && p.code === this.lastWheelBubbleCode && now - this.lastWheelBubbleAt < 220) {
          continue;
        }
        if (isWheel) {
          this.lastWheelBubbleAt = now;
          this.lastWheelBubbleCode = p.code;
        }
        const isMouseCode = p.code.startsWith("Mouse") || isWheel;
        const anchor = isMouseCode
          ? this.pose.mouse
          : (keyCapCenterProjection(p.code) ?? { x: 248, y: KEYBOARD_RECT.y });
        const y = Math.min(anchor.y - 35, KEYBOARD_RECT.y - 26);
        this.pose.bubbles.push({ id: p.id, code: p.code, atMs: now, x: anchor.x, y });
        if (this.pose.bubbles.length > 7) this.pose.bubbles = this.pose.bubbles.slice(-7);
      }
    }
    if (f.keys.size > 0 || f.buttons.size > 0) this.lastActionMs = now;
  }

  /** 光标采样:世界坐标换算由调用方完成;哨兵值跳过 */
  private sampleMouse(cursor: { x: number; y: number }, now: number): void {
    if (
      this.settings.paused ||
      Number.isFinite(cursor.x) === false ||
      Number.isFinite(cursor.y) === false ||
      (cursor.x === -10000 && cursor.y === -10000)
    ) {
      this.mouseSample = null;
      this.gripUntil = 0;
      return;
    }
    const prev = this.mouseSample;
    if (!prev) {
      this.mouseSample = { x: cursor.x, y: cursor.y };
      return;
    }
    const dx = cursor.x - prev.x;
    const dy = cursor.y - prev.y;
    if (!dx && !dy) return;
    if (this.pose.pointingDevice === "trackpad") {
      if (Math.hypot(dx, dy) < 2.2) return;
      this.mouseSample = { x: cursor.x, y: cursor.y };
      this.smoothDx = this.smoothDx * 0.45 + dx * 0.55;
      this.smoothDy = this.smoothDy * 0.45 + dy * 0.55;
      this.lastActionMs = now;
      // 角色面向用户坐立（与 180° 旋转的虚拟键盘一致），故桌面位移取 (-dx, -dy)
      this.mouseTarget.x = clamp(this.mouseTarget.x - this.smoothDx * 0.11, MOUSE_BOUNDS.left, MOUSE_BOUNDS.right);
      this.mouseTarget.y = clamp(this.mouseTarget.y - this.smoothDy * 0.11, MOUSE_BOUNDS.top, MOUSE_BOUNDS.bottom);
    } else {
      this.mouseSample = { x: cursor.x, y: cursor.y };
      // 光标移动即唤醒(用户要求:休眠中拖动鼠标唤醒;原版仅按键/脉冲唤醒,此处为有意偏离)
      this.lastActionMs = now;
      // 16% 增量跟随并按角色面向做 180° 桌面透视反转，钳制在 K 盒
      this.mouseTarget.x = clamp(this.mouseTarget.x - dx * 0.16, MOUSE_BOUNDS.left, MOUSE_BOUNDS.right);
      this.mouseTarget.y = clamp(this.mouseTarget.y - dy * 0.16, MOUSE_BOUNDS.top, MOUSE_BOUNDS.bottom);
    }
    this.gripUntil = now + GRIP_HOLD_MS;
  }

  resetInput(keepPoseBase: boolean): void {
    this.pose.bubbles = [];
    this.pose.pressed.clear();
    this.pose.buttons.clear();
    this.pose.flashes.clear();
    this.latestPress.clear();
    if (!keepPoseBase || this.readyUntil > 0) {
      this.pose.keyboardReady = 0;
      this.pose.trunk = { x: 0, y: 0 };
      this.pose.headLean = { x: 0, y: 0 };
      this.pose.gaze = { x: 0, y: 0 };
      this.pose.turn = 0;
      this.pose.headYaw = this.pose.headPitch = 0;
      this.pose.left = { ...PAW_REST.left, vx: 0, vy: 0 };
      this.pose.right = { ...PAW_REST.right, vx: 0, vy: 0 };
      this.graspStart = null;
    }
    this.readyUntil = 0;
    this.keyDirection = 0;
    if (!keepPoseBase) {
      this.mouseSample = null;
      this.smoothDx = 0;
      this.smoothDy = 0;
      this.gripUntil = 0;
      this.mouseTarget = { x: 96, y: 344 };
    }
  }

  /** 主更新:dt 秒(0..0.06),now 毫秒。返回最新 Pose。 */
  update(dtRaw: number, now: number): Pose {
    const dt = clamp(dtRaw, 0, 0.06);
    const p = this.pose;
    p.time += dt;
    p.privacy = this.isPrivacyActive();
    p.paused = !!(this.settings.paused || this.framePaused);
    if (p.privacy || p.paused) {
      this.resetInput(true);
    }
    p.anonymousTyping = !!(this.settings.privacyMode && this.frameTypingActive && !this.frameSystemPrivacy && !p.paused);

    // 抚摸检测:光标在角色范围内缓慢移动(M 简化:以身体区域近似)
    const pettingTarget = this.mouseSample;
    if (pettingTarget) {
      const inBody = Math.abs(pettingTarget.x - 230) < 70 && pettingTarget.y > 130 && pettingTarget.y < 330;
      if (inBody) p.petting = clamp(p.petting + dt * 0.6, 0, 1);
    }
    p.petting = Math.max(0, p.petting - dt * 0.6);

    // 入睡
    p.sleeping = this.settings.idleSleepEnabled && now - this.lastActionMs > SLEEP_AFTER_MS && !p.paused;

    // 眨眼(调度 [4.1,5.7,3.3],窗口 0.29s)
    const blinkT = p.time - this.nextBlink;
    let blink = clamp(blinkT / 0.09, 0, 1) * clamp((BLINK_WINDOW - blinkT) / 0.16, 0, 1);
    if (blinkT >= BLINK_WINDOW) {
      this.nextBlink += BLINK_SCHEDULE[this.blinkIndex % 3]!;
      this.blinkIndex++;
    }
    blink = p.privacy || p.sleeping ? 1 : this.settings.reducedMotion ? 0 : blink;
    p.closed = expLerp(p.closed, p.sleeping || p.privacy ? 1 : blink, 32, dt);

    // 按键 → 爪目标(按 side 分爪,取最新)
    const targets: { left: { x: number; y: number; at: number } | null; right: { x: number; y: number; at: number } | null } = { left: null, right: null };
    for (const code of p.pressed) {
      const k = keyCapCenterProjection(code);
      if (!k) continue;
      const at = this.latestPress.get(code) ?? 0;
      const side = k.side === "left" ? "left" : "right";
      const cur = targets[side];
      if (!cur || at >= cur.at) targets[side] = { x: k.x, y: k.y - 2, at };
    }
    const nowMs = now;
    for (const [code, at] of p.flashes) {
      if (nowMs - at > 120) {
        if (nowMs - at > 500) p.flashes.delete(code);
        continue;
      }
      const k = keyCapCenterProjection(code);
      if (!k) continue;
      const cur = targets[k.side];
      if ((!cur || at >= cur.at) && !p.pressed.has(code)) targets[k.side] = { x: k.x, y: k.y - 2, at };
    }

    // 鼠标抓握判定:任意键盘敲击立即解除抓握并迅速回弹至键盘
    const anyTyping = !!(targets.left || targets.right || p.pressed.size > 0 || p.anonymousTyping);
    if (anyTyping) {
      this.gripUntil = 0;
    }
    const mouseFlashRecent = [...p.flashes].some(
      ([code, at]) => (code.startsWith("Mouse") || code.startsWith("Wheel")) && nowMs - at < 180,
    );
    const gripping = !anyTyping && (p.buttons.size > 0 || mouseFlashRecent || nowMs < this.gripUntil)
      && !p.paused && !p.privacy && !this.frameSystemPrivacy;
    p.mouseReach = expLerp(
      p.mouseReach,
      gripping ? 1 : 0,
      this.settings.reducedMotion ? 100 : (gripping ? 28 : 26),
      dt,
    );
    const mouseFollowRate = p.pointingDevice === "trackpad" ? 12 : 24;
    p.mouse.x += (this.mouseTarget.x - p.mouse.x) * (this.settings.reducedMotion ? 1 : 1 - Math.exp(-mouseFollowRate * dt));
    p.mouse.y += (this.mouseTarget.y - p.mouse.y) * (this.settings.reducedMotion ? 1 : 1 - Math.exp(-mouseFollowRate * dt));

    // 键盘就绪与键向
    if (targets.left || targets.right) {
      this.readyUntil = nowMs + READY_HOLD_MS;
      const xs = [targets.left, targets.right].filter(Boolean).map((t) => t!.x);
      const meanX = xs.reduce((a, b) => a + b, 0) / xs.length;
      this.keyDirection = clamp((meanX - 235) / 115, -1, 1);
    }
    const ready = nowMs < this.readyUntil || p.anonymousTyping;

    // 姿态求解(updatePosture 逆向)
    const sx = this.mouseSample?.x ?? 230; // 原版 updatePosture 的光标样本(null 时回 230/172)
    const sy = this.mouseSample?.y ?? 172;
    if (this.settings.reducedMotion || p.paused) {
      p.keyboardReady = 0;
      p.trunk = { x: 0, y: 0 };
      p.headLean = { x: 0, y: 0 };
      p.headYaw = 0;
      p.headPitch = 0;
    } else {
      p.keyboardReady = expLerp(p.keyboardReady, ready ? 1 : 0, ready ? 14 : 5, dt);
      const kr = p.keyboardReady;
      const mr = p.mouseReach;
      const trunkTargetX = (p.mouse.x - 230) * 0.53 * mr * (1 - 0.48 * kr) + 23 * this.keyDirection * kr * (1 - 0.65 * mr);
      const trunkTargetY = 13 * mr + 24 * kr - 10 * mr * kr;
      p.trunk.x = expLerp(p.trunk.x, trunkTargetX, 7.4, dt);
      p.trunk.y = expLerp(p.trunk.y, trunkTargetY, 7.4, dt);
      p.headLean.x = expLerp(p.headLean.x, p.trunk.x, 14, dt);
      p.headLean.y = expLerp(p.headLean.y, p.trunk.y, 14, dt);
      const lookWeight = this.mouseSample && !p.sleeping ? 1 - 0.82 * kr * (1 - mr) : 0;
      const dirX = clamp(2 * (p.mouse.x - MOUSE_BOUNDS.left) / (MOUSE_BOUNDS.right - MOUSE_BOUNDS.left) - 1, -1, 1);
      const dirY = clamp(2 * (p.mouse.y - MOUSE_BOUNDS.top) / (MOUSE_BOUNDS.bottom - MOUSE_BOUNDS.top) - 1, -1, 1);
      // 原版 index:678-682:头 yaw/pitch = 0.44/0.23 × 注视系数 × tanh(光标相对头位(231/126)/165)
      const headYawTarget = 0.44 * lookWeight * (Math.tanh((sx - 231 - p.headLean.x) / 165) * (1 - mr * 0.32) + dirX * mr * 0.32);
      const headPitchTarget = 0.23 * lookWeight * (Math.tanh((sy - 126 - p.headLean.y) / 165) * (1 - mr * 0.32) + dirY * mr * 0.32);
      p.headYaw = expLerp(p.headYaw, headYawTarget, 8, dt);
      p.headPitch = expLerp(p.headPitch, headPitchTarget, 8, dt);
    }
    // 注视(原版 index:686-690:gaze = tanh(光标相对 (230,172)/170)·幅度)
    const gazeInfluence = p.keyboardReady * (1 - p.mouseReach) * 0.85;
    const gazeX = Math.tanh((sx - 230) / 170) * 7 * (1 - gazeInfluence) + 6 * this.keyDirection * gazeInfluence;
    const gazeY = Math.tanh((sy - 172) / 170) * 5 * (1 - gazeInfluence) + 5 * gazeInfluence;
    p.gaze.x = expLerp(p.gaze.x, gazeX, 13, dt);
    p.gaze.y = expLerp(p.gaze.y, gazeY, 13, dt);
    p.turn = expLerp(p.turn, p.gaze.x * 0.7, 6, dt);

    // 活跃判定
    p.active = ready || gripping || p.pressed.size > 0 || p.keyboardReady > 0.02 || Math.abs(p.headLean.x) > 0.5 || p.petting > 0.03;

    // 空闲微动(呼吸/尾/耳)
    this.updateIdleMotion(dt);

    // 爪子目标与物理
    const { left, right } = targets;
    let leftTarget = left ? this.flashLift(left, nowMs) : this.pawRest("left");
    let rightTarget = right ? this.flashLift(right, nowMs) : this.pawRest("right");
    if (p.anonymousTyping) {
      const wave = this.settings.reducedMotion ? 0 : Math.sin(p.time * 14) * 3;
      leftTarget = { x: 201, y: 348 + wave };
      rightTarget = { x: 272, y: 350 + wave };
    } else if (p.paused) {
      leftTarget = { ...PAW_REST.left };
      rightTarget = { ...PAW_REST.right };
    }
    const frozen = this.settings.reducedMotion || p.paused;
    if (gripping) {
      this.moveToGrip(dt, p.left);
    } else {
      const returningFromGrip = this.graspStart !== null;
      this.graspStart = null;
      springStep(p.left, leftTarget, dt, frozen || !!left || (anyTyping && returningFromGrip));
    }
    springStep(p.right, rightTarget, dt, frozen || !!right);

    // 气泡生命周期
    p.bubbles = p.bubbles.filter((b) => nowMs - b.atMs < bubbleLifetimeMs(b.code));
    return p;
  }

  private framePrivacy = false;
  private framePaused = false;
  private frameTypingActive = false;
  private frameSystemPrivacy = false;

  /** 来自最近一帧的标志位(在 receive 中更新) */
  markFrameFlags(f: FrameInput): void {
    this.framePrivacy = f.privacy;
    this.framePaused = f.paused;
    this.frameTypingActive = f.typingActive;
    this.frameSystemPrivacy = f.systemPrivacy;
  }

  private isPrivacyActive(): boolean {
    return !!(this.settings.privacyMode || this.framePrivacy || this.frameSystemPrivacy);
  }

  private flashLift(t: { x: number; y: number; at: number }, now: number): Vec2 {
    const lift = this.settings.reducedMotion ? 0 : 16 * clamp(1 - (now - t.at) / 55, 0, 1);
    return { x: t.x, y: t.y - lift };
  }

  private pawRest(side: "left" | "right"): Vec2 {
    const rest = PAW_REST[side];
    const kr = this.pose.keyboardReady;
    return {
      x: rest.x + kr * (side === "left" ? 5 : 1) + this.pose.trunk.x * 0.9,
      y: rest.y + kr * (258 - rest.y) * 0.02,
    };
  }

  /** 抓握平滑位移(逆向 moveToGrip:0.12s smoothstep + 5px 抬升弧) */
  private moveToGrip(dt: number, paw: { x: number; y: number; vx: number; vy: number }): void {
    const m = this.pose.mouse;
    if (!this.graspStart) {
      this.graspStart = { x: paw.x, y: paw.y };
      this.graspTime = 0;
    }
    this.graspTime += dt;
    paw.vx = paw.vy = 0;
    if (this.settings.reducedMotion || this.graspTime >= GRASP_MS) {
      paw.x = m.x;
      paw.y = m.y - 5;
      return;
    }
    const t = smoothstep(this.graspTime / GRASP_MS);
    paw.x = this.graspStart.x + (m.x - this.graspStart.x) * t;
    paw.y = this.graspStart.y + (m.y - 5 - this.graspStart.y) * t - 5 * Math.sin(Math.PI * t) ** 2;
  }

  private updateIdleMotion(dt: number): void {
    const p = this.pose;
    if (this.settings.reducedMotion) {
      p.breath = p.tail = p.tailTip = p.earLeft = p.earRight = 0;
      return;
    }
    this.breathPhase += dt * (p.sleeping ? 1.25 : 2);
    this.tailPhase += dt * (p.sleeping ? 0.72 : p.active ? 2.35 : 1.45);
    p.breath = Math.sin(this.breathPhase) * 1.35;
    const amp = p.sleeping ? 2 : p.active ? 7 : 5;
    p.tail = expLerp(p.tail, amp * Math.sin(this.tailPhase), 5, dt);
    p.tailTip = expLerp(p.tailTip, p.tail * 1.85, 3, dt);
    // 耳朵:每 7.6s 抽动 0.42s
    const twitchPhase = (p.time + 4.3) % 7.6;
    const twitch = !p.sleeping && twitchPhase < 0.42 ? Math.sin((Math.PI * twitchPhase) / 0.42) ** 2 * 9 : 0;
    const droop = p.sleeping ? 5 : 3 * p.petting;
    const earBase = p.gaze.x * 0.65;
    p.earLeft = expLerp(p.earLeft, earBase - droop - twitch, 12, dt);
    p.earRight = expLerp(p.earRight, earBase + droop - twitch, 12, dt);
  }
}
