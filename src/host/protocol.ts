/**
 * taghit-file:// 本地文件协议（字节闸门 · 媒体侧）。
 *
 * 渲染层（contextIsolation，无 Node）经此 URL 安全加载本地媒体——图片/音视频预览
 * 不走 IPC 窄桥，直接由 <img>/<video>/<audio> 抓取本协议。
 * 移植自 0.1（freeze src/main/protocol.ts），白名单改从 Store 端口查询（不再裸 SQL）：
 * 仅放行各工作区已挂载来源根 + userData 下的文件，防任意路径读取。
 * **白名单裁决在 host/pathGate.ts**（拖出交付与字节读取共用同一实现，不各写一份）。
 */

import { net, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { normalize } from 'node:path'
import { createReadStream, statSync } from 'node:fs'
import { Readable } from 'node:stream'
import { isPathAllowed } from './pathGate.ts'
import { TAGHIT_PLUGIN_SCHEME } from './pluginProtocol.ts'
import type { AppServices } from '../application/index.ts'

export const TAGHIT_FILE_SCHEME = 'taghit-file'

/** 必须在 app ready 前调用：注册特权 scheme。 */
export function registerPrivilegedSchemes(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: TAGHIT_FILE_SCHEME,
      // 注意：必须是 opaque（不能设 standard）。
      // 已实测：standard:true + 空 host 的 URL（taghit-file:///C%3A/...）不会被路由到 handler，
      // <img> 加载必失败。opaque 形态才能被渲染层正确加载。
      // corsEnabled：配合 ACAO 响应头，让渲染层 fetch / <video> 抓帧时 canvas 不被污染。
      privileges: { secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
    },
    {
      // 插件模块协议（D48）：**standard 必须开**——ES 模块动态 import 只认标准 scheme
      // （opaque 形态报 Failed to fetch，真机 dev 实测）；与 taghit-file 的 opaque 结论
      // 不冲突：那个失败场景是空 host URL（taghit-file:///C%3A/...），本协议寻址段在
      // host 位（taghit-plugin://<id>/<path>），路由正常。非特殊 scheme 不做 host 小写化，
      // 插件 id 大小写保住；相对导入解析（bundle 内部 chunk）也依赖 standard。
      scheme: TAGHIT_PLUGIN_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true },
    },
  ])
}

/** 常见媒体 MIME（Range 响应需正确类型，视频元素依赖它完成解封装） */
const MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  avi: 'video/x-msvideo',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  flac: 'audio/flac',
  ogg: 'audio/ogg',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  avif: 'image/avif',
  ico: 'image/x-icon',
}

function mimeFor(file: string): string {
  const dot = file.lastIndexOf('.')
  const ext = dot >= 0 ? file.slice(dot + 1).toLowerCase() : ''
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

/**
 * 白名单：全部工作区的来源根 + userData（缩略图落点）。
 * 实现在 host/pathGate.ts（与拖出交付共用；缓存/失效规则见那里）。
 */

/** 从 opaque URL 原始字符串提取本地路径：taghit-file:///C%3A/Users/... → C:\Users\...
 *  解码失败（文件名含裸 % 等畸形编码）→ null，由调用方 400 拒绝——不抛错炸 handler（审计 #5 小项）。 */
function extractPath(rawUrl: string): string | null {
  const stripped = rawUrl
    .replace(/^[a-z][a-z0-9+.-]*:\/\/+/, '')
    .replace(/^[a-z][a-z0-9+.-]*:/, '')
    .replace(/^\/+/, '')
  try {
    return normalize(decodeURIComponent(stripped))
  } catch {
    return null
  }
}

/** app ready 后调用：注册协议 handler（白名单 + Range 切片 + CORS）。 */
export function registerTaghitFileProtocol(services: AppServices): void {
  protocol.handle(TAGHIT_FILE_SCHEME, async (request) => {
    const normalized = extractPath(request.url)
    if (normalized == null) {
      console.warn(`[protocol] URL 解码失败（畸形编码，拒绝）：${request.url}`)
      return new Response('bad request', { status: 400 })
    }
    if (!(await isPathAllowed(services, normalized))) {
      console.warn(`[protocol] 拒绝访问路径: ${normalized}`)
      return new Response('forbidden', { status: 403 })
    }

    // Range 请求：206 切片（音视频 seek 关键，避免整文件传输）
    const range = request.headers.get('range')
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range)
      if (m) {
        try {
          const size = statSync(normalized).size
          const start = m[1] ? parseInt(m[1], 10) : 0
          let end = m[2] ? parseInt(m[2], 10) : size - 1
          if (Number.isNaN(start) || start >= size) {
            return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${size}` } })
          }
          end = Math.min(end, size - 1)
          const headers: Record<string, string> = {
            'Content-Range': `bytes ${start}-${end}/${size}`,
            'Accept-Ranges': 'bytes',
            'Content-Length': String(end - start + 1),
            'Access-Control-Allow-Origin': '*',
            'Content-Type': mimeFor(normalized),
          }
          const stream = Readable.toWeb(createReadStream(normalized, { start, end })) as ReadableStream
          return new Response(stream, { status: 206, headers })
        } catch {
          // stat 失败（文件已消失等）→ 走默认返回，由 net.fetch 处理错误
        }
      }
    }

    // 默认：整文件流式返回 + CORS 头
    const res = await net.fetch(pathToFileURL(normalized).toString())
    const headers = new Headers(res.headers)
    headers.set('Access-Control-Allow-Origin', '*')
    headers.set('Accept-Ranges', 'bytes')
    return new Response(res.body, { status: res.status, headers })
  })
}
