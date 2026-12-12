import { readdir, readFile } from 'node:fs/promises'

import { describe, expect, test } from 'bun:test'

const ROOT = new URL('../', import.meta.url)

describe('build and release supply-chain controls', () => {
  test('pins workflow actions and toolchain versions', async () => {
    const workflowDirectory = new URL('.github/workflows/', ROOT)
    const workflowFiles = (await readdir(workflowDirectory)).filter(file => file.endsWith('.yml'))
    const workflows = await Promise.all(
      workflowFiles.map(file => readFile(new URL(file, workflowDirectory), 'utf8')),
    )
    const combined = workflows.join('\n')

    for (const [, ref] of combined.matchAll(/uses:\s+(?!\.\/)(\S+)/g)) {
      expect(ref).toMatch(/@[a-f0-9]{40}$/)
    }
    expect(combined).not.toContain('bun-version: latest')
    expect(combined).toContain('bun-version: 1.3.6')
    expect(combined).toContain('bun install --frozen-lockfile')
    expect(combined).toContain('node-version: 22.19.0')
    expect(combined).toContain('version: v0.35.0')
    expect(combined).toContain('cache-binary: false')
    expect(combined).toMatch(/driver-opts: image=moby\/buildkit@sha256:[a-f0-9]{64}/)
    expect(combined.match(/persist-credentials: false/g)).toHaveLength(
      combined.match(/uses: actions\/checkout@/g)?.length ?? 0,
    )
  })

  test('builds from explicit source paths and excludes local credentials', async () => {
    const dockerfile = await readFile(new URL('Dockerfile', ROOT), 'utf8')
    const dockerignore = await readFile(new URL('.dockerignore', ROOT), 'utf8')
    const gitignore = await readFile(new URL('.gitignore', ROOT), 'utf8')

    expect(dockerfile).not.toContain('COPY . .')
    expect(dockerfile).toContain('COPY ./src ./src')
    expect(dockerfile).toContain('CMD /entrypoint.sh --healthcheck')
    expect(dockerfile).toContain('COPY --chown=bun:bun scripts/resolve-container-port.sh /resolve-container-port.sh')
    expect(dockerfile).not.toContain('wget --spider -q http://127.0.0.1:4399/')
    expect(dockerfile).toMatch(/FROM oven\/bun:1\.3\.6-alpine@sha256:[a-f0-9]{64} AS builder/)
    expect(dockerfile).toMatch(/FROM oven\/bun:1\.3\.6-alpine@sha256:[a-f0-9]{64} AS runner/)
    expect(dockerfile.match(/RUN apk upgrade --no-cache/g)).toHaveLength(2)
    for (const pattern of ['.env', '.npmrc', 'copilot-data/', 'github_token']) {
      expect(dockerignore).toContain(pattern)
      expect(gitignore).toContain(pattern)
    }
  })

  test('pins the optional Playwright MCP image and does not grant host networking', async () => {
    const config = JSON.parse(await readFile(new URL('opencode.json', ROOT), 'utf8')) as {
      mcp?: { playwright?: { command?: string[] } }
    }
    const command = config.mcp?.playwright?.command ?? []
    const image = command.find(value => value.startsWith('mcr.microsoft.com/playwright/mcp'))

    expect(image).toMatch(/^mcr\.microsoft\.com\/playwright\/mcp@sha256:[a-f0-9]{64}$/)
    expect(command.join(' ')).not.toContain('--network host')
  })
})
