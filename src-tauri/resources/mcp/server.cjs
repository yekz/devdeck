#!/usr/bin/env node
"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// src/mcp/server.ts
var import_node_child_process = require("node:child_process");
var import_node_fs = __toESM(require("node:fs"));
var import_node_os = __toESM(require("node:os"));
var import_node_path = __toESM(require("node:path"));
var SERVER_INFO = { name: "devdeck", version: "0.1.0" };
var PROTOCOL_FALLBACK = "2024-11-05";
function controlFile() {
  if (process.env.DEVDECK_CONTROL) return process.env.DEVDECK_CONTROL;
  if (process.platform === "darwin") {
    return import_node_path.default.join(import_node_os.default.homedir(), "Library", "Application Support", "DevDeck", "control.json");
  }
  if (process.platform !== "win32") {
    const base2 = process.env.XDG_DATA_HOME || import_node_path.default.join(import_node_os.default.homedir(), ".local", "share");
    return import_node_path.default.join(base2, "DevDeck", "control.json");
  }
  const base = process.env.APPDATA || import_node_path.default.join(import_node_os.default.homedir(), "AppData", "Roaming");
  return import_node_path.default.join(base, "DevDeck", "control.json");
}
function readControl() {
  try {
    const raw = JSON.parse(import_node_fs.default.readFileSync(controlFile(), "utf8"));
    if (!raw || typeof raw.port !== "number" || typeof raw.token !== "string") return null;
    return raw;
  } catch {
    return null;
  }
}
async function healthy(info) {
  try {
    const res = await fetch(`http://127.0.0.1:${info.port}/v1/health?token=${encodeURIComponent(info.token)}`, {
      signal: AbortSignal.timeout(1500)
    });
    return res.ok;
  } catch {
    return false;
  }
}
function candidateExes() {
  const list = [];
  if (process.env.DEVDECK_EXE) list.push(process.env.DEVDECK_EXE);
  if (process.platform === "darwin") {
    for (const base of ["/Applications", import_node_path.default.join(import_node_os.default.homedir(), "Applications")]) {
      list.push(import_node_path.default.join(base, "DevDeck.app", "Contents", "MacOS", "devdeck"));
    }
    return list;
  }
  if (/DevDeck\.exe$/i.test(process.execPath)) list.push(process.execPath);
  const local = process.env.LOCALAPPDATA;
  if (local) {
    list.push(import_node_path.default.join(local, "Programs", "DevDeck", "DevDeck.exe"));
    list.push(import_node_path.default.join(local, "DevDeck", "DevDeck.exe"));
  }
  const programFiles = process.env.ProgramFiles;
  if (programFiles) list.push(import_node_path.default.join(programFiles, "DevDeck", "DevDeck.exe"));
  return list;
}
async function waitForApp(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = readControl();
    if (info && await healthy(info)) return info;
    await new Promise((r) => setTimeout(r, 250));
  }
  return null;
}
var cachedInfo = null;
async function ensureApp() {
  if (cachedInfo && await healthy(cachedInfo)) return cachedInfo;
  cachedInfo = null;
  const existing = readControl();
  if (existing && await healthy(existing)) {
    cachedInfo = existing;
    return existing;
  }
  for (const exe of candidateExes()) {
    if (!import_node_fs.default.existsSync(exe)) continue;
    try {
      const child = (0, import_node_child_process.spawn)(exe, ["--hidden"], { detached: true, stdio: "ignore", windowsHide: true });
      child.unref();
      const info = await waitForApp(9e3);
      if (info) {
        cachedInfo = info;
        return info;
      }
    } catch {
    }
  }
  throw new Error("DevDeck \u6CA1\u5728\u8FD0\u884C\uFF0C\u800C\u4E14\u6CA1\u80FD\u81EA\u52A8\u542F\u52A8\u5B83\u3002\u8BF7\u5148\u624B\u52A8\u6253\u5F00 DevDeck \u6258\u76D8\u5E94\u7528\u3002");
}
async function api(method, urlPath, body) {
  const info = await ensureApp();
  const res = await fetch(`http://127.0.0.1:${info.port}${urlPath}`, {
    method,
    headers: {
      "x-devdeck-token": info.token,
      ...body === void 0 ? {} : { "content-type": "application/json" }
    },
    body: body === void 0 ? void 0 : JSON.stringify(body),
    signal: AbortSignal.timeout(2e4)
  });
  const text = await res.text();
  let data;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`\u63A7\u5236\u63A5\u53E3\u8FD4\u56DE\u4E86\u975E JSON\uFF1A${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    const message = data.error ?? `HTTP ${res.status}`;
    throw new Error(message);
  }
  return data;
}
function stateMark(state) {
  switch (state) {
    case "running":
      return "\u25CF running ";
    case "starting":
      return "\u25D0 starting";
    case "stopping":
      return "\u25D1 stop... ";
    case "error":
      return "\u2715 error   ";
    case "unavailable":
      return "? missing ";
    default:
      return "\u25CB stopped ";
  }
}
function formatSnapshot(snapshot) {
  const lines = [];
  lines.push(`${snapshot.runningCount}/${snapshot.totalCount} running \xB7 podman ${snapshot.podman.available ? `ok (${snapshot.podman.distro})` : `unavailable${snapshot.podman.error ? `: ${snapshot.podman.error}` : ""}`}`);
  for (const group of snapshot.groups) {
    lines.push("");
    lines.push(`\u258C${group.name}${group.path ? `  ${group.path}` : ""}`);
    for (const svc of group.services) {
      const port = svc.port ? `:${svc.port}` : "";
      const detail = (svc.subtitle ?? "").slice(0, 46);
      lines.push(`  ${stateMark(svc.state)} ${svc.name.padEnd(18).slice(0, 18)} ${(port || "\u2014").padEnd(7)} ${detail}  [${svc.id}]`);
    }
  }
  if (snapshot.configErrors.length) {
    lines.push("");
    lines.push("\u914D\u7F6E\u9519\u8BEF\uFF1A");
    for (const err of snapshot.configErrors) lines.push(`  ${err.path}: ${err.message}`);
  }
  return lines.join("\n");
}
function findService(snapshot, ref) {
  const all = snapshot.groups.flatMap((g) => g.services);
  const exact = all.find((s) => s.id === ref);
  if (exact) return exact;
  const byName = all.filter((s) => s.name === ref);
  if (byName.length === 1) return byName[0];
  const byLoose = all.filter((s) => s.id.toLowerCase().includes(ref.toLowerCase()) || s.name.toLowerCase().includes(ref.toLowerCase()));
  return byLoose.length === 1 ? byLoose[0] : void 0;
}
var TOOLS = [
  {
    name: "devdeck_overview",
    description: "DevDeck \u7684\u603B\u89C8\uFF1A\u6240\u6709\u9879\u76EE\u3001\u670D\u52A1\u3001\u72B6\u6001\u3001\u7AEF\u53E3\u548C id\u3002\u5148\u8C03\u8FD9\u4E2A\u518D\u64CD\u4F5C\u3002",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "devdeck_start",
    description: "\u542F\u52A8\u4E00\u4E2A\u670D\u52A1\uFF08\u9879\u76EE\u811A\u672C\u547D\u4EE4\u6216 podman \u5BB9\u5668\uFF09\u3002id \u4ECE devdeck_overview \u91CC\u62FF\u3002",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "\u670D\u52A1 id\uFF08\u4F8B\u5982 command:E:\\projects\\x:dev\uFF09\u4E5F\u53EF\u4EE5\u662F\u552F\u4E00\u7684\u540D\u5B57" } },
      required: ["id"],
      additionalProperties: false
    }
  },
  {
    name: "devdeck_stop",
    description: "\u505C\u6B62\u4E00\u4E2A\u7531 DevDeck \u542F\u52A8\u7684\u670D\u52A1\u3002\u5916\u90E8\u8FDB\u7A0B\u4E0D\u4F1A\u88AB\u6740\u3002",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false
    }
  },
  {
    name: "devdeck_restart",
    description: "\u91CD\u542F\u670D\u52A1\uFF08\u5148\u505C\u540E\u8D77\uFF09\u3002",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      required: ["id"],
      additionalProperties: false
    }
  },
  {
    name: "devdeck_logs",
    description: "\u8BFB\u53D6\u670D\u52A1\u6700\u8FD1\u7684\u6807\u51C6\u8F93\u51FA/\u5BB9\u5668\u65E5\u5FD7\u3002",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        lines: { type: "number", description: "\u9ED8\u8BA4 200\uFF0C\u6700\u591A 2000" }
      },
      required: ["id"],
      additionalProperties: false
    }
  },
  {
    name: "devdeck_refresh",
    description: "\u91CD\u65B0\u626B\u63CF\u6240\u6709\u626B\u63CF\u6839\u76EE\u5F55\u4E0B\u7684 devdeck.json\uFF0C\u5E76\u5237\u65B0\u72B6\u6001\u3002",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "devdeck_open_panel",
    description: "\u628A\u9762\u677F\u5F39\u5230\u5C4F\u5E55\u4E0A\uFF08\u53EF\u4EE5\u5E26\u4E0A\u8981\u805A\u7126\u7684\u670D\u52A1 id\uFF09\uFF0C\u65B9\u4FBF\u7528\u6237\u770B\u5230\u3002",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string" } },
      additionalProperties: false
    }
  },
  {
    name: "devdeck_config",
    description: "\u8BFB\u53D6\u6216\u4FEE\u6539\u5168\u5C40\u8BBE\u7F6E\uFF08\u626B\u63CF\u6839\u76EE\u5F55\u3001\u662F\u5426\u505C\u670D\u52A1\u7B49\uFF09\u3002\u53EA\u4F20\u8981\u6539\u7684\u5B57\u6BB5\u5373\u53EF\u3002",
    inputSchema: {
      type: "object",
      properties: {
        patch: {
          type: "object",
          description: '\u4F8B\u5982 {"scanRoots":["E:\\\\projects"]} \u6216 {"ui":{"stopCommandsOnQuit":true}}',
          additionalProperties: true
        }
      },
      additionalProperties: false
    }
  }
];
async function runTool(name, args) {
  const text = (value, isError = false) => ({
    content: [{ type: "text", text: value }],
    ...isError ? { isError: true } : {}
  });
  switch (name) {
    case "devdeck_overview": {
      const { snapshot } = await api("GET", "/v1/status");
      return text(formatSnapshot(snapshot));
    }
    case "devdeck_start":
    case "devdeck_stop":
    case "devdeck_restart": {
      const ref = String(args.id ?? "").trim();
      if (!ref) return text("\u7F3A\u5C11 id", true);
      const { snapshot } = await api("GET", "/v1/status");
      const svc = findService(snapshot, ref);
      if (!svc) return text(`\u6CA1\u627E\u5230\u670D\u52A1 "${ref}"\u3002\u5148\u7528 devdeck_overview \u770B\u770B\u6709\u54EA\u4E9B id\u3002`, true);
      const action = name.replace("devdeck_", "");
      try {
        await api("POST", "/v1/act", { id: svc.id, action });
      } catch (err) {
        return text(`${action} ${svc.name} \u5931\u8D25\uFF1A${err.message}`, true);
      }
      await new Promise((r) => setTimeout(r, action === "stop" ? 800 : 1200));
      const after = await api("GET", "/v1/status");
      const now = after.snapshot.groups.flatMap((g) => g.services).find((s) => s.id === svc.id);
      return text(`${action} ${svc.name} \u2192 ${now?.state ?? "\u672A\u77E5"}${now?.detail ? ` \xB7 ${now.detail}` : ""}`);
    }
    case "devdeck_logs": {
      const ref = String(args.id ?? "").trim();
      if (!ref) return text("\u7F3A\u5C11 id", true);
      const { snapshot } = await api("GET", "/v1/status");
      const svc = findService(snapshot, ref);
      if (!svc) return text(`\u6CA1\u627E\u5230\u670D\u52A1 "${ref}"`, true);
      const lines = Math.min(2e3, Math.max(1, Number(args.lines ?? 200) || 200));
      const result = await api("GET", `/v1/logs?id=${encodeURIComponent(svc.id)}&lines=${lines}`);
      const body = result.lines.length ? result.lines.join("\n") : "\uFF08\u8FD8\u6CA1\u6709\u8F93\u51FA\uFF09";
      return text(`# ${svc.name} [${svc.state}] \u6700\u8FD1 ${lines} \u884C
${body}`);
    }
    case "devdeck_refresh": {
      await api("POST", "/v1/refresh", {});
      await new Promise((r) => setTimeout(r, 600));
      const { snapshot } = await api("GET", "/v1/status");
      return text(`\u5DF2\u91CD\u65B0\u626B\u63CF\u3002
${formatSnapshot(snapshot)}`);
    }
    case "devdeck_open_panel": {
      await api("POST", "/v1/open", args.id ? { id: String(args.id) } : {});
      return text("\u9762\u677F\u5DF2\u5F39\u51FA\u3002");
    }
    case "devdeck_config": {
      const patch = args.patch;
      if (!patch) {
        const current = await api("GET", "/v1/config");
        return text(JSON.stringify(current.settings, null, 2));
      }
      const result = await api("POST", "/v1/config", { patch });
      return text(`\u5DF2\u66F4\u65B0\uFF1A
${JSON.stringify(result, null, 2)}`);
    }
    default:
      return text(`\u672A\u77E5\u5DE5\u5177 ${name}`, true);
  }
}
function write(message) {
  process.stdout.write(`${JSON.stringify(message)}
`);
}
function reply(id, result) {
  write({ jsonrpc: "2.0", id, result });
}
function fail(id, code, message) {
  write({ jsonrpc: "2.0", id, error: { code, message } });
}
async function handleMessage(message) {
  const id = message.id;
  const method = String(message.method ?? "");
  const params = message.params ?? {};
  const isNotification = id === void 0 || id === null;
  switch (method) {
    case "initialize": {
      const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : PROTOCOL_FALLBACK;
      reply(id, {
        protocolVersion: requested,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
        instructions: "DevDeck \u662F\u7528\u6237\u684C\u9762\u4E0A\u7684\u5F00\u53D1\u670D\u52A1\u9762\u677F\u3002\u7528 devdeck_overview \u770B\u73B0\u72B6\uFF0C\u518D start/stop/restart/logs\u3002"
      });
      return;
    }
    case "notifications/initialized":
    case "initialized":
      return;
    case "ping":
      reply(id, {});
      return;
    case "tools/list":
      reply(id, { tools: TOOLS });
      return;
    case "tools/call": {
      const name = String(params.name ?? "");
      const args = params.arguments ?? {};
      try {
        const result = await runTool(name, args);
        reply(id, result);
      } catch (err) {
        const messageText = err.message;
        reply(id, { content: [{ type: "text", text: `\u51FA\u9519\u4E86\uFF1A${messageText}` }], isError: true });
      }
      return;
    }
    case "resources/list":
      reply(id, { resources: [] });
      return;
    case "prompts/list":
      reply(id, { prompts: [] });
      return;
    default:
      if (isNotification) return;
      fail(id, -32601, `\u672A\u77E5\u65B9\u6CD5 ${method}`);
  }
}
var buffer = "";
process.stdin.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  let index = buffer.indexOf("\n");
  while (index >= 0) {
    const line = buffer.slice(0, index).trim();
    buffer = buffer.slice(index + 1);
    if (line) void dispatch(line);
    index = buffer.indexOf("\n");
  }
});
async function dispatch(line) {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    fail(null, -32700, "JSON \u89E3\u6790\u5931\u8D25");
    return;
  }
  await handleMessage(message);
}
process.stdin.on("end", () => process.exit(0));
process.on("SIGINT", () => process.exit(0));
