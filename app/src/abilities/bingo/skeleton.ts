import type { EllipseRegion } from "../../types/protocol";
import {
  DEFAULT_ASSET_TO_WORLD,
  DEFAULT_WORLD_ANCHOR,
  assetToWorldGeneric,
  computeGenericHitRegions,
  evaluateGenericSkeletonAndMeshes,
  poseToGenericPawIK,
  resolveStageAlignment,
  worldToAssetGeneric,
} from "../pet/meshSkeleton";
import type { GenericRigData, GenericSkeletonPose, PawIKTargets } from "../pet/meshTypes";
import type { Pose } from "../pose/pose";
import { ANCHOR_X, ANCHOR_Y, GLOBAL_SCALE } from "../scene/layout";
import type { BingoParameters, BingoRigData, BingoSkeletonPose } from "./types";

export const BINGO_ASSET_TO_WORLD = DEFAULT_ASSET_TO_WORLD;
export const BINGO_WORLD_ANCHOR_X = DEFAULT_WORLD_ANCHOR.x;
export const BINGO_WORLD_ANCHOR_Y = DEFAULT_WORLD_ANCHOR.y;

export type { PawIKTargets };

export function assetToWorld(
  ax: number,
  ay: number,
  groundAnchor = { x: 512, y: 886 },
): { x: number; y: number } {
  return assetToWorldGeneric(ax, ay, {
    groundAnchor,
    worldAnchor: DEFAULT_WORLD_ANCHOR,
    assetToWorld: BINGO_ASSET_TO_WORLD,
  });
}

export function worldToAsset(
  wx: number,
  wy: number,
  groundAnchor = { x: 512, y: 886 },
): { x: number; y: number } {
  return worldToAssetGeneric(wx, wy, {
    groundAnchor,
    worldAnchor: DEFAULT_WORLD_ANCHOR,
    assetToWorld: BINGO_ASSET_TO_WORLD,
  });
}

export function canvasToWorld(cx: number, cy: number, scale: number): { x: number; y: number } {
  const k = scale * GLOBAL_SCALE;
  return {
    x: (cx - ANCHOR_X) / k + 230,
    y: (cy - ANCHOR_Y) / k + 405,
  };
}

export function evaluateSkeletonAndMeshes(
  rig: BingoRigData,
  params: Readonly<BingoParameters>,
  ik?: PawIKTargets,
): BingoSkeletonPose {
  const genericRig = rig as unknown as GenericRigData;
  const align = resolveStageAlignment(
    {
      sourceSize: rig.sourceSize,
      groundAnchor: rig.groundAnchor,
      assetToWorld: BINGO_ASSET_TO_WORLD,
      worldAnchor: DEFAULT_WORLD_ANCHOR,
    },
    genericRig,
  );
  return evaluateGenericSkeletonAndMeshes(genericRig, params, {
    ik,
    align,
  }) as unknown as BingoSkeletonPose;
}

export function computeBingoHitRegions(
  rig: BingoRigData,
  skelPose: BingoSkeletonPose,
): EllipseRegion[] {
  const genericRig = rig as unknown as GenericRigData;
  const align = resolveStageAlignment(
    {
      sourceSize: rig.sourceSize,
      groundAnchor: rig.groundAnchor,
      assetToWorld: BINGO_ASSET_TO_WORLD,
      worldAnchor: DEFAULT_WORLD_ANCHOR,
    },
    genericRig,
  );
  return computeGenericHitRegions(
    genericRig,
    skelPose as unknown as GenericSkeletonPose,
    undefined,
    align,
  );
}

export function poseToPawIK(pose: Pose): PawIKTargets | undefined {
  return poseToGenericPawIK(pose);
}
