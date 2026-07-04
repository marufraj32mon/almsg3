
/* ═══════════════════════════════════════════════════════
   ALZEENA INBOX v4 — Webhook Real-time + Safe polling + Direct image + Code Quick Reply
   ═══════════════════════════════════════════════════════ */
const API='https://graph.facebook.com/v19.0';
const GEMINI_URL='https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent';
const TK_KEY='alzeena_inbox_tk', GEM_KEY='alzeena_inbox_gem';
const MODE_KEY='alzeena_inbox_mode', PERSONA_KEY='alzeena_inbox_persona', AUTOS_KEY='alzeena_inbox_autos';
const TPL_KEY='alzeena_inbox_tpl', THEME_KEY='alzeena_inbox_theme', LAST_PAGE_KEY='alzeena_inbox_lastpage';
const CUST_KEY='alzeena_inbox_customers'; // tags + notes per customer

let token=localStorage.getItem(TK_KEY)||'';
let tokenMode=localStorage.getItem(MODE_KEY)||'user';
let geminiKey=localStorage.getItem(GEM_KEY)||'';
let aiPersona=localStorage.getItem(PERSONA_KEY)||'তুমি Alzeena-র friendly customer support AI। বাংলায় short, helpful reply দাও। 1-2 sentence। নিশ্চিত না হলে বলো human agent-এ পাঠাচ্ছি।';
let aiAutoDraft=localStorage.getItem(AUTOS_KEY)!=='false';
let pages=[],conversations=[],activePageId='all',activeFilter='all',activeConvId=null,searchQuery='';
let replyContext={}; // convId_pageId -> {messageId,text,senderName}
let listPollTimer=null,threadPollTimer=null,isRefreshing=false;
let realtimeConnected=false,realtimeSource=null,unknownConvRefreshTimer=null;
let pendingImageUrl=null;

/* ── IndexedDB for message persistence ── */
let db=null;
function initDB(){
  return new Promise((res,rej)=>{
    const r=indexedDB.open('alzeena_inbox',1);
    r.onupgradeneeded=()=>{
      const d=r.result;
      if(!d.objectStoreNames.contains('messages')){
        const s=d.createObjectStore('messages',{keyPath:['convId','pageId']});
        s.createIndex('byPage','pageId',{unique:false});
      }
      if(!d.objectStoreNames.contains('lastUpdate')){
        d.createObjectStore('lastUpdate',{keyPath:'convId'});
      }
    };
    r.onsuccess=()=>{db=r.result;res(db);};
    r.onerror=()=>rej(r.error);
  });
}
function dbSaveMessages(convId,pageId,messages,updatedTime){
  if(!db)return;
  const tx=db.transaction(['messages'],'readwrite');
  tx.objectStore('messages').put({convId,pageId,messages,updatedTime,savedAt:Date.now()});
  return tx.complete;
}
function dbGetMessages(convId,pageId){
  return new Promise((res)=>{
    if(!db)return res(null);
    const tx=db.transaction(['messages'],'readonly');
    const r=tx.objectStore('messages').get([convId,pageId]);
    r.onsuccess=()=>res(r.result);
    r.onerror=()=>res(null);
  });
}
function dbGetAllByPage(pageId){
  return new Promise((res)=>{
    if(!db)return res([]);
    const tx=db.transaction(['messages'],'readonly');
    const idx=tx.objectStore('messages').index('byPage');
    const r=idx.getAll(pageId);
    r.onsuccess=()=>res(r.result||[]);
    r.onerror=()=>res([]);
  });
}

/* ── Customers (tags + notes) ── */
function getCustomers(){
  try{return JSON.parse(localStorage.getItem(CUST_KEY)||'{}');}catch{return{};}
}
function saveCustomers(c){localStorage.setItem(CUST_KEY,JSON.stringify(c));}
function getCust(participantId,pageId){
  const c=getCustomers();
  return c[`${participantId}_${pageId}`]||{tags:[],note:''};
}
function setCust(participantId,pageId,data){
  const c=getCustomers();
  c[`${participantId}_${pageId}`]=data;
  saveCustomers(c);
}
function toggleTag(participantId,pageId,tag){
  const c=getCust(participantId,pageId);
  if(!c.tags)c.tags=[];
  if(c.tags.includes(tag))c.tags=c.tags.filter(t=>t!==tag);
  else c.tags.push(tag);
  setCust(participantId,pageId,c);
}
function setNote(participantId,pageId,note){
  const c=getCust(participantId,pageId);
  c.note=note;
  setCust(participantId,pageId,c);
}

/* ── INIT ── */
window.onload=async()=>{
  seedDefaultTemplates();
  const theme=localStorage.getItem(THEME_KEY)||'light';
  document.documentElement.setAttribute('data-theme',theme);
  try{await initDB();}catch(e){console.warn('IDB failed',e);}
  // Try env-based auto-login
  if(!token){
    try{
      const r=await fetch('/api/inbox-config');
      if(r.ok){
        const d=await r.json();
        if(d.token){
          token=d.token;tokenMode=d.mode||'user';
          localStorage.setItem(TK_KEY,token);
          localStorage.setItem(MODE_KEY,tokenMode);
          if(d.geminiKey){geminiKey=d.geminiKey;localStorage.setItem(GEM_KEY,geminiKey);}
          if(d.persona){aiPersona=d.persona;localStorage.setItem(PERSONA_KEY,aiPersona);}
          showApp();return;
        }
      }
    }catch(e){}
  }
  if(token){showApp();}
  else{
    document.getElementById('gemini-input').value=geminiKey;
    setLoginMode(tokenMode);
  }
};

function setLoginMode(mode){
  tokenMode=mode;localStorage.setItem(MODE_KEY,mode);
  document.querySelectorAll('.login-mode-tab').forEach(t=>t.classList.toggle('active',t.dataset.mode===mode));
  document.getElementById('token-label').textContent=mode==='user'?'Meta User Access Token':'Page Access Token';
  document.getElementById('token-input').focus();
}
async function doLogin(){
  const v=document.getElementById('token-input').value.trim();
  const g=document.getElementById('gemini-input').value.trim();
  const errEl=document.getElementById('login-error');
  const btn=document.getElementById('login-btn');
  const btnText=document.getElementById('login-btn-text');
  if(!v){errEl.textContent='Token দিন';errEl.classList.add('show');return;}
  errEl.classList.remove('show');btn.disabled=true;btnText.textContent='Connecting…';
  try{
    const r=await fetch(`${API}/me?access_token=${v}&fields=id,name`);
    const d=await r.json();
    if(d.error)throw new Error(d.error.message);
    token=v;if(g)geminiKey=g;
    localStorage.setItem(TK_KEY,token);
    localStorage.setItem(GEM_KEY,geminiKey);
    showApp();toast('✓ Connected','success');
  }catch(e){
    errEl.textContent=e.message;errEl.classList.add('show');
    btn.disabled=false;btnText.textContent='Connect →';
  }
}
function logout(){if(!confirm('Logout?'))return;localStorage.removeItem(TK_KEY);token='';location.reload();}
async function showApp(){
  document.getElementById('login').style.display='none';
  document.getElementById('app').classList.add('show');
  document.getElementById('hdr-status').textContent='Loading pages…';
  await loadPages();
  connectRealtime();
  startSafePolling();
}

/* ── PAGES ── */
async function loadPages(){
  try{
    let pagesList=[];
    if(tokenMode==='user'){
      const r=await fetch(`${API}/me/accounts?access_token=${token}&fields=id,name,access_token,category,picture{url},new_like_count&limit=200`);
      const d=await r.json();
      if(d.error)throw new Error(d.error.message);
      pagesList=d.data||[];
    }else{
      const r=await fetch(`${API}/me?access_token=${token}&fields=id,name,category,picture{url}`);
      const d=await r.json();
      if(d.error)throw new Error(d.error.message);
      pagesList=[{...d,access_token:token}];
    }
    pages=pagesList;
    if(pages.length===0){
      document.getElementById('pages-list').innerHTML='<div class="conv-empty">কোনো Page নেই</div>';
      document.getElementById('hdr-status').textContent='No pages';return;
    }
    renderPages();
    document.getElementById('hdr-status').textContent=`${pages.length} page${pages.length>1?'s':''}`;
    document.getElementById('pages-footer').textContent=`${pages.length} page${pages.length>1?'s':''}`;
    const last=localStorage.getItem(LAST_PAGE_KEY);
    if(last&&(last==='all'||pages.find(p=>p.id===last)))activePageId=last;
    await loadConversations();
  }catch(e){
    handleMetaError(e);
    toast('Page load error: '+e.message,'error');
    document.getElementById('pages-list').innerHTML=`<div class="conv-empty">⚠️ ${e.message}</div>`;
  }
}
function renderPages(){
  let html=`<div class="page-item ${activePageId==='all'?'active':''}" onclick="selectPage('all')">
    <div class="page-avatar" style="background:var(--gradient)">Σ</div>
    <div class="page-info"><div class="page-name">All Pages</div><div class="page-meta">${pages.length} pages</div></div>
  </div>`;
  for(const p of pages){
    const initials=p.name.slice(0,2).toUpperCase();
    const avatar=p.picture?.data?.url?`<div class="page-avatar"><img src="${p.picture.data.url}" alt=""></div>`:`<div class="page-avatar">${initials}</div>`;
    const unread=p.unread?`<div class="page-unread">${p.unread}</div>`:'';
    html+=`<div class="page-item ${activePageId===p.id?'active':''}" onclick="selectPage('${p.id}')" title="${escapeHtml(p.name)}">
      ${avatar}<div class="page-info"><div class="page-name">${escapeHtml(p.name)}</div><div class="page-meta">${p.category||''}</div></div>${unread}
    </div>`;
  }
  document.getElementById('pages-list').innerHTML=html;
}
async function selectPage(pageId){
  activePageId=pageId;localStorage.setItem(LAST_PAGE_KEY,pageId);
  renderPages();await loadConversations();
  document.getElementById('main').classList.add('show-mobile');
  document.getElementById('main').classList.remove('show-thread');
}

/* ── CONVERSATIONS ── */
async function loadConversations(){
  if(isRefreshing)return;
  isRefreshing=true;
  const listEl=document.getElementById('conv-list');
  if(conversations.length===0){
    listEl.innerHTML='<div class="conv-empty"><div class="skeleton" style="height:60px;margin-bottom:8px"></div><div class="skeleton" style="height:60px;margin-bottom:8px"></div><div class="skeleton" style="height:60px"></div></div>';
  }
  try{
    const targetPages=activePageId==='all'?pages:pages.filter(p=>p.id===activePageId);
    const allConvs=[];
    for(const page of targetPages){
      try{
        const r=await fetch(`${API}/${page.id}/conversations?access_token=${page.access_token}&fields=id,snippet,updated_time,message_count,unread_count,participants{name,id,picture{url}}&platform=messenger&limit=50`);
        const d=await r.json();
        if(d.error){console.warn(page.name,d.error.message);continue;}
        for(const c of d.data||[]){
          const p=c.participants?.data?.[0]||{};
          const cust=getCust(p.id,page.id);
          allConvs.push({
            id:c.id,pageId:page.id,pageName:page.name,pageAccessToken:page.access_token,
            name:p.name||'Unknown',participantId:p.id,photo:p.picture?.data?.url||null,
            snippet:c.snippet||'',updated_time:c.updated_time,
            unread:(c.unread_count||0)>0,unreadCount:c.unread_count||0,
            messageCount:c.message_count||0,messages:[],messagesLoaded:false,
            tags:cust.tags||[],note:cust.note||'',
          });
        }
      }catch(e){console.warn(page.name,e);}
    }
    allConvs.sort((a,b)=>new Date(b.updated_time)-new Date(a.updated_time));
    const oldMap=new Map(conversations.map(c=>[c.id+'_'+c.pageId,c]));
    for(const c of allConvs){
      const k=c.id+'_'+c.pageId;
      if(oldMap.has(k)){
        const o=oldMap.get(k);
        c.messages=o.messages;c.messagesLoaded=o.messagesLoaded;
      }else{
        // Load cached from IndexedDB
        const cached=await dbGetMessages(c.id,c.pageId);
        if(cached&&cached.messages){
          c.messages=cached.messages;c.messagesLoaded=true;
          if(!c.snippet&&c.messages.length>0){
            const last=c.messages[c.messages.length-1];
            c.snippet=last.text||'[image]';
          }
        }
      }
    }
    conversations=allConvs;
    renderConversations();updateUnreadBadge();updateFilterCounts();
  }catch(e){
    handleMetaError(e);
    listEl.innerHTML=`<div class="conv-empty">⚠️ ${e.message}</div>`;
  }finally{isRefreshing=false;}
}
function renderConversations(){
  const listEl=document.getElementById('conv-list');
  let filtered=conversations;
  if(activeFilter==='unread')filtered=filtered.filter(c=>c.unread);
  else if(activeFilter==='order')filtered=filtered.filter(c=>c.tags.includes('order'));
  else if(activeFilter==='vip')filtered=filtered.filter(c=>c.tags.includes('vip'));
  else if(activeFilter==='followup')filtered=filtered.filter(c=>c.tags.includes('followup'));
  if(searchQuery){
    const q=searchQuery.toLowerCase();
    filtered=filtered.filter(c=>c.name.toLowerCase().includes(q)||c.snippet.toLowerCase().includes(q));
  }
  document.getElementById('conv-count').textContent=filtered.length;
  const title=activePageId==='all'?'All Conversations':(pages.find(p=>p.id===activePageId)?.name||'Conversations');
  document.getElementById('conv-list-title').textContent=title;
  if(filtered.length===0){
    listEl.innerHTML=`<div class="conv-empty">${searchQuery?'কিছু পাওয়া যায়নি':'কোনো conversation নেই'}</div>`;return;
  }
  let html='';
  for(const c of filtered){
    const initials=c.name.slice(0,2).toUpperCase();
    const avatar=c.photo?`<img src="${c.photo}" alt="">`:initials;
    const tagClass=c.tags.length>0?`tagged ${c.tags[0]}`:'';
    const time=fmtTime(c.updated_time);
    const tagBadges=c.tags.map(t=>`<span class="conv-tag-badge ${t}">${tagLabel(t)}</span>`).join('');
    const pageTag=activePageId==='all'?`<span class="conv-page-tag">${escapeHtml(c.pageName.slice(0,12))}</span>`:'';
    const attachIcon=c.snippet.includes('[image]')?'<svg class="attach-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/></svg>':'';
    const snippet=c.unread?`<span class="unread-dot"></span>${attachIcon}${escapeHtml(c.snippet)}`:`${attachIcon}${escapeHtml(c.snippet)}`;
    html+=`<div class="conv-item ${c.unread?'unread':''} ${activeConvId===c.id?'active':''}" onclick="openConv('${c.id}','${c.pageId}')">
      <div class="conv-avatar ${tagClass}">${avatar}</div>
      <div class="conv-body">
        <div class="conv-top">
          <div class="conv-name">${pageTag}${escapeHtml(c.name)}${tagBadges}</div>
          <div class="conv-time">${time}</div>
        </div>
        <div class="conv-preview">${snippet}</div>
      </div>
    </div>`;
  }
  listEl.innerHTML=html;
}
function tagLabel(t){return{order:'🛒 Order',vip:'⭐ VIP',new:'🆕 New',followup:'🔁 Follow'}[t]||t;}
function updateFilterCounts(){
  document.getElementById('fc-all').textContent=conversations.length;
  document.getElementById('fc-unread').textContent=conversations.filter(c=>c.unread).length;
  document.getElementById('fc-order').textContent=conversations.filter(c=>c.tags.includes('order')).length;
  document.getElementById('fc-vip').textContent=conversations.filter(c=>c.tags.includes('vip')).length;
  document.getElementById('fc-followup').textContent=conversations.filter(c=>c.tags.includes('followup')).length;
}
function filterConversations(){searchQuery=document.getElementById('search-input').value.trim();renderConversations();}
function setFilter(f){
  activeFilter=f;
  document.querySelectorAll('.conv-filter').forEach(b=>b.classList.toggle('active',b.dataset.filter===f));
  renderConversations();
}

/* ── THREAD ── */
async function openConv(convId,pageId){
  activeConvId=convId;
  const conv=conversations.find(c=>c.id===convId&&c.pageId===pageId);
  if(!conv)return;
  conv.unread=false;conv.unreadCount=0;
  renderConversations();updateUnreadBadge();
  document.getElementById('main').classList.remove('show-mobile');
  document.getElementById('main').classList.add('show-thread');
  renderThread(conv);
  if(!conv.messagesLoaded)await loadMessages(conv,true);
  else{await loadMessages(conv,false);} // refresh in background
}
function renderThread(conv){
  const initials=conv.name.slice(0,2).toUpperCase();
  const avatar=conv.photo?`<img src="${conv.photo}" alt="">`:initials;
  const tagClass=conv.tags.length>0?`tagged ${conv.tags[0]}`:'';
  const tagBtnClass=conv.tags.length>0?`tagged ${conv.tags[0]}`:'';
  document.getElementById('thread-wrap').innerHTML=`
    <div class="thread-head">
      <button class="thread-back" onclick="document.getElementById('main').classList.remove('show-thread');document.getElementById('main').classList.add('show-mobile')">
        <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2"><path d="m15 18-6-6 6-6"/></svg>
      </button>
      <div class="thread-head-avatar ${tagClass}">${avatar}</div>
      <div class="thread-head-info">
        <div class="thread-head-name">${escapeHtml(conv.name)}${conv.tags.map(t=>`<span class="conv-tag-badge ${t}">${tagLabel(t)}</span>`).join('')}</div>
        <div class="thread-head-sub"><span style="color:var(--purple);font-weight:600">${escapeHtml(conv.pageName)}</span> · ${conv.messageCount||0} msgs</div>
      </div>
      <div class="thread-head-actions">
        <button class="thread-head-btn ${tagBtnClass}" onclick="cycleTag('${conv.participantId}','${conv.pageId}')" title="Tag">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20.59 13.41 13.42 20.58a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/><line x1="7" y1="7" x2="7.01" y2="7"/></svg>
        </button>
        <button class="thread-head-btn" onclick="markUnread('${conv.id}','${conv.pageId}')" title="Mark unread">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="3"/></svg>
        </button>
      </div>
    </div>
    <div class="thread-messages" id="thread-messages">${conv.messagesLoaded?renderMessages(conv):'<div class="conv-empty">Loading…</div>'}</div>
    ${renderReplyBox(conv)}`;
  renderCustPanel(conv);
  scrollMsgsBottom();
}
function cycleTag(participantId,pageId){
  const tags=['order','vip','new','followup'];
  const c=getCust(participantId,pageId);
  const cur=c.tags&&c.tags[0];
  if(!cur){toggleTag(participantId,pageId,'order');toast('🛒 Order tagged','success');}
  else{
    const i=tags.indexOf(cur);
    if(i===tags.length-1){
      // remove all
      c.tags=[];setCust(participantId,pageId,c);toast('Tag removed','info');
    }else{
      c.tags=[tags[i+1]];setCust(participantId,pageId,c);toast(`Tagged: ${tagLabel(tags[i+1])}`,'success');
    }
  }
  // Refresh active conv
  const conv=conversations.find(c=>c.participantId===participantId&&c.pageId===pageId);
  if(conv){conv.tags=getCust(participantId,pageId).tags;renderConversations();renderThread(conv);}
}
async function loadMessages(conv,force){
  try{
    const r=await fetch(`${API}/${conv.id}?access_token=${conv.pageAccessToken}&fields=messages{message,from,created_time,id,sticker,referral,attachments{image_data,image_url,video_data,name,mime_type,size},tags}&limit=100`);
    const d=await r.json();
    if(d.error)throw new Error(d.error.message);
    const msgs=(d.messages?.data||[]).reverse();
    const newMessages=msgs.map(m=>({
      id:m.id,text:m.message||'',fromMe:m.from?.id!==conv.participantId,
      senderName:m.from?.name||'',time:m.created_time,
      attachment:m.attachments?.data?.[0]||null,sticker:m.sticker||null,referral:m.referral||null,
    }));
    const refMsg=newMessages.find(m=>m.referral);
    if(refMsg)conv.adReferral=refMsg.referral;
    // Check if changed
    const changed=force||!conv.messagesLoaded||conv.messages.length!==newMessages.length||
      (conv.messages.length>0&&newMessages.length>0&&conv.messages[conv.messages.length-1].id!==newMessages[newMessages.length-1].id);
    conv.messages=newMessages;conv.messagesLoaded=true;
    dbSaveMessages(conv.id,conv.pageId,conv.messages,conv.updated_time);
    if(changed){
      const msgEl=document.getElementById('thread-messages');
      if(msgEl){
        const wasAtBottom=msgEl.scrollHeight-msgEl.scrollTop-msgEl.clientHeight<100;
        msgEl.innerHTML=renderMessages(conv);
        if(wasAtBottom||force)scrollMsgsBottom();
      }
    }
  }catch(e){
    handleMetaError(e);
    const msgEl=document.getElementById('thread-messages');
    if(msgEl)msgEl.innerHTML=`<div class="conv-empty">⚠️ ${e.message}</div>`;
  }
}
function splitQuotedText(text){
  const m=String(text||'').match(/^↪️ Reply to ([^:]+): \"([^\"]*)\"\n\n([\s\S]*)$/);
  return m?{quote:m[2],body:m[3]}:{quote:null,body:text||''};
}
function renderMessages(conv){
  if(conv.messages.length===0)return'<div class="conv-empty">কোনো message নেই</div>';
  let html='',lastDay='';
  for(const m of conv.messages){
    const day=new Date(m.time).toLocaleDateString('bn-BD',{day:'numeric',month:'short',year:'numeric'});
    if(day!==lastDay){html+=`<div class="msg-day">${day}</div>`;lastDay=day;}
    const time=new Date(m.time).toLocaleTimeString('bn-BD',{hour:'2-digit',minute:'2-digit'});
    const parts=splitQuotedText(m.text);
    const quoted=parts.quote?`<span class="msg-quoted">${escapeHtml(parts.quote)}</span>`:'';
    const cleanBody=escapeHtml(parts.body);
    const replyBtn=`<button class="msg-reply-btn" title="Reply to this message" onclick="setReplyTarget('${conv.id}','${conv.pageId}','${m.id}','${escapeAttr(parts.body||m.text||'[image]')}','${escapeAttr(m.fromMe?'You':(m.senderName||conv.name))}')">↩</button>`;
    if(m.fromMe){
      html+=`<div class="msg from-me"><div><div class="msg-bubble">${replyBtn}${quoted}${cleanBody}${renderAttachment(m)}</div><div class="msg-time">${time}</div></div></div>`;
    }else{
      const initials=(m.senderName||conv.name).slice(0,2).toUpperCase();
      const av=conv.photo?`<img src="${conv.photo}" alt="">`:initials;
      html+=`<div class="msg from-them"><div class="msg-avatar">${av}</div><div><div class="msg-bubble">${replyBtn}${quoted}${cleanBody}${renderAttachment(m)}</div><div class="msg-time">${time}</div></div></div>`;
    }
  }
  return html;
}
function renderAttachment(m){
  if(!m.attachment&&!m.sticker)return'';
  if(m.sticker)return`<img class="msg-attach" src="${m.sticker}" alt="" onclick="openLightbox('${m.sticker}')">`;
  const a=m.attachment;
  if(a.image_url||a.image_data?.url){const url=a.image_url||a.image_data.url;return`<img class="msg-attach" src="${url}" alt="" onclick="openLightbox('${url}')">`;}
  if(a.video_data?.url)return`<video class="msg-attach" src="${a.video_data.url}" controls></video>`;
  if(a.name)return`<div style="font-size:11px;opacity:.7;margin-top:4px">📎 ${escapeHtml(a.name)}</div>`;
  return'';
}
function openLightbox(url){
  document.getElementById('lightbox-img').src=url;
  document.getElementById('lightbox').classList.add('show');
}
function renderReplyBox(conv){
  return`<div class="reply-box">
    <div id="reply-context">${renderReplyContext(conv)}</div>
    <div class="quick-code-panel" id="quick-code-panel"></div>
    <div class="reply-templates">
      <button class="reply-template" onclick="useTemplate('আসসালামু আলাইকুম! কী সাহায্য করতে পারি?')">👋 Greeting</button>
      <button class="reply-template" onclick="useTemplate('ধন্যবাদ! 🙏')">🙏 Thanks</button>
      <button class="reply-template" onclick="useTemplate('কিছুক্ষণ অপেক্ষা করুন, দেখছি…')">⏳ Wait</button>
      <button class="reply-template" onclick="useTemplate('আপনার order confirm হয়েছে ✅')">✅ Order</button>
    </div>
    <div class="reply-input-row">
      <textarea class="reply-input" id="reply-input" placeholder="Reply লিখুন… অথবা code যেমন 111 লিখুন" rows="1" oninput="handleReplyInput(this,'${conv.id}','${conv.pageId}')" onkeydown="if(event.key==='Enter'&&!event.shiftKey){event.preventDefault();sendReply('${conv.id}','${conv.pageId}')}"></textarea>
      <button class="reply-tool-btn" onclick="document.getElementById('img-upload-${conv.id}').click()" title="Upload image">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48"/></svg>
        <input type="file" id="img-upload-${conv.id}" accept="image/*" onchange="handleImageUpload(this,'${conv.id}','${conv.pageId}')">
      </button>
      <button class="reply-tool-btn" onclick="openImageUrlModal('${conv.id}','${conv.pageId}')" title="Image URL">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
      </button>
      ${geminiKey?`<button class="reply-ai-btn" id="ai-btn-${conv.id}" onclick="aiDraft('${conv.id}','${conv.pageId}')" title="AI draft">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 2v4M12 18v4M4.93 4.93l2.83 2.83M16.24 16.24l2.83 2.83M2 12h4M18 12h4M4.93 19.07l2.83-2.83M16.24 7.76l2.83-2.83"/></svg>
      </button>`:''}
      <button class="reply-send-btn" onclick="sendReply('${conv.id}','${conv.pageId}')" title="Send (Enter)">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="m22 2-7 20-4-9-9-4z"/><path d="M22 2 11 13"/></svg>
      </button>
    </div>
    <div class="reply-hint"><span><kbd>Enter</kbd> send · <kbd>Shift+Enter</kbd> newline</span><span id="reply-status"></span></div>
  </div>`;
}
function autoGrow(el){el.style.height='auto';el.style.height=Math.min(el.scrollHeight,120)+'px';}
function useTemplate(text){const inp=document.getElementById('reply-input');if(inp){inp.value=text;inp.focus();autoGrow(inp);}}

function getTpls(){
  let tpls=[];
  try{tpls=JSON.parse(localStorage.getItem(TPL_KEY)||'[]');}catch{tpls=[];}
  if(!Array.isArray(tpls))tpls=[];
  // one-time migration: old templates without code still work
  return tpls.map((t,i)=>({code:t.code||String(i+1).padStart(3,'0'),title:t.title||('Template '+(i+1)),body:t.body||''}));
}
function saveTpls(tpls){localStorage.setItem(TPL_KEY,JSON.stringify(tpls));}
function seedDefaultTemplates(){
  const existing=getTpls();
  if(existing.length>0)return;
  saveTpls([
    {code:'111',title:'Price + size',body:'➡️ প্রোডাক্টের দাম ⬅️\n\n👉 ১ পিস নিলে: ৭৫০ টাকা\n👉 ২ পিস নিলে: ১,৫০০ টাকা\n✅ ২ পিস নিলে ডেলিভারি চার্জ ফ্রি\n\nSize: M, L, XL, XXL\n\nকোন সাইজ এবং কালার লাগবে জানাবেন।'},
    {code:'222',title:'Delivery info',body:'ঢাকার ভিতরে সাধারণত ১-২ দিন এবং ঢাকার বাইরে ২-৪ দিনের মধ্যে ডেলিভারি হয়। অর্ডার confirm করতে নাম, মোবাইল নাম্বার, ঠিকানা ও সাইজ দিন।'},
    {code:'333',title:'Follow up',body:'আসসালামু আলাইকুম, আপনি পরে জানাবেন বলেছিলেন। এখন কি অর্ডারটি confirm করব?'}
  ]);
}
function handleReplyInput(el,convId,pageId){
  autoGrow(el);
  const v=el.value.trim();
  const panel=document.getElementById('quick-code-panel');
  if(!panel)return;
  if(!v){panel.classList.remove('show');panel.innerHTML='';return;}
  const token=v.split(/\s+/).pop().toLowerCase();
  const matches=getTpls().filter(t=>t.code.toLowerCase().startsWith(token)||t.title.toLowerCase().includes(token)).slice(0,8);
  if(token.length<2||matches.length===0){panel.classList.remove('show');panel.innerHTML='';return;}
  panel.innerHTML=matches.map(t=>`<div class="quick-code-item" onclick="sendQuickReply('${escapeAttr(t.code)}','${convId}','${pageId}')">
    <div class="quick-code-head"><span class="quick-code-code">${escapeHtml(t.code)}</span><span class="quick-code-title">${escapeHtml(t.title)}</span></div>
    <div class="quick-code-body">${escapeHtml(t.body)}</div>
  </div>`).join('');
  panel.classList.add('show');
}
function sendQuickReply(code,convId,pageId){
  const t=getTpls().find(x=>x.code===code);
  const inp=document.getElementById('reply-input');
  const panel=document.getElementById('quick-code-panel');
  if(panel){panel.classList.remove('show');panel.innerHTML='';}
  if(inp&&t){inp.value=t.body;autoGrow(inp);sendReply(convId,pageId);}
}
function replyKey(conv){return conv.id+'_'+conv.pageId;}
function renderReplyContext(conv){
  const ctx=replyContext[replyKey(conv)];
  if(!ctx)return'';
  return`<div class="reply-context"><span><strong>Replying to ${escapeHtml(ctx.senderName||'Customer')}:</strong> ${escapeHtml((ctx.text||'[image]').slice(0,90))}</span><button onclick="clearReplyTarget('${conv.id}','${conv.pageId}')">×</button></div>`;
}
function setReplyTarget(convId,pageId,messageId,text,senderName){
  const conv=conversations.find(c=>c.id===convId&&c.pageId===pageId);
  if(!conv)return;
  replyContext[replyKey(conv)]={messageId,text,senderName};
  const el=document.getElementById('reply-context');
  if(el)el.innerHTML=renderReplyContext(conv);
  const inp=document.getElementById('reply-input');
  if(inp)inp.focus();
}
function clearReplyTarget(convId,pageId){
  const conv=conversations.find(c=>c.id===convId&&c.pageId===pageId);
  if(!conv)return;
  delete replyContext[replyKey(conv)];
  const el=document.getElementById('reply-context');
  if(el)el.innerHTML='';
}

/* ── SEND REPLY ── */
async function sendReply(convId,pageId){
  const conv=conversations.find(c=>c.id===convId&&c.pageId===pageId);
  if(!conv)return;
  const inp=document.getElementById('reply-input');
  let text=inp.value.trim();
  if(!text)return;
  const ctx=replyContext[replyKey(conv)];
  if(ctx){
    const q=(ctx.text||'[image]').replace(/\s+/g,' ').slice(0,140);
    text=`↪️ Reply to ${ctx.senderName||'Customer'}: "${q}"\n\n${text}`;
  }
  inp.value='';inp.style.height='auto';
  const status=document.getElementById('reply-status');
  status.textContent='Sending…';
  try{
    const body=new URLSearchParams();
    body.set('access_token',conv.pageAccessToken);
    body.set('recipient',JSON.stringify({id:conv.participantId}));
    body.set('message',JSON.stringify({text}));
    body.set('messaging_type','RESPONSE');
    const r=await fetch(`${API}/${conv.pageId}/messages`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body});
    const d=await r.json();
    if(d.error)throw new Error(d.error.message);
    conv.messages.push({id:d.message_id,text,fromMe:true,senderName:'You',time:new Date().toISOString(),attachment:null,sticker:null});
    conv.snippet=text;conv.updated_time=new Date().toISOString();
    const msgEl=document.getElementById('thread-messages');
    if(msgEl)msgEl.innerHTML=renderMessages(conv);
    scrollMsgsBottom();renderConversations();
    dbSaveMessages(conv.id,conv.pageId,conv.messages,conv.updated_time);
    clearReplyTarget(conv.id,conv.pageId);
    status.textContent='✓ Sent';setTimeout(()=>{if(status)status.textContent='';},2000);
  }catch(e){
    status.textContent='⚠️ '+e.message;toast('Send failed: '+e.message,'error');
  }
}

/* ── IMAGE SEND ── */
async function handleImageUpload(input,convId,pageId){
  const file=input.files[0];
  if(!file)return;
  const conv=conversations.find(c=>c.id===convId&&c.pageId===pageId);
  if(!conv)return;
  const status=document.getElementById('reply-status');
  status.textContent='Sending image…';
  try{
    // Direct upload to Meta Send API. No ImgBB / external host.
    const fd=new FormData();
    fd.append('access_token',conv.pageAccessToken);
    fd.append('recipient',JSON.stringify({id:conv.participantId}));
    fd.append('message',JSON.stringify({attachment:{type:'image',payload:{is_reusable:false}}}));
    fd.append('messaging_type','RESPONSE');
    fd.append('filedata',file,file.name||'image.jpg');
    const r=await fetch(`${API}/${conv.pageId}/messages`,{method:'POST',body:fd});
    const d=await r.json();
    if(d.error)throw new Error(d.error.message);
    const localUrl=URL.createObjectURL(file);
    conv.messages.push({id:d.message_id||'img_'+Date.now(),text:'',fromMe:true,senderName:'You',time:new Date().toISOString(),attachment:{image_url:localUrl},sticker:null});
    conv.snippet='[image]';conv.updated_time=new Date().toISOString();
    const msgEl=document.getElementById('thread-messages');
    if(msgEl)msgEl.innerHTML=renderMessages(conv);
    scrollMsgsBottom();renderConversations();
    dbSaveMessages(conv.id,conv.pageId,conv.messages,conv.updated_time);
    status.textContent='✓ Image sent';setTimeout(()=>{if(status)status.textContent='';},2000);
  }catch(e){
    // Browser/CORS বা Meta multipart সমস্যা হলে backend proxy ব্যবহার করবে।
    try{
      await sendImageViaBackend(conv,file);
      status.textContent='✓ Image sent via backend';
      setTimeout(()=>{if(status)status.textContent='';},2000);
    }catch(be){
      status.textContent='⚠️ Image send failed';
      toast('Image send failed: '+be.message,'error');
    }
  }
  input.value='';
}

async function sendImageViaBackend(conv,file){
  const fd=new FormData();
  fd.append('pageId',conv.pageId);
  fd.append('pageAccessToken',conv.pageAccessToken);
  fd.append('participantId',conv.participantId);
  fd.append('image',file,file.name||'image.jpg');
  const r=await fetch('/api/send-image',{method:'POST',body:fd});
  const d=await r.json().catch(()=>({}));
  if(!r.ok||d.error)throw new Error(d.error?.message||d.error||'Backend image proxy failed');
  const localUrl=d.image_url||URL.createObjectURL(file);
  conv.messages.push({id:d.message_id||'img_'+Date.now(),text:'',fromMe:true,senderName:'You',time:new Date().toISOString(),attachment:{image_url:localUrl},sticker:null});
  conv.snippet='[image]';conv.updated_time=new Date().toISOString();
  const msgEl=document.getElementById('thread-messages');
  if(msgEl)msgEl.innerHTML=renderMessages(conv);
  scrollMsgsBottom();renderConversations();
  dbSaveMessages(conv.id,conv.pageId,conv.messages,conv.updated_time);
}

function openImageUrlModal(convId,pageId){
  pendingImageUrl={convId,pageId};
  document.getElementById('img-url-input').value='';
  document.getElementById('img-url-preview').innerHTML='';
  document.getElementById('img-modal').classList.add('show');
}
async function previewImageUrl(val){
  const preview=document.getElementById('img-url-preview');
  if(val)preview.innerHTML=`<img src="${val}" style="max-width:100%;max-height:200px;border-radius:8px" onerror="this.parentElement.innerHTML='<div style=color:red;font-size:11px>Image load failed</div>'">`;
  else preview.innerHTML='';
}
async function sendImageFromUrl(){
  const url=document.getElementById('img-url-input').value.trim();
  if(!url||!pendingImageUrl)return;
  const conv=conversations.find(c=>c.id===pendingImageUrl.convId&&c.pageId===pendingImageUrl.pageId);
  if(!conv)return;
  closeModal('img-modal');
  await sendImageMessage(conv,url);
}
async function sendImageMessage(conv,url){
  const status=document.getElementById('reply-status');
  if(status)status.textContent='Sending image…';
  try{
    const body=new URLSearchParams();
    body.set('access_token',conv.pageAccessToken);
    body.set('recipient',JSON.stringify({id:conv.participantId}));
    body.set('message',JSON.stringify({attachment:{type:'image',payload:{url,is_reusable:false}}}));
    body.set('messaging_type','RESPONSE');
    const r=await fetch(`${API}/${conv.pageId}/messages`,{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body});
    const d=await r.json();
    if(d.error)throw new Error(d.error.message);
    conv.messages.push({id:d.message_id||'img_'+Date.now(),text:'',fromMe:true,senderName:'You',time:new Date().toISOString(),attachment:{image_url:url},sticker:null});
    conv.snippet='[image]';conv.updated_time=new Date().toISOString();
    const msgEl=document.getElementById('thread-messages');
    if(msgEl)msgEl.innerHTML=renderMessages(conv);
    scrollMsgsBottom();renderConversations();
    dbSaveMessages(conv.id,conv.pageId,conv.messages,conv.updated_time);
    if(status)status.textContent='✓ Image sent';
    setTimeout(()=>{if(status)status.textContent='';},2000);
  }catch(e){
    if(status)status.textContent='⚠️ '+e.message;
    toast('Image send failed: '+e.message,'error');
  }
}

/* ── AI DRAFT ── */
async function aiDraft(convId,pageId){
  const conv=conversations.find(c=>c.id===convId&&c.pageId===pageId);
  if(!conv||!geminiKey)return;
  const btn=document.getElementById('ai-btn-'+convId);
  if(btn)btn.classList.add('loading');
  const inp=document.getElementById('reply-input');
  if(inp)inp.placeholder='AI thinking…';
  try{
    const lastFew=conv.messages.slice(-6).map(m=>`${m.fromMe?'You':m.senderName||'Customer'}: ${m.text||'[image]'}`).join('\n');
    const prompt=`${aiPersona}\n\nConversation:\n${lastFew}\n\nWrite a single short reply in Bangla. Just the reply.`;
    const r=await fetch(`${GEMINI_URL}?key=${geminiKey}`,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({contents:[{role:'user',parts:[{text:prompt}]}],generationConfig:{temperature:0.7,maxOutputTokens:200}})});
    const d=await r.json();
    if(d.error)throw new Error(d.error.message);
    const txt=d.candidates?.[0]?.content?.parts?.map(p=>p.text).join('')||'';
    if(inp){inp.value=txt.trim();inp.focus();autoGrow(inp);}
    if(!aiAutoDraft)await sendReply(convId,pageId);
  }catch(e){
    toast('AI error: '+e.message,'error');
  }finally{
    if(btn)btn.classList.remove('loading');
    if(inp)inp.placeholder='Reply লিখুন…';
  }
}

/* ── CUSTOMER PANEL ── */
function renderAdReferral(conv){
  const r=conv.adReferral;
  if(!r)return '<div class="ad-ref-card">এই conversation কোন ad/post থেকে এসেছে তা API history থেকে পাওয়া যায়নি। Real-time webhook এ <b>messaging_referrals</b> চালু থাকলে ad_id / source দেখা যাবে।</div>';
  const title=r.ad_title||r.source||r.type||'Referral';
  const adId=r.ad_id||r.ads_context_data?.ad_id||'';
  const postId=r.post_id||r.ads_context_data?.post_id||'';
  return `<div class="ad-ref-card"><b>${escapeHtml(title)}</b><br>${adId?'Ad ID: '+escapeHtml(adId)+'<br>':''}${postId?'Post ID: '+escapeHtml(postId)+'<br>':''}${r.ref?'Ref: '+escapeHtml(r.ref):''}</div>`;
}
function renderCustPanel(conv){
  const cust=getCust(conv.participantId,conv.pageId);
  const initials=conv.name.slice(0,2).toUpperCase();
  const avatar=conv.photo?`<img src="${conv.photo}" alt="">`:initials;
  const tagClass=cust.tags&&cust.tags.length>0?`tagged ${cust.tags[0]}`:'';
  const tagBtns=['order','vip','new','followup'].map(t=>{
    const active=cust.tags&&cust.tags.includes(t);
    return`<button class="cust-tag-btn ${t} ${active?'active':''}" onclick="toggleCustTag('${conv.participantId}','${conv.pageId}','${t}')"><span class="dot"></span>${tagLabel(t)}</button>`;
  }).join('');
  const lastMsg=conv.messages.length>0?conv.messages[conv.messages.length-1]:null;
  const lastSeen=lastMsg?fmtTime(lastMsg.time):'—';
  document.getElementById('cust-panel').innerHTML=`
    <div class="cust-head">
      <div class="cust-avatar-big ${tagClass}">${avatar}</div>
      <div class="cust-name">${escapeHtml(conv.name)}</div>
      <div class="cust-page">${escapeHtml(conv.pageName)}</div>
      <div class="cust-tags-row">${(cust.tags||[]).map(t=>`<span class="conv-tag-badge ${t}">${tagLabel(t)}</span>`).join('')}</div>
    </div>
    <div class="cust-body">
      <div class="cust-section">
        <div class="cust-section-title">Tags</div>
        <div class="cust-tag-grid">${tagBtns}</div>
      </div>
      <div class="cust-section">
        <div class="cust-section-title">Note <button onclick="saveCustNote('${conv.participantId}','${conv.pageId}')" style="font-size:10px;background:var(--purple-bg);color:var(--purple);border:none;padding:3px 8px;border-radius:4px;cursor:pointer;font-family:inherit">Save</button></div>
        <textarea class="cust-note" id="cust-note-input" placeholder="এই customer সম্পর্কে নোট…">${escapeHtml(cust.note||'')}</textarea>
      </div>
      <div class="cust-section">
        <div class="cust-section-title">Ad / Entry Source</div>
        ${renderAdReferral(conv)}
      </div>
      <div class="cust-section">
        <div class="cust-section-title">Activity</div>
        <div class="cust-stat"><span class="cust-stat-lbl">Total messages</span><span class="cust-stat-val">${conv.messageCount||conv.messages.length}</span></div>
        <div class="cust-stat"><span class="cust-stat-lbl">Last message</span><span class="cust-stat-val">${lastSeen}</span></div>
        <div class="cust-stat"><span class="cust-stat-lbl">Customer ID</span><span class="cust-stat-val" style="font-size:10px;font-family:monospace">${conv.participantId?.slice(0,12)}…</span></div>
      </div>
    </div>`;
}
function toggleCustTag(participantId,pageId,tag){
  toggleTag(participantId,pageId,tag);
  const conv=conversations.find(c=>c.participantId===participantId&&c.pageId===pageId);
  if(conv){
    conv.tags=getCust(participantId,pageId).tags;
    renderConversations();renderThread(conv);
    toast(`Tag ${getCust(participantId,pageId).tags.includes(tag)?'added':'removed'}`,'success');
  }
}
function saveCustNote(participantId,pageId){
  const note=document.getElementById('cust-note-input').value;
  setNote(participantId,pageId,note);
  const conv=conversations.find(c=>c.participantId===participantId&&c.pageId===pageId);
  if(conv)conv.note=note;
  toast('Note saved','success');
}
function markUnread(convId,pageId){
  const conv=conversations.find(c=>c.id===convId&&c.pageId===pageId);
  if(conv){conv.unread=true;conv.unreadCount=1;renderConversations();updateUnreadBadge();}
  toast('Marked as unread','info');
}
function scrollMsgsBottom(){const el=document.getElementById('thread-messages');if(el)el.scrollTop=el.scrollHeight;}


/* ── WEBHOOK REAL-TIME + SAFE FALLBACK ── */
function connectRealtime(){
  // Backend webhook/SSE থাকলে polling ছাড়াই নতুন message আসবে।
  try{
    if(realtimeSource)realtimeSource.close();
    realtimeSource=new EventSource('/api/events');
    realtimeSource.onopen=()=>{
      realtimeConnected=true;
      document.getElementById('live-dot').classList.remove('offline');
      document.getElementById('hdr-status').textContent='Webhook real-time connected';
      toast('Webhook real-time connected','success');
    };
    realtimeSource.addEventListener('message',ev=>{
      try{handleSSEMessage(JSON.parse(ev.data));}catch(e){console.warn('SSE parse error',e);}
    });
    realtimeSource.addEventListener('ready',ev=>{
      realtimeConnected=true;
      document.getElementById('hdr-status').textContent='Webhook real-time connected';
    });
    realtimeSource.addEventListener('ping',()=>{});
    realtimeSource.onerror=()=>{
      realtimeConnected=false;
      document.getElementById('live-dot').classList.add('offline');
      document.getElementById('hdr-status').textContent=`${pages.length} pages · safe fallback polling`;
    };
  }catch(e){
    realtimeConnected=false;
    document.getElementById('live-dot').classList.add('offline');
    document.getElementById('hdr-status').textContent=`${pages.length} pages · safe fallback polling`;
  }
}

function startSafePolling(){
  // Rate limit এড়ানোর জন্য fast polling বন্ধ। Webhook না থাকলে শুধু slow fallback।
  if(listPollTimer)clearInterval(listPollTimer);
  listPollTimer=setInterval(()=>{
    if(document.visibilityState==='visible'&&!isRefreshing&&!realtimeConnected){
      loadConversations();
    }
  },60000);
  if(threadPollTimer)clearInterval(threadPollTimer);
  threadPollTimer=setInterval(()=>{
    if(document.visibilityState==='visible'&&activeConvId&&!isRefreshing&&!realtimeConnected){
      const conv=conversations.find(c=>c.id===activeConvId);
      if(conv)loadMessages(conv,false);
    }
  },20000);
}

function scheduleUnknownConversationRefresh(){
  if(unknownConvRefreshTimer)return;
  unknownConvRefreshTimer=setTimeout(async()=>{
    unknownConvRefreshTimer=null;
    await loadConversations();
  },3000);
}

function handleSSEMessage(data){
  // Webhook event থেকে সাধারণত conversation id আসে না; pageId + PSID দিয়ে conversation match করা হয়।
  if(!data||!data.pageId)return;
  if(data.type==='connected'||data.type==='ping')return;
  const participantId=data.participantId||data.senderId;
  let conv=null;
  if(data.convId)conv=conversations.find(c=>c.id===data.convId&&c.pageId===data.pageId);
  if(!conv&&participantId)conv=conversations.find(c=>c.participantId===participantId&&c.pageId===data.pageId);
  if(!conv){
    toast('নতুন customer message এসেছে — inbox refresh হচ্ছে','info');
    scheduleUnknownConversationRefresh();
    return;
  }
  const isMe=!!data.fromMe || data.senderId===conv.pageId;
  const attachment=data.attachment||normalizeWebhookAttachment(data.attachments);
  const msg={
    id:data.messageId||('webhook_'+Date.now()),
    text:data.text||'',
    fromMe:isMe,
    senderName:isMe?'You':(data.senderName||conv.name),
    time:data.time||new Date().toISOString(),
    attachment,sticker:null,
    replyTo:data.replyTo||null,
    referral:data.referral||null
  };
  if(conv.messages.find(m=>m.id===msg.id))return;
  conv.messages.push(msg);
  conv.snippet=msg.text||'[image]';
  conv.updated_time=msg.time;
  if(data.referral){
    conv.adSource=data.referral;
    const cust=getCust(conv.participantId,conv.pageId);
    cust.adSource=data.referral;
    setCust(conv.participantId,conv.pageId,cust);
  }
  if(!isMe&&activeConvId!==conv.id){conv.unread=true;conv.unreadCount=(conv.unreadCount||0)+1;}
  dbSaveMessages(conv.id,conv.pageId,conv.messages,conv.updated_time);
  renderConversations();updateUnreadBadge();updateFilterCounts();
  if(activeConvId===conv.id){
    const msgEl=document.getElementById('thread-messages');
    if(msgEl){
      const wasAtBottom=msgEl.scrollHeight-msgEl.scrollTop-msgEl.clientHeight<100;
      msgEl.innerHTML=renderMessages(conv);
      if(wasAtBottom)scrollMsgsBottom();
    }
    conv.unread=false;conv.unreadCount=0;updateUnreadBadge();
    renderCustPanel(conv);
  }
  if(!isMe&&document.visibilityState==='visible'&&activeConvId!==conv.id){
    toast(`💬 ${conv.name}: ${(msg.text||'[image]').slice(0,40)}`,'info');
  }
  if(!isMe&&document.hidden&&'Notification' in window&&Notification.permission==='granted'){
    new Notification(conv.name,{body:msg.text||'[image]',icon:conv.photo||undefined});
  }
}

function normalizeWebhookAttachment(atts){
  if(!Array.isArray(atts)||atts.length===0)return null;
  const a=atts[0];
  if(a.payload?.url)return {image_url:a.payload.url,type:a.type};
  return {name:a.type||'attachment'};
}

async function refreshAll(){
  const btn=document.getElementById('refresh-btn');
  btn.classList.add('spin');
  await loadConversations();
  setTimeout(()=>btn.classList.remove('spin'),800);
  if(activeConvId){
    const conv=conversations.find(c=>c.id===activeConvId);
    if(conv)await loadMessages(conv,true);
  }
}
function updateUnreadBadge(){
  const total=conversations.filter(c=>c.unread).length;
  const badge=document.getElementById('unread-badge');
  badge.textContent=total;badge.style.display=total>0?'grid':'none';
}

/* ── TEMPLATES ── */
function openTemplates(){renderTplList();document.getElementById('templates-modal').classList.add('show');}
function renderTplList(){
  const tpls=getTpls();
  const list=document.getElementById('tpl-list');
  if(tpls.length===0){list.innerHTML='<div style="color:var(--txh);text-align:center;padding:20px;font-size:12px">কোনো saved template নেই</div>';return;}
  list.innerHTML=tpls.map((t,i)=>`
    <div class="tpl-item" onclick="useTemplateFromModal('${escapeAttr(t.body)}')">
      <div class="tpl-item-title"><span class="quick-code-code" style="margin-right:6px">${escapeHtml(t.code)}</span>${escapeHtml(t.title)}</div>
      <div class="tpl-item-body">${escapeHtml(t.body)}</div>
      <button onclick="event.stopPropagation();deleteTemplate(${i})" style="margin-top:6px;font-size:10px;color:var(--red);background:none;border:none;cursor:pointer">✕ Delete</button>
    </div>`).join('');
}
function addTemplate(){
  const code=document.getElementById('tpl-code-input').value.trim();
  const t=document.getElementById('tpl-title-input').value.trim();
  const b=document.getElementById('tpl-body-input').value.trim();
  if(!code||!t||!b)return toast('Code, title, message সব দিন','error');
  const tpls=getTpls();
  const idx=tpls.findIndex(x=>x.code===code);
  if(idx>=0)tpls[idx]={code,title:t,body:b};
  else tpls.push({code,title:t,body:b});
  saveTpls(tpls);
  document.getElementById('tpl-code-input').value='';
  document.getElementById('tpl-title-input').value='';
  document.getElementById('tpl-body-input').value='';
  renderTplList();toast('Quick reply saved','success');
}
function deleteTemplate(i){
  const tpls=getTpls();
  tpls.splice(i,1);
  saveTpls(tpls);
  renderTplList();
}
function useTemplateFromModal(text){
  closeModal('templates-modal');
  const inp=document.getElementById('reply-input');
  if(inp){inp.value=text;inp.focus();autoGrow(inp);}
}

/* ── AI SETTINGS ── */
function openAISettings(){
  document.getElementById('ai-gemini-key').value=geminiKey;
  document.getElementById('ai-persona').value=aiPersona;
  document.getElementById('ai-auto-send').checked=aiAutoDraft;
  document.getElementById('ai-modal').classList.add('show');
}
function saveAISettings(){
  geminiKey=document.getElementById('ai-gemini-key').value.trim();
  aiPersona=document.getElementById('ai-persona').value.trim();
  aiAutoDraft=document.getElementById('ai-auto-send').checked;
  localStorage.setItem(GEM_KEY,geminiKey);
  localStorage.setItem(PERSONA_KEY,aiPersona);
  localStorage.setItem(AUTOS_KEY,String(aiAutoDraft));
  closeModal('ai-modal');toast('Settings saved','success');
  if(activeConvId){
    const conv=conversations.find(c=>c.id===activeConvId);
    if(conv)renderThread(conv);
  }
}


function handleMetaError(e){
  const msg=(e&&e.message?e.message:String(e||'')).toLowerCase();
  if(msg.includes('application request limit')||msg.includes('rate limit')||msg.includes('code 4')){
    if(listPollTimer)clearInterval(listPollTimer);
    if(threadPollTimer)clearInterval(threadPollTimer);
    document.getElementById('live-dot').classList.add('offline');
    document.getElementById('hdr-status').textContent='Rate limit hit — polling paused';
    toast('Meta rate limit hit. Polling pause করা হলো; কিছুক্ষণ পর manual refresh দিন।','error');
    return true;
  }
  return false;
}

/* ── HELPERS ── */
function toggleTheme(){
  const cur=document.documentElement.getAttribute('data-theme')||'light';
  const next=cur==='light'?'dark':'light';
  document.documentElement.setAttribute('data-theme',next);
  localStorage.setItem(THEME_KEY,next);
}
function toast(msg,type='info'){
  const t=document.createElement('div');
  t.className='toast '+type;
  const icon=type==='success'?'✓':type==='error'?'⚠':'ℹ';
  t.innerHTML=`<span class="toast-icon">${icon}</span><span>${escapeHtml(msg)}</span>`;
  document.getElementById('toasts').appendChild(t);
  setTimeout(()=>{t.style.opacity='0';t.style.transition='opacity .25s';setTimeout(()=>t.remove(),300);},3000);
}
function closeModal(id){document.getElementById(id).classList.remove('show');}
function fmtTime(iso){
  const d=new Date(iso),now=new Date();
  const diff=(now-d)/1000;
  if(diff<60)return'এইমাত্র';
  if(diff<3600)return Math.floor(diff/60)+'m';
  if(diff<86400)return Math.floor(diff/3600)+'h';
  if(diff<604800)return Math.floor(diff/86400)+'d';
  return d.toLocaleDateString('bn-BD',{day:'numeric',month:'short'});
}
function escapeHtml(s){if(s===undefined||s===null)return'';return String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function escapeAttr(s){return String(s||'').replace(/'/g,"\\'").replace(/"/g,'&quot;');}

// Request notification permission
if('Notification' in window){
  document.addEventListener('click',()=>{
    if(Notification.permission==='default')Notification.requestPermission();
  },{once:true});
}
