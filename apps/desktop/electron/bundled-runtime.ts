import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { resolveBosimaoRuntimeVenv } from './backend-command'

export interface BundledRuntimeIdentity {
  root: string
  appVersion: string
  fileCount: number
  treeSha256: string
  releaseIdentitySha256: string
}

/** 与 staging 共用同一份文件选择策略（apps/desktop/runtime-file-policy.json） */
export function loadRuntimeFilePolicy(root: string): {
  allowedTopLevel: Set<string>
  blockedAnyLevel: Set<string>
  blockedRootOnly: Set<string>
  blockedSuffix: Set<string>
  blockedArmSuffix: boolean
} {
  const policy = JSON.parse(fs.readFileSync(path.join(root, 'runtime-file-policy.json'), 'utf8'))
  if (policy?.schemaVersion !== 1) throw new Error('runtime-file-policy schemaVersion must be 1')
  return {
    allowedTopLevel: new Set(policy.allowedTopLevel || []),
    blockedAnyLevel: new Set(policy.blockedAnyLevel || []),
    blockedRootOnly: new Set(policy.blockedRootOnly || []),
    blockedSuffix: new Set(policy.blockedSuffix || []),
    blockedArmSuffix: policy.blockedArmSuffix !== false
  }
}

function runtimeFileAllowedDetailed(policy: {
  allowedTopLevel: Set<string>
  blockedAnyLevel: Set<string>
  blockedRootOnly: Set<string>
  blockedSuffix: Set<string>
  blockedArmSuffix: boolean
}, relativePath: string): boolean {
  const parts = relativePath.split(/[\\/]+/).filter(Boolean)
  if (parts.length === 0 || !policy.allowedTopLevel.has(parts[0])) return false
  if (parts.some(part => policy.blockedAnyLevel.has(part.toLowerCase()))) return false
  if (policy.blockedRootOnly.has(parts[0].toLowerCase())) return false
  const name = parts.at(-1)?.toLowerCase() || ''
  if (policy.blockedArmSuffix && /(?:^|[-_])arm(?:64)?(?:[-_.]|$)/i.test(name)) return false
  return !policy.blockedSuffix.has(name.slice(name.lastIndexOf('.')).toLowerCase())
}

function runtimeFileAllowed(root: string, relativePath: string, policy?: ReturnType<typeof loadRuntimeFilePolicy>): boolean {
  const active = policy ?? loadRuntimeFilePolicy(root)
  return runtimeFileAllowedDetailed(active, relativePath)
}

export function runtimeFileAllowedByPolicy(relativePath: string, policy: ReturnType<typeof loadRuntimeFilePolicy>): boolean {
  return runtimeFileAllowedDetailed(policy, relativePath)
}

function collectRuntimeFiles(root: string, policy: ReturnType<typeof loadRuntimeFilePolicy>): string[] {
  const files: string[] = []
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const relative = path.relative(root, full).split(path.sep).join('/')
      if (!runtimeFileAllowed(root, relative, policy)) continue
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile()) files.push(relative)
      else throw new Error('runtime contains an unsupported filesystem entry')
    }
  }
  visit(root)
  return files.sort()
}


function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

function validReleaseIdentity(identity: any, appVersion: string): boolean {
  if (!identity || identity.schemaVersion !== 2) return false
  if (identity.clientVersion !== appVersion || identity.runtimeVersion !== appVersion) return false
  if (!String(identity.upstreamVersion || '') || !String(identity.frameworkVersion || '')) return false
  if (!['local', 'canary', 'rollout', 'customer-open'].includes(identity.releaseState)) return false
  if (!Array.isArray(identity.sourceFiles) || identity.sourceFiles.length < 1) return false
  if (!/^[0-9a-f]{64}$/i.test(String(identity.sourceSha256 || ''))) return false
  if (!/^[0-9a-f]{64}$/i.test(String(identity.manifestSha256 || ''))) return false
  const { manifestSha256, ...unsigned } = identity
  return crypto.createHash('sha256').update(canonicalJson(unsigned)).digest('hex') === manifestSha256
}

function hashRuntimeFiles(root: string, files: string[]): string {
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

export function resolveBundledRuntime(resourcesPath: string, appVersion: string): BundledRuntimeIdentity | null {
  const root = path.join(resourcesPath, 'bosimao-runtime')
  const manifestPath = path.join(root, 'runtime-manifest.json')
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    if (parsed?.schemaVersion !== 2) return null
    if (String(parsed.appVersion || '') !== String(appVersion || '')) return null
    if (!validReleaseIdentity(parsed.releaseIdentity, String(appVersion || ''))) return null
    const anchor = JSON.parse(fs.readFileSync(path.join(resourcesPath, 'release-identity-anchor.json'), 'utf8'))
    if (anchor?.schemaVersion !== 1 || anchor.manifestSha256 !== parsed.releaseIdentity.manifestSha256) return null
    if (!Number.isInteger(parsed.fileCount) || parsed.fileCount < 1) return null
    if (!/^[0-9a-f]{64}$/i.test(String(parsed.treeSha256 || ''))) return null
    if (!resolveBosimaoRuntimeVenv(root)) return null
    const policy = loadRuntimeFilePolicy(root)
    const files = collectRuntimeFiles(root, policy)
    if (files.length !== parsed.fileCount) return null
    const treeSha256 = hashRuntimeFiles(root, files)
    if (treeSha256 !== String(parsed.treeSha256).toLowerCase()) return null
    return {
      root,
      appVersion: parsed.appVersion,
      fileCount: parsed.fileCount,
      treeSha256,
      releaseIdentitySha256: parsed.releaseIdentity.manifestSha256
    }
  } catch {
    return null
  }
}
