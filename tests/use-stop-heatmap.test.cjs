const test = require('node:test')
const assert = require('node:assert/strict')
const { JSDOM } = require('jsdom')
const { act, createElement } = require('react')
const dom = new JSDOM()
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = require('react-dom/client')
const { useStopHeatmap } = require('../lib/hooks/use-stop-heatmap.ts')
const A = {mode: 'safety', types: ['b','a'], hours: 24, at: null}
const B = {...A, hours: 48}
function harness(t) {
  const calls = [], frames = []
  const load = (request, until, signal) => new Promise((resolve, reject) => calls.push({request, until, signal, resolve, reject}))
  function Probe({request}) { frames.push(useStopHeatmap(request, load)); return null }
  const root = createRoot(document.createElement('div'))
  t.after(() => act(() => root.unmount()))
  return {calls, frames, render(request) { act(() => root.render(createElement(Probe, {request}))) },
    done(i, n) { return act(async () => calls[i].resolve({status: calls[i].request.mode, data: n})) },
    fail(i) { return act(async () => calls[i].reject(Error('offline'))) }, get view() { return frames.at(-1) }}
}
test('period misses keep the previous window; A/B/A uses A on the first render without a request', async t => {
  const h = harness(t); h.render(A); await h.done(0, 10); h.render(B)
  assert.equal(h.view.shown.request.hours, 24); assert.equal(h.view.loading, true)
  await h.done(1, 20); const frames = h.frames.length; h.render({...A, types: ['a','b','a']})
  assert.equal(h.frames[frames].shown.result.data, 10); assert.equal(h.calls.length, 2)
  h.render({...B, hours: 168}); assert.equal(h.view.shown.result.data, 10)
  await h.fail(2); assert.equal(h.view.error, true); assert.equal(h.view.loading, false); assert.equal(h.view.shown.result.data, 10)
})
test('late completions, different filters, snapshots, modes and disabled layers cannot borrow incompatible results', async t => {
  const h = harness(t); h.render(A); await h.done(0, 1); h.render(B); h.render({...A, types: ['b']}); assert.equal(h.view.shown, null)
  await h.done(1, 2); assert.equal(h.view.shown, null)
  h.render({...A, mode: 'occupancy', at: 123}); await h.done(3, 3)
  h.render({...A, mode: 'occupancy', at: 456}); assert.equal(h.view.shown, null)
  h.render({...A, mode: 'occupancy', types: [], at: 123}); assert.equal(h.view.shown.result.data, 3); assert.equal(h.calls.length, 5)
  h.render(null); assert.equal(h.view.shown, null); await h.fail(4); assert.equal(h.view.error, false)
})
test('live cache hit polls at original expiry, retains data on refresh failure and retries', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'], now: 1000}); const h = harness(t)
  h.render(A); await h.done(0, 1); act(() => t.mock.timers.tick(240000)); h.render(B); h.render(A)
  act(() => t.mock.timers.tick(59999)); assert.equal(h.calls.length, 2)
  act(() => t.mock.timers.tick(1)); assert.equal(h.calls.length, 3); assert.equal(h.view.loading, true); assert.equal(h.view.shown.result.data, 1)
  await h.fail(2); assert.equal(h.view.error, true); assert.equal(h.view.shown.result.data, 1)
  act(() => t.mock.timers.tick(300000)); await h.done(3, 9); assert.equal(h.view.error, false); assert.equal(h.view.shown.result.data, 9)
})
test('an expired live hit displays immediately and revalidates without overlapping a slow poll', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout'], now:1000})
  const h = harness(t)
  h.render(A); await h.done(0, 1); h.render({...A, at:500}); await h.done(1, 2)
  act(() => t.mock.timers.tick(300001)); h.render(A)
  assert.equal(h.view.shown.result.data, 1); assert.equal(h.view.loading, true)
  assert.equal(+h.calls[2].until, 301001); await h.done(2, 3)
  act(() => t.mock.timers.tick(300000)); assert.equal(h.calls.length, 4)
  act(() => t.mock.timers.tick(300000)); assert.equal(h.calls.length, 4)
  assert.equal(h.view.shown.result.data, 3)
})
test('historical snapshots do not poll; oldest snapshot is evicted', async t => {
  t.mock.timers.enable({apis:['Date','setTimeout']}); const h = harness(t)
  for(let i=0;i<17;i++) { h.render({...A, at:i}); await h.done(i,i) }
  act(() => t.mock.timers.tick(900000)); assert.equal(h.calls.length,17)
  h.render({...A, at:1}); assert.equal(h.view.shown.result.data,1); h.render({...A, at:0}); assert.equal(h.calls.length,18)
})
