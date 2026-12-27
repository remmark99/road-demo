import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { isStopSensorsOnly } from '@/lib/access-scope'
import { getActiveLicense } from '@/lib/license'
import { filterModulesByLicense, type LICENSE_MODULES } from '@/lib/license-modules'

type ModuleId = typeof LICENSE_MODULES[number]
type Policy = 'profile' | 'profile-or-admin' | 'admin'

function denied(status: number, error: string) {
    return { allowed: false, response: NextResponse.json({ error }, {
        status, headers: { 'Cache-Control': 'private, no-store' },
    }) } as const
}

// Admin privileges are explicit per endpoint and never extend the signed license.
// Without a module argument, callers must scope their query to the returned list.
export async function requireModuleAccess(moduleId?: ModuleId, policy: Policy = 'profile') {
    const db = await createClient()
    const { data: { user }, error } = await db.auth.getUser()
    if (error || !user) return denied(401, 'Требуется вход')
    if (isStopSensorsOnly(user)) return denied(403, 'Нет доступа')
    const { data: profile, error: profileError } = await db.from('profiles')
        .select('role,modules').eq('id', user.id).single()
    if (profileError || !profile) return denied(403, 'Нет доступа')
    const admin = profile.role === 'admin'
    if (policy === 'admin' && !admin) return denied(403, 'Нет доступа')
    const license = getActiveLicense()
    if (!license) return denied(503, 'Лицензия недоступна')
    const assigned = Array.isArray(profile.modules) ? profile.modules : []
    const modules = admin && policy !== 'profile'
        ? license.modules
        : filterModulesByLicense(assigned, license.modules)
    if (moduleId && !modules.includes(moduleId)) return denied(403, 'Нет доступа к модулю')
    return { allowed: true, db, user, license, modules } as const
}

export type ModuleAccess = Extract<Awaited<ReturnType<typeof requireModuleAccess>>, { allowed: true }>
