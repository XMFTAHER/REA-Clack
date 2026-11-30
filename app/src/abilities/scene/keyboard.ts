// 虚拟键盘渲染器 —— 几何常量与投影来自 scene/layout(逆向实测值)

import type { Pose } from "../pose/pose";
import { KEYCAPS, KEYBOARD_RECT, KEY_CAP_OFFSET, KEY_TOP_OFFSET, projectKeyPoint } from "./layout";

interface CapFaces {
  skirt: Path2D;
  front: Path2D;
  top: Path2D;
  center: { x: number; y: number };
}

/** 由键帽几何生成 朝上/按下 两态的三个面(简化自逆向 Ce()) */
function capFaces(k: { x: number; y: number; width: number; height: number }, pressed: boolean): CapFaces {
  const topOff = pressed ? KEY_CAP_OFFSET - 1.9 : KEY_CAP_OFFSET;
  const inset = 1.15;
  const insetY = Math.min(1.05, k.height * 0.12);
  // 底面四角(在键盘面上,抬升 KEY_TOP_OFFSET)
  const base = [
    projectKeyPoint(k.x, k.y, KEY_TOP_OFFSET),
    projectKeyPoint(k.x + k.width, k.y, KEY_TOP_OFFSET),
    projectKeyPoint(k.x + k.width, k.y + k.height, KEY_TOP_OFFSET),
    projectKeyPoint(k.x, k.y + k.height, KEY_TOP_OFFSET),
  ];
  // 顶面四角(抬升 topOff,微内缩)
  const top = [
    projectKeyPoint(k.x + inset, k.y + insetY, topOff),
    projectKeyPoint(k.x + k.width - inset, k.y + insetY, topOff),
    projectKeyPoint(k.x + k.width - inset, k.y + k.height - insetY, topOff),
    projectKeyPoint(k.x + inset, k.y + k.height - insetY, topOff),
  ];
  const poly = (pts: { x: number; y: number }[]): Path2D => {
    const p = new Path2D();
    p.moveTo(pts[0]!.x, pts[0]!.y);
    for (let i = 1; i < pts.length; i++) p.lineTo(pts[i]!.x, pts[i]!.y);
    p.closePath();
    return p;
  };
  return {
    skirt: poly([top[0]!, top[1]!, base[1]!, base[2]!, base[3]!, base[0]!]),
    front: poly([top[3]!, top[2]!, base[2]!, base[3]!]),
    top: poly(top),
    center: projectKeyPoint(k.x + k.width / 2, k.y + k.height / 2, topOff),
  };
}

const COLOR = {
  boardEdge: "#232226",
  boardTop: "#39373b",
  plate: "#aba69d",
  capTop: "#faf8f1",
  capSide: "#d3cdbf",
  capFront: "#b7b0a4",
  accentTop: "#f6bf60", // Escape/Enter
  pressedTop: "#d8ea82",
  pressedSide: "#98a454",
  pressedFront: "#b6c36b",
  label: "#5c5752",
};

export function drawKeyboard(
  ctx: CanvasRenderingContext2D,
  pose: Pose,
  now: number,
  opts: { showLabels: boolean; reducedMotion: boolean },
): void {
  // 键盘板
  const board = [
    projectKeyPoint(KEYBOARD_RECT.x - 4, KEYBOARD_RECT.y - 4, 0),
    projectKeyPoint(KEYBOARD_RECT.x + KEYBOARD_RECT.width + 4, KEYBOARD_RECT.y - 4, 0),
    projectKeyPoint(KEYBOARD_RECT.x + KEYBOARD_RECT.width + 4, KEYBOARD_RECT.y + KEYBOARD_RECT.height + 4, 0),
    projectKeyPoint(KEYBOARD_RECT.x - 4, KEYBOARD_RECT.y + KEYBOARD_RECT.height + 4, 0),
  ];
  const boardPath = new Path2D();
  boardPath.moveTo(board[0]!.x, board[0]!.y);
  for (let i = 1; i < 4; i++) boardPath.lineTo(board[i]!.x, board[i]!.y);
  boardPath.closePath();
  ctx.fillStyle = COLOR.boardTop;
  ctx.fill(boardPath);
  ctx.strokeStyle = COLOR.boardEdge;
  ctx.lineWidth = 2;
  ctx.stroke(boardPath);
  // 底板
  const plate = [
    projectKeyPoint(KEYBOARD_RECT.x + 3, KEYBOARD_RECT.y + 3, KEY_TOP_OFFSET * 0.4),
    projectKeyPoint(KEYBOARD_RECT.x + KEYBOARD_RECT.width - 3, KEYBOARD_RECT.y + 3, KEY_TOP_OFFSET * 0.4),
    projectKeyPoint(KEYBOARD_RECT.x + KEYBOARD_RECT.width - 3, KEYBOARD_RECT.y + KEYBOARD_RECT.height - 3, KEY_TOP_OFFSET * 0.4),
    projectKeyPoint(KEYBOARD_RECT.x + 3, KEYBOARD_RECT.y + KEYBOARD_RECT.height - 3, KEY_TOP_OFFSET * 0.4),
  ];
  const platePath = new Path2D();
  platePath.moveTo(plate[0]!.x, plate[0]!.y);
  for (let i = 1; i < 4; i++) platePath.lineTo(plate[i]!.x, plate[i]!.y);
  platePath.closePath();
  ctx.fillStyle = COLOR.plate;
  ctx.fill(platePath);

  // 键帽:按 y 排序绘制保证遮挡正确
  const sorted = [...KEYCAPS].sort((a, b) => a.y - b.y);
  for (const cap of sorted) {
    const flashAt = pose.flashes.get(cap.code);
    const flashing = !pose.privacy && !pose.paused && (pose.pressed.has(cap.code) || (flashAt !== undefined && now - flashAt < 135));
    const faces = capFaces(cap, flashing);
    const accent = cap.code === "Escape" || cap.code === "Enter";
    ctx.fillStyle = flashing ? COLOR.pressedFront : accent ? "#d8a358" : COLOR.capFront;
    ctx.fill(faces.front);
    ctx.fillStyle = flashing ? COLOR.pressedSide : accent ? "#b88948" : COLOR.capSide;
    ctx.fill(faces.skirt);
    ctx.fillStyle = flashing ? COLOR.pressedTop : accent ? COLOR.accentTop : COLOR.capTop;
    ctx.fill(faces.top);

    if (opts.showLabels && cap.label) {
      const c = faces.center;
      ctx.save();
      ctx.fillStyle = COLOR.label;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.font = `${cap.height < 6 ? 4 : 6}px -apple-system, sans-serif`;
      ctx.fillText(cap.label, c.x, c.y);
      ctx.restore();
    }
  }
}
