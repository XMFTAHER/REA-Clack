// 坐姿猫渲染 —— 逆向逐函数移植(黑猫/暹罗)
// 来源标注:ts 尾(936)、jt 爪标记(961)、en 身体单轮廓(975)、es 眼(988)、
// nn 头(1014)、sn 臂几何(1130)、ns 臂路径(1184)、ss 臂渐变(1212)、rn 臂描边(1225)、
// Ms 臂贝塞尔(1953)、Ve 肩(247)。
// 分两层:Back = 尾+身体(键盘/鼠标之下),Front = 双臂+头(键盘/鼠标之上)——
// 与原版 Ts.draw z 序一致(2019):尾→身→键盘→鼠标→双臂→头。

import type { Pose } from "../../pose/pose";
import { PAW_REST } from "../../scene/layout";
import type { CatPalette } from "./palette";
import {
  bellyCurve,
  catKt,
  catMt,
  catOe,
  earCurve,
  earGeom,
  hasPoint,
  headProject,
  PAW_PADS,
  shoulderOf,
  wpt,
  mixColor,
  type Mapper,
  type Pt,
} from "./shared";

const identity: Mapper = (x, y) => [x, y];

function ellipseFill(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  rx: number,
  ry: number,
  fill: string | CanvasGradient,
): void {
  ctx.beginPath();
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
}

function pathFill(ctx: CanvasRenderingContext2D, path: Path2D, fill: string, stroke?: string, lw?: number): void {
  ctx.fillStyle = fill;
  ctx.fill(path);
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw ?? 1;
    ctx.stroke(path);
  }
}

// ————————————————————————————— 尾巴(ts:936)—————————————————————————————

export function drawCatTail(ctx: CanvasRenderingContext2D, pose: Pose, palette: CatPalette): void {
  const s = pose.tail * 0.28;
  const o = pose.tailTip * 0.38;
  const stroke = (width: number, color: string): void => {
    ctx.beginPath();
    ctx.moveTo(282, 288);
    ctx.bezierCurveTo(304, 289, 314, 297, 325, 279 + s);
    ctx.bezierCurveTo(335, 262 + s, 343, 252 + o, 363, 252 + o);
    ctx.lineWidth = width;
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  stroke(18.5, palette.edge); // 双描边:勾边
  stroke(17, hasPoint(palette) ? palette.point : palette.fur); // 双描边:本色
}

// ————————————————————————————— 爪尖重点色标记(jt:961)—————————————————————————————

export function pawMarking(ctx: CanvasRenderingContext2D, palette: CatPalette, x: number, y: number): void {
  if (!hasPoint(palette)) return;
  const grad = ctx.createLinearGradient(0, y - 12, 0, y + 2);
  grad.addColorStop(0, palette.fur);
  grad.addColorStop(0.6, "#765e4c");
  grad.addColorStop(1, palette.point);
  ellipseFill(ctx, x, y, 12, 10, grad);
}

// ————————————————————————————— 身体单轮廓(en:975)—————————————————————————————

function tracePawCurves(ctx: CanvasRenderingContext2D, curves: Pt[], s: Mapper): void {
  for (let i = 0; i < curves.length; i += 3) {
    ctx.bezierCurveTo(
      ...s(...curves[i]!),
      ...s(...curves[i + 1]!),
      ...s(...curves[i + 2]!),
    );
  }
}

export function drawCatBody(
  ctx: CanvasRenderingContext2D,
  pose: Pose,
  palette: CatPalette,
  mapper: Mapper = identity,
): void {
  const kt = catKt(pose);
  const weighted = (u: number, d: number): Pt => {
    const c = catMt(d);
    return mapper(u + c * pose.trunk.x, d + c * (pose.trunk.y + pose.breath));
  };
  ctx.beginPath();
  ctx.moveTo(...mapper(190 + kt.x, 148 + kt.y + pose.breath));
  ctx.bezierCurveTo(...weighted(185, 183), ...weighted(169, 216), ...weighted(163, 254));
  ctx.bezierCurveTo(...weighted(158, 277), ...weighted(161, 302), ...mapper(...PAW_PADS.left.start));
  tracePawCurves(ctx, PAW_PADS.left.curves, mapper);
  const [, a, l, h] = bellyCurve(mapper);
  ctx.bezierCurveTo(...a, ...l, ...h);
  tracePawCurves(ctx, PAW_PADS.right.curves, mapper);
  ctx.bezierCurveTo(...weighted(304, 295), ...weighted(304, 260), ...weighted(294, 229));
  ctx.bezierCurveTo(...weighted(288, 209), ...weighted(277, 176), ...mapper(271 + kt.x, 148 + kt.y + pose.breath));
  ctx.closePath();
  ctx.fillStyle = palette.fur;
  ctx.fill();
  ctx.strokeStyle = palette.edge;
  ctx.lineWidth = 1;
  ctx.stroke();
  if (hasPoint(palette)) {
    // 暹罗重点色:爪垫暗色渐变(轮廓 clip 内;虎斑条纹族未移植)
    ctx.save();
    ctx.clip();
    pawMarking(ctx, palette, PAW_PADS.left.marking[0], PAW_PADS.left.marking[1]);
    pawMarking(ctx, palette, PAW_PADS.right.marking[0], PAW_PADS.right.marking[1]);
    ctx.restore();
  }
}

// ————————————————————————————— 眼睛(es:988)—————————————————————————————

function drawCatEye(
  ctx: CanvasRenderingContext2D,
  pose: Pose,
  side: number,
  pos: Pt,
  scaleX: number,
  scaleY: number,
  iris: string,
  s: number, // nn 的侧脸参数(坐姿=0)
  o: number, // 侧脸渐变
): void {
  ctx.save();
  ctx.translate(...pos);
  ctx.scale(scaleX, scaleY);
  ctx.rotate((side < 0 ? 0.12 : -0.1) * (1 - o));
  const open = 1 - pose.closed;
  if (open < 0.08) {
    // 闭眼弧
    ctx.beginPath();
    ctx.moveTo(-13, 2);
    ctx.quadraticCurveTo(0, 7.5, 13, 1);
    ctx.strokeStyle = iris;
    ctx.lineWidth = 1.35;
    ctx.stroke();
  } else {
    ctx.scale(1, open);
    const u = -23 + 20 * s;
    const d = side * (11 + 4 * o) * s;
    if (s > 0) {
      ctx.beginPath();
      ctx.moveTo(-21, u + d);
      ctx.lineTo(21, u - d);
      ctx.lineTo(21, 20);
      ctx.lineTo(-21, 20);
      ctx.closePath();
      ctx.clip();
    }
    ellipseFill(ctx, 0, 0, 16.4, 14.7, iris);
    ctx.save();
    ctx.clip();
    ellipseFill(ctx, pose.gaze.x * 1.05, pose.gaze.y * 1.05, 5.3, 10.1, "#151518");
    if (s > 0) {
      ctx.beginPath();
      ctx.moveTo(-21, u + d);
      ctx.lineTo(21, u - d);
      ctx.strokeStyle = "#2e2422";
      ctx.lineWidth = 3 * s;
      ctx.stroke();
    }
    ctx.restore();
  }
  ctx.restore();
}

// ————————————————————————————— 头(nn:1014)—————————————————————————————

/** 四足/交接姿态注入头参数(bs 用):以静止姿态为基底 */
export interface HeadOverride {
  headYaw: number;
  headPitch: number;
  gazeX: number;
  gazeY: number;
}

export function drawCatHead(
  ctx: CanvasRenderingContext2D,
  pose: Pose,
  palette: CatPalette,
  s = 0,
  o = 0,
  clip?: { path: Path2D; transform: DOMMatrix },
): void {
  ctx.save();
  const kt = catKt(pose);
  ctx.translate(231 + kt.x, 126 + kt.y + pose.breath);
  ctx.rotate(catOe(pose));
  const { project, contour, crownControl, cp } = headProject(pose.headYaw, pose.headPitch);
  const cy = Math.cos(pose.headYaw);
  const morph = (v: Pt, L: number, B: number): Pt =>
    o === 0 ? v : [v[0] + (L - v[0]) * o, v[1] + (B - v[1]) * o];
  const f = earGeom(project, -1, pose.earLeft);
  const p = earGeom(project, 1, pose.earRight);
  if (o > 0) {
    f.temple = morph(f.temple, -46, 9);
    f.outer = morph(f.outer, -35, -7);
    f.outerBase = morph(f.outerBase, -37, -17);
    f.outerTip = morph(f.outerTip, -40, -51);
    f.tip = morph(f.tip, -34, -55);
    f.innerTip = morph(f.innerTip, -29, -59);
    f.innerBase = morph(f.innerBase, -10, -43);
    f.inner = morph(f.inner, 1, -32);
    p.inner = morph(p.inner, -7, -42);
    p.innerBase = morph(p.innerBase, -4, -52);
    p.innerTip = morph(p.innerTip, 1, -66);
    p.tip = morph(p.tip, 9, -62);
    p.outerTip = morph(p.outerTip, 15, -60);
    p.outerBase = morph(p.outerBase, 27, -42);
    p.outer = morph(p.outer, 30, -32);
    p.temple = morph(p.temple, 44, -22);
  }
  // 头轮廓:yaw 压缩(contour),特征用 project —— 头轮廓不旋转
  const g = new Path2D();
  const x = morph(contour(-49, 42, 5), -34, 47);
  g.moveTo(...x);
  g.bezierCurveTo(...morph(contour(-62, 26, 0), -52, 37), ...f.temple, ...f.outer);
  const y = new Path2D();
  y.moveTo(...f.outer);
  earCurve(y, f, true);
  y.quadraticCurveTo(...morph(crownControl, -2, -38), ...p.inner);
  earCurve(y, p, false);
  const b = morph(contour(49, 40, 5), 39, 24);
  const m = morph(contour(61, 23, 0), 46, -4);
  y.bezierCurveTo(...p.temple, ...m, ...b);
  earCurve(g, f, true);
  g.quadraticCurveTo(...morph(crownControl, -2, -38), ...p.inner);
  earCurve(g, p, false);
  g.bezierCurveTo(...p.temple, ...m, ...b);
  if (o < 1) {
    ctx.save();
    ctx.globalAlpha *= 1 - o;
    ctx.lineWidth = 0.85;
    ctx.stroke(g);
    ctx.restore();
  }
  const T = morph(contour(36, 56, 12), 33, 48);
  const w = morph(contour(-34, 58, 12), -13, 51);
  g.bezierCurveTo(...T, ...w, ...x);
  g.closePath();
  pathFill(ctx, g, palette.fur);
  if (o > 0) {
    ctx.save();
    ctx.globalAlpha *= o;
    if (clip) {
      const L = new Path2D();
      L.rect(-350, -350, 700, 700);
      L.addPath(clip.path, ctx.getTransform().inverse().multiply(clip.transform));
      ctx.clip(L, "evenodd");
    }
    const v = new Path2D();
    v.moveTo(...b);
    v.bezierCurveTo(...T, ...w, ...x);
    ctx.lineWidth = 1.9;
    ctx.stroke(v);
    ctx.restore();
  }
  if (o > 0) {
    ctx.save();
    ctx.globalAlpha *= o;
    ctx.lineWidth = 1.9;
    ctx.stroke(y);
    ctx.restore();
  }
  const P = pose.gaze.y * 0.55 + 6 * pose.keyboardReady;
  const S = Math.sin(pose.headYaw);
  // 暹罗重点色:面罩径向渐变 + 鼻梁亮点 + 耳内重点(index:1047-1064)
  if (hasPoint(palette)) {
    ctx.save();
    ctx.clip(g);
    ctx.save();
    ctx.translate(...morph(project(0, P + 6, 17), 31, 18));
    const u = Math.max(0, Math.min(1, cy));
    ctx.scale(54 * u + (47 - 54 * u) * o, 38 * cp);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    grad.addColorStop(0, palette.point);
    grad.addColorStop(0.48, "#453126");
    grad.addColorStop(0.72, "#846b58");
    grad.addColorStop(1, "rgba(238,226,207,0)");
    ellipseFill(ctx, 0, 0, 1, 1, grad);
    const [L, B] = morph(project(0, P + 14, 24), 38, 26);
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(L - 3.1 * cp, B);
    ctx.quadraticCurveTo(L, B - 2, L + 3.1 * cp, B);
    ctx.quadraticCurveTo(L, B + 5, L - 3.1 * cp, B);
    ctx.fillStyle = "#f6e9d8";
    ctx.fill();
    ctx.restore();
    const Y = new Path2D();
    for (const A of [f, p]) {
      if (o > 0) {
        Y.moveTo(...A.outer);
        earCurve(Y, A, true);
        const V = A.side < 0;
        Y.bezierCurveTo(
          ...morph(A.point(24, -33), V ? -25 : 0, V ? -40 : -42),
          ...morph(A.point(40, -25), V ? -43 : 13, V ? -25 : -40),
          ...A.outer,
        );
        Y.closePath();
        continue;
      }
      const gt = Math.max(0, A.side * S) * (9 - 12 * pose.headPitch);
      Y.moveTo(...A.tip);
      Y.bezierCurveTo(...A.innerTip, ...A.innerBase, ...A.inner);
      Y.bezierCurveTo(...A.point(24, -33), ...A.point(40, -25 - gt), ...A.point(50, -14 - gt));
      Y.lineTo(...A.point(74, -10 - gt));
      Y.lineTo(...A.point(74, -76));
      Y.lineTo(...A.point(41, -76));
      Y.closePath();
    }
    ctx.fillStyle = palette.point;
    ctx.fill(Y);
    ctx.restore();
  }
  // 双眼 + 胡须(index:1076-1113)
  const k = new Path2D(); // 远侧(左)胡须组
  const E = new Path2D(); // 近侧(右)胡须组
  const G = morph(project(0, P + 20, 26), 26, 38); // 口鼻中心
  const Rt = s * (cy + (1.12 - cy) * o);
  const ue = s * cp;
  const U = (v: number, L: number): Pt => [
    v * (1 + (v < 0 ? 0.07 : -0.46) * o),
    L * (v > 0 ? 1 - 0.18 * o : 1) - 0.14 * v * o,
  ];
  const Xt = Math.min(1, s * 8);
  const En = Xt * Xt * (3 - 2 * Xt);
  const ce = 14;
  const fe = 36;
  const ye = 8 + 8 * s;
  const Gt = s > 0 && o > 0 ? ctx.getTransform() : undefined;
  const Rn = Gt ? (s * (fe - ce) * Gt.b) / Gt.d : 0;
  for (const v of [-1, 1] as const) {
    const L = Math.max(0, v * S);
    const B = v < 0;
    const Y = morph(project(v * 23 + pose.turn * 0.35, P, 16 - 24 * L), B ? ce : fe, B ? ye : ye - Rn);
    const A = (Math.cos(pose.headYaw + v * 0.29) / Math.cos(0.29)) * (1 - 0.12 * L);
    const gt = B ? 1.02 + 0.1 * s : 0.32;
    drawCatEye(ctx, pose, v, Y, A + (gt - A) * o, cp, palette.iris, s, o);
    if (!B && o === 1) continue;
    const V = B ? k : E;
    for (let $ = 0; $ < 3; $++) {
      const Ft = 25 + $ * 5 + 6 * pose.keyboardReady;
      const pe = -0.6 + $ * 3.4;
      const ge = morph(project(v * (29 + $ * 0.5), Ft, 31), B ? 0 : 38, 26 + $ * 5);
      const be = morph(project(v * 38, Ft + pe * 0.5 - 0.45, 40), B ? -11 : 38, 26 + $ * 5);
      const xe = morph(project(v * ($ === 1 ? 48 : 46.5), Ft + pe, 50), B ? -24 : 38, B ? 22 + $ * 8 : 26 + $ * 5);
      if (s > 0) {
        const [Ln, Bn] = U(v * ($ === 1 ? 9 : 7), $ * 2.3 - 2);
        const Ut = G[0] + Ln * Rt;
        const Kt = G[1] + Bn * ue;
        const me = ($ === 1 ? 34 : 31) * (B ? 1 - 0.15 * o : 1 - 0.78 * o);
        const ve = ($ - 1) * 7;
        V.moveTo(...wpt(ge, [Ut, Kt], En));
        V.quadraticCurveTo(
          ...wpt(be, [Ut + v * me * 0.5, Kt + ve * 0.35 - 1], s),
          ...wpt(xe, [Ut + v * me, Kt + ve], s),
        );
      } else {
        V.moveTo(...ge);
        V.quadraticCurveTo(...be, ...xe);
      }
    }
  }
  if (s > 0) {
    // 侧脸口鼻(交接渐变用;坐姿不绘制——原版正面无鼻无嘴)
    ctx.save();
    ctx.translate(...G);
    ctx.scale(Rt, ue);
    ctx.beginPath();
    ctx.moveTo(...U(-14, -2));
    ctx.quadraticCurveTo(...U(-10, -9), ...U(0, -4));
    ctx.quadraticCurveTo(...U(11, -9), ...U(14, -1));
    ctx.bezierCurveTo(...U(15, 8), ...U(6, 11), ...U(0, 4));
    ctx.bezierCurveTo(...U(-7, 12), ...U(-17, 8), ...U(-14, -2));
    ctx.fillStyle = hasPoint(palette) ? "#eedcca" : "#ded4c4";
    ctx.fill();
    ctx.strokeStyle = palette.edge;
    ctx.lineWidth = 1.8;
    ctx.stroke();
    ctx.restore();
  }
  ctx.lineWidth = 1.35;
  for (const [v, L] of [
    [E, 1 - o * o],
    [k, 1],
  ] as const) {
    if (L !== 0) {
      ctx.save();
      ctx.globalAlpha *= L;
      ctx.strokeStyle = "#676269";
      ctx.stroke(v);
      ctx.clip(g);
      ctx.strokeStyle = palette.whisker;
      ctx.stroke(v);
      ctx.restore();
    }
  }
  if (palette.tabby) {
    ctx.save();
    ctx.clip(g);
    ctx.strokeStyle = palette.stripe ?? palette.edge;
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.globalAlpha *= 0.55;
    const yawShift = Math.sin(pose.headYaw) * 18 * (1 - 0.35 * o);
    ctx.beginPath();
    ctx.moveTo(yawShift - 11, -24);
    ctx.lineTo(yawShift - 5, -14);
    ctx.lineTo(yawShift, -22);
    ctx.lineTo(yawShift + 5, -14);
    ctx.lineTo(yawShift + 11, -24);
    ctx.stroke();
    ctx.restore();
  }
  ctx.restore();
}

// ————————————————————————————— 手臂(sn:1130 / ns:1184 / rn:1225 / Ms:1953)—————————————————————————————

interface ArmGeom {
  left: Pt;
  curveLeft: Pt;
  wristLeft: Pt;
  tipLeft: Pt;
  tipRight: Pt;
  wristRight: Pt;
  curveRight: Pt;
  right: Pt;
  width: number;
  direction: Pt;
}

export function armGeom(t: Pt, e: Pt, n: Pt, s = 0, o = 0): ArmGeom {
  const i = Math.hypot(e[0] - t[0], e[1] - t[1]) || 1;
  const r = Math.hypot(n[0] - e[0], n[1] - e[1]) || 1;
  const a: Pt = [(e[0] - t[0]) / i, (e[1] - t[1]) / i];
  const l: Pt = [(n[0] - e[0]) / r, (n[1] - e[1]) / r];
  const h = 10.2 - 2.4 * o;
  const u = 15 + 7 * s;
  const d = 6.5 + 1.2 * s;
  const c: Pt = [t[0] - a[1] * u, t[1] + a[0] * u];
  const f: Pt = [t[0] + a[1] * u, t[1] - a[0] * u];
  const p: Pt = [e[0] - (a[1] + l[1]) * d, e[1] + (a[0] + l[0]) * d];
  const g: Pt = [2 * e[0] - p[0], 2 * e[1] - p[1]];
  const x: Pt = [n[0] - l[1] * h, n[1] + l[0] * h];
  const y: Pt = [n[0] + l[1] * h, n[1] - l[0] * h];
  const b: Pt = [x[0] + l[0] * 14, x[1] + l[1] * 14];
  const m: Pt = [y[0] + l[0] * 14, y[1] + l[1] * 14];
  return { left: c, curveLeft: p, wristLeft: x, tipLeft: b, tipRight: m, wristRight: y, curveRight: g, right: f, width: h, direction: l };
}

/** 臂渐变(原版 ss:1212) */
function armFill(
  ctx: CanvasRenderingContext2D,
  palette: CatPalette,
  start: Pt,
  paw: Pt,
  walk?: { amount: number; far?: boolean; top?: number; bottom?: number },
): string | CanvasGradient {
  const i = walk?.amount ?? 0;
  if (!hasPoint(palette) && (!walk?.far || i === 0)) return palette.fur;
  const far = walk?.far;
  const a = (h: number, u: number): number => h + (u - h) * i;
  const l = ctx.createLinearGradient(a(start[0], paw[0]), a(start[1], walk?.top ?? start[1]), paw[0], a(paw[1], walk?.bottom ?? paw[1]));
  if (hasPoint(palette)) {
    const h = far ? Math.max(0, (i - 0.9) * 10) : 0;
    l.addColorStop(0, mixColor(palette.fur, "#b49a81", h));
    l.addColorStop(a(0.22, 0.2), mixColor(palette.fur, "#b1987e", h));
    l.addColorStop(a(0.49, 0.57), mixColor("#d4c2ac", far ? "#ac9178" : palette.fur, i));
    l.addColorStop(a(0.76, 0.85), mixColor("#856a55", far ? "#705945" : "#b8a18a", i));
    l.addColorStop(a(0.98, 1), mixColor(palette.point, far ? "#584333" : "#79614c", i));
  } else {
    l.addColorStop(0, mixColor(palette.fur, "#211f22", i));
    l.addColorStop(1, mixColor(palette.fur, "#171619", i));
  }
  return l;
}

/** 臂描边(原版 rn:1225) */
export function strokeArm(
  ctx: CanvasRenderingContext2D,
  path: Path2D,
  start: Pt,
  control: Pt,
  paw: Pt,
  width: number,
  palette: CatPalette,
  a = 0,
  walk?: { amount: number; far?: boolean; top?: number; bottom?: number },
): void {
  const u = walk?.amount ?? 0;
  const d = 1 - u;
  const c = new Path2D();
  c.moveTo(start[0], start[1]);
  c.quadraticCurveTo(control[0], control[1], paw[0], paw[1]);
  const f = ctx.createLinearGradient(start[0], start[1], paw[0], paw[1]);
  const p = hasPoint(palette) ? "104,84,68" : "234,232,227";
  f.addColorStop(0.28, `rgba(${p},0)`);
  f.addColorStop(0.55, `rgba(${p},0.65)`);
  f.addColorStop(1, hasPoint(palette) ? palette.edge : "#eeece6");
  ctx.save();
  ctx.globalAlpha *= d * (1 - 0.83 * a);
  ctx.strokeStyle = f;
  ctx.lineWidth = 3.6;
  ctx.stroke(path);
  if (d > 0) {
    ctx.lineWidth = (width * 2 + 3.6) * d;
    ctx.stroke(c);
  }
  ctx.restore();
  ctx.fillStyle = armFill(ctx, palette, start, paw, walk);
  ctx.fill(path);
  if (d > 0) {
    ctx.strokeStyle = armFill(ctx, palette, start, paw, walk);
    ctx.lineWidth = width * 2 * d;
    ctx.stroke(c);
  }
  if (walk && u > 0) {
    const y = ctx.createLinearGradient(start[0], start[1], paw[0], paw[1]);
    const b = Math.max(0, (u - 0.83) / 0.17);
    y.addColorStop(0, palette.edge + Math.round(255 * b).toString(16).padStart(2, "0"));
    y.addColorStop(0.18 + 0.42 * d, palette.edge);
    ctx.save();
    ctx.globalAlpha *= u;
    ctx.strokeStyle = y;
    ctx.lineWidth = walk.far ? 1.7 : 1.9;
    ctx.stroke(path);
    ctx.restore();
  }
  if (a > 0) {
    for (const y of [-1, 0, 1]) {
      ellipseFill(ctx, paw[0] + y * 5.4 * a, paw[1] + (y === 0 ? 5.5 : 4) * a, a * 4.8, a * 5.1, hasPoint(palette) ? palette.point : palette.fur);
    }
  }
}

/** 臂路径 + 握持球(原版 ns:1184) */
function drawArmPath(
  ctx: CanvasRenderingContext2D,
  start: Pt,
  control: Pt,
  paw: Pt,
  grip: number,
  palette: CatPalette,
  r = 0,
  isRight = false,
): void {
  const g = armGeom(start, control, paw, grip, r);
  const b = new Path2D();
  b.moveTo(...g.left);
  b.quadraticCurveTo(...g.curveLeft, ...g.wristLeft);
  b.bezierCurveTo(...g.tipLeft, ...g.tipRight, ...g.wristRight);
  b.quadraticCurveTo(...g.curveRight, ...g.right);
  if (grip > 0) {
    const m = g.width + 2 * grip;
    const T = new Path2D();
    T.moveTo(-31, 8);
    T.bezierCurveTo(-18, 8, -13, m, -5, m);
    T.lineTo(0, m);
    T.bezierCurveTo(14, m, 14, -m, 0, -m);
    T.lineTo(-5, -m);
    T.bezierCurveTo(-13, -m, -18, -8, -31, -8);
    T.closePath();
    b.addPath(T, new DOMMatrix([g.direction[0], g.direction[1], -g.direction[1], g.direction[0], paw[0], paw[1]]));
  }
  strokeArm(ctx, b, start, control, paw, g.width, palette, 0, undefined);
  void isRight;
}

/** 肩→爪贝塞尔控制点(原版 Ms:1953):打字架肘 + 左臂握持弧 */
function armControl(pose: Pose, side: "left" | "right"): { start: Pt; control: Pt; paw: Pt; grip: number } {
  const n = shoulderOf(pose, side);
  const s = pose[side];
  const start: Pt = [n[0], n[1]];
  const paw: Pt = [s.x, s.y];
  const o = pose.keyboardReady * Math.max(0, Math.min(1, (PAW_REST[side].y - s.y) / 48));
  const i: Pt = [
    (start[0] + paw[0]) / 2 + (side === "left" ? -1 : 1) * (4 + 20 * o),
    (start[1] + paw[1]) / 2 + 9 + 27 * o,
  ];
  const r = Math.min(1, pose.mouseReach / 0.85) * Math.max(0, Math.min(1, (start[0] - paw[0] - 8) / 42));
  if (side === "right" || r === 0 || pose.pointingDevice === "trackpad") {
    return { start, control: i, paw, grip: 0 };
  }
  const a = start[0] - paw[0];
  const l = start[1] - paw[1];
  const h = Math.hypot(a, l);
  const u = 0.13 * Math.sqrt(Math.max(0, 98 * 98 - (h / 2) ** 2));
  const d: Pt = [
    (start[0] + paw[0]) / 2 + (2 * l) / h * u,
    (start[1] + paw[1]) / 2 - (2 * a) / h * u,
  ];
  return { start, control: d, paw, grip: r };
}

export function drawCatArm(ctx: CanvasRenderingContext2D, pose: Pose, side: "left" | "right", palette: CatPalette): void {
  const { start, control, paw, grip } = armControl(pose, side);
  drawArmPath(ctx, start, control, paw, grip, palette);
}

// ————————————————————————————— 对外:Back/Front 两层 —————————————————————————————

/** 背层:尾 + 身体(键盘/鼠标之下) */
export function drawSittingCatBack(ctx: CanvasRenderingContext2D, pose: Pose, palette: CatPalette): void {
  drawCatTail(ctx, pose, palette);
  drawCatBody(ctx, pose, palette);
  if (palette.tabby) {
    ctx.save();
    ctx.strokeStyle = palette.stripe ?? palette.edge;
    ctx.lineWidth = 3.2;
    ctx.lineCap = "round";
    ctx.globalAlpha *= 0.45;
    const bx = pose.trunk.x * 0.45;
    const by = pose.trunk.y * 0.45 + pose.breath * 0.6;
    for (const side of [-1, 1] as const) {
      ctx.beginPath();
      ctx.moveTo(231 + side * 40 + bx, 198 + by);
      ctx.quadraticCurveTo(231 + side * 52 + bx, 206 + by, 231 + side * 46 + bx, 214 + by);
      ctx.moveTo(231 + side * 44 + bx, 232 + by);
      ctx.quadraticCurveTo(231 + side * 56 + bx, 240 + by, 231 + side * 48 + bx, 248 + by);
      ctx.stroke();
    }
    ctx.restore();
  }
}

/** 前层:双臂 + 头(键盘/鼠标之上) */
export function drawSittingCatFront(ctx: CanvasRenderingContext2D, pose: Pose, palette: CatPalette): void {
  drawCatArm(ctx, pose, "left", palette);
  drawCatArm(ctx, pose, "right", palette);
  drawCatHead(ctx, pose, palette);
}

// 保留:供 handover 的 fs(落地臂)等使用
export { shoulderOf as catShoulder, pathFill, ellipseFill, armFill };
