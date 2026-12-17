// 各个角色的 SVG 头像（光从左上方来：脸的右下有一块阴影）
const skin = '#f1c7a5', skinShade = '#d9a27f';

function face(extra = '', s = skin, sh = skinShade) {
  return `<circle cx="32" cy="35" r="17" fill="${s}"/>
  <path d="M41 21a17 17 0 0 1-4 30a17 17 0 0 0 4-30z" fill="${sh}" opacity=".7"/>
  <circle cx="15.5" cy="36" r="3" fill="${s}"/><circle cx="48.5" cy="36" r="3" fill="${sh}"/>${extra}`;
}
const eyes = (y = 35) => `<circle cx="26" cy="${y}" r="1.9" fill="#2a1a14"/><circle cx="38" cy="${y}" r="1.9" fill="#2a1a14"/>`;
const body = (c, c2) => `<path d="M8 64c2-12 12-17 24-17s22 5 24 17z" fill="${c}"/><path d="M32 47c12 0 22 5 24 17H40c0-8-3-14-8-17z" fill="${c2}"/>`;

const AVATARS = {
  // 老周：灰发、眼镜、衬衫领
  tag: () => `<rect width="64" height="64" fill="#3b6ea5"/>${body('#e9e4da', '#cfc8bb')}
    <path d="M26 47l6 6 6-6" fill="none" stroke="#3b6ea5" stroke-width="2.5"/>
    ${face(`<path d="M15 31c0-9 7-15 17-15s17 6 17 15c-3-6-7-7-9-7-2-3-14-3-16 0-2 0-6 1-9 7z" fill="#b9b4ad"/>
    <circle cx="26" cy="35" r="5" fill="none" stroke="#2a1a14" stroke-width="1.6"/><circle cx="38" cy="35" r="5" fill="none" stroke="#2a1a14" stroke-width="1.6"/>
    <path d="M31 35h2" stroke="#2a1a14" stroke-width="1.6"/>${eyes()}<path d="M27 44q5 3 10 0" fill="none" stroke="#7a3b2e" stroke-width="1.8" stroke-linecap="round"/>`)}`,
  // 阿凯：刺头、墨镜、坏笑
  lag: () => `<rect width="64" height="64" fill="#d9534f"/>${body('#1f1f24', '#000')}
    ${face(`<path d="M14 30l4-14 5 7 3-11 5 9 4-10 4 10 5-8 2 12 4-2-2 9c-6-5-28-5-34-2z" fill="#1b1416"/>
    <rect x="19" y="31" width="11" height="7" rx="3" fill="#111"/><rect x="34" y="31" width="11" height="7" rx="3" fill="#111"/><path d="M30 33h4" stroke="#111" stroke-width="2"/>
    <path d="M21 33h4" stroke="#fff" stroke-width="1" opacity=".6"/><path d="M27 44q6 2 10-3" fill="none" stroke="#7a3b2e" stroke-width="2" stroke-linecap="round"/>`)}`,
  // 小美：丸子头、腮红、大笑
  station: () => `<rect width="64" height="64" fill="#d96c9a"/>${body('#f6d36b', '#e0b84a')}
    <circle cx="32" cy="12" r="7" fill="#4a2a1a"/>
    ${face(`<path d="M15 34c0-11 7-18 17-18s17 7 17 18c-2-6-7-10-17-10s-15 4-17 10z" fill="#4a2a1a"/>
    ${eyes(34)}<circle cx="22" cy="40" r="2.6" fill="#ef8a8a" opacity=".7"/><circle cx="42" cy="40" r="2.6" fill="#ef8a8a" opacity=".7"/>
    <path d="M26 42q6 7 12 0z" fill="#7a2b2b"/>`)}`,
  // 石头：毛线帽、胡茬、抿嘴
  rock: () => `<rect width="64" height="64" fill="#5f6f76"/>${body('#3d4a3f', '#2c372e')}
    ${face(`<path d="M14 31c0-11 8-18 18-18s18 7 18 18z" fill="#2f4f4f"/><rect x="13" y="27" width="38" height="6" rx="3" fill="#4d7070"/>
    <circle cx="32" cy="12" r="3.5" fill="#4d7070"/>${eyes(37)}<path d="M23 34h6M35 34h6" stroke="#2a1a14" stroke-width="1.8"/>
    <path d="M27 45h10" stroke="#7a3b2e" stroke-width="2" stroke-linecap="round"/>
    <g fill="#8a6a55" opacity=".6"><circle cx="25" cy="47" r=".8"/><circle cx="29" cy="48" r=".8"/><circle cx="35" cy="48" r=".8"/><circle cx="39" cy="47" r=".8"/></g>`)}`,
  // 阿杰：棒球帽、平静
  pro: () => `<rect width="64" height="64" fill="#8c6b4f"/>${body('#2e4d6b', '#233b52')}
    ${face(`<path d="M15 30c0-10 7-16 17-16s17 6 17 16z" fill="#1d3b5a"/><path d="M30 28h24c0 3-2 4-5 4H30z" fill="#16304a"/>
    ${eyes(36)}<path d="M28 44q4 2 8 0" fill="none" stroke="#7a3b2e" stroke-width="1.8" stroke-linecap="round"/>`, '#e6b892', '#c98f6a')}`,
  // 大模型：机器人
  llm: (c = '#6b7a8f') => `<rect width="64" height="64" fill="#e6e0d4"/>${body(c, '#00000033')}
    <path d="M32 8v8" stroke="#56637a" stroke-width="2.5"/><circle cx="32" cy="7" r="3.5" fill="#34c6b8"/>
    <rect x="14" y="16" width="36" height="32" rx="12" fill="#8696ad"/><path d="M50 28v8a12 12 0 0 1-12 12H30c12-2 18-8 20-20z" fill="#6b7a8f"/>
    <rect x="19" y="24" width="26" height="15" rx="7" fill="#1b1416"/><circle cx="26" cy="31.5" r="3" fill="#34c6b8"/><circle cx="38" cy="31.5" r="3" fill="#34c6b8"/>
    <path d="M27 43h10" stroke="#1b1416" stroke-width="2" stroke-linecap="round"/>`,
  // 类型未公开的对手：剪影 + 问号（不透露风格）
  anon: (c = '#5f6f76') => `<rect width="64" height="64" fill="#3a2c31"/>${body(c, '#00000040')}
    <circle cx="32" cy="29" r="14" fill="${c}"/><circle cx="32" cy="29" r="14" fill="#00000026"/>
    <text x="32" y="35.5" text-anchor="middle" font-size="18" font-weight="800" fill="#f4ede1" font-family="sans-serif">?</text>`,
  // 联机的朋友：彩色底 + 昵称的第一个字
  friend: (c = '#3b6ea5', label = '友') => `<rect width="64" height="64" fill="${c}"/><path d="M8 64c2-13 12-18 24-18s22 5 24 18z" fill="#00000040"/>
    <circle cx="32" cy="30" r="14" fill="#00000040"/><text x="32" y="36" text-anchor="middle" font-size="16" font-weight="700" fill="#f4ede1" font-family="sans-serif">${xml(label)}</text>`,
  // 你
  human: () => `<rect width="64" height="64" fill="#34c6b8"/><path d="M8 64c2-13 12-18 24-18s22 5 24 18z" fill="#0f6f67"/>
    <circle cx="32" cy="30" r="14" fill="#0f6f67"/><text x="32" y="36" text-anchor="middle" font-size="16" font-weight="700" fill="#f4ede1" font-family="sans-serif">你</text>`,
};

const xml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

export function avatar(kind, color, label) {
  const f = AVATARS[kind] || AVATARS.pro;
  return `<svg viewBox="0 0 64 64" aria-hidden="true">${f(color, label)}</svg>`;
}
