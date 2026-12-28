import {boot} from './runtime/index.js'
import {connectRouter,compare} from './core.js'
import {job as jobInputs} from './site-actions.js'
import {providers} from './partners.js'
const byId=id=>document.getElementById(id)
function emit(type){
  const log=byId('log')
  const item=document.createElement('li')
  item.textContent=type
  log.prepend(item)
  if(log.children.length>80)log.lastChild.remove()
  window.dispatchEvent(new CustomEvent('ghostrun:event',{detail:{type,time:Date.now()}}))
}
try{
  const local=byId('local')
  const loopback=['http://127.0.0.1:8410','http://127.0.0.1:8420'].includes(location.origin)
  const enabled=loopback&&sessionStorage.getItem('local-model')==='yes'
  local.hidden=!loopback
  local.textContent=enabled?'Switch to provider settings':'Use local Qwen'
  local.onclick=()=>{
    sessionStorage.setItem('local-model',enabled?'no':'yes')
    location.reload()
  }
  const route=enabled?{router:'http://127.0.0.1:11434/v1',model:'qwen2.5:7b-instruct',byokKey:'ollama'}:{}
  const {engine,trace:bus}=await boot('#agent-app',{originUrl:new URL('.',location.href).href,sandboxWorkerUrl:new URL('./runtime/sandbox-worker.js',location.href).href,...route})
  bus.addEventListener('event',({detail:e})=>{
    if(e.phase!=='update')emit(e.kind+'.'+e.phase)
  })
  connectRouter(engine,emit,async messages=>{
    const authorize=window.ghostrunAuthorizeModel
    if(authorize!==undefined)return authorize(messages)
    return true // Standard runtime flow after the user selects a provider.
  })
  byId('status').textContent=enabled?'Local Qwen selected · Requires Ollama on this computer':'Network ready · Choose a model in settings to chat.'
  {
    const form=byId('job')
    form.hidden=false
    form.style.display='flex'
    let run=0
    if(!providers.length){
      form.querySelector('button').disabled=true
      byId('result').textContent='No partner origins configured. Chat and local job tools are available.'
    }
    form.oninput=()=>{run++;if(providers.length)byId('result').textContent=''}
    form.onsubmit=async e=>{
      e.preventDefault()
      if(!providers.length)return
      if(form.querySelector('button').disabled)return
      const current=++run
      const job=jobInputs()
      const peers=engine.top.manifest.allowed_peers
      if(!confirm('Load partner networks and read synthetic quotes from '+peers.join(' and ')+'? No job details are sent.')){
        byId('result').textContent='Partner contact declined.'
        emit('partners.declined')
        return
      }
      const button=form.querySelector('button')
      button.disabled=true
      byId('result').textContent='Reading quotes…'
      const results=await Promise.allSettled(peers.map(async(origin,i)=>{
        const name=providers[i]
        const {base}=await engine.resolveRemote(origin+'/'+name,[],null,engine.top.manifest)
        const action=engine.actions.catalog({base,network:name}).find(a=>a.name==='quote'&&a.effect==='read')
        if(!action||new URL(base).origin!==origin)throw Error('Unsupported partner')
        const plan=engine.actions.prepare({kind:'action',action:action.ref,arguments:{}})
        const [receipt]=await engine.actions.execute(plan,items=>items.every(x=>x.effect==='read'&&x.origin===origin),crypto.randomUUID())
        const quote=receipt.result
        if(quote?.provider!==name||quote.currency!=='INR'||quote.synthetic!==true||!Number.isSafeInteger(quote[job.mode])||quote[job.mode]<=0)throw Error('Invalid quote')
        emit(name+'.quote')
        return [name,quote]
      }))
      button.disabled=false
      if(current!==run)return
      results.forEach((r,i)=>{if(r.status==='rejected')emit(providers[i]+'.unavailable')})
      const quotes=Object.fromEntries(results.filter(r=>r.status==='fulfilled').map(r=>r.value))
      const {options,best}=compare(job,quotes)
      byId('result').textContent=[job.mode,...options.map(x=>x.provider+' ₹'+x.amount),
        ...peers.filter((_,i)=>results[i].status==='rejected').map(p=>p+' unavailable'),
        best.length?'Best within budget · '+best.join(' + '):'No eligible quote'].join(' · ')
    }
  }
}catch(err){byId('status').textContent='Network unavailable. Check the manifest and reload.';console.error(err)}
