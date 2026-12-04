'use strict';
/** 设置与缓存的本地读写。 */
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  position: null,        // { x, y }
  refreshSeconds: 30,    // 刷新间隔
  quiet: false,          // 安静模式：不主动冒泡
  lowBalance: 100,       // Trae 剩余积分提醒线（分）
  lowBalanceDsh: 50,     // DSH 余额提醒线（元）
  expireWarnDays: 3,     // 几天内过期要提醒
  lastNotifyKey: '',     // 旧版当天提醒标记（保留兼容）
  // 提醒与音效（右键菜单「提醒与音效」里改）
  lowAlertOn: true,      // 余额/积分过低提醒
  budgetOn: true,        // 今日预算提醒
  budgetDsh: 10,         // DSH 今日花费提醒线（元）
  budgetTrae: 500,       // Trae 今日积分提醒线（分）
  peakNotifyOn: true,    // DSH 峰谷切换提醒
  roundTaskSoundOn: true, // 每轮结束播一声
  roundBubbleSeconds: 9,  // 每轮气泡停留秒数
  quipsOn: true,          // 点桌宠随机台词
  lastAlertKeys: { day: '', keys: {} }, // 当天已经提醒过的项，跨天自动清空
  panelSize: null,
  skin: 'whale',         // 当前皮肤
  size: 'medium',        // 人物大小：small / medium / large
  bubbleAlways: false,   // 气泡常驻（默认关：只在点击、提醒、定时冒泡时出现）
  bubbleIntervalOn: true,      // 定时主动冒泡
  bubbleIntervalMinutes: 5,     // 每隔几分钟冒一次
  bubblePolicyVersion: 2,       // 气泡策略版本，用来把老的“常驻”迁移成“偶尔冒”
  followTrae: true,      // 跟随 Trae 显示/隐藏
  autoStart: false,      // 开机自动启动
  dodgeTyping: false,    // 躲打字（默认关：桌宠别自己从边上跑来跑去）
  movePolicyVersion: 2,  // 移动策略版本，用来把老的“默认躲打字”关掉
  sound: true,           // 交互音效
  notifyOn: true,        // DSH 要授权/要选择时提醒（读会话日志，不改 DSH）
  roundNotifyOn: true,   // 每轮 DSH 结束弹一次本轮花费
  mode: 'auto',          // 形态：auto 跟随前台 / trae 积分 / dsh DSH 记账
  // 气泡显示哪些数据（右键菜单「显示内容」里逐项开关）
  fields: {
    dsh: { balance: true, today: true, lastRound: true, peak: true, week: false },
    trae: { remaining: true, today: true, session: true, project: true, expiring: false },
  },
};

function createStore(dataDir) {
  const settingsFile = path.join(dataDir, 'settings.json');
  const cacheFile = path.join(dataDir, 'cache.json');
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8')) || {};
  } catch {
    // 首次运行没有设置文件，用默认值
  }
  let settings = { ...DEFAULTS, ...saved };
  // fields 是嵌套对象，浅合并会把默认项整个替换掉，这里按组补齐
  settings.fields = {
    dsh: { ...DEFAULTS.fields.dsh, ...(saved.fields && saved.fields.dsh) },
    trae: { ...DEFAULTS.fields.trae, ...(saved.fields && saved.fields.trae) },
  };

  function ensureDir() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
    } catch {
      // 目录已存在或没权限，忽略
    }
  }

  function persist() {
    ensureDir();
    try {
      fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2), 'utf8');
    } catch {
      // 写失败也不影响运行
    }
  }

  // 老版本默认“气泡常驻”，这一版改成“平时不显示、只在需要时冒一下”。
  // 迁移只做一次：之后用户自己在菜单里打开常驻就不会再被改回去。
  if (!(Number(saved.bubblePolicyVersion) >= 2)) {
    settings.bubbleAlways = false;
    settings.bubblePolicyVersion = 2;
    persist();
  }

  // 老版本默认开着“躲打字”，会自己从屏幕边跑回中间；这一版默认关掉，改由菜单手动开。
  if (!(Number(saved.movePolicyVersion) >= 2)) {
    settings.dodgeTyping = false;
    settings.movePolicyVersion = 2;
    persist();
  }

  return {
    getSettings() {
      return { ...settings };
    },
    setSettings(patch) {
      settings = { ...settings, ...patch };
      persist();
      return { ...settings };
    },
    readCache() {
      try {
        return JSON.parse(fs.readFileSync(cacheFile, 'utf8'));
      } catch {
        return null;
      }
    },
    writeCache(data) {
      ensureDir();
      try {
        fs.writeFileSync(cacheFile, JSON.stringify(data, null, 2), 'utf8');
      } catch {
        // 写失败不影响运行
      }
    },
  };
}

module.exports = { createStore, DEFAULTS };