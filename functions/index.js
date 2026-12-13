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
