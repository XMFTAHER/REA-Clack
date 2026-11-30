// 场景布局常量 —— 移植自 ANIMATION_ENGINE.md §1/§2 的逆向实测值
// 世界坐标系:锚点 (230,405),渲染变换 translate(anchor)·scale(scale·UT)·translate(-230,-405)

export const CANVAS_WIDTH = 564;
export const CANVAS_HEIGHT = 480;
export const ANCHOR_X = 230;
export const ANCHOR_Y = 405;
export const SCENE_WIDTH = 520; // 透视视距
export const GLOBAL_SCALE = 0.84; // UT

/** 虚拟键盘板矩形 D */
export const KEYBOARD_RECT = { x: 118, y: 331, width: 276, height: 72 } as const;
export const KEY_TOP_OFFSET = 8; // 键盘面抬升量 Vt
export const KEY_CAP_OFFSET = 11.8; // 键顶抬升量 se
export const PERSP_COMPRESS = 0.68; // Ge 纵深压缩比
export const VANISH_Y = 340; // Fe 灭点 y

/** 鼠标爪活动盒 K(世界坐标) */
export const MOUSE_BOUNDS = { left: 73, right: 106, top: 329, bottom: 361 } as const;
export const TRACKPAD_RECT = { x: 58, y: 325, width: 59, height: 42 } as const;

/** 双爪静止位 O(世界坐标) */
export const PAW_REST = {
  left: { x: 209, y: 322 },
  right: { x: 250, y: 323 },
} as const;

/** 身体命中参考(世界坐标) */
export const BODY_CENTER = { x: 230, y: 172 } as const;

/** 键位定义:[code, label, 宽度倍率] */
type KeyDef = [code: string, label: string, w?: number];

const ROWS: KeyDef[][] = [
  [["Escape", "esc"], ..."1234567890".split("").map((t) => [`Digit${t}`, t] as KeyDef), ["Minus", "−"], ["Equal", "+"], ["Backspace", "⌫", 1.8]],
  [["Tab", "⇥", 1.35], ..."QWERTYUIOP".split("").map((t) => [`Key${t}`, t] as KeyDef), ["BracketLeft", "["], ["BracketRight", "]"], ["Backslash", "\\", 1.45]],
  [["CapsLock", "⇪", 1.7], ..."ASDFGHJKL".split("").map((t) => [`Key${t}`, t] as KeyDef), ["Semicolon", ";"], ["Quote", "'"], ["Enter", "↵", 2.1]],
  [["ShiftLeft", "⇧", 2.15], ..."ZXCVBNM".split("").map((t) => [`Key${t}`, t] as KeyDef), ["Comma", ","], ["Period", "."], ["Slash", "/"], ["ShiftRight", "⇧", 2.65]],
  [["ControlLeft", "ctrl", 1.35], ["AltLeft", "⌥", 1.2], ["MetaLeft", "⌘", 1.35], ["Space", "", 5.5], ["MetaRight", "⌘", 1.3], ["AltRight", "⌥", 1.2], ["ControlRight", "ctrl"], ["ArrowLeft", "←"], ["ArrowDown", "↓"], ["ArrowRight", "→"]],
];

export interface KeyCap {
  code: string;
  label: string;
  x: number; // 世界坐标(键盘板内)
  y: number;
  width: number;
  height: number;
  side: "left" | "right"; // 键位在中心线哪侧 → 对应哪只爪
}

/** 展开全部键帽几何(移植自逆向 index:82-109) */
export function buildKeycaps(): KeyCap[] {
  const caps: KeyCap[] = [];
  ROWS.forEach((row, rowIdx) => {
    const totalUnits = row.reduce((acc, k) => acc + (k[2] ?? 1), 0);
    const unit = (KEYBOARD_RECT.width - 12) / totalUnits;
    let offset = 0;
    for (const [code, label, wMul = 1] of row) {
      const width = wMul * unit - 2;
      const x = KEYBOARD_RECT.x + KEYBOARD_RECT.width - 6 - offset * unit - width;
      const y = KEYBOARD_RECT.y + KEYBOARD_RECT.height - 6 - rowIdx * 12 - 10;
      const side: "left" | "right" = offset + wMul / 2 < totalUnits / 2 ? "right" : "left";
      if (code === "ArrowDown") {
        caps.push({ code, label, x, y, width, height: 4.5, side });
        caps.push({ code: "ArrowUp", label: "↑", x, y: y + 5.5, width, height: 4.5, side });
      } else {
        caps.push({ code, label, x, y, width, height: 10, side });
      }
      offset += wMul;
    }
  });
  return caps;
}

export const KEYCAPS: KeyCap[] = buildKeycaps();
const KEYCAP_BY_CODE = new Map(KEYCAPS.map((k) => [k.code, k]));

export function keycapByCode(code: string): KeyCap | undefined {
  return KEYCAP_BY_CODE.get(code);
}

/** 键名中文显示(逆向 index:115-123 同语义) */
export function keyDisplayName(code: string): string {
  if (code === "Space") return "空格";
  const mouse: Record<string, string> = {
    MouseLeft: "左键",
    MouseRight: "右键",
    MouseMiddle: "中键",
    WheelUp: "↑ 滚动",
    WheelDown: "↓ 滚动",
    WheelLeft: "← 滚动",
    WheelRight: "→ 滚动",
  };
  if (mouse[code]) return mouse[code]!;
  const cap = keycapByCode(code);
  if (cap) return cap.label || code;
  return code.replace(/^(Key|Digit)/, "").replace(/Left|Right/g, "");
}

/** 键盘透视投影 Q(x,y,n)(逆向 index:26-33) */
export function projectKeyPoint(x: number, y: number, n: number): { x: number; y: number } {
  const s = SCENE_WIDTH / (SCENE_WIDTH + KEYBOARD_RECT.y + KEYBOARD_RECT.height - y);
  const dx = (x - (KEYBOARD_RECT.x + KEYBOARD_RECT.width / 2)) * s;
  return {
    x: KEYBOARD_RECT.x + KEYBOARD_RECT.width / 2 + dx,
    y: VANISH_Y + (y - KEYBOARD_RECT.y) * PERSP_COMPRESS * s - n * s,
  };
}

/** 键帽中心投影(含抬升),供爪目标定位(逆向 _t) */
export function keyCapCenterProjection(code: string): { x: number; y: number; side: "left" | "right" } | undefined {
  const cap = keycapByCode(code);
  if (!cap) return undefined;
  const p = projectKeyPoint(cap.x + cap.width / 2, cap.y + cap.height / 2, KEY_CAP_OFFSET);
  return { x: p.x, y: p.y, side: cap.side };
}

/** 键盘平面逆投影(逆向 Wn,index:35):世界点 → 消透视的键盘平面坐标。
 *  与 projectKeyPoint 互逆(Q/Wn),供鼠标设备"钉"在键板同一平面。 */
export function mousePlanePoint(p: { x: number; y: number }): { x: number; y: number } {
  const e = p.y - VANISH_Y;
  const n =
    KEYBOARD_RECT.y + (e * (SCENE_WIDTH + KEYBOARD_RECT.height)) / (SCENE_WIDTH * PERSP_COMPRESS + e);
  const cx = KEYBOARD_RECT.x + KEYBOARD_RECT.width / 2;
  return {
    x: cx + (p.x - cx) * ((SCENE_WIDTH + KEYBOARD_RECT.y + KEYBOARD_RECT.height - n) / SCENE_WIDTH),
    y: n,
  };
}

/** 气泡生命周期 ms(逆向 Ne:滚轮 800,其余 1150) */
export function bubbleLifetimeMs(code: string): number {
  return code.startsWith("Wheel") ? 800 : 1150;
}

/** 世界坐标 → 画布坐标(渲染变换的正向应用,单点版) */
export function worldToCanvas(p: { x: number; y: number }, scale: number): { x: number; y: number } {
  const k = scale * GLOBAL_SCALE;
  return {
    x: ANCHOR_X + (p.x - 230) * k,
    y: ANCHOR_Y + (p.y - 405) * k,
  };
}
