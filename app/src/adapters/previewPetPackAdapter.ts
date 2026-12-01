// 浏览器预览模式宠物包适配器（IndexedDB / localStorage 持久化 + 内置静态包打包导出）

import { encodeBytesToBase64, validateReapetBundle } from "../abilities/pet/petPackCodec";
import type { PetPackGateway } from "../ports";
import {
  isBuiltinPetId,
  isMeshRigAssets,
  isProceduralCatAssets,
  isSafeRelativePath,
  type PetManifestV1,
  type PetPackSummary,
  type ReapetBundleFileEntry,
  type ReapetBundleV1,
} from "../types/petManifest";

const DB_NAME = "rea-clack-pet-packs";
const STORE_NAME = "packs";
const LOCAL_STORAGE_KEY = "rea-clack-pet-packs-v1";
const BROADCAST_CHANNEL = "rea-clack-preview-pet-packs";

function getSafeLocalStorage(): Storage | null {
  try {
    if (typeof globalThis === "undefined") return null;
    const storage = globalThis.localStorage;
    if (
      !storage ||
      typeof storage.getItem !== "function" ||
      typeof storage.setItem !== "function" ||
      typeof storage.removeItem !== "function"
    ) {
      return null;
    }
    return storage;
  } catch {
    return null;
  }
}

function getSafeIndexedDb(): IDBFactory | null {
  try {
    if (typeof globalThis === "undefined") return null;
    return globalThis.indexedDB ?? null;
  } catch {
    return null;
  }
}

function getSafeNavigatorLocks(): LockManager | null {
  try {
    if (typeof globalThis === "undefined") return null;
    const nav = (globalThis as { navigator?: { locks?: LockManager } }).navigator;
    if (nav && nav.locks && typeof nav.locks.request === "function") {
      return nav.locks;
    }
    return null;
  } catch {
    return null;
  }
}

const IN_PROCESS_LOCK_CHAINS = new Map<string, Promise<void>>();
const LOCK_NO_ERROR = Symbol("lock-no-error");

async function withStorageEntryLock<T>(lockName: string, fn: () => T | Promise<T>): Promise<T> {
  const prev = IN_PROCESS_LOCK_CHAINS.get(lockName) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => gate, () => gate);
  IN_PROCESS_LOCK_CHAINS.set(lockName, tail);

  try {
    await prev;
    const locks = getSafeNavigatorLocks();
    if (locks) {
      let entered = false;
      let capturedErr: unknown = LOCK_NO_ERROR;
      try {
        // 确保传入 locks.request 的回调正常返回再释放锁，避免部分运行时在回调抛错时泄漏锁
        const result = await locks.request(lockName, async () => {
          entered = true;
          try {
            return await fn();
          } catch (err) {
            capturedErr = err;
            return undefined as T;
          }
        });
        if (capturedErr !== LOCK_NO_ERROR) throw capturedErr;
        return result;
      } catch (err) {
        if (entered) throw err;
        // 沙箱/opaque origin 下 Web Locks 不可用时退回本地队列互斥执行
      }
    }
    return await fn();
  } finally {
    release();
    if (IN_PROCESS_LOCK_CHAINS.get(lockName) === tail) {
      IN_PROCESS_LOCK_CHAINS.delete(lockName);
    }
  }
}

function listMatchingStorageKeys(storage: Storage, prefix: string): string[] {
  const matched: string[] = [];
  if (typeof storage.length === "number" && typeof storage.key === "function") {
    for (let i = 0; i < storage.length; i += 1) {
      const k = storage.key(i);
      if (typeof k === "string" && k.startsWith(prefix)) {
        matched.push(k);
      }
    }
    return matched;
  }
  for (const k of Object.keys(storage)) {
    if (k.startsWith(prefix)) {
      matched.push(k);
    }
  }
  return matched;
}

type MutationKind = "upsert" | "delete";

interface MutationVersion {
  ts: number;
  clientId: string;
  opSeq: number;
  kind: MutationKind;
}

interface StoredPackRecord {
  id: string;
  summary: PetPackSummary;
  bundle: ReapetBundleV1;
  updatedAt?: number;
  version?: MutationVersion;
}

interface SharedFallbackStore {
  records: Map<string, StoredPackRecord>;
  tombstones: Map<string, MutationVersion>;
  degraded: boolean;
  listeners: Set<() => void>;
}

const SHARED_FALLBACK_STORES = new Map<string, SharedFallbackStore>();

function getSharedFallbackStore(namespace: string): SharedFallbackStore {
  let store = SHARED_FALLBACK_STORES.get(namespace);
  if (!store) {
    store = {
      records: new Map<string, StoredPackRecord>(),
      tombstones: new Map<string, MutationVersion>(),
      degraded: false,
      listeners: new Set<() => void>(),
    };
    SHARED_FALLBACK_STORES.set(namespace, store);
  }
  return store;
}

let nextClientCounter = 0;
function createClientId(): string {
  nextClientCounter += 1;
  const rand = Math.random().toString(36).slice(2, 10);
  return `c-${nextClientCounter}-${rand}`;
}

function compareMutationVersion(a: MutationVersion, b: MutationVersion): number {
  if (a.ts !== b.ts) return a.ts - b.ts;
  if (a.clientId !== b.clientId) return a.clientId < b.clientId ? -1 : 1;
  if (a.opSeq !== b.opSeq) return a.opSeq - b.opSeq;
  if (a.kind !== b.kind) return a.kind === "delete" ? 1 : -1;
  return 0;
}

function versionOfRecord(rec: StoredPackRecord): MutationVersion {
  if (rec.version) return rec.version;
  return {
    ts: rec.updatedAt ?? 0,
    clientId: "",
    opSeq: 0,
    kind: "upsert",
  };
}

function normalizeDeleteVersion(
  verOrTs: MutationVersion | number | undefined,
  fallbackTs: number,
): MutationVersion {
  if (verOrTs && typeof verOrTs === "object") return verOrTs;
  return {
    ts: typeof verOrTs === "number" ? verOrTs : fallbackTs,
    clientId: "",
    opSeq: 0,
    kind: "delete",
  };
}

type PersistedPackEntry =
  | {
      id: string;
      kind: "upsert";
      version: MutationVersion;
      record: StoredPackRecord;
    }
  | {
      id: string;
      kind: "delete";
      version: MutationVersion;
    };

function makeUpsertEntry(record: StoredPackRecord): PersistedPackEntry {
  const version = versionOfRecord(record);
  return {
    id: record.id,
    kind: "upsert",
    version,
    record: record.version ? record : { ...record, version },
  };
}

function makeDeleteEntry(id: string, version: MutationVersion): PersistedPackEntry {
  return {
    id,
    kind: "delete",
    version,
  };
}

function normalizePersistedEntry(raw: unknown): PersistedPackEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.id !== "string" || !obj.id) return null;
  if (obj.kind === "delete" && obj.version && typeof obj.version === "object") {
    return {
      id: obj.id,
      kind: "delete",
      version: obj.version as MutationVersion,
    };
  }
  if (obj.kind === "upsert" && obj.record && typeof obj.record === "object") {
    const record = obj.record as StoredPackRecord;
    const version =
      obj.version && typeof obj.version === "object"
        ? (obj.version as MutationVersion)
        : versionOfRecord(record);
    return {
      id: obj.id,
      kind: "upsert",
      version,
      record: record.version ? record : { ...record, version },
    };
  }
  if (obj.summary && obj.bundle) {
    const record = obj as unknown as StoredPackRecord;
    return makeUpsertEntry(record);
  }
  return null;
}

function guessMimeAndEncoding(relPath: string): { encoding: "utf8" | "base64"; mime: string } {
  const lower = relPath.toLowerCase();
  if (lower.endsWith(".json")) return { encoding: "utf8", mime: "application/json" };
  if (lower.endsWith(".svg")) return { encoding: "utf8", mime: "image/svg+xml" };
  if (lower.endsWith(".png")) return { encoding: "base64", mime: "image/png" };
  if (lower.endsWith(".jpg") || lower.endsWith(".jpeg")) return { encoding: "base64", mime: "image/jpeg" };
  if (lower.endsWith(".webp")) return { encoding: "base64", mime: "image/webp" };
  if (lower.endsWith(".wav")) return { encoding: "base64", mime: "audio/wav" };
  return { encoding: "base64", mime: "application/octet-stream" };
}

function extractAvatarDataUrl(bundle: ReapetBundleV1): string | undefined {
  const avatarPath = bundle.manifest.avatar;
  if (!avatarPath) return undefined;
  const entry = bundle.files[avatarPath];
  if (!entry) return undefined;
  const mime = entry.mime || (avatarPath.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "image/png");
  return entry.encoding === "base64"
    ? `data:${mime};base64,${entry.content}`
    : `data:${mime};charset=utf-8,${encodeURIComponent(entry.content)}`;
}

function toSummary(bundle: ReapetBundleV1): PetPackSummary {
  const avatarDataUrl = extractAvatarDataUrl(bundle);
  return {
    id: bundle.manifest.id,
    name: bundle.manifest.name,
    ...(bundle.manifest.subtitle ? { subtitle: bundle.manifest.subtitle } : {}),
    rendererKind: bundle.manifest.rendererKind,
    builtin: false,
    ...(avatarDataUrl ? { avatarDataUrl } : {}),
    manifest: bundle.manifest,
  };
}

/** 从静态 `/assets/pets/<id>/` 资源目录构造可导出的 `ReapetBundleV1`（供内置角色导出使用） */
export async function buildBuiltinReapetBundle(
  id: string,
  basePetsUrl = "/assets/pets",
): Promise<ReapetBundleV1> {
  const manifestRes = await fetch(`${basePetsUrl}/${id}/pet.manifest.json`);
  if (!manifestRes.ok) {
    throw new Error(`无法读取内置角色清单 "${id}": HTTP ${manifestRes.status}`);
  }
  const manifest = (await manifestRes.json()) as PetManifestV1;
  if (!manifest || manifest.schemaVersion !== 1 || manifest.id !== id) {
    throw new Error(`内置角色清单 "${id}" 格式无效`);
  }

  const assetPaths = new Set<string>();
  if (isMeshRigAssets(manifest.assets)) {
    assetPaths.add(manifest.assets.rig);
    assetPaths.add(manifest.assets.atlas);
    assetPaths.add(manifest.assets.atlasImage);
    assetPaths.add(manifest.assets.animations);
    if (manifest.assets.walkingMeta) assetPaths.add(manifest.assets.walkingMeta);
    if (Array.isArray(manifest.assets.walkingFrames)) {
      for (const frame of manifest.assets.walkingFrames) assetPaths.add(frame);
    }
  } else if (isProceduralCatAssets(manifest.assets)) {
    assetPaths.add(manifest.assets.palette);
  }
  if (manifest.avatar) {
    assetPaths.add(manifest.avatar);
  }

  const files: Record<string, ReapetBundleFileEntry> = {};
  await Promise.all(
    Array.from(assetPaths).map(async (relPath) => {
      if (!isSafeRelativePath(relPath)) {
        throw new Error(`内置角色 "${id}" 包含非法资源路径: ${relPath}`);
      }
      const res = await fetch(`${basePetsUrl}/${id}/${relPath}`);
      if (!res.ok) {
        throw new Error(`无法读取内置角色资源 "${id}/${relPath}": HTTP ${res.status}`);
      }
      const { encoding, mime } = guessMimeAndEncoding(relPath);
      const content =
        encoding === "utf8"
          ? await res.text()
          : encodeBytesToBase64(new Uint8Array(await res.arrayBuffer()));
      files[relPath] = { encoding, mime, content };
    }),
  );

  return {
    format: "reapet-bundle/v1",
    exportedAt: new Date().toISOString(),
    manifest,
    files,
  };
}

/** 浏览器预览模式宠物包存储适配器（优先 IndexedDB，降级 localStorage / 跨实例共享内存） */
export class PreviewPetPackAdapter implements PetPackGateway {
  private readonly shared: SharedFallbackStore;
  private readonly ownListeners = new Set<() => void>();
  private readonly clientId = createClientId();
  private lamportClock = 0;
  private opSeq = 0;
  private disposed = false;
  private channel: BroadcastChannel | null = null;
  private storageHandler: ((ev: StorageEvent) => void) | null = null;
  private dbPromise: Promise<IDBDatabase | null> | null = null;
  private readonly hydratePromise: Promise<void>;

  constructor(
    private readonly basePetsUrl = "/assets/pets",
    private readonly storageKey = LOCAL_STORAGE_KEY,
  ) {
    this.shared = getSharedFallbackStore(storageKey);
    this.setupCrossTabSync();
    this.hydratePromise = this.hydrateFromPersistence();
  }

  private nextVersion(kind: MutationKind): MutationVersion {
    const now = Date.now();
    this.lamportClock = Math.max(now, this.lamportClock + 1);
    this.opSeq += 1;
    return {
      ts: this.lamportClock,
      clientId: this.clientId,
      opSeq: this.opSeq,
      kind,
    };
  }

  private observeVersion(ver: MutationVersion): void {
    if (ver.ts > this.lamportClock) {
      this.lamportClock = ver.ts;
    }
  }

  private currentVersionOf(id: string): MutationVersion | null {
    const rec = this.shared.records.get(id);
    const tomb = this.shared.tombstones.get(id);
    if (rec && tomb) {
      const rv = versionOfRecord(rec);
      return compareMutationVersion(rv, tomb) > 0 ? rv : tomb;
    }
    if (rec) return versionOfRecord(rec);
    return tomb ?? null;
  }

  private get opKeyPrefix(): string {
    return `${this.storageKey}:op:`;
  }

  private get upsertKeyPrefix(): string {
    return `${this.storageKey}:upsert:`;
  }

  private get deleteKeyPrefix(): string {
    return `${this.storageKey}:delete:`;
  }

  private get legacyEntryKeyPrefix(): string {
    return `${this.storageKey}:entry:`;
  }

  private opStoragePrefixForId(id: string): string {
    return `${this.opKeyPrefix}${id}:`;
  }

  private opStorageKey(id: string, version: MutationVersion): string {
    const safeClient = version.clientId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const tsPart = String(Math.max(0, Math.trunc(version.ts))).padStart(16, "0");
    const seqPart = String(Math.max(0, Math.trunc(version.opSeq))).padStart(8, "0");
    return `${this.opKeyPrefix}${id}:${tsPart}:${safeClient}:${seqPart}:${version.kind}`;
  }

  private parseOpStorageKey(key: string): { id: string; version: MutationVersion } | null {
    if (!key.startsWith(this.opKeyPrefix)) return null;
    const rest = key.slice(this.opKeyPrefix.length);
    const parts = rest.split(":");
    if (parts.length !== 5) return null;
    const [id, tsStr, clientId, seqStr, kind] = parts;
    if (!id || !tsStr || !seqStr) return null;
    if (!/^\d+$/.test(tsStr) || !/^\d+$/.test(seqStr)) return null;
    if (kind !== "upsert" && kind !== "delete") return null;
    const ts = Number(tsStr);
    const opSeq = Number(seqStr);
    if (!Number.isSafeInteger(ts) || !Number.isSafeInteger(opSeq)) return null;
    return {
      id,
      version: { ts, clientId: clientId ?? "", opSeq, kind },
    };
  }

  private upsertStorageKey(id: string): string {
    return `${this.upsertKeyPrefix}${id}`;
  }

  private deleteStorageKey(id: string): string {
    return `${this.deleteKeyPrefix}${id}`;
  }

  private legacyEntryStorageKey(id: string): string {
    return `${this.legacyEntryKeyPrefix}${id}`;
  }

  private getSharedEntry(id: string): PersistedPackEntry | null {
    const rec = this.shared.records.get(id);
    const tomb = this.shared.tombstones.get(id);
    if (rec && tomb) {
      const rv = versionOfRecord(rec);
      return compareMutationVersion(rv, tomb) > 0
        ? makeUpsertEntry(rec)
        : makeDeleteEntry(id, tomb);
    }
    if (rec) return makeUpsertEntry(rec);
    if (tomb) return makeDeleteEntry(id, tomb);
    return null;
  }

  private setupCrossTabSync(): void {
    if (typeof BroadcastChannel !== "undefined") {
      try {
        this.channel = new BroadcastChannel(BROADCAST_CHANNEL);
        this.channel.onmessage = (ev: MessageEvent) => {
          this.handleChannelMessage(ev?.data);
        };
        this.postChannelMessage({
          type: "sync-request",
          storageKey: this.storageKey,
        });
      } catch {
        this.channel = null;
      }
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      this.storageHandler = (ev: StorageEvent) => {
        if (
          ev.key === null ||
          ev.key === this.storageKey ||
          ev.key.startsWith(this.opKeyPrefix) ||
          ev.key.startsWith(this.upsertKeyPrefix) ||
          ev.key.startsWith(this.deleteKeyPrefix) ||
          ev.key.startsWith(this.legacyEntryKeyPrefix)
        ) {
          this.readLocalStorageEntries();
          this.emitOwnListeners();
        }
      };
      window.addEventListener("storage", this.storageHandler);
    }
  }

  private postChannelMessage(payload: Record<string, unknown>): void {
    try {
      this.channel?.postMessage(payload);
    } catch {
      // 忽略关闭后的通道异常
    }
  }

  private applyIncomingRecord(rec: StoredPackRecord): boolean {
    const incomingVer = versionOfRecord(rec);
    this.observeVersion(incomingVer);
    const currentVer = this.currentVersionOf(rec.id);
    if (currentVer && compareMutationVersion(incomingVer, currentVer) <= 0) {
      return false;
    }
    this.shared.tombstones.delete(rec.id);
    this.shared.records.set(rec.id, rec);
    return true;
  }

  private applyIncomingDelete(id: string, ver: MutationVersion): boolean {
    this.observeVersion(ver);
    const currentVer = this.currentVersionOf(id);
    if (currentVer && compareMutationVersion(ver, currentVer) <= 0) {
      return false;
    }
    this.shared.records.delete(id);
    this.shared.tombstones.set(id, ver);
    return true;
  }

  private applyPersistedEntryToShared(entry: PersistedPackEntry): boolean {
    if (entry.kind === "delete") {
      return this.applyIncomingDelete(entry.id, entry.version);
    }
    return this.applyIncomingRecord(entry.record);
  }

  private handleChannelMessage(raw: unknown): void {
    const data = raw as
      | {
          type?: string;
          storageKey?: string;
          degraded?: boolean;
          id?: string;
          record?: StoredPackRecord;
          version?: MutationVersion;
          deletedAt?: number;
          records?: Array<[string, StoredPackRecord]>;
          tombstones?: Array<[string, MutationVersion | number]>;
        }
      | undefined;
    if (!data) return;

    if (data.type === "sync-request") {
      if (this.shared.records.size > 0 || this.shared.tombstones.size > 0) {
        this.postChannelMessage({
          type: "sync-state",
          storageKey: this.storageKey,
          degraded: this.shared.degraded || !getSafeLocalStorage(),
          records: Array.from(this.shared.records.entries()),
          tombstones: Array.from(this.shared.tombstones.entries()),
        });
      }
      return;
    }

    if (data.degraded || !getSafeLocalStorage()) {
      this.shared.degraded = true;
    }

    let changed = false;
    const incomingEntries: PersistedPackEntry[] = [];
    if (data.type === "upsert" && data.record) {
      const entry = makeUpsertEntry(data.record);
      if (this.applyPersistedEntryToShared(entry)) {
        changed = true;
        incomingEntries.push(entry);
      }
    } else if (data.type === "delete" && typeof data.id === "string") {
      const ver = normalizeDeleteVersion(
        data.version ?? data.deletedAt,
        Date.now(),
      );
      const entry = makeDeleteEntry(data.id, ver);
      if (this.applyPersistedEntryToShared(entry)) {
        changed = true;
        incomingEntries.push(entry);
      }
    } else if (data.type === "sync-state") {
      if (Array.isArray(data.tombstones)) {
        for (const [id, verOrTs] of data.tombstones) {
          const entry = makeDeleteEntry(id, normalizeDeleteVersion(verOrTs, Date.now()));
          if (this.applyPersistedEntryToShared(entry)) {
            changed = true;
            incomingEntries.push(entry);
          }
        }
      }
      if (Array.isArray(data.records)) {
        for (const [, rec] of data.records) {
          const entry = makeUpsertEntry(rec);
          if (this.applyPersistedEntryToShared(entry)) {
            changed = true;
            incomingEntries.push(entry);
          }
        }
      }
    } else if (data.type === "sync" && Array.isArray(data.records)) {
      for (const [, rec] of data.records) {
        const entry = makeUpsertEntry(rec);
        if (this.applyPersistedEntryToShared(entry)) {
          changed = true;
          incomingEntries.push(entry);
        }
      }
    }

    if (changed) {
      this.emitOwnListeners();
      if (incomingEntries.length > 0 && !this.disposed) {
        void this.persistEntries(incomingEntries).catch(() => {});
      }
    }
  }

  private emitOwnListeners(): void {
    for (const cb of this.ownListeners) cb();
  }

  private notifyUpsert(record: StoredPackRecord): void {
    for (const cb of this.shared.listeners) cb();
    this.postChannelMessage({
      type: "upsert",
      storageKey: this.storageKey,
      degraded: this.shared.degraded || !getSafeLocalStorage(),
      id: record.id,
      record,
      version: record.version,
    });
  }

  private notifyDelete(id: string, version: MutationVersion): void {
    for (const cb of this.shared.listeners) cb();
    this.postChannelMessage({
      type: "delete",
      storageKey: this.storageKey,
      degraded: this.shared.degraded || !getSafeLocalStorage(),
      id,
      deletedAt: version.ts,
      version,
    });
  }

  private openDb(): Promise<IDBDatabase | null> {
    if (this.dbPromise) return this.dbPromise;
    const idb = getSafeIndexedDb();
    if (!idb) {
      this.dbPromise = Promise.resolve(null);
      return this.dbPromise;
    }
    this.dbPromise = new Promise((resolve) => {
      try {
        const req = idb.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME, { keyPath: "id" });
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
    return this.dbPromise;
  }

  private async hydrateFromPersistence(): Promise<void> {
    if (this.disposed) return;
    let changed = this.readLocalStorageEntries();
    const db = await this.openDb();
    if (!db || this.disposed) {
      if (changed && !this.disposed) {
        this.emitOwnListeners();
      }
      return;
    }
    const entries = await this.readAllIdbEntries(db);
    if (entries) {
      for (const entry of entries) {
        if (this.applyPersistedEntryToShared(entry)) {
          changed = true;
        }
      }
    }
    if (changed && !this.disposed) {
      this.emitOwnListeners();
    }
  }

  private readStorageKeyEntry(storage: Storage, key: string): PersistedPackEntry | null {
    try {
      const raw = storage.getItem(key);
      if (!raw) return null;
      return normalizePersistedEntry(JSON.parse(raw));
    } catch {
      return null;
    }
  }

  private readSingleLocalStorageEntry(storage: Storage, id: string): PersistedPackEntry | null {
    let best: PersistedPackEntry | null = null;
    const consider = (entry: PersistedPackEntry | null) => {
      if (entry && (!best || compareMutationVersion(entry.version, best.version) > 0)) {
        best = entry;
      }
    };
    for (const key of listMatchingStorageKeys(storage, this.opStoragePrefixForId(id))) {
      consider(this.readStorageKeyEntry(storage, key));
    }
    consider(this.readStorageKeyEntry(storage, this.upsertStorageKey(id)));
    consider(this.readStorageKeyEntry(storage, this.deleteStorageKey(id)));
    consider(this.readStorageKeyEntry(storage, this.legacyEntryStorageKey(id)));
    try {
      const legacyRaw = storage.getItem(this.storageKey);
      if (legacyRaw) {
        const parsed = JSON.parse(legacyRaw) as Record<string, unknown>;
        if (parsed && typeof parsed === "object" && id in parsed) {
          consider(normalizePersistedEntry(parsed[id]));
        }
      }
    } catch {
      // ignore malformed legacy entry
    }
    return best;
  }

  private readLocalStorageEntries(): boolean {
    const storage = getSafeLocalStorage();
    if (!storage || this.shared.degraded) {
      return false;
    }
    let changed = false;
    try {
      // 1. 读取旧版单键快照（向后兼容）
      const legacyRaw = storage.getItem(this.storageKey);
      if (legacyRaw) {
        try {
          const parsed = JSON.parse(legacyRaw) as Record<string, unknown>;
          for (const val of Object.values(parsed)) {
            const entry = normalizePersistedEntry(val);
            if (entry && this.applyPersistedEntryToShared(entry)) {
              changed = true;
            }
          }
        } catch {
          // ignore malformed legacy snapshot
        }
      }
      // 2. 读取旧版兼容键与不可变 `:op:` CRDT 键并按全序版本折叠
      const prefixes = [
        this.legacyEntryKeyPrefix,
        this.upsertKeyPrefix,
        this.deleteKeyPrefix,
        this.opKeyPrefix,
      ];
      for (const prefix of prefixes) {
        for (const key of listMatchingStorageKeys(storage, prefix)) {
          const entry = this.readStorageKeyEntry(storage, key);
          if (entry && this.applyPersistedEntryToShared(entry)) {
            changed = true;
          }
        }
      }
      return changed;
    } catch {
      return changed;
    }
  }

  private removeStorageKeyIfNotNewer(
    storage: Storage,
    key: string,
    incomingVersion: MutationVersion,
  ): void {
    try {
      const existing = this.readStorageKeyEntry(storage, key);
      if (existing && compareMutationVersion(existing.version, incomingVersion) > 0) {
        return;
      }
      if (storage.getItem(key) !== null) {
        storage.removeItem(key);
      }
    } catch {
      // ignore storage error here; caller checks remaining persisted records
    }
  }

  private stripIdFromLegacySnapshot(
    storage: Storage,
    id: string,
    incomingVersion: MutationVersion,
  ): void {
    try {
      const legacyRaw = storage.getItem(this.storageKey);
      if (!legacyRaw) return;
      const parsed = JSON.parse(legacyRaw) as Record<string, unknown>;
      if (!parsed || typeof parsed !== "object" || !(id in parsed)) return;
      const legacyEntry = normalizePersistedEntry(parsed[id]);
      if (legacyEntry && compareMutationVersion(legacyEntry.version, incomingVersion) > 0) {
        return;
      }
      delete parsed[id];
      if (Object.keys(parsed).length === 0) {
        storage.removeItem(this.storageKey);
      } else {
        storage.setItem(this.storageKey, JSON.stringify(parsed));
      }
    } catch {
      // ignore storage/quota error here; caller checks remaining persisted records
    }
  }

  private compactLocalStorageForId(storage: Storage, incoming: PersistedPackEntry): void {
    // 仅移除同一 id 下“键名版本严格小于 incoming.version”的不可变 `:op:` 键，
    // 绝不依赖先读后删的跨键猜想，确保不会误删并发的更高版本 `:op:` 记录。
    try {
      for (const key of listMatchingStorageKeys(storage, this.opStoragePrefixForId(incoming.id))) {
        const parsed = this.parseOpStorageKey(key);
        if (!parsed) continue;
        if (compareMutationVersion(parsed.version, incoming.version) < 0) {
          try {
            storage.removeItem(key);
          } catch {
            // ignore single-key removal failure
          }
        }
      }
    } catch {
      // ignore enumeration failure
    }
    this.removeStorageKeyIfNotNewer(storage, this.upsertStorageKey(incoming.id), incoming.version);
    this.removeStorageKeyIfNotNewer(storage, this.deleteStorageKey(incoming.id), incoming.version);
    this.removeStorageKeyIfNotNewer(storage, this.legacyEntryStorageKey(incoming.id), incoming.version);
    this.stripIdFromLegacySnapshot(storage, incoming.id, incoming.version);
  }

  private hasPersistedUpsertNotNewerThan(
    storage: Storage,
    id: string,
    incomingVersion: MutationVersion,
  ): boolean {
    try {
      for (const key of listMatchingStorageKeys(storage, this.opStoragePrefixForId(id))) {
        const parsed = this.parseOpStorageKey(key);
        if (
          parsed &&
          parsed.version.kind === "upsert" &&
          compareMutationVersion(parsed.version, incomingVersion) <= 0
        ) {
          return true;
        }
      }
    } catch {
      // ignore enumeration error
    }
    const upsertEntry = this.readStorageKeyEntry(storage, this.upsertStorageKey(id));
    if (
      upsertEntry?.kind === "upsert" &&
      compareMutationVersion(upsertEntry.version, incomingVersion) <= 0
    ) {
      return true;
    }
    const legacySingle = this.readStorageKeyEntry(storage, this.legacyEntryStorageKey(id));
    if (
      legacySingle?.kind === "upsert" &&
      compareMutationVersion(legacySingle.version, incomingVersion) <= 0
    ) {
      return true;
    }
    try {
      const legacyRaw = storage.getItem(this.storageKey);
      if (legacyRaw) {
        const parsed = JSON.parse(legacyRaw) as Record<string, unknown>;
        if (parsed && typeof parsed === "object" && id in parsed) {
          const entry = normalizePersistedEntry(parsed[id]);
          if (
            entry?.kind === "upsert" &&
            compareMutationVersion(entry.version, incomingVersion) <= 0
          ) {
            return true;
          }
        }
      }
    } catch {
      // ignore parse/storage error
    }
    return false;
  }

  private snapshotLocalStorageEntriesForId(
    storage: Storage,
    id: string,
  ): {
    perIdEntries: Array<[string, string]>;
    legacyRawValue: unknown;
    hasLegacyEntry: boolean;
    existingBackupChars: number;
  } {
    const perIdEntries: Array<[string, string]> = [];
    const seenKeys = new Set<string>();
    let existingBackupChars = 0;
    const addKey = (key: string) => {
      if (seenKeys.has(key)) return;
      seenKeys.add(key);
      try {
        const val = storage.getItem(key);
        if (val !== null) {
          perIdEntries.push([key, val]);
          existingBackupChars += key.length + val.length;
        }
      } catch {
        // ignore read error
      }
    };
    try {
      for (const key of listMatchingStorageKeys(storage, this.opStoragePrefixForId(id))) {
        addKey(key);
      }
    } catch {
      // ignore enumeration error
    }
    addKey(this.legacyEntryStorageKey(id));
    addKey(this.upsertStorageKey(id));
    addKey(this.deleteStorageKey(id));

    let legacyRawValue: unknown = undefined;
    let hasLegacyEntry = false;
    try {
      const legacyRaw = storage.getItem(this.storageKey);
      if (legacyRaw) {
        const parsed = JSON.parse(legacyRaw) as Record<string, unknown>;
        if (parsed && typeof parsed === "object" && id in parsed) {
          legacyRawValue = parsed[id];
          hasLegacyEntry = true;
          const remaining = { ...parsed };
          delete remaining[id];
          existingBackupChars +=
            Object.keys(remaining).length === 0
              ? this.storageKey.length + legacyRaw.length
              : legacyRaw.length - JSON.stringify(remaining).length;
        }
      }
    } catch {
      // ignore parse error
    }
    return { perIdEntries, legacyRawValue, hasLegacyEntry, existingBackupChars };
  }

  private restoreLocalStorageBackupForId(
    storage: Storage,
    id: string,
    backup: {
      perIdEntries: Array<[string, string]>;
      legacyRawValue: unknown;
      hasLegacyEntry: boolean;
    },
  ): boolean {
    let allRestored = true;
    for (const [key, val] of backup.perIdEntries) {
      try {
        if (storage.getItem(key) === null) {
          storage.setItem(key, val);
        }
      } catch {
        allRestored = false;
      }
    }
    if (backup.hasLegacyEntry) {
      try {
        const currentRaw = storage.getItem(this.storageKey);
        const parsed = currentRaw
          ? (JSON.parse(currentRaw) as Record<string, unknown>)
          : {};
        if (parsed && typeof parsed === "object" && !(id in parsed)) {
          parsed[id] = backup.legacyRawValue;
          storage.setItem(this.storageKey, JSON.stringify(parsed));
        }
      } catch {
        allRestored = false;
      }
    }
    return allRestored;
  }

  private restoreSharedEntryForId(id: string, existing: PersistedPackEntry | null): void {
    this.shared.records.delete(id);
    this.shared.tombstones.delete(id);
    if (!existing) return;
    if (existing.kind === "delete") {
      this.shared.tombstones.set(id, existing.version);
    } else {
      this.shared.records.set(id, existing.record);
    }
  }

  private persistLocalStorageEntry(storage: Storage, incoming: PersistedPackEntry): void {
    const existing = this.readSingleLocalStorageEntry(storage, incoming.id);
    if (existing && compareMutationVersion(incoming.version, existing.version) <= 0) {
      if (compareMutationVersion(incoming.version, existing.version) < 0) {
        this.applyPersistedEntryToShared(existing);
      }
      return;
    }

    const opKey = this.opStorageKey(incoming.id, incoming.version);
    const serialized = JSON.stringify(incoming);
    let writeSucceeded = false;

    try {
      storage.setItem(opKey, serialized);
      this.shared.degraded = false;
      writeSucceeded = true;
    } catch {
      // 配额不足时先快照同一 id 的已有持久条目；若替换增量超出剩余空间，预探测拦截在删除原包之前，避免跨键竞态丢失原包
      const backup = this.snapshotLocalStorageEntriesForId(storage, incoming.id);
      const hasBackup = backup.perIdEntries.length > 0 || backup.hasLegacyEntry;
      if (incoming.kind === "upsert" && hasBackup) {
        const delta = opKey.length + serialized.length - backup.existingBackupChars;
        const probeKey = `${this.storageKey}:__p__:${incoming.id}`;
        if (delta > probeKey.length) {
          try {
            storage.setItem(probeKey, " ".repeat(delta - probeKey.length));
          } catch {
            this.restoreSharedEntryForId(incoming.id, existing);
            throw new Error(`浏览器本地存储空间不足，无法替换角色包 "${incoming.id}"`);
          } finally {
            try {
              if (storage.getItem(probeKey) !== null) {
                storage.removeItem(probeKey);
              }
            } catch {
              // ignore probe cleanup error
            }
          }
        }
      }
      this.compactLocalStorageForId(storage, incoming);
      const afterCompact = this.readSingleLocalStorageEntry(storage, incoming.id);
      if (afterCompact && compareMutationVersion(incoming.version, afterCompact.version) <= 0) {
        if (compareMutationVersion(incoming.version, afterCompact.version) < 0) {
          this.applyPersistedEntryToShared(afterCompact);
        }
        return;
      }
      try {
        storage.setItem(opKey, serialized);
        this.shared.degraded = false;
        writeSucceeded = true;
      } catch {
        if (hasBackup) {
          const restored = this.restoreLocalStorageBackupForId(storage, incoming.id, backup);
          if (restored) {
            this.restoreSharedEntryForId(incoming.id, existing);
          } else {
            // 回滚亦失败（如并发写占满配额）：对齐实际持久化视图并通知监听者，避免内存保留幽灵条目
            this.restoreSharedEntryForId(
              incoming.id,
              this.readSingleLocalStorageEntry(storage, incoming.id),
            );
            this.emitOwnListeners();
          }
        }
        if (incoming.kind === "delete") {
          if (this.hasPersistedUpsertNotNewerThan(storage, incoming.id, incoming.version)) {
            throw new Error(`无法删除角色包 "${incoming.id}"：本地存储已满且删除标记写入失败`);
          }
          this.shared.degraded = true;
          return;
        }
        if (hasBackup) {
          throw new Error(`浏览器本地存储空间不足，无法替换角色包 "${incoming.id}"`);
        }
        // storage 可用但配额不足时，首次导入不能静默降级为仅内存成功
        this.shared.records.delete(incoming.id);
        this.shared.tombstones.delete(incoming.id);
        throw new Error(`浏览器本地存储空间不足，无法保存角色包 "${incoming.id}"`);
      }
    }

    if (writeSucceeded) {
      this.compactLocalStorageForId(storage, incoming);
    }

    try {
      const verified = this.readSingleLocalStorageEntry(storage, incoming.id);
      if (verified && compareMutationVersion(verified.version, incoming.version) > 0) {
        this.applyPersistedEntryToShared(verified);
        return;
      }
      const memVer = this.currentVersionOf(incoming.id);
      if (memVer && compareMutationVersion(memVer, incoming.version) > 0) {
        const winner = this.getSharedEntry(incoming.id);
        if (winner) {
          const winnerKey = this.opStorageKey(winner.id, winner.version);
          if (!storage.getItem(winnerKey)) {
            storage.setItem(winnerKey, JSON.stringify(winner));
          }
        }
      }
    } catch {
      // 不可变 `:op:` 键已写入成功，忽略后续校验异常
    }
  }

  private async persistLocalStorageEntries(entries: PersistedPackEntry[]): Promise<void> {
    for (const incoming of entries) {
      if (this.disposed) return;
      const lockName = `rea-clack-ls:${this.storageKey}`;
      await withStorageEntryLock(lockName, () => {
        if (this.disposed) return;
        const storage = getSafeLocalStorage();
        if (!storage) {
          this.shared.degraded = true;
          return;
        }
        this.persistLocalStorageEntry(storage, incoming);
      });
    }
  }

  private readAllIdbEntries(db: IDBDatabase): Promise<PersistedPackEntry[] | null> {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const store = tx.objectStore(STORE_NAME);
        const req = store.getAll();
        req.onsuccess = () => {
          const rawList = Array.isArray(req.result) ? (req.result as unknown[]) : [];
          const out: PersistedPackEntry[] = [];
          for (const item of rawList) {
            const entry = normalizePersistedEntry(item);
            if (entry) out.push(entry);
          }
          resolve(out);
        };
        req.onerror = () => resolve(null);
      } catch {
        resolve(null);
      }
    });
  }

  private readIdbEntry(
    db: IDBDatabase,
    id: string,
  ): Promise<PersistedPackEntry | null | "error"> {
    return new Promise((resolve) => {
      try {
        const tx = db.transaction(STORE_NAME, "readonly");
        const req = tx.objectStore(STORE_NAME).get(id);
        req.onsuccess = () => resolve(normalizePersistedEntry(req.result));
        req.onerror = () => resolve("error");
      } catch {
        resolve("error");
      }
    });
  }

  private persistIdbEntries(
    db: IDBDatabase,
    entries: PersistedPackEntry[],
  ): Promise<PersistedPackEntry[]> {
    return new Promise((resolve, reject) => {
      try {
        const tx = db.transaction(STORE_NAME, "readwrite");
        const store = tx.objectStore(STORE_NAME);
        const winnersToApply: PersistedPackEntry[] = [];
        for (const incoming of entries) {
          const getReq = store.get(incoming.id);
          getReq.onsuccess = () => {
            const existing = normalizePersistedEntry(getReq.result);
            if (existing && compareMutationVersion(incoming.version, existing.version) <= 0) {
              if (compareMutationVersion(incoming.version, existing.version) < 0) {
                winnersToApply.push(existing);
              }
              return;
            }
            try {
              store.put(incoming);
            } catch (err) {
              try {
                tx.abort();
              } catch {
                // ignore abort errors
              }
              reject(err);
            }
          };
        }
        tx.oncomplete = () => resolve(winnersToApply);
        tx.onerror = () => reject(tx.error ?? new Error("IndexedDB 写入失败"));
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB 事务中止"));
      } catch (err) {
        reject(err);
      }
    });
  }

  private async persistEntries(entries: PersistedPackEntry[]): Promise<void> {
    if (entries.length === 0 || this.disposed) return;
    const deduped = new Map<string, PersistedPackEntry>();
    for (const entry of entries) {
      const cur = deduped.get(entry.id);
      if (!cur || compareMutationVersion(entry.version, cur.version) > 0) {
        deduped.set(entry.id, entry);
      }
    }
    const batch = Array.from(deduped.values());
    const db = await this.openDb();
    if (this.disposed) return;
    if (!db) {
      await this.persistLocalStorageEntries(batch);
      return;
    }
    const winnersToApply = await this.persistIdbEntries(db, batch);
    for (const winner of winnersToApply) {
      this.applyPersistedEntryToShared(winner);
    }
  }

  private async getAllRecords(): Promise<StoredPackRecord[]> {
    await this.hydratePromise;
    const db = await this.openDb();
    if (!db) {
      this.readLocalStorageEntries();
      return Array.from(this.shared.records.values());
    }
    const entries = await this.readAllIdbEntries(db);
    if (!entries) {
      this.readLocalStorageEntries();
      return Array.from(this.shared.records.values());
    }
    for (const entry of entries) {
      this.applyPersistedEntryToShared(entry);
    }
    return Array.from(this.shared.records.values());
  }

  private async getRecord(id: string): Promise<StoredPackRecord | undefined> {
    await this.hydratePromise;
    const db = await this.openDb();
    if (!db) {
      this.readLocalStorageEntries();
      return this.shared.records.get(id);
    }
    const entry = await this.readIdbEntry(db, id);
    if (entry === "error") {
      this.readLocalStorageEntries();
      return this.shared.records.get(id);
    }
    if (entry) {
      this.applyPersistedEntryToShared(entry);
    }
    return this.shared.records.get(id);
  }

  async listPacks(): Promise<PetPackSummary[]> {
    const records = await this.getAllRecords();
    return records
      .map((r) => r.summary)
      .sort((a, b) => a.id.localeCompare(b.id));
  }

  async readPack(id: string): Promise<ReapetBundleV1> {
    const rec = await this.getRecord(id);
    if (!rec) {
      throw new Error(`未找到角色包: "${id}"`);
    }
    return rec.bundle;
  }

  async importPack(bundle: ReapetBundleV1): Promise<PetPackSummary> {
    const check = validateReapetBundle(bundle);
    if (!check.ok) {
      throw new Error(check.error);
    }
    const { manifest } = check;
    if (isBuiltinPetId(manifest.id) || manifest.id === "huangzongzi") {
      throw new Error(`内置角色 ID "${manifest.id}" 受保护，请修改 manifest.id 后再导入`);
    }

    await this.hydratePromise;
    const summary = toSummary(bundle);
    const version = this.nextVersion("upsert");
    const record: StoredPackRecord = {
      id: manifest.id,
      summary,
      bundle,
      updatedAt: version.ts,
      version,
    };
    const entry = makeUpsertEntry(record);
    await this.persistEntries([entry]);
    this.applyPersistedEntryToShared(entry);
    this.notifyUpsert(record);
    return summary;
  }

  async exportPack(id: string): Promise<ReapetBundleV1> {
    if (isBuiltinPetId(id)) {
      return buildBuiltinReapetBundle(id, this.basePetsUrl);
    }
    const bundle = await this.readPack(id);
    return {
      ...bundle,
      exportedAt: new Date().toISOString(),
    };
  }

  async deletePack(id: string): Promise<void> {
    if (isBuiltinPetId(id)) {
      throw new Error(`内置角色 "${id}" 不可删除`);
    }
    await this.hydratePromise;
    const version = this.nextVersion("delete");
    const entry = makeDeleteEntry(id, version);
    await this.persistEntries([entry]);
    this.applyPersistedEntryToShared(entry);
    this.notifyDelete(id, version);
  }

  async onPacksChanged(cb: () => void): Promise<() => void> {
    this.ownListeners.add(cb);
    this.shared.listeners.add(cb);
    return () => {
      this.ownListeners.delete(cb);
      this.shared.listeners.delete(cb);
    };
  }

  dispose(): void {
    this.disposed = true;
    for (const cb of this.ownListeners) {
      this.shared.listeners.delete(cb);
    }
    this.ownListeners.clear();
    if (this.channel) {
      this.channel.close();
      this.channel = null;
    }
    if (this.storageHandler && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("storage", this.storageHandler);
      this.storageHandler = null;
    }
  }
}
