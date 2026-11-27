import React, { useState, useEffect, useRef, useCallback } from "react";
import { 
  X, 
  Monitor, 
  Camera,
  Pause, 
  Play, 
  Square, 
  Sparkles, 
  AlertCircle,
  Activity,
  Scan,
  UserCheck
} from "lucide-react";
import { useMiraStore, DetectedUiElementItem } from "../../store/useMiraStore";
import { liveSessionInstance } from "../../lib/LiveSession";

interface ScreenShareWidgetProps {
  onClose: () => void;
  startScreenShare: () => Promise<void>;
  stopScreenShare: () => void;
  videoStream: MediaStream | null;
}

export default function ScreenShareWidget({ 
  onClose, 
  startScreenShare, 
  stopScreenShare, 
  videoStream 
}: ScreenShareWidgetProps) {
  const { 
    isScreenSharing, 
    isScreenSharingPaused, 
    setScreenSharingPaused,
    screenContext,
    visionAnalysis,
    setVisionAnalysis,
    cameraActive,
    setCameraActive,
    cameraPresenceEnabled,
    setCameraPresenceEnabled
  } = useMiraStore();

  const [visionMode, setVisionMode] = useState<"screen" | "camera">(cameraActive ? "camera" : "screen");
  const [errorText, setErrorText] = useState<string | null>(null);
  const [successPing, setSuccessPing] = useState<boolean>(false);
  const [clickCoords, setClickCoords] = useState<{ x: number; y: number } | null>(null);
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [selectedElement, setSelectedElement] = useState<DetectedUiElementItem | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const cameraStreamRef = useRef<MediaStream | null>(null);

  const stopCamera = useCallback(() => {
    if (cameraStreamRef.current) {
      cameraStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      cameraStreamRef.current = null;
    }
    setCameraActive(false);
  }, [setCameraActive]);

  // Clean up camera if widget unmounts
  useEffect(() => {
    return () => {
      stopCamera();
    };
  }, [stopCamera]);

  // Sync active stream with the visual preview element
  useEffect(() => {
    const activeStream = visionMode === "camera" ? cameraStreamRef.current : videoStream;
    if (videoRef.current && activeStream) {
      videoRef.current.srcObject = activeStream;
      videoRef.current.onloadedmetadata = () => {
        videoRef.current?.play().catch(e => console.warn("Widget video play error:", e));
      };
    } else if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, [videoStream, visionMode, cameraActive]);

  // Launch screen media share prompt
  const handleStartSharing = async () => {
    setErrorText(null);
    try {
      await startScreenShare();
      setSuccessPing(true);
      setTimeout(() => setSuccessPing(false), 1200);
    } catch (err: any) {
      setErrorText(err.message || "Failed to start sharing capture.");
    }
  };

  // Explicit user opt-in Camera activation (never silent)
  const handleStartCamera = async () => {
    setErrorText(null);
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error("Webcam API is unavailable in this browser.");
      }
      const camStream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false
      });
      cameraStreamRef.current = camStream;
      const track = camStream.getVideoTracks()[0];
      if (track) {
        track.onended = () => stopCamera();
      }
      setCameraActive(true);
      if (videoRef.current) {
        videoRef.current.srcObject = camStream;
        videoRef.current.play().catch(() => {});
      }
    } catch (err: any) {
      setErrorText(err?.message || "Camera access denied or unavailable.");
      stopCamera();
    }
  };

  const handleModeSwitch = (mode: "screen" | "camera") => {
    setErrorText(null);
    setSelectedElement(null);
    if (mode === "screen" && cameraActive) {
      stopCamera();
    }
    setVisionMode(mode);
  };

  const hasActiveFeed =
    visionMode === "camera"
      ? cameraActive
      : isScreenSharing && !isScreenSharingPaused;

  const handleAnalyzeFrame = useCallback(async () => {
    if (!videoRef.current || !hasActiveFeed) return;
    const video = videoRef.current;
    if (video.readyState < 2) {
      setErrorText("Video stream is still warming up. Try again in a moment.");
      return;
    }

    setIsAnalyzing(true);
    setErrorText(null);
    setSelectedElement(null);

    try {
      const canvas = document.createElement("canvas");
      const maxWidth = 1024;
      let width = video.videoWidth || 1280;
      let height = video.videoHeight || 720;
      if (width > maxWidth) {
        const scale = maxWidth / width;
        width = maxWidth;
        height = Math.round(height * scale);
      }
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas context unavailable.");
      ctx.drawImage(video, 0, 0, width, height);
      const imageDataUrl = canvas.toDataURL("image/jpeg", 0.72);

      const res = await fetch("/api/vision/analyze", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          imageDataUrl,
          mode: visionMode,
          prompt:
            visionMode === "camera" && cameraPresenceEnabled
              ? "Analyze the camera frame, objects, and confirm whether user presence is detected."
              : undefined
        })
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Vision analysis failed.");
      }
      setVisionAnalysis(data);
    } catch (err: any) {
      setErrorText(err?.message || "Failed to analyze visual frame.");
    } finally {
      setIsAnalyzing(false);
    }
  }, [hasActiveFeed, visionMode, cameraPresenceEnabled, setVisionAnalysis]);

  // Optional presence check when explicitly enabled and camera is live
  useEffect(() => {
    if (visionMode !== "camera" || !cameraActive || !cameraPresenceEnabled) return;
    const timer = setInterval(() => {
      if (!isAnalyzing) {
        handleAnalyzeFrame();
      }
    }, 15000);
    return () => clearInterval(timer);
  }, [visionMode, cameraActive, cameraPresenceEnabled, isAnalyzing, handleAnalyzeFrame]);

  // Click on the active video container triggers focus-based analysis coordinate ripples
  const handlePreviewClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!hasActiveFeed) return;
    
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.round(((e.clientX - rect.left) / rect.width) * 100);
    const y = Math.round(((e.clientY - rect.top) / rect.height) * 100);
    
    if (visionMode === "screen") {
      liveSessionInstance.sendScreenClick(x, y);
    }

    setClickCoords({ x, y });
    setTimeout(() => {
      setClickCoords(null);
    }, 2800);
  };

  return (
    <div id="mira-screen-widget" className="bg-[#0c0d16]/95 border border-white/10 backdrop-blur-[30px] rounded-3xl p-5 w-[390px] sm:w-[440px] shadow-2xl relative text-white max-h-[88vh] overflow-y-auto custom-scrollbar">
      <button 
        onClick={() => {
          stopCamera();
          onClose();
        }} 
        className="absolute top-3.5 right-3.5 text-zinc-400 hover:text-white transition-colors cursor-pointer"
        aria-label="Close Screen Sharing panel"
      >
        <X className="w-5 h-5" />
      </button>

      <div className="mb-3 pr-6">
        <h3 className="text-sm font-semibold tracking-wide text-indigo-300 font-mono lowercase">aria.multimodal_vision</h3>
        <p className="text-xs text-indigo-200/50 mt-0.5">screen UI locator & opt-in camera analytics</p>
      </div>

      {/* Screen vs Camera Mode Toggle */}
      <div className="flex gap-1.5 p-1 bg-white/5 border border-white/10 rounded-xl mb-3 text-[11px] font-mono">
        <button
          onClick={() => handleModeSwitch("screen")}
          className={`flex-1 py-1.5 px-2 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
            visionMode === "screen"
              ? "bg-indigo-600 text-white shadow"
              : "text-zinc-400 hover:text-white"
          }`}
        >
          <Monitor className="w-3.5 h-3.5" />
          <span>Screen Vision</span>
        </button>
        <button
          onClick={() => handleModeSwitch("camera")}
          className={`flex-1 py-1.5 px-2 rounded-lg flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
            visionMode === "camera"
              ? "bg-indigo-600 text-white shadow"
              : "text-zinc-400 hover:text-white"
          }`}
        >
          <Camera className="w-3.5 h-3.5" />
          <span>Camera Vision</span>
        </button>
      </div>

      {errorText && (
        <div className="mb-3 p-3 bg-rose-500/10 border border-rose-500/20 text-rose-300 rounded-2xl flex items-start gap-2 text-xs">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{errorText}</span>
        </div>
      )}

      {/* Interactive frame viewer stage + UI Element Locator overlay */}
      <div 
        onClick={handlePreviewClick}
        className={`relative aspect-video w-full rounded-2xl bg-black/60 border border-white/5 overflow-hidden flex flex-col items-center justify-center mb-3 shadow-inner group ${hasActiveFeed ? "cursor-crosshair" : "cursor-default"}`}
      >
        <video 
          ref={videoRef} 
          muted 
          playsInline 
          className={`w-full h-full object-cover transition-opacity duration-300 ${hasActiveFeed ? "opacity-100" : "opacity-30"}`} 
        />

        {/* Empty State */}
        {!hasActiveFeed && !(visionMode === "screen" && isScreenSharing && isScreenSharingPaused) && (
          <div className="absolute inset-0 flex flex-col items-center justify-center p-4 text-center">
            <div className="p-3 rounded-full bg-white/5 border border-white/10 mb-2">
              {visionMode === "camera" ? (
                <Camera className="w-6 h-6 text-zinc-400" />
              ) : (
                <Monitor className="w-6 h-6 text-zinc-400" />
              )}
            </div>
            <p className="text-xs font-semibold text-zinc-300">
              {visionMode === "camera" ? "Camera Feed Inactive" : "Screen Share Stopped"}
            </p>
            <p className="text-[10px] text-zinc-500 mt-1 max-w-[230px]">
              {visionMode === "camera"
                ? "Click Start Camera below when ready. Camera never turns on automatically."
                : "Allow access to capture your display or tab for real-time analysis."}
            </p>
          </div>
        )}

        {visionMode === "screen" && isScreenSharing && isScreenSharingPaused && (
          <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/40 backdrop-blur-sm">
            <div className="p-2.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-300 mb-1.5 animate-pulse">
              <Pause className="w-5 h-5" />
            </div>
            <p className="text-xs font-medium text-amber-200">Transmission Paused</p>
          </div>
        )}

        {/* Prominent Live Indicator */}
        {visionMode === "screen" && isScreenSharing && !isScreenSharingPaused && (
          <div className="absolute top-2 left-2 flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-500/30 text-emerald-300 backdrop-blur-md z-10">
            <Activity className={`w-3.5 h-3.5 ${successPing ? "animate-ping" : ""}`} />
            <span className="text-[9px] font-mono tracking-widest font-bold">SCREEN LIVE</span>
          </div>
        )}

        {visionMode === "camera" && cameraActive && (
          <div className="absolute top-2 left-2 flex items-center gap-1.5 px-2.5 py-0.5 rounded-md bg-rose-500/30 border border-rose-400/50 text-rose-100 backdrop-blur-md z-10">
            <span className="w-2 h-2 rounded-full bg-rose-400 animate-pulse" />
            <span className="text-[9px] font-mono tracking-widest font-bold">CAMERA LIVE</span>
          </div>
        )}

        {/* UI Element Locator Bounding Boxes */}
        {hasActiveFeed &&
          visionAnalysis?.mode === visionMode &&
          visionAnalysis.uiElements?.map((el, idx) => {
            const isSel = selectedElement?.label === el.label;
            return (
              <button
                key={`${el.label}-${idx}`}
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  setSelectedElement(el);
                  const cx = Math.round(el.xPercent + el.widthPercent / 2);
                  const cy = Math.round(el.yPercent + el.heightPercent / 2);
                  if (visionMode === "screen") {
                    liveSessionInstance.sendScreenClick(cx, cy);
                  }
                }}
                style={{
                  left: `${el.xPercent}%`,
                  top: `${el.yPercent}%`,
                  width: `${Math.max(4, el.widthPercent)}%`,
                  height: `${Math.max(4, el.heightPercent)}%`
                }}
                className={`absolute border-2 rounded transition-all cursor-pointer z-20 ${
                  isSel
                    ? "border-amber-400 bg-amber-400/20 shadow-[0_0_12px_rgba(251,191,36,0.6)]"
                    : "border-indigo-400/80 bg-indigo-500/10 hover:bg-indigo-500/25"
                }`}
                title={`${el.label} (${el.role})`}
              >
                <span className="absolute -top-4 left-0 px-1 py-0.2 rounded bg-indigo-600/95 text-[8px] font-mono text-white whitespace-nowrap pointer-events-none">
                  {el.label}
                </span>
              </button>
            );
          })}

        {/* Dynamic target coords indicator ripple */}
        {clickCoords && (
          <>
            <div 
              className="absolute rounded-full border-2 border-indigo-400 bg-indigo-500/20 animate-ping shadow-[0_0_15px_rgba(129,140,248,0.8)] pointer-events-none"
              style={{ 
                width: "36px", 
                height: "36px", 
                left: `calc(${clickCoords.x}% - 18px)`, 
                top: `calc(${clickCoords.y}% - 18px)` 
              }}
            />
            <div 
              className="absolute rounded-full bg-indigo-400 border border-white pointer-events-none shadow-[0_0_8px_rgba(255,255,255,0.7)]"
              style={{ 
                width: "8px", 
                height: "8px", 
                left: `calc(${clickCoords.x}% - 4px)`, 
                top: `calc(${clickCoords.y}% - 4px)` 
              }}
            />
          </>
        )}
      </div>

      {/* Controls */}
      <div className="space-y-3">
        {visionMode === "screen" ? (
          <div className="flex gap-2">
            {!isScreenSharing ? (
              <button
                onClick={handleStartSharing}
                className="w-full py-2.5 px-4 bg-gradient-to-r from-indigo-500 to-indigo-600 hover:from-indigo-400 hover:to-indigo-500 text-white rounded-xl text-xs font-mono font-medium flex items-center justify-center gap-2 shadow-lg shadow-indigo-500/20 border border-indigo-400/30 transition-all cursor-pointer"
              >
                <Monitor className="w-4 h-4" />
                <span>Share Screen</span>
              </button>
            ) : (
              <>
                {isScreenSharingPaused ? (
                  <button
                    onClick={() => setScreenSharingPaused(false)}
                    className="flex-1 py-2 px-3 bg-white/5 hover:bg-white/10 text-white rounded-xl text-xs font-mono font-medium flex items-center justify-center gap-1.5 border border-white/10 transition-all cursor-pointer"
                  >
                    <Play className="w-3.5 h-3.5" />
                    <span>Resume</span>
                  </button>
                ) : (
                  <button
                    onClick={() => setScreenSharingPaused(true)}
                    className="flex-1 py-2 px-3 bg-white/5 hover:bg-white/10 text-white rounded-xl text-xs font-mono font-medium flex items-center justify-center gap-1.5 border border-white/10 transition-all cursor-pointer"
                  >
                    <Pause className="w-3.5 h-3.5" />
                    <span>Pause</span>
                  </button>
                )}

                <button
                  onClick={handleAnalyzeFrame}
                  disabled={isAnalyzing || isScreenSharingPaused}
                  className="flex-1 py-2 px-3 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white rounded-xl text-xs font-mono font-medium flex items-center justify-center gap-1.5 border border-indigo-400/30 transition-all cursor-pointer"
                >
                  <Scan className="w-3.5 h-3.5" />
                  <span>{isAnalyzing ? "Analyzing..." : "Analyze & Locate UI"}</span>
                </button>

                <button
                  onClick={stopScreenShare}
                  className="py-2 px-3 bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/30 rounded-xl text-xs font-mono font-medium flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>Stop</span>
                </button>
              </>
            )}
          </div>
        ) : (
          <div className="space-y-2.5">
            <div className="flex gap-2">
              {!cameraActive ? (
                <button
                  onClick={handleStartCamera}
                  className="w-full py-2.5 px-4 bg-gradient-to-r from-indigo-500 to-violet-600 hover:from-indigo-400 hover:to-violet-500 text-white rounded-xl text-xs font-mono font-medium flex items-center justify-center gap-2 shadow-lg border border-indigo-400/30 transition-all cursor-pointer"
                >
                  <Camera className="w-4 h-4" />
                  <span>Start Camera</span>
                </button>
              ) : (
                <>
                  <button
                    onClick={handleAnalyzeFrame}
                    disabled={isAnalyzing}
                    className="flex-1 py-2 px-3 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-40 text-white rounded-xl text-xs font-mono font-medium flex items-center justify-center gap-1.5 border border-indigo-400/30 transition-all cursor-pointer"
                  >
                    <Sparkles className="w-3.5 h-3.5" />
                    <span>{isAnalyzing ? "Analyzing..." : "Analyze Snapshot"}</span>
                  </button>
                  <button
                    onClick={stopCamera}
                    className="py-2 px-3 bg-rose-500/20 hover:bg-rose-500/30 text-rose-300 border border-rose-500/30 rounded-xl text-xs font-mono font-medium flex items-center justify-center gap-1.5 transition-all cursor-pointer"
                  >
                    <Square className="w-3.5 h-3.5" />
                    <span>Stop Camera</span>
                  </button>
                </>
              )}
            </div>

            <label className="flex items-center justify-between px-3 py-2 rounded-xl bg-white/[0.03] border border-white/10 text-[11px] text-zinc-300 cursor-pointer">
              <span className="flex items-center gap-1.5">
                <UserCheck className="w-3.5 h-3.5 text-indigo-400" />
                Opt-in Presence Detection (every 15s while live)
              </span>
              <input
                type="checkbox"
                checked={cameraPresenceEnabled}
                onChange={(e) => setCameraPresenceEnabled(e.target.checked)}
                className="accent-indigo-500"
              />
            </label>
          </div>
        )}

        {/* Structured Vision Analysis Card */}
        {visionAnalysis && (
          <div className="p-3 bg-white/[0.03] border border-white/10 rounded-2xl space-y-2 text-xs">
            <div className="flex items-center justify-between">
              <span className="text-[10px] font-mono uppercase tracking-wider text-indigo-300">
                Vision Report ({visionAnalysis.mode})
              </span>
              {visionAnalysis.visibleApp && (
                <span className="text-[10px] font-mono text-emerald-300 bg-emerald-500/10 px-2 py-0.5 rounded">
                  {visionAnalysis.visibleApp}
                </span>
              )}
            </div>
            <p className="text-[11px] text-zinc-200 leading-relaxed">{visionAnalysis.summary}</p>
            {visionAnalysis.errorsFound && (
              <div className="p-2 rounded-xl bg-rose-500/10 border border-rose-500/20 text-[11px] text-rose-200">
                <span className="font-mono font-bold text-[10px] uppercase block text-rose-300">Errors Detected</span>
                {visionAnalysis.errorsFound}
              </div>
            )}
            {visionAnalysis.codeExplanation && (
              <div className="p-2 rounded-xl bg-indigo-500/10 border border-indigo-500/20 text-[11px] text-indigo-100">
                <span className="font-mono font-bold text-[10px] uppercase block text-indigo-300">Explanation</span>
                {visionAnalysis.codeExplanation}
              </div>
            )}
            {visionAnalysis.mode === "camera" && (
              <div className="text-[11px] text-zinc-300 font-mono">
                Presence detected: <span className={visionAnalysis.presenceDetected ? "text-emerald-300" : "text-zinc-400"}>{visionAnalysis.presenceDetected ? "Yes" : "No"}</span>
                {visionAnalysis.sceneObjects?.length > 0 && (
                  <span className="block text-[10px] text-zinc-400 mt-0.5">
                    Objects: {visionAnalysis.sceneObjects.join(", ")}
                  </span>
                )}
              </div>
            )}
            {visionAnalysis.uiElements?.length > 0 && (
              <div className="space-y-1 pt-1 border-t border-white/5">
                <span className="text-[10px] font-mono uppercase text-zinc-400 block">
                  Located UI Elements ({visionAnalysis.uiElements.length})
                </span>
                <div className="flex flex-wrap gap-1">
                  {visionAnalysis.uiElements.map((el, i) => (
                    <button
                      key={`${el.label}-${i}`}
                      type="button"
                      onClick={() => setSelectedElement(el)}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-mono border cursor-pointer transition-all ${
                        selectedElement?.label === el.label
                          ? "bg-amber-500/20 border-amber-400/50 text-amber-200"
                          : "bg-white/5 border-white/10 text-zinc-300 hover:text-white"
                      }`}
                    >
                      {el.label} ({el.xPercent}%,{el.yPercent}%)
                    </button>
                  ))}
                </div>
                {selectedElement && (
                  <div className="text-[10px] text-amber-200/90 mt-1">
                    {selectedElement.label} [{selectedElement.role}]: {selectedElement.description}
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Display detected active App window */}
        {visionMode === "screen" && isScreenSharing && screenContext && (
          <div className="p-3 bg-white/[0.02] border border-white/[0.04] rounded-2xl space-y-1">
            <span className="text-[10px] text-indigo-300 font-mono tracking-wider block uppercase">Detected Screen Context</span>
            <div className="flex items-center gap-2">
              <span className="w-1.5 h-1.5 rounded-full bg-indigo-400 animate-pulse" />
              <div className="text-xs truncate text-zinc-200">
                <span className="font-semibold text-zinc-100">{screenContext.appName}</span>
                {screenContext.title && <span className="text-zinc-400 text-[11px] ml-1">({screenContext.title})</span>}
              </div>
            </div>
            {screenContext.url && (
              <span className="text-[10px] font-mono text-zinc-500 truncate block pl-3.5">{screenContext.url}</span>
            )}
            <p className="text-[9px] text-zinc-500 leading-normal mt-1.5">
              Click anywhere on the preview or click Analyze & Locate UI to highlight clickable regions.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
