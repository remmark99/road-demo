import { NextResponse } from 'next/server'
import { getActiveLicense } from '@/lib/license'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

export async function GET() {
    const license = getActiveLicense()

    if (!license) {
        return NextResponse.json(
            {
                valid: false,
                modules: [],
                error: 'License is invalid or missing',
            },
            { status: 403, headers }
        )
    }

    return NextResponse.json({
        valid: true,
        customer: license.customer,
        expires_at: license.expires_at,
        modules: license.modules,
        max_active_stops: license.max_active_stops,
    }, { headers })
}
