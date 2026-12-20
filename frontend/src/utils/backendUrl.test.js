import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  BACKEND_STORAGE_KEY,
  parseBackendUrl,
  getBackendOrigin,
  isSameOriginBackend,
  readStoredBackendUrl,
  writeStoredBackendUrl,
  resolveInitialBackendState,
  stripBackendQueryParam,
} from './backendUrl.js';

function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem(key) {
      return store.has(key) ? store.get(key) : null;
    },
    setItem(key, val) {
      store.set(key, String(val));
    },
    removeItem(key) {
      store.delete(key);
    },
  };
}

describe('parseBackendUrl', () => {
  it('accepts valid http and https URLs and normalizes trailing slashes', () => {
    assert.equal(parseBackendUrl('https://astrolink.example.com'), 'https://astrolink.example.com');
    assert.equal(parseBackendUrl('https://astrolink.example.com///'), 'https://astrolink.example.com');
    assert.equal(parseBackendUrl('  http://127.0.0.1:8080/  '), 'http://127.0.0.1:8080');
    assert.equal(
      parseBackendUrl('https://astrolink.example.com/api/v1/'),
      'https://astrolink.example.com/api/v1'
    );
    assert.equal(
      parseBackendUrl('https://astrolink.example.com/sub?foo=bar#hash'),
      'https://astrolink.example.com/sub'
    );
  });

  it('rejects non-http/https schemes', () => {
    assert.equal(parseBackendUrl('ftp://example.invalid'), null);
    assert.equal(parseBackendUrl('javascript:alert(1)'), null);
    assert.equal(parseBackendUrl('data:text/html,<script>alert(1)</script>'), null);
    assert.equal(parseBackendUrl('file:///etc/passwd'), null);
    assert.equal(parseBackendUrl('ws://example.com'), null);
    assert.equal(parseBackendUrl('//evil.example.com'), null);
    assert.equal(parseBackendUrl('not-a-url'), null);
    assert.equal(parseBackendUrl(''), null);
    assert.equal(parseBackendUrl('   '), null);
    assert.equal(parseBackendUrl(null), null);
  });

  it('rejects URLs with embedded credentials', () => {
    assert.equal(parseBackendUrl('https://user:pass@example.com'), null);
    assert.equal(parseBackendUrl('http://admin@example.com:8080'), null);
    assert.equal(parseBackendUrl('https://:secret@example.com'), null);
  });
});

describe('getBackendOrigin & isSameOriginBackend', () => {
  it('extracts origin and checks same-origin matching', () => {
    assert.equal(getBackendOrigin('https://host.example:8443/sub'), 'https://host.example:8443');
    assert.equal(getBackendOrigin('ftp://example.invalid'), null);

    assert.equal(isSameOriginBackend('', 'https://app.example'), true);
    assert.equal(isSameOriginBackend('https://app.example/api', 'https://app.example'), true);
    assert.equal(isSameOriginBackend('https://evil.example', 'https://app.example'), false);
    assert.equal(isSameOriginBackend('http://app.example', 'https://app.example'), false);
    assert.equal(isSameOriginBackend('https://app.example:8080', 'https://app.example'), false);
  });
});

describe('readStoredBackendUrl & writeStoredBackendUrl', () => {
  it('clears already-poisoned or malformed localStorage entries on read', () => {
    const storage = createMemoryStorage({
      [BACKEND_STORAGE_KEY]: 'ftp://example.invalid',
    });
    assert.equal(readStoredBackendUrl(storage), '');
    assert.equal(storage.getItem(BACKEND_STORAGE_KEY), null);
  });

  it('preserves and normalizes valid localStorage entries', () => {
    const storage = createMemoryStorage({
      [BACKEND_STORAGE_KEY]: 'https://server.example.com///',
    });
    assert.equal(readStoredBackendUrl(storage), 'https://server.example.com');
  });

  it('rejects invalid URLs on write without mutating storage', () => {
    const storage = createMemoryStorage();
    const res = writeStoredBackendUrl('javascript:alert(1)', storage);
    assert.equal(res.ok, false);
    assert.equal(storage.getItem(BACKEND_STORAGE_KEY), null);
  });

  it('persists valid URLs and removes key when cleared', () => {
    const storage = createMemoryStorage();
    const saved = writeStoredBackendUrl('https://cloud.example.com/', storage);
    assert.equal(saved.ok, true);
    assert.equal(saved.url, 'https://cloud.example.com');
    assert.equal(storage.getItem(BACKEND_STORAGE_KEY), 'https://cloud.example.com');

    const cleared = writeStoredBackendUrl('', storage);
    assert.equal(cleared.ok, true);
    assert.equal(cleared.url, '');
    assert.equal(storage.getItem(BACKEND_STORAGE_KEY), null);
  });
});

describe('resolveInitialBackendState', () => {
  const appOrigin = 'https://app.example';

  it('accepts same-origin ?backend= directly without prompting', () => {
    const state = resolveInitialBackendState('https://app.example/api/', '', appOrigin);
    assert.deepEqual(state, {
      activeBackendUrl: 'https://app.example/api',
      pendingBackendUrl: null,
      shouldPersistSameOrigin: true,
      rejectedInvalid: false,
    });
  });

  it('stages cross-origin ?backend= as pending without activating it', () => {
    const state = resolveInitialBackendState('https://sink.example/', '', appOrigin);
    assert.deepEqual(state, {
      activeBackendUrl: '',
      pendingBackendUrl: 'https://sink.example',
      shouldPersistSameOrigin: false,
      rejectedInvalid: false,
    });
  });

  it('skips confirmation if cross-origin ?backend= was already confirmed in storage', () => {
    const state = resolveInitialBackendState(
      'https://trusted.example/',
      'https://trusted.example',
      appOrigin
    );
    assert.deepEqual(state, {
      activeBackendUrl: 'https://trusted.example',
      pendingBackendUrl: null,
      shouldPersistSameOrigin: false,
      rejectedInvalid: false,
    });
  });

  it('rejects invalid ?backend= schemes without activating or staging', () => {
    const state = resolveInitialBackendState('ftp://example.invalid', '', appOrigin);
    assert.deepEqual(state, {
      activeBackendUrl: '',
      pendingBackendUrl: null,
      shouldPersistSameOrigin: false,
      rejectedInvalid: true,
    });
  });
});

describe('stripBackendQueryParam', () => {
  it('removes backend param while preserving mode, pair, and hash', () => {
    let replacedUrl = null;
    const mockLocation = {
      pathname: '/app',
      search: '?mode=phone-camera&pair=ABC123&backend=https%3A%2F%2Fsink.example',
      hash: '#live',
    };
    const mockHistory = {
      state: { idx: 0 },
      replaceState(_state, _title, url) {
        replacedUrl = url;
      },
    };

    const stripped = stripBackendQueryParam(mockLocation, mockHistory);
    assert.equal(stripped, true);
    assert.equal(replacedUrl, '/app?mode=phone-camera&pair=ABC123#live');
  });

  it('returns false when backend param is absent', () => {
    let called = false;
    const stripped = stripBackendQueryParam(
      { pathname: '/', search: '?mode=studio', hash: '' },
      { replaceState: () => { called = true; } }
    );
    assert.equal(stripped, false);
    assert.equal(called, false);
  });
});
