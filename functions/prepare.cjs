// Run once using project operator credentials before switching the frontend.
const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { changeCycle } = require('./cycle');
const projectId = process.argv[2];
if (!projectId) throw new Error('Usage: node functions/prepare.cjs PROJECT_ID');
initializeApp({ projectId, credential: applicationDefault() });
changeCycle(getFirestore(), { prepare: true })
  .then(week => console.log('Prepared active week', week))
  .catch(error => { console.error(error.message); process.exitCode = 1; });
