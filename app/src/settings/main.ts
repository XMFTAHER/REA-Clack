// 设置窗口装配入口(Composition Root):
// 唯一允许同时导入 adapters、activities 与 presentation 完成依赖装配的入口。

import { PreviewSettingsAdapter } from "../adapters/previewPetAdapter";
import { isTauriEnvironment, TauriSettingsAdapter } from "../adapters/tauriPetAdapter";
import { SettingsActivity } from "../activities/settingsActivity";
import { SettingsView } from "../presentation/settingsView";
import "../style.css";
import "../presentation/settings.css";

const root = document.querySelector<HTMLElement>("#app");
if (!root) throw new Error("#app 不存在");

const gateway = isTauriEnvironment() ? new TauriSettingsAdapter() : new PreviewSettingsAdapter();
const activity = new SettingsActivity(gateway);
const view = new SettingsView(root, activity);

void activity.load().then(() => {
  root.focus();
});

window.addEventListener("beforeunload", () => {
  view.dispose();
  activity.dispose();
});
