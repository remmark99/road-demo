const assert = require('node:assert/strict')
const { after, test } = require('node:test')
const { JSDOM } = require('jsdom')
const { act, createElement } = require('react')
require('tsx/cjs')
const { SokolTemperature } = require('../components/map/sokol-temperature.tsx')

const dom = new JSDOM()
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = require('react-dom/client')
after(() => dom.window.close())

function mount(t) {
  const container = document.createElement('div')
  const root = createRoot(container)
  t.after(() => act(() => root.unmount()))
  return {
    render: element => act(() => root.render(element)),
    text: () => container.textContent,
  }
}

const at = '2020-01-01T11:00:00.000Z'
const reading = { temperature: 0, temperatureTime: at, humidity: 75, humidityTime: at }

test('map readout checks each metric against the selected moment, not today', t => {
  const ui = mount(t)
  const render = overrides => ui.render(createElement(SokolTemperature, {
    reading: { ...reading, ...overrides }, at: Date.parse(at),
  }))

  render({ humidityTime: '2020-01-01T11:01:00Z' })
  assert.match(ui.text(), /0,0 °C/)
  assert.doesNotMatch(ui.text(), /75 %/)

  render({ temperatureTime: '2020-01-01T07:00:00Z' })
  assert.match(ui.text(), /75 %/)
  assert.doesNotMatch(ui.text(), /0,0 °C/)
})

test('switching moments clears the badge immediately; only live readings poll', async t => {
  const { useOutdoorClimate } = require('../lib/hooks/use-outdoor-climate.ts')
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const calls = []
  t.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise(resolve => {
    calls.push({ url, signal, reply: (value, status = 200) => resolve(Response.json(value, { status })) })
  }))
  const ui = mount(t)
  function Badge({ moment }) {
    const { reading, loading } = useOutdoorClimate(moment)
    return loading ? 'Загрузка…' : createElement(SokolTemperature, {
      reading, at: moment ? Date.parse(moment) : undefined,
    })
  }
  const select = moment => ui.render(createElement(Badge, { moment }))
  const tick = ms => act(() => t.mock.timers.tick(ms))
  const live = { ...reading, temperature: 20, temperatureTime: new Date().toISOString() }
  select(null)
  assert.equal(calls[0].url, '/api/sokol-temperature')
  await act(async () => calls[0].reply(live))
  assert.match(ui.text(), /20,0 °C/)

  select('2020-01-01T10:58:00.000Z')
  select('2020-01-01T10:59:00.000Z')
  assert.doesNotMatch(ui.text(), /°C|%/)
  tick(500)
  assert.equal(calls.length, 2)
  select(at)
  assert.equal(ui.text(), 'Загрузка…')
  assert.ok(calls[1].signal.aborted)
  tick(500)
  assert.equal(new URL(calls[2].url, 'http://localhost').searchParams.get('at'), at)
  await act(async () => calls[2].reply(reading))
  await act(async () => calls[1].reply({ ...reading, temperature: 99 }))
  assert.match(ui.text(), /0,0 °C/)
  assert.doesNotMatch(ui.text(), /99,0 °C/)
  tick(300000)
  assert.equal(calls.length, 3)

  select('2020-01-01T11:05:00.000Z')
  assert.doesNotMatch(ui.text(), /°C|%/)
  tick(500)
  await act(async () => calls[3].reply({ error: 'unavailable' }, 503))
  assert.doesNotMatch(ui.text(), /Загрузка/)
  assert.doesNotMatch(ui.text(), /°C|%/)

  select(null)
  assert.equal(calls[4].url, '/api/sokol-temperature')
  await act(async () => calls[4].reply(live))
  assert.match(ui.text(), /20,0 °C/)
  tick(300000)
  assert.equal(calls[5].url, '/api/sokol-temperature')
})
