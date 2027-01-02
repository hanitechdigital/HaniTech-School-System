// Payroll: staff salaries, one record per person per month, payslips and export.
import {$,toast,escapeHTML,modal} from './ui.js';
import {getSchool,getSchoolCollection,addSchoolRecord,updateSchoolRecord,deleteSchoolRecord,getWhere,saveRecords,updateSchoolSettings} from './data.js';
import {DEFAULT_PAYROLL_SETTINGS,ETH_MONTHS,GREG_MONTHS,computePay} from './payroll-calc.js';

let view = {tab:'month', year:null, month:null, calendar:null};
let months = GREG_MONTHS;

function ethiopianToday(){
  const parts = new Intl.DateTimeFormat('en-u-ca-ethiopic',{year:'numeric',month:'numeric'}).formatToParts(new Date());
  const get = type => Number.parseInt(parts.find(p=>p.type===type || (type==='year' && p.type==='relatedYear'))?.value,10);
  return {year:get('year')||new Date().getFullYear()-8, month:Math.min(get('month')||1,12)};
}
const num = v => Number(v||0).toLocaleString('en-US',{minimumFractionDigits:2,maximumFractionDigits:2});
const monthKey = () => `${view.year}-${String(view.month).padStart(2,'0')}`;
const monthLabel = () => `${months[view.month-1]} ${view.year}`;
const currentMonth = calendar => calendar==='ethiopian' ? ethiopianToday() : {year:new Date().getFullYear(), month:new Date().getMonth()+1};

export async function payrollPage(root,ctx){
  const {schoolId,welcome,allow,isAdmin} = ctx;
  const school = await getSchool(schoolId);
  const calendar = school.payrollSettings?.calendar || DEFAULT_PAYROLL_SETTINGS.calendar;
  months = calendar==='ethiopian' ? ETH_MONTHS : GREG_MONTHS;
  if(view.calendar!==calendar) Object.assign(view,currentMonth(calendar),{calendar});
  const key = monthKey();
  const [staff,records] = await Promise.all([
    getSchoolCollection(schoolId,'staff',1000),
    getWhere(schoolId,'payroll',{monthKey:key})
  ]);
  const settings = {...DEFAULT_PAYROLL_SETTINGS,...(school.payrollSettings ? {...school.payrollSettings, brackets:school.payrollSettings.brackets.map(b=>[b.limit,b.rate])} : {})};
  const reload = () => payrollPage(root,ctx);
  const byName = (a,b)=>String(a.fullName||a.staffName||'').localeCompare(String(b.fullName||b.staffName||''));
  staff.sort(byName); records.sort(byName);
  const total = field => records.reduce((sum,r)=>sum+Number(r[field]||0),0);

  root.innerHTML = welcome('Payroll','Staff salaries, income tax, pension and payslips.',
    `<div class="actions">${isAdmin?'<button class="btn secondary" id="pay-rates">⚙ Payroll settings</button>':''}</div>`) +
  `<div class="toolbar">
    <button class="btn small ${view.tab==='month'?'dark':'secondary'}" data-ptab="month">Monthly payroll</button>
    <button class="btn small ${view.tab==='staff'?'dark':'secondary'}" data-ptab="staff">Staff & salaries (${staff.length})</button>
  </div><div id="pay-view"></div>`;
  root.querySelectorAll('[data-ptab]').forEach(b=>b.onclick=()=>{ view.tab=b.dataset.ptab; reload().catch(e=>toast(e.message)); });
  if($('#pay-rates')) $('#pay-rates').onclick = ()=>ratesModal();

  const table = (heads,rows,empty)=>`<div class="table-wrap"><table><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')||`<tr><td colspan="${heads.length}" class="empty">${empty}</td></tr>`}</tbody></table></div>`;
  if(view.tab==='staff') drawStaff(); else drawMonth();

  function drawMonth(){
    $('#pay-view').innerHTML = `<div class="card">
      <div class="toolbar">
        <select class="filter-select" id="pay-month">${months.map((m,i)=>`<option value="${i+1}" ${i+1===view.month?'selected':''}>${m}</option>`).join('')}</select>
        <input class="search" id="pay-year" type="number" min="2000" max="2100" value="${view.year}" style="max-width:110px">
        ${allow('c','payroll')?`<button class="btn" id="pay-prepare">Prepare / update payroll</button>`:''}
        ${records.length?'<button class="btn secondary" id="pay-export">⬇ Excel</button>':''}
      </div>
      ${records.length?`<p>Net to pay <b>${num(total('netPay'))}</b> · Income tax <b>${num(total('tax'))}</b> · Pension (employee + employer) <b>${num(total('pension')+total('employerPension'))}</b> · Total cost <b>${num(total('amount'))} ETB</b></p>`:''}
      ${table(['Staff','Basic','Allowance','Tax','Pension','Other','Net pay','Status','Actions'], records.map(r=>`<tr>
        <td><b>${escapeHTML(r.staffName||'—')}</b></td><td>${num(r.basicSalary)}</td><td>${num(r.allowance)}</td>
        <td>${num(r.tax)}</td><td>${num(r.pension)}</td>
        <td>${num(r.otherDeductions)}${r.deductionNote?`<div class="hint">${escapeHTML(r.deductionNote)}</div>`:''}</td>
        <td><b>${num(r.netPay)}</b></td>
        <td><span class="pill ${r.status==='Paid'?'':'info'}">${escapeHTML(r.status||'Pending')}</span></td>
        <td class="actions">
          ${r.status!=='Paid'&&allow('u','payroll')?`<button class="btn secondary small" data-deduct="${r.id}">Deduct</button><button class="btn small" data-paid="${r.id}">Mark paid</button>`:''}
          <button class="btn secondary small" data-slip="${r.id}">Payslip</button>
          ${allow('d','payroll')?`<button class="btn danger small" data-del="${r.id}">✕</button>`:''}
        </td></tr>`), `No payroll for ${monthLabel()} yet.`)}
    </div>`;
    const change = ()=>{ view.month=Number($('#pay-month').value); view.year=Number($('#pay-year').value)||view.year; reload().catch(e=>toast(e.message)); };
    $('#pay-month').onchange = change; $('#pay-year').onchange = change;
    if($('#pay-prepare')) $('#pay-prepare').onclick = prepare;
    if($('#pay-export')) $('#pay-export').onclick = exportExcel;
    const on = (attr,handler)=>root.querySelectorAll(`[data-${attr}]`).forEach(b=>b.onclick=()=>handler(records.find(r=>r.id===b.dataset[attr])));
    on('deduct',deductModal);
    on('slip',payslip);
    on('paid',async r=>{
      if(!confirm(`Mark ${r.staffName} as paid ${num(r.netPay)} ETB? The record is then locked.`)) return;
      try{ await updateSchoolRecord(schoolId,'payroll',r.id,{status:'Paid',paidOn:new Date().toISOString().slice(0,10)}); await reload(); }catch(e){ toast(e.message); }
    });
    on('del',async r=>{
      if(!confirm(`Delete ${r.staffName}'s payroll for ${monthLabel()}?`)) return;
      try{ await deleteSchoolRecord(schoolId,'payroll',r.id); await reload(); }catch(e){ toast(e.message); }
    });
  }

  // Creates missing records and recalculates unpaid ones. Paid records are never touched.
  // The record ID is month + staff, so nobody can be on one month twice.
  async function prepare(){
    const button = $('#pay-prepare'); button.disabled = true;
    try{
      const existing = new Map(records.map(r=>[r.staffId,r]));
      const writes = [];
      for(const person of staff.filter(s=>s.active!==false)){
        const old = existing.get(person.id);
        if(old?.status==='Paid') continue;
        writes.push({id:`${key}_${person.id}`, data:{
          staffId:person.id, staffName:person.fullName, position:person.position||'', monthKey:key, month:monthLabel(),
          deductionNote:old?.deductionNote||'', status:'Pending', ...computePay(person,settings,old?.otherDeductions)
        }});
      }
      if(!writes.length){ button.disabled=false; return toast(staff.length?'Nothing to update: everyone is already paid.':'Add staff and salaries first.'); }
      await saveRecords(schoolId,'payroll',writes);
      toast(`Payroll prepared for ${writes.length} staff`);
      await reload();
    }catch(e){ button.disabled=false; toast(e.message); }
  }

  function deductModal(r){
    const m = modal(`Deductions · ${r.staffName}`,`<form id="deduct-form">
      <div class="field"><label>Other deductions (loan, penalty…) ETB</label><input name="other" type="number" min="0" step="0.01" value="${r.otherDeductions||0}" required></div>
      <div class="field"><label>Reason</label><input name="note" maxlength="100" value="${escapeHTML(r.deductionNote||'')}"></div></form>`);
    m.save.onclick = async ()=>{
      const f = $('#deduct-form',m.root);
      if(!f.reportValidity()) return;
      const other = Number(f.other.value)||0;
      const netPay = Math.round((r.gross-r.tax-r.pension-other)*100)/100;
      if(netPay<0) return toast('Deductions are larger than the salary.');
      try{ await updateSchoolRecord(schoolId,'payroll',r.id,{otherDeductions:other,deductionNote:f.note.value.trim(),netPay}); m.close(); await reload(); }catch(e){ toast(e.message); }
    };
  }

  function payslip(r){
    const line = (label,value)=>`<tr><td>${label}</td><td style="text-align:right">${value}</td></tr>`;
    const m = modal('Payslip',`<div id="print-area">
      <h3>${escapeHTML(school.name||'')}</h3>
      <p><b>${escapeHTML(r.staffName||'')}</b> ${r.position?'· '+escapeHTML(r.position):''}<br>${escapeHTML(r.month||'')} · ${escapeHTML(r.status||'Pending')}</p>
      <table style="width:100%">${line('Basic salary',num(r.basicSalary))}${line('Allowance',num(r.allowance))}${line('<b>Gross</b>',`<b>${num(r.gross)}</b>`)}
        ${line('Income tax','-'+num(r.tax))}${line('Pension (employee)','-'+num(r.pension))}${line(`Other deductions${r.deductionNote?' ('+escapeHTML(r.deductionNote)+')':''}`,'-'+num(r.otherDeductions))}
        ${line('<b>Net pay (ETB)</b>',`<b>${num(r.netPay)}</b>`)}</table>
      <p class="hint">Employer pension: ${num(r.employerPension)} ETB</p>
      <p>Signature: ______________________</p></div>`,{hideSave:true,extraButtons:'<button class="btn" type="button" data-print>🖨 Print</button>'});
    m.root.querySelector('[data-print]').onclick = ()=>window.print();
  }

  function exportExcel(){
    if(!window.XLSX) return toast('Excel export is not available right now.');
    const rows = records.map(r=>({Staff:r.staffName,Position:r.position||'',Month:r.month,Basic:r.basicSalary,Allowance:r.allowance,Gross:r.gross,'Income tax':r.tax,'Pension employee':r.pension,'Pension employer':r.employerPension,'Other deductions':r.otherDeductions,Reason:r.deductionNote||'','Net pay':r.netPay,Status:r.status}));
    const book = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(book,window.XLSX.utils.json_to_sheet(rows),'Payroll');
    window.XLSX.writeFile(book,`payroll-${key}.xlsx`);
  }

  function drawStaff(){
    $('#pay-view').innerHTML = `<div class="card">
      <div class="toolbar">
        ${allow('c','staff')?'<button class="btn" id="staff-add">＋ Add staff</button>':''}
        ${allow('c','staff')&&allow('r','teachers')?'<button class="btn secondary" id="staff-teachers">Add teachers from list</button>':''}
      </div>
      ${table(['Name','Position','Basic salary','Allowance','Pension','Status','Actions'], staff.map(s=>`<tr>
        <td><b>${escapeHTML(s.fullName||'')}</b></td><td>${escapeHTML(s.position||'')}</td><td>${num(s.basicSalary)}</td><td>${num(s.allowance)}</td>
        <td>${s.pension===false?'No':'Yes'}</td><td><span class="pill ${s.active===false?'off':''}">${s.active===false?'Inactive':'Active'}</span></td>
        <td class="actions">${allow('u','staff')?`<button class="btn secondary small" data-staff="${s.id}">Edit</button>`:''}</td></tr>`), 'No staff yet.')}
      <div class="hint">Set someone to Inactive when they leave; their past payroll is kept.</div>
    </div>`;
    if($('#staff-add')) $('#staff-add').onclick = ()=>staffModal();
    if($('#staff-teachers')) $('#staff-teachers').onclick = addTeachers;
    root.querySelectorAll('[data-staff]').forEach(b=>b.onclick=()=>staffModal(staff.find(s=>s.id===b.dataset.staff)));
  }

  async function addTeachers(){
    try{
      const teachers = await getSchoolCollection(schoolId,'teachers',1000);
      const have = new Set(staff.map(s=>s.id));
      const writes = teachers.filter(t=>!have.has(`teacher_${t.id}`)).map(t=>({id:`teacher_${t.id}`,data:{fullName:t.fullName||'',position:'Teacher',phone:t.phone||'',basicSalary:0,allowance:0,pension:true,active:true}}));
      if(!writes.length) return toast('All teachers are already in the staff list.');
      await saveRecords(schoolId,'staff',writes);
      toast(`${writes.length} teachers added. Now enter their salaries.`);
      await reload();
    }catch(e){ toast(e.message); }
  }

  function staffModal(person=null){
    const m = modal(person?'Edit staff':'Add staff',`<form id="staff-form">
      <div class="field"><label>Full name *</label><input name="fullName" required maxlength="100" value="${escapeHTML(person?.fullName||'')}"></div>
      <div class="field"><label>Position *</label><input name="position" required maxlength="60" placeholder="Teacher, Guard, Cleaner…" value="${escapeHTML(person?.position||'')}"></div>
      <div class="field"><label>Phone</label><input name="phone" type="tel" value="${escapeHTML(person?.phone||'')}"></div>
      <div class="form-row">
        <div class="field"><label>Basic salary (ETB) *</label><input name="basicSalary" type="number" min="0" step="0.01" required value="${person?.basicSalary??''}"></div>
        <div class="field"><label>Allowance (optional)</label><input name="allowance" type="number" min="0" step="0.01" value="${person?.allowance||''}"></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Pension deducted</label><select name="pension"><option>Yes</option><option ${person?.pension===false?'selected':''}>No</option></select></div>
        <div class="field"><label>Status</label><select name="active"><option>Active</option><option ${person?.active===false?'selected':''}>Inactive</option></select></div>
      </div></form>`);
    m.save.onclick = async ()=>{
      const f = $('#staff-form',m.root);
      if(!f.reportValidity()) return;
      const raw = Object.fromEntries(new FormData(f));
      const data = {fullName:raw.fullName.trim(),position:raw.position.trim(),phone:raw.phone.trim(),basicSalary:Number(raw.basicSalary)||0,allowance:Number(raw.allowance)||0,pension:raw.pension==='Yes',active:raw.active==='Active'};
      m.save.disabled = true;
      try{
        if(person) await updateSchoolRecord(schoolId,'staff',person.id,data);
        else await addSchoolRecord(schoolId,'staff',data);
        m.close(); await reload();
      }catch(e){ m.save.disabled=false; toast(e.message); }
    };
  }

  function ratesModal(){
    const m = modal('Payroll settings',`<form id="rates-form">
      <div class="field"><label>Months used for payroll</label><select name="calendar">
        <option value="gregorian">January – December</option>
        <option value="ethiopian" ${settings.calendar==='ethiopian'?'selected':''}>Meskerem – Nehase</option></select></div>
      <p class="hint">Please have your accountant confirm these. Income tax is charged band by band on basic salary plus allowance.</p>
      ${settings.brackets.map(([limit,rate],i)=>`<div class="form-row">
        <div class="field"><label>Up to (ETB)</label><input data-limit="${i}" type="number" min="0" value="${limit??''}" placeholder="and above" ${limit===null?'disabled':'required'}></div>
        <div class="field"><label>Tax %</label><input data-rate="${i}" type="number" min="0" max="100" step="0.1" required value="${rate}"></div></div>`).join('')}
      <div class="form-row">
        <div class="field"><label>Employee pension % of basic</label><input name="employeePension" type="number" min="0" max="100" step="0.1" required value="${settings.employeePension}"></div>
        <div class="field"><label>Employer pension % of basic</label><input name="employerPension" type="number" min="0" max="100" step="0.1" required value="${settings.employerPension}"></div>
      </div>
      <label><input type="checkbox" name="pensionBeforeTax" ${settings.pensionBeforeTax?'checked':''}> Subtract employee pension before calculating tax</label>
    </form>`);
    m.save.onclick = async ()=>{
      const f = $('#rates-form',m.root);
      if(!f.reportValidity()) return;
      // Firestore cannot store arrays inside arrays, so each band is an object.
      const brackets = settings.brackets.map(([limit],i)=>({limit:limit===null?null:Number(f.querySelector(`[data-limit="${i}"]`).value), rate:Number(f.querySelector(`[data-rate="${i}"]`).value)}));
      if(brackets.some((b,i)=>b.limit!==null && i>0 && b.limit<=brackets[i-1].limit)) return toast('Each band must be higher than the one before.');
      try{
        await updateSchoolSettings(schoolId,{payrollSettings:{brackets,employeePension:Number(f.employeePension.value),employerPension:Number(f.employerPension.value),pensionBeforeTax:f.pensionBeforeTax.checked,calendar:f.calendar.value}});
        m.close(); toast('Settings saved. Press Prepare / update to apply new rates.'); await reload();
      }catch(e){ toast(e.message); }
    };
  }
}
