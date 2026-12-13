import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { BeaconLogo } from "./BeaconLogo";

interface PwaLaunchSplashProps {
  bootstrapping: boolean;
  siteName?: string;
  dark: boolean;
}

/**
 * 开屏视频精确播控参数：
 * 如需替换为你自己的开屏视频，直接替换 web/public/splash.mp4 与 splash-poster.jpg 即可。
 */
const SPLASH_VIDEO_CONFIG = {
  src: "/splash.mp4",
  poster: "/splash-poster.jpg",
  /** 降级为纯 CSS 动效时的最短展示时长 (ms) */
  fallbackMinMs: 720,
  /** 视频未能及时起播时的自动降级判定阈值 (ms)，避免 iOS 低电量模式卡死或弱网误降级 */
  autoplayTimeoutMs: 1500,
  /** 网络极慢时的最大等待兜底时间 (ms) */
  maxWaitMs: 4500,
  /** 退场缩放淡出动画时长 (ms) */
  exitMs: 380,
  /** 允许手动点击「跳过」的起始时间 (ms) */
  skipRevealMs: 350,
  /** 网页端每个标签页会话仅播一次，避免刷新打扰 */
  sessionKey: "beacon_launch_splash_shown",
} as const;

function isStandalonePwa(): boolean {
  if (typeof window === "undefined") return false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return (
    nav.standalone === true ||
    window.matchMedia("(display-mode: standalone)").matches ||
    window.matchMedia("(display-mode: fullscreen)").matches
  );
}

const WEB_LAUNCH_SPLASH_OPT_IN_KEY = "beacon_web_launch_splash";

function shouldShowLaunchSplash(): boolean {
  if (typeof window === "undefined") return false;
  // iPhone / 桌面独立安装态 PWA：每次冷启动展示开屏动画
  if (isStandalonePwa()) return true;
  // 普通浏览器标签页默认直出界面（缩短首屏 TTI 700–1500ms），仅在用户手动开启开关时展示一次
  try {
    if (window.localStorage.getItem(WEB_LAUNCH_SPLASH_OPT_IN_KEY) !== "1") {
      return false;
    }
    if (window.sessionStorage.getItem(SPLASH_VIDEO_CONFIG.sessionKey) === "1") {
      return false;
    }
    window.sessionStorage.setItem(SPLASH_VIDEO_CONFIG.sessionKey, "1");
    return true;
  } catch {
    return false;
  }
}

/**
 * iPhone 主屏幕 PWA + 桌面/移动网页端通用的视频开屏控制器：
 * - 零阻塞并行加载：与 App 内的 useControlPlane() 同步执行首屏数据拉取
 * - 首帧防黑屏：poster 封面 + 纯 CSS 启动壳垫底，确认视频首帧进入播放态后平滑淡入
 * - 低电量模式自动降级：捕获 video.play() 拦截或超时后静默切换为 LiquidGlass CSS 动效
 * - 响应式自适应：视频内已直接渲染彩虹 Beacon 标志，object-cover 兼容 iPhone 竖屏与桌面端宽屏
 */
export function PwaLaunchSplash({
  bootstrapping,
  siteName,
  dark,
}: PwaLaunchSplashProps) {
  const [phase, setPhase] = useState<"active" | "exiting" | "done">(() =>
    shouldShowLaunchSplash() ? "active" : "done",
  );
  const [reducedMotion] = useState<boolean>(() =>
    typeof window !== "undefined"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false,
  );
  const [videoPlaying, setVideoPlaying] = useState(false);
  const [videoEnded, setVideoEnded] = useState(false);
  const [videoFailed, setVideoFailed] = useState(false);
  const [videoProgress, setVideoProgress] = useState(0);
  const [fallbackElapsed, setFallbackElapsed] = useState(false);
  const [canSkip, setCanSkip] = useState(false);
  const [timedOut, setTimedOut] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const exitTimerRef = useRef<number | null>(null);

  const triggerExit = useCallback(() => {
    setPhase((prev) => {
      if (prev !== "active") return prev;
      return "exiting";
    });
  }, []);

  // 立即接管并移除 index.html 纯 CSS 预挂载壳，避免双层叠影
  useLayoutEffect(() => {
    const preSplash = document.getElementById("beacon-pwa-splash");
    if (preSplash) {
      preSplash.remove();
    }
  }, []);

  // 退出阶段计时器：平滑缩放淡出后卸载 DOM
  useEffect(() => {
    if (phase !== "exiting") return;
    exitTimerRef.current = window.setTimeout(
      () => setPhase("done"),
      reducedMotion ? 120 : SPLASH_VIDEO_CONFIG.exitMs,
    );
    return () => {
      if (exitTimerRef.current !== null) {
        window.clearTimeout(exitTimerRef.current);
      }
    };
  }, [phase, reducedMotion]);

  // 精确播控：主动触发静音内联播放 + 低电量拦截降级 + 超时兜底 + 跳过控制
  useEffect(() => {
    if (phase !== "active") return;

    const skipTimer = window.setTimeout(
      () => setCanSkip(true),
      SPLASH_VIDEO_CONFIG.skipRevealMs,
    );
    const maxTimer = window.setTimeout(
      () => setTimedOut(true),
      SPLASH_VIDEO_CONFIG.maxWaitMs,
    );
    const fallbackMinTimer = window.setTimeout(
      () => setFallbackElapsed(true),
      reducedMotion ? 180 : SPLASH_VIDEO_CONFIG.fallbackMinMs,
    );

    let autoplayGuardTimer: number | null = null;

    if (reducedMotion) {
      setVideoFailed(true);
    } else {
      const video = videoRef.current;
      if (video) {
        video.muted = true;
        video.playsInline = true;
        video.defaultMuted = true;
        const playPromise = video.play();
        if (playPromise && typeof playPromise.catch === "function") {
          playPromise.catch(() => {
            setVideoFailed(true);
          });
        }
      }
      autoplayGuardTimer = window.setTimeout(() => {
        const v = videoRef.current;
        if (!v || v.paused || v.readyState < 2) {
          setVideoFailed(true);
        }
      }, SPLASH_VIDEO_CONFIG.autoplayTimeoutMs);
    }

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" || e.key === " " || e.key === "Enter") {
        e.preventDefault();
        triggerExit();
      }
    };
    window.addEventListener("keydown", onKeyDown);

    return () => {
      window.clearTimeout(skipTimer);
      window.clearTimeout(maxTimer);
      window.clearTimeout(fallbackMinTimer);
      if (autoplayGuardTimer !== null) window.clearTimeout(autoplayGuardTimer);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [phase, reducedMotion, triggerExit]);

  // 精确同步退出时机：视频完整播完（或降级动效达标）且首屏数据已就绪
  useEffect(() => {
    if (phase !== "active") return;
    const visualDone = videoFailed ? fallbackElapsed : videoEnded;
    const readyToEnter = (visualDone && !bootstrapping) || timedOut;
    if (readyToEnter) {
      triggerExit();
    }
  }, [phase, videoFailed, fallbackElapsed, videoEnded, bootstrapping, timedOut, triggerExit]);

  if (phase === "done") return null;

  const exiting = phase === "exiting";
  const dataReady = !bootstrapping || timedOut;
  const displayPct = videoFailed
    ? dataReady
      ? 100
      : 68
    : Math.min(100, Math.max(12, Math.round(videoProgress * 100)));

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="正在启动 Beacon"
      className="fixed inset-0 z-[100] flex flex-col items-center justify-center overflow-hidden px-6 pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] transition-all duration-[380ms] ease-[cubic-bezier(0.16,1,0.3,1)]"
      style={{
        opacity: exiting ? 0 : 1,
        transform: exiting ? "scale(1.05)" : "scale(1)",
        filter: exiting ? "blur(8px)" : "blur(0px)",
        pointerEvents: exiting ? "none" : "auto",
        backgroundColor: dark ? "#0b0e18" : "#f6f8ff",
        backgroundImage: dark
          ? "radial-gradient(56% 46% at 14% 16%, rgba(244, 114, 182, 0.22), transparent 64%), radial-gradient(54% 46% at 86% 18%, rgba(56, 189, 248, 0.22), transparent 64%), radial-gradient(60% 48% at 50% 88%, rgba(129, 140, 248, 0.22), transparent 68%)"
          : "radial-gradient(56% 46% at 14% 16%, rgba(254, 202, 202, 0.42), transparent 64%), radial-gradient(54% 46% at 86% 18%, rgba(186, 230, 253, 0.44), transparent 64%), radial-gradient(60% 48% at 50% 88%, rgba(233, 213, 255, 0.42), transparent 68%)",
      }}
    >
      {/* 自适应视频舞台：居中保持 1:1 原生比例并做边缘径向羽化，无缝融入全屏柔光底色，避免宽屏过度放大裁切 */}
      {!videoFailed && !reducedMotion && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden">
          <video
            ref={videoRef}
            src={SPLASH_VIDEO_CONFIG.src}
            poster={SPLASH_VIDEO_CONFIG.poster}
            muted
            playsInline
            autoPlay
            preload="auto"
            disablePictureInPicture
            disableRemotePlayback
            onLoadedData={() => setVideoPlaying(true)}
            onPlaying={() => setVideoPlaying(true)}
            onTimeUpdate={(e) => {
              const v = e.currentTarget;
              if (v.duration > 0 && Number.isFinite(v.duration)) {
                setVideoProgress(v.currentTime / v.duration);
              }
            }}
            onEnded={() => {
              setVideoProgress(1);
              setVideoEnded(true);
            }}
            onError={() => setVideoFailed(true)}
            className={`h-[min(92vmin,720px)] w-[min(92vmin,720px)] object-contain transition-opacity duration-300 ${
              videoPlaying ? "opacity-100" : "opacity-0"
            } ${dark ? "brightness-[0.45] contrast-[1.18] saturate-[1.45]" : ""}`}
            style={{
              maskImage: "radial-gradient(circle, black 50%, transparent 72%)",
              WebkitMaskImage: "radial-gradient(circle, black 50%, transparent 72%)",
            }}
          />
          {dark && <div className="absolute inset-0 bg-[#0b0e18]/25" />}
        </div>
      )}

      {/* 右上角轻触跳过按钮（网页端 & 移动端均支持） */}
      {canSkip && !exiting && (
        <button
          type="button"
          onClick={triggerExit}
          className="absolute top-[max(1rem,env(safe-area-inset-top))] right-4 z-20 rounded-full border px-3 py-1 text-xs font-medium backdrop-blur-md transition-opacity hover:opacity-100 sm:right-6"
          style={{
            backgroundColor: dark
              ? "rgba(24, 30, 50, 0.55)"
              : "rgba(255, 255, 255, 0.65)",
            borderColor: dark
              ? "rgba(255, 255, 255, 0.16)"
              : "rgba(255, 255, 255, 0.85)",
            color: dark ? "#e2e8f0" : "#334155",
          }}
        >
          跳过
        </button>
      )}

      {/* 降级模式（iOS 低电量拦截 / 减弱动态效果）：无白边彩虹标志直接悬浮于柔光光晕之上 */}
      {videoFailed || reducedMotion ? (
        <div className="relative z-10 flex flex-col items-center gap-5">
          <div className="relative flex items-center justify-center">
            <span
              aria-hidden="true"
              className="pointer-events-none absolute -inset-6 rounded-full opacity-55 blur-2xl transition-transform duration-700"
              style={{
                background:
                  "linear-gradient(135deg, rgba(248,113,113,0.45), rgba(251,191,36,0.35), rgba(52,211,153,0.4), rgba(56,189,248,0.45), rgba(129,140,248,0.5))",
                transform: dataReady ? "scale(1.12)" : "scale(0.96)",
              }}
            />
            <BeaconLogo
              className={`relative size-18 drop-shadow-sm transition-transform duration-500 ${
                dataReady ? "scale-105" : "scale-100"
              }`}
            />
          </div>

          <div className="flex flex-col items-center gap-2 text-center">
            <div
              className="text-xl font-semibold tracking-tight"
              style={{ color: dark ? "#f4f6ff" : "#141926" }}
            >
              {siteName || "Beacon 观测台"}
            </div>

            <div
              className="h-1 w-32 overflow-hidden rounded-full"
              style={{
                backgroundColor: dark
                  ? "rgba(255, 255, 255, 0.14)"
                  : "rgba(99, 102, 241, 0.16)",
              }}
            >
              <div
                className="h-full rounded-full transition-all duration-150 ease-out"
                style={{
                  width: `${displayPct}%`,
                  background:
                    "linear-gradient(90deg, #ff5e62 0%, #f59e0b 26%, #10b981 50%, #0ea5e9 75%, #6366f1 100%)",
                }}
              />
            </div>

            <div
              className="flex items-center gap-1.5 text-xs font-medium"
              style={{ color: dark ? "#cbd5e1" : "#475569" }}
            >
              <span
                className={`size-1.5 rounded-full ${
                  dataReady ? "bg-emerald-500" : "animate-pulse bg-indigo-500"
                }`}
              />
              <span>{dataReady ? "实时遥测已就绪" : "正在同步节点与实时遥测…"}</span>
            </div>
          </div>
        </div>
      ) : (
        /* 视频播放模式：中央由视频直接呈现彩虹 Beacon 标志与棱镜光效，下方浮显站点名与实时同步进度 */
        <div className="pointer-events-none absolute inset-x-0 bottom-[max(3.5rem,calc(env(safe-area-inset-bottom)+2.5rem))] z-10 flex flex-col items-center gap-2.5 px-6 text-center sm:bottom-14">
          <div
            className="text-xl font-semibold tracking-tight drop-shadow-xs"
            style={{ color: dark ? "#f4f6ff" : "#141926" }}
          >
            {siteName || "Beacon 观测台"}
          </div>

          <div
            className="h-1 w-36 overflow-hidden rounded-full"
            style={{
              backgroundColor: dark
                ? "rgba(255, 255, 255, 0.16)"
                : "rgba(99, 102, 241, 0.18)",
            }}
          >
            <div
              className="h-full rounded-full transition-all duration-150 ease-out"
              style={{
                width: `${displayPct}%`,
                background:
                  "linear-gradient(90deg, #ff5e62 0%, #f59e0b 26%, #10b981 50%, #0ea5e9 75%, #6366f1 100%)",
              }}
            />
          </div>

          <div
            className="flex items-center gap-1.5 text-xs font-medium"
            style={{ color: dark ? "#cbd5e1" : "#475569" }}
          >
            <span
              className={`size-1.5 rounded-full ${
                dataReady ? "bg-emerald-500" : "animate-pulse bg-indigo-500"
              }`}
            />
            <span>{dataReady ? "实时遥测已就绪" : "正在同步节点与实时遥测…"}</span>
          </div>
        </div>
      )}
    </div>
  );
}
