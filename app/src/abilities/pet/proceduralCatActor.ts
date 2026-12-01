import type { PetCapabilities, PetManifestV1 } from "../../types/petManifest";
import { isBuiltinPetId, isProceduralCatAssets } from "../../types/petManifest";
import type { EllipseRegion } from "../../types/protocol";
import { drawWalkingCat, type WalkCat } from "../character/cat/handover";
import { CAT_BREEDS, type CatPalette } from "../character/cat/palette";
import { sittingHitRegions } from "../character/cat/shared";
import {
  drawCatArm,
  drawCatHead,
  drawSittingCatBack,
  drawSittingCatFront,
} from "../character/cat/sitting";
import { defaultPose, type Pose } from "../pose/pose";
import type { PetActor, PetActorEvent, PetTransform } from "./petActor";
import type { NormalizedPetSignals } from "./signals";

export type ExtendedCatPalette = CatPalette;

export const HUANGZONGZI_PALETTE: ExtendedCatPalette = {
  fur: "#dfa155",
  edge: "#5c3f1d",
  iris: "#e6c34d",
  whisker: "#f7eedc",
  tabby: true,
  stripe: "#8f571e",
};

function fallbackPaletteForId(id: string): ExtendedCatPalette {
  if (id === "black") return { ...CAT_BREEDS.black };
  if (id === "huangzongzi") return { ...HUANGZONGZI_PALETTE };
  return { ...CAT_BREEDS.siamese };
}

export interface ProceduralCatActorOptions {
  manifest: PetManifestV1;
  resolveAssetUrl?: (relPath: string) => string;
  initialPalette?: ExtendedCatPalette;
  onDispose?: () => void;
}

/**
 * 程序化坐姿猫角色适配器：
 * 包装 sitting.ts / palette.ts 实现统一 `PetActor` 接口，
 * 支持自定义 `palette.json`（含虎斑 `tabby` 条纹）与 `typingFallback` 微反应。
 */
export class ProceduralCatActor implements PetActor {
  readonly id: string;
  readonly manifest: PetManifestV1;
  readonly capabilities: PetCapabilities;

  private readonly resolveUrl: (relPath: string) => string;
  private readonly onDisposeCb?: () => void;

  private palette: ExtendedCatPalette;
  private readonly hasInitialPalette: boolean;
  private ready = true;
  private disposed = false;
  private loadingPromise: Promise<void> | null = null;
  private lastPose: Pose = defaultPose();
  private lastSignals: NormalizedPetSignals | null = null;
  private reducedMotion = false;
  private animationEnabled = true;
  private listeners = new Set<(ev: PetActorEvent) => void>();

  constructor(options: ProceduralCatActorOptions) {
    this.id = options.manifest.id;
    this.manifest = options.manifest;
    this.capabilities = options.manifest.capabilities;
    this.resolveUrl =
      options.resolveAssetUrl ?? ((rel) => `/assets/pets/${options.manifest.id}/${rel}`);
    this.onDisposeCb = options.onDispose;
    this.hasInitialPalette = Boolean(options.initialPalette);
    this.palette = options.initialPalette ?? fallbackPaletteForId(options.manifest.id);
  }

  private applyPaletteJson(json: Partial<ExtendedCatPalette>): boolean {
    if (!json || typeof json.fur !== "string" || typeof json.edge !== "string") {
      return false;
    }
    this.palette = {
      fur: json.fur,
      edge: json.edge,
      iris: typeof json.iris === "string" ? json.iris : this.palette.iris,
      whisker: typeof json.whisker === "string" ? json.whisker : this.palette.whisker,
      ...(typeof json.point === "string" ? { point: json.point } : {}),
      ...(typeof json.tabby === "boolean" ? { tabby: json.tabby } : {}),
      ...(typeof json.stripe === "string" ? { stripe: json.stripe } : {}),
    };
    return true;
  }

  init(): Promise<void> {
    if (this.disposed || this.hasInitialPalette) {
      this.ready = true;
      return Promise.resolve();
    }
    if (this.loadingPromise) return this.loadingPromise;
    if (!isProceduralCatAssets(this.manifest.assets)) {
      return Promise.resolve();
    }
    const paletteUrl = this.resolveUrl(this.manifest.assets.palette);
    if (paletteUrl.startsWith("data:")) {
      try {
        const commaIdx = paletteUrl.indexOf(",");
        const meta = commaIdx >= 0 ? paletteUrl.slice(0, commaIdx) : "";
        const payload = commaIdx >= 0 ? paletteUrl.slice(commaIdx + 1) : "";
        const rawText = meta.includes(";base64")
          ? atob(payload)
          : decodeURIComponent(payload);
        const json = JSON.parse(rawText) as Partial<ExtendedCatPalette>;
        if (this.applyPaletteJson(json) || isBuiltinPetId(this.id)) {
          this.ready = true;
          return Promise.resolve();
        }
        return Promise.reject(new Error(`自定义猫角色 '${this.id}' 色板格式无效`));
      } catch (err) {
        if (isBuiltinPetId(this.id)) {
          this.ready = true;
          return Promise.resolve();
        }
        return Promise.reject(err);
      }
    }

    this.loadingPromise = fetch(paletteUrl)
      .then(async (res) => {
        if (!res.ok) {
          if (!isBuiltinPetId(this.id)) {
            throw new Error(`加载自定义猫角色 '${this.id}' 色板失败 (HTTP ${res.status})`);
          }
          return;
        }
        const json = (await res.json()) as Partial<ExtendedCatPalette>;
        if (!this.applyPaletteJson(json) && !isBuiltinPetId(this.id)) {
          throw new Error(`自定义猫角色 '${this.id}' 色板缺少 fur/edge`);
        }
      })
      .catch((err) => {
        if (!isBuiltinPetId(this.id)) {
          throw err;
        }
        // 内置猫保持回退色板
      })
      .finally(() => {
        this.ready = true;
      });
    return this.loadingPromise;
  }

  isReady(): boolean {
    return this.ready;
  }

  getPalette(): ExtendedCatPalette {
    return this.palette;
  }

  setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
  }

  setAnimationEnabled(enabled: boolean): void {
    this.animationEnabled = enabled;
  }

  onEvent(cb: (ev: PetActorEvent) => void): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  private applyTypingFallback(pose: Pose, signals: NormalizedPetSignals): Pose {
    if (this.reducedMotion || !this.animationEnabled) return pose;
    const fb = this.manifest.interactions.typingFallback ?? "none";
    if (fb === "none" || signals.typingPulse <= 0.01) return pose;

    const p = signals.typingPulse;
    if (fb === "ear-twitch") {
      return {
        ...pose,
        earLeft: pose.earLeft + p * 0.25,
        earRight: pose.earRight - p * 0.25,
      };
    }
    if (fb === "nod") {
      return {
        ...pose,
        headPitch: pose.headPitch + p * 0.14,
      };
    }
    if (fb === "bounce") {
      return {
        ...pose,
        trunk: { x: pose.trunk.x, y: pose.trunk.y + p * 3.5 },
      };
    }
    return pose;
  }

  update(_dt: number, signals: NormalizedPetSignals, pose?: Pose): void {
    this.lastSignals = signals;
    const base = pose ?? defaultPose();
    this.lastPose = this.applyTypingFallback(base, signals);
  }

  private anchorOffset(): { x: number; y: number } {
    const a = this.manifest.stageAlignment.worldAnchor;
    return a ? { x: a.x - 231, y: a.y - 330 } : { x: 0, y: 0 };
  }

  drawBack(ctx: CanvasRenderingContext2D): void {
    if (this.disposed) return;
    const off = this.anchorOffset();
    if (off.x !== 0 || off.y !== 0) {
      ctx.save();
      ctx.translate(off.x, off.y);
      drawSittingCatBack(ctx, this.lastPose, this.palette);
      ctx.restore();
      return;
    }
    drawSittingCatBack(ctx, this.lastPose, this.palette);
  }

  drawFront(ctx: CanvasRenderingContext2D): void {
    if (this.disposed) return;
    const off = this.anchorOffset();
    if (off.x !== 0 || off.y !== 0) {
      ctx.save();
      ctx.translate(off.x, off.y);
      drawSittingCatFront(ctx, this.lastPose, this.palette);
      ctx.restore();
      return;
    }
    drawSittingCatFront(ctx, this.lastPose, this.palette);
  }

  drawWithTransform(
    ctx: CanvasRenderingContext2D,
    transform: PetTransform,
    pass: "back" | "front" | "all",
    pose: Pose,
  ): void {
    if (this.disposed || transform.alpha <= 0.01) return;

    // 走入/退场时使用原版四足行走猫（保留自定义色板）
    if (transform.useWalkingSprite) {
      if (pass === "front") return;
      const walkCat: WalkCat = {
        breed: this.id === "siamese" ? "siamese" : "black",
        palette: this.palette,
        x: transform.x,
        y: transform.y,
        stand: 1,
        heading: transform.facing ?? 1,
        look: transform.signalOverrides?.gazeX ?? 0.5,
        pitch: 0,
        tension: Math.min(1, Math.abs(transform.paramOverrides?.tension ?? 0.7)),
        lean: transform.paramOverrides?.lean ?? 0.6,
        stride: 0.75,
        step: ((transform.walkingPhase ?? 0) * Math.PI * 2.4),
        crouch: transform.paramOverrides?.crouch ?? 0,
        working: transform.working,
      };
      ctx.save();
      ctx.globalAlpha *= transform.alpha;
      drawWalkingCat(ctx, walkCat);
      ctx.restore();
      return;
    }

    const w = Math.max(0, Math.min(1, transform.working));
    const base = defaultPose();
    const ov = transform.paramOverrides ?? {};
    const look = ov.look ?? (transform.signalOverrides?.gazeX ?? 0);
    const tension = ov.tension ?? 0;
    const pushBack = ov.pushBack ?? 0;
    const pawLift = transform.y < 328 ? 16 : 0;

    const lerp = (a: number, b: number) => a + (b - a) * w;
    const blendedPose: Pose = {
      ...base,
      headYaw: lerp(look, pose.headYaw),
      headPitch: lerp(0, pose.headPitch),
      gaze: {
        x: lerp(look * 10, pose.gaze.x),
        y: lerp(0, pose.gaze.y),
      },
      earLeft: lerp(-0.22 * tension, pose.earLeft),
      earRight: lerp(-0.22 * tension, pose.earRight),
      left: {
        x: lerp(209 - 10 * tension - 26 * pushBack, pose.left.x),
        y: lerp(322 - 22 * tension - 34 * pushBack - pawLift, pose.left.y),
        vx: 0,
        vy: 0,
      },
      right: {
        x: lerp(250 + 8 * tension, pose.right.x),
        y: lerp(323 - 14 * tension - pawLift, pose.right.y),
        vx: 0,
        vy: 0,
      },
      keyboardReady: pose.keyboardReady * w,
      mouseReach: pose.mouseReach * w,
      closed: pose.closed * w,
    };

    ctx.save();
    ctx.globalAlpha *= transform.alpha;
    ctx.translate(transform.x, transform.y);
    if (transform.tilt !== 0) ctx.rotate(transform.tilt);
    if (transform.scaleX !== 1 || transform.scaleY !== 1) {
      ctx.scale(transform.scaleX, transform.scaleY);
    }
    ctx.translate(-231, -330);

    if (pass === "back" || pass === "all") {
      drawSittingCatBack(ctx, blendedPose, this.palette);
    }
    if (pass === "front") {
      drawSittingCatFront(ctx, blendedPose, this.palette);
    } else if (pass === "all") {
      drawCatArm(ctx, blendedPose, "left", this.palette);
      drawCatArm(ctx, blendedPose, "right", this.palette);
      drawCatHead(ctx, blendedPose, this.palette, tension * 0.55);
    }

    ctx.restore();
  }

  hitRegions(pose: Pose): EllipseRegion[] {
    const regions = sittingHitRegions(pose);
    const off = this.anchorOffset();
    if (off.x === 0 && off.y === 0) return regions;
    return regions.map((r) => ({ ...r, x: r.x + off.x, y: r.y + off.y }));
  }

  isPointInCharacter(worldX: number, worldY: number): boolean {
    for (const r of this.hitRegions(this.lastPose)) {
      const cx = r.x + r.width * 0.5;
      const cy = r.y + r.height * 0.5;
      const rx = Math.max(1, r.width * 0.5);
      const ry = Math.max(1, r.height * 0.5);
      const nx = (worldX - cx) / rx;
      const ny = (worldY - cy) / ry;
      if (nx * nx + ny * ny <= 1.1) return true;
    }
    return false;
  }

  handleClick(worldX: number, worldY: number): boolean {
    if (!this.capabilities.clickReactions) return false;
    if (!this.isPointInCharacter(worldX, worldY)) return false;
    this.emitClick("body");
    return true;
  }

  private emitClick(zone: string): void {
    const ev: PetActorEvent = { type: "click", zone, atMs: Date.now() };
    for (const cb of this.listeners) cb(ev);
  }

  isActiveMotion(): boolean {
    return (this.lastSignals?.typingPulse ?? 0) > 0.05;
  }

  isDisposed(): boolean {
    return this.disposed;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.listeners.clear();
    this.onDisposeCb?.();
  }
}
