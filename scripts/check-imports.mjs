// Static check: every relative import resolves and every named import is exported. Exit 1 on problems.
let bad=false;
import fs from 'fs'; import path from 'path';
function walk(d){return fs.readdirSync(d,{withFileTypes:true}).flatMap(e=>e.isDirectory()?walk(path.join(d,e.name)):[path.join(d,e.name)])}
for(const f of walk('src').filter(f=>f.endsWith('.js'))){
 const s=fs.readFileSync(f,'utf8');
 const imps=[...s.matchAll(/import\s+(?:([\s\S]*?)\s+from\s+)?['"]([^'"]+)['"]/g)];
 for(const m of imps){ const p=path.resolve(path.dirname(f),m[2]); if(!fs.existsSync(p)){bad=true,console.log('MISSING',f,m[2]);continue;}
  const names=(m[1]||'').match(/\{([\s\S]*)\}/); if(names){ const t=fs.readFileSync(p,'utf8');
   for(let n of names[1].split(',').map(x=>x.trim().split(/\s+as\s+/)[0]).filter(Boolean)){ if(!new RegExp('export\\s+(async\\s+)?(function\\*?|const|let|class)\\s+'+n+'\\b|export\\s*\\{[^}]*\\b'+n+'\\b').test(t)) bad=true,console.log('NO EXPORT',f,n,'from',m[2]); } } }
}

console.log(bad ? 'Import check FAILED' : 'Import check OK');
process.exit(bad ? 1 : 0);
