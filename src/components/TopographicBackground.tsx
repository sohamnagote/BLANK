"use client";

import { useEffect, useRef } from "react";

interface TopographicBackgroundProps {
  progress: number;
  rippleTrigger: number;
}

const VERT_SHADER = `
attribute vec2 a_pos;
void main() {
  gl_Position = vec4(a_pos, 0.0, 1.0);
}
`;

// Seamless 48s periodic topographic contour + warm amber under-light + faint film grain.
const FRAG_SHADER = `
precision highp float;

uniform vec2 u_res;
uniform float u_time;
uniform vec2 u_mouse;
uniform vec2 u_rippleOrigin;
uniform float u_rippleAge;
uniform float u_progress;

const float PI = 3.14159265359;
const float LOOP_SEC = 48.0;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float valueNoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += amp * valueNoise(p);
    p = rot * p * 2.02;
    amp *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = gl_FragCoord.xy / u_res.xy;
  float aspect = u_res.x / max(u_res.y, 1.0);
  vec2 p = (uv - 0.5) * vec2(aspect, 1.0);

  // Periodic loop phase in [0, 2*PI) over 48 seconds -> zero seam
  float theta = 2.0 * PI * fract(u_time / LOOP_SEC);
  vec2 driftA = vec2(cos(theta), sin(theta)) * 0.42;
  vec2 driftB = vec2(cos(-theta), sin(-theta)) * 0.24;

  // Subtle contour bending near cursor
  vec2 mouseP = (u_mouse - 0.5) * vec2(aspect, 1.0);
  vec2 toMouse = p - mouseP;
  float mouseDist = length(toMouse);
  float mousePush = exp(-mouseDist * mouseDist * 14.0) * 0.085;
  vec2 warpedP = p + normalize(toMouse + 1e-4) * mousePush;

  // Link-paste ripple
  vec2 ripP = (u_rippleOrigin - 0.5) * vec2(aspect, 1.0);
  float ripDist = length(p - ripP);
  float ripWave = 0.0;
  if (u_rippleAge >= 0.0 && u_rippleAge < 3.2) {
    float waveFront = ripDist - u_rippleAge * 0.55;
    float envelope = exp(-waveFront * waveFront * 42.0) * exp(-u_rippleAge * 1.15);
    ripWave = sin(waveFront * 36.0) * envelope * 0.06;
  }

  float elev = fbm(warpedP * 2.35 + driftA) + 0.35 * fbm(warpedP * 4.4 + driftB) + ripWave;

  // Thin topographic contour lines, strictly under 10% opacity
  float levels = 13.0;
  float scaled = elev * levels;
  float distToLine = abs(fract(scaled - 0.5) - 0.5) / max(abs(dFdx(scaled)) + abs(dFdy(scaled)), 0.0008);
  float contour = 1.0 - smoothstep(0.0, 1.35, distToLine);

  // Soft warm amber light moving beneath the contours, brightening with download progress
  vec2 lightCenter = vec2(cos(theta) * 0.24, sin(theta * 2.0) * 0.14);
  float lightDist = length(p - lightCenter);
  float baseGlow = exp(-lightDist * lightDist * 2.8);
  float glowStrength = mix(0.14, 0.32, clamp(u_progress, 0.0, 1.0));
  vec3 nearBlack = vec3(0.031, 0.031, 0.039);
  vec3 warmAmber = vec3(0.878, 0.569, 0.196);

  vec3 col = mix(nearBlack, warmAmber, baseGlow * glowStrength);

  // Contour line color: subtle warm-neutral tint, opacity strictly < 0.10 (max ~0.085)
  float lineOpacity = contour * mix(0.052, 0.085, baseGlow);
  vec3 lineColor = mix(vec3(0.82, 0.80, 0.76), warmAmber, baseGlow * 0.65);
  col = mix(col, lineColor, lineOpacity);

  // Faint film grain
  float grain = (hash21(gl_FragCoord.xy + vec2(fract(u_time) * 197.0, fract(u_time * 1.7) * 83.0)) - 0.5) * 0.018;
  col += grain;

  gl_FragColor = vec4(max(col, 0.0), 1.0);
}
`;

export function TopographicBackground({
  progress,
  rippleTrigger,
}: TopographicBackgroundProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const progressRef = useRef(0);
  const targetProgressRef = useRef(0);
  const mouseRef = useRef({ x: 0.5, y: 0.5 });
  const rippleRef = useRef({ x: 0.5, y: 0.45, startSec: -10 });
  const timeRef = useRef(0);

  useEffect(() => {
    targetProgressRef.current = progress;
  }, [progress]);

  useEffect(() => {
    if (rippleTrigger > 0) {
      rippleRef.current = {
        x: mouseRef.current.x,
        y: mouseRef.current.y,
        startSec: timeRef.current,
      };
    }
  }, [rippleTrigger]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const gl = canvas.getContext("webgl", {
      alpha: false,
      antialias: false,
      powerPreference: "low-power",
    });
    if (!gl) return;

    // Enable OES_standard_derivatives for crisp fwidth/dFdx contour lines in WebGL1
    gl.getExtension("OES_standard_derivatives");

    const compile = (type: number, src: string) => {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        gl.deleteShader(shader);
        return null;
      }
      return shader;
    };

    const vs = compile(gl.VERTEX_SHADER, VERT_SHADER);
    const fs = compile(gl.FRAGMENT_SHADER, FRAG_SHADER);
    if (!vs || !fs) return;

    const program = gl.createProgram();
    if (!program) return;
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;

    gl.useProgram(program);

    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]),
      gl.STATIC_DRAW
    );

    const posLoc = gl.getAttribLocation(program, "a_pos");
    gl.enableVertexAttribArray(posLoc);
    gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);

    const uRes = gl.getUniformLocation(program, "u_res");
    const uTime = gl.getUniformLocation(program, "u_time");
    const uMouse = gl.getUniformLocation(program, "u_mouse");
    const uRippleOrigin = gl.getUniformLocation(program, "u_rippleOrigin");
    const uRippleAge = gl.getUniformLocation(program, "u_rippleAge");
    const uProgress = gl.getUniformLocation(program, "u_progress");

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      const w = Math.max(1, Math.floor(window.innerWidth * dpr));
      const h = Math.max(1, Math.floor(window.innerHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      gl.viewport(0, 0, w, h);
    };

    resize();

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    const drawFrame = (sec: number) => {
      progressRef.current += (targetProgressRef.current - progressRef.current) * 0.06;
      const ripAge = sec - rippleRef.current.startSec;

      gl.uniform2f(uRes, canvas.width, canvas.height);
      gl.uniform1f(uTime, sec);
      gl.uniform2f(uMouse, mouseRef.current.x, mouseRef.current.y);
      gl.uniform2f(uRippleOrigin, rippleRef.current.x, rippleRef.current.y);
      gl.uniform1f(uRippleAge, ripAge >= 0 && ripAge < 3.5 ? ripAge : -1.0);
      gl.uniform1f(uProgress, progressRef.current);

      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };

    if (reducedMotion) {
      drawFrame(0);
      window.addEventListener("resize", () => {
        resize();
        drawFrame(0);
      });
      return;
    }

    const onPointerMove = (e: PointerEvent) => {
      mouseRef.current = {
        x: e.clientX / Math.max(window.innerWidth, 1),
        y: 1.0 - e.clientY / Math.max(window.innerHeight, 1),
      };
    };

    let rafId = 0;
    let lastPerf = performance.now();

    const tick = (now: number) => {
      if (!document.hidden) {
        const dt = Math.min(0.1, (now - lastPerf) / 1000);
        timeRef.current = (timeRef.current + dt) % 48.0;
        drawFrame(timeRef.current);
      }
      lastPerf = now;
      rafId = requestAnimationFrame(tick);
    };

    const onVisibilityChange = () => {
      lastPerf = performance.now();
    };

    window.addEventListener("resize", resize);
    window.addEventListener("pointermove", onPointerMove, { passive: true });
    document.addEventListener("visibilitychange", onVisibilityChange);
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("resize", resize);
      window.removeEventListener("pointermove", onPointerMove);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      gl.deleteProgram(program);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      gl.deleteBuffer(buf);
    };
  }, []);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 h-full w-full"
    />
  );
}
