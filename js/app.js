/* MC PRESTAMOS · lógica de la app (API Node.js + PostgreSQL/Neon) */
const $=s=>document.querySelector(s);
const r2=v=>Math.round((v+Number.EPSILON)*100)/100;
const S=v=>"S/ "+(+v||0).toLocaleString("es-PE",{minimumFractionDigits:2,maximumFractionDigits:2});
const iso=(d=new Date())=>d.getFullYear()+"-"+String(d.getMonth()+1).padStart(2,"0")+"-"+String(d.getDate()).padStart(2,"0");
const dmy=s=>s?s.split("-").reverse().join("/"):"-";
const utc=s=>{const[a,b,c]=s.split("-").map(Number);return Date.UTC(a,b-1,c)};
const diff=(a,b)=>Math.round((utc(b)-utc(a))/864e5);
function addM(s,n=1){const m0=String(s||"").slice(0,10).match(/^(\d{4})-(\d{2})-(\d{2})$/);if(!m0)return iso();const y=+m0[1],m=+m0[2],d=+m0[3],t=m-1+n,Y=y+Math.floor(t/12),M=((t%12)+12)%12;const mx=new Date(Date.UTC(Y,M+1,0)).getUTCDate();const dt=new Date(Date.UTC(Y,M,Math.min(d,mx)));return Number.isNaN(dt.getTime())?iso():dt.toISOString().slice(0,10)}
const esc=t=>String(t??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const NAMES={activo:"Activo",renovado:"Renovado",por_vencer:"Por vencer",vencido:"Vencido",pagado:"Pagado"};
const CATS={interes:"Interés",capital_e_interes:"Capital e interés",pago_por_partes:"Por partes",cancelacion_anticipada:"Cancel. anticipada",cancelacion_total:"Cancel. total"};
const normKey=t=>String(t||"").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/\s+/g," ").trim();
const clientKeyOf=l=>{const nm=normKey((l.firstName||"")+" "+(l.lastName||""));const dn=String(l.dni||"").trim();return nm+"|"+(dn==="00000000"||!dn?"00000000_"+nm:dn)};
const loansByClientKey=ckey=>DB.loans.filter(l=>clientKeyOf(l)===ckey);

/* ===================== API / Estado / Sincronización ===================== */
const cfg=window.MCP_CONFIG||{};
const API_BASE=(cfg.API_BASE||"/api").replace(/\/+$/,"");
const TOKEN_KEY="mcp_token";
let ME=null,recovery=false;
function emptyDB(){return{loans:[],payments:[],expenses:[],capital:0}}
const nid=p=>p+Date.now().toString(36)+Math.random().toString(36).slice(2,6);
const okMail=t=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t);

function getToken(){try{return localStorage.getItem(TOKEN_KEY)||""}catch(e){return""}}
function setToken(t){try{if(t)localStorage.setItem(TOKEN_KEY,t);else localStorage.removeItem(TOKEN_KEY)}catch(e){}}

async function api(path,opts={}){
 const headers={"Content-Type":"application/json",...(opts.headers||{})};
 const tok=getToken();
 if(tok)headers.Authorization="Bearer "+tok;
 const res=await fetch(API_BASE+path,{...opts,headers});
 const data=await res.json().catch(()=>({}));
 if(!res.ok)throw new Error(data.error||"Error HTTP "+res.status);
 return data;
}

function errMsg(x){const m=(x&&x.message)||String(x||"");
 if(/correo o contraseña|inválid/i.test(m))return"Correo o contraseña incorrectos.";
 if(/ya tiene cuenta/i.test(m))return"Ese correo ya tiene cuenta. Inicia sesión.";
 if(/3 usuarios/i.test(m))return"Límite máximo de 3 usuarios alcanzado.";
 if(/does not exist|relation .* does not exist/i.test(m))return"Faltan las tablas en la base de datos: revisa el schema SQL.";
 if(/Failed to fetch|NetworkError|Load failed/i.test(m))return"Sin conexión con el servidor. Revisa tu internet.";
 return m||"Ocurrió un error inesperado."}

/* Tablas: objeto de la app <-> fila en BD */
const TBL={
 loans:{t:"loans",
  to:l=>({id:l.id,number:l.number==null?"":String(l.number),first_name:l.firstName||"",last_name:l.lastName||"",dni:String(l.dni||""),phone:l.phone||"",amount:r2(+l.amount||0),monthly_rate:+l.monthlyRate||0,early_rate:+l.earlyRate||0,delivery_date:l.deliveryDate,due_date:l.dueDate,notes:l.notes||"",partners:l.partners||[],created_at:l.createdAt||(l.deliveryDate+"T12:00:00.000Z")}),
  from:r=>({id:r.id,number:r.number==null?"":String(r.number),createdAt:r.created_at,firstName:r.first_name,lastName:r.last_name,dni:r.dni,phone:r.phone||"",amount:+r.amount,monthlyRate:+r.monthly_rate,earlyRate:+r.early_rate,deliveryDate:r.delivery_date,dueDate:r.due_date,notes:r.notes||"",partners:r.partners||[],partnerUids:[...new Set((r.partners||[]).map(p=>p.uid).filter(Boolean))]})},
 payments:{t:"payments",
  to:p=>({id:p.id,loan_id:p.loanId,date:p.date,amount:r2(+p.amount||0),principal_portion:r2(+p.principalPortion||0),interest_portion:r2(+p.interestPortion||0),category:p.category||"interes",method:p.method||"Efectivo",extended_due_date:p.extendedDueDate||null,created_at:p.createdAt||(p.date+"T12:00:00.000Z")}),
  from:r=>({id:r.id,loanId:r.loan_id,date:r.date,amount:+r.amount,principalPortion:+r.principal_portion,interestPortion:+r.interest_portion,category:r.category,method:r.method,createdAt:r.created_at,...(r.extended_due_date?{extendedDueDate:r.extended_due_date}:{})})},
 expenses:{t:"expenses",
  to:e=>({id:e.id,date:e.date,description:e.description||"",category:e.category||"",amount:r2(+e.amount||0)}),
  from:r=>({id:r.id,date:r.date,description:r.description,category:r.category,amount:+r.amount})}
};
const KEYS=["loans","payments","expenses"];
let DB=emptyDB(),SNAP={loans:new Map(),payments:new Map(),expenses:new Map(),capital:0};
function makeSnap(){const s={capital:DB.capital};KEYS.forEach(k=>{s[k]=new Map(DB[k].map(x=>[x.id,JSON.stringify(TBL[k].to(x))]))});return s}

/* Estado visible de guardado (☁ en la cabecera) */
let syncing=false,again=false,unsaved=false,errShown=false,lastLoad=Date.now();
function cloud(st,msg){const c=document.querySelector("#cloud");if(!c)return;
 c.className="cloud"+(st==="err"?" err":"");
 c.textContent=st==="sync"?"☁ Guardando…":st==="ok"?"☁ Guardado":st==="err"?"⚠ Sin guardar · reintentar":"";c.title=msg||""}

/* La app sigue mutando DB y llamando save(); aquí se sube solo lo que cambió */
const save=()=>{sync()};
async function sync(){unsaved=true;if(!ME||!getToken())return;if(syncing){again=true;return}
 syncing=true;cloud("sync");
 try{do{again=false;await pushDiff()}while(again);unsaved=false;errShown=false;cloud("ok")}
 catch(x){cloud("err",errMsg(x));if(!errShown){errShown=true;say("No se pudo guardar en la nube: "+errMsg(x)+" Tus cambios siguen en pantalla; toca ☁ para reintentar.")}}
 finally{syncing=false}}

async function pushDiff(){
 const cur={};KEYS.forEach(k=>{cur[k]=new Map(DB[k].map(x=>[x.id,JSON.stringify(TBL[k].to(x))]))});
 const upserts={loans:[],payments:[],expenses:[]},deletes={loans:[],payments:[],expenses:[]};
 const appliedUp={loans:[],payments:[],expenses:[]},appliedDel={loans:[],payments:[],expenses:[]};

 for(const k of KEYS){
  const ids=[];
  cur[k].forEach((s,id)=>{if(SNAP[k].get(id)!==s)ids.push(id)});
  if(ids.length){
   upserts[k]=ids.map(id=>JSON.parse(cur[k].get(id)));
   appliedUp[k]=ids;
  }
 }
 for(const k of ["payments","expenses","loans"]){
  const del=[...SNAP[k].keys()].filter(id=>!cur[k].has(id));
  if(del.length){
   deletes[k]=del;
   appliedDel[k]=del;
  }
 }
 const capChanged=DB.capital!==SNAP.capital;
 const profile=capChanged?{name:ME.name||"",avatar:ME.avatar||null,capital:DB.capital||0}:null;

 if(!appliedUp.loans.length&&!appliedUp.payments.length&&!appliedUp.expenses.length&&
    !appliedDel.loans.length&&!appliedDel.payments.length&&!appliedDel.expenses.length&&!profile)return;

 await api("/sync",{method:"POST",body:JSON.stringify({upserts,deletes,profile})});

 KEYS.forEach(k=>{
  appliedUp[k].forEach(id=>SNAP[k].set(id,cur[k].get(id)));
  appliedDel[k].forEach(id=>SNAP[k].delete(id));
 });
 if(capChanged)SNAP.capital=DB.capital||0;
}

async function pushProfile(strict){
 const cap=DB.capital||0;
 try{
  await api("/sync",{method:"POST",body:JSON.stringify({profile:{name:ME.name||"",avatar:ME.avatar||null,capital:cap}})});
  SNAP.capital=cap;
 }catch(err){
  if(strict)throw err;
  cloud("err",errMsg(err));
 }
}

async function loadAll(){
 const d=await api("/data",{method:"GET"});
 const p=d.profile||{};
 if(p.name)ME.name=p.name;
 if(p.avatar)ME.avatar=p.avatar;else delete ME.avatar;
 DB={
  loans:(d.loans||[]).map(TBL.loans.from),
  payments:(d.payments||[]).map(TBL.payments.from),
  expenses:(d.expenses||[]).map(TBL.expenses.from),
  capital:+p.capital||0
 };
 applyServerSocios(d.socios||[]);
 SNAP=makeSnap();lastLoad=Date.now();
}

function split({amount,category,remP,remI}){
 amount=r2(amount);remP=r2(Math.max(0,remP));remI=r2(Math.max(0,remI));
 if(category==="interes"){if(amount<=remI||remP<=0)return{p:0,i:amount};return{i:remI,p:r2(amount-remI)}}
 if(category==="pago_por_partes"){const p=r2(Math.min(amount,remP));return{p,i:r2(Math.max(0,amount-p))}}
 const i=r2(Math.min(amount,remI));const p=r2(Math.max(0,amount-i));
 if(p>remP&&remP>0)return{p:remP,i:r2(i+p-remP)};return{p,i}}

function summary(loan,today=iso(),warn=3,ex=null){
 const ps=DB.payments.filter(p=>p.loanId===loan.id&&p.id!==ex).sort((a,b)=>a.date.localeCompare(b.date)||(a.createdAt||"").localeCompare(b.createdAt||""));
 const pp=r2(ps.reduce((a,p)=>a+p.principalPortion,0)),ip=r2(ps.reduce((a,p)=>a+p.interestPortion,0));
 const remP=r2(Math.max(0,loan.amount-pp));
 const early=ps.some(p=>p.category==="cancelacion_anticipada");
 let cp=loan.amount,cm=r2(cp*loan.monthlyRate/100),ce=r2(cp*loan.earlyRate/100),ci=0,ren=0,last=null;
 for(const p of ps){ci=r2(ci+p.interestPortion);cp=r2(Math.max(0,cp-p.principalPortion));
  const only=p.category==="interes"&&p.principalPortion<=.01&&p.interestPortion>0;
  if(!early&&cp>.01&&(p.extendedDueDate||(only&&(cm<=0||ci+.01>=cm)))){ren++;last=p.date;ci=r2(Math.max(0,ci-cm));cm=r2(cp*loan.monthlyRate/100);ce=r2(cp*loan.earlyRate/100)}}
 const due=ren>0?addM(loan.dueDate,ren):loan.dueDate;
 const days=diff(today,due);
 const target=early?ce:cm;
 const pendDue=r2(Math.max(0,remP+Math.max(0,target-ci)));
 const pendEarly=r2(Math.max(0,remP+ce-ci));

 const paid=remP<=.01&&ci+.01>=(early?ce:cm);
 const renewed=!paid&&ren>0;
 const st=paid?"pagado":days<0?"vencido":days<=warn?"por_vencer":renewed?"renovado":"activo";
 const hasPartialPayment=!paid&&ps.some(p=>p.category==="pago_por_partes")&&pendDue>0;
 const partialRemaining=hasPartialPayment?pendDue:0;
 return{cm,ce,loan,name:(loan.firstName+" "+loan.lastName).trim(),due,days,st,pp,ip,total:r2(pp+ip),cancelDate:paid&&ps.length?ps[ps.length-1].date:"",remP:paid?0:remP,
  remI:paid?0:r2(Math.max(0,cm-ci)),remIE:paid?0:r2(Math.max(0,ce-ci)),pendDue:paid?0:pendDue,pendEarly:paid?0:pendEarly,ren,count:ps.length,hasPartialPayment,partialRemaining}}

let tab="resumen",q="",fil="todos";
const TABS=[["resumen","Resumen"],["prestamos","Préstamos"],["calendario","Calendario"],["historial","Historial"],["gastos","Gastos"],["stats","Estadísticas"],["socios","Socios"]];
function render(){
 $("#tabs").innerHTML=TABS.map(([k,l])=>`<button class="${tab===k?"on":""}" data-tab="${k}">${l}</button>`).join("");
 $("#sideTabs").innerHTML=$("#tabs").innerHTML;
 const sums=DB.loans.map(l=>summary(l));
 $("#view").innerHTML=({resumen:vResumen,prestamos:vPrestamos,calendario:vCalendario,perfil:vPerfil,socios:vSocios,historial:vHistorial,gastos:vGastos,stats:vStats})[tab](sums);
 calcRem(sums);alertsOnce();refreshClient();
}
const normN=t=>String(t||"").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"").trim();
function myShare(l){const ps=l.partners;if(!ps||!ps.length)return 1;const me=ACC()||{};
 const hit=ps.find(p=>p.uid?(me.uid&&p.uid===me.uid):[me.name,me.user].some(n=>n&&normN(n)===normN(p.name)));
 return hit?(Number(hit.pct)||0)/100:0}
const sharesMap=()=>{const m={};DB.loans.forEach(l=>{m[l.id]=myShare(l)});return m};
let sharedDelta=()=>0;
const saldoMine=()=>r2(saldoLocal()+sharedDelta());
const shText=l=>{const f=myShare(l);return Math.round(f*10000)/100+" % · "+S(r2(l.amount*f))};

/* Numeración XXX-001: 3 últimos dígitos del DNI + correlativo de 3 dígitos */
const dniSuffix3=dni=>{
 const digits=String(dni||"").replace(/\D/g,"");
 return digits.slice(-3).padStart(3,"0");
};
function nextNumber(dni=""){
 const pref=dniSuffix3(dni);
 let maxSeq=0;
 DB.loans.forEach(l=>{
  const raw=String(l.number||"").trim();
  const m=raw.match(/^(\d{3})-?(\d{3})$/);
  if(m&&m[1]===pref){
   const seq=parseInt(m[2],10)||0;
   if(seq>maxSeq)maxSeq=seq;
  }
 });
 return pref+String(maxSeq+1).padStart(3,"0");
}
const codeOf=l=>{
 const raw=String(l.number||"").trim();
 if(!raw)return"";
 if(/^\d{3}-\d{3}$/.test(raw))return "N° "+raw.replace("-","");
 return "N° "+raw.padStart(6,"0");
};
function ensureNumbers(){
 let ch=false;
 const sorted=DB.loans.filter(l=>!String(l.number||"").trim()).sort((a,b)=>String(a.createdAt||a.deliveryDate).localeCompare(String(b.createdAt||b.deliveryDate)));
 sorted.forEach(l=>{l.number=nextNumber(l.dni);ch=true});
 if(ch)save();
}

function partnersOf(l){return l.partners&&l.partners.length?l.partners:[{name:(ACC()||{name:"Yo"}).name,pct:100}]}
function partnersHTML(sums){if(!sums.some(x=>(x.loan.partners||[]).length>1))return"";
 const m={};sums.forEach(x=>partnersOf(x.loan).forEach(p=>{const k=normKey(p.name),o=m[k]||(m[k]={n:p.name,cap:0,inc:0,pend:0,inv:0}),f=p.pct/100;o.inv+=x.loan.amount*f;if(x.st!=="pagado"){o.cap+=x.remP*f;o.pend+=x.pendDue*f}o.inc+=x.ip*f}));
 return `<h3>Socios</h3><div class="card tablewrap"><table><tr><th>Socio</th><th>Aportó (total)</th><th>Capital en la calle</th><th>Por cobrar</th><th>Intereses cobrados</th></tr>${Object.values(m).sort((a,b)=>b.inv-a.inv).map(o=>`<tr><td>${esc(o.n)}</td><td>${S(r2(o.inv))}</td><td>${S(r2(o.cap))}</td><td>${S(r2(o.pend))}</td><td class="pos">${S(r2(o.inc))}</td></tr>`).join("")}</table></div>`}
function vResumen(sums){
 const act=sums.filter(s=>s.st!=="pagado"),mk=iso().slice(0,7),sm=a=>r2(a.reduce((x,y)=>x+y,0));
 const SH=sharesMap(),pS=p=>p.amount*(SH[p.loanId]??1),lS=l=>l.amount*SH[l.id];
 const ing=sm(DB.payments.map(pS)),otor=sm(DB.loans.map(lS)),gas=sm(DB.expenses.map(e=>e.amount));
 const inM=a=>a.filter(x=>(x.date||x.deliveryDate).slice(0,7)===mk);
 const ingM=sm(inM(DB.payments).map(pS)),otorM=sm(inM(DB.loans).map(lS)),gasM=sm(inM(DB.expenses).map(e=>e.amount));
 const saldo=saldoMine();
 const kp=[["Monto prestado (tu parte)",S(otor),""],["Capital en la calle",S(sm(act.map(s=>s.remP*(SH[s.loan.id]??1)))),"por cobrar de préstamos activos"],
 ["Ingresos del mes",S(ingM),"pagos recibidos"],["Egresos del mes",S(r2(otorM+gasM)),`prestado ${S(otorM)} + gastos ${S(gasM)}`],["Préstamos activos",act.length,""]];
 const prox=act.filter(x=>x.days<=1).sort((a,b)=>a.days-b.days);
 return `<div class="grid"><div class="card kpi"><small>Capital disponible</small><b>${S(saldo)}</b><small>Aportado ${S(DB.capital)} · baja con cada préstamo y sube con los cobros</small><div><button class="btn sm" id="capAdd" style="margin-top:6px">+ Agregar capital</button></div></div>
 ${kp.map(([l,v,n])=>`<div class="card kpi"><small>${l}</small><b>${v}</b>${n?`<small>${n}</small>`:""}</div>`).join("")}</div>
 <h3>Por cobrar</h3>${prox.length?`<div class="card tablewrap"><table><tr><th>Cliente</th><th>Fecha</th><th>Estado</th><th>Interés pendiente</th><th>Total al vencer</th></tr>
 ${prox.map(s=>`<tr><td>${esc(s.name)}</td><td>${dmy(s.due)}</td><td><span class="badge ${s.st}">${remTxt(s)}</span></td><td>${S(s.remI)}</td><td><b>${S(s.pendDue)}</b></td></tr>`).join("")}</table></div>`:`<div class="card empty">Nada por cobrar hoy ni mañana.</div>`}${partnersHTML(sums)}`}
const remTxt=s=>s.days<0?`Vencido hace ${-s.days} día(s)`:s.days===0?"Vence hoy":s.days===1?"Vence mañana":`Vence en ${s.days} días`;
let REM=[];
function calcRem(sums){REM=sums.filter(s=>s.st!=="pagado"&&s.days<=3).sort((a,b)=>a.days-b.days);$("#bn").textContent=REM.length}
function front(){const h=$("#toasts");try{if(h.hidePopover)h.hidePopover();if(h.showPopover)h.showPopover()}catch(e){}}
function say(text,undo){const d=document.createElement("div");d.className="toast";d.innerHTML=`<div style="flex:1">${esc(text)}</div>${undo?'<button class="und">Deshacer</button>':""}<button aria-label="Cerrar">✕</button>`;
 d.querySelector("button[aria-label]").onclick=()=>d.remove();if(undo)d.querySelector(".und").onclick=()=>{undo();d.remove()};$("#toasts").append(d);front();setTimeout(()=>d.remove(),undo?9000:5000)}
function ntf(s){return s.days===1?{t:"🔔 Cobro programado para mañana",b:`Mañana vence el préstamo de ${s.name}. Monto a cobrar: ${S(s.pendDue)}.`}:{t:"💰 Hoy toca cobrar",b:`Hoy vence el préstamo de ${s.name} por ${S(s.pendDue)}.`}}
function sysNotify(t,b){try{new Notification(t,{body:b,icon:ICON,badge:ICON,tag:"mcp-"+t})}catch(e){try{navigator.serviceWorker.getRegistration().then(r=>r&&r.showNotification(t,{body:b,icon:ICON,badge:ICON}))}catch(x){}}}
function toast(t,b,bad){const d=document.createElement("div");d.className="toast"+(bad?" bad":"");d.innerHTML=`<img src="${LOGO}" alt=""><div style="flex:1"><small>MC PRESTAMOS</small><b>${esc(t)}</b><div>${esc(b)}</div></div><button aria-label="Cerrar">✕</button>`;d.querySelector("button").onclick=()=>d.remove();$("#toasts").append(d);front()}
const SHOWN=new Set();
function alertsOnce(){let done=[];const k="mcp_n_"+iso();try{done=JSON.parse(localStorage.getItem(k)||"[]")}catch(e){}
 REM.filter(s=>s.days===0||s.days===1).forEach(s=>{const key=s.loan.id+":"+s.days,n=ntf(s);
  if(!SHOWN.has(key)&&$("#auth").hidden){SHOWN.add(key);toast(n.t,n.b,s.days===0)}
  if(!done.includes(key)&&window.Notification&&Notification.permission==="granted"){done.push(key);sysNotify(n.t,n.b)}});
 try{localStorage.setItem(k,JSON.stringify(done))}catch(e){}}
const FC={dk:"#0F172A",bar:"#2B384A",lab:"#7A94B0",val:"#E8EDF0",bd:"#CCD6E0",bd2:"#E3E8F0",gy:"#64748B",md:"#475569",gn:"#047857",lt:"#F7FAFC",dk2:"#334155",rd:"#B91C1C",wh:"#FFFFFF"};
const CATF={interes:"Interés",capital_e_interes:"Capital e interés",pago_por_partes:"Pago por partes",cancelacion_anticipada:"Cancelación anticipada",cancelacion_total:"Cancelación total"};
function fichaPages(s){
 const l=s.loan,ps=DB.payments.filter(p=>p.loanId===l.id).sort((a,b)=>a.date.localeCompare(b.date)||(a.createdAt||"").localeCompare(b.createdAt||"")),paid=s.st==="pagado";
 const X0=39.69,X1=555.59,LW=.567,tr=(t,n)=>String(t||"").length>n?String(t).slice(0,n-1)+"…":String(t||"");
 const pgs=[];let cur=[];pgs.push(cur);
 const R=(x,y,w,h,fill,stroke)=>cur.push({t:"r",x,y,w,h,fill,stroke,lw:LW}),RR=(x,y,w,h,fill,stroke)=>cur.push({t:"rr",x,y,w,h,r:5.7,fill,stroke,lw:LW});
 const L=(x1,y1,x2,y2,c)=>cur.push({t:"l",x1,y1,x2,y2,c,lw:LW}),T=(x,y,str,size,bold,c,al)=>cur.push({t:"t",x,y,s:str,size,bold,c,al:al||"l"}),I=(src,x,y,w,h)=>cur.push({t:"i",src,x,y,w,h});
 RR(X0,39.7,X1-X0,62.3,FC.wh,FC.bd);I(FI.logo,51.02,52.44,52.55,36.85);I(FI.title,113.5,54.43,126.54,13.04);
 T(113.5,83.91,"Comprobante de Ficha de Préstamo"+(l.number?" · "+codeOf(l):""),8.5,0,FC.gy);
 T(544.8,57.26,"Entrega: "+dmy(l.deliveryDate),7.8,1,FC.gy,"r");
 paid?T(544.86,72,"Cancelado: "+dmy(s.cancelDate),8.5,1,FC.gn,"r"):T(544.86,72,"Vence: "+dmy(s.due),8.5,1,FC.dk,"r");
 T(544.7,86.74,"Estado: "+NAMES[s.st],8,0,FC.md,"r");
 const bar=(x,t)=>{R(x,116.22,250.86,20.41,FC.bar,FC.bd);T(x+125.43,116.22+10.205+3.69,t,8.5,1,FC.wh,"c")};
 const tbl=(x,w,lw0,top,H,rows)=>{const h=H/rows.length;rows.forEach((r,i)=>{const y=top+i*h;
  R(x,y,lw0,h,FC.lab,FC.bd);R(x+lw0,y,w-lw0,h,FC.val,FC.bd);T(x+7.09,y+h/2+3.1,r[0],7.9,1,FC.dk);
  T(r[2]==="r"?x+w-6.88:r[2]==="c"?x+lw0+(w-lw0)/2:x+lw0+7.09,y+h/2+3.1,r[1],8.2,r[3]?1:0,FC.dk,r[2]||"l")})};
 bar(X0,"SOLICITANTE");bar(304.72,"MONTO SOLICITADO");
 tbl(X0,250.86,96.37,136.63,79.37,[["NOMBRES",tr(l.firstName,34)],["APELLIDOS",tr(l.lastName,34)],["DNI",l.dni],["CELULAR",tr(l.phone,20)||"—"]]);
 tbl(304.72,250.87,113.39,136.63,79.37,[["Monto",S(l.amount),"r"],["Interés mensual",l.monthlyRate+"%","c"],["Interés anticipado",l.earlyRate+"%","c"]]);
 const lr=[["Fecha de Entrega",dmy(l.deliveryDate),"c",1],["Fecha Límite",dmy(s.due),"c"]];if(paid)lr.push(["Fecha Cancelación",dmy(s.cancelDate),"c"]);
 const rr=[["Interés por mes",S(s.cm),"r",1],["Interés antes del mes",S(s.ce),"r"]];
 const H2=Math.max(lr.length,rr.length)*21.26;
 tbl(X0,250.86,107.71,227.34,H2,lr);tbl(304.72,250.87,119.06,227.34,H2,rr);
 const sy=227.34+H2+14.18,n=4,cw=(X1-X0)/n;
 RR(X0,sy,X1-X0,59.5,FC.lt,FC.bd);
 const cols=[["Capital pendiente",S(s.remP),FC.dk,9.8],["Total pagado",S(s.total),FC.gn,9.8],[`Si paga antes (${l.earlyRate}%)`,S(s.pendEarly),FC.gn,7.8],[`Saldo al vencimiento (${l.monthlyRate}%)`,S(s.pendDue),FC.dk,9.8]];
 cols.forEach((c,i)=>{const x=X0+cw*i;if(i)L(x,sy+8.5,x,sy+51.01,FC.bd2);T(x+9.92,sy+17,c[0],7.2,0,FC.gy);T(x+9.92,sy+34.57,c[1],c[3],1,c[2])});
 const ty=sy+59.5+25.53;
 T(X0,ty,`Registro detallado de pagos recibidos (${ps.length})`,9.5,1,FC.dk);T(556.09,ty,"Interés cobrado: "+S(s.ip),8,0,FC.gy,"r");
 const cx={cap:412.6,int:480.6,tot:548.7};
 const thead=y=>{R(X0,y,X1-X0,19.85,FC.lt,FC.bd);const b=y+13.61,h=(x,t,al)=>T(x,b,t,7.8,1,FC.md,al);h(46.77,"Fecha");h(114.8,"Concepto");h(290.55,"Medio");h(cx.cap,"Capital","r");h(cx.int,"Interés","r");h(cx.tot,"Total","r")};
 let y=ty+8.5;thead(y);y+=19.85;
 const next=()=>{cur=[];pgs.push(cur);y=40;thead(y);y+=19.85};
 if(!ps.length){L(X0,y,X0,y+19.84,FC.bd2);L(X1,y,X1,y+19.84,FC.bd2);L(X0,y+19.84,X1,y+19.84,FC.bd2);T((X0+X1)/2,y+13.04,"Sin pagos registrados",7.8,0,FC.gy,"c");y+=19.84}
 ps.forEach(p=>{if(y+19.85>780)next();const b=y+13.04;
  L(X0,y,X0,y+19.84,FC.bd2);L(X1,y,X1,y+19.84,FC.bd2);L(X0,y+19.84,X1,y+19.84,FC.bd2);
  T(46.77,b,dmy(p.date),7.8,0,FC.dk);T(114.8,b,CATF[p.category]||p.category,7.8,1,FC.dk);T(290.55,b,tr(p.method,24),7.8,0,FC.md);
  T(cx.cap,b,S(p.principalPortion),7.8,0,FC.dk2,"r");T(cx.int,b,S(p.interestPortion),7.8,0,FC.gn,"r");T(cx.tot,b,S(p.amount),7.8,1,FC.dk,"r");y+=19.85});
 if(ps.length){if(y+21.26>780)next();const b=y+14.17,sm=k=>ps.reduce((a,p)=>a+(p[k]||0),0);
  R(X0,y,X1-X0,21.26,FC.lt,FC.bd);T(46.77,b,"TOTAL COBRADO",8,1,FC.dk);T(cx.cap,b,S(sm("principalPortion")),8,1,FC.dk,"r");T(cx.int,b,S(sm("interestPortion")),8,1,FC.gn,"r");T(cx.tot,b,S(sm("amount")),8,1,FC.dk,"r")}
 pgs.forEach((ops,i)=>{cur=ops;L(X0,802.2,X1,802.2,FC.bd2);T(X0,814.96,"Documento emitido el "+dmy(iso())+" · MC PRESTAMOS",7.5,0,FC.gy);if(pgs.length>1)T(X1,814.96,`Página ${i+1} de ${pgs.length}`,7.5,0,FC.gy,"r")});
 return pgs}
function svgOp(o){const a=v=>v||"none";switch(o.t){
 case"r":return `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" fill="${a(o.fill)}" stroke="${a(o.stroke)}" stroke-width="${o.lw}"/>`;
 case"rr":return `<rect x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" rx="${o.r}" fill="${a(o.fill)}" stroke="${a(o.stroke)}" stroke-width="${o.lw}"/>`;
 case"l":return `<line x1="${o.x1}" y1="${o.y1}" x2="${o.x2}" y2="${o.y2}" stroke="${o.c}" stroke-width="${o.lw}"/>`;
 case"t":return `<text x="${o.x}" y="${o.y}" font-size="${o.size}" font-weight="${o.bold?700:400}" fill="${o.c}" text-anchor="${{l:"start",r:"end",c:"middle"}[o.al]}">${esc(o.s)}</text>`;
 case"i":return `<image href="${o.src}" x="${o.x}" y="${o.y}" width="${o.w}" height="${o.h}" preserveAspectRatio="none"/>`}return ""}
const svgPages=pgs=>pgs.map(ops=>`<div class="pg"><svg viewBox="0 0 595.28 841.89" xmlns="http://www.w3.org/2000/svg" style="display:block;width:100%;height:auto;background:#fff;font-family:Helvetica,Arial,sans-serif">${ops.map(svgOp).join("")}</svg></div>`).join("");
const rgb=h=>[1,3,5].map(i=>parseInt(h.slice(i,i+2),16));
function pdfOp(d,o){
 if(o.t==="t"){d.setFont("helvetica",o.bold?"bold":"normal");d.setFontSize(o.size);d.setTextColor(...rgb(o.c));d.text(o.s,o.x,o.y,{align:{l:"left",r:"right",c:"center"}[o.al]});return}
 if(o.t==="i"){d.addImage(o.src,"JPEG",o.x,o.y,o.w,o.h);return}
 if(o.t==="l"){d.setDrawColor(...rgb(o.c));d.setLineWidth(o.lw);d.line(o.x1,o.y1,o.x2,o.y2);return}
 const f=o.fill,st=o.stroke;if(f)d.setFillColor(...rgb(f));if(st){d.setDrawColor(...rgb(st));d.setLineWidth(o.lw)}
 const m=f&&st?"FD":f?"F":"S";o.t==="rr"?d.roundedRect(o.x,o.y,o.w,o.h,o.r,o.r,m):d.rect(o.x,o.y,o.w,o.h,m)}
const ficha=s=>`<div class="fh">
<div class="fb"><h4>SOLICITANTE</h4><div class="fr"><span>NOMBRES</span><div>${esc(s.loan.firstName)}</div></div><div class="fr"><span>APELLIDOS</span><div>${esc(s.loan.lastName)}</div></div><div class="fr"><span>DNI</span><div>${esc(s.loan.dni)}</div></div></div>
<div class="fb"><h4>MONTO SOLICITADO</h4><div class="fr"><span>Monto</span><div>${S(s.loan.amount)}</div></div><div class="fr"><span>Interés</span><div>${s.loan.monthlyRate}%</div></div><div class="fr"><span>Interés</span><div>${s.loan.earlyRate}%</div></div></div>
<div class="fb"><div class="fr"><span>Fecha de Entrega</span><div>${dmy(s.loan.deliveryDate)}</div></div><div class="fr"><span>Fecha Límite</span><div>${dmy(s.due)}</div></div></div>
<div class="fb"><div class="fr"><span>Interés a Pagar por mes</span><div>${S(s.cm)}</div></div><div class="fr"><span>Interés a Pagar antes de cumplirse el mes</span><div>${S(s.ce)}</div></div></div></div>`;
function loanCard(s){
 const partialBadge=s.hasPartialPayment?`<span class="partial-due" style="margin-left:auto;text-align:right">Falta pagar: ${S(s.partialRemaining)}</span>`:"";
 return `<div class="card loan"><div class="sum"><div class="sn"><b>${esc(codeOf(s.loan)||"Préstamo")}</b><small>Entrega ${dmy(s.loan.deliveryDate)}</small></div>
 <div class="sd"><span>Lím: ${dmy(s.due)}</span></div>
 <div class="sa">${S(s.loan.amount)}</div>
 <div class="si"><span>${S(s.ce)} (${s.loan.earlyRate}%)</span><b>${S(s.cm)} (${s.loan.monthlyRate}%)</b></div>
 <div class="sp"><span>${S(s.total)}</span><small>cobrado</small></div>
 <span class="badge ${s.st}">${NAMES[s.st]}${s.ren?" ×"+s.ren:""} · ${s.st==="pagado"?"cancelado":remTxt(s)}</span></div>
 <details><summary>Ver ficha y saldos</summary>${ficha(s)}
 <div class="m"><span>Capital pendiente <b>${S(s.remP)}</b></span><span>Interés pendiente <b>${S(s.remI)}</b></span><span>Total al vencer <b>${S(s.pendDue)}</b></span>${(s.loan.partners||[]).length&&((s.loan.partners||[]).length>1||myShare(s.loan)!==1)?`<span>Tu parte: <b>${shText(s.loan)}</b></span><span>Socios: <b>${s.loan.partners.map(p=>esc(p.name)+" "+p.pct+"%").join(" · ")}</b></span>`:""}</div>
 <div class="row" style="margin:8px 0 0"><button class="btn sm" data-print="${s.loan.id}">🖨️ Imprimir ficha</button><button class="btn ghost sm" data-editloan="${s.loan.id}">✎ Editar préstamo</button></div></details>
 <div class="loan-foot-row"><div class="row" style="margin:0">${s.st!=="pagado"?`<button class="btn sm" data-pay="${s.loan.id}">Registrar pago</button>`:""}<button class="btn ghost sm" data-hist="${s.loan.id}">Historial de pagos (${s.count})</button><button class="btn ghost sm" data-del="${s.loan.id}">Eliminar</button></div>${partialBadge}</div></div>`}
function vPrestamos(sums){
 const n=t=>normKey(t);
 const by={};sums.forEach(s=>{(by[clientKeyOf(s.loan)]=by[clientKeyOf(s.loan)]||[]).push(s)});
 let C=Object.entries(by).map(([ckey,l])=>{const r=l.slice().sort((a,b)=>b.loan.deliveryDate.localeCompare(a.loan.deliveryDate))[0];return{ckey,dni:r.loan.dni,name:r.name,phone:r.loan.phone}});
 C=C.filter(c=>!q||n(c.name+" "+c.dni+" "+(c.phone||"")).includes(n(q))).sort((a,b)=>a.name.localeCompare(b.name,"es"));
 return `<div class="row"><input id="q" placeholder="Buscar por nombre, DNI o celular" value="${esc(q)}"></div>
 ${C.length?C.map(c=>`<div class="card cli" data-client="${esc(c.ckey)}"><b>${esc(c.name)}</b><small>Cel. ${esc(c.phone||"—")} · DNI ${esc(c.dni)}</small></div>`).join(""):`<div class="card empty">Aún no hay clientes. Crea el primero con "+ Nuevo préstamo".</div>`}`}
function vHistorial(){
 const rows=[...DB.payments].sort((a,b)=>b.date.localeCompare(a.date));
 if(!rows.length)return `<div class="card empty">Aún no hay pagos registrados.</div>`;
 const sumMap=new Map(DB.loans.map(l=>[l.id,summary(l)]));
 const nm=id=>{const l=DB.loans.find(x=>x.id===id);return l?l.firstName+" "+l.lastName:"—"};
 const partRem=p=>{
  if(p.category!=="pago_por_partes")return"";
  const s=sumMap.get(p.loanId);
  if(!s||s.st==="pagado"||!(s.pendDue>0))return"";
  return `<div class="partial-due" style="margin-top:4px">Falta pagar: ${S(s.pendDue)}</div>`;
 };
 return `<div class="card tablewrap"><table><tr><th>Fecha</th><th>Cliente</th><th>Tipo</th><th>Método</th><th>Capital</th><th>Interés</th><th>Total</th><th></th></tr>
 ${rows.map(p=>`<tr><td>${dmy(p.date)}</td><td>${esc(nm(p.loanId))}</td><td>${CATS[p.category]}${partRem(p)}</td><td>${p.method}</td><td>${S(p.principalPortion)}</td><td>${S(p.interestPortion)}</td><td><b>${S(p.amount)}</b></td><td><button class="btn ghost sm" data-editpay="${p.id}">✎</button> <button class="btn ghost sm" data-delpay="${p.id}">✕</button></td></tr>`).join("")}</table></div>`}
let calM=iso().slice(0,7),calSel=iso(),gasMonth=iso().slice(0,7),editGas=null;
const lbm=k=>new Date(k+"-15T00:00:00Z").toLocaleDateString("es-PE",{month:"short",year:"2-digit",timeZone:"UTC"});
const catName=c=>(c||"").trim()||"Otros",ckey=c=>catName(c).toLowerCase();
const CATS_G=["Movilidad","Alimentación","Servicios","Sueldos","Alquiler","Publicidad","Comisiones","Otros"];
function vGastos(){
 const eg=editGas?DB.expenses.find(e=>e.id===editGas):null;
 const rows=[...DB.expenses].sort((a,b)=>b.date.localeCompare(a.date));
 const known=[...new Set([...CATS_G,...DB.expenses.map(e=>catName(e.category))])];
 const mon=DB.expenses.filter(e=>e.date.slice(0,7)===gasMonth),tot=r2(mon.reduce((a,e)=>a+e.amount,0));
 const bc={};mon.forEach(e=>{const o=bc[ckey(e.category)]||(bc[ckey(e.category)]={n:catName(e.category),v:0});o.v+=e.amount});
 const cl=Object.values(bc).sort((a,b)=>b.v-a.v);
 const months=[...Array(6)].map((_,i)=>addM(gasMonth+"-01",-i).slice(0,7)).reverse();
 const mx={};DB.expenses.forEach(e=>{const o=mx[ckey(e.category)]||(mx[ckey(e.category)]={n:catName(e.category),m:{}});const k=e.date.slice(0,7);o.m[k]=(o.m[k]||0)+e.amount});
 const mr=Object.values(mx).filter(o=>months.some(k=>o.m[k])).sort((a,b)=>months.reduce((x,k)=>x+(b.m[k]||0)-(a.m[k]||0),0));
 const colT=months.map(k=>r2(mr.reduce((a,o)=>a+(o.m[k]||0),0)));
 return `<div class="card"><div class="row" style="margin:0"><input id="gf" type="date" value="${eg?eg.date:iso()}"><input id="gd" placeholder="Descripción del gasto" style="flex:2" value="${eg?esc(eg.description):""}"><input id="gc" list="gcl" placeholder="Categoría" value="${esc(eg?catName(eg.category):"Movilidad")}"><datalist id="gcl">${known.map(c=>`<option value="${esc(c)}">`).join("")}</datalist><input id="gm" type="number" min="0.01" step="0.01" placeholder="Monto S/" value="${eg?eg.amount:""}"><button class="btn" id="addGasto">${eg?"Guardar cambios":"Agregar gasto"}</button>${eg?`<button class="btn ghost" id="cancelGas">Cancelar</button>`:""}</div><small class="hint">Escribe una categoría nueva cuando quieras; se guardará para usarla después.</small></div>
 <h3>Reporte por categoría</h3>
 <div class="row"><input id="gmon" type="month" value="${gasMonth}"><b style="flex:1">Total del mes: ${S(tot)}</b></div>
 ${cl.length?`<div class="card tablewrap"><table><tr><th>Categoría</th><th>Monto</th><th>%</th><th style="width:140px"></th></tr>${cl.map(o=>`<tr><td>${esc(o.n)}</td><td>${S(o.v)}</td><td>${tot?Math.round(o.v/tot*100):0}%</td><td><div class="bar" style="background:var(--bad);width:${tot?o.v/tot*100:0}%"></div></td></tr>`).join("")}</table></div>`:`<div class="card empty">Sin gastos en este mes.</div>`}
 ${mr.length?`<h3>Gasto mensual por categoría (6 meses)</h3><div class="card tablewrap"><table><tr><th>Categoría</th>${months.map(k=>`<th>${lbm(k)}</th>`).join("")}</tr>${mr.map(o=>`<tr><td>${esc(o.n)}</td>${months.map(k=>`<td>${o.m[k]?S(o.m[k]):"-"}</td>`).join("")}</tr>`).join("")}<tr><td><b>Total</b></td>${colT.map(v=>`<td><b>${S(v)}</b></td>`).join("")}</tr></table></div>`:""}
 <h3>Detalle de gastos</h3>
 ${rows.length?`<div class="card tablewrap"><table><tr><th>Fecha</th><th>Descripción</th><th>Categoría</th><th>Monto</th><th></th></tr>${rows.map(g=>`<tr><td>${dmy(g.date)}</td><td>${esc(g.description)}</td><td>${esc(catName(g.category))}</td><td>${S(g.amount)}</td><td><button class="btn ghost sm" data-editgas="${g.id}">✎</button> <button class="btn ghost sm" data-delgas="${g.id}">✕</button></td></tr>`).join("")}</table></div>`:`<div class="card empty">Aún no registras gastos.</div>`}`}
function vCalendario(sums){
 const [y,m]=calM.split("-").map(Number),first=(new Date(Date.UTC(y,m-1,1)).getUTCDay()+6)%7,dim=new Date(Date.UTC(y,m,0)).getUTCDate();
 const by={};sums.filter(x=>x.st!=="pagado").forEach(x=>{(by[x.due]=by[x.due]||[]).push(x)});
 const cells=[];for(let i=0;i<first;i++)cells.push("<div class='cd off'></div>");
 for(let d=1;d<=dim;d++){const k=calM+"-"+String(d).padStart(2,"0"),ev=by[k]||[];
  cells.push(`<div class="cd ${k===iso()?"today":""} ${k===calSel?"sel":""} ${ev.some(e=>e.days<0)?"late":ev.some(e=>e.days===0)?"d0":ev.some(e=>e.days===1)?"d1":ev.length?"has":""}" data-day="${k}"><b>${d}</b>${ev.slice(0,2).map(e=>`<span>${esc(e.loan.firstName)}</span>`).join("")}${ev.length>2?`<span>+${ev.length-2} más</span>`:""}</div>`)}
 const mt=new Date(Date.UTC(y,m-1,15)).toLocaleDateString("es-PE",{month:"long",year:"numeric",timeZone:"UTC"}),sel=by[calSel]||[];
 return `<div class="card"><div class="row" style="justify-content:space-between;margin-bottom:8px"><button class="btn ghost sm" data-cal="-1">◀</button><b style="text-transform:capitalize">${mt}</b><button class="btn ghost sm" data-cal="1">▶</button></div>
 <div class="cal">${["Lun","Mar","Mié","Jue","Vie","Sáb","Dom"].map(x=>`<div class="ch">${x}</div>`).join("")}${cells.join("")}</div><div class="row" style="margin:10px 0 0;font-size:12px"><span><span style="color:#DC2626">■</span> Vencido</span><span><span style="color:#D97706">■</span> Hoy</span><span><span style="color:#CA8A04">■</span> Mañana</span><span><span style="color:#2563EB">■</span> Próximo</span></div></div>
 <h3>Cobros del ${dmy(calSel)}</h3>${sel.length?sel.map(x=>`<div class="card loan"><div class="top"><b>${esc(x.name)}</b><span class="badge ${x.st}">${remTxt(x)}</span></div><div class="m"><span>Interés pendiente <b>${S(x.remI)}</b></span><span>Total a cobrar <b>${S(x.pendDue)}</b></span></div><div class="row" style="margin:6px 0 0"><button class="btn sm" data-pay="${x.loan.id}">Registrar pago</button></div></div>`).join(""):`<div class="card empty">No hay cobros programados este día.</div>`}`}
function chartSVG(m,ks){const mo=ks.slice(0,6).reverse(),W=640,H=250,pl=48,pb=28,pt=16,n=mo.length,gw=(W-pl-10)/n,bw=Math.min(26,gw/3);
 const mx=Math.max(...mo.map(k=>Math.max(m[k].ing,m[k].gas)),1),y=v=>pt+(H-pt-pb)*(1-v/mx);let g="";
 for(let t=0;t<=4;t++){const v=mx*t/4,yy=y(v);g+=`<line x1="${pl}" x2="${W-10}" y1="${yy}" y2="${yy}" style="stroke:var(--bd)"/><text x="${pl-6}" y="${yy+4}" text-anchor="end" style="fill:var(--mut);font-size:10px">${Math.round(v)}</text>`}
 mo.forEach((k,i)=>{const cx=pl+gw*i+gw/2,a=m[k].ing,b=m[k].gas;
  g+=`<rect x="${cx-bw-2}" y="${y(a)}" width="${bw}" height="${H-pb-y(a)}" rx="3" style="fill:var(--ok)"/><rect x="${cx+2}" y="${y(b)}" width="${bw}" height="${H-pb-y(b)}" rx="3" style="fill:var(--bad)"/><text x="${cx}" y="${H-10}" text-anchor="middle" style="fill:var(--mut);font-size:11px">${lbm(k)}</text>`;
  if(a)g+=`<text x="${cx-bw/2-2}" y="${y(a)-4}" text-anchor="middle" style="fill:var(--tx);font-size:9px">${Math.round(a)}</text>`;
  if(b)g+=`<text x="${cx+bw/2+2}" y="${y(b)-4}" text-anchor="middle" style="fill:var(--tx);font-size:9px">${Math.round(b)}</text>`});
 return `<div class="card"><b>Ingresos vs gastos por mes</b> <small style="color:var(--mut)">(S/ · últimos 6 meses)</small><div class="row" style="margin:6px 0;font-size:13px"><span><span style="color:var(--ok)">■</span> Ingresos cobrados</span><span><span style="color:var(--bad)">■</span> Gastos</span></div><svg viewBox="0 0 ${W} ${H}" style="width:100%;height:auto">${g}</svg></div>`}
function vStats(){
 const m={};const g=k=>m[k]||(m[k]={ing:0,cap:0,int:0,otor:0,gas:0});
 const SH=sharesMap();
 DB.payments.forEach(p=>{const f=SH[p.loanId]??1,x=g(p.date.slice(0,7));x.ing+=p.amount*f;x.cap+=p.principalPortion*f;x.int+=p.interestPortion*f});
 DB.loans.forEach(l=>{g(l.deliveryDate.slice(0,7)).otor+=l.amount*SH[l.id]});
 DB.expenses.forEach(e=>{g(e.date.slice(0,7)).gas+=e.amount});
 const ks=Object.keys(m).sort().reverse().slice(0,12);
 if(!ks.length)return `<div class="card empty">Sin datos todavía.</div>`;
 const c=m[iso().slice(0,7)]||{ing:0,int:0,otor:0,gas:0};
 const mx=Math.max(...ks.map(k=>Math.max(m[k].ing,m[k].otor+m[k].gas)),1);
 const lbl=k=>new Date(k+"-15").toLocaleDateString("es-PE",{month:"short",year:"numeric"});
 const kp=[["Ingresos del mes",S(c.ing)],["Gastos del mes",S(c.gas)],["Ganancia neta del mes",S(r2(c.int-c.gas))],["Prestado en el mes",S(c.otor)]];
 return `<div class="grid">${kp.map(([l,v])=>`<div class="card kpi"><small>${l}</small><b>${v}</b></div>`).join("")}</div>
 ${chartSVG(m,ks)}<div class="card tablewrap"><table><tr><th>Mes</th><th>Ingresos</th><th>Prestado</th><th>Gastos</th><th>Intereses</th><th>Ganancia neta</th><th>Flujo neto</th><th style="width:110px"></th></tr>
 ${ks.map(k=>{const x=m[k],gn=r2(x.int-x.gas),f=r2(x.ing-x.otor-x.gas);return `<tr><td>${lbl(k)}</td><td>${S(x.ing)}</td><td>${S(x.otor)}</td><td>${S(x.gas)}</td><td class="pos">${S(x.int)}</td><td class="${gn>=0?"pos":"neg"}">${S(gn)}</td><td class="${f>=0?"pos":"neg"}">${S(f)}</td><td><div class="bar" style="width:${x.ing/mx*100}%"></div><div class="bar" style="background:var(--bad);margin-top:3px;width:${(x.otor+x.gas)/mx*100}%"></div></td></tr>`}).join("")}</table></div>
 <p style="color:var(--mut);font-size:13px">Ganancia neta = intereses cobrados − gastos. Flujo neto = ingresos − préstamos entregados − gastos. Barra verde: ingresos; roja: egresos.</p>`}
function openPay(id,payId){
 const l=DB.loans.find(x=>x.id===id),p=payId?DB.payments.find(x=>x.id===payId):null,s=summary(l,p?p.date:iso(),3,payId||null);
 $("#dPay").dataset.id=id;$("#dPay").dataset.edit=payId||"";
 $("#pTitle").textContent=(p?"Editar pago de ":"Pago de ")+s.name;$("#savePay").textContent=p?"Guardar cambios":"Registrar";
 $("#pInfo").textContent=`Interés pendiente ${S(s.remI)} · Capital pendiente ${S(s.remP)} · Total al vencer ${S(s.pendDue)}`;
 $("#pdate").value=p?p.date:iso();$("#pcat").value=p?p.category:"interes";$("#pmet").value=p?p.method:"Efectivo";
 $("#pamt").value=p?p.amount:(s.remI||"");if(p)$("#pamt").dataset.t=1;else delete $("#pamt").dataset.t;prev();disableAutocomplete($("#dPay"));$("#dPay").showModal()}
function alloc(s,a,c){const r=split({amount:r2(a),category:c,remP:s.remP,remI:c==="cancelacion_anticipada"?s.remIE:s.remI});return{m:0,p:r.p,i:r.i}}
function prev(){
 const l=DB.loans.find(x=>x.id===$("#dPay").dataset.id);if(!l)return;const s=summary(l,$("#pdate").value||iso(),3,$("#dPay").dataset.edit||null);
 const a=+$("#pamt").value||0,c=$("#pcat").value;
 if(c==="cancelacion_anticipada"&&!$("#pamt").dataset.t){$("#pamt").value=s.pendEarly}
 const r=alloc(s,a,c);
 $("#pPrev").innerHTML=`Se aplicará: capital <b>${S(r.p)}</b> · interés <b>${S(r.i)}</b>${c==="interes"&&r.p<=.01&&r.i>0?" · <span class='pos'>renueva +1 mes</span>":""}`}

document.addEventListener("click",e=>{
 const t=e.target;
 const ey=t.closest&&t.closest("[data-eye]");if(ey){const i=$("#"+ey.dataset.eye);i.type=i.type==="password"?"text":"password";ey.textContent=i.type==="password"?"👁":"🙈";return}
 if(t.id==="capAdd"){$("#capInfo").textContent="Aportado hasta ahora: "+S(DB.capital);$("#capIn").value="";$("#capSet").value="";disableAutocomplete($("#dCap"));$("#dCap").showModal();return}
 const dd=t.closest&&t.closest("[data-day]");if(dd){calSel=dd.dataset.day;render();return}
 if(t.dataset.cal){calM=addM(calM+"-01",+t.dataset.cal).slice(0,7);render();return}
 if(t.dataset.print){openPrint(t.dataset.print);return}
 const cl=t.closest&&t.closest("[data-client]");if(cl){openClient(cl.dataset.client);return}
 if(t.closest&&t.closest("#who")){tab="perfil";render();return}
 if(t.dataset.editloan){openLoanForm(DB.loans.find(x=>x.id===t.dataset.editloan));return}
 if(t.dataset.editpay){const p=DB.payments.find(x=>x.id===t.dataset.editpay);$("#dHist").close();openPay(p.loanId,p.id);return}
 if(t.dataset.editgas){editGas=t.dataset.editgas;render();return}
 if(t.id==="cancelGas"){editGas=null;render();return}
 if(t.id==="addPartner"){addPRow("",0);updPSum();return}
 if(t.classList&&t.classList.contains("pdel")){t.closest(".prow").remove();updPSum();return}
 if(t.id==="avUp"){$("#avFile").click();return}
 if(t.id==="avDel"){const a=ACC();delete a.avatar;putAcc(a);setWho();render();return}
 if(t.id==="pfSave"){saveProfile();return}
 if(t.dataset.tab){tab=t.dataset.tab;if(tab==="socios"){pruneOnlineSocios();syncServerPresence(false)}render()}
 if(t.id==="addGasto"){const a=r2(+$("#gm").value),d=$("#gd").value.trim();if(!(a>0)||!d){say("Ingresa descripción y monto.");return}
  const o={date:$("#gf").value||iso(),description:d,category:$("#gc").value,amount:a};if(editGas){Object.assign(DB.expenses.find(e=>e.id===editGas),o);editGas=null}else DB.expenses.push({id:nid("G"),...o});save();render()}
 if(t.dataset.delgas){const g=DB.expenses.find(x=>x.id===t.dataset.delgas);if(g){DB.expenses=DB.expenses.filter(x=>x.id!==g.id);save();render();say("Gasto eliminado.",()=>{DB.expenses.push(g);save();render()})}return}
 if(t.dataset.close!==undefined){const dlg=t.closest("dialog");if(dlg)dlg.close()}
 if(t.dataset.pay)openPay(t.dataset.pay);
 if(t.dataset.hist){openHist(t.dataset.hist);return}
 if(t.dataset.delpay){const p=DB.payments.find(x=>x.id===t.dataset.delpay);if(p){DB.payments=DB.payments.filter(x=>x.id!==p.id);save();render();if($("#dHist").open)openHist(p.loanId);say("Pago eliminado.",()=>{DB.payments.push(p);save();render();if($("#dHist").open)openHist(p.loanId)})}return}
 if(t.dataset.del){openDel(t.dataset.del);return}
});
document.addEventListener("input",e=>{
 if(e.target.classList&&e.target.classList.contains("pn")){e.target.dataset.uid="";showSug(e.target)}
 if(e.target.classList&&e.target.classList.contains("pp"))updPSum();
 if(e.target.id==="q"){q=e.target.value;const p=e.target.selectionStart;render();const i=$("#q");i.focus();i.setSelectionRange(p,p)}
 if(e.target.id==="pamt"){e.target.dataset.t=1;prev()}
 if(e.target.id==="pdate")prev();
 if(e.target.id==="dd"&&e.target.value)$("#due").value=addM(e.target.value,1);
 if(["amt","mr","er"].includes(e.target.id))calc()});
function calc(){const a=+$("#amt").value||0;$("#ipm").textContent=a?S(r2(a*(+$("#mr").value||0)/100)):"S/ -";$("#ipe").textContent=a?S(r2(a*(+$("#er").value||0)/100)):"S/ -"}
document.addEventListener("change",e=>{if(e.target.id==="gmon"){gasMonth=e.target.value||gasMonth;render();return}
 if(e.target.id==="avFile"){const f=e.target.files[0];e.target.value="";if(f)readAvatar(f).then(u=>{const a=ACC();a.avatar=u;putAcc(a);setWho();render()}).catch(()=>say("No se pudo leer la imagen."));return}if(e.target.id==="cap"){DB.capital=Math.max(0,+e.target.value||0);save();render();return}if(e.target.id==="fil"){fil=e.target.value;render()}if(e.target.id==="pcat"){delete $("#pamt").dataset.t;if(e.target.value==="interes"){const s=summary(DB.loans.find(x=>x.id===$("#dPay").dataset.id));$("#pamt").value=s.remI}prev()}});

let editLoan=null;
const normT=t=>String(t||"").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"");
function sugItems(){const m=new Map();
 accountsList().filter(x=>x.status==="activo").forEach(x=>m.set(normT(x.name),{name:x.name,uid:x.uid==="me"?"":x.uid}));
 DB.loans.flatMap(l=>l.partners||[]).forEach(p=>{if(p.name&&!m.has(normT(p.name)))m.set(normT(p.name),{name:p.name,uid:p.uid||""})});
 return [...m.values()]}
const sugNames=()=>sugItems().map(x=>x.name);
function resolveUid(n){const a=accountsList().find(x=>x.uid!=="me"&&x.status==="activo"&&(normT(x.name)===normT(n)||(x.username&&normT(x.username)===normT(n))));return a?a.uid:""}
function hideSug(){document.querySelectorAll(".sg").forEach(x=>x.remove())}
function showSug(inp){hideSug();const q=normT(inp.value),list=sugItems().filter(x=>normT(x.name).includes(q)&&normT(x.name)!==q).slice(0,8);if(!list.length)return;
 const box=document.createElement("div");box.className="sg";box.innerHTML=list.map(x=>`<div class="sgi" data-uid="${esc(x.uid)}">${esc(x.name)}</div>`).join("");inp.parentElement.append(box)}
document.addEventListener("focusin",e=>{if(e.target&&e.target.matches&&e.target.matches("input:not([type=password]),textarea,select"))e.target.setAttribute("autocomplete","off");if(false){if(e.target.classList&&e.target.classList.contains("pn"))showSug(e.target)}});
document.addEventListener("mousedown",e=>{const it=e.target.closest&&e.target.closest(".sgi");if(it){e.preventDefault();const inp=it.closest(".prow").querySelector(".pn");inp.value=it.textContent;inp.dataset.uid=it.dataset.uid||"";hideSug()}else if(!(e.target.classList&&e.target.classList.contains("pn")))hideSug()});
function addPRow(name,pct,uid){const d=document.createElement("div");d.className="prow";d.innerHTML=`<input class="pn" autocomplete="off" placeholder="Socio o usuario" data-uid="${esc(uid||"")}" value="${esc(name)}"><input class="pp" type="number" min="0" max="100" step="0.01" placeholder="%" value="${pct}"><button class="btn ghost sm pdel" type="button">✕</button>`;$("#partners").append(d)}
function updPSum(){const t=r2([...document.querySelectorAll(".pp")].reduce((a,i)=>a+(+i.value||0),0));$("#pSum").textContent="Total: "+t+" %";$("#pSum").style.color=Math.abs(t-100)<.01?"var(--ok)":"var(--bad)"}
function disableAutocomplete(root){
 const scope=root||document;
 scope.querySelectorAll("input,textarea,select").forEach(el=>{
  if(el.type==="password")return;
  el.setAttribute("autocomplete","off");
 });
}
function openLoanForm(l,pre){editLoan=l?l.id:null;const a=ACC()||{name:"Yo"},v=l||pre||{},set=(i,x)=>{const el=$("#"+i);if(!el)return;el.value=x??"";if(el.tagName==="INPUT"||el.tagName==="TEXTAREA")el.setAttribute("autocomplete","off")};
 $("#lTitle").textContent=l?"Editar ficha de préstamo":"Nueva ficha de préstamo";$("#saveLoan").textContent=l?"Guardar cambios":"Guardar";
 set("fn",v.firstName);set("ln",v.lastName);set("dni",v.dni);set("ph",v.phone);set("amt",l?l.amount:"");set("dd",l?l.deliveryDate:iso());set("due",l?l.dueDate:addM(iso(),1));
 set("mr",l?l.monthlyRate:10);set("er",l?l.earlyRate:5);set("nt",l?l.notes:"");
 $("#partners").innerHTML="";(l&&l.partners&&l.partners.length?l.partners:[{name:a.name,pct:100,uid:a.uid}]).forEach(p=>addPRow(p.name,p.pct,p.uid));
 updPSum();calc();disableAutocomplete($("#dLoan"));$("#dLoan").showModal()}
function openHist(id){const l=DB.loans.find(x=>x.id===id),s=summary(l);$("#hTitle").textContent="Pagos de "+l.firstName+" "+l.lastName;
  const ps=DB.payments.filter(p=>p.loanId===l.id).sort((a,b)=>b.date.localeCompare(a.date));
  const partRem=p=>(p.category==="pago_por_partes"&&s.st!=="pagado"&&s.pendDue>0)?`<div class="partial-due" style="margin-top:4px">Falta pagar: ${S(s.pendDue)}</div>`:"";
  $("#hBody").innerHTML=ps.length?`<table><tr><th>Fecha</th><th>Tipo</th><th>Capital</th><th>Interés</th><th></th></tr>${ps.map(p=>`<tr><td>${dmy(p.date)}</td><td>${CATS[p.category]}${partRem(p)}</td><td>${S(p.principalPortion)}</td><td>${S(p.interestPortion)}</td><td><button class="btn ghost sm" data-editpay="${p.id}">✎</button> <button class="btn ghost sm" data-delpay="${p.id}">✕</button></td></tr>`).join("")}</table>`:`<div class="empty">Sin pagos.</div>`;
  if(!$("#dHist").open)$("#dHist").showModal()}
$("#capSave").onclick=()=>{const add=+$("#capIn").value,set=$("#capSet").value;
 if(set!==""){if(!(+set>=0)){say("Escribe un monto válido.");return}DB.capital=r2(+set)}
 else if(add>0)DB.capital=r2(DB.capital+add);else{say("Escribe el monto a agregar.");return}
 save();$("#dCap").close();render();say("Capital actualizado.")};
function openDel(id){const l=DB.loans.find(x=>x.id===id),d=$("#dDel");if(!l)return;d.dataset.id=id;d.dataset.step="1";
 $("#dlT").textContent="¿Seguro?";$("#dlM").textContent=`Vas a eliminar el préstamo de ${l.firstName} ${l.lastName} (${S(l.amount)}).`;$("#dlGo").textContent="Seguro";d.showModal()}
$("#dlGo").onclick=()=>{const d=$("#dDel"),id=d.dataset.id;
 if(d.dataset.step==="1"){const n=DB.payments.filter(p=>p.loanId===id).length;d.dataset.step="2";$("#dlT").textContent="Confirma la eliminación";$("#dlM").textContent=`Se eliminará el préstamo${n?` y sus ${n} pago(s)`:""}. Esta acción no se puede deshacer.`;$("#dlGo").textContent="Sí, eliminar";return}
 DB.loans=DB.loans.filter(l=>l.id!==id);DB.payments=DB.payments.filter(p=>p.loanId!==id);save();d.close();render()};
$("#newLoan").onclick=()=>openLoanForm();
$("#saveLoan").onclick=()=>{
 const f=i=>$("#"+i).value.trim(),amt=r2(+f("amt"));
 if(!f("fn")||!/^\d{8}$/.test(f("dni"))||!(amt>0)||!f("dd")||!f("due")){say("Completa nombre, DNI (8 dígitos), monto y fechas.");return}
 let parts=[...document.querySelectorAll(".prow")].map(r=>{const n=r.querySelector(".pn"),name=n.value.trim();return{name,pct:+r.querySelector(".pp").value||0,uid:n.dataset.uid||resolveUid(name)||""}}).filter(p=>p.name);
 if(!parts.length)parts=[{name:(ACC()||{name:"Yo"}).name,pct:100,uid:(ACC()||{}).uid||""}];
 parts.forEach(p=>{if(!p.uid)delete p.uid});
 if(Math.abs(parts.reduce((a,p)=>a+p.pct,0)-100)>.01){say("Los porcentajes de los socios deben sumar 100 %.");return}
 const d={firstName:f("fn"),lastName:f("ln"),dni:f("dni"),phone:f("ph"),amount:amt,monthlyRate:+f("mr")||0,earlyRate:+f("er")||0,deliveryDate:f("dd"),dueDate:f("due"),notes:f("nt"),partners:parts,partnerUids:[...new Set(parts.map(p=>p.uid).filter(Boolean))]};
 if(editLoan){
  const curLoan=DB.loans.find(x=>x.id===editLoan);
  if(curLoan){
   if(curLoan.dni!==d.dni||!curLoan.number)d.number=nextNumber(d.dni);
   Object.assign(curLoan,d);
  }
 }else{
  DB.loans.push({id:nid("L"),number:nextNumber(d.dni),createdAt:new Date().toISOString(),...d});
 }
 save();$("#dLoan").close();tab="prestamos";render()};
function refreshClient(){const d=$("#dCli");if(d.open&&d.dataset.ckey)openClient(d.dataset.ckey,true)}
function openClient(ckey,keep){
 const ls=loansByClientKey(ckey).sort((a,b)=>b.deliveryDate.localeCompare(a.deliveryDate));
 if(!ls.length){if(keep)$("#dCli").close();return}
 const ss=ls.map(l=>summary(l)),l0=ls[0],sm=f=>r2(ss.reduce((a,x)=>a+f(x),0));
 const dlg=$("#dCli");
 dlg.dataset.ckey=ckey;
 $("#cTitle").textContent=(l0.firstName+" "+l0.lastName).trim()||"Cliente";
 if($("#cSub"))$("#cSub").textContent=`Cel. ${l0.phone||"—"} · DNI ${l0.dni}`;
 $("#cBody").innerHTML=`<div class="cli-modal-shell" style="display:flex;flex-direction:column;gap:10px;max-height:78vh;overflow:hidden">
  <div class="cli-fixed-top" style="flex:0 0 auto;display:flex;align-items:center;justify-content:space-between;gap:10px">
   <span style="font-size:12px;color:var(--mut)">Cel. ${esc(l0.phone||"—")} · DNI ${esc(l0.dni)}</span>
   <button class="btn sm" type="button" data-cli-new="1">+ Nuevo préstamo</button>
  </div>
  <div class="cli-fixed-summary" style="flex:0 0 auto">
   <div class="grid" style="margin:0">
    <div class="card kpi"><small>Préstamos</small><b>${ls.length}</b></div>
    <div class="card kpi"><small>Total prestado</small><b>${S(sm(x=>x.loan.amount))}</b></div>
    <div class="card kpi"><small>Total cobrado</small><b>${S(sm(x=>x.total))}</b></div>
    <div class="card kpi"><small>Por cobrar</small><b>${S(sm(x=>x.pendDue))}</b></div>
   </div>
  </div>
  <div class="cli-history-frame" style="flex:1 1 auto;min-height:0;overflow:hidden;border-radius:12px;border:1px solid var(--bd);padding:6px;box-sizing:border-box">
   <div class="cli-history-scroll" style="height:100%;max-height:100%;overflow-y:auto;scrollbar-gutter:stable;scrollbar-width:thin;padding-right:6px;box-sizing:border-box">${ss.map(loanCard).join("")}</div>
  </div>
  <div class="cli-fixed-foot" style="flex:0 0 auto;display:flex;justify-content:flex-end;gap:8px;padding-top:6px;border-top:1px solid var(--bd)">
   <button class="btn ghost sm" type="button" data-cli-close="1">Cerrar</button>
  </div>
 </div>`;
 const bNew=$("[data-cli-new]",$("#cBody"));
 if(bNew)bNew.onclick=()=>{
  const curLs=loansByClientKey(dlg.dataset.ckey);
  const base=curLs[0];if(!base)return;
  dlg.close();
  openLoanForm(null,{firstName:base.firstName,lastName:base.lastName,dni:base.dni,phone:base.phone});
 };
 const bClose=$("[data-cli-close]",$("#cBody"));
 if(bClose)bClose.onclick=()=>dlg.close();
 if(!keep)dlg.showModal()}
$("#cNew").onclick=()=>{
 const ls=loansByClientKey($("#dCli").dataset.ckey);
 const l=ls[0];if(!l)return;
 $("#dCli").close();
 openLoanForm(null,{firstName:l.firstName,lastName:l.lastName,dni:l.dni,phone:l.phone})};
$("#savePay").onclick=()=>{
 const id=$("#dPay").dataset.id,ed=$("#dPay").dataset.edit,l=DB.loans.find(x=>x.id===id),dt=$("#pdate").value||iso(),s=summary(l,dt,3,ed||null),a=r2(+$("#pamt").value),c=$("#pcat").value;
 if(!(a>0)){say("Ingresa un monto válido.");return}
 const r=alloc(s,a,c),d={date:dt,amount:a,principalPortion:r.p,interestPortion:r.i,category:c,method:$("#pmet").value};
 if(ed)Object.assign(DB.payments.find(x=>x.id===ed),d);else DB.payments.push({id:nid("P"),loanId:id,createdAt:new Date().toISOString(),...d});
 save();$("#dPay").close();render()};
$("#exp").onclick=exportBackup;
$("#imp").onclick=()=>$("#file").click();
$("#file").onchange=e=>{const f=e.target.files[0];e.target.value="";if(f)importBackup(f)};
$("#bell").onclick=()=>{$("#nBody").innerHTML=REM.length?REM.map(s=>`<div class="card alert loan"><div class="top"><b>${esc(s.name)}</b><span class="badge ${s.st}">${remTxt(s)}</span></div><div class="m"><span>Vence <b>${dmy(s.due)}</b></span><span>Interés pendiente <b>${S(s.remI)}</b></span><span>Total <b>${S(s.pendDue)}</b></span></div></div>`).join(""):`<div class="empty">No hay vencimientos próximos.</div>`;
 $("#nPerm").style.display=(window.Notification&&Notification.permission!=="granted")?"":"none";$("#dNot").showModal()};
$("#nPerm").onclick=async()=>{try{if(await Notification.requestPermission()==="granted")sysNotify("🔔 Avisos activados","Te avisaremos un día antes y el día del cobro.")}catch(e){}$("#nPerm").style.display="none"};
$("#hLogo").src=LOGO;
{const l=document.createElement("link");l.rel="icon";l.href=ICON;document.head.append(l);const a=document.createElement("link");a.rel="apple-touch-icon";a.href=ICON;document.head.append(a)}
const ACC=()=>ME;
const putAcc=a=>{pushProfile(false);return true};
const logged=()=>!!ME;
function panel(n){["pLogin","pReg","pForgot","pNew"].forEach(p=>$("#"+p).hidden=p!==n);document.querySelectorAll("#auth .err").forEach(x=>x.textContent="")}
function showAuth(){document.querySelectorAll("dialog[open]").forEach(d=>d.close());$("#aLogo").src=LOGO;$("#boot").hidden=true;$("#auth").hidden=false;panel(recovery?"pNew":"pLogin")}
const avHTML=(a,sz)=>a&&a.avatar?`<img class="av" style="width:${sz}px;height:${sz}px" src="${esc(a.avatar)}" alt="">`:`<span class="av" style="width:${sz}px;height:${sz}px;font-size:${Math.round(sz*.45)}px">${esc(((a&&a.name)||"?").trim().charAt(0).toUpperCase())}</span>`;
function setWho(){const a=ACC();$("#who").innerHTML=a?avHTML(a,28)+esc(a.name):""}
const saldoLocal=()=>{const m=sharesMap();return r2((DB.capital||0)-DB.loans.reduce((a,l)=>a+l.amount*m[l.id],0)+DB.payments.reduce((a,p)=>a+p.amount*(m[p.loanId]??1),0)-DB.expenses.reduce((a,e)=>a+e.amount,0))};
function socioMetrics(){
 const sums=DB.loans.map(l=>summary(l));
 const map=new Map();
 const ensure=name=>{
  const k=normKey(name||"Socio");
  if(!map.has(k)){
   map.set(k,{name:String(name||"Socio").trim()||"Socio",hasActiveLoan:false,invested:0,inStreet:0,toCollect:0,interestEarned:0});
  }
  return map.get(k);
 };
 sums.forEach(s=>{
  partnersOf(s.loan).forEach(p=>{
   const o=ensure(p.name);
   const f=(Number(p.pct)||0)/100;
   o.invested=r2(o.invested+s.loan.amount*f);
   o.interestEarned=r2(o.interestEarned+s.ip*f);
   if(s.st!=="pagado"){
    o.hasActiveLoan=true;
    o.inStreet=r2(o.inStreet+s.remP*f);
    o.toCollect=r2(o.toCollect+s.pendDue*f);
   }
  });
 });
 return map;
}
function accountsList(){
 const a=ACC(),metrics=socioMetrics(),list=[],seen=new Set();
 if(a){
  const k=normKey(a.name||a.user||"Yo"),m=metrics.get(k);
  seen.add(k);
  list.push({uid:"me",name:a.name,username:a.user,avatar:a.avatar,status:"activo",saldo:saldoMine(),inStreet:m?m.inStreet:0,toCollect:m?m.toCollect:0,me:true});
  metrics.delete(k);
 }
 metrics.forEach(m=>{
  const k=normKey(m.name||"");
  if(k)seen.add(k);
  const activo=m.hasActiveLoan||m.toCollect>0;
  list.push({uid:null,name:m.name,username:"",avatar:null,status:activo?"activo":"inactivo",saldo:r2(m.toCollect),inStreet:m.inStreet,toCollect:m.toCollect,me:false});
 });
 const now=Date.now();
 ONLINE_MAP.forEach((v,k)=>{
  if(now-(v.lastSeen||0)>ONLINE_WINDOW_MS||seen.has(k))return;
  seen.add(k);
  list.push({uid:v.uid||k,name:v.name,username:v.username||"",avatar:v.avatar||null,status:"activo",saldo:0,inStreet:0,toCollect:0,me:false});
 });
 return list;
}
const ONLINE_WINDOW_MS=45000;
const PRESENCE_KEY="mcp_presence_peers_v1";
const TAB_ID="tab_"+Math.random().toString(36).slice(2,10);
const ONLINE_MAP=new Map();
const BC=(typeof BroadcastChannel!=="undefined")?new BroadcastChannel("mcp_presence_v1"):null;

function readPeerStorage(){
 try{
  const raw=localStorage.getItem(PRESENCE_KEY);
  if(!raw)return{};
  const obj=JSON.parse(raw);
  return obj&&typeof obj==="object"?obj:{};
 }catch(e){return{}}
}
function writePeerStorage(obj){
 try{localStorage.setItem(PRESENCE_KEY,JSON.stringify(obj))}catch(e){}
}
function broadcastPresence(type="heartbeat"){
 const now=Date.now();
 const entry=(ME&&!document.hidden)?{
  tabId:TAB_ID,
  uid:ME.id||ME.user||"user",
  name:String(ME.name||ME.user||"Socio").trim()||"Socio",
  username:ME.user||"",
  avatar:ME.avatar||null,
  lastSeen:now,
  online:type!=="offline"
 }:{tabId:TAB_ID,online:false,lastSeen:now};

 const peers=readPeerStorage();
 if(entry.online){
  peers[TAB_ID]=entry;
 }else{
  delete peers[TAB_ID];
 }
 Object.keys(peers).forEach(tid=>{
  const p=peers[tid];
  if(!p||p.online===false||(now-(p.lastSeen||0)>ONLINE_WINDOW_MS))delete peers[tid];
 });
 writePeerStorage(peers);

 if(BC){
  try{BC.postMessage({type,entry})}catch(e){}
 }
}
function syncPeersFromStorage(){
 const now=Date.now();
 const peers=readPeerStorage();
 Object.keys(peers).forEach(tid=>{
  const p=peers[tid];
  if(!p||p.online===false||(now-(p.lastSeen||0)>ONLINE_WINDOW_MS))return;
  const k=normKey(p.name||p.username||p.uid||"");
  if(!k)return;
  const prev=ONLINE_MAP.get(k);
  if(!prev||(p.lastSeen||0)>=(prev.lastSeen||0)){
   ONLINE_MAP.set(k,{name:String(p.name||p.username||"Socio").trim()||"Socio",uid:p.uid||"",avatar:p.avatar||null,lastSeen:p.lastSeen||now,tabId:tid});
  }
 });
}
function touchOnlineSocio(info,broadcast=true){
 if(!info)return;
 const k=normKey(info.name||info.username||info.uid||"");
 if(!k)return;
 ONLINE_MAP.set(k,{name:String(info.name||info.username||"Socio").trim()||"Socio",uid:info.uid||"",avatar:info.avatar||null,lastSeen:Date.now()});
 if(broadcast)broadcastPresence("heartbeat");
}
function pruneOnlineSocios(){
 const now=Date.now();
 if(ME&&!document.hidden){
  const k=normKey(ME.name||ME.user||"Tú");
  if(k)ONLINE_MAP.set(k,{name:String(ME.name||ME.user||"Tú").trim()||"Tú",uid:"me",username:ME.user||"",avatar:ME.avatar||null,lastSeen:now,me:true});
  broadcastPresence("heartbeat");
 }else if(ME&&document.hidden){
  broadcastPresence("heartbeat");
 }
 syncPeersFromStorage();
 ONLINE_MAP.forEach((v,k)=>{if(now-(v.lastSeen||0)>ONLINE_WINDOW_MS)ONLINE_MAP.delete(k)});
}
function isSocioOnline(x){
 pruneOnlineSocios();
 if(x&&x.me)return !!(ME&&!document.hidden);
 const k=normKey((x&&(x.name||x.username))||"");
 const hit=k&&ONLINE_MAP.get(k);
 return !!(hit&&(Date.now()-(hit.lastSeen||0)<=ONLINE_WINDOW_MS));
}
function onlineSociosList(){
 pruneOnlineSocios();
 const base=accountsList();
 const byKey=new Map();
 base.forEach(x=>{
  const k=normKey(x.name||x.username||"");
  if(k)byKey.set(k,{...x,online:isSocioOnline(x)});
 });
 const now=Date.now();
 ONLINE_MAP.forEach((v,k)=>{
  if(now-(v.lastSeen||0)>ONLINE_WINDOW_MS)return;
  const isMe=!!(ME&&normKey(ME.name||ME.user||"")===k);
  if(isMe&&document.hidden)return;
  if(!byKey.has(k)){
   byKey.set(k,{
    uid:v.uid||k,
    name:v.name,
    username:v.username||"",
    avatar:v.avatar||null,
    status:"activo",
    saldo:isMe?saldoMine():0,
    inStreet:0,
    toCollect:0,
    me:isMe,
    online:true
   });
  }else{
   byKey.get(k).online=true;
  }
 });
 return [...byKey.values()].filter(x=>x.online);
}
let SERVER_SOCIOS=[];
function applyServerSocios(list){
 if(!Array.isArray(list))return;
 SERVER_SOCIOS=list;
 const now=Date.now();
 list.forEach(s=>{
  const k=normKey(s.name||s.user_id||"");
  if(!k)return;
  if(s.online){
   ONLINE_MAP.set(k,{
    name:String(s.name||"Socio").trim()||"Socio",
    uid:String(s.user_id||""),
    avatar:s.avatar||null,
    lastSeen:now
   });
  }else{
   const isMe=!!(ME&&(String(ME.id)===String(s.user_id)||normKey(ME.name||"")===k));
   if(!isMe)ONLINE_MAP.delete(k);
  }
 });
}
async function syncServerPresence(offline=false){
 if(!ME||!getToken())return;
 try{
  const res=await api("/sync",{
   method:"POST",
   body:JSON.stringify(offline?{offline:true}:{heartbeat:true}),
   ...(offline?{keepalive:true}:{})
  });
  if(res&&Array.isArray(res.socios)){
   applyServerSocios(res.socios);
   if(tab==="socios")render();
  }
 }catch(e){}
}
const socioActions=x=>`<small style="color:var(--mut)">En calle: ${S(x.inStreet||0)} · Por cobrar: ${S(x.toCollect||0)}</small>`;
function vSocios(){
 const L=accountsList().map(x=>({...x,online:isSocioOnline(x)}));
 const act=L.filter(x=>x.status==="activo");
 const online=onlineSociosList();
 return `<div class="grid">
  <div class="card kpi"><small>En línea ahora</small><b>${online.length}</b><small>${online.length?online.map(o=>esc(o.name)).join(", "):"Nadie en línea"}</small></div>
  <div class="card kpi"><small>Socios activos</small><b>${act.length}</b></div>
  <div class="card kpi"><small>Saldo total de socios activos</small><b>${S(r2(act.reduce((a,x)=>a+x.saldo,0)))}</b></div>
 </div>
 <h3>Socios en línea en este momento</h3>
 ${online.length?`<div class="card" style="display:flex;flex-wrap:wrap;gap:10px;align-items:center">${online.map(o=>`<span style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:999px;border:1px solid var(--bd)">${avHTML({name:o.name,avatar:o.avatar},24)}<b>${esc(o.name)}</b>${o.me?"<small style='color:var(--mut)'>(tú)</small>":""}<span class="badge pagado">● En línea</span></span>`).join("")}</div>`:`<div class="card empty">No hay socios conectados en este momento.</div>`}
 <h3>Todos los socios</h3>
 <div class="card tablewrap"><table><tr><th>Socio</th><th>Conexión</th><th>Estado</th><th>Saldo actual</th><th>Detalle</th></tr>${L.map(x=>`<tr><td><span style="display:inline-flex;align-items:center">${avHTML({name:x.name,avatar:x.avatar},28)}${esc(x.name)}${x.me?" <small style='color:var(--mut)'>&nbsp;(tú)</small>":""}</span></td><td>${x.online?`<span class="badge pagado">● En línea</span>`:`<span style="color:var(--mut);font-size:12px">Desconectado</span>`}</td><td><span class="badge ${x.status==="activo"?"pagado":"vencido"}">${x.status==="activo"?"Activo":"Inactivo"}</span></td><td><b>${S(x.saldo)}</b></td><td>${socioActions(x)}</td></tr>`).join("")}</table></div>`}

/* ===================== Autenticación (JWT) y perfil ===================== */
const busy=(s,on)=>{const b=document.querySelector(s);if(b)b.disabled=on};
function vPerfil(){const a=ACC()||{name:"",user:""};
 return `<div class="card" style="max-width:520px"><div class="row" style="margin:0 0 12px;gap:16px;flex-wrap:nowrap"><span>${avHTML(a,84)}</span><div><b style="font-size:17px">${esc(a.name)}</b><div class="am">${esc(a.user)}</div><div class="row" style="margin:8px 0 0"><button class="btn sm" id="avUp">Cambiar foto</button>${a.avatar?`<button class="btn ghost sm" id="avDel">Quitar foto</button>`:""}</div></div></div>
 <label>Nombre</label><input id="pfName" value="${esc(a.name)}"><label>Correo</label><input value="${esc(a.user)}" disabled>
 <label>Nueva contraseña (déjalo vacío para no cambiarla)</label><input id="pfPw" type="password" autocomplete="new-password" placeholder="Mínimo 6 caracteres">
 <div class="row" style="margin:14px 0 0"><button class="btn" id="pfSave">Guardar cambios</button></div><small class="err" id="pfErr"></small></div>
 <div class="card" style="max-width:520px;margin-top:12px"><b>Respaldo de datos</b><p class="am" style="text-align:left">Tus datos viven en tu base de datos en Neon. Aquí puedes descargar una copia (JSON) o importar una anterior (reemplaza lo actual).</p><div class="row" style="margin:0"><button class="btn ghost sm" id="bkExp">Descargar respaldo</button><button class="btn ghost sm" id="bkImp">Importar respaldo</button></div></div>`}
const readAvatar=f=>new Promise((ok,no)=>{const r=new FileReader();r.onload=()=>{const im=new Image();im.onload=()=>{const c=document.createElement("canvas");c.width=c.height=160;const m=Math.min(im.width,im.height);c.getContext("2d").drawImage(im,(im.width-m)/2,(im.height-m)/2,m,m,0,0,160,160);ok(c.toDataURL("image/jpeg",.85))};im.onerror=no;im.src=r.result};r.onerror=no;r.readAsDataURL(f)});

async function saveProfile(){const e=$("#pfErr"),nm=$("#pfName").value.trim(),pw=$("#pfPw").value;e.textContent="";
 if(!nm){e.textContent="Escribe tu nombre.";return}
 if(pw&&pw.length<6){e.textContent="La contraseña debe tener al menos 6 caracteres.";return}
 busy("#pfSave",true);
 try{if(pw)await api("/auth",{method:"POST",body:JSON.stringify({action:"change_password",newPassword:pw})});
  ME.name=nm;await pushProfile(true);if($("#pfPw"))$("#pfPw").value="";setWho();render();say(pw?"Perfil y contraseña actualizados.":"Perfil actualizado.")}
 catch(x){e.textContent=errMsg(x)}
 finally{busy("#pfSave",false)}}

function enter(){ensureNumbers();$("#auth").hidden=true;setWho();pruneOnlineSocios();render();check();cloud("ok")}

async function startSession(user){
 $("#boot").hidden=false;
 try{ME={id:user.id,user:user.email,name:user.name||String(user.email).split("@")[0],...(user.avatar?{avatar:user.avatar}:{})};
  await loadAll();recovery=false;enter()}
 catch(x){ME=null;throw x}
 finally{$("#boot").hidden=true}}

async function logout(){
 if(ME&&unsaved){try{await sync()}catch(e){}if(unsaved&&!confirm("Hay cambios sin guardar en la nube. Si cierras sesión se perderán. ¿Cerrar sesión de todos modos?"))return}
 try{await syncServerPresence(true)}catch(e){}
 broadcastPresence("offline");ONLINE_MAP.clear();ME=null;DB=emptyDB();SNAP=makeSnap();unsaved=false;setToken("");$("#view").innerHTML="";cloud("");
 showAuth()}

async function doLogin(){const e=$("#e1"),em=$("#lu").value.trim().toLowerCase(),pw=$("#lp").value;e.textContent="";
 if(!okMail(em)||!pw){e.textContent="Escribe tu correo y contraseña.";return}
 busy("#bLogin",true);
 try{const d=await api("/auth",{method:"POST",body:JSON.stringify({action:"login",email:em,password:pw})});
  setToken(d.token);$("#lp").value="";await startSession(d.user)}
 catch(x){e.textContent=errMsg(x)}
 finally{busy("#bLogin",false)}}

async function doReg(){const e=$("#e2"),name=$("#rn").value.trim(),em=$("#ru").value.trim().toLowerCase(),p=$("#rp").value;e.textContent="";
 if(!name||!okMail(em)){e.textContent="Escribe tu nombre y un correo válido.";return}
 if(p.length<6){e.textContent="La contraseña debe tener al menos 6 caracteres.";return}
 if(p!==$("#rp2").value){e.textContent="Las contraseñas no coinciden.";return}
 busy("#bReg",true);
 try{const d=await api("/auth",{method:"POST",body:JSON.stringify({action:"register",name,email:em,password:p})});
  setToken(d.token);$("#rp").value=$("#rp2").value="";await startSession(d.user)}
 catch(x){e.textContent=errMsg(x)}
 finally{busy("#bReg",false)}}

async function doFind(){const e=$("#e3"),em=$("#fu").value.trim().toLowerCase();e.textContent="";
 if(!okMail(em)){e.textContent="Escribe el correo de tu cuenta.";return}
 say("Contacta al administrador del sistema para restablecer tu contraseña.");panel("pLogin")}

async function doNewPw(){const e=$("#e4"),p=$("#np1").value;e.textContent="";
 if(p.length<6){e.textContent="La contraseña debe tener al menos 6 caracteres.";return}
 if(p!==$("#np2").value){e.textContent="Las contraseñas no coinciden.";return}
 busy("#bNewPw",true);
 try{await api("/auth",{method:"POST",body:JSON.stringify({action:"change_password",newPassword:p})});
  recovery=false;$("#np1").value=$("#np2").value="";say("Contraseña actualizada.");panel("pLogin")}
 catch(x){e.textContent=errMsg(x)}
 finally{busy("#bNewPw",false)}}

$("#bLogin").onclick=doLogin;$("#bReg").onclick=doReg;$("#bFind").onclick=doFind;$("#bNewPw").onclick=doNewPw;
$("#goForgot").onclick=()=>panel("pForgot");$("#goReg").onclick=()=>panel("pReg");$("#goLogin1").onclick=$("#goLogin2").onclick=()=>panel("pLogin");
$("#auth").addEventListener("keydown",e=>{if(e.key!=="Enter")return;const v=["pLogin","pReg","pForgot","pNew"].find(p=>!$("#"+p).hidden);const b={pLogin:"bLogin",pReg:"bReg",pForgot:"bFind",pNew:"bNewPw"}[v];if(b)$("#"+b).click()});

/* Respaldo (JSON) */
function exportBackup(){const a=document.createElement("a");
 a.href=URL.createObjectURL(new Blob([JSON.stringify(DB,null,1)],{type:"application/json"}));a.download="prestamos-"+iso()+".json";
 document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),4000)}
async function importBackup(file){
 try{const d=JSON.parse(await file.text());
  if(!(Array.isArray(d.loans)&&Array.isArray(d.payments)))throw 0;
  if(!confirm("Esto reemplazará tus datos actuales. ¿Continuar?"))return;
  const loans=d.loans.filter(l=>l&&l.id&&l.deliveryDate&&l.dueDate&&+l.amount>0),ids=new Set(loans.map(l=>l.id));
  DB={loans,payments:d.payments.filter(p=>p&&p.id&&p.date&&ids.has(p.loanId)),expenses:(Array.isArray(d.expenses)?d.expenses:[]).filter(x=>x&&x.id&&x.date),capital:+d.capital||0};
  ensureNumbers();save();render();say("Datos importados.")}
 catch(x){say("Archivo no válido.")}}
document.addEventListener("click",e=>{const t=e.target;if(!t||!t.id)return;if(t.id==="bkExp")exportBackup();else if(t.id==="bkImp")$("#file").click()});
$("#cloud").onclick=()=>{if(unsaved&&!syncing)sync()};

/* Arranque */
async function boot(){
 if(!getToken()){showAuth();return}
 try{
  const me=await api("/auth",{method:"POST",body:JSON.stringify({action:"me"})});
  await startSession(me.user);
 }catch(x){
  setToken("");
  showAuth();
 }
}
window.addEventListener("online",()=>{if(unsaved&&!syncing)sync()});
setInterval(()=>{if(unsaved&&!syncing&&ME)sync()},30000);
window.addEventListener("beforeunload",e=>{if(unsaved||syncing){e.preventDefault();e.returnValue=""}});
/* Al volver a la pestaña, trae los cambios hechos desde otro dispositivo */
document.addEventListener("visibilitychange",async()=>{
 if(document.hidden||!ME||syncing||unsaved||document.querySelector("dialog[open]")||Date.now()-lastLoad<30000)return;
 try{await loadAll();render()}catch(e){}});

$("#sbOut").onclick=logout;$("#lockM").onclick=logout;
$("#sbNot").onclick=()=>$("#bell").click();
function openPrint(id){const s=summary(DB.loans.find(x=>x.id===id));$("#doc").innerHTML=svgPages(fichaPages(s));$("#dPrint").dataset.id=id;$("#dPrint").showModal()}
$("#pdfPr").onclick=()=>{try{window.print()}catch(e){say("Tu navegador bloqueó la impresión aquí. Usa Descargar PDF e imprímelo desde el archivo.")}};
$("#pdfDl").onclick=async()=>{const l=DB.loans.find(x=>x.id===$("#dPrint").dataset.id),b=$("#pdfDl");
 const fn=("Ficha_"+l.firstName+"_"+l.lastName+"_"+l.dni+".pdf").replace(/[^\w.\-]+/g,"_");b.disabled=true;b.textContent="Generando…";
 try{const J=window.jspdf&&window.jspdf.jsPDF;if(!J)throw 0;const doc=new J({unit:"pt",format:"a4",compress:true});
  fichaPages(summary(l)).forEach((ops,i)=>{if(i)doc.addPage();ops.forEach(o=>pdfOp(doc,o))});
  const blob=doc.output("blob");
  {const a=document.createElement("a");a.href=URL.createObjectURL(blob);a.download=fn;document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),4000)}}
 catch(e){if(!(e&&e.code==="declined"))say("No se pudo generar el PDF. Usa Imprimir y elige Guardar como PDF.")}
 finally{b.disabled=false;b.textContent="⬇️ Descargar PDF"}};
function applyTheme(){let t="auto";try{t=localStorage.getItem("mcp_theme")||"auto"}catch(e){}const r=document.documentElement;t==="auto"?r.removeAttribute("data-theme"):r.setAttribute("data-theme",t);const lb={auto:"🌗 Tema: automático",light:"☀️ Tema: claro",dark:"🌙 Tema: oscuro"}[t];$("#sbTh").textContent=lb;$("#thM").textContent=lb.slice(0,2)}
function cycleTheme(){let t="auto";try{t=localStorage.getItem("mcp_theme")||"auto"}catch(e){}const n=["auto","light","dark"][(["auto","light","dark"].indexOf(t)+1)%3];try{localStorage.setItem("mcp_theme",n)}catch(e){}applyTheme()}
$("#sbTh").onclick=$("#thM").onclick=cycleTheme;applyTheme();
$("#hLogo").setAttribute("role","button");$("#hLogo").setAttribute("aria-label","Abrir menú");
$("#hLogo").onclick=()=>{if(matchMedia("(max-width:899px)").matches)document.body.classList.toggle("menu")};
$("#scrim").onclick=()=>document.body.classList.remove("menu");
document.addEventListener("click",e=>{const b=e.target.closest&&e.target.closest("#side button,#who");if(b&&b.id!=="sbTh")document.body.classList.remove("menu")});
document.addEventListener("keydown",e=>{if(e.key==="Escape")document.body.classList.remove("menu")});
let lastDay=iso();
function check(){if(!logged())return;if(lastDay!==iso()){lastDay=iso();render();return}calcRem(DB.loans.map(l=>summary(l)));alertsOnce()}
setInterval(check,6e4);document.addEventListener("visibilitychange",()=>{if(!document.hidden){pruneOnlineSocios();check();if(tab==="socios"&&logged())render()}});
setInterval(()=>{if(!logged())return;pruneOnlineSocios();syncServerPresence(false);if(tab==="socios")render()},15000);

if(BC){
 BC.onmessage=ev=>{
  const d=ev&&ev.data;
  if(!d||!d.entry)return;
  const k=normKey(d.entry.name||d.entry.username||d.entry.uid||"");
  if(!k)return;
  if(d.type==="offline"||d.entry.online===false){
   ONLINE_MAP.delete(k);
  }else{
   ONLINE_MAP.set(k,{name:String(d.entry.name||d.entry.username||"Socio").trim()||"Socio",uid:d.entry.uid||"",avatar:d.entry.avatar||null,lastSeen:d.entry.lastSeen||Date.now(),tabId:d.entry.tabId});
  }
  if(logged()&&tab==="socios")render();
 };
}
window.addEventListener("storage",e=>{
 if(e.key===PRESENCE_KEY){
  ONLINE_MAP.clear();
  pruneOnlineSocios();
  if(logged()&&tab==="socios")render();
 }
});
window.addEventListener("focus",()=>{if(logged()){pruneOnlineSocios();if(tab==="socios")render()}});
window.addEventListener("pagehide",()=>{syncServerPresence(true);broadcastPresence("offline")});

boot();
