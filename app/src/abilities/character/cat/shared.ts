// 坐姿猫/四足猫共用数学与命中区域 —— 逆向逐函数移植
// 来源标注:kt/oe(index:240/150)、Mt(235)、W(1117)、_e(133)、Jt(154)、Yt(177)、
// Ot/Gn/Fn/ie(291-390)、N 爪垫(952)、tn(971)、Ee(942)、ae(1121)、_ 色值混合(835)。

import type { Pose } from "../../pose/pose";
import { GLOBAL_SCALE, ANCHOR_X, ANCHOR_Y } from "../../scene/layout";
import type { EllipseRegion } from "../../../types/protocol";
import type { CatPalette } from "./palette";

export type { EllipseRegion };

export type Pt = [number, number];
export type Mapper = (x: number, y: number, mark?: boolean) => Pt;

export const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

export function smooth(t: number): number {
  return t * t * (3 - 2 * t);
}

/** 区间归一(clamp01)(原版 I,index:1263) */
export function norm(t: number, lo: number, hi: number): number {
  return Math.max(0, Math.min(1, (t - lo) / (hi - lo)));
}

/** 屏幕像素 → 世界坐标(原版 mt,index:264) */
export function screenToWorld(p: { x: number; y: number }, scale: number): { x: number; y: number } {
  const k = scale * GLOBAL_SCALE;
  return { x: (p.x - ANCHOR_X) / k + ANCHOR_X, y: (p.y - ANCHOR_Y) / k + ANCHOR_Y };
}

export function wpt(a: Pt, b: Pt, t: number): Pt {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** 十六进制色混合(原版 _,index:835) */
export function mixColor(t: string, e: string, n: number): string {
  if (n === 0 || t === e) return t;
  if (n === 1) return e;
  const s = parseInt(t.slice(1), 16);
  const o = parseInt(e.slice(1), 16);
  const ch = (r: number): number => {
    const a = (s >> r) & 255;
    const l = (o >> r) & 255;
    return Math.round(a + (l - a) * n);
  };
  return `rgb(${ch(16)},${ch(8)},${ch(0)})`;
}

/** 躯干高度权重(原版 Mt,index:235)——地面 y≥312 钉住,颈 y≤126 全量 */
export function catMt(y: number): number {
  const e = Math.max(0, Math.min(1, (312 - y) / 186));
  return e * (0.8 + 0.2 * e);
}

/** 头组位移:headLean + turn·1.35 / gaze.y·0.65(原版 kt,index:240) */
export function catKt(pose: Pose): { x: number; y: number } {
  return { x: pose.headLean.x + pose.turn * 1.35, y: pose.headLean.y + pose.gaze.y * 0.65 };
}

/** 头组滚转(原版 oe,index:150) */
export function catOe(pose: Pose): number {
  return pose.turn * 0.008 + pose.headLean.x * 35e-5;
}

/** 头空间 (h,u,d) → 局部平面投影(原版 _e,index:133) */
export interface HeadProject {
  project: (h: number, u: number, d: number) => Pt;
  contour: (h: number, u: number, d: number) => Pt;
  crownControl: Pt;
  cy: number;
  cp: number;
}

export function headProject(yaw: number, pitch: number): HeadProject {
  const n = Math.cos(yaw);
  const s = Math.sin(yaw);
  const o = Math.cos(pitch);
  const i = Math.sin(pitch);
  const r = Math.hypot(n, 0.76 * s);
  const project: (h: number, u: number, d: number) => Pt = (h, u, d) => [
    h * n + d * s,
    u * o + (d * n - h * s) * i,
  ];
  const contour: (h: number, u: number, d: number) => Pt = (h, u, d) => [
    h * r + d * s,
    u * o + (d * n - h * s) * i,
  ];
  return { project, contour, crownControl: contour(0, -38, -9), cy: n, cp: o };
}

/** 前爪垫轮廓(原版 N/Ee,index:942-955)——前后爪垫内嵌于身体轮廓 */
export interface PawPad {
  start: Pt;
  toe: Pt;
  end: Pt;
  curves: Pt[];
  marking: Pt;
}

function pad(start: Pt, c1: Pt, c2: Pt, toe: Pt, mid: Pt, end: Pt, marking: Pt): PawPad {
  const curves: Pt[] = [
    ...bezierSubdivide(start, c1, c2, toe),
    wpt(toe, mid, 2 / 3),
    wpt(end, mid, 2 / 3),
    end,
  ];
  return { start, toe, end, curves, marking };
}

/** 三次贝塞尔 → 二次链(原版 ae,index:1121) */
export function bezierSubdivide(t: Pt, e: Pt, n: Pt, s: Pt): Pt[] {
  const o = wpt(t, e, 0.5);
  const i = wpt(e, n, 0.5);
  const r = wpt(n, s, 0.5);
  const a = wpt(o, i, 0.5);
  const l = wpt(i, r, 0.5);
  return [o, a, wpt(a, l, 0.5), l, r, s];
}

export const PAW_PADS: { left: PawPad; right: PawPad } = {
  left: pad([175, 314], [169, 325], [178, 333], [188, 330], [195, 329], [194, 322], [183, 325]),
  right: pad([265, 322], [264, 332], [276, 334], [283, 327], [288, 323], [284, 315], [277, 325]),
};

/** 腹底贝塞尔段(原版 tn,index:971) */
export function bellyCurve(s: Mapper): [Pt, Pt, Pt, Pt] {
  return [s(...PAW_PADS.left.end), s(209, 326, true), s(249, 326, true), s(...PAW_PADS.right.start)];
}

/** 耳几何:头空间锚点 + earLeft/Right 剪切(原版 Jt,index:154) */
export interface EarGeom {
  side: number;
  point: (a: number, b: number) => Pt;
  outer: Pt;
  outerBase: Pt;
  outerTip: Pt;
  temple: Pt;
  inner: Pt;
  innerBase: Pt;
  innerTip: Pt;
  tip: Pt;
}

export function earGeom(project: (h: number, u: number, d: number) => Pt, e: number, n: number): EarGeom {
  const s = (a: number, l: number, h = 0): Pt => {
    const u = Math.max(0, (-36 - l) / 23) * n;
    const d = -5 - (a - 34) * 0.5 + (l + 28) * 0.22 + h;
    return project(e * a + 0.38 * u, l, d - e * 0.4 * u);
  };
  const o = s(50, -14);
  const i = project(e * 57, 2, -3);
  const r: Pt = [o[0] + (o[0] - i[0]) * 0.75, o[1] + (o[1] - i[1]) * 0.75];
  return {
    side: e,
    point: s,
    outer: o,
    outerBase: r,
    outerTip: s(47, -57),
    temple: i,
    inner: s(16, -34),
    innerBase: s(20, -36),
    innerTip: s(36, -61),
    tip: s(41, -59),
  };
}

/** 耳轮廓二次贝塞尔对(原版 bt,index:1001) */
export function earCurve(t: Path2D, e: EarGeom, n: boolean): void {
  if (n) {
    t.bezierCurveTo(...e.outerBase, ...e.outerTip, ...e.tip);
    t.bezierCurveTo(...e.innerTip, ...e.innerBase, ...e.inner);
  } else {
    t.bezierCurveTo(...e.innerBase, ...e.innerTip, ...e.tip);
    t.bezierCurveTo(...e.outerTip, ...e.outerBase, ...e.outer);
  }
}

// ————————————————————————————— 命中区域(绘制同源)—————————————————————————————

/** 头命中椭圆(原版 Ot,index:291) */
const HEAD_REGION = { x: 173, y: 84, width: 116, height: 100, kind: "ellipse" } as const;

/** 躯干命中椭圆×3(原版 Gn,index:298) */
const BODY_REGIONS: EllipseRegion[] = [
  { x: 175, y: 154, width: 111, height: 100, kind: "ellipse" },
  { x: 163, y: 193, width: 135, height: 108, kind: "ellipse" },
  { x: 162, y: 239, width: 138, height: 93, kind: "ellipse" },
];

/** 躯干椭圆随 trunk 平移(高度权重)(原版 Fn,index:318) */
function shiftRegion(t: EllipseRegion, e: { x: number; y: number }): EllipseRegion {
  const n = catMt(t.y + t.height / 2);
  return { ...t, x: t.x + e.x * n, y: t.y + e.y * n };
}

/** 耳命中椭圆(实时投影)(原版 Yt,index:177) */
export function earRegions(pose: Pose): EllipseRegion[] {
  const { project } = headProject(pose.headYaw, pose.headPitch);
  const n = catOe(pose);
  const s = Math.cos(n);
  const o = Math.sin(n);
  const rot = (p: Pt): Pt => [231 + p[0] * s - p[1] * o, 126 + pose.breath + p[0] * o + p[1] * s];
  return ([-1, 1] as const).map((r) => {
    const a = earGeom(project, r, r < 0 ? pose.earLeft : pose.earRight);
    const [l, h] = rot(a.tip);
    const [u, d] = rot(a.outer);
    const [c] = rot(a.inner);
    const f = Math.abs(u - c) + 2;
    const p = d - h + 5;
    return {
      x: (l + (u + c) / 2) / 2 - f / 2,
      y: h - 1,
      width: f,
      height: p,
      kind: "ellipse" as const,
    };
  });
}

/** 坐姿猫命中区域全集(原版 ie,index:362):头+躯干×3+耳×2+尾×3 */
export function sittingHitRegions(pose: Pose): EllipseRegion[] {
  const t = catKt(pose);
  return [
    { ...HEAD_REGION, x: HEAD_REGION.x + t.x, y: HEAD_REGION.y + t.y },
    ...BODY_REGIONS.map((i) => shiftRegion(i, pose.trunk)),
    ...earRegions(pose).map((i) => ({ ...i, x: i.x + t.x, y: i.y + t.y })),
    { x: 277, y: 279, width: 46, height: 18, kind: "ellipse" },
    { x: 311, y: 260 + pose.tail * 0.28, width: 30, height: 31, kind: "ellipse" },
    { x: 330, y: 243 + pose.tailTip * 0.38, width: 43, height: 26, kind: "ellipse" },
  ];
}

/** 肩点(原版 Ve,index:247) */
export function shoulderOf(pose: Pose, side: "left" | "right"): Pt {
  const n = catMt(211);
  return [
    (side === "left" ? 200 : 265) + pose.trunk.x * n,
    211 + (pose.trunk.y + pose.breath) * n,
  ];
}

/** 猫配色是否暹罗重点色 */
export function hasPoint(p: CatPalette): p is CatPalette & { point: string } {
  return typeof p.point === "string";
}
