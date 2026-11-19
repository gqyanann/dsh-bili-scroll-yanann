/**
 * 把「主 profile 里接的模型」临时接进值班轮 —— 纯逻辑 + 少量文件读，不碰宿主服务，方便单测。
 *
 * 背景（2.5.3）：值班轮跑的是插件自己铺的 `bili-duty` 最小 profile，里面只有
 * dsh-base 自带的那几个 adapter ⇒ 用户在桌面 profile 里接的 hub / 订阅 / pi-ai /
 * siliconflow 这些 provider，在值班轮里一个都没有 ⇒ 一律 NO_ADAPTER、整轮白跑。
 *
 * 两条桥（都在那一轮的一次性 overlay 里，**不改用户的 profile，也不改插件设置**）：
 *   ① **配置桥**：从宿主 profile 的 cordis.patch.yml / cordis.yml 里，把定义了该 provider
 *      的那一块 `llm-*` 配置原样抄进 overlay（典型：llm-pi-ai 的 config.providers，
 *      minekuai / agnes / agnescn / maas 都只靠这一段，不需要装任何包）。
 *   ② **插件桥**：按 provider 归属，把宿主 profile 里装着那个 adapter 的插件包用
 *      `name: file:///…` 插进 overlay（hub 的一大票、订阅的五个、siliconflow、
 *      sensenova-pool、所有 `*-vision`）。包在宿主的 node_modules 里，file:// 直接指过去，
 *      它自己的依赖照旧从宿主那棵树解析 ⇒ 值班 profile 不用 pnpm 装任何东西。
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'

/** hub 注册的那一大批（实验里 llm.listProviders() 实测出来的名字；以后 hub 加了新的，走「全都插」兜底） */
export const HUB_PROVIDERS = [
  'buddy', 'workbuddy', 'lobsterai', 'qoder', 'qodercn', 'trae', 'cline', 'loomy', 'raccoon',
  'minimax', 'minimaxintl', 'gemini', 'autoclaw', 'autoclawintl', 'accio', 'marvis',
  'magicrew', 'magicrewintl', 'astudio', 'modelscope', 'qiniu', 'monkeycode', 'monkeycodeintl',
  'baizhi', 'zcode', 'officeace', 'codely', 'opencode', 'aggregate', 'jet-hub-auto', 'codearts',
]

/** 订阅类（dsh-plugin-subscriptions 注册的五个） */
export const SUBSCRIPTION_PROVIDERS = ['codex', 'claude', 'grok', 'copilot', 'antigravity']

/** 已知的 provider 插件包（按「谁注册了这些 provider」） */
export const KNOWN_PACKAGES = {
  hub: 'dsh-providers-hub',
  subscriptions: 'dsh-plugin-subscriptions',
  siliconflow: '@siliconflow-official/dsh-llm-siliconflow',
  sensenova: 'dsh-sensenova-pool',
  vision: 'dsh-vision-router',
}

/**
 * 这个 provider 归哪些包管 —— 返回包名数组（可能空）。
 *
 * `X-vision` 是 vision-router 在主 provider X 之上派生出来的路由：只插 vision-router
 * 不够（base 不在，派生路由根本不注册，实跑就是 NO_ADAPTER），得把 X 的包也一起插上。
 */
export function ownerPackages(provider) {
  const id = String(provider || '').trim().toLowerCase()
  if (!id) return []
  if (id.endsWith('-vision')) {
    const base = id.slice(0, -7) // 去掉 '-vision'
    return [...new Set([...ownerPackages(base), KNOWN_PACKAGES.vision])]
  }
  if (id === 'vision-http') return [KNOWN_PACKAGES.vision]
  if (SUBSCRIPTION_PROVIDERS.includes(id)) return [KNOWN_PACKAGES.subscriptions]
  if (HUB_PROVIDERS.includes(id)) return [KNOWN_PACKAGES.hub]
  if (id === 'siliconflow') return [KNOWN_PACKAGES.siliconflow]
  if (id === 'sensenova-pool' || id.startsWith('sensenova')) return [KNOWN_PACKAGES.sensenova]
  return []
}

/** 主包名（第一个）——需要"归谁"这个单值的地方用它 */
export function ownerPackage(provider) {
  return ownerPackages(provider)[0] || ''
}

/** 读出 profile 的 patch 文本（cordis.patch.yml 优先，cordis.yml 补在后面；读不到给空串） */
export function readProfilePatch(profileDir) {
  const out = { text: '', blocks: [] }
  if (!profileDir) return out
  for (const f of ['cordis.patch.yml', 'cordis.yml']) {
    try {
      const p = join(profileDir, f)
      if (!existsSync(p) || !statSync(p).isFile()) continue
      const t = readFileSync(p, 'utf8')
      if (!t) continue
      out.text += (out.text ? '\n' : '') + t
      out.blocks.push(...parsePatchBlocks(t))
    } catch { /* 读不到就当没有 */ }
  }
  return out
}

/**
 * 把 yml 切成顶层条目（每块以列 0 的 `- ` 开头）。
 * 只认有 `id:` 的条目；`- insert:` 那种没有 id 的块留着但 id 为空（挑配置时跳过）。
 */
export function parsePatchBlocks(text) {
  const blocks = []
  let cur = null
  for (const line of String(text || '').split(/\r?\n/)) {
    if (/^-(\s|$)/.test(line)) {
      if (cur) blocks.push(cur)
      cur = [line]
    } else if (cur) cur.push(line)
  }
  if (cur) blocks.push(cur)
  return blocks
    .map((lines) => {
      const body = lines.join('\n').replace(/\s+$/, '')
      const m = body.match(/^-\s*id:\s*['"]?([^'"\s#]+)/)
      return { id: m ? m[1] : '', text: body }
    })
    .filter((b) => b.text)
}

/** 这个 id 在 yml 里是不是作为「键」出现的（`  minekuai:` / `"minekuai":`），不是随便出现在值里 */
function mentionsKey(text, id) {
  const esc = String(id).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return new RegExp('(^|\\n)[ \\t]*[\'"]?' + esc + '[\'"]?[ \\t]*:', 'i').test(String(text || ''))
}

/**
 * 挑出定义这个 provider 的配置块：只认 `llm-*` 那几个（agent-default-model / 权限 / 工具类的块
 * 抄过去会改掉值班轮的其它行为，不碰）。
 */
export function pickConfigBlocks(blocks, provider) {
  const id = String(provider || '').trim()
  if (!id) return []
  const seen = new Set()
  const out = []
  for (const b of blocks || []) {
    if (!b?.id || !/^llm-/.test(b.id)) continue
    if (seen.has(b.id)) continue
    if (!mentionsKey(b.text, id)) continue
    seen.add(b.id)
    out.push(b)
  }
  return out
}

/** 从包的 package.json 里找入口文件；找不到给空串 */
export function resolvePackageEntry(nodeModulesDir, pkg) {
  try {
    const dir = join(nodeModulesDir, pkg)
    const pj = join(dir, 'package.json')
    if (!existsSync(pj)) return ''
    let main = ''
    try {
      const j = JSON.parse(readFileSync(pj, 'utf8'))
      const pick = (v) => (typeof v === 'string' ? v : (v && typeof v === 'object'
        ? (v.import || v.default || v.module || v.require || '') : ''))
      main = pick(j.exports?.['.']) || pick(j.exports) || String(j.module || j.main || '')
    } catch { main = '' }
    const candidates = [main, 'lib/index.js', 'index.js', 'lib/public-entry.js', 'public-entry.js']
      .map((s) => String(s || '').replace(/^\.\//, ''))
      .filter(Boolean)
    for (const rel of candidates) {
      const f = join(dir, rel)
      if (existsSync(f) && statSync(f).isFile()) return f
    }
    return ''
  } catch { return '' }
}

/** Windows 路径 → file:// URL（name: 那一栏要的是 URL，不能直接塞盘符路径） */
export function fileUrl(absPath) {
  const p = String(absPath || '').replace(/\\/g, '/')
  if (!p) return ''
  return 'file:///' + (p.startsWith('/') ? p.slice(1) : p)
}

const entryIdOf = (pkg) => 'bridge-' + String(pkg).replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase()

/**
 * 给这一轮的 overlay 出一份桥计划。
 *
 * @param {string} provider 选中的 provider id
 * @param {{ hostProfileDir: string, dutyProfileDir: string, host: {blocks:any[], text:string}, duty: {blocks:any[], text:string} }} env
 * @returns {{ provider: string, blocks: {id:string,text:string}[], inserts: {id:string,pkg:string,url:string}[], alreadyInDuty: boolean, configIds: string[] }|null}
 */
export function planBridge(provider, env) {
  const id = String(provider || '').trim()
  if (!id || !env?.hostProfileDir) return null
  const hostBlocks = env.host?.blocks || []
  const dutyText = env.duty?.text || ''
  const dutyNm = env.dutyProfileDir ? join(env.dutyProfileDir, 'node_modules') : ''
  const hostNm = join(env.hostProfileDir, 'node_modules')

  // `X-vision` 派生路由：base X 的配置块也算数（vision-router 得先看见 X 才会派生）
  const lookupIds = id.endsWith('-vision') ? [id, id.slice(0, -7)] : [id]
  const blocks = []
  const seenBlock = new Set()
  for (const key of lookupIds) {
    for (const b of pickConfigBlocks(hostBlocks, key)) {
      if (seenBlock.has(b.id)) continue
      seenBlock.add(b.id)
      blocks.push(b)
    }
  }
  const blocksById = blocks.map((b) => b.id)

  // —— 插件桥：按归属挑包。归属不明又没有任何配置块认识的 provider，一律不桥，
  //    免得把乱填的名字也说成"能自动接入"、还顺手插一堆用不上的包。
  const pkgs = ownerPackages(id)
  const inserts = []
  let satisfied = blocks.length > 0
  let alreadyInDuty = false
  const seenPkg = new Set()
  for (const name of pkgs) {
    if (!name || seenPkg.has(name)) continue
    seenPkg.add(name)
    // 值班 profile 里已经有这个包（主人自己装过 / 上一版桥留下的）⇒ 不用再插，但它确实在那儿
    if (dutyText.includes(name)) { satisfied = true; alreadyInDuty = true; continue }
    const local = dutyNm ? resolvePackageEntry(dutyNm, name) : ''
    const url = fileUrl(local || resolvePackageEntry(hostNm, name))
    if (!url) continue
    inserts.push({ id: entryIdOf(name), pkg: name, url })
    satisfied = true
  }

  if (!satisfied) return null
  return { provider: id, blocks, inserts, alreadyInDuty, configIds: blocksById }
}
