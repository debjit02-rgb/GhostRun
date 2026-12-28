import {readFileSync,writeFileSync} from 'node:fs'

// Apply only to the generated host copy. Fail on drift when upgrading upstream.
export function configureHost(dir){
  function patch(file,changes){
    const path=dir+'runtime/'+file
    let source=readFileSync(path,'utf8')
    for(const [before,after,count=1] of changes){
      if(source.split(before).length!==count+1)throw Error('Review upstream changes in '+file)
      source=source.replaceAll(before,after)
    }
    writeFileSync(path,'// Modified by GhostRun for bounded, origin-scoped network loading.\n'+source)
  }
  const publicRequest='credentials: "omit", redirect: "error", signal: AbortSignal.timeout(15000)'
  patch('remote.js',[
    ['credentials: "omit"',publicRequest,2]
  ])
  patch('engine.js',[
    ['cache: "no-store", credentials: "omit"','cache: "no-store", '+publicRequest,2],
    ['const text = await fetchText(hoconUrl);',`
    const artifact = new URL(hoconUrl);
    if (artifact.origin !== new URL(base).origin || artifact.username || artifact.password)
      throw Error("Network file must stay on its approved origin");
    if (!isTop && manifest.coded_tools?.bundle)
      throw Error("GhostRun accepts only data-only peer networks");
    const text = await fetchText(hoconUrl);`],
    ['const validation = validateNetwork(network);',`const validation = validateNetwork(network);
    if (entry.front_man && network.findFrontMan() !== entry.front_man)
      throw Error("Manifest front agent does not match the network");`]
  ])
  patch('llm.js',[
    ['body: JSON.stringify(body),','body: JSON.stringify(body), redirect: "error", credentials: "omit",']
  ])
}
