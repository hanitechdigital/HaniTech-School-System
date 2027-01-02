// Mirrors firestore.rules. The rules are what enforce access; this only shapes the UI.
// r = read, c = create, u = update, d = delete. school_admin and super_admin can do everything.
export const PERMISSIONS = {
  registrar: {rosters:'rcud', enrollments:'rcud', students:'rcud', classes:'rcud', subjects:'rcud', teachers:'r', attendance:'r', exams:'r', results:'r', summaries:'r'},
  finance: {students:'r', classes:'r', payments:'rc', expenses:'rcud', payroll:'rcud', staff:'rcud'},
  teacher: {students:'r', classes:'r', subjects:'r', attendance:'rcu', exams:'rcu', results:'rcu', summaries:'r'}
};

export function can(role, action, collectionName){
  if(role === 'super_admin' || role === 'school_admin') return true;
  return (PERMISSIONS[role]?.[collectionName] || '').includes(action);
}
