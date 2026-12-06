const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript')
const root = path.resolve(__dirname, '..')
function load(file) {
  const module = { exports: {} }
  const code = ts.transpileModule(fs.readFileSync(path.resolve(root, file), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
  new Function('require', 'module', 'exports', code)(require, module, module.exports)
  return module.exports
}
const { stopConditionAt, resolveThresholds, climateSampleHours, DEFAULT_CONDITION_THRESHOLDS: norms } = load('lib/stop-conditions.ts')
const H = 3_600_000, T = Date.parse('2026-11-10T12:30:00Z')
const series = (over = {}) => ({ climate: [[T - 30 * 60_000, 18, 50]], incidents: [], ...over })

test('state is sensors only: temperature, humidity, glass; one violation orange, two or more red', () => {
  assert.equal(stopConditionAt(series(), norms, T).level, 'ok')
  const hot = stopConditionAt(series({ climate: [[T - 60_000, 35, 50]] }), norms, T)
  assert.deepEqual([hot.level, hot.issues], ['warn', ['Температура вне нормы']])
  const bad = stopConditionAt(series({ climate: [[T - 60_000, 35, 90]], incidents: [T - 10 * 60_000] }), norms, T)
  assert.deepEqual([bad.level, bad.issues], ['bad', ['Температура вне нормы', 'Влажность вне нормы', 'Стекло: сработал датчик']])
})

test('bins and cameras no longer affect the state: a stop with cameras only has no data', () => {
  const s = { climate: [], bins: [[T - H, null]], incidents: [] }
  assert.equal(stopConditionAt(s, norms, T, { hasCameras: true }).level, 'unknown')
  assert.equal(stopConditionAt(undefined, norms, T, { hasCameras: true }).level, 'unknown')
})

test('history is judged at the slider moment: old glass alarms and future data do not count', () => {
  const s = series({ climate: [[T - 2 * H, 18, 50], [T + 10 * 60_000, 40, 50]], incidents: [T - 2 * H, T + 60_000] })
  const at = stopConditionAt(s, norms, T)
  assert.deepEqual([at.level, at.temperature], ['ok', 18])
  assert.equal(stopConditionAt(s, norms, T - 2 * H).level, 'warn')
})

test('missing data is grey, not green; stale climate older than two hours is ignored', () => {
  assert.equal(stopConditionAt(undefined, norms, T).level, 'unknown')
  const stale = stopConditionAt(series({ climate: [[T - 3 * H, 40, 99]] }), norms, T)
  assert.deepEqual([stale.level, stale.temperature], ['unknown', null])
  const glassOnly = stopConditionAt({ climate: [], incidents: [T - 5 * 60_000] }, norms, T)
  assert.deepEqual([glassOnly.level, glassOnly.issues], ['warn', ['Стекло: сработал датчик']])
})

test('a switched-off metric is not judged', () => {
  const off = { ...norms, tempEnabled: false }
  assert.equal(stopConditionAt(series({ climate: [[T - 60_000, 40, 50]] }), off, T, { hasCameras: false }).level, 'ok')
})

test('thresholds come from the settings override, then the backend catalog, then built-in defaults', () => {
  const t = resolveThresholds({ sensor_temp_max: 25, sensor_humidity_alerts_enabled: false }, { sensor_temp_min: '-10.0', sensor_temp_max: 30, sensor_humidity_max: 'bad' })
  assert.deepEqual(t, { ...norms, tempMin: -10, tempMax: 25, humidityEnabled: false })
})

test('climate is sampled hourly for a week and thinned for long periods', () => {
  assert.equal(climateSampleHours(7 * 24 * H), 1)
  assert.equal(climateSampleHours(31 * 24 * H), 4)
})

const street = ({ temp = null, tempAge = 5, hum = null, humAge = 5 } = {}) => ({
  temperature: temp,
  temperatureTime: temp === null ? null : new Date(T - tempAge * 60_000).toISOString(),
  humidity: hum,
  humidityTime: hum === null ? null : new Date(T - humAge * 60_000).toISOString(),
})
const delta = { ...norms, tempDeltaEnabled: true, tempDelta: 5, tempDeltaMax: 30, humidityDeltaEnabled: true, humidityDelta: 20 }
const TEMP_DELTA_LOW_ISSUE = 'Температура: теплее улицы меньше чем на 5 °C'
const TEMP_DELTA_HIGH_ISSUE = 'Температура: теплее улицы больше чем на 30 °C'
const HUMIDITY_DELTA_ISSUE = 'Влажность: разница с улицей 20 %'

test('delta mode evaluates independent lower and upper temperature bounds relative to street', () => {
  const at = (indoor, outdoorTemp, over = {}) =>
    stopConditionAt(
      series({ climate: [[T - 60_000, indoor, 50]] }),
      { ...delta, ...over },
      T,
      { hasCameras: false, street: street({ temp: outdoorTemp }) },
    )
  // Улица −20, нижняя дельта 5, верхняя 30: норма от −15 до +10 включительно.
  assert.deepEqual([at(-14, -20).level, at(-14, -20).issues], ['ok', []])
  assert.deepEqual([at(-15, -20).level, at(-15, -20).issues], ['ok', []])
  assert.deepEqual([at(10, -20).level, at(10, -20).issues], ['ok', []])
  // Недостаточный нагрев (ниже нижней границы)
  assert.deepEqual([at(-16, -20).level, at(-16, -20).issues], ['warn', [TEMP_DELTA_LOW_ISSUE]])
  assert.deepEqual(at(-21, -20).issues, [TEMP_DELTA_LOW_ISSUE])
  // Превышение верхней границы (высокая температура, не пожар)
  assert.deepEqual([at(11, -20).level, at(11, -20).issues], ['warn', [TEMP_DELTA_HIGH_ISSUE]])
  // Каждая граница отключается нулём независимо
  assert.deepEqual(at(55, 20, { tempDeltaMax: 0 }).issues, [])
  assert.deepEqual(at(-25, -20, { tempDelta: 0 }).issues, [])
  assert.deepEqual(at(11, -20, { tempDelta: 0 }).issues, [TEMP_DELTA_HIGH_ISSUE])
  // Перекрещенные границы не зажигают ложных нарушений
  assert.deepEqual(at(0, -20, { tempDelta: 25, tempDeltaMax: 10 }).issues, [])
})

test('humidity delta works in either direction with one number', () => {
  const at = (indoor, outdoorHumidity) => stopConditionAt(series({ climate: [[T - 60_000, 10, indoor]] }), delta, T, { hasCameras: false, street: street({ hum: outdoorHumidity }) })
  assert.deepEqual([at(72, 50).level, at(72, 50).issues], ['warn', [HUMIDITY_DELTA_ISSUE]])
  assert.deepEqual(at(30, 50).issues, [HUMIDITY_DELTA_ISSUE])
  assert.deepEqual(at(69, 50).issues, [])
})

test('temperature delta is not evaluated when fresh street temperature is missing or stale', () => {
  const noStreet = stopConditionAt(series({ climate: [[T - 60_000, 35, 50]] }), delta, T, { hasCameras: false })
  assert.deepEqual(noStreet.issues, [])
  const stale = stopConditionAt(series({ climate: [[T - 60_000, 35, 50]] }), delta, T, { hasCameras: false, street: street({ temp: 20, tempAge: 61 }) })
  assert.deepEqual(stale.issues, [])
  const freshOk = stopConditionAt(series({ climate: [[T - 60_000, 35, 50]] }), delta, T, { hasCameras: false, street: street({ temp: 10 }) })
  assert.deepEqual(freshOk.issues, [])
  const freshTooHot = stopConditionAt(series({ climate: [[T - 60_000, 45, 50]] }), delta, T, { hasCameras: false, street: street({ temp: 10 }) })
  assert.deepEqual(freshTooHot.issues, [TEMP_DELTA_HIGH_ISSUE])
})

test('each metric keeps its own street time: a missing street humidity does not disable temperature', () => {
  const noHumidity = stopConditionAt(series({ climate: [[T - 60_000, 35, 50]] }), delta, T, { hasCameras: false, street: street({ temp: 30, hum: null }) })
  assert.deepEqual(noHumidity.issues, [])
  const staleHumidity = stopConditionAt(series({ climate: [[T - 60_000, 20, 95]] }), delta, T, { hasCameras: false, street: street({ temp: 15, hum: 30, humAge: 61 }) })
  assert.deepEqual(staleHumidity.issues, ['Влажность вне нормы'])
  const deltaHumidity = stopConditionAt(series({ climate: [[T - 60_000, 20, 50]] }), delta, T, { hasCameras: false, street: street({ temp: 15, hum: 72 }) })
  assert.deepEqual(deltaHumidity.issues, [HUMIDITY_DELTA_ISSUE])
})

test('a switched-off delta mode ignores the street reading', () => {
  const off = { ...delta, tempDeltaEnabled: false, humidityDeltaEnabled: false }
  const state = stopConditionAt(series({ climate: [[T - 60_000, 22, 50]] }), off, T, { hasCameras: false, street: street({ temp: 16, hum: 90 }) })
  assert.deepEqual([state.level, state.issues], ['ok', []])
})

test('delta thresholds come from settings override and backend catalog', () => {
  const t = resolveThresholds(
    { sensor_temp_delta_enabled: true, sensor_temp_delta: '7.5', sensor_temp_delta_max: '28' },
    { sensor_temp_delta_enabled: false, sensor_temp_delta: 10, sensor_temp_delta_max: 35, sensor_humidity_delta_enabled: true, sensor_humidity_delta: 20 },
  )
  assert.deepEqual(
    [t.tempDeltaEnabled, t.tempDelta, t.tempDeltaMax, t.humidityDeltaEnabled, t.humidityDelta],
    [true, 7.5, 28, true, 20],
  )
})
