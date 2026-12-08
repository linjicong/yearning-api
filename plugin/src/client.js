/**
 * Yearning plugin — Client half (source for the esbuild bundle).
 * Built to lib/client.js via `npm run build`; do not edit the artifact by hand.
 */

const React = require('react');
const { useState, useEffect, useRef, useCallback } = React;
const { EditorView, keymap, lineNumbers, highlightActiveLineGutter, drawSelection, highlightActiveLine } = require('@codemirror/view');
const { EditorState } = require('@codemirror/state');
const { defaultKeymap, history, historyKeymap, indentWithTab } = require('@codemirror/commands');
const { bracketMatching, syntaxHighlighting, HighlightStyle } = require('@codemirror/language');
const { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap, startCompletion } = require('@codemirror/autocomplete');
const { sql, MySQL } = require('@codemirror/lang-sql');
const { tags } = require('@lezer/highlight');
const { analyzeSqlContext, buildSqlCompletionItems, planFieldLookups } = require('./sql-completion.js');


    const h = React.createElement;

    const API = '/api/yearning';
    const CSS_NS = 'ynp';

    // ---------- styles (theme tokens only) ----------
    const css = `
.${CSS_NS}view{height:100%;min-height:0;overflow:hidden}
.${CSS_NS}panel{background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary);font-family:var(--dsw-font-family);flex-direction:column;gap:10px;padding:14px 16px 16px;height:100%;min-height:0;display:flex}
.${CSS_NS}head{flex:none;align-items:center;gap:10px;display:flex}
.${CSS_NS}title{font-size:16px;font-weight:700;flex:1;min-width:0;white-space:nowrap}
.${CSS_NS}meta{color:var(--dsw-alias-label-tertiary);font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.${CSS_NS}badge{border:1px solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-secondary);border-radius:999px;padding:1px 8px;font-size:11px;display:inline-block;white-space:nowrap}
.${CSS_NS}badge[data-kind=ok]{color:var(--dsw-alias-state-success-primary);border-color:var(--dsw-alias-state-success-primary)}
.${CSS_NS}badge[data-kind=warn]{color:var(--dsw-alias-state-warn-primary);border-color:var(--dsw-alias-state-warn-primary)}
.${CSS_NS}badge[data-kind=err]{color:var(--dsw-alias-state-error-primary);border-color:var(--dsw-alias-state-error-primary)}
.${CSS_NS}body{flex:1;min-height:0;display:flex;flex-direction:column;gap:10px;overflow:hidden}
.${CSS_NS}zone{flex:1;min-height:0;display:flex;gap:10px;overflow:hidden;border-top:1px solid var(--dsw-alias-border-l1);padding-top:10px}
.${CSS_NS}zoneTag{flex:none;writing-mode:vertical-rl;text-orientation:upright;font-size:11px;font-weight:700;color:var(--dsw-alias-label-tertiary);letter-spacing:2px;display:flex;align-items:center;justify-content:center;border-radius:6px;background:var(--dsw-alias-bg-layer-2);width:26px}
.${CSS_NS}left{width:250px;min-width:190px;flex:none;flex-direction:column;gap:8px;min-height:0;display:flex;overflow:auto}
.${CSS_NS}right{flex:1;min-width:0;flex-direction:column;min-height:0;display:flex;overflow:hidden}
.${CSS_NS}rightMain{flex:1;min-height:0;display:flex;flex-direction:column;gap:10px;overflow:auto}
.${CSS_NS}card{background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);border-radius:8px;padding:8px 10px;cursor:pointer;flex:none}
.${CSS_NS}card:hover{border-color:var(--dsw-alias-state-business-primary)}
.${CSS_NS}card[data-active]{border-color:var(--dsw-alias-state-business-primary)}
.${CSS_NS}cardName{font-weight:600;font-size:13px}
.${CSS_NS}cardSub{color:var(--dsw-alias-label-tertiary);font-size:11px;word-break:break-all}
.${CSS_NS}box{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l1);border-radius:10px;flex-direction:column;gap:8px;padding:10px 12px;display:flex}
.${CSS_NS}row{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.${CSS_NS}input,.${CSS_NS}textarea,.${CSS_NS}select{box-sizing:border-box;color:var(--dsw-alias-label-primary);background:var(--dsw-specific-input-major);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;outline:none;padding:6px 10px;font-size:13px;font-family:inherit;width:100%}
.${CSS_NS}textarea{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;min-height:96px;resize:vertical}
.${CSS_NS}input:focus,.${CSS_NS}textarea:focus,.${CSS_NS}select:focus{border-color:var(--dsw-alias-state-business-primary)}
.${CSS_NS}btn{color:var(--dsw-alias-label-primary);border:1px solid var(--dsw-alias-border-l2);background:none;border-radius:8px;cursor:pointer;padding:5px 12px;font-size:12px}
.${CSS_NS}btn:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover)}
.${CSS_NS}btn:disabled{opacity:.45;cursor:default}
.${CSS_NS}btnPrimary{color:var(--dsw-alias-label-primary-foreground);background:var(--dsw-alias-button-info-fill);border:none;border-radius:8px;cursor:pointer;padding:6px 14px;font-size:13px;font-weight:600}
.${CSS_NS}btnPrimary:hover:not(:disabled){background:var(--dsw-alias-button-info-hover)}
.${CSS_NS}btnPrimary:disabled{opacity:.5;cursor:default}
.${CSS_NS}tblWrap{border:1px solid var(--dsw-alias-border-l1);border-radius:8px;flex:1;min-height:0;max-height:288px;overflow:auto}
.${CSS_NS}tbl{border-collapse:collapse;width:100%;min-width:max-content;table-layout:auto !important;font-size:12px;font-family:Consolas,'Cascadia Code','SF Mono',Menlo,monospace !important}
.${CSS_NS}tbl th{position:sticky;top:0;z-index:1;text-align:left;background:var(--dsw-alias-bg-layer-2);color:var(--dsw-alias-label-secondary);border-bottom:1px solid var(--dsw-alias-border-l1);border-right:1px solid var(--dsw-alias-separator-primary);white-space:nowrap;padding:6px 10px !important;font-weight:600;font-family:Consolas,'Cascadia Code','SF Mono',Menlo,monospace !important}
.${CSS_NS}tbl td{border-bottom:1px solid var(--dsw-alias-separator-primary);border-right:1px solid var(--dsw-alias-separator-primary);padding:5px 10px !important;white-space:nowrap;max-width:380px;overflow:hidden;text-overflow:ellipsis;cursor:copy;font-family:Consolas,'Cascadia Code','SF Mono',Menlo,monospace !important}
.${CSS_NS}tbl tr:hover td{background:var(--dsw-alias-interactive-bg-hover)}
.${CSS_NS}tbl tr[data-sel] td{background:rgba(59,130,246,.13)}
.${CSS_NS}tbl tr[data-sel] td.${CSS_NS}chkCol{box-shadow:inset 3px 0 0 var(--dsw-alias-state-business-primary)}
.${CSS_NS}tbl th.${CSS_NS}chkCol,.${CSS_NS}tbl td.${CSS_NS}chkCol{width:26px;text-align:center;vertical-align:middle;padding:5px 4px;cursor:default}
.${CSS_NS}tbl th.${CSS_NS}chkCol input,.${CSS_NS}tbl td.${CSS_NS}chkCol input{width:15px;height:15px;margin:0;cursor:pointer;accent-color:var(--dsw-alias-state-business-primary);display:inline-block;vertical-align:middle}
.${CSS_NS}tabs{display:flex;gap:6px;flex-wrap:wrap}
.${CSS_NS}tab{color:var(--dsw-alias-label-secondary);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;cursor:pointer;background:var(--dsw-alias-bg-layer-2);padding:3px 10px;font-size:12px}
.${CSS_NS}tab[data-active]{color:var(--dsw-alias-label-primary);border-color:var(--dsw-alias-state-business-primary)}
.${CSS_NS}muted{color:var(--dsw-alias-label-tertiary);font-size:12px}
.${CSS_NS}toast{position:fixed;top:56px;right:16px;z-index:60;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-left:3px solid var(--dsw-alias-state-business-primary);border-radius:8px;padding:9px 14px;min-width:240px;max-width:420px;font-size:12.5px;box-shadow:var(--dsw-shadow-lv3)}
.${CSS_NS}toast[data-kind=ok]{border-left-color:var(--dsw-alias-state-success-primary)}
.${CSS_NS}toast[data-kind=err]{border-left-color:var(--dsw-alias-state-error-primary)}
.${CSS_NS}toast[data-kind=warn]{border-left-color:var(--dsw-alias-state-warn-primary)}
.${CSS_NS}loginWrap{align-items:center;justify-content:center;display:flex;height:100%}
.${CSS_NS}loginCard{background:var(--dsw-alias-bg-layer-1);border:1px solid var(--dsw-alias-border-l2);border-radius:12px;padding:22px;width:330px;flex-direction:column;gap:12px;display:flex}
.${CSS_NS}loginTitle{font-size:15px;font-weight:700;margin:0}
.${CSS_NS}field{flex-direction:column;gap:4px;display:flex}
.${CSS_NS}label{color:var(--dsw-alias-label-secondary);font-size:12px;font-weight:600}
.${CSS_NS}check{align-items:center;gap:6px;display:inline-flex;font-size:13px}
.${CSS_NS}hist{display:flex;gap:10px;font-size:12px;padding:4px 2px;border-radius:5px;cursor:pointer;align-items:baseline}
.${CSS_NS}hist:hover{background:var(--dsw-alias-interactive-bg-hover)}
.${CSS_NS}histTime{color:var(--dsw-alias-label-tertiary);flex:none}
.${CSS_NS}histSql{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11.5px}
.${CSS_NS}spinDot{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-state-warn-primary);animation:${CSS_NS}pulse 1.2s infinite}
@keyframes ${CSS_NS}pulse{0%,100%{opacity:.4}50%{opacity:1}}
.${CSS_NS}scrollList{flex-direction:column;gap:6px;min-height:0;overflow:auto;display:flex}
.${CSS_NS}sqlWrap{position:relative;flex-direction:column;display:flex;min-height:96px;flex:1}
.${CSS_NS}sqlWrap .${CSS_NS}textarea{flex:1;min-height:96px;width:100%}
.${CSS_NS}cmHost{flex:1;min-height:96px;width:100%;border:1px solid var(--dsw-alias-border-l2);border-radius:8px;overflow:hidden}
.${CSS_NS}cmHost:focus-within{border-color:var(--dsw-alias-state-business-primary)}
.${CSS_NS}cmHost .cm-editor{height:100%}
.${CSS_NS}cmHost .cm-scroller{min-height:96px}
.${CSS_NS}complList{position:absolute;top:100%;left:0;z-index:30;min-width:280px;max-width:420px;max-height:236px;overflow:auto;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l2);border-radius:8px;box-shadow:var(--dsw-shadow-lv3);margin-top:2px}
.${CSS_NS}complItem{display:flex;gap:10px;align-items:center;padding:4px 10px;cursor:pointer;font-size:12.5px;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
.${CSS_NS}complItem:hover{background:var(--dsw-alias-interactive-bg-hover)}
.${CSS_NS}complItem[data-active]{background:var(--dsw-alias-interactive-bg-hover)}
.${CSS_NS}complText{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.${CSS_NS}complKind{color:var(--dsw-alias-label-tertiary);font-size:10.5px;flex:none;margin-left:auto;border:1px solid var(--dsw-alias-border-l2);border-radius:999px;padding:0 6px}
.${CSS_NS}tabClose{margin-left:8px;color:var(--dsw-alias-label-tertiary);font-weight:700;padding:0 2px;border-radius:3px}
.${CSS_NS}tabClose:hover{color:var(--dsw-alias-state-error-primary);background:var(--dsw-alias-interactive-bg-hover)}
`;

    // inject stylesheet once
    if (typeof document !== 'undefined' && !document.querySelector(`style[data-plugin-css="${CSS_NS}"]`)) {
      const tag = document.createElement('style');
      tag.dataset.pluginCss = CSS_NS;
      tag.textContent = css;
      document.head.appendChild(tag);
    }

    // ---------- api ----------
    async function apiCall(cmd, body) {
      const opts = body === undefined
        ? {}
        : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
      const res = await fetch(`${API}/${cmd}`, opts);
      const j = await res.json().catch(() => ({ ok: false, error: 'bad json' }));
      return j;
    }

    // ---------- login ----------
    function LoginCard({ host, onOk, error }) {
      const [u, setU] = useState('');
      const [p, setP] = useState('');
      const [h, setH] = useState(host || '');
      const [ldap, setLdap] = useState(false);
      const [remember, setRemember] = useState(true);   // 自动登录（保存密码到本机）
      const [busy, setBusy] = useState(false);
      const [err, setErr] = useState(error || '');

      const submit = async () => {
        if (!u || !p) { setErr('用户名和密码不能为空'); return; }
        setBusy(true); setErr('');
        const r = await apiCall('login', { host: h, user: u, password: p, ldap, remember });
        setBusy(false);
        if (!r.ok) { setErr(r.error || '登录失败'); return; }
        onOk(r.payload);
      };

      return h2('div', { className: `${CSS_NS}loginWrap` },
        h2('div', { className: `${CSS_NS}loginCard` },
          h2('h2', { className: `${CSS_NS}loginTitle` }, '登录 Yearning'),
          h2('div', { className: `${CSS_NS}field` },
            h2('label', { className: `${CSS_NS}label` }, '实例地址'),
            h2('input', { className: `${CSS_NS}input`, value: h, onChange: (e) => setH(e.target.value), placeholder: 'https://yearning.example.com' })),
          h2('div', { className: `${CSS_NS}field` },
            h2('label', { className: `${CSS_NS}label` }, '用户名'),
            h2('input', { className: `${CSS_NS}input`, value: u, onChange: (e) => setU(e.target.value), autoComplete: 'username' })),
          h2('div', { className: `${CSS_NS}field` },
            h2('label', { className: `${CSS_NS}label` }, '密码'),
            h2('input', { className: `${CSS_NS}input`, type: 'password', value: p, autoComplete: 'current-password',
              onChange: (e) => setP(e.target.value), onKeyDown: (e) => { if (e.key === 'Enter') submit(); } })),
          h2('label', { className: `${CSS_NS}check` },
            h2('input', { type: 'checkbox', checked: ldap, onChange: (e) => setLdap(e.target.checked) }), 'LDAP 登录'),
          h2('label', { className: `${CSS_NS}check`, title: '密码保存到本机 ~/.yearning-cred.json（仅本机可读）；登录过期自动续期，退出登录即清除' },
            h2('input', { type: 'checkbox', checked: remember, onChange: (e) => setRemember(e.target.checked) }), '自动登录'),
          h2('button', { className: `${CSS_NS}btnPrimary`, disabled: busy, onClick: submit }, busy ? '登录中…' : '登 录'),
          err ? h2('div', { className: `${CSS_NS}muted`, style: { color: 'var(--dsw-alias-state-error-primary)' } }, err) : null,
        ));
    }

    // ---------- 记忆上次选择（localStorage，按数据源键控） ----------
    const LS_KEY = 'yearning-plugin:ui-state';
    const LS_TTL = 30 * 24 * 3600 * 1000; // 30 天

    function loadUiState() {
      try {
        const raw = localStorage.getItem(LS_KEY);
        if (!raw) return {};
        const j = JSON.parse(raw);
        if (!j || typeof j !== 'object' || Date.now() - (j.ts ?? 0) > LS_TTL) return {};
        return j;
      } catch { return {}; }
    }
    function saveUiState(mutate) {
      try {
        const cur = loadUiState();
        const next = { ...cur, ...mutate, ts: Date.now() };
        localStorage.setItem(LS_KEY, JSON.stringify(next));
        return true;
      } catch { return false; } /* 存储不可用/超限时忽略 */
    }
    // 记住某数据源上次选的库；没有记录时返回 null
    function lastSchemaOf(sourceId) {
      return loadUiState().schemas?.[sourceId] ?? null;
    }
    function rememberSchema(sourceId, schemaName) {
      if (!sourceId || !schemaName) return;
      const st = loadUiState();
      const schemas = { ...(st.schemas ?? {}), [sourceId]: schemaName };
      // 只保留最近 20 个数据源的记录
      const keys = Object.keys(schemas);
      if (keys.length > 20) for (const k of keys.slice(0, keys.length - 20)) delete schemas[k];
      saveUiState({ schemas });
    }
    // 查询历史（跨会话持久，最多 50 条；每条附带限量保存的结果）
    function loadHistory() {
      const h = loadUiState().history;
      return Array.isArray(h) ? h : [];
    }
    // 结果快照限量：每条最多 100 行，整体历史超过 ~1.5MB 时从最旧的开始剥离结果
    const HIST_RESULT_ROWS = 100;
    const HIST_BUDGET = 1536 * 1024;

    function snapshotResult(p) {
      if (!p) return null;
      // 已是快照格式（持久化后再次保存时）——直接原样返回，否则会被抹成 null
      if (p.field && p.data) {
        return { field: p.field, data: p.data, total: p.total ?? p.data.length, truncated: !!p.truncated };
      }
      const r = (p.results ?? [])[0];
      if (!r || !r.field?.length || !r.data?.length) return null;
      return {
        field: r.field,
        data: r.data.slice(0, HIST_RESULT_ROWS),
        total: r.data.length,
        truncated: r.data.length > HIST_RESULT_ROWS,
      };
    }

    function pushHistory(entry) {
      // 带结果保存；localStorage 超限时从最旧的开始剥离结果，逐级降级
      let next = [entry, ...loadHistory()].slice(0, 50);
      if (saveUiState({ history: next })) return;
      for (let i = next.length - 1; i >= 0; i--) {
        if (next[i].result) {
          next = next.map((x, j) => (j === i ? { ...x, result: undefined } : x));
          if (saveUiState({ history: next })) return;
        }
      }
    }
    function clearHistory() {
      saveUiState({ history: [] });
    }

    // ---------- SQL 模板库（localStorage 持久化） ----------
    function loadTemplates() {
      const t = loadUiState().templates;
      return Array.isArray(t) ? t : [];
    }
    function saveTemplate(name, sql) {
      if (!name.trim() || !sql.trim()) return false;
      const next = [{ id: `tpl${Date.now()}${Math.floor(Math.random() * 1000)}`,
        name: name.trim().slice(0, 60), sql }, ...loadTemplates()].slice(0, 50);
      return saveUiState({ templates: next });
    }
    function deleteTemplate(id) {
      saveUiState({ templates: loadTemplates().filter((t) => t.id !== id) });
    }

    // ---------- 查询 tab（多开 + 持久化） ----------
    function loadTabs() {
      const t = loadUiState().tabs;
      if (!Array.isArray(t) || !t.length) return null;
      // 恢复时把存储的结果快照（{field,data,...}）转回查询载荷形状
      // （{results:[...]}），渲染/导出统一走 results 路径
      return t.map((x) => ({
        ...x,
        result: x.result?.field
          ? { results: [{ field: x.result.field, data: x.result.data }], query_time: x.ms, restored: true }
          : (x.result ?? null),
      }));
    }
    function persistTabs(tabs, activeId) {
      // 带结果保存；localStorage 超限时从最旧的开始剥离结果，逐级降级
      const pack = (ts) => ({ tabs: ts, activeTabId: activeId });
      let next = tabs;
      if (saveUiState(pack(next))) return;
      for (let i = 0; i < next.length; i++) {
        if (next[i].result) {
          next = next.map((x, j) => (j === i ? { ...x, result: undefined } : x));
          if (saveUiState(pack(next))) return;
        }
      }
    }

    // ---------- 时间戳格式化（查询结果表格用） ----------
    // 覆盖三种形态：
    // 1) Protobuf 字符串 "Timestamp(seconds=1717159925, nanoseconds=0)"
    // 2) 裸 unix 秒/毫秒数字 —— 仅当列名含时间语义（time/date/at/ts）才转，防止误转订单号
    // 3) "YYYY-MM-DD HH:mm:ss(.fff)" 类字符串 —— 补空格分隔的加 T 可读性（不动原文）
    const TS_NAME_RE = /(time|date|_at$|^at$|^ts$|created|updated|expire|approve)/i;

    function fmtTsName(name) {
      return TS_NAME_RE.test(String(name));
    }

    function tryFormatTs(name, raw) {
      if (raw === null || raw === undefined) return null;
      const s = String(raw).trim();
      // 1) Protobuf Timestamp 字符串
      const m = s.match(/^Timestamp\(seconds=(\d+)(?:,\s*nanoseconds=(\d+))?\)$/i);
      if (m) {
        const ms = Number(m[1]) * 1000 + Math.floor(Number(m[2] ?? 0) / 1e6);
        return { text: new Date(ms).toLocaleString('zh-CN', { hour12: false }), title: s };
      }
      // 2) 裸数字 unix 秒/毫秒 —— 列名语义限定
      if (fmtTsName(name) && /^\d{10,13}$/.test(s)) {
        const n = Number(s);
        const ms = s.length === 13 ? n : n * 1000;
        const d = new Date(ms);
        // 合理性检查：1971~2099 年之间才认为是时间戳
        if (d.getFullYear() > 1971 && d.getFullYear() < 2100) {
          return { text: d.toLocaleString('zh-CN', { hour12: false }), title: s };
        }
        return null;
      }
      return null;
    }

    // 导出单元格取值：与表格渲染保持一致。导出必须走这里，否则
    // `Timestamp(seconds=…)`、unix 秒/毫秒会原样写进 CSV/Excel（界面看着正常、
    // 导出的时间戳却是裸值）。非时间戳列保持原始类型，Excel 里仍是数字/布尔。
    function exportCell(name, raw) {
      const ts = tryFormatTs(name, raw);
      if (ts) return ts.text;
      return raw === null || raw === undefined ? '' : raw;
    }

    // 导出文件名用本地时间（原用 toISOString() 是 UTC，比本地早 8 小时）
    function localStamp() {
      const d = new Date();
      const p = (n) => String(n).padStart(2, '0');
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
        + `-${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
    }

    // ---------- SQL 字面量（复制为 INSERT 用） ----------
    // 与表格显示解耦：INSERT 要的是"数据库里存的值"，不是格式化后的展示值。
    // - NULL → NULL
    // - number → 裸数字（忠实还原）
    // - boolean → 1/0（MySQL 惯例）
    // - Protobuf Timestamp(seconds=…,nanoseconds=…) → FROM_UNIXTIME(秒[.毫秒])
    // - 时间语义列里的裸 unix 秒/毫秒（字符串）→ 保持裸数字，防止误转日期字符串
    // - 其余一律单引号字符串（' 用 '' 转义）
    function sqlLiteral(name, v) {
      if (v === null || v === undefined) return 'NULL';
      if (typeof v === 'number') return Number.isFinite(v) ? String(v) : 'NULL';
      if (typeof v === 'boolean') return v ? '1' : '0';
      const s = String(v);
      const m = s.match(/^Timestamp\(seconds=(\d+)(?:,\s*nanoseconds=(\d+))?\)$/i);
      if (m) {
        const nano = Number(m[2] ?? 0);
        const frac = nano ? String(Math.floor(nano / 1e6)).padStart(3, '0') : '';
        return `FROM_UNIXTIME(${m[1]}${frac ? '.' + frac : ''})`;
      }
      if (fmtTsName(name) && /^\d{10,13}$/.test(s)) return s;
      return `'${s.replace(/'/g, "''")}'`;
    }

    // 标识符（表名/列名）反引号包裹；支持 `db`.`table` 或 db.table 输入。
    function quoteIdent(s) {
      return '`' + String(s).replace(/`/g, '').replace(/\./g, '`.`') + '`';
    }

    // 生成单条/多行 INSERT：field 为列名数组，rows 为数据对象数组。
    function buildInsert(table, field, rows) {
      const cols = field.map((f) => quoteIdent(f));
      const tuples = rows.map((row) => `(${field.map((f) => sqlLiteral(f, row[f])).join(', ')})`);
      return `INSERT INTO ${quoteIdent(table)} (${cols.join(', ')})\nVALUES\n${tuples.join(',\n')};`;
    }

    // 分析 SQL 的目标表 / 是否单表。复制 INSERT 只对「SELECT ... FROM 单表」有意义，
    // JOIN/多表/子查询派生出的结果无法 INSERT 回某一张表，故返回 single=false。
    // 返回 {table: 'db.tbl'|null, single: bool}
    function analyzeSqlTable(sql) {
      if (!sql || !String(sql).trim()) return { table: null, single: false };
      let s = String(sql);
      s = s.replace(/--[^\n\r]*/g, ' ');            // 行注释
      s = s.replace(/\/\*[\s\S]*?\*\//g, ' ');       // 块注释
      s = s.replace(/'(?:[^'\\]|\\.)*'/g, "''");     // 单引号字符串
      s = s.replace(/"(?:[^"\\]|\\.)*"/g, '""');     // 双引号字符串
      const m = s.match(/\bfrom\b([\s\S]*?)(?:\bwhere\b|\bgroup\b|\border\b|\bhaving\b|\blimit\b|\bunion\b|\bfor\b|$)/i);
      if (!m) return { table: null, single: false };
      const from = m[1].trim();
      if (!from) return { table: null, single: false };
      if (/\bjoin\b/i.test(from) || /,/.test(from) || /\(/.test(from)) {
        return { table: null, single: false };
      }
      const tbl = from.split(/\s+/)[0].replace(/[`"']/g, '').replace(/;$/, '');
      if (!tbl || /^dual$/i.test(tbl)) return { table: null, single: false };
      return { table: tbl, single: true };
    }

    // ---------- main panel ----------
    function Workbench() {
      const [state, setState] = useState(() => {
        // 乐观初始：上次的登录态 + 主机，让面板秒开骨架；boot 到位后修正
        const st = loadUiState();
        return st.remember ? { logged_in: true, host: st.host ?? '', user: st.user ?? '' } : null;
      });
      const [audit, setAudit] = useState(null);       // {audit:{status,export}, query_valid}
      const [sources, setSources] = useState(null);
      const [sel, setSel] = useState(null);           // selected source
      const [schemas, setSchemas] = useState([]);
      const [schema, setSchema] = useState('');
      const [tables, setTables] = useState([]);       // 当前库的表名列表（null=加载中）
      // ---- 多查询 tab：每个 tab 独立 sql/schema/结果，localStorage 持久化 ----
      const [tabs, setTabs] = useState(() => loadTabs()
        || [{ id: `t${Date.now()}`, sql: '', schema: '', result: null, resultIdx: 0, busy: false }]);
      const [activeId, setActiveId] = useState(() => loadUiState().activeTabId ?? null);
      const activeTab = tabs.find((t) => t.id === activeId) ?? tabs[0];
      const [poll, setPoll] = useState(false);
      const [applyText, setApplyText] = useState('');
      const [exportChk, setExportChk] = useState(false);
      const [history, setHistory] = useState(loadHistory);  // localStorage 持久化的查询历史
      const [templates, setTemplates] = useState(loadTemplates);  // SQL 模板库
      const [tplName, setTplName] = useState('');              // 存模板的名称输入
      const [toast, setToast] = useState(null);
      // ---- 复制为 INSERT：勾选的结果行（当前结果集的行号集合）+ 目标表名 ----
      const [selRows, setSelRows] = useState(() => new Set());
      const [insertTable, setInsertTable] = useState(() => loadUiState().insertTable || '');
      const pollRef = useRef(null);
      const toastTimer = useRef(null);
      const tabsSaveTimer = useRef(null);

      const updateTab = (id, patch) => setTabs((old) => old.map((t) => (t.id === id ? { ...t, ...patch } : t)));

      const newTab = () => {
        const t = { id: `t${Date.now()}${Math.floor(Math.random() * 1000)}`,
          sql: '', schema: schema || '', result: null, resultIdx: 0, busy: false };
        setTabs((old) => [...old, t]);
        setActiveId(t.id);
      };

      const switchTab = (t) => {
        setActiveId(t.id);
        // 恢复该 tab 记住的库（并联动表名列表）
        if (t.schema && t.schema !== schema) {
          setSchema(t.schema);
          setTables([]);
          loadTables(sel?.source_id, t.schema);
        }
      };

      const closeTab = (id) => {
        // 最后一个 tab：重置为空白而不是删除
        if (tabs.length <= 1) {
          updateTab(tabs[0].id, { sql: '', result: null, resultIdx: 0, busy: false });
          return;
        }
        const idx = tabs.findIndex((t) => t.id === id);
        const next = tabs.filter((t) => t.id !== id);
        setTabs(next);
        if (id === activeTab.id) {
          const nt = next[Math.min(idx, next.length - 1)];
          setActiveId(nt.id);
          if (nt.schema && nt.schema !== schema) {
            setSchema(nt.schema);
            setTables([]);
            loadTables(sel?.source_id, nt.schema);
          }
        }
      };

      // ---------- SQL 工单（DDL/DMML 变更工单，独立数据源/库/SQL，与查询区并行） ----------
      const ORDER_STATUS = { 1: '已执行', 2: '待审核', 3: '已驳回', 4: '审核通过', 5: '已完成', 6: '已撤销' };
      const [orderKind, setOrderKind] = useState(1);      // 1=DML 0=DDL
      const [orderText, setOrderText] = useState('');
      const [orderSql, setOrderSql] = useState(() => loadUiState().orderSql ?? '');  // 工单独立 SQL（localStorage）
      const [orderSel, setOrderSel] = useState(null);       // 工单区独立选中的数据源
      const [orderSchemas, setOrderSchemas] = useState([]);
      const [orderSchema, setOrderSchema] = useState('');
      const [orders, setOrders] = useState(null);          // 我的 SQL 工单列表（null=未加载）
      const [ordersBusy, setOrdersBusy] = useState(false);
      // 预检结果（两步提交流）：null=未预检；{unavailable, items, ts}
      // items 为空且非 unavailable = 通过；有 level=2 = 有错误（禁止提交）
      const [auditResult, setAuditResult] = useState(null);
      const [changeSources, setChangeSources] = useState(null);  // DDL/DML 可用数据源（不受查询工单过滤）
      const [orderZoneOpen, setOrderZoneOpen] = useState(() => loadUiState().orderZoneOpen !== false);  // 工单区折叠态

      const loadChangeSources = async () => {
        const r = await apiCall('change_sources', {});
        if (r.ok) setChangeSources(r.payload?.data ?? []);
        else setChangeSources([]);
      };

      // 打开工单区时懒加载变更数据源
      useEffect(() => {
        if (orderZoneOpen && changeSources === null) loadChangeSources();
      }, [orderZoneOpen]);

      useEffect(() => {
        saveUiState({ orderZoneOpen });
      }, [orderZoneOpen]);

      const selectOrderSource = async (s, refresh = false) => {
        setOrderSel(s);
        setOrderSchemas([]);
        setOrderSchema('');
        setAuditResult(null);   // 换源/换库后旧预检结果失效
        const r = await apiCall('schemas', { source_id: s.source_id, refresh });
        if (r.ok) {
          const list = r.payload?.data ?? [];
          setOrderSchemas(list);
          if (list.length) {
            const pick = lastSchemaOf(s.source_id);
            const use = list.includes(pick) ? pick : list[0];
            setOrderSchema(use);
            rememberSchema(s.source_id, use);
          }
        } else notify(r.error || '库列表加载失败', 'err');
      };

      const refreshOrders = async () => {
        setOrdersBusy(true);
        const r = await apiCall('sql_orders', { page: 1, page_size: 20 });
        setOrdersBusy(false);
        if (r.ok) setOrders(r.payload?.data ?? []);
        else notify(r.error || '工单列表加载失败', 'err');
      };

      const doSqlTest = async () => {
        if (!orderSel || !orderSchema || !orderSql.trim()) { notify('需在工单区选数据源/库并填 SQL', 'warn'); return; }
        setOrdersBusy(true);
        const r = await apiCall('sql_test', {
          source_id: orderSel.source_id, data_base: orderSchema, sql: orderSql, kind: orderKind,
        });
        setOrdersBusy(false);
        if (!r.ok) {
          // 预检接口不可用：也进入"可提交"态，但提示不可用
          setAuditResult({ unavailable: true, detail: r.error || '预检失败', items: [] });
          return;
        }
        const items = r.payload?.data ?? [];
        setAuditResult({ unavailable: false, items, ts: Date.now() });
      };

      const doSqlPost = async () => {
        // 必须先预检且无错误级才能提交（按钮只在此态出现，这里再兜底校验）
        if (!orderSel || !orderSchema || !orderSql.trim()) { notify('需在工单区选数据源/库并填 SQL', 'warn'); return; }
        if (!auditResult || (!auditResult.unavailable && auditResult.items?.some((x) => x.level === 2))) {
          notify('请先预检并通过', 'warn'); return;
        }
        setOrdersBusy(true);
        const r = await apiCall('sql_post', {
          source_id: orderSel.source_id, data_base: orderSchema, table: '', sql: orderSql,
          type: orderKind, text: orderText, backup: orderKind === 1, delay: 'none',
        });
        setOrdersBusy(false);
        if (!r.ok) { notify(r.error || '工单提交失败', 'err', 6000); return; }
        notify(r.payload?.message || '工单已提交', 'ok', 5000);
        setOrderText('');
        setAuditResult(null);   // 提交后清预检结果（SQL 已变）
        refreshOrders();
      };

      const doSqlUndo = async (workId) => {
        const r = await apiCall('sql_undo', { work_id: workId });
        if (r.ok) { notify(r.payload?.message || '工单已撤销', 'ok'); refreshOrders(); }
        else notify(r.error || '撤单失败', 'err', 6000);
      };

      // 工单 SQL 独立编辑（localStorage 持久化，与查询 tab 互不干扰）
      useEffect(() => {
        saveUiState({ orderSql });
        setAuditResult(null);   // SQL/类型变化后旧预检结果失效
      }, [orderSql, orderKind]);

      const notify = useCallback((msg, kind = 'info', ms = 3500) => {
        const text = msg === null || msg === undefined || String(msg).trim() === ''
          ? '操作完成' : String(msg);
        setToast({ msg: text, kind });
        if (toastTimer.current) clearTimeout(toastTimer.current);
        toastTimer.current = setTimeout(() => setToast(null), ms);
      }, []);

      const refreshStatus = useCallback(async () => {
        const r = await apiCall('status');
        if (r.ok) setAudit(r.payload);
        return r;
      }, []);

      const refreshSources = useCallback(async () => {
        const r = await apiCall('sources');
        if (r.ok) {
          const list = r.payload?.data ?? [];
          setSources(list);
          // 已登录且已有有效工单时，数据源列表会被后端过滤为工单绑定的那个 —— 自动选中它
          if (list.length === 1) {
            setSel(list[0]);
            const sid = list[0].source_id;
            const rr = await apiCall('schemas', { source_id: sid });
            if (rr.ok) {
              const dbs = rr.payload?.data ?? [];
              setSchemas(dbs);
              if (dbs.length) {
                // 记住上次选的库（在列表里才用，否则回落第一个）
                const pick = lastSchemaOf(sid);
                const use = dbs.includes(pick) ? pick : dbs[0];
                setSchema(use);
                rememberSchema(sid, use);
                loadTables(sid, use);
              }
            }
          }
        } else {
          setSources([]);
          notify(r.error || '数据源加载失败', 'err');
        }
      }, [notify]);

      const bootstrap = useCallback(async () => {
        // boot 一次合并：state+status+sources+自动选中源的库表
        // （工单区展开时顺带预取 change_sources，命中缓存秒回）（单 Python 进程）
        const r = await apiCall('boot', {
          last_schemas: loadUiState().schemas ?? {},
          order_zone_open: loadUiState().orderZoneOpen !== false,
        });
        if (!r.ok || !r.payload) {
          setState({ logged_in: false });
          notify(r.error || '加载失败', 'err');
          return;
        }
        const p = r.payload;
        setState({
          logged_in: !!p.logged_in, host: p.host, user: p.user,
          real_name: p.real_name, synced: true,
        });
        // 乐观渲染的记忆锚点（下次打开面板秒出骨架）
        saveUiState(p.logged_in
          ? { remember: true, host: p.host, user: p.user }
          : { remember: false });
        if (!p.logged_in) return;
        if (p.audit) setAudit({ audit: p.audit, query_valid: p.query_valid });
        const list = p.sources ?? [];
        setSources(list);
        // boot 预取的变更数据源直接填入（免工单区再发请求）
        if (p.change_sources) setChangeSources(p.change_sources);
        const auto = p.auto;
        if (auto && list.length === 1) {
          setSel(list[0]);
          if (auto.schemas?.length) {
            setSchemas(auto.schemas);
            if (auto.schema) {
              const use = lastSchemaOf(auto.source_id);
              const finalSchema = auto.schemas.includes(use) ? use : auto.schema;
              setSchema(finalSchema);
              rememberSchema(auto.source_id, finalSchema);
              if (auto.tables?.length) setTables(auto.tables);
              else loadTables(auto.source_id, finalSchema);
            }
          }
        } else if (list.length === 0) {
          setSources([]);
        }
      }, []);

      useEffect(() => { bootstrap(); return () => { if (pollRef.current) clearInterval(pollRef.current); }; }, [bootstrap]);

      // 全局 schema 变化时同步进当前 tab（覆盖 boot 自动选中/手动切库/历史恢复所有路径）
      useEffect(() => {
        setTabs((old) => old.map((t) => (t.id === activeTab.id && t.schema !== schema
          ? { ...t, schema } : t)));
      }, [schema, activeTab.id]);

      // tab 状态防抖持久化（含结果快照限量）
      useEffect(() => {
        if (tabsSaveTimer.current) clearTimeout(tabsSaveTimer.current);
        tabsSaveTimer.current = setTimeout(() => {
          persistTabs(tabs.map((t) => ({
            id: t.id, sql: t.sql, schema: t.schema,
            result: t.result ? snapshotResult(t.result) : null,
          })), activeTab.id);
        }, 800);
        return () => { if (tabsSaveTimer.current) clearTimeout(tabsSaveTimer.current); };
      }, [tabs, activeTab.id]);

      // 切换 tab / 结果集 / 重新查询时清空勾选，避免把旧结果集的行号带到新结果集
      useEffect(() => { setSelRows(new Set()); }, [activeTab.id, activeTab.resultIdx, activeTab.result]);
      // 目标表名记住，下次打开面板还在
      useEffect(() => { saveUiState({ insertTable }); }, [insertTable]);
      // 复制 INSERT：从当前结果对应的 SQL 自动识别目标表（仅单表查询才有，多表清空）
      useEffect(() => {
        const info = analyzeSqlTable(activeTab.resultSql || '');
        setInsertTable(info.single ? info.table : '');
      }, [activeTab.id, activeTab.resultSql]);

      const stopPoll = () => {
        if (pollRef.current) { clearInterval(pollRef.current); pollRef.current = null; }
        setPoll(false);
      };

      const startPoll = () => {
        if (pollRef.current) { stopPoll(); return; }
        setPoll(true);
        const tick = async () => {
          const r = await refreshStatus();
          if (r.ok && r.payload?.query_valid === false) {
            stopPoll();
            notify('工单已批准，可以查询了！', 'ok', 5000);
            // 数据源列表会被后端过滤为工单绑定的那个 —— 刷新以触发自动选中
            refreshSources();
          }
        };
        pollRef.current = setInterval(tick, 5000);
        tick();
      };

      const selectSource = async (s, refresh = false) => {
        setSel(s);
        setSchemas([]);
        setSchema('');
        setTables([]);
        const r = await apiCall('schemas', { source_id: s.source_id, refresh });
        if (r.ok) {
          const list = r.payload?.data ?? [];
          setSchemas(list);
          if (list.length) {
            // 记住上次选的库（在列表里才用，否则回落第一个）
            const pick = lastSchemaOf(s.source_id);
            const use = list.includes(pick) ? pick : list[0];
            setSchema(use);
            rememberSchema(s.source_id, use);
            loadTables(s.source_id, use, refresh);
          }
          if (refresh) notify('库列表已刷新', 'ok', 2000);
        } else notify(r.error || '库列表加载失败', 'err');
      };

      const loadTables = async (sourceId, schemaName, refresh = false) => {
        if (!sourceId || !schemaName) return;
        setTables(null); // null = 加载中
        const r = await apiCall('tables', { source_id: sourceId, schema: schemaName, refresh });
        if (r.ok) {
          setTables(r.payload?.data ?? []);
          if (refresh) notify('表名列表已刷新', 'ok', 2000);
        } else {
          setTables([]);
          notify(r.error || '表名列表加载失败', 'err');
        }
      };

      const doApply = async () => {
        if (!sel) { notify('请先选择数据源', 'warn'); return; }
        const r = await apiCall('apply', { source_id: sel.source_id, text: applyText, export: exportChk });
        if (r.ok) {
          notify(r.payload?.message || r.payload || '工单已提交', 'ok');
          const p = r.payload ?? {};
          // apply 响应内附最新状态，免二次查询
          if (p.audit) setAudit({ audit: p.audit, query_valid: p.query_valid });
          if (p.query_valid !== false && p.audit?.status) {
            if (!pollRef.current) startPoll();
          }
        } else notify(r.error || '提交工单失败', 'err', 6000);
      };

      const doEnd = async () => {
        const r = await apiCall('end', {});
        if (r.ok) {
          notify(r.payload?.message || r.payload || '工单已结束', 'ok');
          refreshStatus();
          // 工单结束后数据源列表恢复全量 —— 刷新让左侧回到自由选择状态
          refreshSources();
          // 清空当前选择（恢复到“选择数据源后加载库…”的初始状态）
          setSel(null);
          setSchemas([]);
          setSchema('');
          setTables([]);
        } else notify(r.error || '结束工单失败', 'err', 6000);
      };

      const doQuery = async () => {
        const t = activeTab;
        if (!sel) { notify('请先选择数据源', 'warn'); return; }
        if (!schema) { notify('请选择库', 'warn'); return; }
        if (!t.sql.trim()) { notify('SQL 不能为空', 'warn'); return; }
        updateTab(t.id, { busy: true });
        const r = await apiCall('query', { source_id: sel.source_id, schema, sql: t.sql });
        if (!r.ok) {
          updateTab(t.id, { busy: false });
          notify(r.error, 'err', 6000);
          return;
        }
        const p = r.payload;
        if (p.error) { updateTab(t.id, { busy: false }); notify(`查询失败: ${p.error}`, 'err', 6000); return; }
        if (p.status) { updateTab(t.id, { busy: false }); notify('查询工单已失效，请重新提交工单', 'warn', 6000); refreshStatus(); return; }
        updateTab(t.id, { result: p, resultIdx: 0, busy: false, resultSql: t.sql });
        if (p.auto_limit) notify('裸 SELECT 未写 LIMIT，已自动补 LIMIT 1000', 'warn', 3500);
        const entry = {
          ts: new Date().toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }),
          sql: t.sql.slice(0, 160), full: t.sql, schema,
          source_id: sel?.source_id,
          rows: (p.results ?? []).reduce((a, x) => a + (x.data?.length ?? 0), 0), ms: p.query_time,
          result: snapshotResult(p),
        };
        setHistory((old) => [entry, ...old].slice(0, 50));
        pushHistory(entry);
        refreshStatus();
      };

      const exportCsv = () => {
        const r = activeTab?.result?.results?.[activeTab.resultIdx ?? 0];
        if (!r || !r.data?.length) { notify('当前无结果可导出', 'warn'); return; }
        const esc = (v) => {
          if (v === null || v === undefined) return '';
          const s = String(v);
          return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const lines = [r.field.map(esc).join(',')];
        for (const row of r.data) lines.push(r.field.map((f) => esc(exportCell(f, row[f]))).join(','));
        const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `yearning_${localStamp()}.csv`;
        a.click();
        URL.revokeObjectURL(a.href);
      };

      const copyMarkdown = async () => {
        const r = activeTab?.result?.results?.[activeTab.resultIdx ?? 0];
        if (!r || !r.data?.length) { notify('当前无结果可复制', 'warn'); return; }
        const cell = (v) => {
          const s = v === null || v === undefined ? '' : String(v);
          return s.replace(/\|/g, '\\|').replace(/\r?\n/g, '<br>');
        };
        const parts = [
          `| ${r.field.map(cell).join(' | ')} |`,
          `| ${r.field.map(() => '---').join(' | ')} |`,
        ];
        for (const row of r.data) parts.push(`| ${r.field.map((f) => cell(row[f])).join(' | ')} |`);
        const text = parts.join('\n');
        try {
          await navigator.clipboard.writeText(text);
          notify(`Markdown 表格已复制（${r.data.length} 行），可直接粘贴`, 'ok', 3000);
        } catch {
          notify('剪贴板不可用', 'err');
        }
      };

      // ---------- 复制为 INSERT（单选/多选结果行） ----------
      const MAX_TBL_ROWS = 500;   // 与渲染上限一致，勾选/全选只作用于可见行

      const toggleRow = (ri) => setSelRows((old) => {
        const n = new Set(old);
        if (n.has(ri)) n.delete(ri); else n.add(ri);
        return n;
      });

      const toggleAll = (visibleCount) => setSelRows((old) => {
        // 全部可见行已选 → 清空；否则全选可见行
        if (old.size === visibleCount && [...old].every((i) => i < visibleCount)) return new Set();
        return new Set(Array.from({ length: visibleCount }, (_, i) => i));
      });

      const copyInsert = async () => {
        const r = activeTab?.result?.results?.[activeTab.resultIdx ?? 0];
        if (!r || !r.data?.length) { notify('当前无结果可复制', 'warn'); return; }
        const info = analyzeSqlTable(activeTab?.resultSql || '');
        if (!info.single) { notify('仅单表查询（SELECT ... FROM 单表）可复制为 INSERT', 'warn'); return; }
        const table = (insertTable || info.table || '').trim();
        if (!table) { notify('未能识别目标表', 'warn'); return; }
        const visible = (r.data ?? []).slice(0, MAX_TBL_ROWS);
        // 有勾选 → 用勾选行（按行号升序）；没勾选 → 复制全部可见行
        const rows = selRows.size
          ? [...selRows].sort((a, b) => a - b).map((i) => visible[i]).filter(Boolean)
          : visible;
        if (!rows.length) { notify('无可复制的行', 'warn'); return; }
        const sql = buildInsert(table, r.field, rows);
        try {
          await navigator.clipboard.writeText(sql);
          notify(`INSERT 已复制（${rows.length} 行 → ${table}）`, 'ok', 3500);
        } catch {
          notify('剪贴板不可用', 'err');
        }
      };

      const exportXlsx = async () => {
        const r = activeTab?.result?.results?.[activeTab.resultIdx ?? 0];
        if (!r || !r.data?.length) { notify('当前无结果可导出', 'warn'); return; }
        // 与表格渲染保持一致：时间戳列转本地可读时间，再交给 bridge 写 Excel
        const data = r.data.map((row) => {
          const o = {};
          for (const f of r.field) o[f] = exportCell(f, row[f]);
          return o;
        });
        const res = await apiCall('xlsx', { field: r.field, data });
        if (!res.ok) { notify(res.error || 'xlsx 导出失败', 'err', 6000); return; }
        const path = res.payload?.file ?? '';
        try {
          const dl = await fetch(`/api/yearning/download?file=${encodeURIComponent(path)}`);
          if (!dl.ok) throw new Error('download failed');
          const blob = await dl.blob();
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = `yearning_${localStamp()}.xlsx`;
          a.click();
          URL.revokeObjectURL(a.href);
          notify('xlsx 已导出（含全部行）', 'ok', 3000);
        } catch {
          notify(`已生成: ${path}（浏览器下载失败，可手动打开）`, 'warn', 8000);
        }
      };

      const doSaveTpl = () => {
        if (!activeTab.sql.trim()) { notify('当前 tab 无 SQL', 'warn'); return; }
        if (!tplName.trim()) { notify('请填模板名', 'warn'); return; }
        if (saveTemplate(tplName, activeTab.sql)) {
          setTemplates(loadTemplates());
          setTplName('');
          notify('模板已保存', 'ok', 2000);
        } else notify('保存失败', 'err');
      };

      const doUseTpl = (tpl) => {
        updateTab(activeTab.id, { sql: tpl.sql });
        notify(`已插入模板: ${tpl.name}`, 'ok', 2000);
      };

      if (state === null) {
        return h2('div', { className: `${CSS_NS}panel` },
          h2('div', { className: `${CSS_NS}muted` }, '加载中…'));
      }
      if (!state.logged_in) {
        return h2(LoginCard, { host: state.host, onOk: () => { saveUiState({ remember: false }); bootstrap(); }, key: 'login' });
      }

      const orderBadge = audit === null ? h2('span', { className: `${CSS_NS}badge` }, '…')
        : audit.query_valid
          ? (audit.audit?.status
            ? h2('span', { className: `${CSS_NS}badge`, 'data-kind': 'warn' }, '无有效工单 · 需申请')
            : h2('span', { className: `${CSS_NS}badge`, 'data-kind': 'ok' }, '无需工单'))
          : h2('span', { className: `${CSS_NS}badge`, 'data-kind': 'ok' }, '已批准 · 可查询');

      const qres = activeTab?.result;                 // 当前 tab 的查询结果 payload
      const results = qres?.results ?? [];
      const cur = results[activeTab?.resultIdx ?? 0];
      // 复制 INSERT：从结果对应的 SQL 判断目标表 / 是否单表
      const insertInfo = analyzeSqlTable(activeTab?.resultSql || '');
      const canInsert = insertInfo.single && !!(cur && cur.data && cur.data.length);

      return h2('div', { className: `${CSS_NS}view` },
        h2('div', { className: `${CSS_NS}panel` },
          h2('div', { className: `${CSS_NS}head` },
            h2('span', { className: `${CSS_NS}title` }, 'Yearning 查询工作台'),
            h2('span', { className: `${CSS_NS}meta` }, `${state.user}${state.real_name ? ' · ' + state.real_name : ''} @ ${state.host}`),
            h2('button', { className: `${CSS_NS}btn`, onClick: async () => {
              await apiCall('logout');
              saveUiState({ remember: false });
              bootstrap();
            } }, '退出登录')),
          h2('div', { className: `${CSS_NS}row` },
            h2('span', { className: `${CSS_NS}muted` }, '查询审核:'),
            audit?.audit?.status ? h2('span', { className: `${CSS_NS}badge`, 'data-kind': 'warn' }, '开 · 查询需工单')
              : h2('span', { className: `${CSS_NS}badge`, 'data-kind': 'ok' }, '关 · 直接可查'),
            h2('span', { className: `${CSS_NS}muted` }, '当前工单:'), orderBadge,
            poll ? h2('span', { className: `${CSS_NS}row`, style: { gap: '6px' } },
              h2('span', { className: `${CSS_NS}spinDot` }), h2('span', { className: `${CSS_NS}muted` }, '等待批准…')) : null),
          h2('div', { className: `${CSS_NS}body` },
            // ========== 上区：查询（数据源 + 查询工单 + 多 tab 查询） ==========
            h2('div', { className: `${CSS_NS}zone`, style: orderZoneOpen ? { flex: '1' } : { flex: '1' } },
              h2('div', { className: `${CSS_NS}zoneTag` }, '查询区'),
            // left: sources + order
            h2('div', { className: `${CSS_NS}left` },
              h2('span', { className: `${CSS_NS}muted` }, '数据源'),
              h2('div', { className: `${CSS_NS}scrollList` },
                (sources ?? []).map((s) => h2('div', {
                  key: s.source_id, className: `${CSS_NS}card`,
                  'data-active': sel?.source_id === s.source_id ? '' : undefined,
                  onClick: () => selectSource(s),
                },
                  h2('div', { className: `${CSS_NS}cardName` }, s.source),
                  h2('div', { className: `${CSS_NS}cardSub` }, `${s.id_c ?? s.idc ?? ''} · ${s.source_id}`))),
                sources !== null && sources.length === 0 ? h2('span', { className: `${CSS_NS}muted` }, '无可用数据源') : null,
                sources === null ? h2('span', { className: `${CSS_NS}muted` }, '加载中…') : null),
              h2('div', { className: `${CSS_NS}box` },
                h2('span', { className: `${CSS_NS}muted` }, '查询工单'),
                h2('input', { className: `${CSS_NS}input`, placeholder: '工单说明（选填）', value: applyText, onChange: (e) => setApplyText(e.target.value) }),
                h2('label', { className: `${CSS_NS}check` },
                  h2('input', { type: 'checkbox', checked: exportChk, onChange: (e) => setExportChk(e.target.checked) }), '申请导出'),
                h2('button', { className: `${CSS_NS}btnPrimary`, onClick: doApply, disabled: !sel }, '提交查询工单'),
                h2('div', { className: `${CSS_NS}row` },
                  h2('span', { className: `${CSS_NS}muted`, style: { flex: '1' } }, poll ? '轮询等待批准中…' : '提交后自动等待批准'),
                  h2('button', { className: `${CSS_NS}btn`, onClick: doEnd }, '结束工单')))),
            // right: query + results
            h2('div', { className: `${CSS_NS}right` },
              h2('div', { className: `${CSS_NS}rightMain` },
              h2('div', { className: `${CSS_NS}box` },
                // ---- 查询 tab 栏 ----
                h2('div', { className: `${CSS_NS}tabs`, style: { flexWrap: 'wrap', gap: '4px' } },
                  tabs.map((t, i) => h2('span', {
                    key: t.id, className: `${CSS_NS}tab`,
                    'data-active': t.id === activeTab.id ? '' : undefined,
                    title: t.sql || `查询 ${i + 1}`,
                    onClick: () => switchTab(t),
                  },
                    (t.sql ? t.sql.replace(/\s+/g, ' ').slice(0, 16) : `查询 ${i + 1}`),
                    h2('span', {
                      className: `${CSS_NS}tabClose`, title: '关闭此 tab',
                      onClick: (e) => { e.stopPropagation(); closeTab(t.id); },
                    }, '×'))),
                  h2('span', {
                    className: `${CSS_NS}tab`, title: '新查询 tab', onClick: newTab,
                  }, '+')),
                h2('div', { className: `${CSS_NS}row` },
                  h2('select', { className: `${CSS_NS}select`, style: { width: '200px' }, value: schema,
                    onChange: (e) => {
                      const v = e.target.value;
                      setSchema(v); setTables([]);
                      rememberSchema(sel?.source_id, v);
                      loadTables(sel?.source_id, v);
                    } },
                    schemas.map((d) => h2('option', { key: d, value: d }, d))),
                  sel ? h2('span', { className: `${CSS_NS}muted` }, `${sel.source} · ${sel.source_id}`) : null),
                h2('div', { className: `${CSS_NS}row` },
                  h2('select', { className: `${CSS_NS}select`, style: { width: '200px' },
                    value: '', disabled: !tables || tables.length === 0,
                    onChange: (e) => {
                      if (!e.target.value) return;
                      const nv = activeTab.sql ? `${activeTab.sql} ${e.target.value}` : e.target.value;
                      updateTab(activeTab.id, { sql: nv });
                    } },
                    tables === null ? [h2('option', { key: 'loading', value: '' }, '表名加载中…')]
                      : tables.length ? [h2('option', { key: 'hint', value: '' }, `插入表名（${tables.length} 张表）`),
                          ...tables.map((t) => h2('option', { key: t, value: t }, t))]
                      : [h2('option', { key: 'none', value: '' }, '（无表名）')]),
                  h2('button', { className: `${CSS_NS}btn`,
                    onClick: () => { if (sel) { loadTables(sel.source_id, schema, true); selectSource(sel, true); } } },
                    '刷新缓存')),
                h2(SqlEditor, {
                  value: activeTab.sql,
                  onChange: (v) => updateTab(activeTab.id, { sql: v }),
                  onRun: doQuery,
                  tables: tables || [], schemas,
                  sourceId: sel?.source_id, schemaName: schema,
                }),
                h2('div', { className: `${CSS_NS}row` },
                  h2('button', { className: `${CSS_NS}btnPrimary`, disabled: activeTab.busy || !sel, onClick: doQuery }, activeTab.busy ? '查询中…' : '▶ 执行查询'),
                  h2('span', { className: `${CSS_NS}muted` }, 'Ctrl+Enter 执行'))),
              results.length ? h2('div', { className: `${CSS_NS}box` },
                h2('div', { className: `${CSS_NS}tabs` },
                  results.map((r, i) => h2('span', {
                    key: i, className: `${CSS_NS}tab`, 'data-active': i === (activeTab.resultIdx ?? 0) ? '' : undefined,
                    onClick: () => updateTab(activeTab.id, { resultIdx: i }),
                  }, `结果 ${i + 1}（${r.data?.length ?? 0} 行）`))),
                h2('div', { className: `${CSS_NS}tblWrap` },
                  h2('table', { className: `${CSS_NS}tbl` },
                    h2('thead', null, h2('tr', null,
                      h2('th', { className: `${CSS_NS}chkCol` },
                        h2('input', {
                          type: 'checkbox',
                          checked: selRows.size > 0
                            && selRows.size === Math.min(cur.data?.length ?? 0, MAX_TBL_ROWS),
                          onChange: () => toggleAll(Math.min(cur.data?.length ?? 0, MAX_TBL_ROWS)),
                          title: '全选/取消全选',
                        })),
                      cur.field.map((f) => h2('th', { key: f }, f))))),
                    h2('tbody', null,
                      (cur.data ?? []).slice(0, MAX_TBL_ROWS).map((row, ri) => h2('tr', {
                        key: ri, 'data-sel': selRows.has(ri) ? '' : undefined,
                      },
                        h2('td', { className: `${CSS_NS}chkCol` },
                          h2('input', {
                            type: 'checkbox', checked: selRows.has(ri),
                            onChange: () => toggleRow(ri),
                            title: '勾选此行，复制为 INSERT',
                          })),
                        cur.field.map((f) => {
                          const ts = tryFormatTs(f, row[f]);
                          return h2('td', {
                            key: f, title: ts ? ts.title : String(row[f] ?? 'NULL'),
                            onClick: (e) => {
                              const v = e.currentTarget.textContent ?? '';
                              if (navigator.clipboard) navigator.clipboard.writeText(v);
                            },
                          }, ts ? ts.text : String(row[f] ?? 'NULL'));
                        }))),
                      (cur.data?.length ?? 0) > MAX_TBL_ROWS ? h2('tr', null, h2('td', {
                        colSpan: cur.field.length + 1, className: `${CSS_NS}muted`,
                      }, `仅显示前 ${MAX_TBL_ROWS} 行（共 ${cur.data.length} 行，导出含全部）`)) : null)),
                h2('div', { className: `${CSS_NS}row` },
                  h2('span', { className: `${CSS_NS}muted` }, `耗时 ${qres?.query_time ?? '-'} ms`),
                  h2('input', {
                    className: `${CSS_NS}input`, style: { width: '120px', padding: '4px 8px', fontSize: '12px' },
                    placeholder: insertInfo.single ? '表名（自动识别）' : '非单表，不支持',
                    value: insertTable, disabled: !insertInfo.single,
                    onChange: (e) => setInsertTable(e.target.value),
                    title: insertInfo.single ? `目标表：${insertInfo.table}（自动从 SQL 识别，可改）`
                      : '仅单表查询（SELECT ... FROM 单表）可复制为 INSERT',
                  }),
                  h2('button', {
                    className: `${CSS_NS}btn`, onClick: copyInsert, disabled: !canInsert,
                    title: !insertInfo.single ? '仅单表查询可复制为 INSERT'
                      : (!canInsert ? '当前无结果' : (selRows.size ? `复制勾选的 ${selRows.size} 行为 INSERT` : '复制全部行为 INSERT')),
                  }, '复制 INSERT'),
                  h2('button', { className: `${CSS_NS}btn`, onClick: exportCsv }, 'CSV'),
                  h2('button', { className: `${CSS_NS}btn`, onClick: exportXlsx }, 'Excel'),
                  h2('button', { className: `${CSS_NS}btn`, onClick: copyMarkdown }, '复制 Markdown'))) : null,
              // SQL 模板库
              templates.length || activeTab.sql ? h2('div', { className: `${CSS_NS}box` },
                h2('div', { className: `${CSS_NS}row` },
                  h2('span', { className: `${CSS_NS}muted`, style: { flex: '1' } }, 'SQL 模板'),
                  h2('input', { className: `${CSS_NS}input`, style: { width: '110px' },
                    placeholder: '模板名', value: tplName, onChange: (e) => setTplName(e.target.value) }),
                  h2('button', { className: `${CSS_NS}btn`, onClick: doSaveTpl }, '存为模板')),
                templates.length ? templates.map((tpl) => h2('div', { key: tpl.id, className: `${CSS_NS}hist`,
                  title: tpl.sql, onClick: () => doUseTpl(tpl) },
                  h2('span', { className: `${CSS_NS}histSql` }, tpl.name),
                  h2('span', {
                    className: `${CSS_NS}tabClose`, title: '删除模板',
                    onClick: (e) => { e.stopPropagation(); deleteTemplate(tpl.id); setTemplates(loadTemplates()); },
                  }, '×'))) : h2('span', { className: `${CSS_NS}muted` }, '（无模板）')) : null),
              history.length ? h2('div', { className: `${CSS_NS}box`, style: { flex: 'none', minHeight: 132, maxHeight: 200, overflow: 'hidden' } },
                h2('div', { className: `${CSS_NS}row`, style: { flex: 'none' } },
                  h2('span', { className: `${CSS_NS}muted` }, '查询历史'),
                  h2('button', { className: `${CSS_NS}btn`, onClick: () => {
                    setHistory([]); clearHistory(); notify('历史已清空', 'ok', 2000);
                  } }, '清空')),
                h2('div', { className: `${CSS_NS}scrollList`, style: { minHeight: 0 } },
                  history.map((hh, i) => h2('div', {
                    key: i, className: `${CSS_NS}hist`, title: hh.full,
                    onClick: () => {
                      updateTab(activeTab.id, { sql: hh.full });
                      if (hh.schema && schemas.includes(hh.schema)) setSchema(hh.schema);
                    },
                  },
                  h2('span', { className: `${CSS_NS}histTime` }, hh.ts),
                  h2('span', { className: `${CSS_NS}histSql` }, hh.sql),
                  hh.result ? h2('button', {
                    className: `${CSS_NS}btn`, style: { flex: 'none', fontSize: '11px', padding: '1px 8px' },
                    title: '在结果面板查看保存的结果',
                    onClick: (e) => {
                      e.stopPropagation();
                      updateTab(activeTab.id, {
                        result: { results: [{ field: hh.result.field, data: hh.result.data }], query_time: hh.ms },
                        resultIdx: 0,
                      });
                      if (hh.result.truncated) notify(`结果仅保存了前 ${hh.result.data.length} 行（共 ${hh.result.total} 行）`, 'warn', 4000);
                    },
                  }, '结果') : null,
                  h2('span', { className: `${CSS_NS}muted` }, `${hh.rows}行/${hh.ms}ms`))))) : null))),
            // ========== 下区：SQL 工单（可折叠，独立数据源/库，DDL/DML 全量变更源；默认与查询区各半） ==========
            h2('div', { className: `${CSS_NS}box`, style: orderZoneOpen ? { flex: '1', minHeight: 0, overflow: 'auto' } : { flex: 'none' } },
              h2('div', { className: `${CSS_NS}row`, style: { cursor: 'pointer' },
                onClick: () => setOrderZoneOpen(!orderZoneOpen) },
                h2('span', { className: `${CSS_NS}muted`, style: { fontWeight: 700 } },
                  `${orderZoneOpen ? '▾' : '▸'} SQL 工单（DDL/DML 变更）`),
                h2('span', { className: `${CSS_NS}muted`, style: { flex: '1', fontSize: '11px' } },
                  orderZoneOpen ? '独立数据源/库，与查询区互不影响' : (orders?.length ? `${orders.length} 个工单在案` : '点击展开')),
                orderZoneOpen ? h2('button', { className: `${CSS_NS}btn`, onClick: (e) => { e.stopPropagation(); refreshOrders(); }, disabled: ordersBusy }, ordersBusy ? '…' : '刷新工单') : null),
              orderZoneOpen ? h2('div', { className: `${CSS_NS}zone`, style: { border: 'none', padding: 0, flex: '1', minHeight: 0 } },
                h2('div', { className: `${CSS_NS}left`, style: { width: '230px', flex: 'none' } },
                  h2('span', { className: `${CSS_NS}muted`, style: { flex: 'none' } }, '数据源（DDL/DML 权限全量）'),
                  h2('div', { className: `${CSS_NS}scrollList`, style: { flex: '1', minHeight: 0 } },
                    (changeSources ?? []).map((s) => h2('div', {
                      key: s.source_id, className: `${CSS_NS}card`,
                      'data-active': orderSel?.source_id === s.source_id ? '' : undefined,
                      onClick: () => selectOrderSource(s),
                    },
                      h2('div', { className: `${CSS_NS}cardName` }, s.source),
                      h2('div', { className: `${CSS_NS}cardSub` }, `${s.id_c ?? s.idc ?? ''} · ${s.source_id}`))),
                    changeSources !== null && changeSources.length === 0 ? h2('span', { className: `${CSS_NS}muted` }, '无可用数据源') : null,
                    changeSources === null ? h2('span', { className: `${CSS_NS}muted` }, '加载中…') : null)),
                h2('div', { className: `${CSS_NS}right` },
                  h2('div', { className: `${CSS_NS}row` },
                    h2('label', { className: `${CSS_NS}check` },
                      h2('input', { type: 'radio', checked: orderKind === 1, onChange: () => setOrderKind(1) }), 'DML'),
                    h2('label', { className: `${CSS_NS}check` },
                      h2('input', { type: 'radio', checked: orderKind === 0, onChange: () => setOrderKind(0) }), 'DDL'),
                    h2('select', { className: `${CSS_NS}select`, style: { width: '180px', marginLeft: 'auto' },
                      value: orderSchema, disabled: !orderSchemas.length,
                      onChange: (e) => { setOrderSchema(e.target.value); rememberSchema(orderSel?.source_id, e.target.value); } },
                      orderSchemas.length ? orderSchemas.map((d) => h2('option', { key: d, value: d }, d))
                        : [h2('option', { key: 'none', value: '' }, '选数据源后加载库')]),
                    orderSel ? null : h2('span', { className: `${CSS_NS}muted`, style: { fontSize: '11px' } }, '先选数据源')),
                  h2('textarea', {
                    className: `${CSS_NS}textarea`, value: orderSql, spellCheck: false,
                    placeholder: '变更 SQL（DDL/DML，独立于查询区；自动保存）',
                    style: { minHeight: '72px', flex: '1' },
                    onChange: (e) => setOrderSql(e.target.value),
                  }),
                  h2('input', { className: `${CSS_NS}input`, placeholder: '工单说明（展示给审核人）', value: orderText, onChange: (e) => setOrderText(e.target.value) }),
                  h2('div', { className: `${CSS_NS}row` },
                    h2('button', { className: `${CSS_NS}btn`, onClick: doSqlTest, disabled: ordersBusy || !orderSel }, ordersBusy ? '预检中…' : '① 预检'),
                    // 提交按钮只在预检完成且无错误级时出现（两步流）
                    (auditResult && (auditResult.unavailable || !(auditResult.items ?? []).some((x) => x.level === 2)))
                      ? h2('button', { className: `${CSS_NS}btnPrimary`, onClick: doSqlPost, disabled: ordersBusy || !orderSel }, '② 提交 SQL 工单')
                      : null),
                  // 预检结果明细（面板内展示，替代 toast）
                  auditResult ? h2('div', { className: `${CSS_NS}scrollList`, style: { gap: '3px' } },
                    auditResult.unavailable
                      ? h2('span', { className: `${CSS_NS}muted`, style: { fontSize: '12px' } },
                          `预检接口不可用（${(auditResult.detail ?? '').slice(0, 60)}），可直接提交（审核人仍会人工审核）`)
                      : ((auditResult.items ?? []).length === 0
                        ? h2('span', { className: `${CSS_NS}badge`, 'data-kind': 'ok' }, '预检通过：无告警，可以提交')
                        : [
                            ...(auditResult.items ?? []).slice(0, 8).map((x, i) => h2('div', {
                              key: i, className: `${CSS_NS}hist`, title: x.text ?? '',
                            },
                              h2('span', { className: `${CSS_NS}badge`, 'data-kind': x.level === 2 ? 'err' : 'warn' },
                                x.level === 2 ? '错误' : '警告'),
                              h2('span', { className: `${CSS_NS}histSql` },
                                `${x.table_name ?? ''} · ${(x.text ?? '').slice(0, 60)}`))),
                            (auditResult.items ?? []).length > 8 ? h2('span', { className: `${CSS_NS}muted` },
                              `… 共 ${auditResult.items.length} 项（${auditResult.items.filter((x) => x.level === 2).length} 错误 / ${auditResult.items.filter((x) => x.level !== 2).length} 警告）`) : null,
                            (auditResult.items ?? []).some((x) => x.level === 2)
                              ? h2('span', { className: `${CSS_NS}badge`, 'data-kind': 'err' }, '存在错误级问题，修正 SQL 后重新预检')
                              : h2('span', { className: `${CSS_NS}badge`, 'data-kind': 'warn' }, '仅警告，可以提交（审核人可见）'),
                          ])) : null,
                  // 我的 SQL 工单列表（紧凑行）
                  orders !== null && orders.length ? h2('div', { className: `${CSS_NS}scrollList`, style: { maxHeight: '78px' } },
                    orders.map((o) => h2('div', { key: o.work_id, className: `${CSS_NS}hist`,
                      title: `${o.data_base ?? ''}${o.table ? '.' + o.table : ''}\n${o.work_id}` },
                      h2('span', { className: `${CSS_NS}histTime` }, (o.date ?? '').slice(5, 16)),
                      h2('span', { className: `${CSS_NS}histSql` },
                        `${o.type === 1 ? 'DML' : 'DDL'} · ${o.data_base ?? ''} · ${o.text ?? ''}`),
                      h2('span', { className: `${CSS_NS}muted` }, ORDER_STATUS[o.status] ?? o.status),
                      o.status === 2 ? h2('button', {
                        className: `${CSS_NS}btn`, style: { flex: 'none', fontSize: '11px', padding: '1px 8px' },
                        onClick: () => doSqlUndo(o.work_id),
                      }, '撤单') : null))) : null)) : null)),
        toast ? h2('div', { className: `${CSS_NS}toast`, 'data-kind': toast.kind }, toast.msg) : null);
    }

    // jsx-runtime-free createElement alias
    function h2(type, props, ...children) {
      // 函数组件必须经 React.createElement（hooks 正常工作；直接调用会触发 React #310）
      return React.createElement(type, props ?? {}, ...children);
    }

    // ---------- SQL 自动补全编辑器 ----------
    const SQL_KEYWORDS = [
      'SELECT', 'FROM', 'WHERE', 'GROUP BY', 'ORDER BY', 'LIMIT', 'JOIN',
      'LEFT JOIN', 'RIGHT JOIN', 'INNER JOIN', 'ON', 'AS', 'DISTINCT',
      'AND', 'OR', 'NOT', 'NULL', 'LIKE', 'IN', 'IS', 'DESC', 'ASC',
      'HAVING', 'UNION', 'COUNT(*)', 'SUM(', 'AVG(', 'MIN(', 'MAX(',
      'SHOW TABLES', 'SHOW DATABASES',
    ];

    function FallbackSqlEditor({ value, onChange, onRun, tables, schemas, sourceId, schemaName }) {
      const [compl, setCompl] = useState(null);   // {list, idx, start}
      const [colCache, setColCache] = useState({}); // table(小写) -> 列名[]
      const taRef = useRef(null);

      const close = () => setCompl(null);

      const applyItem = (item) => {
        const el = taRef.current;
        if (!el || !compl) return;
        const pos = el.selectionStart;
        const next = value.slice(0, compl.start) + item.text + value.slice(pos);
        onChange(next);
        const caret = compl.start + item.text.length;
        requestAnimationFrame(() => {
          el.focus();
          el.setSelectionRange(caret, caret);
        });
        close();
      };

      // 输入变化后计算补全（用最新输入值，不依赖闭包 value）
      const updateCompletions = async (text, pos) => {
        const before = text.slice(0, pos);
        const mDot = before.match(/([A-Za-z_][A-Za-z0-9_]*)\.([A-Za-z_][A-Za-z0-9_]*)$/);
        if (mDot) {
          // 表.列 模式：该表列名（懒加载 + 内存缓存）
          const tLower = mDot[1].toLowerCase();
          let cols = colCache[tLower];
          if (!cols && sourceId && schemaName) {
            const t = (tables || []).find((x) => x.toLowerCase() === tLower);
            if (t) {
              const r = await apiCall('fields', { source_id: sourceId, schema: schemaName, table: t });
              if (r.ok) {
                cols = r.payload?.data ?? [];
                setColCache((old) => ({ ...old, [tLower]: cols }));
              }
            }
          }
          if (!cols || !cols.length) { close(); return; }
          const w = mDot[2].toLowerCase();
          const list = cols.filter((c) => c.toLowerCase().startsWith(w) && c.toLowerCase() !== w)
            .slice(0, 12).map((c) => ({ text: c, kind: '列' }));
          if (!list.length) { close(); return; }
          setCompl({ list, idx: 0, start: pos - mDot[2].length });
          return;
        }
        const mWord = before.match(/([A-Za-z_][A-Za-z0-9_]*)$/);
        if (mWord && mWord[1].length >= 1) {
          const w = mWord[1].toLowerCase();
          const pool = [];
          for (const s of schemas || []) pool.push({ text: s, kind: '库' });
          for (const t of tables || []) pool.push({ text: t, kind: '表' });
          for (const k of SQL_KEYWORDS) pool.push({ text: k, kind: '关键字' });
          const list = pool.filter((x) => x.text.toLowerCase().startsWith(w) && x.text.length > mWord[1].length)
            .slice(0, 12);
          if (!list.length) { close(); return; }
          setCompl({ list, idx: 0, start: pos - mWord[1].length });
          return;
        }
        close();
      };

      const handleChange = (e) => {
        onChange(e.target.value);
        updateCompletions(e.target.value, e.target.selectionStart);
      };

      const handleKeyDown = (e) => {
        if (compl && compl.list.length) {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setCompl((o) => ({ ...o, idx: (o.idx + 1) % o.list.length }));
            return;
          }
          if (e.key === 'ArrowUp') {
            e.preventDefault();
            setCompl((o) => ({ ...o, idx: (o.idx - 1 + o.list.length) % o.list.length }));
            return;
          }
          if (e.key === 'Tab' || (e.key === 'Enter' && !e.ctrlKey && !e.metaKey)) {
            e.preventDefault();
            applyItem(compl.list[compl.idx]);
            return;
          }
          if (e.key === 'Escape') { e.preventDefault(); close(); return; }
        }
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          onRun();
        }
      };

      return h2('div', { className: `${CSS_NS}sqlWrap` },
        h2('textarea', {
          ref: taRef, className: `${CSS_NS}textarea`,
          value, spellCheck: false,
          placeholder: 'SELECT …（输入表名/列名自动补全，Ctrl+Enter 执行）',
          onChange: handleChange,
          onKeyDown: handleKeyDown,
          onBlur: () => setTimeout(() => close(), 150),
        }),
        compl ? h2('div', { className: `${CSS_NS}complList` },
          compl.list.map((it, i) => h2('div', {
            key: it.text, className: `${CSS_NS}complItem`,
            'data-active': i === compl.idx ? '' : undefined,
            onMouseDown: (e) => { e.preventDefault(); applyItem(it); },
          },
            h2('span', { className: `${CSS_NS}complText` }, it.text),
            h2('span', { className: `${CSS_NS}complKind` }, it.kind)))) : null);
    }

    function SqlEditor({ value, onChange, onRun, tables, schemas, sourceId, schemaName }) {
      const hostRef = useRef(null);
      const viewRef = useRef(null);
      const onChangeRef = useRef(onChange);
      const onRunRef = useRef(onRun);
      const metaRef = useRef({ tables, schemas, sourceId, schemaName });
      const colCacheRef = useRef({});
      const inFlightRef = useRef({});
      const [failed, setFailed] = useState(false);
      onChangeRef.current = onChange;
      onRunRef.current = onRun;
      metaRef.current = { tables, schemas, sourceId, schemaName };

      useEffect(() => {
        if (!hostRef.current) return undefined;
        // 同步构造候选：任何情况下都立即返回关键字/库/表；列数据缺失不阻塞。
        const makeOptions = (columns, before) => buildSqlCompletionItems({
          before,
          schemas: metaRef.current.schemas || [],
          tables: metaRef.current.tables || [],
          columns,
          keywords: SQL_KEYWORDS,
          functions: ['COUNT(', 'SUM(', 'AVG(', 'MIN(', 'MAX(', 'NOW('],
        }).map((x) => ({ label: x.label, detail: x.detail, type: x.type, boost: x.boost }));

        const sqlCompletions = (context) => {
          const before = context.state.doc.sliceString(0, context.pos);
          const meta = metaRef.current;
          const info = analyzeSqlContext(before);
          const lookups = planFieldLookups(before, meta.tables || []);
          const need = lookups.filter(({ table }) => {
            const key = String(table).toLowerCase();
            return !(key in colCacheRef.current) && !(key in inFlightRef.current);
          });
          const columns = {};
          for (const { alias, table } of lookups) {
            const cols = colCacheRef.current[String(table).toLowerCase()];
            if (cols && cols.length) columns[alias] = cols;
          }
          // 只对列上下文、且尚未缓存的别名表发起懒加载；去重 + 2s 超时。
          if (need.length && meta.sourceId && meta.schemaName) {
            for (const { table } of need) {
              const key = String(table).toLowerCase();
              const call = apiCall('fields', { source_id: meta.sourceId, schema: meta.schemaName, table });
              const bounded = Promise.race([
                call,
                new Promise((_, reject) => setTimeout(() => reject(new Error('fields timeout')), 2000)),
              ]);
              const task = bounded.then((r) => {
                const cols = r?.ok ? (r.payload?.data ?? []) : [];
                colCacheRef.current[key] = cols;
                delete inFlightRef.current[key];
                if (cols.length) startCompletion(context.view);
              }).catch(() => {
                colCacheRef.current[key] = [];
                delete inFlightRef.current[key];
              });
              inFlightRef.current[key] = task;
            }
          }
          return {
            from: Math.max(0, context.pos - (info.word ? info.word.length : 0)),
            options: makeOptions(columns, before),
            validFor: /^[\w$.]*$/,
          };
        };
        const theme = EditorView.theme({
          '&': { height: '100%', fontSize: '13px', backgroundColor: 'var(--dsw-alias-bg-layer-1, #ffffff)', color: 'var(--dsw-alias-label-primary, #222222)' },
          '.cm-scroller': { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', overflow: 'auto' },
          '.cm-content': { caretColor: 'var(--dsw-alias-state-business-primary, #1677ff)', padding: '6px 0' },
          '.cm-gutters': { backgroundColor: 'var(--dsw-alias-bg-layer-2, #f5f5f5)', color: 'var(--dsw-alias-label-tertiary, #888888)', borderRight: '1px solid var(--dsw-alias-border-l1, #e5e5e5)' },
          '.cm-activeLine': { backgroundColor: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.08))' },
          '.cm-activeLineGutter': { backgroundColor: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.08))' },
          '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'var(--dsw-alias-interactive-bg-hover, rgba(127,127,127,.18))' },
        }, { dark: false });
        const highlight = HighlightStyle.define([
          { tag: tags.keyword, color: 'var(--dsw-alias-state-business-primary, #1677ff)', fontWeight: '600' },
          { tag: tags.string, color: 'var(--dsw-alias-state-success-primary, #2a9d4b)' },
          { tag: tags.number, color: 'var(--dsw-alias-state-warn-primary, #c77c12)' },
          { tag: tags.comment, color: 'var(--dsw-alias-label-tertiary, #888888)', fontStyle: 'italic' },
          { tag: tags.function(tags.variableName), color: 'var(--dsw-alias-state-business-primary, #1677ff)' },
          { tag: tags.operator, color: 'var(--dsw-alias-label-secondary, #555555)' },
        ]);
        let view;
        try {
          view = new EditorView({
            state: EditorState.create({
              doc: value || '',
              extensions: [
                lineNumbers(),
                highlightActiveLineGutter(),
                history(),
                drawSelection(),
                highlightActiveLine(),
                bracketMatching(),
                closeBrackets(),
                autocompletion({ override: [sqlCompletions], activateOnTyping: true }),
                keymap.of([
                  ...closeBracketsKeymap,
                  ...completionKeymap,
                  ...defaultKeymap,
                  ...historyKeymap,
                  indentWithTab,
                  { key: 'Mod-Enter', run: () => { onRunRef.current(); return true; } },
                ]),
                sql({ dialect: MySQL }),
                syntaxHighlighting(highlight),
                theme,
                EditorView.updateListener.of((update) => {
                  if (update.docChanged) onChangeRef.current(update.state.doc.toString());
                }),
              ],
            }),
            parent: hostRef.current,
          });
          viewRef.current = view;
        } catch (err) {
          console.warn('[yearning-plugin] CodeMirror init failed, using fallback editor:', err);
          setFailed(true);
        }
        return () => {
          if (view) view.destroy();
          viewRef.current = null;
        };
      }, []);

      useEffect(() => {
        const view = viewRef.current;
        if (!view) return;
        const current = view.state.doc.toString();
        if (current !== (value || '')) {
          view.dispatch({ changes: { from: 0, to: current.length, insert: value || '' } });
        }
      }, [value]);

      return h('div', { className: `${CSS_NS}sqlWrap` },
        failed
          ? h(FallbackSqlEditor, { value, onChange, onRun, tables, schemas, sourceId, schemaName })
          : h('div', { ref: hostRef, className: `${CSS_NS}cmHost` }));
    }

    // ---------- panel icon ----------
    function PanelIcon({ size }) {
      return React.createElement('svg', {
        'data-dsh-panel-entry': 'yearning',
        viewBox: '0 0 16 16', width: size, height: size,
        fill: 'none', stroke: 'currentColor', strokeWidth: '1.5',
        strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': 'true',
      },
        React.createElement('ellipse', { cx: 8, cy: 3.5, rx: 5.5, ry: 2 }),
        React.createElement('path', { d: 'M2.5 3.5v4c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2v-4' }),
        React.createElement('path', { d: 'M2.5 7.5v4c0 1.1 2.46 2 5.5 2s5.5-.9 5.5-2v-4' }));
    }

    // ---------- page ----------
    function PanelPage() {
      return React.createElement('div', {
        className: `${CSS_NS}view`,
        'data-dsh-plugin': 'yearning',
        style: { height: '100%' },
      }, React.createElement(Workbench));
    }

    const inject = ['slots', 'locale', 'layout'];

    function apply(ctx) {
      const disposers = [];
      try {
        disposers.push(ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'yearning',
          order: 50,
          label: () => 'Yearning 查询',
        }, PanelIcon)));
        disposers.push(ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'yearning',
        }, PanelPage)));
      } catch (error) {
        console.warn('[yearning-plugin] panel registration failed:', error);
      }
      ctx.effect(() => () => {
        for (const dispose of disposers.splice(0)) dispose();
      }, 'yearning: ui mounts');
    }


export { apply, inject };
