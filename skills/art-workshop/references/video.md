<!-- Copyright © 2026 Vant <sl_kevln@163.com> -->

# 视频通道

先用 `art-workshop video describe --workspace <工程绝对根目录>` 或 `v-cli agent describe art --json` 取得当前能力与输入契约。视频使用独立的模型、工作流和任务，不复用图片计划或图片全局配置。

请求 JSON 放在工程内文件，通过 `--input` 传入。写操作使用稳定的原操作身份；运行还需要业务契约中的 `requestId`。读取、规划和保存配置不启动生成。只有用户意图明确包含执行时，才运行对应原生工具能力；宿主的权限及审批仍然适用。

- 先读任务、操作、设置和 revision，再准备更新或运行。
- 剧本规划、尾帧采纳、成片合成和精修使用各自明确动作，不用提示词替代前后依赖校验。
- 结果未知时查询原操作、原 `requestId / runId / upstreamId`；不更换 ID、入口或目标重投。
- 取消只处理原排队身份。服务不支持安全的单任务停止时保留原运行，不中断其他共享任务。
- 当前缺模型、FFmpeg、节点或服务时如实说明；保存成功不表示运行环境或生成已验收。

远程视频通过连接配置选择 MiniMax、方舟 Seedance、百炼 Wan 或 PackyAPI。在 `settings.connections[].models` 为每个模型填写 `id`，并在 `modes` 中选择至少一种该模型支持的生成方式。可选值为 `text`（文生视频）、`boundary`（首帧或首尾帧）和 `reference`（参考图）。例如 `{"id":"MiniMax-H3","modes":["text","boundary"]}` 启用文生和边界帧。读取 `describe` 返回的模型、模式和 `fields`，按实际配置选择分辨率、时长、比例与音频。

连接的 API Key 决定实际可访问的模型，由宿主从凭据服务注入运行进程。连接检查通过只读接口核对；真实生成结果由供应商回执和保存的可播放视频确认。远程任务始终使用原任务 ID 查询，使用 ffprobe 核对实际帧率、尺寸和时长。

## 视频模型能力

| 供应商 | 模型 | 文生 | 首帧 | 首尾帧 | 参考图 |
| --- | --- | --- | --- | --- | --- |
| MiniMax | MiniMax-H3、Lite、Highspeed、Max | 支持 | 支持 | 支持 | 支持 |
| 火山方舟 | Seedance 2.5、2.5 Flash、2.0、2.0 Fast、2.0 Mini | 支持 | 支持 | 支持 | 支持 |
| 百炼 | wan2.7-t2v | 支持 | — | — | — |
| 百炼 | wan2.7-i2v | — | 支持 | 支持 | — |
| 百炼 | wan2.7-r2v | — | — | — | 支持 |
| 百炼 | wan3.0-video、wan3.0-video-prime | 支持 | 支持 | 支持 | 支持 |
| PackyAPI | MiniMax-H3、Lite、Highspeed、Max | 支持 | 支持 | 支持 | 支持 |
| PackyAPI | PixVerse v6、c1 | 支持 | 支持 | 支持 | — |
| PackyAPI | PixVerse v6-max | 支持 | 支持 | — | — |

PackyAPI 的 MiniMax-H3 使用 768p。百炼连接填写对应地域和业务空间的官方 API 地址。其余尺寸、时长和参考图上限随具体模型变化，以 `describe` 返回的字段和模式为准。

## FFmpeg 与 ffprobe

使用 `art-workshop video media status` 检测。Windows x64、macOS arm64/x64 缺少可用工具时，首次需要处理视频的操作会在用户级缓存自动安装；已有通过检测的 FFmpeg 和 ffprobe 可直接使用。指定 `ffmpegPath` 或 `VANT_FFMPEG` 时，使用 FFmpeg 可执行文件的绝对路径，并将 ffprobe 放在同一目录。安装缓存独立于项目，无需修改系统 PATH。

## 项目与资产

独立工具的视频模型及工作流配置保存在工程 `.vant/config/video.json`，任务、素材与成片保存在 `.vant/video`。与图片通道分别读取各自的配置和 revision，不迁移或覆盖已有图片对象。

在 Vant 中将选定成片入美术仓时，交接任务 ID、成片 ID 和当前版本，接续工作台技能 `vant-asset-intake` 核验实际播放资产。
