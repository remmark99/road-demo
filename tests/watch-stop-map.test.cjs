const {test} = require('node:test')
const assert = require('node:assert/strict')
const {JSDOM} = require('jsdom')
require('tsx/cjs')
const {watchStopMap} = require('../lib/api/watch-stop-map')
const {mapStopPresentation} = require('../lib/map-stop-presentation')

test('activation events refetch immediately, ignore unrelated storage and discard superseded reads', async t => {
    const dom = new JSDOM('', {url:'http://localhost'})
    global.window = dom.window
    global.document = dom.window.document
    const key = 'stop-activation-changed'
    const pending = [], seen = []
    const stop = watchStopMap(data => seen.push(mapStopPresentation(data.features[0].properties.sensor_data).label),
        force => new Promise(resolve => pending.push({force, resolve})))
    t.after(() => { stop(); dom.window.close(); delete global.window; delete global.document })
    const storage = key => window.dispatchEvent(new window.StorageEvent('storage', {key, newValue:'changed'}))
    const finish = async (index, status) => {
        pending[index].resolve({features:[{properties:{sensor_data:{activity_status:status,has_equipment:true}}}]})
        await Promise.resolve()
    }
    storage('unrelated')
    require('../lib/stop-activation-events').notifyStopActivationChanged()
    assert.ok(window.localStorage.getItem(key))
    await finish(1, 'outside')
    await finish(0, 'active')
    storage(key)
    await finish(2, 'waiting')
    assert.deepEqual(pending.map(p => p.force), [false, true, true])
    assert.deepEqual(seen, ['Вне лицензии', 'Ожидание первых данных'])
    storage(key)
    stop()
    storage(key)
    window.dispatchEvent(new window.Event(key))
    await finish(3, 'inactive')
    assert.equal(pending.length, 4)
    assert.equal(seen.length, 2)
})
