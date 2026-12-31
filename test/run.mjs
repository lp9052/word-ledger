import http from 'http';import fs from 'fs';import path from 'path';import {createRequire} from 'module';
const require=createRequire(process.env.NODE_HOME_DIR||import.meta.url);const puppeteer=require('puppeteer-core');
const WEB=process.env.WEB||new URL('../web',import.meta.url).pathname,COPY=process.env.COPY,SHOT=process.env.SHOTS||'/tmp/word-ledger-shots/';fs.mkdirSync(SHOT,{recursive:true});
const types={html:'text/html',js:'text/javascript',css:'text/css',json:'application/json',woff2:'font/woff2'};
const srv=http.createServer((q,r)=>{const p=path.join(WEB,decodeURIComponent(q.url.split('?')[0]).replace(/\/$/,'/index.html'));fs.readFile(p,(e,b)=>{if(e){r.writeHead(404);r.end();return}r.writeHead(200,{'content-type':types[p.split('.').pop()]||'','content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self' data: blob:; connect-src 'self'"});r.end(b)})}).listen(0);
const base='http://localhost:'+srv.address().port+'/';
let fails=0,n=0;const ok=(c,m,x)=>{n++;if(!c)fails++;console.log((c?'ok   ':'FAIL ')+m+(c||x===undefined?'':' -> '+JSON.stringify(x)))};
// ---- fake device ----
const drive={files:new Map(),seq:0};
function mkDevice(){return {secrets:{},snap:'',calls:[],saved:[],ai:{mode:'ok'},google:'ok'}}
function driveApi(a){const u=new URL(a.url),m=a.method,id=(u.pathname.match(/files\/([^/]+)$/)||[])[1],J=o=>({status:200,body:JSON.stringify(o)});
 if(u.pathname.endsWith('/about'))return J({user:{emailAddress:'me@example.com'}});
 if(m==='POST'){const f={id:'f'+(++drive.seq)};if(u.pathname.startsWith('/upload')){const b=a.headers['content-type'].split('boundary=')[1],p=a.body.split('--'+b);Object.assign(f,JSON.parse(p[1].split('\r\n\r\n')[1]));f.text=p[2].slice(p[2].indexOf('\r\n\r\n')+4).replace(/\r\n$/,'')}else Object.assign(f,JSON.parse(a.body));drive.files.set(f.id,f);return J({id:f.id,webViewLink:'https://drive.google.com/file/d/'+f.id})}
 if(id){const f=drive.files.get(id);if(!f)return {status:404,body:'{"error":{"message":"not found"}}'};if(m==='PATCH'){f.text=a.body;return J({id})}if(u.searchParams.get('alt'))return {status:200,body:f.text};return J({trashed:!!f.trashed})}
 const q=u.searchParams.get('q'),nm=q.match(/name='([^']+)'/)[1];return J({files:[...drive.files.values()].filter(f=>f.name===nm&&!f.trashed).map(f=>({id:f.id,name:f.name}))})}
function aiReply(d,text){
 if(/single word: ready/.test(text))return 'ready';
 if(/opened one page/.test(text)){const s=JSON.parse(text.match(/numbered from 0:\n(.*)\n/)[1]),w=JSON.parse(text.match(/meaning on their card:\n(.*)\n/)[1]);
  return JSON.stringify({where:'A scene.',sentences:s.map(x=>({skeleton:[x.text.split(' ')[0]],structure:'Plain sentence',how:'Read on.',plain:'Plain '+x.n,misread:['wrong a','wrong b']})),words:w.map(x=>({id:x.id,same:true,here:'means here',clue:'a clue',zh:'意思',wrong:['w1','w2']})),extra:[],notice:'Notice this.'})}
 if(/JSON array of lowercase/.test(text))return '["abide","zeal"]';
 if(/learner wrote/.test(text))return 'Correct and natural.';
 const q=JSON.parse(text.match(/looked up: (.*)\n/)[1]),hit=JSON.parse(text.match(/looked-up form: (.*)\n/)[1]),b=JSON.parse(text.match(/inflection: (.*)\n/)[1]);const e=b||hit;if(!e)return '{"valid":false}';
 const basis=(e.def||e.zh).split('\n')[0];return 'Sure: '+JSON.stringify({valid:true,word:e.word,forms:[{form:e.word,pos:'adj.'}],ipa:'/x/',definition:'Described plainly for testing',zh:'测试的',zhDef:'测试句子。',example:'The visitor at the old stone gate seemed '+e.word+' to everyone who passed that day.',exampleZh:'例句。',field:'general',tier:2,tierReason:'You will meet it.',basis})}
async function device(browser,dev,opts={}){const ctx=await browser.createBrowserContext(),page=await ctx.newPage();await page.setViewport({width:412,height:opts.h||892,deviceScaleFactor:2,isMobile:true,hasTouch:true});if(opts.dark)await page.emulateMediaFeatures([{name:'prefers-color-scheme',value:'dark'}]);
 page.errors=[];page.on('pageerror',e=>page.errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&!/lookup failed/.test(m.text()))page.errors.push(m.text())});
 await page.exposeFunction('__native',async(id,method,json)=>{const a=JSON.parse(json);dev.calls.push(method);let r,e;
  const H=()=>{const u=new URL(a.url);if(a.google){if(dev.offline)throw{code:'offline'};return driveApi(a)}
   if(dev.offline)throw{code:'offline'};const sec=dev.secrets[a.secret.name];if(!sec||sec.host!==u.host)return {status:401,body:'{"error":{"message":"no key"}}'};if(sec.value==='bad')return {status:401,body:'{"error":{"message":"invalid x-api-key"}}'};
   if(u.pathname.endsWith('/models'))return {status:200,body:JSON.stringify(u.host.includes('google')?{models:[{name:'models/gemini-3.5-pro',supportedGenerationMethods:['generateContent']},{name:'models/gemini-3.5-flash',supportedGenerationMethods:['generateContent']},{name:'models/gemini-4-pro-preview',supportedGenerationMethods:['generateContent']}]}:u.host.includes('anthropic')?{data:[{id:'claude-opus-5-6'},{id:'claude-haiku-5-5'},{id:'claude-sonnet-5-6'}]}:{data:[{id:'gpt-5.5'},{id:'gpt-5.5-mini'},{id:'gpt-4o'}]})};
   if(sec.value==='poor')return {status:400,body:'{"error":{"message":"Your credit balance is too low"}}'};
   const b=JSON.parse(a.body);dev.lastBody=b;dev.lastUrl=a.url;
   if(dev.ai.mode==='429')return {status:429,body:'{"error":{"message":"slow down"}}'};
   if(b.contents){const t=b.contents[0].parts.at(-1).text;return {status:200,body:JSON.stringify({modelVersion:'gemini-3.5-pro',candidates:[{content:{parts:[{text:aiReply(dev,t)}]}}]})}}
   const c=b.messages[0].content,t=typeof c==='string'?c:c.at(-1).text;if(u.host.includes('anthropic'))return {status:200,body:JSON.stringify({model:b.model,stop_reason:'end_turn',content:[{type:'thinking',thinking:''},{type:'text',text:aiReply(dev,t)}]})};
   return {status:200,body:JSON.stringify({model:b.model,choices:[{message:{content:aiReply(dev,t)}}]})}};
  try{switch(method){case'info':r={platform:'android',version:'1.0',speech:true};break;case'secretSet':dev.secrets[a.name]={value:a.value,host:a.host};r={};break;case'secretHas':r={has:!!dev.secrets[a.name]};break;case'secretClear':delete dev.secrets[a.name];r={};break;
   case'http':r=H();break;case'snapshotWrite':dev.snap=a.text;r={};break;case'snapshotRead':r={text:dev.snap};break;case'googleConnect':if(dev.google!=='ok')throw{code:dev.google};r={};break;case'googleDisconnect':r={};break;case'saveFile':dev.saved.push(a);r={saved:true};break;
   case'ttsSpeak':r={};break;case'sttStart':r={};setTimeout(async()=>{await ev('stt',{type:'state',state:'listening'});await ev('stt',{type:'partial',text:'Lugu'})},20);break;case'sttStop':r={};setTimeout(async()=>{await ev('stt',{type:'final',text:'Lugubrious.'});await ev('stt',{type:'state',state:'idle'})},30);break;default:r={}}}catch(x){e=x}
  const ev=(k,p)=>page.evaluate((k,p)=>window.__host.event(k,p),k,p);
  if(id)page.evaluate((id,ok,v)=>window.__host.reply(id,ok,v),id,!e,e||r).catch(()=>{})});
 await page.evaluateOnNewDocument(()=>{window.AndroidHost={call:(i,m,j)=>{window.__native(i,m,j)}}});
 page.dev=dev;page.txt=s=>page.$eval(s,e=>e.innerText).catch(()=>'');page.has=(t,s='body')=>page.waitForFunction((t,s)=>{const e=document.querySelector(s);return e&&e.innerText.includes(t)},{timeout:6000},t,s).then(()=>true,()=>false);
 page.tap2=async s=>{/* find and press in one step: a repaint in between would leave a dead element */await page.waitForFunction(s=>{const e=document.querySelector(s);if(!e||!e.getClientRects().length)return false;e.click();return true},{timeout:5000},s)};page.btn=async t=>{await page.waitForFunction(t=>[...document.querySelectorAll('button')].some(b=>b.offsetParent&&!b.disabled&&b.innerText.trim().startsWith(t)),{timeout:5000},t);await page.evaluate(t=>[...document.querySelectorAll('button')].find(b=>b.offsetParent&&!b.disabled&&b.innerText.trim().startsWith(t)).click(),t)};
 page.shot=x=>page.screenshot({path:SHOT+x+'.png'});page.fits=()=>page.evaluate(()=>[document.documentElement.scrollWidth<=innerWidth,document.documentElement.scrollHeight,innerHeight]);
 page.look=async(w,c)=>{await page.evaluate((w,c)=>{location.hash='#lookup';document.querySelector('#q').value=w;document.querySelector('#ctx').value=c||'';document.querySelector('#askForm').requestSubmit()},w,c)};
 await page.goto(base);return page}
const br=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',args:['--no-sandbox']});
try{await (await import('./flow.mjs')).default({br,device,mkDevice,drive,ok,COPY,fs,sleep:ms=>new Promise(r=>setTimeout(r,ms))})}catch(e){fails++;console.log('CRASH',e.stack)}
await br.close();srv.close();console.log(`${n-fails}/${n} passed`);process.exit(fails?1:0);
