// Copyright © 2026 Vant <sl_kevln@163.com>
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compileConversation } from '../lib/conversation.mjs';
import { loadSettings } from '../lib/settings.mjs';
import { writeJson } from '../lib/shared.mjs';

function remoteSettings() {
  const root = mkdtempSync(join(tmpdir(), 'aw-conversation-params-'));
  const file = join(root, 'config.json');
  writeJson(file, {
    paths: { workspace: root, output: join(root, 'output'), refs: join(root, 'refs'), cache: join(root, 'cache') },
    execution: { promptExtend: false },
    generation: { defaultBackend: 'bailian', backends: { bailian: { provider: 'bailian', model: 'gpt-image-2.6-flare', credentialReference: { api: 'openai-images', baseUrl: 'https://example.test' }, execution: {} } } },
    autoSyncSkills: false,
  });
  return { settings: loadSettings({ file }), root };
}

function localSettings() {
  const root = mkdtempSync(join(tmpdir(), 'aw-conversation-sampling-'));
  const file = join(root, 'config.json');
  writeJson(file, {
    paths: { workspace: root, output: join(root, 'output'), refs: join(root, 'refs'), cache: join(root, 'cache') },
    generation: { defaultBackend: 'local', backends: { local: { provider: 'comfyui', model: 'qwen-image-2.1-UC-Q4_K_M.gguf', endpoints: ['http://127.0.0.1:8188/'] } } },
    autoSyncSkills: false,
  });
  return { settings: loadSettings({ file }), root };
}

const base = { sessionId: 'session-params', requestId: 'request-params', mode: 'generate', prompt: '一个圆形播放按钮图标，居中', size: '1024*1024' };

test('an omitted seed stays deterministic per session and request, and an explicit seed reaches the wire', async () => {
  const { settings, root } = remoteSettings();
  try {
    const omitted = await compileConversation(base, settings);
    const repeat = await compileConversation({ ...base, prompt: '另一段提示词' }, settings);
    assert.equal(omitted.items[0].seed, repeat.items[0].seed, '省略种子时同一会话与请求身份必须得到同一种子');
    const explicit = await compileConversation({ ...base, requestId: 'request-explicit', seed: 777 }, settings);
    assert.equal(explicit.items[0].seed, 777);
    assert.equal(explicit.items[0].request.parameters.seed, 777);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('a seed outside the safe integer range or off the integer grid is rejected before dispatch', async () => {
  const { settings, root } = remoteSettings();
  try {
    await assert.rejects(compileConversation({ ...base, seed: 1.5 }, settings), /seed 必须为 0～2147483647 的整数/);
    await assert.rejects(compileConversation({ ...base, seed: -1 }, settings), /seed 必须为 0～2147483647 的整数/);
    await assert.rejects(compileConversation({ ...base, seed: 2147483648 }, settings), /seed 必须为 0～2147483647 的整数/);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('model-declared fields reach the wire, and undeclared or out-of-enum values are rejected', async () => {
  const { settings, root } = remoteSettings();
  try {
    const declared = await compileConversation({ ...base, fields: { quality: 'xhigh' } }, settings);
    assert.equal(declared.items[0].request.parameters.quality, 'xhigh');
    await assert.rejects(compileConversation({ ...base, fields: { quality: 'bogus' } }, settings), /模型参数取值无效：quality/);
    await assert.rejects(compileConversation({ ...base, fields: { undeclared: 1 } }, settings), /模型不支持参数 undeclared/);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('promptExtend is a per-request decision that overrides the bridge default, and a model without it rejects it', async () => {
  const { settings, root } = remoteSettings();
  try {
    const inherited = await compileConversation(base, settings);
    assert.equal(inherited.execution.promptExtend, false, '未表态时沿用设置里的默认值');
    await assert.rejects(compileConversation({ ...base, fields: { promptExtend: true } }, settings),
      /gpt-image-2\.6-flare 不支持提示词扩写/, '模型未声明 promptExtend 时必须拒绝，而不是静默丢弃');
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }

  const dashscope = mkdtempSync(join(tmpdir(), 'aw-conversation-extend-'));
  const file = join(dashscope, 'config.json');
  writeJson(file, {
    paths: { workspace: dashscope, output: join(dashscope, 'output'), refs: join(dashscope, 'refs'), cache: join(dashscope, 'cache') },
    execution: { promptExtend: false },
    generation: { defaultBackend: 'bailian', backends: { bailian: { provider: 'bailian', model: 'qwen-image-3.0', credentialReference: { api: 'dashscope', baseUrl: 'https://example.test' }, execution: {} } } },
    autoSyncSkills: false,
  });
  try {
    const overridden = await compileConversation({ ...base, fields: { promptExtend: true } }, loadSettings({ file }));
    assert.equal(overridden.execution.promptExtend, true, '请求显式声明时必须覆盖默认值');
    assert.equal(overridden.items[0].request.parameters.prompt_extend, true);
  } finally { rmSync(dashscope, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('local sampling rides on the job snapshot so bindBackend applies it, and invalid options are rejected', async () => {
  const { settings, root } = localSettings();
  try {
    const request = { ...base, size: '512*512', backend: 'local' };
    const without = await compileConversation(request, settings);
    assert.equal(without.backend.options ?? null, null);
    const withSampling = await compileConversation({ ...request, sampling: { steps: 30, cfg: 4.5, sampler: 'euler', scheduler: 'simple' } }, settings);
    assert.deepEqual(withSampling.backend.options, { steps: 30, cfg: 4.5, sampler: 'euler', scheduler: 'simple' });
    const partial = await compileConversation({ ...request, requestId: 'request-partial', sampling: { cfg: 2 } }, settings);
    assert.deepEqual(partial.backend.options, { cfg: 2 }, '只声明部分采样参数时其余沿用工作流默认');
    await assert.rejects(compileConversation({ ...request, sampling: { bogus: 1 } }, settings), /generation\.options 不支持字段 bogus/);
    await assert.rejects(compileConversation({ ...request, sampling: { cfg: 200 } }, settings), /cfg 必须为 0～100 的数值/);
    await assert.rejects(compileConversation({ ...request, sampling: { steps: 0 } }, settings), /steps 必须为 1～10000 的整数/);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});

test('a field the model does not declare cannot be smuggled through the sampling channel', async () => {
  const { settings, root } = remoteSettings();
  try {
    await assert.rejects(compileConversation({ ...base, sampling: { quality: 'xhigh' } }, settings), /generation\.options 不支持字段 quality/);
  } finally { rmSync(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 150 }); }
});
