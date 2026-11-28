'use strict';
/**
 * 观察 Trae 主窗口是否可见。
 * 首选 Win32（user32.dll）直接查窗口状态，常驻内存几乎为零；
 * 万一这台机器加载不了 koffi，再退回原来的常驻 PowerShell 方案。
 */
const { spawn } = require('child_process');

const POLL_MS = 1200;
const TARGET_EXE = 'trae cn.exe';
const GWL_EXSTYLE = -20;
const EX_TOOLWINDOW = 0x00000080;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

/* ---------- Win32 探针 ---------- */

function createWin32Probe() {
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
      IsWindowVisible: user32.func('bool IsWindowVisible(void* hwnd)'),
      IsIconic: user32.func('bool IsIconic(void* hwnd)'),
      GetWindowTextLengthW: user32.func('int GetWindowTextLengthW(void* hwnd)'),
      GetWindowLongW: user32.func('int32 GetWindowLongW(void* hwnd, int index)'),
      OpenProcess: kernel32.func('void* OpenProcess(uint32 access, bool inherit, uint32 pid)'),
      QueryFullProcessImageNameW: kernel32.func('bool QueryFullProcessImageNameW(void* process, uint32 flags, _Out_ uint16* buf, _Inout_ uint32* size)'),
      CloseHandle: kernel32.func('bool CloseHandle(void* handle)'),
      proto: koffi.proto('bool EnumWindowsProc(void* hwnd, intptr_t lParam)'),
    };
  } catch (e) {
    console.error('[watch] Win32 接口加载失败', e && e.message);
    return null;
  }

  const pidNames = new Map();
  let callback = null;
  let sawWindow = false;
  let sawVisible = false;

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
    if (callback) return callback;
    callback = koffi.register((hwnd) => {
      if (api.GetWindowTextLengthW(hwnd) <= 0) return true;
      if (api.GetWindowLongW(hwnd, GWL_EXSTYLE) & EX_TOOLWINDOW) return true;
      const pid = [0];
      api.GetWindowThreadProcessId(hwnd, pid);
      if (exeNameOf(pid[0]) !== TARGET_EXE) return true;
      sawWindow = true;
      if (api.IsWindowVisible(hwnd) && !api.IsIconic(hwnd)) sawVisible = true;
      return true;
    }, koffi.pointer(api.proto));
    return callback;
  }

  return {
    probe() {
      sawWindow = false;
      sawVisible = false;
      api.EnumWindows(ensureCallback(), 0);
      if (!sawWindow) return 'none';
      return sawVisible ? 'visible' : 'hidden';
    },
    dispose() {
      if (!callback) return;
      try {
        koffi.unregister(callback);
      } catch {
        // 已经注销过了
      }
      callback = null;
    },
  };
}

/* ---------- PowerShell 兜底（老方案，探针不可用时才用） ---------- */

const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$sig = '[DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);'
Add-Type -MemberDefinition $sig -Name W -Namespace P | Out-Null
while ($true) {
  $p = Get-Process -Name 'Trae CN' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1
  if (-not $p) {
    Write-Output 'none'
  } elseif ([P.W]::IsWindowVisible($p.MainWindowHandle) -and -not [P.W]::IsIconic($p.MainWindowHandle)) {
    Write-Output 'visible'
  } else {
    Write-Output 'hidden'
  }
  Start-Sleep -Milliseconds 1200
}
`;

let child = null;
let stopped = false;
let timer = null;
let probe = null;
let onStateRef = null;

function launchPowerShell() {
  if (stopped) return;
  child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], {
    windowsHide: true,
  });

  let buffer = '';
  if (child.stdout) {
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const value = line.trim();
        if (value === 'visible' || value === 'hidden' || value === 'none') onStateRef(value);
      }
    });
  }
  if (child.stderr) child.stderr.on('data', () => {});

  child.on('exit', () => {
    child = null;
    if (!stopped) setTimeout(launchPowerShell, 3000);
  });
}

function win32Tick() {
  if (stopped || !probe) return;
  let value;
  try {
    value = probe.probe();
  } catch (e) {
    // 探针失灵就退回 PowerShell，别影响跟随功能
    console.error('[watch] Win32 探针失效，退回 PowerShell', e && e.message);
    probe.dispose();
    probe = null;
    launchPowerShell();
    return;
  }
  onStateRef(value);
  timer = setTimeout(win32Tick, POLL_MS);
}

/**
 * @param {(state:'visible'|'hidden'|'none') => void} onState
 */
function startTraeWatcher(onState) {
  stopped = false;
  onStateRef = onState;
  probe = createWin32Probe();
  if (probe) {
    if (process.env.PET_DEBUG === '1') console.error('[watch] 使用 Win32 探针');
    win32Tick();
  } else {
    if (process.env.PET_DEBUG === '1') console.error('[watch] 退回 PowerShell');
    launchPowerShell();
  }
}

function stopTraeWatcher() {
  stopped = true;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (probe) {
    probe.dispose();
    probe = null;
  }
  if (child) {
    try {
      child.kill();
    } catch {
      // 已经退出
    }
    child = null;
  }
}

module.exports = { startTraeWatcher, stopTraeWatcher };
