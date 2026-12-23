import {DOMAIN,check,uid,Fault,reads} from './client.mjs'
import {timeline} from './timeline.mjs'
import {postLink} from './notice.mjs'
const entityTypeId=1044, categoryId=16
const uf=n=>'ufCrm10_179699'+n
const stageId='DT1044_16:NEW'
const prefix='T'+entityTypeId.toString(16).toUpperCase()+'_'
const clean=(s,n)=>Array.from(String(s??'').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'').trim()).slice(0,n).join('')
const address=s=>typeof s==='string'&&/^[^@\s;<>,"/]+@[^@\s;<>,"/]+$/.test(s.trim())?s.trim().toLowerCase():''
const uniqueIds=(links,tag)=>[...new Set(links.filter(s=>s.toUpperCase().startsWith(tag)).map(s=>uid(s.slice(tag.length))).filter(Boolean))]
const select=['ID','TITLE','CREATED_BY','RESPONSIBLE_ID','UF_MAIL_MESSAGE','UF_CRM_TASK','STATUS','CHAT_ID','CREATED_DATE']
export async function allowedMailboxes(api){
  const addresses=new Set()
  let start=0
  for(let page=0;page<1000;page++){
    const r=await api('lists.element.get',{IBLOCK_TYPE_ID:'lists',IBLOCK_ID:30,SELECT:['ID','NAME'],FILTER:{ACTIVE:'Y'},start})
    check(Array.isArray(r.result),'LIST_FORMAT')
    for(const row of r.result){
      const mail=address(row.NAME)
      if(mail)addresses.add(mail)
    }
    if(!r.next)return addresses
    check(uid(r.next)>start,'LIST_CURSOR')
    start=uid(r.next)
  }
  throw new Fault('LIST_TOO_LARGE')
}
async function task(api,id,cached){
  const t=(cached??await api('tasks.task.get',{taskId:id,select})).result?.task
  check(uid(t?.id)===id,'TASK_NOT_FOUND',true)
  t.ufCrmTask=t.ufCrmTask||[]
  check(Array.isArray(t.ufCrmTask)&&t.ufCrmTask.every(x=>typeof x==='string'),'BAD_LINKS')
  return t
}
export async function source(api,config,id){
  const t=await task(api,id)
  if(config.scope==='integrator'&&(+t.createdBy!==config.actor||+t.responsibleId!==config.actor))return {skip:'OUTSIDE_TEST'}
  const mid=uid(t.ufMailMessage)
  if(!mid)return {skip:'NOT_MAIL'}
  const [mail,allowed]=await Promise.all([api('mail.message.get',{id:mid}),allowedMailboxes(api)])
  const msg=mail.result?.item
  check(uid(msg?.id)===mid&&uid(msg.mailboxId)&&address(msg.mailboxEmail),'MAIL_SOURCE',true)
  if(!allowed.has(address(msg.mailboxEmail)))return {skip:'NOT_LISTED'}
  check(msg.bindings?.some?.(b=>b.type==='task'&&uid(b.entityId)===id),'UNCONFIRMED_BINDING',true)
  const box=(await api('mail.mailbox.get',{id:uid(msg.mailboxId)})).result?.item
  check(uid(box?.id)===uid(msg.mailboxId)&&address(box.email)===address(msg.mailboxEmail),'MAILBOX_MISMATCH',true)
  return {t,msg,mid,xmlId:'mail-b24-'+mid,link:'https://'+DOMAIN+'/mail/message/'+mid}
}
function senderEmail(msg){
  const raw=String(msg.from||'').trim()
  return address(raw.match(/^[^<>]*<([^<>]+)>$/)?.[1]||raw)
}
export async function partners(api,msg,lookup){
  const email=senderEmail(msg), f={}
  if(!email)return f
  const r=(lookup??await api('crm.duplicate.findbycomm',{type:'EMAIL',values:[email]})).result
  const wanted=[]
  for(const [kind,key] of [['COMPANY','companyId'],['CONTACT','contactIds']]){
    const ids=[...new Set((r?.[kind]||[]).map(uid))]
    if(ids.length!==1||!ids[0])continue
    wanted.push({kind,key,ids})
  }
  const records=await reads(api,wanted.map(({kind,ids})=>['crm.'+kind.toLowerCase()+'.get',{id:ids[0]}]))
  for(const [i,{kind,key,ids}] of wanted.entries()){
    const record=records[i].result
    if(uid(record?.ID)===ids[0]&&record.EMAIL?.some(x=>address(x.VALUE)===email))f[key]=kind==='CONTACT'?[ids[0]]:ids[0]
  }
  return f
}
export async function fields(api,config,s){
  const {t,msg,xmlId,link}=s
  const matches=await partners(api,msg,s.duplicates)
  const projects=uniqueIds((s.fresh||t).ufCrmTask,'T40E_')
  const title=clean(msg.subject,255)||clean(t.title?.replace(/^Письмо:\s*/i,''),255)||'Письмо № '+s.mid
  const day=String(msg.date||'').match(/^(\d{4}-\d\d-\d\d)(?:[ T]|$)/)?.[1]
  const text=clean(msg.body,64000)
  const sender=clean(msg.from,400)
  const f={title,xmlId,categoryId,stageId,opened:'N',assignedById:uid(t.responsibleId)||uid(t.createdBy)||config.actor,
    [uf(6608)]:48,[uf(8674)]:link}
  if(sender)f[uf(6924)]=sender
  if(day&&Number.isFinite(Date.parse(day)))f[uf(6704)]=day+'T12:00:00+03:00'
  if(text)f[uf(6511)]=text+(Array.from(String(msg.body)).length>64000?'\n[Полный текст в оригинале письма]':'')
  Object.assign(f,matches)
  if(projects.length===1)f.parentId1038=projects[0]
  if(config.type)f[uf(6267)]=config.type
  return f
}
async function existing(api,s,id){
  const ids=new Set()
  const keys=[['xmlId',s.xmlId],[uf(8674),s.link]]
  const email=senderEmail(s.msg),chat=uid(s.t.chatId)
  const requests=keys.map(([field,value])=>['crm.item.list',{entityTypeId,filter:{categoryId,['='+field]:value},select:['id','title','categoryId',field]}])
  requests.push(['tasks.task.get',{taskId:id,select}])
  if(chat)requests.push(['im.dialog.get',{DIALOG_ID:'chat'+chat}])
  if(email)requests.push(['crm.duplicate.findbycomm',{type:'EMAIL',values:[email]}])
  const results=await reads(api,requests)
  s.fresh=await task(api,id,results[2])
  if(chat)s.dialog=results[3].result
  if(email)s.duplicates=results.at(-1)
  for(const [i,[field,value]] of keys.entries()){
    const r=results[i]
    check(Array.isArray(r.result?.items)&&!r.next,'AMBIGUOUS_ITEM')
    for(const item of r.result.items){
      check(uid(item.id)&&+item.categoryId===categoryId&&item[field]===value,'LOOKUP_MISMATCH')
      ids.add(uid(item.id))
      s.card=item
    }
  }
  check(ids.size<=1,'AMBIGUOUS_ITEM')
  return [...ids][0]||0
}
export async function processTask(api,config,job,journal,defer){
  const id=job.id
  const s=await source(api,config,id)
  if(s.skip)return {status:s.skip}
  const {t,mid}=s
  const prior=journal.find(mid)
  journal.mark?.(id,'created',Date.parse(t.createdDate))
  let itemId=await existing(api,s,id)
  const consistent=x=>check(uid(x.ufMailMessage)===mid&&uid(x.createdBy)===uid(t.createdBy)&&uid(x.responsibleId)===uid(t.responsibleId)&&uid(x.chatId)===uid(t.chatId),'LINK_CHANGED')
  consistent(s.fresh)
  const linked=uniqueIds(s.fresh.ufCrmTask,prefix)
  if(linked.length&&!linked.includes(itemId))throw new Fault('OTHER_CORRESPONDENCE')
  if(prior?.item&&itemId!==prior.item)throw new Fault('ITEM_CHANGED')
  let created=false
  if(!itemId){
    // After any ambiguous write, query the CRM again, never issue a blind second add.
    check(!prior,'ADD_UNCERTAIN',true)
    const data=await fields(api,config,s)
    journal.reserve(mid,id)
    let result
    try{result=(await api('crm.item.add',{entityTypeId,fields:data})).result}
    catch(e){
      if(e.code==='THROTTLED'||e.code==='REJECTED_crm.item.add')journal.release(mid,id)
      throw e
    }
    itemId=uid(result?.item?.id)
    check(itemId,'ADD_UNCERTAIN',true)
    s.expected=data
    s.card={id:itemId,categoryId,title:result.item.title||data.title}
    created=true
  }
  journal.remember(mid,id,itemId)
  const ref=prefix+itemId
  check(!linked.length||(linked.length===1&&linked[0]===itemId),'OTHER_CORRESPONDENCE')
  journal.mark?.(id,'prepared')
  let noticeError
  try{
    await postLink(api,journal,config,s.fresh,itemId,created,s.card,s.dialog)
    journal.mark?.(id,'posted')
  }catch(e){noticeError=e}
  const finish=()=>finishTask(api,config,id,journal,s,itemId,ref,consistent,noticeError)
  return defer&&!noticeError?defer(finish):finish()
}

async function finishTask(api,config,id,journal,s,itemId,ref,consistent,noticeError){
  const {t,mid}=s
  let current=await task(api,id)
  consistent(current)
  if(s.expected?.companyId||s.expected?.contactIds||s.expected?.parentId1038){
    const card=(await api('crm.item.get',{entityTypeId,id:itemId})).result?.item
    check(!s.expected.parentId1038||uid(card?.parentId1038)===s.expected.parentId1038,'PROJECT_VERIFY')
    check(uid(card?.id)===itemId&&(!s.expected.companyId||uid(card.companyId)===s.expected.companyId)&&
      (!s.expected.contactIds||card.contactIds?.map(uid).includes(s.expected.contactIds[0])),'CLIENT_VERIFY')
  }
  if(!current.ufCrmTask.includes(ref)){
    check(!uniqueIds(current.ufCrmTask,prefix).length,'OTHER_CORRESPONDENCE')
    // UF_CRM_TASK is a full array. Preserve every CRM link already on the task.
    await api('tasks.task.update',{taskId:id,fields:{UF_CRM_TASK:[...current.ufCrmTask,ref]}})
    const after=await task(api,id)
    check(uid(after.ufMailMessage)===mid&&[...current.ufCrmTask,ref].every(x=>after.ufCrmTask.some(y=>y.toUpperCase()===x.toUpperCase())),'LINK_VERIFY',true)
    current=after
  }
  const guard=x=>{
    check(uid(x.ufMailMessage)===mid&&x.ufCrmTask.includes(ref)&&uniqueIds(x.ufCrmTask,prefix).length===1,'LINK_CHANGED')
    check(uid(x.createdBy)===uid(t.createdBy)&&uid(x.responsibleId)===uid(t.responsibleId),'PARTICIPANTS_CHANGED')
  }
  guard(current)
  await timeline(api,journal,s,itemId,senderEmail(s.msg),uid(t.responsibleId)||config.actor)
  if(noticeError)throw noticeError
  const latest=await task(api,id)
  guard(latest)
  if(+latest.status!==5&&+latest.status!==4){
    check([1,2,3].includes(+latest.status),'TASK_STATE_CHANGED')
    await api('tasks.task.complete',{taskId:id})
    const done=await task(api,id)
    guard(done)
    check([4,5].includes(+done.status),'COMPLETE_VERIFY',true)
    if(+done.status===4)return {status:'AWAITING_CONTROL',item:itemId}
  }else if(+latest.status===4)return {status:'AWAITING_CONTROL',item:itemId}
  return {status:s.msg.hasAttachments?'LINKED_HAS_ATTACHMENTS':'LINKED',item:itemId}
}
