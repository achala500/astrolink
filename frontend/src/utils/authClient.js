/**
 * Unified Client Authentication Helper for AstroLink.
 *
 * Supports both operating modes:
 * 1. Cloud Mode (Firebase Auth): attaches the signed-in user's Firebase ID token
 *    via `Authorization: Bearer <idToken>`.
 * 2. Local Field Mode (Offline Hotspot / Desktop Launcher): extracts the local
 *    session token from URL hash (`#token=...`), stores it in browser storage,
 *    strips it from the address bar, and attaches `Authorization: Bearer <token>`.
 *
 * Also mints short-lived, single-use WebSocket handshake tickets via
 * `POST /api/auth/ws-ticket` so browser WebSocket connections authenticate
 * without embedding long-lived secrets in URLs.
 */

import { auth, isFirebaseConfigured } from '../config/firebase';

const LOCAL_TOKEN_STORAGE_KEY = 'astrolink_api_token';
const ADMIN_TOKEN_STORAGE_KEY = 'astrolink_admin_token';
export const AUTH_CHANGED_EVENT = 'astrolink-auth-changed';

let tokenBootstrapped = false;

function safeReadStorage(key) {
  if (typeof window === 'undefined') return '';
  try {
    return window.sessionStorage.getItem(key) || window.localStorage.getItem(key) || '';
  } catch {
    return '';
  }
}

function safeWriteStorage(key, value) {
  if (typeof window === 'undefined') return;
  const clean = (value || '').trim();
  try {
    if (clean) {
      window.sessionStorage.setItem(key, clean);
      window.localStorage.setItem(key, clean);
    } else {
      window.sessionStorage.removeItem(key);
      window.localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage write restrictions
  }
}

export function notifyAuthChanged() {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AUTH_CHANGED_EVENT));
  }
}

/**
 * Extracts `#token=...` (and optional `#admin_token=...`) from the URL fragment
 * on initial load, saves them in browser storage, and removes them from the URL.
 */
export function bootstrapTokenFromLocation() {
  if (tokenBootstrapped || typeof window === 'undefined') return;
  tokenBootstrapped = true;

  const rawHash = window.location.hash ? window.location.hash.replace(/^#/, '') : '';
  if (!rawHash) return;

  const hashParams = new URLSearchParams(rawHash);
  const hashToken = hashParams.get('token');
  const hashAdminToken = hashParams.get('admin_token');

  let changed = false;
  if (hashToken && hashToken.trim()) {
    safeWriteStorage(LOCAL_TOKEN_STORAGE_KEY, hashToken.trim());
    hashParams.delete('token');
    changed = true;
  }
  if (hashAdminToken && hashAdminToken.trim()) {
    safeWriteStorage(ADMIN_TOKEN_STORAGE_KEY, hashAdminToken.trim());
    hashParams.delete('admin_token');
    changed = true;
  }

  if (changed) {
    const remainingHash = hashParams.toString();
    const cleanUrl = `${window.location.pathname}${window.location.search}${remainingHash ? `#${remainingHash}` : ''}`;
    try {
      window.history.replaceState(null, '', cleanUrl);
    } catch {
      // Ignore history API restrictions
    }
  }
}

export function getLocalApiToken() {
  bootstrapTokenFromLocation();
  const stored = safeReadStorage(LOCAL_TOKEN_STORAGE_KEY);
  if (stored) return stored;
  return (import.meta.env.VITE_ASTROLINK_API_TOKEN || '').trim();
}

export function setLocalApiToken(token) {
  safeWriteStorage(LOCAL_TOKEN_STORAGE_KEY, token);
  notifyAuthChanged();
}

export function clearLocalApiToken() {
  safeWriteStorage(LOCAL_TOKEN_STORAGE_KEY, '');
  notifyAuthChanged();
}

export function getAdminToken() {
  bootstrapTokenFromLocation();
  return safeReadStorage(ADMIN_TOKEN_STORAGE_KEY);
}

export function setAdminToken(token) {
  safeWriteStorage(ADMIN_TOKEN_STORAGE_KEY, token);
  notifyAuthChanged();
}

export function clearAdminToken() {
  safeWriteStorage(ADMIN_TOKEN_STORAGE_KEY, '');
  notifyAuthChanged();
}

/**
 * Resolves the active bearer token for API calls.
 * - If `admin` is true and an explicit admin token is stored, uses it.
 * - If Firebase cloud auth is configured and a user is signed in, returns their ID token.
 * - Otherwise returns the local field session token.
 */
export async function getAuthToken({ admin = false, forceRefresh = false } = {}) {
  bootstrapTokenFromLocation();

  if (admin) {
    const adminToken = getAdminToken();
    if (adminToken) return adminToken;
  }

  if (isFirebaseConfigured && auth && auth.currentUser) {
    try {
      return await auth.currentUser.getIdToken(forceRefresh);
    } catch {
      // Fall back to local token if available
    }
  }

  return getLocalApiToken() || null;
}

/**
 * Builds request headers with `Authorization: Bearer <token>` when credentials are available.
 */
export async function getAuthHeaders(extraHeaders = {}, options = {}) {
  const headers = new Headers(extraHeaders || {});
  const token = await getAuthToken(options);
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  return headers;
}

/**
 * Wrapper around `fetch` that automatically attaches AstroLink authentication headers.
 */
export async function authFetch(url, fetchOptions = {}, authOptions = {}) {
  const headers = await getAuthHeaders(fetchOptions.headers, authOptions);
  return fetch(url, {
    ...fetchOptions,
    headers,
  });
}

/**
 * Requests a short-lived, single-use WebSocket handshake ticket from the backend.
 */
export async function requestWsTicket(httpUrl = '') {
  const token = await getAuthToken();
  if (!token) return null;

  try {
    const res = await authFetch(`${httpUrl}/api/auth/ws-ticket`, {
      method: 'POST',
    });
    if (!res.ok) return null;
    const data = await res.json();
    return data?.ticket || null;
  } catch {
    return null;
  }
}
