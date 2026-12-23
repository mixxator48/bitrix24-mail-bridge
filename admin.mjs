import {uid} from './client.mjs'
import {open} from './queue.mjs'
import {existsSync} from 'node:fs'
const db=process.env.B24_DB||'./data/events.sqlite'
if(!existsSync(db))throw Error('Missing DB')
const q=open(db)
const [, ,cmd,id]=process.argv
if(cmd==='status'){console.table(q.stats());console.table(q.recent())}
else if(cmd==='timings'){console.table(q.timings())}
else if(cmd==='retry'&&uid(id)){console.log('Queued:',q.retry(uid(id)),'. Restart the worker to resume.')}
else process.exitCode=2
q.close()
