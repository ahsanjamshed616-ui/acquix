import {cp,mkdir} from 'node:fs/promises';
await mkdir('dist',{recursive:true});
for(const file of ['index.html','crm.html','personaltracker.html','styles.css','site.js','assets','crm']){
  await cp(file,'dist/'+file,{recursive:true});
}
