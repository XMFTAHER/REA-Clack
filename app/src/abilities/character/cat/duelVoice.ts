// 对峙配音 —— 原版 Ss(index:2065-2098)移植
// WebAudio 精确时刻调度:提前安排 source.start(锚定 duelStart),rev 号防旧调度覆盖。

export class DuelVoice {
  enabled = true;
  private context: AudioContext | null = null;
  private recording: Promise<AudioBuffer> | null = null;
  private source: AudioBufferSourceNode | null = null;
  private cue: number | null = null;
  private revision = 0;

  /** duelStart:对峙开始时刻(ms);now:当前时刻。非窗口期传 null 停止。 */
  sync(duelStart: number | null, now: number): void {
    const s = duelStart !== null && now < duelStart + 3000 ? duelStart : null;
    if (s === this.cue) return;
    this.cue = s;
    const o = ++this.revision;
    if (this.source) {
      this.source.stop();
      this.source.disconnect();
      this.source = null;
    }
    if (s !== null && this.enabled) {
      void this.play(s, o).catch((err: unknown) => console.warn("对峙配音播放失败", err));
    }
  }

  private async play(e: number, n: number): Promise<void> {
    const ctx = (this.context ??= new AudioContext());
    this.recording ??= fetch("/assets/duel.wav")
      .then((h) => {
        if (!h.ok) throw new Error("无法读取猫叫录音");
        return h.arrayBuffer();
      })
      .then((h) => ctx.decodeAudioData(h))
      .catch((err: unknown) => {
        this.recording = null;
        throw err;
      });
    const [buf] = await Promise.all([this.recording, ctx.state === "running" ? Promise.resolve() : ctx.resume()]);
    if (n !== this.revision) return;
    const i = (e - performance.now()) / 1000;
    const r = Math.max(0, -i);
    const a = Math.min(3, buf.duration) - r;
    if (a <= 0) return;
    const l = ctx.createBufferSource();
    l.buffer = buf;
    l.connect(ctx.destination);
    l.start(ctx.currentTime + Math.max(0, i), r, a);
    this.source = l;
  }

  dispose(): void {
    this.sync(null, performance.now());
    void this.context?.close();
    this.context = null;
  }
}
