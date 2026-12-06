import { NextResponse } from 'next/server'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'
import { createClient } from '@/lib/supabase/server'
import { getSupabaseUrl } from '@/lib/supabase/endpoint'
import { validatePasswordChange, type PasswordChangeInput } from '@/lib/profile/password'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
    const supabase = await createClient()
    const {
        data: { user },
        error: authError,
    } = await supabase.auth.getUser()

    if (authError && (authError.status === 0 || (authError.status ?? 0) >= 500)) {
        return NextResponse.json({ error: 'Сервис авторизации временно недоступен' }, { status: 503 })
    }
    if (authError || !user) {
        return NextResponse.json({ error: 'Требуется авторизация' }, { status: 401 })
    }
    if (!user.email) {
        return NextResponse.json({ error: 'У учётной записи не указан email' }, { status: 400 })
    }

    let body: PasswordChangeInput
    try {
        body = (await request.json()) as PasswordChangeInput
    } catch {
        return NextResponse.json({ error: 'Некорректный JSON' }, { status: 400 })
    }

    const checked = validatePasswordChange(body)
    if (checked.error) {
        return NextResponse.json({ error: checked.error }, { status: 400 })
    }

    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
    if (!anonKey) {
        return NextResponse.json({ error: 'Не настроен ключ авторизации' }, { status: 500 })
    }

    try {
        // Проверяем текущий пароль на отдельном клиенте без сохранения сессии,
        // чтобы неверный ввод не затирал текущие cookie пользователя.
        const verifyClient = createSupabaseClient(getSupabaseUrl(), anonKey, {
            auth: { autoRefreshToken: false, persistSession: false },
        })
        const { error: verifyError } = await verifyClient.auth.signInWithPassword({
            email: user.email,
            password: checked.currentPassword,
        })
        if (verifyError) {
            const status = verifyError.status ?? 0
            if (status === 0 || status >= 500) {
                return NextResponse.json({ error: 'Сервис авторизации временно недоступен' }, { status: 503 })
            }
            return NextResponse.json({ error: 'Неверный текущий пароль' }, { status: 400 })
        }

        const { error: updateError } = await supabase.auth.updateUser({
            password: checked.newPassword,
        })
        if (updateError) {
            const status = updateError.status ?? 0
            return NextResponse.json(
                { error: updateError.message || 'Не удалось обновить пароль' },
                { status: status >= 400 && status < 500 ? 400 : 503 },
            )
        }

        return NextResponse.json({ success: true })
    } catch (error) {
        console.error('Password update error', error)
        return NextResponse.json({ error: 'Не удалось обновить пароль' }, { status: 503 })
    }
}
