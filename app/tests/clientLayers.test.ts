import { afterEach, describe, expect, it, vi } from "vitest";
import { BingoController } from "../src/abilities/bingo/controller";
import type { BingoMeshRenderer } from "../src/abilities/bingo/meshRenderer";
import { CharacterStage } from "../src/abilities/character/characterStage";
import { PoseEngine } from "../src/abilities/pose/engine";
import type { Renderer } from "../src/abilities/scene/renderer";
import { PetSessionActivity } from "../src/activities/petSessionActivity";
import { SettingsActivity, formatActionError } from "../src/activities/settingsActivity";
import { BrowserInputProvider } from "../src/adapters/inputAdapters";
import { SettingsView, derivePrivacyBannerPresentation } from "../src/presentation/settingsView";
import type {
  InputProviderPort,
  PetGateway,
  SettingsGateway,
  SoundPort,
  WindowDragPort,
} from "../src/ports";
import type { PanelStatus, PartialSettings, PetInputFrame, Settings } from "../src/types/protocol";
import { APP_VERSION } from "../src/types/protocol";
import { DEFAULT_SETTINGS, mergeSettings, sanitizeSettingsPatch } from "../src/types/settings";

function mockMeshRenderer(): BingoMeshRenderer {
  return {
    backend: "canvas2d",
    setDebugWireframe: () => {},
    getDebugWireframe: () => false,
    setAtlasImage: () => {},
    drawPass: () => {},
    dispose: () => {},
  } as unknown as BingoMeshRenderer;
}

function emptyInput(over: Partial<PetInputFrame> = {}): PetInputFrame {
  return {
    seq: 0,
    keys: [],
    buttons: [],
    cursor: { x: -10000, y: -10000 },
    pulses: [],
    privacy: false,
    systemPrivacy: false,
    typingActive: false,
    paused: false,
    permissions: {
      inputMonitoring: true,
      accessibility: true,
      supported: true,
      listenerRunning: true,
      message: "",
    },
    ...over,
  };
}

describe("CharacterStage 独立实例生命周期", () => {
  it("多个 CharacterStage 实例状态完全隔离，互不污染", () => {
    const stageA = new CharacterStage(new BingoController(mockMeshRenderer()));
    const stageB = new CharacterStage(new BingoController(mockMeshRenderer()));

    stageA.selectBreed("black", true, 1000);
    expect(stageA.getBreed()).toBe("black");
    expect(stageA.isUsingBingo()).toBe(false);
    expect(stageA.isHandoverActive()).toBe(true);

    // stageB 保持默认 Bingo 且不受 stageA 交接影响
    expect(stageB.getBreed()).toBe("bingo");
    expect(stageB.isUsingBingo()).toBe(true);
    expect(stageB.isHandoverActive()).toBe(false);

    stageA.dispose();
    expect(stageA.isDisposed()).toBe(true);
    expect(stageA.isHandoverActive()).toBe(false);

    // stageB 仍正常独立运行
    stageB.selectBreed("siamese", false, 1500);
    expect(stageB.getBreed()).toBe("siamese");
    stageB.dispose();
    expect(stageB.isDisposed()).toBe(true);
  });
});

describe("SettingsActivity 任务流", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function createMockSettingsGateway(opts: { isNative?: boolean } = {}) {
    let settings: Settings = { ...DEFAULT_SETTINGS };
    const status: PanelStatus = {
      permissions: {
        inputMonitoring: false,
        accessibility: false,
        supported: true,
        listenerRunning: false,
        message: "",
      },
      systemPrivacy: false,
      paused: false,
      typingActive: false,
    };
    let settingsCb: ((s: Settings) => void) | null = null;
    let statusCb: ((st: PanelStatus) => void) | null = null;

    const gateway: SettingsGateway = {
      isNative: opts.isNative ?? true,
      getSettingsState: vi.fn(async () => ({ settings: { ...settings }, input: emptyInput(status) })),
      updateSettings: vi.fn(async (patch: PartialSettings) => {
        settings = mergeSettings(settings, patch);
        return { ...settings };
      }),
      onSettings: vi.fn(async (cb) => {
        settingsCb = cb;
        return () => {
          settingsCb = null;
        };
      }),
      onStatus: vi.fn(async (cb) => {
        statusCb = cb;
        return () => {
          statusCb = null;
        };
      }),
      resetPosition: vi.fn(async () => {}),
      requestInputPermission: vi.fn(async () =>
        (opts.isNative ?? true)
          ? {
              ...status,
              permissions: { ...status.permissions, inputMonitoring: true, listenerRunning: true },
            }
          : null,
      ),
      openPrivacySettings: vi.fn(async () => {}),
      restartApp: vi.fn(async () => {}),
      quitApp: vi.fn(async () => {}),
      closeWindow: vi.fn(async () => {}),
      dispose: vi.fn(() => {}),
    };

    return {
      gateway,
      emitExternalSettings: (s: Settings) => settingsCb?.(s),
      emitExternalStatus: (st: PanelStatus) => statusCb?.(st),
    };
  }

  it("加载初始设置与权限状态，并支持外部事件实时同步", async () => {
    const { gateway, emitExternalStatus } = createMockSettingsGateway();
    const activity = new SettingsActivity(gateway);
    const seenStatuses: PanelStatus[] = [];
    activity.subscribe({
      onStatus: (st) => seenStatuses.push(st),
    });

    await activity.load();
    expect(activity.getSettings().breed).toBe("bingo");
    expect(seenStatuses.length).toBe(1);

    const updated: PanelStatus = {
      permissions: {
        inputMonitoring: true,
        accessibility: true,
        supported: true,
        listenerRunning: true,
        message: "",
      },
      systemPrivacy: false,
      paused: false,
      typingActive: true,
    };
    emitExternalStatus(updated);
    expect(activity.getStatus()?.permissions.listenerRunning).toBe(true);
    expect(seenStatuses).toHaveLength(2);

    activity.dispose();
    expect(gateway.dispose).toHaveBeenCalledTimes(1);
  });

  it("补丁并发按最新意图胜出，失败时回滚当前值并提示错误", async () => {
    const { gateway } = createMockSettingsGateway();
    let resolveFirst!: (s: Settings) => void;
    let callCount = 0;
    gateway.updateSettings = vi.fn(async (patch: PartialSettings) => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<Settings>((r) => {
          resolveFirst = r;
        });
      }
      if (callCount === 2) {
        return { ...DEFAULT_SETTINGS, ...patch, breed: "siamese" as const };
      }
      throw "写入失败";
    });

    const activity = new SettingsActivity(gateway);
    const toasts: string[] = [];
    activity.subscribe({ onToast: (msg) => toasts.push(msg) });

    // 先发起慢请求 1，再发起快请求 2
    const p1 = activity.updatePatch({ breed: "black" });
    const p2 = activity.updatePatch({ breed: "siamese" });
    await p2;
    resolveFirst({ ...DEFAULT_SETTINGS, breed: "black" });
    await p1;

    // 过期响应 1 不能覆盖最新结果 2
    expect(activity.getSettings().breed).toBe("siamese");

    // 未知/越界字段清洗并在第 3 次失败时回滚
    await activity.updatePatch({ scale: 9, unknownKey: true });
    expect(activity.getSettings().breed).toBe("siamese");
    expect(toasts).toContain("写入失败");

    activity.dispose();
  });

  it("防抖缩放 140ms 提交，resetScale 取消挂起定时器并立即重置", async () => {
    vi.useFakeTimers();
    const { gateway } = createMockSettingsGateway();
    const activity = new SettingsActivity(gateway);

    activity.scheduleScale(125);
    await vi.advanceTimersByTimeAsync(100);
    expect(gateway.updateSettings).not.toHaveBeenCalled();

    await activity.resetScale();
    expect(gateway.updateSettings).toHaveBeenCalledTimes(1);
    expect(gateway.updateSettings).toHaveBeenCalledWith({ scale: 1 });

    // 原 140ms 定时器已被取消，不再重复发旧值 1.25
    await vi.advanceTimersByTimeAsync(200);
    expect(gateway.updateSettings).toHaveBeenCalledTimes(1);

    activity.dispose();
  });

  it("预览模式下正确发出中文反馈提示且不退出桌面应用", async () => {
    const { gateway } = createMockSettingsGateway({ isNative: false });
    const activity = new SettingsActivity(gateway);
    const toasts: string[] = [];
    activity.subscribe({ onToast: (m) => toasts.push(m) });

    await activity.resetPosition();
    await activity.requestInputPermission();
    await activity.openPrivacySettings();
    await activity.restartApp();
    await activity.quitApp();

    expect(gateway.quitApp).not.toHaveBeenCalled();
    expect(toasts).toEqual([
      "桌宠位置已重置（预览模式）",
      "已在系统层面触发输入监控授权（预览模式）",
      "正在打开系统设置 → 输入监控（预览模式）",
      "已触发重启应用（预览模式）",
      "浏览器预览模式下无法退出桌面应用",
    ]);

    activity.dispose();
  });
});

describe("PetSessionActivity 会话编排", () => {
  it("按 seq 单调过滤帧、按 200ms 新鲜度与非滚轮规则播放音效、并在原生穿透切换时通知恢复按钮", async () => {
    const played: Array<"keyboard" | "mouse"> = [];
    const recoveryChanges: boolean[] = [];

    const gateway: PetGateway = {
      isNative: true,
      getState: async () => ({ settings: { ...DEFAULT_SETTINGS, keyboardSound: true, mouseSound: true }, input: emptyInput(), version: APP_VERSION }),
      updateSettings: async (p) => ({ ...DEFAULT_SETTINGS, ...p }),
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
      play: (ch) => {
        played.push(ch);
        return true;
      },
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
    const stage = new CharacterStage(new BingoController(mockMeshRenderer()));

    const activity = new PetSessionActivity({
      gateway,
      dragPort,
      inputProvider,
      sound,
      renderer,
      engine,
      characterStage: stage,
      onRecoveryChange: (v) => recoveryChanges.push(v),
    });

    await activity.start();
    const now = Date.now();
    activity.applyFrame(
      emptyInput({
        seq: 10,
        pulses: [
          { id: 1, code: "KeyA", atMs: now },
          { id: 2, code: "MouseLeft", atMs: now },
          { id: 3, code: "WheelDown", atMs: now },
          { id: 4, code: "KeyB", atMs: now - 500 },
        ],
      }),
    );
    // 旧 seq 被丢弃，不会重复触发音效
    activity.applyFrame(
      emptyInput({
        seq: 9,
        pulses: [{ id: 5, code: "KeyC", atMs: now }],
      }),
    );

    expect(played).toEqual(["keyboard", "mouse"]);

    activity.applySettings({ ...DEFAULT_SETTINGS, clickThrough: true });
    activity.applySettings({ ...DEFAULT_SETTINGS, clickThrough: false });
    expect(recoveryChanges).toEqual([true, false]);

    activity.dispose();
    expect(inputProvider.stop).toHaveBeenCalledTimes(1);
    expect(sound.dispose).toHaveBeenCalledTimes(1);
    expect(gateway.dispose).toHaveBeenCalledTimes(1);
    expect(stage.isDisposed()).toBe(true);
  });
});

describe("客户端四层与 Adapter 边界隔离", () => {
  const rawSources = (
    import.meta as unknown as {
      glob: (pattern: string, opts: { query: string; import: string; eager: boolean }) => Record<string, string>;
    }
  ).glob("../src/**/*.ts", { query: "?raw", import: "default", eager: true });

  function filesInLayer(layer: string): Array<[string, string]> {
    const prefix = `../src/${layer}/`;
    return Object.entries(rawSources).filter(([k]) => k.startsWith(prefix));
  }

  it("仅 adapters/ 允许导入 @tauri-apps/*，且非装配根严禁直连 adapters/", () => {
    const layersToCheck = ["types", "ports", "abilities", "activities", "presentation"];
    for (const layer of layersToCheck) {
      const files = filesInLayer(layer);
      expect(files.length).toBeGreaterThan(0);
      for (const [file, text] of files) {
        expect(text, `${file} 不应导入 @tauri-apps/*`).not.toMatch(/(?:from\s+["']|import\s*\(\s*["'])@tauri-apps\//);
        expect(text, `${file} 不应导入 adapters/`).not.toMatch(/from\s+["'][^"']*\/adapters\//);
      }
    }
  });

  it("abilities/activities/presentation 不包含 navigator.platform OS 嗅探判断", () => {
    for (const layer of ["abilities", "activities", "presentation"]) {
      for (const [file, text] of filesInLayer(layer)) {
        expect(text, `${file} 不应编写 navigator.platform`).not.toContain("navigator.platform");
      }
    }
  });
});

describe("SettingsView 隐私状态卡片投影", () => {
  it("当开启同步但未运行且返回超长排障指引时，徽章保持短状态且警示态，完整文本落入 detail", () => {
    const longMsg =
      "需要 macOS「输入监控」权限；请打开系统设置 → 隐私与安全性 → 输入监控，勾选 REA Clack Pet 后重新启动应用以生效";
    expect(longMsg.length).toBeGreaterThan(40);

    const unauthVm = derivePrivacyBannerPresentation(
      { ...DEFAULT_SETTINGS, inputSyncEnabled: true, paused: false },
      {
        permissions: {
          inputMonitoring: false,
          accessibility: false,
          supported: true,
          listenerRunning: false,
          message: longMsg,
        },
        systemPrivacy: false,
        paused: false,
        typingActive: false,
      },
    );
    expect(unauthVm.badgeText.length).toBeLessThanOrEqual(12);
    expect(unauthVm.badgeText).toBe("待授权输入监控");
    expect(unauthVm.tone).toBe("warning");
    expect(unauthVm.showActions).toBe(true);
    expect(unauthVm.detailText).toBe(longMsg);

    const staleTapVm = derivePrivacyBannerPresentation(
      { ...DEFAULT_SETTINGS, inputSyncEnabled: true, paused: false },
      {
        permissions: {
          inputMonitoring: true,
          accessibility: false,
          supported: true,
          listenerRunning: false,
          message: longMsg,
        },
        systemPrivacy: false,
        paused: false,
        typingActive: false,
      },
    );
    expect(staleTapVm.badgeText).toBe("监听未启动");
    expect(staleTapVm.badgeText.length).toBeLessThanOrEqual(12);
    expect(staleTapVm.tone).toBe("warning");
    expect(staleTapVm.showActions).toBe(true);
    expect(staleTapVm.detailText).toBe(longMsg);
  });

  it("覆盖关闭、运行中、暂停、安全输入保护与不支持等全部状态标签", () => {
    const offVm = derivePrivacyBannerPresentation(
      { ...DEFAULT_SETTINGS, inputSyncEnabled: false },
      {
        permissions: {
          inputMonitoring: true,
          accessibility: true,
          supported: true,
          listenerRunning: false,
          message: "",
        },
        systemPrivacy: false,
        paused: false,
        typingActive: false,
      },
    );
    expect(offVm.badgeText).toBe("已关闭");
    expect(offVm.showActions).toBe(false);

    const readyVm = derivePrivacyBannerPresentation(
      { ...DEFAULT_SETTINGS, inputSyncEnabled: true },
      {
        permissions: {
          inputMonitoring: true,
          accessibility: true,
          supported: true,
          listenerRunning: true,
          message: "",
        },
        systemPrivacy: false,
        paused: false,
        typingActive: false,
      },
    );
    expect(readyVm.badgeText).toBe("运行中");
    expect(readyVm.tone).toBe("ready");

    const privacyVm = derivePrivacyBannerPresentation(
      { ...DEFAULT_SETTINGS, inputSyncEnabled: true },
      {
        permissions: {
          inputMonitoring: true,
          accessibility: true,
          supported: true,
          listenerRunning: true,
          message: "",
        },
        systemPrivacy: true,
        paused: false,
        typingActive: false,
      },
    );
    expect(privacyVm.badgeText).toBe("安全输入保护");
    expect(privacyVm.tone).toBe("privacy");

    const pausedVm = derivePrivacyBannerPresentation(
      { ...DEFAULT_SETTINGS, inputSyncEnabled: true, paused: true },
      {
        permissions: {
          inputMonitoring: true,
          accessibility: true,
          supported: true,
          listenerRunning: true,
          message: "",
        },
        systemPrivacy: false,
        paused: true,
        typingActive: false,
      },
    );
    expect(pausedVm.badgeText).toBe("已暂停");
    expect(pausedVm.showActions).toBe(false);

    const unsupportedVm = derivePrivacyBannerPresentation(
      { ...DEFAULT_SETTINGS, inputSyncEnabled: true },
      {
        permissions: {
          inputMonitoring: false,
          accessibility: false,
          supported: false,
          listenerRunning: false,
          message: "",
        },
        systemPrivacy: false,
        paused: false,
        typingActive: false,
      },
    );
    expect(unsupportedVm.badgeText).toBe("系统不支持");
    expect(unsupportedVm.showActions).toBe(false);
  });
});

describe("SettingsView 隐私操作按钮、原生 Toast 与报错透传", () => {
  interface StubElement {
    id: string;
    innerHTML: string;
    textContent: string;
    value: string;
    hidden: boolean;
    className: string;
    tabIndex: number;
    dataset: Record<string, string>;
    classList: { toggle: (name: string, force?: boolean) => void };
    addEventListener: (ev: string, fn: (e?: unknown) => void, opts?: { signal?: AbortSignal }) => void;
    removeEventListener: (ev: string, fn: (e?: unknown) => void) => void;
    setAttribute: (k: string, v: string) => void;
    removeAttribute: (k: string) => void;
    querySelector: (sel: string) => StubElement | null;
    querySelectorAll: (sel: string) => StubElement[];
    click: () => void;
  }

  function createStubElement(id = ""): StubElement {
    const handlers = new Map<string, Array<(e?: unknown) => void>>();
    const attrs = new Map<string, string>();
    const el: StubElement = {
      id,
      innerHTML: "",
      textContent: "",
      value: "100",
      hidden: false,
      className: "",
      tabIndex: 0,
      dataset: {},
      classList: {
        toggle: () => {},
      },
      addEventListener: (ev, fn, opts) => {
        if (opts?.signal?.aborted) return;
        const list = handlers.get(ev) ?? [];
        list.push(fn);
        handlers.set(ev, list);
        opts?.signal?.addEventListener(
          "abort",
          () => {
            const cur = handlers.get(ev);
            if (cur) handlers.set(ev, cur.filter((item) => item !== fn));
          },
          { once: true },
        );
      },
      removeEventListener: (ev, fn) => {
        const list = handlers.get(ev);
        if (list) {
          handlers.set(
            ev,
            list.filter((item) => item !== fn),
          );
        }
      },
      setAttribute: (k, v) => {
        attrs.set(k, v);
      },
      removeAttribute: (k) => {
        attrs.delete(k);
        if (k === "hidden") el.hidden = false;
      },
      querySelector: () => null,
      querySelectorAll: () => [],
      click: () => {
        for (const fn of handlers.get("click") ?? []) fn({});
      },
    };
    return el;
  }

  function createSettingsViewHost() {
    const byId = new Map<string, StubElement>();
    for (const id of [
      "scale",
      "scale-val",
      "reset-scale",
      "reset-pos",
      "btn-req-perm",
      "btn-open-privacy",
      "btn-restart-app",
      "kb-vol",
      "kb-vol-val",
      "ms-vol",
      "ms-vol-val",
      "quit",
      "perm-banner",
      "perm-badge",
      "perm-detail",
      "perm-actions",
      "kb-controls",
      "ms-controls",
      "toast",
    ]) {
      byId.set(id, createStubElement(id));
    }
    const pageAnimBtn = createStubElement("page-anim-btn");
    pageAnimBtn.dataset = { page: "animation" };
    const root = createStubElement("app");
    root.querySelector = (sel: string) => (sel.startsWith("#") ? (byId.get(sel.slice(1)) ?? null) : null);
    root.querySelectorAll = (sel: string) => (sel === "[data-page]" ? [pageAnimBtn] : []);
    return {
      root: root as unknown as HTMLElement,
      click: (id: string) => byId.get(id)?.click(),
      clickNavAnim: () => pageAnimBtn.click(),
      toastEl: byId.get("toast")!,
      badgeEl: byId.get("perm-badge")!,
      reqBtn: byId.get("btn-req-perm")!,
      openBtn: byId.get("btn-open-privacy")!,
      restartBtn: byId.get("btn-restart-app")!,
    };
  }

  function createNativeGateway(overrides: Partial<SettingsGateway> = {}): SettingsGateway {
    return {
      isNative: true,
      getSettingsState: vi.fn(async () => ({
        settings: { ...DEFAULT_SETTINGS, inputSyncEnabled: true },
        input: emptyInput({
          permissions: {
            inputMonitoring: false,
            accessibility: false,
            supported: true,
            listenerRunning: false,
            message: "未授权",
          },
        }),
      })),
      updateSettings: vi.fn(async (p) => ({ ...DEFAULT_SETTINGS, ...p })),
      onSettings: vi.fn(async () => () => {}),
      onStatus: vi.fn(async () => () => {}),
      resetPosition: vi.fn(async () => {}),
      requestInputPermission: vi.fn(async () => ({
        permissions: {
          inputMonitoring: true,
          accessibility: true,
          supported: true,
          listenerRunning: true,
          message: "",
        },
        systemPrivacy: false,
        paused: false,
        typingActive: false,
      })),
      openPrivacySettings: vi.fn(async () => {}),
      restartApp: vi.fn(async () => {}),
      quitApp: vi.fn(async () => {}),
      closeWindow: vi.fn(async () => {}),
      dispose: vi.fn(),
      ...overrides,
    };
  }

  it("点击隐私页 3 个操作按钮分别触发 SettingsGateway 并渲染准确中文 Toast", async () => {
    const gateway = createNativeGateway();
    const activity = new SettingsActivity(gateway);
    const host = createSettingsViewHost();
    const view = new SettingsView(host.root, activity);

    host.click("btn-req-perm");
    await vi.waitFor(() => expect(gateway.requestInputPermission).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(host.toastEl.textContent).toBe("输入监控权限已生效"));

    host.click("btn-open-privacy");
    await vi.waitFor(() => expect(gateway.openPrivacySettings).toHaveBeenCalledTimes(1));
    await vi.waitFor(() =>
      expect(host.toastEl.textContent).toBe("已打开系统「输入监控」设置，勾选授权后请点击「重启应用」"),
    );

    host.click("btn-restart-app");
    await vi.waitFor(() => expect(gateway.restartApp).toHaveBeenCalledTimes(1));
    await vi.waitFor(() => expect(host.toastEl.textContent).toBe("已安排重启应用，请稍候…"));

    view.dispose();
    activity.dispose();
  });

  it("requestInputPermission 在已生效、待重启和未授权 3 种原生状态下输出对应 Toast 且具备防重锁", async () => {
    let resolvePending!: (st: PanelStatus) => void;
    const slowReq = vi.fn(
      () =>
        new Promise<PanelStatus>((r) => {
          resolvePending = r;
        }),
    );
    const gateway = createNativeGateway({ requestInputPermission: slowReq });
    const activity = new SettingsActivity(gateway);
    const toasts: string[] = [];
    activity.subscribe({ onToast: (m) => toasts.push(m) });

    // 1) 防重锁：连续触发两次只发一次 IPC
    const first = activity.requestInputPermission();
    const second = activity.requestInputPermission();
    expect(slowReq).toHaveBeenCalledTimes(1);
    resolvePending({
      permissions: {
        inputMonitoring: true,
        accessibility: false,
        supported: true,
        listenerRunning: false,
        message: "",
      },
      systemPrivacy: false,
      paused: false,
      typingActive: false,
    });
    await Promise.all([first, second]);

    // 2) listenerRunning=true
    gateway.requestInputPermission = vi.fn(async () => ({
      permissions: {
        inputMonitoring: true,
        accessibility: true,
        supported: true,
        listenerRunning: true,
        message: "",
      },
      systemPrivacy: false,
      paused: false,
      typingActive: false,
    }));
    await activity.requestInputPermission();

    // 3) 完全未授权
    gateway.requestInputPermission = vi.fn(async () => ({
      permissions: {
        inputMonitoring: false,
        accessibility: false,
        supported: true,
        listenerRunning: false,
        message: "未授权",
      },
      systemPrivacy: false,
      paused: false,
      typingActive: false,
    }));
    await activity.requestInputPermission();

    expect(toasts).toEqual([
      "已检测到系统授权，请点击「重启应用」使监听生效",
      "输入监控权限已生效",
      "已触发系统授权并尝试打开「输入监控」；若未弹窗，请移除旧项后重新勾选并重启",
    ]);

    activity.dispose();
  });

  it("openPrivacySettings 与 restartApp 抛出字符串或 Error 时透传具体错误原因", async () => {
    expect(formatActionError("  ")).toBe("操作未完成，请重试");
    expect(formatActionError(new Error("打开系统设置失败: exit 1"))).toBe("打开系统设置失败: exit 1");

    const gateway = createNativeGateway({
      openPrivacySettings: vi.fn(async () => {
        throw "无法打开输入监控设置：exit status 1";
      }),
      restartApp: vi.fn(async () => {
        throw new Error("拉起新进程失败");
      }),
    });
    const activity = new SettingsActivity(gateway);
    const toasts: string[] = [];
    activity.subscribe({ onToast: (m) => toasts.push(m) });

    await activity.openPrivacySettings();
    await activity.restartApp();

    expect(toasts).toEqual(["无法打开输入监控设置：exit status 1", "拉起新进程失败"]);

    activity.dispose();
  });

  it("BUG-03 & BUG-08: Escape 监听挂在 window（失焦仍可用），且 dispose() 后全部子控件与 window 监听均失效", async () => {
    const winHandlers = new Map<string, Array<(e: unknown) => void>>();
    const origWin = (globalThis as unknown as { window?: unknown }).window;
    (globalThis as unknown as { window: unknown }).window = {
      addEventListener: (ev: string, fn: (e: unknown) => void, opts?: { signal?: AbortSignal }) => {
        const list = winHandlers.get(ev) ?? [];
        list.push(fn);
        winHandlers.set(ev, list);
        opts?.signal?.addEventListener(
          "abort",
          () => {
            const cur = winHandlers.get(ev);
            if (cur) winHandlers.set(ev, cur.filter((item) => item !== fn));
          },
          { once: true },
        );
      },
    };

    try {
      const gateway = createNativeGateway({
        closeWindow: vi.fn(async () => {
          throw "permission denied";
        }),
      });
      const activity = new SettingsActivity(gateway);
      const toasts: string[] = [];
      activity.subscribe({ onToast: (m) => toasts.push(m) });

      const host = createSettingsViewHost();
      const view = new SettingsView(host.root, activity);
      const showPageSpy = vi.spyOn(view, "showPage");

      // 失焦后直接触发 window keydown Escape 仍可调用 closeWindow 并透传错误
      for (const fn of winHandlers.get("keydown") ?? []) fn({ key: "Escape" });
      await vi.waitFor(() => expect(gateway.closeWindow).toHaveBeenCalledTimes(1));
      expect(toasts).toEqual(["permission denied"]);

      // dispose 后点击导航按钮、点击操作按钮以及再按 Escape 均无响应
      view.dispose();
      host.clickNavAnim();
      host.click("btn-open-privacy");
      for (const fn of winHandlers.get("keydown") ?? []) fn({ key: "Escape" });
      expect(showPageSpy).not.toHaveBeenCalled();
      expect(gateway.openPrivacySettings).not.toHaveBeenCalled();
      expect(gateway.closeWindow).toHaveBeenCalledTimes(1);

      activity.dispose();
    } finally {
      (globalThis as unknown as { window?: unknown }).window = origWin;
    }
  });

  it("BUG-06(Toast): 高版本 panel-status 先到时，晚到的低版本 requestInputPermission 不得吐出旧版提示", async () => {
    let statusCb: ((st: PanelStatus) => void) | null = null;
    let resolveReq!: (st: PanelStatus) => void;
    const gateway = createNativeGateway({
      onStatus: vi.fn(async (cb) => {
        statusCb = cb;
        return () => {
          statusCb = null;
        };
      }),
      requestInputPermission: vi.fn(
        () =>
          new Promise<PanelStatus>((r) => {
            resolveReq = r;
          }),
      ),
    });

    const activity = new SettingsActivity(gateway);
    const toasts: string[] = [];
    activity.subscribe({ onToast: (m) => toasts.push(m) });
    await activity.load();

    const reqPromise = activity.requestInputPermission();
    // 高版本事件 rev=5 率先报告运行中
    statusCb!({
      permissions: { inputMonitoring: true, accessibility: true, supported: true, listenerRunning: true, message: "" },
      systemPrivacy: false,
      paused: false,
      typingActive: false,
      revision: 5,
    });
    // 低版本响应 rev=4 晚到
    resolveReq({
      permissions: { inputMonitoring: false, accessibility: false, supported: true, listenerRunning: false, message: "old" },
      systemPrivacy: false,
      paused: false,
      typingActive: false,
      revision: 4,
    });
    await reqPromise;

    expect(activity.getStatus()?.permissions.listenerRunning).toBe(true);
    expect(toasts).toEqual(["输入监控权限已生效"]);
    activity.dispose();
  });

  it("BUG-22: sanitizeSettingsPatch 过滤非法字段且不回填旧值；clamp 语义与 Rust 对齐", () => {
    expect(sanitizeSettingsPatch({ keyboardVolume: 50.5, paused: true })).toEqual({ paused: true });
    expect(sanitizeSettingsPatch({ breed: "custom_pet-01" })).toEqual({ breed: "custom_pet-01" });
    expect(
      sanitizeSettingsPatch({
        breed: "not!valid",
        keyboardVolume: 150,
        mouseVolume: -10,
        scale: 2.0,
        unknownKey: 123,
      }),
    ).toEqual({
      keyboardVolume: 100,
      mouseVolume: 0,
      scale: 1.4,
    });
  });

  it("R2-03: restartApp 原生受理后保持锁定防重，失败后恢复可重试", async () => {
    const gateway = createNativeGateway();
    const activity = new SettingsActivity(gateway);
    const toasts: string[] = [];
    activity.subscribe({ onToast: (m) => toasts.push(m) });

    await activity.restartApp();
    await activity.restartApp();
    expect(gateway.restartApp).toHaveBeenCalledTimes(1);
    expect(toasts).toEqual(["已安排重启应用，请稍候…"]);
    activity.dispose();

    // 若首次失败，允许再次点击重试
    let failOnce = true;
    const retryGateway = createNativeGateway({
      restartApp: vi.fn(async () => {
        if (failOnce) {
          failOnce = false;
          throw "重启失败";
        }
      }),
    });
    const retryAct = new SettingsActivity(retryGateway);
    await retryAct.restartApp();
    await retryAct.restartApp();
    expect(retryGateway.restartApp).toHaveBeenCalledTimes(2);
    retryAct.dispose();
  });

  it("R2-04: Windows 钩子失败仅展示重启按钮而不展示 macOS 授权按钮，且 openPrivacySettings 不伪报", async () => {
    const winFailStatus: PanelStatus = {
      permissions: {
        inputMonitoring: false,
        accessibility: false,
        supported: true,
        listenerRunning: false,
        message: "Windows 底层钩子启动失败",
        canRequestPermission: false,
        canOpenPrivacySettings: false,
      },
      systemPrivacy: false,
      paused: false,
      typingActive: false,
      revision: 2,
    };

    const vm = derivePrivacyBannerPresentation({ ...DEFAULT_SETTINGS, inputSyncEnabled: true }, winFailStatus);
    expect(vm.showActions).toBe(true);
    expect(vm.showRequestPermissionButton).toBe(false);
    expect(vm.showOpenPrivacyButton).toBe(false);
    expect(vm.showRestartButton).toBe(true);
    expect(vm.badgeText).toBe("监听未启动");

    const gateway = createNativeGateway({
      getSettingsState: vi.fn(async () => ({
        settings: { ...DEFAULT_SETTINGS, inputSyncEnabled: true },
        input: emptyInput(winFailStatus),
      })),
    });
    const activity = new SettingsActivity(gateway);
    const toasts: string[] = [];
    activity.subscribe({ onToast: (m) => toasts.push(m) });
    const host = createSettingsViewHost();
    const view = new SettingsView(host.root, activity);
    await activity.load();

    expect(host.reqBtn.hidden).toBe(true);
    expect(host.openBtn.hidden).toBe(true);
    expect(host.restartBtn.hidden).toBe(false);

    await activity.openPrivacySettings();
    expect(gateway.openPrivacySettings).not.toHaveBeenCalled();
    expect(toasts).toEqual(["当前系统不支持打开输入监控设置，请检查系统权限或尝试重启应用"]);

    view.dispose();
    activity.dispose();
  });

  it("BUG-06: 单调 revision 门控防止延迟快照或旧写响应覆盖托盘/外部更新事件", async () => {
    let settingsCb: ((s: Settings) => void) | null = null;
    let statusCb: ((st: PanelStatus) => void) | null = null;
    let resolveLoad!: (v: { settings: Settings; input: PetInputFrame }) => void;
    let resolveWrite!: (s: Settings) => void;

    const gateway = createNativeGateway({
      onSettings: vi.fn(async (cb) => {
        settingsCb = cb;
        return () => {
          settingsCb = null;
        };
      }),
      onStatus: vi.fn(async (cb) => {
        statusCb = cb;
        return () => {
          statusCb = null;
        };
      }),
      getSettingsState: vi.fn(
        () =>
          new Promise<{ settings: Settings; input: PetInputFrame }>((r) => {
            resolveLoad = r;
          }),
      ),
      updateSettings: vi.fn(
        () =>
          new Promise<Settings>((r) => {
            resolveWrite = r;
          }),
      ),
    });

    const activity = new SettingsActivity(gateway);
    const loadPromise = activity.load();
    await vi.waitFor(() => expect(gateway.getSettingsState).toHaveBeenCalledTimes(1));

    // 1) 加载请求挂起期间收到较新事件 (rev=3) → 随后返回的旧快照 (rev=1) 不得覆盖
    settingsCb!({ ...DEFAULT_SETTINGS, breed: "black", revision: 3 });
    statusCb!({
      permissions: { inputMonitoring: true, accessibility: true, supported: true, listenerRunning: true, message: "" },
      systemPrivacy: false,
      paused: false,
      typingActive: false,
      revision: 3,
    });
    resolveLoad({
      settings: { ...DEFAULT_SETTINGS, breed: "bingo", revision: 1 },
      input: emptyInput({ revision: 1, permissions: { inputMonitoring: false, accessibility: false, supported: true, listenerRunning: false, message: "old" } }),
    });
    await loadPromise;
    expect(activity.getSettings().breed).toBe("black");
    expect(activity.getStatus()?.permissions.listenerRunning).toBe(true);

    // 2) 写响应 (rev=4) 晚于托盘事件 (rev=5) → 不得把暹罗猫回退成黑猫
    const writePromise = activity.updatePatch({ breed: "black" });
    settingsCb!({ ...DEFAULT_SETTINGS, breed: "siamese", revision: 5 });
    resolveWrite({ ...DEFAULT_SETTINGS, breed: "black", revision: 4 });
    await writePromise;
    expect(activity.getSettings().breed).toBe("siamese");

    activity.dispose();
  });

  it("BUG-08(SettingsActivity): 异步订阅晚于 dispose() 完成时立即释放，不遗留监听", async () => {
    const unlistenSettings = vi.fn();
    let resolveSubscribe!: (fn: () => void) => void;
    const gateway = createNativeGateway({
      onSettings: vi.fn(
        () =>
          new Promise<() => void>((r) => {
            resolveSubscribe = r;
          }),
      ),
    });

    const activity = new SettingsActivity(gateway);
    const loading = activity.load();
    activity.dispose();
    resolveSubscribe(unlistenSettings);
    await loading;

    expect(unlistenSettings).toHaveBeenCalledTimes(1);
  });
});

describe("PetSessionActivity 并发、拖拽、命中区与高 DPI 回归", () => {
  function createSessionHarness(opts: { isNative?: boolean } = {}) {
    let onSettingsCb: ((s: Settings) => void) | null = null;
    let onActionCb: ((a: string) => void) | null = null;
    let onMovedCb: ((p: { x: number; y: number }) => void) | null = null;

    const gateway: PetGateway = {
      isNative: opts.isNative ?? true,
      getState: vi.fn(async () => ({
        settings: { ...DEFAULT_SETTINGS, revision: 1 },
        input: emptyInput(),
        version: APP_VERSION,
        visible: true,
      })),
      updateSettings: vi.fn(async (p) => ({ ...DEFAULT_SETTINGS, ...p })),
      onInput: vi.fn(async () => () => {}),
      onSettings: vi.fn(async (cb) => {
        onSettingsCb = cb;
        return () => {
          onSettingsCb = null;
        };
      }),
      onAction: vi.fn(async (cb) => {
        onActionCb = cb as (a: string) => void;
        return () => {
          onActionCb = null;
        };
      }),
      setHitRegions: vi.fn(async () => {}),
      resetWindowBounds: vi.fn(async () => "ok"),
      setTrayStatus: vi.fn(async () => {}),
      quitApp: vi.fn(async () => {}),
      dispose: vi.fn(),
    };
    const dragPort: WindowDragPort = {
      beginDrag: vi.fn(async () => {}),
      onWindowMoved: vi.fn(async (cb) => {
        onMovedCb = cb;
        return () => {
          onMovedCb = null;
        };
      }),
    };
    const inputProvider: InputProviderPort = {
      name: "mock",
      start: vi.fn(async () => {}),
      stop: vi.fn(),
      heldKeys: () => new Set(),
      heldButtons: () => new Set(),
      drainPulses: () => [],
      cursor: () => null,
    };
    const sound: SoundPort = {
      play: vi.fn(() => true),
      stopAll: vi.fn(),
      dispose: vi.fn(),
    };
    const renderer = {
      setOptions: vi.fn(),
      setRecoveryRect: vi.fn(),
      resize: vi.fn(),
      hitRegions: vi.fn(() => [{ x: 10, y: 10, width: 50, height: 50, kind: "rect" as const }]),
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
    const stage = new CharacterStage(new BingoController(mockMeshRenderer()));
    const recoveryChanges: boolean[] = [];

    const activity = new PetSessionActivity({
      gateway,
      dragPort,
      inputProvider,
      sound,
      renderer,
      engine,
      characterStage: stage,
      onRecoveryChange: (v) => recoveryChanges.push(v),
    });

    return {
      activity,
      gateway,
      dragPort,
      inputProvider,
      renderer,
      engine,
      stage,
      recoveryChanges,
      fireSettings: (s: Settings) => onSettingsCb?.(s),
      fireAction: (a: string) => onActionCb?.(a),
      fireMoved: (p: { x: number; y: number }) => onMovedCb?.(p),
    };
  }

  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as unknown as { window?: unknown }).window;
  });

  it("BUG-07: 启动期间先订阅后读 getState，不漏托盘改穿透且对齐初始可见性", async () => {
    const h = createSessionHarness({ isNative: true });
    let resolveState!: (v: { settings: Settings; input: PetInputFrame; version: string; visible?: boolean }) => void;
    h.gateway.getState = vi.fn(
      () =>
        new Promise<{ settings: Settings; input: PetInputFrame; version: string; visible?: boolean }>((r) => {
          resolveState = r;
        }),
    );

    const starting = h.activity.start();
    // getState 尚未返回时已注册监听，收到 rev=2 的 clickThrough=true 与 hide 动作
    await vi.waitFor(() => expect(h.gateway.onAction).toHaveBeenCalledTimes(1));
    h.fireSettings({ ...DEFAULT_SETTINGS, clickThrough: true, revision: 2 });
    h.fireAction("hide");

    resolveState({
      settings: { ...DEFAULT_SETTINGS, clickThrough: false, revision: 1 },
      input: emptyInput(),
      version: APP_VERSION,
      visible: true,
    });
    await starting;

    expect(h.activity.getSettings().clickThrough).toBe(true);
    expect(h.recoveryChanges).toEqual([true]);
    expect(h.activity.isVisible()).toBe(false);

    h.activity.dispose();
  });

  it("BUG-08(PetSessionActivity): 延迟 onWindowMoved 在 dispose() 后完成时立即卸载且不挂载定时器和 window.Bingo", async () => {
    const fakeWin: Record<string, unknown> = { innerWidth: 564, innerHeight: 480, devicePixelRatio: 1 };
    (globalThis as unknown as { window: unknown }).window = fakeWin;

    const unlistenMoved = vi.fn();
    let resolveMoved!: (fn: () => void) => void;
    const h = createSessionHarness({ isNative: true });
    h.dragPort.onWindowMoved = vi.fn(
      () =>
        new Promise<() => void>((r) => {
          resolveMoved = r;
        }),
    );

    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    const starting = h.activity.start();
    await vi.waitFor(() => expect(h.dragPort.onWindowMoved).toHaveBeenCalledTimes(1));
    h.activity.dispose();
    resolveMoved(unlistenMoved);
    await starting;

    expect(unlistenMoved).toHaveBeenCalledTimes(1);
    expect(fakeWin.Bingo).toBeUndefined();
    expect(fakeWin.__reaDebug).toBeUndefined();
    expect(h.inputProvider.start).not.toHaveBeenCalled();
    expect(intervalSpy).not.toHaveBeenCalled();
    intervalSpy.mockRestore();
  });

  it("BUG-09 & BUG-10: setRecoveryRect 立即同步命中区；setHitRegions 失败后下次重试相同区域", async () => {
    const h = createSessionHarness({ isNative: true });
    await h.activity.start();

    let failFirst = true;
    h.gateway.setHitRegions = vi.fn(async () => {
      if (failFirst) {
        failFirst = false;
        throw new Error("ipc busy");
      }
    });

    await h.activity.syncHitRegions();
    expect(h.gateway.setHitRegions).toHaveBeenCalledTimes(1);

    // 失败后缓存未锁定，相同区域可再次重试并成功
    await h.activity.syncHitRegions();
    expect(h.gateway.setHitRegions).toHaveBeenCalledTimes(2);

    // BUG-09: setRecoveryRect 变更立即刷新命中区
    (h.renderer.hitRegions as ReturnType<typeof vi.fn>).mockReturnValue([
      { x: 400, y: 400, width: 60, height: 24, kind: "rect", recovery: true },
    ]);
    h.activity.setRecoveryRect({ x: 400, y: 400, width: 60, height: 24 });
    await vi.waitFor(() => expect(h.gateway.setHitRegions).toHaveBeenCalledTimes(3));

    h.activity.dispose();
  });

  it("BUG-11: 原生拖拽零位移或仅一次位移释放后均能退出 dragging 姿态", async () => {
    vi.useFakeTimers();
    const h = createSessionHarness({ isNative: true });
    await h.activity.start();

    // 零位移释放：pointerdown -> move >5px -> pointerup
    h.activity.handlePointerDown({ clientX: 200, clientY: 200, button: 0, ctrlKey: false, now: 100 });
    h.activity.handlePointerMove({ clientX: 220, clientY: 210, button: 0, ctrlKey: false, now: 116 });
    expect(h.stage.getBingoController().getState()).toBe("dragging");

    h.activity.handlePointerEnd({ clientX: 220, clientY: 210, now: 140 });
    expect(h.stage.getBingoController().getState()).toBe("landing");

    // 仅一次 onWindowMoved 且未收到 pointerup：180ms 自动收口退出 dragging
    h.activity.handlePointerDown({ clientX: 200, clientY: 200, button: 0, ctrlKey: false, now: 300 });
    h.activity.handlePointerMove({ clientX: 220, clientY: 210, button: 0, ctrlKey: false, now: 316 });
    expect(h.stage.getBingoController().getState()).toBe("dragging");
    h.fireMoved({ x: 105, y: 105 });
    await vi.advanceTimersByTimeAsync(190);
    expect(h.stage.getBingoController().getState()).toBe("landing");

    // BUG-11: beginDrag 成功但 0 次 onWindowMoved 且无 pointerup/blur：400ms 兜底自动退出 dragging
    h.stage.getBingoController().setState("idle");
    h.activity.handlePointerDown({ clientX: 200, clientY: 200, button: 0, ctrlKey: false, now: 600 });
    h.activity.handlePointerMove({ clientX: 220, clientY: 210, button: 0, ctrlKey: false, now: 616 });
    expect(h.stage.getBingoController().getState()).toBe("dragging");
    await vi.advanceTimersByTimeAsync(410);
    expect(h.stage.getBingoController().getState()).toBe("landing");

    // BUG-11 (dragSessionId): 第 1 次挂起拖拽经 400ms 收口后开启第 2 次拖拽，此时第 1 次迟到 reject 不得终止第 2 次 dragging
    let rejectFirstDrag!: (err: unknown) => void;
    let dragCall = 0;
    h.dragPort.beginDrag = vi.fn(async () => {
      dragCall += 1;
      if (dragCall === 1) {
        return new Promise<void>((_, reject) => {
          rejectFirstDrag = reject;
        });
      }
    });
    h.stage.getBingoController().setState("idle");
    h.activity.handlePointerDown({ clientX: 200, clientY: 200, button: 0, ctrlKey: false, now: 1200 });
    h.activity.handlePointerMove({ clientX: 220, clientY: 210, button: 0, ctrlKey: false, now: 1216 });
    expect(h.stage.getBingoController().getState()).toBe("dragging");
    await vi.advanceTimersByTimeAsync(410);
    expect(h.stage.getBingoController().getState()).toBe("landing");

    // 开启第 2 次拖拽
    h.activity.handlePointerDown({ clientX: 200, clientY: 200, button: 0, ctrlKey: false, now: 1700 });
    h.activity.handlePointerMove({ clientX: 220, clientY: 210, button: 0, ctrlKey: false, now: 1716 });
    expect(h.stage.getBingoController().getState()).toBe("dragging");

    // 第 1 次迟到 reject 到达，不得影响正在进行的第 2 次拖拽
    rejectFirstDrag(new Error("late failure"));
    await Promise.resolve();
    await Promise.resolve();
    expect(h.stage.getBingoController().getState()).toBe("dragging");

    h.activity.dispose();
  });

  it("BUG-13(预览拖拽): 预览拖拽中触发 blur 后再 pointerup 干净退出 dragging 姿态", async () => {
    const h = createSessionHarness({ isNative: false });
    await h.activity.start();

    h.activity.handlePointerDown({ clientX: 230, clientY: 240, button: 0, ctrlKey: false, now: 100 });
    h.activity.handlePointerMove({ clientX: 250, clientY: 250, button: 0, ctrlKey: false, now: 116 });
    expect(h.stage.getBingoController().getState()).toBe("dragging");

    h.activity.handleWindowBlur();
    expect(h.stage.getBingoController().getState()).toBe("landing");

    h.activity.handlePointerEnd({ clientX: 250, clientY: 250, now: 140 });
    expect(h.stage.getBingoController().getState()).toBe("landing");

    h.activity.dispose();
  });

  it("BUG-13(切角色拖拽): 拖动 Bingo 产生位移后切至黑猫再释放与重新按下拖拽，第 2 次 beginDrag 正常触发", async () => {
    vi.useFakeTimers();
    const h = createSessionHarness({ isNative: true });
    await h.activity.start();

    // 1) 拖动 Bingo 并产生一次 onWindowMoved（挂载 180ms settle 定时器）
    h.activity.handlePointerDown({ clientX: 200, clientY: 200, button: 0, ctrlKey: false, now: 100 });
    h.activity.handlePointerMove({ clientX: 220, clientY: 210, button: 0, ctrlKey: false, now: 116 });
    expect(h.dragPort.beginDrag).toHaveBeenCalledTimes(1);
    h.fireMoved({ x: 108, y: 104 });

    // 2) 拖动途中切换为黑猫，再松手释放：旧 settle 定时器必须被清掉，且 Bingo 退出 dragging
    h.activity.selectBreed("black", false);
    h.activity.handlePointerEnd({ clientX: 220, clientY: 210, now: 140 });
    expect(h.stage.getBingoController().getState()).toBe("landing");

    // 3) 立即重新按下，推进 200ms 跨过原 180ms 窗口后移动 >5px：旧定时器绝不得清除新 downPos
    h.activity.handlePointerDown({ clientX: 210, clientY: 210, button: 0, ctrlKey: false, now: 160 });
    await vi.advanceTimersByTimeAsync(200);
    h.activity.handlePointerMove({ clientX: 230, clientY: 225, button: 0, ctrlKey: false, now: 360 });
    expect(h.dragPort.beginDrag).toHaveBeenCalledTimes(2);

    h.activity.dispose();
  });

  it("R2-01: 晚到的 seq=0 启动快照不得覆盖已到达的实时 pet-input (如 systemPrivacy=true)", async () => {
    let onInputCb: ((f: PetInputFrame) => void) | null = null;
    let resolveState!: (v: { settings: Settings; input: PetInputFrame; version: string; visible?: boolean }) => void;
    const h = createSessionHarness({ isNative: true });
    h.gateway.onInput = vi.fn(async (cb) => {
      onInputCb = cb;
      return () => {
        onInputCb = null;
      };
    });
    h.gateway.getState = vi.fn(
      () =>
        new Promise<{ settings: Settings; input: PetInputFrame; version: string; visible?: boolean }>((r) => {
          resolveState = r;
        }),
    );

    const starting = h.activity.start();
    await vi.waitFor(() => expect(h.gateway.getState).toHaveBeenCalledTimes(1));

    // 实时帧 seq=2, revision=3, systemPrivacy=true 先到
    onInputCb!(emptyInput({ seq: 2, revision: 3, systemPrivacy: true }));
    expect(h.engine.pose.privacy).toBe(true);

    // 迟到的 seq=0, revision=2, systemPrivacy=false 快照返回
    resolveState({
      settings: { ...DEFAULT_SETTINGS, revision: 2 },
      input: emptyInput({ seq: 0, revision: 2, systemPrivacy: false }),
      version: APP_VERSION,
      visible: true,
    });
    await starting;

    expect(h.engine.pose.privacy).toBe(true);
    h.activity.dispose();
  });

  it("BUG-13 & BUG-18: pointercancel 清键、blur 清光标失效，且演示输入与实体按键隔离不提前清键", async () => {
    vi.useFakeTimers();
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const fakeWin = {
      addEventListener: (ev: string, fn: (e: unknown) => void) => {
        const list = listeners.get(ev) ?? [];
        list.push(fn);
        listeners.set(ev, list);
      },
      removeEventListener: () => {},
    };
    const origWin = (globalThis as unknown as { window?: unknown }).window;
    (globalThis as unknown as { window: unknown }).window = fakeWin;

    try {
      const provider = new BrowserInputProvider();
      const h = createSessionHarness({ isNative: false });
      const activity = new PetSessionActivity({
        gateway: h.gateway,
        dragPort: h.dragPort,
        inputProvider: provider,
        sound: { play: () => true, stopAll: () => {}, dispose: () => {} },
        renderer: h.renderer,
        engine: h.engine,
        characterStage: h.stage,
      });
      await activity.start();

      // 1) pointerdown -> pointercancel 清除鼠标左键残留
      for (const fn of listeners.get("pointerdown") ?? []) fn({ button: 0 });
      activity.stepFrame(100, false);
      expect(h.engine.pose.buttons.has("MouseLeft")).toBe(true);

      for (const fn of listeners.get("pointercancel") ?? []) fn({ button: 0 });
      activity.stepFrame(116, false);
      expect(h.engine.pose.buttons.size).toBe(0);

      // 2) pointermove -> blur 清除光标并投递失效坐标
      const receiveSpy = vi.spyOn(h.engine, "receive");
      for (const fn of listeners.get("pointermove") ?? []) fn({ clientX: 250, clientY: 250 });
      activity.stepFrame(132, false);
      expect(provider.cursor()).toEqual({ x: 250, y: 250 });

      for (const fn of listeners.get("blur") ?? []) fn({});
      expect(provider.cursor()).toBeNull();
      activity.stepFrame(148, false);
      const lastCall = receiveSpy.mock.calls[receiveSpy.mock.calls.length - 1]![0];
      expect(lastCall.cursor).toEqual({ x: -10000, y: -10000 });

      // 3) BUG-18: 连续两次长按演示不提前清除第二次 ShiftLeft；实体 ShiftLeft 也不被演示结束清掉
      provider.demo("hold");
      await vi.advanceTimersByTimeAsync(2000);
      provider.demo("hold"); // 重启演示
      await vi.advanceTimersByTimeAsync(2100); // 原第一次的 4000ms 到期点：不应清除第二次的 ShiftLeft
      expect(provider.heldKeys().has("ShiftLeft")).toBe(true);

      // 同时按住实体 ShiftLeft，等第二次演示 4000ms 结束仍保留实体 ShiftLeft
      for (const fn of listeners.get("keydown") ?? []) fn({ code: "ShiftLeft", target: null, preventDefault: () => {} });
      await vi.advanceTimersByTimeAsync(2500);
      expect(provider.heldKeys().has("ShiftLeft")).toBe(true);

      activity.dispose();
    } finally {
      (globalThis as unknown as { window?: unknown }).window = origWin;
    }
  });

  it("BUG-13 & BUG-18: BrowserInputProvider 支持演示序列并在松键/失焦后投递空帧清空 pressed", async () => {
    vi.useFakeTimers();
    const listeners = new Map<string, Array<(e: unknown) => void>>();
    const fakeWin = {
      addEventListener: (ev: string, fn: (e: unknown) => void) => {
        const list = listeners.get(ev) ?? [];
        list.push(fn);
        listeners.set(ev, list);
      },
      removeEventListener: () => {},
    };
    const origWin = (globalThis as unknown as { window?: unknown }).window;
    (globalThis as unknown as { window: unknown }).window = fakeWin;

    try {
      const provider = new BrowserInputProvider();
      const h = createSessionHarness({ isNative: false });
      const activity = new PetSessionActivity({
        gateway: h.gateway,
        dragPort: h.dragPort,
        inputProvider: provider,
        sound: { play: () => true, stopAll: () => {}, dispose: () => {} },
        renderer: h.renderer,
        engine: h.engine,
        characterStage: h.stage,
      });
      await activity.start();

      // 1) 按下 W 并松开 W（鼠标保持静止）→ 松键投递空帧使 pressed 清空
      for (const fn of listeners.get("keydown") ?? []) fn({ code: "KeyW", target: null, preventDefault: () => {} });
      activity.stepFrame(100, false);
      expect(h.engine.pose.pressed.has("KeyW")).toBe(true);

      for (const fn of listeners.get("keyup") ?? []) fn({ code: "KeyW" });
      activity.stepFrame(116, false);
      expect(h.engine.pose.pressed.size).toBe(0);

      // 2) BUG-18: BrowserInputProvider.demo("typing") 真能产生脉冲
      provider.demo("typing");
      await vi.advanceTimersByTimeAsync(20);
      activity.stepFrame(136, false);
      expect(h.engine.pose.pressed.has("KeyH")).toBe(true);
      provider.stop();

      // 3) 物理按键 + window.blur 清空按住状态并投递空帧
      await provider.start();
      for (const fn of listeners.get("keydown") ?? []) fn({ code: "KeyA", target: null, preventDefault: () => {} });
      activity.stepFrame(144, false);
      expect(h.engine.pose.pressed.has("KeyA")).toBe(true);
      for (const fn of listeners.get("blur") ?? []) fn({});
      activity.stepFrame(152, false);
      expect(h.engine.pose.pressed.size).toBe(0);

      activity.dispose();
    } finally {
      (globalThis as unknown as { window?: unknown }).window = origWin;
    }
  });

  it("BUG-19: 高 DPI (dpr=2) 下预览指针跟随使用 CSS 逻辑坐标，不乘以像素比", async () => {
    const h = createSessionHarness({ isNative: false });
    const fakeWin = {
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    const origWin = (globalThis as unknown as { window?: unknown }).window;
    (globalThis as unknown as { window: unknown }).window = fakeWin;

    try {
      let cursorPos: { x: number; y: number } | null = { x: 200, y: 200 };
      const provider: InputProviderPort = {
        name: "browser",
        start: async () => {},
        stop: () => {},
        heldKeys: () => new Set(),
        heldButtons: () => new Set(),
        drainPulses: () => [],
        cursor: () => cursorPos,
      };
      const activity = new PetSessionActivity({
        gateway: h.gateway,
        dragPort: h.dragPort,
        inputProvider: provider,
        sound: { play: () => true, stopAll: () => {}, dispose: () => {} },
        renderer: h.renderer,
        engine: h.engine,
        characterStage: h.stage,
        viewport: {
          getWindowSize: () => ({ width: 564, height: 480, dpr: 2 }),
          getCanvasMetrics: () => ({
            rectLeft: 0,
            rectTop: 0,
            rectWidth: 564,
            rectHeight: 480,
            pixelWidth: 1128, // dpr = 2
          }),
        },
      });
      await activity.start();
      const receiveSpy = vi.spyOn(h.engine, "receive");

      activity.stepFrame(100, false);
      const firstCursor = receiveSpy.mock.calls[0]![0].cursor!;
      // 若误乘 dpr=2，x=(400-230)/0.84+230≈432；正确逻辑坐标 x=(200-230)/0.84+230≈194.28
      expect(firstCursor.x).toBeCloseTo((200 - 230) / 0.84 + 230, 1);

      cursorPos = { x: 240, y: 210 };
      activity.stepFrame(116, false);
      const secondCursor = receiveSpy.mock.calls[1]![0].cursor!;
      expect(secondCursor.x - firstCursor.x).toBeCloseTo(40 / 0.84, 1);

      activity.dispose();
    } finally {
      (globalThis as unknown as { window?: unknown }).window = origWin;
    }
  });
});
