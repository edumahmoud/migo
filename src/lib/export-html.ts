// Standalone viewer for the personal data export: one HTML file, no server, no external libraries.
// Data is embedded as JSON (with < escaped) and rendered with textContent only (no HTML injection).

const TEMPLATE = `<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>بياناتي - AttenDo</title>
<style>
:root{--bg:#f8fafc;--card:#fff;--text:#0f172a;--muted:#64748b;--line:#e2e8f0;--accent:#0284c7;--chip:#e0f2fe}
:root.dark{--bg:#111827;--card:#1f2937;--text:#f1f5f9;--muted:#94a3b8;--line:#374151;--accent:#38bdf8;--chip:#0c4a6e}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font-family:system-ui,-apple-system,"Segoe UI",Tahoma,Arial,sans-serif;line-height:1.6}
header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:16px 20px;border-bottom:1px solid var(--line);background:var(--card);position:sticky;top:0}
h1{font-size:18px;margin:0}
button{background:var(--chip);color:var(--accent);border:0;border-radius:8px;padding:6px 12px;font:inherit;cursor:pointer}
nav{display:flex;flex-wrap:wrap;gap:8px;padding:12px 20px}
nav a{background:var(--card);border:1px solid var(--line);color:var(--text);text-decoration:none;border-radius:999px;padding:4px 12px;font-size:13px}
nav a span{color:var(--muted);margin-inline-start:6px}
main{padding:0 20px 40px;max-width:960px;margin:0 auto}
section{background:var(--card);border:1px solid var(--line);border-radius:12px;margin:16px 0;padding:16px}
h2{font-size:16px;margin:0 0 12px;color:var(--accent)}
.row{border-top:1px solid var(--line);padding:10px 0}
.row:first-of-type{border-top:0}
dl{margin:0;display:grid;grid-template-columns:minmax(120px,200px) 1fr;gap:4px 12px}
dt{color:var(--muted);font-size:13px;direction:ltr;text-align:start;unicode-bidi:plaintext}
dd{margin:0;word-break:break-word;white-space:pre-wrap}
.empty{color:var(--muted)}
.note{color:var(--muted);font-size:13px;padding:0 20px}
</style>
</head>
<body>
<header><h1 id="h"></h1><div><button id="l" type="button"></button> <button id="t" type="button"></button></div></header>
<p class="note" id="meta"></p>
<nav id="nav"></nav>
<main id="main"></main>
<script id="data" type="application/json">__DATA__</script>
<script>
(function(){
var D=JSON.parse(document.getElementById('data').textContent);
var root=document.documentElement;
var TX={
ar:{title:'بياناتي على AttenDo',theme:'الوضع الليلي / النهاري',lang:'English',date:'تاريخ التصدير: ',empty:'لا توجد بيانات',sec:{profile:'الملف الشخصي',enrollments:'المواد',orders:'الطلبات',scores:'الدرجات',notifications:'الإشعارات',reports:'البلاغات',chat_messages_sent:'الرسائل'}},
en:{title:'My data on AttenDo',theme:'Dark / Light mode',lang:'العربية',date:'Exported at: ',empty:'No data',sec:{profile:'Profile',enrollments:'Subjects',orders:'Orders',scores:'Scores',notifications:'Notifications',reports:'Reports',chat_messages_sent:'Messages'}}};
var KEYS=['profile','enrollments','orders','scores','notifications','reports','chat_messages_sent'];
var lang=null;try{lang=localStorage.getItem('export-lang')}catch(e){}
if(lang!=='ar'&&lang!=='en')lang=(navigator.language||'ar').toLowerCase().indexOf('ar')===0?'ar':'en';
var saved=null;try{saved=localStorage.getItem('export-theme')}catch(e){}
root.classList.toggle('dark',saved?saved==='dark':window.matchMedia('(prefers-color-scheme: dark)').matches);
document.getElementById('t').onclick=function(){var d=!root.classList.contains('dark');root.classList.toggle('dark',d);try{localStorage.setItem('export-theme',d?'dark':'light')}catch(e){}};
document.getElementById('l').onclick=function(){lang=lang==='ar'?'en':'ar';try{localStorage.setItem('export-lang',lang)}catch(e){}render()};
function val(v){if(v===null||v===undefined)return '-';if(typeof v==='object')return JSON.stringify(v);return String(v)}
function render(){
  var T=TX[lang];root.lang=lang;root.dir=lang==='ar'?'rtl':'ltr';document.title=T.title;
  document.getElementById('h').textContent=T.title;document.getElementById('t').textContent=T.theme;document.getElementById('l').textContent=T.lang;
  var m=document.getElementById('meta');m.textContent=T.date;var dtn=document.createElement('bdi');dtn.dir='ltr';dtn.textContent=D.exported_at||'';m.appendChild(dtn);
  var nav=document.getElementById('nav'),main=document.getElementById('main');nav.textContent='';main.textContent='';
  KEYS.forEach(function(k){
    var data=D[k];var list=Array.isArray(data)?data:(data?[data]:[]);
    var a=document.createElement('a');a.href='#'+k;a.textContent=T.sec[k];var c=document.createElement('span');c.textContent=list.length;a.appendChild(c);nav.appendChild(a);
    var sec=document.createElement('section');sec.id=k;var h=document.createElement('h2');h.textContent=T.sec[k];sec.appendChild(h);
    if(!list.length){var e=document.createElement('div');e.className='empty';e.textContent=T.empty;sec.appendChild(e)}
    list.forEach(function(item){
      var row=document.createElement('div');row.className='row';var dl=document.createElement('dl');
      Object.keys(item).forEach(function(f){var dt=document.createElement('dt');dt.textContent=f;var dd=document.createElement('dd');dd.textContent=val(item[f]);dl.appendChild(dt);dl.appendChild(dd)});
      row.appendChild(dl);sec.appendChild(row)});
    main.appendChild(sec)});
}
render();
})();
</script>
</body>
</html>`;

export function buildExportHtml(data: unknown): string {
  const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  return TEMPLATE.replace('__DATA__', () => json);
}
