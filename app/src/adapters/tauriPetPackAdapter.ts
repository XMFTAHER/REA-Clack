// Tauri 原生宠物包 IPC 适配器:封装 list_pet_packs / read_pet_pack / import_pet_pack / export_pet_pack / delete_pet_pack
// 全前端仅 adapters/ 允许导入 @tauri-apps/*。

import type { PetPackGateway } from "../ports";
import { isBuiltinPetId, type PetPackSummary, type ReapetBundleV1 } from "../types/petManifest";
import { buildBuiltinReapetBundle } from "./previewPetPackAdapter";

type UnlistenFn = () => void;

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

async function tauriListen<T>(event: string, cb: (payload: T) => void): Promise<UnlistenFn> {
  const { listen } = await import("@tauri-apps/api/event");
  return listen<T>(event, (e) => cb(e.payload));
}

export class TauriPetPackAdapter implements PetPackGateway {
  listPacks(): Promise<PetPackSummary[]> {
    return tauriInvoke<PetPackSummary[]>("list_pet_packs");
  }

  readPack(id: string): Promise<ReapetBundleV1> {
    return tauriInvoke<ReapetBundleV1>("read_pet_pack", { id });
  }

  importPack(bundle: ReapetBundleV1): Promise<PetPackSummary> {
    return tauriInvoke<PetPackSummary>("import_pet_pack", { bundle });
  }

  async exportPack(id: string): Promise<ReapetBundleV1> {
    if (isBuiltinPetId(id)) {
      try {
        return await tauriInvoke<ReapetBundleV1>("export_pet_pack", { id });
      } catch {
        return buildBuiltinReapetBundle(id);
      }
    }
    return tauriInvoke<ReapetBundleV1>("export_pet_pack", { id });
  }

  deletePack(id: string): Promise<void> {
    return tauriInvoke<void>("delete_pet_pack", { id });
  }

  onPacksChanged(cb: () => void): Promise<UnlistenFn> {
    return tauriListen<unknown>("pet-packs-changed", () => cb());
  }
}
