import {auth} from './firebase.js';
import {signInWithEmailAndPassword,sendPasswordResetEmail,signOut,onAuthStateChanged} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import {getProfile,getSchool} from './data.js';
export const login=(email,password)=>signInWithEmailAndPassword(auth,email,password);
export const logout=()=>signOut(auth);
export const sendReset=email=>sendPasswordResetEmail(auth,email);

function withTimeout(promise, ms, label){
  let timer;
  const timeout = new Promise((_, reject)=>{
    timer = setTimeout(()=>reject(new Error(`${label} timed out. Please check your connection and try again.`)), ms);
  });
  return Promise.race([promise, timeout]).finally(()=>clearTimeout(timer));
}

export function watchSession(callback){
  return onAuthStateChanged(auth, async user=>{
    if(!user) return callback(null, null);
    try{
      const profile = await withTimeout(getProfile(user.uid), 12000, 'Loading profile');
      if(!profile || profile.active !== true){
        await signOut(auth).catch(()=>{});
        return callback(null, new Error('Your account is inactive or its user profile is missing. Contact your school administrator.'));
      }
      if(profile.role !== 'super_admin'){
        const school = await withTimeout(getSchool(profile.schoolId), 12000, 'Loading school');
        if(school.active === false){
          await signOut(auth).catch(()=>{});
          return callback(null, new Error('This school account has been deactivated. Contact HaniTech.'));
        }
      }
      callback({user, profile}, null);
    }catch(e){
      callback(null, e);
    }
  });
}
