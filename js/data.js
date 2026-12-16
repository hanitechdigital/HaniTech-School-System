import {db} from './firebase.js';
import {collection,doc,getDoc,getDocs,query,where,orderBy,limit,addDoc,updateDoc,serverTimestamp} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';
export async function getProfile(uid){const s=await getDoc(doc(db,'users',uid));return s.exists()?{id:s.id,...s.data()}:null}
export async function getSchool(schoolId){if(!schoolId)throw new Error('Your account is not assigned to a school. Contact HaniTech.');const s=await getDoc(doc(db,'schools',schoolId));if(!s.exists())throw new Error('Your school record could not be found. Contact HaniTech.');return {id:s.id,...s.data()}}
export async function updateSchoolProfile(schoolId,data){if(!schoolId)throw new Error('Missing school assignment.');const allowed={name:String(data.name||'').trim(),email:String(data.email||'').trim().toLowerCase(),phone:String(data.phone||'').trim(),address:String(data.address||'').trim(),logoUrl:String(data.logoUrl||'').trim(),updatedAt:serverTimestamp()};if(!allowed.name)throw new Error('School name is required.');if(!allowed.email)throw new Error('School email is required.');return updateDoc(doc(db,'schools',schoolId),allowed)}
export async function getSchools(){const s=await getDocs(query(collection(db,'schools'),orderBy('createdAt','desc'),limit(100)));return s.docs.map(d=>({id:d.id,...d.data()}))}
export async function createSchool(data){return addDoc(collection(db,'schools'),{...data,active:true,createdAt:serverTimestamp()})}
export async function setSchoolActive(id,active){return updateDoc(doc(db,'schools',id),{active,updatedAt:serverTimestamp()})}
export async function getSchoolCollection(schoolId,name){const s=await getDocs(query(collection(db,'schoolData',schoolId,name),limit(100)));return s.docs.map(d=>({id:d.id,...d.data()}))}
export async function addSchoolRecord(schoolId,name,data){return addDoc(collection(db,'schoolData',schoolId,name),{...data,createdAt:serverTimestamp()})}
export async function getSchoolCounts(schoolId){const names=['students','teachers','classes'];const out={};for(const n of names){const s=await getDocs(query(collection(db,'schoolData',schoolId,n),limit(500)));out[n]=s.size}return out}
