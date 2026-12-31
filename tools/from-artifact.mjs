/* One-time conversion of the live artifact page into the app's core.js, style.css and index.html. Kept for the record:
   core.js and friends are the source from now on. */
import fs from 'fs';
const [,,srcFile,out]=process.argv;const s=fs.readFileSync(srcFile,'utf8');
let css=s.match(/<style>\n([\s\S]*?)<\/style>/)[1],body=s.match(/<body>\n([\s\S]*?)\n<script>/)[1],js=s.match(/<script>\n([\s\S]*?)<\/script>/)[1];
function rep(a,b,n=1){const c=js.split(a).length-1;if(c!==n)throw new Error(`expected ${n}, found ${c}: ${a.slice(0,90)}`);js=js.split(a).join(b);}
// dictionary-only lookups when no AI is connected
rep("function fetchEntry(q,ctx,show){return dictLookup",`/* Without AI, a card is made from the dictionary alone and marked \`lite\`, so it can be written out in full later. */
function dictEntry(q){return dictLookup(q).then(function(dd){
  var e=dd.base||dd.hit;if(!e)return null;
  var RE=/^(?:(n|v)\\.?|(vt|vi|a|s|r|adj|adv|prep|conj|pron|int|interj|num|aux|art|abbr)\\.)\\s+/;
  var P={v:'v.',vt:'v.',vi:'v.',n:'n.',a:'adj.',s:'adj.',adj:'adj.',r:'adv.',adv:'adv.'};
  function lines(x){return String(x||'').split('\\n').map(function(l){l=l.trim();var m=RE.exec(l),k=m&&(m[1]||m[2]);return {raw:l,pos:k?P[k]||k+'.':'',t:m?l.slice(m[0].length).trim():l};}).filter(function(l){return l.t;});}
  var zh=lines(e.zh).filter(function(l){return !/^\\[/.test(l.raw);}),en=lines(e.def),z=zh[0]||lines(e.zh)[0],d=en.filter(function(l){return z&&l.pos===z.pos;})[0]||en[0];
  if(!z&&!d)return null;
  if(d&&z&&d.pos!==z.pos)z=zh.filter(function(l){return l.pos===d.pos;})[0]||z;
  var pos=(d||z).pos,def=d?d.t:z.t;if(d&&pos==='v.'&&!/^to /i.test(def))def='To '+def;def=def.charAt(0).toUpperCase()+def.slice(1);
  var rank=e.bnc||e.frq,forms=[{form:e.word,pos:pos}];if(dd.base&&dd.hit)forms.push({form:dd.hit.word,pos:pos});
  var o={word:e.word,forms:forms,pos:pos,ipa:e.phonetic?'/'+e.phonetic+'/':'',definition:def,zh:d&&z?z.t.split(/[,，;；]\\s*/).slice(0,3).join('；'):'',zhDef:'',example:'',exampleZh:'',field:'general',
    dict:slim(e),model:'',basis:(d||z).raw,grounded:null,parts:'',related:[],partsSrc:'list',lite:true,tier:!rank||rank>25000?3:rank<9000?1:2,tierReason:'Placed by how common the word is.'};
  return rootsFor([q,e.word]).then(function(rs){return buildParts(rs,o);}).then(function(p){o.parts=p.parts;o.related=p.related;return o;});});}
function fetchEntry(q,ctx,show){if(!sample)return dictEntry(q);return dictLookup`);
rep("related:e.related,partsSrc:e.partsSrc};}","related:e.related,partsSrc:e.partsSrc,lite:!!e.lite};}");
rep("words.get(hit).parts===undefined)&&sample)enrich","words.get(hit).parts===undefined||words.get(hit).lite)&&sample)enrich");
rep("  if(!sample){status('Lookups need Claude, which is not available in this view. Open the page signed in to claude.ai.',true);return;}\n","");
rep("status('“'+q+'” does not look like an English word. Check the spelling and try again.',true);return;}","status(sample?'“'+q+'” does not look like an English word. Check the spelling and try again.':'“'+q+'” is not in the dictionary. Check the spelling, or connect AI in Settings to look it up.',true);return;}");
rep("status(db?'Saved.':'Shown, but not saved: storage is not available in this view.',!db);","status(db?(e.lite?'Saved from the dictionary. Connect AI in Settings for a fuller card.':'Saved.'):'Shown, but not saved: this device’s storage is not available.',!db);");
// a dictionary-only card takes the AI's tier too, unless the reader has moved it himself
rep("if(!e)return;var nid=slug(e.word);","if(!e||!words.has(id))return;var nid=slug(e.word),old=words.get(id),c=content(e);if(old.lite&&old.tierReason&&!e.lite){c.tier=e.tier;c.tierReason=e.tierReason;if(old.tier!==e.tier&&!old.reviews)c.due=firstDue(e.tier,Date.now());}");
rep("patch(id,content(e)).catch(fail);absorb(id);return;}\n    if(words.has(nid))","patch(id,c).catch(fail);absorb(id);return;}\n    if(words.has(nid))");
rep("saveNew(nid,Object.assign({},cur,content(e)))","saveNew(nid,Object.assign({},cur,c))");
rep("(w.dict!==undefined&&w.model?'<span>by '+esc(w.model)+'</span>':'')","(w.lite?'<span>From the dictionary alone</span>':w.dict!==undefined&&w.model?'<span>by '+esc(w.model)+'</span>':'')");
rep("This entry is Claude’s alone, so treat it","This entry is the AI’s alone, so treat it");
// messages
rep("c==='not_granted'?'Lookups are turned off for this page. Allow Claude when asked, then try again.'","c==='not_granted'?'Your AI key was refused. Check it in Settings.':c==='no_credit'?'Your AI account has no credit left. Add some on the service’s website, or disconnect AI in Settings to use the dictionary alone.':c==='offline'?'No connection. Nothing was saved. Try again when you are online.':c==='overloaded'?'The AI service is busy. Nothing was saved. Try again in a minute.'");
rep("P.failed='Explanations need Claude, which is not available in this view.'","P.failed='Explanations need AI. Connect it in Settings.'");
rep("c==='not_granted'?'Explanations need your permission to use Claude on this page.':c==='rate_limited'||c==='quota_exceeded'?'Claude is at its limit for now.'","c==='not_granted'?'Your AI key was refused. Check it in Settings.':c==='no_credit'?'Your AI account has no credit left.':c==='offline'?'No connection.':c==='rate_limited'||c==='overloaded'?'The AI service is at its limit for now.'");
rep("Claude is writing the notes for this page…","The notes for this page are being written…");
rep("bnote('Reading a photo needs Claude, which is not available in this view.',true)","bnote('Reading a photo needs AI. Connect it in Settings.',true)");
rep("c==='no_images'?'This view cannot send photos to Claude. Type or paste the words instead.'","c==='no_images'?'This AI cannot read photos. Type or paste the words instead.'");
rep("c==='not_granted'?'Allow Claude for this page, then try the photo again.'","c==='not_granted'?'Your AI key was refused. Check it in Settings.':c==='no_credit'?'Your AI account has no credit left.':c==='offline'?'No connection. Try the photo again when you are online.'");
rep("  if(!sample){bnote('Adding words needs Claude, which is not available in this view.',true);return;}\n","");
rep("e&&e.code==='quota_exceeded'?'Stopped: the word list is full.'","e&&e.code==='quota_exceeded'?'Stopped: this phone is out of space.':e&&e.code==='not_granted'?'Stopped: your AI key was refused. The remaining words are still in the box.':e&&e.code==='no_credit'?'Stopped: your AI account has no credit left. The remaining words are still in the box.'");
rep("'The word list is full. Remove some words to save new ones.':'That change could not be saved. Check your connection and try again.'","'This device is out of space, so that was not saved.':'That change could not be saved. Try again.'");
rep("That change could not be saved. Check your connection and try again.',true);}\nfunction deleteWord","That change could not be saved. Try again.',true);}\nfunction deleteWord");
rep("Some words could not be removed. Check your connection and try again.","Some words could not be removed. Try again.");
rep("a change could not be saved. Check your connection and confirm again","a change could not be saved. Confirm again");
rep("The bookshelf did not load. Check your connection and try again.","The bookshelf did not load. Try again.");
// Drive: the app finds its own folder, so no folder id is kept here
js=js.replace(/backupFolder='[^']*'/,"backupFolder=''");
rep("m='Google Drive needs reconnecting. Reconnect it in claude.ai Settings, under Connectors, then back up again.'","m='Google Drive needs you to sign in again. <a href=\"#settings\">Open Settings</a>'");
rep("m='Google Drive is not connected for this page. Add it in claude.ai Settings, under Connectors, then back up again.'","m='Google Drive is not connected yet. <a href=\"#settings\">Connect it in Settings</a>, then back up again.'");
rep("m='The backup needs your approval. Press the button again and allow Google Drive when asked.'","m='The backup needs your approval. <a href=\"#settings\">Connect Google Drive in Settings</a>, then back up again.';\n    else if(c==='offline')m='No connection. Back up again when you are online.'");
// shell: settings and setup are views too
rep("return v==='review'||v==='words'?v:'lookup';}","return v==='review'||v==='words'||v==='settings'||v==='setup'?v:'lookup';}");
rep("['lookup','review','words'].forEach(function(n){$('v-'+n).hidden=n!==v;});","['lookup','review','words','settings','setup'].forEach(function(n){$('v-'+n).hidden=n!==v;});document.body.classList.toggle('in-setup',v==='setup');");
rep("  if(v==='lookup')paintResult();\n}","  if(v==='lookup')paintResult();\n  if((v==='settings'||v==='setup')&&window.Setup)Setup.paint();\n}");
rep("function(e){starting=false;if(e&&e.code==='not_granted')mic.hidden=true;}","function(e){starting=false;var c=e&&e.code;if(c==='cancelled')return;status(c==='not_granted'?'Word Ledger may not use the microphone. Allow it in this phone’s Settings, under Apps, Word Ledger, Permissions.':c==='offline'?'Speech needs a connection right now.':c==='no_speech'?'Nothing was heard. Tap the microphone and say the word.':'The microphone did not start. Try again.',true);}");
// start-up
const a=js.indexOf("route();paintCounts();\nvar cl=window.claude;"),b=js.lastIndexOf("})();");
if(a<0||b<a)throw new Error('start-up block');
js=js.slice(0,a)+`route();paintCounts();
/* ---------- the app around the page ---------- */
mcp=Drive.mcp;
tts={speak:function(t){return Host.call('ttsSpeak',{text:t});}};
Host.on('tts',function(s){setSpeaking(s.state==='speaking');});
/* Speech to text. stop() settles once the last words are in, so the page can look them up. */
function onSpeech(){
  var stopWait=null,state='idle';
  function idle(){if(stopWait){var f=stopWait;stopWait=null;f();}}
  dictation={start:function(){return Host.call('sttStart',{});},
    stop:function(){if(state!=='listening')return Promise.resolve();return new Promise(function(res){stopWait=res;setTimeout(idle,3000);Host.call('sttStop',{}).catch(idle);});}};
  $('mic').hidden=false;
  Host.on('stt',function(s){
    if(s.type==='partial'){$('q').value=s.text;return;}
    if(s.type==='state'){state=s.state;listening=state==='listening';$('mic').classList.toggle('on',listening);$('mic').setAttribute('aria-label',listening?'Finish and look up':'Say the word');$('mic').title=listening?'Finish and look up':'Tap, or hold while you say the word';if(!listening)idle();return;}
    if(s.type==='final'){$('q').value=clean(s.text).toLowerCase();if(!micHeard&&$('q').value){micHeard=true;lookup();}return;}
    if(s.type==='error'&&s.code==='no_speech'&&!$('q').value)status('Nothing was heard. Tap the microphone and say the word.',true);
    if(s.type==='error'&&s.code==='offline')status('Speech needs a connection right now.',true);});
}
function start(){
  Store.ready.then(function(){
    db=Store.db;
    db.doc('meta/backup').get().then(function(s){var v=s.exists&&s.data();if(v&&v.lastBackupAt)lastBackupAt=v.lastBackupAt;});
    db.doc('meta/passage').get().then(function(s){var v=s.exists&&s.data();if(v&&Array.isArray(v.sentences)&&Array.isArray(v.words)&&v.bk&&v.ready&&!lastPassage){lastPassage=v;if(view()==='review'&&!session&&!pas)paintReview();}});
    db.doc('meta/shelf').get().then(function(s){var v=s.exists&&s.data();if(v&&Array.isArray(v.seen))seenPages=v.seen.concat(seenPages);});
    db.collection('words').onSnapshot(function(snap){
      var m=new Map();snap.docs.forEach(function(x){var v=x.data();if(v&&v.word)m.set(x.id,Object.assign({},v,{tier:[1,2,3,4].indexOf(v.tier)>=0?v.tier:3}));});
      words=m;loaded=true;repaint();if(window.Setup)Setup.counts();
    });
  }).catch(function(e){console.error(e);loaded=true;status('This device’s storage could not be opened, so words will not be kept. Restart the app.',true);repaint();});
}
Host.on('resume',function(){if(loaded&&!session&&!pas&&!spreading)repaint();else paintCounts();});
Host.on('pause',function(){if(listening)Host.call('sttStop',{}).catch(function(){});});
/* A word or sentence sent from another app. */
Host.on('incoming',function(p){
  var t=String(p.text||'').replace(/\\s+/g,' ').trim();if(!t||view()==='setup')return;
  modalId=null;paintModal();if(view()!=='lookup')location.hash='#lookup';
  if(t.split(' ').length<=4&&t.length<=60){$('ctx').value='';$('q').value=t;lookup();}
  else{$('ctx').value=t.slice(0,600);$('q').value='';status('Type the word you want from that sentence.');$('q').focus();}
});
Host.onBack=function(){
  if(modalId){modalId=null;paintModal();return true;}
  if(view()==='setup')return Setup.back();
  if(view()==='review'&&pas){passageAct('pquit');return true;}
  if(view()==='review'&&session){session=null;lastSummary='';paintReview();return true;}
  if(view()==='words'&&selectMode){selectMode=false;selected.clear();confirmBatch=false;paintList();return true;}
  if(view()!=='lookup'){location.hash='#lookup';return true;}
  return false;
};
function liteIds(){var a=[];words.forEach(function(w,id){if(w.lite)a.push(id);});return a;}
window.WL={start:start,csv:buildCsv,esc:esc,day:day,onSpeech:onSpeech,
  setAI:function(on){sample=on?AI.ask:null;if(loaded)repaint();},
  liteCount:function(){return liteIds().length;},
  /* Writes out dictionary-only cards in full, one at a time. */
  fill:function(progress){var ids=liteIds(),n=ids.length,done=0;
    return (function next(){if(!ids.length||!sample)return Promise.resolve(done);progress(done,n);var id=ids.shift();if(!words.has(id))return next();return enrich(id).then(function(){done++;return next();});})();}
};
})();
`;
const left=js.split('\n').filter(l=>/claude\.ai|Claude/.test(l)&&!/^\s*(\/\/|\/\*|\s{2,}[A-Z])/.test(l));if(left.length)console.log('still mention Claude:\n'+left.map(x=>x.slice(0,200)).join('\n'));
body=body.replace('</nav>\n  </header>',`</nav>
    <a class="gear" href="#settings" data-nav="settings" aria-label="Settings" title="Settings"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/></svg></a>
  </header>`).replace('    <div id="list"></div>\n  </section>',`    <div id="list"></div>
  </section>

  <section id="v-settings" hidden></section>
  <section id="v-setup" hidden></section>`);
css=css.replace('/* Layout idea',`@font-face{font-family:"IBM Plex Sans";font-weight:400;src:url(fonts/ibm-plex-sans-latin-400-normal.woff2) format("woff2")}
@font-face{font-family:"IBM Plex Sans";font-weight:500;src:url(fonts/ibm-plex-sans-latin-500-normal.woff2) format("woff2")}
@font-face{font-family:"IBM Plex Sans";font-weight:600;src:url(fonts/ibm-plex-sans-latin-600-normal.woff2) format("woff2")}
@font-face{font-family:"Newsreader";font-weight:200 800;src:url(fonts/newsreader-latin.woff2) format("woff2")}
/* Layout idea`).replace('nav a{','header a.gear{flex:none;color:var(--muted);padding:6px 2px 6px 6px;line-height:0;border-radius:8px}\nheader a.gear[aria-current="page"]{color:var(--accent)}\n.in-setup header nav,.in-setup header .gear{display:none}\n.panel{display:flex;flex-direction:column;gap:12px}\n.panel .ctx{font-size:16px}\n.panel .seg{grid-template-columns:repeat(3,1fr)}\n.panel .ok{color:var(--ink);font-weight:500;margin:0;font-size:16px}\n.panel select{font-size:15px;padding:9px 10px;width:100%}\n.filebtn{position:relative;overflow:hidden;display:block;text-align:center;font-size:15px;font-weight:500;border-radius:8px;border:1.5px solid var(--ink);background:var(--surface);padding:12px 14px;cursor:pointer}\n.filebtn input{position:absolute;inset:0;opacity:0;width:100%;height:100%;cursor:pointer}\n.filebtn:focus-within{outline:2px solid var(--accent);outline-offset:2px}\nnav a{');
fs.writeFileSync(out+'/style.css',css);fs.writeFileSync(out+'/core.js',js.replace(/^\(function/,'/* The Word Ledger itself: lookup, review, reading, word list. Reaches the outside only through Store, AI, Drive and Host. */\n(function'));
fs.writeFileSync(out+'/index.html',`<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Word Ledger</title>
<link href="style.css" rel="stylesheet">
</head>
<body>
${body}
<script src="host.js"></script>
<script src="store.js"></script>
<script src="ai.js"></script>
<script src="drive.js"></script>
<script src="core.js"></script>
<script src="setup.js"></script>
</body>
</html>
`);
