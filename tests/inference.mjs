import {LlmClient} from '../dist/ghostrun/runtime/llm.js'
import {guard} from '../site/core.js'
import assert from 'node:assert/strict'
const llm=new LlmClient({baseUrl:'http://127.0.0.1:11434/v1',apiKey:'ollama'})
const messages=[{role:'user',content:'PrintHub pickup costs INR 270 and QuickBind costs INR 290. Reply only with the cheaper provider name.'}]
guard(messages)
const answer=await llm.chat({messages,model:'qwen2.5:7b-instruct',tools:[],signal:AbortSignal.timeout(90000)})
assert.match(answer.content,/printhub/i)
console.log('Local Qwen comparison passed')
