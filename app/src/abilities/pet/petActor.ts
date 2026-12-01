import type { PetCapabilities, PetManifestV1 } from "../../types/petManifest";
import type { EllipseRegion } from "../../types/protocol";
import type { Pose } from "../pose/pose";
import type { NormalizedPetSignals } from "./signals";

export interface PetTransform {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  tilt: number;
  alpha: number;
  /** 0..1: 0 表示完全交由交接关键帧控制，1 表示完全融入常规输入姿态 */
  working: number;
  /** 可选参数覆写（如推挤/受压时的视线、倾角、张嘴等） */
  paramOverrides?: Record<string, number>;
  /** 可选额外信号覆写 */
  signalOverrides?: Partial<NormalizedPetSignals>;
  /** 推人交接时的爪部世界目标坐标与权重 */
  pawTargetWorld?: { x: number; y: number };
  pawWeight?: number;
  /** 仅单侧爪权重 */
  pawSide?: "left" | "right" | "both";
  /** 在支持行走精灵图的模型上切换到行走序列帧 */
  useWalkingSprite?: boolean;
  walkingPhase?: number;
  facing?: 1 | -1;
}

export interface PetActorEvent {
  type: "stateChange" | "motionStart" | "motionEnd" | "expressionChange" | "click";
  state?: string;
  prevState?: string;
  motion?: string;
  expression?: string;
  zone?: string;
  atMs: number;
}

export interface PetAgentEvent {
  kind: "tts_start" | "tts_audio" | "tts_end" | "thinking" | "reply" | "tool_call" | "emotion" | "custom";
  emotion?: string;
  state?: string;
  motion?: string;
  mouthOpen?: number;
  mouthSmile?: number;
  text?: string;
}

/** 统一宠物角色接口 —— 屏蔽 mesh-rig 与 procedural-cat 的实现差异 */
export interface PetActor {
  readonly id: string;
  readonly manifest: PetManifestV1;
  readonly capabilities: PetCapabilities;

  init(): Promise<void>;
  isReady(): boolean;
  update(dt: number, signals: NormalizedPetSignals, pose?: Pose): void;
  drawBack(ctx: CanvasRenderingContext2D): void;
  drawFront(ctx: CanvasRenderingContext2D): void;
  drawWithTransform(
    ctx: CanvasRenderingContext2D,
    transform: PetTransform,
    pass: "back" | "front" | "all",
    pose: Pose,
  ): void;
  hitRegions(pose: Pose): EllipseRegion[];

  isPointInCharacter?(worldX: number, worldY: number): boolean;
  setState?(state: string): void;
  getState?(): string;
  playMotion?(motion: string): void;
  setExpression?(expression: string): void;
  getExpression?(): string;
  lookAt?(x: number, y: number): void;
  clearLookAt?(): void;
  setParameter?(name: string, value: number, weight?: number): void;
  clearParameterOverride?(name?: string): void;
  getParameters?(): Readonly<Record<string, number>>;
  setLipSync?(openness: number, smile?: number): void;
  dispatchAgentEvent?(event: PetAgentEvent): void;
  onEvent?(cb: (ev: PetActorEvent) => void): () => void;
  setHover?(hovering: boolean, normX?: number, normY?: number): void;
  beginDrag?(): void;
  updateDragVelocity?(vxNorm: number, vyNorm: number, offsetX?: number, offsetY?: number): void;
  endDrag?(): void;
  handleClick?(worldX: number, worldY: number, isDoubleClick?: boolean): boolean;
  setDebugWireframe?(enabled: boolean): void;
  getDebugWireframe?(): boolean;
  setReducedMotion?(reduced: boolean): void;
  setAnimationEnabled?(enabled: boolean): void;
  isActiveMotion?(): boolean;
  isDisposed?(): boolean;
  dispose(): void;
}
