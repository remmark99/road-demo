import 'server-only'
import { createClient } from '@supabase/supabase-js'
import { createNotificationAdminClient } from '@/lib/notifications/admin'
import { getActiveLicense, stopCapacity, type LicensePayload } from '../license'
import { inventoryModules, parseResourceScopes, russianCameraName, russianModuleLabel, type LicenseDetail, type LicenseStop } from './resources'
import { parseCustomerBindings, licenseStatus, type CustomerLicense, type LicenseResponse } from './types'

export function registryConfigured() {
  return Boolean(process.env.LICENSE_DB_URL && process.env.LICENSE_DB_SERVICE_ROLE_KEY)
}

// На сервере заказчика реестра и его ключей нет намеренно. Лицензия этого сервера —
// подписанный license.key, без демо-модулей: LICENSE_DEMO_MODULES лицензией не является.
function readSignedLicense(): LicenseResponse {
  const license = getActiveLicense()
  if (!license) return { licenses: [], moduleLabels: {}, linked: true, registry: false }
  return {
    licenses: [{
      id: license.license_id, license_id: license.license_id, customer_id: '', customer: license.customer,
      contract_no: license.contract_no ?? null,
      status: licenseStatus('active', license.expires_at), issued_at: license.issued_at, expires_at: license.expires_at,
      modules: license.modules, max_active_stops: license.max_active_stops, users: [], support: [], source: 'signed',
    }],
    moduleLabels: {},
    linked: true,
    registry: false,
  }
}

// Админский роут обслуживает двух разных зрителей: вендора, у которого есть реестр
// и видны все клиенты, и администратора инстанса заказчика, у которого реестра нет
// и есть только подписанный license.key этого сервера. Ветку выбирает сервер по
// наличию реестра, а не запрос: инстанс не может выдать себя за вендора.
export async function readLicensesForAdmin(): Promise<LicenseResponse> {
  return registryConfigured() ? readCustomerLicenses() : readSignedLicense()
}

// The DB stores customers, not platform auth users. Bind only by explicitly configured UUIDs.
export async function readCustomerLicenses(userId?: string): Promise<LicenseResponse> {
  if (userId && !registryConfigured()) return readSignedLicense()
  const bindings = parseCustomerBindings(process.env.LICENSE_USER_CUSTOMERS)
  const customerId = userId ? bindings[userId] : undefined
  if (userId && !customerId) return { licenses: [], moduleLabels: {}, linked: false, registry: true }
  const url = process.env.LICENSE_DB_URL
  const key = process.env.LICENSE_DB_SERVICE_ROLE_KEY
  if (!url || !key) throw new Error('License DB is not configured')
  const db = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  const licenses: LicenseResponse['licenses'] = []
  const batchSize = 200
  for (let start = 0; ;) {
    let query = db.from('licenses').select('id,license_id,customer_id,contract_no,status,issued_at,expires_at,modules,max_active_stops,customers(name)', { count: 'exact' }).order('id').range(start, start + batchSize - 1)
    if (customerId) query = query.eq('customer_id', customerId)
    const { data, error, count } = await query
    if (error || !data) throw new Error('License DB read failed')
    for (const row of data) {
      const customer = Array.isArray(row.customers) ? row.customers[0] : row.customers
      licenses.push({ id: row.id, license_id: row.license_id, customer_id: row.customer_id,
        customer: customer?.name || 'Клиент не указан', contract_no: row.contract_no,
        status: licenseStatus(row.status, row.expires_at), issued_at: row.issued_at,
        expires_at: row.expires_at, modules: row.modules || [], max_active_stops: row.max_active_stops ?? undefined, users: [], support: [] })
    }
    if (count === null || count === undefined) throw new Error('License count unavailable')
    start += data.length
    if (start >= count) break
    if (!data.length) throw new Error('License pagination did not advance')
  }
  const { data: modules, error: moduleError } = await db.from('license_modules').select('key,label')
  if (moduleError) throw new Error('License modules read failed')
  await attachSupport(db, licenses)
  if (!userId) {
    await attachSigningState(db, licenses)
    const userIds = Object.keys(bindings).filter(id => licenses.some(l => l.customer_id === bindings[id]))
    if (userIds.length) {
      const { data: profiles, error } = await createNotificationAdminClient().from('profiles').select('id,email').in('id', userIds)
      if (error) throw new Error('License user read failed')
      for (const license of licenses) license.users = (profiles || []).filter(p => bindings[p.id] === license.customer_id)
    }
  }
  return { licenses, moduleLabels: Object.fromEntries((modules || []).map(m => [m.key, m.label])), linked: true, registry: true }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- реестр без сгенерированных типов
type RegistryClient = ReturnType<typeof createClient<any>>
// PostgREST: таблицы ещё нет — реестр до sql/003_admin_panel.sql.
const MISSING_TABLE = new Set(['PGRST205', '42P01'])

async function attachSupport(db: RegistryClient, licenses: CustomerLicense[]) {
  const byLicenseId = new Map(licenses.map(license => [license.license_id, license]))
  for (let start = 0; start < licenses.length; start += 200) {
    const ids = licenses.slice(start, start + 200).map(license => license.license_id)
    const { data, error } = await db.from('license_support').select('license_id,module,support_until').in('license_id', ids)
    if (error && MISSING_TABLE.has(error.code)) return
    if (error || !data) throw new Error('License support read failed')
    for (const row of data) byLicenseId.get(row.license_id)?.support.push({ module: row.module, support_until: row.support_until })
  }
}

// Удостоверение читается только для админа и наружу не отдаётся: нужен лишь факт,
// совпадают ли права в реестре с подписанными в license.key.
async function attachSigningState(db: RegistryClient, licenses: CustomerLicense[]) {
  const byId = new Map(licenses.map(license => [license.id, license]))
  for (let start = 0; start < licenses.length; start += 200) {
    const ids = licenses.slice(start, start + 200).map(license => license.id)
    const { data, error } = await db.from('licenses').select('id,signed:credential_payload').in('id', ids)
    if (error || !data) throw new Error('License signing state read failed')
    for (const row of data) {
      const license = byId.get(row.id)
      if (license) license.needs_signing = license.status !== 'revoked' && !signedMatches(row.signed, license)
    }
  }
}

function signedMatches(signed: unknown, license: CustomerLicense): boolean {
  if (!signed || typeof signed !== 'object') return false
  const payload = signed as LicensePayload
  try {
    if (stopCapacity(payload) !== license.max_active_stops) return false
  } catch { return false }
  const sameModules = payload.modules.length === license.modules.length && payload.modules.every(m => license.modules.includes(m))
  return sameModules &&
    typeof payload.expires_at === 'string' && license.expires_at !== null &&
    Date.parse(payload.expires_at) === Date.parse(license.expires_at)
}

// Resource display does not alter the signed license or grant access to streams.
// Verify customer ownership before reading inventory with the service-role client.
export async function readLicenseDetail(id: string, userId?: string): Promise<LicenseDetail | null> {
  if (userId && !registryConfigured()) return readSignedLicenseDetail(id)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null
  const { licenses, moduleLabels } = await readCustomerLicenses(userId)
  const license = licenses.find(row => row.id === id)
  if (!license) return null
  const scope = parseResourceScopes(process.env.LICENSE_RESOURCE_SCOPES)[id]
  const result: LicenseDetail = { license, moduleLabels, assigned: !!scope, city: scope ? 'Сургут' : null,
    stops: [], cameras: [], inventorySource: scope ? 'assigned' : 'unavailable', cameraCount: 0 }
  if (!scope) {
    // This instance's customer is configured explicitly; a user binding or customer
    // name is never used to grant access to another city's inventory.
    if (license.customer_id !== process.env.LICENSE_PLATFORM_CUSTOMER_ID) return result
    return readPlatformInventory(result)
  }
  if (!scope.stopIds.length) return result
  const inventory = createNotificationAdminClient()
  for (let start = 0; start < scope.stopIds.length; start += 100) {
    const ids = scope.stopIds.slice(start, start + 100)
    const { data: stops, error } = await inventory.from('bus_stops').select('id,name,address').in('id', ids)
    if (error || !stops || stops.length !== ids.length) throw new Error('Incomplete stop assignment')
    const byId = new Map<number, LicenseStop>(stops.map(stop => [stop.id, {
      id: stop.id, name: stop.name || `Остановка №${stop.id}`, address: stop.address, cameras: [],
    }]))
    let offset = 0
    for (;;) {
      const { data: cameras, error: cameraError, count } = await inventory.from('cameras')
        .select('id,camera_index,name,module,bus_stop_id', { count: 'exact' })
        .in('bus_stop_id', ids).order('id').range(offset, offset + 199)
      if (cameraError || !cameras || count == null) throw new Error('Camera inventory read failed')
      for (const camera of cameras) {
        const stop = byId.get(camera.bus_stop_id)
        if (!stop) throw new Error('Camera outside configured scope')
        stop.cameras.push({ id: camera.id, name: russianCameraName(camera.name, camera.camera_index, camera.id),
          module: russianModuleLabel(camera.module || 'stops', moduleLabels) })
        result.cameras.push({ ...stop.cameras[stop.cameras.length - 1], stopId: stop.id, stopName: stop.name })
        result.cameraCount++
      }
      offset += cameras.length
      if (offset >= count) break
      if (!cameras.length) throw new Error('Camera pagination did not advance')
    }
    result.stops.push(...byId.values())
  }
  result.stops.sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  return result
}

// Вендорский вход в ту же карточку: без реестра показывать нечего, кроме
// подписанной лицензии этого сервера.
export async function readLicenseDetailForAdmin(id: string): Promise<LicenseDetail | null> {
  return registryConfigured() ? readLicenseDetail(id) : readSignedLicenseDetail(id)
}

// Карточка подписанной лицензии: камеры не перечисляем, а считаем по купленным
// модулям — администратору нужен фактический размер инвентаря, а не
// сотни строк инвентаря.
async function readSignedLicenseDetail(id: string): Promise<LicenseDetail | null> {
  const result = signedDetail(id)
  if (!result) return null
  try {
    return await countLicensedCameras(result)
  } catch {
    // Сбой чтения инвентаря не должен уносить саму лицензию: числа не показываем.
    return result
  }
}

async function countLicensedCameras(result: LicenseDetail): Promise<LicenseDetail> {
  const modules = inventoryModules(result.license.modules)
  if (!modules.length) return result
  const inventory = createNotificationAdminClient()
  let connected = 0
  for (const moduleKey of modules) {
    const { count, error } = await inventory.from('cameras').select('id', { count: 'exact', head: true }).eq('module', moduleKey)
    if (error || count == null) throw new Error('Licensed camera count failed')
    connected += count
  }
  result.inventorySource = 'platform'
  result.cameraCount = connected
  return result
}

function signedDetail(id: string): LicenseDetail | null {
  const { licenses, moduleLabels } = readSignedLicense()
  const license = licenses.find(row => row.id === id)
  return license ? { license, moduleLabels, assigned: false, city: null, stops: [], cameras: [], inventorySource: 'unavailable', cameraCount: 0 } : null
}

async function readPlatformInventory(result: LicenseDetail): Promise<LicenseDetail> {
  const modules = inventoryModules(result.license.modules)
  result.inventorySource = 'platform'
  result.city = 'Сургут'
  if (!modules.length) return result
  const inventory = createNotificationAdminClient()
  const rows: { id: number; camera_index: number | null; name: string | null; module: string; bus_stop_id: number | null }[] = []
  for (let offset = 0; ;) {
    const { data, error, count } = await inventory.from('cameras')
      .select('id,camera_index,name,module,bus_stop_id', { count: 'exact' })
      .in('module', modules).order('id').range(offset, offset + 199)
    if (error || !data || count == null) throw new Error('Platform camera inventory read failed')
    if (data.some(camera => !modules.includes(camera.module))) throw new Error('Camera outside licensed modules')
    rows.push(...data)
    offset += data.length
    if (offset >= count) break
    if (!data.length) throw new Error('Platform camera pagination did not advance')
  }
  const stopIds = [...new Set(rows.flatMap(row => row.bus_stop_id == null ? [] : [row.bus_stop_id]))]
  const stops = new Map<number, LicenseStop>()
  for (let start = 0; start < stopIds.length; start += 100) {
    const { data, error } = await inventory.from('bus_stops').select('id,name,address').in('id', stopIds.slice(start, start + 100))
    if (error || !data) throw new Error('Platform stop inventory read failed')
    for (const stop of data) stops.set(stop.id, { id: stop.id, name: stop.name || `Остановка №${stop.id}`, address: stop.address, cameras: [] })
  }
  result.cameras = rows.map(row => {
    const stop = row.bus_stop_id == null ? undefined : stops.get(row.bus_stop_id)
    const camera = { id: row.id, name: russianCameraName(row.name, row.camera_index, row.id), module: russianModuleLabel(row.module, result.moduleLabels) }
    if (stop) stop.cameras.push(camera)
    return { ...camera, stopId: row.bus_stop_id, stopName: stop?.name || null }
  })
  result.stops = [...stops.values()].sort((a, b) => a.name.localeCompare(b.name, 'ru'))
  result.cameraCount = result.cameras.length
  return result
}
