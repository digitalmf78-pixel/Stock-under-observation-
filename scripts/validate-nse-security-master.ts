import fs from 'node:fs';
import path from 'node:path';
import { validateNseSecurityMasterSnapshot } from '../server/nseSecurityMaster.ts';

const file = path.join(process.cwd(), 'data', 'inputs', 'nse_security_master.json');
if (!fs.existsSync(file)) {
  throw new Error('Checked-in NSE security master snapshot is missing.');
}
const snapshot = JSON.parse(fs.readFileSync(file, 'utf-8'));
const validation = validateNseSecurityMasterSnapshot(snapshot);
if (!validation.valid) {
  throw new Error('Checked-in NSE security master snapshot rejected: ' + validation.reason);
}
console.log(JSON.stringify({
  status: 'VALID',
  fetchedAtUtc: snapshot.fetchedAtUtc,
  counts: snapshot.counts,
  records: snapshot.records.length,
}, null, 2));
