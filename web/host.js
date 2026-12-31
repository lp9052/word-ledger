/* The only file that knows which system the app runs on. Everything above it talks to `Host`.
   Android injects `AndroidHost.call(id, method, json)`; iOS and Mac can inject the same shape later.
   Without a native side (a plain browser, for development) a small fallback is used. */
(function(){
'use strict';
var native=window.AndroidHost||null,seq=0,waiting={},listeners={};
function err(code,message,extra){return Object.assign({code:code,message:message||''},extra||{});}
function emit(name,p){(listeners[name]||[]).forEach(function(f){try{f(p||{});}catch(e){console.error(e);}});}
window.__host={
  reply:function(id,ok,v){var w=waiting[id];if(!w)return;delete waiting[id];if(ok)w.res(v);else w.rej(err(v&&v.code||'error',v&&v.message,v));},
  event:emit,
  /* The system back button. Returns true when the page used it. */
  back:function(){return !!(Host.onBack&&Host.onBack());}
};
function call(method,args,signal){
  if(!native)return browser(method,args||{},signal);
  return new Promise(function(res,rej){var id=++seq;waiting[id]={res:res,rej:rej};
    if(signal){if(signal.aborted){delete waiting[id];rej(err('cancelled'));return;}
      signal.addEventListener('abort',function(){if(waiting[id]){delete waiting[id];native.call(0,'cancel',JSON.stringify({id:id}));rej(err('cancelled'));}});}
    native.call(id,method,JSON.stringify(args||{}));});
}
/* Development fallback. Keys live in memory only and are gone after a reload. */
var mem={};
function browser(method,a,signal){
  if(method==='info')return Promise.resolve({platform:'browser',version:'dev'});
  if(method==='secretSet'){mem[a.name]={value:a.value,host:a.host};return Promise.resolve({});}
  if(method==='secretHas')return Promise.resolve({has:!!mem[a.name]});
  if(method==='secretClear'){delete mem[a.name];return Promise.resolve({});}
  if(method==='http'){var h=Object.assign({},a.headers||{});if(a.secret&&mem[a.secret.name])h[a.secret.header]=(a.secret.prefix||'')+mem[a.secret.name].value;
    if(/anthropic\.com/.test(a.url))h['anthropic-dangerous-direct-browser-access']='true';
    return fetch(a.url,{method:a.method||'GET',headers:h,body:a.body,signal:signal}).then(function(r){return r.text().then(function(t){return {status:r.status,body:t};});},function(e){throw err(e.name==='AbortError'?'cancelled':'offline',e.message);});}
  if(method==='ttsSpeak'){return new Promise(function(res,rej){var s=window.speechSynthesis;if(!s){rej(err('unavailable'));return;}s.cancel();var u=new SpeechSynthesisUtterance(a.text);u.lang='en-US';u.onstart=function(){emit('tts',{state:'speaking'});};u.onend=u.onerror=function(){emit('tts',{state:'idle'});res({});};s.speak(u);});}
  if(method==='saveFile'){var l=document.createElement('a');l.href=URL.createObjectURL(new Blob([a.text],{type:a.mime}));l.download=a.name;l.click();return Promise.resolve({saved:true});}
  if(method==='snapshotWrite')return Promise.resolve({});
  if(method==='snapshotRead')return Promise.resolve({text:''});
  return Promise.reject(err('unavailable','Not available in a browser.'));
}
var Host=window.Host={native:!!native,call:call,error:err,on:function(n,f){(listeners[n]=listeners[n]||[]).push(f);},onBack:null,
  http:function(o,signal){return call('http',o,signal);}};
})();
