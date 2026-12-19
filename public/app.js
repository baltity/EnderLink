const $ = s => document.querySelector(s);
let mode = "login", currentUser = null, servers = [];
async function api(url, options={}) {
  const response = await fetch(url,{credentials:"same-origin",headers:{"Content-Type":"application/json",...(options.headers||{})},...options});
  const data = await response.json().catch(()=>({}));
  if (!response.ok) throw new Error(data.error || "Request failed.");
  return data;
}
function toast(message){const el=$("#toast");el.textContent=message;el.classList.add("show");setTimeout(()=>el.classList.remove("show"),2600)}
function showAuth(){ $("#auth-view").classList.remove("hidden");$("#dashboard").classList.add("hidden");$("#logout").classList.add("hidden"); }
function showDashboard(){ $("#auth-view").classList.add("hidden");$("#dashboard").classList.remove("hidden");$("#logout").classList.remove("hidden");$("#user-email").textContent=currentUser.email;loadServers(); }
function setMode(next){mode=next;document.querySelectorAll(".tab").forEach(b=>b.classList.toggle("selected",b.dataset.mode===mode));$("#auth-submit").textContent=mode==="login"?"Sign in":"Create account";$("#auth-form input[name=password]").autocomplete=mode==="login"?"current-password":"new-password";$("#auth-error").textContent=""}
document.querySelectorAll(".tab").forEach(b=>b.addEventListener("click",()=>setMode(b.dataset.mode)));
$("#auth-form").addEventListener("submit",async e=>{e.preventDefault();const form=new FormData(e.currentTarget);$("#auth-error").textContent="";try{const data=await api("/api/auth/"+mode,{method:"POST",body:JSON.stringify({email:form.get("email"),password:form.get("password")})});currentUser=data.user;showDashboard()}catch(err){$("#auth-error").textContent=err.message}});
$("#logout").addEventListener("click",async()=>{await api("/api/auth/logout",{method:"POST",body:"{}"});currentUser=null;showAuth()});
async function loadServers(){try{const data=await api("/api/servers");servers=data.servers;renderServers()}catch(e){toast(e.message)}}
function renderServers(){
 $("#total-count").textContent=servers.length;$("#online-count").textContent=servers.filter(s=>s.online).length;$("#shared-count").textContent=servers.filter(s=>s.role!=="owner").length;
 $("#empty-state").classList.toggle("hidden",servers.length>0);
 $("#server-list").innerHTML=servers.map(s=>`<article class="server-card"><div class="card-head"><div><h3>${escapeHtml(s.name)}</h3><div class="address">${escapeHtml(s.host)}:${s.port}</div></div><span class="pill ${s.online?"online":"offline"}">${s.online?"● Agent online":"○ Agent offline"}</span></div><div class="card-meta"><span>Role: ${s.role}</span><span>${s.lastSeen?"Last seen "+new Date(s.lastSeen).toLocaleString():"No heartbeat yet"}</span></div><div class="card-actions"><button data-action="pair" data-id="${s.id}">Pair agent</button>${s.role==="owner"?`<button data-action="share" data-id="${s.id}">Share access</button><button data-action="delete" data-id="${s.id}" class="danger">Delete</button>`:""}</div></article>`).join("");
}
function escapeHtml(v){return String(v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]))}
$("#server-list").addEventListener("click",async e=>{const b=e.target.closest("button[data-action]");if(!b)return;const s=servers.find(x=>x.id===b.dataset.id);if(!s)return;
 if(b.dataset.action==="pair"){try{const d=await api("/api/servers/"+s.id+"/regenerate-token",{method:"POST",body:"{}"});$("#pairing-token").value=d.pairingToken;$("#token-dialog").showModal()}catch(err){toast(err.message)}}
 if(b.dataset.action==="share"){$("#share-form [name=serverId]").value=s.id;$("#share-dialog").showModal()}
 if(b.dataset.action==="delete"&&confirm("Delete "+s.name+" from EnderLink?")){try{await api("/api/servers/"+s.id,{method:"DELETE"});toast("Server deleted");loadServers()}catch(err){toast(err.message)}}
});
function openAdd(){$("#add-dialog").showModal()}$("#add-open").addEventListener("click",openAdd);$("#empty-add").addEventListener("click",openAdd);
document.querySelectorAll("[data-close]").forEach(b=>b.addEventListener("click",()=>b.closest("dialog").close()));
$("#add-form").addEventListener("submit",async e=>{e.preventDefault();const f=new FormData(e.currentTarget);try{const d=await api("/api/servers",{method:"POST",body:JSON.stringify({name:f.get("name"),host:f.get("host"),port:Number(f.get("port"))})});e.currentTarget.reset();$("#add-dialog").close();$("#pairing-token").value=d.pairingToken;$("#token-dialog").showModal();toast("Server created");loadServers()}catch(err){toast(err.message)}});
$("#share-form").addEventListener("submit",async e=>{e.preventDefault();const f=new FormData(e.currentTarget);try{await api("/api/servers/"+f.get("serverId")+"/shares",{method:"POST",body:JSON.stringify({email:f.get("email"),role:f.get("role")})});$("#share-dialog").close();e.currentTarget.reset();toast("Access shared");}catch(err){toast(err.message)}});
$("#copy-token").addEventListener("click",async()=>{await navigator.clipboard.writeText($("#pairing-token").value);toast("Pairing token copied")});
async function init(){try{const d=await api("/api/auth/me");currentUser=d.user;showDashboard()}catch{showAuth()}}
init();setInterval(()=>{if(currentUser)loadServers()},30000);