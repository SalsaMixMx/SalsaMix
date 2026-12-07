/* ---------------- STATE ---------------- */
let clients = [];
let notes = [];
let payments = [];
let catalog = [];
let inventoryMovements = [];
let visits = [];
let productCosts = []; // [{id: productId, cost}] solo para el administrador
let sellers = [];
let loaded = false;
let currentUser = null;
let currentProfile = null;
let deferredInstallPrompt = null;
let unsubscribeCloud = null;
let unsubscribeUsers = null;
let syncState = 'idle'; // idle | cached | syncing | online | offline | permission | error

const state = {
  tab: 'clientes',
  clientDetailId: null,
  routeDay: 'todos',
  search: '',
  topMenuOpen: false,
  selectedSellerId: null,
  smartRoute: null, // {day, ids, chunks, currentChunk}
  clientMap: null,
  modal: null, // {type, payload}
  period: 'mes', // hoy | semana | mes | todo (filtro de Ventas, Reportes y Vendedores)
  salesSearch: '',
  salesLimit: 50,
};

const DAY_LABELS = ['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'];
const DAY_SHORT = ['L','M','M','J','V','S','D'];

// Fecha de hoy en la hora local del teléfono (no en UTC), para que después de las 6 pm
// en México las notas, pagos y visitas no queden con la fecha de mañana.
function todayISO(){
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
}
function uid(){ return Date.now().toString(36) + Math.random().toString(36).slice(2,7); }
function esc(s){ return (s==null?'':String(s)).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }
function fmt(n){
  n = Number(n) || 0;

  return 'MX$' + n.toLocaleString('es-MX', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2
  });
}
function fmtDate(iso){
  if(!iso) return '';
  const d = new Date(iso+'T00:00:00');
  return d.toLocaleDateString('es-MX',{day:'2-digit',month:'short',year:'numeric'});
}
function paymentMethodLabel(method){
  const labels = {
    efectivo: 'Efectivo',
    transferencia: 'Transferencia',
    tarjeta: 'Tarjeta'
  };
  return labels[method] || 'Método no especificado';
}
function noteFolio(note){
  if(note?.folio) return note.folio;
  const year=(note?.date||todayISO()).slice(0,4) || String(new Date().getFullYear());
  const source=String(note?.id||'').replace(/[^a-z0-9]/gi,'').toUpperCase();
  const suffix=(source.slice(-6)||'000001').padStart(6,'0');
  const prefix=isConsignmentNote(note) ? 'C' : (note?.fulfillmentStatus==='pedido' ? 'P' : 'V');
  return `${prefix}-${year}-${suffix}`;
}
function sellerFolioCode(){
  const raw = String(currentUser?.uid||'ADMN').replace(/[^a-z0-9]/gi,'').toUpperCase();
  return (raw.slice(0,4) || 'ADMN');
}
/* Folio único: tipo-año-código del vendedor-consecutivo (ej. V-2026-AB12-00001).
   Cada vendedor lleva su propio consecutivo, así dos teléfonos sin conexión no
   generan el mismo folio, y las notas canceladas conservan el suyo. */
function nextNoteFolio(data){
  const year=(data.date||todayISO()).slice(0,4);
  const prefix=data.saleType==='consignacion' ? 'C' : (data.fulfillmentStatus==='pedido' ? 'P' : 'V');
  const base=`${prefix}-${year}-${sellerFolioCode()}-`;
  const used=[...knownNoteFolios, ...notes.map(n=>String(n.folio||''))]
    .filter(f=>f.startsWith(base))
    .map(f=>Number(f.slice(base.length))||0);
  const next=(Math.max(0,...used)+1).toString().padStart(5,'0');
  return base+next;
}
function formatTicketDate(note){
  const source=note?.createdAt || note?.createdAtISO || (note?.date ? `${note.date}T12:00:00` : new Date().toISOString());
  return new Date(source).toLocaleString('es-MX',{day:'2-digit',month:'2-digit',year:'numeric',hour:'2-digit',minute:'2-digit'});
}
function mondayIndexToday(){ const j = new Date().getDay(); return j===0?6:j-1; }
function isoFromDate(d){ return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; }
const PERIOD_LABELS = { hoy:'Hoy', semana:'Semana', mes:'Mes', todo:'Todo' };
function periodStart(period){
  const d = new Date();
  if(period==='hoy') return isoFromDate(d);
  if(period==='semana'){ d.setDate(d.getDate()-mondayIndexToday()); return isoFromDate(d); }
  if(period==='mes'){ d.setDate(1); return isoFromDate(d); }
  return null;
}
function inPeriod(date, period=state.period){
  const start = periodStart(period);
  return !start || (date||'') >= start;
}
function periodChips(){
  return `<div class="chiprow" style="margin-bottom:10px;">${Object.entries(PERIOD_LABELS).map(([k,v])=>`<div class="chip ${state.period===k?'on':''}" onclick="setPeriod('${k}')">${v}</div>`).join('')}</div>`;
}
function setPeriod(period){ state.period=period; state.salesLimit=50; renderApp(); }
function daysSince(iso){
  if(!iso) return Infinity;
  const [y,m,d] = iso.split('-').map(Number);
  return Math.floor((new Date(new Date().getFullYear(), new Date().getMonth(), new Date().getDate()) - new Date(y, m-1, d))/86400000);
}

/* ---------------- AUTENTICACIÓN ---------------- */
function currentActor(){
  return {
    userId: currentUser ? currentUser.uid : null,
    userEmail: currentUser ? (currentUser.email || '') : '',
    userName: currentProfile ? (currentProfile.name || currentProfile.email || 'Usuario') : 'Usuario',
    userRole: currentProfile ? (currentProfile.role || 'vendedor') : 'vendedor',
  };
}
function isAdmin(){ return currentProfile && currentProfile.role === 'admin'; }
function sellerById(uid){ return sellers.find(s=>s.uid===uid); }
function sellerName(uid){
  const seller = sellerById(uid);
  return seller ? (seller.name || seller.email || 'Vendedor') : 'Sin asignar';
}
function visibleClients(){
  if(isAdmin()) return clients;
  return clients.filter(c=>c.assignedTo===currentUser?.uid || (!c.assignedTo && c.createdBy===currentUser?.uid));
}
function visibleClientIds(){ return new Set(visibleClients().map(c=>c.id)); }
function visibleNotes(){
  if(isAdmin()) return notes;
  const ids=visibleClientIds();
  return notes.filter(n=>ids.has(n.clientId) || n.createdBy===currentUser?.uid);
}
function visiblePayments(){
  if(isAdmin()) return payments;
  const ids=visibleClientIds();
  return payments.filter(p=>ids.has(p.clientId) || p.createdBy===currentUser?.uid);
}
function canAccessClient(id){ return isAdmin() || visibleClientIds().has(id); }

function actorFields(prefix='created'){
  const actor = currentActor();
  return {
    [`${prefix}By`]: actor.userId,
    [`${prefix}ByName`]: actor.userName,
    [`${prefix}ByEmail`]: actor.userEmail,
    [`${prefix}At`]: new Date().toISOString(),
  };
}
function renderAuth(){
  const root = document.getElementById('auth-root');
  const shell = document.getElementById('shell');
  if(currentUser && currentProfile){
    root.innerHTML='';
    shell.style.display='flex';
    return;
  }
  shell.style.display='none';
  root.innerHTML=`<div class="auth-screen">
    <div class="auth-card">
      <div class="auth-brand"><img src="assets/img/logo-full.png" alt="SalsaMix - Pruébala con todo" class="auth-logo"></div>
      <div class="auth-title">Iniciar sesión</div>
      <div class="auth-subtitle">Accede con la cuenta asignada a tu vendedor.</div>
      <form onsubmit="submitLogin(event)">
        <label>Correo electrónico</label>
        <input id="login-email" type="email" autocomplete="username" required placeholder="vendedor@empresa.com">
        <label>Contraseña</label>
        <input id="login-password" type="password" autocomplete="current-password" required minlength="6" placeholder="••••••••">
        <div id="login-error" class="auth-error"${window.salsamixAuthNotice?' style="display:block;"':''}>${esc(window.salsamixAuthNotice||'')}</div>
        <button id="login-button" class="btn btn-primary btn-block" type="submit" style="margin-top:14px;">Entrar</button>
        <button class="btn btn-outline btn-block" type="button" style="margin-top:8px;" onclick="requestPasswordReset()">Olvidé mi contraseña</button>
      </form>
      <div class="auth-help">¿No tienes cuenta? Pídela al administrador.</div>
    </div>
  </div>`;
}
async function submitLogin(event){
  event.preventDefault();
  const email=document.getElementById('login-email').value.trim();
  const password=document.getElementById('login-password').value;
  const button=document.getElementById('login-button');
  const errorBox=document.getElementById('login-error');
  window.salsamixAuthNotice='';
  button.disabled=true; button.textContent='Entrando...'; errorBox.style.display='none';
  try{
    await window.firebaseAuth.login(email,password);
  }catch(error){
    const messages={
      'auth/invalid-credential':'Correo o contraseña incorrectos.',
      'auth/user-disabled':'Esta cuenta está desactivada.',
      'auth/too-many-requests':'Demasiados intentos. Espera unos minutos.',
      'auth/network-request-failed':'No hay conexión a internet.'
    };
    errorBox.textContent=messages[error.code]||'No se pudo iniciar sesión.';
    errorBox.style.display='block';
  }finally{
    button.disabled=false; button.textContent='Entrar';
  }
}
async function requestPasswordReset(){
  const email=(document.getElementById('login-email')?.value||'').trim();
  if(!email){ showToast('Escribe primero tu correo'); return; }
  try{ await window.firebaseAuth.resetPassword(email); showToast('Enviamos el enlace de recuperación'); }
  catch(error){ showToast('No se pudo enviar el enlace'); }
}
async function logoutUser(){
  try{ await window.firebaseAuth.logout(); }
  catch(error){ showToast('No se pudo cerrar la sesión'); }
}

/* ---------------- STORAGE / FIREBASE ---------------- */
const STORAGE_KEYS = {
  clients: 'clients-data',
  notes: 'notes-data',
  payments: 'payments-data',
  catalog: 'catalog-data',
  inventoryMovements: 'inventory-movements-data',
  visits: 'visits-data',
  productCosts: 'product-costs-data',
};
const COLLECTION_NAMES = ['clients','notes','payments','catalog','inventoryMovements','visits','productCosts'];
// Registros que se cancelan (se marcan con deletedAt) en lugar de borrarse.
const SOFT_DELETABLE = ['clients','notes','payments','visits'];
// Descuento extra máximo que un vendedor puede dar por nota (el administrador no tiene límite).
const SELLER_MAX_EXTRA_DISCOUNT = 10;
function getCollection(name){
  return {clients, notes, payments, catalog, inventoryMovements, visits, productCosts}[name] || [];
}
function setCollection(name, value){
  if(name==='clients') clients=value;
  else if(name==='notes') notes=value;
  else if(name==='payments') payments=value;
  else if(name==='catalog') catalog=value;
  else if(name==='inventoryMovements') inventoryMovements=value;
  else if(name==='visits') visits=value;
  else if(name==='productCosts') productCosts=value;
}
// Folios usados (incluye notas canceladas) para no repetir números.
const knownNoteFolios = new Set();
function registerFolios(list){ (list||[]).forEach(n=>{ if(n && n.folio) knownNoteFolios.add(String(n.folio)); }); }
function liveRecords(name, list){
  return SOFT_DELETABLE.includes(name) ? (list||[]).filter(item=>item && !item.deletedAt) : (list||[]);
}

function scopedStorageKey(key){
  const uid=currentUser?.uid || 'anonymous';
  return `salsamix:${uid}:${key}`;
}

async function readLegacyValue(key){
  try{
    if(window.storage && typeof window.storage.get === 'function'){
      const result = await window.storage.get(key);
      if(result && result.value) return JSON.parse(result.value);
    }
  }catch(e){ console.warn('No se pudo leer window.storage:', key, e); }
  try{
    const scoped=localStorage.getItem(scopedStorageKey(key));
    if(scoped) return JSON.parse(scoped);
    if(isAdmin()){
      const legacy=localStorage.getItem(key);
      return legacy ? JSON.parse(legacy) : [];
    }
    return [];
  }catch(e){ return []; }
}

function saveLocalBackup(key, value){
  try{ localStorage.setItem(scopedStorageKey(key), JSON.stringify(value)); }catch(e){}
}


/* ---- Registro de lo último sincronizado ----
   Para cada colección se guarda una copia de cómo estaba cada registro la última vez
   que coincidió con la nube. Al guardar se comparan las listas y solo se envía lo que
   cambió en este dispositivo: registros nuevos, campos modificados y registros que el
   usuario eliminó. Así no se reescribe la colección completa ni se borran o pisan los
   registros que otros usuarios guardaron mientras tanto. */
const lastSynced = {};
function stableStringify(value){
  if(value===undefined) return 'undefined';
  if(value===null || typeof value!=='object') return JSON.stringify(value);
  if(Array.isArray(value)) return '['+value.map(stableStringify).join(',')+']';
  return '{'+Object.keys(value).filter(k=>value[k]!==undefined).sort()
    .map(k=>JSON.stringify(k)+':'+stableStringify(value[k])).join(',')+'}';
}
function rememberSynced(name, items){
  lastSynced[name] = new Map((items||[]).filter(item=>item && item.id)
    .map(item=>[item.id, JSON.parse(JSON.stringify(item))]));
}
function diffCollection(name, items){
  const previous = lastSynced[name] || new Map();
  const creates=[], updates=[], deletes=[];
  const seen = new Set();
  (items||[]).forEach(item=>{
    if(!item || !item.id) return;
    seen.add(item.id);
    const before = previous.get(item.id);
    if(!before){ creates.push({id:item.id, data:item}); return; }
    const set={}, remove=[], increments={};
    Object.keys(item).forEach(key=>{
      if(key==='id' || item[key]===undefined) return;
      if(stableStringify(item[key])===stableStringify(before[key])) return;
      // Las existencias se envían como incremento (+/-) para que dos ventas
      // simultáneas del mismo producto se sumen en lugar de pisarse.
      if(name==='catalog' && key==='stock' && Number.isFinite(Number(item[key])) && Number.isFinite(Number(before[key]))){
        increments.stock = Number(item[key]) - Number(before[key]);
      }else{
        set[key] = item[key];
      }
    });
    Object.keys(before).forEach(key=>{ if(key!=='id' && item[key]===undefined) remove.push(key); });
    if(Object.keys(set).length || remove.length || Object.keys(increments).length){
      updates.push({id:item.id, set, remove, increments});
    }
  });
  previous.forEach((_, id)=>{ if(!seen.has(id)) deletes.push(id); });
  return {creates, updates, deletes};
}
function rememberAllSynced(){
  COLLECTION_NAMES.forEach(name=>rememberSynced(name, getCollection(name)));
}

async function loadLocalSnapshot(){
  const values = await Promise.all([
    readLegacyValue(STORAGE_KEYS.clients),
    readLegacyValue(STORAGE_KEYS.notes),
    readLegacyValue(STORAGE_KEYS.payments),
    readLegacyValue(STORAGE_KEYS.catalog),
    readLegacyValue(STORAGE_KEYS.inventoryMovements),
    readLegacyValue(STORAGE_KEYS.visits),
    readLegacyValue(STORAGE_KEYS.productCosts),
  ]);
  COLLECTION_NAMES.forEach((name,index)=>{
    const list = Array.isArray(values[index]) ? values[index] : [];
    if(name==='notes') registerFolios(list);
    setCollection(name, liveRecords(name, list));
  });
  invalidateMemo();
  rememberAllSynced();
  loaded = true;
  syncState = 'cached';
}

function persistCurrentSnapshot(){
  saveLocalBackup(STORAGE_KEYS.clients, clients);
  saveLocalBackup(STORAGE_KEYS.notes, notes);
  saveLocalBackup(STORAGE_KEYS.payments, payments);
  saveLocalBackup(STORAGE_KEYS.catalog, catalog);
  saveLocalBackup(STORAGE_KEYS.inventoryMovements, inventoryMovements);
  saveLocalBackup(STORAGE_KEYS.visits, visits);
  saveLocalBackup(STORAGE_KEYS.productCosts, productCosts);
}

let cloudReadFailures = [];
let cloudRenderPending = false;
function scheduleRender(){
  // Varias colecciones avisan casi al mismo tiempo; se redibuja una sola vez.
  if(cloudRenderPending) return;
  cloudRenderPending = true;
  const run = ()=>{ cloudRenderPending=false; if(loaded) renderApp(); };
  if(typeof requestAnimationFrame==='function') requestAnimationFrame(run); else setTimeout(run,16);
}
function applyCloudUpdate(data){
  COLLECTION_NAMES.forEach(name=>{
    if(!data[name]) return;
    if(name==='notes') registerFolios(data[name]);
    setCollection(name, liveRecords(name, data[name]));
    rememberSynced(name, getCollection(name));
  });
  invalidateMemo();
  persistCurrentSnapshot();
  syncState = cloudReadFailures.some(f=>f.code==='permission-denied') ? 'permission' : 'online';
  scheduleRender();
}

async function syncCloudInBackground(){
  syncState = 'syncing';
  if(loaded) renderHeader();
  try{
    await window.firebaseReady;
    const [cloud, profiles] = await Promise.all([
      window.firebaseStore.loadAll(),
      window.firebaseStore.loadUsers(),
    ]);
    sellers = profiles || [];
    const cloudHasData = Object.values(cloud.exists || {}).some(Boolean);
    const failed = cloud.failed || [];
    cloudReadFailures = failed;

    if(cloudHasData || failed.length){
      // Solo se reemplazan las colecciones que sí se pudieron leer.
      const update = {};
      COLLECTION_NAMES.forEach(name=>{ if(Array.isArray(cloud[name])) update[name]=cloud[name]; });
      applyCloudUpdate(update);
    }else{
      await window.firebaseStore.saveAll({clients, notes, payments, catalog, inventoryMovements, visits, productCosts});
      rememberAllSynced();
      syncState = 'online';
    }

    if(failed.length){
      syncState = failed.some(f=>f.code==='permission-denied') ? 'permission' : 'error';
      if(loaded){
        renderHeader();
        showToast(failed.some(f=>f.code==='permission-denied')
          ? 'Faltan permisos en Firebase. Publica las reglas nuevas (firestore.rules).'
          : 'Parte de los datos no se pudo actualizar. Reintentaremos.');
      }
    }
    if(unsubscribeCloud) unsubscribeCloud();
    if(unsubscribeUsers) unsubscribeUsers();
    unsubscribeCloud = window.firebaseStore.subscribe(applyCloudUpdate);
    unsubscribeUsers = window.firebaseStore.subscribeUsers((profiles)=>{
      sellers = profiles;
      if(!cloudReadFailures.length) syncState = 'online';
      if(loaded) renderApp();
    });
    persistCurrentSnapshot();
    // Solo mueve los costos si la colección de costos se pudo leer (reglas publicadas).
    if(isAdmin() && !failed.some(f=>f.name==='productCosts')) migrateCostsOutOfCatalog();
    if(loaded) renderApp();
  }catch(e){
    console.error(e);
    if(e?.code === 'permission-denied' || String(e?.message||'').toLowerCase().includes('insufficient permissions')){
      syncState = 'permission';
      if(loaded){ renderHeader(); showToast('Firebase rechazó el acceso. Revisa las reglas de seguridad.'); }
    }else if(!navigator.onLine){
      syncState = 'offline';
      if(loaded){ renderHeader(); showToast('Sin internet. Mostrando datos guardados.'); }
    }else{
      syncState = 'error';
      if(loaded){ renderHeader(); showToast('Error de sincronización con Firebase. Reintentaremos automáticamente.'); }
    }
  }
}

async function loadAll(){
  // Muestra primero el último respaldo local para que la app abra de inmediato.
  await loadLocalSnapshot();
  renderApp();
  // Firebase se actualiza sin bloquear la interfaz.
  syncCloudInBackground();
}

async function saveCollection(name, value, localKey){
  invalidateMemo();
  // El cambio se guarda de inmediato en el dispositivo.
  saveLocalBackup(localKey, value);
  // Solo se envía lo que cambió desde la última sincronización (se calcula ya, antes de
  // cualquier espera, para no mezclarlo con datos que lleguen de la nube).
  const changes = diffCollection(name, value);
  rememberSynced(name, value);
  return pushChanges(name, changes);
}
async function pushChanges(name, changes){
  if(!changes.creates.length && !changes.updates.length && !changes.deletes.length) return;
  syncState = navigator.onLine ? 'syncing' : 'offline';
  if(loaded) renderHeader();
  try{
    await window.firebaseReady;
    // Sin señal, Firestore guarda el cambio en el teléfono y lo envía al reconectar.
    await window.firebaseStore.applyChanges(name, changes);
    syncState = 'online';
  }catch(e){
    console.error(e);
    syncState = 'error';
    if(e?.code === 'permission-denied'){
      showToast('La nube rechazó este cambio por permisos. Avisa al administrador.');
    }else{
      showToast('No se pudo sincronizar el cambio. Revisa tu conexión.');
    }
  }
  if(loaded) renderHeader();
}
async function saveClients(){ return saveCollection('clients', clients, STORAGE_KEYS.clients); }
async function saveNotes(){ return saveCollection('notes', notes, STORAGE_KEYS.notes); }
async function savePayments(){ return saveCollection('payments', payments, STORAGE_KEYS.payments); }
async function saveCatalog(){ return saveCollection('catalog', catalog, STORAGE_KEYS.catalog); }
async function saveInventoryMovements(){ return saveCollection('inventoryMovements', inventoryMovements, STORAGE_KEYS.inventoryMovements); }
async function saveVisits(){ return saveCollection('visits', visits, STORAGE_KEYS.visits); }
async function saveProductCosts(){ return saveCollection('productCosts', productCosts, STORAGE_KEYS.productCosts); }

/* Cancela registros: en la nube se marcan con deletedAt (quedan para auditoría y el folio
   no se reutiliza) y en la app desaparecen de las listas. */
function softDeleteRecords(name, ids){
  const idSet = new Set((ids||[]).filter(Boolean));
  if(!idSet.size) return;
  const stamp = { deletedAt:new Date().toISOString(), deletedBy:currentUser?.uid||null, deletedByName:currentActor().userName };
  const known = lastSynced[name] || new Map();
  const updates = [...idSet].filter(id=>known.has(id)).map(id=>({id, set:stamp}));
  setCollection(name, getCollection(name).filter(item=>!idSet.has(item.id)));
  idSet.forEach(id=>known.delete(id));
  invalidateMemo();
  saveLocalBackup(STORAGE_KEYS[name], getCollection(name));
  pushChanges(name, {creates:[], updates, deletes:[]});
}

/* ---- Costos de producto (solo administrador) ---- */
function productCost(productId){
  const entry = productCosts.find(c=>c.id===productId);
  if(entry) return Number(entry.cost)||0;
  const legacy = catalog.find(p=>p.id===productId);
  return Number(legacy?.cost)||0;
}
function setProductCost(productId, cost){
  if(!isAdmin()) return;
  const value = Math.max(0, Number(cost)||0);
  const entry = productCosts.find(c=>c.id===productId);
  if(entry){ entry.cost=value; Object.assign(entry, actorFields('updated')); }
  else productCosts.push({ id:productId, cost:value, ...actorFields('created') });
  saveProductCosts();
}
// Los costos viejos estaban dentro del catálogo (visibles para vendedores): se mueven aparte.
function migrateCostsOutOfCatalog(){
  if(!isAdmin()) return;
  const withCost = catalog.filter(p=>p.cost!==undefined);
  if(!withCost.length) return;
  withCost.forEach(p=>{
    if(!productCosts.some(c=>c.id===p.id)) productCosts.push({ id:p.id, cost:Number(p.cost)||0, ...actorFields('created') });
    delete p.cost;
  });
  saveProductCosts();
  saveCatalog();
}

/* ---- Memoria de cálculos por pantalla ----
   Saldos y estados de notas se calculan una vez por redibujo en lugar de recorrer
   todas las notas por cada cliente. */
let memo = null;
function invalidateMemo(){ memo = null; }
function getMemo(){
  if(memo) return memo;
  const notesByClient = new Map(), paymentsByClient = new Map();
  notes.forEach(n=>{ if(!notesByClient.has(n.clientId)) notesByClient.set(n.clientId, []); notesByClient.get(n.clientId).push(n); });
  payments.forEach(p=>{ if(!paymentsByClient.has(p.clientId)) paymentsByClient.set(p.clientId, []); paymentsByClient.get(p.clientId).push(p); });
  memo = { notesByClient, paymentsByClient, balances:new Map(), statusMap:null };
  return memo;
}

function showToast(msg){
  const root = document.getElementById('toast-root');
  root.innerHTML = `<div class="toast">${esc(msg)}</div>`;
  setTimeout(()=>{ if(root.firstChild) root.innerHTML=''; }, 2200);
}

/* ---- Evita doble toque: una acción de guardado a la vez ---- */
let actionBusy = false;
async function runOnce(fn){
  if(actionBusy) return;
  actionBusy = true;
  try{ return await fn(); }
  finally{ setTimeout(()=>{ actionBusy=false; }, 600); }
}

/* ---------------- DATA HELPERS ---------------- */
function getClient(id){ return clients.find(c=>c.id===id); }
function isDeliveredNote(note){ return note.fulfillmentStatus !== 'pedido'; }
function isConsignmentNote(note){ return note.saleType === 'consignacion'; }
function isCollectableNote(note){ return isDeliveredNote(note) && !isConsignmentNote(note); }
function clientTypeLabel(type){ return type==='punto_venta' ? 'Punto de venta' : 'Cliente'; }

function notesFor(id){ return (getMemo().notesByClient.get(id)||[]).slice().sort((a,b)=> (b.date||'').localeCompare(a.date||'')); }
function paymentsFor(id){ return (getMemo().paymentsByClient.get(id)||[]).slice().sort((a,b)=> (b.date||'').localeCompare(a.date||'')); }
function balanceFor(id){
  const m = getMemo();
  if(m.balances.has(id)) return m.balances.get(id);
  const collectableNotes = (m.notesByClient.get(id)||[]).filter(isCollectableNote);
  const totalVentas = collectableNotes.reduce((s,n)=>s+(Number(n.total)||0),0);
  const totalPagadoVenta = collectableNotes.reduce((s,n)=>s+(Number(n.paid)||0),0);
  // Los anticipos de pedidos por entregar quedan apartados para ese pedido.
  const statusMap = computeEffectiveNoteStatuses();
  const reservedForOrders = (m.notesByClient.get(id)||[]).filter(n=>!isDeliveredNote(n)).reduce((s,n)=>s+(statusMap.get(n.id)?.allocated||0),0);
  const totalAbonos = (m.paymentsByClient.get(id)||[]).reduce((s,p)=>s+(Number(p.amount)||0),0) - reservedForOrders;
  const balance = Math.round((totalVentas - totalPagadoVenta - totalAbonos)*100)/100;
  m.balances.set(id, balance);
  return balance;
}
function productStock(product){ return Math.max(0, Number(product && product.stock)||0); }
function productMinStock(product){ return Math.max(0, Number(product && product.minStock)||0); }
function stockStatus(product){
  const stock = productStock(product);
  if(stock<=0) return {label:'Agotado', color:'var(--red)', bg:'var(--red-bg)'};
  if(stock<=productMinStock(product)) return {label:'Stock bajo', color:'var(--gold-dark)', bg:'#F8E8C7'};
  return {label:'Disponible', color:'var(--green)', bg:'var(--green-bg)'};
}
function getStockShortages(items){
  return (items||[]).map(item=>{
    if(!item.catalogId) return null;
    const product = catalog.find(p=>p.id===item.catalogId);
    if(!product) return null;
    const requested = Number(item.qty)||0;
    const available = productStock(product);
    return requested>available ? {product, requested, available} : null;
  }).filter(Boolean);
}
function addInventoryMovement(productId, type, quantity, details={}){
  const movement = { id:uid(), productId, type, quantity:Number(quantity)||0, date:details.date||todayISO(), createdAt:new Date().toISOString(), noteId:details.noteId||null, reason:details.reason||'', sellerId:currentUser?.uid||null, ...actorFields('created') };
  inventoryMovements.push(movement);
  return movement;
}
function normalizeProductName(value){
  return String(value||'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase().replace(/[^a-z0-9]+/g,' ').trim();
}
function resolveCatalogProductForItem(item){
  if(item?.catalogId){
    const direct=catalog.find(p=>p.id===item.catalogId);
    if(direct) return direct;
  }
  const wanted=normalizeProductName(item?.desc);
  if(!wanted) return null;
  return catalog.find(p=>normalizeProductName(p.name)===wanted) || null;
}
function soldQtyAlreadyApplied(noteId, productId){
  return Math.abs(inventoryMovements
    .filter(m=>m.noteId===noteId && m.productId===productId && m.type==='venta')
    .reduce((sum,m)=>sum+(Number(m.quantity)||0),0));
}
function inventoryMovementExistsForNote(noteId){
  return inventoryMovements.some(m=>m.noteId===noteId && m.type==='venta');
}
function noteInventoryApplied(note){
  if(!note || !isDeliveredNote(note)) return false;
  const trackable=(note.items||[]).map(item=>({item,product:resolveCatalogProductForItem(item)})).filter(x=>x.product && (Number(x.item.qty)||0)>0);
  if(!trackable.length) return false;
  return trackable.every(({item,product})=>soldQtyAlreadyApplied(note.id,product.id) >= (Number(item.qty)||0)-0.0001);
}
function applyInventorySale(items, noteId, date){
  // Idempotente por producto y cantidad: completa únicamente lo que falte de cada ticket.
  const missing=[];
  let changed=false;
  (items||[]).forEach(item=>{
    const product=resolveCatalogProductForItem(item);
    if(!product){ missing.push(item.desc||'Producto'); return; }
    if(!item.catalogId) item.catalogId=product.id;
    const qty=Number(item.qty)||0;
    if(qty<=0) return;
    const already=soldQtyAlreadyApplied(noteId,product.id);
    const pending=Math.max(0,qty-already);
    if(pending<=0.0001) return;
    product.stock=Math.max(0,productStock(product)-pending);
    addInventoryMovement(product.id,'venta',-pending,{noteId,date,reason:'Salida por venta'});
    changed=true;
  });
  if(changed){ saveCatalog(); saveInventoryMovements(); }
  return {applied:changed, alreadyApplied:!changed && missing.length===0, missing};
}
function paidNotesPendingInventory(){
  const statusMap=computeEffectiveNoteStatuses();
  return notes.filter(note=>{
    if(note.saleType==='consignacion') return false;
    if(!isDeliveredNote(note)) return false;
    const info=statusMap.get(note.id);
    if(!info || info.status!=='pagada') return false;
    return !noteInventoryApplied(note);
  }).sort((a,b)=>((b.date||'')+(b.createdAt||'')).localeCompare((a.date||'')+(a.createdAt||'')));
}
function reconcilePaidNotesInventory(){
  if(!isAdmin()){ showToast('Solo el administrador puede reconciliar inventario'); return; }
  const pending=paidNotesPendingInventory();
  if(!pending.length){ showToast('No hay ventas cobradas pendientes de descontar'); return; }
  let repaired=0;
  const missing=[];
  pending.forEach(note=>{
    const result=applyInventorySale(note.items,note.id,note.date||todayISO());
    if(result.applied || noteInventoryApplied(note)){
      note.inventoryApplied=true;
      repaired++;
    }
    if(result.missing?.length) missing.push(...result.missing.map(name=>`${noteFolio(note)} · ${name}`));
  });
  saveNotes(); renderApp();
  if(missing.length){
    showToast(`Se corrigieron ${repaired} venta(s). Revisa productos sin vínculo: ${[...new Set(missing)].slice(0,2).join(', ')}`);
  }else{
    showToast(`Inventario corregido: ${repaired} venta(s) cobradas aplicadas`);
  }
}
function openPaidInventoryReconcile(){
  const pending=paidNotesPendingInventory();
  if(!pending.length){ showToast('No hay ventas cobradas pendientes de descontar'); return; }
  const totalUnits=pending.reduce((sum,n)=>sum+(n.items||[]).reduce((s,it)=>s+(Number(it.qty)||0),0),0);
  openModal('confirm',{
    title:'Corregir inventario histórico',
    body:`Se encontraron <strong>${pending.length}</strong> notas cobradas cuyo inventario está incompleto. Se revisarán <strong>${totalUnits}</strong> unidades y solo se descontará lo que todavía no tenga movimiento de salida. No se duplicarán descuentos ya registrados.`,
    confirmLabel:'Aplicar corrección',
    onConfirm:()=>{ closeModal(); reconcilePaidNotesInventory(); }
  });
}
function reconcileInventoryForClient(clientId){
  const repaired=[];
  const missing=[];
  notes
    .filter(n=>n.clientId===clientId && isDeliveredNote(n) && !noteInventoryApplied(n))
    .sort((a,b)=>(a.date||'').localeCompare(b.date||''))
    .forEach(note=>{
      const result=applyInventorySale(note.items,note.id,note.date||todayISO());
      if(result.applied || result.alreadyApplied){
        note.inventoryApplied=true;
        repaired.push(note.id);
      }
      if(result.missing?.length){
        missing.push({note,products:result.missing});
      }
    });
  if(repaired.length) saveNotes();
  return {repaired,missing};
}
/* Devuelve al inventario exactamente lo que se descontó para esa nota (según sus
   movimientos de salida), menos lo que ya se haya devuelto antes. */
function restoreInventoryForNote(noteId, date, reason='Devolución por nota cancelada'){
  const net = new Map();
  inventoryMovements.filter(m=>m.noteId===noteId).forEach(m=>{
    if(!['venta','cancelacion','devolucion'].includes(m.type)) return;
    net.set(m.productId, (net.get(m.productId)||0) + (Number(m.quantity)||0));
  });
  let changed=false;
  net.forEach((sum, productId)=>{
    const toReturn = Math.round(-sum*1000)/1000; // ventas son negativas
    if(toReturn<=0) return;
    const product = catalog.find(p=>p.id===productId);
    if(!product) return;
    const movement = addInventoryMovement(productId, 'cancelacion', toReturn, {noteId, date, reason});
    product.stock = productStock(product)+toReturn;
    product.lastMovementId = movement.id;
    changed=true;
  });
  if(changed){ saveInventoryMovements(); saveCatalog(); }
  return changed;
}
function totalAdeudoGlobal(){ return visibleClients().reduce((s,c)=>s+Math.max(0,balanceFor(c.id)),0); }

/* Calcula, por cliente, cómo se van cubriendo sus notas con los abonos.
   1) Los abonos hechos a una nota específica (payment.noteId) se aplican primero a esa nota.
   2) Los abonos generales (y lo que sobre de un abono a nota) cubren las notas más antiguas.
   Cada nota guarda la lista de abonos que la cubren para mostrarlos en el ticket. */
function computeEffectiveNoteStatuses(){
  const m = getMemo();
  if(m.statusMap) return m.statusMap;
  const map = new Map();
  const r2 = v => Math.round(v*100)/100;
  m.notesByClient.forEach((list, cid)=>{
    // Los pedidos por entregar aceptan anticipos (abonos directos), pero no entran al reparto general.
    const orderNotes = list.filter(n=>!isDeliveredNote(n) && !isConsignmentNote(n));
    const clientNotes = list.filter(isCollectableNote).sort((a,b)=> (a.date||'').localeCompare(b.date||'') || a.id.localeCompare(b.id));
    const state = new Map([...clientNotes, ...orderNotes].map(n=>[n.id, { remaining: r2((Number(n.total)||0) - (Number(n.paid)||0)), allocated:0, abonos:[] }]));
    const clientPayments = (m.paymentsByClient.get(cid)||[]).slice().sort((a,b)=> (a.date||'').localeCompare(b.date||'') || String(a.createdAt||'').localeCompare(String(b.createdAt||'')));
    const apply = (st, p, amount, direct) => {
      st.remaining = r2(st.remaining-amount);
      st.allocated = r2(st.allocated+amount);
      st.abonos.push({ paymentId:p.id, date:p.date, amount:r2(amount), method:p.method, direct });
    };
    const general = [];
    clientPayments.forEach(p=>{
      let left = r2(Number(p.amount)||0);
      const st = p.noteId ? state.get(p.noteId) : null;
      if(st && st.remaining>0.004 && left>0.004){
        const a = Math.min(left, st.remaining);
        apply(st, p, a, true);
        left = r2(left-a);
      }
      if(left>0.004) general.push({ p, left });
    });
    general.forEach(g=>{
      for(const n of clientNotes){
        if(g.left<=0.004) break;
        const st = state.get(n.id);
        if(st.remaining<=0.004) continue;
        const a = Math.min(g.left, st.remaining);
        apply(st, g.p, a, false);
        g.left = r2(g.left-a);
      }
    });
    [...clientNotes, ...orderNotes].forEach(n=>{
      const st = state.get(n.id);
      const basePaid = Number(n.paid)||0;
      const remaining = st.remaining;
      const totalPaid = r2(basePaid+st.allocated);
      let status = 'pendiente';
      if(remaining<=0.004) status = 'pagada';
      else if(totalPaid>0.004) status = 'parcial';
      map.set(n.id, { allocated: Math.max(0,st.allocated), totalPaid, saldo: Math.max(0,remaining), status, date:n.date, abonos: st.abonos, isOrder: !isDeliveredNote(n) });
    });
  });
  m.statusMap = map;
  return map;
}

/* ---------------- GPS DE CLIENTES ---------------- */
function hasClientLocation(client){
  return !!(client && Number.isFinite(Number(client.locationLat)) && Number.isFinite(Number(client.locationLng)));
}
function clientLocationStatus(client){
  return hasClientLocation(client) ? 'Ubicación guardada' : 'Sin ubicación registrada';
}
function saveClientLocation(clientId){
  const client = getClient(clientId);
  if(!client){ showToast('Cliente no encontrado'); return; }
  if(!navigator.geolocation){ showToast('Este dispositivo no permite obtener ubicación'); return; }
  showToast('Obteniendo ubicación…');
  navigator.geolocation.getCurrentPosition(position=>{
    client.locationLat = Number(position.coords.latitude);
    client.locationLng = Number(position.coords.longitude);
    client.locationAccuracy = Math.round(Number(position.coords.accuracy)||0);
    client.locationUpdatedAt = new Date().toISOString();
    Object.assign(client, actorFields('updated'));
    saveClients();
    renderApp();
    showToast('Ubicación guardada');
  }, error=>{
    const messages = {
      1:'Debes permitir el acceso a la ubicación',
      2:'No se pudo obtener la ubicación',
      3:'La ubicación tardó demasiado; intenta otra vez',
    };
    showToast(messages[error.code] || 'No se pudo guardar la ubicación');
  }, { enableHighAccuracy:true, timeout:15000, maximumAge:0 });
}
function getCurrentLocationForRoute(){
  return new Promise((resolve, reject)=>{
    if(!navigator.geolocation){ reject(new Error('Geolocalización no disponible')); return; }
    navigator.geolocation.getCurrentPosition(position=>{
      resolve({
        lat: Number(position.coords.latitude),
        lng: Number(position.coords.longitude),
      });
    }, reject, { enableHighAccuracy:true, timeout:15000, maximumAge:0 });
  });
}
async function openClientMap(clientId){
  const client = getClient(clientId);
  if(!hasClientLocation(client)){ showToast('Este cliente no tiene ubicación guardada'); return; }
  const destination = `${Number(client.locationLat)},${Number(client.locationLng)}`;
  showToast('Obteniendo tu ubicación actual…');
  let url = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}&travelmode=driving&dir_action=navigate`;
  try{
    const current = await getCurrentLocationForRoute();
    const origin = `${current.lat},${current.lng}`;
    url += `&origin=${encodeURIComponent(origin)}`;
  }catch(error){
    showToast('No se pudo obtener tu ubicación; Google Maps elegirá el punto de inicio');
  }
  window.open(url, '_blank', 'noopener');
}
function locatedRouteClients(){
  let list;
  if(state.routeDay==='todos') list = visibleClients().slice();
  else if(state.routeDay==='sin') list = visibleClients().filter(c => !c.days || c.days.length===0);
  else list = visibleClients().filter(c => (c.days||[]).includes(Number(state.routeDay)));
  return list.filter(hasClientLocation);
}
async function openSelectedRouteMap(){
  const list = locatedRouteClients();
  if(!list.length){ showToast('No hay clientes con ubicación en esta ruta'); return; }
  if(list.length===1){ openClientMap(list[0].id); return; }
  const stops = list.slice(0,10);
  const destinationClient = stops[stops.length-1];
  const destination = `${Number(destinationClient.locationLat)},${Number(destinationClient.locationLng)}`;
  const waypoints = stops.slice(0,-1).map(c=>`${Number(c.locationLat)},${Number(c.locationLng)}`).join('|');
  showToast('Obteniendo tu ubicación actual…');
  let url = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}&travelmode=driving&dir_action=navigate`;
  if(waypoints) url += `&waypoints=${encodeURIComponent(waypoints)}`;
  try{
    const current = await getCurrentLocationForRoute();
    const origin = `${current.lat},${current.lng}`;
    url += `&origin=${encodeURIComponent(origin)}`;
  }catch(error){
    showToast('No se pudo obtener tu ubicación; Google Maps elegirá el punto de inicio');
  }
  window.open(url, '_blank', 'noopener');
}

/* ---------------- RUTAS INTELIGENTES ---------------- */
function selectedRouteClients(){
  let list;
  if(state.routeDay==='todos') list=visibleClients().slice();
  else if(state.routeDay==='sin') list=visibleClients().filter(c=>!c.days || c.days.length===0);
  else list=visibleClients().filter(c=>(c.days||[]).includes(Number(state.routeDay)));
  return list;
}
function distanceKm(aLat,aLng,bLat,bLng){
  const toRad=value=>value*Math.PI/180;
  const earth=6371;
  const dLat=toRad(bLat-aLat), dLng=toRad(bLng-aLng);
  const x=Math.sin(dLat/2)**2 + Math.cos(toRad(aLat))*Math.cos(toRad(bLat))*Math.sin(dLng/2)**2;
  return earth*2*Math.atan2(Math.sqrt(x),Math.sqrt(1-x));
}
function nearestNeighborOrder(clients,start){
  const remaining=clients.slice();
  const ordered=[];
  let current={lat:start.lat,lng:start.lng};
  while(remaining.length){
    let bestIndex=0, bestDistance=Infinity;
    remaining.forEach((client,index)=>{
      const distance=distanceKm(current.lat,current.lng,Number(client.locationLat),Number(client.locationLng));
      if(distance<bestDistance){bestDistance=distance;bestIndex=index;}
    });
    const next=remaining.splice(bestIndex,1)[0];
    ordered.push(next);
    current={lat:Number(next.locationLat),lng:Number(next.locationLng)};
  }
  return ordered;
}
function buildRouteChunks(clients,size=4){
  const chunks=[];
  for(let i=0;i<clients.length;i+=size) chunks.push(clients.slice(i,i+size).map(c=>c.id));
  return chunks;
}
async function optimizeSelectedRoute(){
  const eligible=selectedRouteClients().filter(c=>hasClientLocation(c) && clientVisitStatus(c.id).key!=='visitado');
  if(!eligible.length){showToast('No hay clientes pendientes con ubicación guardada');return;}
  showToast('Obteniendo tu ubicación y ordenando la ruta…');
  try{
    const current=await getCurrentLocationForRoute();
    const ordered=nearestNeighborOrder(eligible,current);
    state.smartRoute={day:state.routeDay,ids:ordered.map(c=>c.id),chunks:buildRouteChunks(ordered),currentChunk:0,origin:current};
    document.getElementById('app').innerHTML=renderRutasTab();
    showToast('Recorrido optimizado');
  }catch(error){showToast('No se pudo obtener tu ubicación actual');}
}
function clearSmartRoute(){state.smartRoute=null;document.getElementById('app').innerHTML=renderRutasTab();}
function smartRouteClients(){
  if(!state.smartRoute || state.smartRoute.day!==state.routeDay) return [];
  return state.smartRoute.ids.map(id=>getClient(id)).filter(Boolean).filter(c=>clientVisitStatus(c.id).key!=='visitado');
}
async function openSmartRouteChunk(index){
  const route=state.smartRoute;
  if(!route || !route.chunks[index]){showToast('No hay otra parte de la ruta');return;}
  const clients=route.chunks[index].map(id=>getClient(id)).filter(c=>hasClientLocation(c) && clientVisitStatus(c.id).key!=='visitado');
  if(!clients.length){showToast('Esta parte de la ruta ya fue completada');return;}
  const destinationClient=clients[clients.length-1];
  const destination=`${Number(destinationClient.locationLat)},${Number(destinationClient.locationLng)}`;
  const waypoints=clients.slice(0,-1).map(c=>`${Number(c.locationLat)},${Number(c.locationLng)}`).join('|');
  let url=`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(destination)}&travelmode=driving&dir_action=navigate`;
  if(waypoints) url+=`&waypoints=${encodeURIComponent(waypoints)}`;
  try{
    const current=await getCurrentLocationForRoute();
    url+=`&origin=${encodeURIComponent(`${current.lat},${current.lng}`)}`;
  }catch(error){}
  route.currentChunk=index;
  window.open(url,'_blank','noopener');
}
function openCurrentSmartRoute(){openSmartRouteChunk(state.smartRoute?.currentChunk||0);}
function openNextSmartRoute(){
  if(!state.smartRoute){showToast('Primero optimiza el recorrido');return;}
  const next=(state.smartRoute.currentChunk||0)+1;
  if(next>=state.smartRoute.chunks.length){showToast('No hay otra parte de la ruta');return;}
  openSmartRouteChunk(next);
}

/* ---------------- CONTROL DE VISITAS ---------------- */
function visitSellerMatches(visit){
  return isAdmin() || visit.sellerId===currentUser?.uid;
}
function visitsForClient(clientId){
  return visits.filter(v=>v.clientId===clientId && visitSellerMatches(v));
}
function todayVisitForClient(clientId){
  const today=todayISO();
  return visitsForClient(clientId)
    .filter(v=>v.date===today)
    .sort((a,b)=>(b.startedAt||'').localeCompare(a.startedAt||''))[0] || null;
}
function activeVisitForCurrentUser(){
  return visits.find(v=>v.status==='en_visita' && v.sellerId===currentUser?.uid) || null;
}
function clientVisitStatus(clientId){
  const visit=todayVisitForClient(clientId);
  if(!visit) return {key:'pendiente',label:'Pendiente',icon:'⚪'};
  if(visit.status==='en_visita') return {key:'en_visita',label:'En visita',icon:'🟡'};
  return {key:'visitado',label:'Visitado',icon:'🟢'};
}
function formatClock(iso){
  if(!iso) return '';
  return new Date(iso).toLocaleTimeString('es-MX',{hour:'2-digit',minute:'2-digit'});
}
function visitDurationMinutes(visit){
  if(!visit?.startedAt) return 0;
  const end=visit.endedAt ? new Date(visit.endedAt) : new Date();
  return Math.max(0,Math.round((end-new Date(visit.startedAt))/60000));
}
function formatMinutes(total){
  total=Math.max(0,Number(total)||0);
  const h=Math.floor(total/60), m=total%60;
  return h ? `${h} h ${m} min` : `${m} min`;
}
/* Cierra las visitas que quedaron "en visita" de un día anterior. Sin esto, el vendedor
   quedaba bloqueado: no podía iniciar otra visita ni finalizar la vieja. */
function closeStaleVisits(){
  const today=todayISO();
  const stale=visits.filter(v=>v.status==='en_visita' && v.date!==today && v.sellerId===currentUser?.uid);
  if(!stale.length) return false;
  stale.forEach(v=>{
    v.status='visitado';
    v.endedAt=v.startedAt || new Date().toISOString();
    v.autoClosed=true;
    v.observations=`${v.observations||''} (Cerrada automáticamente: no se finalizó ese día)`.trim();
    Object.assign(v, actorFields('updated'));
  });
  saveVisits();
  return true;
}
const VISIT_DISTANCE_WARNING_M = 300;
const VISIT_OUTCOMES = {
  venta:'Realizó compra',
  cobro:'Solo cobranza',
  tiene_producto:'Todavía tiene producto',
  cerrado:'Negocio cerrado',
  sin_dinero:'No tenía dinero',
  otro:'Otro motivo',
};
function startVisit(clientId){ return runOnce(()=>startVisitNow(clientId)); }
function startVisitNow(clientId){
  const client=getClient(clientId);
  if(!client){ showToast('Cliente no encontrado'); return; }
  closeStaleVisits();
  const existing=todayVisitForClient(clientId);
  if(existing?.status==='en_visita'){ showToast('La visita ya está iniciada'); return; }
  const other=activeVisitForCurrentUser();
  if(other && other.clientId!==clientId){
    const otherClient=getClient(other.clientId);
    showToast(`Finaliza primero la visita de ${otherClient?.name||'otro cliente'}`);
    return;
  }
  const visit={
    id:uid(), clientId, date:todayISO(), status:'en_visita',
    startedAt:new Date().toISOString(), endedAt:null, observations:'',
    sellerId:currentUser?.uid||null, sellerName:currentProfile?.name||currentUser?.email||'Usuario',
    ...actorFields('created')
  };
  // Se guarda de inmediato; la ubicación se agrega cuando el GPS responda.
  visits.push(visit);
  saveVisits(); renderApp(); showToast('Visita iniciada');
  attachVisitStartLocation(visit, client);
}
async function attachVisitStartLocation(visit, client){
  try{
    const location=await getCurrentLocationForRoute();
    visit.startLocation={lat:location.lat,lng:location.lng};
    if(hasClientLocation(client)){
      visit.startDistanceM=Math.round(distanceKm(location.lat,location.lng,Number(client.locationLat),Number(client.locationLng))*1000);
      if(visit.startDistanceM>VISIT_DISTANCE_WARNING_M){
        showToast(`Atención: estás a ${visit.startDistanceM>=1000?(visit.startDistanceM/1000).toFixed(1)+' km':visit.startDistanceM+' m'} de la ubicación del cliente`);
      }
    }
    saveVisits();
  }catch(error){}
}
function openFinishVisit(clientId){
  const visit=todayVisitForClient(clientId)
    || visits.find(v=>v.clientId===clientId && v.status==='en_visita' && visitSellerMatches(v));
  if(!visit || visit.status!=='en_visita'){ showToast('No hay una visita activa'); return; }
  openModal('visitFinish',{visitId:visit.id,observations:visit.observations||''});
}
function modalVisitFinish(){
  const p=state.modal.payload;
  const visit=visits.find(v=>v.id===p.visitId);
  const client=visit?getClient(visit.clientId):null;
  if(!visit) return `<div class="empty">Visita no encontrada.</div>`;
  return `<div class="modal-title"><span>Finalizar visita</span><button onclick="closeModal()">✕</button></div>
    <div class="card"><div class="name">${esc(client?.name||'Cliente')}</div><div class="meta">Inicio: ${formatClock(visit.startedAt)} · ${formatMinutes(visitDurationMinutes(visit))}</div></div>
    <label>Resultado de la visita</label>
    <select id="visit-outcome">${Object.entries(VISIT_OUTCOMES).map(([k,v])=>`<option value="${k}" ${(p.outcome||'venta')===k?'selected':''}>${v}</option>`).join('')}</select>
    <label>Observaciones</label><textarea id="visit-observations" placeholder="Ej. Cliente cerrado, realizó pedido, próxima visita…">${esc(p.observations||'')}</textarea>
    <div class="btnrow"><button class="btn btn-primary btn-block" onclick="submitFinishVisit()">Finalizar visita</button></div>`;
}
function submitFinishVisit(){ return runOnce(submitFinishVisitNow); }
function submitFinishVisitNow(){
  const visit=visits.find(v=>v.id===state.modal.payload.visitId);
  if(!visit) return;
  visit.status='visitado';
  visit.endedAt=new Date().toISOString();
  visit.outcome=document.getElementById('visit-outcome')?.value||'otro';
  visit.observations=(document.getElementById('visit-observations')?.value||'').trim();
  Object.assign(visit,actorFields('updated'));
  saveVisits(); closeModal(); renderApp(); showToast('Visita finalizada');
  attachVisitEndLocation(visit);
}
async function attachVisitEndLocation(visit){
  try{
    const location=await getCurrentLocationForRoute();
    visit.endLocation={lat:location.lat,lng:location.lng};
    saveVisits();
  }catch(error){}
}
function routeVisitSummary(list){
  const today=todayISO();
  const ids=new Set(list.map(c=>c.id));
  const dayVisits=visits.filter(v=>v.date===today && ids.has(v.clientId) && visitSellerMatches(v));
  const visitedIds=new Set(dayVisits.filter(v=>v.status==='visitado').map(v=>v.clientId));
  const activeIds=new Set(dayVisits.filter(v=>v.status==='en_visita').map(v=>v.clientId));
  const delivered=visibleNotes().filter(n=>n.date===today && ids.has(n.clientId) && isCollectableNote(n));
  const dayPayments=visiblePayments().filter(p=>p.date===today && ids.has(p.clientId));
  return {
    scheduled:list.length,
    visited:visitedIds.size,
    active:activeIds.size,
    pending:Math.max(0,list.length-visitedIds.size-activeIds.size),
    sales:delivered.reduce((s,n)=>s+(Number(n.total)||0),0),
    collections:dayPayments.reduce((s,p)=>s+(Number(p.amount)||0),0) + delivered.reduce((s,n)=>s+(Number(n.paid)||0),0),
    minutes:dayVisits.filter(v=>v.status==='visitado').reduce((s,v)=>s+visitDurationMinutes(v),0),
  };
}
function visitStatusBadge(clientId){
  const status=clientVisitStatus(clientId);
  const styles={pendiente:'background:#EEE7DA;color:var(--ink-light);',en_visita:'background:#F8E8C7;color:var(--gold-dark);',visitado:'background:var(--green-bg);color:var(--green);'};
  return `<span class="badge" style="${styles[status.key]}">${status.icon} ${status.label}</span>`;
}
function visitActionButtons(clientId){
  const status=clientVisitStatus(clientId);
  if(status.key==='en_visita') return `<button class="btn btn-primary btn-sm" onclick="openFinishVisit('${clientId}')">Finalizar visita</button>`;
  if(status.key==='visitado') return `<span class="badge" style="background:var(--green-bg);color:var(--green);padding:7px 10px;">🟢 Visitado hoy</span>`;
  return `<button class="btn btn-primary btn-sm" onclick="startVisit('${clientId}')">Iniciar visita</button>`;
}
function modalVisitPrompt(){
  const p=state.modal.payload;
  const client=getClient(p.clientId);
  return `<div class="modal-title"><span>Registrar visita</span><button onclick="leaveClientWithoutVisit()">✕</button></div>
    <div style="font-size:14px;line-height:1.5;">¿Deseas iniciar una visita a <strong>${esc(client?.name||'este cliente')}</strong> antes de salir?</div>
    <div class="btnrow"><button class="btn btn-outline btn-block" onclick="leaveClientWithoutVisit()">Salir sin registrar</button><button class="btn btn-primary btn-block" onclick="startVisitFromPrompt('${p.clientId}')">Iniciar visita</button></div>`;
}
function leaveClientWithoutVisit(){ state.modal=null; state.clientDetailId=null; renderModal(); renderApp(); }
function startVisitFromPrompt(clientId){ state.modal=null; startVisit(clientId); }

/* Cuántas unidades y cuánto se ha vendido de cada producto/categoría, usando todas las notas. */
function computeProductStats(){
  const map = new Map();

  catalog.forEach(prod=>{
    map.set('c:'+prod.id, {
      name: prod.name || 'Producto',
      category: prod.category || 'Sin categoría',
      qty: 0,
      revenue: 0,
      lastSale: null,
      clients: new Map(),
    });
  });

  notes.filter(n=>isCollectableNote(n) && inPeriod(n.date)).forEach(note=>{
    const client = getClient(note.clientId);
    const clientKey = note.clientId || 'cliente-eliminado';
    const clientName = client ? client.name : 'Cliente eliminado';

    (note.items||[]).forEach(item=>{
      let key, name, category;
      if(item.catalogId){
        const prod = catalog.find(c=>c.id===item.catalogId);
        key = 'c:'+item.catalogId;
        name = prod ? prod.name : (item.desc||'Producto');
        category = (prod && prod.category) ? prod.category : 'Sin categoría';
      } else {
        const cleanDesc = (item.desc||'Producto').trim();
        key = 'm:'+cleanDesc.toLowerCase();
        name = cleanDesc;
        category = 'Manual / sin catálogo';
      }

      if(!map.has(key)){
        map.set(key, {
          name,
          category,
          qty: 0,
          revenue: 0,
          lastSale: null,
          clients: new Map(),
        });
      }

      const entry = map.get(key);
      const quantity = Number(item.qty)||0;
      const price = Number(item.price)||0;
      entry.qty += quantity;
      entry.revenue += quantity*price;

      if(note.date && (!entry.lastSale || note.date > entry.lastSale)){
        entry.lastSale = note.date;
      }

      const previous = entry.clients.get(clientKey) || { name: clientName, qty: 0 };
      previous.name = clientName;
      previous.qty += quantity;
      entry.clients.set(clientKey, previous);
    });
  });

  return Array.from(map.values())
    .map(product=>({
      ...product,
      clients: Array.from(product.clients.values())
        .filter(client=>client.qty>0)
        .sort((a,b)=>b.qty-a.qty || a.name.localeCompare(b.name)),
    }))
    .sort((a,b)=>b.qty-a.qty || a.name.localeCompare(b.name));
}

function computeCategoryStats(productStats){
  const map = new Map();
  productStats.forEach(p=>{
    if(!map.has(p.category)) map.set(p.category, { category:p.category, qty:0, revenue:0 });
    const e = map.get(p.category);
    e.qty += p.qty; e.revenue += p.revenue;
  });
  return Array.from(map.values()).sort((a,b)=> b.qty-a.qty);
}

/* ---------------- MUTATIONS ---------------- */
function addOrUpdateClient(data, id){
  if(id){
    const c = getClient(id);
    Object.assign(c, data, actorFields('updated'));
  } else {
    clients.push({ id: uid(), createdAt: todayISO(), ...data, assignedTo:data.assignedTo || currentUser?.uid || null, ...actorFields('created') });
  }
  saveClients();
}
function deleteClient(id){
  if(!isAdmin()){ showToast('Solo el administrador puede eliminar clientes'); return; }
  const clientNotes = notes.filter(n=>n.clientId===id);
  clientNotes.forEach(n=>restoreInventoryForNote(n.id, todayISO(), 'Devolución por cliente eliminado'));
  softDeleteRecords('notes', clientNotes.map(n=>n.id));
  softDeleteRecords('payments', payments.filter(p=>p.clientId===id).map(p=>p.id));
  softDeleteRecords('clients', [id]);
}
function addNote(data){
  const subtotal = data.items.reduce((s,it)=> s + (Number(it.qty)||0)*(Number(it.price)||0), 0);
  const discountPct = Math.min(100, (Number(data.clientDiscountPct)||0) + (Number(data.extraDiscountPct)||0));
  const discountAmount = subtotal * discountPct/100;
  const total = subtotal - discountAmount;
  const client=getClient(data.clientId);
  const note = {
    id: uid(),
    ...data,
    folio: data.folio || nextNoteFolio(data),
    sellerId:data.sellerId || client?.assignedTo || currentUser?.uid || null,
    subtotal: Math.round(subtotal*100)/100,
    discountAmount: Math.round(discountAmount*100)/100,
    total: Math.round(total*100)/100,
    ...actorFields('created'),
  };
  notes.push(note);
  registerFolios([note]);
  saveNotes();
  return note;
}
function deleteNote(id){
  if(!isAdmin()){ showToast('Solo el administrador puede eliminar notas'); return; }
  const note = notes.find(n=>n.id===id);
  if(!note) return;
  restoreInventoryForNote(note.id, todayISO());
  softDeleteRecords('notes', [id]);
}
function addPayment(data){ const client=getClient(data.clientId); payments.push({ id: uid(), ...data, sellerId:data.sellerId || client?.assignedTo || currentUser?.uid || null, ...actorFields('created') }); savePayments(); }
function deletePayment(id){
  if(!isAdmin()){ showToast('Solo el administrador puede eliminar pagos'); return; }
  softDeleteRecords('payments', [id]);
}
function addProduct(data){
  const {cost, ...rest} = data;
  const product = { id: uid(), stock:0, minStock:0, active:true, ...rest, ...actorFields('created') };
  catalog.push(product);
  saveCatalog();
  setProductCost(product.id, cost);
  return product;
}
function updateProduct(id, data){
  const {cost, ...rest} = data;
  const p = catalog.find(x=>x.id===id);
  if(p) Object.assign(p, rest, actorFields('updated'));
  saveCatalog();
  if(cost!==undefined) setProductCost(id, cost);
}
// Los productos se archivan (no se borran) para no romper notas e historial.
function deleteProduct(id){
  if(!isAdmin()) return;
  const p = catalog.find(x=>x.id===id);
  if(p){ p.active=false; Object.assign(p, actorFields('updated')); saveCatalog(); }
}
function restoreProduct(id){
  if(!isAdmin()) return;
  const p = catalog.find(x=>x.id===id);
  if(p){ p.active=true; Object.assign(p, actorFields('updated')); saveCatalog(); }
}
function activeCatalog(){ return catalog.filter(p=>p.active!==false); }

/* ---------------- ICONS ---------------- */
const ICONS = {
  logo: '<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M12 2C12 2 4.5 10 4.5 15A7.5 7.5 0 0012 22.5 7.5 7.5 0 0019.5 15C19.5 10 12 2 12 2Z" fill="#E0972E"/><path d="M12 8.2C12 8.2 8.7 12.4 8.7 15.3A3.3 3.3 0 0012 18.6 3.3 3.3 0 0015.3 15.3C15.3 12.4 12 8.2 12 8.2Z" fill="#FBCB6E"/></svg>',
  clientes: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="8" r="3.4"/><path d="M4.5 20c1-4 4-6 7.5-6s6.5 2 7.5 6"/></svg>',
  rutas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20c3-6 5-2 7-8s3-2 5-8"/><circle cx="4" cy="20" r="1.4"/><circle cx="18" cy="4" r="1.4"/></svg>',
  ventas: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/></svg>',
  adeudos: `
<svg viewBox="0 0 24 24"
     fill="none"
     stroke="currentColor"
     stroke-width="1.8"
     stroke-linecap="round"
     stroke-linejoin="round">
    <circle cx="12" cy="12" r="9"/>
    <path d="M12 6.5v11"/>
    <path d="M14.5 8.5c0-1.2-1.1-2-2.5-2s-2.5.8-2.5 2
             c0 3 5 1.8 5 4.8
             c0 1.3-1.1 2.2-2.5 2.2
             s-2.5-.8-2.5-2"/>
</svg>
`,
  reportes: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>',
  inventario: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7l8-4 8 4-8 4-8-4z"/><path d="M4 7v10l8 4 8-4V7"/><path d="M12 11v10"/></svg>',
  vendedores: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.4"/><path d="M3 20c.8-4 3.2-6 6-6s5.2 2 6 6"/><path d="M15 15c2.5.2 4.3 1.8 5 5"/></svg>',
  mapa: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18l-6 3V6l6-3 6 3 6-3v15l-6 3-6-3z"/><path d="M9 3v15M15 6v15"/><circle cx="15" cy="10" r="2"/><path d="M15 12c-1.6 2-2.4 3.2-2.4 4.1A2.4 2.4 0 0015 18.5a2.4 2.4 0 002.4-2.4C17.4 15.2 16.6 14 15 12z"/></svg>',
  plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>',
  back: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M15 18l-6-6 6-6"/></svg>',
  phone: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6.5 4h3l1.5 4-2 1.5a12 12 0 0 0 5.5 5.5l1.5-2 4 1.5v3c0 1-1 2-2 2-8 0-14-6-14-14 0-1 1-2 2-2z"/></svg>',
};

/* ---------------- RENDER: HEADER ---------------- */
function renderHeader(){
  const el = document.getElementById('header');
  const brandBar = `<div class="brandbar"><img src="assets/img/logo-header.png" alt="SalsaMix" class="brand-logo"></div>`;
  if(state.clientDetailId){
    const c = getClient(state.clientDetailId);
    el.innerHTML = `
      <div class="header-topline">
        ${brandBar}
        <button class="top-menu-btn" onclick="toggleTopMenu(event)" aria-label="Abrir menú" aria-expanded="${state.topMenuOpen?'true':'false'}">☰</button>
        ${renderTopMenu()}
      </div>
      <div class="subrow">
        <button class="backbtn" onclick="goBack()">${ICONS.back}<span>Clientes</span></button>
      </div>
      <div class="brand stamp" style="margin-top:6px;">${esc(c ? c.name : 'Cliente')}
        <small>Ficha de cliente</small>
      </div>`;
    return;
  }
  const titles = { clientes:'Clientes', rutas:'Rutas de la semana', ventas:'Notas de venta', adeudos:'Adeudos', reportes:'Ventas por producto', inventario:'Inventario', vendedores:'Vendedores', mapa:'Mapa de clientes' };
  const userName = currentProfile ? (currentProfile.name || currentProfile.email || 'Usuario') : 'Usuario';
  const userRole = currentProfile ? (currentProfile.role || 'vendedor') : 'vendedor';
  el.innerHTML = `
    <div class="header-topline">
      ${brandBar}
      <button class="top-menu-btn" onclick="toggleTopMenu(event)" aria-label="Abrir menú" aria-expanded="${state.topMenuOpen?'true':'false'}">☰</button>
      ${renderTopMenu()}
    </div>
    <div class="brand stamp">${titles[state.tab]}<small>Libreta digital de ventas</small><div class="sync-status ${syncState}">${syncState==='syncing'?'↻ Sincronizando…':syncState==='offline'?'⚠ Sin conexión · datos guardados':syncState==='permission'?'🔒 Firebase rechazó el acceso':syncState==='error'?'⚠ Error de sincronización':syncState==='cached'?'◷ Datos guardados · actualizando…':'☁ Sincronizado con Firebase'}</div></div>
    <div class="userbar"><div class="userbar-info"><div class="userbar-name">${esc(userName)}</div><div class="userbar-role">${esc(userRole)}</div></div><button class="logout-btn" onclick="logoutUser()">Salir</button></div>
    ${state.tab==='clientes' ? `<div class="search-wrap"><input type="text" placeholder="Buscar cliente..." value="${esc(state.search)}" oninput="onSearchInput(this.value)"></div>` : ''}
  `;
}

function renderTopMenu(){
  if(!state.topMenuOpen) return '';
  const items = isAdmin()
    ? [['rutas','Rutas'],['mapa','Mapa de clientes'],['reportes','Productos y reportes'],['vendedores','Vendedores']]
    : [['rutas','Rutas']];
  return `<div class="top-menu-dropdown" onclick="event.stopPropagation()">
    ${items.map(([key,label])=>`<button class="${state.tab===key?'active':''}" onclick="selectTopMenuTab('${key}')">${ICONS[key]}<span>${label}</span></button>`).join('')}
    <button onclick="closeTopMenu(); openCashCut()"><span class="install-menu-icon">💵</span><span>Corte de caja del día</span></button>
    ${isAdmin()?`<button onclick="closeTopMenu(); openModal('exportData',{})"><span class="install-menu-icon">⤓</span><span>Exportar respaldo (Excel/CSV)</span></button>`:''}
    ${!isPwaInstalled()?`<button onclick="installSalsaMix()"><span class="install-menu-icon">⇩</span><span>Instalar aplicación</span></button>`:''}
  </div>`;
}
function toggleTopMenu(event){
  if(event) event.stopPropagation();
  state.topMenuOpen=!state.topMenuOpen;
  renderHeader();
}
function selectTopMenuTab(tab){
  state.topMenuOpen=false;
  setTab(tab);
}
function closeTopMenu(){
  if(!state.topMenuOpen) return;
  state.topMenuOpen=false;
  renderHeader();
}

/* ---------------- RENDER: BOTTOM NAV ---------------- */
function renderBottomNav(){
  const el = document.getElementById('bottomnav');
  const tabs = isAdmin()
    ? [['clientes','Clientes'],['ventas','Ventas'],['adeudos','Adeudos'],['inventario','Inventario']]
    : [['clientes','Clientes'],['rutas','Rutas'],['ventas','Ventas'],['adeudos','Adeudos']];
  el.innerHTML = tabs.map(([key,label])=>`
    <button class="${state.tab===key?'active':''}" onclick="setTab('${key}')">
      ${ICONS[key]}<span>${label}</span>
    </button>`).join('');
}

/* ---------------- RENDER: FAB ---------------- */
function renderFab(){
  const el = document.getElementById('fab-root');
  if(state.clientDetailId){ el.innerHTML=''; return; }
  let action = null;
  if(state.tab==='clientes') action = () => openClientForm();
  if(state.tab==='ventas') action = () => openNoteForm();
  if(state.tab==='adeudos') action = () => openPaymentForm();
  if(!action){ el.innerHTML=''; return; }
  el.innerHTML = `<div class="fab" onclick="fabAction()">${ICONS.plus}</div>`;
  window.__fabAction = action;
}
function fabAction(){ if(window.__fabAction) window.__fabAction(); }

/* ---------------- RENDER: MAIN ---------------- */
function renderApp(){
  invalidateMemo();
  renderHeader(); renderBottomNav(); renderFab();
  const el = document.getElementById('app');
  if(!loaded){ el.innerHTML = `<div class="empty">Cargando libreta...</div>`; return; }
  if(state.clientDetailId){ el.innerHTML = renderClientDetail(state.clientDetailId); return; }
  if(state.tab==='clientes') el.innerHTML = renderClientesTab();
  else if(state.tab==='rutas') el.innerHTML = renderRutasTab();
  else if(state.tab==='ventas') el.innerHTML = renderVentasTab();
  else if(state.tab==='adeudos') el.innerHTML = renderAdeudosTab();
  else if(state.tab==='reportes') el.innerHTML = renderReportesTab();
  else if(state.tab==='inventario') el.innerHTML = renderInventarioTab();
  else if(state.tab==='vendedores') el.innerHTML = renderVendedoresTab();
  else if(state.tab==='mapa'){
    el.innerHTML = renderMapaClientesTab();
    window.setTimeout(initMapaClientes, 0);
  }
}

function setTab(tab){
  state.topMenuOpen=false;
  if(!isAdmin() && ['reportes','inventario','vendedores','mapa'].includes(tab)){ showToast('Solo el administrador puede entrar'); return; }
  state.tab = tab; state.clientDetailId = null; renderApp();
}
function goBack(){
  state.topMenuOpen=false;
  const clientId=state.clientDetailId;
  if(clientId && state.tab==='rutas' && clientVisitStatus(clientId).key==='pendiente'){
    openModal('visitPrompt',{clientId});
    return;
  }
  state.clientDetailId = null; renderApp();
}
function onSearchInput(v){ state.search = v; document.getElementById('app').innerHTML = renderClientesTab(); }

/* --- Mapa de clientes (solo administrador) --- */
function clientsWithLocation(){
  return clients.filter(hasClientLocation);
}
function renderMapaClientesTab(){
  if(!isAdmin()) return `<div class="empty">Solo el administrador puede consultar el mapa.</div>`;
  const located=clientsWithLocation();
  const missing=clients.length-located.length;
  return `<div class="map-admin-summary">
      <div><strong>${located.length}</strong><span>Con ubicación</span></div>
      <div><strong>${missing}</strong><span>Sin ubicación</span></div>
    </div>
    ${located.length===0
      ? `<div class="empty"><span class="big">🗺️</span>No hay clientes con ubicación guardada.</div>`
      : `<div class="map-toolbar">
          <button class="btn btn-outline btn-sm" onclick="centerAdminMapOnMe()">📍 Mi ubicación</button>
          <button class="btn btn-outline btn-sm" onclick="fitAllClientPins()">◉ Ver todos</button>
        </div>
        <div id="admin-client-map" class="admin-client-map" aria-label="Mapa con ubicaciones de clientes"></div>
        <div class="map-legend"><span>📍 Cada pin representa un cliente con GPS guardado.</span></div>`}`;
}
/* Leaflet se descarga solo cuando el administrador abre el mapa. */
let leafletPromise = null;
function loadLeaflet(){
  if(typeof L!=='undefined') return Promise.resolve();
  if(leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve,reject)=>{
    const css=document.createElement('link');
    css.rel='stylesheet'; css.href='https://unpkg.com/leaflet@1.9.4/dist/leaflet.css';
    css.integrity='sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY='; css.crossOrigin='';
    document.head.appendChild(css);
    const script=document.createElement('script');
    script.src='https://unpkg.com/leaflet@1.9.4/dist/leaflet.js';
    script.integrity='sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo='; script.crossOrigin='';
    script.onload=()=>resolve();
    script.onerror=()=>{ leafletPromise=null; reject(new Error('No se pudo cargar Leaflet')); };
    document.head.appendChild(script);
  });
  return leafletPromise;
}
function initMapaClientes(){
  if(state.tab!=='mapa' || !isAdmin()) return;
  const container=document.getElementById('admin-client-map');
  if(!container) return;
  if(typeof L==='undefined'){
    loadLeaflet().then(()=>initMapaClientes()).catch(()=>{
      const box=document.getElementById('admin-client-map');
      if(box) box.innerHTML='<div class="empty" style="padding:30px 10px;">No se pudo cargar el mapa. Revisa tu conexión a internet.</div>';
    });
    return;
  }
  if(state.clientMapResizeObserver){
    try{ state.clientMapResizeObserver.disconnect(); }catch(error){}
    state.clientMapResizeObserver=null;
  }
  if(state.clientMap){
    try{ state.clientMap.remove(); }catch(error){}
    state.clientMap=null;
  }
  const located=clientsWithLocation();
  const map=L.map(container,{zoomControl:true});
  state.clientMap=map;
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
    maxZoom:19,
    attribution:'&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a> contributors'
  }).addTo(map);
  const bounds=[];
  located.forEach(client=>{
    const lat=Number(client.locationLat), lng=Number(client.locationLng);
    bounds.push([lat,lng]);
    const seller=isAdmin()?sellerName(client.assignedTo):'';
    const bal=balanceFor(client.id);
    const popup=`<div class="client-map-popup">
      <strong>${esc(client.name)}</strong>
      ${client.zone?`<div>${esc(client.zone)}</div>`:''}
      ${seller?`<div>Vendedor: ${esc(seller)}</div>`:''}
      <div class="${bal>0.004?'map-debt':'map-clear'}">${bal>0.004?`Adeudo: ${fmt(bal)}`:'Al día'}</div>
      <div class="client-map-popup-actions">
        <button onclick="openClientFromMap('${client.id}')">Ver cliente</button>
        <button onclick="openClientMap('${client.id}')">Cómo llegar</button>
      </div>
    </div>`;
    L.marker([lat,lng],{title:client.name}).addTo(map).bindPopup(popup);
  });
  window.__adminClientMapBounds=bounds;

  const refreshMapSize = ()=>{
    if(!state.clientMap || state.clientMap!==map) return;
    map.invalidateSize({pan:false,animate:false});
    if(bounds.length===1) map.setView(bounds[0],16,{animate:false});
    else map.fitBounds(bounds,{padding:[28,28],maxZoom:16,animate:false});
  };

  // La sección se crea dinámicamente. Esperamos a que Leaflet CSS y el
  // contenedor tengan dimensiones reales antes de recalcular los mosaicos.
  const refreshWhenReady = (attempt=0)=>{
    if(!state.clientMap || state.clientMap!==map) return;
    const rect=container.getBoundingClientRect();
    const leafletReady=getComputedStyle(container).position==='relative';
    if(rect.width<100 || rect.height<100 || !leafletReady){
      if(attempt<20) window.setTimeout(()=>refreshWhenReady(attempt+1),100);
      return;
    }
    refreshMapSize();
    window.setTimeout(refreshMapSize,180);
    window.setTimeout(refreshMapSize,600);
  };
  requestAnimationFrame(()=>requestAnimationFrame(()=>refreshWhenReady()));

  if(typeof ResizeObserver!=='undefined'){
    if(state.clientMapResizeObserver) state.clientMapResizeObserver.disconnect();
    state.clientMapResizeObserver=new ResizeObserver(()=>refreshMapSize());
    state.clientMapResizeObserver.observe(container);
  }
}
function fitAllClientPins(){
  const map=state.clientMap, bounds=window.__adminClientMapBounds||[];
  if(!map || !bounds.length) return;
  if(bounds.length===1) map.setView(bounds[0],16);
  else map.fitBounds(bounds,{padding:[28,28],maxZoom:16});
}
async function centerAdminMapOnMe(){
  if(!state.clientMap) return;
  try{
    const position=await getCurrentLocationForRoute();
    state.clientMap.setView([position.lat,position.lng],15);
    L.circleMarker([position.lat,position.lng],{radius:8,color:'#2563eb',fillColor:'#60a5fa',fillOpacity:.9}).addTo(state.clientMap).bindPopup('Tu ubicación actual').openPopup();
  }catch(error){
    showToast(error.message||'No se pudo obtener tu ubicación');
  }
}
function openClientFromMap(clientId){
  state.tab='clientes';
  state.clientDetailId=clientId;
  renderApp();
}

/* --- Clientes tab --- */
function renderClientesTab(){
  const q = state.search.trim().toLowerCase();
  let list = visibleClients().slice().sort((a,b)=>a.name.localeCompare(b.name));
  if(q){
    const qDigits = q.replace(/\D/g,'');
    list = list.filter(c => c.name.toLowerCase().includes(q) || (c.zone||'').toLowerCase().includes(q)
      || (c.address||'').toLowerCase().includes(q) || (qDigits.length>=3 && String(c.phone||'').replace(/\D/g,'').includes(qDigits)));
  }
  if(visibleClients().length===0){
    const adminTools = isAdmin() ? `<div class="btnrow" style="margin-bottom:10px;"><button class="btn btn-outline btn-sm" onclick="openModal('usersManage',{})">👥 Vendedores</button></div>` : '';
    return adminTools + `<div class="empty"><span class="big">📒</span>Aún no tienes clientes.<br>Toca el botón + para agregar el primero.</div>`;
  }
  if(list.length===0){
    return `<div class="empty">No hay clientes que coincidan con "${esc(state.search)}".</div>`;
  }
  const adminTools = isAdmin() ? `<div class="btnrow" style="margin-bottom:10px;"><button class="btn btn-outline btn-sm" onclick="openModal('usersManage',{})">👥 Vendedores (${sellers.filter(s=>s.role==='vendedor').length})</button></div>` : '';
  return adminTools + (q ? '' : renderAlertsCard()) + list.map(c=>{
    const bal = balanceFor(c.id);
    return `<div class="card tap" onclick="openClientDetail('${c.id}')">
      <div class="row-between">
        <div>
          <div class="name">${esc(c.name)} <span class="badge client-type ${c.clientType==='punto_venta'?'pos':'regular'}">${clientTypeLabel(c.clientType)}</span></div>
          <div class="meta">${c.zone?`<span class="badge zone">${esc(c.zone)}</span> `:''}${c.discount>0?`<span class="badge discount">-${c.discount}%</span> `:''}${esc(c.phone||'')}</div>
          <div class="location-inline ${hasClientLocation(c)?'saved':'missing'}">📍 ${clientLocationStatus(c)}</div>
          ${isAdmin()?`<div class="seller-assignment">👤 ${esc(sellerName(c.assignedTo))}</div>`:''}
        </div>
        <div class="balance mono ${bal>0.004?'owed':'clear'}">${bal>0.004? fmt(bal) : 'Al día'}</div>
      </div>
    </div>`;
  }).join('');
}

/* Alertas: clientes sin compra reciente y productos bajo mínimo (5.8). */
const NO_PURCHASE_ALERT_DAYS = 30;
function lastPurchaseDate(clientId){
  const list=(getMemo().notesByClient.get(clientId)||[]).filter(isDeliveredNote);
  return list.reduce((max,n)=>(n.date||'')>max?(n.date||''):max,'');
}
function renderAlertsCard(){
  const idle=visibleClients().map(c=>({c,last:lastPurchaseDate(c.id)}))
    .filter(x=>daysSince(x.last)>NO_PURCHASE_ALERT_DAYS)
    .sort((a,b)=>(a.last||'').localeCompare(b.last||''));
  const low=isAdmin()?activeCatalog().filter(p=>productStock(p)<=productMinStock(p)):[];
  if(!idle.length && !low.length) return '';
  const idleHtml=idle.length?`<div class="meta" style="margin-top:6px;"><strong>${idle.length}</strong> cliente(s) sin comprar en más de ${NO_PURCHASE_ALERT_DAYS} días: ${idle.slice(0,5).map(x=>`<a href="#" onclick="openClientDetail('${x.c.id}');return false;">${esc(x.c.name)}</a>${x.last?` (${daysSince(x.last)} d)`:' (nunca)'}`).join(', ')}${idle.length>5?'…':''}</div>`:'';
  const lowHtml=low.length?`<div class="meta" style="margin-top:6px;"><strong>${low.length}</strong> producto(s) en stock bajo o agotados: ${low.slice(0,5).map(p=>esc(p.name)).join(', ')}${low.length>5?'…':''} · <a href="#" onclick="setTab('inventario');return false;">Ver inventario</a></div>`:'';
  return `<div class="card" style="border-left:4px solid var(--gold);"><strong>⚠ Alertas</strong>${idleHtml}${lowHtml}</div>`;
}

/* --- Vendedores tab (administrador) --- */
function sellerClients(sellerId){
  return clients.filter(c=>c.assignedTo===sellerId);
}
function sellerNotes(sellerId){
  const clientIds = new Set(sellerClients(sellerId).map(c=>c.id));
  return notes.filter(n=>clientIds.has(n.clientId) || n.createdBy===sellerId);
}
function sellerPayments(sellerId){
  const clientIds = new Set(sellerClients(sellerId).map(c=>c.id));
  return payments.filter(p=>clientIds.has(p.clientId) || p.createdBy===sellerId);
}
function selectSeller(sellerId){
  state.selectedSellerId = sellerId;
  document.getElementById('app').innerHTML = renderVendedoresTab();
}
function clearSelectedSeller(){
  state.selectedSellerId = null;
  document.getElementById('app').innerHTML = renderVendedoresTab();
}
function renderVendedoresTab(){
  if(!isAdmin()) return `<div class="empty">Solo el administrador puede consultar vendedores.</div>`;

  const vendorList = sellers.filter(s=>s.role==='vendedor').slice()
    .sort((a,b)=>(a.name||a.email||'').localeCompare(b.name||b.email||''));

  if(state.selectedSellerId){
    const seller = sellerById(state.selectedSellerId);
    if(!seller){ state.selectedSellerId=null; return renderVendedoresTab(); }
    const assigned = sellerClients(seller.uid).slice().sort((a,b)=>a.name.localeCompare(b.name));
    const sellerSales = sellerNotes(seller.uid).filter(n=>inPeriod(n.date)).sort((a,b)=>(b.date||'').localeCompare(a.date||''));
    const deliveredSales = sellerSales.filter(isCollectableNote);
    const pendingOrders = sellerNotes(seller.uid).filter(n=>n.fulfillmentStatus==='pedido');
    const sellerCollected = sellerPayments(seller.uid).filter(p=>inPeriod(p.date)).reduce((sum,p)=>sum+(Number(p.amount)||0),0)
      + deliveredSales.reduce((sum,n)=>sum+(Number(n.paid)||0),0);
    const salesTotal = deliveredSales.reduce((sum,n)=>sum+(Number(n.total)||0),0);
    const routeCounts = DAY_LABELS.map((day,index)=>({day,count:assigned.filter(c=>(c.days||[]).includes(index)).length}));

    const clientsHtml = assigned.length ? assigned.map(c=>{
      const bal=balanceFor(c.id);
      return `<div class="card tap" onclick="openClientDetail('${c.id}')">
        <div class="row-between"><div><div class="name">${esc(c.name)}</div><div class="meta">${esc(c.address||c.zone||'Sin dirección')}</div></div>
        <div class="balance mono ${bal>0.004?'owed':'clear'}">${bal>0.004?fmt(bal):'Al día'}</div></div>
      </div>`;
    }).join('') : `<div class="empty compact">Este vendedor todavía no tiene clientes asignados.</div>`;

    const salesHtml = sellerSales.length ? sellerSales.slice(0,10).map(n=>{
      const c=getClient(n.clientId);
      const pending=n.fulfillmentStatus==='pedido';
      return `<div class="seller-activity-row"><div><strong>${esc(c?.name||'Cliente eliminado')}</strong><div class="meta">${fmtDate(n.date)} · ${pending?'Pedido pendiente':'Venta'}</div></div><div class="mono">${fmt(n.total)}</div></div>`;
    }).join('') : `<div class="meta">Sin ventas ni pedidos registrados.</div>`;

    return `<button class="btn btn-outline btn-sm" onclick="clearSelectedSeller()">← Todos los vendedores</button>
      ${periodChips()}
      ${sellerGoalCard(seller)}
      <div class="seller-profile-card">
        <div><div class="seller-profile-name">${esc(seller.name||'Sin nombre')}</div><div class="meta">${esc(seller.email||'')}</div></div>
        <span class="badge" style="background:${seller.active===false?'var(--red-bg)':'var(--green-bg)'};color:${seller.active===false?'var(--red)':'var(--green)'}">${seller.active===false?'Inactivo':'Activo'}</span>
      </div>
      <div class="seller-kpi-grid">
        <div class="seller-kpi"><span>Clientes</span><strong>${assigned.length}</strong></div>
        <div class="seller-kpi"><span>Ventas</span><strong>${fmt(salesTotal)}</strong></div>
        <div class="seller-kpi"><span>Cobrado</span><strong>${fmt(sellerCollected)}</strong></div>
        <div class="seller-kpi"><span>Pedidos</span><strong>${pendingOrders.length}</strong></div>
      </div>
      <div class="section-title">Rutas asignadas</div>
      <div class="route-summary">${routeCounts.map(r=>`<div><span>${r.day}</span><strong>${r.count}</strong></div>`).join('')}</div>
      <div class="section-title">Clientes de ${esc(seller.name||seller.email||'vendedor')}</div>
      ${clientsHtml}
      <div class="section-title">Últimas ventas y pedidos</div>
      <div class="card">${salesHtml}</div>`;
  }

  if(!vendorList.length){
    return `<div class="empty"><span class="big">👥</span>No hay vendedores disponibles.<br>Deben iniciar sesión una vez para aparecer aquí.</div>`;
  }

  const totalClientsAssigned=clients.filter(c=>c.assignedTo).length;
  const summary=periodChips()+`<div class="seller-kpi-grid">
    <div class="seller-kpi"><span>Vendedores</span><strong>${vendorList.length}</strong></div>
    <div class="seller-kpi"><span>Clientes asignados</span><strong>${totalClientsAssigned}</strong></div>
  </div>`;

  return summary + `<div class="section-title">Selecciona un vendedor</div>` + vendorList.map(s=>{
    const assigned=sellerClients(s.uid);
    const delivered=sellerNotes(s.uid).filter(n=>isCollectableNote(n) && inPeriod(n.date));
    const total=delivered.reduce((sum,n)=>sum+(Number(n.total)||0),0);
    const goal=Number(s.monthlyGoal)||0;
    const monthSales=sellerMonthSales(s.uid);
    return `<div class="card tap" onclick="selectSeller('${s.uid}')">
      <div class="row-between">
        <div><div class="name">${esc(s.name||'Sin nombre')}</div><div class="meta">${esc(s.email||'')} · ${assigned.length} cliente(s)</div></div>
        <div style="text-align:right"><div class="mono" style="font-weight:800">${fmt(total)}</div><div class="meta">ventas</div></div>
      </div>
      ${goal>0?`<div class="meta" style="margin-top:6px;">Meta del mes: ${Math.round(monthSales/goal*100)}% de ${fmt(goal)}</div><div style="background:var(--paper-line);border-radius:6px;height:6px;margin-top:4px;overflow:hidden;"><div style="background:var(--green);height:100%;width:${Math.min(100,Math.round(monthSales/goal*100))}%;"></div></div>`:''}
    </div>`;
  }).join('');
}

function sellerMonthSales(sellerId){
  return sellerNotes(sellerId).filter(n=>isCollectableNote(n) && inPeriod(n.date,'mes')).reduce((s,n)=>s+(Number(n.total)||0),0);
}
function sellerGoalCard(seller){
  const goal=Number(seller.monthlyGoal)||0;
  const sales=sellerMonthSales(seller.uid);
  const pct=goal>0?Math.round(sales/goal*100):0;
  return `<div class="card">
    <div class="row-between"><strong>Meta de ventas del mes</strong><span class="mono">${goal>0?`${pct}%`:'Sin meta'}</span></div>
    ${goal>0?`<div class="meta">${fmt(sales)} de ${fmt(goal)}</div><div style="background:var(--paper-line);border-radius:6px;height:8px;margin-top:6px;overflow:hidden;"><div style="background:var(--green);height:100%;width:${Math.min(100,pct)}%;"></div></div>`:''}
    <div class="row-between" style="gap:8px;margin-top:8px;"><input type="number" id="seller-goal" min="0" step="any" value="${goal||''}" placeholder="Meta mensual MX$" style="flex:1;"><button class="btn btn-gold btn-sm" onclick="saveSellerGoal('${esc(seller.uid)}')">Guardar meta</button></div>
  </div>`;
}
async function saveSellerGoal(uid){
  if(!isAdmin()) return;
  const value=Math.max(0, Number(document.getElementById('seller-goal')?.value)||0);
  try{
    await window.firebaseStore.updateUser(uid,{monthlyGoal:value});
    const seller=sellerById(uid); if(seller) seller.monthlyGoal=value;
    renderApp(); showToast('Meta guardada');
  }catch(error){ console.error(error); showToast('No se pudo guardar la meta'); }
}

/* --- Rutas tab --- */
function renderRutasTab(){
  const chips=[['todos','Todos'],...DAY_SHORT.map((s,i)=>[String(i),DAY_LABELS[i]]),['sin','Sin día']];
  const smartActive=!!(state.smartRoute && state.smartRoute.day===state.routeDay);
  const stripHTML=`<div class="daystrip">${chips.map(([key,label])=>`
    <div class="daychip ${state.routeDay===key?'active':''}" onclick="setRouteDay('${key}')">${label==='Todos'||label==='Sin día'?label:DAY_SHORT[Number(key)]}</div>
  `).join('')}</div>
  <div class="btnrow route-map-actions">
    <button class="btn btn-primary btn-sm" onclick="optimizeSelectedRoute()">✨ Optimizar recorrido</button>
    ${smartActive?`<button class="btn btn-gold btn-sm" onclick="openCurrentSmartRoute()">🗺 Abrir recorrido</button>${state.smartRoute.chunks.length>1?`<button class="btn btn-outline btn-sm" onclick="openNextSmartRoute()">➡️ Siguiente parte</button>`:''}<button class="btn btn-outline btn-sm" onclick="clearSmartRoute()">Restablecer</button>`:`<button class="btn btn-outline btn-sm" onclick="openSelectedRouteMap()">🗺 Abrir ruta normal</button>`}
  </div>`;

  let list=selectedRouteClients();
  const smartList=smartRouteClients();
  if(smartActive){
    const smartIds=new Set(smartList.map(c=>c.id));
    const withoutGps=list.filter(c=>!smartIds.has(c.id) && clientVisitStatus(c.id).key!=='visitado');
    const visited=list.filter(c=>clientVisitStatus(c.id).key==='visitado');
    list=[...smartList,...withoutGps,...visited];
  }else list=list.sort((a,b)=>a.name.localeCompare(b.name));

  const summary=routeVisitSummary(selectedRouteClients());
  const percent=summary.scheduled?Math.round((summary.visited/summary.scheduled)*100):0;
  const summaryHTML=`<div class="smart-progress-card">
    <div class="row-between"><strong>Progreso de la ruta</strong><span>${summary.visited} de ${summary.scheduled} · ${percent}%</span></div>
    <div class="smart-progress"><div style="width:${percent}%"></div></div>
  </div><div class="visit-summary-grid">
    <div class="visit-summary"><span>Programados</span><strong>${summary.scheduled}</strong></div>
    <div class="visit-summary"><span>Visitados</span><strong>${summary.visited}</strong></div>
    <div class="visit-summary"><span>Pendientes</span><strong>${summary.pending}</strong></div>
    <div class="visit-summary"><span>En visita</span><strong>${summary.active}</strong></div>
    <div class="visit-summary"><span>Ventas hoy</span><strong class="mono">${fmt(summary.sales)}</strong></div>
    <div class="visit-summary"><span>Cobrado hoy</span><strong class="mono">${fmt(summary.collections)}</strong></div>
  </div><div class="card visit-time-card"><span>Tiempo en visitas hoy</span><strong>${formatMinutes(summary.minutes)}</strong></div>`;

  if(visibleClients().length===0) return stripHTML+summaryHTML+`<div class="empty"><span class="big">🗺️</span>Agrega clientes y asígnales días de ruta desde su ficha.</div>`;
  if(list.length===0) return stripHTML+summaryHTML+`<div class="empty">Nadie asignado a este día todavía.</div>`;

  const smartPositions=new Map(smartList.map((c,index)=>[c.id,index+1]));
  const rows=list.map(c=>{
    const bal=balanceFor(c.id);
    const position=smartPositions.get(c.id);
    const noGps=!hasClientLocation(c);
    return `<div class="card visit-card ${clientVisitStatus(c.id).key}">
      <div class="row-between">
        <div class="tap" style="flex:1" onclick="openClientDetail('${c.id}')">
          <div class="name">${position?`<span class="route-order">${position}</span>`:''}${esc(c.name)} ${visitStatusBadge(c.id)}</div>
          <div class="meta">${esc(c.address||c.zone||'')}</div>
          <div class="location-inline ${hasClientLocation(c)?'saved':'missing'}">📍 ${clientLocationStatus(c)}${smartActive&&noGps?' · No incluido en optimización':''}</div>
        </div>
        <div class="balance mono ${bal>0.004?'owed':'clear'}" style="font-size:13px;">${bal>0.004?fmt(bal):'Al día'}</div>
      </div>
      <div class="btnrow">
        ${c.phone?`<a href="tel:${esc(c.phone)}" class="btn btn-outline btn-sm">${ICONS.phone} Llamar</a>`:''}
        ${hasClientLocation(c)?`<button class="btn btn-outline btn-sm" onclick="openClientMap('${c.id}')">🗺 Ir</button>`:''}
        ${visitActionButtons(c.id)}
        <button class="btn btn-gold btn-sm" onclick="openNoteForm('${c.id}')">+ Nota</button>
      </div>
    </div>`;
  }).join('');
  return stripHTML+summaryHTML+rows;
}
function setRouteDay(day){
  state.routeDay=day;
  state.smartRoute=null;
  document.getElementById('app').innerHTML=renderRutasTab();
}

/* --- Ventas tab --- */
function renderVentasTab(){
  const catalogBtn = `<div class="btnrow" style="margin-bottom:10px;">
    ${isAdmin()?`<button class="btn btn-outline btn-sm" onclick="openModal('catalogManage',{editingId:null})">📦 Catálogo (${activeCatalog().length})</button>
    <button class="btn btn-outline btn-sm" onclick="setTab('reportes')">📊 Ventas por producto</button>`:''}
    <button class="btn btn-outline btn-sm" onclick="openCashCut()">💵 Corte del día</button>
  </div>`;
  if(visibleNotes().length===0){
    return catalogBtn + `<div class="empty"><span class="big">🧾</span>No has registrado notas de venta.<br>Toca + para crear la primera.</div>`;
  }
  return catalogBtn + periodChips() +
    `<div class="search-wrap" style="margin:0 0 10px;"><input type="text" placeholder="Buscar por cliente o folio..." value="${esc(state.salesSearch)}" oninput="onSalesSearch(this.value)"></div>
    <div id="sales-list">${renderSalesList()}</div>`;
}
function onSalesSearch(value){
  state.salesSearch=value; state.salesLimit=50;
  const el=document.getElementById('sales-list');
  if(el) el.innerHTML=renderSalesList();
}
function showMoreSales(){ state.salesLimit+=50; const el=document.getElementById('sales-list'); if(el) el.innerHTML=renderSalesList(); }
function renderSalesList(){
  const q = state.salesSearch.trim().toLowerCase();
  const statusMap = computeEffectiveNoteStatuses();
  let list = visibleNotes().filter(n=>inPeriod(n.date));
  if(q) list = list.filter(n=>noteFolio(n).toLowerCase().includes(q) || (getClient(n.clientId)?.name||'').toLowerCase().includes(q));
  list.sort((a,b)=> (b.date||'').localeCompare(a.date||'') || b.id.localeCompare(a.id));
  if(!list.length) return `<div class="empty">No hay notas en este periodo${q?' con esa búsqueda':''}.</div>`;
  const total = list.filter(isCollectableNote).reduce((s,n)=>s+(Number(n.total)||0),0);
  const header = `<div class="meta" style="margin-bottom:8px;">${list.length} nota(s) · vendido ${fmt(total)}</div>`;
  const rows = list.slice(0, state.salesLimit).map(n=>{
    const c = getClient(n.clientId);
    const info = statusMap.get(n.id) || { saldo: Math.max(0, Math.round((n.total-(n.paid||0))*100)/100), status:'pendiente' };
    let statusBadge;
    if(n.fulfillmentStatus==='pedido') statusBadge = `<span class="badge" style="background:#F8E8C7;color:var(--gold-dark);">${isConsignmentNote(n)?'Pedido en consignación':'Pedido pendiente'}</span>`;
    else if(isConsignmentNote(n)) statusBadge = `<span class="badge consignment">Consignación</span>`;
    else if(info.status==='pagada') statusBadge = `<span class="badge" style="background:var(--green-bg);color:var(--green);">Pagada</span>`;
    else if(info.status==='parcial') statusBadge = `<span class="badge" style="background:var(--blue-bg);color:var(--blue);">Parcial</span>`;
    else statusBadge = `<span class="badge" style="background:var(--red-bg);color:var(--red);">Pendiente</span>`;
    const notePct = (n.clientDiscountPct||0)+(n.extraDiscountPct||0);
    return `<div class="card tap" onclick="openNoteDetail('${n.id}')">
      <div class="row-between">
        <div>
          <div class="name">${esc(c ? c.name : '(cliente eliminado)')}</div>
          <div class="meta">${fmtDate(n.date)} · <span class="mono">${esc(noteFolio(n))}</span> · ${(n.items||[]).length} producto(s) ${statusBadge}${notePct>0?` <span class="badge discount">-${notePct}%</span>`:''}</div>
        </div>
        <div class="balance mono">${fmt(n.total)}</div>
      </div>
    </div>`;
  }).join('');
  const more = list.length>state.salesLimit ? `<button class="btn btn-outline btn-block" onclick="showMoreSales()">Ver más (${list.length-state.salesLimit} restantes)</button>` : '';
  return header + rows + more;
}

/* --- Reportes: ventas por producto --- */
function dailySalesChart(days=14){
  const rows=[];
  for(let i=days-1;i>=0;i--){
    const d=new Date(); d.setDate(d.getDate()-i);
    const iso=isoFromDate(d);
    const total=notes.filter(n=>n.date===iso && isCollectableNote(n)).reduce((s,n)=>s+(Number(n.total)||0),0);
    rows.push({iso,total,label:d.toLocaleDateString('es-MX',{day:'2-digit',month:'short'})});
  }
  const max=Math.max(1,...rows.map(r=>r.total));
  const sum=rows.reduce((s,r)=>s+r.total,0);
  return `<div class="card"><div class="row-between"><strong>Ventas por día (últimos ${days} días)</strong><span class="mono">${fmt(sum)}</span></div>
    <div style="display:flex;align-items:flex-end;gap:3px;height:110px;margin-top:10px;">${rows.map(r=>`<div title="${r.label}: ${fmt(r.total)}" style="flex:1;display:flex;flex-direction:column;justify-content:flex-end;height:100%;"><div style="background:var(--gold);border-radius:3px 3px 0 0;height:${Math.round(r.total/max*100)}%;min-height:${r.total>0?2:0}px;"></div></div>`).join('')}</div>
    <div class="row-between meta" style="margin-top:4px;"><span>${rows[0].label}</span><span>${rows[rows.length-1].label}</span></div></div>`;
}
function renderReportesTab(){
  const productStats = computeProductStats();
  const totalUnits = productStats.reduce((sum,p)=>sum+(Number(p.qty)||0),0);
  const totalRevenue = productStats.reduce((sum,p)=>sum+(Number(p.revenue)||0),0);

  const summary = `<div class="report-summary">
    <div class="report-stat"><div class="label">Unidades vendidas</div><div class="value mono">${totalUnits}</div></div>
    <div class="report-stat"><div class="label">Importe vendido</div><div class="value mono">${fmt(totalRevenue)}</div></div>
  </div>`;

  if(productStats.length===0){
    return periodChips() + summary + `<div class="empty"><span class="big">📦</span>Agrega productos al catálogo para ver aquí sus ventas.</div>`;
  }

  const rows = productStats.map((product,index)=>{
    const clientsHTML = product.clients.length
      ? product.clients.map(client=>`
          <div style="font-size:12px;margin-top:4px;">
            • ${esc(client.name)} <strong>(${client.qty})</strong>
          </div>`).join('')
      : `<div class="meta" style="margin-top:4px;">Sin ventas registradas</div>`;

    return `<div class="card">
      <div class="name">${index+1}. ${esc(product.name)}</div>
      <div class="meta">${esc(product.category)}</div>

      <div style="margin-top:12px;font-size:13px;">
        <strong>Vendidas:</strong> <span class="mono">${product.qty}</span>
      </div>
      <div style="margin-top:5px;font-size:13px;">
        <strong>Ingresos:</strong> <span class="mono">${fmt(product.revenue)}</span>
      </div>
      <div style="margin-top:12px;font-size:13px;">
        <strong>Última venta:</strong><br>
        <span class="meta">${product.lastSale ? fmtDate(product.lastSale) : 'Sin ventas'}</span>
      </div>
      <div style="margin-top:12px;font-size:13px;">
        <strong>Clientes:</strong>
        ${clientsHTML}
      </div>
    </div>`;
  }).join('');

  return periodChips() + dailySalesChart() + summary + `<div class="section-title">Todos los productos (${PERIOD_LABELS[state.period].toLowerCase()})</div>` + rows;
}

/* --- Inventario tab --- */
function renderInventarioTab(){
  const sorted = activeCatalog().sort((a,b)=>a.name.localeCompare(b.name));
  const totalUnits = sorted.reduce((sum,p)=>sum+productStock(p),0);
  const lowCount = sorted.filter(p=>productStock(p)<=productMinStock(p)).length;
  const summary = `<div class="report-summary">
    <div class="report-stat"><div class="label">Existencias</div><div class="value mono">${totalUnits}</div></div>
    <div class="report-stat"><div class="label">Alertas</div><div class="value mono">${lowCount}</div></div>
  </div>
  <div class="btnrow" style="margin-bottom:12px;">
    <button class="btn btn-outline btn-sm" onclick="openModal('catalogManage',{editingId:null})">⚙️ Administrar productos</button>
  </div>
  ${isAdmin()?`
    <div class="inventory-reconcile-card">
      <div>
        <div class="inventory-reconcile-title">↻ Corregir ventas cobradas</div>
        <div class="inventory-reconcile-help">Revisa notas históricas ya pagadas y descuenta únicamente las unidades que aún no tengan salida registrada.</div>
      </div>
      <button class="btn btn-gold btn-block" onclick="openPaidInventoryReconcile()">Revisar y corregir inventario</button>
    </div>`:''}
  `;
  if(sorted.length===0) return summary + `<div class="empty"><span class="big">📦</span>Agrega productos al catálogo para administrar inventario.</div>`;
  return summary + sorted.map(product=>{
    const status = stockStatus(product);
    const recent = inventoryMovements.filter(m=>m.productId===product.id).sort((a,b)=>(b.createdAt||'').localeCompare(a.createdAt||'')).slice(0,3);
    const recentHTML = recent.length ? recent.map(m=>`<div class="meta">${fmtDate(m.date)} · ${m.quantity>0?'+':''}${m.quantity} · ${esc(m.reason||m.type)}</div>`).join('') : `<div class="meta">Sin movimientos todavía</div>`;
    return `<div class="card">
      <div class="row-between">
        <div>
          <div class="name">${esc(product.name)}</div>
          <div class="meta">${esc(product.category||'Sin categoría')} · Venta ${fmt(product.price||0)} · Costo ${fmt(productCost(product.id))}</div>
        </div>
        <div style="text-align:right;">
          <div class="mono" style="font-size:20px;font-weight:800;">${productStock(product)}</div>
          <span class="badge" style="background:${status.bg};color:${status.color};">${status.label}</span>
        </div>
      </div>
      <div class="hint">Stock mínimo: ${productMinStock(product)}</div>
      <div class="btnrow">
        <button class="btn btn-gold btn-sm" onclick="openInventoryEntry('${product.id}')">+ Entrada</button>
        <button class="btn btn-outline btn-sm" onclick="openModal('catalogManage',{editingId:'${product.id}'})">Editar</button>
      </div>
      <div class="section-title" style="margin-top:12px;">Últimos movimientos</div>
      ${recentHTML}
    </div>`;
  }).join('');
}
function openInventoryEntry(productId){ openModal('inventoryEntry',{productId, quantity:'', reason:'', date:todayISO(), kind:'entrada'}); }
function modalInventoryEntry(){
  const p = state.modal.payload;
  const product = catalog.find(x=>x.id===p.productId);
  if(!product) return `<div class="empty">Producto no encontrado.</div>`;
  return `<div class="modal-title"><span>Movimiento de inventario</span><button onclick="closeModal()">✕</button></div>
    <div class="card"><div class="name">${esc(product.name)}</div><div class="meta">Existencia actual: <strong>${productStock(product)}</strong></div></div>
    <label>Tipo de movimiento</label>
    <select id="inv-kind">
      <option value="entrada" ${p.kind!=='merma'?'selected':''}>Entrada (compra, producción)</option>
      <option value="merma" ${p.kind==='merma'?'selected':''}>Salida por merma, caducidad o daño</option>
    </select>
    <label>Cantidad *</label><input type="number" id="inv-qty" min="1" step="1" value="${esc(p.quantity)}">
    <label>Fecha</label><input type="date" id="inv-date" value="${p.date}">
    <label>Motivo / proveedor</label><input type="text" id="inv-reason" value="${esc(p.reason)}" placeholder="Ej. Compra a proveedor, producto caducado">
    <div class="btnrow"><button class="btn btn-primary btn-block" onclick="submitInventoryEntry()">Guardar movimiento</button></div>`;
}
function submitInventoryEntry(){
  const p = state.modal.payload;
  const product = catalog.find(x=>x.id===p.productId);
  const quantity = Number(document.getElementById('inv-qty').value);
  const date = document.getElementById('inv-date').value || todayISO();
  const kind = document.getElementById('inv-kind')?.value==='merma' ? 'merma' : 'entrada';
  const reason = document.getElementById('inv-reason').value.trim() || (kind==='merma' ? 'Merma' : 'Entrada de mercancía');
  if(!product){ showToast('Producto no encontrado'); return; }
  if(!quantity || quantity<=0){ showToast('Ingresa una cantidad válida'); return; }
  if(kind==='merma'){
    if(quantity>productStock(product)){ showToast(`Solo hay ${productStock(product)} en existencia`); return; }
    product.stock = productStock(product)-quantity;
    addInventoryMovement(product.id,'merma',-quantity,{date,reason});
  }else{
    product.stock = productStock(product)+quantity;
    addInventoryMovement(product.id,'entrada',quantity,{date,reason});
  }
  saveInventoryMovements(); saveCatalog();
  closeModal(); renderApp(); showToast('Inventario actualizado');
}
function fulfillOrder(noteId){
  const note = notes.find(n=>n.id===noteId);
  if(!note || note.fulfillmentStatus!=='pedido') return;
  const shortages = getStockShortages(note.items);
  if(shortages.length){
    showToast('Aún falta inventario: '+shortages.map(s=>`${s.product.name} (${s.available}/${s.requested})`).join(', '));
    return;
  }
  applyInventorySale(note.items,note.id,todayISO());
  note.fulfillmentStatus='entregada';
  note.inventoryApplied=true;
  note.fulfilledAt=new Date().toISOString();
  saveNotes(); closeModal(); renderApp(); showToast('Pedido surtido; ya puede cobrarse');
}

/* --- Adeudos tab --- */
function oldestUnpaidDays(clientId){
  const statusMap=computeEffectiveNoteStatuses();
  const pending=(getMemo().notesByClient.get(clientId)||[]).filter(n=>isCollectableNote(n) && (statusMap.get(n.id)?.saldo||0)>0.004);
  if(!pending.length) return 0;
  return Math.max(...pending.map(n=>daysSince(n.date)));
}
function agingBadge(days){
  if(days>30) return `<span class="badge" style="background:var(--red-bg);color:var(--red);">+30 días</span>`;
  if(days>15) return `<span class="badge" style="background:#F8E8C7;color:var(--gold-dark);">16–30 días</span>`;
  return `<span class="badge" style="background:var(--green-bg);color:var(--green);">0–15 días</span>`;
}
function renderAdeudosTab(){
  const withBalance = visibleClients().map(c=>({c, bal: balanceFor(c.id), days: oldestUnpaidDays(c.id)})).filter(x=>x.bal>0.004).sort((a,b)=>b.days-a.days || b.bal-a.bal);
  const total = totalAdeudoGlobal();
  const buckets = {a:0,b:0,c:0};
  withBalance.forEach(x=>{ if(x.days>30) buckets.c+=x.bal; else if(x.days>15) buckets.b+=x.bal; else buckets.a+=x.bal; });
  const summary = `<div class="card" style="background:var(--cover);color:var(--paper);border:none;">
    <div class="meta" style="color:var(--gold);font-weight:700;">TOTAL POR COBRAR</div>
    <div class="mono" style="font-size:26px;font-weight:800;margin-top:2px;">${fmt(total)}</div>
  </div>
  <div class="visit-summary-grid" style="margin-bottom:10px;">
    <div class="visit-summary"><span>0–15 días</span><strong class="mono">${fmt(buckets.a)}</strong></div>
    <div class="visit-summary"><span>16–30 días</span><strong class="mono">${fmt(buckets.b)}</strong></div>
    <div class="visit-summary"><span>Más de 30 días</span><strong class="mono" style="color:var(--red);">${fmt(buckets.c)}</strong></div>
  </div>`;
  if(withBalance.length===0){
    return summary + `<div class="empty"><span class="big">✅</span>¡Todo cobrado! No hay adeudos pendientes.</div>`;
  }
  const rows = withBalance.map(({c,bal,days})=>`
    <div class="card">
      <div class="row-between">
        <div class="tap" style="flex:1" onclick="openClientDetail('${c.id}')">
          <div class="name">${esc(c.name)}</div>
          <div class="meta">${c.zone?esc(c.zone)+' · ':''}${agingBadge(days)} ${days>0?`nota más vieja: ${days} día(s)`:''}${Number(c.creditLimit)>0&&bal>Number(c.creditLimit)?' <span class="badge" style="background:var(--red-bg);color:var(--red);">Sobre su límite</span>':''}</div>
        </div>
        <div class="balance mono owed">${fmt(bal)}</div>
      </div>
      <div class="btnrow">
        ${c.phone?`<a href="tel:${esc(c.phone)}" class="btn btn-outline btn-sm">${ICONS.phone} Llamar</a>`:''}
        ${c.phone?`<button class="btn btn-outline btn-sm" onclick="sendStatementWhatsApp('${c.id}')">💬 Cobrar</button>`:''}
        <button class="btn btn-gold btn-sm" onclick="openPaymentForm('${c.id}')">Registrar pago</button>
      </div>
    </div>`).join('');
  return summary + rows;
}

/* --- Client detail --- */
function renderClientDetail(id){
  if(!canAccessClient(id)){ state.clientDetailId=null; return `<div class="empty">No tienes acceso a este cliente.</div>`; }
  const c = getClient(id);
  if(!c){ state.clientDetailId=null; return renderClientesTab(); }
  const bal = balanceFor(id);
  const statusMap = computeEffectiveNoteStatuses();
  const cn = notesFor(id).map(n=>({type:'nota', date:n.date, data:n}));
  const cp = paymentsFor(id).map(p=>({type:'pago', date:p.date, data:p}));
  const cv = visitsForClient(id).map(v=>({type:'visita', date:v.date, data:v}));
  const timeline = [...cn, ...cp, ...cv].sort((a,b)=> b.date.localeCompare(a.date));

  const daysBadges = (c.days||[]).length
    ? (c.days||[]).slice().sort().map(d=>`<span class="badge zone" style="margin-right:4px;">${DAY_LABELS[d]}</span>`).join('')
    : '<span class="meta">Sin días de ruta asignados</span>';

  const timelineHTML = timeline.length===0 ? `<div class="empty" style="padding:24px 10px;">Aún no hay historial con este cliente.</div>` :
    timeline.map(item=>{
      if(item.type==='nota'){
        const n = item.data;
        const info = statusMap.get(n.id) || { saldo: Math.max(0, Math.round((n.total-(n.paid||0))*100)/100) };
        return `<div class="tl-item tap" onclick="openNoteDetail('${n.id}')">
          <div class="tl-date">${fmtDate(n.date)}</div>
          <div class="tl-head"><span>${isConsignmentNote(n)?'Consignación':'Nota de venta'}</span><span class="mono">${fmt(n.total)}</span></div>
          <div class="tl-sub">${n.items.length} producto(s) ${isConsignmentNote(n)?'· sin adeudo':(info.saldo>0.004?`· saldo ${fmt(info.saldo)}`:'· pagada')}</div>
        </div>`;
      } else if(item.type==='pago') {
        const p = item.data;
        return `<div class="tl-item">
          <div class="tl-date">${fmtDate(p.date)}</div>
          <div class="tl-head"><span>${p.noteId?`Abono a nota ${esc(noteFolio(notes.find(x=>x.id===p.noteId)||{id:p.noteId}))}`:'Pago recibido'}</span><span class="mono" style="color:var(--green);">+${fmt(p.amount)}</span></div>
          <div class="tl-sub">${paymentMethodLabel(p.method)}${p.notes?` · ${esc(p.notes)}`:''}</div>
          ${isAdmin()?`<button class="btn btn-outline btn-sm" style="margin-top:6px;color:var(--red);" onclick="event.stopPropagation();confirmDeletePayment('${p.id}')">🗑 Borrar pago</button>`:''}
        </div>`;
      } else {
        const v=item.data;
        return `<div class="tl-item">
          <div class="tl-date">${fmtDate(v.date)}</div>
          <div class="tl-head"><span>${v.status==='en_visita'?'Visita en curso':'Visita realizada'}</span><span class="mono">${formatMinutes(visitDurationMinutes(v))}</span></div>
          <div class="tl-sub">${formatClock(v.startedAt)}${v.endedAt?`–${formatClock(v.endedAt)}`:''}${v.outcome&&VISIT_OUTCOMES[v.outcome]?` · ${VISIT_OUTCOMES[v.outcome]}`:''}${v.startDistanceM>VISIT_DISTANCE_WARNING_M?` · ⚠ iniciada a ${v.startDistanceM} m del cliente`:''}${v.observations?` · ${esc(v.observations)}`:''}</div>
        </div>`;
      }
    }).join('');

  return `
    <div class="card">
      <div class="row-between">
        <div>
          <div class="meta">${esc(c.address||'Sin dirección registrada')}</div>
          <div style="margin-top:4px;"><span class="badge client-type ${c.clientType==='punto_venta'?'pos':'regular'}">${clientTypeLabel(c.clientType)}</span> ${daysBadges}${c.discount>0?` <span class="badge discount">Descuento fijo -${c.discount}%</span>`:''}</div>
        </div>
      </div>
      <div class="visit-panel">
        <div class="row-between"><div><div class="location-title">📋 Visita de hoy</div><div class="location-state">${visitStatusBadge(c.id)}</div></div></div>
        <div class="btnrow">${visitActionButtons(c.id)}</div>
        ${todayVisitForClient(c.id)?`<div class="hint">Inicio: ${formatClock(todayVisitForClient(c.id).startedAt)}${todayVisitForClient(c.id).endedAt?` · Fin: ${formatClock(todayVisitForClient(c.id).endedAt)} · Duración: ${formatMinutes(visitDurationMinutes(todayVisitForClient(c.id)))}`:''}</div>`:''}
      </div>
      <div class="location-panel">
        <div class="row-between">
          <div><div class="location-title">📍 Ubicación</div><div class="location-state ${hasClientLocation(c)?'saved':'missing'}">${hasClientLocation(c)?'🟢 Ubicación guardada':'⚪ Sin ubicación registrada'}</div></div>
        </div>
        <div class="btnrow">
          <button class="btn btn-outline btn-sm" onclick="saveClientLocation('${c.id}')">${hasClientLocation(c)?'Actualizar ubicación':'Guardar ubicación'}</button>
          ${hasClientLocation(c)?`<button class="btn btn-gold btn-sm" onclick="openClientMap('${c.id}')">🗺 Ir al cliente</button>`:''}
        </div>
      </div>
      <div class="total-strip" style="margin-top:10px;">
        <span>Saldo actual</span>
        <span class="mono ${bal>0.004?'owed':'clear'}" style="font-size:17px;">${bal>0.004?fmt(bal):'Al día'}</span>
      </div>
      <div class="btnrow">
        ${c.phone?`<a href="tel:${esc(c.phone)}" class="btn btn-outline btn-sm">${ICONS.phone} Llamar</a>`:''}
        <button class="btn btn-gold btn-sm" onclick="openNoteForm('${c.id}')">+ Nota de venta</button>
        <button class="btn btn-primary btn-sm" onclick="openPaymentForm('${c.id}')">Registrar pago</button>
        <button class="btn btn-outline btn-sm" onclick="openClientForm('${c.id}')">Editar</button>
        ${c.phone?`<button class="btn btn-outline btn-sm" onclick="sendStatementWhatsApp('${c.id}')">💬 Estado de cuenta</button>`:''}
        ${isAdmin()?`<button class="btn btn-danger btn-sm" onclick="confirmDeleteClient('${c.id}')">Eliminar</button>`:''}
      </div>
    </div>
    <div class="section-title">Historial</div>
    ${timelineHTML}
  `;
}
function openClientDetail(id){ state.clientDetailId = id; renderApp(); }
function confirmDeleteClient(id){
  if(!isAdmin()) return;
  const c = getClient(id);
  openModal('confirm', {
    title:'Eliminar cliente',
    body:`¿Seguro que quieres eliminar a "${esc(c.name)}"? También se cancelan sus notas y pagos, y la mercancía de sus notas regresa al inventario. Los registros quedan guardados en la nube como cancelados.`,
    onConfirm: () => { deleteClient(id); state.clientDetailId=null; closeModal(); renderApp(); }
  });
}

/* ---------------- MODALS ---------------- */
function openModal(type,payload){ state.modal = {type, payload}; renderModal(); }
function closeModal(){ state.modal = null; renderModal(); }
function renderModal(){
  invalidateMemo();
  const root = document.getElementById('modal-root');
  if(!state.modal){ root.innerHTML=''; return; }
  const {type} = state.modal;
  let html='';
  if(type==='clientForm') html = modalClientForm();
  if(type==='noteForm') html = modalNoteForm();
  if(type==='stockChoice') html = modalStockChoice();
  if(type==='consignmentSettle') html = modalConsignmentSettle();
  if(type==='cashCut') html = modalCashCut();
  if(type==='exportData') html = modalExportData();
  if(type==='paymentForm') html = modalPaymentForm();
  if(type==='noteDetail') html = modalNoteDetail();
  if(type==='confirm') html = modalConfirm();
  if(type==='catalogManage') html = modalCatalogManage();
  if(type==='salesStats') html = modalSalesStats();
  if(type==='inventoryEntry') html = modalInventoryEntry();
  if(type==='usersManage') html = modalUsersManage();
  if(type==='visitFinish') html = modalVisitFinish();
  if(type==='visitPrompt') html = modalVisitPrompt();
  root.innerHTML = `<div class="modal-overlay" onclick="closeModal()"><div class="modal-sheet" onclick="event.stopPropagation()">${html}</div></div>`;
}

/* --- Cliente form modal --- */
function openClientForm(id){ openModal('clientForm', {id: id||null, days: id ? (getClient(id).days||[]).slice() : []}); }
function toggleFormDay(d){
  const p = state.modal.payload;
  const i = p.days.indexOf(d);
  if(i>=0) p.days.splice(i,1); else p.days.push(d);
  renderModal();
}
function modalClientForm(){
  const p = state.modal.payload;
  const editing = p.id ? getClient(p.id) : null;
  const dayChips = DAY_LABELS.map((label,i)=>`<div class="chip ${p.days.includes(i)?'on':''}" onclick="toggleFormDay(${i})">${DAY_SHORT[i]}</div>`).join('');
  return `
    <div class="modal-title"><span>${editing?'Editar cliente':'Nuevo cliente'}</span><button onclick="closeModal()">✕</button></div>
    <label>Tipo de registro *</label>
    <select id="f-client-type">
      <option value="cliente" ${(editing?.clientType||'cliente')==='cliente'?'selected':''}>Cliente</option>
      <option value="punto_venta" ${(editing?.clientType||'cliente')==='punto_venta'?'selected':''}>Cliente punto de venta</option>
    </select>
    <div class="hint">Usa “Punto de venta” para tiendas, distribuidores o negocios que venden tus productos al público.</div>
    <label>Nombre *</label>
    <input type="text" id="f-name" value="${editing?esc(editing.name):''}" placeholder="Nombre del cliente / negocio">
    <label>Teléfono</label>
    <input type="tel" id="f-phone" value="${editing?esc(editing.phone||''):''}" placeholder="Ej. 33 1234 5678">
    <label>Dirección</label>
    <input type="text" id="f-address" value="${editing?esc(editing.address||''):''}" placeholder="Calle, número, colonia">
    <label>Zona</label>
    <input type="text" id="f-zone" value="${editing?esc(editing.zone||''):''}" placeholder="Ej. Centro, Zapopan Norte...">
    <label>Descuento permanente (%)</label>
    <input type="number" id="f-discount" min="0" max="100" step="any" value="${editing?(editing.discount||0):0}" placeholder="0">
    <div class="hint">Se aplicará automáticamente en cada nota de venta de este cliente. Déjalo en 0 si compra a precio de lista.</div>
    ${isAdmin()?`<label>Límite de crédito (MX$)</label>
    <input type="number" id="f-credit-limit" min="0" step="any" value="${editing?(Number(editing.creditLimit)||0):0}" placeholder="0">
    <div class="hint">Saldo máximo que puede deber. Déjalo en 0 para no tener límite.</div>`:''}
    ${isAdmin()?`<label>Vendedor asignado</label>
    <select id="f-assigned-to">
      <option value="">Sin asignar</option>
      ${sellers.filter(s=>s.role==='vendedor' && s.active!==false).map(s=>`<option value="${esc(s.uid)}" ${(editing?.assignedTo||'')===s.uid?'selected':''}>${esc(s.name||s.email)}</option>`).join('')}
    </select>
    <div class="hint">El vendedor solo verá los clientes que tenga asignados.</div>`:''}
    <label>Días de ruta</label>
    <div class="chiprow">${dayChips}</div>
    <div class="hint">Toca los días en que normalmente visitas a este cliente.</div>
    <div class="btnrow">
      <button class="btn btn-primary btn-block" onclick="submitClientForm()">Guardar cliente</button>
    </div>
  `;
}
function submitClientForm(){
  const p = state.modal.payload;
  const name = document.getElementById('f-name').value.trim();
  if(!name){ showToast('El nombre es obligatorio'); return; }
  const data = {
    name,
    clientType: document.getElementById('f-client-type')?.value || 'cliente',
    phone: document.getElementById('f-phone').value.trim(),
    address: document.getElementById('f-address').value.trim(),
    zone: document.getElementById('f-zone').value.trim(),
    discount: Math.min(100, Math.max(0, Number(document.getElementById('f-discount').value)||0)),
    creditLimit: isAdmin() ? Math.max(0, Number(document.getElementById('f-credit-limit')?.value)||0) : (Number(getClient(p.id)?.creditLimit)||0),
    days: p.days.slice(),
    assignedTo: isAdmin() ? (document.getElementById('f-assigned-to')?.value || '') : (p.id ? (getClient(p.id)?.assignedTo || currentUser.uid) : currentUser.uid),
  };
  addOrUpdateClient(data, p.id);
  closeModal(); renderApp();
}

/* --- Nota de venta form modal --- */
function blankItem(){ return { catalogId: activeCatalog().length===0 ? '__custom__' : '', desc:'', qty:1, price:0 }; }
function lastNoteForClient(clientId){
  return notes.filter(n=>n.clientId===clientId && (n.items||[]).length)
    .sort((a,b)=>((b.date||'')+(b.createdAt||'')).localeCompare((a.date||'')+(a.createdAt||'')))[0] || null;
}
// 5.4: copia los productos de la última nota del cliente, con precios actuales del catálogo.
function repeatLastOrder(){
  syncNoteItemsFromDOM();
  const p = state.modal.payload;
  const last = lastNoteForClient(p.clientId);
  if(!last){ showToast('Este cliente no tiene notas anteriores'); return; }
  p.items = (last.originalItems || last.items).map(it=>{
    const product = it.catalogId ? catalog.find(c=>c.id===it.catalogId && c.active!==false) : null;
    return product
      ? { catalogId:product.id, desc:product.name, qty:it.qty, price:product.price }
      : { catalogId:'__custom__', desc:it.desc||'Producto', qty:it.qty, price:it.price };
  });
  renderModal();
  showToast('Se copió el último pedido');
}
function openNoteForm(clientId){
  openModal('noteForm', {
    clientId: clientId || (visibleClients()[0] ? visibleClients()[0].id : ''),
    date: todayISO(),
    items: [blankItem()],
    paid: 0,
    notes: '',
    saleType: 'venta',
    extraDiscount: 0,
    status: 'pagada',      // pagada | pendiente | pedido
    payMethod: 'efectivo',
  });
}
const NOTE_STATUS_OPTIONS = {
  pagada:   { icon:'✅', title:'Entregada y pagada', help:'Se entregó el producto y se cobró completo.' },
  pendiente:{ icon:'🕒', title:'Entregada, pago pendiente', help:'Se entregó el producto; el saldo queda a cuenta del cliente.' },
  pedido:   { icon:'📦', title:'Pedido por entregar', help:'Falta entregar. No descuenta inventario ni genera adeudo.' },
};
const CONSIGNMENT_STATUS_OPTIONS = {
  pendiente:{ icon:'🤝', title:'Entregada en consignación', help:'Se dejó la mercancía; se cobra al liquidar lo vendido.' },
  pedido:   { icon:'📦', title:'Pedido por entregar', help:'Falta entregar. No descuenta inventario.' },
};
function setNoteStatus(status){
  syncNoteItemsFromDOM();
  state.modal.payload.status=status;
  if(status==='pagada') state.modal.payload.paid=0;
  renderModal();
}
function setNotePayMethod(method){
  syncNoteItemsFromDOM();
  state.modal.payload.payMethod=method;
  renderModal();
}
function onNoteClientChange(value){
  syncNoteItemsFromDOM();
  state.modal.payload.clientId = value;
  renderModal();
}
function syncNoteItemsFromDOM(){
  const p = state.modal.payload;
  p.items = p.items.map((it,i)=>({
    catalogId: it.catalogId,
    desc: it.catalogId==='__custom__' ? (document.getElementById('ni-desc-'+i)||{value:it.desc}).value : it.desc,
    qty: (document.getElementById('ni-qty-'+i)||{value:it.qty}).value,
    price: (document.getElementById('ni-price-'+i)||{value:it.price}).value,
  }));
  p.paid = (document.getElementById('n-paid')||{value:p.paid}).value;
  p.notes = (document.getElementById('n-notes')||{value:p.notes}).value;
  p.saleType = (document.getElementById('n-sale-type')||{value:p.saleType||'venta'}).value;
  p.clientId = (document.getElementById('n-client')||{value:p.clientId}).value;
  p.date = (document.getElementById('n-date')||{value:p.date}).value;
  p.extraDiscount = (document.getElementById('n-extra-discount')||{value:p.extraDiscount}).value;
  if(!p.status) p.status='pagada';
  if(!p.payMethod) p.payMethod='efectivo';
}
function addNoteItemRow(){ syncNoteItemsFromDOM(); state.modal.payload.items.push(blankItem()); renderModal(); }
function removeNoteItemRow(i){ syncNoteItemsFromDOM(); state.modal.payload.items.splice(i,1); if(state.modal.payload.items.length===0) state.modal.payload.items.push(blankItem()); renderModal(); }
function onItemProductSelect(i, value){
  syncNoteItemsFromDOM();
  const p = state.modal.payload;
  if(value==='__custom__'){
    p.items[i] = { catalogId:'__custom__', desc: p.items[i].desc||'', qty: p.items[i].qty||1, price: p.items[i].price||0 };
  } else {
    const prod = catalog.find(c=>c.id===value);
    if(prod){ p.items[i] = { catalogId: prod.id, desc: prod.name, qty: p.items[i].qty||1, price: prod.price }; }
    else { p.items[i] = { catalogId:'', desc:'', qty: p.items[i].qty||1, price: p.items[i].price||0 }; }
  }
  renderModal();
}
function modalNoteForm(){
  const p = state.modal.payload;
  if(clients.length===0){
    return `<div class="modal-title"><span>Nueva nota de venta</span><button onclick="closeModal()">✕</button></div>
      <div class="empty">Primero agrega un cliente para poder registrar una venta.</div>`;
  }
  const subtotal = p.items.reduce((s,it)=> s + (Number(it.qty)||0)*(Number(it.price)||0), 0);
  const selectedClient = getClient(p.clientId);
  const clientPct = selectedClient ? Number(selectedClient.discount)||0 : 0;
  const extraPct = Math.min(isAdmin()?100:SELLER_MAX_EXTRA_DISCOUNT, Number(p.extraDiscount)||0);
  const totalPct = Math.min(100, clientPct + extraPct);
  const discountAmount = subtotal * totalPct/100;
  const total = subtotal - discountAmount;
  const clientOptions = visibleClients().slice().sort((a,b)=>a.name.localeCompare(b.name))
    .map(c=>`<option value="${c.id}" ${p.clientId===c.id?'selected':''}>${esc(c.name)}${c.discount>0?` (-${c.discount}%)`:''}</option>`).join('');
  const sortedCatalog = activeCatalog().sort((a,b)=>a.name.localeCompare(b.name));
  const priceLocked = !isAdmin();
  const lastNote = selectedClient ? lastNoteForClient(selectedClient.id) : null;
  const creditLimit = Number(selectedClient?.creditLimit)||0;
  const currentBalance = selectedClient ? balanceFor(selectedClient.id) : 0;
  const itemRows = p.items.map((it,i)=>{
    const isCustom = it.catalogId==='__custom__';
    const catOptions = sortedCatalog.map(c=>`<option value="${c.id}" ${it.catalogId===c.id?'selected':''}>${esc(c.name)} — ${fmt(c.price)}</option>`).join('');
    const itemSubtotal = (Number(it.qty)||0)*(Number(it.price)||0);
    return `<div class="item-block">
      <div class="row-between" style="gap:6px;">
        <select style="flex:1;" onchange="onItemProductSelect(${i}, this.value)">
          <option value="" ${it.catalogId===''?'selected':''} disabled>Selecciona producto...</option>
          ${catOptions}
          <option value="__custom__" ${isCustom?'selected':''}>✏️ Escribir manualmente</option>
        </select>
        <button class="removebtn" onclick="removeNoteItemRow(${i})">✕</button>
      </div>
      ${isCustom ? `<input type="text" id="ni-desc-${i}" placeholder="Nombre del producto" value="${esc(it.desc)}" style="margin-top:6px;">` : ''}
      <div class="qtyprice">
        <div><label>Cantidad</label><input type="number" id="ni-qty-${i}" min="0" step="any" value="${it.qty}" oninput="livePreviewTotal()"></div>
        <div><label>Precio</label><input type="number" id="ni-price-${i}" min="0" step="any" value="${esc(it.price)}" oninput="livePreviewTotal()" ${priceLocked && !isCustom ? 'readonly title="Precio de catálogo"' : ''}></div>
      </div>
      <div class="subtotal" id="ni-subtotal-${i}">Subtotal: ${fmt(itemSubtotal)}</div>
    </div>`;
  }).join('');
  return `
    <div class="modal-title"><span>Nueva nota de venta</span><button onclick="closeModal()">✕</button></div>
    <label>Cliente *</label>
    <select id="n-client" onchange="onNoteClientChange(this.value)">${clientOptions}</select>
    ${clientPct>0 ? `<div class="hint">Este cliente tiene un descuento fijo de ${clientPct}% — se aplica automáticamente en todas sus compras.</div>` : ''}
    ${creditLimit>0 ? `<div class="hint" style="${currentBalance>=creditLimit?'color:var(--red);font-weight:700;':''}">Límite de crédito ${fmt(creditLimit)} · saldo actual ${fmt(currentBalance)}${currentBalance>=creditLimit?' · ya alcanzó su límite':''}</div>` : ''}
    ${lastNote ? `<button class="btn btn-outline btn-sm" style="margin-top:8px;" onclick="repeatLastOrder()">↻ Repetir último pedido (${fmtDate(lastNote.date)})</button>` : ''}
    <label>Fecha</label>
    <input type="date" id="n-date" value="${p.date}">
    <label>Tipo de operación *</label>
    <select id="n-sale-type" onchange="onSaleTypeChange(this.value)">
      <option value="venta" ${(p.saleType||'venta')==='venta'?'selected':''}>Venta normal</option>
      <option value="consignacion" ${(p.saleType||'venta')==='consignacion'?'selected':''}>Consignación</option>
    </select>
    <div class="hint">La consignación descuenta inventario al surtirse, pero no genera adeudo ni permite registrar pago hasta convertirla en venta.</div>
    <label>Productos</label>
    ${sortedCatalog.length===0 ? `<div class="hint" style="margin-bottom:6px;">Aún no tienes productos en tu catálogo. Puedes escribirlos manualmente aquí, o ir a "📦 Catálogo" para guardarlos con precio y no volver a escribirlos.</div>` : ''}
    ${itemRows}
    <button class="btn btn-outline btn-sm" onclick="addNoteItemRow()">${ICONS.plus} Agregar producto</button>
    <label>Descuento extra por única vez (%)</label>
    <input type="number" id="n-extra-discount" min="0" max="${isAdmin()?100:SELLER_MAX_EXTRA_DISCOUNT}" step="any" value="${esc(p.extraDiscount)}" placeholder="0" oninput="livePreviewTotal()">
    <div class="hint">Solo aplica a esta nota de venta — no cambia el descuento fijo del cliente.${isAdmin()?'':` Máximo ${SELLER_MAX_EXTRA_DISCOUNT}%.`}</div>
    <div class="total-strip"><span>Subtotal</span><span class="mono" id="n-subtotal-value">${fmt(subtotal)}</span></div>
    <div class="total-strip"><span>Descuento (<span id="n-discount-pct">${totalPct}</span>%)</span><span class="mono" id="n-discount-value">-${fmt(discountAmount)}</span></div>
    <div class="total-strip" id="n-total-strip"><span>Total de la nota</span><span class="mono" style="font-size:17px;" id="n-total-value">${fmt(total)}</span></div>
    ${noteStatusSection(p, total)}
    <label>Notas (opcional)</label>
    <textarea id="n-notes" placeholder="Comentarios sobre la venta...">${esc(p.notes)}</textarea>
    <div class="btnrow">
      <button class="btn btn-primary btn-block" onclick="submitNoteForm()">${noteSaveLabel(p)}</button>
    </div>
  `;
}
function noteSaveLabel(p){
  const consignment=(p.saleType||'venta')==='consignacion';
  if(p.status==='pedido') return '📦 Guardar pedido';
  if(consignment) return '🤝 Guardar consignación';
  if(p.status==='pagada') return '✅ Guardar nota pagada';
  return '🕒 Guardar nota con saldo pendiente';
}
function noteStatusSection(p, total){
  const consignment=(p.saleType||'venta')==='consignacion';
  const options=consignment?CONSIGNMENT_STATUS_OPTIONS:NOTE_STATUS_OPTIONS;
  if(!options[p.status]) p.status = consignment ? 'pendiente' : 'pagada';
  const cards=Object.entries(options).map(([key,o])=>`
    <button type="button" class="status-option ${p.status===key?'on':''}" onclick="setNoteStatus('${key}')">
      <span class="status-icon">${o.icon}</span>
      <span class="status-text"><strong>${o.title}</strong><small>${o.help}</small></span>
      <span class="status-radio"></span>
    </button>`).join('');
  const showMethod=!consignment;
  const methodChips=showMethod?`<label>${p.status==='pagada'?'¿Cómo pagó?':'Método del abono (si dejó algo)'}</label>
    <div class="chiprow">${Object.entries({efectivo:'💵 Efectivo',transferencia:'🏦 Transferencia',tarjeta:'💳 Tarjeta'}).map(([k,v])=>`<div class="chip ${p.payMethod===k?'on':''}" onclick="setNotePayMethod('${k}')">${v}</div>`).join('')}</div>`:'';
  const partial=!consignment && (p.status==='pendiente' || p.status==='pedido')?`<label>💵 Abono recibido (opcional)</label>
    <input type="number" id="n-paid" min="0" step="any" value="${esc(p.paid||'')}" placeholder="0.00" oninput="livePreviewTotal()">
    <div class="hint" id="n-abono-preview">${p.status==='pedido'?'El abono queda como anticipo del pedido. El restante se cobra al entregar.':'Lo que no pague queda como saldo del cliente.'} Después puedes registrar más abonos desde la nota.</div>`:'';
  const paidNote=!consignment && p.status==='pagada'?`<div class="hint">Se registrará como pagado el total de la nota.</div>`:'';
  return `<label>¿Cómo queda esta nota? *</label>
    <div class="status-options">${cards}</div>
    ${partial}${methodChips}${paidNote}`;
}
function onSaleTypeChange(value){
  syncNoteItemsFromDOM();
  const wasConsignment=state.modal.payload.saleType==='consignacion';
  state.modal.payload.saleType=value;
  if(value==='consignacion'){ state.modal.payload.paid=0; if(state.modal.payload.status==='pagada') state.modal.payload.status='pendiente'; }
  else if(wasConsignment && state.modal.payload.status==='pendiente') state.modal.payload.status='pagada';
  renderModal();
}
function livePreviewTotal(){
  const p = state.modal.payload;
  let subtotal = 0;
  p.items.forEach((it,i)=>{
    const qtyEl = document.getElementById('ni-qty-'+i);
    const priceEl = document.getElementById('ni-price-'+i);
    const qty = qtyEl ? Number(qtyEl.value)||0 : Number(it.qty)||0;
    const price = priceEl ? Number(priceEl.value)||0 : Number(it.price)||0;
    const itemSubtotal = qty*price;
    subtotal += itemSubtotal;
    const subEl = document.getElementById('ni-subtotal-'+i);
    if(subEl) subEl.textContent = 'Subtotal: ' + fmt(itemSubtotal);
  });
  const clientSelect = document.getElementById('n-client');
  const client = getClient(clientSelect ? clientSelect.value : p.clientId);
  const clientPct = client ? Number(client.discount)||0 : 0;
  const extraEl = document.getElementById('n-extra-discount');
  const extraPct = Math.min(isAdmin()?100:SELLER_MAX_EXTRA_DISCOUNT, extraEl ? Number(extraEl.value)||0 : 0);
  const totalPct = Math.min(100, clientPct + extraPct);
  const discountAmount = subtotal * totalPct/100;
  const total = subtotal - discountAmount;
  const subtotalEl = document.getElementById('n-subtotal-value');
  if(subtotalEl) subtotalEl.textContent = fmt(subtotal);
  const discountPctEl = document.getElementById('n-discount-pct');
  if(discountPctEl) discountPctEl.textContent = totalPct;
  const discountValEl = document.getElementById('n-discount-value');
  if(discountValEl) discountValEl.textContent = '-' + fmt(discountAmount);
  const totalEl = document.getElementById('n-total-value');
  if(totalEl) totalEl.textContent = fmt(total);
  const paidEl = document.getElementById('n-paid');
  const previewEl = document.getElementById('n-abono-preview');
  if(paidEl && previewEl){
    const abono = Number(paidEl.value)||0;
    const rest = Math.round((total-abono)*100)/100;
    if(abono>0){
      previewEl.textContent = rest< -0.004 ? `El abono no puede ser mayor al total (${fmt(total)})` : `Restante después del abono: ${fmt(Math.max(0,rest))}`;
      previewEl.style.color = rest< -0.004 ? 'var(--red)' : '';
    }
  }
}
function submitNoteForm(){
  syncNoteItemsFromDOM();
  const p = state.modal.payload;
  if(!p.clientId){ showToast('Selecciona un cliente'); return; }
  const admin = isAdmin();
  const items = p.items
    .map(it=>{
      const catalogId = (it.catalogId && it.catalogId!=='__custom__') ? it.catalogId : null;
      const product = catalogId ? catalog.find(c=>c.id===catalogId) : null;
      return {
        desc: (it.desc||'').trim() || 'Producto',
        qty: Number(it.qty)||0,
        // El vendedor no puede cambiar el precio de un producto del catálogo.
        price: (!admin && product) ? (Number(product.price)||0) : (Number(it.price)||0),
        catalogId,
      };
    })
    .filter(it => it.qty>0 || it.price>0);
  if(items.length===0){ showToast('Agrega al menos un producto'); return; }
  const client = getClient(p.clientId);
  const maxExtra = admin ? 100 : SELLER_MAX_EXTRA_DISCOUNT;
  const rawExtra = Number(p.extraDiscount)||0;
  if(rawExtra>maxExtra){ showToast(`El descuento extra máximo es ${maxExtra}%`); return; }
  const draft = {
    clientId: p.clientId,
    date: p.date || todayISO(),
    items,
    saleType: p.saleType==='consignacion' ? 'consignacion' : 'venta',
    status: p.status || 'pagada',
    paidMethod: p.payMethod || 'efectivo',
    paid: (p.status==='pendiente' || p.status==='pedido') ? Math.round(Math.max(0, Number(p.paid)||0)*100)/100 : 0,
    notes: (p.notes||'').trim(),
    clientDiscountPct: client ? Number(client.discount)||0 : 0,
    extraDiscountPct: Math.min(maxExtra, Math.max(0, rawExtra)),
  };
  const total = noteTotalFor(draft.items, draft.clientDiscountPct, draft.extraDiscountPct);
  if(draft.saleType==='consignacion') draft.paid = 0;
  else if(draft.status==='pagada') draft.paid = total;
  if(draft.saleType==='venta' && draft.paid>total+0.004){
    showToast(`El abono (${fmt(draft.paid)}) no puede ser mayor al total (${fmt(total)})`);
    return;
  }
  if(draft.status==='pedido'){ runOnce(()=>saveNoteDraft(draft, 'order')); return; }
  const shortages = getStockShortages(items);
  if(shortages.length){
    // 3.5: el vendedor decide si vende lo disponible o deja todo como pedido.
    state.pendingNoteDraft = { draft, formPayload: JSON.parse(JSON.stringify(p)) };
    openModal('stockChoice', { shortages: shortages.map(s=>({name:s.product.name, requested:s.requested, available:s.available})) });
    return;
  }
  runOnce(()=>saveNoteDraft(draft, 'normal'));
}
function noteTotalFor(items, clientPct, extraPct){
  const subtotal = items.reduce((s,it)=>s+(Number(it.qty)||0)*(Number(it.price)||0),0);
  const pct = Math.min(100,(Number(clientPct)||0)+(Number(extraPct)||0));
  return Math.round((subtotal - subtotal*pct/100)*100)/100;
}
function modalStockChoice(){
  const p = state.modal.payload;
  const rows = p.shortages.map(s=>`<div class="row-between" style="padding:6px 0;border-bottom:1px dashed var(--paper-line);font-size:13.5px;"><span>${esc(s.name)}</span><span class="mono">hay ${s.available} de ${s.requested}</span></div>`).join('');
  return `<div class="modal-title"><span>Falta inventario</span><button onclick="backToNoteForm()">✕</button></div>
    <div class="hint">No hay existencias suficientes de:</div>
    <div style="margin:8px 0 12px;">${rows}</div>
    <div class="btnrow" style="flex-direction:column;gap:8px;">
      <button class="btn btn-primary btn-block" onclick="finishStockChoice('split')">Vender lo disponible y dejar el resto como pedido</button>
      <button class="btn btn-gold btn-block" onclick="finishStockChoice('order')">Guardar todo como pedido</button>
      <button class="btn btn-outline btn-block" onclick="backToNoteForm()">Volver a la nota</button>
    </div>`;
}
function backToNoteForm(){
  const pending = state.pendingNoteDraft;
  state.pendingNoteDraft = null;
  if(pending) openModal('noteForm', pending.formPayload); else closeModal();
}
function finishStockChoice(mode){
  const pending = state.pendingNoteDraft;
  if(!pending) return;
  state.pendingNoteDraft = null;
  runOnce(()=>saveNoteDraft(pending.draft, mode));
}
function saveNoteDraft(draftIn, mode){
  const {status, ...draftBase} = draftIn;
  const draft = {...draftBase, status};
  if(draftBase.saleType==='consignacion' || !(Number(draftBase.paid)>0 || status==='pagada')) delete draftBase.paidMethod;
  const client = getClient(draft.clientId);
  let delivered = null, order = null, orderAbono = 0;
  if(mode==='order'){
    order = addNote({ ...draftBase, paid:0, fulfillmentStatus:'pedido', inventoryApplied:false, consignmentStatus: draft.saleType==='consignacion' ? 'activa' : null });
    orderAbono = draft.saleType==='consignacion' ? 0 : (Number(draft.paid)||0);
  }else{
    let deliverItems = draft.items, orderItems = [];
    if(mode==='split'){
      deliverItems = []; orderItems = [];
      const remaining = new Map(catalog.map(prod=>[prod.id, productStock(prod)]));
      draft.items.forEach(it=>{
        if(!it.catalogId || !remaining.has(it.catalogId)){ deliverItems.push(it); return; }
        const available = remaining.get(it.catalogId);
        const give = Math.min(it.qty, available);
        remaining.set(it.catalogId, available-give);
        if(give>0) deliverItems.push({...it, qty:give});
        if(it.qty-give>0) orderItems.push({...it, qty:it.qty-give});
      });
    }
    if(deliverItems.length){
      const total = noteTotalFor(deliverItems, draft.clientDiscountPct, draft.extraDiscountPct);
      delivered = addNote({ ...draftBase, items:deliverItems,
        paid: draft.saleType==='consignacion' ? 0 : (draft.status==='pagada' ? total : Math.min(draft.paid, total)),
        fulfillmentStatus:'entregada', inventoryApplied:true,
        consignmentStatus: draft.saleType==='consignacion' ? 'activa' : null });
      applyInventorySale(deliverItems, delivered.id, delivered.date);
    }
    if(orderItems.length && draft.saleType==='venta' && draft.status!=='pagada'){
      // Lo que se abonó de más sobre lo entregado queda como anticipo del pedido.
      orderAbono = Math.round(Math.max(0, (Number(draft.paid)||0) - (delivered ? (Number(delivered.paid)||0) : 0))*100)/100;
    }
    if(orderItems.length){
      order = addNote({ ...draftBase, items:orderItems, paid:0, fulfillmentStatus:'pedido', inventoryApplied:false,
        notes: [draft.notes, delivered?`Resto de la nota ${noteFolio(delivered)}`:''].filter(Boolean).join(' · '),
        consignmentStatus: draft.saleType==='consignacion' ? 'activa' : null });
    }
  }
  if(order && orderAbono>0.004){
    const orderTotal = Number(order.total)||noteTotalFor(order.items, draft.clientDiscountPct, draft.extraDiscountPct);
    addPayment({ clientId: order.clientId, noteId: order.id, noteFolio: noteFolio(order), amount: Math.min(orderAbono, orderTotal), method: draftIn.paidMethod || 'efectivo', date: order.date || todayISO(), notes: '' });
  }
  closeModal(); renderApp();
  const limit = Number(client?.creditLimit)||0;
  const overLimit = draft.saleType==='venta' && limit>0 && balanceFor(draft.clientId)>limit+0.004;
  let msg;
  if(delivered && order) msg = `Venta ${noteFolio(delivered)} guardada y pedido ${noteFolio(order)} por lo que faltó`;
  else if(order) msg = draft.status==='pedido' ? (orderAbono>0.004 ? `Pedido ${noteFolio(order)} guardado con abono de ${fmt(orderAbono)}` : `Pedido ${noteFolio(order)} guardado; se cobra al entregarlo`) : (draft.saleType==='consignacion' ? 'Pedido en consignación guardado; falta inventario' : 'Pedido guardado sin cobrar; falta inventario');
  else if(draft.saleType==='consignacion') msg = 'Consignación guardada sin generar adeudo';
  else if(delivered && delivered.paid>=delivered.total-0.004) msg = `Nota ${noteFolio(delivered)} guardada como pagada`;
  else msg = `Nota ${noteFolio(delivered)} guardada con saldo pendiente`;
  if(overLimit) msg += ` · Atención: el cliente rebasó su límite de crédito (${fmt(limit)})`;
  showToast(msg);
}

/* --- Nota detail modal --- */
function openNoteDetail(id){ openModal('noteDetail', {id}); setTimeout(()=>prepareNoteTicketImage(id), 50); }
function modalNoteDetail(){
  const n = notes.find(x=>x.id===state.modal.payload.id);
  if(!n){ return `<div class="empty">Esta nota ya no existe.</div>`; }
  const c = getClient(n.clientId);
  const info = computeEffectiveNoteStatuses().get(n.id) || { allocated:0, saldo: Math.max(0, Math.round((n.total-(n.paid||0))*100)/100), status:'pendiente' };
  const subtotal = n.subtotal!=null ? n.subtotal : n.total;
  const clientPct = n.clientDiscountPct||0;
  const extraPct = n.extraDiscountPct||0;
  const totalPct = Math.min(100, clientPct+extraPct);
  const itemsHTML = n.items.map(it=>`
    <div class="row-between" style="padding:6px 0;border-bottom:1px dashed var(--paper-line);font-size:13.5px;">
      <span>${esc(it.desc)} <span class="meta">x${it.qty}</span></span>
      <span class="mono">${fmt(it.qty*it.price)}</span>
    </div>`).join('');
  const discountLine = totalPct>0 ? `
    <div class="total-strip"><span>Subtotal</span><span class="mono">${fmt(subtotal)}</span></div>
    <div class="total-strip"><span>Descuento (${clientPct>0?`fijo ${clientPct}%`:''}${clientPct>0&&extraPct>0?' + ':''}${extraPct>0?`única vez ${extraPct}%`:''})</span><span class="mono">-${fmt(n.discountAmount||0)}</span></div>
  ` : '';
  const isOrder = n.fulfillmentStatus==='pedido';
  const isConsignment = isConsignmentNote(n);
  const statusLabel = isOrder ? (isConsignment?'Pedido en consignación por entregar':'📦 Pedido por entregar') : (isConsignment ? 'Consignación activa' : (info.status==='pagada' ? '✅ Entregada y pagada' : info.status==='parcial' ? '🕒 Entregada, pago parcial' : '🕒 Entregada, pago pendiente'));
  const statusColor = (isOrder || isConsignment) ? 'var(--gold-dark)' : (info.status==='pagada' ? 'var(--green)' : info.status==='pendiente' ? 'var(--red)' : 'var(--blue)');
  return `
    <div class="modal-title"><span>${isConsignment?'Consignación':'Nota de venta'}</span><button onclick="closeModal()">✕</button></div>
    <div class="meta">${esc(c?c.name:'(cliente eliminado)')} · ${fmtDate(n.date)}</div>
    <div class="hint" style="margin-top:4px;">Folio: <strong class="mono">${esc(noteFolio(n))}</strong></div>
    <div class="hint" style="margin-top:4px;">Inventario: <strong style="color:${noteInventoryApplied(n)?'var(--green)':'var(--gold-dark)'};">${noteInventoryApplied(n)?'Descontado':'Pendiente de aplicar'}</strong></div>
    <div style="margin-top:10px;">${itemsHTML}</div>
    ${discountLine}
    <div class="total-strip"><span>Total</span><span class="mono">${fmt(n.total)}</span></div>
    <div class="total-strip"><span>${isConsignment?'Cobrado':'Pagado en la venta'}</span><span class="mono">${fmt(n.paid||0)}${(Number(n.paid)||0)>0&&PAY_METHOD_LABELS[n.paidMethod]?` · ${PAY_METHOD_LABELS[n.paidMethod]}`:''}</span></div>
    ${isOrder?`<div class="hint" style="background:#F8E8C7;padding:10px;border-radius:8px;margin-top:10px;">Este registro es un pedido. No genera adeudo hasta que haya inventario y se marque como surtido, pero puedes registrar anticipos.</div>`:''}
    ${isConsignment&&!isOrder?`<div class="hint" style="background:#F8E8C7;padding:10px;border-radius:8px;margin-top:10px;">La mercancía está en consignación. No genera adeudo hasta convertirla en venta.</div>`:''}
    ${noteAbonosDetailHTML(info, n.id)}
    <div class="total-strip"><span>Estado</span><span class="mono" style="color:${statusColor};">${statusLabel}</span></div>
    <div class="total-strip"><span>${isConsignment?'Saldo exigible':'Restante de esta nota'}</span><span class="mono ${(!isConsignment&&info.saldo>0.004)?'owed':'clear'}">${isConsignment?'No genera adeudo':(info.saldo>0.004?fmt(info.saldo):'Cubierto')}</span></div>
    ${n.notes?`<div class="hint" style="margin-top:8px;">${esc(n.notes)}</div>`:''}
    <div class="btnrow">
      ${isOrder?`<button class="btn btn-gold btn-block" onclick="fulfillOrder('${n.id}')">Surtir pedido</button>`:''}
      ${canAddNoteAbono(n, info)?`<button class="btn btn-gold btn-block" onclick="openNoteAbonoForm('${n.id}')">💵 Registrar abono a esta nota</button>`:''}
      ${isConsignment&&!isOrder?`<button class="btn btn-primary btn-block" onclick="openConsignmentSettle('${n.id}')">Liquidar consignación (vendido / devuelto)</button>`:''}
      <button class="btn btn-primary btn-block" onclick="shareNoteTicket('${n.id}')">📲 Enviar ticket por WhatsApp</button>
      ${c?.phone?`<button class="btn btn-outline btn-block" onclick="sendNoteWhatsApp('${n.id}')">💬 Enviar solo texto</button>`:''}
      <button class="btn btn-outline btn-block" onclick="printNoteTicket('${n.id}','58')">🖨 Ticket 58 mm</button>
      <button class="btn btn-outline btn-block" onclick="printNoteTicket('${n.id}','80')">🖨 Ticket 80 mm / PDF</button>
      ${isAdmin()?`<button class="btn btn-danger btn-block" onclick="confirmDeleteNote('${n.id}')">Cancelar nota</button>`:''}
    </div>
  `;
}
const PAY_METHOD_LABELS = { efectivo:'Efectivo', transferencia:'Transferencia', tarjeta:'Tarjeta' };
function canAddNoteAbono(note, info){
  return !!note && !isConsignmentNote(note) && (info?.saldo||0)>0.004;
}
function noteAbonoLabel(a){
  return `Abono ${fmtDate(a.date)}${PAY_METHOD_LABELS[a.method]?` · ${PAY_METHOD_LABELS[a.method]}`:''}`;
}
function noteAbonosDetailHTML(info, noteId){
  const abonos = info?.abonos || [];
  if(!abonos.length) return '';
  return `
    <div style="margin-top:10px;font-weight:700;font-size:13.5px;">Abonos a esta nota</div>
    ${abonos.map(a=>`<div class="row-between" style="padding:5px 0;border-bottom:1px dashed var(--paper-line);font-size:13.5px;">
      <span>${esc(noteAbonoLabel(a))}${a.direct?'':' <span class="meta">(abono a cuenta)</span>'}</span>
      <span class="mono" style="color:var(--green);">-${fmt(a.amount)}${isAdmin()?` <button class="btn btn-outline btn-sm" style="padding:2px 8px;margin-left:6px;color:var(--red);" title="Borrar abono" onclick="confirmDeletePayment('${a.paymentId}','${noteId}')">🗑</button>`:''}</span>
    </div>`).join('')}
    <div class="total-strip"><span>Total abonado</span><span class="mono">${fmt(info.allocated)}</span></div>`;
}
function noteTicketInfo(note){
  const client=getClient(note.clientId);
  const info=computeEffectiveNoteStatuses().get(note.id) || {
    saldo:Math.max(0,(Number(note.total)||0)-(Number(note.paid)||0)),
    status:'pendiente'
  };
  const isOrder=note.fulfillmentStatus==='pedido';
  const isConsignment=isConsignmentNote(note);
  const operationTitle=isOrder
    ? (isConsignment?'PEDIDO EN CONSIGNACIÓN':'PEDIDO')
    : (isConsignment?'CONSIGNACIÓN':'NOTA DE VENTA');
  const statusText=isOrder
    ? 'PEDIDO · PENDIENTE DE ENTREGAR'
    : (isConsignment?'MERCANCÍA EN CONSIGNACIÓN':(info.saldo>0.004?`ENTREGADA · SALDO PENDIENTE ${fmt(info.saldo)}`:'ENTREGADA Y PAGADA'));
  const statusKind=isOrder?'pedido':(isConsignment?'consignacion':(info.saldo>0.004?'pendiente':'pagada'));
  const seller=note.createdByName || sellerName(note.sellerId) || currentProfile?.name || currentUser?.email || 'Sin especificar';
  const methodLabel=(Number(note.paid)||0)>0 ? (PAY_METHOD_LABELS[note.paidMethod]||'') : '';
  return {client, info, isOrder, isConsignment, operationTitle, statusText, statusKind, seller, methodLabel};
}

/* --- Ticket como imagen (para mandarlo por WhatsApp) --- */
const ticketImageCache = new Map();
let ticketLogoPromise = null;
function loadTicketLogo(){
  if(!ticketLogoPromise){
    ticketLogoPromise = new Promise(resolve=>{
      const img = new Image();
      img.onload = ()=>resolve(img);
      img.onerror = ()=>resolve(null);
      img.src = new URL('assets/img/logo-ticket.png', window.location.href).href;
      setTimeout(()=>resolve(null), 4000);
    });
  }
  return ticketLogoPromise;
}
function ticketCacheKey(note){
  const info = computeEffectiveNoteStatuses().get(note.id);
  return JSON.stringify([note.id, note.total, note.paid, note.paidMethod, note.fulfillmentStatus, note.notes, info?.saldo, (note.items||[]).length, (info?.abonos||[]).map(a=>[a.paymentId,a.amount])]);
}
function drawNoteTicket(note, logo){
  const t = noteTicketInfo(note);
  const W = 400, PAD = 22, SCALE = 3, MAXH = 6000;
  const canvas = document.createElement('canvas');
  canvas.width = W*SCALE; canvas.height = MAXH*SCALE;
  const ctx = canvas.getContext('2d');
  ctx.scale(SCALE, SCALE);
  ctx.fillStyle = '#fff'; ctx.fillRect(0,0,W,MAXH);
  ctx.fillStyle = '#000'; ctx.textBaseline = 'alphabetic';
  const FONT = 'Arial, Helvetica, sans-serif';
  const font = (size, weight='400') => { ctx.font = `${weight} ${size}px ${FONT}`; };
  const wrap = (text, maxW) => {
    const out = [];
    String(text||'').split(/\n/).forEach(par=>{
      let line = '';
      par.split(/\s+/).filter(Boolean).forEach(word=>{
        const test = line ? line+' '+word : word;
        if(ctx.measureText(test).width<=maxW || !line){ line = test; }
        else { out.push(line); line = word; }
        while(ctx.measureText(line).width>maxW && line.length>1){
          let k = line.length-1; while(k>1 && ctx.measureText(line.slice(0,k)).width>maxW) k--;
          out.push(line.slice(0,k)); line = line.slice(k);
        }
      });
      out.push(line);
    });
    return out;
  };
  let y = PAD;
  const center = (text, size, weight, gap=4, spacing=0) => {
    font(size, weight);
    wrap(text, W-PAD*2).forEach(line=>{
      y += size;
      if(spacing && 'letterSpacing' in ctx){ ctx.letterSpacing = spacing+'px'; }
      ctx.textAlign = 'center'; ctx.fillText(line, W/2, y);
      if('letterSpacing' in ctx) ctx.letterSpacing = '0px';
      y += gap;
    });
  };
  const rule = (style='dashed', width=1, gapTop=9, gapBottom=9) => {
    y += gapTop;
    ctx.save(); ctx.strokeStyle = '#000'; ctx.lineWidth = width;
    ctx.setLineDash(style==='dashed'?[5,4]:style==='dotted'?[1.5,2.5]:[]);
    ctx.beginPath(); ctx.moveTo(PAD, y); ctx.lineTo(W-PAD, y); ctx.stroke(); ctx.restore();
    y += gapBottom;
  };
  const row = (left, right, size=14, weight='400', rightWeight='700') => {
    font(size, weight); ctx.textAlign='left'; y += size; ctx.fillText(left, PAD, y);
    font(size, rightWeight); ctx.textAlign='right'; ctx.fillText(right, W-PAD, y); y += 6;
  };
  const info = (label, value) => {
    font(14,'700'); ctx.textAlign='left';
    const lw = ctx.measureText(label).width + 8;
    font(14,'400');
    const lines = wrap(value, W-PAD*2-lw);
    lines.forEach((line, i)=>{
      y += 14;
      if(i===0){ font(14,'700'); ctx.fillText(label, PAD, y); font(14,'400'); }
      ctx.fillText(line, PAD+lw, y); y += 4;
    });
    y += 2;
  };

  // Encabezado
  if(logo && logo.naturalWidth){
    const lw = 250, lh = lw*logo.naturalHeight/logo.naturalWidth;
    ctx.drawImage(logo, (W-lw)/2, y, lw, lh); y += lh + 8;
  }else{
    center('SalsaMix', 30, '900', 6);
  }
  center(t.operationTitle, 21, '900', 4, 2);
  center(noteFolio(note), 16, '800', 2);
  center(formatTicketDate(note), 13, '400', 0);
  rule();
  info('Cliente:', t.client?.name || 'Cliente eliminado');
  if(t.client?.ownerName) info('Encargado:', t.client.ownerName);
  info('Vendedor:', t.seller);
  rule('dashed',1,5,9);

  // Productos
  const QTY_W = 34, AMT_W = 92, DESC_X = PAD+QTY_W+4, DESC_W = W-PAD*2-QTY_W-AMT_W-8;
  font(11,'700'); y += 11;
  ctx.textAlign='left'; ctx.fillText('CANT.', PAD, y); ctx.fillText('PRODUCTO', DESC_X, y);
  ctx.textAlign='right'; ctx.fillText('IMPORTE', W-PAD, y);
  rule('solid',1,5,2);
  (note.items||[]).forEach((item, idx, arr)=>{
    const qty = Number(item.qty)||0, price = Number(item.price)||0;
    const top = y + 6;
    font(14,'800'); ctx.textAlign='center'; ctx.fillText(String(qty), PAD+QTY_W/2, top+14);
    font(14,'800'); ctx.textAlign='right'; ctx.fillText(fmt(qty*price), W-PAD, top+14);
    font(14,'400'); ctx.textAlign='left';
    let yy = top;
    wrap(item.desc||'Producto', DESC_W).forEach(line=>{ yy += 14; ctx.fillText(line, DESC_X, yy); yy += 3; });
    font(11.5,'400'); ctx.fillStyle='#333'; yy += 11.5; ctx.fillText(`${fmt(price)} c/u`, DESC_X, yy); ctx.fillStyle='#000';
    y = yy;
    if(idx<arr.length-1) rule('dotted',1,7,0); else y += 4;
  });
  rule('dashed',1,6,8);

  // Totales
  row('Subtotal', fmt(note.subtotal!=null?note.subtotal:note.total));
  if((Number(note.discountAmount)||0)>0) row('Descuento', '-'+fmt(note.discountAmount));
  rule('solid',2,4,4);
  row('TOTAL', fmt(note.total), 22, '900', '900');
  row('Pago inicial', fmt(note.paid||0));
  if(t.methodLabel) row('Forma de pago', t.methodLabel);
  const abonos = !t.isConsignment ? (t.info.abonos||[]) : [];
  if(abonos.length){
    rule('dashed',1,4,4);
    font(12,'700'); ctx.textAlign='left'; y += 12; ctx.fillText('ABONOS', PAD, y); y += 4;
    abonos.forEach(a=>row(noteAbonoLabel(a), '-'+fmt(a.amount), 13, '400', '700'));
    row('Total abonado', fmt(t.info.allocated||0));
    rule('solid',2,4,4);
    row('RESTANTE', fmt(t.info.saldo||0), 20, '900', '900');
  }else if(!t.isConsignment && !t.isOrder) row('Saldo', fmt(t.info.saldo||0));

  // Estado
  y += 10;
  const tint = { pagada:'#E3F2E7', pendiente:'#FBE6E1', pedido:'#FCEFD6', consignacion:'#FCEFD6' }[t.statusKind] || '#fff';
  font(15,'900');
  const statusLines = wrap(t.statusText, W-PAD*2-20);
  const boxH = statusLines.length*19 + 16;
  ctx.fillStyle = tint; ctx.fillRect(PAD, y, W-PAD*2, boxH);
  ctx.strokeStyle='#000'; ctx.lineWidth=2; ctx.setLineDash([]); ctx.strokeRect(PAD+1, y+1, W-PAD*2-2, boxH-2);
  ctx.fillStyle='#000'; ctx.textAlign='center';
  statusLines.forEach((line,i)=>ctx.fillText(line, W/2, y+8+15+i*19));
  y += boxH + 4;
  if(t.isConsignment && !t.isOrder){ center('Mercancía entregada en consignación.', 12, '400', 2); center('No genera adeudo hasta convertirse en venta.', 12, '400', 2); }
  if(t.isOrder){ center('Pedido por entregar.', 12, '400', 2); center(abonos.length?'El restante se cobra al momento de la entrega.':'Se cobra al momento de la entrega.', 12, '400', 2); }
  if(note.notes){
    rule();
    font(14,'700'); ctx.textAlign='left'; y += 14; ctx.fillText('Observaciones:', PAD, y); y += 4;
    font(13,'400'); wrap(note.notes, W-PAD*2).forEach(line=>{ y += 13; ctx.fillText(line, PAD, y); y += 4; });
  }
  rule();
  center('Gracias por su preferencia', 14, '700', 2);
  center('SalsaMix', 13, '400', 0);
  y += PAD;

  const out = document.createElement('canvas');
  out.width = W*SCALE; out.height = Math.ceil(y*SCALE);
  out.getContext('2d').drawImage(canvas, 0, 0);
  return out;
}
function canvasToBlob(canvas){
  return new Promise((resolve, reject)=>{
    try{ canvas.toBlob(b=>b?resolve(b):reject(new Error('No se pudo crear la imagen')), 'image/png'); }
    catch(err){ reject(err); }
  });
}
async function noteTicketFile(note){
  const key = ticketCacheKey(note);
  const cached = ticketImageCache.get(note.id);
  if(cached && cached.key===key) return cached.file;
  const logo = await loadTicketLogo();
  let blob;
  try{ blob = await canvasToBlob(drawNoteTicket(note, logo)); }
  catch(err){ blob = await canvasToBlob(drawNoteTicket(note, null)); }
  const name = `Ticket-${String(noteFolio(note)).replace(/[^\w-]+/g,'_')}.png`;
  const file = new File([blob], name, { type:'image/png' });
  ticketImageCache.set(note.id, { key, file });
  return file;
}
function prepareNoteTicketImage(id){
  const note = notes.find(n=>n.id===id);
  if(note) noteTicketFile(note).catch(()=>{});
}
function noteShareText(note){
  const t = noteTicketInfo(note);
  return `SalsaMix · ${t.operationTitle==='NOTA DE VENTA'?'Nota de venta':t.operationTitle.charAt(0)+t.operationTitle.slice(1).toLowerCase()} ${noteFolio(note)} · Total ${fmt(note.total)}`;
}
async function shareNoteTicket(id){
  const note = notes.find(n=>n.id===id);
  if(!note){ showToast('No se encontró la nota'); return; }
  let file;
  try{ file = await noteTicketFile(note); }
  catch(err){ console.error(err); showToast('No se pudo crear la imagen del ticket. Se enviará como texto.'); sendNoteWhatsApp(id); return; }
  const text = noteShareText(note);
  if(navigator.canShare && navigator.share && navigator.canShare({ files:[file] })){
    try{
      await navigator.share({ files:[file], title:noteFolio(note), text });
      return;
    }catch(err){
      if(err && err.name==='AbortError') return;
      if(err && err.name==='NotAllowedError'){ showToast('La imagen ya está lista. Toca el botón otra vez.'); return; }
      console.warn('share failed', err);
    }
  }
  // Computadora o navegador sin compartir archivos: copiar + descargar y abrir el chat.
  let copied = false;
  try{
    if(navigator.clipboard && window.ClipboardItem){
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': file })]);
      copied = true;
    }
  }catch(err){ copied = false; }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a'); a.href = url; a.download = file.name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(()=>URL.revokeObjectURL(url), 30000);
  const client = getClient(note.clientId);
  if(client?.phone && whatsappNumber(client.phone).length>=10) openWhatsApp(client.phone, text);
  showToast(copied ? 'Ticket copiado y descargado: en el chat de WhatsApp pégalo (Ctrl+V / Cmd+V).' : 'Ticket descargado: adjúntalo en el chat de WhatsApp.');
}
function printNoteTicket(id,width='80'){
  const note=notes.find(n=>n.id===id);
  if(!note){ showToast('No se encontró la nota'); return; }

  const ticketLogoData = new URL('assets/img/logo-ticket.png', window.location.href).href;
  const {client, info, isOrder, isConsignment, operationTitle, statusText, seller, methodLabel} = noteTicketInfo(note);
  const items=(note.items||[]).map(item=>{
    const qty=Number(item.qty)||0;
    const price=Number(item.price)||0;
    return `<tr>
      <td class="qty">${qty}</td>
      <td class="desc">${esc(item.desc||'Producto')}<small>${fmt(price)} c/u</small></td>
      <td class="amount">${fmt(qty*price)}</td>
    </tr>`;
  }).join('');

  const pageWidth=width==='58'?'58mm':'80mm';
  const contentWidth=width==='58'?'52mm':'74mm';
  const fontSize=width==='58'?'10.5px':'12px';
  const titleSize=width==='58'?'14px':'17px';
  const ticketHtml=`<!doctype html>
<html lang="es">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(noteFolio(note))}</title>
<style>
  @page{size:${pageWidth} auto;margin:2mm;}
  *{box-sizing:border-box;}
  html,body{margin:0;padding:0;background:#fff;color:#000;font-family:Arial,Helvetica,sans-serif;}
  body{width:${contentWidth};margin:0 auto;font-size:${fontSize};line-height:1.28;}
  .ticket{width:100%;padding:1mm 0 2mm;}
  .ticket-logo-wrap{text-align:center;margin:0 auto 2.2mm;}
  .ticket-logo-img{display:block;width:${width==='58'?'43mm':'56mm'};max-width:92%;height:auto;margin:0 auto;object-fit:contain;}
  .document{text-align:center;font-size:${titleSize};font-weight:900;letter-spacing:.08em;margin-top:3mm;}
  .folio{text-align:center;font-weight:800;margin-top:1mm;}
  .date{text-align:center;font-size:.9em;margin-top:.5mm;}
  .rule{border-top:1px dashed #000;margin:2.5mm 0;}
  .info{display:grid;grid-template-columns:auto 1fr;gap:1mm 2mm;margin:.8mm 0;}
  .label{font-weight:800;}
  table{width:100%;border-collapse:collapse;}
  .items th{font-size:.82em;text-transform:uppercase;border-bottom:1px solid #000;padding:1mm 0;text-align:left;}
  .items td{padding:1.5mm 0;border-bottom:1px dotted #777;vertical-align:top;}
  .items .qty{width:8mm;text-align:center;font-weight:800;}
  .items .desc{padding-right:1mm;}
  .items .desc small{display:block;font-size:.82em;margin-top:.4mm;}
  .items .amount,.items th:last-child{text-align:right;white-space:nowrap;font-weight:800;}
  .totals td{padding:.8mm 0;}
  .totals td:last-child{text-align:right;white-space:nowrap;font-weight:800;}
  .totals .grand td{font-size:1.35em;font-weight:900;border-top:2px solid #000;padding-top:1.5mm;}
  .status{margin:2.5mm 0 1mm;border:2px solid #000;padding:1.6mm;text-align:center;font-weight:900;letter-spacing:.04em;}
  .notice{font-size:.85em;text-align:center;margin:1.5mm 0;}
  .notes{font-size:.88em;white-space:pre-wrap;margin-top:1mm;}
  .footer{text-align:center;margin-top:3mm;font-size:.86em;}
  .footer strong{display:block;font-size:1.05em;margin-bottom:.5mm;}
</style>
</head>
<body>
<section class="ticket">
  <div class="ticket-logo-wrap"><img src="${ticketLogoData}" class="ticket-logo-img" alt="SalsaMix"></div>
  <div class="document">${operationTitle}</div>
  <div class="folio">${esc(noteFolio(note))}</div>
  <div class="date">${esc(formatTicketDate(note))}</div>
  <div class="rule"></div>
  <div class="info"><span class="label">Cliente:</span><span>${esc(client?.name||'Cliente eliminado')}</span></div>
  ${client?.ownerName?`<div class="info"><span class="label">Encargado:</span><span>${esc(client.ownerName)}</span></div>`:''}
  <div class="info"><span class="label">Vendedor:</span><span>${esc(seller)}</span></div>
  <div class="rule"></div>
  <table class="items">
    <thead><tr><th>Cant.</th><th>Producto</th><th>Importe</th></tr></thead>
    <tbody>${items}</tbody>
  </table>
  <div class="rule"></div>
  <table class="totals"><tbody>
    <tr><td>Subtotal</td><td>${fmt(note.subtotal!=null?note.subtotal:note.total)}</td></tr>
    ${(Number(note.discountAmount)||0)>0?`<tr><td>Descuento</td><td>-${fmt(note.discountAmount)}</td></tr>`:''}
    <tr class="grand"><td>TOTAL</td><td>${fmt(note.total)}</td></tr>
    <tr><td>Pago inicial</td><td>${fmt(note.paid||0)}</td></tr>
    ${methodLabel?`<tr><td>Forma de pago</td><td>${esc(methodLabel)}</td></tr>`:''}
    ${!isConsignment&&!isOrder&&!(info.abonos||[]).length?`<tr><td>Saldo</td><td>${fmt(info.saldo||0)}</td></tr>`:''}
  </tbody></table>
  ${!isConsignment&&(info.abonos||[]).length?`<div class="rule"></div>
  <div class="label">ABONOS</div>
  <table class="totals"><tbody>
    ${(info.abonos||[]).map(a=>`<tr><td>${esc(noteAbonoLabel(a))}</td><td>-${fmt(a.amount)}</td></tr>`).join('')}
    <tr><td>Total abonado</td><td>${fmt(info.allocated||0)}</td></tr>
    <tr class="grand"><td>RESTANTE</td><td>${fmt(info.saldo||0)}</td></tr>
  </tbody></table>`:''}
  <div class="status">${esc(statusText)}</div>
  ${isConsignment?`<div class="notice">Mercancía entregada en consignación.<br>No genera adeudo hasta convertirse en venta.</div>`:''}
  ${isOrder?`<div class="notice">Pedido por entregar.<br>${(info.abonos||[]).length?'El restante se cobra al momento de la entrega.':'Se cobra al momento de la entrega.'}</div>`:''}
  ${note.notes?`<div class="rule"></div><div class="label">Observaciones:</div><div class="notes">${esc(note.notes)}</div>`:''}
  <div class="rule"></div>
  <div class="footer"><strong>Gracias por su preferencia</strong>SalsaMix</div>
</section>
<script>
  window.addEventListener('load',()=>{
    const logo=document.querySelector('.ticket-logo-img');
    const printNow=()=>setTimeout(()=>{ window.focus(); window.print(); },80);
    if(!logo || logo.complete){ printNow(); return; }
    let finished=false;
    const done=()=>{ if(finished) return; finished=true; printNow(); };
    logo.addEventListener('load',done,{once:true});
    logo.addEventListener('error',done,{once:true});
    setTimeout(done,1500);
  });
<\/script>
</body>
</html>`;

  document.getElementById('ticket-print-frame')?.remove();
  const frame=document.createElement('iframe');
  frame.id='ticket-print-frame';
  frame.setAttribute('title','Ticket de impresión');
  frame.style.position='fixed';
  frame.style.width=pageWidth;
  frame.style.height='1px';
  frame.style.left='-10000px';
  frame.style.top='0';
  frame.style.border='0';
  frame.style.opacity='0';
  frame.srcdoc=ticketHtml;
  document.body.appendChild(frame);

  const cleanup=()=>{
    setTimeout(()=>frame.remove(),1000);
    window.removeEventListener('focus',cleanup);
  };
  window.addEventListener('focus',cleanup,{once:true});
  setTimeout(()=>frame.remove(),60000);
}

function convertConsignmentToSale(id){ openConsignmentSettle(id); }
function openConsignmentSettle(id){
  const note=notes.find(n=>n.id===id);
  if(!note || !isConsignmentNote(note) || note.fulfillmentStatus==='pedido') return;
  openModal('consignmentSettle',{ id, sold:(note.items||[]).map(it=>Number(it.qty)||0) });
}
function modalConsignmentSettle(){
  const p=state.modal.payload;
  const note=notes.find(n=>n.id===p.id);
  if(!note) return `<div class="empty">La nota ya no existe.</div>`;
  const rows=(note.items||[]).map((it,i)=>`<div class="item-block">
      <div class="name" style="font-size:14px;">${esc(it.desc)}</div>
      <div class="meta">Entregado: ${Number(it.qty)||0} · ${fmt(it.price)} c/u</div>
      <label>¿Cuántos vendió?</label>
      <input type="number" id="cs-sold-${i}" min="0" max="${Number(it.qty)||0}" step="any" value="${esc(p.sold[i])}">
    </div>`).join('');
  return `<div class="modal-title"><span>Liquidar consignación</span><button onclick="closeModal()">✕</button></div>
    <div class="hint">Lo vendido se convierte en venta y genera adeudo. Lo que no se vendió regresa al inventario.</div>
    ${rows}
    <div class="btnrow"><button class="btn btn-primary btn-block" onclick="submitConsignmentSettle()">Guardar liquidación</button></div>`;
}
function submitConsignmentSettle(){
  runOnce(()=>{
    const note=notes.find(n=>n.id===state.modal.payload.id);
    if(!note || !isConsignmentNote(note)) return;
    const original=(note.items||[]).map(it=>({...it}));
    const sold=original.map((it,i)=>{
      const v=Number(document.getElementById('cs-sold-'+i)?.value);
      return Math.min(Number(it.qty)||0, Math.max(0, Number.isFinite(v)?v:0));
    });
    // Devuelve al inventario lo no vendido (primero el movimiento, luego la existencia).
    let returned=false;
    const backByProduct=new Map();
    original.forEach((it,i)=>{
      const back=(Number(it.qty)||0)-sold[i];
      if(back<=0) return;
      const product=resolveCatalogProductForItem(it);
      if(!product) return;
      backByProduct.set(product, (backByProduct.get(product)||0)+back);
    });
    backByProduct.forEach((back, product)=>{
      const movement=addInventoryMovement(product.id,'devolucion',back,{noteId:note.id,date:todayISO(),reason:`Devolución de consignación ${noteFolio(note)}`});
      product.stock=productStock(product)+back;
      product.lastMovementId=movement.id;
      returned=true;
    });
    if(returned){ saveInventoryMovements(); saveCatalog(); }
    const items=original.map((it,i)=>({...it, qty:sold[i]})).filter(it=>it.qty>0);
    const subtotal=items.reduce((s,it)=>s+(Number(it.qty)||0)*(Number(it.price)||0),0);
    const pct=Math.min(100,(Number(note.clientDiscountPct)||0)+(Number(note.extraDiscountPct)||0));
    note.originalItems=original;
    note.items=items;
    note.subtotal=Math.round(subtotal*100)/100;
    note.discountAmount=Math.round(subtotal*pct)/100;
    note.total=Math.round((subtotal-subtotal*pct/100)*100)/100;
    note.saleType='venta';
    note.consignmentStatus=items.length?'liquidada':'devuelta';
    note.convertedAt=new Date().toISOString();
    Object.assign(note,actorFields('updated'));
    saveNotes(); closeModal(); renderApp();
    showToast(items.length?`Consignación liquidada: ${fmt(note.total)} por cobrar`:'Consignación devuelta completa al inventario');
  });
}
function confirmDeleteNote(id){
  if(!isAdmin()) return;
  openModal('confirm', {
    title:'Cancelar nota de venta',
    body:'La nota se cancela: deja de contar en saldos y reportes, su mercancía regresa al inventario y el folio no se vuelve a usar. Queda registrada en la nube como cancelada.',
    onConfirm: () => { deleteNote(id); closeModal(); renderApp(); }
  });
}

function confirmDeletePayment(paymentId, returnNoteId){
  if(!isAdmin()){ showToast('Solo el administrador puede borrar pagos'); return; }
  const pay = payments.find(x=>x.id===paymentId);
  if(!pay){ showToast('No se encontró el pago'); return; }
  const client = getClient(pay.clientId);
  const note = pay.noteId ? notes.find(n=>n.id===pay.noteId) : null;
  const back = () => returnNoteId ? openNoteDetail(returnNoteId) : closeModal();
  openModal('confirm', {
    title:'Borrar pago',
    body:`Se borrará el pago de ${fmt(pay.amount)} (${paymentMethodLabel(pay.method)}, ${fmtDate(pay.date)}) de ${esc(client?client.name:'este cliente')}${note?`, abonado a la nota ${esc(noteFolio(note))}`:''}. El saldo vuelve a subir por ese monto. Queda registrado en la nube como cancelado.`,
    confirmLabel:'Sí, borrar pago',
    onConfirm: () => { deletePayment(paymentId); renderApp(); back(); showToast('Pago borrado'); },
    onCancel: back,
  });
}

/* --- Corte de caja (5.1) --- */
function openCashCut(){ openModal('cashCut',{ date:todayISO(), sellerId: isAdmin() ? 'todos' : (currentUser?.uid||'') }); }
function cashCutData(date, sellerId){
  const matches = rec => sellerId==='todos' || rec.sellerId===sellerId || (!rec.sellerId && rec.createdBy===sellerId);
  const dayNotes = visibleNotes().filter(n=>n.date===date && matches(n));
  const sales = dayNotes.filter(isCollectableNote);
  const consignments = dayNotes.filter(n=>isConsignmentNote(n) && isDeliveredNote(n));
  const orders = dayNotes.filter(n=>n.fulfillmentStatus==='pedido');
  const dayPayments = visiblePayments().filter(p=>p.date===date && matches(p));
  const byMethod = { efectivo:0, transferencia:0, tarjeta:0 };
  dayPayments.forEach(p=>{ const k=byMethod[p.method]!==undefined?p.method:'efectivo'; byMethod[k]+=Number(p.amount)||0; });
  const paidAtSale = sales.reduce((s,n)=>s+(Number(n.paid)||0),0);
  const saleByMethod = { efectivo:0, transferencia:0, tarjeta:0 };
  sales.forEach(n=>{ const k=saleByMethod[n.paidMethod]!==undefined?n.paidMethod:'efectivo'; saleByMethod[k]+=Number(n.paid)||0; });
  const salesTotal = sales.reduce((s,n)=>s+(Number(n.total)||0),0);
  return {
    salesCount:sales.length, salesTotal, paidAtSale, saleByMethod, byMethod,
    credit: Math.max(0, salesTotal-paidAtSale),
    consignments:consignments.length, consignmentTotal:consignments.reduce((s,n)=>s+(Number(n.total)||0),0),
    orders:orders.length,
    cashToDeliver: saleByMethod.efectivo + byMethod.efectivo,
    totalCollected: paidAtSale + byMethod.efectivo + byMethod.transferencia + byMethod.tarjeta,
  };
}
function modalCashCut(){
  const p=state.modal.payload;
  const d=cashCutData(p.date, p.sellerId);
  const sellerOptions = isAdmin() ? `<label>Vendedor</label><select id="cc-seller" onchange="state.modal.payload.sellerId=this.value;renderModal();">
      <option value="todos" ${p.sellerId==='todos'?'selected':''}>Todos</option>
      ${sellers.slice().sort((a,b)=>(a.name||a.email||'').localeCompare(b.name||b.email||'')).map(s=>`<option value="${esc(s.uid)}" ${p.sellerId===s.uid?'selected':''}>${esc(s.name||s.email)}</option>`).join('')}
    </select>` : '';
  const line=(label,value,strong)=>`<div class="total-strip"><span>${label}</span><span class="mono"${strong?' style="font-size:17px;font-weight:800;"':''}>${value}</span></div>`;
  return `<div class="modal-title"><span>Corte de caja</span><button onclick="closeModal()">✕</button></div>
    <label>Fecha</label><input type="date" id="cc-date" value="${esc(p.date)}" onchange="state.modal.payload.date=this.value||todayISO();renderModal();">
    ${sellerOptions}
    <div class="section-title">Ventas</div>
    ${line('Notas de venta', d.salesCount)}
    ${line('Total vendido', fmt(d.salesTotal))}
    ${line('Vendido a crédito', fmt(d.credit))}
    ${d.consignments?line(`Consignaciones entregadas (${d.consignments})`, fmt(d.consignmentTotal)):''}
    ${d.orders?line('Pedidos pendientes de surtir', d.orders):''}
    <div class="section-title">Cobrado</div>
    ${line('Pagado al momento de vender', fmt(d.paidAtSale))}
    ${d.saleByMethod.transferencia||d.saleByMethod.tarjeta?`<div class="hint" style="margin:-2px 0 6px;">Efectivo ${fmt(d.saleByMethod.efectivo)} · Transferencia ${fmt(d.saleByMethod.transferencia)} · Tarjeta ${fmt(d.saleByMethod.tarjeta)}</div>`:''}
    ${line('Abonos en efectivo', fmt(d.byMethod.efectivo))}
    ${line('Abonos por transferencia', fmt(d.byMethod.transferencia))}
    ${line('Abonos con tarjeta', fmt(d.byMethod.tarjeta))}
    ${line('Total cobrado', fmt(d.totalCollected), true)}
    ${line('Efectivo a entregar', fmt(d.cashToDeliver), true)}
    <div class="hint">Lo pagado al vender cuenta como efectivo, salvo que la nota diga transferencia o tarjeta.</div>
    <div class="btnrow"><button class="btn btn-outline btn-block" onclick="shareCashCut()">💬 Compartir por WhatsApp</button></div>`;
}
function shareCashCut(){
  const p=state.modal.payload; const d=cashCutData(p.date,p.sellerId);
  const who = p.sellerId==='todos' ? 'Todos los vendedores' : (sellerById(p.sellerId)?.name || currentProfile?.name || 'Vendedor');
  const text=[`*Corte de caja SalsaMix* · ${fmtDate(p.date)}`, who, '',
    `Notas: ${d.salesCount} · Vendido: ${fmt(d.salesTotal)}`, `A crédito: ${fmt(d.credit)}`,
    `Pagado al vender: ${fmt(d.paidAtSale)}`, `Abonos en efectivo: ${fmt(d.byMethod.efectivo)}`,
    `Transferencia: ${fmt(d.byMethod.transferencia)}`, `Tarjeta: ${fmt(d.byMethod.tarjeta)}`, '',
    `*Total cobrado: ${fmt(d.totalCollected)}*`, `*Efectivo a entregar: ${fmt(d.cashToDeliver)}*`].join('\n');
  window.open(`https://wa.me/?text=${encodeURIComponent(text)}`,'_blank','noopener');
}

/* --- Exportar respaldo CSV (1.6) --- */
function csvCell(value){
  const text = value==null ? '' : String(value);
  return /[",\n;]/.test(text) ? `"${text.replace(/"/g,'""')}"` : text;
}
function downloadCsv(filename, header, rows){
  const csv = '\ufeff' + [header, ...rows].map(r=>r.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob([csv], {type:'text/csv;charset=utf-8'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; document.body.appendChild(a); a.click();
  setTimeout(()=>{ URL.revokeObjectURL(url); a.remove(); }, 1000);
}
function exportCsv(kind){
  if(!isAdmin()) return;
  const stamp = todayISO();
  const statusMap = computeEffectiveNoteStatuses();
  if(kind==='clientes'){
    downloadCsv(`salsamix-clientes-${stamp}.csv`, ['ID','Nombre','Tipo','Teléfono','Dirección','Zona','Descuento %','Límite crédito','Vendedor','Saldo'],
      clients.map(c=>[c.id,c.name,clientTypeLabel(c.clientType),c.phone,c.address,c.zone,c.discount||0,c.creditLimit||0,sellerName(c.assignedTo),balanceFor(c.id)]));
  }else if(kind==='notas'){
    downloadCsv(`salsamix-notas-${stamp}.csv`, ['Folio','Fecha','Cliente','Tipo','Estado','Productos','Subtotal','Descuento','Total','Pagado al vender','Saldo','Vendedor'],
      notes.map(n=>{ const info=statusMap.get(n.id); return [noteFolio(n),n.date,getClient(n.clientId)?.name||'',isConsignmentNote(n)?'Consignación':'Venta',
        n.fulfillmentStatus==='pedido'?'Pedido':(info?.status||''), (n.items||[]).map(it=>`${it.qty} x ${it.desc} @ ${it.price}`).join(' | '),
        n.subtotal??n.total, n.discountAmount||0, n.total, n.paid||0, info?info.saldo:'', sellerName(n.sellerId)]; }));
  }else if(kind==='pagos'){
    downloadCsv(`salsamix-pagos-${stamp}.csv`, ['Fecha','Cliente','Monto','Método','Notas','Vendedor','Registró'],
      payments.map(p=>[p.date,getClient(p.clientId)?.name||'',p.amount,paymentMethodLabel(p.method),p.notes,sellerName(p.sellerId),p.createdByName]));
  }else if(kind==='inventario'){
    downloadCsv(`salsamix-inventario-${stamp}.csv`, ['Producto','Categoría','Precio','Costo','Existencia','Stock mínimo','Activo'],
      catalog.map(p=>[p.name,p.category,p.price,productCost(p.id),productStock(p),productMinStock(p),p.active===false?'No':'Sí']));
  }else if(kind==='movimientos'){
    downloadCsv(`salsamix-movimientos-${stamp}.csv`, ['Fecha','Producto','Tipo','Cantidad','Motivo','Folio','Registró'],
      inventoryMovements.slice().sort((a,b)=>(a.createdAt||'').localeCompare(b.createdAt||'')).map(m=>[m.date,catalog.find(p=>p.id===m.productId)?.name||m.productId,m.type,m.quantity,m.reason,m.noteId?noteFolio(notes.find(n=>n.id===m.noteId)||{id:m.noteId}):'',m.createdByName]));
  }
}
function modalExportData(){
  if(!isAdmin()) return `<div class="empty">Solo el administrador puede exportar.</div>`;
  const b=(kind,label)=>`<button class="btn btn-outline btn-block" style="margin-top:8px;" onclick="exportCsv('${kind}')">${label}</button>`;
  return `<div class="modal-title"><span>Exportar respaldo</span><button onclick="closeModal()">✕</button></div>
    <div class="hint">Descarga archivos CSV que se abren en Excel o Google Sheets. Guárdalos como respaldo cada semana.</div>
    ${b('clientes',`Clientes (${clients.length})`)}${b('notas',`Notas de venta (${notes.length})`)}${b('pagos',`Pagos (${payments.length})`)}${b('inventario',`Inventario (${catalog.length})`)}${b('movimientos',`Movimientos de inventario (${inventoryMovements.length})`)}`;
}

/* --- WhatsApp --- */
function whatsappNumber(phone){
  let digits=String(phone||'').replace(/\D/g,'');
  if(digits.length===10) digits='52'+digits;          // número mexicano sin lada de país
  if(digits.length===13 && digits.startsWith('521')) digits='52'+digits.slice(3);
  return digits;
}
function openWhatsApp(phone, text){
  const number=whatsappNumber(phone);
  if(number.length<10){ showToast('El teléfono del cliente no es válido'); return; }
  window.open(`https://wa.me/${number}?text=${encodeURIComponent(text)}`,'_blank','noopener');
}
function sendNoteWhatsApp(id){
  const note=notes.find(n=>n.id===id); if(!note) return;
  const client=getClient(note.clientId);
  const info=computeEffectiveNoteStatuses().get(note.id);
  const lines=[
    `*SalsaMix* · ${isConsignmentNote(note)?'Consignación':'Nota de venta'} ${noteFolio(note)}`,
    `Fecha: ${fmtDate(note.date)}`,
    `Cliente: ${client?.name||''}`,
    '',
    ...(note.items||[]).map(it=>`${it.qty} x ${it.desc} — ${fmt((Number(it.qty)||0)*(Number(it.price)||0))}`),
    '',
    (Number(note.discountAmount)||0)>0?`Descuento: -${fmt(note.discountAmount)}`:'',
    `*Total: ${fmt(note.total)}*`,
    (Number(note.paid)||0)>0?`Pagado: ${fmt(note.paid)}`:'',
    ...(!isConsignmentNote(note)&&info&&(info.abonos||[]).length ? ['', '*Abonos:*', ...info.abonos.map(a=>`${noteAbonoLabel(a)}: ${fmt(a.amount)}`), `Total abonado: ${fmt(info.allocated)}`] : []),
    !isConsignmentNote(note)&&info?(info.saldo>0.004?`*Restante: ${fmt(info.saldo)}*`:'Nota pagada ✅'):'',
    '',
    'Gracias por su preferencia.',
  ].filter((line,i,arr)=>line!=='' || (arr[i-1]!=='' && i>0));
  openWhatsApp(client?.phone, lines.join('\n'));
}
function sendStatementWhatsApp(clientId){
  const client=getClient(clientId); if(!client) return;
  const statusMap=computeEffectiveNoteStatuses();
  const pending=notesFor(clientId).filter(n=>isCollectableNote(n) && (statusMap.get(n.id)?.saldo||0)>0.004)
    .sort((a,b)=>(a.date||'').localeCompare(b.date||''));
  const balance=balanceFor(clientId);
  const lines=[
    `*SalsaMix* · Estado de cuenta`,
    `${client.name} · ${fmtDate(todayISO())}`,
    '',
    ...(pending.length ? pending.map(n=>`${noteFolio(n)} (${fmtDate(n.date)}): ${fmt(statusMap.get(n.id).saldo)}`) : ['Sin notas pendientes.']),
    '',
    balance>0.004?`*Saldo total: ${fmt(balance)}*`:(balance<-0.004?`Saldo a favor: ${fmt(-balance)}`:'Su cuenta está al día ✅'),
    '',
    'Gracias por su preferencia.',
  ];
  openWhatsApp(client.phone, lines.join('\n'));
}

/* --- Pago form modal --- */
function openPaymentForm(clientId){
  const first = visibleClients()[0];
  openModal('paymentForm', { clientId: clientId || (first?first.id:''), amount:'', method:'efectivo', date: todayISO(), notes:'' });
}
function openNoteAbonoForm(noteId){
  const note = notes.find(n=>n.id===noteId);
  if(!note){ showToast('No se encontró la nota'); return; }
  const info = computeEffectiveNoteStatuses().get(note.id);
  if(!canAddNoteAbono(note, info)){ showToast('Esta nota no tiene saldo pendiente'); return; }
  openModal('paymentForm', { clientId: note.clientId, noteId: note.id, amount:'', method:'efectivo', date: todayISO(), notes:'' });
}
function modalPaymentForm(){
  const p = state.modal.payload;
  if(p.noteId){
    const note = notes.find(n=>n.id===p.noteId);
    const info = note ? computeEffectiveNoteStatuses().get(note.id) : null;
    if(!note || !info){ return `<div class="modal-title"><span>Abono a nota</span><button onclick="closeModal()">✕</button></div><div class="empty">Esta nota ya no existe.</div>`; }
    const client = getClient(note.clientId);
    return `
    <div class="modal-title"><span>Abono a nota</span><button onclick="openNoteDetail('${note.id}')">✕</button></div>
    <div class="meta">${esc(client?client.name:'(cliente eliminado)')} · ${fmtDate(note.date)}</div>
    <div class="hint" style="margin-top:4px;">Folio: <strong class="mono">${esc(noteFolio(note))}</strong></div>
    <div class="total-strip"><span>Total de la nota</span><span class="mono">${fmt(note.total)}</span></div>
    <div class="total-strip"><span>Pagado hasta hoy</span><span class="mono">${fmt(info.totalPaid)}</span></div>
    <div class="total-strip"><span>Restante</span><span class="mono owed">${fmt(info.saldo)}</span></div>
    <input type="hidden" id="p-client" value="${esc(note.clientId)}">
    <label>Monto del abono *</label>
    <input type="number" id="p-amount" min="0" step="any" max="${info.saldo}" value="${esc(p.amount)}" placeholder="Máximo ${fmt(info.saldo)}" oninput="updateNoteAbonoPreview(${info.saldo})">
    <div class="hint" id="p-abono-preview">Restante después del abono: ${fmt(info.saldo)}</div>
    <label>Método de pago *</label>
    <select id="p-method">
      <option value="efectivo" ${p.method==='efectivo'?'selected':''}>Efectivo</option>
      <option value="transferencia" ${p.method==='transferencia'?'selected':''}>Transferencia</option>
      <option value="tarjeta" ${p.method==='tarjeta'?'selected':''}>Tarjeta</option>
    </select>
    <label>Fecha</label>
    <input type="date" id="p-date" value="${p.date}">
    <label>Notas (opcional)</label>
    <textarea id="p-notes" placeholder="Ej. Abono en efectivo">${esc(p.notes)}</textarea>
    <div class="btnrow">
      <button class="btn btn-primary btn-block" onclick="submitPaymentForm()">Guardar abono</button>
      <button class="btn btn-outline btn-block" onclick="openNoteDetail('${note.id}')">Volver a la nota</button>
    </div>`;
  }
  if(clients.length===0){
    return `<div class="modal-title"><span>Registrar pago</span><button onclick="closeModal()">✕</button></div>
      <div class="empty">Primero agrega un cliente.</div>`;
  }
  const clientOptions = visibleClients().slice().sort((a,b)=>a.name.localeCompare(b.name))
    .map(c=>`<option value="${c.id}" ${p.clientId===c.id?'selected':''}>${esc(c.name)} — saldo ${fmt(balanceFor(c.id))}</option>`).join('');
  return `
    <div class="modal-title"><span>Registrar pago</span><button onclick="closeModal()">✕</button></div>
    <label>Cliente *</label>
    <select id="p-client">${clientOptions}</select>
    <label>Monto recibido *</label>
    <input type="number" id="p-amount" min="0" step="any" value="${esc(p.amount)}" placeholder="0.00">
    <label>Método de pago *</label>
    <select id="p-method">
      <option value="efectivo" ${p.method==='efectivo'?'selected':''}>Efectivo</option>
      <option value="transferencia" ${p.method==='transferencia'?'selected':''}>Transferencia</option>
      <option value="tarjeta" ${p.method==='tarjeta'?'selected':''}>Tarjeta</option>
    </select>
    <label>Fecha</label>
    <input type="date" id="p-date" value="${p.date}">
    <label>Notas (opcional)</label>
    <textarea id="p-notes" placeholder="Ej. Abono a cuenta">${esc(p.notes)}</textarea>
    <div class="btnrow">
      <button class="btn btn-primary btn-block" onclick="submitPaymentForm()">Guardar pago</button>
    </div>
  `;
}
function updateNoteAbonoPreview(saldo){
  const el = document.getElementById('p-abono-preview'); if(!el) return;
  const amount = Number(document.getElementById('p-amount').value)||0;
  const rest = Math.round((saldo-amount)*100)/100;
  el.textContent = rest< -0.004 ? `El abono no puede ser mayor a ${fmt(saldo)}` : `Restante después del abono: ${fmt(Math.max(0,rest))}`;
  el.style.color = rest< -0.004 ? 'var(--red)' : '';
}
function submitPaymentForm(){
  const noteId = state.modal?.payload?.noteId || null;
  if(noteId) return submitNoteAbono(noteId);
  const clientId = document.getElementById('p-client').value;
  const amount = Math.round((Number(document.getElementById('p-amount').value)||0)*100)/100;
  const method = document.getElementById('p-method').value;
  const date = document.getElementById('p-date').value || todayISO();
  const notesVal = document.getElementById('p-notes').value.trim();
  if(!clientId){ showToast('Selecciona un cliente'); return; }
  if(!amount || amount<=0){ showToast('Ingresa un monto válido'); return; }
  const balance = balanceFor(clientId);
  runOnce(()=>{
    // Un cobro ya no mueve inventario; la corrección histórica queda en el botón del administrador.
    addPayment({ clientId, amount, method, date, notes: notesVal });
    closeModal(); renderApp();
    if(amount>balance+0.004) showToast(`Pago registrado. Queda saldo a favor de ${fmt(amount-Math.max(0,balance))}`);
    else showToast('Pago registrado');
  });
}

function submitNoteAbono(noteId){
  const note = notes.find(n=>n.id===noteId);
  const info = note ? computeEffectiveNoteStatuses().get(note.id) : null;
  if(!note || !info){ showToast('No se encontró la nota'); return; }
  const amount = Math.round((Number(document.getElementById('p-amount').value)||0)*100)/100;
  const method = document.getElementById('p-method').value;
  const date = document.getElementById('p-date').value || todayISO();
  const notesVal = document.getElementById('p-notes').value.trim();
  if(!amount || amount<=0){ showToast('Ingresa un monto válido'); return; }
  if(amount>info.saldo+0.004){ showToast(`El abono no puede ser mayor al restante de la nota (${fmt(info.saldo)})`); return; }
  runOnce(()=>{
    addPayment({ clientId: note.clientId, noteId: note.id, noteFolio: noteFolio(note), amount, method, date, notes: notesVal });
    invalidateMemo();
    const rest = computeEffectiveNoteStatuses().get(note.id)?.saldo || 0;
    renderApp();
    openNoteDetail(note.id);
    showToast(rest>0.004 ? `Abono registrado. Restante ${fmt(rest)}` : 'Abono registrado. Nota pagada ✅');
  });
}

/* --- Catálogo modal --- */
function modalCatalogManage(){
  if(!isAdmin()) return `<div class="modal-title"><span>Catálogo</span><button onclick="closeModal()">✕</button></div><div class="empty">Solo el administrador puede modificar el catálogo.</div>`;
  const payload = state.modal.payload;
  const sorted = activeCatalog().sort((a,b)=>a.name.localeCompare(b.name));
  const archived = catalog.filter(p=>p.active===false).sort((a,b)=>a.name.localeCompare(b.name));
  const rows = sorted.map(p=>{
    if(payload.editingId===p.id){
      return `<div class="catalog-row" style="display:block;">
        <label style="margin-top:0;">Nombre</label><input type="text" id="ce-name-${p.id}" value="${esc(p.name)}">
        <label>Categoría</label><input type="text" id="ce-category-${p.id}" value="${esc(p.category||'')}">
        <label>Precio de venta</label><input type="number" id="ce-price-${p.id}" min="0" step="any" value="${Number(p.price)||0}">
        <label>Costo</label><input type="number" id="ce-cost-${p.id}" min="0" step="any" value="${productCost(p.id)}">
        <label>Existencias</label><input type="number" id="ce-stock-${p.id}" min="0" step="1" value="${productStock(p)}">
        <label>Stock mínimo</label><input type="number" id="ce-minstock-${p.id}" min="0" step="1" value="${productMinStock(p)}">
        <div class="btnrow"><button class="btn btn-primary btn-sm" onclick="saveEditProduct('${p.id}')">Guardar</button><button class="btn btn-outline btn-sm" onclick="cancelEditProduct()">Cancelar</button></div>
      </div>`;
    }
    const status=stockStatus(p);
    return `<div class="catalog-row"><div><div class="cname">${esc(p.name)}</div><div class="meta">${p.category?`<span class="badge zone">${esc(p.category)}</span> `:''}<span class="mono">${fmt(p.price)}</span> · Stock ${productStock(p)} <span class="badge" style="background:${status.bg};color:${status.color};">${status.label}</span></div></div><div style="display:flex;gap:6px;"><button class="btn btn-outline btn-sm" onclick="startEditProduct('${p.id}')">Editar</button><button class="removebtn" style="padding:0 10px;" title="Archivar" onclick="deleteProduct('${p.id}'); renderModal(); showToast('Producto archivado');">✕</button></div></div>`;
  }).join('');
  return `<div class="modal-title"><span>Catálogo de productos</span><button onclick="closeModal()">✕</button></div>
    <label>Nuevo producto</label><input type="text" id="new-prod-name" placeholder="Nombre del producto">
    <label>Categoría</label><input type="text" id="new-prod-category" placeholder="Ej. Salsas">
    <label>Precio de venta</label><input type="number" id="new-prod-price" min="0" step="any" placeholder="0.00">
    <label>Costo</label><input type="number" id="new-prod-cost" min="0" step="any" placeholder="0.00">
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;"><div><label>Existencias</label><input type="number" id="new-prod-stock" min="0" step="1" value="0"></div><div><label>Stock mínimo</label><input type="number" id="new-prod-minstock" min="0" step="1" value="0"></div></div>
    <button class="btn btn-gold btn-block" style="margin-top:12px;" onclick="submitNewProduct()">+ Agregar al catálogo</button>
    <div class="section-title">Tus productos</div>${sorted.length===0?`<div class="empty" style="padding:20px 8px;">Aún no tienes productos guardados.</div>`:rows}
    ${archived.length?`<div class="section-title">Archivados</div>${archived.map(p=>`<div class="catalog-row"><div><div class="cname">${esc(p.name)}</div><div class="meta">No aparece al vender</div></div><button class="btn btn-outline btn-sm" onclick="restoreProduct('${p.id}'); renderModal();">Reactivar</button></div>`).join('')}`:''}`;
}
function submitNewProduct(){
  if(!isAdmin()) return;
  const name=document.getElementById('new-prod-name').value.trim();
  const category=document.getElementById('new-prod-category').value.trim();
  const price=Number(document.getElementById('new-prod-price').value);
  const cost=Number(document.getElementById('new-prod-cost').value)||0;
  const stock=Math.max(0,Number(document.getElementById('new-prod-stock').value)||0);
  const minStock=Math.max(0,Number(document.getElementById('new-prod-minstock').value)||0);
  if(!name){showToast('Escribe el nombre del producto');return;}
  if(price<0 || !Number.isFinite(price)){showToast('Ingresa un precio válido');return;}
  const created=addProduct({name,category,price,cost,stock,minStock});
  if(stock>0){ addInventoryMovement(created.id,'entrada',stock,{reason:'Existencia inicial'}); saveInventoryMovements(); }
  renderModal();
}
function startEditProduct(id){state.modal.payload.editingId=id;renderModal();}
function cancelEditProduct(){state.modal.payload.editingId=null;renderModal();}
function saveEditProduct(id){
  if(!isAdmin()) return;
  const product=catalog.find(p=>p.id===id); if(!product)return;
  const oldStock=productStock(product);
  const name=document.getElementById('ce-name-'+id).value.trim();
  const category=document.getElementById('ce-category-'+id).value.trim();
  const price=Number(document.getElementById('ce-price-'+id).value);
  const cost=Math.max(0,Number(document.getElementById('ce-cost-'+id).value)||0);
  const stock=Math.max(0,Number(document.getElementById('ce-stock-'+id).value)||0);
  const minStock=Math.max(0,Number(document.getElementById('ce-minstock-'+id).value)||0);
  if(!name){showToast('Escribe el nombre del producto');return;}
  if(price<0 || !Number.isFinite(price)){showToast('Ingresa un precio válido');return;}
  updateProduct(id,{name,category,price,cost,stock,minStock});
  const difference=stock-oldStock;
  if(difference!==0){addInventoryMovement(id,'ajuste',difference,{reason:'Ajuste manual de existencias'});saveInventoryMovements();}
  state.modal.payload.editingId=null;renderModal();
}

/* --- Estadísticas de ventas (más vendidos) --- */
function modalSalesStats(){
  const productStats = computeProductStats();
  if(productStats.length===0){
    return `<div class="modal-title"><span>Productos más vendidos</span><button onclick="closeModal()">✕</button></div>
      <div class="empty">Aún no hay ventas registradas para mostrar estadísticas.</div>`;
  }
  const categoryStats = computeCategoryStats(productStats);
  const maxCatQty = Math.max(...categoryStats.map(cs=>cs.qty), 1);
  const categoryRows = categoryStats.map(cs=>`
    <div style="margin-bottom:10px;">
      <div class="row-between" style="font-size:13px;font-weight:700;">
        <span>${esc(cs.category)}</span>
        <span class="mono">${cs.qty} uds · ${fmt(cs.revenue)}</span>
      </div>
      <div style="background:var(--paper-line);border-radius:6px;height:8px;margin-top:4px;overflow:hidden;">
        <div style="background:var(--gold);height:100%;width:${Math.round(cs.qty/maxCatQty*100)}%;"></div>
      </div>
    </div>`).join('');
  const productRows = productStats.map((ps,i)=>`
    <div class="row-between" style="padding:7px 0;border-bottom:1px dashed var(--paper-line);gap:8px;">
      <div style="flex:1;">
        <div style="font-size:13.5px;font-weight:700;">${i+1}. ${esc(ps.name)}</div>
        <div class="meta">${esc(ps.category)}</div>
      </div>
      <div style="text-align:right;white-space:nowrap;">
        <div class="mono" style="font-weight:700;">${ps.qty} uds</div>
        <div class="meta mono">${fmt(ps.revenue)}</div>
      </div>
    </div>`).join('');
  return `
    <div class="modal-title"><span>Productos más vendidos</span><button onclick="closeModal()">✕</button></div>
    <div class="section-title">Por categoría</div>
    ${categoryRows}
    <div class="section-title">Ranking de productos (más a menos vendido)</div>
    ${productRows}
  `;
}

/* --- Vendedores (sin Cloud Functions) --- */
function modalUsersManage(){
  if(!isAdmin()) return `<div class="modal-title"><span>Acceso restringido</span><button onclick="closeModal()">✕</button></div><div class="empty">Solo el administrador puede consultar vendedores.</div>`;
  const rows=sellers.slice().sort((a,b)=>(a.name||a.email||'').localeCompare(b.name||b.email||'')).map(s=>`
    <div class="card">
      <div class="row-between">
        <div><div class="name">${esc(s.name||'Sin nombre')}</div><div class="meta">${esc(s.email||'')} · ${esc(s.role||'vendedor')}</div></div>
        <span class="badge" style="background:${s.active===false?'var(--red-bg)':'var(--green-bg)'};color:${s.active===false?'var(--red)':'var(--green)'}">${s.active===false?'Inactivo':'Activo'}</span>
      </div>
      <div class="meta" style="margin-top:8px;">Clientes asignados: ${clients.filter(c=>c.assignedTo===s.uid).length}</div>
      ${s.uid!==currentUser?.uid?`<div class="btnrow">${s.active===false
        ? `<button class="btn btn-primary btn-sm" onclick="toggleSellerActive('${esc(s.uid)}', true)">Activar cuenta</button>`
        : `<button class="btn btn-outline btn-sm" onclick="toggleSellerActive('${esc(s.uid)}', false)">Desactivar cuenta</button>`}</div>`:''}
    </div>`).join('');
  return `<div class="modal-title"><span>Vendedores</span><button onclick="closeModal()">✕</button></div>
    <div class="hint" style="margin-bottom:12px;">Los usuarios se crean en Firebase Authentication. Deben iniciar sesión una vez para aparecer aquí; las cuentas nuevas quedan inactivas hasta que las actives.</div>
    ${rows || `<div class="empty">Todavía no aparecen perfiles de vendedores.</div>`}`;
}

async function toggleSellerActive(uid, active){
  if(!isAdmin()) return;
  try{
    await window.firebaseStore.setUserActive(uid, active);
    const seller=sellerById(uid);
    if(seller) seller.active=!!active;
    renderModal();
    showToast(active ? 'Cuenta activada' : 'Cuenta desactivada');
  }catch(error){
    console.error(error);
    showToast('No se pudo actualizar la cuenta');
  }
}

/* --- Confirm modal --- */
function modalConfirm(){
  const p = state.modal.payload;
  window.__confirmAction = p.onConfirm;
  window.__cancelAction = p.onCancel || null;
  return `
    <div class="modal-title"><span>${esc(p.title)}</span><button onclick="runCancelAction()">✕</button></div>
    <div style="font-size:14px;line-height:1.5;">${p.body}</div>
    <div class="btnrow">
      <button class="btn btn-outline btn-block" onclick="runCancelAction()">Cancelar</button>
      <button class="btn btn-danger btn-block" onclick="runConfirmAction()">${esc(p.confirmLabel||'Sí, eliminar')}</button>
    </div>
  `;
}
function runConfirmAction(){ if(window.__confirmAction) window.__confirmAction(); }
function runCancelAction(){ if(window.__cancelAction) window.__cancelAction(); else closeModal(); }

document.addEventListener('click', (event)=>{
  if(state.topMenuOpen && !event.target.closest('.header-topline')) closeTopMenu();
});

/* ---------------- INSTALACIÓN PWA ---------------- */
function isPwaInstalled(){
  return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
}
async function installSalsaMix(){
  state.topMenuOpen=false;
  renderHeader();
  if(deferredInstallPrompt){
    deferredInstallPrompt.prompt();
    await deferredInstallPrompt.userChoice;
    deferredInstallPrompt=null;
    renderHeader();
    return;
  }
  const isiOS=/iphone|ipad|ipod/i.test(navigator.userAgent);
  if(isiOS){
    showToast('En iPhone: Compartir → Añadir a pantalla de inicio');
  }else{
    showToast('Abre el menú del navegador y selecciona Instalar aplicación');
  }
}
window.addEventListener('beforeinstallprompt', event=>{
  event.preventDefault();
  deferredInstallPrompt=event;
  if(currentUser && currentProfile) renderHeader();
});
window.addEventListener('appinstalled', ()=>{
  deferredInstallPrompt=null;
  showToast('SalsaMix quedó instalada');
  if(currentUser && currentProfile) renderHeader();
});

window.addEventListener('online', ()=>{ syncState='syncing'; if(currentUser) syncCloudInBackground(); });
window.addEventListener('offline', ()=>{ syncState='offline'; if(loaded) renderHeader(); });

/* ---------------- INIT ---------------- */
window.addEventListener('salsamix-auth-change', async event=>{
  currentUser = event.detail.user;
  currentProfile = event.detail.profile;
  renderAuth();
  if(currentUser && currentProfile){
    clients=[]; notes=[]; payments=[]; catalog=[]; inventoryMovements=[]; visits=[]; sellers=[];
    loaded = false;
    renderApp();
    await loadAll();
    closeStaleVisits();
    state.routeDay = String(mondayIndexToday());
    renderApp();
  }else{
    loaded = false;
    clients=[]; notes=[]; payments=[]; catalog=[]; inventoryMovements=[]; visits=[]; sellers=[]; syncState='idle';
    if(unsubscribeCloud){ unsubscribeCloud(); unsubscribeCloud=null; }
    if(unsubscribeUsers){ unsubscribeUsers(); unsubscribeUsers=null; }
  }
});

(async function init(){
  renderAuth();
  await window.firebaseReady;
  const authState = await window.authReady;
  currentUser = authState.user;
  currentProfile = authState.profile;
  renderAuth();
  if(currentUser && currentProfile){
    renderApp();
    await loadAll();
    closeStaleVisits();
    state.routeDay = String(mondayIndexToday());
    renderApp();
  }
})();
