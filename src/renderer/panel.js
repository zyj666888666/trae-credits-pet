'use strict';

const el = {
  notice: document.getElementById('notice'),
  remaining: document.getElementById('remaining'),
  todayUsed: document.getElementById('todayUsed'),
  used: document.getElementById('used'),
  total: document.getElementById('total'),
  sessionUsed: document.getElementById('sessionUsed'),
  sessionHint: document.getElementById('sessionHint'),
  projectUsed: document.getElementById('projectUsed'),
  projectHint: document.getElementById('projectHint'),
  packList: document.getElementById('packList'),
  packCount: document.getElementById('packCount'),
  sourceSummary: document.getElementById('sourceSummary'),
  trendBars: document.getElementById('trendBars'),
  updatedAt: document.getElementById('updatedAt'),
  checkin: document.getElementById('checkin'),
  btnClose: document.getElementById('btnClose'),
  btnRefresh: document.getElementById('btnRefresh'),
  skinPicker: document.getElementById('skinPicker'),
  sizePicker: document.getElementById('sizePicker'),
  modePicker: document.getElementById('modePicker'),
  dshBalance: document.getElementById('dshBalance'),
  dshToday: document.getElementById('dshToday'),
  dshWeek: document.getElementById('dshWeek'),
  dshLast: document.getElementById('dshLast'),
  dshLastCost: document.getElementById('dshLastCost'),
  dshLastHint: document.getElementById('dshLastHint'),
  dshPeak: document.getElementById('dshPeak'),
  dshPeakHint: document.getElementById('dshPeakHint'),
  dshTrendBars: document.getElementById('dshTrendBars'),
};

const DAY = 86400000;

function fmtNumber(value) {
  if (value === null || value === undefined) return '不限';
  const n = Math.round((Number(value) || 0) * 100) / 100;
  return Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/0+$/, '').replace(/\.$/, '');
}

function fmtMoney(value) {
  return `¥${(Math.round((Number(value) || 0) * 100) / 100).toFixed(2)}`;
}

function fmtTokens(value) {
  const n = Number(value) || 0;
  if (n >= 100000000) return `${(n / 100000000).toFixed(2)} 亿`;
  if (n >= 10000) return `${Math.round(n / 10000)} 万`;
  return String(n);
}

function fmtDate(ms) {
  if (!ms) return '不过期';
  const d = new Date(ms);
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function daysUntil(ms) {
  if (!ms) return null;
  return Math.max(0, Math.ceil((ms - Date.now()) / DAY));
}

function fmtTime(ms) {
  if (!ms) return '--';
  const d = new Date(ms);
  const pad = (v) => String(v).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fmtClock(ms) {
  const d = new Date(ms);
  const pad = (v) => String(v).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function renderPack(pack) {
  const row = document.createElement('div');
  row.className = 'pack';

  const left = daysUntil(pack.expireAt);
  const urgent = left !== null && left <= 3;
  if (urgent) row.classList.add('urgent');

  const top = document.createElement('div');
  top.className = 'pack-top';
  const name = document.createElement('div');
  name.className = 'pack-name';
  name.textContent = pack.name || '积分包';
  const amount = document.createElement('div');
  amount.className = 'pack-amount';
  amount.textContent = pack.unlimited ? '不限' : `${fmtNumber(pack.remaining)} / ${fmtNumber(pack.limit)}`;
  top.append(name, amount);

  const meta = document.createElement('div');
  meta.className = 'pack-meta';
  const date = document.createElement('span');
  date.textContent = pack.expireAt ? `${fmtDate(pack.expireAt)} 过期` : '不过期';
  const countdown = document.createElement('span');
  countdown.textContent = left === null ? '' : left === 0 ? '今天到期' : `还剩 ${left} 天`;
  meta.append(date, countdown);

  row.append(top, meta);

  if (!pack.unlimited && pack.limit > 0) {
    const bar = document.createElement('div');
    bar.className = 'pack-bar';
    const fill = document.createElement('i');
    const ratio = Math.max(0, Math.min(1, pack.remaining / pack.limit));
    fill.style.width = `${Math.round(ratio * 100)}%`;
    bar.appendChild(fill);
    row.appendChild(bar);
  }

  return row;
}

/** 往柱状图里画 7 天：Trae 的单位是「分」，DSH 是「元」 */
function renderTrendInto(node, series, options) {
  const opts = options || {};
  const valueKey = opts.valueKey || 'used';
  const format = opts.format || fmtNumber;
  const unit = opts.unit || '分';
  node.replaceChildren();
  const list = Array.isArray(series) && series.length ? series : [];
  if (!list.length) return;
  const max = Math.max(1, ...list.map((item) => Number(item[valueKey]) || 0));
  const todayKey = list[list.length - 1].date;
  for (const item of list) {
    const col = document.createElement('div');
    col.className = 'trend-col' + (item.date === todayKey ? ' today' : '');
    col.title = `${item.date} 用了 ${format(item[valueKey])} ${unit}`;
    const bar = document.createElement('i');
    bar.style.height = `${Math.max(2, Math.round((Number(item[valueKey]) || 0) / max * 44))}px`;
    const label = document.createElement('span');
    label.textContent = item.date.slice(5);
    col.append(bar, label);
    node.appendChild(col);
  }
}

function renderSourceSummary(packs) {
  el.sourceSummary.replaceChildren();
  const map = new Map();
  for (const pack of packs) {
    const key = pack.name || '积分包';
    const item = map.get(key) || { count: 0, remaining: 0 };
    item.count += 1;
    item.remaining += Number(pack.remaining) || 0;
    map.set(key, item);
  }
  for (const [name, item] of map) {
    const chip = document.createElement('span');
    chip.className = 'source-item';
    chip.textContent = `${name} ${item.count} 笔 · ${fmtNumber(item.remaining)} 分`;
    el.sourceSummary.appendChild(chip);
  }
}

function renderSkinPicker(skin) {
  for (const chip of el.skinPicker.querySelectorAll('[data-skin]')) {
    chip.classList.toggle('active', chip.dataset.skin === skin);
  }
}

function renderSizePicker(size) {
  for (const chip of el.sizePicker.querySelectorAll('[data-size]')) {
    chip.classList.toggle('active', chip.dataset.size === size);
  }
}

function renderModePicker(form) {
  const manual = (form && form.manual) || 'auto';
  for (const chip of el.modePicker.querySelectorAll('[data-mode]')) {
    chip.classList.toggle('active', chip.dataset.mode === manual);
  }
}

function showModeBlocks(mode) {
  document.body.dataset.mode = mode;
  for (const node of document.querySelectorAll('.trae-only')) {
    node.hidden = mode !== 'trae';
  }
  for (const node of document.querySelectorAll('.dsh-only')) {
    node.hidden = mode !== 'dsh';
  }
}

function renderTrae(state, settings) {
  const noticeParts = [];
  if (state.stale) noticeParts.push('显示的是上一次的数据，刷新失败');
  if (!state.ok && state.message && !state.stale) noticeParts.push(state.message);
  if (state.ok && !state.isCreditsBilling) noticeParts.push('当前账号不是按积分计费');
  el.notice.textContent = noticeParts.join('；');
  el.notice.classList.toggle('visible', noticeParts.length > 0);

  el.remaining.textContent = fmtNumber(state.remaining);
  el.used.textContent = fmtNumber(state.used);
  el.total.textContent = fmtNumber(state.total);

  const daily = state.daily || {};
  el.todayUsed.textContent = fmtNumber(daily.today || 0);
  renderTrendInto(el.trendBars, daily.series, { valueKey: 'used', unit: '分' });

  const session = state.session;
  if (session && session.id) {
    el.sessionUsed.textContent = `${fmtNumber(session.usedInSession)} 分`;
    el.sessionHint.textContent = `从 ${fmtTime(session.startedAt)} 开始跟踪`;
  } else {
    el.sessionUsed.textContent = '--';
    el.sessionHint.textContent = '打开 Trae 里的对话后开始跟踪';
  }

  const project = state.project;
  if (project && project.path) {
    el.projectUsed.textContent = `${fmtNumber(project.used)} 分`;
    el.projectHint.textContent = `${project.name} · 从 ${fmtTime(project.since)} 起记录`;
  } else {
    el.projectUsed.textContent = '--';
    el.projectHint.textContent = '没识别到当前文件夹';
  }

  const packs = Array.isArray(state.packs) ? state.packs : [];
  el.packCount.textContent = packs.length ? `共 ${packs.length} 个可用批次` : '';
  renderSourceSummary(packs);
  el.packList.replaceChildren();
  if (!packs.length) {
    const empty = document.createElement('div');
    empty.className = 'pack-empty';
    empty.textContent = state.ok ? '没有找到可用的积分批次' : '还没有数据';
    el.packList.appendChild(empty);
  } else {
    for (const pack of packs) el.packList.appendChild(renderPack(pack));
  }

  el.updatedAt.textContent = `更新于 ${fmtTime(state.updatedAt)}`;

  const checkin = state.checkin;
  if (checkin && checkin.enabled) {
    el.checkin.textContent = checkin.checkedIn ? `今日已签到 · +${checkin.credits} 分` : '今日还没签到';
    el.checkin.classList.add('visible');
  } else {
    el.checkin.classList.remove('visible');
  }
}

function renderDsh(state) {
  const dsh = state && state.ok ? state : null;
  const noticeParts = [];
  if (dsh && dsh.stale) noticeParts.push('显示的是上一次的数据，刷新失败');
  if (!dsh && state && state.message) noticeParts.push(state.message);
  if (!dsh && !noticeParts.length) noticeParts.push('还没读到 DSH 的 DeepSeek 用量记录');
  el.notice.textContent = noticeParts.join('；');
  el.notice.classList.toggle('visible', noticeParts.length > 0);

  el.dshBalance.textContent = dsh ? fmtMoney(dsh.balance) : '--';
  el.dshToday.textContent = dsh ? fmtMoney(dsh.today) : '--';
  el.dshWeek.textContent = dsh ? fmtMoney(dsh.week) : '--';

  const last = dsh && dsh.lastEvent ? dsh.lastEvent : null;
  el.dshLast.textContent = last ? fmtMoney(last.cost) : '--';
  if (last) {
    el.dshLastCost.textContent = fmtMoney(last.cost);
    const parts = [];
    if (last.model) parts.push(last.model);
    parts.push(`${fmtTokens(last.tokens)} token`);
    parts.push(fmtTime(last.ts));
    el.dshLastHint.textContent = parts.join(' · ');
  } else {
    el.dshLastCost.textContent = '--';
    el.dshLastHint.textContent = '还没有读到逐轮记录';
  }

  const peak = dsh && dsh.peak ? dsh.peak : null;
  if (peak) {
    el.dshPeak.textContent = peak.peak ? '高峰时段' : '谷价时段';
    el.dshPeakHint.textContent = peak.hint || '工作日 9-12、14-18 点高峰，其余谷价';
  } else {
    el.dshPeak.textContent = '--';
    el.dshPeakHint.textContent = 'DeepSeek 工作日 9-12、14-18 点高峰，其余谷价';
  }

  renderTrendInto(el.dshTrendBars, dsh && dsh.series, { valueKey: 'cost', unit: '元', format: (v) => `¥${fmtNumber(v)}` });

  el.updatedAt.textContent = dsh ? `更新于 ${fmtTime(dsh.updatedAt)}` : '--';
  el.checkin.classList.remove('visible');
}

function render(payload) {
  const state = (payload && payload.state) || {};
  const settings = (payload && payload.settings) || {};
  const form = (payload && payload.form) || {};
  const mode = form.mode || 'trae';
  showModeBlocks(mode);
  renderModePicker(form);
  renderSkinPicker(settings.skin || 'whale');
  renderSizePicker(settings.size || 'medium');
  if (mode === 'dsh') renderDsh(state.dsh);
  else renderTrae(state, settings);
}

el.btnClose.addEventListener('click', () => window.petAPI.closePanel());
el.btnRefresh.addEventListener('click', () => window.petAPI.refresh());
el.skinPicker.addEventListener('click', (event) => {
  const chip = event.target.closest('[data-skin]');
  if (!chip) return;
  window.petAPI.setSettings({ skin: chip.dataset.skin });
});
el.sizePicker.addEventListener('click', (event) => {
  const chip = event.target.closest('[data-size]');
  if (!chip) return;
  window.petAPI.setSettings({ size: chip.dataset.size });
});
el.modePicker.addEventListener('click', (event) => {
  const chip = event.target.closest('[data-mode]');
  if (!chip) return;
  window.petAPI.setSettings({ mode: chip.dataset.mode });
});

window.petAPI.onState(render);
window.petAPI.getState().then(render).catch(() => {});
