"""本机 Kokoro 语音服务（给 Gloss 插件用）。

只监听 127.0.0.1，文字不会离开这台电脑。
接口：
  GET  /health                 -> {"ok": true, "voices": [...]}
  POST /v1/audio/speech        {"input": "...", "voice": "af_heart", "speed": 1.0} -> audio/wav
运行：~/.kokoro-tts/venv/bin/python server.py
"""
import io
import json
import os
import time
import wave
from collections import OrderedDict
from http.server import BaseHTTPRequestHandler, HTTPServer

import numpy as np
import onnxruntime as ort
from kokoro_onnx import Kokoro

HOME = os.path.dirname(os.path.abspath(__file__))
MODEL = os.path.join(HOME, "models", "kokoro-v1.0.onnx")
VOICES = os.path.join(HOME, "models", "voices-v1.0.bin")
PORT = int(os.environ.get("KOKORO_PORT", "8880"))
CACHE_SIZE = 500
MAX_CHARS = 2000

_opts = ort.SessionOptions()
_opts.intra_op_num_threads = 8  # M2 Max 上实测 8 线程最快
kokoro = Kokoro.from_session(ort.InferenceSession(MODEL, _opts, providers=["CPUExecutionProvider"]), VOICES)
cache = OrderedDict()
US_VOICES = sorted(v for v in kokoro.get_voices() if v.startswith(("af_", "am_")))


def synth(text, voice, speed):
    key = (text, voice, round(speed, 2))
    if key in cache:
        cache.move_to_end(key)
        return cache[key]
    samples, rate = kokoro.create(text, voice=voice, speed=speed, lang="en-us")
    pcm = (np.clip(samples, -1, 1) * 32767).astype("<i2").tobytes()
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm)
    data = buf.getvalue()
    cache[key] = data
    if len(cache) > CACHE_SIZE:
        cache.popitem(last=False)
    return data


class Handler(BaseHTTPRequestHandler):
    def _send(self, code, body, ctype="application/json"):
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Access-Control-Allow-Origin", "*")
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        self.send_response(204)
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.end_headers()

    def do_GET(self):
        if self.path.startswith("/health"):
            self._send(200, json.dumps({"ok": True, "voices": US_VOICES}).encode())
        else:
            self._send(404, b'{"error":"not found"}')

    def do_POST(self):
        if not self.path.startswith("/v1/audio/speech"):
            return self._send(404, b'{"error":"not found"}')
        try:
            req = json.loads(self.rfile.read(int(self.headers.get("Content-Length", 0))) or b"{}")
            text = str(req.get("input", "")).strip()[:MAX_CHARS]
            voice = req.get("voice") or "af_heart"
            speed = float(req.get("speed") or 1.0)
            if not text:
                return self._send(400, b'{"error":"empty input"}')
            if voice not in US_VOICES:
                voice = "af_heart"
            t0 = time.time()
            audio = synth(text, voice, max(0.5, min(2.0, speed)))
            self.log_message("合成 %d 字符，用时 %.2fs", len(text), time.time() - t0)
            self._send(200, audio, "audio/wav")
        except Exception as e:  # noqa: BLE001
            self._send(500, json.dumps({"error": str(e)}).encode())


if __name__ == "__main__":
    synth("Hello.", "af_heart", 1.0)  # 预热，第一次朗读不用等
    print(f"Kokoro 语音服务已启动：http://127.0.0.1:{PORT}  可用美音 {len(US_VOICES)} 个", flush=True)
    # 用单线程服务器：macOS 给子线程的优先级较低，在子线程里合成会慢一倍多（实测 0.63s 对 0.25s）
    HTTPServer(("127.0.0.1", PORT), Handler).serve_forever()
