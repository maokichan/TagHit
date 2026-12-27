/**
 * 宿主侧视频缩略图兜底提取（当渲染层 <video> 解码失败或 videoWidth === 0 时启用）：
 * 1. 优先尝试系统 PATH 中的 ffmpeg（支持 HEVC/H.265、MKV、AVI 等容器）；
 * 2. 若无 ffmpeg 或失败，在 Windows 下回落到系统原生 Shell 缩略图接口（IShellItemImageFactory），
 *    零外部依赖复用系统已装解码器提取封面。
 */

import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'

function runWithTimeout(cmd: string, args: string[], timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(ok)
    }
    const child = spawn(cmd, args, { stdio: 'ignore', windowsHide: true })
    const timer = setTimeout(() => {
      try {
        child.kill()
      } catch {
        // ignore
      }
      finish(false)
    }, timeoutMs)
    child.on('error', () => finish(false))
    child.on('exit', (code) => finish(code === 0))
  })
}

function fileReady(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).size > 0
  } catch {
    return false
  }
}

async function extractWithFfmpeg(filePath: string, outJpgPath: string): Promise<boolean> {
  const vf = "scale='min(480,iw)':'min(480,ih)':force_original_aspect_ratio=decrease"
  const ok1 = await runWithTimeout(
    'ffmpeg',
    ['-y', '-ss', '00:00:01', '-i', filePath, '-frames:v', '1', '-vf', vf, '-q:v', '3', outJpgPath],
    12000
  )
  if (ok1 && fileReady(outJpgPath)) return true
  const ok0 = await runWithTimeout(
    'ffmpeg',
    ['-y', '-i', filePath, '-frames:v', '1', '-vf', vf, '-q:v', '3', outJpgPath],
    12000
  )
  return ok0 && fileReady(outJpgPath)
}

async function extractWithWindowsShell(filePath: string, outJpgPath: string): Promise<boolean> {
  if (process.platform !== 'win32') return false
  const esc = (s: string): string => s.replace(/'/g, "''")
  const ps = [
    'Add-Type -AssemblyName System.Drawing',
    'Add-Type -TypeDefinition @"',
    'using System;',
    'using System.Runtime.InteropServices;',
    'public static class TagHitShellThumb {',
    '  [StructLayout(LayoutKind.Sequential)] public struct SIZE { public int cx; public int cy; }',
    '  [ComImport, InterfaceType(ComInterfaceType.InterfaceIsIUnknown), Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b")]',
    '  public interface IShellItemImageFactory {',
    '    void GetImage(SIZE size, int flags, out IntPtr phbm);',
    '  }',
    '  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]',
    '  public static extern void SHCreateItemFromParsingName(string pszPath, IntPtr pbc, ref Guid riid, out IShellItemImageFactory ppv);',
    '  [DllImport("gdi32.dll")] public static extern bool DeleteObject(IntPtr hObject);',
    '  public static IntPtr GetHBitmap(string path, int size) {',
    '    Guid iid = new Guid("bcc18b79-ba16-442f-80c4-8a59c30c463b");',
    '    IShellItemImageFactory factory;',
    '    SHCreateItemFromParsingName(path, IntPtr.Zero, ref iid, out factory);',
    '    IntPtr hbm;',
    '    factory.GetImage(new SIZE { cx = size, cy = size }, 0, out hbm);',
    '    return hbm;',
    '  }',
    '}',
    '"@',
    `$hbm = [TagHitShellThumb]::GetHBitmap('${esc(filePath)}', 480)`,
    'if ($hbm -eq [IntPtr]::Zero) { exit 1 }',
    'try {',
    '  $bmp = [System.Drawing.Image]::FromHbitmap($hbm)',
    `  $bmp.Save('${esc(outJpgPath)}', [System.Drawing.Imaging.ImageFormat]::Jpeg)`,
    '  $bmp.Dispose()',
    '} finally {',
    '  [TagHitShellThumb]::DeleteObject($hbm) | Out-Null',
    '}',
  ].join('\n')

  const encoded = Buffer.from(ps, 'utf16le').toString('base64')
  const ok = await runWithTimeout(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
    15000
  )
  return ok && fileReady(outJpgPath)
}

export async function extractVideoThumbnail(filePath: string, outJpgPath: string): Promise<boolean> {
  mkdirSync(dirname(outJpgPath), { recursive: true })
  if (await extractWithFfmpeg(filePath, outJpgPath)) return true
  return extractWithWindowsShell(filePath, outJpgPath)
}
