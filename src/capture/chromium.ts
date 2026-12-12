import { createRequire } from 'node:module';
import type { chromium as playwrightChromium } from 'playwright';

// Playwright reads package metadata and driver assets from disk. In the release
// layout its packages live next to the executable, independent of the cwd.
export function loadChromium(): typeof playwrightChromium {
  const compiled = typeof PACKRAT_COMPILED !== 'undefined' && PACKRAT_COMPILED;
  const requirePlaywright = createRequire(compiled ? process.execPath : import.meta.url);
  return requirePlaywright('playwright').chromium;
}
