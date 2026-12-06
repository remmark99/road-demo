export const MIN_PASSWORD_LENGTH = 6
export const MAX_PASSWORD_LENGTH = 128

export interface PasswordChangeInput {
    currentPassword?: unknown
    newPassword?: unknown
    confirmPassword?: unknown
}

export function validatePasswordChange(input: PasswordChangeInput): {
    error: string | null
    currentPassword: string
    newPassword: string
} {
    const currentPassword = typeof input.currentPassword === 'string' ? input.currentPassword : ''
    const newPassword = typeof input.newPassword === 'string' ? input.newPassword : ''
    const confirmPassword = typeof input.confirmPassword === 'string' ? input.confirmPassword : ''

    if (!currentPassword) {
        return { error: 'Введите текущий пароль', currentPassword: '', newPassword: '' }
    }
    if (!newPassword || newPassword.length < MIN_PASSWORD_LENGTH) {
        return {
            error: `Новый пароль должен содержать не менее ${MIN_PASSWORD_LENGTH} символов`,
            currentPassword: '',
            newPassword: '',
        }
    }
    if (newPassword.length > MAX_PASSWORD_LENGTH) {
        return {
            error: `Новый пароль не должен превышать ${MAX_PASSWORD_LENGTH} символов`,
            currentPassword: '',
            newPassword: '',
        }
    }
    if (newPassword !== confirmPassword) {
        return { error: 'Новые пароли не совпадают', currentPassword: '', newPassword: '' }
    }
    if (newPassword === currentPassword) {
        return { error: 'Новый пароль должен отличаться от текущего', currentPassword: '', newPassword: '' }
    }

    return { error: null, currentPassword, newPassword }
}

export function validateAdminPasswordReset(password: unknown): {
    error: string | null
    password: string
} {
    const next = typeof password === 'string' ? password : ''
    if (!next || next.length < MIN_PASSWORD_LENGTH) {
        return {
            error: `Пароль должен содержать не менее ${MIN_PASSWORD_LENGTH} символов`,
            password: '',
        }
    }
    if (next.length > MAX_PASSWORD_LENGTH) {
        return {
            error: `Пароль не должен превышать ${MAX_PASSWORD_LENGTH} символов`,
            password: '',
        }
    }
    return { error: null, password: next }
}
