import React, { useState, useCallback } from 'react';
import { ArrowLeft, Camera, Compass, KeyRound, Smartphone, User } from 'lucide-react';
import DynamicIsland from './DynamicIsland';
import Viewport from './Viewport';
import Dock from './Dock';
import PhotoEditorPanel from './PhotoEditorPanel';
import SubframeLedger from './SubframeLedger';
import SessionSheet from './SessionSheet';
import ExportSheet from './ExportSheet';
import FeedbackSheet from './FeedbackSheet';
import AuthModal from './AuthModal';
import CameraModal from './CameraModal';
import LicenseModal from './LicenseModal';
import { soundEngine } from '../utils/audio';

export default function ObservatoryStudio({
  isCrimson,
  onToggleCrimson,
  onBackEditorial,
  onOpenSkyMap,
  onOpenPhoneCamera,
  telemetry,
  isConnected,
  isStandalone,
  previewUrl,
  gpsCoords,
  backendUrl,
  isRunning,
  exposureSeconds,
  setExposureSeconds,
  frameCount,
  setFrameCount,
  delaySeconds,
  setDelaySeconds,
  iso,
  setIso,
  bulbMode,
  setBulbMode,
  onStartSequence,
  onStopSequence,
  onResetStack,
  onUploadFiles,
  onUpdateRenderSettings,
  onAutoEnhance,
  onUndo,
  onRedo,
  canUndo,
  canRedo,
  onUploadCalibration,
  onClearCalibration,
  onSaveMetadata,
  onSaveBackendUrl,
  onMountConnected,
  onExportLocal,
  folderWatchActive,
  folderWatchName,
  onToggleFolderWatch,
  studioNotice,
  starPsf,
  loadingPsf,
  onInspectStar,
  onClearStarPsf,
  referencePreviewUrl,
  onRequestReferencePreview,
}) {
  const [audioEnabled, setAudioEnabled] = useState(true);
  const [gradingOpen, setGradingOpen] = useState(false);
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [beforeAfter, setBeforeAfter] = useState(false);
  const [sessionSheetOpen, setSessionSheetOpen] = useState(false);
  const [exportSheetOpen, setExportSheetOpen] = useState(false);
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [cameraModalOpen, setCameraModalOpen] = useState(false);
  const [licenseModalOpen, setLicenseModalOpen] = useState(false);

  const handlePlayWarning = useCallback(() => {
    soundEngine.playWarning();
  }, []);

  const isUnlimited = Boolean(telemetry?.license?.isUnlimited);
  const maxTrialFrames = telemetry?.license?.maxFrames ?? 10;
  const stackCount = telemetry?.stackCount ?? 0;
  const trialUsed = Math.min(stackCount, maxTrialFrames);
  const activeTargetObj = telemetry?.sessionMetadata?.objectName;

  return (
    <div
      className={`fixed inset-0 w-full h-[100dvh] overflow-hidden select-none ${
        isCrimson ? 'theme-crimson bg-black text-red-500' : 'bg-black text-[#F4F3EF]'
      }`}
    >
      {/* Top Studio Control Bar (Top-Left) */}
      <div className="fixed top-4 left-4 z-40 flex items-center gap-1.5">
        <button
          id="studio-back-editorial"
          type="button"
          onClick={() => {
            soundEngine.playClick();
            onBackEditorial();
          }}
          className={`h-9 px-2.5 2xl:px-3 rounded-full flex items-center gap-1.5 border shadow-xl transition-all active:scale-95 ${
            isCrimson ? 'bg-black/95 border-red-900/50 text-red-400' : 'instrument-panel hover:border-white/25'
          }`}
          title="Return to Observatory Home"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span className="font-instrument text-[10px] font-semibold uppercase tracking-wider hidden 2xl:inline">
            Home
          </span>
        </button>

        <button
          id="studio-camera-hub"
          type="button"
          onClick={() => {
            soundEngine.playClick();
            setCameraModalOpen(true);
          }}
          className={`h-9 px-2.5 2xl:px-3 rounded-full flex items-center gap-1.5 border shadow-xl transition-all active:scale-95 ${
            isCrimson ? 'bg-black/95 border-red-900/50 text-red-400' : 'instrument-panel hover:border-white/25'
          }`}
          title="Devices, QR Pair, Calibration & Cloud Hub"
        >
          <Smartphone className={`w-3.5 h-3.5 ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`} />
          <span className="font-instrument text-[10px] font-semibold uppercase tracking-wider hidden 2xl:inline">
            Connect
          </span>
        </button>

        <button
          id="studio-open-skymap"
          type="button"
          onClick={() => {
            soundEngine.playClick();
            onOpenSkyMap();
          }}
          className={`h-9 px-2.5 2xl:px-3 rounded-full flex items-center gap-1.5 border shadow-xl transition-all active:scale-95 ${
            isCrimson ? 'bg-black/95 border-red-900/50 text-red-400' : 'instrument-panel hover:border-white/25'
          }`}
          title={activeTargetObj ? `Target: ${activeTargetObj}` : 'Real-Time Sky Map & Target Planner'}
        >
          <Compass className={`w-3.5 h-3.5 ${isCrimson ? 'text-red-400' : 'text-[#38B2AC]'}`} />
          <span className="font-instrument text-[10px] font-semibold uppercase tracking-wider hidden 2xl:inline">
            {activeTargetObj ? activeTargetObj.split(' ')[0] : 'Sky Map'}
          </span>
        </button>

        <button
          id="studio-open-phone-camera"
          type="button"
          onClick={() => {
            soundEngine.playClick();
            onOpenPhoneCamera();
          }}
          className={`h-9 w-9 rounded-full flex items-center justify-center border shadow-xl transition-all active:scale-95 ${
            isCrimson ? 'bg-black/95 border-red-900/50 text-red-400' : 'instrument-panel hover:border-white/25'
          }`}
          title="Open Phone Camera"
        >
          <Camera className="w-3.5 h-3.5" />
        </button>

        <button
          id="studio-open-license"
          type="button"
          onClick={() => {
            soundEngine.playClick();
            setLicenseModalOpen(true);
          }}
          className={`h-9 px-3 rounded-full flex items-center gap-1.5 border shadow-xl transition-all active:scale-95 ${
            isCrimson
              ? 'bg-black/95 border-red-700/70 text-red-400 hover:border-red-500'
              : isUnlimited
                ? 'instrument-panel hover:border-white/25'
                : 'bg-[#E5A93C]/15 border-[#E5A93C]/45 text-[#E5A93C] hover:bg-[#E5A93C]/20'
          }`}
          title={
            isUnlimited
              ? 'AstroLink Pro — Offline Ed25519 License Active'
              : `Community Trial (${trialUsed}/${maxTrialFrames} frames used) — Click to Upgrade`
          }
        >
          <KeyRound className={`w-3.5 h-3.5 ${isCrimson ? 'text-red-400' : isUnlimited ? 'text-[#38B2AC]' : 'text-[#E5A93C]'}`} />
          <span className="font-instrument text-[10px] font-semibold uppercase tracking-wider">
            {isUnlimited ? 'PRO' : `${trialUsed}/${maxTrialFrames} TRIAL`}
          </span>
        </button>

        <button
          id="studio-open-profile"
          type="button"
          onClick={() => {
            soundEngine.playClick();
            setAuthModalOpen(true);
          }}
          className={`h-9 w-9 rounded-full flex items-center justify-center border shadow-xl transition-all active:scale-95 ${
            isCrimson ? 'bg-black/95 border-red-900/50 text-red-400' : 'instrument-panel hover:border-white/25'
          }`}
          title="Observer & Optics Profile"
        >
          <User className="w-3.5 h-3.5 opacity-80" />
        </button>
      </div>

      {/* Dynamic Island Telemetry Capsule */}
      <DynamicIsland
        telemetry={telemetry}
        isConnected={isConnected || isStandalone}
        isCrimson={isCrimson}
        audioEnabled={audioEnabled}
        onToggleAudio={() => setAudioEnabled(soundEngine.toggleSound())}
        gpsCoords={gpsCoords}
        onPlayWarning={handlePlayWarning}
        onOpenLicense={() => setLicenseModalOpen(true)}
      />

      {/* Non-Alarmist Studio Toast Notice */}
      {studioNotice && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full border instrument-panel font-instrument text-xs text-[#E5A93C]">
          {studioNotice}
        </div>
      )}

      {/* Hardware Optical Viewport */}
      <Viewport
        previewUrl={previewUrl}
        telemetry={telemetry}
        isCrimson={isCrimson}
        gradingOpen={gradingOpen}
        onUploadFiles={onUploadFiles}
        onOpenPhoneCamera={onOpenPhoneCamera}
        onToggleFolderWatch={onToggleFolderWatch}
        onOpenSkyMap={onOpenSkyMap}
        onOpenConnections={() => setCameraModalOpen(true)}
        onOpenLicense={() => setLicenseModalOpen(true)}
        beforeAfter={beforeAfter}
        starPsf={starPsf}
        loadingPsf={loadingPsf}
        onInspectStar={onInspectStar}
        onClearStarPsf={onClearStarPsf}
        referencePreviewUrl={referencePreviewUrl}
        onRequestReferencePreview={onRequestReferencePreview}
      />

      {/* Collapsible Plain-Language & Pro Photo Editor */}
      <PhotoEditorPanel
        isOpen={gradingOpen}
        onClose={() => setGradingOpen(false)}
        isCrimson={isCrimson}
        renderSettings={telemetry?.renderSettings}
        histogram={telemetry?.histogram}
        neuralProvider={telemetry?.neuralProvider}
        computeMs={telemetry?.computeMs}
        canUndo={canUndo}
        canRedo={canRedo}
        beforeAfter={beforeAfter}
        onToggleBeforeAfter={() => setBeforeAfter((v) => !v)}
        onUndo={onUndo}
        onRedo={onRedo}
        onAutoEnhance={onAutoEnhance}
        onUpdateSettings={onUpdateRenderSettings}
      />

      {/* Collapsible Subframe Quality Ledger */}
      <SubframeLedger
        isOpen={ledgerOpen}
        onClose={() => setLedgerOpen(false)}
        isCrimson={isCrimson}
        subframes={telemetry?.subframes || []}
        rejectedCount={telemetry?.rejectedFrames || 0}
      />

      {/* Floating Ergonomic Dock */}
      <Dock
        isRunning={isRunning}
        onStartSequence={onStartSequence}
        onStopSequence={onStopSequence}
        onResetStack={onResetStack}
        onOpenSettings={() => setSessionSheetOpen(true)}
        onOpenExport={() => setExportSheetOpen(true)}
        onOpenSkyMap={onOpenSkyMap}
        onOpenPhoneCamera={onOpenPhoneCamera}
        isCrimson={isCrimson}
        onToggleCrimson={onToggleCrimson}
        gradingOpen={gradingOpen}
        onToggleGrading={() => setGradingOpen((v) => !v)}
        ledgerOpen={ledgerOpen}
        onToggleLedger={() => setLedgerOpen((v) => !v)}
      />

      {/* Modals & Sheets */}
      <SessionSheet
        isOpen={sessionSheetOpen}
        onClose={() => setSessionSheetOpen(false)}
        isCrimson={isCrimson}
        exposureSeconds={exposureSeconds}
        setExposureSeconds={setExposureSeconds}
        frameCount={frameCount}
        setFrameCount={setFrameCount}
        delaySeconds={delaySeconds}
        setDelaySeconds={setDelaySeconds}
        iso={iso}
        setIso={setIso}
        bulbMode={bulbMode}
        setBulbMode={setBulbMode}
        isRunning={isRunning}
        onStartSequence={onStartSequence}
        onStopSequence={onStopSequence}
        licenseStatus={telemetry?.license}
        stackCount={stackCount}
        onOpenLicense={() => {
          setSessionSheetOpen(false);
          setLicenseModalOpen(true);
        }}
      />

      <ExportSheet
        isOpen={exportSheetOpen}
        onClose={() => setExportSheetOpen(false)}
        isCrimson={isCrimson}
        telemetry={telemetry}
        gpsCoords={gpsCoords}
        backendUrl={backendUrl}
        previewUrl={previewUrl}
        isStandalone={isStandalone}
        onExportLocal={onExportLocal}
      />

      <FeedbackSheet isCrimson={isCrimson} backendUrl={backendUrl} />

      <AuthModal
        isOpen={authModalOpen}
        onClose={() => setAuthModalOpen(false)}
        isCrimson={isCrimson}
        onSaveMetadata={onSaveMetadata}
      />

      <CameraModal
        isOpen={cameraModalOpen}
        onClose={() => setCameraModalOpen(false)}
        isCrimson={isCrimson}
        backendUrl={backendUrl}
        isStandalone={isStandalone}
        calibration={telemetry?.calibration}
        pairingStatus={telemetry?.pairing}
        mountStatus={telemetry?.mount}
        folderWatchActive={folderWatchActive}
        folderWatchName={folderWatchName}
        onOpenPhoneCamera={onOpenPhoneCamera}
        onToggleFolderWatch={onToggleFolderWatch}
        onUploadCalibration={onUploadCalibration}
        onClearCalibration={onClearCalibration}
        onSaveBackendUrl={onSaveBackendUrl}
        onMountConnected={onMountConnected}
      />

      <LicenseModal
        isOpen={licenseModalOpen}
        onClose={() => setLicenseModalOpen(false)}
        isCrimson={isCrimson}
        backendUrl={backendUrl}
        stackCount={stackCount}
      />
    </div>
  );
}
