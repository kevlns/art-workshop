<!-- Copyright © 2026 Vant <sl_kevln@163.com> -->

# 视频剪辑工具

用 `art-workshop video media status` 或 `v-cli art video media status` 检测当前 FFmpeg 和 ffprobe。检测会实际编码和解码短片、读取音视频轨，并提取 PNG 帧。通过检测的本机安装可直接使用。macOS 还会查找 Homebrew 的常用安装目录。

Windows x64、macOS Apple Silicon 和 macOS Intel 缺少可用工具时，首次处理视频会自动下载、验证和安装，随后继续当前操作。检测状态可查看下载字节和安装阶段。下载失败后可重新执行原操作，其他进程也可复用已完成的安装。

自动安装使用固定的 FFmpeg 6.1.1 发行物，按平台校验归档和展开文件的 SHA-256、文件大小与可执行架构。下载在当前用户的 `VANT_HOME/tools/art-workshop/ffmpeg` 下完成。默认 `VANT_HOME` 为用户目录下的 `.vant`。安装目录保留发行物随附的授权和构建说明。 [FFmpeg 6.1.1 发行物](https://github.com/eugeneware/ffmpeg-static/releases/tag/b6.1.1)

需要使用指定安装时，在剪辑工具设置中填写 `ffmpeg` 的绝对路径，并将 `ffprobe` 放在同一目录。独立 CLI 也支持 `VANT_FFMPEG`。清空配置和对应环境变量后，可恢复自动检测与安装。
