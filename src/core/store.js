'use strict';
/** 设置与缓存的本地读写。 */
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  position: null,        // { x, y }
  refreshSeconds: 30,    // 刷新间隔
  quiet: false,          // 安静模式：不主动冒泡
  lowBalance: 100,       // 余额提醒线
  expireWarnDays: 3,     // 几天内过期要提醒
  lastNotifyKey: '',     // 当天已提醒过的标记
  panelSize: null,
  skin: 'whale',         // 当前皮肤
  size: 'medium',        // 人物大小：small / medium / large
  bubbleAlways: true,    // 气泡常驻
  followTrae: true,      // 跟随 Trae 显示/隐藏
  autoStart: false,      // 开机自动启动
  dodgeTyping: true,     // 敲键盘太猛时躲到屏幕边蹲着
  sound: true,           // 交互音效
};

function createStore(dataDir) {
  const settingsFile = path.join(dataDir, 'settings.json');
  const cacheFile = path.join(dataDir, 'cache.json');
  let settings = { ...DEFAULTS };

  try {
    settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile, 'utf8')) };
  } catch {
    // 首次运行没有设置文件，用默认值
  }

  function ensureDir() {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
    } catch {
      // 目录已存在或没权限，忽略
    }
  }

  return {
    getSettings() {
      return { ...settings };
    },
    setSettings(patch) {
      settings = { ...settings, ...patch };
      ensureDir();
      try {
        fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2), 'utf8');
      } catch {
        // 写失败不影响运行
      }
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
