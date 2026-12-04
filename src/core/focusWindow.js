'use strict';
/**
 * 把某个 App 的主窗口叫回前台。用在「等你授权 / 做选择」时点一下桌宠：
 * 直接把 DSH 切出来，省得自己去任务栏找。
 * 用 user32 找目标 exe 最大的可见窗口，ShowWindow 还原 + 抢前台；
 * 系统有时拦 SetForegroundWindow，就先按一下 Alt 再抢，或者用 SwitchToThisWindow 兜底。
 */
const TRAE_EXE = 'trae cn.exe';
const DSH_EXE = 'dsh desktop beta.exe';
const GWL_EXSTYLE = -20;
const EX_TOOLWINDOW = 0x00000080;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const SW_RESTORE = 9;
const SW_MINIMIZE = 6;
const VK_MENU = 0x12;
const VK_CONTROL = 0x11;
const VK_J = 0x4a;
const KEYEVENTF_KEYUP = 0x0002;

function createWin32Focus() {
  let koffi;
  try {
    koffi = require('koffi');
  } catch {
    return null;
  }

  let api;
  try {
    const user32 = koffi.load('user32.dll');
    const kernel32 = koffi.load('kernel32.dll');
    api = {
      EnumWindows: user32.func('bool EnumWindows(void* cb, intptr_t lParam)'),
      GetWindowThreadProcessId: user32.func('uint32 GetWindowThreadProcessId(void* hwnd, _Out_ uint32* pid)'),
      GetForegroundWindow: user32.func('void* GetForegroundWindow()'),
      IsWindowVisible: user32.func('bool IsWindowVisible(void* hwnd)'),
      IsIconic: user32.func('bool IsIconic(void* hwnd)'),
      GetWindowTextLengthW: user32.func('int GetWindowTextLengthW(void* hwnd)'),
      GetWindowTextW: user32.func('int GetWindowTextW(void* hwnd, _Out_ uint16* buf, int max)'),
      GetWindowLongW: user32.func('int32 GetWindowLongW(void* hwnd, int index)'),
      GetWindowRect: user32.func('bool GetWindowRect(void* hwnd, _Out_ int* rect)'),
      ShowWindow: user32.func('bool ShowWindow(void* hwnd, int cmd)'),
      BringWindowToTop: user32.func('bool BringWindowToTop(void* hwnd)'),
      SetForegroundWindow: user32.func('bool SetForegroundWindow(void* hwnd)'),
      AttachThreadInput: user32.func('bool AttachThreadInput(uint32 idAttach, uint32 idAttachTo, bool attach)'),
      SetWindowPos: user32.func('bool SetWindowPos(void* hwnd, void* after, int x, int y, int cx, int cy, uint32 flags)'),
      GetCurrentThreadId: kernel32.func('uint32 GetCurrentThreadId()'),
      SwitchToThisWindow: user32.func('void SwitchToThisWindow(void* hwnd, bool altTab)'),
      keybd_event: user32.func('void keybd_event(uint8 bVk, uint8 bScan, uint32 dwFlags, intptr_t dwExtraInfo)'),
      Sleep: kernel32.func('void Sleep(uint32 ms)'),
      OpenProcess: kernel32.func('void* OpenProcess(uint32 access, bool inherit, uint32 pid)'),
      QueryFullProcessImageNameW: kernel32.func('bool QueryFullProcessImageNameW(void* process, uint32 flags, _Out_ uint16* buf, _Inout_ uint32* size)'),
      CloseHandle: kernel32.func('bool CloseHandle(void* handle)'),
      proto: koffi.proto('bool FocusEnumWindowsProc(void* hwnd, intptr_t lParam)'),
    };
  } catch (e) {
    console.error('[focus] Win32 接口加载失败', e && e.message);
    return null;
  }

  const pidNames = new Map();
  let callback = null;
  let collect = [];

  function exeNameOf(pid) {
    if (pidNames.has(pid)) return pidNames.get(pid);
    let name = '';
    try {
      const handle = api.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid);
      if (handle) {
        const buf = new Uint16Array(512);
        const size = [512];
        if (api.QueryFullProcessImageNameW(handle, 0, buf, size)) {
          const full = Buffer.from(buf.buffer, 0, size[0] * 2).toString('utf16le');
          name = full.slice(full.lastIndexOf('\\') + 1).toLowerCase();
        }
        api.CloseHandle(handle);
      }
    } catch {
      // 权限不够就当作不是目标进程
    }
    pidNames.set(pid, name);
    return name;
  }

  function ensureCallback() {
    if (!callback) {
      callback = koffi.register((hwnd) => {
        try {
          if (api.GetWindowTextLengthW(hwnd) <= 0) return true;
          if (api.GetWindowLongW(hwnd, GWL_EXSTYLE) & EX_TOOLWINDOW) return true;
          if (!api.IsWindowVisible(hwnd)) return true;
          const pid = [0];
          api.GetWindowThreadProcessId(hwnd, pid);
          collect.push({ hwnd, pid: pid[0] });
        } catch {
          // 单个窗口查失败不影响其它窗口
        }
        return true;
      }, koffi.pointer(api.proto));
    }
    return callback;
  }

  function foregroundNow() {
    try {
      return api.GetForegroundWindow() || null;
    } catch {
      return null;
    }
  }

  function winTitle(hwnd) {
    try {
      const buf = new Uint16Array(512);
      const len = api.GetWindowTextW(hwnd, buf, 512);
      if (!len || len <= 0) return '';
      return Buffer.from(buf.buffer, 0, len * 2).toString('utf16le');
    } catch {
      return '';
    }
  }

  function windowRect(hwnd) {
    const rect = [0, 0, 0, 0];
    let area = 0;
    try {
      if (api.GetWindowRect(hwnd, rect)) {
        area = Math.max(0, rect[2] - rect[0]) * Math.max(0, rect[3] - rect[1]);
      }
    } catch {
      // 拿不到尺寸就按 0 算
    }
    return { x: rect[0], y: rect[1], w: rect[2] - rect[0], h: rect[3] - rect[1], area };
  }

  function listWindows() {
    collect = [];
    const windows = collect;
    try {
      api.EnumWindows(ensureCallback(), 0);
    } catch (e) {
      console.error('[focus] 枚举窗口失败', e && e.message);
      return [];
    }
    const out = [];
    for (const win of windows) {
      let iconic = true;
      try {
        iconic = api.IsIconic(win.hwnd);
      } catch {
        // 查不到就当没最小化
      }
      out.push({
        hwnd: win.hwnd,
        pid: win.pid,
        exe: exeNameOf(win.pid),
        title: winTitle(win.hwnd),
        iconic,
        ...windowRect(win.hwnd),
      });
    }
    return out;
  }

  function activate(hwnd) {
    const target = hwnd;
    if (!target) return false;
    if (foregroundNow() === target) return true;
    try {
      api.ShowWindow(target, SW_RESTORE);
    } catch {
      // 继续走兜底
    }
    // 标准做法：临时把自己和前台的输入队列接一起，绕过「前台锁定」
    try {
      const fg = foregroundNow();
      const fgThread = fg ? api.GetWindowThreadProcessId(fg, [0]) : 0;
      const myThread = api.GetCurrentThreadId();
      let attached = false;
      if (fgThread && fgThread !== myThread) {
        attached = api.AttachThreadInput(myThread, fgThread, true);
      }
      try {
        api.BringWindowToTop(target);
        api.SetForegroundWindow(target);
      } finally {
        if (attached) {
          try {
            api.AttachThreadInput(myThread, fgThread, false);
          } catch {
            // 忽略
          }
        }
      }
    } catch {
      // 继续走兜底
    }
    if (foregroundNow() !== target) {
      // 模拟按一下 Alt 解除「前台锁定」再抢一次
      try {
        api.keybd_event(VK_MENU, 0, 0, 0);
        api.keybd_event(VK_MENU, 0, KEYEVENTF_KEYUP, 0);
        api.SetForegroundWindow(target);
      } catch {
        // 忽略
      }
    }
    if (foregroundNow() !== target) {
      try {
        api.SwitchToThisWindow(target, true);
      } catch {
        // 忽略
      }
    }
    if (foregroundNow() !== target) {
      // 最后一招：先最小化再还原，Windows 会把它当成一次正常的还原操作顶到前面
      try {
        api.ShowWindow(target, SW_MINIMIZE);
        api.ShowWindow(target, SW_RESTORE);
      } catch {
        // 忽略
      }
    }
    if (foregroundNow() !== target) {
      // 还不行就置顶一下再取消，至少让它跳到眼前
      try {
        api.SetWindowPos(target, -1, 0, 0, 0, 0, 0x0001 | 0x0002);
        api.SetWindowPos(target, -2, 0, 0, 0, 0, 0x0001 | 0x0002);
        api.ShowWindow(target, SW_RESTORE);
      } catch {
        // 忽略
      }
    }
    return foregroundNow() === target;
  }

  return {
    listWindows,
    /** 把 exe 的主窗口叫到前台；找不到窗口返回 false */
    focus(exeName) {
      const want = String(exeName || '').toLowerCase();
      if (!want) return false;
      const mine = listWindows().filter((win) => win.exe === want);
      if (!mine.length) return false;
      // 优先没最小化的、面积大的（主窗口），避免抢到小浮窗
      mine.sort((a, b) => (a.iconic === b.iconic ? b.area - a.area : (a.iconic ? 1 : -1)));
      return activate(mine[0].hwnd);
    },
    /**
     * 按窗口标题里的关键词找 Trae 窗口，并把它叫到前台。
     * Trae 没给外部切对话的接口，退而求其次：切到「这个项目」的窗口。
     * 返回 { ok, title, hwnd }，没找到或没切成功 ok=false，调用方可以退回 focus(TRAE_EXE)。
     */
    focusByTitle(candidates, exeName) {
      const want = String(exeName || TRAE_EXE).toLowerCase();
      const words = (Array.isArray(candidates) ? candidates : [candidates])
        .map((item) => String(item || '').trim())
        .filter(Boolean);
      const mine = listWindows().filter((win) => win.exe === want && win.title);
      if (!mine.length) return { ok: false, title: '', hwnd: null };
      let best = null;
      let bestScore = -1;
      for (const win of mine) {
        // 标题尾巴都带「TRAE CN」，先摘掉，免得项目名叫 trae 时全被匹配上
        const cleanTitle = win.title.replace(/\s*[-|—]?\s*TRAE CN\s*$/i, '').trim();
        const titleLower = cleanTitle.toLowerCase();
        let score = -1;
        for (const word of words) {
          const lower = word.toLowerCase();
          if (!lower) continue;
          if (titleLower.indexOf(lower) < 0) continue;
          const prefix = titleLower.indexOf(lower) === 0 ? 8 : 0;
          score = Math.max(score, lower.length * 10 + prefix + (win.iconic ? 0 : 4));
        }
        if (score < 0) continue;   // 这个窗口标题没匹配上，不考虑
        if (score > bestScore || (score === bestScore && best && win.area > best.area)) {
          best = win;
          bestScore = score;
        }
      }
      if (!best) return { ok: false, title: '', hwnd: null };
      return { ok: activate(best.hwnd), title: best.title, hwnd: best.hwnd };
    },
    /** 前台窗口是不是这个 exe（用来确认按键会落在我想要的窗口上） */
    isForeground(exeName) {
      const want = String(exeName || '').toLowerCase();
      if (!want) return false;
      const fg = foregroundNow();
      if (!fg) return false;
      try {
        const pid = [0];
        api.GetWindowThreadProcessId(fg, pid);
        return exeNameOf(pid[0]) === want;
      } catch {
        return false;
      }
    },
    /**
     * 给前台窗口按一次 Ctrl+Alt+J：DSH 里的「跳到待处理会话」快捷键。
     * 只在 focus() 之后调用，确保按键落在 DSH 窗口上。
     */
    sendJumpKeys() {
      try {
        const tap = (vk, up) => api.keybd_event(vk, 0, up ? KEYEVENTF_KEYUP : 0, 0);
        tap(VK_CONTROL, false);
        tap(VK_MENU, false);
        api.Sleep(30);
        tap(VK_J, false);
        api.Sleep(30);
        tap(VK_J, true);
        api.Sleep(20);
        tap(VK_MENU, true);
        tap(VK_CONTROL, true);
        return true;
      } catch (e) {
        console.error('[focus] 发送跳转快捷键失败', e && e.message);
        return false;
      }
    },
    dispose() {
      if (!callback) return;
      try {
        koffi.unregister(callback);
      } catch {
        // 已经注销过
      }
      callback = null;
    },
  };
}

module.exports = { createWin32Focus, TRAE_EXE, DSH_EXE };
