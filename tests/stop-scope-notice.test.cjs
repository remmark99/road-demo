const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),ts=require('typescript')
const React=require('react'),{renderToStaticMarkup}=require('react-dom/server')
test('outside warning and read-only admin list without equipment controls',()=>{
 const mod={};const code=ts.transpileModule(fs.readFileSync('components/licenses/stop-scope-notice.tsx','utf8'),{compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 new Function('exports','require',code)(mod,require)
 const show=state=>renderToStaticMarkup(React.createElement(mod.StopScopeMessage,{state}))
 assert.match(show({state:'scoped',outside:true,enforced:true}),/Остановка вне лицензии/)
 assert.doesNotMatch(show({state:'scoped',outside:false,enforced:true}),/вне лицензии/)
 assert.equal(show({state:'legacy'}),'')
 const html=show({state:'scoped',enforced:false,scope:{licensed_stop_ids:[10],max_cameras_per_stop:4,max_controllers_per_stop:1,legacy_camera_bindings:[{stop_id:20,camera_id:7}]}})
 assert.match(html,/20 → 7/);assert.match(html,/не подтверждено/);assert.doesNotMatch(html,/<(?:input|button|form)/)
})
