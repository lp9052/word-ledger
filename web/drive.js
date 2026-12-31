/* Google Drive: one folder the app makes for itself, a dated spreadsheet for each manual backup, and one sync file
   that keeps devices the same and brings the list back on a new one. The app can only see files it created. */
(function(){
'use strict';
var FOLDER='Word Ledger Backups',SYNC='word-ledger-sync.json',API='https://www.googleapis.com';
var st={connected:false,email:'',folderId:'',syncId:'',lastSync:0,error:''},subs=[],running=null,again=false,timer=null;
function save(){subs.forEach(function(f){f(st);});return Store.kv.set('drive',st);}
function req(method,path,body,type){
  return Host.http({url:API+path,method:method,headers:body!=null?{'content-type':type||'application/json'}:{},body:body!=null?(typeof body==='string'?body:JSON.stringify(body)):undefined,google:true}).then(function(r){
    if(r.status>=200&&r.status<300)return r.body;
    var m='';try{m=JSON.parse(r.body).error.message;}catch(_){}
    throw Host.error(r.status===401?'needs_reauth':r.status===404?'missing':r.status===429||r.status>=500?'busy':'tool_error',m||'HTTP '+r.status);});}
function json(t){return JSON.parse(t);}
function q(s){return encodeURIComponent(s);}
function find(query){return req('GET','/drive/v3/files?pageSize=10&orderBy=createdTime&fields='+q('files(id,name)')+'&q='+q(query+' and trashed=false')).then(json).then(function(j){return j.files&&j.files[0]?j.files[0].id:'';});}
function folder(){if(st.folderId)return Promise.resolve(st.folderId);
  return find("mimeType='application/vnd.google-apps.folder' and name='"+FOLDER+"'").then(function(id){return id||req('POST','/drive/v3/files?fields=id',{name:FOLDER,mimeType:'application/vnd.google-apps.folder'}).then(json).then(function(f){return f.id;});})
    .then(function(id){st.folderId=id;save();return id;});}
function create(name,mime,text,parent){var b='wl'+Date.now().toString(36)+Math.random().toString(36).slice(2);
  return req('POST','/upload/drive/v3/files?uploadType=multipart&fields='+q('id,webViewLink'),
    '--'+b+'\r\ncontent-type: application/json; charset=UTF-8\r\n\r\n'+JSON.stringify({name:name,mimeType:mime,parents:[parent]})+'\r\n--'+b+'\r\ncontent-type: '+mime+'; charset=UTF-8\r\n\r\n'+text+'\r\n--'+b+'--','multipart/related; boundary='+b).then(json);}
/* Someone may have deleted the folder or the sync file: forget them and make new ones, once. */
function forgiving(op){return op().catch(function(e){if(e.code!=='missing')throw e;st.folderId='';st.syncId='';return op();});}
function trashed(id){return req('GET','/drive/v3/files/'+q(id)+'?fields=trashed').then(json).then(function(f){if(f.trashed)throw Host.error('missing');});}
function backupFile(name,text){return forgiving(function(){return folder().then(function(id){return trashed(id).then(function(){return create(name,'text/csv',text,id);});});});}
function once(){return forgiving(function(){
  return Promise.resolve(st.syncId||folder().then(function(id){return find("name='"+SYNC+"' and '"+id+"' in parents");})).then(function(id){
    if(!id)return Promise.resolve({changed:0,behind:Store.all().length>0});
    return trashed(id).then(function(){return req('GET','/drive/v3/files/'+q(id)+'?alt=media');}).then(function(t){st.syncId=id;var o;
      try{o=json(t);}catch(_){throw Host.error('tool_error','The sync file in Drive is damaged. Delete “'+SYNC+'” there and sync again.');}
      return Store.merge(o&&o.recs||[]);});
  }).then(function(r){
    if(!r.behind)return r;var text=Store.exportText();
    return (st.syncId?req('PATCH','/upload/drive/v3/files/'+q(st.syncId)+'?uploadType=media&fields=id',text,'application/json'):folder().then(function(id){return create(SYNC,'application/json',text,id);}).then(function(f){st.syncId=f.id;})).then(function(){return r;});
  });});}
function sync(){
  if(!st.connected)return Promise.reject(Host.error('server_not_connected'));
  if(running){again=true;return running;}
  clearTimeout(timer);timer=null;
  running=once().then(function(r){st.lastSync=Date.now();st.error='';return r;},function(e){st.error=Drive.explain(e);throw e;})
    .finally(function(){running=null;save();if(again){again=false;later(5000);}});
  return running;}
function later(ms){if(st.connected&&!timer)timer=setTimeout(function(){timer=null;sync().catch(function(){});},ms);}
var Drive=window.Drive={
  FOLDER:FOLDER,state:function(){return st;},onState:function(f){subs.push(f);},
  load:function(){return Store.kv.get('drive').then(function(v){if(v)Object.assign(st,v);
    Store.onChange(function(){later(45000);});
    Host.on('pause',function(){if(timer)sync().catch(function(){});});
    Host.on('resume',function(){if(Date.now()-st.lastSync>600000)later(1500);});
    later(1500);return st;});},
  connect:function(){return Host.call('googleConnect',{}).then(function(){st.connected=true;st.error='';
    return req('GET','/drive/v3/about?fields='+q('user(emailAddress)')).then(json).then(function(j){st.email=j.user&&j.user.emailAddress||'';},function(e){if(e.code==='tool_error'){st.connected=false;throw e;}});
  }).then(function(){return save();}).then(sync);},
  disconnect:function(){clearTimeout(timer);timer=null;st={connected:false,email:'',folderId:'',syncId:'',lastSync:0,error:''};return Host.call('googleDisconnect',{}).catch(function(){}).then(save);},
  sync:sync,
  explain:function(e){var c=e&&e.code;return c==='not_registered'?'Google does not know this app yet. Do the one-time Google step in the setup guide, wait five minutes, and try again.':
    c==='needs_reauth'||c==='not_granted'?'Google needs you to sign in again. Press Connect.':c==='cancelled'?'Google did not finish connecting. If you did not cancel it, do the one-time Google step in the setup guide first.':c==='offline'?'No connection. It will sync when you are back online.':c==='busy'?'Google Drive is busy. It will try again.':
    c==='unavailable'?'Google sign-in is not available on this device.':(e&&e.message)||'Google Drive did not answer. Try again.';},
  /* The shape the page's own backup code expects. */
  mcp:{callTool:function(server,tool,a){
    if(!st.connected)return Promise.reject(Host.error('server_not_connected'));
    return backupFile(a.title,a.textContent).then(function(f){save();return {payload:{id:f.id,url:f.webViewLink}};},function(e){throw e.code==='missing'?Host.error('tool_error',e.message):e;});}}
};
})();
