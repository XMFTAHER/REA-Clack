// 通用宠物包清单（PetManifestV1）、打包格式（ReapetBundleV1）与路径/ID 安全校验契约

export const PET_ID_REGEX = /^[a-z0-9][a-z0-9_-]{1,47}$/;
export const SAFE_RELATIVE_PATH_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/;

export const MAX_RELATIVE_PATH_LENGTH = 256;
export const MAX_BUNDLE_FILES = 64;
export const MAX_BUNDLE_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB per file
export const MAX_BUNDLE_TOTAL_BYTES = 25 * 1024 * 1024; // 25 MiB decoded total

export const BUILTIN_PET_IDS = ["bingo", "pig", "black", "siamese"] as const;
export type BuiltinPetId = (typeof BUILTIN_PET_IDS)[number];

/** 校验宠物 ID（2..48 字符，小写字母/数字开头，仅允许小写字母、数字、下划线与连字符） */
export function isValidPetId(id: unknown): id is string {
  return typeof id === "string" && PET_ID_REGEX.test(id);
}

/** 是否为内置宠物 ID */
export function isBuiltinPetId(id: string): id is BuiltinPetId {
  return (BUILTIN_PET_IDS as readonly string[]).includes(id);
}

/** 校验相对路径安全性（长度 <= 256，拒绝绝对路径、盘符、空字节、反斜杠、父目录穿越与非法字符） */
export function isSafeRelativePath(rel: unknown): rel is string {
  if (typeof rel !== "string" || rel.length === 0 || rel.length > MAX_RELATIVE_PATH_LENGTH) {
    return false;
  }
  if (rel.startsWith("/") || rel.startsWith("\\")) return false;
  if (rel.includes("..") || rel.includes("\\") || rel.includes("\0") || rel.includes(":")) {
    return false;
  }
  if (!SAFE_RELATIVE_PATH_REGEX.test(rel)) return false;
  if (rel.endsWith("/") || rel.includes("//")) return false;
  const segments = rel.split("/");
  return !segments.some((seg) => seg === "" || seg === "." || seg === "..");
}

export type PetRendererKind = "mesh-rig" | "procedural-cat";
export type MouthMode = "continuous" | "discrete" | "none";
export type TypingFallbackMode = "bounce" | "nod" | "ear-twitch" | "none";
export type HandoverStyle = "cat-duel" | "push-squish" | "hop-slide";

export interface MeshRigAssetsSpec {
  rig: string;
  atlas: string;
  atlasImage: string;
  animations: string;
  walkingMeta?: string;
  walkingFrames?: string[];
}

export interface ProceduralCatAssetsSpec {
  palette: string;
  duelVoice?: string;
}

export interface StageAlignmentSpec {
  sourceSize: { w: number; h: number };
  groundAnchor: { x: number; y: number };
  targetWorldHeight?: number;
  assetToWorld?: number;
  worldAnchor?: { x: number; y: number };
  renderMargin?: number;
  providesOwnShadow?: boolean;
}

export interface PetCapabilities {
  pawIK?: boolean;
  gazeTracking: boolean;
  mouthMode: MouthMode;
  lipSync: boolean;
  dragPhysics: boolean;
  clickReactions: boolean;
  wireframeDebug: boolean;
  walkingSprite?: boolean;
  states: string[];
  expressions: string[];
  motions: string[];
}

export interface HitZoneSpec {
  id: string;
  bone?: string;
  offset?: { x: number; y: number };
  rx: number;
  ry: number;
  /** "asset"（默认，按 assetToWorld 换算）或 "world" */
  space?: "asset" | "world";
  action?: string;
  onClickMotion?: string;
  label?: string;
}

export interface PetInteractionsSpec {
  hitZones: HitZoneSpec[];
  onDoubleClick?: string;
  typingFallback?: TypingFallbackMode;
  pettingResponse?: {
    param?: string;
    value?: number;
    weight?: number;
  };
}

export interface PetHandoverSpec {
  style: HandoverStyle;
  duelGroup?: string;
  voiceAudio?: string;
}

export interface PetManifestV1 {
  schemaVersion: 1;
  id: string;
  name: string;
  subtitle?: string;
  author?: string;
  version?: string;
  rendererKind: PetRendererKind;
  avatar?: string;
  assets: MeshRigAssetsSpec | ProceduralCatAssetsSpec;
  stageAlignment: StageAlignmentSpec;
  capabilities: PetCapabilities;
  interactions: PetInteractionsSpec;
  handover: PetHandoverSpec;
}

export interface PetPackSummary {
  id: string;
  name: string;
  subtitle?: string;
  rendererKind: PetRendererKind;
  builtin: boolean;
  avatarDataUrl?: string;
  manifest: PetManifestV1;
}

export interface ReapetBundleFileEntry {
  encoding: "utf8" | "base64";
  mime: string;
  content: string;
}

export interface ReapetBundleV1 {
  format: "reapet-bundle/v1";
  exportedAt: string;
  manifest: PetManifestV1;
  files: Record<string, ReapetBundleFileEntry>;
}

/** 类型守卫:判断资源清单是否为 mesh-rig 资源描述 */
export function isMeshRigAssets(
  assets: MeshRigAssetsSpec | ProceduralCatAssetsSpec,
): assets is MeshRigAssetsSpec {
  return "rig" in assets && "atlas" in assets && "animations" in assets;
}

/** 类型守卫:判断资源清单是否为 procedural-cat 资源描述 */
export function isProceduralCatAssets(
  assets: MeshRigAssetsSpec | ProceduralCatAssetsSpec,
): assets is ProceduralCatAssetsSpec {
  return "palette" in assets;
}
