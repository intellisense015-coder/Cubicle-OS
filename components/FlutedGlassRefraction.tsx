"use client";

import type { CSSProperties, ReactNode } from "react";
import { useEffect, useRef } from "react";

type FlutedGlassRefractionProps = {
  src?: string;
  alt?: string;
  children?: ReactNode;
  flutes?: number;
  className?: string;
  style?: CSSProperties;
};

const vertexShaderSource = `
  attribute vec2 aPosition;
  varying vec2 vUv;

  void main() {
    vUv = aPosition * 0.5 + 0.5;
    gl_Position = vec4(aPosition, 0.0, 1.0);
  }
`;

const fragmentShaderSource = `
  precision highp float;

  uniform sampler2D uImage;
  uniform vec2 uResolution;
  uniform vec2 uImageSize;
  uniform float uFlutes;
  varying vec2 vUv;

  vec2 coverUv(vec2 uv) {
    float canvasAspect = uResolution.x / uResolution.y;
    float imageAspect = uImageSize.x / uImageSize.y;

    if (canvasAspect > imageAspect) {
      float visibleHeight = imageAspect / canvasAspect;
      uv.y = (uv.y - 0.5) * visibleHeight + 0.5;
    } else {
      float visibleWidth = canvasAspect / imageAspect;
      uv.x = (uv.x - 0.5) * visibleWidth + 0.5;
    }

    return clamp(uv, 0.0, 1.0);
  }

  void main() {
    vec2 uv = coverUv(vUv);
    float f = fract(vUv.x * uFlutes);

    // Cylindrical lens refraction is horizontal only; vUv.y is never changed.
    uv.x += sin((f - 0.5) * 3.14159) * 0.035;

    // A slight zoom keeps the refraction safely inside the source image edges.
    uv = (uv - 0.5) / 1.05 + 0.5;
    uv = clamp(uv, 0.0, 1.0);

    vec4 color = texture2D(uImage, uv);

    // Thin dark total-internal-reflection edges at each flute seam.
    float leftSeam = 1.0 - smoothstep(0.0, 0.075, f);
    float rightSeam = 1.0 - smoothstep(0.0, 0.075, 1.0 - f);
    float seam = max(leftSeam, rightSeam);
    color.rgb *= 1.0 - seam * 0.22;

    // Soft vertical glass glint on the left side of every cylindrical curve.
    float glint = smoothstep(0.08, 0.22, f) * (1.0 - smoothstep(0.22, 0.48, f));
    color.rgb += vec3(glint * 0.12);

    gl_FragColor = color;
  }
`;

function createShader(gl: WebGLRenderingContext, type: number, source: string) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  gl.deleteShader(shader);
  return null;
}

function createProgram(gl: WebGLRenderingContext) {
  const vertexShader = createShader(gl, gl.VERTEX_SHADER, vertexShaderSource);
  const fragmentShader = createShader(gl, gl.FRAGMENT_SHADER, fragmentShaderSource);
  if (!vertexShader || !fragmentShader) return null;

  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vertexShader);
  gl.attachShader(program, fragmentShader);
  gl.linkProgram(program);
  gl.deleteShader(vertexShader);
  gl.deleteShader(fragmentShader);

  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  gl.deleteProgram(program);
  return null;
}

export default function FlutedGlassRefraction({
  src,
  alt = "",
  children,
  flutes = 14,
  className = "",
  style,
}: FlutedGlassRefractionProps) {
  const fluteCount = Math.max(1, Math.round(flutes));
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !src) return undefined;

    const gl = canvas.getContext("webgl", { alpha: true, antialias: false, premultipliedAlpha: true });
    const program = gl ? createProgram(gl) : null;
    if (!gl || !program) return undefined;

    const positionLocation = gl.getAttribLocation(program, "aPosition");
    const resolutionLocation = gl.getUniformLocation(program, "uResolution");
    const imageSizeLocation = gl.getUniformLocation(program, "uImageSize");
    const flutesLocation = gl.getUniformLocation(program, "uFlutes");
    const buffer = gl.createBuffer();
    const texture = gl.createTexture();
    if (positionLocation < 0 || !resolutionLocation || !imageSizeLocation || !flutesLocation || !buffer || !texture) {
      gl.deleteProgram(program);
      return undefined;
    }

    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, 1);

    const image = new Image();
    image.decoding = "async";
    image.src = src;
    let frame = 0;
    let disposed = false;

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const ratio = Math.min(2, window.devicePixelRatio || 1);
      const width = Math.max(1, Math.round(rect.width * ratio));
      const height = Math.max(1, Math.round(rect.height * ratio));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      gl.viewport(0, 0, width, height);
    };

    const draw = () => {
      frame = 0;
      if (disposed || !image.complete || !image.naturalWidth) return;
      resize();
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.useProgram(program);
      gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
      gl.enableVertexAttribArray(positionLocation);
      gl.vertexAttribPointer(positionLocation, 2, gl.FLOAT, false, 0, 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
      gl.uniform1i(gl.getUniformLocation(program, "uImage"), 0);
      gl.uniform2f(resolutionLocation, canvas.width, canvas.height);
      gl.uniform2f(imageSizeLocation, image.naturalWidth, image.naturalHeight);
      gl.uniform1f(flutesLocation, fluteCount);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    };

    const requestDraw = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const observer = new ResizeObserver(requestDraw);
    observer.observe(canvas);
    image.onload = requestDraw;
    requestDraw();

    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      observer.disconnect();
      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteProgram(program);
    };
  }, [fluteCount, src]);

  return (
    <div
      className={`relative isolate overflow-hidden rounded-[2rem] bg-transparent ${className}`}
      style={style}
      aria-label={alt || undefined}
    >
      <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true" />

      {children ? <div className="relative z-10 h-full w-full">{children}</div> : null}
    </div>
  );
}
