/** DevDeck 面板：栅格布局 + 明暗变量 + 右侧日志（定稿 dir-4-final 的实现）。 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ServiceAction, ServiceView, Settings, Snapshot } from '../shared/types';
import { api } from './api';

type View = 'panel' | 'settings';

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
  return 'd';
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

export function App() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [theme, setTheme] = useState<'light' | 'dark'>('light');
  const [view, setView] = useState<View>('panel');
  const [selected, setSelected] = useState<string | null>(null);
  const [logs, setLogs] = useState<string[]>([]);
  const [busy, setBusy] = useState<Record<string, boolean>>({});
  const [toast, setToast] = useState<Toast | null>(null);
  const [now, setNow] = useState(() => new Date());
  const selectedRef = useRef<string | null>(null);
  const logBoxRef = useRef<HTMLDivElement | null>(null);

  selectedRef.current = selected;

  const showToast = useCallback((text: string, bad = false) => {
    setToast({ text, bad });
    window.setTimeout(() => setToast((current) => (current && current.text === text ? null : current)), 3800);
  }, []);

  // 快照 / 主题 / 主进程视图指令
  useEffect(() => {
    let alive = true;
    api.snapshot().then((next) => alive && setSnapshot(next));
    api.theme().then((next) => alive && setTheme(next));
    const offSnapshot = api.onSnapshot((next) => setSnapshot(next));
    const offTheme = api.onTheme((next) => setTheme(next));
    const offView = api.onView((payload) => {
      setView(payload.view);
      if (payload.serviceId) setSelected(payload.serviceId);
    });
    const timer = window.setInterval(() => setNow(new Date()), 15_000);
    return () => {
      alive = false;
      offSnapshot();
      offTheme();
      offView();
      window.clearInterval(timer);
    };
  }, []);

  const groups = snapshot?.groups ?? [];
  const flat = useMemo(() => groups.flatMap((group) => group.services), [groups]);
  const current = useMemo(() => flat.find((svc) => svc.id === selected) ?? null, [flat, selected]);
  const wide = view === 'panel' && !!selected;

  // 窗口宽度跟着日志走
  useEffect(() => {
    api.panelResize(wide);
  }, [wide]);

  // 选中项消失（项目被移除）时收起
  useEffect(() => {
    if (selected && snapshot && !flat.some((svc) => svc.id === selected)) setSelected(null);
  }, [selected, snapshot, flat]);

  // 日志跟随
  useEffect(() => {
    api.follow(selected);
    if (!selected) {
      setLogs([]);
      return;
    }
    let alive = true;
    api.logs(selected, 200).then((lines) => alive && setLogs(lines));
    return () => {
      alive = false;
    };
  }, [selected]);

  useEffect(
    () =>
      api.onLog((chunk) => {
        if (chunk.serviceId !== selectedRef.current) return;
        setLogs((prev) => [...prev, ...chunk.lines].slice(-400));
      }),
    [],
  );

  useEffect(() => {
    const box = logBoxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [logs]);

  const runAction = useCallback(
    async (svc: ServiceView, action: ServiceAction) => {
      setBusy((prev) => ({ ...prev, [svc.id]: true }));
      const result = await api.act(svc.id, action);
      setBusy((prev) => {
        const next = { ...prev };
        delete next[svc.id];
        return next;
      });
      if (!result.ok) showToast(`${svc.name}：${result.error ?? '操作失败'}`, true);
    },
    [showToast],
  );

  const pickAndImport = useCallback(async () => {
    const dir = await api.pickDirectory();
    if (!dir) return;
    const result = await api.importProject(dir);
    if (result.ok) {
      await api.addScanRoot(dir);
      showToast(`已写入 ${result.written ?? 'devdeck.json'}，注册 ${result.services ?? 0} 个服务`);
      await api.refresh();
    } else {
      showToast(result.error ?? '导入失败', true);
    }
  }, [showToast]);

  const refresh = useCallback(async () => {
    await api.refresh();
    showToast('已重新扫描');
  }, [showToast]);

  // 键盘
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target && /input|select|textarea/i.test(target.tagName)) return;
      const index = current ? flat.findIndex((svc) => svc.id === current.id) : -1;

      if (event.key === 'Escape') {
        event.preventDefault();
        if (view === 'settings') setView('panel');
        else if (selected) setSelected(null);
        else api.hide();
        return;
      }
      if (view !== 'panel') return;

      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        if (!flat.length) return;
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const nextIndex = index < 0 ? (delta > 0 ? 0 : flat.length - 1) : (index + delta + flat.length) % flat.length;
        setSelected(flat[nextIndex].id);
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
      if (key === 'l' && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        setSelected((prev) => (prev ? null : flat[0]?.id ?? null));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [view, current, flat, busy, selected, runAction]);

  const hasError = flat.some((svc) => svc.state === 'error');
  const running = snapshot?.runningCount ?? 0;
  const total = snapshot?.totalCount ?? 0;

  return (
    <div className={`panel ${theme === 'dark' ? 'dark' : ''} ${wide ? 'wide' : ''}`}>
      <div className="mast">
        <span className={`mk ${hasError ? 'err' : ''}`} />
        <span className="wm">DEVDECK</span>
        <span className="clk">{clockText(now)}</span>
      </div>

      {view === 'panel' ? (
        <>
          <div className="count">
            <b>{running}</b>
            <div className="ct">
              <span>SERVICES RUNNING</span>
              <span>OF {total} REGISTERED</span>
            </div>
          </div>

          {snapshot && flat.length === 0 ? (
            <div className="empty">
              <b>还没有注册任何服务</b>
              在项目根目录放一个 devdeck.json，或点「新增项目」从 package.json 自动生成。扫描根目录在「设置」里。
            </div>
          ) : null}

          <div className="split">
            <div className="list">
              {groups.map((group, groupIndex) => {
                const groupRunning = group.services.filter((svc) => svc.state === 'running').length;
                return (
                  <div className="grp" key={group.name}>
                    <div className="sec">
                      <i>{String(groupIndex + 1).padStart(2, '0')}</i>
                      <span>{group.name.toUpperCase()}</span>
                      <em>
                        {groupRunning} / {group.services.length}
                      </em>
                    </div>
                    {group.services.map((svc) => {
                      const isBusy = !!busy[svc.id];
                      const action: ServiceAction | null = svc.canStop ? 'stop' : svc.canStart ? 'start' : null;
                      return (
                        <div
                          key={svc.id}
                          className={`row ${selected === svc.id ? 'hot' : ''}`}
                          onClick={() => setSelected((prev) => (prev === svc.id ? null : svc.id))}
                          onDoubleClick={() => {
                            if (svc.url) void api.openUrl(svc.url);
                            else if (svc.projectPath) void api.openPath(svc.projectPath);
                          }}
                          title={`${svc.detail || svc.status}\n${svc.projectPath ?? ''}`}
                        >
                          <div className="nm">
                            {svc.name}
                            <small>{svc.subtitle || svc.state}</small>
                          </div>
                          <div className="pt">{svc.port ?? '—'}</div>
                          <div className={`st ${stateClass(svc)}`}>
                            <span className="lbl">{svc.status || svc.state}</span>
                          </div>
                          <div className="au">
                            {svc.kind === 'port' ? null : (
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
                                  void runAction(svc, action);
                                }}
                              >
                                {isBusy ? '…' : action === 'stop' ? '■ 停止' : '▶ 启动'}
                              </button>
                            ) : (
                              <span className="nol" title={svc.detail || '这个服务的端口由别的进程占用，去那里管'}>
                                —
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                );
              })}
            </div>

            {current ? (
              <div className="side">
                <div className="side-h">
                  <b>STDOUT</b>
                  <span>
                    {current.name} · 最后 {logs.length} 行
                  </span>
                  <em>{current.port ? `:${current.port}` : current.state}</em>
                </div>
                <div className="side-b" ref={logBoxRef}>
                  {logs.length ? (
                    logs.map((line, index) => renderLogLine(line, index))
                  ) : (
                    <div className="none">（还没有输出{current.state === 'stopped' ? '，服务未运行' : '，稍等'}）</div>
                  )}
                </div>
                <div className="side-f">
                  {current.detail || current.status}
                  {' · '}L 收起日志
                </div>
              </div>
            ) : null}
          </div>

          {snapshot && !snapshot.podman.available ? (
            <div className="banner">
              <b>PODMAN</b>
              {snapshot.podman.error || `WSL 发行版 ${snapshot.podman.distro} 不可用`}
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
            <button type="button" onClick={() => setView('settings')}>
              设置
            </button>
            <span className="esc">ESC 关闭</span>
          </div>
        </>
      ) : (
        <SettingsView
          snapshot={snapshot}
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
  onToast: (text: string, bad?: boolean) => void;
  onBack: () => void;
  onImport: () => void;
}

function SettingsView({ snapshot, onToast, onBack, onImport }: SettingsProps) {
  const [settings, setSettings] = useState<Settings | null>(snapshot?.settings ?? null);
  const [distro, setDistro] = useState(snapshot?.settings.podman.distro ?? 'Ubuntu');

  useEffect(() => {
    if (snapshot) setSettings(snapshot.settings);
  }, [snapshot]);

  useEffect(() => {
    if (settings) setDistro(settings.podman.distro);
  }, [settings]);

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
        <h4>扫描根目录</h4>
        {settings.scanRoots.length ? (
          settings.scanRoots.map((root) => (
            <div className="pathline" key={root}>
              <span title={root}>{root}</span>
              <button
                type="button"
                className="mini plain"
                onClick={() => {
                  void api.removeScanRoot(root).then((next) => {
                    setSettings(next);
                    onToast('已移除');
                  });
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
              const dir = await api.pickDirectory();
              if (!dir) return;
              const next = await api.addScanRoot(dir);
              setSettings(next);
              onToast('已加入扫描目录');
            }}
          >
            加入目录
          </button>
          <button type="button" className="mini" onClick={onImport}>
            导入项目
          </button>
        </div>

        <h4>PODMAN（WSL）</h4>
        <label className="opt">
          <span className="k">
            启用容器面板
            <small>通过 wsl.exe 调用 rootful podman，只读 stdout</small>
          </span>
          <input
            type="checkbox"
            checked={settings.podman.enabled}
            onChange={(event) => void patch({ podman: { ...settings.podman, enabled: event.target.checked } })}
          />
        </label>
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
        <label className="opt">
          <span className="k">
            显示未注册容器
            <small>没有在 devdeck.json 里声明的容器放到「Podman（未注册）」</small>
          </span>
          <input
            type="checkbox"
            checked={settings.ui.showUndeclaredContainers}
            onChange={(event) => void patch({ ui: { ...settings.ui, showUndeclaredContainers: event.target.checked } })}
          />
        </label>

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
        <button type="button" onClick={() => void patch({})}>
          保存
        </button>
        <span className="esc">ESC 返回</span>
      </div>
    </>
  );
}
