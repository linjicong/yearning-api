# 实施计划：Yearning 查询工作台 Web 界面

设计文档：docs/design-2026-11-27-web-ui.md（已确认）

## 任务 1：webapp.py — Flask 服务

- `webapp.py` 单文件：Flask 应用 + 全部 `/api/*` 路由 + 内联单页 HTML（`/`）
- 进程内持有 `YearningClient`；token 与 CLI 共享 `~/.yearning-cli.json`
- 登录时接受 host 覆盖（默认 `https://yearning.example.com`）
- 端口 7860，`--port` 可改；`--host` 默认 127.0.0.1
- 无 token 状态下所有 `/api/*`（除 login/state/logout）返回 401 JSON

## 任务 2：前端单页（内联在 webapp.py 里，零外链）

- 顶栏：标题 + 登录态（用户名/真实姓名）+ 实例地址显示 + 退出
- 未登录：中央登录卡（用户名/密码/LDAP 勾选 + 实例地址输入，默认 https://yearning.example.com）
- 已登录主界面：
  - 状态条：查询审核开关 + 当前工单状态徽章（待审核/已批准/无/已过期）
  - 左栏：数据源卡片列表（source + id_c + source_id），点击选中
  - 右上：schema 下拉（选中数据源后加载 `schemas`）+ SQL textarea + [执行查询] [格式化?不做]
  - 提交工单按钮 + 工单说明输入 + 导出勾选；轮询等待批准（5s 间隔，可停止）
  - 结果区：多结果集 tab、表格渲染、耗时显示、[导出 CSV]、复制单元格
  - 查询历史（会话内，前端内存）：时间 + SQL 摘要 + 耗时，点击回填
- 错误提示：统一 toast/横幅（code!=1200、401、连接失败区分文案）

## 任务 3：端到端验证

- 启动 mock 服务端（8899）+ webapp（7860，默认地址指 mock）
- 浏览器实测：登录 → 数据源 → 提工单 → mock approve → 轮询检测 → 执行查询 → 结果表格 → 导出 CSV → 结束工单
- 无效路径：未登录调用、错误 SQL、无工单直查（连接被拒的文案处理）
- 真实实例留用户验证（无账号）

## 任务 4：收尾

- README 增补「Web 界面」章节（启动方式、截图说明、默认地址）
- 清理调试残留

## 验收标准

1. `python webapp.py` 启动后浏览器完成全流程（mock 下）
2. token 与 CLI 互通（CLI 登录后 Web 免登录，反之亦然）
3. 结果可导出 CSV 且 Excel 可打开
4. 401/错误路径有明确中文提示
