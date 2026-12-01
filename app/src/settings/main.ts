// 设置窗口装配入口(Composition Root):
// 唯一允许同时导入 adapters、activities 与 presentation 完成依赖装配的入口。

import { PreviewSettingsAdapter } from "../adapters/previewPetAdapter";
import { PreviewPetPackAdapter } from "../adapters/previewPetPackAdapter";
import { isTauriEnvironment, TauriSettingsAdapter } from "../adapters/tauriPetAdapter";
import { TauriPetPackAdapter } from "../adapters/tauriPetPackAdapter";
import { SettingsActivity } from "../activities/settingsActivity";
import { SettingsView } from "../presentation/settingsView";
import "../style.css";
import "../presentation/settings.css";

const root = document.querySelector<HTMLElement>("#app");
if (!root) throw new Error("#app 不存在");

const isNative = isTauriEnvironment();
const gateway = isNative ? new TauriSettingsAdapter() : new PreviewSettingsAdapter();
const petPackGateway = isNative ? new TauriPetPackAdapter() : new PreviewPetPackAdapter();
const activity = new SettingsActivity(gateway, petPackGateway);
const view = new SettingsView(root, activity);

void activity.load().then(() => {
  root.focus();
});

window.addEventListener("beforeunload", () => {
  view.dispose();
  activity.dispose();
});
