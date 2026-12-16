// Dataset validation for Dustline library.json
const fs = require('fs');
const path = require('path');
const lib = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'library.json'), 'utf8'));
let fail = 0;
const err = (m) => { console.error('FAIL', m); fail++; };
const eras = [[-Infinity,500,'Ancient'],[501,1500,'Medieval'],[1501,1800,'Early Modern'],[1801,1945,'Modern'],[1946,Infinity,'Contemporary']];
const ids = new Set(), prompts = new Set();
for (const it of lib) {
  if (ids.has(it.id)) err('dup id '+it.id); ids.add(it.id);
  if (prompts.has(it.prompt)) err('dup prompt '+it.id); prompts.add(it.prompt);
  if (!['event','photo','quote'].includes(it.type)) err('type '+it.id);
  if (!Number.isInteger(it.year) || it.year === 0) err('year '+it.id);
  const era = eras.find(([a,b]) => it.year>=a && it.year<=b)[2];
  if (era !== it.era) err(`era ${it.id} ${it.year} ${it.era}!=${era}`);
  if (![1,2,3].includes(it.difficulty)) err('difficulty '+it.id);
  if (!it.prompt || !it.blurb) err('empty text '+it.id);
  if (!it.source || !/^https?:\/\//.test(it.source.url||'') || !it.source.name) err('source '+it.id);
  // prompt leak scan: explicit years / era markers
  if (/\b(1[0-9]{3}|20[0-2][0-9])\b/.test(it.prompt)) err('year leak '+it.id+': '+it.prompt);
  if (/\b(BCE|CE|BC|AD)\b/.test(it.prompt)) err('era marker leak '+it.id);
  if (it.type==='photo') {
    if (!/^https:\/\/upload\.wikimedia\.org\//.test(it.imageUrl||'')) err('photo url '+it.id);
    if (!/public domain|cc0|cc by/i.test(it.license||'')) err('photo license '+it.id+': '+it.license);
    if (/by-sa|by-nc|by-nd/i.test(it.license||'')) err('photo license not allowed '+it.id);
    if (!it.credit) err('photo credit '+it.id);
  }
  if (it.type==='quote' && (!it.attribution || typeof it.showAttribution!=='boolean')) err('quote fields '+it.id);
}
const count = (k) => lib.reduce((m,i)=>(m[i[k]]=(m[i[k]]||0)+1,m),{});
console.log('items', lib.length, 'types', count('type'), 'eras', count('era'), 'difficulty', count('difficulty'));
if (lib.length < 300) err('library under 300');
console.log(fail ? `${fail} FAILURES` : 'ALL VALIDATION PASSED');
process.exit(fail ? 1 : 0);
