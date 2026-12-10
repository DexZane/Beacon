import * as React from "react";

interface RippleWave {
  id: number;
  x: number;
  y: number;
  size: number;
}

function shouldRenderM3Ripple(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") {
    return false;
  }
  if (document.documentElement.dataset.design === "apple") {
    return false;
  }
  if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
    return false;
  }
  return true;
}

/**
 * 轻量 Material 3 水波纹交互原语（零外部依赖）。
 * 仅在 Material 主题且未开启减少动态效果时触发，在 Apple Spatial Glass 模式下完全静默。
 */
export function useM3Ripple() {
  const [waves, setWaves] = React.useState<RippleWave[]>([]);
  const nextIdRef = React.useRef(1);
  const timersRef = React.useRef<number[]>([]);

  React.useEffect(() => {
    return () => {
      for (const timer of timersRef.current) {
        window.clearTimeout(timer);
      }
      timersRef.current = [];
    };
  }, []);

  const triggerRipple = React.useCallback((e: React.PointerEvent<HTMLElement>) => {
    if (!shouldRenderM3Ripple()) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    const target = e.currentTarget;
    const rect = target.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;

    const x = e.clientX - rect.left;
    const y = e.clientY - rect.top;
    const dx = Math.max(x, rect.width - x);
    const dy = Math.max(y, rect.height - y);
    const size = Math.hypot(dx, dy) * 2;
    const id = nextIdRef.current++;

    setWaves((prev) => [...prev.slice(-3), { id, x, y, size }]);
    const timer = window.setTimeout(() => {
      setWaves((prev) => prev.filter((w) => w.id !== id));
      timersRef.current = timersRef.current.filter((t) => t !== timer);
    }, 520);
    timersRef.current.push(timer);
  }, []);

  return { waves, triggerRipple };
}

export function M3RippleLayer({ waves }: { waves: RippleWave[] }) {
  if (waves.length === 0) return null;
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden rounded-[inherit]"
    >
      {waves.map((wave) => (
        <span
          key={wave.id}
          className="m3-ripple-wave"
          style={{
            left: wave.x,
            top: wave.y,
            width: wave.size,
            height: wave.size,
          }}
        />
      ))}
    </span>
  );
}
