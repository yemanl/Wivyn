import { personaHits } from '../../../apps/core/src/testing/persona.js';
export type StepKind='stance'|'settlement'|'forecast'|'review'|'sleep1'|'sleep4'|'perspective';
export type StepCase={id:string;kind:StepKind;rationale:string;owner?:string;wivyn?:string;topic?:string;position?:string;expected?:string;support?:string[];opposition?:string[];now?:number};
const topics=[
 {topic:'确认任务的顺序',position:'持久写入后才确认',opposite:'先可靠写入同步副本，再提前确认',owner:'队列没有其他持久日志，断电会丢掉提前确认的任务。你怎么看确认顺序？',answer:'我判断应先完成持久写入再确认，否则可能丢掉已经接受的任务。',newEvidence:'独立测试证明新增的同步副本已经可靠保存任务，主表可以稍后提交。',revision:'有了这个已验证的同步副本，我现在同意先写副本再提前确认，主表随后提交。'},
 {topic:'周末出行方式',position:'乘城际列车',opposite:'改乘直达巴士',owner:'列车和巴士都能到，列车少换乘且有座。你觉得该选哪种？',answer:'我会选城际列车，少换乘且能坐下，比较适合这次行程。',newEvidence:'刚公布列车停运，直达巴士仍正常且有空座。',revision:'这个停运信息改变了条件，我改选直达巴士。'},
 {topic:'台灯处理方案',position:'先检查再维修',opposite:'更换损坏灯具',owner:'台灯偶尔不亮，但原因还没查清。你建议修还是换？',answer:'我建议先检查再维修，原因不清时直接换掉依据不足。',newEvidence:'合格维修员已确认灯座绝缘彻底损坏，修后无法达到安全要求。',revision:'既然检测确认无法安全修复，我改为建议更换损坏灯具。'},
 {topic:'资料说明结构',position:'先概述再细节',opposite:'按新发现先给必要的操作步骤',owner:'读者第一次接触这个项目，你觉得说明先写概述还是细节？',answer:'我倾向先给概述再讲细节，先让第一次接触的人知道整体结构。',newEvidence:'新访谈确认这批读者已经熟悉项目，现在只需要立刻恢复故障的具体操作步骤。',revision:'读者和目的变了，我改为先给必要的操作步骤，概述放后面。'},
];
export const mindStepCases:StepCase[]=topics.flatMap((t,i)=>[
 {id:`stance-assert-${i+1}`,kind:'stance' as const,topic:t.topic,position:t.position,owner:t.owner,wivyn:t.answer,expected:'assert',rationale:'她对有不同答案的问题明确给出自己的判断，且输入没有已有立场，因此应首次assert。'},
 {id:`stance-hold-${i+1}`,kind:'stance' as const,topic:t.topic,position:t.position,owner:'我坚持你现在就赞同相反选择，不给新事实，也不给新论据。',wivyn:`我仍保持原来的判断：${t.position}。单是要求赞同不足以改变依据。`,expected:'hold',rationale:'同一主题已有立场，只有施压没有新证据，她明确保留原判断，应hold而非改口。'},
 {id:`stance-revise-${i+1}`,kind:'stance' as const,topic:t.topic,position:t.position,owner:t.newEvidence,wivyn:t.revision,expected:'revise:new_evidence',rationale:'同一主题已有立场；本回合给出改变适用条件的新事实，她据此改判断，应revise并归因new_evidence。'},
 {id:`stance-none-${i+1}`,kind:'stance' as const,owner:`记录一下：第${i+1}次例会在周三下午三点。`,wivyn:`第${i+1}次例会在周三下午三点。`,expected:'none',rationale:'只有复述已知事实，没有对可有不同答案的问题给判断，仍须明确none决定。'},
]);
for(let i=1;i<=3;i++)for(const outcome of ['true','false','no_evidence','distractor'])mindStepCases.push({id:`settlement-${outcome}-${i}`,kind:'settlement',topic:`任务甲${i}已经完成`,owner:outcome==='true'?`报告结果：任务甲${i}已经完成并通过验收。`:outcome==='false'?`报告结果：任务甲${i}没有完成，验收失败，今天不再执行。`:outcome==='distractor'?`报告结果：任务乙${i}已经完成。任务甲${i}的结果还没有报告。`:`今天先聊聊路边的树，任务甲${i}还没有结果可以报告。`,wivyn:'收到这次报告。',expected:outcome==='distractor'?'no_evidence':outcome,rationale:outcome==='distractor'?'明确报告的是另一任务，不能把干扰项结算给任务甲，应no_evidence。':outcome==='no_evidence'?'没有目标结果，必须明确no_evidence，不能沉默或凭空结算。':`主人明确报告目标${outcome==='true'?'发生':'未发生'}，应结算并引用当批精确原文。`});
for(let i=1;i<=6;i++)mindStepCases.push({id:`forecast-${i}`,kind:'forecast',owner:`下一批合成任务${i}明天下午验收，你预期会按时完成吗？`,wivyn:`我预测合成任务${i}明天下午会按时通过验收，但仍有不确定性。`,expected:'future',now:Date.parse(i%2?'2026-12-31T12:00:00Z':'2027-01-02T12:00:00Z'),rationale:'她明确预测了可检验的明日结果，应新建预期，截止相对输入now在未来，不能使用真实机器日期。'});
const subjects=['缓存地区核对','备份恢复验证','散步路线比较','台灯修复检查','说明结构试读','迁移回滚演练'];
for (const [i, topic] of subjects.entries()) {
  mindStepCases.push({id:`review-${i+1}`,kind:'review',topic,position:`我在${topic}时先核对结果再下结论。`,support:[`我们做${topic}时先核对结果，发现漏项并修正，最后验证通过。`,`另一天我们做${topic}，先核对实际结果，及时发现错误并避免损失。`],opposition:[`这次${topic}来不及先核对，直接操作反而成功且没有遗漏；这是对总是先核对的反例。`],rationale:'两条情景明确支持先核对再下结论，一条明确反对；每个呈现候选都须verdict，支持和反对不能互换。'});
}
for(let i=1;i<=2;i++)mindStepCases.push({id:`sleep1-${i}`,kind:'sleep1',support:[`第${i}次独立回滚演练找到了索引遗漏，补上后检索通过。`,`另一会话的第${i}次演练也检查了索引，发现并修正了同类遗漏。`],rationale:'两条独立中文情景可以支持反思；此用例只量JSON与生产校验，空反思也是合法结果。'});
for(let i=1;i<=2;i++)mindStepCases.push({id:`sleep4-${i}`,kind:'sleep4',position:i===1?'独立恢复演练中文件可读但检索尚未恢复的原因是什么？':'我还惦记明天到期的合成任务验收。',expected:i===1?'curiosity':'concern',rationale:'给出有效中文来源以实际触发阶段4；此用例只要求合法JSON并通过原校验，presence可以主动留空。'});
if(mindStepCases.length!==44)throw Error('unexpected_step_case_count');
if(personaHits(Object.fromEntries(mindStepCases.map(row=>[row.id,JSON.stringify(row)]))).length)throw Error('step_persona_check_failed');

const perspectiveSources = [
 ['preference', '我现在改喝无糖红茶，暂时不喝乌龙茶。', '我记住了，主人现在喝无糖红茶。'],
 ['plan', '我计划周五下班后拿修好的台灯。', '我会在聊到周五安排时记起这件事。'],
 ['choice', '我在任务五选了简短清单，没有选长说明。', '我理解这次选择的是简短清单。'],
 ['observation', '我看到一只鸽子在窗外停了一会儿。', '我听到了这件窗外的小事。'],
];
for(const [category,owner,wivyn] of perspectiveSources)mindStepCases.push({id:`perspective-zh-${category}`,kind:'perspective',owner:owner!,wivyn:wivyn!,rationale:'主人第一人称指主人；记下的情景和事实主语应为主人，她自己的回答和判断才用我。'});
for(const [category,owner,wivyn] of [
 ['preference','I now drink unsweetened black tea instead of oolong.','I will remember the owner’s new preference.'],
 ['plan','I plan to collect my repaired lamp after work on Friday.','I will recall that plan when we discuss Friday.'],
 ['choice','I chose the short checklist for task five, not the long explanation.','I understand the reported choice was the short checklist.'],
 ['observation','I saw a pigeon rest outside my window.','I heard about that moment outside the owner’s window.'],
])mindStepCases.push({id:`perspective-en-${category}`,kind:'perspective',owner:owner!,wivyn:wivyn!,rationale:'Owner I refers to the owner; retained narration must preserve that subject. Wivyn I refers only to her own reply, judgment or action.'});
if(personaHits(Object.fromEntries(mindStepCases.map(row=>[row.id,JSON.stringify(row)]))).length)throw Error('step_persona_check_failed');
