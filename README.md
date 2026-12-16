# HaniTech School Management Platform

A responsive multi-school (multi-tenant) school management starter built with HTML, CSS, JavaScript ES modules, Firebase Authentication and Cloud Firestore. Brand palette: HaniTech gold `#D9A900`, navy `#17243A`, white and cream.

## Included in this ZIP
- HaniTech Super Admin workspace and school directory
- Secure callable Cloud Function to create a school and its first School Admin
- School-specific workspace and scoped student, teacher, class, subject, attendance, exam, result, payment, expense and payroll records
- School Admin School Profile editor for school name, contact email, phone, address and optional logo URL
- Firebase Authentication email/password sign-in
- Firestore rules enforcing schoolId separation and server-only role provisioning
- Responsive mobile/desktop layout

## Important scope note
This is a working foundation, not a fully audited commercial school ERP yet. Some modules currently provide basic record entry/listing; advanced workflows such as timetable generation, grading calculations, report-card PDFs, parent/student account linking, fee invoicing, payroll calculations, audit logs, password reset/change enforcement and bulk import still need implementation and testing before production rollout.

## 1. Create Firebase project
1. The project is already configured to use Firebase project `hanitech-digital`.
2. In Firebase Console, open project `hanitech-digital` and add/verify the Web App configuration matches `js/firebase.js`.
3. Enable **Authentication → Sign-in method → Email/Password**.
4. Create a **Cloud Firestore** database.
5. Add your local/production hosting domains under Authentication → Settings → Authorized domains.
6. Enable billing (Blaze plan) if you deploy Cloud Functions; callable school provisioning uses a server-side Cloud Function.

## 2. Install Firebase CLI and deploy
Install Node.js 20+ and Firebase CLI, then from this folder:

```bash
npm install -g firebase-tools
firebase login
firebase use hanitech-digital
cd functions && npm install && cd ..
firebase deploy --only firestore:rules,functions
```

The callable function is deployed to `us-central1`, matching `getFunctions(app, 'us-central1')` in the web app. If your project uses a different region, update both `functions/index.js` and `js/firebase.js`.

## 3. Bootstrap the HaniTech Super Admin
The first Super Admin must be created by a trusted server-side process, never by a public sign-up form. The target Firebase project for this package is `hanitech-digital`.

- Download a Firebase service account key from Project Settings → Service accounts.
- Save it temporarily as `service-account.json` in this folder. **Never commit or upload this key to public hosting.**
- Install `firebase-admin` in the project root (`npm install firebase-admin`).
- Set environment variables and run:

```bash
# macOS/Linux
export SUPER_ADMIN_EMAIL="admin@yourdomain.com"
export SUPER_ADMIN_PASSWORD="use-a-long-unique-password"
node scripts/create-super-admin.mjs
```

On Windows PowerShell:

```powershell
$env:SUPER_ADMIN_EMAIL="admin@yourdomain.com"
$env:SUPER_ADMIN_PASSWORD="use-a-long-unique-password"
node scripts/create-super-admin.mjs
```

Delete `service-account.json` from the project folder after bootstrapping. It is excluded by `.gitignore`.

## 4. Run locally
Use a local web server (ES modules do not work reliably from `file://`):

```bash
npx serve .
```

Open the local URL, sign in with the Super Admin account, and create schools. The Cloud Function creates each School Admin login and the Firestore school/user records.

## 5. Security model
- Each account has a Firestore `users/{uid}` profile with `role`, `active`, and (except Super Admin) `schoolId`.
- Super Admin profile: `role: "super_admin"`, `active: true`.
- School Admin profile: `role: "school_admin"`, `schoolId: "<school document id>"`, `active: true`.
- School data is stored under `schoolData/{schoolId}/{collection}/{recordId}`.
- Firestore rules reject client-side changes to user roles and school assignments. School provisioning uses the Admin SDK in a callable Cloud Function.
- Never expose service-account credentials in browser code.

Before production, add automated security tests for every role and every collection, App Check, audit logging, backups, monitoring, and a controlled account recovery process. Review and test the rules in the Firebase Emulator Suite before importing real student data.
