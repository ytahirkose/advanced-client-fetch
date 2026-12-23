import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';

describe('round 4: peer range', () => {
  it('requires a core that enforces maxContentLength on streamed bodies (1.9.0+) with the 1.9.1 fixes', () => {
    // With core 1.6–1.8 (admitted by the old `^1.6.0`), `responseType: 'stream'` and `data:` URLs
    // ignored maxContentLength (the axios CVE-2025-58754 class this adapter documents as covered).
    const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
    expect(pkg.peerDependencies['advanced-client-fetch']).toBe('^1.9.1');
  });
});
