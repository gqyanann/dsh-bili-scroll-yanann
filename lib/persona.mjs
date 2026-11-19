/**
 * 人设来源：**跟主会话同一份**。
 *
 * 背景：值班轮跑在一个独立的最小 profile 里，主会话那套「人设」是木偶记忆（dsh-puppet-memory）
 * 每轮注入给主会话的（~/.dsh/memory/behavior/persona.md + core.md），值班轮拿不到。
 * 以前的变通是让用户把「人设提示词」填成一个文件路径（多半是 ~/.dsh/memory/PERSONA.md，
 * 那是别的插件导出的快照 ⇒ 会漂、会旧）。现在默认直接读木偶记忆的正本，主会话那边改了，
 * 这一轮刷B站立刻跟着变，不用手工同步。
 *
 * 读不到就返回空（退化成原来的行为：用「人设提示词」框里的内容，没有就中性说话）。
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** 木偶记忆的正本文件（按顺序拼；顺序 = 身份 → 核心卡 → 规则） */
export const MEMORY_PERSONA_FILES = [
  ['人设', 'persona.md'],
  ['核心', 'core.md'],
  ['规则', 'core-rules.md'],
]

/** 记忆家目录：默认 ~/.dsh/memory；BILI_DUTY_MEMORY_DIR 可覆盖（排障/换机器用） */
export function memoryDir(env = process.env) {
  const override = String(env.BILI_DUTY_MEMORY_DIR || '').trim()
  if (override) return override
  const home = String(env.USERPROFILE || env.HOME || '').trim()
  return home ? join(home, '.dsh', 'memory') : ''
}

/**
 * 读出主会话那份人设的正本。
 * @returns {{ text: string, files: string[], missing: string[] }}
 */
export function readMemoryPersona(env = process.env) {
  const out = { text: '', files: [], missing: [] }
  const base = join(memoryDir(env), 'behavior')
  if (!base) return out
  const parts = []
  for (const [label, name] of MEMORY_PERSONA_FILES) {
    const p = join(base, name)
    try {
      if (!existsSync(p) || !statSync(p).isFile()) { out.missing.push(p); continue }
      const t = readFileSync(p, 'utf8').trim()
      if (!t) { out.missing.push(p); continue }
      parts.push('【' + label + '】\n' + t)
      out.files.push(p)
    } catch { out.missing.push(p) }
  }
  out.text = out.files.length ? parts.join('\n\n') : ''
  return out
}

/**
 * 把「主会话的人设」和「设置里那份人设」拼成这一轮送的文本。
 * 主会话那份在前（它是正本）；设置里那份在后（通常是 B站 平台注记/台词库，补充用）。
 * @returns {{ text: string, fromCfg: boolean }}
 */
export function composePersona(memoryText, cfgText) {
  const mem = String(memoryText || '').trim()
  const own = String(cfgText || '').trim()
  if (!mem && !own) return { text: '', fromCfg: false }
  const blocks = []
  if (mem) blocks.push('下面这份是**你和主会话同一个我**的人设（主人写的那份，原样）——\n\n' + mem)
  if (own) blocks.push((mem ? '另外，下面是给 B站 这边单独补的注记（平台习惯/台词库之类，跟上面不冲突时都算数）——\n\n' : '') + own)
  return { text: blocks.join('\n\n---\n\n'), fromCfg: Boolean(own) }
}
