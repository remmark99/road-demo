const fs = require('node:fs')
const ts = require('typescript')

// Exercise the real access policy with only the auth/database and license boundaries mocked.
module.exports = function loadAccess(mocks) {
  function load(name) {
    if (name in mocks) return mocks[name]
    if (!name.startsWith('@/')) return require(name)
    const source = fs.readFileSync(name.slice(2) + '.ts', 'utf8')
    const code = ts.transpileModule(source, {compilerOptions: {
      module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022,
    }}).outputText
    const exports = {}
    new Function('require', 'exports', code)(load, exports)
    return exports
  }
  return load('@/lib/module-access')
}
