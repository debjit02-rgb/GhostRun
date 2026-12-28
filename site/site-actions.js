import site from './identity.js'
import {context,compare} from './core.js'
export function policy(){
  const ui=globalThis.document
  return context(ui?.getElementById('profile')?.value??'pickup',Number(ui?.getElementById('budget')?.value??300))
}
export function registerActions(actions){
  function read(name,description,execute,properties={}){
    actions.register({name,description,effect:'read',callerOrigins:['*'],
      inputSchema:{type:'object',properties,additionalProperties:false},execute})
  }
  if(site!=='ghostrun'){
    read('quote','Call with {"service":"standard"} for both pickup and delivery totals in INR. No other arguments.',()=>({
      provider:site,pickup:site==='printhub'?270:290,delivery:320,currency:'INR',synthetic:true
    }),{service:{type:'string',enum:['standard']}})
    return
  }
  read('inspect_policy','Read permitted synthetic job fields and budget.',policy)
  read('list_partners','List supported print partners.',()=>({providers:['printhub','quickbind']}))
  const rate={type:'object',properties:{pickup:{type:'integer'},delivery:{type:'integer'}},additionalProperties:false}
  read('compare_quotes','Rank available provider rates. Omit missing providers.',args=>compare(policy(),args),{printhub:rate,quickbind:rate})
}
