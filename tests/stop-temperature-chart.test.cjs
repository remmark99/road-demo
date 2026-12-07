const { test, after } = require('node:test')
const assert = require('node:assert/strict')
const { JSDOM } = require('jsdom')
const { act, createElement } = require('react')
require('tsx/cjs')
const dom = new JSDOM()
global.window = dom.window
global.document = dom.window.document
global.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = require('react-dom/client')
after(() => dom.window.close())

test('stop details expose the chart in history and in the live Sensors tab', () => {
  const source = require('node:fs').readFileSync(require.resolve('../components/map/bus-stop-modal.tsx'), 'utf8')
  assert.match(source, /if \(historicalAt\)[\s\S]*?<StopTemperatureChart stopId=\{busStop.id\} historicalAt=\{historicalAt\}/)
  assert.match(source, /<TabsContent value="sensors">[\s\S]*?<StopTemperatureChart stopId=\{busStop.id\}/)
})

test('stop chart changes period and stop without stale readings; plots gaps and the selected endpoint', async t => {
  const { StopTemperatureChart } = require('../components/map/stop-temperature-chart.tsx')
  const at = '2020-01-01T11:17:00.000Z'
  const end = Date.parse(at), hour = 3600000
  const calls = []
  t.mock.method(global, 'fetch', (url, {signal}) => new Promise(resolve => calls.push({
    url: new URL(url, 'http://local'), signal, reply: (body, status=200) => resolve(Response.json(body, {status})),
  })))
  const container = document.createElement('div'), root = createRoot(container)
  t.after(() => act(() => root.unmount()))
  const show = stopId => act(() => root.render(createElement(StopTemperatureChart,{stopId,historicalAt:at})))
  show(17)
  assert.match(container.textContent,/Загрузка/)
  assert.equal(calls.length,2)
  assert.equal(calls[0].url.searchParams.get('busStopIds'),'17')
  assert.ok(calls.every(c=>c.url.searchParams.get('hours')==='24' && c.url.searchParams.get('at')===at))
  await act(async () => {
    calls[0].reply({bucketMinutes:30,series:[{bucket:new Date(end-hour).toISOString(),average:0}]})
    calls[1].reply({samples:[[end-4*hour,-2],[end-hour,-1],[end,1]]})
  })
  assert.match(container.textContent,/Выбранный момент/)
  assert.ok(container.querySelector('svg line[data-endpoint]'))
  assert.equal(container.querySelectorAll('svg circle').length,4)
  const outside=container.querySelector('path[aria-label="Улица (Сокол)"]')
  assert.equal(outside.getAttribute('d').match(/M/g).length,2)
  for (const [label,hours] of [['48 ч','48'],['7 д','168'],['14 д','336']]) {
    act(()=>[...container.querySelectorAll('button')].find(b=>b.textContent===label).click())
    assert.ok(calls.slice(-2).every(c=>c.url.searchParams.get('hours')===hours))
    assert.equal(container.querySelector('svg'),null)
  }
  const stale=calls.slice(-2)
  show(18)
  assert.equal(calls.at(-2).url.searchParams.get('busStopIds'),'18')
  assert.ok(stale.every(c=>c.signal.aborted))
  await act(async()=>{ calls.at(-2).reply({bucketMinutes:30,series:[]}); calls.at(-1).reply({samples:[]}) })
  assert.match(container.textContent,/Нет измерений/)
  await act(async()=>{stale[0].reply({series:[]});stale[1].reply({samples:[[end,88]]})})
  assert.equal(container.querySelector('svg'),null)
  show(19)
  await act(async()=>{ calls.at(-2).reply({},503); calls.at(-1).reply({samples:[[end,-8]]}) })
  assert.match(container.textContent,/Павильон: архив недоступен/)
  assert.equal(container.querySelectorAll('svg circle').length,1)
})
