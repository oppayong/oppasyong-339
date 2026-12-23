import {client,pages,real,today} from '../lib/core.js';
export default async function handler(req,res){
 if(req.method!=='GET'||!process.env.CRON_SECRET||req.headers.authorization!=='Bearer '+process.env.CRON_SECRET)return res.status(403).end();
 try{
 const db=client(), date=today(), since=new Date(Date.parse(date)-29*86400000).toISOString().slice(0,10);
 const users=await pages(()=>db.from('team_users').select('emp_id,name,line_user_id,is_active').order('emp_id'));
 const recentActivities=await pages(()=>db.from('team_activities').select('*').gte('activity_date',since).lte('activity_date',date).order('activity_date').order('start_time').order('id'));
 const todayActivities=recentActivities.filter(a=>a.activity_date===date&&real(a));
 const LINE_ACCESS_TOKEN=process.env.LINE_ACCESS_TOKEN;
 let failed=0;
 
  let pushCount = 0;

    for (const user of users) {
      if (!user.line_user_id||user.is_active===false||users.filter(u=>u.line_user_id===user.line_user_id).length!==1) continue;

      let lineMessages = [];

      // ================= A. 🌅 今日行程晨報 =================
      const userTodayActs = (todayActivities || []).filter(a => a.emp_id === user.emp_id);
      if (userTodayActs.length > 0) {
        let scheduleText = `🌅 【今日行程晨報】\n\n${user.name} 早安！\n這是您今天的 339 戰情行程：\n`;
        userTodayActs.forEach(act => {
          scheduleText += `\n⏰ ${act.start_time}\n📌 ${act.activity_type} - ${act.client_name}`;
          if (act.notes) scheduleText += `\n📝 ${act.notes}`;
          scheduleText += `\n`;
        });
        scheduleText += `\n祝您今天拜訪順利、業績長紅！🔥`;
        lineMessages.push({ type: 'text', text: scheduleText });
      }

      // ================= B. 🎯 30 天自動漏斗追蹤 =================
      const userActs = (recentActivities || []).filter(a => a.emp_id === user.emp_id);
      
      const clientsWithProposal = new Set();
      const clientsSigned = new Set();
      const clientsWithRecruit = new Set();
      const clientsRecruitTerminal = new Set(); 

      userActs.forEach(a => {
        if (a.activity_type === '談建議書'){clientsWithProposal.add(a.client_name);clientsSigned.delete(a.client_name);}
        if (a.activity_type === '簽約') clientsSigned.add(a.client_name);
        if (a.activity_type === '增員面談'){clientsWithRecruit.add(a.client_name);clientsRecruitTerminal.delete(a.client_name);}
        if (a.activity_type === '增員追蹤' && ['已增加臨時帳號', '確認不增加'].includes(a.notes)) {
          clientsRecruitTerminal.add(a.client_name);
        }
      });

      // 1. 銷售追蹤
      const salesReminders = [...clientsWithProposal].filter(c => !clientsSigned.has(c));
      salesReminders.forEach(clientName => {
         lineMessages.push({
            type: 'text',
            text: `📊 【銷售追蹤提醒】\n\n客戶「${clientName}」\n您近期曾與其談過建議書，系統目前尚未偵測到簽約紀錄。\n\n請記得持續促成喔！💪`
         });
      });

      // 2. 增員追蹤
      const recruitReminders = [...clientsWithRecruit].filter(c => !clientsRecruitTerminal.has(c));
      recruitReminders.forEach(clientName => {
         lineMessages.push({
            type: "template",
            altText: `增員追蹤提醒：關於 ${clientName}`,
            template: {
              type: "buttons",
              title: "🤝 增員追蹤提醒",
              text: `關於「${clientName}」的增員面談，請問目前最新進度為何？`,
              actions: [
                { type: "message", label: "✅ 已增加臨時帳號", text: `更新進度：${clientName} 已增加臨時帳號` },
                { type: "message", label: "❌ 確認不增加", text: `更新進度：${clientName} 確認不增加` },
                { type: "message", label: "🔄 繼續追蹤", text: `更新進度：${clientName} 需要繼續追蹤` }
              ]
            }
         });
      });

      if (lineMessages.length > 0) {
        let sent=true;
        for (let i = 0; i < lineMessages.length; i += 5) {
          const chunk = lineMessages.slice(i, i + 5);
          const response=await fetch('https://api.line.me/v2/bot/message/push', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${LINE_ACCESS_TOKEN}` },
            body: JSON.stringify({ to: user.line_user_id, messages: chunk })
          });
          if(!response.ok){sent=false;console.error('LINE push',response.status)}
        }
        if(sent)pushCount++;else failed++;
      }
    }

    res.status(failed?502:200).json({pushCount,failed});
  } catch (error) {
    console.error(error);
    res.status(500).send('Cron Job 執行失敗');
  }
}