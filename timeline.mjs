import {check,uid} from './client.mjs'
const entityTypeId=1044
const inbound=a=>uid(a?.TYPE_ID)===4&&uid(a.DIRECTION)===1
const plain=(s,n)=>Array.from(String(s??'').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g,'').trim()).slice(0,n).join('')

export async function timeline(api,journal,s,item,email,actor){
  const {mid,msg,xmlId,link}=s
  const owner={OWNER_TYPE_ID:entityTypeId,OWNER_ID:item}
  const known=journal.activity(mid)
  const find=async()=>{
    const r=await api('crm.activity.list',{filter:{...owner,TYPE_ID:4,ORIGIN_ID:xmlId},select:['ID','ORIGIN_ID','DIRECTION','TYPE_ID','COMPLETED']})
    check(Array.isArray(r.result)&&!r.next&&r.result.length<=1,'ACTIVITY_CONFLICT')
    const a=r.result[0]
    if(!a)return 0
    check(inbound(a)&&a.ORIGIN_ID===xmlId&&uid(a.ID)&&a.COMPLETED==='Y','ACTIVITY_CONFLICT')
    return uid(a.ID)
  }
  let aid=await find()
  if(aid){journal.savedActivity(mid,item,aid);return}
  // A native email already in CRM must keep its owner, communications and state.
  const crm=[...new Set(msg.bindings.filter(b=>b.type==='crm').map(b=>uid(b.entityId)))]
  if(crm.length){
    check(crm.length===1&&crm[0]&&(!known?.aid||known.aid===crm[0]),'ACTIVITY_CONFLICT')
    aid=crm[0]
    const original=(await api('crm.activity.get',{id:aid})).result
    check(uid(original?.ID)===aid&&inbound(original)&&original.PROVIDER_ID==='CRM_EMAIL','NOT_INBOUND_ACTIVITY')
    const links=async()=>{
      const res=await api('crm.activity.binding.list',{activityId:aid})
      check(Array.isArray(res.result)&&!res.next,'ACTIVITY_BINDINGS')
      return res.result
    }
    const here=b=>uid(b.entityTypeId)===entityTypeId&&uid(b.entityId)===item
    const before=await links()
    if(!before.some(here)){
      check(before.length>0&&before.length<100,'BINDING_LIMIT')
      await api('crm.activity.binding.add',{activityId:aid,entityTypeId,entityId:item})
      check((await links()).some(here),'BIND_VERIFY',true)
    }
    journal.savedActivity(mid,item,aid)
    return
  }
  // Creating a native CRM binding from Mail could create an unwanted CRM client.
  // Import directly as a completed INCOMING email owned only by the smart item.
  check(!known,'ACTIVITY_UNCERTAIN',true)
  check(email,'INVALID_MAIL_FROM')
  const tm=String(msg.date||'').replace(' ','T')
  const time=/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/.test(tm)?tm+'+03:00':tm
  const date=Number.isFinite(Date.parse(time))?{START_TIME:time,END_TIME:time}:{}
  const fields={...owner,...date,TYPE_ID:4,DIRECTION:1,COMPLETED:'Y',RESPONSIBLE_ID:actor,
    SUBJECT:plain(msg.subject,255)||'Письмо № '+mid,COMMUNICATIONS:[{TYPE:'EMAIL',VALUE:email}],
    ORIGIN_ID:xmlId,ORIGINATOR_ID:'VLP_MAIL',DESCRIPTION_TYPE:1,
    DESCRIPTION:'От: '+plain(msg.from,400)+'\nКому: '+plain(msg.to||msg.mailboxEmail,600)+
      '\n\n'+plain(msg.body,64000)+'\n\nОригинал письма: '+link}
  journal.holdActivity(mid,item)
  try{aid=uid((await api('crm.activity.add',{fields})).result)}
  catch(e){
    if(e.code==='THROTTLED'||e.code==='REJECTED_crm.activity.add')journal.releaseActivity(mid)
    throw e
  }
  check(aid&&await find()===aid,'ACTIVITY_UNCERTAIN',true)
  journal.savedActivity(mid,item,aid)
}
