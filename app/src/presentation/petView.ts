// 主宠物视图 Presentation:
// 负责主画布挂载、原生穿透恢复按钮 DOM、浏览器预览舞台 UI 动态渲染与用户操作绑定。
// 严禁直接导入外部适配器或桌面运行时 SDK。

import type { PetSessionActivity, PetStageInfo, ViewportMetrics } from "../activities/petSessionActivity";
import type { PetPackSummary } from "../types/petManifest";
import type { Breed } from "../types/protocol";

function formatStateLabel(state: string): string {
  if (!state) return state;
  return state.charAt(0).toUpperCase() + state.slice(1);
}

export class PetView {
  readonly canvas: HTMLCanvasElement;
  private stage: HTMLElement | null = null;
  private breedButtonsEl: HTMLElement | null = null;
  private stateBarEl: HTMLElement | null = null;
  private stateBarLabelEl: HTMLElement | null = null;
  private stateButtonsEl: HTMLElement | null = null;
  private wireCheck: HTMLInputElement | null = null;
  private recoveryEl: HTMLElement | null = null;
  private recoveryObserver: ResizeObserver | null = null;
  private cleanups: Array<() => void> = [];
  private activity: PetSessionActivity | null = null;
  private renderedPackKey = "";
  private renderedStateKey = "";

  constructor(
    private readonly root: HTMLElement,
    private readonly isNative: boolean,
  ) {
    if (isNative) {
      document.body.classList.add("native");
      const canvas = document.createElement("canvas");
      canvas.id = "pet";
      canvas.setAttribute("role", "img");
      canvas.setAttribute("aria-label", "REA 桌宠");
      this.root.appendChild(canvas);
      this.canvas = canvas;
    } else {
      document.body.classList.add("preview");
      this.root.innerHTML = `
        <div class="preview-shell">
          <h1>REA Clack Pet <small>通用桌宠引擎预览</small></h1>
          <div class="stage bg-checker" id="stage">
            <canvas id="pet" width="564" height="480"></canvas>
          </div>
          <div class="demo-bar" id="breed-bar">
            <span class="demo-label">切换角色:</span>
            <span class="demo-items" id="breed-buttons"></span>
          </div>
          <div class="demo-bar" id="state-bar">
            <span class="demo-label" id="state-bar-label">角色状态:</span>
            <span class="demo-items" id="state-buttons"></span>
          </div>
          <div class="demo-bar">
            <span class="demo-label">输入与背景:</span>
            <button data-demo="typing">试试打字</button>
            <button data-demo="hold">长按演示</button>
            <button data-bg="checker">透明棋盘格</button>
            <button data-bg="dark">深色背景</button>
            <button data-bg="light">浅色背景</button>
            <label class="wire-toggle"><input type="checkbox" id="toggle-wireframe" /> 骨骼网格调试</label>
          </div>
          <p class="note">支持 Bingo、粉色小猪、经典双猫与任意导入的 .reapet 角色包切换演出，以及在控制台调用 window.Pet / window.Bingo API。</p>
        </div>`;
      this.canvas = this.root.querySelector<HTMLCanvasElement>("#pet")!;
      this.stage = this.root.querySelector<HTMLElement>("#stage");
      this.breedButtonsEl = this.root.querySelector<HTMLElement>("#breed-buttons");
      this.stateBarEl = this.root.querySelector<HTMLElement>("#state-bar");
      this.stateBarLabelEl = this.root.querySelector<HTMLElement>("#state-bar-label");
      this.stateButtonsEl = this.root.querySelector<HTMLElement>("#state-buttons");
      this.wireCheck = this.root.querySelector<HTMLInputElement>("#toggle-wireframe");
    }
  }

  /** 向 Activity 提供画布/视口只读几何度量 */
  createViewportMetrics(): ViewportMetrics {
    return {
      getWindowSize: () => ({
        width: window.innerWidth,
        height: window.innerHeight,
        dpr: window.devicePixelRatio || 1,
      }),
      getCanvasMetrics: () => {
        const rect = this.canvas.getBoundingClientRect();
        return {
          rectLeft: rect.left,
          rectTop: rect.top,
          rectWidth: rect.width,
          rectHeight: rect.height,
          pixelWidth: this.canvas.width,
        };
      },
    };
  }

  /** 绑定画布指针交互、窗口缩放与预览控制栏意图 */
  bindSession(activity: PetSessionActivity): void {
    this.activity = activity;
    const on = (t: EventTarget, ev: string, fn: EventListener) => {
      t.addEventListener(ev, fn);
      this.cleanups.push(() => t.removeEventListener(ev, fn));
    };

    on(this.canvas, "pointerdown", ((e: PointerEvent) => {
      const capture = activity.handlePointerDown({
        clientX: e.clientX,
        clientY: e.clientY,
        button: e.button,
        ctrlKey: e.ctrlKey,
        now: performance.now(),
      });
      if (capture) {
        try {
          this.canvas.setPointerCapture(e.pointerId);
        } catch {
          // 忽略合成测试指针捕获异常
        }
      }
    }) as EventListener);

    on(this.canvas, "pointermove", ((e: PointerEvent) => {
      activity.handlePointerMove({
        clientX: e.clientX,
        clientY: e.clientY,
        button: e.button,
        ctrlKey: e.ctrlKey,
        now: performance.now(),
      });
    }) as EventListener);

    on(this.canvas, "pointerleave", (() => {
      activity.handlePointerLeave();
    }) as EventListener);

    const finishPointer = (e: PointerEvent) => {
      activity.handlePointerEnd({
        clientX: e.clientX,
        clientY: e.clientY,
        now: performance.now(),
      });
      if (!this.isNative && this.canvas.hasPointerCapture?.(e.pointerId)) {
        try {
          this.canvas.releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }
    };
    on(window, "pointerup", finishPointer as EventListener);
    on(window, "pointercancel", finishPointer as EventListener);
    on(window, "blur", (() => activity.handleWindowBlur()) as EventListener);
    on(window, "resize", (() => {
      activity.handleResize();
      this.syncRecoveryRect();
    }) as EventListener);

    if (!this.isNative) {
      if (this.breedButtonsEl) {
        on(this.breedButtonsEl, "click", ((e: Event) => {
          const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-breed]");
          const breed = target?.dataset.breed;
          if (!breed) return;
          activity.selectBreed(breed, true);
        }) as EventListener);
      }
      if (this.stateButtonsEl) {
        on(this.stateButtonsEl, "click", ((e: Event) => {
          const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>("[data-state]");
          const state = target?.dataset.state;
          if (!state || target.disabled) return;
          activity.setPetState(state);
        }) as EventListener);
      }
      for (const btn of this.root.querySelectorAll<HTMLButtonElement>("[data-demo]")) {
        on(btn, "click", () => {
          activity.providerDemo(btn.dataset.demo!);
        });
      }
      for (const btn of this.root.querySelectorAll<HTMLButtonElement>("[data-bg]")) {
        on(btn, "click", () => {
          if (!this.stage) return;
          this.stage.classList.remove("bg-checker", "bg-dark", "bg-light");
          this.stage.classList.add(`bg-${btn.dataset.bg!}`);
        });
      }
      if (this.wireCheck) {
        on(this.wireCheck, "change", ((e: Event) => {
          activity.setDebugWireframe((e.target as HTMLInputElement).checked);
        }) as EventListener);
      }
      this.syncStage(activity.getStageInfo());
    }
  }

  private renderBreedButtons(packs: PetPackSummary[], activeBreed: Breed): void {
    if (!this.breedButtonsEl) return;
    const key = packs.map((p) => `${p.id}:${p.name}`).join("|");
    if (key !== this.renderedPackKey) {
      this.renderedPackKey = key;
      this.breedButtonsEl.replaceChildren();
      for (const pack of packs) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.breed = pack.id;
        btn.textContent = pack.name;
        this.breedButtonsEl.appendChild(btn);
      }
    }
    for (const b of this.breedButtonsEl.querySelectorAll<HTMLButtonElement>("[data-breed]")) {
      b.classList.toggle("is-active", b.dataset.breed === activeBreed);
    }
  }

  private renderStateButtons(info: PetStageInfo): void {
    if (!this.stateButtonsEl || !this.stateBarEl) return;
    const actor = info.actor;
    const states = actor?.capabilities.states ?? [];
    const imperative = typeof actor?.setState === "function" && states.length > 0;

    if (this.stateBarLabelEl) {
      this.stateBarLabelEl.textContent = actor ? `${actor.manifest.name} 状态:` : "角色状态:";
    }
    this.stateBarEl.classList.toggle("is-disabled", !imperative);

    const stateKey = `${info.breed}|${imperative ? "1" : "0"}|${states.join(",")}`;
    if (stateKey !== this.renderedStateKey) {
      this.renderedStateKey = stateKey;
      this.stateButtonsEl.replaceChildren();
      for (const st of states) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.dataset.state = st;
        btn.textContent = formatStateLabel(st);
        btn.disabled = !imperative;
        this.stateButtonsEl.appendChild(btn);
      }
    }
  }

  /** 根据最新宠物列表与活跃 Actor 能力刷新预览控制台 */
  syncStage(info: PetStageInfo): void {
    if (this.isNative) return;
    const activeBreed = info.breed === "huangzongzi" ? "siamese" : info.breed;
    this.renderBreedButtons(info.packs, activeBreed);
    this.renderStateButtons(info);

    const wireCapable = Boolean(info.actor?.capabilities.wireframeDebug);
    if (this.wireCheck) {
      this.wireCheck.disabled = !wireCapable;
      if (!wireCapable) this.wireCheck.checked = false;
    }
  }

  syncBreed(breed: Breed): void {
    if (this.isNative) return;
    const activeBreed = breed === "huangzongzi" ? "siamese" : breed;
    if (this.activity) {
      this.syncStage(this.activity.getStageInfo());
      return;
    }
    for (const b of this.root.querySelectorAll<HTMLButtonElement>("[data-breed]")) {
      b.classList.toggle("is-active", b.dataset.breed === activeBreed);
    }
  }

  /** 测量并向会话同步穿透恢复按钮矩形 */
  syncRecoveryRect(): void {
    if (!this.recoveryEl) return;
    const r = this.recoveryEl.getBoundingClientRect();
    this.activity?.setRecoveryRect({ x: r.left, y: r.top, width: r.width, height: r.height });
  }

  /** 原生穿透模式下的“恢复交互”按钮 DOM 管理 */
  setRecoveryVisible(visible: boolean): void {
    if (!this.isNative) return;
    if (visible && !this.recoveryEl) {
      const el = document.createElement("button");
      el.id = "recover-interaction";
      el.textContent = "恢复";
      el.title = "关闭穿透,恢复交互";
      el.style.cssText =
        "position:fixed;right:10px;bottom:10px;padding:4px 10px;border-radius:8px;" +
        "border:1px solid #b0aaab;background:#fffdf6;color:#302d32;font-size:12px;cursor:pointer;";
      el.addEventListener("click", () => {
        this.activity?.disableClickThrough();
      });
      document.body.appendChild(el);
      this.recoveryEl = el;
      if (typeof ResizeObserver !== "undefined") {
        this.recoveryObserver = new ResizeObserver(() => this.syncRecoveryRect());
        this.recoveryObserver.observe(el);
      }
    } else if (!visible && this.recoveryEl) {
      this.recoveryObserver?.disconnect();
      this.recoveryObserver = null;
      this.recoveryEl.remove();
      this.recoveryEl = null;
      this.activity?.setRecoveryRect(null);
    }
    this.syncRecoveryRect();
  }

  dispose(): void {
    for (const clean of this.cleanups) clean();
    this.cleanups = [];
    this.recoveryObserver?.disconnect();
    this.recoveryObserver = null;
    if (this.recoveryEl) {
      this.recoveryEl.remove();
      this.recoveryEl = null;
    }
    this.activity = null;
  }
}
