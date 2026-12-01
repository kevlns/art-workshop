// Copyright © 2026 Vant <sl_kevln@163.com>
const commonRatios = ["16:9", "9:16", "1:1", "4:3", "3:4"];
const wideRatios = [...commonRatios, "21:9"];
const hd = ["720p", "1080p"];
const seedanceFast = ["480p", "720p"];
const seedanceStandard = [...seedanceFast, "1080p", "4k"];

// Sources: MiniMax Video Generation V2 API, PackyAPI public model catalog and
// gateway responses, Ark video API, Model Studio Wan 2.7/3.0 API, PixVerse Model Capability Map.
const minimax = [
  ["MiniMax-H3", ["480p", "768p", "2k"], 4],
  ["MiniMax-H3-Lite", ["480p", "768p"], 4],
  ["MiniMax-H3-Highspeed", ["480p", "768p"], 4],
  ["MiniMax-H3-Max", ["480p", "768p"], 5]
].map(([id, resolutions, minimum]) => ({
  id, name: id.replace("MiniMax-", "MiniMax "), protocol: "minimax", resolutions,
  minimum, maximum: 15, maximumReferences: 9, ratioFromFrame: true,
  ratios: id.endsWith("-Lite") ? wideRatios : [...wideRatios, "adaptive"]
}));
const packyMiniMax = [{ ...minimax[0], resolutions: ["768p"] }, ...minimax.slice(1)];

const ark = [
  ["2.5", "2-5-260628", seedanceStandard, 30, 30],
  ["2.5 Flash", "2-5-flash-261115", seedanceFast, 30, 10],
  ["2.0", "2-0-260128", seedanceStandard, 15, 9],
  ["2.0 Fast", "2-0-fast-260128", seedanceFast, 15, 9],
  ["2.0 Mini", "2-0-mini-260615", seedanceFast, 15, 9]
].map(([label, version, resolutions, maximum, maximumReferences]) => ({
  id: `doubao-seedance-${version}`, name: `Seedance ${label}`, protocol: "ark", resolutions,
  minimum: 4, maximum, maximumReferences, ratioFromFrame: version.startsWith("2-5"),
  ratios: [...wideRatios, "adaptive"], audio: true
}));

const bailian = [
  { id: "wan2.7-t2v", name: "万相 Wan 2.7 文生视频", modes: ["text"], ratios: commonRatios },
  { id: "wan2.7-i2v", name: "万相 Wan 2.7 图生视频", modes: ["boundary"], ratioFromFrame: true },
  { id: "wan2.7-r2v", name: "万相 Wan 2.7 参考生视频", modes: ["reference"], ratios: commonRatios, maximumReferences: 5 },
  { id: "wan3.0-video", name: "万相 Wan 3.0 视频生成" },
  { id: "wan3.0-video-prime", name: "万相 Wan 3.0 Prime" }
].map((model) => {
  const allModes = model.id.startsWith("wan3.");
  return {
    protocol: "bailian", minimum: 2, maximum: allModes ? 30 : 15, fps: 30,
    resolutions: allModes ? ["480p", ...hd] : hd,
    ...(allModes && { ratios: [...wideRatios, "adaptive"], maximumReferences: 10, audio: true }),
    ...model
  };
});

const pixverse = [
  ["v6", "V6", true], ["c1", "C1", true], ["v6-max", "V6 Max", false]
].map(([id, label, last]) => ({
  id, name: `PixVerse ${label}`, protocol: "pixverse", last,
  minimum: 1, maximum: 15, resolutions: ["360p", "540p", ...hd],
  ratios: [...wideRatios, "2:3", "3:2"], audio: false, ratioFromFrame: true
}));

export const videoProviderDefaults = Object.freeze({
  minimax: "https://api.minimaxi.com",
  ark: "https://ark.cn-beijing.volces.com/api/v3",
  bailian: "",
  packyapi: "https://cf.api.fan"
});

const maxPixels = {
  "720p": 1320 * 800, "768p": 1792 * 768, "1080p": 2240 * 1080,
  "2k": 3360 * 1440, "4k": 3326 * 2494
};

function descriptor(provider, model) {
  const { id, name, protocol, resolutions, minimum, maximum, ratios, audio } = model;
  const maximumReferences = model.maximumReferences ?? 0;
  const modes = {};
  const supportedModes = model.modes ?? ["text", "boundary", ...(maximumReferences ? ["reference"] : [])];
  for (const mode of supportedModes) {
    modes[mode] = {
      template: protocol, first: mode === "boundary", last: mode === "boundary" && (model.last ?? true),
      middle: false, references: mode === "reference",
      ...(mode === "boundary" && { requireBoundary: true, ratioFromFrame: Boolean(model.ratioFromFrame) })
    };
  }
  return {
    id, name, adapter: "remote", provider, protocol, modes, maximumReferences,
    cancelSupported: protocol !== "pixverse",
    fields: {
      duration: { label: "时长 / 秒", type: "integer", default: 5, minimum, maximum, step: 1 },
      resolution: { label: "分辨率", type: "string", default: resolutions[1] ?? resolutions[0], enum: resolutions },
      ...(ratios && { ratio: { label: "宽高比", type: "string", default: "16:9", enum: ratios } }),
      ...(audio !== undefined && { audio: { label: "生成音频", type: "boolean", default: audio } })
    },
    frames: { multiple: 1, offset: 1, maximum: maximum * (model.fps ?? 24) },
    maximumPixels: maxPixels[resolutions.at(-1)]
  };
}

export function videoProviderCatalog(provider) {
  let models;
  switch (provider) {
    case "minimax": models = minimax; break;
    case "ark": models = ark; break;
    case "bailian": models = bailian; break;
    case "packyapi": models = [...packyMiniMax, ...pixverse]; break;
  }
  return structuredClone((models ?? []).map((model) => descriptor(provider, model)));
}

export function videoConnectionModels(connection) {
  if (Object.hasOwn(connection, "group") || !Array.isArray(connection.models) ||
    connection.models.length < 1 || connection.models.length > 100) {
    throw new Error("视频连接需要明确选择模型与生成方式");
  }
  const catalog = new Map(videoProviderCatalog(connection.provider).map((model) => [model.id, model]));
  const seen = new Set();
  return connection.models.map(selection => {
    const { id, modes } = selection ?? {};
    const model = catalog.get(id);
    if (!model) throw new Error("当前连接不支持所选视频模型");
    if (seen.has(id)) throw new Error("连接的模型 ID 重复");
    seen.add(id);
    if (!Array.isArray(modes) || modes.length === 0 || new Set(modes).size !== modes.length ||
      modes.some((mode) => typeof mode !== "string" || !Object.hasOwn(model.modes, mode))) {
      throw new Error("请选择模型支持的生成方式，每项至少选择一种且不可重复");
    }
    return {
      ...model,
      modes: Object.fromEntries(Object.entries(model.modes).filter(([mode]) => modes.includes(mode))),
      maximumReferences: modes.includes("reference") ? model.maximumReferences : 0
    };
  });
}
