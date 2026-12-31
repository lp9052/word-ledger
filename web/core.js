/* The Word Ledger itself: lookup, review, reading, word list. Reaches the outside only through Store, AI, Drive and Host. */
(function(){
'use strict';
var DAY=86400000;
var TIERS={
  1:{name:'Use',desc:'You should be saying and writing these. Reviewed by recall, spelling and your own sentence.',steps:[1,3,7,14,30,60,120]},
  2:{name:'Know',desc:'Understand instantly, use when it fits. Reviewed by recall and spelling.',steps:[1,4,10,25,60,150]},
  3:{name:'Recognize',desc:'Enough to understand it when it shows up. Reviewed by multiple choice.',steps:[3,14,45,120]},
  4:{name:'Archive',desc:'Kept for reference. Never reviewed.',steps:[]}
};
var words=new Map(), db=null, sample=null, tts=null, dictation=null, mcp=null;
var micHeard=false; // true once the current dictation has been turned into a lookup, so it is not looked up twice
var currentId=null, listening=false, loaded=false, loadTimer=null, lastBackupAt=null;
var session=null; // the quiz in progress, built by startSession(); null on the Review start screen
var lastSummary='';
var selectMode=false, selected=new Set(), confirmBatch=false, working=false;

function $(id){return document.getElementById(id);}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c];});}
function slug(s){var t=String(s).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-+|-+$/g,'');return t.slice(0,80);}
function day(ms){return new Date(ms).toLocaleDateString(undefined,{month:'short',day:'numeric',year:'numeric'});}
function iso(ms){if(!ms)return '';var d=new Date(ms);return d.getFullYear()+'-'+('0'+(d.getMonth()+1)).slice(-2)+'-'+('0'+d.getDate()).slice(-2);}
function pips(t){var h='<span class="pips" aria-hidden="true">';for(var i=4;i>=1;i--){h+='<i class="'+(i>=t?'f':'')+'"></i>';}return h+'</span>';}
function status(msg,warn){var el=$('status');el.textContent=msg||'';el.className='note'+(warn?' warn':'');}
function wstatus(html,warn){var el=$('wstatus');el.innerHTML=html||'';el.className='note'+(warn?' warn':'');}
function formsOf(w){return Array.isArray(w.forms)&&w.forms.length?w.forms:[{form:w.word,pos:w.pos||''}];}
function formsLine(w){return formsOf(w).map(function(f){return '<span><b style="font-weight:500;color:var(--ink)">'+esc(f.form)+'</b> '+esc(f.pos)+'</span>';}).join('');}

/* ---------- scheduling ---------- */
function firstDue(tier,now){var s=TIERS[tier].steps;return s.length?now+s[0]*DAY:null;}
function isDue(w,now){return w.tier<4&&typeof w.due==='number'&&w.due<=now;}
function byPriority(x,y){var A=words.get(x),B=words.get(y);return (A.tier-B.tier)||((A.due||0)-(B.due||0));}
function dayEnd(){var d=new Date();d.setHours(24,0,0,0);return d.getTime()-1;}
/* A word is due on its due DAY, from the start of that day, so the button, the tab count and the timeline agree. */
function dueList(){var now=dayEnd(),a=[];words.forEach(function(w,id){if(isDue(w,now))a.push(id);});return mixTiers(a);}
/* Every level gets its share of each session, in proportion to how many of its words are due. Inside a level,
   the words fading fastest come first. */
function mixTiers(ids){
  var now=Date.now(),by={},key={},rate={};
  ids.forEach(function(id){var w=words.get(id);rate[id]=lossRate(w,now);(by[w.tier]=by[w.tier]||[]).push(id);});
  Object.keys(by).forEach(function(t){by[t].sort(function(x,y){return (rate[y]-rate[x])||(words.get(x).due-words.get(y).due);}).forEach(function(id,i){key[id]=(i+.5)/by[t].length;});});
  return ids.sort(function(x,y){return (key[x]-key[y])||(words.get(x).tier-words.get(y).tier);});}
function todayList(){var d=new Date();d.setHours(0,0,0,0);var t=d.getTime(),a=[];words.forEach(function(w,id){if(w.tier<4&&(w.lastLookupAt||w.createdAt||0)>=t)a.push(id);});return a.sort(byPriority);}
function aheadList(){var a=[];words.forEach(function(w,id){if(w.tier<4&&w.due)a.push(id);});return a.sort(function(x,y){return words.get(x).due-words.get(y).due;});}

/* Mastered is about time, not a number of right answers. Cepeda et al. (2008, Psychological Science 19:1095) taught
   1,350 people facts, reviewed them after gaps of 0 to 105 days and tested them up to 350 days later. For
   remembering a year on, the best-placed review came 21 days after the last one. So a word is mastered once it has
   been recalled after at least 21 real days without seeing it, and stops being mastered when it is missed.
   `held` is the longest such gap in days. Words reviewed before `held` existed are credited with the gap their
   last completed step was scheduled on. */
var YEAR_GAP=21;
function provenGap(w){if(typeof w.held==='number')return w.held;var st=TIERS[w.tier].steps,s=Math.min(w.step||0,st.length-1);return w.reviews&&s>0?st[s-1]:0;}
function lastSeen(w){return Math.max(w.lastReviewAt||0,w.lastLookupAt||0,w.createdAt||0,w.seenAt||0);}
/* Picking from choices proves recognizing, which is all a Recognize word needs. Use and Know words need real recall. */
function heldAfter(w,now,choice){var was=provenGap(w);return choice&&w.tier<=2?was:Math.max(was,Math.floor((now-lastSeen(w))/DAY));}
function mastery(w){if(w.tier>=4)return ['Reference','n'];if(!w.reviews)return ['New','n'];return provenGap(w)>=YEAR_GAP?['Mastered','m']:['Learning',''];}
function stateChip(w){var m=mastery(w);return '<span class="state '+m[1]+'">'+m[0]+'</span>';}

/* ---------- storage ---------- */
function ref(id){return db.collection('words').doc(id);}
/* The store wants one write at a time per document, so writes to the same word are queued. */
var writeQ={};
function queued(id,op){if(!db)return Promise.resolve();var p=(writeQ[id]||Promise.resolve()).then(op);writeQ[id]=p.catch(function(){});return p;}
function saveNew(id,doc){words.set(id,doc);paintCounts();return queued(id,function(){return ref(id).set(doc);});}
function patch(id,p){var w=words.get(id);if(!w)return Promise.resolve();words.set(id,Object.assign({},w,p));paintCounts();return queued(id,function(){return ref(id).update(p);});}
function remove(id){words.delete(id);selected.delete(id);paintCounts();return queued(id,function(){return ref(id).delete();});}
function fail(e){status(e&&e.code==='quota_exceeded'?'This device is out of space, so that was not saved.':'That change could not be saved. Try again.',true);}
function findId(q){var s=slug(q);if(!s)return null;if(words.has(s))return s;var hit=null;
  words.forEach(function(w,id){if(!hit&&formsOf(w).some(function(f){return slug(f.form)===s;}))hit=id;});return hit;}

/* ---------- dictionary (ECDICT, bundled with the page) ---------- */
var shards={},pending=null;
function dh(w){var x=0;for(var i=0;i<w.length;i++)x=(x*31+w.charCodeAt(i))%1000003;return x%240;}
function shard(n){if(!shards[n])shards[n]=fetch('dict/d'+('00'+n).slice(-3)+'.json').then(function(r){if(!r.ok)throw new Error('dict');return r.json();}).catch(function(){shards[n]=null;return null;});return shards[n];}
function dictGet(q){var k=String(q||'').toLowerCase().trim();if(!/^[a-z][a-z' -]*$/.test(k))return Promise.resolve(null);
  return shard(dh(k)).then(function(d){if(!d||!Object.prototype.hasOwnProperty.call(d,k))return null;var e=d[k];
    return {word:e[0],phonetic:e[1],def:e[2],zh:e[3],collins:e[4],oxford:e[5],tag:e[6],bnc:e[7],frq:e[8],exchange:e[9]};});}
function lemmaOf(e){var m=e&&/(?:^|\/)0:([^\/]+)/.exec(e.exchange||'');return m&&m[1].toLowerCase()!==e.word.toLowerCase()?m[1]:null;}
function dictLookup(q){return dictGet(q).then(function(e){var l=lemmaOf(e);if(!l)return {hit:e,base:null};return dictGet(l).then(function(b){return {hit:e,base:b};});});}
function slim(e){return e?{word:e.word,phonetic:e.phonetic,def:e.def,zh:e.zh,collins:e.collins,oxford:e.oxford,tag:e.tag,bnc:e.bnc,frq:e.frq}:null;}
function posFix(l){return l.replace(/^[sa]\. /,'adj. ').replace(/^r\. /,'adv. ');}
function dictBlock(d,basis){
  if(d===undefined)return '';
  if(!d)return '<p class="note warn">Not found in the dictionary. This entry is the AI’s alone, so treat it with more caution.</p>';
  var rank=d.bnc||d.frq,tags=[];
  if(d.oxford)tags.push('Oxford 3000');if(d.collins)tags.push('Collins '+d.collins+'/5');
  String(d.tag||'').split(' ').forEach(function(t){var m={cet4:'CET-4',cet6:'CET-6',ky:'考研',toefl:'TOEFL',ielts:'IELTS',gre:'GRE'}[t];if(m)tags.push(m);});
  var nb=norm(basis);function lines(x){var a=String(x||'').split('\n').map(function(l){return l.trim();}).filter(Boolean);
    if(nb)a.sort(function(p,q){return (norm(q).indexOf(nb)>=0||nb.indexOf(norm(q))>=0?1:0)-(norm(p).indexOf(nb)>=0||nb.indexOf(norm(p))>=0?1:0);});
    return a.slice(0,4).map(posFix).join(' · ');}
  var en=lines(d.def),zh=lines(d.zh);
  return '<div class="dict"><h3>Dictionary · ECDICT · '+(rank?'rank '+rank.toLocaleString():'unranked')+(tags.length?' · '+esc(tags.join(' · ')):'')+'</h3>'+
    (en?'<p class="clamp2">'+esc(en)+'</p>':'')+(zh?'<p class="clamp2" lang="zh-Hans">'+esc(zh)+'</p>':'')+'</div>';
}

/* ---------- lookup ---------- */
function clean(s){return String(s||'').trim().replace(/^(please\s+)?look\s*up\s+(the\s+word\s+)?/i,'').replace(/^["'“‘]+|["'”’.?!,;:]+$/g,'').trim();}
function parseJson(t){
  t=String(t==null?'':t);var a=t.indexOf('{');if(a<0)throw {code:'bad_reply',message:'the reply had no JSON in it'};
  // Take the first complete {...} object, skipping braces inside strings.
  var depth=0,inStr=false,esc2=false,end=-1;
  for(var i=a;i<t.length;i++){var ch=t.charAt(i);
    if(inStr){if(esc2)esc2=false;else if(ch==='\\')esc2=true;else if(ch==='"')inStr=false;continue;}
    if(ch==='"')inStr=true;else if(ch==='{')depth++;else if(ch==='}'){depth--;if(depth===0){end=i;break;}}}
  var body=end>0?t.slice(a,end+1):t.slice(a);
  try{return JSON.parse(body);}catch(e){throw {code:'bad_reply',message:'the reply was not valid JSON'};}
}
function buildPrompt(q,ctx,dd){return 'You are the engine of a personal vocabulary tool. The reader is an educated adult who reads serious English fiction and nonfiction. Their first language is Chinese.\n\n'+
'Word or phrase they looked up: '+JSON.stringify(q)+'\nSentence where they met it (may be empty): '+JSON.stringify(ctx||'')+'\n\n'+
'Dictionary data from ECDICT, an open English-Chinese dictionary (null means the word is not in it):\nlooked-up form: '+JSON.stringify(slim(dd&&dd.hit))+'\nbase form, if the looked-up form is an inflection: '+JSON.stringify(slim(dd&&dd.base))+'\n'+
'In that data, "def" is English senses and "zh" is Chinese senses, one per line. "bnc" and "frq" are frequency ranks (1 = most common; 0 = unranked, so rare). "collins" is 1-5 stars (5 = most common). "tag" lists exam word lists.\n'+
'RULES: the dictionary data is the authority. First choose ONE dictionary sense: the one that fits the reader\'s sentence, otherwise the most common one. Copy that dictionary line exactly, character for character, into "basis". Then write "definition", "zh" and "zhDef" as plain restatements of that sense only: add nothing the dictionary does not support and never contradict it. Only when the dictionary data is null may you rely on your own knowledge, and then "basis" is "".\n\n'+
'Reply with ONLY a JSON object, no other text:\n{"valid":boolean,"word":string,"forms":[{"form":string,"pos":string}],"ipa":string,"definition":string,"zh":string,"zhDef":string,"example":string,"exampleZh":string,"field":string,"tier":1|2|3|4,"tierReason":string,"basis":string}\n\n'+
'- valid: false if this is not an English word or established phrase (then other fields may be empty).\n'+
'- word: the HEADWORD of the word family, lowercase, spelling corrected. Use the base member that the other forms derive from: "lugubriously" -> "lugubrious", "abated" -> "abate", "obfuscation" -> "obfuscate". Inflections and derived noun/verb/adjective/adverb forms that share one core meaning belong to ONE entry. Do not merge words whose meanings have drifted apart.\n'+
'- forms: the members of that family a reader will actually meet, headword first, at most 5, each with its part of speech abbreviated (n., v., adj., adv.). Always include the form they looked up.\n'+
'- ipa: pronunciation of the headword in IPA between slashes.\n'+
'- definition: ONE plain English sentence under 25 words. If a sentence was given, define the sense used there, even when it is a rarer sense or a different part of speech than the usual one; otherwise the most common sense. When a sentence was given, "example", "field", "tier" and "tierReason" must also follow that sense, and forms[0] must be the headword in the part of speech used there. It must be the meaning of the HEADWORD in the part of speech of forms[0], never of another form: for "curtly" the headword is "curt", so define the adjective ("Rudely short in speech"), not the adverb ("In a brief, abrupt manner"). A verb\'s definition starts with "To". When a participle has its own dictionary sense as an adjective ("stifling"), either make it the headword or define the verb. The definition must NOT contain the headword or any of its forms: describe the meaning without naming the word (write "Someone you trust with your secrets", not "A confidant is someone...").\n'+
'- zh: the closest Simplified Chinese equivalents of the headword, at most 3, separated by "；", in the same part of speech as forms[0] (…的 for an adjective, never …地).\n'+
'- zhDef: ONE sentence in Simplified Chinese explaining the meaning and how it differs from a near synonym or when it is used. Never mention the reader\'s spelling, a misspelling, or this dictionary, in this or any other field.\n'+
'- example: ONE new sentence of 12 to 25 words in natural modern English that uses the headword (or an inflection of it, such as a plural or past tense, included in forms) in exactly the sense of "definition". Make the situation concrete and realistic, and let the rest of the sentence make the meaning inferable (never a bare "He is very X"). Use a collocation the word typically appears in, avoid other rare words, and do not reuse the reader\'s sentence.\n- exampleZh: a faithful Simplified Chinese translation of that sentence.\n'+
'- field: "general" for everyday vocabulary, "literary" for words met mainly in literature, otherwise one lowercase subject word such as finance, law, medicine, computing, statistics, philosophy.\n'+
'- tier, by what the reader should do with the word: 1 = Use: common in educated speech, news and workplace writing; they should be saying and writing it. 2 = Know: educated-adult vocabulary found regularly in quality journalism and nonfiction; they should understand it instantly and use it when it fits. 3 = Recognize: uncommon, formal, literary or specialist; it is enough to understand it when met. 4 = Archive: archaic, obsolete, dialect or so niche they are unlikely to meet it again.\n'+
'  Judge the headword, not the form looked up. Rough guide from the frequency rank: under 9000 = tier 1; 9000 to 25000 = tier 2; above 25000 or unranked but still in modern use = tier 3; archaic or obsolete = tier 4. Adjust with judgment.\n'+
'- tierReason: under 15 words of English, addressed to the reader as "you".';}
var rootsP=null;
function rootsFor(list){
  if(!rootsP)rootsP=fetch('dict/roots.json').then(function(r){if(!r.ok)throw new Error('roots');return r.json();}).catch(function(){rootsP=null;return null;});
  return Promise.resolve(rootsP).then(function(R){var seen={},out=[];if(!R)return out;
    list.forEach(function(w){w=String(w||'').toLowerCase();(Object.prototype.hasOwnProperty.call(R.idx,w)?R.idx[w]:[]).forEach(function(k){
      if(seen[k]||!R.roots[k])return;seen[k]=1;var r=R.roots[k];out.push({part:k,meaning:r.m,kind:r.c,origin:r.o,examples:r.e.slice(0,14)});});});
    return out;});
}
/* Words the root list places under a root they do not come from. */
var NOT_ROOT={portiere:1,erudite:1,rickety:1,stalactite:1,tragedian:1,epilepsy:1};
function buildParts(roots,e){
  if(!roots.length||NOT_ROOT[e.word.toLowerCase()])return Promise.resolve({parts:'',related:[]});
  function kindRank(k){return /prefix/i.test(k)?0:/suffix/i.test(k)?2:1;}
  function short(m){m=String(m||'').split(/[.;\r\n]/)[0].trim();return m.length>48?m.slice(0,46).trim()+'…':m;}
  var sorted=roots.slice().sort(function(a,b){return kindRank(a.kind)-kindRank(b.kind);});
  var parts=sorted.map(function(r){return r.part+' ('+short(r.meaning)+(r.origin?', '+r.origin:'')+')';}).join(' + ');
  var mine={};e.forms.forEach(function(f){mine[f.form.toLowerCase()]=1;});mine[e.word.toLowerCase()]=1;
  var main=sorted.filter(function(r){return kindRank(r.kind)===1;}); // a shared prefix or ending is not a family
  var seen={},cand=[];main.forEach(function(r){r.examples.forEach(function(w){if(!mine[w]&&!seen[w]&&cand.length<24){seen[w]=1;cand.push(w);}});});
  return Promise.all(cand.map(function(w){return dictGet(w).then(function(v){return v;},function(){return null;});})).then(function(ds){
    var found=ds.filter(Boolean).map(function(d){return {word:d.word.toLowerCase(),rank:d.bnc||d.frq||9e9};});
    found.sort(function(a,b){return a.rank-b.rank;});
    return {parts:parts,related:found.slice(0,5).map(function(x){return {word:x.word};})};});
}
function rootsBlock(w,plain){
  var rel=Array.isArray(w.related)?w.related:[];if(w.partsSrc!=='list'||(!w.parts&&!rel.length))return '';
  var h='<div class="roots"><h3>Word parts</h3>'+(w.parts?'<p>'+esc(w.parts)+'</p>':'');
  if(rel.length)h+='<p class="rel">Related: '+rel.map(function(x){
    return (plain?'<b>'+esc(x.word)+'</b>':'<button class="link" data-act="rel" data-w="'+esc(x.word)+'">'+esc(x.word)+'</button>');}).join(' · ')+'</p>';
  return h+'</div>';
}
function norm(x){return String(x||'').toLowerCase().replace(/\s+/g,' ').trim();}
function senseFault(o,dd){var full=[dd.base,dd.hit].map(function(e){return e?norm(e.def+' '+e.zh):'';}).join(' ').trim(),b=norm(o.basis);return !!full&&(b.length<4||full.indexOf(b)<0);}
/* The definition and Chinese gloss must fit the part of speech at the top of the card. */
function posFault(o){var f=Array.isArray(o.forms)&&o.forms[0]||{},ps=String(f.pos||'').toLowerCase(),d=String(o.definition||'').trim(),z=String(o.zh||'').split('；')[0].trim();
  if(/^v/.test(ps))return !/^to\b/i.test(d)||/的$/.test(z);
  if(/^adj/.test(ps))return /地$/.test(z)||/^in an? [^,;]*\b(?:way|manner)\b/i.test(d)||/^(?:to|the (?:state|quality|act)) /i.test(d);
  if(/^n/.test(ps))return /^(?:to|having|being|describing|causing) /i.test(d)||/的$/.test(z)&&!/目的$/.test(z);
  return false;}
function problems(o,dd){
  var p=[];
  if(posFault(o))p.push('"definition" and "zh" must give the meaning of the headword in the part of speech of forms[0]: a verb starts with "To", an adjective is described as an adjective, a noun names a thing.');
  if(/misspell|拼写|你查的/i.test([o.definition,o.zhDef,o.tierReason].join(' ')))p.push('Do not mention spelling or misspelling in any field.');
  if(senseFault(o,dd))p.push('"basis" must be one line copied exactly, character for character, from the dictionary data, and "definition" must restate that sense only.');
  var ex=norm(o.example),stems=(Array.isArray(o.forms)?o.forms.map(function(f){return f&&f.form;}):[]).concat([o.word]).filter(Boolean).map(function(f){f=norm(f);return f.length>5?f.slice(0,f.length-2):f;});
  if(!ex||!stems.some(function(s){return ex.indexOf(s)>=0;}))p.push('"example" must contain the headword or one of the listed forms.');
  var n=ex?ex.split(' ').length:0;if(n&&(n<9||n>30))p.push('"example" must be 12 to 25 words long.');
  return p;}
function ask(q,ctx,dd,fix){
  var opts={modelTier:'default'},timer=null;
  try{var ac=new AbortController();opts.signal=ac.signal;timer=setTimeout(function(){ac.abort();},45000);}catch(_){}
  var text=buildPrompt(q,ctx,dd)+(fix?'\n\nYour previous answer was rejected for these reasons. Answer again with the same JSON shape and fix them:\n- '+fix.join('\n- '):'');
  return sample(text,opts).then(function(r){clearTimeout(timer);return r;},function(e){clearTimeout(timer);throw e;});}
/* Without AI, a card is made from the dictionary alone and marked `lite`, so it can be written out in full later. */
function dictEntry(q){return dictLookup(q).then(function(dd){
  var e=dd.base||dd.hit;if(!e)return null;
  var RE=/^(?:(n|v)\.?|(vt|vi|a|s|r|adj|adv|prep|conj|pron|int|interj|num|aux|art|abbr)\.)\s+/;
  var P={v:'v.',vt:'v.',vi:'v.',n:'n.',a:'adj.',s:'adj.',adj:'adj.',r:'adv.',adv:'adv.'};
  function lines(x){return String(x||'').split('\n').map(function(l){l=l.trim();var m=RE.exec(l),k=m&&(m[1]||m[2]);return {raw:l,pos:k?P[k]||k+'.':'',t:m?l.slice(m[0].length).trim():l};}).filter(function(l){return l.t;});}
  var zh=lines(e.zh).filter(function(l){return !/^\[/.test(l.raw);}),en=lines(e.def),z=zh[0]||lines(e.zh)[0],d=en.filter(function(l){return z&&l.pos===z.pos;})[0]||en[0];
  if(!z&&!d)return null;
  if(d&&z&&d.pos!==z.pos)z=zh.filter(function(l){return l.pos===d.pos;})[0]||z;
  var pos=(d||z).pos,def=d?d.t:z.t;if(d&&pos==='v.'&&!/^to /i.test(def))def='To '+def;def=def.charAt(0).toUpperCase()+def.slice(1);
  var rank=e.bnc||e.frq,forms=[{form:e.word,pos:pos}];if(dd.base&&dd.hit)forms.push({form:dd.hit.word,pos:pos});
  var o={word:e.word,forms:forms,pos:pos,ipa:e.phonetic?'/'+e.phonetic+'/':'',definition:def,zh:d&&z?z.t.split(/[,，;；]\s*/).slice(0,3).join('；'):'',zhDef:'',example:'',exampleZh:'',field:'general',
    dict:slim(e),model:'',basis:(d||z).raw,grounded:null,parts:'',related:[],partsSrc:'list',lite:true,tier:!rank||rank>25000?3:rank<9000?1:2,tierReason:'Placed by how common the word is.'};
  return rootsFor([q,e.word]).then(function(rs){return buildParts(rs,o);}).then(function(p){o.parts=p.parts;o.related=p.related;return o;});});}
function fetchEntry(q,ctx,show){if(!sample)return dictEntry(q);return dictLookup(q).then(function(dd){
  return rootsFor([q,dd.hit&&dd.hit.word,dd.base&&dd.base.word]).then(function(rs){dd.roots=rs;return dd;});
 }).then(function(dd){
  if(show&&(dd.base||dd.hit)){pending=dd.base||dd.hit;paintResult();}
  return ask(q,ctx,dd).then(function(r){
    var o;try{o=parseJson(r.text);}catch(pe){
      return ask(q,ctx,dd,['Reply with ONE valid JSON object only, with no text before or after it, and escape any double quotes inside strings.']).then(function(r2){
        var o2=parseJson(r2.text);if(!o2.valid||!o2.word||!o2.definition)return {r:r2,dd:dd,o:null};return {r:r2,dd:dd,o:o2,ok:!senseFault(o2,dd)};});}
    if(!o.valid||!o.word||!o.definition)return {r:r,dd:dd,o:null};
    var pr=problems(o,dd);if(!pr.length)return {r:r,dd:dd,o:o,ok:true};
    return ask(q,ctx,dd,pr).then(function(r2){var o2=null;try{o2=parseJson(r2.text);}catch(_){}
      if(o2&&o2.valid&&o2.word&&o2.definition)return {r:r2,dd:dd,o:o2,ok:!senseFault(o2,dd)};
      return {r:r,dd:dd,o:o,ok:!senseFault(o,dd)};},function(){return {r:r,dd:dd,o:o,ok:!senseFault(o,dd)};});
  });
 }).then(function(x){var r=x.r,dd=x.dd,o=x.o;if(!o)return null;o.grounded=!!x.ok;
  var hw=String(o.word).toLowerCase(),known=[dd.base,dd.hit].filter(function(e){return e&&e.word.toLowerCase()===hw;})[0];
  return (known?Promise.resolve(known):dictGet(hw)).then(function(de){var e=finish(o,de,r);
    return (dd.roots&&dd.roots.length?Promise.resolve(dd.roots):rootsFor([hw])).then(function(rs){return buildParts(rs,e);}).then(function(pr){e.parts=pr.parts;e.related=pr.related;e.partsSrc='list';return e;});});});}
function finish(o,de,r){
  var forms=(Array.isArray(o.forms)?o.forms:[]).filter(function(f){return f&&f.form;}).slice(0,5).map(function(f){return {form:String(f.form),pos:String(f.pos||'')};});
  if(!forms.length)forms=[{form:String(o.word),pos:''}];
  return {word:String(o.word),forms:forms,pos:forms[0].pos,ipa:String(o.ipa||''),definition:String(o.definition),zh:String(o.zh||''),zhDef:String(o.zhDef||''),
    example:String(o.example||''),exampleZh:String(o.exampleZh||''),tier:[1,2,3,4].indexOf(Number(o.tier))>=0?Number(o.tier):3,tierReason:String(o.tierReason||''),field:String(o.field||'general').toLowerCase().slice(0,24),
    dict:slim(de),model:String((r&&r.modelApplied)||''),basis:String(o.basis||''),grounded:!!o.grounded,parts:'',related:[]};}
function content(e){return {word:e.word,forms:e.forms,pos:e.pos,ipa:e.ipa,definition:e.definition,zh:e.zh,zhDef:e.zhDef,example:e.example,exampleZh:e.exampleZh,field:e.field,dict:e.dict,model:e.model,basis:e.basis,grounded:e.grounded,parts:e.parts,related:e.related,partsSrc:e.partsSrc,lite:!!e.lite};}

/* Fold any separately saved members of the same family into entry `id`. */
function absorb(id,extraIds){
  var w=words.get(id);if(!w)return;var ids=new Set(extraIds||[]);
  formsOf(w).forEach(function(f){var s=slug(f.form);if(s!==id&&words.has(s))ids.add(s);});ids.delete(id);
  if(!ids.size)return;var p={lookups:w.lookups||1,createdAt:w.createdAt,context:w.context||''};
  ids.forEach(function(o){var x=words.get(o);if(!x)return;p.lookups+=(x.lookups||1);if(x.createdAt&&x.createdAt<p.createdAt)p.createdAt=x.createdAt;if(!p.context&&x.context)p.context=x.context;remove(o).catch(fail);});
  patch(id,p).catch(fail);
}
function bump(id){var w=words.get(id),now=Date.now();
  var p={lookups:(w.lookups||1)+1,lastLookupAt:now,step:0,held:0};if(w.tier<4)p.due=firstDue(w.tier,now);
  var ctx=$('ctx').value.trim();if(ctx&&!w.context)p.context=ctx;
  patch(id,p).catch(fail);
  status('Looked up '+p.lookups+' times. Back at the front of your review queue.');}

var looking=false;
function lookup(){
  var q=clean($('q').value),ctx=$('ctx').value.trim();if(!q||looking)return;
  var hit=findId(q);
  if(hit&&ctx&&sample&&norm(ctx)!==norm(words.get(hit).context)){redefine(hit,q,ctx);return;}
  if(hit){currentId=hit;bump(hit);paintResult();if((!words.get(hit).zh||words.get(hit).dict===undefined||words.get(hit).parts===undefined||words.get(hit).lite)&&sample)enrich(hit).then(paintResult,function(){});done();return;}
  looking=true;$('go').disabled=true;status('Looking up “'+q+'”…');currentId=null;pending=null;paintResult();
  fetchEntry(q,ctx,true).then(function(e){pending=null;
    if(!e){status(sample?'“'+q+'” does not look like an English word. Check the spelling and try again.':'“'+q+'” is not in the dictionary. Check the spelling, or connect AI in Settings to look it up.',true);return;}
    var id=slug(e.word);if(!id){status('That word could not be saved. Try typing it differently.',true);return;}
    var now=Date.now();
    if(words.has(id)&&words.get(id).context&&!ctx)bump(id); // keep the meaning he saved from a sentence
    else if(words.has(id)){patch(id,Object.assign(content(e),ctx?{context:ctx,tier:e.tier,tierReason:e.tierReason}:{})).catch(fail);bump(id);}
    else{
      var doc=newDoc(e,ctx,now);
      status(db?(e.lite?'Saved from the dictionary. Connect AI in Settings for a fuller card.':'Saved.'):'Shown, but not saved: this device’s storage is not available.',!db);
      saveNew(id,doc).catch(fail);
    }
    absorb(id);currentId=id;paintResult();done();
  }).catch(lookupError).then(function(){looking=false;pending=null;$('go').disabled=false;if(!currentId)paintResult();});
}
/* A saved word met again in a new sentence: define it again for the sense used there. */
function redefine(id,q,ctx){
  looking=true;$('go').disabled=true;status('Looking up “'+q+'” in your sentence…');currentId=id;pending=null;paintResult();
  fetchEntry(q,ctx,false).then(function(e){
    var w=words.get(id),now=Date.now();if(!w)return;
    var p={lookups:(w.lookups||1)+1,lastLookupAt:now,step:0,held:0,context:ctx};
    if(e){Object.assign(p,content(e),{tier:e.tier,tierReason:e.tierReason});}
    var t=e?e.tier:w.tier;if(t<4)p.due=firstDue(t,now);else p.due=null;
    patch(id,p).catch(fail);currentId=id;paintResult();done();
    status(e?'Defined for this sentence. Looked up '+p.lookups+' times.':'Kept the saved meaning; the new lookup failed.',!e);
  }).catch(lookupError).then(function(){looking=false;pending=null;$('go').disabled=false;paintResult();});
}
function lookupError(e){var c=e&&e.code;
  status(c==='rate_limited'?'Too many lookups in a row. Wait a minute and try again.':c==='not_granted'?'Your AI key was refused. Check it in Settings.':c==='no_credit'?'Your AI account has no credit left. Add some on the service’s website, or disconnect AI in Settings to use the dictionary alone.':c==='offline'?'No connection. Nothing was saved. Try again when you are online.':c==='overloaded'?'The AI service is busy. Nothing was saved. Try again in a minute.':c==='cancelled'?'The lookup took longer than 45 seconds and was stopped. Nothing was saved. Try again.':'The lookup failed and nothing was saved. Try again. Reason: '+String(c||'error')+(e&&e.message?' · '+String(e.message).slice(0,140):''),true);
  try{console.error('lookup failed',e);}catch(_){}}
function done(){$('q').value='';$('ctx').value='';
  // On a phone, leave the word box so the keyboard closes and the page stops moving before the next tap.
  try{if(window.matchMedia('(max-width:600px)').matches){$('q').blur();$('ctx').blur();}}catch(_){}}

/* Re-fetch an entry saved by an older version of the app to fill in fields it lacks; keeps its tier and schedule. */
function enrich(id){var w=words.get(id);if(!w||!sample)return Promise.resolve();
  return fetchEntry(w.word,w.context||'').then(function(e){
    if(!e||!words.has(id))return;var nid=slug(e.word),old=words.get(id),c=content(e);if(old.lite&&old.tierReason&&!e.lite){c.tier=e.tier;c.tierReason=e.tierReason;if(old.tier!==e.tier&&!old.reviews)c.due=firstDue(e.tier,Date.now());}
    if(nid===id||!nid){patch(id,c).catch(fail);absorb(id);return;}
    if(words.has(nid)){patch(nid,content(e)).catch(fail);absorb(nid,[id]);}
    else{var cur=words.get(id);saveNew(nid,Object.assign({},cur,c)).catch(fail);remove(id).catch(fail);absorb(nid);}
    if(currentId===id)currentId=nid;
  });}
function entryBody(w,lite){
  return '<p class="def">'+esc(w.definition)+'</p>'+
    (w.zh?'<p class="zh" lang="zh-Hans">'+esc(w.zh)+'</p>':'')+(w.zhDef?'<p class="zhd" lang="zh-Hans">'+esc(w.zhDef)+'</p>':'')+rootsBlock(w,lite)+
    (w.example?'<div class="pair"><p class="ex">'+esc(w.example)+'</p>'+(w.exampleZh?'<p class="exz" lang="zh-Hans">'+esc(w.exampleZh)+'</p>':'')+'</div>':'')+(lite?'':dictBlock(w.dict,w.basis));
}
function fieldTag(w){return w.field&&w.field!=='general'?'<span class="state">'+esc(w.field)+'</span>':'';}
function paintResult(){
  var el=$('result'),w=currentId&&words.get(currentId);
  $('v-lookup').classList.toggle('has-result',!!(w||pending));
  if(!w&&pending){
    var pl=function(x){return String(x||'').split('\n').map(function(l){return posFix(l.trim());}).filter(Boolean);},pe=pl(pending.def)[0]||'',pz=pl(pending.zh)[0]||'';
    var ph='<div class="card"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><p class="word">'+esc(pending.word)+'</p></div>'+
      '<div class="meta"><span>'+(pending.phonetic?'/'+esc(pending.phonetic)+'/':'')+'</span></div>'+
      (pe?'<p class="def">'+esc(pe)+'</p>':'')+(pz?'<p class="zh" lang="zh-Hans">'+esc(pz)+'</p>':'')+dictBlock(pending)+'<div class="seg" role="group" aria-label="Tier">';
    for(var pt=1;pt<=4;pt++)ph+='<button disabled>'+esc(TIERS[pt].name)+'</button>';
    el.innerHTML=ph+'</div><div class="foot"><span>Writing the plain-English summary and choosing a tier…</span></div></div>';return;}
  if(!w){el.innerHTML=loaded&&!words.size?'<p class="note">Every word you look up is saved, sorted into one of four tiers, and brought back for review on a widening schedule.</p>':'';return;}
  el.innerHTML=cardHtml(currentId,w,false);
}
function cardHtml(id,w,close){
  var h='<div class="card"><div class="row" style="justify-content:space-between;flex-wrap:nowrap"><p class="word">'+esc(w.word)+'</p><span class="row" style="flex-wrap:nowrap">'+(tts?'<button class="quiet small icon'+(speaking?' on':'')+'" data-act="say" data-id="'+esc(id)+'" aria-label="Hear the word" title="Hear the word"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M11 5 6 9H3v6h3l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.5 5.5a9 9 0 0 1 0 13"/></svg></button>':'')+(close?'<button class="quiet small icon" data-act="closecard" aria-label="Close">✕</button>':'')+'</span></div>'+
    '<div class="meta"><span>'+esc(w.ipa)+'</span>'+formsLine(w)+'</div>'+entryBody(w)+'<div class="seg" role="group" aria-label="Tier">';
  for(var t=1;t<=4;t++)h+='<button data-act="tier" data-id="'+esc(id)+'" data-t="'+t+'" class="'+(w.tier===t?'on':'')+'" aria-pressed="'+(w.tier===t)+'">'+esc(TIERS[t].name)+'</button>';
  return h+'</div><div class="foot">'+stateChip(w)+fieldTag(w)+'<span>'+(w.tier<4&&w.due?'Next review '+day(w.due):'Not reviewed')+'</span>'+(w.tier<4&&provenGap(w)?'<span>Remembered after '+provenGap(w)+(provenGap(w)===1?' day':' days')+'</span>':'')+
    (w.tierReason?'<span class="why">'+esc(w.tierReason)+'</span>':'')+(w.dict&&w.grounded===false?'<span class="warn">Summary not matched to a dictionary sense. Check it against the entry above.</span>':w.dict&&w.grounded?'<span>Matches the dictionary</span>':'')+(w.lite?'<span>From the dictionary alone</span>':w.dict!==undefined&&w.model?'<span>by '+esc(w.model)+'</span>':'')+'</div></div>';
}
var speaking=false,speakTok=0;
function setSpeaking(on){speaking=!!on;document.querySelectorAll('[data-act="say"]').forEach(function(b){b.classList.toggle('on',speaking);b.setAttribute('aria-label',speaking?'Speaking':'Hear the word');});}
var modalId=null;
function paintModal(){var w=modalId&&words.get(modalId),m=$('modal');if(!w){modalId=null;m.hidden=true;return;}$('modalBody').innerHTML=cardHtml(modalId,w,true);m.hidden=false;}
function setTier(id,t){if(!TIERS[t]||!words.has(id))return;var now=Date.now(),p={tier:t,tierReason:'',step:0,held:provenGap(words.get(id)),due:firstDue(t,now)};patch(id,p).catch(fail);}

/* ---------- review ---------- */
var STYLES={mixed:'Mixed',cards:'Cards',mc:'Multiple choice',spell:'Spelling'},style='mixed';
function basePos(w){return String(formsOf(w)[0].pos||'').replace(/\./g,'').toLowerCase().slice(0,3);}
function shuffle(a){for(var i=a.length-1;i>0;i--){var j=Math.floor(Math.random()*(i+1)),t=a[i];a[i]=a[j];a[j]=t;}return a;}
/* Wrong options must be believable but never also right. First every word whose meaning could overlap is ruled out:
   a shared Chinese gloss, a shared telling word in the English definitions, one entry naming the other or both naming
   the same synonym, or the same root. From what is left, the ones most like the answer on the surface are preferred:
   same part of speech and kind of thing, same level, similar rarity, similar spelling. */
var STOP={};'about above after against also another anything around because been before being between both cause causing certain especially even from have having into just kind like made make makes making many more most much often only other others over part people person place quality rather same small large very some someone something state such than that their them then there these they thing things this those through toward under until used uses using usually very what when where which while whose with without word would your not showing feeling full long lacking'.split(' ').forEach(function(x){STOP[x]=1;});
function stem(x){return x.replace(/(?:ingly|edly|ness|ment|ing|ies|ied|ed|es|ly|s|e|y)$/,'');}
/* Broad themes. Two words in the same theme can both seem right ("sullen" and "glum"), so they never meet in one question. */
var THEMES=[/\b(?:ang[er]|temper|quarrel|stubborn|irrita|sulk|resent|hostil|annoy|fury|furious|rage|hatred|dislike)/,/\b(?:sad|gloom|sorrow|grie[fv]|miser|depress|regret|cheerless|mourn|dejec|unhapp|dissatisf)/,
  /\b(?:evil|cruel|harm|wicked|vicious|threat|sinister|danger|violen|savage|brutal|malic|immoral)/,/\b(?:proud|pride|superior|arrogan|conceit|smug|boast|contempt|scorn|disrespect|rude)/,
  /\b(?:weak|feeble|frail|unsteady|unstable|trembl|shak|exhaust|tired|lame|limp|illness|disease|sick)/,/\b(?:fear|afraid|terror|horror|worr|anxi|alarm|nervous|panic|fright)/,
  /\b(?:joy|delight|cheer|lively|playful|happ|merry|excite|enthusias|frenz)/,/\b(?:dirt|untid|stain|mess|shabb|worn|ragged|filth|unkempt)/,/\b(?:quick|swift|fast|rush|hurr|sudden|abrupt|hast)/,
  /\b(?:nois|loud|sound|cry|cries|shout|scream|voice|hoarse)/,/\b(?:talk|speech|speak|words|remark|chat)/,/\b(?:critici|scold|mock|blame|insult|ridicul|tease|rebuke)/,/\b(?:walk|step|stride|wander|stroll)/,
  /\b(?:strik|hit|beat|blow|smash)/,/\b(?:cut|tear|split|break|burst|crack)/,/\b(?:trick|deceiv|deceit|dishonest|sly|cheat|fraud|cunning)/,/\b(?:foolish|stupid|silly|nonsense|absurd)/,/\b(?:shin|glow|gleam|bright|light that|sparkl)/,
  /\b(?:thin|slender|skinny|lean|bony)/,/\b(?:fat|stout|plump|heavily built|burly)/,/\b(?:careful|cautio|wary|prudent)/,/\b(?:careless|without due care|without care)/,/\b(?:religio|church|god|holy|sacred|priest|bible|worship)/,/\b(?:boat|ship|sail|vessel)/,
  /\b(?:respect|dignit|solemn|noble|honor)/,/\b(?:confus|puzzl|bewilder|unclear)/,/\b(?:disgust|unpleasant|foul|revolt|loath|repuls)/,/\b(?:kind|generous|gentle|affection|loving|tender)/,/\b(?:poor|poverty|needy|shortage|scarc|lack)/,/\b(?:money|wealth|rich)/];
function themesOf(w){var d=String(w.definition||'').toLowerCase(),o={};THEMES.forEach(function(r,i){if(r.test(d))o[i]=1;});return o;}
var sense=new WeakMap(),telling=null,tellingFor=null;
function senseOf(w){var c=sense.get(w);if(c)return c;
  var en={},zh={},syn={},names={};
  (String(w.definition||'')+' '+String(w.dict&&w.dict.def||'')).toLowerCase().split(/[^a-z]+/).forEach(function(x){if(x.length>3&&!STOP[x])en[stem(x)]=1;});
  String(w.zh||'').replace(/[（(][^）)]*[）)]/g,'').split(/[；;，,、\s]+/).forEach(function(t){t=t.replace(/[的地着了]$/,'').replace(/^(?:使|令人|令)/,'');for(var i=0;i<t.length-1;i++)zh[t.slice(i,i+2)]=1;});
  (String(w.zhDef||'').toLowerCase().match(/[a-z]{3,}/g)||[]).forEach(function(x){if(!STOP[x])syn[stem(x)]=1;});
  formsOf(w).map(function(f){return f.form;}).concat([w.word]).forEach(function(f){f=String(f).toLowerCase();if(f.length>2)names[stem(f)]=1;});
  c={en:en,zh:zh,syn:syn,names:names,themes:themesOf(w),key:String(w.word).toLowerCase()};sense.set(w,c);return c;}
/* How many entries use each definition word: a word used by few entries tells you the meaning. */
function rarity(){if(tellingFor===words.size&&telling)return telling;telling=Object.create(null);tellingFor=words.size;words.forEach(function(w){Object.keys(senseOf(w).en).forEach(function(k){telling[k]=(telling[k]||0)+1;});});return telling;}
function hits(a,b){for(var k in a)if(b[k])return true;return false;}
function overlaps(w,x){
  var a=senseOf(w),b=senseOf(x);
  if(hits(a.themes,b.themes)||hits(a.zh,b.zh)||hits(a.names,b.names))return true;
  if(hits(a.names,b.syn)||hits(b.names,a.syn)||hits(a.names,b.en)||hits(b.names,a.en)||hits(a.syn,b.syn))return true;
  if(a.key.length>3&&b.key.length>3&&(a.key.indexOf(b.key)===0||b.key.indexOf(a.key)===0))return true;
  var df=rarity(),n=0;for(var k in a.en)if(b.en[k]){if(df[k]<=words.size*.02)return true;n++;}
  return n>1;}
function kindOf(w){var d=cleanDef(w,'it').toLowerCase();return /^(?:an?|the|someone|one)\b[^,.;]{0,40}\b(?:person|someone|man|woman|child|worker|member|people)\b|^someone|^a person/.test(d)?'person':d.split(/[^a-z]+/).slice(0,2).join(' ');}
function rankOf(w){var d=w.dict||{};return Math.log(d.bnc||d.frq||60000);}
function looks(a,b){var n=0,i;for(i=0;i<3;i++)if(a.charAt(i)===b.charAt(i))n++;else break;for(i=1;i<=3;i++)if(a.charAt(a.length-i)===b.charAt(b.length-i))n+=.5;else break;return n-Math.abs(a.length-b.length)*.15;}
function distractors(id){
  var w=words.get(id),me=senseOf(w),pos=basePos(w),kind=kindOf(w),rk=rankOf(w),c=[];
  words.forEach(function(x,k){if(k===id||!x.definition||x.tier>=4&&w.tier<4||overlaps(w,x))return;
    var xk=kindOf(x),v=(basePos(x)===pos?6:0)+(xk===kind?2:(xk==='person')!==(kind==='person')?-2:0)+(x.tier===w.tier?1:0)-Math.min(2,Math.abs(rankOf(x)-rk))+looks(me.key,senseOf(x).key)*.6;
    c.push({k:k,v:v+Math.random()*1.5});});
  c.sort(function(a,b){return b.v-a.v;});
  var d=shuffle(c.slice(0,9)).slice(0,3).map(function(x){return x.k;});return d.length===3?d:null;}
function spellTarget(w){
  var ex=String(w.example||''),fs=formsOf(w).map(function(f){return f.form;}).sort(function(a,b){return b.length-a.length;});
  for(var i=0;i<fs.length;i++){var re=new RegExp('\\b'+fs[i].replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'\\b','i'),m=re.exec(ex);
    if(m)return {target:m[0].toLowerCase(),sentence:ex.slice(0,m.index)+'_____'+ex.slice(m.index+m[0].length)};}
  return {target:String(w.word).toLowerCase(),sentence:''};}
function isSlot(ch,i){return i>0&&/[a-z]/i.test(ch);}
function slots(t){return t.split('').filter(isSlot).length;}
function hangHtml(t,typed){var k=0,cur=false;return t.split('').map(function(ch,i){
  if(!isSlot(ch,i))return '<b>'+esc(ch)+'</b>';
  var v=typed.charAt(k++);if(v)return '<b>'+esc(v)+'</b>';
  var c=cur?'':' class="cur"';cur=true;return '<i'+c+'>_</i>';}).join('');}
function spellFill(t,v){var k=0;return t.split('').map(function(ch,i){return isSlot(ch,i)?(v.charAt(k++)||'_'):ch;}).join('');}
/* A definition used in a quiz must not name its own word. Most offenders open with the word ("A confidant is
   someone..."), so that opening is dropped and the rest reads as a normal definition. Any use of the word left
   over is replaced with `filler`: a blank in a clue, "it" in an answer option so no option stands out. */
function cleanDef(w,filler){
  var t=String(w.definition||''),q=function(x){return x.replace(/[.*+?^${}()|[\]\\]/g,'\\$&');};
  var fs=formsOf(w).map(function(f){return f.form;}).concat([w.word]).filter(function(f){return f&&f.length>2;});
  fs.sort(function(a,b){return b.length-a.length;});
  var alts=fs.map(function(f){var stem=f.replace(/(e|y)$/i,'');return q(f)+(stem!==f&&stem.length>2?'|'+q(stem)+'(?:es|ed|ing|ies|ied|ion|ions)':'');}).join('|');
  if(!alts)return t;
  var word='(?:'+alts+')(?:s|es|d|ed|ing|ly)?';
  var lead=new RegExp('^\\s*(?:(?:an?|the|to|being|when you)\\s+)?'+word+'(?:\\s+(?:a person|a thing|[a-z]+))?\\s+(?:is when|is to|is|are|was|were|means to|means|refers to|describes|denotes|involves)\\s+','i');
  var m=lead.exec(t),cut=m?t.slice(m[0].length):t;
  if(m&&cut.length>12){if(/\b(?:is|means)\s+to\s+$/i.test(m[0]))cut='to '+cut;t=cut.charAt(0).toUpperCase()+cut.slice(1);}
  // a later clause that names the word again is cut off when enough of the definition stands before it
  var again=new RegExp('\\b'+word+'\\b','i').exec(t);
  if(again){var head=t.slice(0,again.index),stop=Math.max(head.lastIndexOf(';'),head.lastIndexOf('.'),head.lastIndexOf(':'));
    if(stop>=12)t=head.slice(0,stop).trim()+'.';}
  t=t.replace(new RegExp('\\b'+word+'\\b','gi'),filler);
  if(filler==='_____')t=t.replace(/\b([Aa])n? _____/g,function(m,a){return a+'/'+(a==='A'?'An':'an')+' _____';});
  return t;
}
function pickKind(id){var w=words.get(id),st=session.style,canMc=words.size>3;
  if(st==='cards')return 'card';
  if(st==='spell')return 'spell';
  if(st==='mc')return canMc?(session.n%2?'mcm':'mcw'):'card';
  var order=w.tier>=3?['mcw','mcm']:['spell','mcm','card','mcw'];
  if(!canMc)order=order.filter(function(k){return k.charAt(0)!=='m';});
  return order.length?order[session.n%order.length]:'card';}
function setupItem(){var id=session.queue[session.i],w=words.get(id),it={idx:session.i,id:id,kind:pickKind(id),answered:false,ok:false,pick:-1};
  session.n++;
  if(it.kind==='mcw'||it.kind==='mcm'){var wrong=distractors(id);if(wrong)it.options=shuffle([id].concat(wrong));else it.kind='card';}
  if(it.kind==='spell'){var t=spellTarget(w);it.target=t.target;it.sentence=t.sentence;it.typed='';}
  session.item=it;session.revealed=false;session.writing=false;session.feedback='';}
function startSession(mode){
  var q=mode==='today'?todayList():mode==='ahead'?aheadList():dueList();
  if(style==='spell')q=q.filter(function(id){return words.get(id).tier<=2;});
  if(mode!=='today')q=q.slice(0,10);
  q=shuffle(q.slice());
  session={mode:mode,style:style,n:0,writing:false,queue:q,i:0,item:null,revealed:false,feedback:'',busy:false,first:{},requeued:{},total:q.length,right:0};lastSummary='';
  if(!q.length){session=null;lastSummary=style==='spell'?'No Use or Know words to spell in that set.':'No words to quiz in that set.';}
}
/* ---------- catching up: spread a backlog of due words over the coming days ---------- */
/* One fixed policy, no settings.
   How many a day: 40, which is four of the app's 10-word sessions, about ten minutes. If that would take more
   than two weeks to clear the backlog, the number rises so it clears in 14 days, up to 80 a day.
   Which words go first: memory fades roughly as R = exp(-t/S), where t is days since the word was last
   reviewed and S is the gap it was scheduled on. The amount being lost per day right now is R/S. Words losing
   the most are reviewed first. A word on a short gap that is weeks overdue is already forgotten, so waiting
   costs it nothing more and it moves back; a word on a long gap fades slowly and can also wait; the ones in
   between, still partly remembered and fading fast, stay at the front. Higher tiers get a modest boost.
   Each day's count includes what that day already holds. Only due dates change. */
var spreadOpen=false,spreading=false,SPREAD_MIN=40,SPREAD_MAX=80,SPREAD_DAYS=14;
function spreadCapFor(n){return Math.min(SPREAD_MAX,Math.max(SPREAD_MIN,Math.ceil(n/SPREAD_DAYS)));}
function lossRate(w,now){
  var st=TIERS[w.tier].steps,S=st[Math.min(w.step||0,st.length-1)]||1,t=Math.max(S,(now-w.due)/DAY+S);
  return ({1:1.5,2:1.2,3:1}[w.tier]||1)*Math.exp(-t/S)/S;
}
/* The same word saved more than once (as two of its forms, say) is one "family". Entries are linked when one
   entry's word or any listed form matches another's. A family is never put on the same day twice. */
function familyKeys(){
  var parent={},owner={};
  function find(x){while(parent[x]!==x){parent[x]=parent[parent[x]];x=parent[x];}return x;}
  words.forEach(function(w,id){parent[id]=id;});
  words.forEach(function(w,id){
    formsOf(w).map(function(f){return slug(f.form);}).concat([id,slug(w.word)]).forEach(function(k){
      if(!k)return;if(owner[k]===undefined){owner[k]=id;return;}
      var a=find(owner[k]),b=find(id);if(a!==b)parent[b]=a;});});
  var keys={};words.forEach(function(w,id){keys[id]=find(id);});return keys;
}
function spreadPlan(){
  var now=Date.now(),end=dayEnd(),d0=new Date();d0.setHours(0,0,0,0);var t0=d0.getTime(),load={},famOn={},back=[],fam=familyKeys(),size={};
  function mark(k,key){(famOn[k]=famOn[k]||{})[key]=1;}
  words.forEach(function(w,id){if(w.tier>=4||typeof w.due!=='number')return;
    size[fam[id]]=(size[fam[id]]||0)+1;
    if(w.due<=end){back.push(id);return;}
    var dd=new Date(w.due);dd.setHours(0,0,0,0);var k=Math.round((dd.getTime()-t0)/DAY);load[k]=(load[k]||0)+1;mark(k,fam[id]);});
  var rate={};back.forEach(function(id){rate[id]=lossRate(words.get(id),now);});
  back.sort(function(a,b){return (rate[b]-rate[a])||(words.get(a).due-words.get(b).due);});
  var cap=spreadCapFor(back.length),kept=0,movers=[],moves=[],given={},first=1,last=0,dupes=0;
  Object.keys(size).forEach(function(k){if(size[k]>1)dupes+=size[k]-1;});
  // today keeps the fastest-fading words, one per family
  back.forEach(function(id){var key=fam[id];
    if(kept<cap&&!(famOn[0]&&famOn[0][key])){kept++;mark(0,key);}else movers.push(id);});
  function room(k){return (k>365?cap:Math.max(0,cap-(load[k]||0)))-(given[k]||0);}
  movers.forEach(function(id){var key=fam[id];
    while(room(first)<=0)first++;
    var k=first;while(room(k)<=0||(famOn[k]&&famOn[k][key]))k++;
    given[k]=(given[k]||0)+1;mark(k,key);if(k>last)last=k;moves.push({id:id,due:t0+k*DAY+DAY/2});});
  return {cap:cap,total:back.length,today:kept,moves:moves,days:last,lastDay:t0+last*DAY+DAY/2,dupes:dupes};
}
function spreadHtml(){
  if(!spreadOpen)return '';
  var p=spreadPlan(),h='<div class="spread">';
  if(!p.moves.length)h+='<p class="note">All '+p.total+' due words fit in today at '+p.cap+' a day. Nothing to move.</p>';
  else h+='<p class="note" style="color:var(--ink)">'+p.cap+' a day. '+p.today+' stay due today; the other '+p.moves.length+' move across the next '+p.days+(p.days===1?' day':' days')+', finishing '+day(p.lastDay)+'.</p>'+
    '<p class="note">Words that are fading fastest stay today. Words already forgotten, and well-learned words that fade slowly, wait. Nothing is reset.</p>'+
    (p.dupes?'<p class="note">'+p.dupes+(p.dupes===1?' word is':' words are')+' saved more than once under different forms. Copies of the same word are kept on separate days.</p>':'');
  return h+'<div class="row"><button class="primary" data-act="spreadgo"'+(p.moves.length&&!spreading?'':' disabled')+'>'+(spreading?'Moving…':'Confirm: move '+p.moves.length+' words')+'</button>'+
    '<button class="quiet" data-act="spreadclose"'+(spreading?' disabled':'')+'>Cancel</button></div><p class="note" id="spreadNote" role="status"></p></div>';
}
function spreadRun(){
  if(spreading)return;var moves=spreadPlan().moves,n=moves.length,done=0;if(!n)return;
  spreading=true;paintReview();
  (function next(){
    var note=$('spreadNote');
    if(!moves.length){spreading=false;spreadOpen=false;lastSummary='Moved '+done+' words. '+dueList().length+' are due today.';paintCounts();paintReview();return;}
    var m=moves.shift();
    if(!words.has(m.id)){next();return;}
    if(note)note.textContent='Moved '+done+' of '+n+'…';
    patch(m.id,{due:m.due}).then(function(){done++;next();},function(){
      spreading=false;paintCounts();paintReview();var s=$('spreadNote');
      if(s){s.textContent='Stopped after '+done+' of '+n+': a change could not be saved. Confirm again to move the rest.';s.className='note warn';}});
  })();
}

function timelineHtml(){
  var N=14,d0=new Date();d0.setHours(0,0,0,0);var t0=d0.getTime(),end=dayEnd(),c=[],total=0,i;
  for(i=0;i<N;i++)c.push(0);
  words.forEach(function(w){if(w.tier>=4||typeof w.due!=='number')return;total++;
    var k=0;if(w.due>end){var dd=new Date(w.due);dd.setHours(0,0,0,0);k=Math.max(1,Math.round((dd.getTime()-t0)/DAY));}
    if(k<N)c[k]++;});
  if(!total)return '';
  var max=Math.max.apply(null,c)||1,wd=['S','M','T','W','T','F','S'],offer=c[0]>SPREAD_MIN&&!spreadOpen,h='<div class="card"><h2>Look ahead<span class="c">'+(offer?'<button class="quiet" data-act="spreadopen" title="Spread today’s backlog over the coming days">Spread out</button>':'next 14 days')+'</span></h2><div class="tl">';
  for(i=0;i<N;i++){var dt=new Date(t0+i*DAY+DAY/2),n=c[i];
    h+='<div class="tc'+(i===0?' now':'')+(n?'':' z')+'" title="'+esc(day(dt.getTime()))+': '+n+(n===1?' word':' words')+'"><span class="tn">'+(n||'')+'</span><span class="tbw"><span class="tb" style="height:'+(n?Math.max(4,Math.round(n/max*60)):2)+'px"></span></span>'+
      '<span class="td">'+(i===0?'Today':dt.getDate())+'</span><span class="tw">'+wd[dt.getDay()]+'</span></div>';}
  return h+'</div>'+spreadHtml()+'</div>';
}
function paintReview(){
  var el=$('review');
  if(!loaded){el.innerHTML='<p class="note">Loading your words…</p>';return;}
  if(pas){el.innerHTML=passageHtml();return;}
  if(session&&session.i>=session.queue.length){lastSummary='Done. You got '+session.right+' of '+session.total+' on the first try.';session=null;}
  if(!session){
    var due=dueList().length,today=todayList().length,ahead=aheadList().length,next=null;
    words.forEach(function(w){if(w.tier<4&&w.due&&(next===null||w.due<next))next=w.due;});
    var cnt={Mastered:0,Learning:0,New:0,Reference:0};words.forEach(function(w){cnt[mastery(w)[0]]++;});
    var h='<div class="card">'+(lastSummary?'<p class="big">'+esc(lastSummary)+'</p>':'')+'<h2>1 · Pick a quiz type</h2><div class="tiers">';
    Object.keys(STYLES).forEach(function(k){h+='<button data-act="style" data-s="'+k+'" class="'+(style===k?'on':'')+'" aria-pressed="'+(style===k)+'">'+STYLES[k]+'</button>';});
    h+='</div><p class="note modedesc">'+{mixed:'Picks the quiz for each word by its tier.',cards:'Recall the meaning, then swipe right or left.',
      mc:'Pick the right meaning or word. Needs 4 saved words.',spell:'Type the word from its meaning. Use and Know words only.'}[style]+'</p>'+
      '<h2>2 · Start</h2><div class="starts">'+
      (due?'<button class="primary" data-act="start" data-m="study">Quiz '+Math.min(due,10)+' due '+(due===1?'word':'words')+'</button>'
          :'<button class="primary" '+(ahead?'':'disabled ')+'data-act="start" data-m="ahead">Nothing due. Quiz the next '+Math.min(ahead,10)+' anyway</button>')+
      '<button '+(today?'':'disabled ')+'data-act="start" data-m="today">Quiz today’s '+today+' '+(today===1?'word':'words')+'</button></div>'+
      '<p class="note">'+(due>10?due+' are due; sessions take 10 at a time. ':'')+(!due&&next?'Next word comes due '+day(next)+'. ':'')+'Quizzing today’s words does not change the schedule.</p>'+
      '<p class="note">Mastered '+cnt.Mastered.toLocaleString()+' · Learning '+cnt.Learning.toLocaleString()+' · New '+cnt.New.toLocaleString()+'<br>Mastered means you remembered it after three weeks without seeing it.</p></div>';
    el.innerHTML=h+passageStart()+timelineHtml();return;
  }
  var id=session.queue[session.i],w=words.get(id);
  if(!w){session.i++;session.item=null;paintReview();return;}
  if(!session.item||session.item.idx!==session.i)setupItem();
  var it=session.item,label={today:'Today',study:'Study',ahead:'Ahead'}[session.mode];
  var head='<div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span class="progress">'+label+' · '+(session.queue.length-session.i)+' left · '+esc(TIERS[w.tier].name)+(session.requeued[id]?' · again':'')+'</span><button class="quiet small" data-act="quit">End</button></div>',c;
  if(it.kind==='card'){
    c='<div class="card swipe" id="swipe"><span class="verdict l" id="vl">Forgot</span><span class="verdict r" id="vr">Knew it</span>'+head+'<p class="word">'+esc(w.word)+'</p>';
    if(!session.revealed){c+=(w.context?'<p class="ex">'+esc(w.context)+'</p>':'')+'<p class="note">Recall the meaning, then tap the card. Swipe right if you know it, left if you don’t.</p><div class="actions"><button class="primary" data-act="reveal">Show meaning</button></div>';}
    else{
      c+='<div class="meta">'+formsLine(w)+'</div>'+entryBody(w,true);
      if(w.tier===1&&sample){
        if(!session.writing)c+='<div><button class="quiet small" data-act="write">Write a sentence with it</button></div>';
        else c+='<textarea id="use" aria-label="Your sentence"></textarea><div><button class="small" data-act="check"'+(session.busy?' disabled':'')+'>Check my sentence</button></div>'+(session.feedback?'<p class="note" style="color:var(--ink)">'+esc(session.feedback)+'</p>':'');
      }
      c+='<div class="actions two"><button data-act="grade" data-g="0">← Forgot</button><button class="primary" data-act="grade" data-g="1">Knew it →</button></div>';
    }
    el.innerHTML=c+'</div>';return;
  }
  c='<div class="card">'+head;
  if(it.kind==='spell'){
    c+='<p class="def">'+esc(it.answered?w.definition:cleanDef(w,'_____'))+'</p>'+(it.sentence?'<p class="ex">'+esc(it.sentence)+'</p>':'');
    if(!it.answered){c+='<form id="spellForm" class="spellf" autocomplete="off"><label class="hangbox" aria-label="Type the missing letters. '+it.target.length+' characters, starts with '+esc(it.target.charAt(0))+'">'+
      '<span class="hang" id="hangView">'+hangHtml(it.target,'')+'</span>'+
      '<input id="spellIn" class="ghost" type="text" inputmode="text" maxlength="'+slots(it.target)+'" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false" enterkeyhint="done"></label>'+
      '<p class="note">Type the missing letters. They fill the blanks.</p><div class="actions"><button type="submit" class="primary">Check</button></div></form>';}
    else{
      if(it.ok)c+='<p class="big">Correct: '+esc(it.target)+'</p>';
      else{var marked=it.target.split('').map(function(ch,i){return it.typed.charAt(i)===ch?esc(ch):'<u>'+esc(ch)+'</u>';}).join('');
        c+='<p class="big hangfix">'+marked+'</p><p class="note">You typed “'+esc(it.typed||'nothing')+'”. Underlined letters differ.</p>';}
      c+='<div class="actions"><button class="primary" data-act="next">Next</button></div>';
    }
    el.innerHTML=c+'</div>';var inp=$('spellIn');if(inp)try{inp.focus();}catch(_){}
    return;
  }
  var toMeaning=it.kind==='mcw';
  c+=(toMeaning?'<p class="word">'+esc(w.word)+'</p>':'<p class="def">'+esc(it.answered?w.definition:cleanDef(w,'_____'))+'</p>')+'<div class="opts">';
  it.options.forEach(function(oid,n){
    if(it.answered&&oid!==id&&n!==it.pick)return;
    var o=words.get(oid)||{},cls=it.answered?(oid===id?'right':'wrong'):'';
    c+='<button data-act="opt" data-i="'+n+'" class="'+cls+'"'+(it.answered?' disabled':'')+'><span class="x">'+(n+1)+'</span><span class="ot">'+esc(toMeaning?(it.answered?o.definition:cleanDef(o,'it')):o.word)+'</span></button>';});
  c+='</div>';
  if(it.answered)c+='<p class="big">'+(it.ok?'Correct.':'Not this time.')+'</p>'+(w.zh?'<p class="zh" lang="zh-Hans">'+esc(w.zh)+'</p>':'')+(w.example?'<p class="ex">'+esc(w.example)+'</p>':'')+
    '<div class="actions"><button class="primary" data-act="next">Next</button></div>';
  el.innerHTML=c+'</div>';
}
function choose(n){var it=session&&session.item;if(!it||it.answered||!it.options||n>=it.options.length)return;it.pick=n;it.ok=it.options[n]===it.id;it.answered=true;paintReview();}
function checkSpell(){var it=session&&session.item,inp=$('spellIn');if(!it||it.answered||!inp)return;it.typed=spellFill(it.target,inp.value.toLowerCase().replace(/[^a-z]/g,''));it.ok=it.typed===it.target;it.answered=true;paintReview();}
function nextItem(){var it=session&&session.item;if(it&&it.answered)grade(it.ok);}
function grade(ok){
  if(!session)return;
  var id=session.queue[session.i],w=words.get(id);
  if(!w){session.i++;session.item=null;paintReview();return;} // removed on another device mid-quiz
  var now=Date.now(),steps=TIERS[w.tier].steps,p=null,kind=session.item?session.item.kind:'card';
  if(!session.first[id]){
    session.first[id]=true;if(ok)session.right++;
    if(session.mode==='study'){
      if(ok){var s=Math.min((w.step||0)+1,steps.length-1);
        if((kind==='mcw'||kind==='mcm')&&w.tier<=2)s=Math.min(s,Math.max(w.step||0,2));
        p={step:s,due:now+steps[s]*DAY,reviews:(w.reviews||0)+1,lastReviewAt:now,held:heldAfter(w,now,kind==='mcw'||kind==='mcm')};}
      else p={step:0,held:0,due:now+DAY,reviews:(w.reviews||0)+1,lapses:(w.lapses||0)+1,lastReviewAt:now};
    }else if(!ok&&((w.step||0)>0||!w.due||w.due>now+DAY)){p={step:0,held:0,due:now+DAY,lapses:(w.lapses||0)+1};}
    if(!p)p={held:provenGap(w),seenAt:now}; // practice outside the schedule still refreshes the memory
    patch(id,p).catch(fail);
  }
  if(!ok&&(session.requeued[id]||0)<3){session.requeued[id]=(session.requeued[id]||0)+1;session.queue.push(id);}
  session.i++;session.item=null;session.revealed=false;session.feedback='';paintReview();
}
function checkSentence(){
  if(!session)return;
  var id=session.queue[session.i],w=words.get(id),ta=$('use'),txt=ta?ta.value.trim():'';if(!w||!txt||!sample)return;
  session.busy=true;session.feedback='Checking…';paintReview();$('use').value=txt;
  sample('Word: '+JSON.stringify(w.word)+'\nMeaning: '+JSON.stringify(w.definition)+'\nThe learner wrote this sentence: '+JSON.stringify(txt)+'\n\nIn at most two short plain sentences, say whether the word is used correctly and naturally, and give a corrected version only if needed. No preamble.',{modelTier:'quick'})
  .then(function(r){if(session)session.feedback=r.text.trim();},function(){if(session)session.feedback='The check did not come back. Grade yourself and move on.';})
  .then(function(){if(!session)return;session.busy=false;paintReview();var t=$('use');if(t)t.value=txt;});
}

/* ---------- read in context: a real page from a public-domain book, chosen because it uses the reader's words ---------- */
/* shelf/pages.json holds short pages cut from classic novels, stories and the King James Bible:
   {books:[{t,a,y}], pages:[{id,b,c,s:[sentences]}]}. The page opens at once; the AI only explains it, and the
   explanations arrive a little later. Phases: loading, read, check, done.
   meta/passage keeps the latest page with its explanations; meta/shelf keeps which pages have been read. */
var pas=null,lastPassage=null,shelf=null,seenPages=[],pasTok=0;
function loadShelf(){if(!shelf)shelf=fetch('shelf/pages.json').then(function(r){if(!r.ok)throw new Error('shelf');return r.json();}).catch(function(e){shelf=null;throw e;});return shelf;}
function tokens(t){var re=/[A-Za-z]+(?:['’][A-Za-z]+)?/g,m,a=[];while((m=re.exec(t)))a.push({t:m[0].toLowerCase().replace(/['’]s$/,''),a:m.index,b:m.index+m[0].replace(/['’]s$/,'').length});return a;}
/* Every form of every saved word, including plain endings the entry may not list. */
function formIndex(){
  var ix=Object.create(null);
  words.forEach(function(w,id){formsOf(w).map(function(f){return f.form;}).concat([w.word]).forEach(function(f){
    f=String(f||'').toLowerCase();if(!/^[a-z]{3,}$/.test(f))return;
    [f,f+'s',f+'es',f+'ed',f+'ing',f.replace(/e$/,'')+'ed',f.replace(/e$/,'')+'ing',f.replace(/y$/,'ies'),f.replace(/y$/,'ied')].forEach(function(x,i){if(!ix[x]||i===0)ix[x]=id;});});});
  return ix;}
function pageWords(p,ix){var got={},out=[];p.s.forEach(function(t,i){tokens(t).forEach(function(k){var id=ix[k.t];if(id&&!got[id]){got[id]=1;out.push({id:id,s:i,a:k.a,b:k.b});}});});return out;}
/* Due words count most, then words that keep slipping. Pages already read and the book just read are held back. */
function choosePage(S,book){
  var ix=formIndex(),end=dayEnd(),seen={},best=[];seenPages.forEach(function(id){seen[id]=1;});
  S.pages.forEach(function(p){
    if(book!=null&&p.b!==book)return;
    var ws=pageWords(p,ix),v=0;ws.slice(0,6).forEach(function(k){var w=words.get(k.id);v+=w.tier>=4?.7:1.4+(isDue(w,end)?1.4:0)+Math.min(1,(w.lapses||0)*.4);});
    if(seen[p.id])v-=20;if(book==null&&lastPassage&&lastPassage.b===p.b)v-=2;
    best.push({p:p,ws:ws,v:v+Math.random()*1.5});});
  best.sort(function(x,y){return y.v-x.v;});var top=best.slice(0,8);
  return top[Math.floor(Math.random()*top.length)]||null;
}
function explainPrompt(P,fix){
  return 'A reader has opened one page of a real book. Explain it so they can read it with pleasure. The reader is an educated adult whose first language is Chinese. They read modern English fast; in literary prose they slow down at stacked adjectives, long sentences whose main verb comes late, inverted word order, Biblical phrasing and old concrete words.\n\n'+
  'Book: '+JSON.stringify(P.bk.t)+(P.bk.a?' by '+P.bk.a:'')+', '+P.bk.y+'. Section: '+JSON.stringify(P.c||'')+'\nThe page, sentence by sentence, numbered from 0:\n'+JSON.stringify(P.sentences.map(function(s,i){return {n:i,text:s.text};}))+'\n\n'+
  'Words on this page that the reader has saved before, with the meaning on their card:\n'+JSON.stringify(P.words.filter(function(k){return !k.x;}).map(function(k){var w=words.get(k.id)||{};return {id:k.id,form:P.sentences[k.s].text.slice(k.a,k.b),sentence:k.s,card:w.definition||''};}))+'\n\n'+
  'Reply with ONLY a JSON object:\n{"where":string,"sentences":[{"skeleton":[string],"structure":string,"how":string,"plain":string,"misread":[string,string]}],"words":[{"id":string,"same":boolean,"here":string,"clue":string,"zh":string,"wrong":[string,string]}],"extra":[{"form":string,"sentence":number,"here":string,"clue":string,"zh":string,"wrong":[string,string]}],"notice":string}\n\n'+
  '- where: one plain sentence under 22 words that sets the scene: who and where this is. Never reveal anything that happens later in the book. Name a person or fact only if this page shows it or you are sure of it.\n'+
  '- sentences: exactly '+P.sentences.length+' items, one per sentence, in order.\n'+
  '  skeleton: the bare main clause as 1 to 4 fragments copied exactly, character for character, in the order they appear: subject, verb, object or complement, no modifiers.\n'+
  '  structure: 2 to 6 plain words naming what makes it hard, such as "Verb held back", "Stacked modifiers", "Turned-around word order"; or "Plain sentence".\n'+
  '  how: one or two short sentences on how to read THIS sentence, pointing at its actual words. No grammar jargon beyond subject, verb and object.\n'+
  '  plain: the whole sentence in simple modern English.\n'+
  '  misread: two believable wrong readings, about as long as "plain", each getting a relation wrong (who did it, what describes what, what is denied).\n'+
  '- words: one item for each saved word above, by its id. same: true only if the word is used on this page in the meaning on their card. here: what it means in this spot, under 14 words, without using the word. clue: one short sentence quoting nearby words of the page that give it away. zh: closest Simplified Chinese for this use, 1 or 2 terms separated by "；". wrong: two wrong meanings, similar in length and style to "here", that a hurried reader could believe.\n'+
  '- extra: the 2 to 4 other words on the page most likely to stop the reader: old, rare, dialect, or a familiar word in an old sense. form is copied exactly from the page. Never one of the saved words, never a name.\n'+
  '- notice: one or two plain sentences pointing at one thing the writer does well here, quoting a few words of it. Say what it does to the reader. No praise words, no jargon.\n'+
  'Explain only what the text supports. Write plainly and warmly, as a friend who loves the book.'+
  (fix?'\n\nYour previous answer was rejected. Answer again in the same shape and fix this:\n- '+fix.join('\n- '):'');
}
function two(a){return (Array.isArray(a)?a:[]).map(String).filter(Boolean).slice(0,2);}
/* Lay the reply over the page. The page's own text is never changed. Returns what was wrong, if anything. */
function applyNotes(P,o){
  var why=[],S=o&&Array.isArray(o.sentences)?o.sentences:[];
  if(S.length!==P.sentences.length)why.push('"sentences" must have exactly '+P.sentences.length+' items.');
  var sents=P.sentences.map(function(s,i){var n=S.length===P.sentences.length&&S[i]||{},sk=[],at=0,ok=Array.isArray(n.skeleton)&&n.skeleton.length>0;
    if(ok)n.skeleton.forEach(function(f){f=String(f||'').trim();var k=f?s.text.indexOf(f,at):-1;if(k<0){ok=false;return;}sk.push({a:k,b:k+f.length});at=k+f.length;});
    return {text:s.text,skel:ok?sk:[],structure:String(n.structure||''),how:String(n.how||''),plain:String(n.plain||''),misread:two(n.misread)};});
  var by={};(o&&Array.isArray(o.words)?o.words:[]).forEach(function(x){if(x&&x.id)by[x.id]=x;});
  var ws=P.words.filter(function(k){return !k.x;}).map(function(k){var x=by[k.id];
    return x&&x.here?{id:k.id,s:k.s,a:k.a,b:k.b,same:x.same!==false,here:String(x.here),clue:String(x.clue||''),zh:String(x.zh||''),wrong:two(x.wrong)}:{id:k.id,s:k.s,a:k.a,b:k.b};});
  if(ws.some(function(k){return !k.here;}))why.push('"words" must have one item for every saved word, by its id.');
  (o&&Array.isArray(o.extra)?o.extra:[]).slice(0,4).forEach(function(x){
    if(!x||!x.form||!x.here)return;var hit=null;
    [Number(x.sentence)].concat(sents.map(function(_,i){return i;})).some(function(i){if(!sents[i])return false;
      var m=new RegExp('(^|[^A-Za-z])('+String(x.form).replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+')(?![A-Za-z])').exec(sents[i].text);if(!m)return false;var a=m.index+m[1].length;hit={s:i,a:a,b:a+m[2].length};return true;});
    if(!hit||ws.some(function(y){return y.s===hit.s&&hit.a<y.b&&y.a<hit.b;}))return;
    ws.push({x:true,id:'',s:hit.s,a:hit.a,b:hit.b,here:String(x.here),clue:String(x.clue||''),zh:String(x.zh||''),wrong:two(x.wrong)});});
  ws.sort(function(x,y){return x.s-y.s||x.a-y.a;});
  return {sentences:sents,words:ws,where:String(o&&o.where||''),notice:String(o&&o.notice||''),why:why};
}
function newPassage(book){
  if(pas&&pas.phase==='loading')return;
  var tok=++pasTok;lastSummary='';pas={phase:'loading'};paintReview();
  loadShelf().then(function(S){
    if(tok!==pasTok)return;var c=choosePage(S,book);if(!c){pas=null;paintReview();return;}
    var P={id:c.p.id,b:c.p.b,c:c.p.c,bk:S.books[c.p.b],at:Date.now(),ready:false,where:'',notice:'',sentences:c.p.s.map(function(t){return {text:t};}),words:c.ws.slice(0,6)};
    lastPassage=P;openPassage(P);explain(P);
    seenPages=seenPages.filter(function(x){return x!==P.id;}).concat([P.id]).slice(-1500);
    if(db)db.doc('meta/shelf').set({seen:seenPages}).catch(function(){});
  }).catch(function(){if(tok!==pasTok)return;pas=null;lastSummary='The bookshelf did not load. Try again.';paintReview();});
}
function explain(P){
  if(!sample){P.failed='Explanations need AI. Connect it in Settings.';if(pas&&pas.p===P&&view()==='review')paintReview();return;}
  P.failed='';
  function go(fix){
    var opts={modelTier:'default'},timer=null;
    try{var ac=new AbortController();opts.signal=ac.signal;timer=setTimeout(function(){ac.abort();},90000);}catch(_){}
    return sample(explainPrompt(P,fix),opts).then(function(r){clearTimeout(timer);var o=null;try{o=parseJson(r.text);}catch(_){}
      return o?applyNotes(P,o):{why:['Reply with ONE valid JSON object only, and escape any double quotes inside strings.'],bad:true};},function(e){clearTimeout(timer);throw e;});}
  go().then(function(x){if(!x.why.length)return x;
    return go(x.why).then(function(y){return y.bad||(!x.bad&&y.why.length>x.why.length)?x:y;},function(e){if(!x.bad)return x;throw e;});
  }).then(function(x){
    if(x.bad)throw {code:'bad_reply'};
    var open=pas&&pas.p===P&&pas.sel&&pas.sel.t==='w'?P.words[pas.sel.i]:null;
    P.sentences=x.sentences;P.words=x.words;P.where=x.where;P.notice=x.notice;P.ready=true;
    if(open)pas.sel.i=P.words.map(function(k){return k.s+':'+k.a;}).indexOf(open.s+':'+open.a);
    if(db)db.doc('meta/passage').set(P).catch(function(){});
    if(pas&&pas.p===P&&view()==='review')paintReview();
  }).catch(function(e){var c=e&&e.code;
    P.failed=c==='not_granted'?'Your AI key was refused. Check it in Settings.':c==='no_credit'?'Your AI account has no credit left.':c==='offline'?'No connection.':c==='rate_limited'||c==='overloaded'?'The AI service is at its limit for now.':'The explanations did not come back.';
    if(pas&&pas.p===P&&view()==='review')paintReview();});
}
function openPassage(p){pas={phase:'read',p:p,sel:null,peek:{},plain:false,adding:false,qs:null,qi:0,pick:-1,right:0,missed:[]};paintReview();if(view()==='review')window.scrollTo(0,0);}
/* One sentence as HTML: known words are buttons, and when the sentence is open its bare main clause stands out. */
function sentenceHtml(p,i,mode){
  var s=p.sentences[i],open=mode==='read'&&pas.sel&&pas.sel.t==='s'&&pas.sel.i===i,sk=open&&s.skel||[],cut={0:1};cut[s.text.length]=1;
  var ws=p.words.map(function(w,k){return {w:w,k:k};}).filter(function(x){return x.w.s===i;});
  ws.forEach(function(x){cut[x.w.a]=1;cut[x.w.b]=1;});sk.forEach(function(k){cut[k.a]=1;cut[k.b]=1;});
  var pts=Object.keys(cut).map(Number).sort(function(a,b){return a-b;}),h='';
  for(var n=0;n<pts.length-1;n++){
    var a=pts[n],b=pts[n+1],t=esc(s.text.slice(a,b)),core=sk.some(function(k){return a>=k.a&&b<=k.b;}),x=ws.filter(function(y){return a>=y.w.a&&b<=y.w.b;})[0];
    if(core)t='<b class="core">'+t+'</b>';
    if(x)t=mode==='read'?'<button class="pw'+(x.w.x?' new':'')+(pas.sel&&pas.sel.t==='w'&&pas.sel.i===x.k?' on':'')+'" data-act="pword" data-i="'+x.k+'">'+t+'</button>':(mode===x.k?'<mark>'+t+'</mark>':t);
    h+=t;}
  return h;
}
function waiting(p){return p.failed?'<p class="note warn">'+esc(p.failed)+'</p>'+(sample?'<div><button class="link" data-act="pretry">Try again</button></div>':''):'<p class="note">The notes for this page are being written…</p>';}
function passagePanel(){
  var p=pas.p,sel=pas.sel;
  if(!sel)return (p.where?'<p class="pt">'+esc(p.where)+'</p>':'')+'<p class="note">Just read first. Then tap an underlined word, or any sentence that stopped you.</p>'+(p.ready?'':waiting(p));
  if(sel.t==='w'){var k=p.words[sel.i],w=k&&k.id?words.get(k.id):null;if(!k)return '';
    return '<div class="meta"><b class="pwh">'+esc(p.sentences[k.s].text.slice(k.a,k.b))+'</b>'+(w&&w.ipa?'<span>'+esc(w.ipa)+'</span>':'')+(k.zh||w&&w.zh?'<span lang="zh-Hans">'+esc(k.zh||w.zh)+'</span>':'')+'</div>'+
      '<p class="pt">'+esc(k.here||(w?w.definition:''))+'</p>'+(k.clue?'<p class="note">'+esc(k.clue)+'</p>':'')+
      (k.here&&k.same===false?'<p class="note warn">A different meaning from the one on your card.</p>':'')+(k.here?'':waiting(p))+
      (w?'<div><button class="link" data-act="pcard" data-id="'+esc(k.id)+'">Your card</button></div>':k.x?'<div><button class="link" data-act="padd"'+(pas.adding?' disabled':'')+'>'+(pas.adding?'Saving…':'Save this word')+'</button></div>':'');}
  var s=p.sentences[sel.i];if(!s.how&&!s.plain)return waiting(p);
  return '<div class="meta"><b class="pwh">'+esc(s.structure||'This sentence')+'</b>'+(s.skel&&s.skel.length?'<span>main clause in bold</span>':'')+'</div>'+
    (s.how?'<p class="pt">'+esc(s.how)+'</p>':'')+
    (pas.plain?'<p class="note" style="color:var(--ink)">In plain English: '+esc(s.plain)+'</p>':'<div><button class="link" data-act="pplain">Show it in plain English</button></div>');
}
/* Save a new word from the page through the normal lookup, with its sentence, so the card gets this meaning. */
function addFromPage(){
  var P=pas.p,k=P.words[pas.sel.i];if(!k||!k.x||pas.adding||!sample)return;
  var form=P.sentences[k.s].text.slice(k.a,k.b),ctx=P.sentences[k.s].text,mine=pas;pas.adding=true;paintReview();
  fetchEntry(form,ctx).then(function(e){
    if(!e)throw 0;var id=findId(e.word)||slug(e.word);
    if(!words.has(id))saveNew(id,newDoc(e,ctx,Date.now())).catch(fail);
    k.id=id;k.x=false;k.same=true;k.fresh=true;pas&&pas.p===P&&(pas.peek[id]=1);toast('Saved “'+e.word+'”.');if(db)db.doc('meta/passage').set(P).catch(function(){});
  }).catch(function(){toast('That word could not be saved. Try again.');}).then(function(){mine.adding=false;if(pas===mine&&view()==='review')paintReview();});
}
function passageQuestions(p){
  function wq(k,i){return k.here&&k.wrong&&k.wrong.length===2?{t:'w',i:i,s:k.s,options:shuffle([{x:k.here,ok:true}].concat(k.wrong.map(function(x){return {x:x,ok:false};})))}:null;}
  var all=p.words.map(wq),mine=all.filter(function(q){return q&&p.words[q.i].id;}).slice(0,4),fresh=all.filter(function(q){return q&&!p.words[q.i].id;}).slice(0,Math.max(1,4-mine.length));
  var hard=p.sentences.map(function(s,i){return {i:i,s:s};}).filter(function(x){return x.s.plain&&x.s.misread.length===2;}).sort(function(a,b){return b.s.text.length-a.s.text.length;}).slice(0,2);
  return mine.concat(fresh,hard.map(function(h){return {t:'s',s:h.i,options:shuffle([{x:h.s.plain,ok:true}].concat(h.s.misread.map(function(x){return {x:x,ok:false};})))};}));
}
/* A saved word used here in its saved meaning counts like multiple choice. If he opened its explanation first,
   a right answer proves nothing about memory, so the schedule is left alone. */
function gradePassageWord(k,ok){
  var w=k.id&&words.get(k.id);if(!w||w.tier>=4||k.same===false||k.fresh)return false;var now=Date.now(),steps=TIERS[w.tier].steps,p=null;
  if(ok){if(!pas.peek[k.id]&&isDue(w,dayEnd())){var s=Math.min((w.step||0)+1,steps.length-1);if(w.tier<=2)s=Math.min(s,Math.max(w.step||0,2));
      p={step:s,due:now+steps[s]*DAY,reviews:(w.reviews||0)+1,lastReviewAt:now,held:heldAfter(w,now,true)};}
    else p={held:provenGap(w),seenAt:now};}
  else if(isDue(w,dayEnd())||(w.step||0)>0||!w.due||w.due>now+DAY)p={step:0,held:0,due:now+DAY,reviews:(w.reviews||0)+1,lapses:(w.lapses||0)+1,lastReviewAt:now};
  if(p)patch(k.id,p).catch(fail);return true;
}
function pickPassage(n){
  if(!pas||pas.phase!=='check'||pas.pick>=0)return;var q=pas.qs[pas.qi];if(!q||!q.options[n])return;
  pas.pick=n;var ok=q.options[n].ok;q.back=q.t==='w'&&gradePassageWord(pas.p.words[q.i],ok)&&!ok;if(ok)pas.right++;else pas.missed.push(q);
  paintReview();
}
function passageAct(a,b){
  if(a==='pnew')newPassage();
  else if(a==='pmore')newPassage(pas&&pas.p.b);
  else if(a==='plast'){if(lastPassage){openPassage(lastPassage);if(!lastPassage.ready)explain(lastPassage);}}
  else if(a==='pquit'){pasTok++;pas=null;lastSummary='';paintReview();}
  else if(!pas)return;
  else if(a==='pretry'){explain(pas.p);paintReview();}
  else if(a==='padd')addFromPage();
  else if(a==='pword'||a==='psent'){var t=a==='pword'?'w':'s',i=Number(b.dataset.i);
    if(pas.sel&&pas.sel.t===t&&pas.sel.i===i)pas.sel=null;else{pas.sel={t:t,i:i};if(t==='w'&&pas.p.words[i].id)pas.peek[pas.p.words[i].id]=1;}
    pas.plain=false;paintReview();}
  else if(a==='pplain'){pas.plain=true;paintReview();}
  else if(a==='pcard'){modalId=b.dataset.id;paintModal();}
  else if(a==='pcheck'){pas.qs=passageQuestions(pas.p);pas.qi=0;pas.pick=-1;pas.right=0;pas.missed=[];pas.phase=pas.qs.length?'check':'done';paintReview();window.scrollTo(0,0);}
  else if(a==='ppick')pickPassage(Number(b.dataset.i));
  else if(a==='pnext'){pas.qi++;pas.pick=-1;if(pas.qi>=pas.qs.length)pas.phase='done';paintReview();}
  else if(a==='pback'){pas.phase='read';pas.sel=null;paintReview();}
}
function passageStart(){
  return '<div class="card"><h2>Read in context</h2><p class="note">A page from a real book, picked because it uses your words. Read it, tap what stops you, and it is explained on the spot.</p>'+
    '<div class="starts"><button class="primary" data-act="pnew">Open a page</button>'+(lastPassage?'<button data-act="plast">Back to '+esc(lastPassage.bk.t)+'</button>':'')+'</div></div>';
}
function passageHtml(){
  var p=pas.p,h,head=function(t){return '<div class="row" style="justify-content:space-between;flex-wrap:nowrap"><span class="progress">'+t+'</span><button class="quiet small" data-act="pquit">End</button></div>';};
  if(pas.phase==='loading')return '<div class="card">'+head('Read in context')+'<p class="big">Finding a page…</p></div>';
  var src='<b class="pwh">'+esc(p.bk.t)+'</b>'+(p.bk.a?' · '+esc(p.bk.a):p.c?' · '+esc(p.c):'')+' · '+p.bk.y;
  if(pas.phase==='read'){
    h='<div class="card">'+head(src)+'<div class="passage'+(pas.sel&&pas.sel.t==='s'?' focus':'')+'">';
    p.sentences.forEach(function(s,i){h+='<span class="ps'+(pas.sel&&pas.sel.t==='s'&&pas.sel.i===i?' on':'')+'" tabindex="0" data-act="psent" data-i="'+i+'">'+sentenceHtml(p,i,'read')+'</span> ';});
    return h+'</div><div class="actions"><div class="ppanel" aria-live="polite">'+passagePanel()+'</div><button class="primary" data-act="pcheck"'+(p.ready?'':' disabled')+'>Check yourself</button></div></div>';
  }
  if(pas.phase==='check'){
    var q=pas.qs[pas.qi],done=pas.pick>=0,k=q.t==='w'?p.words[q.i]:null,s=p.sentences[q.s];
    h='<div class="card">'+head('Question '+(pas.qi+1)+' of '+pas.qs.length)+'<div class="passage small">'+sentenceHtml(p,q.s,k?q.i:'none')+'</div>'+
      '<p class="def">'+(k?'What does <b>'+esc(s.text.slice(k.a,k.b))+'</b> mean here?':'What does this sentence say?')+'</p><div class="opts">';
    q.options.forEach(function(o,n){if(done&&!o.ok&&n!==pas.pick)return;
      h+='<button data-act="ppick" data-i="'+n+'" class="'+(done?(o.ok?'right':'wrong'):'')+'"'+(done?' disabled':'')+'><span class="x">'+(n+1)+'</span><span>'+esc(o.x)+'</span></button>';});
    h+='</div>';
    if(done){var ok=q.options[pas.pick].ok;h+='<p class="note" style="color:var(--ink)"><b>'+(ok?'Correct.':'Not this time.')+'</b> '+esc(k?k.clue:s.how)+'</p>'+(k&&k.zh?'<p class="zh" lang="zh-Hans">'+esc(k.zh)+'</p>':'')+
      '<div class="actions"><button class="primary" data-act="pnext">'+(pas.qi+1<pas.qs.length?'Next':'Finish')+'</button></div>';}
    return h+'</div>';
  }
  var mw=pas.missed.filter(function(q){return q.back;}).map(function(q){return (words.get(p.words[q.i].id)||{}).word;}).filter(Boolean),ms=pas.missed.filter(function(q){return q.t==='s';}).length;
  return '<div class="card">'+head(src)+'<p class="big">'+pas.right+' of '+pas.qs.length+' right.</p>'+
    (p.notice?'<p class="pt">'+esc(p.notice)+'</p>':'')+
    (mw.length?'<p class="note" style="color:var(--ink)">Coming back tomorrow: '+esc(mw.join(', '))+'.</p>':'')+
    (ms?'<p class="note" style="color:var(--ink)">'+(ms===1?'One sentence':ms+' sentences')+' misread. Read the page again and tap the long ones to see the main clause.</p>':'')+
    '<div class="starts"><button class="primary" data-act="pnew">Another page</button><button data-act="pmore">More from '+esc(p.bk.t)+'</button><button data-act="pback">Read this one again</button></div></div>';
}

/* ---------- batch add ---------- */
function newDoc(e,ctx,now){return Object.assign(content(e),{tier:e.tier,tierReason:e.tierReason,context:ctx||'',lookups:1,createdAt:now,lastLookupAt:now,step:0,reviews:0,lapses:0,due:firstDue(e.tier,now)});}
function bnote(msg,warn){var el=$('bulkNote');el.textContent=msg||'';el.className='note'+(warn?' warn':'');}
function bulkList(){var seen={},out=[];$('bulkText').value.split(/[\n,;，；、]+/).forEach(function(x){var q=clean(x).toLowerCase();if(q&&/^[a-z][a-z' -]*$/.test(q)&&!seen[q]){seen[q]=1;out.push(q);}});return out;}
function shrink(file){
  if(!window.createImageBitmap)return Promise.resolve(file);
  return createImageBitmap(file).then(function(bm){var m=Math.max(bm.width,bm.height),k=m>1800?1800/m:1;if(k===1&&file.size<3e6)return file;
    var cv=document.createElement('canvas');cv.width=Math.round(bm.width*k);cv.height=Math.round(bm.height*k);cv.getContext('2d').drawImage(bm,0,0,cv.width,cv.height);
    return new Promise(function(res){cv.toBlob(function(b){res(b||file);},'image/jpeg',0.85);});}).catch(function(){return file;});
}
function readPhoto(file){
  if(!file||working)return;
  if(!sample){bnote('Reading a photo needs AI. Connect it in Settings.',true);return;}
  working=true;paintToolbar();bnote('Reading the photo…');
  Promise.resolve(sample.limits?sample.limits():{}).then(function(l){
    if(!l||!l.images)throw {code:'no_images'};
    return shrink(file);
  }).then(function(img){
    return sample('This photo shows a vocabulary list, such as a Kindle Vocabulary Builder screen, or a page with marked words. List every English vocabulary word or phrase in that list, in the order shown. Leave out interface labels, book titles, author names, definitions, example sentences and page numbers. Copy each word exactly as printed; if a word is cut off or unreadable, leave it out rather than guess. Reply with ONLY a JSON array of lowercase strings.',{images:[img],modelTier:'default'});
  }).then(function(r){
    var m=String(r.text).match(/\[[\s\S]*\]/),arr=m?JSON.parse(m[0]):[];
    arr=arr.filter(function(x){return typeof x==='string'&&x.trim();});
    if(!arr.length){bnote('No words were found in that photo. Try a sharper or closer shot.',true);return;}
    var ta=$('bulkText');ta.value=(ta.value.trim()?ta.value.trim()+'\n':'')+arr.join('\n');
    bnote('Found '+arr.length+' words. Check the list, fix any misread ones, then press Add words.');
  }).catch(function(e){var c=e&&e.code;
    bnote(c==='no_images'?'This AI cannot read photos. Type or paste the words instead.':c==='rate_limited'?'Too many requests. Wait a minute and try the photo again.':c==='not_granted'?'Your AI key was refused. Check it in Settings.':c==='no_credit'?'Your AI account has no credit left.':c==='offline'?'No connection. Try the photo again when you are online.':'The photo could not be read. Try again, or type the words.',true);
  }).then(function(){working=false;$('bulkPhoto').value='';paintToolbar();});
}
function bulkAdd(){
  if(working)return;var list=bulkList();
  if(!list.length){bnote('Type or paste some words first, one per line.',true);return;}
  working=true;paintToolbar();var added=0,had=0,bad=[],total=list.length;
  function finishRun(msg,warn,rest){working=false;$('bulkText').value=(rest||[]).concat(bad).join('\n');
    bnote(msg+' Added '+added+'.'+(had?' Already saved: '+had+'.':'')+(bad.length?' Not recognised (left in the box): '+bad.join(', ')+'.':''),warn||bad.length>0);paintList();}
  (function next(){
    if(!list.length){finishRun('Finished.',false,[]);return;}
    var q=list.shift();
    if(findId(q)){had++;return next();}
    bnote('Adding '+(total-list.length)+' of '+total+': '+q+'…');
    fetchEntry(q,'').then(function(e){
      if(!e){bad.push(q);return;}
      var id=slug(e.word);if(!id){bad.push(q);return;}
      if(words.has(id)){had++;}else{added++;return saveNew(id,newDoc(e,'',Date.now())).then(function(){absorb(id);});}
    }).then(next,function(e){list.unshift(q);
      finishRun(e&&e.code==='rate_limited'?'Paused: too many requests. The remaining words are still in the box; press Add words again in a minute.':e&&e.code==='quota_exceeded'?'Stopped: this phone is out of space.':e&&e.code==='not_granted'?'Stopped: your AI key was refused. The remaining words are still in the box.':e&&e.code==='no_credit'?'Stopped: your AI account has no credit left. The remaining words are still in the box.':'Stopped: a lookup failed. The remaining words are still in the box.',true,list);});
  })();
}

/* ---------- list, batch delete, backup ---------- */
var STAGES=['New','Learning','Mastered'],stageFilter=new Set(),stageOpen=false;
function visible(){var f=$('filter').value.trim().toLowerCase(),by={1:[],2:[],3:[],4:[]};
  words.forEach(function(w,id){if(!by[w.tier])return;
    if(stageFilter.size&&!stageFilter.has(mastery(w)[0]))return;
    var hay=(formsOf(w).map(function(x){return x.form;}).join(' ')+' '+w.word+' '+w.definition+' '+(w.zh||'')+' '+(w.field||'')).toLowerCase();
    if(!f||hay.indexOf(f)>=0)by[w.tier].push([id,w]);});return by;}
function paintToolbar(){
  $('selBtn').setAttribute('aria-label',selectMode?'Done selecting':'Select words');$('selBtn').title=selectMode?'Done selecting':'Select words';$('selBtn').setAttribute('aria-pressed',String(selectMode));$('selBtn').classList.toggle('on',selectMode);$('selBtn').hidden=!words.size;
  var d=$('delSel');d.hidden=!selectMode;d.disabled=!selected.size;d.textContent=confirmBatch?'Confirm: remove '+selected.size+' for good':'Remove selected ('+selected.size+')';d.classList.toggle('primary',confirmBatch);
  var sb=$('stageBtn'),sp=$('stagePanel'),on=stageFilter.size>0;
  sb.hidden=!words.size;sb.classList.toggle('active',on);sb.setAttribute('aria-expanded',String(stageOpen));
  sb.setAttribute('aria-label',on?'Filter by stage: '+Array.from(stageFilter).join(', '):'Filter by stage');
  sp.hidden=!stageOpen||!words.size;
  if(!sp.hidden){var cnt={New:0,Learning:0,Mastered:0,Reference:0};words.forEach(function(w){cnt[mastery(w)[0]]++;});
    sp.innerHTML=STAGES.map(function(k){var a=stageFilter.has(k);return '<button class="chip'+(a?' active':'')+'" data-act="stage" data-s="'+k+'" aria-pressed="'+a+'">'+k+' <span class="x">'+cnt[k].toLocaleString()+'</span></button>';}).join('')+
      '<button class="quiet small" data-act="stagereset"'+(on?'':' disabled')+'>Reset</button>';}
  $('backupBtn').hidden=!mcp||!words.size;$('backupBtn').disabled=working;$('bulkGo').disabled=working;$('bulkPhoto').disabled=working;
}
var PAGE=25,expanded={},folded={};
try{folded=JSON.parse(localStorage.getItem('wl-folded')||'{}')||{};}catch(_){folded={};}
function toggleFold(t){folded[t]=!folded[t];try{localStorage.setItem('wl-folded',JSON.stringify(folded));}catch(_){}paintList();}
function paintList(){
  var el=$('list');paintToolbar();
  if(!loaded){el.innerHTML='<p class="note">Loading your words…</p>';return;}
  if(!words.size){el.innerHTML='<p class="note">No words yet. Look one up and it lands here.</p>';return;}
  var by=visible(),h='';
  if(stageFilter.size&&!(by[1].length+by[2].length+by[3].length+by[4].length))h='<p class="note">No words at that stage. Tap Reset in the filter to see everything.</p>';
  for(var t=1;t<=4;t++){
    by[t].sort(function(a,b){return (b[1].lastLookupAt||0)-(a[1].lastLookupAt||0);});
    var shut=!!folded[t];
    h+='<div class="group"><h2 class="fold" data-act="fold" data-t="'+t+'" role="button" tabindex="0" aria-expanded="'+(!shut)+'"><span class="tier"><span class="chev" aria-hidden="true">'+(shut?'▸':'▾')+'</span>'+pips(t)+'Tier '+t+' · '+esc(TIERS[t].name)+'</span><span class="c">'+
      (selectMode&&by[t].length?'<button class="quiet" data-act="selall" data-t="'+t+'">Select all</button>':'')+by[t].length.toLocaleString()+'</span></h2>'+(shut?'':'<p class="gdesc">'+esc(TIERS[t].desc)+'</p>');
    var lim=expanded[t]?by[t].length:PAGE;
    if(by[t].length&&!shut){h+='<ul class="words">';by[t].slice(0,lim).forEach(function(p){var id=p[0],w=p[1],fs=formsOf(w).slice(1).map(function(x){return x.form;}).join(', ');
      h+='<li data-open="'+esc(id)+'">'+(selectMode?'<span class="pick"><input type="checkbox" id="ck-'+esc(id)+'" data-act="pick" data-id="'+esc(id)+'"'+(selected.has(id)?' checked':'')+' aria-label="Select '+esc(w.word)+'"></span>':'')+
      '<span class="w">'+esc(w.word)+'</span><span class="d"><span style="color:var(--ink)">'+esc(w.definition)+'</span>'+(w.zh?' · <span lang="zh-Hans">'+esc(w.zh)+'</span>':'')+'</span>'+
      (fs?'<span class="d" style="font-size:13px">also: '+esc(fs)+'</span>':'')+
      '<span class="side"><span class="row">'+fieldTag(w)+stateChip(w)+'</span><span class="x">'+(w.lookups>1?'looked up '+w.lookups+'×':day(w.createdAt))+'</span>'+
      '<select data-act="move" data-id="'+esc(id)+'" id="mv-'+esc(id)+'" aria-label="Tier for '+esc(w.word)+'">';
      for(var k=1;k<=4;k++)h+='<option value="'+k+'"'+(k===w.tier?' selected':'')+'>Tier '+k+'</option>';
      h+='</select></span></li>';});h+='</ul>';
      if(by[t].length>lim)h+='<div><button class="quiet" data-act="more" data-t="'+t+'">Show all '+by[t].length.toLocaleString()+'</button></div>';}
    h+='</div>';
  }
  el.innerHTML=h;
}
function removeSelected(){
  var ids=Array.from(selected),n=ids.length;confirmBatch=false;selected.clear();selectMode=false;
  if(ids.indexOf(currentId)>=0)currentId=null;
  ids.reduce(function(p,id){return p.then(function(){return remove(id);});},Promise.resolve())
    .then(function(){wstatus('Removed '+n+(n===1?' word.':' words.'));},function(){wstatus('Some words could not be removed. Try again.',true);})
    .then(paintList);
  paintList();
}
function csvCell(v){var s=String(v==null?'':v);if(/^[=+\-@]/.test(s))s="'"+s;return '"'+s.replace(/"/g,'""')+'"';}
function buildCsv(){
  var rows=[['word','forms','chinese','chinese_explanation','definition','example','example_chinese','tier','tier_name','lookups','added','last_lookup','next_review','remembered_after_days','step','reviews','lapses','found_in','pronunciation','field','word_parts','related']];
  var ids=Array.from(words.keys()).sort(function(a,b){return (words.get(a).tier-words.get(b).tier)||a.localeCompare(b);});
  ids.forEach(function(id){var w=words.get(id);rows.push([w.word,formsOf(w).map(function(f){return f.form+(f.pos?' ('+f.pos+')':'');}).join('; '),w.zh||'',w.zhDef||'',w.definition,w.example||'',w.exampleZh||'',
    w.tier,TIERS[w.tier].name,w.lookups||1,iso(w.createdAt),iso(w.lastLookupAt),w.tier<4?iso(w.due):'',provenGap(w),w.step||0,w.reviews||0,w.lapses||0,w.context||'',w.ipa||'',w.field||'',w.parts||'',(w.related||[]).map(function(x){return x.word;}).join('; ')]);});
  return rows.map(function(r){return r.map(csvCell).join(',');}).join('\r\n');
}
function findUrl(p){if(!p||typeof p!=='object')return '';var u='';
  Object.keys(p).forEach(function(k){var v=p[k];if(!u&&typeof v==='string'&&/^https:\/\//.test(v))u=v;else if(!u&&v&&typeof v==='object')u=findUrl(v);});return u;}
var FOLDER_NAME='Word Ledger Backups',backupFolder='';
function backup(){
  if(!mcp||working||!words.size)return;working=true;paintToolbar();
  var n=words.size,title='Word Ledger backup '+iso(Date.now());wstatus('Sending '+n+' words to Google Drive…');
  var csv=buildCsv();
  function put(){return mcp.callTool('Google Drive','create_file',{title:title,textContent:csv,contentMimeType:'text/csv',parentId:backupFolder});}
  put().catch(function(e){
    // The folder may have been deleted: make a new one once, then try again.
    if(!e||e.code!=='tool_error')throw e;
    return mcp.callTool('Google Drive','create_file',{title:FOLDER_NAME,contentMimeType:'application/vnd.google-apps.folder'}).then(function(f){
      var id=f&&f.payload&&f.payload.id;if(!id)throw e;backupFolder=String(id);return put();});
  }).then(function(r){
    var url=findUrl(r&&r.payload);lastBackupAt=Date.now();
    if(db)db.doc('meta/backup').set({lastBackupAt:lastBackupAt,count:n,folderId:backupFolder}).catch(function(){});
    wstatus('Backed up '+n+' words to the “'+FOLDER_NAME+'” folder in Google Drive as “'+esc(title)+'”.'+(url?' <a href="'+esc(url)+'" target="_blank" rel="noopener">Open it</a>':''));
  },function(e){var c=e&&e.code,m;
    if(c==='needs_reauth')m='Google Drive needs you to sign in again. <a href="#settings">Open Settings</a>';
    else if(c==='server_not_connected'||c==='selection_required'||c==='server_not_found')m='Google Drive is not connected yet. <a href="#settings">Connect it in Settings</a>, then back up again.';
    else if(c==='not_in_manifest'||c==='approval_required'||c==='consent_required'||c==='not_granted')m='The backup needs your approval. <a href="#settings">Connect Google Drive in Settings</a>, then back up again.';
    else if(c==='offline')m='No connection. Back up again when you are online.';
    else if(c==='blocked_by_policy')m='Your organization blocks this page from writing to Google Drive.';
    else if(c==='tool_error')m='Google Drive refused the file'+(e.message?': '+esc(String(e.message).slice(0,160)):'.');
    else m='Google Drive did not confirm the backup. Check Drive for “'+esc(title)+'” before trying again.';
    wstatus(m,true);
  }).then(function(){working=false;paintToolbar();});
}

/* ---------- word list: swipe a row left to delete, right to bring it into today's review ---------- */
var swipedAt=0,toastTimer=null,toastUndo=null;
function toast(msg,undo){
  var t=$('toast');$('toastMsg').textContent=msg;toastUndo=undo||null;$('toastUndo').hidden=!undo;t.hidden=false;
  clearTimeout(toastTimer);toastTimer=setTimeout(function(){t.hidden=true;toastUndo=null;},6000);
}
function runUndo(){var u=toastUndo;toastUndo=null;clearTimeout(toastTimer);$('toast').hidden=true;if(u)u();}
function listFail(){wstatus('That change could not be saved. Try again.',true);}
function deleteWord(id){
  var w=words.get(id);if(!w)return;if(currentId===id)currentId=null;
  remove(id).catch(listFail);paintList();
  toast('Deleted “'+w.word+'”.',function(){saveNew(id,w).catch(listFail);paintList();});
}
function reviewNow(id){
  var w=words.get(id);if(!w)return;
  var prev={tier:w.tier,due:w.due==null?null:w.due,step:w.step||0},p={due:Date.now(),step:0,held:provenGap(w)},up=w.tier>=4;
  if(up)p.tier=3;
  patch(id,p).catch(listFail);paintList();
  toast('“'+w.word+'” is in today’s review.'+(up?' Now in Recognize.':''),function(){patch(id,prev).catch(listFail);paintList();});
}
(function(){
  var list=$('list'),row=null,pid=null,sx=0,sy=0,dx=0,drag=false,under=null,TH=90;
  function clear(){if(under&&under.parentNode)under.parentNode.removeChild(under);under=null;
    if(row){row.style.transform='';row.classList.remove('sliding');}row=null;pid=null;drag=false;}
  list.addEventListener('pointerdown',function(e){
    var li=e.target.closest('li[data-open]');if(!li||selectMode||e.target.closest('select,input,button'))return;
    if(e.pointerType==='mouse'&&e.button!==0)return;
    row=li;pid=e.pointerId;sx=e.clientX;sy=e.clientY;dx=0;drag=false;});
  list.addEventListener('pointermove',function(e){
    if(!row||e.pointerId!==pid)return;dx=e.clientX-sx;var dy=e.clientY-sy;
    if(!drag){
      if(Math.abs(dx)<10||Math.abs(dx)<Math.abs(dy))return;
      drag=true;row.classList.add('sliding');try{row.setPointerCapture(pid);}catch(_){}
      under=document.createElement('div');under.style.top=row.offsetTop+'px';under.style.height=row.offsetHeight+'px';row.parentNode.appendChild(under);
    }
    var left=dx<0;under.className='under '+(left?'del':'rev')+(Math.abs(dx)>=TH?' go':'');
    // keep the label centred in the strip that is showing, up to a point, so it never hugs the screen edge
    under.innerHTML='<span style="width:'+Math.min(Math.abs(dx),220)+'px">'+(left?'Delete':'Review today')+'</span>';
    row.style.transform='translateX('+dx+'px)';});
  function end(e){
    if(!row||e.pointerId!==pid)return;var id=row.dataset.open,x=dx,was=drag,cancelled=e.type==='pointercancel';clear();
    if(!was)return;swipedAt=Date.now(); // the tap that follows a drag must not open the card
    if(cancelled||Math.abs(x)<TH)return;
    if(x<0)deleteWord(id);else reviewNow(id);}
  list.addEventListener('pointerup',end);list.addEventListener('pointercancel',end);
})();

/* ---------- shell ---------- */
function fmt(n){return n<1000?String(n):n<10000?(Math.floor(n/100)/10)+'k':Math.floor(n/1000)+'k';}
function paintCounts(){var d=loaded?dueList().length:0;$('dueN').textContent=d?(d>99?'99+':d):'';$('allN').textContent=loaded&&words.size?fmt(words.size):'';fitHeader();}
/* The tabs and the Settings button must never run into each other, whatever the phone's text or display size. */
function fitHeader(){
  var b=document.body,h=document.querySelector('header'),g=h.querySelector('.gear'),t=h.querySelectorAll('nav a');b.classList.remove('tight1','tight2','tight3');
  for(var i=1;i<=3;i++){
    if(b.classList.contains('in-setup'))return;
    if(t[t.length-1].getBoundingClientRect().right<=g.getBoundingClientRect().left&&h.scrollWidth<=h.clientWidth)return;
    b.classList.add('tight'+i);}
}
addEventListener('resize',fitHeader);if(document.fonts&&document.fonts.ready)document.fonts.ready.then(fitHeader);
function view(){var v=(location.hash||'').slice(1);return v==='review'||v==='words'||v==='settings'||v==='setup'?v:'lookup';}
function route(){
  var v=view();['lookup','review','words','settings','setup'].forEach(function(n){$('v-'+n).hidden=n!==v;});document.body.classList.toggle('in-setup',v==='setup');fitHeader();
  document.querySelectorAll('nav a').forEach(function(a){if(a.dataset.nav===v)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');});
  if(v==='review')paintReview();
  if(v==='words'){confirmBatch=false;paintList();if(lastBackupAt&&!$('wstatus').textContent)wstatus('Last backup '+day(lastBackupAt)+'.');}
  if(v==='lookup')paintResult();
  if((v==='settings'||v==='setup')&&window.Setup)Setup.paint();
}
function repaint(){paintCounts();if(modalId)paintModal();var v=view();if(v==='lookup')paintResult();if(v==='words')paintList();if(v==='review'&&!session&&!spreading)paintReview();}

document.addEventListener('click',function(e){
  if(e.target.id==='modal'){modalId=null;paintModal();return;}
  var row=e.target.closest('li[data-open]');
  if(row&&Date.now()-swipedAt<450)return;
  if(row&&!e.target.closest('select,input,button,label')){if(selectMode){var ck=row.querySelector('input[type=checkbox]');if(ck){ck.checked=!ck.checked;if(ck.checked)selected.add(row.dataset.open);else selected.delete(row.dataset.open);confirmBatch=false;paintToolbar();}}else{modalId=row.dataset.open;paintModal();}return;}
  var b=e.target.closest('[data-act]');if(!b||b.tagName==='SELECT'||b.tagName==='INPUT')return;var a=b.dataset.act,id=b.dataset.id;
  if(a==='tier'){setTier(id,Number(b.dataset.t));paintResult();paintModal();if(view()==='words')paintList();}
  else if(a==='closecard'){modalId=null;paintModal();}
  else if(/^p(new|more|last|quit|retry|add|word|sent|plain|card|check|pick|next|back)$/.test(a)){passageAct(a,b);}
  else if(a==='undo'){runUndo();}
  else if(a==='rel'){var have=findId(b.dataset.w);
    if(have){modalId=have;paintModal();}
    else{modalId=null;paintModal();if(view()!=='lookup')location.hash='#lookup';$('q').value=b.dataset.w;lookup();}}
  else if(a==='say'){var w=words.get(id);if(tts&&w){var tk=++speakTok,off=function(){if(tk===speakTok)setSpeaking(false);};tts.speak(w.word).then(off,off);}}
  else if(a==='start'){startSession(b.dataset.m);paintReview();}
  else if(a==='spreadopen'){spreadOpen=true;paintReview();}
  else if(a==='spreadclose'){if(!spreading){spreadOpen=false;paintReview();}}
  else if(a==='spreadgo'){spreadRun();}
  else if(a==='style'){style=b.dataset.s;lastSummary='';paintReview();}
  else if(a==='opt'){choose(Number(b.dataset.i));}
  else if(a==='next'){nextItem();}
  else if(a==='bulk'){$('bulk').hidden=!$('bulk').hidden;b.classList.toggle('on',!$('bulk').hidden);}
  else if(a==='bulkgo'){bulkAdd();}
  else if(a==='quit'){session=null;lastSummary='';paintReview();}
  else if(a==='reveal'){if(session){session.revealed=true;paintReview();}}
  else if(a==='grade'){grade(b.dataset.g==='1');}
  else if(a==='check'){checkSentence();}
  else if(a==='write'){if(session){session.writing=true;paintReview();var u=$('use');if(u)try{u.focus();}catch(_){}}}
  else if(a==='selmode'){selectMode=!selectMode;selected.clear();confirmBatch=false;paintList();}
  else if(a==='selall'){var by=visible()[Number(b.dataset.t)],all=by.every(function(p){return selected.has(p[0]);});by.forEach(function(p){if(all)selected.delete(p[0]);else selected.add(p[0]);});confirmBatch=false;paintList();}
  else if(a==='delsel'){if(!selected.size)return;if(confirmBatch)removeSelected();else{confirmBatch=true;paintToolbar();}}
  else if(a==='backup'){backup();}
  else if(a==='more'){expanded[b.dataset.t]=true;paintList();}
  else if(a==='fold'){toggleFold(b.dataset.t);}
  else if(a==='stagepanel'){stageOpen=!stageOpen;paintToolbar();}
  else if(a==='stage'){if(stageFilter.has(b.dataset.s))stageFilter.delete(b.dataset.s);else stageFilter.add(b.dataset.s);paintList();}
  else if(a==='stagereset'){stageFilter.clear();paintList();}
});
document.addEventListener('change',function(e){var s=e.target,a=s.dataset&&s.dataset.act;
  if(a==='move'){setTier(s.dataset.id,Number(s.value));paintList();}
  else if(a==='pick'){if(s.checked)selected.add(s.dataset.id);else selected.delete(s.dataset.id);confirmBatch=false;paintToolbar();}
});
(function(){
  var box=$('review'),sx=0,sy=0,dx=0,card=null,pid=null;
  function free(t){return !t.closest('button,textarea,input,select,a');}
  /* Thumb swipes arc, and often start a little up or down, so the gesture is judged on where the finger
     ends up relative to where it started. Nothing is decided from the first few pixels. */
  var lastY=0,dy=0,dragging=false,moved=false,TH=55;
  function show(c,x){c.style.transform=x?'translateX('+x+'px) rotate('+(x/40)+'deg)':'';
    var r=$('vr'),l=$('vl');if(r)r.style.opacity=x>0?Math.min(1,x/TH):0;if(l)l.style.opacity=x<0?Math.min(1,-x/TH):0;}
  box.addEventListener('pointerdown',function(e){var c=e.target.closest('.swipe');if(!c||!free(e.target)||!session)return;
    card=c;pid=e.pointerId;sx=e.clientX;sy=lastY=e.clientY;dx=dy=0;dragging=moved=false;});
  box.addEventListener('pointermove',function(e){if(!card||e.pointerId!==pid)return;dx=e.clientX-sx;dy=e.clientY-sy;
    if(Math.abs(dx)>8||Math.abs(dy)>8)moved=true;
    if(!dragging&&Math.abs(dx)>10&&Math.abs(dx)>=Math.abs(dy)*0.5){dragging=true;card.classList.add('drag');try{card.setPointerCapture(pid);}catch(_){}}
    if(dragging){if(e.cancelable)e.preventDefault();show(card,dx);}
    else if(Math.abs(dy)>8){window.scrollBy(0,lastY-e.clientY);}
    lastY=e.clientY;});
  function end(e){if(!card||e.pointerId!==pid)return;var c=card,x=dx,y=dy,tap=!moved&&e.type==='pointerup';card=null;pid=null;
    if(session&&Math.abs(x)>=TH&&Math.abs(x)>=Math.abs(y)*0.7){grade(x>0);return;}
    c.classList.remove('drag');show(c,0);
    if(tap&&session&&!session.revealed){session.revealed=true;paintReview();}}
  box.addEventListener('pointerup',end);box.addEventListener('pointercancel',end);
  document.addEventListener('keydown',function(e){
    if(view()==='review'&&pas&&!modalId&&!e.metaKey&&!e.ctrlKey&&!e.altKey){
      if(pas.phase==='check'){if(pas.pick<0&&/^[1-3]$/.test(e.key)){e.preventDefault();pickPassage(Number(e.key)-1);}
        else if(pas.pick>=0&&e.key==='Enter'&&!e.target.closest('button')){e.preventDefault();passageAct('pnext');}}
      else if((e.key==='Enter'||e.key===' ')&&e.target.classList.contains('ps')){e.preventDefault();var n=e.target.dataset.i;passageAct('psent',e.target);var f=document.querySelector('.ps[data-i="'+n+'"]');if(f)f.focus();}
      return;}
    if(view()!=='review'||!session||session.i>=session.queue.length||e.metaKey||e.ctrlKey||e.altKey)return;
    var it=session.item;if(!it)return;
    if(it.answered){if(e.key==='Enter'&&!e.target.closest('button,textarea')){e.preventDefault();nextItem();}return;}
    if(e.target.closest&&e.target.closest('textarea,input,select'))return;
    if(it.kind==='card'){
      if(e.key==='ArrowRight'){e.preventDefault();grade(true);}
      else if(e.key==='ArrowLeft'){e.preventDefault();grade(false);}
      else if((e.key===' '||e.key==='Enter')&&!session.revealed&&!e.target.closest('button')){e.preventDefault();session.revealed=true;paintReview();}
    }else if(it.kind!=='spell'&&/^[1-4]$/.test(e.key)){e.preventDefault();choose(Number(e.key)-1);}
  });
})();
$('askForm').addEventListener('submit',function(e){e.preventDefault();lookup();});
$('filter').addEventListener('input',paintList);
// A phone can drop the click from a tap made right after a swipe, so Undo also answers the finger lifting.
$('toastUndo').addEventListener('pointerup',function(e){if(e.pointerType!=='mouse')runUndo();});
$('bulkPhoto').addEventListener('change',function(e){readPhoto(e.target.files&&e.target.files[0]);});
document.addEventListener('input',function(e){var t=e.target;if(t.id!=='spellIn'||!session||!session.item||!session.item.target)return;
  var v=t.value.toLowerCase().replace(/[^a-z]/g,'').slice(0,slots(session.item.target));if(v!==t.value)t.value=v;var hv=$('hangView');if(hv)hv.innerHTML=hangHtml(session.item.target,v);});
document.addEventListener('submit',function(e){if(e.target.id==='spellForm'){e.preventDefault();checkSpell();}});
window.addEventListener('hashchange',function(){modalId=null;paintModal();route();});
document.addEventListener('keydown',function(e){if(e.key==='Escape'&&modalId){modalId=null;paintModal();}
  if((e.key==='Enter'||e.key===' ')&&e.target.classList&&e.target.classList.contains('fold')){e.preventDefault();toggleFold(e.target.dataset.t);}});
/* Microphone: one button. Tap to start and tap again to finish, or hold while speaking and let go to finish.
   Finishing looks the word up straight away. */
(function(){
  var mic=$('mic'),HOLD=350,downAt=0,wasOn=false,pressed=false,starting=false;
  function start(){
    if(!dictation||listening||starting)return;starting=true;micHeard=false;
    dictation.start().then(function(){starting=false;},function(e){starting=false;var c=e&&e.code;if(c==='cancelled')return;status(c==='not_granted'?'Word Ledger may not use the microphone. Allow it in this phone’s Settings, under Apps, Word Ledger, Permissions.':c==='offline'?'Speech needs a connection right now.':c==='no_speech'?'Nothing was heard. Tap the microphone and say the word.':'The microphone did not start. Try again.',true);});
  }
  function stopAndLookup(){
    if(!dictation)return;
    var after=function(){if(!micHeard&&clean($('q').value)){micHeard=true;lookup();}};
    dictation.stop().then(after,after);
  }
  mic.addEventListener('pointerdown',function(){if(!dictation)return;pressed=true;downAt=Date.now();wasOn=listening||starting;if(!wasOn)start();});
  function up(){if(!pressed)return;pressed=false;if(!wasOn&&Date.now()-downAt>=HOLD)stopAndLookup();}
  mic.addEventListener('pointerup',up);mic.addEventListener('pointercancel',up);mic.addEventListener('pointerleave',up);
  mic.addEventListener('click',function(){
    if(!dictation)return;
    if(wasOn){wasOn=false;stopAndLookup();}      // tap while listening: finish
    else if(!listening&&!starting)start(); // keyboard activation, or the press could not start it
  });
  mic.addEventListener('contextmenu',function(e){e.preventDefault();});
})();

route();paintCounts();
/* ---------- the app around the page ---------- */
mcp=Drive.mcp;
tts={speak:function(t){return Host.call('ttsSpeak',{text:t});}};
Host.on('tts',function(s){setSpeaking(s.state==='speaking');});
/* Speech to text. stop() settles once the last words are in, so the page can look them up. */
function onSpeech(){
  var stopWait=null,state='idle';
  function idle(){if(stopWait){var f=stopWait;stopWait=null;f();}}
  dictation={start:function(){return Host.call('sttStart',{}).then(function(){if(state==='idle')state='starting';});},
    stop:function(){if(state==='idle')return Promise.resolve();return new Promise(function(res){stopWait=res;setTimeout(idle,3000);Host.call('sttStop',{}).catch(idle);});}};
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
Host.on('theme',function(p){document.documentElement.dataset.theme=p.dark?'dark':'light';});
Host.on('incoming',function(p){
  var t=String(p.text||'').replace(/\s+/g,' ').trim();if(!t||view()==='setup')return;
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
