/* Words and small settings, kept on the device. No interface code in here: a record is {k, u, d} or {k, u, x:1},
   where k is a path such as "words/abate", u is when it last changed, d is the data and x marks a deletion.
   Merging two copies keeps the newer record for each path, so any two devices end up the same. The one exception: a
   plain dictionary card never replaces the full card for the same word, which is restamped as the newest instead. */
(function(){
'use strict';
var recs=new Map(),idb=null,subs=[],snapTimer=null,changeSubs=[];
function open(){return new Promise(function(res,rej){var r=indexedDB.open('word-ledger',1);
  r.onupgradeneeded=function(){r.result.createObjectStore('recs',{keyPath:'k'});r.result.createObjectStore('kv');};
  r.onsuccess=function(){res(r.result);};r.onerror=function(){rej(r.error);};});}
function tx(name,mode,fn){return new Promise(function(res,rej){var t=idb.transaction(name,mode),out=fn(t.objectStore(name));
  t.oncomplete=function(){res(out&&out.result);};t.onerror=t.onabort=function(){var e=t.error||{};rej(Host.error(e.name==='QuotaExceededError'?'quota_exceeded':'storage',e.message));};});}
function put(list){return list.length?tx('recs','readwrite',function(s){list.forEach(function(r){s.put(r);});}):Promise.resolve();}
function clone(v){return JSON.parse(JSON.stringify(v));}
function stamp(k){var o=recs.get(k);return Math.max(Date.now(),o?o.u+1:0);}
function poorer(a,b){return !!(a.d&&b.d&&a.k.indexOf('words/')===0&&a.d.lite&&!b.d.lite&&(a.d.reviews||0)<=(b.d.reviews||0));}
function snapshotOf(){var docs=[];recs.forEach(function(r){if(!r.x&&r.k.indexOf('words/')===0)docs.push({id:r.k.slice(6),data:function(){return clone(r.d);}});});return {docs:docs,metadata:{fromCache:false}};}
function fire(){clearTimeout(snapTimer);snapTimer=setTimeout(function(){var s=snapshotOf();subs.forEach(function(f){f(s);});},60);}
function local(rec){recs.set(rec.k,rec);if(rec.k.indexOf('words/')===0)fire();
  return put([rec]).then(function(){if(rec.k!=='meta/backup')changeSubs.forEach(function(f){f();});});}
function doc(k){return {
  set:function(d){return local({k:k,u:stamp(k),d:clone(d)});},
  update:function(p){var o=recs.get(k);if(!o||o.x)return Promise.reject(Host.error('not_found'));return local({k:k,u:stamp(k),d:Object.assign({},o.d,clone(p))});},
  delete:function(){return local({k:k,u:stamp(k),x:1});},
  get:function(){var o=recs.get(k),has=!!o&&!o.x;return Promise.resolve({exists:has,data:function(){return has?clone(o.d):undefined;}});}
};}
var Store=window.Store={
  /* Loads everything. If the database is empty but a snapshot file exists (a new phone, restored), uses that. */
  ready:open().then(function(d){idb=d;return tx('recs','readonly',function(s){return s.getAll();});}).then(function(all){
    all.forEach(function(r){recs.set(r.k,r);});
    if(all.length)return;
    return Host.call('snapshotRead',{}).then(function(r){if(r&&r.text)return Store.merge(JSON.parse(r.text).recs||[]);}).catch(function(e){console.error('snapshot',e);});
  }),
  db:{collection:function(c){return {doc:function(id){return doc(c+'/'+id);},onSnapshot:function(cb){subs.push(cb);cb(snapshotOf());}};},doc:doc},
  onChange:function(f){changeSubs.push(f);},
  all:function(){return Array.from(recs.values());},
  count:function(){var n=0;recs.forEach(function(r){if(!r.x&&r.k.indexOf('words/')===0)n++;});return n;},
  get:function(k){var o=recs.get(k);return o&&!o.x?clone(o.d):null;},
  /* Newer wins. Returns {changed, behind}: how many records this device took, and whether the other copy lacks any of ours. */
  merge:function(list,revive){
    var take=[],kept=[],theirs={},behind=false;
    list.forEach(function(r){if(!r||typeof r.k!=='string'||!/^(words|meta)\/[^\/]+$/.test(r.k)||typeof r.u!=='number'||!(r.x||r.d&&typeof r.d==='object'))return;
      if(r.k.indexOf('words/')===0&&!r.x&&typeof r.d.word!=='string')return;
      theirs[r.k]=r.u;var o=recs.get(r.k);
      if(revive&&o&&o.x&&!r.x)take.push({k:r.k,u:stamp(r.k),d:clone(r.d)});
      else if(o&&poorer(o,r))take.push({k:r.k,u:Math.max(o.u+1,r.u),d:clone(r.d)});
      else if(o&&poorer(r,o)){if(r.u>=o.u)kept.push({k:o.k,u:r.u+1,d:o.d});}
      else if(!o||r.u>o.u)take.push(r.x?{k:r.k,u:r.u,x:1}:{k:r.k,u:r.u,d:clone(r.d)});});
    take.concat(kept).forEach(function(r){recs.set(r.k,r);});
    recs.forEach(function(r){if(theirs[r.k]===undefined||theirs[r.k]<r.u)behind=true;});
    return put(take.concat(kept)).then(function(){if(take.length)fire();return {changed:take.filter(function(r){return r.k.indexOf('words/')===0;}).length,behind:behind};});
  },
  exportText:function(){return JSON.stringify({app:'word-ledger',v:1,at:Date.now(),recs:Store.all()});},
  importText:function(t){var o;try{o=JSON.parse(t);}catch(_){return Promise.reject(Host.error('bad_file','That file is not a Word Ledger copy.'));}
    if(!o||o.app!=='word-ledger'||!Array.isArray(o.recs))return Promise.reject(Host.error('bad_file','That file is not a Word Ledger copy.'));
    return Store.merge(o.recs,true).then(function(r){if(r.changed)changeSubs.forEach(function(f){f();});return r;});},
  kv:{get:function(k){return Store.ready.then(function(){return tx('kv','readonly',function(s){return s.get(k);});});},
      set:function(k,v){return Store.ready.then(function(){return tx('kv','readwrite',function(s){s.put(v,k);});});}}
};
/* A plain copy next to the database, which Android's own phone backup includes. */
var fileTimer=null;
function writeCopy(){clearTimeout(fileTimer);fileTimer=null;Host.call('snapshotWrite',{text:Store.exportText()}).catch(function(e){console.error('snapshot',e);});}
Store.onChange(function(){if(!fileTimer)fileTimer=setTimeout(writeCopy,8000);});
Host.on('pause',function(){if(fileTimer)writeCopy();});
})();
