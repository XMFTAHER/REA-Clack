// 交接(换猫)动画 —— 逆向逐函数移植
// 来源标注:Tt 时间线(1243)、M/q/I(1255-1265)、Le 生成器(1267)、os 控制器(1338)、
// an 姿态混合(1366)、Lt 步态(1403)、ln(1411)、lt/is/rs/as/ls 轮廓表(1436-1524)、
// qt/hn/hs/te/ds/us(1525-1541)、ot(1543)、z(1590)、ht(1634)、Be(1641)、Wt(1663)、
// nt(1669)、Ae(1680)、dn(1684)、ps(1689)、un(1694)、xt(1723)、gs(1761)、bs(1811)、
// xs(1834)、ms 命中区域(1890)、vs(1946)。
// 复刻范围:黑猫 + 暹罗猫(虎斑条纹分支按 palette.tabby 缺省裁剪)。

import { defaultPose, type Pose } from "../../pose/pose";
import { CANVAS_HEIGHT, CANVAS_WIDTH } from "../../scene/layout";
import type { Breed } from "../../../types/protocol";
import { paletteOf, type CatPalette } from "./palette";
import {
  armGeom,
  drawCatBody,
  drawCatHead,
  drawSittingCatBack,
  drawSittingCatFront,
  pawMarking,
  strokeArm,
} from "./sitting";
import {
  bellyCurve,
  bezierSubdivide,
  lerp,
  norm,
  PAW_PADS,
  screenToWorld,
  sittingHitRegions,
  smooth,
  wpt,
  type EllipseRegion,
  type Pt,
} from "./shared";

// ————————————————————————————— 时间线(Tt:1243)—————————————————————————————

export const HANDOVER_TIMELINE = {
  approachEnd: 1550,
  braceEnd: 2420,
  duelEnd: 5420,
  turnEnd: 6000,
  exitEnd: 7920,
  watchEnd: 8150,
  walkEnd: 9250,
  sitEnd: 10200,
  end: 10580,
} as const;

// ————————————————————————————— 四足行走姿态类型(Le 产物)—————————————————————————————

export interface WalkCat {
  breed: Breed;
  palette?: CatPalette;
  x: number;
  y: number;
  settlingAtKeys?: boolean;
  turningToExit?: boolean;
  stand: number;
  heading: number;
  look: number;
  pitch: number;
  tension: number;
  lean: number;
  stride: number;
  step: number;
  crouch: number;
  working: number;
}

export interface HandoverFrame {
  resident: WalkCat | null;
  visitor: WalkCat;
  leftEdge: number;
  rightEdge: number;
}

// ————————————————————————————— 姿态生成器(Le:1267)—————————————————————————————

export function handoverPoses(from: Breed, to: Breed, n: number, scale: number): HandoverFrame {
  const o = HANDOVER_TIMELINE;
  const i = smooth(norm(n, 0, o.approachEnd));
  const r = smooth(norm(n, o.approachEnd, o.braceEnd));
  const a = smooth(norm(n, o.approachEnd + 190, o.braceEnd));
  const l = smooth(norm(n, o.duelEnd + 40, o.duelEnd + 365));
  const h = smooth(norm(n, o.duelEnd + 140, o.turnEnd));
  const u = norm(n, o.turnEnd, o.exitEnd);
  const d = smooth(norm(n, o.duelEnd + 100, o.duelEnd + 680));
  const c = smooth(norm(n, o.watchEnd, o.walkEnd));
  const f = smooth(norm(n, o.walkEnd + 280, o.sitEnd));
  const p = Math.max(-52, screenToWorld({ x: 4, y: 0 }, scale).x);
  const g = Math.min(518, screenToWorld({ x: CANVAS_WIDTH - 6, y: 0 }, scale).x);
  const x = p - 140;
  const y = smooth(norm(n, o.walkEnd - 80, o.walkEnd + 420));
  const b = Math.max(0, screenToWorld({ x: 5, y: 0 }, scale).x - 4);
  const m = lerp(lerp(lerp(x, 54, i), 115 + b, r), 231, c);
  const T = norm(n, o.braceEnd, o.duelEnd);
  const w = 1.55 * smooth(norm(T, 0, 0.16)) + 0.3 * Math.sin(T * Math.PI * 4);
  const P = Math.sin(Math.PI * i) + 0.5 * Math.sin(Math.PI * r) + Math.sin(Math.PI * c);
  const S: WalkCat = {
    breed: to,
    x: m,
    y: lerp(324, 330, c),
    settlingAtKeys: y > 0,
    stand: 1 - f,
    heading: 1 - y,
    look: (0.53 + a * 0.12 + d * 0.09 - c * 0.21) * (1 - y) * (1 - f),
    pitch: -0.035 * d * (1 - c),
    tension: a * (1 - d),
    lean: w * a * (1 - d),
    stride: P,
    step: ((m - x) / 86) * 2 * Math.PI,
    crouch: smooth(norm(n, o.walkEnd + 130, o.walkEnd + 350)) * (1 - f),
    working: smooth(norm(n, o.sitEnd, o.end)),
  };
  const k = 344 + b;
  const E = u < 0.16 ? (u * u) / 0.32 : u - 0.08;
  const G = ((g + 136 - k) * E) / 0.92;
  const Rt: WalkCat = {
    breed: from,
    x: lerp(231, k, r) + G,
    y: lerp(330, 324, r),
    stand: r,
    turningToExit: h > 0 && h < 1,
    heading: lerp(-1, 1, h),
    look: lerp(-0.53 - 0.12 * a, 0.6, l) * smooth(norm(n, 470, o.approachEnd)),
    pitch: 0,
    tension: a * (1 - l),
    lean: w * a * (1 - l),
    stride: 0.75 * Math.sin(Math.PI * r) + 0.38 * Math.sin(Math.PI * h) + smooth(norm(u, 0, 0.16)),
    step: r * Math.PI * 2.5 + h * Math.PI + (G / 118) * 2 * Math.PI,
    crouch: Math.sin(Math.PI * r) + 0.22 * Math.sin(Math.PI * h),
    working: 1 - smooth(norm(n, 540, o.approachEnd)),
  };
  return {
    resident: n < o.exitEnd ? Rt : null,
    visitor: S,
    leftEdge: p,
    rightEdge: g,
  };
}

// ————————————————————————————— 控制器(os:1338)—————————————————————————————

export class CatHandover {
  chosen: Breed = "black";
  play: { from: Breed; to: Breed; start: number } | undefined;
  get playing(): boolean {
    return this.play !== undefined;
  }
  get duelStart(): number | null {
    return this.play ? this.play.start + HANDOVER_TIMELINE.braceEnd : null;
  }
  select(e: Breed, n: number, s: boolean): void {
    const o = this.chosen;
    this.chosen = e;
    if (s) {
      if (o && o !== e && !this.play) this.play = { from: o, to: e, start: n };
    } else {
      this.play = undefined;
    }
  }
  /** 调试:冻结到指定时刻(验收对照 handover.gif 用) */
  debugFrame(from: Breed, to: Breed, t: number, scale: number): HandoverFrame {
    return handoverPoses(from, to, t, scale);
  }
  frame(e: number, n: number): HandoverFrame | null {
    const s = this.play;
    if (!s) return null;
    if (e - s.start < HANDOVER_TIMELINE.end) return handoverPoses(s.from, s.to, e - s.start, n);
    this.play = undefined;
    if (this.chosen && this.chosen !== s.to) {
      this.play = { from: s.to, to: this.chosen, start: e };
      return handoverPoses(s.to, this.chosen, 0, n);
    }
    return null;
  }
}

// ————————————————————————————— 姿态混合(an:1366)—————————————————————————————

const restPose: Pose = defaultPose();

export function blendToEngine(t: WalkCat, e: Pose): Pose {
  const n = t.working;
  if (n === 1) return e;
  const s = (o: { x: number; y: number }, i: { x: number; y: number }) => ({
    x: lerp(o.x, i.x, n),
    y: lerp(o.y, i.y, n),
  });
  return {
    ...e,
    headYaw: lerp(t.look, e.headYaw, n),
    headPitch: lerp(t.pitch, e.headPitch, n),
    gaze: s({ x: t.look * 9, y: t.pitch * 12 }, e.gaze),
    turn: e.turn * n,
    headLean: s(restPose.headLean, e.headLean),
    trunk: s(restPose.trunk, e.trunk),
    left: { ...e.left, ...s({ x: 209, y: 322 }, e.left) },
    right: { ...e.right, ...s({ x: 250, y: 323 }, e.right) },
    closed: e.closed * n,
    breath: e.breath * n,
    tail: e.tail * n,
    tailTip: e.tailTip * n,
    earLeft: e.earLeft * n,
    earRight: e.earRight * n,
    keyboardReady: e.keyboardReady * n,
    mouseReach: e.mouseReach * n,
  };
}

// ————————————————————————————— 步态(Lt:1403)—————————————————————————————

function gait(t: WalkCat, e: boolean, n: boolean): { x: number; y: number } {
  const s = t.step + (n ? 0 : Math.PI) + (e ? 0 : Math.PI);
  return { x: t.stride * 24 * Math.sin(s), y: -t.stride * 19 * Math.max(0, Math.cos(s)) };
}

// ————————————————————————————— 行走参数与落地几何(ln:1411/fs/ys/cs)—————————————————————————————

interface WalkFrame {
  bob: number;
  headX: number;
  headY: number;
  profile: number;
  nod: number;
  landingArms?: { contour: Pt[]; width: number }[];
  landingBelly?: Pt[];
  fore: { x: number; y: number };
  hind: { x: number; y: number };
  farFore: { x: number; y: number };
  farHind: { x: number; y: number };
}

interface LandingArm {
  start: Pt;
  control: Pt;
  end: Pt;
  toe: Pt;
}

/** 行走变换(原版 ot:1543) */
function walkPoint(t: WalkCat, e: number, n: number, s = false): Pt {
  const o = t.stand;
  const i = s ? 12 * Math.max(0, 1 - (e / 37) ** 2) : 0;
  if (t.turningToExit) {
    const l = s ? 32 * Math.max(0, 1 - (e / 45) ** 2) : 0;
    return [e * 0.9, n * 0.67 - l];
  }
  const r = Math.max(0, Math.min(1, (-n - 16) / 60));
  const a = Math.min(1, Math.max(0, (Math.abs(e) - 30) / 30)) * Math.max(0, 1 - Math.abs(n + 65) / 65);
  return [
    e * (1 - 0.09 * o * r),
    n + o * (Math.max(0, Math.min(1, (-n - 16) / 166)) * (12 * t.crouch - 7) - 15 * a * r - i),
  ];
}

/** 臂轮廓链(原版 on:1166)——contour[6] 为 toe 基准 */
function armContour(t: Pt, e: Pt, n: Pt): { contour: Pt[]; width: number } {
  const g = armGeom(t, e, n);
  return {
    contour: [
      g.left,
      wpt(g.left, g.curveLeft, 2 / 3),
      wpt(g.wristLeft, g.curveLeft, 2 / 3),
      g.wristLeft,
      ...bezierSubdivide(g.wristLeft, g.tipLeft, g.tipRight, g.wristRight),
      wpt(g.wristRight, g.curveRight, 2 / 3),
      wpt(g.right, g.curveRight, 2 / 3),
      g.right,
    ],
    width: g.width,
  };
}

/** 落地臂静态表(原版 fs:1566)——静止姿态肩点/爪位与爪垫连线 */
const LANDING_ARMS: LandingArm[] = (["left", "right"] as const).map((side) => {
  const e = { x: side === "left" ? 200 : 265, y: 211 }; // Ve(restPose) = 静止肩点(trunk=0)
  const n = side === "left" ? { x: 209, y: 322 } : { x: 250, y: 323 };
  const s: Pt = [e.x - 231, e.y - 330];
  const o: Pt = [n.x - 231, n.y - 330];
  const i: Pt = [(s[0] + o[0]) / 2 + (side === "left" ? -4 : 4), (s[1] + o[1]) / 2 + 9];
  const r = armContour(s, i, o);
  return { start: s, control: i, end: o, toe: r.contour[6]! };
});

/** 落地臂变换(原版 ys:1581) */
function landingArm(t: WalkCat, e: LandingArm): { contour: Pt[]; width: number } {
  const n = (r: Pt): Pt => walkPoint(t, r[0], r[1]);
  const s = armContour(n(e.start), n(e.control), n(e.end));
  const o = e.toe[0] - s.contour[6]![0];
  const i = e.toe[1] - s.contour[6]![1];
  for (const r of s.contour) {
    r[0] += o;
    r[1] += i;
  }
  return s;
}

/** 落地腹线(原版 cs:1562)——6 点贝塞尔细分 */
function landingBelly(t: WalkCat): Pt[] {
  const e = bellyCurve((n, s, o) => walkPoint(t, n - 231, s - 330, o));
  return bezierSubdivide(e[0]!, e[1]!, e[2]!, e[3]!);
}

function walkFrame(t: WalkCat): WalkFrame {
  const e = t.stand;
  const n = -2.4 * t.stride * Math.sin(t.step) ** 2;
  const s = 12 * t.crouch + n;
  const o = e * t.heading * (69 + t.lean);
  const i = lerp(-147, -111, t.tension);
  const r = t.settlingAtKeys ? -211 : -134;
  const a = lerp(-204, lerp(r, i, Math.abs(t.heading)), e) + s;
  const l = e * Math.min(1, Math.abs(t.look) / 0.49);
  const h = !!t.settlingAtKeys; // 虎斑分支未移植
  const u = 0.035 * t.tension + 0.56 * t.pitch;
  return {
    bob: s,
    headX: o,
    headY: a,
    profile: l,
    nod: u,
    landingArms: h ? LANDING_ARMS.map((d) => landingArm(t, d)) : undefined,
    landingBelly: h ? landingBelly(t) : undefined,
    fore: gait(t, true, true),
    hind: gait(t, false, true),
    farFore: gait(t, true, false),
    farHind: gait(t, false, false),
  };
}

// ————————————————————————————— 轮廓表(lt/is/rs/as/ls/hs/te/ds/us:1436-1541)—————————————————————————————

type Anchor = number[];

const CONTOUR_SEATED: Anchor[] = [
  [40, -182],
  [34, -207, -34, -193, -43, -166],
  [-52, -139, -61, -115, -68, -76],
  [-72, -57, -70, -36, -56, -16],
  [-61, -11, -60, -4, -55, -1],
  [-52, 3, -47, 3, -43, 0],
  [-40, 0, -37, -3, -37, -8],
  [-36, -8, -34, -7, -33, -7],
  [-32, -7, -30, -7, -29, -8],
  [-29, -8, -29, -8, -29, -7],
  [-29, -1, -25, 3, -19, 3],
  [-13, 3, -9, 0, -9, -7],
  [26, -15, 73, -62, 63, -101],
  [54, -127, 46, -157, 40, -182],
];
const CONTOUR_WALKING: Anchor[] = [
  [51, -159],
  [21, -143, -1, -170, -39, -161],
  [-69, -156, -84, -128, -83, -100],
  [-82, -71, -92, -54, -90, -18],
  [-91, -12, -95, -2, -85, 0],
  [-80, 1, -73, 1, -68, 0],
  [-62, -1, -63, -11, -69, -15],
  [-67, -38, -44, -58, -25, -83],
  [-11, -77, 10, -73, 18, -76],
  [15, -56, 23, -31, 25, -13],
  [21, 0, 29, 2, 40, 1],
  [50, 2, 55, -7, 46, -15],
  [48, -34, 65, -65, 75, -84],
  [106, -96, 89, -139, 51, -159],
];
const CONTOUR_BRACED: Anchor[] = [
  [55, -148],
  [27, -182, 6, -197, -22, -190],
  [-57, -189, -82, -160, -90, -120],
  [-94, -95, -90, -59, -96, -16],
  [-99, -11, -101, -2, -91, 0],
  [-84, 1, -78, 1, -73, 0],
  [-66, -2, -69, -13, -76, -16],
  [-72, -42, -54, -68, -35, -83],
  [-18, -84, 0, -75, 12, -68],
  [22, -47, 32, -27, 36, -14],
  [34, -2, 42, 2, 52, 0],
  [64, 2, 70, -10, 58, -17],
  [53, -32, 44, -51, 46, -67],
  [100, -49, 96, -115, 55, -148],
];
const ANCHOR_IS: Anchor[] = [
  [26, -135],
  [9, -148, -9, -146, -28, -136],
  [-47, -126, -57, -90, -52, -61],
  [-50, -44, -45, -23, -44, -13],
  [-48, -6, -46, 0, -39, 1],
  [-34, 2, -29, 2, -24, 0],
  [-17, -3, -19, -10, -24, -13],
  [-25, -25, -27, -33, -25, -39],
  [-23, -43, -17, -46, -19, -51],
  [-21, -37, -23, -20, -25, -13],
  [-29, -5, -27, 1, -18, 1],
  [-11, 2, -6, 0, -7, -10],
  [16, -18, 44, -58, 46, -83],
  [45, -108, 41, -124, 26, -135],
];
const ANCHOR_RS: Anchor[] = [
  [-67, -156, -64, -142, -64, -122],
  [-62, -91, -59, -48, -59, -15],
  [-62, -10, -62, -1, -55, 0],
  [-50, 1, -42, 1, -38, 0],
  [-32, -2, -34, -12, -40, -15],
  [-41, -47, -39, -88, -34, -119],
];
const ANCHOR_AS: Anchor[] = [
  [22, -116, 25, -110, 26, -101],
  [30, -79, 34, -30, 34, -9],
  [32, -3, 35, 2, 41, 2],
  [48, 3, 54, 1, 55, -4],
  [56, -9, 55, -13, 53, -15],
  [68, -36, 73, -70, 63, -101],
];
const ANCHOR_LS: Anchor[] = [
  [20, -117, 20, -119, 19, -119],
  [15, -84, 9, -36, 9, -7],
  [9, -1, 13, 3, 19, 3],
  [25, 3, 29, 0, 29, -7],
  [29, -39, 46, -85, 49, -119],
];

const qt = ([t, e]: [number, number]): [number, number] => [t - 231, e - 330];

/** 爪垫曲线 9 点 → 3 锚点(原版 hn:1527) */
function padAnchors(curves: Pt[]): Anchor[] {
  const out: Anchor[] = [];
  for (let i = 0; i < curves.length; i += 3) {
    out.push(curves.slice(i, i + 3).flatMap((p) => qt(p)));
  }
  return out;
}

const ANCHOR_HS: Anchor[] = [
  [40, -182],
  [28, -200, -36, -208, -41, -182],
  [-46, -147, -62, -114, -68, -76],
  [-73, -53, -70, -28, ...qt(PAW_PADS.left.start)],
  ...padAnchors(PAW_PADS.left.curves),
];
const ANCHOR_TE: number[] = [73, -35, 73, -70, 63, -101];
const ANCHOR_DS: number[] = [57, -121, 46, -154, 40, -182];
const ANCHOR_US: Anchor[] = [
  [28, -89, 28, -82, 26, -76],
  [31, -56, 35, -24, ...qt(PAW_PADS.right.start)],
  ...padAnchors(PAW_PADS.right.curves),
  [57, -31, 56, -56, 48, -77],
];

// ————————————————————————————— z 插值(z:1590)—————————————————————————————

function contourPoint(
  t: WalkCat,
  e: WalkFrame,
  n: number,
  s: number,
  o = false,
  i = false,
): Pt {
  const r = t.stand;
  const a = Math.abs(t.heading);
  const l = CONTOUR_SEATED[n]!;
  const h = CONTOUR_WALKING[n]!;
  const u = CONTOUR_BRACED[n]!;
  const d = ANCHOR_IS[n]!;
  const c = o && n >= 2 && n <= 7;
  const f = c ? ANCHOR_RS[n - 2]! : u;
  let p = lerp(h[s]!, f[s]!, t.tension);
  let g = lerp(h[s + 1]!, f[s + 1]!, t.tension);
  const x = g;
  const y = n >= 8;
  const b = o ? (y ? e.farFore : e.farHind) : y ? e.fore : e.hind;
  const m = Math.max(0, Math.min(1, (x + 82) / 69));
  p += b.x * m;
  g += b.y * m;
  if (o) {
    p += (y ? 17 : 35) * (0.2 + 0.8 * m) * (c ? 1 - t.tension : 1);
    g -= 8 * m;
  }
  g += (1 - m) * e.bob;
  if (e.landingArms) {
    const k = y && (o || i || (n >= 9 && n <= 11));
    let E: number[] | undefined;
    if (k) {
      const G = n === 8 ? 0 : 1 + (n - 9) * 3 + s / 2;
      E = e.landingArms[o ? 1 : 0]!.contour[G]!;
    } else if (!o && (n === 7 || n === 8)) {
      E = e.landingBelly![(n - 7) * 3 + s / 2]!;
    } else {
      const G: number[] = o
        ? ANCHOR_US[n - 2]!
        : n === 12
          ? ANCHOR_TE
          : n === 13
            ? ANCHOR_DS
            : ANCHOR_HS[n]!;
      E = walkPoint(t, G[s]!, G[s + 1]!);
    }
    return [lerp(E[0]!, p, a), lerp(E[1]!, g, a)];
  }
  let T = l[s]!;
  let w = l[s + 1]!;
  let P = d[s]!;
  let S = d[s + 1]!;
  if (o && !y) {
    const k = ANCHOR_AS[n - 2] ?? ANCHOR_AS[0]!;
    T = k[s]!;
    w = k[s + 1]!;
    P += 64 + 16 * m;
    S -= 6 * m;
  } else if (y && (o || i)) {
    const k = ANCHOR_LS[n - 8] ?? ANCHOR_LS[0]!;
    w = k[s + 1]!;
    const E = Math.max(0, Math.min(1, (-w - 16) / 100));
    T = k[s]! - (o ? 0 : 38 + 26 * E);
    P += T - l[s]!;
    S += w - l[s + 1]!;
    if (o) S -= 4 * m;
  }
  return [lerp(T, lerp(P, p, a), r), lerp(w, lerp(S + (1 - m) * e.bob, g, a), r)];
}

/** 前后腿锚点对(ht:1634) */
function legAnchors(t: WalkCat, e: WalkFrame, n = false): { fore: Pt; hind: Pt } {
  return { fore: contourPoint(t, e, 10, 4, n), hind: contourPoint(t, e, 5, 4, n) };
}

/** 身体闭合轮廓路径(Be:1641) */
function bodyPath(t: WalkCat, e: WalkFrame, n = false): Path2D {
  const s = new Path2D();
  s.moveTo(...contourPoint(t, e, 0, 0));
  for (let o = 1; o < CONTOUR_SEATED.length; o++) {
    if (n && o === 3) {
      const i = contourPoint(t, e, 2, 4);
      const r = contourPoint(t, e, 7, 4);
      s.quadraticCurveTo(i[0], r[1], ...r);
      o = 7;
      continue;
    }
    if (n && o === 9) {
      const i = contourPoint(t, e, 8, 4);
      const r = contourPoint(t, e, 12, 4);
      const a = 18 * t.stand * Math.abs(t.heading);
      s.bezierCurveTo(i[0], i[1] - a, r[0], r[1] - a, ...r);
      o = 12;
      continue;
    }
    s.bezierCurveTo(...contourPoint(t, e, o, 0), ...contourPoint(t, e, o, 2), ...contourPoint(t, e, o, 4));
  }
  s.closePath();
  return s;
}

/** 体色渐变(Wt:1663,非虎斑) */
function bodyFill(
  ctx: CanvasRenderingContext2D,
  palette: CatPalette,
  topY: number,
  bottomY: number,
  far: boolean,
): string | CanvasGradient {
  const i = ctx.createLinearGradient(0, topY, 0, Math.max(topY + 1, bottomY));
  if (palette.point) {
    i.addColorStop(0, far ? "#b49a81" : palette.fur);
    i.addColorStop(0.57, far ? "#ac9178" : palette.fur);
    i.addColorStop(0.85, far ? "#705945" : "#b8a18a");
    i.addColorStop(1, far ? "#584333" : "#79614c");
  } else {
    i.addColorStop(0, far ? "#211f22" : palette.fur);
    i.addColorStop(1, far ? "#171619" : palette.fur);
  }
  return i;
}

/** 腿路径(nt:1669) */
function legPath(t: WalkCat, e: WalkFrame, n: boolean, s: boolean): Path2D {
  const o = n ? 9 : 3;
  const i = n ? 12 : 7;
  const r = (h: number, u: number): Pt => contourPoint(t, e, h, u, s, n);
  const a = new Path2D();
  const l = r(o - 1, 4);
  a.moveTo(...l);
  for (let h = o; h <= i; h++) a.bezierCurveTo(...r(h, 0), ...r(h, 2), ...r(h, 4));
  a.quadraticCurveTo(l[0], Math.min(l[1] - 5, -98), ...l);
  a.closePath();
  return a;
}

/** 远体色填充(Ae:1680) */
function fillFar(ctx: CanvasRenderingContext2D, path: Path2D, palette: CatPalette, bottomY: number): void {
  ctx.fillStyle = bodyFill(ctx, palette, -137, bottomY, true);
  ctx.fill(path);
  ctx.strokeStyle = palette.edge;
  ctx.lineWidth = 1.7;
  ctx.stroke(path);
}

/** 四足腿曲线点(un:1694) */
const LEG_CURVE_BASE: [number, number][] = [
  [-67, -112],
  [-91, -131],
  [-102, -162],
  [-99, -193],
  [-98, -215],
  [-86, -234],
  [-70, -239],
];
const LEG_CURVE_TOP: [number, number][] = [
  [51, -42],
  [73, -41],
  [83, -33],
  [94, -51],
  [104, -68],
  [112, -78],
  [132, -78],
];
function legCurve(t: WalkCat, e: WalkFrame): Pt[] {
  return LEG_CURVE_TOP.map(([o, i], r): Pt => {
    const a = r / 6;
    const l = Math.abs(t.heading);
    const h = t.heading < 0 ? -1 : 1;
    const u = LEG_CURVE_BASE[r]![1] + (1 - t.tension) * 21 * a;
    const d = a * 4 * t.stride * Math.sin(t.step - a);
    const c = lerp(o * h, LEG_CURVE_BASE[r]![0]!, l);
    return [lerp(o * h, c, t.stand), lerp(i, lerp(i, u, l) + d + e.bob, t.stand)];
  });
}

/** 四足腿描边(ps:1689) */
function strokeLeg(ctx: CanvasRenderingContext2D, t: WalkCat, palette: CatPalette, e: WalkFrame): void {
  const o = legCurve(t, e);
  ctx.beginPath();
  ctx.moveTo(...o[0]!);
  ctx.bezierCurveTo(...o[1]!, ...o[2]!, ...o[3]!);
  ctx.bezierCurveTo(...o[4]!, ...o[5]!, ...o[6]!);
  ctx.strokeStyle = palette.edge;
  ctx.lineWidth = lerp(18.5, 22, t.stand);
  ctx.stroke();
  ctx.strokeStyle = palette.point ?? palette.fur;
  ctx.lineWidth = lerp(17, 20, t.stand);
  ctx.stroke();
}

/** 行走前臂(xt:1723) */
function drawWalkArm(
  ctx: CanvasRenderingContext2D,
  t: WalkCat,
  e: WalkFrame,
  palette: CatPalette,
  o: boolean,
): void {
  const a = (y: number, b: number): Pt => contourPoint(t, e, y, b, o, true);
  const l = new Path2D();
  const h = a(8, 4);
  l.moveTo(...h);
  for (let y = 9; y <= 12; y++) l.bezierCurveTo(...a(y, 0), ...a(y, 2), ...a(y, 4));
  const mid = (y: Pt, b: Pt): Pt => [(y[0] + b[0]) / 2, (y[1] + b[1]) / 2];
  const d = mid(h, a(12, 4));
  const c = mid(a(9, 4), a(11, 4));
  const f = mid(a(9, 0), a(12, 2));
  const p: Pt = [1.5 * f[0] - 0.5 * d[0], 1.5 * f[1] - 0.5 * d[1]];
  const g = Math.round(Math.abs(t.heading) * 255) / 255;
  const x =
    g > 0
      ? {
          amount: g,
          far: o,
          top: o ? -137 : -148 + e.bob,
          bottom: a(10, 4)[1],
        }
      : undefined;
  strokeArm(ctx, l, d, p, c, 0, palette, 0, x);
}

/** 站立体(xs:1834,非虎斑) */
function standingBody(ctx: CanvasRenderingContext2D, t: WalkCat, e: WalkFrame, palette: CatPalette): Path2D {
  const o = legPath(t, e, true, true);
  const i = legAnchors(t, e, true);
  fillFar(ctx, legPath(t, e, false, true), palette, i.hind[1]);
  fillFar(ctx, o, palette, i.fore[1]);
  const r = bodyPath(t, e);
  const a = t.stand * Math.abs(t.heading);
  const l = Math.max(0, 1 - a / 0.7);
  ctx.fillStyle = palette.fur;
  ctx.fill(r);
  if (t.stand > 0) {
    ctx.save();
    ctx.clip(r);
    const h = contourPoint(t, e, 8, 2)[0];
    for (const u of [false, true]) {
      const d = contourPoint(t, e, u ? 10 : 5, 4);
      ctx.fillStyle = bodyFill(ctx, palette, lerp(-17, -148 + e.bob, t.stand), d[1], false);
      if (u) ctx.fillRect(h, -300, 320, 410);
      else ctx.fillRect(-300, -300, h + 300, 410);
    }
    ctx.restore();
  }
  ctx.strokeStyle = palette.edge;
  ctx.lineWidth = lerp(1, 1.9, t.stand);
  ctx.stroke(r);
  if (t.tension * t.stand > 0.03) {
    // 对峙前倾时的撇嘴
    const h = contourPoint(t, e, 1, 4);
    const u = t.tension * t.stand;
    ctx.save();
    ctx.translate(h[0], h[1]);
    ctx.scale(u, u);
    const d = new Path2D();
    d.moveTo(-14, 4);
    d.quadraticCurveTo(-8, 0, -3, 0);
    d.lineTo(-8, -3);
    d.quadraticCurveTo(0, -3, 5, 0);
    d.lineTo(1, -4);
    d.quadraticCurveTo(10, -2, 17, 4);
    const c = new Path2D(d);
    c.lineTo(16, 7);
    c.lineTo(-14, 7);
    ctx.fillStyle = palette.fur;
    ctx.fill(c);
    ctx.strokeStyle = palette.edge;
    ctx.lineWidth = 1.4;
    ctx.stroke(d);
    ctx.restore();
  }
  if (l > 0) {
    ctx.save();
    ctx.globalAlpha *= l * l * (3 - 2 * l);
    for (const h of [true, false]) {
      if (!h) ctx.clip(r);
      const u = h ? o : legPath(t, e, true, false);
      const d = legAnchors(t, e, h).fore;
      const c = ctx.createLinearGradient(0, -118, 0, d[1]);
      c.addColorStop(0.22, palette.fur);
      c.addColorStop(0.76, palette.point ? "#856a55" : palette.fur);
      c.addColorStop(1, palette.point ?? palette.fur);
      ctx.fillStyle = c;
      ctx.fill(u);
      const f = ctx.createLinearGradient(0, -118, 0, d[1]);
      f.addColorStop(0.28, "transparent");
      f.addColorStop(1, palette.point ? palette.edge : "#eeece6");
      ctx.strokeStyle = f;
      ctx.lineWidth = 1.7;
      ctx.stroke(u);
    }
    ctx.restore();
  }
  return r;
}

/** 形变体(gs:1761,非虎斑) */
function morphingBody(ctx: CanvasRenderingContext2D, t: WalkCat, e: WalkFrame, palette: CatPalette): Path2D {
  const o = Math.abs(t.heading);
  const i = 1 - o;
  if (o === 0) {
    ctx.save();
    ctx.translate(-231, -330);
    drawCatBody(ctx, restPose, palette, (P, S, k = false) => {
      const [E, G] = walkPoint(t, P - 231, S - 330, k);
      return [231 + E, 330 + G];
    });
    ctx.restore();
    drawWalkArm(ctx, t, e, palette, true);
    drawWalkArm(ctx, t, e, palette, false);
    return new Path2D();
  }
  const r = (w: number, P: number): Pt => contourPoint(t, e, w, P);
  const a = new Path2D();
  a.moveTo(...r(0, 0));
  for (let w = 1; w <= 8; w++) a.bezierCurveTo(...r(w, 0), ...r(w, 2), ...r(w, 4));
  const l = new Path2D(a);
  const re = qt(PAW_PADS.right.end);
  const h = walkPoint(t, re[0], re[1]);
  const u = CONTOUR_WALKING[8]!;
  const d = CONTOUR_WALKING[12]!;
  const c: Pt = [lerp(h[0], u[4]!, o), lerp(h[1], u[5]! + e.bob, o)];
  a.lineTo(...c);
  const f = (w: number, P: number): Pt => {
    const S = walkPoint(t, ANCHOR_TE[w]!, ANCHOR_TE[w + 1]!);
    return [lerp(S[0], lerp(u[4]!, d[4]!, P), o), lerp(S[1], lerp(u[5]!, d[5]!, P) + e.bob, o)];
  };
  const p = f(0, 1 / 3);
  const g = f(2, 2 / 3);
  const x = new Path2D();
  x.moveTo(...c);
  x.bezierCurveTo(...p, ...g, ...r(12, 4));
  a.bezierCurveTo(...p, ...g, ...r(12, 4));
  l.moveTo(...r(12, 4));
  for (const w of [a, l]) w.bezierCurveTo(...r(13, 0), ...r(13, 2), ...r(13, 4));
  a.closePath();
  const y = legPath(t, e, false, true);
  const b = legAnchors(t, e);
  const m = legAnchors(t, e, true);
  ctx.strokeStyle = palette.edge;
  ctx.lineWidth = lerp(1, 1.9, o);
  ctx.fillStyle = palette.fur;
  ctx.fill(y);
  ctx.save();
  ctx.globalAlpha *= o;
  ctx.fillStyle = bodyFill(ctx, palette, -137, m.hind[1], true);
  ctx.fill(y);
  ctx.restore();
  ctx.stroke(y);
  const T = Math.min(1, i / 0.5);
  if (T < 1) {
    ctx.save();
    drawWalkArm(ctx, t, e, palette, true);
    ctx.restore();
  }
  ctx.fillStyle = palette.fur;
  ctx.fill(a);
  ctx.save();
  ctx.globalAlpha *= o;
  ctx.fillStyle = bodyFill(ctx, palette, -148 + e.bob, b.hind[1], false);
  ctx.fill(a);
  ctx.restore();
  ctx.stroke(l);
  ctx.save();
  ctx.globalAlpha *= i;
  ctx.stroke(x);
  ctx.restore();
  if (palette.point && i > 0) {
    const w = new Path2D(a);
    w.addPath(y);
    ctx.save();
    ctx.clip(w);
    ctx.globalAlpha *= i;
    for (const [P, S] of [
      [PAW_PADS.left, b.hind],
      [PAW_PADS.right, m.hind],
    ] as const) {
      const k = P.toe;
      pawMarking(ctx, palette, S[0] + (P.marking[0] - k[0]), S[1] + (P.marking[1] - k[1]));
    }
    ctx.restore();
  }
  ctx.save();
  if (T < 1) {
    ctx.clip(a);
    ctx.globalAlpha *= T * T * (3 - 2 * T);
  }
  drawWalkArm(ctx, t, e, palette, true);
  ctx.restore();
  drawWalkArm(ctx, t, e, palette, false);
  return a;
}

/** 四足猫合成(bs:1811) */
export function drawWalkingCat(ctx: CanvasRenderingContext2D, e: WalkCat): void {
  const n = walkFrame(e);
  const s = e.palette ?? paletteOf(e.breed);
  const o = e.heading < 0 ? -1 : 1;
  ctx.save();
  ctx.translate(e.x, e.y);
  ctx.scale(o, 1);
  strokeLeg(ctx, e, s, n);
  const i = n.landingArms ? morphingBody(ctx, e, n, s) : standingBody(ctx, e, n, s);
  if (s.tabby) {
    ctx.save();
    ctx.clip(i);
    ctx.strokeStyle = s.stripe ?? s.edge;
    ctx.lineWidth = 3;
    ctx.lineCap = "round";
    ctx.globalAlpha *= 0.42;
    for (const sx of [-26, -6, 14]) {
      ctx.beginPath();
      ctx.moveTo(sx, -112);
      ctx.quadraticCurveTo(sx + 5, -96, sx + 1, -80);
      ctx.stroke();
    }
    ctx.restore();
  }
  const r = { path: i, transform: ctx.getTransform() };
  ctx.translate(o * n.headX, n.headY);
  const a = (e.look < 0 ? -1 : 1) * o;
  ctx.scale(a, 1);
  ctx.rotate(n.nod);
  ctx.translate(-231, -126);
  drawCatHead(
    ctx,
    {
      ...restPose,
      headYaw: Math.abs(e.look),
      headPitch: e.pitch,
      gaze: { x: Math.abs(e.look) * 10, y: e.pitch * 10 },
    },
    s,
    e.tension,
    n.profile,
    r,
  );
  ctx.restore();
}

// ————————————————————————————— 交接命中区域(ms:1890)—————————————————————————————

export function handoverHitRegions(J: HandoverFrame, pose: Pose): EllipseRegion[] {
  const n: EllipseRegion[] = [];
  for (const s of [J.resident, J.visitor]) {
    if (!s) continue;
    if (s.stand === 0) {
      const f = blendToEngine(s, pose);
      n.push(...sittingHitRegions(f));
      continue;
    }
    const o = walkFrame(s);
    const i = s.heading < 0 ? -1 : 1;
    const r = (f: number, p: number, g: number, x: number): void => {
      const y = Math.max(J.leftEdge, s.x + i * f - g);
      const b = Math.min(J.rightEdge, s.x + i * f + g);
      if (b > y) n.push({ kind: "ellipse", x: y, y: s.y + p - x, width: b - y, height: 2 * x });
    };
    r(i * o.headX, o.headY, 48, 44);
    const a = Math.sign(s.look) * i;
    for (const f of [-1, 1]) {
      r(i * o.headX + lerp(f * 36, f < 0 ? -34 : 6, o.profile) * a, o.headY - 44, 12, 17);
    }
    const l = contourPoint(s, o, 1, 4);
    const h = contourPoint(s, o, 2, 4);
    const u = contourPoint(s, o, 8, 4);
    r((h[0] + u[0] + 26) / 2, (l[1] + u[1]) / 2, Math.max(35, (u[0] + 35 - h[0]) / 2), (u[1] - l[1]) / 2 + 3);
    const d = contourPoint(s, o, 12, 4);
    r((u[0] + d[0]) / 2, (l[1] + d[1]) / 2 + 10, 32, 44);
    for (const [f, p] of [
      [3, 5],
      [9, 10],
    ] as const) {
      const g = contourPoint(s, o, f - 1, 4, false, !!o.landingArms && p === 10);
      const x = contourPoint(s, o, p, 4);
      r((g[0] + x[0]) / 2, (g[1] + x[1]) / 2, 15, Math.abs(x[1] - g[1]) / 2 + 5);
      r(x[0], x[1] - 4, 13, 8);
    }
    for (const f of [false, true]) {
      const p = legAnchors(s, o, true);
      const g = f ? p.fore : p.hind;
      r(g[0], g[1] - 4, 12, 10);
    }
    const c = legCurve(s, o);
    for (const f of [0, 3]) {
      for (let p = 1; p <= 4; p++) {
        const g = p / 4;
        const x = 1 - g;
        const y = (b: number): number => {
          const p0 = c[f]!;
          const p1 = c[f + 1]!;
          const p2 = c[f + 2]!;
          const p3 = c[f + 3]!;
          return x ** 3 * p0[b]! + 3 * x * x * g * p1[b]! + 3 * x * g * g * p2[b]! + g ** 3 * p3[b]!;
        };
        r(y(0), y(1), 10, 10);
      }
    }
  }
  return n;
}

// ————————————————————————————— 场景渲染(交接分支,原 Ts.draw 2000-2018)—————————————————————————————

function groundShadow(ctx: CanvasRenderingContext2D, x: number, y: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(75, 6);
  const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
  grad.addColorStop(0, "rgba(25,23,27,0.23)");
  grad.addColorStop(1, "rgba(25,23,27,0)");
  ctx.beginPath();
  ctx.ellipse(0, 0, 1, 1, 0, 0, Math.PI * 2);
  ctx.fillStyle = grad;
  ctx.fill();
  ctx.restore();
}

/** 背层:双猫阴影 + 剪裁 + 交接受体/离场猫(体+坐姿尾身) */
export function drawHandoverBack(
  ctx: CanvasRenderingContext2D,
  J: HandoverFrame,
  pose: Pose,
  getPalette?: (breed: Breed) => CatPalette,
): void {
  ctx.save();
  const clip = new Path2D();
  clip.rect(J.leftEdge, -480, J.rightEdge - J.leftEdge, CANVAS_HEIGHT * 3);
  ctx.clip(clip);
  groundShadow(ctx, J.resident?.x ?? 231, J.resident?.y ?? 330);
  groundShadow(ctx, J.visitor.x, J.visitor.y);
  const u = J.resident;
  const d = J.visitor;
  const cats = u && d && u.y > d.y ? [d, u] : [u, d];
  for (const f of cats) {
    if (!f) continue;
    const pal = f.palette ?? getPalette?.(f.breed) ?? paletteOf(f.breed);
    if (f.stand > 0) drawWalkingCat(ctx, { ...f, palette: pal });
    else {
      const blended = blendToEngine(f, pose);
      drawSittingCatBack(ctx, blended, pal);
    }
  }
  ctx.restore();
}

/** 前层:已落座猫的手臂与头(键盘/鼠标之上,原版 l && drawArm/nn) */
export function drawHandoverFront(
  ctx: CanvasRenderingContext2D,
  J: HandoverFrame,
  pose: Pose,
  getPalette?: (breed: Breed) => CatPalette,
): void {
  for (const f of [J.resident, J.visitor]) {
    if (!f) continue;
    if (f.stand === 0) {
      const blended = blendToEngine(f, pose);
      const pal = f.palette ?? getPalette?.(f.breed) ?? paletteOf(f.breed);
      drawSittingCatFront(ctx, blended, pal);
    }
  }
}
