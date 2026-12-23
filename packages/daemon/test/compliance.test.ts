import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createApi, overviewOf, repositoriesOf, RequestError, resultsOf, scoreOf, type Compliance, type RuleCheck } from '../src/index.js'

const check = (name: string, state: RuleCheck['state'], system = 'linux'): RuleCheck => ({ rule: 'non-root-images', system, repository: { path: `/repos/${name}`, name }, state, notes: [] })
const value: Compliance = {
  machine: 'TEST-PC',
  date: '2026-12-23T00:00:00.000Z',
  checks: [check('b', 'pass'), check('c', 'unknown'), check('a', 'pass'), check('d', 'fail'), check('e', 'fail', 'windows'), { rule: 'tool-copies', system: 'linux', state: 'pass', notes: [] }],
  problems: [],
}

test('a rule gives its repositories on one system, those to fix first, and an unknown one never counts as compliant', () => {
  const [result, ...others] = resultsOf(value, 'linux', 'repository')
  assert.deepEqual(others, [])
  assert.deepEqual(result.checks.map((one) => one.repository?.name), ['d', 'c', 'a', 'b'])
  assert.deepEqual([result.passed, result.failed, result.unknown], [2, 1, 1])
  assert.deepEqual(resultsOf(value, 'linux', 'system').map(({ rule }) => rule.id), ['tool-copies'])
  assert.deepEqual(resultsOf(value, 'windows', 'system'), [])
})

test('the machine has one score, made of those of its systems and its repositories', () => {
  assert.deepEqual(overviewOf(value), {
    all: { passed: 3, total: 6, percent: 50 },
    systems: [{ system: 'linux', score: { passed: 1, total: 1, percent: 100 } }],
    repositories: { score: { passed: 2, total: 5, percent: 40 }, count: 5, compliant: 2 },
  })
  assert.deepEqual(repositoriesOf(value).map((one) => one.name), ['c', 'd', 'e', 'a', 'b'])
  assert.deepEqual(repositoriesOf(value, 'windows').map((one) => one.name), ['e'])
  // never rounds up to 100 while something is left
  assert.equal(scoreOf([...Array.from({ length: 299 }, () => check('a', 'pass')), check('a', 'fail')]).percent, 99)
})

test('two reads of the compliance at the same time compare once', async () => {
  let runs = 0
  const base = { version: '1.2.3', machine: 'TEST-PC', roots: async () => [], store: async () => undefined, report: async () => ({ machine: 'TEST-PC', date: '', sections: [] }), run: async () => ({ code: 0, stdout: '', stderr: '' }) }
  const api = createApi({
    ...base,
    compliance: async () => {
      runs++
      return value
    },
  })
  const [first] = await Promise.all([api.compliance(new URLSearchParams()), api.compliance(new URLSearchParams())])
  assert.deepEqual(first, { version: '1.2.3', scannedAt: value.date, ...value })
  assert.equal(runs, 1)
  await assert.rejects(async () => createApi(base).compliance(new URLSearchParams()), RequestError)
})
