import type { Pose } from "../pose/pose";

export interface NormalizedPetSignals {
  gazeX: number; // -1..1
  gazeY: number; // -1..1
  headYaw: number; // -1..1
  headPitch: number; // -1..1
  breath: number; // -1..1
  blink: number; // 0..1
  sleeping: number; // 0..1
  privacy: number; // 0..1
  paused: number; // 0..1
  petting: number; // 0..1
  typingActivity: number; // 0..1
  typingPulse: number; // 0..1
  typingLeanX: number; // -1..1
  mouseReach: number; // 0..1
  dragX: number; // -1..1
  dragY: number; // -1..1
  mouthOpen: number; // 0..1
  mouthSmile: number; // -1..1
  tail: number; // -1..1
  earLeft: number; // -1..1
  earRight: number; // -1..1
  hover: number; // 0..1
  dragging: number; // 0..1
}

export interface PointerContext {
  hovering?: boolean;
  hoverNormX?: number;
  hoverNormY?: number;
  dragging?: boolean;
  dragX?: number;
  dragY?: number;
  typingPulse?: number;
  lipSyncOpen?: number;
  lipSyncSmile?: number;
}

function clamp(v: number, min: number, max: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < min ? min : v > max ? max : v;
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

export function createZeroSignals(): NormalizedPetSignals {
  return {
    gazeX: 0,
    gazeY: 0,
    headYaw: 0,
    headPitch: 0,
    breath: 0,
    blink: 0,
    sleeping: 0,
    privacy: 0,
    paused: 0,
    petting: 0,
    typingActivity: 0,
    typingPulse: 0,
    typingLeanX: 0,
    mouseReach: 0,
    dragX: 0,
    dragY: 0,
    mouthOpen: 0,
    mouthSmile: 0,
    tail: 0,
    earLeft: 0,
    earRight: 0,
    hover: 0,
    dragging: 0,
  };
}

/** 将 Pose 与交互指针上下文归一化为与具体模型参数无关的标准信号 */
export function poseToNormalizedSignals(pose: Pose, pointerCtx: PointerContext = {}): NormalizedPetSignals {
  const hovering = Boolean(pointerCtx.hovering);
  const dragging = Boolean(pointerCtx.dragging);

  const gazeX =
    hovering && typeof pointerCtx.hoverNormX === "number"
      ? clamp(pointerCtx.hoverNormX, -1, 1)
      : clamp(pose.gaze.x / 7, -1, 1);
  const gazeY =
    hovering && typeof pointerCtx.hoverNormY === "number"
      ? clamp(pointerCtx.hoverNormY, -1, 1)
      : clamp(pose.gaze.y / 5, -1, 1);

  const typingActivity = pose.sleeping || pose.paused
    ? 0
    : clamp01(
        Math.max(
          pose.keyboardReady,
          pose.pressed.size > 0 ? 0.75 : 0,
          pose.anonymousTyping ? 1 : 0,
        ),
      );

  return {
    gazeX,
    gazeY,
    headYaw: clamp(pose.headYaw / 0.5, -1, 1),
    headPitch: clamp(pose.headPitch / 0.35, -1, 1),
    breath: clamp(pose.breath / 2.2, -1, 1),
    blink: clamp01(pose.closed),
    sleeping: pose.sleeping ? 1 : 0,
    privacy: pose.privacy ? 1 : 0,
    paused: pose.paused ? 1 : 0,
    petting: clamp01(pose.petting),
    typingActivity,
    typingPulse: clamp01(pointerCtx.typingPulse ?? 0),
    typingLeanX: pose.sleeping || pose.paused ? 0 : clamp(pose.trunk.x / 28, -1, 1),
    mouseReach: pose.sleeping || pose.paused ? 0 : clamp01(pose.mouseReach),
    dragX: clamp(pointerCtx.dragX ?? 0, -1, 1),
    dragY: clamp(pointerCtx.dragY ?? 0, -1, 1),
    mouthOpen: clamp01(pointerCtx.lipSyncOpen ?? 0),
    mouthSmile: clamp(pointerCtx.lipSyncSmile ?? 0, -1, 1),
    tail: clamp(pose.tail / 25, -1, 1),
    earLeft: clamp(pose.earLeft, -1, 1),
    earRight: clamp(pose.earRight, -1, 1),
    hover: hovering ? 1 : 0,
    dragging: dragging ? 1 : 0,
  };
}

export const SignalNormalizer = {
  createZero: createZeroSignals,
  fromPose: poseToNormalizedSignals,
};
