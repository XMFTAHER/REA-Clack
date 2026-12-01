// 主窗口装配入口(Composition Root):
// 唯一允许同时导入 adapters、abilities、activities 与 presentation 完成依赖装配的入口。

import { BrowserInputProvider } from "./adapters/inputAdapters";
import { PreviewPetAdapter } from "./adapters/previewPetAdapter";
import { PreviewPetPackAdapter } from "./adapters/previewPetPackAdapter";
import { isTauriEnvironment, TauriPetAdapter } from "./adapters/tauriPetAdapter";
import { TauriPetPackAdapter } from "./adapters/tauriPetPackAdapter";
import { WebAudioSoundAdapter } from "./adapters/webAudioSoundAdapter";
import { CharacterStage } from "./abilities/character/characterStage";
import { PoseEngine } from "./abilities/pose/engine";
import { Renderer } from "./abilities/scene/renderer";
import { PetSessionActivity } from "./activities/petSessionActivity";
import { PetView } from "./presentation/petView";
import "./style.css";

const root = document.querySelector<HTMLElement>("#app");
if (!root) throw new Error("#app 不存在");

const isNative = isTauriEnvironment();
const gateway = isNative ? new TauriPetAdapter() : new PreviewPetAdapter();
const petPackGateway = isNative ? new TauriPetPackAdapter() : new PreviewPetPackAdapter();
const view = new PetView(root, isNative);
const characterStage = new CharacterStage();
const renderer = new Renderer(
  view.canvas,
  {
    scale: 1,
    showKeyLabels: false,
    showKeyBubbles: true,
    reducedMotion: false,
  },
  characterStage,
);
const engine = new PoseEngine({
  privacyMode: false,
  paused: false,
  reducedMotion: false,
  scale: 1,
  showKeyBubbles: true,
  idleSleepEnabled: true,
});
const activity = new PetSessionActivity({
  gateway,
  dragPort: gateway,
  petPackGateway,
  inputProvider: new BrowserInputProvider(),
  sound: new WebAudioSoundAdapter(),
  renderer,
  engine,
  characterStage,
  viewport: view.createViewportMetrics(),
  onRecoveryChange: (visible) => view.setRecoveryVisible(visible),
  onBreedChange: (breed) => view.syncBreed(breed),
  onStageChange: (info) => view.syncStage(info),
});

view.bindSession(activity);
activity.start().catch((err) => console.error("启动失败", err));

window.addEventListener("beforeunload", () => {
  view.dispose();
  activity.dispose();
});
