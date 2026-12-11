"use client";

import { motion, useMotionValue, useSpring, useTransform } from "framer-motion";
import { useEffect, useSyncExternalStore, type ReactNode } from "react";

interface GlassSurfaceProps {
  children: ReactNode;
  className?: string;
  isDragOver?: boolean;
  pointerX?: number;
  pointerY?: number;
}

const subscribeNoop = () => () => {};

function getChromiumSnapshot(): boolean {
  if (typeof window === "undefined" || typeof CSS === "undefined") {
    return false;
  }
  return (
    "chrome" in window &&
    CSS.supports("backdrop-filter", "url(#blank-liquid-refract)")
  );
}

function getServerSnapshot(): boolean {
  return false;
}

// Self-contained SVG bevel displacement map for edge-only optical refraction in Chromium.
const DISPLACEMENT_MAP_SVG = encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" preserveAspectRatio="none">
    <defs>
      <linearGradient id="gx" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stop-color="rgb(255,128,128)"/>
        <stop offset="14%" stop-color="rgb(128,128,128)"/>
        <stop offset="86%" stop-color="rgb(128,128,128)"/>
        <stop offset="100%" stop-color="rgb(0,128,128)"/>
      </linearGradient>
      <linearGradient id="gy" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stop-color="rgb(128,255,128)"/>
        <stop offset="14%" stop-color="rgb(128,128,128)"/>
        <stop offset="86%" stop-color="rgb(128,128,128)"/>
        <stop offset="100%" stop-color="rgb(128,0,128)"/>
      </linearGradient>
    </defs>
    <rect width="200" height="200" fill="rgb(128,128,128)"/>
    <rect width="200" height="200" fill="url(#gx)" style="mix-blend-mode:screen" opacity="0.5"/>
    <rect width="200" height="200" fill="url(#gy)" style="mix-blend-mode:overlay" opacity="0.5"/>
  </svg>`
);

export function GlassSurface({
  children,
  className = "",
  isDragOver = false,
  pointerX = 0,
  pointerY = 0,
}: GlassSurfaceProps) {
  const chromiumRefract = useSyncExternalStore(
    subscribeNoop,
    getChromiumSnapshot,
    getServerSnapshot
  );

  const rawX = useMotionValue(0);
  const rawY = useMotionValue(0);

  useEffect(() => {
    rawX.set(pointerX);
    rawY.set(pointerY);
  }, [pointerX, pointerY, rawX, rawY]);

  const smoothX = useSpring(rawX, { stiffness: 380, damping: 34, mass: 0.7 });
  const smoothY = useSpring(rawY, { stiffness: 380, damping: 34, mass: 0.7 });
  const spotlightTransform = useTransform(
    [smoothX, smoothY],
    ([x, y]) => `translate3d(${Number(x) - 180}px, ${Number(y) - 180}px, 0)`
  );

  return (
    <motion.div
      layout
      animate={{
        scale: isDragOver ? 1.015 : 1,
      }}
      transition={{
        type: "spring",
        stiffness: 340,
        damping: 30,
        mass: 0.85,
      }}
      className={`glass-surface overflow-hidden rounded-[24px] ${className}`}
    >
      {/* Hidden SVG filter definition; only applied to the edge-masked layer on Chromium */}
      <svg
        aria-hidden="true"
        className="pointer-events-none absolute h-0 w-0 overflow-hidden"
      >
        <defs>
          <filter
            id="blank-liquid-refract"
            x="-5%"
            y="-5%"
            width="110%"
            height="110%"
            colorInterpolationFilters="sRGB"
          >
            <feImage
              href={`data:image/svg+xml,${DISPLACEMENT_MAP_SVG}`}
              x="0"
              y="0"
              width="100%"
              height="100%"
              preserveAspectRatio="none"
              result="refractMap"
            />
            <feDisplacementMap
              in="SourceGraphic"
              in2="refractMap"
              scale={18}
              xChannelSelector="R"
              yChannelSelector="G"
            />
          </filter>
        </defs>
      </svg>

      {/* Cursor-following highlight during drag-over (GPU transform + opacity only) */}
      <motion.div
        aria-hidden="true"
        className="pointer-events-none absolute left-0 top-0 h-[360px] w-[360px] rounded-full"
        style={{
          transform: spotlightTransform,
          background:
            "radial-gradient(circle, rgba(224,145,50,0.22) 0%, rgba(224,145,50,0.06) 45%, transparent 72%)",
        }}
        animate={{ opacity: isDragOver ? 1 : 0 }}
        transition={{ duration: 0.2 }}
      />

      {/* Edge-masked optical refraction layer (Chromium) */}
      <div
        aria-hidden="true"
        className="glass-refract-edge"
        data-chromium-refract={chromiumRefract ? "true" : "false"}
      />

      {/* 1px specular catchlight border */}
      <div aria-hidden="true" className="glass-specular-rim" />

      <div className="relative z-10">{children}</div>
    </motion.div>
  );
}
