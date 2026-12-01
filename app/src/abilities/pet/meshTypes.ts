// Generic Data-Driven 2D Skeletal & Deformable Mesh Runtime Types

import type { NormalizedPetSignals } from "./signals";

export type RenderPass = "back" | "front";

export interface RigBoneDef {
  name: string;
  parent: string | null;
  x: number;
  y: number;
  rotation: number;
  sx: number;
  sy: number;
  inheritScale?: boolean;
}

export type RigBoneWeight = [bone: string, weight: number];

export interface RigMeshData {
  cols: number;
  rows: number;
  vertices: number[];
  uvs: number[];
  normalized: number[];
  indices: number[];
  weights: RigBoneWeight[][];
}

export interface RigSlotDef {
  name: string;
  frame: string;
  bone: string;
  renderPass: RenderPass;
  maskSlot: string | null;
  deformKind?: string;
  mesh: RigMeshData;
}

export interface PawIKConfig {
  leftArmBone: string;
  leftHandBone: string;
  rightArmBone: string;
  rightHandBone: string;
  maxReach?: number;
  stretchLimit?: number;
  handAimScale?: number;
}

export interface BoneBindingRule {
  param: string;
  axis: "dx" | "dy" | "drot" | "sx" | "sy";
  scale: number;
  ref?: number;
  offset?: number;
  abs?: boolean;
  mode?:
    | "add"
    | "mul"
    | "set"
    | "positive"
    | "inverse"
    | "oneMinusClamped"
    | "volumeSquashFromSy"
    | "bounceShrink";
  clampMin?: number;
  clampMax?: number;
  unit?: "deg" | "rad";
}

export interface BoneClampRule {
  sxMin?: number;
  sxMax?: number;
  syMin?: number;
  syMax?: number;
  dxMin?: number;
  dxMax?: number;
  dyMin?: number;
  dyMax?: number;
}

export interface PhysicsChainInputSpec {
  param: string;
  targetScale?: number;
  forceScale?: number;
  derivativeScale?: number;
  ref?: number;
}

export interface PhysicsChainSpec {
  id: string;
  param: string;
  omega: number;
  zeta: number;
  clampAmp: number;
  impulseScale?: number;
  impulseKind?: "sway" | "squash";
  inputs: PhysicsChainInputSpec[];
}

export interface SignalBindingRule {
  signal: keyof NormalizedPetSignals;
  param: string;
  op?: "add" | "max" | "min" | "set" | "override";
  scale: number;
  offset?: number;
  threshold?: number;
  clampMin?: number;
  clampMax?: number;
  whenNotHovering?: boolean;
  whenNotDragging?: boolean;
  whenActive?: boolean;
}

export interface SlotOpacityRule {
  kind: "ramp" | "range" | "step" | "state";
  param?: string;
  min?: number;
  max?: number;
  outMin?: number;
  outMax?: number;
  threshold?: number;
  above?: number;
  below?: number;
  fadeIn?: number;
  states?: string[];
  signal?: keyof NormalizedPetSignals;
  signalThreshold?: number;
  pulseFreq?: number;
  pulseBase?: number;
  pulseAmp?: number;
}

export interface SlotMorphRule {
  kind: "bodyBreathShear" | "mouthOpen" | "mouthClosed" | "eyeWiden" | "armStretch";
  breathParam?: string;
  dragXParam?: string;
  dragYParam?: string;
  openParam?: string;
  smileParam?: string;
  centerY?: number;
  stretchParam?: string;
  shoulderY?: number;
  armBone?: string;
  handBone?: string;
  bendSign?: number;
}

export interface GenericRigData {
  version: number;
  name: string;
  sourceSize: { w: number; h: number };
  groundAnchor: { x: number; y: number };
  bones: RigBoneDef[];
  slots: RigSlotDef[];
  pawIK?: PawIKConfig;
  boneBindings?: Record<string, BoneBindingRule[]>;
  boneClamps?: Record<string, BoneClampRule>;
  physicsChains?: PhysicsChainSpec[];
  signalMap?: SignalBindingRule[];
  opacityRule?: Record<string, SlotOpacityRule>;
  morphRule?: Record<string, SlotMorphRule>;
}

export interface GenericAtlasFrame {
  atlasRect?: { x: number; y: number; w: number; h: number };
  sourceRect?: { x: number; y: number; w: number; h: number };
  uvRect?: { u0: number; v0: number; u1: number; v1: number };
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  canvasPos?: { x: number; y: number; right: number; bottom: number };
  uv?: { u0: number; v0: number; u1: number; v1: number };
}

export interface GenericAtlasData {
  image: string;
  size: { w: number; h: number };
  sourceSize?: { w: number; h: number };
  frames: Record<string, GenericAtlasFrame>;
}

export interface GenericKeyframe {
  t: number;
  v: number;
}

export interface GenericStateClip {
  loop: boolean;
  duration: number;
  nextState?: string;
  transitionSec?: number;
  base: Record<string, number>;
  tracks: Record<string, GenericKeyframe[]>;
}

export type GenericExpressionEntry =
  | number
  | { value: number; blend?: "overwrite" | "add" | "multiply" };

export interface GenericMotionMeta {
  state: string;
  durationSec?: number;
  physicsKick?: { sway?: number; squash?: number };
}

export interface GenericAnimationsData {
  version: number;
  defaultTransitionSec: number;
  parameters: Record<string, { min: number; max: number; default: number }>;
  expressions: Record<string, Record<string, GenericExpressionEntry>>;
  states: Record<string, GenericStateClip>;
  motions?: Record<string, GenericMotionMeta>;
}

export interface WalkingMetaData {
  name?: string;
  fps: number;
  loop?: boolean;
  frameSize: { w: number; h: number };
  groundLineY: number;
  frames: string[];
}

export interface MeshRigAssets {
  rig: GenericRigData;
  atlas: GenericAtlasData;
  animations: GenericAnimationsData;
  image: HTMLImageElement;
  walkingMeta?: WalkingMetaData;
  walkingImages?: HTMLImageElement[];
}

/** 2D affine matrix [a, b, c, d, tx, ty] mapping (x, y) -> (a*x + c*y + tx, b*x + d*y + ty) */
export type Mat2D = [number, number, number, number, number, number];

export interface GenericDeformedSlot {
  slot: RigSlotDef;
  vertices: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
  opacity: number;
}

export interface GenericSkeletonPose {
  worldMats: Map<string, Mat2D>;
  bonePositions: Map<string, { x: number; y: number; parent: string | null }>;
  deformedSlots: GenericDeformedSlot[];
}

export interface PawIKTargets {
  leftWorld?: { x: number; y: number };
  rightWorld?: { x: number; y: number };
  leftWeight: number;
  rightWeight: number;
  mouseReach: number;
}

export interface ResolvedStageAlignment {
  sourceSize: { w: number; h: number };
  groundAnchor: { x: number; y: number };
  worldAnchor: { x: number; y: number };
  assetToWorld: number;
  renderMargin: number;
  providesOwnShadow: boolean;
}
