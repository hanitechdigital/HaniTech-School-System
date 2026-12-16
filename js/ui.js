export const $=(s,root=document)=>root.querySelector(s);
export function toast(message){
  const root=$('#toast-root');
  const el=document.createElement('div');
  el.className='toast';
  el.textContent=message;
  root.append(el);
  setTimeout(()=>el.remove(),3200);
}
export function escapeHTML(value=''){
  return String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
export function modal(title,body,{wide=false,saveLabel='Save',hideSave=false,extraButtons=''}={}){
  const wrap=document.createElement('div');
  wrap.className='modal-backdrop';
  wrap.innerHTML=`<section class="modal ${wide?'wide':''}">
    <h3>${escapeHTML(title)}</h3>
    ${body}
    <div class="modal-actions no-print">
      <button class="btn secondary" type="button" data-close>Close</button>
      ${extraButtons}
      ${hideSave?'':`<button class="btn" type="button" data-save>${escapeHTML(saveLabel)}</button>`}
    </div>
  </section>`;
  document.body.append(wrap);
  wrap.addEventListener('click',e=>{
    if(e.target===wrap||e.target.closest('[data-close]')) wrap.remove();
  });
  return {
    root:wrap,
    close:()=>wrap.remove(),
    save:wrap.querySelector('[data-save]')
  };
}
