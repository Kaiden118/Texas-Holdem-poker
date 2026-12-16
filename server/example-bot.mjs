// 示例：一个"外部扑克 AI"服务，演示接口格式。
// 运行：node server/example-bot.mjs   （监听 http://127.0.0.1:9000/act）
// 牌桌每次轮到它，会 POST：{ protocol: "holdem-practice/1", view, legal }
//   view  —— 这个座位能看到的全部信息（别人的底牌是 null），结构同 js/engine/game.js 的 viewFor
//   legal —— 合法动作：{ toCall, canCheck, canCall, callAmount, canRaise, minTo, maxTo, pot, ... }
// 它要回：{ action: "fold"|"check"|"call"|"raise", amount: 加注到的总额（raise 才要）, say?: 台词, why?: 理由 }
// 想接现成的扑克 AI（CFR、强化学习模型等），就在这里把 view 转成它的输入格式、把它的输出转回来。
import http from 'node:http';
import { decide } from '../js/ai/strategy.js';

const PORT = Number(process.env.PORT || 9000);
http.createServer(async (req, res) => {
  if (req.method !== 'POST' || req.url !== '/act') { res.writeHead(404); return res.end(); }
  let body = '';
  for await (const c of req) body += c;
  const { view } = JSON.parse(body);
  const d = decide(view, 'lag'); // 这里换成你的 AI
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(JSON.stringify({ action: d.action.type, amount: d.action.amount, why: d.reasons.at(-1) || '' }));
}).listen(PORT, '127.0.0.1', () => console.log(`示例扑克 AI：http://127.0.0.1:${PORT}/act`));
