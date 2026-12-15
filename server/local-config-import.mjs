// Ported and adapted from makecindy/cindy (apps/desktop/src/main/provider-import/local/sources.ts,
// apps/desktop/src/main/provider-import/providerImport.ts & apps/desktop/src/shared/theme-import/vscode.ts @ f6ca9a46),
// licensed under Apache-2.0 (Copyright 2026 XD Inc.). Modified for Papertrail zero-C++-dependency ESM server
// using Node 24 built-in node:sqlite (read-only) and a minimal self-contained TOML subset parser.

import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve } from 'node:path';

export const LOCAL_CONFIG_SOURCES = ['opencode', 'cc-switch', 'alma', 'codex', 'claude-code'];
export const LOCAL_SOURCE_LABELS = {
  opencode: 'OpenCode',
  'cc-switch': 'CC-Switch',
  alma: 'Alma',
  codex: 'Codex CLI',
  'claude-code': 'Claude Code',
};

export const LOCAL_SOURCE_LIMIT = 50;
const FILE_LIMIT = 4 * 1024 * 1024;
const DRAFT_TTL_MS = 10 * 60 * 1000;
const MAX_DRAFTS = 256;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const str = (v) => (typeof v === 'string' ? v : '');
const first = (...values) => values.map(str).find((value) => value.trim().length > 0)?.trim() ?? '';

class SourceError extends Error {
  constructor(issue) {
    super(issue);
    this.issue = issue;
  }
}

export function stripJsonComments(input) {
  let out = '';
  let inString = false;
  let inLineComment = false;
  let inBlockComment = false;
  for (let i = 0; i < input.length; i += 1) {
    const c = input[i];
    const next = input[i + 1];
    if (inLineComment) {
      if (c === '\n') {
        inLineComment = false;
        out += c;
      }
      continue;
    }
    if (inBlockComment) {
      if (c === '*' && next === '/') {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      out += c;
      if (c === '\\' && next !== undefined) {
        out += next;
        i += 1;
        continue;
      }
      if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      continue;
    }
    if (c === '/' && next === '/') {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (c === '/' && next === '*') {
      inBlockComment = true;
      i += 1;
      continue;
    }
    out += c;
  }
  return stripTrailingCommas(out);
}

function stripTrailingCommas(input) {
  let out = '';
  let inString = false;
  for (let i = 0; i < input.length; i += 1) {
    const c = input[i];
    if (inString) {
      out += c;
      if (c === '\\' && i + 1 < input.length) {
        out += input[i + 1];
        i += 1;
        continue;
      }
      if (c === '"') inString = false;
      continue;
    }
    if (c === '"') {
      inString = true;
      out += c;
      continue;
    }
    if (c === ',' && isTrailingComma(input, i)) continue;
    out += c;
  }
  return out;
}

function isTrailingComma(input, commaIndex) {
  for (let j = commaIndex + 1; j < input.length; j += 1) {
    const c = input[j];
    if (c === '}' || c === ']') return true;
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') continue;
    return false;
  }
  return false;
}

export function staticJson(text) {
  return JSON.parse(stripJsonComments(String(text || '').replace(/^\uFEFF/, '')));
}

function stripTomlComment(line) {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === '#') return line.slice(0, i);
  }
  return line;
}

function splitTomlPath(raw) {
  const parts = [];
  let current = '';
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inDouble) {
      if (ch === '\\' && i + 1 < raw.length) { current += raw[++i]; continue; }
      if (ch === '"') inDouble = false;
      else current += ch;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      else current += ch;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === '.') {
      const part = current.trim();
      if (part) parts.push(part);
      current = '';
    } else current += ch;
  }
  const tail = current.trim();
  if (tail) parts.push(tail);
  return parts;
}

function splitTopLevel(raw, delimiter) {
  const parts = [];
  let current = '';
  let inDouble = false;
  let inSingle = false;
  let depth = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (inDouble) {
      current += ch;
      if (ch === '\\' && i + 1 < raw.length) { current += raw[++i]; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      current += ch;
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') { inDouble = true; current += ch; continue; }
    if (ch === "'") { inSingle = true; current += ch; continue; }
    if (ch === '[' || ch === '{') { depth += 1; current += ch; continue; }
    if (ch === ']' || ch === '}') { depth = Math.max(0, depth - 1); current += ch; continue; }
    if (ch === delimiter && depth === 0) {
      parts.push(current);
      current = '';
    } else current += ch;
  }
  if (current.trim()) parts.push(current);
  return parts;
}

function parseTomlValue(raw) {
  const value = raw.trim();
  if (!value) return '';
  if (value === 'true') return true;
  if (value === 'false') return false;
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    try { return JSON.parse(value); } catch { return value.slice(1, -1); }
  }
  if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
    return value.slice(1, -1);
  }
  if (/^[+-]?\d+(?:_\d+)*(?:\.\d+(?:_\d+)*)?$/.test(value)) {
    return Number(value.replaceAll('_', ''));
  }
  if (value.startsWith('[') && value.endsWith(']')) {
    return splitTopLevel(value.slice(1, -1), ',').map(parseTomlValue);
  }
  if (value.startsWith('{') && value.endsWith('}')) {
    const table = Object.create(null);
    for (const pair of splitTopLevel(value.slice(1, -1), ',')) {
      const eq = findTopLevelEquals(pair);
      if (eq < 1) continue;
      const keyParts = splitTomlPath(pair.slice(0, eq));
      setNested(table, keyParts, parseTomlValue(pair.slice(eq + 1)));
    }
    return table;
  }
  return value;
}

function findTopLevelEquals(line) {
  let inDouble = false;
  let inSingle = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inDouble) {
      if (ch === '\\') { i += 1; continue; }
      if (ch === '"') inDouble = false;
      continue;
    }
    if (inSingle) {
      if (ch === "'") inSingle = false;
      continue;
    }
    if (ch === '"') inDouble = true;
    else if (ch === "'") inSingle = true;
    else if (ch === '=') return i;
  }
  return -1;
}

function setNested(target, pathParts, value) {
  if (!pathParts.length || pathParts.some((part) => !part || FORBIDDEN_KEYS.has(part))) return;
  let cursor = target;
  for (let i = 0; i < pathParts.length - 1; i += 1) {
    const key = pathParts[i];
    if (!cursor[key] || typeof cursor[key] !== 'object' || Array.isArray(cursor[key])) {
      cursor[key] = Object.create(null);
    }
    cursor = cursor[key];
  }
  cursor[pathParts.at(-1)] = value;
}

export function parseSimpleToml(input) {
  const root = Object.create(null);
  let current = root;
  const lines = String(input || '').replace(/^\uFEFF/, '').split(/\r?\n/);
  for (const rawLine of lines) {
    const line = stripTomlComment(rawLine).trim();
    if (!line) continue;
    if (line.startsWith('[[') && line.endsWith(']]')) {
      const parts = splitTomlPath(line.slice(2, -2));
      if (!parts.length || parts.some((p) => FORBIDDEN_KEYS.has(p))) continue;
      let cursor = root;
      for (let i = 0; i < parts.length - 1; i += 1) {
        if (!cursor[parts[i]] || typeof cursor[parts[i]] !== 'object') cursor[parts[i]] = Object.create(null);
        cursor = cursor[parts[i]];
      }
      const leaf = parts.at(-1);
      if (!Array.isArray(cursor[leaf])) cursor[leaf] = [];
      const item = Object.create(null);
      cursor[leaf].push(item);
      current = item;
      continue;
    }
    if (line.startsWith('[') && line.endsWith(']')) {
      const parts = splitTomlPath(line.slice(1, -1));
      if (!parts.length || parts.some((p) => FORBIDDEN_KEYS.has(p))) continue;
      let cursor = root;
      for (const part of parts) {
        if (!cursor[part] || typeof cursor[part] !== 'object' || Array.isArray(cursor[part])) {
          cursor[part] = Object.create(null);
        }
        cursor = cursor[part];
      }
      current = cursor;
      continue;
    }
    const eq = findTopLevelEquals(line);
    if (eq < 1) continue;
    const keyParts = splitTomlPath(line.slice(0, eq));
    const value = parseTomlValue(line.slice(eq + 1));
    setNested(current, keyParts, value);
  }
  return root;
}

async function readTextFileBounded(filePath) {
  const handle = await open(filePath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > FILE_LIMIT) throw new SourceError('limit');
    const buffer = Buffer.alloc(FILE_LIMIT + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, null);
      if (!bytesRead) break;
      total += bytesRead;
    }
    if (total > FILE_LIMIT) throw new SourceError('limit');
    const bytes = buffer.subarray(0, total);
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) throw new SourceError('invalid');
    return text.replace(/^\uFEFF/, '');
  } finally {
    await handle.close();
  }
}

async function readJsonFileBounded(filePath) {
  const parsed = staticJson(await readTextFileBounded(filePath));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SourceError('invalid');
  return parsed;
}

async function readSqliteRows(dbPath, sql) {
  const handle = await open(dbPath, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    if (!(await handle.stat()).isFile()) throw new SourceError('invalid');
  } finally {
    await handle.close();
  }
  let DatabaseSync;
  try {
    ({ DatabaseSync } = await import('node:sqlite'));
  } catch {
    throw new SourceError('sqliteUnavailable');
  }
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    db.exec('PRAGMA query_only = ON');
    const rows = [];
    let bytes = 0;
    for (const raw of db.prepare(sql).iterate()) {
      const row = { ...raw };
      bytes += Buffer.byteLength(JSON.stringify(row));
      if (rows.length >= LOCAL_SOURCE_LIMIT || bytes > FILE_LIMIT) throw new SourceError('limit');
      rows.push(row);
    }
    return rows;
  } finally {
    db.close();
  }
}

function normalizeProtocol(value) {
  const v = str(value).trim();
  if (['anthropic', 'anthropic-messages', '@ai-sdk/anthropic'].includes(v)) return 'anthropic-messages';
  if (['responses', 'openai-responses', '@ai-sdk/openai'].includes(v)) return 'openai-responses';
  if (['chat', 'openai', 'openai-chat', 'openai-completions', '@ai-sdk/openai-compatible'].includes(v)) return 'openai-chat';
  if (['gemini', 'google-generative-ai', '@ai-sdk/google'].includes(v)) return 'google-generative-ai';
  return undefined;
}

function extractModels(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return [];
    try {
      return extractModels(JSON.parse(trimmed));
    } catch {
      return [{ id: trimmed, name: trimmed }];
    }
  }
  const pairs = Array.isArray(value)
    ? value.map((v) => [str(v) || str(obj(v).id) || str(obj(v).slug), obj(v)])
    : Object.entries(obj(value));
  if (pairs.length > 10_000) throw new SourceError('limit');
  const map = new Map();
  for (const [id, row] of pairs) {
    if (!id || typeof id !== 'string') continue;
    const cleanId = id.trim();
    if (!cleanId || cleanId.length > 100 || !/^[a-zA-Z0-9._:/-]+$/.test(cleanId)) continue;
    const m = obj(row);
    const modalities = obj(m.modalities);
    const inputModalities = Array.isArray(modalities.input) ? modalities.input : [];
    const supportsImages =
      typeof m.supportsImageInput === 'boolean'
        ? m.supportsImageInput
        : inputModalities.includes('image')
          ? true
          : undefined;
    map.set(cleanId, {
      id: cleanId,
      name: str(m.name).trim() || cleanId,
      ...(supportsImages !== undefined ? { supportsImages } : {}),
    });
  }
  return [...map.values()].slice(0, 64);
}

function extractHeaders(value) {
  if (typeof value === 'string' && value.trim()) value = staticJson(value);
  if (value === undefined || value === '' || value === null) return undefined;
  const map = obj(value);
  if (Array.isArray(value) || typeof value !== 'object' || Object.values(map).some((v) => typeof v !== 'string')) {
    throw new SourceError('unsupported');
  }
  return Object.keys(map).length ? { ...map } : undefined;
}

function extractApiKeyFromHeaders(headers) {
  if (!headers) return '';
  for (const [k, v] of Object.entries(headers)) {
    if (/^authorization$/i.test(k) && /^Bearer\s+(\S+)$/i.test(v.trim())) {
      return v.trim().replace(/^Bearer\s+/i, '');
    }
    if (/^(x-api-key|api-key)$/i.test(k) && v.trim()) return v.trim();
  }
  return '';
}

function claudeStaticModels(value, env) {
  const id = str(value).trim();
  const alias = id.replace(/\[1m\]$/, '');
  if (!id || ['default', 'inherit'].includes(alias)) return [];
  if (alias === 'opusplan') return ['opus', 'sonnet'].flatMap((f) => claudeStaticModels(f, env));
  const family = alias === 'best' ? 'opus' : alias;
  if (['opus', 'sonnet', 'haiku', 'fable'].includes(family)) {
    const mapped = str(env[`ANTHROPIC_DEFAULT_${family.toUpperCase()}_MODEL`]).trim();
    return mapped && !['default', 'inherit', 'opusplan', 'best', 'opus', 'sonnet', 'haiku', 'fable'].includes(mapped.replace(/\[1m\]$/, ''))
      ? [mapped.replace(/\[1m\]$/, '')]
      : [];
  }
  return [alias];
}

function parseClaudeEntry(ref, name, config) {
  const env = obj(config.env);
  const baseUrl =
    first(env.ANTHROPIC_BASE_URL) ||
    (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN ? 'https://api.anthropic.com' : '');
  const token = str(env.ANTHROPIC_AUTH_TOKEN).trim();
  const key = str(env.ANTHROPIC_API_KEY).trim();
  const modelIds = [
    first(env.ANTHROPIC_MODEL, config.model),
    ...[
      'ANTHROPIC_DEFAULT_OPUS_MODEL',
      'ANTHROPIC_DEFAULT_SONNET_MODEL',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
      'ANTHROPIC_SMALL_FAST_MODEL',
    ].map((k) => env[k]),
  ].flatMap((v) => claudeStaticModels(v, env));
  const headers = token ? { Authorization: `Bearer ${token}` } : undefined;
  return {
    ref,
    name,
    protocol: 'anthropic-messages',
    baseUrl,
    apiKey: token || key,
    ...(headers ? { headers } : {}),
    models: extractModels(modelIds),
  };
}

function parseCodexEntries(config, authKey = '') {
  const profiles = Object.values(obj(config.profiles)).map(obj);
  const entries = Object.entries(obj(config.model_providers)).map(([id, raw]) => {
    const p = obj(raw);
    const openAiKey =
      config.model_provider === id &&
      p.requires_openai_auth === true &&
      p.env_key === undefined &&
      p.auth === undefined
        ? authKey
        : '';
    const modelIds = [
      config.model_provider === id ? config.model : undefined,
      ...profiles
        .filter((v) => (v.model_provider ?? config.model_provider) === id)
        .map((v) => v.model),
    ].filter(Boolean);
    const headers = p.http_headers ? extractHeaders(p.http_headers) : undefined;
    const rawKey = first(
      p.auth === undefined ? p.experimental_bearer_token : undefined,
      openAiKey,
      extractApiKeyFromHeaders(headers),
    );
    return {
      ref: id,
      name: str(p.name).trim() || id,
      protocol: p.wire_api === undefined ? 'openai-responses' : normalizeProtocol(p.wire_api),
      baseUrl: str(p.base_url).trim(),
      apiKey: rawKey,
      ...(headers ? { headers } : {}),
      models: extractModels(modelIds),
      ...(p.env_http_headers ? { issue: 'unsupported' } : {}),
    };
  });
  if (
    authKey &&
    (!config.model_provider || config.model_provider === 'openai') &&
    !entries.some((entry) => entry.ref === 'openai')
  ) {
    entries.push({
      ref: 'openai',
      name: 'OpenAI',
      protocol: 'openai-responses',
      baseUrl: 'https://api.openai.com/v1',
      apiKey: authKey,
      models: extractModels(config.model ? [config.model] : ['gpt-4o-mini']),
    });
  }
  return entries;
}

function parseGenericSwitchRow(ref, name, app, raw) {
  if (app === 'claude' || app === 'claude-desktop') return [parseClaudeEntry(ref, name, raw)];
  if (app === 'codex') {
    const parsedToml = obj(parseSimpleToml(str(raw.config)));
    const key = str(obj(raw.auth).OPENAI_API_KEY).trim();
    return parseCodexEntries(parsedToml, key).map((entry) => ({
      ...entry,
      ref: `${ref}/${entry.ref}`,
      name,
    }));
  }
  if (app === 'gemini') {
    const env = obj(raw.env);
    const root = (str(env.GOOGLE_GEMINI_BASE_URL).trim() || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
    const baseUrl = /\/v1(?:beta)?$/.test(root) ? root : `${root}/v1beta`;
    return [{
      ref,
      name,
      protocol: 'google-generative-ai',
      baseUrl,
      apiKey: first(env.GEMINI_API_KEY, env.GOOGLE_API_KEY),
      models: extractModels(env.GEMINI_MODEL ? [env.GEMINI_MODEL] : []),
    }];
  }
  const opts = obj(raw.options);
  const wire = normalizeProtocol(first(raw.api, raw.npm, raw.type)) || 'openai-chat';
  const headers = (raw.headers ?? opts.headers) ? extractHeaders(raw.headers ?? opts.headers) : undefined;
  return [{
    ref,
    name,
    protocol: wire,
    baseUrl: first(raw.baseUrl, raw.baseURL, raw.base_url, opts.baseURL, opts.baseUrl, opts.base_url),
    apiKey: first(raw.apiKey, raw.api_key, opts.apiKey, extractApiKeyFromHeaders(headers)),
    ...(headers ? { headers } : {}),
    models: extractModels(raw.models),
  }];
}

const OFFICIAL_ENDPOINTS = {
  anthropic: ['https://api.anthropic.com', 'anthropic-messages'],
  openai: ['https://api.openai.com/v1', 'openai-chat'],
  google: ['https://generativelanguage.googleapis.com/v1beta', 'google-generative-ai'],
  deepseek: ['https://api.deepseek.com/v1', 'openai-chat'],
  openrouter: ['https://openrouter.ai/api/v1', 'openai-chat'],
  xai: ['https://api.x.ai/v1', 'openai-chat'],
  moonshot: ['https://api.moonshot.cn/v1', 'openai-chat'],
  zhipuai: ['https://open.bigmodel.cn/api/paas/v4', 'openai-chat'],
  'zhipuai-coding-plan': ['https://open.bigmodel.cn/api/coding/paas/v4', 'openai-chat'],
};

function configRoot(context) {
  return context.platform === 'darwin'
    ? join(context.home, 'Library', 'Application Support')
    : context.platform === 'win32'
      ? context.env.APPDATA || join(context.home, 'AppData', 'Roaming')
      : context.env.XDG_CONFIG_HOME || join(context.home, '.config');
}

async function readSourceEntries(source, context) {
  const cap = LOCAL_SOURCE_LIMIT + 1;
  if (source === 'claude-code') {
    const dir = context.env.CLAUDE_CONFIG_DIR || join(context.home, '.claude');
    const cfg = await readJsonFileBounded(join(dir, 'settings.json'));
    const env = obj(cfg.env);
    if (!Object.keys(env).some((k) => ['ANTHROPIC_BASE_URL', 'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'].includes(k))) {
      if (cfg.apiKeyHelper) throw new SourceError('unsupported');
      return [];
    }
    return [parseClaudeEntry('settings', 'Claude Code', cfg)];
  }

  if (source === 'codex') {
    const dir = context.env.CODEX_HOME || join(context.home, '.codex');
    const config = obj(parseSimpleToml(await readTextFileBounded(join(dir, 'config.toml'))));
    let key = '';
    try {
      key = str((await readJsonFileBounded(join(dir, 'auth.json'))).OPENAI_API_KEY).trim();
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    const entries = parseCodexEntries(config, key);
    const profiles = [config, ...Object.values(obj(config.profiles)).map(obj)];
    for (const profile of profiles) {
      if (!profile.model_catalog_json) continue;
      const id = profile.model_provider ?? config.model_provider ?? 'openai';
      const target = entries.find((e) => e.ref === id);
      if (!target) continue;
      const catalogPath = str(profile.model_catalog_json);
      const full = catalogPath.startsWith('~/')
        ? join(context.home, catalogPath.slice(2))
        : isAbsolute(catalogPath)
          ? catalogPath
          : resolve(dir, catalogPath);
      const catalog = await readJsonFileBounded(full);
      if (!Array.isArray(catalog.models)) throw new SourceError('invalid');
      const extra = extractModels(catalog.models);
      const merged = new Map([...target.models, ...extra].map((m) => [m.id, m]));
      target.models = [...merged.values()].slice(0, 64);
    }
    return entries;
  }

  if (source === 'opencode') {
    let auth = {};
    let foundAny = false;
    try {
      auth = await readJsonFileBounded(
        join(context.env.XDG_DATA_HOME || join(context.home, '.local', 'share'), 'opencode', 'auth.json'),
      );
      foundAny = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    let cfg = {};
    const dir = join(context.env.XDG_CONFIG_HOME || join(context.home, '.config'), 'opencode');
    try {
      cfg = await readJsonFileBounded(join(dir, 'opencode.json'));
      foundAny = true;
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
      try {
        cfg = await readJsonFileBounded(join(dir, 'opencode.jsonc'));
        foundAny = true;
      } catch (inner) {
        if (inner?.code !== 'ENOENT') throw inner;
      }
    }
    if (!foundAny) {
      const err = new Error('missing');
      err.code = 'ENOENT';
      throw err;
    }
    const ps = obj(cfg.provider);
    return [...new Set([...Object.keys(auth), ...Object.keys(ps)])]
      .filter(
        (id) =>
          obj(auth[id]).type === 'api' ||
          (!auth[id] && typeof obj(obj(ps[id]).options).apiKey === 'string'),
      )
      .map((id) => {
        const p = obj(ps[id]);
        const opts = obj(p.options);
        const known = OFFICIAL_ENDPOINTS[id];
        const baseUrl = first(opts.baseURL, opts.baseUrl) || known?.[0] || '';
        const wire = normalizeProtocol(p.npm) ?? (p.npm ? undefined : known?.[1]) ?? 'openai-chat';
        const key = first(opts.apiKey, obj(auth[id]).key);
        const dynamic = /\{(?:env|file):/.test(key);
        const headers = opts.headers ? extractHeaders(opts.headers) : undefined;
        return {
          ref: id,
          name: str(p.name).trim() || id,
          protocol: wire,
          baseUrl,
          apiKey: dynamic ? '' : key,
          ...(headers ? { headers } : {}),
          models: extractModels(p.models),
        };
      });
  }

  if (source === 'cc-switch') {
    const dir = join(context.home, '.cc-switch');
    let rows;
    try {
      rows = await readSqliteRows(
        join(dir, 'cc-switch.db'),
        `SELECT id, app_type, name, substr(settings_config,1,4194305) AS settings_config FROM providers LIMIT ${cap}`,
      );
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.issue !== 'sqliteUnavailable') throw error;
      const cfg = await readJsonFileBounded(join(dir, 'config.json'));
      rows = Object.entries(cfg).flatMap(([app, sec]) =>
        Object.entries(obj(obj(sec).providers)).map(([id, value]) => ({
          id,
          app_type: app,
          name: obj(value).name,
          settings_config: JSON.stringify(obj(value).settingsConfig),
        })),
      );
    }
    return rows.flatMap((row) => {
      try {
        return parseGenericSwitchRow(
          `${str(row.app_type)}/${str(row.id)}`,
          str(row.name).trim() || str(row.id),
          str(row.app_type),
          obj(staticJson(str(row.settings_config))),
        );
      } catch {
        return [{
          ref: `${str(row.app_type)}/${str(row.id)}`,
          name: str(row.name).trim() || 'CC Switch',
          protocol: undefined,
          baseUrl: '',
          apiKey: '',
          models: [],
          issue: 'invalid',
        }];
      }
    });
  }

  if (source === 'alma') {
    const rows = await readSqliteRows(
      join(configRoot(context), 'alma', 'chat_threads.db'),
      `SELECT id,name,type,api_key,substr(models,1,4194305) AS models,base_url,enabled,api_format,is_response_api,substr(custom_headers,1,4194305) AS custom_headers FROM providers LIMIT ${cap}`,
    );
    return rows.map((row) => {
      const type = str(row.type);
      const known = OFFICIAL_ENDPOINTS[type];
      const format = str(row.api_format);
      const wire =
        format === 'anthropic' || type === 'anthropic'
          ? 'anthropic-messages'
          : format === 'gemini' || type === 'google'
            ? 'google-generative-ai'
            : row.is_response_api || format === 'openai-responses'
              ? 'openai-responses'
              : format
                ? normalizeProtocol(format)
                : type === 'openai'
                  ? 'openai-chat'
                  : (known?.[1] ?? (['custom', 'openai-compatible'].includes(type) ? 'openai-chat' : undefined));
      const base = {
        ref: str(row.id),
        name: str(row.name).trim() || type || 'Alma',
        disabled: row.enabled === 0,
      };
      if (['acp', 'copilot', 'claude-subscription', 'codex-subscription', 'gemini-cli', 'antigravity', 'cursor', 'azure'].includes(type)) {
        return { ...base, protocol: wire, baseUrl: '', apiKey: '', models: [], issue: 'unsupported' };
      }
      try {
        const headers = row.custom_headers ? extractHeaders(row.custom_headers) : undefined;
        return {
          ...base,
          protocol: wire,
          baseUrl: str(row.base_url).trim() || known?.[0] || '',
          apiKey: str(row.api_key).trim() || extractApiKeyFromHeaders(headers),
          ...(headers ? { headers } : {}),
          models: row.models ? extractModels(staticJson(str(row.models))) : [],
        };
      } catch {
        return { ...base, protocol: wire, baseUrl: '', apiKey: '', models: [], issue: 'invalid' };
      }
    });
  }

  throw new SourceError('unsupported');
}

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => [k, canonical(v)]),
    );
  }
  return value;
}

export function localEntryVersion(entry) {
  return createHash('sha256').update(JSON.stringify(canonical(entry))).digest('hex');
}

function sanitizeHttpsBaseUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return { url: '', validHttps: false };
  try {
    const parsed = new URL(raw.trim());
    if (parsed.username || parsed.password || parsed.search || parsed.hash) {
      return { url: '', validHttps: false };
    }
    const normalized = parsed.href.replace(/\/$/, '');
    return { url: normalized, validHttps: parsed.protocol === 'https:' };
  } catch {
    return { url: '', validHttps: false };
  }
}

function evaluateCompatibility(entry) {
  if (entry.issue === 'unsupported') {
    return { compatible: false, note: '该配置使用了当前不支持的认证或动态 Header 机制。' };
  }
  if (entry.issue === 'invalid') {
    return { compatible: false, note: '原始配置格式无法解析。' };
  }
  const { url, validHttps } = sanitizeHttpsBaseUrl(entry.baseUrl);
  if (!url || !validHttps) {
    return { compatible: false, note: '模型直连仅支持无查询参数与凭据的 HTTPS 接口地址。' };
  }
  if (!entry.protocol || !['openai-chat', 'openai-responses'].includes(entry.protocol)) {
    const label = entry.protocol === 'anthropic-messages'
      ? 'Anthropic Messages'
      : entry.protocol === 'google-generative-ai'
        ? 'Google Gemini'
        : '未知协议';
    return { compatible: false, note: `协议为 ${label}（模型直连当前仅支持 OpenAI 兼容 HTTPS 接口）。` };
  }
  if (!entry.apiKey || entry.apiKey.length > 4096 || /[^\x21-\x7E]/.test(entry.apiKey)) {
    return { compatible: false, note: '未读取到可直接复用的静态 API Key（或依赖环境变量占位符）。' };
  }
  return { compatible: true, note: '兼容 Papertrail 模型直连，可直接导入生效。' };
}

export function createLocalConfigImporter({ env = process.env, home, platform = process.platform } = {}) {
  const drafts = new Map();

  function getContext(overrideEnv = env) {
    return {
      home: home || overrideEnv.HOME || overrideEnv.USERPROFILE || homedir(),
      platform,
      env: {
        CLAUDE_CONFIG_DIR: overrideEnv.CLAUDE_CONFIG_DIR,
        CODEX_HOME: overrideEnv.CODEX_HOME,
        XDG_CONFIG_HOME: overrideEnv.XDG_CONFIG_HOME,
        XDG_DATA_HOME: overrideEnv.XDG_DATA_HOME,
        APPDATA: overrideEnv.APPDATA,
      },
    };
  }

  function pruneExpired(now = Date.now()) {
    for (const [id, record] of drafts) {
      if (record.expiresAt <= now) drafts.delete(id);
    }
  }

  async function readOneSource(source, context) {
    try {
      const entries = await readSourceEntries(source, context);
      if (entries.length > LOCAL_SOURCE_LIMIT || JSON.stringify(entries).length > FILE_LIMIT) {
        throw new SourceError('limit');
      }
      return { source, entries };
    } catch (error) {
      const code = error?.code;
      return {
        source,
        entries: [],
        issue:
          error instanceof SourceError
            ? error.issue
            : code === 'ENOENT'
              ? 'missing'
              : code === 'EACCES' || code === 'EPERM' || code === 'SQLITE_BUSY'
                ? 'readFailed'
                : 'invalid',
      };
    }
  }

  async function scanSources(requestedSources = LOCAL_CONFIG_SOURCES, overrideEnv = env) {
    pruneExpired();
    const sourcesToScan = requestedSources.filter((s) => LOCAL_CONFIG_SOURCES.includes(s));
    const context = getContext(overrideEnv);
    const results = [];

    for (const source of sourcesToScan) {
      const read = await readOneSource(source, context);
      const items = [];
      for (const entry of read.entries) {
        if (drafts.size >= MAX_DRAFTS) {
          const oldest = drafts.keys().next().value;
          if (oldest) drafts.delete(oldest);
        }
        const importId = randomUUID();
        const compat = evaluateCompatibility(entry);
        const { url } = sanitizeHttpsBaseUrl(entry.baseUrl);
        const version = localEntryVersion(entry);
        drafts.set(importId, {
          source,
          entry,
          version,
          context,
          expiresAt: Date.now() + DRAFT_TTL_MS,
        });
        const models = entry.models.map((m) => m.id);
        const defaultModel = models[0] || '';
        const supportsImages = entry.models.some((m) => m.supportsImages === true);
        items.push({
          importId,
          source,
          sourceLabel: LOCAL_SOURCE_LABELS[source],
          name: String(entry.name || source).slice(0, 60),
          ...(entry.protocol ? { protocol: entry.protocol } : {}),
          baseUrl: url,
          models,
          ...(defaultModel ? { defaultModel } : {}),
          hasCredential: Boolean(entry.apiKey),
          ...(entry.disabled ? { disabled: true } : {}),
          ...(entry.issue ? { issue: entry.issue } : {}),
          compatibleWithModelDirect: compat.compatible,
          compatibilityNote: compat.note,
          supportsImages,
        });
      }
      results.push({
        source,
        sourceLabel: LOCAL_SOURCE_LABELS[source],
        ...(read.issue ? { issue: read.issue } : {}),
        items,
      });
    }
    return results;
  }

  async function consumeDraftForModelDirect(importId, { model, images } = {}) {
    pruneExpired();
    if (typeof importId !== 'string' || !/^[0-9a-f-]{36}$/.test(importId)) {
      throw new Error('导入标识无效，请重新扫描本机配置。');
    }
    const record = drafts.get(importId);
    if (!record || record.expiresAt <= Date.now()) {
      drafts.delete(importId);
      throw new Error('导入预览已过期，请重新扫描本机配置。');
    }

    // Re-read source to verify entry has not changed since preview (TOCTOU guard).
    const latest = await readOneSource(record.source, record.context);
    const current = latest.entries.find((e) => e.ref === record.entry.ref);
    if (!current || localEntryVersion(current) !== record.version) {
      drafts.delete(importId);
      throw new Error('原始配置文件已变更，请重新扫描后确认导入。');
    }

    const compat = evaluateCompatibility(current);
    if (!compat.compatible) {
      throw new Error(compat.note);
    }

    const { url: baseUrl } = sanitizeHttpsBaseUrl(current.baseUrl);
    const chosenModel = (typeof model === 'string' && model.trim())
      || current.models[0]?.id
      || '';
    if (!chosenModel || !/^[a-zA-Z0-9._:/-]{1,100}$/.test(chosenModel)) {
      throw new Error('请选择或填写有效的模型名称后再导入。');
    }
    const chosenModelInfo = current.models.find((m) => m.id === chosenModel);
    const resolvedImages = typeof images === 'boolean'
      ? images
      : chosenModelInfo?.supportsImages === true;

    drafts.delete(importId);
    return {
      source: record.source,
      name: current.name,
      baseUrl,
      model: chosenModel,
      apiKey: current.apiKey,
      images: resolvedImages,
    };
  }

  return {
    scanSources,
    consumeDraftForModelDirect,
  };
}
