// 虚拟鼠标设备渲染器 —— 逆向 Zn(index:796-830)逐函数移植
// 设备"钉"在键盘平面:Wn 逆投影(mousePlanePoint)取平面锚点,12 个轮廓点各带高度
// (顶 10-11 / 腰 8 / 底 3)经 projectKeyPoint(Q)重新透视 —— 移动时自动带透视缩放。
// 左右键分片:buttons 或 135ms flash 染黄绿 #d8e58e,常态半透明白;
// 滚轮:atan2 转到键板法线方向,滚轮/中键 flash 染金 #b58a3d。

import type { Pose } from "../pose/pose";
import { mousePlanePoint, projectKeyPoint } from "./layout";

type PP = { x: number; y: number };

function fillPath(ctx: CanvasRenderingContext2D, path: Path2D, color: string | CanvasGradient): void {
  ctx.fillStyle = color;
  ctx.fill(path);
}

export function drawMouse(ctx: CanvasRenderingContext2D, pose: Pose, now: number): void {
  // 平面锚点:pose.mouse 下沉 7(设备底部贴地,原版 Zn 首行)
  const s = mousePlanePoint({ x: pose.mouse.x, y: pose.mouse.y + 7 });
  const o = (y: number, b: number, m = 0): PP => projectKeyPoint(s.x + y, s.y + b, m);
  const bez = (p: Path2D, a: PP, b: PP, c: PP): void => p.bezierCurveTo(a.x, a.y, b.x, b.y, c.x, c.y);

  // —— 主体轮廓(12 点,高度透视)——
  const body = new Path2D();
  const a = o(0, -23, 10); // 顶心
  const l = o(0, 27, 3); // 底心
  body.moveTo(a.x, a.y);
  bez(body, o(12, -23, 11), o(21, -14, 11), o(21, -1, 8));
  bez(body, o(21, 6, 7), o(19, 13, 5), o(17, 17, 4));
  bez(body, o(14, 24, 3), o(7, 27, 3), l);
  bez(body, o(-7, 27, 3), o(-14, 24, 3), o(-17, 17, 4));
  bez(body, o(-19, 13, 5), o(-21, 6, 7), o(-21, -1, 8));
  bez(body, o(-21, -14, 11), o(-12, -23, 11), a);
  body.closePath();

  // —— 底裙(接地阴影板,translate 0,2.7)+ 勾边 ——
  ctx.save();
  ctx.translate(0, 2.7);
  fillPath(ctx, body, "#a69e96");
  ctx.lineWidth = 1.1;
  ctx.strokeStyle = "#625d5b";
  ctx.stroke(body);
  ctx.restore();

  // —— 主体径向渐变 ——
  const h = o(-8, -12, 12);
  const grad = ctx.createRadialGradient(h.x, h.y, 1, h.x, h.y, l.y - a.y);
  grad.addColorStop(0, "#fffdf6");
  grad.addColorStop(0.55, "#f5f1e8");
  grad.addColorStop(1, "#dad4ca");
  fillPath(ctx, body, grad);

  const flashing = (code: string): boolean => {
    const at = pose.flashes.get(code);
    return pose.buttons.has(code) || (at !== undefined && now - at < 135);
  };
  const c = o(0, 0, 10); // 分缝中心

  // —— 左右键分片(clip 在主体内)——
  ctx.save();
  ctx.clip(body);
  for (const [code, dir] of [
    ["MouseLeft", 1],
    ["MouseRight", -1],
  ] as const) {
    const m = new Path2D();
    m.moveTo(c.x, c.y);
    bez(m, o(dir * 6, 0, 10), o(dir * 13, 3, 8), o(dir * 24, 4, 6));
    const plate = new Path2D(m);
    const w = o(dir * 26, 32);
    const p0 = o(0, 32);
    plate.lineTo(w.x, w.y);
    plate.lineTo(p0.x, p0.y);
    plate.lineTo(l.x, l.y);
    bez(plate, o(0, 20, 5), o(0, 8, 10), c);
    plate.closePath();
    fillPath(ctx, plate, flashing(code) ? "#d8e58e" : "rgba(255,253,247,0.38)");
    ctx.strokeStyle = "#cec7bb";
    ctx.lineWidth = 0.8;
    ctx.stroke(m);
  }

  // —— 中缝分线 ——
  const f = new Path2D();
  f.moveTo(c.x, c.y);
  bez(f, o(0, 8, 10), o(0, 20, 5), l);
  ctx.strokeStyle = "#b6aea3";
  ctx.lineWidth = 1.05;
  ctx.stroke(f);

  // —— 滚轮:旋转到键板法线方向,中键/滚轮 flash 染金 ——
  const p = o(0, 15, 7.5);
  const g = o(0, 18, 6.5);
  const x = o(1, 15, 7.5).x - p.x;
  ctx.translate(p.x, p.y);
  ctx.rotate(Math.atan2(p.x - g.x, g.y - p.y));
  ctx.scale(x, x);
  ctx.beginPath();
  ctx.roundRect(-3, -5.2, 6, 10.4, 3);
  ctx.fillStyle = "#756b60";
  ctx.fill();
  ctx.beginPath();
  ctx.roundRect(-2.05, -4.45, 4.1, 8.4, 2.05);
  ctx.fillStyle = ["MouseMiddle", "WheelUp", "WheelDown"].some(flashing) ? "#b58a3d" : "#e0b56b";
  ctx.fill();
  ctx.beginPath();
  ctx.moveTo(-1.2, -0.7);
  ctx.lineTo(1.2, -0.7);
  ctx.strokeStyle = "#a17e4f";
  ctx.lineWidth = 0.8;
  ctx.stroke();
  ctx.restore();

  // —— 外勾边(最后重描)——
  ctx.strokeStyle = "#7d766e";
  ctx.lineWidth = 0.95;
  ctx.stroke(body);
}
