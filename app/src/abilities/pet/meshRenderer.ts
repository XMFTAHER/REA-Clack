import { assetToWorldGeneric, resolveStageAlignment } from "./meshSkeleton";
import type {
  GenericDeformedSlot,
  GenericRigData,
  GenericSkeletonPose,
  RenderPass,
  ResolvedStageAlignment,
} from "./meshTypes";

export const DEFAULT_MESH_RENDER_MARGIN = 320;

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
 * 通用 2D 三角网格渲染器（WebGL 离屏模板遮罩渲染 + Canvas 2D 仿射纹理三角回退）。
 * 与具体动物完全解耦，通过 `ResolvedStageAlignment` 自动适配任意尺寸与锚点。
 */
export class GenericMeshRenderer {
  private offscreen: HTMLCanvasElement;
  private gl: WebGLRenderingContext | null = null;
  private ctx2d: CanvasRenderingContext2D | null = null;
  private fallbackCanvas: HTMLCanvasElement | null = null;
  private fallbackCtx2d: CanvasRenderingContext2D | null = null;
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
  private contextLost = false;
  private disposed = false;
  private onContextLost?: (e: Event) => void;
  private onContextRestored?: () => void;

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
      if (typeof this.offscreen.addEventListener === "function") {
        this.onContextLost = (e: Event) => {
          e.preventDefault?.();
          this.contextLost = true;
          this.textureUploaded = false;
        };
        this.onContextRestored = () => {
          if (this.disposed || !this.gl) return;
          this.textureUploaded = false;
          if (!this.gl.isContextLost?.() && this.initWebGL(this.gl)) {
            this.contextLost = false;
          } else {
            this.switchToCanvas2DFallback();
          }
        };
        this.offscreen.addEventListener("webglcontextlost", this.onContextLost);
        this.offscreen.addEventListener("webglcontextrestored", this.onContextRestored);
      }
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

  private detachContextListeners(): void {
    if (this.offscreen && typeof this.offscreen.removeEventListener === "function") {
      if (this.onContextLost) this.offscreen.removeEventListener("webglcontextlost", this.onContextLost);
      if (this.onContextRestored) this.offscreen.removeEventListener("webglcontextrestored", this.onContextRestored);
    }
    this.onContextLost = undefined;
    this.onContextRestored = undefined;
  }

  private ensureFallback2d(): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    if (this.fallbackCanvas && this.fallbackCtx2d) {
      return { canvas: this.fallbackCanvas, ctx: this.fallbackCtx2d };
    }
    const size = this.offscreen?.width || 1280;
    const canvas = this.createFreshOffscreen(size);
    const ctx2d = canvas.getContext("2d");
    if (!ctx2d) return null;
    this.fallbackCanvas = canvas;
    this.fallbackCtx2d = ctx2d;
    return { canvas, ctx: ctx2d };
  }

  private switchToCanvas2DFallback(): void {
    this.detachContextListeners();
    this.gl = null;
    this.program = null;
    this.posBuf = null;
    this.uvBuf = null;
    this.idxBuf = null;
    this.texture = null;
    this.textureUploaded = false;
    this.contextLost = false;
    const fb = this.ensureFallback2d();
    if (fb) {
      this.offscreen = fb.canvas;
      this.ctx2d = fb.ctx;
      this.fallbackCanvas = null;
      this.fallbackCtx2d = null;
    }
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
        console.warn("MeshRig WebGL shader error:", gl.getShaderInfoLog(sh));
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
      console.warn("MeshRig WebGL link error:", gl.getProgramInfoLog(prog));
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
    rig: GenericRigData,
    skelPose: GenericSkeletonPose,
    pass: RenderPass | "all",
    alignment?: ResolvedStageAlignment,
  ): void {
    if (
      this.disposed ||
      !this.offscreen ||
      (!this.gl && !this.ctx2d) ||
      !this.atlasImage ||
      !this.atlasImage.complete
    ) {
      return;
    }

    const align = alignment ?? resolveStageAlignment(undefined, rig);
    const slots =
      pass === "all"
        ? skelPose.deformedSlots
        : skelPose.deformedSlots.filter((s) => s.slot.renderPass === pass);
    if (slots.length === 0) return;

    let sourceCanvas = this.offscreen;
    if (this.gl) {
      if (this.contextLost || this.gl.isContextLost?.() || !this.ensureTexture()) {
        const fb = this.ensureFallback2d();
        if (!fb) return;
        this.renderCanvas2D(rig, slots, align, fb.ctx, fb.canvas.width, fb.canvas.height);
        sourceCanvas = fb.canvas;
      } else {
        this.renderWebGL(rig, skelPose, slots, align);
      }
    } else if (this.ctx2d) {
      this.renderCanvas2D(rig, slots, align, this.ctx2d, this.offscreen.width, this.offscreen.height);
    }

    const totalW = align.sourceSize.w + align.renderMargin * 2;
    const totalH = align.sourceSize.h + align.renderMargin * 2;
    const dx =
      align.worldAnchor.x - (align.groundAnchor.x + align.renderMargin) * align.assetToWorld;
    const dy =
      align.worldAnchor.y - (align.groundAnchor.y + align.renderMargin) * align.assetToWorld;
    const dw = totalW * align.assetToWorld;
    const dh = totalH * align.assetToWorld;

    targetCtx.drawImage(
      sourceCanvas,
      0,
      0,
      sourceCanvas.width,
      sourceCanvas.height,
      dx,
      dy,
      dw,
      dh,
    );

    if (this.debugWireframe) {
      this.drawDebugOverlay(targetCtx, skelPose, slots, align);
    }
  }

  private renderWebGL(
    _rig: GenericRigData,
    skelPose: GenericSkeletonPose,
    slots: GenericDeformedSlot[],
    align: ResolvedStageAlignment,
  ): void {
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
    gl.uniform2f(this.uOffset, -align.renderMargin, -align.renderMargin);
    gl.uniform2f(
      this.uResolution,
      align.sourceSize.w + align.renderMargin * 2,
      align.sourceSize.h + align.renderMargin * 2,
    );

    const slotByName = new Map<string, GenericDeformedSlot>();
    for (const s of skelPose.deformedSlots) slotByName.set(s.slot.name, s);

    const drawGeometry = (ds: GenericDeformedSlot, opacity: number, alphaCutoff: number) => {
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

  private renderCanvas2D(
    _rig: GenericRigData,
    slots: GenericDeformedSlot[],
    align: ResolvedStageAlignment,
    target2d?: CanvasRenderingContext2D,
    canvasW?: number,
    canvasH?: number,
  ): void {
    const ctx = target2d ?? this.ctx2d!;
    const outW = canvasW ?? this.offscreen.width;
    const outH = canvasH ?? this.offscreen.height;
    const img = this.atlasImage!;
    const totalW = align.sourceSize.w + align.renderMargin * 2;
    const totalH = align.sourceSize.h + align.renderMargin * 2;
    const scaleX = outW / totalW;
    const scaleY = outH / totalH;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, outW, outH);
    ctx.setTransform(
      scaleX,
      0,
      0,
      scaleY,
      align.renderMargin * scaleX,
      align.renderMargin * scaleY,
    );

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
    skelPose: GenericSkeletonPose,
    slots: GenericDeformedSlot[],
    align: ResolvedStageAlignment,
  ): void {
    const toWorld = (ax: number, ay: number): [number, number] => {
      const p = assetToWorldGeneric(ax, ay, align);
      return [p.x, p.y];
    };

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

    ctx.lineWidth = 1.4;
    ctx.strokeStyle = "rgba(255, 204, 72, 0.9)";
    for (const [, bp] of skelPose.bonePositions) {
      if (!bp.parent) continue;
      const parentPos = skelPose.bonePositions.get(bp.parent);
      if (!parentPos) continue;
      const [px, py] = toWorld(parentPos.x, parentPos.y);
      const [cx, cy] = toWorld(bp.x, bp.y);
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(cx, cy);
      ctx.stroke();
    }

    for (const [name, bp] of skelPose.bonePositions) {
      const [cx, cy] = toWorld(bp.x, bp.y);
      ctx.beginPath();
      ctx.arc(cx, cy, name === "Root" || name === "Body" || name === "Body_Deformer" ? 3.2 : 2.3, 0, Math.PI * 2);
      ctx.fillStyle = name.startsWith("Cream") || name.startsWith("Ear") ? "#ff6ec7" : "#ffd24c";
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
    this.detachContextListeners();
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
    this.fallbackCanvas = null;
    this.fallbackCtx2d = null;
    this.atlasImage = null;
  }
}
