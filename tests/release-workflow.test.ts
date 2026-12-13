import { readdir, readFile } from 'node:fs/promises'

import { expect, test } from 'bun:test'

const ROOT = new URL('../', import.meta.url)

interface WorkflowStep {
  id?: string
  env?: Record<string, string>
  with?: Record<string, string | boolean>
}

interface PublishWorkflow {
  on: {
    push: { branches: string[] }
    workflow_dispatch: { inputs: { version: { type: string, required: boolean } } }
  }
  permissions: Record<string, string>
  jobs: {
    ci: { if: string, permissions: Record<string, string>, uses: string }
    publish: { needs: string, permissions: Record<string, string>, steps: WorkflowStep[] }
  }
}

test('publishes only monthly-versioned amd64 images after the fork main CI gate', async () => {
  const workflows = new URL('.github/workflows/', ROOT)
  const source = await readFile(new URL('docker-publish.yml', workflows), 'utf8')
  const workflow = Bun.YAML.parse(source) as PublishWorkflow

  expect((await readdir(workflows)).sort()).toEqual(['ci.yml', 'docker-publish.yml'])
  expect(Object.keys(workflow.on).sort()).toEqual(['push', 'workflow_dispatch'])
  expect(workflow.on.push).toEqual({ branches: ['main'] })
  expect(workflow.on.workflow_dispatch.inputs.version).toMatchObject({ type: 'string', required: false })

  const { ci, publish } = workflow.jobs
  expect(workflow.permissions).toEqual({})
  expect(ci.if).toBe('github.ref == \'refs/heads/main\' && github.repository_id == \'1493443420\'')
  expect(ci.permissions).toEqual({ contents: 'read' })
  expect(ci.uses).toBe('./.github/workflows/ci.yml')
  expect(publish.needs).toBe('ci')
  expect(publish.permissions).toEqual({ contents: 'read', packages: 'write' })

  const dollar = '$'
  const version = publish.steps.find(step => step.id === 'tags')
  const build = publish.steps.find(step => step.id === 'build')
  expect(version?.env?.REQUESTED_VERSION).toBe(`${dollar}{{ inputs.version }}`)
  expect(build?.with?.platforms).toBe('linux/amd64')
  expect(build?.with?.push).toBe(true)
  expect(String(build?.with?.tags).trim().split('\n')).toEqual([
    `${dollar}{{ env.IMAGE }}:${dollar}{{ steps.tags.outputs.version }}`,
    `${dollar}{{ env.IMAGE }}:${dollar}{{ steps.tags.outputs.revision_tag }}`,
  ])
})
