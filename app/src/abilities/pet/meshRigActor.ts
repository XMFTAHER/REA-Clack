import type { HitZoneSpec, PetCapabilities, PetManifestV1 } from "../../types/petManifest";
import { isMeshRigAssets } from "../../types/petManifest";
import type { EllipseRegion } from "../../types/protocol";
import type { Pose } from "../pose/pose";
import { GenericParameterStore } from "./meshParameters";
import { GenericPhysics } from "./meshPhysics";
import { GenericMeshRenderer } from "./meshRenderer";
import {
  assetToWorldGeneric,
  computeGenericHitRegions,
  evaluateGenericSkeletonAndMeshes,
  poseToGenericPawIK,
  resolveStageAlignment,
} from "./meshSkeleton";
import { GenericStateMachine } from "./meshStateMachine";
import type {
  GenericAnimationsData,
  GenericAtlasData,
  GenericRigData,
  GenericSkeletonPose,
  MeshRigAssets,
  PawIKTargets,
  ResolvedStageAlignment,
  SignalBindingRule,
  WalkingMetaData,
} from "./meshTypes";
import type { PetActor, PetActorEvent, PetAgentEvent, PetTransform } from "./petActor";
import type { NormalizedPetSignals } from "./signals";

export const DEFAULT_FALLBACK_ANIMATIONS: GenericAnimationsData = {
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

export type AssetResolver = (relPath: string) => string;

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`Failed to load pet asset ${url}: ${res.status}`);
  }
  return (await res.json()) as T;
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to decode pet image ${url}`));
    img.src = url;
  });
}

function lerpParams(
  a: Readonly<Record<string, number>>,
  b: Readonly<Record<string, number>>,
  t: number,
  keys: readonly string[],
): Record<string, number> {
  if (t <= 0) return { ...a };
  if (t >= 1) return { ...b };
  const out: Record<string, number> = {};
  for (const k of keys) {
    const va = a[k] ?? 0;
    const vb = b[k] ?? va;
    out[k] = va + (vb - va) * t;
  }
  return out;
}

function clamp(v: number, min?: number, max?: number): number {
  let out = v;
  if (typeof min === "number") out = Math.max(min, out);
  if (typeof max === "number") out = Math.min(max, out);
  return out;
}

export interface MeshRigActorOptions {
  manifest: PetManifestV1;
  resolveAssetUrl?: AssetResolver;
  renderer?: GenericMeshRenderer;
  onDispose?: () => void;
}

/**
 * 通用数据驱动 2D 骨骼网格角色（MeshRigActor）：
 * 通过 manifest + rig.json（`boneBindings`、`physicsChains`、`signalMap`、`opacityRule`、`morphRule`、`pawIK`）
 * 统一驱动 Bingo、粉色小猪及任意用户导入的 2D 骨骼宠物，零硬编码动物分支。
 */
export class MeshRigActor implements PetActor {
  readonly id: string;
  readonly manifest: PetManifestV1;
  readonly capabilities: PetCapabilities;

  private readonly resolveUrl: AssetResolver;
  private readonly renderer: GenericMeshRenderer;
  private readonly onDisposeCb?: () => void;

  private rig: GenericRigData | null = null;
  private animationsData: GenericAnimationsData = DEFAULT_FALLBACK_ANIMATIONS;
  private walkingMeta: WalkingMetaData | null = null;
  private walkingImages: HTMLImageElement[] = [];
  private alignment: ResolvedStageAlignment;
  private stateMachine: GenericStateMachine;
  private params: GenericParameterStore;
  private lastSolvedParams: Record<string, number> = {};
  private physics = new GenericPhysics();
  private lastSkelPose: GenericSkeletonPose | null = null;
  private pushCache: { transform: PetTransform; skelPose: GenericSkeletonPose } | null = null;
  private listeners = new Set<(ev: PetActorEvent) => void>();

  private ready = false;
  private disposed = false;
  private loadError: Error | null = null;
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
  private manualState: string | null = null;
  private lastPoseSleep = false;
  private pettingOverrideActive = false;
  private lastPoseGazeX = 0;
  private lastPoseGazeY = 0;
  private lastFlashAt = 0;
  private typingPulseBoost = 0;
  private lipSyncTimer: number | null = null;
  private lastSignals: NormalizedPetSignals | null = null;
  private activeSignalOverrides = new Set<string>();

  constructor(options: MeshRigActorOptions) {
    this.id = options.manifest.id;
    this.manifest = options.manifest;
    this.capabilities = options.manifest.capabilities;
    this.resolveUrl =
      options.resolveAssetUrl ?? ((rel) => `/assets/pets/${options.manifest.id}/${rel}`);
    this.renderer = options.renderer ?? new GenericMeshRenderer(1280);
    this.onDisposeCb = options.onDispose;
    this.alignment = resolveStageAlignment(options.manifest.stageAlignment);
    this.stateMachine = new GenericStateMachine(DEFAULT_FALLBACK_ANIMATIONS);
    this.params = new GenericParameterStore(DEFAULT_FALLBACK_ANIMATIONS.parameters);
  }

  init(): Promise<void> {
    if (this.disposed || this.ready) return Promise.resolve();
    if (this.loadingPromise) return this.loadingPromise;
    if (!isMeshRigAssets(this.manifest.assets)) {
      return Promise.resolve();
    }

    const assetsSpec = this.manifest.assets;
    const loadMain = Promise.all([
      fetchJson<GenericRigData>(this.resolveUrl(assetsSpec.rig)),
      fetchJson<GenericAtlasData>(this.resolveUrl(assetsSpec.atlas)),
      fetchJson<GenericAnimationsData>(this.resolveUrl(assetsSpec.animations)),
      loadImage(this.resolveUrl(assetsSpec.atlasImage)),
    ]);

    const loadWalk =
      assetsSpec.walkingMeta && assetsSpec.walkingFrames && assetsSpec.walkingFrames.length > 0
        ? Promise.all([
            fetchJson<WalkingMetaData>(this.resolveUrl(assetsSpec.walkingMeta)),
            Promise.all(assetsSpec.walkingFrames.map((f) => loadImage(this.resolveUrl(f)))),
          ]).catch(() => null)
        : Promise.resolve(null);

    this.loadingPromise = Promise.all([loadMain, loadWalk])
      .then(([[rig, atlas, animations, image], walk]) => {
        if (this.disposed) return;
        this.loadError = null;
        this.applyAssets({
          rig,
          atlas,
          animations,
          image,
          ...(walk ? { walkingMeta: walk[0], walkingImages: walk[1] } : {}),
        });
      })
      .catch((err) => {
        const wrapped = err instanceof Error ? err : new Error(String(err));
        this.loadError = wrapped;
        this.loadingPromise = null;
        throw wrapped;
      });

    return this.loadingPromise;
  }

  getLoadError(): Error | null {
    return this.loadError;
  }

  applyAssets(assets: MeshRigAssets): void {
    this.rig = assets.rig;
    this.animationsData = assets.animations;
    this.walkingMeta = assets.walkingMeta ?? null;
    this.walkingImages = assets.walkingImages ?? [];
    this.alignment = resolveStageAlignment(this.manifest.stageAlignment, assets.rig);
    this.stateMachine.setAnimations(assets.animations);
    this.params.syncFromAnimations(assets.animations);
    this.lastSolvedParams = { ...this.params.current };
    this.physics.setChains(assets.rig.physicsChains);
    this.renderer.setAtlasImage(assets.image);
    this.loadError = null;
    this.ready = true;
  }

  isReady(): boolean {
    return !this.disposed && this.ready && this.rig !== null;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  getAlignment(): ResolvedStageAlignment {
    return this.alignment;
  }

  getRendererBackend(): "webgl" | "canvas2d" | "none" {
    return this.renderer.backend;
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

  setState(state: string): void {
    const prev = this.stateMachine.getState();
    this.manualState = state === "idle" ? null : state;
    const restart = state === "wave" || state === "surprised" || state === "landing";
    if (this.stateMachine.setState(state, restart)) {
      this.emit({ type: "stateChange", prevState: prev, state, atMs: Date.now() });
    }
  }

  getState(): string {
    return this.stateMachine.getState();
  }

  playMotion(motion: string): void {
    this.emit({ type: "motionStart", motion, atMs: Date.now() });
    const diff = this.stateMachine.playMotion(motion);
    const kick = this.animationsData.motions?.[motion]?.physicsKick;
    if (kick) {
      this.physics.impulse(kick.sway ?? 0, kick.squash ?? 0);
    } else if (motion === "surprised" || motion === "bounce") {
      this.physics.impulse(110, 0.45);
    } else if (motion === "wave") {
      this.physics.impulse(45, 0.15);
    } else {
      this.physics.impulse(35, 0.12);
    }
    if (diff) {
      this.emit({ type: "stateChange", prevState: diff.prev, state: diff.next, atMs: Date.now() });
    }
  }

  setExpression(expression: string): void {
    this.stateMachine.setExpression(expression);
    this.emit({ type: "expressionChange", expression, atMs: Date.now() });
  }

  getExpression(): string {
    return this.stateMachine.getExpression();
  }

  lookAt(x: number, y: number): void {
    if (!this.capabilities.gazeTracking) return;
    this.stateMachine.lookAt(x, y);
  }

  clearLookAt(): void {
    this.stateMachine.clearLookAt();
  }

  setParameter(name: string, value: number, weight = 1): void {
    this.params.setOverride(name, value, weight);
  }

  clearParameterOverride(name?: string): void {
    this.params.clearOverride(name);
  }

  getParameters(): Readonly<Record<string, number>> {
    return this.lastSolvedParams;
  }

  setLipSync(openness: number, smile?: number): void {
    if (!this.capabilities.lipSync) return;
    const clampedOpen = Math.max(0, Math.min(1, openness));
    if (this.lipSyncTimer !== null) {
      globalThis.clearTimeout(this.lipSyncTimer);
      this.lipSyncTimer = null;
    }
    const isDiscrete = this.capabilities.mouthMode === "discrete";
    const mouthParam = isDiscrete
      ? (this.params.getRange("ParamMouthState") ? "ParamMouthState" : "MouthOpen")
      : (this.params.getRange("MouthOpen") ? "MouthOpen" : "ParamMouthState");
    const smileParam = this.params.getRange("MouthSmile") ? "MouthSmile" : null;

    if (clampedOpen <= 0.05) {
      this.params.clearOverride(mouthParam);
      if (smileParam) this.params.clearOverride(smileParam);
      return;
    }

    this.params.setOverride(mouthParam, isDiscrete ? 1 : clampedOpen, 1);
    if (smileParam && typeof smile === "number") {
      this.params.setOverride(smileParam, Math.max(-1, Math.min(1, smile)), 0.8);
    }
    this.lipSyncTimer = globalThis.setTimeout(() => {
      this.params.clearOverride(mouthParam);
      if (smileParam) this.params.clearOverride(smileParam);
      this.lipSyncTimer = null;
    }, 260) as unknown as number;
  }

  dispatchAgentEvent(event: PetAgentEvent): void {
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

  onEvent(cb: (ev: PetActorEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private emit(ev: PetActorEvent): void {
    for (const cb of this.listeners) cb(ev);
  }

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
    if (!this.capabilities.dragPhysics) return;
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

  private resolveHitZoneCenter(z: HitZoneSpec): { cx: number; cy: number; rx: number; ry: number } {
    const bonePos = z.bone ? this.lastSkelPose?.bonePositions.get(z.bone) : undefined;
    const baseAsset = bonePos ?? {
      x: this.alignment.sourceSize.w * 0.5,
      y: this.alignment.groundAnchor.y * 0.65,
    };
    if (z.space === "world") {
      const wCenter = assetToWorldGeneric(baseAsset.x, baseAsset.y, this.alignment);
      return {
        cx: wCenter.x + (z.offset?.x ?? 0),
        cy: wCenter.y + (z.offset?.y ?? 0),
        rx: z.rx,
        ry: z.ry,
      };
    }
    const wCenter = assetToWorldGeneric(
      baseAsset.x + (z.offset?.x ?? 0),
      baseAsset.y + (z.offset?.y ?? 0),
      this.alignment,
    );
    return {
      cx: wCenter.x,
      cy: wCenter.y,
      rx: z.rx * this.alignment.assetToWorld,
      ry: z.ry * this.alignment.assetToWorld,
    };
  }

  handleClick(worldX: number, worldY: number, isDoubleClick = false): boolean {
    if (!this.capabilities.clickReactions) return false;
    if (!this.isPointInCharacter(worldX, worldY)) return false;

    let matchedZone: HitZoneSpec | null = null;
    let bestDist = Infinity;
    for (const z of this.manifest.interactions.hitZones) {
      const { cx, cy, rx, ry } = this.resolveHitZoneCenter(z);
      const nx = (worldX - cx) / Math.max(1, rx);
      const ny = (worldY - cy) / Math.max(1, ry);
      const d2 = nx * nx + ny * ny;
      if (d2 <= 1.25 && d2 < bestDist) {
        bestDist = d2;
        matchedZone = z;
      }
    }

    // 兜底分区判定（当 manifest 未配置 hitZones 或未直接命中精确椭圆时）
    let zoneId = matchedZone?.id ?? "body";
    if (!matchedZone) {
      if (worldY < 245) zoneId = "head";
      else if (Math.abs(worldX - this.alignment.worldAnchor.x) > 62 && worldY > 280) zoneId = "paw";
    }

    this.emit({ type: "click", zone: zoneId, atMs: Date.now() });
    this.manualState = null;

    const motion = isDoubleClick
      ? (this.manifest.interactions.onDoubleClick ?? "wave")
      : (matchedZone?.action ?? matchedZone?.onClickMotion ?? "happy");
    this.playMotion(motion);
    return true;
  }

  isPointInCharacter(worldX: number, worldY: number): boolean {
    const regions = this.hitRegions();
    for (const r of regions) {
      const cx = r.x + r.width * 0.5;
      const cy = r.y + r.height * 0.5;
      const rx = Math.max(1, r.width * 0.5);
      const ry = Math.max(1, r.height * 0.5);
      const nx = (worldX - cx) / rx;
      const ny = (worldY - cy) / ry;
      if (nx * nx + ny * ny <= 1.15) return true;
    }
    return false;
  }

  isActiveMotion(): boolean {
    const s = this.stateMachine.getState();
    if (s !== "idle" && s !== "sleep" && s !== "sleeping") return true;
    for (const ch of this.rig?.physicsChains ?? []) {
      if (!ch || typeof ch !== "object") continue;
      const val = this.lastSolvedParams[ch.param] ?? this.params.current[ch.param] ?? 0;
      if (Math.abs(val) > 0.4) return true;
    }
    if (Math.abs(this.lastSolvedParams.CreamSwayR ?? 0) > 0.4) return true;
    if (Math.abs(this.lastSolvedParams.BodySquash ?? 0) > 0.02) return true;
    return false;
  }

  private applySignalMap(
    rules: SignalBindingRule[],
    signals: NormalizedPetSignals,
    targets: Record<string, number>,
    syncOverrides = true,
  ): void {
    if (!Array.isArray(rules)) return;
    const isSleepOrPaused = signals.sleeping > 0.5 || signals.paused > 0.5;
    const nextOverrides = new Set<string>();
    for (const rule of rules) {
      if (!rule || typeof rule !== "object") continue;
      if (rule.whenActive && isSleepOrPaused) continue;
      if (rule.whenNotHovering && this.isHovered) continue;
      if (rule.whenNotDragging && this.isDragging) continue;

      const sigVal = signals[rule.signal] ?? 0;
      if (typeof rule.threshold === "number" && Math.abs(sigVal) <= rule.threshold) {
        continue;
      }
      if (
        (rule.signal === "gazeX" || rule.signal === "gazeY") &&
        rule.op === "set" &&
        typeof rule.threshold !== "number" &&
        Math.abs(sigVal) <= 0.015
      ) {
        continue;
      }

      const raw = sigVal * rule.scale + (rule.offset ?? 0);
      const val = clamp(raw, rule.clampMin, rule.clampMax);
      const cur = targets[rule.param] ?? 0;
      const r = this.params.getRange(rule.param);
      const clampedVal = (next: number) => (r ? Math.max(r.min, Math.min(r.max, next)) : next);

      if (rule.op === "max") {
        targets[rule.param] = clampedVal(Math.max(cur, val));
      } else if (rule.op === "min") {
        targets[rule.param] = clampedVal(Math.min(cur, val));
      } else if (rule.op === "set") {
        targets[rule.param] = clampedVal(val);
      } else if (rule.op === "override") {
        const nextVal = clampedVal(val);
        targets[rule.param] = nextVal;
        if (syncOverrides) {
          this.params.setOverride(rule.param, nextVal, 0.85);
          nextOverrides.add(rule.param);
        }
      } else {
        targets[rule.param] = clampedVal(cur + val);
      }
    }
    if (syncOverrides) {
      for (const prevParam of this.activeSignalOverrides) {
        if (!nextOverrides.has(prevParam)) {
          this.params.clearOverride(prevParam);
        }
      }
      this.activeSignalOverrides = nextOverrides;
    }
  }

  private applyLegacyBingoSignals(
    signals: NormalizedPetSignals,
    pose: Pose | undefined,
    targets: Record<string, number>,
  ): void {
    if ("DragX" in targets) targets.DragX = this.dragTargetX;
    if ("DragY" in targets) targets.DragY = this.dragTargetY;

    if (!pose || this.isDragging || this.reducedMotion || pose.sleeping || pose.paused) return;

    const typingFactor = signals.typingActivity;
    if (typingFactor > 0.04) {
      if ("BodyAngle" in targets) targets.BodyAngle = (targets.BodyAngle ?? 0) + pose.trunk.x * 0.22;
      if ("BodyBounce" in targets) {
        targets.BodyBounce = (targets.BodyBounce ?? 0) + this.typingPulseBoost * 5.5 + typingFactor * 2.5;
      }
      if ("BodySquash" in targets) targets.BodySquash = (targets.BodySquash ?? 0) - this.typingPulseBoost * 0.05;
      if ("MouthSmile" in targets) targets.MouthSmile = Math.min(1, (targets.MouthSmile ?? 0) + 0.28 * typingFactor);
      if ("MouthOpen" in targets) {
        targets.MouthOpen = Math.max(targets.MouthOpen ?? 0, 0.25 * typingFactor + this.typingPulseBoost * 0.18);
      }
      if (!this.isHovered) {
        if ("EyeLookY" in targets) targets.EyeLookY = Math.max(targets.EyeLookY ?? 0, 0.36 * typingFactor);
        if ("EyeLookX" in targets) {
          targets.EyeLookX = (targets.EyeLookX ?? 0) + Math.max(-0.55, Math.min(0.55, pose.trunk.x / 28)) * typingFactor;
        }
      }
    }
    if (signals.mouseReach > 0.05) {
      if ("BodyAngle" in targets) targets.BodyAngle = (targets.BodyAngle ?? 0) - 4.2 * signals.mouseReach;
      if (!this.isHovered) {
        if ("EyeLookX" in targets) targets.EyeLookX = Math.max(-0.85, (targets.EyeLookX ?? 0) - 0.35 * signals.mouseReach);
        if ("EyeLookY" in targets) targets.EyeLookY = Math.max(targets.EyeLookY ?? 0, 0.28 * signals.mouseReach);
      }
    }
  }

  update(dt: number, signals: NormalizedPetSignals, pose?: Pose): void {
    const mergedSignals: NormalizedPetSignals = {
      ...signals,
      dragX: this.isDragging ? this.dragTargetX : signals.dragX,
      dragY: this.isDragging ? this.dragTargetY : signals.dragY,
      dragging: this.isDragging ? 1 : signals.dragging,
    };

    if (pose) {
      if (pose.sleeping && !this.lastPoseSleep && !this.isDragging && !this.manualState) {
        this.stateMachine.setState("sleep");
      } else if (
        !pose.sleeping &&
        this.lastPoseSleep &&
        (this.stateMachine.getState() === "sleep" || this.stateMachine.getState() === "sleeping") &&
        !this.manualState
      ) {
        this.stateMachine.setState("idle");
      }
      this.lastPoseSleep = pose.sleeping;

      let newestFlash = this.lastFlashAt;
      for (const [, at] of pose.flashes) {
        if (at > newestFlash) newestFlash = at;
      }
      if (newestFlash > this.lastFlashAt) {
        this.lastFlashAt = newestFlash;
        this.typingPulseBoost = 1;
        if (!this.isDragging && !this.reducedMotion && !pose.sleeping && !pose.paused) {
          const dir = pose.trunk.x >= 0 ? 1 : -1;
          this.physics.impulse(28 * dir, -0.09);
        }
      }
      this.typingPulseBoost = Math.max(0, this.typingPulseBoost - dt * 5.5);
      mergedSignals.typingPulse = Math.max(mergedSignals.typingPulse, this.typingPulseBoost);

      if (!this.rig?.signalMap || this.rig.signalMap.length === 0) {
        const petResp = this.manifest.interactions.pettingResponse;
        const petParam = petResp?.param ?? (this.params.getRange("CheekBlush") ? "CheekBlush" : undefined);
        if (petParam && pose.petting > 0.1 && !this.isDragging) {
          const val = petResp?.value ?? 0.9 + pose.petting * 0.45;
          this.params.setOverride(petParam, val, petResp?.weight ?? 0.85);
          this.pettingOverrideActive = true;
        } else if (petParam && this.pettingOverrideActive) {
          this.params.clearOverride(petParam);
          this.pettingOverrideActive = false;
        }
      }

      if (
        !this.isHovered &&
        (Math.abs(pose.gaze.x - this.lastPoseGazeX) > 0.05 ||
          Math.abs(pose.gaze.y - this.lastPoseGazeY) > 0.05)
      ) {
        this.lastPoseGazeX = pose.gaze.x;
        this.lastPoseGazeY = pose.gaze.y;
        if (Math.abs(pose.gaze.x) > 0.1 || Math.abs(pose.gaze.y) > 0.1) {
          this.lookAt(pose.gaze.x / 7, pose.gaze.y / 5);
        } else {
          this.clearLookAt();
        }
      }
    }

    this.lastSignals = mergedSignals;

    if (!this.animationEnabled) {
      this.params.resetToDefaults();
      this.lastSolvedParams = { ...this.params.current };
      if (this.rig) {
        this.lastSkelPose = evaluateGenericSkeletonAndMeshes(this.rig, this.lastSolvedParams, {
          align: this.alignment,
          state: this.stateMachine.getState(),
          time: this.stateMachine.getTotalTime(),
          signals: mergedSignals,
        });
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
    if (this.rig?.signalMap && this.rig.signalMap.length > 0) {
      this.applySignalMap(this.rig.signalMap, mergedSignals, targets);
    } else {
      this.applyLegacyBingoSignals(mergedSignals, pose, targets);
    }

    const responsiveness = this.isDragging ? 22 : 14;
    this.params.smoothTowards(targets, dt, responsiveness);

    // 物理偏移仅写入当帧求解快照 `solved`（不污染基础 ParameterStore.current，避免跨帧物理积分反馈）
    const solved: Record<string, number> = { ...this.params.current };
    const ranges: Record<string, { min: number; max: number }> = {};
    for (const k of this.params.getParameterNames()) {
      const r = this.params.getRange(k);
      if (r) ranges[k] = r;
    }
    this.physics.step(solved, dt, this.reducedMotion, ranges);
    this.lastSolvedParams = solved;

    if (this.rig) {
      const state = this.stateMachine.getState();
      const isInputActive = Boolean(
        pose &&
          (pose.mouseReach > 0.04 ||
            pose.keyboardReady > 0.05 ||
            pose.pressed.size > 0 ||
            pose.anonymousTyping),
      );
      const allowPawIK =
        this.capabilities.pawIK !== false &&
        pose &&
        (state === "idle" || state === "hover" || isInputActive) &&
        state !== "sleep" &&
        state !== "sleeping" &&
        state !== "dragging" &&
        !this.isDragging &&
        !this.reducedMotion;
      const ik = allowPawIK ? poseToGenericPawIK(pose) : undefined;
      this.lastSkelPose = evaluateGenericSkeletonAndMeshes(this.rig, solved, {
        ik,
        align: this.alignment,
        state,
        time: this.stateMachine.getTotalTime(),
        signals: mergedSignals,
      });
    }
  }

  drawBack(ctx: CanvasRenderingContext2D): void {
    if (!this.rig || !this.lastSkelPose) return;
    ctx.save();
    if (this.dragOffsetX !== 0 || this.dragOffsetY !== 0) {
      ctx.translate(this.dragOffsetX, this.dragOffsetY);
    }
    this.renderer.drawPass(ctx, this.rig, this.lastSkelPose, "back", this.alignment);
    ctx.restore();
  }

  drawFront(ctx: CanvasRenderingContext2D): void {
    if (!this.rig || !this.lastSkelPose) return;
    ctx.save();
    if (this.dragOffsetX !== 0 || this.dragOffsetY !== 0) {
      ctx.translate(this.dragOffsetX, this.dragOffsetY);
    }
    this.renderer.drawPass(ctx, this.rig, this.lastSkelPose, "front", this.alignment);
    ctx.restore();
  }

  drawWithTransform(
    ctx: CanvasRenderingContext2D,
    transform: PetTransform,
    pass: "back" | "front" | "all",
    pose: Pose,
  ): void {
    if (transform.alpha <= 0.01) return;

    // 5 帧行走序列精灵（如粉色小猪在交接走入/退出时）
    if (
      transform.useWalkingSprite &&
      this.walkingImages.length > 0 &&
      this.walkingMeta
    ) {
      if (pass === "front") return;
      const fps = this.walkingMeta.fps || 10;
      const idx =
        Math.abs(Math.floor((transform.walkingPhase ?? 0) * fps)) % this.walkingImages.length;
      const img = this.walkingImages[idx];
      if (img && img.complete) {
        const fw = this.walkingMeta.frameSize.w || 512;
        const fh = this.walkingMeta.frameSize.h || 512;
        const gy = this.walkingMeta.groundLineY || fh * 0.9;
        const worldScale = this.alignment.assetToWorld * 1.65;
        const dw = fw * worldScale;
        const dh = fh * worldScale;
        const bobY = Math.sin((transform.walkingPhase ?? 0) * fps * Math.PI * 0.8) * 2.5;
        ctx.save();
        ctx.globalAlpha *= transform.alpha;
        ctx.translate(transform.x, transform.y + bobY);
        if (transform.tilt !== 0) ctx.rotate(transform.tilt);
        ctx.scale((transform.facing ?? 1) * transform.scaleX, transform.scaleY);
        ctx.drawImage(img, -dw * 0.5, -gy * worldScale, dw, dh);
        ctx.restore();
        return;
      }
    }

    if (!this.rig) return;

    let skelPose: GenericSkeletonPose;
    if (pass === "front" && this.pushCache?.transform === transform) {
      skelPose = this.pushCache.skelPose;
    } else {
      const w = Math.max(0, Math.min(1, transform.working));
      const baseDefaults = this.params.createDefaults();
      const overrideMerged: Record<string, number> = {
        ...baseDefaults,
        ...(transform.paramOverrides ?? {}),
      };
      // 如果使用信号覆盖（通用宠物交接），通过 signalMap 转译到目标参数
      if (transform.signalOverrides && this.rig.signalMap) {
        const syntheticSignals: NormalizedPetSignals = {
          ...(this.lastSignals ?? {
            gazeX: 0,
            gazeY: 0,
            headYaw: 0,
            headPitch: 0,
            breath: 0,
            blink: 0,
            sleeping: 0,
            privacy: 0,
            paused: 0,
            petting: 0,
            typingActivity: 0,
            typingPulse: 0,
            typingLeanX: 0,
            mouseReach: 0,
            dragX: 0,
            dragY: 0,
            mouthOpen: 0,
            mouthSmile: 0,
            tail: 0,
            earLeft: 0,
            earRight: 0,
            hover: 0,
            dragging: 0,
          }),
          ...transform.signalOverrides,
        };
        this.applySignalMap(this.rig.signalMap, syntheticSignals, overrideMerged, false);
      }

      const params =
        w > 0
          ? lerpParams(overrideMerged, this.params.current, w, this.params.getParameterNames())
          : overrideMerged;

      let ik: PawIKTargets | undefined;
      if (transform.pawTargetWorld && (transform.pawWeight ?? 0) > 0.01) {
        // 将世界目标先绕 (transform.x, transform.y) 逆旋转再逆缩放，映射回角色局部世界坐标系
        const dx = transform.pawTargetWorld.x - transform.x;
        const dy = transform.pawTargetWorld.y - transform.y;
        const cos = transform.tilt !== 0 ? Math.cos(-transform.tilt) : 1;
        const sin = transform.tilt !== 0 ? Math.sin(-transform.tilt) : 0;
        const rx = dx * cos - dy * sin;
        const ry = dx * sin + dy * cos;
        const localTarget = {
          x: this.alignment.worldAnchor.x + rx / Math.max(0.25, transform.scaleX),
          y: this.alignment.worldAnchor.y + ry / Math.max(0.25, transform.scaleY),
        };
        const pw = Math.max(0, Math.min(1, transform.pawWeight ?? 0));
        ik = {
          ...(transform.pawSide === "left"
            ? { leftWorld: localTarget, leftWeight: pw, rightWeight: 0 }
            : { rightWorld: localTarget, rightWeight: pw, leftWeight: 0 }),
          mouseReach: 0,
        };
      } else if (pass !== "all" && w > 0.01 && !this.reducedMotion && this.capabilities.pawIK !== false) {
        const rawIk = poseToGenericPawIK(pose);
        if (rawIk) {
          ik = {
            ...rawIk,
            leftWeight: rawIk.leftWeight * w,
            rightWeight: rawIk.rightWeight * w,
          };
        }
      }

      skelPose = evaluateGenericSkeletonAndMeshes(this.rig, params, {
        ik,
        align: this.alignment,
        state: this.stateMachine.getState(),
        time: this.stateMachine.getTotalTime(),
        signals: this.lastSignals ?? undefined,
      });
      this.pushCache = pass === "back" ? { transform, skelPose } : null;
    }

    ctx.save();
    ctx.globalAlpha *= transform.alpha;
    ctx.translate(transform.x, transform.y);
    if (transform.tilt !== 0) ctx.rotate(transform.tilt);
    ctx.scale(transform.scaleX, transform.scaleY);
    ctx.translate(-this.alignment.worldAnchor.x, -this.alignment.worldAnchor.y);
    this.renderer.drawPass(ctx, this.rig, skelPose, pass, this.alignment);
    ctx.restore();
  }

  hitRegions(): EllipseRegion[] {
    if (this.rig && this.lastSkelPose) {
      return computeGenericHitRegions(
        this.rig,
        this.lastSkelPose,
        this.manifest.interactions.hitZones,
        this.alignment,
      );
    }
    return [
      { x: 112, y: 185, width: 236, height: 155, kind: "ellipse" },
      { x: 135, y: 125, width: 195, height: 95, kind: "ellipse" },
    ];
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.lipSyncTimer !== null) {
      globalThis.clearTimeout(this.lipSyncTimer);
      this.lipSyncTimer = null;
    }
    this.listeners.clear();
    this.renderer.dispose();
    this.onDisposeCb?.();
  }
}
