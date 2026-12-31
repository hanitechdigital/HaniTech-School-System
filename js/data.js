import {db} from './firebase.js';
import {
  collection,doc,getDoc,getDocs,query,where,orderBy,limit,addDoc,updateDoc,deleteDoc,serverTimestamp,writeBatch
} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js';

export const DEFAULT_GRADING_SCALE = [
  { grade: 'A+', min: 90, remark: 'Excellent' },
  { grade: 'A',  min: 85, remark: 'Very Good' },
  { grade: 'B+', min: 80, remark: 'Good' },
  { grade: 'B',  min: 70, remark: 'Satisfactory' },
  { grade: 'C',  min: 60, remark: 'Fair' },
  { grade: 'D',  min: 50, remark: 'Pass' },
  { grade: 'F',  min: 0,  remark: 'Fail' }
];

export const DEFAULT_FEE_PACKAGES = [
  { id: 'tuition', name: 'Tuition Fee', amount: 2500, billingCycle: 'Monthly', grade: 'All Grades', description: 'Regular monthly classroom tuition' },
  { id: 'registration', name: 'Registration Fee', amount: 1000, billingCycle: 'Annual', grade: 'All Grades', description: 'Annual student enrollment & registration' },
  { id: 'transport', name: 'School Transport', amount: 1800, billingCycle: 'Monthly', grade: 'All Grades', description: 'School bus / shuttle service' },
  { id: 'uniform', name: 'School Uniform', amount: 1500, billingCycle: 'One-Time', grade: 'All Grades', description: 'Standard uniform set' },
  { id: 'lab_activity', name: 'Lab & Activities', amount: 800, billingCycle: 'Semester', grade: 'All Grades', description: 'Laboratory, library & co-curricular activities' }
];

export async function getProfile(uid){
  const s = await getDoc(doc(db,'users',uid));
  return s.exists() ? {id:s.id,...s.data()} : null;
}

export async function getSchool(schoolId){
  if(!schoolId) throw new Error('Your account is not assigned to a school. Contact HaniTech.');
  const s = await getDoc(doc(db,'schools',schoolId));
  if(!s.exists()) throw new Error('Your school record could not be found. Contact HaniTech.');
  return {id:s.id,...s.data()};
}

export async function updateSchoolProfile(schoolId,data){
  if(!schoolId) throw new Error('Missing school assignment.');
  const allowed = {
    name: String(data.name||'').trim(),
    email: String(data.email||'').trim().toLowerCase(),
    phone: String(data.phone||'').trim(),
    address: String(data.address||'').trim(),
    logoUrl: String(data.logoUrl||'').trim(),
    updatedAt: serverTimestamp()
  };
  if(!allowed.name) throw new Error('School name is required.');
  if(!allowed.email) throw new Error('School email is required.');
  return updateDoc(doc(db,'schools',schoolId),allowed);
}

export async function updateSchoolSettings(schoolId,settings){
  if(!schoolId) throw new Error('Missing school assignment.');
  const payload = { updatedAt: serverTimestamp() };
  if(settings.academicYear !== undefined) payload.academicYear = String(settings.academicYear).trim();
  if(settings.passMark !== undefined) payload.passMark = Number(settings.passMark) || 50;
  if(Array.isArray(settings.gradingScale)) payload.gradingScale = settings.gradingScale;
  if(Array.isArray(settings.feePackages)) payload.feePackages = settings.feePackages;
  return updateDoc(doc(db,'schools',schoolId),payload);
}

export async function getSchools(){
  const s = await getDocs(query(collection(db,'schools'),orderBy('createdAt','desc'),limit(200)));
  return s.docs.map(d=>({id:d.id,...d.data()}));
}

export async function setSchoolActive(id,active){
  return updateDoc(doc(db,'schools',id),{active,updatedAt:serverTimestamp()});
}

export async function getSchoolCollection(schoolId,name,max=500){
  const s = await getDocs(query(collection(db,'schoolData',schoolId,name),limit(max)));
  return s.docs.map(d=>({id:d.id,...d.data()}));
}

export async function addSchoolRecord(schoolId,name,data){
  return addDoc(collection(db,'schoolData',schoolId,name),{...data,createdAt:serverTimestamp()});
}

export async function updateSchoolRecord(schoolId,name,recordId,data){
  return updateDoc(doc(db,'schoolData',schoolId,name,recordId),{...data,updatedAt:serverTimestamp()});
}

export async function deleteSchoolRecord(schoolId,name,recordId){
  return deleteDoc(doc(db,'schoolData',schoolId,name,recordId));
}

export async function addSchoolRecordsBatch(schoolId,name,records){
  const chunkSize = 450;
  for(let i=0; i<records.length; i+=chunkSize){
    const slice = records.slice(i, i+chunkSize);
    const batch = writeBatch(db);
    for(const item of slice){
      const ref = doc(collection(db,'schoolData',schoolId,name));
      batch.set(ref,{...item,createdAt:serverTimestamp()});
    }
    await batch.commit();
  }
}

export async function getSchoolCounts(schoolId,names=['students','teachers','classes']){
  const out = {};
  for(const n of names){
    const s = await getDocs(query(collection(db,'schoolData',schoolId,n),limit(1000)));
    out[n] = s.size;
  }
  return out;
}

export async function getSchoolUsers(schoolId){
  const s = await getDocs(query(collection(db,'users'),where('schoolId','==',schoolId),limit(500)));
  return s.docs.map(d=>({id:d.id,...d.data()}));
}
