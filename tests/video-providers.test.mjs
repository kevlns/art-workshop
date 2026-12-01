// Copyright © 2026 Vant <sl_kevln@163.com>
import assert from "node:assert/strict";
import test from "node:test";
import {
  checkVideoProvider, createRemoteVideoProvider, normalizeVideoProviderBaseUrl,
  validateRemoteVideoRequest, videoProviderCatalog
} from "../lib/video/providers.mjs";

const apiKey = "private-test-credential";
const output = "https://media.example.com/result.mp4?signature=temporary";
const bailianUrl = "https://llm-test.cn-beijing.maas.aliyuncs.com/api/v1";
const config = (mode, parameters = {}) => ({ mode, parameters, prompt: "A paper lantern drifts above a river." });
const picture = (kind) => ({ kind, type: "image/png", bytes: Buffer.from(kind) });
const inline = (kind) => `data:image/png;base64,${Buffer.from(kind).toString("base64")}`;
const h3 = "MiniMax-H3";
const seedance = "doubao-seedance-2-5-260628";

function fixture(provider, selections, steps, connection = {}) {
  const calls = [];
  const fetcher = async (url, options) => {
    const step = steps[calls.length];
    assert.ok(step, `Unexpected request to ${url}`);
    calls.push({ url, ...options });
    if (step instanceof Error) throw step;
    return typeof step === "string" ? new Response(step) : Response.json(step.payload ?? step, { status: step.httpStatus ?? 200 });
  };
  const models = selections.map(value => typeof value === "string"
    ? { id: value, modes: Object.keys(videoProviderCatalog(provider).find(model => model.id === value).modes) } : value);
  const settings = { connection: { provider, models, ...connection }, apiKey, fetcher };
  return { settings, calls, adapter: createRemoteVideoProvider(settings) };
}

test("Packy catalog includes all supported models and their generation capabilities", () => {
  const catalog = videoProviderCatalog("packyapi");
  assert.deepEqual(catalog.map((item) => item.id), [
    h3, "MiniMax-H3-Lite", "MiniMax-H3-Highspeed", "MiniMax-H3-Max", "v6", "c1", "v6-max"
  ]);
  assert.deepEqual(catalog[0].fields.resolution.enum, ["768p"]);
  assert.ok(videoProviderCatalog("minimax")[0].fields.resolution.enum.includes("2k"));
  assert.equal(catalog.find(({ id }) => id === "v6").modes.boundary.last, true);
  assert.equal(catalog.find(({ id }) => id === "v6-max").modes.boundary.last, false);
  assert.equal(catalog.find(({ id }) => id === "c1").modes.reference, undefined);
  assert.equal(catalog.find(({ id }) => id === "MiniMax-H3-Max").fields.duration.minimum, 5);
  for (const model of videoProviderCatalog("bailian")) {
    assert.ok(model.maximumPixels);
    assert.equal(validateRemoteVideoRequest(model, config("unknown")).length, 1);
  }
});

test("MiniMax native request maps images, result and queued cancellation", async () => {
  const { adapter, calls } = fixture("minimax", [h3], [
    { task_id: "minimax-1" },
    { task: { status: "succeeded", content: { url: output } } },
    { task: { status: "queued" } },
    { task_id: "minimax-2", action: "cancelled", status: "cancelled" },
    { task: { status: "cancelled" } }
  ]);
  const result = await adapter.submit({ model: h3, config: config("boundary", { resolution: "2k", duration: 4 }),
    assets: [picture("first"), picture("last")] });
  assert.deepEqual(result, { id: "minimax-1" });
  assert.deepEqual(await adapter.status(result.id), { state: "succeeded", url: output });
  assert.deepEqual(await adapter.cancel("minimax-2"), { state: "cancelled" });
  assert.deepEqual(calls.map(({ method, url }) => [method, url.pathname]), [
    ["POST", "/v2/video_generation"], ["GET", "/v2/query/video_generation/minimax-1"],
    ["GET", "/v2/query/video_generation/minimax-2"], ["DELETE", "/v2/video_generation/minimax-2"],
    ["GET", "/v2/query/video_generation/minimax-2"]
  ]);
  const sent = JSON.parse(calls[0].body);
  assert.deepEqual(sent.content.slice(1), ["first", "last"].map((kind) => ({
    type: "image_url", image_url: { url: inline(kind) }, role: `${kind}_frame`
  })));
  assert.equal(sent.resolution, "2K");
  assert.equal(sent.ratio, "adaptive");
  assert.equal(sent.duration, 4);
});

test("Ark Seedance sends typed reference images and never deletes a known completed record", async () => {
  const { adapter, calls } = fixture("ark", [seedance], [
    { id: "cgt-1" }, { status: "succeeded", content: { video_url: output } }
  ]);
  await adapter.submit({ model: seedance, config: config("reference", { audio: false, duration: 30 }), assets: [picture("reference")] });
  assert.deepEqual(await adapter.cancel("cgt-1"), { state: "succeeded", url: output });
  assert.equal(calls.length, 2);
  assert.equal(calls[0].url.pathname, "/api/v3/contents/generations/tasks");
  const sent = JSON.parse(calls[0].body);
  assert.equal(sent.generate_audio, false);
  assert.equal(sent.duration, 30);
  assert.deepEqual(sent.content[1], { type: "image_url", image_url: { url: inline("reference") }, role: "reference_image" });
});

test("Wan 2.7 and 3.0 use workspace routes and Wan image/parameter syntax", async () => {
  const { adapter, calls } = fixture("bailian", ["wan2.7-i2v", "wan3.0-video"], [
    { output: { task_id: "wan-1" } },
    { output: { task_id: "wan-2" } },
    { output: { task_status: "PENDING" } }, { request_id: "cancel-1" },
    { output: { task_status: "CANCELED" } }
  ], { baseUrl: bailianUrl });
  await adapter.submit({ model: "wan2.7-i2v", config: config("boundary"), assets: [picture("first"), picture("last")] });
  await adapter.submit({ model: "wan3.0-video", config: config("reference", { audio: false }), assets: [picture("reference")] });
  assert.deepEqual(await adapter.cancel("wan-2"), { state: "cancelled" });
  assert.equal(calls[0].url.href, `${bailianUrl}/services/aigc/video-generation/video-synthesis`);
  assert.equal(calls[0].headers["X-DashScope-Async"], "enable");
  assert.deepEqual(JSON.parse(calls[0].body).input.media, [
    { type: "first_frame", url: inline("first") }, { type: "last_frame", url: inline("last") }
  ]);
  assert.deepEqual(JSON.parse(calls[0].body).parameters, { duration: 5, resolution: "1080P" });
  assert.deepEqual(JSON.parse(calls[1].body).parameters, { duration: 5, resolution: "720P", ratio: "16:9", audio: false });
  assert.equal(calls[3].url.pathname, "/api/v1/tasks/wan-2/cancel");
  assert.equal(calls[3].method, "POST");
});

test("Packy dispatches PixVerse modes without a separate upload and preserves integer task IDs", async () => {
  const { adapter, calls } = fixture("packyapi", [h3, "v6", "c1", "v6-max"], [
    '{"ErrCode":0,"Resp":{"video_id":9223372036854775807}}',
    { ErrCode: 0, Resp: { video_id: 111 } },
    { ErrCode: 0, Resp: { video_id: 222 } },
    { ErrCode: 0, Resp: { status: 5 } },
    { ErrCode: 0, Resp: { status: 1, url: output } },
    { task: { status: "succeeded", content: { url: output } } }
  ]);
  const { id } = await adapter.submit({ model: "v6", config: config("text", { ratio: "21:9" }) });
  assert.equal(id, "9223372036854775807");
  await adapter.submit({ model: "v6-max", config: config("boundary"), assets: [picture("first")] });
  await adapter.submit({ model: "c1", config: config("boundary"), assets: [picture("first"), picture("last")] });
  await assert.rejects(adapter.status(id), { code: "video-remote-invalid" });
  assert.deepEqual(await adapter.status(id, { model: "v6" }), { state: "running" });
  assert.deepEqual(await adapter.status(id, { model: "v6" }), { state: "succeeded", url: output });
  assert.deepEqual(await adapter.status("h3-id", { model: h3 }), { state: "succeeded", url: output });
  assert.deepEqual(calls.map(({ url }) => url.pathname), [
    "/v2/video/text/generate", "/v2/video/img/generate", "/v2/video/transition/generate",
    `/v2/video/result/${id}`, `/v2/video/result/${id}`, "/v2/query/video_generation/h3-id"
  ]);
  for (const { url, headers, redirect } of calls) {
    assert.equal(url.origin, "https://cf.api.fan");
    assert.equal(headers.Authorization, `Bearer ${apiKey}`);
    assert.equal(redirect, "error");
  }
  assert.notEqual(calls[0].headers["Ai-trace-id"], calls[1].headers["Ai-trace-id"]);
  assert.equal(JSON.parse(calls[0].body).aspect_ratio, "21:9");
  assert.equal(JSON.parse(calls[1].body).img_url, inline("first"));
  assert.equal(JSON.parse(calls[2].body).first_frame_img_url, inline("first"));
  assert.equal(JSON.parse(calls[2].body).last_frame_img_url, inline("last"));
});

test("read-only checks verify auth independently of generation capability", async () => {
  const direct = fixture("ark", [seedance], [{ items: [], total: 0 }]);
  assert.deepEqual(await checkVideoProvider(direct.settings), { ok: true, models: null, missingModels: null });
  assert.equal(direct.calls[0].method, "GET");
  const packy = fixture("packyapi", [h3, "c1"], [{ data: [{ id: h3 }, { id: "v6" }, { id: "not-a-video-model" }] }]);
  assert.deepEqual(await checkVideoProvider(packy.settings), { ok: true, models: [h3], missingModels: ["c1"] });
  assert.equal(packy.calls[0].url.pathname, "/v1/models");
});

test("a direct submit enforces the connection's saved model modes before any HTTP request", async () => {
  const { adapter, calls } = fixture("packyapi", [{ id: h3, modes: ["text"] }], [{ task_id: "original" }]);
  const advertised = videoProviderCatalog("packyapi")[0];
  for (const [model, mode, assets] of [
    [advertised, "boundary", [picture("first")]],
    [advertised, "reference", [picture("reference")]],
    ["v6", "text", []]
  ]) {
    await assert.rejects(adapter.submit({ model, config: config(mode), assets }), { code: "video-remote-invalid" });
  }
  assert.equal(calls.length, 0);
  assert.deepEqual(await adapter.submit({ model: h3, config: config("text") }), { id: "original" });
});

test("connection validation, ambiguous submission and provider errors never expose secrets", async () => {
  assert.equal(normalizeVideoProviderBaseUrl("packyapi", "https://cf.api.fan/v1/"), "https://cf.api.fan");
  assert.equal(normalizeVideoProviderBaseUrl("ark", "https://ark.cn-beijing.volces.com/"), "https://ark.cn-beijing.volces.com/api/v3");
  for (const url of ["http://cf.api.fan", "https://cf.api.fan.example.com", "https://cf.api.fan:445", "https://a:b@cf.api.fan", "https://cf.api.fan?secret=oops"]) {
    assert.throws(() => normalizeVideoProviderBaseUrl("packyapi", url), { code: "video-remote-invalid" });
  }
  const { adapter, calls } = fixture("minimax", [h3], [
    new Error(apiKey), { httpStatus: 502, payload: { error: apiKey } }, { foo: "unexpected" },
    { httpStatus: 401, payload: { error: apiKey } },
    { httpStatus: 400, payload: { error: { message: `仅支持分辨率 768P。Bearer ${apiKey} https://hidden.example/secret data:image/png;base64,aGVsbG8= ${"x".repeat(50)}` } } },
    { task: { status: "succeeded", content: { url: "http://unsafe.example/result.mp4" } } }
  ]);
  await assert.rejects(adapter.submit({ model: h3, config: config("text"), signal: AbortSignal.abort() }), { code: "video-remote-request-cancelled" });
  assert.equal(calls.length, 0);
  for (const expected of ["video-remote-submit-unknown", "video-remote-submit-unknown", "video-remote-submit-unknown", "video-remote-auth"]) {
    await assert.rejects(adapter.submit({ model: h3, config: config("text") }), (error) =>
      error.code === expected && !JSON.stringify(error).includes(apiKey) && !error.message.includes(apiKey));
  }
  assert.equal(calls.length, 4);
  await assert.rejects(adapter.submit({ model: h3, config: config("text") }), (error) =>
    error.code === "video-remote-rejected" && error.message.includes("仅支持分辨率 768P") &&
    ![apiKey, "hidden.example", "aGVsbG8=", "x".repeat(50)].some((value) => error.message.includes(value)));
  await assert.rejects(adapter.status("minimax-1"), { code: "video-remote-response" });
});
