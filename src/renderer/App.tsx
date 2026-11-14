/** DevDeck 面板：栅格布局 + 明暗变量 + 右侧日志（定稿 dir-4-final 的实现）。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AppLogLine,
  ImportPreview,
  ImportService,
  McpInfo,
  Platform,
  ServiceAction,
  ServiceView,
  Settings,
  Snapshot,
  ViewShortcuts,
} from '../shared/types';
import { api } from './api';
import CleanupView from './cleanup/CleanupView';
import CleanupSettingsPanel from './cleanup/CleanupSettingsPanel';

type View = 'panel' | 'cleanup' | 'settings';

interface Toast {
  text: string;
  bad?: boolean;
}

function clockText(date: Date): string {
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function stateClass(svc: ServiceView): string {
  if (svc.state === 'running') return 'g';
  if (svc.state === 'error') return 'e';
  if (svc.state === 'starting' || svc.state === 'stopping') return svc.state;
  if (svc.state === 'blocked') return 'blocked';
  return 'd';
}

const SPECIAL_KEYS: Record<string, string> = {
  Space: 'Space',
  Escape: 'Escape',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'ArrowUp',
  ArrowDown: 'ArrowDown',
  ArrowLeft: 'ArrowLeft',
  ArrowRight: 'ArrowRight',
  Minus: 'Minus',
  Equal: 'Equal',
  Comma: 'Comma',
  Period: 'Period',
  Slash: 'Slash',
  Semicolon: 'Semicolon',
  Quote: 'Quote',
  Backquote: 'Backquote',
  BracketLeft: 'BracketLeft',
  BracketRight: 'BracketRight',
  Backslash: 'Backslash',
};

type ComboEvent = Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>;

/** 把「按下的一下」翻译成 Alt+Shift+D 这种写法；只按修饰键返回 null */
function comboFromEvent(event: ComboEvent): string | null {
  if (/^(Control|Alt|Shift|Meta)(Left|Right)$/.test(event.code)) return null;
  const mods: string[] = [];
  if (event.ctrlKey) mods.push('Ctrl');
  if (event.altKey) mods.push('Alt');
  if (event.shiftKey) mods.push('Shift');
  if (event.metaKey) mods.push('Super');
  const code = event.code;
  let key: string | undefined;
  if (/^Key[A-Z]$/.test(code)) key = code.slice(3);
  else if (/^Digit[0-9]$/.test(code)) key = code.slice(5);
  else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) key = code;
  else key = SPECIAL_KEYS[code];
  if (!key) return null;
  return [...mods, key].join('+');
}

/** 设置页把规范名 Super 显示成 macOS 用户熟悉的 Cmd。 */
function shortcutLabel(spec: string, platform: Platform): string {
  return platform === 'macos' ? spec.replace(/\bSuper\b/g, 'Cmd') : spec;
}

/** 视图切换快捷键的出厂默认：Windows 用 Ctrl（Win+数字是系统任务栏），其余用 Super。 */
function defaultViewShortcuts(platform: Platform): ViewShortcuts {
  const m = platform === 'windows' ? 'Ctrl' : 'Super';
  return { panel: `${m}+1`, cleanup: `${m}+2`, settings: `${m}+3` };
}

const VIEW_KEYS = [
  { key: 'panel', label: '服务' },
  { key: 'cleanup', label: '清理' },
  { key: 'settings', label: '设置' },
] as const;

/** 修饰键别名归一化，容错手改过的配置（Cmd/Meta/Win→Super、Control→Ctrl、Option→Alt）。 */
const MOD_ALIASES: Record<string, string> = {
  ctrl: 'ctrl', control: 'ctrl',
  alt: 'alt', option: 'alt',
  shift: 'shift',
  super: 'super', meta: 'super', cmd: 'super', win: 'super',
};
function normSpec(spec: string): string {
  return spec
    .split('+')
    .map((t) => {
      const low = t.trim().toLowerCase();
      return MOD_ALIASES[low] ?? low;
    })
    .join('+');
}

/** 拆成「修饰键集合 + 主键」，修饰键顺序无关（手改配置可能写成 Super+Shift+K）。 */
function splitSpec(s: string): { mods: string[]; key: string } {
  const parts = normSpec(s).split('+');
  return { mods: parts.slice(0, -1).sort(), key: parts[parts.length - 1] };
}

/** 两个 spec 是否等价（别名归一 + 修饰键顺序无关）。 */
function specEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  const x = splitSpec(a);
  const y = splitSpec(b);
  return x.key === y.key && x.mods.length === y.mods.length && x.mods.every((m, i) => m === y.mods[i]);
}

/** 把按下的键翻成规范写法，和配置里的 spec 比较。 */
function eventMatchesSpec(event: ComboEvent, spec: string): boolean {
  const got = comboFromEvent(event);
  return !!got && specEquals(got, spec);
}

/** 视图快捷键必须带修饰键（裸字母会跟打字/搜索打架）；功能键可裸用。 */
function validViewSpec(spec: string): boolean {
  return /(Ctrl|Alt|Shift|Super)\+/.test(spec) || /^F([1-9]|1[0-9]|2[0-4])$/.test(spec);
}

function prettyUrl(url: string): string {
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '');
}

const HIGHLIGHT = /(https?:\/\/\S+|\b(?:ready|listening|compiled|hmr update|200|201|304|error|ERR!|failed)\b)/g;
const GOOD = new Set(['ready', 'listening', 'compiled', 'hmr update', '200', '201', '304']);
const BAD = new Set(['error', 'ERR!', 'failed']);

function renderLogLine(line: string, index: number) {
  const parts = line.split(HIGHLIGHT);
  return (
    <div key={index}>
      {parts.map((part, i) => {
        if (!part) return null;
        if (/^https?:\/\//.test(part)) {
          return (
            <span className="b" key={i}>
              {part}
            </span>
          );
        }
        if (GOOD.has(part)) {
          return (
            <span className="g" key={i}>
              {part}
            </span>
          );
        }
        if (BAD.has(part)) {
          return (
            <span key={i} style={{ color: 'var(--red)' }}>
              {part}
            </span>
          );
        }
        return <span key={i}>{part}</span>;
      })}
    </div>
  );
}

const STATE_LABEL: Record<string, string> = {
  stopped: '已停止',
  starting: '启动中',
  running: '运行中',
  stopping: '停止中',
  error: '错误',
  unavailable: '不可用',
  blocked: '端口被占用',
};

function hms(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

function stateText(svc: Snapshot['groups'][number]['services'][number]) {
  // 头部只放状态词：端口在下面每一行里已经有了，别再重复一遍。
  return STATE_LABEL[svc.state] ?? svc.state;
}

function fmtMem(bytes?: number): string {
  if (!bytes || bytes <= 0) return '';
  const mb = bytes / 1024 / 1024;
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)}G`;
  if (mb >= 100) return `${Math.round(mb)}M`;
  return `${mb.toFixed(mb >= 10 ? 0 : 1)}M`;
}

/** 行内实时占用：CPU 百分比 + 内存。未运行时留空。 */
function usageText(svc: ServiceView): string {
  const cpu = typeof svc.cpuPct === 'number' ? `${svc.cpuPct >= 10 ? Math.round(svc.cpuPct) : svc.cpuPct.toFixed(1)}%` : '';
  const mem = fmtMem(svc.memBytes);
  return [cpu, mem].filter(Boolean).join(' · ');
}

interface Conflict {
  id: string;
  name: string;
  port?: number;
  pids: number[];
}

/** MCP 工具 → 一句话用途（后端给的是 devdeck_* 前缀的全名） */
const MCP_TOOL_NOTE: Record<string, string> = {
  overview: '看总览',
  start: '启动',
  stop: '停止',
  restart: '重启',
  logs: '看日志',
  refresh: '重扫',
  open_panel: '弹面板',
  config: '读写设置',
};

function mcpToolNote(name: string): string {
  return MCP_TOOL_NOTE[name.replace(/^devdeck_/, '')] ?? '';
}

/** clipboard API 在旧 webview / 非 https 下会失败，退回 execCommand */
function fallbackCopy(text: string): boolean {
  const el = document.createElement('textarea');
  el.value = text;
  el.setAttribute('readonly', '');
  el.style.position = 'fixed';
  el.style.opacity = '0';
  document.body.appendChild(el);
  el.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(el);
  return ok;
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 落到 execCommand 兜底 */
  }
  return fallbackCopy(text);
}

export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false,
  );
  const [view, setView] = useState<View>('panel');
  const [selected, setSelected] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [multi, setMulti] = useState<Record<string, string[]>>({});
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<Toast | null>(null);
  const [now, setNow] = useState(() => new Date());
  const [conflict, setConflict] = useState<Conflict | null>(null);
  /** 「新增项目」扫描结果：先让用户勾选要注册的服务，再写 devdeck.json。 */
  const [importDraft, setImportDraft] = useState<
    (ImportPreview & { dir: string; picked: Set<string> }) | null
  >(null);
  // MCP：底栏状态徽标 + 「MCP 接入」说明弹窗
  const [mcp, setMcp] = useState<McpInfo | null>(null);
  const [mcpOpen, setMcpOpen] = useState(false);
  const [mcpCopied, setMcpCopied] = useState(false);
  const [query, setQuery] = useState('');
  const [onlyRunning, setOnlyRunning] = useState(false);

  const [collapsed, setCollapsed] = useState<Record<string, boolean>>(() => {
    try {
      const raw = window.localStorage.getItem('devdeck.collapsed');
      return raw ? (JSON.parse(raw) as Record<string, boolean>) : {};
    } catch {
      return {};
    }
  });
  useEffect(() => {
    try {
      window.localStorage.setItem('devdeck.collapsed', JSON.stringify(collapsed));
    } catch {
      /* 隐私模式之类的存不了就算了 */
    }
  }, [collapsed]);

  // 左右分栏宽度、左下 DevDeck 日志高度 —— 都记得住
  const [listW, setListW] = useState(() => {
    const saved = Number(window.localStorage.getItem('devdeck.listW'));
    return Number.isFinite(saved) && saved >= 460 ? Math.min(saved, 900) : 560;
  });
  const [appH, setAppH] = useState(() => {
    const saved = window.localStorage.getItem('devdeck.appH');
    const n = Number(saved);
    return saved !== null && Number.isFinite(n) && n >= 96 ? Math.min(n, 460) : 190;
  });
  const [sideOpen, setSideOpen] = useState(true);
  const [appLog, setAppLog] = useState<AppLogLine[]>([]);
  const [sideTab, setSideTab] = useState<'svc' | 'app'>('app');
  const [apCollapsed, setApCollapsed] = useState(false);
  const [winW, setWinW] = useState(() => (typeof window === 'undefined' ? 1200 : window.innerWidth));
  const [platform, setPlatform] = useState<Platform>(() =>
    /Mac/i.test(navigator.userAgent) ? 'macos' : /Linux/i.test(navigator.userAgent) ? 'linux' : 'windows',
  );
  const vDrag = useRef(false);
  const hDrag = useRef(false);

  // 以 Rust 侧的 cfg 为准（navigator.userAgent 只用于首帧不闪）
  useEffect(() => {
    let alive = true;
    void api
      .platform()
      .then((p) => {
        if (alive) setPlatform(p);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (vDrag.current) setListW((w) => Math.min(900, Math.max(460, w + event.movementX)));
      if (hDrag.current) setAppH((h) => Math.min(460, Math.max(96, h - event.movementY)));
    };
    const up = () => {
      vDrag.current = false;
      hDrag.current = false;
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
  }, []);

  useEffect(() => {
    window.localStorage.setItem('devdeck.listW', String(listW));
  }, [listW]);

  useEffect(() => {
    window.localStorage.setItem('devdeck.appH', String(appH));
  }, [appH]);

  // 窄窗口时把列表列让出一部分给日志列，别让日志文字被压成一列竖排（C1）。
  useEffect(() => {
    const onResize = () => setWinW(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const searchRef = useRef<HTMLInputElement | null>(null);
  const pickedOnce = useRef(false);
  const selectedRef = useRef<string | null>(null);
  const logBoxRef = useRef<HTMLDivElement | null>(null);
  const appLogBoxRef = useRef<HTMLDivElement | null>(null);
  // 用户往上翻看历史时不要硬拽回底部：只有贴着底（或本来就空）才跟最新
  const appLogStick = useRef(true);

  selectedRef.current = selected;

  // 提示条：同一条消息连点时旧定时器不该把它提前清掉（以前只靠文字比对兜，重复点就闪）
  const toastTimer = useRef<number | undefined>(undefined);
  const showToast = useCallback((text: string, bad = false) => {
    setToast({ text, bad });
    if (toastTimer.current !== undefined) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => {
      toastTimer.current = undefined;
      setToast(null);
    }, 3800);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current !== undefined) window.clearTimeout(toastTimer.current);
  }, []);

  // 快照 / 主题 / 主进程视图指令
  useEffect(() => {
    let alive = true;
    // 首帧可能比扫描先到（webview 先加载、setup 还在扫目录）：
    // 拿到空快照就每 120ms 再问一次，直到真有服务或 ~5s 超时。
    // 以前只重试 2.4s，项目多/机器慢的时候首屏就一直是空的，得手动点刷新。
    let tries = 0;
    let retry = 0;
    const pull = () => {
      api.snapshot().then((next) => {
        if (!alive) return;
        setSnapshot(next);
        if (!next.groups.length && tries < 40) {
          tries += 1;
          retry = window.setTimeout(pull, 120);
        }
      });
    };
    pull();
    const offSnapshot = api.onSnapshot((next) => setSnapshot(next));
    // 主题跟随统一走 api.onTheme（内部监听 prefers-color-scheme），不再自己再挂一份
    // matchMedia——以前 onTheme 有实现却没人用，这里各挂一套监听会重复触发（C4）。
    void api.theme().then((t) => setSystemDark(t === 'dark'));
    const offTheme = api.onTheme((t) => setSystemDark(t === 'dark'));
    const offView = api.onView((payload) => {
      setView(payload.view);
      if (payload.serviceId) setSelected(payload.serviceId);
    });
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => {
      alive = false;
      window.clearTimeout(retry);
      offSnapshot();
      offTheme();
      offView();
      window.clearInterval(timer);
    };
  }, []);

  // MCP 信息：控制 API 的端口可能晚于首屏就绪，每 5s 刷一次
  useEffect(() => {
    let alive = true;
    const load = () => {
      api
        .mcpInfo()
        .then((info) => {
          if (alive) setMcp(info);
        })
        .catch(() => {
          if (alive) setMcp(null);
        });
    };
    load();
    const timer = window.setInterval(load, 5000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  const copyMcp = useCallback(async () => {
    const text = [mcp?.addCommand, mcp?.jsonSnippet].filter((part): part is string => !!part).join('\n\n');
    if (!text) return;
    if (await copyText(text)) {
      setMcpCopied(true);
      window.setTimeout(() => setMcpCopied(false), 1600);
    }
  }, [mcp]);

  // 主题：auto 跟随系统（保留 matchMedia 监听），light / dark 直接固定
  const themeMode = snapshot?.settings.ui.theme ?? 'auto';
  const theme: 'light' | 'dark' = themeMode === 'auto' ? (systemDark ? 'dark' : 'light') : themeMode;

  const groups = snapshot?.groups ?? [];
  const flat = useMemo(() => groups.flatMap((group) => group.services), [groups]);
  const needle = query.trim().toLowerCase();
  const visible = useMemo(() => {
    return groups
      .map((group) => {
        const all = group.services;
        const services = all.filter((svc) => {
          if (onlyRunning && svc.state !== 'running' && svc.state !== 'starting') return false;
          if (!needle) return true;
          return (
            svc.name.toLowerCase().includes(needle) ||
            group.name.toLowerCase().includes(needle) ||
            (svc.subtitle ?? '').toLowerCase().includes(needle) ||
            String(svc.port ?? '').includes(needle) ||
            svc.id.toLowerCase().includes(needle)
          );
        });
        return { name: group.name, path: group.path, all, services };
      })
      .filter((group) => group.services.length > 0);
  }, [groups, needle, onlyRunning]);
  const shown = useMemo(() => visible.flatMap((group) => group.services), [visible]);
  const current = useMemo(() => flat.find((svc) => svc.id === selected) ?? null, [flat, selected]);
  // 点「全量」时右侧分栏：每个成员一列，各自跟自己的输出
  // members 里写的是 devdeck.json 里的 id（server/admin/docs），不是 ServiceView 的完整 id；
  // 真正的关系是成员行上的 parent === 批量行 id，按这个找才准。
  const memberViews = useMemo(
    () => (current?.batch ? (flat.filter((svc) => svc.parent === current.id) as typeof flat) : []),
    [current, flat],
  );
  const wide = view === 'cleanup' || (view === 'panel' && !!selected);

  // 窗口宽度跟着日志走
  useEffect(() => {
    api.panelResize(wide);
  }, [wide]);

  // 刚打开面板时替你选中一个服务，右侧立刻有内容。
  // 以前这里是两套几乎一样的自动选中（pickedOnce + autoPicked），互相 setSelected 打架：
  // 合并成一处——优先正在运行的，其次第一条 command，都没有就选第一条。
  useEffect(() => {
    if (!snapshot || pickedOnce.current) return;
    const all = snapshot.groups.flatMap((g) => g.services);
    if (!all.length) return;
    if (selected) {
      pickedOnce.current = true;
      return;
    }
    pickedOnce.current = true;
    const pick =
      all.find((svc) => svc.state === 'running') ??
      all.find((svc) => svc.kind === 'command') ??
      all[0];
    if (pick) setSelected(pick.id);
  }, [snapshot, selected]);

  // 选中项消失（项目被移除）时收起
  useEffect(() => {
    if (selected && snapshot && !flat.some((svc) => svc.id === selected)) setSelected(null);
  }, [selected, snapshot, flat]);

  // 选中服务就把右边展开
  useEffect(() => {
    if (selected) setSideOpen(true);
  }, [selected]);

  // DevDeck 自己的日志：没选中服务时右侧就是它。
  // 面板收起（窗口隐藏、用户在看别的）时不再轮询，省 IPC 和电。
  useEffect(() => {
    let alive = true;
    const pull = () => {
      if (document.visibilityState !== 'visible') return;
      api
        .appLog(400)
        .then((lines) => alive && setAppLog(lines))
        .catch(() => undefined);
    };
    void pull();
    const timer = window.setInterval(pull, 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  // 批量（「全量」）选中时：每个成员一列，各自拉自己的输出
  useEffect(() => {
    if (!selected || !current?.batch) {
      setMulti({});
      return;
    }
    const ids = memberViews.map((m) => m.id);
    let alive = true;
    const pull = () => {
      if (document.visibilityState !== 'visible') return;
      void Promise.all(
        ids.map((id) =>
          api
            .logs(id, 120)
            .then((lines) => [id, lines.slice(-120)] as const)
            .catch(() => [id, [] as string[]] as const),
        ),
      ).then((pairs) => {
        if (alive) setMulti(Object.fromEntries(pairs));
      });
    };
    pull();
    const timer = window.setInterval(pull, 900);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [selected, current?.batch, memberViews.map((m) => m.id).join('|')]);

  // 打开面板先替你选中一个的逻辑已经合并到上面（原先这里有第二套 autoPicked，会和它对抢）

  // 记一笔「第一条服务画出来」的时刻，方便量启动（window.__dd 里能读）
  useEffect(() => {
    if (!snapshot?.groups?.length) return;
    const w = window as unknown as { __dd?: Record<string, number> };
    w.__dd = w.__dd || {};
    if (!w.__dd.firstRows) w.__dd.firstRows = Math.round(performance.now());
  }, [snapshot]);

  // 首帧骨架退场：数据一到就淡出并摘掉，别遮住真内容
  useEffect(() => {
    if (!snapshot) return;
    const boot = document.getElementById('boot');
    if (!boot) return;
    // 骨架要等到「真有一条服务」再撤：早撤会出现一闪的空列表
    if (!snapshot.groups.length) return;
    boot.classList.add('gone');
    const timer = window.setTimeout(() => boot.remove(), 200);
    return () => window.clearTimeout(timer);
  }, [snapshot]);

  // 兜底：万一扫描出 0 个项目（配置为空/全被删），5s 后也得让骨架退场
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const boot = document.getElementById('boot');
      if (!boot) return;
      boot.classList.add('gone');
      window.setTimeout(() => boot.remove(), 200);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, []);

  // DevDeck 日志跟着最新走（用户手动上翻时暂停跟随，滚回底部自动恢复）
  useEffect(() => {
    const box = appLogBoxRef.current;
    if (!box) return;
    if (!appLogStick.current) return;
    box.scrollTop = box.scrollHeight;
  }, [appLog]);

  // 日志跟随：选中就立刻拉一次，之后 1.2s 拉一次（认领来的进程只能这样拿到最新）。
  // 面板收起时不拉：以前窗口藏起来照样每 1.2s 打一次 IPC。
  useEffect(() => {
    api.follow(selected);
    setLogs([]);
    if (!selected) return;
    let alive = true;
    const pull = () => {
      if (document.visibilityState !== 'visible') return;
      api.logs(selected, 400).then((lines) => {
        if (!alive) return;
        setLogs((prev) => (lines.length || !prev.length ? lines : prev));
      });
    };
    pull();
    const timer = window.setInterval(pull, 1500);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [selected]);

  useEffect(
    () =>
      api.onLog((chunk) => {
        if (chunk.serviceId !== selectedRef.current) return;
        setLogs(chunk.lines.slice(-400));
      }),
    [],
  );

  useEffect(() => {
    const box = logBoxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [logs]);

  const focusSearch = useCallback(() => {
    setView('panel');
    searchRef.current?.focus();
    searchRef.current?.select();
  }, []);

  const runAction = useCallback(
    async (svc: ServiceView, action: ServiceAction) => {
      setBusy((prev) => ({ ...prev, [svc.id]: true }));
      const result = await api.act(svc.id, action);
      setBusy((prev) => {
        const next = { ...prev };
        delete next[svc.id];
        return next;
      });
      if (!result.ok) {
        // 端口被别的进程占着：问一下要不要结束它
        if (action === 'start') {
          const fresh = await api.snapshot();
          setSnapshot(fresh);
          const row = fresh.groups.flatMap((g) => g.services).find((item) => item.id === svc.id);
          if (row?.blockedPort) {
            setConflict({
              id: svc.id,
              name: svc.name,
              port: row.blockedPort,
              pids: row.blockedPids ?? (row.blockedPid ? [row.blockedPid] : []),
            });
            return;
          }
        }
        showToast(`${svc.name}：${result.error ?? '操作失败'}`, true);
      }
    },
    [showToast],
  );

  const pickAndImport = useCallback(async () => {
    const dir = await api.pickDirectory();
    if (!dir) return;
    try {
      const preview = await api.previewProject(dir);
      setImportDraft({ ...preview, dir, picked: new Set(preview.services.map((svc) => svc.id)) });
    } catch (error) {
      showToast(String(error), true);
    }
  }, [showToast]);

  /** 勾选完再落盘：只写用户选中的服务。 */
  const confirmImport = useCallback(async () => {
    if (!importDraft) return;
    const draft = importDraft;
    setImportDraft(null);
    const result = await api.importProject(draft.dir, [...draft.picked]);
    if (result.ok) {
      await api.addScanRoot(draft.dir);
      showToast(`已写入 ${result.written ?? 'devdeck.json'}，注册 ${result.services ?? 0} 个服务`);
      await api.refresh();
    } else {
      showToast(result.error ?? '导入失败', true);
    }
  }, [importDraft, showToast]);

  const refresh = useCallback(async () => {
    await api.refresh();
    showToast('已重新扫描');
  }, [showToast]);

  // 全部启动 / 全部停止：只操作真实服务（跳过批量行，否则会把成员启停两遍）。
  const runAll = useCallback(
    async (action: 'start' | 'stop') => {
      const targets = flat.filter((svc) => {
        if (svc.batch || svc.state === 'blocked') return false;
        return action === 'start' ? svc.canStart : svc.canStop;
      });
      if (!targets.length) {
        showToast(action === 'start' ? '没有可启动的服务' : '没有可停止的服务');
        return;
      }
      await Promise.all(targets.map((svc) => api.act(svc.id, action)));
      const fresh = await api.snapshot();
      setSnapshot(fresh);
      showToast(action === 'start' ? `已启动 ${targets.length} 个服务` : `已停止 ${targets.length} 个服务`);
    },
    [flat, showToast],
  );

  // 视图切换快捷键：兼容旧配置（缺字段时回落到按平台推导的默认值）。
  const viewShortcuts = useMemo(
    () => snapshot?.settings.ui.viewShortcuts ?? defaultViewShortcuts(platform),
    [snapshot?.settings.ui.viewShortcuts, platform],
  );

  // 键盘
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /input|select|textarea/i.test(target.tagName)) return;

      // 视图切换在三个视图下都生效；设置页录制时用捕获阶段 stopImmediatePropagation 拦下，不会误切视图。
      for (const v of VIEW_KEYS) {
        if (eventMatchesSpec(event, viewShortcuts[v.key])) {
          event.preventDefault();
          setView(v.key);
          return;
        }
      }


      if (event.key === 'Escape') {
        event.preventDefault();
        if (view === 'settings') setView('panel');
        else if (query) setQuery('');
        else if (selected) setSelected(null);
        else api.hide();
        return;
      }
      if (view !== 'panel') return;
      if (event.key === '/') {
        event.preventDefault();
        focusSearch();
        return;
      }

      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!shown.length) return;
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const at = shown.findIndex((svc) => svc.id === current?.id);
        const nextIndex = at < 0 ? (delta > 0 ? 0 : shown.length - 1) : (at + delta + shown.length) % shown.length;
        setSelected(shown[nextIndex].id);
        return;
      }
      if (!current) return;
      if (event.key === 'Enter') {
        event.preventDefault();
        if (busy[current.id]) return;
        if (current.canStop) void runAction(current, 'stop');
        else if (current.canStart) void runAction(current, 'start');
        return;
      }
      const key = event.key.toLowerCase();
      if (key === 'r' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        if (current.kind === 'command' || current.kind === 'podman') void runAction(current, 'restart');
        return;
      }
      if (key === 'a' && !event.ctrlKey && !event.metaKey && current.kind !== 'port') {
        event.preventDefault();
        void api.setAutoStart(current.id, !current.autoStart);
        return;
      }
      if (key === 'j' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        setAppH((prev) => (prev > 24 ? 0 : 170));
        return;
      }
      if (key === 'z' && !event.ctrlKey && !event.metaKey && current.kind !== 'port') {
        event.preventDefault();
        void api.setAutoRestart(current.id, !current.autoRestart);
        return;
      }
      if (key === 'l' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        setSideOpen((prev) => !prev);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view, current, flat, shown, busy, selected, query, runAction, focusSearch, viewShortcuts]);

  const hasError = flat.some((svc) => svc.state === 'error');
  const running = snapshot?.runningCount ?? 0;
  const total = snapshot?.totalCount ?? 0;
  // 窗口窄时给日志列留至少 260px，避免文字逐字换行成竖排（C1）。
  const effectiveListW = Math.max(280, Math.min(listW, winW - 6 - 260));

  return (
    <div className={`panel ${theme === 'dark' ? 'dark' : ''} ${wide ? 'wide' : ''}`}>
      <div className="mast" data-tauri-drag-region>
        <span className={`mk ${hasError ? 'err' : ''}`} />
        <span className="wm">DEVDECK</span>
        <span className="modes">
          <button type="button" className={view === 'panel' ? 'on' : ''} onClick={() => setView('panel')}>
            服务
          </button>
          <button type="button" className={view === 'cleanup' ? 'on' : ''} onClick={() => setView('cleanup')}>
            清理
          </button>
          <button type="button" className={view === 'settings' ? 'on' : ''} onClick={() => setView('settings')}>
            设置
          </button>
        </span>
        <span className="clk">{clockText(now)}</span>
        <button type="button" className="x" title="收起窗口（Esc）" onClick={() => void api.hide()}>
          ✕
        </button>
      </div>

      {view === 'panel' ? (
        <>
          {snapshot && flat.length === 0 ? (
            <div className="empty">
              <b>还没有注册任何服务</b>
              在项目根目录放一个 devdeck.json，或点「新增项目」从 package.json 自动生成。扫描根目录在「设置」里。
            </div>
          ) : null}

          <div className="find">
            <input
              ref={searchRef}
              value={query}
              placeholder="搜索服务 / 项目 / 端口"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  setQuery('');
                  (event.target as HTMLInputElement).blur();
                }
              }}
            />
            {query ? (
              <button type="button" className="clr" onClick={() => setQuery('')} title="清空搜索">
                ✕
              </button>
            ) : (
              <span className="hint">/</span>
            )}
            <button
              type="button"
              className={`chip${onlyRunning ? ' on' : ''}`}
              onClick={() => setOnlyRunning((v) => !v)}
              title="只看正在运行的服务"
            >
              只看运行中{onlyRunning ? ' · 已开' : ''}
            </button>
            <span className="bulk">
              <button type="button" className="bulkbtn" title="启动所有当前可启动的服务" onClick={() => void runAll('start')}>
                ▶ 全部启动
              </button>
              <button type="button" className="bulkbtn danger" title="停止所有正在运行的服务" onClick={() => void runAll('stop')}>
                ■ 全部停止
              </button>
            </span>
            <span className="cnt" title="运行中 / 已登记">
              {running}/{total}
            </span>
          </div>

          <div
            className={`split ${sideOpen ? '' : 'no-side'}`}
            style={{ gridTemplateColumns: `minmax(0, ${effectiveListW}px) 6px minmax(0, 1fr)` }}
          >
            <div className="col-l">
            <div className="list">
              {flat.length > 0 && visible.length === 0 ? (
                <div className="nomatch">
                  没有匹配「{query}」的服务
                  <button type="button" onClick={() => { setQuery(''); setOnlyRunning(false); }}>
                    清空筛选
                  </button>
                </div>
              ) : null}
              {visible.map((group) => {
                const groupRunning = group.all.filter((svc) => !svc.batch && svc.state === 'running').length;
                const realCount = group.all.filter((svc) => !svc.batch).length;
                const isFolded = !!collapsed[group.name];
                return (
                  <div className={`grp ${isFolded ? 'folded' : ''}`} key={group.name}>
                    <button
                      type="button"
                      className="sec"
                      onClick={() => setCollapsed((prev) => ({ ...prev, [group.name]: !prev[group.name] }))}
                      title={isFolded ? '展开分组' : '收起分组'}
                    >
                      <span>{group.name.toUpperCase()}</span>
                      <em>
                        {groupRunning} / {realCount}
                      </em>
                      <u className="fold" aria-hidden="true">{isFolded ? '▸' : '▾'}</u>
                    </button>
                    {isFolded ? null : (
                      <div className="rows">
                      {group.services.map((svc) => {
                      const isBusy = !!busy[svc.id];
                      const action: ServiceAction | null = svc.canStop ? 'stop' : svc.canStart ? 'start' : null;
                      // 报错优先于「运行中」的绿色：状态是 error、有 errorLine、或最近日志里
                      // 出现 error/ERR!/failed，都要让这一行显出错色，不能被 live 盖过去（B2）。
                      const fault =
                        svc.state === 'error' ||
                        !!svc.errorLine ||
                        (svc.tail ?? []).some((l) => /error|ERR!|failed/i.test(l));
                      return (
                        <div
                          key={svc.id}
                          className={`row ${selected === svc.id ? 'hot' : ''} ${svc.batch ? 'batch' : ''} ${
                            svc.parent ? 'member' : ''
                          } ${svc.state === 'running' ? 'live' : ''} ${fault ? 'fault' : ''} ${
                            svc.stale ? 'stale' : ''
                          }`}
                          onClick={() => setSelected((prev) => (prev === svc.id ? null : svc.id))}
                          onDoubleClick={() => {
                            if (svc.url) void api.openUrl(svc.url);
                            else if (svc.projectPath) void api.openPath(svc.projectPath);
                          }}
                          title={`${svc.detail || svc.status || svc.probe || ''}\n${svc.projectPath ?? ''}`}
                        >
                          <div className="chd">
                            <b className="cname">{svc.name}</b>
                            <span className="ccmd" title={svc.detail || svc.subtitle}>
                              {svc.subtitle || ''}
                            </span>
                            {usageText(svc) ? (
                              <span className="usg" title="CPU / 内存（含子进程）">
                                {usageText(svc)}
                              </span>
                            ) : null}
                            <span className={`cst ${stateClass(svc)}`} title={stateText(svc)}>
                              <span className="dot" />
                              {/* 运行中不用再写字：绿头 + 绿点已经说清楚了 */}
                              {svc.state === 'running' ? null : stateText(svc)}
                              {fault ? <span className="fault-flag">报错</span> : null}
                              {svc.stale ? <span className="stale-badge">旧</span> : null}
                              {svc.probe ? <i className="probe">{svc.probe}</i> : null}
                              {!svc.batch && svc.pids && svc.pids.length ? (
                                <em className="pid" title={`进程树：${svc.pids.join(' / ')}`}>
                                  pid {svc.pids[0]}
                                  {svc.pids.length > 1 ? <i>+{svc.pids.length - 1}</i> : null}
                                </em>
                              ) : null}
                            </span>
                            <div className="au">
                              {svc.kind === 'port' ? null : (
                                <>
                                  <button
                                    type="button"
                                    className={`auto ${svc.autoStart ? 'on' : ''}`}
                                    title={
                                      svc.autoStart
                                        ? '启动 DevDeck 时自动拉起：开（点击关闭）'
                                        : '启动 DevDeck 时自动拉起：关（点击打开）'
                                    }
                                    onClick={(event) => {
                                      event.stopPropagation();
                                      void api.setAutoStart(svc.id, !svc.autoStart);
                                    }}
                                  >
                                    自
                                  </button>
                                  {svc.batch ? null : (
                                    <button
                                      type="button"
                                      className={`auto ar ${svc.autoRestart ? 'on' : ''}`}
                                      title={
                                        svc.autoRestart
                                          ? '挂掉自动重启：开（点击关闭）'
                                          : '挂掉自动重启：关（点击打开）'
                                      }
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        void api.setAutoRestart(svc.id, !svc.autoRestart);
                                      }}
                                    >
                                      重
                                    </button>
                                  )}
                                </>
                              )}
                            </div>
                            <div className="ctl">
                              {action ? (
                                <button
                                  type="button"
                                  className={`act ${action === 'stop' ? 'stop' : ''}`}
                                  disabled={isBusy}
                                  title={`${action === 'stop' ? '停止' : '启动'} ${svc.name}（Enter）`}
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    if (action === 'start' && svc.blockedPort) {
                                      setConflict({
                                        id: svc.id,
                                        name: svc.name,
                                        port: svc.blockedPort,
                                        pids: svc.blockedPids ?? (svc.blockedPid ? [svc.blockedPid] : []),
                                      });
                                      return;
                                    }
                                    void runAction(svc, action);
                                  }}
                                >
                                  {isBusy
                                    ? '…'
                                    : svc.batch
                                      ? action === 'stop'
                                        ? '■ 全部'
                                        : '▶ 全部'
                                      : action === 'stop'
                                        ? '■ 停止'
                                        : svc.owner === 'external'
                                          ? '▶ 强启'
                                          : '▶ 启动'}
                                </button>
                              ) : (
                                <span className="nol" title={svc.detail || '这个服务的端口由别的进程占用，去那里管'}>
                                  —
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="procs">
                            {svc.batch ? (
                              <div className="proc">
                                <i className="tick" />
                                <span className="nm2">
                                  <b>{svc.detail}</b>
                                  <small>{svc.members.length} 个成员</small>
                                </span>
                              </div>
                            ) : (svc.entries && svc.entries.length
                              ? svc.entries
                              : svc.port
                                ? [{ port: svc.port, label: null, url: svc.url, hint: null, live: true }]
                                : []
                            ).map((entry) => {
                              const target = entry.url || svc.url;
                              return (
                                <div className={`proc ${entry.live ? '' : 'off'}`} key={`${svc.id}:${entry.port}`}>
                                  <i className="tick" />
                                  <span className="nm2">
                                    <b>{entry.label || '端口'}</b>
                                    {entry.hint ? <small>{entry.hint}</small> : null}
                                  </span>
                                  <span className="port">:{entry.port}</span>
                                  {target ? (
                                    <button
                                      type="button"
                                      className="go"
                                      title={`打开 ${target}`}
                                      onClick={(event) => {
                                        event.stopPropagation();
                                        if (target) void api.openUrl(target);
                                        else void api.openPath(svc.projectPath ?? '');
                                      }}
                                    >
                                      打开 ↗
                                    </button>
                                  ) : null}
                                </div>
                              );
                            })}
                          </div>
                          {svc.tail && svc.tail.length ? (
                            <div className="tail" title={svc.tail.join('\n')}>
                              {svc.tail.map((line, i) => (
                                <span key={i}>{line}</span>
                              ))}
                            </div>
                          ) : svc.kind === 'command' && svc.state === 'running' ? (
                            <div className="tail">
                              <span className="nil">无输出（等第一行日志）</span>
                            </div>
                          ) : null}
                        </div>
                      );
                      })}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div
              className="hbar"
              title="拖动调整 DevDeck 日志高度"
              onPointerDown={(event) => {
                event.preventDefault();
                vDrag.current = false;
                hDrag.current = true;
              }}
            />
            <div className={`apane ${apCollapsed ? 'collapsed' : ''}`} style={{ height: apCollapsed ? undefined : appH }}>
              <div className="apane-h">
                <b>DevDeck 日志</b>
                <span className="n">{appLog.length}</span>
                <span className="apctrl">
                  <button type="button" className="mini plain" onClick={() => setApCollapsed((v) => !v)}>
                    {apCollapsed ? '展开' : '收起'}
                  </button>
                  <button
                    type="button"
                    className="mini plain"
                    onClick={() => {
                      setAppLog([]);
                      void api.clearAppLog();
                    }}
                  >
                    清空
                  </button>
                </span>
              </div>
              <div
                className="apane-b"
                ref={appLogBoxRef}
                onScroll={(event) => {
                  const box = event.currentTarget;
                  appLogStick.current = box.scrollHeight - box.scrollTop - box.clientHeight < 24;
                }}
              >
                {appLog.length ? (
                  appLog.map((line) => (
                    <div className="al" key={`${line.at}-${line.text}`}>
                      <time>{hms(line.at)}</time>
                      <span>{line.text}</span>
                    </div>
                  ))
                ) : (
                  <div className="none">（暂无记录）</div>
                )}
              </div>
            </div>
            </div>
            <div
              className="vbar"
              title="拖动调整列表宽度"
              onPointerDown={(event) => {
                event.preventDefault();
                hDrag.current = false;
                vDrag.current = true;
              }}
            />
            <div className={`side ${sideOpen ? '' : 'hidden'}`}>
              <div className="side-h" data-tauri-drag-region>
                <span>
                  {current
                    ? current.batch
                      ? `${current.name} · ${memberViews.length} 个成员（分栏）`
                      : current.name
                    : '没选中服务'}
                </span>
                {current && !current.batch ? (
                  <span className="logacts">
                    <button
                      type="button"
                      className="mini plain"
                      title="把当前显示的输出复制到剪贴板"
                      onClick={async () => {
                        const text = logs.join('\n');
                        if (!text) {
                          showToast('还没有输出可复制', true);
                          return;
                        }
                        const ok = await copyText(text);
                        showToast(ok ? `已复制 ${logs.length} 行` : '复制失败，可以选中文字手动复制', !ok);
                      }}
                    >
                      复制
                    </button>
                    <button
                      type="button"
                      className="mini plain"
                      title="用系统程序打开这个服务落盘的日志文件（%APPDATA%\\DevDeck\\logs）"
                      onClick={() => void api.openLogFile(current.id)}
                    >
                      日志文件
                    </button>
                  </span>
                ) : null}
                {current ? <em>{stateText(current)}</em> : <em>L 收起日志</em>}
              </div>
              <>
                {!current ? (
                  <div className="side-b" ref={logBoxRef}>
                    <div className="none">
                      点左边任意一行看它的输出
                      <br />
                      Enter 启停 · R 重启 · A 自启 · Z 自愈 · L 收起日志 · Esc 收起面板
                    </div>
                  </div>
                ) : current.batch ? (
                  <div className="side-b multi">
                    {memberViews.length ? (
                      memberViews.map((m) => (
                        <div className="mcol" key={m.id}>
                          <div className="mh">
                            <b title={m.id}>{m.name}</b>
                            <em>{stateText(m)}</em>
                          </div>
                          <div className="mb">
                            {(multi[m.id] ?? []).length ? (
                              (multi[m.id] ?? []).map((line, index) => renderLogLine(line, index))
                            ) : (
                              <span className="nil">
                                {m.state === 'stopped' ? '（没有在跑）' : '（还没有输出）'}
                              </span>
                            )}
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="none">这个「全量」下面没有成员</div>
                    )}
                  </div>
                ) : (
                  <div className="side-b" ref={logBoxRef}>
                    {logs.length ? (
                      logs.map((line, index) => renderLogLine(line, index))
                    ) : (
                      <div className="none">（还没有输出{current.state === 'stopped' ? '，服务未运行' : '，稍等'}）</div>
                    )}
                  </div>
                )}
                <div className="side-f">
                  {current ? current.detail || current.status || current.probe : 'DevDeck 自己的动作在左下「DEVDECK 日志」里'}
                  {' · '}L 收起日志
                </div>
              </>
            </div>
          </div>

          {conflict ? (
            <div className="modal" role="dialog" aria-modal="true">
              <div className="mbox">
                <b>端口 {conflict.port} 已经被占用</b>
                <p>
                  {conflict.pids.length
                    ? `pid ${conflict.pids.join('、')} 正占着这个端口。杀掉${conflict.pids.length > 1 ? '这些进程' : '它'}，再启动「${conflict.name}」？`
                    : `有别的进程占着这个端口。杀掉它，再启动「${conflict.name}」？`}
                </p>
                <div className="mact">
                  <button
                    type="button"
                    className="mini"
                    onClick={() => {
                      const target = flat.find((item) => item.id === conflict.id);
                      setConflict(null);
                      if (target) void runAction(target, 'start-force');
                    }}
                  >
                    杀掉并重试启动
                  </button>
                  <button type="button" className="mini plain" onClick={() => setConflict(null)}>
                    算了
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {importDraft ? (
            <div className="modal" role="dialog" aria-modal="true">
              <div className="mbox import-box">
                <b>接入「{importDraft.project}」</b>
                <p>扫描到 {importDraft.services.length} 个可注册的服务，勾选要加入 DevDeck 的：</p>
                <div className="import-list">
                  {importDraft.services.map((svc: ImportService) => {
                    const on = importDraft.picked.has(svc.id);
                    return (
                      <label className={`import-row${on ? ' on' : ''}`} key={svc.id}>
                        <input
                          type="checkbox"
                          checked={on}
                          onChange={() =>
                            setImportDraft((prev) => {
                              if (!prev) return prev;
                              const picked = new Set(prev.picked);
                              if (picked.has(svc.id)) picked.delete(svc.id);
                              else picked.add(svc.id);
                              return { ...prev, picked };
                            })
                          }
                        />
                        <span className="import-nm">{svc.name || svc.id}</span>
                        <code className="import-cmd">{svc.cmd ?? '—'}</code>
                        <span className="import-port">{svc.port ? `:${svc.port}` : '—'}</span>
                      </label>
                    );
                  })}
                </div>
                <div className="mact">
                  <button
                    type="button"
                    className="mini"
                    disabled={!importDraft.picked.size}
                    onClick={() => void confirmImport()}
                  >
                    加入 {importDraft.picked.size} 个服务
                  </button>
                  <button type="button" className="mini plain" onClick={() => setImportDraft(null)}>
                    取消
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {mcpOpen ? (
            <div className="modal" role="dialog" aria-modal="true" onClick={() => setMcpOpen(false)}>
              <div className="mbox mcp-box" onClick={(event) => event.stopPropagation()}>
                <b>MCP 接入</b>
                <p>
                  DevDeck 在本机 {mcp?.port ? `127.0.0.1:${mcp.port}` : '127.0.0.1'} 起了控制 API，MCP server
                  是它的瘦客户端：接上之后 Claude Code 就能直接开关服务、读日志，不用来回点面板。
                </p>
                <div className="mcp-row">
                  <span className="mcp-k">Claude Code 一行接入</span>
                  <button type="button" className="mini mcp-copy" onClick={() => void copyMcp()}>
                    {mcpCopied ? '已复制' : '复制'}
                  </button>
                </div>
                <pre className="mcp-code">{mcp?.addCommand ?? '（未找到 mcp server：先 pnpm build:mcp）'}</pre>
                <div className="mcp-row">
                  <span className="mcp-k">其它 MCP 客户端（JSON）</span>
                </div>
                <pre className="mcp-code">{mcp?.jsonSnippet ?? '—'}</pre>
                {mcp?.tools.length ? (
                  <div className="mcp-tools">
                    {mcp.tools.map((tool) => (
                      <span className="mcp-tool" key={tool}>
                        <code>{tool}</code>
                        <em>{mcpToolNote(tool)}</em>
                      </span>
                    ))}
                  </div>
                ) : null}
                <p className="mcp-note">
                  控制文件 {mcp?.controlFile ?? '%APPDATA%\\DevDeck\\control.json'}
                  <br />
                  没有 MCP 时也可以直接 curl 这个 API。
                </p>
                <div className="mact">
                  <button type="button" className="mini plain" onClick={() => setMcpOpen(false)}>
                    关闭
                  </button>
                </div>
              </div>
            </div>
          ) : null}

          {snapshot && snapshot.settings.podman.enabled && !snapshot.podman.available ? (
            <div className="banner">
              <b>PODMAN</b>
              {snapshot.podman.error ||
                (platform === 'windows' && snapshot.podman.distro
                  ? `WSL 发行版 ${snapshot.podman.distro} 不可用`
                  : 'Podman 不可用（macOS 先执行 podman machine start）')}
            </div>
          ) : null}
          {snapshot && snapshot.configErrors.length ? (
            <div className="banner">
              <b>配置</b>
              {snapshot.configErrors[0].path.split(/[\\/]/).slice(-2).join('/')}：{snapshot.configErrors[0].message}
              {snapshot.configErrors.length > 1 ? ` 等 ${snapshot.configErrors.length} 个` : ''}
            </div>
          ) : null}

          <div className="foot">
            <button type="button" onClick={() => void pickAndImport()}>
              新增项目
            </button>
            <button type="button" onClick={() => void refresh()}>
              刷新
            </button>
            <button type="button" className="mcp" title="MCP 接入说明" onClick={() => setMcpOpen(true)}>
              <i className={mcp?.ready ? 'on' : ''} />
              {mcp?.ready && mcp.port ? `MCP 已就绪 :${mcp.port}` : 'MCP 未启动'}
            </button>
            <span className="esc">ESC 关闭</span>
          </div>
        </>
      ) : view === 'cleanup' ? (
        <CleanupView />
      ) : (
        <SettingsView
          snapshot={snapshot}
          platform={platform}
          onToast={showToast}
          onBack={() => setView('panel')}
          onImport={() => void pickAndImport()}
        />
      )}

      {toast ? <div className={`toast ${toast.bad ? 'red' : ''}`}>{toast.text}</div> : null}
    </div>
  );
}

interface SettingsProps {
  snapshot: Snapshot | null;
  platform: Platform;
  onToast: (text: string, bad?: boolean) => void;
  onBack: () => void;
  onImport: () => void;
}

function SettingsView({ snapshot, platform, onToast, onBack, onImport }: SettingsProps) {
  const [settings, setSettings] = useState<Settings | null>(snapshot?.settings ?? null);
  const [distro, setDistro] = useState(snapshot?.settings.podman.distro ?? 'Ubuntu');
  const [hotkeyDraft, setHotkeyDraft] = useState(snapshot?.settings.ui.hotkey ?? 'Alt+Shift+D');
  const [hotkeyRecording, setHotkeyRecording] = useState(false);
  const [hotkeyError, setHotkeyError] = useState('');
  // 视图切换快捷键录制：记录正在录哪一个视图，null = 没在录。
  const [viewRecording, setViewRecording] = useState<keyof ViewShortcuts | null>(null);
  const [viewShortcutError, setViewShortcutError] = useState('');
  // 设置按模块分三个二级 tab：服务 / 清理 / 通用
  const [tab, setTab] = useState<'service' | 'cleanup' | 'general'>('service');
  // macOS 的 WKWebView 不会因为鼠标点击把焦点给 <button>，只挂 onKeyDown 的话
  // 录快捷键时按键根本到不了这里（Windows/WebView2 会聚焦，所以一直没暴露）。
  // 改成录制期间在 window 上捕获按键，跟焦点无关。
  useEffect(() => {
    if (!hotkeyRecording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape' || event.code === 'Escape') {
        setHotkeyRecording(false);
        return;
      }
      const spec = comboFromEvent(event);
      if (!spec) return; // 只按了 Ctrl 这种，继续等主键
      setHotkeyRecording(false);
      api
        .setHotkey(spec)
        .then((next) => {
          setSettings(next);
          setHotkeyDraft(next.ui.hotkey);
          setHotkeyError('');
          onToast(`快捷键已更新：${platform === 'macos' ? next.ui.hotkey.replace(/\bSuper\b/g, 'Cmd') : next.ui.hotkey}`);
        })
        .catch((error) => setHotkeyError(String(error)));
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [hotkeyRecording, onToast, platform]);

  const patch = useCallback(
    async (update: Partial<Settings>) => {
      try {
        const next = await api.setSettings(update);
        setSettings(next);
      } catch (err) {
        onToast(`保存失败：${(err as Error).message}`, true);
      }
    },
    [onToast],
  );

  // 录制视图切换快捷键：同样走 window 捕获，跟按钮焦点无关；改完写回 ui.viewShortcuts。
  useEffect(() => {
    if (!viewRecording) return;
    const onKeyDown = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape' || event.code === 'Escape') {
        setViewRecording(null);
        return;
      }
      const spec = comboFromEvent(event);
      if (!spec) return; // 只按了修饰键，继续等主键
      if (!validViewSpec(spec)) {
        setViewShortcutError('视图切换需要带修饰键（如 Cmd / Ctrl / Alt / Shift），不能只用一个字母');
        setViewRecording(null);
        return;
      }
      const current = settings?.ui.viewShortcuts ?? defaultViewShortcuts(platform);
      const others = VIEW_KEYS.filter((v) => v.key !== viewRecording);
      if (others.some((v) => specEquals(current[v.key], spec))) {
        const taken = others.find((v) => specEquals(current[v.key], spec));
        setViewShortcutError(`这个组合已被「${taken?.label ?? '其他视图'}」占用`);
        setViewRecording(null);
        return;
      }
      const nextShortcuts: ViewShortcuts = { ...current, [viewRecording]: spec };
      setViewRecording(null);
      setViewShortcutError('');
      void patch({ ui: { ...(settings?.ui ?? snapshot!.settings.ui), viewShortcuts: nextShortcuts } });
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [viewRecording, settings, platform, patch, snapshot]);

  // 存储用 Super（跨平台规范名），macOS 上显示成用户熟悉的 Cmd
  const hotkeyLabel = platform === 'macos' ? hotkeyDraft.replace(/\bSuper\b/g, 'Cmd') : hotkeyDraft;

  useEffect(() => {
    if (snapshot) setSettings(snapshot.settings);
  }, [snapshot]);

  useEffect(() => {
    if (settings) {
      setDistro(settings.podman.distro);
      setHotkeyDraft(settings.ui.hotkey);
    }
  }, [settings]);

  if (!settings) {
    return (
      <div className="settings">
        <div className="empty">读取设置…</div>
      </div>
    );
  }

  return (
    <>
      <div className="settings">
        <div className="stabs">
          <div className="seg" role="group" aria-label="设置分类">
            {(
              [
                ['service', '服务'],
                ['cleanup', '清理'],
                ['general', '通用'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={'seg-b' + (tab === value ? ' on' : '')}
                aria-pressed={tab === value}
                onClick={() => setTab(value)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {tab === 'service' ? (
          <>
            <h4>扫描根目录</h4>
        {settings.scanRoots.length ? (
          settings.scanRoots.map((root) => (
            <div className="pathline" key={root}>
              <span title={root}>{root}</span>
              <button
                type="button"
                className="mini plain"
                onClick={() => {
                  // 后端会顺手重扫一次，失败（目录被占用/无权限）也要说出来，别静默
                  api
                    .removeScanRoot(root)
                    .then((next) => {
                      setSettings(next);
                      onToast('已移除，正在重扫');
                    })
                    .catch((err) => onToast(`移除失败：${(err as Error).message}`, true));
                }}
              >
                移除
              </button>
            </div>
          ))
        ) : (
          <div className="pathline">
            <span style={{ color: 'var(--mut)' }}>还没有扫描目录</span>
          </div>
        )}
        <div className="actions">
          <button
            type="button"
            className="mini"
            onClick={async () => {
              try {
                const dir = await api.pickDirectory();
                if (!dir) return;
                const next = await api.addScanRoot(dir);
                setSettings(next);
                onToast('已加入扫描目录，正在重扫');
              } catch (err) {
                onToast(`加入失败：${(err as Error).message}`, true);
              }
            }}
          >
            加入目录
          </button>
          <button type="button" className="mini" onClick={onImport}>
            导入项目
          </button>
        </div>

        <label className="opt">
          <span className="k">
            扫描深度
            <small>从每个扫描目录往下找几层带 devdeck.json 的项目（1~6）</small>
          </span>
          <select
            value={settings.scanDepth}
            onChange={(event) => {
              const depth = Number(event.target.value);
              void patch({ scanDepth: depth }).then(() => api.refresh().catch(() => undefined));
            }}
          >
            {[1, 2, 3, 4, 5, 6].map((d) => (
              <option key={d} value={d}>
                {d}
              </option>
            ))}
          </select>
        </label>

        <h4>{platform === 'windows' ? 'PODMAN（WSL）' : 'PODMAN'}</h4>
        <label className="opt">
          <span className="k">
            启用容器面板
            <small>
              {platform === 'windows'
                ? '通过 wsl.exe 调用 rootful podman，只读 stdout'
                : '调用本机 podman（Podman machine），只读 stdout'}
            </small>
          </span>
          <input
            type="checkbox"
            checked={settings.podman.enabled}
            onChange={(event) => void patch({ podman: { ...settings.podman, enabled: event.target.checked } })}
          />
        </label>
        {platform === 'windows' ? (
          <>
            <label className="opt">
              <span className="k">
                WSL 发行版
                <small>通常是 Ubuntu；留空则用默认发行版</small>
              </span>
              <input
                type="text"
                value={distro}
                onChange={(event) => setDistro(event.target.value)}
                onBlur={() => {
                  if (distro !== settings.podman.distro) void patch({ podman: { ...settings.podman, distro } });
                }}
              />
            </label>
            <label className="opt">
              <span className="k">
                以 root 身份执行
                <small>这台机器的容器在 root podman 域里（-u root）</small>
              </span>
              <input
                type="checkbox"
                checked={settings.podman.rootful}
                onChange={(event) => void patch({ podman: { ...settings.podman, rootful: event.target.checked } })}
              />
            </label>
          </>
        ) : null}
        <label className="opt">
          <span className="k">
            显示未注册容器
            <small>没有在 devdeck.json 里声明的容器也归到「全局」分组，并标上「未注册」</small>
          </span>
          <input
            type="checkbox"
            checked={settings.ui.showUndeclaredContainers}
            onChange={(event) => void patch({ ui: { ...settings.ui, showUndeclaredContainers: event.target.checked } })}
          />
        </label>

        <label className="opt">
          <span className="k">
            定时探活
            <small>面板开着时每 5 秒、收起后每 20 秒确认服务还在应答；连续 3 次没反应就标红，开了自愈的自动重启</small>
          </span>
          <input
            type="checkbox"
            checked={settings.ui.healthCheck}
            onChange={(event) => void patch({ ui: { ...settings.ui, healthCheck: event.target.checked } })}
          />
        </label>

          </>
        ) : null}

        {tab === 'cleanup' ? <CleanupSettingsPanel /> : null}

        {tab === 'general' ? (
          <>
            <h4>外观</h4>
        <div className="opt">
          <span className="k">
            主题
            <small>跟随系统会随系统的深浅色切换；选「日 / 夜」就固定下来</small>
          </span>
          <div className="seg" role="group" aria-label="主题">
            {(
              [
                ['light', '日'],
                ['dark', '夜'],
                ['auto', '跟随系统'],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                className={'seg-b' + (settings.ui.theme === value ? ' on' : '')}
                aria-pressed={settings.ui.theme === value}
                onClick={() => void patch({ ui: { ...settings.ui, theme: value } })}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <h4>全局快捷键</h4>
        <div className="opt">
          <span className="k">
            打开 / 收起面板
            <small>点右边方框，直接按下想用的组合键；Esc 取消</small>
          </span>
          <button
            type="button"
            className={'hotkey' + (hotkeyRecording ? ' rec' : '')}
            onClick={(event) => {
              event.currentTarget.focus();
              setHotkeyRecording(true);
              setHotkeyError('');
            }}
            onBlur={() => setHotkeyRecording(false)}
          >
            {hotkeyRecording ? '按下快捷键…' : hotkeyLabel || '未设置'}
          </button>
        </div>
        {hotkeyError ? <div className="pathline err">{hotkeyError}</div> : null}

        <h4>视图切换快捷键</h4>
        <div className="opt">
          <span className="k">
            服务 / 清理 / 设置
            <small>面板内直接切换主视图；点方框按下组合键，Esc 取消；留空即禁用</small>
          </span>
          <button
            type="button"
            className="link"
            onClick={() => {
              setViewShortcutError('');
              void patch({ ui: { ...settings.ui, viewShortcuts: defaultViewShortcuts(platform) } });
            }}
          >
            恢复默认
          </button>
        </div>
        {VIEW_KEYS.map((v) => {
          const raw = settings.ui.viewShortcuts?.[v.key] ?? defaultViewShortcuts(platform)[v.key];
          const recording = viewRecording === v.key;
          return (
            <div className="opt" key={v.key}>
              <span className="k">{v.label}</span>
              <button
                type="button"
                className={'hotkey' + (recording ? ' rec' : '')}
                onClick={(event) => {
                  event.currentTarget.focus();
                  setViewShortcutError('');
                  setViewRecording(v.key);
                }}
                onBlur={() => setViewRecording((prev) => (prev === v.key ? null : prev))}
              >
                {recording ? '按下快捷键…' : raw ? shortcutLabel(raw, platform) : '已禁用'}
              </button>
            </div>
          );
        })}
        {viewShortcutError ? <div className="pathline err">{viewShortcutError}</div> : null}

        <h4>启动时自动拉起</h4>
        <label className="opt">
          <span className="k">
            启用自动启动
            <small>关掉后 DevDeck 启动时不会拉起任何服务</small>
          </span>
          <input
            type="checkbox"
            checked={settings.ui.autoStartOnLaunch}
            onChange={(event) => void patch({ ui: { ...settings.ui, autoStartOnLaunch: event.target.checked } })}
          />
        </label>
        {(snapshot?.groups ?? [])
          .flatMap((group) => group.services.map((svc) => ({ svc, group })))
          .filter(({ svc }) => svc.kind !== 'port')
          .map(({ svc, group }) => (
            <label className="opt" key={svc.id}>
              <span className="k">
                {svc.name}
                <small>
                  {group.name} · {svc.subtitle}
                </small>
              </span>
              <input
                type="checkbox"
                checked={svc.autoStart}
                onChange={async (event) => {
                  const next = await api.setAutoStart(svc.id, event.target.checked);
                  setSettings(next);
                }}
              />
            </label>
          ))}
        {!(snapshot?.groups ?? []).length ? (
          <div className="pathline">
            <span style={{ color: 'var(--mut)' }}>还没有注册服务</span>
          </div>
        ) : null}

        <h4>挂掉自动重启</h4>
        {(snapshot?.groups ?? [])
          .flatMap((group) => group.services)
          .filter((svc) => svc.kind !== 'port')
          .map((svc) => (
            <label className="opt" key={`ar-${svc.id}`}>
              <span className="k">
                {svc.name}
                <small>{svc.batch ? '批量行不单独重启，成员各自负责' : '进程意外退出后再拉起来'}</small>
              </span>
              <input
                type="checkbox"
                checked={svc.autoRestart}
                disabled={svc.batch}
                onChange={async (event) => {
                  const next = await api.setAutoRestart(svc.id, event.target.checked);
                  setSettings(next);
                }}
              />
            </label>
          ))}

        <h4>应用</h4>
        <label className="opt">
          <span className="k">开机自动启动</span>
          <input
            type="checkbox"
            checked={settings.ui.launchAtLogin}
            onChange={(event) => void patch({ ui: { ...settings.ui, launchAtLogin: event.target.checked } })}
          />
        </label>
        <label className="opt">
          <span className="k">
            退出时停止所有命令
            <small>默认关掉面板不杀你的 dev server</small>
          </span>
          <input
            type="checkbox"
            checked={settings.ui.stopCommandsOnQuit}
            onChange={(event) => void patch({ ui: { ...settings.ui, stopCommandsOnQuit: event.target.checked } })}
          />
        </label>
        <label className="opt">
          <span className="k">有服务出错时托盘图标变色</span>
          <input
            type="checkbox"
            checked={settings.ui.errorIcon}
            onChange={(event) => void patch({ ui: { ...settings.ui, errorIcon: event.target.checked } })}
          />
        </label>

          </>
        ) : null}

        <div className="actions">
          <button type="button" className="mini" onClick={onBack}>
            返回面板
          </button>
          <button type="button" className="mini plain" onClick={() => api.quit()}>
            退出 DevDeck
          </button>
        </div>
      </div>

      <div className="foot">
        <button type="button" onClick={onBack}>
          返回
        </button>
        {/* 设置每改一项就即时保存，这里不再需要「保存」按钮。
            原来那个「保存」发的是空 patch，等于把全部设置一键重置成默认。 */}
        <span className="esc">设置改动即时生效 · ESC 返回</span>
      </div>
    </>
  );
}
