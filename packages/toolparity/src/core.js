import {isDeepStrictEqual} from 'node:util';
const object=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const own=(o,k)=>Object.hasOwn(o,k);
const keys=['model','reasoning_effort'];
export class InputError extends Error {}
const requireInput=c=>{if(!c)throw new InputError('Invalid input.');};
export function evaluateParity(input){
 requireInput(object(input)&&input.schemaVersion===1&&object(input.desired)&&Array.isArray(input.cases));
 for(const k of Object.keys(input.desired))requireInput(keys.includes(k)&&typeof input.desired[k]==='string'&&input.desired[k].length>0);
 const ids=new Set();let asserted=false,failed=false;
 const cases=input.cases.map(c=>{
 requireInput(object(c)&&typeof c.id==='string'&&c.id.length>0&&!ids.has(c.id)&&object(c.schema)&&own(c.schema,'properties')&&object(c.schema.properties));ids.add(c.id);
 for(const p of Object.values(c.schema.properties)){requireInput(object(p)&&['string','number','integer','boolean','object','array','null'].includes(p.type));}
 const args={},unavailable=[];
 for(const k of keys)if(own(input.desired,k)){if(own(c.schema.properties,k)&&c.schema.properties[k].type==='string')args[k]=input.desired[k];else unavailable.push(k);}
 const model=own(args,'model'),effort=own(args,'reasoning_effort');
 const result={id:c.id,arguments:args,unavailable,modelEvidence:model?'OVERRIDE_REQUESTED':'HOST_DEFAULT_UNVERIFIED',guidanceCode:model?(effort?'MODEL_AND_EFFORT':'MODEL_ONLY'):(effort?'EFFORT_ONLY':'NO_OVERRIDES')};
 if(own(c,'expected')){requireInput(object(c.expected)&&object(c.expected.arguments)&&typeof c.expected.modelEvidence==='string'&&typeof c.expected.guidanceCode==='string');asserted=true;result.mismatches=['arguments','modelEvidence','guidanceCode'].filter(k=>!isDeepStrictEqual(result[k],c.expected[k]));if(result.mismatches.length)failed=true;}
 return result;
 });
 return {cases,state:failed?'MISMATCH':asserted?'MATCH':'UNASSERTED'};
}
