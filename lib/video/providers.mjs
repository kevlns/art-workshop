// Copyright © 2026 Vant <sl_kevln@163.com>
import { randomUUID } from "node:crypto";
import { videoProviderCatalog, videoProviderDefaults } from "./provider-catalog.mjs";

export { videoProviderCatalog, videoProviderDefaults };

const errors = {
  invalid: "video-remote-invalid",
  connection: "video-remote-connection",
  auth: "video-remote-auth",
  rejected: "video-remote-rejected",
  response: "video-remote-response",
  submitUnknown: "video-remote-submit-unknown",
  cancelled: "video-remote-request-cancelled"
};

function providerError(code, message, status) {
  return Object.assign(new Error(message), { code }, status === undefined ? {} : { status });
}

const trustedHosts = {
  minimax: /^api\.(?:minimaxi\.com|minimax\.io)$/,
  ark: /^ark\.[a-z0-9-]+\.volces\.com$/,
  bailian: /^[a-z0-9][a-z0-9-]*\.[a-z0-9-]+\.maas\.aliyuncs\.com$/,
  packyapi: /^(?:cf|slb-v1)\.api\.fan$/
};
const prefixes = { minimax: "", ark: "/api/v3", bailian: "/api/v1", packyapi: "" };

export function normalizeVideoProviderBaseUrl(provider, value) {
  if (!Object.hasOwn(trustedHosts, provider)) throw providerError(errors.invalid, "视频供应商无效");
  let url;
  try {
    url = new URL(value?.trim() || videoProviderDefaults[provider]);
  } catch {
    throw providerError(errors.invalid, "请填写供应商的 HTTPS API 地址");
  }
  if (url.protocol !== "https:" || !trustedHosts[provider].test(url.hostname) ||
    url.username || url.password || url.port || url.search || url.hash) {
    throw providerError(errors.invalid, "请填写供应商官方 HTTPS API 地址");
  }
  const prefix = prefixes[provider];
  const path = url.pathname.replace(/\/+$/, "");
  if (path && path !== prefix && !(provider === "packyapi" && path === "/v1")) {
    throw providerError(errors.invalid, "视频接口基础地址的路径无效");
  }
  return url.origin + prefix;
}

const roles = { first: "first_frame", last: "last_frame", reference: "reference_image" };
const arkTaskPath = "/contents/generations/tasks";
const bailianSubmitPath = "/services/aigc/video-generation/video-synthesis";
const minimaxSubmitPath = "/v2/video_generation";
const minimaxQueryPath = "/v2/query/video_generation";
const modesFor = { first: "first", last: "last", reference: "references" };

function inputErrors(model, mode, inputs) {
  const capability = model.modes[mode];
  if (!capability) return ["模型不支持此工作方式"];
  if (!Array.isArray(inputs)) return ["视频素材列表无效"];
  const count = { first: 0, last: 0, reference: 0 };
  for (const input of inputs) {
    const kind = input?.kind;
    if (!Object.hasOwn(modesFor, kind) || !capability[modesFor[kind]]) return ["视频模型不支持所选素材组合"];
    count[kind]++;
  }
  if (mode === "boundary" && (count.first !== 1 || count.last > 1)) return ["请选择一张首帧，尾帧最多一张"];
  if (mode === "reference" && (!count.reference || count.reference > model.maximumReferences)) {
    return [`请选择 1 至 ${model.maximumReferences} 张参考图`];
  }
  return [];
}

export function validateRemoteVideoRequest(model, config) {
  const inputIssues = inputErrors(model, config.mode, config.inputs ?? []);
  const issues = [...inputIssues];
  if (typeof config.prompt !== "string" || !config.prompt.trim()) issues.push("请填写视频提示词");
  const params = config.parameters ?? {};
  for (const key of Object.keys(params)) {
    if (!Object.hasOwn(model.fields, key)) issues.push(`不支持的参数：${key}`);
  }
  for (const [key, field] of Object.entries(model.fields)) {
    const value = Object.hasOwn(params, key) ? params[key] : field.default;
    if ((field.type === "integer" && (!Number.isInteger(value) || value < field.minimum || value > field.maximum)) ||
      (field.enum && !field.enum.includes(value)) || (field.type === "boolean" && typeof value !== "boolean")) {
      issues.push(`${field.label}不在模型支持范围内`);
    }
  }
  if (model.protocol === "minimax" && config.mode === "text" && params.ratio === "adaptive") {
    issues.push("MiniMax 文生视频需要指定宽高比");
  }
  return issues;
}

const pictureTypes = {
  minimax: ["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"],
  ark: ["image/jpeg", "image/png", "image/webp", "image/bmp", "image/tiff", "image/gif", "image/heic", "image/heif"],
  bailian: ["image/jpeg", "image/png", "image/webp", "image/bmp"],
  pixverse: ["image/jpeg", "image/png", "image/webp"]
};
const maximumImageMb = { minimax: 30, ark: 30, bailian: 20, pixverse: 20 };
const maxRequestBytes = 64_000_000;

function inlineImages(model, assets) {
  let encodedBytes = 0;
  for (const asset of assets) {
    if (!pictureTypes[model.protocol].includes(asset.type) || !Buffer.isBuffer(asset.bytes) ||
      !asset.bytes.length || asset.bytes.length >= 1_000_000 * maximumImageMb[model.protocol]) {
      throw providerError(errors.invalid, "素材图片的格式或大小超出视频模型支持范围");
    }
    encodedBytes += Math.ceil(asset.bytes.length / 3) * 4;
  }
  if (encodedBytes >= maxRequestBytes) throw providerError(errors.invalid, "素材合计超过视频请求数据大小上限");
  return assets.map((asset) => ({
    kind: asset.kind, role: roles[asset.kind],
    url: `data:${asset.type};base64,${asset.bytes.toString("base64")}`
  }));
}

function requestBody(model, config, images) {
  const params = Object.fromEntries(Object.entries(model.fields).map(([key, field]) => [key, field.default]));
  const { duration, resolution, ratio, audio } = { ...params, ...config.parameters };
  const { prompt, mode } = config;
  const actualRatio = model.modes[mode].ratioFromFrame ? "adaptive" : ratio;
  const content = [
    { type: "text", text: prompt },
    ...images.map(({ role, url }) => ({ type: "image_url", role, image_url: { url } }))
  ];
  const id = model.id;
  switch (model.protocol) {
    case "minimax":
      return [minimaxSubmitPath, { model: id, content, duration, resolution: resolution.toUpperCase(), ratio: actualRatio }];
    case "ark":
      return [arkTaskPath, { model: id, content, duration, resolution, ratio: actualRatio, generate_audio: audio }];
    case "bailian":
      return [bailianSubmitPath, {
        model: id,
        input: { prompt, ...(images.length && { media: images.map(({ role, url }) => ({ type: role, url })) }) },
        parameters: { duration, resolution: resolution.toUpperCase(), ratio: ratio === undefined ? undefined : actualRatio, audio }
      }];
    case "pixverse": {
      const body = { model: id, prompt, duration, quality: resolution, generate_audio_switch: audio };
      const first = images.find((image) => image.kind === "first");
      const last = images.find((image) => image.kind === "last");
      // Packy accepts these URI fields and performs the upstream image upload.
      if (last) return ["/v2/video/transition/generate", { ...body, first_frame_img_url: first.url, last_frame_img_url: last.url }];
      if (first) return ["/v2/video/img/generate", { ...body, img_url: first.url }];
      return ["/v2/video/text/generate", { ...body, aspect_ratio: ratio }];
    }
  }
}

function businessError(protocol, data) {
  if (protocol === "pixverse") return Number(data.ErrCode) !== 0;
  if (protocol === "bailian") return Boolean(data.code);
  return Boolean(data.error && !data.status && !data.task) || Boolean(Number(data.base_resp?.status_code ?? 0));
}

function safeDetail(data, key, prompt) {
  const message = data?.error?.message ?? data?.base_resp?.status_msg ?? data?.Error?.Message ?? data?.ErrMsg ?? data?.message;
  if (typeof message !== "string" || message.length > 8_192 || /[{}<>]/u.test(message)) return "";
  let cleaned = message;
  for (const privateValue of [key, encodeURIComponent(key), prompt]) {
    if (privateValue) cleaned = cleaned.replaceAll(privateValue, "[已隐藏]");
  }
  return cleaned
    .replace(/[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+|\bdata:[^\s"'<>]+/giu, "[地址已隐藏]")
    .replace(/\bBearer\s+[^\s,"']+/giu, "Bearer [已隐藏]")
    .replace(/\b(?:api[ _-]?key|secret|token)\s*[:=]\s*["']?[^\s,"']+/giu, "[凭据已隐藏]")
    .replace(/[\p{L}\d_+/=-]{40,}/gu, "[内容已隐藏]")
    .replace(/[\p{Cc}\p{Cf}]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 240);
}

async function errorResponse(response) {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > 65_536) {
        await reader.cancel();
        return null;
      }
      text += decoder.decode(value, { stream: true });
    }
  } catch {
    return null;
  } finally {
    reader.releaseLock();
  }
}

const pixverseUnknownErrors = new Set([500, 99999, 499001, 500010, 500100, 500313, 701007]);

function createRequest(connection, apiKey, fetcher) {
  const { provider, baseUrl } = connection;
  const base = normalizeVideoProviderBaseUrl(provider, baseUrl);
  const key = typeof apiKey === "string" && apiKey.trim();
  if (!key || /[^\x21-\x7e]/.test(key)) throw providerError(errors.auth, "视频接口需要可用的 API Key");
  return async ({ protocol, path, method = "GET", body, signal, submitting = false }) => {
    const headers = { Authorization: `Bearer ${key}`, Accept: "application/json" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    if (protocol === "pixverse") headers["Ai-trace-id"] = randomUUID();
    if (protocol === "bailian" && submitting) headers["X-DashScope-Async"] = "enable";
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const prompt = body?.prompt ?? body?.input?.prompt ?? body?.content?.find((part) => part.type === "text")?.text;
    if (payload && Buffer.byteLength(payload) > maxRequestBytes) throw providerError(errors.invalid, "视频请求数据过大");
    if (signal?.aborted) throw providerError(errors.cancelled, "视频请求已取消");
    const timeout = AbortSignal.timeout(submitting ? 120_000 : 15_000);
    const deadline = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let response;
    try {
      response = await fetcher(new URL(base + path), { method, headers, body: payload, signal: deadline, redirect: "error" });
    } catch {
      if (submitting) throw providerError(errors.submitUnknown, "视频提交结果待核对");
      if (signal?.aborted) throw providerError(errors.cancelled, "视频请求已取消");
      throw providerError(errors.connection, "视频供应商暂时无法连接");
    }
    if (!response.ok) {
      const status = response.status;
      if (submitting && (status >= 500 || status === 408 || status === 409)) {
        await response.body?.cancel().catch(() => {});
        throw providerError(errors.submitUnknown, `视频提交结果待核对（HTTP ${status}）`, status);
      }
      if (status === 401 || status === 403) {
        await response.body?.cancel().catch(() => {});
        throw providerError(errors.auth, `视频供应商拒绝鉴权（HTTP ${status}）`, status);
      }
      const detail = safeDetail(await errorResponse(response), key, prompt);
      throw providerError(errors.rejected, `视频供应商拒绝请求（HTTP ${status}）${detail ? `：${detail}` : ""}`, status);
    }
    if (response.status === 204 && !submitting) return {};
    let data;
    try {
      // PixVerse IDs are JSON int64 values and must survive JavaScript number conversion.
      data = protocol === "pixverse"
        ? JSON.parse((await response.text()).replace(/("video_id"\s*:\s*)(\d+)(?=\s*[,}])/g, '$1"$2"'))
        : await response.json();
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
    } catch {
      if (submitting) throw providerError(errors.submitUnknown, "视频供应商返回的提交回执无法解析");
      throw providerError(errors.response, "视频供应商返回了无效的响应");
    }
    if (protocol === "pixverse" && !Number.isInteger(data.ErrCode)) {
      throw providerError(submitting ? errors.submitUnknown : errors.response, "PixVerse 回执缺少状态码");
    }
    if (businessError(protocol, data)) {
      if (submitting && (pixverseUnknownErrors.has(data.ErrCode) || Number(data.base_resp?.status_code) === 1000 ||
        data.code === "InternalError" || data.error?.type === "server_error")) {
        throw providerError(errors.submitUnknown, "视频提交结果待核对");
      }
      const detail = safeDetail(data, key, prompt);
      throw providerError(errors.rejected, `视频供应商返回业务错误${detail ? `：${detail}` : ""}`);
    }
    return data;
  };
}

function taskId(value) {
  return (typeof value === "string" && /^[a-zA-Z0-9_-]{1,256}$/.test(value)) ||
    (Number.isSafeInteger(value) && value > 0);
}

function providerTaskState(value) {
  const state = String(value ?? "").toLowerCase();
  if (state === "pending" || state === "queued") return "queued";
  if (state === "running" || state === "processing") return "running";
  if (state === "succeeded" || state === "success") return "succeeded";
  if (state === "failed" || state === "fail" || state === "expired") return "failed";
  if (state === "cancelled" || state === "canceled") return "cancelled";
}

function normalizedStatus(state, rawUrl, failure) {
  if (!state) throw providerError(errors.response, "视频供应商未能确认任务状态");
  if (state === "failed") return { state, error: failure ?? "视频供应商报告生成失败" };
  if (state !== "succeeded") return { state };
  let url;
  try {
    url = new URL(rawUrl);
    if (url.protocol !== "https:" || url.username || url.password || url.port) throw new Error();
  } catch {
    throw providerError(errors.response, "视频供应商没有返回有效的 HTTPS 视频链接");
  }
  return { state, url: url.href };
}

function modelOnConnection(connection, value) {
  const id = typeof value === "string" ? value : value?.remoteModel ?? value?.id;
  const catalog = videoProviderCatalog(connection.provider, connection.group);
  const offered = connection.models?.length ? catalog.filter((item) => connection.models.includes(item.id)) : catalog;
  const match = offered.find((item) => item.id === id);
  if (match) return match;
  if (!id && offered.length && offered.every((item) => item.protocol === offered[0].protocol)) return offered[0];
  throw providerError(errors.invalid, "请求的模型不在当前视频连接的可用范围内");
}

export function createRemoteVideoProvider({ connection, apiKey, fetcher = fetch, model }) {
  const request = createRequest(connection, apiKey, fetcher);
  async function submit({ model: selected = model, config, assets = [], signal }) {
    const supported = modelOnConnection(connection, selected);
    const issues = validateRemoteVideoRequest(supported, { ...config, inputs: assets });
    if (issues.length) throw providerError(errors.invalid, issues.join("；"));
    const [path, body] = requestBody(supported, config, inlineImages(supported, assets));
    const data = await request({ protocol: supported.protocol, path, method: "POST", body, signal, submitting: true });
    const ids = { minimax: data.task_id, ark: data.id, bailian: data.output?.task_id, pixverse: data.Resp?.video_id };
    const id = ids[supported.protocol];
    if (!taskId(id) || String(id) === apiKey) throw providerError(errors.submitUnknown, "视频供应商未返回可核对的任务 ID");
    return { id: String(id) };
  }

  async function status(id, { signal, model: selected = model } = {}) {
    if (!taskId(id)) throw providerError(errors.invalid, "视频供应商任务 ID 无效");
    const { protocol } = modelOnConnection(connection, selected);
    switch (protocol) {
      case "minimax": {
        const data = await request({ protocol, path: `${minimaxQueryPath}/${id}`, signal });
        return normalizedStatus(providerTaskState(data.task?.status), data.task?.content?.url);
      }
      case "ark": {
        const data = await request({ protocol, path: `${arkTaskPath}/${id}`, signal });
        return normalizedStatus(providerTaskState(data.status), data.content?.video_url,
          data.status === "expired" ? "视频任务执行超时" : undefined);
      }
      case "bailian": {
        const data = await request({ protocol, path: `/tasks/${id}`, signal });
        return normalizedStatus(providerTaskState(data.output?.task_status), data.output?.video_url);
      }
      case "pixverse": {
        const data = await request({ protocol, path: `/v2/video/result/${id}`, signal });
        const value = Number(data.Resp?.status);
        const states = { 1: "succeeded", 5: "running", 7: "failed", 8: "failed" };
        return normalizedStatus(states[value], data.Resp?.url, value === 7 ? "视频供应商的内容审核未通过" : undefined);
      }
    }
  }

  async function cancel(id, { signal, model: selected = model } = {}) {
    const { cancelSupported, protocol } = modelOnConnection(connection, selected);
    if (!cancelSupported) throw providerError(errors.invalid, "此视频模型没有取消接口");
    const current = await status(id, { signal, model: selected });
    if (current.state !== "queued") return current;
    const path = {
      minimax: `${minimaxSubmitPath}/${id}`, ark: `${arkTaskPath}/${id}`, bailian: `/tasks/${id}/cancel`
    }[protocol];
    const result = await request({ protocol, path, method: protocol === "bailian" ? "POST" : "DELETE", signal });
    if (protocol === "minimax" && result.action === "deleted") {
      throw providerError(errors.response, "供应商已移除在取消前结束的任务记录");
    }
    return status(id, { signal, model: selected });
  }

  const cancelSupported = model
    ? modelOnConnection(connection, model).cancelSupported
    : videoProviderCatalog(connection.provider, connection.group).some((item) =>
      item.cancelSupported && (!connection.models?.length || connection.models.includes(item.id)));
  return { submit, status, ...(cancelSupported && { cancel }) };
}

export async function checkVideoProvider({ connection, apiKey, fetcher = fetch, signal }) {
  const { provider } = connection;
  const request = createRequest(connection, apiKey, fetcher);
  const paths = {
    minimax: `${minimaxQueryPath}?page_size=1`,
    ark: `${arkTaskPath}?page_size=1`,
    bailian: "/tasks?page_size=1",
    packyapi: "/v1/models"
  };
  const response = await request({ protocol: provider, path: paths[provider], signal });
  const list = ["bailian", "packyapi"].includes(provider) ? response.data : response.items;
  if (!Array.isArray(list)) throw providerError(errors.response, "视频供应商没有返回有效的连接检查结果");
  if (provider !== "packyapi") return { ok: true, models: null, missingModels: null };
  const known = new Set(videoProviderCatalog(provider, connection.group).map((model) => model.id));
  const models = [...new Set(list.map((entry) => entry?.id).filter((id) => known.has(id)))];
  const missingModels = (connection.models ?? []).filter((id) => !models.includes(id));
  return { ok: true, models, missingModels };
}
