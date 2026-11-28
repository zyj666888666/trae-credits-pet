'use strict';
/**
 * 极简功能模块注册表。
 * 每个模块是一个对象：{ id, name, refresh(ctx), bubble(state, ctx), panel(state, ctx) }
 * 以后加番茄钟之类的功能，只要写一个模块并注册进来。
 */
function createRegistry() {
  const modules = new Map();

  return {
    register(plugin) {
      if (!plugin || !plugin.id) throw new Error('模块缺少 id');
      modules.set(plugin.id, plugin);
    },
    get(id) {
      return modules.get(id);
    },
    list() {
      return [...modules.values()];
    },
    async refreshAll(ctx) {
      const result = {};
      for (const plugin of modules.values()) {
        try {
          result[plugin.id] = await plugin.refresh(ctx);
        } catch (e) {
          result[plugin.id] = { ok: false, reason: 'exception', message: e && e.message };
        }
      }
      return result;
    },
  };
}

module.exports = { createRegistry };
