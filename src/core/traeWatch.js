'use strict';
/**
 * 观察 Trae / DSH Desktop：两个窗口是否可见、当前前台窗口属于谁。
 * 首选 Win32（user32/kernel32）直接查，开销几乎为零；
 * 万一这台机器加载不了 koffi，再退回常驻 PowerShell。
 */
const { spawn } = require('child_process');

const POLL_MS = 1200;
const TRAE_EXE = 'trae cn.exe';
const DSH_EXE = 'dsh desktop beta.exe';
const GWL_EXSTYLE = -20;
const EX_TOOLWINDOW = 0x00000080;
const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;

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
      GetForegroundWindow: user32.func('void* GetForegroundWindow()'),
      GetWindowThreadProcessId: user32.func('uint32 GetWindowThreadProcessId(void* hwnd, _Out_ uint32* pid)'),
      IsWindowVisible: user32.func('bool IsWindowVisible(void* hwnd)'),
      IsIconic: user32.func('bool IsIconic(void* hwnd)'),
      GetWindowTextLengthW: user32.func('int GetWindowTextLengthW(void* hwnd)'),
      GetWindowLongW: user32.func('int32 GetWindowLongW(void* hwnd, int index)'),
      OpenProcess: kernel32.func('void* OpenProcess(uint32 access, bool inherit, uint32 pid)'),
      QueryFullProcessImageNameW: kernel32.func('bool QueryFullProcessImageNameW(void* process, uint32 flags, _Out_ uint16* buf, _Inout_ uint32* size)'),
      CloseHandle: kernel32.func('bool CloseHandle(void* handle)'),
      proto: koffi.proto('bool WatchEnumWindowsProc(void* hwnd, intptr_t lParam)'),
    };
  } catch (e) {
    console.error('[watch] Win32 接口加载失败', e && e.message);
    return null;
  }

  const pidNames = new Map();
  let callback = null;
  const found = { [TRAE_EXE]: false, [DSH_EXE]: false };
  const visible = { [TRAE_EXE]: false, [DSH_EXE]: false };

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
      const name = exeNameOf(pid[0]);
      if (!Object.prototype.hasOwnProperty.call(found, name)) return true;
      found[name] = true;
      if (api.IsWindowVisible(hwnd) && !api.IsIconic(hwnd)) visible[name] = true;
      return true;
    }, koffi.pointer(api.proto));
    return callback;
  }

  function stateOf(exe) {
    if (!found[exe]) return 'none';
    return visible[exe] ? 'visible' : 'hidden';
  }

  return {
    probe() {
      found[TRAE_EXE] = false;
      found[DSH_EXE] = false;
      visible[TRAE_EXE] = false;
      visible[DSH_EXE] = false;
      api.EnumWindows(ensureCallback(), 0);
      let foreground = '';
      try {
        const hwnd = api.GetForegroundWindow();
        if (hwnd) {
          const pid = [0];
          api.GetWindowThreadProcessId(hwnd, pid);
          foreground = exeNameOf(pid[0]);
        }
      } catch {
        // 拿不到前台窗口就留空
      }
      return { trae: stateOf(TRAE_EXE), dsh: stateOf(DSH_EXE), foreground };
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

/* ---------- PowerShell 兜底（探针不可用时才用） ---------- */

const SCRIPT = `
$ErrorActionPreference = 'SilentlyContinue'
$sig = '[DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid); [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h); [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);'
Add-Type -MemberDefinition $sig -Name W -Namespace P | Out-Null
while ($true) {
  $fg = ''
  try {
    $h = [P.W]::GetForegroundWindow()
    if ($h -ne [IntPtr]::Zero) {
      $procId = 0
      [void][P.W]::GetWindowThreadProcessId($h, [ref]$procId)
      $p = Get-Process -Id $procId -ErrorAction SilentlyContinue
      if ($p) { $fg = $p.ProcessName + '.exe' }
    }
  } catch {}
  $trae = 'none'; $dsh = 'none'
  foreach ($p in @(Get-Process -Name 'Trae CN' -ErrorAction SilentlyContinue)) {
    if ($p.MainWindowHandle -ne 0) {
      if ([P.W]::IsWindowVisible($p.MainWindowHandle) -and -not [P.W]::IsIconic($p.MainWindowHandle)) { $trae = 'visible' } elseif ($trae -eq 'none') { $trae = 'hidden' }
    }
  }
  foreach ($p in @(Get-Process -Name 'DSH Desktop Beta' -ErrorAction SilentlyContinue)) {
    if ($p.MainWindowHandle -ne 0) {
      if ([P.W]::IsWindowVisible($p.MainWindowHandle) -and -not [P.W]::IsIconic($p.MainWindowHandle)) { $dsh = 'visible' } elseif ($dsh -eq 'none') { $dsh = 'hidden' }
    }
  }
  (@{ trae = $trae; dsh = $dsh; foreground = $fg } | ConvertTo-Json -Compress)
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
  child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', SCRIPT], { windowsHide: true });

  let buffer = '';
  if (child.stdout) {
    child.stdout.on('data', (chunk) => {
      buffer += chunk.toString();
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';
      for (const line of lines) {
        const value = line.trim();
        if (!value.startsWith('{')) continue;
        try {
          const parsed = JSON.parse(value);
          if (parsed && parsed.trae !== undefined) onStateRef(parsed);
        } catch {
          // 半截 JSON 就丢掉
        }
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
 * @param {(info:{trae:'visible'|'hidden'|'none', dsh:'visible'|'hidden'|'none', foreground:string}) => void} onState
 */
function startAppWatcher(onState) {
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

function stopAppWatcher() {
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

module.exports = { startAppWatcher, stopAppWatcher };
