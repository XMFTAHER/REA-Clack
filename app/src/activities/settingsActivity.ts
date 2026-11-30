// 设置任务编排 Activity:
// 负责设置加载、补丁校验与并发覆盖防护、防抖缩放、状态监听及隐私授权/重启任务流。
// 严禁直接导入外部适配器、视图层或桌面运行时 SDK。

import type { SettingsGateway } from "../ports";
import type { PanelStatus, Settings } from "../types/protocol";
import { DEFAULT_SETTINGS, mergeSettings, sanitizeSettingsPatch } from "../types/settings";

export { sanitizeSettingsPatch };

export interface SettingsActivityListener {
  onSettings?(settings: Settings): void;
  onStatus?(status: PanelStatus): void;
  onToast?(message: string): void;
}

/** 将后端拒绝错误（字符串或 Error 实例）提取为用户可读的提示文本 */
export function formatActionError(err: unknown, fallback = "操作未完成，请重试"): string {
  if (typeof err === "string" && err.trim().length > 0) return err;
  if (err instanceof Error && err.message.trim().length > 0) return err.message;
  return fallback;
}

export class SettingsActivity {
  private settings: Settings = { ...DEFAULT_SETTINGS };
  private status: PanelStatus | null = null;
  private pendingId = 0;
  private latestSettingsRev = 0;
  private latestStatusRev = 0;
  private scaleTimer: ReturnType<typeof setTimeout> | null = null;
  private requestingPermission = false;
  private restarting = false;
  private restartScheduled = false;
  private disposed = false;
  private unlisteners: Array<() => void> = [];
  private listeners = new Set<SettingsActivityListener>();

  constructor(private readonly gateway: SettingsGateway) {}

  getSettings(): Readonly<Settings> {
    return this.settings;
  }

  getStatus(): Readonly<PanelStatus> | null {
    return this.status;
  }

  subscribe(listener: SettingsActivityListener): () => void {
    this.listeners.add(listener);
    listener.onSettings?.({ ...this.settings });
    if (this.status) listener.onStatus?.(this.status);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emitSettings(s: Settings): void {
    for (const l of this.listeners) l.onSettings?.({ ...s });
  }

  private emitStatus(st: PanelStatus): void {
    for (const l of this.listeners) l.onStatus?.(st);
  }

  private emitToast(msg: string): void {
    for (const l of this.listeners) l.onToast?.(msg);
  }

  private acceptSettings(incoming: Settings, reqId?: number): boolean {
    const rev = typeof incoming.revision === "number" ? incoming.revision : null;
    if (rev !== null) {
      if (rev < this.latestSettingsRev) return false;
      this.latestSettingsRev = rev;
    } else if (typeof reqId === "number" && reqId !== this.pendingId) {
      return false;
    }
    const normalized = mergeSettings(DEFAULT_SETTINGS, incoming);
    if (rev !== null) normalized.revision = rev;
    this.settings = normalized;
    this.emitSettings(this.settings);
    return true;
  }

  private acceptStatus(incoming: PanelStatus): boolean {
    const rev = typeof incoming.revision === "number" ? incoming.revision : null;
    if (rev !== null) {
      if (rev < this.latestStatusRev) return false;
      this.latestStatusRev = rev;
    }
    this.status = incoming;
    this.emitStatus(incoming);
    return true;
  }

  async load(): Promise<void> {
    if (this.disposed) return;
    try {
      const unSettings = await this.gateway.onSettings((s) => {
        if (this.disposed) return;
        this.acceptSettings(s);
      });
      if (this.disposed) {
        unSettings();
        return;
      }
      this.unlisteners.push(unSettings);

      const unStatus = await this.gateway.onStatus((st) => {
        if (this.disposed) return;
        this.acceptStatus(st);
      });
      if (this.disposed) {
        unStatus();
        return;
      }
      this.unlisteners.push(unStatus);

      const state = await this.gateway.getSettingsState();
      if (this.disposed) return;
      this.acceptSettings(state.settings);
      this.acceptStatus(state.input);
    } catch (err) {
      console.error(err);
      if (!this.disposed) this.emitToast("设置加载失败，请重试");
    }
  }

  /** 提交设置补丁:按单调 revision（无 revision 时按请求代际）防止乱序覆盖;失败回滚当前值 */
  async updatePatch(rawPatch: Record<string, unknown>): Promise<void> {
    if (this.disposed) return;
    const sanitized = sanitizeSettingsPatch(rawPatch);
    if (Object.keys(sanitized).length === 0) return;

    const id = ++this.pendingId;
    try {
      const normalized = await this.gateway.updateSettings(sanitized);
      if (this.disposed) return;
      this.acceptSettings(normalized, id);
    } catch (err) {
      console.error(err);
      if (id === this.pendingId && !this.disposed) {
        this.emitToast(formatActionError(err));
        this.emitSettings(this.settings);
      }
    }
  }

  /** 防抖缩放提交(140ms) */
  scheduleScale(percent: number): void {
    if (this.disposed) return;
    if (this.scaleTimer !== null) globalThis.clearTimeout(this.scaleTimer);
    this.scaleTimer = globalThis.setTimeout(() => {
      this.scaleTimer = null;
      void this.updatePatch({ scale: percent / 100 });
    }, 140);
  }

  /** 取消挂起缩放并重置为 100% */
  async resetScale(): Promise<void> {
    if (this.scaleTimer !== null) {
      globalThis.clearTimeout(this.scaleTimer);
      this.scaleTimer = null;
    }
    await this.updatePatch({ scale: 1 });
  }

  async resetPosition(): Promise<void> {
    try {
      await this.gateway.resetPosition();
      if (!this.gateway.isNative && !this.disposed) {
        this.emitToast("桌宠位置已重置（预览模式）");
      }
    } catch (err) {
      console.error(err);
      if (!this.disposed) this.emitToast(formatActionError(err));
    }
  }

  async requestInputPermission(): Promise<void> {
    if (this.disposed || this.requestingPermission) return;
    const perm = this.status?.permissions;
    if (perm && (perm.canRequestPermission === false || !perm.supported)) {
      this.emitToast("当前环境不支持主动请求输入监控授权，请尝试重启应用");
      return;
    }
    this.requestingPermission = true;
    try {
      const st = await this.gateway.requestInputPermission();
      if (this.disposed) return;
      if (st) {
        this.acceptStatus(st);
      }
      if (this.gateway.isNative) {
        // 必须基于通过版本门控后的最新当前状态生成提示，禁止用陈旧响应覆盖高版本提示
        const eff = this.status ?? st;
        if (eff?.permissions.listenerRunning) {
          this.emitToast("输入监控权限已生效");
        } else if (eff && (eff.permissions.inputMonitoring || eff.permissions.accessibility)) {
          this.emitToast("已检测到系统授权，请点击「重启应用」使监听生效");
        } else {
          this.emitToast("已触发系统授权并尝试打开「输入监控」；若未弹窗，请移除旧项后重新勾选并重启");
        }
      } else if (!st) {
        this.emitToast("已在系统层面触发输入监控授权（预览模式）");
      }
    } catch (err) {
      console.error(err);
      if (!this.disposed) this.emitToast(formatActionError(err));
    } finally {
      this.requestingPermission = false;
    }
  }

  async openPrivacySettings(): Promise<void> {
    const perm = this.status?.permissions;
    if (perm && (perm.canOpenPrivacySettings === false || !perm.supported)) {
      this.emitToast("当前系统不支持打开输入监控设置，请检查系统权限或尝试重启应用");
      return;
    }
    try {
      await this.gateway.openPrivacySettings();
      if (this.disposed) return;
      if (this.gateway.isNative) {
        this.emitToast("已打开系统「输入监控」设置，勾选授权后请点击「重启应用」");
      } else {
        this.emitToast("正在打开系统设置 → 输入监控（预览模式）");
      }
    } catch (err) {
      console.error(err);
      if (!this.disposed) this.emitToast(formatActionError(err));
    }
  }

  async restartApp(): Promise<void> {
    if (this.disposed || this.restarting || this.restartScheduled) return;
    this.restarting = true;
    try {
      await this.gateway.restartApp();
      if (this.disposed) return;
      if (this.gateway.isNative) {
        this.restartScheduled = true;
        this.emitToast("已安排重启应用，请稍候…");
      } else {
        this.emitToast("已触发重启应用（预览模式）");
      }
    } catch (err) {
      console.error(err);
      if (!this.disposed) this.emitToast(formatActionError(err));
    } finally {
      this.restarting = false;
    }
  }

  async quitApp(): Promise<void> {
    if (!this.gateway.isNative) {
      this.emitToast("浏览器预览模式下无法退出桌面应用");
      return;
    }
    try {
      await this.gateway.quitApp();
    } catch (err) {
      console.error(err);
      if (!this.disposed) this.emitToast(formatActionError(err));
    }
  }

  async closeWindow(): Promise<void> {
    if (!this.gateway.isNative || this.disposed) return;
    try {
      await this.gateway.closeWindow();
    } catch (err) {
      console.error(err);
      if (!this.disposed) this.emitToast(formatActionError(err, "关闭设置窗口失败"));
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.scaleTimer !== null) {
      globalThis.clearTimeout(this.scaleTimer);
      this.scaleTimer = null;
    }
    for (const un of this.unlisteners) un();
    this.unlisteners = [];
    this.listeners.clear();
    this.gateway.dispose();
  }
}
