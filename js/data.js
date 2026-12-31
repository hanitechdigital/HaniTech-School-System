import {db} from './firebase.js';
import {DEFAULT_ACADEMIC_YEAR,NEEDS_STUDENT,MAY_HAVE_STUDENT,yearKey,classKey,admissionOf,linkFields} from './links.js';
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

const isLinked = name => NEEDS_STUDENT.includes(name) || MAY_HAVE_STUDENT.includes(name);
const col = (schoolId,name) => collection(db,'schoolData',schoolId,name);
const rec = (schoolId,name,id) => doc(db,'schoolData',schoolId,name,id);

async function currentYear(schoolId){
  const school = await getSchool(schoolId);
  return yearKey(school.academicYear || DEFAULT_ACADEMIC_YEAR);
}

async function findStudent(schoolId,admissionNo){
  if(!admissionNo) return null;
  const s = await getDocs(query(col(schoolId,'students'),where('admissionNo','==',admissionNo),limit(1)));
  return s.docs.length ? {id:s.docs[0].id,...s.docs[0].data()} : null;
}

async function studentsByAdmission(schoolId){
  const s = await getDocs(col(schoolId,'students'));
  return new Map(s.docs.map(d=>[String(d.data().admissionNo||'').trim(),{id:d.id,...d.data()}]));
}

// The enrollment records which class a student was in for a given academic year.
function enrollment(schoolId,yearId,studentId,student){
  return [rec(schoolId,'enrollments',`${yearId}_${studentId}`),
    {studentId,yearId,classId:classKey(student.grade,student.section),grade:student.grade||'',section:student.section||'',updatedAt:serverTimestamp()}];
}

export async function addSchoolRecord(schoolId,name,data){
  if(name === 'students'){
    const admissionNo = String(data.admissionNo||'').trim();
    if(await findStudent(schoolId,admissionNo)) throw new Error(`Admission number "${admissionNo}" is already used.`);
    const yearId = await currentYear(schoolId), ref = doc(col(schoolId,name)), batch = writeBatch(db);
    batch.set(ref,{...data,admissionNo,createdAt:serverTimestamp()});
    batch.set(...enrollment(schoolId,yearId,ref.id,data));
    await batch.commit();
    return ref;
  }
  let links = {};
  if(isLinked(name)){
    const student = await findStudent(schoolId,admissionOf(name,data));
    links = linkFields(name,data,student,await currentYear(schoolId),true);
  }
  return addDoc(col(schoolId,name),{...data,...links,createdAt:serverTimestamp()});
}

export async function updateSchoolRecord(schoolId,name,recordId,data){
  if(name === 'students'){
    const admissionNo = String(data.admissionNo||'').trim();
    const other = await findStudent(schoolId,admissionNo);
    if(other && other.id !== recordId) throw new Error(`Admission number "${admissionNo}" is already used.`);
    const yearId = await currentYear(schoolId), batch = writeBatch(db);
    batch.update(rec(schoolId,name,recordId),{...data,admissionNo,updatedAt:serverTimestamp()});
    batch.set(...enrollment(schoolId,yearId,recordId,data));
    return batch.commit();
  }
  let links = {};
  if(isLinked(name)){
    const student = await findStudent(schoolId,admissionOf(name,data));
    links = linkFields(name,data,student,null,false);
  }
  return updateDoc(rec(schoolId,name,recordId),{...data,...links,updatedAt:serverTimestamp()});
}

export async function deleteSchoolRecord(schoolId,name,recordId){
  if(name === 'students'){
    const batch = writeBatch(db);
    batch.delete(rec(schoolId,name,recordId));
    batch.delete(rec(schoolId,'enrollments',`${await currentYear(schoolId)}_${recordId}`));
    return batch.commit();
  }
  return deleteDoc(rec(schoolId,name,recordId));
}

export async function addSchoolRecordsBatch(schoolId,name,records){
  const yearId = (name === 'students' || isLinked(name)) ? await currentYear(schoolId) : null;
  const students = (name === 'students' || isLinked(name)) ? await studentsByAdmission(schoolId) : null;

  // Check every row before writing any, so a bad row does not leave half an import behind.
  const prepared = records.map((item,i)=>{
    if(name === 'students'){
      const admissionNo = String(item.admissionNo||'').trim();
      if(students.has(admissionNo)) throw new Error(`Row ${i+1}: admission number "${admissionNo}" is already used.`);
      students.set(admissionNo,item);
      return {...item,admissionNo};
    }
    if(!isLinked(name)) return item;
    try{ return {...item,...linkFields(name,item,students.get(admissionOf(name,item)),yearId,true)}; }
    catch(e){ throw new Error(`Row ${i+1}: ${e.message}`); }
  });

  const chunkSize = name === 'students' ? 225 : 450; // each student is two writes
  for(let i=0; i<prepared.length; i+=chunkSize){
    const batch = writeBatch(db);
    for(const item of prepared.slice(i, i+chunkSize)){
      const ref = doc(col(schoolId,name));
      batch.set(ref,{...item,createdAt:serverTimestamp()});
      if(name === 'students') batch.set(...enrollment(schoolId,yearId,ref.id,item));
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
