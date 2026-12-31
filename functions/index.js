const {onCall,HttpsError}=require('firebase-functions/v2/https');
const {initializeApp}=require('firebase-admin/app');
const {getAuth}=require('firebase-admin/auth');
const {getFirestore,FieldValue}=require('firebase-admin/firestore');
initializeApp();
const db=getFirestore();
async function requireSuperAdmin(request){if(!request.auth)throw new HttpsError('unauthenticated','Sign in first.');const snap=await db.doc(`users/${request.auth.uid}`).get();const p=snap.data();if(!snap.exists||p.role!=='super_admin'||p.active!==true)throw new HttpsError('permission-denied','Only an active HaniTech Super Admin can perform this action.');}
exports.createSchoolWithAdmin=onCall({region:'us-central1',cors:true},async request=>{
  await requireSuperAdmin(request);
  const d=request.data||{};const required=['name','email','adminName','adminEmail','adminPassword'];for(const k of required){if(typeof d[k]!=='string'||!d[k].trim())throw new HttpsError('invalid-argument',`${k} is required.`)}
  if(d.adminPassword.length<8)throw new HttpsError('invalid-argument','Admin password must be at least 8 characters.');
  const schoolRef=db.collection('schools').doc();let createdUser=null;
  try{
    createdUser=await getAuth().createUser({email:d.adminEmail.trim().toLowerCase(),password:d.adminPassword,displayName:d.adminName.trim(),disabled:false});
    const batch=db.batch();batch.set(schoolRef,{name:d.name.trim(),email:d.email.trim().toLowerCase(),schoolType:d.schoolType||'Elementary & High School (Grade 1–12)',phone:d.phone||'',address:d.address||'',active:true,createdAt:FieldValue.serverTimestamp(),createdBy:request.auth.uid});
    batch.set(db.doc(`users/${createdUser.uid}`),{name:d.adminName.trim(),email:d.adminEmail.trim().toLowerCase(),role:'school_admin',schoolId:schoolRef.id,schoolName:d.name.trim(),active:true,createdAt:FieldValue.serverTimestamp(),mustChangePassword:true});await batch.commit();
    return {schoolId:schoolRef.id,adminUid:createdUser.uid};
  }catch(e){if(createdUser)await getAuth().deleteUser(createdUser.uid).catch(()=>{});if(e instanceof HttpsError)throw e;throw new HttpsError('internal',e.message||'Could not create school.');}
});

// Accounts a School Admin may manage. Admin accounts are only provisioned by HaniTech.
const FAMILY_ROLES=['student','parent'];
const MANAGED_ROLES=['registrar','finance','teacher',...FAMILY_ROLES];
async function requireSchoolAdmin(request){
  if(!request.auth)throw new HttpsError('unauthenticated','Sign in first.');
  const p=(await db.doc(`users/${request.auth.uid}`).get()).data();
  if(!p||p.role!=='school_admin'||p.active!==true||!p.schoolId)throw new HttpsError('permission-denied','Only an active School Admin can manage accounts.');
  const school=(await db.doc(`schools/${p.schoolId}`).get()).data();
  if(!school||school.active!==true)throw new HttpsError('permission-denied','This school account is deactivated.');
  return p;
}
exports.createSchoolUser=onCall({region:'us-central1',cors:true},async request=>{
  const admin=await requireSchoolAdmin(request);
  const d=request.data||{};for(const k of ['name','email','role','password']){if(typeof d[k]!=='string'||!d[k].trim())throw new HttpsError('invalid-argument',`${k} is required.`)}
  if(!MANAGED_ROLES.includes(d.role))throw new HttpsError('invalid-argument','Role must be registrar, finance, teacher, student or parent.');
  if(d.password.length<8)throw new HttpsError('invalid-argument','Password must be at least 8 characters.');
  const email=d.email.trim().toLowerCase(),name=d.name.trim();let user;
  // Family accounts are tied to students by admission number.
  const studentIds=[];
  if(FAMILY_ROLES.includes(d.role)){
    const numbers=String(d.admissionNos||'').split(',').map(x=>x.trim()).filter(Boolean);
    if(!numbers.length||numbers.length>(d.role==='student'?1:10))throw new HttpsError('invalid-argument',d.role==='student'?'Enter one admission number.':'Enter 1 to 10 admission numbers.');
    for(const n of numbers){
      const found=await db.collection(`schoolData/${admin.schoolId}/students`).where('admissionNo','==',n).limit(1).get();
      if(found.empty)throw new HttpsError('not-found',`No student has admission number "${n}".`);
      studentIds.push(found.docs[0].id);
    }
  }
  try{user=await getAuth().createUser({email,password:d.password,displayName:name});}
  catch(e){
    if(e.code==='auth/email-already-exists')throw new HttpsError('already-exists','An account with this email already exists.');
    if(e.code==='auth/invalid-email')throw new HttpsError('invalid-argument','Email address is not valid.');
    throw new HttpsError('internal','Could not create the account.');
  }
  try{
    await db.doc(`users/${user.uid}`).set({name,email,role:d.role,schoolId:admin.schoolId,...(studentIds.length?{studentIds}:{}),schoolName:admin.schoolName||'',active:true,createdAt:FieldValue.serverTimestamp(),createdBy:request.auth.uid,mustChangePassword:true});
  }catch(e){await getAuth().deleteUser(user.uid).catch(()=>{});throw new HttpsError('internal','Could not create the account.');}
  return {uid:user.uid};
});
exports.setSchoolUserActive=onCall({region:'us-central1',cors:true},async request=>{
  const admin=await requireSchoolAdmin(request);
  const d=request.data||{};
  if(typeof d.uid!=='string'||!d.uid||d.uid.includes('/')||typeof d.active!=='boolean')throw new HttpsError('invalid-argument','uid and active are required.');
  const ref=db.doc(`users/${d.uid}`),p=(await ref.get()).data();
  if(!p||p.schoolId!==admin.schoolId||!MANAGED_ROLES.includes(p.role))throw new HttpsError('permission-denied','You can only manage accounts in your own school.');
  // The profile flag is what the security rules check, so change it first when disabling.
  if(!d.active)await ref.update({active:false,updatedAt:FieldValue.serverTimestamp()});
  await getAuth().updateUser(d.uid,{disabled:!d.active});
  if(d.active)await ref.update({active:true,updatedAt:FieldValue.serverTimestamp()});
  return {uid:d.uid,active:d.active};
});
exports.setTeacherClasses=onCall({region:'us-central1',cors:true},async request=>{
  const admin=await requireSchoolAdmin(request);
  const d=request.data||{};
  // 30 is the most values a Firestore "in" query accepts.
  if(typeof d.uid!=='string'||!d.uid||d.uid.includes('/')||!Array.isArray(d.classIds)||d.classIds.length>30||!d.classIds.every(c=>typeof c==='string'&&c))throw new HttpsError('invalid-argument','Choose a teacher and at most 30 classes.');
  const subjects=d.subjects===undefined?null:d.subjects;
  if(subjects!==null&&(!Array.isArray(subjects)||subjects.length>30||!subjects.every(x=>typeof x==='string'&&x.trim()&&x.length<=100)))throw new HttpsError('invalid-argument','Choose at most 30 subjects.');
  const ref=db.doc(`users/${d.uid}`),p=(await ref.get()).data();
  if(!p||p.schoolId!==admin.schoolId||p.role!=='teacher')throw new HttpsError('permission-denied','You can only assign classes to teachers in your own school.');
  await ref.update({classIds:[...new Set(d.classIds)],...(subjects&&{subjects:[...new Set(subjects.map(x=>x.trim()))]}),updatedAt:FieldValue.serverTimestamp()});
  return {uid:d.uid};
});
const {summarize,yearKey}=require('./rankings');
exports.calculateRankings=onCall({region:'us-central1',cors:true,timeoutSeconds:300,memory:'512MiB'},async request=>{
  const admin=await requireSchoolAdmin(request);
  const root=`schoolData/${admin.schoolId}`;
  const yearId=yearKey((await db.doc(`schools/${admin.schoolId}`).get()).data().academicYear);
  const [students,results,old]=await Promise.all([
    db.collection(`${root}/students`).get(),
    db.collection(`${root}/results`).where('yearId','==',yearId).get(),
    db.collection(`${root}/summaries`).where('yearId','==',yearId).get()
  ]);
  const summaries=summarize(students.docs.map(d=>({...d.data(),id:d.id})),results.docs.map(d=>d.data()));
  const writer=db.bulkWriter(),kept=new Set();
  for(const s of summaries){const id=`${yearId}_${s.studentId}`;kept.add(id);writer.set(db.doc(`${root}/summaries/${id}`),{...s,yearId,calculatedAt:FieldValue.serverTimestamp()});}
  // Students who no longer have results must not keep an old rank.
  for(const d of old.docs)if(!kept.has(d.id))writer.delete(d.ref);
  await writer.close();
  return {students:summaries.length};
});

// Replaces a temporary password. The flag is cleared only here, after the password really changed.
exports.changeTemporaryPassword=onCall({region:'us-central1',cors:true},async request=>{
  if(!request.auth)throw new HttpsError('unauthenticated','Sign in first.');
  const password=request.data&&request.data.password;
  if(typeof password!=='string'||password.length<8)throw new HttpsError('invalid-argument','Password must be at least 8 characters.');
  const ref=db.doc(`users/${request.auth.uid}`),p=(await ref.get()).data();
  if(!p||p.active!==true||p.mustChangePassword!==true)throw new HttpsError('failed-precondition','No password change is required.');
  await getAuth().updateUser(request.auth.uid,{password});
  await ref.update({mustChangePassword:false,updatedAt:FieldValue.serverTimestamp()});
  return {ok:true};
});

// Students and parents never read school collections directly: this returns only their own students' records.
exports.myPortal=onCall({region:'us-central1',cors:true},async request=>{
  if(!request.auth)throw new HttpsError('unauthenticated','Sign in first.');
  const p=(await db.doc(`users/${request.auth.uid}`).get()).data();
  if(!p||p.active!==true||!FAMILY_ROLES.includes(p.role)||p.mustChangePassword===true)throw new HttpsError('permission-denied','Not available for this account.');
  const school=(await db.doc(`schools/${p.schoolId}`).get()).data();
  if(!school||school.active!==true)throw new HttpsError('permission-denied','This school account is deactivated.');
  const root=`schoolData/${p.schoolId}`,yearId=yearKey(school.academicYear);
  const own=async(name,id)=>(await db.collection(`${root}/${name}`).where('studentId','==',id).get()).docs.map(d=>d.data()).filter(x=>x.yearId===yearId);
  const students=await Promise.all((p.studentIds||[]).slice(0,10).map(async id=>{
    const s=(await db.doc(`${root}/students/${id}`).get()).data();
    if(!s)return null;
    const [results,payments,summary,sheets]=await Promise.all([
      own('results',id),own('payments',id),
      db.doc(`${root}/summaries/${yearId}_${id}`).get(),
      db.collection(`${root}/attendance`).where('classId','==',s.classId||'-').get()
    ]);
    const attendance={Present:0,Absent:0,Late:0,Excused:0};
    for(const d of sheets.docs){const x=d.data(),e=x.entries&&x.entries[id];if(e&&x.yearId===yearId&&e.status in attendance)attendance[e.status]++;}
    const rank=summary.data()&&summary.data().ALL;
    return {fullName:s.fullName||'',admissionNo:s.admissionNo||'',grade:s.grade||'',section:s.section||'',attendance,
      rank:rank?{avg:rank.avg,sectionRank:rank.sectionRank,gradeRank:rank.gradeRank,schoolRank:rank.schoolRank}:null,
      results:results.map(r=>({subject:r.subject||'',semester:r.semester||'',exam:r.exam||'',score:r.score,maxScore:r.maxScore})),
      payments:payments.map(x=>({date:x.date||'',feeType:x.feeType||'',period:x.period||'',amount:x.amount||0,balance:x.balance||0}))};
  }));
  return {schoolName:school.name||'',students:students.filter(Boolean)};
});
