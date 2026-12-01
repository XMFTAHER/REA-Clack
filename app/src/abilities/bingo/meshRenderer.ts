import { DEFAULT_MESH_RENDER_MARGIN, GenericMeshRenderer } from "../pet/meshRenderer";
import { resolveStageAlignment } from "../pet/meshSkeleton";
import type { GenericRigData, GenericSkeletonPose } from "../pet/meshTypes";
import type { BingoRenderPass, BingoRigData, BingoSkeletonPose } from "./types";

export const BINGO_RENDER_MARGIN = DEFAULT_MESH_RENDER_MARGIN;

/**
 * Compatibility shim for BingoMeshRenderer backed by GenericMeshRenderer.
 */
export class BingoMeshRenderer {
  readonly inner: GenericMeshRenderer;

  constructor(size = 1280) {
    this.inner = new GenericMeshRenderer(size);
  }

  get backend(): "webgl" | "canvas2d" | "none" {
    return this.inner.backend;
  }

  setDebugWireframe(enabled: boolean): void {
    this.inner.setDebugWireframe(enabled);
  }

  getDebugWireframe(): boolean {
    return this.inner.getDebugWireframe();
  }

  setAtlasImage(img: HTMLImageElement): void {
    this.inner.setAtlasImage(img);
  }

  drawPass(
    targetCtx: CanvasRenderingContext2D,
    rig: BingoRigData,
    skelPose: BingoSkeletonPose,
    pass: BingoRenderPass | "all",
  ): void {
    const align = resolveStageAlignment(
      {
        sourceSize: rig.sourceSize,
        groundAnchor: rig.groundAnchor,
        assetToWorld: 0.285,
        worldAnchor: { x: 230, y: 335 },
        renderMargin: BINGO_RENDER_MARGIN,
      },
      rig as unknown as GenericRigData,
    );
    this.inner.drawPass(
      targetCtx,
      rig as unknown as GenericRigData,
      skelPose as unknown as GenericSkeletonPose,
      pass,
      align,
    );
  }

  dispose(): void {
    this.inner.dispose();
  }
}
