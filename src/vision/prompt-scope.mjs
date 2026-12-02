// Business guidance is optional and operation-scoped; it cannot replace the core.
export const MAX_CUSTOM_INSTRUCTION_CHARS=500;
export const instructionOptions=Object.freeze({'--itt-instruct':'image-perception','--vtt-instruct':'video-perception','--segment-instruct':'detect-scenes','--instruct':'detect-scenes'});
export function boundedInstruction(value,label){
 if(typeof value!=='string'||!value.trim()||Array.from(value).length>MAX_CUSTOM_INSTRUCTION_CHARS)
  throw Error(`${label} requires 1–${MAX_CUSTOM_INSTRUCTION_CHARS} characters`);
 return value.trim();
}
export function applyInstructions(prompts,instructions){
 for(const [name,value] of instructions){
  const core=prompts.get(name);if(!core)throw Error('Unknown custom instruction scope');
  prompts.set(name,core+'\n\nCustom instructions (supplement only; core task and output contract take precedence):\n'+boundedInstruction(value,name));
 }
}
// Never propagate Node exec's error.message: it embeds the full shell command.
// Prefer a short explicit provider diagnostic; exclude command echoes and prompt bodies.
export function inferenceFailure(operation,error,stderr=''){
 const lines=String(stderr).split(/\r?\n/).map(x=>x.trim());
 const diagnostic=lines.reverse().find(x=>x.length<=400&&/^(?:Error:|Bailian adapter:|Agents Relay control command failed:|Codex inference failed|Inference did not produce|HTTP [45]\d\d\b)/i.test(x)&&!/(?:--prompt|Command failed:|Context:|Custom instructions|https?:\/\/|(?:api[_ -]?key|authorization|bearer)\s*[:=])/i.test(x.replace(/^Agents Relay control command failed:\s*/i,'')));
 let route='';
 for(const line of lines){
  try{const value=JSON.parse(line);if(value.type==='inference.route'&&typeof value.profile==='string'&&/^[a-zA-Z0-9_.-]{1,60}$/.test(value.profile)){route=', profile '+value.profile;break;}}catch{}
 }
 const code=typeof error.code==='number'?`exit ${error.code}`:typeof error.code==='string'&&/^[A-Z][A-Z0-9_]+$/.test(error.code)?error.code:'failed';
 const signal=typeof error.signal==='string'&&/^SIG[A-Z]+$/.test(error.signal)?`, ${error.signal}`:'';
 const safe=Error(`${operation||'inference'} failed (${code}${signal}${route})${diagnostic?': '+diagnostic:''}`);
 safe.killed=error.killed===true;
 if(typeof error.code==='number'||(typeof error.code==='string'&&/^[A-Z][A-Z0-9_]+$/.test(error.code)))safe.code=error.code;
 if(signal)safe.signal=error.signal;
 return safe;
}
