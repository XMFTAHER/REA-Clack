// 特效渲染器:按键气泡 + 睡眠 zzz

import type { Pose } from "../pose/pose";
import { bubbleLifetimeMs, keyDisplayName } from "./layout";

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

export function drawBubbles(ctx: CanvasRenderingContext2D, pose: Pose, now: number): void {
  ctx.save();
  ctx.font = "600 14px -apple-system, sans-serif";
  for (const b of pose.bubbles) {
    const age = (now - b.atMs) / 1000;
    const life = bubbleLifetimeMs(b.code) / 1000;
    const alpha = Math.min(1, age * 10) * Math.min(1, (life - age) * 3);
    if (alpha <= 0) continue;
    const label = keyDisplayName(b.code);
    const width = Math.max(28, ctx.measureText(label).width + 18);
    const x = b.x + Math.sin(b.id * 2.4) * age * 9;
    const y = b.y - age * 65;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = "#595459";
    ctx.beginPath();
    ctx.roundRect(x - width / 2, y + 3, width, 25, 8);
    ctx.fill();
    ctx.fillStyle = "#fffdf6";
    ctx.beginPath();
    ctx.roundRect(x - width / 2, y, width, 25, 8);
    ctx.fill();
    ctx.strokeStyle = "#b0aaab";
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.fillStyle = "#302d32";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(label, x, y + 12.5);
    ctx.globalAlpha = 1;
  }
  ctx.restore();
}

export function drawSleep(ctx: CanvasRenderingContext2D, pose: Pose, reducedMotion: boolean): void {
  const t = reducedMotion ? 0 : pose.time;
  ctx.save();
  ctx.font = "600 15px Georgia, serif";
  ctx.fillStyle = "#6d9475";
  ctx.globalAlpha = 0.5 + Math.sin(t * 1.5) * 0.2;
  ctx.fillText("z", 283, 134 + Math.sin(t) * 3);
  ctx.font = "600 10px Georgia, serif";
  ctx.fillText("z", 295, 118 + Math.sin(t + 1) * 3);
  ctx.restore();
  void smoothstep;
}
