// IPC 协议类型 —— 与 ARCHITECTURE.md §3 保持一致
// Rust 侧 settings/types.rs 必须与本文件字段一一对应。

import { isValidPetId } from "./petManifest";

export { isValidPetId };
export type Breed = string; // built-ins: "bingo" | "pig" | "black" | "siamese" | "huangzongzi"
export type ToneKeyboard = "mx-clear" | "mx-blue";
export type ToneMouse = "crisp" | "g502";
export type PointingDevice = "mouse" | "trackpad";

/** 完整设置对象(update_settings 返回归一化后的完整对象) */
export interface Settings {
  keyboardSound: boolean;
  mouseSound: boolean;
  keyboardTone: ToneKeyboard;
  mouseTone: ToneMouse;
  keyboardVolume: number; // 0..100
  mouseVolume: number; // 0..100
  breed: Breed;
  handoverAnimation: boolean;
  duelVoice: boolean;
  scale: number; // 0.65..1.40
  showKeyLabels: boolean;
  showKeyBubbles: boolean;
  privacyMode: boolean;
  paused: boolean;
  clickThrough: boolean;
  alwaysOnTop: boolean;
  reducedMotion: boolean;
  // M4 扩展字段(原版没有,重建版新增)
  animationEnabled: boolean; // 动画启用(关闭后只渲染静态姿态)
  idleSleepEnabled: boolean; // 空闲入睡开关
  inputSyncEnabled: boolean; // 全局输入同步授权(默认 false,M3)
  revision?: number; // IPC 单调版本号(防止乱序快照覆盖最新状态)
}

export type PartialSettings = Partial<Settings>;

export interface Permissions {
  inputMonitoring: boolean;
  accessibility: boolean;
  supported: boolean;
  listenerRunning: boolean;
  message: string;
  canRequestPermission?: boolean;
  canOpenPrivacySettings?: boolean;
}

/** 单次按下沿事件 */
export interface Pulse {
  id: number;
  code: string;
  atMs: number;
}

/** pet-input 输入帧(Rust → main 窗口) */
export interface PetInputFrame {
  seq: number;
  keys: string[];
  buttons: string[];
  cursor: { x: number; y: number }; // 物理屏幕像素;-10000,-10000 为无效哨兵
  pointingDevice?: PointingDevice;
  pulses: Pulse[];
  privacy: boolean;
  systemPrivacy: boolean;
  typingActive: boolean;
  paused: boolean;
  permissions: Permissions;
  revision?: number;
}

export type PetAction = "hide" | "show";

/** panel-status 载荷(settings 窗口) */
export interface PanelStatus {
  permissions: Permissions;
  systemPrivacy: boolean;
  paused: boolean;
  typingActive: boolean;
  revision?: number;
}

/** 命中区域(前端 → Rust) */
export interface HitRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: "ellipse" | "rect";
  recovery?: boolean;
}

/** 椭圆命中区域 */
export interface EllipseRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: "ellipse";
}

export interface UpdateProgress {
  downloaded: number;
  total: number;
}

export const APP_VERSION = "1.0.0";
