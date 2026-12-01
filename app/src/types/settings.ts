// 默认设置与纯补丁合并规则 —— 字段与默认值对齐协议契约

import { isValidPetId } from "./petManifest";
import type { PartialSettings, Settings } from "./protocol";

export const DEFAULT_SETTINGS: Settings = {
  keyboardSound: false,
  mouseSound: false,
  keyboardTone: "mx-clear",
  mouseTone: "crisp",
  keyboardVolume: 50,
  mouseVolume: 50,
  breed: "bingo",
  handoverAnimation: true,
  duelVoice: true,
  scale: 1,
  showKeyLabels: false,
  showKeyBubbles: true,
  privacyMode: false,
  paused: false,
  clickThrough: false,
  alwaysOnTop: true,
  reducedMotion: false,
  animationEnabled: true,
  idleSleepEnabled: true,
  inputSyncEnabled: false,
};

/** 数值范围校验与字段裁剪(损坏配置恢复的第一道防线) */
const RANGES: Record<string, { min: number; max: number }> = {
  keyboardVolume: { min: 0, max: 100 },
  mouseVolume: { min: 0, max: 100 },
  scale: { min: 0.65, max: 1.4 },
};

const ENUMS: Record<string, string[]> = {
  keyboardTone: ["mx-clear", "mx-blue"],
  mouseTone: ["crisp", "g502"],
};

const INTEGERS = new Set<keyof Settings>(["keyboardVolume", "mouseVolume"]);

/**
 * 纯补丁清洗:仅保留并通过校验的合法变更字段，丢弃未知键、类型错误、非法枚举与非整数量，
 * 绝不将旧基准值回填进补丁。
 */
export function sanitizeSettingsPatch(rawPatch: unknown): PartialSettings {
  const out: PartialSettings = {};
  if (typeof rawPatch !== "object" || rawPatch === null) return out;
  const p = rawPatch as Record<string, unknown>;
  for (const key of Object.keys(DEFAULT_SETTINGS) as (keyof Settings)[]) {
    if (!(key in p)) continue;
    const v = p[key];
    const def = DEFAULT_SETTINGS[key];
    if (typeof def === "boolean") {
      if (typeof v === "boolean") (out as Record<string, unknown>)[key] = v;
    } else if (typeof def === "number") {
      if (typeof v === "number" && Number.isFinite(v) && (!INTEGERS.has(key) || Number.isInteger(v))) {
        const r = RANGES[key];
        (out as Record<string, unknown>)[key] = r ? Math.max(r.min, Math.min(r.max, v)) : v;
      }
    } else if (typeof def === "string") {
      if (key === "breed") {
        if (isValidPetId(v)) {
          (out as Record<string, unknown>)[key] = v;
        }
      } else if (typeof v === "string" && (!ENUMS[key] || ENUMS[key]!.includes(v))) {
        (out as Record<string, unknown>)[key] = v;
      }
    }
  }
  return out;
}

/** 用补丁合并默认值:未知字段丢弃、类型不符或非整数量保留现值、数值越界钳制 */
export function mergeSettings(base: Settings, patch: unknown): Settings {
  return { ...base, ...sanitizeSettingsPatch(patch) };
}
