import type { EllipseRegion } from "../../types/protocol";
import type { GenericMeshRenderer } from "../pet/meshRenderer";
import { MeshRigActor } from "../pet/meshRigActor";
import type { MeshRigAssets } from "../pet/meshTypes";
import { DEFAULT_BUILTIN_MANIFESTS } from "../pet/petRegistry";
import { createZeroSignals, poseToNormalizedSignals } from "../pet/signals";
import type { Pose } from "../pose/pose";
import { BingoMeshRenderer } from "./meshRenderer";
import type {
  BingoAPI,
  BingoAgentEvent,
  BingoAssets,
  BingoEvent,
  BingoExpressionName,
  BingoMotionName,
  BingoParameterName,
  BingoParameters,
  BingoStateName,
  PushBingoState,
} from "./types";

/**
 * Compatibility shim for BingoController backed by universal `MeshRigActor`.
 * Preserves full `BingoAPI`, `window.Bingo`, and existing unit tests (`bingo.test.ts`).
 */
export class BingoController implements BingoAPI {
  readonly meshActor: MeshRigActor;
  private basePath = "/assets/bingo";

  constructor(renderer?: BingoMeshRenderer) {
    const genericRenderer: GenericMeshRenderer | undefined = renderer
      ? (renderer.inner ?? (renderer as unknown as GenericMeshRenderer))
      : undefined;

    this.meshActor = new MeshRigActor({
      manifest: DEFAULT_BUILTIN_MANIFESTS.bingo!,
      resolveAssetUrl: (rel) => `${this.basePath}/${rel}`,
      renderer: genericRenderer,
    });
  }

  init(basePath = "/assets/bingo"): Promise<void> {
    this.basePath = basePath.replace(/\/+$/, "");
    return this.meshActor.init();
  }

  applyAssets(assets: BingoAssets): void {
    this.meshActor.applyAssets(assets as unknown as MeshRigAssets);
  }

  isReady(): boolean {
    return this.meshActor.isReady();
  }

  setReducedMotion(reduced: boolean): void {
    this.meshActor.setReducedMotion(reduced);
  }

  setAnimationEnabled(enabled: boolean): void {
    this.meshActor.setAnimationEnabled(enabled);
  }

  setDebugWireframe(enabled: boolean): void {
    this.meshActor.setDebugWireframe(enabled);
  }

  getDebugWireframe(): boolean {
    return this.meshActor.getDebugWireframe();
  }

  getRendererBackend(): "webgl" | "canvas2d" | "none" {
    return this.meshActor.getRendererBackend();
  }

  setState(state: BingoStateName): void {
    this.meshActor.setState(state);
  }

  getState(): BingoStateName {
    return this.meshActor.getState() as BingoStateName;
  }

  playMotion(motion: BingoMotionName): void {
    this.meshActor.playMotion(motion);
  }

  setExpression(expression: BingoExpressionName): void {
    this.meshActor.setExpression(expression);
  }

  getExpression(): BingoExpressionName {
    return this.meshActor.getExpression() as BingoExpressionName;
  }

  lookAt(x: number, y: number): void {
    this.meshActor.lookAt(x, y);
  }

  clearLookAt(): void {
    this.meshActor.clearLookAt();
  }

  setParameter(name: BingoParameterName, value: number, weight = 1): void {
    this.meshActor.setParameter(name, value, weight);
  }

  clearParameterOverride(name?: BingoParameterName): void {
    this.meshActor.clearParameterOverride(name);
  }

  getParameters(): Readonly<BingoParameters> {
    return this.meshActor.getParameters() as unknown as Readonly<BingoParameters>;
  }

  setLipSync(openness: number, smile?: number): void {
    this.meshActor.setLipSync(openness, smile);
  }

  dispatchAgentEvent(event: BingoAgentEvent): void {
    this.meshActor.dispatchAgentEvent(event);
  }

  onEvent(cb: (ev: BingoEvent) => void): () => void {
    return this.meshActor.onEvent((ev) => cb(ev as unknown as BingoEvent));
  }

  setHover(hovering: boolean, normX?: number, normY?: number): void {
    this.meshActor.setHover(hovering, normX, normY);
  }

  beginDrag(): void {
    this.meshActor.beginDrag();
  }

  updateDragVelocity(vxNorm: number, vyNorm: number, offsetX = 0, offsetY = 0): void {
    this.meshActor.updateDragVelocity(vxNorm, vyNorm, offsetX, offsetY);
  }

  endDrag(): void {
    this.meshActor.endDrag();
  }

  handleClick(worldX: number, worldY: number, isDoubleClick = false): boolean {
    return this.meshActor.handleClick(worldX, worldY, isDoubleClick);
  }

  isPointInCharacter(worldX: number, worldY: number): boolean {
    return worldX >= 100 && worldX <= 360 && worldY >= 120 && worldY <= 360;
  }

  isActiveMotion(): boolean {
    return this.meshActor.isActiveMotion();
  }

  update(dt: number, pose?: Pose): void {
    const signals = pose ? poseToNormalizedSignals(pose) : createZeroSignals();
    this.meshActor.update(dt, signals, pose);
  }

  drawBack(ctx: CanvasRenderingContext2D): void {
    this.meshActor.drawBack(ctx);
  }

  drawFront(ctx: CanvasRenderingContext2D): void {
    this.meshActor.drawFront(ctx);
  }

  drawPushHandover(
    ctx: CanvasRenderingContext2D,
    state: PushBingoState,
    pass: "back" | "front" | "all",
    pose: Pose,
  ): void {
    this.meshActor.drawWithTransform(
      ctx,
      {
        x: state.x,
        y: state.y,
        scaleX: state.scaleX,
        scaleY: state.scaleY,
        tilt: state.tilt,
        alpha: state.alpha,
        working: state.working,
        paramOverrides: state.params as unknown as Record<string, number>,
        ...(state.pawTargetWorld ? { pawTargetWorld: state.pawTargetWorld } : {}),
        pawWeight: state.pawWeight,
        pawSide: "right",
      },
      pass,
      pose,
    );
  }

  hitRegions(): EllipseRegion[] {
    return this.meshActor.hitRegions();
  }

  dispose(): void {
    this.meshActor.dispose();
  }
}
