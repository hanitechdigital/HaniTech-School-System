// Year-end promotion, one class at a time, decided by the annual average against the school's pass mark.
import {$,toast,escapeHTML} from './ui.js';
import {getSchool,getSchoolCollection,getWhere,promoteStudents} from './data.js';
import {classKey,yearKey} from './links.js';

let fromClass = '';

export function nextYearKey(yearId){
  const m = /^(\d{4})-(\d{4})$/.exec(yearId);
  return m ? `${Number(m[1])+1}-${Number(m[2])+1}` : `${yearId}-next`;
}
// Same average as the rankings: the mean of every score as a percentage.
export function annualAverage(results){
  if(!results.length) return null;
  return results.reduce((sum,r)=>sum+Number(r.score||0)/(Number(r.maxScore||100)||100)*100,0)/results.length;
}

export async function promotionPage(root,ctx){
  const {schoolId,welcome} = ctx;
  const [school,classes] = await Promise.all([getSchool(schoolId),getSchoolCollection(schoolId,'classes',200)]);
  const options = new Map(classes.map(c=>[classKey(c.name,c.section),{grade:String(c.name||''),section:String(c.section||'')}]).filter(([key])=>key));
  const sorted = [...options].sort((a,b)=>`${a[1].grade} ${a[1].section}`.localeCompare(`${b[1].grade} ${b[1].section}`,undefined,{numeric:true}));
  const label = c => `${c.grade} ${c.section}`.trim();
  const title = 'Promotion';
  if(!sorted.length){ root.innerHTML = welcome(title,'Add classes on the Classes & Sections page first.'); return; }
  if(!options.has(fromClass)) fromClass = sorted[0][0];

  const yearId = yearKey(school.academicYear), passMark = Number(school.passMark)||50;
  const [inClass,results] = await Promise.all([
    getWhere(schoolId,'students',{classId:fromClass}),
    getWhere(schoolId,'results',{classId:fromClass,yearId})
  ]);
  // Students already moved this year (including repeaters) must not be moved twice.
  const students = inClass.filter(s=>s.promotedFrom!==yearId)
    .sort((a,b)=>String(a.fullName||'').localeCompare(String(b.fullName||'')))
    .map(s=>({...s,average:annualAverage(results.filter(r=>r.studentId===s.id))}));

  // Suggest the next grade with the same section: "6" or "Grade 6" becomes 7 / Grade 7.
  const from = options.get(fromClass);
  const nextGrade = from.grade.replace(/\d+/,n=>String(Number(n)+1));
  const suggested = sorted.find(([,c])=>c.grade===nextGrade && c.section===from.section)?.[0] || '';

  root.innerHTML = welcome(title,`Move a class up at the end of ${escapeHTML(school.academicYear||yearId)}. Pass mark: ${passMark}%.`) +
  `<div class="card">
    <div class="toolbar">
      <label>From <select class="filter-select" id="promo-from">${sorted.map(([key,c])=>`<option value="${escapeHTML(key)}" ${key===fromClass?'selected':''}>${escapeHTML(label(c))}</option>`).join('')}</select></label>
      <label>To <select class="filter-select" id="promo-to"><option value="">-- Choose --</option>${sorted.filter(([key])=>key!==fromClass).map(([key,c])=>`<option value="${escapeHTML(key)}" ${key===suggested?'selected':''}>${escapeHTML(label(c))}</option>`).join('')}<option value="__graduate">Graduated (finishes school)</option></select></label>
    </div>
    <p class="hint">Ticked students pass. Untick anyone who repeats the class. Enter all marks for the year before promoting.</p>
    <div class="table-wrap"><table><thead><tr><th>Passes</th><th>Student</th><th>Admission</th><th>Annual average</th></tr></thead><tbody>
      ${students.map(s=>`<tr>
        <td><input type="checkbox" data-pass="${escapeHTML(s.id)}" ${s.average!==null && s.average>=passMark?'checked':''}></td>
        <td><b>${escapeHTML(s.fullName||'')}</b></td><td>${escapeHTML(s.admissionNo||'')}</td>
        <td>${s.average===null?'No marks':s.average.toFixed(1)+'%'}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No students left to promote in this class.</td></tr>'}
    </tbody></table></div>
    ${students.length?'<button class="btn" id="promo-go">Promote this class</button>':''}
    <div class="hint">When every class is done, change the academic year in Settings.</div>
  </div>`;

  const reload = () => promotionPage(root,ctx).catch(e=>toast(e.message));
  $('#promo-from').onchange = e=>{ fromClass = e.target.value; reload(); };
  if($('#promo-go')) $('#promo-go').onclick = async e=>{
    const button = e.currentTarget, to = $('#promo-to').value;
    if(!to) return toast('Choose the class to move to.');
    const passed = new Set([...root.querySelectorAll('[data-pass]:checked')].map(x=>x.dataset.pass));
    const target = to==='__graduate' ? null : options.get(to);
    const moves = students.map(s=>({id:s.id, target:passed.has(s.id) ? target : from}));
    const noMarks = students.filter(s=>s.average===null).length;
    if(!confirm(`${label(from)}: ${passed.size} ${target?'move to '+label(target):'graduate'}, ${students.length-passed.size} repeat.${noMarks?` ${noMarks} have no marks.`:''}\nThis cannot be undone in one step. Continue?`)) return;
    button.disabled = true;
    try{
      await promoteStudents(schoolId,{yearId,nextYearId:nextYearKey(yearId),fromClassId:fromClass,moves});
      toast('Class promoted');
      await reload();
    }catch(err){ button.disabled=false; toast(err.message); }
  };
}
