// Monthly attendance per class: days present, absent, late and excused for each student.
import {$,toast,escapeHTML,modal} from './ui.js';
import {getWhere} from './data.js';

const STATUSES = ['Present','Absent','Late','Excused'];

export function summarizeAttendance(students,rows,month){
  const inMonth = rows.filter(r=>String(r.date||'').startsWith(month));
  return {
    days: new Set(inMonth.map(r=>r.date)).size,
    list: students.map(s=>{
      const count = Object.fromEntries(STATUSES.map(x=>[x,0]));
      for(const r of inMonth) if(r.studentId===s.id && r.status in count) count[r.status]++;
      return {name:s.fullName||'', admissionNo:s.admissionNo||'', ...count};
    }).sort((a,b)=>a.name.localeCompare(b.name))
  };
}

export function attendanceReport({schoolId,schoolName,classes,month}){
  const m = modal('Monthly attendance report',`
    <div class="toolbar no-print">
      <select class="filter-select" id="ar-class">${classes.map(([key,label])=>`<option value="${escapeHTML(key)}">${escapeHTML(label)}</option>`).join('')}</select>
      <input class="filter-select" id="ar-month" type="month" value="${month}">
    </div><div id="print-area"></div>`,
    {wide:true,hideSave:true,extraButtons:'<button class="btn secondary" type="button" data-excel>⬇ Excel</button><button class="btn" type="button" data-print>🖨 Print</button>'});
  let report = null, latest = 0;

  const draw = async () => {
    const select = $('#ar-class',m.root), value = $('#ar-month',m.root).value, view = $('#print-area',m.root);
    const request = ++latest;
    report = null;
    if(!select.value || !value){ view.innerHTML = '<p class="muted">No class to report on.</p>'; return; }
    view.innerHTML = '<p class="muted">Loading…</p>';
    try{
      const [students,rows] = await Promise.all([
        getWhere(schoolId,'students',{classId:select.value}),
        getWhere(schoolId,'attendance',{classId:select.value})
      ]);
      if(request!==latest) return;
      const label = select.options[select.selectedIndex].text;
      report = {...summarizeAttendance(students,rows,value), label, month:value};
      view.innerHTML = `<h3>${escapeHTML(schoolName)}</h3>
        <p>Attendance · <b>${escapeHTML(label)}</b> · ${escapeHTML(value)} · ${report.days} day(s) recorded</p>
        <div class="table-wrap"><table><thead><tr><th>Student</th><th>Admission</th>${STATUSES.map(x=>`<th>${x}</th>`).join('')}</tr></thead><tbody>
        ${report.list.map(s=>`<tr><td><b>${escapeHTML(s.name)}</b></td><td>${escapeHTML(s.admissionNo)}</td>${STATUSES.map(x=>`<td>${s[x]}</td>`).join('')}</tr>`).join('') || '<tr><td colspan="6" class="empty">No students in this class.</td></tr>'}
        </tbody></table></div>`;
    }catch(e){ if(request===latest) view.innerHTML = `<p class="muted">${escapeHTML(e.message)}</p>`; }
  };

  $('#ar-class',m.root).onchange = draw;
  $('#ar-month',m.root).onchange = draw;
  m.root.querySelector('[data-print]').onclick = ()=>window.print();
  m.root.querySelector('[data-excel]').onclick = ()=>{
    if(!report) return toast('Nothing to export yet.');
    if(!window.XLSX) return toast('Excel export is not available right now.');
    const rows = report.list.map(s=>({Student:s.name,Admission:s.admissionNo,Present:s.Present,Absent:s.Absent,Late:s.Late,Excused:s.Excused}));
    const book = window.XLSX.utils.book_new();
    window.XLSX.utils.book_append_sheet(book,window.XLSX.utils.json_to_sheet(rows),'Attendance');
    window.XLSX.writeFile(book,`attendance-${report.label.trim().replace(/\s+/g,'-')}-${report.month}.xlsx`);
  };
  draw();
}
