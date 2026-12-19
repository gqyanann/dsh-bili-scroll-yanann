// node --test test/
// 2.5.6 三个新字段的覆盖：human-tone 人味块 / keywordMode 关键词用法 / modelEffort 思考档位。
// 用桩 ctx 跑真实的 index.js（和 pinned-model.test.mjs 同一个做法），数据全合成、不联网。
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectHumanTone, humanToneText, humanToneBlock } from '../lib/human-tone.mjs'

// ── human-tone 是纯 lib，先单独测（不依赖宿主）──
test('humanToneText：空 parts ⇒ 空串；有 parts ⇒ 头 + 内容 + 尾', () => {
  assert.equal(humanToneText({ parts: [] }), '')
  const t = humanToneText({ parts: ['第一段', '第二段'] })
  assert.ok(t.includes('=== 写作的人味要求（评论 / 私信按这个写，日报不受这条管）==='))
  assert.ok(t.includes('第一段'))
  assert.ok(t.includes('第二段'))
  assert.ok(t.includes('⚠️ 评论和私信是公开文字'))
})

test('humanToneBlock 恒非空（tone 有兜底，不会让值班轮开天窗）', () => {
  const b = humanToneBlock()
  assert.ok(b.length > 0)
  assert.ok(b.includes('写作的人味要求'))
})

test('collectHumanTone：4 源、60 秒缓存同一份', () => {
  const a = collectHumanTone()
  const b = collectHumanTone()
  assert.strictEqual(a, b, '60 秒内两次调用应是同一份缓存')
  assert.ok(Array.isArray(a.parts), 'parts 是数组')
  assert.equal(a.sources.length + a.missing.length, 4, '4 个源要么命中、要么记进 missing')
})

// ── 下面用桩 ctx 跑真实 index.js，测 /config 钳制 + 提示词接线 ──
const root = mkdtempSync(join(tmpdir(), 'bili-256-'))
const realDshHome = process.env.DSH_HOME
process.env.DSH_HOME = join(root, 'import-home')
const { apply } = await import('../index.js').finally(() => {
  if (realDshHome === undefined) delete process.env.DSH_HOME
  else process.env.DSH_HOME = realDshHome
})

// 假 dsh：只把这一轮收到的提示词（最后一个 argv）存下来，供测试断言；不联网、不写报告
const fakeDsh = join(root, 'fake-dsh.mjs')
writeFileSync(fakeDsh, 'import { writeFileSync } from "node:fs"; import { join } from "node:path"; const home = process.env.BILI_DUTY_HOME; writeFileSync(join(home, "prompt.txt"), String(process.argv[process.argv.length - 1] ?? "")); process.exit(0);')

const strayFetches = []
globalThis.fetch = async (url) => { strayFetches.push(String(url)); throw new Error('这个测试不该联网：' + url) }

const disposers = []
after(() => {
  for (const d of disposers) { try { d() } catch { /* 收摊 */ } }
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
  assert.deepEqual(strayFetches, [])
})

function startHost(cfg = {}) {
  const home = mkdtempSync(join(root, 'home-'))
  const stateDir = join(home, 'bili-duty')
  mkdirSync(join(stateDir, 'out'), { recursive: true })
  writeFileSync(join(stateDir, 'config.json'), JSON.stringify({
    dshBin: fakeDsh, dmWatch: false, manualCooldownMin: 0, dmUid: 12345, pythonPath: join(root, 'no-such-python'), ...cfg,
  }))
  let handler = null
  apply({
    get: (k) => (k === 'dshHomePath' ? (...seg) => join(home, ...seg) : undefined),
    effect: (fn) => { const d = fn(); if (typeof d === 'function') disposers.push(d) },
    tools: { register: () => () => {} },
    webServer: { register: (r) => { handler = r.handler; return () => {} } },
  }, {})
  const call = (method, path, body) => new Promise((resolve, reject) => {
    const buf = body != null ? Buffer.from(JSON.stringify(body)) : Buffer.alloc(0)
    const req = {
      method, url: path, headers: {},
      on: (ev, cb) => {
        if (ev === 'data') { if (buf.length) cb(buf) }
        else if (ev === 'end') cb()
      },
    }
    handler(req, { writeHead: () => {}, end: (s) => resolve(JSON.parse(s)) }).catch(reject)
  })
  const logFile = join(stateDir, 'duty.log')
  const roundsDone = () => { try { return readFileSync(logFile, 'utf8').split('刷B站结束（').length - 1 } catch { return 0 } }
  return {
    stateDir,
    call,
    status: () => call('GET', '/api/bili-duty/status'),
    async round() {
      const before = roundsDone()
      const r = await call('POST', '/api/bili-duty/run')
      assert.equal(r.started, true, JSON.stringify(r))
      const deadline = Date.now() + 30_000
      while (roundsDone() === before) {
        assert.ok(Date.now() < deadline, '这一轮 30 秒还没结束')
        await new Promise((f) => setTimeout(f, 20))
      }
      return readFileSync(join(stateDir, 'prompt.txt'), 'utf8')
    },
  }
}

test('keywordMode 钳制：fixed 留、乱值回 llm（/config 与 /status 一个口径）', async () => {
  const h = startHost()
  let r = await h.call('POST', '/api/bili-duty/config', { keywordMode: 'fixed' })
  assert.equal(r.config.keywordMode, 'fixed')
  assert.equal((await h.status()).config.keywordMode, 'fixed')
  r = await h.call('POST', '/api/bili-duty/config', { keywordMode: 'nope' })
  assert.equal(r.config.keywordMode, 'llm')
  assert.equal((await h.status()).config.keywordMode, 'llm')
})

test('modelEffort 钳制：五档留、乱值回空', async () => {
  const h = startHost()
  for (const e of ['off', 'low', 'medium', 'high', 'max']) {
    const r = await h.call('POST', '/api/bili-duty/config', { modelEffort: e })
    assert.equal(r.config.modelEffort, e, e)
  }
  const r = await h.call('POST', '/api/bili-duty/config', { modelEffort: 'nope' })
  assert.equal(r.config.modelEffort, '')
  assert.equal((await h.status()).config.modelEffort, '')
})

test('humanTone 钳制：布尔化（false/0 关、非空串开）', async () => {
  const h = startHost()
  let r = await h.call('POST', '/api/bili-duty/config', { humanTone: false })
  assert.equal(r.config.humanTone, false)
  r = await h.call('POST', '/api/bili-duty/config', { humanTone: 0 })
  assert.equal(r.config.humanTone, false)
  r = await h.call('POST', '/api/bili-duty/config', { humanTone: 'x' })
  assert.equal(r.config.humanTone, true)
})

test('空值保护：modelProvider/modelName/modelEffort 是合法空值，能显式清空', async () => {
  const h = startHost()
  await h.call('POST', '/api/bili-duty/config', { modelProvider: 'custom-gw', modelName: 'gw-model', modelEffort: 'high' })
  assert.equal((await h.status()).config.modelProvider, 'custom-gw')
  const r = await h.call('POST', '/api/bili-duty/config', { modelProvider: '', modelName: '', modelEffort: '' })
  assert.equal(r.config.modelProvider, '')
  assert.equal(r.config.modelName, '')
  assert.equal(r.config.modelEffort, '')
  assert.equal((await h.status()).config.modelProvider, '')
})

test('关键词用法 fixed：prompt 里原样带关键词，不写"按语义拆"', async () => {
  const h = startHost({ keywords: ['大模型 论文'], keywordMode: 'fixed' })
  const prompt = await h.round()
  assert.ok(prompt.includes('原样'), 'fixed 模式要写"原样"')
  assert.ok(prompt.includes('大模型 论文'), 'fixed 模式要原样带上关键词')
  assert.ok(!prompt.includes('按语义'), 'fixed 模式不该让模型拆词')
})

test('关键词用法 llm（默认）：prompt 里让模型按语义拆 2~4 组', async () => {
  const h = startHost({ keywords: ['大模型 论文'] })
  const prompt = await h.round()
  assert.ok(prompt.includes('按语义'), 'llm 模式要写"按语义"')
  assert.ok(prompt.includes('2~4 组'), 'llm 模式要写 2~4 组')
})

test('人味块：humanTone 默认开 ⇒ prompt 里有人味块；关掉 ⇒ 没有', async () => {
  {
    const h = startHost({ humanTone: false })
    const prompt = await h.round()
    assert.ok(!prompt.includes('写作的人味要求'), '关掉后 prompt 不应含人味块')
  }
  {
    const h = startHost()
    const prompt = await h.round()
    assert.ok(prompt.includes('写作的人味要求'), '开着时 prompt 应含人味块')
  }
})

test('UP 订阅池默认关：名单还在也不下发 UP 工具、不写进提示词', async () => {
  const h = startHost({ upList: '123456\n精确昵称' })
  const prompt = await h.round()
  assert.ok(!prompt.includes('UP 订阅池已开'))
  const overlay = readFileSync(join(h.stateDir, 'headless-overlay.yml'), 'utf8')
  assert.ok(!overlay.includes('bili_up_feed'))
})

test('UP 订阅池开启且名单非空：提示词与白名单同步放开', async () => {
  const h = startHost({ upFeed: true, upList: '123456\n精确昵称' })
  const prompt = await h.round()
  assert.ok(prompt.includes('UP 订阅池已开'))
  assert.ok(prompt.includes('bili_up_feed'))
  assert.ok(prompt.includes('精确昵称'))
  assert.ok(prompt.includes('不等于质量保证'))
  const overlay = readFileSync(join(h.stateDir, 'headless-overlay.yml'), 'utf8')
  assert.ok(overlay.includes('bili_up_feed'))
})

test('UP 名单：限制 4000 字，显式 clear 可以清空', async () => {
  const h = startHost()
  let r = await h.call('POST', '/api/bili-duty/config', { upFeed: true, upList: 'x'.repeat(4100) })
  assert.equal(r.config.upFeed, true)
  assert.equal(r.config.upList.length, 4000)
  r = await h.call('POST', '/api/bili-duty/config', { upList: '', clear: ['upList'] })
  assert.equal(r.config.upList, '')
})

