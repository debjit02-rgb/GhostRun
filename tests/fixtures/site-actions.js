import provider from './identity.js'
export function registerActions(actions){
  actions.register({
    name:'quote',effect:'read',
    description:'Call with {"service":"standard"} for both pickup and delivery totals in INR. No other arguments.',
    inputSchema:{type:'object',properties:{service:{type:'string',enum:['standard']}},additionalProperties:false},
    execute:()=>({provider,pickup:provider==='printhub'?270:290,delivery:320,currency:'INR',synthetic:true})
  })
}
