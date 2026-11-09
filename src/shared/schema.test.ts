import { describe, expect, it } from 'vitest';
import { parseDevdeckFile, normalizeSettings } from './schema';

const base = {
  version: 1,
  project: 'demo',
  services: [{ id: 'dev', name: '开发服务器', type: 'command', cmd: 'npm run dev', port: 5173 }],
};

describe('parseDevdeckFile', () => {
  it('接受最小的合法配置', () => {
    const result = parseDevdeckFile(base);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.services[0].id).toBe('dev');
      expect(result.data.project).toBe('demo');
    }
  });

  it('支持 bash shell 与 autoStart', () => {
    const result = parseDevdeckFile({
      version: 1,
      services: [
        { id: 'dev', name: 'dev', type: 'command', cmd: 'bash scripts/dev.sh', shell: 'bash', autoStart: true },
      ],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.data.services[0].shell).toBe('bash');
      expect(result.data.services[0].autoStart).toBe(true);
    }
  });

  it('拒绝不存在的 shell', () => {
    const result = parseDevdeckFile({
      version: 1,
      services: [{ id: 'dev', name: 'dev', type: 'command', cmd: 'x', shell: 'powershell' }],
    });
    expect(result.ok).toBe(false);
  });

  it('command 缺 cmd 报错', () => {
    const result = parseDevdeckFile({ version: 1, services: [{ id: 'dev', name: 'dev', type: 'command' }] });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(' ')).toContain('cmd');
  });

  it('podman 服务缺 container 报错', () => {
    const result = parseDevdeckFile({ version: 1, services: [{ id: 'db', name: 'MySQL', type: 'podman' }] });
    expect(result.ok).toBe(false);
  });

  it('id 重复报错', () => {
    const result = parseDevdeckFile({
      version: 1,
      services: [
        { id: 'dev', name: 'a', type: 'command', cmd: 'a' },
        { id: 'dev', name: 'b', type: 'command', cmd: 'b' },
      ],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.join(' ')).toContain('重复');
  });

  it('version 必须是 1', () => {
    expect(parseDevdeckFile({ ...base, version: 2 }).ok).toBe(false);
  });

  it('services 不能为空', () => {
    expect(parseDevdeckFile({ version: 1, services: [] }).ok).toBe(false);
  });
});

describe('normalizeSettings', () => {
  it('空对象得到完整默认值', () => {
    const settings = normalizeSettings({});
    expect(settings.scanDepth).toBe(2);
    expect(settings.ui.autoStartOnLaunch).toBe(true);
    expect(settings.autoStart).toEqual({});
    expect(settings.podman.distro).toBe('Ubuntu');
  });

  it('保留用户覆盖的自动启动开关', () => {
    const settings = normalizeSettings({ autoStart: { 'command:C:\\proj:dev': true } });
    expect(settings.autoStart['command:C:\\proj:dev']).toBe(true);
  });

  it('非法值回落到默认值', () => {
    const settings = normalizeSettings({ scanDepth: 99, ui: { launchAtLogin: 'yes' } });
    expect(settings.scanDepth).toBe(2);
    expect(typeof settings.ui.launchAtLogin).toBe('boolean');
  });
});
