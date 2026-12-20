import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

const __dirname = dirname(fileURLToPath(import.meta.url));
const viewportSource = readFileSync(join(__dirname, 'Viewport.jsx'), 'utf8');

describe('Viewport hook decoupling regression checks', () => {
  it('tracks latest renderCanvas in renderCanvasRef', () => {
    assert.match(viewportSource, /const\s+renderCanvasRef\s*=\s*useRef\(/);
    assert.match(
      viewportSource,
      /useEffect\(\(\)\s*=>\s*\{\s*renderCanvasRef\.current\s*=\s*renderCanvas;\s*\},\s*\[renderCanvas\]\)/,
    );
  });

  it('decouples preview image loader from renderCanvas and guards stale loads', () => {
    const imageEffectMatch = viewportSource.match(
      /useEffect\(\(\)\s*=>\s*\{[\s\S]*?if\s*\(!previewUrl\)[\s\S]*?\},\s*\[([^\]]+)\]\);/,
    );
    assert.ok(imageEffectMatch, 'Preview image-load useEffect should exist');
    const deps = imageEffectMatch[1].split(',').map((d) => d.trim());
    assert.deepEqual(deps, ['previewUrl', 'fitToScreen']);
    assert.match(imageEffectMatch[0], /let\s+cancelled\s*=\s*false/);
    assert.match(imageEffectMatch[0], /if\s*\(cancelled\)\s*return/);
    assert.match(imageEffectMatch[0], /cancelled\s*=\s*true/);
    assert.match(imageEffectMatch[0], /renderCanvasRef\.current/);
  });

  it('decouples resize effect from renderCanvas with ResizeObserver and dimension guards', () => {
    const resizeEffectMatch = viewportSource.match(
      /useEffect\(\(\)\s*=>\s*\{[\s\S]*?const\s+handleResize\s*=[\s\S]*?\},\s*\[([^\]]+)\]\);/,
    );
    assert.ok(resizeEffectMatch, 'Resize useEffect should exist');
    const deps = resizeEffectMatch[1].split(',').map((d) => d.trim());
    assert.deepEqual(deps, ['fitToScreen']);
    assert.match(resizeEffectMatch[0], /ResizeObserver/);
    assert.match(resizeEffectMatch[0], /window\.addEventListener\('resize',\s*handleResize\)/);
    assert.match(resizeEffectMatch[0], /nextWidth\s*===\s*0\s*\|\|\s*nextHeight\s*===\s*0/);
    assert.match(
      resizeEffectMatch[0],
      /canvas\.width\s*===\s*nextWidth\s*&&\s*canvas\.height\s*===\s*nextHeight/,
    );
  });

  it('schedules canvas draws via requestAnimationFrame with cleanup cancellation', () => {
    assert.match(
      viewportSource,
      /useEffect\(\(\)\s*=>\s*\{[\s\S]*?requestAnimationFrame\(\(\)\s*=>\s*\{\s*renderCanvas\(\);\s*\}\);[\s\S]*?cancelAnimationFrame\([\s\S]*?\},\s*\[renderCanvas\]\);/,
    );
  });
});
