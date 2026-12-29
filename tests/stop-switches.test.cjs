const test = require('node:test')
const assert = require('node:assert/strict')
const { JSDOM } = require('jsdom')
const { act, createElement } = require('react')
const dom = new JSDOM('', { url: 'https://test.invalid' })
global.window = dom.window
global.Node = window.Node
global.MutationObserver = window.MutationObserver
global.getComputedStyle = window.getComputedStyle
global.document = dom.window.document
global.IS_REACT_ACT_ENVIRONMENT = true
const { createRoot } = require('react-dom/client')
require('tsx/cjs')
const { StopsTab } = require('../components/admin/stops-tab.tsx')
const inventory = '/api/admin/stops', scope = '/api/license/stop-scope'
const stops = [{id:1,name:'Аптека',address:'ул. Мира',equipped:true}, {id:2,name:'Центр',address:null,equipped:false}, {id:3,name:'Парк',address:'Роща',equipped:true}]
const snapshot = (ids = [2], extra = {}) => ({state:'scoped', enforced:true, max_active_stops:2,
    activation:{digest:'signed', revision:7, active_stop_ids:ids, draining:false, pending_stop_id:null, ...extra}})
const reply = (data, status = 200) => Response.json(data, {status})
async function mount(t, handle = () => reply(snapshot()), directory = stops) {
    const calls = []
    t.mock.method(global, 'fetch', async (url, init = {}) => {
        calls.push({url, ...init})
        if (url === inventory) return reply({stops:directory})
        assert.equal(url, scope)
        return handle(init)
    })
    const el = document.createElement('div'), root = createRoot(el)
    let mounted = true
    const unmount = () => {
        if (mounted) act(() => root.unmount())
        mounted = false
    }
    t.after(unmount)
    assert.equal(typeof StopsTab, 'function', 'stops tab replaces the camera table')
    await act(async () => root.render(createElement(StopsTab)))
    const checkboxes = () => [...el.querySelectorAll('tbody [role=checkbox]')]
    const button = label => [...el.querySelectorAll('button')].find(b => b.textContent === label)
    return {el, calls, checkboxes, button, unmount}
}
const shiftClick = b => act(async () => { b.dispatchEvent(new window.MouseEvent('click', { bubbles: true, shiftKey: true })) })
const click = b => act(async () => b.click())
test('active first; counted filters and name search retain inactive inventory', async t => {
    const {el, checkboxes, button} = await mount(t)
    const names = () => checkboxes().map(s => s.getAttribute('aria-label'))
    assert.deepEqual(names(), ['Центр','Аптека','Парк'])
    assert.ok(el.querySelector('a[href="/?stop=3&tab=sensors"]')); assert.match(el.textContent, /ул. Мира/)
    assert.ok(button('Все 3')); assert.ok(button('Подключены 1'))
    await click(button('Отключены 2'))
    assert.deepEqual(names(), ['Аптека','Парк'])
    const input = el.querySelector('input[type=search]')
    await act(async () => {
        Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype,'value').set.call(input, '  РОЩ ')
        input.dispatchEvent(new window.Event('input',{bubbles:true}))
    })
    assert.deepEqual(names(), ['Парк'])
    assert.doesNotMatch(el.textContent, /камер|редактир/i)
})

test('draft swaps at quota; cancel sends nothing, apply sends one diff then rereads', async t => {
    let reads = 0, finish
    const h = await mount(t, init => init.method === 'PUT' ? reply({ok:true}) : ++reads === 1 ? reply(snapshot([2,3])) :
        new Promise(resolve => { finish = resolve }))
    const byName = name => h.checkboxes().find(s => s.getAttribute('aria-label') === name)
    await click(byName('Аптека'))
    assert.ok(h.button('Подключить').disabled)
    await click(byName('Аптека'))
    await click(byName('Центр')); await click(h.button('Отключить'))
    await click(byName('Аптека')); await click(h.button('Подключить'))
    assert.equal(h.calls.filter(c => c.method === 'PUT').length, 0)
    assert.match(h.el.textContent, /Будет подключено 2 из 2.*\+1.*−1/)
    assert.match(h.el.textContent,/Отключить — №2 · Центр/)
    assert.match(h.el.textContent,/Подключить — №1 · Аптека · ул. Мира/)
    assert.ok(h.el.querySelector('[aria-label="Действия с остановками"]').contains(h.button('Применить')))
    await click(h.button('Отменить')); assert.ok(!h.button('Применить'))
    await click(byName('Центр')); await click(h.button('Отключить'))
    await click(byName('Аптека')); await click(h.button('Подключить'))
    let events = 0
    const countEvent = () => events++
    window.addEventListener('stop-activation-changed', countEvent)
    t.after(() => window.removeEventListener('stop-activation-changed', countEvent))
    await click(h.button('Применить'))
    const writes = h.calls.filter(c => c.method === 'PUT')
    assert.equal(writes.length, 1)
    assert.deepEqual(JSON.parse(writes[0].body), {digest:'signed',revision:7,remove_ids:[2],add_ids:[1]})
    assert.equal(reads, 2); assert.ok(h.checkboxes().every(s => s.disabled)); assert.equal(events, 1)
    assert.ok(window.localStorage.getItem('stop-activation-changed'))
    await act(async () => finish(reply(snapshot([1,3], {revision:8}))))
    assert.equal(byName('Центр'), undefined, 'removed unequipped row disappears')
})
test('conflict reloads current composition without replaying the write', async t => {
    let reads = 0
    const h = await mount(t, init => init.method === 'PUT' ? reply({error:'Лицензия изменилась'}, 409) :
        reply(++reads === 1 ? snapshot() : snapshot([1], {revision:8})))
    await click(h.checkboxes()[1]); await click(h.button('Подключить'))
    await click(h.button('Применить'))
    const writes = h.calls.filter(c => c.method === 'PUT')
    assert.equal(writes.length, 1); assert.deepEqual(JSON.parse(writes[0].body), {digest:'signed',revision:7,remove_ids:[],add_ids:[1]})
    assert.equal(reads, 2); assert.match(h.el.querySelector('[role=alert]').textContent, /измени/)
    assert.equal(h.checkboxes()[0].getAttribute('aria-label'), 'Аптека')
})
test('draining locks every checkbox until a subsequent GET clears it', async t => {
    t.mock.timers.enable({apis:['setTimeout']})
    let reads = 0
    const h = await mount(t, () => reply(++reads === 1 ? snapshot([], {draining:true,pending_stop_id:1}) : snapshot([1])))
    let events = 0
    const countEvent = () => events++
    window.addEventListener('stop-activation-changed', countEvent)
    t.after(() => window.removeEventListener('stop-activation-changed', countEvent))
    assert.match(h.el.textContent, /Ожидают подключения: 1/)
    assert.match(h.el.textContent, /отзыв/); assert.ok(h.checkboxes().every(s => s.disabled))
    await act(async () => t.mock.timers.tick(3999))
    assert.equal(reads, 1)
    await act(async () => t.mock.timers.tick(1))
    assert.equal(h.checkboxes()[0].getAttribute('aria-checked'), 'false'); assert.match(h.el.textContent,/Подключена/); assert.ok(h.checkboxes().every(s => !s.disabled))
    await act(async () => t.mock.timers.tick(12000))
    assert.equal(reads, 2, 'no polling once unlocked'); assert.equal(events, 1)
})
test('multiple or undisclosed reservations are not reported as none', async t => {
    const h = await mount(t, () => reply(snapshot([], {draining:true})))
    assert.match(h.el.textContent, /отзыв/); assert.doesNotMatch(h.el.textContent, /Ожидают подключения: нет/)
    assert.ok(h.checkboxes().every(s => s.disabled))
})

test('a full-roster batch uses one PUT and waits for the admitted roster', async t => {
    t.mock.timers.enable({apis:['setTimeout']})
    const old = Array.from({length:20}, (_, i) => i + 1)
    const next = old.map(id => id + 20)
    const directory = [...old, ...next].map(id => ({id, name:`Stop ${id}`, address:null, equipped:true}))
    const snapshots = [snapshot(old), snapshot([], {revision:8, draining:true}), snapshot(next, {revision:9})]
    const h = await mount(t, init => init.method === 'PUT' ? reply({ok:true}) :
        reply({...snapshots.shift(), max_active_stops:20}), directory)
    await click(h.checkboxes()[0]); await shiftClick(h.checkboxes()[19]); await click(h.button('Отключить'))
    await click(h.checkboxes()[20]); await shiftClick(h.checkboxes()[39]); await click(h.button('Подключить'))
    assert.match(h.el.textContent, /Будет подключено 20 из 20.*\+20.*−20/)
    assert.equal(h.calls.filter(c => c.method === 'PUT').length, 0)
    await click(h.button('Применить'))
    assert.ok(h.checkboxes().every(s => s.disabled && s.getAttribute('aria-checked') === 'false'))
    await act(async () => t.mock.timers.tick(4000))
    const checked = h.checkboxes().filter(s => s.closest('tr').textContent.includes('Подключена'))
    assert.deepEqual(new Set(checked.map(s => s.getAttribute('aria-label'))), new Set(next.map(id => `Stop ${id}`)))
    assert.ok(checked.every(s => !s.disabled))
    assert.deepEqual(h.calls.filter(c => c.method === 'PUT').map(c => JSON.parse(c.body)),
        [{digest:'signed',revision:7,remove_ids:old,add_ids:next}])
})

test('ambiguous write and failed refresh fail closed, retry reads only', async t => {
    let reads = 0
    const h = await mount(t, init => {
        if (init.method === 'PUT') throw Error('offline')
        return ++reads === 2 ? reply({state:'unavailable'}, 503) : reply(snapshot())
    })
    await click(h.checkboxes()[0]); await click(h.button('Отключить')); await click(h.button('Применить')); assert.equal(reads, 2)
    assert.equal(h.checkboxes().length, 0); assert.ok(h.el.querySelector('[role=alert]'))
    await click(h.button('Повторить загрузку'))
    assert.equal(h.checkboxes().length, 3); assert.equal(h.calls.filter(c => c.method === 'PUT').length, 1)
})

test('two clicks before React renders send one write; unmount cancels it without rereading', async t => {
    let finishWrite
    const h = await mount(t, init => init.method === 'PUT'
        ? new Promise(resolve => { finishWrite = resolve })
        : reply(snapshot()))
    await click(h.checkboxes()[0]); await click(h.button('Отключить'))
    const first = h.button('Применить'), second = first
    await act(async () => {
        first.click()
        second.click()
    })
    const writes = h.calls.filter(call => call.method === 'PUT')
    assert.equal(writes.length, 1)
    assert.ok(h.checkboxes().every(button => button.disabled))
    h.unmount()
    assert.equal(writes[0].signal.aborted, true)
    await act(async () => finishWrite(reply({ok: true})))
    assert.equal(h.calls.length, 3, 'late write completion must not start a GET')
})

test('unmount aborts initial reads', async t => {
    let finishRead
    const h = await mount(t, () => new Promise(resolve => { finishRead = resolve }))
    h.unmount()
    assert.ok(h.calls.every(call => call.signal.aborted))
    await act(async () => finishRead(reply(snapshot())))
    assert.equal(h.calls.length, 2)
})

test('unmount aborts an in-flight poll and its late response cannot schedule another', async t => {
    t.mock.timers.enable({apis: ['setTimeout']})
    let finishPoll, reads = 0
    const locked = () => reply(snapshot([], {draining: true, pending_stop_id: 1}))
    const h = await mount(t, () => ++reads === 1 ? locked() : new Promise(resolve => { finishPoll = resolve }))
    await act(async () => t.mock.timers.tick(4000))
    assert.equal(reads, 2)
    h.unmount()
    assert.equal(h.calls.at(-1).signal.aborted, true)
    await act(async () => finishPoll(locked()))
    await act(async () => t.mock.timers.tick(4000))
    assert.equal(reads, 2)
})

test('another tab invalidates a dirty draft without replay', async t => {
    let reads = 0
    const h = await mount(t, () => reply(++reads === 1 ? snapshot() : snapshot([1], {revision:8})))
    await click(h.checkboxes()[0]); await click(h.button('Отключить'))
    await act(async () => window.dispatchEvent(new window.StorageEvent('storage', {key:'stop-activation-changed',newValue:'other'})))
    assert.equal(reads, 2); assert.ok(!h.button('Применить'))
    assert.match(h.el.textContent, /измен/i); assert.ok(!h.calls.some(c => c.method === 'PUT'))
})

test('two clicks mark 30 at quota, reverse Shift clears a range, header selects only matching rows', async t => {
    const directory = Array.from({length: 35}, (_, i) => ({
        id: i + 1, name: 'Пункт ' + (i + 1), address: null, equipped: true,
    }))
    const h = await mount(t, () => reply({...snapshot(directory.slice(0,30).map(s => s.id)), max_active_stops:30}), directory)
    const toolbar = h.el.querySelector('[aria-label="Действия с остановками"]')
    const table = h.el.querySelector('table')
    assert.ok(toolbar.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING)
    assert.doesNotMatch(h.el.textContent, /shift/i)
    assert.ok(h.button('Подключить').disabled && h.button('Отключить').disabled)
    const head = () => h.el.querySelector('thead [role=checkbox]')
    const marked = () => h.checkboxes().filter(s => s.getAttribute('aria-checked') === 'true')
    await click(h.checkboxes()[0]); await shiftClick(h.checkboxes()[29])
    assert.equal(marked().length, 30)
    assert.match(toolbar.textContent, /Выбрано 30 из 35/)
    assert.equal(h.button('Отключить').disabled, false)
    assert.equal(head().getAttribute('aria-checked'), 'mixed')
    assert.equal(h.button('Применить'), undefined)
    await click(h.checkboxes()[29]); await shiftClick(h.checkboxes()[20])
    assert.equal(marked().length, 20)
    await click(h.button('Отключены 5'))
    assert.equal(marked().length, 0)
    await click(head())
    assert.equal(marked().length, 5)
    assert.ok(h.button('Подключить').disabled)
    assert.equal(head().getAttribute('aria-checked'), 'true')
    await click(head())
    assert.equal(marked().length, 0)
    assert.equal(h.calls.filter(c=>c.method==='PUT').length, 0)
})

test('Shift follows the displayed sort and clicking the map link never stages a change', async t => {
    const h = await mount(t)
    await click(h.button('№')); await click(h.button('№'))
    await click(h.checkboxes()[0].closest('tr').querySelector('td'))
    await shiftClick(h.checkboxes()[1])
    const selected = () => h.checkboxes().filter(s=>s.getAttribute('aria-checked')==='true').map(s=>s.getAttribute('aria-label'))
    assert.deepEqual(selected(), ['Парк','Центр'])
    const link = h.el.querySelector('tbody tr:last-child a')
    link.addEventListener('click', event => event.preventDefault())
    await click(link)
    assert.deepEqual(selected(), ['Парк','Центр'])
    assert.ok(!h.button('Применить'))
})
