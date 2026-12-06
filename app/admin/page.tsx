"use client"

import { useState, useEffect } from "react"
import { Navigation } from "@/components/navigation"
import { Shield, Plus, Edit2, Trash2, Loader2, Save, X, AlertCircle, Users, Camera, SlidersHorizontal, ScrollText, KeyRound, Check } from "lucide-react"
import { useModuleAccess } from "@/components/providers/module-context"
import { createClient } from "@/lib/supabase/client"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { CamerasTab } from "@/components/admin/cameras-tab"
import { PipelineSettingsTab } from "@/components/admin/pipeline-settings-tab"
import { AuditLogTab } from "@/components/admin/audit-log-tab"

import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Button } from "@/components/ui/button"

import { LicensePanel } from "@/components/licenses/license-panel"
import { licensedCatalog, moduleName, type LicenseState } from "@/lib/license-modules"

interface Profile {
    id: string
    email: string
    role: string
    modules: string[]
    created_at?: string
}

export default function AdminPage() {
    const { role, loading: ctxLoading } = useModuleAccess()
    const [users, setUsers] = useState<Profile[]>([])
    const [loading, setLoading] = useState(true)
    const [error, setError] = useState<string | null>(null)

    // Create User Modal State
    const [isCreateOpen, setIsCreateOpen] = useState(false)
    const [newEmail, setNewEmail] = useState('')
    const [newPassword, setNewPassword] = useState('')
    const [newRole, setNewRole] = useState('user')
    const [newModules, setNewModules] = useState<string[]>([])
    const [creating, setCreating] = useState(false)

    // Edit User State
    const [editingId, setEditingId] = useState<string | null>(null)
    const [editModules, setEditModules] = useState<string[]>([])
    const [editRole, setEditRole] = useState('user')

    // Состав лицензии: админ выдаёт доступы только к купленным модулям.
    // 'unknown' — спросить не удалось, список не фильтруем (откажет сервер);
    // 'invalid' — действующей лицензии нет, выдавать нечего.
    const [licenseState, setLicenseState] = useState<LicenseState>('unknown')
    const [licenseModules, setLicenseModules] = useState<string[] | null>(null)

    // Delete User State
    const [currentUserId, setCurrentUserId] = useState<string | null>(null)
    const [deleteTarget, setDeleteTarget] = useState<Profile | null>(null)
    const [deleteAck, setDeleteAck] = useState(false)
    const [deleting, setDeleting] = useState(false)

    // Reset Password State
    const [resetTarget, setResetTarget] = useState<Profile | null>(null)
    const [resetPassword, setResetPassword] = useState('')
    const [resetPasswordConfirm, setResetPasswordConfirm] = useState('')
    const [resetError, setResetError] = useState<string | null>(null)
    const [resetting, setResetting] = useState(false)
    const [resetDoneEmail, setResetDoneEmail] = useState<string | null>(null)

    useEffect(() => {
        fetchUsers()
        createClient()
            .auth.getUser()
            .then(({ data }) => setCurrentUserId(data?.user?.id ?? null))
            .catch(() => setCurrentUserId(null))

        // Что инстанс вправе выдать, знает только сервер: он читает подписанную
        // лицензию. Не ответил — оставляем полный список, отказ вернёт API.
        fetch('/api/license')
            .then(res => res.json())
            .then((data: { valid?: boolean; modules?: string[] } | null) => {
                if (typeof data?.valid !== 'boolean') return
                setLicenseState(data.valid ? 'ok' : 'invalid')
                setLicenseModules(data.valid && Array.isArray(data.modules) ? data.modules : [])
            })
            .catch(() => { /* сервер недоступен — список не сужаем, откажет API */ })
    }, [])

    const fetchUsers = async () => {
        try {
            setLoading(true)
            const res = await fetch('/api/admin/users')
            const data = await res.json()

            if (!res.ok) {
                throw new Error(data.error || 'Failed to fetch users')
            }

            setUsers(data)
            setError(null)
        } catch (err: any) {
            setError(err.message)
        } finally {
            setLoading(false)
        }
    }

    const handleCreateUser = async (e: React.FormEvent) => {
        e.preventDefault()
        setCreating(true)
        setError(null)

        try {
            const res = await fetch('/api/admin/users', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    email: newEmail,
                    password: newPassword,
                    role: newRole,
                    modules: newModules,
                }),
            })

            const data = await res.json()
            if (!res.ok) throw new Error(data.error)

            setIsCreateOpen(false)
            setNewEmail('')
            setNewPassword('')
            setNewModules([])
            setNewRole('user')
            fetchUsers() // Reload list
        } catch (err: any) {
            setError(err.message)
        } finally {
            setCreating(false)
        }
    }

    const startEditing = (user: Profile) => {
        setEditingId(user.id)
        setEditModules(user.modules || [])
        setEditRole(user.role)
    }

    const cancelEditing = () => {
        setEditingId(null)
        setEditModules([])
    }

    const saveEditing = async (id: string) => {
        try {
            setError(null)
            const res = await fetch('/api/admin/users', {
                method: 'PUT',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    id,
                    role: editRole,
                    modules: editModules,
                }),
            })

            if (!res.ok) {
                const data = await res.json()
                throw new Error(data.error)
            }

            setEditingId(null)
            fetchUsers()
        } catch (err: any) {
            setError(err.message)
        }
    }

    const openDeleteDialog = (user: Profile) => {
        setError(null)
        setDeleteAck(false)
        setDeleteTarget(user)
    }

    const closeDeleteDialog = () => {
        setDeleteTarget(null)
        setDeleteAck(false)
    }

    const confirmDelete = async () => {
        if (!deleteTarget) return
        setDeleting(true)
        setError(null)

        try {
            const res = await fetch('/api/admin/users', {
                method: 'DELETE',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ id: deleteTarget.id }),
            })

            const data = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(data.error || 'Не удалось удалить пользователя')

            setDeleteTarget(null)
            setDeleteAck(false)
            fetchUsers() // Reload list
        } catch (err: any) {
            setError(err.message)
        } finally {
            setDeleting(false)
        }
    }

    const adminCount = users.filter(u => u.role === 'admin').length

    const deleteDisabledReason = (user: Profile): string | undefined => {
        if (currentUserId !== null && user.id === currentUserId) return 'Нельзя удалить собственную учётную запись'
        if (user.role === 'admin' && adminCount <= 1) return 'Нельзя удалить последнего администратора'
        return undefined
    }

    const isDeleteDisabled = (user: Profile): boolean => deleteDisabledReason(user) !== undefined

    // Что можно выдать: каталог, урезанный лицензией. Модуль, назначенный
    // пользователю раньше, но в лицензию не входящий, показываем отдельно —
    // админ должен его видеть, чтобы снять.
    const assignableModules = licensedCatalog(licenseState === 'invalid' ? [] : licenseModules)
    const assignableIds = new Set(assignableModules.map(mod => mod.id))
    const modulesOutsideLicense = (mods: string[]) => mods.filter(id => !assignableIds.has(id))

    const toggleModule = (modArray: string[], setModArray: (arr: string[]) => void, mod: string) => {
        if (modArray.includes(mod)) {
            setModArray(modArray.filter(m => m !== mod))
        } else {
            setModArray([...modArray, mod])
        }
    }

    if (ctxLoading) {
        return <div className="min-h-screen bg-background flex items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>
    }

    if (role !== 'admin') {
        return (
            <main className="min-h-screen bg-background">
                <Navigation />
                <div className="pt-20 px-6 max-w-6xl mx-auto flex items-center justify-center h-[60vh]">
                    <div className="text-center space-y-4">
                        <div className="bg-destructive/10 p-4 rounded-full inline-flex mx-auto border border-destructive/20">
                            <Shield className="h-10 w-10 text-destructive" />
                        </div>
                        <h2 className="text-2xl font-bold">Доступ запрещен</h2>
                        <p className="text-muted-foreground max-w-md mx-auto">У вас нет прав администратора для просмотра этой страницы. Обратитесь к системному администратору.</p>
                    </div>
                </div>
            </main>
        )
    }

    return (
        <main className="min-h-screen bg-background">
            <Navigation />

            <div className="pt-20 px-6 max-w-6xl mx-auto pb-12">
                <div className="flex items-center justify-between mb-8">
                    <div>
                        <h1 className="text-3xl font-bold flex items-center gap-3">
                            <Shield className="h-8 w-8 text-teal-500" />
                            Админ-панель
                        </h1>
                        <p className="text-muted-foreground mt-2">
                            Управление пользователями и доступными модулями платформы
                        </p>
                        {licenseState !== 'unknown' && (
                            <p className="text-sm text-muted-foreground mt-1">
                                Лицензия разрешает: {licenseState === 'invalid'
                                    ? 'нет действующей лицензии'
                                    : assignableModules.map(mod => mod.name).join(', ') || '—'}
                            </p>
                        )}
                    </div>

                    <button
                        onClick={() => setIsCreateOpen(true)}
                        className="flex items-center gap-2 px-4 py-2 bg-teal-500 hover:bg-teal-600 text-white rounded-lg transition-colors shadow-lg shadow-teal-500/20"
                    >
                        <Plus className="h-4 w-4" />
                        Создать пользователя
                    </button>
                </div>

                {error && (
                    <div className="mb-6 p-4 border border-red-500/20 bg-red-500/10 rounded-xl flex items-start gap-3 text-red-400">
                        <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
                        <div>
                            <p className="font-medium">Ошибка</p>
                            <p className="text-sm opacity-80">{error}</p>
                        </div>
                    </div>
                )}

                {resetDoneEmail && (
                    <div className="mb-6 p-4 border border-emerald-500/20 bg-emerald-500/10 rounded-xl flex items-center justify-between gap-3 text-emerald-400">
                        <div className="flex items-center gap-2 text-sm">
                            <Check className="h-4 w-4 shrink-0" />
                            <span>Пароль для <strong>{resetDoneEmail}</strong> успешно обновлён.</span>
                        </div>
                        <button
                            type="button"
                            onClick={() => setResetDoneEmail(null)}
                            className="p-1 hover:bg-white/10 rounded-md"
                            aria-label="Закрыть уведомление"
                        >
                            <X className="h-4 w-4" />
                        </button>
                    </div>
                )}

                <Tabs defaultValue="users" className="space-y-6">
                    <TabsList>
                        <TabsTrigger value="licenses">Лицензии</TabsTrigger>
                        <TabsTrigger value="users" className="gap-2">
                            <Users className="h-4 w-4" />
                            Пользователи
                        </TabsTrigger>
                        <TabsTrigger value="cameras" className="gap-2">
                            <Camera className="h-4 w-4" />
                            Камеры
                        </TabsTrigger>
                        <TabsTrigger value="pipeline" className="gap-2">
                            <SlidersHorizontal className="h-4 w-4" />
                            Параметры анализа
                        </TabsTrigger>
                        <TabsTrigger value="audit" className="gap-2">
                            <ScrollText className="h-4 w-4" />
                            Журнал действий
                        </TabsTrigger>
                    </TabsList>

                    <TabsContent value="licenses"><LicensePanel admin /></TabsContent>
                    <TabsContent value="users" className="space-y-2">
                        <div className="bg-white/[0.02] border border-border rounded-xl shadow-sm overflow-hidden backdrop-blur-sm">
                            <div className="overflow-x-auto">
                                <table className="w-full text-left border-collapse">
                                    <thead>
                                        <tr className="border-b border-border bg-white/[0.02]">
                                            <th className="px-6 py-4 font-medium text-muted-foreground">Пользователь</th>
                                            <th className="px-6 py-4 font-medium text-muted-foreground">Роль</th>
                                            <th className="px-6 py-4 font-medium text-muted-foreground">Доступные модули</th>
                                            <th className="px-6 py-4 font-medium text-muted-foreground text-right">Действия</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-border">
                                        {loading ? (
                                            <tr>
                                                <td colSpan={4} className="px-6 py-8 text-center text-muted-foreground">
                                                    <Loader2 className="h-6 w-6 animate-spin mx-auto mb-2 opacity-50" />
                                                    Загрузка пользователей...
                                                </td>
                                            </tr>
                                        ) : users.length === 0 ? (
                                            !error && <tr>
                                                <td colSpan={4} className="px-6 py-8 text-center text-muted-foreground">
                                                    Нет зарегистрированных пользователей
                                                </td>
                                            </tr>
                                        ) : (
                                            users.map((u) => (
                                                <tr key={u.id} className="hover:bg-white/[0.01] transition-colors">
                                                    <td className="px-6 py-4 font-medium">{u.email}</td>

                                                    <td className="px-6 py-4">
                                                        {editingId === u.id ? (
                                                            <select
                                                                value={editRole}
                                                                onChange={(e) => setEditRole(e.target.value)}
                                                                className="bg-background border border-border rounded-md px-2 py-1 text-sm focus:outline-none focus:border-teal-500"
                                                            >
                                                                <option value="user">Пользователь</option>
                                                                <option value="admin">Администратор</option>
                                                            </select>
                                                        ) : (
                                                            <span className={`inline-flex px-2 py-1 rounded-md text-xs font-medium ${u.role === 'admin' ? 'bg-purple-500/10 text-purple-400 border border-purple-500/20' : 'bg-muted text-muted-foreground border border-border'
                                                                }`}>
                                                                {u.role === 'admin' ? 'Админ' : 'Пользователь'}
                                                            </span>
                                                        )}
                                                    </td>

                                                    <td className="px-6 py-4">
                                                        {editingId === u.id ? (
                                                            <div className="flex flex-wrap gap-2">
                                                                {assignableModules.map(mod => (
                                                                    <label key={mod.id} className="flex items-center gap-1.5 text-sm cursor-pointer border border-border rounded-md px-2 py-1 hover:bg-white/5 transition-colors">
                                                                        <input
                                                                            type="checkbox"
                                                                            checked={editModules.includes(mod.id)}
                                                                            onChange={() => toggleModule(editModules, setEditModules, mod.id)}
                                                                            className="accent-teal-500"
                                                                        />
                                                                        {mod.name}
                                                                    </label>
                                                                ))}
                                                                {modulesOutsideLicense(editModules).map(id => (
                                                                    <label
                                                                        key={id}
                                                                        className="flex items-center gap-1.5 text-sm cursor-pointer border border-amber-500/40 rounded-md px-2 py-1 text-amber-400 hover:bg-amber-500/10 transition-colors"
                                                                        title="Модуль не входит в купленную лицензию. Пока галочка стоит, сохранение отклонится — снимите её."
                                                                    >
                                                                        <input
                                                                            type="checkbox"
                                                                            checked
                                                                            onChange={() => toggleModule(editModules, setEditModules, id)}
                                                                            className="accent-amber-500"
                                                                        />
                                                                        {moduleName(id)} — вне лицензии
                                                                    </label>
                                                                ))}
                                                                {assignableModules.length === 0 && modulesOutsideLicense(editModules).length === 0 && (
                                                                    <span className="text-sm text-muted-foreground italic">Лицензия не позволяет выдать ни одного модуля</span>
                                                                )}
                                                            </div>
                                                        ) : (
                                                            <div className="flex flex-wrap gap-2">
                                                                {(u.modules || []).map(id => (
                                                                    <span
                                                                        key={id}
                                                                        className={assignableIds.has(id)
                                                                            ? "inline-flex px-2 py-1 rounded-md text-xs font-medium bg-teal-500/10 text-teal-400 border border-teal-500/20"
                                                                            : "inline-flex px-2 py-1 rounded-md text-xs font-medium bg-amber-500/10 text-amber-400 border border-amber-500/20"}
                                                                        title={assignableIds.has(id)
                                                                            ? undefined
                                                                            : 'Модуль не входит в купленную лицензию: воркеры его не запустят, а раздел оператору не виден'}
                                                                    >
                                                                        {moduleName(id)}
                                                                    </span>
                                                                ))}
                                                                {(!u.modules || u.modules.length === 0) && (
                                                                    <span className="text-sm text-muted-foreground italic">Нет назначенных модулей</span>
                                                                )}
                                                            </div>
                                                        )}
                                                    </td>

                                                    <td className="px-6 py-4 text-right">
                                                        {editingId === u.id ? (
                                                            <div className="flex items-center justify-end gap-2">
                                                                <button
                                                                    onClick={() => saveEditing(u.id)}
                                                                    className="p-1.5 text-green-400 hover:bg-green-400/10 rounded-md transition-colors"
                                                                    title="Сохранить"
                                                                >
                                                                    <Save className="h-4 w-4" />
                                                                </button>
                                                                <button
                                                                    onClick={cancelEditing}
                                                                    className="p-1.5 text-red-400 hover:bg-red-400/10 rounded-md transition-colors"
                                                                    title="Отмена"
                                                                >
                                                                    <X className="h-4 w-4" />
                                                                </button>
                                                            </div>
                                                        ) : (
                                                            <div className="flex items-center justify-end gap-2">
                                                                <button
                                                                    onClick={() => startEditing(u)}
                                                                    className="p-1.5 text-muted-foreground hover:bg-white/10 hover:text-foreground rounded-md transition-colors"
                                                                    title="Редактировать модули"
                                                                >
                                                                    <Edit2 className="h-4 w-4" />
                                                                </button>
                                                                <button
                                                                    onClick={() => {
                                                                        setResetTarget(u)
                                                                        setResetPassword('')
                                                                        setResetPasswordConfirm('')
                                                                        setResetError(null)
                                                                    }}
                                                                    className="p-1.5 text-muted-foreground hover:bg-white/10 hover:text-foreground rounded-md transition-colors"
                                                                    aria-label="Задать новый пароль"
                                                                    title="Задать новый пароль"
                                                                >
                                                                    <KeyRound className="h-4 w-4" />
                                                                </button>
                                                                <button
                                                                    onClick={() => openDeleteDialog(u)}
                                                                    disabled={isDeleteDisabled(u)}
                                                                    className="p-1.5 text-muted-foreground hover:bg-red-500/10 hover:text-red-400 rounded-md transition-colors disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-muted-foreground"
                                                                    aria-label="Удалить пользователя"
                                                                    title={deleteDisabledReason(u)}
                                                                >
                                                                    <Trash2 className="h-4 w-4" />
                                                                </button>
                                                            </div>
                                                        )}
                                                    </td>
                                                </tr>
                                            ))
                                        )}
                                    </tbody>
                                </table>
                            </div>
                        </div>
                    </TabsContent>

                    <TabsContent value="cameras" className="mt-6">
                        <CamerasTab />
                    </TabsContent>

                    <TabsContent value="pipeline" className="mt-6">
                        <PipelineSettingsTab />
                    </TabsContent>

                    <TabsContent value="audit" className="mt-6">
                        <AuditLogTab />
                    </TabsContent>
                </Tabs>
            </div>

            <Dialog open={isCreateOpen} onOpenChange={setIsCreateOpen}>
                <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md text-foreground">
                    <DialogHeader>
                        <DialogTitle>Новый пользователь</DialogTitle>
                        <DialogDescription>Данные аккаунта и доступные модули.</DialogDescription>
                    </DialogHeader>
                        <form onSubmit={handleCreateUser} className="space-y-6">
                            <div className="space-y-4">
                                <div className="space-y-2">
                                    <label htmlFor="new-user-email" className="text-sm font-medium">Электронная почта</label>
                                    <Input
                                        id="new-user-email"
                                        type="email"
                                        required
                                        value={newEmail}
                                        onChange={e => setNewEmail(e.target.value)}
                                        className="w-full bg-background text-foreground border border-input rounded-md px-3 py-2 focus:outline-none focus:ring-2 focus:ring-ring"
                                        placeholder="user@example.com"
                                    />
                                </div>

                                <div className="space-y-2">
                                    <label htmlFor="new-user-password" className="text-sm font-medium">Пароль (минимум 6 символов)</label>
                                    <Input
                                        id="new-user-password"
                                        type="password"
                                        required
                                        minLength={6}
                                        value={newPassword}
                                        onChange={e => setNewPassword(e.target.value)}
                                        className="w-full bg-background text-foreground border border-input rounded-md px-3 py-2 focus:outline-none focus:ring-2 focus:ring-ring"
                                        placeholder="••••••••"
                                    />
                                </div>

                                <div className="space-y-2">
                                    <label htmlFor="new-user-role" className="text-sm font-medium">Роль</label>
                                    <select
                                        id="new-user-role"
                                        value={newRole}
                                        onChange={e => setNewRole(e.target.value)}
                                        className="w-full bg-background text-foreground border border-input rounded-md px-3 py-2 focus:outline-none focus:ring-2 focus:ring-ring"
                                    >
                                        <option value="user">Пользователь</option>
                                        <option value="admin">Администратор</option>
                                    </select>
                                </div>

                                <div className="space-y-3 pt-2">
                                    <label className="text-sm font-medium text-muted-foreground mb-2 block border-t border-border pt-4">
                                        Доступные модули
                                    </label>
                                    {licenseState === 'invalid' && (
                                        <p className="text-sm text-red-400">Лицензия недействительна — выдача доступов недоступна.</p>
                                    )}
                                    {licenseState === 'unknown' && (
                                        <p className="text-sm text-amber-400">
                                            Состав лицензии получить не удалось: показан полный список, сервер отклонит всё, что не куплено.
                                        </p>
                                    )}
                                    {assignableModules.map(mod => (
                                        <label key={mod.id} className="flex items-center gap-3 p-3 border border-border rounded-xl cursor-pointer hover:bg-muted transition-colors">
                                            <input
                                                type="checkbox"
                                                checked={newModules.includes(mod.id)}
                                                onChange={() => toggleModule(newModules, setNewModules, mod.id)}
                                                className="h-4 w-4 accent-foreground border-border rounded focus:ring-ring"
                                            />
                                            <span className="font-medium">{mod.name}</span>
                                        </label>
                                    ))}
                                </div>
                            </div>

                            <div className="flex gap-3 pt-4 border-t border-border">
                                <Button
                                    variant="outline"
                                    type="button"
                                    onClick={() => setIsCreateOpen(false)}
                                    className="flex-1"
                                >
                                    Отмена
                                </Button>
                                <Button
                                    type="submit"
                                    disabled={creating}
                                    className="flex-1 gap-2"
                                >
                                    {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Создать'}
                                </Button>
                            </div>
                        </form>
                </DialogContent>
            </Dialog>

            <Dialog open={deleteTarget !== null} onOpenChange={(open) => { if (!open) closeDeleteDialog() }}>
                <DialogContent className="sm:max-w-md text-foreground">
                    <DialogHeader>
                        <DialogTitle>Удалить пользователя?</DialogTitle>
                        <DialogDescription>
                            Вы удаляете учётную запись {deleteTarget?.email}. Действие необратимо: вместе с аккаунтом
                            будут безвозвратно удалены профиль, активные сессии, настройки и история уведомлений,
                            ссылки MAX и чаты ассистента. Восстановить эти данные невозможно.
                        </DialogDescription>
                    </DialogHeader>
                    <label className="flex items-start gap-3 p-3 border border-border rounded-xl cursor-pointer hover:bg-muted transition-colors">
                        <input
                            type="checkbox"
                            checked={deleteAck}
                            onChange={(e) => setDeleteAck(e.target.checked)}
                            className="h-4 w-4 mt-0.5 accent-red-500"
                        />
                        <span className="text-sm font-medium">Понимаю, что действие необратимо</span>
                    </label>
                    <div className="flex gap-3 pt-4 border-t border-border">
                        <Button
                            variant="outline"
                            type="button"
                            onClick={closeDeleteDialog}
                            disabled={deleting}
                            className="flex-1"
                        >
                            Отмена
                        </Button>
                        <Button
                            type="button"
                            onClick={confirmDelete}
                            disabled={!deleteAck || deleting}
                            className="flex-1 gap-2 bg-red-500 hover:bg-red-600 text-white"
                        >
                            {deleting ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Удалить'}
                        </Button>
                    </div>
                </DialogContent>
            </Dialog>

            <Dialog
                open={resetTarget !== null}
                onOpenChange={(open) => {
                    if (!open && !resetting) {
                        setResetTarget(null)
                        setResetError(null)
                    }
                }}
            >
                <DialogContent className="sm:max-w-md text-foreground">
                    <DialogHeader>
                        <DialogTitle>Новый пароль пользователя</DialogTitle>
                        <DialogDescription>
                            Задайте новый пароль для {resetTarget?.email}. Действие будет зафиксировано в «Журнале действий».
                        </DialogDescription>
                    </DialogHeader>
                    <form
                        onSubmit={async (e) => {
                            e.preventDefault()
                            if (!resetTarget) return
                            setResetError(null)
                            if (resetPassword.length < 6) {
                                setResetError('Пароль должен содержать не менее 6 символов')
                                return
                            }
                            if (resetPassword !== resetPasswordConfirm) {
                                setResetError('Пароли не совпадают')
                                return
                            }
                            setResetting(true)
                            try {
                                const res = await fetch('/api/admin/users', {
                                    method: 'PATCH',
                                    headers: { 'Content-Type': 'application/json' },
                                    body: JSON.stringify({ id: resetTarget.id, password: resetPassword }),
                                })
                                const data = await res.json().catch(() => ({}))
                                if (!res.ok) throw new Error(data.error || 'Не удалось обновить пароль')
                                const targetEmail = resetTarget.email
                                setResetTarget(null)
                                setResetPassword('')
                                setResetPasswordConfirm('')
                                setResetDoneEmail(targetEmail)
                            } catch (err: any) {
                                setResetError(err.message || 'Не удалось обновить пароль')
                            } finally {
                                setResetting(false)
                            }
                        }}
                        className="space-y-4 ym-hide-content"
                    >
                        <div className="space-y-2">
                            <label htmlFor="reset-user-password" className="text-sm font-medium">Новый пароль</label>
                            <Input
                                id="reset-user-password"
                                type="password"
                                required
                                minLength={6}
                                value={resetPassword}
                                onChange={(e) => setResetPassword(e.target.value)}
                                placeholder="Минимум 6 символов"
                                disabled={resetting}
                            />
                        </div>
                        <div className="space-y-2">
                            <label htmlFor="reset-user-password-confirm" className="text-sm font-medium">Повторите пароль</label>
                            <Input
                                id="reset-user-password-confirm"
                                type="password"
                                required
                                minLength={6}
                                value={resetPasswordConfirm}
                                onChange={(e) => setResetPasswordConfirm(e.target.value)}
                                placeholder="Повторите новый пароль"
                                disabled={resetting}
                            />
                        </div>
                        {resetError && <p className="text-sm text-red-400">{resetError}</p>}
                        <div className="flex gap-3 pt-4 border-t border-border">
                            <Button
                                variant="outline"
                                type="button"
                                onClick={() => {
                                    setResetTarget(null)
                                    setResetError(null)
                                }}
                                disabled={resetting}
                                className="flex-1"
                            >
                                Отмена
                            </Button>
                            <Button type="submit" disabled={resetting} className="flex-1 gap-2">
                                {resetting ? <Loader2 className="h-4 w-4 animate-spin" /> : 'Сохранить пароль'}
                            </Button>
                        </div>
                    </form>
                </DialogContent>
            </Dialog>

        </main>
    )
}
