import { readFile } from 'node:fs/promises'

import { expect, test } from 'bun:test'

const ROOT = new URL('../', import.meta.url)

interface Workflow {
  on: {
    pull_request?: { types: string[] }
    workflow_call?: unknown
  }
  permissions: Record<string, string>
  jobs: {
    test: {
      'runs-on': string
      'steps': Array<{ 'run'?: string, 'continue-on-error'?: boolean }>
    }
  }
}

test('runs one read-only Linux gate for pull requests and the publish workflow', async () => {
  const source = await readFile(new URL('.github/workflows/ci.yml', ROOT), 'utf8')
  const workflow = Bun.YAML.parse(source) as Workflow

  expect(workflow.on.pull_request?.types).toEqual(['opened', 'synchronize', 'reopened'])
  expect(workflow.on).toHaveProperty('workflow_call')
  expect(workflow.on).not.toHaveProperty('push')
  expect(workflow.permissions).toEqual({ contents: 'read' })
  expect(Object.keys(workflow.jobs)).toEqual(['test'])

  const job = workflow.jobs.test
  expect(job['runs-on']).toBe('ubuntu-latest')
  expect(job.steps.map(step => step.run)).toEqual(expect.arrayContaining([
    'bun install --frozen-lockfile',
    'bun run lint:all',
    'bun run knip',
    'bun run typecheck',
    'bun run test:coverage',
    'bun run build',
    'bun run test:node:http',
    'node dist/main.js debug --json',
  ]))
  expect(job.steps.filter(step => step['continue-on-error']).map(step => step.run)).toEqual([
    expect.stringContaining('bun run audit'),
  ])
})
