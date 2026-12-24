// tsx 直跑 scripts/*.mts 回归脚本时的 'server-only' 重定向 hook。
// 用法 (必须在项目根运行):
//   pnpm exec tsx --import ./scripts/tsx-server-only-hook.mts scripts/<script>.mts
// 原理: patch CJS loader 的静态方法 Module._resolveFilename, 把 'server-only' 的
// 解析结果重定向到本目录的空 shim (scripts/server-only-shim.cjs), 使 lib/*.ts 顶部的
// import 'server-only' 在 Node 直跑环境下无害 (Next 以外没有该包, 原样解析会 ERR_MODULE_NOT_FOUND)。
// 说明: tsx 对无 "type": "module" 的包内 .ts 按 CJS 走 require → 命中本 patch。
import Module from 'node:module'

declare module 'node:module' {
  namespace Module {
    /** Node CJS loader 内部静态方法 (公开类型未声明, 此处仅补 patch 所需形状) */
    function _resolveFilename(request: string, parent: unknown, isMain?: boolean, options?: unknown): string
  }
}

const shimUrl = new URL('./server-only-shim.cjs', import.meta.url)
// Windows: file:///D:/... 的 pathname 形如 /D:/..., 必须去掉开头斜杠还原盘符路径
const shimPath = decodeURIComponent(shimUrl.pathname).replace(/^\/+/, '')

const originalResolve = Module._resolveFilename
Module._resolveFilename = (request, parent, isMain, options) => {
  if (request === 'server-only') return shimPath
  return originalResolve(request, parent, isMain, options)
}
