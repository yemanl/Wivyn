import { createHash } from 'node:crypto';
import { cpus, release } from 'node:os';
import { writeFile } from 'node:fs/promises';
import { SIMHASH_DISTANCE, simhash, simhashDistance } from '../../../apps/core/src/modules/memory/simhash.js';
const pairs = [
  ['我每天早上喜欢喝一杯不加糖的拿铁咖啡。','每天早上我喜欢喝不加糖的拿铁咖啡。'],
  ['我习惯晚上十一点之前上床睡觉。','晚上十一点之前上床睡觉是我的习惯。'],
  ['周末我通常去附近的公园散步。','我通常在周末去附近公园散步。'],
  ['我对花生过敏，吃饭时要避开花生。','吃饭要避开花生，因为我对花生过敏。'],
  ['写代码时我喜欢先写测试再实现功能。','我写代码喜欢先写测试，然后实现功能。'],
  ['这个项目的生产数据库不能用于测试。','测试不能使用这个项目的生产数据库。'],
  ['我喜欢安静的地方，不喜欢嘈杂的餐厅。','嘈杂的餐厅我不喜欢，我喜欢安静的地方。'],
  ['我周三下午三点有固定的团队会议。','团队的固定会议安排在周三下午三点。'],
  ['我不吃香菜，点菜时请不要放香菜。','点菜别放芫荽，我不爱吃。'],
  ['我希望回答先给结论，再解释理由。','回复时先说重点，然后展开原因。'],
  ['我最近在学习原生苹果桌面应用开发。','这段时间我在研究如何编写苹果电脑软件。'],
  ['我计划明年春天去京都看樱花。','等到来年花季，我想去日本古都赏樱。'],
];
const controls = ['火星大气的主要成分是二氧化碳。','这台路由器的固件需要重新烧录。','图书馆周一闭馆且不提供借阅服务。'];
const runs = Array.from({length:5},(_,i)=>{
  const key=createHash('sha256').update(`public-synthetic-simhash-${i}`).digest();
  const distances=pairs.map(([a,b])=>simhashDistance(simhash(a!,key),simhash(b!,key)));
  const falseHits=pairs.flatMap(([a])=>controls.map(b=>simhashDistance(simhash(a!,key),simhash(b,key))<=SIMHASH_DISTANCE)).filter(Boolean).length;
  return {distances,blocked:distances.filter(d=>d<=SIMHASH_DISTANCE).length,total:pairs.length,falseHits,controls:pairs.length*controls.length};
});
const result={machine:cpus()[0]?.model,os:release(),node:process.version,threshold:SIMHASH_DISTANCE,pairs:pairs.length,repetitions:5,publicSyntheticKeys:true,runs,blocked: runs.reduce((n,r)=>n+r.blocked,0),total:runs.length*pairs.length,falseHits:runs.reduce((n,r)=>n+r.falseHits,0),controls:runs.reduce((n,r)=>n+r.controls,0)};
await writeFile(process.argv[2]??'/tmp/simhash.json',JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify(result,null,2));
