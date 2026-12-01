#!/usr/bin/env node
/**
 * REA-Clack Universal Pet Pack CLI (.reapet bundle v1)
 *
 * Usage:
 *   node app/tools/pack_pet.mjs validate <dir-or-.reapet>
 *   node app/tools/pack_pet.mjs pack <pet-dir> <out.reapet>
 *   node app/tools/pack_pet.mjs unpack <in.reapet> <out-dir>
 */

import fs from "node:fs";
import path from "node:path";

const FORMAT_ID = "reapet-bundle/v1";
const PET_ID_REGEX = /^[a-z0-9][a-z0-9_-]{1,47}$/;
const SAFE_REL_PATH_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/;
const MAX_REL_PATH_LEN = 256;
const MAX_FILES = 64;
const MAX_FILE_BYTES = 10 * 1024 * 1024; // 10 MiB
const MAX_TOTAL_BYTES = 25 * 1024 * 1024; // 25 MiB
const MAX_RAW_BUNDLE_BYTES = 40 * 1024 * 1024; // 40 MiB raw .reapet JSON cap

const MIME_BY_EXT = {
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".wav": "audio/wav",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".txt": "text/plain",
  ".md": "text/markdown",
};

const TEXT_EXTS = new Set([".json", ".svg", ".txt", ".md"]);

export function isValidPetId(id) {
  return typeof id === "string" && PET_ID_REGEX.test(id);
}

export function isSafeRelativePath(rel) {
  if (typeof rel !== "string" || rel.length === 0 || rel.length > MAX_REL_PATH_LEN) return false;
  if (rel.startsWith("/") || rel.startsWith("\\") || rel.endsWith("/")) return false;
  if (rel.includes("..") || rel.includes("\\") || rel.includes("\0") || rel.includes(":")) return false;
  if (rel.includes("//")) return false;
  if (!SAFE_REL_PATH_REGEX.test(rel)) return false;
  const segments = rel.split("/");
  return segments.every((seg) => seg.length > 0 && seg !== "." && seg !== "..");
}

function getMime(relPath) {
  const ext = path.extname(relPath).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

function isTextFile(relPath) {
  return TEXT_EXTS.has(path.extname(relPath).toLowerCase());
}

function countNonWhitespaceChars(str) {
  let count = 0;
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code !== 32 && code !== 9 && code !== 10 && code !== 13 && code !== 12 && code !== 11) {
      count++;
    }
  }
  return count;
}

function validateBase64Strict(content) {
  if (typeof content !== "string") {
    throw new Error("Base64 content must be a string");
  }
  // Check raw/estimated decoded size BEFORE allocating cleaned string or decoded Buffer
  if ((content.length / 4) * 3 > MAX_FILE_BYTES + 4096) {
    const nonWs = countNonWhitespaceChars(content);
    if (Math.floor((nonWs + 3) / 4) * 3 > MAX_FILE_BYTES + 3) {
      throw new Error(`Decoded base64 exceeds 10 MiB limit`);
    }
  }
  const cleaned = content.replace(/\s+/g, "");
  if (cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned)) {
    throw new Error("Invalid base64 encoding");
  }
  return Buffer.from(cleaned, "base64");
}

function assertFiniteNum(val, label, errors) {
  if (typeof val !== "number" || !Number.isFinite(val)) {
    errors.push(`${label} must be a finite number`);
  }
}

export function validateManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
    return { errors: ["manifest must be a JSON object"], requiredAssets: [] };
  }

  if (manifest.schemaVersion !== 1) {
    errors.push(`schemaVersion must be 1 (got ${JSON.stringify(manifest.schemaVersion)})`);
  }
  if (!isValidPetId(manifest.id)) {
    errors.push(`Invalid pet id ${JSON.stringify(manifest.id)}: must match ${PET_ID_REGEX}`);
  }
  if (typeof manifest.name !== "string" || manifest.name.trim().length === 0) {
    errors.push("manifest.name must be a non-empty string");
  }
  if (manifest.rendererKind !== "mesh-rig" && manifest.rendererKind !== "procedural-cat") {
    errors.push(`Invalid rendererKind ${JSON.stringify(manifest.rendererKind)}: expected "mesh-rig" or "procedural-cat"`);
  }

  // stageAlignment
  const sa = manifest.stageAlignment;
  if (!sa || typeof sa !== "object") {
    errors.push("manifest.stageAlignment is required");
  } else {
    if (!sa.sourceSize || typeof sa.sourceSize !== "object") {
      errors.push("stageAlignment.sourceSize is required");
    } else {
      assertFiniteNum(sa.sourceSize.w, "stageAlignment.sourceSize.w", errors);
      assertFiniteNum(sa.sourceSize.h, "stageAlignment.sourceSize.h", errors);
      if (sa.sourceSize.w <= 0 || sa.sourceSize.w > 16384 || sa.sourceSize.h <= 0 || sa.sourceSize.h > 16384) {
        errors.push("stageAlignment.sourceSize.w and h must be in (0, 16384]");
      }
    }
    if (!sa.groundAnchor || typeof sa.groundAnchor !== "object") {
      errors.push("stageAlignment.groundAnchor is required");
    } else {
      assertFiniteNum(sa.groundAnchor.x, "stageAlignment.groundAnchor.x", errors);
      assertFiniteNum(sa.groundAnchor.y, "stageAlignment.groundAnchor.y", errors);
      if (Math.abs(sa.groundAnchor.x) > 100000 || Math.abs(sa.groundAnchor.y) > 100000) {
        errors.push("stageAlignment.groundAnchor coordinates must be in [-100000, 100000]");
      }
    }
    if (sa.worldAnchor !== undefined) {
      if (!sa.worldAnchor || typeof sa.worldAnchor !== "object") {
        errors.push("stageAlignment.worldAnchor must be an object");
      } else {
        assertFiniteNum(sa.worldAnchor.x, "stageAlignment.worldAnchor.x", errors);
        assertFiniteNum(sa.worldAnchor.y, "stageAlignment.worldAnchor.y", errors);
        if (Math.abs(sa.worldAnchor.x) > 100000 || Math.abs(sa.worldAnchor.y) > 100000) {
          errors.push("stageAlignment.worldAnchor coordinates must be in [-100000, 100000]");
        }
      }
    }
    if (sa.targetWorldHeight !== undefined) {
      assertFiniteNum(sa.targetWorldHeight, "stageAlignment.targetWorldHeight", errors);
      if (sa.targetWorldHeight <= 0 || sa.targetWorldHeight > 10000) {
        errors.push("stageAlignment.targetWorldHeight must be in (0, 10000]");
      }
    }
    if (sa.assetToWorld !== undefined) {
      assertFiniteNum(sa.assetToWorld, "stageAlignment.assetToWorld", errors);
      if (sa.assetToWorld <= 0 || sa.assetToWorld > 100) {
        errors.push("stageAlignment.assetToWorld must be in (0, 100]");
      }
    }
    if (sa.renderMargin !== undefined) {
      assertFiniteNum(sa.renderMargin, "stageAlignment.renderMargin", errors);
      if (sa.renderMargin < 0 || sa.renderMargin > 4096) {
        errors.push("stageAlignment.renderMargin must be in [0, 4096]");
      }
    }
  }

  // capabilities
  if (!manifest.capabilities || typeof manifest.capabilities !== "object") {
    errors.push("manifest.capabilities is required");
  } else {
    if (typeof manifest.capabilities.gazeTracking !== "boolean") {
      errors.push("capabilities.gazeTracking must be boolean");
    }
    if (!["continuous", "discrete", "none"].includes(manifest.capabilities.mouthMode)) {
      errors.push("capabilities.mouthMode must be continuous | discrete | none");
    }
    if (!Array.isArray(manifest.capabilities.states)) {
      errors.push("capabilities.states must be an array");
    }
  }

  // interactions
  if (!manifest.interactions || typeof manifest.interactions !== "object" || Array.isArray(manifest.interactions)) {
    errors.push("manifest.interactions is required");
  } else if (!Array.isArray(manifest.interactions.hitZones)) {
    errors.push("interactions.hitZones must be an array");
  } else {
    manifest.interactions.hitZones.forEach((hz, idx) => {
      if (!hz || typeof hz !== "object") {
        errors.push(`interactions.hitZones[${idx}] must be an object`);
        return;
      }
      if (typeof hz.id !== "string" || hz.id.trim().length === 0) {
        errors.push(`interactions.hitZones[${idx}].id must be a non-empty string`);
      }
      assertFiniteNum(hz.rx, `interactions.hitZones[${idx}].rx`, errors);
      assertFiniteNum(hz.ry, `interactions.hitZones[${idx}].ry`, errors);
      if (hz.rx <= 0 || hz.ry <= 0) {
        errors.push(`interactions.hitZones[${idx}] rx and ry must be > 0`);
      }
    });
  }

  // handover
  if (!manifest.handover || typeof manifest.handover !== "object") {
    errors.push("manifest.handover is required");
  } else if (!["cat-duel", "push-squish", "hop-slide"].includes(manifest.handover.style)) {
    errors.push("handover.style must be cat-duel | push-squish | hop-slide");
  }

  // Required asset paths
  const requiredAssets = [];
  const checkRelAsset = (field, relPath) => {
    if (typeof relPath !== "string" || relPath.length === 0) {
      errors.push(`Missing required asset field: ${field}`);
      return;
    }
    if (!isSafeRelativePath(relPath)) {
      errors.push(`Unsafe relative asset path in ${field}: ${JSON.stringify(relPath)}`);
      return;
    }
    requiredAssets.push({ field, path: relPath });
  };

  if (manifest.avatar !== undefined) {
    if (typeof manifest.avatar !== "string" || !isSafeRelativePath(manifest.avatar)) {
      errors.push(`Unsafe manifest.avatar path: ${JSON.stringify(manifest.avatar)}`);
    } else {
      requiredAssets.push({ field: "avatar", path: manifest.avatar });
    }
  }

  const assets = manifest.assets;
  if (!assets || typeof assets !== "object") {
    errors.push("manifest.assets is required");
  } else if (manifest.rendererKind === "mesh-rig") {
    checkRelAsset("assets.rig", assets.rig);
    checkRelAsset("assets.atlas", assets.atlas);
    checkRelAsset("assets.atlasImage", assets.atlasImage);
    checkRelAsset("assets.animations", assets.animations);
    if (assets.walkingMeta !== undefined) {
      checkRelAsset("assets.walkingMeta", assets.walkingMeta);
    }
    if (assets.walkingFrames !== undefined) {
      if (!Array.isArray(assets.walkingFrames)) {
        errors.push("assets.walkingFrames must be an array");
      } else {
        assets.walkingFrames.forEach((f, idx) => checkRelAsset(`assets.walkingFrames[${idx}]`, f));
      }
    }
  } else if (manifest.rendererKind === "procedural-cat") {
    checkRelAsset("assets.palette", assets.palette);
    if (assets.duelVoice !== undefined && typeof assets.duelVoice === "string" && !assets.duelVoice.startsWith("/")) {
      checkRelAsset("assets.duelVoice", assets.duelVoice);
    }
  }

  return { errors, requiredAssets };
}

function walkDirectory(rootDir, currentDir = rootDir, out = []) {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".DS_Store") continue;
    const full = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      walkDirectory(rootDir, full, out);
    } else if (entry.isFile()) {
      const rel = path.relative(rootDir, full).split(path.sep).join("/");
      out.push({ rel, full });
    } else {
      throw new Error(`Unsupported non-regular file entry: ${full}`);
    }
  }
  return out;
}

const JSON_ASSET_FIELDS = new Set([
  "assets.rig",
  "assets.atlas",
  "assets.animations",
  "assets.walkingMeta",
  "assets.palette",
]);

function isPlainObject(val) {
  return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function lstatOrNull(targetPath) {
  try {
    return fs.lstatSync(targetPath);
  } catch (err) {
    if (err && err.code === "ENOENT") return null;
    throw err;
  }
}

function validateAssetJsonStructure(field, relPath, parsed, errors) {
  if (!isPlainObject(parsed)) {
    errors.push(`${field} (${relPath}) must be a JSON object`);
    return;
  }
  if (field === "assets.rig") {
    if (!Array.isArray(parsed.bones) || parsed.bones.length === 0) {
      errors.push(`rig (${relPath}) must contain a non-empty bones array`);
    } else {
      parsed.bones.forEach((b, idx) => {
        if (
          !isPlainObject(b) ||
          typeof b.name !== "string" ||
          b.name.trim().length === 0 ||
          typeof b.x !== "number" ||
          !Number.isFinite(b.x) ||
          typeof b.y !== "number" ||
          !Number.isFinite(b.y)
        ) {
          errors.push(`rig (${relPath}) bones[${idx}] must be an object with name, x, y`);
        }
      });
    }
    if (!Array.isArray(parsed.slots) || parsed.slots.length === 0) {
      errors.push(`rig (${relPath}) must contain a non-empty slots array`);
    } else {
      parsed.slots.forEach((s, idx) => {
        if (
          !isPlainObject(s) ||
          typeof s.name !== "string" ||
          s.name.trim().length === 0 ||
          typeof s.frame !== "string" ||
          s.frame.trim().length === 0 ||
          typeof s.bone !== "string" ||
          s.bone.trim().length === 0 ||
          !isPlainObject(s.mesh) ||
          !Array.isArray(s.mesh.vertices) ||
          !Array.isArray(s.mesh.uvs) ||
          !Array.isArray(s.mesh.normalized) ||
          !Array.isArray(s.mesh.indices) ||
          !Array.isArray(s.mesh.weights)
        ) {
          errors.push(`rig (${relPath}) slots[${idx}] must have name, frame, bone, and mesh arrays (including normalized)`);
          return;
        }
        const vLen = s.mesh.vertices.length;
        const vCount = vLen / 2;
        if (
          vLen < 6 ||
          vLen % 2 !== 0 ||
          s.mesh.uvs.length !== vLen ||
          s.mesh.normalized.length !== vLen ||
          s.mesh.indices.length < 3 ||
          s.mesh.weights.length !== vCount
        ) {
          errors.push(`rig (${relPath}) slots[${idx}].mesh array lengths are invalid`);
          return;
        }
        if (
          s.mesh.vertices.some((n) => typeof n !== "number" || !Number.isFinite(n)) ||
          s.mesh.uvs.some((n) => typeof n !== "number" || !Number.isFinite(n)) ||
          s.mesh.normalized.some((n) => typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > 1)
        ) {
          errors.push(`rig (${relPath}) slots[${idx}].mesh vertices/uvs must be finite numbers and normalized in [0, 1]`);
        }
        if (
          s.mesh.indices.some(
            (i) => typeof i !== "number" || !Number.isInteger(i) || i < 0 || i >= vCount,
          )
        ) {
          errors.push(`rig (${relPath}) slots[${idx}].mesh.indices must be valid vertex indices < ${vCount}`);
        }
        const invalidWeight = s.mesh.weights.some(
          (vWeights) =>
            !Array.isArray(vWeights) ||
            vWeights.some(
              (pair) =>
                !Array.isArray(pair) ||
                pair.length !== 2 ||
                typeof pair[0] !== "string" ||
                pair[0].trim().length === 0 ||
                typeof pair[1] !== "number" ||
                !Number.isFinite(pair[1]),
            ),
        );
        if (invalidWeight) {
          errors.push(`rig (${relPath}) slots[${idx}].mesh.weights must contain [boneName, weight] pairs`);
        }
      });
    }
    if (parsed.signalMap !== undefined) {
      if (!Array.isArray(parsed.signalMap)) {
        errors.push(`rig (${relPath}) signalMap must be an array`);
      } else {
        parsed.signalMap.forEach((rule, idx) => {
          if (
            !isPlainObject(rule) ||
            typeof rule.signal !== "string" ||
            rule.signal.trim().length === 0 ||
            typeof rule.param !== "string" ||
            rule.param.trim().length === 0 ||
            typeof rule.scale !== "number" ||
            !Number.isFinite(rule.scale)
          ) {
            errors.push(`rig (${relPath}) signalMap[${idx}] must be an object with signal, param, and finite scale`);
          }
        });
      }
    }
    if (parsed.boneBindings !== undefined) {
      if (!isPlainObject(parsed.boneBindings)) {
        errors.push(`rig (${relPath}) boneBindings must be an object`);
      } else {
        for (const [boneName, bindings] of Object.entries(parsed.boneBindings)) {
          if (!Array.isArray(bindings)) {
            errors.push(`rig (${relPath}) boneBindings["${boneName}"] must be an array`);
            continue;
          }
          bindings.forEach((b, idx) => {
            if (
              !isPlainObject(b) ||
              typeof b.param !== "string" ||
              b.param.trim().length === 0 ||
              typeof b.axis !== "string" ||
              b.axis.trim().length === 0 ||
              typeof b.scale !== "number" ||
              !Number.isFinite(b.scale)
            ) {
              errors.push(
                `rig (${relPath}) boneBindings["${boneName}"][${idx}] must be an object with param, axis, and finite scale`,
              );
            }
          });
        }
      }
    }
    if (parsed.physicsChains !== undefined) {
      if (!Array.isArray(parsed.physicsChains)) {
        errors.push(`rig (${relPath}) physicsChains must be an array`);
      } else {
        parsed.physicsChains.forEach((chain, idx) => {
          if (
            !isPlainObject(chain) ||
            typeof chain.id !== "string" ||
            chain.id.trim().length === 0 ||
            typeof chain.param !== "string" ||
            chain.param.trim().length === 0 ||
            typeof chain.omega !== "number" ||
            !Number.isFinite(chain.omega) ||
            typeof chain.zeta !== "number" ||
            !Number.isFinite(chain.zeta) ||
            typeof chain.clampAmp !== "number" ||
            !Number.isFinite(chain.clampAmp) ||
            !Array.isArray(chain.inputs) ||
            chain.inputs.some((inp) => !isPlainObject(inp))
          ) {
            errors.push(
              `rig (${relPath}) physicsChains[${idx}] must have id, param, finite omega/zeta/clampAmp, and inputs objects`,
            );
          }
        });
      }
    }
  } else if (field === "assets.atlas") {
    if (!isPlainObject(parsed.frames)) {
      errors.push(`atlas (${relPath}) must contain a frames object`);
    } else {
      for (const [frameName, frameVal] of Object.entries(parsed.frames)) {
        if (!isPlainObject(frameVal)) {
          errors.push(`atlas (${relPath}) frames["${frameName}"] must be an object`);
        }
      }
    }
  } else if (field === "assets.animations") {
    if (!isPlainObject(parsed.states)) {
      errors.push(`animations (${relPath}) must contain a states object`);
    } else {
      for (const [stateName, stateVal] of Object.entries(parsed.states)) {
        if (
          !isPlainObject(stateVal) ||
          typeof stateVal.duration !== "number" ||
          !Number.isFinite(stateVal.duration) ||
          !isPlainObject(stateVal.tracks)
        ) {
          errors.push(`animations (${relPath}) states["${stateName}"] must be an object with duration and tracks`);
          continue;
        }
        if (stateVal.base !== undefined) {
          if (!isPlainObject(stateVal.base)) {
            errors.push(`animations (${relPath}) states["${stateName}"].base must be an object`);
          } else {
            for (const [baseKey, baseVal] of Object.entries(stateVal.base)) {
              if (typeof baseVal !== "number" || !Number.isFinite(baseVal)) {
                errors.push(`animations (${relPath}) states["${stateName}"].base["${baseKey}"] must be a finite number`);
              }
            }
          }
        }
        for (const [trackName, trackKeys] of Object.entries(stateVal.tracks)) {
          if (!Array.isArray(trackKeys)) {
            errors.push(`animations (${relPath}) states["${stateName}"].tracks["${trackName}"] must be an array`);
            continue;
          }
          trackKeys.forEach((kf, idx) => {
            if (
              !isPlainObject(kf) ||
              typeof kf.t !== "number" ||
              !Number.isFinite(kf.t) ||
              typeof kf.v !== "number" ||
              !Number.isFinite(kf.v)
            ) {
              errors.push(`animations (${relPath}) states["${stateName}"].tracks["${trackName}"][${idx}] must have finite numeric t and v`);
            }
          });
        }
      }
    }
    if (parsed.expressions !== undefined) {
      if (!isPlainObject(parsed.expressions)) {
        errors.push(`animations (${relPath}) expressions must be an object`);
      } else {
        for (const [expName, expVal] of Object.entries(parsed.expressions)) {
          if (!isPlainObject(expVal)) {
            errors.push(`animations (${relPath}) expressions["${expName}"] must be an object`);
            continue;
          }
          for (const [pName, pVal] of Object.entries(expVal)) {
            const validNum = typeof pVal === "number" && Number.isFinite(pVal);
            const validObj = isPlainObject(pVal) && typeof pVal.value === "number" && Number.isFinite(pVal.value);
            if (!validNum && !validObj) {
              errors.push(`animations (${relPath}) expressions["${expName}"]["${pName}"] must be a finite number or { value }`);
            }
          }
        }
      }
    }
    if (!isPlainObject(parsed.parameters)) {
      errors.push(`animations (${relPath}) must contain a parameters object`);
    } else {
      for (const [paramName, paramVal] of Object.entries(parsed.parameters)) {
        if (
          !isPlainObject(paramVal) ||
          typeof paramVal.min !== "number" ||
          !Number.isFinite(paramVal.min) ||
          typeof paramVal.max !== "number" ||
          !Number.isFinite(paramVal.max) ||
          typeof paramVal.default !== "number" ||
          !Number.isFinite(paramVal.default)
        ) {
          errors.push(`animations (${relPath}) parameters["${paramName}"] must be an object with min, max, default`);
        }
      }
    }
  } else if (field === "assets.walkingMeta") {
    if (!Array.isArray(parsed.frames) || parsed.frames.some((f) => typeof f !== "string" || f.length === 0)) {
      errors.push(`walkingMeta (${relPath}) must contain a frames string array`);
    }
  } else if (field === "assets.palette") {
    for (const key of ["fur", "edge", "iris", "whisker"]) {
      if (typeof parsed[key] !== "string" || parsed[key].trim().length === 0) {
        errors.push(`palette (${relPath}) must contain non-empty string field "${key}"`);
      }
    }
  }
}

export function validatePetDirectory(dirPath) {
  const absDir = path.resolve(dirPath);
  const dirLstat = lstatOrNull(absDir);
  if (!dirLstat || dirLstat.isSymbolicLink() || !dirLstat.isDirectory()) {
    throw new Error(`Pet directory not found or invalid: ${dirPath}`);
  }
  const manifestPath = path.join(absDir, "pet.manifest.json");
  const manifestLstat = lstatOrNull(manifestPath);
  if (!manifestLstat || manifestLstat.isSymbolicLink() || !manifestLstat.isFile()) {
    throw new Error(`Missing or invalid pet.manifest.json in ${dirPath}`);
  }
  const manifestStat = manifestLstat;
  if (manifestStat.size > MAX_FILE_BYTES) {
    throw new Error(`pet.manifest.json exceeds max 10 MiB (${manifestStat.size} bytes)`);
  }

  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  const { errors, requiredAssets } = validateManifest(manifest);

  const allFiles = walkDirectory(absDir);
  if (allFiles.length > MAX_FILES) {
    errors.push(`Too many files including pet.manifest.json (${allFiles.length} > ${MAX_FILES})`);
  }

  const files = allFiles.filter((f) => f.rel !== "pet.manifest.json");
  let totalBytes = manifestStat.size;
  const fileMap = new Map();
  const seenLower = new Set(["pet.manifest.json"]);
  for (const f of files) {
    if (!isSafeRelativePath(f.rel)) {
      errors.push(`Unsafe relative file path in directory: ${f.rel}`);
      continue;
    }
    const lower = f.rel.toLowerCase();
    if (seenLower.has(lower)) {
      errors.push(`Case-colliding relative path in directory: ${f.rel}`);
      continue;
    }
    seenLower.add(lower);
    const stat = fs.statSync(f.full);
    if (stat.size > MAX_FILE_BYTES) {
      errors.push(`File ${f.rel} exceeds max 10 MiB (${stat.size} bytes)`);
    }
    totalBytes += stat.size;
    fileMap.set(f.rel, f.full);
  }
  if (totalBytes > MAX_TOTAL_BYTES) {
    errors.push(`Total pack size including pet.manifest.json exceeds max 25 MiB (${totalBytes} bytes)`);
  }

  for (const req of requiredAssets) {
    const full = fileMap.get(req.path);
    if (!full) {
      errors.push(`Missing required asset ${req.field} -> ${req.path}`);
      continue;
    }
    if (JSON_ASSET_FIELDS.has(req.field) || req.path.endsWith(".json")) {
      try {
        const parsed = JSON.parse(fs.readFileSync(full, "utf8"));
        validateAssetJsonStructure(req.field, req.path, parsed, errors);
      } catch (err) {
        errors.push(`Invalid JSON in ${req.path}: ${err.message}`);
      }
    }
  }

  if (errors.length > 0) {
    throw new Error(`Validation failed for ${dirPath}:\n  - ${errors.join("\n  - ")}`);
  }

  return {
    kind: "directory",
    id: manifest.id,
    name: manifest.name,
    rendererKind: manifest.rendererKind,
    fileCount: files.length,
    totalFileCount: allFiles.length,
    totalBytes,
    manifest,
    files,
  };
}

export function validateReapetBundle(bundle, sourceLabel = "<bundle>") {
  const errors = [];
  if (!bundle || typeof bundle !== "object" || Array.isArray(bundle)) {
    throw new Error(`${sourceLabel}: bundle must be a JSON object`);
  }
  if (bundle.format !== FORMAT_ID) {
    errors.push(`format must be "${FORMAT_ID}" (got ${JSON.stringify(bundle.format)})`);
  }
  if (typeof bundle.exportedAt !== "string" || bundle.exportedAt.length === 0) {
    errors.push("exportedAt must be a non-empty ISO string");
  }

  const { errors: manifestErrors, requiredAssets } = validateManifest(bundle.manifest);
  errors.push(...manifestErrors);

  const manifestBytes =
    bundle.manifest && typeof bundle.manifest === "object"
      ? Buffer.byteLength(JSON.stringify(bundle.manifest), "utf8")
      : 0;
  if (manifestBytes > MAX_FILE_BYTES) {
    errors.push(`Serialized pet.manifest.json exceeds max 10 MiB (${manifestBytes} bytes)`);
  }

  if (!bundle.files || typeof bundle.files !== "object" || Array.isArray(bundle.files)) {
    errors.push("bundle.files must be an object map");
  } else {
    const entries = Object.entries(bundle.files);
    const hasManifestEntry = Object.prototype.hasOwnProperty.call(bundle.files, "pet.manifest.json");
    const totalFileCount = entries.length + (hasManifestEntry ? 0 : 1);
    if (totalFileCount > MAX_FILES) {
      errors.push(`Too many files in bundle including pet.manifest.json (${totalFileCount} > ${MAX_FILES})`);
    }

    let totalBytes = 0;
    let explicitManifestBytes = 0;
    const decoded = new Map();
    const seenLower = new Set(["pet.manifest.json"]);

    for (const [relPath, entry] of entries) {
      if (!isSafeRelativePath(relPath)) {
        errors.push(`Unsafe bundle file path: ${JSON.stringify(relPath)}`);
        continue;
      }
      if (relPath !== "pet.manifest.json") {
        const lower = relPath.toLowerCase();
        if (seenLower.has(lower)) {
          errors.push(`Duplicate or case-colliding bundle file path: ${JSON.stringify(relPath)}`);
          continue;
        }
        seenLower.add(lower);
      }

      if (!entry || typeof entry !== "object") {
        errors.push(`Invalid file entry for ${relPath}`);
        continue;
      }
      if (entry.encoding !== "utf8" && entry.encoding !== "base64") {
        errors.push(`Invalid encoding for ${relPath}: ${JSON.stringify(entry.encoding)}`);
        continue;
      }
      if (typeof entry.mime !== "string" || entry.mime.length === 0) {
        errors.push(`Missing mime for ${relPath}`);
      }
      if (typeof entry.content !== "string") {
        errors.push(`Missing string content for ${relPath}`);
        continue;
      }

      let buf;
      try {
        if (entry.encoding === "base64") {
          buf = validateBase64Strict(entry.content);
        } else {
          const byteLen = Buffer.byteLength(entry.content, "utf8");
          if (byteLen > MAX_FILE_BYTES) {
            throw new Error(`UTF-8 content exceeds 10 MiB (${byteLen} bytes)`);
          }
          buf = Buffer.from(entry.content, "utf8");
        }
      } catch (err) {
        errors.push(`Failed decoding ${relPath}: ${err.message}`);
        continue;
      }

      if (buf.byteLength > MAX_FILE_BYTES) {
        errors.push(`Decoded file ${relPath} exceeds 10 MiB (${buf.byteLength} bytes)`);
      }
      if (relPath === "pet.manifest.json") {
        explicitManifestBytes = buf.byteLength;
      } else {
        totalBytes += buf.byteLength;
        decoded.set(relPath, buf);
      }
      if (totalBytes + Math.max(manifestBytes, explicitManifestBytes) > MAX_TOTAL_BYTES) {
        errors.push(`Decoded bundle size including pet.manifest.json exceeds 25 MiB`);
        break;
      }
    }

    totalBytes += Math.max(manifestBytes, explicitManifestBytes);
    if (totalBytes > MAX_TOTAL_BYTES) {
      errors.push(`Decoded bundle size including pet.manifest.json exceeds 25 MiB (${totalBytes} bytes)`);
    }

    for (const req of requiredAssets) {
      const buf = decoded.get(req.path);
      if (!buf) {
        errors.push(`Missing required asset ${req.field} -> ${req.path}`);
        continue;
      }
      if (JSON_ASSET_FIELDS.has(req.field) || req.path.endsWith(".json")) {
        try {
          const parsed = JSON.parse(buf.toString("utf8"));
          validateAssetJsonStructure(req.field, req.path, parsed, errors);
        } catch (err) {
          errors.push(`Invalid JSON in bundle asset ${req.path}: ${err.message}`);
        }
      }
    }

    if (errors.length === 0) {
      return {
        kind: "bundle",
        id: bundle.manifest.id,
        name: bundle.manifest.name,
        rendererKind: bundle.manifest.rendererKind,
        fileCount: entries.length,
        totalFileCount,
        totalBytes,
        decoded,
      };
    }
  }

  throw new Error(`Validation failed for ${sourceLabel}:\n  - ${errors.join("\n  - ")}`);
}

function readBundleJsonSafe(filePath) {
  const abs = path.resolve(filePath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Target not found: ${filePath}`);
  }
  const stat = fs.statSync(abs);
  if (!stat.isFile()) {
    throw new Error(`Expected a regular file: ${filePath}`);
  }
  if (stat.size > MAX_RAW_BUNDLE_BYTES) {
    throw new Error(`Bundle file ${filePath} exceeds raw size cap (${stat.size} > ${MAX_RAW_BUNDLE_BYTES} bytes)`);
  }
  return JSON.parse(fs.readFileSync(abs, "utf8"));
}

export function validateTarget(targetPath) {
  const abs = path.resolve(targetPath);
  if (!fs.existsSync(abs)) {
    throw new Error(`Target not found: ${targetPath}`);
  }
  const stat = fs.statSync(abs);
  if (stat.isDirectory()) {
    return validatePetDirectory(abs);
  }
  const bundle = readBundleJsonSafe(abs);
  return validateReapetBundle(bundle, targetPath);
}

export function packPet(petDir, outPath) {
  const info = validatePetDirectory(petDir);
  const files = {};
  for (const f of info.files.sort((a, b) => a.rel.localeCompare(b.rel))) {
    const raw = fs.readFileSync(f.full);
    const text = isTextFile(f.rel);
    files[f.rel] = {
      encoding: text ? "utf8" : "base64",
      mime: getMime(f.rel),
      content: text ? raw.toString("utf8") : raw.toString("base64"),
    };
  }

  const bundle = {
    format: FORMAT_ID,
    exportedAt: new Date().toISOString(),
    manifest: info.manifest,
    files,
  };

  validateReapetBundle(bundle, outPath);
  const outAbs = path.resolve(outPath);
  fs.mkdirSync(path.dirname(outAbs), { recursive: true });
  fs.writeFileSync(outAbs, JSON.stringify(bundle, null, 2) + "\n", "utf8");
  return {
    id: info.id,
    fileCount: Object.keys(files).length,
    totalBytes: info.totalBytes,
    bundleBytes: fs.statSync(outAbs).size,
    outAbs,
  };
}

function assertSafeUnpackDestination(canonicalOut, relPath) {
  const segments = relPath.split("/");
  let current = canonicalOut;
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    current = path.join(current, seg);
    const isFinal = i === segments.length - 1;
    const lstat = lstatOrNull(current);
    if (lstat !== null) {
      if (lstat.isSymbolicLink()) {
        throw new Error(`Refusing to unpack through symlink at "${path.relative(canonicalOut, current)}"`);
      }
      if (isFinal) {
        if (lstat.isDirectory()) {
          throw new Error(`Refusing to overwrite directory with file at "${relPath}"`);
        }
      } else if (!lstat.isDirectory()) {
        throw new Error(`Expected directory at "${path.relative(canonicalOut, current)}"`);
      }
      const realCurrent = fs.realpathSync(current);
      if (realCurrent !== canonicalOut && !realCurrent.startsWith(canonicalOut + path.sep)) {
        throw new Error(`Refusing path traversal write outside target directory: ${relPath}`);
      }
    } else {
      const parentReal = fs.realpathSync(path.dirname(current));
      if (parentReal !== canonicalOut && !parentReal.startsWith(canonicalOut + path.sep)) {
        throw new Error(`Refusing path traversal outside target directory: ${relPath}`);
      }
      break;
    }
  }
  const dest = path.resolve(canonicalOut, relPath);
  if (!dest.startsWith(canonicalOut + path.sep)) {
    throw new Error(`Refusing path traversal write outside target directory: ${relPath}`);
  }
  return dest;
}

export function unpackPet(inPath, outDir) {
  const bundle = readBundleJsonSafe(inPath);
  const info = validateReapetBundle(bundle, inPath);

  const absOut = path.resolve(outDir);
  const outLstat = lstatOrNull(absOut);
  if (outLstat !== null) {
    if (outLstat.isSymbolicLink() || !outLstat.isDirectory()) {
      throw new Error(`Destination must be a real directory (not a symlink or file): ${outDir}`);
    }
  } else {
    fs.mkdirSync(absOut, { recursive: true });
  }
  const canonicalOut = fs.realpathSync(absOut);

  // Preflight symlink & canonical path checks for every file BEFORE creating/writing anything
  const manifestDest = assertSafeUnpackDestination(canonicalOut, "pet.manifest.json");
  const fileWrites = [];
  for (const [relPath, buf] of info.decoded.entries()) {
    if (relPath === "pet.manifest.json") continue;
    const dest = assertSafeUnpackDestination(canonicalOut, relPath);
    fileWrites.push({ relPath, dest, buf });
  }

  fs.writeFileSync(manifestDest, JSON.stringify(bundle.manifest), "utf8");

  for (const { relPath, dest, buf } of fileWrites) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    // Re-verify parent & target after mkdirSync to prevent intermediate race/symlink creation
    const realParent = fs.realpathSync(path.dirname(dest));
    if (realParent !== canonicalOut && !realParent.startsWith(canonicalOut + path.sep)) {
      throw new Error(`Refusing path traversal write outside target directory: ${relPath}`);
    }
    fs.writeFileSync(dest, buf);
  }

  return validatePetDirectory(canonicalOut);
}

function printUsage() {
  console.error(
    [
      "Usage:",
      "  node app/tools/pack_pet.mjs validate <dir-or-.reapet>",
      "  node app/tools/pack_pet.mjs pack <pet-dir> <out.reapet>",
      "  node app/tools/pack_pet.mjs unpack <in.reapet> <out-dir>",
    ].join("\n"),
  );
}

function main() {
  const [, , cmd, arg1, arg2] = process.argv;
  if (!cmd || !arg1) {
    printUsage();
    process.exit(1);
  }
  if (cmd === "validate") {
    const res = validateTarget(arg1);
    console.log(
      `[OK] Valid ${res.kind}: id=${res.id} (${res.name}), renderer=${res.rendererKind}, files=${res.fileCount}, decodedBytes=${res.totalBytes}`,
    );
    return;
  }
  if (cmd === "pack") {
    if (!arg2) {
      printUsage();
      process.exit(1);
    }
    const res = packPet(arg1, arg2);
    console.log(
      `[OK] Packed ${res.id} -> ${arg2} (${res.fileCount} files, decoded=${res.totalBytes} B, bundle=${res.bundleBytes} B)`,
    );
    return;
  }
  if (cmd === "unpack") {
    if (!arg2) {
      printUsage();
      process.exit(1);
    }
    const res = unpackPet(arg1, arg2);
    console.log(
      `[OK] Unpacked ${res.id} -> ${arg2} (${res.fileCount} files, bytes=${res.totalBytes})`,
    );
    return;
  }
  printUsage();
  process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    main();
  } catch (err) {
    console.error(`[ERROR] ${err.message}`);
    process.exit(1);
  }
}
