'use strict';

const petWrap = document.getElementById('petWrap');
const petAction = document.getElementById('petAction');
const petImg = document.getElementById('petImg');
const petImgFade = document.getElementById('petImgFade');

const SKIN_FILES = {
  whale: {
    main: 'assets/pet_whale.webp',
    blink: 'assets/pet_whale_blink.webp',
    idle2: 'assets/pet_whale_idle2.webp',
    idle3: 'assets/pet_whale_idle3.webp',
    run: 'assets/pet_whale_run.webp',
    edgeLeft: 'assets/pet_whale_edge_left.webp',
    edgeRight: 'assets/pet_whale_edge_right.webp',
    peekLeft: 'assets/pet_whale_peek_left.webp',
    peekRight: 'assets/pet_whale_peek_right.webp',
  },
  gpt: {
    main: 'assets/pet_gpt.webp',
    blink: 'assets/pet_gpt_blink.webp',
    idle2: 'assets/pet_gpt_idle2.webp',
    idle3: 'assets/pet_gpt_idle3.webp',
    run: 'assets/pet_gpt_run.webp',
    edgeLeft: 'assets/pet_gpt_edge_left.webp',
    edgeRight: 'assets/pet_gpt_edge_right.webp',
    peekLeft: 'assets/pet_gpt_peek_left.webp',
    peekRight: 'assets/pet_gpt_peek_right.webp',
  },
  claude: {
    main: 'assets/pet_claude.webp',
    blink: 'assets/pet_claude_blink.webp',
    idle2: 'assets/pet_claude_idle2.webp',
    idle3: 'assets/pet_claude_idle3.webp',
    run: 'assets/pet_claude_run.webp',
    edgeLeft: 'assets/pet_claude_edge_left.webp',
    edgeRight: 'assets/pet_claude_edge_right.webp',
    peekLeft: 'assets/pet_claude_peek_left.webp',
    peekRight: 'assets/pet_claude_peek_right.webp',
  },
  gemini: {
    main: 'assets/pet_gemini.webp',
    blink: '',
    idle2: 'assets/pet_gemini_idle2.webp',
    idle3: 'assets/pet_gemini_idle3.webp',
    run: 'assets/pet_gemini_run.webp',
    edgeLeft: 'assets/pet_gemini_edge_left.webp',
    edgeRight: 'assets/pet_gemini_edge_right.webp',
    peekLeft: 'assets/pet_gemini_peek_left.webp',
    peekRight: 'assets/pet_gemini_peek_right.webp',
  },
  grok: {
    main: 'assets/pet_grok.webp',
    blink: 'assets/pet_grok_blink.webp',
    idle2: 'assets/pet_grok_idle2.webp',
    idle3: 'assets/pet_grok_idle3.webp',
    run: 'assets/pet_grok_run.webp',
    edgeLeft: 'assets/pet_grok_edge_left.webp',
    edgeRight: 'assets/pet_grok_edge_right.webp',
    peekLeft: 'assets/pet_grok_peek_left.webp',
    peekRight: 'assets/pet_grok_peek_right.webp',
  },
};

const ACTIONS = ['bounce', 'sway', 'tilt', 'squash', 'peek', 'wave', 'stretch', 'nod', 'shake', 'lean', 'jump', 'look', 'crouch', 'wiggle'];

let payload = {
  state: null,
  bubble: { lines: ['正在读取积分…'], expiring: [], mood: 'normal' },
  settings: {},
};
let currentSkin = '';
let soundEnabled = true;
let lastTransformSoundAt = 0; // 变身音效降噪：短时间连续切形态时不重复响

function setMood(mood) {
  document.body.dataset.mood = mood || 'normal';
}

function applySkin(skin) {
  const id = SKIN_FILES[skin] ? skin : 'whale';
  if (id === currentSkin) return;
  const hadSkin = currentSkin !== '';
  currentSkin = id;
  document.body.dataset.skin = id;
  refreshPicture();
  scheduleBlink();
  reportContentEdges();
  reportHitMask();
  if (hadSkin) playSound('skin');
}

/* ---------- 立绘姿势：站着 / 跑 / 蹲在屏幕边 / 探头 ---------- */
let pose = 'stand';
let poseSide = '';
let displayedSrc = '';
let fadeTimer = null;
// 待机时在三套站姿之间换着站，不要一直僵着一个样
const IDLE_VARIANTS = ['main', 'idle2', 'idle3'];
let idleVariant = 0;

function posePicture() {
  const files = SKIN_FILES[currentSkin] || SKIN_FILES.whale;
  if (!files) return '';
  if (pose === 'edge' || pose === 'peek') {
    const key = pose === 'peek'
      ? (poseSide === 'left' ? 'peekLeft' : 'peekRight')
      : (poseSide === 'left' ? 'edgeLeft' : 'edgeRight');
    return files[key] || files.main;
  }
  if (pose === 'run') return files.run || files.main;
  const variant = IDLE_VARIANTS[idleVariant] || 'main';
  return files[variant] || files.main;
}

/** 换立绘：新图直接换在底层，旧图压在上面淡出，看起来像慢慢变形 */
function setPicture(src, instant) {
  if (!src || src === displayedSrc) return;
  if (!displayedSrc || instant) {
    displayedSrc = src;
    petImg.src = src;
    return;
  }
  const previous = displayedSrc;
  displayedSrc = src;
  petImgFade.src = previous;
  petImgFade.style.transition = 'none';
  petImgFade.style.opacity = '1';
  petImg.src = src;
  void petImgFade.offsetWidth;
  petImgFade.style.transition = 'opacity .2s ease';
  petImgFade.style.opacity = '0';
  clearTimeout(fadeTimer);
  fadeTimer = setTimeout(() => {
    petImgFade.removeAttribute('src');
  }, 240);
}

function refreshPicture(instant) {
  // 拖动中换姿势直接换图，不做 200ms 淡入淡出，不然拖起来像重影/闪一下
  setPicture(posePicture(), instant || document.body.classList.contains('dragging'));
}

function setPose(next, side, dock) {
  pose = next || 'stand';
  poseSide = side || '';
  document.body.dataset.pose = pose;
  document.body.dataset.side = poseSide;
  document.body.dataset.dock = dock || '';
  document.body.style.setProperty('--look-x', '0px');
  refreshPicture();
  reportContentEdges();
  reportHitMask();
}

/* ---------- 气泡贴住宠物头顶，顺便量出真实内容边界 ---------- */
// 立绘四周都带透明留白：气泡要贴头顶，蹲边缘时窗口要按真实内容算位置
const imageMetrics = {};

function measureImage(src) {
  if (imageMetrics[src]) return Promise.resolve(imageMetrics[src]);
  return new Promise((resolve) => {
    const img = new Image();
    const fallback = () => {
      imageMetrics[src] = { w: 1, h: 1, topRow: 0, bottomRow: 0, leftCol: 0, rightCol: 0 };
      resolve(imageMetrics[src]);
    };
    img.onload = () => {
      try {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0);
        const data = ctx.getImageData(0, 0, w, h).data;
        const solid = (x, y) => data[(y * w + x) * 4 + 3] > 32;

        let topRow = 0;
        for (let y = 0; y < h; y++) {
          let hit = false;
          for (let x = 0; x < w; x += 2) {
            if (solid(x, y)) { topRow = y; hit = true; break; }
          }
          if (hit) break;
        }
        let bottomRow = h - 1;
        for (let y = h - 1; y >= 0; y--) {
          let hit = false;
          for (let x = 0; x < w; x += 2) {
            if (solid(x, y)) { bottomRow = y; hit = true; break; }
          }
          if (hit) break;
        }
        let leftCol = 0;
        for (let x = 0; x < w; x++) {
          let hit = false;
          for (let y = 0; y < h; y += 2) {
            if (solid(x, y)) { leftCol = x; hit = true; break; }
          }
          if (hit) break;
        }
        let rightCol = w - 1;
        for (let x = w - 1; x >= 0; x--) {
          let hit = false;
          for (let y = 0; y < h; y += 2) {
            if (solid(x, y)) { rightCol = x; hit = true; break; }
          }
          if (hit) break;
        }

        imageMetrics[src] = { w, h, topRow, bottomRow, leftCol, rightCol };
        resolve(imageMetrics[src]);
      } catch {
        fallback();
      }
    };
    img.onerror = fallback;
    img.src = src;
  });
}

/** 把当前立绘的内容边界（相对窗口的像素坐标）报给主进程 */
async function reportContentEdges() {
  if (!displayedSrc) return;
  const metric = await measureImage(displayedSrc);
  const rect = petImg.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  // 图片是 object-fit: contain，先还原内容实际画在哪
  const scale = Math.min(rect.width / metric.w, rect.height / metric.h);
  const drawW = metric.w * scale;
  const drawH = metric.h * scale;
  const offsetX = rect.left + (rect.width - drawW) / 2;
  const offsetY = rect.top + (rect.height - drawH) / 2;
  window.petAPI.reportEdges({
    left: offsetX + metric.leftCol * scale,
    right: offsetX + (metric.rightCol + 1) * scale,
    bottom: offsetY + (metric.bottomRow + 1) * scale,
    top: offsetY + metric.topRow * scale,
  });
}

/* ---------- 上报可点击区域：只有画面本身吃鼠标，其余穿透 ---------- */
let maskSeq = 0;
let lastMaskKey = '';

async function reportHitMask() {
  if (!displayedSrc) return;
  // 眨眼帧轮廓和站姿一样，不用重算
  if (displayedSrc.includes('_blink')) return;
  const seq = (maskSeq += 1);
  const width = window.innerWidth;
  const height = window.innerHeight;
  const key = `${displayedSrc}|${width}x${height}`;
  if (key === lastMaskKey) return;
  const metric = await measureImage(displayedSrc);
  const rect = petImg.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const img = new Image();
  img.src = displayedSrc;
  try {
    await img.decode();
  } catch {
    return;
  }
  if (seq !== maskSeq) return;
  const cols = 40;
  const rows = Math.max(8, Math.round((cols * height) / width));
  const canvas = document.createElement('canvas');
  canvas.width = cols;
  canvas.height = rows;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const scale = Math.min(rect.width / metric.w, rect.height / metric.h);
  const dw = metric.w * scale;
  const dh = metric.h * scale;
  const dx = rect.left + (rect.width - dw) / 2;
  const dy = rect.top + (rect.height - dh) / 2;
  ctx.drawImage(img, (dx / width) * cols, (dy / height) * rows, (dw / width) * cols, (dh / height) * rows);
  let cells = '';
  try {
    const data = ctx.getImageData(0, 0, cols, rows).data;
    for (let i = 0; i < cols * rows; i += 1) {
      cells += data[i * 4 + 3] > 24 ? '1' : '0';
    }
  } catch {
    return;
  }
  lastMaskKey = key;
  window.petAPI.reportHitMask({ cols, rows, cells });
}

let blinkTimer = null;

function scheduleBlink() {
  clearTimeout(blinkTimer);
  const files = SKIN_FILES[currentSkin];
  if (!files || !files.blink) return;
  blinkTimer = setTimeout(() => {
    // 只有第一种站姿有眨眼帧，其他姿势不眨
    if (pose !== 'stand' || idleVariant !== 0) {
      scheduleBlink();
      return;
    }
    setPicture(files.blink, true);
    setTimeout(() => {
      setPicture(posePicture(), true);
      scheduleBlink();
    }, 130);
  }, 2800 + Math.random() * 4200);
}

function applyState(next) {
  payload = next || payload;
  const settings = payload.settings || {};
  soundEnabled = settings.sound !== false;
  applySkin(settings.skin);
  document.body.dataset.size = settings.size || 'medium';
  document.body.dataset.mode = (payload.form && payload.form.mode) || 'trae';
  setMood(payload.bubble && payload.bubble.mood);
  reportContentEdges();
  reportHitMask();
}

petWrap.addEventListener('mouseenter', () => {
  window.petAPI.setHover(true);
  // 正按着拖的时候别被 hover 小动作抢姿势
  if (pressing) return;
  // 鼠标凑过来就抬眼看你一下
  const actionEl = document.getElementById('petAction');
  if (actionEl && !actionEl.dataset.action) {
    actionEl.dataset.action = 'look';
    setTimeout(() => {
      if (actionEl.dataset.action === 'look') delete actionEl.dataset.action;
    }, 700);
  }
});

petImg.addEventListener('load', () => {
  reportContentEdges();
  reportHitMask();
});

petWrap.addEventListener('mouseleave', () => {
  window.petAPI.setHover(false);
  document.body.style.setProperty('--look-x', '0px');
});

window.petAPI.onState(applyState);

window.petAPI.onPose((payload) => {
  const next = payload && payload.pose;
  setPose(next, payload && payload.side, payload && payload.dock);
});

document.getElementById('btnSkin').addEventListener('click', () => {
  window.petAPI.cycleSkin();
});

document.getElementById('btnRefresh').addEventListener('click', () => {
  playSound('refresh');
  window.petAPI.refresh();
});

document.getElementById('btnPanel').addEventListener('click', () => {
  window.petAPI.openPanel();
});

function scheduleAction() {
  // 待机小动作放慢一点，别老是自己动
  const delay = 9000 + Math.random() * 9000;
  setTimeout(() => {
    const action = ACTIONS[Math.floor(Math.random() * ACTIONS.length)];
    petAction.dataset.action = action;
    setTimeout(() => {
      delete petAction.dataset.action;
    }, 1600);
    scheduleAction();
  }, delay);
}

function scheduleIdleVariant() {
  const delay = 7000 + Math.random() * 9000;
  setTimeout(() => {
    if (pose === 'stand') {
      let next = idleVariant;
      while (next === idleVariant) next = Math.floor(Math.random() * IDLE_VARIANTS.length);
      idleVariant = next;
      refreshPicture();
      reportContentEdges();
      reportHitMask();
      // 换姿势时顺便歪一下
      petAction.dataset.action = Math.random() < 0.5 ? 'tilt' : 'wiggle';
      setTimeout(() => {
        delete petAction.dataset.action;
      }, 1000);
    }
    scheduleIdleVariant();
  }, delay);
}

window.petAPI.getState().then(applyState).catch(() => {});
scheduleAction();
scheduleIdleVariant();

/* ---------- 变身：切换形态时闪光 + 提示，立绘还是同一个 ---------- */
let modeToastTimer = null;

function showModeToast(text) {
  let toast = document.getElementById('modeToast');
  if (!toast) {
    toast = document.createElement('div');
    toast.id = 'modeToast';
    toast.className = 'mode-toast';
    document.body.appendChild(toast);
  }
  toast.textContent = text;
  toast.classList.remove('visible');
  void toast.offsetWidth;
  toast.classList.add('visible');
  clearTimeout(modeToastTimer);
  modeToastTimer = setTimeout(() => toast.classList.remove('visible'), 2300);
}

if (window.petAPI.onTransform) {
  window.petAPI.onTransform((info) => {
    const label = (info && info.label) || '新形态';
    // 20 秒内最多响一次，避免在两个 App 之间来回切时一直叮叮响
    const now = Date.now();
    if (now - lastTransformSoundAt > 20000) {
      lastTransformSoundAt = now;
      playSound('transform');
    }
    document.body.classList.add('transforming');
    const actionEl = document.getElementById('petAction');
    if (actionEl) actionEl.dataset.action = 'jump';
    showModeToast(info && info.same ? `现在就是 ${label}` : `变身成功 · ${label}`);
    setTimeout(() => {
      if (actionEl) delete actionEl.dataset.action;
      document.body.classList.remove('transforming');
    }, 1500);
  });
}

/* ---------- 主进程让桌宠做个小反应（气泡弹出、刷新、点按等） ---------- */
if (window.petAPI.onReact) {
  window.petAPI.onReact((info) => {
    if (pressing) return;
    const action = (info && info.action) || 'look';
    if (!ACTIONS.includes(action)) return;
    const actionEl = document.getElementById('petAction');
    if (!actionEl) return;
    actionEl.dataset.action = action;
    setTimeout(() => {
      if (actionEl.dataset.action === action) delete actionEl.dataset.action;
    }, 900);
  });
}

/* ---------- 需要授权 / 需要做选择：一直提醒到你处理为止 ---------- */
if (window.petAPI.onNotice) {
  window.petAPI.onNotice((info) => {
    const kind = info && info.kind === 'approve' ? 'approve' : 'ask';
    playSound(kind === 'approve' ? 'alertApprove' : 'alertAsk');
    document.body.classList.remove('noticing');
    void document.body.offsetWidth;
    document.body.classList.add('noticing');
    const actionEl = document.getElementById('petAction');
    if (actionEl) actionEl.dataset.action = 'jump';
    showModeToast(kind === 'approve' ? 'DSH 等你授权' : 'DSH 等你选一下');
    setTimeout(() => {
      if (actionEl) delete actionEl.dataset.action;
      document.body.classList.remove('noticing');
    }, 1700);
  });
}

/* ---------- 每轮 DSH 结束：小跳一下，提示这一轮花了多少 ---------- */
if (window.petAPI.onRound) {
  window.petAPI.onRound((info) => {
    const lines = info && Array.isArray(info.lines) ? info.lines : [];
    const text = lines[0] || '本轮结束';
    if (!info || info.sound !== false) playSound('taskEnd');
    const actionEl = document.getElementById('petAction');
    if (actionEl) actionEl.dataset.action = 'bounce';
    showModeToast(text);
    setTimeout(() => {
      if (actionEl) delete actionEl.dataset.action;
    }, 1300);
  });
}

/* ---------- 今日预算 / 余额过低 / 峰谷切换：响一声 + 红一下 ---------- */
if (window.petAPI.onAlert) {
  window.petAPI.onAlert((info) => {
    const lines = info && Array.isArray(info.lines) ? info.lines : [];
    playSound((info && info.sound) || 'alertWarn');
    document.body.classList.remove('noticing');
    void document.body.offsetWidth;
    document.body.classList.add('noticing');
    const actionEl = document.getElementById('petAction');
    if (actionEl) actionEl.dataset.action = 'jump';
    showModeToast(lines[0] || '提醒');
    setTimeout(() => {
      if (actionEl) delete actionEl.dataset.action;
      document.body.classList.remove('noticing');
    }, 1900);
  });
}

/* ---------- 音效：不同动作不同声音，挑的都是软乎乎的 ---------- */
const SOUNDS = {
  // 捏/按压的声音换成 DSH 鲸鱼挂件那声「小黄鸭」，喵和风铃等仍用 Trae 的
  tapHead: [{ src: 'assets/sound/whale_press.mp3', rate: 1, volume: 0.32 }],
  tapBody: [{ src: 'assets/sound/whale_press.mp3', rate: 0.92, volume: 0.34 }],
  tapFoot: [{ src: 'assets/sound/whale_press.mp3', rate: 0.8, volume: 0.3 }],
  panel: [{ src: 'assets/sound/chime_1.mp3', rate: 1, volume: 0.22 }],
  drag: [{ src: 'assets/sound/pop_2.mp3', rate: 0.95, volume: 0.26 }],
  skin: [{ src: 'assets/sound/click_1.mp3', rate: 1, volume: 0.28 }],
  refresh: [{ src: 'assets/sound/click_2.mp3', rate: 1, volume: 0.24 }],
  cat: [{ src: 'assets/sound/cat_1.mp3', rate: 1, volume: 0.2 }],
  transform: [{ src: 'assets/sound/chime_1.mp3', rate: 1, volume: 0.13 }],
  // 需要授权 / 需要做选择：用鲸鱼挂件那两声提醒，比喵一声醒目
  alertApprove: [{ src: 'assets/sound/whale_approve.wav', rate: 1, volume: 0.5 }],
  alertAsk: [{ src: 'assets/sound/whale_ask.wav', rate: 1, volume: 0.5 }],
  // 每轮结束：鲸鱼挂件那颗经验球的声音；提醒：鲸鱼挂件的花费提示音
  taskEnd: [{ src: 'assets/sound/whale_task_end.wav', rate: 1, volume: 0.32 }],
  alertWarn: [{ src: 'assets/sound/whale_alert.wav', rate: 1, volume: 0.4 }],
};

const soundPools = {};
for (const [name, list] of Object.entries(SOUNDS)) {
  soundPools[name] = list.map((item) => {
    const audio = new Audio(item.src);
    audio.volume = item.volume;
    audio.preload = 'auto';
    audio.preservesPitch = false;
    audio.webkitPreservesPitch = false;
    audio.playbackRate = item.rate;
    return audio;
  });
}

function playSound(name) {
  if (!soundEnabled) return;
  const pool = soundPools[name];
  if (!pool || !pool.length) return;
  const audio = pool[Math.floor(Math.random() * pool.length)];
  try {
    audio.currentTime = 0;
    const p = audio.play();
    if (p && p.catch) p.catch(() => {});
  } catch {
    // 播放失败就算了
  }
}

let pressing = false;
let pressX = 0;
let pressY = 0;
let pressStartX = 0;
let pressStartY = 0;
let movedDistance = 0;
let dragSoundPlayed = false;
// 拖动消息按帧合并：一帧最多发一次，避免一次次 IPC 把主进程淹了
let dragRaf = 0;
let dragLatest = null;
function queueDragMove(dx, dy) {
  dragLatest = { dx, dy };
  if (dragRaf) return;
  dragRaf = requestAnimationFrame(() => {
    dragRaf = 0;
    const d = dragLatest;
    dragLatest = null;
    if (d && window.petAPI.dragMove) window.petAPI.dragMove(d.dx, d.dy);
  });
}

petWrap.addEventListener('pointerdown', (event) => {
  if (event.button !== 0) return;
  pressing = true;
  movedDistance = 0;
  dragSoundPlayed = false;
  pressX = event.screenX;
  pressY = event.screenY;
  pressStartX = event.screenX;
  pressStartY = event.screenY;
  // 开始拖就停掉正在播的小动作，不然拖起来一扭一扭的看着奇怪
  if (petAction.dataset.action) delete petAction.dataset.action;
  // 抓住指针：就算鼠标甩出窗口，松手也能收到，不会卡在“正在拖”状态
  try {
    petWrap.setPointerCapture(event.pointerId);
  } catch {
    // 个别环境不支持就算了
  }
  window.petAPI.dragStart();
});

window.addEventListener('pointermove', (event) => {
  if (!pressing) return;
  const dx = event.screenX - pressX;
  const dy = event.screenY - pressY;
  if (!dx && !dy) return;
  movedDistance += Math.abs(dx) + Math.abs(dy);
  pressX = event.screenX;
  pressY = event.screenY;
  // 手抖、轻点不算拖动，别把躲打字的动作打断
  if (movedDistance < 8) return;
  if (!dragSoundPlayed) {
    dragSoundPlayed = true;
    playSound('drag');
  }
  // 发「相对按下点的总位移」，主进程用 起始位置+总位移 放置：
  // 以前每帧发增量、主进程四舍五入，高分屏上每帧丢零点几像素，越拖越不跟手；
  // 现在按帧合并，一帧最多一条消息，拖起来更稳
  document.body.classList.add('dragging');
  queueDragMove(event.screenX - pressStartX, event.screenY - pressStartY);
});

/* ---------- 点击互动：不同反应、双击开面板、眼神跟着鼠标 ---------- */
const TAP_REACTIONS = ['bounce', 'tilt', 'jump', 'shake', 'crouch'];
let tapIndex = 0;
let tapTimes = [];

function handleTap(clientY) {
  const now = Date.now();
  tapTimes = tapTimes.filter((t) => now - t < 1600);
  tapTimes.push(now);
  if (tapTimes.length >= 3) {
    // 连戳三下，喵一声
    tapTimes = [];
    playSound('cat');
    return;
  }
  // 点脑袋、点身子、点脚，声音不一样
  const rect = petImg.getBoundingClientRect();
  let zone = 'tapBody';
  if (rect.height > 0) {
    const ratio = (clientY - rect.top) / rect.height;
    if (ratio < 0.38) zone = 'tapHead';
    else if (ratio > 0.72) zone = 'tapFoot';
  }
  playSound(zone);
}

function reactToTap() {
  const action = TAP_REACTIONS[tapIndex % TAP_REACTIONS.length];
  tapIndex += 1;
  petAction.dataset.action = action;
  setTimeout(() => {
    delete petAction.dataset.action;
  }, 1200);
}

petWrap.addEventListener('mousemove', (event) => {
  if (pressing) return;
  if (pose !== 'stand') {
    document.body.style.setProperty('--look-x', '0px');
    return;
  }
  const rect = petWrap.getBoundingClientRect();
  if (!rect.width) return;
  const ratio = Math.max(-1, Math.min(1, (event.clientX - rect.left - rect.width / 2) / (rect.width / 2)));
  document.body.style.setProperty('--look-x', `${(ratio * 6).toFixed(1)}px`);
});

petWrap.addEventListener('contextmenu', (event) => {
  event.preventDefault();
  playSound('panel');
  window.petAPI.contextMenu();
});

function finishPress(event, cancelled) {
  if (!pressing) return;
  pressing = false;
  document.body.classList.remove('dragging');
  // 松手前把最后一帧没发出去的位移补上，不然窗口会差几像素
  if (dragRaf) {
    cancelAnimationFrame(dragRaf);
    dragRaf = 0;
  }
  if (dragLatest && window.petAPI.dragMove) {
    const d = dragLatest;
    dragLatest = null;
    window.petAPI.dragMove(d.dx, d.dy);
  }
  try {
    petWrap.releasePointerCapture(event.pointerId);
  } catch {
    // 指针已经不在捕获状态
  }
  window.petAPI.dragEnd();
  if (!cancelled && movedDistance < 8) {
    handleTap(event.clientY);
    reactToTap();
    // 点一下就冒个泡，平时气泡不常驻
    if (window.petAPI.tap) window.petAPI.tap();
  }
}

window.addEventListener('pointerup', (event) => finishPress(event, false));
window.addEventListener('pointercancel', (event) => finishPress(event, true));
// 捕获意外丢失时也要收尾，不然会一直以为还在拖
petWrap.addEventListener('lostpointercapture', () => {
  if (!pressing) return;
  // 让紧跟着的 pointerup 先处理点击，再兜底收尾
  setTimeout(() => {
    if (!pressing) return;
    pressing = false;
    window.petAPI.dragEnd();
  }, 0);
});
