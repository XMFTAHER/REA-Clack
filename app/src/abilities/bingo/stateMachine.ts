import { GenericStateMachine } from "../pet/meshStateMachine";
import type { GenericAnimationsData } from "../pet/meshTypes";
import type {
  BingoAnimationsData,
  BingoExpressionName,
  BingoMotionName,
  BingoParameters,
  BingoStateName,
} from "./types";

export interface StateMachineOutput {
  targets: BingoParameters;
  stateChanged?: { prev: BingoStateName; next: BingoStateName };
  motionEnded?: BingoMotionName;
}

/**
 * Compatibility shim for BingoStateMachine backed by GenericStateMachine.
 */
export class BingoStateMachine {
  private readonly inner: GenericStateMachine;

  constructor(animations: BingoAnimationsData) {
    this.inner = new GenericStateMachine(animations as unknown as GenericAnimationsData);
  }

  getState(): BingoStateName {
    return this.inner.getState() as BingoStateName;
  }

  getExpression(): BingoExpressionName {
    return this.inner.getExpression() as BingoExpressionName;
  }

  getActiveMotion(): BingoMotionName | null {
    return this.inner.getActiveMotion() as BingoMotionName | null;
  }

  setAnimations(animations: BingoAnimationsData): void {
    this.inner.setAnimations(animations as unknown as GenericAnimationsData);
  }

  setState(next: BingoStateName, forceRestart = false): boolean {
    return this.inner.setState(next, forceRestart);
  }

  playMotion(motion: BingoMotionName): { prev: BingoStateName; next: BingoStateName } | null {
    return this.inner.playMotion(motion) as { prev: BingoStateName; next: BingoStateName } | null;
  }

  setExpression(expr: BingoExpressionName): void {
    this.inner.setExpression(expr);
  }

  lookAt(normX: number, normY: number): void {
    this.inner.lookAt(normX, normY);
  }

  clearLookAt(): void {
    this.inner.clearLookAt();
  }

  step(dtRaw: number, reducedMotion: boolean): StateMachineOutput {
    return this.inner.step(dtRaw, reducedMotion) as unknown as StateMachineOutput;
  }
}
