#!/bin/sh
# 安装本机语音识别 Parakeet（YouTube 只有自动字幕时，Gloss 用它直接听写视频声音）。
# 装到 ~/.gloss-parakeet：uv（Python 包管理）、独立的 Python 3.12、parakeet-mlx（苹果的 MLX 跑在 GPU 上），
# 模型 NVIDIA parakeet-tdt-0.6b-v2 的 MLX 版（约 2.5 GB，从 Hugging Face 下载，CC-BY-4.0），以及本项目的 services/stt_server.py。
# 只支持苹果芯片（M1 及以后）。已经装好的步骤会跳过，重复运行没关系；下载断了再运行会接着下。
# 装完再运行 services/install_background_items.sh 加上登录后台项（项目根目录的 install.sh 会依次做完）。
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
P="$HOME/.gloss-parakeet"
M="$P/models/parakeet-tdt-0.6b-v2"
REPO=https://huggingface.co/mlx-community/parakeet-tdt-0.6b-v2/resolve/main

if [ "$(uname -m)" != arm64 ]; then
  echo "Parakeet 需要苹果芯片（M1 及以后），这台电脑跳过；YouTube 自动字幕会改由 AI 按文字纠错。"
  exit 0
fi
mkdir -p "$P/bin" "$M"
export UV_PYTHON_INSTALL_DIR="$P/python" UV_CACHE_DIR="$P/cache"

# uv：Kokoro 已经装过就借用它那份
UV="$HOME/.kokoro-tts/bin/uv"
if [ ! -x "$UV" ]; then
  UV="$P/bin/uv"
  if [ ! -x "$UV" ]; then
    TMP=$(mktemp -d)
    curl -fsSL -o "$TMP/uv.tgz" "https://github.com/astral-sh/uv/releases/latest/download/uv-aarch64-apple-darwin.tar.gz"
    tar -xzf "$TMP/uv.tgz" -C "$P/bin" --strip-components=1
    rm -rf "$TMP"
  fi
fi

# Python 环境和 parakeet-mlx
if ! "$P/venv/bin/python" -c "import parakeet_mlx, mlx.core" 2>/dev/null; then
  [ -x "$P/venv/bin/python" ] || "$UV" venv --python 3.12 "$P/venv" -q
  "$UV" pip install -q --python "$P/venv/bin/python" parakeet-mlx==0.8.2
  rm -rf "$P/cache"  # 下载缓存装完就用不上了（约 300 MB）
else
  echo "parakeet-mlx 已安装，跳过"
fi

# 模型：小文件直接下；大文件断了能接着下，网络抖动自动重试
for f in config.json tokenizer.model tokenizer.vocab vocab.txt; do
  [ -s "$M/$f" ] || curl -fL --retry 5 -o "$M/$f" "$REPO/$f"
done
SIZE=2471559904
have=$(stat -f %z "$M/model.safetensors" 2>/dev/null || echo 0)
if [ "$have" -ne "$SIZE" ]; then
  curl -fL -C - --retry 30 --retry-delay 5 --retry-all-errors -o "$M/model.safetensors" "$REPO/model.safetensors"
  have=$(stat -f %z "$M/model.safetensors")
  [ "$have" -eq "$SIZE" ] || { echo "模型大小不对（$have，应为 $SIZE），请重新运行本脚本"; exit 1; }
else
  echo "模型已下载，跳过"
fi

cp "$HERE/stt_server.py" "$P/server.py"
echo "Parakeet 已就绪：$P"
