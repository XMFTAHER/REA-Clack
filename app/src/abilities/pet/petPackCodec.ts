import {
  MAX_BUNDLE_FILE_BYTES,
  MAX_BUNDLE_FILES,
  MAX_BUNDLE_TOTAL_BYTES,
  isSafeRelativePath,
  isValidPetId,
  type PetManifestV1,
  type ReapetBundleV1,
} from "../../types/petManifest";
import type { AssetResolver } from "./meshRigActor";

export type BundleValidationResult =
  | { ok: true; manifest: PetManifestV1; decodedFiles: Map<string, Uint8Array> }
  | { ok: false; error: string };

const utf8Encoder = new TextEncoder();
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

// 10 MiB raw binary -> max ~13.98 MiB base64 (with whitespace slack)
const MAX_BASE64_STRING_LENGTH = Math.ceil(MAX_BUNDLE_FILE_BYTES / 3) * 4 + 1024 * 64;
const VALID_HANDOVER_STYLES = new Set(["cat-duel", "push-squish", "hop-slide"]);
const VALID_MOUTH_MODES = new Set(["continuous", "discrete", "none"]);

export function decodeBase64ToBytes(b64: string): Uint8Array {
  if (b64.length > MAX_BASE64_STRING_LENGTH * 2) {
    throw new Error("Base64 载荷过大，超过单文件体积上限");
  }
  const cleaned = b64.replace(/\s+/g, "");
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new Error("非法的 Base64 编码内容");
  }
  const pad = cleaned.endsWith("==") ? 2 : cleaned.endsWith("=") ? 1 : 0;
  const estimatedBytes = Math.floor((cleaned.length * 3) / 4) - pad;
  if (estimatedBytes > MAX_BUNDLE_FILE_BYTES) {
    throw new Error("单个文件超过 10 MiB 限制");
  }

  if (typeof atob === "function") {
    const bin = atob(cleaned);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  const maybeBuffer = (globalThis as unknown as {
    Buffer?: { from(input: string, enc: string): Uint8Array };
  }).Buffer;
  if (maybeBuffer) {
    return new Uint8Array(maybeBuffer.from(cleaned, "base64"));
  }
  throw new Error("Base64 decoding is unavailable in this environment");
}

export function encodeBytesToBase64(bytes: Uint8Array): string {
  const maybeBuffer = (globalThis as unknown as {
    Buffer?: { from(input: Uint8Array): { toString(enc: string): string } };
  }).Buffer;
  if (maybeBuffer) {
    return maybeBuffer.from(bytes).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]!);
  }
  return btoa(bin);
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v);
}

function isFiniteNumberArray(v: unknown): v is number[] {
  return Array.isArray(v) && v.every((item) => isFiniteNumber(item));
}

function isFiniteNumberRecord(v: unknown): v is Record<string, number> {
  if (!isPlainRecord(v)) return false;
  return Object.values(v).every((item) => isFiniteNumber(item));
}

const VALID_EXPRESSION_BLENDS = new Set(["overwrite", "add", "multiply"]);

function isValidExpressionRecord(v: unknown): boolean {
  if (!isPlainRecord(v)) return false;
  return Object.values(v).every((item) => {
    if (isFiniteNumber(item)) return true;
    if (!isPlainRecord(item) || !isFiniteNumber(item.value)) return false;
    return item.blend === undefined || (typeof item.blend === "string" && VALID_EXPRESSION_BLENDS.has(item.blend));
  });
}

function isValidMeshWeights(v: unknown): boolean {
  if (!Array.isArray(v)) return false;
  for (const vertexWeights of v) {
    if (!Array.isArray(vertexWeights)) return false;
    for (const pair of vertexWeights) {
      if (
        !Array.isArray(pair) ||
        pair.length !== 2 ||
        typeof pair[0] !== "string" ||
        pair[0].trim().length === 0 ||
        !isFiniteNumber(pair[1])
      ) {
        return false;
      }
    }
  }
  return true;
}

function parseDecodedJson(decodedFiles: Map<string, Uint8Array>, relPath: string): unknown {
  const bytes = decodedFiles.get(relPath);
  if (!bytes) throw new Error(`缺少文件: ${relPath}`);
  const text = utf8Decoder.decode(bytes);
  return JSON.parse(text) as unknown;
}

function isNormalizedNumberArray(v: unknown): v is number[] {
  return Array.isArray(v) && v.every((item) => isFiniteNumber(item) && item >= 0 && item <= 1);
}

function isBoundedCoord(v: unknown, min: number, max: number): v is number {
  return isFiniteNumber(v) && v >= min && v <= max;
}

function validateManifestFields(manifest: PetManifestV1): string | null {
  if (!isPlainRecord(manifest.stageAlignment)) {
    return "manifest 缺少 stageAlignment";
  }
  const sa = manifest.stageAlignment;
  if (
    !isPlainRecord(sa.sourceSize) ||
    !isFiniteNumber(sa.sourceSize.w) ||
    sa.sourceSize.w <= 0 ||
    sa.sourceSize.w > 16384 ||
    !isFiniteNumber(sa.sourceSize.h) ||
    sa.sourceSize.h <= 0 ||
    sa.sourceSize.h > 16384
  ) {
    return "manifest.stageAlignment.sourceSize 无效";
  }
  if (
    !isPlainRecord(sa.groundAnchor) ||
    !isBoundedCoord(sa.groundAnchor.x, -100000, 100000) ||
    !isBoundedCoord(sa.groundAnchor.y, -100000, 100000)
  ) {
    return "manifest.stageAlignment.groundAnchor 无效";
  }
  if (sa.worldAnchor !== undefined) {
    if (
      !isPlainRecord(sa.worldAnchor) ||
      !isBoundedCoord(sa.worldAnchor.x, -100000, 100000) ||
      !isBoundedCoord(sa.worldAnchor.y, -100000, 100000)
    ) {
      return "manifest.stageAlignment.worldAnchor 无效";
    }
  }
  if (
    sa.targetWorldHeight !== undefined &&
    (!isFiniteNumber(sa.targetWorldHeight) || sa.targetWorldHeight <= 0 || sa.targetWorldHeight > 10000)
  ) {
    return "manifest.stageAlignment.targetWorldHeight 超出范围";
  }
  if (
    sa.assetToWorld !== undefined &&
    (!isFiniteNumber(sa.assetToWorld) || sa.assetToWorld <= 0 || sa.assetToWorld > 100)
  ) {
    return "manifest.stageAlignment.assetToWorld 超出范围";
  }
  if (
    sa.renderMargin !== undefined &&
    (!isFiniteNumber(sa.renderMargin) || sa.renderMargin < 0 || sa.renderMargin > 4096)
  ) {
    return "manifest.stageAlignment.renderMargin 超出范围";
  }

  if (!isPlainRecord(manifest.capabilities)) {
    return "manifest 缺少 capabilities";
  }
  const cap = manifest.capabilities;
  if (!VALID_MOUTH_MODES.has(String(cap.mouthMode))) {
    return `非法的 capabilities.mouthMode: ${String(cap.mouthMode)}`;
  }
  if (
    !Array.isArray(cap.states) ||
    !Array.isArray(cap.expressions) ||
    !Array.isArray(cap.motions)
  ) {
    return "manifest.capabilities 缺少 states/expressions/motions 数组";
  }

  if (!isPlainRecord(manifest.interactions) || !Array.isArray(manifest.interactions.hitZones)) {
    return "manifest 缺少有效的 interactions.hitZones";
  }
  if (
    !isPlainRecord(manifest.handover) ||
    !VALID_HANDOVER_STYLES.has(String(manifest.handover.style))
  ) {
    return "manifest 缺少有效的 handover.style";
  }
  return null;
}

function validateAssetJsonStructures(
  manifest: PetManifestV1,
  decodedFiles: Map<string, Uint8Array>,
): string | null {
  if (manifest.rendererKind === "mesh-rig") {
    const a = manifest.assets as {
      rig: string;
      atlas: string;
      animations: string;
      walkingMeta?: string;
    };
    try {
      const rig = parseDecodedJson(decodedFiles, a.rig);
      if (!isPlainRecord(rig) || !Array.isArray(rig.bones) || !Array.isArray(rig.slots)) {
        return `${a.rig} 缺少有效的 bones 或 slots 数组`;
      }
      for (let i = 0; i < rig.bones.length; i++) {
        const b = rig.bones[i];
        if (
          !isPlainRecord(b) ||
          typeof b.name !== "string" ||
          b.name.trim().length === 0 ||
          typeof b.x !== "number" ||
          !Number.isFinite(b.x) ||
          typeof b.y !== "number" ||
          !Number.isFinite(b.y)
        ) {
          return `${a.rig} 第 ${i} 个 bone 条目格式无效`;
        }
      }
      for (let i = 0; i < rig.slots.length; i++) {
        const s = rig.slots[i];
        if (
          !isPlainRecord(s) ||
          typeof s.name !== "string" ||
          s.name.trim().length === 0 ||
          typeof s.frame !== "string" ||
          s.frame.trim().length === 0 ||
          typeof s.bone !== "string" ||
          s.bone.trim().length === 0 ||
          !isPlainRecord(s.mesh) ||
          !isFiniteNumberArray(s.mesh.vertices) ||
          s.mesh.vertices.length < 6 ||
          s.mesh.vertices.length % 2 !== 0 ||
          !isFiniteNumberArray(s.mesh.uvs) ||
          s.mesh.uvs.length !== s.mesh.vertices.length ||
          !isNormalizedNumberArray(s.mesh.normalized) ||
          s.mesh.normalized.length !== s.mesh.vertices.length ||
          !isFiniteNumberArray(s.mesh.indices) ||
          s.mesh.indices.length < 3 ||
          !isValidMeshWeights(s.mesh.weights)
        ) {
          return `${a.rig} 第 ${i} 个 slot 条目格式无效`;
        }
      }
      if (rig.signalMap !== undefined) {
        if (!Array.isArray(rig.signalMap)) {
          return `${a.rig} signalMap 必须为数组`;
        }
        for (let i = 0; i < rig.signalMap.length; i++) {
          const rule = rig.signalMap[i];
          if (
            !isPlainRecord(rule) ||
            typeof rule.signal !== "string" ||
            rule.signal.trim().length === 0 ||
            typeof rule.param !== "string" ||
            rule.param.trim().length === 0 ||
            !isFiniteNumber(rule.scale)
          ) {
            return `${a.rig} signalMap[${i}] 条目格式无效`;
          }
        }
      }
      if (rig.boneBindings !== undefined) {
        if (!isPlainRecord(rig.boneBindings)) {
          return `${a.rig} boneBindings 必须为对象`;
        }
        for (const [boneName, list] of Object.entries(rig.boneBindings)) {
          if (!Array.isArray(list)) {
            return `${a.rig} boneBindings['${boneName}'] 必须为数组`;
          }
          for (let i = 0; i < list.length; i++) {
            const rule = list[i];
            if (
              !isPlainRecord(rule) ||
              typeof rule.param !== "string" ||
              rule.param.trim().length === 0 ||
              typeof rule.axis !== "string" ||
              rule.axis.trim().length === 0 ||
              !isFiniteNumber(rule.scale)
            ) {
              return `${a.rig} boneBindings['${boneName}'][${i}] 条目格式无效`;
            }
          }
        }
      }
      if (rig.physicsChains !== undefined) {
        if (!Array.isArray(rig.physicsChains)) {
          return `${a.rig} physicsChains 必须为数组`;
        }
        for (let i = 0; i < rig.physicsChains.length; i++) {
          const ch = rig.physicsChains[i];
          if (
            !isPlainRecord(ch) ||
            typeof ch.id !== "string" ||
            ch.id.trim().length === 0 ||
            typeof ch.param !== "string" ||
            ch.param.trim().length === 0 ||
            !isFiniteNumber(ch.omega) ||
            !isFiniteNumber(ch.zeta) ||
            !isFiniteNumber(ch.clampAmp) ||
            !Array.isArray(ch.inputs)
          ) {
            return `${a.rig} physicsChains[${i}] 条目格式无效`;
          }
          for (let j = 0; j < ch.inputs.length; j++) {
            const inp = ch.inputs[j];
            if (!isPlainRecord(inp)) {
              return `${a.rig} physicsChains[${i}].inputs[${j}] 必须为对象`;
            }
          }
        }
      }
      const atlas = parseDecodedJson(decodedFiles, a.atlas);
      if (!isPlainRecord(atlas) || !isPlainRecord(atlas.frames)) {
        return `${a.atlas} 缺少有效的 frames 对象`;
      }
      for (const [k, v] of Object.entries(atlas.frames)) {
        if (!isPlainRecord(v)) {
          return `${a.atlas} frame '${k}' 必须为对象`;
        }
      }
      const anims = parseDecodedJson(decodedFiles, a.animations);
      if (
        !isPlainRecord(anims) ||
        !isPlainRecord(anims.states) ||
        !isPlainRecord(anims.parameters)
      ) {
        return `${a.animations} 缺少有效的 states 或 parameters 对象`;
      }
      for (const [k, v] of Object.entries(anims.states)) {
        if (!isPlainRecord(v)) {
          return `${a.animations} state '${k}' 必须为对象`;
        }
        if (v.base !== undefined && !isFiniteNumberRecord(v.base)) {
          return `${a.animations} state '${k}'.base 必须为有限数值映射`;
        }
        if (!isPlainRecord(v.tracks)) {
          return `${a.animations} state '${k}'.tracks 必须为对象`;
        }
        for (const [paramName, keyframes] of Object.entries(v.tracks)) {
          if (!Array.isArray(keyframes)) {
            return `${a.animations} state '${k}'.tracks['${paramName}'] 必须为数组`;
          }
          for (let ki = 0; ki < keyframes.length; ki++) {
            const kf = keyframes[ki];
            if (!isPlainRecord(kf) || !isFiniteNumber(kf.t) || !isFiniteNumber(kf.v)) {
              return `${a.animations} state '${k}'.tracks['${paramName}'][${ki}] 关键帧无效`;
            }
          }
        }
      }
      if (anims.expressions !== undefined) {
        if (!isPlainRecord(anims.expressions)) {
          return `${a.animations} expressions 必须为对象`;
        }
        for (const [k, v] of Object.entries(anims.expressions)) {
          if (!isValidExpressionRecord(v)) {
            return `${a.animations} expression '${k}' 条目格式无效`;
          }
        }
      }
      for (const [k, v] of Object.entries(anims.parameters)) {
        if (!isPlainRecord(v)) {
          return `${a.animations} parameter '${k}' 必须为对象`;
        }
      }
      if (a.walkingMeta) {
        const walk = parseDecodedJson(decodedFiles, a.walkingMeta);
        if (!isPlainRecord(walk) || !Array.isArray(walk.frames)) {
          return `${a.walkingMeta} 缺少有效的 frames 数组`;
        }
        for (let i = 0; i < walk.frames.length; i++) {
          const f = walk.frames[i];
          if (!(typeof f === "string" && f.trim().length > 0) && !isPlainRecord(f)) {
            return `${a.walkingMeta} 第 ${i} 个 frame 条目无效`;
          }
        }
      }
    } catch (err) {
      return `mesh-rig 资源 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`;
    }
  } else {
    const a = manifest.assets as { palette: string };
    try {
      const palette = parseDecodedJson(decodedFiles, a.palette);
      if (
        !isPlainRecord(palette) ||
        typeof palette.fur !== "string" ||
        typeof palette.edge !== "string" ||
        typeof palette.iris !== "string" ||
        typeof palette.whisker !== "string"
      ) {
        return `${a.palette} 缺少必需色板字段 (fur/edge/iris/whisker)`;
      }
    } catch (err) {
      return `procedural-cat 色板 JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return null;
}

/** 校验 `ReapetBundleV1` 格式、ID、路径安全性、必需资源、JSON 结构与解码体积上限 */
export function validateReapetBundle(raw: unknown): BundleValidationResult {
  if (!isPlainRecord(raw)) {
    return { ok: false, error: "无效的宠物包：顶层必须是 JSON 对象" };
  }
  const bundle = raw as Partial<ReapetBundleV1>;
  if (bundle.format !== "reapet-bundle/v1") {
    return { ok: false, error: `不支持的宠物包格式: ${String(bundle.format)}` };
  }

  const manifest = bundle.manifest;
  if (!isPlainRecord(manifest)) {
    return { ok: false, error: "缺少 manifest 清单" };
  }
  if (manifest.schemaVersion !== 1) {
    return { ok: false, error: `不支持的 manifest schemaVersion: ${String(manifest.schemaVersion)}` };
  }
  if (!isValidPetId(manifest.id)) {
    return { ok: false, error: `非法的宠物 ID: ${String(manifest.id)}` };
  }
  if (typeof manifest.name !== "string" || manifest.name.trim().length === 0) {
    return { ok: false, error: "manifest.name 不能为空" };
  }
  if (manifest.rendererKind !== "mesh-rig" && manifest.rendererKind !== "procedural-cat") {
    return { ok: false, error: `不支持的 rendererKind: ${String(manifest.rendererKind)}` };
  }

  const manifestFieldErr = validateManifestFields(manifest);
  if (manifestFieldErr) {
    return { ok: false, error: manifestFieldErr };
  }

  if (!isPlainRecord(bundle.files)) {
    return { ok: false, error: "缺少 files 资源映射" };
  }

  const entries = Object.entries(bundle.files);
  if (entries.length === 0) {
    return { ok: false, error: "宠物包不包含任何资源文件" };
  }

  // 计入落盘生成的 pet.manifest.json（校验序列化与显式文件条目均 <= 10 MiB，且按较大者计入 25 MiB 总上限）
  const serializedManifestBytes = utf8Encoder.encode(JSON.stringify(manifest)).byteLength;
  if (serializedManifestBytes > MAX_BUNDLE_FILE_BYTES) {
    return { ok: false, error: "manifest 体积超过 10 MiB 限制" };
  }
  const hasExplicitManifestFile = Object.prototype.hasOwnProperty.call(
    bundle.files,
    "pet.manifest.json",
  );
  const effectiveFileCount = entries.length + (hasExplicitManifestFile ? 0 : 1);
  if (effectiveFileCount > MAX_BUNDLE_FILES) {
    return { ok: false, error: `文件数量超限（含 pet.manifest.json 最多 ${MAX_BUNDLE_FILES} 个）` };
  }

  const decodedFiles = new Map<string, Uint8Array>();
  const lowerPaths = new Set<string>(hasExplicitManifestFile ? [] : ["pet.manifest.json"]);
  let totalBytes = hasExplicitManifestFile ? 0 : serializedManifestBytes;
  if (totalBytes > MAX_BUNDLE_TOTAL_BYTES) {
    return { ok: false, error: "宠物包总解压体积超过 25 MiB 限制" };
  }

  for (const [relPath, entry] of entries) {
    if (!isSafeRelativePath(relPath)) {
      return { ok: false, error: `检测到非法文件路径: ${relPath}` };
    }
    const lower = relPath.toLowerCase();
    if (lowerPaths.has(lower)) {
      return { ok: false, error: `检测到大小写冲突的文件路径: ${relPath}` };
    }
    lowerPaths.add(lower);
    if (!isPlainRecord(entry)) {
      return { ok: false, error: `文件条目无效: ${relPath}` };
    }
    if (entry.encoding !== "utf8" && entry.encoding !== "base64") {
      return { ok: false, error: `不支持的编码类型 (${relPath}): ${String(entry.encoding)}` };
    }
    if (typeof entry.content !== "string") {
      return { ok: false, error: `文件内容必须为字符串: ${relPath}` };
    }

    // 在真正解码/分配字节数组前预检字符串上界
    if (entry.encoding === "utf8") {
      if (entry.content.length > MAX_BUNDLE_FILE_BYTES) {
        return { ok: false, error: `单个文件超过 10 MiB 限制: ${relPath}` };
      }
    } else if (entry.content.length > MAX_BASE64_STRING_LENGTH * 2) {
      return { ok: false, error: `单个文件超过 10 MiB 限制: ${relPath}` };
    }

    let bytes: Uint8Array;
    try {
      bytes =
        entry.encoding === "utf8"
          ? utf8Encoder.encode(entry.content)
          : decodeBase64ToBytes(entry.content);
    } catch (err) {
      return {
        ok: false,
        error: `解码文件失败 (${relPath}): ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (bytes.byteLength > MAX_BUNDLE_FILE_BYTES) {
      return { ok: false, error: `单个文件超过 10 MiB 限制: ${relPath}` };
    }
    totalBytes +=
      relPath === "pet.manifest.json"
        ? Math.max(serializedManifestBytes, bytes.byteLength)
        : bytes.byteLength;
    if (totalBytes > MAX_BUNDLE_TOTAL_BYTES) {
      return { ok: false, error: "宠物包总解压体积超过 25 MiB 限制" };
    }
    decodedFiles.set(relPath, bytes);
  }

  const requiredPaths: string[] = [];
  if (manifest.rendererKind === "mesh-rig") {
    const a = manifest.assets as {
      rig?: string;
      atlas?: string;
      atlasImage?: string;
      animations?: string;
      walkingMeta?: string;
      walkingFrames?: string[];
    };
    if (!a.rig || !a.atlas || !a.atlasImage || !a.animations) {
      return { ok: false, error: "mesh-rig 缺少必需资源路径 (rig/atlas/atlasImage/animations)" };
    }
    requiredPaths.push(a.rig, a.atlas, a.atlasImage, a.animations);
    if (a.walkingMeta) requiredPaths.push(a.walkingMeta);
    if (Array.isArray(a.walkingFrames)) requiredPaths.push(...a.walkingFrames);
  } else {
    const a = manifest.assets as { palette?: string };
    if (!a.palette) {
      return { ok: false, error: "procedural-cat 缺少 palette 资源路径" };
    }
    requiredPaths.push(a.palette);
  }
  if (manifest.avatar) requiredPaths.push(manifest.avatar);

  for (const reqPath of requiredPaths) {
    if (!isSafeRelativePath(reqPath)) {
      return { ok: false, error: `manifest 引用了非法路径: ${reqPath}` };
    }
    if (!decodedFiles.has(reqPath)) {
      return { ok: false, error: `宠物包缺少 manifest 声明的文件: ${reqPath}` };
    }
  }

  const assetJsonErr = validateAssetJsonStructures(manifest, decodedFiles);
  if (assetJsonErr) {
    return { ok: false, error: assetJsonErr };
  }

  return { ok: true, manifest, decodedFiles };
}

export interface BundleObjectUrlSet {
  resolveUrl: AssetResolver;
  avatarDataUrl?: string;
  revoke: () => void;
}

/**
 * 将 `ReapetBundleV1` 中的文件映射为浏览器 Blob ObjectURL（无 Blob/createObjectURL 时回退 data: URL），
 * 并提供集中释放句柄 `revoke()` 以防内存泄漏。
 */
export function bundleToObjectUrls(bundle: ReapetBundleV1): BundleObjectUrlSet {
  const urlMap = new Map<string, string>();
  const objectUrlsToRevoke: string[] = [];
  const canCreateObjectUrl =
    typeof URL !== "undefined" &&
    typeof URL.createObjectURL === "function" &&
    typeof Blob !== "undefined";

  for (const [relPath, entry] of Object.entries(bundle.files)) {
    if (!isSafeRelativePath(relPath)) continue;
    const mime = entry.mime || "application/octet-stream";

    if (canCreateObjectUrl) {
      const bytes =
        entry.encoding === "utf8"
          ? utf8Encoder.encode(entry.content)
          : decodeBase64ToBytes(entry.content);
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy.buffer], { type: mime });
      const objUrl = URL.createObjectURL(blob);
      urlMap.set(relPath, objUrl);
      objectUrlsToRevoke.push(objUrl);
    } else {
      const dataUrl =
        entry.encoding === "base64"
          ? `data:${mime};base64,${entry.content}`
          : `data:${mime};charset=utf-8,${encodeURIComponent(entry.content)}`;
      urlMap.set(relPath, dataUrl);
    }
  }

  let avatarDataUrl: string | undefined;
  const avatarPath = bundle.manifest.avatar;
  if (avatarPath && bundle.files[avatarPath]) {
    const av = bundle.files[avatarPath]!;
    avatarDataUrl =
      av.encoding === "base64"
        ? `data:${av.mime || "image/png"};base64,${av.content}`
        : `data:${av.mime || "image/svg+xml"};charset=utf-8,${encodeURIComponent(av.content)}`;
  }

  return {
    resolveUrl: (relPath: string) => urlMap.get(relPath) ?? relPath,
    ...(avatarDataUrl ? { avatarDataUrl } : {}),
    revoke: () => {
      if (typeof URL !== "undefined" && typeof URL.revokeObjectURL === "function") {
        for (const u of objectUrlsToRevoke) {
          URL.revokeObjectURL(u);
        }
      }
      objectUrlsToRevoke.length = 0;
      urlMap.clear();
    },
  };
}
