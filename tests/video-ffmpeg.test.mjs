// Copyright © 2026 Vant <sl_kevln@163.com>
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { test } from 'node:test';
import { createFfmpegEnvironment } from '../lib/video/ffmpeg.mjs';
import { assertManagedArchitecture, stageFfmpeg } from '../lib/video/ffmpeg-install.mjs';
import { assertVideoRuntime } from '../lib/video/resource.mjs';

async function temp(t) {
  const root = await mkdtemp(join(tmpdir(), 'art-ffmpeg-test-'));
  t.after(() => rm(root, {recursive: true, force: true, maxRetries: 3}));
  return root;
}

test('FFmpeg status reads no download and creates no install files', async t => {
  const root = await temp(t), cacheRoot = join(root, 'cache');
  const environment = createFfmpegEnvironment({env: {}, cacheRoot, platform: 'win32', arch: 'x64',
    fetcher: () => assert.fail('status started a download'),
  });
  assert.equal((await environment.status()).status, 'missing');
  assert.deepEqual(await readdir(root), []);
});

const installRuntime = (() => {
  try { assertVideoRuntime(); return true; } catch { return false; }
})();
test('concurrent FFmpeg installs share progress and a retryable failure', {skip:!installRuntime}, async t => {
  const root = await temp(t), cacheRoot = join(root, 'cache');
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const calls = [];
  const environment = createFfmpegEnvironment({env: {}, cacheRoot, platform: 'win32', arch: 'x64',
    async fetcher(url) {
      calls.push(new URL(url).host);
      started.resolve();
      await release.promise;
      return new Response(null, {status: 503});
    },
  });
  const first = environment.ensure();
  const progress = [];
  const second = environment.ensure({}, {onProgress: state => progress.push(state)});
  const completion = Promise.allSettled([first, second]);
  try {
    await started.promise;
    const state = await environment.status();
    assert.equal(state.status, 'installing');
    assert.equal(state.progress.phase, 'downloading');
  } finally {
    release.resolve();
  }
  for (const result of await completion) {
    assert.equal(result.status, 'rejected');
    assert.equal(result.reason.code, 'video-ffmpeg-install-failed');
  }
  assert.deepEqual(calls, ['github.com', 'api.github.com']);
  assert.equal((await environment.status()).status, 'error');
  assert.equal(progress.at(-1)?.status, 'error');
  assert.ok(progress.some(state => state.progress?.phase === 'downloading'));
  await assert.rejects(environment.ensure(), {code: 'video-ffmpeg-install-failed'});
  assert.equal(calls.length, 4);
  const files = await readdir(join(cacheRoot, 'b6.1.1', 'win32-x64'));
  assert.ok(!files.some(file => /^(?:stage-|build-|current\.json)/.test(file)));
});

test('fallback bytes must match both pinned digests and the executable architecture', async t => {
  const stage = await temp(t), payload = join(stage, 'payload');
  await mkdir(payload);
  const executable = Buffer.alloc(64);
  executable.writeUInt32LE(0xfeedfacf, 0);
  executable.writeUInt32LE(0x0100000c, 4);
  executable.writeUInt32LE(2, 12);
  const compressed = gzipSync(executable), sha256 = input => createHash('sha256').update(input).digest('hex');
  const spec = {name: 'ffmpeg', url: 'https://example.test/release', assetUrl: 'https://example.test/asset',
    size: compressed.length, sha256: sha256(compressed), unpackedSize: executable.length, unpackedSha256: sha256(executable)};
  const settings = {stage, payload, build: [spec], platform: 'darwin', arch: 'arm64', signal: AbortSignal.timeout(5000),
    report() {}};
  const corrupt = Buffer.from(compressed);
  corrupt[0] ^= 1;
  const calls = [];
  await stageFfmpeg({...settings, fetcher: async url => {
    calls.push(url);
    return new Response(url === spec.url ? corrupt : compressed);
  }});
  assert.deepEqual(calls, [spec.url, spec.assetUrl]);
  const output = join(payload, 'ffmpeg');
  if (process.platform !== 'win32') assert.equal((await stat(output)).mode & 0o700, 0o700);
  await assert.rejects(assertManagedArchitecture(output, 'darwin', 'x64'), /架构/);
  const other = join(stage, 'bad-payload');
  await mkdir(other);
  await assert.rejects(stageFfmpeg({...settings, payload: other, build: [{...spec, unpackedSha256: sha256(corrupt)}],
    fetcher: async () => new Response(compressed)}), /SHA-256/);
});
