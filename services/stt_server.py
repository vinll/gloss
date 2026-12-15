"""Gloss 本机语音识别服务：NVIDIA Parakeet TDT 0.6B v2（英文），用 parakeet-mlx 在苹果芯片的 GPU 上跑。

只有自动字幕的 YouTube 视频，插件把播放器缓冲好的声音切成约 28 秒一段（16 kHz 单声道 WAV）发过来听写。
接口和之前用的 whisper.cpp 服务一样，插件不用改：
  GET  /           → 200，插件用来检查服务在不在
  POST /inference  → multipart 表单里的 file（WAV）；返回 {"text", "segments": [{start, end, text, no_speech_prob,
                     avg_logprob, words: [{word, start, end, probability}]}]}，时间是秒（从这段开头算）
只监听 127.0.0.1:8178，声音不离开电脑。和 Whisper 比（本机两段英文实测）：错误率约低一半，不会在掌声、静音处编字，快约 5 倍。

由 services/install_parakeet.sh 复制到 ~/.gloss-parakeet/server.py，登录后台项“Gloss 语音识别”运行它。
"""
import io
import json
import math
import os
import re
import sys
import time
import wave
from email.parser import BytesParser
from email.policy import HTTP
from http.server import BaseHTTPRequestHandler, HTTPServer

import mlx.core as mx
import numpy as np
from parakeet_mlx import from_pretrained
from parakeet_mlx.audio import get_logmel

HOST, PORT = "127.0.0.1", int(os.environ.get("GLOSS_STT_PORT", "8178"))  # 端口可以用环境变量改（测试用）
MODEL_DIR = os.path.expanduser("~/.gloss-parakeet/models/parakeet-tdt-0.6b-v2")
MAX_BODY = 50 * 1024 * 1024  # 一段 28 秒的 WAV 不到 1 MB，留足余量


def log(*a):
    print(time.strftime("%H:%M:%S"), *a, flush=True)


t0 = time.time()
model = from_pretrained(MODEL_DIR)
RATE = model.preprocessor_config.sample_rate
# 先跑一遍一秒静音：第一次推理要编译 GPU 程序，放在启动时，免得第一段字幕慢
model.generate(get_logmel(mx.zeros(RATE), model.preprocessor_config))
# MLX 会把用过的显存留在缓存里备用：载入时先按 32 位读、再转成 16 位，中间那份不清掉会一直占着（实测 5 GB → 清掉后约 1.5 GB）。
# 缓存上限设小一点，每段识别完再清一次
mx.set_cache_limit(256 * 1024 * 1024)
mx.clear_cache()
log(f"模型已加载（{time.time() - t0:.1f} 秒），监听 http://{HOST}:{PORT}")


def read_wav(data: bytes) -> np.ndarray:
    """WAV → float32 单声道，采样率不是 16 kHz 就线性重采样（插件发的本来就是 16 kHz）。"""
    w = wave.open(io.BytesIO(data))
    ch, width, rate, n = w.getnchannels(), w.getsampwidth(), w.getframerate(), w.getnframes()
    raw = w.readframes(n)
    if width != 2:
        raise ValueError(f"只支持 16 位 PCM，收到 {width * 8} 位")
    x = np.frombuffer(raw, np.int16).astype(np.float32) / 32768.0
    if ch > 1:
        x = x.reshape(-1, ch).mean(axis=1)
    if rate != RATE and len(x):
        m = int(round(len(x) * RATE / rate))
        x = np.interp(np.linspace(0, len(x) - 1, m), np.arange(len(x)), x).astype(np.float32)
    return x


PAD = 0.5  # 重试时前后各垫的静音秒数


def no_punct(result) -> bool:
    """一长串词一个标点都没有：Parakeet 偶尔这样（实测 136 个窗口里有 1 个），插件就没法断句，整段变成一句。"""
    words = result.text.split()
    return len(words) >= 15 and not re.search(r"[.?!,;:]", result.text)


def transcribe(audio: np.ndarray) -> dict:
    if len(audio) < model.preprocessor_config.hop_length * 2:
        return {"text": "", "segments": []}
    result = model.generate(get_logmel(mx.array(audio), model.preprocessor_config))[0]
    shift = 0.0
    if no_punct(result):
        # 前后各垫 0.5 秒静音再听一遍，标点一般就回来了（只在没标点时重试：平常也垫的话，结果会和不垫的略有出入）
        pad = np.zeros(int(PAD * RATE), np.float32)
        again = model.generate(get_logmel(mx.array(np.concatenate([pad, audio, pad])), model.preprocessor_config))[0]
        log("没有标点，垫静音重听：" + ("好了" if not no_punct(again) else "还是没有"))
        if not no_punct(again):
            result, shift = again, PAD
    segments = []
    for sent in result.sentences:
        # 词片段拼成整词：开头带空格的是新词；单独一个空格的片段表示下一个片段是新词（否则 and error 会拼成 anderror）
        words, new_word = [], True
        for tok in sent.tokens:
            if not tok.text.strip():
                new_word = True
                continue
            start, end = max(0.0, tok.start - shift), max(0.0, tok.end - shift)  # 垫过静音的，时间减回去
            if new_word or tok.text.startswith(" ") or not words:
                words.append({"word": " " + tok.text.strip(), "start": start, "end": end, "probability": tok.confidence})
            else:
                w = words[-1]
                w["word"] += tok.text.strip()
                w["end"] = end
                w["probability"] = min(w["probability"], tok.confidence)
            new_word = False
        if not words:
            continue
        conf = max(1e-6, sum(w["probability"] for w in words) / len(words))
        segments.append({
            "start": words[0]["start"], "end": words[-1]["end"], "text": sent.text.strip(),
            "no_speech_prob": 0.0,  # Parakeet 没有这一项；它在静音处不会编字，插件按这个值跳过“没人说话”的段，这里给 0
            "avg_logprob": math.log(conf),
            "words": [{**w, "start": round(w["start"], 3), "end": round(w["end"], 3), "probability": round(w["probability"], 4)} for w in words],
        })
    return {"text": result.text.strip(), "segments": segments}


class Handler(BaseHTTPRequestHandler):
    server_version = "GlossSTT/1.0"

    def log_message(self, fmt, *args):  # 不按请求刷日志，只记出错和每段用时
        pass

    def reply(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path in ("/", "/health"):
            return self.reply(200, {"ok": True, "model": "parakeet-tdt-0.6b-v2"})
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        if self.path.split("?")[0] != "/inference":
            return self.reply(404, {"error": "not found"})
        try:
            n = int(self.headers.get("Content-Length", 0))
            if n <= 0 or n > MAX_BODY:
                return self.reply(413, {"error": "body size"})
            body = self.rfile.read(n)
            ctype = self.headers.get("Content-Type", "")
            msg = BytesParser(policy=HTTP).parsebytes(f"Content-Type: {ctype}\r\n\r\n".encode() + body)
            data = None
            for part in msg.iter_parts() if msg.is_multipart() else []:
                if part.get_param("name", header="content-disposition") == "file":
                    data = part.get_payload(decode=True)
            if not data:
                return self.reply(400, {"error": "missing file"})
            t = time.time()
            audio = read_wav(data)
            out = transcribe(audio)
            mx.clear_cache()
            log(f"{len(audio) / RATE:.1f} 秒声音，{time.time() - t:.2f} 秒识别完，{len(out['segments'])} 句")
            self.reply(200, out)
        except Exception as e:  # 单段出错不让服务退出
            log("出错：", repr(e))
            self.reply(500, {"error": str(e)})


if __name__ == "__main__":
    try:
        HTTPServer((HOST, PORT), Handler).serve_forever()  # 单线程：一次只算一段，GPU 不抢
    except KeyboardInterrupt:
        sys.exit(0)
