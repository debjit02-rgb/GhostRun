import {execFileSync} from 'node:child_process'
import {cpSync,existsSync,readFileSync,writeFileSync,mkdirSync} from 'node:fs'

const revision='a5efcf59148eebb7f37a97874532f9f6d03637df'
const git=(...args)=>execFileSync('git',['-C','.upstream',...args],{encoding:'utf8'}).trim()
if(!existsSync('.upstream')){
  mkdirSync('.upstream')
  git('init')
}
if(!existsSync('.upstream/.git/HEAD')||!existsSync('.upstream/conformance')){
  git('fetch','--depth=1','https://github.com/cognizant-ai-labs/agentic-web.git',revision)
  git('checkout','--detach',revision)
}
if(git('rev-parse','HEAD')!==revision) throw Error('Unexpected runtime revision')
const root='.upstream/skills/agentify-website/'
const template=root+'templates/'
const json=(path,data)=>writeFileSync(path,JSON.stringify(data,null,2)+'\n')
const peers=['printhub','quickbind']
const origins=peers.map((name,i)=>{
  const configured=process.env[name.toUpperCase()+'_ORIGIN']
  if(!configured)return 'http://127.0.0.1:'+(8311+i)
  const url=new URL(configured)
  if(url.protocol!=='https:'||url.origin!==configured)throw Error('Expected HTTPS origin for '+name)
  return configured
})
if(new Set(origins).size!==2)throw Error('Use independent peer origins')
const refs=peers.map((name,i)=>origins[i]+'/'+name)
for(const name of ['ghostrun',...peers]){
  const host=name==='ghostrun'
  const dir='dist/'+name+'/'
  mkdirSync(dir+'bridge',{recursive:true})
  cpSync(root+'runtime',dir+'runtime',{recursive:true})
  cpSync(template+'bridge/action-bridge.html',dir+'bridge/action-bridge.html')
  cpSync(template+'assistant.css',dir+'assistant.css')
  cpSync('site',dir,{recursive:true})
  const manifest=JSON.parse(readFileSync(template+'agent-manifest.json'))
  const network=JSON.parse(readFileSync('networks/'+name+'.network.json'))
  const front=network.tools[0].name
  const actions=network.tools.filter(t=>t.toolbox).map(t=>t.name.slice(8))
  if(host){
    network.tools.find(t=>t.name==='network_discovery').tools.push(...refs)
    network.link_labels={[refs[0]]:'PrintHub',[refs[1]]:'QuickBind'}
  }
  manifest.brand={ghostrun:'GhostRun',printhub:'PrintHub',quickbind:'QuickBind'}[name]
  manifest.networks=[{name,front_man:front,hocon:'./'+name+'.network.json',tags:['agentified-website'],...network.metadata}]
  manifest.allowed_peers=host?origins:[]
  manifest.peer_policy.note=host?'Only configured print partners with caller consent.':'Read-only synthetic service.'
  manifest.agent_mcp={protocol:'nsdeploy-agent-mcp/v1',network:name,front_man:front,available:false,reason:'Static site'}
  manifest.linking.protocol='nsdeploy-link/v1'
  manifest.linking.exports=[{network:name,front_man:front,aliases:[name,front],url:name}]
  manifest.actions.agentTools=actions
  manifest.theme.primary='#6544cb'
  json(dir+'agent-manifest.json',manifest)
  json(dir+'links.json',{version:1,networks:{[name]:{}}})
  json(dir+name+'.network.json',network)
  json(dir+'bridge/agent-manifest.json',{networks:[{name}],actions:{version:1,module:'./bridge-actions.js'}})
  writeFileSync(dir+'identity.js','export default '+JSON.stringify(name)+'\n')
  writeFileSync(dir+'index.html',readFileSync('site/index.html','utf8').replaceAll('BRAND',manifest.brand))
}
