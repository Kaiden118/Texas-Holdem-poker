# 德州扑克练习场

单机网页德州扑克（无限注），带新手教程、助手和牌局复盘。

**在线试玩：<https://kaiden118.github.io/Texas-Holdem-poker/>**

> **仅供学习和练习。** 全部使用虚拟筹码，不涉及真钱，没有充值、兑换或下注功能。

![对局：助手给出建议、胜率和理由](docs/images/table.webp)

## 功能

- **新手教程**：5 课，从牌型大小讲到实战。小测验会解释为什么这手大。
- **对局**：你和 1 到 5 个对手，盲注 10/20。轮到谁，谁的座位就亮一个框。牌背面朝上发出再翻开，摊牌时对手亮牌，下注和收池也有动画；系统设置了“减少动态效果”时自动关闭。
- **音效**：发牌、翻牌、下注、收池、弃牌用的是真实录音，过牌敲桌和“轮到你”的提示音是合成的。牌桌左上角的按钮或 M 键可以静音。
- **摊牌说明**：比牌时写明赢家靠什么赢，比如“都是一对 A，比踢脚：Q 比 J 大”。
- **助手**：轮到你时给出建议、胜率、底池赔率和理由。
- **牌局复盘**（参考多邻国的国际象棋复盘）：给你的每一步评级，给出更好的打法，估算少赢了多少个大盲；可以“再试一次”。
- **战绩**：每打完一手记一条。“战绩”页显示胜率、每 100 手赢多少个大盲、整局胜负、累计输赢曲线、每局决策准确率、入池率等习惯，以及按位置和对手风格的分析。
- **每个座位单独设置**：
  - 风格：稳健、激进、跟注站、紧弱、均衡，或者“随机”（不公开是哪种）。
  - 由谁来打：规则机器人、网页内置 Claude、本地配置的模型（Gemini、GPT / Codex、Claude API、DeepSeek、Ollama 等），或者外部扑克 AI。

![发牌和下注动画](docs/images/deal.webp)

<table><tr>
<td width="50%"><img src="docs/images/review.webp" alt="整局复盘：准确率、各评级数量和关键时刻"></td>
<td width="50%"><img src="docs/images/review-step.webp" alt="逐步复盘：这一步的评级、更好的打法和理由"></td>
</tr><tr>
<td width="50%"><img src="docs/images/setup.webp" alt="开局设置：每个座位选风格和由谁来打"></td>
<td width="50%"><img src="docs/images/lesson.webp" alt="新手教程：位置与起手牌"></td>
</tr></table>

<p align="center"><img src="docs/images/phone.webp" width="280" alt="手机上：按钮上方有一行精简建议"></p>

## 三种运行方式

| | 在线版 | 在 claude.ai 上打开 | 本地 `npm start` |
|---|---|---|---|
| 规则机器人、教程、助手、复盘 | ✓ | ✓ | ✓ |
| Claude 当对手或讲解 | ✗ | ✓ 用看页面的人自己的 Claude 用量 | ✓ 用你的 API key |
| 其他模型、外部扑克 AI | ✗ | ✗ | ✓ |
| 战绩存在哪 | 这个浏览器（IndexedDB） | claude.ai 上你自己的私有数据库，换设备也在 | 你电脑上的 SQLite 数据库 |

在线版是纯静态网页，进度、设置和战绩只存在你的浏览器里。后两种方式写数据库失败时（比如服务器关了），记录先存在浏览器里，下次连上时自动补传。发牌、规则和判定都在浏览器里完成；模型只决定“想怎么打”，结果由规则引擎检查和修正。

## 本地运行

需要 Node.js 18 或以上，没有第三方依赖。战绩数据库用 Node 22.13 起自带的 SQLite（`node:sqlite`），默认存在 `data/stats.db`；更早的 Node 存成 `data/stats.json`。

```bash
cp server/brains.example.json server/brains.json
```

```bash
GEMINI_API_KEY=... OPENAI_API_KEY=... ANTHROPIC_API_KEY=... npm start
```

然后打开 http://127.0.0.1:8080 。缺 key 的模型在开局设置里显示“未配置”。Windows PowerShell 用 `Copy-Item` 复制文件，用 `$env:GEMINI_API_KEY="..."` 设置 key。

- 默认只监听本机。**不要把服务器暴露到公网**，能访问它的人都会花你的 API 额度。
- key 只在服务器进程里使用。服务器只接受本机地址和同源的 JSON 请求，也不公开 `server/` 目录。这几条都有测试。
- 可以用 `PORT`、`HOST`、`BRAINS_FILE`、`STATS_DB`（战绩数据库的位置）和 `ALLOWED_HOSTS`（局域网访问时填主机名）修改设置。
- 战绩数据库有 `games` 和 `hands` 两张表，可以直接用 SQL 查，比如 `sqlite3 data/stats.db "select count(*), sum(net) from hands"`。

### brains.json

```json
{ "brains": [
  { "id": "gemini", "name": "Gemini", "type": "openai",
    "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai",
    "model": "gemini-pro-latest", "apiKeyEnv": "GEMINI_API_KEY" }
] }
```

`type` 有四种：

- `openai`：OpenAI 兼容接口，用于 GPT、Gemini、DeepSeek、Ollama 等。
- `openai-responses`：用于 Codex 这类只支持 Responses API 的模型。
- `anthropic`：Claude API。
- `http`：外部扑克 AI。

注意：

- 示例里的**模型名只是示例**，请换成你账号能用的模型。
- 各个模型适配器只用本地假服务器测过，**没有用真实 key 调用过**。

轮到模型时，它会收到这个座位能看到的信息，并回一段 JSON：`{"action":"raise","amount":120,"why":"..."}`。

- 不合法的加注额会被修正。
- **每一步最多等 15 秒**，超时或出错就由规则代打这一步。
- 连续 3 次超时，这一局里改由规则代打。
- 先推理再回答的模型（比如 Gemini Pro、GPT-5 / Codex）可能超过 15 秒，打牌建议选快一些的型号。

外部扑克 AI 会收到 `POST {url}`，内容是 `{ protocol, view, legal }`，返回同样格式的 JSON。它不受 15 秒限制，用 `timeoutMs` 设置，默认 30 秒。`npm run example-bot` 是一个能直接运行的例子。

## 几个细节

- **发牌是随机的。**
  - 洗牌：每局开始用 `Math.random` 取一个种子；每一手用种子和手数生成随机数（mulberry32），再用 Fisher–Yates 洗整副牌。发牌按真实规则烧牌。
  - 检验：用 20 万手做过统计检验，对子、同花、AA 的频率和每张牌的出现次数都和理论值吻合。只有教程第 2 课是固定的一手牌。
  - 局限：这是练习用的随机数，不是密码学级别的。打开浏览器开发者工具能看到牌堆，但机器人和模型拿到的信息里没有牌堆和种子。
- **随机座位**：开局从 5 种风格里等概率抽一种，对你、助手、其他机器人和模型都保密，复盘里也不显示它的理由。你输光、赢光或点“揭晓”时才公开。
- **复盘怎么打分**：
  - 复盘和助手用的是同一次计算。
  - 面对下注时，按跟注比弃牌平均多赢多少个大盲来评级。胜率只差 4% 以内算接近的局面，最多评为“欠佳”。下注和加注按规则判断。
  - 准确率是各步的平均分，只适合自己和自己比。
  - 复盘只看决策，不看结果。

## 测试

```bash
npm test
```

GitHub Actions 会在 Node 18、20、22 上各跑一遍。测试覆盖：

- 牌型评估：和朴素实现对比 3 万组。
- 规则和边池。
- 3000 手随机牌局的筹码守恒。
- 胜率估算。
- 随机座位不泄露风格。
- 复盘打分和摊牌说明。
- 模型限时。
- 服务器的适配器和安全检查。
- 战绩：记录、汇总，三种存储（SQLite、JSON 文件、claude.ai 数据库的模拟）和断线补传。

## 已知局限

- 规则机器人和助手是启发式的，不是博弈论求解器，胜率是蒙特卡洛估算。复盘评级只是练习参考，和你的判断不一样时，不一定是你错了。
- 大模型打扑克普遍不强，所以它的每一步都要经过规则引擎检查和修正。

## 许可证

[MIT](LICENSE)

音效来自 Kenney 的 [Casino Audio](https://kenney.nl/assets/casino-audio)（CC0），说明见 [sounds/LICENSE.txt](sounds/LICENSE.txt)。
