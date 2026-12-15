#!/bin/sh
# 安装本机 Kokoro 朗读（单词和句子的真人感发音，文字不离开电脑）。
# 装到 ~/.kokoro-tts：uv（Python 包管理）、独立的 Python 3.12、kokoro-onnx，
# 模型 kokoro-v1.0.onnx（约 310 MB）和音色 voices-v1.0.bin（约 27 MB），以及本项目的 services/server.py。
# 已经装好的步骤会跳过，重复运行没关系；server.py 每次都会更新成项目里的版本。
# 装完再运行 services/install_background_items.sh 加上登录后台项（项目根目录的 install.sh 会依次做完）。
set -eu
HERE=$(cd "$(dirname "$0")" && pwd)
K="$HOME/.kokoro-tts"
mkdir -p "$K/bin" "$K/models"
export UV_PYTHON_INSTALL_DIR="$K/python" UV_CACHE_DIR="$K/cache"

# uv：苹果芯片和 Intel 芯片各有一个版本
if [ ! -x "$K/bin/uv" ]; then
  case "$(uname -m)" in
    arm64) UV_PKG=uv-aarch64-apple-darwin ;;
    *) UV_PKG=uv-x86_64-apple-darwin ;;
  esac
  TMP=$(mktemp -d)
  curl -fsSL -o "$TMP/uv.tgz" "https://github.com/astral-sh/uv/releases/latest/download/$UV_PKG.tar.gz"
  tar -xzf "$TMP/uv.tgz" -C "$K/bin" --strip-components=1
  rm -rf "$TMP"
else
  echo "uv 已安装，跳过"
fi

# Python 环境和 kokoro-onnx
if ! "$K/venv/bin/python" -c "import kokoro_onnx, onnxruntime, soundfile" 2>/dev/null; then
  [ -x "$K/venv/bin/python" ] || "$K/bin/uv" venv --python 3.12 "$K/venv" -q
  VIRTUAL_ENV="$K/venv" "$K/bin/uv" pip install -q kokoro-onnx soundfile
else
  echo "kokoro-onnx 已安装，跳过"
fi

# 模型和音色
for f in kokoro-v1.0.onnx voices-v1.0.bin; do
  if [ ! -s "$K/models/$f" ]; then
    curl -fL -o "$K/models/$f.part" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$f"
    mv "$K/models/$f.part" "$K/models/$f"
  else
    echo "$f 已下载，跳过"
  fi
done

cp "$HERE/server.py" "$K/server.py"
echo "Kokoro 已就绪：$K"
