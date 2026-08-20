#!/usr/bin/env node
/**
 * stage-bundled-runtime.mjs — E1.1 v0.4 升级版
 *
 * 升级点（对照 E1.1 卡 v1.1 / 质疑清单）：
 * 1. verify 深探针：浅导入 `import hermes_cli.main` → 深导入 `import hermes_cli.web_server`
 *    （web_server.py:84 是 plugins 漏包事故的同构失败点——浅导入不触达 plugins）
 * 2. 过滤告警：collectFiles 统计 collected/dropped，dropped 顶层汇总写
 *    `build/runtime-dropped.txt`（质疑 6：静默过滤 → 可见）
 * 3. BLOCKED 分级：.env/.git/.pytest_cache/__pycache__ 任意深度过滤；
 *    cache/ledger/logs/memories/sessions/state.db/workspace(s) 仅限 runtime 根级
 *    （防误伤 plugins 等目录内同名子目录——质疑 6 交叉审计）
 * 4. ALLOWED_TOP_LEVEL 增补：cli.py / setup.py / trajectory_compressor.py
 *    （方案 §1.2 裁决：consumer 存在；mini_swe_runner.py 无 consumer 不增补=过滤）
 * 5. manifest 增补 verify 元数据（verifyKind/verifySkipped），verify 强制（CLI 层）
 *
 * 未改：完整性 hash 算法（hashFiles 逐字节不变——卡 §5 "不改完整性门算法"）
 */
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertValidReleaseManifest, verifyReleaseManifest } from './release-authority.mjs'
const defaultDest = path.resolve('build', 'bosimao-runtime')

const here = path.dirname(fileURLToPath(import.meta.url))
const POLICY_FILE = path.resolve(here, '..', 'runtime-file-policy.json')

function loadRuntimeFilePolicy() {
  const policy = JSON.parse(fs.readFileSync(POLICY_FILE, 'utf8'))
  if (policy?.schemaVersion !== 1) throw new Error('runtime-file-policy schemaVersion must be 1')
  return {
    allowedTopLevel: new Set(policy.allowedTopLevel || []),
    blockedAnyLevel: new Set(policy.blockedAnyLevel || []),
    blockedRootOnly: new Set(policy.blockedRootOnly || []),
    blockedSuffix: new Set(policy.blockedSuffix || []),
    blockedArmSuffix: policy.blockedArmSuffix !== false
  }
}

const _policy = loadRuntimeFilePolicy()

function normalizedRelative(root, file) {
  return path.relative(root, file).split(path.sep).join('/')
}

/** 详细判定：返回 { ok, reason }；对外 boolean 兼容见 runtimeFileAllowed */
function runtimeFileAllowedDetailed(relativePath) {
  const parts = String(relativePath || '').split(/[\\/]+/).filter(Boolean)
  if (parts.length === 0) return { ok: false, reason: 'empty-path' }
  if (!_policy.allowedTopLevel.has(parts[0])) return { ok: false, reason: `not-ALLOWED:${parts[0]}` }
  for (const part of parts) {
    if (_policy.blockedAnyLevel.has(part.toLowerCase())) return { ok: false, reason: `blocked-any:${part}` }
  }
  if (_policy.blockedRootOnly.has(parts[0].toLowerCase())) return { ok: false, reason: `blocked-root:${parts[0]}` }
  const name = parts.at(-1)?.toLowerCase() || ''
  if (_policy.blockedArmSuffix && /(?:^|[-_])arm(?:64)?(?:[-_.]|$)/i.test(name)) return { ok: false, reason: `arm-suffix:${name}` }
  const ext = name.slice(name.lastIndexOf('.')).toLowerCase()
  if (_policy.blockedSuffix.has(ext)) {
    return { ok: false, reason: `artifact:${name}` }
  }
  return { ok: true, reason: '' }
}

export function runtimeFileAllowed(relativePath) {
  return runtimeFileAllowedDetailed(relativePath).ok
}

function runtimePython(root, platform = process.platform) {
  const names = ['.venv', 'venv']
  for (const name of names) {
    const candidates = platform === 'win32'
      ? [path.join(root, name, 'python.exe'), path.join(root, name, 'Scripts', 'python.exe')]
      : [path.join(root, name, 'bin', 'python')]
    const candidate = candidates.find(file => fs.existsSync(file) && fs.statSync(file).isFile())
    if (candidate) return candidate
  }
  return null
}

/** 收集文件 + 过滤统计（dropped 顶层汇总：{ topLevel: count }） */
function collectFiles(root) {
  const files = []
  const droppedByTop = {}
  let droppedTotal = 0
  function visit(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const relative = normalizedRelative(root, full)
      const verdict = runtimeFileAllowedDetailed(relative)
      if (!verdict.ok) {
        droppedTotal += 1
        const top = String(relative).split('/')[0]
        droppedByTop[top] = (droppedByTop[top] || 0) + 1
        continue
      }
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile()) files.push(relative)
    }
  }
  visit(root)
  return { files: files.sort(), droppedTotal, droppedByTop }
}

function hashFiles(root, files) {
  const hash = crypto.createHash('sha256')
  for (const relative of files) {
    const name = Buffer.from(relative, 'utf8')
    const data = fs.readFileSync(path.join(root, ...relative.split('/')))
    const nameLength = Buffer.alloc(8)
    const dataLength = Buffer.alloc(8)
    nameLength.writeBigUInt64BE(BigInt(name.length))
    dataLength.writeBigUInt64BE(BigInt(data.length))
    hash.update(nameLength)
    hash.update(name)
    hash.update(dataLength)
    hash.update(data)
  }
  return hash.digest('hex')
}

export function inspectRuntime(source, { platform = process.platform } = {}) {
  const root = path.resolve(String(source || ''))
  if (!source || !fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
    throw new Error('BOSIMAO_RUNTIME_SOURCE must point to an existing runtime directory')
  }
  if (!fs.existsSync(path.join(root, 'hermes_cli', 'main.py'))) {
    throw new Error('runtime is missing hermes_cli/main.py')
  }
  const python = runtimePython(root, platform)
  if (!python) throw new Error('runtime is missing a usable .venv/venv Python')
  if (platform === 'win32') {
    const venvRoot = path.basename(path.dirname(python)).toLowerCase() === 'scripts'
      ? path.dirname(path.dirname(python))
      : path.dirname(python)
    const hasPortableDll = ['python311.dll', 'python312.dll', 'python313.dll'].some(name => fs.existsSync(path.join(venvRoot, name)))
    if (!hasPortableDll) throw new Error('runtime Python is not portable: interpreter DLL is missing')
  }
  const { files, droppedTotal, droppedByTop } = collectFiles(root)
  return { root, python, files, droppedTotal, droppedByTop, treeSha256: hashFiles(root, files) }
}

/** 深探针：浅导入（main）+ 深导入（web_server——事故同构失败点） */
export function deepProbeRuntime(root, { platform = process.platform, spawn = spawnSync } = {}) {
  const python = runtimePython(root, platform)
  if (!python) throw new Error('staged runtime has no usable Python')
  const result = spawn(python, ['-c', [
    'import hermes_cli.main',
    'import hermes_cli.web_server',
    'print("BOSIMAO_RUNTIME_OK")'
  ].join('; ')], {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PYTHONPATH: [path.join(path.dirname(path.dirname(python)), 'Lib', 'site-packages'), root].join(path.delimiter)
    }
  })
  if (!result || result.status !== 0 || !String(result.stdout || '').includes('BOSIMAO_RUNTIME_OK')) {
    const stderrTail = String(result?.stderr || '').split(/\r?\n/).slice(-3).join(' | ')
    throw new Error(`staged runtime failed the deep import probe: ${stderrTail || `exit ${result?.status ?? '?'}`}`)
  }
  return true
}

export function stageBundledRuntime({ source, destination = defaultDest, appVersion, releaseManifest, platform = process.platform, verify = true, verifyKind = 'deep-probe', spawn = spawnSync }) {
  assertValidReleaseManifest(releaseManifest)
  verifyReleaseManifest({ manifest: releaseManifest, root: source, appVersion })
  const inspected = inspectRuntime(source, { platform })
  const dest = path.resolve(destination)
  fs.rmSync(dest, { recursive: true, force: true })
  fs.mkdirSync(dest, { recursive: true })
  for (const relative of inspected.files) {
    const from = path.join(inspected.root, ...relative.split('/'))
    const to = path.join(dest, ...relative.split('/'))
    fs.mkdirSync(path.dirname(to), { recursive: true })
    fs.copyFileSync(from, to)
  }
  // 过滤告警（质疑 6）：dropped 顶层汇总写 build/runtime-dropped.txt
  const droppedFile = path.join(path.dirname(dest), 'runtime-dropped.txt')
  const droppedLines = Object.entries(inspected.droppedByTop)
    .sort((a, b) => b[1] - a[1])
    .map(([top, count]) => `${count}\t${top}`)
  fs.writeFileSync(droppedFile, `# runtime stage filter report (E1.1 v0.4)\ncollected=${inspected.files.length} dropped=${inspected.droppedTotal}\n${droppedLines.join('\n')}\n`, 'utf8')

  const manifest = {
    schemaVersion: 2,
    appVersion: String(appVersion || '').trim(),
    releaseIdentity: releaseManifest,
    fileCount: inspected.files.length,
    treeSha256: inspected.treeSha256,
    verifyKind: verify ? verifyKind : 'skipped',
    verifySkipped: verify ? false : true
  }
  if (!manifest.appVersion) throw new Error('appVersion is required')
  fs.writeFileSync(path.join(dest, 'runtime-manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
  fs.copyFileSync(POLICY_FILE, path.join(dest, 'runtime-file-policy.json'))
  fs.writeFileSync(
    path.join(path.dirname(dest), 'release-identity-anchor.json'),
    JSON.stringify({ schemaVersion: 1, manifestSha256: releaseManifest.manifestSha256 }) + '\n',
    'utf8'
  )
  if (verify) {
    try {
      deepProbeRuntime(dest, { platform, spawn })
    } catch (error) {
      fs.rmSync(dest, { recursive: true, force: true })
      throw error
    }
  }
  return manifest
}
