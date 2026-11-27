import { initializeApp } from "https://www.gstatic.com/firebasejs/12.17.0/firebase-app.js";
import {
  initializeFirestore,
  persistentLocalCache,
  persistentMultipleTabManager,
  doc,
  getDoc,
  setDoc,
  deleteDoc,
  onSnapshot,
  collection,
  getDocs,
  query,
  where,
  writeBatch,
  documentId,
  increment,
  deleteField,
} from "https://www.gstatic.com/firebasejs/12.17.0/firebase-firestore.js";
import {
  getAuth,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
} from "https://www.gstatic.com/firebasejs/12.17.0/firebase-auth.js";

const firebaseConfig = {
  apiKey: "AIzaSyD4NQrruIPkM3JYtf4pGIQm1py9bad9aDA",
  authDomain: "salsamix-2936b.firebaseapp.com",
  projectId: "salsamix-2936b",
  storageBucket: "salsamix-2936b.firebasestorage.app",
  messagingSenderId: "20318993167",
  appId: "1:20318993167:web:e7593f7a0efcaa846d5c7a",
  measurementId: "G-EDCK9H3FR2",
};

const INITIAL_ADMIN_EMAIL = "josegonzalezcarrillo88@gmail.com";
const app = initializeApp(firebaseConfig);
const db = initializeFirestore(app, {
  ignoreUndefinedProperties: true,
  localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
  // Usa long polling solo cuando la red lo necesita (routers o redes móviles con
  // fallos de WebChannel/QUIC); en redes normales la conexión es más rápida.
  experimentalAutoDetectLongPolling: true,
});
const auth = getAuth(app);

// productCosts guarda el costo de cada producto aparte del catálogo: solo el administrador lo lee.
const SECURE_COLLECTIONS = ["clients", "notes", "payments", "catalog", "inventoryMovements", "visits", "productCosts"];
const LEGACY_COLLECTION = "salsamixData";

function profileRef(uid){ return doc(db, "users", uid); }
function isAdminProfile(profile){ return profile?.role === "admin"; }
function normalizeItem(item, name, clientsById, currentUid){
  const result={...item};
  if(!result.id) result.id=crypto.randomUUID();
  if(name==="clients"){
    result.assignedTo=result.assignedTo || result.createdBy || currentUid;
  }
  if(name==="notes" || name==="payments"){
    const client=clientsById.get(result.clientId);
    result.sellerId=result.sellerId || client?.assignedTo || result.createdBy || currentUid;
  }
  if(name==="visits") result.sellerId=result.sellerId || result.createdBy || currentUid;
  if(name==="inventoryMovements") result.sellerId=result.sellerId || result.createdBy || currentUid;
  return result;
}

async function readLegacyArrays(){
  const result={};
  await Promise.all(SECURE_COLLECTIONS.map(async name=>{
    const snapshot=await getDoc(doc(db,LEGACY_COLLECTION,name));
    result[name]=snapshot.exists() ? (snapshot.data().items||[]) : [];
  }));
  return result;
}

async function writeInChunks(entries){
  for(let i=0;i<entries.length;i+=400){
    const batch=writeBatch(db);
    entries.slice(i,i+400).forEach(({ref,data})=>batch.set(ref,data));
    await batch.commit();
  }
}

async function secureCollectionsHaveData(){
  const check=await getDocs(query(collection(db,"clients")));
  return !check.empty;
}

async function migrateLegacyIfNeeded(profile,user){
  if(!isAdminProfile(profile)) return;
  if(await secureCollectionsHaveData()) return;
  const legacy=await readLegacyArrays();
  if(!SECURE_COLLECTIONS.some(name=>(legacy[name]||[]).length)) return;

  const clientsById=new Map((legacy.clients||[]).map(item=>[item.id,item]));
  const entries=[];
  SECURE_COLLECTIONS.forEach(name=>{
    (legacy[name]||[]).forEach(item=>{
      const normalized=normalizeItem(item,name,clientsById,user.uid);
      entries.push({ref:doc(db,name,normalized.id),data:normalized});
    });
  });
  await writeInChunks(entries);
  await setDoc(doc(db,"system","migration"),{
    completed:true,
    completedAt:new Date().toISOString(),
    completedBy:user.uid,
    source:"salsamixData-arrays",
  });
}

// Colecciones que cada usuario puede consultar (los costos solo el administrador).
function collectionsFor(profile){
  return isAdminProfile(profile) ? SECURE_COLLECTIONS : SECURE_COLLECTIONS.filter(name=>name!=="productCosts");
}

function collectionQuery(name,profile,user){
  if(isAdminProfile(profile) || name==="catalog") return query(collection(db,name));
  if(name==="clients") return query(collection(db,name),where("assignedTo","==",user.uid));
  if(["notes","payments","visits","inventoryMovements"].includes(name)){
    return query(collection(db,name),where("sellerId","==",user.uid));
  }
  return query(collection(db,name),where(documentId(),"==","__none__"));
}

async function readCollection(name,profile,user){
  const snapshot=await getDocs(collectionQuery(name,profile,user));
  return snapshot.docs.map(item=>({id:item.id,...item.data()}));
}

async function loadAll(){
  const user=auth.currentUser;
  const profile=window.currentUserProfile;
  if(!user || !profile) throw new Error("Sesión no disponible");
  await migrateLegacyIfNeeded(profile,user);
  // Cada colección se lee por separado: si una falla (por ejemplo, reglas aún no
  // publicadas), las demás sí se actualizan y se informa cuál falló.
  const result={exists:{},failed:[]};
  await Promise.all(collectionsFor(profile).map(async name=>{
    try{
      const items=await readCollection(name,profile,user);
      result[name]=items;
      result.exists[name]=items.length>0;
    }catch(error){
      console.error(`No se pudo leer ${name}:`,error);
      result.failed.push({name,code:error?.code||'error'});
    }
  }));
  return result;
}

function assertSession(name){
  if(!SECURE_COLLECTIONS.includes(name)) throw new Error(`Colección no válida: ${name}`);
  if(!auth.currentUser || !window.currentUserProfile) throw new Error("Sesión no disponible");
}

// Carga inicial: sube los registros locales sin borrar nada de la nube.
async function uploadCollection(name,items){
  assertSession(name);
  const writes=[];
  for(const item of items||[]){
    if(!item || !item.id) continue;
    writes.push({ref:doc(db,name,item.id),data:item});
  }
  await writeInChunks(writes);
}
async function saveAll(data){
  for(const name of collectionsFor(window.currentUserProfile)) await uploadCollection(name,data[name]||[]);
}

/* Aplica únicamente los cambios que hizo este dispositivo.
   changes = {
     creates: [{id, data}],                          // registro nuevo completo
     updates: [{id, set:{campo:valor}, remove:[campo], increments:{campo:delta}}],
     deletes: [id]                                   // registros que el usuario eliminó
   }
   Nunca reescribe la colección completa ni borra registros que este dispositivo no conocía,
   así que no pisa ni elimina lo que guardaron otros vendedores o el administrador.
   Sin conexión, Firestore guarda la escritura en el dispositivo y la envía al volver la señal. */
async function applyChanges(name,changes){
  assertSession(name);
  const ops=[];
  (changes.creates||[]).forEach(({id,data})=>{
    if(id) ops.push(batch=>batch.set(doc(db,name,id),data));
  });
  (changes.updates||[]).forEach(({id,set,remove,increments})=>{
    if(!id) return;
    const patch={...(set||{})};
    (remove||[]).forEach(field=>{ patch[field]=deleteField(); });
    Object.entries(increments||{}).forEach(([field,delta])=>{ patch[field]=increment(delta); });
    if(Object.keys(patch).length) ops.push(batch=>batch.set(doc(db,name,id),patch,{merge:true}));
  });
  (changes.deletes||[]).forEach(id=>{
    if(id) ops.push(batch=>batch.delete(doc(db,name,id)));
  });
  for(let i=0;i<ops.length;i+=400){
    const batch=writeBatch(db);
    ops.slice(i,i+400).forEach(op=>op(batch));
    await batch.commit();
  }
}

function subscribe(callback){
  const user=auth.currentUser;
  const profile=window.currentUserProfile;
  if(!user || !profile) return ()=>{};
  const unsubscribers=collectionsFor(profile).map(name=>onSnapshot(collectionQuery(name,profile,user),snapshot=>{
    callback({[name]:snapshot.docs.map(item=>({id:item.id,...item.data()}))});
  },error=>console.error(`Error escuchando ${name}:`,error)));
  return ()=>unsubscribers.forEach(unsubscribe=>unsubscribe());
}

async function loadUsers(){
  const user=auth.currentUser;
  const profile=window.currentUserProfile;
  if(!user || !profile) return [];
  if(isAdminProfile(profile)){
    const snapshot=await getDocs(collection(db,"users"));
    return snapshot.docs.map(item=>({uid:item.id,...item.data()}));
  }
  const own=await getDoc(profileRef(user.uid));
  return own.exists() ? [{uid:own.id,...own.data()}] : [];
}

function subscribeUsers(callback){
  const user=auth.currentUser;
  const profile=window.currentUserProfile;
  if(!user || !profile) return ()=>{};
  if(isAdminProfile(profile)){
    return onSnapshot(collection(db,"users"),snapshot=>callback(snapshot.docs.map(item=>({uid:item.id,...item.data()}))),error=>console.error("Error escuchando usuarios:",error));
  }
  return onSnapshot(profileRef(user.uid),snapshot=>callback(snapshot.exists()?[{uid:snapshot.id,...snapshot.data()}]:[]),error=>console.error("Error escuchando usuario:",error));
}

async function ensureUserProfile(user){
  const ref=profileRef(user.uid);
  const snapshot=await getDoc(ref);
  if(snapshot.exists()) return {uid:user.uid,...snapshot.data()};
  const email=(user.email||"").toLowerCase();
  const isInitialAdmin=email===INITIAL_ADMIN_EMAIL;
  const profile={
    name:user.displayName||email.split("@")[0]||"Usuario",
    email,
    role:isInitialAdmin?"admin":"vendedor",
    // Las cuentas nuevas quedan en espera hasta que el administrador las active.
    active:isInitialAdmin,
    createdAt:new Date().toISOString(),
  };
  await setDoc(ref,profile);
  return {uid:user.uid,...profile};
}

async function updateUser(uid,fields){
  const profile=window.currentUserProfile;
  if(!isAdminProfile(profile)) throw new Error("Solo el administrador puede modificar cuentas");
  await setDoc(profileRef(uid),{...fields,updatedAt:new Date().toISOString()},{merge:true});
}
async function setUserActive(uid,active){ return updateUser(uid,{active:!!active}); }

async function login(email,password){ return signInWithEmailAndPassword(auth,email.trim(),password); }
async function logout(){ return signOut(auth); }
async function resetPassword(email){ return sendPasswordResetEmail(auth,email.trim()); }

window.firebaseStore={loadAll,applyChanges,saveAll,setUserActive,updateUser,subscribe,loadUsers,subscribeUsers};
window.firebaseAuth={login,logout,resetPassword};
window.authReady=new Promise(resolve=>{
  onAuthStateChanged(auth,async user=>{
    let profile=null;
    if(user){
      try{
        profile=await ensureUserProfile(user);
        if(profile.active===false){
          window.salsamixAuthNotice="Tu cuenta está en espera. Pide al administrador que la active desde Vendedores.";
          await signOut(auth); user=null; profile=null;
        }
      }catch(error){ console.error("No se pudo cargar el perfil:",error); }
    }
    window.currentFirebaseUser=user;
    window.currentUserProfile=profile;
    window.dispatchEvent(new CustomEvent("salsamix-auth-change",{detail:{user,profile}}));
    resolve({user,profile});
  });
});
window.__resolveFirebaseReady();
