import type { BingoParameters } from "./types";

interface OscillatorState {
  value: number;
  velocity: number;
}

function stepOscillator(
  osc: OscillatorState,
  target: number,
  omega: number,
  zeta: number,
  impulseAccel: number,
  dt: number,
  clampAmp: number,
): void {
  const k = omega * omega;
  const c = 2 * zeta * omega;
  const substeps = Math.max(1, Math.ceil(dt / (1 / 120)));
  const h = Math.min(dt / substeps, 1 / 120);
  for (let i = 0; i < substeps; i++) {
    const force = (target - osc.value) * k - osc.velocity * c + impulseAccel;
    osc.velocity += force * h;
    osc.value += osc.velocity * h;
  }
  osc.value = Math.max(-clampAmp, Math.min(clampAmp, osc.value));
}

/**
 * Secondary Motion / Physics solver:
 * Drives delayed inertia, squash rebound, and independent damped spring sway
 * on the three ice cream peaks and wrist/hand follow-through.
 */
export class BingoPhysics {
  private creamL: OscillatorState = { value: 0, velocity: 0 };
  private creamC: OscillatorState = { value: 0, velocity: 0 };
  private creamR: OscillatorState = { value: 0, velocity: 0 };
  private handL: OscillatorState = { value: 0, velocity: 0 };
  private handR: OscillatorState = { value: 0, velocity: 0 };
  private jiggleSquash: OscillatorState = { value: 0, velocity: 0 };

  private prevBodyAngle = 0;
  private prevBodyBounce = 0;
  private prevArmL = 0;
  private prevArmR = 0;
  private prevDragX = 0;
  private prevDragY = 0;
  private initialized = false;

  reset(): void {
    this.creamL = { value: 0, velocity: 0 };
    this.creamC = { value: 0, velocity: 0 };
    this.creamR = { value: 0, velocity: 0 };
    this.handL = { value: 0, velocity: 0 };
    this.handR = { value: 0, velocity: 0 };
    this.jiggleSquash = { value: 0, velocity: 0 };
    this.initialized = false;
  }

  /** Inject an instantaneous velocity kick (e.g., landing rebound or click poke). */
  impulse(creamKick: number, squashKick: number): void {
    this.creamL.velocity += creamKick * 1.15;
    this.creamC.velocity += creamKick * 0.92;
    this.creamR.velocity += creamKick * 1.28;
    this.jiggleSquash.velocity += squashKick;
  }

  step(params: BingoParameters, dtRaw: number, reducedMotion: boolean): void {
    const dt = Math.max(0.0005, Math.min(0.06, dtRaw));
    if (reducedMotion) {
      this.reset();
      params.CreamSwayL = 0;
      params.CreamSwayC = 0;
      params.CreamSwayR = 0;
      return;
    }

    if (!this.initialized) {
      this.prevBodyAngle = params.BodyAngle;
      this.prevBodyBounce = params.BodyBounce;
      this.prevArmL = params.ArmAngleL;
      this.prevArmR = params.ArmAngleR;
      this.prevDragX = params.DragX;
      this.prevDragY = params.DragY;
      this.initialized = true;
    }

    const dAngle = (params.BodyAngle - this.prevBodyAngle) / dt;
    const dBounce = (params.BodyBounce - this.prevBodyBounce) / dt;
    const dArmL = (params.ArmAngleL - this.prevArmL) / dt;
    const dArmR = (params.ArmAngleR - this.prevArmR) / dt;
    const dDragX = (params.DragX - this.prevDragX) / dt;
    const dDragY = (params.DragY - this.prevDragY) / dt;

    this.prevBodyAngle = params.BodyAngle;
    this.prevBodyBounce = params.BodyBounce;
    this.prevArmL = params.ArmAngleL;
    this.prevArmR = params.ArmAngleR;
    this.prevDragX = params.DragX;
    this.prevDragY = params.DragY;

    // Lateral inertia pushes cream tips opposite to body acceleration & drag velocity
    const lateralDrive = -dAngle * 1.8 - params.DragX * 65 - dDragX * 14;
    const verticalDrive = dBounce * 0.25 - params.DragY * 22 - dDragY * 8;

    // Three peaks have distinct natural frequencies & phase offsets for organic secondary follow
    stepOscillator(this.creamL, -params.BodyAngle * 0.28 + params.Breath * 1.2, 11.4, 0.27, lateralDrive * 1.05 - verticalDrive * 0.4, dt, 22);
    stepOscillator(this.creamC, -params.BodyAngle * 0.22 + params.Breath * 0.8, 10.1, 0.25, lateralDrive * 0.95, dt, 22);
    stepOscillator(this.creamR, -params.BodyAngle * 0.34 - params.Breath * 1.4, 8.7, 0.21, lateralDrive * 1.18 + verticalDrive * 0.45, dt, 24);

    // Wrists trail behind arm swings
    stepOscillator(this.handL, 0, 14.0, 0.36, -dArmL * 1.35, dt, 30);
    stepOscillator(this.handR, 0, 14.0, 0.36, -dArmR * 1.35, dt, 30);

    // Subtle soft-clay body jiggle on sudden bounce/drag
    stepOscillator(this.jiggleSquash, 0, 13.5, 0.32, dBounce * 0.035 + dDragY * 0.45, dt, 0.16);

    params.CreamSwayL = Math.max(-24, Math.min(24, params.CreamSwayL + this.creamL.value));
    params.CreamSwayC = Math.max(-24, Math.min(24, params.CreamSwayC + this.creamC.value));
    params.CreamSwayR = Math.max(-24, Math.min(24, params.CreamSwayR + this.creamR.value));
    params.HandAngleL = Math.max(-45, Math.min(45, params.HandAngleL + this.handL.value));
    params.HandAngleR = Math.max(-45, Math.min(45, params.HandAngleR + this.handR.value));
    params.BodySquash = Math.max(-0.35, Math.min(0.4, params.BodySquash + this.jiggleSquash.value));
  }
}
