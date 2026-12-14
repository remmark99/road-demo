import {createHash} from 'node:crypto'
import {canonicalJson} from '../lib/license.ts'

// Caller verifies the credential before invoking. The seed never alters its digest.
export function activationStatement(payload,seed) {
    const scope=payload.stop_scope
    if (!scope) throw Error('Credential has no signed stop_scope')
    const text=value=>`convert_from(decode('${Buffer.from(value).toString('hex')}','hex'),'UTF8')`
    const digest=createHash('sha256').update(canonicalJson(payload)).digest('hex')
    const args=`${text(JSON.stringify(scope))}::jsonb,'${new Date(payload.expires_at).toISOString()}','${digest}'`
    if (scope.mode==='quota') {
        const ids=seed?.active_stop_ids
        if (!Array.isArray(ids) || Object.keys(seed).length!==1 || ids.length>scope.max_active_stops ||
            !ids.every(id=>Number.isInteger(id) && id>0 && id<=2147483647) || new Set(ids).size!==ids.length ||
            typeof payload.license_id!=='string' || !payload.license_id.length) throw Error('Invalid private quota seed or credential ID')
        return `SELECT stop_license.install_quota(${args},${text(payload.license_id)},ARRAY[${ids.join(',')}]::integer[]);`
    }
    if (seed!==undefined) throw Error('Seed only valid for quota credentials')
    return `SELECT stop_license.activate(${args});`
}
