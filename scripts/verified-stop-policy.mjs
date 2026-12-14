// Offline owner tool. Never run at startup; never log or commit its output.
import {readFileSync} from 'node:fs'
import {validateLicense} from '../lib/license.ts'
import {activationStatement} from './stop-policy-statement.mjs'
const payload=validateLicense(process.argv[2])
const seed=process.argv[3] ? JSON.parse(readFileSync(process.argv[3],'utf8')) : undefined
console.log(activationStatement(payload,seed))
