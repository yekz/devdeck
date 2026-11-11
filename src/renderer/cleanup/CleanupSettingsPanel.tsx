import { useEffect, useState } from 'react';
import { cleanupApi } from './api';
import type { CleanupSettings } from './types';

/**
 * 设置 → 清理。跟清理面板共用一份后端设置（`%APPDATA%\DevDeck\cleanup-settings.json`），
 * 改这里和改工具条上的「保留 N 天」是同一件事，两边都即时落盘。
 */
export default function CleanupSettingsPanel() {
  const [settings, setSettings] = useState<CleanupSettings | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    cleanupApi
      .settings()
      .then((next) => alive && setSettings(next))
      .catch((err) => alive && setError(String((err as Error).message ?? err)));
    return () => {
      alive = false;
    };
  }, []);

  const patch = (update: Partial<CleanupSettings>) => {
    cleanupApi
      .setSettings(update)
      .then(setSettings)
      .catch((err) => setError(String((err as Error).message ?? err)));
  };

  if (error) return <div className="pathline err">{error}</div>;
  if (!settings) return <div className="pathline">读取清理设置…</div>;

  return (
    <>
      <h4>清理策略</h4>
      <label className="opt">
        <span className="k">
          保留最近几天
          <small>比这更早的日志才会被删；今天、昨天、前天的记录一律留下</small>
        </span>
        <select
          value={settings.keepDays}
          onChange={(event) => patch({ keepDays: Number(event.target.value) })}
        >
          {[1, 2, 3, 4, 5, 7, 15, 30].map((d) => (
            <option key={d} value={d}>
              {d} 天
            </option>
          ))}
        </select>
      </label>

      <label className="opt">
        <span className="k">
          每天自动清理一次
          <small>全量清理所有 harness；到点时 DevDeck 在托盘里跑，不开面板也会执行</small>
        </span>
        <input
          type="checkbox"
          checked={settings.autoEnabled}
          onChange={(event) => patch({ autoEnabled: event.target.checked })}
        />
      </label>

      <label className="opt">
        <span className="k">
          执行时间
          <small>24 小时制；改成 03:00 以外的点，今天已经跑过就不会重跑</small>
        </span>
        <input
          type="time"
          value={settings.autoTime}
          disabled={!settings.autoEnabled}
          onChange={(event) => patch({ autoTime: event.target.value })}
        />
      </label>

      <label className="opt">
        <span className="k">
          上次自动执行
          <small>只记录日期，用来避免同一天重复跑</small>
        </span>
        <span className="val">{settings.lastAutoDate ?? '还没跑过'}</span>
      </label>

      <h4>执行日志</h4>
      <div className="opt">
        <span className="k">
          日志目录
          <small>每执行一次写一个 .log（逐条记录删了什么）+ 一份 index.json</small>
        </span>
        <button type="button" className="mini" onClick={() => void cleanupApi.openLogDir()}>
          打开目录
        </button>
      </div>

      <h4>规则与脚本</h4>
      <div className="opt">
        <span className="k">
          清理脚本独立于 exe
          <small>
            规则在 %APPDATA%\DevDeck\harness-cleanup\harness-rules.json，改完下次执行就生效，不用重新安装
          </small>
        </span>
      </div>
    </>
  );
}
