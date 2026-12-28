import {createServer} from 'node:http'
import {readFile} from 'node:fs/promises'
import {extname} from 'node:path'
const mime={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.css':'text/css'}
const fixtures=process.argv.includes('--fixtures')
const sites=fixtures?['ghostrun','printhub','quickbind']:['ghostrun']
for(const [i,site] of sites.entries()){
  const port=(fixtures?8410:8420)+i
  createServer(async(req,res)=>{
    try{
      const path=new URL(req.url,'http://localhost').pathname
      if(!/^\/[a-zA-Z0-9_./-]*$/.test(path)||path.includes('..'))throw Error()
      const file=(fixtures?'test-dist/':'out/')+site+(path==='/'?'/index.html':path)
      const data=await readFile(file)
      res.writeHead(200,{'Content-Type':mime[extname(file)]||'text/plain','Access-Control-Allow-Origin':'*','Cache-Control':'no-store'})
      res.end(data)
    }catch{res.writeHead(404).end()}
  }).listen(port,'127.0.0.1',()=>console.log(site,'http://127.0.0.1:'+port))
}
