import {createClient} from '@supabase/supabase-js';
import {randomBytes,createHash,scrypt,timingSafeEqual} from 'node:crypto';
import {promisify} from 'node:util';
export const client=()=>createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()||process.env.SUPABASE_KEY,{auth:{persistSession:false}});
export const digest=x=>createHash('sha256').update(x).digest('hex');
export const token=()=>randomBytes(32).toString('hex');
export async function get(q){const {data,error}=await q;if(error)throw error;return data}
export async function pages(query){
 const rows=[];
 for(;;){const part=await get(query().range(rows.length,rows.length+499));if(!part.length)return rows;rows.push(...part)}
}
export const hash=async(p,salt=token())=>'s1:'+salt+':'+(await promisify(scrypt)(p,salt,64)).toString('hex');
export async function check(p,stored){
 if(!stored||!p||typeof p!=='string'||p.length>256)return false;
 if(!stored.startsWith('s1:'))return stored===p;
 const a=Buffer.from(await hash(p,stored.split(':')[1])),b=Buffer.from(stored);
 return a.length===b.length&&timingSafeEqual(a,b)
}
export const real=a=>!['準增員名單','增員追蹤'].includes(a.activity_type);
export const today=()=>new Date(Date.now()+28800000).toISOString().slice(0,10);
