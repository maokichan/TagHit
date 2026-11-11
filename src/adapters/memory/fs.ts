/**
 * 内存文件系统（FileSystem 端口实现）：扫描用例的确定性校准替身，不触真实磁盘。
 *
 * 规格：路径（正斜杠归一）→ 文件内容（UTF-8 字符串）或 'dir'（显式目录）。
 * 目录的父链自动补全为 dir；未显式声明的中间目录同样存在（可被 walk/stat 命中）。
 * 时间固定（T0）；遍历按路径名升序输出以保证确定性。
 */

import type { FileSystem, FsEntry, FsStat } from '../../ports/filesystem.ts'
import { isUnderDir } from '../../domain/paths.ts'
import { sampleHash } from '../sample-hash.ts'

export type MemoryFsSpec = Readonly<Record<string, string | 'dir'>>

/** 可选的故障注入（校准用）：声明"不可读"的目录，walk 对其产出 kind='error' 条目。 */
export interface MemoryFsOptions {
  unreadable?: readonly string[]
  /**
   * 声明"读不到"的文件：walk 照常列出、stat 报存在，但 hash/readHead reject（权限/IO 失败的等价物）。
   * 用于校准**文件级容错**——单文件失败不得让整次扫描回滚，也不得被当"已消失"。
   */
  badFiles?: readonly string[]
  /**
   * 声明"遍历后已消失"的文件：walk 照常列出，但 stat 报不存在（walk 与 stat 之间的竞态等价物）。
   * 与 badFiles 的区别是语义：这一种确实消失了，应交给消失判定按策略处理。
   */
  ghostFiles?: readonly string[]
  /**
   * 声明"判定时刻读不到"的文件：walk 照常列出，但 stat 报 unreadable（存否不可判定的等价物）。
   * 与 badFiles 的区别：badFiles 是采集期 hash/readHead 失败，这一种是 stat 本身读不到——
   * 校准「消失判定把 unreadable 退出判定」（D24：读不到 ≠ 已消失，宁误保留不误删）。
   */
  unreadableFiles?: readonly string[]
}

const T0 = '2026-09-05T00:00:00.000Z'

function normalize(p: string): string {
  const out = p.replaceAll('\\', '/')
  return out.length > 1 && out.endsWith('/') ? out.slice(0, -1) : out
}

export class MemoryFileSystem implements FileSystem {
  /** path → 文件字节 | null（目录）。父目录链已补全。 */
  private readonly entries: Map<string, Uint8Array | null>
  /** 注入的不可读路径（归一化）：walk 跳过其子树并产出 error 条目。 */
  private readonly unreadable: Set<string>
  /** 注入的读不到文件（归一化）：stat 报存在，hash/readHead reject。 */
  private readonly badFiles: Set<string>
  /** 注入的消失文件（归一化）：walk 会列出，stat 报不存在。 */
  private readonly ghostFiles: Set<string>
  /** 注入的判定时刻读不到文件（归一化）：walk 会列出，stat 报 unreadable。 */
  private readonly unreadableFiles: Set<string>

  constructor(spec: MemoryFsSpec, options: MemoryFsOptions = {}) {
    this.entries = new Map()
    this.unreadable = new Set((options.unreadable ?? []).map(normalize))
    this.badFiles = new Set((options.badFiles ?? []).map(normalize))
    this.ghostFiles = new Set((options.ghostFiles ?? []).map(normalize))
    this.unreadableFiles = new Set((options.unreadableFiles ?? []).map(normalize))
    for (const [raw, value] of Object.entries(spec)) {
      const path = normalize(raw)
      this.ensureParents(path)
      this.entries.set(path, value === 'dir' ? null : new TextEncoder().encode(value))
    }
  }

  async *walk(root: string): AsyncIterable<FsEntry> {
    const prefix = normalize(root)
    if (!this.entries.has(prefix) || this.entries.get(prefix) !== null) {
      yield { path: prefix, kind: 'error', message: '目录不存在或不是目录' }
      return
    }
    yield* this.walkDir(prefix)
  }

  private async *walkDir(dir: string): AsyncGenerator<FsEntry> {
    if (this.unreadable.has(dir)) {
      yield { path: dir, kind: 'error', message: 'EACCES（注入）' }
      return
    }
    const childPrefix = `${dir}/`
    // 只取**直接**子项（含 '/' 的更深层由递归负责）——否则每条子孙会被父层与递归各产出一次
    const paths = [...this.entries.keys()]
      .filter((p) => p.startsWith(childPrefix) && !p.slice(childPrefix.length).includes('/'))
      .sort()
    for (const path of paths) {
      const value = this.entries.get(path)!
      if (value !== null) {
        yield { path, kind: 'file' }
        continue
      }
      yield { path, kind: 'dir' }
      yield* this.walkDir(path)
    }
  }

  async stat(path: string): Promise<FsStat> {
    const p = normalize(path)
    if (this.unreadableFiles.has(p)) {
      return { status: 'unreadable', message: 'EACCES（注入）' } // 注入：判定时刻读不到，存否不可判定
    }
    if (this.ghostFiles.has(p)) return { status: 'absent' } // 注入：遍历后消失
    const value = this.entries.get(p)
    if (value === undefined) return { status: 'absent' }
    if (value === null) return { status: 'exists', kind: 'dir', modifiedAt: T0 }
    return {
      status: 'exists',
      kind: 'file',
      size: value.byteLength,
      modifiedAt: T0,
    }
  }

  async readHead(path: string, maxBytes: number): Promise<Uint8Array> {
    const p = normalize(path)
    const value = this.entries.get(p)
    if (value === undefined || value === null) {
      throw new Error(`MemoryFileSystem: 文件不存在（${path}）`)
    }
    if (this.badFiles.has(p)) throw new Error(`MemoryFileSystem: 读取失败（注入 EIO）（${path}）`)
    return value.subarray(0, maxBytes)
  }

  async hash(path: string): Promise<string> {
    const p = normalize(path)
    const value = this.entries.get(p)
    if (value === undefined || value === null) {
      throw new Error(`MemoryFileSystem: 文件不存在（${path}）`)
    }
    if (this.badFiles.has(p)) throw new Error(`MemoryFileSystem: 读取失败（注入 EIO）（${path}）`)
    return sampleHash(value)
  }

  async rename(from: string, to: string): Promise<void> {
    const src = normalize(from)
    const dst = normalize(to)
    const value = this.entries.get(src)
    if (value === undefined) throw new Error(`MemoryFileSystem: 路径不存在（${from}）`)
    if (this.entries.has(dst)) throw new Error(`MemoryFileSystem: 目标已存在（${to}）`)
    if (value === null && isUnderDir(src, dst)) {
      throw new Error(`MemoryFileSystem: 目录不能移入自身子树（${from} → ${to}）`)
    }
    const dstParent = dst.slice(0, dst.lastIndexOf('/'))
    if (this.entries.get(dstParent) !== null) {
      throw new Error(`MemoryFileSystem: 目标父目录不存在（${to}）`)
    }
    // 目录：连同子树整体搬迁
    if (value === null) {
      const srcPrefix = `${src}/`
      for (const [p, v] of [...this.entries]) {
        if (p.startsWith(srcPrefix)) {
          this.entries.delete(p)
          this.entries.set(`${dst}/${p.slice(srcPrefix.length)}`, v)
        }
      }
    }
    this.entries.delete(src)
    this.entries.set(dst, value)
  }

  private ensureParents(path: string): void {
    const parts = path.split('/')
    let acc = ''
    for (let i = 0; i < parts.length - 1; i++) {
      acc = acc === '' ? parts[i] : `${acc}/${parts[i]}`
      if (!this.entries.has(acc)) this.entries.set(acc, null)
    }
  }
}

/** 便捷工厂：给定 路径 → 内容/'dir' 规格创建内存文件系统（可注入不可读目录）。 */
export function createMemoryFileSystem(spec: MemoryFsSpec, options: MemoryFsOptions = {}): FileSystem {
  return new MemoryFileSystem(spec, options)
}
