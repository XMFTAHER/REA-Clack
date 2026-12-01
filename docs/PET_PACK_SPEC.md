# `.reapet` 通用桌宠包技术规范（v1）

本文档定义 **REA-Clack** 通用桌宠引擎（Universal Pet Pack）的文件格式、清单契约、数据驱动骨骼网格规范、动画与调色板格式、标准化输入信号列表，以及导入/导出安全校验限制。

> 相关开发实战教程请参阅 [NEW_PET_DEVELOPMENT_GUIDE.md](./NEW_PET_DEVELOPMENT_GUIDE.md)。

---

## 1. `.reapet` 分发包格式（`reapet-bundle/v1`）

`.reapet` 是面向单文件分发、导入与导出的 **UTF-8 JSON 容器文件**（后缀为 `.reapet`），顶层结构为 `ReapetBundleV1`：

```json
{
  "format": "reapet-bundle/v1",
  "exportedAt": "2026-12-01T00:00:00.000Z",
  "manifest": { ... },
  "files": {
    "rig.json": {
      "encoding": "utf8",
      "mime": "application/json",
      "content": "{ ... }"
    },
    "atlas.png": {
      "encoding": "base64",
      "mime": "image/png",
      "content": "iVBORw0KGgoAAAANSUhEUg..."
    }
  }
}
```

### 1.1 顶层字段定义

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `format` | `string` | 是 | 固定为 `"reapet-bundle/v1"` |
| `exportedAt` | `string` | 是 | ISO-8601 UTC 时间戳，如 `2026-12-01T00:00:00.000Z` |
| `manifest` | `PetManifestV1` | 是 | 角色清单对象（导入时同时以此对象为准，自动写入或校验 `pet.manifest.json`） |
| `files` | `Record<string, ReapetFileEntry>` | 是 | 资源相对路径到文件内容的映射表（键为 POSIX 相对路径） |

### 1.2 `ReapetFileEntry` 字段定义

| 字段 | 类型 | 说明 |
|---|---|---|
| `encoding` | `"utf8" \| "base64"` | 文本 JSON/SVG 使用 `"utf8"`；PNG/WAV 等二进制资源必须使用 `"base64"`（不含 `data:...;base64,` 前缀） |
| `mime` | `string` | MIME 类型，如 `application/json`、`image/png`、`image/svg+xml`、`audio/wav` |
| `content` | `string` | 编码后的文件内容字符串 |

### 1.3 展开目录结构（未打包的 Pet Pack 目录）

在 `app/public/assets/pets/<id>/` 或本地解压目录中，桌宠包按目录形式存放：

- **`mesh-rig`（2D 骨骼网格角色）**：
  ```text
  <pet-id>/
  ├── pet.manifest.json
  ├── rig.json
  ├── atlas.json
  ├── atlas.png
  ├── animations.json
  ├── avatar.svg              # 可选（推荐，用于设置卡片与切换按钮头像）
  └── walking/                # 可选（当 capabilities.walkingSprite 为 true 时）
      ├── walking.json
      ├── walk_01.png
      └── ...
  ```

- **`procedural-cat`（零贴图程序化猫咪调色板角色）**：
  ```text
  <pet-id>/
  ├── pet.manifest.json
  ├── palette.json
  └── avatar.svg              # 可选（缺失时 UI 按 palette.json 自动回退渲染猫咪头像）
  ```

---

## 2. 安全校验与体量限制

所有导入路径（Tauri 后端 `domain/pet_pack.rs`、前端 `PetPackCodec`、CLI 工具 `app/tools/pack_pet.mjs`）均执行一致的硬性校验规则：

### 2.1 角色 ID 规范（`isValidPetId`）

- 正则表达式：`^[a-z0-9][a-z0-9_-]{1,47}$`
- 长度限制：**2 ~ 48 个字符**
- 字符集：仅允许小写 ASCII 字母 `a-z`、数字 `0-9`、连字符 `-` 和下划线 `_`，且必须以小写字母或数字开头。
- 内置保护 ID：`bingo`、`pig`、`black`、`siamese`（以及历史兼容别名 `huangzongzi`）。
  - 导入自定义 `.reapet` 包时**禁止覆盖内置 ID**；若需基于内置角色二创改版，请在 `pet.manifest.json` 中修改为自定义 `id`（例如 `my-bingo-pink`）。

### 2.2 相对路径安全规范（`isSafeRelativePath`）

`files` 的每个键与 `manifest` 引用的所有相对资产路径必须同时满足：

- 非空且总长度不超过 **256 个字符**（`1 ~ 256`）；
- 正则匹配：`^[a-zA-Z0-9][a-zA-Z0-9._/-]*$`（仅允许 ASCII 字母 `a-z` / `A-Z`、数字 `0-9`、`.`、`_`、`/`、`-`，且必须以字母或数字开头）；
- **禁止**以 `/` 或 `\` 开头（禁止绝对路径）、**禁止**以 `/` 结尾、**禁止**出现连续斜杠 `//`；
- **禁止**包含 `..`（禁止路径穿越）、`\`（统一使用 POSIX `/`）、`:`（禁止 Windows 盘符或协议前缀）以及 NUL 字节 `\0`；
- **禁止大小写碰撞路径**：包内不得存在仅大小写不同的路径（例如同时出现 `atlas.png` 与 `Atlas.png`，或与 `pet.manifest.json` 发生大小写冲突），以兼容 macOS / Windows 等大小写不敏感文件系统。

### 2.3 包体与文件配额限制

| 限制项 | 上限 | 说明 |
|---|---|---|
| 单包文件总数 | **64 个文件** | 含 `pet.manifest.json` 在内的总文件数上限（若 `files` 中未显式包含 `pet.manifest.json`，最多允许 63 个资产文件；若已包含则总键数不得超过 64，且不再重复计数） |
| 单文件解码后体积 | **10 MiB**（`10 * 1024 * 1024` 字节） | 针对解码后的原始字节计算（含序列化后的 `pet.manifest.json`） |
| 全包解码后总体积 | **25 MiB**（`25 * 1024 * 1024` 字节） | 所有资产文件解码后字节数与规范化 `pet.manifest.json` 序列化字节之和上限（无重复计数；CLI 读取 `.reapet` 原始 JSON 上限为 `40 MiB`，网页端导入文件上限为 `36 MiB`） |
| 必需文件与元素级结构完整性 | 强校验 | `manifest.interactions`、`manifest.handover` 与 `manifest.assets` 声明的所有必需文件必须齐全；且 `rig.json`（`bones` 每项须为含非空 `name` 字符串与有限 `x`/`y` 数值的对象、`slots` 每项须为含 `name`/`frame`/`bone` 字符串及 `mesh` 四数组的对象）、`atlas.json`（`frames` 每项须为对象）、`animations.json`（`parameters`/`states` 每项须为对象）、`palette.json`（须含非空 `fur`/`edge`/`iris`/`whisker` 字符串）均会执行元素级结构校验 |

---

## 3. 角色清单 `pet.manifest.json`（`PetManifestV1`）

```json
{
  "schemaVersion": 1,
  "id": "my-pet",
  "name": "示例桌宠",
  "subtitle": "2D 骨骼网格",
  "author": "Author Name",
  "version": "1.0.0",
  "rendererKind": "mesh-rig",
  "avatar": "avatar.svg",
  "assets": {
    "rig": "rig.json",
    "atlas": "atlas.json",
    "atlasImage": "atlas.png",
    "animations": "animations.json",
    "walkingMeta": "walking/walking.json",
    "walkingFrames": ["walking/walk_01.png"]
  },
  "stageAlignment": {
    "sourceSize": { "w": 1024, "h": 1024 },
    "groundAnchor": { "x": 512, "y": 872 },
    "targetWorldHeight": 270,
    "assetToWorld": 0.31,
    "worldAnchor": { "x": 230, "y": 335 },
    "renderMargin": 320,
    "providesOwnShadow": false
  },
  "capabilities": {
    "pawIK": true,
    "gazeTracking": true,
    "mouthMode": "discrete",
    "lipSync": true,
    "dragPhysics": true,
    "clickReactions": true,
    "wireframeDebug": true,
    "walkingSprite": true,
    "states": ["idle", "hover", "happy", "wave", "thinking", "talking", "surprised", "sleep", "dragging", "landing"],
    "expressions": ["normal", "typing", "sleeping"],
    "motions": ["wave", "happy", "surprised", "bounce", "nod"]
  },
  "interactions": {
    "hitZones": [
      { "id": "head", "bone": "Head_Deformer", "offset": { "x": 0, "y": -200 }, "rx": 220, "ry": 170, "space": "asset", "action": "happy", "label": "头部" },
      { "id": "ear_l", "bone": "Left_Ear_Deformer", "offset": { "x": 0, "y": -30 }, "rx": 70, "ry": 75, "space": "asset", "action": "surprised", "label": "左耳" }
    ],
    "onDoubleClick": "wave",
    "typingFallback": "bounce",
    "pettingResponse": { "motion": "happy", "blushBoost": 0.45 }
  },
  "handover": {
    "style": "push-squish"
  }
}
```

### 3.1 顶层清单字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schemaVersion` | `1` | 是 | 固定为数字 `1` |
| `id` | `string` | 是 | 满足 `^[a-z0-9][a-z0-9_-]{1,47}$` |
| `name` | `string` | 是 | 显示名称（用于设置页卡片、托盘菜单与预览切换栏） |
| `subtitle` | `string` | 否 | 副标题，如 `"2D 骨骼网格"` / `"Live2D 骨骼网格"` / `"经典程序化猫咪"` |
| `author` | `string` | 否 | 作者名 |
| `version` | `string` | 否 | 语义化版本号 |
| `rendererKind` | `"mesh-rig" \| "procedural-cat"` | 是 | 渲染器引擎类型 |
| `avatar` | `string` | 否 | 头像文件相对路径（支持 `.svg` / `.png`） |
| `assets` | `object` | 是 | 资产路径映射，结构随 `rendererKind` 变化（见 3.2） |
| `stageAlignment` | `StageAlignment` | 是 | 资产画布与舞台世界坐标系对齐参数（见 3.3） |
| `capabilities` | `PetCapabilities` | 是 | 角色能力声明，UI 与行为调度均据此动态适配（见 3.4） |
| `interactions` | `PetInteractions` | 是 | 点击热区、双击反应、无 IK 敲击反馈与抚摸反应（见 3.5） |
| `handover` | `PetHandoverConfig` | 是 | 角色切换交接演出风格配置（见 3.6） |

### 3.2 `assets`（按 `rendererKind` 区分）

- 当 `rendererKind === "mesh-rig"`：
  - `rig`: 骨骼与网格文件（通常 `"rig.json"`）
  - `atlas`: 图集描述文件（通常 `"atlas.json"`）
  - `atlasImage`: 图集纹理图片（通常 `"atlas.png"`）
  - `animations`: 状态机与关键帧动画文件（通常 `"animations.json"`）
  - `walkingMeta?`: 可选，侧向行走精灵元数据（如 `"walking/walking.json"`）
  - `walkingFrames?`: 可选，行走帧图片相对路径数组（如 `["walking/walk_01.png", ...]`）

- 当 `rendererKind === "procedural-cat"`：
  - `palette`: 调色板配置文件（通常 `"palette.json"`）
  - `duelVoice?`: 可选，双猫对峙语音路径（默认内置为 `"/assets/duel.wav"`）

### 3.3 `stageAlignment`（舞台坐标对齐）

REA-Clack 的标准世界画布为 `564 × 480`，虚拟键盘与桌面的角色落脚基准点为 `worldAnchor = (230, 335)`（`PAW_REST` 左右爪静止位分别为 `(209, 322)` 与 `(250, 323)`）。

| 字段 | 类型 | 默认值 / 说明 |
|---|---|---|
| `sourceSize` | `{ w: number; h: number }` | 角色设计源画布尺寸，如 `{ w: 1024, h: 1024 }` 或 `{ w: 564, h: 480 }` |
| `groundAnchor` | `{ x: number; y: number }` | 角色源画布中的底部接地参考点（px）。变换时此点将严格对齐到 `worldAnchor` |
| `assetToWorld` | `number` | 显式缩放比（资产像素 → 世界像素）。若存在则直接使用；例如 Bingo 为 `0.285`，Pig 为 `0.31` |
| `targetWorldHeight` | `number` | 当未设置 `assetToWorld` 时，引擎通过 `targetWorldHeight / sourceSize.h` 计算缩放比 |
| `worldAnchor` | `{ x: number; y: number }` | 世界落脚点，默认 `{ x: 230, y: 335 }` |
| `renderMargin` | `number` | 源画布外扩留白边距（px），防止长爪伸展或拖拽果冻形变被裁切，默认 `320` |
| `providesOwnShadow` | `boolean` | 为 `true` 时表示角色资产内已自带地面阴影（如 Bingo 的 `Shadow` 槽位），舞台不再叠加通用椭圆阴影；为 `false` 时由 `Renderer` 自动绘制统一桌面阴影 |

### 3.4 `capabilities`（能力声明）

引擎与 UI（`PetView`、`SettingsView`、托盘交互）完全依赖 `capabilities` 驱动，禁止硬编码角色 ID：

| 字段 | 类型 | 说明 |
|---|---|---|
| `pawIK` | `boolean` | 是否启用双爪逆向动力学（敲击键盘 / 抓握鼠标）。具体骨骼绑定配置见 `rig.json` 的 `pawIK` 字段 |
| `gazeTracking` | `boolean` | 是否支持视线跟随（悬停与全局指针偏移） |
| `mouthMode` | `"continuous" \| "discrete" \| "none"` | 嘴部驱动方式：连续形变（Bingo）、离散状态切换（Pig `ParamMouthState = 0\|1\|2`）或无嘴部驱动 |
| `lipSync` | `boolean` | 是否支持 `setLipSync(openness, smile?)` 嘴型同步 |
| `dragPhysics` | `boolean` | 是否支持拖拽果冻惯性与落地回弹 |
| `clickReactions` | `boolean` | 是否支持点击命中区反馈 |
| `wireframeDebug` | `boolean` | 是否支持调试网格线框显示（决定预览控制栏“骨骼网格调试”复选框的可用状态） |
| `walkingSprite` | `boolean` | 交接退场/入场时是否优先播放侧向行走精灵帧 |
| `states` | `string[]` | 支持的状态按钮列表（动态生成预览台状态栏按钮） |
| `expressions` | `string[]` | 支持的表情预设名称列表 |
| `motions` | `string[]` | 支持的一次性动作名称列表 |

### 3.5 `interactions`（交互行为定义）

- `hitZones`: `Array<{ id: string; bone?: string; offset?: { x: number; y: number }; rx: number; ry: number; space?: "asset" | "world"; action?: string; label?: string }>`
  - `id`: 区域标识（如 `"cream"`、`"ear_l"`、`"nose"`、`"belly"`、`"paw_l"`、`"body"`）
  - `bone?`: 跟随的骨骼名称（未指定时使用 `groundAnchor` 为参考原点）
  - `offset?`: 相对 `bone`（或参考点）的偏移量 `{ x, y }`
  - `rx`, `ry`: 椭圆半轴半径
  - `space?`: `"asset"`（默认，按 `sourceSize` 像素经 `assetToWorld` 缩放至世界坐标）或 `"world"`（直接为世界坐标）
  - `action?`: 点击时触发的动作名称（如 `"surprised"`、`"wave"`、`"happy"`、`"bounce"`）
  - `label?`: 可选可读标签
- `onDoubleClick?`: 双击触发的动作或配置（如 `"wave"`）
- `typingFallback?`: `"bounce" | "nod" | "ear-twitch" | "none"` — 当角色未启用 `pawIK` 时，键鼠敲击触发的全局肢体律动回退方式
- `pettingResponse?`: 当鼠标在角色身上快速来回抚摸（`pose.petting > 0.1`）时的反馈配置

### 3.6 `handover`（切换交接演出）

| 字段 | 类型 | 说明 |
|---|---|---|
| `style` | `"cat-duel" \| "push-squish" \| "hop-slide"` | 交接演出风格：`cat-duel` 为双猫对峙；`push-squish` 为推走抢座；`hop-slide` 为轻跳滑入滑出 |
| `duelGroup?` | `string` | 组标识。当切换前后两个角色均设置 `duelGroup === "cat"` 时，触发原版双猫对峙交接与 `DuelVoice`；否则使用通用 `HandoverDirector`（`PushHandover` / `drawWithTransform`） |
| `voiceAudio?` | `string` | 可选交接音效路径 |

---

## 4. 数据驱动骨骼网格 `rig.json`

`rig.json` 在标准静态骨骼网格（`bones` + `slots`）的基础上，提供一组**纯声明式扩展字段**，实现无需改代码的通用角色驱动：

```json
{
  "version": 1,
  "name": "MyPet",
  "sourceSize": { "w": 1024, "h": 1024 },
  "groundAnchor": { "x": 512, "y": 872 },
  "pawIK": {
    "leftArmBone": "Arm_Left",
    "leftHandBone": "Paw_Left",
    "rightArmBone": "Arm_Right",
    "rightHandBone": "Paw_Right",
    "maxReach": 360,
    "stretchLimit": 4.6,
    "handAimScale": 0.25
  },
  "bones": [ ... ],
  "boneBindings": { ... },
  "boneClamps": { ... },
  "physicsChains": [ ... ],
  "signalMap": [ ... ],
  "opacityRule": { ... },
  "morphRule": { ... },
  "slots": [ ... ]
}
```

> 若加载不含 `boneBindings` 等扩展字段的传统 `bingo.rig.json`，引擎会自动回退至内置兼容路径以保证旧资产包与单测兼容。

### 4.1 `bones` 与 `pawIK`

每个骨骼对象包含：

| 字段 | 类型 | 说明 |
|---|---|---|
| `name` | `string` | 骨骼唯一名称（`Root` 为根节点，`parent: null`） |
| `parent` | `string \| null` | 父骨骼名称（父骨骼需先于子骨骼出现） |
| `x`, `y` | `number` | 静止状态在 `sourceSize` 画布中的绝对像素坐标 |
| `rotation` | `number` | 静止局部旋转角（弧度） |
| `sx`, `sy` | `number` | 静止局部缩放 |

可选 `pawIK` 配置对象用于声明双爪 IK 接管目标骨骼：

| 字段 | 类型 | 说明 |
|---|---|---|
| `leftArmBone` / `rightArmBone` | `string` | 左右前臂骨骼名（例如 `"Arm_L"` / `"Arm_Left"`） |
| `leftHandBone` / `rightHandBone` | `string` | 左右手爪骨骼名（例如 `"Hand_L"` / `"Paw_Left"`） |
| `maxReach` | `number` | 肩枢到目标点的最大伸展半径（资产像素，默认 `360`） |
| `stretchLimit` | `number` | 手臂最大轴向拉伸倍数（默认 `4.6`） |
| `handAimScale` | `number` | 手爪朝向目标方向微倾系数（默认 `0.25`） |

### 4.2 `boneBindings` 与 `boneClamps`（参数 → 骨骼通道绑定）

`boneBindings` 类型为 `Record<string, BoneBindingRule[]>`，键为骨骼名，值为规则数组，声明每个骨骼如何受运行时参数驱动：

```ts
interface BoneBindingRule {
  param: string;
  axis: "dx" | "dy" | "drot" | "sx" | "sy";
  scale: number;
  ref?: number;        // 计算前先减去参考基准值 (val - ref)
  offset?: number;     // 缩放后再加上的常量偏移
  abs?: boolean;       // 是否取绝对值
  mode?:
    | "add"            // 累加到通道（默认）
    | "mul"            // 乘以通道（多用于 sx/sy）
    | "set"            // 直接覆盖通道
    | "positive"       // 仅保留 max(0, val)
    | "inverse"        // 1 / max(clampMin, val)
    | "oneMinusClamped"// 1 + (1 - min(1, val)) * scale
    | "volumeSquashFromSy" // sy 计算后按 sx *= 1 / sqrt(max(clampMin ?? 0.55, sy)) 保体积
    | "bounceShrink";  // mul = clamp(1 - max(0, val) * scale, clampMin ?? 0.6, clampMax ?? 1)
  clampMin?: number;
  clampMax?: number;
  unit?: "deg" | "rad"; // drot 默认为 "deg"
}
```

`boneClamps` 类型为 `Record<string, { sxMin?: number; sxMax?: number; syMin?: number; syMax?: number }>`，用于在求值后对指定骨骼的最终缩放范围做安全钳制。

### 4.3 `physicsChains`（二阶阻尼弹簧物理链）

`physicsChains` 为数组，用于求解耳朵、卷尾、奶油尖、手腕和果冻身体弹性：

```ts
interface PhysicsChainDef {
  id: string;
  param: string;              // 物理偏移输出叠加到的目标参数名
  omega: number;              // 固有角频率（典型 8 ~ 15）
  zeta: number;               // 阻尼比（典型 0.2 ~ 0.45）
  clampAmp: number;           // 最大输出幅值
  impulseScale?: number;      // 外部冲击（落地/戳击/打字）响应系数
  impulseKind?: "sway" | "squash";
  inputs: Array<{
    param: string;            // 驱动输入参数
    targetScale?: number;     // 平衡目标随动权重
    forceScale?: number;      // 位置驱动外力权重
    derivativeScale?: number; // 速度导数惯性权重
    ref?: number;             // 输入参考基准值
  }>;
}
```

### 4.4 `signalMap`（标准化信号 → 角色参数映射）

`signalMap` 为数组，将第 7 节列出的标准化信号映射为当前角色的具体参数：

```ts
interface SignalMapRule {
  signal: string;             // NormalizedPetSignals 键名
  param: string;              // 目标参数名（如 ParamAngleX 或 EyeLookX）
  op?: "add" | "max" | "min" | "set" | "override";
  scale: number;
  offset?: number;
  threshold?: number;         // 当信号 >= threshold 时才生效
  clampMin?: number;
  clampMax?: number;
  whenNotHovering?: boolean;  // 仅在非指针悬停时生效（避免覆盖 lookAt）
  whenNotDragging?: boolean;  // 仅在非拖拽时生效
  whenActive?: boolean;       // 仅在角色未休眠且未暂停时生效
}
```

### 4.5 `opacityRule`（部件显隐与交叉淡入规则）

`opacityRule` 类型为 `Record<string, OpacityRuleDef>`，键为 `slot.name`（或 `deformKind`）：

| `kind` | 使用字段 | 行为说明 |
|---|---|---|
| `"ramp"` | `param`, `min`, `max`, `outMin?`, `outMax?` | 将 `param` 从 `[min, max]` 线性映射到 `[outMin ?? 0, outMax ?? 1]`（支持递减渐变实现闭眼交叉淡入） |
| `"range"` | `param`, `min`, `max`, `fadeIn?` | 带通区间 `[min, max)`：区间外返回 `0`；区间内若配置 `fadeIn > 0` 则在 `[min, min + fadeIn]` 淡入至 `1`，否则为 `1`（适合 Pig 离散微笑嘴 `ParamMouthState ∈ [0.5, 1.5)`） |
| `"step"` | `param`, `threshold`, `above?`, `below?` | 阈值开关：`param >= threshold` 返回 `above ?? 1`，否则返回 `below ?? 0`（适合 Pig 睁眼 `>= 0.22` 与睡眠嘴 `>= 1.5`） |
| `"state"` | `states`, `pulseFreq?`, `pulseBase?`, `pulseAmp?`, `signal?`, `signalThreshold?` | 当状态机处于 `states` 中任一状态（或可选兜底 `signal >= signalThreshold`）时显示，支持按 `pulseFreq` 呼吸脉冲闪烁（适合 `Typing_Effect`、`Sleep_Effect`、`Interaction_Effect`） |

### 4.6 `morphRule`（局部网格形变规则）

`morphRule` 类型为 `Record<string, MorphRuleDef>`，键为 `slot.name`（或 `deformKind`），在骨骼线性蒙皮（LBS）前对网格顶点施加局部形变：

| `kind` | 可选字段 | 效果说明 |
|---|---|---|
| `"bodyBreathShear"` | `breathParam`, `dragXParam`, `dragYParam` | 腹部呼吸正弦鼓肚 + 拖拽剪切惯性 |
| `"mouthOpen"` | `openParam`, `smileParam`, `centerY` | 围绕 `centerY` 纵向张嘴并随微笑度抬升嘴角 |
| `"mouthClosed"` | `smileParam` | 闭嘴状态下按微笑度弯曲嘴角弧度 |
| `"eyeWiden"` | `openParam` | 大于 `1.05` 时横向轻微扩张眼眶 |
| `"armStretch"` | `stretchParam`, `shoulderY`, `armBone`, `handBone`, `bendSign` | 沿手臂轴向做 S 曲线弹性拉长并保留肩部过渡 |

### 4.7 `slots`（渲染槽位与前后分层）

按绘制从后到前排序。每个槽位定义：

| 字段 | 类型 | 说明 |
|---|---|---|
| `name` | `string` | 槽位名称，如 `"Head_Base"`、`"Arm_Left"` |
| `frame` | `string` | 对应 `atlas.json` 中 `frames` 的键名 |
| `bone` | `string` | 主绑定骨骼名称 |
| `renderPass` | `"back" \| "front"` | **关键分层**：`"back"` 绘制在桌面虚拟键盘与鼠标**下方**；`"front"` 绘制在键盘与鼠标**上方**（前臂、手爪），确保敲击键帽与握持鼠标时前爪自然覆盖在输入设备上 |
| `maskSlot` | `string \| null` | 可选蒙版槽位（如瞳孔裁切到眼白区域 `Eye_L`） |
| `deformKind` | `string` | 语义类型（如 `"body"`、`"eye"`、`"pupil"`、`"eyelid"`、`"arm"`、`"hand"` 等） |
| `mesh` | `{ cols, rows, vertices, uvs, normalized, indices, weights }` | 三角网格顶点、图集 UV、局部归一化 `[0..1]` 坐标、三角形索引与骨骼权重 `[[boneName, weight], ...]` |

---

## 5. 图集 `atlas.json` 与动画 `animations.json`

### 5.1 `atlas.json`

```json
{
  "image": "atlas.png",
  "size": { "w": 2048, "h": 2048 },
  "sourceSize": { "w": 1024, "h": 1024 },
  "frames": {
    "Head_Base": {
      "atlasRect": { "x": 12, "y": 12, "w": 519, "h": 404 },
      "sourceRect": { "x": 250, "y": 162, "w": 519, "h": 404 },
      "uvRect": { "u0": 0.005859, "v0": 0.005859, "u1": 0.259277, "v1": 0.203125 }
    }
  }
}
```

### 5.2 `animations.json`

```json
{
  "version": 1,
  "defaultTransitionSec": 0.24,
  "parameters": {
    "ParamAngleX": { "min": -30, "max": 30, "default": 0 },
    "ParamEyeLOpen": { "min": 0, "max": 1, "default": 1 }
  },
  "expressions": {
    "normal": { "ParamMouthState": 0 },
    "typing": {
      "ParamMouthState": { "value": 1, "blend": "overwrite" },
      "ParamEyeBallY": { "value": -0.35, "blend": "add" }
    }
  },
  "states": {
    "idle": {
      "loop": true,
      "duration": 6.0,
      "transitionSec": 0.25,
      "base": { "ParamBreath": 0.5 },
      "tracks": {
        "ParamBreath": [{ "t": 0, "v": 0.2 }, { "t": 1.5, "v": 0.85 }, { "t": 3.0, "v": 0.2 }]
      }
    }
  },
  "motions": {
    "wave": { "state": "wave", "durationSec": 1.6, "physicsKick": { "sway": 45, "squash": 0.15 } }
  }
}
```

- `parameters`: 必填对象，列出所有合法参数及其 `[min, max, default]` 范围。
- `expressions`: 表情名到目标参数覆盖值，支持纯数字或 `{ value, blend?: "overwrite" | "add" | "multiply" }`。
- `states`: 必填对象，状态名到动画片段（`loop`、`duration`、`nextState`、`transitionSec`、`base`、`tracks`）。
- `motions`: 可选动作映射对象（`Record<string, { state: string, durationSec?: number, physicsKick?: { sway?: number, squash?: number } }>`），调用 `playMotion(name)` 时会切换到对应 `state`，并按 `physicsKick` 为角色的阻尼物理链注入瞬时摆动/挤压冲击。

---

## 6. `palette.json`（程序化猫咪调色板规范）

当 `rendererKind === "procedural-cat"` 时，角色无需任何位图纹理，通过 `palette.json`（必须包含 `fur`、`edge`、`iris`、`whisker` 字符串字段）驱动共享的矢量猫咪渲染器：

```json
{
  "fur": "#eee2cf",
  "edge": "#6c594a",
  "iris": "#69d1ff",
  "whisker": "#675044",
  "point": "#3d2c22",
  "tabby": false
}
```

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `fur` | `string` | 是 | 主毛色（HEX 颜色，如 `#19171b`） |
| `edge` | `string` | 是 | 轮廓线与阴影描边色 |
| `iris` | `string` | 是 | 虹膜（眼睛）颜色 |
| `whisker` | `string` | 是 | 胡须与嘴部线条颜色 |
| `point` | `string` | 否 | 重点色（如暹罗猫面罩、耳尖、爪端深色 `#3d2c22`） |
| `tabby` | `boolean` | 否 | 是否绘制虎斑条纹 |
| `stripe` | `string` | 否 | 可选自定义虎斑条纹颜色（启用 `tabby: true` 时生效） |

---

## 7. 内置标准化信号列表（`NormalizedPetSignals`）

引擎每一帧通过 `SignalNormalizer`（`poseToNormalizedSignals(pose, pointerCtx)`）将底层键鼠输入、窗口交互和姿态物理汇总为与具体角色无关的标准化信号（共 23 项）：

| 信号名 | 值域 / 类型 | 来源与语义说明 |
|---|---|---|
| `gazeX` | `[-1, 1]` | 视线水平目标：悬停指向优先级高于桌面鼠标全局跟随 |
| `gazeY` | `[-1, 1]` | 视线垂直目标：向下看键盘时呈正向偏移 |
| `headYaw` | `[-1, 1]` | 头部水平转角信号（由 `pose.headYaw` 归一化） |
| `headPitch` | `[-1, 1]` | 头部俯仰信号（由 `pose.headPitch` 归一化） |
| `breath` | `[-1, 1]` | 呼吸周期波形信号 |
| `blink` | `[0, 1]` | 眨眼闭合驱动（`0` 为睁眼、`1` 为闭眼，对应 `pose.closed`） |
| `sleeping` | `0 \| 1` | 是否处于空闲入睡状态（`pose.sleeping`） |
| `privacy` | `0 \| 1` | 是否处于密码框/安全输入隐私保护状态（`pose.privacy`） |
| `paused` | `0 \| 1` | 是否处于暂停监听状态（`pose.paused`） |
| `petting` | `[0, 1]` | 指针快速来回抚摸强度（`pose.petting`） |
| `typingActivity` | `[0, 1]` | 键盘活跃度（综合 `keyboardReady`、按住键数与匿名打字状态） |
| `typingPulse` | `[0, 1]` | 单次敲击瞬时脉冲（触发身体微弹或无 IK 角色敲击律动） |
| `typingLeanX` | `[-1, 1]` | 打字时随按键盘左右区产生的躯干倾角偏移 |
| `mouseReach` | `[0, 1]` | 爪部握持鼠标的伸手权重（`pose.mouseReach`） |
| `dragX` | `[-1, 1]` | 窗口/角色拖拽时的水平惯性归一化速度 |
| `dragY` | `[-1, 1]` | 窗口/角色拖拽时的垂直惯性归一化速度 |
| `mouthOpen` | `[0, 1]` | TTS / LipSync 驱动的张嘴强度 |
| `mouthSmile` | `[-1, 1]` | TTS / LipSync 或交互驱动的微笑度 |
| `tail` | `[-1, 1]` | 尾巴摆动基础信号（由 `pose.tail` 归一化） |
| `earLeft` | `[-1, 1]` | 左耳抽动基础信号（由 `pose.earLeft` 归一化） |
| `earRight` | `[-1, 1]` | 右耳抽动基础信号（由 `pose.earRight` 归一化） |
| `hover` | `0 \| 1` | 鼠标是否正悬停在角色画布上 |
| `dragging` | `0 \| 1` | 是否正在进行角色拖拽 |

> **设计原则**：新角色作者只需在 `rig.json` 的 `signalMap` 中引用这些标准化信号，即可自动获得键盘响应、鼠标跟随、悬停、入睡、隐私保护、抚摸脸红和拖拽弹性，无需修改任何 TypeScript 引擎代码。
