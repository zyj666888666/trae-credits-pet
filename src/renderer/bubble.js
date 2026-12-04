'use strict';

const stageEl = document.getElementById('bubbleStage');
const bubbleEl = document.getElementById('bubble');
const accountEl = document.getElementById('bubbleAccount');
const headEl = document.getElementById('bubbleHead');
const headTitleEl = document.getElementById('headTitle');
const headValueEl = document.getElementById('headValue');
const headUnitEl = document.getElementById('headUnit');
const headSubEl = document.getElementById('headSub');
const headBadgeEl = document.getElementById('headBadge');
const badgeChipEl = document.getElementById('badgeChip');
const badgeTimerEl = document.getElementById('badgeTimer');
const badgeHintEl = document.getElementById('badgeHint');
const linesEl = document.getElementById('bubbleLines');
const expiringEl = document.getElementById('bubbleExpiring');

let lastKey = '';
let lastHeadValue = null;    // 上一次的大数字，用来看它滚过去
let lastBadgeUntil = 0;
let countdownTimer = null;

function setText(node, text) {
  if (!node) return;
  const value = text === null || text === undefined ? '' : String(text);
  node.textContent = value;
  node.style.display = value ? '' : 'none';
}

/** 账号行：Trae 形态显示账号名，DSH 形态显示「DSH · DeepSeek 记账」 */
function fillAccount(account, label) {
  const name = label ? String(label) : account && account.name ? String(account.name) : '';
  setText(accountEl, name);
}

function fillLines(lines) {
  linesEl.replaceChildren();
  (lines || []).forEach((line, index) => {
    const div = document.createElement('div');
    div.className = 'bubble-line';
    div.textContent = line;
    // 每行错开一点淡入，看起来像在跟你说话
    div.style.animationDelay = `${index * 55}ms`;
    linesEl.appendChild(div);
  });
}

function parseNum(text) {
  const m = /([\d,]+(?:\.\d+)?)/.exec(String(text || ''));
  if (!m) return null;
  const value = Number(m[1].replace(/,/g, ''));
  return Number.isFinite(value) ? value : null;
}

function decimalsOf(text) {
  const m = /\.(\d+)/.exec(String(text || ''));
  return m ? Math.min(2, m[1].length) : 0;
}

/** 大数字从 from 滚到 to，像鲸鱼挂件的余额数字那样 */
function animateHeadValue(from, to, template) {
  const dec = decimalsOf(template);
  const isYuan = String(template || '').includes('¥');
  const start = performance.now();
  const dur = 560;
  const tick = (now) => {
    const t = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - t, 3);
    const value = from + (to - from) * eased;
    headValueEl.textContent = isYuan ? `¥${value.toFixed(2)}` : value.toFixed(dec);
    if (t < 1) requestAnimationFrame(tick);
    else headValueEl.textContent = template;
  };
  requestAnimationFrame(tick);
}

function fmtCountdown(remaining) {
  const total = Math.max(0, Math.floor(Number(remaining) / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (v) => String(v).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

function stopCountdown() {
  if (countdownTimer) clearInterval(countdownTimer);
  countdownTimer = null;
}

function startCountdown(until) {
  stopCountdown();
  lastBadgeUntil = Number(until) || 0;
  if (!lastBadgeUntil) {
    badgeTimerEl.textContent = '';
    badgeTimerEl.style.display = 'none';
    return;
  }
  badgeTimerEl.style.display = '';
  const tick = () => {
    badgeTimerEl.textContent = fmtCountdown(lastBadgeUntil - Date.now());
  };
  tick();
  countdownTimer = setInterval(tick, 1000);
}

/** 大泡泡头：标题 + 大数字 + 今日 + 徽标（峰谷/到期，带倒计时） */
function renderHead(head) {
  if (!head) {
    headEl.style.display = 'none';
    stopCountdown();
    return;
  }
  headEl.style.display = '';
  setText(headTitleEl, head.title || '');
  setText(headUnitEl, head.unit || '');
  setText(headSubEl, head.sub || '');
  const badge = head.badge || null;
  if (badge) {
    headBadgeEl.style.display = '';
    headBadgeEl.dataset.tone = badge.tone || 'normal';
    setText(badgeChipEl, badge.text || '');
    setText(badgeHintEl, badge.hint || '');
    startCountdown(badge.until || 0);
  } else {
    headBadgeEl.style.display = 'none';
    stopCountdown();
  }
  const value = String(head.value || '');
  headValueEl.textContent = value;
  const parsed = parseNum(value);
  if (parsed !== null) {
    if (lastHeadValue !== null && Math.abs(parsed - lastHeadValue) > 0.004) {
      animateHeadValue(lastHeadValue, parsed, value);
    }
    lastHeadValue = parsed;
  }
}

/** 从一行文字里抠出第一个金额：DSH 是 ¥ 元，Trae 是「123 分」 */
function parseMoney(text) {
  return parseNum(text);
}

/** 按显示宽度截名字：一个汉字算两格，英文数字算一格，留出位置给分数和天数 */
function shortName(name, width = 10) {
  const text = String(name || '积分包').trim();
  let used = 0;
  let out = '';
  for (const ch of text) {
    const w = /[\u4e00-\u9fa5，。！？：；、（）]/.test(ch) ? 2 : 1;
    if (used + w > width) return `${out.trim()}…`;
    used += w;
    out += ch;
  }
  return text;
}

function fillExpiring(list) {
  expiringEl.replaceChildren();
  if (!list || !list.length) {
    expiringEl.classList.remove('has-items');
    return;
  }
  expiringEl.classList.add('has-items');

  const title = document.createElement('div');
  title.className = 'bubble-subtitle';
  title.textContent = '最近到期';
  expiringEl.appendChild(title);

  // 气泡最高就这么点，最多列 3 条，剩下的折成一行，别把窗口撑爆
  const shown = list.slice(0, 3);
  for (const item of shown) {
    const row = document.createElement('div');
    row.className = 'bubble-expiring-row' + (item.urgent ? ' urgent' : '');
    const days = item.days === null || item.days === undefined ? '不过期' : `${item.days}天`;
    row.textContent = `${shortName(item.name)} ${Math.round(item.amount)}分·${days}`;
    expiringEl.appendChild(row);
  }
  if (list.length > shown.length) {
    const more = document.createElement('div');
    more.className = 'bubble-expiring-row';
    more.textContent = `还有 ${list.length - shown.length} 个积分包…`;
    expiringEl.appendChild(more);
  }
}

function bubbleKey(bubble) {
  const head = bubble.head
    ? `${bubble.head.title}|${bubble.head.value}|${bubble.head.unit || ''}|${bubble.head.sub || ''}|${bubble.head.badge ? `${bubble.head.badge.text}|${bubble.head.badge.tone}|${bubble.head.badge.until || 0}` : ''}`
    : 'nohead';
  const lines = (bubble.lines || []).join('|');
  const packs = (bubble.expiring || []).map((item) => `${item.name}:${item.amount}:${item.days}`).join('|');
  const account = (bubble.account && bubble.account.name) || '';
  return `${bubble.mode || 'trae'}#${bubble.accountLabel || ''}#${account}#${head}#${lines}#${packs}`;
}

function reportHeight() {
  requestAnimationFrame(() => {
    window.petAPI.reportBubbleHeight(stageEl.offsetHeight);
  });
}

function render(payload) {
  const bubble = (payload && payload.bubble) || {};
  document.body.dataset.mood = bubble.mood || 'normal';
  document.body.dataset.mode = bubble.mode || (payload && payload.form && payload.form.mode) || 'trae';
  const key = bubbleKey(bubble);
  if (key === lastKey) return;
  lastKey = key;
  fillAccount(bubble.account, bubble.accountLabel);
  const head = bubble.head || null;
  renderHead(head);
  linesEl.style.display = '';
  fillLines(bubble.lines);
  fillExpiring(bubble.expiring);
  reportHeight();
}

/** 窗口每次出现时重新播一遍入场动画 */
function playEnter() {
  bubbleEl.classList.remove('visible', 'leaving');
  requestAnimationFrame(() => {
    requestAnimationFrame(() => bubbleEl.classList.add('visible'));
  });
  if (lastBadgeUntil) startCountdown(lastBadgeUntil);
  reportHeight();
}

/** 主进程说「要收了」，先播退场动画，过一会儿窗口才真的藏起来 */
function playExit() {
  bubbleEl.classList.remove('visible');
  bubbleEl.classList.add('leaving');
  stopCountdown();
}

window.petAPI.onState(render);
window.petAPI.onBubbleShow(playEnter);
if (window.petAPI.onBubbleExit) window.petAPI.onBubbleExit(playExit);
// 气泡被挤到宠物脚下面时，尾巴和点点翻到上面朝宠物
if (window.petAPI.onBubbleDock) {
  window.petAPI.onBubbleDock((payload) => {
    document.body.dataset.dock = payload && payload.below ? 'below' : '';
  });
}
// 尾巴/点点对准主进程算出来的脑袋位置（气泡被屏幕边挤歪时也不会脱节）
function applyTail(x) {
  const rect = bubbleEl.getBoundingClientRect();
  const offset = rect.left || 0;
  const width = rect.width || 268;
  const local = (Number(x) || width / 2 + offset) - offset;
  const clamped = Math.max(20, Math.min(width - 20, local));
  document.documentElement.style.setProperty('--tail-x', clamped.toFixed(1) + 'px');
}
let lastTailX = null;
if (window.petAPI.onBubbleTail) {
  window.petAPI.onBubbleTail((payload) => {
    lastTailX = payload ? payload.x : null;
    applyTail(lastTailX);
  });
}
// 窗口尺寸/高度变化后重新对齐一次
window.addEventListener('resize', () => applyTail(lastTailX));

// 「等你处理」时气泡变成可点的：点气泡 = 点桌宠（跳到在等你的会话/切到 Trae）
if (window.petAPI.onBubbleClickable) {
  window.petAPI.onBubbleClickable((payload) => {
    document.body.classList.toggle('clickable', Boolean(payload && payload.active));
  });
}
document.body.addEventListener('click', (event) => {
  if (!document.body.classList.contains('clickable')) return;
  event.preventDefault();
  window.petAPI.tap();
});

window.petAPI.getState().then(render).catch(() => {});
