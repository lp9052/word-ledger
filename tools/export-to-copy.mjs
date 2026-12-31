/* Turns raw exports of the artifact's database (one JSON document per line) into a copy the app can open. */
import fs from 'fs';
const [,,wordsFile,metaFile,out]=process.argv,recs=[];
for(const [f,c] of [[wordsFile,'words'],[metaFile,'meta']])for(const l of fs.readFileSync(f,'utf8').split('\n')){if(!l.trim().startsWith('{'))continue;const j=JSON.parse(l);if(!j.id||!j.data)continue;
 const d=j.data;if(c==='meta'&&j.id==='backup')delete d.folderId;recs.push({k:c+'/'+j.id,u:Date.parse(j.updatedAt),d});}
fs.writeFileSync(out,JSON.stringify({app:'word-ledger',v:1,at:Date.now(),recs}));console.log(recs.filter(r=>r.k.startsWith('words/')).length,'words',recs.length,'records',recs.filter(r=>!(r.u>0)).length,'without time');
