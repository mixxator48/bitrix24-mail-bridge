import {timingSafeEqual} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'

// Use only the server-side REST URL as portal identity. Never trust callback URLs.
const portal=url=>/^https:\/\/([a-z0-9][a-z0-9-]*\.bitrix24\.ru)\/rest\/([1-9]\d*)\/[A-Za-z0-9_-]+\/$/.exec(url)
export const DOMAIN=portal(process.env.BITRIX24_REST_WEBHOOK)?.[1]||'example.bitrix24.ru'
export const route='/bitrix/events/task-added'
export const uid=v=>/^[1-9]\d{0,14}$/.test(String(v)) && Number.isSafeInteger(Number(v)) ? Number(v) : 0
export class Fault extends Error {
  constructor(code,retry=false){super(code);this.code=code;this.retry=retry}
}
export const check=(ok,code,retry=false)=>{if(!ok) throw new Fault(code,retry)}
export const reason=e=>e instanceof Fault?e.code:'INTERNAL'
export function settings(env=process.env) {
  const {BITRIX24_REST_WEBHOOK:url,B24_EVENT_TOKEN:token,B24_SCOPE:scope}=env
  const match=portal(url)
  const actor=uid(env.B24_ACTOR||match?.[2]), port=uid(env.B24_PORT||18764), bind=env.B24_BIND||'127.0.0.1'
  check(match&&actor&&+match[2]===actor&&match[1]===DOMAIN,'BAD_REST_CONFIG')
  check(['integrator','production'].includes(scope),'BAD_SCOPE')
  check(port>=1024&&port<65536&&['127.0.0.1','0.0.0.0'].includes(bind),'BAD_LISTENER')
  check(!env.B24_TYPE_ID||['44','46'].includes(env.B24_TYPE_ID),'BAD_TYPE')
  return {url,token,scope,actor,port,bind,db:env.B24_DB||'./data/events.sqlite',type:uid(env.B24_TYPE_ID)}
}
export function eventId(input,contentType,secret,meta={}){
  let domain,token,event,id,ts
  if(contentType==='application/json'){
    let data
    try {data=JSON.parse(input)}catch{throw new Fault('BAD_BODY')}
    domain=data?.auth?.domain;token=data?.auth?.application_token;event=data?.event;id=data?.data?.FIELDS_AFTER?.ID;ts=data?.ts
  }else{
    check(contentType==='application/x-www-form-urlencoded','CONTENT_TYPE')
    const p=new URLSearchParams(input)
    const field=k=>{check(p.getAll(k).length<=1,'AMBIGUOUS');return p.get(k)}
    domain=field('auth[domain]');token=field('auth[application_token]');event=field('event');id=field('data[FIELDS_AFTER][ID]');ts=p.get('ts')
  }
  check(typeof token==='string'&&typeof secret==='string'&&secret.length>=16&&Buffer.byteLength(token)===Buffer.byteLength(secret)&&timingSafeEqual(Buffer.from(token),Buffer.from(secret)),'DENIED')
  check(domain===DOMAIN,'BAD_DOMAIN')
  check(String(event).toUpperCase()==='ONTASKADD','BAD_EVENT')
  check(['string','number'].includes(typeof id)&&uid(id),'BAD_TASK_ID')
  if(['string','number'].includes(typeof ts)&&/^\d{10}$/.test(String(ts)))meta.sent=Number(ts)*1000
  return uid(id)
}
// Shared across the foreground and background, including concurrent reads.
export function limiter(now=()=>performance.now(),sleep=delay){
  let credits=18,last=now(),until=0,penalty=0
  return {
    async take(){
      for(;;){
        const at=now()
        if(until-at>6000)throw new Fault('THROTTLED',true)
        credits=Math.min(18,credits+Math.max(0,at-last)/550);last=Math.max(at,last)
        if(at>=until&&credits>=1){credits--;return}
        await sleep(Math.ceil(Math.max(1,until-at,(1-credits)*550)))
      }
    },
    throttle(seconds=0){
      const at=now()
      if(at>=until)penalty=Math.min(60,penalty?penalty*2:5)
      until=Math.max(until,at+1000*Math.max(penalty,Math.min(seconds,600)))
      credits=0;last=until
    },
    ok(){if(now()>until+30000)penalty=0}
  }
}
const limited=code=>['QUERY_LIMIT_EXCEEDED','OPERATION_TIME_LIMIT','TOO_MANY_REQUESTS'].includes(code)
function command(method,params){
  check(['crm.item.list','crm.duplicate.findbycomm','crm.contact.get','crm.company.get','im.dialog.get','tasks.task.get'].includes(method),'INVALID_BATCH_METHOD')
  const q=new URLSearchParams()
  function push(key,v){
    if(v&&typeof v==='object')for(const [k,value] of Object.entries(v))push(key+'['+k+']',value)
    else q.append(key,String(v))
  }
  for(const [k,v] of Object.entries(params))push(k,v)
  return method+'?'+q.toString()
}
export async function reads(api,requests){
  if(requests.length===0)return []
  if(!api.batch||requests.length===1)return Promise.all(requests.map(args=>api(...args)))
  return api.batch(requests)
}
export function rest(config,transport=fetch) {
  const gate=limiter()
  const api=async(method,params={})=>{
    check(/^[a-zA-Z0-9.]+$/.test(method),'INVALID_METHOD')
    const v3=method.startsWith('mail.')
    const endpoint=v3?config.url.replace('/rest/','/rest/api/')+method:config.url+method+'.json'
    await gate.take()
    let response,data
    try {
      response=await transport(endpoint,{method:'POST',redirect:'error',headers:{'content-type':'application/json'},body:JSON.stringify(params),signal:AbortSignal.timeout(20000)})
      if(response.status===429){gate.throttle(uid(response.headers?.get('retry-after')));throw new Fault('THROTTLED',true)}
      data=await response.json()
    }catch(e){if(e instanceof Fault)throw e;throw new Fault('REST_OFFLINE',true)}
    if(!response.ok||data?.error||data?.errors?.length){
      const code=String(data?.error||data?.errors?.[0]?.code||'')
      if(limited(code)){gate.throttle(code==='OPERATION_TIME_LIMIT'?600:0);throw new Fault('THROTTLED',true)}
      if(response.status>=500||response.status===408)throw new Fault('REST_UNAVAILABLE',true)
      if(method==='mail.message.get'||method==='tasks.task.get')throw new Fault(method==='mail.message.get'?'MAIL_ACCESS':'TASK_ACCESS',true)
      throw new Fault('REJECTED_'+method)
    }
    check(data!=null&&Object.hasOwn(data,'result'),'INVALID_RESPONSE',true)
    gate.ok()
    return data
  }
  api.batch=async requests=>{
    check(requests.length>0&&requests.length<=50,'BATCH_SIZE')
    const cmd=Object.fromEntries(requests.map(([method,p],i)=>['r'+i,command(method,p)]))
    const {result:r}=await api('batch',{halt:0,cmd})
    return requests.map(([method],i)=>{
      const key='r'+i,code=r?.result_error?.[key]?.error
      if(limited(code)){gate.throttle(code==='OPERATION_TIME_LIMIT'?600:0);throw new Fault('THROTTLED',true)}
      check(!code,'REJECTED_'+method,method==='tasks.task.get'||method==='im.dialog.get')
      check(r?.result&&Object.hasOwn(r.result,key),'BATCH_INCOMPLETE',true)
      return {result:r.result[key],next:r.result_next?.[key]}
    })
  }
  return api
}
