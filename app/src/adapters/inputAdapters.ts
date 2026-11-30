// 输入提供者适配器:浏览器页面级演示输入与脚本化 Mock 输入

import type { InputProviderPort } from "../ports";
import type { Pulse } from "../types/protocol";

/** 内部脉冲缓冲 */
export class PulseBuffer {
  private nextId = 1;
  private pulses: Pulse[] = [];

  push(code: string): void {
    this.pulses.push({ id: this.nextId++, code, atMs: Date.now() });
    if (this.pulses.length > 48) this.pulses = this.pulses.slice(-48);
  }

  drain(): Pulse[] {
    const out = this.pulses;
    this.pulses = [];
    return out;
  }
}

/** 共用演示序列脚本（与物理键鼠集合完全隔离，并支持连续点击重启代际隔离） */
class DemoScriptRunner {
  private timers: ReturnType<typeof setTimeout>[] = [];
  private token = 0;

  constructor(
    private readonly demoKeys: Set<string>,
    private readonly buf: PulseBuffer,
    private readonly onStateChanged: () => void,
  ) {}

  private tap(code: string, hold: number, delay: number, myToken: number): void {
    this.timers.push(
      setTimeout(() => {
        if (myToken !== this.token) return;
        this.demoKeys.add(code);
        this.buf.push(code);
        this.onStateChanged();
        this.timers.push(
          setTimeout(() => {
            if (myToken !== this.token) return;
            if (this.demoKeys.delete(code)) this.onStateChanged();
          }, hold),
        );
      }, delay),
    );
  }

  run(kind: string): void {
    const myToken = ++this.token;
    this.clearTimers();
    if (this.demoKeys.size > 0) {
      this.demoKeys.clear();
      this.onStateChanged();
    }

    if (kind === "typing") {
      const seq = ["KeyH", "KeyE", "KeyL", "KeyL", "KeyO", "Space", "World0"];
      seq.forEach((c, i) => this.tap(c === "World0" ? "Digit0" : c, 120, i * 165, myToken));
    } else if (kind === "hold") {
      this.demoKeys.add("ShiftLeft");
      this.buf.push("ShiftLeft");
      this.onStateChanged();
      this.timers.push(
        setTimeout(() => {
          if (myToken !== this.token) return;
          if (this.demoKeys.delete("ShiftLeft")) this.onStateChanged();
        }, 4000),
      );
    }
  }

  private clearTimers(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  clear(): void {
    this.token += 1;
    this.clearTimers();
    if (this.demoKeys.size > 0) {
      this.demoKeys.clear();
      this.onStateChanged();
    }
  }
}

/** 浏览器演示输入:响应当前页面键鼠与预览演示按钮(不涉及全局监听) */
export class BrowserInputProvider implements InputProviderPort {
  readonly name = "browser";
  private buf = new PulseBuffer();
  private physicalKeys = new Set<string>();
  private physicalButtons = new Set<string>();
  private demoKeys = new Set<string>();
  private cursorPos: { x: number; y: number } | null = null;
  private stateChanged = false;
  private handlers: Array<[EventTarget, string, EventListener]> = [];
  private demoRunner = new DemoScriptRunner(this.demoKeys, this.buf, () => {
    this.stateChanged = true;
  });

  async start(): Promise<void> {
    const on = (t: EventTarget, ev: string, fn: EventListener) => {
      t.addEventListener(ev, fn);
      this.handlers.push([t, ev, fn]);
    };
    on(window, "keydown", ((e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest("input,button,select,[role=dialog]")) return;
      if (!this.physicalKeys.has(e.code)) {
        this.buf.push(e.code);
        this.stateChanged = true;
      }
      this.physicalKeys.add(e.code);
      if (["Space", "ArrowDown", "ArrowUp"].includes(e.code)) e.preventDefault();
    }) as EventListener);
    on(window, "keyup", ((e: KeyboardEvent) => {
      if (this.physicalKeys.delete(e.code)) this.stateChanged = true;
    }) as EventListener);
    on(window, "pointerdown", ((e: PointerEvent) => {
      const code = ["MouseLeft", "MouseMiddle", "MouseRight"][e.button];
      if (code && !this.physicalButtons.has(code)) {
        this.buf.push(code);
        this.stateChanged = true;
      }
      if (code) this.physicalButtons.add(code);
    }) as EventListener);
    on(window, "pointerup", ((e: PointerEvent) => {
      const code = ["MouseLeft", "MouseMiddle", "MouseRight"][e.button];
      if (code && this.physicalButtons.delete(code)) this.stateChanged = true;
    }) as EventListener);
    on(window, "pointercancel", ((e: PointerEvent) => {
      const code = ["MouseLeft", "MouseMiddle", "MouseRight"][e.button];
      if (code && this.physicalButtons.delete(code)) {
        this.stateChanged = true;
      } else if (this.physicalButtons.size > 0) {
        this.physicalButtons.clear();
        this.stateChanged = true;
      }
    }) as EventListener);
    on(window, "pointermove", ((e: PointerEvent) => {
      this.cursorPos = { x: e.clientX, y: e.clientY };
    }) as EventListener);
    on(window, "pointerout", ((e: PointerEvent) => {
      if (!e.relatedTarget && this.cursorPos !== null) {
        this.cursorPos = null;
        this.stateChanged = true;
      }
    }) as EventListener);
    let wheelAccumY = 0;
    let lastWheelAt = 0;
    on(window, "wheel", ((e: WheelEvent) => {
      const now = performance.now();
      if (now - lastWheelAt > 220) wheelAccumY = 0;
      wheelAccumY += e.deltaY;
      if (now - lastWheelAt < 220 || Math.abs(wheelAccumY) < 24) return;
      this.buf.push(wheelAccumY < 0 ? "WheelUp" : "WheelDown");
      this.stateChanged = true;
      wheelAccumY = 0;
      lastWheelAt = now;
    }) as EventListener);
    on(window, "blur", (() => {
      if (this.physicalKeys.size > 0 || this.physicalButtons.size > 0 || this.cursorPos !== null) {
        this.physicalKeys.clear();
        this.physicalButtons.clear();
        this.cursorPos = null;
        this.stateChanged = true;
      }
    }) as EventListener);
  }

  stop(): void {
    this.demoRunner.clear();
    for (const [t, ev, fn] of this.handlers) t.removeEventListener(ev, fn);
    this.handlers = [];
    this.physicalKeys.clear();
    this.physicalButtons.clear();
    this.demoKeys.clear();
    this.cursorPos = null;
    this.stateChanged = false;
  }

  heldKeys(): Set<string> {
    if (this.demoKeys.size === 0) return this.physicalKeys;
    if (this.physicalKeys.size === 0) return this.demoKeys;
    return new Set([...this.physicalKeys, ...this.demoKeys]);
  }

  heldButtons(): Set<string> {
    return this.physicalButtons;
  }

  drainPulses(): Pulse[] {
    return this.buf.drain();
  }

  cursor(): { x: number; y: number } | null {
    return this.cursorPos;
  }

  consumeStateChanged(): boolean {
    const changed = this.stateChanged;
    this.stateChanged = false;
    return changed;
  }

  demo(kind: string): void {
    this.demoRunner.run(kind);
  }
}

/** Mock 输入:脚本化脉冲序列,供自动化测试与演示 */
export class MockInputProvider implements InputProviderPort {
  readonly name = "mock";
  private buf = new PulseBuffer();
  private keys = new Set<string>();
  private buttons = new Set<string>();
  private stateChanged = false;
  private demoRunner = new DemoScriptRunner(this.keys, this.buf, () => {
    this.stateChanged = true;
  });

  async start(): Promise<void> {}

  stop(): void {
    this.demoRunner.clear();
    this.keys.clear();
    this.buttons.clear();
    this.stateChanged = false;
  }

  heldKeys(): Set<string> {
    return this.keys;
  }

  heldButtons(): Set<string> {
    return this.buttons;
  }

  drainPulses(): Pulse[] {
    return this.buf.drain();
  }

  cursor(): { x: number; y: number } | null {
    return null;
  }

  consumeStateChanged(): boolean {
    const changed = this.stateChanged;
    this.stateChanged = false;
    return changed;
  }

  demo(kind: string): void {
    this.demoRunner.run(kind);
  }
}
