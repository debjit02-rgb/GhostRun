import {providers} from './partners.js'
import {context,compare} from './core.js'
export function job(){
  const ui=globalThis.document
  return context(ui?.getElementById('mode')?.value??'pickup',Number(ui?.getElementById('budget')?.value??300))
}
export function registerActions(actions){
  function read(name,description,execute,properties={}){
    actions.register({name,description,effect:'read',callerOrigins:['*'],
      inputSchema:{type:'object',properties,additionalProperties:false},execute})
  }
  read('job','Read page count, fulfilment method and budget.',job)
  read('list_partners','List supported print partners.',()=>({providers}))
  const rate={type:'object',properties:{pickup:{type:'integer'},delivery:{type:'integer'}},additionalProperties:false}
  read('compare_quotes','Rank available provider rates. Omit missing providers.',args=>compare(job(),args),{printhub:rate,quickbind:rate})
}
