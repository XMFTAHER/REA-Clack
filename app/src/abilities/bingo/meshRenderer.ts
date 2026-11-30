import { BINGO_ASSET_TO_WORLD, BINGO_WORLD_ANCHOR_X, BINGO_WORLD_ANCHOR_Y } from "./skeleton";
import type { BingoRenderPass, BingoRigData, BingoSkeletonPose, DeformedSlot } from "./types";

/** Extra asset-space bleed margin so reaching paws never clip at the [0, 1024] boundary */
export const BINGO_RENDER_MARGIN = 320;

const VERT_SRC = `
attribute vec2 aPos;
attribute vec2 aUv;
uniform vec2 uOffset;
uniform vec2 uResolution;
varying vec2 vUv;
void main() {
  vec2 clip = ((aPos - uOffset) / uResolution) * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
  vUv = aUv;
}
`;

const FRAG_SRC = `
precision mediump float;
uniform sampler2D uTex;
uniform float uOpacity;
uniform float uAlphaCutoff;
varying vec2 vUv;
void main() {
  vec4 texel = texture2D(uTex, vUv);
  if (texel.a < uAlphaCutoff) discard;
  gl_FragColor = texel * uOpacity;
}
`;

/**
 * Renders Bingo's deformed triangle meshes onto a transparent offscreen WebGL canvas
 * (with stencil-buffered eye-to-pupil clipping and premultiplied alpha compositing),
 * with an automatic Canvas 2D textured-triangle fallback when WebGL is unavailable.
 */
export class BingoMeshRenderer {
  private offscreen: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private program: WebGLProgram | null = null;
  private texture: WebGLTexture | null = null;
  private posBuf: WebGLBuffer | null = null;
  private uvBuf: WebGLBuffer | null = null;
  private idxBuf: WebGLBuffer | null = null;
  private aPos = -1;
  private aUv = -1;
  private uOffset: WebGLUniformLocation | null = null;
  private uResolution: WebGLUniformLocation | null = null;
  private uTex: WebGLUniformLocation | null = null;
  private uOpacity: WebGLUniformLocation | null = null;
  private uAlphaCutoff: WebGLUniformLocation | null = null;

  private atlasImage: HTMLImageElement | null = null;
  private textureUploaded = false;
  private debugWireframe = false;
  private disposed = false;

  constructor(size = 1280) {
    if (typeof document === "undefined") {
      this.offscreen = null as unknown as HTMLCanvasElement;
      return;
    }
    this.offscreen = document.createElement("canvas");
    this.offscreen.width = size;
    this.offscreen.height = size;

    const gl = this.offscreen.getContext("webgl", {
      alpha: true,
      premultipliedAlpha: true,
      antialias: true,
      stencil: true,
      preserveDrawingBuffer: true,
    });

    if (gl && this.initWebGL(gl)) {
      this.gl = gl;
    } else {
      const target2d = gl ? this.createFreshOffscreen(size) : this.offscreen;
      const ctx2d = target2d.getContext("2d");
      if (ctx2d) {
        this.offscreen = target2d;
        this.ctx2d = ctx2d;
      }
    }
  }

  private createFreshOffscreen(size: number): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    return canvas;
  }

  get backend(): "webgl" | "canvas2d" | "none" {
    if (this.gl) return "webgl";
    if (this.ctx2d) return "canvas2d";
    return "none";
  }

  setDebugWireframe(enabled: boolean): void {
    this.debugWireframe = enabled;
  }

  getDebugWireframe(): boolean {
    return this.debugWireframe;
  }

  setAtlasImage(img: HTMLImageElement): void {
    this.atlasImage = img;
    this.textureUploaded = false;
  }

  private initWebGL(gl: WebGLRenderingContext): boolean {
    const compile = (type: number, src: string): WebGLShader | null => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        console.warn("Bingo WebGL shader error:", gl.getShaderInfoLog(sh));
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
    if (!vs || !fs) {
      if (vs) gl.deleteShader(vs);
      if (fs) gl.deleteShader(fs);
      return false;
    }

    const prog = gl.createProgram();
    if (!prog) {
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      return false;
    }
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.linkProgram(prog);
    gl.deleteShader(vs);
    gl.deleteShader(fs);

    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      console.warn("Bingo WebGL link error:", gl.getProgramInfoLog(prog));
      gl.deleteProgram(prog);
      return false;
    }

    const posBuf = gl.createBuffer();
    const uvBuf = gl.createBuffer();
    const idxBuf = gl.createBuffer();
    const texture = gl.createTexture();
    if (!posBuf || !uvBuf || !idxBuf || !texture) {
      if (posBuf) gl.deleteBuffer(posBuf);
      if (uvBuf) gl.deleteBuffer(uvBuf);
      if (idxBuf) gl.deleteBuffer(idxBuf);
      if (texture) gl.deleteTexture(texture);
      gl.deleteProgram(prog);
      return false;
    }

    this.program = prog;
    this.aPos = gl.getAttribLocation(prog, "aPos");
    this.aUv = gl.getAttribLocation(prog, "aUv");
    this.uOffset = gl.getUniformLocation(prog, "uOffset");
    this.uResolution = gl.getUniformLocation(prog, "uResolution");
    this.uTex = gl.getUniformLocation(prog, "uTex");
    this.uOpacity = gl.getUniformLocation(prog, "uOpacity");
    this.uAlphaCutoff = gl.getUniformLocation(prog, "uAlphaCutoff");
    this.posBuf = posBuf;
    this.uvBuf = uvBuf;
    this.idxBuf = idxBuf;
    this.texture = texture;
    return true;
  }

  private ensureTexture(): boolean {
    const gl = this.gl;
    const img = this.atlasImage;
    if (!gl || !img || !this.texture) return false;
    if (this.textureUploaded) return true;
    if (!img.complete || img.naturalWidth === 0) return false;

    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
    this.textureUploaded = true;
    return true;
  }

  drawPass(
    targetCtx: CanvasRenderingContext2D,
    rig: BingoRigData,
    skelPose: BingoSkeletonPose,
    pass: BingoRenderPass | "all",
  ): void {
    if (this.disposed || !this.offscreen || (!this.gl && !this.ctx2d) || !this.atlasImage || !this.atlasImage.complete) {
      return;
    }

    const slots =
      pass === "all"
        ? skelPose.deformedSlots
        : skelPose.deformedSlots.filter((s) => s.slot.renderPass === pass);
    if (slots.length === 0) return;

    if (this.gl) {
      if (!this.ensureTexture()) return;
      this.renderWebGL(rig, skelPose, slots);
    } else if (this.ctx2d) {
      this.renderCanvas2D(rig, slots);
    }

    const srcW = rig.sourceSize.w;
    const srcH = rig.sourceSize.h;
    const totalW = srcW + BINGO_RENDER_MARGIN * 2;
    const totalH = srcH + BINGO_RENDER_MARGIN * 2;
    const dx = BINGO_WORLD_ANCHOR_X - (rig.groundAnchor.x + BINGO_RENDER_MARGIN) * BINGO_ASSET_TO_WORLD;
    const dy = BINGO_WORLD_ANCHOR_Y - (rig.groundAnchor.y + BINGO_RENDER_MARGIN) * BINGO_ASSET_TO_WORLD;
    const dw = totalW * BINGO_ASSET_TO_WORLD;
    const dh = totalH * BINGO_ASSET_TO_WORLD;

    targetCtx.drawImage(this.offscreen, 0, 0, this.offscreen.width, this.offscreen.height, dx, dy, dw, dh);

    if (this.debugWireframe) {
      this.drawDebugOverlay(targetCtx, rig, skelPose, slots);
    }
  }

  private renderWebGL(rig: BingoRigData, skelPose: BingoSkeletonPose, slots: DeformedSlot[]): void {
    const gl = this.gl!;
    const w = this.offscreen.width;
    const h = this.offscreen.height;
    gl.viewport(0, 0, w, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clearStencil(0);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.STENCIL_BUFFER_BIT);

    gl.useProgram(this.program);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(this.uTex, 0);
    gl.uniform2f(this.uOffset, -BINGO_RENDER_MARGIN, -BINGO_RENDER_MARGIN);
    gl.uniform2f(
      this.uResolution,
      rig.sourceSize.w + BINGO_RENDER_MARGIN * 2,
      rig.sourceSize.h + BINGO_RENDER_MARGIN * 2,
    );

    const slotByName = new Map<string, DeformedSlot>();
    for (const s of skelPose.deformedSlots) slotByName.set(s.slot.name, s);

    const drawGeometry = (ds: DeformedSlot, opacity: number, alphaCutoff: number) => {
      gl.uniform1f(this.uOpacity, opacity);
      gl.uniform1f(this.uAlphaCutoff, alphaCutoff);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.posBuf);
      gl.bufferData(gl.ARRAY_BUFFER, ds.vertices, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(this.aPos);
      gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ARRAY_BUFFER, this.uvBuf);
      gl.bufferData(gl.ARRAY_BUFFER, ds.uvs, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(this.aUv);
      gl.vertexAttribPointer(this.aUv, 2, gl.FLOAT, false, 0, 0);

      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, this.idxBuf);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ds.indices, gl.DYNAMIC_DRAW);
      gl.drawElements(gl.TRIANGLES, ds.indices.length, gl.UNSIGNED_SHORT, 0);
    };

    for (const ds of slots) {
      if (ds.opacity <= 0.005) continue;

      if (ds.slot.maskSlot) {
        const maskDs = slotByName.get(ds.slot.maskSlot);
        if (maskDs && maskDs.opacity > 0.01) {
          gl.enable(gl.STENCIL_TEST);
          gl.clearStencil(0);
          gl.clear(gl.STENCIL_BUFFER_BIT);
          gl.colorMask(false, false, false, false);
          gl.stencilFunc(gl.ALWAYS, 1, 0xff);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
          drawGeometry(maskDs, 1, 0.28);

          gl.colorMask(true, true, true, true);
          gl.stencilFunc(gl.EQUAL, 1, 0xff);
          gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP);
          drawGeometry(ds, ds.opacity, 0.0);
          gl.disable(gl.STENCIL_TEST);
          continue;
        }
      }

      drawGeometry(ds, ds.opacity, 0.0);
    }
  }

  private renderCanvas2D(rig: BingoRigData, slots: DeformedSlot[]): void {
    const ctx = this.ctx2d!;
    const img = this.atlasImage!;
    const totalW = rig.sourceSize.w + BINGO_RENDER_MARGIN * 2;
    const totalH = rig.sourceSize.h + BINGO_RENDER_MARGIN * 2;
    const scaleX = this.offscreen.width / totalW;
    const scaleY = this.offscreen.height / totalH;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.offscreen.width, this.offscreen.height);
    ctx.setTransform(scaleX, 0, 0, scaleY, BINGO_RENDER_MARGIN * scaleX, BINGO_RENDER_MARGIN * scaleY);

    const imgW = img.naturalWidth || 2048;
    const imgH = img.naturalHeight || 2048;

    for (const ds of slots) {
      if (ds.opacity <= 0.005) continue;
      ctx.save();
      ctx.globalAlpha = ds.opacity;
      const verts = ds.vertices;
      const uvs = ds.uvs;
      const idx = ds.indices;
      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t]!;
        const i1 = idx[t + 1]!;
        const i2 = idx[t + 2]!;
        const x0 = verts[i0 * 2]!;
        const y0 = verts[i0 * 2 + 1]!;
        const x1 = verts[i1 * 2]!;
        const y1 = verts[i1 * 2 + 1]!;
        const x2 = verts[i2 * 2]!;
        const y2 = verts[i2 * 2 + 1]!;

        const u0 = uvs[i0 * 2]! * imgW;
        const v0 = uvs[i0 * 2 + 1]! * imgH;
        const u1 = uvs[i1 * 2]! * imgW;
        const v1 = uvs[i1 * 2 + 1]! * imgH;
        const u2 = uvs[i2 * 2]! * imgW;
        const v2 = uvs[i2 * 2 + 1]! * imgH;

        const det = (u1 - u0) * (v2 - v0) - (u2 - u0) * (v1 - v0);
        if (Math.abs(det) < 1e-4) continue;

        ctx.save();
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.closePath();
        ctx.clip();

        const a = ((x1 - x0) * (v2 - v0) - (x2 - x0) * (v1 - v0)) / det;
        const b = ((y1 - y0) * (v2 - v0) - (y2 - y0) * (v1 - v0)) / det;
        const c = ((u1 - u0) * (x2 - x0) - (u2 - u0) * (x1 - x0)) / det;
        const d = ((u1 - u0) * (y2 - y0) - (u2 - u0) * (y1 - y0)) / det;
        const tx = x0 - a * u0 - c * v0;
        const ty = y0 - b * u0 - d * v0;

        ctx.transform(a, b, c, d, tx, ty);
        ctx.drawImage(img, 0, 0);
        ctx.restore();
      }
      ctx.restore();
    }
  }

  private drawDebugOverlay(
    ctx: CanvasRenderingContext2D,
    rig: BingoRigData,
    skelPose: BingoSkeletonPose,
    slots: DeformedSlot[],
  ): void {
    const toWorld = (ax: number, ay: number): [number, number] => [
      BINGO_WORLD_ANCHOR_X + (ax - rig.groundAnchor.x) * BINGO_ASSET_TO_WORLD,
      BINGO_WORLD_ANCHOR_Y + (ay - rig.groundAnchor.y) * BINGO_ASSET_TO_WORLD,
    ];

    ctx.save();
    ctx.lineWidth = 0.65;
    ctx.strokeStyle = "rgba(72, 224, 255, 0.45)";
    for (const ds of slots) {
      if (ds.opacity <= 0.05 || ds.slot.name === "Shadow") continue;
      const verts = ds.vertices;
      const idx = ds.indices;
      ctx.beginPath();
      for (let t = 0; t < idx.length; t += 3) {
        const i0 = idx[t]!;
        const i1 = idx[t + 1]!;
        const i2 = idx[t + 2]!;
        const [x0, y0] = toWorld(verts[i0 * 2]!, verts[i0 * 2 + 1]!);
        const [x1, y1] = toWorld(verts[i1 * 2]!, verts[i1 * 2 + 1]!);
        const [x2, y2] = toWorld(verts[i2 * 2]!, verts[i2 * 2 + 1]!);
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.lineTo(x2, y2);
        ctx.lineTo(x0, y0);
      }
      ctx.stroke();
    }

    // Bone hierarchy lines & joint pivots
    ctx.lineWidth = 1.4;
    ctx.strokeStyle = "rgba(255, 204, 72, 0.9)";
    for (const [name, bp] of skelPose.bonePositions) {
      if (!bp.parent) continue;
      const parentPos = skelPose.bonePositions.get(bp.parent);
      if (!parentPos) continue;
      const [px, py] = toWorld(parentPos.x, parentPos.y);
      const [cx, cy] = toWorld(bp.x, bp.y);
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(cx, cy);
      ctx.stroke();
      void name;
    }

    for (const [name, bp] of skelPose.bonePositions) {
      const [cx, cy] = toWorld(bp.x, bp.y);
      ctx.beginPath();
      ctx.arc(cx, cy, name === "Root" || name === "Body" ? 3.2 : 2.3, 0, Math.PI * 2);
      ctx.fillStyle = name.startsWith("Cream") ? "#ff6ec7" : "#ffd24c";
      ctx.fill();
      ctx.strokeStyle = "#1d1b20";
      ctx.lineWidth = 0.8;
      ctx.stroke();
    }
    ctx.restore();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const gl = this.gl;
    if (gl) {
      if (this.posBuf) gl.deleteBuffer(this.posBuf);
      if (this.uvBuf) gl.deleteBuffer(this.uvBuf);
      if (this.idxBuf) gl.deleteBuffer(this.idxBuf);
      if (this.texture) gl.deleteTexture(this.texture);
      if (this.program) gl.deleteProgram(this.program);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
    }
    this.gl = null;
    this.ctx2d = null;
    this.atlasImage = null;
  }
}
