// Pose 类型与默认姿态 —— 字段语义对齐 ANIMATION_ENGINE.md §4.1
// CharacterRenderer 仅通过 Pose 接口消费动画数据,保证角色渲染器可独立替换。

import type { PointingDevice } from "../../types/protocol";

export interface Vec2 {
  x: number;
  y: number;
}

export interface PawState {
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface Bubble {
  id: number;
  code: string;
  atMs: number;
  x: number; // 世界坐标
  y: number;
}

export type PoseMode = "idle" | "typing" | "mouse" | "sleeping" | "paused" | "privacy";

/** 姿态向量:动画引擎与渲染器之间的唯一数据契约 */
export interface Pose {
  mouse: Vec2; // 虚拟鼠标位置(世界坐标)
  pointingDevice: PointingDevice;
  mouseReach: number; // 0..1 抓握程度
  headYaw: number;
  headPitch: number;
  left: PawState;
  right: PawState;
  trunk: Vec2;
  headLean: Vec2;
  keyboardReady: number;
  gaze: Vec2;
  turn: number;
  breath: number;
  closed: number; // 0..1 闭眼程度
  petting: number;
  tail: number;
  tailTip: number;
  earLeft: number;
  earRight: number;
  time: number;
  active: boolean;
  sleeping: boolean;
  privacy: boolean;
  paused: boolean;
  anonymousTyping: boolean;
  pressed: Set<string>;
  buttons: Set<string>;
  flashes: Map<string, number>;
  bubbles: Bubble[];
}

/** 复位姿态(全部静止) */
export function defaultPose(): Pose {
  return {
    mouse: { x: 96, y: 344 }, // 休息位(逆向 Qt)
    pointingDevice: "mouse",
    mouseReach: 0,
    headYaw: 0,
    headPitch: 0,
    left: { x: 209, y: 322, vx: 0, vy: 0 },
    right: { x: 250, y: 323, vx: 0, vy: 0 },
    trunk: { x: 0, y: 0 },
    headLean: { x: 0, y: 0 },
    keyboardReady: 0,
    gaze: { x: 0, y: 0 },
    turn: 0,
    breath: 0,
    closed: 0,
    petting: 0,
    tail: 0,
    tailTip: 0,
    earLeft: 0,
    earRight: 0,
    time: 0,
    active: false,
    sleeping: false,
    privacy: false,
    paused: false,
    anonymousTyping: false,
    pressed: new Set(),
    buttons: new Set(),
    flashes: new Map(),
    bubbles: [],
  };
}

/** 由 Pose 派生的展示模式(渲染器选择动画/贴图用) */
export function poseMode(pose: Pose): PoseMode {
  if (pose.paused) return "paused";
  if (pose.privacy) return "privacy";
  if (pose.sleeping) return "sleeping";
  if (pose.mouseReach > 0.25 || pose.buttons.size > 0) return "mouse";
  if (pose.keyboardReady > 0.05 || pose.pressed.size > 0) return "typing";
  return "idle";
}
