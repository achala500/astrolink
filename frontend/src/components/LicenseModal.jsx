import React, { useState, useEffect } from 'react';
import { ShieldCheck, KeyRound, X, Check, CheckCircle2, ExternalLink } from 'lucide-react';
import { soundEngine } from '../utils/audio';

const PRO_CHECKOUT_URL =
  import.meta.env.VITE_PRO_CHECKOUT_URL || 'https://astrolink.space/pro';

export default function LicenseModal({
  isOpen,
  onClose,
  isCrimson,
  backendUrl,
  stackCount = 0,
  onLicenseUpdated,
}) {
  const [licenseStatus, setLicenseStatus] = useState(null);
  const [keyInput, setKeyInput] = useState('');
  const [errorMsg, setErrorMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOpen) return undefined;
    let cancelled = false;
    fetch(`${backendUrl || ''}/api/license`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (!cancelled && data) {
          setLicenseStatus(data);
          setErrorMsg(null);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, backendUrl]);

  if (!isOpen) return null;

  const activateKey = async (keyValue) => {
    const clean = (keyValue || keyInput).trim();
    if (!clean) return;
    setBusy(true);
    setErrorMsg(null);
    soundEngine.playClick();

    try {
      const res = await fetch(`${backendUrl || ''}/api/license/activate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: clean }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrorMsg(data.detail || 'Invalid Ed25519 signature.');
      } else {
        setLicenseStatus(data.license);
        setKeyInput('');
        soundEngine.playFrameCaptured();
        if (onLicenseUpdated) onLicenseUpdated(data.license);
      }
    } catch (err) {
      setErrorMsg(err.message || 'Activation request failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeactivate = async () => {
    setBusy(true);
    soundEngine.playClick();
    try {
      const res = await fetch(`${backendUrl || ''}/api/license/deactivate`, { method: 'POST' });
      const data = await res.json();
      if (res.ok) {
        setLicenseStatus(data.license);
        if (onLicenseUpdated) onLicenseUpdated(data.license);
      }
    } finally {
      setBusy(false);
    }
  };

  const isUnlimited = Boolean(licenseStatus?.isUnlimited);
  const maxFrames = licenseStatus?.maxFrames ?? 10;
  const usedFrames = Math.min(stackCount, maxFrames);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div
        id="license-modal-dialog"
        role="dialog"
        aria-labelledby="license-modal-title"
        className={`relative w-full max-w-[600px] max-h-[92vh] overflow-y-auto rounded-2xl p-5 sm:p-6 border shadow-2xl flex flex-col gap-4 ${
          isCrimson ? 'bg-black border-red-900/60 text-red-400' : 'instrument-panel text-[#F4F3EF]'
        }`}
      >
        {/* Modal Header */}
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-2.5">
            <KeyRound className={`w-5 h-5 mt-0.5 shrink-0 ${isCrimson ? 'text-red-500' : 'text-[#E5A93C]'}`} />
            <div>
              <h2 id="license-modal-title" className="text-lg font-semibold tracking-tight leading-snug">
                Ed25519 Offline License
              </h2>
              <p className="font-instrument text-[11px] opacity-60 mt-0.5">
                100% Asymmetric Verification · Zero Network Pings
              </p>
            </div>
          </div>
          <button
            id="license-modal-close"
            type="button"
            aria-label="Close modal"
            onClick={() => {
              soundEngine.playClick();
              onClose();
            }}
            className="w-8 h-8 rounded-lg flex items-center justify-center hover:bg-white/10 opacity-65 hover:opacity-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* 1. Active Tier Summary Row */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 rounded-xl bg-black/75 border border-white/10">
          <div className="flex items-center gap-2.5">
            <span className="label-micro opacity-60">ACTIVE TIER</span>
            <span
              className={`px-2 py-0.5 rounded font-instrument text-[10px] uppercase border ${
                isUnlimited
                  ? isCrimson
                    ? 'bg-red-600/20 border-red-600/50 text-red-400'
                    : 'bg-[#38B2AC]/15 border-[#38B2AC]/35 text-[#38B2AC]'
                  : isCrimson
                    ? 'bg-red-600/15 border-red-600/40 text-red-400'
                    : 'bg-[#E5A93C]/15 border-[#E5A93C]/40 text-[#E5A93C]'
              }`}
            >
              {isUnlimited ? 'UNLIMITED PRO' : `TRIAL (${usedFrames}/${maxFrames} FRAMES)`}
            </span>
          </div>
          <span className="text-xs opacity-75">{licenseStatus?.licensee || 'Unregistered Field User'}</span>
        </div>

        {isUnlimited ? (
          <div className="space-y-3">
            <div
              className={`p-3.5 rounded-xl border flex items-center gap-2.5 text-xs ${
                isCrimson
                  ? 'bg-red-950/30 border-red-800/50 text-red-300'
                  : 'bg-[#38B2AC]/10 border-[#38B2AC]/30 text-[#F4F3EF]'
              }`}
            >
              <CheckCircle2 className={`w-4 h-4 shrink-0 ${isCrimson ? 'text-red-400' : 'text-[#38B2AC]'}`} />
              <span>Unlimited session stacking unlocked offline.</span>
            </div>
            <button
              id="license-deactivate-btn"
              type="button"
              onClick={handleDeactivate}
              disabled={busy}
              className="w-full h-10 rounded-xl border border-white/15 hover:bg-white/5 text-xs font-medium transition-colors"
            >
              Revert to Community Trial
            </button>
          </div>
        ) : (
          <>
            {/* 2. Two-Column Comparison Panel */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {/* Left Column: Community Trial */}
              <div className="rounded-xl bg-black/75 border border-white/10 p-4 flex flex-col justify-between gap-4">
                <div>
                  <h3 className="text-sm font-medium">Community Trial</h3>
                  <ul className="mt-3 space-y-2.5 text-xs opacity-75">
                    <li className="flex items-center gap-2">
                      <Check className="w-3.5 h-3.5 shrink-0 opacity-70" />
                      <span>{maxFrames} frames per session</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-3.5 h-3.5 shrink-0 opacity-70" />
                      <span>Live preview</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <Check className="w-3.5 h-3.5 shrink-0 opacity-70" />
                      <span>Standard export</span>
                    </li>
                  </ul>
                </div>
                <div className="pt-2.5 border-t border-white/[0.06] font-instrument text-[10px] tracking-wider uppercase opacity-55">
                  CURRENTLY ACTIVE
                </div>
              </div>

              {/* Right Column: AstroLink Pro */}
              <div
                className={`rounded-xl bg-black/90 p-4 flex flex-col justify-between gap-4 border ${
                  isCrimson
                    ? 'border-red-600/60 shadow-[0_0_24px_-6px_rgba(239,68,68,0.22)]'
                    : 'border-[#E5A93C]/45 shadow-[0_0_24px_-6px_rgba(229,169,60,0.2)]'
                }`}
              >
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h3 className={`text-sm font-semibold ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`}>
                      AstroLink Pro
                    </h3>
                    <span
                      className={`px-1.5 py-0.5 rounded font-instrument text-[10px] uppercase border ${
                        isCrimson
                          ? 'bg-red-950/60 border-red-700/60 text-red-400'
                          : 'bg-[#38B2AC]/10 border-[#38B2AC]/35 text-[#38B2AC]'
                      }`}
                    >
                      LIFETIME
                    </span>
                  </div>
                  <ul className="mt-3 space-y-2.5 text-xs">
                    <li className="flex items-center gap-2">
                      <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`} />
                      <span>Unlimited session stacking</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`} />
                      <span>Full RAW/FITS batch ingestion</span>
                    </li>
                    <li className="flex items-center gap-2">
                      <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${isCrimson ? 'text-red-400' : 'text-[#E5A93C]'}`} />
                      <span>100% offline lifetime Ed25519 key</span>
                    </li>
                  </ul>
                </div>

                <a
                  id="license-pro-checkout-link"
                  href={PRO_CHECKOUT_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={() => soundEngine.playClick()}
                  className={`w-full py-2 px-3 rounded-lg font-instrument text-xs font-semibold flex items-center justify-center gap-2 transition-all active:scale-[0.98] ${
                    isCrimson
                      ? 'bg-red-600 text-black hover:bg-red-500'
                      : 'bg-[#E5A93C] text-black hover:bg-[#efc064]'
                  }`}
                >
                  <span>Get AstroLink Pro</span>
                  <ExternalLink className="w-3.5 h-3.5" />
                </a>
              </div>
            </div>

            {/* 3. Already have a key? Section */}
            <div className="pt-3 border-t border-white/10 flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="license-key-input" className="font-instrument text-[11px] opacity-85">
                  Already have a key?
                </label>
                {errorMsg && (
                  <span id="license-verify-error" className="text-[11px] text-[#D93829] font-instrument">
                    {errorMsg}
                  </span>
                )}
              </div>

              <textarea
                id="license-key-input"
                rows={2}
                value={keyInput}
                onChange={(e) => setKeyInput(e.target.value)}
                placeholder="Paste base64 Ed25519 AstroLink license key..."
                className="w-full p-3 rounded-xl bg-black/80 border border-white/15 font-instrument text-[11px] outline-none focus:border-[#E5A93C]/60 resize-none"
              />

              <button
                id="license-activate-btn"
                type="button"
                disabled={busy || !keyInput.trim()}
                onClick={() => activateKey(keyInput)}
                className={`w-full h-10 rounded-xl border text-xs font-instrument font-medium flex items-center justify-center gap-2 transition-all disabled:opacity-40 active:scale-[0.99] ${
                  isCrimson
                    ? 'bg-red-950/40 border-red-700/60 text-red-300 hover:bg-red-900/40'
                    : 'bg-white/[0.06] border-white/15 text-[#F4F3EF] hover:bg-white/[0.11]'
                }`}
              >
                <ShieldCheck className={`w-4 h-4 ${isCrimson ? 'text-red-400' : 'text-[#38B2AC]'}`} />
                <span>Verify Offline</span>
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
