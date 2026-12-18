"""Gloss 本地测试服务器（只给开发用）。

直接以项目根目录为站点，改完代码刷新页面就生效，不用再复制一份。
  python3 test/server.py            # 默认 http://127.0.0.1:8766（8765 被别的程序占着）
页面：
  /test/harness.html                网页划词（content.js + 模拟的 chrome.* 接口）
  /test/page.html?p=review|popup|options
  /watch?v=TEST                     模拟 YouTube（手动字幕）；?v=BAKERY&audio=fake 测本机语音识别
  页面里设 window.__realAI = true（YouTube 页用 ?ai=real）就走本机 Ollama 真模型
转发：/ollama/ → 127.0.0.1:11434，/stt/ → 127.0.0.1:8178（本机语音识别）
测试素材放在 test/fixtures/（不进 git：里面有视频字幕和录音）。
"""
import http.server, os, urllib.request, urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FX = os.path.join(ROOT, "test", "fixtures")
ASR = {"BAKERY": "fx-asr-bakery.json", "AMODEI": "fx-asr-amodei.json"}


class H(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *a, **k):
        super().__init__(*a, directory=ROOT, **k)

    def log_message(self, *a):
        pass

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def send_bytes(self, data, ctype):
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def fixture(self, name, ctype="application/octet-stream"):
        path = os.path.join(FX, os.path.basename(name))
        if not os.path.exists(path):
            return self.send_error(404, f"test/fixtures/{name} 不存在")
        with open(path, "rb") as f:
            return self.send_bytes(f.read(), ctype)

    def proxy(self, base, path, body=None, ctype=None, timeout=600):
        req = urllib.request.Request(base + path, body, {"Content-Type": ctype} if ctype else {})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return self.send_bytes(r.read(), r.headers.get("Content-Type", "application/json"))

    def do_GET(self):
        u = urllib.parse.urlparse(self.path)
        q = urllib.parse.parse_qs(u.query)
        if u.path == "/watch":
            return self.fixture_page()
        if u.path == "/api/timedtext":
            if "pot" not in q:  # 和 YouTube 一样：没令牌就是空内容
                return self.send_bytes(b"", "application/json")
            name = ASR.get(q.get("v", [""])[0], "fx-asr.json") if q.get("kind") == ["asr"] else "fx-manual.json"
            return self.fixture(name, "application/json")
        if u.path.startswith("/fx/"):
            return self.fixture(u.path[4:])
        if u.path.startswith("/stt"):
            return self.proxy("http://127.0.0.1:8178", u.path[4:] or "/", timeout=10)
        if u.path.startswith("/ollama/"):
            return self.proxy("http://127.0.0.1:11434", self.path[7:])
        return super().do_GET()

    def fixture_page(self):
        with open(os.path.join(ROOT, "test", "youtube.html"), "rb") as f:
            return self.send_bytes(f.read(), "text/html; charset=utf-8")

    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("Content-Length", 0)))
        if self.path.startswith("/stt/"):
            return self.proxy("http://127.0.0.1:8178", self.path[4:], body, self.headers["Content-Type"], 120)
        if self.path.startswith("/ollama/"):
            return self.proxy("http://127.0.0.1:11434", self.path[7:], body, "application/json")
        return self.send_error(404)


if __name__ == "__main__":
    port = int(os.environ.get("PORT", 8766))
    print(f"Gloss 测试服务器：http://127.0.0.1:{port}/test/harness.html")
    http.server.ThreadingHTTPServer(("127.0.0.1", port), H).serve_forever()
