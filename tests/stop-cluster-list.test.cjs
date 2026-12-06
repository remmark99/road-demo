const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createStopClusterList } = require('../components/map/stop-cluster-list.ts')

// Also runs against a browser DOM: only this Node harness supplies elements.
class Element extends EventTarget {
  children = []
  attrs = {}
  append(...children) { this.children.push(...children) }
  setAttribute(key, value) { this.attrs[key] = value }
}

test('coincident stops keep distinct addresses, IDs, status markers and click targets', t => {
  const original = globalThis.document
  t.after(() => { if (original) globalThis.document = original; else delete globalThis.document })
  globalThis.document = { createElement: () => new Element() }
  const stops = [
    { name: 'Сквер', address: 'Мира, 1', id: 12, has_equipment: false },
    { name: 'Сквер', address: 'Мира, 2', id: 18, incident: true },
    { name: '<Юг>', id: 20, activity_status: 'active' },
    { id: 31, activity_status: 'partial' },
    { id: 42 },
  ]
  const selected = []
  const [heading, list] = createStopClusterList(stops, stop => selected.push(stop.id)).children
  assert.equal(heading.textContent, 'Остановки (5):')
  const colors = ['blue-500', 'red-500', 'green-500', 'yellow-500', 'gray-400']
  list.children.forEach((row, i) => {
    const stop = stops[i]
    assert.equal(row.type, 'button')
    const [dot, text] = row.children
    assert.ok(dot.className.split(' ').includes(`bg-${colors[i]}`))
    assert.equal(text.children[0].textContent, stop.name || 'Остановка')
    assert.equal(text.children[1].textContent, [stop.address, `ID: ${stop.id}`].filter(Boolean).join(' · '))
  })
  list.children[1].dispatchEvent(new Event('click'))
  list.children[0].dispatchEvent(new Event('click'))
  assert.deepEqual(selected, [18, 12])
})
