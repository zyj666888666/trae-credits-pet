'use strict';
/**
 * 识别 Trae 当前打开的项目文件夹，并按项目累计积分消耗。
 * Trae 的用量接口不按项目拆分，所以只能从桌宠开始运行后按余额增量记账。
 */
const fs = require('fs');
const path = require('path');
const { getTraeRoot } = require('./auth');

function dayKeyOf(ms) {
  const d = new Date(ms);
  const pad = (v) => String(v).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function round2(value) {
  return Math.round(value * 100) / 100;
}

/** 找到最近活跃的 Trae 工作区文件夹 */
function findCurrentProject() {
  const base = path.join(getTraeRoot(), 'User', 'workspaceStorage');
  let dirs;
  try {
    dirs = fs.readdirSync(base, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch {
    return null;
  }

  let newest = null;
  for (const dir of dirs) {
    const dbFile = path.join(base, dir.name, 'state.vscdb');
    try {
      const stat = fs.statSync(dbFile);
      if (!newest || stat.mtimeMs > newest.mtime) newest = { dir: dir.name, mtime: stat.mtimeMs };
    } catch {
      // 没有状态库的目录跳过
    }
  }
  if (!newest) return null;

  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(path.join(base, newest.dir, 'workspace.json'), 'utf8'));
  } catch {
    return null;
  }

  const uri = raw.folder || raw.workspace || '';
  if (!uri) return null;
  let decoded = uri.replace(/^file:\/\//, '');
  try {
    decoded = decodeURIComponent(decoded);
  } catch {
    // 保持原样
  }
  // file:///d%3A/... 去掉开头多出来的斜杠
  if (/^\/[a-zA-Z]:/.test(decoded)) decoded = decoded.slice(1);
  decoded = decoded.replace(/\//g, path.sep);
  return { path: decoded, name: path.basename(decoded) || decoded };
}

/**
 * 项目用量账本。
 * 每次刷新时把「已用积分」的增量记到当前项目名下。
 */
function createProjectUsage(file) {
  let data = { lastConsumed: null, lastProject: '', projects: {}, daily: {} };
  try {
    const loaded = JSON.parse(fs.readFileSync(file, 'utf8'));
    data = {
      ...data,
      ...loaded,
      projects: (loaded && loaded.projects) || {},
      daily: (loaded && loaded.daily) || {},
    };
  } catch {
    // 首次运行
  }

  function save() {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(data, null, 2), 'utf8');
    } catch {
      // 写失败不影响运行
    }
  }

  return {
    /**
     * @param {number} consumed 当前累计已用积分
     * @param {{path:string, name:string}|null} project 当前项目
     * @param {number} [at] 时间戳
     */
    observe(consumed, project, at = Date.now()) {
      const value = Number(consumed);
      if (!Number.isFinite(value)) return;
      const projectPath = project && project.path ? project.path : '';

      if (data.lastConsumed !== null) {
        const delta = value - data.lastConsumed;
        if (delta > 0) {
          const key = dayKeyOf(at);
          data.daily[key] = round2((data.daily[key] || 0) + delta);

          if (projectPath && projectPath === data.lastProject) {
            const record = data.projects[projectPath] || { name: project.name, used: 0, since: at };
            record.used = round2(record.used + delta);
            record.updatedAt = at;
            record.name = project.name || record.name;
            data.projects[projectPath] = record;
          }
        }
      }

      if (projectPath && !data.projects[projectPath]) {
        data.projects[projectPath] = { name: project.name, used: 0, since: at, updatedAt: at };
      }

      // 只保留最近 30 天的账
      const keys = Object.keys(data.daily).sort();
      while (keys.length > 30) {
        delete data.daily[keys.shift()];
      }

      data.lastConsumed = value;
      data.lastProject = projectPath;
      save();
    },

    /** 今天用了多少 */
    getToday(at = Date.now()) {
      return data.daily[dayKeyOf(at)] || 0;
    },

    /** 最近几天的用量，按日期升序 */
    getDailySeries(days = 7, at = Date.now()) {
      const out = [];
      for (let i = days - 1; i >= 0; i--) {
        const key = dayKeyOf(at - i * 86400000);
        out.push({ date: key, used: data.daily[key] || 0 });
      }
      return out;
    },

    /** 某个项目累计用了多少 */
    getUsed(projectPath) {
      if (!projectPath) return null;
      const record = data.projects[projectPath];
      return record ? record.used : 0;
    },

    getSince(projectPath) {
      if (!projectPath) return null;
      const record = data.projects[projectPath];
      return record ? record.since : null;
    },
  };
}

module.exports = { findCurrentProject, createProjectUsage };
