// Copyright © 2026 Vant <sl_kevln@163.com>
import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { compileConversation } from '../lib/conversation.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { hash, readJson, writeJson } from '../lib/shared.mjs';
import { assertExecutableStyle, styleContractHash } from '../lib/style-contract.mjs';
import { sha256File } from '../lib/bl.mjs';

const base = { sessionId: 'session-pack', requestId: 'request-pack', mode: 'generate', prompt: '一个圆形播放按钮图标，居中', size: '1024*1024' };

function settingsFor(model, api) {
  const root = mkdtempSync(join(tmpdir(), 'aw-conversation-pack-'));
  cpSync(new URL('./fixtures/projects/', import.meta.url), join(root, 'projects'), { recursive: true });
  const file = join(root, 'config.json');
  writeJson(file, {
    paths: { workspace: root, output: join(root, 'output'), refs: join(root, 'refs'), cache: join(root, 'cache') },
    execution: { promptExtend: false },
    generation: { defaultBackend: 'bailian', backends: { bailian: { provider: 'bailian', model, credentialReference: { api, baseUrl: 'https://example.test' }, execution: {} } } },
    autoSyncSkills: false,
  });
  return { root, settings: loadSettings({ file }) };
}

/** Approved samples live in the style directory and are bound to the current rules hash. */
function adoptSamples(root, count, { rulesHash } = {}) {
  const directory = join(root, 'projects/cellgame/styles/cellgame');
  const coreFile = join(directory, 'core.json');
  const { coreHash, ...body } = readJson(coreFile);
  const samples = join(directory, 'samples');
  mkdirSync(samples, { recursive: true });
  const approved = [];
  for (let index = 0; index < count; index++) {
    const file = join(samples, `sample-${index + 1}.png`);
    writeFileSync(file, Buffer.from(`sample-${index + 1}`));
    approved.push({ id: `sample-${index + 1}`, path: `samples/sample-${index + 1}.png`, hash: sha256File(file),
      rulesHash: rulesHash ?? styleContractHash(body.config), jobId: 'job', runId: 'run', candidateId: `candidate-${index + 1}`,
      itemId: 'item', note: '', createdAt: '2026-12-10T00:00:00.000Z', model: 'model', backend: 'bailian' });
  }
  const next = { ...body, approvedSamples: approved };
  writeJson(coreFile, { ...next, coreHash: hash(next) });
  return approved;
}

const packOf = (root, extra = {}) => ({ workspace: root, projectId: 'cellgame', styleId: 'cellgame', ...extra });

test('a referenced style pack compiles its rules into the prompt and records the frozen core', async () => {
  const { root, settings } = settingsFor('gpt-image-2.6-flare', 'openai-images');
  try {
    const plan = await compileConversation({ ...base, stylePack: packOf(root) }, settings);
    assert.match(plan.items[0].prompt, /采用数字卡通插画表现/, '核心规则必须进入主提示词');
    assert.match(plan.items[0].prompt, /深色粗壮硬描边/);
    assert.equal(plan.sources.core, 'cellgame');
    assert.equal(plan.sources.coreHash, readJson(join(root, 'projects/cellgame/styles/cellgame/core.json')).coreHash);
    assert.equal(plan.styleReferences.status, 'no-samples', '没有定版样张时按规则生成并如实记录');
    assert.deepEqual(plan.items[0].imageArgs, []);
    assert.deepEqual(plan.refs, []);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('the drawing language has exactly one owner: a style pack and a style text cannot both apply', async () => {
  const { root, settings } = settingsFor('gpt-image-2.6-flare', 'openai-images');
  try {
    await assert.rejects(compileConversation({ ...base, stylePack: packOf(root), style: '厚涂笔触' }, settings), /引用风格包时不能再写 style/);
    const plain = await compileConversation({ ...base, style: '厚涂笔触' }, settings);
    assert.match(plain.items[0].prompt, /绘制语言：厚涂笔触/);
    assert.equal(plain.sources.coreHash, undefined);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('approved samples ride behind the base images and never replace the request content', async () => {
  const { root, settings } = settingsFor('gpt-image-2.6-flare', 'openai-images');
  try {
    const approved = adoptSamples(root, 2);
    const baseImage = join(root, 'base.png');
    writeFileSync(baseImage, await sharp({ create: { width: 64, height: 64, channels: 3, background: '#123' } }).png().toBuffer());
    const plan = await compileConversation({ ...base, mode: 'edit', images: [{ path: baseImage, purpose: '被改的底图' }], stylePack: packOf(root) }, settings);
    assert.equal(plan.module, 'edit');
    assert.deepEqual(plan.items[0].imageArgs, [baseImage, ...approved.map(sample => join(root, 'projects/cellgame/styles/cellgame', sample.path))]);
    assert.match(plan.items[0].prompt, /输入图1仅用于：被改的底图/);
    assert.match(plan.items[0].prompt, /输入图2 起是风格样张/);
    assert.equal(plan.styleReferences.status, 'approved');
    assert.deepEqual(plan.styleReferences.samples.map(sample => sample.id), ['sample-1', 'sample-2']);
    assert.equal(plan.refs.length, 3, '样张与底图一起进入计划引用并参与哈希校验');
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('text-only keeps the rules and drops every sample image', async () => {
  const { root, settings } = settingsFor('gpt-image-2.6-flare', 'openai-images');
  try {
    adoptSamples(root, 2);
    const plan = await compileConversation({ ...base, stylePack: packOf(root, { mode: 'text-only' }) }, settings);
    assert.equal(plan.styleReferences.status, 'text-only');
    assert.deepEqual(plan.items[0].imageArgs, []);
    assert.match(plan.items[0].prompt, /采用数字卡通插画表现/);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('samples that no longer match the current rules are refused instead of silently reused', async () => {
  const { root, settings } = settingsFor('gpt-image-2.6-flare', 'openai-images');
  try {
    adoptSamples(root, 1, { rulesHash: 'stale-rules-hash' });
    await assert.rejects(compileConversation({ ...base, stylePack: packOf(root) }, settings), /风格规则已更新，运行时参考均待复核/);
    const textOnly = await compileConversation({ ...base, stylePack: packOf(root, { mode: 'text-only' }) }, settings);
    assert.equal(textOnly.styleReferences.status, 'text-only');
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('an unknown or unconfirmed style pack fails before anything is submitted', async () => {
  const { root, settings } = settingsFor('gpt-image-2.6-flare', 'openai-images');
  try {
    await assert.rejects(compileConversation({ ...base, stylePack: packOf(root, { styleId: 'missing-style' }) }, settings), /核心 missing-style 不属于工程 cellgame/);
    await assert.rejects(compileConversation({ ...base, stylePack: { workspace: root, projectId: 'cellgame', styleId: 'cellgame', mode: 'fast' } }, settings), /stylePack\.mode 必须为 approved 或 text-only/);
    await assert.rejects(compileConversation({ ...base, stylePack: { workspace: root, projectId: 'cellgame', styleId: 'cellgame', extra: 1 } }, settings), /stylePack 不支持字段 extra/);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('the model reference budget covers the base image and every approved sample', async () => {
  const { root, settings } = settingsFor('qwen-image-3.0', 'dashscope');
  try {
    adoptSamples(root, 3);
    const baseImage = join(root, 'base.png');
    writeFileSync(baseImage, await sharp({ create: { width: 64, height: 64, channels: 3, background: '#321' } }).png().toBuffer());
    await assert.rejects(compileConversation({ ...base, mode: 'edit', images: [{ path: baseImage, purpose: '被改的底图' }], stylePack: packOf(root) }, settings),
      /参考输入图片超过模型上限/, '底图加样张超过模型上限时必须在编译期拒绝');
    const withinBudget = await compileConversation({ ...base, mode: 'edit', images: [{ path: baseImage, purpose: '被改的底图' }], stylePack: packOf(root, { mode: 'text-only' }) }, settings);
    assert.equal(withinBudget.items[0].imageArgs.length, 1);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('the request identity covers the style pack, so a re-submitted request cannot swap it', async () => {
  const { root, settings } = settingsFor('gpt-image-2.6-flare', 'openai-images');
  try {
    const first = await compileConversation({ ...base, stylePack: packOf(root) }, settings);
    const second = await compileConversation({ ...base, stylePack: packOf(root, { mode: 'text-only' }) }, settings);
    assert.notEqual(first.sources.requestHash, second.sources.requestHash);
    assert.notEqual(first.planHash, second.planHash);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('a tampered sample file is rejected before the plan is used', async () => {
  const { root, settings } = settingsFor('gpt-image-2.6-flare', 'openai-images');
  try {
    const [sample] = adoptSamples(root, 1);
    const plan = await compileConversation({ ...base, stylePack: packOf(root) }, settings);
    assert.equal(plan.refs.length, 1);
    writeFileSync(join(root, 'projects/cellgame/styles/cellgame', sample.path), 'tampered');
    await assert.rejects(compileConversation({ ...base, stylePack: packOf(root) }, settings), /运行时参考缺失或已改变/);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('a style pack plan carries its core snapshot, so task start does not mistake it for an old style plan', async () => {
  const { root, settings } = settingsFor('gpt-image-2.6-flare', 'openai-images');
  try {
    adoptSamples(root, 1);
    const plan = await compileConversation({ ...base, stylePack: packOf(root) }, settings);
    assert.doesNotThrow(() => assertExecutableStyle(plan));
    assert.equal(plan.snapshots.core.coreHash, plan.sources.coreHash);
    assert.equal(hash(plan.snapshots.core), hash(readJson(join(root, 'projects/cellgame/styles/cellgame/core.json'))), '快照保留编译时的那份核心');
    const plain = await compileConversation({ ...base }, settings);
    assert.equal(plain.snapshots.core, undefined, '没有引用风格包的会话不写入核心快照');
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});
