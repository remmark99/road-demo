import test from 'node:test'
import assert from 'node:assert/strict'
import * as license from '../lib/license.ts'

test('only stops credentials carry an int32 capacity, never membership or equipment limits', () => {
    const check = payload => license.stopCapacity(payload)
    const stops = {modules:['stops']}
    for (const n of [1,106,2147483647]) assert.equal(check({...stops,max_active_stops:n}),n)
    assert.equal(check({modules:['roads']}),undefined)
    for (const n of [null,false,'2',0,-1,1.5,2147483648]) assert.throws(()=>check({...stops,max_active_stops:n}))
    for (const extra of ['stop_scope','mode','licensed_stop_ids','active_stop_ids','max_cameras','max_cameras_per_stop','max_controllers_per_stop','legacy_camera_bindings']) {
        assert.throws(()=>check({...stops,max_active_stops:1,[extra]:null}))
    }
    for (const bad of [stops,{modules:['roads'],max_active_stops:null},{modules:['roads'],max_active_stops:1},{modules:'stops'},{modules:[false]}]) assert.throws(()=>check(bad))
})
