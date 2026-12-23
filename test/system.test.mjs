import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {randomBytes} from 'node:crypto'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {mkdtempSync,rmSync} from 'node:fs'
import {open,worker} from '../queue.mjs'
import {listener} from '../listener.mjs'
import {settings,DOMAIN,route,rest,Fault,limiter} from '../client.mjs'
import {setTimeout as delay} from 'node:timers/promises'

const token=randomBytes(24).toString('hex')
test('burst then paced requests, shared cooldown after throttling',async()=>{
  let time=0
  const gate=limiter(()=>time,async ms=>{time+=ms})
  for(let i=0;i<18;i++)await gate.take()
  assert.equal(time,0);await gate.take();assert.equal(time,550)
  gate.throttle();await gate.take();assert(time>=5550)
  gate.throttle(600);await assert.rejects(gate.take(),/THROTTLED/)
})
test('batch encodes keys and email, maps results and never batches writes',async()=>{
  const config={url:'https://'+DOMAIN+'/rest/38/example/'}
  const api=rest(config,async(url,o)=>{
    assert(url.endsWith('/batch.json'))
    const {cmd}=JSON.parse(o.body)
    assert.equal(new URLSearchParams(cmd.r0.split('?')[1]).get('filter[=xmlId]'),'a+b')
    assert.equal(new URLSearchParams(cmd.r1.split('?')[1]).get('values[0]'),'a+b@example.org')
    return Response.json({result:{result:{r1:[],r0:{items:[]}},result_next:{r0:50}}})
  })
  const a=await api.batch([['crm.item.list',{filter:{'=xmlId':'a+b'}}],['crm.duplicate.findbycomm',{values:['a+b@example.org']}]])
  assert.equal(a[0].next,50);assert.deepEqual(a[1].result,[])
  await assert.rejects(api.batch([['crm.item.add',{}]]),/INVALID_BATCH_METHOD/)
})
test('failed or missing subquery must never be treated as no matching card',async()=>{
  for(const payload of [{},{result_error:{r0:{error:'QUERY_LIMIT_EXCEEDED'}}},{result_error:{r0:{error:'ACCESS_DENIED'}}}]){
    const api=rest({url:'https://'+DOMAIN+'/'},async()=>Response.json({result:payload}))
    await assert.rejects(api.batch([['crm.item.list',{}]]),/THROTTLED|BATCH_INCOMPLETE|REJECTED/)
  }
})
test('next message precedes slow prior background completion, serialized finishes',async t=>{
  const q=open(':memory:');t.after(()=>q.close())
  const order=[]
  const first=Promise.withResolvers(),second=Promise.withResolvers(),drained=Promise.withResolvers()
  const w=worker(q,async(j,defer)=>{
    order.push('notice'+j.id);if(j.id===2)second.resolve()
    return defer(async()=>{if(j.id===1)await first.promise;order.push('end'+j.id);return {status:'LINKED'}})
  },e=>{if(e.id===2)drained.resolve()})
  q.add(1);q.add(2);w.wake();await second.promise
  assert.deepEqual(order,['notice1','notice2']);first.resolve();await drained.promise;await w.stop()
  assert.deepEqual(order,['notice1','notice2','end1','end2']);assert.equal(q.next(),undefined)
})
test('first receipt and first publication are immutable on retry',t=>{
  const q=open(':memory:');t.after(()=>q.close())
  q.add(10,2000);q.mark(10,'sent',1000);q.mark(10,'posted',3210)
  q.add(10,5000);q.mark(10,'posted',9999)
  assert.equal(q.timings()[0].fromEventTsMs,1000);assert.equal(q.timings()[0].receiptToAckMs,1210)
})
const form=overrides=>new URLSearchParams({event:'ONTASKADD','data[FIELDS_AFTER][ID]':'91','auth[domain]':DOMAIN,'auth[application_token]':token,...overrides})
test('HTTP authenticity, limits, valid forms, duplicates, health',async t=>{
  const q=open(':memory:'),server=listener(token,(id,received,sent)=>{if(q.add(id,received)&&sent)q.mark(id,'sent',sent)})
  server.listen(0,'127.0.0.1');await once(server,'listening')
  t.after(()=>{server.close();q.close()})
  const base='http://127.0.0.1:'+server.address().port
  const post=async(body,headers={})=>(await fetch(base+route,{method:'POST',body,headers})).status
  assert.equal((await fetch(base+'/healthz')).status,200)
  assert.equal((await fetch(base+route)).status,405)
  assert.equal((await fetch(base+'/other')).status,404)
  assert.equal(await post(form({'auth[domain]':'invalid.example'})),403)
  assert.equal(await post(form({'auth[application_token]':'bad'})),403)
  assert.equal(await post(form({event:'ONTASKUPDATE'})),400)
  assert.equal(await post(form({'data[FIELDS_AFTER][ID]':'1.1'})),400)
  assert.equal(await post('x'.repeat(65537)),413)
  assert.equal(await post('text'),400)
  const p=form();p.append('data[FIELDS_AFTER][ID]','99')
  assert.equal(await post(p),400);assert.equal(q.next(),undefined)
  await Promise.all(Array.from({length:10},async()=>assert.equal(await post(form({ts:'1798000000'})),200)))
  assert(Number.isFinite(q.timings()[0].fromEventTsMs))
  assert.equal(q.stats()[0].count,1)
  assert.equal(await post(JSON.stringify({event:'OnTaskAdd',auth:{domain:DOMAIN,application_token:token},data:{FIELDS_AFTER:{ID:92}}}),{'Content-Type':'application/json'}),200)
  assert.equal(q.stats()[0].count,2)
})
test('settings fail closed',()=>{
  assert.throws(()=>settings({}),/BAD_REST_CONFIG/)
  assert.throws(()=>listener('',()=>{}),/BAD_EVENT_TOKEN/)
  const config={BITRIX24_REST_WEBHOOK:'https://'+DOMAIN+'/rest/38/example/',B24_SCOPE:'integrator'}
  assert.equal(settings(config).actor,38)
  assert.equal(settings({...config,BITRIX24_REST_WEBHOOK:config.BITRIX24_REST_WEBHOOK.replace('/38/','/77/')}).actor,77)
  assert.throws(()=>settings({...config,B24_ACTOR:'39'}),/BAD_REST_CONFIG/)
  assert.throws(()=>settings({...config,BITRIX24_REST_WEBHOOK:config.BITRIX24_REST_WEBHOOK.replace(DOMAIN,'evil.invalid')}),/BAD_REST_CONFIG/)
  assert.throws(()=>settings({...config,B24_SCOPE:'all'}),/BAD_SCOPE/)
  assert.throws(()=>settings({...config,B24_TYPE_ID:'99'}),/BAD_TYPE/)
})
test('DB persists deduplication and recovery across restart',t=>{
  const dir=mkdtempSync(join(tmpdir(),'kor-test-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const filename=join(dir,'q.sqlite')
  let q=open(filename);q.add(1);q.add(2);q.done(1,{status:'NOT_MAIL'});q.reserve(120,2);q.close()
  q=open(filename);assert.equal(q.add(1),0);assert.equal(q.next().id,2);assert.equal(q.find(120).item,null)
  q.error(2,'TEST',0);assert.equal(q.next(),undefined);assert.equal(q.retry(2),1);q.close()
})
test('worker idle does no work, transient retry scheduled only for an event',async t=>{
  const q=open(':memory:');let calls=0
  const w=worker(q,async job=>{calls++;if(job.id===1)throw new Fault('THROTTLED',true);return {status:'NOT_MAIL'}},()=>{})
  t.after(async()=>{await w.stop();q.close()})
  w.wake();await delay(15);assert.equal(calls,0)
  q.add(1);q.add(2);w.wake();await delay(40)
  assert.equal(calls,2);assert.equal(q.next().tries,1);assert(q.next().due>Date.now())
})
test('v3 transport, fixed origin and safe errors',async()=>{
  const config={url:'https://'+DOMAIN+'/rest/38/example/'}
  const api=rest(config,async (url,options)=>{
    assert.equal(url,'https://'+DOMAIN+'/rest/api/38/example/mail.message.get')
    assert.equal(options.redirect,'error')
    return Response.json({result:{item:{id:5}}})
  })
  assert.equal((await api('mail.message.get',{id:5})).result.item.id,5)
  const failing=rest(config,async()=>{throw Error('private data')})
  await assert.rejects(failing('tasks.task.get'),e=>e.message==='REST_OFFLINE'&&e.retry)
})
