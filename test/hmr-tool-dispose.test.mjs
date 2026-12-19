import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'bili-hmr-'))
const savedDshHome = process.env.DSH_HOME
process.env.DSH_HOME = root
const { apply } = await import('../index.js')
if (savedDshHome === undefined) delete process.env.DSH_HOME
else process.env.DSH_HOME = savedDshHome

test('HMR dispose 先注销全部工具，再次 apply 不会撞同名注册', (t) => {
  const home = join(root, 'home')
  const stateDir = join(home, 'bili-duty')
  mkdirSync(stateDir, { recursive: true })
  writeFileSync(join(stateDir, 'config.json'), JSON.stringify({
    dmWatch: false,
    pythonPath: join(root, 'no-such-python'),
  }))

  const active = new Map()
  const cleanups = []
  const ctx = {
    get: (key) => key === 'dshHomePath' ? (...segments) => join(home, ...segments) : undefined,
    effect: (fn) => {
      const dispose = fn()
      if (typeof dispose === 'function') cleanups.push(dispose)
    },
    tools: {
      register: (tool) => {
        assert.ok(!active.has(tool.name), `重复注册 ${tool.name}`)
        active.set(tool.name, tool)
        return () => active.delete(tool.name)
      },
    },
    webServer: { register: () => () => {} },
  }
  const dispose = () => {
    for (const cleanup of cleanups.splice(0)) cleanup()
  }

  apply(ctx, {})
  assert.ok(active.has('bili_run'))
  assert.ok(active.has('bili_config'))
  const count = active.size

  dispose()
  assert.equal(active.size, 0)

  apply(ctx, {})
  assert.equal(active.size, count)
  t.after(() => {
    dispose()
    rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  })
})
