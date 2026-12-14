const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript')
const React=require('react'),{renderToStaticMarkup}=require('react-dom/server')
test('outside warning and read-only admin list without equipment controls',()=>{
 const mod={};const code=ts.transpileModule(fs.readFileSync('components/licenses/stop-scope-notice.tsx','utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 new Function('exports','require',code)(mod,require)
 const show=state=>renderToStaticMarkup(React.createElement(mod.StopScopeMessage,{state}))
 assert.match(show({state:'scoped',outside:true,enforced:true}),/Остановка вне лицензии/)
 assert.doesNotMatch(show({state:'scoped',outside:false,enforced:true}),/вне лицензии/)
 const activation={active_stop_ids:[13],revision:1,digest:'synthetic',draining:false,pending_stop_id:null}
 const editable=show({state:'scoped',enforced:true,max_active_stops:2,activation});assert.match(editable,/1 из 2/);assert.match(editable,/<form/)
 const pending=show({state:'scoped',enforced:true,max_active_stops:2,activation:{...activation,draining:true,pending_stop_id:14}});assert.match(pending,/Ожидает активации: 14/);assert.doesNotMatch(pending,/<form/)
 assert.match(show({state:'unavailable'}),/Не удалось/)
})
