#!/bin/sh
# 安装 Gloss 插件的两个登录后台项，并让它们在“系统设置 › 通用 › 登录项与扩展”里显示成看得懂的名字：
#   Gloss 朗读服务     本机 Kokoro 语音（127.0.0.1:8880），见 services/server.py；要先运行 services/install_kokoro.sh，没装就跳过这一项
#   Gloss Ollama 设置  登录时给 Ollama 设置 OLLAMA_ORIGINS 和 OLLAMA_KEEP_ALIVE
#   Gloss 语音识别     本机 Whisper（127.0.0.1:8178），只有自动字幕的 YouTube 视频用它听写；
#                      要先运行 services/install_whisper.sh，没装就跳过这一项
# 系统设置按可执行文件取名，直接跑 python 或 sh 就只显示 “python”“sh”。
# 所以每个后台项包一层只有名字和图标的小 app，launchd 运行 app 里的脚本。
#
# 用法：sh services/install_background_items.sh            （重复运行没关系，会覆盖旧的）
# 卸载：sh services/install_background_items.sh uninstall
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ICON="$HERE/Gloss.icns"
DEST="$HOME/Library/Application Support/Gloss"
AGENTS="$HOME/Library/LaunchAgents"
LSREGISTER=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
UID_=$(id -u)

TTS_APP="Gloss 朗读服务"
TTS_LABEL=local.kokoro-tts
ENV_APP="Gloss Ollama 设置"
ENV_LABEL=local.ollama-env
STT_APP="Gloss 语音识别"
STT_LABEL=local.gloss-whisper
WHISPER="$HOME/.gloss-whisper"

if [ "${1:-}" = uninstall ]; then
  for label in $TTS_LABEL $ENV_LABEL $STT_LABEL; do
    launchctl bootout "gui/$UID_/$label" 2>/dev/null || true
    rm -f "$AGENTS/$label.plist"
  done
  rm -rf "$DEST/$TTS_APP.app" "$DEST/$ENV_APP.app" "$DEST/$STT_APP.app"
  echo "已卸载。Kokoro 和 Whisper 的模型、程序还在 ~/.kokoro-tts 和 ~/.gloss-whisper，不需要可以删掉这两个文件夹。"
  exit 0
fi

# make_app 显示名 包标识 可执行文件名 （脚本内容从标准输入读）
make_app() {
  app="$DEST/$1.app"
  rm -rf "$app"
  mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
  cat > "$app/Contents/MacOS/$3"
  chmod 755 "$app/Contents/MacOS/$3"
  cp "$ICON" "$app/Contents/Resources/Gloss.icns"
  cat > "$app/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>$1</string>
  <key>CFBundleDisplayName</key><string>$1</string>
  <key>CFBundleIdentifier</key><string>$2</string>
  <key>CFBundleExecutable</key><string>$3</string>
  <key>CFBundleIconFile</key><string>Gloss</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>LSUIElement</key><true/>
  <key>LSBackgroundOnly</key><true/>
</dict>
</plist>
EOF
  codesign --force --sign - "$app" 2>/dev/null || true
  "$LSREGISTER" -f "$app" 2>/dev/null || true
}

# write_agent 标签 显示名 包标识 可执行文件名 日志文件 额外键
write_agent() {
  cat > "$AGENTS/$1.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <!-- 由 Gloss 插件的 services/install_background_items.sh 生成 -->
  <key>Label</key><string>$1</string>
  <key>AssociatedBundleIdentifiers</key><array><string>$3</string></array>
  <key>ProgramArguments</key>
  <array><string>$DEST/$2.app/Contents/MacOS/$4</string></array>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$5</string>
  <key>StandardErrorPath</key><string>$5</string>
$6
</dict>
</plist>
EOF
  plutil -lint "$AGENTS/$1.plist" >/dev/null
}

mkdir -p "$DEST" "$AGENTS"

# ---------- Gloss 朗读服务（Kokoro） ----------
LABELS="$ENV_LABEL"
INSTALLED="$ENV_APP"
if [ -x "$HOME/.kokoro-tts/venv/bin/python" ] && [ -s "$HOME/.kokoro-tts/server.py" ] && [ -s "$HOME/.kokoro-tts/models/kokoro-v1.0.onnx" ]; then
make_app "$TTS_APP" local.gloss.tts gloss-tts <<'EOF'
#!/bin/sh
# Gloss 插件的本机朗读服务：Kokoro 语音，监听 127.0.0.1:8880
cd "$HOME/.kokoro-tts" || exit 1
exec "$HOME/.kokoro-tts/venv/bin/python" -I "$HOME/.kokoro-tts/server.py"
EOF
write_agent $TTS_LABEL "$TTS_APP" local.gloss.tts gloss-tts "$HOME/.kokoro-tts/server.log" \
  '  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>'
  LABELS="$LABELS $TTS_LABEL"
  INSTALLED="$TTS_APP、$INSTALLED"
else
  echo "没找到 Kokoro（先运行 services/install_kokoro.sh），跳过“$TTS_APP”"
fi

# ---------- Gloss Ollama 设置 ----------
make_app "$ENV_APP" local.gloss.ollama-env gloss-ollama-env <<'EOF'
#!/bin/sh
# Gloss 插件：登录时让 Ollama 允许插件访问（OLLAMA_ORIGINS），并让模型在内存里多留 1 小时
/bin/launchctl setenv OLLAMA_ORIGINS 'chrome-extension://*'
/bin/launchctl setenv OLLAMA_KEEP_ALIVE 1h
sleep 10
pid=$(/usr/bin/pgrep -f 'Ollama.app/Contents/Resources/ollama serve' | head -n 1)
if [ -n "$pid" ] && ! /bin/ps eww -p "$pid" | /usr/bin/grep -q 'OLLAMA_ORIGINS=chrome-extension'; then
  echo "$(date): Ollama 启动时没拿到设置，正在重启"
  /usr/bin/pkill -f 'Ollama.app/Contents/MacOS/Ollama'
  /usr/bin/pkill -f 'Ollama.app/Contents/Resources/ollama serve'
  sleep 3
  /usr/bin/open -g -a Ollama
else
  echo "$(date): 环境变量已设置"
fi
EOF
write_agent $ENV_LABEL "$ENV_APP" local.gloss.ollama-env gloss-ollama-env /tmp/ollama-env.log ''

# ---------- Gloss 语音识别（Whisper） ----------
if [ -x "$WHISPER/src/build/bin/whisper-server" ] && [ -s "$WHISPER/models/ggml-large-v3-turbo-q5_0.bin" ]; then
  make_app "$STT_APP" local.gloss.whisper gloss-whisper <<'EOF'
#!/bin/sh
# Gloss 插件的本机语音识别：Whisper large-v3-turbo，监听 127.0.0.1:8178
W="$HOME/.gloss-whisper"
exec "$W/src/build/bin/whisper-server" -m "$W/models/ggml-large-v3-turbo-q5_0.bin" --host 127.0.0.1 --port 8178 -l en -t 8 -sns
EOF
  write_agent $STT_LABEL "$STT_APP" local.gloss.whisper gloss-whisper "$WHISPER/server.log" \
    '  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>'
  LABELS="$LABELS $STT_LABEL"
  INSTALLED="$INSTALLED、$STT_APP"
else
  echo "没找到 Whisper（先运行 services/install_whisper.sh），跳过“$STT_APP”"
fi

# ---------- 重新加载 ----------
for label in $LABELS; do
  launchctl bootout "gui/$UID_/$label" 2>/dev/null || true
done
sleep 1
for label in $LABELS; do
  launchctl bootstrap "gui/$UID_" "$AGENTS/$label.plist"
done
echo "已安装：$INSTALLED（在 $DEST）"
