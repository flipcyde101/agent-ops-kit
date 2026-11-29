import {open} from 'node:fs/promises';
import {TextDecoder} from 'node:util';
import {evaluateParity,InputError} from '../src/core.js';
const args=process.argv.slice(2);
try {
 if(args.length===1&&args[0]==='--help')console.log('Usage: node bin/toolparity.js --input <path>');
 else if(args.length===1&&args[0]==='--version')console.log('0.1.0');
 else {
 if(args.length!==2||args[0]!=='--input')throw new InputError();
 let data;try{const file=await open(args[1],'r');try{const buffer=Buffer.alloc(1048577);let length=0;while(length<buffer.length){const {bytesRead}=await file.read(buffer,length,buffer.length-length,null);if(!bytesRead)break;length+=bytesRead;}if(length>1048576)throw new InputError();data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(buffer.subarray(0,length)));}finally{await file.close();}}catch{throw new InputError();}
 console.log(JSON.stringify(evaluateParity(data)));
 }
}catch(error){console.error(error instanceof InputError?'Invalid input or usage.':'Unexpected runtime failure.');process.exitCode=error instanceof InputError?2:1;}
