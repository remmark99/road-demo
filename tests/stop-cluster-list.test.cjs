const assert = require('node:assert/strict')
const { after, test } = require('node:test')
const { JSDOM } = require('jsdom')
const { act, createElement } = require('react')
require('tsx/cjs')
const { StopClusterList } = require('../components/map/stop-cluster-list.tsx')

const dom = new JSDOM()
globalThis.window = dom.window
globalThis.document = dom.window.document
globalThis.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = require('react-dom/client')
after(() => dom.window.close())

function renderList(t, stops, onSelect = () => {}) {
  const container = document.body.appendChild(document.createElement('div'))
  const root = createRoot(container)
  t.after(() => {
    act(() => root.unmount())
    container.remove()
  })
  act(() => root.render(createElement(StopClusterList, { stops, onSelect })))
  return container
}

function stop(id, props = {}) {
  return { id, name: null, address: null, description: null, ...props }
}

function buttonFor(container, text) {
  const buttons = [...container.querySelectorAll('button')]
  const match = buttons.find(button => button.textContent.includes(text))

  assert.ok(match, `Missing stop row: ${text}`)
  return match
}

const first = stop(12, { name: 'Сквер', address: 'Мира, 1' })
const second = stop(120, { name: 'Сквер', address: 'Мира, 2' })

test('shows the count and distinguishes same-name stops by address without exposing internal IDs', t => {
  const list = renderList(t, [first, second])
  assert.match(list.textContent, /Остановки/)
  assert.match(list.textContent, /2/)
  assert.doesNotMatch(list.textContent, /ID:|120/)
  assert.equal(list.querySelectorAll('button').length, 2)
  for (const item of [first, second]) {
    const row = buttonFor(list, item.address)
    assert.ok(row.textContent.includes(item.name))
    assert.ok(row.textContent.includes(item.address), `Missing address for ID: ${item.id}`)
  }
})

test('clicking each same-name stop selects its original object exactly once', t => {
  const selected = []
  const list = renderList(t, [first, second], item => selected.push(item))
  for (const item of [second, first]) {
    act(() => buttonFor(list, item.address).click())
  }
  assert.equal(selected.length, 2)
  assert.equal(selected[0], second)
  assert.equal(selected[1], first)
})

test('renders markup-like names literally and labels unnamed stops', t => {
  const name = '<b>Юг</b> & Север'
  const list = renderList(t, [stop(20, { name }), stop(31)])
  const named = buttonFor(list, name)
  assert.ok(named.textContent.includes(name))
  assert.equal(named.querySelector('b'), null)
  assert.match(buttonFor(list, 'Остановка').textContent, /Остановка/)
})

for (const [status, has_equipment, incident, label, color] of [
  ['inactive', false, true, 'Без оборудования', '#3b82f6'],
  ['active', true, true, 'Инцидент', '#ef4444'],
  ['active', true, false, 'Активна', '#22c55e'],
  ['partial', true, false, 'Частично активна', '#eab308'],
  ['inactive', true, false, 'Не в сети', '#9ca3af'],
  ['unknown', false, false, 'Без оборудования', '#3b82f6'],
  ['unknown', true, false, 'Не в сети', '#9ca3af'],
  ['outside', true, false, 'Вне лицензии', '#475569'],
  ['waiting', true, false, 'Не в сети', '#9ca3af'],
]) {
  test(`cluster row shows ${label} with its map color`, t => {
    const list = renderList(t, [stop(42, { sensor_data: { activity_status: status, has_equipment, incident } })])
    const marker = buttonFor(list, 'Остановка').querySelector('[title]')
    assert.equal(marker.title, label)
    const swatch = document.createElement('span')
    swatch.style.backgroundColor = color
    assert.equal(marker.style.backgroundColor, swatch.style.backgroundColor)
  })
}
