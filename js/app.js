import {auth,functions} from './firebase.js';
import {can} from './permissions.js';
import {classKey,yearKey} from './links.js';
import {uploadPhoto,removePhoto,isNewPhoto} from './photos.js';
import {login,logout,sendReset,watchSession} from './auth.js';
import {payrollPage} from './payroll.js';
import {announcementsPage} from './announcements.js';
import {promotionPage} from './promotion.js';
import {attendanceReport} from './attendance-report.js';
import {startLanguage} from './i18n.js';
startLanguage();
import {
  DEFAULT_GRADING_SCALE,
  DEFAULT_FEE_PACKAGES,
  getSchools,getSchool,updateSchoolProfile,updateSchoolSettings,setSchoolActive,
  getSchoolCollection,addSchoolRecord,updateSchoolRecord,deleteSchoolRecord,
  addSchoolRecordsBatch,getSchoolCounts,getSchoolUsers,setClassScope,getWhere,getStudentsPage,searchStudents,getBetween,getTotals,getTopSummaries,findStudentByAdmission
} from './data.js';
import {httpsCallable} from 'https://www.gstatic.com/firebasejs/11.6.1/firebase-functions.js';
import {$,toast,escapeHTML,modal} from './ui.js';

const app=$('#app'),loading=$('#loading');
let session=null,activePage='dashboard',schoolsCache=[],schoolCache=null;

const menu=[
  ['dashboard','▦','Dashboard'],
  ['schools','🏫','Schools'],
  ['students','♙','Students'],
  ['teachers','♟','Teachers'],
  ['classes','▤','Classes & Sections'],
  ['subjects','▧','Subjects'],
  ['attendance','✓','Attendance'],
  ['exams','▣','Examinations'],
  ['results','★','Results'],
  ['payments','▤','Fees & Payments'],
  ['expenses','↗','Expenses'],
  ['payroll','＄','Payroll'],
  ['reports','▥','Reports'],
  ['promotion','⇧','Promotion'],
  ['announcements','📢','Announcements'],
  ['users','👤','Accounts'],
  ['settings','⚙','Settings']
];

const ROLE_MENUS = {
  super_admin: ['dashboard','schools','reports','settings'],
  school_admin: ['dashboard','schools','students','teachers','classes','subjects','attendance','exams','results','payments','expenses','payroll','reports','promotion','announcements','users','settings'],
  registrar: ['dashboard','students','teachers','classes','subjects','attendance','results'],
  finance: ['dashboard','students','payments','expenses','payroll'],
  teacher: ['dashboard','students','classes','subjects','attendance','exams','results'],
  // Family accounts see only their own students, through the myPortal function.
  student: ['dashboard'],
  parent: ['dashboard']
};

const role = ()=>session?.profile?.role;
const canRead = name=>can(role(),'r',name);
// Mirrors mySubject() in firestore.rules: a teacher with no assigned subjects may enter all of them.
const mySubject = name=>role()!=='teacher' || !(session.profile.subjects||[]).length || session.profile.subjects.includes(String(name||'').trim());
const canWrite = name=>can(role(),'c',name);
const canEdit = name=>can(role(),'u',name);
const canDelete = name=>can(role(),'d',name);

// Loads a collection only when the signed-in role is allowed to read it.
function loadIfAllowed(schoolId,name,max){
  return canRead(name) ? getSchoolCollection(schoolId,name,max) : Promise.resolve([]);
}

function getGradingScale(){
  const scale = schoolCache?.gradingScale;
  if(Array.isArray(scale) && scale.length){
    return [...scale].sort((a,b)=>Number(b.min)-Number(a.min));
  }
  return [...DEFAULT_GRADING_SCALE].sort((a,b)=>Number(b.min)-Number(a.min));
}

function getFeePackages(){
  const pkgs = schoolCache?.feePackages;
  if(Array.isArray(pkgs) && pkgs.length){
    return pkgs.map((p, i)=>({
      id: p.id || `pkg_${i+1}`,
      name: String(p.name || 'Fee Package').trim(),
      amount: Number(p.amount || 0),
      billingCycle: String(p.billingCycle || 'Monthly').trim(),
      grade: String(p.grade || 'All Grades').trim(),
      description: String(p.description || '').trim()
    }));
  }
  return DEFAULT_FEE_PACKAGES.map(p=>({...p}));
}

function computeGrade(pct){
  if(pct === null || pct === undefined || Number.isNaN(Number(pct))) return {grade:'—',remark:''};
  const val = Number(pct);
  const scale = getGradingScale();
  for(const item of scale){
    if(val >= Number(item.min)){
      return {grade:item.grade,remark:item.remark||''};
    }
  }
  const last = scale[scale.length-1];
  return last ? {grade:last.grade,remark:last.remark||''} : {grade:'—',remark:''};
}

const monthStartISO = () => todayISO().slice(0,8)+'01';

// Dates are compared as text, so imports must be stored as YYYY-MM-DD. Empty means today.
function toISODate(value){
  const text = String(value||'').trim();
  if(!text) return todayISO();
  if(/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  const d = new Date(text);
  if(Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() - d.getTimezoneOffset()*60000).toISOString().slice(0,10);
}

function todayISO(){
  const d = new Date();
  const off = d.getTimezoneOffset();
  const local = new Date(d.getTime() - off*60000);
  return local.toISOString().slice(0,10);
}

function formatMoney(v){
  const n = Number(v||0);
  return n.toLocaleString('en-US',{minimumFractionDigits:0,maximumFractionDigits:2}) + ' ETB';
}

function assignCompetitionRanks(items, getValue){
  const sorted = [...items].sort((a,b)=>getValue(b)-getValue(a));
  const map = new Map();
  let lastVal = null;
  let lastRank = 0;
  sorted.forEach((item, idx)=>{
    const val = getValue(item);
    const rank = (lastVal !== null && Math.abs(val - lastVal) < 0.0001) ? lastRank : (idx + 1);
    lastVal = val;
    lastRank = rank;
    map.set(item.key, {rank, total: sorted.length});
  });
  return map;
}

/**
 * Computes Section Rank, Grade Rank, and Total School Rank per student
 * based on semester/overall average percentage.
 */
function computeStudentRankings(students, results, semesterFilter='ALL'){
  const relevantResults = semesterFilter === 'ALL'
    ? results
    : results.filter(r => (r.semester || 'Semester 1') === semesterFilter);

  const byAdmission = new Map();
  for(const s of students){
    const key = (s.admissionNo || s.id).trim();
    byAdmission.set(key, {
      key,
      student: s,
      scores: [],
      bySubject: new Map()
    });
  }

  for(const r of relevantResults){
    const key = (r.admissionNo || r.studentName || '').trim();
    if(!key) continue;
    if(!byAdmission.has(key)){
      byAdmission.set(key, {
        key,
        student: {
          fullName: r.studentName || key,
          admissionNo: r.admissionNo || key,
          grade: r.grade || '—',
          section: r.section || '—',
          gender: '—'
        },
        scores: [],
        bySubject: new Map()
      });
    }
    const entry = byAdmission.get(key);
    if((!entry.student.grade || entry.student.grade === '—') && r.grade) entry.student.grade = r.grade;
    if((!entry.student.section || entry.student.section === '—') && r.section) entry.student.section = r.section;

    const sc = Number(r.score || 0);
    const mx = Number(r.maxScore || 100) || 100;
    const pct = (sc / mx) * 100;
    entry.scores.push(pct);

    const subj = (r.subject || 'General').trim();
    if(!entry.bySubject.has(subj)) entry.bySubject.set(subj, {s1:[], s2:[], all:[]});
    const subBucket = entry.bySubject.get(subj);
    subBucket.all.push({score:sc, maxScore:mx, pct});
    if((r.semester || 'Semester 1') === 'Semester 2'){
      subBucket.s2.push({score:sc, maxScore:mx, pct});
    } else {
      subBucket.s1.push({score:sc, maxScore:mx, pct});
    }
  }

  const summaries = [];
  for(const entry of byAdmission.values()){
    if(!entry.scores.length) continue;
    const avgPct = entry.scores.reduce((a,b)=>a+b,0) / entry.scores.length;
    summaries.push({
      key: entry.key,
      student: entry.student,
      avgPct,
      subjectCount: entry.bySubject.size,
      bySubject: entry.bySubject
    });
  }

  const schoolRanks = assignCompetitionRanks(summaries, x=>x.avgPct);

  const byGrade = new Map();
  const bySection = new Map();
  for(const item of summaries){
    const g = (item.student.grade || 'Unassigned').trim();
    const sec = (item.student.section || 'Unassigned').trim();
    if(!byGrade.has(g)) byGrade.set(g, []);
    byGrade.get(g).push(item);

    const secKey = `${g}::${sec}`;
    if(!bySection.has(secKey)) bySection.set(secKey, []);
    bySection.get(secKey).push(item);
  }

  const gradeRanks = new Map();
  for(const list of byGrade.values()){
    const rMap = assignCompetitionRanks(list, x=>x.avgPct);
    for(const [k,v] of rMap.entries()) gradeRanks.set(k,v);
  }

  const sectionRanks = new Map();
  for(const list of bySection.values()){
    const rMap = assignCompetitionRanks(list, x=>x.avgPct);
    for(const [k,v] of rMap.entries()) sectionRanks.set(k,v);
  }

  const output = new Map();
  for(const item of summaries){
    output.set(item.key, {
      ...item,
      sectionRank: sectionRanks.get(item.key) || {rank:'—',total:0},
      gradeRank: (session?.profile?.role!=='teacher' && gradeRanks.get(item.key)) || {rank:'—',total:0},
      schoolRank: (session?.profile?.role!=='teacher' && schoolRanks.get(item.key)) || {rank:'—',total:0}
    });
  }
  return output;
}

function shell(){
  const p=session.profile,superAdmin=p.role==='super_admin';
  const schoolName=schoolCache?.name || p.schoolName || 'My School';
  const allowedIds = ROLE_MENUS[p.role] || ['dashboard'];

  app.innerHTML=`<div class="layout">
    <aside class="sidebar" id="sidebar">
      <div class="brand">
        <div class="brand-mark">HY</div>
        <div><b>HaniTech</b><small>School Management</small></div>
      </div>
      <div>
        <div class="nav-label">WORKSPACE</div>
        <nav class="nav">
          ${menu.filter(([id])=>allowedIds.includes(id)).map(([id,ic,label])=>{
            const displayLabel = (!superAdmin && id==='schools') ? 'School Profile' : label;
            return `<button data-page="${id}" class="${id===activePage?'active':''}"><span>${ic}</span>${displayLabel}</button>`;
          }).join('')}
        </nav>
      </div>
      <div class="sidebar-foot">Smart Education<br><b style="color:#f4c62e">Bright Future</b><br><br>HaniTech © ${new Date().getFullYear()}</div>
    </aside>
    <section class="main">
      <header class="topbar">
        <div style="display:flex;align-items:center;gap:13px">
          <button class="menu-toggle" id="menu-toggle">☰</button>
          <h1>HaniTech School Management</h1>
        </div>
        <div class="topbar-right">
          <span class="muted" style="font-size:11px" id="topbar-school-name">${escapeHTML(schoolName)}</span>
          <div class="user-chip">
            <div class="avatar">${escapeHTML((p.name||'U').slice(0,1).toUpperCase())}</div>
            <div><b>${escapeHTML(p.name||'User')}</b><br><span class="muted">${escapeHTML(p.role.replaceAll('_',' '))}</span></div>
          </div>
          <button class="btn secondary small" id="logout">Sign out</button>
        </div>
      </header>
      <div class="content" id="page-content"></div>
    </section>
  </div>`;

  app.querySelectorAll('[data-page]').forEach(b=>b.addEventListener('click',()=>navigate(b.dataset.page)));
  $('#menu-toggle').onclick=()=>$('#sidebar').classList.toggle('open');
  $('#logout').onclick=async()=>{await logout();};
  navigate(activePage);
}

function navigate(page){
  activePage=page;
  app.querySelectorAll('[data-page]').forEach(b=>b.classList.toggle('active',b.dataset.page===page));
  $('#sidebar')?.classList.remove('open');
  renderPage();
}

function welcome(title,desc,action=''){
  return `<div class="welcome"><div><div class="eyebrow">${session.profile.role==='super_admin'?'HaniTech Platform Control':'School Workspace'}</div><h2>${title}</h2><p>${desc}</p></div>${action}</div>`;
}

function stat(icon,value,label){
  return `<div class="card stat"><div class="stat-icon">${icon}</div><div><strong>${value}</strong><span>${label}</span></div></div>`;
}

async function renderPage(){
  const root=$('#page-content');
  root.innerHTML='<div class="card empty">Loading…</div>';
  try{
    if(session.profile.role==='super_admin'){
      if(activePage==='dashboard') return superDashboard(root);
      if(activePage==='schools') return schoolsPage(root);
      if(activePage==='reports') return superReportsPage(root);
      if(activePage==='settings') return superSettingsPage(root);
      return root.innerHTML=welcome('Access restricted','This section is managed inside each school workspace.');
    }
    if(session.profile.schoolId && !schoolCache){
      schoolCache = await getSchool(session.profile.schoolId).catch(()=>null);
    }
    if(!(ROLE_MENUS[session.profile.role]||[]).includes(activePage)) return root.innerHTML=welcome('Access restricted','Your role does not have access to this section.');
    if(session.profile.role==='student'||session.profile.role==='parent') return portalPage(root);
    if(activePage==='dashboard') return schoolDashboard(root);
    if(activePage==='schools') return schoolProfilePage(root);
    if(activePage==='attendance') return attendancePage(root);
    if(activePage==='payments') return paymentsPage(root);
    if(activePage==='results') return resultsPage(root);
    if(activePage==='reports') return schoolReportsPage(root);
    if(activePage==='settings') return schoolSettingsPage(root);
    if(activePage==='users') return usersPage(root);
    if(activePage==='promotion') return await promotionPage(root,{schoolId:session.profile.schoolId, welcome});
    if(activePage==='announcements') return await announcementsPage(root,{schoolId:session.profile.schoolId, welcome});
    if(activePage==='payroll') return await payrollPage(root,{schoolId:session.profile.schoolId, welcome, isAdmin:role()==='school_admin',
      allow:(action,name)=>can(role(),action,name)});
    return recordsPage(root,activePage);
  }catch(e){
    root.innerHTML=`<div class="card"><b>Unable to load this section</b><p class="muted">${escapeHTML(e.message)}</p></div>`;
  }
}


/* =========================================================
   EXCEL (.XLSX / .XLS) & CSV IMPORTER + SAMPLE TEMPLATE
   ========================================================= */
function parseCSVFallback(text){
  const rows = [];
  let row = [], cur = '', inQuotes = false;
  for(let i=0; i<text.length; i++){
    const ch = text[i], nxt = text[i+1];
    if(inQuotes){
      if(ch === '"' && nxt === '"'){ cur += '"'; i++; }
      else if(ch === '"'){ inQuotes = false; }
      else { cur += ch; }
    } else {
      if(ch === '"'){ inQuotes = true; }
      else if(ch === ','){ row.push(cur.trim()); cur = ''; }
      else if(ch === '\n' || (ch === '\r' && nxt === '\n')){
        if(ch === '\r') i++;
        row.push(cur.trim());
        if(row.some(c=>c!=='')) rows.push(row);
        row = []; cur = '';
      } else { cur += ch; }
    }
  }
  if(cur !== '' || row.length){
    row.push(cur.trim());
    if(row.some(c=>c!=='')) rows.push(row);
  }
  if(!rows.length) return [];
  const headers = rows[0];
  return rows.slice(1).map(r=>{
    const obj = {};
    headers.forEach((h,idx)=>{ obj[h] = r[idx] ?? ''; });
    return obj;
  });
}

async function readSpreadsheetRows(file){
  if(window.XLSX){
    const buf = await file.arrayBuffer();
    const wb = window.XLSX.read(buf, {type:'array', cellDates:true});
    const firstSheet = wb.SheetNames[0];
    const ws = wb.Sheets[firstSheet];
    return window.XLSX.utils.sheet_to_json(ws, {defval:'', raw:false});
  }
  const text = await file.text();
  return parseCSVFallback(text);
}

function downloadSampleTemplate(title, fieldDefs, sampleRow){
  const headers = fieldDefs.map(f=>f.key);
  const labels = fieldDefs.map(f=>f.label);
  const example = fieldDefs.map(f=>sampleRow[f.key] ?? '');
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g,'-');

  if(window.XLSX){
    const wb = window.XLSX.utils.book_new();
    const ws = window.XLSX.utils.aoa_to_sheet([headers, example]);
    const guideWs = window.XLSX.utils.aoa_to_sheet([
      ['Column Key (Row 1 in Template)', 'Description', 'Required', 'Example'],
      ...fieldDefs.map(f=>[f.key, f.label, f.required ? 'Yes' : 'Optional', sampleRow[f.key] ?? ''])
    ]);
    window.XLSX.utils.book_append_sheet(wb, ws, 'ImportData');
    window.XLSX.utils.book_append_sheet(wb, guideWs, 'FieldGuide');
    window.XLSX.writeFile(wb, `${slug}-template.xlsx`);
    return;
  }

  const csv = [headers.join(','), example.map(v=>`"${String(v).replace(/"/g,'""')}"`).join(',')].join('\n');
  const blob = new Blob([csv], {type:'text/csv;charset=utf-8;'});
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${slug}-template.csv`;
  a.click();
}

function normalizeHeader(str){
  return String(str||'').toLowerCase().replace(/[^a-z0-9]/g,'');
}

function openBulkImportModal({title, collection, fieldDefs, sampleRow, transformRow, onImported}){
  const id = session.profile.schoolId;
  let validRecords = [];

  const m = modal(
    `Import ${title} from Excel / CSV`,
    `<div>
      <div class="toolbar" style="justify-content:space-between;background:var(--cream);padding:12px 14px;border-radius:12px;border:1px solid #ebe5d2">
        <div>
          <b style="font-size:12px">Step 1: Prepare your Excel (.xlsx / .xls) or CSV file</b><br>
          <span class="muted" style="font-size:11px">Columns supported: ${fieldDefs.map(f=>`<code>${escapeHTML(f.key)}</code>`).join(', ')}</span>
        </div>
        <button class="btn secondary small" type="button" id="dl-sample-tpl">⬇ Download Excel Template</button>
      </div>

      <div class="field" style="margin-top:14px">
        <label>Step 2: Select Excel (.xlsx, .xls) or CSV (.csv) File *</label>
        <input type="file" id="import-file-input" accept=".xlsx,.xls,.csv">
      </div>

      <div id="import-status-box" class="hint" style="display:none;margin-bottom:12px"></div>
      <div class="table-wrap" id="import-preview-wrap" style="max-height:280px;border:1px solid var(--line);border-radius:10px;display:none">
        <table>
          <thead><tr><th>#</th>${fieldDefs.map(f=>`<th>${escapeHTML(f.label)}</th>`).join('')}</tr></thead>
          <tbody id="import-preview-rows"></tbody>
        </table>
      </div>
    </div>`,
    {wide: true, saveLabel: 'Import Records'}
  );

  m.save.disabled = true;

  $('#dl-sample-tpl', m.root).onclick = () => downloadSampleTemplate(title, fieldDefs, sampleRow);

  $('#import-file-input', m.root).onchange = async (e) => {
    const file = e.target.files?.[0];
    if(!file) return;
    const statusBox = $('#import-status-box', m.root);
    const previewWrap = $('#import-preview-wrap', m.root);
    const previewBody = $('#import-preview-rows', m.root);

    try{
      const rawRows = await readSpreadsheetRows(file);
      if(!rawRows.length){
        statusBox.style.display = 'block';
        statusBox.innerHTML = '<b>No data rows found in the selected file.</b>';
        previewWrap.style.display = 'none';
        m.save.disabled = true;
        return;
      }

      const parsed = [];
      const errors = [];

      rawRows.forEach((rawObj, index) => {
        const firstVal = String(Object.values(rawObj)[0] ?? '').trim().toLowerCase();
        const reqKeys = fieldDefs.filter(x=>x.required).map(x=>x.key);
        const hasAnyReq = reqKeys.some(k=>{
          const m = new Map();
          Object.entries(rawObj).forEach(([rk,rv])=>m.set(normalizeHeader(rk), rv));
          return String(m.get(normalizeHeader(k)) ?? '').trim() !== '';
        });
        if(firstVal === 'total' && !hasAnyReq) return;

        const rowNum = index + 2;
        const normMap = new Map();
        Object.entries(rawObj).forEach(([k,v])=>{
          normMap.set(normalizeHeader(k), v);
        });

        const mapped = {};
        let rowErr = null;
        for(const f of fieldDefs){
          const byKey = normMap.get(normalizeHeader(f.key));
          const byLabel = normMap.get(normalizeHeader(f.label));
          let val = byKey !== undefined ? byKey : (byLabel !== undefined ? byLabel : '');
          val = String(val ?? '').trim();

          if(f.required && !val){
            rowErr = `Row ${rowNum}: "${f.label}" is required.`;
            break;
          }
          if(f.type === 'number'){
            const cleanNumStr = val.replace(/,/g, '').replace(/[^0-9.-]/g, '');
            const num = val === '' ? 0 : Number(cleanNumStr);
            if(cleanNumStr === '' && val !== '' || Number.isNaN(num)){
              rowErr = `Row ${rowNum}: "${f.label}" must be a valid number.`;
              break;
            }
            mapped[f.key] = num;
          } else {
            mapped[f.key] = val;
          }
        }

        if(rowErr){
          errors.push(rowErr);
          return;
        }

        const finalObj = transformRow ? transformRow(mapped, rowNum, errors) : mapped;
        if(finalObj) parsed.push(finalObj);
      });

      validRecords = parsed;
      statusBox.style.display = 'block';
      statusBox.innerHTML = `<b>Ready to import ${validRecords.length} valid record(s).</b>` +
        (errors.length ? `<br><span style="color:var(--red)">Skipped ${errors.length} row(s): ${escapeHTML(errors.slice(0,3).join(' | '))}${errors.length>3?' …':''}</span>` : '');

      if(validRecords.length){
        previewWrap.style.display = 'block';
        previewBody.innerHTML = validRecords.slice(0, 25).map((r, i)=>`<tr>
          <td>${i+1}</td>
          ${fieldDefs.map(f=>`<td>${escapeHTML(r[f.key] ?? '—')}</td>`).join('')}
        </tr>`).join('') + (validRecords.length > 25 ? `<tr><td colspan="${fieldDefs.length+1}" class="muted">…and ${validRecords.length-25} more rows</td></tr>` : '');
        m.save.disabled = false;
        m.save.textContent = `Import ${validRecords.length} Records`;
      } else {
        previewWrap.style.display = 'none';
        m.save.disabled = true;
      }
    }catch(err){
      statusBox.style.display = 'block';
      statusBox.innerHTML = `<span style="color:var(--red)">Could not read file: ${escapeHTML(err.message)}</span>`;
      m.save.disabled = true;
    }
  };

  m.save.onclick = async () => {
    if(!validRecords.length) return;
    m.save.disabled = true;
    m.save.textContent = 'Importing…';
    try{
      await addSchoolRecordsBatch(id, collection, validRecords);
      m.close();
      toast(`Successfully imported ${validRecords.length} ${title.toLowerCase()} records`);
      if(onImported) await onImported();
    }catch(err){
      m.save.disabled = false;
      m.save.textContent = `Import ${validRecords.length} Records`;
      toast(err.message || 'Import failed');
    }
  };
}


/* =========================================================
   SUPER ADMIN PAGES
   ========================================================= */
async function superDashboard(root){
  schoolsCache=await getSchools();
  const active=schoolsCache.filter(s=>s.active).length;
  root.innerHTML=welcome('Welcome back, HaniTech Admin!','Manage all schools and monitor the platform from here.',`<button class="btn" id="add-school-top">＋ Add School</button>`)+
  `<div class="grid stats">${stat('🏫',schoolsCache.length,'Total Schools')}${stat('✓',active,'Active Schools')}${stat('Ⅱ',schoolsCache.length-active,'Inactive Schools')}${stat('☁','Live','Platform Status')}</div>
  <div class="grid two-col">
    <div class="card">
      <div class="card-head"><h3>Schools Overview</h3><button class="btn secondary small" id="view-schools">View all</button></div>
      <div class="table-wrap"><table><thead><tr><th>School</th><th>Type</th><th>Status</th><th>Created</th></tr></thead><tbody>
        ${schoolsCache.slice(0,8).map(s=>`<tr><td><b>${escapeHTML(s.name||'Unnamed')}</b><br><span class="muted">${escapeHTML(s.email||'')}</span></td><td>${escapeHTML(s.schoolType||'School')}</td><td><span class="pill ${s.active?'':'off'}">${s.active?'Active':'Inactive'}</span></td><td>${s.createdAt?.toDate?s.createdAt.toDate().toLocaleDateString():'—'}</td></tr>`).join('')||'<tr><td colspan="4" class="empty">No schools created yet.</td></tr>'}
      </tbody></table></div>
    </div>
    <div class="card">
      <div class="card-head"><h3>Platform Quick Actions</h3></div>
      <div class="grid" style="grid-template-columns:1fr 1fr">
        <button class="btn" id="quick-add">＋ Create School</button>
        <button class="btn secondary" id="quick-list">School Directory</button>
        <button class="btn secondary" id="quick-rep">Platform Reports</button>
        <button class="btn secondary" id="quick-set">Platform Settings</button>
      </div>
      <div class="hint" style="margin-top:18px">School creation and School Admin account provisioning are performed by a secure Cloud Function. Client-side users cannot grant themselves admin access.</div>
    </div>
  </div>
  <p class="footer-note">HaniTech platform control center · School records are isolated by schoolId.</p>`;

  $('#add-school-top').onclick=showCreateSchool;
  $('#quick-add').onclick=showCreateSchool;
  $('#view-schools').onclick=$('#quick-list').onclick=()=>navigate('schools');
  $('#quick-rep').onclick=()=>navigate('reports');
  $('#quick-set').onclick=()=>navigate('settings');
}

async function schoolsPage(root){
  schoolsCache=await getSchools();
  root.innerHTML=welcome('Schools','Create and manage schools on the HaniTech platform.',`<button class="btn" id="add-school">＋ Add New School</button>`)+
  `<div class="card">
    <div class="toolbar">
      <input class="search" id="school-search" placeholder="Search school name or email…">
      <select class="filter-select" id="school-status-filter">
        <option value="all">All Statuses</option>
        <option value="active">Active Only</option>
        <option value="inactive">Inactive Only</option>
      </select>
    </div>
    <div class="table-wrap"><table><thead><tr><th>School</th><th>School type</th><th>Admin email</th><th>Status</th><th>Actions</th></tr></thead><tbody id="school-rows"></tbody></table></div>
  </div>`;

  const draw=()=>{
    const q=$('#school-search').value.toLowerCase();
    const st=$('#school-status-filter').value;
    const filtered = schoolsCache.filter(s=>{
      const matchesText = (s.name+' '+s.email+' '+(s.address||'')).toLowerCase().includes(q);
      const matchesStatus = st==='all' || (st==='active' && s.active) || (st==='inactive' && !s.active);
      return matchesText && matchesStatus;
    });
    $('#school-rows').innerHTML=filtered.map(s=>`<tr>
      <td><b>${escapeHTML(s.name||'')}</b><br><span class="muted">${escapeHTML(s.address||'')}</span></td>
      <td>${escapeHTML(s.schoolType||'—')}</td>
      <td>${escapeHTML(s.email||'—')}</td>
      <td><span class="pill ${s.active?'':'off'}">${s.active?'Active':'Inactive'}</span></td>
      <td><button class="btn small ${s.active?'danger':'secondary'}" data-toggle="${s.id}" data-active="${!s.active}">${s.active?'Deactivate':'Activate'}</button></td>
    </tr>`).join('')||'<tr><td colspan="5" class="empty">No matching schools.</td></tr>';

    root.querySelectorAll('[data-toggle]').forEach(b=>b.onclick=async()=>{
      try{
        await setSchoolActive(b.dataset.toggle,b.dataset.active==='true');
        toast('School status updated');
        schoolsPage(root);
      }catch(e){toast(e.message);}
    });
  };
  $('#school-search').oninput=draw;
  $('#school-status-filter').onchange=draw;
  $('#add-school').onclick=showCreateSchool;
  draw();
}

function showCreateSchool(){
  const m=modal('Create school and administrator',`<form id="school-form">
    <div class="field"><label>School name *</label><input name="name" required maxlength="100" placeholder="e.g. HaniTech Primary School"></div>
    <div class="field"><label>School type *</label><select name="schoolType"><option>Elementary (Grade 1–8)</option><option>High School (Grade 9–12)</option><option>Elementary & High School (Grade 1–12)</option></select></div>
    <div class="form-row">
      <div class="field"><label>School email *</label><input name="email" type="email" required placeholder="school@example.com"></div>
      <div class="field"><label>Phone</label><input name="phone" placeholder="+251…"></div>
    </div>
    <div class="field"><label>Address</label><input name="address" placeholder="City / Subcity"></div>
    <hr style="border:0;border-top:1px solid var(--line);margin:14px 0">
    <div class="field"><label>School Admin full name *</label><input name="adminName" required></div>
    <div class="form-row">
      <div class="field"><label>School Admin email *</label><input name="adminEmail" type="email" required></div>
      <div class="field"><label>Temporary password * (min 8 chars)</label><input name="adminPassword" type="password" minlength="8" required></div>
    </div>
    <div class="hint">The administrator account is created securely on the server. Share the temporary password with the school admin through a secure channel.</div>
  </form>`);

  m.save.onclick=async()=>{
    const f=$('#school-form',m.root);
    if(!f.reportValidity()) return;
    const data=Object.fromEntries(new FormData(f));
    m.save.disabled=true;
    m.save.textContent='Creating…';
    try{
      const call=httpsCallable(functions,'createSchoolWithAdmin');
      await call(data);
      m.close();
      toast('School and admin account created');
      renderPage();
    }catch(e){
      m.save.disabled=false;
      m.save.textContent='Save';
      toast(e.message||'Could not create school');
    }
  };
}

async function superReportsPage(root){
  schoolsCache = await getSchools();
  const active = schoolsCache.filter(s=>s.active).length;
  const byType = {};
  schoolsCache.forEach(s=>{
    const t = s.schoolType || 'Other';
    byType[t] = (byType[t]||0) + 1;
  });
  root.innerHTML = welcome('Platform Reports','Cross-school summary and directory export.',`<button class="btn secondary" id="export-schools-csv">⬇ Export Schools CSV</button>`) +
  `<div class="grid stats">${stat('🏫',schoolsCache.length,'Registered Schools')}${stat('✓',active,'Active Schools')}${stat('Ⅱ',schoolsCache.length-active,'Suspended / Inactive')}${stat('📊',Object.keys(byType).length,'School Categories')}</div>
  <div class="card">
    <div class="card-head"><h3>Breakdown by School Type</h3></div>
    <div class="table-wrap"><table><thead><tr><th>School Type</th><th>Total Count</th><th>Share</th></tr></thead><tbody>
      ${Object.entries(byType).map(([type,cnt])=>`<tr><td><b>${escapeHTML(type)}</b></td><td>${cnt}</td><td>${schoolsCache.length?Math.round((cnt/schoolsCache.length)*100):0}%</td></tr>`).join('')||'<tr><td colspan="3" class="empty">No data available.</td></tr>'}
    </tbody></table></div>
  </div>`;

  $('#export-schools-csv').onclick=()=>{
    const lines = ['Name,Type,Email,Phone,Address,Status'];
    schoolsCache.forEach(s=>{
      lines.push([s.name,s.schoolType,s.email,s.phone,s.address,s.active?'Active':'Inactive'].map(v=>`"${String(v||'').replace(/"/g,'""')}"`).join(','));
    });
    const blob = new Blob([lines.join('\n')],{type:'text/csv;charset=utf-8;'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `hanitech-schools-${todayISO()}.csv`;
    a.click();
  };
}

function superSettingsPage(root){
  root.innerHTML = welcome('Platform Settings','HaniTech multi-tenant platform status and security policy.') +
  `<div class="grid two-col">
    <div class="card">
      <div class="card-head"><h3>Security & Provisioning Policy</h3></div>
      <div class="field"><label>Authentication Provider</label><input value="Firebase Email / Password" readonly></div>
      <div class="field"><label>Cloud Functions Region</label><input value="us-central1" readonly></div>
      <div class="field"><label>Tenant Isolation</label><input value="Strict schoolId Firestore Security Rules" readonly></div>
      <div class="hint">All school creation and initial School Admin role assignment runs exclusively via trusted server-side Admin SDK Cloud Functions.</div>
    </div>
    <div class="card">
      <div class="card-head"><h3>Default Academic Standards</h3></div>
      <p class="muted" style="font-size:12px">Each school administrator can customize their own Grading Scale, Pass Mark, and Academic Year inside their school workspace Settings.</p>
    </div>
  </div>`;
}

/* =========================================================
   STUDENT AND PARENT PORTAL
   ========================================================= */
async function portalPage(root){
  const {data} = await httpsCallable(functions,'myPortal')();
  root.innerHTML = welcome(`Welcome, ${escapeHTML(session.profile.name||'')}`, escapeHTML(data.schoolName)) + (data.students.map(s=>studentCard(s,true)).join('') || '<div class="card empty">No student is linked to this account. Contact the school.</div>');
}

// One student's record, used by the family portal and the public result lookup.
function studentCard(s,withPayments){
  const table = (heads,rows,empty)=>`<div class="table-wrap"><table><thead><tr>${heads.map(h=>`<th>${h}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(v=>`<td>${escapeHTML(v)}</td>`).join('')}</tr>`).join('')||`<tr><td colspan="${heads.length}" class="empty">${empty}</td></tr>`}</tbody></table></div>`;
  const rankText = r => r ? `${r.rank} / ${r.total}` : '—';
  return `<div class="card" style="margin-bottom:16px">
      <div class="card-head"><h3>${escapeHTML(s.fullName)} · ${escapeHTML(s.grade)} ${escapeHTML(s.section)} · ${escapeHTML(s.admissionNo)}</h3></div>
      <p>${s.rank ? `Average <b>${s.rank.avg.toFixed(1)}%</b> · Section rank ${rankText(s.rank.sectionRank)} · Grade rank ${rankText(s.rank.gradeRank)}` : 'Rankings have not been calculated yet.'}</p>
      <p>Attendance: ${Object.entries(s.attendance).map(([k,v])=>`${k} <b>${v}</b>`).join(' · ')}</p>
      <h4>Results</h4>
      ${table(['Subject','Semester','Exam','Score'], s.results.map(r=>[r.subject,r.semester,r.exam,`${r.score} / ${r.maxScore}`]), 'No results yet.')}
      ${withPayments?`<h4>Payments</h4>
      ${table(['Date','Fee','Period','Paid','Balance'], s.payments.map(p=>[p.date,p.feeType,p.period,formatMoney(p.amount),formatMoney(p.balance)]), 'No payments recorded.')}`:''}
    </div>`;
}

// Parents and students check results without an account: school, admission number and parent phone.
async function showResultLookup(){
  app.innerHTML=`<div class="login-shell"><section class="login-panel" style="grid-column:1/-1"><div class="login-box" style="max-width:720px;width:100%">
    <div class="brand-mark">HY</div><h2>ውጤት ለማየት · Check results</h2><p>የተማሪ መለያ ቁጥር እና ለት/ቤቱ የተሰጠውን የወላጅ ስልክ ያስገቡ።</p>
    <form id="lookup-form">
      <div class="field"><label>ት/ቤት · School</label><select name="schoolId" required><option value="">Loading…</option></select></div>
      <div class="field"><label>የመለያ ቁጥር · Admission number</label><input name="admissionNo" required maxlength="50" autocomplete="off"></div>
      <div class="field"><label>የወላጅ ስልክ · Parent phone</label><input name="phone" type="tel" required placeholder="09…"></div>
      <div class="error" id="lookup-error"></div>
      <button class="btn" type="submit">ውጤት አሳይ · Show results</button>
      <button class="btn secondary" type="button" id="lookup-back">ተመለስ · Back to sign in</button>
    </form>
    <div id="lookup-result" style="margin-top:16px"></div>
  </div></section></div>`;
  $('#lookup-back').onclick=()=>showLogin();
  const form=$('#lookup-form'), error=$('#lookup-error'), result=$('#lookup-result');
  form.onsubmit=async e=>{
    e.preventDefault();
    const button=form.querySelector('[type="submit"]');
    button.disabled=true; error.textContent=''; result.innerHTML='';
    try{
      const {data}=await httpsCallable(functions,'publicResult')(Object.fromEntries(new FormData(form)));
      result.innerHTML=`<p><b>${escapeHTML(data.schoolName)}</b></p>${studentCard(data.student,false)}`;
    }catch(err){ error.textContent=err.message; }
    button.disabled=false;
  };
  try{
    const {data}=await httpsCallable(functions,'publicSchools')();
    form.schoolId.innerHTML='<option value="">-- ት/ቤት ይምረጡ --</option>'+data.schools.map(x=>`<option value="${escapeHTML(x.id)}">${escapeHTML(x.name)}</option>`).join('');
    if(data.schools.length===1) form.schoolId.value=data.schools[0].id;
  }catch(err){ error.textContent=err.message; }
}

/* =========================================================
   ACCOUNTS (SCHOOL ADMIN ONLY)
   ========================================================= */
const MANAGED_ROLE_LABELS = {registrar:'Registrar', finance:'Finance', teacher:'Teacher', student:'Student', parent:'Parent'};
let accountEmail = '';

async function usersPage(root){
  const users = (await getSchoolUsers(session.profile.schoolId,accountEmail))
    .sort((a,b)=>String(a.name||'').localeCompare(String(b.name||'')));

  root.innerHTML = welcome('Accounts','Create sign-ins for staff, students and parents. Staff are listed; find a student or parent by email.','<button class="btn" id="add-user">＋ Add Account</button>') +
  `<div class="card"><div class="toolbar"><input class="search" id="account-email" type="email" placeholder="Find an account by email, then press Enter" value="${escapeHTML(accountEmail)}"></div><div class="table-wrap"><table>
    <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Actions</th></tr></thead>
    <tbody>${users.map(u=>`<tr>
      <td><b>${escapeHTML(u.name||'')}</b></td>
      <td>${escapeHTML(u.email||'')}</td>
      <td>${escapeHTML(MANAGED_ROLE_LABELS[u.role] || String(u.role||'').replaceAll('_',' '))}</td>
      <td><span class="pill ${u.active?'':'off'}">${u.active?'Active':'Inactive'}</span></td>
      <td class="actions">${u.role==='teacher'?`<button class="btn secondary small" data-classes="${escapeHTML(u.id)}">Classes (${(u.classIds||[]).length}) & subjects (${(u.subjects||[]).length||'all'})</button>`:''}${MANAGED_ROLE_LABELS[u.role]?`
        <button class="btn secondary small" data-reset="${escapeHTML(u.email||'')}">Send password reset</button>
        <button class="btn small ${u.active?'danger':'secondary'}" data-uid="${escapeHTML(u.id)}" data-active="${!u.active}">${u.active?'Deactivate':'Activate'}</button>`:'—'}</td>
    </tr>`).join('')||'<tr><td colspan="5" class="empty">No accounts yet.</td></tr>'}</tbody>
  </table></div></div>`;

  root.querySelectorAll('[data-reset]').forEach(b=>b.onclick=async()=>{
    try{ await sendReset(b.dataset.reset); toast('Password reset email sent'); }catch(e){ toast(e.message); }
  });
  root.querySelectorAll('[data-uid]').forEach(b=>b.onclick=async()=>{
    b.disabled=true;
    try{
      await httpsCallable(functions,'setSchoolUserActive')({uid:b.dataset.uid, active:b.dataset.active==='true'});
      toast('Account updated');
      renderPage();
    }catch(e){ b.disabled=false; toast(e.message); }
  });
  $('#add-user').onclick=showCreateUser;
  $('#account-email').onchange=e=>{ accountEmail=e.target.value.trim().toLowerCase(); renderPage(); };
  root.querySelectorAll('[data-classes]').forEach(b=>b.onclick=()=>showAssignClasses(users.find(u=>u.id===b.dataset.classes)));
}

async function showAssignClasses(teacher){
  const classes = await getSchoolCollection(session.profile.schoolId,'classes',200);
  const options = new Map(classes.map(c=>[classKey(c.name,c.section),`${c.name} ${c.section||''}`]).filter(([key])=>key));
  const current = new Set(teacher.classIds||[]);
  const subjectNames = [...new Set((await getSchoolCollection(session.profile.schoolId,'subjects',200)).map(x=>String(x.name||'').trim()).filter(Boolean))].sort((a,b)=>a.localeCompare(b));
  const mine = new Set(teacher.subjects||[]);
  const box = (name,value,label,on)=>`<label style="display:block;padding:6px 0"><input type="checkbox" name="${name}" value="${escapeHTML(value)}" ${on?'checked':''}> ${escapeHTML(label)}</label>`;
  const m=modal(`Classes and subjects for ${teacher.name||'teacher'}`, options.size
    ? `<form id="assign-form"><b>Classes</b>${[...options].sort((a,b)=>a[1].localeCompare(b[1],undefined,{numeric:true})).map(([key,label])=>box('classId',key,label,current.has(key))).join('')}
       <b style="display:block;margin-top:12px">Subjects the teacher can enter scores for</b><div class="hint">Tick none for a class teacher who enters all subjects.</div>${subjectNames.map(n=>box('subject',n,n,mine.has(n))).join('')||'<p class="muted">No subjects added yet.</p>'}</form><div class="hint">The teacher sees the change after signing in again.</div>`
    : '<p class="muted">Add classes on the Classes &amp; Sections page first.</p>', {hideSave:!options.size});
  if(!options.size) return;
  m.save.onclick=async()=>{
    m.save.disabled=true;
    try{
      const classIds=[...m.root.querySelectorAll('[name="classId"]:checked')].map(x=>x.value);
      const subjects=[...m.root.querySelectorAll('[name="subject"]:checked')].map(x=>x.value);
      await httpsCallable(functions,'setTeacherClasses')({uid:teacher.id, classIds, subjects});
      m.close();
      toast('Assignment saved');
      renderPage();
    }catch(e){ m.save.disabled=false; toast(e.message); }
  };
}

function showCreateUser(){
  const m=modal('Add account',`<form id="user-form">
    <div class="field"><label>Full name *</label><input name="name" required maxlength="100"></div>
    <div class="field"><label>Email *</label><input name="email" type="email" required></div>
    <div class="field"><label>Role *</label><select name="role">${Object.entries(MANAGED_ROLE_LABELS).map(([v,l])=>`<option value="${v}">${l}</option>`).join('')}</select></div>
    <div class="field" id="admission-field" hidden><label>Student admission number(s) *</label><input name="admissionNos" placeholder="For a parent, separate several with commas"></div>
    <div class="field"><label>Temporary password * (min 8 characters)</label><input name="password" type="password" minlength="8" required autocomplete="new-password"></div>
  </form>`);
  const role=m.root.querySelector('[name="role"]');
  role.onchange=()=>{ $('#admission-field',m.root).hidden=!['student','parent'].includes(role.value); };
  m.save.onclick=async()=>{
    const f=$('#user-form',m.root);
    if(!f.reportValidity()) return;
    m.save.disabled=true;
    m.save.textContent='Creating…';
    try{
      await httpsCallable(functions,'createSchoolUser')(Object.fromEntries(new FormData(f)));
      m.close();
      toast('Account created');
      renderPage();
    }catch(e){
      m.save.disabled=false;
      m.save.textContent='Save';
      toast(e.message||'Could not create account');
    }
  };
}

/* =========================================================
   SCHOOL WORKSPACE PAGES
   ========================================================= */
async function schoolProfilePage(root){
  const schoolId=session.profile.schoolId;
  if(!schoolId){
    root.innerHTML=welcome('School Profile','Your school information.')+'<div class="card"><b>School assignment is missing.</b><p class="muted">Your account does not have a valid schoolId. Contact HaniTech Super Admin to assign your school.</p></div>';
    return;
  }
  const school=await getSchool(schoolId);
  schoolCache=school;
  const editable = canWrite('schools');

  root.innerHTML=welcome('School Profile','View and update your school contact details and logo.')+
  `<div class="grid two-col">
    <div class="card">
      <div class="card-head"><h3>School Information</h3><span class="pill ${school.active?'':'off'}">${school.active?'Active':'Inactive'}</span></div>
      <form id="school-profile-form">
        <div class="field"><label for="profile-name">School name *</label><input id="profile-name" name="name" required maxlength="100" value="${escapeHTML(school.name||'')}" ${editable?'':'readonly'}></div>
        <div class="form-row">
          <div class="field"><label for="profile-email">School email *</label><input id="profile-email" name="email" type="email" required value="${escapeHTML(school.email||'')}" ${editable?'':'readonly'}></div>
          <div class="field"><label for="profile-phone">Phone number</label><input id="profile-phone" name="phone" type="tel" value="${escapeHTML(school.phone||'')}" ${editable?'':'readonly'}></div>
        </div>
        <div class="field"><label for="profile-address">Address</label><input id="profile-address" name="address" value="${escapeHTML(school.address||'')}" ${editable?'':'readonly'}></div>
        <div class="field"><label for="profile-logo">Logo URL (optional)</label><input id="profile-logo" name="logoUrl" type="url" placeholder="https://…" value="${escapeHTML(school.logoUrl||'')}" ${editable?'':'readonly'}></div>
        ${editable?`<div class="toolbar"><button class="btn" id="save-school-profile" type="submit">Save Changes</button><button class="btn secondary" id="reset-school-profile" type="reset">Reset</button></div>`:''}
        <p class="muted" id="profile-message" aria-live="polite"></p>
      </form>
    </div>
    <div class="card">
      <div class="card-head"><h3>School Branding & Platform Details</h3></div>
      <div style="display:flex;align-items:center;gap:14px;margin-bottom:16px">
        ${school.logoUrl?`<img src="${escapeHTML(school.logoUrl)}" alt="Logo" class="logo-preview" id="logo-preview-img">`:`<div class="brand-mark" id="logo-preview-fallback">${escapeHTML((school.name||'S').slice(0,2).toUpperCase())}</div>`}
        <div><b>${escapeHTML(school.name||'')}</b><br><span class="muted" style="font-size:12px">${escapeHTML(school.schoolType||'School')}</span></div>
      </div>
      <div class="field"><label>School ID</label><input value="${escapeHTML(school.id)}" readonly></div>
      <div class="field"><label>Academic Year</label><input value="${escapeHTML(school.academicYear||'2025/2026 (2018 E.C.)')}" readonly></div>
      <div class="hint">Logo URL and school contact info appear directly on printed Annual Student Report Cards.</div>
    </div>
  </div>`;

  if(editable){
    const form=$('#school-profile-form'),save=$('#save-school-profile'),message=$('#profile-message');
    form.onsubmit=async e=>{
      e.preventDefault();
      if(!form.reportValidity()) return;
      save.disabled=true;
      save.textContent='Saving…';
      message.textContent='';
      try{
        const values=Object.fromEntries(new FormData(form));
        await updateSchoolProfile(schoolId,values);
        schoolCache = {...schoolCache, ...values};
        session.profile.schoolName=values.name.trim();
        const topName = $('#topbar-school-name');
        if(topName) topName.textContent = values.name.trim();
        message.textContent='School profile updated successfully.';
        toast('School profile saved');
      }catch(err){
        message.textContent=err.message||'Could not save school profile.';
        toast(message.textContent);
      }finally{
        save.disabled=false;
        save.textContent='Save Changes';
      }
    };
    form.onreset=()=>{setTimeout(()=>{message.textContent='';},0);};
  }
}

async function schoolDashboard(root){
  const id=session.profile.schoolId;
  if(!id) throw new Error('Your account is not assigned to a school. Contact HaniTech.');
  const [c, attendance, payments, expenses] = await Promise.all([
    getSchoolCounts(id,['students','teachers','classes'].filter(canRead)),
    canRead('attendance') ? getBetween(id,'attendance',todayISO(),todayISO()) : Promise.resolve([]),
    canRead('payments') ? getTotals(id,'payments') : Promise.resolve({total:0}),
    canRead('expenses') ? getTotals(id,'expenses') : Promise.resolve({total:0})
  ]);

  const today = todayISO();
  const todayAtt = attendance.filter(a=>a.date === today);
  const presentCount = todayAtt.filter(a=>a.status === 'Present').length;
  const attDisplay = todayAtt.length ? `${presentCount}/${todayAtt.length} (${Math.round((presentCount/todayAtt.length)*100)}%)` : '0 logged';

  const totalFees = payments.total, totalExp = expenses.total;

  root.innerHTML=welcome(`Welcome, ${escapeHTML(session.profile.name||'School Admin')}!`,`Overview of ${escapeHTML(schoolCache?.name||'your school workspace')}.`)+
  `<div class="grid stats">
    ${canRead('students')?stat('♙',c.students,'Students'):''}
    ${canRead('teachers')?stat('♟',c.teachers,'Teachers'):''}
    ${canRead('classes')?stat('▤',c.classes,'Classes & Sections'):''}
    ${canRead('attendance')?stat('✓',attDisplay,`Today Attendance (${today})`):''}
  </div>
  <div class="grid stats" style="grid-template-columns:repeat(3,minmax(0,1fr))">
    ${stat('💰',formatMoney(totalFees),'Total Fees Collected')}
    ${stat('↗',formatMoney(totalExp),'Total Expenses')}
    ${stat('📈',formatMoney(totalFees - totalExp),'Net Balance')}
  </div>
  <div class="grid two-col">
    <div class="card">
      <div class="card-head"><h3>Academic Workspace</h3></div>
      <p class="muted" style="font-size:13px">Manage students, teachers, classes, attendance, semester results and annual report cards.</p>
      <div class="toolbar">
        <button class="btn" data-go="students">Students</button>
        <button class="btn secondary" data-go="attendance">Daily Attendance</button>
        <button class="btn secondary" data-go="results">Results & Report Cards</button>
        <button class="btn secondary" data-go="settings">Grading Scale</button>
      </div>
    </div>
    <div class="card">
      <div class="card-head"><h3>Finance & Reports</h3></div>
      <p class="muted" style="font-size:13px">Track student fee payments, school expenses, staff payroll and printable summary reports.</p>
      <div class="toolbar">
        <button class="btn" data-go="payments">Fees & Payments</button>
        <button class="btn secondary" data-go="expenses">Expenses</button>
        <button class="btn secondary" data-go="payroll">Payroll</button>
        <button class="btn secondary" data-go="reports">Reports</button>
      </div>
    </div>
  </div>`;
  // Show only what this role can open.
  if(!canRead('payments')) root.querySelectorAll('.grid.stats')[1]?.remove();
  root.querySelectorAll('[data-go]').forEach(b=>{
    if(!ROLE_MENUS[role()].includes(b.dataset.go)) b.remove();
    else b.onclick=()=>navigate(b.dataset.go);
  });
  root.querySelectorAll('.two-col > .card').forEach(card=>{ if(!card.querySelector('[data-go]')) card.remove(); });
}

/* =========================================================
   SCHOOL SETTINGS (CUSTOM GRADING SCALE & ACADEMIC YEAR)
   ========================================================= */
async function schoolSettingsPage(root){
  const id = session.profile.schoolId;
  const school = await getSchool(id);
  schoolCache = school;
  let scale = getGradingScale();
  const editable = canWrite('settings');

  let packages = getFeePackages();
  const renderPkgRows = () => {
    const tbody = $('#fee-pkg-rows');
    if(!tbody) return;
    tbody.innerHTML = packages.map((pkg, idx)=>`<tr>
      <td><input data-pfield="name" data-idx="${idx}" value="${escapeHTML(pkg.name)}" placeholder="e.g. Tuition Fee" style="max-width:160px;padding:7px 9px;border:1px solid #dfe5ee;border-radius:8px;font-weight:700" ${editable?'':'readonly'}></td>
      <td><input data-pfield="amount" data-idx="${idx}" type="number" min="0" step="1" value="${Number(pkg.amount||0)}" style="max-width:110px;padding:7px 9px;border:1px solid #dfe5ee;border-radius:8px;font-weight:700" ${editable?'':'readonly'}></td>
      <td><select data-pfield="billingCycle" data-idx="${idx}" style="padding:7px 9px;border:1px solid #dfe5ee;border-radius:8px" ${editable?'':'disabled'}>${['Monthly','Semester','Annual','One-Time'].map(c=>`<option ${pkg.billingCycle===c?'selected':''}>${c}</option>`).join('')}</select></td>
      <td><input data-pfield="grade" data-idx="${idx}" value="${escapeHTML(pkg.grade||'All Grades')}" placeholder="All Grades or Grade 8" style="max-width:120px;padding:7px 9px;border:1px solid #dfe5ee;border-radius:8px" ${editable?'':'readonly'}></td>
      ${editable?`<td><button class="btn danger small" data-del-pkg="${idx}">x</button></td>`:''}
    </tr>`).join('');
    if(editable){
      root.querySelectorAll('[data-pfield]').forEach(el=>{
        const handler = () => { const i = Number(el.dataset.idx); const f = el.dataset.pfield; packages[i][f] = f === 'amount' ? Number(el.value||0) : el.value; };
        el.oninput = handler; el.onchange = handler;
      });
      root.querySelectorAll('[data-del-pkg]').forEach(btn=>{
        btn.onclick = () => { packages.splice(Number(btn.dataset.delPkg), 1); renderPkgRows(); };
      });
    }
  };

  root.innerHTML = welcome('School Settings','Configure your school Academic Year, Pass Mark, Custom Grading Scale, and Fee Packages.') +
  `<div class="grid two-col">
    <div class="card">
      <div class="card-head"><h3>Grading Scale Configuration</h3>${editable?`<button class="btn secondary small" id="add-grade-row">＋ Add Grade Level</button>`:''}</div>
      <p class="muted" style="font-size:12px;margin-top:0">Set the minimum percentage required for each letter grade. Results and Annual Report Cards calculate letter grades automatically using this table.</p>
      <div class="table-wrap">
        <table>
          <thead><tr><th>Grade Label</th><th>Minimum Score (%)</th><th>Remark</th>${editable?'<th>Remove</th>':''}</tr></thead>
          <tbody id="grade-scale-rows"></tbody>
        </table>
      </div>
      ${editable?`<div class="toolbar" style="margin-top:16px">
        <button class="btn" id="save-grading-settings">Save Grading Scale</button>
        <button class="btn secondary" id="reset-default-scale">Reset to Default</button>
      </div>`:''}
    </div>
    <div class="card">
      <div class="card-head"><h3>Academic Preferences</h3></div>
      <div class="field"><label>Academic Year</label><input id="set-academic-year" value="${escapeHTML(school.academicYear||'2025/2026 (2018 E.C.)')}" placeholder="e.g. 2025/2026 (2018 E.C.)" ${editable?'':'readonly'}></div>
      <div class="field"><label>Minimum Pass Average (%)</label><input id="set-pass-mark" type="number" min="0" max="100" value="${Number(school.passMark??50)}" ${editable?'':'readonly'}></div>
      <div class="hint">
        <b>How Grading and Ranking Work:</b><br>
        - <b>Letter Grade:</b> Computed automatically from the percentage score using your Grading Scale.<br>
        - <b>Section Rank:</b> Ranks students within the same Grade and Section.<br>
        - <b>Grade Rank:</b> Ranks students across all sections of the same Grade.<br>
        - <b>School Rank:</b> Ranks students across the entire school.
      </div>
    </div>
  </div>
  <div class="card" style="margin-top:16px">
    <div class="card-head">
      <div><h3>Fee Packages and Pricing (ETB)</h3><p class="muted" style="font-size:12px;margin:2px 0 0">Set how much each package costs (Tuition, Registration, Transport, Uniform, etc.). Selecting a package in Fees and Payments auto-fills its fee amount.</p></div>
      ${editable?`<button class="btn secondary small" id="add-pkg-row">+ Add Fee Package</button>`:''}
    </div>
    <div class="table-wrap"><table><thead><tr><th>Package Name</th><th>Amount (ETB)</th><th>Billing Cycle</th><th>Grade</th>${editable?'<th>Remove</th>':''}</tr></thead><tbody id="fee-pkg-rows"></tbody></table></div>
    ${editable?`<div class="toolbar" style="margin-top:16px"><button class="btn" id="save-fee-packages">Save Fee Packages</button><button class="btn secondary" id="reset-default-pkgs">Reset Default Packages</button></div>`:''}
  </div>`;

  const renderRows = () => {
    $('#grade-scale-rows').innerHTML = scale.map((item, idx)=>`<tr>
      <td><input data-gfield="grade" data-idx="${idx}" value="${escapeHTML(item.grade)}" style="max-width:90px;padding:7px 9px;border:1px solid #dfe5ee;border-radius:8px;font-weight:700" ${editable?'':'readonly'}></td>
      <td><input data-gfield="min" data-idx="${idx}" type="number" min="0" max="100" step="0.1" value="${Number(item.min)}" style="max-width:110px;padding:7px 9px;border:1px solid #dfe5ee;border-radius:8px" ${editable?'':'readonly'}></td>
      <td><input data-gfield="remark" data-idx="${idx}" value="${escapeHTML(item.remark||'')}" placeholder="e.g. Excellent" style="max-width:160px;padding:7px 9px;border:1px solid #dfe5ee;border-radius:8px" ${editable?'':'readonly'}></td>
      ${editable?`<td><button class="btn danger small" data-del-grade="${idx}">✕</button></td>`:''}
    </tr>`).join('');

    if(editable){
      root.querySelectorAll('[data-gfield]').forEach(inp=>{
        inp.oninput = () => {
          const i = Number(inp.dataset.idx);
          const f = inp.dataset.gfield;
          scale[i][f] = f === 'min' ? Number(inp.value) : inp.value;
        };
      });
      root.querySelectorAll('[data-del-grade]').forEach(btn=>{
        btn.onclick = () => {
          if(scale.length <= 1) return toast('At least one grade level is required.');
          scale.splice(Number(btn.dataset.delGrade), 1);
          renderRows();
        };
      });
    }
  };

  renderRows();
  renderPkgRows();

  if(editable){
    $('#add-pkg-row').onclick = () => { packages.push({id: 'pkg_'+Date.now(), name:'Custom Fee', amount:0, billingCycle:'Monthly', grade:'All Grades', description:''}); renderPkgRows(); };
    $('#reset-default-pkgs').onclick = () => { packages = DEFAULT_FEE_PACKAGES.map(p=>({...p})); renderPkgRows(); toast('Default fee packages loaded (click Save to apply)'); };
    $('#save-fee-packages').onclick = async () => {
      const cleaned = packages.map((p, idx)=>({ id: p.id || `pkg_${idx+1}`, name: String(p.name||'').trim(), amount: Number(p.amount||0), billingCycle: String(p.billingCycle||'Monthly').trim(), grade: String(p.grade||'All Grades').trim() || 'All Grades', description: String(p.description||'').trim() })).filter(p=>p.name);
      if(!cleaned.length) return toast('Please add at least one fee package.');
      const btn = $('#save-fee-packages'); btn.disabled = true; btn.textContent = 'Saving...';
      try{ await updateSchoolSettings(id, {feePackages: cleaned}); schoolCache = {...schoolCache, feePackages: cleaned}; packages = cleaned; renderPkgRows(); toast('Fee packages saved'); }catch(e){ toast(e.message); }finally{ btn.disabled = false; btn.textContent = 'Save Fee Packages'; }
    };
    $('#add-grade-row').onclick = () => {
      scale.push({grade:'NEW', min:0, remark:''});
      renderRows();
    };
    $('#reset-default-scale').onclick = () => {
      scale = [...DEFAULT_GRADING_SCALE].map(x=>({...x}));
      renderRows();
      toast('Default scale loaded (click Save to apply)');
    };
    $('#save-grading-settings').onclick = async () => {
      const cleaned = scale
        .map(x=>({grade:String(x.grade||'').trim(), min:Number(x.min||0), remark:String(x.remark||'').trim()}))
        .filter(x=>x.grade)
        .sort((a,b)=>b.min - a.min);
      if(!cleaned.length) return toast('Please enter at least one valid grade.');
      const btn = $('#save-grading-settings');
      btn.disabled = true;
      btn.textContent = 'Saving…';
      try{
        const academicYear = $('#set-academic-year').value.trim();
        const passMark = Number($('#set-pass-mark').value || 50);
        await updateSchoolSettings(id, {gradingScale: cleaned, academicYear, passMark});
        schoolCache = {...schoolCache, gradingScale: cleaned, academicYear, passMark};
        scale = cleaned;
        renderRows();
        toast('Grading scale & settings saved');
      }catch(e){
        toast(e.message);
      }finally{
        btn.disabled = false;
        btn.textContent = 'Save Grading Scale';
      }
    };
  }
}

/* =========================================================
   ATTENDANCE PAGE (SINGLE + BULK CLASS ATTENDANCE)
   ========================================================= */
let attendanceDay = '';

async function attendancePage(root){
  const id = session.profile.schoolId;
  const day = attendanceDay || todayISO();
  const [rows, classList] = await Promise.all([
    getBetween(id,'attendance',day,day),
    classOptions()
  ]);
  const writable = canWrite('attendance');
  const deletable = canDelete('attendance');

  root.innerHTML = welcome('Attendance','Track daily student & staff attendance or mark an entire class at once.',
    `<div class="actions"><button class="btn secondary" id="att-report-btn">📊 Monthly report</button>${writable?'<button class="btn secondary" id="bulk-att-btn">✓ Bulk Class Attendance</button><button class="btn" id="add-att-btn">＋ Single Record</button>':''}</div>`
  ) +
  `<div class="card">
    <div class="toolbar">
      <input class="search" id="att-search" placeholder="Search name or ID…">
      <input class="filter-select" id="att-date-filter" type="date" value="${day}">
      <select class="filter-select" id="att-status-filter">
        <option value="">All Statuses</option>
        <option>Present</option><option>Absent</option><option>Late</option><option>Excused</option>
      </select>
      <button class="btn secondary small" id="att-clear-filters">Reset Filters</button>
    </div>
    <div class="table-wrap">
      <table>
        <thead><tr><th>Date</th><th>Name</th><th>ID / Admission</th><th>Grade & Section</th><th>Status</th>${deletable?'<th>Actions</th>':''}</tr></thead>
        <tbody id="att-rows"></tbody>
      </table>
    </div>
  </div>`;

  $('#att-report-btn').onclick = ()=>attendanceReport({schoolId:id, schoolName:schoolCache?.name||'', classes:classList, month:day.slice(0,7)});

  const draw = () => {
    const q = $('#att-search').value.toLowerCase();
    const dFilter = $('#att-date-filter').value;
    const sFilter = $('#att-status-filter').value;

    const filtered = rows
      .filter(r=>{
        const matchQ = `${r.personName||''} ${r.personId||''} ${r.grade||''} ${r.section||''}`.toLowerCase().includes(q);
        const matchD = !dFilter || r.date === dFilter;
        const matchS = !sFilter || r.status === sFilter;
        return matchQ && matchD && matchS;
      })
      .sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')));

    $('#att-rows').innerHTML = filtered.map(r=>{
      const pillCls = r.status==='Present'?'':r.status==='Absent'?'off':r.status==='Late'?'warn':'info';
      return `<tr>
        <td>${escapeHTML(r.date||'—')}</td>
        <td><b>${escapeHTML(r.personName||'—')}</b></td>
        <td>${escapeHTML(r.personId||'—')}</td>
        <td>${escapeHTML(r.grade||'—')} ${escapeHTML(r.section||'')}</td>
        <td><span class="pill ${pillCls}">${escapeHTML(r.status||'—')}</span></td>
        ${deletable?`<td><button class="btn danger small" data-del-att="${r.id}">Delete</button></td>`:''}
      </tr>`;
    }).join('') || `<tr><td colspan="${deletable?6:5}" class="empty">No attendance records found.</td></tr>`;

    if(deletable){
      root.querySelectorAll('[data-del-att]').forEach(btn=>{
        btn.onclick = async () => {
          if(!confirm('Delete this attendance record?')) return;
          try{
            await deleteSchoolRecord(id,'attendance',btn.dataset.delAtt);
            const idx = rows.findIndex(x=>x.id===btn.dataset.delAtt);
            if(idx>-1) rows.splice(idx,1);
            draw();
            toast('Attendance deleted');
          }catch(e){toast(e.message);}
        };
      });
    }
  };

  $('#att-search').oninput = draw;
  $('#att-date-filter').onchange = e=>{ attendanceDay = e.target.value; renderPage(); };
  $('#att-status-filter').onchange = draw;
  $('#att-clear-filters').onclick = () => {
    attendanceDay = '';
    renderPage();
  };

  if(writable){
    $('#add-att-btn').onclick = () => {
      const m = modal('Log Attendance Record', `<form id="single-att-form">
        <div class="form-row">
          <div class="field"><label>Date *</label><input name="date" type="date" value="${todayISO()}" required></div>
          <div class="field"><label>Status *</label><select name="status"><option>Present</option><option>Absent</option><option>Late</option><option>Excused</option></select></div>
        </div>
        <div class="field"><label>Student / Staff Name *</label><input name="personName" required></div>
        <div class="form-row">
          <div class="field"><label>Admission / Employee ID</label><input name="personId"></div>
          <div class="field"><label>Grade / Section</label><input name="grade" placeholder="e.g. Grade 8"></div>
        </div>
      </form>`);
      m.save.onclick = async () => {
        const f = $('#single-att-form', m.root);
        if(!f.reportValidity()) return;
        const data = Object.fromEntries(new FormData(f));
        try{
          const ref = await addSchoolRecord(id,'attendance',data);
          if(data.date===day) rows.unshift({id:ref.id,...data});
          m.close();
          draw();
          toast('Attendance saved');
        }catch(e){toast(e.message);}
      };
    };

    $('#bulk-att-btn').onclick = () => {
      if(!classList.length) return toast('No classes are available. Add or assign classes first.');
      let students = [];
      const m = modal('Bulk Class Attendance', `
        <div class="form-row">
          <div class="field"><label>Date *</label><input id="bulk-date" type="date" value="${todayISO()}" required></div>
          <div class="field"><label>Class</label><select id="bulk-class">${classList.map(([key,label])=>`<option value="${escapeHTML(key)}">${escapeHTML(label)}</option>`).join('')}</select></div>
        </div>
        <div class="table-wrap" style="max-height:320px;border:1px solid var(--line);border-radius:10px">
          <table><thead><tr><th>Student</th><th>Admission</th><th>Grade/Sec</th><th>Status</th></tr></thead><tbody id="bulk-student-list"></tbody></table>
        </div>
      `, {wide:true, saveLabel:'Save Class Attendance'});

      const renderList = async () => {
        const classId = $('#bulk-class', m.root).value;
        m.save.disabled = true;
        const [list, taken] = await Promise.all([
          getWhere(id,'students',{classId}),
          getWhere(id,'attendance',{classId, date:$('#bulk-date', m.root).value})
        ]);
        if(classId !== $('#bulk-class', m.root).value) return;
        students = list.sort((a,b)=>String(a.fullName).localeCompare(String(b.fullName)));
        const matched = students;
        m.save.disabled = false;
        $('#bulk-student-list', m.root).innerHTML = matched.map(s=>`<tr>
          <td><b>${escapeHTML(s.fullName)}</b></td>
          <td>${escapeHTML(s.admissionNo||'—')}</td>
          <td>${escapeHTML(s.grade||'')} ${escapeHTML(s.section||'')}</td>
          <td>
            <select data-stu-id="${s.id}" style="padding:6px 8px;border:1px solid #dfe5ee;border-radius:8px">
              <option value="Present">Present</option>
              <option value="Absent">Absent</option>
              <option value="Late">Late</option>
              <option value="Excused">Excused</option>
            </select>
          </td>
        </tr>`).join('') || '<tr><td colspan="4" class="empty">No students in this class.</td></tr>';
        // Keep what was already saved for this day, so retaking it does not reset anyone to Present.
        for(const t of taken){
          const select = m.root.querySelector(`[data-stu-id="${t.studentId}"]`);
          if(select) select.value = t.status;
        }
      };

      const reload = () => renderList().catch(e=>toast(e.message));
      $('#bulk-class', m.root).onchange = reload;
      $('#bulk-date', m.root).onchange = reload;
      reload();

      m.save.onclick = async () => {
        const date = $('#bulk-date', m.root).value;
        if(!date) return toast('Please choose a date.');
        const selects = [...m.root.querySelectorAll('[data-stu-id]')];
        if(!selects.length) return toast('No students to save.');
        m.save.disabled = true;
        m.save.textContent = 'Saving…';
        try{
          const batchItems = selects.map(sel=>{
            const st = students.find(x=>x.id===sel.dataset.stuId);
            return {
              date,
              personName: st.fullName,
              personId: st.admissionNo || st.id,
              grade: st.grade || '',
              section: st.section || '',
              status: sel.value
            };
          });
          await addSchoolRecordsBatch(id,'attendance',batchItems);
          const refreshed = await getBetween(id,'attendance',day,day);
          rows.length = 0;
          rows.push(...refreshed);
          m.close();
          draw();
          toast(`Saved attendance for ${batchItems.length} students`);
        }catch(e){
          m.save.disabled = false;
          m.save.textContent = 'Save Class Attendance';
          toast(e.message);
        }
      };
    };
  }
  draw();
}

/* =========================================================
   RESULTS, RANKINGS (SECTION/GRADE/SCHOOL) & ANNUAL REPORT CARD
   ========================================================= */
let resultsClass = '';

// The classes this user can open, as [classId, label] pairs.
async function classOptions(){
  const classes = await getSchoolCollection(session.profile.schoolId,'classes',200);
  const map = new Map(classes.map(c=>[classKey(c.name,c.section),`${c.name} ${c.section||''}`]).filter(([key])=>key));
  if(session.profile.role==='teacher'){
    for(const key of [...map.keys()]) if(!(session.profile.classIds||[]).includes(key)) map.delete(key);
  }
  return [...map].sort((a,b)=>a[1].localeCompare(b[1],undefined,{numeric:true}));
}

async function resultsPage(root){
  const id = session.profile.schoolId;
  const yearId = yearKey(schoolCache?.academicYear);
  const options = await classOptions();
  if(!options.length){
    root.innerHTML = welcome('Results, Rankings & Report Cards', session.profile.role==='teacher' ? 'No classes are assigned to you yet.' : 'Add classes on the Classes & Sections page first.');
    return;
  }
  if(!options.some(([key])=>key===resultsClass)) resultsClass = options[0][0];
  const [results, students, subjects, exams, summaries] = await Promise.all([
    getWhere(id,'results',{classId:resultsClass, yearId}),
    getWhere(id,'students',{classId:resultsClass}),
    getSchoolCollection(id,'subjects',200),
    getSchoolCollection(id,'exams',200),
    getWhere(id,'summaries',{classId:resultsClass, yearId})
  ]);

  const writable = canWrite('results');
  const deletable = canDelete('results');
  const editable = canEdit('results');

  const grades = [...new Set([...students.map(s=>s.grade), ...results.map(r=>r.grade)].filter(Boolean))].sort();
  const sections = [...new Set([...students.map(s=>s.section), ...results.map(r=>r.section)].filter(Boolean))].sort();

  root.innerHTML = welcome(
    'Results, Rankings & Report Cards',
    'Enter semester results with automatic Letter Grades, Section/Grade/School Rankings, and printable Annual Student Report Cards.',
    writable ? `<div class="actions"><button class="btn secondary" id="import-results-btn">📥 Import Excel / CSV</button><button class="btn" id="add-result-btn">＋ Add Result</button></div>` : ''
  ) +
  `<div class="toolbar">
    <select class="filter-select" id="results-class">${options.map(([key,label])=>`<option value="${escapeHTML(key)}" ${key===resultsClass?'selected':''}>${escapeHTML(label)}</option>`).join('')}</select>
    ${canWrite('settings')?'<button class="btn secondary small" id="calc-rankings">↻ Calculate rankings</button>':''}
    <span class="muted" style="font-size:11px">Ranks are as of the last calculation.</span>
  </div>
  <div class="toolbar">
    <button class="btn dark small" data-rtab="standings">🏆 Student Rankings & Report Cards</button>
    <button class="btn secondary small" data-rtab="entries">📋 Subject Score Entries (${results.length})</button>
  </div>
  <div id="results-view-root"></div>`;

  $('#results-class').onchange = e=>{ resultsClass = e.target.value; renderPage(); };
  if($('#calc-rankings')) $('#calc-rankings').onclick = async e=>{
    const button = e.currentTarget;
    button.disabled = true;
    try{
      const res = await httpsCallable(functions,'calculateRankings')();
      toast(`Rankings calculated for ${res.data?.students ?? 0} students`);
      renderPage();
    }catch(err){ button.disabled = false; toast(err.message); }
  };

  let subTab = 'standings';

  const renderStandings = () => {
    const view = $('#results-view-root');
    view.innerHTML = `<div class="card">
      <div class="toolbar">
        <input class="search" id="rank-search" placeholder="Search student name or admission no…">
        <select class="filter-select" id="rank-semester">
          <option value="ALL">Annual (Both Semesters)</option>
          <option value="Semester 1">Semester 1 Only</option>
          <option value="Semester 2">Semester 2 Only</option>
        </select>
      </div>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Student</th>
              <th>Admission</th>
              <th>Grade & Section</th>
              <th>Subjects</th>
              <th>Average (%)</th>
              <th>Grade</th>
              <th>Section Rank</th>
              <th>Grade Rank</th>
              <th>School Rank</th>
              <th>Annual Card</th>
            </tr>
          </thead>
          <tbody id="rank-rows"></tbody>
        </table>
      </div>
    </div>`;

    const drawRanks = () => {
      const q = $('#rank-search').value.toLowerCase();
      const sem = $('#rank-semester').value;
      const term = sem==='ALL' ? 'ALL' : sem==='Semester 1' ? 'S1' : 'S2';
      const list = summaries.filter(s=>s[term]).map(s=>({key:s.admissionNo, student:s, avgPct:s[term].avg, subjectCount:s[term].subjects,
          sectionRank:s[term].sectionRank, gradeRank:s[term].gradeRank, schoolRank:s[term].schoolRank}))
        .filter(item=>{
          const st = item.student;
          const matchQ = `${st.fullName||''} ${st.admissionNo||''}`.toLowerCase().includes(q);
          return matchQ;
        })
        .sort((a,b)=>(a.sectionRank.rank||9999)-(b.sectionRank.rank||9999) || b.avgPct - a.avgPct);

      $('#rank-rows').innerHTML = list.map(item=>{
        const st = item.student;
        const gObj = computeGrade(item.avgPct);
        return `<tr>
          <td><b>${escapeHTML(st.fullName||'—')}</b></td>
          <td>${escapeHTML(st.admissionNo||'—')}</td>
          <td>${escapeHTML(st.grade||'—')} ${escapeHTML(st.section||'')}</td>
          <td>${item.subjectCount}</td>
          <td><b>${item.avgPct.toFixed(1)}%</b></td>
          <td><span class="grade-badge">${escapeHTML(gObj.grade)}</span></td>
          <td><span class="rank-badge">#${item.sectionRank.rank} / ${item.sectionRank.total}</span></td>
          <td><span class="rank-badge">#${item.gradeRank.rank} / ${item.gradeRank.total}</span></td>
          <td><span class="rank-badge">#${item.schoolRank.rank} / ${item.schoolRank.total}</span></td>
          <td><button class="btn small" data-print-card="${escapeHTML(item.key)}">🖨 Report Card</button></td>
        </tr>`;
      }).join('') || `<tr><td colspan="10" class="empty">No rankings for this class yet. Add results, then the School Admin selects Calculate rankings.</td></tr>`;

      view.querySelectorAll('[data-print-card]').forEach(btn=>{
        btn.onclick = () => openStudentReportCard(btn.dataset.printCard, students, results);
      });
    };

    $('#rank-search').oninput = drawRanks;
    $('#rank-semester').onchange = drawRanks;
    drawRanks();
  };

  const renderEntries = () => {
    const view = $('#results-view-root');
    view.innerHTML = `<div class="card">
      <div class="toolbar">
        <input class="search" id="res-search" placeholder="Search student, subject, exam…">
        <select class="filter-select" id="res-sem-filter">
          <option value="">All Semesters</option>
          <option>Semester 1</option>
          <option>Semester 2</option>
        </select>
        <select class="filter-select" id="res-grade-filter">
          <option value="">All Grades</option>
          ${grades.map(g=>`<option>${escapeHTML(g)}</option>`).join('')}
        </select>
      </div>
      <div class="table-wrap">
        <table>
          <thead id="res-entry-head"></thead>
          <tbody id="res-entry-rows"></tbody>
        </table>
      </div>
    </div>`;

    const drawEntries = () => {
      $('[data-rtab="entries"]').textContent = `📋 Subject Score Entries (${results.length})`;
      const q = $('#res-search').value.toLowerCase();
      const semF = $('#res-sem-filter').value;
      const grF = $('#res-grade-filter').value;

      const filtered = results.filter(r=>{
        const matchQ = `${r.studentName||''} ${r.admissionNo||''} ${r.subject||''} ${r.exam||''}`.toLowerCase().includes(q);
        const matchSem = !semF || (r.semester||'Semester 1') === semF;
        const matchGr = !grF || r.grade === grF;
        return matchQ && matchSem && matchGr;
      });

      // One row per student, semester and exam; each subject is a column.
      const subjectOf = r=>String(r.subject||'—').trim();
      const columns = [...new Set(filtered.map(subjectOf))].sort((x,y)=>x.localeCompare(y));
      const rows = new Map();
      for(const r of filtered){
        const key = JSON.stringify([r.studentId||r.admissionNo, r.semester||'Semester 1', r.exam||'']);
        if(!rows.has(key)) rows.set(key,[]);
        rows.get(key).push(r);
      }
      const percent = r=>Number(r.score||0)/(Number(r.maxScore||100)||100)*100;
      const scoreCell = r=>{
        const mx = Number(r.maxScore||100)||100;
        const text = `${Number(r.score||0)}${mx===100?'':' / '+mx}`;
        return `<div class="actions" style="flex-wrap:nowrap">
          ${editable&&mySubject(r.subject)?`<button class="btn secondary small" data-edit-res="${r.id}" title="Edit">${text} ✎</button>`:`<b>${text}</b>`}
          ${deletable?`<button class="btn danger small" data-del-res="${r.id}" title="Delete">✕</button>`:''}
        </div>`;
      };

      $('#res-entry-head').innerHTML = `<tr><th>Student</th><th>Admission</th><th>Grade / Sec</th><th>Semester</th><th>Exam</th>
        ${columns.map(c=>`<th>${escapeHTML(c)}</th>`).join('')}<th>Average</th><th>Grade</th></tr>`;

      $('#res-entry-rows').innerHTML = [...rows.values()]
        .sort((x,y)=>String(x[0].studentName||'').localeCompare(String(y[0].studentName||'')))
        .map(list=>{
          const r = list[0];
          const avg = list.reduce((sum,x)=>sum+percent(x),0)/list.length;
          return `<tr>
            <td><b>${escapeHTML(r.studentName||'—')}</b></td>
            <td>${escapeHTML(r.admissionNo||'—')}</td>
            <td>${escapeHTML(r.grade||'—')} ${escapeHTML(r.section||'')}</td>
            <td><span class="pill info">${escapeHTML(r.semester||'Semester 1')}</span></td>
            <td>${escapeHTML(r.exam||'—')}</td>
            ${columns.map(c=>`<td>${list.filter(x=>subjectOf(x)===c).map(scoreCell).join('')||'—'}</td>`).join('')}
            <td><b>${avg.toFixed(1)}%</b></td>
            <td><span class="grade-badge">${escapeHTML(computeGrade(avg).grade)}</span></td>
          </tr>`;
        }).join('') || `<tr><td colspan="7" class="empty">No score entries found.</td></tr>`;

      view.querySelectorAll('[data-edit-res]').forEach(btn=>{
        btn.onclick = () => {
          const item = results.find(x=>x.id===btn.dataset.editRes);
          if(item) openResultModal(item);
        };
      });
      view.querySelectorAll('[data-del-res]').forEach(btn=>{
        btn.onclick = async () => {
          if(!confirm('Delete this score entry?')) return;
          try{
            await deleteSchoolRecord(id,'results',btn.dataset.delRes);
            const idx = results.findIndex(x=>x.id===btn.dataset.delRes);
            if(idx>-1) results.splice(idx,1);
            drawEntries();
            toast('Result deleted');
          }catch(e){toast(e.message);}
        };
      });
    };

    $('#res-search').oninput = drawEntries;
    $('#res-sem-filter').onchange = drawEntries;
    $('#res-grade-filter').onchange = drawEntries;
    drawEntries();
  };

  // Add every subject for one student in one go. Scores already saved are filled in and updated, not duplicated.
  const openScoreSheet = () => {
    const gradeKey = g=>String(g||'').toLowerCase().replace(/grade/g,'').trim();
    const same = (a,b)=>String(a||'').trim().toLowerCase()===String(b||'').trim().toLowerCase();
    const m = modal('Add Student Results', `<form id="sheet-form">
      <div class="field"><label>Student *</label><select name="student" id="sh-student" required>
        <option value="">-- Choose student --</option>
        ${students.map(s=>`<option value="${escapeHTML(s.id)}">${escapeHTML(s.fullName)} (${escapeHTML(s.admissionNo||'No ID')})</option>`).join('')}
      </select></div>
      <div class="form-row">
        <div class="field"><label>Semester *</label><select name="semester" id="sh-semester"><option>Semester 1</option><option>Semester 2</option></select></div>
        <div class="field"><label>Exam / Assessment *</label>
          <input name="exam" id="sh-exam" list="sh-exams" required value="${escapeHTML(exams[0]?.name||'Final Exam')}">
          <datalist id="sh-exams">${exams.map(e=>`<option value="${escapeHTML(e.name)}">`).join('')}</datalist>
        </div>
      </div>
      <div class="field"><label>Maximum Score *</label><input id="sh-max" type="number" step="0.1" min="1" required value="100"></div>
      <div id="sh-subjects"><p class="muted">Choose a student to enter scores.</p></div>
    </form>`);

    let rows = [];
    const drawSubjects = () => {
      const st = students.find(x=>x.id===$('#sh-student', m.root).value);
      if(!st){ rows = []; $('#sh-subjects', m.root).innerHTML = '<p class="muted">Choose a student to enter scores.</p>'; return; }
      const semester = $('#sh-semester', m.root).value, exam = $('#sh-exam', m.root).value;
      const saved = results.filter(r=>(r.studentId===st.id || same(r.admissionNo,st.admissionNo)) && (r.semester||'Semester 1')===semester && same(r.exam,exam));
      const ofGrade = subjects.filter(x=>gradeKey(x.grade)===gradeKey(st.grade));
      const names = [...new Set([...(ofGrade.length?ofGrade:subjects).map(x=>String(x.name||'').trim()), ...saved.map(r=>String(r.subject||'').trim())].filter(Boolean))].sort((a,b)=>a.localeCompare(b));
      rows = names.filter(mySubject).map(subject=>({subject, old:saved.find(r=>same(r.subject,subject))}));
      $('#sh-subjects', m.root).innerHTML = rows.map((row,i)=>`<div class="field">
        <label>${escapeHTML(row.subject)}${row.old?` (saved, out of ${Number(row.old.maxScore||100)})`:''}</label>
        <input type="number" step="0.1" min="0" data-score="${i}" value="${row.old?.score??''}" placeholder="Leave empty to skip">
      </div>`).join('') || '<p class="muted">None of your assigned subjects apply to this student.</p>';
    };
    ['#sh-student','#sh-semester','#sh-exam'].forEach(sel=>$(sel, m.root).onchange = drawSubjects);

    m.save.onclick = async () => {
      const f = $('#sheet-form', m.root);
      if(!f.reportValidity()) return;
      const st = students.find(x=>x.id===$('#sh-student', m.root).value);
      const semester = $('#sh-semester', m.root).value, exam = $('#sh-exam', m.root).value.trim();
      const newMax = Number($('#sh-max', m.root).value);
      const changes = [];
      for(const [i,row] of rows.entries()){
        const text = $(`[data-score="${i}"]`, m.root).value;
        if(text==='') continue;
        const score = Number(text), maxScore = row.old ? Number(row.old.maxScore||100) : newMax;
        if(score<0 || score>maxScore) return toast(`${row.subject}: score must be between 0 and ${maxScore}.`);
        if(row.old && Number(row.old.score)===score) continue;
        const percentage = Number((score/maxScore*100).toFixed(2));
        changes.push({old:row.old, payload:{
          studentName:st.fullName||'', admissionNo:String(st.admissionNo||''), grade:st.grade||'', section:st.section||'',
          semester, subject:row.subject, exam, score, maxScore, percentage, letterGrade:computeGrade(percentage).grade
        }});
      }
      if(!changes.length) return toast('Enter at least one new or changed score.');
      m.save.disabled = true;
      let done = 0;
      try{
        for(const {old,payload} of changes){
          if(old){
            await updateSchoolRecord(id,'results',old.id,payload);
            Object.assign(old, payload);
          } else {
            const ref = await addSchoolRecord(id,'results',payload);
            results.unshift({id:ref.id, studentId:st.id, ...payload});
          }
          done++;
        }
        toast(`${done} score${done===1?'':'s'} saved`);
        m.close();
      }catch(e){
        m.save.disabled = false;
        toast(`Saved ${done} of ${changes.length}. ${e.message}`);
        drawSubjects();
      }
      if(subTab === 'standings') renderStandings();
      else renderEntries();
    };
  };

  const openResultModal = (existing=null) => {
    const isEdit = !!existing;
    if(!existing && students.length && subjects.length) return openScoreSheet();
    const m = modal(isEdit ? 'Edit Student Result' : 'Add Student Result', `<form id="result-form">
      ${students.length && !isEdit ? `<div class="field">
        <label>Select Registered Student (auto-fills details)</label>
        <select id="pick-student">
          <option value="">-- Choose student or type manually below --</option>
          ${students.map(s=>`<option value="${s.id}">${escapeHTML(s.fullName)} (${escapeHTML(s.admissionNo||'No ID')} · ${escapeHTML(s.grade||'')} ${escapeHTML(s.section||'')})</option>`).join('')}
        </select>
      </div>` : ''}
      <div class="form-row">
        <div class="field"><label>Student Name *</label><input name="studentName" id="rf-name" required value="${escapeHTML(existing?.studentName||'')}"></div>
        <div class="field"><label>Admission Number *</label><input name="admissionNo" id="rf-adm" required value="${escapeHTML(existing?.admissionNo||'')}"></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Grade *</label><input name="grade" id="rf-grade" required placeholder="e.g. Grade 8" value="${escapeHTML(existing?.grade||'')}"></div>
        <div class="field"><label>Section *</label><input name="section" id="rf-section" required placeholder="e.g. A" value="${escapeHTML(existing?.section||'')}"></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Semester *</label>
          <select name="semester">
            <option ${(existing?.semester||'Semester 1')==='Semester 1'?'selected':''}>Semester 1</option>
            <option ${existing?.semester==='Semester 2'?'selected':''}>Semester 2</option>
          </select>
        </div>
        <div class="field"><label>Subject *</label>
          <input name="subject" list="subject-options" required placeholder="e.g. Mathematics" value="${escapeHTML(existing?.subject||'')}">
          <datalist id="subject-options">${subjects.map(s=>`<option value="${escapeHTML(s.name)}">`).join('')}</datalist>
        </div>
      </div>
      <div class="form-row">
        <div class="field"><label>Exam / Assessment *</label>
          <input name="exam" list="exam-options" required placeholder="e.g. Final Exam" value="${escapeHTML(existing?.exam||'Final Exam')}">
          <datalist id="exam-options">${exams.map(e=>`<option value="${escapeHTML(e.name)}">`).join('')}</datalist>
        </div>
        <div class="field"><label>Calculated Grade Preview</label><input id="rf-grade-preview" readonly value="—"></div>
      </div>
      <div class="form-row">
        <div class="field"><label>Score *</label><input name="score" id="rf-score" type="number" step="0.1" min="0" required value="${existing?.score??''}"></div>
        <div class="field"><label>Maximum Score *</label><input name="maxScore" id="rf-max" type="number" step="0.1" min="1" required value="${existing?.maxScore??100}"></div>
      </div>
    </form>`);

    const pick = $('#pick-student', m.root);
    if(pick){
      pick.onchange = () => {
        const st = students.find(x=>x.id===pick.value);
        if(!st) return;
        $('#rf-name', m.root).value = st.fullName || '';
        $('#rf-adm', m.root).value = st.admissionNo || '';
        $('#rf-grade', m.root).value = st.grade || '';
        $('#rf-section', m.root).value = st.section || '';
      };
    }

    const updatePreview = () => {
      const sc = Number($('#rf-score', m.root).value);
      const mx = Number($('#rf-max', m.root).value);
      if(mx > 0 && !Number.isNaN(sc)){
        const pct = (sc/mx)*100;
        const g = computeGrade(pct);
        $('#rf-grade-preview', m.root).value = `${pct.toFixed(1)}% → ${g.grade} (${g.remark})`;
      } else {
        $('#rf-grade-preview', m.root).value = '—';
      }
    };
    $('#rf-score', m.root).oninput = updatePreview;
    $('#rf-max', m.root).oninput = updatePreview;
    updatePreview();

    m.save.onclick = async () => {
      const f = $('#result-form', m.root);
      if(!f.reportValidity()) return;
      const raw = Object.fromEntries(new FormData(f));
      const score = Number(raw.score);
      const maxScore = Number(raw.maxScore);
      if(score > maxScore) return toast('Score cannot exceed Maximum Score.');
      if(!mySubject(raw.subject)) return toast('You can only enter scores for your assigned subjects.');
      const pct = (score/maxScore)*100;
      const gObj = computeGrade(pct);

      const payload = {
        studentName: raw.studentName.trim(),
        admissionNo: raw.admissionNo.trim(),
        grade: raw.grade.trim(),
        section: raw.section.trim(),
        semester: raw.semester,
        subject: raw.subject.trim(),
        exam: raw.exam.trim(),
        score,
        maxScore,
        percentage: Number(pct.toFixed(2)),
        letterGrade: gObj.grade
      };

      try{
        if(isEdit){
          await updateSchoolRecord(id,'results',existing.id,payload);
          Object.assign(existing, payload);
          toast('Result updated');
        } else {
          const ref = await addSchoolRecord(id,'results',payload);
          results.unshift({id:ref.id,...payload});
          toast('Result saved');
        }
        m.close();
        if(subTab === 'standings') renderStandings();
        else renderEntries();
      }catch(e){toast(e.message);}
    };
  };

  root.querySelectorAll('[data-rtab]').forEach(btn=>{
    btn.onclick = () => {
      subTab = btn.dataset.rtab;
      root.querySelectorAll('[data-rtab]').forEach(b=>{
        b.classList.toggle('dark', b.dataset.rtab===subTab);
        b.classList.toggle('secondary', b.dataset.rtab!==subTab);
      });
      if(subTab==='standings') renderStandings();
      else renderEntries();
    };
  });

  if(writable){
    $('#add-result-btn').onclick = () => openResultModal(null);
    $('#import-results-btn').onclick = () => openBulkImportModal({
      title: 'Student Results',
      collection: 'results',
      fieldDefs: [
        {key:'studentName', label:'Student Name', type:'text', required:true},
        {key:'admissionNo', label:'Admission No', type:'text', required:true},
        {key:'grade', label:'Grade', type:'text', required:true},
        {key:'section', label:'Section', type:'text', required:true},
        {key:'semester', label:'Semester', type:'text', required:true},
        {key:'subject', label:'Subject', type:'text', required:true},
        {key:'exam', label:'Exam', type:'text', required:true},
        {key:'score', label:'Score', type:'number', required:true},
        {key:'maxScore', label:'Max Score', type:'number', required:true}
      ],
      sampleRow: {
        studentName: 'Abebe Kebede',
        admissionNo: 'ADM-101',
        grade: 'Grade 8',
        section: 'A',
        semester: 'Semester 1',
        subject: 'Mathematics',
        exam: 'Final Exam',
        score: 88,
        maxScore: 100
      },
      transformRow: (row, rowNum, errors) => {
        const mx = Number(row.maxScore || 100);
        const sc = Number(row.score || 0);
        if(mx <= 0 || sc > mx || sc < 0){
          errors.push(`Row ${rowNum}: Invalid score (${sc}/${mx}).`);
          return null;
        }
        const pct = (sc / mx) * 100;
        const gObj = computeGrade(pct);
        return {
          ...row,
          semester: row.semester.includes('2') ? 'Semester 2' : 'Semester 1',
          percentage: Number(pct.toFixed(2)),
          letterGrade: gObj.grade
        };
      },
      onImported: async () => {
        const refreshed = await getWhere(id,'results',{classId:resultsClass, yearId});
        results.length = 0;
        results.push(...refreshed);
        if(subTab === 'standings') renderStandings();
        else renderEntries();
      }
    });
  }
  renderStandings();
}

/* =========================================================
   PRINTABLE ANNUAL STUDENT REPORT CARD MODAL
   ========================================================= */
async function openStudentReportCard(studentKey, students, results){
  const id = session.profile.schoolId;
  const target = students.find(s=>String(s.admissionNo||s.id).trim()===studentKey);
  const yearId = yearKey(schoolCache?.academicYear);
  const classId = classKey(target?.grade, target?.section);
  const [attendance, [summary]] = target ? await Promise.all([
    getWhere(id,'attendance',{classId}).catch(()=>[]),
    getWhere(id,'summaries',{studentId:target.id, classId, yearId}).catch(()=>[])
  ]) : [[], []];
  const annualRanks = computeStudentRankings(students, results, 'ALL');

  const record = annualRanks.get(studentKey);
  if(!record) return toast('No results found for this student.');
  const noRank = {rank:'—',total:0};
  for(const k of ['sectionRank','gradeRank','schoolRank']) record[k] = summary?.ALL?.[k] || noRank;

  const st = record.student;
  const school = schoolCache || {};
  const academicYear = school.academicYear || '2025/2026 (2018 E.C.)';
  const passMark = Number(school.passMark ?? 50);

  const subjects = [...record.bySubject.entries()].sort((a,b)=>a[0].localeCompare(b[0]));

  let sumS1 = 0, cntS1 = 0;
  let sumS2 = 0, cntS2 = 0;
  let sumAnnual = 0, cntAnnual = 0;

  const subjectRowsHTML = subjects.map(([subj, bucket])=>{
    const s1Avg = bucket.s1.length ? bucket.s1.reduce((a,b)=>a+b.pct,0)/bucket.s1.length : null;
    const s2Avg = bucket.s2.length ? bucket.s2.reduce((a,b)=>a+b.pct,0)/bucket.s2.length : null;
    const annAvg = (s1Avg !== null && s2Avg !== null) ? (s1Avg + s2Avg)/2 : (s1Avg !== null ? s1Avg : s2Avg);

    if(s1Avg !== null){ sumS1 += s1Avg; cntS1++; }
    if(s2Avg !== null){ sumS2 += s2Avg; cntS2++; }
    if(annAvg !== null){ sumAnnual += annAvg; cntAnnual++; }

    const gObj = computeGrade(annAvg);
    return `<tr>
      <td><b>${escapeHTML(subj)}</b></td>
      <td>${s1Avg !== null ? s1Avg.toFixed(1) : '—'}</td>
      <td>${s2Avg !== null ? s2Avg.toFixed(1) : '—'}</td>
      <td><b>${annAvg !== null ? annAvg.toFixed(1) : '—'}</b></td>
      <td><b>${escapeHTML(gObj.grade)}</b></td>
      <td>${escapeHTML(gObj.remark)}</td>
    </tr>`;
  }).join('');

  const avgS1 = cntS1 ? (sumS1/cntS1) : null;
  const avgS2 = cntS2 ? (sumS2/cntS2) : null;
  const avgAnnual = cntAnnual ? (sumAnnual/cntAnnual) : 0;
  const overallGrade = computeGrade(avgAnnual);
  const promoted = avgAnnual >= passMark;

  const s1Sec = summary?.S1?.sectionRank;
  const s2Sec = summary?.S2?.sectionRank;

  const stuAtt = attendance.filter(a=>
    (a.personId && a.personId === st.admissionNo) ||
    (a.personName && a.personName.toLowerCase() === (st.fullName||'').toLowerCase())
  );
  const pDays = stuAtt.filter(a=>a.status==='Present').length;
  const aDays = stuAtt.filter(a=>a.status==='Absent').length;
  const lDays = stuAtt.filter(a=>a.status==='Late').length;

  const m = modal(
    `Annual Report Card — ${st.fullName}`,
    `<div id="print-area">
      <div class="report-card-sheet">
        <div class="rc-header">
          <div class="rc-school">
            ${school.logoUrl ? `<img src="${escapeHTML(school.logoUrl)}" alt="School Logo">` : `<div class="brand-mark">${escapeHTML((school.name||'HY').slice(0,2).toUpperCase())}</div>`}
            <div>
              <h2>${escapeHTML(school.name || 'HaniTech Partner School')}</h2>
              <p>${escapeHTML(school.address || '')} ${school.phone ? '· ' + escapeHTML(school.phone) : ''}</p>
              <p>${escapeHTML(school.email || '')}</p>
            </div>
          </div>
          <div class="rc-badge">
            <strong>ANNUAL REPORT CARD</strong>
            <span>Academic Year: ${escapeHTML(academicYear)}</span>
          </div>
        </div>

        <div class="rc-identity">
        ${st.photo ? `<img class="rc-photo" src="${escapeHTML(st.photo)}" alt="Student photo">` : ''}
        <div class="rc-meta">
          <div><span>Student Full Name</span><strong>${escapeHTML(st.fullName||'—')}</strong></div>
          <div><span>Admission Number</span><strong>${escapeHTML(st.admissionNo||'—')}</strong></div>
          <div><span>Grade & Section</span><strong>${escapeHTML(st.grade||'—')} — Section ${escapeHTML(st.section||'—')}</strong></div>
          <div><span>Gender</span><strong>${escapeHTML(st.gender||'—')}</strong></div>
          <div><span>Guardian Contact</span><strong>${escapeHTML(st.guardianPhone||'—')}</strong></div>
          <div><span>Final Promotion Status</span><strong style="color:${promoted?'var(--green)':'var(--red)'}">${promoted ? 'PROMOTED' : 'DETAINED / REVIEW'}</strong></div>
        </div>
        </div>

        <table class="rc-table">
          <thead>
            <tr>
              <th>Subject</th>
              <th>Semester 1 (%)</th>
              <th>Semester 2 (%)</th>
              <th>Annual Average (%)</th>
              <th>Letter Grade</th>
              <th>Remark</th>
            </tr>
          </thead>
          <tbody>
            ${subjectRowsHTML}
            <tr class="rc-summary-row">
              <td>TOTAL SCORE</td>
              <td>${cntS1 ? sumS1.toFixed(1) : '—'}</td>
              <td>${cntS2 ? sumS2.toFixed(1) : '—'}</td>
              <td>${sumAnnual.toFixed(1)}</td>
              <td>—</td>
              <td>—</td>
            </tr>
            <tr class="rc-summary-row">
              <td>AVERAGE (%)</td>
              <td>${avgS1 !== null ? avgS1.toFixed(1)+'%' : '—'}</td>
              <td>${avgS2 !== null ? avgS2.toFixed(1)+'%' : '—'}</td>
              <td>${avgAnnual.toFixed(1)}%</td>
              <td>${escapeHTML(overallGrade.grade)}</td>
              <td>${escapeHTML(overallGrade.remark)}</td>
            </tr>
            <tr class="rc-summary-row">
              <td>SECTION RANK</td>
              <td>${s1Sec ? `${s1Sec.rank} / ${s1Sec.total}` : '—'}</td>
              <td>${s2Sec ? `${s2Sec.rank} / ${s2Sec.total}` : '—'}</td>
              <td>${record.sectionRank.rank} / ${record.sectionRank.total}</td>
              <td colspan="2">Section Standing</td>
            </tr>
          </tbody>
        </table>

        <div class="rc-ranks">
          <div class="rc-rank-box">
            <span>Section Rank (${escapeHTML(st.grade||'')} ${escapeHTML(st.section||'')})</span>
            <strong>${record.sectionRank.rank} <small>/ ${record.sectionRank.total}</small></strong>
            <small>Primary Class Position</small>
          </div>
          <div class="rc-rank-box">
            <span>Grade Rank (All ${escapeHTML(st.grade||'')} Sections)</span>
            <strong>${record.gradeRank.rank} <small>/ ${record.gradeRank.total}</small></strong>
            <small>Grade-Wide Standing</small>
          </div>
          <div class="rc-rank-box">
            <span>Total School Rank</span>
            <strong>${record.schoolRank.rank} <small>/ ${record.schoolRank.total}</small></strong>
            <small>Whole School Standing</small>
          </div>
        </div>

        <div class="rc-bottom">
          <div>
            <b>Attendance Summary:</b> Present: <b>${pDays}</b> · Absent: <b>${aDays}</b> · Late: <b>${lDays}</b>
          </div>
          <div>
            <b>Grading Scale:</b> ${getGradingScale().map(g=>`${g.grade} (≥${g.min}%)`).join(' · ')}
          </div>
        </div>

        <div class="rc-sign">
          <div>Homeroom Teacher Signature & Date</div>
          <div>Academic Director / Principal Signature & Stamp</div>
          <div>Parent / Guardian Signature</div>
        </div>
      </div>
    </div>`,
    {
      wide: true,
      hideSave: true,
      extraButtons: `<button class="btn" type="button" id="do-print-card">🖨 Print Report Card</button>`
    }
  );

  $('#do-print-card', m.root).onclick = () => window.print();
}

/* =========================================================
   SCHOOL REPORTS PAGE
   ========================================================= */
let paymentRange = {from:'', to:''};

async function paymentsPage(root){
  const id = session.profile.schoolId;
  const role = session.profile.role;
  const from = paymentRange.from || monthStartISO(), to = paymentRange.to || todayISO();
  const payments = await getBetween(id,'payments',from,to);
  const writable = canWrite('payments');
  const deletable = canDelete('payments');
  const editable = canEdit('payments');
  const packages = getFeePackages();
  const grades = [...new Set(payments.map(p=>p.grade).filter(Boolean))].sort();
  const feeTypes = [...new Set([...packages.map(p=>p.name), 'Tuition Fee','Registration Fee','School Transport','School Uniform','Lab & Activities'])];
  const isStudentOrParent = role === 'student' || role === 'parent';
  const myName = (session.profile?.name || '').toLowerCase();
  const myAdm = (session.profile?.admissionNo || '').toLowerCase();
  const baseRows = isStudentOrParent && (myAdm || myName)
    ? payments.filter(p => (myAdm && String(p.admissionNo||'').toLowerCase() === myAdm) || (myName && String(p.studentName||'').toLowerCase().includes(myName)))
    : payments;
  root.innerHTML = welcome('Fees & Payments', 'Manage fee packages and pricing, student balances, payment methods, printable receipts, and Excel/CSV imports.',
    writable ? `<div class="actions"><button class="btn secondary" id="manage-pkg-btn">Fee Packages (${packages.length})</button><button class="btn secondary" id="import-pay-btn">Import Excel / CSV</button><button class="btn" id="add-pay-btn">+ Record Payment</button></div>`
             : `<div class="actions"><button class="btn secondary" id="manage-pkg-btn">Fee Packages (${packages.length})</button></div>`
  ) + `<div class="grid stats" id="pay-stats-grid"></div>
  <div class="card">
    <div class="toolbar">
      <input class="filter-select" id="pay-from" type="date" value="${from}" title="From date">
      <input class="filter-select" id="pay-to" type="date" value="${to}" title="To date">
      <input class="search" id="pay-search" placeholder="Search student, admission no, package or reference...">
      <select class="filter-select" id="pay-pkg-filter"><option value="">All Fee Packages</option>${feeTypes.map(t=>`<option>${escapeHTML(t)}</option>`).join('')}</select>
      <select class="filter-select" id="pay-method-filter"><option value="">All Methods</option><option>Cash</option><option>Bank</option><option>Telebirr</option><option>CBE Birr</option><option>Other</option></select>
      <select class="filter-select" id="pay-status-filter"><option value="">All Statuses</option><option>Paid</option><option>Partial</option><option>Pending</option></select>
      <select class="filter-select" id="pay-grade-filter"><option value="">All Grades</option>${grades.map(g=>`<option>${escapeHTML(g)}</option>`).join('')}</select>
      <button class="btn secondary small" id="pay-reset-filters">Reset</button>
    </div>
    <div class="table-wrap"><table><thead><tr><th>Date</th><th>Student and Admission</th><th>Grade</th><th>Package and Period</th><th>Package Fee</th><th>Paid Amount</th><th>Balance</th><th>Method</th><th>Status</th><th>Actions</th></tr></thead><tbody id="pay-rows"></tbody></table></div>
  </div>`;
  const getFiltered = () => {
    const q = $('#pay-search').value.toLowerCase(), pkgF = $('#pay-pkg-filter').value, methF = $('#pay-method-filter').value, stF = $('#pay-status-filter').value, grF = $('#pay-grade-filter').value;
    return baseRows.filter(p => {
      const st = p.status || (Number(p.balance||0) > 0 ? 'Partial' : 'Paid');
      const matchQ = `${p.studentName||''} ${p.admissionNo||''} ${p.feeType||p.packageName||''} ${p.period||''} ${p.reference||''}`.toLowerCase().includes(q);
      return matchQ && (!pkgF || (p.feeType||p.packageName||'')===pkgF) && (!methF || (p.method||'')===methF) && (!stF || st===stF) && (!grF || (p.grade||'')===grF);
    }).sort((a,b)=>String(b.date||'').localeCompare(String(a.date||'')));
  };
  const drawStatsAndTable = () => {
    const filtered = getFiltered();
    const paidSum = filtered.reduce((acc,p)=>acc+Number(p.amount||0),0);
    const balSum = filtered.reduce((acc,p)=>{
      const pkgFee = Number(p.packageAmount ?? p.expectedAmount ?? 0);
      const explicitBal = p.balance!==undefined && p.balance!=='' ? Number(p.balance) : null;
      return acc + (explicitBal!==null ? explicitBal : (pkgFee>0 ? Math.max(0, pkgFee-Number(p.amount||0)) : 0));
    },0);
    const byMethod = {Cash:0, Bank:0, Telebirr:0};
    filtered.forEach(p=>{ const m=p.method||'Cash'; if(m in byMethod) byMethod[m]+=Number(p.amount||0); });
    $('#pay-stats-grid').innerHTML = stat('ETB', formatMoney(paidSum), `Collected (${filtered.length} records)`) + stat('BAL', formatMoney(balSum), 'Outstanding Balance') + stat('TB', formatMoney(byMethod.Telebirr), 'Telebirr Collected') + stat('CB', formatMoney(byMethod.Cash+byMethod.Bank), `Cash: ${formatMoney(byMethod.Cash)} | Bank: ${formatMoney(byMethod.Bank)}`);
    $('#pay-rows').innerHTML = filtered.map(p=>{
      const paidAmt = Number(p.amount||0), pkgFee = Number(p.packageAmount ?? p.expectedAmount ?? paidAmt);
      const bal = p.balance!==undefined && p.balance!=='' ? Number(p.balance) : Math.max(0, pkgFee-paidAmt);
      const st = p.status || (bal>0 ? (paidAmt>0 ? 'Partial' : 'Pending') : 'Paid');
      const pillCls = st==='Paid' ? '' : (st==='Partial' ? 'warn' : 'off');
      const pkgLabel = p.feeType || p.packageName || 'General Fee';
      return `<tr><td>${escapeHTML(p.date||'—')}</td><td><b>${escapeHTML(p.studentName||'—')}</b><br><span class="muted">${escapeHTML(p.admissionNo||'No ID')}</span></td><td>${escapeHTML(p.grade||'—')}</td><td><b>${escapeHTML(pkgLabel)}</b>${p.period?`<br><span class="muted">${escapeHTML(p.period)}</span>`:''}</td><td>${pkgFee>0?formatMoney(pkgFee):'—'}</td><td><b style="color:var(--green)">${formatMoney(paidAmt)}</b></td><td><b style="color:${bal>0?'var(--red)':'var(--muted)'}">${formatMoney(bal)}</b></td><td>${escapeHTML(p.method||'Cash')}${p.reference?`<br><span class="muted">${escapeHTML(p.reference)}</span>`:''}</td><td><span class="pill ${pillCls}">${escapeHTML(st)}</span></td><td class="actions"><button class="btn secondary small" data-receipt="${p.id}">Receipt</button>${editable?`<button class="btn secondary small" data-edit-pay="${p.id}">Edit</button>`:''}${deletable?`<button class="btn danger small" data-del-pay="${p.id}">Delete</button>`:''}</td></tr>`;
    }).join('') || `<tr><td colspan="10" class="empty">No fee payment records found.</td></tr>`;
    root.querySelectorAll('[data-receipt]').forEach(btn=>btn.onclick=()=>{ const rec=payments.find(x=>x.id===btn.dataset.receipt); if(rec) openPaymentReceiptModal(rec); });
    if(editable) root.querySelectorAll('[data-edit-pay]').forEach(btn=>btn.onclick=()=>{ const rec=payments.find(x=>x.id===btn.dataset.editPay); if(rec) openPaymentModal(rec); });
    if(deletable) root.querySelectorAll('[data-del-pay]').forEach(btn=>btn.onclick=async()=>{ if(!confirm('Delete this payment record?')) return; try{ await deleteSchoolRecord(id,'payments',btn.dataset.delPay); const idx=payments.findIndex(x=>x.id===btn.dataset.delPay); if(idx>-1) payments.splice(idx,1); drawStatsAndTable(); toast('Payment deleted'); }catch(e){toast(e.message);} });
  };
  const openPaymentModal = (existing=null) => {
    const isEdit = !!existing;
    const currentPkg = existing?.feeType || existing?.packageName || (packages[0]?.name || 'Tuition Fee');
    const currentPkgAmt = existing?.packageAmount ?? existing?.expectedAmount ?? (packages.find(x=>x.name===currentPkg)?.amount ?? existing?.amount ?? 0);
    const m = modal(isEdit ? 'Edit Fee Payment' : 'Record Student Fee Payment', `<form id="payment-form">
      ${!isEdit?'<div class="hint" id="pay-student-hint">Type the admission number to fill in the student.</div>':''}
      <div class="form-row"><div class="field"><label>Student Name *</label><input name="studentName" id="pf-name" required value="${escapeHTML(existing?.studentName||'')}"></div><div class="field"><label>Admission Number *</label><input name="admissionNo" id="pf-adm" required value="${escapeHTML(existing?.admissionNo||'')}"></div></div>
      <div class="form-row"><div class="field"><label>Grade / Section</label><input name="grade" id="pf-grade" value="${escapeHTML(existing?.grade||'')}"></div><div class="field"><label>Billing Period / Month / Semester</label><input name="period" value="${escapeHTML(existing?.period||'')}"></div></div>
      <div class="form-row"><div class="field"><label>Fee Package / Type *</label><select name="feeType" id="pf-pkg">${packages.map(p=>`<option value="${escapeHTML(p.name)}" data-amt="${Number(p.amount||0)}" ${currentPkg===p.name?'selected':''}>${escapeHTML(p.name)} (${Number(p.amount||0).toLocaleString()} ETB - ${escapeHTML(p.billingCycle)})</option>`).join('')}${!packages.some(p=>p.name===currentPkg)?`<option value="${escapeHTML(currentPkg)}" data-amt="${Number(currentPkgAmt||0)}" selected>${escapeHTML(currentPkg)}</option>`:''}</select></div><div class="field"><label>Package Fee Amount (ETB)</label><input name="packageAmount" id="pf-pkg-amt" type="number" min="0" step="0.01" value="${Number(currentPkgAmt||0)}"></div></div>
      <div class="form-row"><div class="field"><label>Paid Amount (ETB) *</label><input name="amount" id="pf-paid" type="number" min="0" step="0.01" required value="${existing?.amount ?? currentPkgAmt ?? ''}"></div><div class="field"><label>Remaining Balance (ETB)</label><input id="pf-bal-preview" readonly value="0 ETB"></div></div>
      <div class="form-row"><div class="field"><label>Payment Method *</label><select name="method">${['Cash','Bank','Telebirr','CBE Birr','Other'].map(mt=>`<option ${(existing?.method||'Telebirr')===mt?'selected':''}>${mt}</option>`).join('')}</select></div><div class="field"><label>Payment Status</label><select name="status" id="pf-status">${['Paid','Partial','Pending'].map(st=>`<option ${(existing?.status||'Paid')===st?'selected':''}>${st}</option>`).join('')}</select></div></div>
      <div class="form-row"><div class="field"><label>Payment Date *</label><input name="date" type="date" required value="${existing?.date || todayISO()}"></div><div class="field"><label>Receipt / Transaction Reference</label><input name="reference" value="${escapeHTML(existing?.reference||'')}"></div></div>
    </form>`);
    if(!isEdit) $('#pf-adm',m.root).onchange = async e=>{
      try{
        const st = await findStudentByAdmission(id,e.target.value);
        $('#pay-student-hint',m.root).textContent = st ? `Student: ${st.fullName}` : 'No student has this admission number.';
        if(!st) return;
        $('#pf-name',m.root).value = st.fullName||'';
        $('#pf-grade',m.root).value = `${st.grade||''}${st.section?' '+st.section:''}`.trim();
      }catch(err){ toast(err.message); }
    };
    const recalcBal = (autoFillPaid=false) => {
      const selOpt = $('#pf-pkg', m.root)?.selectedOptions?.[0];
      if(autoFillPaid && selOpt && selOpt.dataset.amt !== undefined){ const pkgVal=Number(selOpt.dataset.amt||0); $('#pf-pkg-amt',m.root).value=pkgVal; if(!isEdit) $('#pf-paid',m.root).value=pkgVal; }
      const pkgAmt = Number($('#pf-pkg-amt', m.root).value || 0), paidAmt = Number($('#pf-paid', m.root).value || 0), bal = Math.max(0, pkgAmt - paidAmt);
      $('#pf-bal-preview', m.root).value = formatMoney(bal);
      if(!isEdit){ const stEl=$('#pf-status',m.root); if(paidAmt<=0 && pkgAmt>0) stEl.value='Pending'; else if(bal>0) stEl.value='Partial'; else stEl.value='Paid'; }
    };
    $('#pf-pkg', m.root).onchange = () => recalcBal(!isEdit);
    $('#pf-pkg-amt', m.root).oninput = () => recalcBal(false);
    $('#pf-paid', m.root).oninput = () => recalcBal(false);
    recalcBal(false);
    m.save.onclick = async () => {
      const f = $('#payment-form', m.root);
      if(!f.reportValidity()) return;
      const raw = Object.fromEntries(new FormData(f));
      const amount = Number(raw.amount || 0), packageAmount = Number(raw.packageAmount || amount), balance = Math.max(0, packageAmount - amount);
      const status = raw.status || (balance > 0 ? (amount > 0 ? 'Partial' : 'Pending') : 'Paid');
      const payload = { studentName:String(raw.studentName||'').trim(), admissionNo:String(raw.admissionNo||'').trim(), grade:String(raw.grade||'').trim(), period:String(raw.period||'').trim(), feeType:String(raw.feeType||'Tuition Fee').trim(), packageAmount, amount, balance, status, method:String(raw.method||'Cash').trim(), date:String(raw.date||todayISO()).trim(), reference:String(raw.reference||'').trim() };
      try{ if(isEdit){ await updateSchoolRecord(id,'payments',existing.id,payload); Object.assign(existing,payload); toast('Payment updated'); } else { const ref=await addSchoolRecord(id,'payments',payload); if(payload.date>=from && payload.date<=to) payments.unshift({id:ref.id,...payload}); toast('Payment recorded'); } m.close(); drawStatsAndTable(); }catch(e){toast(e.message);}
    };
  };
  $('#manage-pkg-btn').onclick = () => {
    const m = modal('School Fee Packages and Pricing (ETB)', `<p class="muted" style="font-size:12px;margin-top:0">Configured fee packages for this school. Edit in <b>Settings -> Fee Packages and Pricing</b>.</p><div class="table-wrap"><table><thead><tr><th>Package Name</th><th>Billing Cycle</th><th>Grade</th><th>Amount (ETB)</th></tr></thead><tbody>${packages.map(p=>`<tr><td><b>${escapeHTML(p.name)}</b></td><td>${escapeHTML(p.billingCycle)}</td><td>${escapeHTML(p.grade||'All Grades')}</td><td><b>${formatMoney(p.amount)}</b></td></tr>`).join('')}</tbody></table></div>`, {hideSave:true, extraButtons:canWrite('settings')?`<button class="btn" type="button" id="go-pkg-settings">Configure Packages in Settings</button>`:''});
    if(canWrite('settings')) $('#go-pkg-settings', m.root).onclick = () => { m.close(); navigate('settings'); };
  };
  $('#pay-from').onchange = $('#pay-to').onchange = ()=>{ paymentRange = {from:$('#pay-from').value, to:$('#pay-to').value}; renderPage(); };
  $('#pay-search').oninput = drawStatsAndTable;
  $('#pay-pkg-filter').onchange = drawStatsAndTable;
  $('#pay-method-filter').onchange = drawStatsAndTable;
  $('#pay-status-filter').onchange = drawStatsAndTable;
  $('#pay-grade-filter').onchange = drawStatsAndTable;
  $('#pay-reset-filters').onclick = () => { $('#pay-search').value=''; $('#pay-pkg-filter').value=''; $('#pay-method-filter').value=''; $('#pay-status-filter').value=''; $('#pay-grade-filter').value=''; drawStatsAndTable(); };
  if(writable){
    $('#add-pay-btn').onclick = () => openPaymentModal(null);
    $('#import-pay-btn').onclick = () => openBulkImportModal({
      title: 'Fee Payments', collection: 'payments',
      fieldDefs: [{key:'studentName',label:'Student Name',type:'text',required:true},{key:'admissionNo',label:'Admission No',type:'text',required:true},{key:'grade',label:'Grade',type:'text',required:false},{key:'feeType',label:'Fee Package',type:'text',required:false},{key:'period',label:'Period / Month',type:'text',required:false},{key:'packageAmount',label:'Package Fee (ETB)',type:'number',required:false},{key:'amount',label:'Paid Amount (ETB)',type:'number',required:true},{key:'method',label:'Method',type:'text',required:false},{key:'date',label:'Date',type:'text',required:false},{key:'reference',label:'Reference',type:'text',required:false}],
      sampleRow: {studentName:'Selamawit Tadesse', admissionNo:'ADM-2025-01', grade:'Grade 8', feeType:'Tuition Fee', period:'Meskerem', packageAmount:2500, amount:2500, method:'Telebirr', date:todayISO(), reference:'TXN-98765'},
      transformRow: (row, rowNum, errors) => { const date=toISODate(row.date); if(!date){ errors.push(`Row ${rowNum}: "Date" must look like 2026-12-31.`); return null; } row={...row,date}; const paid=Number(row.amount||0), pkgAmt=Number(row.packageAmount||paid), bal=Math.max(0,pkgAmt-paid); return {...row, feeType:row.feeType||'Tuition Fee', packageAmount:pkgAmt, amount:paid, balance:bal, status:bal>0?(paid>0?'Partial':'Pending'):'Paid', method:row.method||'Cash', date:row.date||todayISO()}; },
      onImported: async () => { const refreshed=await getBetween(id,'payments',from,to); payments.length=0; payments.push(...refreshed); drawStatsAndTable(); }
    });
  }
  drawStatsAndTable();
}

function openPaymentReceiptModal(rec){
  const school = schoolCache || {};
  const paidAmt = Number(rec.amount||0), pkgFee = Number(rec.packageAmount ?? rec.expectedAmount ?? paidAmt);
  const bal = rec.balance!==undefined && rec.balance!=='' ? Number(rec.balance) : Math.max(0, pkgFee-paidAmt);
  const st = rec.status || (bal>0 ? (paidAmt>0 ? 'Partial' : 'Pending') : 'Paid');
  const m = modal(`Official Payment Receipt - ${rec.studentName || 'Student'}`, `<div id="print-area"><div class="report-card-sheet" style="max-width:680px;margin:0 auto"><div class="rc-header"><div class="rc-school">${school.logoUrl?`<img src="${escapeHTML(school.logoUrl)}" alt="Logo">`:`<div class="brand-mark">${escapeHTML((school.name||'HY').slice(0,2).toUpperCase())}</div>`}<div><h2>${escapeHTML(school.name||'HaniTech Partner School')}</h2><p>${escapeHTML(school.address||'')} ${school.phone?' - '+escapeHTML(school.phone):''}</p></div></div><div class="rc-badge"><strong>FEE RECEIPT</strong><span>Ref: ${escapeHTML(rec.reference||rec.id||'—')}</span></div></div><div class="rc-meta"><div><span>Student Name</span><strong>${escapeHTML(rec.studentName||'—')}</strong></div><div><span>Admission No.</span><strong>${escapeHTML(rec.admissionNo||'—')}</strong></div><div><span>Grade</span><strong>${escapeHTML(rec.grade||'—')}</strong></div><div><span>Payment Date</span><strong>${escapeHTML(rec.date||'—')}</strong></div><div><span>Fee Package / Type</span><strong>${escapeHTML(rec.feeType||rec.packageName||'General Fee')}</strong></div><div><span>Period</span><strong>${escapeHTML(rec.period||'—')}</strong></div><div><span>Payment Method</span><strong>${escapeHTML(rec.method||'Cash')}</strong></div><div><span>Status</span><strong>${escapeHTML(st)}</strong></div></div><table class="rc-table"><thead><tr><th>Description</th><th>Amount (ETB)</th></tr></thead><tbody><tr><td>Package / Expected Fee</td><td>${formatMoney(pkgFee)}</td></tr><tr class="rc-summary-row"><td>Amount Paid</td><td>${formatMoney(paidAmt)}</td></tr><tr><td>Remaining Balance</td><td>${formatMoney(bal)}</td></tr></tbody></table><div class="rc-sign"><div>Finance / Cashier Signature</div><div>School Stamp and Date</div><div>Payer / Guardian</div></div></div></div>`, {wide:true, hideSave:true, extraButtons:`<button class="btn" type="button" id="do-print-receipt">Print Receipt</button>`});
  $('#do-print-receipt', m.root).onclick = () => window.print();
}

async function schoolReportsPage(root){
  const id = session.profile.schoolId;
  const yearId = yearKey(schoolCache?.academicYear);
  const from = monthStartISO(), to = todayISO();
  const [people, attendance, payments, expenses, payroll, rankings] = await Promise.all([
    getSchoolCounts(id,['students','teachers']),
    getBetween(id,'attendance',from,to),
    getTotals(id,'payments'),
    getTotals(id,'expenses'),
    getTotals(id,'payroll',{status:'Paid'}),
    getTopSummaries(id,yearId,15)
  ]);

  const totalFees = payments.total, totalExp = expenses.total, totalPay = payroll.total;

  root.innerHTML = welcome('School Reports','Academic, attendance, and financial summary reports.',
    `<div class="actions"><button class="btn secondary" id="export-school-csv">⬇ Export Top Students CSV</button><button class="btn" onclick="window.print()">🖨 Print Report</button></div>`
  ) +
  `<div id="print-area">
    <div class="grid stats">
      ${stat('♙',people.students,'Total Students')}
      ${stat('♟',people.teachers,'Total Teachers')}
      ${stat('💰',formatMoney(totalFees),'Fees Collected')}
      ${stat('📊',formatMoney(totalFees - totalExp - totalPay),'Net Cash Position')}
    </div>
    <div class="grid equal-col">
      <div class="card">
        <div class="card-head"><h3>Financial Summary</h3></div>
        <div class="table-wrap"><table><thead><tr><th>Category</th><th>Records</th><th>Total Amount</th></tr></thead><tbody>
          <tr><td><b>Student Fee Payments</b></td><td>${payments.records}</td><td style="color:var(--green)"><b>+${formatMoney(totalFees)}</b></td></tr>
          <tr><td><b>School Expenses</b></td><td>${expenses.records}</td><td style="color:var(--red)">-${formatMoney(totalExp)}</td></tr>
          <tr><td><b>Staff Payroll (Paid, incl. tax & pension)</b></td><td>${payroll.records}</td><td style="color:var(--red)">-${formatMoney(totalPay)}</td></tr>
          <tr><td><b>Net Balance</b></td><td>—</td><td><b>${formatMoney(totalFees - totalExp - totalPay)}</b></td></tr>
        </tbody></table></div>
      </div>
      <div class="card">
        <div class="card-head"><h3>Attendance Breakdown (this month)</h3></div>
        <div class="table-wrap"><table><thead><tr><th>Status</th><th>Count</th><th>Percentage</th></tr></thead><tbody>
          ${['Present','Absent','Late','Excused'].map(st=>{
            const cnt = attendance.filter(a=>a.status===st).length;
            const pct = attendance.length ? ((cnt/attendance.length)*100).toFixed(1) : '0.0';
            return `<tr><td><b>${st}</b></td><td>${cnt}</td><td>${pct}%</td></tr>`;
          }).join('')}
        </tbody></table></div>
      </div>
    </div>
    <div class="card" style="margin-top:16px">
      <div class="card-head"><h3>Top Performing Students (School-Wide Ranking)</h3></div>
      <div class="table-wrap"><table><thead><tr><th>School Rank</th><th>Student</th><th>Grade & Section</th><th>Section Rank</th><th>Grade Rank</th><th>Annual Avg</th><th>Grade</th></tr></thead><tbody>
        ${rankings.map(r=>{
          const g = computeGrade(r.ALL.avg);
          return `<tr>
            <td><span class="rank-badge">#${r.ALL.schoolRank.rank} / ${r.ALL.schoolRank.total}</span></td>
            <td><b>${escapeHTML(r.fullName)}</b></td>
            <td>${escapeHTML(r.grade||'—')} ${escapeHTML(r.section||'')}</td>
            <td>#${r.ALL.sectionRank.rank} / ${r.ALL.sectionRank.total}</td>
            <td>#${r.ALL.gradeRank.rank} / ${r.ALL.gradeRank.total}</td>
            <td><b>${r.ALL.avg.toFixed(1)}%</b></td>
            <td><span class="grade-badge">${escapeHTML(g.grade)}</span></td>
          </tr>`;
        }).join('')||'<tr><td colspan="7" class="empty">No rankings yet. Use Calculate rankings on the Results page.</td></tr>'}
      </tbody></table></div>
    </div>
  </div>`;

  $('#export-school-csv').onclick = () => {
    const lines = ['School Rank,Grade Rank,Section Rank,Student Name,Admission No,Grade,Section,Annual Average,Letter Grade'];
    rankings.forEach(r=>{
      const g = computeGrade(r.ALL.avg);
      lines.push([
        `${r.ALL.schoolRank.rank}/${r.ALL.schoolRank.total}`,
        `${r.ALL.gradeRank.rank}/${r.ALL.gradeRank.total}`,
        `${r.ALL.sectionRank.rank}/${r.ALL.sectionRank.total}`,
        r.fullName,
        r.admissionNo,
        r.grade,
        r.section,
        r.ALL.avg.toFixed(1)+'%',
        g.grade
      ].map(v=>`"${String(v||'').replace(/"/g,'""')}"`).join(','));
    });
    const blob = new Blob([lines.join('\n')],{type:'text/csv;charset=utf-8;'});
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `school-rankings-${todayISO()}.csv`;
    a.click();
  };
}

/* =========================================================
   GENERIC CRUD PAGES (STUDENTS, TEACHERS, CLASSES, SUBJECTS, EXAMS, PAYMENTS, EXPENSES, PAYROLL)
   ========================================================= */
const configs={
  students:{
    title:'Students',collection:'students',
    fields:[
      ['fullName','Full name','text',true],
      ['admissionNo','Admission number','text',true],
      ['grade','Grade','text',true],
      ['section','Section','text',true],
      ['gender','Gender','select:Male,Female',false],
      ['guardianPhone','Parent phone','tel',false]
    ]
  },
  teachers:{
    title:'Teachers',collection:'teachers',
    fields:[
      ['fullName','Full name','text',true],
      ['employeeNo','Employee number','text',true],
      ['phone','Phone','tel',false],
      ['email','Email','email',false],
      ['subjects','Subjects','text',false]
    ]
  },
  classes:{
    title:'Classes & Sections',collection:'classes',
    fields:[
      ['name','Class / Grade name','text',true],
      ['section','Section','text',true],
      ['capacity','Capacity','number',false]
    ]
  },
  subjects:{
    title:'Subjects',collection:'subjects',
    fields:[
      ['name','Subject name','text',true],
      ['code','Subject code','text',false],
      ['grade','Grade','text',false]
    ]
  },
  exams:{
    title:'Examinations',collection:'exams',
    fields:[
      ['name','Exam name','text',true],
      ['semester','Semester','select:Semester 1,Semester 2',true],
      ['grade','Grade','text',false],
      ['date','Exam date','date',false]
    ]
  },
  payments:{
    title:'Fees & Payments',collection:'payments',
    fields:[
      ['studentName','Student name','text',true],
      ['admissionNo','Admission number','text',true],
      ['amount','Amount (ETB)','number',true],
      ['method','Payment method','select:Cash,Bank,Telebirr',false],
      ['date','Payment date','date',false],
      ['reference','Reference','text',false]
    ]
  },
  expenses:{
    title:'Expenses',collection:'expenses',
    fields:[
      ['description','Description','text',true],
      ['category','Category','text',false],
      ['amount','Amount (ETB)','number',true],
      ['date','Date','date',false]
    ]
  },
  payroll:{
    title:'Payroll',collection:'payroll',
    fields:[
      ['staffName','Staff name','text',true],
      ['month','Month','text',true],
      ['amount','Amount (ETB)','number',true],
      ['status','Status','select:Pending,Paid',false]
    ]
  }
};

// Shrinks a chosen image to a small JPEG (3:4 crop) so it fits inside the Firestore record.
async function resizePhoto(file){
  const url = URL.createObjectURL(file);
  try{
    const img = new Image();
    img.src = url;
    await img.decode();
    const w = 240, h = 320;
    const scale = Math.max(w/img.naturalWidth, h/img.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0,0,w,h);
    const dw = img.naturalWidth*scale, dh = img.naturalHeight*scale;
    ctx.drawImage(img, (w-dw)/2, (h-dh)/2, dw, dh);
    // Lower the quality until the file is small: about 30 KB at most.
    let quality = 0.75, out = canvas.toDataURL('image/jpeg', quality);
    while(out.length > 40000 && quality > 0.4) out = canvas.toDataURL('image/jpeg', quality -= 0.1);
    return out;
  }catch{
    throw new Error('Could not read this image. Please choose a JPG or PNG photo.');
  }finally{
    URL.revokeObjectURL(url);
  }
}

async function recordsPage(root,page){
  const cfg=configs[page]||configs.students;
  const id=session.profile.schoolId;
  const writable = canWrite(cfg.collection);
  const deletable = canDelete(cfg.collection);
  const editable = canEdit(cfg.collection);

  let [rows, allStudents, allResults] = await Promise.all([
    page==='students' ? Promise.resolve([]) : getSchoolCollection(id,cfg.collection,0),
    Promise.resolve([]),
    Promise.resolve([])
  ]);
  // Students are loaded a page at a time, so the school can have any number of them.
  const paged = page==='students';
  const classList = paged ? await classOptions() : [];
  let cursor = null, request = 0;
  const loadStudents = async (more=false) => {
    const mine = ++request;
    const term = $('#record-search').value.trim(), classId = $('#record-class-filter').value;
    try{
      const result = term ? {rows:await searchStudents(id,term,classId), cursor:null}
                          : await getStudentsPage(id,{classId, cursor:more?cursor:null});
      if(mine!==request || !$('#record-rows')) return; // a newer search or another page took over
      if(!more) rows.length = 0;
      rows.push(...result.rows);
      cursor = result.cursor;
      $('#load-more').hidden = !cursor;
      draw();
    }catch(e){ toast(e.message); }
  };

  const hasPhoto = page==='students' || page==='teachers';
  const hasAmount = cfg.fields.some(f=>f[0]==='amount');
  const hasGrade = !paged && cfg.fields.some(f=>f[0]==='grade');
  const uniqueGrades = hasGrade ? [...new Set(rows.map(r=>r.grade).filter(Boolean))].sort() : [];


const SAMPLE_ROWS = {
  students: {fullName:'Selamawit Tadesse', admissionNo:'ADM-2025-01', grade:'Grade 8', section:'A', gender:'Female', guardianPhone:'+251911223344'},
  teachers: {fullName:'Dawit Mekonnen', employeeNo:'EMP-101', phone:'+251911000111', email:'dawit@school.com', subjects:'Mathematics, Physics'},
  classes: {name:'Grade 8', section:'A', capacity:45},
  subjects: {name:'Mathematics', code:'MATH-08', grade:'Grade 8'},
  exams: {name:'Final Exam', semester:'Semester 1', grade:'Grade 8', date:todayISO()},
  payments: {studentName:'Selamawit Tadesse', admissionNo:'ADM-2025-01', grade:'Grade 8', feeType:'Tuition Fee', period:'Meskerem', packageAmount:2500, amount:2500, method:'Telebirr', date:todayISO(), reference:'TXN-98765'},
  expenses: {description:'Laboratory Supplies', category:'Academics', amount:4200, date:todayISO()},
  payroll: {staffName:'Dawit Mekonnen', month:'Meskerem / September', amount:14500, status:'Paid'}
};

  root.innerHTML=welcome(
    cfg.title,
    `Manage ${cfg.title.toLowerCase()} for your school.`,
    writable ? `<div class="actions"><button class="btn secondary" id="import-records">📥 Import Excel / CSV</button><button class="btn" id="add-record">＋ Add ${cfg.title.replace(/s$/,'')||'Record'}</button></div>` : ''
  )+
  `<div class="card">
    <div class="toolbar">
      <input class="search" id="record-search" placeholder="${paged?'Name starts with… or admission number':`Search ${cfg.title.toLowerCase()}…`}">
      ${paged?`<select class="filter-select" id="record-class-filter"><option value="">All Classes</option>${classList.map(([key,label])=>`<option value="${escapeHTML(key)}">${escapeHTML(label)}</option>`).join('')}</select>`:''}
      ${hasGrade?`<select class="filter-select" id="record-grade-filter"><option value="">All Grades</option>${uniqueGrades.map(g=>`<option>${escapeHTML(g)}</option>`).join('')}</select>`:''}
      ${hasAmount?`<span class="pill info" id="record-total-pill" style="margin-left:auto">Total: 0 ETB</span>`:''}
    </div>
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            ${cfg.fields.map(f=>`<th>${escapeHTML(f[1])}</th>`).join('')}
            <th>Created</th>
            ${(writable||deletable||page==='students')?'<th>Actions</th>':''}
          </tr>
        </thead>
        <tbody id="record-rows"></tbody>
      </table>
    </div>
    ${paged?'<div class="toolbar"><button class="btn secondary" id="load-more" hidden>Load more</button></div>':''}
  </div>`;

  const openRecordModal = (existing=null) => {
    const isEdit = !!existing;
    const formFields=cfg.fields.map(([key,label,type,req])=>{
      const val = existing ? (existing[key] ?? '') : (type==='date' ? todayISO() : '');
      return `<div class="field">
        <label>${escapeHTML(label)}${req?' *':''}</label>
        ${type.startsWith('select:')
          ? `<select name="${key}">${type.slice(7).split(',').map(v=>`<option ${val===v?'selected':''}>${v}</option>`).join('')}</select>`
          : `<input name="${key}" type="${type}" step="${type==='number'?'0.01':'any'}" value="${escapeHTML(val)}" ${req?'required':''}>`
        }
      </div>`;
    }).join('');

    const photoField = hasPhoto ? `<div class="field">
      <label>Photo (optional)</label>
      <img id="photo-preview" class="photo-preview" alt="Photo preview" hidden>
      <input type="file" id="photo-input" accept="image/*">
      <button class="btn secondary small" type="button" id="photo-remove" hidden>Remove photo</button>
    </div>` : '';

    const m=modal(`${isEdit?'Edit':'Add'} ${cfg.title} Record`,`<form id="record-form">${photoField}${formFields}</form>`);
    let photo = existing?.photo || '';
    if(hasPhoto){
      const input=$('#photo-input',m.root), preview=$('#photo-preview',m.root), remove=$('#photo-remove',m.root);
      const showPhoto=()=>{
        preview.hidden=remove.hidden=!photo;
        if(photo) preview.src=photo;
      };
      input.onchange=async()=>{
        const file=input.files?.[0];
        if(!file) return;
        m.save.disabled=true;
        try{ photo=await resizePhoto(file); showPhoto(); }
        catch(e){ input.value=''; toast(e.message); }
        finally{ m.save.disabled=false; }
      };
      remove.onclick=()=>{ photo=''; input.value=''; showPhoto(); };
      showPhoto();
    }
    m.save.onclick=async()=>{
      const f=$('#record-form',m.root);
      if(!f.reportValidity()) return;
      const raw=Object.fromEntries(new FormData(f));
      const data = {};
      for(const [key,,type] of cfg.fields){
        if(type==='number'){
          data[key] = raw[key]==='' ? 0 : Number(raw[key]);
        } else {
          data[key] = String(raw[key]||'').trim();
        }
      }
      let uploaded = '';
      const oldPhoto = existing?.photo || '';
      m.save.disabled = true;
      try{
        if(hasPhoto){
          if(isNewPhoto(photo)) uploaded = await uploadPhoto(id,cfg.collection,photo);
          data.photo = uploaded || photo;
        }
        if(isEdit){
          await updateSchoolRecord(id,cfg.collection,existing.id,data);
          Object.assign(existing, data);
          toast('Record updated');
        } else {
          const ref = await addSchoolRecord(id,cfg.collection,data);
          rows.unshift({id:ref.id,...data});
          toast('Record saved');
        }
        if(oldPhoto && hasPhoto && oldPhoto !== data.photo) await removePhoto(oldPhoto);
        m.close();
        draw();
      }catch(e){
        await removePhoto(uploaded); // the record was not saved, so do not keep its photo
        m.save.disabled = false;
        toast(e.message);
      }
    };
  };

  const draw=()=>{
    const q=paged ? '' : $('#record-search').value.toLowerCase(); // students are searched on the server
    const gFilter = hasGrade ? $('#record-grade-filter').value : '';
    const fields=cfg.fields.map(f=>f[0]);

    const filtered = rows.filter(r=>{
      const matchesQ = fields.some(k=>String(r[k]??'').toLowerCase().includes(q));
      const matchesG = !gFilter || r.grade === gFilter;
      return (paged || matchesQ) && matchesG;
    });

    if(hasAmount){
      const total = filtered.reduce((sum,r)=>sum+Number(r.amount||0),0);
      $('#record-total-pill').textContent = `Total: ${formatMoney(total)}`;
    }

    $('#record-rows').innerHTML=filtered.map(r=>`<tr>
      ${cfg.fields.map(([k,,type])=>{
        const val = r[k] ?? '—';
        if(hasPhoto && k==='fullName') return `<td>${r.photo?`<img class="photo-thumb" src="${escapeHTML(r.photo)}" alt="">`:''}${escapeHTML(val)}</td>`;
        if(k==='amount' && val!=='—') return `<td><b>${formatMoney(val)}</b></td>`;
        if(k==='status' && val!=='—') return `<td><span class="pill ${val==='Paid'?'':'warn'}">${escapeHTML(val)}</span></td>`;
        return `<td>${escapeHTML(val)}</td>`;
      }).join('')}
      <td>${r.createdAt?.toDate?r.createdAt.toDate().toLocaleDateString():'—'}</td>
      ${(writable||deletable||page==='students')?`<td class="actions">
        ${page==='students'&&canRead('results')?`<button class="btn small" data-card-stu="${r.id}">🖨 Card</button>`:''}
        ${editable?`<button class="btn secondary small" data-edit-rec="${r.id}">Edit</button>`:''}
        ${deletable?`<button class="btn danger small" data-del-rec="${r.id}">Delete</button>`:''}
      </td>`:''}
    </tr>`).join('')||`<tr><td colspan="${fields.length+2}" class="empty">No records yet.</td></tr>`;

    if(page==='students'){
      root.querySelectorAll('[data-card-stu]').forEach(btn=>{
        btn.onclick = async () => {
          const st = rows.find(x=>x.id===btn.dataset.cardStu);
          if(!st) return;
          const key = (st.admissionNo || st.id).trim();
          try{
            const own = await getWhere(id,'results',{studentId:st.id, classId:classKey(st.grade,st.section), yearId:yearKey(schoolCache?.academicYear)});
            openStudentReportCard(key, [st], own);
          }catch(e){ toast(e.message); }
        };
      });
    }
    if(writable){
      root.querySelectorAll('[data-edit-rec]').forEach(btn=>{
        btn.onclick = () => {
          const item = rows.find(x=>x.id===btn.dataset.editRec);
          if(item) openRecordModal(item);
        };
      });
    }
    if(deletable){
      root.querySelectorAll('[data-del-rec]').forEach(btn=>{
        btn.onclick = async () => {
          if(!confirm('Are you sure you want to delete this record?')) return;
          try{
            const photo = rows.find(x=>x.id===btn.dataset.delRec)?.photo;
            await deleteSchoolRecord(id,cfg.collection,btn.dataset.delRec);
            await removePhoto(photo);
            const idx = rows.findIndex(x=>x.id===btn.dataset.delRec);
            if(idx>-1) rows.splice(idx,1);
            draw();
            toast('Record deleted');
          }catch(e){toast(e.message);}
        };
      });
    }
  };

  let timer;
  $('#record-search').oninput = paged ? ()=>{ clearTimeout(timer); timer=setTimeout(loadStudents,300); } : draw;
  if(paged){
    $('#record-class-filter').onchange = ()=>loadStudents();
    $('#load-more').onclick = ()=>loadStudents(true);
  }
  if(hasGrade) $('#record-grade-filter').onchange=draw;
  if(writable){
    $('#add-record').onclick=()=>openRecordModal(null);
    $('#import-records').onclick=()=>openBulkImportModal({
      title: cfg.title,
      collection: cfg.collection,
      fieldDefs: cfg.fields.map(([key,label,type,required])=>({key,label,type,required})),
      sampleRow: SAMPLE_ROWS[page] || {},
      onImported: async () => {
        if(paged) return loadStudents();
        const refreshed = await getSchoolCollection(id,cfg.collection,0);
        rows.length = 0;
        rows.push(...refreshed);
        draw();
      }
    });
  }
  if(paged) await loadStudents(); else draw();
}

watchSession((s,error)=>{
  try{
    if(loading){ loading.hidden=true; loading.style.display='none'; }
    if(app){ app.hidden=false; }
    if(error){showLogin(error.message);return;}
    if(!s){showLogin();return;}
    session=s;
    setClassScope(s.profile.role==='teacher' ? (s.profile.classIds||[]) : null);
    schoolCache=null;
    activePage='dashboard';
    if(s.profile.mustChangePassword && s.profile.role!=='super_admin') return showChangePassword();
    shell();
  }catch(err){
    if(loading){ loading.hidden=true; loading.style.display='none'; }
    if(app){ app.hidden=false; }
    showLogin(err?.message || 'Unexpected error while opening workspace.');
  }
});

function showChangePassword(){
  app.innerHTML=`<div class="login-shell"><section class="login-panel" style="grid-column:1/-1"><div class="login-box">
    <div class="brand-mark">HY</div><h2>Choose your own password</h2><p>Your account still uses a temporary password.</p>
    <form id="password-form">
      <div class="field"><label>New password (min 8 characters)</label><input name="password" type="password" minlength="8" required autocomplete="new-password"></div>
      <div class="field"><label>Repeat new password</label><input name="repeat" type="password" minlength="8" required autocomplete="new-password"></div>
      <div class="error" id="password-error"></div>
      <button class="btn" type="submit">Save password</button>
      <button class="btn secondary" type="button" id="password-logout">Sign out</button>
    </form>
  </div></section></div>`;
  $('#password-logout').onclick=()=>logout();
  $('#password-form').onsubmit=async e=>{
    e.preventDefault();
    const f=e.currentTarget, button=f.querySelector('[type="submit"]'), password=f.password.value;
    if(password!==f.repeat.value) return $('#password-error').textContent='The passwords do not match.';
    button.disabled=true;
    try{
      await httpsCallable(functions,'changeTemporaryPassword')({password});
      // Changing the password ends the old session, so sign in again with the new one.
      const email=session.user.email;
      await logout();
      await login(email,password);
    }catch(err){ button.disabled=false; $('#password-error').textContent=err.message; }
  };
}

function showLogin(message=''){
  app.innerHTML=`<div class="login-shell">
    <section class="login-art">
      <div class="brand"><div class="brand-mark">HY</div><div><b>HaniTech</b><small>School Management Platform</small></div></div>
      <h1>Smart Education.<br><span style="color:#f4c62e">Bright Future.</span></h1>
      <p>One secure platform for schools, teachers, students and families. Manage your school with clarity and confidence.</p>
      <div style="margin-top:40px;color:#d6deeb;font-size:12px">Educate · Empower · Excel</div>
    </section>
    <section class="login-panel">
      <div class="login-box">
        <div class="brand-mark">HY</div>
        <h2>Welcome back</h2>
        <p>Sign in to your HaniTech School workspace.</p>
        <form id="login-form">
          <div class="field"><label>Email address</label><input name="email" type="email" required autocomplete="username" placeholder="name@school.com"></div>
          <div class="field"><label>Password</label><input name="password" type="password" required autocomplete="current-password" placeholder="Enter your password"></div>
          <div class="error" id="login-error">${escapeHTML(message)}</div>
          <button class="btn" type="submit">Sign in securely</button>
        </form>
        <button class="btn secondary" type="button" id="check-results" style="width:100%;margin-top:12px">📄 ውጤት ለማየት (ወላጅ / ተማሪ)</button>
        <p class="footer-note">Access is controlled by your assigned role and school.</p>
      </div>
    </section>
  </div>`;

  $('#check-results').onclick=()=>showResultLookup();
  $('#login-form').onsubmit=async e=>{
    e.preventDefault();
    const f=e.currentTarget,button=f.querySelector('button');
    button.disabled=true;
    button.textContent='Signing in…';
    $('#login-error').textContent='';
    try{
      await login(f.email.value.trim(),f.password.value);
    }catch(err){
      $('#login-error').textContent=err.code==='auth/invalid-credential'?'Incorrect email or password.':err.message;
      button.disabled=false;
      button.textContent='Sign in securely';
    }
  };
}
