import {client,digest,get,pages,real} from '../lib/core.js';
const escape=v=>String(v).replace(/\\/g,'\\\\').replace(/[\r\n]+/g,'\\n').replace(/[,;]/g,'\\$&');
const stamp=d=>d.toISOString().replace(/[-:]/g,'').split('.')[0]+'Z';
export default async function handler(req,res){
 res.setHeader('Cache-Control','private, no-store');
 try{
 const key=req.query.token;
 if(typeof key!=='string'||!/^[a-f0-9]{64}$/.test(key))return res.status(401).end();
 const db=client();
 const user=await get(db.from('team_users').select('emp_id,is_active').eq('calendar_digest',digest(key)).maybeSingle());
 if(!user||user.is_active===false)return res.status(403).end();
 const rows=await pages(()=>db.from('team_activities').select('id,start_time,activity_date,activity_type,client_name').eq('emp_id',user.emp_id).order('id'));
 const lines=['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//339//TW','X-WR-CALNAME:339 戰情室'];
 for(const a of rows.filter(real)){
   const start=new Date(a.activity_date+'T'+a.start_time.slice(0,5)+':00+08:00');
   const prefix=a.activity_type.startsWith('增員')?'🟢 增員':a.activity_type==='其他'?'🟠 其他':'🔵 銷售';
   lines.push('BEGIN:VEVENT','UID:'+a.id+'@rongan','DTSTAMP:'+stamp(new Date()),'DTSTART:'+stamp(start),'DTEND:'+stamp(new Date(+start+3600000)),'SUMMARY:'+prefix+' '+escape(a.activity_type)+' - '+escape(a.client_name),'END:VEVENT');
 }
 lines.push('END:VCALENDAR');
 res.setHeader('Content-Type','text/calendar; charset=utf-8');
 return res.status(200).send(lines.join('\r\n')+'\r\n');
 }catch{return res.status(503).end()}
}
