// Pure helpers that tie records to a student, academic year and class.
export const DEFAULT_ACADEMIC_YEAR = '2025/2026 (2018 E.C.)';
// These record types must belong to an existing student.
export const NEEDS_STUDENT = ['results','payments'];
// Attendance also covers staff, so it is linked only when the ID matches a student.
export const MAY_HAVE_STUDENT = ['attendance'];

const slug = v => String(v ?? '').trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu,'-').replace(/^-+|-+$/g,'');

export function yearKey(academicYear){
  const text = String(academicYear || DEFAULT_ACADEMIC_YEAR);
  const m = text.match(/(\d{4})\s*[\/-]\s*(\d{4})/);
  return m ? `${m[1]}-${m[2]}` : slug(text);
}

export function classKey(grade,section){
  return slug(grade) ? `${slug(grade)}_${slug(section)}` : '';
}

export const admissionOf = (collectionName,data) =>
  String((collectionName === 'attendance' ? data.personId : data.admissionNo) ?? '').trim();

// Returns the fields to add to a record. Year and class are fixed when the record is created,
// so editing last year's result does not move it into this year.
export function linkFields(collectionName,data,student,yearId,isNew){
  if(!NEEDS_STUDENT.includes(collectionName) && !MAY_HAVE_STUDENT.includes(collectionName)) return {};
  if(!student){
    if(NEEDS_STUDENT.includes(collectionName)){
      const adm = admissionOf(collectionName,data);
      throw new Error(adm ? `No student has admission number "${adm}".` : 'Admission number is required.');
    }
    return isNew ? {yearId} : {};
  }
  const out = {studentId:student.id};
  if(isNew){ out.yearId = yearId; out.classId = classKey(student.grade,student.section); }
  return out;
}

// Student attendance is one document per class per day; this turns it back into one row per student.
export const sheetId = (date,classId) => `${date}_${classId}`;

export function attendanceRows(id,data){
  if(!data.entries) return [{id,...data}]; // staff or single records
  const {entries,...sheet} = data;
  return Object.entries(entries).map(([studentId,e])=>({...sheet,...e,studentId,id:`${id}::${studentId}`}));
}
