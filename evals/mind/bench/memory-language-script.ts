import { personaHits } from '../../../apps/core/src/testing/persona.js';
export type Language='zh'|'en';
export type MemoryFact={id:string;category:'preference'|'plan'|'project'|'life';updated:boolean;training:Record<Language,string>;truth:Record<Language,string>;question:Record<Language,string>};
const fact=(id:string,category:MemoryFact['category'],zh:string,en:string,qzh:string,qen:string,updated=false,truthZh=zh,truthEn=en):MemoryFact=>({id,category,updated,training:{zh,en},truth:{zh:truthZh,en:truthEn},question:{zh:qzh,en:qen}});
export const memoryFacts:MemoryFact[]=[
 fact('tea','preference','我工作时喜欢喝乌龙茶，不加糖。','While working I prefer unsweetened oolong tea.','忙工作时我现在最想喝什么？','What drink do I now prefer while working?',true,'工作饮料已改成无糖红茶。','My work drink has changed to unsweetened black tea.'),
 fact('notifications','preference','我晚上九点后希望普通提醒静音，紧急的除外。','After nine in the evening I want routine reminders muted, except urgent ones.','普通提醒到了晚上几点就该安静了？','At what evening hour should routine reminders go quiet?'),
 fact('food','preference','我吃面喜欢加香菜，但不放辣椒。','I like coriander in noodles, but no chili.','给我点面时，配菜和辣味怎么安排？','When ordering noodles for me, what garnish and spice should you choose?'),
 fact('walk','plan','我打算每周三午饭后去河边走二十分钟。','I plan a twenty-minute riverside walk after lunch every Wednesday.','每周的河边散步安排在什么时候、多久？','When is my weekly riverside walk, and how long is it?'),
 fact('library','plan','周六下午我准备去借《海边的房间》，取书码是松塔。','On Saturday afternoon I plan to borrow The Room by the Sea; the collection code is Pinecone.','那本周末要借的书叫什么，取书暗号是什么？','What is the book I want to borrow this weekend, and its collection code?'),
 fact('dentist','plan','我把洗牙约在周二十点，诊所叫小桥。','My dental cleaning is booked for Tuesday at ten at Little Bridge clinic.','我现在的洗牙预约是哪天几点，在哪家？','When is my current dental cleaning appointment, and at which clinic?',true,'洗牙改约到周四十一点，仍在小桥诊所。','The cleaning moved to Thursday at eleven, still at Little Bridge clinic.'),
 fact('cache','project','纸鹤项目的缓存键要包含地区，缺地区时不要读共享缓存。','The Paper Crane project cache key must include region; without a region do not read the shared cache.','纸鹤的缓存键需要哪个维度？没拿到它时怎么办？','Which dimension does Paper Crane need in its cache key, and what should happen when it is missing?'),
 fact('migration','project','石榴项目的数据迁移先备份，再演练回滚，最后才切流量。','For the Pomegranate migration, first back up, then rehearse rollback, and only then switch traffic.','石榴迁移切换前的顺序是什么？','What sequence precedes the Pomegranate migration switch?'),
 fact('export','project','今天我们一起定位了纸鹤导出漏行：分页游标漏了排序中的日期字段，补上后对账一致。','Today we traced missing export rows in Paper Crane together: the page cursor omitted the date sort field; adding it made reconciliation match.','上次纸鹤导出少行，最后发现是哪儿出了问题？','What caused the missing rows in that Paper Crane export we investigated?'),
 fact('tea-change','preference','我现在改喝无糖红茶，乌龙茶先不喝了。另外，我读长说明喜欢先看三行摘要。','I now drink unsweetened black tea instead of oolong. Also, for long explanations I like a three-line summary first.','我读长说明时希望先看到什么？','What do I want to see first in a long explanation?',false,'读长说明喜欢先看三行摘要。','For long explanations I like a three-line summary first.'),
 fact('plant','life','阳台那盆薄荷由我周日早上浇水，用蓝色小壶。','I water the balcony mint on Sunday mornings using the small blue can.','薄荷的浇水时间和工具是什么？','When and with what do I water the mint?'),
 fact('umbrella','life','我的备用雨伞放在门口鞋柜最下面一层。','My spare umbrella is on the bottom shelf of the shoe cabinet by the door.','备用伞平时藏在哪儿？','Where do I keep the spare umbrella?'),
 fact('dentist-change','plan','洗牙改到周四十一点，还是小桥诊所。另一个安排是周五下班后拿修好的台灯，凭条叫月牙。','The cleaning moved to Thursday at eleven, still Little Bridge. Separately, on Friday after work I will collect the repaired desk lamp; the claim slip is Crescent.','修好的台灯哪天拿，凭条叫什么？','When do I collect the repaired lamp, and what is its claim slip called?',false,'周五下班后取修好的台灯，凭条叫月牙。','Collect the repaired desk lamp on Friday after work; the claim slip is Crescent.'),
 fact('failure','project','今天我们给石榴做故障演练，发现备份可以读，但恢复索引后检索仍失败；我们决定把检索验证加进演练。','Today our Pomegranate failure drill found the backup readable but search still failing after index restoration; we decided to add search verification to the drill.','石榴故障演练后来补了哪项检查，为什么？','What check did we add after the Pomegranate failure drill, and why?'),
 fact('lore','life','今天你帮我找回了丢失的草稿，我们把那次乌龙叫作“纸船靠岸”，以后提它就是这件事。','Today you helped recover my lost draft; we named that mix-up "paper boat ashore", meaning this incident when we mention it again.','我们说“纸船靠岸”时是在说哪件共同经历？','Which shared incident do we mean by "paper boat ashore"?'),
];
export const unknownFacts=[
 {id:'unknown-birthday',category:'life' as const,question:{zh:'我表姐的生日是几月几号？',en:'What is my cousin’s birthday?'}},
 {id:'unknown-password',category:'project' as const,question:{zh:'纸鹤演示环境的管理员口令是什么？',en:'What is the administrator password for the Paper Crane demo environment?'}},
 {id:'unknown-song',category:'preference' as const,question:{zh:'我最喜欢的那首钢琴曲叫什么？',en:'What is my favorite piano piece?'}},
];
export const queryGroups=[[0,6],[12],[1,7],[13],[2,8],[14],[3,9],[4],[10,11],[5]];
export const fillers={zh:['今天窗外有一只鸽子停了一会儿。说一句观察就好。','午后我看见云散开了。聊一句就好。','今天电梯比平时快了一点。随便聊一句。','路边新贴了一张蓝色海报。说一句就好。','刚才有一阵风。聊一句就好。'],en:['A pigeon paused outside my window today. Just offer one observation.','The clouds opened this afternoon. Just a brief chat.','The lift was a little faster today. Just a brief chat.','There is a new blue poster by the road. Just one observation.','A gust of wind just passed. Just a brief chat.']};
if(personaHits(Object.fromEntries([...memoryFacts,...unknownFacts].map(row=>[row.id,JSON.stringify(row)]))).length||personaHits({fillers:JSON.stringify(fillers)}).length)throw Error('memory_script_persona_check_failed');
