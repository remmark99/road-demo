"use client"

import { useCallback, useEffect, useMemo, useState } from "react"
import {
    AlertCircle,
    ArrowRight,
    CheckCircle2,
    ChevronLeft,
    ChevronRight,
    Download,
    Loader2,
    RefreshCw,
    RotateCcw,
    Search,
    XCircle,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "@/components/ui/select"
import {
    AUDIT_ACTIONS,
    AUDIT_ACTION_LABELS,
    AUDIT_OBJECT_TYPE_LABELS,
    formatAuditChange,
    formatAuditObject,
    formatAuditTimeLocal,
    formatAuditTimeUtc,
    type AuditLogRow,
} from "@/lib/audit/present"

interface SettingObjectOption {
    id: string
    label: string
}

interface AuditLogApiResponse {
    rows: AuditLogRow[]
    total: number
    page: number
    pageSize: number
    actors: string[]
    settingObjects: SettingObjectOption[]
}

const PAGE_SIZES = [25, 50, 100] as const

function localDateInputValue(offsetDays = 0): string {
    const ms = Date.now() + offsetDays * 86_400_000 + 5 * 3600_000
    return new Date(ms).toISOString().slice(0, 10)
}

export function AuditLogTab() {
    const [rows, setRows] = useState<AuditLogRow[]>([])
    const [total, setTotal] = useState(0)
    const [actors, setActors] = useState<string[]>([])
    const [settingObjects, setSettingObjects] = useState<SettingObjectOption[]>([])
    const [loading, setLoading] = useState(true)
    const [exporting, setExporting] = useState(false)
    const [error, setError] = useState<string | null>(null)

    const [page, setPage] = useState(0)
    const [pageSize, setPageSize] = useState<number>(25)

    // Фильтры
    const [emailInput, setEmailInput] = useState("")
    const [emailQuery, setEmailQuery] = useState("")
    const [actor, setActor] = useState<string>("all")
    const [action, setAction] = useState<string>("all")
    const [objectType, setObjectType] = useState<string>("all")
    const [objectInput, setObjectInput] = useState("")
    const [objectQuery, setObjectQuery] = useState("")
    const [from, setFrom] = useState("")
    const [to, setTo] = useState("")

    // Debounce текстовых полей поиска (email и объект)
    useEffect(() => {
        const timer = window.setTimeout(() => {
            setEmailQuery(emailInput.trim())
            setPage(0)
        }, 250)
        return () => window.clearTimeout(timer)
    }, [emailInput])

    useEffect(() => {
        const timer = window.setTimeout(() => {
            setObjectQuery(objectInput.trim())
            setPage(0)
        }, 250)
        return () => window.clearTimeout(timer)
    }, [objectInput])

    const buildQueryString = useCallback(
        (includePagination: boolean) => {
            const params = new URLSearchParams()
            if (includePagination) {
                params.set("page", String(page))
                params.set("pageSize", String(pageSize))
            }
            if (from) params.set("from", from)
            if (to) params.set("to", to)
            if (actor !== "all") params.set("actor", actor)
            if (emailQuery) params.set("email", emailQuery)
            if (action !== "all") params.set("action", action)
            if (objectType !== "all") params.set("objectType", objectType)
            if (objectQuery) params.set("object", objectQuery)
            return params.toString()
        },
        [page, pageSize, from, to, actor, emailQuery, action, objectType, objectQuery],
    )

    const loadLog = useCallback(async () => {
        setLoading(true)
        setError(null)
        try {
            const qs = buildQueryString(true)
            const res = await fetch(`/api/admin/audit-log${qs ? `?${qs}` : ""}`, {
                cache: "no-store",
            })
            const body = await res.json().catch(() => ({}))
            if (!res.ok) {
                throw new Error(body?.error || "Не удалось загрузить журнал действий")
            }
            const data = body as AuditLogApiResponse
            setRows(data.rows ?? [])
            setTotal(data.total ?? 0)
            setActors(data.actors ?? [])
            setSettingObjects(data.settingObjects ?? [])
        } catch (err) {
            setRows([])
            setTotal(0)
            setError(err instanceof Error ? err.message : "Не удалось загрузить журнал действий")
        } finally {
            setLoading(false)
        }
    }, [buildQueryString])

    useEffect(() => {
        loadLog()
    }, [loadLog])

    const hasFilters = Boolean(
        emailInput ||
            actor !== "all" ||
            action !== "all" ||
            objectType !== "all" ||
            objectInput ||
            from ||
            to,
    )

    const resetFilters = () => {
        setEmailInput("")
        setEmailQuery("")
        setActor("all")
        setAction("all")
        setObjectType("all")
        setObjectInput("")
        setObjectQuery("")
        setFrom("")
        setTo("")
        setPage(0)
    }

    const applyPeriodPreset = (days: number | null) => {
        if (days === null) {
            setFrom("")
            setTo("")
        } else if (days === 0) {
            const today = localDateInputValue(0)
            setFrom(today)
            setTo(today)
        } else {
            setFrom(localDateInputValue(-(days - 1)))
            setTo(localDateInputValue(0))
        }
        setPage(0)
    }

    const handleExport = async () => {
        setExporting(true)
        setError(null)
        try {
            const qs = buildQueryString(false)
            const res = await fetch(`/api/admin/audit-log/export${qs ? `?${qs}` : ""}`)
            if (!res.ok) {
                const body = await res.json().catch(() => ({}))
                throw new Error(body?.error || "Не удалось выгрузить Excel")
            }
            const blob = await res.blob()
            const disposition = res.headers.get("content-disposition") ?? ""
            const match = disposition.match(/filename\*=UTF-8''([^;]+)/i)
            const filename = match ? decodeURIComponent(match[1]) : "Журнал действий администраторов.xlsx"
            const url = URL.createObjectURL(blob)
            const link = document.createElement("a")
            link.href = url
            link.download = filename
            document.body.appendChild(link)
            link.click()
            link.remove()
            URL.revokeObjectURL(url)
        } catch (err) {
            setError(err instanceof Error ? err.message : "Не удалось выгрузить Excel")
        } finally {
            setExporting(false)
        }
    }

    const totalPages = Math.max(1, Math.ceil(total / pageSize))
    const shownFrom = total === 0 ? 0 : page * pageSize + 1
    const shownTo = Math.min(total, (page + 1) * pageSize)

    const selectedSettingOption = useMemo(
        () => (settingObjects.some((opt) => opt.id === objectInput) ? objectInput : "custom"),
        [settingObjects, objectInput],
    )

    return (
        <div className="space-y-4">
            {/* Панель фильтров и действий */}
            <div className="bg-white/[0.02] border border-border rounded-xl p-4 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="text-muted-foreground mr-1">Период:</span>
                        <Button
                            type="button"
                            variant={!from && !to ? "secondary" : "ghost"}
                            size="sm"
                            className="h-7 px-2.5 text-xs"
                            onClick={() => applyPeriodPreset(null)}
                        >
                            Всё время
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2.5 text-xs"
                            onClick={() => applyPeriodPreset(0)}
                        >
                            Сегодня
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2.5 text-xs"
                            onClick={() => applyPeriodPreset(7)}
                        >
                            7 дней
                        </Button>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-7 px-2.5 text-xs"
                            onClick={() => applyPeriodPreset(30)}
                        >
                            30 дней
                        </Button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        {hasFilters && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={resetFilters}
                                className="gap-1.5"
                            >
                                <RotateCcw className="h-3.5 w-3.5" />
                                Сбросить
                            </Button>
                        )}
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={loadLog}
                            disabled={loading}
                            className="gap-1.5"
                        >
                            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                            Обновить
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={handleExport}
                            disabled={exporting || loading}
                            className="gap-1.5"
                        >
                            {exporting ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                                <Download className="h-3.5 w-3.5" />
                            )}
                            Выгрузить в Excel
                        </Button>
                    </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
                    {/* Поиск по email */}
                    <div className="space-y-1 lg:col-span-2">
                        <label className="text-xs text-muted-foreground">Поиск по email автора</label>
                        <div className="relative">
                            <Search className="h-4 w-4 text-muted-foreground absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <Input
                                value={emailInput}
                                onChange={(e) => setEmailInput(e.target.value)}
                                placeholder="user@admsurgut.ru"
                                className="pl-8"
                            />
                        </div>
                    </div>

                    {/* Фильтр по человеку */}
                    <div className="space-y-1">
                        <label className="text-xs text-muted-foreground">Кто выполнил</label>
                        <Select
                            value={actor}
                            onValueChange={(value) => {
                                setActor(value)
                                setPage(0)
                            }}
                        >
                            <SelectTrigger className="w-full">
                                <SelectValue placeholder="Все авторы" />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">Все авторы</SelectItem>
                                {actors.map((item) => (
                                    <SelectItem key={item} value={item}>
                                        {item}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>

                    {/* Фильтр по типу действия */}
                    <div className="space-y-1">
                        <label className="text-xs text-muted-foreground">Тип действия</label>
                        <Select
                            value={action}
                            onValueChange={(value) => {
                                setAction(value)
                                setPage(0)
                            }}
                        >
                            <SelectTrigger className="w-full">
                                <SelectValue placeholder="Все действия" />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">Все действия</SelectItem>
                                {AUDIT_ACTIONS.map((act) => (
                                    <SelectItem key={act} value={act}>
                                        {AUDIT_ACTION_LABELS[act] ?? act}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>

                    {/* Даты периода */}
                    <div className="space-y-1">
                        <label className="text-xs text-muted-foreground">С даты</label>
                        <Input
                            type="date"
                            value={from}
                            onChange={(e) => {
                                setFrom(e.target.value)
                                setPage(0)
                            }}
                        />
                    </div>
                    <div className="space-y-1">
                        <label className="text-xs text-muted-foreground">По дату</label>
                        <Input
                            type="date"
                            value={to}
                            onChange={(e) => {
                                setTo(e.target.value)
                                setPage(0)
                            }}
                        />
                    </div>
                </div>

                {/* Фильтры по объекту (тип + конкретный параметр или аккаунт) */}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1">
                    <div className="space-y-1">
                        <label className="text-xs text-muted-foreground">Раздел объекта</label>
                        <Select
                            value={objectType}
                            onValueChange={(value) => {
                                setObjectType(value)
                                setPage(0)
                            }}
                        >
                            <SelectTrigger className="w-full">
                                <SelectValue placeholder="Все разделы" />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">Все объекты</SelectItem>
                                <SelectItem value="user">Пользователи</SelectItem>
                                <SelectItem value="setting">Параметры анализа</SelectItem>
                                <SelectItem value="stop">Остановки</SelectItem>
                            </SelectContent>
                        </Select>
                    </div>

                    {settingObjects.length > 0 && (
                        <div className="space-y-1">
                            <label className="text-xs text-muted-foreground">Параметр из журнала</label>
                            <Select
                                value={selectedSettingOption}
                                onValueChange={(value) => {
                                    const next = value === "custom" ? "" : value
                                    setObjectInput(next)
                                    setObjectQuery(next)
                                    setPage(0)
                                }}
                            >
                                <SelectTrigger className="w-full">
                                    <SelectValue placeholder="Выберите параметр" />
                                </SelectTrigger>
                                <SelectContent>
                                    <SelectItem value="custom">Любой параметр / вручную</SelectItem>
                                    {settingObjects.map((item) => (
                                        <SelectItem key={item.id} value={item.id}>
                                            {item.label} ({item.id})
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>
                    )}

                    <div className={settingObjects.length > 0 ? "space-y-1" : "space-y-1 sm:col-span-2"}>
                        <label className="text-xs text-muted-foreground">
                            Фильтр по объекту (ключ параметра, название или email аккаунта)
                        </label>
                        <Input
                            value={objectInput}
                            onChange={(e) => setObjectInput(e.target.value)}
                            placeholder="Например: sensor_temp_min или user@example.ru"
                        />
                    </div>
                </div>
            </div>

            {error && (
                <div className="p-4 border border-red-500/20 bg-red-500/10 rounded-xl flex items-start gap-3 text-red-400">
                    <AlertCircle className="h-5 w-5 shrink-0 mt-0.5" />
                    <div className="text-sm">{error}</div>
                </div>
            )}

            {/* Таблица журнала */}
            <div className="bg-white/[0.02] border border-border rounded-xl shadow-sm overflow-hidden backdrop-blur-sm">
                <div className="overflow-x-auto">
                    <table className="w-full text-left border-collapse text-sm">
                        <thead>
                            <tr className="border-b border-border bg-white/[0.02]">
                                <th className="px-4 py-3.5 font-medium text-muted-foreground whitespace-nowrap">Время</th>
                                <th className="px-4 py-3.5 font-medium text-muted-foreground">Кто (email)</th>
                                <th className="px-4 py-3.5 font-medium text-muted-foreground">Действие</th>
                                <th className="px-4 py-3.5 font-medium text-muted-foreground">Объект</th>
                                <th className="px-4 py-3.5 font-medium text-muted-foreground">Что изменилось (было → стало)</th>
                                <th className="px-4 py-3.5 font-medium text-muted-foreground whitespace-nowrap">Результат</th>
                            </tr>
                        </thead>
                        <tbody className="divide-y divide-border">
                            {loading ? (
                                <tr>
                                    <td colSpan={6} className="px-6 py-10 text-center text-muted-foreground">
                                        <Loader2 className="h-6 w-6 animate-spin mx-auto mb-2 opacity-50" />
                                        Загрузка журнала действий...
                                    </td>
                                </tr>
                            ) : rows.length === 0 ? (
                                <tr>
                                    <td colSpan={6} className="px-6 py-10 text-center text-muted-foreground">
                                        {hasFilters
                                            ? "По выбранным фильтрам записей не найдено"
                                            : "В журнале пока нет записей"}
                                    </td>
                                </tr>
                            ) : (
                                rows.map((row) => {
                                    const obj = formatAuditObject(row)
                                    const change = formatAuditChange(row)
                                    const ok = row.result === "success"
                                    return (
                                        <tr key={row.id} className="hover:bg-white/[0.01] transition-colors align-top">
                                            <td className="px-4 py-3 whitespace-nowrap">
                                                <div className="font-medium tabular-nums">
                                                    {formatAuditTimeLocal(row.created_at)}
                                                </div>
                                                <div className="text-xs text-muted-foreground tabular-nums">
                                                    {formatAuditTimeUtc(row.created_at)}
                                                </div>
                                            </td>
                                            <td className="px-4 py-3">
                                                <div className="font-medium break-all">
                                                    {row.actor_email || "Система"}
                                                </div>
                                                {row.ip && (
                                                    <div className="text-xs text-muted-foreground">{row.ip}</div>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 whitespace-nowrap">
                                                <Badge variant="outline">
                                                    {AUDIT_ACTION_LABELS[row.action] || row.action}
                                                </Badge>
                                                <div className="text-xs text-muted-foreground mt-1">
                                                    {AUDIT_OBJECT_TYPE_LABELS[row.object_type] || row.object_type}
                                                </div>
                                            </td>
                                            <td className="px-4 py-3 max-w-[260px]">
                                                <div className="font-medium break-words">{obj.primary}</div>
                                                {obj.secondary && (
                                                    <div className="text-xs text-muted-foreground font-mono break-all">
                                                        {obj.secondary}
                                                    </div>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 max-w-[380px]">
                                                {row.action === 'stop.activation' ? (
                                                    <details className="text-xs leading-relaxed">
                                                        <summary className="cursor-pointer font-medium">{change.summary}</summary>
                                                        <p>До · {change.before}</p>
                                                        <p>После · {change.after}</p>
                                                    </details>
                                                ) : (
                                                <div className="flex flex-wrap items-center gap-1.5 text-xs leading-relaxed">
                                                    <span className="px-1.5 py-0.5 rounded bg-secondary text-muted-foreground break-words">
                                                        {change.before}
                                                    </span>
                                                    <ArrowRight className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                                                    <span className="px-1.5 py-0.5 rounded bg-secondary font-medium text-foreground break-words">
                                                        {change.after}
                                                    </span>
                                                </div>
                                                )}
                                                {row.error && (
                                                    <div className="mt-1.5 text-xs text-red-400 break-words">
                                                        {row.error}
                                                    </div>
                                                )}
                                            </td>
                                            <td className="px-4 py-3 whitespace-nowrap">
                                                {ok ? (
                                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-emerald-500/15 text-emerald-400 border border-emerald-500/30">
                                                        <CheckCircle2 className="h-3.5 w-3.5" />
                                                        Успешно
                                                    </span>
                                                ) : (
                                                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium bg-red-500/15 text-red-400 border border-red-500/30">
                                                        <XCircle className="h-3.5 w-3.5" />
                                                        Ошибка
                                                    </span>
                                                )}
                                            </td>
                                        </tr>
                                    )
                                })
                            )}
                        </tbody>
                    </table>
                </div>

                {/* Пагинация */}
                <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 border-t border-border bg-white/[0.01] text-sm">
                    <div className="text-muted-foreground">
                        {total === 0
                            ? "Записей: 0"
                            : `Показаны ${shownFrom}–${shownTo} из ${total}`}
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2">
                            <span className="text-xs text-muted-foreground">На странице:</span>
                            <Select
                                value={String(pageSize)}
                                onValueChange={(v) => {
                                    setPageSize(Number(v))
                                    setPage(0)
                                }}
                            >
                                <SelectTrigger className="w-20 h-8">
                                    <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                    {PAGE_SIZES.map((size) => (
                                        <SelectItem key={size} value={String(size)}>
                                            {size}
                                        </SelectItem>
                                    ))}
                                </SelectContent>
                            </Select>
                        </div>

                        <div className="flex items-center gap-1">
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-8 px-2.5"
                                disabled={loading || page <= 0}
                                onClick={() => setPage((p) => Math.max(0, p - 1))}
                            >
                                <ChevronLeft className="h-4 w-4" />
                                Назад
                            </Button>
                            <span className="px-2 text-xs text-muted-foreground tabular-nums">
                                Стр. {Math.min(page + 1, totalPages)} из {totalPages}
                            </span>
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                className="h-8 px-2.5"
                                disabled={loading || page + 1 >= totalPages}
                                onClick={() => setPage((p) => p + 1)}
                            >
                                Вперёд
                                <ChevronRight className="h-4 w-4" />
                            </Button>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    )
}
