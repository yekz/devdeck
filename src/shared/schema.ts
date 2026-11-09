import { z } from 'zod';

/** devdeck.json 的单一真相（main 校验 + 导入器共用）。 */

export const SERVICE_TYPES = ['command', 'port', 'podman'] as const;

const idRe = /^[a-zA-Z0-9_-]{1,40}$/;

export const serviceSchema = z
  .object({
    id: z.string().regex(idRe, 'id 只能包含字母、数字、- 与 _'),
    name: z.string().min(1, 'name 不能为空').max(60),
    type: z.enum(SERVICE_TYPES),
    cmd: z.string().min(1).optional(),
    cwd: z.string().min(1).optional(),
    port: z.number().int().min(1).max(65535).optional(),
    url: z.string().min(1).optional(),
    readyRegex: z.string().min(1).optional(),
    container: z.string().min(1).optional(),
    subtitle: z.string().max(60).optional(),
    /** bash = 用 Git Bash 跑（.sh 脚本）；默认 cmd.exe。 */
    shell: z.enum(['cmd', 'bash']).optional(),
    /** 启动 DevDeck 时是否自动拉起这个服务。 */
    autoStart: z.boolean().optional(),
  })
  .superRefine((svc, ctx) => {
    if (svc.type === 'command' && !svc.cmd) {
      ctx.addIssue({ code: 'custom', path: ['cmd'], message: 'type=command 必须提供 cmd' });
    }
    if (svc.type === 'podman' && !svc.container) {
      ctx.addIssue({ code: 'custom', path: ['container'], message: 'type=podman 必须提供 container' });
    }
    if (svc.type === 'port' && !svc.port) {
      ctx.addIssue({ code: 'custom', path: ['port'], message: 'type=port 必须提供 port' });
    }
  });

export const devdeckFileSchema = z.object({
  $schema: z.string().optional(),
  version: z.literal(1, { message: 'version 必须为 1' }),
  project: z.string().min(1).max(60).optional(),
  services: z.array(serviceSchema).min(1, '至少要注册一个服务'),
});

export type ServiceDef = z.infer<typeof serviceSchema>;
export type DevdeckFile = z.infer<typeof devdeckFileSchema>;

export interface ParseOk {
  ok: true;
  data: DevdeckFile;
}
export interface ParseErr {
  ok: false;
  errors: string[];
}
export type ParseResult = ParseOk | ParseErr;

/** 解析并压缩报错信息（给面板显示具体字段）。 */
export function parseDevdeckFile(raw: unknown): ParseResult {
  const parsed = devdeckFileSchema.safeParse(raw);
  if (!parsed.success) {
    const errors = parsed.error.issues.map((issue) => {
      const where = issue.path.length ? issue.path.join('.') : '(root)';
      return `${where}: ${issue.message}`;
    });
    const seen = new Set<string>();
    return { ok: false, errors: errors.filter((e) => (seen.has(e) ? false : seen.add(e) && true)) };
  }
  const ids = new Set<string>();
  for (const svc of parsed.data.services) {
    if (ids.has(svc.id)) {
      return { ok: false, errors: [`services: id "${svc.id}" 在同一个文件里重复了`] };
    }
    ids.add(svc.id);
  }
  return { ok: true, data: parsed.data };
}

const podmanDefaults = { enabled: true, distro: 'Ubuntu', rootful: true };
const uiDefaults = {
  launchAtLogin: false,
  stopCommandsOnQuit: false,
  showUndeclaredContainers: true,
  errorIcon: true,
  autoStartOnLaunch: true,
};

export const settingsSchema = z.object({
  scanRoots: z.array(z.string().min(1)).default([]),
  scanDepth: z.number().int().min(0).max(4).default(2),
  podman: z
    .object({
      enabled: z.boolean().default(podmanDefaults.enabled),
      distro: z.string().min(1).default(podmanDefaults.distro),
      rootful: z.boolean().default(podmanDefaults.rootful),
    })
    .default(podmanDefaults),
  ui: z
    .object({
      launchAtLogin: z.boolean().default(uiDefaults.launchAtLogin),
      stopCommandsOnQuit: z.boolean().default(uiDefaults.stopCommandsOnQuit),
      showUndeclaredContainers: z.boolean().default(uiDefaults.showUndeclaredContainers),
      errorIcon: z.boolean().default(uiDefaults.errorIcon),
      autoStartOnLaunch: z.boolean().default(uiDefaults.autoStartOnLaunch),
    })
    .default(uiDefaults),
  autoStart: z.record(z.string(), z.boolean()).default({}),
});

export function normalizeSettings(raw: unknown): z.infer<typeof settingsSchema> {
  const parsed = settingsSchema.safeParse(raw ?? {});
  if (parsed.success) return parsed.data;
  return settingsSchema.parse({});
}
