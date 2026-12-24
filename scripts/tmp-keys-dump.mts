import 'dotenv/config'
import { prisma } from '../lib/prisma.ts'

// 全量提取各 JSON 列出现过的键 (近 8 期样本), 用于科目映射表
const cols: { table: string; col: string }[] = [
  { table: 'stmt_income', col: 'revenue' },
  { table: 'stmt_income', col: 'financial_special' },
  { table: 'stmt_income', col: 'investment_income' },
  { table: 'stmt_income', col: 'profit' },
  { table: 'stmt_income', col: 'eps_and_comprehensive' },
  { table: 'stmt_balance', col: 'current_assets' },
  { table: 'stmt_balance', col: 'noncurrent_assets' },
  { table: 'stmt_balance', col: 'financial_assets' },
  { table: 'stmt_balance', col: 'current_liabilities' },
  { table: 'stmt_balance', col: 'noncurrent_liabilities' },
  { table: 'stmt_balance', col: 'financial_liabilities' },
  { table: 'stmt_balance', col: 'equity' },
  { table: 'stmt_balance', col: 'totals' },
  { table: 'stmt_cashflow', col: 'operating' },
  { table: 'stmt_cashflow', col: 'indirect_adjust' },
  { table: 'stmt_cashflow', col: 'investing' },
  { table: 'stmt_cashflow', col: 'financing' },
  { table: 'stmt_cashflow', col: 'cash_position' },
]

for (const { table, col } of cols) {
  const rows = await prisma.$queryRawUnsafe<{ j: unknown }[]>(
    `SELECT JSON_KEYS(\`${col}\`) j FROM \`${table}\` WHERE \`${col}\` IS NOT NULL AND JSON_LENGTH(\`${col}\`) > 0 ORDER BY stat_date DESC LIMIT 400`,
  )
  const keys = new Set<string>()
  for (const r of rows) for (const k of r.j as string[]) keys.add(k)
  console.log(`\n## ${table}.${col} (${keys.size} 键)`)
  console.log([...keys].sort().join('\n'))
}
await prisma.$disconnect()
