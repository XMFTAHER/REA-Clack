import type { PhysicsChainSpec } from "./meshTypes";

interface OscillatorState {
  value: number;
  velocity: number;
}

function stepOscillator(
  osc: OscillatorState,
  target: number,
  omega: number,
  zeta: number,
  impulseAccel: number,
  dt: number,
  clampAmp: number,
): void {
  const k = omega * omega;
  const c = 2 * zeta * omega;
  const substeps = Math.max(1, Math.ceil(dt / (1 / 120)));
  const h = Math.min(dt / substeps, 1 / 120);
  for (let i = 0; i < substeps; i++) {
    const force = (target - osc.value) * k - osc.velocity * c + impulseAccel;
    osc.velocity += force * h;
    osc.value += osc.velocity * h;
  }
  osc.value = Math.max(-clampAmp, Math.min(clampAmp, osc.value));
}

/** 未显式提供 physicsChains 时对旧版 Bingo rig.json 的默认物理链 */
export const LEGACY_BINGO_PHYSICS_CHAINS: PhysicsChainSpec[] = [
  {
    id: "creamL",
    param: "CreamSwayL",
    omega: 11.4,
    zeta: 0.27,
    clampAmp: 22,
    impulseScale: 1.15,
    impulseKind: "sway",
    inputs: [
      { param: "BodyAngle", targetScale: -0.28, derivativeScale: -1.89 },
      { param: "Breath", targetScale: 1.2 },
      { param: "DragX", forceScale: -68.25, derivativeScale: -14.7 },
      { param: "BodyBounce", derivativeScale: -0.1 },
      { param: "DragY", forceScale: 8.8, derivativeScale: 3.2 },
    ],
  },
  {
    id: "creamC",
    param: "CreamSwayC",
    omega: 10.1,
    zeta: 0.25,
    clampAmp: 22,
    impulseScale: 0.92,
    impulseKind: "sway",
    inputs: [
      { param: "BodyAngle", targetScale: -0.22, derivativeScale: -1.71 },
      { param: "Breath", targetScale: 0.8 },
      { param: "DragX", forceScale: -61.75, derivativeScale: -13.3 },
    ],
  },
  {
    id: "creamR",
    param: "CreamSwayR",
    omega: 8.7,
    zeta: 0.21,
    clampAmp: 24,
    impulseScale: 1.28,
    impulseKind: "sway",
    inputs: [
      { param: "BodyAngle", targetScale: -0.34, derivativeScale: -2.124 },
      { param: "Breath", targetScale: -1.4 },
      { param: "DragX", forceScale: -76.7, derivativeScale: -16.52 },
      { param: "BodyBounce", derivativeScale: 0.1125 },
      { param: "DragY", forceScale: -9.9, derivativeScale: -3.6 },
    ],
  },
  {
    id: "handL",
    param: "HandAngleL",
    omega: 14.0,
    zeta: 0.36,
    clampAmp: 30,
    impulseScale: 0,
    impulseKind: "sway",
    inputs: [{ param: "ArmAngleL", derivativeScale: -1.35 }],
  },
  {
    id: "handR",
    param: "HandAngleR",
    omega: 14.0,
    zeta: 0.36,
    clampAmp: 30,
    impulseScale: 0,
    impulseKind: "sway",
    inputs: [{ param: "ArmAngleR", derivativeScale: -1.35 }],
  },
  {
    id: "jiggleSquash",
    param: "BodySquash",
    omega: 13.5,
    zeta: 0.32,
    clampAmp: 0.16,
    impulseScale: 1,
    impulseKind: "squash",
    inputs: [
      { param: "BodyBounce", derivativeScale: 0.035 },
      { param: "DragY", derivativeScale: 0.45 },
    ],
  },
];

/**
 * 数据驱动的次级惯性弹簧物理求解器：
 * 完全依据 rig.json 中的 `physicsChains` 驱动任意数量弹簧链（奶油尖/耳朵/尾巴/手臂/身体弹动等）。
 */
export class GenericPhysics {
  private chains: PhysicsChainSpec[];
  private oscillators = new Map<string, OscillatorState>();
  private prevInputs = new Map<string, number>();
  private initialized = false;

  constructor(chains?: PhysicsChainSpec[]) {
    this.chains = chains ?? [];
    this.rebuildOscillators();
  }

  setChains(chains?: PhysicsChainSpec[]): void {
    this.chains = chains ?? [];
    this.oscillators.clear();
    this.rebuildOscillators();
    this.reset();
  }

  private rebuildOscillators(): void {
    for (const ch of this.chains) {
      if (!ch || typeof ch !== "object") continue;
      this.oscillators.set(ch.id, { value: 0, velocity: 0 });
    }
  }

  reset(): void {
    for (const osc of this.oscillators.values()) {
      osc.value = 0;
      osc.velocity = 0;
    }
    this.prevInputs.clear();
    this.initialized = false;
  }

  impulse(swayKick: number, squashKick: number): void {
    for (const ch of this.chains) {
      if (!ch || typeof ch !== "object") continue;
      const osc = this.oscillators.get(ch.id);
      if (!osc) continue;
      const scale = ch.impulseScale ?? 1;
      if (scale === 0) continue;
      const kick = ch.impulseKind === "squash" ? squashKick : swayKick;
      osc.velocity += kick * scale;
    }
  }

  step(
    params: Record<string, number>,
    dtRaw: number,
    reducedMotion: boolean,
    ranges?: Record<string, { min: number; max: number }>,
  ): void {
    if (this.chains.length === 0) {
      // 自动回退到旧版 Bingo 默认物理链（仅当参数表符合旧版 Bingo 时）
      if ("CreamSwayL" in params && "CreamSwayR" in params && "BodySquash" in params) {
        this.chains = LEGACY_BINGO_PHYSICS_CHAINS;
        this.rebuildOscillators();
      } else {
        return;
      }
    }

    const dt = Math.max(0.0005, Math.min(0.06, dtRaw));
    if (reducedMotion) {
      this.reset();
      return;
    }

    // 收集全部引用到的输入参数当前值
    const inputNames = new Set<string>();
    for (const ch of this.chains) {
      if (!ch || typeof ch !== "object" || !Array.isArray(ch.inputs)) continue;
      for (const inp of ch.inputs) {
        if (!inp || typeof inp !== "object" || typeof inp.param !== "string") continue;
        inputNames.add(inp.param);
      }
    }

    if (!this.initialized) {
      for (const name of inputNames) {
        this.prevInputs.set(name, params[name] ?? 0);
      }
      this.initialized = true;
    }

    const derivatives = new Map<string, number>();
    for (const name of inputNames) {
      const cur = params[name] ?? 0;
      const prev = this.prevInputs.get(name) ?? cur;
      derivatives.set(name, (cur - prev) / dt);
      this.prevInputs.set(name, cur);
    }

    for (const ch of this.chains) {
      if (!ch || typeof ch !== "object" || !Array.isArray(ch.inputs)) continue;
      const osc = this.oscillators.get(ch.id);
      if (!osc) continue;
      let target = 0;
      let accel = 0;
      for (const inp of ch.inputs) {
        if (!inp || typeof inp !== "object" || typeof inp.param !== "string") continue;
        const val = (params[inp.param] ?? 0) - (inp.ref ?? 0);
        const deriv = derivatives.get(inp.param) ?? 0;
        if (inp.targetScale) target += val * inp.targetScale;
        if (inp.forceScale) accel += val * inp.forceScale;
        if (inp.derivativeScale) accel += deriv * inp.derivativeScale;
      }
      stepOscillator(osc, target, ch.omega, ch.zeta, accel, dt, ch.clampAmp);
    }

    for (const ch of this.chains) {
      if (!ch || typeof ch !== "object") continue;
      const osc = this.oscillators.get(ch.id);
      if (!osc) continue;
      const raw = (params[ch.param] ?? 0) + osc.value;
      const r = ranges?.[ch.param];
      params[ch.param] = r ? Math.max(r.min, Math.min(r.max, raw)) : raw;
    }
  }
}
