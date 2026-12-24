import 'dotenv/config'
import { prisma } from '@/lib/prisma'
async function main() {
  const codes = await prisma.report.findMany({
    where: { analyzed: 1, publishDate: { not: null } },
    distinct: ['stockCode'],
    select: { stockCode: true },
  })
  console.log('covered stocks:', codes.length)
  console.log(codes.slice(0, 30).map((c) => c.stockCode).join(','))
}
main().then(() => process.exit(0)).catch((e) => { console.error(e); process.exit(1) })
