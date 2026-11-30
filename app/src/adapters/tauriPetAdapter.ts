// Tauri 原生适配器:统一封装主窗与设置窗 IPC、事件监听与原生窗口拖动物理反馈
// 全前端仅 adapters/ 允许导入 @tauri-apps/*。

import type {
  PetGateway,
  PetStateSnapshot,
  SettingsGateway,
  SettingsStateSnapshot,
  WindowDragPort,
} from "../ports";
import type { HitRegion, PanelStatus, PartialSettings, PetAction, PetInputFrame, Settings } from "../types/protocol";

type UnlistenFn = () => void;

export function isTauriEnvironment(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

async function tauriListen<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(event, (e) => cb(e.payload));
}

/** 主桌宠窗口 Tauri IPC 与原生拖动适配器（订阅取消句柄由调用方单一持有释放） */
export class TauriPetAdapter implements PetGateway, WindowDragPort {
  readonly isNative = true as const;

  getState(): Promise<PetStateSnapshot> {
    return tauriInvoke<PetStateSnapshot>("get_state");
  }

  updateSettings(patch: PartialSettings): Promise<Settings> {
    return tauriInvoke<Settings>("update_settings", { patch });
  }

  onInput(cb: (frame: PetInputFrame) => void): Promise<UnlistenFn> {
    return tauriListen<PetInputFrame>("pet-input", cb);
  }

  onSettings(cb: (settings: Settings) => void): Promise<UnlistenFn> {
    return tauriListen<Settings>("pet-settings", cb);
  }

  onAction(cb: (action: PetAction | string) => void): Promise<UnlistenFn> {
    return tauriListen<PetAction | string>("pet-action", cb);
  }

  async beginDrag(): Promise<void> {
    await tauriInvoke<void>("begin_drag");
  }

  async onWindowMoved(cb: (pos: { x: number; y: number }) => void): Promise<UnlistenFn> {
    try {
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      const win = getCurrentWindow();
      return await win.onMoved(({ payload }) => cb({ x: payload.x, y: payload.y }));
    } catch {
      return () => {};
    }
  }

  async setHitRegions(regions: HitRegion[]): Promise<void> {
    await tauriInvoke<void>("set_hit_regions", { regions });
  }

  resetWindowBounds(width: number, height: number): Promise<string> {
    return tauriInvoke<string>("reset_window_bounds", { width, height });
  }

  async setTrayStatus(status: string): Promise<void> {
    await tauriInvoke<void>("set_tray_status", { status });
  }

  async quitApp(): Promise<void> {
    await tauriInvoke<void>("quit_app");
  }

  dispose(): void {}
}

/** 设置窗口 Tauri IPC 适配器（订阅取消句柄由调用方单一持有释放） */
export class TauriSettingsAdapter implements SettingsGateway {
  readonly isNative = true as const;

  getSettingsState(): Promise<SettingsStateSnapshot> {
    return tauriInvoke<SettingsStateSnapshot>("get_settings_state");
  }

  updateSettings(patch: PartialSettings): Promise<Settings> {
    return tauriInvoke<Settings>("update_settings", { patch });
  }

  onSettings(cb: (settings: Settings) => void): Promise<UnlistenFn> {
    return tauriListen<Settings>("pet-settings", cb);
  }

  onStatus(cb: (status: PanelStatus) => void): Promise<UnlistenFn> {
    return tauriListen<PanelStatus>("panel-status", cb);
  }

  async resetPosition(): Promise<void> {
    await tauriInvoke<void>("reset_position");
  }

  requestInputPermission(): Promise<PanelStatus | null> {
    return tauriInvoke<PetInputFrame>("request_input_permission");
  }

  async openPrivacySettings(): Promise<void> {
    await tauriInvoke<void>("open_privacy_settings");
  }

  async restartApp(): Promise<void> {
    await tauriInvoke<void>("restart_app");
  }

  async quitApp(): Promise<void> {
    await tauriInvoke<void>("quit_app");
  }

  async closeWindow(): Promise<void> {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
  }

  dispose(): void {}
}
