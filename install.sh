#!/bin/sh
# Gloss 本机服务一键安装（macOS）：
#   1. Kokoro 朗读  → ~/.kokoro-tts（约 450 MB）
#   2. Whisper 听写 → ~/.gloss-whisper（约 600 MB，需要 Xcode 命令行工具来编译）
#   3. 登录后台项：Gloss 朗读服务、Gloss 语音识别、Gloss Ollama 设置
# 已经装好的部分会跳过，重复运行没关系。卸载后台项：sh services/install_background_items.sh uninstall
# AI 翻译和讲解用的 Ollama 体积大，不在这里装，见 README 的“本机 Ollama”。
set -eu
cd "$(dirname "$0")"
echo "== 1/3 Kokoro 朗读 =="
sh services/install_kokoro.sh
echo
echo "== 2/3 Whisper 听写 =="
sh services/install_whisper.sh
echo
echo "== 3/3 登录后台项 =="
sh services/install_background_items.sh
echo
echo "全部完成。接下来：在 Chrome 的 chrome://extensions 里点“加载已解压的扩展程序”，选择这个文件夹。"
echo "AI 翻译和讲解还需要另装 Ollama 和模型（见 README）。"
