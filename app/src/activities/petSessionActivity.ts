// 主桌宠会话编排 Activity:
// 承载生命周期、设置应用、输入帧投递、音效节流、命中区同步、能力驱动交互决策、宠物包热重载与调试钩子；
// 通过构造函数注入窄 Ports，不直接拼装 DOM，不依赖外部 SDK 或视图层。

import type { BingoAPI } from "../abilities/bingo/types";
import type { CharacterStage } from "../abilities/character/characterStage";
import type { PetActor } from "../abilities/pet/petActor";
import type { PoseEngine } from "../abilities/pose/engine";
import { defaultPose, type Pose } from "../abilities/pose/pose";
import { ANCHOR_X, ANCHOR_Y, CANVAS_HEIGHT, CANVAS_WIDTH, GLOBAL_SCALE } from "../abilities/scene/layout";
import type { Renderer } from "../abilities/scene/renderer";
import type { InputProviderPort, PetGateway, PetPackGateway, SoundPort, WindowDragPort } from "../ports";
import type { PetPackSummary } from "../types/petManifest";
import type { Breed, PetInputFrame, Settings } from "../types/protocol";
import { DEFAULT_SETTINGS, mergeSettings } from "../types/settings";

const WORLD_K = (scale: number): number => scale * GLOBAL_SCALE;

declare global {
  interface Window {
    Pet?: PetActor;
    Bingo?: BingoAPI;
  }
}

export interface PetStageInfo {
  breed: Breed;
  actor: PetActor | null;
  packs: PetPackSummary[];
}

/** 调试/验收钩子:注入冻结姿态、切换品种、当前活跃角色 */
export interface ReaDebug {
  setPose: (patch: Partial<Pose> | null) => void;
  engine: PoseEngine;
  renderer: Renderer;
  activeActor: () => PetActor | null;
  selectBreed: (breed: Breed, animate?: boolean) => void;
  debugHandover: (from: Breed, to: Breed, t: number) => void;
  clearHandover: () => void;
}

export interface ViewportMetrics {
  getWindowSize(): { width: number; height: number; dpr: number };
  getCanvasMetrics(): { rectLeft: number; rectTop: number; rectWidth: number; rectHeight: number; pixelWidth: number };
}

export interface PointerSample {
  clientX: number;
  clientY: number;
  button: number;
  ctrlKey: boolean;
  now: number;
}

export interface PetSessionDeps {
  gateway: PetGateway;
  dragPort: WindowDragPort;
  inputProvider: InputProviderPort;
  sound: SoundPort;
  renderer: Renderer;
  engine: PoseEngine;
  characterStage: CharacterStage;
  petPackGateway?: PetPackGateway;
  viewport?: ViewportMetrics;
  onRecoveryChange?: (visible: boolean) => void;
  onBreedChange?: (breed: Breed) => void;
  onStageChange?: (info: PetStageInfo) => void;
}

const DEFAULT_VIEWPORT: ViewportMetrics = {
  getWindowSize: () => ({
    width: typeof window !== "undefined" ? window.innerWidth : CANVAS_WIDTH,
    height: typeof window !== "undefined" ? window.innerHeight : CANVAS_HEIGHT,
    dpr: typeof window !== "undefined" ? window.devicePixelRatio || 1 : 1,
  }),
  getCanvasMetrics: () => ({
    rectLeft: 0,
    rectTop: 0,
    rectWidth: CANVAS_WIDTH,
    rectHeight: CANVAS_HEIGHT,
    pixelWidth: CANVAS_WIDTH,
  }),
};

function supportsBingoApiAlias(actor: PetActor | null): boolean {
  if (!actor) return false;
  return (
    typeof actor.setState === "function" &&
    typeof actor.playMotion === "function" &&
    typeof actor.setExpression === "function"
  );
}

export class PetSessionActivity {
  private readonly gateway: PetGateway;
  private readonly dragPort: WindowDragPort;
  private readonly inputProvider: InputProviderPort;
  private readonly sound: SoundPort;
  private readonly renderer: Renderer;
  private readonly engine: PoseEngine;
  private readonly characterStage: CharacterStage;
  private readonly petPackGateway?: PetPackGateway;
  private readonly viewport: ViewportMetrics;
  private readonly onRecoveryChange?: (visible: boolean) => void;
  private readonly onBreedChange?: (breed: Breed) => void;
  private readonly onStageChange?: (info: PetStageInfo) => void;

  private settings: Settings = { ...DEFAULT_SETTINGS };
  private latestSettingsRev = 0;
  private receivedActionDuringStart = false;
  private hasLiveFrame = false;
  private lastInputRevision = 0;
  private debugPose: Pose | null = null;
  private attachedDebugRef: ReaDebug | null = null;
  private attachedPetRef: PetActor | null = null;
  private attachedBingoRef: BingoAPI | null = null;
  private hasStarted = false;
  private syncPacksGen = 0;
  private latestSyncPromise: Promise<void> | null = null;
  private raf = 0;
  private disposed = false;
  private visible = true;
  private lastSeq = 0;
  private lastRender = 0;
  private lastTick = 0;
  private frameSystemPrivacy = false;
  private frameTypingActive = false;
  private framePrivacy = false;
  private framePaused = false;
  private boundsCheckDone = false;
  private recoveryShown = false;
  private hadDemoCursor = false;
  private unlisteners: Array<() => void> = [];

  private lastHitRegionsJson = "";
  private hitRegionsBusy = false;
  private hitRegionsPending = false;

  // 指针与原生拖拽状态
  private downPos: { x: number; y: number; at: number } | null = null;
  private prevMove: { x: number; y: number; at: number } | null = null;
  private dragging = false;
  private draggingActor: PetActor | null = null;
  private dragSessionId = 0;
  private nativeDragSawMove = false;
  private nativeDragFallbackTimer: ReturnType<typeof setTimeout> | null = null;
  private nativeDragSettleTimer: ReturnType<typeof setTimeout> | null = null;
  private lastClickAt = 0;

  constructor(deps: PetSessionDeps) {
    this.gateway = deps.gateway;
    this.dragPort = deps.dragPort;
    this.inputProvider = deps.inputProvider;
    this.sound = deps.sound;
    this.renderer = deps.renderer;
    this.engine = deps.engine;
    this.characterStage = deps.characterStage;
    if (deps.petPackGateway) this.petPackGateway = deps.petPackGateway;
    this.viewport = deps.viewport ?? DEFAULT_VIEWPORT;
    if (deps.onRecoveryChange) this.onRecoveryChange = deps.onRecoveryChange;
    if (deps.onBreedChange) this.onBreedChange = deps.onBreedChange;
    if (deps.onStageChange) this.onStageChange = deps.onStageChange;
  }

  async start(): Promise<void> {
    if (this.disposed) return;
    this.characterStage.setOnActorChange(() => {
      if (this.disposed || !this.hasStarted) return;
      this.syncGlobalPetHooks();
      this.notifyStageAndBreed();
    });
    const assetsReady = this.characterStage.init();

    // 先建立事件监听，再拉取 getState() 快照，避免启动空档期漏掉托盘设置/显隐事件
    if (this.gateway.isNative) {
      const ok = await this.subscribeNativeChannels();
      if (!ok || this.disposed) return;
    }

    if (this.petPackGateway) {
      const unPacks = await this.petPackGateway.onPacksChanged(() => {
        void this.syncInstalledPacks();
      });
      if (this.disposed) {
        unPacks();
        return;
      }
      this.unlisteners.push(unPacks);
    }

    try {
      const state = await this.gateway.getState();
      if (this.disposed) return;
      const snapRev = typeof state.settings.revision === "number" ? state.settings.revision : null;
      if (snapRev === null || snapRev >= this.latestSettingsRev) {
        if (snapRev !== null) this.latestSettingsRev = snapRev;
        this.settings = mergeSettings(DEFAULT_SETTINGS, state.settings);
      }
      if (!this.receivedActionDuringStart && typeof state.visible === "boolean") {
        this.visible = state.visible;
      }
      if (state.input && state.input.seq !== undefined) this.applyFrame(state.input);
    } catch (err) {
      console.error("get_state 失败,使用默认状态", err);
    }
    if (this.disposed) return;

    await assetsReady;
    if (this.disposed) return;

    if (this.petPackGateway) {
      await this.syncInstalledPacks();
      while (this.latestSyncPromise && !this.disposed) {
        await this.latestSyncPromise;
      }
      if (this.disposed) return;
    }

    const initialBreed = this.characterStage.getRegistry().has(this.settings.breed)
      ? this.settings.breed
      : "bingo";

    this.characterStage.selectBreed(initialBreed, false);
    this.characterStage.configure({
      duelVoice: this.settings.duelVoice,
      reducedMotion: this.settings.reducedMotion,
      animationEnabled: this.settings.animationEnabled,
    });
    this.engine.configure(this.toEngineSettings());
    this.syncRendererOptions();
    this.syncRecoveryVisibility();
    this.notifyStageAndBreed();

    await this.inputProvider.start();
    if (this.disposed) {
      this.characterStage.setOnActorChange(undefined);
      this.inputProvider.stop();
      return;
    }

    if (this.gateway.isNative) {
      this.startNativeHitRegionPolling();
      await this.checkBounds();
      if (this.disposed) return;
    }

    this.hasStarted = true;
    this.attachDebugHook();
    this.syncGlobalPetHooks();
    if (this.disposed) return;

    // 若启动时选择的自定义包在 start() 收尾期间仍在进行异步水合，确保完成后立即同步全局句柄
    if (!this.characterStage.activeActor()?.isReady()) {
      void this.characterStage
        .getRegistry()
        .ensureActorInitialized(this.characterStage.getBreed())
        .catch(() => {})
        .finally(() => {
          if (this.disposed || !this.hasStarted) return;
          this.syncGlobalPetHooks();
          this.notifyStageAndBreed();
        });
    }

    if (typeof requestAnimationFrame === "function") {
      this.lastTick = performance.now();
      this.loop(this.lastTick);
    }
  }

  private syncInstalledPacks(): Promise<void> {
    if (!this.petPackGateway || this.disposed) return Promise.resolve();
    const gen = ++this.syncPacksGen;
    const run = (async () => {
      try {
        const packs = await this.petPackGateway!.listPacks();
        if (this.disposed || gen !== this.syncPacksGen) return;
        await this.characterStage.syncPacks(packs, (id) => this.petPackGateway!.readPack(id));
        if (this.disposed || gen !== this.syncPacksGen) return;

        const registry = this.characterStage.getRegistry();
        const curBreed = this.characterStage.getBreed();
        const desiredBreed = this.settings.breed;
        if (curBreed !== desiredBreed && registry.has(desiredBreed)) {
          this.activateBreed(desiredBreed, false);
          return;
        }
        if (!registry.has(curBreed)) {
          this.settings = { ...this.settings, breed: "bingo" };
          this.characterStage.selectBreed("bingo", false);
        }
        if (this.hasStarted) this.syncGlobalPetHooks();
        this.notifyStageAndBreed();
      } catch (err) {
        console.warn("同步宠物包注册表失败", err);
      } finally {
        if (gen === this.syncPacksGen) {
          this.latestSyncPromise = null;
        }
      }
    })();
    this.latestSyncPromise = run;
    return run;
  }

  private notifyStageAndBreed(): void {
    const breed = this.characterStage.getBreed();
    this.onBreedChange?.(breed);
    this.onStageChange?.({
      breed,
      actor: this.characterStage.activeActor(),
      packs: this.characterStage.getRegistry().listSummaries(),
    });
  }

  private async subscribeNativeChannels(): Promise<boolean> {
    const unInput = await this.gateway.onInput((f) => this.applyFrame(f));
    if (this.disposed) {
      unInput();
      return false;
    }
    this.unlisteners.push(unInput);

    const unSettings = await this.gateway.onSettings((s) => this.applySettings(s));
    if (this.disposed) {
      unSettings();
      return false;
    }
    this.unlisteners.push(unSettings);

    const unAction = await this.gateway.onAction((a) => this.applyAction(a));
    if (this.disposed) {
      unAction();
      return false;
    }
    this.unlisteners.push(unAction);

    let lastX: number | null = null;
    let lastY: number | null = null;
    let lastT = performance.now();

    const unmove = await this.dragPort.onWindowMoved((pos) => {
      if (this.disposed) return;
      const actor = this.characterStage.activeActor();
      if (!actor?.capabilities.dragPhysics || this.characterStage.isHandoverActive()) return;
      const now = performance.now();
      if (this.dragging) {
        this.nativeDragSawMove = true;
        this.clearNativeDragFallback();
        this.scheduleNativeDragSettle(this.dragSessionId);
      }
      if (lastX !== null && lastY !== null) {
        const dt = Math.max(0.01, (now - lastT) / 1000);
        const vx = (pos.x - lastX) / dt / 900;
        const vy = (pos.y - lastY) / dt / 900;
        if (Math.hypot(pos.x - lastX, pos.y - lastY) > 1.5) {
          if (!this.dragging) {
            this.dragSessionId += 1;
            this.dragging = true;
          }
          this.nativeDragSawMove = true;
          this.clearNativeDragFallback();
          this.draggingActor = actor;
          actor.beginDrag?.();
          actor.updateDragVelocity?.(vx, vy);
          this.scheduleNativeDragSettle(this.dragSessionId);
        }
      }
      lastX = pos.x;
      lastY = pos.y;
      lastT = now;
    });
    if (this.disposed) {
      unmove();
      return false;
    }
    this.unlisteners.push(unmove);
    return true;
  }

  private startNativeHitRegionPolling(): void {
    const hitTimer = globalThis.setInterval(() => {
      void this.syncHitRegions();
    }, 200);
    this.unlisteners.push(() => globalThis.clearInterval(hitTimer));
  }

  async syncHitRegions(): Promise<void> {
    if (!this.gateway.isNative || this.disposed) return;
    if (this.hitRegionsBusy) {
      this.hitRegionsPending = true;
      return;
    }
    const regions = this.renderer.hitRegions();
    const json = JSON.stringify(regions);
    if (json === this.lastHitRegionsJson) return;

    this.hitRegionsBusy = true;
    try {
      await this.gateway.setHitRegions(regions);
      if (!this.disposed) {
        this.lastHitRegionsJson = json;
      }
    } catch (err) {
      console.warn("set_hit_regions 失败", err);
    } finally {
      this.hitRegionsBusy = false;
      if (this.hitRegionsPending && !this.disposed) {
        this.hitRegionsPending = false;
        void this.syncHitRegions();
      }
    }
  }

  getSettings(): Readonly<Settings> {
    return this.settings;
  }

  isVisible(): boolean {
    return this.visible;
  }

  getStageInfo(): PetStageInfo {
    return {
      breed: this.characterStage.getBreed(),
      actor: this.characterStage.activeActor(),
      packs: this.characterStage.getRegistry().listSummaries(),
    };
  }

  setRecoveryRect(rect: { x: number; y: number; width: number; height: number } | null): void {
    this.renderer.setRecoveryRect(rect);
    if (this.gateway.isNative && !this.disposed) {
      void this.syncHitRegions();
    }
  }

  disableClickThrough(): void {
    void this.gateway.updateSettings({ clickThrough: false });
  }

  private activateBreed(breed: Breed, animate: boolean): void {
    this.characterStage.activeActor()?.setHover?.(false);
    this.characterStage.selectBreed(breed, animate);
    if (this.hasStarted) this.syncGlobalPetHooks();
    this.notifyStageAndBreed();

    const actorAtSwitch = this.characterStage.activeActor();
    void this.characterStage
      .getRegistry()
      .ensureActorInitialized(breed)
      .catch(() => {})
      .finally(() => {
        if (this.disposed || !this.hasStarted) return;
        const currentActor = this.characterStage.activeActor();
        if (currentActor !== actorAtSwitch || this.characterStage.getBreed() !== breed) {
          this.syncGlobalPetHooks();
          this.notifyStageAndBreed();
        }
      });
  }

  selectBreed(breed: Breed, animate = true): void {
    this.settings = { ...this.settings, breed };
    this.activateBreed(breed, animate && !this.settings.reducedMotion && !this.settings.paused);
  }

  switchBreedDemo(): void {
    const summaries = this.characterStage.getRegistry().listSummaries();
    const order: Breed[] = summaries.length > 0 ? summaries.map((s) => s.id) : ["bingo", "pig", "black", "siamese"];
    const cur = this.characterStage.getBreed();
    const next = order[(order.indexOf(cur) + 1) % order.length] ?? "bingo";
    this.selectBreed(next, true);
  }

  setPetState(state: string): void {
    const actor = this.characterStage.activeActor();
    if (!actor || !actor.capabilities.states.includes(state)) return;
    actor.setState?.(state);
  }

  /** @deprecated 请使用 setPetState */
  setBingoState(state: string): void {
    this.setPetState(state);
  }

  setDebugWireframe(enabled: boolean): void {
    this.characterStage.setDebugWireframe(enabled);
  }

  /** @deprecated 请使用 setDebugWireframe */
  setBingoDebugWireframe(enabled: boolean): void {
    this.setDebugWireframe(enabled);
  }

  providerDemo(kind: string): void {
    this.inputProvider.demo?.(kind);
  }

  handleResize(): void {
    this.renderer.resize();
    this.boundsCheckDone = false;
  }

  handlePointerDown(pt: PointerSample): boolean {
    if (pt.button !== 0 || pt.ctrlKey) return false;
    const actor = this.characterStage.activeActor();
    const interactive = Boolean(actor && (actor.capabilities.dragPhysics || actor.capabilities.clickReactions));
    const world = this.clientToWorld(pt.clientX, pt.clientY);
    if (!this.gateway.isNative) {
      if (!interactive || !actor) return false;
      const inChar = actor.isPointInCharacter?.(world.x, world.y) ?? false;
      if (!inChar) return false;
    }

    // 开始新按下前清理并作废遗留拖拽定时器与旧会话，防止旧定时器清除新 downPos
    this.clearNativeDragTimers();
    this.dragSessionId += 1;
    this.dragging = false;
    this.draggingActor = null;
    this.nativeDragSawMove = false;
    this.downPos = { x: pt.clientX, y: pt.clientY, at: pt.now };
    this.prevMove = { x: pt.clientX, y: pt.clientY, at: pt.now };
    return !this.gateway.isNative;
  }

  handlePointerMove(pt: PointerSample): void {
    const actor = this.characterStage.activeActor();
    const world = this.clientToWorld(pt.clientX, pt.clientY);

    if (this.downPos && !this.dragging) {
      const dist = Math.hypot(pt.clientX - this.downPos.x, pt.clientY - this.downPos.y);
      if (dist > 5) {
        const sessionId = ++this.dragSessionId;
        this.dragging = true;
        this.nativeDragSawMove = false;
        if (actor?.capabilities.dragPhysics) {
          this.draggingActor = actor;
          actor.beginDrag?.();
        }
        if (this.gateway.isNative) {
          this.downPos = null;
          this.scheduleNativeDragFallback(sessionId);
          void this.dragPort.beginDrag().catch((err) => {
            console.warn("begin_drag 失败", err);
            if (!this.disposed && this.dragging && sessionId === this.dragSessionId && !this.nativeDragSawMove) {
              this.finishDrag(sessionId);
            }
          });
        }
      }
    }

    if (this.characterStage.isHandoverActive()) return;

    if (this.dragging && !this.gateway.isNative && this.downPos && this.prevMove) {
      const dragActor = this.draggingActor ?? actor;
      if (!dragActor?.capabilities.dragPhysics) return;
      const dt = Math.max(0.008, (pt.now - this.prevMove.at) / 1000);
      const vx = (pt.clientX - this.prevMove.x) / dt / 650;
      const vy = (pt.clientY - this.prevMove.y) / dt / 650;
      const offsetX = Math.max(-24, Math.min(24, (pt.clientX - this.downPos.x) * 0.25));
      const offsetY = Math.max(-18, Math.min(18, (pt.clientY - this.downPos.y) * 0.25));
      dragActor.updateDragVelocity?.(vx, vy, offsetX, offsetY);
      this.prevMove = { x: pt.clientX, y: pt.clientY, at: pt.now };
      return;
    }

    if (!actor || (!actor.capabilities.dragPhysics && !actor.capabilities.clickReactions)) return;
    const hovering = actor.isPointInCharacter?.(world.x, world.y) ?? false;
    if (hovering && actor.capabilities.gazeTracking) {
      const anchor = actor.manifest.stageAlignment.worldAnchor ?? { x: 230, y: 335 };
      const normX = Math.max(-1, Math.min(1, (world.x - anchor.x) / 120));
      const normY = Math.max(-1, Math.min(1, (world.y - (anchor.y - 80)) / 100));
      actor.setHover?.(true, normX, normY);
    } else {
      actor.setHover?.(hovering);
    }
  }

  handlePointerEnd(pt: { clientX: number; clientY: number; now: number }): void {
    if (this.dragging) {
      this.finishDrag(this.dragSessionId);
      return;
    }
    const actor = this.characterStage.activeActor();
    if (actor?.capabilities.clickReactions && this.downPos && !this.characterStage.isHandoverActive()) {
      const elapsed = pt.now - this.downPos.at;
      if (elapsed < 380) {
        const world = this.clientToWorld(pt.clientX, pt.clientY);
        const isDouble = pt.now - this.lastClickAt < 320;
        this.lastClickAt = pt.now;
        actor.handleClick?.(world.x, world.y, isDouble);
      }
    }
    this.downPos = null;
    this.prevMove = null;
    this.dragging = false;
    this.draggingActor = null;
  }

  handlePointerLeave(): void {
    if (!this.dragging) {
      this.characterStage.activeActor()?.setHover?.(false);
    }
  }

  handleWindowBlur(): void {
    if (this.dragging) {
      this.finishDrag(this.dragSessionId);
      return;
    }
    this.downPos = null;
    this.prevMove = null;
  }

  private clearNativeDragFallback(): void {
    if (this.nativeDragFallbackTimer !== null) {
      globalThis.clearTimeout(this.nativeDragFallbackTimer);
      this.nativeDragFallbackTimer = null;
    }
  }

  private clearNativeDragTimers(): void {
    this.clearNativeDragFallback();
    if (this.nativeDragSettleTimer !== null) {
      globalThis.clearTimeout(this.nativeDragSettleTimer);
      this.nativeDragSettleTimer = null;
    }
  }

  private scheduleNativeDragFallback(sessionId: number): void {
    this.clearNativeDragFallback();
    this.nativeDragFallbackTimer = globalThis.setTimeout(() => {
      this.nativeDragFallbackTimer = null;
      if (!this.disposed && this.dragging && sessionId === this.dragSessionId && !this.nativeDragSawMove) {
        this.finishDrag(sessionId);
      }
    }, 400);
  }

  private scheduleNativeDragSettle(sessionId: number): void {
    if (this.nativeDragSettleTimer !== null) globalThis.clearTimeout(this.nativeDragSettleTimer);
    this.nativeDragSettleTimer = globalThis.setTimeout(() => {
      this.nativeDragSettleTimer = null;
      if (!this.disposed && sessionId === this.dragSessionId) {
        this.finishDrag(sessionId);
      }
    }, 180);
  }

  private finishDrag(expectedSessionId?: number): void {
    if (expectedSessionId !== undefined && expectedSessionId !== this.dragSessionId) return;
    this.dragSessionId += 1;
    this.clearNativeDragTimers();
    const dragActor = this.draggingActor ?? this.characterStage.activeActor();
    this.dragging = false;
    this.draggingActor = null;
    this.nativeDragSawMove = false;
    this.downPos = null;
    this.prevMove = null;
    if (!this.disposed) {
      dragActor?.endDrag?.();
    }
  }

  private clientToWorld(clientX: number, clientY: number): { x: number; y: number } {
    const m = this.viewport.getCanvasMetrics();
    const scaleX = CANVAS_WIDTH / (m.rectWidth || CANVAS_WIDTH);
    const scaleY = CANVAS_HEIGHT / (m.rectHeight || CANVAS_HEIGHT);
    const cx = (clientX - m.rectLeft) * scaleX;
    const cy = (clientY - m.rectTop) * scaleY;
    const k = WORLD_K(this.settings.scale);
    return {
      x: (cx - ANCHOR_X) / k + 230,
      y: (cy - ANCHOR_Y) / k + 405,
    };
  }

  private syncGlobalPetHooks(): void {
    if (this.disposed || typeof window === "undefined") return;
    const actor = this.characterStage.activeActor();
    if (actor) {
      this.attachedPetRef = actor;
      window.Pet = actor;
    } else {
      if (this.attachedPetRef && window.Pet === this.attachedPetRef) {
        delete window.Pet;
      }
      this.attachedPetRef = null;
    }

    if (this.characterStage.getBreed() === "bingo") {
      const ctrl = this.characterStage.getBingoController();
      this.attachedBingoRef = ctrl;
      window.Bingo = ctrl;
    } else if (supportsBingoApiAlias(actor)) {
      const alias = actor as unknown as BingoAPI;
      this.attachedBingoRef = alias;
      window.Bingo = alias;
    } else {
      if (this.attachedBingoRef && window.Bingo === this.attachedBingoRef) {
        delete window.Bingo;
      }
      this.attachedBingoRef = null;
    }
  }

  private attachDebugHook(): void {
    if (this.disposed || typeof window === "undefined") return;
    const debugObj: ReaDebug = {
      setPose: (patch) => {
        this.debugPose = patch ? { ...defaultPose(), ...patch } : null;
      },
      engine: this.engine,
      renderer: this.renderer,
      activeActor: () => this.characterStage.activeActor(),
      selectBreed: (breed, animate) => {
        this.selectBreed(breed, animate ?? false);
      },
      debugHandover: (from, to, t) => this.characterStage.debugHandoverFrame(from, to, t),
      clearHandover: () => this.characterStage.clearDebugHandover(),
    };
    this.attachedDebugRef = debugObj;
    (window as unknown as { __reaDebug?: ReaDebug }).__reaDebug = debugObj;
  }

  private applyAction(a: string): void {
    this.receivedActionDuringStart = true;
    if (a === "show") this.visible = true;
    else if (a === "hide") this.visible = false;
    else if (a === "settings") {
      console.info("打开设置");
    }
  }

  private toEngineSettings() {
    return {
      privacyMode: this.settings.privacyMode,
      paused: this.settings.paused,
      reducedMotion: this.settings.reducedMotion,
      scale: this.settings.scale,
      showKeyBubbles: this.settings.showKeyBubbles,
      idleSleepEnabled: this.settings.idleSleepEnabled,
    };
  }

  private syncRendererOptions(): void {
    this.renderer.setOptions({
      scale: this.settings.scale,
      showKeyLabels: this.settings.showKeyLabels,
      showKeyBubbles: this.settings.showKeyBubbles,
      reducedMotion: this.settings.reducedMotion,
    });
  }

  applyFrame(f: PetInputFrame): void {
    const rev = typeof f.revision === "number" ? f.revision : null;
    if (f.seq > 0) {
      if (f.seq <= this.lastSeq) return;
      this.lastSeq = f.seq;
      this.hasLiveFrame = true;
      if (rev !== null && rev > this.lastInputRevision) {
        this.lastInputRevision = rev;
      }
    } else {
      // seq === 0 为启动快照，若已有实时帧到达或 revision 落后则忽略，避免覆盖实时状态
      if (this.hasLiveFrame) return;
      if (rev !== null && rev < this.lastInputRevision) return;
      if (rev !== null) this.lastInputRevision = rev;
    }
    const k = WORLD_K(this.settings.scale);
    const cursorWorld =
      f.cursor.x === -10000
        ? { x: -10000, y: -10000 }
        : { x: (f.cursor.x - ANCHOR_X) / k + 230, y: (f.cursor.y - ANCHOR_Y) / k + 405 };
    this.engine.receive({
      seq: f.seq,
      keys: new Set(f.keys),
      buttons: new Set(f.buttons),
      cursor: cursorWorld,
      pointingDevice: f.pointingDevice,
      pulses: f.pulses,
      privacy: f.privacy,
      systemPrivacy: f.systemPrivacy,
      typingActive: f.typingActive,
      paused: f.paused,
    });
    this.framePrivacy = f.privacy;
    this.framePaused = f.paused;
    this.frameSystemPrivacy = f.systemPrivacy;
    this.frameTypingActive = f.typingActive;

    const now = Date.now();
    for (const p of f.pulses) {
      if (now - p.atMs > 200) continue;
      if (p.code.startsWith("Wheel")) continue;
      const channel = p.code.startsWith("Mouse") ? "mouse" : "keyboard";
      this.sound.play(channel, this.settings);
    }
    this.syncRecoveryVisibility();
  }

  applySettings(s: Settings): void {
    const rev = typeof s.revision === "number" ? s.revision : null;
    if (rev !== null) {
      if (rev < this.latestSettingsRev) return;
      this.latestSettingsRev = rev;
    }
    const normalized = mergeSettings(DEFAULT_SETTINGS, s);
    if (rev !== null) normalized.revision = rev;
    const breedChanged = normalized.breed !== this.settings.breed;
    this.settings = normalized;
    this.engine.configure(this.toEngineSettings());
    this.syncRendererOptions();
    this.syncRecoveryVisibility();
    this.characterStage.configure({
      duelVoice: normalized.duelVoice,
      reducedMotion: normalized.reducedMotion,
      animationEnabled: normalized.animationEnabled,
    });
    if (breedChanged) {
      this.activateBreed(
        normalized.breed,
        normalized.handoverAnimation && !normalized.reducedMotion && !normalized.paused,
      );
    }
  }

  private syncRecoveryVisibility(): void {
    if (!this.gateway.isNative) return;
    const need = this.settings.clickThrough;
    if (need !== this.recoveryShown) {
      this.recoveryShown = need;
      this.onRecoveryChange?.(need);
      if (!need) this.setRecoveryRect(null);
    }
  }

  private async checkBounds(): Promise<void> {
    if (this.boundsCheckDone || !this.gateway.isNative || this.disposed) return;
    const fits = () => {
      const s = this.viewport.getWindowSize();
      return Math.abs(s.width - CANVAS_WIDTH) <= 2 && Math.abs(s.height - CANVAS_HEIGHT) <= 2;
    };
    if (!fits()) {
      for (let i = 0; i < 2 && !fits() && !this.disposed; i++) {
        try {
          const s = this.viewport.getWindowSize();
          await this.gateway.resetWindowBounds(Math.round(CANVAS_WIDTH * s.dpr), Math.round(CANVAS_HEIGHT * s.dpr));
          if (this.disposed) return;
          await new Promise((r) => setTimeout(r, 300));
        } catch (err) {
          console.warn("窗口尺寸校准失败", err);
        }
      }
      if (!this.disposed && !fits()) {
        const s = this.viewport.getWindowSize();
        console.warn("视口与场景不一致", s.width, s.height, s.dpr);
      }
    }
    this.boundsCheckDone = true;
  }

  /** 推进单帧演示输入与渲染（公开供测试与 rAF 主循环共用） */
  stepFrame(t: number, render = true): void {
    if (this.disposed) return;
    if (!this.visible) {
      this.lastTick = t;
      this.sound.stopAll();
      return;
    }

    const pulses = this.inputProvider.drainPulses();
    const stateChanged = this.inputProvider.consumeStateChanged?.() ?? false;
    const now = Date.now();

    const rawCursor = this.inputProvider.cursor();
    let demoCursorWorld: { x: number; y: number } | null = null;
    let cursorSentInvalidate = false;
    if (rawCursor) {
      this.hadDemoCursor = true;
      demoCursorWorld = this.clientToWorld(rawCursor.x, rawCursor.y);
    } else if (this.hadDemoCursor) {
      this.hadDemoCursor = false;
      cursorSentInvalidate = true;
    }

    for (const p of pulses) {
      if (now - p.atMs > 200) continue;
      if (p.code.startsWith("Wheel")) continue;
      const channel = p.code.startsWith("Mouse") ? "mouse" : "keyboard";
      this.sound.play(channel, this.settings);
    }

    if (!this.gateway.isNative && (pulses.length > 0 || demoCursorWorld || stateChanged || cursorSentInvalidate)) {
      const frame: Parameters<PoseEngine["receive"]>[0] = {
        seq: 0,
        keys: new Set(this.inputProvider.heldKeys()),
        buttons: new Set(this.inputProvider.heldButtons()),
        pulses,
        privacy: this.framePrivacy,
        systemPrivacy: this.frameSystemPrivacy,
        typingActive: this.frameTypingActive,
        paused: this.framePaused,
      };
      if (demoCursorWorld) frame.cursor = demoCursorWorld;
      else if (cursorSentInvalidate) frame.cursor = { x: -10000, y: -10000 };
      this.engine.receive(frame, now);
    }

    const dt = Math.min(Math.max(0, (t - this.lastTick) / 1000), 0.06);
    this.lastTick = t;
    const pose: Pose = this.engine.update(dt, now);
    const shown: Pose = this.debugPose ?? pose;
    this.characterStage.update(dt, shown);
    if (this.hasStarted && this.characterStage.activeActor() !== this.attachedPetRef) {
      this.syncGlobalPetHooks();
      this.notifyStageAndBreed();
    }

    if (!render) return;
    const actorActive = this.characterStage.isActiveMotion();
    const active =
      pulses.length > 0 ||
      pose.pressed.size > 0 ||
      pose.bubbles.length > 0 ||
      pose.active ||
      actorActive;
    const minInterval = active ? 1000 / 60 : 1000 / 24;
    if (t - this.lastRender < minInterval - 1) return;
    this.lastRender = t;

    this.renderer.draw(shown, now);
  }

  private loop = (t: number): void => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    this.stepFrame(t, true);
  };

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (typeof cancelAnimationFrame === "function" && this.raf) {
      cancelAnimationFrame(this.raf);
    }
    this.clearNativeDragTimers();
    if (typeof window !== "undefined") {
      if (this.attachedPetRef && window.Pet === this.attachedPetRef) {
        delete window.Pet;
      }
      if (this.attachedBingoRef && window.Bingo === this.attachedBingoRef) {
        delete window.Bingo;
      }
      const w = window as unknown as { __reaDebug?: ReaDebug };
      if (this.attachedDebugRef && w.__reaDebug === this.attachedDebugRef) {
        delete w.__reaDebug;
      }
    }
    this.attachedPetRef = null;
    this.attachedBingoRef = null;
    this.attachedDebugRef = null;
    this.draggingActor = null;
    this.characterStage.setOnActorChange(undefined);
    this.inputProvider.stop();
    this.sound.dispose();
    this.characterStage.dispose();
    for (const un of this.unlisteners) un();
    this.unlisteners = [];
    this.gateway.dispose();
    (this.petPackGateway as { dispose?: () => void } | undefined)?.dispose?.();
  }
}
