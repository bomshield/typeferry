import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { resolveBuildOutputDir, runBuild } from './build'
import { resolveApplicationConfig } from './config'

const temporaryRoots: string[] = []

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map(root =>
      rm(root, { force: true, recursive: true }),
    ),
  )
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(path.join(os.tmpdir(), prefix))
  temporaryRoots.push(dir)
  return dir
}

describe('application build output and external server mode', () => {
  it('resolves relative and absolute --out-dir and rejects root or ancestor paths', async () => {
    const root = await makeTempDir('typeferry-build-root-')
    const config = resolveApplicationConfig(root)
    const parent = path.dirname(root)
    const externalOut = path.join(parent, `tf-stage-${Date.now()}`)

    expect(await resolveBuildOutputDir(config)).toBe(path.join(root, 'dist'))
    expect(
      await resolveBuildOutputDir(config, { outDir: 'custom-out', cwd: root }),
    ).toBe(path.join(root, 'custom-out'))
    expect(
      await resolveBuildOutputDir(config, { outDir: externalOut }),
    ).toBe(externalOut)

    await expect(
      resolveBuildOutputDir(config, { outDir: root }),
    ).rejects.toThrow(/must not equal or contain/u)
    await expect(
      resolveBuildOutputDir(config, { outDir: parent }),
    ).rejects.toThrow(/must not equal or contain/u)
    await expect(
      resolveBuildOutputDir(config, { outDir: '   ' }),
    ).rejects.toThrow(/non-empty/u)
  })

  it('builds external-backend client and content-hashed PWA into absolute --out-dir without touching dist/', async () => {
    const root = await makeTempDir('typeferry-ext-app-')
    const stagingDir = await makeTempDir('typeferry-ext-stage-')
    const afterBuild = vi.fn()

    await mkdir(path.join(root, 'client'), { recursive: true })
    await mkdir(path.join(root, 'dist'), { recursive: true })
    await writeFile(path.join(root, 'dist/sentinel.txt'), 'keep-me')
    await writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'ext-fixture', type: 'module' }),
    )
    await writeFile(
      path.join(root, 'client/index.html'),
      '<!doctype html><html><body><div id="root"></div><script type="module" src="/main.ts"></script></body></html>',
    )
    await writeFile(
      path.join(root, 'client/main.ts'),
      'console.log("version-1")\n',
    )
    await writeFile(
      path.join(root, 'client/sw.ts'),
      'declare const __COMMIT_HASH__: string; declare const __OFFLINE_SHELL_WARM_URLS__: readonly string[]; console.log(__COMMIT_HASH__, __OFFLINE_SHELL_WARM_URLS__);\n',
    )

    const config = resolveApplicationConfig(root, {
      server: { mode: 'external' },
      build: {
        sourceMaps: false,
        pwa: {
          enabled: true,
          entry: 'client/sw.ts',
          outfile: 'sw.js',
          revision: 'content',
          warmUrls: {
            assetPatterns: [/^assets\/index-[A-Za-z0-9_-]+\.js$/u],
          },
        },
      },
      extensions: { afterBuild },
    })

    await runBuild(config, 'web', { outDir: stagingDir })

    expect(afterBuild).toHaveBeenCalledWith({ target: 'web' })
    expect(await readFile(path.join(root, 'dist/sentinel.txt'), 'utf8')).toBe('keep-me')
    await expect(
      access(path.join(stagingDir, 'server')),
    ).rejects.toThrow()

    const firstSw = await readFile(path.join(stagingDir, 'client/sw.js'), 'utf8')
    expect(firstSw).toMatch(/\/assets\/index-[A-Za-z0-9_-]+\.js/u)

    await writeFile(
      path.join(root, 'client/main.ts'),
      'console.log("version-2")\n',
    )
    await runBuild(config, 'web', { outDir: stagingDir })
    const secondSw = await readFile(path.join(stagingDir, 'client/sw.js'), 'utf8')
    expect(secondSw).not.toBe(firstSw)
  })
})
