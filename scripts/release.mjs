/**
 * 本地一键发版脚本（`npm run release`）：
 * 1. 读取根 package.json 的 version（支持 `--bump patch|minor|major` 或 `--version x.y.z` 自动改写并提交）
 * 2. 校验工作区干净，且 `v<version>` 尚未在本地或 origin 发布
 * 3. 执行 `npm run pack` 生成 `release/TagHit-<version>-win.zip`
 * 4. 打 tag `v<version>`，推送 `main` 与 tag，并调用 `gh release create` 上传 zip
 */
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = process.cwd()
const args = process.argv.slice(2)

const readFlag = (name) => {
  const idx = args.indexOf(name)
  return idx >= 0 ? args[idx + 1] : undefined
}
const hasFlag = (name) => args.includes(name)

const bumpArg = readFlag('--bump')
const explicitVer = readFlag('--version')
const dryRun = hasFlag('--dry-run')

function run(cmd, cmdArgs, opts = {}) {
  const r = spawnSync(cmd, cmdArgs, {
    stdio: opts.capture ? 'pipe' : 'inherit',
    encoding: 'utf8',
    shell: cmd === 'npm' && process.platform === 'win32',
    ...opts,
  })
  if (r.status !== 0 && !opts.allowFail) {
    if (opts.capture && r.stderr) console.error(r.stderr)
    console.error(`[release] 命令失败: ${cmd} ${cmdArgs.join(' ')}`)
    process.exit(r.status ?? 1)
  }
  return r
}

function bumpSemver(ver, kind) {
  const m = ver.match(/^(\d+)\.(\d+)\.(\d+)$/)
  if (!m) {
    console.error(`[release] 无法解析当前版本号: ${ver}`)
    process.exit(1)
  }
  const major = Number(m[1])
  const minor = Number(m[2])
  const patch = Number(m[3])
  if (kind === 'major') return `${major + 1}.0.0`
  if (kind === 'minor') return `${major}.${minor + 1}.0`
  if (kind === 'patch') return `${major}.${minor}.${patch + 1}`
  console.error(`[release] 不支持的 --bump 类型: ${kind}（仅支持 patch / minor / major）`)
  process.exit(1)
}

const pkgPath = join(root, 'package.json')
const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'))
let version = pkg.version

if (explicitVer || bumpArg) {
  const dirty = run('git', ['status', '--porcelain'], { capture: true }).stdout.trim()
  if (dirty) {
    console.error('[release] 工作区存在未提交改动，请先提交后再使用 --bump / --version')
    process.exit(1)
  }
  const next = explicitVer ?? bumpSemver(version, bumpArg)
  if (!/^\d+\.\d+\.\d+$/.test(next)) {
    console.error(`[release] 非法版本号: ${next}`)
    process.exit(1)
  }
  pkg.version = next
  version = next
  if (!dryRun) {
    writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`, 'utf8')
    run('git', ['add', 'package.json'])
    run('git', ['commit', '-m', `chore(release): bump version to v${version}`])
  } else {
    console.log(`[dry-run] 将把 package.json version 升至 ${version} 并提交`)
  }
}

const tag = `v${version}`
const dirtyAfter = run('git', ['status', '--porcelain'], { capture: true }).stdout.trim()
if (dirtyAfter && !dryRun) {
  console.error('[release] 工作区存在未提交改动，请先提交后再发版')
  process.exit(1)
}

const localTag = run('git', ['tag', '-l', tag], { capture: true }).stdout.trim()
if (localTag) {
  console.error(`[release] 本地已存在 tag ${tag}，请先升级 package.json 版本号或传入 --bump patch`)
  process.exit(1)
}

const remoteTag = run('git', ['ls-remote', '--tags', 'origin', `refs/tags/${tag}`], {
  capture: true,
  allowFail: true,
}).stdout.trim()
if (remoteTag) {
  console.error(`[release] 远端 origin 已存在 tag ${tag}，请先升级版本号`)
  process.exit(1)
}

const zipPath = join(root, 'release', `TagHit-${version}-win.zip`)

if (dryRun) {
  console.log(`[dry-run] 将打包并发布 ${tag} -> ${zipPath}`)
  process.exit(0)
}

console.log(`\n=== [1/3] 打包 ${tag} ===`)
run('npm', ['run', 'pack'])

if (!existsSync(zipPath)) {
  console.error(`[release] 未找到打包产物: ${zipPath}`)
  process.exit(1)
}

console.log(`\n=== [2/3] 打标并推送 git (${tag}) ===`)
run('git', ['tag', tag])
run('git', ['push', 'origin', 'main', '--follow-tags'])

console.log(`\n=== [3/3] 创建 GitHub Release (${tag}) ===`)
run('gh', ['release', 'create', tag, zipPath, '--title', `TagHit ${tag}`, '--generate-notes'])
console.log(`\n[release] 发版完成: ${tag}`)
