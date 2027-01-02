// Read a separate, operator-reviewed reference. Never evaluate a test as code.
import { readFile } from 'node:fs/promises'
import { locatorContract } from '../packages/shared/web-checks.ts'
import { probeTemplate } from '../apps/server/checkout/web-checks.ts'

async function main() {
  const [reference, path, ...pairs] = process.argv.slice(2)
  if (!reference || !path || !pairs.length || pairs.length % 2)
    throw new Error(
      '用法 node --import tsx scripts/web-probe.mjs 已审核用例 目标相对路径 变量名 控件名 [变量名 控件名]',
    )
  const { fields } = locatorContract.omit({ template: true }).parse({
    path,
    fields: Array.from({ length: pairs.length / 2 }, (_, i) => ({
      variable: pairs[i * 2],
      name: pairs[i * 2 + 1],
    })),
  })
  const { template } = probeTemplate(await readFile(reference), fields)
  console.log(JSON.stringify({ path, fields, template }, null, 2))
}
main().catch((e) => {
  console.error(e instanceof Error ? e.message : '无法读取已审核用例。')
  process.exitCode = 1
})
