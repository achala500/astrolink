import React, { useState, useEffect } from 'react';
import { User, X, LogOut, Mail, Lock, Cloud, Compass, Check } from 'lucide-react';
import {
  auth,
  googleProvider,
  isFirebaseConfigured,
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  onAuthStateChanged,
} from '../config/firebase';
import { soundEngine } from '../utils/audio';
import {
  getLocalApiToken,
  notifyAuthChanged,
  setLocalApiToken,
} from '../utils/authClient';

const PROFILE_STORAGE_KEY = 'astrolink_observer_profile';

export default function AuthModal({ isOpen, onClose, isCrimson, onSaveMetadata }) {
  const [user, setUser] = useState(null);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [isRegistering, setIsRegistering] = useState(false);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [localTokenInput, setLocalTokenInput] = useState(() => getLocalApiToken());
  const [tokenSaved, setTokenSaved] = useState(false);

  const [profile, setProfile] = useState(() => {
    try {
      const raw = localStorage.getItem(PROFILE_STORAGE_KEY);
      if (raw) return JSON.parse(raw);
    } catch {
      // Ignore storage parse error
    }
    return {
      observerName: '',
      sensorName: 'Phone / APS-C Camera',
      focalLengthMm: '50',
      siteName: 'Observing Site',
    };
  });

  useEffect(() => {
    if (!isFirebaseConfigured || !auth) return undefined;
    const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
    });
    return () => unsubscribe();
  }, []);

  if (!isOpen) return null;

  const handleSaveProfile = (e) => {
    e.preventDefault();
    soundEngine.playClick();
    try {
      localStorage.setItem(PROFILE_STORAGE_KEY, JSON.stringify(profile));
    } catch {
      // Ignore storage write error
    }
    if (onSaveMetadata) {
      onSaveMetadata({
        sensorName: profile.sensorName,
        focalLengthMm: Number(profile.focalLengthMm) || 50,
      });
    }
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 2000);
  };

  const handleGoogleSignIn = async () => {
    if (!auth || !googleProvider) return;
    setLoading(true);
    setError(null);
    soundEngine.playClick();
    try {
      await signInWithPopup(auth, googleProvider);
      notifyAuthChanged();
      onClose();
    } catch (err) {
      setError(err?.message || 'Google sign-in unavailable.');
    } finally {
      setLoading(false);
    }
  };

  const handleEmailAuth = async (e) => {
    e.preventDefault();
    if (!auth || !email || !password) return;
    setLoading(true);
    setError(null);
    soundEngine.playClick();
    try {
      if (isRegistering) {
        await createUserWithEmailAndPassword(auth, email, password);
      } else {
        await signInWithEmailAndPassword(auth, email, password);
      }
      notifyAuthChanged();
      onClose();
    } catch (err) {
      setError(err.message?.replace('Firebase: ', '') || 'Authentication failed');
    } finally {
      setLoading(false);
    }
  };

  const handleSignOut = async () => {
    if (!auth) return;
    soundEngine.playClick();
    await signOut(auth);
    notifyAuthChanged();
    onClose();
  };

  const handleSaveLocalToken = (e) => {
    e.preventDefault();
    soundEngine.playClick();
    setLocalApiToken(localTokenInput);
    setTokenSaved(true);
    setTimeout(() => setTokenSaved(false), 2000);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-md">
      <div
        className={`w-full max-w-md rounded-2xl border shadow-2xl p-6 max-h-[90vh] overflow-y-auto ${
          isCrimson
            ? 'bg-black border-red-900/60 text-red-400'
            : 'instrument-panel text-[#F4F3EF]'
        }`}
      >
        <div className="flex items-center justify-between mb-5 pb-3 border-b border-white/[0.08]">
          <div className="flex items-center gap-2.5">
            <User className={`w-5 h-5 ${isCrimson ? 'text-red-500' : 'text-[#E5A93C]'}`} />
            <div>
              <h2 className="text-sm font-semibold tracking-tight">Observer Profile & Optics</h2>
              <p className="font-instrument text-[10px] opacity-55">
                Stored locally in browser & FITS headers
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg hover:bg-white/10 opacity-65 hover:opacity-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Real Local Observer & Optics Setup */}
        <form onSubmit={handleSaveProfile} className="space-y-3 mb-5">
          <div>
            <label className="block label-micro opacity-60 mb-1">OBSERVER NAME</label>
            <input
              type="text"
              value={profile.observerName}
              onChange={(e) => setProfile((p) => ({ ...p, observerName: e.target.value }))}
              placeholder="e.g., Alex Mercer"
              className="w-full h-10 px-3 rounded-xl text-xs bg-black/70 border border-white/15 outline-none focus:border-[#E5A93C]"
            />
          </div>

          <div className="grid grid-cols-2 gap-2.5">
            <div>
              <label className="block label-micro opacity-60 mb-1">CAMERA / SENSOR</label>
              <input
                type="text"
                value={profile.sensorName}
                onChange={(e) => setProfile((p) => ({ ...p, sensorName: e.target.value }))}
                placeholder="e.g., Canon EOS R6"
                className="w-full h-10 px-3 rounded-xl text-xs bg-black/70 border border-white/15 outline-none focus:border-[#E5A93C]"
              />
            </div>
            <div>
              <label className="block label-micro opacity-60 mb-1">FOCAL LENGTH (MM)</label>
              <input
                type="number"
                min="1"
                max="6000"
                step="1"
                value={profile.focalLengthMm}
                onChange={(e) => setProfile((p) => ({ ...p, focalLengthMm: e.target.value }))}
                className="w-full h-10 px-3 rounded-xl text-xs font-instrument bg-black/70 border border-white/15 outline-none focus:border-[#E5A93C]"
              />
            </div>
          </div>

          <button
            type="submit"
            className={`w-full h-10 rounded-full flex items-center justify-center gap-2 font-semibold text-xs uppercase tracking-wider transition-all ${
              savedNotice
                ? 'bg-[#38B2AC] text-black'
                : isCrimson
                  ? 'bg-red-600 text-black'
                  : 'bg-[#E5A93C] text-black hover:bg-[#efc064]'
            }`}
          >
            {savedNotice ? <Check className="w-4 h-4" /> : <Compass className="w-4 h-4" />}
            <span>{savedNotice ? 'Profile Saved' : 'Save Observer & Optics'}</span>
          </button>
        </form>

        {/* Optional Firebase Cloud Sync (only when configured with real keys) */}
        {isFirebaseConfigured ? (
          user ? (
            <div className="space-y-3 pt-4 border-t border-white/[0.08]">
              <div className="p-3 rounded-xl bg-white/[0.03] border border-white/[0.08] flex items-center justify-between">
                <div className="overflow-hidden">
                  <p className="text-xs font-semibold truncate">{user.email || 'Authenticated Observer'}</p>
                  <p className="text-[10px] opacity-60 flex items-center gap-1">
                    <Cloud className="w-3 h-3 text-[#38B2AC]" />
                    <span>UID {user.uid.slice(0, 8)}</span>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleSignOut}
                  className="px-3 py-1.5 rounded-lg text-[11px] border border-red-500/40 text-red-400 hover:bg-red-950/30 flex items-center gap-1"
                >
                  <LogOut className="w-3 h-3" /> Sign Out
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3 pt-4 border-t border-white/[0.08]">
              <div className="label-micro opacity-55">CLOUD ACCOUNT SYNC</div>
              <button
                type="button"
                onClick={handleGoogleSignIn}
                disabled={loading}
                className="w-full h-10 rounded-full font-semibold text-xs uppercase tracking-wider bg-[#F4F3EF] text-black hover:bg-white"
              >
                Continue with Google
              </button>
              <form onSubmit={handleEmailAuth} className="space-y-2">
                <div className="relative">
                  <Mail className="absolute left-3 top-3 w-3.5 h-3.5 opacity-50" />
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="Astronomer Email"
                    className="w-full h-9 pl-9 pr-3 rounded-xl text-xs bg-black/70 border border-white/15 outline-none"
                  />
                </div>
                <div className="relative">
                  <Lock className="absolute left-3 top-3 w-3.5 h-3.5 opacity-50" />
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Password"
                    className="w-full h-9 pl-9 pr-3 rounded-xl text-xs bg-black/70 border border-white/15 outline-none"
                  />
                </div>
                {error && <p className="text-[11px] text-[#fca5a5] font-instrument">{error}</p>}
                <button
                  type="submit"
                  disabled={loading || !email || !password}
                  className="w-full h-9 rounded-full border border-white/15 bg-white/[0.05] text-xs font-semibold uppercase tracking-wider"
                >
                  {isRegistering ? 'Create Account' : 'Sign In'}
                </button>
                <button
                  type="button"
                  onClick={() => setIsRegistering(!isRegistering)}
                  className="text-[11px] opacity-60 hover:opacity-100"
                >
                  {isRegistering ? 'Have an account? Sign in' : 'New observer? Register'}
                </button>
              </form>
            </div>
          )
        ) : (
          <div className="space-y-3 pt-4 border-t border-white/[0.08]">
            <form onSubmit={handleSaveLocalToken} className="space-y-2">
              <label className="block label-micro opacity-60">LOCAL STATION ACCESS TOKEN</label>
              <div className="flex gap-2">
                <input
                  type="password"
                  value={localTokenInput}
                  onChange={(e) => setLocalTokenInput(e.target.value)}
                  placeholder="Paste ASTROLINK_API_TOKEN for field hotspot"
                  className="flex-1 h-9 px-3 rounded-xl text-xs font-instrument bg-black/70 border border-white/15 outline-none focus:border-[#E5A93C]"
                />
                <button
                  type="submit"
                  className="px-3.5 h-9 rounded-xl border border-white/15 bg-white/[0.06] text-[11px] font-semibold uppercase tracking-wider hover:bg-white/[0.12]"
                >
                  {tokenSaved ? 'Saved' : 'Apply'}
                </button>
              </div>
            </form>
            <div className="p-3 rounded-xl bg-white/[0.02] border border-white/[0.07] text-[11px] opacity-70 leading-relaxed">
              Zero-Cloud Mode Active: observer profile, FITS metadata, stacking, and exports stay private on your station without third-party auth keys.
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
