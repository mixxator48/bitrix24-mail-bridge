import test from 'node:test'
import assert from 'node:assert/strict'
import {open} from '../queue.mjs'
import {processTask} from '../bridge.mjs'
import {Fault} from '../client.mjs'

const field=n=>'ufCrm10_179699'+n
function scenario(t){
  const q=open(':memory:');t.after(()=>q.close())
  const s={config:{scope:'integrator',actor:38},q,items:[],calls:[],activities:[],contacts:[],bindings:[{entityTypeId:4,entityId:8}],
    chats:{chat11:[],chat12:[]},
    tasks:[1,2].map(id=>({id,chatId:10+id,status:'2',createdBy:'38',responsibleId:'38',title:'Переименованная задача',ufMailMessage:'81',ufCrmTask:['D_7']})),
    msg:{id:81,mailboxId:20,mailboxEmail:'mail@example.org',subject:'Проверка',body:'Данные письма',from:'Фамилия <sender@example.org>',to:'test@example.org',date:'2026-03-04 23:11:10',bindings:[{type:'task',entityId:1},{type:'task',entityId:2}]},
    box:{id:20,email:'mail@example.org'},allow:[{NAME:' Mail@EXAMPLE.org '}],orgs:[8]}
  const result=r=>({result:structuredClone(r)})
  s.api=async (m,p)=>{
    s.calls.push(m)
    const task=s.tasks.find(t=>t.id===p.taskId)
    switch(m){
      case 'tasks.task.get':return result({task})
      case 'tasks.task.complete':
        task.status=s.control?'4':'5'
        if(s.completeLost)throw new Fault('REST_OFFLINE',true)
        return result({task})
      case 'im.dialog.get':{
        const chat=Number(p.DIALOG_ID.slice(4))
        return result({id:chat,entity_type:'TASKS_TASK',entity_id:s.wrong||chat-10,user_counter:s.users||1})
      }
      case 'im.dialog.messages.get':return result({messages:s.chats[p.DIALOG_ID]})
      case 'im.message.add':{
        const messages=s.chats[p.DIALOG_ID]
        messages.push({id:messages.length+1,author_id:38,text:p.MESSAGE})
        if(s.noticeLost)throw new Fault('REST_OFFLINE',true)
        return result(messages.length)
      }
      case 'crm.item.get':return result({item:s.items.find(x=>x.id===p.id)})
      case 'mail.message.get':return result({item:s.msg})
      case 'mail.mailbox.get':return result({item:s.box})
      case 'lists.element.get':assert.equal(p.IBLOCK_ID,30);return s.pages?.[p.start]||result(s.allow)
      case 'crm.duplicate.findbycomm':s.lookup=p.values;return result({COMPANY:s.orgs,CONTACT:s.contacts})
      case 'crm.company.get':case 'crm.contact.get':return result({ID:p.id,EMAIL:[{VALUE:s.actual||'SENDER@example.org'}]})
      case 'crm.activity.list':return result(s.activities.filter(a=>Object.entries(p.filter).every(([k,v])=>a[k]===v)))
      case 'crm.activity.add':{
        const ID=71+s.activities.length
        s.activities.push({ID,...p.fields})
        if(s.activityLost)throw new Fault('REST_OFFLINE',true)
        return result(ID)
      }
      case 'crm.activity.get':return result({ID:p.id,TYPE_ID:4,DIRECTION:s.direction||1,PROVIDER_ID:'CRM_EMAIL'})
      case 'crm.activity.binding.list':return result(s.bindings)
      case 'crm.activity.binding.add':s.bindings.push({entityId:p.entityId,entityTypeId:p.entityTypeId});return result(true)
      case 'crm.item.list':return result({items:s.items.filter(i=>Object.entries(p.filter).every(([k,v])=>i[k.replace(/^=/,'')]===v))})
      case 'crm.item.add':{
        if(s.before)throw s.before
        const item={id:100,...p.fields};s.items.push(item)
        if(s.uncertain)throw new Fault('REST_OFFLINE',true)
        return result({item})
      }
      case 'tasks.task.update':
        if(s.linkError)throw new Fault('REST_OFFLINE',true)
        task.ufCrmTask=p.fields.UF_CRM_TASK;return result({task})
      default:throw Error('unknown method')
    }
  }
  s.run=(id=1)=>processTask(s.api,s.config,{id},q)
  s.writes=()=>s.calls.filter(m=>/\.(update|add|complete)$/.test(m))
  return s
}
test('allowed by mailbox alone, all reliable fields, no automatic classification',async t=>{
  const s=scenario(t)
  assert.deepEqual(await s.run(),{status:'LINKED',item:100})
  const i=s.items[0]
  assert.deepEqual(i,{id:100,title:'Проверка',xmlId:'mail-b24-81',categoryId:16,stageId:'DT1044_16:NEW',opened:'N',assignedById:38,
    [field(6608)]:48,[field(8674)]:'https://example.bitrix24.ru/mail/message/81',[field(6924)]:s.msg.from,
    [field(6704)]:'2026-03-04T12:00:00+03:00',[field(6511)]:'Данные письма',companyId:8})
  assert.deepEqual(s.tasks[0].ufCrmTask,['D_7','T414_100'])
})
test('new letter uses 2 read batches and no chat history or card reread before link',async t=>{
  const s=scenario(t);s.contacts=[33];const batches=[]
  s.api.batch=req=>{batches.push(req.length);return Promise.all(req.map(args=>s.api(...args)))}
  const {finish}=await processTask(s.api,s.config,{id:1},s.q,finish=>({finish}))
  assert.deepEqual(batches,[5,2])
  assert(!s.calls.includes('im.dialog.messages.get'));assert(!s.calls.includes('crm.item.get'))
  assert.deepEqual(s.writes(),['crm.item.add','im.message.add'])
  assert.equal(s.tasks[0].status,'2');await finish();assert.equal(s.tasks[0].status,'5')
})
test('unlisted mailbox with whitelisted To, From and CC has zero writes',async t=>{
  const s=scenario(t)
  s.msg.from=s.msg.to=s.msg.cc='mail@example.org'
  s.msg.mailboxEmail=s.box.email='other@example.org'
  assert.equal((await s.run()).status,'NOT_LISTED')
  assert.deepEqual(s.writes(),[])
  assert(!s.calls.some(m=>m.startsWith('crm.')))
})
test('no email, even with mail subject',async t=>{
  const s=scenario(t);s.tasks[0].ufMailMessage=null;s.tasks[0].title='Письмо: тест'
  assert.equal((await s.run()).status,'NOT_MAIL')
  assert.deepEqual(s.calls,['tasks.task.get'])
})
test('empty list and inexact domains do not match',async t=>{
  const s=scenario(t)
  for(const rows of [[],[{NAME:'mail@example.org.evil'}],[{NAME:'some-mail@example.org'}],[{NAME:'*'}]]){
    s.allow=rows;assert.equal((await s.run()).status,'NOT_LISTED')
  }
  assert.deepEqual(s.writes(),[])
})
test('all pages of list; a subsequent event rechecks live membership',async t=>{
  const s=scenario(t);s.pages={0:{result:[],next:50},50:{result:s.allow}}
  await s.run();s.pages=null;s.allow=[]
  assert.equal((await s.run(2)).status,'NOT_LISTED')
  assert.deepEqual(s.tasks[1].ufCrmTask,['D_7'])
})
test('reverse binding absent or mailbox identity changed',async t=>{
  const s=scenario(t);s.msg.bindings=[]
  await assert.rejects(s.run(),/UNCONFIRMED_BINDING/)
  s.msg.bindings=[{type:'task',entityId:1}];s.box.email='other@example.org'
  await assert.rejects(s.run(),/MAILBOX_MISMATCH/);assert.deepEqual(s.writes(),[])
})
test('integrator mode and production mode',async t=>{
  const s=scenario(t);s.tasks[0].responsibleId='45'
  assert.equal((await s.run()).status,'OUTSIDE_TEST');assert.deepEqual(s.writes(),[])
  s.config.scope='production';await s.run();assert.equal(s.items[0].assignedById,45)
})
test('different tasks for one mail, duplicate delivery, one card',async t=>{
  const s=scenario(t);await s.run();await s.run();await s.run(2)
  assert.equal(s.items.length,1);assert.deepEqual(s.writes(),['crm.item.add','im.message.add','tasks.task.update','crm.activity.add','tasks.task.complete','im.message.add','tasks.task.update','tasks.task.complete'])
  assert.equal(s.chats.chat11.length,1);assert.equal(s.chats.chat12.length,1)
  assert(s.chats.chat11[0].text.includes('Создана карточка'))
  assert(s.chats.chat12[0].text.includes('Открыть карточку'))
  assert.equal(s.activities.length,1)
})
test('existing item from old prototype with URL only',async t=>{
  const s=scenario(t);s.items.push({id:9,categoryId:16,[field(8674)]:'https://example.bitrix24.ru/mail/message/81'})
  assert.equal((await s.run()).item,9);assert.deepEqual(s.writes(),['im.message.add','tasks.task.update','crm.activity.add','tasks.task.complete'])
})
test('ambiguous matches, no overwriting',async t=>{
  const s=scenario(t);s.items=[3,4].map(id=>({id,categoryId:16,xmlId:'mail-b24-81'}))
  await assert.rejects(s.run(),/AMBIGUOUS_ITEM/);assert.deepEqual(s.writes(),[])
})
test('existing link to unrelated correspondence is protected',async t=>{
  const s=scenario(t);s.tasks[0].ufCrmTask.push('T414_5')
  await assert.rejects(s.run(),/OTHER_CORRESPONDENCE/);assert.deepEqual(s.writes(),[])
})
test('one project plus unrelated company on task; only actual email counts',async t=>{
  const s=scenario(t);s.tasks[0].ufCrmTask=['CO_5','T40E_18'];await s.run()
  assert.equal(s.items[0].parentId1038,18);assert.equal(s.items[0].companyId,8)
  assert.deepEqual(s.lookup,['sender@example.org'])
})
test('Bitrix may return lower-case hexadecimal project links',async t=>{
  const s=scenario(t);s.tasks[0].ufCrmTask=['T40e_6'];await s.run()
  assert.equal(s.items[0].parentId1038,6)
})
test('unique contact, ambiguous companies',async t=>{
  const s=scenario(t);s.contacts=[33];s.orgs=[4,5];await s.run()
  assert.deepEqual(s.items[0].contactIds,[33]);assert.equal(s.items[0].companyId,undefined)
})
test('more than one project leaves the single system relation empty',async t=>{
  const s=scenario(t);s.tasks[0].ufCrmTask=['T40E_18','T40E_16'];await s.run()
  assert.equal(s.items[0].parentId1038,undefined)
})
test('repeated letter preserves existing project',async t=>{
  const s=scenario(t);s.tasks[0].ufCrmTask=['T40E_18'];s.tasks[1].ufCrmTask=['T40E_16']
  await s.run();await s.run(2);assert.equal(s.items[0].parentId1038,18)
})
test('lost project relation leaves task open',async t=>{
  const s=scenario(t);s.orgs=[];s.tasks[0].ufCrmTask=['T40E_16']
  const {finish}=await processTask(s.api,s.config,{id:1},s.q,finish=>({finish}))
  s.items[0].parentId1038=0;await assert.rejects(finish(),/PROJECT_VERIFY/)
  assert.equal(s.tasks[0].status,'2')
})
test('unique verified company and contact on same email',async t=>{
  const s=scenario(t);s.contacts=[33];await s.run()
  assert.deepEqual(s.items[0].contactIds,[33]);assert.equal(s.items[0].companyId,8)
  assert.equal(s.items[0].ufCrm10MailContact,undefined);assert.equal(s.items[0][field(6372)],undefined)
})
test('missing, ambiguous and nonexact candidates never create customers',async t=>{
  for(const [contacts,orgs,actual] of [[[],[]],[[3,4],[]],[[3],[4],'other@example.org']]){
    const s=scenario(t);Object.assign(s,{contacts,orgs,actual});await s.run()
    assert.equal(s.items[0].contactIds,undefined);assert.equal(s.items[0].companyId,undefined)
    assert.deepEqual(s.writes(),['crm.item.add','im.message.add','tasks.task.update','crm.activity.add','tasks.task.complete'])
  }
})
test('completed inbound email owned by correspondence only',async t=>{
  const s=scenario(t);await s.run()
  const a=s.activities[0]
  assert.deepEqual([a.TYPE_ID,a.DIRECTION,a.COMPLETED,a.OWNER_TYPE_ID,a.OWNER_ID,a.RESPONSIBLE_ID],[4,1,'Y',1044,100,38])
  assert.equal(a.SUBJECT,s.msg.subject);assert(a.DESCRIPTION.includes(s.msg.body));assert(a.DESCRIPTION.includes('/mail/message/81'))
  assert.deepEqual(a.COMMUNICATIONS,[{TYPE:'EMAIL',VALUE:'sender@example.org'}])
})
test('native CRM email retains other owners and is bound once',async t=>{
  const s=scenario(t);s.msg.bindings.push({type:'crm',entityId:88});await s.run();await s.run(2)
  assert.equal(s.activities.length,0);assert.equal(s.calls.filter(m=>m==='crm.activity.binding.add').length,1)
  assert.deepEqual(s.bindings,[{entityTypeId:4,entityId:8},{entityId:100,entityTypeId:1044}])
})
test('outgoing native email and full binding list are protected',async t=>{
  const s=scenario(t);s.msg.bindings.push({type:'crm',entityId:88});s.direction=2
  await assert.rejects(s.run(),/NOT_INBOUND_ACTIVITY/);s.direction=1
  s.bindings=Array.from({length:100},(_,i)=>({entityTypeId:4,entityId:i+1}))
  await assert.rejects(s.run(),/BINDING_LIMIT/);assert(!s.calls.includes('crm.activity.binding.add'))
})
test('lost activity add response is reconciled without a second write',async t=>{
  const s=scenario(t);s.activityLost=true;await assert.rejects(s.run(),/REST_OFFLINE/)
  await s.run();assert.equal(s.activities.length,1);assert.equal(s.q.activity(81).aid,71)
  s.activities=[];await assert.rejects(s.run(),/ACTIVITY_UNCERTAIN/);assert.equal(s.activities.length,0)
})
test('ambiguous company omitted, attachments reported',async t=>{
  const s=scenario(t);s.orgs=[5,6];s.msg.hasAttachments=true
  assert.equal((await s.run()).status,'LINKED_HAS_ATTACHMENTS');assert.equal(s.items[0].companyId,undefined)
})
test('an accepted CRM add followed by lost reply is reconciled',async t=>{
  const s=scenario(t);s.uncertain=true
  await assert.rejects(s.run(),/REST_OFFLINE/)
  await s.run();assert.equal(s.items.length,1)
  assert.equal(s.calls.filter(m=>m==='crm.item.add').length,1)
})
test('uncertain add without a match is not blindly repeated',async t=>{
  const s=scenario(t);s.before=new Fault('REST_OFFLINE',true)
  await assert.rejects(s.run(),/REST_OFFLINE/);s.before=null
  await assert.rejects(s.run(),/ADD_UNCERTAIN/);assert.equal(s.items.length,0)
})
test('explicit throttling releases reservation',async t=>{
  const s=scenario(t);s.before=new Fault('THROTTLED',true)
  await assert.rejects(s.run(),/THROTTLED/);s.before=null;await s.run()
  assert.equal(s.items.length,1)
})
test('retry after task write failure does not duplicate CRM',async t=>{
  const s=scenario(t);s.linkError=true;await assert.rejects(s.run(),/REST_OFFLINE/)
  s.linkError=false;await s.run();assert.equal(s.items.length,1)
})
test('message uses the card title with safe markup and a fixed destination',async t=>{
  const s=scenario(t);s.msg.subject='[A] [/URL][USER=1]';await s.run()
  assert.equal(s.chats.chat11[0].text,'Создана карточка входящей корреспонденции «[URL=https://example.bitrix24.ru/crm/type/1044/details/100/]［A］ ［/URL］［USER=1］[/URL]».')
  assert.equal(s.tasks[0].status,'5')
})
test('lost chat reply is reconciled, task stays open pending confirmation',async t=>{
  const s=scenario(t);s.noticeLost=true;await assert.rejects(s.run(),/REST_OFFLINE/)
  assert.equal(s.tasks[0].status,'2');await s.run()
  assert.equal(s.tasks[0].status,'5');assert.equal(s.chats.chat11.length,1)
})
test('activity failure keeps task open and retries do not duplicate notices',async t=>{
  const s=scenario(t);s.activityLost=true;await assert.rejects(s.run(),/REST_OFFLINE/)
  assert.equal(s.tasks[0].status,'2');await s.run()
  assert.equal(s.chats.chat11.length,1);assert.equal(s.tasks[0].status,'5')
})
test('chat mismatch or other participants are blocked in pilot',async t=>{
  const s=scenario(t);s.wrong=2;await assert.rejects(s.run(),/CHAT_MISMATCH/)
  s.wrong=null;s.users=2;await assert.rejects(s.run(),/TEST_CHAT_MEMBERS/)
  assert.equal(s.tasks[0].status,'2');assert.equal(s.chats.chat11.length,0)
})
test('control is respected and never accepted by the bridge',async t=>{
  const s=scenario(t);s.control=true;await s.run();assert.equal((await s.run()).status,'AWAITING_CONTROL')
  assert.equal(s.calls.filter(x=>x==='tasks.task.complete').length,1)
})
test('lost completion reply is idempotent',async t=>{
  const s=scenario(t);s.completeLost=true;await assert.rejects(s.run(),/REST_OFFLINE/)
  await s.run();assert.equal(s.calls.filter(x=>x==='tasks.task.complete').length,1)
})
