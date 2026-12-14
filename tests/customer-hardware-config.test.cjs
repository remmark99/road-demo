const {test} = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

test('customer Swarm frontend requires binding and mounts the node-local evidence read-only', () => {
    const file = path.join(__dirname, '../deploy/customer-frontend-hardware.json')
    assert.ok(fs.existsSync(file), 'missing customer hardware overlay')
    const service = JSON.parse(fs.readFileSync(file)).services.frontend
    assert.equal(service.environment.LICENSE_REQUIRE_HARDWARE_BINDING, '1')
    assert.deepEqual(service.volumes, [{type:'bind', source:'/etc/vector-city/license-host/hardware-id', target:'/run/license-host/hardware-id', read_only:true}])
})
