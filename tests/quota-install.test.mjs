import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as tool from '../scripts/stop-policy-statement.mjs'

test('offline quota seed is required, separate and bounded; reject ambiguous input',()=>{
    const grant={mode:'quota',max_active_stops:2,max_cameras_per_stop:4,max_controllers_per_stop:1}
    const payload={modules:['stops'],stop_scope:grant,license_id:"test'grant",expires_at:'2099-01-01'}
    for (const seed of [undefined,{}, {active_stop_ids:[3,3]}, {active_stop_ids:[1,2,3]}, {active_stop_ids:['3']},{active_stop_ids:[],extra:1}])
        assert.throws(()=>tool.activationStatement(payload,seed))
    const sql=tool.activationStatement(payload,{active_stop_ids:[1,3]})
    assert.match(sql,/SELECT stop_license.install_quota/);assert.match(sql,/ARRAY\[1,3\]::integer\[\]/);assert.doesNotMatch(sql,/test'grant/)
})
