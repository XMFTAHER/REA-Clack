// 程序化音效适配器(Web Audio 合成,原创资源,无外部音频文件)
// 通道:keyboard(mx-clear/mx-blue)、mouse(crisp/g502);音量 0..100;暂停/隐私时静音

import type { SoundPort } from "../ports";
import type { Settings } from "../types/protocol";

type ToneId = "mx-clear" | "mx-blue" | "crisp" | "g502";

interface ToneSpec {
  freq: number;
  decay: number;
  noise: number;
  gain: number;
}

const TONES: Record<ToneId, ToneSpec> = {
  "mx-clear": { freq: 2100, decay: 0.05, noise: 0.35, gain: 0.9 },
  "mx-blue": { freq: 2700, decay: 0.04, noise: 0.55, gain: 1.0 },
  crisp: { freq: 1600, decay: 0.045, noise: 0.25, gain: 0.8 },
  g502: { freq: 900, decay: 0.06, noise: 0.2, gain: 0.85 },
};

export class WebAudioSoundAdapter implements SoundPort {
  private ctx: AudioContext | null = null;
  private buffers = new Map<ToneId, AudioBuffer>();
  private sources = new Set<AudioBufferSourceNode>();
  private stopped = false;

  private ensureCtx(): AudioContext | null {
    if (this.stopped) return null;
    if (!this.ctx) {
      try {
        this.ctx = new AudioContext();
      } catch {
        return null;
      }
    }
    if (this.ctx.state === "suspended") void this.ctx.resume();
    return this.ctx;
  }

  /** 程序化合成音色缓冲(首次播放时生成并缓存) */
  private getBuffer(id: ToneId): AudioBuffer | null {
    const cached = this.buffers.get(id);
    if (cached) return cached;
    const ctx = this.ensureCtx();
    if (!ctx) return null;
    const spec = TONES[id];
    const sr = ctx.sampleRate;
    const n = Math.floor(sr * (spec.decay + 0.02));
    const buf = ctx.createBuffer(1, n, sr);
    const data = buf.getChannelData(0);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const env = Math.exp((-t / spec.decay) * 6);
      const tone = Math.sin(2 * Math.PI * spec.freq * t);
      const noiseEnv = t < 0.003 ? 1 - t / 0.003 : 0;
      const noise = Math.random() * 2 - 1;
      data[i] =
        (tone * (1 - spec.noise) + noise * spec.noise) * env * spec.gain * 0.5 +
        noise * noiseEnv * spec.gain * 0.3;
    }
    this.buffers.set(id, buf);
    return buf;
  }

  /** 播放一次;返回是否真的播放(供测试/调试) */
  play(channel: "keyboard" | "mouse", s: Settings): boolean {
    if (this.stopped || s.paused || s.privacyMode) return false;
    if (channel === "keyboard" ? !s.keyboardSound : !s.mouseSound) return false;
    const ctx = this.ensureCtx();
    if (!ctx || ctx.state !== "running") return false;
    const id: ToneId = channel === "keyboard" ? s.keyboardTone : s.mouseTone;
    const buf = this.getBuffer(id);
    if (!buf) return false;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const gain = ctx.createGain();
    const vol = Math.max(0, Math.min(100, channel === "keyboard" ? s.keyboardVolume : s.mouseVolume));
    gain.gain.value = vol / 100;
    src.connect(gain).connect(ctx.destination);
    src.onended = () => {
      this.sources.delete(src);
      src.disconnect();
      gain.disconnect();
    };
    this.sources.add(src);
    src.start();
    return true;
  }

  /** 立即静音全部声源(暂停/隐私切换/隐藏时) */
  stopAll(): void {
    for (const src of this.sources) {
      try {
        src.stop();
      } catch {
        /* 已停止 */
      }
    }
    this.sources.clear();
  }

  dispose(): void {
    this.stopAll();
    this.stopped = true;
    void this.ctx?.close();
    this.ctx = null;
    this.buffers.clear();
  }
}

export { WebAudioSoundAdapter as SoundEngine };
