// 原版猫咪品种色板 —— 逆向 index:909-930(Dt)逐值移植
// 本轮复刻范围:黑猫 + 暹罗猫(handover.gif 中的两只);huangzongzi(虎斑)暂缺条纹族,回落为暹罗猫。

import type { Breed } from "../../../types/protocol";

export interface CatPalette {
  fur: string;
  edge: string;
  iris: string;
  whisker: string;
  tabby?: boolean;
  stripe?: string;
  point?: string;
}

export const CAT_BREEDS: Record<"black" | "siamese", CatPalette> = {
  black: { fur: "#19171b", edge: "#333036", iris: "#e5f672", whisker: "#b4aead" },
  siamese: { fur: "#eee2cf", edge: "#6c594a", iris: "#69d1ff", whisker: "#675044", point: "#3d2c22" },
};

export const BREED_NAMES: Record<Breed, string> = {
  bingo: "Bingo（冰狗）",
  black: "黑猫",
  siamese: "暹罗猫",
  huangzongzi: "黄粽子",
};

/** 虎斑未移植,回落暹罗猫;其余按色板取 */
export function paletteOf(breed: Breed): CatPalette {
  if (breed === "black" || breed === "siamese") return CAT_BREEDS[breed];
  return CAT_BREEDS.siamese;
}
