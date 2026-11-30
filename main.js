'use strict';
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, powerMonitor } = require('electron');
const path = require('path');
const { createStore } = require('./src/core/store');
const { createRegistry } = require('./src/core/plugins');
const creditsPlugin = require('./src/plugins/credits');
const { findCurrentProject, createProjectUsage } = require('./src/core/project');
const { startTraeWatcher, stopTraeWatcher } = require('./src/core/traeWatch');
const { nextVisibility } = require('./src/core/follow');
const { readTraeAuth, readCurrentSessionId } = require('./src/core/auth');
const { createTypingWatcher } = require('./src/core/typing');

// 这台机器上 Electron 的渲染沙箱会让渲染进程崩溃，桌宠只加载本地页面，关掉沙箱
app.commandLine.appendSwitch('no-sandbox');

// 小工具别弹那个吓人的错误框，出了问题记日志继续跑
process.on('uncaughtException', (err) => {
  console.error('[pet] 未捕获异常', err && err.stack ? err.stack : err);
});

const DATA_DIR = path.join(__dirname, 'data');
const store = createStore(DATA_DIR);
const projectUsage = createProjectUsage(path.join(DATA_DIR, 'usage.json'));
let settings = store.getSettings();

// 老版本的皮肤换成现在的四套
if (settings.skin === 'fish') {
  settings = store.setSettings({ skin: 'whale' });
}
if (settings.skin === 'girl' || settings.skin === 'twin') {
  settings = store.setSettings({ skin: 'whale' });
}

const SKINS = [
  { id: 'whale', name: 'DeepSeek 鲸鱼娘' },
  { id: 'gpt', name: 'GPT 龙娘' },
  { id: 'claude', name: 'Claude 大小姐' },
  { id: 'gemini', name: 'Gemini 猫娘' },
  { id: 'grok', name: 'Grok 小恶魔' },
];

const WINDOW_WIDTH = 264;
const WINDOW_HEIGHTS = { small: 400, medium: 450, large: 500 };
const BUBBLE_WIDTH = 200;
const BUBBLE_HEIGHT = 210;

function windowHeight() {
  return WINDOW_HEIGHTS[settings.size] || WINDOW_HEIGHTS.medium;
}

let petWin = null;
let panelWin = null;
let bubbleWin = null;
let tray = null;
let refreshTimer = null;
let refreshOneShot = null;
let heartbeatTimer = null;
let lastRenderReloadAt = 0;
let watchingTrae = false;
let lastTraeVisible = null;
let refreshing = false;
let userHidden = false;
let lastSessionId = '';
let greeted = false;

// 气泡小窗：常驻时贴宠物头顶，临时提醒才在鼠标旁冒一下
let bubbleHover = false;
let bubbleTempUntil = 0;
let bubbleTempTimer = null;
let bubbleAnchor = 'head';
let bubbleContentH = 170;

// 躲打字：高频输入时跑到屏幕边上蹲着
let typingWatcher = null;
let typingTimer = null;
let dodge = null;        // { side, origin, peeked, peekTimer }
let cling = null;        // 手动拖到墙边后扒着屏幕 { side, peeked, peekTimer }
let autoMoving = false;  // 自动移动窗口期间不记位置
let autoMoveTimer = null;
let petPose = { pose: 'stand', side: '' };
let dodgeCooldownUntil = 0;
let contentEdges = null;  // 立绘真实内容在窗口里的左右下边界（渲染层上报）
let dragging = false;     // 用户正在拖着宠物，自动动作全部让路
let bubbleFollowTimer = null;
let visibilityTimer = null;
let panelWasOpen = false; // 桌宠收起来前详情面板是不是开着
let hitMask = null;       // 立绘可点击区域的网格（渲染层上报）
let hitTimer = null;
let ignoringMouse = true;
let dockedTop = false;    // 宠物是不是贴在屏幕顶上

let state = { ok: false, reason: 'init', message: '正在读取积分…' };
let bubble = { lines: ['正在读取积分…'], mood: 'normal' };

const registry = createRegistry();
registry.register(creditsPlugin);

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (petWin && !petWin.isDestroyed()) {
      petWin.show();
      userHidden = false;
      showCompanionWindows();
    }
  });
  app.whenReady().then(() => {
    try {
      start();
    } catch (e) {
      console.error('[pet] 启动失败', e && e.stack ? e.stack : e);
    }
  });
}

function start() {
  createPetWindow();
  createBubbleWindow();
  createTray();
  scheduleRefresh(0);
  startHeartbeat();
  startWatchingTrae();
  startTypingWatch();
  startVisibilityGuard();
  startHitTest();
  applyAutoStart();
}

function applyAutoStart() {
  try {
    app.setLoginItemSettings({
      openAtLogin: settings.autoStart === true,
      path: process.execPath,
      args: [__dirname],
    });
  } catch {
    // 写注册表失败不影响运行
  }
}

function defaultPosition() {
  const area = screen.getPrimaryDisplay().workArea;
  const height = windowHeight();
  return {
    x: area.x + area.width - WINDOW_WIDTH - 32,
    y: area.y + area.height - height - 16,
  };
}

function resetPosition() {
  if (!petWin || petWin.isDestroyed()) return;
  abortDodge(false);
  const pos = defaultPosition();
  petWin.setPosition(pos.x, pos.y);
}

/* ---------- 躲打字 ---------- */

/** 告诉渲染层换姿势：stand 站着 / run 跑 / edge 蹲边缘 / peek 探头 */
function setPetPose(pose, side) {
  petPose = { pose, side: side || '' };
  if (petWin && !petWin.isDestroyed()) {
    petWin.webContents.send('pet:pose', { ...petPose, dock: dockedTop ? 'top' : '' });
  }
}

/** 贴着屏幕顶的时候换个姿势，像挂在上面往下探头 */
function updateDockState() {
  if (!petWin || petWin.isDestroyed()) return;
  const bounds = petWin.getBounds();
  const area = screen.getDisplayMatching(bounds).workArea;
  const top = contentEdges && Number.isFinite(contentEdges.top) ? contentEdges.top : 0;
  const docked = bounds.y + top <= area.y + 8;
  if (docked === dockedTop) return;
  dockedTop = docked;
  petWin.webContents.send('pet:pose', { ...petPose, dock: docked ? 'top' : '' });
}

/** 平滑地把窗口挪过去；距离越远跑得越久 */
function animateMoveTo(targetX, targetY, duration, done) {
  if (!petWin || petWin.isDestroyed()) return;
  clearTimeout(autoMoveTimer);
  const startX = petWin.getBounds().x;
  const startY = petWin.getBounds().y;
  const distance = Math.hypot(targetX - startX, targetY - startY);
  const runMs = duration || Math.min(880, Math.max(300, distance * 0.55));
  const startedAt = Date.now();
  autoMoving = true;
  const step = () => {
    if (!petWin || petWin.isDestroyed()) {
      autoMoving = false;
      return;
    }
    const t = Math.min(1, (Date.now() - startedAt) / runMs);
    // 起步慢慢加速、快到位置时收住，不硬拐弯
    const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
    petWin.setPosition(
      Math.round(startX + (targetX - startX) * eased),
      Math.round(startY + (targetY - startY) * eased),
    );
    if (t < 1) {
      autoMoveTimer = setTimeout(step, 16);
    } else {
      autoMoveTimer = null;
      autoMoving = false;
      if (done) done();
    }
  };
  step();
}

/** 贴边位置：只往左右躲，高度保持原地，不会突然跳到屏幕底下去 */
function edgeTarget(side, bounds) {
  const area = screen.getDisplayMatching(bounds).workArea;
  return {
    x: side === 'right'
      ? area.x + area.width - bounds.width + 6
      : area.x - 6,
    y: bounds.y,
  };
}

function toEdge() {
  if (dodge || cling || autoMoving || dragging) return;
  if (Date.now() < dodgeCooldownUntil) return;
  if (!petWin || petWin.isDestroyed()) return;
  const bounds = petWin.getBounds();
  // 鼠标正压在宠物身上时多半是在拖它或点它，别自作主张跑开
  const cursor = screen.getCursorScreenPoint();
  if (cursor.x >= bounds.x && cursor.x <= bounds.x + bounds.width
    && cursor.y >= bounds.y && cursor.y <= bounds.y + bounds.height) {
    return;
  }
  const area = screen.getDisplayMatching(bounds).workArea;
  const side = bounds.x + bounds.width / 2 < area.x + area.width / 2 ? 'left' : 'right';
  const target = edgeTarget(side, bounds);
  // 本来就在屏幕边上，就别一遍遍折腾姿势了，看着像抽搐
  if (Math.abs(target.x - bounds.x) < 60) return;

  dodge = { side, origin: { x: bounds.x, y: bounds.y }, peeked: false, peekTimer: null };
  setPetPose('run', side);
  animateMoveTo(target.x, target.y, 0, () => {
    if (!dodge) return;
    setPetPose('edge', side);
    // 蹲着的时候隔几秒探一下头
    dodge.peekTimer = setInterval(() => {
      if (!dodge || !petWin || petWin.isDestroyed()) return;
      dodge.peeked = !dodge.peeked;
      setPetPose(dodge.peeked ? 'peek' : 'edge', dodge.side);
    }, 3600);
  });
}

/** 不躲了，跑回原来的位置 */
function endDodge() {
  if (!dodge) return;
  const { origin, side } = dodge;
  clearInterval(dodge.peekTimer);
  dodge = null;
  dodgeCooldownUntil = Date.now() + 12000;
  setPetPose('run', side);
  animateMoveTo(origin.x, origin.y, 460, () => setPetPose('stand', ''));
}

/** 直接中断躲藏；restore 为真时立刻把窗口放回原位 */
function abortDodge(restore) {
  if (!dodge) return;
  const { origin } = dodge;
  clearInterval(dodge.peekTimer);
  dodge = null;
  dodgeCooldownUntil = Date.now() + 12000;
  clearTimeout(autoMoveTimer);
  autoMoveTimer = null;
  autoMoving = false;
  setPetPose('stand', '');
  if (restore && petWin && !petWin.isDestroyed()) {
    petWin.setPosition(origin.x, origin.y);
  }
}

/** 清掉手动贴墙状态，回到站立 */
function clearCling() {
  if (!cling) return;
  clearInterval(cling.peekTimer);
  cling = null;
  setPetPose('stand', '');
}

/** 松手时如果贴着屏幕左右边，就吸进去并摆出扒墙姿势 */
function clingToNearestEdge() {
  if (!petWin || petWin.isDestroyed()) return false;
  const bounds = petWin.getBounds();
  const screenBounds = screen.getDisplayMatching(bounds).bounds;
  const left = contentEdges ? Number(contentEdges.left) : 0;
  const right = contentEdges && Number.isFinite(contentEdges.right) ? Number(contentEdges.right) : bounds.width;
  const petLeft = bounds.x + left;
  const petRight = bounds.x + right;
  const distLeft = petLeft - screenBounds.x;
  const distRight = screenBounds.x + screenBounds.width - petRight;
  const THRESHOLD = 50;
  let side = '';
  if (distLeft <= THRESHOLD && distLeft <= distRight) side = 'left';
  else if (distRight <= THRESHOLD) side = 'right';
  if (!side) return false;

  // 先按窗口贴边兜底，保证立绘一定在屏幕内看得见
  petWin.setPosition(
    side === 'right' ? screenBounds.x + screenBounds.width - bounds.width : screenBounds.x,
    bounds.y,
  );
  setPetPose('edge', side);
  if (cling) clearInterval(cling.peekTimer);
  cling = { side, peeked: false, peekTimer: null, adjusted: false };
  // 扒着的时候隔几秒探一下头
  cling.peekTimer = setInterval(() => {
    if (!cling || !petWin || petWin.isDestroyed()) return;
    cling.peeked = !cling.peeked;
    setPetPose(cling.peeked ? 'peek' : 'edge', cling.side);
  }, 3600);
  return true;
}

/** 偶尔检查一下窗口是不是被折腾到屏幕外了，是的话拉回右下角 */
/** 只让立绘本身接收鼠标：鼠标落在画面外就全穿透，不挡旁边的图标 */
function setIgnoreMouse(ignore) {
  if (ignore === ignoringMouse) return;
  ignoringMouse = ignore;
  if (process.env.PET_DEBUG === '1') console.error(`[hit] ignore=${ignore}`);
  if (petWin && !petWin.isDestroyed()) petWin.setIgnoreMouseEvents(ignore);
}

function hitTestSolid(cursorX, cursorY) {
  if (!petWin || petWin.isDestroyed()) return true;
  const b = petWin.getBounds();
  // 蹲在屏幕边时立绘很窄，把靠边那半区都算能点，中间再放宽一点好抓
  if (petPose.pose === 'edge' || petPose.pose === 'peek') {
    const localX = cursorX - b.x;
    const half = b.width / 2;
    if (petPose.side === 'right') return localX >= half - 30;
    if (petPose.side === 'left') return localX <= half + 30;
  }
  if (!hitMask || !hitMask.cols) return true;
  const gx = Math.min(hitMask.cols - 1, Math.max(0, Math.floor((cursorX - b.x) / b.width * hitMask.cols)));
  const gy = Math.min(hitMask.rows - 1, Math.max(0, Math.floor((cursorY - b.y) / b.height * hitMask.rows)));
  // 周围两格也算，边缘好点一点
  for (let oy = -2; oy <= 2; oy += 1) {
    for (let ox = -2; ox <= 2; ox += 1) {
      const nx = gx + ox;
      const ny = gy + oy;
      if (nx < 0 || ny < 0 || nx >= hitMask.cols || ny >= hitMask.rows) continue;
      if (hitMask.cells[ny * hitMask.cols + nx] === '1') return true;
    }
  }
  return false;
}

function startHitTest() {
  if (hitTimer) clearInterval(hitTimer);
  let tick = 0;
  hitTimer = setInterval(() => {
    if (!petWin || petWin.isDestroyed() || !petWin.isVisible()) {
      setIgnoreMouse(true);
      return;
    }
    // 拖动的时候整个窗口都要能收事件
    if (dragging) {
      setIgnoreMouse(false);
      return;
    }
    const cursor = screen.getCursorScreenPoint();
    const b = petWin.getBounds();
    const inside = cursor.x >= b.x && cursor.x < b.x + b.width
      && cursor.y >= b.y && cursor.y < b.y + b.height;
    const solid = inside && hitTestSolid(cursor.x, cursor.y);
    if (inside && process.env.PET_DEBUG === '1' && (tick += 1) % 20 === 0) {
      console.error(`[hit] cursor=${cursor.x},${cursor.y} bounds=${b.x},${b.y},${b.width},${b.height} solid=${solid} pose=${petPose.pose} mask=${hitMask ? hitMask.cols + 'x' + hitMask.rows : 'none'}`);
    }
    setIgnoreMouse(!solid);
  }, 30);
}

function startVisibilityGuard() {
  if (visibilityTimer) clearInterval(visibilityTimer);
  visibilityTimer = setInterval(() => {
    if (!petWin || petWin.isDestroyed() || !petWin.isVisible()) return;
    if (dragging || autoMoving) return;
    const b = petWin.getBounds();
    const area = screen.getDisplayMatching(b).workArea;
    const visible = b.x + b.width > area.x && b.x < area.x + area.width
      && b.y + b.height > area.y && b.y < area.y + area.height;
    if (!visible) resetPosition();
  }, 3000);
}

function startTypingWatch() {
  if (typingTimer) clearInterval(typingTimer);
  typingWatcher = createTypingWatcher();
  typingTimer = setInterval(() => {
    if (!petWin || petWin.isDestroyed()) return;
    if (dragging) return;
    const busy = typingWatcher.feed(powerMonitor.getSystemIdleTime(), Date.now());
    if (settings.dodgeTyping !== true) {
      if (dodge) abortDodge(true);
      return;
    }
    if (busy && !dodge) {
      if (petWin.isVisible() && !userHidden && !autoMoving) toEdge();
    } else if (!busy && dodge) {
      endDodge();
    }
  }, typingWatcher.sampleMs);
}

function createPetWindow() {
  const saved = settings.position && Number.isFinite(settings.position.x) ? settings.position : null;
  const raw = saved || defaultPosition();
  const height = windowHeight();
  // 保证窗口不会跑到屏幕外（换过窗口高度后尤其要注意）
  // 纵向允许往上探出，这样贴在屏幕顶的位置重启后还能记住
  const area = screen.getDisplayMatching({ x: raw.x, y: raw.y, width: WINDOW_WIDTH, height }).workArea;
  const pos = {
    x: Math.round(Math.min(Math.max(raw.x, area.x), area.x + area.width - WINDOW_WIDTH)),
    y: Math.round(Math.min(
      Math.max(raw.y, area.y - Math.round(height * 0.55)),
      area.y + area.height - height,
    )),
  };
  petWin = new BrowserWindow({
    width: WINDOW_WIDTH,
    height: height,
    x: pos.x,
    y: pos.y,
    transparent: true,
    backgroundColor: '#00000000',
    frame: false,
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  petWin.setAlwaysOnTop(true);
  // 默认让鼠标穿透，只有落在宠物身上时才接管（避免挡住旁边的图标）
  petWin.setIgnoreMouseEvents(true);
  petWin.loadFile(path.join(__dirname, 'src/renderer/pet.html'));
  petWin.webContents.on('did-fail-load', (_e, code, desc, url) => {
    console.error('[pet] 页面加载失败', code, desc, url);
  });
  petWin.webContents.on('did-finish-load', () => {
    // 页面重载后旧的手势状态不再有效
    dragging = false;
    if (petWin && !petWin.isDestroyed()) {
      petWin.webContents.send('pet:pose', { ...petPose, dock: dockedTop ? 'top' : '' });
    }
  });
  petWin.webContents.on('render-process-gone', (_e, details) => {
    console.error('[pet] 渲染进程退出', JSON.stringify(details));
    // 页面崩了收不到松手，先把拖动状态解开，再试着把页面拉回来
    dragging = false;
    if (!petWin || petWin.isDestroyed()) return;
    const now = Date.now();
    if (now - lastRenderReloadAt < 10000) return; // 连续崩溃时不反复重载
    lastRenderReloadAt = now;
    setTimeout(() => {
      if (petWin && !petWin.isDestroyed()) petWin.reload();
    }, 800);
  });

  let moveTimer = null;
  // 有的系统操作（比如 Win+方向键贴靠）会改动无边框窗口的大小，强行拉回来
  petWin.on('resize', () => {
    if (!petWin || petWin.isDestroyed()) return;
    const b = petWin.getBounds();
    const h = windowHeight();
    if (b.width !== WINDOW_WIDTH || b.height !== h) {
      petWin.setBounds({ x: b.x, y: b.y, width: WINDOW_WIDTH, height: h });
    }
  });
  petWin.on('moved', () => {
    scheduleBubbleFollow();
    updateDockState();
    if (autoMoving) return;
    clearTimeout(moveTimer);
    moveTimer = setTimeout(() => {
      if (!petWin || petWin.isDestroyed()) return;
      const [x, y] = petWin.getPosition();
      settings = store.setSettings({ position: { x, y } });
    }, 400);
  });
  petWin.on('closed', () => {
    petWin = null;
    app.quit();
  });
}

/* ---------- 跟随鼠标的气泡窗口 ---------- */

function createBubbleWindow() {
  bubbleWin = new BrowserWindow({
    width: BUBBLE_WIDTH,
    height: BUBBLE_HEIGHT,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    movable: false,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    hasShadow: false,
    show: false,
    focusable: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  // 气泡要压在所有普通窗口上面，用最高层级
  bubbleWin.setAlwaysOnTop(true, 'screen-saver');
  // 气泡只是看的，不让它挡住鼠标点击
  bubbleWin.setIgnoreMouseEvents(true);
  bubbleWin.loadFile(path.join(__dirname, 'src/renderer/bubble.html'));
  bubbleWin.webContents.on('did-finish-load', () => {
    sendState();
    syncBubble();
  });
  // 系统（贴靠布局、缩放切换等）会偷偷把无边框窗口撑大，宽度必须摁住
  bubbleWin.on('resize', () => {
    if (!bubbleWin || bubbleWin.isDestroyed()) return;
    const b = bubbleWin.getBounds();
    if (b.width === BUBBLE_WIDTH) return;
    bubbleWin.setBounds({ x: b.x, y: b.y, width: BUBBLE_WIDTH, height: b.height });
  });
  bubbleWin.on('closed', () => {
    bubbleWin = null;
  });
}

/** 鼠标旁：临时提醒时用，冒一下就不动 */
function placeBubbleAtCursor() {
  if (!bubbleWin || bubbleWin.isDestroyed()) return;
  const cursor = screen.getCursorScreenPoint();
  const area = screen.getDisplayNearestPoint(cursor).workArea;
  let x = cursor.x + 18;
  let y = cursor.y + 24;
  if (x + BUBBLE_WIDTH > area.x + area.width) x = cursor.x - BUBBLE_WIDTH - 18;
  if (y + bubbleContentH > area.y + area.height) y = cursor.y - bubbleContentH - 14;
  x = Math.max(area.x, x);
  y = Math.max(area.y, y);
  bubbleWin.setPosition(Math.round(x), Math.round(y));
}

/** 宠物头顶：常驻和悬停时用；头顶放不下就放到脚下面 */
function placeBubbleAtHead() {
  if (!bubbleWin || bubbleWin.isDestroyed() || !petWin || petWin.isDestroyed()) return;
  const bounds = petWin.getBounds();
  const top = contentEdges ? contentEdges.top : 150;
  const bottom = contentEdges ? contentEdges.bottom : bounds.height - 8;
  const area = screen.getDisplayMatching(bounds).workArea;
  // 气泡比宠物宽，贴边时不能让它一半跑到屏幕外
  const rawX = Math.round(bounds.x + (bounds.width - BUBBLE_WIDTH) / 2);
  const minX = area.x + 4;
  const maxX = Math.max(minX, area.x + area.width - BUBBLE_WIDTH - 4);
  const x = Math.min(Math.max(rawX, minX), maxX);
  let y = Math.round(bounds.y + top - bubbleContentH - 6);
  if (y < area.y + 4) {
    // 贴屏幕顶了，气泡挪到脚下面
    y = Math.round(bounds.y + bottom + 6);
    y = Math.min(y, area.y + area.height - bubbleContentH - 4);
  }
  bubbleWin.setPosition(x, Math.max(area.y, y));
}

function applyBubblePosition() {
  if (bubbleAnchor === 'cursor') placeBubbleAtCursor();
  else placeBubbleAtHead();
}

function bubbleShouldShow() {
  // 桌宠都收起来了，气泡不能自己再冒出来
  if (!petWin || petWin.isDestroyed() || !petWin.isVisible()) return false;
  return settings.bubbleAlways === true || bubbleHover || Date.now() < bubbleTempUntil;
}

function syncBubble(anchor) {
  if (anchor) bubbleAnchor = anchor;
  if (settings.bubbleAlways === true) bubbleAnchor = 'head';
  if (!bubbleWin || bubbleWin.isDestroyed()) return;
  const shouldShow = bubbleShouldShow();
  if (process.env.PET_DEBUG === '1') console.error(`[bubble] sync should=${shouldShow} visible=${bubbleWin.isVisible()} anchor=${bubbleAnchor}`);
  if (shouldShow) {
    if (!bubbleWin.isVisible()) {
      bubbleWin.webContents.send('bubble:enter');
      applyBubblePosition();
      bubbleWin.setAlwaysOnTop(true, 'screen-saver');
      bubbleWin.showInactive();
      bubbleWin.moveTop();
    } else {
      applyBubblePosition();
    }
  } else if (bubbleWin.isVisible()) {
    bubbleWin.hide();
  }
}

/** 临时冒个泡（问候、提醒），过了时间自己收 */
function showBubbleFor(ms, anchor) {
  bubbleAnchor = anchor || 'cursor';
  bubbleTempUntil = Math.max(bubbleTempUntil, Date.now() + ms);
  syncBubble();
  clearTimeout(bubbleTempTimer);
  // 按真正的截止时间收尾，连冒两次也不会提前关掉或忘了关
  bubbleTempTimer = setTimeout(() => {
    bubbleTempTimer = null;
    syncBubble();
  }, Math.max(0, bubbleTempUntil - Date.now()) + 60);
}

/** 宠物被拖动时气泡跟得慢一点，免得一路抖 */
function scheduleBubbleFollow() {
  if (bubbleFollowTimer) return;
  bubbleFollowTimer = setTimeout(() => {
    bubbleFollowTimer = null;
    if (bubbleWin && !bubbleWin.isDestroyed() && bubbleWin.isVisible() && bubbleAnchor === 'head') {
      applyBubblePosition();
    }
  }, 90);
}

function applyWindowSize() {
  if (!petWin || petWin.isDestroyed()) return;
  const height = windowHeight();
  const bounds = petWin.getBounds();
  if (bounds.height === height) return;
  petWin.setBounds({
    x: bounds.x,
    y: bounds.y + bounds.height - height,
    width: WINDOW_WIDTH,
    height,
  });
}

function changeSize(size) {
  abortDodge(true);
  settings = store.setSettings({ size });
  applyWindowSize();
  broadcast();
}

function makeTrayIcon() {
  const size = 32;
  const buffer = Buffer.alloc(size * size * 4);
  const center = 16;
  const radius = 13;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = (y * size + x) * 4;
      const distance = Math.hypot(x - center + 0.5, y - center + 0.5);
      if (distance <= radius) {
        // BGRA
        buffer[index] = 122;
        buffer[index + 1] = 92;
        buffer[index + 2] = 255;
        buffer[index + 3] = 255;
      }
    }
  }
  return nativeImage.createFromBitmap(buffer, { width: size, height: size });
}

function createTray() {
  tray = new Tray(makeTrayIcon());
  tray.setToolTip('积分桌宠');
  tray.on('click', togglePet);
  updateTray();
}

function updateTray() {
  if (!tray || tray.isDestroyed()) return;
  const visible = petWin && !petWin.isDestroyed() && petWin.isVisible();
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: visible ? '隐藏桌宠' : '显示桌宠', click: togglePet },
    { label: '打开详情面板', click: openPanel },
    { label: '立即刷新', click: () => refresh() },
    { label: '回到右下角', click: () => resetPosition() },
    { type: 'separator' },
    {
      label: '皮肤',
      submenu: SKINS.map((skin) => ({
        label: skin.name,
        type: 'radio',
        checked: settings.skin === skin.id,
        click: () => {
          settings = store.setSettings({ skin: skin.id });
          broadcast();
        },
      })),
    },
    {
      label: '大小',
      submenu: [
        { label: '小', type: 'radio', checked: settings.size === 'small', click: () => changeSize('small') },
        { label: '中', type: 'radio', checked: settings.size === 'medium', click: () => changeSize('medium') },
        { label: '大', type: 'radio', checked: settings.size === 'large', click: () => changeSize('large') },
      ],
    },
    {
      label: '气泡常驻',
      type: 'checkbox',
      checked: settings.bubbleAlways === true,
      click: (item) => {
        settings = store.setSettings({ bubbleAlways: item.checked });
        broadcast();
      },
    },
    {
      label: '跟随 Trae 显示',
      type: 'checkbox',
      checked: settings.followTrae === true,
      click: (item) => {
        settings = store.setSettings({ followTrae: item.checked });
        if (item.checked) {
          // 重新开始观察，先把上次记下的 Trae 状态忘掉
          lastTraeVisible = null;
        } else {
          // 关掉跟随就交回手动控制，清掉之前被自动隐藏的标记
          userHidden = false;
          if (petWin && !petWin.isDestroyed() && !petWin.isVisible()) {
            petWin.show();
            showCompanionWindows();
          }
        }
        updateTray();
      },
    },
    {
      label: '躲打字（敲得快就蹲屏幕边）',
      type: 'checkbox',
      checked: settings.dodgeTyping === true,
      click: (item) => {
        settings = store.setSettings({ dodgeTyping: item.checked });
        if (!item.checked) abortDodge(true);
        updateTray();
      },
    },
    {
      label: '安静模式',
      type: 'checkbox',
      checked: settings.quiet === true,
      click: (item) => {
        settings = store.setSettings({ quiet: item.checked });
        updateTray();
      },
    },
    {
      label: '音效',
      type: 'checkbox',
      checked: settings.sound !== false,
      click: (item) => {
        settings = store.setSettings({ sound: item.checked });
        broadcast();
        updateTray();
      },
    },
    {
      label: '开机自动启动',
      type: 'checkbox',
      checked: settings.autoStart === true,
      click: (item) => {
        settings = store.setSettings({ autoStart: item.checked });
        applyAutoStart();
        updateTray();
      },
    },
    { type: 'separator' },
    { label: '退出', click: () => app.quit() },
  ]));
}

/** 桌宠收起来时，气泡和详情面板一起跟着收 */
function hideCompanionWindows() {
  bubbleHover = false;
  if (bubbleWin && !bubbleWin.isDestroyed()) bubbleWin.hide();
  if (panelWin && !panelWin.isDestroyed()) {
    panelWasOpen = panelWin.isVisible();
    panelWin.hide();
  } else {
    panelWasOpen = false;
  }
}

/** 桌宠出来时，气泡按设置回来，之前开着的面板也一起回来 */
function showCompanionWindows() {
  syncBubble();
  if (panelWasOpen && panelWin && !panelWin.isDestroyed()) {
    panelWin.show();
    panelWasOpen = false;
  }
}

function togglePet() {
  if (!petWin || petWin.isDestroyed()) return;
  if (petWin.isVisible()) {
    abortDodge(true);
    // 隐藏时收不到松手，先把拖动状态解开，别让窗口一直吃鼠标
    dragging = false;
    hideCompanionWindows();
    petWin.hide();
    userHidden = true;
  } else {
    petWin.show();
    userHidden = false;
    showCompanionWindows();
  }
  updateTray();
}

function openPanel() {
  // 面板本身有全部信息，气泡先收起来别挡着
  if (bubbleWin && !bubbleWin.isDestroyed()) bubbleWin.hide();
  // 面板打开期间让桌宠别抢置顶，否则会盖住面板
  if (petWin && !petWin.isDestroyed()) petWin.setAlwaysOnTop(false);
  if (panelWin && !panelWin.isDestroyed()) {
    panelWin.show();
    panelWin.focus();
    return;
  }
  const area = screen.getPrimaryDisplay().workArea;
  panelWin = new BrowserWindow({
    width: 400,
    height: 560,
    x: Math.round(area.x + (area.width - 400) / 2),
    y: Math.round(area.y + (area.height - 560) / 2),
    frame: false,
    resizable: false,
    maximizable: false,
    show: false,
    backgroundColor: '#1b1526',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  panelWin.loadFile(path.join(__dirname, 'src/renderer/panel.html'));
  // 面板同样不能被系统撑大
  panelWin.on('resize', () => {
    if (!panelWin || panelWin.isDestroyed()) return;
    const b = panelWin.getBounds();
    if (b.width === 400 && b.height === 560) return;
    panelWin.setBounds({ x: b.x, y: b.y, width: 400, height: 560 });
  });
  panelWin.once('ready-to-show', () => {
    panelWin.show();
    sendState();
  });
  panelWin.on('closed', () => {
    panelWin = null;
    // 面板关了，桌宠恢复置顶
    if (petWin && !petWin.isDestroyed()) petWin.setAlwaysOnTop(true);
    syncBubble();
  });
}

function togglePanel() {
  if (panelWin && !panelWin.isDestroyed() && panelWin.isVisible()) {
    panelWin.close();
  } else {
    openPanel();
  }
}

function sendState() {
  const payload = { state, bubble, settings };
  for (const win of [petWin, panelWin, bubbleWin]) {
    if (win && !win.isDestroyed()) win.webContents.send('state', payload);
  }
}

function broadcast() {
  sendState();
  updateTray();
  syncBubble();
}

async function refresh() {
  if (refreshing) return;
  refreshing = true;
  try {
    const cache = store.readCache();
    let results;
    try {
      results = await registry.refreshAll({ expireWarnDays: settings.expireWarnDays, cache });
    } catch (e) {
      results = { credits: { ok: false, reason: 'exception', message: e && e.message } };
    }
    const credits = results.credits;

    if (credits && credits.ok) {
      state = credits;
      const project = findCurrentProject();
      projectUsage.observe(state.used, project, state.packs);
      if (project) {
        state.project = {
          path: project.path,
          name: project.name,
          used: projectUsage.getUsed(project.path),
          since: projectUsage.getSince(project.path),
        };
      } else {
        state.project = null;
      }
      state.daily = {
        today: projectUsage.getToday(),
        series: projectUsage.getDailySeries(7),
      };
      if (state.session && state.session.id) lastSessionId = state.session.id;
      store.writeCache({ ...state, cachedAt: Date.now() });
    } else if (cache && cache.total !== undefined) {
      state = {
        ...cache,
        ok: false,
        stale: true,
        reason: credits && credits.reason,
        message: credits && credits.message,
      };
    } else {
      state = {
        ok: false,
        reason: credits && credits.reason,
        message: (credits && credits.message) || '暂时拿不到积分',
      };
    }

    bubble = creditsPlugin.bubble(state);
    if (!greeted && state.ok) {
      greeted = true;
      showBubbleFor(5200, 'cursor');
    }
    broadcast();
    maybeAlert();
  } finally {
    refreshing = false;
  }
}

function maybeAlert() {
  if (settings.quiet || !state.ok) return;
  const today = new Date();
  const dayKey = `${today.getFullYear()}-${today.getMonth() + 1}-${today.getDate()}`;
  if (settings.lastNotifyKey === dayKey) return;
  const hasExpiring = Array.isArray(state.expiring) && state.expiring.length > 0;
  const lowBalance = Number(state.remaining) < Number(settings.lowBalance || 0);
  if (!hasExpiring && !lowBalance) return;
  settings = store.setSettings({ lastNotifyKey: dayKey });
  showBubbleFor(9000, 'cursor');
}

function scheduleRefresh(immediateDelay) {
  if (refreshTimer) clearInterval(refreshTimer);
  clearTimeout(refreshOneShot);
  const seconds = Math.max(15, Number(settings.refreshSeconds) || 30);
  refreshOneShot = setTimeout(() => {
    refreshOneShot = null;
    refresh();
  }, Number(immediateDelay) || 0);
  refreshTimer = setInterval(() => refresh(), seconds * 1000);
}

/** 盯着 Trae 的当前会话，切了对话就立刻刷新一次 */
function startHeartbeat() {
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  heartbeatTimer = setInterval(() => {
    const auth = readTraeAuth();
    if (!auth.ok) return;
    const sessionId = readCurrentSessionId(auth.userId);
    if (sessionId && sessionId !== lastSessionId) {
      lastSessionId = sessionId;
      refresh();
    }
  }, 4000);
}

/** 跟着 Trae 的主窗口一起显示或收起来 */
function startWatchingTrae() {
  if (watchingTrae) return;
  watchingTrae = true;
  startTraeWatcher((traeState) => {
    if (!petWin || petWin.isDestroyed()) return;
    if (settings.followTrae !== true) return;

    const decision = nextVisibility({
      traeVisible: traeState === 'visible',
      petShown: petWin.isVisible(),
      userHidden,
      prevTraeVisible: lastTraeVisible,
    });
    if (process.env.PET_DEBUG === '1') console.error(`[follow] trae=${traeState} petShown=${petWin.isVisible()} userHidden=${userHidden} prev=${lastTraeVisible} show=${decision.show} hide=${decision.hide}`);
    lastTraeVisible = traeState === 'visible';
    userHidden = decision.userHidden;

    if (decision.hide) {
      abortDodge(true);
      dragging = false;
      hideCompanionWindows();
      petWin.hide();
      updateTray();
    } else if (decision.show) {
      petWin.show();
      showCompanionWindows();
      updateTray();
    }
  });
}

ipcMain.handle('app:get-state', () => ({ state, bubble, settings }));
ipcMain.handle('app:get-settings', () => store.getSettings());
ipcMain.handle('app:set-settings', (_event, patch) => {
  settings = store.setSettings(patch || {});
  if (patch && patch.refreshSeconds) scheduleRefresh(0);
  if (patch && patch.size) applyWindowSize();
  broadcast();
  return settings;
});

ipcMain.on('app:refresh', () => refresh());
ipcMain.on('app:open-panel', () => openPanel());
ipcMain.on('app:cycle-skin', () => {
  const ids = SKINS.map((skin) => skin.id);
  const index = ids.indexOf(settings.skin);
  const next = ids[(index + 1) % ids.length] || ids[0];
  settings = store.setSettings({ skin: next });
  broadcast();
});
ipcMain.on('panel:close', () => {
  if (panelWin && !panelWin.isDestroyed()) panelWin.close();
});
ipcMain.on('pet:hit-mask', (_event, mask) => {
  if (!mask || !Number.isFinite(mask.cols) || !Number.isFinite(mask.rows) || typeof mask.cells !== 'string') return;
  if (mask.cells.length !== mask.cols * mask.rows) return;
  hitMask = { cols: mask.cols, rows: mask.rows, cells: mask.cells };
  if (process.env.PET_DEBUG === '1') {
    let solid = 0;
    for (const ch of mask.cells) if (ch === '1') solid += 1;
    console.error(`[mask] ${mask.cols}x${mask.rows} solid=${solid}/${mask.cells.length}`);
  }
});
ipcMain.on('pet:context-menu', () => {
  if (!petWin || petWin.isDestroyed()) return;
  const panelOpen = panelWin && !panelWin.isDestroyed() && panelWin.isVisible();
  Menu.buildFromTemplate([
    { label: panelOpen ? '关闭详情面板' : '打开详情面板', click: () => togglePanel() },
    { type: 'separator' },
    {
      label: '大小',
      submenu: [
        { label: '小', type: 'radio', checked: settings.size === 'small', click: () => changeSize('small') },
        { label: '中', type: 'radio', checked: settings.size === 'medium', click: () => changeSize('medium') },
        { label: '大', type: 'radio', checked: settings.size === 'large', click: () => changeSize('large') },
      ],
    },
    {
      label: '皮肤',
      submenu: SKINS.map((skin) => ({
        label: skin.name,
        type: 'radio',
        checked: settings.skin === skin.id,
        click: () => {
          settings = store.setSettings({ skin: skin.id });
          broadcast();
        },
      })),
    },
    { type: 'separator' },
    { label: '隐藏桌宠', click: togglePet },
    { label: '退出', click: () => app.quit() },
  ]).popup({ window: petWin });
});
ipcMain.on('pet:drag-start', () => {
  if (process.env.PET_DEBUG === '1') console.error('[drag] start');
  dragging = true;
  clearCling();
  abortDodge(false);
  if (typingWatcher) typingWatcher.reset();
  dodgeCooldownUntil = Date.now() + 3000;
  // 拖动时气泡不藏，跟着宠物一起挪
  syncBubble();
});
ipcMain.on('pet:drag-end', () => {
  if (process.env.PET_DEBUG === '1') console.error('[drag] end');
  dragging = false;
  dodgeCooldownUntil = Date.now() + 2500;
  if (typingWatcher) typingWatcher.reset();
  // 拖到屏幕左右边就自动吸进去，摆出扒墙姿势
  clingToNearestEdge();
  // 松手就把位置存下来，免得之后自动动作把新位置带丢
  if (petWin && !petWin.isDestroyed()) {
    const [x, y] = petWin.getPosition();
    settings = store.setSettings({ position: { x, y } });
  }
  syncBubble();
});
ipcMain.on('pet:hover', (_event, hovering) => {
  bubbleHover = hovering === true;
  syncBubble();
});
ipcMain.on('pet:content-edges', (_event, edges) => {
  if (!edges) return;
  const left = Number(edges.left);
  const right = Number(edges.right);
  const bottom = Number(edges.bottom);
  const top = Number(edges.top);
  if (!Number.isFinite(left) || !Number.isFinite(right) || !Number.isFinite(bottom)) return;
  contentEdges = { left, right, bottom, top: Number.isFinite(top) ? top : null };
  // 扒墙状态下换了姿势，按新轮廓重新贴一次，别让立绘缩进墙里看不见
  if (cling && !cling.adjusted && petWin && !petWin.isDestroyed() && Number.isFinite(left) && Number.isFinite(right)) {
    const b = petWin.getBounds();
    const sb = screen.getDisplayMatching(b).bounds;
    const targetX = cling.side === 'right' ? sb.x + sb.width - right : sb.x - left;
    petWin.setPosition(Math.round(targetX), b.y);
    cling.adjusted = true;
  }
  updateDockState();
  // 常驻气泡贴着宠物头顶，换了姿势要跟着挪
  if (bubbleWin && !bubbleWin.isDestroyed() && bubbleWin.isVisible() && bubbleAnchor === 'head') {
    applyBubblePosition();
  }
});
ipcMain.on('bubble:height', (_event, height) => {
  const h = Math.round(Number(height));
  if (!Number.isFinite(h) || h < 40) return;
  bubbleContentH = Math.min(h, BUBBLE_HEIGHT);
  if (!bubbleWin || bubbleWin.isDestroyed()) return;
  // 窗口高度跟着内容走，别留一大截空白，看着像被拉长
  const targetH = Math.max(60, Math.min(BUBBLE_HEIGHT, bubbleContentH + 8));
  const b = bubbleWin.getBounds();
  if (b.height !== targetH) {
    bubbleWin.setBounds({ x: b.x, y: b.y, width: BUBBLE_WIDTH, height: targetH });
  }
  if (bubbleWin.isVisible()) applyBubblePosition();
});
ipcMain.on('pet:move-by', (_event, delta) => {
  if (!petWin || petWin.isDestroyed() || !delta) return;
  // 用户自己动手拖，就交给他，不再自动躲
  abortDodge(false);
  const [x, y] = petWin.getPosition();
  const bounds = petWin.getBounds();
  const nextX = Math.round(x + (Number(delta.dx) || 0));
  const nextY = Math.round(y + (Number(delta.dy) || 0));
  const display = screen.getDisplayNearestPoint({
    x: nextX + Math.round(bounds.width / 2),
    y: nextY + 20,
  });
  const screenBounds = display.bounds;   // 物理屏幕，横向用来贴墙
  const workArea = display.workArea;     // 工作区，纵向不盖任务栏
  // 横向让立绘本体贴到屏幕最边，透明留白可以伸到屏幕外，看着像扒在墙上
  const left = contentEdges ? Number(contentEdges.left) : 0;
  const right = contentEdges ? Number(contentEdges.right) : bounds.width;
  const xMin = screenBounds.x - left;
  const xMax = screenBounds.x + screenBounds.width - right;
  const clampedX = Math.min(Math.max(nextX, xMin), xMax);
  // 纵向按宠物本体算：头顶能贴屏幕顶，脚贴任务栏
  const petTop = contentEdges && Number.isFinite(contentEdges.top) ? contentEdges.top : 0;
  const petBottom = contentEdges && Number.isFinite(contentEdges.bottom) ? contentEdges.bottom : bounds.height;
  const minY = workArea.y - petTop + 2;
  const maxY = Math.max(minY, workArea.y + workArea.height - petBottom - 2);
  const clampedY = Math.min(Math.max(nextY, minY), maxY);
  if (process.env.PET_DEBUG === '1') console.error(`[move] d=${delta.dx},${delta.dy} -> ${Math.round(clampedX)},${Math.round(clampedY)}`);
  petWin.setPosition(Math.round(clampedX), Math.round(clampedY));
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  stopTraeWatcher();
  clearInterval(typingTimer);
  clearInterval(visibilityTimer);
  clearInterval(hitTimer);
  clearTimeout(autoMoveTimer);
  clearTimeout(bubbleTempTimer);
  clearTimeout(bubbleFollowTimer);
  clearTimeout(refreshOneShot);
});
