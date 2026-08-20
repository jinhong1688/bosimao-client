#!/usr/bin/env node
/**
 * publish-cloud.mjs — 波斯猫唯一发布源：产物校验 + 版本锚 + COS 上传
 *
 * 用法（在 apps/desktop 下运行）：
 *   node scripts/publish-cloud.mjs --anchor-only   # 校验 latest.yml/安装包 + 写版本锚（可离线）
 *   node scripts/publish-cloud.mjs --upload        # coscmd 上传 latest.yml + 安装包 + 版本锚
 *   node scripts/publish-cloud.mjs                 # 打印用法
 *
 * 环境变量（凭证从 Windows Credential Manager 注入；脚本只显示键名/长度，绝不打印明文）：
 *   BOSIMAO_PUBLISH_URL      必填   更新源 URL（generic feed，末尾带 /）
 *   BOSIMAO_COS_BUCKET       上传用 桶名
 *   BOSIMAO_COS_REGION       上传用 地域，如 ap-guangzhou
 *   BOSIMAO_COS_PREFIX       上传用 前缀，默认 bosimao/releases
 *   BOSIMAO_COS_SECRET_ID/KEY 上传用 可空（coscmd 已登录时可空）
 */
import { createHash } from 'node:crypto'
import {
  existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, statSync
} from 'node:fs'
import { join, basename } from 'node:path'
import { spawnSync } from 'node:child_process'

const cwd = process.cwd()
const mode = process.argv[2] ?? 'help'
const releaseDir = join(cwd, 'release')
const feedUrl = process.env.BOSIMAO_PUBLISH_URL ?? ''
const bucket = process.env.BOSIMAO_COS_BUCKET ?? ''
const region = process.env.BOSIMAO_COS_REGION ?? ''
const prefix = process.env.BOSIMAO_COS_PREFIX ?? 'bosimao/releases'
const secretId = process.env.BOSIMAO_COS_SECRET_ID ?? ''
const secretKey = process.env.BOSIMAO_COS_SECRET_KEY ?? ''
const feedChannel = process.env.BOSIMAO_APP_UPDATE_CHANNEL || 'rc'
const feedFile = `${feedChannel}.yml`

function sha256(file) {
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}
function envStatus(name, value) {
  return `${name}=${value ? `set(len=${value.length})` : 'EMPTY'}`
}
function fail(msg) {
  console.error(`[publish-cloud] FAIL: ${msg}`)
  process.exit(1)
}
function collectArtifacts() {
  if (!existsSync(join(releaseDir, feedFile))) {
    fail(`release/${feedFile} 不存在——先跑 npm run builder -- --config.publish.provider=generic --config.publish.url=<feedUrl>`)
  }
  const installers = readdirSync(releaseDir).filter((n) =>
    /^Bosimao-.*\.(exe|msi|zip)$/.test(n) && statSync(join(releaseDir, n)).isFile()
  )
  const blockmaps = readdirSync(releaseDir).filter((n) =>
    /^Bosimao-.*\.blockmap$/.test(n) && statSync(join(releaseDir, n)).isFile()
  )
  if (installers.length === 0) fail('release/ 下没有安装包（*.exe/*.msi/*.zip）')
  return { installers, blockmaps }
}

function readVersion() {
  const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'))
  return String(pkg.version ?? '').trim() || fail('package.json 无 version')
}

function writeAnchor(installers, blockmaps) {
  const version = readVersion()
  const feedYml = join(releaseDir, feedFile)
  const anchor = {
    version,
    publishedAt: new Date().toISOString(),
    feedUrl: feedUrl || null,
    feedFile,
    latestYmlSha256: sha256(feedYml),
    installers: installers.map((n) => ({
      name: n,
      sha256: sha256(join(releaseDir, n))
    })),
    blockmaps: blockmaps.map((n) => ({
      name: n,
      sha256: sha256(join(releaseDir, n))
    }))
  }
  const anchorDir = join(releaseDir, 'anchors')
  mkdirSync(anchorDir, { recursive: true })
  const anchorFile = join(anchorDir, `${version}.json`)
  writeFileSync(anchorFile, JSON.stringify(anchor, null, 2) + '\n', 'utf8')
  console.log(`[publish-cloud] 版本锚已写: ${anchorFile}`)
  console.log(`[publish-cloud] version=${version} latestYmlSha256=${anchor.latestYmlSha256.slice(0, 12)}…`)
  for (const it of anchor.installers) console.log(`[publish-cloud]   ${it.name}  sha256=${it.sha256.slice(0, 12)}…`)
  return anchorFile
}

function upload(anchorFile) {
  if (!feedUrl) fail('缺少 BOSIMAO_PUBLISH_URL')
  if (!bucket || !region) fail('缺少 BOSIMAO_COS_BUCKET / BOSIMAO_COS_REGION')
  const hasCoscmd = spawnSync('coscmd', ['--version'], { shell: false, encoding: 'utf8' })
  if (hasCoscmd.status !== 0) {
    console.error('[publish-cloud] 未检测到 coscmd。安装: pip install coscmd')
    console.error('[publish-cloud] 或手动上传以下文件到 COS:')
    printUploadPlan()
    process.exit(2)
  }
  if (secretId && secretKey) {
    const cfg = spawnSync('coscmd', ['config', '-a', secretId, '-s', secretKey, '-b', bucket, '-r', region], { encoding: 'utf8' })
    if (cfg.status !== 0) fail(`coscmd config 失败: ${cfg.stderr}`)
    console.log(`[publish-cloud] coscmd 已配置（${envStatus('BOSIMAO_COS_SECRET_ID', secretId)} / ${envStatus('BOSIMAO_COS_SECRET_KEY', secretKey)}）`)
  }
  const { installers, blockmaps } = collectArtifacts()
  const targets = [feedFile, ...installers, ...blockmaps]
  const anchorUp = spawnSync('coscmd', ['upload', anchorFile, `${prefix}/${basename(anchorFile)}`], { encoding: 'utf8' })
  if (anchorUp.status !== 0) fail(`上传 anchor 失败: ${anchorUp.stderr}`)
  for (const t of targets) {
    const local = join(releaseDir, t)
    const cosKey = `${prefix}/${t}`
    console.log(`[publish-cloud] upload ${t} -> ${cosKey}`)
    const up = spawnSync('coscmd', ['upload', local, cosKey], { encoding: 'utf8' })
    if (up.status !== 0) fail(`上传 ${t} 失败: ${up.stderr}`)
  }
  console.log('[publish-cloud] 上传完成（COS）。下一步：真机自更新验证 + 注入故障回滚，回滚通过才登记发布。')
}

function printUploadPlan() {
  const { installers, blockmaps } = collectArtifacts()
  const files = [feedFile, ...installers, ...blockmaps]
  for (const f of files) {
    console.log(`  coscmd upload "${join(releaseDir, f)}" "${prefix}/${f}"`)
  }
}

console.log(`[publish-cloud] mode=${mode} cwd=${cwd}`)
console.log(`[publish-cloud] ${envStatus('BOSIMAO_PUBLISH_URL', feedUrl)} ${envStatus('BOSIMAO_COS_BUCKET', bucket)} ${envStatus('BOSIMAO_COS_REGION', region)}`)

if (mode === '--anchor-only') {
  const { installers, blockmaps } = collectArtifacts()
  writeAnchor(installers, blockmaps)
} else if (mode === '--upload') {
  const { installers, blockmaps } = collectArtifacts()
  const anchorFile = writeAnchor(installers, blockmaps)
  upload(anchorFile)
} else {
  console.log('用法: node scripts/publish-cloud.mjs --anchor-only | --upload')
}
