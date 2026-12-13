import test from 'node:test'
import assert from 'node:assert/strict'
import * as license from '../lib/license.ts'

const ids = [1, 2]
const scope = {licensed_stop_ids:ids,max_cameras_per_stop:4,max_controllers_per_stop:1}
test('exact named stops; no legacy exceptions', () => {
    const read = value => license.parseStopScope({modules:['stops'],stop_scope:value})
    assert.equal(read(undefined), null)
    assert.deepEqual(read(scope),scope)
    assert.deepEqual(read({...scope,legacy_camera_bindings:[]}),{...scope,legacy_camera_bindings:[]})
    for (const licensed_stop_ids of [[], [3], Array.from({length:120}, (_,i)=>i+1)]) {
        assert.deepEqual(read({...scope, licensed_stop_ids}).licensed_stop_ids, licensed_stop_ids)
    }
    for (const value of [null, {...scope,unknown:true}, {...scope,licensed_stop_ids:[2,2]},
        ...[0, -1, 1.5, true, "2", 2147483648].map(id => ({...scope,licensed_stop_ids:[id]})),
        {...scope,max_controllers_per_stop:2}, {...scope,max_cameras_per_stop:5},
        {...scope,legacy_camera_bindings:null}, {...scope,legacy_camera_bindings:[{stop_id:200,camera_id:7}]}]) assert.throws(()=>read(value))
})
