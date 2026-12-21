import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

// enforces that e2e specs interact only through e2e/pages page objects so markup changes stay in one place.
// Page objects keep the Playwright tab protected against direct access, and this test blocks remaining bypasses.

const folder = fileURLToPath(new URL('../e2e', import.meta.url))
const specs = readdirSync(folder).filter((name) => name.endsWith('.spec.ts'))

// lists raw Playwright fixtures that bypass page objects
const raw = new Set(['page', 'context', 'browser', 'request'])

// matches direct Playwright DOM or navigation calls forbidden inside specs
const driving = /\.(locator|getBy[A-Z]\w*|evaluate\w*|\$\$?|boundingBox|goto|route|unroute|waitFor\w*|keyboard|mouse|page)\b/

function offences(source: string): string[] {
  const found: string[] = []
  source.split('\n').forEach((line, index) => {
    const at = `line ${index + 1}: ${line.trim()}`
    if (/from '@playwright\/test'/.test(line)) found.push(`${at} (imports Playwright, not the fixtures)`)
    const match = driving.exec(line)
    if (match) found.push(`${at} (${match[0]} belongs in a page object)`)
    for (const params of line.matchAll(/\(\{([^}]*)\}/g)) {
      for (const param of params[1].split(',')) {
        const name = param.split(':')[0].trim()
        if (raw.has(name)) found.push(`${at} (the ${name} fixture belongs in a page object)`)
      }
    }
  })
  return found
}

test('every e2e spec goes through the page objects', () => {
  assert.ok(specs.length > 0, `no spec in ${folder}`)
  for (const spec of specs) assert.deepEqual(offences(readFileSync(join(folder, spec), 'utf8')), [], spec)
})

test('the check finds a spec that reaches the page itself', () => {
  assert.equal(offences(`test('t', async ({ page, server }) => {`).length, 1)
  assert.equal(offences(`  await expect(work.changes.locator('h3')).toHaveCount(1)`).length, 1)
  assert.equal(offences(`  await work.page.getByRole('button', { name: 'Stage' }).click()`).length, 1)
  assert.equal(offences(`import type { Locator } from '@playwright/test'`).length, 1)
  assert.deepEqual(offences(`test('the page opens', async ({ repository: clean, server }, testInfo) => {`), [])
})
