// @ts-ignore -- @types/node is not installed in devDependencies
import fsRaw from "node:fs";
// @ts-ignore -- @types/node is not installed in devDependencies
import osRaw from "node:os";
// @ts-ignore -- @types/node is not installed in devDependencies
import pathRaw from "node:path";
import { ESLint } from "eslint";
import { afterEach, describe, expect, it } from "vitest";
// @ts-ignore -- pure Node ESM gate script has no .d.ts (allowJs is off in tsconfig)
import * as archCheckRaw from "../scripts/arch-check.mjs";

const fs = fsRaw as {
  mkdtempSync(prefix: string): string;
  mkdirSync(p: string, opts?: { recursive?: boolean }): void;
  writeFileSync(p: string, data: string, encoding: string): void;
  rmSync(p: string, opts?: { recursive?: boolean; force?: boolean }): void;
};

const os = osRaw as {
  tmpdir(): string;
};

const path = pathRaw as {
  join(...paths: string[]): string;
  dirname(p: string): string;
};

interface Violation {
  scope: "client" | "backend";
  ruleId: string;
  file: string;
  target?: string;
  reason: string;
  remediation: string;
}

interface ClientCheckResult {
  ok: boolean;
  scope: "client";
  root: string;
  scannedFiles: number;
  layerCounts: Record<string, number>;
  violations: Violation[];
}

interface BackendCheckResult {
  ok: boolean;
  scope: "backend";
  root: string;
  scannedFiles: number;
  layerCounts: Record<string, number>;
  violations: Violation[];
}

interface CombinedCheckResult {
  ok: boolean;
  client: ClientCheckResult;
  backend: BackendCheckResult;
  violations: Violation[];
}

interface ArchCheckModule {
  checkClientArchitecture: (srcRoot: string) => ClientCheckResult;
  checkBackendArchitecture: (
    tauriSrcRoot: string,
    options?: { strict?: boolean },
  ) => BackendCheckResult;
  runArchitectureCheck: (options?: {
    clientRoot?: string;
    backendRoot?: string;
    strict?: boolean;
  }) => CombinedCheckResult;
}

const { checkClientArchitecture, checkBackendArchitecture, runArchitectureCheck } =
  archCheckRaw as unknown as ArchCheckModule;

const tempDirs: string[] = [];

function createFixtureTree(files: Record<string, string>): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rea-arch-gate-"));
  tempDirs.push(root);
  for (const [relPath, content] of Object.entries(files)) {
    const absPath = path.join(root, relPath);
    fs.mkdirSync(path.dirname(absPath), { recursive: true });
    fs.writeFileSync(absPath, content, "utf8");
  }
  return root;
}

function createEmptyDir(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rea-arch-empty-"));
  tempDirs.push(root);
  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("架构门禁 - 客户端四层边界与环路检查", () => {
  it("合法四层依赖与装配入口例外全部通过", () => {
    const srcRoot = createFixtureTree({
      "types/protocol.ts": `
        export interface Settings { paused: boolean; }
      `,
      "types/index.ts": `
        export type { Settings } from "./protocol";
      `,
      "ports/settingsPort.ts": `
        import type { Settings } from "../types";
        export interface SettingsPort {
          load(): Promise<Settings>;
        }
      `,
      "abilities/sanitize.ts": `
        import type { Settings } from "../types/protocol";
        import type { SettingsPort } from "../ports/settingsPort";
        // 注释里的 @tauri-apps/api/core 与 ../adapters/ipc 不应误报
        export const fakeComment = "import x from '../adapters/ipc'";
        export function sanitize(s: Settings, _p?: SettingsPort): Settings {
          return { paused: Boolean(s.paused) };
        }
      `,
      "activities/session.ts": `
        import type { Settings } from "../types/protocol";
        import type { SettingsPort } from "../ports/settingsPort";
        import { sanitize } from "../abilities/sanitize";
        export async function loadSanitized(port: SettingsPort): Promise<Settings> {
          return sanitize(await port.load());
        }
      `,
      "presentation/view.ts": `
        import type { Settings } from "../types/protocol";
        import { loadSanitized } from "../activities/session";
        export async function renderView(fn: typeof loadSanitized, s: Settings): Promise<void> {
          void fn;
          void s;
        }
      `,
      "adapters/tauriSettings.ts": `
        import { invoke } from "@tauri-apps/api/core";
        import type { Settings } from "../types/protocol";
        import type { SettingsPort } from "../ports/settingsPort";
        import { sanitize } from "../abilities/sanitize";
        export function createTauriSettingsPort(): SettingsPort {
          return {
            async load(): Promise<Settings> {
              const raw = await invoke<Settings>("get_state");
              return sanitize(raw);
            },
          };
        }
      `,
      "main.ts": `
        import { listen } from "@tauri-apps/api/event";
        import { createTauriSettingsPort } from "./adapters/tauriSettings";
        import { loadSanitized } from "./activities/session";
        import { renderView } from "./presentation/view";
        export async function boot() {
          void listen;
          const s = await loadSanitized(createTauriSettingsPort());
          await renderView(loadSanitized, s);
        }
      `,
      "settings/main.ts": `
        import { invoke } from "@tauri-apps/api/core";
        import { createTauriSettingsPort } from "../adapters/tauriSettings";
        export function bootSettings() {
          void invoke;
          return createTauriSettingsPort();
        }
      `,
    });

    const result = checkClientArchitecture(srcRoot);
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.scannedFiles).toBe(9);
  });

  it("拦截 presentation 直接导入 adapters 或 @tauri-apps/api（含动态 import）", () => {
    const srcRoot = createFixtureTree({
      "adapters/ipc.ts": `export const callIpc = () => {};`,
      "presentation/panel.ts": `
        import { callIpc } from "../adapters/ipc";
        import { invoke } from "@tauri-apps/api/core";
        export async function run() {
          callIpc();
          await invoke("ping");
          return import("@tauri-apps/api/event");
        }
      `,
    });

    const result = checkClientArchitecture(srcRoot);
    expect(result.ok).toBe(false);
    expect(result.violations.some((v) => v.ruleId === "CLIENT_FORBIDDEN_LAYER_IMPORT")).toBe(true);
    expect(
      result.violations.filter((v) => v.ruleId === "CLIENT_FORBIDDEN_TAURI_IMPORT").length,
    ).toBe(2);
  });

  it("拦截反向跨层依赖：abilities -> activities、ports -> abilities、types -> ports、adapters -> presentation", () => {
    const srcRoot = createFixtureTree({
      "types/model.ts": `
        import type { Port } from "../ports/port";
        export type Model = Port;
      `,
      "ports/port.ts": `
        import { helper } from "../abilities/helper";
        export type Port = typeof helper;
      `,
      "abilities/helper.ts": `
        import { runActivity } from "../activities/flow";
        export const helper = () => runActivity();
      `,
      "activities/flow.ts": `
        export const runActivity = () => 1;
      `,
      "presentation/screen.ts": `
        export const screen = () => "ok";
      `,
      "adapters/badAdapter.ts": `
        import { screen } from "../presentation/screen";
        export const bad = () => screen();
      `,
    });

    const result = checkClientArchitecture(srcRoot);
    expect(result.ok).toBe(false);
    const layerViolations = result.violations.filter(
      (v) => v.ruleId === "CLIENT_FORBIDDEN_LAYER_IMPORT",
    );
    expect(layerViolations.length).toBe(4);
    expect(layerViolations.some((v) => v.file.startsWith("types/model.ts"))).toBe(true);
    expect(layerViolations.some((v) => v.file.startsWith("ports/port.ts"))).toBe(true);
    expect(layerViolations.some((v) => v.file.startsWith("abilities/helper.ts"))).toBe(true);
    expect(layerViolations.some((v) => v.file.startsWith("adapters/badAdapter.ts"))).toBe(true);
  });

  it("拦截跨层环路（activities <-> abilities）与同层循环依赖", () => {
    const srcRoot = createFixtureTree({
      "abilities/a.ts": `
        import { b } from "./b";
        import { act } from "../activities/act";
        export const a = () => b() + act();
      `,
      "abilities/b.ts": `
        import { a } from "./a";
        export const b = () => a();
      `,
      "activities/act.ts": `
        import { a } from "../abilities/a";
        export const act = () => a();
      `,
    });

    const result = checkClientArchitecture(srcRoot);
    expect(result.ok).toBe(false);
    const cycles = result.violations.filter(
      (v) => v.ruleId === "CLIENT_CIRCULAR_DEPENDENCY",
    );
    expect(cycles.length).toBeGreaterThanOrEqual(2);
    expect(result.violations.some((v) => v.ruleId === "CLIENT_FORBIDDEN_LAYER_IMPORT")).toBe(
      true,
    );
  });

  it("空目录或不存在目录禁止静默通过（防假绿）", () => {
    const emptyDir = createEmptyDir();
    const emptyRes = checkClientArchitecture(emptyDir);
    expect(emptyRes.ok).toBe(false);
    expect(emptyRes.violations[0]?.ruleId).toBe("CLIENT_ZERO_FILES");

    const missingRes = checkClientArchitecture(path.join(emptyDir, "missing-src"));
    expect(missingRes.ok).toBe(false);
    expect(missingRes.violations[0]?.ruleId).toBe("CLIENT_MISSING_ROOT");
  });

  it("BUG-23: 拦截模板插值动态 import、非字面量 import、import.meta.glob 与反向导入装配入口", async () => {
    const srcRoot = createFixtureTree({
      "main.ts": `export const boot = () => {};`,
      "settings/main.ts": `export const bootSettings = () => {};`,
      "settings.ts": `export const bootLegacySettings = () => {};`,
      "types/settings.ts": `export interface Settings { paused: boolean; }`,
      "adapters/ipc.ts": `export const ipc = () => {};`,
      "types/bad.ts": `
        import { boot } from "../main";
        export const x = boot;
      `,
      "ports/bad.ts": `
        import { bootSettings } from "../settings/main";
        export const x = bootSettings;
      `,
      "abilities/bad.ts": `
        import { bootLegacySettings } from "../settings.ts";
        const dynamicMod = "./other";
        export async function load(layer: string) {
          void bootLegacySettings;
          await import(dynamicMod);
          await import(\`../\${layer}/x\`);
          return import.meta.glob("../**/*.ts");
        }
      `,
      "activities/bad.ts": `
        import type { Settings } from "../types/settings";
        export const validGlob = import.meta.glob("../abilities/*.ts");
        export async function bad(sub: string, s: Settings) {
          void s;
          await import(\`../adapters/\${sub}\`);
          return import.meta.glob(["./sub/*.ts", "@tauri-apps/*"]);
        }
      `,
      "presentation/bad.ts": `
        export async function bad(sub: string) {
          await import(\`@tauri-apps/\${sub}\`);
          await import("@tauri-apps/" + sub);
          return import.meta.glob("../adapters/*.ts");
        }
      `,
      "adapters/badEntry.ts": `
        import { boot } from "../main";
        export const x = boot;
      `,
    });

    const result = checkClientArchitecture(srcRoot);
    expect(result.ok).toBe(false);

    const byFile = (prefix: string) =>
      result.violations.filter((v) => v.file.startsWith(prefix));

    expect(byFile("types/bad.ts:").some((v) => v.ruleId === "CLIENT_FORBIDDEN_ENTRYPOINT_IMPORT")).toBe(true);
    expect(byFile("ports/bad.ts:").some((v) => v.ruleId === "CLIENT_FORBIDDEN_ENTRYPOINT_IMPORT")).toBe(true);
    expect(byFile("adapters/badEntry.ts:").some((v) => v.ruleId === "CLIENT_FORBIDDEN_ENTRYPOINT_IMPORT")).toBe(true);

    expect(byFile("abilities/bad.ts:").some((v) => v.ruleId === "CLIENT_FORBIDDEN_ENTRYPOINT_IMPORT")).toBe(true);
    expect(byFile("abilities/bad.ts:").some((v) => v.ruleId === "CLIENT_UNSAFE_DYNAMIC_IMPORT")).toBe(true);
    expect(byFile("abilities/bad.ts:").some((v) => v.ruleId === "CLIENT_FORBIDDEN_LAYER_IMPORT")).toBe(true);

    expect(byFile("activities/bad.ts:").some((v) => v.ruleId === "CLIENT_FORBIDDEN_LAYER_IMPORT")).toBe(true);
    expect(byFile("activities/bad.ts:").some((v) => v.ruleId === "CLIENT_FORBIDDEN_TAURI_IMPORT")).toBe(true);
    // valid ../types/settings and ../abilities/*.ts must NOT be flagged
    expect(byFile("activities/bad.ts:").some((v) => v.target?.includes("types/settings"))).toBe(false);
    expect(byFile("activities/bad.ts:").some((v) => v.target?.includes("abilities"))).toBe(false);

    expect(
      byFile("presentation/bad.ts:").filter((v) => v.ruleId === "CLIENT_FORBIDDEN_TAURI_IMPORT")
        .length,
    ).toBe(2);
    expect(
      byFile("presentation/bad.ts:").some((v) => v.ruleId === "CLIENT_FORBIDDEN_LAYER_IMPORT"),
    ).toBe(true);

    // ESLint parity check for dynamic import, glob, and entrypoint reverse import
    const eslint = new ESLint();
    const [presRes] = await eslint.lintText(
      `import { boot } from "../main";\nexport async function f(s: string, p: string) {\n  void boot;\n  await import(\`@tauri-apps/\${s}\`);\n  await import(p);\n  return import.meta.glob("../adapters/*.ts");\n}\n`,
      { filePath: "src/presentation/testProbe.ts" },
    );
    const archMsgs = presRes!.messages.filter(
      (m) => m.ruleId === "arch/layer-boundaries" || m.ruleId === "no-restricted-imports",
    );
    expect(archMsgs.length).toBeGreaterThanOrEqual(4);

    const [actOkRes] = await eslint.lintText(
      `import type { Settings } from "../types/settings";\nexport const ok = (s: Settings) => s;\n`,
      { filePath: "src/activities/testProbe.ts" },
    );
    expect(
      actOkRes!.messages.filter(
        (m) => m.ruleId === "arch/layer-boundaries" || m.ruleId === "no-restricted-imports",
      ),
    ).toEqual([]);
  });

  it("BUG-23 Round 2: 两道门禁均拦截带 base 选项的 Vite glob 与 ?query/#hash 后缀导入", async () => {
    const srcRoot = createFixtureTree({
      "main.ts": `export const boot = () => {};`,
      "adapters/ipc.ts": `export const ipc = () => {};`,
      "abilities/helper.ts": `export const helper = () => {};`,
      "activities/okGlob.ts": `
        export const mods = import.meta.glob("./*.ts", { base: "../abilities", eager: true });
      `,
      "presentation/badGlobBase.ts": `
        import { boot } from "../main.ts?round2";
        import { ipc } from "../adapters/ipc.ts#frag";
        export const a = boot;
        export const b = ipc;
        export const bad1 = import.meta.glob("./*.ts", { base: "../adapters", eager: true });
        export const bad2 = (dyn: string) => import.meta.glob("./*.ts", { base: dyn });
      `,
    });

    const result = checkClientArchitecture(srcRoot);
    expect(result.ok).toBe(false);
    expect(result.violations.some((v) => v.file.startsWith("activities/okGlob.ts:"))).toBe(false);

    const presViolations = result.violations.filter((v) =>
      v.file.startsWith("presentation/badGlobBase.ts:"),
    );
    expect(
      presViolations.some((v) => v.ruleId === "CLIENT_FORBIDDEN_ENTRYPOINT_IMPORT"),
    ).toBe(true);
    expect(
      presViolations.filter((v) => v.ruleId === "CLIENT_FORBIDDEN_LAYER_IMPORT").length,
    ).toBe(2);
    expect(
      presViolations.some((v) => v.ruleId === "CLIENT_UNSAFE_DYNAMIC_IMPORT"),
    ).toBe(true);

    // ESLint parity check for `{ base: "../adapters" }`, dynamic `base`, and `?round2` query suffix
    const eslint = new ESLint();
    const [eslintBad] = await eslint.lintText(
      [
        `import { boot } from "../main.ts?round2";`,
        `import { ipc } from "../adapters/ipc.ts?raw";`,
        `export const bad1 = import.meta.glob("./*.ts", { base: "../adapters", eager: true });`,
        `export const bad2 = (dyn: string) => import.meta.glob("./*.ts", { base: dyn });`,
        `export { boot, ipc };`,
      ].join("\n"),
      { filePath: "src/presentation/round2Probe.ts" },
    );
    const badArchMsgs = eslintBad!.messages.filter(
      (m) => m.ruleId === "arch/layer-boundaries" || m.ruleId === "no-restricted-imports",
    );
    expect(badArchMsgs.length).toBeGreaterThanOrEqual(4);
    expect(badArchMsgs.some((m) => m.message.includes("entrypoint"))).toBe(true);
    expect(badArchMsgs.some((m) => m.message.includes("adapters"))).toBe(true);
    expect(badArchMsgs.some((m) => m.message.includes("non-static base"))).toBe(true);

    const [eslintOk] = await eslint.lintText(
      `export const okMods = import.meta.glob("./*.ts", { base: "../abilities", eager: true });\n`,
      { filePath: "src/activities/round2OkProbe.ts" },
    );
    expect(
      eslintOk!.messages.filter(
        (m) => m.ruleId === "arch/layer-boundaries" || m.ruleId === "no-restricted-imports",
      ),
    ).toEqual([]);
  });

  it("BUG-23 Round 3: 真实展开 ? 通配、{a,b} 花括号与 ! 否定排除 glob（双门禁一致）", async () => {
    const srcRoot = createFixtureTree({
      "types/model.ts": `export type Model = string;`,
      "adapters/ipc.ts": `export const ipc = () => {};`,
      "presentation/okNegated.ts": `
        export const safe1 = import.meta.glob(["./*.ts", "!../adapters/*.ts"]);
        export const safe2 = import.meta.glob(["./*/*.ts", "!./adapters/*.ts", "!./main.ts", "!./settings/*.ts", "!./settings.ts"], { base: "/src" });
      `,
      "presentation/badWildcardAndBrace.ts": `
        export const q = import.meta.glob("./ad?pters/*.ts", { base: "/src" });
        export const b = import.meta.glob("./{adapters,types}/*.ts", { base: "/src" });
      `,
    });

    const result = checkClientArchitecture(srcRoot);
    expect(result.ok).toBe(false);
    expect(result.violations.some((v) => v.file.startsWith("presentation/okNegated.ts:"))).toBe(
      false,
    );
    const badViolations = result.violations.filter((v) =>
      v.file.startsWith("presentation/badWildcardAndBrace.ts:"),
    );
    expect(badViolations.length).toBe(2);
    expect(
      badViolations.every((v) => v.ruleId === "CLIENT_FORBIDDEN_LAYER_IMPORT"),
    ).toBe(true);

    // ESLint parity check on the real project / virtual lintText
    const eslint = new ESLint();
    const [eslintOk] = await eslint.lintText(
      [
        `export const safe1 = import.meta.glob(["./*.ts", "!../adapters/*.ts"]);`,
        `export const safe2 = import.meta.glob(["./*/*.ts", "!./adapters/*.ts", "!./settings/*.ts"], { base: "/src" });`,
      ].join("\n"),
      { filePath: "src/presentation/round3Ok.ts" },
    );
    expect(
      eslintOk!.messages.filter(
        (m) => m.ruleId === "arch/layer-boundaries" || m.ruleId === "no-restricted-imports",
      ),
    ).toEqual([]);

    const [eslintBad] = await eslint.lintText(
      [
        `export const q = import.meta.glob("./ad?pters/*.ts", { base: "/src" });`,
        `export const b = import.meta.glob("./{adapters,types}/*.ts", { base: "/src" });`,
      ].join("\n"),
      { filePath: "src/presentation/round3Bad.ts" },
    );
    const badMsgs = eslintBad!.messages.filter(
      (m) => m.ruleId === "arch/layer-boundaries" || m.ruleId === "no-restricted-imports",
    );
    expect(badMsgs.length).toBe(2);
    expect(badMsgs.every((m) => m.message.includes("adapters"))).toBe(true);
  });

  it("BUG-23 Round 4: 字符类 [a]dapters / ![a]dapters、{ base: '/' } 与 glob 环路检测（双门禁一致）", async () => {
    const workspace = createFixtureTree({
      "src/types/model.ts": `export type Model = string;`,
      "src/adapters/ipc.ts": `export const ipc = () => {};`,
      "src/abilities/a.ts": `
        export const mods = import.meta.glob("./b.ts", { eager: true });
      `,
      "src/abilities/b.ts": `
        import { mods } from "./a";
        export const b = mods;
      `,
      "src/presentation/okRootBase.ts": `
        export const ok1 = import.meta.glob("./src/types/*.ts", { base: "/" });
        export const ok2 = import.meta.glob(["./*/*.ts", "!./[a]dapters/*.ts", "!./settings/*.ts"], { base: "/src" });
      `,
      "src/presentation/badBracket.ts": `
        export const bad = import.meta.glob("./[a]dapters/*.ts", { base: "/src" });
      `,
    });

    const result = checkClientArchitecture(path.join(workspace, "src"));
    expect(result.ok).toBe(false);

    // { base: "/" } with ./src/types/*.ts and ![a]dapters/*.ts negation must pass cleanly
    expect(result.violations.some((v) => v.file.startsWith("presentation/okRootBase.ts:"))).toBe(
      false,
    );

    // ./[a]dapters/*.ts must be caught
    expect(
      result.violations.some(
        (v) =>
          v.file.startsWith("presentation/badBracket.ts:") &&
          v.ruleId === "CLIENT_FORBIDDEN_LAYER_IMPORT",
      ),
    ).toBe(true);

    // glob-induced cycle (abilities/a.ts -> abilities/b.ts -> abilities/a.ts) must be caught
    expect(
      result.violations.some(
        (v) =>
          v.ruleId === "CLIENT_CIRCULAR_DEPENDENCY" &&
          v.target?.includes("abilities/a.ts") &&
          v.target?.includes("abilities/b.ts"),
      ),
    ).toBe(true);

    // ESLint parity checks
    const eslint = new ESLint();
    const [eslintOk] = await eslint.lintText(
      [
        `export const ok1 = import.meta.glob("./src/types/*.ts", { base: "/" });`,
        `export const ok2 = import.meta.glob(["./*/*.ts", "!./[a]dapters/*.ts", "!./settings/*.ts"], { base: "/src" });`,
      ].join("\n"),
      { filePath: "src/presentation/round4Ok.ts" },
    );
    expect(
      eslintOk!.messages.filter(
        (m) => m.ruleId === "arch/layer-boundaries" || m.ruleId === "no-restricted-imports",
      ),
    ).toEqual([]);

    const [eslintBad] = await eslint.lintText(
      `export const bad = import.meta.glob("./[a]dapters/*.ts", { base: "/src" });\n`,
      { filePath: "src/presentation/round4Bad.ts" },
    );
    expect(
      eslintBad!.messages.some(
        (m) => m.ruleId === "arch/layer-boundaries" && m.message.includes("adapters"),
      ),
    ).toBe(true);
  });
});

describe("架构门禁 - Rust 后端四层边界检查", () => {
  it("合法 domain/providers/application（含 #[cfg(test)] 与注释豁免）通过", () => {
    const tauriSrcRoot = createFixtureTree({
      "domain/mod.rs": `
        // 注释中提到 tauri::AppHandle 与 std::fs 不应拦截
        /* 多行注释 crate::adapters::FsStore */
        pub struct Settings { pub paused: bool }
        pub const DOC: &str = "std::fs::read_to_string";
        pub const QUOTE_CHAR: char = '"';

        #[cfg(test)]
        mod tests {
            use std::fs;
            use tauri::AppHandle;
            use crate::adapters::FakeStore;
            #[test]
            fn ok_in_test_only() {
                let _ = QUOTE_CHAR;
            }
        }
      `,
      "providers/mod.rs": `
        use crate::domain::Settings;
        pub trait SettingsStore {
            fn load(&self) -> Settings;
        }
      `,
      "application/pipelines/valid.rs": `
        use crate::domain::Settings;
        use crate::providers::SettingsStore;
        // 注释里的 #[cfg(target_os = "macos")] 不应拦截
        pub const HINT: &str = "cfg!(target_os = \"macos\")";
        pub fn read_paused(store: &dyn SettingsStore) -> bool {
            store.load().paused
        }

        #[cfg(test)]
        mod tests {
            use crate::adapters::MockStore;
            #[cfg(target_os = "macos")]
            #[test]
            fn mac_only_test() {}
        }
      `,
    });

    const result = checkBackendArchitecture(tauriSrcRoot);
    expect(result.ok).toBe(true);
    expect(result.violations).toEqual([]);
    expect(result.scannedFiles).toBe(3);
  });

  it("拦截 domain/providers/application 嵌套子目录中的 OS 条件编译与 cfg! 判断", () => {
    const tauriSrcRoot = createFixtureTree({
      "domain/models/os_leak.rs": `
        #[cfg(windows)]
        pub fn win_only() {}
      `,
      "providers/input/cap.rs": `
        #[cfg(all(not(unix), target_os = "macos"))]
        pub fn mac_only() {}
      `,
      "application/pipelines/foo.rs": `
        #[cfg(target_os = "macos")]
        pub fn mac_pipeline() {}

        #[cfg(test)]
        mod tests {
            #[cfg(target_os = "macos")]
            fn ok_in_test() {}
        }

        pub fn runtime_branch() -> bool {
            cfg!(target_os = "windows")
        }
      `,
    });

    const result = checkBackendArchitecture(tauriSrcRoot);
    expect(result.ok).toBe(false);
    const osViolations = result.violations.filter((v) => v.ruleId === "BACKEND_FORBIDDEN_OS_CFG");
    expect(osViolations.length).toBe(4);
    expect(osViolations.some((v) => v.file.startsWith("domain/models/os_leak.rs:"))).toBe(true);
    expect(osViolations.some((v) => v.file.startsWith("providers/input/cap.rs:"))).toBe(true);
    expect(
      osViolations.filter((v) => v.file.startsWith("application/pipelines/foo.rs:")).length,
    ).toBe(2);
  });

  it("拦截 domain / application 引用 tauri::AppHandle、std::fs、OS SDK 及 crate::adapters", () => {
    const tauriSrcRoot = createFixtureTree({
      "domain/bad.rs": `
        use std::{fs, io};
        use crate::providers::SettingsStore;
        use crate::application::Pipeline;
        pub fn bad_fn() {
            let _ = fs::read_to_string("x");
            let _ = core_graphics::event::CGEventType::Null;
        }
      `,
      "providers/bad.rs": `
        use tauri_plugin_opener::OpenerExt;
        pub fn bad_provider(h: &tauri::AppHandle) {
            let _ = h;
        }
      `,
      "application/bad.rs": `
        use crate::adapters::FsSettingsStore;
        use entrypoints::commands;

        #[cfg(test)]
        mod tests {
            use std::fs;
        }

        // 测试块之后的生产代码仍必须被严格拦截
        pub fn leaked_prod_io() {
            let _ = std::fs::write("a", "b");
            let _ = crate::entrypoints::commands::ping();
            let _ = adapters::helper();
            let _ = windows::core::HRESULT(0);
            let _ = core_foundation::base::kCFAllocatorDefault;
        }
      `,
    });

    const result = checkBackendArchitecture(tauriSrcRoot);
    expect(result.ok).toBe(false);
    const ruleIds = new Set(result.violations.map((v) => v.ruleId));
    expect(ruleIds.has("BACKEND_FORBIDDEN_STD_FS")).toBe(true);
    expect(ruleIds.has("BACKEND_FORBIDDEN_TAURI")).toBe(true);
    expect(ruleIds.has("BACKEND_FORBIDDEN_OS_SDK")).toBe(true);
    expect(ruleIds.has("BACKEND_FORBIDDEN_ADAPTERS_OR_ENTRYPOINTS")).toBe(true);
    expect(ruleIds.has("BACKEND_DOMAIN_FORBIDDEN_LAYER")).toBe(true);
    expect(
      result.violations.some(
        (v) => v.file.startsWith("application/bad.rs:") && v.ruleId === "BACKEND_FORBIDDEN_STD_FS",
      ),
    ).toBe(true);
  });

  it("缺失四层目录或目录下 0 个 .rs 文件时报错（防假绿）", () => {
    const emptyDir = createEmptyDir();
    const missingRes = checkBackendArchitecture(emptyDir);
    expect(missingRes.ok).toBe(false);
    expect(missingRes.violations.filter((v) => v.ruleId === "BACKEND_MISSING_LAYER").length).toBe(
      3,
    );

    const zeroFilesRoot = createEmptyDir();
    fs.mkdirSync(path.join(zeroFilesRoot, "domain"));
    fs.mkdirSync(path.join(zeroFilesRoot, "providers"));
    fs.mkdirSync(path.join(zeroFilesRoot, "application"));
    const zeroRes = checkBackendArchitecture(zeroFilesRoot);
    expect(zeroRes.ok).toBe(false);
    expect(zeroRes.violations.filter((v) => v.ruleId === "BACKEND_ZERO_FILES").length).toBe(3);
  });

  it("runArchitectureCheck 联合校验合法客户端与合法后端返回 ok=true", () => {
    const workspace = createFixtureTree({
      "src/types/a.ts": `export type A = string;`,
      "src/main.ts": `import type { A } from "./types/a"; export const x: A = "ok";`,
      "src-tauri/src/domain/mod.rs": `pub struct Item;`,
      "src-tauri/src/providers/mod.rs": `use crate::domain::Item; pub trait Repo { fn get(&self) -> Item; }`,
      "src-tauri/src/application/mod.rs": `use crate::providers::Repo; pub fn run(r: &dyn Repo) { let _ = r.get(); }`,
    });

    const combined = runArchitectureCheck({
      clientRoot: path.join(workspace, "src"),
      backendRoot: path.join(workspace, "src-tauri/src"),
    });
    expect(combined.ok).toBe(true);
    expect(combined.violations).toEqual([]);
  });

  it("BUG-24: 校验 Rust 5 层完整依赖矩阵、#![cfg(...)] 内层属性与 use/mod 精确行号", () => {
    const validRoot = createFixtureTree({
      "domain/mod.rs": `pub struct Item;`,
      "providers/mod.rs": `use crate::domain::Item; pub trait Store { fn load(&self) -> Item; }`,
      "application/mod.rs": `use crate::providers::Store; pub fn exec(s: &dyn Store) { let _ = s.load(); }`,
      "adapters/fs_store.rs": `
        #![cfg(target_os = "macos")]
        use crate::domain::Item;
        use crate::providers::Store;
        pub struct FsStore;
        impl Store for FsStore {
            fn load(&self) -> Item { let _ = std::fs::read("x"); Item }
        }
      `,
      "entrypoints/commands.rs": `
        use crate::composition::AppRuntime;
        use crate::domain::Item;
        pub fn cmd(_r: &AppRuntime) -> Item { Item }
      `,
      "composition.rs": `
        use crate::adapters::fs_store::FsStore;
        use crate::application::exec;
        pub struct AppRuntime;
        pub fn boot() { exec(&FsStore); }
      `,
    });

    const validResult = checkBackendArchitecture(validRoot);
    expect(validResult.ok).toBe(true);
    expect(validResult.scannedFiles).toBe(6);

    const invalidRoot = createFixtureTree({
      "domain/exact.rs": [
        "// line 1 comment",
        "pub struct DomainType;",
        "use std::fs;",
        "use crate::composition::AppRuntime;",
      ].join("\n"),
      "domain/inner_cfg.rs": `#![cfg(target_os = "macos")]\npub struct Inner;`,
      "providers/bad_provider.rs": [
        "#![cfg(windows)]",
        "use crate::application::Pipeline;",
        "use crate::adapters::FsStore;",
        "use crate::composition::AppRuntime;",
        "use crate::entrypoints::commands;",
      ].join("\n"),
      "application/exact_mod.rs": [
        "pub struct AppSvc;",
        "",
        "use crate::composition::AppRuntime;",
        "mod adapters;",
        "#[cfg_attr(target_os = \"macos\", allow(dead_code))]",
        "pub fn f() {}",
      ].join("\n"),
      "adapters/reverse_bad.rs": [
        "use crate::application::Pipeline;",
        "use crate::composition::AppRuntime;",
        "use crate::entrypoints::commands;",
      ].join("\n"),
      "entrypoints/bad_cmd.rs": `use crate::adapters::FsStore;`,
    });

    const badResult = checkBackendArchitecture(invalidRoot);
    expect(badResult.ok).toBe(false);

    // Exact line numbers (no off-by-one from leading newline!)
    expect(
      badResult.violations.some(
        (v) => v.file === "domain/exact.rs:3" && v.ruleId === "BACKEND_FORBIDDEN_STD_FS",
      ),
    ).toBe(true);
    expect(
      badResult.violations.some(
        (v) =>
          v.file === "domain/exact.rs:4" &&
          v.ruleId === "BACKEND_FORBIDDEN_ADAPTERS_OR_ENTRYPOINTS",
      ),
    ).toBe(true);
    expect(
      badResult.violations.some(
        (v) => v.file === "application/exact_mod.rs:3" && v.target === "use crate::composition::AppRuntime",
      ),
    ).toBe(true);
    expect(
      badResult.violations.some(
        (v) => v.file === "application/exact_mod.rs:4" && v.target === "mod adapters",
      ),
    ).toBe(true);

    // Inner #![cfg(...)] and #[cfg_attr(...)]
    expect(
      badResult.violations.some(
        (v) => v.file === "domain/inner_cfg.rs:1" && v.ruleId === "BACKEND_FORBIDDEN_OS_CFG",
      ),
    ).toBe(true);
    expect(
      badResult.violations.some(
        (v) => v.file === "providers/bad_provider.rs:1" && v.ruleId === "BACKEND_FORBIDDEN_OS_CFG",
      ),
    ).toBe(true);
    expect(
      badResult.violations.some(
        (v) => v.file === "application/exact_mod.rs:5" && v.ruleId === "BACKEND_FORBIDDEN_OS_CFG",
      ),
    ).toBe(true);

    // 5-layer reverse dependencies
    expect(
      badResult.violations.filter((v) => v.file.startsWith("providers/bad_provider.rs:")).length,
    ).toBeGreaterThanOrEqual(5);
    expect(
      badResult.violations.filter((v) => v.file.startsWith("adapters/reverse_bad.rs:")).length,
    ).toBe(3);
    expect(
      badResult.violations.some(
        (v) =>
          v.file === "entrypoints/bad_cmd.rs:1" &&
          v.ruleId === "BACKEND_FORBIDDEN_LAYER_DEPENDENCY",
      ),
    ).toBe(true);
  });

  it("BUG-24 Round 2: 拦截 #![cfg(unix)] / target_family、语句级 super::super::adapters、带空格 :: 与多行 pub(crate) 行号", () => {
    const tauriSrcRoot = createFixtureTree({
      "domain/unix_inner.rs": [
        "#![cfg(unix)]",
        "pub(crate)",
        "use std::{fs, io};",
      ].join("\n"),
      "providers/family_cfg.rs": [
        "#[cfg(target_family = \"unix\")]",
        "pub fn unix_only() {}",
      ].join("\n"),
      "application/pipelines/nested/stmt_leak.rs": [
        "// 安全注释: super::super::adapters::ignored() 与 crate :: adapters :: ignored()",
        "use crate :: adapters :: FsStore;",
        "pub fn leak_in_body() {",
        "    let _ = super::super::adapters::helper();",
        "    let _ = crate :: entrypoints :: commands :: ping();",
        "}",
      ].join("\n"),
    });

    const result = checkBackendArchitecture(tauriSrcRoot);
    expect(result.ok).toBe(false);

    // #![cfg(unix)] and #[cfg(target_family = ...)]
    expect(
      result.violations.some(
        (v) => v.file === "domain/unix_inner.rs:1" && v.ruleId === "BACKEND_FORBIDDEN_OS_CFG",
      ),
    ).toBe(true);
    expect(
      result.violations.some(
        (v) => v.file === "providers/family_cfg.rs:1" && v.ruleId === "BACKEND_FORBIDDEN_OS_CFG",
      ),
    ).toBe(true);

    // Multi-line pub(crate) on line 2 + use std::{fs, io}; on line 3 MUST report line 3
    expect(
      result.violations.some(
        (v) => v.file === "domain/unix_inner.rs:3" && v.ruleId === "BACKEND_FORBIDDEN_STD_FS",
      ),
    ).toBe(true);
    expect(
      result.violations.some(
        (v) => v.file === "domain/unix_inner.rs:2" && v.ruleId === "BACKEND_FORBIDDEN_STD_FS",
      ),
    ).toBe(false);

    // Whitespace around :: in use & inline statements, plus super::super::adapters:: inside function body
    // while ignoring line 1 comment
    const appViolations = result.violations.filter((v) =>
      v.file.startsWith("application/pipelines/nested/stmt_leak.rs:"),
    );
    expect(appViolations.some((v) => v.file.endsWith(":1"))).toBe(false);
    expect(
      appViolations.some((v) => v.file.endsWith(":2") && v.target === "use crate::adapters::FsStore"),
    ).toBe(true);
    expect(appViolations.some((v) => v.file.endsWith(":4"))).toBe(true);
    expect(appViolations.some((v) => v.file.endsWith(":5"))).toBe(true);
  });

  it("BUG-24 Round 3: 拦截 r# 原始标识符、同行多条 use 拆分、#![cfg(target_arch)] 与 #![cfg(target_env)]", () => {
    const tauriSrcRoot = createFixtureTree({
      "domain/arch_cfg.rs": [
        `#![cfg(target_arch = "aarch64")]`,
        `pub struct ArchOnly;`,
      ].join("\n"),
      "providers/env_cfg.rs": [
        `#![cfg(target_env = "msvc")]`,
        `pub trait EnvOnly {}`,
      ].join("\n"),
      "application/raw_and_multi_use.rs": [
        `use crate::r#adapters::platform;`,
        `use crate::domain;use crate::{adapters};`,
      ].join("\n"),
    });

    const result = checkBackendArchitecture(tauriSrcRoot);
    expect(result.ok).toBe(false);

    expect(
      result.violations.some(
        (v) => v.file === "domain/arch_cfg.rs:1" && v.ruleId === "BACKEND_FORBIDDEN_OS_CFG",
      ),
    ).toBe(true);
    expect(
      result.violations.some(
        (v) => v.file === "providers/env_cfg.rs:1" && v.ruleId === "BACKEND_FORBIDDEN_OS_CFG",
      ),
    ).toBe(true);
    expect(
      result.violations.some(
        (v) =>
          v.file === "application/raw_and_multi_use.rs:1" &&
          v.target === "use crate::adapters::platform",
      ),
    ).toBe(true);
    expect(
      result.violations.some(
        (v) =>
          v.file === "application/raw_and_multi_use.rs:2" &&
          v.target === "use crate::adapters",
      ),
    ).toBe(true);
  });

  it("BUG-24 Round 4: 拦截所有 target_* 平台谓词（target_feature / target_has_atomic 等）并放行普通 cfg(feature)", () => {
    const tauriSrcRoot = createFixtureTree({
      "domain/target_preds.rs": [
        `#[cfg(feature = "extra")]`,
        `pub fn allowed_feature_flag() {}`,
        `#[cfg(target_feature = "sse2")]`,
        `pub fn simd_only() {}`,
      ].join("\n"),
      "providers/atomic_cfg.rs": [
        `#[cfg(target_has_atomic = "64")]`,
        `pub trait Atomic64 {}`,
      ].join("\n"),
      "application/macro_target_feature.rs": [
        `pub fn has_neon() -> bool {`,
        `    cfg!(target_feature = "neon")`,
        `}`,
      ].join("\n"),
    });

    const result = checkBackendArchitecture(tauriSrcRoot);
    expect(result.ok).toBe(false);

    expect(result.violations.some((v) => v.file === "domain/target_preds.rs:1")).toBe(false);
    expect(
      result.violations.some(
        (v) => v.file === "domain/target_preds.rs:3" && v.ruleId === "BACKEND_FORBIDDEN_OS_CFG",
      ),
    ).toBe(true);
    expect(
      result.violations.some(
        (v) => v.file === "providers/atomic_cfg.rs:1" && v.ruleId === "BACKEND_FORBIDDEN_OS_CFG",
      ),
    ).toBe(true);
    expect(
      result.violations.some(
        (v) =>
          v.file === "application/macro_target_feature.rs:2" &&
          v.ruleId === "BACKEND_FORBIDDEN_OS_CFG",
      ),
    ).toBe(true);
  });
});
