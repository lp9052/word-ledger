/* First-run setup and Settings. Both show the same three panels: AI, Google Drive, your words. */
(function(){
'use strict';
var esc=WL.esc,pick='claude',changing=false,busy='',note={},step=0,setupDone=true;
var STEPS=['ai','drive','words'];
function $(id){return document.getElementById(id);}
function say(k,msg,warn){note[k]=msg?{m:msg,w:warn}:null;}
function noteHtml(k){var n=note[k];return '<p class="note'+(n&&n.w?' warn':'')+'" role="status"'+(n?'':' hidden')+'>'+(n?esc(n.m):'')+'</p>';}
function ago(ms){var m=Math.round((Date.now()-ms)/60000);return m<1?'just now':m<60?m+' min ago':m<1440?Math.round(m/60)+' h ago':WL.day(ms);}
function link(u,t){return '<a href="'+esc(u)+'" target="_blank" rel="noopener">'+esc(t)+'</a>';}
function aiPanel(){
  var c=AI.current(),h='<div class="panel"><h2>AI</h2>';
  if(c&&!changing){
    h+='<p class="ok">'+esc(AI.providers[c.provider].name)+' is connected.</p><label class="note" for="aiModel">Model for cards and reading notes</label><select id="aiModel">'+
      (c.models.indexOf(c.main)<0?[c.main]:[]).concat(c.models).map(function(m){return '<option'+(m===c.main?' selected':'')+'>'+esc(m)+'</option>';}).join('')+'</select>';
    var n=WL.liteCount();
    if(n||busy==='fill')h+='<button class="primary" data-set="fill"'+(busy?' disabled':'')+'>'+(busy==='fill'?'Writing full cards…':'Write full cards for '+n+' dictionary-only '+(n===1?'word':'words'))+'</button>';
    return h+'<div class="row"><button data-set="aichange">Change key or service</button><button class="quiet" data-set="aioff">Disconnect</button></div>'+noteHtml('ai')+'</div>';
  }
  var p=AI.providers[pick];
  h+='<p class="note">Writes each card: a plain meaning, the Chinese, an example and a tier. It also explains book pages and reads word lists from photos. Without it, cards come from the built-in dictionary.</p>'+
    '<div class="seg" role="group" aria-label="AI service">'+Object.keys(AI.providers).map(function(k){return '<button data-set="aipick" data-k="'+k+'" class="'+(k===pick?'on':'')+'" aria-pressed="'+(k===pick)+'">'+esc(AI.providers[k].name)+'</button>';}).join('')+'</div>'+
    '<p class="note">'+esc(p.hint)+' '+link(p.keyUrl,'Get a key')+'</p>'+
    (p.editable?'<input class="ctx" id="aiBase" type="url" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" aria-label="Service address" value="'+esc(c&&c.provider===pick&&c.base||p.host)+'">':'')+
    '<input class="ctx" id="aiKey" type="password" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Paste your key" aria-label="API key">'+
    '<button class="primary" data-set="aigo"'+(busy?' disabled':'')+'>'+(busy==='ai'?'Checking the key…':'Connect '+esc(pick==='other'?'service':p.name))+'</button>'+
    (c?'<button class="quiet" data-set="aikeep">Keep the current one</button>':'')+noteHtml('ai')+
    '<p class="note">The key is encrypted and stays on this device. The service bills you directly for use; a claude.ai or ChatGPT subscription does not cover it.</p>';
  return h+'</div>';
}
function drivePanel(){
  var s=Drive.state(),h='<div class="panel"><h2>Google Drive</h2>';
  if(s.connected){
    var m=busy==='drive'?'Syncing…':s.error?s.error:s.lastSync?'Synced '+ago(s.lastSync)+'.':'';
    return h+'<p class="ok">Connected'+(s.email?' as '+esc(s.email):'')+'.</p><p class="note'+(s.error&&!busy?' warn':'')+'" role="status">'+esc(m)+' Your words sync by themselves to the “'+esc(Drive.FOLDER)+'” folder.</p>'+
      '<div class="row"><button data-set="sync"'+(busy?' disabled':'')+'>Sync now</button>'+(s.error?'<button class="primary" data-set="driveon"'+(busy?' disabled':'')+'>Connect again</button>':'')+'<button class="quiet" data-set="driveoff"'+(busy?' disabled':'')+'>Disconnect</button></div></div>';}
  return h+'<p class="note">Keeps your words safe and the same on every device, and lets you save a dated spreadsheet from the Words tab. They go in one folder, “'+esc(Drive.FOLDER)+'”. The app can only see files it made.</p>'+
    '<button class="primary" data-set="driveon"'+(busy?' disabled':'')+'>'+(busy==='drive'?'Connecting…':'Connect Google Drive')+'</button>'+noteHtml('drive')+'</div>';
}
function wordsPanel(first){
  var n=Store.count();
  return '<div class="panel"><h2>Your words'+(n?'<span class="c">'+n.toLocaleString()+' saved</span>':'')+'</h2>'+
    '<p class="note">'+(first?'Have words from the claude.ai version or another device? Open the copy you saved, a file ending in .json. Your tiers and review dates come with it.':'Open a saved copy to add its words to this device. Where both have a word, the newer card stays, but a full card is never replaced by a plain dictionary one.')+'</p>'+
    '<label class="filebtn">'+(busy==='import'?'Adding words…':'Open a saved copy')+'<input type="file" id="impFile" accept="application/json,.json"'+(busy?' disabled':'')+'></label>'+
    (first?'':'<button data-set="expjson"'+(n?'':' disabled')+'>Save a full copy</button><button data-set="expcsv"'+(n?'':' disabled')+'>Save as a spreadsheet</button>')+noteHtml('words')+'</div>';
}
var PANELS={ai:aiPanel,drive:drivePanel,words:wordsPanel};
function visible(){var h=location.hash;return h==='#settings'?'settings':h==='#setup'?'setup':'';}
function paint(){
  var v=visible();if(!v)return;
  var key=$('aiKey'),kept=key&&key.value,base=$('aiBase')&&$('aiBase').value;
  if(v==='settings'){$('v-setup').innerHTML='';$('v-settings').innerHTML=STEPS.map(function(k){return '<div class="card">'+PANELS[k](false)+'</div>';}).join('')+'<p class="note">Word Ledger '+esc(info.version||'')+' · <button class="link" data-set="again">Go through setup again</button></p>';}
  else{
    var k=STEPS[step],ok=k==='ai'?!!AI.current():k==='drive'?Drive.state().connected:Store.count()>0,last=step===STEPS.length-1;
    $('v-settings').innerHTML='';
    $('v-setup').innerHTML=(step===0?'<p class="big">Two things to connect, then your words.</p><p class="note">Skip any of them. They are all in Settings later.</p>':'')+
      '<div class="card"><span class="progress">Step '+(step+1)+' of '+STEPS.length+'</span>'+PANELS[k](true)+'</div>'+
      '<div class="actions'+(step?' two':'')+'" style="background:var(--paper)">'+(step?'<button data-set="prev">Back</button>':'')+'<button class="'+(ok?'primary':'')+'" data-set="nextstep"'+(busy?' disabled':'')+'>'+(last?(ok?'Start':'Start with an empty list'):ok?'Next':'Skip for now')+'</button></div>';
  }
  if(kept&&$('aiKey'))$('aiKey').value=kept;if(base&&$('aiBase'))$('aiBase').value=base;
}
function work(name,k,p,done){busy=name;say(k,'');paint();return p().then(function(r){busy='';done(r);},function(e){busy='';var m=k==='ai'?AI.explain(e):k==='drive'?Drive.explain(e):(e&&e.message)||'That did not work. Try again.';say(k,m,true);}).then(paint);}
function plural(n){return n.toLocaleString()+(n===1?' word':' words');}
function act(a,b){
  if(a==='aipick'){pick=b.dataset.k;say('ai','');if($('aiKey'))$('aiKey').value='';if($('aiBase'))$('aiBase').remove();paint();}
  else if(a==='aigo'){var key=$('aiKey').value.trim(),base=$('aiBase')&&$('aiBase').value;
    work('ai','ai',function(){return AI.connect(pick,key,base);},function(){changing=false;if($('aiKey'))$('aiKey').value='';WL.setAI(true);say('ai','Checked with a real question. It works.');});}
  else if(a==='aichange'){changing=true;pick=AI.current().provider;say('ai','');paint();}
  else if(a==='aikeep'){changing=false;say('ai','');paint();}
  else if(a==='aioff'){AI.disconnect().then(function(){changing=false;WL.setAI(false);say('ai','');paint();});}
  else if(a==='fill'){busy='fill';paint();WL.fill(function(i,n){var el=document.querySelector('[data-set="fill"]');if(el)el.textContent='Writing full cards… '+(i+1)+' of '+n;}).then(function(n){busy='';say('ai','Wrote '+plural(n)+' in full.');},function(e){busy='';say('ai',AI.explain(e)+' The rest are still waiting.',true);}).then(paint);}
  else if(a==='driveon')work('drive','drive',Drive.connect,function(r){say('drive','');if(r&&r.changed)say('words',plural(r.changed)+' came back from Google Drive.');});
  else if(a==='sync')work('drive','drive',Drive.sync,function(){});
  else if(a==='driveoff')Drive.disconnect().then(paint);
  else if(a==='expjson')save('word-ledger-copy','json','application/json',Store.exportText());
  else if(a==='expcsv')save('word-ledger','csv','text/csv',WL.csv());
  else if(a==='nextstep'){if(step<STEPS.length-1){step++;paint();window.scrollTo(0,0);}else finish();}
  else if(a==='prev'){step--;paint();window.scrollTo(0,0);}
  else if(a==='again'){step=0;location.hash='#setup';}
}
function save(name,ext,mime,text){var d=new Date(),day=d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2);
  Host.call('saveFile',{name:name+'-'+day+'.'+ext,mime:mime,text:text}).then(function(r){if(r.saved)say('words','Saved.');},function(e){if(e.code!=='cancelled')say('words','That file could not be saved. Try again.',true);}).then(paint);}
function finish(){setupDone=true;Store.kv.set('setupDone',true);location.hash='#lookup';}
document.addEventListener('click',function(e){var b=e.target.closest('[data-set]');if(b&&!b.disabled)act(b.dataset.set,b);});
document.addEventListener('change',function(e){
  if(e.target.id==='aiModel'){AI.setModel(e.target.value);say('ai','Cards will use '+e.target.value+'.');paint();}
  if(e.target.id==='impFile'&&e.target.files[0]){var f=e.target.files[0];
    work('import','words',function(){return f.text().then(Store.importText);},function(r){say('words',r.changed?'Added '+plural(r.changed)+'.':'Nothing new in that file.');});}
});
document.addEventListener('keydown',function(e){if(e.key==='Enter'&&e.target.id==='aiKey'){e.preventDefault();act('aigo');}});
var info={};
/* A repaint nobody asked for must not pull the keyboard away from someone typing a key. */
function quiet(){var f=document.activeElement;if(!busy&&!(f&&/^ai(Key|Base)$/.test(f.id)))paint();}
window.Setup={paint:paint,counts:quiet,back:function(){if(step>0){step--;paint();return true;}if(setupDone){location.hash='#settings';return true;}return false;}};
Drive.onState(quiet);
WL.start();
Host.call('info',{}).then(function(i){info=i||{};if(info.speech)WL.onSpeech();paint();});
Store.ready.then(function(){return Promise.all([Store.kv.get('setupDone'),AI.load().catch(function(e){console.error(e);}),Drive.load()]);}).then(function(r){
  if(AI.current())WL.setAI(true);
  if(!r[0]){setupDone=false;location.hash='#setup';}
  paint();Host.call('ready',{}).catch(function(){});
});
})();
