import {DOMAIN,uid,check} from './client.mjs'

export async function postLink(api,journal,config,t,item,created,knownCard,knownDialog){
  const task=uid(t.id), chat=uid(t.chatId), saved=journal.notice(task)
  check(task&&chat&&uid(item),'CHAT_MISSING',true)
  check(!saved||saved.item===item,'NOTICE_CONFLICT')
  if(saved?.message)return
  const DIALOG_ID='chat'+chat
  const dialog=knownDialog??(await api('im.dialog.get',{DIALOG_ID})).result
  check(uid(dialog?.id)===chat&&dialog.entity_type==='TASKS_TASK'&&uid(dialog.entity_id)===task,'CHAT_MISMATCH',true)
  if(config.scope==='integrator')check(+dialog.user_counter===1&&uid(t.createdBy)===config.actor&&uid(t.responsibleId)===config.actor,'TEST_CHAT_MEMBERS')
  const url='https://'+DOMAIN+'/crm/type/1044/details/'+item+'/'
  const history=async()=>{
    const r=(await api('im.dialog.messages.get',{DIALOG_ID,LIMIT:50})).result
    check(Array.isArray(r?.messages),'CHAT_HISTORY',true)
    return r.messages.find(m=>uid(m.author_id)===config.actor&&m.text?.includes(url)&&/карточк[ау] входящей корреспонденции/.test(m.text))
  }
  const old=(!created||saved)?await history():null
  if(uid(old?.id)){journal.savedNotice(task,item,uid(old.id));return}
  check(!saved,'NOTICE_UNCERTAIN',true)
  const card=knownCard??(await api('crm.item.get',{entityTypeId:1044,id:item})).result?.item
  check(uid(card?.id)===item&&uid(card.categoryId)===16,'NOTICE_ITEM')
  const title=String(card.title||'').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').replaceAll('[','［').replaceAll(']','］').trim()||'№ '+item
  const MESSAGE=(created?'Создана карточка':'Открыть карточку')+' входящей корреспонденции «[URL='+url+']'+title+'[/URL]».'
  journal.holdNotice(task,item)
  let message
  try{message=uid((await api('im.message.add',{DIALOG_ID,MESSAGE,URL_PREVIEW:'N'})).result)}
  catch(e){
    if(e.code==='THROTTLED'||e.code==='REJECTED_im.message.add')journal.releaseNotice(task)
    throw e
  }
  check(message,'NOTICE_UNCERTAIN',true)
  journal.savedNotice(task,item,message)
}
