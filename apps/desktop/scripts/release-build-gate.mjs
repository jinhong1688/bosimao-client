import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const desktopRoot = path.resolve(here, '..')
const repoRoot = path.resolve(here, '..', '..', '..')

function currentVersion() {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8')).version || '').trim()
  } catch {
    return ''
  }
}

function changelogHasVersion(version) {
  if (!version) return false
  for (const f of [path.join(repoRoot, 'CHANGELOG.md'), path.join(desktopRoot, 'CHANGELOG.md')]) {
    try {
      if (fs.readFileSync(f, 'utf8').includes(version)) return true
    } catch {
      // ignore missing changelog; gate reports it
    }
  }
  return false
}

export function releaseBuildProblems(env = process.env) {
  const problems = []
  const publishUrl = String(env.BOSIMAO_APP_UPDATE_URL || '').trim()
  const publishChannel = String(env.BOSIMAO_APP_UPDATE_CHANNEL || 'rc').trim()
  try {
    if (new URL(publishUrl).protocol !== 'https:') problems.push('BOSIMAO_APP_UPDATE_URL must be HTTPS')
  } catch {
    problems.push('BOSIMAO_APP_UPDATE_URL must be HTTPS')
  }
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(publishChannel)) problems.push('BOSIMAO_APP_UPDATE_CHANNEL is invalid')
  if (!String(env.BOSIMAO_RUNTIME_SOURCE || '').trim()) problems.push('BOSIMAO_RUNTIME_SOURCE is required')
  if (env.BOSIMAO_SKIP_SIGNING !== '1' && !String(env.CSC_LINK || env.WIN_CSC_LINK || '').trim()) problems.push('a Windows signing certificate is required (set BOSIMAO_SKIP_SIGNING=1 to skip for internal)')
  if (env.BOSIMAO_SKIP_SIGNING !== '1' && !String(env.CSC_KEY_PASSWORD || '').trim()) problems.push('the signing certificate password is required')
  const version = currentVersion()
  if (version && !changelogHasVersion(version)) problems.push('CHANGELOG.md must contain an entry for version ' + version)
  return [...new Set(problems)]
}

export function assertReleaseBuildReady(env = process.env) {
  const problems = releaseBuildProblems(env)
  if (problems.length) throw new Error(`release build blocked:\n- ${problems.join('\n- ')}`)
  return true
}
