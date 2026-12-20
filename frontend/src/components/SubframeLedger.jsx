import React from 'react';
import { X, CheckCircle2, AlertTriangle, Activity } from 'lucide-react';
import { soundEngine } from '../utils/audio';

export default function SubframeLedger({
  isOpen,
  onClose,
  isCrimson,
  subframes = [],
  rejectedCount = 0,
}) {
  if (!isOpen) return null;

  const rows = [...subframes].reverse();

  return (
    <aside
      aria-label="Subframe Quality Ledger"
      className={`fixed top-20 left-4 bottom-24 z-40 w-[92vw] max-w-md rounded-2xl border shadow-2xl flex flex-col overflow-hidden spring-transition ${
        isCrimson
          ? 'bg-black/95 border-red-900/50 text-red-400'
          : 'instrument-panel text-ink'
      }`}
    >
      <div className="px-4 py-3.5 border-b border-line/[0.08] flex items-center justify-between flex-shrink-0">
        <div className="flex items-center gap-2">
          <Activity className={`w-4 h-4 ${isCrimson ? 'text-red-500' : 'text-secondary'}`} />
          <div>
            <h2 className="text-xs font-semibold uppercase tracking-wider">Subframe Ledger</h2>
            <p className="font-instrument text-[10px] opacity-55">
              {subframes.length} logged · {rejectedCount} rejected by gates
            </p>
          </div>
        </div>
        <button
          id="ledger-close"
          type="button"
          onClick={() => {
            soundEngine.playClick();
            onClose();
          }}
          className="p-1.5 rounded-lg hover:bg-surface/10 opacity-60 hover:opacity-100"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {rows.length === 0 ? (
          <div className="h-full min-h-[200px] flex flex-col items-center justify-center text-center px-6 opacity-50">
            <span className="font-instrument text-[11px] uppercase tracking-wider mb-1">
              Ledger Empty
            </span>
            <p className="text-xs">
              Drop FITS/RAW files, shoot with your Phone Camera, or pick a live folder to track per-frame quality weights,
              drift vectors, and outlier clipping.
            </p>
          </div>
        ) : (
          rows.map((item) => {
            const accepted = item.status === 'accepted';
            return (
              <div
                key={`${item.index}-${item.filename}`}
                className="p-3 rounded-xl border border-line/[0.07] bg-surface/[0.02] space-y-1.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    {accepted ? (
                      <CheckCircle2 className={`w-3.5 h-3.5 flex-shrink-0 ${isCrimson ? 'text-red-400' : 'text-secondary'}`} />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 flex-shrink-0 text-accent" />
                    )}
                    <span className="font-instrument text-[11px] font-semibold truncate">
                      #{String(item.index).padStart(2, '0')} · {item.filename}
                    </span>
                  </div>
                  <span
                    className={`px-2 py-0.5 rounded font-instrument text-[10px] ${
                      accepted
                        ? isCrimson
                          ? 'bg-red-950/60 text-red-300'
                          : 'bg-secondary/15 text-secondary'
                        : 'bg-accent/15 text-accent'
                    }`}
                  >
                    {accepted ? `SCORE ${item.score}` : 'REJECTED'}
                  </span>
                </div>

                {accepted ? (
                  <div className="grid grid-cols-4 gap-2 pt-1 font-instrument text-[10px] opacity-75">
                    <div>
                      <span className="opacity-50 block">WEIGHT</span>
                      <span>w={item.weight}</span>
                    </div>
                    <div>
                      <span className="opacity-50 block">FWHM</span>
                      <span>{item.fwhm}px</span>
                    </div>
                    <div>
                      <span className="opacity-50 block">DRIFT</span>
                      <span>{item.drift?.[0] ?? 0},{item.drift?.[1] ?? 0}</span>
                    </div>
                    <div>
                      <span className="opacity-50 block">LATENCY</span>
                      <span>{item.computeMs}ms</span>
                    </div>
                  </div>
                ) : (
                  <div className="font-instrument text-[10px] text-accent/80">
                    Gate: {item.reason} (ecc={item.eccentricity})
                  </div>
                )}

                {accepted && (item.clippedPixels > 0 || item.satellitePixels > 0) && (
                  <div className="font-instrument text-[10px] opacity-65 pt-0.5">
                    Excised: {item.clippedPixels} sigma outliers · {item.satellitePixels} streak px
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
