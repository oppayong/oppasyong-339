import { createHmac, timingSafeEqual, randomUUID } from 'node:crypto';

const TZ = 'Asia/Taipei';
const ACTIVITY_SCORES = {
  '約訪': [1, 0], '面談': [2, 0], '談建議書': [3, 0], '簽約': [5, 0], '客戶服務': [1, 0],
  '增員活動': [0, 1], '增員約訪': [0, 2], '增員面談': [0, 4], '其他': [0, 0]
};
const ACTIVITY_TYPES = Object.keys(ACTIVITY_SCORES).sort((a, b) => b.length - a.length);



function taipeiDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const value = Object.fromEntries(parts.map(p => [p.type, p.value]));
  return `${value.year}-${value.month}-${value.day}`;
}
function addDays(dateText, amount) {
  const [year, month, day] = dateText.split('-').map(Number);
  const d = new Date(Date.UTC(year, month - 1, day + amount));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
function sign(value) {
  const key = process.env.LINE_ACTION_SECRET || process.env.LINE_CHANNEL_SECRET || process.env.LINE_ACCESS_TOKEN;
  return createHmac('sha256', key).update(value).digest('base64url').slice(0, 32);
}

async function sendLine(path, payload) {
  const token = (process.env.LINE_ACCESS_TOKEN || process.env.LINE_CHANNEL_ACCESS_TOKEN || '').trim();
  if (!token) {
    console.error('339 missing LINE_ACCESS_TOKEN');
    return false;
  }
  try {
    const response = await fetch('https://api.line.me/v2/bot/' + path, {
      method: 'POST', signal: AbortSignal.timeout(path === 'chat/markAsRead' ? 2500 : 8000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(payload)
    });
    const info = { status: response.status, requestId: response.headers.get('x-line-request-id') };
    if (!response.ok) {
      const problem = await response.json().catch(() => null);
      console.error('339 ' + path, info, problem?.details?.map?.(d => d.property),
        problem?.message === 'Invalid reply token' ? 'invalid reply token' : 'rejected');
    } else console.info('339 ' + path, info);
    return response.ok;
  } catch (e) {
    console.error('339 ' + path, e.name);
    return false;
  }
}
function lineReply(replyToken, messages) {
  return sendLine('message/reply', { replyToken, messages: [messages].flat().slice(0, 5) });
}

function textMessage(text) { return { type: 'text', text: String(text).slice(0, 5000) }; }

const visits = /拜訪|拜會|走訪|見面|碰面/;
function parseSchedule(input) {
  let text=input.normalize('NFKC').trim().replace(/^(?:請)?(?:幫我)?(?:新增|建立|安排|排)行程[:\s]*/,'');
  const noteMatch=text.match(/(?:備註|說明|內容)\s*:?\s*([\s\S]+)$/);
  const notes=noteMatch?.[1].trim() || '';
  if(noteMatch)text=text.slice(0,noteMatch.index);
  const today = taipeiDate();
  let activityDate = null;
  let match;

  if ((match = text.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})日?/))) {
    activityDate = `${match[1]}-${String(match[2]).padStart(2, '0')}-${String(match[3]).padStart(2, '0')}`;
    text = text.replace(match[0], ' ');
  } else if ((match = text.match(/(?<!\d)(\d{1,2})\s*[\/.月]\s*(\d{1,2})日?/))) {
    const year = Number(today.slice(0, 4));
    activityDate = `${year}-${String(match[1]).padStart(2, '0')}-${String(match[2]).padStart(2, '0')}`;
    if (activityDate < today) activityDate = `${year + 1}-${String(match[1]).padStart(2, '0')}-${String(match[2]).padStart(2, '0')}`;
    text = text.replace(match[0], ' ');
  } else if (/後天/.test(text)) {
    activityDate = addDays(today, 2); text = text.replace('後天', ' ');
  } else if (/明天|明日/.test(text)) {
    activityDate = addDays(today, 1); text = text.replace(/明天|明日/, ' ');
  } else if (/今天|今日/.test(text)) {
    activityDate = today; text = text.replace(/今天|今日/, ' ');
  } else if ((match = text.match(/(?:下週|下星期|本週|這週|週|星期)([一二三四五六日天])/))) {
    const dayIndex = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '日': 7, '天': 7 }[match[1]];
    const [y, m, d] = today.split('-').map(Number);
    const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay() || 7;
    let delta = dayIndex - weekday;
    if (/下週|下星期/.test(match[0]) || delta <= 0) delta += 7;
    activityDate = addDays(today, delta); text = text.replace(match[0], ' ');
  }

  let duration = 1;
  const durationMatch = text.match(/([1-4一二三四兩])\s*(?:小時|hr|hours?)/i);
  if (durationMatch) { const map = { '一': 1, '二': 2, '兩': 2, '三': 3, '四': 4 }; duration = Number(durationMatch[1]) || map[durationMatch[1]]; text = text.replace(durationMatch[0], ' '); }
  let startTime = null;
  const clock=text.match(/(上午|早上|中午|正午|下午|傍晚|晚上)?\s*(?<!\d)(\d{1,2}|十二|十一|十|[一二兩三四五六七八九])(?:[:](\d{2})|[點時](半|\d{1,2}分?)?整?|(?=\s|$)(?<!\D))/);
  if(clock){
    const [,period,value,colon,minute]=clock;
    const numbers={一:1,二:2,兩:2,三:3,四:4,五:5,六:6,七:7,八:8,九:9,十:10,十一:11,十二:12};
    let hour=numbers[value]??Number(value);
    const min=minute==='半'?30:parseInt(colon||minute||'0',10);
    if(/下午|傍晚|晚上/.test(period)&&hour<12)hour+=12;
    if(/中午|正午/.test(period)&&hour>=1&&hour<=2)hour+=12;
    if(/上午|早上|晚上/.test(period)&&hour===12)hour=0;
    if(hour<=23&&min<=59)startTime=String(hour).padStart(2,'0')+':'+String(min).padStart(2,'0');
    text=text.replace(clock[0],' ');
  }
  let activityType=ACTIVITY_TYPES.find(type=>text.includes(type)) || null;
  if(activityType)text=text.replace(activityType,' ');
  if(visits.test(text)){
    activityType ||= '拜訪';
    text=text.replace(visits,' ');
  }
  const clientName=text.replace(/[，,。.!！?？、；;]+/g,' ').trim()
    .replace(/^(?:(?:請|幫我|我|今天|中午|正午|下午|早上|晚上|上午|傍晚|新增|建立|安排|記錄|紀錄|補登|排一下|排|有去|有跟|有和|已經|剛剛|前往|要去|去|跟|與|和|約了|約|要|有(?=\s)|了(?=\s)|會去|會跟|會和)\s*)+/,'')
    .replace(/^了(?=\S{2,})/,'').replace(/\s+(?:有|有去|見了|了|去|要去|要|有去過)$/,'')
    .replace(/\s+/g,' ').trim();
  return { activity_date: activityDate, start_time: startTime, duration, activity_type: activityType, client_name: clientName, notes };
}
const labels={activity_date:'日期',start_time:'時間',client_name:'姓名',activity_type:'活動',duration:'時數',notes:'備註'};
const slots=Array.from({length:16},(_,i)=>String(i+8).padStart(2,'0')+':00');
const expired='這份選單已失效或已完成。輸入「選單」查看目前進度。';
function validDate(s){
  return /^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s))&&addDays(s,0)===s;
}
function cleanName(s){
  return s.replace(/^(?:姓名|客戶姓名|名字|對象)[：:\s]*/,'').trim();
}
async function menu(event,db,user,input=''){
  const reply=m=>lineReply(event.replyToken,typeof m==='string'?textMessage(m):m);
  const line=event.source.userId, emp=String(user.emp_id);
  const owner_key=sign(JSON.stringify([line,emp]));
  const {createClient}=await import('@supabase/supabase-js');
  const store=createClient(process.env.SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()||process.env.SUPABASE_KEY);
  const table=()=>store.from('line339_drafts');
  // Remove expired drafts on menu use without reading other owners' data.
  const cleanup=await table().delete().lt('expires_at',new Date().toISOString());
  if(cleanup.error)console.error('339 menu cleanup',cleanup.error.code);
  const {data:old,error}=await table().select('revision,draft,ready,expires_at').eq('owner_key',owner_key).maybeSingle();
  if(error){
    console.error('339 menu setup',error.code);
    return reply('選單暫時無法讀取，請管理員檢查 339.sql 和伺服器資料庫權限。');
  }
  const active=old&&Date.parse(old.expires_at)>Date.now();
  const [prefix,id,op,arg]=event.postback?.data?.split('|')||[];
  if(event.postback&&(prefix!=='m5'||!active||id!==old.revision))return reply(expired);
  const text=input.trim(), today=taipeiDate();
  if(op==='cancel'||/^(取消|取消本次行程建立|放棄)$/.test(text)){
    if(old){
      const result=await table().delete().eq('owner_key',owner_key).eq('revision',old.revision).select('revision');
      if(result.error)throw result.error;
      if(!result.data.length)return reply(expired);
    }
    return reply('已退出選單，既有行程保留。');
  }
  let d=active?old.draft:{};
  let hint='';
  const start=/^(新增|新增行程|建立行程|重新開始|重來)$/.test(text);
  if(start)d={};
  else if(op==='save'||text==='確認建立'){
    if(!active||!old.ready)return reply(expired);
    const result=await store.rpc('commit_line339',{p_key:owner_key,p_revision:old.revision,p_line:line,p_emp:emp});
    if(result.error)throw result.error;
    if(result.data==='ok')return reply('✅ 已登錄 339\n'+summary(d)+'\n共 '+((d.sales_score+d.recruit_score)*d.duration)+' 分');
    if(result.data!=='busy')return reply(expired);
    delete d.start_time;
    hint='確認時已有其他行程，請改選時間。';
  }else if(op==='edit'&&Object.hasOwn(labels,arg)){
    delete d[arg];
    if(arg==='notes')d.askNotes=true;
  }else if(op==='timePage')d.page=Number(arg);
  else if(op==='date')d.activity_date=arg||event.postback.params?.date;
  else if(op==='hour')d.start_time=arg;
  else if(op==='kind')d.activity_type=arg;
  else if(op==='hours')d.duration=Number(arg);
  else if(op==='skip'){d.notes='';delete d.askNotes;}
  else if(!event.postback&&!/^(選單|繼續|新增339|339|幫助|功能|你好|嗨)$/.test(text)){
    if(d.askNotes||/^備註/.test(text)){
      d.notes=text==='略過'?'':text.replace(/^備註[：:\s]*/,'');
      delete d.askNotes;
    }else if(/^姓名|^客戶姓名|^名字|^對象/.test(text))d.client_name=cleanName(text);
    else if(/^[1-4]([個]?小時)?$/.test(text)&&d.start_time)d.duration=Number(text[0]);
    else if(/^\d{1,2}月\d{1,2}日?$/.test(text))d.activity_date=parseSchedule(text).activity_date;
    else if(ACTIVITY_TYPES.includes(text))d.activity_type=text;
    else if(visits.test(text)&&text.length===2)d.activity_type='拜訪';
    else if(/^(?:取消|沒有|不要|查詢|刪除|修改行程)/.test(text))return reply('若要放棄草稿請輸入「取消」。已登錄的行程請到 339 修改。');
    else {
      if (/\d{2,}小時|[05-9五六七八九十]小時/.test(text))return reply('時數限 1 至 4 小時。請輸入「選單」繼續。');
      const parsed=parseSchedule(/^(?:[89]|1\d|2[0-3])$/.test(text)?text+':00':text);
      if(parsed.activity_date)d.activity_date=parsed.activity_date;
      if(parsed.start_time)d.start_time=parsed.start_time;
      if(parsed.activity_type)d.activity_type=parsed.activity_type;
      if(/小時|hours?|hr/i.test(text))d.duration=parsed.duration;
      if(parsed.notes)d.notes=parsed.notes;
      const plain=!parsed.activity_date&&!parsed.start_time&&!parsed.activity_type&&!/小時|hr|hours?/i.test(text);
      const name=plain?text:parsed.client_name;
      if(name&&!/^(上午|下午|中午|晚上|早上|傍晚|正午|行程|新增|請|今天|要|有)$/.test(name)&&(!plain||!d.client_name)&&!/[?？]/.test(name))d.client_name=name;
    }
  }
  if(d.notes?.length>300){delete d.notes;d.askNotes=true;hint='請將備註縮短到 300 字內。';}
  if(d.activity_date&&!validDate(d.activity_date)){delete d.activity_date;hint='日期無效。';}
  if(d.start_time&&!slots.includes(d.start_time)){delete d.start_time;hint='339 只接受 08:00 至 23:00 整點。';}
  if(d.client_name?.length>60){delete d.client_name;hint='請輸入 60 字內的姓名。';}
  if(d.duration&&![1,2,3,4].includes(d.duration))delete d.duration;
  if(d.activity_type!=='拜訪'&&!ACTIVITY_TYPES.includes(d.activity_type))delete d.activity_type;
  const revision=randomUUID(),items=[];
  function button(label,action,arg=''){
    const data=['m5',revision,action,arg].join('|');
    items.push({type:'action',action:action==='date'&&!arg?
      {type:'datetimepicker',label,data,mode:'date',initial:today}:
      {type:'postback',label,data,displayText:label}});
  }
  let question,ready=false;
  if(d.activity_date&&d.start_time){
    const {data,error}=await db.from('team_activities').select('start_time,activity_type').eq('emp_id',user.emp_id).eq('activity_date',d.activity_date);
    if(error)throw error;
    const taken=new Set(data.filter(a=>!['準增員名單','增員追蹤'].includes(a.activity_type)).map(a=>String(a.start_time).slice(0,5)));
    const i=slots.indexOf(d.start_time);
    if(Array.from({length:d.duration||1},(_,j)=>slots[i+j]).some(t=>!t||taken.has(t))){
      delete d.start_time;
      hint='時段已占用或超出當天，請改選時間或日期。';
    }
  }
  if(!d.activity_date){
    question='哪一天？也可以直接輸入日期。';
    ['今天','明天','後天'].forEach((v,i)=>button(v,'date',addDays(today,i)));
    button('其他日期','date');
  }else if(!d.start_time){
    question='幾點開始？可選整點或輸入「下午三點」。';
    const offset=d.page===1?8:0;
    slots.slice(offset,offset+8).forEach(t=>button(t,'hour',t));
    button(offset?'08–15 點':'16–23 點','timePage',offset?0:1);
    button('改日期','edit','activity_date');
  }else if(!d.client_name){
    question='請直接輸入對象姓名。';
  }else if(!d.activity_type||d.activity_type==='拜訪'){
    question=d.activity_type==='拜訪'?'這次拜訪要記在哪一類？':'請選活動類型。';
    Object.keys(ACTIVITY_SCORES).forEach(t=>button(t,'kind',t));
  }else if(!d.duration){
    question='這次共幾小時？';
    for(let i=1;i<=4;i++)button(i+' 小時','hours',i);
  }else if(d.askNotes){
    question='請輸入備註。';
    button('略過','skip');
  }else{
    ready=true;
    [d.sales_score,d.recruit_score]=ACTIVITY_SCORES[d.activity_type];
    question='銷售 '+d.sales_score*d.duration+' 分｜增員 '+d.recruit_score*d.duration+' 分\n確認後才登錄 339。';
    button('確認建立','save');
    for(const [k,v] of Object.entries(labels))button(k==='notes'?'填寫備註':'改'+v,'edit',k);
  }
  button('取消','cancel');
  const row={owner_key,revision,draft:d,ready,expires_at:new Date(Date.now()+1800000).toISOString()};
  const saved=await (old?table().update(row).eq('owner_key',owner_key).eq('revision',old.revision):table().insert(row)).select('revision');
  if(saved.error&&saved.error.code!=='23505')throw saved.error;
  if(!saved.data?.length)return reply(expired);
  return reply({...textMessage(['📅 339 行程草稿 · 30 分鐘有效',summary(d),hint,question].filter(Boolean).join('\n')),quickReply:{items}});
}
function summary(d){
  return [d.activity_date,d.start_time,d.client_name,d.activity_type,d.duration&&d.duration+' 小時',d.notes&&'\n備註：'+d.notes].filter(Boolean).join(' ');
}


async function getLinkedUser(supabase, lineUserId) {
  const { data, error } = await supabase.from('team_users').select('emp_id, name, role, is_active').eq('line_user_id', lineUserId).maybeSingle();
  if (error) throw error;
  if (!data || data.is_active === false) return null;
  return data;
}
async function handleTextEvent(event, supabase) {
  const message = event.message.text.trim();
  const lineUserId = event.source?.userId;
  if (!lineUserId) return lineReply(event.replyToken, textMessage('無法辨識 LINE 使用者，請改用一對一聊天室操作。'));

  if (message.startsWith('綁定')) {
    const parts = message.split(/\s+/);
    if (parts.length < 3) return lineReply(event.replyToken, textMessage('綁定格式：綁定 員編 密碼。建議完成綁定後刪除這則訊息。'));
    const [, empId, password] = parts;
    const { data: user, error: lookupError } = await supabase.from('team_users').select('emp_id, password, name, role, is_active').eq('emp_id', empId).maybeSingle();
    if (lookupError) throw lookupError;
    let reply = '❌ 員編或密碼錯誤。';
    if (user && user.is_active !== false && user.password === password && user.password !== '000000') {
      const { error } = await supabase.from('team_users').update({ line_user_id: lineUserId }).eq('emp_id', empId);
      reply = error ? '綁定失敗，請稍後再試。' : `🎉 綁定成功，${user.name}！輸入「新增」開始，或直接傳姓名。`;
    } else if (user?.password === '000000') reply = '🔒 請先登入網頁版修改預設密碼，再回 LINE 綁定。';
    return lineReply(event.replyToken, textMessage(reply));
  }

  const user = await getLinkedUser(supabase, lineUserId);
  if (!user) return lineReply(event.replyToken, textMessage('此 LINE 尚未綁定有效帳號。請先完成系統帳號綁定。'));


  if (/^(?:今日行程|今天行程|我的行程|看行程)$/.test(message)) {
    const date = taipeiDate();
    const { data, error } = await supabase.from('team_activities').select('start_time, activity_type, client_name, notes').eq('emp_id', user.emp_id).eq('activity_date', date).order('start_time', { ascending: true });
    if (error) throw error;
    const rows = (data || []).filter(a => a.activity_type !== '準增員名單');
    const reply = rows.length ? `📅 ${date}｜${user.name} 的 339 行程\n\n${rows.map(a => `${a.start_time}｜${a.activity_type}｜${a.client_name}${a.notes ? `\n　${a.notes}` : ''}`).join('\n\n')}` : `📅 ${date} 目前沒有已登錄的 339 行程。`;
    return lineReply(event.replyToken, textMessage(reply));
  }

  const progress = message.match(/^更新進度：(.*?) (已增加臨時帳號|確認不增加|需要繼續追蹤)$/);
  if (progress) {
    const [, clientName, status] = progress;
    const { error } = await supabase.from('team_activities').insert({ emp_id: user.emp_id, activity_date: taipeiDate(), start_time: '00:00', activity_type: '增員追蹤', client_name: clientName.trim(), notes: status, sales_score: 0, recruit_score: 0 });
    if (error) throw error;
    return lineReply(event.replyToken, textMessage(status === '需要繼續追蹤' ? `✅ 已記錄「${clientName}」進度，之後仍會提醒追蹤。` : `✅ 已記錄「${clientName}」進度並結案。`));
  }

  return menu(event,supabase,user,message);
}
async function handlePostbackEvent(event,db){
  const user=await getLinkedUser(db,event.source.userId);
  if(!user)return lineReply(event.replyToken,textMessage('請先綁定有效帳號。'));
  return menu(event,db,user);
}

async function processEvent(event) {
  const { type, message, replyToken, source } = event;
  console.info('339 event', type, message?.type, event.mode, source?.type, Boolean(replyToken));
  if (event.mode === 'standby' || source?.type !== 'user' || !replyToken) return;
  if (type !== 'message' && type !== 'postback') return;
  const read = type === 'message' && message?.markAsReadToken
    ? sendLine('chat/markAsRead', { markAsReadToken: message.markAsReadToken }) : null;
  try {
    if (type === 'message' && message?.type !== 'text') {
      return await lineReply(replyToken, textMessage('目前支援文字訊息，請輸入「今日行程」或「幫助」。'));
    }
    if (type === 'message' && /^(測試|連線測試|ping)$/i.test(message.text.trim())) {
      return await lineReply(replyToken, textMessage('339 已收到訊息，LINE 收發正常。輸入「今日行程」可檢查帳號綁定。'));
    }
    const { createClient } = await import('@supabase/supabase-js');
    const db = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
    if (type === 'message') return await handleTextEvent(event, db);
    return await handlePostbackEvent(event, db);
  } catch (e) {
    console.error('339 processing failed', e.name, e.code);
    return await lineReply(replyToken, textMessage('339 暫時無法完成操作。請先查詢紀錄，再決定是否重試。'));
  } finally {
    await read;
  }
}

export function GET() {
  return new Response('339 LINE v5 | POST required for delivery', { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request) {
  let stage = 'config';
  console.info('339 v5 POST');
  try {
    const reject = (status, stage) => {
      console.error('339 webhook', status, stage);
      return new Response('Webhook rejected', { status });
    };
    const secret = process.env.LINE_CHANNEL_SECRET?.trim();
    if (!secret) return reject(503, 'missing channel secret');
    stage = 'read body';
    const raw = Buffer.from(await request.arrayBuffer());
    stage = 'signature';
    const signature = Buffer.from(request.headers.get('x-line-signature') || '');
    const expected = Buffer.from(createHmac('sha256', secret).update(raw).digest('base64'));
    if (signature.length !== expected.length || !timingSafeEqual(signature, expected))
      return reject(401, 'signature mismatch');
    let body;
    try { body = JSON.parse(raw.toString('utf8')); }
    catch { return reject(400, 'invalid JSON'); }
    if (!Array.isArray(body?.events)) return reject(400, 'missing events');
    if (body.events.length === 0) {
      console.info('339 v5 verify OK');
      return new Response('OK', { status: 200 });
    }
    stage = 'events';
    console.info('339 verified events', body.events.length);
    // Acknowledge receipt separately from delivery. Replaying a committed write can duplicate it.
    for (const event of body.events) await processEvent(event);
    return new Response('OK');
  } catch (error) {
    console.error('339 v5 failed', stage, error.name, error.code);
    return new Response('Webhook failed', { status: 500 });
  }
}
