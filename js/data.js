import {db} from './firebase.js';
import {DEFAULT_ACADEMIC_YEAR,NEEDS_STUDENT,MAY_HAVE_STUDENT,yearKey,classKey,admissionOf,linkFields,sheetId,attendanceRows} from './links.js';
import {
  collection,doc,getDoc,getDocs,query,where,orderBy,limit,addDoc,updateDoc,deleteDoc,serverTimestamp,writeBatch,deleteField,startAfter,startAt,endAt,getCountFromServer,getAggregateFromServer,sum,count,arrayUnion,arrayRemove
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
  if(settings.payrollSettings) payload.payrollSettings = settings.payrollSettings;
  return updateDoc(doc(db,'schools',schoolId),payload);
}

export async function getSchools(){
  const s = await getDocs(query(collection(db,'schools'),orderBy('createdAt','desc'),limit(200)));
  return s.docs.map(d=>({id:d.id,...d.data()}));
}

export async function setSchoolActive(id,active){
  return updateDoc(doc(db,'schools',id),{active,updatedAt:serverTimestamp()});
}

// Set at sign-in for teachers: the class ids they may see. null means no restriction.
let classScope = null;
export function setClassScope(classIds){ classScope = classIds; }
const CLASS_SCOPED = ['students','attendance','results'];

export async function getSchoolCollection(schoolId,name,max=500){
  const base = collection(db,'schoolData',schoolId,name);
  // When the limit is reached, keep the latest attendance rather than the oldest.
  const newest = name==='attendance' ? [orderBy('date','desc')] : [];
  const queries = classScope && CLASS_SCOPED.includes(name)
    ? (classScope.length ? [query(base,where('classId','in',classScope.slice(0,30)),...newest,limit(max))] : [])
    : [query(base,...newest,...(max?[limit(max)]:[]))];
  const snaps = await Promise.all(queries.map(q=>getDocs(q)));
  return snaps.flatMap(s=>s.docs.flatMap(d=>name==='attendance' ? attendanceRows(d.id,d.data()) : [{id:d.id,...d.data()}]));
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
  // A teacher may only query their own classes, so search within those.
  if(classScope) return (await getSchoolCollection(schoolId,'students',2000)).find(x=>String(x.admissionNo||'').trim()===admissionNo) || null;
  const s = await getDocs(query(col(schoolId,'students'),where('admissionNo','==',admissionNo),limit(1)));
  return s.docs.length ? {id:s.docs[0].id,...s.docs[0].data()} : null;
}

async function studentsByAdmission(schoolId){
  const list = classScope
    ? await getSchoolCollection(schoolId,'students',2000)
    : (await getDocs(col(schoolId,'students'))).docs.map(d=>({id:d.id,...d.data()}));
  return new Map(list.map(s=>[String(s.admissionNo||'').trim(),s]));
}

// A student's attendance goes into their class sheet for that day. Saving again overwrites their status.
function sheetWrites(schoolId,records){
  const sheets = new Map(), singles = [];
  for(const r of records){
    if(!r.studentId || !r.classId || !r.date){ singles.push(r); continue; }
    const id = sheetId(r.date,r.classId);
    if(!sheets.has(id)) sheets.set(id,{date:r.date,classId:r.classId,yearId:r.yearId,grade:r.grade||'',section:r.section||'',entries:{}});
    sheets.get(id).entries[r.studentId] = {personName:r.personName||'',personId:r.personId||'',status:r.status};
  }
  return {singles, sheets:[...sheets].map(([id,data])=>[rec(schoolId,'attendance',id),{...data,updatedAt:serverTimestamp()},{merge:true}])};
}

// Adds or removes students on a class roster. The security rules check attendance against it.
const roster = (schoolId,classId,change,ids) =>
  [rec(schoolId,'rosters',classId),{studentIds:change(...ids),updatedAt:serverTimestamp()},{merge:true}];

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
    batch.set(ref,{...data,admissionNo,classId:classKey(data.grade,data.section),createdAt:serverTimestamp()});
    batch.set(...enrollment(schoolId,yearId,ref.id,data));
    const classId = classKey(data.grade,data.section);
    if(classId) batch.set(...roster(schoolId,classId,arrayUnion,[ref.id]));
    await batch.commit();
    return ref;
  }
  let links = {};
  if(isLinked(name)){
    const student = await findStudent(schoolId,admissionOf(name,data));
    links = linkFields(name,data,student,await currentYear(schoolId),true);
  }
  if(name === 'attendance'){
    const {sheets} = sheetWrites(schoolId,[{...data,...links}]);
    if(sheets.length){
      const [ref,sheet,options] = sheets[0], batch = writeBatch(db);
      batch.set(ref,sheet,options);
      await batch.commit();
      return {id:`${ref.id}::${links.studentId}`};
    }
  }
  return addDoc(col(schoolId,name),{...data,...links,createdAt:serverTimestamp()});
}

export async function updateSchoolRecord(schoolId,name,recordId,data){
  if(name === 'students'){
    const admissionNo = String(data.admissionNo||'').trim();
    const other = await findStudent(schoolId,admissionNo);
    if(other && other.id !== recordId) throw new Error(`Admission number "${admissionNo}" is already used.`);
    const yearId = await currentYear(schoolId), batch = writeBatch(db);
    batch.update(rec(schoolId,name,recordId),{...data,admissionNo,classId:classKey(data.grade,data.section),updatedAt:serverTimestamp()});
    batch.set(...enrollment(schoolId,yearId,recordId,data));
    const classId = classKey(data.grade,data.section);
    const before = (await getDoc(rec(schoolId,name,recordId))).data()?.classId;
    if(before && before !== classId) batch.set(...roster(schoolId,before,arrayRemove,[recordId]));
    if(classId) batch.set(...roster(schoolId,classId,arrayUnion,[recordId]));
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
    const before = (await getDoc(rec(schoolId,name,recordId))).data()?.classId;
    if(before) batch.set(...roster(schoolId,before,arrayRemove,[recordId]));
    batch.delete(rec(schoolId,name,recordId));
    batch.delete(rec(schoolId,'enrollments',`${await currentYear(schoolId)}_${recordId}`));
    return batch.commit();
  }
  if(name === 'attendance' && recordId.includes('::')){
    const [sheet,studentId] = recordId.split('::');
    return updateDoc(rec(schoolId,name,sheet),{[`entries.${studentId}`]:deleteField(),updatedAt:serverTimestamp()});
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
      return {...item,admissionNo,classId:classKey(item.grade,item.section)};
    }
    if(!isLinked(name)) return item;
    try{ return {...item,...linkFields(name,item,students.get(admissionOf(name,item)),yearId,true)}; }
    catch(e){ throw new Error(`Row ${i+1}: ${e.message}`); }
  });

  if(name === 'attendance'){
    const {sheets,singles} = sheetWrites(schoolId,prepared);
    const writes = [...sheets, ...singles.map(item=>[doc(col(schoolId,name)),{...item,createdAt:serverTimestamp()}])];
    for(let i=0; i<writes.length; i+=450){
      const batch = writeBatch(db);
      for(const w of writes.slice(i,i+450)) batch.set(...w);
      await batch.commit();
    }
    return;
  }

  // Each student is two writes. For teachers the rules read one student per row, and a batch
  // allows 20 such reads, so their batches are small.
  const chunkSize = name === 'students' ? 160 : classScope ? 15 : 450;
  for(let i=0; i<prepared.length; i+=chunkSize){
    const batch = writeBatch(db), joined = new Map();
    for(const item of prepared.slice(i, i+chunkSize)){
      const ref = doc(col(schoolId,name));
      batch.set(ref,{...item,createdAt:serverTimestamp()});
      if(name === 'students'){
        batch.set(...enrollment(schoolId,yearId,ref.id,item));
        if(item.classId) joined.set(item.classId,[...(joined.get(item.classId)||[]),ref.id]);
      }
    }
    for(const [classId,ids] of joined) batch.set(...roster(schoolId,classId,arrayUnion,ids));
    await batch.commit();
  }
}

// Writes records under chosen IDs, so preparing the same thing twice updates it instead of duplicating.
export async function saveRecords(schoolId,name,records){
  for(let i=0;i<records.length;i+=400){
    const batch = writeBatch(db);
    for(const r of records.slice(i,i+400)) batch.set(doc(col(schoolId,name),r.id),{...r.data,updatedAt:serverTimestamp()},{merge:true});
    await batch.commit();
  }
}

export async function getSchoolCounts(schoolId,names=['students','teachers','classes']){
  const out = {};
  for(const n of names){
    // Count on the server, without downloading the records.
    const base = col(schoolId,n);
    if(classScope && CLASS_SCOPED.includes(n) && !classScope.length){ out[n] = 0; continue; }
    const q = classScope && CLASS_SCOPED.includes(n) ? query(base,where('classId','in',classScope.slice(0,30))) : base;
    out[n] = (await getCountFromServer(q)).data().count;
  }
  return out;
}

// Staff are listed in full; family accounts can number thousands, so they are found by email.
export async function getSchoolUsers(schoolId,email=''){
  const filter = email ? where('email','==',email) : where('role','in',['school_admin','registrar','finance','teacher']);
  const s = await getDocs(query(collection(db,'users'),where('schoolId','==',schoolId),filter,limit(500)));
  return s.docs.map(d=>({id:d.id,...d.data()}));
}

// Records matching every given field, e.g. one class or one student.
export async function getWhere(schoolId,name,filters){
  const conditions = Object.entries(filters).map(([field,value])=>where(field,'==',value));
  const s = await getDocs(query(col(schoolId,name),...conditions));
  return s.docs.flatMap(d=>name==='attendance' ? attendanceRows(d.id,d.data()) : [{id:d.id,...d.data()}]);
}

export const PAGE_SIZE = 50;

// The class condition for a student query; null means a teacher has nothing to see.
function classCondition(classId){
  if(classId) return [where('classId','==',classId)];
  if(!classScope) return [];
  return classScope.length ? [where('classId','in',classScope.slice(0,30))] : null;
}

// One page of students in name order. Pass the returned cursor to get the next page.
export async function getStudentsPage(schoolId,{classId='',cursor=null}={}){
  const conditions = classCondition(classId);
  if(!conditions) return {rows:[],cursor:null};
  const s = await getDocs(query(col(schoolId,'students'),...conditions,orderBy('fullName'),...(cursor?[startAfter(cursor)]:[]),limit(PAGE_SIZE)));
  return {rows:s.docs.map(d=>({id:d.id,...d.data()})), cursor:s.docs.length===PAGE_SIZE ? s.docs.at(-1) : null};
}

// Finds students by the start of their name, or by exact admission number.
export async function searchStudents(schoolId,term,classId=''){
  const conditions = classCondition(classId);
  if(!conditions) return [];
  const name = term.charAt(0).toUpperCase() + term.slice(1);
  const [byName,byNumber] = await Promise.all([
    getDocs(query(col(schoolId,'students'),...conditions,orderBy('fullName'),startAt(name),endAt(name+'\uf8ff'),limit(PAGE_SIZE))),
    // A teacher's admission numbers are matched within their classes, which the rules require.
    getDocs(query(col(schoolId,'students'),...conditions,where('admissionNo','==',term),limit(1)))
  ]);
  return [...new Map([...byNumber.docs,...byName.docs].map(d=>[d.id,{id:d.id,...d.data()}])).values()];
}

// Every record dated within [from, to] (YYYY-MM-DD), newest first.
export async function getBetween(schoolId,name,from,to){
  const scoped = classScope && CLASS_SCOPED.includes(name);
  if(scoped && !classScope.length) return [];
  const s = await getDocs(query(col(schoolId,name),...(scoped?[where('classId','in',classScope.slice(0,30))]:[]),
    where('date','>=',from),where('date','<=',to),orderBy('date','desc')));
  return s.docs.flatMap(d=>name==='attendance' ? attendanceRows(d.id,d.data()) : [{id:d.id,...d.data()}]);
}

// Record count and total amount, added up on the server.
export async function getTotals(schoolId,name,filters={}){
  const conditions = Object.entries(filters).map(([field,value])=>where(field,'==',value));
  const s = await getAggregateFromServer(query(col(schoolId,name),...conditions),{records:count(),total:sum('amount')});
  return s.data();
}

export async function getTopSummaries(schoolId,yearId,max=15){
  const s = await getDocs(query(col(schoolId,'summaries'),where('yearId','==',yearId),orderBy('ALL.schoolRank.rank'),limit(max)));
  return s.docs.map(d=>d.data());
}

export async function findStudentByAdmission(schoolId,admissionNo){
  return findStudent(schoolId,String(admissionNo||'').trim());
}

// Year-end move for one class. `moves` is [{id, target}]: target is the class moved to (the same class for a
// repeater) or null for a student who graduates. Results of the finished year are left as they are.
export async function promoteStudents(schoolId,{yearId,nextYearId,fromClassId,moves}){
  for(let i=0;i<moves.length;i+=100){
    const batch = writeBatch(db);
    for(const {id,target} of moves.slice(i,i+100)){
      const classId = target ? classKey(target.grade,target.section) : '';
      batch.update(rec(schoolId,'students',id),{
        ...(target ? {grade:target.grade,section:target.section} : {graduated:true}),
        classId, promotedFrom:yearId, previousClassId:fromClassId, updatedAt:serverTimestamp()
      });
      if(classId!==fromClassId){
        batch.set(...roster(schoolId,fromClassId,arrayRemove,[id]));
        if(classId) batch.set(...roster(schoolId,classId,arrayUnion,[id]));
      }
      if(target) batch.set(...enrollment(schoolId,nextYearId,id,target));
    }
    await batch.commit();
  }
}
