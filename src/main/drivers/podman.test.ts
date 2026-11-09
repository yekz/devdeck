import { describe, expect, it } from 'vitest';
import { filterStderr, mapContainerState, parseContainers, wslArgs } from './podman';

const sample = JSON.stringify([
  {
    Name: 'mysql80',
    Image: 'docker.io/library/mysql:8.0',
    State: 'running',
    Status: 'Up 18 hours',
    Ports: [{ host_port: 3306, container_port: 3306 }],
  },
  {
    Name: 'redis7',
    Image: 'docker.io/library/redis:7',
    State: 'exited',
    Status: 'Exited (0) 2 hours ago',
    Ports: [],
  },
]);

describe('parseContainers', () => {
  it('解析 podman 的 JSON 输出', () => {
    const list = parseContainers(sample);
    expect(list).toHaveLength(2);
    expect(list[0].name).toBe('mysql80');
    expect(list[0].state).toBe('running');
    expect(list[0].ports).toContain('3306');
    expect(list[1].state).toBe('exited');
  });

  it('空数组与空输出都安全', () => {
    expect(parseContainers('[]')).toEqual([]);
    expect(parseContainers('')).toEqual([]);
  });

  it('混杂了 wsl 提示行也能解析', () => {
    const list = parseContainers(`wsl: Failed to translate 'foo'\n${sample}`);
    expect(list).toHaveLength(2);
  });

  it('坏 JSON 返回空列表而不是抛异常', () => {
    expect(parseContainers('not json at all')).toEqual([]);
  });
});

describe('mapContainerState', () => {
  it('running 与 stopped 分得清', () => {
    expect(mapContainerState('running')).toBe('running');
    expect(mapContainerState('exited')).toBe('stopped');
    expect(mapContainerState('created')).toBe('stopped');
  });

  it('restarting / paused 视为启动中', () => {
    expect(mapContainerState('restarting')).toBe('starting');
    expect(mapContainerState('paused')).toBe('starting');
  });
});

describe('filterStderr', () => {
  it('丢掉 wsl.exe 的路径翻译噪音', () => {
    const noisy = "wsl: Failed to translate 'C:\\Users\\x\\AppData\\Roaming\\npm'\nerror: no such container";
    expect(filterStderr(noisy)).toBe('error: no such container');
  });
});

describe('wslArgs', () => {
  it('rootful 时带 -u root', () => {
    const args = wslArgs({ enabled: true, distro: 'Ubuntu', rootful: true }, ['ps', '-a']);
    expect(args).toEqual(['-d', 'Ubuntu', '-u', 'root', '-e', 'podman', 'ps', '-a']);
  });

  it('rootless 时不带 -u', () => {
    const args = wslArgs({ enabled: true, distro: 'Ubuntu', rootful: false }, ['ps']);
    expect(args).toEqual(['-d', 'Ubuntu', '-e', 'podman', 'ps']);
  });
});
