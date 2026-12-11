"use client";

import { useEffect, useRef } from "react";

interface GradientBlurProps {
  radius?: number;
  opacityDecay?: number;
  backgroundColor?: string;
  color?: [number, number, number];
  colorGenerator?: () => [number, number, number];
}

export function GradientBlur({
  radius = 96,
  opacityDecay = 0.025,
  backgroundColor = "transparent",
  color = [224, 145, 50],
  colorGenerator,
}: GradientBlurProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mouseRef = useRef({ x: -9999, y: -9999, hasMoved: false });
  const circsRef = useRef<
    Array<{
      col: [number, number, number];
      x: number;
      y: number;
      grdblur: CanvasGradient;
      alpha: number;
    }>
  >([]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const defaultColorGenerator = (): [number, number, number] => [
      Math.floor(Math.random() * 130 + 10),
      Math.floor(0.5 * Math.random() * 50),
      Math.floor(0.5 * Math.random() * 255),
    ];

    const getColor = (): [number, number, number] =>
      color ?? colorGenerator?.() ?? defaultColorGenerator();

    const resizeCanvas = () => {
      canvas.width = window.innerWidth;
      canvas.height = window.innerHeight;
      if (!mouseRef.current.hasMoved) {
        mouseRef.current.x = canvas.width / 2;
        mouseRef.current.y = canvas.height * 0.45;
      }
    };
    resizeCanvas();

    const reducedMotion = window.matchMedia(
      "(prefers-reduced-motion: reduce)"
    ).matches;

    if (reducedMotion) {
      const col = getColor();
      const grd = ctx.createRadialGradient(
        canvas.width / 2,
        canvas.height * 0.45,
        0,
        canvas.width / 2,
        canvas.height * 0.45,
        radius * 2
      );
      grd.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},0.35)`);
      grd.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);
      ctx.fillStyle = grd;
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      window.addEventListener("resize", resizeCanvas);
      return () => window.removeEventListener("resize", resizeCanvas);
    }

    let rafId = 0;

    const draw = () => {
      if (!document.hidden) {
        ctx.globalCompositeOperation = "source-over";
        if (backgroundColor === "transparent") {
          ctx.clearRect(0, 0, canvas.width, canvas.height);
        } else {
          ctx.fillStyle = backgroundColor;
          ctx.fillRect(0, 0, canvas.width, canvas.height);
        }

        ctx.globalCompositeOperation = "lighter";

        const col = getColor();
        const grdblur = ctx.createRadialGradient(
          mouseRef.current.x,
          mouseRef.current.y,
          0,
          mouseRef.current.x,
          mouseRef.current.y,
          radius
        );
        grdblur.addColorStop(0, `rgba(${col[0]},${col[1]},${col[2]},0.45)`);
        grdblur.addColorStop(0.2, `rgba(${col[0]},${col[1]},${col[2]},0.28)`);
        grdblur.addColorStop(0.5, `rgba(${col[0]},${col[1]},${col[2]},0.12)`);
        grdblur.addColorStop(1, `rgba(${col[0]},${col[1]},${col[2]},0)`);

        circsRef.current.push({
          col,
          x: mouseRef.current.x,
          y: mouseRef.current.y,
          grdblur,
          alpha: 1,
        });

        const toRemove: number[] = [];
        for (let i = 0; i < circsRef.current.length; i++) {
          const circ = circsRef.current[i];
          if (!circ) continue;

          ctx.beginPath();
          ctx.fillStyle = circ.grdblur;
          ctx.globalAlpha = circ.alpha;
          ctx.arc(circ.x, circ.y, radius, 0, Math.PI * 2);
          ctx.fill();

          circ.alpha -= opacityDecay;
          if (circ.alpha <= 0) toRemove.push(i);
        }

        for (let i = toRemove.length - 1; i >= 0; i--) {
          const idx = toRemove[i];
          if (idx !== undefined) {
            circsRef.current.splice(idx, 1);
          }
        }

        ctx.globalAlpha = 1;
      }

      rafId = requestAnimationFrame(draw);
    };

    const handleMouseMove = (e: MouseEvent) => {
      mouseRef.current.hasMoved = true;
      mouseRef.current.x = e.clientX;
      mouseRef.current.y = e.clientY;
    };

    const handleTouchMove = (e: TouchEvent) => {
      const touch = e.touches[0];
      if (!touch) return;
      mouseRef.current.hasMoved = true;
      mouseRef.current.x = touch.clientX;
      mouseRef.current.y = touch.clientY;
    };

    window.addEventListener("mousemove", handleMouseMove, { passive: true });
    window.addEventListener("touchmove", handleTouchMove, { passive: true });
    window.addEventListener("resize", resizeCanvas);

    rafId = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("mousemove", handleMouseMove);
      window.removeEventListener("touchmove", handleTouchMove);
      window.removeEventListener("resize", resizeCanvas);
    };
  }, [radius, opacityDecay, backgroundColor, color, colorGenerator]);

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0 overflow-hidden"
    >
      <canvas
        ref={canvasRef}
        className="absolute inset-0 h-full w-full"
        style={{ background: "transparent" }}
      />
    </div>
  );
}
