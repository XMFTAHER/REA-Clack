// 阴影渲染器 —— 地面/角色/鼠标的柔和径向阴影

export interface ShadowSpec {
  x: number;
  y: number;
  rx: number;
  ry: number;
  alpha: number;
}

export function drawShadow(ctx: CanvasRenderingContext2D, s: ShadowSpec): void {
  ctx.save();
  ctx.translate(s.x, s.y);
  ctx.scale(s.rx, s.ry);
  const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  g.addColorStop(0, `rgba(25,23,27,${s.alpha})`);
  g.addColorStop(1, "rgba(25,23,27,0)");
  ctx.beginPath();
  ctx.ellipse(0, 0, 1, 1, 0, 0, Math.PI * 2);
  ctx.fillStyle = g;
  ctx.fill();
  ctx.restore();
}
