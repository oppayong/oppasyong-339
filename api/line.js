import { createClient } from '@supabase/supabase-js';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { deflateRawSync, inflateRawSync } from 'node:zlib';

const TZ = 'Asia/Taipei';
const ACTIVITY_SCORES = {
  '約訪': [1, 0], '面談': [2, 0], '談建議書': [3, 0], '簽約': [5, 0], '客戶服務': [1, 0],
  '增員活動': [0, 1], '增員約訪': [0, 2], '增員面談': [0, 4], '其他': [0, 0]
};
const ACTIVITY_TYPES = Object.keys(ACTIVITY_SCORES).sort((a, b) => b.length - a.length);

export const config = { api: { bodyParser: false } };

async function readRawBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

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
function signedAction(payload) {
  const data = deflateRawSync(Buffer.from(JSON.stringify(payload))).toString('base64url');
  return { data, sig: sign(data) };
}
function verifyAction(data, signature) {
  if (!data || !signature) return null;
  const expected = Buffer.from(sign(data));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try { return JSON.parse(inflateRawSync(Buffer.from(data, 'base64url')).toString('utf8')); } catch { return null; }
}
async function lineReply(replyToken, messages) {
  const list = Array.isArray(messages) ? messages : [messages];
  const response = await fetch('https://api.line.me/v2/bot/message/reply', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.LINE_ACCESS_TOKEN}` },
    body: JSON.stringify({ replyToken, messages: list.slice(0, 5) })
  });
  if (!response.ok) console.error('LINE reply failed:', response.status, await response.text());
}
function textMessage(text) { return { type: 'text', text: String(text).slice(0, 5000) }; }
function confirmCard(activity) {
  const action = signedAction({ ...activity, exp: Date.now() + 10 * 60 * 1000 });
  const data = `a=schedule_confirm&d=${action.data}&s=${action.sig}`;
  return {
    type: 'template', altText: `確認建立 ${activity.client_name} 的 339 行程`,
    template: {
      type: 'confirm',
      text: `請確認新增 339 行程：\n${activity.activity_date} ${activity.start_time}\n${activity.activity_type}｜${activity.client_name}\n${activity.duration} 小時${activity.notes ? `\n備註：${activity.notes}` : ''}`.slice(0, 400),
      actions: [
        { type: 'postback', label: '確認建立', data, displayText: '確認建立這筆 339 行程' },
        { type: 'message', label: '取消', text: '取消本次行程建立' }
      ]
    }
  };
}
function parseSchedule(input) {
  let text = input.replace(/^(?:請)?(?:幫我)?(?:新增|建立|安排|排)行程[：:\s]*/i, '').trim();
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
  const chineseTimeMatch = text.match(/(上午|早上|下午|晚上)?\s*(十二|十一|十|一|二|三|四|五|六|七|八|九)點(半)?/);
  if (chineseTimeMatch) {
    const map = { '一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10, '十一': 11, '十二': 12 };
    let hour = map[chineseTimeMatch[2]]; const minute = chineseTimeMatch[3] ? 30 : 0; const period = chineseTimeMatch[1];
    if ((period === '下午' || period === '晚上') && hour < 12) hour += 12;
    if ((period === '上午' || period === '早上') && hour === 12) hour = 0;
    startTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    text = text.replace(chineseTimeMatch[0], ' ');
  } else {
    const timeMatch = text.match(/(上午|早上|下午|晚上)?\s*(\d{1,2})(?::(\d{2})|點半|點)?/);
    if (timeMatch) {
      let hour = Number(timeMatch[2]);
      const minute = timeMatch[3] ? Number(timeMatch[3]) : (timeMatch[0].includes('半') ? 30 : 0);
      const period = timeMatch[1];
      if ((period === '下午' || period === '晚上') && hour < 12) hour += 12;
      if ((period === '上午' || period === '早上') && hour === 12) hour = 0;
      if (hour >= 0 && hour <= 23 && minute <= 59) startTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
      text = text.replace(timeMatch[0], ' ');
    }
  }

  let activityType = ACTIVITY_TYPES.find(type => text.includes(type)) || null;
  if (activityType) text = text.replace(activityType, ' ');
  const noteMatch = text.match(/(?:備註|說明|內容)[：:]\s*(.+)$/);
  const notes = noteMatch ? noteMatch[1].trim() : '';
  if (noteMatch) text = text.slice(0, noteMatch.index);
  const clientName = text.replace(/[，,。.!！?？、；;]+/g, ' ').replace(/(?:請|幫我|安排|新增|建立|排|跟|和|去|拜訪|約)/g, ' ').replace(/\s+/g, ' ').trim();
  return { activity_date: activityDate, start_time: startTime, duration, activity_type: activityType, client_name: clientName, notes };
}
function isScheduleIntent(text) {
  return /新增行程|建立行程|安排行程|幫我排|幫我安排|排一下|\d{1,2}\s*(?:[:點])\s*\d{0,2}|(?:上午|早上|下午|晚上)?\s*(?:十二|十一|十|[一二三四五六七八九])點/.test(text) && /約訪|面談|簽約|建議書|客戶服務|增員|行程|排|安排/.test(text);
}
function missingFields(activity) {
  const missing = [];
  if (!activity.activity_date) missing.push('日期（例如：明天、9/25）');
  if (!activity.start_time) missing.push('時間（例如：14:00、下午3點）');
  if (!activity.client_name) missing.push('客戶或對象姓名');
  if (!activity.activity_type) missing.push(`活動類型（${ACTIVITY_TYPES.join('、')}）`);
  return missing;
}
async function findConflicts(supabase, empId, activity) {
  const lastHour = Number(activity.start_time.slice(0, 2)) + activity.duration - 1;
  const starts = Array.from({ length: activity.duration }, (_, i) => `${String(Number(activity.start_time.slice(0, 2)) + i).padStart(2, '0')}:00`);
  const { data, error } = await supabase.from('team_activities').select('start_time, activity_type, client_name').eq('emp_id', empId).eq('activity_date', activity.activity_date).in('start_time', starts);
  if (error) throw new Error(error.message);
  return { conflict: data?.[0] || null, starts, lastHour };
}
function nextAvailableTimes(occupied, duration) {
  const slots = new Set((occupied || []).map(a => Number(String(a.start_time).slice(0, 2))));
  const result = [];
  for (let hour = 8; hour <= 23 && hour + duration - 1 <= 23; hour++) {
    if (Array.from({ length: duration }, (_, i) => hour + i).every(h => !slots.has(h))) result.push(`${String(hour).padStart(2, '0')}:00`);
    if (result.length === 3) break;
  }
  return result;
}
async function getLinkedUser(supabase, lineUserId) {
  const { data, error } = await supabase.from('team_users').select('emp_id, name, role, is_active').eq('line_user_id', lineUserId).maybeSingle();
  if (error) throw new Error(error.message);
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
    const { data: user } = await supabase.from('team_users').select('emp_id, password, name, role, is_active').eq('emp_id', empId).maybeSingle();
    let reply = '❌ 員編或密碼錯誤。';
    if (user && user.is_active !== false && user.password === password && user.password !== '000000') {
      const { error } = await supabase.from('team_users').update({ line_user_id: lineUserId }).eq('emp_id', empId);
      reply = error ? '綁定失敗，請稍後再試。' : `🎉 綁定成功，${user.name}！之後可在 LINE 查看行程或建立 339 行程。`;
    } else if (user?.password === '000000') reply = '🔒 請先登入網頁版修改預設密碼，再回 LINE 綁定。';
    return lineReply(event.replyToken, textMessage(reply));
  }

  const user = await getLinkedUser(supabase, lineUserId);
  if (!user) return lineReply(event.replyToken, textMessage('此 LINE 尚未綁定有效帳號。請先完成系統帳號綁定。'));

  if (message === '取消本次行程建立' || message === '取消') return lineReply(event.replyToken, textMessage('已取消，沒有新增任何行程。'));
  if (/^(?:今日行程|今天行程|我的行程|看行程)$/.test(message)) {
    const date = taipeiDate();
    const { data, error } = await supabase.from('team_activities').select('start_time, activity_type, client_name, notes').eq('emp_id', user.emp_id).eq('activity_date', date).order('start_time', { ascending: true });
    if (error) throw new Error(error.message);
    const rows = (data || []).filter(a => a.activity_type !== '準增員名單');
    const reply = rows.length ? `📅 ${date}｜${user.name} 的 339 行程\n\n${rows.map(a => `${a.start_time}｜${a.activity_type}｜${a.client_name}${a.notes ? `\n　${a.notes}` : ''}`).join('\n\n')}` : `📅 ${date} 目前沒有已登錄的 339 行程。`;
    return lineReply(event.replyToken, textMessage(reply));
  }

  const progress = message.match(/^更新進度：(.*?) (已增加臨時帳號|確認不增加|需要繼續追蹤)$/);
  if (progress) {
    const [, clientName, status] = progress;
    const { error } = await supabase.from('team_activities').insert({ emp_id: user.emp_id, activity_date: taipeiDate(), start_time: '00:00', activity_type: '增員追蹤', client_name: clientName.trim(), notes: status, sales_score: 0, recruit_score: 0 });
    if (error) throw new Error(error.message);
    return lineReply(event.replyToken, textMessage(status === '需要繼續追蹤' ? `✅ 已記錄「${clientName}」進度，之後仍會提醒追蹤。` : `✅ 已記錄「${clientName}」進度並結案。`));
  }

  if (isScheduleIntent(message)) {
    const activity = parseSchedule(message);
    const missing = missingFields(activity);
    if (missing.length) return lineReply(event.replyToken, textMessage(`資料還不完整，缺少：${missing.join('、')}。請補齊後重新傳送完整內容，例如：明天 14:00 王小明 面談 備註談家庭保障`));
    if (activity.activity_date < taipeiDate()) return lineReply(event.replyToken, textMessage('日期已經過去，請提供今天或之後的日期。'));
    if (Number(activity.start_time.slice(3, 5)) !== 0) return lineReply(event.replyToken, textMessage('目前 339 使用整點時段，請改用 14:00 這類整點時間。'));
    if (Number(activity.start_time.slice(0, 2)) < 8 || Number(activity.start_time.slice(0, 2)) + activity.duration - 1 > 23) return lineReply(event.replyToken, textMessage('目前 339 可安排時段為 08:00–23:00，請調整時間或時數。'));
    const check = await findConflicts(supabase, user.emp_id, activity);
    if (check.conflict) {
      const { data } = await supabase.from('team_activities').select('start_time').eq('emp_id', user.emp_id).eq('activity_date', activity.activity_date);
      const options = nextAvailableTimes(data, activity.duration);
      return lineReply(event.replyToken, textMessage(`這個時段已有「${check.conflict.activity_type}｜${check.conflict.client_name}」。${options.length ? `可選空檔：${options.join('、')}。請回覆「${options[0]}」並附上原行程內容，或重新輸入完整行程。` : '當天沒有符合時數的空檔，請改選日期或時數。'}`));
    }
    return lineReply(event.replyToken, confirmCard({ ...activity, emp_id: user.emp_id }));
  }

  if (/^(?:幫助|功能|選單|你好|嗨)$/.test(message)) {
    return lineReply(event.replyToken, textMessage(`你好，${user.name}！我是 339 行程助理。\n\n• 查看：輸入「今日行程」\n• 新增：明天 14:00 王小明 面談 備註談保障\n• 時數：可加上「2小時」\n• 支援：約訪、面談、談建議書、簽約、客戶服務、增員活動、增員約訪、增員面談\n\n我會先檢查時段並顯示確認卡，確認後才寫入你的 339。`));
  }
  return lineReply(event.replyToken, textMessage('可以輸入「今日行程」查看安排，或直接說「明天 14:00 王小明 面談」建立行程。新增前會先請你確認。'));
}

async function handlePostbackEvent(event, supabase) {
  const params = new URLSearchParams(event.postback?.data || '');
  if (params.get('a') !== 'schedule_confirm') return;
  const payload = verifyAction(params.get('d'), params.get('s'));
  if (!payload || payload.exp < Date.now()) return lineReply(event.replyToken, textMessage('這張確認卡已失效，請重新輸入行程內容。'));
  const user = await getLinkedUser(supabase, event.source?.userId);
  if (!user || user.emp_id !== payload.emp_id) return lineReply(event.replyToken, textMessage('帳號驗證失敗，未建立行程。請重新綁定後再試。'));
  const check = await findConflicts(supabase, user.emp_id, payload);
  if (check.conflict) return lineReply(event.replyToken, textMessage(`剛才確認期間，${payload.start_time} 已被其他行程占用。這筆尚未建立，請重新安排時間。`));
  const [salesScore, recruitScore] = ACTIVITY_SCORES[payload.activity_type] || [0, 0];
  const rows = Array.from({ length: payload.duration }, (_, offset) => ({
    emp_id: user.emp_id, activity_date: payload.activity_date,
    start_time: `${String(Number(payload.start_time.slice(0, 2)) + offset).padStart(2, '0')}:00`,
    activity_type: payload.activity_type, client_name: payload.client_name, notes: payload.notes || '',
    sales_score: salesScore, recruit_score: recruitScore
  }));
  const { error } = await supabase.from('team_activities').insert(rows);
  if (error) throw new Error(error.message);
  return lineReply(event.replyToken, textMessage(`✅ 已建立 ${payload.activity_date} ${payload.start_time} 的「${payload.activity_type}｜${payload.client_name}」${payload.duration > 1 ? `，共 ${payload.duration} 小時` : ''}。\n\n339 已更新；個人行事曆訂閱會在下次同步時讀取此行程。`));
}

export default async function handler(req, res) {
  if (req.method === 'GET') return res.status(200).send('鎔安組 LINE Bot 正常運作中！');
  if (req.method !== 'POST') return res.status(405).send('Method Not Allowed');

  const channelSecret = process.env.LINE_CHANNEL_SECRET;
  if (!channelSecret) return res.status(500).send('LINE_CHANNEL_SECRET is not configured');
  const rawBody = await readRawBody(req);
  if (channelSecret) {
    const signature = req.headers['x-line-signature'];
    if (!rawBody || !signature) return res.status(400).send('Missing LINE signature');
    const expected = createHmac('sha256', channelSecret).update(rawBody).digest('base64');
    const a = Buffer.from(expected); const b = Buffer.from(signature);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return res.status(401).send('Invalid LINE signature');
  }

  let body;
  try { body = JSON.parse(rawBody.toString('utf8')); } catch { return res.status(400).send('Invalid JSON body'); }
  const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY);
  try {
    for (const event of body?.events || []) {
      try {
        if (event.type === 'message' && event.message?.type === 'text') await handleTextEvent(event, supabase);
        else if (event.type === 'postback') await handlePostbackEvent(event, supabase);
      } catch (error) {
        console.error('LINE event failed:', error);
        if (event.replyToken) await lineReply(event.replyToken, textMessage('處理時發生問題，資料沒有確認完成。請稍後重試；若 339 已更新，請先查看今日行程避免重複建立。'));
      }
    }
    return res.status(200).send('OK');
  } catch (error) {
    console.error('LINE webhook failed:', error);
    return res.status(500).send('Server Error');
  }
}

