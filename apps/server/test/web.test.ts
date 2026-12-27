import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { after, before, test } from 'node:test';
import { scripted, start } from './helper.ts';

/** The same server also serves the website. These are skipped until it has been built with `npm run build`. */
const built = existsSync(new URL('../../web/dist/index.html', import.meta.url));
let t: Awaited<ReturnType<typeof start>>;
before(async () => {
  t = await start(scripted().model);
});
after(() => t.close());
const get = (path: string) => t.fetch(`http://twiggy.test${path}`);

test('every page address opens the app, under a strict policy', { skip: !built }, async () => {
  for (const path of ['/', '/j/ABCD2345', '/connect?client_id=x']) {
    const res = await get(path),
      html = await res.text(),
      policy = res.headers.get('content-security-policy')!;
    assert.deepEqual([res.status, res.headers.get('cache-control')], [200, 'no-cache']);
    assert.match(policy, /default-src 'self'/);
    assert.doesNotMatch(policy, /unsafe/);
    assert.match(policy, /frame-ancestors 'none'/);
    assert.doesNotMatch(
      html,
      /<script(?![^>]*src=)|<style| style=| on\w+=/,
      'nothing in the page needs the policy to be looser',
    );
    assert.match(res.headers.get('permissions-policy')!, /microphone=\(?"?self/);
    for (const [, asset] of html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)) {
      const file = await get(asset!);
      assert.equal(file.status, 200, asset);
      assert.match(file.headers.get('cache-control')!, /immutable/);
      await file.arrayBuffer();
    }
  }
});

test('the app page never stands in for a missing file or route, and nothing outside the folder is served', async () => {
  for (const path of [
    '/api/nope',
    '/assets/nope.js',
    '/assets/..%2f..%2findex.html',
    '/assets/..%2f..%2f..%2fserver%2fpackage.json',
  ])
    assert.ok([401, 404].includes((await get(path)).status), path);
  assert.equal((await get('/api/health')).headers.get('content-type'), 'application/json');
});
