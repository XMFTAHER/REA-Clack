import type { PanelStatus, PartialSettings, PetInputFrame, Settings } from "../types/protocol";

export interface SettingsStateSnapshot {
  settings: Settings;
  input: PetInputFrame;
}

/** 设置窗口后端通讯契约 */
export interface SettingsGateway {
  readonly isNative: boolean;
  getSettingsState(): Promise<SettingsStateSnapshot>;
  updateSettings(patch: PartialSettings): Promise<Settings>;
  onSettings(cb: (settings: Settings) => void): Promise<() => void>;
  onStatus(cb: (status: PanelStatus) => void): Promise<() => void>;
  resetPosition(): Promise<void>;
  requestInputPermission(): Promise<PanelStatus | null>;
  openPrivacySettings(): Promise<void>;
  restartApp(): Promise<void>;
  quitApp(): Promise<void>;
  closeWindow(): Promise<void>;
  dispose(): void;
}
