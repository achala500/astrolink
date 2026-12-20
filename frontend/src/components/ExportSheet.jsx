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
  HardDrive,
  RotateCcw,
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
  isStandalone,
  onExportLocal,
  onUpdateAutosave,
  onResumeCheckpoint,
}) {
  const [activeJob, setActiveJob] = useState(null);
  const [completedJob, setCompletedJob] = useState(null);
  const [errorMsg, setErrorMsg] = useState(null);

  if (!isOpen) return null;

  const stackCount = telemetry?.stackCount ?? 0;
  const totalExp = telemetry?.totalExp ?? 0;
  const fwhm = telemetry?.fwhm ?? 0;
  const snrGain = telemetry?.snrGain ?? 0;
  const autosave = telemetry?.autosave || null;
  const autosaveEnabled = autosave?.enabled ?? true;
  const checkpointInterval = autosave?.checkpointInterval ?? 5;
  const lastCheckpoint = autosave?.lastCheckpoint || autosave?.resumableCheckpoint || null;
  const hasResumable = Boolean(autosave?.hasResumableCheckpoint && lastCheckpoint);

  const handleToggleAutosave = async () => {
    if (isStandalone || !onUpdateAutosave) return;
    soundEngine.playClick();
    setErrorMsg(null);
    setActiveJob('autosave');
    try {
      await onUpdateAutosave({ enabled: !autosaveEnabled });
    } catch (err) {
      setErrorMsg(err.message || 'Could not update auto-save setting');
    } finally {
      setActiveJob(null);
    }
  };

  const handleIntervalChange = async (interval) => {
    if (isStandalone || !onUpdateAutosave) return;
    soundEngine.playClick();
    setErrorMsg(null);
    setActiveJob('autosave');
    try {
      await onUpdateAutosave({ checkpointInterval: interval });
    } catch (err) {
      setErrorMsg(err.message || 'Could not update checkpoint interval');
    } finally {
      setActiveJob(null);
    }
  };

  const handleResume = async () => {
    if (isStandalone || !onResumeCheckpoint) return;
    soundEngine.playClick();
    setErrorMsg(null);
    setActiveJob('resume');
    try {
      await onResumeCheckpoint();
      setCompletedJob('resume');
      soundEngine.playFrameCaptured();
      setTimeout(() => setCompletedJob(null), 2800);
    } catch (err) {
      setErrorMsg(err.message || 'Checkpoint resume failed');
    } finally {
      setActiveJob(null);
    }
  };

  const formatCheckpointTime = (isoStr) => {
    if (!isoStr) return '—';
    try {
      const d = new Date(isoStr);
      if (Number.isNaN(d.getTime())) return isoStr;
      return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch {
      return isoStr;
    }
  };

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
              <h2 className="text-sm font-semibold tracking-tight">Scientific & Photo Master Export</h2>
              <p className="font-instrument text-[10px] opacity-55">
                {isStandalone ? 'On-Device 16-Bit TIFF · Graded PNG & JPEG' : '32-Bit FITS · 16-Bit TIFF · Graded PNG & JPEG'}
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
            {gpsCoords ? `${gpsCoords.lat.toFixed(4)}°, ${gpsCoords.lon.toFixed(4)}°` : 'Set in Sky Map'}
          </span>
        </div>

        {/* Auto-Save & Crash-Recovery Checkpoints */}
        <div
          id="export-autosave-panel"
          className={`p-3.5 rounded-xl border space-y-2.5 text-xs ${
            isCrimson ? 'bg-black border-red-900/50 text-red-400' : 'bg-black/70 border-white/[0.08]'
          }`}
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <HardDrive className={`w-4 h-4 ${isCrimson ? 'text-red-500' : 'text-[#38B2AC]'}`} />
              <div>
                <div className="font-semibold text-xs">Disk Auto-Save & Checkpoints</div>
                <div className="font-instrument text-[10px] opacity-60">
                  {isStandalone
                    ? 'Requires local or cloud Python backend'
                    : `Saves raw subframes & 32-bit FITS every ${checkpointInterval} frames`}
                </div>
              </div>
            </div>

            <button
              id="export-autosave-toggle"
              type="button"
              role="switch"
              aria-checked={autosaveEnabled}
              disabled={isStandalone || activeJob === 'autosave'}
              onClick={handleToggleAutosave}
              className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors disabled:opacity-40 ${
                autosaveEnabled
                  ? isCrimson
                    ? 'bg-red-600 border-red-500'
                    : 'bg-[#38B2AC] border-[#38B2AC]'
                  : 'bg-white/10 border-white/20'
              }`}
              title={autosaveEnabled ? 'Disable Disk Auto-Save' : 'Enable Disk Auto-Save'}
            >
              <span
                className={`inline-block h-4 w-4 transform rounded-full bg-black transition-transform ${
                  autosaveEnabled ? 'translate-x-5' : 'translate-x-1'
                }`}
              />
            </button>
          </div>

          {!isStandalone && (
            <div className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.06]">
              <span className="font-instrument text-[10px] opacity-65">Checkpoint Interval</span>
              <div className="flex items-center gap-1">
                {[5, 10, 20].map((iv) => (
                  <button
                    key={iv}
                    type="button"
                    disabled={activeJob === 'autosave'}
                    onClick={() => handleIntervalChange(iv)}
                    className={`px-2 py-0.5 rounded-md font-instrument text-[10px] border transition-colors ${
                      checkpointInterval === iv
                        ? isCrimson
                          ? 'bg-red-600 text-black border-red-500 font-semibold'
                          : 'bg-[#E5A93C] text-black border-[#E5A93C] font-semibold'
                        : 'border-white/10 bg-white/[0.03] opacity-70 hover:opacity-100'
                    }`}
                  >
                    {iv}f
                  </button>
                ))}
              </div>
            </div>
          )}

          <div
            id="export-last-checkpoint"
            className="flex items-center justify-between gap-2 pt-1 border-t border-white/[0.06] text-[11px]"
          >
            <div className="min-w-0">
              <div className="font-instrument text-[10px] opacity-60">Last Checkpoint</div>
              {lastCheckpoint ? (
                <div className="font-instrument text-[11px] truncate">
                  {lastCheckpoint.targetName || 'Session'} · {lastCheckpoint.stackCount}f ·{' '}
                  {formatCheckpointTime(lastCheckpoint.savedAt)}
                </div>
              ) : (
                <div className="font-instrument text-[11px] opacity-50">No checkpoint saved yet</div>
              )}
            </div>

            {!isStandalone && hasResumable && (
              <button
                id="export-resume-checkpoint"
                type="button"
                disabled={!!activeJob}
                onClick={handleResume}
                className={`shrink-0 px-3 py-1.5 rounded-lg font-instrument text-[10px] font-semibold uppercase tracking-wider flex items-center gap-1.5 border transition-colors disabled:opacity-40 ${
                  completedJob === 'resume'
                    ? 'bg-[#38B2AC] text-black border-[#38B2AC]'
                    : isCrimson
                      ? 'bg-red-950/60 border-red-600/60 text-red-300 hover:bg-red-900/60'
                      : 'bg-white/[0.06] border-white/15 hover:bg-white/[0.12]'
                }`}
              >
                {activeJob === 'resume' ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : completedJob === 'resume' ? (
                  <Check className="w-3 h-3" />
                ) : (
                  <RotateCcw className="w-3 h-3" />
                )}
                <span>{completedJob === 'resume' ? 'Resumed' : 'Resume'}</span>
              </button>
            )}
          </div>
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
      </div>
    </div>
  );
}
