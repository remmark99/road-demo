const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs'), path = require('node:path'), ts = require('typescript')

const root = path.resolve(__dirname, '..')
function load(file) {
  const module = { exports: {} }
  const code = ts.transpileModule(
    fs.readFileSync(path.resolve(root, file), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } },
  ).outputText
  new Function('require', 'module', 'exports', code)(require, module, module.exports)
  return module.exports
}

const { getRussianAlertMessage, isTrashOverflowAlertType } = load('lib/notifications/alert-messages.ts')

test('english detector messages in recent events are replaced with Russian descriptions', () => {
  assert.equal(
    getRussianAlertMessage({ alert_type: 'smoking', message: 'Person smoking at bus stop (0.91)' }, 'Курение'),
    'Зафиксировано курение',
  )
  assert.equal(
    getRussianAlertMessage({ alert_type: 'bin_full', message: 'Trash bin overflow detected' }, 'Переполненная урна'),
    'Зафиксирована переполненная урна',
  )
  assert.equal(
    getRussianAlertMessage({ alert_type: 'lying_person', message: 'Lying person episode started' }, 'Лежачий человек'),
    'Зафиксирован лежачий человек',
  )
  assert.equal(
    getRussianAlertMessage({ alert_type: 'dogs_without_people', message: 'Dog without owner' }, 'Бездомные собаки'),
    'Обнаружены собаки без людей',
  )
  assert.equal(
    getRussianAlertMessage({ alert_type: 'abandoned_object', message: 'Unattended bag' }, 'Оставленные предметы'),
    'Обнаружен оставленный предмет',
  )
  assert.equal(
    getRussianAlertMessage({ alert_type: 'vandalism', message: 'Surface anomaly' }, 'Вандализм'),
    'Обнаружен вандализм',
  )
})

test('pure Russian messages survive while mixed Cyrillic+Latin messages fall back to clean Russian', () => {
  assert.equal(
    getRussianAlertMessage({ alert_type: 'smoking', message: 'Зафиксировано курение у павильона' }, 'Курение'),
    'Зафиксировано курение у павильона',
  )
  assert.equal(
    getRussianAlertMessage({ alert_type: 'smoking', message: 'Обнаружен класс smoking (conf=0.88)' }, 'Курение'),
    'Зафиксировано курение',
  )
  assert.equal(
    getRussianAlertMessage({ alert_type: 'custom_event', message: 'raw detector text' }, 'Новое событие'),
    'Зафиксировано событие: Новое событие',
  )
  assert.equal(
    getRussianAlertMessage({ alert_type: 'custom_event', message: '' }),
    'Зафиксировано событие мониторинга',
  )
  assert.equal(isTrashOverflowAlertType('trash_overflow'), true)
  assert.equal(isTrashOverflowAlertType('smoking'), false)
})
