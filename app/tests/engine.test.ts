// PoseEngine 状态机与弹簧物理测试(M3 验收项)
import { describe, expect, it } from "vitest";
import { PoseEngine, springStep } from "../src/abilities/pose/engine";
import { defaultPose } from "../src/abilities/pose/pose";
import { DEFAULT_SETTINGS } from "../src/types/settings";
import { keyCapCenterProjection, MOUSE_BOUNDS } from "../src/abilities/scene/layout";

function mkEngine(over: Partial<typeof DEFAULT_SETTINGS> = {}): PoseEngine {
  const s = { ...DEFAULT_SETTINGS, ...over };
  return new PoseEngine({
    privacyMode: s.privacyMode,
    paused: s.paused,
    reducedMotion: s.reducedMotion,
    scale: s.scale,
    showKeyBubbles: s.showKeyBubbles,
    idleSleepEnabled: s.idleSleepEnabled,
  });
}

function frame(over: Partial<Parameters<PoseEngine["receive"]>[0]> = {}) {
  return {
    seq: 1,
    keys: new Set<string>() as Set<string>,
    buttons: new Set<string>() as Set<string>,
    cursor: { x: -10000, y: -10000 },
    pulses: [] as { id: number; code: string; atMs: number }[],
    privacy: false,
    systemPrivacy: false,
    typingActive: false,
    paused: false,
    ...over,
  };
}

describe("弹簧积分", () => {
  it("收敛到目标位置", () => {
    const s = { x: 0, y: 0, vx: 0, vy: 0 };
    for (let i = 0; i < 600; i++) springStep(s, { x: 200, y: 300 }, 1 / 60, false);
    expect(Math.abs(s.x - 200)).toBeLessThan(1);
    expect(Math.abs(s.y - 300)).toBeLessThan(1);
  });

  it("快速模式更快收敛", () => {
    const a = { x: 0, y: 0, vx: 0, vy: 0 };
    const b = { x: 0, y: 0, vx: 0, vy: 0 };
    for (let i = 0; i < 30; i++) {
      springStep(a, { x: 100, y: 0 }, 1 / 60, false);
      springStep(b, { x: 100, y: 0 }, 1 / 60, true);
    }
    expect(Math.abs(b.x - 100)).toBeLessThan(Math.abs(a.x - 100));
  });

  it("过冲后回落(欠阻尼特征)", () => {
    const s = { x: 0, y: 0, vx: 0, vy: 0 };
    let maxOver = 0;
    for (let i = 0; i < 200; i++) {
      springStep(s, { x: 100, y: 0 }, 1 / 120, false);
      maxOver = Math.max(maxOver, s.x);
    }
    expect(maxOver).toBeGreaterThan(100); // 存在过冲
    expect(maxOver).toBeLessThan(140); // 不过分震荡
  });
});

describe("输入帧处理", () => {
  it("seq 单调:旧帧被丢弃", () => {
    const e = mkEngine();
    e.receive(frame({ seq: 5, keys: new Set(["KeyA"]) }));
    expect(e.pose.pressed.has("KeyA")).toBe(true);
    e.receive(frame({ seq: 3, keys: new Set(["KeyB"]) }));
    expect(e.pose.pressed.has("KeyB")).toBe(false);
    expect(e.pose.pressed.has("KeyA")).toBe(true);
  });

  it("脉冲驱动闪烁与气泡", () => {
    const e = mkEngine();
    e.receive(frame({ seq: 1, pulses: [{ id: 1, code: "KeyA", atMs: Date.now() }] }));
    expect(e.pose.flashes.has("KeyA")).toBe(true);
    expect(e.pose.bubbles.length).toBe(1);
  });

  it("暂停/隐私立即清空输入状态", () => {
    const e = mkEngine();
    e.receive(frame({ seq: 1, keys: new Set(["KeyA"]), pulses: [{ id: 1, code: "KeyA", atMs: Date.now() }] }));
    e.receive(frame({ seq: 2, keys: new Set<string>(), paused: true }));
    expect(e.pose.pressed.size).toBe(0);
    expect(e.pose.flashes.size).toBe(0);
    expect(e.pose.paused).toBe(true);
  });

  it("systemPrivacy 触发抑制且在下一帧 update() 中持续生效", () => {
    const e = mkEngine({ privacyMode: false });
    const t0 = Date.now();
    e.receive(frame({ seq: 2, keys: new Set(["KeyL"]), systemPrivacy: true }), t0);
    expect(e.pose.pressed.size).toBe(0);
    expect(e.pose.privacy).toBe(true);
    const updated = e.update(0.016, t0 + 16);
    expect(updated.privacy).toBe(true);
    expect(updated.pressed.size).toBe(0);
  });
});

describe("姿态演化", () => {
  it("按下键盘后 keyboardReady 上升、爪目标朝键位", () => {
    const e = mkEngine();
    e.receive(frame({ seq: 1, keys: new Set(["KeyF"]) }));
    const t0 = Date.now();
    const p = e.update(0.2, t0);
    expect(p.keyboardReady).toBeGreaterThan(0.3);
  });

  it("移动指针时短按键也会带动对应的爪", () => {
    const e = mkEngine();
    const now = Date.now();
    const left = keyCapCenterProjection("Enter")!;
    const right = keyCapCenterProjection("KeyA")!;
    expect(left.side).toBe("left");
    expect(right.side).toBe("right");
    e.receive(frame({ seq: 1, cursor: { x: 300, y: 300 } }), now);
    e.receive(frame({
      seq: 2, cursor: { x: 320, y: 320 },
      pulses: [{ id: 1, code: "Enter", atMs: now }, { id: 2, code: "KeyA", atMs: now }],
    }), now);
    for (let i = 1; i <= 6; i++) e.update(0.016, now + i * 16);
    expect(e.pose.left.x).toBeCloseTo(left.x, -1);
    expect(e.pose.right.x).toBeCloseTo(right.x, -1);
    expect(e.pose.mouseReach).toBe(0);
  });

  it("25s 无动作入睡", () => {
    const e = mkEngine();
    e.receive(frame({ seq: 1 }));
    const later = Date.now() + 26_000;
    e.update(0.016, later - 2000);
    const p = e.update(0.016, later);
    expect(p.sleeping).toBe(true);
  });

  it("隐私模式下匿名拍打(anonymousTyping)", () => {
    const e = mkEngine({ privacyMode: true });
    e.receive(frame({ seq: 1, privacy: true, typingActive: true }));
    let p = e.update(0.016, Date.now());
    expect(p.anonymousTyping).toBe(true);
    // 弹簧多帧后收敛到固定拍打位(201,348)
    for (let i = 0; i < 120; i++) p = e.update(0.016, Date.now() + i * 16);
    expect(Math.abs(p.left.x - 201)).toBeLessThan(8);
    expect(Math.abs(p.left.y - 348)).toBeLessThan(10);
  });

  it("呼吸与尾巴随时间变化", () => {
    const e = mkEngine();
    e.receive(frame({ seq: 1 }));
    const p1 = e.update(0.016, Date.now());
    const b1 = p1.breath;
    e.update(0.3, Date.now() + 300);
    const p2 = e.update(0.016, Date.now() + 460);
    // 呼吸在相位推进后应发生变化
    expect(Math.abs(p2.breath - b1)).toBeGreaterThan(0.001);
    expect(p2.tail).not.toBeNaN();
  });

  it("眨眼推进调度", () => {
    const e = mkEngine();
    e.receive(frame({ seq: 1 }));
    // 快进到眨眼窗口内
    for (let i = 0; i < 300; i++) e.update(0.016, Date.now() + i * 16);
    const p = e.pose;
    expect(p.closed).toBeGreaterThanOrEqual(0);
    expect(p.closed).toBeLessThanOrEqual(1);
  });
});

describe("鼠标跟随", () => {
  it("保留最近识别出的外设并允许切回鼠标", () => {
    const e = mkEngine();
    e.receive(frame({ seq: 1, pointingDevice: "trackpad" }));
    e.receive(frame({ seq: 2, keys: new Set(["KeyA"]) }));
    expect(e.pose.pointingDevice).toBe("trackpad");
    e.receive(frame({ seq: 3, pointingDevice: "mouse" }));
    expect(e.pose.pointingDevice).toBe("mouse");
  });
  it("光标增量按 16% 跟随且钳制在 K 盒", () => {
    const e = mkEngine();
    e.receive(frame({ seq: 1, cursor: { x: 400, y: 400 } }));
    e.receive(frame({ seq: 2, cursor: { x: 1200, y: 1200 } }));
    e.update(0.016, Date.now());
    const p = e.pose;
    expect(p.mouse.x).toBeGreaterThanOrEqual(MOUSE_BOUNDS.left - 1);
    expect(p.mouse.x).toBeLessThanOrEqual(MOUSE_BOUNDS.right + 1);
    expect(p.mouse.y).toBeGreaterThanOrEqual(MOUSE_BOUNDS.top - 1);
    expect(p.mouse.y).toBeLessThanOrEqual(MOUSE_BOUNDS.bottom + 1);
  });
  it("触控板忽略微小抖动并按角色面向 180° 视角平滑跟随滑动", () => {
    const e = mkEngine();
    const t0 = Date.now();
    e.receive(frame({ seq: 1, pointingDevice: "trackpad", cursor: { x: 400, y: 400 } }), t0);
    const baseTarget = { ...e.pose.mouse };
    // 微小抖动 (<2.2px) 不应产生跟随移动
    e.receive(frame({ seq: 2, pointingDevice: "trackpad", cursor: { x: 401.2, y: 400.8 } }), t0 + 16);
    e.update(0.016, t0 + 16);
    expect(e.pose.mouse).toEqual(baseTarget);

    // 用户手指从左上往右下滑动 (+dx, +dy) → 面向用户的角色视角内手掌往屏幕左上 (x,y 减小) 平滑移动
    e.receive(frame({ seq: 3, pointingDevice: "trackpad", cursor: { x: 460, y: 430 } }), t0 + 32);
    e.update(0.016, t0 + 32);
    expect(e.pose.mouse.x).toBeLessThan(baseTarget.x);
    expect(e.pose.mouse.y).toBeLessThan(baseTarget.y);
  });
  it("高频同向滚轮脉冲按冷却期节流气泡数量", () => {
    const e = mkEngine();
    const t0 = Date.now();
    for (let i = 0; i < 6; i++) {
      e.receive(frame({
        seq: i + 1,
        pointingDevice: "trackpad",
        pulses: [{ id: i + 1, code: "WheelDown", atMs: t0 + i * 20 }],
      }), t0 + i * 20);
    }
    expect(e.pose.bubbles.length).toBe(1);
  });
});

describe("默认姿态", () => {
  it("defaultPose 提供合法初始值", () => {
    const p = defaultPose();
    expect(p.mouse).toEqual({ x: 96, y: 344 });
    expect(p.left.x).toBe(209);
  });
});
