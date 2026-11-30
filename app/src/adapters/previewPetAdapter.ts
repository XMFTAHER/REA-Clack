// 浏览器预览模式适配器:内存回环模拟主桌宠舞台与设置面板的网关契约

import type {
  PetGateway,
  PetStateSnapshot,
  SettingsGateway,
  SettingsStateSnapshot,
  WindowDragPort,
} from "../ports";
import type { PanelStatus, PartialSettings, PetInputFrame, Settings } from "../types/protocol";
import { APP_VERSION } from "../types/protocol";
import { DEFAULT_SETTINGS, mergeSettings } from "../types/settings";

export function createEmptyInputFrame(permissionsOverride?: Partial<PetInputFrame["permissions"]>): PetInputFrame {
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
      inputMonitoring: false,
      accessibility: false,
      supported: false,
      listenerRunning: false,
      message: "未启用",
      ...permissionsOverride,
    },
  };
}

/** 浏览器预览模式主窗适配器 */
export class PreviewPetAdapter implements PetGateway, WindowDragPort {
  readonly isNative = false as const;
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private settingsRevision = 1;
  private settingsHandlers = new Set<(settings: Settings) => void>();

  async getState(): Promise<PetStateSnapshot> {
    return {
      settings: { ...this.settings, revision: this.settingsRevision },
      input: createEmptyInputFrame(),
      version: APP_VERSION,
      visible: true,
    };
  }

  async updateSettings(patch: PartialSettings): Promise<Settings> {
    this.settings = mergeSettings(this.settings, patch);
    this.settingsRevision += 1;
    const snapshot = { ...this.settings, revision: this.settingsRevision };
    for (const cb of this.settingsHandlers) cb(snapshot);
    return snapshot;
  }

  async onInput(): Promise<() => void> {
    return () => {};
  }

  async onSettings(cb: (settings: Settings) => void): Promise<() => void> {
    this.settingsHandlers.add(cb);
    return () => {
      this.settingsHandlers.delete(cb);
    };
  }

  async onAction(): Promise<() => void> {
    return () => {};
  }

  async beginDrag(): Promise<void> {}

  async onWindowMoved(): Promise<() => void> {
    return () => {};
  }

  async setHitRegions(): Promise<void> {}

  async resetWindowBounds(): Promise<string> {
    return "";
  }

  async setTrayStatus(): Promise<void> {}

  async quitApp(): Promise<void> {}

  dispose(): void {
    this.settingsHandlers.clear();
  }
}

/** 浏览器预览模式设置面板适配器 */
export class PreviewSettingsAdapter implements SettingsGateway {
  readonly isNative = false as const;
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private settingsRevision = 1;
  private statusRevision = 1;
  private settingsHandlers = new Set<(settings: Settings) => void>();
  private statusHandlers = new Set<(status: PanelStatus) => void>();

  private buildStatus(): PanelStatus {
    return {
      permissions: {
        inputMonitoring: true,
        accessibility: true,
        supported: true,
        listenerRunning: true,
        message: "",
      },
      systemPrivacy: false,
      paused: this.settings.paused,
      typingActive: false,
      revision: this.statusRevision,
    };
  }

  async getSettingsState(): Promise<SettingsStateSnapshot> {
    const status = this.buildStatus();
    return {
      settings: { ...this.settings, revision: this.settingsRevision },
      input: {
        ...createEmptyInputFrame(status.permissions),
        paused: status.paused,
        systemPrivacy: status.systemPrivacy,
        typingActive: status.typingActive,
        revision: status.revision,
      },
    };
  }

  async updateSettings(patch: PartialSettings): Promise<Settings> {
    this.settings = mergeSettings(this.settings, patch);
    this.settingsRevision += 1;
    this.statusRevision += 1;
    const snapshot = { ...this.settings, revision: this.settingsRevision };
    for (const cb of this.settingsHandlers) cb(snapshot);
    const st = this.buildStatus();
    for (const cb of this.statusHandlers) cb(st);
    return snapshot;
  }

  async onSettings(cb: (settings: Settings) => void): Promise<() => void> {
    this.settingsHandlers.add(cb);
    return () => {
      this.settingsHandlers.delete(cb);
    };
  }

  async onStatus(cb: (status: PanelStatus) => void): Promise<() => void> {
    this.statusHandlers.add(cb);
    return () => {
      this.statusHandlers.delete(cb);
    };
  }

  async resetPosition(): Promise<void> {}

  async requestInputPermission(): Promise<PanelStatus | null> {
    return null;
  }

  async openPrivacySettings(): Promise<void> {}

  async restartApp(): Promise<void> {}

  async quitApp(): Promise<void> {}

  async closeWindow(): Promise<void> {}

  dispose(): void {
    this.settingsHandlers.clear();
    this.statusHandlers.clear();
  }
}
