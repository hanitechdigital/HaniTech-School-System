// Server-side averages and ranks, so pages do not need every result in the school.
function competitionRanks(items,value){
  const sorted=[...items].sort((a,b)=>value(b)-value(a)),out=new Map();let last=null,rank=0;
  sorted.forEach((item,i)=>{const v=value(item);if(last===null||Math.abs(v-last)>=0.0001)rank=i+1;last=v;out.set(item.studentId,{rank,total:sorted.length});});
  return out;
}
const groupBy=(items,key)=>items.reduce((m,x)=>m.set(key(x),[...(m.get(key(x))||[]),x]),new Map());

function yearKey(academicYear){
  const text=String(academicYear||'2025/2026 (2018 E.C.)'),m=text.match(/(\d{4})\s*[\/-]\s*(\d{4})/);
  return m?`${m[1]}-${m[2]}`:text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu,'-').replace(/^-+|-+$/g,'');
}

// students: [{id,fullName,admissionNo,grade,section,classId}], results: [{studentId,subject,semester,score,maxScore}]
function summarize(students,results){
  const byStudent=groupBy(results,r=>r.studentId),out=new Map();
  for(const term of ['ALL','S1','S2']){
    const list=[];
    for(const s of students){
      const own=(byStudent.get(s.id)||[]).filter(r=>term==='ALL'||((r.semester||'Semester 1')==='Semester 2')===(term==='S2'));
      if(!own.length)continue;
      const avg=own.reduce((sum,r)=>sum+Number(r.score||0)/(Number(r.maxScore||100)||100)*100,0)/own.length;
      list.push({studentId:s.id,student:s,avg,subjects:new Set(own.map(r=>String(r.subject||'General').trim())).size});
    }
    const school=competitionRanks(list,x=>x.avg),grade=new Map(),section=new Map();
    for(const [map,key] of [[grade,x=>String(x.student.grade||'').trim()],[section,x=>x.student.classId||'']])
      for(const group of groupBy(list,key).values())for(const [id,r] of competitionRanks(group,x=>x.avg))map.set(id,r);
    for(const x of list){
      const s=x.student;
      const doc=out.get(s.id)||{studentId:s.id,classId:s.classId||'',fullName:s.fullName||'',admissionNo:s.admissionNo||'',grade:s.grade||'',section:s.section||''};
      doc[term]={avg:x.avg,subjects:x.subjects,sectionRank:section.get(s.id),gradeRank:grade.get(s.id),schoolRank:school.get(s.id)};
      out.set(s.id,doc);
    }
  }
  return [...out.values()];
}
module.exports={summarize,yearKey};
