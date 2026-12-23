import {createServer} from 'node:http'
import {check,eventId,route,Fault} from './client.mjs'

export function listener(token,enqueue,report=()=>{}){
  let previous=0
  check(typeof token==='string'&&token.length>=16,'BAD_EVENT_TOKEN')
  const server=createServer({requestTimeout:12000,headersTimeout:8000,maxHeaderSize:16384},async(req,res)=>{
    const received=Date.now()
    const send=(code,message='')=>{
      res.writeHead(code,{'Content-Type':'text/plain; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'})
      res.end(message)
    }
    if(req.url==='/healthz'&&req.method==='GET')return send(200,'ok')
    if(req.url!==route)return send(404)
    if(req.method!=='POST')return send(405)
    if(+req.headers['content-length']>65536)return send(413)
    try{
      const data=[];let total=0
      for await (const chunk of req){total+=chunk.length;if(total>65536)return send(413);data.push(chunk)}
      const meta={}
      const task=eventId(Buffer.concat(data).toString('utf8'),String(req.headers['content-type']).split(';')[0].trim().toLowerCase(),token,meta)
      enqueue(task,received,meta.sent)
      send(200,'ok')
    }catch(e){
      if(Date.now()-previous>1000){previous=Date.now();report(e instanceof Fault?e.code:'QUEUE_ERROR')}
      send(e instanceof Fault?['DENIED','BAD_DOMAIN'].includes(e.code)?403:400:503)
    }
  })
  server.maxConnections=80
  server.setTimeout(15000,socket=>socket.destroy())
  return server
}
