import { access, realpath, rm } from 'node:fs/promises'
import path from 'node:path'

import { build as buildServer } from 'esbuild'
import { build as buildClient } from 'vite'

import type { ApplicationTarget, ResolvedApplicationConfig } from './config'
import { buildPwaServiceWorker } from './pwa-build'
import { checkServerBundleSyntax, createServerBuildOptions } from './server-build'
import { assertRequiredEntryPoints } from './template-reference'
import { createViteConfig } from './vite-config'

/** Options accepted by {@link runBuild}. */
export interface RunBuildOptions {
  readonly outDir?: string | undefined
  readonly cwd?: string | undefined
}

async function resolveCanonicalPath(targetPath: string): Promise<string> {
  let current = path.resolve(targetPath)
  const trailing: string[] = []

  while (true) {
    try {
      const canonical = await realpath(current)
      return path.join(canonical, ...trailing)
    } catch {
      const parent = path.dirname(current)
      if (parent === current) {
        return path.resolve(targetPath)
      }
      trailing.unshift(path.basename(current))
      current = parent
    }
  }
}

/**
 * Resolves the build output directory and rejects any target that equals or
 * contains the application root.
 */
export async function resolveBuildOutputDir(
  config: ResolvedApplicationConfig,
  options: RunBuildOptions = {},
): Promise<string> {
  if (options.outDir === undefined) {
    return path.resolve(config.root, config.paths.output)
  }

  const trimmed = options.outDir.trim()
  if (!trimmed || trimmed.includes('\0')) {
    throw new Error('Build output directory must be a non-empty path without null bytes')
  }

  const candidate = path.resolve(options.cwd ?? process.cwd(), trimmed)
  const [canonicalRoot, canonicalOut] = await Promise.all([
    resolveCanonicalPath(config.root),
    resolveCanonicalPath(candidate),
  ])
  const relativeToRoot = path.relative(canonicalOut, canonicalRoot)

  if (
    relativeToRoot === '' ||
    (!relativeToRoot.startsWith('..') && !path.isAbsolute(relativeToRoot))
  ) {
    throw new Error(
      `Build output directory must not equal or contain the application root: ${candidate}`,
    )
  }

  return candidate
}

export async function runBuild(
  config: ResolvedApplicationConfig,
  target: ApplicationTarget = 'web',
  options: RunBuildOptions = {},
): Promise<void> {
  if (target === 'ios') {
    if (options.outDir !== undefined) {
      throw new Error('Cannot combine target "ios" with --out-dir')
    }
    await assertRequiredEntryPoints(config, { includeServer: false })
    await buildClient(createViteConfig(config, 'build', target))
    await access(path.join(config.root, config.paths.output, 'ios-web', 'index.html'))
    await config.extensions.afterBuild?.({ target })
    return
  }

  const isExternalServer = config.server.mode === 'external'
  await assertRequiredEntryPoints(config, { includeServer: !isExternalServer })

  const resolvedOutputDir = await resolveBuildOutputDir(config, options)

  await rm(resolvedOutputDir, {
    force: true,
    recursive: true,
  })

  if (isExternalServer) {
    await buildClient(
      createViteConfig(config, 'build', target, resolvedOutputDir),
    )
  } else {
    const serverBuildOptions = createServerBuildOptions(
      config,
      resolvedOutputDir,
    )

    await Promise.all([
      buildClient(createViteConfig(config, 'build', target, resolvedOutputDir)),
      buildServer(serverBuildOptions),
    ])

    if (typeof serverBuildOptions.outfile === 'string') {
      await checkServerBundleSyntax(serverBuildOptions.outfile)
    }
  }

  await buildPwaServiceWorker(config, target, resolvedOutputDir)

  await config.extensions.afterBuild?.({ target })
}
