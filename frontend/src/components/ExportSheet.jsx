import React, { useState } from 'react';
import {
  X,
  Download,
  Share2,
  Layers,
  Clock,
  Sparkles,
  Activity,
  Compass,
  Check,
  FileText,
  Image as ImageIcon,
  Loader2,
  FileCode2,
} from 'lucide-react';
import { soundEngine } from '../utils/audio';
import AccessibleDialog from './ui/AccessibleDialog';

export default function ExportSheet({
  isOpen,
  onClose,
  isCrimson,
  telemetry,
  gpsCoords,
  backendUrl,
  previewUrl,
  isStandalone,
  onExportLocal,
}) {
  const [activeJob, setActiveJob] = useState(null);
  const [completedJob, setCompletedJob] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);

  if (!isOpen) return null;

  const stackCount = telemetry?.stackCount ?? 0;
  const totalExp = telemetry?.totalExp ?? 0;
  const fwhm = telemetry?.fwhm ?? 0;
  const snrGain = telemetry?.snrGain ?? 0;

  const formatDuration = (seconds) => {
    const s = Math.floor(seconds);
    const hrs = Math.floor(s / 3600);
    const mins = Math.floor((s % 3600) / 60);
    const secs = s % 60;
    if (hrs > 0) return `${hrs}h ${mins}m ${secs}s`;
    return `${mins}m ${secs}s`;
  };

  const downloadBlob = (blob, filename) => {
    const objUrl = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    window.URL.revokeObjectURL(objUrl);
    document.body.removeChild(a);
  };

  const triggerDownload = async (jobKey, format, processed, filename) => {
    try {
      setErrorMsg(null);
      setActiveJob(jobKey);
      soundEngine.playClick();

      let blob;
      if (isStandalone && onExportLocal) {
        blob = await onExportLocal(format, processed);
      } else {
        const url = `${backendUrl || ''}/api/export?format=${format}&processed=${processed ? 'true' : 'false'}`;
        const response = await fetch(url);
        if (!response.ok) {
          throw new Error(`Export failed (${response.status})`);
        }
        blob = await response.blob();
      }

      downloadBlob(blob, filename);
      setCompletedJob(jobKey);
      soundEngine.playFrameCaptured();
      setTimeout(() => setCompletedJob(null), 2800);
    } catch (err) {
      setErrorMsg(err.message || 'Export error');
    } finally {
      setActiveJob(null);
    }
  };

  const handleShareWebp = async () => {
    soundEngine.playClick();
    if (!previewUrl) return;
    try {
      setActiveJob('share');
      const res = await fetch(previewUrl);
      const blob = await res.blob();
      const file = new File([blob], `AstroLink_Master_${Date.now()}.webp`, { type: 'image/webp' });
      if (navigator.share && navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({
          title: 'AstroLink Deep-Sky Master',
          text: `${stackCount} stacked subframes, ${formatDuration(totalExp)}, +${snrGain.toFixed(1)}x SNR.`,
          files: [file],
        });
      } else {
        downloadBlob(blob, `AstroLink_Preview_${Date.now()}.webp`);
      }
      setCompletedJob('share');
      setTimeout(() => setCompletedJob(null), 2500);
    } catch (err) {
      setErrorMsg(err.message || 'Preview share failed');
    } finally {
      setActiveJob(null);
    }
  };

  return (
    <AccessibleDialog
      isOpen={isOpen}
      onClose={onClose}
      isCrimson={isCrimson}
      backdropClassName="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-black/80 backdrop-blur-md pointer-events-auto"
      panelClassName={`relative z-10 w-full max-w-xl rounded-t-3xl sm:rounded-2xl border border-b-0 sm:border-b shadow-2xl p-6 flex flex-col gap-5 ${
        isCrimson ? 'bg-black/95 border-red-900/50 text-red-400' : 'instrument-panel text-[#F4F3EF]'
      }`}
    >
      {({ titleId }) => (
        <>
          <div className="w-10 h-1 rounded-full mx-auto opacity-25 bg-current sm:hidden" />

          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className={`p-2 rounded-xl ${isCrimson ? 'bg-red-950/40 text-red-400' : 'bg-white/[0.06] text-[#E5A93C]'}`}>
                <Download className="w-5 h-5" />
              </div>
              <div>
                <h2 id={titleId} className="text-sm font-semibold tracking-tight">Scientific & Photo Master Export</h2>
                <p className="font-instrument text-[10px] opacity-55">
                  {isStandalone ? 'On-Device 16-Bit TIFF · Graded PNG & JPEG' : '32-Bit FITS · 16-Bit TIFF · Graded PNG & JPEG'}
                </p>
              </div>
            </div>
            <button
              type="button"
              aria-label="Close export dialog"
              onClick={onClose}
              className="p-2 rounded-lg hover:bg-white/10 opacity-65 hover:opacity-100"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="p-3 rounded-xl bg-white/[0.02] border border-white/[0.07]">
            <div className="label-micro opacity-55 flex items-center gap-1 mb-1">
              <Layers className="w-3 h-3" /> Subs
            </div>
            <div className="text-sm font-instrument font-semibold">{stackCount}</div>
          </div>

          <div className="p-3 rounded-xl bg-white/[0.02] border border-white/[0.07]">
            <div className="label-micro opacity-55 flex items-center gap-1 mb-1">
              <Clock className="w-3 h-3" /> Integration
            </div>
            <div className="text-sm font-instrument font-semibold">{formatDuration(totalExp)}</div>
          </div>

          <div className="p-3 rounded-xl bg-white/[0.02] border border-white/[0.07]">
            <div className="label-micro opacity-55 flex items-center gap-1 mb-1">
              <Sparkles className="w-3 h-3 text-[#E5A93C]" /> SNR Boost
            </div>
            <div className="text-sm font-instrument font-semibold text-[#E5A93C]">+{snrGain.toFixed(1)}x</div>
          </div>

          <div className="p-3 rounded-xl bg-white/[0.02] border border-white/[0.07]">
            <div className="label-micro opacity-55 flex items-center gap-1 mb-1">
              <Activity className="w-3 h-3" /> Median FWHM
            </div>
            <div className="text-sm font-instrument font-semibold">{fwhm > 0 ? `${fwhm.toFixed(2)}px` : '–'}</div>
          </div>
        </div>

        <div className="flex items-center justify-between p-3 rounded-xl bg-white/[0.02] border border-white/[0.07] text-xs">
          <div className="flex items-center gap-2 opacity-75">
            <Compass className="w-4 h-4" />
            <span>Observing Site Coordinates</span>
          </div>
          <span className="font-instrument text-[11px]">
            {gpsCoords ? `${gpsCoords.lat.toFixed(4)}°, ${gpsCoords.lon.toFixed(4)}°` : 'Set in Sky Map'}
          </span>
        </div>

        {errorMsg && (
          <div className="p-3 rounded-xl border border-[#D93829]/40 bg-[#D93829]/10 text-xs text-[#fca5a5] font-instrument">
            {errorMsg}
          </div>
        )}

        <div className="space-y-2.5">
          {/* 16-Bit Linear TIFF */}
          <button
            id="export-tiff-linear"
            type="button"
            disabled={!!activeJob || stackCount === 0}
            onClick={() => triggerDownload('tiff', 'tiff', false, `AstroLink_Master_Linear16_${Date.now()}.tiff`)}
            className={`w-full h-12 rounded-full flex items-center justify-between px-5 font-semibold text-xs tracking-wider uppercase transition-all active:scale-98 disabled:opacity-40 ${
              completedJob === 'tiff'
                ? 'bg-[#38B2AC] text-black'
                : isCrimson
                  ? 'bg-red-600 text-black hover:bg-red-500'
                  : 'bg-[#E5A93C] text-black hover:bg-[#efc064]'
            }`}
          >
            <span className="flex items-center gap-2">
              {activeJob === 'tiff' ? <Loader2 className="w-4 h-4 animate-spin" /> : completedJob === 'tiff' ? <Check className="w-4 h-4" /> : <FileText className="w-4 h-4" />}
              <span>Download 16-Bit Linear Master TIFF</span>
            </span>
            <span className="font-instrument text-[10px] opacity-70">.tiff</span>
          </button>

          {/* Graded PNG & JPEG */}
          <div className="grid grid-cols-2 gap-2">
            <button
              id="export-png-display"
              type="button"
              disabled={!!activeJob || stackCount === 0}
              onClick={() => triggerDownload('png', 'png', true, `AstroLink_Edited_${Date.now()}.png`)}
              className="h-11 px-4 rounded-xl border border-white/15 bg-white/[0.04] hover:bg-white/[0.08] flex items-center justify-center gap-2 text-xs font-medium disabled:opacity-40"
            >
              {activeJob === 'png' ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
              <span>{completedJob === 'png' ? 'Saved PNG' : 'Edited PNG'}</span>
            </button>

            <button
              id="export-jpeg-display"
              type="button"
              disabled={!!activeJob || stackCount === 0}
              onClick={() => triggerDownload('jpeg', 'jpeg', true, `AstroLink_Edited_${Date.now()}.jpg`)}
              className="h-11 px-4 rounded-xl border border-white/15 bg-white/[0.04] hover:bg-white/[0.08] flex items-center justify-center gap-2 text-xs font-medium disabled:opacity-40"
            >
              {activeJob === 'jpeg' ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
              <span>{completedJob === 'jpeg' ? 'Saved JPEG' : 'Edited JPEG'}</span>
            </button>
          </div>

          {/* 32-Bit Scientific FITS & Share */}
          <div className="grid grid-cols-2 gap-2">
            <button
              id="export-fits-32"
              type="button"
              disabled={!!activeJob || stackCount === 0 || isStandalone}
              onClick={() => triggerDownload('fits', 'fits', true, `AstroLink_Master_32bit_${Date.now()}.fits`)}
              className="h-11 px-4 rounded-xl border border-white/10 bg-white/[0.02] hover:bg-white/[0.06] flex items-center justify-center gap-2 text-xs font-medium disabled:opacity-40"
              title={isStandalone ? '32-bit FITS export requires connecting a cloud/local Python backend' : 'Export 32-bit FITS with WCS/Target headers'}
            >
              {activeJob === 'fits' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileCode2 className="w-4 h-4" />}
              <span>{isStandalone ? '32-Bit FITS (Server)' : completedJob === 'fits' ? 'FITS Saved' : '32-Bit FITS'}</span>
            </button>

            <button
              id="export-share-webp"
              type="button"
              disabled={!previewUrl || !!activeJob}
              onClick={handleShareWebp}
              className="h-11 px-4 rounded-xl border border-white/10 bg-white/[0.02] hover:bg-white/[0.06] flex items-center justify-center gap-2 text-xs font-medium disabled:opacity-40"
            >
              {activeJob === 'share' ? <Loader2 className="w-4 h-4 animate-spin" /> : <Share2 className="w-4 h-4" />}
              <span>Share WebP Preview</span>
            </button>
          </div>
        </div>
        </>
      )}
    </AccessibleDialog>
  );
}
