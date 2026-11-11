// 开发期预览壳：不启动 Tauri，用假 invoke 喂真实扫描快照，专供视觉验收。
import { createRoot } from 'react-dom/client';
import '../styles.css';
import CleanupView from './CleanupView';
import { scanFixture } from './__fixture';
import { logIndexFixture, logTextFixture } from './__fixture-logs';

const settings = { keepDays: 3, autoEnabled: true, autoTime: '03:00', lastAutoDate: null };
const fixtures: Record<string, unknown> = {
  harness_last_scan: scanFixture,
  harness_settings: settings,
  harness_log_index: logIndexFixture,
  harness_log_read: logTextFixture,
};

(window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
  invoke: (cmd: string, args?: { file?: string }) => {
    if (cmd === 'harness_log_read') return Promise.resolve(args?.file === logIndexFixture[0].file ? logTextFixture : '(预览壳只内嵌了最新一份日志)');
    return Promise.resolve(fixtures[cmd] ?? null);
  },
  transformCallback: (cb: unknown) => cb,
};

createRoot(document.getElementById('root')!).render(
  <div className="panel" style={{ height: '100vh' }}>
    <CleanupView />
  </div>,
);
