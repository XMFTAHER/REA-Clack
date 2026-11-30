// Bingo 2D Skeletal & Deformable Mesh Runtime — Core Type Definitions

export type BingoParameterName =
  | "BodyAngle"
  | "BodyBounce"
  | "BodySquash"
  | "Breath"
  | "EyeOpenL"
  | "EyeOpenR"
  | "EyeLookX"
  | "EyeLookY"
  | "MouthOpen"
  | "MouthSmile"
  | "ArmAngleL"
  | "ArmAngleR"
  | "CreamSwayL"
  | "CreamSwayC"
  | "CreamSwayR"
  | "CheekBlush"
  | "HandAngleL"
  | "HandAngleR"
  | "DragX"
  | "DragY";

export type BingoParameters = Record<BingoParameterName, number>;

export type BingoStateName =
  | "idle"
  | "hover"
  | "happy"
  | "wave"
  | "thinking"
  | "talking"
  | "surprised"
  | "sleep"
  | "dragging"
  | "landing";

export type BingoExpressionName =
  | "neutral"
  | "happy"
  | "surprised"
  | "sleepy"
  | "thinking"
  | "wink"
  | "talking";

export type BingoMotionName =
  | "wave"
  | "happy"
  | "surprised"
  | "bounce"
  | "nod";

export type BingoRenderPass = "back" | "front";

export type BingoDeformKind =
  | "shadow"
  | "body"
  | "cream"
  | "cheek"
  | "eye"
  | "pupil"
  | "eyelid"
  | "mouthClosed"
  | "mouthOpen"
  | "arm"
  | "hand";

export interface BingoBoneDef {
  name: string;
  parent: string | null;
  x: number;
  y: number;
  rotation: number;
  sx: number;
  sy: number;
}

export type BingoBoneWeight = [bone: string, weight: number];

export interface BingoMeshData {
  cols: number;
  rows: number;
  vertices: number[];
  uvs: number[];
  normalized: number[];
  indices: number[];
  weights: BingoBoneWeight[][];
}

export interface BingoSlotDef {
  name: string;
  frame: string;
  bone: string;
  renderPass: BingoRenderPass;
  maskSlot: string | null;
  deformKind: BingoDeformKind;
  mesh: BingoMeshData;
}

export interface BingoRigData {
  version: number;
  name: string;
  sourceSize: { w: number; h: number };
  groundAnchor: { x: number; y: number };
  bones: BingoBoneDef[];
  slots: BingoSlotDef[];
}

export interface BingoAtlasFrame {
  atlasRect: { x: number; y: number; w: number; h: number };
  sourceRect: { x: number; y: number; w: number; h: number };
  uvRect: { u0: number; v0: number; u1: number; v1: number };
}

export interface BingoAtlasData {
  image: string;
  size: { w: number; h: number };
  sourceSize: { w: number; h: number };
  frames: Record<string, BingoAtlasFrame>;
}

export interface BingoKeyframe {
  t: number;
  v: number;
}

export interface BingoStateClip {
  loop: boolean;
  duration: number;
  nextState?: BingoStateName;
  transitionSec: number;
  base: Partial<BingoParameters>;
  tracks: Partial<Record<BingoParameterName, BingoKeyframe[]>>;
}

export interface BingoAnimationsData {
  version: number;
  defaultTransitionSec: number;
  parameters: Record<BingoParameterName, { min: number; max: number; default: number }>;
  expressions: Record<BingoExpressionName, Partial<BingoParameters>>;
  states: Record<BingoStateName, BingoStateClip>;
}

export interface BingoAssets {
  rig: BingoRigData;
  atlas: BingoAtlasData;
  animations: BingoAnimationsData;
  image: HTMLImageElement;
}

/** 2D affine matrix [a, b, c, d, tx, ty] mapping (x, y) -> (a*x + c*y + tx, b*x + d*y + ty) */
export type Mat2D = [number, number, number, number, number, number];

export interface DeformedSlot {
  slot: BingoSlotDef;
  vertices: Float32Array;
  uvs: Float32Array;
  indices: Uint16Array;
  opacity: number;
}

export interface BingoSkeletonPose {
  worldMats: Map<string, Mat2D>;
  bonePositions: Map<string, { x: number; y: number; parent: string | null }>;
  deformedSlots: DeformedSlot[];
}

export interface BingoEvent {
  type: "stateChange" | "motionStart" | "motionEnd" | "expressionChange" | "click";
  state?: BingoStateName;
  prevState?: BingoStateName;
  motion?: BingoMotionName;
  expression?: BingoExpressionName;
  zone?: "body" | "cream" | "face" | "paw";
  atMs: number;
}

/** Reserved hook payload for future TTS/LipSync, LLM emotion mapping, and Agent events */
export interface BingoAgentEvent {
  kind: "tts_start" | "tts_audio" | "tts_end" | "thinking" | "reply" | "tool_call" | "emotion" | "custom";
  emotion?: BingoExpressionName;
  state?: BingoStateName;
  motion?: BingoMotionName;
  mouthOpen?: number;
  mouthSmile?: number;
  text?: string;
}

export interface BingoAPI {
  setState(state: BingoStateName): void;
  getState(): BingoStateName;
  playMotion(motion: BingoMotionName): void;
  setExpression(expression: BingoExpressionName): void;
  getExpression(): BingoExpressionName;
  lookAt(x: number, y: number): void;
  clearLookAt(): void;
  setParameter(name: BingoParameterName, value: number, weight?: number): void;
  clearParameterOverride(name?: BingoParameterName): void;
  getParameters(): Readonly<BingoParameters>;
  setLipSync(openness: number, smile?: number): void;
  dispatchAgentEvent(event: BingoAgentEvent): void;
  onEvent(cb: (ev: BingoEvent) => void): () => void;
}

/** Bingo 在与猫咪推搡交接帧中的渲染状态 */
export interface PushBingoState {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
  tilt: number;
  alpha: number;
  params: BingoParameters;
  pawTargetWorld?: { x: number; y: number };
  pawWeight: number;
  passMode: "all" | "split";
  working: number;
}
