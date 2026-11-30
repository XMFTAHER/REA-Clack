import { describe, expect, it } from "vitest";
import rigJson from "../public/assets/bingo/bingo.rig.json";
import atlasJson from "../public/assets/bingo/bingo_atlas.json";
import animationsJson from "../public/assets/bingo/bingo.animations.json";
import { defaultPose } from "../src/abilities/pose/pose";
import { PoseEngine } from "../src/abilities/pose/engine";
import { BingoController } from "../src/abilities/bingo/controller";
import { BINGO_RENDER_MARGIN, BingoMeshRenderer } from "../src/abilities/bingo/meshRenderer";
import { ALL_PARAMETER_NAMES, createDefaultParameters } from "../src/abilities/bingo/parameters";
import { BingoPhysics } from "../src/abilities/bingo/physics";
import { computeBingoHitRegions, evaluateSkeletonAndMeshes, poseToPawIK, worldToAsset } from "../src/abilities/bingo/skeleton";
import { BingoStateMachine } from "../src/abilities/bingo/stateMachine";
import { computePushHandoverFrame } from "../src/abilities/character/bingoPushHandover";
import { CharacterStage } from "../src/abilities/character/characterStage";
import type {
  BingoAnimationsData,
  BingoAtlasData,
  BingoRigData,
  BingoStateName,
} from "../src/abilities/bingo/types";

const rig = rigJson as unknown as BingoRigData;
const atlas = atlasJson as unknown as BingoAtlasData;
const animations = animationsJson as unknown as BingoAnimationsData;

function mockRenderer(): BingoMeshRenderer {
  let wire = false;
  return {
    backend: "canvas2d",
    setDebugWireframe: (v: boolean) => {
      wire = v;
    },
    getDebugWireframe: () => wire,
    setAtlasImage: () => {},
    drawPass: () => {},
    dispose: () => {},
  } as unknown as BingoMeshRenderer;
}

describe("Bingo 资源与骨骼完整性", () => {
  it("包含全部必需图层与层级骨骼", () => {
    const requiredSlots = [
      "Body",
      "Cream_L",
      "Cream_C",
      "Cream_R",
      "Eye_L",
      "Eye_R",
      "Pupil_L",
      "Pupil_R",
      "Mouth",
      "Cheek_L",
      "Cheek_R",
      "Arm_L",
      "Arm_R",
      "Hand_L",
      "Hand_R",
      "Shadow",
    ];
    const slotNames = new Set(rig.slots.map((s) => s.name));
    for (const s of requiredSlots) {
      expect(slotNames.has(s)).toBe(true);
      expect(atlas.frames[s]).toBeDefined();
    }

    const boneParents = new Map(rig.bones.map((b) => [b.name, b.parent]));
    expect(boneParents.get("Root")).toBeNull();
    expect(boneParents.get("Body")).toBe("Root");
    expect(boneParents.get("Cream_L")).toBe("Body");
    expect(boneParents.get("Cream_L_Tip")).toBe("Cream_L");
    expect(boneParents.get("Face")).toBe("Body");
    expect(boneParents.get("Pupil_L")).toBe("Eye_L");
    expect(boneParents.get("Hand_L")).toBe("Arm_L");
    expect(boneParents.get("Hand_R")).toBe("Arm_R");
  });

  it("每个槽位具有细分三角网格而非单一矩形", () => {
    const bodySlot = rig.slots.find((s) => s.name === "Body")!;
    expect(bodySlot.mesh.vertices.length / 2).toBeGreaterThan(50);
    expect(bodySlot.mesh.indices.length / 3).toBeGreaterThan(80);
    const creamSlot = rig.slots.find((s) => s.name === "Cream_R")!;
    expect(creamSlot.mesh.vertices.length / 2).toBeGreaterThan(30);
    expect(creamSlot.maskSlot).toBeNull();
    const pupilL = rig.slots.find((s) => s.name === "Pupil_L")!;
    expect(pupilL.maskSlot).toBe("Eye_L");
  });
});

describe("Bingo 骨骼蒙皮与网格形变", () => {
  it("BodySquash 保持体积并产生非刚性缩放", () => {
    const restParams = createDefaultParameters();
    const squashedParams = { ...createDefaultParameters(), BodySquash: -0.25 };
    const restPose = evaluateSkeletonAndMeshes(rig, restParams);
    const squashedPose = evaluateSkeletonAndMeshes(rig, squashedParams);

    const restBody = restPose.deformedSlots.find((s) => s.slot.name === "Body")!;
    const sqBody = squashedPose.deformedSlots.find((s) => s.slot.name === "Body")!;

    // Compute horizontal span: squashed body widens horizontally
    const spanX = (verts: Float32Array) => {
      let minX = Infinity;
      let maxX = -Infinity;
      for (let i = 0; i < verts.length; i += 2) {
        minX = Math.min(minX, verts[i]!);
        maxX = Math.max(maxX, verts[i]!);
      }
      return maxX - minX;
    };
    expect(spanX(sqBody.vertices)).toBeGreaterThan(spanX(restBody.vertices) * 1.1);
  });

  it("CreamSwayR 驱动顶端顶点比底部顶点摆动更大（真实 LBS 弯曲）", () => {
    const rest = evaluateSkeletonAndMeshes(rig, createDefaultParameters());
    const swayed = evaluateSkeletonAndMeshes(rig, { ...createDefaultParameters(), CreamSwayR: 16 });
    const restCream = rest.deformedSlots.find((s) => s.slot.name === "Cream_R")!;
    const swayCream = swayed.deformedSlots.find((s) => s.slot.name === "Cream_R")!;

    // Vertex 0 is top-left (tv=0), last vertex is bottom-right (tv=1)
    const tipDisp = Math.hypot(
      swayCream.vertices[0]! - restCream.vertices[0]!,
      swayCream.vertices[1]! - restCream.vertices[1]!,
    );
    const lastIdx = swayCream.vertices.length - 2;
    const baseDisp = Math.hypot(
      swayCream.vertices[lastIdx]! - restCream.vertices[lastIdx]!,
      swayCream.vertices[lastIdx + 1]! - restCream.vertices[lastIdx + 1]!,
    );
    expect(tipDisp).toBeGreaterThan(baseDisp * 2.5);
  });

  it("命中区域随骨骼派生合法世界椭圆", () => {
    const pose = evaluateSkeletonAndMeshes(rig, createDefaultParameters());
    const regions = computeBingoHitRegions(rig, pose);
    expect(regions.length).toBeGreaterThanOrEqual(4);
    for (const r of regions) {
      expect(r.width).toBeGreaterThan(20);
      expect(r.height).toBeGreaterThan(20);
    }
  });
});

describe("Bingo 次级惯性物理", () => {
  it("加速度脉冲产生欠阻尼摆动并最终稳定", () => {
    const physics = new BingoPhysics();
    const p = createDefaultParameters();
    physics.impulse(80, 0.25);
    let maxSway = 0;
    for (let i = 0; i < 40; i++) {
      const frame = { ...p };
      physics.step(frame, 1 / 60, false);
      maxSway = Math.max(maxSway, Math.abs(frame.CreamSwayR));
    }
    expect(maxSway).toBeGreaterThan(1.5);

    // Let settle
    let settled = { ...p };
    for (let i = 0; i < 300; i++) {
      settled = { ...p };
      physics.step(settled, 1 / 60, false);
    }
    expect(Math.abs(settled.CreamSwayR)).toBeLessThan(0.5);
    expect(Number.isNaN(settled.CreamSwayR)).toBe(false);
  });
});

describe("Bingo 状态机与公开控制器 API", () => {
  it("支持全部 10 个状态并能平滑过渡与自动结束", () => {
    const sm = new BingoStateMachine(animations);
    const states: BingoStateName[] = [
      "idle",
      "hover",
      "happy",
      "wave",
      "thinking",
      "talking",
      "surprised",
      "sleep",
      "dragging",
      "landing",
    ];
    for (const s of states) {
      sm.setState(s, true);
      expect(sm.getState()).toBe(s);
      const out = sm.step(0.05, false);
      expect(Number.isFinite(out.targets.BodyAngle)).toBe(true);
    }

    // Non-looping wave auto-returns to idle
    sm.setState("idle", true);
    sm.setState("wave", true);
    for (let i = 0; i < 120; i++) sm.step(0.02, false);
    expect(sm.getState()).toBe("idle");
  });

  it("BingoController 完整支持外部程序化接口", () => {
    const ctrl = new BingoController(mockRenderer());
    ctrl.applyAssets({ rig, atlas, animations, image: {} as HTMLImageElement });

    ctrl.setState("thinking");
    expect(ctrl.getState()).toBe("thinking");
    for (let i = 0; i < 20; i++) ctrl.update(0.02);
    expect(ctrl.getParameters().BodyAngle).toBeLessThan(-2);

    ctrl.setParameter("MouthOpen", 0.8);
    for (let i = 0; i < 25; i++) ctrl.update(0.02);
    expect(ctrl.getParameters().MouthOpen).toBeGreaterThan(0.65);

    ctrl.clearParameterOverride("MouthOpen");
    ctrl.setExpression("happy");
    expect(ctrl.getExpression()).toBe("happy");

    ctrl.playMotion("wave");
    expect(ctrl.getState()).toBe("wave");

    ctrl.lookAt(0.8, -0.4);
    for (let i = 0; i < 20; i++) ctrl.update(0.02);
    expect(ctrl.getParameters().EyeLookX).toBeGreaterThan(0.4);

    // Drag & landing lifecycle
    ctrl.beginDrag();
    expect(ctrl.getState()).toBe("dragging");
    ctrl.updateDragVelocity(0.9, -0.3, 10, -5);
    ctrl.update(0.02);
    ctrl.endDrag();
    expect(ctrl.getState()).toBe("landing");

    // Reserved Agent & LipSync hooks
    ctrl.dispatchAgentEvent({ kind: "tts_start", mouthOpen: 0.72 });
    expect(ctrl.getState()).toBe("talking");

    // setLipSync(0) 显式释放 MouthOpen 与 MouthSmile 覆盖，不留下锁死覆盖
    ctrl.setExpression("neutral");
    ctrl.setState("idle");
    ctrl.setLipSync(0.7, 0.9);
    for (let i = 0; i < 20; i++) ctrl.update(0.02);
    expect(ctrl.getParameters().MouthOpen).toBeGreaterThan(0.5);
    expect(ctrl.getParameters().MouthSmile).toBeGreaterThan(0.7);
    ctrl.setLipSync(0);
    for (let i = 0; i < 30; i++) ctrl.update(0.02);
    expect(ctrl.getParameters().MouthOpen).toBeLessThan(0.25);
    expect(ctrl.getParameters().MouthSmile).toBeLessThan(0.5);

    ctrl.dispose();
  });

  it("WebGL 初始化失败时释放已建 GL 资源并在全新离屏画布回退 Canvas 2D", () => {
    const deletedShaders: unknown[] = [];
    const deletedPrograms: unknown[] = [];
    const createdCanvases: Array<{ getContextCalls: string[] }> = [];
    let canvasCount = 0;
    const origDoc = (globalThis as unknown as { document?: unknown }).document;

    (globalThis as unknown as { document: unknown }).document = {
      createElement: () => {
        const idx = ++canvasCount;
        const calls: string[] = [];
        createdCanvases.push({ getContextCalls: calls });
        return {
          width: 0,
          height: 0,
          getContext: (kind: string) => {
            calls.push(kind);
            if (idx === 1 && kind === "webgl") {
              return {
                VERTEX_SHADER: 1,
                FRAGMENT_SHADER: 2,
                COMPILE_STATUS: 3,
                LINK_STATUS: 4,
                createShader: () => ({ id: "sh" }),
                shaderSource: () => {},
                compileShader: () => {},
                getShaderParameter: () => true,
                deleteShader: (sh: unknown) => deletedShaders.push(sh),
                createProgram: () => ({ id: "prog" }),
                attachShader: () => {},
                linkProgram: () => {},
                getProgramParameter: () => false,
                getProgramInfoLog: () => "mock link failure",
                deleteProgram: (p: unknown) => deletedPrograms.push(p),
              };
            }
            if (idx === 1 && kind === "2d") {
              throw new Error("不得在已绑定 WebGL 的画布上请求 2D 上下文");
            }
            if (idx === 2 && kind === "2d") {
              return { setTransform: () => {}, clearRect: () => {} };
            }
            return null;
          },
        };
      },
    };

    try {
      const renderer = new BingoMeshRenderer(512);
      expect(renderer.backend).toBe("canvas2d");
      expect(createdCanvases.length).toBe(2);
      expect(createdCanvases[0]!.getContextCalls).toEqual(["webgl"]);
      expect(createdCanvases[1]!.getContextCalls).toEqual(["2d"]);
      expect(deletedShaders.length).toBe(2);
      expect(deletedPrograms.length).toBe(1);
      renderer.dispose();
    } finally {
      (globalThis as unknown as { document?: unknown }).document = origDoc;
    }
  });

  it("鼠标移动后手掌持续贴住鼠标(>1.5s)，一旦开始打字立即解除抓握并回到键盘", () => {
    const eng = new PoseEngine({
      privacyMode: false,
      paused: false,
      reducedMotion: false,
      scale: 1,
      showKeyBubbles: true,
      idleSleepEnabled: true,
    });
    const t0 = 10_000;
    eng.receive({
      seq: 1,
      keys: new Set(),
      buttons: new Set(),
      cursor: { x: 250, y: 250 },
      pulses: [],
      privacy: false,
      systemPrivacy: false,
      typingActive: false,
      paused: false,
    }, t0);
    eng.receive({
      seq: 2,
      keys: new Set(),
      buttons: new Set(),
      cursor: { x: 180, y: 240 },
      pulses: [],
      privacy: false,
      systemPrivacy: false,
      typingActive: false,
      paused: false,
    }, t0 + 16);

    // 鼠标停下 1.6s 后依然贴近鼠标
    for (let i = 1; i <= 100; i++) eng.update(0.016, t0 + 16 + i * 16);
    expect(eng.pose.mouseReach).toBeGreaterThan(0.95);
    const mouseIk = poseToPawIK(eng.pose)!;
    const mousePose = evaluateSkeletonAndMeshes(rig, createDefaultParameters(), mouseIk);
    const handOnMouse = mousePose.bonePositions.get("Hand_L")!;
    const expectedAsset = worldToAsset(eng.pose.mouse.x + 2, eng.pose.mouse.y - 6, rig.groundAnchor);
    expect(Math.hypot(handOnMouse.x - expectedAsset.x, handOnMouse.y - expectedAsset.y)).toBeLessThan(8);

    // 突然开始敲右侧键盘 (KeyJ): ~100ms 内 mouseReach 迅速归零、手回键盘
    const tType = t0 + 1700;
    eng.receive({
      seq: 3,
      keys: new Set(["KeyJ"]),
      buttons: new Set(),
      pulses: [{ id: 1, code: "KeyJ", atMs: tType }],
      privacy: false,
      systemPrivacy: false,
      typingActive: true,
      paused: false,
    }, tType);
    for (let i = 1; i <= 7; i++) eng.update(0.016, tType + i * 16);
    expect(eng.pose.mouseReach).toBeLessThan(0.12);
    expect(eng.pose.keyboardReady).toBeGreaterThan(0.7);
  });

  it("纯鼠标移动仅驱动左手伸向鼠标且不裁切、不与手臂断离，右手保持静止", () => {
    const pose = defaultPose();
    pose.mouseReach = 1;
    pose.mouse = { x: 73, y: 332 }; // 最左侧鼠标活动边界
    pose.left = { x: 73, y: 332, vx: 0, vy: 0 };
    const ik = poseToPawIK(pose);
    expect(ik).toBeDefined();
    expect(ik!.leftWeight).toBe(1);
    expect(ik!.rightWeight).toBe(0);

    const rest = evaluateSkeletonAndMeshes(rig, createDefaultParameters());
    const reached = evaluateSkeletonAndMeshes(rig, createDefaultParameters(), ik);

    const restHandR = rest.bonePositions.get("Hand_R")!;
    const reachHandR = reached.bonePositions.get("Hand_R")!;
    expect(Math.hypot(reachHandR.x - restHandR.x, reachHandR.y - restHandR.y)).toBeLessThan(1);

    const reachHandL = reached.bonePositions.get("Hand_L")!;
    expect(reachHandL.x).toBeGreaterThan(-BINGO_RENDER_MARGIN + 20);
    expect(reachHandL.x).toBeLessThan(0); // 确认确实越过 x=0 进入扩充渲染边界内

    // 验证左手掌网格所有顶点均落在扩展渲染视口 [-BINGO_RENDER_MARGIN, 1024 + BINGO_RENDER_MARGIN] 内
    const handLSlot = reached.deformedSlots.find((s) => s.slot.name === "Hand_L")!;
    for (let i = 0; i < handLSlot.vertices.length; i += 2) {
      expect(handLSlot.vertices[i]!).toBeGreaterThan(-BINGO_RENDER_MARGIN);
      expect(handLSlot.vertices[i]!).toBeLessThan(1024 + BINGO_RENDER_MARGIN);
    }
  });

  it("键盘敲击脉冲驱动 Bingo 身体弹跳、微笑与视线反馈", () => {
    const ctrl = new BingoController(mockRenderer());
    ctrl.applyAssets({ rig, atlas, animations, image: {} as HTMLImageElement });
    const pose = defaultPose();
    pose.keyboardReady = 0.85;
    pose.trunk = { x: 18, y: 12 };
    pose.pressed = new Set(["KeyJ"]);
    pose.flashes.set("KeyJ", Date.now());
    for (let i = 0; i < 12; i++) ctrl.update(0.016, pose);

    const p = ctrl.getParameters();
    expect(p.BodyAngle).toBeGreaterThan(0.5);
    expect(p.EyeLookY).toBeGreaterThan(0.15);
    expect(p.MouthSmile).toBeGreaterThan(0.35);
    ctrl.dispose();
  });

  it("支持在 Bingo、黑猫与暹罗猫之间切换，Bingo↔猫激活推走抢座而双猫保留对峙交接", () => {
    const stage = new CharacterStage(new BingoController(mockRenderer()));
    stage.selectBreed("bingo", false, 0);
    expect(stage.isUsingBingo()).toBe(true);
    expect(stage.getBreed()).toBe("bingo");
    expect(stage.isHandoverActive()).toBe(false);
    expect(stage.hitRegions(defaultPose()).length).toBeGreaterThan(0);

    // Bingo → 黑猫（animate=true）激活推走抢座交接
    stage.selectBreed("black", true, 1000);
    expect(stage.isUsingBingo()).toBe(false);
    expect(stage.getBreed()).toBe("black");
    expect(stage.isHandoverActive()).toBe(true);
    expect(stage.hitRegions(defaultPose()).length).toBeGreaterThan(0);

    // 从黑猫切到暹罗猫依然正确激活双猫对峙交接
    stage.selectBreed("siamese", true, 2000);
    expect(stage.getBreed()).toBe("siamese");
    expect(stage.isHandoverActive()).toBe(true);
    expect(stage.hitRegions(defaultPose()).length).toBeGreaterThan(0);

    // 暹罗猫 → Bingo（animate=true）激活伸爪推走交接
    stage.selectBreed("bingo", true, 3000);
    expect(stage.isUsingBingo()).toBe(true);
    expect(stage.isHandoverActive()).toBe(true);
    expect(stage.hitRegions(defaultPose()).length).toBeGreaterThan(0);

    // 恢复默认状态并释放实例
    stage.clearDebugHandover();
    stage.selectBreed("bingo", false, 4000);
    expect(stage.isHandoverActive()).toBe(false);
    stage.dispose();
  });

  it("推走抢座动画精准刻画推搡抵抗、渐进挤压蓄压与狠劲一下弹飞", () => {
    // 1) Bingo → 黑猫: t=1800ms（推挤蓄压中）Bingo 仍在抵抗未飞走且被明显挤扁拉高
    const b2cSquish = computePushHandoverFrame("bingo", "black", 1800);
    expect(b2cSquish.bingo).not.toBeNull();
    expect(b2cSquish.cat).not.toBeNull();
    expect(b2cSquish.bingo!.x).toBeLessThan(290);
    expect(b2cSquish.bingo!.scaleX).toBeLessThan(0.85);
    expect(b2cSquish.bingo!.scaleY).toBeGreaterThan(1.08);
    expect(b2cSquish.bingo!.params.EyeLookX).toBeLessThan(-0.7);
    for (const k of ALL_PARAMETER_NAMES) {
      expect(Number.isFinite(b2cSquish.bingo!.params[k])).toBe(true);
    }

    // t=2680ms（极限挤压蓄压）
    const b2cExtreme = computePushHandoverFrame("bingo", "black", 2680);
    expect(b2cExtreme.bingo).not.toBeNull();
    expect(b2cExtreme.bingo!.scaleX).toBeLessThan(0.72);
    expect(b2cExtreme.bingo!.x).toBeLessThan(300);

    // t=3100ms（噗！Bingo 腾空抛物线弹飞）
    const b2cPop = computePushHandoverFrame("bingo", "black", 3100);
    expect(b2cPop.bingo).not.toBeNull();
    expect(b2cPop.bingo!.x).toBeGreaterThan(400);
    expect(b2cPop.bingo!.y).toBeLessThan(305);
    expect(b2cPop.bingo!.tilt).toBeGreaterThan(0.1);

    // 2) 黑猫 → Bingo: t=1500ms（推推搡搡）猫极不情愿向左顶抗，Bingo 右爪紧贴推动
    const c2bShove = computePushHandoverFrame("black", "bingo", 1500);
    expect(c2bShove.cat).not.toBeNull();
    expect(c2bShove.bingo).not.toBeNull();
    expect(c2bShove.cat!.x).toBeLessThan(290);
    expect(c2bShove.cat!.tilt).toBeLessThan(0);
    expect(c2bShove.cat!.tension).toBeGreaterThan(0.7);
    expect(c2bShove.bingo!.pawWeight).toBeGreaterThan(0.9);
    expect(c2bShove.bingo!.pawTargetWorld).toBeDefined();

    // t=2500ms（Bingo 狠使一身劲：后撤深蹲蓄力）
    const c2bBurst = computePushHandoverFrame("black", "bingo", 2500);
    expect(c2bBurst.bingo).not.toBeNull();
    expect(c2bBurst.bingo!.scaleY).toBeLessThan(0.9);
    expect(c2bBurst.bingo!.params.BodyAngle).toBeLessThan(-5);

    // t=3100ms（噗！黑猫腾空弹飞）
    const c2bPop = computePushHandoverFrame("black", "bingo", 3100);
    expect(c2bPop.cat).not.toBeNull();
    expect(c2bPop.cat!.x).toBeGreaterThan(400);
    expect(c2bPop.cat!.y).toBeLessThan(305);
    expect(c2bPop.cat!.tilt).toBeGreaterThan(0.15);

    // t=3900ms（落座收尾）
    const c2bSettle = computePushHandoverFrame("black", "bingo", 3900);
    expect(c2bSettle.cat).toBeNull();
    expect(c2bSettle.bingo).not.toBeNull();
    expect(c2bSettle.bingo!.x).toBeGreaterThan(210);

    // 3) 冻结帧命中区域有效且清理干净
    const stage = new CharacterStage(new BingoController(mockRenderer()));
    stage.debugHandoverFrame("black", "bingo", 1500);
    expect(stage.isHandoverActive()).toBe(true);
    const regions = stage.hitRegions(defaultPose());
    expect(regions.length).toBeGreaterThan(0);
    for (const r of regions) {
      expect(r.width).toBeGreaterThan(0);
      expect(r.height).toBeGreaterThan(0);
    }

    stage.clearDebugHandover();
    stage.selectBreed("bingo", false, 5000);
    stage.dispose();
  });
});
