import {DatabaseSync} from 'node:sqlite'
import {mkdirSync} from 'node:fs'
import {dirname} from 'node:path'
import {reason,check} from './client.mjs'

export function open(file){
  if(file!==':memory:')mkdirSync(dirname(file),{recursive:true,mode:0o700})
  const db=new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout=5000;PRAGMA journal_mode=WAL;PRAGMA synchronous=FULL;')
  db.exec('CREATE TABLE IF NOT EXISTS jobs(id INTEGER PRIMARY KEY,state TEXT NOT NULL,tries INTEGER DEFAULT 0,due INTEGER NOT NULL,note TEXT,item INTEGER,updated INTEGER NOT NULL);'+
    'CREATE INDEX IF NOT EXISTS todo ON jobs(state,due);'+
    'CREATE TABLE IF NOT EXISTS letters(mid INTEGER PRIMARY KEY,task INTEGER NOT NULL,item INTEGER);'+
    'CREATE TABLE IF NOT EXISTS activities(mid INTEGER PRIMARY KEY,item INTEGER NOT NULL,aid INTEGER);'+
    'CREATE TABLE IF NOT EXISTS notices(task INTEGER PRIMARY KEY,item INTEGER NOT NULL,message INTEGER);')
  db.exec('CREATE TABLE IF NOT EXISTS timings(id INTEGER PRIMARY KEY,received INTEGER,created INTEGER,started INTEGER,prepared INTEGER,posted INTEGER)')
  if(!db.prepare('PRAGMA table_info(timings)').all().some(x=>x.name==='sent'))db.exec('ALTER TABLE timings ADD COLUMN sent INTEGER')
  const run=(s,...a)=>db.prepare(s).run(...a)
  const one=(s,...a)=>db.prepare(s).get(...a)
  return {
    add(id,now=Date.now()){const added=run("INSERT OR IGNORE INTO jobs(id,state,due,updated) VALUES(?,'waiting',?,?)",id,now,now).changes
      if(added)run('INSERT OR IGNORE INTO timings(id,received) VALUES(?,?)',id,now)
      return added
    },
    mark(id,field,at=Date.now()){
      check(['created','started','prepared','posted','sent'].includes(field),'TIMING')
      if(Number.isSafeInteger(at))run('UPDATE timings SET '+field+'=? WHERE id=? AND '+field+' IS NULL',at,id)
    },
    timings(){return db.prepare("SELECT t.id,j.state,j.tries,t.received-t.sent AS fromEventTsMs,t.started-t.received AS queueMs,t.posted-t.received AS receiptToAckMs,CASE WHEN j.state='done' THEN j.updated-t.received END AS workMs FROM timings t JOIN jobs j ON t.id=j.id ORDER BY t.received DESC LIMIT 25").all()},
    find(mid){return one('SELECT * FROM letters WHERE mid=?',mid)},
    notice(task){return one('SELECT * FROM notices WHERE task=?',task)},
    holdNotice(task,item){check(run('INSERT OR IGNORE INTO notices(task,item) VALUES(?,?)',task,item).changes,'NOTICE_UNCERTAIN',true)},
    releaseNotice(task){run('DELETE FROM notices WHERE task=? AND message IS NULL',task)},
    savedNotice(task,item,message){
      run('INSERT INTO notices(task,item,message) VALUES(?,?,?) ON CONFLICT(task) DO UPDATE SET message=excluded.message WHERE notices.item=excluded.item AND notices.message IS NULL',task,item,message)
      check(this.notice(task)?.message===message&&this.notice(task)?.item===item,'NOTICE_CONFLICT')
    },
    activity(mid){return one('SELECT * FROM activities WHERE mid=?',mid)},
    holdActivity(mid,item){check(run('INSERT OR IGNORE INTO activities(mid,item) VALUES(?,?)',mid,item).changes,'ACTIVITY_UNCERTAIN',true)},
    releaseActivity(mid){run('DELETE FROM activities WHERE mid=? AND aid IS NULL',mid)},
    savedActivity(mid,item,aid){
      run('INSERT INTO activities(mid,item,aid) VALUES(?,?,?) ON CONFLICT(mid) DO UPDATE SET aid=excluded.aid WHERE activities.item=excluded.item AND (activities.aid IS NULL OR activities.aid=excluded.aid)',mid,item,aid)
      check(this.activity(mid)?.aid===aid&&this.activity(mid)?.item===item,'ACTIVITY_CONFLICT')
    },
    reserve(mid,id){check(run('INSERT OR IGNORE INTO letters(mid,task) VALUES(?,?)',mid,id).changes,'ADD_UNCERTAIN',true)},
    release(mid,id){run('DELETE FROM letters WHERE mid=? AND task=? AND item IS NULL',mid,id)},
    remember(mid,id,item){run('INSERT INTO letters(mid,task,item) VALUES(?,?,?) ON CONFLICT(mid) DO UPDATE SET item=excluded.item WHERE letters.item IS NULL OR letters.item=excluded.item',mid,id,item)
      check(this.find(mid)?.item===item,'CONFLICT')},
    next(exclude=0){return one("SELECT * FROM jobs WHERE state='waiting' AND id<>? ORDER BY due,id LIMIT 1",exclude)},
    done(id,{status,item}){run("UPDATE jobs SET state='done',note=?,item=?,updated=? WHERE id=?",status,item||null,Date.now(),id)},
    error(id,note,retryMs){const now=Date.now()
      run("UPDATE jobs SET state=?,tries=tries+1,due=?,note=?,updated=? WHERE id=?",retryMs?'waiting':'failed',now+(retryMs||0),note,now,id)},
    retry(id){return run("UPDATE jobs SET state='waiting',tries=0,due=?,updated=? WHERE id=? AND state='failed'",Date.now(),Date.now(),id).changes},
    stats(){return db.prepare("SELECT state,note,COUNT(*) AS count FROM jobs GROUP BY state,note").all()},
    recent(){return db.prepare("SELECT id,state,note,item,tries,datetime(updated/1000,'unixepoch') as utc FROM jobs ORDER BY updated DESC LIMIT 15").all()},
    prune(){run("DELETE FROM jobs WHERE state='done' AND updated<?",Date.now()-90*86400000);run('DELETE FROM timings WHERE id NOT IN (SELECT id FROM jobs)')},
    close(){db.close()}
  }
}
// Timer is only armed for a specific queued event. No polling of Bitrix24.
export function worker(queue,processJob,log){
  let busy=false,timer,stopped=false,finished,background,active=0
  const pause=[5000,15000,60000,180000,600000,1800000,3600000,10800000,21600000]
  const settle=async(job,fn)=>{
    try{
      const result=await fn()
      if(result.finish){
        // Keep the row waiting until fully done. A restart can safely replay it.
        await background
        active=job.id
        background=settle(job,result.finish).finally(()=>{active=0;setImmediate(wake)})
        return
      }
      queue.done(job.id,result)
      log({id:job.id,...result})
    }catch(e){
      const ms=e.retry?pause[job.tries]:0
      queue.error(job.id,reason(e),ms)
      log({id:job.id,status:ms?'retry':'failed',code:reason(e),try:job.tries+1})
    }
  }
  const wake=()=>{
    if(busy||stopped)return
    clearTimeout(timer)
    const job=queue.next(active)
    if(!job)return
    if(job.due>Date.now()){timer=setTimeout(wake,Math.min(job.due-Date.now(),2147483647));return}
    busy=true
    queue.mark(job.id,'started')
    finished=settle(job,()=>processJob(job,finish=>({finish}))).finally(()=>{busy=false;setImmediate(wake)})
  }
  return {wake,async stop(){stopped=true;clearTimeout(timer);await finished;await background}}
}
