# 新桌宠开发与 `.reapet` 打包实战指南

本指南面向美术设计师、Live2D 模型作者与开发者，介绍如何从零制作或转换生成符合 [PET_PACK_SPEC.md](./PET_PACK_SPEC.md) 规范的桌宠包，并使用 CLI 工具与设置界面完成校验、调试、打包、导入与导出。

---

## 一、选型与三条开发路径

| 路径 | 渲染引擎 (`rendererKind`) | 适用场景 | 核心资产 |
|---|---|---|---|
| **路径 A：从零制作 2D 骨骼网格桌宠** | `mesh-rig` | 原创立绘、PSD/SVG/PNG 分层角色、需要连续张嘴/弹性形变 | `pet.manifest.json` + `rig.json` + `atlas.json` + `atlas.png` + `animations.json` |
| **路径 B：转换 Live2D Cubism v3 模型** | `mesh-rig` | 已有 Live2D `.rig.json` / `.physics3.json` / `.motion3.json` / `.exp3.json` 与纹理图集 | 通过转换脚本生成标准 `mesh-rig` 资产包（含可选 `walking/` 行走帧） |
| **路径 C：制作轻量调色板猫咪** | `procedural-cat` | 零图片快速定制毛色/重点色/虎斑猫，体积极小（< 2 KB） | `pet.manifest.json` + `palette.json`（可选 `avatar.svg`） |

---

## 二、路径 A：从 PSD / SVG / PNG 分层制作 2D `mesh-rig` 桌宠

### 2.1 分层切图规范

建议在 **1024 × 1024** 透明底画布上绘制角色（默认正面坐在虚拟键盘后方）：

1. **身体与面部部件（归入 `renderPass: "back"`）**：
   - `Body`（躯干）、`Belly`（肚皮/装饰）、`Head`（头部）、`Ear_L` / `Ear_R`（耳朵）、`Tail`（尾巴）；
   - `Eye_L` / `Eye_R`（眼白）、`Pupil_L` / `Pupil_R`（瞳孔，需在 `rig.json` 中设置 `"maskSlot": "Eye_L"` 裁切到眼白内）、`Eyelid_L` / `Eyelid_R`（闭眼弧线）；
   - `Mouth_Closed` / `Mouth_Open`（闭合与张开嘴型）、`Cheek_L` / `Cheek_R`（腮红）。
2. **前肢与手爪部件（归入 `renderPass: "front"`）**：
   - `Arm_L` / `Arm_R`（前臂）、`Hand_L` / `Hand_R`（前爪）。
   - **重要**：将前臂与手爪设为 `renderPass: "front"`，引擎会在桌面虚拟键盘与鼠标**之后**绘制它们，使双爪在打字与握鼠时自然压在键帽与鼠标上方。
3. **图集打包**：
   - 将所有图层打入一张 RGBA 图集 `atlas.png`（建议尺寸 `2048 × 2048`，各部件之间留出 **8 ~ 12 px** 外扩边距防止采样渗色）。
   - 在 `atlas.json` 中记录每个部件在图集中的像素矩形 `atlasRect`、原画布位置 `sourceRect` 与归一化 `uvRect`。

### 2.2 编写 `rig.json`（骨骼 + 网格 + 声明式绑定）

1. **定义 `bones`**：以 `Root` 位于 `groundAnchor`（例如 `(512, 886)`）为起点，建立 `Body -> Face -> Eye_L/R -> Pupil_L/R` 与 `Body -> Arm_L/R -> Hand_L/R` 层级。
2. **构建三角形网格 `slots[].mesh`**：
   - 刚性小部件（如眼睛、手爪）使用 `1 × 1` 或 `2 × 2` 网格即可；
   - 需要呼吸鼓肚、果冻拉扯或长臂伸展的部件（如 `Body`、`Arm_L`、`Arm_R`）建议使用 `4 × 4` 至 `2 × 6` 细分网格，并在 `weights` 中为顶部（肩部）与底部（腕部）顶点分配平滑过渡权重。
3. **配置声明式驱动规则**：
   - `boneBindings` / `boneClamps`：将参数（如 `BodyAngle`、`Breath`、`EyeLookX`）绑定到 `dx` / `dy` / `drot` / `sx` / `sy`；
   - `physicsChains`：为发饰、奶油尖、耳朵、尾巴或手腕添加二阶阻尼弹簧惯性；
   - `signalMap`：将 `gazeX/Y`、`typingActivity`、`typingPulse`、`dragX/Y` 等标准化信号（详见 [PET_PACK_SPEC.md 第 7 节](./PET_PACK_SPEC.md#7-内置标准化信号列表normalizedpetsignals)）映射到角色参数；
   - `opacityRule` / `morphRule`：配置闭眼切换、张嘴淡入与呼吸鼓肚形变。

### 2.3 编写 `animations.json` 与 `pet.manifest.json`

- 在 `animations.json` 中列出 `parameters` 的 `[min, max, default]`、`expressions` 表情覆盖、`states`（`idle`、`hover`、`happy`、`wave`、`thinking`、`talking`、`surprised`、`sleep`、`dragging`、`landing`）以及可选 `motions`。
- 在 `pet.manifest.json` 中将 `rendererKind` 设为 `"mesh-rig"`，声明 `capabilities` 与 `interactions.hitZones`（参见第五节坐标对齐）。

---

## 三、路径 B：转换 Live2D Cubism v3 模型（以 `Pig_Live2D` 为例）

仓库中已内置完整的转换参考脚本 `app/tools/convert_pig_pet.mjs`，用于将 `Pig_Live2D/`（Cubism v3 JSON + 纹理图集 + 行走精灵帧）一键转换为标准桌宠包 `app/public/assets/pets/pig/`。下面拆解其核心工程实践，供转换其他 Live2D 模型时对照使用：

### 3.1 输入源资产对照

`Pig_Live2D` 的原始结构：
- `model/Pig_Live2D.rig.json`：15 节点 Deformer 树（`Root` → `Body_Deformer` / `Head_Deformer` 及子 Deformer）、20 组骨架锚点（`Ground_Line`、`Shoulder_L/R`、`Paw_Tip_L/R`、`Ear_Root_L/R` 等）以及 21 个 Live2D 参数（`ParamAngleX` ~ `ParamMouthState`）。
- `model/Pig_Live2D.physics3.json`：6 组阻尼摆动链（左耳、右耳、卷尾、头部随动、左臂惯性、右臂惯性）。
- `textures/texture_00.png` & `texture_00.atlas.json`：2048 × 2048 图集（含 `canvasPos` 与 `uv`）。
- `motions/*.motion3.json` & `expressions/*.exp3.json`：Cubism 贝塞尔曲线动作与表情。
- `motions/walking/`：`walking.json` + `walk_01.png ~ walk_05.png`（512 × 512 侧向行走序列）。

### 3.2 关键转换步骤（`convert_pig_pet.mjs` 核心逻辑）

1. **图集与纹理标准化**：
   - 将 `texture_00.png` 复制为 `atlas.png`；
   - 将 `texture_00.atlas.json` 中的每个 `frame` 转换为标准 `atlas.json` 格式（`atlasRect`、`sourceRect`、`uvRect`）。
2. **`back` 与 `front` 双通道分层**：
   - 将 `Tail_Curl`、`Leg_Left/Right`、`Body_*`、`Belly_White`、`Head_*`、`Ear_*`、`Blush_*`、`Eye_*`、`Nose*`、`Mouth*` 及状态特效图层归入 `renderPass: "back"`；
   - 将 `Arm_Left`、`Arm_Right`、`Paw_Left`、`Paw_Right` 显式归入 `renderPass: "front"`，确保小猪双手抬起打字和抓鼠标时位于虚拟键盘与鼠标之上。
3. **6 行细分手臂网格与 `pawIK` 蒙皮权重**：
   - 对 `Arm_Left` 与 `Arm_Right` 生成 **2 列 × 6 行**细分三角网格，肩部顶行分配 `Body` 与手臂过渡权重（如 `[["Body", 0.35], ["Arm_Left", 0.65]]` 逐行渐变至 `[["Arm_Left", 1]]`），保证在 `pawIK` 大幅伸展时肩部无缝嵌入躯干；
   - `Paw_Left` / `Paw_Right` 保持纯 `[["Paw_Left", 1]]` / `[["Paw_Right", 1]]` 刚性权重，手爪在移动到键帽或鼠标上时不产生畸变；
   - 在 `rig.json` 中配置：
     ```json
     "pawIK": {
       "leftArmBone": "Arm_Left",
       "leftHandBone": "Paw_Left",
       "rightArmBone": "Arm_Right",
       "rightHandBone": "Paw_Right",
       "maxReach": 360,
       "stretchLimit": 4.6
     }
     ```
   - 其余头/身/耳/眼/尾部件按需要生成 `4 × 4` 或 `2 × 2` 网格以承载局部形变与 2.5D 视差。
4. **离散嘴型与闭眼切换（`opacityRule`）**：
   - **眼部阈值切换**：`Eye_Left` / `Eye_Right`（及高光）使用 `step` 规则在 `ParamEyeLOpen >= 0.22`（或 `ParamEyeROpen >= 0.22`）时显示；低于 `0.22` 时切换为 `Eye_Left_Closed` / `Eye_Right_Closed` 闭眼弧线图层。
   - **三态离散嘴型**：
     - `Mouth`（微笑）使用 `{ "kind": "range", "param": "ParamMouthState", "min": 0.5, "max": 1.5, "fadeIn": 0.25 }`，仅在参数落入 `[0.5, 1.5)` 时显示；
     - `Mouth_Sleeping`（睡眠细线）使用 `{ "kind": "step", "param": "ParamMouthState", "threshold": 1.5, "above": 1, "below": 0 }`；
     - 默认 `ParamMouthState = 0` 时两者均隐藏。
   - **状态特效图层**：`Typing_Effect`、`Sleep_Effect`、`Interaction_Effect` 使用 `state` 规则（配合 `signal` / `signalThreshold` 兜底，例如 `typingActivity >= 0.25`、`privacy >= 0.5`），实现显式切换状态与实时键鼠输入双触发。
   - 在 `pet.manifest.json` 中对应声明 `"mouthMode": "discrete"`。
5. **物理链转换（参考 `Physics3` 生成 `physicsChains`）**：
   - `convert_pig_pet.mjs` 以 `Pig_Live2D.physics3.json` 的 6 组摆动定义为参考，为 `rig.json` 生成校准后的二阶阻尼弹簧 `physicsChains`（`PhysicsSetting_EarL` / `EarR` → `ParamEarL` / `ParamEarR`、`PhysicsSetting_Tail` → `ParamTailAngle`、`PhysicsSetting_HeadFollow` → `ParamAngleZ`、`PhysicsSetting_ArmL` / `ArmR` → `ParamArmLAngle` / `ParamArmRAngle`），使用等效角频率 `omega`、阻尼比 `zeta`、幅值上限 `clampAmp`、`impulseScale`/`impulseKind` 及驱动输入权重 `targetScale` / `derivativeScale`（替代原版 Cubism 顶点半径积分），使小猪在转头、打字或被拖拽时自然回弹。
6. **标准化信号映射（`signalMap`）与动作转换（`Motion3` / `Exp3`）**：
   - 在 `signalMap` 中把 `gazeX/Y` 映射到 `ParamEyeBallX/Y` 与 `ParamAngleX/Y`，把 `breath` 映射到 `ParamBreath` / `ParamBodyBreath` / `ParamNoseScale`，把 `typingActivity` / `sleeping` 映射到 `ParamMouthState` 与闭眼参数。
   - 将 `.motion3.json` 的贝塞尔采样与 `.exp3.json` 展平写入 `animations.json`，并补充 `hover`、`happy`、`wave`、`thinking`、`talking`、`surprised`、`dragging`、`landing` 片段，使预览状态栏与点击反应全部可用。
7. **运行转换脚本**：
   ```bash
   node app/tools/convert_pig_pet.mjs --src <path/to/Pig_Live2D> [--out <out_dir>]
   ```

---

## 四、路径 C：创建轻量 `procedural-cat` 调色板桌宠

如果你只需要一只配色独特的猫咪（如三花、蓝猫、橘猫或奶牛猫），完全不需要准备任何图片或骨骼网格：

1. 新建目录 `my-orange-cat/`。
2. 创建 `palette.json`：
   ```json
   {
     "fur": "#f4b16e",
     "edge": "#8a5223",
     "iris": "#58b970",
     "whisker": "#6e4623",
     "point": "#d97f36",
     "tabby": true,
     "stripe": "#b55d19"
   }
   ```
   - 设置 `"tabby": true` 可开启虎斑条纹绘制，可通过 `"stripe"` 指定条纹颜色；
   - 如需暹罗猫式的重点色面罩与深色耳爪，可配置 `"point"`；纯色猫可省略 `"point"`、`"tabby"` 与 `"stripe"`。
3. 创建 `pet.manifest.json`：
   - `"rendererKind": "procedural-cat"`
   - `"assets": { "palette": "palette.json", "duelVoice": "/assets/duel.wav" }`
   - `"stageAlignment": { "sourceSize": { "w": 564, "h": 480 }, "groundAnchor": { "x": 230, "y": 330 }, "assetToWorld": 1, "providesOwnShadow": false }`
   - `"capabilities": { "gazeTracking": true, "mouthMode": "none", "lipSync": false, "dragPhysics": false, "clickReactions": false, "wireframeDebug": false, "states": ["idle", "typing", "mouse", "sleeping", "privacy", "paused"], "expressions": [], "motions": [] }`
   - `"handover": { "style": "cat-duel", "duelGroup": "cat", "voiceAudio": "/assets/duel.wav" }`
4. （可选）添加 `avatar.svg` 用于设置页卡片展示；若省略，设置面板会根据 `palette.json` 自动渲染猫咪头像。

---

## 五、舞台对齐与交互行为调优要点

### 5.1 舞台坐标对齐（`stageAlignment`）

REA-Clack 的世界画布固定为 `564 × 480`，虚拟键盘后方的角色标准落脚点为 `worldAnchor = (230, 335)`：

- **`groundAnchor`**：填写角色源画布中脚底/底部正中接触桌面的像素坐标（例如 Bingo 为 `(512, 886)`，Pig 为 `(512, 872)`）。
- **缩放控制**：
  - 精准固定倍率：填写 `assetToWorld`（如 Bingo 为 `0.285`；Pig 为 `0.31`，可使身高约 `220px` 且双爪精准落入 `PAW_REST`）；
  - 高度推算兜底：若省略 `assetToWorld`，引擎将按 `targetWorldHeight / sourceSize.h` 自动换算。
- **`renderMargin`**：建议保持 `320`（源画布像素），避免手爪伸向最左侧鼠标位或拖拽甩动时在离屏边界被裁切。
- **`providesOwnShadow`**：若角色图集自带地面阴影图层（如 Bingo），设为 `true`；否则设为 `false`，由舞台统一绘制椭圆投影。

### 5.2 `pawIK` 与 `typingFallback`

- **启用 `pawIK`**：适用于有独立 `Arm` 和 `Hand/Paw` 骨骼的角色（如 Bingo、Pig）。打字时左右手会主动追踪按下的虚拟键帽中心；移动鼠标时爪部会自动伸向虚拟鼠标或触控板位置。
  - 注意在 `rig.json` 中合理校准 `pawIK.maxReach`（Bingo 为 `360`，Pig 需根据肩距鼠标区域校准如 `520`）与 `stretchLimit`（推荐 `4.6`），防止极远键位把手臂拉断或够不到最左侧鼠标边界。
- **关闭 `pawIK` + 配置 `typingFallback`**：若你的角色是 Q 版无长臂或自定义程序化猫咪，可将 `capabilities.pawIK` 设为 `false`，并配置 `interactions.typingFallback`：
  - 每次按键敲击时，`CharacterStage` 与 `SignalNormalizer` 会实时从 `pose.flashes` 时间戳派生瞬时脉冲 `typingPulse`，驱动 `ProceduralCatActor`（或无 IK 的 `MeshRigActor`）即时响应：
    - `"bounce"`：躯干垂直轻弹；
    - `"nod"`：头部随敲击轻点；
    - `"ear-twitch"`：双耳对称微抖；
    - `"none"`：仅保留键盘/手臂基础动画，不附加额外律动。

### 5.3 `hitZones` 点击反应与 `handover` 切换风格

- **点击热区 `interactions.hitZones`**：
  - 将头部、耳朵、鼻子、肚皮、爪子配置为不同椭圆热区（绑定 `bone` + `offset` + `rx/ry` + `action`），如摸头顶 `"surprised"`、点爪子 `"wave"`、摸肚子 `"happy"`。
  - 坐标默认处于资产空间（`"space": "asset"`），引擎会随骨骼实时变形并转换到窗口命中区（同时驱动透明窗口 macOS/Windows 鼠标穿透识别）。
- **交接演出 `handover`**：
  - `"cat-duel"`（配合 `"duelGroup": "cat"`）：仅在两只同属 `"cat"` 阵营的程序化猫咪间触发原版“对峙抢座”演出与语音。
  - `"push-squish"` / `"hop-slide"`：任意两个角色（如 `Bingo ↔ Pig`、`Pig ↔ 黑猫`、自定义 `.reapet` ↔ 内置角色）切换时自动使用通用推挤/滑入交接演出，无需为新角色单独编写交接代码。

---

## 六、打包、校验、本地预览与 UI 导入导出

### 6.1 使用 CLI 工具 `pack_pet.mjs`

仓库提供命令行工具 `app/tools/pack_pet.mjs`，用于校验目录、打包 `.reapet` 与解包还原：

```bash
# 1. 校验未打包目录或已打包 .reapet 文件（ID、路径安全、必需资产、体积限制）
node app/tools/pack_pet.mjs validate app/public/assets/pets/pig

# 2. 将角色目录打包为单文件 .reapet
node app/tools/pack_pet.mjs pack app/public/assets/pets/pig ./pig.reapet

# 3. 校验打包产物
node app/tools/pack_pet.mjs validate ./pig.reapet

# 4. 解包 .reapet 到指定目录检查内容
node app/tools/pack_pet.mjs unpack ./pig.reapet /tmp/pig-unpacked
```

### 6.2 在浏览器预览台调试

启动前端开发服务器后打开主预览页即可在浏览器中完整测试新角色：

```bash
cd app && npm run dev
```

1. **查看角色列表与切换**：页面底部的角色切换栏会自动渲染所有内置角色与已导入的 `.reapet` 角色，点击即可预览入场/交接动画。
2. **测试状态与输入响应**：
   - 状态控制栏会根据当前角色的 `capabilities.states` 动态启用/展示状态按钮（如 `Idle`、`Happy`、`Wave`、`Thinking`、`Talking`、`Surprised`、`Sleep`）；
   - 使用“试试打字 / 长按演示”测试 `pawIK` 手臂伸展或 `typingFallback`；
   - 勾选“骨骼网格调试”（需 `capabilities.wireframeDebug: true`）实时检查骨骼父子连线、三角网格拓扑与受击/裁剪情况。
3. **控制台脚本调试**：打开开发者工具，可通过全局 `window.Pet`（当激活角色支持兼容 API 时亦保留 `window.Bingo` 别名）调用：
   ```js
   window.Pet.setState("happy");
   window.Pet.playMotion("wave");
   window.Pet.setLipSync(0.8, 0.9);
   ```

### 6.3 在设置界面（Settings UI）导入与导出 `.reapet`

无论是 Tauri 桌面客户端还是浏览器预览模式（设置页 `/settings.html`，由浏览器本地持久化存储驱动），均可直接可视化管理桌宠包：

1. **导入桌宠包**：
   - 打开「设置 → 通用 → 桌宠角色」；
   - 点击 **「导入 .reapet 角色包」** 按钮，选择本地 `.reapet` 文件；
   - 导入成功后，角色卡片会立即出现在角色网格中（显示头像、名称、副标题及能力徽章），桌面端系统托盘「切换角色」子菜单也会同步刷新；点击卡片即可立即切换启用。
   - *注意*：若遇到 `id` 格式不合法、路径包含 `..`、包体超过 `25 MiB` / `64` 个文件或与内置 `id` 冲突，界面会弹出明确的错误提示并阻止导入。
2. **导出桌宠包**：
   - 点击任意角色卡片上的 **「导出 .reapet」** 按钮，即可将当前角色打包下载为 `<id>.reapet`，方便分享或二创。
3. **删除用户角色**：
   - 仅用户自行导入的自定义角色卡片会显示 **「删除」** 按钮（内置角色受保护不可删除）；
   - 若删除的恰好是当前正在使用的角色，系统会自动安全回退切换为默认角色 `bingo`。
