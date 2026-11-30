import { createDefaultParameters } from "./parameters";
import type {
  BingoAnimationsData,
  BingoExpressionName,
  BingoKeyframe,
  BingoMotionName,
  BingoParameterName,
  BingoParameters,
  BingoStateClip,
  BingoStateName,
} from "./types";

function sampleTrack(keys: BingoKeyframe[], t: number, duration: number, loop: boolean): number {
  if (keys.length === 0) return 0;
  if (keys.length === 1) return keys[0]!.v;
  const time = loop && duration > 0 ? ((t % duration) + duration) % duration : Math.max(0, Math.min(duration, t));
  if (time <= keys[0]!.t) return keys[0]!.v;
  const last = keys[keys.length - 1]!;
  if (time >= last.t) return last.v;

  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]!;
    const b = keys[i + 1]!;
    if (time >= a.t && time <= b.t) {
      const span = Math.max(1e-5, b.t - a.t);
      const u = (time - a.t) / span;
      // Smooth hermite easing for organic clay motion
      const s = u * u * (3 - 2 * u);
      return a.v + (b.v - a.v) * s;
    }
  }
  return last.v;
}

function evaluateClip(clip: BingoStateClip, elapsed: number, out: BingoParameters): void {
  const defaults = createDefaultParameters();
  for (const key of Object.keys(defaults) as BingoParameterName[]) {
    out[key] = clip.base[key] ?? defaults[key];
  }
  for (const key of Object.keys(clip.tracks) as BingoParameterName[]) {
    const track = clip.tracks[key];
    if (track && track.length > 0) {
      out[key] = sampleTrack(track, elapsed, clip.duration, clip.loop);
    }
  }
}

export interface StateMachineOutput {
  targets: BingoParameters;
  stateChanged?: { prev: BingoStateName; next: BingoStateName };
  motionEnded?: BingoMotionName;
}

/**
 * Evaluates Bingo's 10-state machine with smooth cross-fade blending,
 * randomized non-mechanical Idle behaviors (blinking, wandering gaze, breathing),
 * expression overlays, and one-shot motion playback.
 */
export class BingoStateMachine {
  private animations: BingoAnimationsData;
  private state: BingoStateName = "idle";
  private prevState: BingoStateName = "idle";
  private returnState: BingoStateName = "idle";
  private expression: BingoExpressionName = "neutral";
  private expressionWeight = 0; // 0 when neutral/idle default, >0 when explicit expression set
  private activeMotion: BingoMotionName | null = null;

  private stateTime = 0;
  private prevStateTime = 0;
  private blendWeight = 1;
  private blendDuration = 0.24;

  // Randomized idle micro-life timers
  private totalTime = 0;
  private nextBlinkAt = 2.6;
  private blinkElapsed = -1;
  private doubleBlinkQueued = false;
  private wanderGazeX = 0;
  private wanderGazeY = 0;
  private nextWanderAt = 1.8;

  // External lookAt target (-1..1 normalized)
  private lookTarget: { x: number; y: number; active: boolean } = { x: 0, y: 0, active: false };

  private clipBufA = createDefaultParameters();
  private clipBufB = createDefaultParameters();
  private outBuf = createDefaultParameters();

  constructor(animations: BingoAnimationsData) {
    this.animations = animations;
  }

  getState(): BingoStateName {
    return this.state;
  }

  getExpression(): BingoExpressionName {
    return this.expression;
  }

  getActiveMotion(): BingoMotionName | null {
    return this.activeMotion;
  }

  setAnimations(animations: BingoAnimationsData): void {
    this.animations = animations;
  }

  setState(next: BingoStateName, forceRestart = false): boolean {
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

  playMotion(motion: BingoMotionName): { prev: BingoStateName; next: BingoStateName } | null {
    this.activeMotion = motion;
    let targetState: BingoStateName = "wave";
    if (motion === "wave") targetState = "wave";
    else if (motion === "surprised") targetState = "surprised";
    else if (motion === "happy" || motion === "bounce") targetState = "happy";
    else if (motion === "nod") targetState = "hover";

    const prev = this.state;
    if (this.animations.states[prev]?.loop) {
      this.returnState = prev;
    }
    this.setState(targetState, true);
    return prev !== targetState ? { prev, next: targetState } : null;
  }

  setExpression(expr: BingoExpressionName): void {
    this.expression = expr;
    this.expressionWeight = expr === "neutral" ? 0 : 1;
  }

  lookAt(normX: number, normY: number): void {
    this.lookTarget.x = Math.max(-1, Math.min(1, normX));
    this.lookTarget.y = Math.max(-1, Math.min(1, normY));
    this.lookTarget.active = true;
  }

  clearLookAt(): void {
    this.lookTarget.active = false;
  }

  step(dtRaw: number, reducedMotion: boolean): StateMachineOutput {
    const dt = Math.max(0, Math.min(0.06, dtRaw));
    this.totalTime += dt;
    this.stateTime += dt;
    this.prevStateTime += dt;

    let stateChanged: { prev: BingoStateName; next: BingoStateName } | undefined;
    let motionEnded: BingoMotionName | undefined;

    const currentClip = this.animations.states[this.state];
    const prevClip = this.animations.states[this.prevState] ?? currentClip;

    // Auto-complete one-shot states (wave, surprised, landing) or timed happy/nod motions
    if (currentClip && !currentClip.loop && this.stateTime >= currentClip.duration) {
      const prev = this.state;
      const next = this.returnState && this.returnState !== prev ? this.returnState : (currentClip.nextState ?? "idle");
      if (this.activeMotion) {
        motionEnded = this.activeMotion;
        this.activeMotion = null;
      }
      this.setState(next, true);
      stateChanged = { prev, next };
    } else if (
      this.activeMotion &&
      (this.activeMotion === "happy" || this.activeMotion === "bounce" || this.activeMotion === "nod") &&
      this.stateTime >= 1.35
    ) {
      const prev = this.state;
      const next = this.returnState === prev ? "idle" : this.returnState;
      motionEnded = this.activeMotion;
      this.activeMotion = null;
      this.setState(next, true);
      stateChanged = { prev, next };
    }

    // Advance cross-fade blend
    if (this.blendWeight < 1) {
      this.blendWeight = Math.min(1, this.blendWeight + dt / Math.max(0.05, this.blendDuration));
    }

    const activeClip = this.animations.states[this.state];
    evaluateClip(activeClip, this.stateTime, this.clipBufA);
    evaluateClip(prevClip, this.prevStateTime, this.clipBufB);

    const w = this.blendWeight * this.blendWeight * (3 - 2 * this.blendWeight);
    for (const key of Object.keys(this.outBuf) as BingoParameterName[]) {
      this.outBuf[key] = this.clipBufB[key] * (1 - w) + this.clipBufA[key] * w;
    }

    // Apply expression overlay if set
    if (this.expressionWeight > 0) {
      const exprPreset = this.animations.expressions[this.expression];
      if (exprPreset) {
        for (const key of Object.keys(exprPreset) as BingoParameterName[]) {
          const val = exprPreset[key];
          if (typeof val === "number") {
            this.outBuf[key] = this.outBuf[key] * (1 - this.expressionWeight) + val * this.expressionWeight;
          }
        }
      }
    }

    // Organic breathing harmonics
    if (!reducedMotion) {
      const breathSpeed = this.state === "sleep" ? 1.25 : this.state === "happy" ? 3.2 : 2.1;
      this.outBuf.Breath = Math.sin(this.totalTime * breathSpeed) * 0.8 + Math.sin(this.totalTime * breathSpeed * 0.5 + 0.7) * 0.2;
      if (this.state === "idle") {
        // Subtle organic body sway variation so Idle never feels robotic
        this.outBuf.BodyAngle += Math.sin(this.totalTime * 0.93) * 0.9 + Math.cos(this.totalTime * 0.57) * 0.6;
        this.outBuf.BodyBounce += Math.sin(this.totalTime * 2.1) * 1.1;
      }
    } else {
      this.outBuf.Breath = 0;
    }

    // Randomized blinking (suppressed during sleep/dragging/surprised)
    if (!reducedMotion && this.state !== "sleep" && this.state !== "surprised" && this.state !== "dragging") {
      if (this.blinkElapsed >= 0) {
        this.blinkElapsed += dt;
        const blinkDur = 0.22;
        if (this.blinkElapsed < blinkDur) {
          const norm = this.blinkElapsed / blinkDur;
          const closeAmount = Math.sin(norm * Math.PI);
          this.outBuf.EyeOpenL *= 1 - closeAmount * 0.95;
          this.outBuf.EyeOpenR *= 1 - closeAmount * 0.95;
        } else {
          this.blinkElapsed = -1;
          if (this.doubleBlinkQueued) {
            this.doubleBlinkQueued = false;
            this.nextBlinkAt = this.totalTime + 0.14;
          } else {
            // Pseudo-random interval between 2.4s and 6.1s
            const r = Math.abs(Math.sin(this.totalTime * 12.9898) * 43758.5453) % 1;
            this.nextBlinkAt = this.totalTime + 2.4 + r * 3.7;
            this.doubleBlinkQueued = r < 0.22;
          }
        }
      } else if (this.totalTime >= this.nextBlinkAt) {
        this.blinkElapsed = 0;
      }
    }

    // Gaze: active lookAt takes precedence over idle wandering gaze
    if (this.state === "sleep") {
      this.outBuf.EyeLookX = 0;
      this.outBuf.EyeLookY = 0.2;
    } else if (this.lookTarget.active) {
      this.outBuf.EyeLookX = this.lookTarget.x;
      this.outBuf.EyeLookY = this.lookTarget.y;
      if (this.state === "hover" || this.state === "idle") {
        this.outBuf.BodyAngle += this.lookTarget.x * 3.5;
      }
    } else if (this.state === "idle" && !reducedMotion) {
      if (this.totalTime >= this.nextWanderAt) {
        const r1 = Math.sin(this.totalTime * 19.31) * 0.5 + Math.cos(this.totalTime * 7.13) * 0.5;
        const r2 = Math.cos(this.totalTime * 13.7) * 0.4;
        this.wanderGazeX = Math.abs(r1) < 0.25 ? 0 : r1 * 0.45;
        this.wanderGazeY = r2 * 0.28;
        const rWait = Math.abs(Math.sin(this.totalTime * 41.2)) % 1;
        this.nextWanderAt = this.totalTime + 2.0 + rWait * 3.2;
      }
      this.outBuf.EyeLookX = this.wanderGazeX;
      this.outBuf.EyeLookY = this.wanderGazeY;
    }

    return { targets: this.outBuf, stateChanged, motionEnded };
  }
}
