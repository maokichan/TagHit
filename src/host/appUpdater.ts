/**
 * 绿色便携包原地自更新（Windows zip）：
 * 1. 仅在打包态（app.isPackaged）且 Windows 下启用；开发态拒绝以防误覆盖源码树；
 * 2. 用既有 extract-zip 解包到临时目录，并校验包根存在 TagHit.exe + resources/app.asar；
 * 3. 探测当前程序目录可写性（如无权限提前拦截提示）；
 * 4. 写出一份脱离父进程的 PowerShell 脚本：等待旧进程 PID 退出释放文件锁 → 覆盖目录 → 拉起新版 → 清理临时文件。
 */

import { spawn } from 'node:child_process'
import { existsSync, readdirSync, rmSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DomainError } from '../domain/index.ts'

export interface ApplyZipUpdateOptions {
  isPackaged: boolean
  execPath: string
  pid: number
  onQuit: () => void
}

async function extractZip(zipPath: string, dir: string): Promise<void> {
  const mod = (await import('extract-zip')) as unknown as {
    default: (zipPath: string, opts: { dir: string }) => Promise<void>
  }
  await mod.default(zipPath, { dir })
}

function hasPortableRoot(dir: string): boolean {
  return existsSync(join(dir, 'TagHit.exe')) && existsSync(join(dir, 'resources', 'app.asar'))
}

function resolvePackageRoot(stageDir: string): string | null {
  if (hasPortableRoot(stageDir)) return stageDir
  const entries = readdirSync(stageDir, { withFileTypes: true }).filter((e) => e.isDirectory())
  if (entries.length === 1) {
    const nested = join(stageDir, entries[0].name)
    if (hasPortableRoot(nested)) return nested
  }
  return null
}

function assertWritableDir(dir: string): void {
  const probe = join(dir, `.taghit-update-probe-${Date.now()}`)
  try {
    writeFileSync(probe, 'ok')
    unlinkSync(probe)
  } catch {
    throw new DomainError(
      'INVALID',
      '当前安装目录没有写入权限（如在 Program Files 下），请以管理员身份运行或手动解压替换'
    )
  }
}

function psEscape(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export async function applyZipUpdate(
  zipPath: string,
  opts: ApplyZipUpdateOptions
): Promise<{ restarting: true }> {
  if (!opts.isPackaged) {
    throw new DomainError('INVALID', '当前处于开发模式，仅支持在打包后的绿色版中执行应用内更新')
  }
  if (process.platform !== 'win32') {
    throw new DomainError('INVALID', '当前仅支持 Windows 绿色包原地更新')
  }
  if (!zipPath || !zipPath.toLowerCase().endsWith('.zip') || !existsSync(zipPath)) {
    throw new DomainError('INVALID', '请选择有效的 .zip 更新包文件')
  }

  const stamp = Date.now()
  const stageDir = join(tmpdir(), `taghit-update-${stamp}`)
  try {
    await extractZip(zipPath, stageDir)
  } catch (err) {
    rmSync(stageDir, { recursive: true, force: true })
    throw new DomainError(
      'INVALID',
      `更新包解压失败：${err instanceof Error ? err.message : String(err)}`
    )
  }

  const sourceRoot = resolvePackageRoot(stageDir)
  if (sourceRoot == null) {
    rmSync(stageDir, { recursive: true, force: true })
    throw new DomainError(
      'INVALID',
      '更新包校验失败：压缩包内未找到 TagHit.exe 与 resources/app.asar'
    )
  }

  const installDir = dirname(opts.execPath)
  try {
    assertWritableDir(installDir)
  } catch (err) {
    rmSync(stageDir, { recursive: true, force: true })
    throw err
  }

  const scriptPath = join(tmpdir(), `taghit-apply-update-${stamp}.ps1`)
  const script = [
    `$pidToWait = ${opts.pid}`,
    `$source = ${psEscape(sourceRoot)}`,
    `$dest = ${psEscape(installDir)}`,
    `$exe = ${psEscape(opts.execPath)}`,
    `$stage = ${psEscape(stageDir)}`,
    `$self = ${psEscape(scriptPath)}`,
    'for ($i = 0; $i -lt 100; $i++) {',
    '  if (-not (Get-Process -Id $pidToWait -ErrorAction SilentlyContinue)) { break }',
    '  Start-Sleep -Milliseconds 300',
    '}',
    'Copy-Item -Path (Join-Path $source "*") -Destination $dest -Recurse -Force',
    'Start-Process -FilePath $exe -WorkingDirectory $dest',
    'Remove-Item -Path $stage -Recurse -Force -ErrorAction SilentlyContinue',
    'Remove-Item -Path $self -Force -ErrorAction SilentlyContinue',
    '',
  ].join('\r\n')

  writeFileSync(scriptPath, `\ufeff${script}`)

  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', scriptPath],
    { detached: true, stdio: 'ignore', windowsHide: true }
  )
  child.unref()

  setTimeout(() => {
    opts.onQuit()
  }, 150)

  return { restarting: true }
}
