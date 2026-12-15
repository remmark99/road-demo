const test = require('node:test')
const assert = require('node:assert/strict')
require('tsx/cjs')
const { fetchStopDirectoryEntries, fetchStopActivationState, changeStopActivation } = require('../lib/api/stop-activation')

const state = { state: 'scoped', enforced: true, max_active_stops: 2, activation: {
    license_id: 'test', digest: 'signed', revision: 4, draining: false, active_stop_ids: [1], pending_stop_id: null,
} }
const signal = new AbortController().signal

test('reads the directory and full scope without caching', async t => {
    const stops = [{ id: 1, name: null }]
    const fetch = t.mock.method(global, 'fetch', async url => Response.json(url === '/api/admin/stops' ? { stops } : state))
    assert.deepEqual(await fetchStopDirectoryEntries(signal), stops)
    assert.deepEqual(await fetchStopActivationState(signal), state)
    assert.deepEqual(fetch.mock.calls.map(c => c.arguments), [
        ['/api/admin/stops', { cache: 'no-store', signal }], ['/api/license/stop-scope', { cache: 'no-store', signal }],
    ])
})

test('rejects a map-only scope or an invalid directory', async t => {
    t.mock.method(global, 'fetch', async () => Response.json({ state: 'scoped', enforced: true, outside: false }))
    await assert.rejects(fetchStopActivationState(signal), /состояние остановок/)
    await assert.rejects(fetchStopDirectoryEntries(signal), /список остановок/)
})

test('uses the displayed revision for both toggle directions and surfaces conflicts', async t => {
    const fetch = t.mock.method(global, 'fetch', async () => Response.json({ error: 'Лицензия изменилась' }, { status: 409 }))
    for (const id of [1, 2]) {
        await assert.rejects(changeStopActivation(state, id, signal), /Лицензия изменилась/)
        const [url, init] = fetch.mock.calls.at(-1).arguments
        assert.equal(url, '/api/license/stop-scope'); assert.equal(init.method, 'PUT'); assert.equal(init.signal, signal)
        assert.deepEqual(JSON.parse(init.body), { digest: 'signed', revision: 4, remove_id: id === 1 ? 1 : null, add_id: id === 2 ? 2 : null })
    }
})
