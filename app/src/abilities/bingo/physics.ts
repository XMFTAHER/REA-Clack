import { GenericPhysics, LEGACY_BINGO_PHYSICS_CHAINS } from "../pet/meshPhysics";
import type { BingoParameters } from "./types";

/**
 * Compatibility shim for BingoPhysics backed by GenericPhysics.
 */
export class BingoPhysics {
  private readonly inner = new GenericPhysics(LEGACY_BINGO_PHYSICS_CHAINS);

  reset(): void {
    this.inner.reset();
  }

  impulse(creamKick: number, squashKick: number): void {
    this.inner.impulse(creamKick, squashKick);
  }

  step(params: BingoParameters, dtRaw: number, reducedMotion: boolean): void {
    this.inner.step(params as unknown as Record<string, number>, dtRaw, reducedMotion, {
      CreamSwayL: { min: -24, max: 24 },
      CreamSwayC: { min: -24, max: 24 },
      CreamSwayR: { min: -24, max: 24 },
      HandAngleL: { min: -45, max: 45 },
      HandAngleR: { min: -45, max: 45 },
      BodySquash: { min: -0.35, max: 0.4 },
    });
  }
}
