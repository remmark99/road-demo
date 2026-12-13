import test from 'node:test'
import assert from 'node:assert/strict'
import * as license from '../lib/license.ts'

const scope = {licensed_stop_ids:[10],max_cameras_per_stop:4,max_controllers_per_stop:1,
    legacy_camera_bindings:[{stop_id:20,camera_id:7}]}
test('read only the v1 signed stops contract; absent field is legacy, malformed is not', () => {
    const read = value => license.parseStopScope({modules:['stops'],stop_scope:value})
    assert.equal(read(undefined), null)
    assert.deepEqual(read(scope),scope)
    for (const value of [null, {...scope,unknown:true}, {...scope,licensed_stop_ids:[10,10]}, {...scope,max_controllers_per_stop:2},
        {...scope,max_cameras_per_stop:5}, {...scope,legacy_camera_bindings:[{stop_id:10,camera_id:7}]},
        {...scope,legacy_camera_bindings:[{stop_id:20,camera_id:7},{stop_id:21,camera_id:7}]}]) assert.throws(()=>read(value))
})
