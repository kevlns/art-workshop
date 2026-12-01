// Copyright © 2026 Vant <sl_kevln@163.com>
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { atomicJson, replaceFile } from './atomic.mjs';
import { ffmpegBuilds, ffmpegRelease } from './ffmpeg-builds.mjs';
import { checkInstalledBinary, stageFfmpeg } from './ffmpeg-install.mjs';
import { withResource } from './resource.mjs';

const verification = new Map();
const installations = new Map();
const buildName = /^build-[a-f0-9-]{36}$/;
const interruptedStage = /^stage-[a-f0-9-]{36}$/;
const installTimeout = 10 * 60 * 1000;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function executeSmoke(file, args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(file, args, {windowsHide: true, timeout: 10000, killSignal: 'SIGKILL', maxBuffer: 128 * 1024, encoding: 'buffer'},
      (error, stdout, stderr) => error ? reject(new Error(stderr.toString('utf8').trim().slice(-500) || error.message)) : resolve(stdout));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
}

async function smoke({ffmpegPath, ffprobePath}) {
  const common = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  const clip = await executeSmoke(ffmpegPath, [...common, '-f', 'lavfi', '-i', 'color=c=black:s=16x16:r=4:d=0.5',
    '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-t', '0.5', '-c:v', 'libx264', '-threads', '1',
    '-c:a', 'aac', '-fps_mode', 'cfr', '-movflags', 'frag_keyframe+empty_moov', '-f', 'mp4', 'pipe:1']);
  const output = await executeSmoke(ffprobePath, ['-v', 'error', '-show_entries', 'stream=codec_type,codec_name',
    '-of', 'json', 'pipe:0'], clip);
  const {streams} = JSON.parse(output);
  if (!streams?.some(stream => stream.codec_type === 'video' && stream.codec_name === 'h264') ||
      !streams.some(stream => stream.codec_type === 'audio' && stream.codec_name === 'aac')) {
    throw new Error('ffprobe 未能识别 H.264 视频和 AAC 音轨');
  }
  const frame = await executeSmoke(ffmpegPath, [...common, '-xerror', '-i', 'pipe:0',
    '-map', '0:v:0', '-frames:v', '1', '-threads', '1', '-c:v', 'png', '-f', 'image2pipe', 'pipe:1',
    '-map', '0:a:0', '-f', 'null', 'pipe:1'], clip);
  if (!frame.subarray(0, pngSignature.length).equals(pngSignature)) {
    throw new Error('FFmpeg 未能从测试视频提取 PNG 帧');
  }
}

async function verifyPair(pair, specs, signal) {
  const paths = [pair.ffmpegPath, pair.ffprobePath];
  const files = await Promise.all(paths.map(path => stat(path)));
  if (!files.every(file => file.isFile())) throw new Error('FFmpeg 和 ffprobe 应为可执行文件');
  const key = JSON.stringify([paths, specs?.map(spec => spec.unpackedSha256)]);
  const fingerprint = files.map(file => [file.dev, file.ino, file.size, file.mtimeMs, file.ctimeMs].join(':')).join('/');
  let entry = verification.get(key);
  if (entry?.fingerprint !== fingerprint || entry.expires <= Date.now()) {
    entry = {fingerprint, expires: Infinity, result: null};
    entry.result = (async () => {
      if (specs) await Promise.all(paths.map((path, index) => checkInstalledBinary(path, specs[index])));
      await smoke(pair);
    })().catch(error => {
      entry.expires = Date.now() + 5000;
      throw error;
    });
    verification.set(key, entry);
    if (verification.size > 32) verification.delete(verification.keys().next().value);
  }
  await entry.result;
  signal?.throwIfAborted();
  return pair;
}

async function readRecord(path) {
  try {
    const info = await lstat(path);
    if (info.isFile() && info.size <= 8192) return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
  }
  return null;
}

function processAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

function emit(listener, state) {
  try { listener?.(state); } catch {}
}

function waitForInstall(entry, onProgress, signal) {
  const listener = state => emit(onProgress, state);
  let onAbort;
  if (onProgress) {
    entry.listeners.add(listener);
    if (entry.last) listener(entry.last);
  }
  entry.waiters++;
  return new Promise((resolve, reject) => {
    onAbort = () => reject(signal.reason);
    signal?.addEventListener('abort', onAbort, {once: true});
    if (signal?.aborted) onAbort();
    entry.promise.then(resolve, reject);
  }).finally(() => {
    signal?.removeEventListener('abort', onAbort);
    entry.listeners.delete(listener);
    entry.waiters--;
    if (!entry.waiters) entry.controller.abort();
  });
}

export function createFfmpegEnvironment({env = process.env, cacheRoot, platform = process.platform, arch = process.arch, fetcher = globalThis.fetch} = {}) {
  const target = platform + '-' + arch;
  const build = ffmpegBuilds[target];
  const specs = build?.filter(file => file.unpackedSize);
  const suffix = platform === 'win32' ? '.exe' : '';
  const directory = resolve(cacheRoot ?? join(env.VANT_HOME?.trim() || join(homedir(), '.vant'), 'tools', 'art-workshop', 'ffmpeg'), ffmpegRelease, target);
  const currentFile = join(directory, 'current.json');
  const progressFile = join(directory, 'progress.json');
  const makePair = (dir, source) => ({source, ffmpegPath: join(dir, 'ffmpeg' + suffix), ffprobePath: join(dir, 'ffprobe' + suffix)});
  const describe = (status, reason, extra = {}) => ({status, available: status === 'ready', reason, platform, arch, source: null, ...extra});
  const ready = pair => describe('ready', '', pair);
  const errorText = (error) => (error.code === 'ENOENT' ? '未找到 FFmpeg 或同目录下的 ffprobe' : error.message).slice(-600);

  async function managed(signal) {
    const current = await readRecord(currentFile);
    if (!specs || !buildName.test(current?.build ?? '')) return null;
    return verifyPair(makePair(join(directory, current.build), 'managed'), specs, signal);
  }

  async function detect(settings, signal) {
    signal?.throwIfAborted();
    const configured = settings.ffmpegPath?.trim() || env.VANT_FFMPEG?.trim();
    if (configured) {
      try {
        if (!isAbsolute(configured)) throw new Error('FFmpeg 路径必须是可执行文件的绝对路径');
        const pair = {...makePair(dirname(configured), 'configured'), ffmpegPath: configured};
        return ready(await verifyPair(pair, null, signal));
      } catch (error) {
        signal?.throwIfAborted();
        return describe('error', '指定的 FFmpeg 不可用：' + errorText(error), {source: 'configured'});
      }
    }
    const folders = (env.PATH || env.Path || '').split(delimiter).map(folder => folder.trim().replace(/^"|"$/g, ''));
    if (platform === 'darwin') folders.push('/opt/homebrew/bin', '/usr/local/bin');
    let ffmpegPath, ffprobePath, failure;
    for (const folder of new Set(folders.filter(isAbsolute))) {
      const pair = makePair(folder, 'system');
      const [ffmpeg, ffprobe] = await Promise.all([stat(pair.ffmpegPath).catch(() => null), stat(pair.ffprobePath).catch(() => null)]);
      if (ffmpeg?.isFile()) ffmpegPath ??= pair.ffmpegPath;
      if (ffprobe?.isFile()) ffprobePath ??= pair.ffprobePath;
      if (!ffmpeg?.isFile() || !ffprobe?.isFile()) continue;
      try {
        return ready(await verifyPair(pair, null, signal));
      } catch (error) {
        signal?.throwIfAborted();
        failure ??= error;
      }
    }
    if (ffmpegPath && ffprobePath && dirname(ffmpegPath) !== dirname(ffprobePath)) {
      try {
        return ready(await verifyPair({source: 'system', ffmpegPath, ffprobePath}, null, signal));
      } catch (error) {
        signal?.throwIfAborted();
        failure ??= error;
      }
    }
    try {
      const pair = await managed(signal);
      if (pair) return ready(pair);
    } catch (error) {
      signal?.throwIfAborted();
      failure = error;
    }
    if (!build) return describe('unsupported', '当前平台暂未提供自动安装包，可配置 FFmpeg 和 ffprobe 的本机路径');
    return describe('missing', failure ? 'FFmpeg 需要修复：' + errorText(failure) : '首次处理视频时会自动安装 FFmpeg 和 ffprobe');
  }

  async function progress() {
    const record = await readRecord(progressFile);
    if (record?.status === 'error') return describe('error', record.reason, {source: 'managed'});
    if (record?.status === 'installing' && record.until >= Date.now() && processAlive(record.pid)) {
      return describe('installing', '正在准备 FFmpeg 和 ffprobe', {source: 'managed', progress: record.progress});
    }
    return null;
  }

  async function status(settings = {}, {signal} = {}) {
    try {
      const detected = await detect(settings, signal);
      if (detected.status === 'missing') return (await progress()) ?? detected;
      return detected;
    } catch (error) {
      signal?.throwIfAborted();
      return describe('error', '读取 FFmpeg 环境失败：' + errorText(error));
    }
  }

  async function install(notify, signal) {
    const until = Date.now() + installTimeout;
    await mkdir(directory, {recursive: true, mode: 0o700});
    const canonical = await realpath(directory);
    const report = async value => {
      await atomicJson(progressFile, {status: 'installing', pid: process.pid, until, progress: value});
      notify(describe('installing', '正在准备 FFmpeg 和 ffprobe', {source: 'managed', progress: value}));
    };
    while (Date.now() < until) {
      signal.throwIfAborted();
      try {
        return await withResource(canonical, 'install', async () => {
          signal.throwIfAborted();
          const installed = await managed(signal).catch(() => null);
          if (installed) return ready(installed);
          signal.throwIfAborted();
          const id = randomUUID(), stage = join(directory, 'stage-' + id), payload = join(stage, 'payload');
          const buildDirectory = 'build-' + id, destination = join(directory, buildDirectory);
          let published = false;
          try {
            await report({phase: 'waiting'});
            for (const entry of await readdir(directory, {withFileTypes: true})) {
              if (entry.isDirectory() && interruptedStage.test(entry.name)) {
                await rm(join(directory, entry.name), {recursive: true, force: true, maxRetries: 3}).catch(() => {});
              }
            }
            await mkdir(payload, {recursive: true, mode: 0o700});
            const totalBytes = await stageFfmpeg({stage, payload, build, platform, arch, fetcher, signal, report});
            await verifyPair(makePair(payload, 'managed'), null, signal);
            await report({phase: 'installing', bytesReceived: totalBytes, totalBytes});
            await replaceFile(payload, destination);
            signal.throwIfAborted();
            await atomicJson(currentFile, {build: buildDirectory});
            published = true;
            await rm(progressFile, {force: true}).catch(() => {});
            return ready(makePair(destination, 'managed'));
          } catch (error) {
            const reason = signal.aborted ? 'FFmpeg 安装已中断或超时，可重试' : 'FFmpeg 安装失败：' + errorText(error);
            await atomicJson(progressFile, {status: 'error', reason});
            throw Object.assign(new Error(reason, {cause: error}), {code: 'video-ffmpeg-install-failed'});
          } finally {
            await rm(stage, {recursive: true, force: true, maxRetries: 3}).catch(() => {});
            if (!published) await rm(destination, {recursive: true, force: true, maxRetries: 3}).catch(() => {});
          }
        });
      } catch (error) {
        if (error.code !== 'video-resource-busy' || error.cause?.errcode !== 5) throw error;
        const observed = await progress();
        if (observed?.status === 'installing') notify(observed);
        await delay(1000, undefined, {signal});
      }
    }
    throw new Error('等待另一进程安装 FFmpeg 超时，可重试');
  }

  async function ensure(settings = {}, {signal, onProgress} = {}) {
    const detected = await detect(settings, signal);
    if (detected.available) {
      emit(onProgress, detected);
      return detected;
    }
    if (detected.status !== 'missing') {
      emit(onProgress, detected);
      throw Object.assign(new Error(detected.reason), {code: 'video-ffmpeg-unavailable'});
    }
    signal?.throwIfAborted();
    const key = platform === 'win32' ? directory.toLowerCase() : directory;
    let entry = installations.get(key);
    if (!entry || entry.controller.signal.aborted) {
      const controller = new AbortController();
      const installing = {controller, listeners: new Set(), waiters: 0, last: null, promise: null};
      const notify = state => {
        installing.last = state;
        for (const listener of installing.listeners) listener(state);
      };
      installing.promise = install(notify, AbortSignal.any([controller.signal, AbortSignal.timeout(installTimeout)]))
        .then(result => {
          notify(result);
          return result;
        })
        .catch(error => {
          notify(describe('error', errorText(error), {source: 'managed'}));
          throw error;
        })
        .finally(() => {
          if (installations.get(key) === installing) installations.delete(key);
        });
      entry = installing;
      installations.set(key, entry);
    }
    return waitForInstall(entry, onProgress, signal);
  }

  return {status, ensure};
}
