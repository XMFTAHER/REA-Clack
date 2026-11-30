import type { Pulse } from "../types/protocol";

/** 输入提供者契约:向消费端投递按键/按钮/滚轮脉冲与按住集合 */
export interface InputProviderPort {
  readonly name: string;
  start(): Promise<void>;
  stop(): void;
  /** 当前按住的键/按钮(内存态,生命周期与 provider 相同) */
  heldKeys(): Set<string>;
  heldButtons(): Set<string>;
  /** 排空脉冲队列 */
  drainPulses(): Pulse[];
  /** 最近光标(画布逻辑坐标);null = 无效/未移动 */
  cursor(): { x: number; y: number } | null;
  /** 自上次消费以来持有键鼠或光标状态是否发生变化（包括松键变空与失焦清空） */
  consumeStateChanged?(): boolean;
  /** 演示触发(浏览器/开发用) */
  demo?(kind: string): void;
}
