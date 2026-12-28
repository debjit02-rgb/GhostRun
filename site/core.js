const profiles = {
  pickup: ['budget','pages','deadline'],
  locality: ['budget','pages','deadline','locality'],
  delivery: ['budget','pages','deadline','locality']
}
export function context(profile,budget){
  if(!Object.hasOwn(profiles,profile)||!Number.isSafeInteger(budget)||budget<1||budget>100000)
    throw Error('Choose a profile and a whole rupee budget from 1 to 100000.')
  return {profile,budget,pages:100,deadline:'Friday',...(profile==='pickup'?{}:{locality:'Demo District'}),
    allowed:[...profiles[profile]],fullAddress:'denied',mode:profile==='delivery'?'delivery':'pickup'}
}

export function compare(policy,quotes){
  const options=[]
  for(const provider of ['printhub','quickbind']){
    const amount=quotes[provider]?.[policy.mode]
    if(Number.isSafeInteger(amount)&&amount>0)options.push({provider,amount,eligible:amount<=policy.budget})
  }
  options.sort((a,b)=>a.amount-b.amount)
  return {currency:'INR',mode:policy.mode,options,
    best:options.filter(x=>x.eligible&&x.amount===options[0].amount).map(x=>x.provider)}
}

export function guard(payload){
  const text=JSON.stringify(payload)
  if(/\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b|(?:\d[ -]?){10,}|\b(?:address|password|card number|phone)\s*[:=]\s*["']?\w+/i.test(text))
    throw Error('Remove personal details before using the agent.')
}

export function protect(engine,emit){
  const checked=new WeakSet()
  function wrap(llm){
    if(checked.has(llm))return
    checked.add(llm)
    const chat=llm.chat.bind(llm)
    llm.chat=async input=>{
      try {guard(input.messages)}catch(error){emit('model.denied');throw error}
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
