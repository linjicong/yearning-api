/**
 * Yearning plugin — Host half.
 *
 * Registers agent tools (yearning_list_sources, yearning_apply_query_order,
 * yearning_status, yearning_query) and loopback web routes under /api/yearning/*
 * that the Client panel calls. Both surfaces drive one Python bridge subprocess
 * (python/bridge.py) which reuses the yearning_api client, so the protocol layer
 * (REST + WebSocket msgpack) lives in exactly one place.
 */

import { spawn } from 'node:child_process';
import { existsSync, readFile } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineTool } from '@deepseek-ai/dsh-tools';
import z from '@deepseek-ai/schemastery';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PLUGIN_NAME = '@local/yearning-plugin';
const ROUTE_PREFIX = '/api/yearning';
const TOOL_NAMES = [
  'yearning_list_sources',
  'yearning_status',
  'yearning_apply_query_order',
  'yearning_query',
  'yearning_sql_order',
  'yearning_my_orders',
];

const GUIDANCE = `Yearning is the company's SQL audit platform. Use these tools when the user asks to inspect or query company databases through Yearning (查询工单 / SQL 审核 / yearning).
Workflow (query): (1) yearning_list_sources to find the data source; (2) yearning_status to check whether a query order is required and valid; (3) if required and invalid, yearning_apply_query_order, then wait for the auditor's approval before querying; (4) yearning_query to run read-only SELECTs (results carry audit trails like the web UI; bare SELECTs get an automatic LIMIT 1000).
Workflow (change): to submit a DDL/DML change, use yearning_sql_order — it runs the rule-engine pre-audit automatically first and blocks submission on error-level findings (fix the SQL and retry). Track it with yearning_my_orders. Auditors approve and execute on the Yearning web UI.`;

/** Plugin config schema (cordis.patch.yml config rows). */
const Config = z.object({
  host: z.string().default('https://yearning.example.com').description('Yearning 实例地址'),
  pythonPath: z.string().default('').description('Python 可执行文件路径，留空自动探测'),
  enabled: z.boolean().default(true).description('启用插件'),
});

const inject = ['webServer', 'tools', 'systemPrompt'];

/** Resolve a python executable that can run the bridge. */
function resolvePython(configured) {
  if (configured && existsSync(configured)) return configured;
  const candidates = [
    process.env.YEARNING_PYTHON,
    'python',
    'python3',
    'py',
  ].filter(Boolean);
  return candidates[0] ?? 'python';
}

const BRIDGE_PATH = join(__dirname, '..', 'python', 'bridge.py');
const DAEMON_IDLE_MS = 5 * 60 * 1000; // 空闲 5 分钟自杀（下次请求重新拉起）

/** 常驻 Python bridge：长连接 stdin/stdout JSON 行协议，消除每次 ~1s 进程启动开销。
 * 慢命令（query）不进 daemon，避免队头阻塞快命令。 */
class BridgeDaemon {
  constructor(pythonPath) {
    this.pythonPath = pythonPath;
    this.proc = null;
    this.pending = new Map();
    this.nextId = 1;
    this.idleTimer = null;
    this.starting = null;
  }

  _kill() {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = null; }
    if (this.proc) {
      const p = this.proc;
      this.proc = null;
      try { p.kill(); } catch { /* already dead */ }
    }
  }

  _spawn() {
    if (this.starting) return this.starting;
    this.starting = new Promise((resolveSpawn, rejectSpawn) => {
      const child = spawn(this.pythonPath, [BRIDGE_PATH, '--daemon'], {
        cwd: join(__dirname, '..'),
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env, PYTHONUNBUFFERED: '1' },
      });
      let buf = '';
      let ready = false;
      const fail = (why) => {
        this.starting = null;
        this._kill();
        for (const { reject } of this.pending.values()) reject(new Error(`daemon: ${why}`));
        this.pending.clear();
        rejectSpawn(new Error(`daemon start failed: ${why}`));
      };
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (d) => {
        buf += d;
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, idx).trim();
          buf = buf.slice(idx + 1);
          if (!line) continue;
          if (!ready) {
            if (line.includes('"daemon"')) {
              ready = true;
              this.proc = child;
              this.starting = null;
              resolveSpawn(this);
            }
            continue;
          }
          let msg;
          try { msg = JSON.parse(line); } catch { continue; }
          const pend = this.pending.get(msg.id);
          if (pend) {
            this.pending.delete(msg.id);
            clearTimeout(pend.timer);
            const { error, ...rest } = msg;
            if (error) rest.error = error;
            pend.resolve(rest);
          }
        }
      });
      child.stderr.on('data', () => { /* 忽略 stderr */ });
      child.on('error', (err) => { if (!ready) fail(err.message); else this._onExit(); });
      child.on('close', () => { if (!ready) fail('exited before ready'); else this._onExit(); });
    });
    return this.starting;
  }

  _onExit() {
    this.proc = null;
    for (const { reject } of this.pending.values()) reject(new Error('daemon exited'));
    this.pending.clear();
  }

  request(command, body, timeoutMs = 30000) {
    return new Promise((resolve, reject) => {
      const go = () => {
        if (!this.proc) { reject(new Error('daemon not running')); return; }
        const id = this.nextId++;
        const timer = setTimeout(() => {
          this.pending.delete(id);
          reject(new Error(`bridge timeout: ${command}`));
          // 挂死保护：超时的 daemon 不再信任，杀掉让下次重建
          this._kill();
        }, timeoutMs);
        this.pending.set(id, { resolve, reject, timer });
        const line = `${JSON.stringify({ id, cmd: command, body: body ?? {} })}\n`;
        this.proc.stdin.write(line, (err) => {
          if (err) {
            this.pending.delete(id);
            clearTimeout(timer);
            reject(new Error(`daemon write failed: ${err.message}`));
          }
        });
      };
      this._spawn().then(() => {
        // ready 行到达后进入
        go();
      }).catch(reject);
    }).finally(() => {
      // 刷新空闲自杀计时
      if (this.idleTimer) clearTimeout(this.idleTimer);
      this.idleTimer = setTimeout(() => this._kill(), DAEMON_IDLE_MS);
    });
  }
}

/** Run one bridge command; returns the parsed {ok, payload, error} line.
 * 快命令走常驻 daemon（~0ms 启动开销）；慢命令/daemon 失败回退一次性进程。 */
function makeBridge(daemon) {
  const bridgeOnce = (pythonPath, command, body, timeoutMs) => new Promise((resolve, reject) => {
    const args = [BRIDGE_PATH, command];
    if (body !== undefined && body !== null) {
      args.push(JSON.stringify(body));
    }
    const child = spawn(pythonPath, args, {
      cwd: join(__dirname, '..'),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill();
        reject(new Error(`bridge timeout: ${command}`));
      }
    }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });
    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error(`python unavailable (${pythonPath}): ${err.message}; stderr: ${stderr.slice(0, 400)}`));
    });
    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() ?? '';
      if (!line) {
        reject(new Error(`bridge empty output (exit ${code}); stderr: ${stderr.slice(0, 400)}`));
        return;
      }
      try {
        resolve(JSON.parse(line));
      } catch {
        reject(new Error(`bridge bad JSON: ${line.slice(0, 400)}`));
      }
    });
  });

  // daemon 适用白名单：除长耗时 query 外的所有命令
  const DAEMON_CMDS = new Set([
    'state', 'boot', 'logout', 'save_conf', 'sources', 'change_sources', 'schemas', 'tables', 'fields',
    'status', 'apply', 'end', 'login',
    'sql_test', 'sql_post', 'sql_orders', 'sql_undo', 'xlsx',
  ]);

  return async function bridge(pythonPath, command, body, timeoutMs = 30000) {
    if (daemon && DAEMON_CMDS.has(command)) {
      try {
        return await daemon.request(command, body, Math.min(timeoutMs, 120000));
      } catch (err) {
        // daemon 异常（启动失败/挂死/崩溃）→ 回退一次性进程
        const msg = err instanceof Error ? err.message : String(err);
        if (msg.includes('daemon start failed')) throw err; // python 路径错误等硬失败
        // 其余回退
      }
    }
    return bridgeOnce(pythonPath, command, body, timeoutMs);
  };
}

/** Text content helper for tool output rendering. */
function text(s) {
  return [{ type: 'text', text: typeof s === 'string' ? s : JSON.stringify(s, null, 2) }];
}

function fmtSources(rows) {
  if (!rows || !rows.length) return '(无可用数据源)';
  return rows.map((r) => `${r.source}\t${r.id_c ?? r.idc ?? ''}\t${r.source_id}`).join('\n');
}

function fmtQueryResult(value) {
  if (value.error) return `查询失败: ${value.error}`;
  if (value.status) return '查询工单已失效（status=true），请重新申请查询工单。';
  const parts = [];
  parts.push(`耗时 ${value.query_time ?? '-'} ms，结果集 ${value.results?.length ?? 0} 个`);
  (value.results ?? []).forEach((r, i) => {
    const rows = r.data ?? [];
    parts.push(`--- 结果 ${i + 1}（${rows.length} 行）---`);
    if (rows.length) {
      parts.push(r.field.join('\t'));
      for (const row of rows.slice(0, 100)) {
        parts.push(r.field.map((f) => String(row[f] ?? 'NULL')).join('\t'));
      }
      if (rows.length > 100) parts.push(`(仅显示前 100 行，共 ${rows.length} 行)`);
    } else {
      parts.push('(空)');
    }
  });
  return parts.join('\n');
}

const ORDER_STATUS = {
  1: '已执行', 2: '待审核', 3: '已驳回', 4: '审核通过', 5: '已完成', 6: '已撤销',
};

function fmtOrders(value) {
  const rows = value.data ?? [];
  if (!rows.length) return '(无工单)';
  const parts = [`共 ${rows.length} 条工单:`];
  for (const o of rows) {
    parts.push([
      o.work_id,
      ORDER_STATUS[o.status] ?? `status=${o.status}`,
      o.type === 1 ? 'DML' : 'DDL',
      `${o.data_base ?? ''}${o.table ? '.' + o.table : ''}`,
      (o.date ?? '').padEnd(17),
      (o.text ?? '').slice(0, 40),
    ].join('  '));
  }
  return parts.join('\n');
}

function makeTools(pythonPath, bridgeFn) {
  const call = (cmd, body) => bridgeFn(pythonPath, cmd, body);

  const listSources = defineTool({
    name: 'yearning_list_sources',
    description: 'List the Yearning query data sources the current user has permission for (name, IDC, source_id). Use the returned source_id with the other yearning tools.',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          sources: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              properties: {
                source: { type: 'string' },
                idc: { type: 'string' },
                source_id: { type: 'string' },
              },
            },
          },
        },
      },
      render: (_args, value) => text(fmtSources(value.sources)),
    },
    isConcurrencySafe: () => true,
    async execute() {
      const r = await call('sources');
      if (!r.ok) throw new Error(r.error || 'yearning bridge failed');
      return { sources: (r.payload?.data ?? []).map((s) => ({
        source: s.source,
        idc: s.id_c ?? s.idc,
        source_id: s.source_id,
      })) };
    },
  });

  const status = defineTool({
    name: 'yearning_status',
    description: 'Report the Yearning query-audit switch and the current query order state for the logged-in user: audit.status (true = queries need an order), query_valid (true = no valid order yet, must apply first).',
    parameters: {},
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          audit: {
            type: 'object',
            additionalProperties: false,
            properties: {
              status: { type: 'boolean' },
              export: { type: 'boolean' },
            },
          },
          query_valid: { type: 'boolean' },
          hint: { type: 'string' },
        },
      },
      render: (_args, value) => text(
        `查询审核: ${value.audit?.status ? '开(需工单)' : '关(直接可查)'}\n` +
        `当前工单: ${value.query_valid ? '无/已过期(需申请)' : '有效(可查询)'}` +
        (value.hint ? `\n${value.hint}` : ''),
      ),
    },
    isConcurrencySafe: () => true,
    async execute() {
      const r = await call('status');
      if (!r.ok) throw new Error(r.error || 'yearning bridge failed');
      return {
        audit: {
          status: !!r.payload?.audit?.status,
          export: !!r.payload?.audit?.export,
        },
        query_valid: !!r.payload?.query_valid,
      };
    },
  });

  const applyOrder = defineTool({
    name: 'yearning_apply_query_order',
    description: 'Submit a Yearning query order for a data source so the auditor can approve it. Only one pending order per user exists at a time. After the auditor approves, yearning_query works for that source.',
    parameters: {
      source_id: { type: 'string', required: true, description: 'Data source id from yearning_list_sources.' },
      text: { type: 'string', description: 'Reason / description for the order (shown to the auditor).' },
      export: { type: 'boolean', description: 'Whether to request export permission.' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          message: { type: 'string' },
        },
      },
      render: (_args, value) => text(value.message),
    },
    async execute(args) {
      const r = await call('apply', {
        source_id: args.source_id,
        text: args.text ?? '',
        export: !!args.export,
      });
      if (!r.ok) throw new Error(r.error || 'yearning bridge failed');
      return { message: r.payload?.message ?? '工单已提交' };
    },
  });

  const query = defineTool({
    name: 'yearning_query',
    description: 'Run a read-only SELECT on a Yearning data source through the query order workflow (results are audited like the web UI). Check yearning_status first: if a query order is required and invalid, submit one with yearning_apply_query_order and wait for approval. Keep queries bounded (add LIMIT).',
    parameters: {
      source_id: { type: 'string', required: true, description: 'Data source id from yearning_list_sources.' },
      schema: { type: 'string', required: true, description: 'Database name to query in.' },
      sql: { type: 'string', required: true, description: 'The SELECT statement to run.' },
      wait_audit: { type: 'number', description: 'Seconds to poll waiting for the query order to be approved (default 0, max recommended 120).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          error: { type: 'string' },
          status: { type: 'boolean' },
          query_time: { type: 'integer' },
          results: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: true,
              properties: {
                field: { type: 'array', items: { type: 'string' } },
                data: { type: 'array' },
              },
            },
          },
        },
      },
      render: (_args, value) => text(fmtQueryResult(value)),
    },
    timeoutMs: 200000,
    async execute(args) {
      const r = await call('query', {
        source_id: args.source_id,
        schema: args.schema,
        sql: args.sql,
        wait_audit: Math.min(args.wait_audit ?? 0, 120),
      });
      if (!r.ok) throw new Error(r.error || 'yearning bridge failed');
      return {
        error: r.payload?.error ?? '',
        status: !!r.payload?.status,
        query_time: r.payload?.query_time ?? 0,
        results: r.payload?.results ?? [],
      };
    },
  });

  const sqlOrder = defineTool({
    name: 'yearning_sql_order',
    description: 'Submit a DDL/DML SQL change order to Yearning (POST /common/post). A rule-engine pre-audit (sql_test) runs automatically BEFORE submission: error-level findings (level=2) block the submission and are returned to you to fix; warnings are passed through. The order enters the audit workflow; an auditor must approve and execute it on the Yearning web UI.',
    parameters: {
      source_id: { type: 'string', required: true, description: 'Data source id from yearning_list_sources.' },
      data_base: { type: 'string', required: true, description: 'Target database name.' },
      table: { type: 'string', description: 'Primary affected table name.' },
      sql: { type: 'string', required: true, description: 'The DDL/DML statements to submit for audit.' },
      type: { type: 'integer', description: 'Order kind: 1=DML (default), 0=DDL.' },
      text: { type: 'string', description: 'Order description shown to auditors.' },
      backup: { type: 'boolean', description: 'Request backup before execution (DML).' },
      delay: { type: 'string', description: 'Scheduled execution (Yearning cron-like spec, "none" for immediate).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          message: { type: 'string' },
          warnings: { type: 'integer' },
        },
      },
      render: (_args, value) => text(value.message),
    },
    async execute(args) {
      // 强制自动预检：错误级（level=2）阻断提交
      let warnings = 0;
      const t = await call('sql_test', {
        source_id: args.source_id,
        data_base: args.data_base,
        sql: args.sql,
        kind: args.type ?? 1,
      });
      if (t.ok) {
        const items = t.payload?.data ?? [];
        const errs = items.filter((x) => x.level === 2);
        if (errs.length) {
          const lines = errs.slice(0, 5).map((x) => `[错误] ${x.table_name ?? ''}: ${(x.text ?? '').slice(0, 80)}`);
          throw new Error(`预检未通过，已阻止提交（${errs.length} 项错误）。请修正 SQL 后重试：\n${lines.join('\n')}`);
        }
        warnings = items.filter((x) => x.level === 1).length;
      }
      // 预检接口不可用不阻断（规则引擎故障时仍允许提交）
      const r = await call('sql_post', {
        source_id: args.source_id,
        data_base: args.data_base,
        table: args.table ?? '',
        sql: args.sql,
        type: args.type ?? 1,
        text: args.text ?? '',
        backup: !!args.backup,
        delay: args.delay ?? 'none',
      });
      if (!r.ok) throw new Error(r.error || 'yearning bridge failed');
      const msg = r.payload?.message ?? '工单已提交';
      return {
        message: warnings ? `${msg}（预检有 ${warnings} 项警告，已随工单一并展示给审核人）` : msg,
        warnings,
      };
    },
  });

  const myOrders = defineTool({
    name: 'yearning_my_orders',
    description: 'List my SQL change orders (DDL/DML audit orders) with their status: 1=已执行 2=待审核 3=已驳回 4=审核通过 5=已完成 6=已撤销. Use after yearning_sql_order to track audit progress.',
    parameters: {
      page: { type: 'integer', description: 'Page number, default 1.' },
      page_size: { type: 'integer', description: 'Page size, default 20.' },
      status: { type: 'integer', description: 'Filter by status (8 = all).' },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          data: { type: 'array' },
          page: { type: 'integer' },
        },
      },
      render: (_args, value) => text(fmtOrders(value)),
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const r = await call('sql_orders', {
        page: args.page ?? 1,
        page_size: args.page_size ?? 20,
        status: args.status ?? 8,
      });
      if (!r.ok) throw new Error(r.error || 'yearning bridge failed');
      return {
        data: r.payload?.data ?? [],
        page: r.payload?.page ?? 0,
      };
    },
  });

  return [listSources, status, applyOrder, query, sqlOrder, myOrders];
}

/** Loopback web routes for the Client panel: /api/yearning/<cmd>. */
function makeRoutes(pythonPath, bridgeFn) {
  const commands = new Set([
    'state', 'boot', 'login', 'logout', 'save_conf', 'sources', 'change_sources',
    'schemas', 'tables', 'fields',
    'status', 'apply', 'query', 'end',
    'sql_test', 'sql_post', 'sql_orders', 'sql_undo', 'xlsx',
  ]);

  const handler = async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const cmd = url.pathname.slice(ROUTE_PREFIX.length + 1).replace(/\/$/, '');
    if (!commands.has(cmd)) {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: `unknown command: ${cmd}` }));
      return;
    }
    let body = null;
    if (req.method === 'POST') {
      body = await new Promise((resolve) => {
        let raw = '';
        req.on('data', (d) => { raw += d.toString('utf8'); });
        req.on('end', () => {
          try { resolve(raw ? JSON.parse(raw) : {}); } catch { resolve({}); }
        });
        req.on('error', () => resolve({}));
      });
    } else if (cmd === 'schemas') {
      const sid = url.searchParams.get('source_id') ?? '';
      const refresh = url.searchParams.get('refresh') === '1';
      body = { source_id: sid, refresh };
    } else if (cmd === 'tables') {
      const sid = url.searchParams.get('source_id') ?? '';
      const schema = url.searchParams.get('schema') ?? '';
      const refresh = url.searchParams.get('refresh') === '1';
      body = { source_id: sid, schema, refresh };
    } else if (cmd === 'fields') {
      const sid = url.searchParams.get('source_id') ?? '';
      const schema = url.searchParams.get('schema') ?? '';
      const table = url.searchParams.get('table') ?? '';
      body = { source_id: sid, schema, table };
    }
    const timeoutMs = cmd === 'query' ? 200000 : 30000;
    try {
      const r = await bridgeFn(pythonPath, cmd, body, timeoutMs);
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(r));
    } catch (err) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: err instanceof Error ? err.message : String(err) }));
    }
  };

  const route = {
    kind: 'prefix',
    path: ROUTE_PREFIX,
    handler,
  };

  // xlsx 导出结果下载（只放行 临时目录/yearning_export_*.xlsx，防路径穿越）
  const downloadRoute = {
    kind: 'exact',
    path: `${ROUTE_PREFIX}/download`,
    handler: (req, res) => {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const file = url.searchParams.get('file') ?? '';
      const base = String(file).replaceAll('\\', '/').split('/').pop() ?? '';
      if (!/^yearning_export_[A-Za-z0-9_.-]+\.xlsx$/.test(base)) {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: false, error: 'forbidden file' }));
        return;
      }
      const full = join(tmpdir(), base);
      readFile(full, (err, data) => {
        if (err) {
          res.writeHead(404, { 'content-type': 'application/json' });
          res.end(JSON.stringify({ ok: false, error: 'file not found' }));
          return;
        }
        res.writeHead(200, {
          'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          'content-disposition': `attachment; filename="${base}"`,
        });
        res.end(data);
      });
    },
  };
  return [route, downloadRoute];
}

function isLoopbackRequest(req) {
  const remote = req.socket?.remoteAddress ?? '';
  return remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1';
}

function apply(ctx, config) {
  const pythonPath = resolvePython(config?.pythonPath);
  const enabled = config?.enabled !== false;

  // 常驻 bridge daemon：快命令复用进程，~0ms 启动开销
  const daemon = new BridgeDaemon(pythonPath);
  const bridgeFn = makeBridge(daemon);

  const disposers = [];
  const sync = () => {
    const want = enabled !== false;
    // tools + system prompt section
    if (want && !sync._tools) {
      sync._tools = ctx.effect(() => {
        const tools = makeTools(pythonPath, bridgeFn);
        const regs = tools.map((tool) => ctx.tools.register(tool));
        const section = ctx.systemPrompt.section({
          name: 'plugin:yearning',
          order: 50,
          text: GUIDANCE,
        });
        return () => {
          for (const dispose of regs) dispose();
          section();
        };
      }, 'yearning: tools');
    } else if (!want && sync._tools) {
      sync._tools();
      sync._tools = undefined;
    }
    // web routes
    if (want && !sync._routes) {
      sync._routes = ctx.effect(() => {
        const routes = makeRoutes(pythonPath, bridgeFn);
        const regs = routes.map((route) => ctx.webServer.register(route));
        return () => {
          for (const dispose of regs) dispose();
        };
      }, 'yearning: routes');
    } else if (!want && sync._routes) {
      sync._routes();
      sync._routes = undefined;
    }
  };
  ctx.on('loader/volatile-update', () => sync());
  sync();

  disposers.push(() => {
    if (sync._tools) sync._tools();
    if (sync._routes) sync._routes();
    daemon._kill(); // 插件停用/卸载时收掉常驻进程
  });
  return () => {
    for (const dispose of disposers.splice(0)) dispose();
  };
}

export { apply, inject, Config, PLUGIN_NAME, TOOL_NAMES };
