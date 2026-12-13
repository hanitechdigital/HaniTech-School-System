// Run once from the project root after placing your Firebase service account JSON at ./service-account.json.
// npm install firebase-admin (in a temporary setup folder or project root)
import { initializeApp, cert } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import fs from 'node:fs';
const serviceAccount=JSON.parse(fs.readFileSync('./service-account.json','utf8'));
initializeApp({credential:cert(serviceAccount)});
const auth=getAuth(),db=getFirestore();
const email=process.env.SUPER_ADMIN_EMAIL;
const password=process.env.SUPER_ADMIN_PASSWORD;
const name=process.env.SUPER_ADMIN_NAME||'HaniTech Super Admin';
if(!email||!password||password.length<12)throw new Error('Set SUPER_ADMIN_EMAIL and a SUPER_ADMIN_PASSWORD of at least 12 characters.');
let user;try{user=await auth.getUserByEmail(email)}catch{user=await auth.createUser({email,password,displayName:name})}
await db.doc(`users/${user.uid}`).set({name,email,role:'super_admin',active:true,createdAt:FieldValue.serverTimestamp()},{merge:true});
console.log(`Super Admin profile created for ${email}; UID: ${user.uid}`);
