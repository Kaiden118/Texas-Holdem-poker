# 德州扑克练习场

单机网页德州扑克（无限注）。

> **仅供学习和练习。** 全部使用虚拟筹码，不涉及真钱，不提供任何充值、兑换或下注功能。

![对局：助手给出建议、胜率和理由](docs/images/table.webp)

功能：

- **新手教程**：5 课，依次是牌型大小、跟着教练打一手、位置与起手牌、底池赔率、实战练习。
- **对局**：你和 1 到 5 个对手同桌，盲注 10/20，筹码是虚拟的。
- **助手**：轮到你时给出建议、胜率估算、底池赔率和理由，也可以请一个大模型讲解当前局面。
- **复盘**：每手结束后，列出你的每一步和助手当时的建议，标出一致和不同，并累计本局的一致率。对手的每一步也附有理由。
- **每个座位可以单独设置**：
  - **风格**：稳健型、激进型、跟注站、紧弱型、均衡型，或者**随机**（不公开类型，见下文）。
  - **由谁来打**：规则机器人、网页内置 Claude、本地服务器上配置的任意模型（Gemini、GPT / Codex、Claude API、DeepSeek、本地 Ollama 等），或者外部扑克 AI。

<table><tr>
<td width="50%"><img src="docs/images/setup.webp" alt="开局设置：每个座位选风格和由谁来打"></td>
<td width="50%"><img src="docs/images/review.webp" alt="复盘：你的决策和助手建议对比"><br><br><img src="docs/images/lesson.webp" alt="新手教程：位置与起手牌"></td>
</tr></table>

<p align="center"><img src="docs/images/phone.webp" width="280" alt="手机上：按钮上方有一行精简建议"></p>

## 两种运行方式

| | 在 claude.ai 上打开（artifact） | 在自己电脑上运行 `npm start` |
|---|---|---|
| 规则机器人、教程、助手 | ✓ | ✓ |
| Claude 当对手或讲解 | ✓（花的是看页面的人自己的 Claude 用量，第一次使用会请求授权） | ✓（用你配置的 Anthropic API key） |
| Gemini / GPT / Codex / DeepSeek / 本地模型 / 外部扑克 AI | ✗ 页面不能向其他网站发请求 | ✓ |

```mermaid
flowchart TB
  UI["浏览器（js/）<br/>界面 · 规则引擎<br/>助手 · 规则机器人"]
  UI -- "在 claude.ai 上打开" --> PC["网页内置 Claude"]
  UI -- "本地运行" --> S["本地服务器（server/）<br/>API key 只在这里"]
  S --> O["OpenAI 兼容接口<br/>GPT · Gemini<br/>DeepSeek · Ollama"]
  S --> R["Responses API<br/>Codex"]
  S --> A["Anthropic API<br/>Claude"]
  S --> H["外部扑克 AI<br/>HTTP 接口"]
```

牌局的规则、发牌和判定都在浏览器里完成。模型只负责“想打什么”，结果由规则引擎检查和修正。

### 本地运行

需要 Node.js 18 或更高版本，没有第三方依赖。

1. 复制一份配置：

   ```bash
   cp server/brains.example.json server/brains.json
   ```

   Windows PowerShell 用：

   ```powershell
   Copy-Item server/brains.example.json server/brains.json
   ```

2. 按需修改 `server/brains.json`，用环境变量提供 API key，再启动。

   macOS / Linux：

   ```bash
   GEMINI_API_KEY=... OPENAI_API_KEY=... ANTHROPIC_API_KEY=... npm start
   ```

   Windows PowerShell（只对当前窗口有效）：

   ```powershell
   $env:GEMINI_API_KEY="..."; $env:OPENAI_API_KEY="..."; $env:ANTHROPIC_API_KEY="..."; npm start
   ```

3. 打开 http://127.0.0.1:8080 。启动时终端会列出每个模型是否就绪；缺 key 的模型在开局设置里显示为“未配置”，不能选。

其他设置：

- `PORT`、`HOST` 用来修改监听地址，默认 `127.0.0.1:8080`，只有本机能访问。**不要把这个服务器直接暴露到公网**：任何能访问它的人都会花你的 API 额度。
- `BRAINS_FILE` 用来指定另一个配置文件。
- `ALLOWED_HOSTS`：想在局域网里用别的设备访问（`HOST=0.0.0.0`）时，把访问用的主机名或 IP 写在这里，用逗号分隔。

### 本地服务器的安全措施

这个服务器拿着你的 API key，所以做了这些防护（`tests/server.test.mjs` 里都有对应测试）：

- API key 只在服务器进程里使用。`/api/brains` 只返回名字、类型、模型名和是否就绪。
- 只接受用本机地址（`localhost`、`127.0.0.1`）访问，挡住 DNS 重绑定攻击。
- 只接受同源请求，并且 POST 必须是 JSON。这样，你开着服务器时，就算打开了别的网站，它也不能借你的浏览器调用模型、花你的额度。
- 静态文件只公开网页本身（`index.html`、`css/`、`js/`），不公开 `server/` 和配置文件。

## brains.json：配置“大脑”

```json
{ "brains": [
  { "id": "gemini", "name": "Gemini", "type": "openai",
    "baseUrl": "https://generativelanguage.googleapis.com/v1beta/openai",
    "model": "gemini-pro-latest", "apiKeyEnv": "GEMINI_API_KEY" }
] }
```

| type | 用于 | 调用的接口 |
|---|---|---|
| `openai` | GPT、Gemini（OpenAI 兼容接口）、DeepSeek、Ollama、vLLM 等 | `POST {baseUrl}/chat/completions` |
| `openai-responses` | Codex 等只支持 Responses API 的模型 | `POST {baseUrl}/responses` |
| `anthropic` | Claude API | `POST {baseUrl}/v1/messages` |
| `http` | 外部扑克 AI（见下文） | `POST {url}` |

可选字段：`maxTokens`（anthropic 类型，默认 1024）、`timeoutMs`（http 类型，默认 30 秒；模型类型默认 90 秒）、`headers`（http 类型）。

注意：

- `brains.example.json` 里的**模型名只是示例**。请换成你账号当前能用的模型，名字以各家文档为准。
- 写这份 README 时查到，OpenAI 文档说明 `gpt-5-codex` 只能通过 Responses API 调用，所以要用 `openai-responses` 类型。也有页面标注它已经弃用，使用前请再确认。
- Gemini 走的是 Google 提供的 OpenAI 兼容接口。Gemini、OpenAI、Anthropic、DeepSeek 这几个适配器只用本地假服务器测过，**没有用真实 key 实际调用过**。

## 模型怎么打牌

每次轮到模型座位，页面会把这个座位能看到的信息写成提示词发给模型：自己的底牌、公共牌、筹码、位置、本手行动记录、合法动作，以及这个座位的“风格”（作为人设）。模型要回一段 JSON：

```json
{ "action": "raise", "amount": 120, "say": "台词（可选）", "why": "理由（可选）" }
```

规则引擎始终是裁判：

- 模型给出不合法的动作（比如加注额太小），会被修正成合法动作。
- 模型出错、超时或回答格式不对时，这一步按这个座位的风格由规则代打。授权、key 错误这类错误会让这个模型在本局余下的时间里停用。
- 模型思考时可以点“跳过”，这一步改由规则代打。
- 默认勾选“我弃牌后，模型座位改由规则代打”，用来省调用次数。

调用次数：每个模型座位大约每手 2 到 4 次，和牌局进行到哪一街有关。这个数字来自用假模型跑的浏览器测试，不是严格统计。

## 外部扑克 AI 接口（`http` 类型）

轮到这个座位时，服务器会发：

```
POST {url}
{ "protocol": "holdem-practice/1", "view": {...}, "legal": {...} }
```

- `view`：这个座位能看到的全部信息，结构同 `js/engine/game.js` 的 `viewFor`。别人的底牌是 `null`，随机座位的风格是 `null`。
- `legal`：`{ toCall, canCheck, canCall, callAmount, canRaise, minTo, maxTo, pot, ... }`。

要求返回 `{ "action": "fold"|"check"|"call"|"raise", "amount": 加注到的总额, "say"?: "...", "why"?: "..." }`。

`server/example-bot.mjs` 是一个能直接运行的例子（`npm run example-bot`，监听 `127.0.0.1:9000/act`），里面用本项目的规则机器人做决定。想接现成的扑克 AI（CFR、强化学习模型等），就在这里把 `view` 转成它的输入格式，再把它的输出转回来。

关于“现成的扑克 AI”：目前没找到维护良好、提供 API、能打 6 人桌无限注的开源 AI。Slumbot 只打单挑，它的 API 细节我没能核实。RLCard 等库里的无限注模型效果不稳定。所以这里先提供通用接口，不绑定某一个 AI。

## 随机（不公开）座位

风格选“随机”的座位，开局时从 5 种风格里等概率抽一种，然后：

- 牌桌上显示“类型未知”，名字和头像都不透露风格。
- 引擎的 `viewFor` 会把这个座位的风格对所有别人隐藏，包括你、助手、其他规则机器人和其他模型。
  - 规则机器人和助手原本会参考对手风格来估计对手的范围。对随机座位，它们只能按“未知风格”估计。
  - 模型座位自己知道自己的人设。
- 复盘里只显示这些座位的动作，不显示理由，因为理由会透露风格。
- 揭晓时机：你输光、你赢光，或者你点“揭晓对手类型”。

## 测试

```bash
npm test
```

每次推送，GitHub Actions 会在 Node 18、20、22 上各跑一遍（`.github/workflows/test.yml`）。

覆盖范围：

- 牌型评估：和一个独立的朴素实现对比 3 万组随机 7 张牌。
- 规则：单挑行动顺序、最小加注、不完整全下不重新开放加注、边池、平分、零头筹码。
- 3000 手随机牌局的筹码守恒。
- 胜率估算：和已知数值对比，例如 AA 对随机手牌约 85%。
- 随机座位不泄露风格。
- 服务器的 4 种适配器、错误处理和安全检查：用本地假服务器测，不连任何真实模型服务。

`tools/sim.mjs` 让机器人互相打几千手，统计各风格的入池率和翻前加注率。`tools/gen-preflop.mjs` 生成起手牌胜率表。

## 已知局限

- 规则机器人和助手是启发式的，不是博弈论求解器。翻前范围是对常见 6 人桌 100bb 开池表的近似，胜率是蒙特卡洛估算。用来入门和练习足够，不代表最优打法。
- 大模型打扑克普遍不强。公开评测（PokerBench、PokerBattle.ai）显示它们常犯明显错误，所以每一步都要经过规则引擎修正。

## 以后联网

引擎是纯数据加纯函数，浏览器和 Node 都能运行，`viewFor(state, seat)` 已经按座位隐藏底牌、牌堆和随机种子。联网对战需要一个**以服务器为准**的发牌服务，因为隐藏信息不能交给客户端：服务器持有完整状态，通过 WebSocket 只把各人的 `viewFor` 发给各人，再校验收到的动作。目前还没实现。

## 目录

```
index.html, css/, js/          网页（发布为 artifact 的就是这几项）
docs/images/                   README 里的截图
  js/engine/                   牌、牌型评估、规则引擎
  js/ai/                       翻前表、范围、胜率、机器人策略、助手、模型接入
  js/ui/                       界面、教程、头像
server/                        本地服务器、模型适配器、示例扑克 AI
tests/                         node --test 测试
tools/                         生成翻前表、机器人自对弈统计
```

## 许可证

[MIT](LICENSE)。可以自由使用、修改和再发布，需保留版权声明。
