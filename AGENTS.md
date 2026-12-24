<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## 项目规则（所有编码 agent 的唯一规则真源）

**项目**：量化投研系统 quant-pilot-next — Next.js 16 / OpenSaaS Stack / Prisma 7，直连生产阿里云 RDS MySQL `stockdb`；仅本地 `pnpm dev` 开发，尚无生产部署。

**两条数据面**
- 认证：走 OpenSaaS context（`context.db.*`）。
- 行情/研报/财务/估值：走 `lib/prisma.ts` 生成的 Prisma client（旧表由 `prisma/legacy-models.ts` 手写 1:1 映射）。只在服务端、通过 session 校验后调用。
- 生成类型/context 在 `.opensaas/`，由 `pnpm generate` 产出；改 `opensaas.config.ts` 后重跑。

**红线（硬性）**
1. 旧行情/研报/财报/估值表一律只读，列与索引一个都不能动。改 `prisma/legacy-models.ts` 前后按 `prisma/legacy/schema.sql` 核对；`pnpm db:push` 输出不得出现 drop / data loss。
2. 业务表由兄弟项目写入：本仓库不改表结构、不做数据迁移。`binwh.stockdb-bridge` 写行情/估值/指标/财报；`binwh.report-crawler` 写 `reports`/`reports_forecast`/`tasks`。
3. 凭证只放 `.env`，永不进 git / 日志 / 文档。
4. 不用 `any`，不做类型强转；价格/数量是 Decimal、成交量是 BigInt，不在计算层转 number。
5. 估值展示读 Python 落库的 `valuation_latest` / `valuation_curve_monthly`；`lib/valuation.ts` 是旧 TS 引擎（待下线，见 `docs/session.md`、`docs/fin-data-caliber.md`），不要再扩展它。

**改完后必跑（gate）**

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File scripts\gate.ps1
```

**文档指针**
- `docs/README.md` — 文档索引与阅读顺序
- `docs/session.md` — 会话进度；每次会话结束前更新
- `docs/database-design.md` — 表结构真源说明
- `docs/fin-data-caliber.md` — 财务口径（含估值口径）
- `docs/deployment.md` — 部署（当前态 + 生产规划）
- `..\binwh.stockdb-bridge\docs\data-contract.md` — 三仓共享 `stockdb` 数据契约（表所有权/口径/写入例外；仅本机开发环境有效，生产单仓克隆无此文件）

