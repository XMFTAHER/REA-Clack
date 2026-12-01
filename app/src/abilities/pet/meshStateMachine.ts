import type { GenericAnimationsData, GenericKeyframe, GenericStateClip } from "./meshTypes";

function sampleTrack(keys: GenericKeyframe[], t: number, duration: number, loop: boolean): number {
  if (keys.length === 0) return 0;
  if (keys.length === 1) return keys[0]!.v;
  const time =
    loop && duration > 0 ? ((t % duration) + duration) % duration : Math.max(0, Math.min(duration, t));
  if (time <= keys[0]!.t) return keys[0]!.v;
  const last = keys[keys.length - 1]!;
  if (time >= last.t) return last.v;

  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]!;
    const b = keys[i + 1]!;
    if (time >= a.t && time <= b.t) {
      const span = Math.max(1e-5, b.t - a.t);
      const u = (time - a.t) / span;
      const s = u * u * (3 - 2 * u);
      return a.v + (b.v - a.v) * s;
    }
  }
  return last.v;
}

function buildDefaults(animations: GenericAnimationsData): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, def] of Object.entries(animations.parameters)) {
    out[k] = def.default;
  }
  return out;
}

function evaluateClip(
  clip: GenericStateClip | undefined,
  elapsed: number,
  defaults: Record<string, number>,
  out: Record<string, number>,
): void {
  for (const key of Object.keys(defaults)) {
    out[key] = clip?.base?.[key] ?? defaults[key]!;
  }
  if (!clip) return;
  const tracks = clip.tracks ?? {};
  for (const key of Object.keys(tracks)) {
    const track = tracks[key];
    if (track && track.length > 0) {
      out[key] = sampleTrack(track, elapsed, clip.duration, clip.loop);
    }
  }
}

export interface GenericStateMachineOutput {
  targets: Record<string, number>;
  stateChanged?: { prev: string; next: string };
  motionEnded?: string;
}

interface ChannelBindings {
  breathParam: string | null;
  bodyBreathParam: string | null;
  bodyBreathCenter: number;
  bodyAngleParam: string | null;
  bodyBounceParam: string | null;
  eyeOpenLParam: string | null;
  eyeOpenRParam: string | null;
  eyeLookXParam: string | null;
  eyeLookYParam: string | null;
}

function detectChannels(anims: GenericAnimationsData): ChannelBindings {
  const p = anims.parameters;
  const pick = (...names: string[]): string | null => names.find((n) => n in p) ?? null;
  const bodyBreathParam = pick("ParamBodyBreath");
  return {
    breathParam: pick("Breath", "ParamBreath"),
    bodyBreathParam,
    bodyBreathCenter: bodyBreathParam ? p[bodyBreathParam]!.default : 0.5,
    bodyAngleParam: pick("BodyAngle", "ParamBodyAngle"),
    bodyBounceParam: pick("BodyBounce", "ParamBodyOffsetY"),
    eyeOpenLParam: pick("EyeOpenL", "ParamEyeLOpen"),
    eyeOpenRParam: pick("EyeOpenR", "ParamEyeROpen"),
    eyeLookXParam: pick("EyeLookX", "ParamEyeBallX"),
    eyeLookYParam: pick("EyeLookY", "ParamEyeBallY"),
  };
}

/**
 * 数据驱动的通用状态机：
 * - 支持任意状态集合、平滑交叉混合、呼吸谐波、自然眨眼与视线漫游
 * - 支持 Cubism 风格的 Overwrite / Add / Multiply 表情叠加与一次性动作播放
 */
export class GenericStateMachine {
  private animations: GenericAnimationsData;
  private channels: ChannelBindings;
  private defaults: Record<string, number>;
  private state: string;
  private prevState: string;
  private returnState: string;
  private expression = "neutral";
  private expressionWeight = 0;
  private activeMotion: string | null = null;
  private activeMotionDuration: number | null = null;

  private stateTime = 0;
  private prevStateTime = 0;
  private blendWeight = 1;
  private blendDuration = 0.24;

  private totalTime = 0;
  private nextBlinkAt = 2.6;
  private blinkElapsed = -1;
  private doubleBlinkQueued = false;
  private wanderGazeX = 0;
  private wanderGazeY = 0;
  private nextWanderAt = 1.8;

  private lookTarget: { x: number; y: number; active: boolean } = { x: 0, y: 0, active: false };

  private clipBufA: Record<string, number> = {};
  private clipBufB: Record<string, number> = {};
  private outBuf: Record<string, number> = {};

  constructor(animations: GenericAnimationsData) {
    this.animations = animations;
    this.channels = detectChannels(animations);
    this.defaults = buildDefaults(animations);
    const initial = animations.states.idle ? "idle" : (Object.keys(animations.states)[0] ?? "idle");
    this.state = initial;
    this.prevState = initial;
    this.returnState = initial;
    this.outBuf = { ...this.defaults };
    this.clipBufA = { ...this.defaults };
    this.clipBufB = { ...this.defaults };
  }

  getState(): string {
    return this.state;
  }

  getExpression(): string {
    return this.expression;
  }

  getActiveMotion(): string | null {
    return this.activeMotion;
  }

  getTotalTime(): number {
    return this.totalTime;
  }

  setAnimations(animations: GenericAnimationsData): void {
    this.animations = animations;
    this.channels = detectChannels(animations);
    this.defaults = buildDefaults(animations);
    if (!animations.states[this.state]) {
      const initial = animations.states.idle ? "idle" : (Object.keys(animations.states)[0] ?? "idle");
      this.state = initial;
      this.prevState = initial;
      this.returnState = initial;
    }
    this.outBuf = { ...this.defaults };
    this.clipBufA = { ...this.defaults };
    this.clipBufB = { ...this.defaults };
  }

  setState(next: string, forceRestart = false): boolean {
    if (next === this.state && !forceRestart) return false;
    const clip = this.animations.states[next];
    if (!clip) return false;
    this.prevState = this.state;
    this.prevStateTime = this.stateTime;
    if (clip.loop) {
      this.returnState = next;
    }
    this.state = next;
    this.stateTime = 0;
    this.blendWeight = 0;
    this.blendDuration = Math.max(0.06, clip.transitionSec || this.animations.defaultTransitionSec);
    return true;
  }

  playMotion(motion: string): { prev: string; next: string } | null {
    const meta = this.animations.motions?.[motion];
    let targetState = meta?.state;
    if (!targetState) {
      if (this.animations.states[motion]) {
        targetState = motion;
      } else if (motion === "bounce") {
        targetState = this.animations.states.happy ? "happy" : "idle";
      } else if (motion === "nod") {
        targetState = this.animations.states.hover ? "hover" : "idle";
      } else {
        targetState = this.animations.states.wave
          ? "wave"
          : this.animations.states.happy
            ? "happy"
            : "idle";
      }
    }

    if (!this.animations.states[targetState]) return null;
    this.activeMotion = motion;
    const targetClip = this.animations.states[targetState]!;
    this.activeMotionDuration =
      meta?.durationSec ?? (!targetClip.loop ? targetClip.duration : 1.35);

    const prev = this.state;
    if (this.animations.states[prev]?.loop) {
      this.returnState = prev;
    }
    this.setState(targetState, true);
    return prev !== targetState ? { prev, next: targetState } : null;
  }

  setExpression(expr: string): void {
    this.expression = expr;
    this.expressionWeight = expr === "neutral" || expr === "normal" || expr === "" ? 0 : 1;
  }

  lookAt(normX: number, normY: number): void {
    this.lookTarget.x = Math.max(-1, Math.min(1, normX));
    this.lookTarget.y = Math.max(-1, Math.min(1, normY));
    this.lookTarget.active = true;
  }

  clearLookAt(): void {
    this.lookTarget.active = false;
  }

  step(dtRaw: number, reducedMotion: boolean): GenericStateMachineOutput {
    const dt = Math.max(0, Math.min(0.06, dtRaw));
    this.totalTime += dt;
    this.stateTime += dt;
    this.prevStateTime += dt;

    let stateChanged: { prev: string; next: string } | undefined;
    let motionEnded: string | undefined;

    const currentClip = this.animations.states[this.state];
    const prevClip = this.animations.states[this.prevState] ?? currentClip;

    if (currentClip && !currentClip.loop && this.stateTime >= currentClip.duration) {
      const prev = this.state;
      const next =
        this.returnState && this.returnState !== prev
          ? this.returnState
          : (currentClip.nextState ?? "idle");
      if (this.activeMotion) {
        motionEnded = this.activeMotion;
        this.activeMotion = null;
        this.activeMotionDuration = null;
      }
      if (this.animations.states[next]) {
        this.setState(next, true);
        stateChanged = { prev, next };
      }
    } else if (
      this.activeMotion &&
      this.activeMotionDuration !== null &&
      this.stateTime >= this.activeMotionDuration
    ) {
      const prev = this.state;
      const next = this.returnState === prev ? "idle" : this.returnState;
      motionEnded = this.activeMotion;
      this.activeMotion = null;
      this.activeMotionDuration = null;
      if (this.animations.states[next]) {
        this.setState(next, true);
        stateChanged = { prev, next };
      }
    }

    if (this.blendWeight < 1) {
      this.blendWeight = Math.min(1, this.blendWeight + dt / Math.max(0.05, this.blendDuration));
    }

    const activeClip = this.animations.states[this.state];
    evaluateClip(activeClip, this.stateTime, this.defaults, this.clipBufA);
    evaluateClip(prevClip, this.prevStateTime, this.defaults, this.clipBufB);

    const w = this.blendWeight * this.blendWeight * (3 - 2 * this.blendWeight);
    for (const key of Object.keys(this.defaults)) {
      const va = this.clipBufA[key] ?? this.defaults[key]!;
      const vb = this.clipBufB[key] ?? this.defaults[key]!;
      this.outBuf[key] = vb * (1 - w) + va * w;
    }

    // 表情叠加
    if (this.expressionWeight > 0) {
      const exprPreset = this.animations.expressions[this.expression];
      if (exprPreset) {
        for (const [key, entry] of Object.entries(exprPreset)) {
          if (typeof entry === "number") {
            const cur = this.outBuf[key] ?? this.defaults[key] ?? 0;
            this.outBuf[key] = cur * (1 - this.expressionWeight) + entry * this.expressionWeight;
          } else if (entry && typeof entry.value === "number") {
            const cur = this.outBuf[key] ?? this.defaults[key] ?? 0;
            if (entry.blend === "add") {
              this.outBuf[key] = cur + entry.value * this.expressionWeight;
            } else if (entry.blend === "multiply") {
              this.outBuf[key] = cur * (1 - this.expressionWeight + entry.value * this.expressionWeight);
            } else {
              this.outBuf[key] = cur * (1 - this.expressionWeight) + entry.value * this.expressionWeight;
            }
          }
        }
      }
    }

    const ch = this.channels;
    const isSleepState = this.state === "sleep" || this.state === "sleeping";
    const isIdleState = this.state === "idle";

    // 有机呼吸谐波
    if (!reducedMotion) {
      const breathSpeed = isSleepState ? 1.25 : this.state === "happy" ? 3.2 : 2.1;
      const breathWave =
        Math.sin(this.totalTime * breathSpeed) * 0.8 +
        Math.sin(this.totalTime * breathSpeed * 0.5 + 0.7) * 0.2;
      if (ch.breathParam) {
        const range = this.animations.parameters[ch.breathParam]!;
        if (range.min >= 0) {
          this.outBuf[ch.breathParam] = range.default + breathWave * 0.45 * (range.max - range.min);
        } else {
          this.outBuf[ch.breathParam] = breathWave;
        }
      }
      if (ch.bodyBreathParam) {
        this.outBuf[ch.bodyBreathParam] = ch.bodyBreathCenter + breathWave * 0.35;
      }
      if (isIdleState) {
        if (ch.bodyAngleParam) {
          this.outBuf[ch.bodyAngleParam] =
            (this.outBuf[ch.bodyAngleParam] ?? 0) +
            Math.sin(this.totalTime * 0.93) * 0.9 +
            Math.cos(this.totalTime * 0.57) * 0.6;
        }
        if (ch.bodyBounceParam) {
          this.outBuf[ch.bodyBounceParam] =
            (this.outBuf[ch.bodyBounceParam] ?? 0) + Math.sin(this.totalTime * 2.1) * 1.1;
        }
      }
    } else if (ch.breathParam) {
      this.outBuf[ch.breathParam] = this.defaults[ch.breathParam] ?? 0;
    }

    // 自然随机眨眼（sleep / surprised / dragging 时抑制）
    if (
      !reducedMotion &&
      !isSleepState &&
      this.state !== "surprised" &&
      this.state !== "dragging" &&
      this.expression !== "sleeping"
    ) {
      if (this.blinkElapsed >= 0) {
        this.blinkElapsed += dt;
        const blinkDur = 0.22;
        if (this.blinkElapsed < blinkDur) {
          const norm = this.blinkElapsed / blinkDur;
          const closeAmount = Math.sin(norm * Math.PI);
          if (ch.eyeOpenLParam) this.outBuf[ch.eyeOpenLParam] = (this.outBuf[ch.eyeOpenLParam] ?? 1) * (1 - closeAmount * 0.95);
          if (ch.eyeOpenRParam) this.outBuf[ch.eyeOpenRParam] = (this.outBuf[ch.eyeOpenRParam] ?? 1) * (1 - closeAmount * 0.95);
        } else {
          this.blinkElapsed = -1;
          if (this.doubleBlinkQueued) {
            this.doubleBlinkQueued = false;
            this.nextBlinkAt = this.totalTime + 0.14;
          } else {
            const r = Math.abs(Math.sin(this.totalTime * 12.9898) * 43758.5453) % 1;
            this.nextBlinkAt = this.totalTime + 2.4 + r * 3.7;
            this.doubleBlinkQueued = r < 0.22;
          }
        }
      } else if (this.totalTime >= this.nextBlinkAt) {
        this.blinkElapsed = 0;
      }
    }

    // 视线：外部 lookAt 优先于闲置漫游
    if (isSleepState) {
      if (ch.eyeLookXParam) this.outBuf[ch.eyeLookXParam] = 0;
      if (ch.eyeLookYParam) this.outBuf[ch.eyeLookYParam] = 0.2;
    } else if (this.lookTarget.active) {
      if (ch.eyeLookXParam) this.outBuf[ch.eyeLookXParam] = this.lookTarget.x;
      if (ch.eyeLookYParam) this.outBuf[ch.eyeLookYParam] = this.lookTarget.y;
      if ((this.state === "hover" || isIdleState) && ch.bodyAngleParam) {
        this.outBuf[ch.bodyAngleParam] = (this.outBuf[ch.bodyAngleParam] ?? 0) + this.lookTarget.x * 3.5;
      }
    } else if (isIdleState && !reducedMotion) {
      if (this.totalTime >= this.nextWanderAt) {
        const r1 = Math.sin(this.totalTime * 19.31) * 0.5 + Math.cos(this.totalTime * 7.13) * 0.5;
        const r2 = Math.cos(this.totalTime * 13.7) * 0.4;
        this.wanderGazeX = Math.abs(r1) < 0.25 ? 0 : r1 * 0.45;
        this.wanderGazeY = r2 * 0.28;
        const rWait = Math.abs(Math.sin(this.totalTime * 41.2)) % 1;
        this.nextWanderAt = this.totalTime + 2.0 + rWait * 3.2;
      }
      if (ch.eyeLookXParam) this.outBuf[ch.eyeLookXParam] = this.wanderGazeX;
      if (ch.eyeLookYParam) this.outBuf[ch.eyeLookYParam] = this.wanderGazeY;
    }

    return { targets: this.outBuf, stateChanged, motionEnded };
  }
}
