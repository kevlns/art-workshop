// Copyright © 2026 Vant <sl_kevln@163.com>
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { chmod, lstat, open, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { Readable, Transform, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createGunzip } from 'node:zlib';

function integrity(label, size, sha256, onBytes) {
  const hash = createHash('sha256');
  let bytes = 0;
  return new Transform({
    transform(chunk, _encoding, done) {
      bytes += chunk.length;
      if (bytes > size) return done(new Error(label + ' 超过固定文件大小'));
      hash.update(chunk);
      Promise.resolve(onBytes?.(bytes)).then(() => done(null, chunk), done);
    },
    flush(done) {
      if (bytes !== size || hash.digest('hex') !== sha256) {
        return done(new Error(label + ' 的文件大小或 SHA-256 与固定版本不符'));
      }
      done();
    },
  });
}

export async function checkInstalledBinary(path, spec) {
  const info = await lstat(path);
  if (!info.isFile() || info.size !== spec.unpackedSize) {
    throw new Error(spec.name + ' 的本地文件大小与固定版本不符');
  }
  await pipeline(createReadStream(path), integrity(spec.name, spec.unpackedSize, spec.unpackedSha256),
    new Writable({write(_chunk, _encoding, done) { done(); }}));
}

export async function assertManagedArchitecture(path, platform, arch) {
  const header = Buffer.alloc(64);
  const file = await open(path);
  let matches = false;
  try {
    const {bytesRead} = await file.read(header, 0, header.length, 0);
    if (bytesRead === header.length && platform === 'win32' && header.readUInt16LE(0) === 0x5a4d) {
      const pe = Buffer.alloc(6);
      const result = await file.read(pe, 0, pe.length, header.readUInt32LE(0x3c));
      const machine = arch === 'x64' ? 0x8664 : 0;
      matches = result.bytesRead === pe.length && pe.readUInt32LE(0) === 0x4550 && pe.readUInt16LE(4) === machine;
    }
    if (bytesRead === header.length && platform === 'darwin' && header.readUInt32LE(0) === 0xfeedfacf) {
      const cpuType = arch === 'arm64' ? 0x0100000c : 0x01000007;
      matches = header.readUInt32LE(4) === cpuType && header.readUInt32LE(12) === 2;
    }
  } finally {
    await file.close();
  }
  if (!matches) throw new Error('下载的 FFmpeg 可执行文件架构与当前系统不符');
}

async function fetchArtifact(spec, path, {fetcher, signal, onBytes, preferred}) {
  const sources = preferred === 'assetUrl' ? ['assetUrl', 'url'] : ['url', 'assetUrl'];
  for (const source of sources) {
    try {
      const downloadSignal = AbortSignal.any([signal, AbortSignal.timeout(120000)]);
      let response;
      try {
        response = await fetcher(spec[source], {signal: downloadSignal, headers: {Accept: 'application/octet-stream'}});
      } catch (error) {
        signal.throwIfAborted();
        throw new Error(spec.name + ' 下载连接中断或超时', {cause: error});
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw new Error(spec.name + ' 下载失败（HTTP ' + response.status + '）');
      }
      let last = 0;
      await pipeline(Readable.fromWeb(response.body), integrity(spec.name, spec.size, spec.sha256, bytes => {
        if (bytes === spec.size || Date.now() - last >= 750) {
          last = Date.now();
          return onBytes(bytes);
        }
      }), createWriteStream(path, {flags: 'wx', mode: 0o600}), {signal: downloadSignal});
      return source;
    } catch (error) {
      await rm(path, {force: true});
      signal.throwIfAborted();
      if (source === sources.at(-1)) throw error;
      await delay(500, undefined, {signal});
    }
  }
}

export async function stageFfmpeg({stage, payload, build, platform, arch, fetcher, signal, report}) {
  const totalBytes = build.reduce((total, spec) => total + spec.size, 0);
  let downloaded = 0;
  let preferred = 'url';
  const reportBytes = (phase, bytesReceived) => report({phase, bytesReceived, totalBytes});
  for (const spec of build) {
    signal.throwIfAborted();
    const output = join(payload, spec.unpackedSize ? spec.name + (platform === 'win32' ? '.exe' : '') : spec.name.slice(1));
    const path = spec.unpackedSize ? join(stage, spec.name + '.gz') : output;
    await reportBytes('downloading', downloaded);
    preferred = await fetchArtifact(spec, path, {fetcher, signal, preferred, onBytes: bytes => reportBytes('downloading', downloaded + bytes)});
    downloaded += spec.size;
    if (spec.unpackedSize) {
      await reportBytes('verifying', downloaded);
      await pipeline(createReadStream(path), createGunzip(), integrity(spec.name, spec.unpackedSize, spec.unpackedSha256),
        createWriteStream(output, {flags: 'wx', mode: 0o700}), {signal});
      await assertManagedArchitecture(output, platform, arch);
      if (platform !== 'win32') await chmod(output, 0o700);
      await rm(path);
    }
  }
  await reportBytes('verifying', downloaded);
  return totalBytes;
}
