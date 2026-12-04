import React, { useState, useEffect, useCallback } from 'react';
import {
  Camera,
  X,
  Usb,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  HardDrive,
  ShieldCheck,
} from 'lucide-react';
import { soundEngine } from '../utils/audio';

export default function CameraModal({ isOpen, onClose, isCrimson, backendUrl }) {
  const [detectedCameras, setDetectedCameras] = useState([]);
  const [isScanning, setIsScanning] = useState(false);
  const [activeTab, setActiveTab] = useState('status');

  const scanCameras = useCallback(async () => {
    setIsScanning(true);
    soundEngine.playClick();
    try {
      const res = await fetch(`${backendUrl || ''}/api/camera/detect`);
      if (res.ok) {
        const data = await res.json();
        setDetectedCameras(data.cameras || []);
      }
    } catch {
      // Offline fallback
    } finally {
      setIsScanning(false);
    }
  }, [backendUrl]);

  useEffect(() => {
    if (!isOpen) return undefined;
    let cancelled = false;
    fetch(`${backendUrl || ''}/api/camera/detect`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setDetectedCameras(data.cameras || []);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, backendUrl]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div
        className={`relative w-full max-w-lg rounded-2xl p-6 border shadow-2xl max-h-[90vh] flex flex-col ${
          isCrimson ? 'bg-black border-red-900/60 text-red-400' : 'instrument-panel text-[#F4F3EF]'
        }`}
      >
        <div className="flex items-center justify-between pb-4 border-b border-white/[0.08] flex-shrink-0">
          <div className="flex items-center gap-2.5">
            <Camera className={`w-5 h-5 ${isCrimson ? 'text-red-500' : 'text-[#E5A93C]'}`} />
            <div>
              <h2 className="text-sm font-semibold tracking-tight">Camera & Hardware Hub</h2>
              <p className="font-instrument text-[10px] opacity-55">USB PTP (libgphoto2) & Hot-Folder Watch</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              soundEngine.playClick();
              onClose();
            }}
            className="p-1.5 rounded-lg hover:bg-white/10 opacity-65 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex gap-2 my-4 p-1 rounded-xl bg-white/[0.03] border border-white/[0.07] flex-shrink-0">
          {[
            { id: 'status', label: 'Detected USB' },
            { id: 'guide', label: 'Field Setup' },
            { id: 'agent', label: 'Remote Node' },
          ].map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                soundEngine.playClick();
                setActiveTab(tab.id);
              }}
              className={`flex-1 py-1.5 px-3 rounded-lg text-xs font-medium transition-all ${
                activeTab === tab.id
                  ? isCrimson
                    ? 'bg-red-600 text-black'
                    : 'bg-[#F4F3EF] text-black'
                  : 'opacity-60 hover:opacity-100'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {activeTab === 'status' && (
          <div className="flex-1 overflow-y-auto space-y-4 pr-1">
            <div className="flex items-center justify-between">
              <span className="label-micro opacity-60">CONNECTED CAMERAS</span>
              <button
                type="button"
                onClick={scanCameras}
                disabled={isScanning}
                className="flex items-center gap-1.5 px-3 py-1 rounded-lg text-[11px] font-medium bg-white/5 hover:bg-white/10 border border-white/10"
              >
                <RefreshCw className={`w-3 h-3 ${isScanning ? 'animate-spin' : ''}`} />
                <span>Re-scan USB</span>
              </button>
            </div>

            {detectedCameras.length > 0 ? (
              <div className="space-y-2">
                {detectedCameras.map((cam, idx) => (
                  <div
                    key={idx}
                    className="p-3.5 rounded-xl bg-white/[0.03] border border-white/[0.08] flex items-center justify-between"
                  >
                    <div className="flex items-center gap-3">
                      <CheckCircle2 className="w-4 h-4 text-[#38B2AC]" />
                      <div>
                        <div className="text-xs font-semibold">{cam.name}</div>
                        <div className="font-instrument text-[10px] opacity-60">
                          {cam.vendor} · {cam.connection_type.toUpperCase()}
                        </div>
                      </div>
                    </div>
                    <span className="px-2 py-0.5 rounded font-instrument text-[10px] bg-[#38B2AC]/15 text-[#38B2AC]">
                      READY
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="p-4 rounded-xl bg-[#E5A93C]/10 border border-[#E5A93C]/30 text-xs space-y-1">
                <div className="flex items-center gap-2 font-semibold text-[#E5A93C]">
                  <AlertCircle className="w-4 h-4" />
                  <span>No Direct USB Camera Detected</span>
                </div>
                <p className="text-[11px] opacity-80 leading-relaxed">
                  Plug your DSLR/Mirrorless (Canon, Nikon, Sony, Fuji) or astro camera into the
                  host station in Manual/Bulb mode, or drop FITS/RAW files directly onto the canvas.
                </p>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 pt-1">
              <div className="p-3 rounded-xl bg-white/[0.02] border border-white/[0.07]">
                <div className="flex items-center gap-1.5 text-xs font-medium mb-1">
                  <Usb className="w-3.5 h-3.5 text-[#E5A93C]" /> USB PTP Tether
                </div>
                <p className="text-[11px] opacity-60 leading-relaxed">
                  Shutter triggered directly via libgphoto2 with in-memory RAW buffer ingestion.
                </p>
              </div>

              <div className="p-3 rounded-xl bg-white/[0.02] border border-white/[0.07]">
                <div className="flex items-center gap-1.5 text-xs font-medium mb-1">
                  <HardDrive className="w-3.5 h-3.5 text-[#38B2AC]" /> Hot-Folder / SD
                </div>
                <p className="text-[11px] opacity-60 leading-relaxed">
                  Zero-copy ingestion from DCIM cards or N.I.N.A./ASIAIR capture folders.
                </p>
              </div>
            </div>
          </div>
        )}

        {activeTab === 'guide' && (
          <div className="flex-1 overflow-y-auto space-y-3 pr-1 text-xs">
            {[
              {
                n: '1',
                title: 'Connect Camera to Host via USB',
                body: 'Connect your camera via USB-C/mini-USB to the Raspberry Pi or field laptop running AstroLink.',
              },
              {
                n: '2',
                title: 'Join Station Hotspot on Tablet / Phone',
                body: 'Open http://astrolink.local:8080 in Safari or Chrome. HTTP 204 captive portal bypass keeps offline Wi-Fi connected.',
              },
              {
                n: '3',
                title: 'Stream & Grade Live',
                body: 'Each incoming RAW/FITS sub-exposure is aligned, stacked via West-Welford, and neural-denoised live.',
              },
            ].map((step) => (
              <div key={step.n} className="p-3.5 rounded-xl bg-white/[0.02] border border-white/[0.08] space-y-1">
                <div className="font-semibold flex items-center gap-2">
                  <span className="w-5 h-5 rounded-full bg-[#E5A93C] text-black flex items-center justify-center font-instrument text-[10px] font-bold">
                    {step.n}
                  </span>
                  <span>{step.title}</span>
                </div>
                <p className="text-[11px] opacity-70 pl-7 leading-relaxed">{step.body}</p>
              </div>
            ))}
          </div>
        )}

        {activeTab === 'agent' && (
          <div className="flex-1 overflow-y-auto space-y-3 pr-1 text-xs">
            <p className="text-[11px] opacity-75 leading-relaxed">
              Run the headless standalone bridge on any mount-side Raspberry Pi or Linux box:
            </p>
            <div className="p-3 rounded-xl bg-black border border-white/10 font-instrument text-[11px] select-all space-y-1">
              <div className="text-[#38B2AC]"># Auto-discover AstroLink station via mDNS:</div>
              <div>python astrolink_camera_agent.py</div>
            </div>
            <div className="p-3 rounded-xl bg-black border border-white/10 font-instrument text-[11px] select-all space-y-1">
              <div className="text-[#38B2AC]"># Watch specific capture directory / DCIM:</div>
              <div>python astrolink_camera_agent.py --watch /media/pi/CANON/DCIM</div>
            </div>
            <div className="p-3 rounded-xl bg-[#38B2AC]/10 border border-[#38B2AC]/25 text-[11px] flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 flex-shrink-0 text-[#38B2AC]" />
              <span>100% Offline & Headless — zero external internet required.</span>
            </div>
          </div>
        )}

        <div className="pt-4 mt-2 border-t border-white/[0.08] flex items-center justify-between flex-shrink-0">
          <span className="font-instrument text-[10px] opacity-50">astrolink.local:8080</span>
          <button
            type="button"
            onClick={() => {
              soundEngine.playClick();
              onClose();
            }}
            className={`px-5 py-2 rounded-full font-semibold text-xs uppercase tracking-wider ${
              isCrimson ? 'bg-red-600 text-black' : 'bg-[#F4F3EF] text-black hover:bg-white'
            }`}
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
