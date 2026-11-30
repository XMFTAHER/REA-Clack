import type { HitRegion, PartialSettings, PetAction, PetInputFrame, Settings } from "../types/protocol";

export interface PetStateSnapshot {
  settings: Settings;
  input: PetInputFrame;
  version: string;
  visible?: boolean;
}

/** 主宠物窗口后端通讯契约 */
export interface PetGateway {
  readonly isNative: boolean;
  getState(): Promise<PetStateSnapshot>;
  updateSettings(patch: PartialSettings): Promise<Settings>;
  onInput(cb: (frame: PetInputFrame) => void): Promise<() => void>;
  onSettings(cb: (settings: Settings) => void): Promise<() => void>;
  onAction(cb: (action: PetAction | string) => void): Promise<() => void>;
  setHitRegions(regions: HitRegion[]): Promise<void>;
  resetWindowBounds(width: number, height: number): Promise<string>;
  setTrayStatus(status: string): Promise<void>;
  quitApp(): Promise<void>;
  dispose(): void;
}

/** 原生窗口拖拽与位移反馈契约 */
export interface WindowDragPort {
  beginDrag(): Promise<void>;
  onWindowMoved(cb: (pos: { x: number; y: number }) => void): Promise<() => void>;
}
