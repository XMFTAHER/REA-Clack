import type { Pose } from "../pose/pose";
import { TRACKPAD_RECT } from "./layout";

function drawSurface(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number): void {
  const radius = 5;
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function drawTrackpad(ctx: CanvasRenderingContext2D, pose: Pose, now: number): void {
  const { x, y, width, height } = TRACKPAD_RECT;
  const surfaceHeight = height - 3;
  const pressed = ["MouseLeft", "MouseRight"].some(
    (code) => pose.buttons.has(code) || now - (pose.flashes.get(code) ?? -Infinity) < 135,
  );
  const scrolling = [...pose.flashes].some(([code, at]) => code.startsWith("Wheel") && now - at < 160);
  const surfaceY = y + (pressed ? 1 : 0);

  ctx.save();
  drawSurface(ctx, x, y + 3, width, surfaceHeight);
  ctx.fillStyle = "#a69e96";
  ctx.fill();
  ctx.lineWidth = 1.1;
  ctx.strokeStyle = "#625d5b";
  ctx.stroke();

  const finish = ctx.createLinearGradient(x, surfaceY, x, surfaceY + surfaceHeight);
  finish.addColorStop(0, pressed ? "#edf4c6" : "#fffdf6");
  finish.addColorStop(1, pressed ? "#d8e58e" : "#ded7cc");
  drawSurface(ctx, x, surfaceY, width, surfaceHeight);
  ctx.fillStyle = finish;
  ctx.fill();
  ctx.strokeStyle = "#9f958a";
  ctx.stroke();
  ctx.clip();

  if (pose.mouseReach > 0.06 || pressed || scrolling) {
    const touchX = pose.mouse.x;
    const touchY = Math.max(y + 5, Math.min(y + surfaceHeight - 5, pose.mouse.y));
    ctx.fillStyle = pressed || scrolling ? "#9aa64d" : "#b5ab9e";
    ctx.globalAlpha = Math.min(1, Math.max(pose.mouseReach, pressed || scrolling ? 1 : 0));
    ctx.beginPath();
    ctx.ellipse(touchX, touchY, 3.4, 2.5, 0, 0, Math.PI * 2);
    if (scrolling) {
      ctx.moveTo(touchX + 12.4, touchY);
      ctx.ellipse(touchX + 9, touchY, 3.4, 2.5, 0, 0, Math.PI * 2);
    }
    ctx.fill();
  }
  ctx.restore();
}
