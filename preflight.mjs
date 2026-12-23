import {settings,rest,reason,check} from './client.mjs'
import {allowedMailboxes,source} from './bridge.mjs'
try{
  const c=settings(),api=rest(c)
  check(+(await api('user.current')).result?.ID===c.actor,'ACTOR')
  check(typeof c.token==='string'&&c.token.length>=16,'BAD_EVENT_TOKEN')
  const allow=await allowedMailboxes(api)
  check(allow.size>0,'EMPTY_MAILBOX_LIST')
  const fields=(await api('crm.item.fields',{entityTypeId:1044})).result.fields
  check(fields.contactIds?.type==='crm_contact'&&fields.contactIds.isMultiple&&!fields.contactIds.isReadOnly,'CONTACT_FIELD')
  check(fields.companyId?.type==='crm_company'&&!fields.companyId.isReadOnly,'COMPANY_FIELD')
  const methods=(await api('methods')).result
  for(const m of ['im.dialog.get','im.dialog.messages.get','im.message.add'])check(methods.includes(m),'ACCESS_'+m)
  check((await api('crm.activity.fields')).result?.ORIGIN_ID,'ACTIVITY_FIELDS')
  check(fields.parentId1038?.type==='crm_entity'&&+fields.parentId1038.settings?.parentEntityTypeId===1038&&!fields.parentId1038.isReadOnly,'PROJECT_FIELD')
  for(const key of ['xmlId','opened','assignedById','title',...[6267,6511,6608,6704,6924,8674].map(n=>'ufCrm10_179699'+n)])
    check(fields[key]&&!fields[key].isReadOnly,'FIELD_'+key)
  check(fields.ufCrm10_1796996608.items.some(v=>+v.ID===48&&v.VALUE==='Электронная почта'),'CHANNEL')
  check((await api('crm.status.list',{filter:{ENTITY_ID:'DYNAMIC_1044_STAGE_16'}})).result.some(x=>x.STATUS_ID==='DT1044_16:NEW'),'STAGE')
  console.log({scope:c.scope,mailboxes:allow.size,hasEventToken:c.token?.length>=16})
  if(process.argv[2]){
    const input=Number(process.argv[2])
    check(Number.isSafeInteger(input)&&input>0,'TASK_ID')
    const s=await source(api,c,input)
    console.log({verification:s.skip||'ALLOWED',hasBody:!!s.msg?.body,hasAttachments:s.msg?.hasAttachments})
    if(s.skip)process.exitCode=2
  }
}catch(e){console.error(reason(e));process.exitCode=1}
