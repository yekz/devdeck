/** Harness Cleanup · 清扫台账（方向 A）：以 harness 为行、以可释放量为列的账本。
 *
 *  进入模块时 App 会把窗口放大到 1180×780，所以主线按宽屏做：
 *  - 台账默认 7 列（Harness / 日志 / 缓存 / 临时 / 可释放 / 文件 / 操作）+ 右侧 320px 明细；
 *    用户把窗口拉窄到 <1000px 才降级成 4 列，日志/缓存/临时折进名字下面一行。
 *  - 台账与明细各自在内部滚动，整页不出现页面级滚动条。
 *  - risk=confirm 的条目默认不清理：体积单独显示「待确认」，绝不并进可释放大数。
 *  - 打开面板先贴 lastScan()（引擎落盘的上次结果），只有手点「重新扫描」才真的扫。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { dataDir, homeDir, localDataDir, tempDir } from '@tauri-apps/api/path';
import { api } from '../api';
import { cleanupApi, newRunId } from './api';
import type {
  CleanupDone,
  CleanupEntry,
  CleanupGroup,
  CleanupHarness,
  CleanupKind,
  CleanupLogMeta,
  CleanupProgress,
  CleanupScan,
  CleanupSettings,
  ProgressView,
} from './types';
import VolumeMap from './VolumeMap';
import './cleanup.css';

const KINDS: CleanupKind[] = ['log', 'cache', 'temp'];
const KIND_LABEL: Record<CleanupKind, string> = { log: '日志', cache: '缓存', temp: '临时' };
const KEEP_DAYS = [1, 2, 3, 4, 5, 7, 15, 30];
/** 路径前缀故意变暗，和设计稿一样只让后半段参与阅读 */
const PATH_ROOTS = [
  '%LOCALAPPDATA%\\',
  '%APPDATA%\\',
  '%USERPROFILE%\\',
  '%SystemRoot%\\',
  '%TEMP%\\',
  '%TMP%\\',
  '~/',
  '~\\',
  // 清理引擎在 macOS 用 display() 把绝对路径压成 {token} 短路径
  '{appdata}/',
  '{appdata}\\',
  '{caches}/',
  '{caches}\\',
  '{logs}/',
  '{logs}\\',
  '{home}/',
  '{localappdata}/',
  '{temp}/',
  '{programdata}/',
];

// ── 格式化 ────────────────────────────────────────────────────────────────

function formatBytes(bytes: number): string {
  const n = Number.isFinite(bytes) && bytes > 0 ? bytes : 0;
  if (n < 1024) return `${Math.round(n)} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = n / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(value >= 10 ? 1 : 2)} ${units[unit]}`;
}

/** 大号数字要把数值和单位拆开排版：3.01 / GB */
function splitBytes(bytes: number): [string, string] {
  const text = formatBytes(bytes);
  const cut = text.lastIndexOf(' ');
  return cut > 0 ? [text.slice(0, cut), text.slice(cut + 1)] : [text, ''];
}

function fmtInt(n: number): string {
  return (Number.isFinite(n) ? n : 0).toLocaleString('en-US');
}

const pad2 = (n: number) => String(n).padStart(2, '0');

function asDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function fmtStamp(value: string | null | undefined): string {
  const date = asDate(value);
  return date
    ? `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`
    : '—';
}

function fmtDayTime(date: Date | null): string {
  return date ? fmtStamp(date.toISOString()) : '—';
}

function ymd(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

function triggerLabel(trigger: string): string {
  if (trigger === 'auto') return '自动';
  if (trigger === 'manual') return '手动';
  return trigger || '—';
}

function basename(file: string): string {
  return file.split(/[\\/]/).pop() ?? file;
}

function splitPath(path: string): [string, string] {
  const root = PATH_ROOTS.find((item) => path.startsWith(item));
  if (root) return [root, path.slice(root.length)];
  const drive = /^[A-Za-z]:[\\/]/.exec(path);
  if (drive) return [drive[0], path.slice(drive[0].length)];
  return ['', path];
}

// ── 打开目录：引擎给的是 ~ / %APPDATA% 这类声明路径，open_path 只认绝对路径 ──

type PathBases = { home: string; roaming: string; local: string; temp: string };

const trimSep = (path: string) => path.replace(/[\\/]+$/, '');
let basesTask: Promise<PathBases> | null = null;

/** 系统目录只问一次，问不到就退回原样（open_path 报错会显示在提示条里） */
function loadBases(): Promise<PathBases> {
  if (!basesTask) {
    basesTask = Promise.all([homeDir(), dataDir(), localDataDir(), tempDir()])
      .then(([home, roaming, local, temp]) => ({
        home: trimSep(home),
        roaming: trimSep(roaming),
        local: trimSep(local),
        temp: trimSep(temp),
      }))
      .catch((error: unknown) => {
        basesTask = null;
        throw error;
      });
  }
  return basesTask;
}

const ENV_BASES: Record<string, keyof PathBases> = {
  APPDATA: 'roaming',
  LOCALAPPDATA: 'local',
  USERPROFILE: 'home',
  TEMP: 'temp',
  TMP: 'temp',
};

/** cleanup.mjs 的 display() 在 macOS 把绝对路径压成 {token} 短路径，
 *  TOKENS 表（脚本 47-55 行）定义了这些 token 的展开值；这里按同一套规则还原，
 *  open_path 只认绝对路径。脚本首次运行会被铺到用户目录且不再覆盖，
 *  所以旧脚本吐出来的 token 也得在前端认得。 */
const TOKEN_RE = /\{(home|appdata|localappdata|caches|logs|temp|programdata)\}/gi;
function tokenBases(bases: PathBases): Record<string, string> {
  return {
    home: bases.home,
    appdata: `${bases.home}/Library/Application Support`,
    localappdata: `${bases.home}/Library/Application Support`,
    caches: `${bases.home}/Library/Caches`,
    logs: `${bases.home}/Library/Logs`,
    temp: bases.temp,
    programdata: '/Library/Application Support',
  };
}

function expandPath(raw: string, bases: PathBases): string {
  const tb = tokenBases(bases);
  let out = raw.replace(TOKEN_RE, (match, name: string) => tb[name.toLowerCase()] ?? match);
  out = out.replace(/^~(?=$|[\\/])/, bases.home);
  out = out.replace(/%([A-Za-z_]+)%/g, (match, name: string) => {
    const key = ENV_BASES[name.toUpperCase()];
    return key ? bases[key] : match;
  });
  return out;
}

const isAbsolutePath = (path: string) =>
  path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path) || path.startsWith('\\\\');

function errText(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

// ── 数据读取 ──────────────────────────────────────────────────────────────

function groupOf(harness: CleanupHarness, kind: CleanupKind): CleanupGroup | undefined {
  return harness.groups.find((group) => group.kind === kind);
}

function pickDefault(items: CleanupHarness[]): string | null {
  const installed = items
    .filter((item) => item.status === 'installed')
    .sort((a, b) => b.reclaim - a.reclaim);
  return installed[0]?.id ?? items[0]?.id ?? null;
}

/** risk=confirm 且没勾「包含需确认项」的条目：只展示，不动。 */
function pendingHits(harness: CleanupHarness): CleanupEntry[] {
  const hits: CleanupEntry[] = [];
  for (const kind of KINDS) {
    const group = groupOf(harness, kind);
    if (!group) continue;
    for (const entry of group.entries) if (entry.pending) hits.push(entry);
  }
  return hits;
}

function entryMeta(entry: CleanupEntry): string {
  const parts = [`${fmtInt(entry.files)} 文件`];
  if (entry.dirs > 0) parts.push(`${fmtInt(entry.dirs)} 目录`);
  if (entry.units > 1) parts.push(`${fmtInt(entry.units)} 项`);
  return parts.join(' · ');
}

function kindLine(harness: CleanupHarness): string {
  return KINDS.map((kind) => {
    const group = groupOf(harness, kind);
    return `${KIND_LABEL[kind]} ${group && group.reclaim > 0 ? formatBytes(group.reclaim) : '—'}`;
  }).join(' · ');
}

/** 路径前半段（~\, %APPDATA%\ 之类）压暗，后半段才是真正要读的部分。 */
function PathText({ path }: { path: string }) {
  const [root, rest] = splitPath(path);
  return (
    <>
      {root ? <span className="cln-root">{root}</span> : null}
      {rest}
    </>
  );
}

/** 明细里的一行路径：可点的做成按钮 + ↗，未安装/不存在的只是文字。 */
function PathLine({
  path,
  canOpen,
  onOpen,
}: {
  path: string;
  canOpen: boolean;
  onOpen: (path: string) => void;
}) {
  if (!canOpen) {
    return (
      <span className="cln-pathline">
        <span className="cln-pathbtn cln-pathstatic" title={path}>
          <PathText path={path} />
        </span>
      </span>
    );
  }
  return (
    <span className="cln-pathline">
      <button
        type="button"
        className="cln-pathbtn"
        title="在资源管理器中打开"
        onClick={(event) => {
          event.stopPropagation();
          onOpen(path);
        }}
      >
        <PathText path={path} />
      </button>
      <button
        type="button"
        className="cln-open"
        title="在资源管理器中打开"
        aria-label={`打开 ${path}`}
        onClick={(event) => {
          event.stopPropagation();
          onOpen(path);
        }}
      >
        ↗
      </button>
    </span>
  );
}

// ── 组件 ──────────────────────────────────────────────────────────────────

type SideMode = 'detail' | 'logs';
type Busy = 'scan' | 'clean' | 'one' | null;

export default function CleanupView() {
  const [settings, setSettings] = useState<CleanupSettings | null>(null);
  const [keepDays, setKeepDays] = useState(3);
  /** 默认 false：risk=confirm 的条目只展示、不动 */
  const [includeConfirm, setIncludeConfirm] = useState(false);
  const [autoEnabled, setAutoEnabled] = useState(false);
  const [autoTime, setAutoTime] = useState('03:00');
  const [scan, setScan] = useState<CleanupScan | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [logs, setLogs] = useState<CleanupLogMeta[]>([]);
  const [sideMode, setSideMode] = useState<SideMode>('detail');
  const [logFile, setLogFile] = useState<string | null>(null);
  const [logText, setLogText] = useState<string | null>(null);
  const [logError, setLogError] = useState<string | null>(null);
  const [logLoading, setLogLoading] = useState(false);
  const [busy, setBusy] = useState<Busy>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  /** 后端广播的实时进度：后台自动清理时 busy 为空，但这里照样有值 */
  const [progressView, setProgressView] = useState<ProgressView | null>(null);
  /** 清理完成后的一条结果条：本次释放了多少（清理后台账已重扫，可释放量是清理后的真实值） */
  const [lastResult, setLastResult] = useState<{ bytes: number; files: number; trigger: string } | null>(null);
  /** 自己点「扫描/清理」时记下 runId：这些轮次的台账由 invoke 返回值更新，
   *  done 事件只负责刷日志；而后台定时器发起的轮次没有登记，done 要负责更新台账。 */
  const ownRuns = useRef<Set<string>>(new Set());
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [samplesOpen, setSamplesOpen] = useState<Record<string, boolean>>({});
  const [nowTick, setNowTick] = useState(() => Date.now());
  /** 右侧明细宽度：跟列表一样记得住，窄窗口不启用（交给 CSS 降级） */
  const [sideW, setSideW] = useState(() => {
    const saved = Number(window.localStorage.getItem('devdeck.cleanup.sideWidth'));
    return Number.isFinite(saved) && saved >= 260 ? Math.min(saved, 560) : 320;
  });
  const [wide, setWide] = useState(() => window.innerWidth >= 1000);

  const busyRef = useRef(false);
  const logSeq = useRef(0);
  const sideDrag = useRef(false);
  // 事件回调里要读到「当前」保留天/需确认勾选，用 ref 避免监听器反复重订阅
  const keepDaysRef = useRef(keepDays);
  keepDaysRef.current = keepDays;
  const includeConfirmRef = useRef(includeConfirm);
  includeConfirmRef.current = includeConfirm;

  const refreshLogs = useCallback(async (): Promise<CleanupLogMeta[]> => {
    try {
      const list = await cleanupApi.logIndex();
      const next = Array.isArray(list) ? list : [];
      setLogs(next);
      return next;
    } catch (e) {
      setError(errText(e));
      return [];
    }
  }, []);

  const readLog = useCallback(async (file: string) => {
    const seq = logSeq.current + 1;
    logSeq.current = seq;
    setLogFile(file);
    setLogText(null);
    setLogError(null);
    setLogLoading(true);
    try {
      const text = await cleanupApi.logRead(file);
      if (logSeq.current === seq) setLogText(text);
    } catch (e) {
      if (logSeq.current === seq) setLogError(errText(e));
    } finally {
      if (logSeq.current === seq) setLogLoading(false);
    }
  }, []);

  // 挂载：设置 + 上次扫描结果都只读，绝不触发扫描。
  useEffect(() => {
    let alive = true;
    void (async () => {
      const [settingsResult, scanResult] = await Promise.allSettled([
        cleanupApi.settings(),
        cleanupApi.lastScan(),
      ]);
      if (!alive) return;

      let policyDays = 3;
      if (settingsResult.status === 'fulfilled') {
        const loaded = settingsResult.value;
        setSettings(loaded);
        setKeepDays(loaded.keepDays);
        setAutoEnabled(loaded.autoEnabled);
        setAutoTime(/^\d{2}:\d{2}$/.test(loaded.autoTime) ? loaded.autoTime : '03:00');
        policyDays = loaded.keepDays;
      } else {
        setError(errText(settingsResult.reason));
      }

      if (scanResult.status === 'fulfilled' && scanResult.value) {
        const saved = scanResult.value;
        setScan(saved);
        setIncludeConfirm(!!saved.includeConfirm);
        setSelectedId(pickDefault(saved.items));
        // 上次扫描用的保留天数和当前设置不一致时，提示重新扫描，别让数字撒谎
        const days = settingsResult.status === 'fulfilled' ? policyDays : saved.keepDays;
        if (settingsResult.status !== 'fulfilled' && saved.keepDays > 0) {
          setKeepDays(saved.keepDays);
        }
        if (saved.keepDays !== days) setDirty(true);
      }
      void refreshLogs();
    })();
    return () => {
      alive = false;
    };
  }, [refreshLogs]);

  // 「下次自动」跟着时钟走，不必秒级刷新。
  useEffect(() => {
    if (!autoEnabled) return;
    const timer = window.setInterval(() => setNowTick(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [autoEnabled]);

  // 明细栏宽度：拖动时整窗接管指针，松手还原文本选择（和服务列表的 vbar 一个做法）
  useEffect(() => {
    const move = (event: PointerEvent) => {
      if (!sideDrag.current) return;
      setSideW((width) => Math.min(560, Math.max(260, width - event.movementX)));
    };
    const up = () => {
      if (!sideDrag.current) return;
      sideDrag.current = false;
      document.body.style.removeProperty('user-select');
      document.body.style.removeProperty('cursor');
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    return () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
  }, []);

  useEffect(() => {
    window.localStorage.setItem('devdeck.cleanup.sideWidth', String(sideW));
  }, [sideW]);

  useEffect(() => {
    const onResize = () => setWide(window.innerWidth >= 1000);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const rows = useMemo(() => {
    const items = scan?.items ?? [];
    const rank = (item: CleanupHarness) =>
      item.status === 'installed' ? 0 : item.status === 'empty' ? 1 : 2;
    return [...items].sort((a, b) => rank(a) - rank(b) || b.reclaim - a.reclaim);
  }, [scan]);

  const selected = useMemo(
    () => rows.find((item) => item.id === selectedId) ?? null,
    [rows, selectedId],
  );

  /** 台账里的对比条都以最大那一行为满格，和体积地图是同一把尺子 */
  const maxReclaim = useMemo(
    () => rows.reduce((max, item) => Math.max(max, item.reclaim), 0) || 1,
    [rows],
  );

  // 扫描结果换了一批之后，选中项要落在仍然存在的那一行上。
  useEffect(() => {
    if (rows.length === 0) {
      if (selectedId !== null) setSelectedId(null);
      return;
    }
    if (selectedId && rows.some((item) => item.id === selectedId)) return;
    setSelectedId(pickDefault(rows));
  }, [rows, selectedId]);

  // 换一行时把明细的临时视图复位，免得上一行选的分类/段带到下一行。
  // 重扫不会改 selectedId，所以不会打断正在看的清理明细。
  useEffect(() => {
    setDetailKind('all');
    setDetailPart('clean');
  }, [selectedId]);

  /** 待确认体积只统计「默认不清理」的部分，绝不并进可释放大数 */
  const confirmStats = useMemo(() => {
    let count = 0;
    const byHarness = new Map<string, number>();
    for (const harness of scan?.items ?? []) {
      if (harness.confirmBytes > 0) byHarness.set(harness.id, harness.confirmBytes);
      for (const group of harness.groups) {
        for (const entry of group.entries) if (entry.pending) count += 1;
      }
    }
    return { count, bytes: scan?.totals.confirm ?? 0, byHarness };
  }, [scan]);

  /** 右侧明细的段内折叠：一屏之内用 tab 把低优先级内容收起来，不再三段长堆叠。 */
  const [detailPart, setDetailPart] = useState<'clean' | 'keep' | 'probe'>('clean');
  const [detailKind, setDetailKind] = useState<CleanupKind | 'all'>('all');

  const selPending = useMemo(() => (selected ? pendingHits(selected) : []), [selected]);

  const detailGroups = useMemo(() => {
    if (!selected) return [];
    return KINDS.map((kind) => groupOf(selected, kind)).filter(
      (group): group is CleanupGroup => !!group && group.entries.length > 0,
    );
  }, [selected]);

  /** 分类胶囊过滤后的组；重扫后 detailKind 可能指向已消失的分类，这里兜底不报错。 */
  const visibleGroups = useMemo(
    () => detailGroups.filter((group) => detailKind === 'all' || group.kind === detailKind),
    [detailGroups, detailKind],
  );

  const totalReleased = useMemo(
    () => logs.reduce((sum, meta) => sum + (meta.reclaim ?? 0), 0),
    [logs],
  );

  const nextAuto = useMemo(() => {
    if (!autoEnabled) return null;
    const [hh, mm] = autoTime.split(':').map((part) => Number(part));
    const now = new Date(nowTick);
    const at = new Date(now);
    at.setHours(Number.isFinite(hh) ? hh : 3, Number.isFinite(mm) ? mm : 0, 0, 0);
    if (at.getTime() <= now.getTime() || settings?.lastAutoDate === ymd(now)) {
      at.setDate(at.getDate() + 1);
    }
    return at;
  }, [autoEnabled, autoTime, nowTick, settings?.lastAutoDate]);

  const applyScan = useCallback((result: CleanupScan) => {
    setScan(result);
    setDirty(false);
    setIncludeConfirm(!!result.includeConfirm);
    if (Number.isFinite(result.keepDays) && result.keepDays > 0) setKeepDays(result.keepDays);
    setSelectedId((prev) =>
      prev && result.items.some((item) => item.id === prev) ? prev : pickDefault(result.items),
    );
  }, []);

  /** 单条清理只回被清的那一个 item：按 id 并回台账，其余行保持原样，再重算总计。 */
  const mergeScan = useCallback((result: CleanupScan) => {
    setScan((prev) => {
      if (!prev) return result;
      const patched = new Map(result.items.map((item) => [item.id, item]));
      const items = prev.items.map((item) => patched.get(item.id) ?? item);
      const known = new Set(prev.items.map((item) => item.id));
      for (const item of result.items) if (!known.has(item.id)) items.push(item);
      const totals = items.reduce(
        (acc, item) => {
          acc.reclaim += item.reclaim ?? 0;
          acc.files += item.files ?? 0;
          acc.dirs += item.dirs ?? 0;
          acc.confirm += item.confirmBytes ?? 0;
          for (const group of item.groups) acc.bytes += group.bytes ?? 0;
          return acc;
        },
        { reclaim: 0, files: 0, dirs: 0, bytes: 0, confirm: 0, removed: result.totals.removed ?? 0 },
      );
      return {
        ...prev,
        action: result.action,
        trigger: result.trigger,
        scannedAt: result.scannedAt,
        dryRun: result.dryRun,
        failed: result.failed,
        logPath: result.logPath ?? prev.logPath,
        items,
        totals,
      };
    });
  }, []);

  /** 一轮清理（手动 / 后台自动）结束后的收尾，两边共用：
   *  1) 用 clean 结果里的「本次释放量」记一条结果条；
   *  2) 重新扫一遍（dry-run）把台账刷新到**清理后的真实剩余量** ——
   *     clean 结果的 totals.reclaim 是本轮删掉的量，不是剩余量，
   *     直接贴上去会让「可释放」看起来跟没清一样，这正是那个 bug 的观感；
   *  3) 刷新执行日志并读最新一条。 */
  const finishClean = useCallback(
    async (result: CleanupScan) => {
      setLastResult({
        bytes: result.totals?.reclaim ?? 0,
        files: result.totals?.files ?? 0,
        trigger: result.trigger || 'manual',
      });
      const list = await refreshLogs();
      if (list[0]) void readLog(list[0].file);
      try {
        const after = await cleanupApi.scan(
          keepDaysRef.current,
          undefined,
          includeConfirmRef.current,
          `post-${newRunId()}`,
        );
        applyScan(after);
      } catch {
        // 重扫失败也不能把界面留在旧台账：至少用 clean 结果并回被清的行
        mergeScan(result);
      }
    },
    [applyScan, mergeScan, refreshLogs, readLog],
  );

  // 后端广播：逐行进度 → 进度条；一轮结束 → 刷新台账与日志。
  // 后台定时器发起的自动清理不经过这里的 invoke，全靠这条事件把界面拉回最新 ——
  // 这正是「清理后没有自动更新」的根因：以前只有 invoke 返回值会更新台账。
  useEffect(() => {
    const offProgress = cleanupApi.onProgress((p: CleanupProgress) => {
      setProgressView((prev) => {
        const same = !!prev && prev.runId === (p.runId ?? '');
        // 最近几条不同的路径做成一条会滚动的「当前动作」流水
        const recent = p.path
          ? [p.path, ...(same ? prev.recent : [])].filter((v, i, a) => a.indexOf(v) === i).slice(0, 3)
          : same
            ? prev.recent
            : [];
        return {
          runId: p.runId ?? '',
          action: p.action,
          trigger: p.trigger,
          phase: p.phase,
          harness: p.harness || '',
          percent: Math.max(0, Math.min(100, Math.round(p.percent ?? 0))),
          bytes: p.bytes ?? 0,
          files: p.files ?? 0,
          elapsed: p.elapsed ?? 0,
          path: p.path || '',
          recent,
        };
      });
    });

    const offDone = cleanupApi.onDone((d: CleanupDone) => {
      setProgressView(null);
      const mine = ownRuns.current.delete(d.runId);
      // 我点的那轮：台账/重扫由 runClean 自己收尾，done 不再插手，避免重复。
      // 后台定时器发起的自动清理：没有 invoke，全靠这里把界面拉回最新 ——
      // 这正是「清理后没有自动更新」的根因。
      if (!mine) {
        if (d.action === 'clean') void finishClean(d.result);
        else {
          applyScan(d.result);
          void refreshLogs();
        }
      }
    });

    return () => {
      offProgress();
      offDone();
    };
  }, [applyScan, finishClean, refreshLogs]);

  /** 声明路径（~\、%APPDATA%\）先换成绝对路径，open_path 只认后者。 */
  const openPath = useCallback(async (raw: string) => {
    try {
      const target = isAbsolutePath(raw) ? raw : expandPath(raw, await loadBases());
      await api.openPath(target);
    } catch (e) {
      setError(`打不开 ${raw}：${errText(e)}`);
    }
  }, []);

  const runScan = async () => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy('scan');
    setError(null);
    const runId = newRunId();
    ownRuns.current.add(runId);
    try {
      applyScan(await cleanupApi.scan(keepDays, undefined, includeConfirm, runId));
    } catch (e) {
      setError(errText(e));
    } finally {
      busyRef.current = false;
      setBusy(null);
    }
  };

  const runClean = async (only?: string) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(only ? 'one' : 'clean');
    setBusyId(only ?? null);
    setError(null);
    const runId = newRunId();
    ownRuns.current.add(runId);
    try {
      const result = await cleanupApi.clean(keepDays, only, includeConfirm, 'manual', runId);
      // 和后台自动清理共用同一套收尾：记「本次释放」+ 重扫到清理后的真实剩余量 + 刷日志。
      // 以前这里直接 applyScan(cleanResult)，而它的 totals.reclaim 是「刚删掉的量」，
      // 贴上去后「可释放」几乎不变，看起来就跟没更新一样。
      await finishClean(result);
    } catch (e) {
      setError(errText(e));
    } finally {
      busyRef.current = false;
      setBusy(null);
      setBusyId(null);
    }
  };

  const patchSettings = async (patch: Partial<CleanupSettings>) => {
    setError(null);
    try {
      setSettings(await cleanupApi.setSettings(patch));
    } catch (e) {
      setError(errText(e));
    }
  };

  const chooseKeepDays = (days: number) => {
    if (days === keepDays) return;
    setKeepDays(days);
    setDirty(true);
    void patchSettings({ keepDays: days });
  };

  const toggleAuto = () => {
    const next = !autoEnabled;
    setAutoEnabled(next);
    void patchSettings({ autoEnabled: next });
  };

  const onAutoTime = (value: string) => {
    setAutoTime(value);
    if (/^\d{2}:\d{2}$/.test(value)) void patchSettings({ autoTime: value });
  };

  const openLogDir = () => {
    void cleanupApi.openLogDir().catch((e) => setError(errText(e)));
  };

  const toggleSamples = (key: string) =>
    setSamplesOpen((prev) => ({ ...prev, [key]: !prev[key] }));

  // 打开「全部执行日志」时默认读最新一条。
  useEffect(() => {
    if (sideMode !== 'logs' || logFile || logs.length === 0) return;
    void readLog(logs[0].file);
  }, [sideMode, logFile, logs, readLog]);

  const [bigValue, bigUnit] = splitBytes(scan?.totals.reclaim ?? 0);
  const totalFiles = scan?.totals.files ?? 0;
  const totalDirs = scan?.totals.dirs ?? 0;
  const selectedEntries = selected
    ? selected.groups.reduce((sum, group) => sum + group.entries.length, 0)
    : 0;

  return (
    <div className="cln" aria-busy={busy !== null}>
      {/* 抬头：单行，可释放量是整页唯一的大红字；需确认体积单独角标，不进大数 */}
      <div className="cln-facts">
        <div className="cln-big">
          <b>{scan ? bigValue : '—'}</b>
          {scan ? <u>{bigUnit}</u> : null}
          <span className="cln-big-lb">可释放</span>
        </div>
        <div className="cln-fact">
          <span className="cln-kl">范围</span>
          <em>{scan ? `${fmtInt(totalFiles)} 文件 / ${fmtInt(totalDirs)} 目录` : '尚未扫描'}</em>
        </div>
        {confirmStats.bytes > 0 ? (
          <span
            className="cln-confirm"
            title="需确认项默认不清理；勾选工具条「包含需确认项」才会计入并删除"
          >
            待确认 {formatBytes(confirmStats.bytes)}
          </span>
        ) : null}
        <div className="cln-fact cln-fact-keep">
          <span className="cln-kl">保留</span>
          <em>
            {keepDays} 天{dirty ? ' *' : ''}
          </em>
        </div>
        <div className="cln-fact">
          <span className="cln-kl">自动</span>
          <em className={autoEnabled ? 'cln-mono' : ''}>
            {autoEnabled ? fmtDayTime(nextAuto) : '关闭'}
          </em>
        </div>
        <div className="cln-stamp">
          {scan ? (
            <>
              <b>扫描 {fmtStamp(scan.scannedAt)}</b>
              <span>
                {scan.dryRun ? 'dry-run · 未删除' : `已清理 · 释放 ${formatBytes(scan.totals.reclaim)}`}
                {scan.includeConfirm ? ' · 含需确认项' : ''}
                {scan.failed.length > 0 ? ` · ${scan.failed.length} 条失败` : ''}
              </span>
            </>
          ) : (
            <>
              <b>尚未扫描</b>
              <span>点「重新扫描」开始</span>
            </>
          )}
        </div>
      </div>

      {/* 工具条：保留天数 / 自动清理 / 包含需确认项 / 两个动作 */}
      <div className="cln-bar">
        <div className="cln-seg">
          <span className="cln-lb">保留</span>
          <div className="cln-days" role="group" aria-label="保留天数">
            {KEEP_DAYS.map((days) => (
              <button
                key={days}
                type="button"
                className={days === keepDays ? 'cln-on' : ''}
                aria-pressed={days === keepDays}
                disabled={busy !== null}
                onClick={() => chooseKeepDays(days)}
              >
                {days}
              </button>
            ))}
          </div>
          <span className="cln-lb cln-days-unit">天</span>
        </div>

        <div className="cln-seg">
          <span className="cln-lb" title="每天固定时间自动清理">
            自动
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={autoEnabled}
            aria-label="每天自动清理"
            className="cln-sw"
            disabled={busy !== null || !settings}
            onClick={toggleAuto}
          >
            <i />
          </button>
          <input
            className="cln-time"
            type="time"
            value={autoTime}
            aria-label="自动清理时间"
            disabled={!autoEnabled || busy !== null}
            onChange={(event) => onAutoTime(event.target.value)}
          />
          <span className="cln-lb cln-auto-note">每天全量</span>
        </div>

        <label
          className="cln-check"
          title="risk=confirm 的非常规缓存默认不动；勾选后扫描和清理都会带上它们"
        >
          <input
            type="checkbox"
            checked={includeConfirm}
            disabled={busy !== null}
            onChange={(event) => {
              const next = event.target.checked;
              setIncludeConfirm(next);
              setDirty(true);
            }}
          />
          <span>包含需确认项</span>
          <small>非常规缓存，默认不动</small>
        </label>

        <div className="cln-seg cln-actions">
          <span className="cln-busy">
            {busy === 'scan'
              ? '扫描中…'
              : busy === 'one'
                ? '只清选中的 harness…'
                : busy === 'clean'
                  ? '正在删除文件…'
                  : ''}
          </span>
          <button
            type="button"
            className="cln-btn"
            disabled={busy !== null}
            onClick={() => void runScan()}
          >
            {busy === 'scan' ? '扫描中…' : '重新扫描'}
          </button>
          <button
            type="button"
            className="cln-btn red"
            disabled={busy !== null || !scan || scan.totals.reclaim <= 0}
            title={
              !scan
                ? '先扫描一次'
                : confirmStats.count > 0
                  ? includeConfirm
                    ? `含 ${confirmStats.count} 项需确认，会一并删除`
                    : `另有 ${confirmStats.count} 项需确认，默认不清理`
                  : '删除所有到期的日志 / 缓存 / 临时文件'
            }
            onClick={() => void runClean()}
          >
            {busy === 'clean' ? '清理中…' : '全部清理'}
          </button>
        </div>
      </div>

      {/* 实时进度：工具条下方一条全宽横条。扫描 / 手动清理 / 后台自动清理都靠
          后端广播的 progress 事件驱动，进度条不再依赖 invoke 何时返回。 */}
      {progressView ? (
        <div className="cln-prog" role="status" aria-live="polite">
          <div className="cln-prog-top">
            <span className="cln-prog-tag">
              {progressView.action === 'scan'
                ? '正在扫描'
                : progressView.trigger === 'auto'
                  ? '自动清理中'
                  : '正在清理'}
            </span>
            <b className="cln-prog-harness" title={progressView.harness}>
              {progressView.harness || '准备中'}
            </b>
            <span className="cln-prog-sp" />
            <span className="cln-prog-nums">
              {formatBytes(progressView.bytes)} · {fmtInt(progressView.files)} 文件 ·{' '}
              {(progressView.elapsed / 1000).toFixed(1)}s
            </span>
            <b className="cln-prog-pct">{progressView.percent}%</b>
          </div>
          <div className="cln-prog-track">
            <i className="cln-prog-fill" style={{ width: `${progressView.percent}%` }} />
          </div>
          <div className="cln-prog-path" title={progressView.path}>
            {progressView.phase === 'plan' ? '分析目录…' : progressView.path ? '正在删除：' : '整理中…'}
            {progressView.phase === 'delete' && progressView.path ? (
              <span className="cln-prog-path-txt">
                <PathText path={progressView.path} />
              </span>
            ) : null}
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="cln-notice bad">
          <b>失败</b>
          <span>{error}</span>
          <button type="button" className="cln-link" onClick={() => setError(null)}>
            关闭
          </button>
        </div>
      ) : null}

      {/* 刚清完的一轮给一条结果条：本次真正释放了多少。
          大号「可释放」已经重扫成清理后的剩余量，这条负责回答「刚才那一下清掉了啥」。 */}
      {lastResult && !progressView ? (
        <div className="cln-result" role="status">
          <span className="cln-result-tag">
            {lastResult.trigger === 'auto' ? '自动清理完成' : '清理完成'}
          </span>
          <b>本次释放 {formatBytes(lastResult.bytes)}</b>
          <span className="cln-result-sub">
            {fmtInt(lastResult.files)} 文件 · 台账已刷新为清理后的剩余量
          </span>
          <button type="button" className="cln-link" onClick={() => setLastResult(null)}>
            关闭
          </button>
        </div>
      ) : null}

      {/* 体积地图（方向 B 定稿）：一块面积 = 一个 harness 的可释放体积，
          一眼看出总量压在前几项，点一块就在右栏看它的明细 */}
      {scan && rows.length ? (
        <VolumeMap
          items={scan.items}
          selectedId={selectedId}
          onSelect={(id) => {
            setSelectedId(id);
            setSideMode('detail');
          }}
        />
      ) : null}

      <div className="cln-main">
        {/* 左：台账。窄屏 4 列，≥1000px 展开 7 列 */}
        <div className="cln-left">
          {!scan ? (
            <div className="cln-empty">
              <b>还没有扫描记录</b>
              <p>
                扫描要遍历每个 harness 的日志目录，本机 16 个约需数秒，所以启动时不会自动扫，免得一开面板就卡住。点「重新扫描」开始。
              </p>
              <button
                type="button"
                className="cln-btn solid"
                disabled={busy !== null}
                onClick={() => void runScan()}
              >
                {busy === 'scan' ? '扫描中…' : '重新扫描'}
              </button>
            </div>
          ) : rows.length === 0 ? (
            <div className="cln-empty">
              <b>扫描结果为空</b>
              <p>没有匹配到任何 harness，检查 scripts/harness-cleanup/harness-rules.json。</p>
            </div>
          ) : (
            <table className="cln-table">
              <thead>
                <tr>
                  <th className="cln-l">HARNESS</th>
                  <th className="cln-kindcol">日志</th>
                  <th className="cln-kindcol">缓存</th>
                  <th className="cln-kindcol">临时</th>
                  <th>可释放</th>
                  <th>文件</th>
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((harness) => {
                  const on = harness.id === selectedId;
                  const missing = harness.status === 'missing';
                  const confirmBytes = confirmStats.byHarness.get(harness.id) ?? 0;
                  // 一行一条：第二行只留状态（未安装 / 无可清理 / 需确认），不再摊检测路径
                  // 区分「确实空」和「装了、扫到数据但都在保留期内」——后者不是没装，
                  // 只是没东西可清，旧文案「无可清理」容易被读成程序没扫到它。
                  const scannedBytes = harness.groups.reduce((sum, g) => sum + (g.bytes ?? 0), 0);
                  const statusLine = missing
                    ? `未安装 · ${harness.probes.length} 条检测路径均不存在`
                    : harness.status === 'empty'
                      ? scannedBytes > 0
                        ? `已安装 · 暂无过期文件（扫到 ${formatBytes(scannedBytes)}）`
                        : '已安装 · 无可清理'
                      : confirmBytes > 0
                        ? `含需确认项 ${formatBytes(confirmBytes)}`
                        : '';
                  return (
                    <tr
                      key={harness.id}
                      className={`${on ? 'cln-row-on' : ''}${missing ? ' cln-row-missing' : ''}`}
                      tabIndex={0}
                      onClick={() => setSelectedId(harness.id)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault();
                          setSelectedId(harness.id);
                        }
                      }}
                    >
                      <td className="cln-l">
                        <span className="cln-title">
                          <span
                            className={`cln-dot${
                              harness.status === 'installed'
                                ? ''
                                : harness.status === 'empty'
                                  ? ' cln-dot-empty'
                                  : ' cln-dot-missing'
                            }`}
                            aria-hidden="true"
                          />
                          <span className="cln-title-text">{harness.name}</span>
                          {confirmBytes > 0 ? (
                            <span
                              className="cln-gate"
                              title={`其中 ${formatBytes(confirmBytes)} 需确认，默认不清理`}
                            >
                              需确认
                            </span>
                          ) : null}
                        </span>
                        {statusLine ? <span className="cln-sub">{statusLine}</span> : null}
                        <span className="cln-sub cln-sub-kinds">
                          {kindLine(harness)}
                        </span>
                      </td>
                      {KINDS.map((kind) => {
                        const group = groupOf(harness, kind);
                        const value = group?.reclaim ?? 0;
                        return (
                          <td
                            key={kind}
                            className={`cln-kindcol${value > 0 ? '' : ' cln-zero'}`}
                            title={
                              group
                                ? `扫描 ${formatBytes(group.bytes)} · ${fmtInt(group.files)} 文件`
                                : '没有这类目录'
                            }
                          >
                            {value > 0 ? formatBytes(value) : '—'}
                          </td>
                        );
                      })}
                      <td className="cln-tot">
                        <span className="cln-totv">
                          {harness.reclaim > 0 ? formatBytes(harness.reclaim) : '—'}
                        </span>
                        {harness.reclaim > 0 ? (
                          <span
                            className="cln-cmp"
                            title={`${((harness.reclaim / maxReclaim) * 100).toFixed(0)}% of ${formatBytes(
                              maxReclaim,
                            )}（最大项）· 日志 ${formatBytes(groupOf(harness, 'log')?.reclaim ?? 0)} / 缓存 ${formatBytes(
                              groupOf(harness, 'cache')?.reclaim ?? 0,
                            )} / 临时 ${formatBytes(groupOf(harness, 'temp')?.reclaim ?? 0)}`}
                          >
                            <i
                              className="cln-cmp-bar"
                              style={{ width: `${(harness.reclaim / maxReclaim) * 100}%` }}
                            />
                          </span>
                        ) : null}
                      </td>
                      <td>{harness.files > 0 ? fmtInt(harness.files) : '—'}</td>
                      <td>
                        <div className="cln-act">
                          <button
                            type="button"
                            className={`cln-mini${on ? ' cln-mini-on' : ''}`}
                            disabled={busy !== null || harness.reclaim <= 0}
                            title={
                              missing
                                ? '未安装，不能清理'
                                : harness.reclaim <= 0
                                  ? '没有到期的可清理项'
                                  : `只清 ${harness.name}`
                            }
                            onClick={(event) => {
                              event.stopPropagation();
                              void runClean(harness.id);
                            }}
                          >
                            {busy === 'one' && busyId === harness.id ? '清理中' : '清理'}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {/* 拖拽条只在宽屏出现；窄屏由 CSS 固定降级 */}
        {wide ? (
          <div
            className="cln-grip"
            title="拖动调整明细宽度"
            onPointerDown={(event) => {
              event.preventDefault();
              sideDrag.current = true;
              document.body.style.userSelect = 'none';
              document.body.style.cursor = 'col-resize';
            }}
          />
        ) : null}

        {/* 右：明细 / 执行日志 */}
        <aside className="cln-side" style={wide ? { width: sideW } : undefined}>
          {sideMode === 'logs' ? (
            <>
              <div className="cln-side-h">
                <b>执行日志</b>
                <span>{logs.length} 次</span>
                <span className="cln-sp" />
                <button type="button" className="cln-btn" title="打开日志目录" onClick={openLogDir}>
                  日志目录
                </button>
                <button type="button" className="cln-btn" onClick={() => setSideMode('detail')}>
                  返回
                </button>
              </div>
              {logs.length === 0 ? (
                <div className="cln-empty">
                  <b>还没有执行记录</b>
                  <p>执行一次清理后，脚本会把这一轮的时间、触发方式、释放量和失败数写进日志目录。</p>
                </div>
              ) : (
                <>
                  <div className="cln-log-list">
                    {logs.map((meta) => (
                      <button
                        key={meta.id || meta.file}
                        type="button"
                        className={`cln-log-item${logFile === meta.file ? ' cln-log-item-on' : ''}`}
                        title={meta.file}
                        onClick={() => void readLog(meta.file)}
                      >
                        <span className="cln-log-top">
                          <span>{fmtStamp(meta.startedAt)}</span>
                          <span className="cln-trg">{triggerLabel(meta.trigger)}</span>
                          <span className="cln-amt">{formatBytes(meta.reclaim ?? 0)}</span>
                        </span>
                        <span className="cln-log-sub">
                          {fmtInt(meta.removed ?? 0)} 文件删除 · {meta.failed ?? 0} 失败 · 保留{' '}
                          {meta.keepDays ?? 0} 天
                        </span>
                      </button>
                    ))}
                  </div>
                  <div className="cln-log-head">
                    <b>{logFile ? basename(logFile) : '未选择日志'}</b>
                    <span>
                      {logLoading ? '读取中…' : logText ? `${logText.split('\n').length} 行` : ''}
                    </span>
                  </div>
                  <pre className="cln-log-pre">{logError ?? logText ?? '点上面一条日志看全文'}</pre>
                </>
              )}
            </>
          ) : selected ? (
            <>
              {/* 明细的视觉焦点：这个 harness 占整页可释放量的份额，一条占比条 + 大数字，
                  下面才是逐条路径。以前三段平铺、没有主次，现在一眼先看到「它有多重」。 */}
              <div className={`cln-dhero${selPending.length > 0 ? ' cln-dhero-warn' : ''}`}>
                <div className="cln-dhero-top">
                  <span className="cln-dhero-tag">选中项</span>
                  <span className="cln-dhero-name" title={selected.name}>
                    {selected.name}
                  </span>
                  <span className="cln-dhero-share">
                    {scan && scan.totals.reclaim > 0
                      ? `${Math.round((selected.reclaim / scan.totals.reclaim) * 100)}%`
                      : '—'}
                  </span>
                </div>
                <div className="cln-dhero-fig">
                  <b>{formatBytes(selected.reclaim)}</b>
                  <span>可释放</span>
                </div>
                <div className="cln-dhero-track">
                  <span
                    className="cln-dhero-fill"
                    style={{
                      width: `${Math.min(100, Math.round((selected.reclaim / (maxReclaim || 1)) * 100))}%`,
                    }}
                  />
                </div>
                <div className="cln-dhero-stats">
                  <span>
                    <b>{fmtInt(selected.files)}</b> 文件
                  </span>
                  <span>
                    <b>{fmtInt(selected.dirs)}</b> 目录
                  </span>
                  <span>
                    <b>{selectedEntries}</b> 条路径
                  </span>
                  {selPending.length > 0 ? (
                    <span className="cln-dhero-pend">
                      <b>{selPending.length}</b> 需确认 · {formatBytes(selPending.reduce((sum, e) => sum + e.confirmBytes, 0))}
                    </span>
                  ) : null}
                </div>
                {selPending.length > 0 ? (
                  <div className="cln-gate-note">需确认项默认不清理，勾选工具条「含需确认项」后才会一并删除</div>
                ) : null}
              </div>

              {/* 段内 tab：把低优先级的保留/检测收起来，清理明细始终在首屏 */}
              <div className="cln-dtabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailPart === 'clean'}
                  className={detailPart === 'clean' ? 'cln-dtab cln-dtab-on' : 'cln-dtab'}
                  onClick={() => setDetailPart('clean')}
                >
                  清理明细 <i>{selectedEntries}</i>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailPart === 'keep'}
                  className={detailPart === 'keep' ? 'cln-dtab cln-dtab-on' : 'cln-dtab'}
                  onClick={() => setDetailPart('keep')}
                >
                  保留项 <i>{selected.keep.length}</i>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={detailPart === 'probe'}
                  className={detailPart === 'probe' ? 'cln-dtab cln-dtab-on' : 'cln-dtab'}
                  onClick={() => setDetailPart('probe')}
                >
                  检测 <i>{selected.probes.length}</i>
                </button>
              </div>

              <div className={`cln-side-body cln-side-body-${detailPart}`}>
                {selected.status === 'missing' ? (
                  <div className="cln-note cln-dhint">
                    未发现安装：这个 harness 只展示检测路径，没有可删除的目录。
                  </div>
                ) : null}

                {/* 分类胶囊：既是过滤也是体量对比，选中态反白，宽条按占比铺底 */}
                <div className="cln-filters">
                  <button
                    type="button"
                    className={`cln-chip${detailKind === 'all' ? ' cln-chip-on' : ''}`}
                    onClick={() => setDetailKind('all')}
                  >
                    全部 <i>{detailGroups.length}</i>
                  </button>
                  {detailGroups.map((group) => (
                    <button
                      key={group.kind}
                      type="button"
                      className={`cln-chip${detailKind === group.kind ? ' cln-chip-on' : ''}`}
                      onClick={() => setDetailKind(group.kind)}
                    >
                      <span
                        className="cln-chip-bar"
                        style={{
                          width: `${Math.max(6, Math.round((group.reclaim / (selected.reclaim || 1)) * 100))}%`,
                        }}
                      />
                      <span className="cln-chip-tx">{KIND_LABEL[group.kind]}</span>
                      <b>{formatBytes(group.reclaim)}</b>
                    </button>
                  ))}
                </div>

                <div className="cln-pane cln-pane-clean">
                  <div className="cln-pt">
                    将被清理{scan ? `（修改时间早于 ${fmtStamp(scan.cutoff)}）` : ''}
                  </div>
                  {visibleGroups.length === 0 ? (
                    <div className="cln-none">
                      {detailGroups.length === 0
                        ? '没有到期的日志 / 缓存 / 临时文件。'
                        : '这一类当前没有到期的路径。'}
                    </div>
                  ) : (
                    visibleGroups.map((group) => (
                      <div className="cln-kblock" key={group.kind}>
                        <div className="cln-kind">
                          <span>{KIND_LABEL[group.kind]}</span>
                          <em>{group.entries.length} 条路径</em>
                          <b>{formatBytes(group.reclaim)}</b>
                        </div>
                        {group.entries.map((entry) => {
                          const key = `${selected.id}|${group.kind}|${entry.path}`;
                          const sampleOpen = !!samplesOpen[key];
                          const canOpenPath = selected.status !== 'missing';
                          return (
                            <div className="cln-entry" key={key}>
                              <div
                                className={`cln-drow${canOpenPath ? ' cln-hit' : ''}`}
                                onClick={canOpenPath ? () => void openPath(entry.path) : undefined}
                              >
                                <div className="cln-pathline">
                                  {entry.pending ? <span className="cln-gate">需确认</span> : null}
                                  <PathLine
                                    path={entry.path}
                                    canOpen={canOpenPath}
                                    onOpen={(path) => void openPath(path)}
                                  />
                                </div>
                                <i title={`模式 ${entry.mode}`}>{entryMeta(entry)}</i>
                                <b
                                  className={entry.bytes > 0 ? undefined : 'cln-zero'}
                                  title={`扫描 ${formatBytes(entry.scanBytes)} · ${fmtInt(
                                    entry.scanFiles,
                                  )} 文件`}
                                >
                                  {entry.bytes > 0 ? formatBytes(entry.bytes) : entry.pending ? '—' : '0 B'}
                                </b>
                              </div>
                              {entry.note ? <div className="cln-note">{entry.note}</div> : null}
                              {entry.pending ? (
                                <div className="cln-pend">
                                  默认不清理 · 需你确认 {formatBytes(entry.confirmBytes)}
                                </div>
                              ) : null}
                              {entry.samples.length > 0 ? (
                                <>
                                  <button
                                    type="button"
                                    className="cln-more"
                                    onClick={() => toggleSamples(key)}
                                  >
                                    {sampleOpen
                                      ? '收起样例'
                                      : `样例 ${Math.min(6, entry.samples.length)} 条`}
                                  </button>
                                  {sampleOpen ? (
                                    <div className="cln-samples">
                                      {entry.samples.slice(0, 6).map((sample) => (
                                        <div className="cln-sample" key={sample.path}>
                                          <p title={sample.path}>
                                            <PathText path={sample.path} />
                                          </p>
                                          <i>
                                            {sample.kind === 'dir'
                                              ? `目录 · ${fmtInt(sample.files)} 文件`
                                              : '文件'}
                                          </i>
                                          <b>{formatBytes(sample.bytes)}</b>
                                        </div>
                                      ))}
                                    </div>
                                  ) : null}
                                </>
                              ) : null}
                            </div>
                          );
                        })}
                      </div>
                    ))
                  )}
                </div>

                <div className="cln-pane cln-pane-keep">
                  <div className="cln-pt">保留项与理由</div>
                  {selected.keep.length === 0 ? (
                    <div className="cln-none">这个 harness 没有登记保留项。</div>
                  ) : (
                    selected.keep.map((keep) => {
                      const canOpenPath = selected.status !== 'missing';
                      return (
                        <div
                          className={`cln-krow${canOpenPath ? ' cln-hit' : ''}`}
                          key={keep.path}
                          onClick={canOpenPath ? () => void openPath(keep.path) : undefined}
                        >
                          <PathLine
                            path={keep.path}
                            canOpen={canOpenPath}
                            onOpen={(path) => void openPath(path)}
                          />
                          <i>{keep.why || '保留'}</i>
                          <b className="cln-zero">{keep.bytes > 0 ? formatBytes(keep.bytes) : '—'}</b>
                        </div>
                      );
                    })
                  )}
                </div>

                <div className="cln-pane cln-pane-probe cln-pane-last">
                  <div className="cln-pt">
                    检测路径（判定为
                    {selected.status === 'missing'
                      ? '未安装'
                      : selected.status === 'empty'
                        ? '已安装但无可清理'
                        : '已安装'}
                    ）
                  </div>
                  {selected.probes.length === 0 ? (
                    <div className="cln-none">规则里没有登记检测路径。</div>
                  ) : (
                    selected.probes.map((probe) => {
                      // 不存在的（尤其整行未安装）不给点：点了只会报错
                      const canOpenPath = probe.exists && selected.status !== 'missing';
                      return (
                        <div
                          className={`cln-probe${canOpenPath ? ' cln-hit' : ''}`}
                          key={probe.path}
                          onClick={canOpenPath ? () => void openPath(probe.path) : undefined}
                        >
                          <PathLine
                            path={probe.path}
                            canOpen={canOpenPath}
                            onOpen={(path) => void openPath(path)}
                          />
                          <span
                            className={`cln-probe-state${probe.exists ? ' cln-probe-exists' : ''}`}
                          >
                            {probe.exists ? '存在' : '不存在'}
                          </span>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
              <div className="cln-side-foot">
                <span>
                  历史 <b>{logs.length}</b> 次
                </span>
                <span>
                  累计释放 <b>{formatBytes(totalReleased)}</b>
                </span>
                <button type="button" className="cln-link" onClick={() => setSideMode('logs')}>
                  全部执行日志
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="cln-side-h">
                <b>明细</b>
              </div>
              <div className="cln-empty">
                <b>左侧选一行</b>
                <p>
                  选中 harness 后，这里列它会删哪些路径、哪些是要保留的库文件，以及它是怎么被判定为已安装 / 未安装的。
                </p>
              </div>
              <div className="cln-side-foot">
                <span>
                  历史 <b>{logs.length}</b> 次
                </span>
                <span>
                  累计释放 <b>{formatBytes(totalReleased)}</b>
                </span>
                <button type="button" className="cln-link" onClick={() => setSideMode('logs')}>
                  全部执行日志
                </button>
              </div>
            </>
          )}
        </aside>
      </div>
    </div>
  );
}
