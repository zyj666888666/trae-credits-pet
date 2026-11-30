'use strict';

const bubbleEl = document.getElementById('bubble');
const linesEl = document.getElementById('bubbleLines');
const expiringEl = document.getElementById('bubbleExpiring');

let lastKey = '';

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
  title.textContent = '快过期的';
  expiringEl.appendChild(title);

  for (const item of list) {
    const row = document.createElement('div');
    row.className = 'bubble-expiring-row' + (item.urgent ? ' urgent' : '');
    const days = item.days === null || item.days === undefined ? '不过期' : `${item.days}天`;
    row.textContent = `${shortName(item.name)} ${Math.round(item.amount)}分·${days}`;
    expiringEl.appendChild(row);
  }
}

function bubbleKey(bubble) {
  const lines = (bubble.lines || []).join('|');
  const packs = (bubble.expiring || []).map((item) => `${item.name}:${item.amount}:${item.days}`).join('|');
  return `${lines}#${packs}`;
}

function reportHeight() {
  requestAnimationFrame(() => {
    window.petAPI.reportBubbleHeight(bubbleEl.offsetHeight);
  });
}

function render(payload) {
  const bubble = (payload && payload.bubble) || {};
  document.body.dataset.mood = bubble.mood || 'normal';
  const key = bubbleKey(bubble);
  if (key !== lastKey) {
    lastKey = key;
    fillLines(bubble.lines);
    fillExpiring(bubble.expiring);
    reportHeight();
  }
}

/** 窗口每次出现时重新播一遍入场动画 */
function playEnter() {
  bubbleEl.classList.remove('visible');
  requestAnimationFrame(() => {
    requestAnimationFrame(() => bubbleEl.classList.add('visible'));
  });
  reportHeight();
}

window.petAPI.onState(render);
window.petAPI.onBubbleShow(playEnter);
window.petAPI.getState().then(render).catch(() => {});
