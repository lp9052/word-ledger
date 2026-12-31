export default async function({br,device,mkDevice,drive,ok,COPY,fs,sleep}){
 const d1=mkDevice(),p=await device(br,d1);
 // first run
 ok(await p.has('Step 1 of 3'),'first run opens setup');await p.shot('01-setup-ai');ok((await p.fits())[0],'no sideways scroll in setup');
 ok(await p.evaluate(()=>window.__host.back())===false,'back on first step leaves the app');
 await p.type('#aiKey','bad');await p.btn('Connect Claude');ok(await p.has('That key was refused'),'wrong key explained');ok(!d1.secrets['ai-claude'],'refused key is not kept');
 await p.evaluate(()=>document.querySelector('#aiKey').value='');await p.type('#aiKey','poor');await p.btn('Connect Claude');ok(await p.has('has no credit'),'no-credit key explained');
 await p.btn('Skip for now');ok(await p.has('Step 2 of 3'),'step 2');await p.shot('02-setup-drive');
 d1.google='not_registered';await p.btn('Connect Google Drive');ok(await p.has('Google does not know this app yet'),'unregistered Google app explained');
 await p.btn('Skip for now');ok(await p.has('Step 3 of 3'),'step 3');await p.shot('03-setup-words');
 await p.btn('Start with an empty list');ok(await p.has('Every word you look up is saved'),'lands on lookup');
 ok(!d1.calls.includes('sttStart'),'microphone untouched so far');
 // dictionary only
 await p.look('abated');ok(await p.has('From the dictionary alone'),'dictionary-only card');const c=await p.txt('#result');ok(/To become less in amount/.test(c)&&/减/.test(c),'has meaning and Chinese',c.slice(0,300));await p.shot('04-dictionary-card');
 await p.look('zzqxv');ok(await p.has('is not in the dictionary'),'unknown word explained');
 await p.evaluate(()=>location.hash='#words');await p.tap2('#bulkBtn');await p.type('#bulkText','lugubrious\ncandor, obdurate\nxqzt');await p.btn('Add words');ok(await p.has('Added 3'),'bulk add from dictionary',await p.txt('#bulkNote'));await p.shot('05-words-small');
 await p.tap2('#backupBtn');ok(await p.has('not connected yet'),'backup points to Settings');
 // reading without AI says so
 await p.evaluate(()=>{location.hash='#review'});await p.btn('Open a page');ok(await p.has('Explanations need AI')&&!(await p.txt('#review')).includes('being written'),'reading page without AI says it needs AI');await p.evaluate(()=>window.__host.back());
 // changing dark mode keeps the page
 await p.evaluate(()=>{window.__same=1;window.__host.event('theme',{dark:true})});ok(await p.evaluate(()=>window.__same===1&&getComputedStyle(document.body).backgroundColor==='rgb(17, 19, 24)'),'dark mode switches in place');await p.evaluate(()=>window.__host.event('theme',{dark:false}));ok(await p.evaluate(()=>getComputedStyle(document.body).backgroundColor==='rgb(250, 250, 250)'),'and back to light');
 // settings: AI
 await p.evaluate(()=>location.hash='#settings');await p.shot('06-settings');await p.type('#aiKey','sk-good');await p.btn('Connect Claude');ok(await p.has('Claude is connected'),'AI connects');
 ok(await p.$eval('#aiModel',e=>e.value)==='claude-opus-5-6','best model chosen');ok(d1.lastBody.model==='claude-haiku-5-5','key test uses the cheap model');
 await p.btn('Write full cards for 4');ok(await p.has('Wrote 4 words'),'dictionary cards written in full',await p.txt('#v-settings'));
 // import
 await (await p.$('#impFile')).uploadFile(COPY);ok(await p.has('Added 9'),'import adds the old words',await p.txt('#v-settings'));await p.shot('07-settings-on');
 const total=await p.evaluate(()=>Store.count());ok(total>=929,'word count '+total);
 // lookup with AI
 await p.look('perspicacious');ok(await p.has('by claude-opus-5-6','#result'),'AI card');ok(await p.has('Matches the dictionary','#result'),'grounded');await p.shot('08-ai-card');let f=await p.fits();ok(f[0],'card has no sideways scroll');
 ok(d1.lastBody.output_config.effort==='medium'&&!('temperature' in d1.lastBody)&&!d1.lastBody.thinking,'request shape');
 await p.look('perspicacious','She gave a perspicacious answer.');ok(await p.has('Defined for this sentence'),'redefine in a sentence');
 await p.look('perspicacious');ok(await p.has('Back at the front of your review'),'repeat lookup counts',await p.txt('#status'));
 d1.ai.mode='429';await p.look('sesquipedalian');ok(await p.has('Too many lookups'),'rate limit');d1.ai.mode='ok';d1.offline=true;await p.look('sesquipedalian');ok(await p.has('No connection. Nothing was saved'),'offline lookup');d1.offline=false;
 // tier change + modal
 await p.evaluate(()=>{location.hash='#words'});await p.tap2('ul.words li .w');ok(await p.$eval('#modal',e=>!e.hidden),'card pop-up');await p.shot('09-popup');ok(await p.evaluate(()=>window.__host.back()),'back closes the pop-up');ok(await p.$eval('#modal',e=>e.hidden),'closed');await p.shot('10-words');
 await p.type('#filter','perspic');ok(await p.$$eval('ul.words li',e=>e.length)===1,'filter');
 // swipe to delete + undo
 const sw=async dx=>p.evaluate(dx=>{const li=document.querySelector('ul.words li'),r=li.getBoundingClientRect(),y=r.top+8,x=200,ev=(t,X)=>li.dispatchEvent(new PointerEvent(t,{bubbles:true,pointerId:1,pointerType:'touch',clientX:X,clientY:y}));ev('pointerdown',x);ev('pointermove',x+dx/2);ev('pointermove',x+dx);ev('pointerup',x+dx)},dx);
 await sw(-140);ok(await p.has('Deleted “perspicacious”'),'swipe deletes');await p.tap2('#toastUndo');await sleep(150);ok(await p.evaluate(()=>!!Store.get('words/perspicacious')),'undo restores');
 await sw(140);ok(await p.has('is in today’s review'),'swipe right to review');
 await p.evaluate(()=>{const f=document.querySelector('#filter');f.value='';f.dispatchEvent(new Event('input'))});
 // photo
 fs.writeFileSync('/tmp/p.png',Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64'));
 await p.evaluate(()=>{if(document.querySelector('#bulk').hidden)document.querySelector('#bulkBtn').click()});await (await p.$('#bulkPhoto')).uploadFile('/tmp/p.png');ok(await p.has('Found 2 words'),'photo reading',await p.txt('#bulkNote'));ok(d1.lastBody.messages[0].content[0].type==='image','photo sent');
 // review: every quiz type
 await p.evaluate(()=>{location.hash='#review'});ok(await p.has('LOOK AHEAD'),'review home');await p.shot('11-review');
 await p.btn('Spread out');ok(await p.has('Confirm: move')||await p.has('Nothing to move'),'spread plan');await p.btn('Cancel');
 for(const [s,name] of [['mc','mc'],['spell','spell'],['cards','cards'],['mixed','mixed']]){await p.tap2(`[data-act=style][data-s=${s}]`);await p.tap2('[data-act=start][data-m=study]');await sleep(80);await p.shot('12-'+name);f=await p.fits();ok(f[0]&&f[1]<=f[2]+1,'quiz '+name+' fits one screen',f);
  if(s==='mc'){await p.tap2('[data-act=opt]');ok(await p.has('Next'),'mc answers')}
  if(s==='spell'){await p.type('#spellIn','abc');await p.btn('Check');ok(await p.has('You typed')||await p.has('Correct'),'spelling checks')}
  if(s==='cards'){await p.btn('Show meaning');await p.shot('12-cards-open');await p.btn('Knew it')}
  ok(await p.evaluate(()=>window.__host.back()),'back ends the quiz')}
 // reading
 await p.btn('Open a page');ok(await p.has('A scene.'),'reading page explained');await p.shot('13-reading');const before=await p.evaluate(()=>!!Store.get('meta/passage'));ok(before,'page kept');
 await p.btn('Check yourself');for(let i=0;i<8&&!(await p.txt('#review')).includes('right.');i++){await p.tap2('[data-act=ppick]');await p.tap2('[data-act=pnext]')}ok(await p.has('Notice this.'),'reading check finishes');await p.evaluate(()=>window.__host.back());
 // speech
 await p.evaluate(()=>{location.hash='#lookup'});await p.evaluate(()=>document.querySelector('#mic').click());await sleep(150);ok(await p.$eval('#mic',e=>e.classList.contains('on')),'mic listening');await p.evaluate(()=>{const m=document.querySelector('#mic');m.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));m.click()});ok(await p.has('lugubrious','#result'),'spoken word looked up once');
 await p.evaluate(()=>window.__host.event('tts',{state:'speaking'}));ok(await p.$eval('[data-act=say]',e=>e.classList.contains('on')),'speaker icon follows the voice');await p.evaluate(()=>window.__host.event('tts',{state:'idle'}));
 // shared from another app
 await p.evaluate(()=>window.__host.event('incoming',{text:'obfuscate'}));ok(await p.has('obfuscate','#result'),'word shared from another app');
 await p.evaluate(()=>window.__host.event('incoming',{text:'He was a taciturn man who rarely spoke at the long table.'}));ok(await p.$eval('#ctx',e=>e.value.startsWith('He was a taciturn')),'shared sentence goes to the sentence box');
 // Drive
 await p.evaluate(()=>{location.hash='#settings'});d1.google='ok';await p.btn('Connect Google Drive');ok(await p.has('Connected as me@example.com'),'Drive connects');ok(await p.has('Synced just now'),'first sync',await p.txt('#v-settings'));
 const names=[...drive.files.values()].map(f=>f.name);ok(names.length===2&&names.includes('Word Ledger Backups'),'one folder and one sync file',names);
 await p.evaluate(()=>{location.hash='#words'});await p.tap2('#backupBtn');ok(await p.has('Backed up'),'manual backup',await p.txt('#wstatus'));const csv=[...drive.files.values()].find(f=>/backup 20/.test(f.name));ok(csv&&csv.text.split('\r\n').length===await p.evaluate(()=>Store.count())+1,'spreadsheet has every word');ok(csv.parents[0]===[...drive.files.values()].find(f=>f.name==='Word Ledger Backups').id,'in the folder');
 // second device
 const d2=mkDevice(),q=await device(br,d2,{dark:true});await q.has('Step 1 of 3');await q.shot('14-dark-setup');await q.btn('Skip');await q.btn('Connect Google Drive');ok(await q.has('Connected as'),'second device connects');
 ok(await q.evaluate(()=>Store.count())===await p.evaluate(()=>Store.count()),'second device has the same words');await q.btn('Next');await q.btn('Start');
 await q.evaluate(()=>Store.db.doc('words/abate').delete());await p.evaluate(()=>Store.db.doc('words/candor').update({tier:1}));await q.evaluate(()=>Drive.sync());await p.evaluate(()=>Drive.sync());await q.evaluate(()=>Drive.sync());
 ok(await p.evaluate(()=>Store.get('words/abate'))===null,'a deletion travels');ok(await q.evaluate(()=>Store.get('words/candor').tier)===1,'a change travels');ok(drive.files.size===3,'no duplicate files',drive.files.size);
 [...drive.files.values()].forEach(f=>f.trashed=true);await p.evaluate(()=>Store.db.doc('words/candor').update({tier:2}));await p.evaluate(()=>Drive.sync());ok([...drive.files.values()].filter(f=>!f.trashed).length===2,'recovers when the folder was deleted');
 await q.evaluate(()=>{location.hash='#review'});await q.has('LOOK AHEAD');await q.shot('15-dark-review');await q.look('gregarious');await q.has('gregarious','#result');await q.shot('16-dark-card');
 // persistence, snapshot
 await p.evaluate(()=>window.__host.event('pause',{}));await sleep(100);const cnt=await p.evaluate(()=>Store.count());await p.reload();await p.has('Look up');await sleep(400);ok(await p.evaluate(()=>Store.count())===cnt&&!(await p.evaluate(()=>location.hash)).includes('setup'),'words and setup survive a restart');ok(await p.evaluate(()=>!!AI.current()),'AI stays connected');
 const d3=mkDevice();d3.snap=d1.snap;const r=await device(br,d3);await r.has('Step 1');ok(await r.evaluate(()=>Store.count())===cnt,'a restored phone gets its words from the copy');
 await p.evaluate(()=>{location.hash='#settings'});await p.btn('Save a full copy');await p.has('Saved.');await p.btn('Save as a spreadsheet');await sleep(100);ok(d1.saved.length===2&&JSON.parse(d1.saved[0].text).recs.length>=cnt,'exports');
 // other providers
 for(const [name,main,host] of [['Gemini','gemini-3.5-pro','google'],['Other','gpt-5.5','openai']]){await p.btn('Change key');await p.btn(name);await p.type('#aiKey','sk-x');await p.btn(name==='Other'?'Connect service':'Connect Gemini');ok(await p.has(name+' is connected'),name+' connects',await p.txt('#v-settings'));ok(await p.$eval('#aiModel',e=>e.value)===main,name+' model');const w=name==='Other'?'mellifluous':'verisimilitude';await p.evaluate(w=>Store.db.doc('words/'+w).delete().catch(()=>{}),w);await sleep(120);await p.look(w);ok(await p.has('by '+main,'#result')&&d1.lastUrl.includes(host),name+' lookup');await p.evaluate(()=>{location.hash='#settings'})}
 // nothing overlaps on narrow screens or with large phone text
 const clash=()=>p.evaluate(()=>{const v=e=>{const r=e.getBoundingClientRect();return r.width&&r.height&&getComputedStyle(e).visibility!=='hidden'?r:null},bad=[];
  if(document.documentElement.scrollWidth>innerWidth)bad.push('scrolls sideways '+document.documentElement.scrollWidth);
  const els=[...document.querySelectorAll('header h1,header a,section:not([hidden]) button,section:not([hidden]) a,section:not([hidden]) input,section:not([hidden]) select')].slice(0,120).map(e=>[e,v(e)]).filter(x=>x[1]);
  for(const [e,r] of els){if(r.right>innerWidth+1||r.left<-1)bad.push('off screen: '+(e.innerText||e.id));for(const [f,q] of els)if(e!==f&&!e.contains(f)&&!f.contains(e)&&(e.compareDocumentPosition(f)&4)&&Math.min(r.right,q.right)-Math.max(r.left,q.left)>1&&Math.min(r.bottom,q.bottom)-Math.max(r.top,q.top)>1&&!e.closest('.filebtn'))bad.push((e.innerText||e.id||e.className)+' / '+(f.innerText||f.id||f.className))}
  return bad});
 for(const [w,z] of [[412,100],[412,115],[412,130],[412,200],[384,100],[360,100],[360,130],[320,100],[320,130]]){await p.setViewport({width:w,height:892,deviceScaleFactor:2,isMobile:true,hasTouch:true});await p.evaluate(z=>{document.documentElement.style.webkitTextSizeAdjust=z+'%'},z);
  for(const h of ['lookup','review','words','settings']){await p.evaluate(h=>{location.hash='#'+h},h);await sleep(60);await p.evaluate(()=>dispatchEvent(new Event('resize')));const b=await clash();if(b.length||w===360)await p.shot('20-'+h+'-'+w+'-'+z);ok(!b.length,`no overlap: ${h} at ${w}px, text ${z}%`,b.slice(0,4))}}
 await p.setViewport({width:412,height:892,deviceScaleFactor:2,isMobile:true,hasTouch:true});await p.evaluate(()=>{document.documentElement.style.webkitTextSizeAdjust=''});
 // a full card beats a newer dictionary card, in both directions, and both devices agree
 const m=await p.evaluate(async()=>{const full=(u,n)=>({k:'words/zzfull',u,d:{word:'zzfull',definition:'full',reviews:n||0}}),lite=(u,n)=>({k:'words/zzfull',u,d:{word:'zzfull',definition:'plain',lite:true,reviews:n||0}}),
   rec=()=>JSON.stringify(Store.all().find(r=>r.k==='words/zzfull')),wipe=async()=>{await Store.db.doc('words/zzfull').delete()},T=Date.now()+1e6,out={};
  await Store.merge([lite(T)]);const a=await Store.merge([full(5)],true);out.a=[a.changed,Store.get('words/zzfull').definition];const one=rec();await Store.merge([lite(T)]);out.stable=rec()===one;
  await Store.merge([lite(T+10)]);out.b=[Store.get('words/zzfull').definition,JSON.parse(rec()).u===T+11];
  await Store.merge([{k:'words/zzfull',u:T+20,x:1}]);out.del=Store.get('words/zzfull');
  await Store.merge([full(T+30)]);await Store.merge([lite(T+40,3)]);out.reviewed=Store.get('words/zzfull').definition;await wipe();return out});
 ok(m.a[0]===1&&m.a[1]==='full','a restored full card replaces a newer plain one',m);ok(m.stable&&m.b[0]==='full'&&m.b[1],'a full card survives a newer plain one from sync',m);ok(m.del===null,'a later deletion still wins',m);ok(m.reviewed==='plain','a plain card with more reviews is kept',m);
 const bodyKeys=JSON.stringify(await p.evaluate(()=>Store.exportText()));ok(!/sk-/.test(bodyKeys)&&!/sk-/.test(d1.snap),'keys never reach copies or sync');
 for(const [n,x] of [['phone',p],['second',q],['restored',r]])ok(!x.errors.length,n+': no page errors',x.errors.slice(0,5));
}
