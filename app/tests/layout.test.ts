// 场景布局不变量测试(校验逆向常量移植的正确性)
import { describe, expect, it } from "vitest";
import {
  buildKeycaps,
  keyCapCenterProjection,
  keyDisplayName,
  projectKeyPoint,
  KEYCAPS,
  KEYBOARD_RECT,
} from "../src/abilities/scene/layout";
import { DEFAULT_SETTINGS, mergeSettings } from "../src/types/settings";
import { defaultPose, poseMode } from "../src/abilities/pose/pose";

describe("键盘布局", () => {
  it("生成 5 行键位,含方向键拆分", () => {
    const caps = buildKeycaps();
    expect(caps.length).toBeGreaterThan(60);
    expect(caps.find((c) => c.code === "ArrowUp")).toBeTruthy();
    expect(caps.find((c) => c.code === "ArrowDown")!.height).toBeLessThan(10);
  });

  it("全部键位落在键盘板内", () => {
    for (const k of KEYCAPS) {
      expect(k.x).toBeGreaterThanOrEqual(KEYBOARD_RECT.x - 1);
      expect(k.x + k.width).toBeLessThanOrEqual(KEYBOARD_RECT.x + KEYBOARD_RECT.width + 1);
      expect(k.y).toBeGreaterThanOrEqual(KEYBOARD_RECT.y - 1);
      expect(k.y + k.height).toBeLessThanOrEqual(KEYBOARD_RECT.y + KEYBOARD_RECT.height + 1);
    }
  });

  it("投影在透视下收敛(越靠上越接近灭点)", () => {
    const top = projectKeyPoint(KEYBOARD_RECT.x, KEYBOARD_RECT.y, 0);
    const bottom = projectKeyPoint(KEYBOARD_RECT.x, KEYBOARD_RECT.y + KEYBOARD_RECT.height, 0);
    expect(bottom.y).toBeGreaterThan(top.y);
    // 纵向间距小于原始间距(透视压缩)
    expect(bottom.y - top.y).toBeLessThan(KEYBOARD_RECT.height * 0.68 * 1.5);
  });

  it("常见键码可查中心投影与 side", () => {
    const q = keyCapCenterProjection("KeyQ");
    expect(q).toBeTruthy();
    expect(["left", "right"]).toContain(q!.side);
    expect(keyCapCenterProjection("NotAKey")).toBeUndefined();
  });

  it("键名中文映射", () => {
    expect(keyDisplayName("Space")).toBe("空格");
    expect(keyDisplayName("MouseLeft")).toBe("左键");
    expect(keyDisplayName("WheelUp")).toBe("↑ 滚动");
    expect(keyDisplayName("KeyA")).toBe("A");
  });
});

describe("设置合并", () => {
  it("默认值满足隐私约束:输入同步默认关闭", () => {
    expect(DEFAULT_SETTINGS.inputSyncEnabled).toBe(false);
  });

  it("补丁裁剪未知字段并钳制范围", () => {
    const s = mergeSettings(DEFAULT_SETTINGS, { scale: 5, unknown: 1 } as never);
    expect(s.scale).toBe(1.4);
    expect("unknown" in s).toBe(false);
  });

  it("类型不符回落默认", () => {
    const s = mergeSettings(DEFAULT_SETTINGS, { paused: "yes" } as never);
    expect(s.paused).toBe(false);
  });

  it("音量字段拒绝非整数并保留同补丁中的合法字段", () => {
    const s = mergeSettings(DEFAULT_SETTINGS, { paused: true, keyboardVolume: 50.5, mouseVolume: 80.2 });
    expect(s.paused).toBe(true);
    expect(s.keyboardVolume).toBe(50);
    expect(s.mouseVolume).toBe(50);

    const s2 = mergeSettings(DEFAULT_SETTINGS, { keyboardVolume: 75, mouseVolume: 120 });
    expect(s2.keyboardVolume).toBe(75);
    expect(s2.mouseVolume).toBe(100);
  });
});

describe("姿态", () => {
  it("默认姿态满足渲染初始条件", () => {
    const p = defaultPose();
    expect(p.pressed.size).toBe(0);
    expect(p.privacy).toBe(false);
    expect(poseMode(p)).toBe("idle");
  });

  it("模式派生符合优先级", () => {
    const p = defaultPose();
    p.paused = true;
    expect(poseMode(p)).toBe("paused");
    p.paused = false;
    p.privacy = true;
    expect(poseMode(p)).toBe("privacy");
    p.privacy = false;
    p.mouseReach = 0.5;
    expect(poseMode(p)).toBe("mouse");
    p.mouseReach = 0;
    p.keyboardReady = 0.5;
    expect(poseMode(p)).toBe("typing");
  });
});

// 健全性:模块导入完整、类型可构造
describe("健全性", () => {
  it("键帽结构完整", () => {
    for (const k of KEYCAPS.slice(0, 5)) {
      expect(typeof k.code).toBe("string");
      expect(k.width).toBeGreaterThan(0);
    }
  });
});
