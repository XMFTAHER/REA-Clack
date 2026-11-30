import type { Settings } from "../types/protocol";

/** 音效播放端口 */
export interface SoundPort {
  play(channel: "keyboard" | "mouse", settings: Settings): boolean;
  stopAll(): void;
  dispose(): void;
}
