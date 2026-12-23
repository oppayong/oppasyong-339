import {client,token,digest,get,hash,check,pages} from '../lib/core.js';
import CryptoJS from 'crypto-js';
import {randomUUID} from 'node:crypto';
const until=ms=>new Date(Date.now()+ms).toISOString();
const admin=u=>u.role==='admin'&&String(u.emp_id)===(process.env.ADMIN_EMP_ID||'200106583');
const publicUser=u=>({name:u.name,emp_id:u.emp_id,is_active:u.is_active,role:admin(u)?'admin':'agent'});
function publicTree(n){return {id:n.id,name:n.name,status:n.status,children:(n.children||[]).map(publicTree)}}
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 const fail=(error='無權限',code=403)=>res.status(code).json({error});
 const ok=(v={ok:true})=>res.status(200).json(v);
 if(req.method!=='POST'||!req.headers['content-type']?.includes('application/json'))return fail('請使用 JSON',405);
 const {action,credentials:c={},payload:p={}}=req.body||{};
 try{
 const db=client(),users=()=>db.from('team_users'),acts=()=>db.from('team_activities'),customers=()=>db.from('team_customers');
 const login=action==='login';
 if(!login&&!/^[a-f0-9]{64}$/.test(c.session||''))return fail('請重新登入',401);
 const u=await get(users().select('*').eq(login?'emp_id':'session_digest',login?String(c.empId):digest(c.session)).maybeSingle());
 if(!u||u.is_active===false)return fail('帳號或密碼錯誤，或帳號停權',401);
 const me=u.emp_id,root=admin(u),own=data=>get(users().update(data).eq('emp_id',me).select('emp_id').single());
 if(login){
   if(!await check(c.password,u.password))return fail('帳號或密碼錯誤',401);
   const session=token();
   await get(users().update({password:await hash(c.password),session_digest:digest(session),session_until:until(43200000)}).eq('emp_id',me).eq('password',u.password).select('emp_id').single());
   return ok({...publicUser(u),session});
 }
 if(!(Date.parse(u.session_until)>Date.now()))return fail('請重新登入',401);
 const owner=root&&p.viewingEmpId?p.viewingEmpId:me;
 const ops=async(op,d,emp=owner)=>{
   if(emp==='ALL')return fail('請先選擇一位負責人');
   const status=await get(db.rpc('ops339',{op,emp:String(emp),d}));
   return status==='ok'?ok():fail(status==='busy'?'時段已被占用，未覆寫任何行程':'紀錄已變動、時數超出或無權限',409);
 };
 switch(action){
 case 'logout':await own({session_digest:null});return ok();
 case 'update_password':
   if(typeof p.newPassword!=='string'||p.newPassword.length<8||p.newPassword.length>128)return fail('新密碼需 8–128 字',400);
   await own({password:await hash(p.newPassword),bind_digest:null});return ok();
 case 'link_code':{
   if(await check('000000',u.password))return fail('請先修改預設密碼');
   const code=token().slice(0,16);
   await own({bind_digest:digest(code),bind_until:until(300000)});return ok({code});
 }
 case 'unlink':await own({line_user_id:null,bind_digest:null});return ok();
 case 'calendar':{
   const key=token();await own({calendar_digest:digest(key)});return ok({key});
 }
 case 'revoke_calendar':await own({calendar_digest:null});return ok();
 case 'load_activities':return ok((await pages(()=>{
    let q=acts().select('*').order('id');
    return owner==='ALL'&&root?q:q.eq('emp_id',owner)
 })).map(a=>({...a,start_time:String(a.start_time).slice(0,5)})));
 case 'save_activity':{
    const a=p.activityPayload;
    if(!a||a.activity_type==='增員追蹤')return fail();
    return await ops('save',{id:a.id,client_name:String(a.client_name||'').trim(),notes:a.notes||'',activity_type:a.activity_type,activity_date:a.activity_date,start_time:a.start_time,duration:a.duration||1},root?a.emp_id:me);
 }
 case 'delete_activity':await get(acts().delete().eq('emp_id',owner).eq('id',p.id).select('id').single());return ok();
 case 'load_crm':{
    const scoped=q=>root&&owner==='ALL'?q:q.eq('emp_id',owner);
    const [list,logs]=await Promise.all([
      pages(()=>scoped(customers().select('id,emp_id,name,phone,status,level,last_contact_date,next_contact_date').order('id'))),
      pages(()=>scoped(db.from('team_contacts').select('id,emp_id,customer_id,contact_date,contact_type,result,note,next_contact_date').order('contact_date',{ascending:false}).order('created_at',{ascending:false}).order('id')))
    ]);
    const byId=new Map(list.map(c=>[c.id,{...c,contacts:[]}]));
    for(const entry of logs){
      const c=byId.get(entry.customer_id);
      if(c&&c.emp_id===entry.emp_id)c.contacts.push(entry);
    }
    return ok([...byId.values()]);
 }
 case 'customer':{
   if(owner==='ALL'||!p.name?.trim())return fail('請選擇負責人並填姓名');
   const data={name:p.name.trim(),phone:p.phone?.trim()||'',status:p.status,level:p.level,next_contact_date:p.next_contact_date||null};
   const q=p.id?customers().update(data).eq('emp_id',owner).eq('id',p.id):
      customers().insert({...data,id:randomUUID(),emp_id:owner,level:data.level||'C級客戶',status:data.status||'潛在客戶',tags:[],notes:'',source:'手動建立',created_at:new Date().toISOString()});
   return ok(await get(q.select('*').single()));
 }
 case 'contact':if(!p.result?.trim()||!p.contact_type?.trim())return fail('請填寫方式和結果');return await ops('contact',{id:p.id,note:p.note?.trim()||'',phone:p.phone?.trim(),next_date:p.next_contact_date||null,contact_type:p.contact_type,result:p.result.trim()});
 case 'load_org':{
    const row=await get(db.from('activities').select('notes').eq('client_name','APP_VAULT_V1').limit(1).maybeSingle());
    if(!row)return ok(null);
    const tree=JSON.parse(CryptoJS.AES.decrypt(row.notes,'123456').toString(CryptoJS.enc.Utf8)).orgTree;
    return ok({orgTree:root?tree:publicTree(tree)});
 }
 }
 if(!root)return fail();
 if(action==='save_org'){
    const notes=CryptoJS.AES.encrypt(JSON.stringify({orgTree:p.orgTree}),'123456').toString();
    const changed=await get(db.from('activities').update({notes}).eq('client_name','APP_VAULT_V1').select('client_name'));
    if(!changed.length)await get(db.from('activities').insert({activity_date:'2099-12-31',start_time:'00:00',activity_type:'VAULT',client_name:'APP_VAULT_V1',notes}));
    return ok();
 }
 if(action==='get_team')return ok((await pages(()=>users().select('emp_id,name,is_active,role').order('emp_id'))).map(publicUser));
 if(action==='create_user'){
   if(!p.empId||p.empId==='ALL'||!p.name||typeof p.password!=='string'||p.password.length<8||p.password.length>128)return fail('請填寫資料並使用 8–128 字元的專屬初始密碼');
   await get(users().insert({emp_id:p.empId,name:p.name,password:await hash(p.password),role:'agent',is_active:true}));return ok();
 }
 if(action==='delete_user')return await ops('remove',{},p.empId);
 if(action==='update_user'){
    const value=p.updateData;
    const data={session_digest:null,calendar_digest:null,bind_digest:null};
    if(typeof value.is_active==='boolean')data.is_active=value.is_active;
    else if(typeof value.password==='string'&&value.password.trim().length>=8&&value.password.length<=128){data.password=await hash(value.password.trim());data.line_user_id=null}
    else return fail();
    await get(users().update(data).eq('emp_id',p.empId).neq('role','admin').select('emp_id').single());return ok();
 }
 return fail();
 }catch(e){if(e.code==='P3390')return fail('仍有客戶或定聯資料，請先停權並安排交接。',409);console.error('339 db',e.code);return fail('資料庫操作未完成，請重新整理並確認權限',500)}
}
