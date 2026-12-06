import { NextResponse } from 'next/server'
import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { getSupabaseUrl } from '@/lib/supabase/endpoint'
import type { AuditLogFilters } from './present'

export const AUDIT_SELECT_COLUMNS =
    'id,created_at,actor_id,actor_email,action,object_type,object_id,object_label,details,result,error,source,ip,user_agent'

export function getAdminServiceClient(): SupabaseClient {
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY
    if (!serviceRoleKey) {
        throw new Error('Отсутствует SUPABASE_SERVICE_ROLE_KEY в .env.local')
    }
    return createSupabaseClient(getSupabaseUrl(), serviceRoleKey, {
        auth: {
            autoRefreshToken: false,
            persistSession: false,
        },
    })
}

export type AuditAdminGuard =
    | { denial: NextResponse }
    | { adminClient: SupabaseClient; userId: string; email: string | null }

export async function verifyAuditAdmin(): Promise<AuditAdminGuard> {
    const supabase = await createClient()
    const {
        data: { user },
        error: authError,
    } = await supabase.auth.getUser()

    if (authError && (authError.status === 0 || (authError.status ?? 0) >= 500)) {
        throw authError
    }
    if (authError || !user) {
        return { denial: NextResponse.json({ error: 'Требуется авторизация' }, { status: 401 }) }
    }

    const adminClient = getAdminServiceClient()
    const { data: profile, error: dbError } = await adminClient
        .from('profiles')
        .select('role')
        .eq('id', user.id)
        .maybeSingle()

    if (dbError) throw dbError
    if (profile?.role !== 'admin') {
        return { denial: NextResponse.json({ error: 'Нет доступа (требуются права admin)' }, { status: 403 }) }
    }

    return { adminClient, userId: user.id, email: user.email ?? null }
}

export function isMissingAuditTable(error: unknown): boolean {
    const code = (error as { code?: string } | null)?.code
    return code === '42P01' || code === 'PGRST205'
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function applyAuditFilters<T extends Record<string, any>>(query: T, filters: AuditLogFilters): T {
    let q = query
    if (filters.fromInclusive) q = q.gte('created_at', filters.fromInclusive)
    if (filters.toExclusive) q = q.lt('created_at', filters.toExclusive)
    if (filters.actor) q = q.eq('actor_email', filters.actor)
    if (filters.email) q = q.ilike('actor_email', `%${filters.email}%`)
    if (filters.action) q = q.eq('action', filters.action)
    if (filters.objectType) q = q.eq('object_type', filters.objectType)
    if (filters.object) {
        q = q.or(`object_id.ilike.%${filters.object}%,object_label.ilike.%${filters.object}%`)
    }
    if (filters.result) q = q.eq('result', filters.result)
    return q
}
