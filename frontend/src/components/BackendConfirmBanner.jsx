import React from 'react';
import { ShieldAlert, Check, X } from 'lucide-react';
import { getBackendOrigin } from '../utils/backendUrl';

export default function BackendConfirmBanner({
  pendingUrl,
  isCrimson,
  onConfirm,
  onReject,
}) {
  if (!pendingUrl) return null;

  const targetOrigin = getBackendOrigin(pendingUrl) || pendingUrl;
  const showFullUrl = pendingUrl !== targetOrigin;

  return (
    <div
      id="backend-confirm-banner"
      role="alertdialog"
      aria-labelledby="backend-confirm-title"
      aria-describedby="backend-confirm-desc"
      className="fixed top-16 left-1/2 -translate-x-1/2 z-[60] w-[calc(100%-2rem)] max-w-xl"
    >
      <div
        className={`rounded-2xl p-4 border shadow-2xl backdrop-blur-md space-y-3 ${
          isCrimson
            ? 'bg-black/95 border-red-700/80 text-red-300'
            : 'bg-black/95 border-[#E5A93C]/60 text-[#F4F3EF]'
        }`}
      >
        <div className="flex items-start gap-3">
          <ShieldAlert
            className={`w-5 h-5 flex-shrink-0 mt-0.5 ${
              isCrimson ? 'text-red-500' : 'text-[#E5A93C]'
            }`}
          />
          <div className="space-y-1 flex-1 min-w-0">
            <h3 id="backend-confirm-title" className="text-xs font-semibold tracking-tight">
              Confirm External Backend Host
            </h3>
            <p id="backend-confirm-desc" className="text-[11px] opacity-80 leading-relaxed">
              This link requested connecting AstroLink to an external server:
            </p>
            <div className="px-2.5 py-1.5 rounded-lg bg-white/[0.06] border border-white/10 font-instrument text-[11px] break-all">
              <span className={isCrimson ? 'text-red-400 font-semibold' : 'text-[#E5A93C] font-semibold'}>
                {targetOrigin}
              </span>
              {showFullUrl && (
                <span className="opacity-70">{pendingUrl.slice(targetOrigin.length)}</span>
              )}
            </div>
            <p className="text-[10px] opacity-65 leading-relaxed">
              Confirming will route API requests, WebSocket traffic, and camera-agent script downloads to this host and remember it for future sessions.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-end gap-2">
          <button
            id="backend-confirm-reject"
            type="button"
            onClick={onReject}
            className="px-3.5 py-1.5 rounded-lg border border-white/15 bg-white/[0.04] hover:bg-white/[0.09] text-[11px] font-medium flex items-center gap-1.5"
          >
            <X className="w-3.5 h-3.5" />
            <span>Dismiss</span>
          </button>
          <button
            id="backend-confirm-accept"
            type="button"
            onClick={onConfirm}
            className={`px-3.5 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 ${
              isCrimson
                ? 'bg-red-600 text-black hover:bg-red-500'
                : 'bg-[#E5A93C] text-black hover:bg-[#f0b84d]'
            }`}
          >
            <Check className="w-3.5 h-3.5" />
            <span>Trust &amp; Connect</span>
          </button>
        </div>
      </div>
    </div>
  );
}
