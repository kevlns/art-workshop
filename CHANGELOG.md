<!-- Copyright © 2026 Vant <sl_kevln@163.com> -->

# 更新日志

## 1.0.2 · 2026-12-10

- 图片新增 GPT Image 2.6 Flare 与 Sunburst，画质档位在 auto、low、medium、high 之外增加 xhigh 与 max。本轮只接入静态图输出。
- 图片新增 MiniMax H3-Image 与 Highspeed，使用独立的 minimax-images 协议和适配器，不与 OpenAI Images 共用请求与回执语义。
- MiniMax 适配器按项判定结果：上游只对成功项计费，失败项作为确定失败回执，不标记为待核对。单次请求只生成一张，批量会丢弃已计费的产物。
- MiniMax 声明负向约束并入主提示词，且不发送 seed、蒙版和透明背景参数。

## 1.0.1 · 2026-12-01

- 视频支持 MiniMax、方舟 Seedance、百炼 Wan 和 PackyAPI。每条连接可按模型启用所需的生成方式。
- 远程运行按原供应商任务 ID 恢复和查询。旧设置保留原模型身份，读取后可按原版本保存新配置。
- Windows x64、macOS Apple Silicon 和 Intel 支持按需安装经校验的 FFmpeg 与 ffprobe。Apple Silicon 本地图片环境支持 MPS。

## 1.0.0 · 2026-11-30

- 统一产品文档、安装入口和 Agent 命令参考。
- 图片支持已登记的 DashScope 和 OpenAI Images 协议。视频取消保留原任务身份和上游状态。
- 随包分发 Spine 4.2 拆件、骨架与动作构建、WebGL 取帧命令及指南。

## 0.6.3

- GPT Image 2.5 Flare 与 Sunburst 支持 OpenAI Images 文生图与参考图编辑，图片结果支持 HTTPS 下载或 Base64 落盘。
- Packy 全球端点为 `https://cf.api.fan`，每个请求生成一张图片。连接需使用 image 分组凭据。[接口文档](https://docs.packyapi.ai/docs/paint/GPTImage.html)


## 0.5.0 · 2026-10-28

- 新增主体材质、资产规格光照能力与独立文字规格，区分视觉特征和画面文字。
- 新编译计划记录编译版本，历史计划保持原哈希和执行身份。
- 任务读取提供只读有效规格，生成和编辑共用字段契约及文字保真负向。
- 增加旧任务、旧计划执行定版和多后端请求回归。

## 0.3.8 · 2026-10-16

- 修正出图对象参考导入参数的 CLI 校验，并增加真实命令回归。

## 0.3.7 · 2026-10-16

- 统一简体中文文档结构、Vant 品牌与版权声明。
- 对齐当前命令、数据边界、生成文档和发布包内容。

版本历史集中记录于本文件，当前使用方式见 README。
