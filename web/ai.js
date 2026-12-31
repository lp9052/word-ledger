/* One function, `ask(text, {modelTier, images, signal})`, over whichever AI service the user connected.
   Keys never come back out of the system's secure storage: requests name the key and the native side adds it. */
(function(){
'use strict';
var cfg=null; // {provider, base, main, quick, models:[...]}
function strip(u){return String(u||'').trim().replace(/\/+$/,'');}
function b64(blob){return new Promise(function(res,rej){var r=new FileReader();r.onload=function(){res(String(r.result).split(',')[1]);};r.onerror=function(){rej(Host.error('bad_image'));};r.readAsDataURL(blob);});}
function pictures(list){return Promise.all((list||[]).map(function(b){return b64(b).then(function(d){return {type:/^image\/(png|jpeg|gif|webp)$/.test(b.type)?b.type:'image/jpeg',data:d};});}));}
/* Newest first by the version number in the name, leaving out previews and special-purpose models. */
function newest(models,re){var v=function(m){var x=/(\d+(?:\.\d+)?)/.exec(m);return x?parseFloat(x[1]):0;};
  var a=models.filter(function(m){return re.test(m)&&!/preview|exp|image|audio|tts|live|embed|realtime|transcribe|search|codex|robotics|computer/i.test(m);});
  a.sort(function(x,y){return v(y)-v(x)||x.length-y.length;});return a[0]||'';}
var P={
  claude:{name:'Claude',host:'https://api.anthropic.com',secret:{name:'ai-claude',header:'x-api-key'},keyUrl:'https://platform.claude.com/settings/keys',hint:'Recommended. The same AI that wrote your current cards.',
    headers:{'anthropic-version':'2023-06-01','content-type':'application/json'},
    list:function(j){return (j.data||[]).map(function(m){return m.id;});},listPath:'/v1/models?limit=100',
    pick:function(ms){return {main:ms.indexOf('claude-opus-5-6')>=0?'claude-opus-5-6':newest(ms,/opus/)||ms[0]||'',quick:ms.indexOf('claude-haiku-5-5')>=0?'claude-haiku-5-5':newest(ms,/haiku/)||ms[0]||''};},
    request:function(model,text,pics){var c=pics.map(function(p){return {type:'image',source:{type:'base64',media_type:p.type,data:p.data}};}).concat([{type:'text',text:text}]);
      var body={model:model,max_tokens:16000,messages:[{role:'user',content:c}]};
      if(/^claude-(opus|sonnet|haiku|fable|mythos)-5/.test(model))body.output_config={effort:'medium'};
      return {path:'/v1/messages',body:body};},
    read:function(j){if(j.stop_reason==='refusal')throw Host.error('refused','Claude declined this one');
      if(j.stop_reason==='max_tokens')throw Host.error('bad_reply','the reply was cut off');
      return {text:(j.content||[]).filter(function(b){return b.type==='text';}).map(function(b){return b.text;}).join(''),model:j.model};}},
  gemini:{name:'Gemini',host:'https://generativelanguage.googleapis.com',secret:{name:'ai-gemini',header:'x-goog-api-key'},keyUrl:'https://aistudio.google.com/apikey',hint:'Google’s AI. Uses a key from Google AI Studio.',
    headers:{'content-type':'application/json'},listPath:'/v1beta/models?pageSize=1000',
    list:function(j){return (j.models||[]).filter(function(m){return (m.supportedGenerationMethods||[]).indexOf('generateContent')>=0&&/gemini/.test(m.name);}).map(function(m){return m.name.replace(/^models\//,'');});},
    pick:function(ms){return {main:newest(ms,/-pro/)||newest(ms,/-flash/)||ms[0]||'',quick:newest(ms,/-flash/)||ms[0]||''};},
    request:function(model,text,pics){return {path:'/v1beta/models/'+encodeURIComponent(model)+':generateContent',body:{contents:[{role:'user',parts:pics.map(function(p){return {inline_data:{mime_type:p.type,data:p.data}};}).concat([{text:text}])}]}};},
    read:function(j){var c=j.candidates&&j.candidates[0];if(!c||!c.content||!c.content.parts)throw Host.error('refused','no answer came back'+(c&&c.finishReason?' ('+c.finishReason+')':''));
      return {text:c.content.parts.filter(function(p){return p.text&&!p.thought;}).map(function(p){return p.text;}).join(''),model:j.modelVersion};}},
  other:{name:'Other',host:'https://api.openai.com/v1',editable:true,secret:{name:'ai-other',header:'authorization',prefix:'Bearer '},keyUrl:'https://platform.openai.com/api-keys',hint:'OpenAI, or any service or home server that speaks the same language, such as Ollama.',
    headers:{'content-type':'application/json'},listPath:'/models',
    list:function(j){return (j.data||[]).map(function(m){return m.id;});},
    pick:function(ms){return {main:newest(ms,/^gpt-[\d.]+$/)||ms[0]||'',quick:newest(ms,/^gpt-[\d.]+-mini$/)||newest(ms,/^gpt-[\d.]+$/)||ms[0]||''};},
    request:function(model,text,pics){return {path:'/chat/completions',body:{model:model,messages:[{role:'user',content:pics.length?pics.map(function(p){return {type:'image_url',image_url:{url:'data:'+p.type+';base64,'+p.data}};}).concat([{type:'text',text:text}]):text}]}};},
    read:function(j){var c=j.choices&&j.choices[0];if(!c||!c.message)throw Host.error('bad_reply','no answer came back');return {text:String(c.message.content||''),model:j.model};}}
};
function failure(r){var m='';try{var j=JSON.parse(r.body);m=String(j.error&&(j.error.message||j.error)||j.message||'');}catch(_){}
  var s=r.status,code=s===401||s===403||/api key not valid/i.test(m)?'not_granted':/credit|billing|insufficient_quota|exceeded your current quota/i.test(m)?'no_credit':s===429?'rate_limited':s===404?'no_model':s>=500?'overloaded':'error';
  return Host.error(code,m||'HTTP '+s,{status:s});}
function send(p,base,path,body,signal){
  return Host.http({url:strip(base)+path,method:body?'POST':'GET',headers:p.headers,body:body?JSON.stringify(body):undefined,secret:p.secret},signal).then(function(r){
    if(r.status<200||r.status>299)throw failure(r);
    try{return JSON.parse(r.body);}catch(_){throw Host.error('bad_reply','the service did not answer in the expected form');}});}
function run(c,model,text,pics,signal){var p=P[c.provider],q=p.request(model,text,pics);
  return send(p,c.base||p.host,q.path,q.body,signal).then(function(j){var o=p.read(j);if(!o.text.trim())throw Host.error('bad_reply','the reply was empty');return {text:o.text,modelApplied:o.model||model};});}
function ask(text,o){o=o||{};if(!cfg)return Promise.reject(Host.error('not_granted','No AI is connected'));
  var c=cfg;return pictures(o.images).then(function(pics){return run(c,o.modelTier==='quick'?c.quick||c.main:c.main,text,pics,o.signal);});}
ask.limits=function(){return Promise.resolve({images:true});};
window.AI={providers:P,ask:ask,
  current:function(){return cfg;},
  load:function(){return Store.kv.get('ai').then(function(c){if(!c||!P[c.provider])return null;
    return Host.call('secretHas',{name:P[c.provider].secret.name}).then(function(h){cfg=h.has||c.provider==='other'?c:null;return cfg;});});},
  /* Saves the key, checks it by listing models, then asks one tiny question, so a key without credit is caught here. */
  connect:function(provider,key,base){
    var p=P[provider],b=p.editable?strip(base)||p.host:p.host,u;
    try{u=new URL(b);}catch(_){return Promise.reject(Host.error('bad_address','That address is not a web address.'));}
    if(!/^https?:$/.test(u.protocol))return Promise.reject(Host.error('bad_address','That address is not a web address.'));
    var old=cfg,had=null,step=Host.call('secretHas',{name:p.secret.name}).then(function(h){had=h.has;});
    if(key)step=step.then(function(){return Host.call('secretSet',{name:p.secret.name,value:key,host:u.host});});
    var c={provider:provider,base:p.editable?b:'',main:'',quick:'',models:[]};
    return step.then(function(){if(!key&&!had&&provider!=='other')throw Host.error('no_key','Paste a key first.');return send(p,b,p.listPath);}).then(function(j){
      c.models=p.list(j).filter(Boolean);if(!c.models.length)throw Host.error('no_model','No models came back from that service.');
      var same=old&&old.provider===provider&&old.base===c.base,d=p.pick(c.models);
      c.main=same&&c.models.indexOf(old.main)>=0?old.main:d.main;c.quick=d.quick;
      return run(c,c.quick,'Reply with the single word: ready',[]);
    }).then(function(){cfg=c;return Store.kv.set('ai',c);},function(e){
      // A new key that did not work is not kept, unless it only lacks credit or the service is busy.
      if(key&&(e.code==='not_granted'))return Host.call('secretClear',{name:p.secret.name}).then(function(){if(old&&old.provider===provider)cfg=null;throw e;});throw e;}).then(function(){return cfg;});},
  setModel:function(m){if(cfg){cfg.main=m;return Store.kv.set('ai',cfg);}},
  disconnect:function(){var p=cfg&&P[cfg.provider];cfg=null;return Promise.resolve(p&&Host.call('secretClear',{name:p.secret.name})).then(function(){return Store.kv.set('ai',null);});},
  explain:function(e){var c=e&&e.code;return c==='not_granted'?'That key was refused. Copy it again, whole, and paste it here.':c==='no_credit'?'The key works, but the account behind it has no credit. Add credit on the service’s website, then connect again.':
    c==='offline'?'No connection. Check the internet and try again.':c==='rate_limited'?'The service is limiting requests right now. Wait a minute and try again.':c==='overloaded'?'The service is busy. Try again in a minute.':(e&&e.message)||'That did not work. Try again.';}
};
})();
