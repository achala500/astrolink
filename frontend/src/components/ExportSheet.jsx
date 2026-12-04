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

export default function ExportSheet({
  isOpen,
  onClose,
  isCrimson,
  telemetry,
  gpsCoords,
  backendUrl,
  previewUrl,
}) {
  const [activeJob, setActiveJob] = useState(null); // 'tiff' | 'tiff_proc' | 'fits' | 'png' | 'share'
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

  const triggerDownload = async (jobKey, url, filename) => {
    try {
      setErrorMsg(null);
      setActiveJob(jobKey);
      soundEngine.playClick();

      const response = await fetch(url);
      if (!response.ok) {
        throw new Error(`Export failed (${response.status})`);
      }

      const blob = await response.blob();
      const objUrl = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = objUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(objUrl);
      document.body.removeChild(a);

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
        const objUrl = window.URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = objUrl;
        a.download = `AstroLink_Preview_${Date.now()}.webp`;
        document.body.appendChild(a);
        a.click();
        window.URL.revokeObjectURL(objUrl);
        document.body.removeChild(a);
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
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 pointer-events-auto">
      <div onClick={onClose} className="absolute inset-0 bg-black/80 backdrop-blur-md" />

      <div
        className={`relative z-10 w-full max-w-xl rounded-t-3xl sm:rounded-2xl border border-b-0 sm:border-b shadow-2xl p-6 flex flex-col gap-5 ${
          isCrimson ? 'bg-black/95 border-red-900/50 text-red-400' : 'instrument-panel text-[#F4F3EF]'
        }`}
      >
        <div className="w-10 h-1 rounded-full mx-auto opacity-25 bg-current sm:hidden" />

        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className={`p-2 rounded-xl ${isCrimson ? 'bg-red-950/40 text-red-400' : 'bg-white/[0.06] text-[#E5A93C]'}`}>
              <Download className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-sm font-semibold tracking-tight">Scientific Master Export</h2>
              <p className="font-instrument text-[10px] opacity-55">
                32-Bit FITS · 16-Bit Linear & Neural TIFF · Stretched PNG/WebP
              </p>
            </div>
          </div>
          <button
            type="button"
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
            {gpsCoords ? `${gpsCoords.lat.toFixed(4)}°, ${gpsCoords.lon.toFixed(4)}°` : 'Offline Local'}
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
            onClick={() =>
              triggerDownload(
                'tiff',
                `${backendUrl || ''}/api/export?format=tiff`,
                `AstroLink_Master_Linear16_${Date.now()}.tiff`
              )
            }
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

          {/* 32-Bit FITS & Processed Neural TIFF */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <button
              id="export-fits-32"
              type="button"
              disabled={!!activeJob || stackCount === 0}
              onClick={() =>
                triggerDownload(
                  'fits',
                  `${backendUrl || ''}/api/export?format=fits&processed=true`,
                  `AstroLink_Master_32bit_${Date.now()}.fits`
                )
              }
              className="h-11 px-4 rounded-xl border border-white/15 bg-white/[0.04] hover:bg-white/[0.08] flex items-center justify-center gap-2 text-xs font-medium disabled:opacity-40"
            >
              {activeJob === 'fits' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileCode2 className="w-4 h-4" />}
              <span>{completedJob === 'fits' ? '32-Bit FITS Saved' : '32-Bit Scientific FITS'}</span>
            </button>

            <button
              id="export-tiff-neural"
              type="button"
              disabled={!!activeJob || stackCount === 0}
              onClick={() =>
                triggerDownload(
                  'tiff_proc',
                  `${backendUrl || ''}/api/export?format=tiff&processed=true`,
                  `AstroLink_Neural_16bit_${Date.now()}.tiff`
                )
              }
              className="h-11 px-4 rounded-xl border border-white/15 bg-white/[0.04] hover:bg-white/[0.08] flex items-center justify-center gap-2 text-xs font-medium disabled:opacity-40"
            >
              {activeJob === 'tiff_proc' ? <Loader2 className="w-4 h-4 animate-spin" /> : <FileText className="w-4 h-4" />}
              <span>{completedJob === 'tiff_proc' ? 'Neural TIFF Saved' : 'Neural-Graded 16-Bit TIFF'}</span>
            </button>
          </div>

          {/* Display PNG & Share WebP */}
          <div className="grid grid-cols-2 gap-2">
            <button
              id="export-png-display"
              type="button"
              disabled={!!activeJob || stackCount === 0}
              onClick={() =>
                triggerDownload(
                  'png',
                  `${backendUrl || ''}/api/export?format=png&processed=true`,
                  `AstroLink_Display_${Date.now()}.png`
                )
              }
              className="h-11 px-4 rounded-xl border border-white/10 bg-white/[0.02] hover:bg-white/[0.06] flex items-center justify-center gap-2 text-xs font-medium disabled:opacity-40"
            >
              {activeJob === 'png' ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImageIcon className="w-4 h-4" />}
              <span>Save Display PNG</span>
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
      </div>
    </div>
  );
}
