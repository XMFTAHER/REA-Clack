import type { BingoAnimationsData, BingoParameterName, BingoParameters } from "./types";

export const PARAMETER_RANGES: Record<BingoParameterName, { min: number; max: number; default: number }> = {
  BodyAngle: { min: -28, max: 28, default: 0 },
  BodyBounce: { min: -36, max: 48, default: 0 },
  BodySquash: { min: -0.35, max: 0.4, default: 0 },
  Breath: { min: -1, max: 1, default: 0 },
  EyeOpenL: { min: 0, max: 1.25, default: 1 },
  EyeOpenR: { min: 0, max: 1.25, default: 1 },
  EyeLookX: { min: -1, max: 1, default: 0 },
  EyeLookY: { min: -1, max: 1, default: 0 },
  MouthOpen: { min: 0, max: 1, default: 0.12 },
  MouthSmile: { min: -1, max: 1, default: 0.35 },
  ArmAngleL: { min: -75, max: 85, default: 0 },
  ArmAngleR: { min: -75, max: 85, default: 0 },
  CreamSwayL: { min: -24, max: 24, default: 0 },
  CreamSwayC: { min: -24, max: 24, default: 0 },
  CreamSwayR: { min: -24, max: 24, default: 0 },
  CheekBlush: { min: 0, max: 1.5, default: 0.85 },
  HandAngleL: { min: -45, max: 45, default: 0 },
  HandAngleR: { min: -45, max: 45, default: 0 },
  DragX: { min: -1, max: 1, default: 0 },
  DragY: { min: -1, max: 1, default: 0 },
};

export const ALL_PARAMETER_NAMES = Object.keys(PARAMETER_RANGES) as BingoParameterName[];

export function createDefaultParameters(): BingoParameters {
  const out = {} as BingoParameters;
  for (const name of ALL_PARAMETER_NAMES) {
    out[name] = PARAMETER_RANGES[name].default;
  }
  return out;
}

export function clampParameter(name: BingoParameterName, value: number): number {
  if (!Number.isFinite(value)) return PARAMETER_RANGES[name].default;
  const r = PARAMETER_RANGES[name];
  return Math.max(r.min, Math.min(r.max, value));
}

export function expLerp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

export interface ParameterOverride {
  value: number;
  weight: number;
}

/**
 * Manages continuous character parameters, exponential smoothing,
 * and weighted external overrides (e.g. direct API calls or Lip Sync).
 */
export class ParameterStore {
  readonly current: BingoParameters = createDefaultParameters();
  private overrides = new Map<BingoParameterName, ParameterOverride>();
  private ranges = { ...PARAMETER_RANGES };

  syncRangesFromAnimations(anims: BingoAnimationsData): void {
    for (const name of ALL_PARAMETER_NAMES) {
      const def = anims.parameters[name];
      if (def) this.ranges[name] = { ...def };
    }
  }

  setOverride(name: BingoParameterName, value: number, weight = 1): void {
    const r = this.ranges[name];
    const clamped = Math.max(r.min, Math.min(r.max, Number.isFinite(value) ? value : r.default));
    const w = Math.max(0, Math.min(1, weight));
    if (w <= 0.001) {
      this.overrides.delete(name);
    } else {
      this.overrides.set(name, { value: clamped, weight: w });
    }
  }

  clearOverride(name?: BingoParameterName): void {
    if (name) this.overrides.delete(name);
    else this.overrides.clear();
  }

  getOverride(name: BingoParameterName): ParameterOverride | undefined {
    return this.overrides.get(name);
  }

  smoothTowards(targets: Readonly<BingoParameters>, dt: number, responsiveness = 14): void {
    const safeDt = Math.max(0, Math.min(0.06, dt));
    for (const name of ALL_PARAMETER_NAMES) {
      const baseTarget = targets[name];
      const ov = this.overrides.get(name);
      const blended = ov ? baseTarget * (1 - ov.weight) + ov.value * ov.weight : baseTarget;
      const r = this.ranges[name];
      const clamped = Math.max(r.min, Math.min(r.max, blended));
      // Faster responsiveness for eyes/mouth so blinking & lip sync stay crisp
      const rate =
        name === "EyeOpenL" || name === "EyeOpenR" || name === "MouthOpen"
          ? responsiveness * 2.1
          : responsiveness;
      this.current[name] = expLerp(this.current[name], clamped, rate, safeDt);
    }
  }
}
