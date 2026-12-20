export const BACKEND_STORAGE_KEY = 'astrolink_backend_url';

/**
 * Parse and normalize a candidate backend URL.
 * Only http: and https: schemes without embedded credentials are accepted.
 * Returns a normalized origin (plus optional path prefix without trailing slashes),
 * or null if the input is empty or invalid.
 */
export function parseBackendUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  if (parsed.username || parsed.password) {
    return null;
  }

  if (!parsed.origin || parsed.origin === 'null') {
    return null;
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

/**
 * Return the normalized origin (scheme + host + optional port) of a valid backend URL,
 * or null if invalid.
 */
export function getBackendOrigin(rawUrl) {
  const normalized = parseBackendUrl(rawUrl);
  if (!normalized) return null;
  try {
    return new URL(normalized).origin;
  } catch {
    return null;
  }
}

/**
 * Return true if rawUrl is empty (uses current origin) or resolves to the same origin
 * as currentOrigin.
 */
export function isSameOriginBackend(
  rawUrl,
  currentOrigin = typeof window !== 'undefined' ? window.location.origin : ''
) {
  if (!rawUrl || (typeof rawUrl === 'string' && !rawUrl.trim())) {
    return true;
  }
  const targetOrigin = getBackendOrigin(rawUrl);
  if (!targetOrigin || !currentOrigin) return false;
  return targetOrigin === currentOrigin;
}

/**
 * Read and validate the persisted backend URL from storage.
 * If an invalid/poisoned entry is present, remove it and return ''.
 */
export function readStoredBackendUrl(
  storage = typeof window !== 'undefined' ? window.localStorage : null
) {
  if (!storage) return '';
  let raw;
  try {
    raw = storage.getItem(BACKEND_STORAGE_KEY);
  } catch {
    return '';
  }
  if (!raw) return '';

  const normalized = parseBackendUrl(raw);
  if (!normalized) {
    try {
      storage.removeItem(BACKEND_STORAGE_KEY);
    } catch {
      // Ignore storage write errors
    }
    return '';
  }
  return normalized;
}

/**
 * Persist a validated backend URL or remove the key when cleared.
 */
export function writeStoredBackendUrl(
  rawUrl,
  storage = typeof window !== 'undefined' ? window.localStorage : null
) {
  if (!storage) return { ok: false, url: '', error: 'Storage unavailable.' };
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  if (!trimmed) {
    try {
      storage.removeItem(BACKEND_STORAGE_KEY);
    } catch {
      // Ignore storage write errors
    }
    return { ok: true, url: '' };
  }

  const normalized = parseBackendUrl(trimmed);
  if (!normalized) {
    return {
      ok: false,
      url: '',
      error: 'Backend URL must be a valid http:// or https:// URL without embedded credentials.',
    };
  }

  try {
    storage.setItem(BACKEND_STORAGE_KEY, normalized);
  } catch {
    // Ignore storage quota errors
  }
  return { ok: true, url: normalized };
}

/**
 * Resolve how an initial ?backend= query parameter should be handled on startup.
 */
export function resolveInitialBackendState(
  queryBackend,
  storedBackendUrl,
  currentOrigin = typeof window !== 'undefined' ? window.location.origin : ''
) {
  const safeStored = parseBackendUrl(storedBackendUrl) || '';

  if (queryBackend === null || queryBackend === undefined || queryBackend === '') {
    return {
      activeBackendUrl: safeStored,
      pendingBackendUrl: null,
      shouldPersistSameOrigin: false,
      rejectedInvalid: false,
    };
  }

  const validated = parseBackendUrl(queryBackend);
  if (!validated) {
    return {
      activeBackendUrl: safeStored,
      pendingBackendUrl: null,
      shouldPersistSameOrigin: false,
      rejectedInvalid: true,
    };
  }

  if (isSameOriginBackend(validated, currentOrigin)) {
    return {
      activeBackendUrl: validated,
      pendingBackendUrl: null,
      shouldPersistSameOrigin: true,
      rejectedInvalid: false,
    };
  }

  if (safeStored === validated) {
    return {
      activeBackendUrl: safeStored,
      pendingBackendUrl: null,
      shouldPersistSameOrigin: false,
      rejectedInvalid: false,
    };
  }

  return {
    activeBackendUrl: safeStored,
    pendingBackendUrl: validated,
    shouldPersistSameOrigin: false,
    rejectedInvalid: false,
  };
}

/**
 * Remove the `backend` query parameter from the current URL without reloading.
 */
export function stripBackendQueryParam(
  locationObj = typeof window !== 'undefined' ? window.location : null,
  historyObj = typeof window !== 'undefined' ? window.history : null
) {
  if (!locationObj || !historyObj || typeof historyObj.replaceState !== 'function') {
    return false;
  }
  const params = new URLSearchParams(locationObj.search || '');
  if (!params.has('backend')) return false;

  params.delete('backend');
  const nextSearch = params.toString();
  const nextUrl = `${locationObj.pathname || '/'}${nextSearch ? `?${nextSearch}` : ''}${locationObj.hash || ''}`;
  historyObj.replaceState(historyObj.state, '', nextUrl);
  return true;
}
