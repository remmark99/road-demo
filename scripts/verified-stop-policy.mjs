// Offline operator tool. No DB connection; never accept policy JSON on stdin.
// Node >=22.18 with native TS stripping. Pipe to psql -X -v ON_ERROR_STOP=1.
import {createHash} from 'node:crypto'
import {canonicalJson,validateLicense} from '../lib/license.ts'
const payload = validateLicense(process.argv[2]) // not getActiveLicense (development bypass)
if (!payload.stop_scope) throw Error('Credential has no signed stop_scope; existing policy unchanged')
const digest = createHash('sha256').update(canonicalJson(payload)).digest('hex')
const bytes = Buffer.from(JSON.stringify(payload.stop_scope)).toString('hex')
const expiry = new Date(payload.expires_at).toISOString()
console.log(`SELECT stop_license.activate(convert_from(decode('${bytes}','hex'),'UTF8')::jsonb,'${expiry}','${digest}');`)
