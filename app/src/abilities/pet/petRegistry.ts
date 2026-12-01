import type { PetManifestV1, PetPackSummary, ReapetBundleV1 } from "../../types/petManifest";
import { isBuiltinPetId, isProceduralCatAssets } from "../../types/petManifest";
import { MeshRigActor, type AssetResolver } from "./meshRigActor";
import type { PetActor } from "./petActor";
import { bundleToObjectUrls, validateReapetBundle } from "./petPackCodec";
import {
  HUANGZONGZI_PALETTE,
  ProceduralCatActor,
  type ExtendedCatPalette,
} from "./proceduralCatActor";

/** 内置兜底清单（在测试或静态 manifest 加载完成前提供立即可用的角色定义） */
export const DEFAULT_BUILTIN_MANIFESTS: Record<string, PetManifestV1> = {
  bingo: {
    schemaVersion: 1,
    id: "bingo",
    name: "Bingo（冰狗）",
    subtitle: "2D 骨骼软陶",
    rendererKind: "mesh-rig",
    avatar: "avatar.svg",
    assets: {
      rig: "bingo.rig.json",
      atlas: "bingo_atlas.json",
      atlasImage: "bingo_atlas.png",
      animations: "bingo.animations.json",
    },
    stageAlignment: {
      sourceSize: { w: 1024, h: 1024 },
      groundAnchor: { x: 512, y: 886 },
      assetToWorld: 0.285,
      worldAnchor: { x: 230, y: 335 },
      renderMargin: 320,
      providesOwnShadow: true,
    },
    capabilities: {
      pawIK: true,
      gazeTracking: true,
      mouthMode: "continuous",
      lipSync: true,
      dragPhysics: true,
      clickReactions: true,
      wireframeDebug: true,
      walkingSprite: false,
      states: [
        "idle",
        "hover",
        "happy",
        "wave",
        "thinking",
        "talking",
        "surprised",
        "sleep",
        "dragging",
        "landing",
      ],
      expressions: ["neutral", "happy", "surprised", "sleepy", "thinking", "wink", "talking"],
      motions: ["wave", "happy", "surprised", "bounce", "nod"],
    },
    interactions: {
      hitZones: [
        { id: "body", bone: "Body", offset: { x: 0, y: -195 }, rx: 122, ry: 68, space: "world", action: "happy" },
        { id: "cream_l", bone: "Cream_L_Tip", offset: { x: 0, y: 40 }, rx: 56, ry: 52, space: "world", action: "surprised" },
        { id: "cream_c", bone: "Cream_C_Tip", offset: { x: 0, y: 40 }, rx: 56, ry: 52, space: "world", action: "surprised" },
        { id: "cream_r", bone: "Cream_R_Tip", offset: { x: 0, y: 40 }, rx: 56, ry: 58, space: "world", action: "surprised" },
        { id: "paw_l", bone: "Hand_L", rx: 28, ry: 28, space: "world", action: "wave" },
        { id: "paw_r", bone: "Hand_R", rx: 28, ry: 28, space: "world", action: "wave" },
      ],
      onDoubleClick: "wave",
      typingFallback: "none",
      pettingResponse: { param: "CheekBlush", weight: 0.85 },
    },
    handover: {
      style: "push-squish",
    },
  },
  pig: {
    schemaVersion: 1,
    id: "pig",
    name: "粉色小猪",
    subtitle: "Live2D 骨骼网格",
    rendererKind: "mesh-rig",
    avatar: "avatar.svg",
    assets: {
      rig: "rig.json",
      atlas: "atlas.json",
      atlasImage: "atlas.png",
      animations: "animations.json",
      walkingMeta: "walking/walking.json",
      walkingFrames: [
        "walking/walk_01.png",
        "walking/walk_02.png",
        "walking/walk_03.png",
        "walking/walk_04.png",
        "walking/walk_05.png",
      ],
    },
    stageAlignment: {
      sourceSize: { w: 1024, h: 1024 },
      groundAnchor: { x: 512, y: 872 },
      targetWorldHeight: 270,
      assetToWorld: 0.31,
      worldAnchor: { x: 230, y: 335 },
      renderMargin: 320,
      providesOwnShadow: false,
    },
    capabilities: {
      pawIK: true,
      gazeTracking: true,
      mouthMode: "discrete",
      lipSync: true,
      dragPhysics: true,
      clickReactions: true,
      wireframeDebug: true,
      walkingSprite: true,
      states: [
        "idle",
        "hover",
        "happy",
        "wave",
        "thinking",
        "talking",
        "surprised",
        "sleep",
        "dragging",
        "landing",
      ],
      expressions: ["normal", "typing", "sleeping"],
      motions: ["wave", "happy", "surprised", "bounce", "nod"],
    },
    interactions: {
      hitZones: [
        { id: "ear_l", bone: "Ear_Left", rx: 95, ry: 95, action: "surprised" },
        { id: "ear_r", bone: "Ear_Right", rx: 95, ry: 95, action: "surprised" },
        { id: "nose", bone: "Nose", rx: 90, ry: 75, action: "happy" },
        { id: "belly", bone: "Body_Deformer", offset: { x: 0, y: 60 }, rx: 220, ry: 180, action: "bounce" },
        { id: "paw_l", bone: "Paw_Left", rx: 90, ry: 90, action: "wave" },
        { id: "paw_r", bone: "Paw_Right", rx: 90, ry: 90, action: "wave" },
      ],
      onDoubleClick: "wave",
      typingFallback: "none",
    },
    handover: {
      style: "push-squish",
    },
  },
  black: {
    schemaVersion: 1,
    id: "black",
    name: "黑猫",
    subtitle: "经典矢量手绘",
    rendererKind: "procedural-cat",
    avatar: "avatar.svg",
    assets: {
      palette: "palette.json",
      duelVoice: "/assets/duel.wav",
    },
    stageAlignment: {
      sourceSize: { w: 564, h: 480 },
      groundAnchor: { x: 230, y: 330 },
      assetToWorld: 1,
      worldAnchor: { x: 230, y: 330 },
      providesOwnShadow: false,
    },
    capabilities: {
      pawIK: false,
      gazeTracking: true,
      mouthMode: "none",
      lipSync: false,
      dragPhysics: false,
      clickReactions: false,
      wireframeDebug: false,
      states: ["idle", "typing", "mouse", "sleeping", "privacy", "paused"],
      expressions: [],
      motions: [],
    },
    interactions: {
      hitZones: [],
      typingFallback: "none",
    },
    handover: {
      style: "cat-duel",
      duelGroup: "cat",
      voiceAudio: "/assets/duel.wav",
    },
  },
  siamese: {
    schemaVersion: 1,
    id: "siamese",
    name: "暹罗猫",
    subtitle: "经典矢量手绘",
    rendererKind: "procedural-cat",
    avatar: "avatar.svg",
    assets: {
      palette: "palette.json",
      duelVoice: "/assets/duel.wav",
    },
    stageAlignment: {
      sourceSize: { w: 564, h: 480 },
      groundAnchor: { x: 230, y: 330 },
      assetToWorld: 1,
      worldAnchor: { x: 230, y: 330 },
      providesOwnShadow: false,
    },
    capabilities: {
      pawIK: false,
      gazeTracking: true,
      mouthMode: "none",
      lipSync: false,
      dragPhysics: false,
      clickReactions: false,
      wireframeDebug: false,
      states: ["idle", "typing", "mouse", "sleeping", "privacy", "paused"],
      expressions: [],
      motions: [],
    },
    interactions: {
      hitZones: [],
      typingFallback: "none",
    },
    handover: {
      style: "cat-duel",
      duelGroup: "cat",
      voiceAudio: "/assets/duel.wav",
    },
  },
};

const LEGACY_HUANGZONGZI_MANIFEST: PetManifestV1 = {
  ...DEFAULT_BUILTIN_MANIFESTS.siamese!,
  id: "huangzongzi",
  name: "黄粽子",
  subtitle: "虎斑猫（经典兼容）",
};

interface RegisteredPackEntry {
  summary: PetPackSummary;
  resolveUrl: AssetResolver;
  revoke?: () => void;
  bundleLoader?: () => Promise<ReapetBundleV1>;
  initialPalette?: ExtendedCatPalette;
}

const MAX_CACHED_MESH_ACTORS = 3;

export class StalePackLoadError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StalePackLoadError";
  }
}

/**
 * 宠物包注册表：
 * 管理内置宠物（`/assets/pets/{id}/pet.manifest.json`）与用户导入的 `.reapet` 宠物包，
 * 负责实例化 `PetActor`、防并发乱序恢复、有界 LRU 显存回收，并在卸载/删除时释放 Blob ObjectURL。
 */
export class PetRegistry {
  private packs = new Map<string, RegisteredPackEntry>();
  private actors = new Map<string, PetActor>();
  private pinnedActorIds = new Set<string>(["bingo"]);
  private meshActorLru: string[] = [];
  private packGenerations = new Map<string, number>();
  private inflightInits = new Map<string, Promise<PetActor>>();
  private activeBreedId: string | null = null;
  private builtinsLoaded = false;
  private disposed = false;

  constructor(private readonly basePetsUrl = "/assets/pets") {
    this.seedBuiltinDefaults();
  }

  private bumpGeneration(id: string): number {
    const next = (this.packGenerations.get(id) ?? 0) + 1;
    this.packGenerations.set(id, next);
    return next;
  }

  private touchActorLru(id: string): void {
    this.meshActorLru = this.meshActorLru.filter((x) => x !== id);
    this.meshActorLru.push(id);
  }

  setActiveBreed(id: string | null): void {
    this.activeBreedId = id;
  }

  /** 释放最久未使用的非保护 MeshRigActor（释放其 WebGL 上下文），保留其清单条目以便再次切回时重建 */
  evictInactiveMeshActors(keepIds: ReadonlySet<string> = new Set()): void {
    if (this.disposed) return;
    // 若由后台较晚完成的非当前角色加载触发，则绝不驱逐当前选中的激活角色
    if (this.activeBreedId !== null && !keepIds.has(this.activeBreedId)) {
      return;
    }
    let activeMeshCount = 0;
    for (const actor of this.actors.values()) {
      if (actor.manifest.rendererKind === "mesh-rig") activeMeshCount += 1;
    }
    if (activeMeshCount <= MAX_CACHED_MESH_ACTORS) return;

    for (const candidateId of [...this.meshActorLru]) {
      if (activeMeshCount <= MAX_CACHED_MESH_ACTORS) break;
      if (
        this.pinnedActorIds.has(candidateId) ||
        keepIds.has(candidateId) ||
        candidateId === this.activeBreedId ||
        this.inflightInits.has(candidateId)
      ) {
        continue;
      }
      const actor = this.actors.get(candidateId);
      if (!actor || actor.manifest.rendererKind !== "mesh-rig") continue;
      actor.dispose();
      this.actors.delete(candidateId);
      this.meshActorLru = this.meshActorLru.filter((x) => x !== candidateId);
      activeMeshCount -= 1;
    }
  }

  private seedBuiltinDefaults(): void {
    const bingoLegacyResolve: AssetResolver = (rel) => `/assets/bingo/${rel}`;
    this.packs.set("bingo", {
      summary: {
        id: "bingo",
        name: DEFAULT_BUILTIN_MANIFESTS.bingo!.name,
        subtitle: DEFAULT_BUILTIN_MANIFESTS.bingo!.subtitle,
        rendererKind: "mesh-rig",
        builtin: true,
        manifest: DEFAULT_BUILTIN_MANIFESTS.bingo!,
      },
      resolveUrl: bingoLegacyResolve,
    });

    for (const id of ["pig", "black", "siamese"] as const) {
      const m = DEFAULT_BUILTIN_MANIFESTS[id]!;
      this.packs.set(id, {
        summary: {
          id,
          name: m.name,
          subtitle: m.subtitle,
          rendererKind: m.rendererKind,
          builtin: true,
          avatarDataUrl: m.avatar ? `${this.basePetsUrl}/${id}/${m.avatar}` : undefined,
          manifest: m,
        },
        resolveUrl: (rel) => `${this.basePetsUrl}/${id}/${rel}`,
      });
    }
  }

  /** 从 `/assets/pets/index.json` 与各自 `pet.manifest.json` 加载内置宠物清单 */
  async loadBuiltins(): Promise<void> {
    if (this.disposed || this.builtinsLoaded) return;
    if (typeof fetch !== "function") {
      this.builtinsLoaded = true;
      return;
    }

    let ids: string[] = ["bingo", "pig", "black", "siamese"];
    try {
      const idxRes = await fetch(`${this.basePetsUrl}/index.json`);
      if (this.disposed) return;
      if (idxRes.ok) {
        const parsed = (await idxRes.json()) as unknown;
        if (Array.isArray(parsed) && parsed.every((x) => typeof x === "string")) {
          ids = parsed;
        }
      }
    } catch {
      // 无静态索引时保留默认列表
    }

    await Promise.all(
      ids.map(async (id) => {
        try {
          const res = await fetch(`${this.basePetsUrl}/${id}/pet.manifest.json`);
          if (this.disposed || !res.ok) return;
          const manifest = (await res.json()) as PetManifestV1;
          if (this.disposed || !manifest || manifest.schemaVersion !== 1 || manifest.id !== id) return;
          const prevEntry = this.packs.get(id);
          const preserveExternalActor = id === "bingo" && this.actors.has(id);
          if (!preserveExternalActor) {
            const existingActor = this.actors.get(id);
            if (existingActor) {
              existingActor.dispose();
              this.actors.delete(id);
            }
          }
          this.packs.set(id, {
            summary: {
              id,
              name: manifest.name,
              subtitle: manifest.subtitle,
              rendererKind: manifest.rendererKind,
              builtin: true,
              avatarDataUrl: manifest.avatar
                ? `${this.basePetsUrl}/${id}/${manifest.avatar}`
                : undefined,
              manifest,
            },
            resolveUrl: preserveExternalActor && prevEntry
              ? prevEntry.resolveUrl
              : (rel) => `${this.basePetsUrl}/${id}/${rel}`,
          });
        } catch {
          // 保留回退条目
        }
      }),
    );

    if (!this.disposed) {
      this.builtinsLoaded = true;
    }
  }

  registerBundle(bundle: ReapetBundleV1): PetPackSummary {
    return this.applyBundleRegistration(bundle, true);
  }

  private applyBundleRegistration(bundle: ReapetBundleV1, clearInflight: boolean): PetPackSummary {
    if (this.disposed) {
      throw new Error("PetRegistry 已销毁，拒绝注册宠物包");
    }
    const check = validateReapetBundle(bundle);
    if (!check.ok) {
      throw new Error(check.error);
    }
    const { manifest } = check;
    this.bumpGeneration(manifest.id);
    if (clearInflight) {
      this.inflightInits.delete(manifest.id);
    }
    const prev = this.packs.get(manifest.id);
    if (prev?.revoke) prev.revoke();
    const prevActor = this.actors.get(manifest.id);
    if (prevActor) {
      prevActor.dispose();
      this.actors.delete(manifest.id);
    }

    let initialPalette: ExtendedCatPalette | undefined;
    if (manifest.rendererKind === "procedural-cat" && isProceduralCatAssets(manifest.assets)) {
      const bytes = check.decodedFiles.get(manifest.assets.palette);
      if (bytes) {
        try {
          const parsed = JSON.parse(new TextDecoder("utf-8").decode(bytes)) as Partial<ExtendedCatPalette>;
          if (parsed && typeof parsed.fur === "string" && typeof parsed.edge === "string") {
            initialPalette = {
              fur: parsed.fur,
              edge: parsed.edge,
              iris: typeof parsed.iris === "string" ? parsed.iris : "#4ba3c3",
              whisker: typeof parsed.whisker === "string" ? parsed.whisker : "#fffdf7",
              ...(typeof parsed.point === "string" ? { point: parsed.point } : {}),
              ...(typeof parsed.tabby === "boolean" ? { tabby: parsed.tabby } : {}),
              ...(typeof parsed.stripe === "string" ? { stripe: parsed.stripe } : {}),
            };
          }
        } catch {
          // ignore
        }
      }
    }

    const urlSet = bundleToObjectUrls(bundle);
    const summary: PetPackSummary = {
      id: manifest.id,
      name: manifest.name,
      subtitle: manifest.subtitle,
      rendererKind: manifest.rendererKind,
      builtin: isBuiltinPetId(manifest.id),
      ...(urlSet.avatarDataUrl ? { avatarDataUrl: urlSet.avatarDataUrl } : {}),
      manifest,
    };

    this.packs.set(manifest.id, {
      summary,
      resolveUrl: urlSet.resolveUrl,
      revoke: urlSet.revoke,
      ...(initialPalette ? { initialPalette } : {}),
    });
    return summary;
  }

  registerSummary(
    summary: PetPackSummary,
    bundleLoader?: () => Promise<ReapetBundleV1>,
  ): void {
    if (this.disposed) return;
    const id = summary.id;
    const existing = this.packs.get(id);
    if (existing && existing.summary.builtin && summary.builtin) {
      return;
    }
    this.bumpGeneration(id);
    this.inflightInits.delete(id);
    if (existing?.revoke) existing.revoke();
    const prevActor = this.actors.get(id);
    if (prevActor) {
      prevActor.dispose();
      this.actors.delete(id);
    }
    this.packs.set(id, {
      summary,
      resolveUrl: (rel) => `${this.basePetsUrl}/${id}/${rel}`,
      bundleLoader,
    });
  }

  unregister(id: string): void {
    if (isBuiltinPetId(id)) return;
    this.bumpGeneration(id);
    this.inflightInits.delete(id);
    const actor = this.actors.get(id);
    if (actor) {
      actor.dispose();
      this.actors.delete(id);
    }
    this.meshActorLru = this.meshActorLru.filter((x) => x !== id);
    const entry = this.packs.get(id);
    if (entry?.revoke) entry.revoke();
    this.packs.delete(id);
  }

  has(id: string): boolean {
    return this.packs.has(id) || id === "huangzongzi";
  }

  getSummary(id: string): PetPackSummary | undefined {
    const found = this.packs.get(id);
    if (found) return found.summary;
    if (id === "huangzongzi") {
      return {
        id: "huangzongzi",
        name: LEGACY_HUANGZONGZI_MANIFEST.name,
        subtitle: LEGACY_HUANGZONGZI_MANIFEST.subtitle,
        rendererKind: "procedural-cat",
        builtin: true,
        manifest: LEGACY_HUANGZONGZI_MANIFEST,
      };
    }
    return undefined;
  }

  listSummaries(): PetPackSummary[] {
    return Array.from(this.packs.values()).map((e) => e.summary);
  }

  /** 将已激活的外部 actor 实例注入注册表（供测试或 BingoController 兼容桥接使用） */
  setActor(id: string, actor: PetActor): void {
    if (this.disposed) return;
    this.pinnedActorIds.add(id);
    const prev = this.actors.get(id);
    if (prev && prev !== actor) prev.dispose();
    this.actors.set(id, actor);
  }

  /** 获取或按需创建某宠物 ID 对应的 `PetActor` 实例 */
  getOrCreateActor(id: string): PetActor {
    const existing = this.actors.get(id);
    if (existing) {
      if (!existing.isDisposed?.()) {
        if (existing.manifest.rendererKind === "mesh-rig") this.touchActorLru(id);
        return existing;
      }
      this.actors.delete(id);
    }

    if (id === "huangzongzi") {
      const cat = new ProceduralCatActor({
        manifest: LEGACY_HUANGZONGZI_MANIFEST,
        initialPalette: HUANGZONGZI_PALETTE,
      });
      if (!this.disposed) this.actors.set(id, cat);
      return cat;
    }

    const entry = this.packs.get(id);
    if (!entry) {
      if (id !== "bingo" && this.packs.has("bingo")) {
        return this.getOrCreateActor("bingo");
      }
      const fallback = DEFAULT_BUILTIN_MANIFESTS.bingo!;
      const actor = new MeshRigActor({ manifest: fallback });
      if (!this.disposed) this.actors.set(id, actor);
      return actor;
    }

    const { summary } = entry;
    if (summary.manifest.rendererKind === "procedural-cat") {
      const cat = new ProceduralCatActor({
        manifest: summary.manifest,
        resolveAssetUrl: entry.resolveUrl,
        ...(entry.initialPalette ? { initialPalette: entry.initialPalette } : {}),
      });
      if (!this.disposed) this.actors.set(id, cat);
      return cat;
    }

    const mesh = new MeshRigActor({
      manifest: summary.manifest,
      resolveAssetUrl: entry.resolveUrl,
    });
    if (!this.disposed) {
      this.actors.set(id, mesh);
      this.touchActorLru(id);
      this.evictInactiveMeshActors(new Set([id]));
    }
    return mesh;
  }

  /** 若该包是通过摘要延迟注册的，加载其完整 `.reapet` 资源并初始化 Actor（按 id 去重并发加载并带删除/销毁竞态保护） */
  ensureActorInitialized(id: string): Promise<PetActor> {
    if (this.disposed) {
      return Promise.reject(new StalePackLoadError("PetRegistry 已销毁"));
    }
    const existing = this.inflightInits.get(id);
    if (existing) {
      return existing;
    }

    const task = (async (): Promise<PetActor> => {
      const genAtStart = this.packGenerations.get(id) ?? 0;
      const entry = this.packs.get(id);
      if (entry && entry.bundleLoader && !entry.revoke) {
        const bundle = await entry.bundleLoader();
        // 若等待期间包被删除/替换或注册表已销毁，绝不恢复已删条目或泄漏 Blob URL
        if (
          this.disposed ||
          !this.packs.has(id) ||
          (this.packGenerations.get(id) ?? 0) !== genAtStart
        ) {
          throw new StalePackLoadError(`宠物包 '${id}' 在加载完成前已被移除或失效`);
        }
        this.applyBundleRegistration(bundle, false);
      }

      if (this.disposed) {
        throw new StalePackLoadError("PetRegistry 已销毁");
      }

      const actor = this.getOrCreateActor(id);
      const genAfterBundle = this.packGenerations.get(id) ?? 0;
      await actor.init();

      if (
        this.disposed ||
        actor.isDisposed?.() ||
        this.actors.get(id) !== actor ||
        (this.packGenerations.get(id) ?? 0) !== genAfterBundle
      ) {
        actor.dispose();
        throw new StalePackLoadError(`宠物包 '${id}' 初始化期间已被移除、驱逐或失效`);
      }
      return actor;
    })();

    this.inflightInits.set(id, task);
    return task.finally(() => {
      if (this.inflightInits.get(id) === task) {
        this.inflightInits.delete(id);
      }
    });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.inflightInits.clear();
    for (const id of this.packs.keys()) {
      this.bumpGeneration(id);
    }
    for (const actor of this.actors.values()) {
      actor.dispose();
    }
    this.actors.clear();
    this.meshActorLru = [];
    for (const entry of this.packs.values()) {
      if (entry.revoke) entry.revoke();
    }
    this.packs.clear();
  }
}
