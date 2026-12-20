import React, { useState, useEffect } from 'react';
import { ShieldCheck, KeyRound, X, CheckCircle2, Sparkles } from 'lucide-react';
import { soundEngine } from '../utils/audio';
import { authFetch } from '../utils/authClient';

// Repository example offline Ed25519 lifetime key from example_license.key
const EXAMPLE_LIFETIME_KEY =
  'eyJsaWNlbnNlZSI6IkFzdHJvTGluayBGaWVsZCBFeHBsb3JlciIsInRpZXIiOiJsaWZldGltZSIsInNpZ25hdHVyZSI6Ik9zVUZZSURSdnpvd1hESVlNb3ZhU3FPUG4rWllPQ1M1S0Q2em5Id1FvS0thT1B1WVJYVXNRTXYzVW1yeU1EeDFudkNmQjRsZzJkbmNmaDBNdUwvUUNBPT0ifQ==';

export default function LicenseModal({ isOpen, onClose, isCrimson, backendUrl, onLicenseUpdated }) {
  const [licenseStatus, setLicenseStatus] = useState(null);
  const [keyInput, setKeyInput] = useState('');
  const [errorMsg, setErrorMsg] = useState(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOpen) return undefined;
    let cancelled = false;
    authFetch(`${backendUrl || ''}/api/license`)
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
      const res = await authFetch(
        `${backendUrl || ''}/api/license/activate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: clean }),
        },
        { admin: true }
      );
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
      const res = await authFetch(
        `${backendUrl || ''}/api/license/deactivate`,
        { method: 'POST' },
        { admin: true }
      );
      const data = await res.json();
      if (res.ok) {
        setLicenseStatus(data.license);
        if (onLicenseUpdated) onLicenseUpdated(data.license);
      } else {
        setErrorMsg(data.detail || 'Administrator authorization required.');
      }
    } finally {
      setBusy(false);
    }
  };

  const isUnlimited = licenseStatus?.isUnlimited;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div
        className={`relative w-full max-w-md rounded-2xl p-6 border shadow-2xl space-y-5 ${
          isCrimson ? 'bg-black border-red-900/60 text-red-400' : 'instrument-panel text-[#F4F3EF]'
        }`}
      >
        <div className="flex items-center justify-between pb-3 border-b border-white/[0.08]">
          <div className="flex items-center gap-2.5">
            <KeyRound className={`w-5 h-5 ${isCrimson ? 'text-red-500' : 'text-[#E5A93C]'}`} />
            <div>
              <h2 className="text-sm font-semibold tracking-tight">Ed25519 Offline License</h2>
              <p className="font-instrument text-[10px] opacity-55">100% Asymmetric Verification · Zero Network Pings</p>
            </div>
          </div>
          <button
            id="license-modal-close"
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

        <div className="p-4 rounded-xl border border-white/[0.08] bg-white/[0.02] space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="label-micro opacity-60">ACTIVE TIER</span>
            <span
              className={`px-2 py-0.5 rounded font-instrument text-[10px] uppercase ${
                isUnlimited
                  ? isCrimson
                    ? 'bg-red-600 text-black'
                    : 'bg-[#38B2AC]/20 text-[#38B2AC]'
                  : 'bg-[#E5A93C]/20 text-[#E5A93C]'
              }`}
            >
              {isUnlimited ? 'UNLIMITED PRO' : `TRIAL (${licenseStatus?.maxFrames ?? 10} FRAMES)`}
            </span>
          </div>
          <div className="text-xs font-medium">{licenseStatus?.licensee || 'Unregistered Field User'}</div>
        </div>

        {isUnlimited ? (
          <div className="space-y-3">
            <div className="p-3 rounded-xl bg-[#38B2AC]/10 border border-[#38B2AC]/30 flex items-center gap-2 text-xs">
              <CheckCircle2 className="w-4 h-4 text-[#38B2AC]" />
              <span>Unlimited session stacking unlocked offline.</span>
            </div>
            <button
              type="button"
              onClick={handleDeactivate}
              disabled={busy}
              className="w-full h-10 rounded-xl border border-white/15 hover:bg-white/5 text-xs font-medium"
            >
              Revert to Community Trial
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            <textarea
              id="license-key-input"
              rows={3}
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="Paste base64 Ed25519 AstroLink license key..."
              className="w-full p-3 rounded-xl bg-black/80 border border-white/15 font-instrument text-[11px] outline-none focus:border-[#E5A93C]/60 resize-none"
            />
            {errorMsg && <p className="text-xs text-[#D93829] font-instrument">{errorMsg}</p>}

            <div className="flex gap-2">
              <button
                id="license-activate-btn"
                type="button"
                disabled={busy || !keyInput.trim()}
                onClick={() => activateKey(keyInput)}
                className={`flex-1 h-10 rounded-xl text-xs font-semibold uppercase tracking-wider disabled:opacity-40 ${
                  isCrimson ? 'bg-red-600 text-black' : 'bg-[#E5A93C] text-black hover:bg-[#efc064]'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5 inline mr-1.5" />
                Verify Offline
              </button>
              <button
                id="license-load-example"
                type="button"
                disabled={busy}
                onClick={() => {
                  setKeyInput(EXAMPLE_LIFETIME_KEY);
                }}
                className="px-3 h-10 rounded-xl border border-white/15 hover:bg-white/5 text-xs flex items-center gap-1"
                title="Paste Demo Key Format"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>Paste Key</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
