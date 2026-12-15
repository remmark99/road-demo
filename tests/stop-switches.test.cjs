const test = require('node:test')
const assert = require('node:assert/strict')
const { JSDOM } = require('jsdom')
const { act, createElement } = require('react')
const dom = new JSDOM()
global.window = dom.window
global.document = dom.window.document
global.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = require('react-dom/client')
require('tsx/cjs')
const { StopsTab } = require('../components/admin/cameras-tab.tsx')
const inventory = '/api/admin/stops', scope = '/api/license/stop-scope'
const stops = [{id:1,name:'Аптека'}, {id:2,name:'Центр'}, {id:3,name:'Парк'}]
const snapshot = (ids = [2], extra = {}) => ({state:'scoped', enforced:true, max_active_stops:2,
    activation:{digest:'signed', revision:7, active_stop_ids:ids, draining:false, pending_stop_id:null, ...extra}})
const reply = (data, status = 200) => Response.json(data, {status})
async function mount(t, handle = () => reply(snapshot())) {
    const calls = []
    t.mock.method(global, 'fetch', async (url, init = {}) => {
        calls.push({url, ...init})
        if (url === inventory) return reply({stops})
        assert.equal(url, scope)
        return handle(init)
    })
    const el = document.createElement('div'), root = createRoot(el)
    t.after(() => act(() => root.unmount()))
    assert.equal(typeof StopsTab, 'function', 'stops tab replaces the camera table')
    await act(async () => root.render(createElement(StopsTab)))
    const switches = () => [...el.querySelectorAll('[role=switch]')]
    const button = label => [...el.querySelectorAll('button')].find(b => b.textContent === label)
    return {el, calls, switches, button}
}
const click = b => act(async () => b.click())
test('active first; counted filters and name search retain inactive inventory', async t => {
    const {el, switches, button} = await mount(t)
    const names = () => switches().map(s => s.getAttribute('aria-label'))
    assert.deepEqual(names(), ['Центр','Аптека','Парк'])
    assert.ok(button('Все (3)')); assert.ok(button('Подключены (1)'))
    await click(button('Отключены (2)'))
    assert.deepEqual(names(), ['Аптека','Парк'])
    const input = el.querySelector('input[type=search]')
    await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(input, '  ПАР ')
        input.dispatchEvent(new window.Event('input',{bubbles:true}))
    })
    assert.deepEqual(names(), ['Парк'])
    assert.doesNotMatch(el.textContent, /камер|редактир/i)
})

test('switch waits for GET even after PUT succeeds; quota never blocks removal', async t => {
    let reads = 0, finish
    const h = await mount(t, init => init.method === 'PUT' ? reply({ok:true}) : ++reads === 1 ? reply(snapshot([2,3])) :
        new Promise(resolve => { finish = resolve }))
    const byName = name => h.switches().find(s => s.getAttribute('aria-label') === name)
    assert.ok(byName('Аптека').disabled)
    await click(byName('Центр'))
    const write = h.calls.find(c => c.method === 'PUT')
    assert.deepEqual(JSON.parse(write.body), {digest:'signed',revision:7,remove_id:2,add_id:null})
    assert.equal(reads, 2); assert.ok(h.switches().every(s => s.disabled))
    assert.equal(byName('Центр').getAttribute('aria-checked'), 'true')
    await act(async () => finish(reply(snapshot([3], {revision:8}))))
    assert.equal(byName('Центр').getAttribute('aria-checked'), 'false')
    assert.equal(byName('Аптека').disabled, false)
})
test('conflict reloads current composition without replaying the write', async t => {
    let reads = 0
    const h = await mount(t, init => init.method === 'PUT' ? reply({error:'Лицензия изменилась'}, 409) :
        reply(++reads === 1 ? snapshot() : snapshot([1], {revision:8})))
    await click(h.switches()[1])
    const writes = h.calls.filter(c => c.method === 'PUT')
    assert.equal(writes.length, 1); assert.deepEqual(JSON.parse(writes[0].body), {digest:'signed',revision:7,remove_id:null,add_id:1})
    assert.equal(reads, 2); assert.match(h.el.querySelector('[role=alert]').textContent, /измени/)
    assert.equal(h.switches()[0].getAttribute('aria-label'), 'Аптека')
})
test('draining locks every switch until a subsequent GET clears it', async t => {
    t.mock.timers.enable({apis:['setTimeout']})
    let reads = 0
    const h = await mount(t, () => reply(++reads === 1 ? snapshot([], {draining:true,pending_stop_id:1}) : snapshot([1])))
    assert.match(h.el.textContent, /отзыв/); assert.ok(h.switches().every(s => s.disabled))
    await act(async () => t.mock.timers.tick(4000))
    assert.equal(h.switches()[0].getAttribute('aria-checked'), 'true'); assert.ok(h.switches().every(s => !s.disabled))
})
test('ambiguous write and failed refresh fail closed, retry reads only', async t => {
    let reads = 0
    const h = await mount(t, init => {
        if (init.method === 'PUT') throw Error('offline')
        return ++reads === 2 ? reply({state:'unavailable'}, 503) : reply(snapshot())
    })
    await click(h.switches()[0]); assert.equal(reads, 2)
    assert.equal(h.switches().length, 0); assert.ok(h.el.querySelector('[role=alert]'))
    await click(h.button('Повторить загрузку'))
    assert.equal(h.switches().length, 3); assert.equal(h.calls.filter(c => c.method === 'PUT').length, 1)
})
