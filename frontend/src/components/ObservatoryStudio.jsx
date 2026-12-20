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
import ErrorBoundary from './ErrorBoundary';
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
  connectionState,
  onRetryLink,
  onUseBrowserEngine,
  onLicenseUpdated,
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

  const isUnlimited = telemetry?.license?.isUnlimited;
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
          className={`h-9 px-2.5 2xl:px-3 rounded-full flex items-center gap-1.5 border shadow-xl transition-all active:scale-95 ${
            isCrimson ? 'bg-black/95 border-red-900/50 text-red-400' : 'instrument-panel hover:border-white/25'
          }`}
          title="Offline Ed25519 License Status"
        >
          <KeyRound className={`w-3.5 h-3.5 ${isUnlimited ? 'text-[#38B2AC]' : 'text-[#E5A93C]'}`} />
          <span className="font-instrument text-[10px] font-semibold uppercase tracking-wider hidden 2xl:inline">
            {isUnlimited ? 'PRO' : 'TRIAL'}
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
        isConnected={isConnected}
        connectionState={connectionState}
        onRetryLink={onRetryLink}
        onUseBrowserEngine={onUseBrowserEngine}
        isCrimson={isCrimson}
        audioEnabled={audioEnabled}
        onToggleAudio={() => setAudioEnabled(soundEngine.toggleSound())}
        gpsCoords={gpsCoords}
        onPlayWarning={handlePlayWarning}
      />

      {/* Non-Alarmist Studio Toast Notice */}
      {studioNotice && (
        <div
          className={`fixed left-1/2 -translate-x-1/2 z-50 px-4 py-2 rounded-full border instrument-panel font-instrument text-xs ${
            connectionState === 'offline' || connectionState === 'reconnecting' ? 'top-28' : 'top-20'
          } ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`}
        >
          {studioNotice}
        </div>
      )}

      {/* Hardware Optical Viewport */}
      <ErrorBoundary variant="panel" regionName="Optical Viewport" isCrimson={isCrimson} onReset={onResetStack}>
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
          beforeAfter={beforeAfter}
          starPsf={starPsf}
          loadingPsf={loadingPsf}
          onInspectStar={onInspectStar}
          onClearStarPsf={onClearStarPsf}
          referencePreviewUrl={referencePreviewUrl}
          onRequestReferencePreview={onRequestReferencePreview}
        />
      </ErrorBoundary>

      {/* Collapsible Plain-Language & Pro Photo Editor */}
      <ErrorBoundary variant="panel" regionName="Photo Editor" isCrimson={isCrimson} onReset={() => setGradingOpen(false)}>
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
      </ErrorBoundary>

      {/* Collapsible Subframe Quality Ledger */}
      <ErrorBoundary variant="panel" regionName="Subframe Ledger" isCrimson={isCrimson} onReset={() => setLedgerOpen(false)}>
        <SubframeLedger
          isOpen={ledgerOpen}
          onClose={() => setLedgerOpen(false)}
          isCrimson={isCrimson}
          subframes={telemetry?.subframes || []}
          rejectedCount={telemetry?.rejectedFrames || 0}
        />
      </ErrorBoundary>

      {/* Floating Ergonomic Dock */}
      <Dock
        isRunning={isRunning}
        connectionState={connectionState}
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
        connectionState={connectionState}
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
        connectionState={connectionState}
        onUseBrowserEngine={onUseBrowserEngine}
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
        onLicenseUpdated={onLicenseUpdated}
      />
    </div>
  );
}
