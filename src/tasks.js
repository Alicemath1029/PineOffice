// All three views (character, monitor texture, report panel) consume one event model.
export const phases={
 idle:['空闲','#e6e9de'], working:['执行中','#9ae6cb'], review:['待验收','#ffcf77'],
 stopped:['已中止','#fec69c'], failed:['失败','#ffae9a'], accepted:['已验收','#ace6ce']
}
const roster=[
 ['小屿','前端','修复窄屏标题换行','让商品页的标题在 390 像素宽的屏幕上完整显示。','检查标题区域','修改样式','已把标题改为自然换行。请在窄屏预览中核对文字是否完整。','src/product.css'],
 ['阿青','测试','验证购物车数量','检查连续添加、删除和库存上限这三种操作。','运行购物车用例','汇总测试结果','3 项示例测试均通过。请对照报告检查库存上限是否符合需求。','cart.spec.ts'],
 ['小麦','文档','补充本地启动说明','在项目说明中补齐安装、启动和测试步骤。','读取启动脚本','更新启动说明','补齐了安装、开发和测试命令。请核对所需的 Node 版本。','README.md']
]
export function createState(i,live=false){
 const [name,role,job,brief,a,b,summary,file]=roster[i]
 const steps=[
   ['turn.started','开始工作',brief],
   ['item.started',a,'正在处理 '+file+'。'],
   ['item.completed',b,'已处理 '+file+'，正在整理结果。'],
   ['turn.completed','等待验收',summary]
 ]
 return {name,role:live?'Codex':role,job:live?'Codex 本地任务':job,live,events:[],phase:'idle',title:live?'等待事件':'等待派发',detail:live?'等候本机的 Codex 事件流。':brief,steps,file:live?'':file}
}
export function push(s,event){
 s.events.push(event);if(s.events.length>20)s.events.shift()
 Object.assign(s,event)
}
export function run(s,refresh,start=0){
 clearTimeout(s.timer);s.events.length=0
 function next(n){
   const [kind,title,detail]=s.steps[n]
   push(s,{phase:n===3?'review':'working',kind,title,detail})
   refresh()
   if(n<3)s.timer=setTimeout(()=>next(n+1),2200)
 }
 next(start)
}
export function action(s,refresh){
 if(s.live)return
 if(s.phase==='working'){
   clearTimeout(s.timer)
   push(s,{phase:'stopped',kind:'demo.stop',title:'已手动中止',detail:'本次模拟已中止，未生成新的交付物。'})
 }else if(s.phase==='review'){
   push(s,{phase:'accepted',kind:'review.accepted',title:'已验收',detail:s.detail+'\n这份示例报告已标记为验收通过。'})
 }else return run(s,refresh)
 refresh()
}
export function drawScreen(s,canvas,i){
 const g=canvas.getContext('2d'),[status,color]=phases[s.phase]
 const fg='#fcf8e9',dark='#123931',soft='#96bcac'
 function rect(x,y,w,h,c){g.fillStyle=c;g.fillRect(x,y,w,h)}
 function line(str,x,y,px,col=fg,font='sans-serif',weight=600){
   g.fillStyle=col;g.font=weight+' '+px+'px '+font;g.fillText(str,x,y)
 }
 rect(0,0,800,416,dark);rect(0,0,800,80,'#204d40')
 line('PINE    /    0'+(i+1)+'    '+s.role,32,51,26)
 line(status,651,51,26,color)
 line(s.job,32,147,40)
 line(s.title,34,196,26,color)
 const done=['review','accepted'].includes(s.phase)
 if(s.live){
   line(s.kind||'Waiting for events',36,299,36,color,'monospace')
   line('CODEX   /   JSONL',36,365,22,soft,'monospace')
 }else if(i===0){
   const code=done?['.title {','  white-space: normal;','  overflow-wrap: anywhere;','}']:['.title {','  white-space: nowrap;','}']
   code.forEach((t,n)=>line(t,36,255+n*36,25,n===1?'#ffce99':fg,'monospace',500))
   rect(532,120,219,258,'#fcf4df');rect(546,135,191,134,'#eaa053')
   g.fillStyle='#ffdd8e';g.beginPath();g.arc(668,184,29,0,7);g.fill()
   for(let k=0;k<2;k++){
     g.fillStyle=['#729e84','#316253'][k];g.beginPath();g.moveTo(546,234+k*10);g.lineTo(610+k*82,165+k*42);g.lineTo(737,255-k*8);g.lineTo(737,269);g.lineTo(546,269);g.fill()
   }
   line('松林周末徒步',548,308,23,dark)
   if(done)line('路线指南',548,340,23,dark);else line('…',699,308,23,'#bd5b31')
 }else if(i===1){
   for(const [j,txt] of ['批量添加','移除商品','库存上限'].entries()){
     const y=222+j*60
     rect(31,y,737,51,'#204c40');line(txt,53,y+34,24)
     line(done?'PASS':s.phase==='working'?'RUN':'—',642,y+34,25,done?'#9ae6cb':soft,'monospace')
   }
 }else{
   line('#  README.md',32,264,31,'#f2cc85','monospace')
   const rows=['npm install','npm run dev','npm test']
   if(done)rows.forEach((l,n)=>line(l,36,306+n*37,25,fg,'monospace',500))
   else for(let n=0;n<3;n++)rect(36,291+n*36,[480,370,290][n],13,'#628978')
 }
}
