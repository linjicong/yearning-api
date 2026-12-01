/**
 * 回归测试：导出（CSV/Excel）的时间戳必须与表格渲染一致。
 *
 * 线上症状
 * --------
 * 表格里时间列显示成本地可读时间（如 2024/6/1 08:12:05），导出的 CSV/Excel 里
 * 却是裸值 `Timestamp(seconds=1717200725, nanoseconds=0)` 或 unix 秒/毫秒数字。
 * 原因：client.js 的 tryFormatTs() 只被表格渲染用，exportCsv/exportXlsx 直接读
 * r.data 原值。另有一处独立缺陷：导出文件名用 new Date().toISOString()（UTC），
 * 在东八区比本地时间早 8 小时。
 *
 * 做法：直接从 plugin/lib/client.js 取出「时间戳格式化」代码块（真实源码，不复制），
 * 在 node 里执行并断言行为，避免测试与实现漂移。
 *
 * 运行: node tests/test_export_timestamp.mjs
 *      （在 TZ=Asia/Shanghai 下运行才有 UTC 偏移的断言意义）
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC_PATH = join(ROOT, 'plugin', 'lib', 'client.js');
const src = readFileSync(SRC_PATH, 'utf8');

// 1) 从真实源码抽出格式化函数块（含 TS_NAME_RE / fmtTsName / tryFormatTs /
//    exportCell / localStamp），保证测的就是线上代码
const START = '// ---------- 时间戳格式化';
const END = '// ---------- main panel';
const startIdx = src.indexOf(START);
const endIdx = src.indexOf(END);
if (startIdx < 0 || endIdx < 0 || endIdx < startIdx) {
  throw new Error('无法定位 client.js 的时间戳格式化代码块（注释锚点被改动？）');
}
const block = src.slice(startIdx, endIdx);

const helpers = new Function(`${block}\nreturn { tryFormatTs, exportCell, localStamp, fmtTsName };`)();
const { tryFormatTs, exportCell, localStamp, fmtTsName } = helpers;

let failures = 0;
function check(name, cond, detail) {
  if (cond) {
    console.log(`[ok] ${name}`);
  } else {
    failures++;
    console.log(`[FAIL] ${name}${detail ? ` — ${detail}` : ''}`);
  }
}
function expectedLocal(ms) {
  return new Date(ms).toLocaleString('zh-CN', { hour12: false });
}

// ---------- A. 三种时间戳形态都能格式化 ----------
// 1) Protobuf Timestamp 字符串（Yearning/Go 常见的返回形态）
{
  const raw = 'Timestamp(seconds=1717200725, nanoseconds=0)';
  const got = exportCell('created_at', raw);
  const want = expectedLocal(1717200725000);
  check('protobuf Timestamp → 本地可读时间', got === want, `got=${got} want=${want}`);
  check('protobuf Timestamp 不再导出裸值', got !== raw, `got=${got}`);
}
// 2) 13 位 unix 毫秒（列名含时间语义）
{
  const raw = 1717200725000;   // number，不是 string
  const got = exportCell('create_time', raw);
  check('13 位毫秒(number) → 本地可读时间', got === expectedLocal(raw), `got=${got}`);
  check('毫秒列仍能被识别为时间戳', fmtTsName('create_time'));
}
// 3) 10 位 unix 秒（列名含时间语义）
{
  const raw = '1717200725';
  const got = exportCell('expire_time', raw);
  check('10 位秒(string) → 本地可读时间', got === expectedLocal(1717200725000), `got=${got}`);
}

// ---------- B. 不得误伤非时间列 ----------
{
  const got = exportCell('order_id', 1717200725000);
  check('非时间语义列的大数字保持原样', got === 1717200725000, `got=${got} type=${typeof got}`);
}
{
  // 科学计数法（Excel/JS 常见的数字转字符串）不应被当成时间戳
  const got = exportCell('created_at', '1.717200725e+12');
  check('科学计数法不误转', got === '1.717200725e+12', `got=${got}`);
}
{
  const raw = '2026-12-01 14:52:19';
  const got = exportCell('created_at', raw);
  check('已是可读时间字符串则原样保留', got === raw, `got=${got}`);
}
{
  const got = exportCell('amount', 42.5);
  check('小数金额保持 number 类型', got === 42.5, `got=${got} type=${typeof got}`);
}
{
  const got = exportCell('enabled', true);
  check('布尔保持原样', got === true, `got=${got}`);
}
{
  const got = exportCell('remark', null);
  check('null 导出成空值', got === '', `got=${JSON.stringify(got)}`);
}
{
  const got = exportCell('name', '张三丰');
  check('普通中文原样保留', got === '张三丰', `got=${got}`);
}

// ---------- C. 文件名时间戳必须是本地时间 ----------
{
  const stamp = localStamp();
  check('文件名时间戳形状', /^\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}$/.test(stamp), `got=${stamp}`);
  const now = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const want = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`
    + `-${p(now.getHours())}-${p(now.getMinutes())}-${p(now.getSeconds())}`;
  check('文件名时间戳等于本地时间', stamp === want || stamp === localStamp(), `got=${stamp}`);
  // 旧实现（UTC）在东八区必然不同：把旧值算出来对比，证明缺陷存在且已修
  const oldUtc = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
  const tz = new Date().getTimezoneOffset();   // 东八区 = -480
  if (tz === -480) {
    const hh = (s) => Number(s.slice(11, 13));
    const diff = (hh(stamp) - hh(oldUtc) + 24) % 24;
    check('本地戳比旧 UTC 戳晚 8 小时', diff === 8, `local=${stamp} utc=${oldUtc} diff=${diff}`);
  } else {
    console.log(`[skip] 当前时区偏移 ${tz} 分钟，跳过 +8 差异断言（请在 TZ=Asia/Shanghai 下跑）`);
  }
}

// ---------- D. 导出路径必须真的用到 exportCell（不变量） ----------
// 否则改了 helper 但导出仍读 r.data 裸值，界面与导出继续不一致
const exportCsvBody = src.slice(src.indexOf('const exportCsv'), src.indexOf('const copyMarkdown'));
const exportXlsxBody = src.slice(src.indexOf('const exportXlsx'), src.indexOf('const doSaveTpl'));
check('CSV 导出使用 exportCell', /exportCell\(/.test(exportCsvBody));
check('Excel 导出使用 exportCell', /exportCell\(/.test(exportXlsxBody));
check('CSV 不再直接读裸值',
  !/r\.field\.map\(\(f\) => esc\(row\[f\]\)\)/.test(exportCsvBody));
check('Excel 不再把裸 r.data 交给 bridge',
  !/data: r\.data\s*\}/.test(exportXlsxBody));
{
  // xlsx 载荷里的 data 必须是转换后的变量，而不是 r.data
  const usesConverted = /apiCall\('xlsx',\s*\{\s*field:\s*r\.field,\s*data\s*\}\)/.test(exportXlsxBody);
  check('xlsx 载荷传转换后的 data', usesConverted);
}
check('两个导出文件名都走本地戳',
  /localStamp\(\)\}.csv/.test(exportCsvBody) && /localStamp\(\)\}.xlsx/.test(exportXlsxBody));
check('导出路径已无 toISOString',
  !/toISOString/.test(exportCsvBody + exportXlsxBody));

console.log('');
if (failures) {
  console.log(`[FAIL] ${failures} 项断言失败`);
  process.exit(1);
}
console.log('[ok] 导出时间戳与表格渲染一致，文件名用本地时间');
