import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { verifyOne, verifyRecent } from '../lib/verify.mjs'

const root = mkdtempSync(join(tmpdir(), 'bili-verify-'))
const realFetch = globalThis.fetch
after(() => {
  globalThis.fetch = realFetch
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
})

const BV = 'BV1abcdefghi'
const record = { bv: BV, rpid: 123456789, root: 0 }
const headers = { Cookie: 'SESSDATA=test' }
const response = (body) => ({ text: async () => JSON.stringify(body) })
const view = { code: 0, data: { aid: 42, owner: { mid: 7 }, title: '测试' } }

test('匿名可见才算公开，命中后不再用登录态重复查', async () => {
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options })
    if (String(url).includes('/view?')) return response(view)
    return response({ code: 0, data: { replies: [{ rpid: record.rpid, like: 3 }] } })
  }
  const result = await verifyOne(record, { headers })
  assert.equal(result.visible, true)
  assert.equal(result.likes, 3)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].options.headers.Cookie, undefined)
})

test('匿名不可见但登录态可见是审核中，不再误判公开', async () => {
  const calls = []
  globalThis.fetch = async (url, options) => {
    calls.push({ url: String(url), options })
    if (String(url).includes('/view?')) return response(view)
    if (options.headers.Cookie) return response({ code: 0, data: { replies: [{ rpid: record.rpid, like: 0 }] } })
    return response({ code: 0, data: { replies: [] } })
  }
  const result = await verifyOne(record, { headers })
  assert.equal(result.visible, false)
  assert.equal(result.pending, true)
  assert.match(result.how, /仅本人可见/)
  assert.equal(calls.length, 3)
})

test('复核优先表格记录并按 rpid 去重，非表格小结不重复消耗请求', async () => {
  const stateDir = join(root, 'state')
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(join(stateDir, 'bili_credential.json'), JSON.stringify({ sessdata: 'x', bili_jct: 'y', buvid3: 'z' }))
  const line = `| ${BV} | ${record.rpid} | 已评论 |`
  writeFileSync(join(stateDir, 'seen.md'), `${line}\n- ${BV} 987654321 本轮小结\n${line}\n`)
  writeFileSync(join(stateDir, 'verify-state.json'), JSON.stringify({
    [record.rpid]: { visible: true, how: '顶层·最新一页', at: Date.now() },
  }))
  const calls = []
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    if (String(url).includes('/view?')) return response(view)
    return response({ code: 0, data: { replies: [{ rpid: record.rpid, like: 1 }] } })
  }
  const result = await verifyRecent(stateDir)
  assert.equal(result.checked.length, 1)
  assert.equal(result.skipped, 0, '旧版登录态可见记录不能直接跳过匿名复核')
  assert.equal(result.checked[0].rpid, record.rpid)
  assert.equal(calls.filter((url) => url.includes('/reply/main')).length, 1)
})
