const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript')
const React=require('react'),{renderToStaticMarkup}=require('react-dom/server')
test('outside warning and read-only admin list without equipment controls',()=>{
 const mod={};const code=ts.transpileModule(fs.readFileSync('components/licenses/stop-scope-notice.tsx','utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 new Function('exports','require',code)(mod,require)
 const show=state=>renderToStaticMarkup(React.createElement(mod.StopScopeMessage,{state}))
 assert.match(show({state:'scoped',outside:true,enforced:true}),/Остановка вне лицензии/)
 assert.doesNotMatch(show({state:'scoped',outside:false,enforced:true}),/вне лицензии/)
 assert.equal(show({state:'legacy'}),'')
 const quota={mode:'quota',max_active_stops:2,max_cameras_per_stop:4,max_controllers_per_stop:1}
 const activation={active_stop_ids:[13],revision:1,digest:'synthetic',draining:false,pending_stop_id:null}
 const editable=show({state:'scoped',enforced:true,scope:quota,activation});assert.match(editable,/1 из 2/);assert.match(editable,/<form/)
 const pending=show({state:'scoped',enforced:true,scope:quota,activation:{...activation,draining:true,pending_stop_id:14}});assert.match(pending,/Ожидает активации: 14/);assert.doesNotMatch(pending,/<form/)
 const html=show({state:'scoped',enforced:false,scope:{licensed_stop_ids:[10],max_cameras_per_stop:4,max_controllers_per_stop:1}})
 assert.match(html,/Лицензированные ID: 10/);assert.match(html,/не подтверждено/);assert.doesNotMatch(html,/<(?:input|button|form)/)
})
