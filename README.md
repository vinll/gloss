# Gloss · 拾词（Chrome 英语阅读插件）

Gloss 在英文里指写在字里行间的随文注释；中文名“拾词”，意思是读英文时顺手把生词拾起来。功能：划词释义、AI 句中意思、长难句拆解、YouTube 中英字幕、真人感发音、网页生词高亮、艾宾浩斯复习。

## 功能

1. **划词查单词**（代码块、输入框、等宽字体里的文字，以及代码、网址、邮箱、账号、订单号这类不是英文的选中，一律不弹卡片、不朗读、不进生词本）：离线词典立即显示音标和释义，自动美音发音；AI 根据所在句子给出“句中意思”，以流式输出逐字显示。
2. **划句翻译 + 长难句拆解**：选中句子后由 AI 翻译（流式显示），并自动朗读。12 个词以上的单句翻译完会接着拆解：先讲整句结构和主干，再按意群逐段解释作用和意思，最后列出难点。原句里的主干会加粗，鼠标移到某一段上，原句里对应的部分会亮起来。
3. **生词本 + 艾宾浩斯复习**：查词卡片里显示这是第几次查这个词（30 秒内重复查只算一次；第 3 次起变成琥珀色提醒），生词本里每个词显示“查过 N 次”，导出的表格也有这一列。查过的单词自动加入生词本（可关闭），按 5 分钟、30 分钟、12 小时、1、2、4、7、15、30 天的间隔安排复习。打开工具栏弹窗可以看到待复习数量。
4. **网页生词高亮**：生词本里的词（包括 went、running 这类变形）在任何网页上都会高亮，词旁显示 AI 根据该句给出的中文意思。点击高亮的词会弹出详细释义。
5. **YouTube 中英字幕**：在视频里显示英文原句和中文翻译，替换 YouTube 自己的字幕。
   - 作者上传的英文字幕直接用，按标点拼成整句再翻译。
   - 只有自动生成字幕时，优先用**本机语音识别直接听视频声音**重新识别（准确率和标点都比 YouTube 自动字幕好）。用的是 NVIDIA 的 Parakeet TDT 0.6B v2（英文专用，parakeet-mlx 在苹果芯片 GPU 上跑）。截取的是播放器已经缓冲好的声音（一般比播放进度领先几十秒到一两分钟），每次取 28 秒，约 0.3 秒识别完，所以字幕不会晚出来。刚开始和拖动进度条后的头几秒先显示原始自动字幕，听写结果一到就换上。每段结果都要过三道检查（原本是为 Whisper 爱胡编写的，留着兜底），不过关的部分改由 AI 按 YouTube 自动字幕断句、翻译（和不用听写时一样），保证每句都有中文：
     - 陷入重复（同一串词一遍遍重复）时，从重复开始的地方截掉，下一段换个起点重新听写；
     - 每一句都和同一时间段的自动字幕对照，几乎对不上的（广告、没人说话时编的）丢掉；
     - 刚开始或拖动进度条后，听写起点对齐到词与词之间的停顿，避免把一个词切成两半让模型乱猜。
     - **口头语和重复词照实保留**：语音识别模型习惯把 um、uh、you know 和 "in in"、"the the" 这类重复删掉（Parakeet 删得比 Whisper 还多），可这些正是口语的一部分。删掉的按 YouTube 自动字幕（逐字记录）的位置和时间补回去，并加上逗号（"to, you know, to run"）。说到一半改口的半句话（"a new or…"）和自动字幕的识别错误分不开，不补。翻译里也保留语气，译成“嗯”“呃”“你知道”“我是说”。
     换模型前的对比（同样切成 28 秒一段）：TED 演讲 4 分钟对照人工字幕，词错误率 Whisper large-v3-turbo 4.7%、Parakeet 2.6%，Whisper 还在开场掌声里编出一句 "Tanya Cushman reviewer"（字幕署名），Parakeet 没有编字；60 Minutes 对 Dario Amodei 的访谈（只有自动字幕）两者意见不同的地方，Parakeet 对的多（"it may be hard to get""a wide range""a few years"），Whisper 还编出一句重复的话。Parakeet 每段约 0.25 秒，Whisper 约 1.3 秒。
   - 本机语音识别没运行或截不到声音时，退回 AI 按文字处理：先加标点、按句子重新断句，并纠正识别错误（比如把 weight but why 改成 Wait But Why）。改过的词带琥珀色虚线，鼠标移上去能看到原来识别成什么。AI 是按文字猜的，没有听声音。
   - 翻译按批进行，每次带上前两句做上下文。从当前播放位置往后提前处理，最多提前 10 分钟；拖动进度条后先处理新位置。
   - 点英文单词查词，点中文行讲解整句（长句会自动拆解），查的时候视频暂停，关掉弹窗接着播。也可以在英文字幕上拖选：选 6 个词以内按短语查（给出在这句里的意思，比如 throw in the towel），选得更多或整句就翻译、拆解（整句直接用已有的译文）。按下鼠标时视频就暂停，拖选时字幕不会换走。查过的词进生词本，来源链接带视频时间点，点开直接跳到那一句。
   - 处理好的字幕按视频保存在本机（最多 60 个视频），重看时直接显示。放广告时字幕自动隐藏。
   - 生词本里的词（包括变形）在字幕里用高亮颜色标出，鼠标移上去显示词典释义；刚查过的词马上就会亮。
   - 快捷键：**A** 上一句、**S** 从头重复这句、**D** 下一句（会自动接着播放）。在搜索框、评论框里打字时不起作用。
   - 点播放器右下角的 G 按钮打开字幕设置菜单：显示/隐藏 Gloss 字幕（只对当前页面）、中文字幕开关（会记住）、本机语音识别听写开关（只有自动字幕的视频才有这一项），以及打开完整设置页。
   - 取字幕的方法：YouTube 要求字幕请求带上播放器生成的验证令牌，插件会让播放器打开一次字幕，借用它的请求地址；如果原来字幕是关着的，拿到后会关回去。

## 安装

需要 macOS、Chrome。听写 YouTube 声音的 Parakeet 只支持苹果芯片（M1 及以后），Intel Mac 会跳过这一步，只有自动字幕的视频改由 AI 按文字纠错。

**1. 本机服务（朗读、听写）**：在项目文件夹里运行

```bash
sh install.sh
```

它会依次做三件事，已经装好的部分会跳过，重复运行没关系：

| 步骤 | 装什么 | 装到哪里 | 大小 |
|---|---|---|---|
| Kokoro 朗读 | uv、Python 3.12、kokoro-onnx，模型和音色（从 kokoro-onnx 的 GitHub 发布页下载） | `~/.kokoro-tts` | 约 450 MB |
| Parakeet 听写 | uv、Python 3.12、parakeet-mlx，NVIDIA parakeet-tdt-0.6b-v2 的 MLX 版模型（从 Hugging Face 下载，CC-BY-4.0），以及服务程序 services/stt_server.py | `~/.gloss-parakeet` | 约 2.8 GB |
| 登录后台项 | 三个开机自动运行的本机服务，见下面“登录后台项” | `~/Library/Application Support/Gloss` | 很小 |

模型文件太大，不放在这个仓库里，都是安装时从官方来源下载。也可以分开装：`sh services/install_kokoro.sh`、`sh services/install_parakeet.sh`、`sh services/install_background_items.sh`。

**2. 本机 Ollama（AI 翻译、讲解、句中意思）**：体积大，不在 `install.sh` 里，需要自己装：

1. 从 [ollama.com](https://ollama.com) 下载安装 Ollama 并打开。
2. 终端运行 `ollama pull gemma4:26b` 下载模型（约 16 GB）。运行时占 18 GB 左右内存，建议电脑内存 32 GB 以上；内存 16 GB 的电脑可以改用 `gemma3:12b`（约 8 GB，准确度和速度差一些），在设置页“模型”里填上即可。
3. 允许插件访问：`install.sh` 装的“Gloss Ollama 设置”会在每次登录时自动设置；第一次装完可以手动运行 `launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"`，再退出并重新打开 Ollama。

不想装 Ollama 的话，可以在插件设置页把 AI 接口换成 Gemini、OpenAI 等在线服务（填 API Key）。

**3. 加载插件**

1. 打开 Chrome，地址栏输入 `chrome://extensions`。
2. 打开右上角的 **开发者模式**。
3. 点 **加载已解压的扩展程序**，选择这个项目文件夹。
4. 安装后会自动打开设置页，点 **测试连接** 确认 AI 接口能用。

修改代码后，在 `chrome://extensions` 里点插件卡片上的刷新按钮，再刷新已打开的网页。

## 登录后台项

`install.sh` 装的三个后台项，在“系统设置 › 通用 › 登录项与扩展 › 允许在后台”里显示为：

| 名字 | 作用 | 运行记录 |
|---|---|---|
| Gloss 朗读服务 | 本机 Kokoro 语音（127.0.0.1:8880），单词和句子的发音 | `~/.kokoro-tts/server.log` |
| Gloss 语音识别 | 本机 Parakeet（127.0.0.1:8178），只有自动字幕的 YouTube 视频用它听写；常驻约 1.4 GB 内存 | `~/.gloss-parakeet/server.log` |
| Gloss Ollama 设置 | 登录时给 Ollama 设置 `OLLAMA_ORIGINS=chrome-extension://*`（允许插件访问）和 `OLLAMA_KEEP_ALIVE=1h`（模型在内存里保留 1 小时）；如果 Ollama 比它先启动、没拿到设置，会自动重启 Ollama 一次 | `/tmp/ollama-env.log` |

每一项都是一个只有名字和图标的小 app（放在 `~/Library/Application Support/Gloss/`），再由 `~/Library/LaunchAgents/` 里的配置在登录时启动。直接运行 python 或 sh 的话，系统设置里只会显示“python”“sh”，过几天就认不出来了。

```bash
sh services/install_background_items.sh            # 安装或修复后台项；没装 Kokoro 或 Parakeet 就跳过对应那一项
sh services/install_background_items.sh uninstall  # 卸载这些后台项
rm -rf ~/.kokoro-tts ~/.gloss-parakeet             # 再删掉 Kokoro 和 Parakeet 本身
```

## 本机 Kokoro 语音（发音）

发音默认用本机运行的 Kokoro 神经网络语音，接近真人，文字不离开电脑。连不上 Kokoro 时自动改用系统语音。

- 服务源码：`services/server.py`，只监听 `127.0.0.1:8880`。改了源码重新运行 `sh services/install_kokoro.sh`，它会把新版本复制到 `~/.kokoro-tts/server.py`
- 音色在插件设置页“发音”里选，默认 `af_heart`（女声）

## 设置说明

| 设置 | 说明 |
|---|---|
| AI 接口 | 默认本机 Ollama + gemma4:26b，不需要 API Key。也支持其他 OpenAI 兼容接口（Gemini、OpenAI 等）。用本机 Ollama 时插件会自动关掉模型的“先思考再回答”；在线服务建议选不带深度思考的快速模型，延迟更低 |
| YouTube 中英双语字幕 | 关闭后不在视频里显示 Gloss 字幕 |
| 中文字幕 | 关闭后字幕只显示英文；播放器里 G 按钮的菜单也能切换 |
| 纠正自动字幕 | 只在不用本机听写时起作用（语音识别没运行或截不到声音）；关闭后 AI 只断句、不改词 |
| 用本机语音识别听写 | 只有自动字幕时直接听视频声音。设置页会显示语音识别服务是否在运行。本机实测（M2 Max）：28 秒声音约 0.3 秒识别完 |
| 字幕用的 AI | 可以和划词用的 AI 不同，比如划词用本机 Ollama、字幕用 OpenAI。本机 gemma4:26b 实测：断句一块约 2 秒、翻译一批（10 句）约 5 秒，有原字幕的视频开播约 2 秒出中文 |
| 拆解句子用的模型 | 可选。语法分析比翻译难，可以在这里单独填一个更强的模型；留空就用上面的模型。实测 6 句难句（倒装、虚拟、强调句、Such…that、长主语从句）：gemma4:26b 主干全对，gemma3:12b 对 2 句 |
| 弹出方式 | 选中即弹出 / 按住 Alt（Option）再选中 / 关闭 |
| 自动加入生词本 | 关闭后，需要在弹窗里点 ★ 手动加入 |
| 长句自动拆解 | 关闭后，翻译卡片里会出现“拆解句子”按钮，点了才拆解 |
| 词旁释义 | 句中意思（AI）/ 词典释义 / 不显示，都带词性 |
| 高亮颜色 | 六种预设色，或用取色器自定义 |
| 每页 AI 释义上限 | 只为出现在屏幕上的生词请求 AI，最多请求这么多次，以控制费用 |
| 不启用的网站 | 每行一个域名 |

## 复习快捷键

空格：显示释义；1：忘了；2：模糊；3：记得。

## 目录结构

```
manifest.json         插件配置（Manifest V3）
background.js         后台：查词、AI 请求、发音、语音识别转发、生词本和查询次数
lib/                  词典、AI 接口和提示词、艾宾浩斯算法、生词本、设置
content/              content.js：划词弹窗和生词高亮；youtube.js：YouTube 中英字幕；yt-main.js：取字幕、截取声音
options/ review/ popup/  设置页、生词本复习页、工具栏小窗
offscreen/            播放 Kokoro 语音的隐藏页面
data/                 内置词典（由 scripts/build_dict.py 从 ECDICT 生成）
install.sh            本机服务一键安装（Kokoro、Parakeet、登录后台项）
services/             本机服务：Kokoro 服务程序 server.py、语音识别服务程序 stt_server.py，以及 Kokoro、Parakeet、后台项的安装脚本
test/                 测试页：模拟 Chrome 环境、AI 接口和 YouTube 播放器，不会被插件加载
```

## 词典数据

词典来自 [ECDICT](https://github.com/skywind3000/ECDICT)（MIT 许可，许可文本见 `data/ECDICT-LICENSE`），分两层：常用词和考试词约 3.7 万个（`dict.json`，插件启动就加载）；其余有英文释义的词约 12.6 万个（`dict-ext.json`，常用词库查不到时才加载，只在第一次多花约 0.1 秒）。如需重新生成：

```bash
python3 scripts/build_dict.py /path/to/ecdict.csv
```
