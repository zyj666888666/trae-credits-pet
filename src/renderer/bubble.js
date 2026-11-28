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

function shortName(name, max = 8) {
  const text = String(name || '积分包');
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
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
    row.textContent = `${shortName(item.name)} ${Math.round(item.amount)}分 · ${days}`;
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
