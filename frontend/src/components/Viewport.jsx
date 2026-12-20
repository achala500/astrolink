import React, { useRef, useEffect, useState, useCallback } from 'react';
import {
  Camera,
  CheckCircle2,
  Columns2,
  Compass,
  Crosshair,
  FolderOpen,
  Grid3X3,
  Loader2,
  Maximize2,
  Smartphone,
  UploadCloud,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { soundEngine } from '../utils/audio';
import CanvasControlBar from './CanvasControlBar';

export default function Viewport({
  previewUrl,
  telemetry,
  isCrimson,
  gradingOpen,
  onUploadFiles,
  onOpenPhoneCamera,
  onToggleFolderWatch,
  onOpenSkyMap,
  onOpenConnections,
  beforeAfter,
  starPsf,
  loadingPsf,
  onInspectStar,
  onClearStarPsf,
  referencePreviewUrl,
  onRequestReferencePreview,
}) {
  const canvasRef = useRef(null);
  const containerRef = useRef(null);
  const imageRef = useRef(null);
  const refImageRef = useRef(null);
  const fileInputRef = useRef(null);
  const loupeCanvasRef = useRef(null);

  // Transform state for pan & zoom
  const [transform, setTransform] = useState({ scale: 1, x: 0, y: 0 });
  const [canvasAnnouncement, setCanvasAnnouncement] = useState('');
  const [isDragging, setIsDragging] = useState(false);
  const dragStartRef = useRef({ x: 0, y: 0 });
  const pointerDownPosRef = useRef({ x: 0, y: 0 });
  const dragMovedRef = useRef(false);
  const pinchStartRef = useRef(null);
  const lastTapRef = useRef(0);
  const hasInitiallyFittedRef = useRef(false);

  // Star targeting reticle & 8x loupe
  const [targetPoint, setTargetPoint] = useState(null);
  const [showLoupe, setShowLoupe] = useState(false);

  // Split-Wipe & 3x3 Optical Tilt Grid overlays
  const [splitActive, setSplitActive] = useState(false);
  const [splitPct, setSplitPct] = useState(50);
  const [showTiltGrid, setShowTiltGrid] = useState(false);
  const effectiveSplit = splitActive || Boolean(beforeAfter);

  // Drag & Drop & Upload State
  const [isDragOver, setIsDragOver] = useState(false);
  const [uploadStatus, setUploadStatus] = useState(null);

  const stackCount = telemetry?.stackCount ?? 0;
  const fwhm = telemetry?.fwhm ?? 0;
  const zoneFwhm = telemetry?.zoneFwhm || null;
  const activePsfFwhm = starPsf?.fwhm > 0 ? starPsf.fwhm : fwhm;
  const isSharp = activePsfFwhm > 0 && activePsfFwhm <= 3.2;

  const fitToScreen = useCallback((img = imageRef.current) => {
    const canvas = canvasRef.current;
    if (!canvas || !img || !img.width || !img.height) return;

    const scaleX = canvas.width / img.width;
    const scaleY = canvas.height / img.height;
    const scale = Math.min(scaleX, scaleY) * 0.9;

    const x = (canvas.width - img.width * scale) / 2;
    const y = (canvas.height - img.height * scale) / 2;
    setTransform({ scale, x, y });
  }, []);

  // Request single-sub reference preview over WebSocket/HTTP when split mode toggles on
  useEffect(() => {
    if (!effectiveSplit || stackCount < 1) {
      refImageRef.current = null;
      return;
    }
    if (onRequestReferencePreview) {
      onRequestReferencePreview();
    }
  }, [effectiveSplit, stackCount, onRequestReferencePreview]);

  useEffect(() => {
    if (!referencePreviewUrl) {
      refImageRef.current = null;
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      refImageRef.current = img;
    };
    img.src = referencePreviewUrl;
  }, [referencePreviewUrl]);

  const renderStarFieldPlaceholder = useCallback((ctx, w, h, crimson) => {
    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, w, h);

    ctx.strokeStyle = crimson ? 'rgba(217, 56, 41, 0.22)' : 'rgba(255, 255, 255, 0.1)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(w / 2, h / 2, 46, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(w / 2 - 68, h / 2);
    ctx.lineTo(w / 2 - 22, h / 2);
    ctx.moveTo(w / 2 + 22, h / 2);
    ctx.lineTo(w / 2 + 68, h / 2);
    ctx.moveTo(w / 2, h / 2 - 68);
    ctx.lineTo(w / 2, h / 2 - 22);
    ctx.moveTo(w / 2, h / 2 + 22);
    ctx.lineTo(w / 2, h / 2 + 68);
    ctx.stroke();
  }, []);

  const renderReticle = useCallback((ctx, x, y, crimson) => {
    const size = 20;
    const arm = 7;
    ctx.strokeStyle = crimson ? '#ef4444' : '#E5A93C';
    ctx.lineWidth = 1.8;

    ctx.beginPath();
    ctx.moveTo(x - size, y - size + arm);
    ctx.lineTo(x - size, y - size);
    ctx.lineTo(x - size + arm, y - size);

    ctx.moveTo(x + size - arm, y - size);
    ctx.lineTo(x + size, y - size);
    ctx.lineTo(x + size, y - size + arm);

    ctx.moveTo(x - size, y + size - arm);
    ctx.lineTo(x - size, y + size);
    ctx.lineTo(x - size + arm, y + size);

    ctx.moveTo(x + size - arm, y + size);
    ctx.lineTo(x + size, y + size);
    ctx.lineTo(x + size, y + size - arm);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(x, y, 2.2, 0, Math.PI * 2);
    ctx.fillStyle = crimson ? '#ef4444' : '#E5A93C';
    ctx.fill();
  }, []);

  const renderLoupe = useCallback(
    (img, x, y) => {
      const loupe = loupeCanvasRef.current;
      if (!loupe) return;
      const lCtx = loupe.getContext('2d');
      if (!lCtx) return;

      const cropSize = 28; // 8x zoom across 112px loupe
      const sx = Math.max(0, Math.min(img.width - cropSize, x - cropSize / 2));
      const sy = Math.max(0, Math.min(img.height - cropSize, y - cropSize / 2));

      lCtx.imageSmoothingEnabled = false;
      lCtx.clearRect(0, 0, loupe.width, loupe.height);
      lCtx.drawImage(img, sx, sy, cropSize, cropSize, 0, 0, loupe.width, loupe.height);

      lCtx.strokeStyle = isCrimson ? 'rgba(239, 68, 68, 0.45)' : 'rgba(229, 169, 60, 0.45)';
      lCtx.lineWidth = 1;
      lCtx.beginPath();
      lCtx.moveTo(loupe.width / 2, 0);
      lCtx.lineTo(loupe.width / 2, loupe.height);
      lCtx.moveTo(0, loupe.height / 2);
      lCtx.lineTo(loupe.width, loupe.height / 2);
      lCtx.stroke();
    },
    [isCrimson]
  );

  const renderCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;

    ctx.fillStyle = '#000000';
    ctx.fillRect(0, 0, width, height);

    const img = imageRef.current;
    if (!img) {
      renderStarFieldPlaceholder(ctx, width, height, isCrimson);
      return;
    }

    ctx.save();
    ctx.translate(transform.x, transform.y);
    ctx.scale(transform.scale, transform.scale);
    ctx.imageSmoothingEnabled = transform.scale < 2.0;

    // Draw live Neural Master Stack
    ctx.drawImage(img, 0, 0, img.width, img.height);

    // Optional Split-Wipe Reference Single-Sub Overlay on Left Side
    if (effectiveSplit && refImageRef.current) {
      const refImg = refImageRef.current;
      const splitX = (splitPct / 100) * img.width;
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, 0, splitX, img.height);
      ctx.clip();
      ctx.drawImage(refImg, 0, 0, img.width, img.height);
      ctx.restore();

      ctx.strokeStyle = isCrimson ? '#ef4444' : '#E5A93C';
      ctx.lineWidth = 1.5 / Math.max(0.2, transform.scale);
      ctx.beginPath();
      ctx.moveTo(splitX, 0);
      ctx.lineTo(splitX, img.height);
      ctx.stroke();
    }

    // Optional 3x3 Optical Tilt / Aberration FWHM Zone Grid
    if (showTiltGrid && zoneFwhm && zoneFwhm.length === 3) {
      const cw = img.width / 3;
      const ch = img.height / 3;
      ctx.strokeStyle = isCrimson ? 'rgba(239,68,68,0.45)' : 'rgba(56,178,172,0.5)';
      ctx.lineWidth = 1 / Math.max(0.2, transform.scale);
      for (let i = 1; i < 3; i++) {
        ctx.beginPath();
        ctx.moveTo(i * cw, 0);
        ctx.lineTo(i * cw, img.height);
        ctx.moveTo(0, i * ch);
        ctx.lineTo(img.width, i * ch);
        ctx.stroke();
      }
      const fontSize = Math.max(10, Math.round(13 / Math.max(0.35, transform.scale)));
      ctx.font = `${fontSize}px "JetBrains Mono", monospace`;
      ctx.fillStyle = isCrimson ? '#fca5a5' : '#38B2AC';
      for (let r = 0; r < 3; r++) {
        for (let c = 0; c < 3; c++) {
          const val = zoneFwhm[r]?.[c] ?? 0;
          ctx.fillText(`${val.toFixed(2)}px`, c * cw + 12, r * ch + 22);
        }
      }
    }

    if (targetPoint) {
      renderReticle(ctx, targetPoint.imgX, targetPoint.imgY, isCrimson);
    }

    ctx.restore();

    if (targetPoint && showLoupe && img) {
      renderLoupe(img, targetPoint.imgX, targetPoint.imgY);
    }
  }, [transform, targetPoint, showLoupe, isCrimson, effectiveSplit, splitPct, showTiltGrid, zoneFwhm, renderStarFieldPlaceholder, renderReticle, renderLoupe]);

  useEffect(() => {
    if (!previewUrl) {
      imageRef.current = null;
      hasInitiallyFittedRef.current = false;
      renderCanvas();
      return;
    }

    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      imageRef.current = img;
      if (!hasInitiallyFittedRef.current) {
        hasInitiallyFittedRef.current = true;
        fitToScreen(img);
      } else {
        renderCanvas();
      }
    };
    img.src = previewUrl;
  }, [previewUrl, fitToScreen, renderCanvas]);

  useEffect(() => {
    const handleResize = () => {
      const container = containerRef.current;
      const canvas = canvasRef.current;
      if (!container || !canvas) return;
      canvas.width = container.clientWidth;
      canvas.height = container.clientHeight;
      if (imageRef.current) {
        fitToScreen(imageRef.current);
      } else {
        renderCanvas();
      }
    };
    handleResize();
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [renderCanvas, fitToScreen]);

  useEffect(() => {
    renderCanvas();
  }, [renderCanvas]);

  const handleWheel = (e) => {
    e.preventDefault();
    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    const mouseX = e.clientX - rect.left;
    const mouseY = e.clientY - rect.top;

    const zoomFactor = e.deltaY < 0 ? 1.16 : 0.86;
    const newScale = Math.max(0.1, Math.min(transform.scale * zoomFactor, 32));
    const newX = mouseX - (mouseX - transform.x) * (newScale / transform.scale);
    const newY = mouseY - (mouseY - transform.y) * (newScale / transform.scale);
    setTransform({ scale: newScale, x: newX, y: newY });
  };

  const handleMouseDown = (e) => {
    if (e.button !== 0) return;
    setIsDragging(true);
    dragMovedRef.current = false;
    pointerDownPosRef.current = { x: e.clientX, y: e.clientY };
    dragStartRef.current = { x: e.clientX - transform.x, y: e.clientY - transform.y };
  };

  const handleMouseMove = (e) => {
    if (!isDragging) return;
    if (Math.hypot(e.clientX - pointerDownPosRef.current.x, e.clientY - pointerDownPosRef.current.y) > 4) {
      dragMovedRef.current = true;
    }
    if (!dragMovedRef.current) return;
    setTransform((prev) => ({
      ...prev,
      x: e.clientX - dragStartRef.current.x,
      y: e.clientY - dragStartRef.current.y,
    }));
  };

  const handleMouseUp = () => {
    setIsDragging(false);
  };

  const handleCanvasClick = (e) => {
    if (dragMovedRef.current) return;
    const canvas = canvasRef.current;
    const img = imageRef.current;
    if (!canvas || !img) return;

    const rect = canvas.getBoundingClientRect();
    const clickX = e.clientX - rect.left;
    const clickY = e.clientY - rect.top;

    const imgX = (clickX - transform.x) / transform.scale;
    const imgY = (clickY - transform.y) / transform.scale;

    if (imgX >= 0 && imgX <= img.width && imgY >= 0 && imgY <= img.height) {
      const ix = Math.round(imgX);
      const iy = Math.round(imgY);
      setTargetPoint({ imgX: ix, imgY: iy });
      setShowLoupe(true);
      soundEngine.playClick();
      if (onInspectStar) {
        onInspectStar(ix, iy);
      }
    }
  };

  const handleDoubleClick = () => {
    fitToScreen();
    soundEngine.playClick();
    setCanvasAnnouncement('Viewport reset to fit screen');
  };

  const panViewport = (dx, dy) => {
    setTransform((prev) => {
      const nextX = prev.x + dx;
      const nextY = prev.y + dy;
      setCanvasAnnouncement(
        `Viewport offset X ${Math.round(nextX)}, Y ${Math.round(nextY)}, zoom ${Math.round(prev.scale * 100)}%`
      );
      return { ...prev, x: nextX, y: nextY };
    });
  };

  const zoomViewportBy = (factor) => {
    const canvas = canvasRef.current;
    const cx = canvas ? canvas.width / 2 : 0;
    const cy = canvas ? canvas.height / 2 : 0;
    setTransform((prev) => {
      const newScale = Math.max(0.1, Math.min(prev.scale * factor, 32));
      const newX = canvas ? cx - (cx - prev.x) * (newScale / prev.scale) : prev.x;
      const newY = canvas ? cy - (cy - prev.y) * (newScale / prev.scale) : prev.y;
      setCanvasAnnouncement(`Viewport zoom ${Math.round(newScale * 100)}%`);
      return { scale: newScale, x: newX, y: newY };
    });
  };

  const resetViewport = () => {
    soundEngine.playClick();
    if (imageRef.current) {
      fitToScreen();
    } else {
      setTransform({ scale: 1, x: 0, y: 0 });
    }
    setCanvasAnnouncement('Viewport view reset to fit screen');
  };

  const inspectViewportCenter = () => {
    const canvas = canvasRef.current;
    const img = imageRef.current;
    if (!canvas || !img) {
      setCanvasAnnouncement('No stacked image loaded in viewport to inspect');
      return;
    }
    const cx = canvas.width / 2;
    const cy = canvas.height / 2;
    const rawX = (cx - transform.x) / transform.scale;
    const rawY = (cy - transform.y) / transform.scale;
    const ix = Math.max(0, Math.min(img.width, Math.round(rawX)));
    const iy = Math.max(0, Math.min(img.height, Math.round(rawY)));
    setTargetPoint({ imgX: ix, imgY: iy });
    setShowLoupe(true);
    soundEngine.playClick();
    if (onInspectStar) {
      onInspectStar(ix, iy);
    }
    setCanvasAnnouncement(`Inspecting star PSF at pixel X ${ix}, Y ${iy}`);
  };

  const handleCanvasKeyDown = (e) => {
    const panStep = e.shiftKey ? 120 : 48;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      panViewport(panStep, 0);
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      panViewport(-panStep, 0);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      panViewport(0, panStep);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      panViewport(0, -panStep);
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault();
      zoomViewportBy(1.25);
    } else if (e.key === '-' || e.key === '_') {
      e.preventDefault();
      zoomViewportBy(0.8);
    } else if (e.key === '0') {
      e.preventDefault();
      resetViewport();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      inspectViewportCenter();
    }
  };

  const handleTouchStart = (e) => {
    if (e.touches.length === 1) {
      const now = Date.now();
      if (now - lastTapRef.current < 300) handleDoubleClick();
      lastTapRef.current = now;
      setIsDragging(true);
      dragMovedRef.current = false;
      pointerDownPosRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
      dragStartRef.current = { x: e.touches[0].clientX - transform.x, y: e.touches[0].clientY - transform.y };
    } else if (e.touches.length === 2) {
      setIsDragging(false);
      const [t1, t2] = e.touches;
      pinchStartRef.current = {
        dist: Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY),
        scale: transform.scale,
        center: { x: (t1.clientX + t2.clientX) / 2, y: (t1.clientY + t2.clientY) / 2 },
      };
    }
  };

  const handleTouchMove = (e) => {
    if (e.touches.length === 1 && isDragging) {
      if (
        Math.hypot(
          e.touches[0].clientX - pointerDownPosRef.current.x,
          e.touches[0].clientY - pointerDownPosRef.current.y
        ) > 4
      ) {
        dragMovedRef.current = true;
      }
      if (!dragMovedRef.current) return;
      setTransform((prev) => ({
        ...prev,
        x: e.touches[0].clientX - dragStartRef.current.x,
        y: e.touches[0].clientY - dragStartRef.current.y,
      }));
    } else if (e.touches.length === 2 && pinchStartRef.current) {
      const [t1, t2] = e.touches;
      const dist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      const newScale = Math.max(0.1, Math.min(pinchStartRef.current.scale * (dist / pinchStartRef.current.dist), 32));
      const c = pinchStartRef.current.center;
      const newX = c.x - (c.x - transform.x) * (newScale / transform.scale);
      const newY = c.y - (c.y - transform.y) * (newScale / transform.scale);
      setTransform({ scale: newScale, x: newX, y: newY });
    }
  };

  const handleTouchEnd = () => {
    setIsDragging(false);
    pinchStartRef.current = null;
  };

  const handleFiles = async (files) => {
    if (!files || !files.length) return;
    const validFiles = Array.from(files);

    setUploadStatus({
      text: `Ingesting ${validFiles.length} sub-exposure(s) into West-Welford Stacker...`,
      progress: 0,
      type: 'info',
    });

    let successCount = 0;
    if (onUploadFiles) {
      successCount = await onUploadFiles(validFiles, (idx, fname) => {
        setUploadStatus({
          text: `Stacking ${idx + 1}/${validFiles.length}: ${fname}`,
          progress: Math.round(((idx + 1) / validFiles.length) * 100),
          type: 'info',
        });
      });
    }

    setUploadStatus({
      text: `Stacked ${successCount}/${validFiles.length} sub-exposure(s)`,
      progress: 100,
      type: 'success',
    });
    setTimeout(() => setUploadStatus(null), 3200);
  };

  // Build radial flux vs Gaussian curve SVG path for PSF inspector
  const buildPsfPaths = () => {
    const radial = starPsf?.radialProfile || [];
    const gauss = starPsf?.gaussianFit || [];
    if (!radial.length) return { measPath: '', fitPath: '' };
    const w = 180;
    const h = 48;
    const toPath = (arr) =>
      arr
        .map((v, idx) => {
          const px = (idx / Math.max(1, arr.length - 1)) * w;
          const py = h - Math.max(0, Math.min(1.1, v)) * (h - 6);
          return `${idx === 0 ? 'M' : 'L'}${px.toFixed(1)},${py.toFixed(1)}`;
        })
        .join(' ');
    return { measPath: toPath(radial), fitPath: toPath(gauss) };
  };

  const psfPaths = buildPsfPaths();

  return (
    <div
      ref={containerRef}
      onDrop={(e) => {
        e.preventDefault();
        setIsDragOver(false);
        if (e.dataTransfer.files?.length) {
          soundEngine.playClick();
          handleFiles(e.dataTransfer.files);
        }
      }}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        setIsDragOver(false);
      }}
      className="relative w-full h-full overflow-hidden bg-black select-none cursor-crosshair"
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".fits,.fit,.cr2,.cr3,.nef,.arw,.dng,.tif,.tiff,.jpg,.jpeg,.png,.webp"
        onChange={(e) => handleFiles(e.target.files)}
        className="hidden"
      />

      <canvas
        id="viewport-canvas"
        ref={canvasRef}
        tabIndex={0}
        role="application"
        aria-label="Studio image viewport canvas. Use Arrow keys to pan, Plus and Minus to zoom, 0 to reset view, and Enter to inspect the star at viewport center."
        onKeyDown={handleCanvasKeyDown}
        onWheel={handleWheel}
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onClick={handleCanvasClick}
        onDoubleClick={handleDoubleClick}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        className={`w-full h-full block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset ${
          isCrimson ? 'focus-visible:ring-red-500' : 'focus-visible:ring-[#E5A93C]'
        }`}
      />

      {/* Empty-State Real Capture & Stacking Launch Overlay */}
      {stackCount === 0 && !previewUrl && !isDragOver && (
        <div className="absolute inset-0 z-20 flex items-center justify-center p-4 pointer-events-none">
          <div className="pointer-events-auto max-w-lg w-full instrument-panel rounded-2xl p-6 text-center space-y-5 shadow-2xl">
            <div className="space-y-1.5">
              <div className="label-micro opacity-55">OBSERVATORY VIEWPORT READY</div>
              <h2 className="font-serif-display text-2xl sm:text-3xl">
                Connect a camera, watch a capture folder, or drop subframes.
              </h2>
              <p className="text-xs opacity-65">
                Supports Phone Camera, USB DSLR/ZWO via Bridge, N.I.N.A./ASIAIR folders, FITS, CR2/CR3, NEF, ARW, DNG & TIFF.
              </p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                id="empty-phone-camera-btn"
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  if (onOpenPhoneCamera) onOpenPhoneCamera();
                }}
                className="h-10 px-3 rounded-xl border border-white/15 bg-white/[0.04] hover:bg-white/[0.09] text-xs font-medium flex items-center justify-center gap-1.5 transition-all"
              >
                <Camera className="w-3.5 h-3.5 text-[#E5A93C]" />
                <span>Phone Camera</span>
              </button>

              <button
                id="empty-folder-watch-btn"
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  if (onToggleFolderWatch) onToggleFolderWatch();
                }}
                className="h-10 px-3 rounded-xl border border-white/15 bg-white/[0.04] hover:bg-white/[0.09] text-xs font-medium flex items-center justify-center gap-1.5 transition-all"
              >
                <FolderOpen className="w-3.5 h-3.5 text-[#38B2AC]" />
                <span>Watch Folder</span>
              </button>

              <button
                id="empty-skymap-btn"
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  if (onOpenSkyMap) onOpenSkyMap();
                }}
                className="h-10 px-3 rounded-xl border border-white/15 bg-white/[0.04] hover:bg-white/[0.09] text-xs font-medium flex items-center justify-center gap-1.5 transition-all"
              >
                <Compass className="w-3.5 h-3.5 text-[#38B2AC]" />
                <span>Sky Map</span>
              </button>

              <button
                id="empty-pair-qr-btn"
                type="button"
                onClick={() => {
                  soundEngine.playClick();
                  if (onOpenConnections) onOpenConnections();
                }}
                className="h-10 px-3 rounded-xl border border-white/15 bg-white/[0.04] hover:bg-white/[0.09] text-xs font-medium flex items-center justify-center gap-1.5 transition-all"
              >
                <Smartphone className="w-3.5 h-3.5 text-[#E5A93C]" />
                <span>Pair Phone / Mount</span>
              </button>
            </div>

            <button
              id="empty-upload-btn"
              type="button"
              onClick={() => {
                soundEngine.playClick();
                fileInputRef.current?.click();
              }}
              className={`w-full h-11 rounded-full text-xs font-semibold uppercase tracking-[0.12em] flex items-center justify-center gap-2 transition-all active:scale-95 ${
                isCrimson ? 'bg-red-600 text-black' : 'bg-[#E5A93C] text-black hover:bg-[#efc064]'
              }`}
            >
              <UploadCloud className="w-4 h-4" />
              <span>Select Photos, RAW, or FITS Files</span>
            </button>
          </div>
        </div>
      )}

      {/* Drag & Drop Visual Drop Zone Overlay */}
      {isDragOver && (
        <div className="absolute inset-0 z-50 flex flex-col items-center justify-center bg-black/85 border-2 border-dashed border-[#E5A93C] backdrop-blur-md">
          <UploadCloud className="w-14 h-14 text-[#E5A93C] mb-3" />
          <h2 className="font-serif-display text-2xl mb-1">Drop Sub-Exposures to Stack</h2>
          <p className="font-instrument text-xs opacity-70">FITS · CR2/CR3 · NEF · ARW · DNG · 16-BIT TIFF · PNG</p>
        </div>
      )}

      {/* Upload Progress Banner */}
      {uploadStatus && (
        <div className="absolute top-20 left-1/2 -translate-x-1/2 z-40 px-4 py-2 rounded-full border instrument-panel flex items-center gap-3 text-xs">
          {uploadStatus.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 text-[#38B2AC]" />
          ) : (
            <Loader2 className="w-4 h-4 text-[#E5A93C] animate-spin" />
          )}
          <span className="font-instrument">{uploadStatus.text}</span>
          <span className="font-instrument font-semibold text-[#E5A93C]">{uploadStatus.progress}%</span>
        </div>
      )}

      {/* Split-Wipe Divider Slider Bar when active */}
      {effectiveSplit && stackCount >= 1 && (
        <div className="absolute top-20 left-1/2 -translate-x-1/2 z-30 px-4 py-2 rounded-full instrument-panel flex items-center gap-3 text-[11px] font-instrument">
          <span className="opacity-65">SUB #1</span>
          <input
            id="viewport-split-slider"
            type="range"
            min="5"
            max="95"
            value={splitPct}
            onChange={(e) => setSplitPct(Number(e.target.value))}
            className="precision-slider w-32"
          />
          <span className={isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}>MASTER ({stackCount})</span>
        </div>
      )}

      {/* Floating Viewport Quick Controls (Top-Right) */}
      <div
        className={`absolute top-20 z-30 flex-col gap-2 transition-all duration-300 ${
          gradingOpen ? 'hidden md:flex md:right-[25.5rem]' : 'flex right-4'
        }`}
      >
        <button
          id="viewport-fit-screen"
          type="button"
          onClick={resetViewport}
          className="p-2.5 rounded-full instrument-panel hover:border-white/25 transition-all active:scale-90"
          aria-label="Fit and center screen"
          title="Fit & Center Screen"
        >
          <Maximize2 className="w-4 h-4" aria-hidden="true" />
        </button>

        <button
          id="viewport-zoom-in"
          type="button"
          onClick={() => {
            zoomViewportBy(1.4);
            soundEngine.playClick();
          }}
          className="p-2.5 rounded-full instrument-panel hover:border-white/25 transition-all active:scale-90"
          aria-label="Zoom in viewport"
          title="Zoom In"
        >
          <ZoomIn className="w-4 h-4" aria-hidden="true" />
        </button>

        <button
          id="viewport-zoom-out"
          type="button"
          onClick={() => {
            zoomViewportBy(0.7);
            soundEngine.playClick();
          }}
          className="p-2.5 rounded-full instrument-panel hover:border-white/25 transition-all active:scale-90"
          aria-label="Zoom out viewport"
          title="Zoom Out"
        >
          <ZoomOut className="w-4 h-4" aria-hidden="true" />
        </button>

        <button
          id="viewport-toggle-split"
          type="button"
          onClick={() => {
            soundEngine.playClick();
            setSplitActive((v) => !v);
          }}
          disabled={stackCount < 1}
          className={`p-2.5 rounded-full border transition-all active:scale-90 disabled:opacity-35 ${
            splitActive
              ? isCrimson
                ? 'bg-red-600 text-black border-red-500'
                : 'bg-[#E5A93C] text-black border-[#E5A93C]'
              : 'instrument-panel hover:border-white/25'
          }`}
          aria-label="Toggle split wipe comparison"
          title="Split Wipe: Frame #1 vs Neural Master"
        >
          <Columns2 className="w-4 h-4" aria-hidden="true" />
        </button>

        <button
          id="viewport-toggle-grid"
          type="button"
          onClick={() => {
            soundEngine.playClick();
            setShowTiltGrid((v) => !v);
          }}
          disabled={stackCount < 1}
          className={`p-2.5 rounded-full border transition-all active:scale-90 disabled:opacity-35 ${
            showTiltGrid
              ? isCrimson
                ? 'bg-red-600 text-black border-red-500'
                : 'bg-[#38B2AC] text-black border-[#38B2AC]'
              : 'instrument-panel hover:border-white/25'
          }`}
          aria-label="Toggle 3 by 3 optical tilt sensor grid"
          title="3x3 Optical Tilt / FWHM Sensor Grid"
        >
          <Grid3X3 className="w-4 h-4" aria-hidden="true" />
        </button>

        <button
          id="viewport-upload-btn"
          type="button"
          onClick={() => {
            soundEngine.playClick();
            fileInputRef.current?.click();
          }}
          className={`p-2.5 rounded-full border transition-all active:scale-90 ${
            isCrimson
              ? 'bg-red-950/60 border-red-700/60 text-red-300'
              : 'bg-[#E5A93C]/15 border-[#E5A93C]/40 text-[#E5A93C] hover:bg-[#E5A93C]/25'
          }`}
          aria-label="Upload RAW, FITS, or TIFF sub-exposures"
          title="Upload RAW / FITS / TIFF Sub-Exposures"
        >
          <UploadCloud className="w-4 h-4" aria-hidden="true" />
        </button>
      </div>

      {/* Single-Pointer & Keyboard Accessible Canvas Navigation Controls */}
      <div
        className={`absolute bottom-24 z-30 transition-all duration-300 ${
          gradingOpen ? 'hidden md:flex md:right-[25.5rem]' : 'flex right-4'
        }`}
      >
        <CanvasControlBar
          idPrefix="viewport-nav"
          ariaLabel="Studio viewport navigation controls"
          onPanLeft={() => panViewport(48, 0)}
          onPanRight={() => panViewport(-48, 0)}
          onPanUp={() => panViewport(0, 48)}
          onPanDown={() => panViewport(0, -48)}
          onZoomIn={() => zoomViewportBy(1.25)}
          onZoomOut={() => zoomViewportBy(0.8)}
          onReset={resetViewport}
          onInspect={inspectViewportCenter}
          inspectLabel="Inspect star at viewport center"
          statusText={canvasAnnouncement}
          isCrimson={isCrimson}
        />
      </div>

      {/* Interactive Backend-Powered 8x Star PSF Inspector */}
      {targetPoint && showLoupe && (
        <div
          className={`absolute bottom-24 left-4 z-40 p-4 rounded-2xl border shadow-2xl flex flex-col gap-3 max-w-xs ${
            isCrimson ? 'bg-black/95 border-red-700/60 text-red-400' : 'instrument-panel text-[#F4F3EF]'
          }`}
        >
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-1.5">
              <Crosshair className={`w-3.5 h-3.5 ${isCrimson ? 'text-red-500' : 'text-[#E5A93C]'}`} />
              <span className="label-micro font-semibold">STAR PSF INSPECTOR (8X)</span>
            </div>
            <button
              type="button"
              aria-label="Close Star PSF Inspector"
              onClick={() => {
                setShowLoupe(false);
                setTargetPoint(null);
                if (onClearStarPsf) onClearStarPsf();
                soundEngine.playClick();
              }}
              className="p-1 rounded-full hover:bg-white/10 opacity-70 hover:opacity-100"
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          </div>

          <div className="flex items-center gap-3.5">
            <div className="relative w-24 h-24 rounded-xl overflow-hidden border border-white/15 bg-black flex-shrink-0">
              <canvas ref={loupeCanvasRef} width={112} height={112} className="w-full h-full block" />
            </div>

            <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 font-instrument text-[10px]">
              <div>
                <span className="opacity-50 block">FWHM</span>
                <span className={`text-xs font-bold ${isSharp ? 'text-[#38B2AC]' : 'text-[#E5A93C]'}`}>
                  {loadingPsf ? '...' : `${(starPsf?.fwhm ?? fwhm ?? 0).toFixed(2)}px`}
                </span>
              </div>
              <div>
                <span className="opacity-50 block">HFR</span>
                <span className="text-xs font-bold">
                  {starPsf?.hfr ? `${starPsf.hfr.toFixed(2)}px` : '–'}
                </span>
              </div>
              <div>
                <span className="opacity-50 block">ECC</span>
                <span className="text-xs font-bold">
                  {starPsf?.eccentricity !== undefined ? starPsf.eccentricity.toFixed(2) : '–'}
                </span>
              </div>
              <div>
                <span className="opacity-50 block">SNR</span>
                <span className="text-xs font-bold">
                  {starPsf?.localSnr ? `${starPsf.localSnr.toFixed(1)}` : '–'}
                </span>
              </div>
            </div>
          </div>

          {/* Radial Flux vs Theoretical Gaussian Fit */}
          {psfPaths.measPath && (
            <div className="pt-1 border-t border-white/[0.08] space-y-1">
              <div className="flex justify-between font-instrument text-[9px] opacity-60">
                <span>RADIAL PSF FLUX</span>
                <span>DASHED: GAUSSIAN FIT</span>
              </div>
              <svg viewBox="0 0 180 48" className="w-full h-11 rounded-lg bg-black/70 border border-white/[0.06]">
                <path d={psfPaths.fitPath} fill="none" stroke="rgba(255,255,255,0.35)" strokeWidth="1.2" strokeDasharray="3 3" />
                <path d={psfPaths.measPath} fill="none" stroke={isCrimson ? '#ef4444' : '#E5A93C'} strokeWidth="1.8" />
              </svg>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
