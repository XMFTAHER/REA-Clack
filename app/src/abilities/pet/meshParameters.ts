import type { GenericAnimationsData } from "./meshTypes";

export interface ParameterRange {
  min: number;
  max: number;
  default: number;
}

export interface ParameterOverride {
  value: number;
  weight: number;
}

export function expLerp(current: number, target: number, lambda: number, dt: number): number {
  return current + (target - current) * (1 - Math.exp(-lambda * dt));
}

/**
 * 通用连续/离散角色参数存储：
 * 依据 animations.json 声明的参数表自动初始化范围、默认值、平滑插值与加权外部覆盖。
 */
export class GenericParameterStore {
  readonly current: Record<string, number> = {};
  private defaults: Record<string, number> = {};
  private ranges: Record<string, ParameterRange> = {};
  private paramNames: string[] = [];
  private overrides = new Map<string, ParameterOverride>();

  constructor(initialRanges?: Record<string, ParameterRange>) {
    if (initialRanges) {
      this.setRanges(initialRanges);
    }
  }

  setRanges(ranges: Record<string, ParameterRange>): void {
    this.ranges = {};
    this.defaults = {};
    this.paramNames = Object.keys(ranges);
    for (const name of this.paramNames) {
      const def = ranges[name]!;
      this.ranges[name] = { ...def };
      this.defaults[name] = def.default;
      if (this.current[name] === undefined) {
        this.current[name] = def.default;
      } else {
        this.current[name] = Math.max(def.min, Math.min(def.max, this.current[name]!));
      }
    }
  }

  syncFromAnimations(anims: GenericAnimationsData): void {
    this.setRanges(anims.parameters);
  }

  getParameterNames(): readonly string[] {
    return this.paramNames;
  }

  createDefaults(): Record<string, number> {
    return { ...this.defaults };
  }

  getRange(name: string): ParameterRange | undefined {
    return this.ranges[name];
  }

  resetToDefaults(): void {
    for (const name of this.paramNames) {
      this.current[name] = this.defaults[name]!;
    }
  }

  setOverride(name: string, value: number, weight = 1): void {
    const r = this.ranges[name];
    const clamped = r
      ? Math.max(r.min, Math.min(r.max, Number.isFinite(value) ? value : r.default))
      : Number.isFinite(value)
        ? value
        : 0;
    const w = Math.max(0, Math.min(1, weight));
    if (w <= 0.001) {
      this.overrides.delete(name);
    } else {
      this.overrides.set(name, { value: clamped, weight: w });
    }
  }

  clearOverride(name?: string): void {
    if (name) this.overrides.delete(name);
    else this.overrides.clear();
  }

  getOverride(name: string): ParameterOverride | undefined {
    return this.overrides.get(name);
  }

  smoothTowards(targets: Readonly<Record<string, number>>, dt: number, responsiveness = 14): void {
    const safeDt = Math.max(0, Math.min(0.06, dt));
    for (const name of this.paramNames) {
      const baseTarget = targets[name] ?? this.defaults[name]!;
      const ov = this.overrides.get(name);
      const blended = ov ? baseTarget * (1 - ov.weight) + ov.value * ov.weight : baseTarget;
      const r = this.ranges[name]!;
      const clamped = Math.max(r.min, Math.min(r.max, blended));
      const isCrispChannel = /eye.*open|mouth/i.test(name);
      const rate = isCrispChannel ? responsiveness * 2.1 : responsiveness;
      const cur = this.current[name] ?? r.default;
      this.current[name] = expLerp(cur, clamped, rate, safeDt);
    }
  }
}
