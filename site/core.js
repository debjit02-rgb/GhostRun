export function context(mode,budget){
  if(!['pickup','delivery'].includes(mode)||!Number.isSafeInteger(budget)||budget<1||budget>100000)
    throw Error('Choose a fulfilment method and a whole rupee budget from 1 to 100000.')
  return {mode,budget,pages:100}
}

export function compare(job,quotes){
  const options=[]
  for(const provider of ['printhub','quickbind']){
    const amount=quotes[provider]?.[job.mode]
    if(Number.isSafeInteger(amount)&&amount>0)options.push({provider,amount,eligible:amount<=job.budget})
  }
  options.sort((a,b)=>a.amount-b.amount)
  return {currency:'INR',mode:job.mode,options,
    best:options.filter(x=>x.eligible&&x.amount===options[0].amount).map(x=>x.provider)}
}

// The caller supplies the authorization decision. A rejected request never reaches the model.
export function connectRouter(engine,emit,authorize){
  const checked=new WeakSet()
  function wrap(llm){
    if(checked.has(llm))return
    checked.add(llm)
    const chat=llm.chat.bind(llm)
    llm.chat=async input=>{
      if(await authorize(input.messages)!==true){
        emit('model.denied')
        throw Error('Model context was declined')
      }
      emit('model.request')
      return chat(input)
    }
  }
  wrap(engine.top.llm)
  const compile=engine._compile.bind(engine)
  engine._compile=async (...args)=>{
    const result=await compile(...args)
    wrap(result.llm)
    return result
  }
}
