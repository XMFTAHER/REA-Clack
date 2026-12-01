// 设置面板视图 Presentation:Soft-Clay Warm Studio 风格，五个分区(通用/动画/声音/隐私/关于)
// 纯渲染与用户交互意图绑定，通过 SettingsActivity 编排业务任务，不触碰 IPC。

import type { SettingsActivity } from "../activities/settingsActivity";
import type { PetPackSummary } from "../types/petManifest";
import type { PanelStatus, Settings } from "../types/protocol";
import { APP_VERSION } from "../types/protocol";

const NAV_ICONS: Record<string, string> = {
  general: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.79 1 1.51 1H21a2 2 0 0 1 0 4h-.09c-.72 0-1.25.4-1.51 1Z"/></svg>`,
  animation: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 4.7L18.6 9.6l-4.7 1.9L12 16.2l-1.9-4.7L5.4 9.6l4.7-1.9L12 3z"/><path d="M5 17l.9 2.1L8 20l-2.1.9L5 23l-.9-2.1L2 20l2.1-.9L5 17z"/><path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15z"/></svg>`,
  sound: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"/><path d="M15.54 8.46a5 5 0 0 1 0 7.07"/><path d="M19.07 4.93a10 10 0 0 1 0 14.14"/></svg>`,
  privacy: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>`,
  about: `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>`,
};

function bingoAvatarSvg(uid: string, size = 44): string {
  return `
<svg viewBox="0 0 64 64" width="${size}" height="${size}" aria-hidden="true">
  <defs>
    <radialGradient id="bAvaBun-${uid}" cx="0.38" cy="0.35" r="0.72">
      <stop offset="0%" stop-color="#FAD0AB"/>
      <stop offset="55%" stop-color="#E5A77D"/>
      <stop offset="100%" stop-color="#A8694B"/>
    </radialGradient>
    <linearGradient id="bAvaCream-${uid}" x1="0.3" y1="0" x2="0.7" y2="1">
      <stop offset="0%" stop-color="#FFFFFF"/>
      <stop offset="100%" stop-color="#E5DCEB"/>
    </linearGradient>
  </defs>
  <path d="M8,40 C9,31 19,27 32,27 C45,27 55,31 56,40 C57,49 52,55 32,55 C12,55 7,49 8,40 Z" fill="url(#bAvaBun-${uid})"/>
  <path d="M8,39 C7,34 11,29 16,27 C17,22 22,16 28,15 C27,19 28,23 31,26 C35,22 40,18 44,17 C43,20 44,22 46,23 C50,18 54,14 57,12 C58,18 57,24 55,29 C58,31 59,36 57,40 C52,41 44,37 40,35 C36,37 28,37 24,35 C19,38 11,41 8,39 Z" fill="url(#bAvaCream-${uid})"/>
  <ellipse cx="23.5" cy="42" rx="2.4" ry="3.3" fill="#462826"/>
  <ellipse cx="40.5" cy="42" rx="2.4" ry="3.3" fill="#462826"/>
  <circle cx="22.8" cy="40.8" r="0.9" fill="#FFF"/>
  <circle cx="39.8" cy="40.8" r="0.9" fill="#FFF"/>
  <ellipse cx="19" cy="46.2" rx="3.2" ry="1.6" fill="#EB958D" opacity="0.8"/>
  <ellipse cx="45" cy="46.2" rx="3.2" ry="1.6" fill="#EB958D" opacity="0.8"/>
  <path d="M29,44 Q32,48 35,44 Q35,48.5 32,49.5 Q29,48.5 29,44 Z" fill="#5D3033"/>
  <circle cx="15" cy="50.5" r="5.2" fill="#F8F5FA" stroke="#D5CEDD" stroke-width="0.8"/>
  <circle cx="49" cy="50.5" r="5.2" fill="#F8F5FA" stroke="#D5CEDD" stroke-width="0.8"/>
</svg>`;
}

const PIG_AVATAR_SVG = `
<svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
  <ellipse cx="18" cy="20" rx="7" ry="10" transform="rotate(-20 18 20)" fill="#F9B5C9" stroke="#C96A88" stroke-width="1.5"/>
  <ellipse cx="46" cy="20" rx="7" ry="10" transform="rotate(20 46 20)" fill="#F9B5C9" stroke="#C96A88" stroke-width="1.5"/>
  <circle cx="32" cy="36" r="20" fill="#FFD3E1" stroke="#C96A88" stroke-width="1.5"/>
  <ellipse cx="32" cy="40" rx="8.5" ry="6" fill="#FF9EB9" stroke="#C96A88" stroke-width="1.2"/>
  <circle cx="29" cy="40" r="1.5" fill="#9E4260"/>
  <circle cx="35" cy="40" r="1.5" fill="#9E4260"/>
  <circle cx="23.5" cy="33" r="2.6" fill="#462826"/>
  <circle cx="40.5" cy="33" r="2.6" fill="#462826"/>
  <circle cx="22.8" cy="32" r="0.9" fill="#FFF"/>
  <circle cx="39.8" cy="32" r="0.9" fill="#FFF"/>
  <ellipse cx="19" cy="40" rx="3.4" ry="1.8" fill="#FF8AA8" opacity="0.6"/>
  <ellipse cx="45" cy="40" rx="3.4" ry="1.8" fill="#FF8AA8" opacity="0.6"/>
</svg>`;

const BLACK_CAT_AVATAR_SVG = `
<svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
  <path d="M16,28 L14,12 L27,21 Q32,19 37,21 L50,12 L48,28 C53,33 54,44 48,50 C43,54 38,55 32,55 C26,55 21,54 16,50 C10,44 11,33 16,28 Z" fill="#232026" stroke="#39353F" stroke-width="1.5"/>
  <ellipse cx="24" cy="37" rx="3.2" ry="3.6" fill="#E5F672"/>
  <ellipse cx="40" cy="37" rx="3.2" ry="3.6" fill="#E5F672"/>
  <ellipse cx="24" cy="37" rx="1.2" ry="2.4" fill="#18161B"/>
  <ellipse cx="40" cy="37" rx="1.2" ry="2.4" fill="#18161B"/>
  <path d="M29.5,42 Q32,44.5 34.5,42" fill="none" stroke="#9B949A" stroke-width="1.6" stroke-linecap="round"/>
  <circle cx="19" cy="51" r="4.4" fill="#232026" stroke="#3E3945" stroke-width="1.2"/>
  <circle cx="45" cy="51" r="4.4" fill="#232026" stroke="#3E3945" stroke-width="1.2"/>
</svg>`;

const SIAMESE_CAT_AVATAR_SVG = `
<svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
  <path d="M16,28 L14,12 L27,21 Q32,19 37,21 L50,12 L48,28 C53,33 54,44 48,50 C43,54 38,55 32,55 C26,55 21,54 16,50 C10,44 11,33 16,28 Z" fill="#EFE3D0" stroke="#786352" stroke-width="1.5"/>
  <path d="M15,24 L14,12 L26,20 Z" fill="#463328"/>
  <path d="M49,24 L50,12 L38,20 Z" fill="#463328"/>
  <ellipse cx="32" cy="39" rx="12.5" ry="9" fill="#4B372B" opacity="0.92"/>
  <ellipse cx="24.5" cy="37.5" rx="3.1" ry="3.4" fill="#69D1FF"/>
  <ellipse cx="39.5" cy="37.5" rx="3.1" ry="3.4" fill="#69D1FF"/>
  <ellipse cx="24.5" cy="37.5" rx="1.1" ry="2.2" fill="#241914"/>
  <ellipse cx="39.5" cy="37.5" rx="1.1" ry="2.2" fill="#241914"/>
  <path d="M29.5,42.5 Q32,44.8 34.5,42.5" fill="none" stroke="#D8C8B4" stroke-width="1.5" stroke-linecap="round"/>
  <circle cx="19" cy="51" r="4.4" fill="#463328"/>
  <circle cx="45" cy="51" r="4.4" fill="#463328"/>
</svg>`;

const GENERIC_PET_AVATAR_SVG = `
<svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
  <circle cx="32" cy="34" r="19" fill="#F4EBE1" stroke="#A68B73" stroke-width="1.5"/>
  <circle cx="24.5" cy="32" r="2.6" fill="#3E3229"/>
  <circle cx="39.5" cy="32" r="2.6" fill="#3E3229"/>
  <path d="M28,39 Q32,43 36,39" fill="none" stroke="#7A5E48" stroke-width="1.8" stroke-linecap="round"/>
</svg>`;

const SAFE_AVATAR_URL_RE = /^(?:\/assets\/[a-zA-Z0-9._/-]+|blob:[^"'\s<>]+|data:image\/(?:png|jpeg|jpg|webp|gif|svg\+xml)(?:;charset=[^;,]+)?;base64,[a-zA-Z0-9+/=\s]+|data:image\/svg\+xml;charset=utf-8,[^"'\s<>]+)$/i;

function isSafeAvatarUrl(url: string | undefined): url is string {
  return typeof url === "string" && SAFE_AVATAR_URL_RE.test(url);
}

function fallbackAvatarSvgForId(id: string): string {
  if (id === "bingo") return bingoAvatarSvg("card", 44);
  if (id === "pig") return PIG_AVATAR_SVG;
  if (id === "black") return BLACK_CAT_AVATAR_SVG;
  if (id === "siamese" || id === "huangzongzi") return SIAMESE_CAT_AVATAR_SVG;
  return GENERIC_PET_AVATAR_SVG;
}

function capabilityBadgesFor(pet: PetPackSummary): string[] {
  const badges: string[] = [];
  if (!pet.builtin) badges.push("自定义");
  if (pet.manifest.capabilities.pawIK) badges.push("IK 敲击");
  if (pet.manifest.capabilities.lipSync) badges.push("口型");
  if (pet.manifest.capabilities.dragPhysics) badges.push("拖拽物理");
  return badges;
}

const ANIMATION_SWITCHES: { key: keyof Settings; label: string; note: string }[] = [
  { key: "animationEnabled", label: "启用实时动画", note: "关闭后仅展示静止姿态，进一步降低 CPU/GPU 占用" },
  { key: "reducedMotion", label: "减少动态效果", note: "减弱弹跳、呼吸与弹性摆动，保留敲击响应" },
  { key: "idleSleepEnabled", label: "空闲自动入睡", note: "长时间无键鼠操作后，桌宠会闭眼打瞌睡" },
  { key: "handoverAnimation", label: "角色交接动画", note: "双猫切换保留对峙交接，其余角色播放推走抢座演出" },
  { key: "showKeyLabels", label: "键帽刻字", note: "在桌面虚拟键盘上展示按键字符" },
  { key: "showKeyBubbles", label: "按键气泡提示", note: "敲击键盘或鼠标时在上方浮现键名气泡" },
];

const TOGGLE_ROW = (key: string, label: string, note: string, extraClass = ""): string => `
  <div class="pref-row">
    <div class="pref-text">
      <span class="pref-label" id="label-${key}">${label}</span>
      <p>${note}</p>
    </div>
    <button class="switch ${extraClass}" type="button" role="switch" aria-checked="false" data-setting="${key}" aria-labelledby="label-${key}">
      <span></span>
    </button>
  </div>`;

export interface PrivacyBannerPresentation {
  badgeText: string;
  tone: "neutral" | "ready" | "warning" | "privacy";
  detailText: string;
  showActions: boolean;
  showRequestPermissionButton: boolean;
  showOpenPrivacyButton: boolean;
  showRestartButton: boolean;
}

/** 隐私状态卡片纯状态投影:确保徽章仅展示简短状态词，完整排障指引独占详情段落，并按平台能力显隐按钮 */
export function derivePrivacyBannerPresentation(
  current: Partial<Settings>,
  status: PanelStatus | null,
): PrivacyBannerPresentation {
  const syncOn = Boolean(current.inputSyncEnabled);
  const paused = Boolean(status?.paused ?? current.paused);
  const perm = status?.permissions ?? null;
  const rawMessage = perm?.message?.trim() ?? "";
  const canRequest = perm ? (perm.canRequestPermission ?? perm.supported) : false;
  const canOpenPrivacy = perm ? (perm.canOpenPrivacySettings ?? perm.supported) : false;
  const showActions = Boolean(syncOn && perm && perm.supported && !perm.listenerRunning && !paused);
  const showRequestPermissionButton = showActions && canRequest;
  const showOpenPrivacyButton = showActions && canOpenPrivacy;
  const showRestartButton = showActions;

  let badgeText: string;
  let tone: PrivacyBannerPresentation["tone"] = "neutral";

  if (!perm) {
    badgeText = "检测中";
  } else if (!perm.supported) {
    badgeText = "系统不支持";
  } else if (!syncOn) {
    badgeText = "已关闭";
  } else if (paused) {
    badgeText = "已暂停";
  } else if (perm.listenerRunning) {
    if (status?.systemPrivacy) {
      badgeText = "安全输入保护";
      tone = "privacy";
    } else {
      badgeText = "运行中";
      tone = "ready";
    }
  } else if (perm.inputMonitoring || perm.accessibility) {
    badgeText = rawMessage.length > 0 ? "监听未启动" : "正在连接";
    tone = "warning";
  } else {
    badgeText = canRequest || canOpenPrivacy ? "待授权输入监控" : "监听未启动";
    tone = "warning";
  }

  let detailText: string;
  if (!syncOn) {
    detailText = "请开启下方「全局输入同步」以启用键盘/鼠标联动（仅本地处理）";
  } else if (perm && !perm.supported) {
    detailText = rawMessage || "当前运行环境不支持系统级全局键鼠监听";
  } else if (showActions) {
    detailText =
      rawMessage ||
      (canRequest || canOpenPrivacy
        ? "需要 macOS「输入监控」权限；若重装后已勾选仍无反应，请移除或取消勾选后重新添加并重启"
        : "全局输入监听未能启动，请检查系统权限或尝试重启应用");
  } else if (paused) {
    detailText = "全局输入同步已暂停，恢复同步后将继续实时响应键鼠操作";
  } else if (status?.systemPrivacy) {
    detailText = "系统当前处于密码框等安全输入状态，已自动暂停键盘反馈以保障安全";
  } else {
    detailText = rawMessage || "所有键鼠信号仅在本地内存中处理，零联网上传";
  }

  return {
    badgeText,
    tone,
    detailText,
    showActions,
    showRequestPermissionButton,
    showOpenPrivacyButton,
    showRestartButton,
  };
}

export class SettingsView {
  private current: Settings = {} as Settings;
  private pets: PetPackSummary[] = [];
  private lastStatus: PanelStatus | null = null;
  private toastTimer: ReturnType<typeof setTimeout> | null = null;
  private unsubscribeActivity: () => void;
  private readonly listenersAbort = new AbortController();
  private gridAbort: AbortController | null = null;
  private disposed = false;

  constructor(
    private readonly root: HTMLElement,
    private readonly activity: SettingsActivity,
  ) {
    this.render();
    this.unsubscribeActivity = this.activity.subscribe({
      onSettings: (s) => this.setSettings(s),
      onStatus: (st) => this.setStatus(st),
      onPets: (pets) => this.setPets(pets),
      onToast: (msg) => this.toast(msg),
    });
  }

  private render(): void {
    this.root.innerHTML = `
    <div class="panel">
      <aside class="side">
        <div class="side-brand">
          <div class="side-avatar">${bingoAvatarSvg("side", 28)}</div>
          <div class="side-title">
            <h2>设置</h2>
            <span>偏好与控制</span>
          </div>
        </div>
        <nav aria-label="设置分类">
          <button type="button" data-page="general" aria-current="page">${NAV_ICONS.general}<span>通用</span></button>
          <button type="button" data-page="animation">${NAV_ICONS.animation}<span>动画</span></button>
          <button type="button" data-page="sound">${NAV_ICONS.sound}<span>声音</span></button>
          <button type="button" data-page="privacy">${NAV_ICONS.privacy}<span>隐私</span></button>
          <button type="button" data-page="about">${NAV_ICONS.about}<span>关于</span></button>
        </nav>
        <footer class="side-footer">
          <div class="side-meta">
            <strong>REA Clack Pet</strong>
            <span>v${APP_VERSION}</span>
          </div>
          <button type="button" class="quit-btn" id="quit" title="退出应用">退出应用</button>
        </footer>
      </aside>

      <main class="scroll">
        <section id="page-general">
          <header class="page-head">
            <h1>通用</h1>
            <p>选择桌宠角色并调整窗口外观与交互方式</p>
          </header>

          <div class="char-section-head">
            <div class="section-label">桌宠角色</div>
            <div class="char-toolbar">
              <input type="file" id="import-pet-input" accept=".reapet,application/json" hidden />
              <button type="button" class="btn btn-import" id="btn-import-pet">导入品种 (.reapet)</button>
            </div>
          </div>
          <div class="char-grid" id="char-grid" role="radiogroup" aria-label="桌宠角色"></div>

          <div class="section-label">窗口与显示</div>
          <div class="group">
            ${TOGGLE_ROW("alwaysOnTop", "窗口置顶", "让桌宠始终显示在其他应用窗口上方")}
            ${TOGGLE_ROW("clickThrough", "鼠标穿透", "忽略桌宠本身点击以操作后方窗口，可通过右下角「恢复」按钮找回")}
            <div class="pref-row pref-row-stack">
              <div class="pref-slider-head">
                <div class="pref-text">
                  <label class="pref-label" for="scale">桌宠缩放</label>
                  <p>按比例调整主窗口内角色与外设整体大小</p>
                </div>
                <div class="slider-readout">
                  <button type="button" class="mini-reset" id="reset-scale" hidden>恢复默认</button>
                  <output class="pill-val" id="scale-val" for="scale">100%</output>
                </div>
              </div>
              <div class="slider-track-wrap">
                <input id="scale" type="range" min="65" max="140" step="5" value="100" />
                <div class="slider-ticks"><span>65%</span><span>100%</span><span>140%</span></div>
              </div>
            </div>
            <div class="pref-row">
              <div class="pref-text">
                <span class="pref-label">窗口位置</span>
                <p>将桌宠移回主屏幕居中可见区域</p>
              </div>
              <button class="btn" type="button" id="reset-pos">重置位置</button>
            </div>
          </div>
          <p class="note">提示：显示 / 隐藏桌宠、快速换宠与切换单色托盘图标也可随时通过顶部菜单栏托盘操作。</p>
        </section>

        <section id="page-animation" hidden>
          <header class="page-head">
            <h1>动画</h1>
            <p>控制桌宠物理表现、休息入睡与虚拟键盘反馈</p>
          </header>
          <div class="group">
            ${ANIMATION_SWITCHES.map((s) => TOGGLE_ROW(s.key, s.label, s.note)).join("")}
          </div>
        </section>

        <section id="page-sound" hidden>
          <header class="page-head">
            <h1>声音</h1>
            <p>分别定制机械键盘与鼠标点击的合成音效</p>
          </header>

          <div class="group device-card">
            ${TOGGLE_ROW("keyboardSound", "键盘音效", "按下键盘按键时播放清脆反馈（长按不重复触发）")}
            <div class="device-controls" id="kb-controls">
              <div class="control-block">
                <span class="sub-label">轴体音色</span>
                <div class="seg-group" role="group" aria-label="键盘音色">
                  <button type="button" class="seg-btn" data-kb-tone="mx-clear" aria-pressed="true">MX Clear · 段落感</button>
                  <button type="button" class="seg-btn" data-kb-tone="mx-blue" aria-pressed="false">MX Blue · 清脆</button>
                </div>
              </div>
              <div class="control-block">
                <div class="pref-slider-head">
                  <label class="sub-label" for="kb-vol">音量</label>
                  <output class="pill-val" id="kb-vol-val" for="kb-vol">50%</output>
                </div>
                <input id="kb-vol" type="range" min="0" max="100" value="50" />
              </div>
            </div>
          </div>

          <div class="group device-card">
            ${TOGGLE_ROW("mouseSound", "鼠标音效", "点击鼠标按键时播放清脆或低沉微动声")}
            <div class="device-controls" id="ms-controls">
              <div class="control-block">
                <span class="sub-label">微动音色</span>
                <div class="seg-group" role="group" aria-label="鼠标音色">
                  <button type="button" class="seg-btn" data-ms-tone="crisp" aria-pressed="true">清脆点击</button>
                  <button type="button" class="seg-btn" data-ms-tone="g502" aria-pressed="false">低沉点击</button>
                </div>
              </div>
              <div class="control-block">
                <div class="pref-slider-head">
                  <label class="sub-label" for="ms-vol">音量</label>
                  <output class="pill-val" id="ms-vol-val" for="ms-vol">50%</output>
                </div>
                <input id="ms-vol" type="range" min="0" max="100" value="50" />
              </div>
            </div>
          </div>

          <p class="note">全部音效均由本地 Web Audio API 实时程序化合成，不含外部音频文件。</p>
        </section>

        <section id="page-privacy" hidden>
          <header class="page-head">
            <h1>隐私</h1>
            <p>管理全局键鼠监听授权与输入安全保护</p>
          </header>

          <div class="status-banner" id="perm-banner">
            <div class="status-banner-head">
              <span class="pref-label">当前监听状态</span>
              <span class="badge" id="perm-badge" role="status">检测中</span>
            </div>
            <p class="status-banner-detail" id="perm-detail">所有键鼠信号仅在本地内存中处理，零联网上传</p>
            <div class="status-actions" id="perm-actions" hidden>
              <button type="button" class="btn btn-primary" id="btn-req-perm">请求授权</button>
              <button type="button" class="btn" id="btn-open-privacy">打开输入监控设置</button>
              <button type="button" class="btn" id="btn-restart-app">重启应用</button>
            </div>
          </div>

          <div class="group">
            ${TOGGLE_ROW("inputSyncEnabled", "全局输入同步", "开启后，桌宠会随系统全局键盘、鼠标与触控板实时联动", "danger")}
            ${TOGGLE_ROW("paused", "暂停同步", "临时冻结键鼠跟随，让桌宠保持安静休息")}
            ${TOGGLE_ROW("privacyMode", "隐私模式", "仅展示匿名活动动画，隐藏具体按键名称与键帽高亮")}
          </div>

          <p class="note">当系统处于密码框等安全输入状态时，应用会自动暂停键盘反馈以保障安全。</p>
        </section>

        <section id="page-about" hidden>
          <header class="page-head">
            <h1>关于</h1>
            <p>应用版本信息、角色引擎与本地离线运行架构</p>
          </header>

          <div class="about-hero">
            <div class="about-avatar">${bingoAvatarSvg("about", 44)}</div>
            <div class="about-meta">
              <div class="about-title-row">
                <strong>REA Clack Pet</strong>
                <span class="version-pill">v${APP_VERSION}</span>
              </div>
              <p>离线运行的轻量化桌面键鼠同步陪伴宠物，内置 Bingo、粉色小猪、经典双猫，并支持导入 .reapet 自定义角色包。</p>
            </div>
          </div>

          <div class="group">
            <div class="pref-row">
              <div class="pref-text"><span class="pref-label">角色驱动引擎</span><p>自研 WebGL / Canvas 2D 骨骼蒙皮、晶格形变与次级弹簧物理（零外部 SaaS）</p></div>
            </div>
            <div class="pref-row">
              <div class="pref-text"><span class="pref-label">技术栈</span><p>Tauri 2 · Rust · TypeScript · WebGL · Canvas 2D · Web Audio</p></div>
            </div>
            <div class="pref-row">
              <div class="pref-text"><span class="pref-label">开源项目</span><p>github.com/XMFTAHER/REA-Clack</p></div>
            </div>
          </div>
        </section>

        <div class="toast" id="toast" hidden role="alert"></div>
      </main>
    </div>`;

    const { signal } = this.listenersAbort;

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>("[data-page]")) {
      btn.addEventListener("click", () => this.showPage(btn.dataset.page!), { signal });
    }

    const importBtn = this.root.querySelector<HTMLButtonElement>("#btn-import-pet");
    const importInput = this.root.querySelector<HTMLInputElement>("#import-pet-input");
    importBtn?.addEventListener(
      "click",
      () => {
        if (!importInput) return;
        importInput.value = "";
        importInput.click();
      },
      { signal },
    );
    importInput?.addEventListener(
      "change",
      () => {
        const file = importInput.files?.[0];
        if (!file) return;
        void this.activity.importPetPackFile(file);
      },
      { signal },
    );

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>("[data-setting]")) {
      btn.addEventListener(
        "click",
        () => {
          const key = btn.dataset.setting as keyof Settings;
          const active = this.current[key];
          if (typeof active === "boolean") void this.activity.updatePatch({ [key]: !active });
        },
        { signal },
      );
    }

    const scale = this.root.querySelector<HTMLInputElement>("#scale")!;
    scale.addEventListener(
      "input",
      () => {
        (this.root.querySelector("#scale-val") as HTMLOutputElement).textContent = `${scale.value}%`;
        const resetBtn = this.root.querySelector<HTMLButtonElement>("#reset-scale");
        if (resetBtn) resetBtn.hidden = scale.value === "100";
        this.activity.scheduleScale(Number(scale.value));
      },
      { signal },
    );
    this.root.querySelector("#reset-scale")?.addEventListener(
      "click",
      () => {
        void this.activity.resetScale();
      },
      { signal },
    );
    this.root.querySelector("#reset-pos")?.addEventListener(
      "click",
      () => {
        void this.activity.resetPosition();
      },
      { signal },
    );
    this.root.querySelector("#btn-req-perm")?.addEventListener(
      "click",
      () => {
        void this.activity.requestInputPermission();
      },
      { signal },
    );
    this.root.querySelector("#btn-open-privacy")?.addEventListener(
      "click",
      () => {
        void this.activity.openPrivacySettings();
      },
      { signal },
    );
    this.root.querySelector("#btn-restart-app")?.addEventListener(
      "click",
      () => {
        void this.activity.restartApp();
      },
      { signal },
    );

    for (const btn of this.root.querySelectorAll<HTMLButtonElement>("[data-kb-tone]")) {
      btn.addEventListener(
        "click",
        () => {
          void this.activity.updatePatch({ keyboardTone: btn.dataset.kbTone });
        },
        { signal },
      );
    }
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>("[data-ms-tone]")) {
      btn.addEventListener(
        "click",
        () => {
          void this.activity.updatePatch({ mouseTone: btn.dataset.msTone });
        },
        { signal },
      );
    }

    const kbVol = this.root.querySelector<HTMLInputElement>("#kb-vol")!;
    kbVol.addEventListener("change", () => void this.activity.updatePatch({ keyboardVolume: Number(kbVol.value) }), {
      signal,
    });
    kbVol.addEventListener(
      "input",
      () => ((this.root.querySelector("#kb-vol-val") as HTMLOutputElement).textContent = `${kbVol.value}%`),
      { signal },
    );
    const msVol = this.root.querySelector<HTMLInputElement>("#ms-vol")!;
    msVol.addEventListener("change", () => void this.activity.updatePatch({ mouseVolume: Number(msVol.value) }), {
      signal,
    });
    msVol.addEventListener(
      "input",
      () => ((this.root.querySelector("#ms-vol-val") as HTMLOutputElement).textContent = `${msVol.value}%`),
      { signal },
    );

    this.root.querySelector("#quit")?.addEventListener(
      "click",
      () => {
        void this.activity.quitApp();
      },
      { signal },
    );
    if (typeof window !== "undefined") {
      window.addEventListener(
        "keydown",
        (e) => {
          if ((e as KeyboardEvent).key === "Escape") void this.activity.closeWindow();
        },
        { signal },
      );
    }
    this.root.tabIndex = -1;
  }

  private renderPetsGrid(): void {
    const grid = this.root.querySelector<HTMLElement>("#char-grid");
    if (!grid || typeof document === "undefined") return;

    this.gridAbort?.abort();
    this.gridAbort = new AbortController();
    const { signal } = this.gridAbort;
    grid.replaceChildren();

    const activeBreed = this.current.breed === "huangzongzi" ? "siamese" : (this.current.breed ?? "bingo");

    for (const pet of this.pets) {
      const selected = pet.id === activeBreed;
      const card = document.createElement("article");
      card.className = "char-card";
      card.dataset.breed = pet.id;
      card.setAttribute("aria-pressed", String(selected));

      const selectBtn = document.createElement("button");
      selectBtn.type = "button";
      selectBtn.className = "char-select";
      selectBtn.setAttribute("role", "radio");
      selectBtn.setAttribute("aria-checked", String(selected));
      selectBtn.dataset.breedSelect = pet.id;

      const thumb = document.createElement("div");
      thumb.className = "char-thumb";
      if (pet.id === "bingo") thumb.classList.add("char-thumb-bingo");
      else if (pet.id === "pig") thumb.classList.add("char-thumb-pig");

      if (isSafeAvatarUrl(pet.avatarDataUrl)) {
        const img = document.createElement("img");
        img.className = "char-avatar-img";
        img.alt = "";
        img.src = pet.avatarDataUrl;
        thumb.appendChild(img);
      } else {
        thumb.innerHTML = fallbackAvatarSvgForId(pet.id);
      }

      const info = document.createElement("div");
      info.className = "char-info";
      const titleEl = document.createElement("strong");
      titleEl.textContent = pet.name;
      const subEl = document.createElement("span");
      subEl.textContent =
        pet.subtitle ?? (pet.rendererKind === "mesh-rig" ? "2D 骨骼网格" : "程序化猫咪");
      info.appendChild(titleEl);
      info.appendChild(subEl);

      const badges = capabilityBadgesFor(pet);
      if (badges.length > 0) {
        const badgeRow = document.createElement("div");
        badgeRow.className = "char-badges";
        for (const label of badges) {
          const pill = document.createElement("span");
          pill.className = label === "自定义" ? "char-badge is-custom" : "char-badge";
          pill.textContent = label;
          badgeRow.appendChild(pill);
        }
        info.appendChild(badgeRow);
      }

      const check = document.createElement("span");
      check.className = "char-check";
      check.setAttribute("aria-hidden", "true");
      check.textContent = "✓";

      selectBtn.appendChild(thumb);
      selectBtn.appendChild(info);
      selectBtn.appendChild(check);
      selectBtn.addEventListener(
        "click",
        () => {
          void this.activity.updatePatch({ breed: pet.id });
        },
        { signal },
      );

      const actions = document.createElement("div");
      actions.className = "char-card-actions";

      const exportBtn = document.createElement("button");
      exportBtn.type = "button";
      exportBtn.className = "char-action-btn";
      exportBtn.dataset.exportPet = pet.id;
      exportBtn.title = "导出 .reapet 角色包";
      exportBtn.textContent = "导出 .reapet";
      exportBtn.addEventListener(
        "click",
        () => {
          void this.handleExportPet(pet.id);
        },
        { signal },
      );
      actions.appendChild(exportBtn);

      if (!pet.builtin) {
        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "char-action-btn is-danger";
        delBtn.dataset.deletePet = pet.id;
        delBtn.title = "删除自定义角色包";
        delBtn.textContent = "删除";
        delBtn.addEventListener(
          "click",
          () => {
            void this.activity.deletePetPack(pet.id);
          },
          { signal },
        );
        actions.appendChild(delBtn);
      }

      card.appendChild(selectBtn);
      card.appendChild(actions);
      grid.appendChild(card);
    }
  }

  private async handleExportPet(id: string): Promise<void> {
    const bundle = await this.activity.exportPetPack(id);
    if (!bundle || this.disposed || typeof document === "undefined" || typeof Blob === "undefined") return;
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    try {
      const a = document.createElement("a");
      a.href = url;
      a.download = `${id}.reapet`;
      a.click();
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  setPets(pets: PetPackSummary[]): void {
    this.pets = pets;
    this.renderPetsGrid();
  }

  showPage(id: string): void {
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>("[data-page]")) {
      const on = btn.dataset.page === id;
      if (on) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    }
    for (const sec of this.root.querySelectorAll<HTMLElement>("section[id^=page-]")) {
      sec.hidden = sec.id !== `page-${id}`;
    }
  }

  /** 回填归一化设置(以 Activity 确认值为准) */
  setSettings(s: Settings): void {
    this.current = s;
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>("[data-setting]")) {
      const key = btn.dataset.setting as keyof Settings;
      btn.setAttribute("aria-checked", String(Boolean(s[key])));
    }
    const activeBreed = s.breed === "huangzongzi" ? "siamese" : s.breed;
    for (const card of this.root.querySelectorAll<HTMLElement>("[data-breed]")) {
      card.setAttribute("aria-pressed", String(card.dataset.breed === activeBreed));
    }
    for (const radio of this.root.querySelectorAll<HTMLElement>("[data-breed-select]")) {
      radio.setAttribute("aria-checked", String(radio.dataset.breedSelect === activeBreed));
    }
    const scale = this.root.querySelector<HTMLInputElement>("#scale");
    if (scale) {
      const v = Math.round(s.scale * 100);
      scale.value = String(v);
      (this.root.querySelector("#scale-val") as HTMLOutputElement).textContent = `${v}%`;
      const resetBtn = this.root.querySelector<HTMLButtonElement>("#reset-scale");
      if (resetBtn) resetBtn.hidden = v === 100;
    }
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>("[data-kb-tone]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.kbTone === s.keyboardTone));
    }
    for (const btn of this.root.querySelectorAll<HTMLButtonElement>("[data-ms-tone]")) {
      btn.setAttribute("aria-pressed", String(btn.dataset.msTone === s.mouseTone));
    }
    const kbVol = this.root.querySelector<HTMLInputElement>("#kb-vol");
    const msVol = this.root.querySelector<HTMLInputElement>("#ms-vol");
    if (kbVol) kbVol.value = String(s.keyboardVolume);
    if (msVol) msVol.value = String(s.mouseVolume);
    const kbVal = this.root.querySelector<HTMLOutputElement>("#kb-vol-val");
    const msVal = this.root.querySelector<HTMLOutputElement>("#ms-vol-val");
    if (kbVal) kbVal.textContent = `${s.keyboardVolume}%`;
    if (msVal) msVal.textContent = `${s.mouseVolume}%`;

    this.root.querySelector("#kb-controls")?.classList.toggle("is-muted", !s.keyboardSound);
    this.root.querySelector("#ms-controls")?.classList.toggle("is-muted", !s.mouseSound);
    this.syncPrivacyBanner();
  }

  private syncPrivacyBanner(): void {
    const banner = this.root.querySelector<HTMLElement>("#perm-banner");
    const badge = this.root.querySelector<HTMLElement>("#perm-badge");
    const detail = this.root.querySelector<HTMLElement>("#perm-detail");
    const actions = this.root.querySelector<HTMLElement>("#perm-actions");
    if (!banner || !badge || !detail || !actions) return;

    const vm = derivePrivacyBannerPresentation(this.current, this.lastStatus);
    banner.className = vm.tone === "warning" ? "status-banner is-warning" : "status-banner";
    const badgeToneClass =
      vm.tone === "ready"
        ? "is-ready"
        : vm.tone === "warning"
          ? "is-warning"
          : vm.tone === "privacy"
            ? "privacy"
            : "";
    badge.className = badgeToneClass ? `badge ${badgeToneClass}` : "badge";
    badge.textContent = vm.badgeText;
    detail.textContent = vm.detailText;
    actions.hidden = !vm.showActions;
    const reqBtn = this.root.querySelector<HTMLElement>("#btn-req-perm");
    const openBtn = this.root.querySelector<HTMLElement>("#btn-open-privacy");
    const restartBtn = this.root.querySelector<HTMLElement>("#btn-restart-app");
    if (reqBtn) reqBtn.hidden = !vm.showRequestPermissionButton;
    if (openBtn) openBtn.hidden = !vm.showOpenPrivacyButton;
    if (restartBtn) restartBtn.hidden = !vm.showRestartButton;
  }

  /** 状态徽章 */
  setStatus(st: PanelStatus): void {
    this.lastStatus = st;
    this.syncPrivacyBanner();
  }

  toast(msg: string): void {
    const el = this.root.querySelector("#toast");
    if (!el) return;
    el.textContent = msg;
    el.removeAttribute("hidden");
    if (this.toastTimer !== null) globalThis.clearTimeout(this.toastTimer);
    this.toastTimer = globalThis.setTimeout(() => el.setAttribute("hidden", ""), 3800);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.toastTimer !== null) {
      globalThis.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.gridAbort?.abort();
    this.gridAbort = null;
    this.listenersAbort.abort();
    this.unsubscribeActivity();
  }
}
