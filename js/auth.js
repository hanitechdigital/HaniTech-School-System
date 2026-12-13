import {auth} from './firebase.js';
import {signInWithEmailAndPassword,signOut,onAuthStateChanged} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js';
import {getProfile} from './data.js';
export const login=(email,password)=>signInWithEmailAndPassword(auth,email,password);
export const logout=()=>signOut(auth);
export function watchSession(callback){return onAuthStateChanged(auth,async user=>{if(!user)return callback(null,null);try{const profile=await getProfile(user.uid);if(!profile||profile.active!==true){await signOut(auth);return callback(null,new Error('Your account is inactive or its user profile is missing. Contact your school administrator.'))}callback({user,profile},null)}catch(e){callback(null,e)}})}
