import {db} from './firebase.js';
import {collection,doc,getDoc,getDocs,query,where,orderBy,limit,addDoc,updateDoc,serverTimestamp} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';
export async function getProfile(uid){const s=await getDoc(doc(db,'users',uid));return s.exists()?{id:s.id,...s.data()}:null}
export async function getSchools(){const s=await getDocs(query(collection(db,'schools'),orderBy('createdAt','desc'),limit(100)));return s.docs.map(d=>({id:d.id,...d.data()}))}
export async function createSchool(data){return addDoc(collection(db,'schools'),{...data,active:true,createdAt:serverTimestamp()})}
export async function setSchoolActive(id,active){return updateDoc(doc(db,'schools',id),{active,updatedAt:serverTimestamp()})}
export async function getSchoolCollection(schoolId,name){const s=await getDocs(query(collection(db,'schoolData',schoolId,name),limit(100)));return s.docs.map(d=>({id:d.id,...d.data()}))}
export async function addSchoolRecord(schoolId,name,data){return addDoc(collection(db,'schoolData',schoolId,name),{...data,createdAt:serverTimestamp()})}
export async function getSchoolCounts(schoolId){const names=['students','teachers','classes'];const out={};for(const n of names){const s=await getDocs(query(collection(db,'schoolData',schoolId,n),limit(500)));out[n]=s.size}return out}
