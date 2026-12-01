import type { PetPackSummary, ReapetBundleV1 } from "../types/petManifest";

/** 通用宠物包存储与导入导出 Port */
export interface PetPackGateway {
  listPacks(): Promise<PetPackSummary[]>;
  readPack(id: string): Promise<ReapetBundleV1>;
  importPack(bundle: ReapetBundleV1): Promise<PetPackSummary>;
  exportPack(id: string): Promise<ReapetBundleV1>;
  deletePack(id: string): Promise<void>;
  onPacksChanged(cb: () => void): Promise<() => void>;
}
