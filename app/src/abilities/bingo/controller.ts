import type { Pose } from "../pose/pose";
import type { PushBingoState } from "./types";
import type { EllipseRegion } from "../../types/protocol";
import { loadBingoAssets } from "./loader";
import { BingoMeshRenderer } from "./meshRenderer";
import { ALL_PARAMETER_NAMES, ParameterStore, createDefaultParameters } from "./parameters";
import { BingoPhysics } from "./physics";
import {
  BINGO_WORLD_ANCHOR_X,
  BINGO_WORLD_ANCHOR_Y,
  computeBingoHitRegions,
  evaluateSkeletonAndMeshes,
  poseToPawIK,
  type PawIKTargets,
} from "./skeleton";
import { BingoStateMachine } from "./stateMachine";
import type {
  BingoAPI,
  BingoAgentEvent,
  BingoAnimationsData,
  BingoAssets,
  BingoEvent,
  BingoExpressionName,
  BingoMotionName,
  BingoParameterName,
  BingoParameters,
  BingoRigData,
  BingoSkeletonPose,
  BingoStateName,
} from "./types";

const FALLBACK_ANIMATIONS: BingoAnimationsData = {
  version: 1,
  defaultTransitionSec: 0.24,
  parameters: {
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
  },
  expressions: {
    neutral: { EyeOpenL: 1, EyeOpenR: 1, MouthOpen: 0.1, MouthSmile: 0.3 },
    happy: { EyeOpenL: 0.92, EyeOpenR: 0.92, MouthOpen: 0.78, MouthSmile: 0.95 },
    surprised: { EyeOpenL: 1.22, EyeOpenR: 1.22, MouthOpen: 0.88, MouthSmile: -0.15 },
    sleepy: { EyeOpenL: 0, EyeOpenR: 0, MouthOpen: 0.04, MouthSmile: 0.12 },
    thinking: { EyeOpenL: 0.82, EyeOpenR: 0.98, MouthOpen: 0.05, MouthSmile: -0.22 },
    wink: { EyeOpenL: 1, EyeOpenR: 0, MouthOpen: 0.62, MouthSmile: 0.9 },
    talking: { EyeOpenL: 1.02, EyeOpenR: 1.02, MouthOpen: 0.65, MouthSmile: 0.55 },
  },
  states: {
    idle: { loop: true, duration: 4, transitionSec: 0.25, base: {}, tracks: {} },
    hover: { loop: true, duration: 2, transitionSec: 0.2, base: { BodyBounce: 3, MouthOpen: 0.4 }, tracks: {} },
    happy: { loop: true, duration: 1, transitionSec: 0.18, base: { MouthOpen: 0.8, MouthSmile: 0.95, ArmAngleL: 42, ArmAngleR: 42 }, tracks: {} },
    wave: { loop: false, duration: 1.6, nextState: "idle", transitionSec: 0.16, base: { ArmAngleR: 52, MouthOpen: 0.65 }, tracks: {} },
    thinking: { loop: true, duration: 3, transitionSec: 0.25, base: { BodyAngle: -9, EyeLookX: 0.7, EyeLookY: -0.5, ArmAngleR: 40 }, tracks: {} },
    talking: { loop: true, duration: 1.2, transitionSec: 0.14, base: { MouthOpen: 0.65, MouthSmile: 0.6 }, tracks: {} },
    surprised: { loop: false, duration: 1.2, nextState: "idle", transitionSec: 0.12, base: { BodySquash: 0.25, EyeOpenL: 1.2, EyeOpenR: 1.2, MouthOpen: 0.9 }, tracks: {} },
    sleep: { loop: true, duration: 4, transitionSec: 0.4, base: { EyeOpenL: 0, EyeOpenR: 0, BodySquash: -0.08 }, tracks: {} },
    dragging: { loop: true, duration: 1.6, transitionSec: 0.12, base: { BodySquash: 0.14, ArmAngleL: -20, ArmAngleR: -20 }, tracks: {} },
    landing: { loop: false, duration: 0.6, nextState: "idle", transitionSec: 0.08, base: { BodySquash: -0.22 }, tracks: {} },
  },
};

function lerpBingoParams(
  a: Readonly<BingoParameters>,
  b: Readonly<BingoParameters>,
  t: number,
): BingoParameters {
  if (t <= 0) return { ...a };
  if (t >= 1) return { ...b };
  const out = createDefaultParameters();
  for (const k of ALL_PARAMETER_NAMES) {
    out[k] = a[k] + (b[k] - a[k]) * t;
  }
  return out;
}

/**
 * High-level Bingo Character Controller:
 * Owns assets, ParameterStore, BingoPhysics, BingoStateMachine, and BingoMeshRenderer,
 * and exposes the public BingoAPI (`setState`, `playMotion`, `setExpression`, `lookAt`, `setParameter`, etc.).
 */
export class BingoController implements BingoAPI {
  private rig: BingoRigData | null = null;
  private stateMachine: BingoStateMachine;
  private params = new ParameterStore();
  private physics = new BingoPhysics();
  private renderer: BingoMeshRenderer;
  private lastSkelPose: BingoSkeletonPose | null = null;
  private pushCache: { state: PushBingoState; skelPose: BingoSkeletonPose } | null = null;
  private listeners = new Set<(ev: BingoEvent) => void>();

  private ready = false;
  private loadingPromise: Promise<void> | null = null;
  private reducedMotion = false;
  private animationEnabled = true;

  // Interactive flags
  private isHovered = false;
  private isDragging = false;
  private dragOffsetX = 0;
  private dragOffsetY = 0;
  private dragTargetX = 0;
  private dragTargetY = 0;
  private manualState: BingoStateName | null = null;
  private lastPoseSleep = false;
  private pettingOverrideActive = false;
  private lastPoseGazeX = 0;
  private lastPoseGazeY = 0;
  private lastFlashAt = 0;
  private typingPulseBoost = 0;
  private lipSyncTimer: number | null = null;

  constructor(renderer?: BingoMeshRenderer) {
    this.stateMachine = new BingoStateMachine(FALLBACK_ANIMATIONS);
    this.renderer = renderer ?? new BingoMeshRenderer(1024);
  }

  /** Initialize offline assets asynchronously (idempotent). */
  init(basePath = "/assets/bingo"): Promise<void> {
    if (this.loadingPromise) return this.loadingPromise;
    this.loadingPromise = loadBingoAssets(basePath)
      .then((assets) => this.applyAssets(assets))
      .catch((err) => {
        console.warn("Bingo assets load error:", err);
      });
    return this.loadingPromise;
  }

  /** Direct injection helper for unit tests or preloaded assets. */
  applyAssets(assets: BingoAssets): void {
    this.rig = assets.rig;
    this.stateMachine.setAnimations(assets.animations);
    this.params.syncRangesFromAnimations(assets.animations);
    this.renderer.setAtlasImage(assets.image);
    this.ready = true;
  }

  isReady(): boolean {
    return this.ready && this.rig !== null;
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) this.physics.reset();
  }

  setAnimationEnabled(enabled: boolean): void {
    this.animationEnabled = enabled;
  }

  setDebugWireframe(enabled: boolean): void {
    this.renderer.setDebugWireframe(enabled);
  }

  getDebugWireframe(): boolean {
    return this.renderer.getDebugWireframe();
  }

  getRendererBackend(): "webgl" | "canvas2d" | "none" {
    return this.renderer.backend;
  }

  // ---------------- Public BingoAPI ----------------

  setState(state: BingoStateName): void {
    const prev = this.stateMachine.getState();
    this.manualState = state === "idle" ? null : state;
    if (this.stateMachine.setState(state, state === "wave" || state === "surprised" || state === "landing")) {
      this.emit({ type: "stateChange", prevState: prev, state, atMs: Date.now() });
    }
  }

  getState(): BingoStateName {
    return this.stateMachine.getState();
  }

  playMotion(motion: BingoMotionName): void {
    this.emit({ type: "motionStart", motion, atMs: Date.now() });
    const diff = this.stateMachine.playMotion(motion);
    if (motion === "surprised" || motion === "bounce") {
      this.physics.impulse(110, 0.45);
    } else if (motion === "wave") {
      this.physics.impulse(45, 0.15);
    }
    if (diff) {
      this.emit({ type: "stateChange", prevState: diff.prev, state: diff.next, atMs: Date.now() });
    }
  }

  setExpression(expression: BingoExpressionName): void {
    this.stateMachine.setExpression(expression);
    this.emit({ type: "expressionChange", expression, atMs: Date.now() });
  }

  getExpression(): BingoExpressionName {
    return this.stateMachine.getExpression();
  }

  lookAt(x: number, y: number): void {
    this.stateMachine.lookAt(x, y);
  }

  clearLookAt(): void {
    this.stateMachine.clearLookAt();
  }

  setParameter(name: BingoParameterName, value: number, weight = 1): void {
    this.params.setOverride(name, value, weight);
  }

  clearParameterOverride(name?: BingoParameterName): void {
    this.params.clearOverride(name);
  }

  getParameters(): Readonly<BingoParameters> {
    return this.params.current;
  }

  /** Reserved hook for future TTS / Lip Sync integration */
  setLipSync(openness: number, smile?: number): void {
    const clampedOpen = Math.max(0, Math.min(1, openness));
    if (this.lipSyncTimer !== null) {
      globalThis.clearTimeout(this.lipSyncTimer);
      this.lipSyncTimer = null;
    }
    if (clampedOpen <= 0.05) {
      this.params.clearOverride("MouthOpen");
      this.params.clearOverride("MouthSmile");
      return;
    }
    this.params.setOverride("MouthOpen", clampedOpen, 1);
    if (typeof smile === "number") {
      this.params.setOverride("MouthSmile", Math.max(-1, Math.min(1, smile)), 0.8);
    }
    this.lipSyncTimer = globalThis.setTimeout(() => {
      this.params.clearOverride("MouthOpen");
      this.params.clearOverride("MouthSmile");
      this.lipSyncTimer = null;
    }, 260) as unknown as number;
  }

  /** Reserved hook for future LLM Emotion Mapping & Agent Event integration */
  dispatchAgentEvent(event: BingoAgentEvent): void {
    if (event.emotion) this.setExpression(event.emotion);
    if (event.state) this.setState(event.state);
    if (event.motion) this.playMotion(event.motion);
    if (typeof event.mouthOpen === "number") {
      this.setLipSync(event.mouthOpen, event.mouthSmile);
    }
    if (event.kind === "thinking") this.setState("thinking");
    else if (event.kind === "tts_start") this.setState("talking");
    else if (event.kind === "tts_end") this.setState("idle");
    else if (event.kind === "reply") this.playMotion("happy");
  }

  onEvent(cb: (ev: BingoEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(ev: BingoEvent): void {
    for (const cb of this.listeners) cb(ev);
  }

  // ---------------- Pointer & Window Interactions ----------------

  setHover(hovering: boolean, normX?: number, normY?: number): void {
    const wasHovered = this.isHovered;
    this.isHovered = hovering;
    if (hovering && typeof normX === "number" && typeof normY === "number") {
      this.lookAt(normX, normY);
    } else if (!hovering) {
      this.clearLookAt();
    }

    const cur = this.stateMachine.getState();
    if (hovering && !wasHovered && cur === "idle" && !this.manualState) {
      this.stateMachine.setState("hover");
    } else if (!hovering && wasHovered && cur === "hover" && !this.manualState) {
      this.stateMachine.setState("idle");
    }
  }

  beginDrag(): void {
    if (this.isDragging) return;
    this.isDragging = true;
    this.dragTargetX = 0;
    this.dragTargetY = 0;
    const prev = this.stateMachine.getState();
    if (this.stateMachine.setState("dragging", true)) {
      this.emit({ type: "stateChange", prevState: prev, state: "dragging", atMs: Date.now() });
    }
  }

  updateDragVelocity(vxNorm: number, vyNorm: number, offsetX = 0, offsetY = 0): void {
    if (!this.isDragging) return;
    this.dragTargetX = Math.max(-1, Math.min(1, vxNorm));
    this.dragTargetY = Math.max(-1, Math.min(1, vyNorm));
    this.dragOffsetX = Math.max(-22, Math.min(22, offsetX));
    this.dragOffsetY = Math.max(-16, Math.min(16, offsetY));
  }

  endDrag(): void {
    if (!this.isDragging) return;
    this.isDragging = false;
    this.dragTargetX = 0;
    this.dragTargetY = 0;
    this.dragOffsetX = 0;
    this.dragOffsetY = 0;
    this.physics.impulse(120, -0.55);
    const prev = this.stateMachine.getState();
    if (this.stateMachine.setState("landing", true)) {
      this.emit({ type: "stateChange", prevState: prev, state: "landing", atMs: Date.now() });
    }
  }

  handleClick(worldX: number, worldY: number, isDoubleClick = false): boolean {
    if (!this.isPointInCharacter(worldX, worldY)) return false;

    // Determine clicked zone (cream crown vs face/body vs paws)
    let zone: "body" | "cream" | "face" | "paw" = "body";
    if (worldY < 245) zone = "cream";
    else if (Math.abs(worldX - 230) > 62 && worldY > 280) zone = "paw";
    else if (worldY < 295) zone = "face";

    this.emit({ type: "click", zone, atMs: Date.now() });
    this.manualState = null;

    if (isDoubleClick) {
      this.playMotion("wave");
    } else if (zone === "cream") {
      this.playMotion("surprised");
    } else if (zone === "paw") {
      this.playMotion("wave");
    } else {
      this.playMotion("happy");
    }
    return true;
  }

  isPointInCharacter(worldX: number, worldY: number): boolean {
    return worldX >= 100 && worldX <= 360 && worldY >= 120 && worldY <= 360;
  }

  /** Whether Bingo currently needs 60fps active rendering (non-calm states / physics / transitions). */
  isActiveMotion(): boolean {
    const s = this.stateMachine.getState();
    return (
      s !== "idle" && s !== "sleep"
    ) || Math.abs(this.params.current.CreamSwayR) > 0.4 || Math.abs(this.params.current.BodySquash) > 0.02;
  }

  // ---------------- Frame Update & Rendering ----------------

  update(dt: number, pose?: Pose): void {
    // Sync PoseEngine sleep / petting / gaze if not overridden by explicit manual state
    if (pose) {
      if (pose.sleeping && !this.lastPoseSleep && !this.isDragging && !this.manualState) {
        this.stateMachine.setState("sleep");
      } else if (!pose.sleeping && this.lastPoseSleep && this.stateMachine.getState() === "sleep" && !this.manualState) {
        this.stateMachine.setState("idle");
      }
      this.lastPoseSleep = pose.sleeping;

      if (pose.petting > 0.1 && !this.isDragging) {
        this.params.setOverride("CheekBlush", 0.9 + pose.petting * 0.45, 0.85);
        this.pettingOverrideActive = true;
      } else if (this.pettingOverrideActive) {
        this.params.clearOverride("CheekBlush");
        this.pettingOverrideActive = false;
      }

      if (!this.isHovered && (Math.abs(pose.gaze.x - this.lastPoseGazeX) > 0.05 || Math.abs(pose.gaze.y - this.lastPoseGazeY) > 0.05)) {
        this.lastPoseGazeX = pose.gaze.x;
        this.lastPoseGazeY = pose.gaze.y;
        if (Math.abs(pose.gaze.x) > 0.1 || Math.abs(pose.gaze.y) > 0.1) {
          this.lookAt(pose.gaze.x / 7, pose.gaze.y / 5);
        } else {
          this.clearLookAt();
        }
      }
    }

    if (!this.animationEnabled) {
      const def = createDefaultParameters();
      for (const k of ALL_PARAMETER_NAMES) this.params.current[k] = def[k];
      if (this.rig) {
        this.lastSkelPose = evaluateSkeletonAndMeshes(this.rig, this.params.current);
      }
      return;
    }

    const smOut = this.stateMachine.step(dt, this.reducedMotion);
    if (smOut.stateChanged) {
      if (smOut.stateChanged.next === "idle") this.manualState = null;
      this.emit({
        type: "stateChange",
        prevState: smOut.stateChanged.prev,
        state: smOut.stateChanged.next,
        atMs: Date.now(),
      });
    }
    if (smOut.motionEnded) {
      this.emit({ type: "motionEnd", motion: smOut.motionEnded, atMs: Date.now() });
    }

    const targets = smOut.targets;
    targets.DragX = this.dragTargetX;
    targets.DragY = this.dragTargetY;

    // Keyboard & mouse activity feedback on Bingo's body, gaze, smile, and cream bounce
    if (pose && !this.isDragging && !this.reducedMotion && !pose.sleeping && !pose.paused) {
      let newestFlash = this.lastFlashAt;
      for (const [, at] of pose.flashes) {
        if (at > newestFlash) newestFlash = at;
      }
      if (newestFlash > this.lastFlashAt) {
        this.lastFlashAt = newestFlash;
        this.typingPulseBoost = 1;
        const dir = pose.trunk.x >= 0 ? 1 : -1;
        this.physics.impulse(28 * dir, -0.09);
      }
      this.typingPulseBoost = Math.max(0, this.typingPulseBoost - dt * 5.5);

      const typingFactor = Math.max(pose.keyboardReady, pose.pressed.size > 0 ? 0.75 : 0, pose.anonymousTyping ? 1 : 0);
      if (typingFactor > 0.04) {
        targets.BodyAngle += pose.trunk.x * 0.22;
        targets.BodyBounce += this.typingPulseBoost * 5.5 + typingFactor * 2.5;
        targets.BodySquash -= this.typingPulseBoost * 0.05;
        targets.MouthSmile = Math.min(1, targets.MouthSmile + 0.28 * typingFactor);
        targets.MouthOpen = Math.max(targets.MouthOpen, 0.25 * typingFactor + this.typingPulseBoost * 0.18);
        if (!this.isHovered) {
          targets.EyeLookY = Math.max(targets.EyeLookY, 0.36 * typingFactor);
          targets.EyeLookX += Math.max(-0.55, Math.min(0.55, pose.trunk.x / 28)) * typingFactor;
        }
      }
      if (pose.mouseReach > 0.05) {
        targets.BodyAngle -= 4.2 * pose.mouseReach;
        if (!this.isHovered) {
          targets.EyeLookX = Math.max(-0.85, targets.EyeLookX - 0.35 * pose.mouseReach);
          targets.EyeLookY = Math.max(targets.EyeLookY, 0.28 * pose.mouseReach);
        }
      }
    }

    // Smooth continuous parameter interpolation
    const responsiveness = this.isDragging ? 22 : 14;
    this.params.smoothTowards(targets, dt, responsiveness);

    // Clear residual physics sway before stepping secondary motion accumulator
    const solved: BingoParameters = { ...this.params.current };
    this.physics.step(solved, dt, this.reducedMotion);

    // Copy physics outputs back cleanly into parameter snapshot for inspection
    this.params.current.CreamSwayL = solved.CreamSwayL;
    this.params.current.CreamSwayC = solved.CreamSwayC;
    this.params.current.CreamSwayR = solved.CreamSwayR;
    this.params.current.HandAngleL = solved.HandAngleL;
    this.params.current.HandAngleR = solved.HandAngleR;

    // Evaluate skeleton & meshes (paw IK active during calm states or whenever actively typing/mousing)
    if (this.rig) {
      const state = this.stateMachine.getState();
      const isInputActive = Boolean(
        pose && (pose.mouseReach > 0.04 || pose.keyboardReady > 0.05 || pose.pressed.size > 0 || pose.anonymousTyping),
      );
      const allowPawIK =
        pose &&
        (state === "idle" || state === "hover" || isInputActive) &&
        state !== "sleep" &&
        state !== "dragging" &&
        !this.isDragging &&
        !this.reducedMotion;
      const ik = allowPawIK ? poseToPawIK(pose) : undefined;
      this.lastSkelPose = evaluateSkeletonAndMeshes(this.rig, solved, ik);
    }
  }

  drawBack(ctx: CanvasRenderingContext2D): void {
    if (!this.rig || !this.lastSkelPose) return;
    ctx.save();
    if (this.dragOffsetX !== 0 || this.dragOffsetY !== 0) {
      ctx.translate(this.dragOffsetX, this.dragOffsetY);
    }
    this.renderer.drawPass(ctx, this.rig, this.lastSkelPose, "back");
    ctx.restore();
  }

  drawFront(ctx: CanvasRenderingContext2D): void {
    if (!this.rig || !this.lastSkelPose) return;
    ctx.save();
    if (this.dragOffsetX !== 0 || this.dragOffsetY !== 0) {
      ctx.translate(this.dragOffsetX, this.dragOffsetY);
    }
    this.renderer.drawPass(ctx, this.rig, this.lastSkelPose, "front");
    ctx.restore();
  }

  /** 在 Bingo ↔ 猫推走交接动画帧中渲染 Bingo（含伸右手爪把猫推出去的弹性 IK） */
  drawPushHandover(
    ctx: CanvasRenderingContext2D,
    state: PushBingoState,
    pass: "back" | "front" | "all",
    pose: Pose,
  ): void {
    if (!this.rig || state.alpha <= 0.01) return;

    let skelPose: BingoSkeletonPose;
    if (pass === "front" && this.pushCache?.state === state) {
      skelPose = this.pushCache.skelPose;
    } else {
      const w = Math.max(0, Math.min(1, state.working));
      const params = w > 0 ? lerpBingoParams(state.params, this.params.current, w) : state.params;

      let ik: PawIKTargets | undefined;
      if (state.pawTargetWorld && state.pawWeight > 0.01) {
        const localTarget = {
          x: BINGO_WORLD_ANCHOR_X + (state.pawTargetWorld.x - state.x) / Math.max(0.25, state.scaleX),
          y: BINGO_WORLD_ANCHOR_Y + (state.pawTargetWorld.y - state.y) / Math.max(0.25, state.scaleY),
        };
        ik = {
          rightWorld: localTarget,
          rightWeight: Math.max(0, Math.min(1, state.pawWeight)),
          leftWeight: 0,
          mouseReach: 0,
        };
      } else if (state.passMode === "split" && w > 0.01 && !this.reducedMotion) {
        const rawIk = poseToPawIK(pose);
        if (rawIk) {
          ik = {
            ...rawIk,
            leftWeight: rawIk.leftWeight * w,
            rightWeight: rawIk.rightWeight * w,
          };
        }
      }

      skelPose = evaluateSkeletonAndMeshes(this.rig, params, ik);
      this.pushCache = pass === "back" ? { state, skelPose } : null;
    }

    ctx.save();
    ctx.globalAlpha *= state.alpha;
    ctx.translate(state.x, state.y);
    if (state.tilt !== 0) ctx.rotate(state.tilt);
    ctx.scale(state.scaleX, state.scaleY);
    ctx.translate(-BINGO_WORLD_ANCHOR_X, -BINGO_WORLD_ANCHOR_Y);
    this.renderer.drawPass(ctx, this.rig, skelPose, pass);
    ctx.restore();
  }

  hitRegions(): EllipseRegion[] {
    if (this.rig && this.lastSkelPose) {
      return computeBingoHitRegions(this.rig, this.lastSkelPose);
    }
    return [
      { x: 112, y: 185, width: 236, height: 155, kind: "ellipse" },
      { x: 135, y: 125, width: 195, height: 95, kind: "ellipse" },
    ];
  }

  dispose(): void {
    if (this.lipSyncTimer !== null) {
      globalThis.clearTimeout(this.lipSyncTimer);
      this.lipSyncTimer = null;
    }
    this.listeners.clear();
    this.renderer.dispose();
  }
}
