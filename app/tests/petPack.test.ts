// @ts-ignore -- @types/node is not installed in devDependencies
import fsRaw from "node:fs";
// @ts-ignore -- @types/node is not installed in devDependencies
import pathRaw from "node:path";
// @ts-ignore -- @types/node is not installed in devDependencies
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CharacterStage } from "../src/abilities/character/characterStage";
import { HandoverDirector, computeGenericPushFrame } from "../src/abilities/pet/handoverDirector";
import type { GenericMeshRenderer } from "../src/abilities/pet/meshRenderer";
import { MeshRigActor } from "../src/abilities/pet/meshRigActor";
import { evaluateGenericSkeletonAndMeshes, poseToGenericPawIK, assetToWorldGeneric } from "../src/abilities/pet/meshSkeleton";
import type { GenericAnimationsData, GenericAtlasData, GenericRigData, WalkingMetaData } from "../src/abilities/pet/meshTypes";
import {
  decodeBase64ToBytes,
  encodeBytesToBase64,
  validateReapetBundle,
} from "../src/abilities/pet/petPackCodec";
import { PetRegistry } from "../src/abilities/pet/petRegistry";
import { ProceduralCatActor } from "../src/abilities/pet/proceduralCatActor";
import { createZeroSignals, poseToNormalizedSignals } from "../src/abilities/pet/signals";
import { PoseEngine } from "../src/abilities/pose/engine";
import { defaultPose, type Pose } from "../src/abilities/pose/pose";
import type { Renderer } from "../src/abilities/scene/renderer";
import { PreviewPetPackAdapter, buildBuiltinReapetBundle } from "../src/adapters/previewPetPackAdapter";
import { PetSessionActivity } from "../src/activities/petSessionActivity";
import type { InputProviderPort, PetGateway, SoundPort, WindowDragPort } from "../src/ports";
import {
  BUILTIN_PET_IDS,
  MAX_BUNDLE_FILES,
  MAX_BUNDLE_FILE_BYTES,
  MAX_RELATIVE_PATH_LENGTH,
  isSafeRelativePath,
  isValidPetId,
  type PetManifestV1,
  type ReapetBundleV1,
} from "../src/types/petManifest";
import { APP_VERSION, type PetInputFrame } from "../src/types/protocol";
import { DEFAULT_SETTINGS } from "../src/types/settings";

const fs = fsRaw as {
  existsSync(p: string): boolean;
  readFileSync(p: string, encoding: "utf8"): string;
  readFileSync(p: string): Uint8Array;
};

const path = pathRaw as {
  resolve(...segments: string[]): string;
  join(...segments: string[]): string;
  dirname(p: string): string;
  sep: string;
};

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PETS_ROOT = path.resolve(TEST_DIR, "../public/assets/pets");

function loadPetJson<T>(petId: string, relPath: string): T {
  return JSON.parse(fs.readFileSync(path.join(PETS_ROOT, petId, relPath), "utf8")) as T;
}

function createMockMeshRenderer(): {
  renderer: GenericMeshRenderer;
  drawCalls: Array<{ pass: string; slots: number; slotNames: string[]; wireframe: boolean }>;
} {
  let wireframe = false;
  const drawCalls: Array<{ pass: string; slots: number; slotNames: string[]; wireframe: boolean }> = [];
  const renderer = {
    backend: "canvas2d" as const,
    setDebugWireframe: (v: boolean) => {
      wireframe = v;
    },
    getDebugWireframe: () => wireframe,
    setAtlasImage: () => {},
    drawPass: (
      _ctx: CanvasRenderingContext2D,
      _rig: GenericRigData,
      skelPose: { deformedSlots: Array<{ slot: { name: string; renderPass: string } }> },
      pass: "back" | "front" | "all",
    ) => {
      const filtered =
        pass === "all"
          ? skelPose.deformedSlots
          : skelPose.deformedSlots.filter((s) => s.slot.renderPass === pass);
      drawCalls.push({
        pass,
        slots: filtered.length,
        slotNames: filtered.map((s) => s.slot.name),
        wireframe,
      });
    },
    dispose: () => {},
  } as unknown as GenericMeshRenderer;
  return { renderer, drawCalls };
}

function createFakeImage(width = 1024, height = 1024): HTMLImageElement {
  return {
    complete: true,
    naturalWidth: width,
    naturalHeight: height,
    width,
    height,
  } as unknown as HTMLImageElement;
}

function createFakeCanvasCtx(): {
  ctx: CanvasRenderingContext2D;
  drawImageCalls: number;
  ops: string[];
} {
  const ops: string[] = [];
  let drawImageCalls = 0;
  const noop = () => {};
  const ctx = {
    save: () => ops.push("save"),
    restore: () => ops.push("restore"),
    translate: noop,
    rotate: noop,
    scale: noop,
    getTransform: () => {
      const m = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0, inverse: () => m, multiply: () => m };
      return m;
    },
    setTransform: noop,
    resetTransform: noop,
    measureText: () => ({ width: 0 }),
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    arc: noop,
    ellipse: noop,
    rect: noop,
    fillRect: noop,
    strokeRect: noop,
    clearRect: noop,
    fill: noop,
    stroke: noop,
    clip: noop,
    drawImage: () => {
      drawImageCalls += 1;
      ops.push("drawImage");
    },
    fillText: noop,
    setLineDash: noop,
    createRadialGradient: () => ({ addColorStop: noop }),
    createLinearGradient: () => ({ addColorStop: noop }),
    globalAlpha: 1,
    fillStyle: "#000",
    strokeStyle: "#000",
    lineWidth: 1,
    lineCap: "round",
    lineJoin: "round",
  } as unknown as CanvasRenderingContext2D;
  return { ctx, get drawImageCalls() { return drawImageCalls; }, ops };
}

function installPublicPetsFetchAndImageStub(): () => void {
  const prevFetch = globalThis.fetch;
  const prevImage = (globalThis as unknown as { Image?: unknown }).Image;
  const prevPath2D = (globalThis as unknown as { Path2D?: unknown }).Path2D;

  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const raw = typeof input === "string" ? input : input.toString();
    if (raw.startsWith("blob:")) {
      return prevFetch(input);
    }
    if (raw.startsWith("data:")) {
      const comma = raw.indexOf(",");
      if (comma === -1) return new Response("Bad Data URL", { status: 400 });
      const meta = raw.slice(5, comma);
      const body = raw.slice(comma + 1);
      if (meta.endsWith(";base64")) {
        return new Response(new Uint8Array(decodeBase64ToBytes(body)).buffer, { status: 200 });
      }
      return new Response(decodeURIComponent(body), { status: 200 });
    }
    const petsPrefix = "/assets/pets/";
    const bingoPrefix = "/assets/bingo/";
    let baseDir = PETS_ROOT;
    let rel = "";
    const petsIdx = raw.indexOf(petsPrefix);
    const bingoIdx = raw.indexOf(bingoPrefix);
    if (petsIdx !== -1) {
      baseDir = PETS_ROOT;
      rel = raw.slice(petsIdx + petsPrefix.length);
    } else if (bingoIdx !== -1) {
      baseDir = path.resolve(TEST_DIR, "../public/assets/bingo");
      rel = raw.slice(bingoIdx + bingoPrefix.length);
    } else {
      return new Response("Not Found", { status: 404 });
    }
    const fullPath = path.resolve(baseDir, rel);
    if (!fullPath.startsWith(baseDir + path.sep) && fullPath !== baseDir) {
      return new Response("Forbidden", { status: 403 });
    }
    if (!fs.existsSync(fullPath)) {
      return new Response("Not Found", { status: 404 });
    }
    const buf = fs.readFileSync(fullPath);
    return new Response(new Uint8Array(buf).buffer, { status: 200 });
  }) as typeof fetch;

  class MockImage {
    complete = false;
    naturalWidth = 0;
    naturalHeight = 0;
    decoding = "auto";
    onload: (() => void) | null = null;
    onerror: ((err?: unknown) => void) | null = null;
    set src(_val: string) {
      this.complete = true;
      this.naturalWidth = 1024;
      this.naturalHeight = 1024;
      queueMicrotask(() => this.onload?.());
    }
  }
  (globalThis as unknown as { Image: unknown }).Image = MockImage;

  class MockPath2D {
    moveTo() {}
    lineTo() {}
    bezierCurveTo() {}
    quadraticCurveTo() {}
    arc() {}
    ellipse() {}
    rect() {}
    closePath() {}
    addPath() {}
  }
  (globalThis as unknown as { Path2D: unknown }).Path2D = MockPath2D;

  return () => {
    globalThis.fetch = prevFetch;
    if (prevImage === undefined) {
      delete (globalThis as unknown as { Image?: unknown }).Image;
    } else {
      (globalThis as unknown as { Image: unknown }).Image = prevImage;
    }
    if (prevPath2D === undefined) {
      delete (globalThis as unknown as { Path2D?: unknown }).Path2D;
    } else {
      (globalThis as unknown as { Path2D: unknown }).Path2D = prevPath2D;
    }
  };
}

function createTestPose(overrides: Partial<Pose> = {}): Pose {
  const base = defaultPose();
  return {
    ...base,
    ...overrides,
    flashes: overrides.flashes ?? new Map(base.flashes),
    pressed: overrides.pressed ?? new Set(base.pressed),
    gaze: overrides.gaze ?? { ...base.gaze },
    headLean: overrides.headLean ?? { ...base.headLean },
    trunk: overrides.trunk ?? { ...base.trunk },
    left: overrides.left ?? { ...base.left },
    right: overrides.right ?? { ...base.right },
    mouse: overrides.mouse ?? { ...base.mouse },
  };
}

function emptyInput(overrides: Partial<PetInputFrame> = {}): PetInputFrame {
  return {
    seq: 1,
    keys: [],
    buttons: [],
    pulses: [],
    cursor: { x: -10000, y: -10000 },
    privacy: false,
    systemPrivacy: false,
    typingActive: false,
    paused: false,
    permissions: {
      inputMonitoring: true,
      accessibility: true,
      supported: true,
      listenerRunning: true,
      message: "ok",
    },
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("内置宠物包清单与资源校验", () => {
  it("4 个内置宠物包（bingo, pig, black, siamese）通过静态清单、bundle 校验并可在 PetRegistry 中加载", async () => {
    const index = JSON.parse(fs.readFileSync(path.join(PETS_ROOT, "index.json"), "utf8")) as string[];
    expect(index).toEqual([...BUILTIN_PET_IDS]);

    const cleanup = installPublicPetsFetchAndImageStub();
    try {
      for (const id of BUILTIN_PET_IDS) {
        const bundle = await buildBuiltinReapetBundle(id);
        const validation = validateReapetBundle(bundle);
        expect(validation.ok).toBe(true);
        expect(bundle.manifest.id).toBe(id);
        expect(bundle.manifest.schemaVersion).toBe(1);
        expect(fs.existsSync(path.join(PETS_ROOT, id, bundle.manifest.avatar ?? "avatar.svg"))).toBe(true);
      }

      const registry = new PetRegistry();
      await registry.loadBuiltins();
      const summaries = registry.listSummaries();
      expect(summaries.map((s) => s.id)).toEqual(["bingo", "pig", "black", "siamese"]);
      for (const id of BUILTIN_PET_IDS) {
        const s = registry.getSummary(id);
        expect(s?.builtin).toBe(true);
        expect(s?.avatarDataUrl).toContain(`/assets/pets/${id}/avatar.svg`);
      }

      const pigActor = await registry.ensureActorInitialized("pig");
      expect(pigActor).toBeInstanceOf(MeshRigActor);
      expect(pigActor.isReady()).toBe(true);
      expect(pigActor.capabilities.walkingSprite).toBe(true);
      expect(pigActor.capabilities.mouthMode).toBe("discrete");

      const blackActor = await registry.ensureActorInitialized("black");
      expect(blackActor).toBeInstanceOf(ProceduralCatActor);
      expect((blackActor as ProceduralCatActor).getPalette().fur).toBe("#19171b");

      const siameseActor = await registry.ensureActorInitialized("siamese");
      expect(siameseActor).toBeInstanceOf(ProceduralCatActor);
      expect((siameseActor as ProceduralCatActor).getPalette().point).toBe("#3d2c22");

      registry.dispose();
    } finally {
      cleanup();
    }
  });
});

describe("粉色小猪 (pig) 数据驱动 MeshRigActor 行为", () => {
  function createInitializedPig() {
    const manifest = loadPetJson<PetManifestV1>("pig", "pet.manifest.json");
    const rig = loadPetJson<GenericRigData>("pig", "rig.json");
    const atlas = loadPetJson<GenericAtlasData>("pig", "atlas.json");
    const animations = loadPetJson<GenericAnimationsData>("pig", "animations.json");
    const walkingMeta = loadPetJson<WalkingMetaData>("pig", "walking/walking.json");
    const { renderer, drawCalls } = createMockMeshRenderer();
    const actor = new MeshRigActor({ manifest, renderer });
    actor.applyAssets({
      rig,
      atlas,
      animations,
      image: createFakeImage(),
      walkingMeta,
      walkingImages: [createFakeImage(512, 512), createFakeImage(512, 512), createFakeImage(512, 512)],
    });
    return { actor, manifest, rig, drawCalls };
  }

  it("按 back + front 双通道分离渲染（手臂与爪子处于键盘前层）", () => {
    const { actor, drawCalls } = createInitializedPig();
    const { ctx } = createFakeCanvasCtx();

    actor.update(0.016, createZeroSignals(), createTestPose());
    actor.drawBack(ctx);
    actor.drawFront(ctx);

    expect(drawCalls).toHaveLength(2);
    expect(drawCalls[0]!.pass).toBe("back");
    expect(drawCalls[0]!.slots).toBe(26);
    expect(drawCalls[1]!.pass).toBe("front");
    expect(drawCalls[1]!.slotNames).toEqual(["Arm_Left", "Arm_Right", "Paw_Left", "Paw_Right"]);

    actor.dispose();
  });

  it("通过 signalMap、physicsChains、离散 ParamMouthState 与 EyeOpen<0.22 规则驱动变形", () => {
    const { actor, rig } = createInitializedPig();

    // 1. signalMap：打字 + 鼠标 + 凝视 + 抚摸 + 物理链响应
    const typingPose = createTestPose({
      keyboardReady: 0.9,
      mouseReach: 0.6,
      petting: 0.85,
      gaze: { x: 5.6, y: -3.5 },
      headYaw: 0.4,
      headPitch: -0.2,
    });
    const sig = poseToNormalizedSignals(typingPose, { typingPulse: 0.8 });
    for (let i = 0; i < 12; i++) {
      actor.update(0.03, sig, typingPose);
    }
    const params = actor.getParameters();
    expect(Math.abs(params.ParamEyeBallX ?? 0)).toBeGreaterThan(0.2);
    expect(Math.abs(params.ParamTailAngle ?? 0)).toBeGreaterThan(0.5);
    expect(Math.abs(params.ParamEarL ?? 0) + Math.abs(params.ParamEarR ?? 0)).toBeGreaterThan(0.1);

    // 2. opacityRule：离散 ParamMouthState = 0 / 1 / 2 与 Eye_Left 阈值 0.22
    const evalState0 = evaluateGenericSkeletonAndMeshes(rig, {
      ...params,
      ParamMouthState: 0,
      ParamEyeLOpen: 1,
    });
    const mouth0 = evalState0.deformedSlots.find((s) => s.slot.name === "Mouth")!;
    const mouthSleep0 = evalState0.deformedSlots.find((s) => s.slot.name === "Mouth_Sleeping")!;
    const eyeOpenL = evalState0.deformedSlots.find((s) => s.slot.name === "Eye_Left")!;
    const eyeClosedL = evalState0.deformedSlots.find((s) => s.slot.name === "Eye_Left_Closed")!;
    expect(mouth0.opacity).toBe(0);
    expect(mouthSleep0.opacity).toBe(0);
    expect(eyeOpenL.opacity).toBe(1);
    expect(eyeClosedL.opacity).toBe(0);

    const evalState1 = evaluateGenericSkeletonAndMeshes(rig, {
      ...params,
      ParamMouthState: 1,
      ParamEyeLOpen: 0.15,
    });
    expect(evalState1.deformedSlots.find((s) => s.slot.name === "Mouth")!.opacity).toBe(1);
    expect(evalState1.deformedSlots.find((s) => s.slot.name === "Mouth_Sleeping")!.opacity).toBe(0);
    expect(evalState1.deformedSlots.find((s) => s.slot.name === "Eye_Left")!.opacity).toBe(0);
    expect(evalState1.deformedSlots.find((s) => s.slot.name === "Eye_Left_Closed")!.opacity).toBe(1);

    const evalState2 = evaluateGenericSkeletonAndMeshes(rig, {
      ...params,
      ParamMouthState: 2,
      ParamEyeLOpen: 0,
    });
    expect(evalState2.deformedSlots.find((s) => s.slot.name === "Mouth")!.opacity).toBe(0);
    expect(evalState2.deformedSlots.find((s) => s.slot.name === "Mouth_Sleeping")!.opacity).toBe(1);

    // 3. 睡眠姿态自动切换与 Typing_Effect / Sleep_Effect state opacityRule
    const sleepPose = createTestPose({ sleeping: true, closed: 1 });
    actor.update(0.03, poseToNormalizedSignals(sleepPose), sleepPose);
    expect(actor.getState()).toBe("sleep");

    actor.dispose();
  });

  it("支持 pawIK 伸爪与 hitZones 点击分区动作", () => {
    const { actor, rig } = createInitializedPig();
    const activeTyping = createTestPose({
      keyboardReady: 1,
      mouseReach: 1,
      left: { x: 165, y: 310, vx: 0, vy: 0 },
      right: { x: 300, y: 295, vx: 0, vy: 0 },
    });
    const restPose = evaluateGenericSkeletonAndMeshes(rig, actor.getParameters());
    const ikPose = evaluateGenericSkeletonAndMeshes(rig, actor.getParameters(), {
      ik: poseToGenericPawIK(activeTyping),
      align: actor.getAlignment(),
    });
    const restPawR = restPose.bonePositions.get("Paw_Right")!;
    const ikPawR = ikPose.bonePositions.get("Paw_Right")!;
    expect(Math.hypot(ikPawR.x - restPawR.x, ikPawR.y - restPawR.y)).toBeGreaterThan(20);

    // 刷新内部 lastSkelPose 后测试 hitZones 点击命中
    actor.update(0.016, poseToNormalizedSignals(activeTyping), activeTyping);
    const events: Array<{ type: string; zone?: string; motion?: string }> = [];
    actor.onEvent((ev) => events.push(ev));

    const regions = actor.hitRegions();
    expect(regions.length).toBeGreaterThanOrEqual(4);
    const nosePos = ikPose.bonePositions.get("Nose")!;
    const noseWorldX =
      actor.getAlignment().worldAnchor.x +
      (nosePos.x - actor.getAlignment().groundAnchor.x) * actor.getAlignment().assetToWorld;
    const noseWorldY =
      actor.getAlignment().worldAnchor.y +
      (nosePos.y - actor.getAlignment().groundAnchor.y) * actor.getAlignment().assetToWorld;

    const hit = actor.handleClick(noseWorldX, noseWorldY, false);
    expect(hit).toBe(true);
    expect(events.some((e) => e.type === "click" && e.zone === "nose")).toBe(true);
    expect(events.some((e) => e.type === "motionStart" && e.motion === "happy")).toBe(true);

    actor.dispose();
  });
});

describe("Bingo 归一化包保留全部状态、表情、动作、物理、爪 IK、拖拽与点击", () => {
  it("归一化 pets/bingo 清单与旧版能力 100% 一致并可通过 MeshRigActor 驱动", () => {
    const manifest = loadPetJson<PetManifestV1>("bingo", "pet.manifest.json");
    const rig = loadPetJson<GenericRigData>("bingo", "rig.json");
    const atlas = loadPetJson<GenericAtlasData>("bingo", "atlas.json");
    const animations = loadPetJson<GenericAnimationsData>("bingo", "animations.json");

    expect(manifest.capabilities.states).toEqual([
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
    ]);
    expect(manifest.capabilities.expressions).toEqual([
      "neutral",
      "happy",
      "surprised",
      "sleepy",
      "thinking",
      "wink",
      "talking",
    ]);
    expect(manifest.capabilities.motions).toEqual([
      "wave",
      "happy",
      "surprised",
      "bounce",
      "nod",
    ]);

    const { renderer } = createMockMeshRenderer();
    const actor = new MeshRigActor({ manifest, renderer });
    actor.applyAssets({ rig, atlas, animations, image: createFakeImage() });

    for (const s of manifest.capabilities.states) {
      actor.setState(s);
      expect(actor.getState()).toBe(s);
    }
    for (const e of manifest.capabilities.expressions) {
      actor.setExpression(e);
      expect(actor.getExpression()).toBe(e);
    }
    const motions: string[] = [];
    actor.onEvent((ev) => {
      if (ev.type === "motionStart" && ev.motion) motions.push(ev.motion);
    });
    for (const m of manifest.capabilities.motions) {
      actor.playMotion(m);
    }
    expect(motions).toEqual(manifest.capabilities.motions);

    // 拖拽物理 + 落地 + 奶油物理链摆动
    actor.setState("idle");
    actor.beginDrag();
    expect(actor.getState()).toBe("dragging");
    actor.updateDragVelocity(0.9, -0.5, 12, -8);
    for (let i = 0; i < 6; i++) {
      actor.update(0.02, createZeroSignals(), createTestPose());
    }
    expect(Math.abs(actor.getParameters().CreamSwayR ?? 0)).toBeGreaterThan(0.5);
    actor.endDrag();
    expect(actor.getState()).toBe("landing");

    // 爪 IK 与点击区域
    const typingPose = createTestPose({
      keyboardReady: 1,
      left: { x: 165, y: 312, vx: 0, vy: 0 },
      right: { x: 292, y: 312, vx: 0, vy: 0 },
    });
    actor.update(0.02, poseToNormalizedSignals(typingPose), typingPose);
    const regions = actor.hitRegions();
    expect(regions.length).toBeGreaterThanOrEqual(4);
    const clicked = actor.handleClick(230, 260, true);
    expect(clicked).toBe(true);
    expect(motions).toContain("wave");

    actor.dispose();
  });
});

describe("ProceduralCat 导出、改色重导入与 .reapet 安全校验", () => {
  it("支持导出黑猫/暹罗猫、修改色板为虎斑自定义猫并作为新 .reapet 导入并实例化", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    try {
      const adapter = new PreviewPetPackAdapter();
      const exported = await adapter.exportPack("black");
      expect(exported.format).toBe("reapet-bundle/v1");
      expect(exported.manifest.id).toBe("black");

      const customBundle: ReapetBundleV1 = {
        ...exported,
        manifest: {
          ...exported.manifest,
          id: "calico_test",
          name: "三花测试猫",
          subtitle: "自定义色板",
          interactions: {
            ...exported.manifest.interactions,
            typingFallback: "ear-twitch",
          },
        },
        files: {
          ...exported.files,
          "palette.json": {
            encoding: "utf8",
            mime: "application/json",
            content: JSON.stringify({
              fur: "#f4c98a",
              edge: "#543820",
              iris: "#4ba3c3",
              whisker: "#fffdf7",
              tabby: true,
              stripe: "#9b5c25",
            }),
          },
        },
      };

      const summary = await adapter.importPack(customBundle);
      expect(summary.id).toBe("calico_test");
      expect(summary.builtin).toBe(false);

      const list = await adapter.listPacks();
      expect(list.map((p) => p.id)).toEqual(["calico_test"]);

      const registry = new PetRegistry();
      await registry.loadBuiltins();
      const readBack = await adapter.readPack("calico_test");
      registry.registerBundle(readBack);

      const actor = await registry.ensureActorInitialized("calico_test");
      expect(actor).toBeInstanceOf(ProceduralCatActor);
      expect((actor as ProceduralCatActor).getPalette()).toMatchObject({
        fur: "#f4c98a",
        tabby: true,
        stripe: "#9b5c25",
      });

      // 验证 typingFallback 生效且可安全渲染
      const pose = createTestPose();
      actor.update(0.016, poseToNormalizedSignals(pose, { typingPulse: 1 }), pose);
      const fake = createFakeCanvasCtx();
      actor.drawBack(fake.ctx);
      actor.drawFront(fake.ctx);
      expect(fake.ops.length).toBeGreaterThan(0);

      await adapter.deletePack("calico_test");
      expect(await adapter.listPacks()).toEqual([]);
      adapter.dispose();
      registry.dispose();
    } finally {
      cleanup();
    }
  });

  it("严格拦截路径穿越、非法宠物 ID、内置 ID 碰撞、缺漏文件及文件数量/大小上限", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    try {
      const baseBundle = await buildBuiltinReapetBundle("black");
      const validCustom: ReapetBundleV1 = {
        ...baseBundle,
        manifest: { ...baseBundle.manifest, id: "valid_pet_1" },
      };

      // 1. 合法基准包通过
      expect(validateReapetBundle(validCustom).ok).toBe(true);

      // 2. 路径安全性校验
      expect(isSafeRelativePath("palette.json")).toBe(true);
      expect(isSafeRelativePath("walking/walk_01.png")).toBe(true);
      expect(isSafeRelativePath("../etc/passwd")).toBe(false);
      expect(isSafeRelativePath("a/../b.json")).toBe(false);
      expect(isSafeRelativePath("/abs/path.json")).toBe(false);
      expect(isSafeRelativePath("dir\\file.json")).toBe(false);
      expect(isSafeRelativePath("C:drive.json")).toBe(false);
      expect(isSafeRelativePath("bad\0file.json")).toBe(false);

      const traversalBundle: ReapetBundleV1 = {
        ...validCustom,
        files: {
          ...validCustom.files,
          "../evil.txt": { encoding: "utf8", mime: "text/plain", content: "pwn" },
        },
      };
      expect(validateReapetBundle(traversalBundle).ok).toBe(false);

      // 3. 非法 ID 校验
      expect(isValidPetId("a")).toBe(false);
      expect(isValidPetId("Upper")).toBe(false);
      expect(isValidPetId("not!valid")).toBe(false);
      expect(isValidPetId("../bad")).toBe(false);
      expect(isValidPetId("a".repeat(49))).toBe(false);
      expect(isValidPetId("my-pet_01")).toBe(true);

      const badIdBundle: ReapetBundleV1 = {
        ...validCustom,
        manifest: { ...validCustom.manifest, id: "Bad!Id" },
      };
      expect(validateReapetBundle(badIdBundle).ok).toBe(false);

      // 4. 内置 ID 碰撞拒绝
      const adapter = new PreviewPetPackAdapter();
      for (const protectedId of ["bingo", "pig", "black", "siamese", "huangzongzi"]) {
        await expect(
          adapter.importPack({
            ...baseBundle,
            manifest: { ...baseBundle.manifest, id: protectedId },
          }),
        ).rejects.toThrow();
      }
      adapter.dispose();

      // 5. 缺少声明资源文件
      const missingAssetBundle: ReapetBundleV1 = {
        ...validCustom,
        files: { "avatar.svg": validCustom.files["avatar.svg"]! },
      };
      expect(validateReapetBundle(missingAssetBundle).ok).toBe(false);

      // 6. 文件数量超限 (> 64)
      const tooManyFiles: ReapetBundleV1["files"] = { ...validCustom.files };
      for (let i = 0; i < MAX_BUNDLE_FILES; i++) {
        tooManyFiles[`extra_${i}.txt`] = { encoding: "utf8", mime: "text/plain", content: "x" };
      }
      expect(validateReapetBundle({ ...validCustom, files: tooManyFiles }).ok).toBe(false);

      // 7. 单文件体积 > 10 MiB 拒绝
      const oversizedSingle: ReapetBundleV1 = {
        ...validCustom,
        files: {
          ...validCustom.files,
          "big.bin": {
            encoding: "base64",
            mime: "application/octet-stream",
            content: encodeBytesToBase64(new Uint8Array(MAX_BUNDLE_FILE_BYTES + 1)),
          },
        },
      };
      expect(validateReapetBundle(oversizedSingle).ok).toBe(false);

      // 8. 总解码体积 > 25 MiB 拒绝（3 个 9 MiB 文件 = 27 MiB）
      const nineMiB = encodeBytesToBase64(new Uint8Array(9 * 1024 * 1024));
      const oversizedTotal: ReapetBundleV1 = {
        ...validCustom,
        files: {
          ...validCustom.files,
          "chunk1.bin": { encoding: "base64", mime: "application/octet-stream", content: nineMiB },
          "chunk2.bin": { encoding: "base64", mime: "application/octet-stream", content: nineMiB },
          "chunk3.bin": { encoding: "base64", mime: "application/octet-stream", content: nineMiB },
        },
      };
      expect(validateReapetBundle(oversizedTotal).ok).toBe(false);

      // Base64 往返一致性校验
      const sample = new Uint8Array([0, 1, 2, 127, 128, 255]);
      expect(Array.from(decodeBase64ToBytes(encodeBytesToBase64(sample)))).toEqual(Array.from(sample));
    } finally {
      cleanup();
    }
  });
});

describe("HandoverDirector 跨宠物交接与 PetSessionActivity 能力路由", () => {
  it("HandoverDirector 在 Bingo<->Pig、Pig<->Black、Black<->Siamese 之间正确编排交接帧与行走状态", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    try {
      const registry = new PetRegistry();
      await registry.loadBuiltins();
      const { renderer: bingoMock } = createMockMeshRenderer();
      const { renderer: pigMock } = createMockMeshRenderer();
      const bingoManifest = loadPetJson<PetManifestV1>("bingo", "pet.manifest.json");
      const pigManifest = loadPetJson<PetManifestV1>("pig", "pet.manifest.json");

      const bingoActor = new MeshRigActor({ manifest: bingoManifest, renderer: bingoMock });
      bingoActor.applyAssets({
        rig: loadPetJson("bingo", "rig.json"),
        atlas: loadPetJson("bingo", "atlas.json"),
        animations: loadPetJson("bingo", "animations.json"),
        image: createFakeImage(),
      });
      const pigActor = new MeshRigActor({ manifest: pigManifest, renderer: pigMock });
      pigActor.applyAssets({
        rig: loadPetJson("pig", "rig.json"),
        atlas: loadPetJson("pig", "atlas.json"),
        animations: loadPetJson("pig", "animations.json"),
        image: createFakeImage(),
        walkingMeta: loadPetJson("pig", "walking/walking.json"),
        walkingImages: [createFakeImage(512, 512), createFakeImage(512, 512)],
      });
      registry.setActor("bingo", bingoActor);
      registry.setActor("pig", pigActor);

      // 1. Bingo -> Pig 通用推挤帧：Pig 在入场阶段触发 walkingSprite
      const fBingoToPigEarly = computeGenericPushFrame(bingoActor, pigActor, 300);
      expect(fBingoToPigEarly.resident?.actor.id).toBe("bingo");
      expect(fBingoToPigEarly.visitor?.actor.id).toBe("pig");
      expect(fBingoToPigEarly.visitor?.transform.useWalkingSprite).toBe(true);

      const fBingoToPigShove = computeGenericPushFrame(bingoActor, pigActor, 900);
      expect(fBingoToPigShove.visitor?.transform.pawWeight ?? 0).toBeGreaterThan(0);

      // 2. Pig -> Black 交接帧
      const blackActor = await registry.ensureActorInitialized("black");
      const fPigToBlack = computeGenericPushFrame(pigActor, blackActor, 350);
      expect(fPigToBlack.resident?.actor.id).toBe("pig");
      expect(fPigToBlack.visitor?.actor.id).toBe("black");
      expect(fPigToBlack.visitor?.transform.useWalkingSprite).toBe(true);

      // 3. HandoverDirector 完整驱动 Bingo<->Pig, Pig<->Black, Black<->Siamese
      const director = new HandoverDirector();
      const pose = createTestPose();
      const fake = createFakeCanvasCtx();

      director.start(registry, "bingo", "pig", true, 1000);
      expect(director.isActive()).toBe(true);
      director.debugFrame(registry, "bingo", "pig", 0.35, 1);
      expect(director.drawBack(fake.ctx, registry, pose, 1)).toBe(true);
      expect(director.drawFront(fake.ctx, registry, pose)).toBe(true);
      expect(director.hitRegions(registry, pose, 1)?.length ?? 0).toBeGreaterThan(0);
      director.clearDebug();

      director.start(registry, "pig", "black", true, 2000);
      expect(director.isActive()).toBe(true);
      expect(director.drawBack(fake.ctx, registry, pose, 1)).toBe(true);
      expect(director.drawFront(fake.ctx, registry, pose)).toBe(true);

      // 双猫交接保留 cat-duel
      director.start(registry, "black", "siamese", true, 3000);
      expect(director.isActive()).toBe(true);
      director.debugFrame(registry, "black", "siamese", 0.5, 1);
      expect(director.drawBack(fake.ctx, registry, pose, 1)).toBe(true);
      expect(director.drawFront(fake.ctx, registry, pose)).toBe(true);
      expect(director.hitRegions(registry, pose, 1)?.length ?? 0).toBeGreaterThan(0);

      director.dispose();
      registry.dispose();
    } finally {
      cleanup();
    }
  });

  it("PetSessionActivity 按能力路由交互、支持 window.Pet / window.Bingo 别名并响应 onPacksChanged 热重载", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const adapter = new PreviewPetPackAdapter();
    try {
      const stageInfos: Array<{ breed: string; packs: string[] }> = [];
      let currentSettings = { ...DEFAULT_SETTINGS, breed: "pig" };

      const gateway: PetGateway = {
        isNative: false,
        getState: async () => ({ settings: currentSettings, input: emptyInput(), version: APP_VERSION }),
        updateSettings: async (patch) => {
          currentSettings = { ...currentSettings, ...patch };
          return currentSettings;
        },
        onInput: async () => () => {},
        onSettings: async () => () => {},
        onAction: async () => () => {},
        setHitRegions: async () => {},
        resetWindowBounds: async () => "ok",
        setTrayStatus: async () => {},
        quitApp: async () => {},
        dispose: vi.fn(),
      };
      const dragPort: WindowDragPort = {
        beginDrag: async () => {},
        onWindowMoved: async () => () => {},
      };
      const inputProvider: InputProviderPort = {
        name: "mock",
        start: async () => {},
        stop: vi.fn(),
        heldKeys: () => new Set(),
        heldButtons: () => new Set(),
        drainPulses: () => [],
        cursor: () => null,
      };
      const sound: SoundPort = {
        play: () => false,
        stopAll: vi.fn(),
        dispose: vi.fn(),
      };
      const renderer = {
        setOptions: vi.fn(),
        setRecoveryRect: vi.fn(),
        resize: vi.fn(),
        hitRegions: () => [],
        draw: vi.fn(),
      } as unknown as Renderer;
      const engine = new PoseEngine({
        privacyMode: false,
        paused: false,
        reducedMotion: false,
        scale: 1,
        showKeyBubbles: true,
        idleSleepEnabled: true,
      });

      const stage = new CharacterStage();

      const activity = new PetSessionActivity({
        gateway,
        dragPort,
        inputProvider,
        sound,
        renderer,
        engine,
        characterStage: stage,
        petPackGateway: adapter,
        onStageChange: (info) => {
          stageInfos.push({ breed: info.breed, packs: info.packs.map((p) => p.id) });
        },
      });

      await activity.start();
      expect(stage.getBreed()).toBe("pig");
      expect(stage.getWireframeCapable()).toBe(true);
      expect(stage.providesOwnShadow()).toBe(false);

      // Pig 支持 state/motion/expression，window.Pet 与 window.Bingo 均挂载
      const win = (globalThis as unknown as { window?: { Pet?: unknown; Bingo?: unknown } }).window;
      if (win) {
        expect(win.Pet).toBe(stage.activeActor());
        expect(win.Bingo).toBe(stage.activeActor());
      }

      // 能力驱动点击与线框开关
      activity.setDebugWireframe(true);
      expect(stage.getDebugWireframe()).toBe(true);
      activity.setPetState("happy");
      expect(stage.activeActor()?.getState?.()).toBe("happy");

      // 导入新自定义猫并自动通过 onPacksChanged 同步到舞台
      const blackBundle = await buildBuiltinReapetBundle("black");
      await adapter.importPack({
        ...blackBundle,
        manifest: { ...blackBundle.manifest, id: "custom_cat", name: "自定义猫" },
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(stage.getRegistry().has("custom_cat")).toBe(true);

      // 切换到自定义猫：wireframeDebug 为 false，不提供 window.Bingo 别名，但 window.Pet 指向新 actor
      activity.selectBreed("custom_cat", false);
      await stage.getRegistry().ensureActorInitialized("custom_cat");
      expect(stage.getWireframeCapable()).toBe(false);
      if (win) {
        expect(win.Pet).toBe(stage.activeActor());
        expect(win.Bingo).toBeUndefined();
      }
      expect(stageInfos.some((s) => s.packs.includes("custom_cat"))).toBe(true);

      activity.dispose();
    } finally {
      await adapter.deletePack("custom_cat").catch(() => {});
      adapter.dispose();
      cleanup();
    }
  });
});

describe("Codex 审查回归测试", () => {
  it("Pig 鼠标伸爪可精准触达左边界 (73, 361) 目标 (75, 355)", () => {
    const manifest = loadPetJson<PetManifestV1>("pig", "pet.manifest.json");
    const rig = loadPetJson<GenericRigData>("pig", "rig.json");
    const atlas = loadPetJson<GenericAtlasData>("pig", "atlas.json");
    const animations = loadPetJson<GenericAnimationsData>("pig", "animations.json");
    const { renderer } = createMockMeshRenderer();
    const actor = new MeshRigActor({ manifest, renderer });
    actor.applyAssets({ rig, atlas, animations, image: createFakeImage() });

    const mousePose = createTestPose({
      mouseReach: 1,
      mouse: { x: 73, y: 361 },
    });
    const skel = evaluateGenericSkeletonAndMeshes(rig, actor.getParameters(), {
      ik: poseToGenericPawIK(mousePose),
      align: actor.getAlignment(),
    });
    const pawAsset = skel.bonePositions.get("Paw_Left")!;
    const pawWorld = assetToWorldGeneric(pawAsset.x, pawAsset.y, actor.getAlignment());
    expect(Math.hypot(pawWorld.x - 75, pawWorld.y - 355)).toBeLessThan(2);

    actor.dispose();
  });

  it("严格校验拦截缺少 interactions/handover、损坏 JSON 结构、超长路径及 64 文件配额边界", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    try {
      const catBase = await buildBuiltinReapetBundle("black");
      const pigBase = await buildBuiltinReapetBundle("pig");

      // 1. 缺少 interactions 或 handover 被拒绝
      const noInteractions = {
        ...catBase,
        manifest: { ...catBase.manifest, id: "no_inter" },
      } as unknown as Record<string, unknown>;
      noInteractions.manifest = { ...(noInteractions.manifest as Record<string, unknown>) };
      delete (noInteractions.manifest as Record<string, unknown>).interactions;
      expect(validateReapetBundle(noInteractions).ok).toBe(false);

      const noHandover = {
        ...catBase,
        manifest: { ...catBase.manifest, id: "no_handover" },
      } as unknown as Record<string, unknown>;
      noHandover.manifest = { ...(noHandover.manifest as Record<string, unknown>) };
      delete (noHandover.manifest as Record<string, unknown>).handover;
      expect(validateReapetBundle(noHandover).ok).toBe(false);

      // 2. 损坏的 palette.json / rig.json / atlas.json / animations.json 被拒绝
      expect(
        validateReapetBundle({
          ...catBase,
          manifest: { ...catBase.manifest, id: "bad_pal" },
          files: {
            ...catBase.files,
            "palette.json": { encoding: "utf8", mime: "application/json", content: JSON.stringify({ fur: "#000" }) },
          },
        }).ok,
      ).toBe(false);

      expect(
        validateReapetBundle({
          ...pigBase,
          manifest: { ...pigBase.manifest, id: "bad_rig" },
          files: {
            ...pigBase.files,
            "rig.json": { encoding: "utf8", mime: "application/json", content: JSON.stringify({ bones: [] }) },
          },
        }).ok,
      ).toBe(false);

      expect(
        validateReapetBundle({
          ...pigBase,
          manifest: { ...pigBase.manifest, id: "bad_atlas" },
          files: {
            ...pigBase.files,
            "atlas.json": { encoding: "utf8", mime: "application/json", content: JSON.stringify({ size: { w: 1, h: 1 } }) },
          },
        }).ok,
      ).toBe(false);

      expect(
        validateReapetBundle({
          ...pigBase,
          manifest: { ...pigBase.manifest, id: "bad_anim" },
          files: {
            ...pigBase.files,
            "animations.json": { encoding: "utf8", mime: "application/json", content: JSON.stringify({ version: 1 }) },
          },
        }).ok,
      ).toBe(false);

      // 3. 超过 256 字符路径拒绝
      const longPath = `${"a".repeat(MAX_RELATIVE_PATH_LENGTH - 3)}.txt`;
      expect(isSafeRelativePath(longPath)).toBe(false);

      // 4. 64 文件配额与 pet.manifest.json 一致性：
      //    无显式 pet.manifest.json 时，63 个文件 (+1 自动生成的 pet.manifest.json = 64) 应通过，64 个文件 (= 65) 应拒绝；
      //    显式包含 pet.manifest.json 时，64 个文件应通过
      const makeQuotaBundle = (extraCount: number, withManifestFile: boolean): ReapetBundleV1 => {
        const files: ReapetBundleV1["files"] = { ...catBase.files };
        if (withManifestFile) {
          files["pet.manifest.json"] = {
            encoding: "utf8",
            mime: "application/json",
            content: JSON.stringify({ ...catBase.manifest, id: "quota_pet" }),
          };
        }
        const curCount = Object.keys(files).length;
        for (let i = 0; i < extraCount - curCount; i++) {
          files[`extra_${i}.txt`] = { encoding: "utf8", mime: "text/plain", content: "ok" };
        }
        return {
          ...catBase,
          manifest: { ...catBase.manifest, id: "quota_pet" },
          files,
        };
      };

      expect(validateReapetBundle(makeQuotaBundle(MAX_BUNDLE_FILES - 1, false)).ok).toBe(true);
      expect(validateReapetBundle(makeQuotaBundle(MAX_BUNDLE_FILES, false)).ok).toBe(false);
      expect(validateReapetBundle(makeQuotaBundle(MAX_BUNDLE_FILES, true)).ok).toBe(true);
    } finally {
      cleanup();
    }
  });

  it("PetRegistry 正确拦截异步加载期间的删除/销毁竞态，并允许并发初始化安全去重", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    try {
      const catBase = await buildBuiltinReapetBundle("black");
      const raceBundle: ReapetBundleV1 = {
        ...catBase,
        manifest: { ...catBase.manifest, id: "race_cat", name: "竞态猫" },
      };

      // 1. 删除竞态：bundleLoader 挂起期间 unregister("race_cat")，加载完成后不得复活该包
      let resolveLoader!: (b: ReapetBundleV1) => void;
      const registry1 = new PetRegistry();
      registry1.registerSummary(
        {
          id: "race_cat",
          name: "竞态猫",
          rendererKind: "procedural-cat",
          builtin: false,
          manifest: raceBundle.manifest,
        },
        () =>
          new Promise<ReapetBundleV1>((resolve) => {
            resolveLoader = resolve;
          }),
      );
      const pending1 = registry1.ensureActorInitialized("race_cat");
      registry1.unregister("race_cat");
      resolveLoader(raceBundle);
      await expect(pending1).rejects.toThrow();
      expect(registry1.has("race_cat")).toBe(false);
      registry1.dispose();

      // 2. 销毁竞态：bundleLoader 挂起期间 dispose()，加载完成后不得创建 actor/Blob URL
      let resolveDisposeLoader!: (b: ReapetBundleV1) => void;
      const registry2 = new PetRegistry();
      registry2.registerSummary(
        {
          id: "race_cat",
          name: "竞态猫",
          rendererKind: "procedural-cat",
          builtin: false,
          manifest: raceBundle.manifest,
        },
        () =>
          new Promise<ReapetBundleV1>((resolve) => {
            resolveDisposeLoader = resolve;
          }),
      );
      const pending2 = registry2.ensureActorInitialized("race_cat");
      registry2.dispose();
      resolveDisposeLoader(raceBundle);
      await expect(pending2).rejects.toThrow();
      expect(registry2.has("race_cat")).toBe(false);

      // 3. 并发调用 ensureActorInitialized 同一未水合包时，两者应共享并同时成功解析
      const registry3 = new PetRegistry();
      let loaderCalls = 0;
      registry3.registerSummary(
        {
          id: "race_cat",
          name: "竞态猫",
          rendererKind: "procedural-cat",
          builtin: false,
          manifest: raceBundle.manifest,
        },
        async () => {
          loaderCalls += 1;
          await new Promise((r) => setTimeout(r, 10));
          return raceBundle;
        },
      );
      const [a1, a2] = await Promise.all([
        registry3.ensureActorInitialized("race_cat"),
        registry3.ensureActorInitialized("race_cat"),
      ]);
      expect(a1).toBe(a2);
      expect(loaderCalls).toBe(1);
      registry3.dispose();
    } finally {
      cleanup();
    }
  });

  it("CharacterStage 从 pose.flashes 推导实时 typingPulse 驱动 ProceduralCat typingFallback，且 MeshRigActor 读取 motions.*.physicsKick", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    try {
      const catBase = await buildBuiltinReapetBundle("black");
      const twitchBundle: ReapetBundleV1 = {
        ...catBase,
        manifest: {
          ...catBase.manifest,
          id: "twitch_cat",
          name: "抖耳猫",
          interactions: {
            hitZones: [],
            typingFallback: "ear-twitch",
          },
        },
        files: {
          ...catBase.files,
          "palette.json": {
            encoding: "utf8",
            mime: "application/json",
            content: JSON.stringify({
              fur: "#e69f50",
              edge: "#4a2c10",
              iris: "#55bbee",
              whisker: "#fff9eb",
              tabby: true,
              stripe: "#9b561c",
            }),
          },
        },
      };

      const stage = new CharacterStage();
      stage.getRegistry().registerBundle(twitchBundle);
      stage.selectBreed("twitch_cat", false);
      const catActor = await stage.getRegistry().ensureActorInitialized("twitch_cat");

      // 1. Live typingPulse：注入新的 KeyA flash，验证耳部抽动与 isActiveMotion()
      const flashPose = createTestPose({
        flashes: new Map([["KeyA", Date.now()]]),
        earLeft: 0,
        earRight: 0,
      });
      stage.update(0.016, flashPose);
      expect(catActor.isActiveMotion?.()).toBe(true);

      // 2. Custom cat handover palette：切换回 black 时 HandoverDirector 绘制过程保留自定义色板
      const fake = createFakeCanvasCtx();
      stage.selectBreed("black", true, 5000);
      stage.debugHandoverFrame("twitch_cat", "black", 0.35);
      stage.drawBack(fake.ctx, flashPose);
      stage.drawFront(fake.ctx, flashPose);
      expect(fake.ops.length).toBeGreaterThan(0);
      stage.dispose();

      // 3. MeshRigActor motions.*.physicsKick：高冲击参数应产生明显更大的 CreamSwayR 响应
      const bingoManifest = loadPetJson<PetManifestV1>("bingo", "pet.manifest.json");
      const bingoRig = loadPetJson<GenericRigData>("bingo", "rig.json");
      const bingoAtlas = loadPetJson<GenericAtlasData>("bingo", "atlas.json");
      const bingoAnim = loadPetJson<GenericAnimationsData>("bingo", "animations.json");
      const { renderer } = createMockMeshRenderer();

      const customAnim: GenericAnimationsData = {
        ...bingoAnim,
        motions: {
          ...(bingoAnim.motions ?? {}),
          mega_bounce: {
            state: "happy",
            durationSec: 1.0,
            physicsKick: { sway: 320, squash: 0.5 },
          },
        },
      };
      const meshActor = new MeshRigActor({ manifest: bingoManifest, renderer });
      meshActor.applyAssets({
        rig: bingoRig,
        atlas: bingoAtlas,
        animations: customAnim,
        image: createFakeImage(),
      });
      meshActor.playMotion("mega_bounce");
      for (let i = 0; i < 4; i++) {
        meshActor.update(0.025, createZeroSignals(), createTestPose());
      }
      expect(Math.abs(meshActor.getParameters().CreamSwayR ?? 0)).toBeGreaterThan(1.5);
      meshActor.dispose();
    } finally {
      cleanup();
    }
  });

  it("Round 2 回归: 过期加载不会卸载替换包；水合后保持 reducedMotion/animationEnabled/wireframe 与 window.Pet", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    try {
      const pigBundleBase = await buildBuiltinReapetBundle("pig");
      const v1Manifest = { ...pigBundleBase.manifest, id: "hydrate_pig", name: "水合小猪 v1" };
      const v2Manifest = { ...pigBundleBase.manifest, id: "hydrate_pig", name: "水合小猪 v2" };
      const v1Bundle: ReapetBundleV1 = { ...pigBundleBase, manifest: v1Manifest };
      const v2Bundle: ReapetBundleV1 = { ...pigBundleBase, manifest: v2Manifest };

      // 1. Stale load rejection (superseded syncPacks) 不得注销新替换包或回退到 bingo
      let resolveFirstRead!: (b: ReapetBundleV1) => void;
      let readCount = 0;
      const stage = new CharacterStage();
      await stage.init();
      stage.configure({ reducedMotion: true, animationEnabled: false });
      stage.setDebugWireframe(true);

      const sync1 = stage.syncPacks(
        [
          {
            id: "hydrate_pig",
            name: v1Manifest.name,
            rendererKind: "mesh-rig",
            builtin: false,
            manifest: v1Manifest,
          },
        ],
        () => {
          readCount += 1;
          if (readCount === 1) {
            return new Promise<ReapetBundleV1>((resolve) => {
              resolveFirstRead = resolve;
            });
          }
          return Promise.resolve(v2Bundle);
        },
      );
      await sync1;
      stage.selectBreed("hydrate_pig", false);
      const staleActorBeforeHydration = stage.activeActor();

      // 在第一次 readBundle 尚未返回时触发第二次 syncPacks 替换清单
      const sync2 = stage.syncPacks(
        [
          {
            id: "hydrate_pig",
            name: v2Manifest.name,
            rendererKind: "mesh-rig",
            builtin: false,
            manifest: v2Manifest,
          },
        ],
        async () => v2Bundle,
      );
      // 第一次过期加载晚到完成
      resolveFirstRead(v1Bundle);
      await sync2;
      await new Promise((r) => setTimeout(r, 15));

      expect(stage.getBreed()).toBe("hydrate_pig");
      expect(stage.getRegistry().has("hydrate_pig")).toBe(true);
      const hydratedActor = stage.activeActor();
      expect(hydratedActor).not.toBe(staleActorBeforeHydration);
      expect(hydratedActor?.isReady()).toBe(true);
      // 2. 水合后的新 Actor 必须保留 debugWireframe、reducedMotion 与 animationEnabled
      expect(stage.getDebugWireframe()).toBe(true);
      expect(hydratedActor?.getDebugWireframe?.()).toBe(true);
      // animationEnabled=false 时即使传入强物理动作也不产生偏移
      hydratedActor?.playMotion?.("surprised");
      hydratedActor?.update(0.03, createZeroSignals(), createTestPose());
      expect(hydratedActor?.getParameters?.().ParamMouthState ?? 0).toBe(0);

      stage.dispose();
    } finally {
      cleanup();
    }
  });

  it("Round 2 回归: PetSessionActivity 在异步自定义包水合后刷新 window.Pet 引用", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const adapter = new PreviewPetPackAdapter("/assets/pets", "test-hydrate-window-pet");
    try {
      const pigBundleBase = await buildBuiltinReapetBundle("pig");
      const customPig: ReapetBundleV1 = {
        ...pigBundleBase,
        manifest: { ...pigBundleBase.manifest, id: "async_pig", name: "异步小猪" },
      };
      await adapter.importPack(customPig);

      let resolveDelayedRead!: (b: ReapetBundleV1) => void;
      const delayedGateway = {
        listPacks: () => adapter.listPacks(),
        readPack: () =>
          new Promise<ReapetBundleV1>((resolve) => {
            resolveDelayedRead = resolve;
          }),
        importPack: (b: ReapetBundleV1) => adapter.importPack(b),
        exportPack: (id: string) => adapter.exportPack(id),
        deletePack: (id: string) => adapter.deletePack(id),
        onPacksChanged: (cb: () => void) => adapter.onPacksChanged(cb),
      };

      const settings = { ...DEFAULT_SETTINGS, breed: "bingo" };
      const gateway: PetGateway = {
        isNative: false,
        getState: async () => ({ settings, input: emptyInput(), version: APP_VERSION }),
        updateSettings: async (p) => ({ ...settings, ...p }),
        onInput: async () => () => {},
        onSettings: async () => () => {},
        onAction: async () => () => {},
        setHitRegions: async () => {},
        resetWindowBounds: async () => "ok",
        setTrayStatus: async () => {},
        quitApp: async () => {},
        dispose: vi.fn(),
      };
      const dragPort: WindowDragPort = {
        beginDrag: async () => {},
        onWindowMoved: async () => () => {},
      };
      const inputProvider: InputProviderPort = {
        name: "mock",
        start: async () => {},
        stop: vi.fn(),
        heldKeys: () => new Set(),
        heldButtons: () => new Set(),
        drainPulses: () => [],
        cursor: () => null,
      };
      const sound: SoundPort = {
        play: () => false,
        stopAll: vi.fn(),
        dispose: vi.fn(),
      };
      const renderer = {
        setOptions: vi.fn(),
        setRecoveryRect: vi.fn(),
        resize: vi.fn(),
        hitRegions: () => [],
        draw: vi.fn(),
      } as unknown as Renderer;
      const engine = new PoseEngine({
        privacyMode: false,
        paused: false,
        reducedMotion: false,
        scale: 1,
        showKeyBubbles: true,
        idleSleepEnabled: true,
      });
      const stage = new CharacterStage();
      const activity = new PetSessionActivity({
        gateway,
        dragPort,
        inputProvider,
        sound,
        renderer,
        engine,
        characterStage: stage,
        petPackGateway: delayedGateway,
      });

      await activity.start();
      activity.selectBreed("async_pig", false);
      const preHydrationActor = stage.activeActor();
      const win = (globalThis as unknown as { window?: { Pet?: unknown } }).window;
      if (win) expect(win.Pet).toBe(preHydrationActor);

      resolveDelayedRead(customPig);
      await new Promise((r) => setTimeout(r, 25));
      const postHydrationActor = stage.activeActor();
      expect(postHydrationActor).not.toBe(preHydrationActor);
      expect(postHydrationActor?.isReady()).toBe(true);
      if (win) expect(win.Pet).toBe(postHydrationActor);

      activity.dispose();
    } finally {
      await adapter.deletePack("async_pig").catch(() => {});
      adapter.dispose();
      cleanup();
    }
  });

  it("Round 2 回归: 元素级校验拦截 bones:[null] 与残缺 slots，多实例 PreviewPetPackAdapter 共享降级存储，且 Mouse*/Wheel* 不触发 typingPulse", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const a1 = new PreviewPetPackAdapter("/assets/pets", "test-shared-fallback-key");
    const a2 = new PreviewPetPackAdapter("/assets/pets", "test-shared-fallback-key");
    try {
      const pigBase = await buildBuiltinReapetBundle("pig");
      const rigData = JSON.parse(pigBase.files["rig.json"]!.content) as Record<string, unknown>;

      // 1. 元素级 rig 校验：bones: [null] 与残缺 slots 被拒绝
      expect(
        validateReapetBundle({
          ...pigBase,
          manifest: { ...pigBase.manifest, id: "null_bone_rig" },
          files: {
            ...pigBase.files,
            "rig.json": {
              encoding: "utf8",
              mime: "application/json",
              content: JSON.stringify({ ...rigData, bones: [null] }),
            },
          },
        }).ok,
      ).toBe(false);

      expect(
        validateReapetBundle({
          ...pigBase,
          manifest: { ...pigBase.manifest, id: "bad_slot_rig" },
          files: {
            ...pigBase.files,
            "rig.json": {
              encoding: "utf8",
              mime: "application/json",
              content: JSON.stringify({ ...rigData, slots: [{ name: "BrokenSlot" }] }),
            },
          },
        }).ok,
      ).toBe(false);

      // 2. 多实例 PreviewPetPackAdapter 共享降级内存存储与变更通知
      const catBase = await buildBuiltinReapetBundle("black");
      let notifiedOnSecond = false;
      const unlisten = await a2.onPacksChanged(() => {
        notifiedOnSecond = true;
      });
      await a1.importPack({
        ...catBase,
        manifest: { ...catBase.manifest, id: "shared_cat", name: "共享猫" },
      });
      expect(notifiedOnSecond).toBe(true);
      const listFromSecond = await a2.listPacks();
      expect(listFromSecond.map((p) => p.id)).toContain("shared_cat");
      unlisten();

      // 3. Mouse* / Wheel* flash 不触发 typingPulse / typingFallback
      const stage = new CharacterStage();
      stage.getRegistry().registerBundle({
        ...catBase,
        manifest: {
          ...catBase.manifest,
          id: "wheel_test_cat",
          interactions: { hitZones: [], typingFallback: "ear-twitch" },
        },
      });
      stage.selectBreed("wheel_test_cat", false);
      const catActor = await stage.getRegistry().ensureActorInitialized("wheel_test_cat");
      const mouseOnlyPose = createTestPose({
        flashes: new Map([
          ["MouseLeft", Date.now()],
          ["WheelUp", Date.now()],
        ]),
      });
      stage.update(0.016, mouseOnlyPose);
      expect(catActor.isActiveMotion?.()).toBe(false);
      stage.dispose();
    } finally {
      await a1.deletePack("shared_cat").catch(() => {});
      a1.dispose();
      a2.dispose();
      cleanup();
    }
  });

  it("Round 3 回归: 拒绝 null 动画关键帧/非数值网格/双侧 >10MiB manifest，且支持并发 4 个 mesh 宠物驱逐保护", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    try {
      const pigBase = await buildBuiltinReapetBundle("pig");
      const rigData = JSON.parse(pigBase.files["rig.json"]!.content) as Record<string, unknown>;
      const animData = JSON.parse(pigBase.files["animations.json"]!.content) as {
        parameters: Record<string, unknown>;
        states: Record<string, { tracks?: Record<string, unknown[]> }>;
      };

      // 1. Null animation keyframe & malformed rig.slots[].mesh
      const firstParam = Object.keys(animData.parameters)[0]!;
      const badAnim = {
        ...animData,
        states: {
          ...animData.states,
          idle: {
            ...animData.states.idle,
            tracks: {
              ...(animData.states.idle?.tracks ?? {}),
              [firstParam]: [null],
            },
          },
        },
      };
      expect(
        validateReapetBundle({
          ...pigBase,
          manifest: { ...pigBase.manifest, id: "null_kf_pig" },
          files: {
            ...pigBase.files,
            "animations.json": {
              encoding: "utf8",
              mime: "application/json",
              content: JSON.stringify(badAnim),
            },
          },
        }).ok,
      ).toBe(false);

      const slots = (rigData.slots as Array<Record<string, unknown>>).slice();
      const firstSlot = { ...slots[0]! };
      firstSlot.mesh = { ...(firstSlot.mesh as Record<string, unknown>), vertices: ["not-a-number"] };
      slots[0] = firstSlot;
      expect(
        validateReapetBundle({
          ...pigBase,
          manifest: { ...pigBase.manifest, id: "bad_mesh_pig" },
          files: {
            ...pigBase.files,
            "rig.json": {
              encoding: "utf8",
              mime: "application/json",
              content: JSON.stringify({ ...rigData, slots }),
            },
          },
        }).ok,
      ).toBe(false);

      // 2. Top-level manifest > 10 MiB (even with tiny explicit file) AND explicit pet.manifest.json > 10 MiB
      const catBase = await buildBuiltinReapetBundle("black");
      const hugeSubtitle = "x".repeat(MAX_BUNDLE_FILE_BYTES + 1024);
      expect(
        validateReapetBundle({
          ...catBase,
          manifest: { ...catBase.manifest, id: "huge_top_manifest", subtitle: hugeSubtitle },
          files: {
            ...catBase.files,
            "pet.manifest.json": {
              encoding: "utf8",
              mime: "application/json",
              content: JSON.stringify({ ...catBase.manifest, id: "huge_top_manifest" }),
            },
          },
        }).ok,
      ).toBe(false);

      expect(
        validateReapetBundle({
          ...catBase,
          manifest: { ...catBase.manifest, id: "huge_file_manifest" },
          files: {
            ...catBase.files,
            "pet.manifest.json": {
              encoding: "utf8",
              mime: "application/json",
              content: JSON.stringify({
                ...catBase.manifest,
                id: "huge_file_manifest",
                subtitle: hugeSubtitle,
              }),
            },
          },
        }).ok,
      ).toBe(false);

      // 3. Eviction protection during concurrent mesh-actor initialization (4 concurrent custom mesh pets)
      const registry = new PetRegistry();
      const meshIds = ["mesh_a", "mesh_b", "mesh_c", "mesh_d"] as const;
      for (const id of meshIds) {
        const m = { ...pigBase.manifest, id, name: id };
        const b: ReapetBundleV1 = { ...pigBase, manifest: m };
        registry.registerSummary(
          { id, name: id, rendererKind: "mesh-rig", builtin: false, manifest: m },
          async () => {
            await new Promise((r) => setTimeout(r, 8));
            return b;
          },
        );
      }
      const actors = await Promise.all(meshIds.map((id) => registry.ensureActorInitialized(id)));
      for (const actor of actors) {
        expect(actor.isDisposed?.()).toBe(false);
        expect(actor.isReady()).toBe(true);
      }
      registry.dispose();
    } finally {
      cleanup();
    }
  });

  it("Round 3 回归: 隐藏启动时水合刷新 window.Pet、乱序 syncPacks 不覆盖新包、且阻断 localStorage 时通过 BroadcastChannel 跨实例同步", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const prevBroadcast = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

    // 模拟同源多页签 BroadcastChannel
    const channels = new Map<string, Set<MockBroadcastChannel>>();
    class MockBroadcastChannel {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      constructor(private readonly name: string) {
        let set = channels.get(name);
        if (!set) {
          set = new Set();
          channels.set(name, set);
        }
        set.add(this);
      }
      postMessage(data: unknown): void {
        for (const peer of channels.get(this.name) ?? []) {
          if (peer !== this) {
            peer.onmessage?.({ data } as MessageEvent);
          }
        }
      }
      close(): void {
        channels.get(this.name)?.delete(this);
      }
    }
    (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = MockBroadcastChannel;

    // 模拟被隐私策略阻断并抛出 SecurityError 的 localStorage getter
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError: localStorage disabled");
      },
    });

    const adapterA = new PreviewPetPackAdapter("/assets/pets", "round3-blocked-storage");
    const adapterB = new PreviewPetPackAdapter("/assets/pets", "round3-blocked-storage-b");
    try {
      const catBase = await buildBuiltinReapetBundle("black");
      const customCat: ReapetBundleV1 = {
        ...catBase,
        manifest: { ...catBase.manifest, id: "hidden_cat", name: "隐藏猫" },
      };

      // 1. Blocked localStorage getter + BroadcastChannel 跨实例同步
      let peerNotified = false;
      const unlistenB = await adapterB.onPacksChanged(() => {
        peerNotified = true;
      });
      await adapterA.importPack(customCat);
      expect(peerNotified).toBe(true);
      const listA = await adapterA.listPacks();
      expect(listA.map((p) => p.id)).toContain("hidden_cat");
      unlistenB();

      // 2. 启动时 saved breed + visible: false (通过 onAction("hide")) 仍在水合后刷新 window.Pet，
      //    且先发后到的过期 syncPacks() 不会移除新包
      const pigBase = await buildBuiltinReapetBundle("pig");
      const pigSaved: ReapetBundleV1 = {
        ...pigBase,
        manifest: { ...pigBase.manifest, id: "saved_pig", name: "存档小猪" },
      };
      const pigNew: ReapetBundleV1 = {
        ...pigBase,
        manifest: { ...pigBase.manifest, id: "newer_pig", name: "新安装小猪" },
      };

      let listCall = 0;
      let resolveStaleList!: (packs: ReturnType<typeof Array.prototype.slice>) => void;
      const onPacksCbs: Array<() => void> = [];
      let currentStagePacks = [
        {
          id: "saved_pig",
          name: "存档小猪",
          rendererKind: "mesh-rig" as const,
          builtin: false,
          manifest: pigSaved.manifest,
        },
      ];
      let resolveReadSaved!: (b: ReapetBundleV1) => void;

      const raceGateway = {
        listPacks: () => {
          listCall += 1;
          if (listCall === 2) {
            // 第二次（较早触发的 refresh）故意延迟返回旧列表
            return new Promise<typeof currentStagePacks>((resolve) => {
              resolveStaleList = resolve;
            });
          }
          return Promise.resolve(currentStagePacks);
        },
        readPack: (id: string) => {
          if (id === "saved_pig") {
            return new Promise<ReapetBundleV1>((resolve) => {
              resolveReadSaved = resolve;
            });
          }
          return Promise.resolve(pigNew);
        },
        importPack: () => adapterA.importPack(pigSaved),
        exportPack: (id: string) => adapterA.exportPack(id),
        deletePack: (id: string) => adapterA.deletePack(id),
        onPacksChanged: async (cb: () => void) => {
          onPacksCbs.push(cb);
          return () => {};
        },
      };

      const settings = { ...DEFAULT_SETTINGS, breed: "saved_pig" };
      const gateway: PetGateway = {
        isNative: false,
        getState: async () => ({ settings, visible: false, input: emptyInput(), version: APP_VERSION }),
        updateSettings: async (p) => ({ ...settings, ...p }),
        onInput: async () => () => {},
        onSettings: async () => () => {},
        onAction: async () => () => {},
        setHitRegions: async () => {},
        resetWindowBounds: async () => "ok",
        setTrayStatus: async () => {},
        quitApp: async () => {},
        dispose: vi.fn(),
      };
      const dragPort: WindowDragPort = {
        beginDrag: async () => {},
        onWindowMoved: async () => () => {},
      };
      const inputProvider: InputProviderPort = {
        name: "mock",
        start: async () => {},
        stop: vi.fn(),
        heldKeys: () => new Set(),
        heldButtons: () => new Set(),
        drainPulses: () => [],
        cursor: () => null,
      };
      const sound: SoundPort = { play: () => false, stopAll: vi.fn(), dispose: vi.fn() };
      const renderer = {
        setOptions: vi.fn(),
        setRecoveryRect: vi.fn(),
        resize: vi.fn(),
        hitRegions: () => [],
        draw: vi.fn(),
      } as unknown as Renderer;
      const engine = new PoseEngine({
        privacyMode: false,
        paused: false,
        reducedMotion: false,
        scale: 1,
        showKeyBubbles: true,
        idleSleepEnabled: true,
      });

      const stage = new CharacterStage();
      const activity = new PetSessionActivity({
        gateway,
        dragPort,
        inputProvider,
        sound,
        renderer,
        engine,
        characterStage: stage,
        petPackGateway: raceGateway,
      });

      const startPromise = activity.start();
      // 让 start() 走到 ensureActorInitialized("saved_pig") 并等待 readPack("saved_pig")
      await new Promise((r) => setTimeout(r, 15));
      resolveReadSaved(pigSaved);
      await startPromise;
      await new Promise((r) => setTimeout(r, 15));

      expect(activity.isVisible()).toBe(false);
      expect(stage.getBreed()).toBe("saved_pig");
      const win = (globalThis as unknown as { window?: { Pet?: unknown } }).window;
      if (win) {
        expect(win.Pet).toBe(stage.activeActor());
        expect((win.Pet as { isReady?: () => boolean })?.isReady?.()).toBe(true);
      }

      // 触发两次 onPacksChanged：listCall=2（挂起旧快照），随后 listCall=3（立即返回包含 newer_pig 的新列表）
      onPacksCbs.forEach((cb) => cb());
      currentStagePacks = [
        ...currentStagePacks,
        {
          id: "newer_pig",
          name: "新安装小猪",
          rendererKind: "mesh-rig" as const,
          builtin: false,
          manifest: pigNew.manifest,
        },
      ];
      onPacksCbs.forEach((cb) => cb());
      await new Promise((r) => setTimeout(r, 15));
      expect(stage.getRegistry().has("newer_pig")).toBe(true);

      // 过期列表（仅含 saved_pig）晚到，不得移除 newer_pig
      resolveStaleList([currentStagePacks[0]!]);
      await new Promise((r) => setTimeout(r, 15));
      expect(stage.getRegistry().has("newer_pig")).toBe(true);

      activity.dispose();
    } finally {
      await adapterA.deletePack("hidden_cat").catch(() => {});
      adapterA.dispose();
      adapterB.dispose();
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      }
      if (prevBroadcast === undefined) {
        delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = prevBroadcast;
      }
      cleanup();
    }
  });

  it("Round 4 回归: 拒绝缺少 tracks 与 weights:[null]，紧凑 10MiB 清单配额对齐，并发启动刷新与乱序加载不驱逐当前活跃角色", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    try {
      const pigBase = await buildBuiltinReapetBundle("pig");
      const rigData = JSON.parse(pigBase.files["rig.json"]!.content) as Record<string, unknown>;
      const animData = JSON.parse(pigBase.files["animations.json"]!.content) as {
        parameters: Record<string, unknown>;
        states: Record<string, Record<string, unknown>>;
      };

      // 1. Missing tracks in animations.states & [null] inside rig.slots[].mesh.weights
      const noTracksAnim = {
        ...animData,
        states: {
          ...animData.states,
          broken_state: { loop: true, duration: 1, base: {} },
        },
      };
      expect(
        validateReapetBundle({
          ...pigBase,
          manifest: { ...pigBase.manifest, id: "no_tracks_pig" },
          files: {
            ...pigBase.files,
            "animations.json": {
              encoding: "utf8",
              mime: "application/json",
              content: JSON.stringify(noTracksAnim),
            },
          },
        }).ok,
      ).toBe(false);

      const slots = (rigData.slots as Array<Record<string, unknown>>).slice();
      const firstSlot = { ...slots[0]! };
      firstSlot.mesh = { ...(firstSlot.mesh as Record<string, unknown>), weights: [null] };
      slots[0] = firstSlot;
      expect(
        validateReapetBundle({
          ...pigBase,
          manifest: { ...pigBase.manifest, id: "null_weights_pig" },
          files: {
            ...pigBase.files,
            "rig.json": {
              encoding: "utf8",
              mime: "application/json",
              content: JSON.stringify({ ...rigData, slots }),
            },
          },
        }).ok,
      ).toBe(false);

      // 2. Compact 10 MiB manifest quota parity (<= 10 MiB compact JSON passes even when pretty-printed > 10 MiB)
      const catBase = await buildBuiltinReapetBundle("black");
      const compactProbeManifest = { ...catBase.manifest, id: "compact_10mib", subtitle: "" };
      const overhead = new TextEncoder().encode(JSON.stringify(compactProbeManifest)).byteLength;
      const targetSubtitleLen = MAX_BUNDLE_FILE_BYTES - overhead;
      const compactNearCapManifest = {
        ...compactProbeManifest,
        subtitle: "a".repeat(targetSubtitleLen),
      };
      const compactBytes = new TextEncoder().encode(JSON.stringify(compactNearCapManifest)).byteLength;
      const prettyBytes = new TextEncoder().encode(JSON.stringify(compactNearCapManifest, null, 2)).byteLength;
      expect(compactBytes).toBeLessThanOrEqual(MAX_BUNDLE_FILE_BYTES);
      expect(prettyBytes).toBeGreaterThan(MAX_BUNDLE_FILE_BYTES);
      expect(
        validateReapetBundle({
          ...catBase,
          manifest: compactNearCapManifest,
        }).ok,
      ).toBe(true);

      // 3. Rapid 4-pet switches where the 4th finishes first and earlier loads finish later never evict the 4th active actor
      const stage = new CharacterStage();
      await stage.init();
      const resolvers = new Map<string, (b: ReapetBundleV1) => void>();
      const ids = ["mesh_r1", "mesh_r2", "mesh_r3", "mesh_r4"] as const;
      await stage.syncPacks(
        ids.map((id) => ({
          id,
          name: id,
          rendererKind: "mesh-rig" as const,
          builtin: false,
          manifest: { ...pigBase.manifest, id, name: id },
        })),
        (id) =>
          new Promise<ReapetBundleV1>((resolve) => {
            resolvers.set(id, resolve);
          }),
      );
      for (const id of ids) {
        stage.selectBreed(id, false);
      }
      // 第 4 个先完成水合，随后 1..3 晚到完成
      resolvers.get("mesh_r4")!({ ...pigBase, manifest: { ...pigBase.manifest, id: "mesh_r4", name: "mesh_r4" } });
      await new Promise((r) => setTimeout(r, 20));
      const activeAfter4 = stage.activeActor();
      expect(stage.getBreed()).toBe("mesh_r4");
      expect(activeAfter4?.isReady()).toBe(true);
      expect(activeAfter4?.isDisposed?.()).toBe(false);

      for (const id of ["mesh_r1", "mesh_r2", "mesh_r3"] as const) {
        resolvers.get(id)!({ ...pigBase, manifest: { ...pigBase.manifest, id, name: id } });
      }
      await new Promise((r) => setTimeout(r, 25));
      expect(stage.getBreed()).toBe("mesh_r4");
      expect(stage.activeActor()).toBe(activeAfter4);
      expect(activeAfter4?.isDisposed?.()).toBe(false);
      stage.dispose();

      // 4. Startup with saved custom breed while an overlapping onPacksChanged refresh fires still selects saved custom breed
      const savedManifest = { ...pigBase.manifest, id: "startup_saved_pig", name: "启动保存小猪" };
      const savedBundle: ReapetBundleV1 = { ...pigBase, manifest: savedManifest };
      const extraManifest = { ...catBase.manifest, id: "startup_extra_cat", name: "并发新增猫" };
      const extraBundle: ReapetBundleV1 = { ...catBase, manifest: extraManifest };

      let listCall = 0;
      let resolveStartupList!: (p: Array<{ id: string; name: string; rendererKind: "mesh-rig" | "procedural-cat"; builtin: boolean; manifest: PetManifestV1 }>) => void;
      const onPacksCbs: Array<() => void> = [];
      const startupRaceGateway = {
        listPacks: () => {
          listCall += 1;
          if (listCall === 1) {
            return new Promise<Array<{ id: string; name: string; rendererKind: "mesh-rig" | "procedural-cat"; builtin: boolean; manifest: PetManifestV1 }>>((resolve) => {
              resolveStartupList = resolve;
            });
          }
          return Promise.resolve([
            { id: "startup_saved_pig", name: "启动保存小猪", rendererKind: "mesh-rig" as const, builtin: false, manifest: savedManifest },
            { id: "startup_extra_cat", name: "并发新增猫", rendererKind: "procedural-cat" as const, builtin: false, manifest: extraManifest },
          ]);
        },
        readPack: async (id: string) => (id === "startup_saved_pig" ? savedBundle : extraBundle),
        importPack: async () => ({ id: "startup_saved_pig", name: "启动保存小猪", rendererKind: "mesh-rig" as const, builtin: false, manifest: savedManifest }),
        exportPack: async () => savedBundle,
        deletePack: async () => {},
        onPacksChanged: async (cb: () => void) => {
          onPacksCbs.push(cb);
          return () => {};
        },
      };

      const savedSettings = { ...DEFAULT_SETTINGS, breed: "startup_saved_pig" };
      const activity = new PetSessionActivity({
        gateway: {
          isNative: false,
          getState: async () => ({ settings: savedSettings, input: emptyInput(), version: APP_VERSION }),
          updateSettings: async (p) => ({ ...savedSettings, ...p }),
          onInput: async () => () => {},
          onSettings: async () => () => {},
          onAction: async () => () => {},
          setHitRegions: async () => {},
          resetWindowBounds: async () => "ok",
          setTrayStatus: async () => {},
          quitApp: async () => {},
          dispose: vi.fn(),
        },
        dragPort: { beginDrag: async () => {}, onWindowMoved: async () => () => {} },
        inputProvider: {
          name: "mock",
          start: async () => {},
          stop: vi.fn(),
          heldKeys: () => new Set(),
          heldButtons: () => new Set(),
          drainPulses: () => [],
          cursor: () => null,
        },
        sound: { play: () => false, stopAll: vi.fn(), dispose: vi.fn() },
        renderer: { setOptions: vi.fn(), setRecoveryRect: vi.fn(), resize: vi.fn(), hitRegions: () => [], draw: vi.fn() } as unknown as Renderer,
        engine: new PoseEngine({ privacyMode: false, paused: false, reducedMotion: false, scale: 1, showKeyBubbles: true, idleSleepEnabled: true }),
        characterStage: new CharacterStage(),
        petPackGateway: startupRaceGateway,
      });

      const startPromise = activity.start();
      await new Promise((r) => setTimeout(r, 15));
      // 在启动第一次 listPacks() 返回前，触发第二轮 onPacksChanged 刷新
      onPacksCbs.forEach((cb) => cb());
      await new Promise((r) => setTimeout(r, 10));
      resolveStartupList([
        { id: "startup_saved_pig", name: "启动保存小猪", rendererKind: "mesh-rig", builtin: false, manifest: savedManifest },
      ]);
      await startPromise;
      await new Promise((r) => setTimeout(r, 20));
      expect(activity.getStageInfo().breed).toBe("startup_saved_pig");
      activity.dispose();
    } finally {
      cleanup();
    }
  });

  it("Round 4 回归: PreviewPetPackAdapter 在无持久存储时通过 BroadcastChannel 合并并发导入并与新页面握手同步", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const prevBroadcast = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");

    const channels = new Map<string, Set<MockBroadcastChannel>>();
    class MockBroadcastChannel {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      constructor(private readonly name: string) {
        let set = channels.get(name);
        if (!set) {
          set = new Set();
          channels.set(name, set);
        }
        set.add(this);
      }
      postMessage(data: unknown): void {
        for (const peer of channels.get(this.name) ?? []) {
          if (peer !== this) {
            peer.onmessage?.({ data } as MessageEvent);
          }
        }
      }
      close(): void {
        channels.get(this.name)?.delete(this);
      }
    }
    (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = MockBroadcastChannel;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError: localStorage disabled");
      },
    });

    const page1 = new PreviewPetPackAdapter("/assets/pets", "round4-page-1");
    const page2 = new PreviewPetPackAdapter("/assets/pets", "round4-page-2");
    let page3: PreviewPetPackAdapter | null = null;
    try {
      const catBase = await buildBuiltinReapetBundle("black");
      // 两个隔离存储页同时导入不同 ID，双方均应合并保留两个包
      await Promise.all([
        page1.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "merge_cat_1", name: "Cat 1" } }),
        page2.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "merge_cat_2", name: "Cat 2" } }),
      ]);
      expect((await page1.listPacks()).map((p) => p.id)).toEqual(["merge_cat_1", "merge_cat_2"]);
      expect((await page2.listPacks()).map((p) => p.id)).toEqual(["merge_cat_1", "merge_cat_2"]);

      // 之后新打开的第 3 个页面通过 sync-request / sync-state 握手拿到完整列表
      page3 = new PreviewPetPackAdapter("/assets/pets", "round4-page-3");
      expect((await page3.listPacks()).map((p) => p.id)).toEqual(["merge_cat_1", "merge_cat_2"]);

      // 删除其中一个包时墓碑同步到其他页面，且不会误删另一个包
      await page1.deletePack("merge_cat_1");
      expect((await page2.listPacks()).map((p) => p.id)).toEqual(["merge_cat_2"]);
      expect((await page3.listPacks()).map((p) => p.id)).toEqual(["merge_cat_2"]);
    } finally {
      await page1.deletePack("merge_cat_1").catch(() => {});
      await page1.deletePack("merge_cat_2").catch(() => {});
      page1.dispose();
      page2.dispose();
      page3?.dispose();
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      }
      if (prevBroadcast === undefined) {
        delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = prevBroadcast;
      }
      cleanup();
    }
  });

  it("Round 5 回归: 拒绝缺少或长度不匹配的 mesh.normalized，且同时间戳并发同 ID 读写/删改在多页间确定性收敛", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const prevBroadcast = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const dateNowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);

    const channels = new Map<string, Set<MockBroadcastChannel>>();
    class MockBroadcastChannel {
      onmessage: ((ev: MessageEvent) => void) | null = null;
      constructor(private readonly name: string) {
        let set = channels.get(name);
        if (!set) {
          set = new Set();
          channels.set(name, set);
        }
        set.add(this);
      }
      postMessage(data: unknown): void {
        for (const peer of channels.get(this.name) ?? []) {
          if (peer !== this) {
            peer.onmessage?.({ data } as MessageEvent);
          }
        }
      }
      close(): void {
        channels.get(this.name)?.delete(this);
      }
    }
    (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = MockBroadcastChannel;
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      get() {
        throw new Error("SecurityError: localStorage disabled");
      },
    });

    const pageA = new PreviewPetPackAdapter("/assets/pets", "round5-page-a");
    const pageB = new PreviewPetPackAdapter("/assets/pets", "round5-page-b");
    try {
      const pigBase = await buildBuiltinReapetBundle("pig");
      const rigData = JSON.parse(pigBase.files["rig.json"]!.content) as Record<string, unknown>;
      const slots = (rigData.slots as Array<Record<string, unknown>>).slice();
      const firstSlot = { ...slots[0]! };
      const origMesh = firstSlot.mesh as Record<string, unknown>;

      // 1a. Missing mesh.normalized rejected
      const meshNoNorm = { ...origMesh };
      delete meshNoNorm.normalized;
      slots[0] = { ...firstSlot, mesh: meshNoNorm };
      expect(
        validateReapetBundle({
          ...pigBase,
          manifest: { ...pigBase.manifest, id: "no_norm_pig" },
          files: {
            ...pigBase.files,
            "rig.json": {
              encoding: "utf8",
              mime: "application/json",
              content: JSON.stringify({ ...rigData, slots }),
            },
          },
        }).ok,
      ).toBe(false);

      // 1b. Length-mismatched mesh.normalized rejected
      slots[0] = { ...firstSlot, mesh: { ...origMesh, normalized: [0, 0] } };
      expect(
        validateReapetBundle({
          ...pigBase,
          manifest: { ...pigBase.manifest, id: "bad_norm_len_pig" },
          files: {
            ...pigBase.files,
            "rig.json": {
              encoding: "utf8",
              mime: "application/json",
              content: JSON.stringify({ ...rigData, slots }),
            },
          },
        }).ok,
      ).toBe(false);

      // 2a. Concurrent equal-timestamp updates to the same ID converge identically across both pages
      const catBase = await buildBuiltinReapetBundle("black");
      await Promise.all([
        pageA.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "tie_cat", name: "Page A Cat" } }),
        pageB.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "tie_cat", name: "Page B Cat" } }),
      ]);
      const listA1 = await pageA.listPacks();
      const listB1 = await pageB.listPacks();
      expect(listA1).toHaveLength(1);
      expect(listB1).toHaveLength(1);
      expect(listA1[0]!.name).toBe(listB1[0]!.name);

      // 2b. Equal-timestamp delete + re-import on the same ID converge identically across both pages
      await Promise.all([
        pageA.deletePack("tie_cat"),
        pageB.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "tie_cat", name: "Page B Reimport" } }),
      ]);
      const listA2 = await pageA.listPacks();
      const listB2 = await pageB.listPacks();
      expect(listA2.map((p) => ({ id: p.id, name: p.name }))).toEqual(
        listB2.map((p) => ({ id: p.id, name: p.name })),
      );
    } finally {
      dateNowSpy.mockRestore();
      await pageA.deletePack("tie_cat").catch(() => {});
      pageA.dispose();
      pageB.dispose();
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      }
      if (prevBroadcast === undefined) {
        delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = prevBroadcast;
      }
      cleanup();
    }
  });

  it("Round 6 回归: localStorage 与 IndexedDB 持久化保留同等时间戳 LWW/墓碑并发顺序（重载后一致），且拦截越界 stageAlignment 与 mesh.normalized", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const prevBroadcast = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const prevIndexedDbDesc = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
    const dateNowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_123_000);

    try {
      const pigBase = await buildBuiltinReapetBundle("pig");
      const catBase = await buildBuiltinReapetBundle("black");
      const rigData = JSON.parse(pigBase.files["rig.json"]!.content) as Record<string, unknown>;
      const slots = (rigData.slots as Array<Record<string, unknown>>).slice();
      const firstSlot = { ...slots[0]! };
      const origMesh = firstSlot.mesh as Record<string, unknown>;
      const origNorm = origMesh.normalized as number[];

      // 1. Out-of-range stageAlignment (targetWorldHeight: 1e20) & mesh.normalized (1e308, 1.5) rejected
      expect(
        validateReapetBundle({
          ...catBase,
          manifest: {
            ...catBase.manifest,
            id: "huge_align_cat",
            stageAlignment: {
              ...catBase.manifest.stageAlignment,
              targetWorldHeight: 1e20,
            },
          },
        }).ok,
      ).toBe(false);

      for (const badVal of [1e308, 1.5, -0.1]) {
        slots[0] = {
          ...firstSlot,
          mesh: { ...origMesh, normalized: [badVal, ...origNorm.slice(1)] },
        };
        expect(
          validateReapetBundle({
            ...pigBase,
            manifest: { ...pigBase.manifest, id: "bad_norm_range_pig" },
            files: {
              ...pigBase.files,
              "rig.json": {
                encoding: "utf8",
                mime: "application/json",
                content: JSON.stringify({ ...rigData, slots }),
              },
            },
          }).ok,
        ).toBe(false);
      }

      // 2. Shared BroadcastChannel + in-memory localStorage mock: equal-timestamp concurrent updates & delete+import survive fresh reopen
      const channels = new Map<string, Set<MockBroadcastChannel>>();
      class MockBroadcastChannel {
        onmessage: ((ev: MessageEvent) => void) | null = null;
        constructor(private readonly name: string) {
          let set = channels.get(name);
          if (!set) {
            set = new Set();
            channels.set(name, set);
          }
          set.add(this);
        }
        postMessage(data: unknown): void {
          for (const peer of channels.get(this.name) ?? []) {
            if (peer !== this) peer.onmessage?.({ data } as MessageEvent);
          }
        }
        close(): void {
          channels.get(this.name)?.delete(this);
        }
      }
      (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = MockBroadcastChannel;

      const lsBacking = new Map<string, string>();
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          getItem: (k: string) => lsBacking.get(k) ?? null,
          setItem: (k: string, v: string) => {
            lsBacking.set(k, v);
          },
          removeItem: (k: string) => {
            lsBacking.delete(k);
          },
        },
      });

      const lsKey = "round6-ls-reopen";
      const lsPage1 = new PreviewPetPackAdapter("/assets/pets", lsKey);
      const lsPage2 = new PreviewPetPackAdapter("/assets/pets", lsKey);
      await Promise.all([
        lsPage1.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "ls_tie", name: "LS One" } }),
        lsPage2.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "ls_tie", name: "LS Two" } }),
      ]);
      const expectedAfterUpsert = (await lsPage1.listPacks()).map((p) => p.name);
      expect(expectedAfterUpsert).toEqual((await lsPage2.listPacks()).map((p) => p.name));
      lsPage1.dispose();
      lsPage2.dispose();
      channels.clear();

      // Reopen fresh adapter (no live peers) against persisted localStorage
      const lsReopened = new PreviewPetPackAdapter("/assets/pets", lsKey);
      expect((await lsReopened.listPacks()).map((p) => p.name)).toEqual(expectedAfterUpsert);
      lsReopened.dispose();

      // Equal-timestamp delete + import survives reopen in localStorage
      const lsKey2 = "round6-ls-del-reopen";
      const lsDel1 = new PreviewPetPackAdapter("/assets/pets", lsKey2);
      const lsDel2 = new PreviewPetPackAdapter("/assets/pets", lsKey2);
      await lsDel1.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "ls_del", name: "Init" } });
      await new Promise((r) => setTimeout(r, 10));
      await Promise.all([
        lsDel1.deletePack("ls_del"),
        lsDel2.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "ls_del", name: "Reimport" } }),
      ]);
      const expectedAfterDel = (await lsDel1.listPacks()).map((p) => ({ id: p.id, name: p.name }));
      expect(expectedAfterDel).toEqual((await lsDel2.listPacks()).map((p) => ({ id: p.id, name: p.name })));
      lsDel1.dispose();
      lsDel2.dispose();
      channels.clear();

      const lsReopened2 = new PreviewPetPackAdapter("/assets/pets", lsKey2);
      expect((await lsReopened2.listPacks()).map((p) => ({ id: p.id, name: p.name }))).toEqual(expectedAfterDel);
      lsReopened2.dispose();

      // 3. Mock IndexedDB persistence: equal-timestamp concurrent updates & delete+import survive fresh reopen
      const idbRows = new Map<string, unknown>();
      const makeMockIdbRequest = <T,>(run: () => T) => {
        const req: { result?: T; error?: unknown; onsuccess: (() => void) | null; onerror: (() => void) | null } = {
          onsuccess: null,
          onerror: null,
        };
        queueMicrotask(() => {
          try {
            req.result = run();
            req.onsuccess?.();
          } catch (err) {
            req.error = err;
            req.onerror?.();
          }
        });
        return req;
      };
      const mockDb = {
        objectStoreNames: { contains: () => true },
        createObjectStore: () => {},
        transaction: () => {
          const tx: { oncomplete: (() => void) | null; onerror: (() => void) | null; error?: unknown; objectStore: () => unknown } = {
            oncomplete: null,
            onerror: null,
            objectStore: () => ({
              get: (id: string) => makeMockIdbRequest(() => idbRows.get(id)),
              getAll: () => makeMockIdbRequest(() => Array.from(idbRows.values())),
              put: (val: { id: string }) =>
                makeMockIdbRequest(() => {
                  idbRows.set(val.id, val);
                  queueMicrotask(() => tx.oncomplete?.());
                  return val.id;
                }),
              delete: (id: string) =>
                makeMockIdbRequest(() => {
                  idbRows.delete(id);
                  queueMicrotask(() => tx.oncomplete?.());
                }),
            }),
          };
          return tx;
        },
      };
      Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        value: {
          open: () => {
            const req: { result: unknown; onupgradeneeded: (() => void) | null; onsuccess: (() => void) | null; onerror: (() => void) | null } = {
              result: mockDb,
              onupgradeneeded: null,
              onsuccess: null,
              onerror: null,
            };
            queueMicrotask(() => {
              req.onupgradeneeded?.();
              req.onsuccess?.();
            });
            return req;
          },
        },
      });

      const idbPage1 = new PreviewPetPackAdapter("/assets/pets", "round6-idb-p1");
      const idbPage2 = new PreviewPetPackAdapter("/assets/pets", "round6-idb-p2");
      await Promise.all([
        idbPage1.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "idb_tie", name: "IDB A" } }),
        idbPage2.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "idb_tie", name: "IDB B" } }),
      ]);
      await new Promise((r) => setTimeout(r, 15));
      const idbExpected1 = (await idbPage1.listPacks()).map((p) => p.name);
      expect(idbExpected1).toEqual((await idbPage2.listPacks()).map((p) => p.name));

      await Promise.all([
        idbPage1.deletePack("idb_tie"),
        idbPage2.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "idb_tie", name: "IDB Reimport" } }),
      ]);
      await new Promise((r) => setTimeout(r, 15));
      const idbExpected2 = (await idbPage1.listPacks()).map((p) => ({ id: p.id, name: p.name }));
      expect(idbExpected2).toEqual((await idbPage2.listPacks()).map((p) => ({ id: p.id, name: p.name })));
      idbPage1.dispose();
      idbPage2.dispose();
      channels.clear();

      // Reopen fresh adapter with clean in-memory storageKey reading from IndexedDB
      const idbReopened = new PreviewPetPackAdapter("/assets/pets", "round6-idb-reopened");
      expect((await idbReopened.listPacks()).map((p) => ({ id: p.id, name: p.name }))).toEqual(idbExpected2);
      idbReopened.dispose();
    } finally {
      dateNowSpy.mockRestore();
      if (prevIndexedDbDesc) {
        Object.defineProperty(globalThis, "indexedDB", prevIndexedDbDesc);
      } else {
        delete (globalThis as unknown as { indexedDB?: unknown }).indexedDB;
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      }
      if (prevBroadcast === undefined) {
        delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = prevBroadcast;
      }
      cleanup();
    }
  });

  it("Round 7 回归: 按 ID 独立 localStorage 键 + 锁与墓碑防回退在并发删改重载后保持一致，且精确校验 0.000001 小数 10,485,764B 边界", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const prevBroadcast = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const dateNowSpy = vi.spyOn(Date, "now").mockReturnValue(1_700_000_555_000);

    try {
      const catBase = await buildBuiltinReapetBundle("black");

      // 1. Fractional groundAnchor.x = 0.000001 at 10,485,764 bytes vs 10,485,760 bytes
      const fracManifestBase = {
        ...catBase.manifest,
        id: "frac_anchor_cat",
        subtitle: "",
        stageAlignment: {
          ...catBase.manifest.stageAlignment,
          groundAnchor: { x: 0.000001, y: 330 },
        },
      };
      const baseBytes = new TextEncoder().encode(JSON.stringify(fracManifestBase)).byteLength;
      const exactCapManifest = {
        ...fracManifestBase,
        subtitle: "a".repeat(MAX_BUNDLE_FILE_BYTES - baseBytes),
      };
      const overBy4Manifest = {
        ...fracManifestBase,
        subtitle: "a".repeat(MAX_BUNDLE_FILE_BYTES + 4 - baseBytes),
      };
      expect(new TextEncoder().encode(JSON.stringify(exactCapManifest)).byteLength).toBe(MAX_BUNDLE_FILE_BYTES);
      expect(new TextEncoder().encode(JSON.stringify(overBy4Manifest)).byteLength).toBe(MAX_BUNDLE_FILE_BYTES + 4);
      expect(validateReapetBundle({ ...catBase, manifest: exactCapManifest }).ok).toBe(true);
      expect(validateReapetBundle({ ...catBase, manifest: overBy4Manifest }).ok).toBe(false);

      // 2. Per-ID localStorage persistence + interleaved delete tombstone vs lower-version import survives reload
      const lsBacking = new Map<string, string>();
      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          get length() {
            return lsBacking.size;
          },
          key: (idx: number) => Array.from(lsBacking.keys())[idx] ?? null,
          getItem: (k: string) => lsBacking.get(k) ?? null,
          setItem: (k: string, v: string) => {
            lsBacking.set(k, v);
          },
          removeItem: (k: string) => {
            lsBacking.delete(k);
          },
        },
      });

      const lsKey = "round7-per-id-ls";
      const tabA = new PreviewPetPackAdapter("/assets/pets", lsKey);
      const tabB = new PreviewPetPackAdapter("/assets/pets", lsKey);

      await tabA.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "per_id_a", name: "Pet A" } });
      await tabB.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "per_id_b", name: "Pet B" } });
      expect(
        Array.from(lsBacking.keys()).some((k) => k.startsWith(`${lsKey}:op:per_id_a:`) && k.endsWith(":upsert")),
      ).toBe(true);
      expect(
        Array.from(lsBacking.keys()).some((k) => k.startsWith(`${lsKey}:op:per_id_b:`) && k.endsWith(":upsert")),
      ).toBe(true);

      // Tab B deletes per_id_a at higher version while Tab A performs an equal/lower concurrent import/delete
      await tabB.deletePack("per_id_a");
      expect(
        Array.from(lsBacking.keys()).some((k) => k.startsWith(`${lsKey}:op:per_id_a:`) && k.endsWith(":delete")),
      ).toBe(true);
      expect((await tabA.listPacks()).map((p) => p.id)).toEqual(["per_id_b"]);
      expect((await tabB.listPacks()).map((p) => p.id)).toEqual(["per_id_b"]);

      // Equal-timestamp delete vs import on same ID (no BroadcastChannel, relying purely on per-ID localStorage)
      await Promise.all([
        tabA.deletePack("per_id_b"),
        tabB.importPack({ ...catBase, manifest: { ...catBase.manifest, id: "per_id_b", name: "Lower Reimport" } }),
      ]);
      const expectedAfterInterleave = (await tabA.listPacks()).map((p) => ({ id: p.id, name: p.name }));
      tabA.dispose();
      tabB.dispose();

      // True isolated module reload (clears SHARED_FALLBACK_STORES completely)
      vi.resetModules();
      const { PreviewPetPackAdapter: FreshAdapter1 } = await import("../src/adapters/previewPetPackAdapter");
      const reloaded = new FreshAdapter1("/assets/pets", lsKey);
      expect((await reloaded.listPacks()).map((p) => ({ id: p.id, name: p.name }))).toEqual(expectedAfterInterleave);
      reloaded.dispose();
    } finally {
      dateNowSpy.mockRestore();
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      }
      if (prevBroadcast === undefined) {
        delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = prevBroadcast;
      }
      cleanup();
    }
  });

  it("Round 8 回归: 无 Web Locks 下旧版本导入不覆盖已完成删除（独立模块重载验证）、满配额旧快照删除成功且 0.9999999999999999 配额一致", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const prevBroadcast = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

    try {
      const catBase = await buildBuiltinReapetBundle("black");

      // 1. 0.9999999999999999 fractional anchor manifest parity at 10,485,760 vs 10,485,764 bytes
      const nearOneManifestBase = {
        ...catBase.manifest,
        id: "near_one_cat",
        subtitle: "",
        stageAlignment: {
          ...catBase.manifest.stageAlignment,
          groundAnchor: { x: 0.9999999999999999, y: 330 },
        },
      };
      const baseBytes = new TextEncoder().encode(JSON.stringify(nearOneManifestBase)).byteLength;
      const exactNearOne = {
        ...nearOneManifestBase,
        subtitle: "a".repeat(MAX_BUNDLE_FILE_BYTES - baseBytes),
      };
      const overNearOne = {
        ...nearOneManifestBase,
        subtitle: "a".repeat(MAX_BUNDLE_FILE_BYTES + 4 - baseBytes),
      };
      expect(new TextEncoder().encode(JSON.stringify(exactNearOne)).byteLength).toBe(MAX_BUNDLE_FILE_BYTES);
      expect(new TextEncoder().encode(JSON.stringify(overNearOne)).byteLength).toBe(MAX_BUNDLE_FILE_BYTES + 4);
      expect(validateReapetBundle({ ...catBase, manifest: exactNearOne }).ok).toBe(true);
      expect(validateReapetBundle({ ...catBase, manifest: overNearOne }).ok).toBe(false);

      // 2. Without Web Locks: older import interleaved after higher-version delete does NOT resurrect deleted pack on isolated reload
      delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: {},
      });

      const lsBacking = new Map<string, string>();
      const lsKey = "round8-no-locks-crdt";
      const targetId = "interleave_cat";
      const isTargetUpsertOpKey = (k: string) =>
        k.startsWith(`${lsKey}:op:${targetId}:`) && k.endsWith(":upsert");

      // 模拟：Tab A 在低时间戳导入期间，Tab B 先完成了高时间戳 delete；
      // 即便 Tab A 随后向不可变 :op: 写入低版本条目，独立 :op:...:delete 键上的高版本墓碑仍保持删除态
      let interceptedFirstUpsert = false;
      let tabBDeletePromise: Promise<void> | null = null;
      vi.resetModules();
      const { PreviewPetPackAdapter: ModA } = await import("../src/adapters/previewPetPackAdapter");
      vi.resetModules();
      const { PreviewPetPackAdapter: ModB } = await import("../src/adapters/previewPetPackAdapter");

      const dateSpy = vi.spyOn(Date, "now");
      let currentNow = 1_700_001_000_000;
      dateSpy.mockImplementation(() => currentNow);

      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          get length() {
            return lsBacking.size;
          },
          key: (idx: number) => Array.from(lsBacking.keys())[idx] ?? null,
          getItem: (k: string) => lsBacking.get(k) ?? null,
          setItem: (k: string, v: string) => {
            if (!interceptedFirstUpsert && isTargetUpsertOpKey(k)) {
              interceptedFirstUpsert = true;
              // 在 Tab A 写入低版本 upsert 前，Tab B 以更高时间戳执行删除
              currentNow = 1_700_001_005_000;
              tabBDeletePromise = adapterB.deletePack(targetId);
            }
            lsBacking.set(k, v);
          },
          removeItem: (k: string) => {
            lsBacking.delete(k);
          },
        },
      });

      const adapterA = new ModA("/assets/pets", lsKey);
      const adapterB = new ModB("/assets/pets", lsKey);
      await adapterA.importPack({ ...catBase, manifest: { ...catBase.manifest, id: targetId, name: "Older Import" } });
      if (tabBDeletePromise) await tabBDeletePromise;
      adapterA.dispose();
      adapterB.dispose();
      dateSpy.mockRestore();

      // 独立重新加载模块（清空一切内存状态）：应保持已删除状态
      vi.resetModules();
      const { PreviewPetPackAdapter: FreshMod } = await import("../src/adapters/previewPetPackAdapter");
      const fresh1 = new FreshMod("/assets/pets", lsKey);
      expect(await fresh1.listPacks()).toEqual([]);
      fresh1.dispose();

      // 3. Full legacy localStorage store (QuotaExceededError on oversized writes) during deletePack strips legacy entry & stays deleted on reload
      const legacyKey = "round8-full-legacy";
      const legacyId = "legacy_full_cat";
      const legacyBacking = new Map<string, string>();
      const legacyBundle = {
        ...catBase,
        manifest: { ...catBase.manifest, id: legacyId, name: "Legacy Full Cat" },
      };
      const legacyEntryJson = JSON.stringify({
        [legacyId]: {
          id: legacyId,
          summary: {
            id: legacyId,
            name: "Legacy Full Cat",
            rendererKind: "procedural-cat",
            builtin: false,
            manifest: legacyBundle.manifest,
          },
          bundle: legacyBundle,
          updatedAt: 1_700_000_000_000,
        },
        keep_other: {
          id: "keep_other",
          summary: {
            id: "keep_other",
            name: "Other Cat",
            rendererKind: "procedural-cat",
            builtin: false,
            manifest: { ...catBase.manifest, id: "keep_other", name: "Other Cat" },
          },
          bundle: { ...catBase, manifest: { ...catBase.manifest, id: "keep_other", name: "Other Cat" } },
          updatedAt: 1_700_000_000_000,
        },
      });
      legacyBacking.set(legacyKey, legacyEntryJson);

      const quotaLimit = legacyEntryJson.length + 50; // 几乎已满，无法额外追加 tombstone 除非先清理旧条目
      const totalChars = () =>
        Array.from(legacyBacking.entries()).reduce((acc, [k, v]) => acc + k.length + v.length, 0);

      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          get length() {
            return legacyBacking.size;
          },
          key: (idx: number) => Array.from(legacyBacking.keys())[idx] ?? null,
          getItem: (k: string) => legacyBacking.get(k) ?? null,
          setItem: (k: string, v: string) => {
            const prevLen = legacyBacking.has(k) ? k.length + legacyBacking.get(k)!.length : 0;
            const nextTotal = totalChars() - prevLen + k.length + v.length;
            if (nextTotal > quotaLimit) {
              throw new Error("QuotaExceededError: localStorage full");
            }
            legacyBacking.set(k, v);
          },
          removeItem: (k: string) => {
            legacyBacking.delete(k);
          },
        },
      });

      vi.resetModules();
      const { PreviewPetPackAdapter: LegacyMod } = await import("../src/adapters/previewPetPackAdapter");
      const legacyAdapter = new LegacyMod("/assets/pets", legacyKey);
      expect((await legacyAdapter.listPacks()).map((p) => p.id)).toEqual(["keep_other", legacyId]);
      await legacyAdapter.deletePack(legacyId);
      expect((await legacyAdapter.listPacks()).map((p) => p.id)).toEqual(["keep_other"]);
      legacyAdapter.dispose();

      // 独立重新加载验证 legacy_full_cat 已被彻底移除且 keep_other 完好
      vi.resetModules();
      const { PreviewPetPackAdapter: LegacyFresh } = await import("../src/adapters/previewPetPackAdapter");
      const legacyReloaded = new LegacyFresh("/assets/pets", legacyKey);
      expect((await legacyReloaded.listPacks()).map((p) => p.id)).toEqual(["keep_other"]);
      legacyReloaded.dispose();
    } finally {
      if (prevNavigatorDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavigatorDesc);
      } else {
        delete (globalThis as unknown as { navigator?: unknown }).navigator;
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      }
      if (prevBroadcast === undefined) {
        delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = prevBroadcast;
      }
      cleanup();
    }
  });

  it("Round 9 回归: 无 Web Locks 下旧版本 delete(v200) 不会擦除并发新版本 import(v300)，独立重载后保留 v300 包", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const prevBroadcast = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

    try {
      const catBase = await buildBuiltinReapetBundle("black");
      delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });

      const lsKey = "round9-del200-imp300";
      const targetId = "race_del_imp_cat";
      const isTargetDeleteOpKey = (k: string) =>
        k.startsWith(`${lsKey}:op:${targetId}:`) && k.endsWith(":delete");
      const lsBacking = new Map<string, string>();

      vi.resetModules();
      const { PreviewPetPackAdapter: ModA } = await import("../src/adapters/previewPetPackAdapter");
      vi.resetModules();
      const { PreviewPetPackAdapter: ModB } = await import("../src/adapters/previewPetPackAdapter");

      let currentNow = 1_700_002_000_200;
      const dateSpy = vi.spyOn(Date, "now").mockImplementation(() => currentNow);

      let interceptedDeleteWrite = false;
      let tabBImportPromise: Promise<unknown> | null = null;
      const adapterA = new ModA("/assets/pets", lsKey);
      const adapterB = new ModB("/assets/pets", lsKey);

      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          get length() {
            return lsBacking.size;
          },
          key: (idx: number) => Array.from(lsBacking.keys())[idx] ?? null,
          getItem: (k: string) => lsBacking.get(k) ?? null,
          setItem: (k: string, v: string) => {
            if (!interceptedDeleteWrite && isTargetDeleteOpKey(k)) {
              interceptedDeleteWrite = true;
              // 在 Tab A 写入 v200 delete 前，Tab B 以更高时间戳 v300 完成导入
              currentNow = 1_700_002_000_300;
              tabBImportPromise = adapterB.importPack({
                ...catBase,
                manifest: { ...catBase.manifest, id: targetId, name: "Newer Import v300" },
              });
            }
            lsBacking.set(k, v);
          },
          removeItem: (k: string) => {
            lsBacking.delete(k);
          },
        },
      });

      await adapterA.deletePack(targetId);
      if (tabBImportPromise) await tabBImportPromise;
      adapterA.dispose();
      adapterB.dispose();
      dateSpy.mockRestore();

      // 独立重新加载验证 v300 新导入包未被 v200 删除擦除
      vi.resetModules();
      const { PreviewPetPackAdapter: FreshMod } = await import("../src/adapters/previewPetPackAdapter");
      const reloaded = new FreshMod("/assets/pets", lsKey);
      const list = await reloaded.listPacks();
      expect(list.map((p) => ({ id: p.id, name: p.name }))).toEqual([
        { id: targetId, name: "Newer Import v300" },
      ]);
      reloaded.dispose();
    } finally {
      if (prevNavigatorDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavigatorDesc);
      } else {
        delete (globalThis as unknown as { navigator?: unknown }).navigator;
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      }
      if (prevBroadcast === undefined) {
        delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = prevBroadcast;
      }
      cleanup();
    }
  });

  it("Round 10a 回归: 无 Web Locks/IndexedDB 下暂停在版本检查后的旧 import(v200) 恢复写入时不会覆盖已提交的新 import(v300)", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const prevBroadcast = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

    let dateSpy: ReturnType<typeof vi.spyOn> | null = null;
    try {
      const catBase = await buildBuiltinReapetBundle("black");
      delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });

      const lsKey = "round10a-paused-imp200-imp300";
      const targetId = "race_paused_imp_cat";
      const lsBacking = new Map<string, string>();
      let readSnapshot: Map<string, string> | null = null;

      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          get length() {
            return (readSnapshot ?? lsBacking).size;
          },
          key: (idx: number) => Array.from((readSnapshot ?? lsBacking).keys())[idx] ?? null,
          getItem: (k: string) => (readSnapshot ?? lsBacking).get(k) ?? null,
          setItem: (k: string, v: string) => {
            // 当旧版本 v200 进入真实写入（版本检查之后）时切回实时存储，模拟跨标签页暂停恢复
            readSnapshot = null;
            lsBacking.set(k, v);
          },
          removeItem: (k: string) => {
            readSnapshot = null;
            lsBacking.delete(k);
          },
        },
      });

      let currentNow = 1_700_003_000_100;
      dateSpy = vi.spyOn(Date, "now").mockImplementation(() => currentNow);

      vi.resetModules();
      const { PreviewPetPackAdapter: SeedMod } = await import("../src/adapters/previewPetPackAdapter");
      const seedAdapter = new SeedMod("/assets/pets", lsKey);
      await seedAdapter.importPack({
        ...catBase,
        manifest: { ...catBase.manifest, id: targetId, name: "Seed v100" },
      });
      seedAdapter.dispose();

      // 捕获 v100 快照供 Tab A 在版本检查阶段读取
      const v100Snapshot = new Map(lsBacking);

      vi.resetModules();
      const { PreviewPetPackAdapter: ModA } = await import("../src/adapters/previewPetPackAdapter");
      vi.resetModules();
      const { PreviewPetPackAdapter: ModB } = await import("../src/adapters/previewPetPackAdapter");

      const adapterA = new ModA("/assets/pets", lsKey);
      const adapterB = new ModB("/assets/pets", lsKey);
      await adapterA.listPacks();

      // Tab B 先以更高时间戳 v300 提交导入并压缩清理 v100
      currentNow = 1_700_003_000_300;
      await adapterB.importPack({
        ...catBase,
        manifest: { ...catBase.manifest, id: targetId, name: "Winner v300" },
      });

      // Tab A 带着过期 v100 版本检查视图以 v200 恢复写入并执行压缩
      readSnapshot = v100Snapshot;
      currentNow = 1_700_003_000_200;
      await adapterA.importPack({
        ...catBase,
        manifest: { ...catBase.manifest, id: targetId, name: "Stale v200" },
      });
      readSnapshot = null;

      adapterA.dispose();
      adapterB.dispose();

      // 独立重新加载模块：必须保留 Winner v300
      vi.resetModules();
      const { PreviewPetPackAdapter: FreshMod } = await import("../src/adapters/previewPetPackAdapter");
      const reloaded = new FreshMod("/assets/pets", lsKey);
      expect((await reloaded.listPacks()).map((p) => ({ id: p.id, name: p.name }))).toEqual([
        { id: targetId, name: "Winner v300" },
      ]);
      expect((await reloaded.readPack(targetId)).manifest.name).toBe("Winner v300");
      reloaded.dispose();
    } finally {
      dateSpy?.mockRestore();
      if (prevNavigatorDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavigatorDesc);
      } else {
        delete (globalThis as unknown as { navigator?: unknown }).navigator;
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      }
      if (prevBroadcast === undefined) {
        delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = prevBroadcast;
      }
      cleanup();
    }
  });

  it("Round 10b 回归: 无 Web Locks/IndexedDB 且满配额下暂停的旧 delete(v200) 配额恢复不会删除并发新 import(v300)", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const prevBroadcast = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

    let dateSpy: ReturnType<typeof vi.spyOn> | null = null;
    try {
      const catBase = await buildBuiltinReapetBundle("black");
      delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });

      const lsKey = "round10b-quota-del200-imp300";
      const targetId = "race_quota_del_imp_cat";
      const lsBacking = new Map<string, string>();
      let readSnapshot: Map<string, string> | null = null;
      let quotaLimit = Number.POSITIVE_INFINITY;
      let forceNextSetQuotaOnce = false;
      const totalChars = () =>
        Array.from(lsBacking.entries()).reduce((acc, [k, v]) => acc + k.length + v.length, 0);

      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          get length() {
            return (readSnapshot ?? lsBacking).size;
          },
          key: (idx: number) => Array.from((readSnapshot ?? lsBacking).keys())[idx] ?? null,
          getItem: (k: string) => (readSnapshot ?? lsBacking).get(k) ?? null,
          setItem: (k: string, v: string) => {
            readSnapshot = null;
            if (forceNextSetQuotaOnce) {
              forceNextSetQuotaOnce = false;
              throw new Error("QuotaExceededError: localStorage full");
            }
            const prevLen = lsBacking.has(k) ? k.length + lsBacking.get(k)!.length : 0;
            const nextTotal = totalChars() - prevLen + k.length + v.length;
            if (nextTotal > quotaLimit) {
              throw new Error("QuotaExceededError: localStorage full");
            }
            lsBacking.set(k, v);
          },
          removeItem: (k: string) => {
            readSnapshot = null;
            lsBacking.delete(k);
          },
        },
      });

      let currentNow = 1_700_004_000_100;
      dateSpy = vi.spyOn(Date, "now").mockImplementation(() => currentNow);

      vi.resetModules();
      const { PreviewPetPackAdapter: SeedMod } = await import("../src/adapters/previewPetPackAdapter");
      const seedAdapter = new SeedMod("/assets/pets", lsKey);
      await seedAdapter.importPack({
        ...catBase,
        manifest: { ...catBase.manifest, id: targetId, name: "Seed v100" },
      });
      seedAdapter.dispose();

      // 设置满配额阈值：恰好容纳单个包记录，无法在不清理旧记录时追加写入（delete tombstone 也约 180+ 字符，+100 仍会触发配额异常）
      quotaLimit = totalChars() + 100;
      const v100Snapshot = new Map(lsBacking);

      vi.resetModules();
      const { PreviewPetPackAdapter: ModA } = await import("../src/adapters/previewPetPackAdapter");
      vi.resetModules();
      const { PreviewPetPackAdapter: ModB } = await import("../src/adapters/previewPetPackAdapter");
      vi.resetModules();
      const { PreviewPetPackAdapter: ModC } = await import("../src/adapters/previewPetPackAdapter");

      // Tab A 与 Tab C 都在 v300 提交前完成水合（只观察到 v100，未观察到 v300 逻辑时钟）
      const adapterA = new ModA("/assets/pets", lsKey);
      const adapterB = new ModB("/assets/pets", lsKey);
      const adapterC = new ModC("/assets/pets", lsKey);
      await adapterA.listPacks();
      await adapterC.listPacks();

      // Tab B 以 v300 导入（在满配额下通过安全压缩 v100 后提交 v300）
      currentNow = 1_700_004_000_300;
      await adapterB.importPack({
        ...catBase,
        manifest: { ...catBase.manifest, id: targetId, name: "Winner Quota v300" },
      });
      expect(
        Array.from(lsBacking.keys()).some(
          (k) => k.startsWith(`${lsKey}:op:${targetId}:`) && k.endsWith(":upsert"),
        ),
      ).toBe(true);

      // Tab A 的 v200 delete 在版本检查阶段只看到 v100，随后命中满配额进入 compactLocalStorageForId 恢复分支
      readSnapshot = v100Snapshot;
      forceNextSetQuotaOnce = true;
      currentNow = 1_700_004_000_200;
      await expect(adapterA.deletePack(targetId)).resolves.toBeUndefined();
      readSnapshot = null;

      // 同时验证：即便配额刚好允许 tombstone 写入（v300 + v250 tombstone 共存），v300 依然胜出
      quotaLimit = totalChars() + 1024;
      const v300SnapshotForC = new Map(lsBacking);
      readSnapshot = new Map(v100Snapshot);
      forceNextSetQuotaOnce = true;
      currentNow = 1_700_004_000_250;
      await expect(adapterC.deletePack(targetId)).resolves.toBeUndefined();
      readSnapshot = null;
      // 确认 v300 :op: 键仍然存在
      expect(
        Array.from(lsBacking.keys()).some(
          (k) => k.startsWith(`${lsKey}:op:${targetId}:`) && k.endsWith(":upsert") && v300SnapshotForC.has(k),
        ),
      ).toBe(true);

      adapterA.dispose();
      adapterB.dispose();
      adapterC.dispose();

      // 独立重新加载模块：必须保留 Winner Quota v300
      vi.resetModules();
      const { PreviewPetPackAdapter: FreshMod } = await import("../src/adapters/previewPetPackAdapter");
      const reloaded = new FreshMod("/assets/pets", lsKey);
      expect((await reloaded.listPacks()).map((p) => ({ id: p.id, name: p.name }))).toEqual([
        { id: targetId, name: "Winner Quota v300" },
      ]);
      expect((await reloaded.readPack(targetId)).manifest.name).toBe("Winner Quota v300");
      reloaded.dispose();
    } finally {
      dateSpy?.mockRestore();
      if (prevNavigatorDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavigatorDesc);
      } else {
        delete (globalThis as unknown as { navigator?: unknown }).navigator;
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      }
      if (prevBroadcast === undefined) {
        delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = prevBroadcast;
      }
      cleanup();
    }
  });

  it("Round 11 回归: 无 IndexedDB 且配额不足时超限替换包拒绝提交并完整保留原有持久包（内存、localStorage 与独立重载一致）", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const prevBroadcast = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

    try {
      const catBase = await buildBuiltinReapetBundle("black");
      delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });

      const lsKey = "round11-oversized-replace-quota";
      const targetId = "durable_quota_cat";
      const lsBacking = new Map<string, string>();
      const totalChars = () =>
        Array.from(lsBacking.entries()).reduce((acc, [k, v]) => acc + k.length + v.length, 0);
      let quotaLimit = Number.POSITIVE_INFINITY;

      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          get length() {
            return lsBacking.size;
          },
          key: (idx: number) => Array.from(lsBacking.keys())[idx] ?? null,
          getItem: (k: string) => lsBacking.get(k) ?? null,
          setItem: (k: string, v: string) => {
            const prevLen = lsBacking.has(k) ? k.length + lsBacking.get(k)!.length : 0;
            const nextTotal = totalChars() - prevLen + k.length + v.length;
            if (nextTotal > quotaLimit) {
              throw new Error("QuotaExceededError: localStorage full");
            }
            lsBacking.set(k, v);
          },
          removeItem: (k: string) => {
            lsBacking.delete(k);
          },
        },
      });

      vi.resetModules();
      const { PreviewPetPackAdapter: Mod } = await import("../src/adapters/previewPetPackAdapter");
      const adapter = new Mod("/assets/pets", lsKey);

      await adapter.importPack({
        ...catBase,
        manifest: { ...catBase.manifest, id: targetId, name: "Original Durable Cat", subtitle: "v1" },
      });
      const baselineChars = totalChars();
      // 仅留少量余量：足以恢复原条目，但不足以写入超限替换包
      quotaLimit = baselineChars + 512;

      const changeListener = vi.fn();
      const unlisten = await adapter.onPacksChanged(changeListener);

      const oversizedReplacement = {
        ...catBase,
        manifest: {
          ...catBase.manifest,
          id: targetId,
          name: "Oversized Replacement Cat",
          subtitle: "x".repeat(4000),
        },
      };

      await expect(adapter.importPack(oversizedReplacement)).rejects.toThrow("浏览器本地存储空间不足");
      expect(changeListener).not.toHaveBeenCalled();

      // 内存状态与 localStorage 仍完整保留原有持久版本
      expect((await adapter.listPacks()).map((p) => ({ id: p.id, name: p.name }))).toEqual([
        { id: targetId, name: "Original Durable Cat" },
      ]);
      expect((await adapter.readPack(targetId)).manifest.name).toBe("Original Durable Cat");
      expect(
        Array.from(lsBacking.keys()).some(
          (k) => k.startsWith(`${lsKey}:op:${targetId}:`) && k.endsWith(":upsert"),
        ),
      ).toBe(true);

      unlisten();
      adapter.dispose();

      // 独立重新加载模块：仍加载原有持久包
      vi.resetModules();
      const { PreviewPetPackAdapter: FreshMod } = await import("../src/adapters/previewPetPackAdapter");
      const reloaded = new FreshMod("/assets/pets", lsKey);
      expect((await reloaded.listPacks()).map((p) => ({ id: p.id, name: p.name }))).toEqual([
        { id: targetId, name: "Original Durable Cat" },
      ]);
      expect((await reloaded.readPack(targetId)).manifest.name).toBe("Original Durable Cat");
      reloaded.dispose();
    } finally {
      if (prevNavigatorDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavigatorDesc);
      } else {
        delete (globalThis as unknown as { navigator?: unknown }).navigator;
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      }
      if (prevBroadcast === undefined) {
        delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = prevBroadcast;
      }
      cleanup();
    }
  });

  it("Round 12 回归: 跨 ID 配额并发竞态下命名空间级锁与增量预探测保护原持久包不被移除（独立重载保留原包）", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const prevBroadcast = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

    try {
      const catBase = await buildBuiltinReapetBundle("black");
      delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;

      const lsKey = "round12-cross-id-quota-race";
      const activeLocks = new Set<string>();
      const observedLockNames: string[] = [];
      const lockTailMap = new Map<string, Promise<void>>();

      Object.defineProperty(globalThis, "navigator", {
        configurable: true,
        value: {
          locks: {
            request(name: string, fn: () => unknown) {
              observedLockNames.push(name);
              const prev = lockTailMap.get(name) ?? Promise.resolve();
              const next = prev.then(async () => {
                expect(activeLocks.has(name)).toBe(false);
                activeLocks.add(name);
                try {
                  return await fn();
                } finally {
                  activeLocks.delete(name);
                }
              });
              lockTailMap.set(
                name,
                next.then(
                  () => undefined,
                  () => undefined,
                ),
              );
              return next;
            },
          },
        },
      });

      const lsBacking = new Map<string, string>();
      const totalChars = () =>
        Array.from(lsBacking.entries()).reduce((acc, [k, v]) => acc + k.length + v.length, 0);
      let quotaLimit = Number.POSITIVE_INFINITY;
      const removedKeys: string[] = [];

      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          get length() {
            return lsBacking.size;
          },
          key: (idx: number) => Array.from(lsBacking.keys())[idx] ?? null,
          getItem: (k: string) => lsBacking.get(k) ?? null,
          setItem: (k: string, v: string) => {
            const prevLen = lsBacking.has(k) ? k.length + lsBacking.get(k)!.length : 0;
            const nextTotal = totalChars() - prevLen + k.length + v.length;
            if (nextTotal > quotaLimit) {
              throw new Error("QuotaExceededError: localStorage full");
            }
            lsBacking.set(k, v);
          },
          removeItem: (k: string) => {
            if (lsBacking.delete(k)) {
              removedKeys.push(k);
            }
          },
        },
      });

      vi.resetModules();
      const { PreviewPetPackAdapter: Mod } = await import("../src/adapters/previewPetPackAdapter");
      const adapter = new Mod("/assets/pets", lsKey);

      await adapter.importPack({
        ...catBase,
        manifest: {
          ...catBase.manifest,
          id: "durable_cat",
          name: "Original Durable Cat",
          subtitle: "v".repeat(300),
        },
      });
      const durableKey = Array.from(lsBacking.keys()).find((k) =>
        k.startsWith(`${lsKey}:op:durable_cat:`),
      );
      expect(durableKey).toBeTruthy();

      const smallOtherPack = {
        ...catBase,
        manifest: { ...catBase.manifest, id: "other_cat", name: "Small Other Cat", subtitle: "s" },
      };
      // 先测出 smallOtherPack 实际持久化字节长度再移除，保证配额精确够容纳 smallOtherPack 但远小于 +4000 替换包
      const beforeMeasureChars = totalChars();
      await adapter.importPack(smallOtherPack);
      const otherEntryKey = Array.from(lsBacking.keys()).find((k) =>
        k.startsWith(`${lsKey}:op:other_cat:`),
      );
      expect(otherEntryKey).toBeTruthy();
      const otherEntryChars = totalChars() - beforeMeasureChars;
      await adapter.deletePack("other_cat");
      for (const k of Array.from(lsBacking.keys())) {
        if (k.startsWith(`${lsKey}:op:other_cat:`)) {
          lsBacking.delete(k);
        }
      }

      const oversizedDurable = {
        ...catBase,
        manifest: {
          ...catBase.manifest,
          id: "durable_cat",
          name: "Oversized Durable Replacement",
          subtitle: "x".repeat(4000),
        },
      };
      quotaLimit = totalChars() + otherEntryChars + 128;
      removedKeys.length = 0;

      // 并发发起 durable_cat 超限替换 与 other_cat 新包写入
      const [durableResult, otherResult] = await Promise.allSettled([
        adapter.importPack(oversizedDurable),
        adapter.importPack(smallOtherPack),
      ]);

      expect(durableResult.status).toBe("rejected");
      expect(otherResult.status).toBe("fulfilled");
      // 均使用命名空间级同一锁串行化，而非按 ID 拆分锁
      expect(observedLockNames.every((n) => n === `rea-clack-ls:${lsKey}`)).toBe(true);
      // 增量预探测拦截在删除原包之前，durable_cat 原键从未被移除
      expect(removedKeys).not.toContain(durableKey);
      expect(lsBacking.has(durableKey!)).toBe(true);

      expect((await adapter.readPack("durable_cat")).manifest.name).toBe("Original Durable Cat");
      adapter.dispose();

      // 独立重载验证 durable_cat 原持久版本与 other_cat 均完好存在
      vi.resetModules();
      const { PreviewPetPackAdapter: FreshMod } = await import("../src/adapters/previewPetPackAdapter");
      const reloaded = new FreshMod("/assets/pets", lsKey);
      expect((await reloaded.listPacks()).map((p) => ({ id: p.id, name: p.name }))).toEqual([
        { id: "durable_cat", name: "Original Durable Cat" },
        { id: "other_cat", name: "Small Other Cat" },
      ]);
      expect((await reloaded.readPack("durable_cat")).manifest.name).toBe("Original Durable Cat");
      reloaded.dispose();
    } finally {
      if (prevNavigatorDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavigatorDesc);
      } else {
        delete (globalThis as unknown as { navigator?: unknown }).navigator;
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      }
      if (prevBroadcast === undefined) {
        delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = prevBroadcast;
      }
      cleanup();
    }
  });

  it("Round 13 回归: 满配额首次导入报错不静默成功、回滚亦失败时不保留内存幽灵包、且拦截无效 rig.signalMap/boneBindings/physicsChains", async () => {
    const cleanup = installPublicPetsFetchAndImageStub();
    const prevBroadcast = (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
    const prevLocalStorageDesc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");

    try {
      // 1. validateReapetBundle 严格拦截 rig.signalMap / boneBindings / physicsChains 损坏条目
      const bingoBase = await buildBuiltinReapetBundle("bingo");
      const rigBase = JSON.parse(bingoBase.files["rig.json"]!.content) as Record<string, unknown>;

      const badSignalMapBundle = {
        ...bingoBase,
        manifest: { ...bingoBase.manifest, id: "bad_signal_map" },
        files: {
          ...bingoBase.files,
          "rig.json": { encoding: "utf8" as const, content: JSON.stringify({ ...rigBase, signalMap: [null] }) },
        },
      };
      const resSignal = validateReapetBundle(badSignalMapBundle);
      expect(resSignal.ok).toBe(false);
      if (!resSignal.ok) {
        expect(resSignal.error).toContain("signalMap[0]");
      }

      const badBoneBindingsBundle = {
        ...bingoBase,
        manifest: { ...bingoBase.manifest, id: "bad_bone_bindings" },
        files: {
          ...bingoBase.files,
          "rig.json": {
            encoding: "utf8" as const,
            content: JSON.stringify({
              ...rigBase,
              boneBindings: { Body: [null] },
            }),
          },
        },
      };
      const resBoneBindings = validateReapetBundle(badBoneBindingsBundle);
      expect(resBoneBindings.ok).toBe(false);
      if (!resBoneBindings.ok) {
        expect(resBoneBindings.error).toContain("boneBindings");
      }

      const badPhysicsChainsBundle = {
        ...bingoBase,
        manifest: { ...bingoBase.manifest, id: "bad_physics_chains" },
        files: {
          ...bingoBase.files,
          "rig.json": { encoding: "utf8" as const, content: JSON.stringify({ ...rigBase, physicsChains: [null] }) },
        },
      };
      const resPhysics = validateReapetBundle(badPhysicsChainsBundle);
      expect(resPhysics.ok).toBe(false);
      if (!resPhysics.ok) {
        expect(resPhysics.error).toContain("physicsChains[0]");
      }

      // 2. 无 IndexedDB 下：首次导入遇满配额 localStorage 拒绝静默成功；而 localStorage 缺失/不可读仍降级内存模式
      const catBase = await buildBuiltinReapetBundle("black");
      delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      Object.defineProperty(globalThis, "navigator", { configurable: true, value: {} });

      // 2a. localStorage === undefined 时仍可降级到共享内存模式
      delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      vi.resetModules();
      const { PreviewPetPackAdapter: MemMod } = await import("../src/adapters/previewPetPackAdapter");
      const memAdapter = new MemMod("/assets/pets", "round13-no-ls");
      await memAdapter.importPack({
        ...catBase,
        manifest: { ...catBase.manifest, id: "mem_fallback_cat", name: "Memory Fallback Cat" },
      });
      expect((await memAdapter.listPacks()).map((p) => p.id)).toEqual(["mem_fallback_cat"]);
      memAdapter.dispose();

      // 2b. localStorage 存在但满配额：首次导入必须抛错，且内存不保留、不触发变更通知
      const lsKey = "round13-full-first-and-rollback-fail";
      const lsBacking = new Map<string, string>();
      const totalChars = () =>
        Array.from(lsBacking.entries()).reduce((acc, [k, v]) => acc + k.length + v.length, 0);
      let quotaLimit = 32; // 已满，首次写入必定触发 QuotaExceededError
      let onRemoveHook: ((k: string) => void) | null = null;

      Object.defineProperty(globalThis, "localStorage", {
        configurable: true,
        value: {
          get length() {
            return lsBacking.size;
          },
          key: (idx: number) => Array.from(lsBacking.keys())[idx] ?? null,
          getItem: (k: string) => lsBacking.get(k) ?? null,
          setItem: (k: string, v: string) => {
            const prevLen = lsBacking.has(k) ? k.length + lsBacking.get(k)!.length : 0;
            const nextTotal = totalChars() - prevLen + k.length + v.length;
            if (nextTotal > quotaLimit) {
              throw new Error("QuotaExceededError: localStorage full");
            }
            lsBacking.set(k, v);
          },
          removeItem: (k: string) => {
            const deleted = lsBacking.delete(k);
            if (deleted && onRemoveHook) {
              onRemoveHook(k);
            }
          },
        },
      });

      vi.resetModules();
      const { PreviewPetPackAdapter: FullMod } = await import("../src/adapters/previewPetPackAdapter");
      const fullAdapter = new FullMod("/assets/pets", lsKey);
      const firstImportListener = vi.fn();
      const unlistenFirst = await fullAdapter.onPacksChanged(firstImportListener);

      await expect(
        fullAdapter.importPack({
          ...catBase,
          manifest: { ...catBase.manifest, id: "first_full_cat", name: "First Full Cat" },
        }),
      ).rejects.toThrow("浏览器本地存储空间不足，无法保存角色包");
      expect(firstImportListener).not.toHaveBeenCalled();
      expect(await fullAdapter.listPacks()).toEqual([]);
      await expect(fullAdapter.readPack("first_full_cat")).rejects.toThrow("未找到角色包");
      unlistenFirst();

      // 3. 替换重试与备份回滚同时因其他标签页抢占配额而失败时：importPack 拒绝且内存不残留幽灵包，与重载视图一致
      quotaLimit = Number.POSITIVE_INFINITY;
      await fullAdapter.importPack({
        ...catBase,
        manifest: {
          ...catBase.manifest,
          id: "ghost_check_cat",
          name: "Original Durable Cat",
          subtitle: "v".repeat(300),
        },
      });
      const durableKey = Array.from(lsBacking.keys()).find((k) =>
        k.startsWith(`${lsKey}:op:ghost_check_cat:`),
      );
      expect(durableKey).toBeTruthy();

      const originalChars = totalChars();
      // 设配额为刚好容纳原包（或同等大小略小替换），首次 setItem 失败后进入 compactLocalStorageForId
      quotaLimit = originalChars + 200;
      let stoleQuota = false;
      onRemoveHook = (k: string) => {
        if (k === durableKey && !stoleQuota) {
          stoleQuota = true;
          // 模拟无 Web Locks 下另一标签页立刻占满刚释放的配额，导致后续替换重试与备份恢复都失败
          lsBacking.set("other_tab:steal_quota", "s".repeat(originalChars));
        }
      };

      const listener = vi.fn();
      const unlistenReplace = await fullAdapter.onPacksChanged(listener);
      await expect(
        fullAdapter.importPack({
          ...catBase,
          manifest: {
            ...catBase.manifest,
            id: "ghost_check_cat",
            name: "Same Size Replacement",
            subtitle: "r".repeat(250),
          },
        }),
      ).rejects.toThrow("浏览器本地存储空间不足，无法替换角色包");
      expect(stoleQuota).toBe(true);
      expect(listener).toHaveBeenCalled();
      // 内存绝不能保留幽灵包（必须与持久化视图一致）
      expect(await fullAdapter.listPacks()).toEqual([]);
      await expect(fullAdapter.readPack("ghost_check_cat")).rejects.toThrow("未找到角色包");
      unlistenReplace();
      fullAdapter.dispose();

      // 独立重载验证同样无幽灵包
      vi.resetModules();
      const { PreviewPetPackAdapter: FreshMod } = await import("../src/adapters/previewPetPackAdapter");
      const reloaded = new FreshMod("/assets/pets", lsKey);
      expect(await reloaded.listPacks()).toEqual([]);
      reloaded.dispose();
    } finally {
      if (prevNavigatorDesc) {
        Object.defineProperty(globalThis, "navigator", prevNavigatorDesc);
      } else {
        delete (globalThis as unknown as { navigator?: unknown }).navigator;
      }
      if (prevLocalStorageDesc) {
        Object.defineProperty(globalThis, "localStorage", prevLocalStorageDesc);
      } else {
        delete (globalThis as unknown as { localStorage?: unknown }).localStorage;
      }
      if (prevBroadcast === undefined) {
        delete (globalThis as unknown as { BroadcastChannel?: unknown }).BroadcastChannel;
      } else {
        (globalThis as unknown as { BroadcastChannel: unknown }).BroadcastChannel = prevBroadcast;
      }
      cleanup();
    }
  });
});
