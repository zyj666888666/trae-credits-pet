'use strict';
const { app, BrowserWindow, Tray, Menu, ipcMain, nativeImage, screen, powerMonitor } = require('electron');
const path = require('path');
const os = require('os');
const { createStore } = require('./src/core/store');
const { createRegistry } = require('./src/core/plugins');
const creditsPlugin = require('./src/plugins/credits');
const dshPlugin = require('./src/plugins/dsh');
const { findCurrentProject, createProjectUsage } = require('./src/core/project');
const { startAppWatcher, stopAppWatcher } = require('./src/core/traeWatch');
const { nextMode, modeLabel } = require('./src/core/mode');
const { nextVisibility } = require('./src/core/follow');
const { readTraeAuth, readCurrentSessionId } = require('./src/core/auth');
const { createTypingWatcher } = require('./src/core/typing');
const { createDshNotifyWatcher } = require('./src/core/dshNotify');
const { createTraeNotifyWatcher } = require('./src/core/traeNotify');
const { createJumpServer } = require('./src/core/jumpServer');
const { readEvents, aggregateRoundEvents } = require('./src/core/dshUsage');
const { collectAlerts, pickQuip, dayKeyOf } = require('./src/core/alerts');
const { createWin32Focus, TRAE_EXE, DSH_EXE } = require('./src/core/focusWindow');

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
const BUBBLE_WIDTH = 280;
const BUBBLE_HEIGHT = 300;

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
let lastAnyVisible = null;   // 上一次两个 App 是不是有一个可见
let lastForeground = '';     // 最近一次采样到的前台窗口进程名
let appVisible = { trae: false, dsh: false };
let activeMode = 'trae';     // 当前显示的形态：trae / dsh
let modeReady = false;       // 第一次采样时悄悄定形态，不播变身动画
let refreshing = false;
let pendingRefresh = false;
let userHidden = false;
let lastSessionId = '';
let lastAuthUserId = '';
let greeted = false;

// 气泡小窗：常驻时贴宠物头顶，临时提醒才在鼠标旁冒一下
let bubbleHover = false;
let bubbleTempUntil = 0;
let bubbleTempTimer = null;
let bubbleAnchor = 'head';
let bubbleContentH = 190;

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
let bubbleHideTimer = null;     // 收起气泡前先播一小段退场动画
let bubbleIntervalTimer = null;   // 定时主动冒泡
let noticeHold = null;            // 需要用户处理的事情（授权/提问），处理完才收
let noticeQueue = [];             // 所有待处理事件，一件一件来：处理完这件才弹下一件
let noticeRepeatTimer = null;     // 没处理就一直隔一会儿再提醒
let noticeRepeatCount = 0;
let notifyWatcher = null;          // 盯着 DSH 会话日志，看是不是在等用户授权/选择
let traeWatcher = null;            // 盯着 Trae 的日志，看它是不是在等用户确认
let dshPending = [];               // DSH 里等着处理的（读会话日志兜底）：授权 / 选择
let dshPendingUi = null;           // DSH 界面插件报上来的待交互（准）；null=从没报过
let dshPendingUiAt = 0;            // 上次收到界面报告的时间
const uiPendingFirstSeen = new Map();   // 界面待交互 key -> 第一次看到的时间（排队用的）
let bubbleClickable = false;       // 气泡现在是「可点」还是「只读」状态
let traePending = [];              // Trae 里等着确认的：任务收尾等确认
let jumpServer = null;             // 本地小桥：点桌宠时告诉 DSH 界面「跳到在等你的会话」
let roundWatcher = null;           // 盯着鲸鱼账本，每轮 DSH 结束播一次花费
let roundLastTs = 0;               // 已经播报到的账本事件时间
let roundFirstScan = true;         // 启动后第一次只记基线，不播旧账
let roundBubble = null;            // 本轮花费的临时气泡内容 { lines, until }
let roundBubbleTimer = null;
let alertBubble = null;            // 预算 / 余额 / 峰谷提醒的气泡内容 { lines, label, until }
let alertTimer = null;
let alertWatchTimer = null;        // 每 30 秒看一眼该不该提醒
let lastPeakLabel = null;          // 上一次看到的峰谷标签，用来发现「刚切换」
let quipBubble = null;             // 点桌宠时冒的那句台词 { text, until }
let quipTimer = null;
let visibilityTimer = null;
let panelWasOpen = false; // 桌宠收起来前详情面板是不是开着
let hitMask = null;       // 立绘可点击区域的网格（渲染层上报）
let hitTimer = null;
let ignoringMouse = true;
let dockedTop = false;    // 宠物是不是贴在屏幕顶上
let dragStartPos = null;  // 按下鼠标时窗口的位置：拖动按总位移算，别一点点累积误差
let dragEdges = null;     // 按下那一刻的内容边界，拖动过程中姿势变了也不改参照，避免第一下跳一格
let dragMoved = false;    // 这一次拖动有没有真的动过
let dragMoveLogCount = 0;
let focuser = null;       // 点桌宠时把对应 App 叫回前台
let bubbleDockBelow = false;  // 气泡放到宠物脚下方时，尾巴改朝上

let state = { ok: false, reason: 'init', message: '正在读取积分…' };
let bubble = { lines: ['正在读取积分…'], mood: 'normal' };

const registry = createRegistry();
registry.register(creditsPlugin);
registry.register(dshPlugin);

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
  focuser = createWin32Focus();
  scheduleRefresh(0);
  startHeartbeat();
  startBubbleTimer();
  startNotifyWatch();
  startTraeWatch();
  startJumpBridge();
  startRoundWatch();
  startAlertWatch();
  startWatchingApps();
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
    // 拖动时每挪一点都算气泡位置/贴顶/存盘，会明显拖慢跟手程度，等松手再算
    if (dragging) return;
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
  setBubbleDock(false);
  bubbleWin.setPosition(Math.round(x), Math.round(y));
  setBubbleTail(BUBBLE_WIDTH / 2);
}

/** 让气泡的尾巴和点点对准桌宠脑袋的正中（气泡被屏幕边挤歪时尤其重要） */
function setBubbleTail(tailX) {
  if (!bubbleWin || bubbleWin.isDestroyed()) return;
  const width = BUBBLE_WIDTH;
  const x = Math.min(Math.max(Number(tailX) || width / 2, 22), width - 22);
  bubbleWin.webContents.send('bubble:tail', { x });
}

/** 宠物头顶：常驻和悬停时用；头顶放不下就放到脚下面 */
function placeBubbleAtHead() {
  if (!bubbleWin || bubbleWin.isDestroyed() || !petWin || petWin.isDestroyed()) return;
  const bounds = petWin.getBounds();
  const top = contentEdges ? contentEdges.top : 150;
  const bottom = contentEdges ? contentEdges.bottom : bounds.height - 8;
  const area = screen.getDisplayMatching(bounds).workArea;
  // 对准立绘本体的中心，而不是窗口中心：换姿势、扒墙时立绘会在窗口里左右偏
  const left = contentEdges && Number.isFinite(contentEdges.left) ? Number(contentEdges.left) : 0;
  const right = contentEdges && Number.isFinite(contentEdges.right) ? Number(contentEdges.right) : bounds.width;
  const headX = bounds.x + (left + right) / 2;
  // 气泡比宠物宽，贴边时不能让它一半跑到屏幕外
  const minX = area.x + 4;
  const maxX = Math.max(minX, area.x + area.width - BUBBLE_WIDTH - 4);
  const x = Math.min(Math.max(Math.round(headX - BUBBLE_WIDTH / 2), minX), maxX);
  let y = Math.round(bounds.y + top - bubbleContentH - 6);
  let below = false;
  if (y < area.y + 4) {
    // 贴屏幕顶了，气泡挪到脚下面
    y = Math.round(bounds.y + bottom + 6);
    y = Math.min(y, area.y + area.height - bubbleContentH - 4);
    below = true;
  }
  setBubbleDock(below);
  bubbleWin.setPosition(x, Math.max(area.y, y));
  // 尾巴始终指着脑袋，气泡被挤歪也不脱节
  setBubbleTail(headX - x);
  if (process.env.PET_DEBUG === '1') {
    console.error(`[bubble] place x=${x} y=${y} headX=${Math.round(headX)} w=${BUBBLE_WIDTH} h=${bubbleContentH} below=${below}`);
  }
}

/** 气泡在宠物头顶还是脚下方：放脚下面时尾巴要翻到上面，不然像戳着空气 */
function setBubbleDock(below) {
  const next = below === true;
  if (bubbleDockBelow === next) return;
  bubbleDockBelow = next;
  if (bubbleWin && !bubbleWin.isDestroyed()) {
    bubbleWin.webContents.send('bubble:dock', { below: next });
  }
}

function applyBubblePosition() {
  if (bubbleAnchor === 'cursor') placeBubbleAtCursor();
  else placeBubbleAtHead();
}

function bubbleShouldShow() {
  // 桌宠都收起来了，气泡不能自己再冒出来
  if (!petWin || petWin.isDestroyed() || !petWin.isVisible()) return false;
  // 需要授权 / 需要做选择：一直挂着，直到这件事处理完
  if (noticeHold) return true;
  return settings.bubbleAlways === true || bubbleHover || Date.now() < bubbleTempUntil;
}

function syncBubble(anchor) {
  if (anchor) bubbleAnchor = anchor;
  if (settings.bubbleAlways === true) bubbleAnchor = 'head';
  if (!bubbleWin || bubbleWin.isDestroyed()) return;
  const shouldShow = bubbleShouldShow();
  // 有事情要用户处理时，气泡本身也可以点：点气泡和点桌宠一个效果
  setBubbleClickable(Boolean(noticeHold) && shouldShow);
  if (process.env.PET_DEBUG === '1') console.error(`[bubble] sync should=${shouldShow} visible=${bubbleWin.isVisible()} anchor=${bubbleAnchor}`);
  if (shouldShow) {
    clearTimeout(bubbleHideTimer);
    bubbleHideTimer = null;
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
    // 桌宠收起来了就直接藏；正常收起先播退场动画，别一闪就没
    if (!petWin || petWin.isDestroyed() || !petWin.isVisible()) {
      bubbleWin.hide();
      return;
    }
    bubbleWin.webContents.send('bubble:exit');
    clearTimeout(bubbleHideTimer);
    const win = bubbleWin;
    bubbleHideTimer = setTimeout(() => {
      bubbleHideTimer = null;
      if (win && !win.isDestroyed() && !bubbleShouldShow()) win.hide();
    }, 180);
  }
}

/** 气泡平时是鼠标穿透的；只在「等你处理」的时候变成可点，点它等于点桌宠 */
function setBubbleClickable(active) {
  const next = active === true;
  if (!bubbleWin || bubbleWin.isDestroyed()) return;
  if (bubbleClickable === next) return;
  bubbleClickable = next;
  try { bubbleWin.setIgnoreMouseEvents(!next); } catch {}
  try { bubbleWin.webContents.send('bubble:clickable', { active: next }); } catch {}
  if (process.env.PET_DEBUG === '1') console.error(`[bubble] clickable=${next}`);
}

/** 让桌宠做个小反应（气泡弹出、刷新、点按等） */
function sendPetReact(action) {
  if (petWin && !petWin.isDestroyed()) petWin.webContents.send('pet:react', { action });
}

/** 切到「某个项目」的 Trae 窗口；找不到标题就返回 false，调用方退回 focus(TRAE_EXE) */
function focusTraeProject(project) {
  if (!focuser || typeof focuser.focusByTitle !== 'function') return false;
  try {
    const hit = focuser.focusByTitle(project ? [project] : [], TRAE_EXE);
    if (process.env.PET_DEBUG === '1') console.error(`[focus] trae project=${project || '?'} ok=${hit && hit.ok} title=${(hit && hit.title) || ''}`);
    return !!(hit && hit.ok);
  } catch (e) {
    console.error('[focus] 按项目切 Trae 失败', e && e.stack ? e.stack : e);
    return false;
  }
}

/** 把 DSH / Trae 的主窗口叫回前台（等你授权时点桌宠、或想起来看一眼） */
function focusApp(kind) {
  if (!focuser) return false;
  const exe = kind === 'trae' ? TRAE_EXE : DSH_EXE;
  try {
    const ok = focuser.focus(exe);
    if (process.env.PET_DEBUG === '1') console.error(`[focus] ${kind} ok=${ok}`);
    return ok;
  } catch (e) {
    console.error('[focus] 失败', e && e.stack ? e.stack : e);
    return false;
  }
}

/** 临时冒个泡（问候、提醒），过了时间自己收 */
function showBubbleFor(ms, anchor) {
  bubbleAnchor = anchor || 'head';
  bubbleTempUntil = Math.max(bubbleTempUntil, Date.now() + ms);
  syncBubble();
  sendPetReact('look');
  clearTimeout(bubbleTempTimer);
  // 按真正的截止时间收尾，连冒两次也不会提前关掉或忘了关
  bubbleTempTimer = setTimeout(() => {
    bubbleTempTimer = null;
    syncBubble();
  }, Math.max(0, bubbleTempUntil - Date.now()) + 60);
}

/** 定时主动冒泡：平时不显示，每隔几分钟露一下，让人知道数据和桌宠都还在 */
function startBubbleTimer() {
  if (bubbleIntervalTimer) clearInterval(bubbleIntervalTimer);
  bubbleIntervalTimer = null;
  if (settings.bubbleIntervalOn === false) return;
  const minutes = Math.max(1, Number(settings.bubbleIntervalMinutes) || 5);
  bubbleIntervalTimer = setInterval(() => {
    if (settings.quiet === true) return;
    if (noticeHold) return;   // 已经在等用户处理，不用再叠一层
    if (!petWin || petWin.isDestroyed() || !petWin.isVisible()) return;
    showBubbleFor(9000, 'head');
  }, minutes * 60 * 1000);
}

/**
 * 有事情要用户处理（DSH 要授权 / 要选择）：气泡常驻、播提醒音、小跳一下。
 * 事情处理完（或超时）再 clearNotice() 收掉。
 */
function setNotice(notice) {
  if (!notice) {
    clearNotice();
    return;
  }
  const key = notice.key || notice.title || 'notice';
  const same = noticeHold && noticeHold.key === key;
  noticeHold = { ...notice, key, since: same ? noticeHold.since : Date.now() };
  if (process.env.PET_DEBUG === '1') console.error(`[notice] set key=${key} kind=${noticeHold.kind || 'ask'}`);
  applyModeBubble();
  broadcast();
  // 桌宠被收起来了也要冒出来提醒，不然这个提醒等于白做
  if (petWin && !petWin.isDestroyed() && !petWin.isVisible()) petWin.show();
  syncBubble('head');
  if (!same && settings.quiet !== true && petWin && !petWin.isDestroyed()) {
    petWin.webContents.send('pet:notice', {
      kind: noticeHold.kind || 'ask',
      title: noticeHold.title || '需要你处理一下',
    });
  }
  if (!same) startNoticeRepeat();
}

/** 没处理就一直隔 15 秒再提醒一次（最多 12 次，约 3 分钟），免得刷视频完全没注意 */
function startNoticeRepeat() {
  stopNoticeRepeat();
  noticeRepeatCount = 0;
  noticeRepeatTimer = setInterval(() => {
    if (!noticeHold) {
      stopNoticeRepeat();
      return;
    }
    if (settings.quiet === true) return;
    if (noticeRepeatCount >= 12) {
      stopNoticeRepeat();
      return;
    }
    noticeRepeatCount += 1;
    if (petWin && !petWin.isDestroyed()) {
      petWin.webContents.send('pet:notice', {
        kind: noticeHold.kind || 'ask',
        title: noticeHold.title || '需要你处理一下',
      });
    }
  }, 15000);
}

function stopNoticeRepeat() {
  if (noticeRepeatTimer) clearInterval(noticeRepeatTimer);
  noticeRepeatTimer = null;
}

function clearNotice() {
  if (!noticeHold) return;
  if (process.env.PET_DEBUG === '1') console.error(`[notice] clear key=${noticeHold.key}`);
  stopNoticeRepeat();
  noticeHold = null;
  applyModeBubble();
  broadcast();
  syncBubble();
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
  tray.setToolTip(`积分桌宠 · ${modeLabel('trae')}`);
  tray.on('click', togglePet);
  updateTray();
}

function updateTray() {
  if (!tray || tray.isDestroyed()) return;
  tray.setToolTip(`积分桌宠 · ${modeLabel(activeMode)}`);
  const visible = petWin && !petWin.isDestroyed() && petWin.isVisible();
  tray.setContextMenu(Menu.buildFromTemplate([
    modeMenu(),
    fieldsMenu(),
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
    ...bubbleMenuItems(),
    notifyMenuItem(),
    roundMenuItem(),
    alertsMenu(),
    {
      label: '跟随 Trae / DSH 显示',
      type: 'checkbox',
      checked: settings.followTrae === true,
      click: (item) => {
        settings = store.setSettings({ followTrae: item.checked });
        if (item.checked) {
          // 重新开始观察，先把上次记下的 Trae 状态忘掉
          lastAnyVisible = null;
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
    dodgeMenuItem(),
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

function currentForm() {
  return { mode: activeMode, manual: settings.mode || 'auto', label: modeLabel(activeMode) };
}

function sendState() {
  const payload = { state, bubble, settings, form: currentForm() };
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
  if (refreshing) {
    pendingRefresh = true;
    return;
  }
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
      const uid = (state.account && state.account.userId) || 'default';
      lastAuthUserId = uid;
      const project = findCurrentProject();
      projectUsage.observe(state.used, project, state.packs, Date.now(), uid);
      if (project) {
        state.project = {
          path: project.path,
          name: project.name,
          used: projectUsage.getUsed(project.path, uid),
          since: projectUsage.getSince(project.path, uid),
        };
      } else {
        state.project = null;
      }
      state.daily = {
        today: projectUsage.getToday(Date.now(), uid),
        series: projectUsage.getDailySeries(7, Date.now(), uid),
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

    // 顺手把 DSH 的 DeepSeek 记账数据也取回来，切形态时才有东西显示
    const dsh = results.dsh;
    if (dsh && dsh.ok) {
      state.dsh = dsh;
    } else if (state.dsh && state.dsh.ok) {
      state.dsh = { ...state.dsh, stale: true };
    } else {
      state.dsh = dsh || state.dsh || { ok: false, reason: 'missing', message: '还没读到 DSH 的 DeepSeek 用量记录' };
    }

    applyModeBubble();
    if (!greeted && state.ok) {
      greeted = true;
      showBubbleFor(5200, 'head');
    }
    broadcast();
    checkAlerts();
  } finally {
    refreshing = false;
    if (pendingRefresh) {
      pendingRefresh = false;
      refresh();
    }
  }
}

/* ---------- 提醒：今日预算 / 余额过低 / 峰谷切换 ---------- */

/** 当天的提醒记录：跨天自动清空，避免每天只提醒一次的标记永远留着 */
function alertBook(now) {
  const day = dayKeyOf(now);
  const saved = settings.lastAlertKeys;
  if (!saved || saved.day !== day || !saved.keys) return { day, keys: {} };
  return { day, keys: { ...saved.keys } };
}

/** 把一条提醒变成气泡 + 音效 + 小动作 */
function showAlert(alert, seconds) {
  const duration = Math.max(4, Number(seconds) || 9);
  alertBubble = {
    lines: Array.isArray(alert.lines) ? alert.lines.slice(0, 3) : [String(alert.lines || '')],
    label: activeMode === 'dsh' ? 'DSH · 提醒' : 'Trae · 提醒',
    until: Date.now() + duration * 1000,
  };
  applyModeBubble();
  broadcast();
  showBubbleFor(duration * 1000, 'head');
  if (petWin && !petWin.isDestroyed()) {
    petWin.webContents.send('pet:alert', {
      kind: alert.kind || 'alert',
      lines: alertBubble.lines,
      sound: alert.sound || 'alertWarn',
    });
  }
  clearTimeout(alertTimer);
  alertTimer = setTimeout(() => {
    alertTimer = null;
    alertBubble = null;
    applyModeBubble();
    broadcast();
  }, duration * 1000 + 200);
  if (process.env.PET_DEBUG === '1') console.error(`[alert] ${alert.kind} ${alertBubble.lines[0]}`);
}

/** 每次刷新后（以及每 30 秒）看一眼：预算超了、余额低了、要转峰谷了 */
function checkAlerts() {
  if (settings.quiet === true) return;
  const now = Date.now();
  const book = alertBook(now);
  const dsh = state && state.dsh ? state.dsh : null;
  const trae = state && state.ok ? state : null;
  const result = collectAlerts({
    mode: activeMode,
    now,
    dsh,
    trae,
    settings,
    sent: book.keys,
    lastPeakLabel,
  });
  lastPeakLabel = result.peakLabel;
  const alert = result.alerts[0];
  if (!alert) return;
  book.keys[alert.key] = true;
  settings = store.setSettings({ lastAlertKeys: book });
  showAlert(alert, Number(settings.roundBubbleSeconds) || 9);
}

function startAlertWatch() {
  if (alertWatchTimer) clearInterval(alertWatchTimer);
  alertWatchTimer = setInterval(() => checkAlerts(), 30000);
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
    // 两个号来回切：登录凭证一换就立刻刷新，不等 30 秒定时器
    if (auth.userId && auth.userId !== lastAuthUserId) {
      lastAuthUserId = auth.userId;
      refresh();
      return;
    }
    const sessionId = readCurrentSessionId(auth.userId);
    if (sessionId && sessionId !== lastSessionId) {
      lastSessionId = sessionId;
      refresh();
    }
  }, 4000);
}

/** 跟着 Trae 的主窗口一起显示或收起来 */
/** 形态变了：换气泡内容（立绘不动，只换数据） */
function applyModeBubble() {
  if (activeMode === 'dsh') {
    const dshState = state && state.dsh && state.dsh.ok
      ? state.dsh
      : { ok: false, reason: 'missing', message: '还没读到 DSH 的 DeepSeek 用量记录' };
    bubble = dshPlugin.bubble(dshState, { fields: fieldState('dsh') });
  } else {
    bubble = creditsPlugin.bubble(state, { fields: fieldState('trae') });
  }
  bubble.mode = activeMode;
  // 需要授权 / 选择时，气泡直接说这件事，别的数据先让位
  if (noticeHold) {
    bubble = {
      ...bubble,
      mood: 'alert',
      mode: activeMode,
      accountLabel: noticeHold.source === 'trae' ? 'Trae · 等你确认' : 'DSH · 等你处理',
      lines: [
        noticeHold.title || '需要你处理一下',
        noticeHold.detail || '处理完这个，我才继续干活',
        noticeHold.source === 'trae'
          ? '点我一下，切到 Trae 去确认'
          : (noticeHold.kind === 'approval' ? '点我一下，切回 DSH 去授权' : '点我一下，切回 DSH 去选'),
      ],
      expiring: [],
      head: null,
    };
  } else if (alertBubble && Date.now() < alertBubble.until) {
    // 预算 / 余额 / 峰谷提醒：气泡直接说这件事
    bubble = {
      ...bubble,
      mood: 'alert',
      mode: activeMode,
      accountLabel: alertBubble.label,
      lines: alertBubble.lines,
      expiring: [],
      head: null,
    };
  } else if (roundBubble && Date.now() < roundBubble.until) {
    // 每轮 DSH 结束后单独露一次本轮花费，过几秒自己收
    bubble = {
      ...bubble,
      mood: 'happy',
      mode: activeMode,
      accountLabel: 'DSH · 本轮结束',
      lines: roundBubble.lines,
      expiring: [],
      head: null,
    };
  }
  // 点桌宠时冒一句台词：数据行照旧，只是多一行
  if (quipBubble && Date.now() < quipBubble.until && !noticeHold
    && !(alertBubble && Date.now() < alertBubble.until)
    && !(roundBubble && Date.now() < roundBubble.until)) {
    bubble = { ...bubble, lines: [...(bubble.lines || []), quipBubble.text] };
  }
}

function announceTransform(from, to) {
  if (process.env.PET_DEBUG === '1') console.error(`[mode] ${from} -> ${to}`);
  if (petWin && !petWin.isDestroyed()) {
    petWin.webContents.send('pet:transform', { from, to, label: modeLabel(to) });
  }
}

/** silent=true 表示启动后第一次采样，先把形态定下来，不播动画 */
function resolveMode(foreground, silent) {
  const desired = nextMode({ manual: settings.mode || 'auto', foreground: foreground || lastForeground, current: activeMode });
  if (process.env.PET_DEBUG === '1') console.error(`[mode] eval fg=${foreground} manual=${settings.mode} active=${activeMode} desired=${desired} silent=${!!silent}`);
  if (desired === activeMode) return false;
  const before = activeMode;
  activeMode = desired;
  if (!silent) announceTransform(before, activeMode);
  applyModeBubble();
  broadcast();
  return true;
}

function announceSameMode() {
  if (petWin && !petWin.isDestroyed()) {
    petWin.webContents.send('pet:transform', { from: activeMode, to: activeMode, label: modeLabel(activeMode), same: true });
  }
}

function setMode(mode) {
  const next = ['auto', 'trae', 'dsh'].includes(mode) ? mode : 'auto';
  settings = store.setSettings({ mode: next });
  const changed = resolveMode(lastForeground, false);
  if (!changed) announceSameMode();
  broadcast();
  updateTray();
}

/** 气泡显示项：右键菜单「显示内容」按组读写，默认都开（week/expiring 默认关） */
function fieldState(group) {
  const fields = settings.fields || {};
  return { ...(fields[group] || {}) };
}

function toggleField(group, key) {
  const dsh = fieldState('dsh');
  const trae = fieldState('trae');
  const target = group === 'dsh' ? dsh : trae;
  target[key] = target[key] === false; // 取反：默认 true，关掉存 false
  settings = store.setSettings({ fields: { dsh, trae } });
  applyModeBubble();
  broadcast();
}

function fieldsMenu() {
  const dsh = fieldState('dsh');
  const trae = fieldState('trae');
  const item = (group, state, key, label) => ({
    label,
    type: 'checkbox',
    checked: state[key] !== false,
    click: () => toggleField(group, key),
  });
  return {
    label: '显示内容',
    submenu: [
      {
        label: 'DSH 记账',
        submenu: [
          item('dsh', dsh, 'balance', '余额'),
          item('dsh', dsh, 'today', '今日已用'),
          item('dsh', dsh, 'lastRound', '上一轮花费'),
          item('dsh', dsh, 'peak', '峰谷时段'),
          item('dsh', dsh, 'week', '近 7 天（加一行）'),
        ],
      },
      {
        label: 'Trae 积分',
        submenu: [
          item('trae', trae, 'remaining', '剩余积分'),
          item('trae', trae, 'today', '今日已用'),
          item('trae', trae, 'session', '这次对话'),
          item('trae', trae, 'project', '这个文件夹'),
          item('trae', trae, 'expiring', '最近到期（加一行）'),
        ],
      },
    ],
  };
}

function modeMenu() {
  const manual = settings.mode || 'auto';
  return {
    label: '形态',
    submenu: [
      { label: '自动（跟着前台窗口）', type: 'radio', checked: manual === 'auto', click: () => setMode('auto') },
      { label: 'Trae 积分', type: 'radio', checked: manual === 'trae', click: () => setMode('trae') },
      { label: 'DSH 记账', type: 'radio', checked: manual === 'dsh', click: () => setMode('dsh') },
      { type: 'separator' },
      { label: `现在是：${modeLabel(activeMode)}`, enabled: false },
    ],
  };
}

/** 气泡显示策略：平时不冒泡，只在点击 / 有事情要处理 / 定时提醒时出现 */
function bubbleMenuItems() {
  const minutes = Math.max(1, Number(settings.bubbleIntervalMinutes) || 5);
  return [
    {
      label: '气泡常驻（一直显示）',
      type: 'checkbox',
      checked: settings.bubbleAlways === true,
      click: (item) => {
        settings = store.setSettings({ bubbleAlways: item.checked });
        syncBubble();
        broadcast();
      },
    },
    {
      label: '定时冒泡',
      type: 'checkbox',
      checked: settings.bubbleIntervalOn !== false,
      click: (item) => {
        settings = store.setSettings({ bubbleIntervalOn: item.checked });
        startBubbleTimer();
        broadcast();
        updateTray();
      },
    },
    {
      label: '多久冒一次',
      submenu: [3, 5, 10, 15].map((m) => ({
        label: `每 ${m} 分钟`,
        type: 'radio',
        checked: minutes === m,
        click: () => {
          settings = store.setSettings({ bubbleIntervalMinutes: m });
          startBubbleTimer();
          broadcast();
          updateTray();
        },
      })),
    },
  ];
}


/**
 * 待处理事件排队：一次只弹一件，处理完这件，下一件才出现。
 * 正在显示的这件要是还没处理完，就继续显示它，别被新冒出来的事件挤掉。
 */
function applyNoticeQueue(list) {
  const items = Array.isArray(list) ? list.filter(Boolean) : [];
  noticeQueue = items;
  if (!items.length) {
    clearNotice();
    pushJumpTargets();
    return;
  }
  const current = noticeHold && items.find((item) => item.key === noticeHold.key);
  const next = current || items[0];
  const queued = items.length - 1;
  const detail = next.detail || '';
  setNotice({
    key: next.key,
    source: next.source || 'dsh',
    project: next.project || '',
    kind: next.kind === 'approval' ? 'approve' : 'ask',
    title: next.title,
    detail: queued > 0 ? `${detail}（后面还有 ${queued} 件）` : detail,
  });
  pushJumpTargets();
}

/** DSH 界面插件报上来的待交互 → 桌宠的提醒条目；界面数据比日志可靠，优先用它 */
function mapUiPendings(items) {
  const now = Date.now();
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(items) ? items : []) {
    const session = String((raw && (raw.session || raw.sessionId)) || '').trim();
    if (!session) continue;
    const kindRaw = String((raw && raw.kind) || '');
    const isApproval = /approval|authoriz|permission|approve/i.test(kindRaw);
    const slot = `${isApproval ? 'approval' : 'question'}:${session}`;
    if (seen.has(slot)) continue;
    seen.add(slot);
    if (!uiPendingFirstSeen.has(slot)) uiPendingFirstSeen.set(slot, now);
    const custom = String((raw && raw.title) || '').trim();
    const heading = isApproval ? 'DSH 等你授权' : 'DSH 在等你选';
    out.push({
      key: `dsh-ui:${slot}`,
      kind: isApproval ? 'approval' : 'question',
      source: 'dsh',
      title: custom ? `${heading}：${custom}` : heading,
      detail: '点我一下，切回 DSH 去处理',
      ts: uiPendingFirstSeen.get(slot) || now,
      session,
    });
  }
  for (const slot of Array.from(uiPendingFirstSeen.keys())) {
    if (!seen.has(slot)) uiPendingFirstSeen.delete(slot);
  }
  return out;
}

/** 界面插件还在报（20 秒内有消息）就信界面，否则退回读会话日志的兜底结果 */
function effectiveDshPending() {
  if (dshPendingUi !== null && Date.now() - dshPendingUiAt < 20000) return dshPendingUi;
  return dshPending;
}

/** 把 DSH 和 Trae 两边的「等你处理」按时间合并成一队：先来的先弹 */
function combinePendings() {
  const merged = [...effectiveDshPending(), ...traePending]
    .filter(Boolean)
    .sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
  applyNoticeQueue(merged);
}

/** 盯着 DSH 的会话日志：要授权 / 要选择时提醒；处理完自动收掉 */
function startNotifyWatch() {
  if (notifyWatcher) return;
  if (settings.notifyOn === false) return;
  const homes = [
    process.env.DSH_HOME,
    path.join(os.homedir(), '.dsh-beta'),
    path.join(os.homedir(), '.dsh'),
  ].filter(Boolean);
  notifyWatcher = createDshNotifyWatcher({
    homeCandidates: homes,
    intervalMs: 2500,
    onChange: (list) => {
      dshPending = Array.isArray(list) ? list : [];
      combinePendings();
    },
  });
  notifyWatcher.start();
  if (process.env.PET_DEBUG === '1') {
    console.error(`[notify] watch ${notifyWatcher.getSessionsRoot() || '(没找到 DSH sessions 目录)'}`);
  }
}

/** 盯着 Trae 的日志：AI 任务在等确认时，跟 DSH 一样提醒 */
function startTraeWatch() {
  if (traeWatcher) return;
  if (settings.notifyOn === false) return;
  traeWatcher = createTraeNotifyWatcher({
    intervalMs: 1500,
    log: (line) => {
      if (process.env.PET_DEBUG === '1') console.error(line);
    },
    onChange: (list) => {
      traePending = Array.isArray(list) ? list : [];
      combinePendings();
    },
  });
  traeWatcher.start();
  if (process.env.PET_DEBUG === '1') {
    console.error(`[trae] watch ${traeWatcher.getRoot() || '(没找到 Trae 日志目录)'}`);
  }
}

function stopTraeWatch() {
  if (!traeWatcher) return;
  traeWatcher.stop();
  traeWatcher = null;
  traePending = [];
}

function stopNotifyWatch() {
  if (!notifyWatcher) return;
  notifyWatcher.stop();
  notifyWatcher = null;
  dshPending = [];
}

/* ---------- 本地小桥：点桌宠时让 DSH 界面跳到「在等你」的会话 ---------- */

const JUMP_DEBUG = () => process.env.PET_DEBUG === '1';

function startJumpBridge() {
  if (jumpServer) return;
  jumpServer = createJumpServer({
    log: (line) => {
      if (JUMP_DEBUG()) console.error(line);
    },
    onPending: (items) => {
      // DSH 界面里的待交互表是准的：有授权/提问它才报，处理完立刻空
      dshPendingUi = mapUiPendings(items);
      dshPendingUiAt = Date.now();
      if (JUMP_DEBUG()) {
        const names = dshPendingUi.map((item) => item.title).join(' / ');
        console.error(`[notice] ui pending n=${dshPendingUi.length}${names ? ' ' + names : ''}`);
      }
      combinePendings();
    },
  });
  jumpServer.start().then((port) => {
    if (!port && JUMP_DEBUG()) console.error('[jump] bridge 没起来：端口都被占了');
  }).catch(() => {
    // 小桥只是锦上添花，起不来也不影响桌宠主体
  });
}

function stopJumpBridge() {
  if (!jumpServer) return;
  jumpServer.stop();
  jumpServer = null;
  dshPendingUi = null;
  dshPendingUiAt = 0;
}

/**
 * 把「现在在等你的会话 id」推给 DSH 界面插件。
 * 插件收到序号变化后自己调 uiWorkspace.openSession()，不依赖模拟键盘。
 */
function pushJumpTargets() {
  if (!jumpServer || !jumpServer.isListening()) return false;
  // 只把 DSH 的会话推给界面插件；Trae 的会话 id 插件不认，推过去反而会误切
  const isDsh = (item) => Boolean(item && item.session && item.source !== 'trae');
  const sessions = [];
  const current = noticeHold ? noticeQueue.find((item) => item && item.key === noticeHold.key) : null;
  if (isDsh(current)) sessions.push(current.session);
  for (const item of noticeQueue || []) {
    if (isDsh(item) && sessions.indexOf(item.session) < 0) sessions.push(item.session);
  }
  jumpServer.push(sessions);
  return true;
}

/* ---------- 每轮 DSH 结束：从鲸鱼账本读出这一轮的 token 和花销 ---------- */

function moneyText(value) {
  return `¥${(Math.round((Number(value) || 0) * 100) / 100).toFixed(2)}`;
}

function tokensText(value) {
  const n = Number(value) || 0;
  if (n >= 100000000) return `${(n / 100000000).toFixed(2)} 亿`;
  if (n >= 10000) return `${Math.round(n / 10000)} 万`;
  return String(n);
}

function startRoundWatch() {
  if (roundWatcher) return;
  roundFirstScan = true;
  roundWatcher = setInterval(roundTick, 2500);
}

function stopRoundWatch() {
  if (roundWatcher) clearInterval(roundWatcher);
  roundWatcher = null;
}

/** 鲸鱼挂件每轮结束会往账本追加一条事件；这里看有没有新的 */
function roundTick() {
  if (settings.roundNotifyOn === false) return;
  let events = [];
  try {
    events = readEvents();
  } catch {
    return;
  }
  if (!events || !events.length) return;
  let maxTs = 0;
  for (const event of events) {
    const ts = Number(event.ts) || 0;
    if (ts > maxTs) maxTs = ts;
  }
  if (maxTs <= roundLastTs) return;
  const since = roundLastTs;
  roundLastTs = maxTs;
  // 桌宠刚启动时只记下当前位置，不把账本里的旧记录全播一遍
  if (roundFirstScan) {
    roundFirstScan = false;
    return;
  }
  // 10 分钟以前的旧事件不算“刚刚这一轮”
  const agg = aggregateRoundEvents(events, since, Date.now() - 10 * 60 * 1000);
  if (!agg || (agg.cost <= 0 && agg.tokens <= 0)) return;
  showRoundBubble(agg);
}

function showRoundBubble(agg) {
  if (settings.quiet === true) return;
  if (!petWin || petWin.isDestroyed() || !petWin.isVisible()) return;
  const seconds = Math.max(3, Number(settings.roundBubbleSeconds) || 9);
  const lines = [`本轮 ${moneyText(agg.cost)} · ${tokensText(agg.tokens)} token`];
  if (agg.models.length) lines.push(agg.models.slice(0, 2).join(' / '));
  roundBubble = { lines, until: Date.now() + seconds * 1000 };
  applyModeBubble();
  broadcast();
  showBubbleFor(seconds * 1000, 'head');
  if (petWin && !petWin.isDestroyed()) {
    petWin.webContents.send('pet:round', {
      cost: agg.cost,
      tokens: agg.tokens,
      lines,
      sound: settings.roundTaskSoundOn !== false,
    });
  }
  clearTimeout(roundBubbleTimer);
  roundBubbleTimer = setTimeout(() => {
    roundBubbleTimer = null;
    roundBubble = null;
    applyModeBubble();
    broadcast();
  }, seconds * 1000 + 200);
  if (process.env.PET_DEBUG === '1') {
    console.error(`[round] cost=${agg.cost.toFixed(4)} tokens=${agg.tokens} models=${agg.models.join(',')}`);
  }
}

/** 菜单项：每轮结束提示开关 */
function roundMenuItem() {
  return {
    label: '每轮结束播报花费',
    type: 'checkbox',
    checked: settings.roundNotifyOn !== false,
    click: (item) => {
      settings = store.setSettings({ roundNotifyOn: item.checked });
      if (item.checked) {
        roundLastTs = 0;
        roundFirstScan = true;
        startRoundWatch();
      } else {
        stopRoundWatch();
        roundBubble = null;
        applyModeBubble();
        broadcast();
      }
      updateTray();
    },
  };
}

/** 菜单项：提醒与音效（预算、余额预警、峰谷、每轮音效、台词） */
function alertsMenu() {
  const pick = (key, label, values, format) => ({
    label: `${label}${format(Number(settings[key]) || values[0])}`,
    submenu: values.map((value) => ({
      label: format(value),
      type: 'radio',
      checked: Number(settings[key]) === value,
      click: () => {
        settings = store.setSettings({ [key]: value });
        updateTray();
      },
    })),
  });
  const toggle = (key, label) => ({
    label,
    type: 'checkbox',
    checked: settings[key] !== false,
    click: (item) => {
      settings = store.setSettings({ [key]: item.checked });
      updateTray();
    },
  });
  return {
    label: '提醒与音效',
    submenu: [
      toggle('budgetOn', '今日预算提醒'),
      pick('budgetDsh', 'DSH 今日预算：', [5, 10, 20, 50, 100], (v) => `${v} 元`),
      pick('budgetTrae', 'Trae 今日预算：', [200, 500, 1000, 2000, 5000], (v) => `${v} 分`),
      { type: 'separator' },
      toggle('lowAlertOn', '余额/积分过低提醒'),
      pick('lowBalanceDsh', 'DSH 余额预警线：', [10, 20, 50, 100, 200], (v) => `${v} 元`),
      pick('lowBalance', 'Trae 积分预警线：', [100, 300, 500, 1000], (v) => `${v} 分`),
      { type: 'separator' },
      toggle('peakNotifyOn', '峰谷切换提醒（仅 DSH 形态）'),
      { type: 'separator' },
      toggle('roundTaskSoundOn', '每轮结束音效'),
      pick('roundBubbleSeconds', '每轮气泡停留：', [5, 9, 15, 30], (v) => `${v} 秒`),
      toggle('quipsOn', '点桌宠随机台词'),
    ],
  };
}

/** 菜单项：躲打字开关（默认关，桌宠不会自己从边上跑回中间） */
function dodgeMenuItem() {
  return {
    label: '躲打字（敲得快就蹲屏幕边）',
    type: 'checkbox',
    checked: settings.dodgeTyping === true,
    click: (item) => {
      settings = store.setSettings({ dodgeTyping: item.checked });
      if (!item.checked) abortDodge(true);
      updateTray();
    },
  };
}

/** 菜单项：DSH 授权/提问提醒开关 */
function notifyMenuItem() {
  return {
    label: 'DSH / Trae 授权提醒',
    type: 'checkbox',
    checked: settings.notifyOn !== false,
    click: (item) => {
      settings = store.setSettings({ notifyOn: item.checked });
      if (item.checked) {
        startNotifyWatch();
        startTraeWatch();
      } else {
        stopNotifyWatch();
        stopTraeWatch();
        clearNotice();
      }
      updateTray();
    },
  };
}

/** 盯着前台窗口和 Trae / DSH 的显示状态，决定形态并控制桌宠显示/收起 */
function startWatchingApps() {
  if (watchingTrae) return;
  watchingTrae = true;
  startAppWatcher((info) => {
    if (!petWin || petWin.isDestroyed() || !info) return;
    const foreground = String(info.foreground || '');
    lastForeground = foreground;
    appVisible = { trae: info.trae === 'visible', dsh: info.dsh === 'visible' };

    resolveMode(foreground, !modeReady);
    modeReady = true;

    if (settings.followTrae !== true) return;
    const anyVisible = appVisible.trae || appVisible.dsh;
    const decision = nextVisibility({
      traeVisible: anyVisible,
      petShown: petWin.isVisible(),
      userHidden,
      prevTraeVisible: lastAnyVisible,
    });
    if (process.env.PET_DEBUG === '1') console.error(`[follow] fg=${foreground} trae=${info.trae} dsh=${info.dsh} petShown=${petWin.isVisible()} userHidden=${userHidden} prev=${lastAnyVisible} show=${decision.show} hide=${decision.hide}`);
    lastAnyVisible = anyVisible;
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

ipcMain.handle('app:get-state', () => ({ state, bubble, settings, form: currentForm() }));
ipcMain.handle('app:get-settings', () => store.getSettings());
ipcMain.handle('app:set-settings', (_event, patch) => {
  settings = store.setSettings(patch || {});
  if (patch && patch.mode !== undefined) {
    const changed = resolveMode(lastForeground, false);
    if (!changed) announceSameMode();
  }
  if (patch && patch.refreshSeconds) scheduleRefresh(0);
  if (patch && patch.size) applyWindowSize();
  if (patch && patch.roundNotifyOn !== undefined) {
    if (patch.roundNotifyOn) {
      roundLastTs = 0;
      roundFirstScan = true;
      startRoundWatch();
    } else {
      stopRoundWatch();
      roundBubble = null;
    }
  }
  if (patch && patch.dodgeTyping === false) abortDodge(true);
  if (patch && patch.quipsOn === false && quipBubble) {
    quipBubble = null;
    clearTimeout(quipTimer);
    applyModeBubble();
  }
  broadcast();
  return settings;
});

ipcMain.on('app:refresh', () => {
  sendPetReact('nod');
  refresh();
});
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
    modeMenu(),
    fieldsMenu(),
    { label: panelOpen ? '关闭详情面板' : '打开详情面板', click: () => togglePanel() },
    ...bubbleMenuItems(),
    notifyMenuItem(),
    roundMenuItem(),
    alertsMenu(),
    dodgeMenuItem(),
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
  dragMoved = false;
  dragMoveLogCount = 0;
  dragStartPos = petWin && !petWin.isDestroyed() ? petWin.getBounds() : null;
  // 按下先不改姿势、不退出扒墙：扒在墙上时一按就变成站姿，看着像闪一下
  dragEdges = contentEdges ? { ...contentEdges } : null;
  setIgnoreMouse(false);
  abortDodge(false);
  if (typingWatcher) typingWatcher.reset();
  dodgeCooldownUntil = Date.now() + 3000;
  // 拖动时气泡不藏，跟着宠物一起挪
  syncBubble();
});
ipcMain.on('pet:drag-end', () => {
  if (process.env.PET_DEBUG === '1') console.error('[drag] end');
  dragging = false;
  dragStartPos = null;
  dragEdges = null;
  dragMoved = false;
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
// 点一下桌宠：平时冒个泡；正在等你授权/选择时，切回 DSH 并跳到那个会话
ipcMain.on('pet:tap', () => {
  if (noticeHold) {
    // Trae 那边在等确认：切到「这个项目」的 Trae 窗口（Trae 没给外部切具体对话的接口）
    if (noticeHold.source === 'trae') {
      const project = noticeHold.project || '';
      const ok = focusTraeProject(project) || focusApp('trae');
      if (process.env.PET_DEBUG === '1') console.error(`[focus] trae tap project=${project || '?'} ok=${ok}`);
      return;
    }
    // 先让本地小桥通知 DSH 界面插件：跳到真正在等你的那个会话。
    // 老办法是模拟按 Ctrl+Alt+J，但 Windows 上合成键盘事件不一定能触发原生快捷键桥。
    pushJumpTargets();
    const focused = focusApp('dsh');
    // DSH 侧装了「会话快速跳转」插件后，Ctrl+Alt+J 会切到正在等待处理的会话。
    // 把窗口叫到前台再补一次按键，落在真正要处理的对话框上，而不是当前那个。
    if (focused && focuser && typeof focuser.sendJumpKeys === 'function') {
      setTimeout(() => {
        if (!focuser || typeof focuser.sendJumpKeys !== 'function') return;
        if (typeof focuser.isForeground === 'function' && !focuser.isForeground(DSH_EXE)) {
          if (process.env.PET_DEBUG === '1') console.error('[jump] DSH not foreground, skip keys');
          return;
        }
        focuser.sendJumpKeys();
        if (process.env.PET_DEBUG === '1') console.error('[jump] sent Ctrl+Alt+J');
      }, 200);
    }
    return;
  }
  // 点一下：数据行照旧，再多冒一句随机台词
  if (settings.quipsOn !== false) {
    const text = pickQuip(activeMode, quipBubble && quipBubble.text);
    if (text) {
      quipBubble = { text, until: Date.now() + 6500 };
      clearTimeout(quipTimer);
      quipTimer = setTimeout(() => {
        quipTimer = null;
        quipBubble = null;
        applyModeBubble();
        broadcast();
      }, 6600);
      applyModeBubble();
      broadcast();
    }
  }
  if (settings.bubbleAlways === true) return;
  showBubbleFor(6500, 'head');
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
/** 把宠物窗口夹在屏幕/工作区里：横向让立绘本体贴边，纵向头顶贴顶、脚贴任务栏 */
function clampPetPosition(nextX, nextY, edges) {
  const bounds = petWin.getBounds();
  const view = edges || contentEdges;
  const display = screen.getDisplayNearestPoint({
    x: Math.round(nextX) + Math.round(bounds.width / 2),
    y: Math.round(nextY) + 20,
  });
  const screenBounds = display.bounds;   // 物理屏幕，横向用来贴墙
  const workArea = display.workArea;     // 工作区，纵向不盖任务栏
  // 横向让立绘本体贴到屏幕最边，透明留白可以伸到屏幕外，看着像扒在墙上
  const left = view ? Number(view.left) : 0;
  const right = view && Number.isFinite(view.right) ? Number(view.right) : bounds.width;
  const xMin = screenBounds.x - left;
  const xMax = screenBounds.x + screenBounds.width - right;
  const clampedX = Math.min(Math.max(nextX, xMin), xMax);
  // 纵向按宠物本体算：头顶能贴屏幕顶，脚贴任务栏
  const petTop = view && Number.isFinite(view.top) ? view.top : 0;
  const petBottom = view && Number.isFinite(view.bottom) ? view.bottom : bounds.height;
  const minY = workArea.y - petTop + 2;
  const maxY = Math.max(minY, workArea.y + workArea.height - petBottom - 2);
  const clampedY = Math.min(Math.max(nextY, minY), maxY);
  return { x: Math.round(clampedX), y: Math.round(clampedY) };
}

ipcMain.on('pet:move-by', (_event, delta) => {
  if (!petWin || petWin.isDestroyed() || !delta) return;
  // 用户自己动手拖，就交给他，不再自动躲
  abortDodge(false);
  const [x, y] = petWin.getPosition();
  const pos = clampPetPosition(x + (Number(delta.dx) || 0), y + (Number(delta.dy) || 0));
  if (process.env.PET_DEBUG === '1') console.error(`[move] d=${delta.dx},${delta.dy} -> ${pos.x},${pos.y}`);
  petWin.setPosition(pos.x, pos.y);
});

// 拖动跟手：渲染层发的是「相对按下点的总位移」，窗口位置 = 按下时位置 + 总位移。
// 以前每帧发增量、主进程四舍五入，高分屏上每帧丢零点几个像素，拖着就越来越偏。
ipcMain.on('pet:drag-move', (_event, delta) => {
  if (!petWin || petWin.isDestroyed() || !delta || !dragStartPos) return;
  abortDodge(false);
  if (!dragMoved) {
    dragMoved = true;
    // 真的拖起来了才退出扒墙姿势，按下去那一下不变形
    clearCling();
  }
  const pos = clampPetPosition(
    dragStartPos.x + (Number(delta.dx) || 0),
    dragStartPos.y + (Number(delta.dy) || 0),
    dragEdges,
  );
  // 每次移动都写一行日志很拖速度，只每隔 20 次打一条
  if (process.env.PET_DEBUG === '1' && (dragMoveLogCount += 1) % 20 === 0) console.error(`[drag] move -> ${pos.x},${pos.y}`);
  petWin.setPosition(pos.x, pos.y);
});

app.on('window-all-closed', () => app.quit());
app.on('before-quit', () => {
  stopAppWatcher();
  clearInterval(typingTimer);
  clearInterval(visibilityTimer);
  clearInterval(hitTimer);
  clearTimeout(autoMoveTimer);
  clearTimeout(bubbleTempTimer);
  clearTimeout(bubbleFollowTimer);
  clearTimeout(refreshOneShot);
  stopNotifyWatch();
  stopTraeWatch();
  stopJumpBridge();
  stopRoundWatch();
  clearInterval(alertWatchTimer);
  clearTimeout(roundBubbleTimer);
  clearTimeout(alertTimer);
  clearTimeout(quipTimer);
});
