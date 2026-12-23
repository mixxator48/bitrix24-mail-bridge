import {settings,rest,reason} from './client.mjs'
import {processTask} from './bridge.mjs'
import {open,worker} from './queue.mjs'
import {listener} from './listener.mjs'

const log=entry=>console.log(JSON.stringify({at:new Date().toISOString(),...entry}))
process.on('uncaughtException',e=>{log({status:'fatal',code:reason(e)});process.exit(1)})
const config=settings()
const api=rest(config)
const q=open(config.db)
q.prune()
const w=worker(q,(j,defer)=>processTask(api,config,j,q,defer),log)
const server=listener(config.token,(id,received,sent)=>{
  const added=q.add(id,received)
  if(added&&sent)q.mark(id,'sent',sent)
  if(added)log({id,status:'accepted'})
  w.wake()
},code=>log({status:'rejected',code}))
server.listen(config.port,config.bind,()=>{log({status:'ready',scope:config.scope,port:config.port});w.wake()})
async function stop(){
  server.close()
  await w.stop()
  q.close()
  process.exit(0)
}
process.once('SIGINT',stop)
process.once('SIGTERM',stop)
