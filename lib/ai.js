// OpenAI 兼容接口（Ollama 本地模型、Gemini、OpenAI 等都支持）
import { isLocalBase } from './settings.js';

export function endpoint(apiBase) {
  const b = apiBase.trim().replace(/\/+$/, '');
  return /\/chat\/completions$/.test(b) ? b : `${b}/chat/completions`;
}

async function request(settings, body, signal) {
  const local = isLocalBase(settings.apiBase);
  if (!settings.apiKey && !local) throw new Error('未设置 AI 接口的 API Key，请到插件设置页填写');
  const headers = { 'Content-Type': 'application/json' };
  if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;
  let payload = { model: settings.model, temperature: 0.3, ...body };
  // 本机 Ollama：关掉“先思考再回答”。Gemma 4 默认会先思考，输出上限又小，常常想完就没字数了，只返回空答案；
  // 不会思考的模型（gemma3 等）收到这个参数也照常回答
  if (local) payload.reasoning_effort = 'none';
  if (/api\.openai\.com/i.test(settings.apiBase)) {
    // OpenAI 新模型只认 max_completion_tokens；推理模型（gpt-5、o 系列）不接受自定义 temperature
    const { max_tokens, ...rest } = payload;
    payload = { ...rest, max_completion_tokens: max_tokens };
    if (/^(gpt-5|o\d)/i.test(settings.model)) delete payload.temperature;
  }
  let res;
  try {
    res = await fetch(endpoint(settings.apiBase), {
      method: 'POST',
      headers,
      body: JSON.stringify(payload),
      signal,
    });
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new Error(local ? '连不上本地 Ollama，请确认 Ollama 已经打开' : `连不上 AI 接口：${e.message}`);
  }
  if (local && res.status === 403) {
    throw new Error('Ollama 拒绝了插件的请求：需要设置 OLLAMA_ORIGINS 允许 chrome-extension://*，然后重启 Ollama（见设置页说明）');
  }
  if (local && res.status === 404) {
    throw new Error(`本地还没有模型 ${settings.model}，请先在终端运行：ollama pull ${settings.model}`);
  }
  if (!res.ok) {
    let msg = `${res.status} ${res.statusText}`;
    try {
      const j = await res.json();
      msg = j.error?.message || j.message || msg;
    } catch {}
    throw new Error(`AI 接口出错：${msg}`);
  }
  return res;
}

// 逐段返回文字，首字出来就能显示
export async function* streamChat(settings, messages, { signal, maxTokens = 300 } = {}) {
  const res = await request(settings, { messages, stream: true, max_tokens: maxTokens }, signal);
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  try {
    for (;;) {
      const { done, value } = await reader.read();
      // 读完时把解码器里剩的字节和最后一行（没有换行结尾）也处理掉
      buf += done ? decoder.decode() + '\n' : decoder.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (data === '[DONE]') return;
        try {
          const text = JSON.parse(data).choices?.[0]?.delta?.content;
          if (text) yield text;
        } catch {}
      }
      if (done) return;
    }
  } finally {
    reader.releaseLock();
  }
}

export async function chat(settings, messages, { signal, maxTokens = 500 } = {}) {
  const res = await request(settings, { messages, max_tokens: maxTokens }, signal);
  const j = await res.json();
  return j.choices?.[0]?.message?.content || '';
}

// 批量短释义的返回值“收回|v”整理成“v. 收回”；已是“v. 收回”或没有词性的原样返回
export function formatGloss(g) {
  const t = String(g || '').trim();
  const m = t.match(/^(.+?)\s*[|｜]\s*([a-z]+)\.?$/i);
  return m ? `${m[2].toLowerCase()}. ${m[1].trim()}` : t;
}

export const prompts = {
  word(word, sentence) {
    return [
      {
        role: 'system',
        content:
          '你是简洁的英语词汇老师。用户给出一个英文单词或短语，以及它所在的句子。用简体中文回答，固定两行：\n' +
          '第1行：它在这个句子里的词性缩写，空一格，再写最贴切的一个中文意思（只写一个意思，2到8个字，不用逗号、顿号或斜杠），例如“adj. 鹰派的”。' +
          '词性只用 n. v. adj. adv. prep. conj. pron. int. phr. 之一（phr. 用于习语），按它在这个句子里的用法判断\n' +
          '第2行：一句话说明它在句中的含义或用法（不超过40字）\n' +
          '如果是人名、地名、机构、公司、品牌、作品名这类专有名词：第1行写 n. 加通行的中文译名（没有通行译名就保留英文）；' +
          '第2行用一句话说明它是谁或是什么，以及为什么出名（身份、国家或地区、主要事迹），例如“美国第44任总统（2009–2017），民主党人”。' +
          '只写有把握的事实；不认识的，就只说明它在句子里指的是什么人或什么东西，不要编造。\n' +
          '不要输出其他内容，不要加“第1行”之类的前缀，不要复述原句。',
      },
      { role: 'user', content: `单词：${word}\n句子：${sentence || '（无上下文，请给出最常用的意思）'}` },
    ];
  },
  // 选中的是几个词连在一起的短语：讲整个短语，不要只讲其中一个词（a biting satire 以前只回了 biting 的“尖锐的”）
  phrase(phrase, sentence) {
    return [
      {
        role: 'system',
        content:
          '你是简洁的英语老师。用户选中了一个英文短语（几个词连在一起），以及它所在的句子。' +
          '解释整个短语在这个句子里的意思，不要只解释其中某一个词。用简体中文回答，固定两行：\n' +
          '第1行：整个短语的类型缩写，空一格，再写整个短语最贴切的一个中文意思（2到12个字，只写一个意思，不用“或”、逗号、顿号或斜杠），例如“n. 辛辣的讽刺作品”“phr. 失去控制”。' +
          '类型只用 n. v. adj. adv. prep. phr. 之一，按整个短语的中心词判断：biting satire 的中心词是 satire，整体是名词短语，写 n.；动词短语写 v.；只有习语或固定搭配才写 phr.\n' +
          '第2行：一句话说明整个短语在句中的含义，不要以词性开头。真正的习语或固定搭配就点明；普通的修饰组合（比如形容词加名词）不要说成固定搭配。里面有难词可以顺带说一下（不超过50字）\n' +
          '不要输出其他内容，不要加“第1行”之类的前缀，不要复述原句。',
      },
      { role: 'user', content: `短语：${phrase}\n句子：${sentence || '（无上下文，请给出最常用的意思）'}` },
    ];
  },
  sentence(text) {
    return [
      { role: 'system', content: '你是专业英汉翻译。把用户给出的英文翻译成自然、准确的简体中文。只输出译文，不要解释。' },
      { role: 'user', content: text },
    ];
  },
  // 长难句拆解。按行输出，便于边生成边显示：结构 / 主干 / 意群 / 要点
  // 2026-12 用 6 句难句试：gemma3:12b 强调句、Such…that、长主语从句常认错主干（6 句对 2 句）；gemma4:26b 6 句主干全对
  analyze(text) {
    return [
      {
        role: 'system',
        content:
          '你是英语老师，帮中文母语的学习者读懂英文长难句。用简体中文讲解，说人话，少用术语。\n' +
          '严格按下面四种格式逐行输出，每行一项，用竖线 | 分隔，不要用 Markdown，不要输出其他内容：\n' +
          '结构|一句话说清整句是怎么搭起来的\n' +
          '主干|主句的主语 / 谓语 / 宾语或表语|主干的中文意思\n' +
          '意群|原句中的原文片段|这一段在句中的作用|这一段的中文意思\n' +
          '要点|一条讲解\n' +
          '\n' +
          '步骤与规则：\n' +
          '1. 先找主句，再写“结构”。注意这些特殊情况：\n' +
          '   - What / That / Whether 引导的从句可以整个当主语，例如 What he said was true 的主语是 What he said。\n' +
          '   - 倒装：Not until / Only / Never / Such is / So + 形容词 放句首，或省略 if 的 Had / Were / Should 开头的虚拟条件句。\n' +
          '   - 强调句 It is … that：去掉 It is 和 that 后剩下的才是完整的主句，主干要从剩下的部分里找。\n' +
          '   - Such is + 名词 + that… / so + 形容词 + that…：“如此……以至于……”。\n' +
          '   - 两个用 and 连起来的 what 从句可以一起作主语。\n' +
          '   - given that、provided that、now that、in that 是一个整体连词，分别表示“考虑到/鉴于”“只要”“既然”“在于”。\n' +
          '   - 插在句中的 economists argue、he said 之类是插入语，不是主句。\n' +
          '2. “主干”只保留主句核心，每一块都从原句照抄，用 / 隔开。\n' +
          '3. “意群”按原句顺序把整句切成 3 到 8 段，连起来覆盖整句，每段是原句中连续的一段，一字不差照抄，不要改写、拼接或加省略号。\n' +
          '4. 只有带自己主语和谓语的才叫从句，介词短语、分词短语不要叫从句。“作用”用一句短话说明它在句中干什么、修饰谁，例如“整句的主语”“主句谓语”“修饰 clients 的定语从句”“说明原因”“插入语，可先跳过”。\n' +
          '5. 最后写 1 到 3 行“要点”，只讲真正的难点：特殊结构、虚拟语气、固定搭配、容易误解的词，每条不超过 40 字。\n' +
          '\n' +
          '示例。原句：Only after the data had been checked twice, the manager insisted, could the report be sent to clients who had paid for it.\n' +
          '结构|Only + 时间状语放句首，主句部分倒装；中间插入 the manager insisted\n' +
          '主干|could / the report / be sent|报告才能发出去\n' +
          '意群|Only after the data had been checked twice|时间条件，放句首引起倒装|只有在数据核对两遍之后\n' +
          '意群|the manager insisted|插入语，可先跳过|经理坚持说\n' +
          '意群|could the report be sent|主句，could 提到主语前|报告才能被发出\n' +
          '意群|to clients|发给谁|给客户\n' +
          '意群|who had paid for it|修饰 clients 的定语从句|已经付过钱的\n' +
          '要点|Only + 状语放句首时，主句部分倒装：could 提到 the report 前面\n' +
          '要点|the manager insisted 是插入语，读的时候先跳过它',
      },
      { role: 'user', content: text },
    ];
  },
  // YouTube 自动字幕：加标点、按句分行，可选纠正识别错误。英文指令对这个任务更稳
  // 2026-12 用 TED 演讲的自动字幕试：gemma3:12b 110 词一块约 6 秒；gemma4:26b 约 2 秒，non-procrastinator、all-nighters 改对，博客名 Wait But Why 没认出
  ytSegment(title, text, fix) {
    const rule3 = fix
      ? '3. Fix speech recognition errors only when you are confident from the context or the title: misheard names and brands, words wrongly split or joined, obvious wrong words. Leave everything else as is.'
      : '3. Do not change, add or correct any words.';
    return [
      {
        role: 'system',
        content:
          'You turn auto-generated YouTube captions (speech recognition output, no punctuation) into clean, readable English sentences.\n' +
          `Video title: ${title}\n\n` +
          'Rules:\n' +
          '1. Add punctuation and capitalization and split the text into sentences. Output one sentence per line.\n' +
          "2. Keep every word the speaker says, in the same order, including filler words (uh, um, you know, I mean, like), repeated words and false starts. Never paraphrase, summarize, reorder or drop anything.\n" +
          `${rule3}\n` +
          '4. If a sentence is longer than about 30 words, split it at a natural clause boundary.\n' +
          '5. Keep sound tags like [Music] or [Applause] on their own line.\n' +
          '6. The text may start or end in the middle of a sentence; just punctuate what is there.\n' +
          'Output only the sentences, nothing else.',
      },
      { role: 'user', content: text },
    ];
  },
  // YouTube 字幕逐句翻译：一次一批，带上文
  ytTranslate(title, context, lines) {
    const user =
      (context.length ? `上文（只供参考，不要翻译）：\n${context.join('\n')}\n\n` : '') +
      `要翻译的句子：\n${lines.map((l, i) => `${i + 1}. ${l}`).join('\n')}`;
    return [
      {
        role: 'system',
        content:
          '你是专业的英汉字幕译者。把视频字幕逐句翻译成自然、口语化、准确的简体中文。\n' +
          `视频标题：${title}\n` +
          '要求：\n' +
          '1. 每句单独翻译，但要结合上下文理解代词、省略和语气。\n' +
          '2. 意译优先于逐字直译，读起来像中文字幕；人名、品牌、作品名保留英文或用通行译名。\n' +
          '3. 不要合并或拆分句子，编号一一对应。\n' +
          '4. [Applause] [Music] 这类音效标签译成（掌声）（音乐）。\n' +
          '5. 口头语和重复的词要在译文里体现出来，保留说话的语气：um、uh 译成“嗯”“呃”，you know 译成“你知道”，I mean 译成“我是说”，重复的词照样重复，不要删。\n' +
          '只输出一个 JSON 对象，键是编号，值是译文，例如 {"1":"……","2":"……"}。',
      },
      { role: 'user', content: user },
    ];
  },
  glossBatch(items) {
    return [
      {
        role: 'system',
        // 2026-12 复测：意思准确约 29/32，词性格式 32/32。意思写在词性前面比反过来更准（词性在前时约 28/32）
        content:
          '你是严谨的英语老师。对每一项，给出该单词或短语在所给句子中的中文意思。\n' +
          '要求：\n' +
          '1. 每项只给一个最贴切的词语，2到6个字，不要用顿号或逗号列出多个意思。\n' +
          '2. 比喻或修辞用法给句中的引申义，不给字面义。\n' +
          '3. 短语和习语按整体意思翻译。\n' +
          '4. 属于金融、法律、政治、科技等领域的术语用法时，用该领域的标准中文术语。\n' +
          '5. 意思后面加一条竖线，再写它在这个句子里的词性，只用 n v adj adv prep conj pron int phr 之一（phr 只用于固定习语）。\n' +
          '示例：“pitch”在“made a pitch to investors”中是“推介|n”；“dovish”在“the Fed sounded dovish”中是“鸽派的|adj”；' +
          '“titan”在“a titan of industry”中是“巨头|n”。\n' +
          '只输出一个 JSON 对象，键是编号，值是“意思|词性”，例如 {"1":"推介|n","2":"鸽派的|adj"}。不要输出任何其他内容。',
      },
      { role: 'user', content: items.map((it, i) => `${i + 1}. 单词：${it.word}\n句子：${it.sentence}`).join('\n\n') },
    ];
  },
};

export function parseJSONObject(text) {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return {};
  try {
    return JSON.parse(text.slice(start, end + 1));
  } catch {
    return {};
  }
}
