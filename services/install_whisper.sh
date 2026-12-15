#!/bin/sh
# 安装本机 Whisper 语音识别（YouTube 只有自动字幕时，Gloss 用它直接听写视频声音）。
# 装到 ~/.gloss-whisper：whisper.cpp 源码编译（带 Metal 加速）+ large-v3-turbo 压缩版模型（约 550 MB）。
# 已经装好的步骤会跳过，重复运行没关系。装完再运行 services/install_background_items.sh 加上登录后台项。
set -eu
DIR="$HOME/.gloss-whisper"
MODEL="$DIR/models/ggml-large-v3-turbo-q5_0.bin"
mkdir -p "$DIR/models"

if [ ! -x "$DIR/src/build/bin/whisper-server" ]; then
  [ -d "$DIR/src" ] || git clone --depth 1 https://github.com/ggml-org/whisper.cpp "$DIR/src"
  # 编译要 cmake；没有 Homebrew 时装在单独的 Python 环境里
  CMAKE=$(command -v cmake || true)
  if [ -z "$CMAKE" ]; then
    [ -x "$DIR/tools/bin/cmake" ] || { python3 -m venv "$DIR/tools" && "$DIR/tools/bin/pip" install -q cmake; }
    CMAKE="$DIR/tools/bin/cmake"
  fi
  "$CMAKE" -S "$DIR/src" -B "$DIR/src/build" -DCMAKE_BUILD_TYPE=Release -DWHISPER_BUILD_TESTS=OFF
  "$CMAKE" --build "$DIR/src/build" -j 8 --config Release --target whisper-server whisper-cli
else
  echo "whisper.cpp 已编译，跳过"
fi

if [ ! -s "$MODEL" ]; then
  curl -L --fail -o "$MODEL.part" https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin
  mv "$MODEL.part" "$MODEL"
else
  echo "模型已下载，跳过"
fi
echo "Whisper 已就绪：$DIR"
