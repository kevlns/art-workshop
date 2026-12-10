// Copyright © 2026 Vant <sl_kevln@163.com>
import { readFile, stat } from "node:fs/promises";
import { RemoteError, requestJson } from "../transport/http.mjs";

/**
 * MiniMax H3 rejects seed, mask, negative prompt and transparent background outright,
 * so the wire body carries only the parameters the upstream accepts. Negative constraints
 * reach the model through the compiled prompt because the declaration sets negativeInPrompt.
 */
function fields(request) {
  return {
    model: request.model,
    prompt: request.prompt,
    size: request.size.replace("*", "x"),
    n: request.count,
    output_format: "png",
    response_format: "b64_json",
  };
}
const endpointPath = (request) =>
  request.images.length ? "/images/edits" : "/images/generations";

export const minimaxImagesAdapter = {
  id: "minimax-images",
  label: "MiniMax Images",
  version: 1,
  cancellation: "unsupported",
  preview: (request) => ({
    ...fields(request),
    ...(request.images.length
      ? { images: request.images.map((image) => ({ image_url: image })) }
      : {}),
  }),
  commandPreview: (request) => ["POST", "/v1" + endpointPath(request)],
  async prepare(request, context) {
    const config = JSON.parse(process.env.ART_IMAGE_CONNECTION || "{}"),
      key = process.env.ART_IMAGE_KEY;
    if (config.api !== "minimax-images" || !key)
      throw Error("MiniMax Images 连接或凭据未配置");
    const base = new URL(config.baseUrl);
    if (
      base.protocol !== "https:" ||
      base.username ||
      base.password ||
      base.search ||
      base.hash
    )
      throw Error("图片接口地址无效");
    const endpoint = base.href.replace(/\/$/, "");
    if (context.baseUrl && context.baseUrl.replace(/\/$/, "") !== endpoint)
      throw Error("图片连接地址与冻结请求不同");
    const url =
      endpoint +
      (/\/v1$/.test(endpoint) ? "" : "/v1") +
      endpointPath(request);
    const headers = {
      Authorization: "Bearer " + key,
      "Content-Type": "application/json",
    };
    const body = fields(request);
    if (request.images.length) {
      const { default: sharp } = await import("sharp");
      const images = [];
      for (const [index, file] of request.images.entries()) {
        if ((await stat(file)).size > request.inputPolicy.maxBytes)
          throw Error("参考图片过大");
        const bytes = await readFile(file),
          { format } = await sharp(bytes).metadata();
        if (!request.inputPolicy.formats.includes(format))
          throw Error("参考图片格式不受支持");
        images.push({
          image_url: `data:image/${format};base64,${bytes.toString("base64")}`,
        });
      }
      body.images = images;
    }
    return { endpoint, url, headers, body };
  },
  async submit(request, context) {
    const { url, headers, body } = context.prepared;
    const result = await requestJson(url, {
      ...context,
      method: "POST",
      headers,
      body,
      timeout: request.transport.timeoutMilliseconds,
      maxResponseBytes: 128 * 1024 * 1024,
    });
    if (!Array.isArray(result.data) || result.data.length !== request.count)
      throw new RemoteError("图片结果数量无效", { unsettled: true });
    // Upstream always returns n entries and bills only the successful ones. A failed entry
    // is a definite outcome, so it must not be reported as unsettled.
    const failed = result.data.filter(
      (item) => !item?.b64_json && !item?.url,
    );
    if (failed.length)
      throw new RemoteError(
        "MiniMax 图片生成失败：" +
          (failed[0]?.error?.message ||
            failed[0]?.error ||
            "上游未返回产物"),
      );
    if (
      result.data.every(
        (item) => typeof item?.b64_json === "string" && item.b64_json.length > 0,
      )
    )
      return {
        state: "completed",
        inline: result.data.map((item) =>
          Buffer.from(item.b64_json, "base64"),
        ),
      };
    if (
      result.data.every((item) => {
        try {
          const u = new URL(item.url);
          return u.protocol === "https:" && !u.username && !u.password;
        } catch {
          return false;
        }
      })
    )
      return { state: "completed", urls: result.data.map((item) => item.url) };
    throw new RemoteError("图片响应缺少有效产物", { unsettled: true });
  },
  async query() {
    throw Error("同步图片请求没有远端任务 ID");
  },
};
