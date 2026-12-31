// Student and teacher photos are compressed in the browser and kept in Firebase Storage.
// The record stores only the link.
import {app} from './firebase.js';
import {getStorage,ref,uploadString,getDownloadURL,deleteObject} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-storage.js';

const storage = getStorage(app);
export const isNewPhoto = photo => String(photo||'').startsWith('data:');

export async function uploadPhoto(schoolId,kind,dataUrl){
  const file = ref(storage,`schools/${schoolId}/${kind}/${Date.now()}-${crypto.getRandomValues(new Uint32Array(2)).join('')}.jpg`);
  await uploadString(file,dataUrl,'data_url',{contentType:'image/jpeg',cacheControl:'private,max-age=31536000'});
  return getDownloadURL(file);
}

// Removes a replaced photo so it stops taking space. Older photos saved inside records are skipped.
export async function removePhoto(url){
  if(!String(url||'').startsWith('https://firebasestorage.')) return;
  await deleteObject(ref(storage,url)).catch(e=>console.warn('Could not delete old photo',e));
}
